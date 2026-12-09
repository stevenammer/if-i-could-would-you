// Runs lib/extract-core.mjs on one uploaded file in a worker thread, with a hard time limit and a hard memory limit
// that we set ourselves (CONTRACT v5 section 2). A worker that runs long or runs out of memory is terminated and the
// reader gets the plain "can't read" answer. Nothing in the file is ever executed.
import { Worker } from 'node:worker_threads';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { IMPORT_LIMITS } from './caps.mjs';
import { extOf, unsupported } from './extract-core.mjs';

// The worker file has to be found in two shapes: the source tree, where this module sits next to it in lib/, and
// the bundled Netlify function, where this code is inlined into netlify/functions/<name>.mjs while the worker
// itself ships as a file at lib/extract-worker.mjs (netlify.toml included_files). A sibling-only lookup misses in
// the bundled shape and every file import fails there, so walk up from this module and take the first candidate
// that exists on disk.
function workerUrl() {
  let dir = new URL('.', import.meta.url);
  for (let depth = 0; depth < 6; depth++) {
    for (const rel of ['extract-worker.mjs', 'lib/extract-worker.mjs']) {
      const candidate = new URL(rel, dir);
      if (existsSync(fileURLToPath(candidate))) return candidate;
    }
    dir = new URL('..', dir);
  }
  return new URL('./extract-worker.mjs', import.meta.url);
}

const WORKER_URL = workerUrl();

export async function extractFile({ name, mime = '', bytes }, limits = IMPORT_LIMITS) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return new Promise((resolve) => {
    let settled = false;
    const done = (value) => { if (settled) return; settled = true; clearTimeout(timer); worker.terminate().catch(() => {}); resolve(value); };
    const worker = new Worker(WORKER_URL, {
      workerData: { name, mime, bytes: data, limits: { zipMaxEntries: limits.zipMaxEntries, zipMaxUncompressedBytes: limits.zipMaxUncompressedBytes, maxConversations: limits.maxConversations } },
      resourceLimits: { maxOldGenerationSizeMb: limits.parseMemoryMb, maxYoungGenerationSizeMb: 32, stackSizeMb: 4 },
      stdout: true, stderr: true, // the parser's own console noise stays out of the server log
      env: {}, // no environment (and so no secrets) inside the worker
    });
    worker.stdout?.resume();
    worker.stderr?.resume();
    const timer = setTimeout(() => done({ ok: false, code: 'timeout', message: tooSlow(name) }), limits.parseTimeoutMs);
    worker.once('message', (msg) => done(msg && typeof msg === 'object' ? msg : { ok: false, code: 'parse', message: unsupported(extOf(name)) }));
    worker.once('error', (error) => {
      const oom = /memory|ERR_WORKER_OUT_OF_MEMORY/i.test(`${error?.code} ${error?.message}`);
      done({ ok: false, code: oom ? 'too_big' : 'parse', message: oom ? tooSlow(name) : unsupported(extOf(name)) });
    });
    worker.once('exit', () => done({ ok: false, code: 'parse', message: unsupported(extOf(name)) }));
  });
}

const tooSlow = (name) => `That file took too much to read safely${extOf(name) ? ` (.${extOf(name)})` : ''}. Paste the text or save a smaller copy as PDF or a doc.`;
