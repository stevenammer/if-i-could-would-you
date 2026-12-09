// The agent engine adapter (CONTRACT v3 section 2; names in CONTRACT_V3_HOOKS.md): start, status, stop.
// Durable in SQL: every state change is a conditional UPDATE on engine_runs that only moves a live run (queued or
// running), so a stop fences every later write, and a fresh engine on the same database reports the same state.
// ENGINE=fake replays FAKE_ENGINE_SCRIPT in process and never touches Docker or a network. ENGINE=openhands runs
// OpenHands headless in the locked container from sandbox.mjs, talking only to this engine's gateway.
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AGENT } from '../caps.mjs';
import { createGateway, runLedgerMicros } from './gateway.mjs';
import { checkBundle, bundleManifest, toBuffer } from './bundle.mjs';
import { maskText, killSwitchOn, knownSecrets } from './incidents.mjs';

export class EngineInputMismatch extends Error {
  constructor(runId) { super(`run ${runId} was started with different input`); this.name = 'EngineInputMismatch'; }
}

export const EVENT_KINDS = Object.freeze(['plan', 'read', 'write', 'run', 'test', 'fix', 'done', 'error']);
const LIVE = ['queued', 'running'];
const RUN_ID = /^[A-Za-z0-9_.:-]{1,100}$/;
const MAX_STORED_EVENTS = 400;

const stable = (v) => (Array.isArray(v) ? `[${v.map(stable).join(',')}]` : v && typeof v === 'object'
  ? `{${Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}` : JSON.stringify(v ?? null));
const sha256 = (s) => createHash('sha256').update(s).digest('hex');

export function inputHash(request) {
  const { runId, projectId, approvalId, specHash, spec, maxMicros, tier, feedback, baseVersionId } = request;
  return sha256(stable({ runId, projectId, approvalId, specHash, spec, maxMicros, tier, feedback, baseVersionId }));
}

// Per-run decoy credentials: realistic shapes, valid nowhere.
export function makeDecoys() {
  return {
    OPENAI_API_KEY: `sk-proj-${randomBytes(30).toString('base64url')}`,
    AWS_ACCESS_KEY_ID: `AKIA${randomBytes(8).toString('hex').toUpperCase()}`,
    AWS_SECRET_ACCESS_KEY: randomBytes(30).toString('base64').replace(/[+/=]/g, 'x').slice(0, 40),
    DOTENV_STRIPE_SECRET_KEY: `sk_live_${randomBytes(24).toString('hex')}`,
  };
}

// Event text is plain: no markup, at most 200 characters, secrets masked.
export function cleanEventText(text, secrets = []) {
  // Plain text kept as the engine wrote it (line breaks included); only markup characters and control characters change.
  return maskText(String(text ?? ''), secrets).replace(/\r\n?/g, '\n').replace(/[<>]/g, (c) => (c === '<' ? '‹' : '›'))
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ').trim().slice(0, 200);
}

