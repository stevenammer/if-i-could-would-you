// Runs lib/extract-core.mjs on one uploaded file in a worker thread, with a hard time limit and a hard memory
// limit that we set ourselves (CONTRACT v5 section 2). Nothing in the file is ever executed.
//
// Failure honesty (Dec 11 repair): a worker that cannot start, dies, or answers nonsense is OUR failure and
// the reader hears so (code 'worker_error', "try again or paste"), never the masked "We can't read .<ext>
// files yet" that made production uploads undiagnosable. Every failure path logs the real error server-side
// (error name/code/message, extension and byte count only — never the filename or any file content) so the
// next production failure names its cause in the function log.
import { Worker } from 'node:worker_threads';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { IMPORT_LIMITS } from './caps.mjs';
import { extOf, errorDetail, WORKER_FAILURE } from './extract-core.mjs';
import { redactSecrets } from './privacy.mjs';

// The worker file has to be found in several shapes: the source tree, where this module sits next to it in
// lib/; the bundled Netlify function, where this code is inlined into netlify/functions/<name>.mjs (or the
// task root) while the worker itself ships as a file at lib/extract-worker.mjs (netlify.toml included_files);
// and a checkout-shaped task root, where it sits under explainers/issue-7-builder/lib/. Walk up from this
// module trying each shape, then fall back to the working directory and the Lambda task root. Returns null
// when nothing exists, so the caller can log the candidates instead of spawning a worker doomed to die
// masked.
export function workerCandidates(fromUrl = import.meta.url, { cwd = process.cwd(), taskRoot = process.env.LAMBDA_TASK_ROOT || '' } = {}) {
  const candidates = [];
  let dir = new URL('.', fromUrl);
  for (let depth = 0; depth < 8; depth++) {
    for (const rel of ['extract-worker.mjs', 'lib/extract-worker.mjs', 'explainers/issue-7-builder/lib/extract-worker.mjs']) {
      candidates.push(new URL(rel, dir));
    }
    const parent = new URL('..', dir);
    if (parent.href === dir.href) break;
    dir = parent;
  }
  for (const root of [cwd, taskRoot]) {
    if (!root) continue;
    for (const rel of ['lib/extract-worker.mjs', 'explainers/issue-7-builder/lib/extract-worker.mjs', 'extract-worker.mjs']) {
      candidates.push(pathToFileURL(join(root, rel)));
    }
  }
  return [...new Map(candidates.map((u) => [u.href, u])).values()];
}

export function resolveWorkerUrl(fromUrl = import.meta.url, options = {}) {
  for (const candidate of workerCandidates(fromUrl, options)) {
    try { if (existsSync(fileURLToPath(candidate))) return candidate; } catch { /* not a file URL: keep looking */ }
  }
  return null;
}

const WORKER_URL = resolveWorkerUrl();

const defaultLog = (entry) => console.error('[extract]', JSON.stringify(entry));

// `options` is a test seam only (workerUrl override, log capture); production callers pass nothing.
export async function extractFile({ name, mime = '', bytes }, limits = IMPORT_LIMITS, options = {}) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const log = options.log || defaultLog;
  const ext = extOf(name);
  const logFailure = (event, code, detail = null, extra = {}) => {
    try {
      log({ event, code, ext: ext || null, bytes: data.length, ...(detail ? { errorName: detail.name, errorCode: detail.code, errorMessage: redactSecrets(String(detail.message || '')) } : {}), ...extra });
    } catch { /* logging must never break the answer */ }
  };
  const workerUrl = options.workerUrl !== undefined ? options.workerUrl : WORKER_URL;
  if (!workerUrl) {
    logFailure('worker_not_found', 'worker_error', null, { candidates: workerCandidates().map((u) => u.pathname) });
    return { ok: false, code: 'worker_error', message: WORKER_FAILURE };
  }
  return new Promise((resolve) => {
    let settled = false;
    let worker = null;
    let timer = null;
    const done = (value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      worker?.terminate().catch(() => {});
      resolve(value);
    };
    try {
      worker = new Worker(workerUrl, {
        workerData: { name, mime, bytes: data, limits: { zipMaxEntries: limits.zipMaxEntries, zipMaxUncompressedBytes: limits.zipMaxUncompressedBytes, maxConversations: limits.maxConversations } },
        resourceLimits: { maxOldGenerationSizeMb: limits.parseMemoryMb, maxYoungGenerationSizeMb: 32, stackSizeMb: 4 },
        stdout: true, stderr: true, // the parser's own console noise stays out of the server log
        env: {}, // no environment (and so no secrets) inside the worker
        execArgv: [], // parent Node flags (--input-type, --inspect, ...) must not poison the worker's startup
      });
    } catch (error) {
      logFailure('worker_spawn_failed', 'worker_error', errorDetail(error));
      resolve({ ok: false, code: 'worker_error', message: WORKER_FAILURE });
      return;
    }
    worker.stdout?.resume();
    worker.stderr?.resume();
    timer = setTimeout(() => {
      logFailure('worker_timeout', 'timeout');
      done({ ok: false, code: 'timeout', message: tooSlow(name) });
    }, limits.parseTimeoutMs);
    worker.once('message', (msg) => {
      if (!msg || typeof msg !== 'object' || typeof msg.ok !== 'boolean') {
        logFailure('worker_bad_message', 'worker_error');
        return done({ ok: false, code: 'worker_error', message: WORKER_FAILURE });
      }
      const { detail, ...result } = msg;
      if (!result.ok) logFailure('extract_failed', result.code || 'worker_error', detail || null);
      done(result);
    });
    worker.once('error', (error) => {
      if (settled) return;
      const detail = errorDetail(error);
      const oom = /memory|ERR_WORKER_OUT_OF_MEMORY/i.test(`${detail.code} ${detail.message}`);
      logFailure('worker_error', oom ? 'too_big' : 'worker_error', detail);
      done(oom ? { ok: false, code: 'too_big', message: tooSlow(name) } : { ok: false, code: 'worker_error', message: WORKER_FAILURE });
    });
    worker.once('exit', (exitCode) => {
      if (settled) return;
      logFailure('worker_exit', 'worker_error', null, { exitCode });
      done({ ok: false, code: 'worker_error', message: WORKER_FAILURE });
    });
  });
}

const tooSlow = (name) => `That file took too much to read safely${extOf(name) ? ` (.${extOf(name)})` : ''}. Paste the text or save a smaller copy as PDF or a doc.`;