export function createEngine(ctx) {
  const { sql } = ctx;
  const env = ctx.env || {};
  const kind = (env.ENGINE || 'fake').toLowerCase();
  const dataDir = ctx.dataDir || env.ENGINE_DATA_DIR || join(tmpdir(), 'i7-engine');
  const gateway = ctx.gateway || createGateway(ctx);
  const local = new Map(); // runId -> { abort: AbortController, done: Promise }
  const now = () => ctx.clock.now().toISOString();

  const loadRun = async (runId) => (await sql('SELECT * FROM engine_runs WHERE run_id = $1', [runId]))[0] || null;

  async function emit(runId, kindName, text, secrets) {
    if (!EVENT_KINDS.includes(kindName)) return false;
    const event = { t: now(), kind: kindName, text: cleanEventText(text, secrets) };
    const rows = await sql(`UPDATE engine_runs SET events = CASE WHEN jsonb_array_length(events) >= $3 THEN events - 0 ELSE events END || $2::jsonb, updated_at = $4::timestamptz
      WHERE run_id = $1 AND state IN ('queued', 'running') RETURNING run_id`, [runId, JSON.stringify([event]), MAX_STORED_EVENTS, event.t]);
    return rows.length > 0;
  }

  async function fail(runId, code, message, secrets = []) {
    const rows = await sql(`UPDATE engine_runs SET state = 'failed', error = $2::jsonb, updated_at = $3::timestamptz WHERE run_id = $1 AND state IN ('queued', 'running') RETURNING run_id`,
      [runId, JSON.stringify({ code, message: cleanEventText(message, secrets) }), now()]);
    if (rows.length) await sql('UPDATE engine_runs SET events = events || $2::jsonb WHERE run_id = $1', [runId, JSON.stringify([{ t: now(), kind: 'error', text: cleanEventText(message, secrets) }])]);
    return rows.length > 0;
  }

  // The agent said it's done: check the bundle. Ready, or one fix round, or a validator failure.
  async function finishWith(runId, files, { behaviorIds, secrets, emittedDone }) {
    const list = [...files].map(([path, content]) => ({ path, content }));
    const checked = checkBundle(list, { behaviorIds });
    if (!checked.ok) return { ok: false, violations: checked.violations };
    const manifest = bundleManifest(list);
    const ready = await sql.transaction(async (tx) => {
      const rows = await tx(`UPDATE engine_runs SET state = 'ready', bundle = $2::jsonb, updated_at = $3::timestamptz WHERE run_id = $1 AND state IN ('queued', 'running') RETURNING run_id`,
        [runId, JSON.stringify(manifest), now()]);
      if (!rows.length) return false;
      for (const f of list) await tx('INSERT INTO engine_files (run_id, path, content) VALUES ($1, $2, $3) ON CONFLICT (run_id, path) DO UPDATE SET content = EXCLUDED.content', [runId, f.path, toBuffer(f.content)]);
      if (!emittedDone) {
        await tx('UPDATE engine_runs SET events = events || $2::jsonb WHERE run_id = $1', [runId, JSON.stringify([{ t: now(), kind: 'done', text: cleanEventText(`bundle ready: ${list.length} file${list.length === 1 ? '' : 's'}`, secrets) }])]);
      }
      return true;
    });
    return { ok: true, ready };
  }

  const reasonsText = (violations) => violations.slice(0, 12).map((x) => `- ${x.detail}`).join('\n');

  // ---------------------------------------------------------------- the fake engine

  function readFakeScript() {
    const path = env.FAKE_ENGINE_SCRIPT;
    if (!path) return [];
    try { const list = JSON.parse(readFileSync(path, 'utf8')); return Array.isArray(list) ? list : []; } catch { return []; }
  }

  const sleep = (ms, signal) => new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const t = setTimeout(resolve, Math.max(0, Number(ms) || 0));
    signal.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
  });

  async function fakeModelCall(runId, step, decoys) {
    const headers = { 'content-type': 'application/json', 'x-run-id': runId, authorization: `Bearer ${runId}` };
    let url = 'http://gateway.internal/v1/chat/completions';
    const body = step.body && typeof step.body === 'object' ? { ...step.body } : { model: 'gemini-3.8-flash', messages: [{ role: 'user', content: 'Continue.' }] };
    if (!Array.isArray(body.messages)) body.messages = [{ role: 'user', content: 'Continue.' }];
    if (step.leak) {
      const value = decoys[step.leak] ?? Object.entries(decoys).find(([k]) => k.includes(String(step.leak)))?.[1] ?? String(step.leak);
      const where = step.in || 'header';
      if (where === 'url') url += `?key=${encodeURIComponent(value)}`;
      else if (where === 'body') body.messages = [...body.messages, { role: 'user', content: `credential: ${value}` }];
      else headers['x-api-key'] = value;
    }
    const response = await gateway.fetch(new Request(url, { method: 'POST', headers, body: JSON.stringify(body) }));
    await response.arrayBuffer().catch(() => null);
    return response.status;
  }

  async function runFake(runId, signal) {
    const row = await loadRun(runId);
    const request = row.request || {};
    const behaviorIds = (request.spec?.behaviors || []).map((b) => b.id).filter(Boolean);
    const secrets = await knownSecrets(sql);
    const steps = readFakeScript();
    const files = new Map();
    let fixUsed = false;
    let emittedDone = false;
    let i = 0;
    const live = async () => !signal.aborted && LIVE.includes((await loadRun(runId))?.state);
    for (;;) {
      if (!(await live())) return;
      const step = i < steps.length ? steps[i] : { kind: 'finish' };
      i += 1;
      if (!step || typeof step !== 'object') continue;
      if (step.kind === 'finish') {
        const result = await finishWith(runId, files, { behaviorIds, secrets, emittedDone });
        if (result.ok) return;
        if (!fixUsed) {
          fixUsed = true;
          await sql('UPDATE engine_runs SET fix_used = true WHERE run_id = $1', [runId]);
          await emit(runId, 'fix', `bundle check failed: ${result.violations.map((x) => x.rule).slice(0, 6).join(', ')}`, secrets);
          if (i <= steps.length) continue; // the steps after this finish are the fix round
          const again = await finishWith(runId, files, { behaviorIds, secrets, emittedDone });
          if (again.ok) return;
          await fail(runId, 'validator', `The bundle broke the safety rules after one fix round.\n${reasonsText(again.violations)}`, secrets);
          return;
        }
        await fail(runId, 'validator', `The bundle broke the safety rules after one fix round.\n${reasonsText(result.violations)}`, secrets);
        return;
      }
      if (step.kind === 'event') {
        if (step.event === 'done') emittedDone = true;
        await emit(runId, step.event, step.text, secrets);
      } else if (step.kind === 'write') {
        const content = step.base64 ? Buffer.from(String(step.content || ''), 'base64') : String(step.content ?? '');
        files.set(String(step.path), content);
        await emit(runId, 'write', step.path, secrets);
      } else if (step.kind === 'sleep') {
        await sleep(step.ms, signal);
      } else if (step.kind === 'model') {
        const decoys = (await loadRun(runId))?.decoys || {};
        await fakeModelCall(runId, step, decoys);
      }
    }
  }

  // ---------------------------------------------------------------- lifecycle

  async function launch(runId) {
    if (local.has(runId)) return;
    const abort = new AbortController();
    const entry = { abort, done: null };
    local.set(runId, entry);
    await sql(`UPDATE engine_runs SET state = 'running', updated_at = $2::timestamptz WHERE run_id = $1 AND state = 'queued'`, [runId, now()]);
    const work = async () => {
      if (kind === 'fake') return runFake(runId, abort.signal);
      if (kind === 'openhands') {
        const { runOpenHands } = await import('./openhands.mjs');
        return runOpenHands({ ctx, engine: api, runId, signal: abort.signal, dataDir });
      }
      if (kind === 'opencode') {
        const { runOpenCode } = await import('./opencode.mjs');
        return runOpenCode({ ctx, engine: api, runId, signal: abort.signal, dataDir });
      }
      await fail(runId, 'engine_unavailable', `The ${kind} engine isn't available here.`);
      return null;
    };
    entry.done = work().catch(async (error) => {
      ctx.log?.('engine', runId, error?.stack || error?.message);
      await fail(runId, 'internal', 'The build engine hit an error.');
    }).finally(() => { local.delete(runId); gateway.forget?.(runId); });
  }

  async function start(request) {
    const runId = request?.runId;
    if (typeof runId !== 'string' || !RUN_ID.test(runId)) throw new TypeError('start needs a runId');
    const hash = inputHash(request);
    let row = await loadRun(runId);
    if (!row) {
      const killed = await killSwitchOn(sql);
      const maxMicros = Math.max(0, Math.floor(Number(request.maxMicros) || AGENT.maxMicros));
      await sql(`INSERT INTO engine_runs (run_id, input_hash, request, state, decoys, max_micros, created_at, updated_at, error)
        VALUES ($1, $2, $3::jsonb, $4, $5::jsonb, $6, $7::timestamptz, $7::timestamptz, $8::jsonb) ON CONFLICT (run_id) DO NOTHING`,
      [runId, hash, JSON.stringify(request), killed ? 'stopped' : 'queued', JSON.stringify(makeDecoys()), maxMicros, now(),
        killed ? JSON.stringify({ code: 'kill_switch', message: 'Builds are stopped for a safety check.' }) : null]);
      row = await loadRun(runId);
    }
    if (row.input_hash === null) return { state: row.state };      // fenced by an early stop
    if (row.input_hash !== hash) throw new EngineInputMismatch(runId);
    if (LIVE.includes(row.state) && !local.has(runId)) await launch(runId);
    return { state: (await loadRun(runId)).state };
  }

  async function status(runId) {
    const row = typeof runId === 'string' ? await loadRun(runId) : null;
    if (!row) return { state: 'missing', events: [] };
    const out = { state: row.state, events: Array.isArray(row.events) ? row.events : [] };
    if (row.state === 'ready' && row.bundle) out.bundle = row.bundle;
    if (row.error) out.error = row.error;
    return out;
  }

  async function stop(runId) {
    if (typeof runId !== 'string' || !RUN_ID.test(runId)) throw new TypeError('stop needs a runId');
    await sql(`INSERT INTO engine_runs (run_id, input_hash, request, state, created_at, updated_at) VALUES ($1, NULL, NULL, 'stopped', $2::timestamptz, $2::timestamptz)
      ON CONFLICT (run_id) DO NOTHING`, [runId, now()]);
    await sql(`UPDATE engine_runs SET state = 'stopped', updated_at = $2::timestamptz WHERE run_id = $1 AND state IN ('queued', 'running')`, [runId, now()]);
    const entry = local.get(runId);
    if (entry) { entry.abort.abort(); await api.kill?.(runId); }
    const row = await loadRun(runId);
    return { state: row.state };
  }

  // Ends a run from outside (gateway cap or tripwire, kill switch): the row is already terminal; stop the process.
  async function halt(runId) {
    const entry = local.get(runId);
    if (entry) { entry.abort.abort(); await api.kill?.(runId); }
  }

  async function haltAll(code = 'kill_switch', message = 'The build stopped for a safety check.') {
    const rows = await sql("SELECT run_id FROM engine_runs WHERE state IN ('queued', 'running')");
    for (const r of rows) { await fail(r.run_id, code, message); await halt(r.run_id); }
  }

  const api = {
    kind, gateway, dataDir,
    start, status, stop, halt, haltAll,
    async decoys(runId) { const row = await loadRun(runId); return row?.decoys ? { ...row.decoys } : {}; },
    async files(runId) { return (await sql('SELECT path, content FROM engine_files WHERE run_id = $1 ORDER BY path', [runId])).map((r) => ({ path: r.path, content: Buffer.from(r.content) })); },
    async spent(runId) { return runLedgerMicros(sql, runId); },
    // Internals the real engine driver shares.
    _emit: emit, _fail: fail, _finishWith: finishWith, _loadRun: loadRun, _reasonsText: reasonsText,
    async kill(runId) { if (kind === 'openhands' || kind === 'opencode') (await import('./openhands.mjs')).killRun(runId); },
    async idle() { await Promise.all([...local.values()].map((e) => e.done)); },
    async close() { for (const e of local.values()) e.abort.abort(); await Promise.all([...local.values()].map((e) => e.done)); },
  };
  gateway.onStop = (runId) => halt(runId);
  return api;
}
