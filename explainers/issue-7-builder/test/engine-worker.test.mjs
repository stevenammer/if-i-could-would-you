// The engine worker (CONTRACT_HOSTING sections 1 to 3) on ENGINE=fake, against the same database the app uses.
// The app runs with ENGINE_REMOTE=1: it queues Best jobs and never runs them; the worker claims and runs them.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { connect } from 'node:net';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer, newProject, approveAndBuild, waitStatus } from './helpers.mjs';
import { goodSteps } from './best-fixtures.mjs';
import { unzipStored } from '../lib/zip.mjs';
import { createWorker, startHostTripwires, stopReason } from '../bin/engine-worker.mjs';
import { clearKillSwitch, killSwitchOn } from '../lib/engine/incidents.mjs';

let s;
let dir;
let engineScript;
const workers = [];
before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'i7-worker-'));
  engineScript = join(dir, 'engine.json');
  writeFileSync(engineScript, '[]');
  s = await startServer({ ENGINE: 'fake', ENGINE_REMOTE: '1', FAKE_ENGINE_SCRIPT: engineScript, ENGINE_POLL_MS: '20' });
  // The worker's own role, from the file the owner runs on the Netlify DB (all but the LOGIN line).
  const roleSql = readFileSync(new URL('../ops/oracle/i7_worker_role.sql', import.meta.url), 'utf8').split('\n').filter((l) => !/^ALTER ROLE i7_worker LOGIN/.test(l)).join('\n');
  await s.ctx.sql.exec(roleSql);
});
// Every worker query runs as i7_worker, so a query outside its grants fails the test.
const asWorker = () => {
  const run = (work) => s.ctx.sql.transaction(async (tx) => { await tx('SET LOCAL ROLE i7_worker'); return work(tx); });
  const q = (statement, values) => run((tx) => tx(statement, values));
  q.transaction = run;
  return q;
};
after(async () => {
  for (const w of workers) await w.stop().catch(() => {});
  await s.close();
});

const sql = () => s.ctx.sql;
const setEngine = (steps) => writeFileSync(engineScript, JSON.stringify(steps));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function worker(extra = {}) {
  const w = createWorker({ env: { PROVIDER: 'fake', ENGINE: 'fake', FAKE_ENGINE_SCRIPT: engineScript, ENGINE_POLL_MS: '20', ENGINE_DATA_DIR: join(dir, 'engine'),
    GIFT_ORIGIN: s.giftOrigin, I7_SECRET: s.ctx.secret, WORKER_POLL_MS: '30', WORKER_HEARTBEAT_MS: '100', ...extra }, sql: asWorker(), providers: s.ctx.providers });
  workers.push(w);
  return w;
}
async function queueBest(steps = goodSteps()) {
  setEngine(steps);
  s.setScript([]);
  const { client, id } = await newProject(s);
  const { build } = await approveAndBuild(client, id, { tier: 'best' });
  assert.equal(build.status, 202, JSON.stringify(build.data));
  return { client, id, jobId: build.data.jobId };
}
const jobRow = async (id) => (await sql()('SELECT * FROM jobs WHERE id = $1', [id]))[0];
const engineRow = async (id) => (await sql()('SELECT * FROM engine_runs WHERE run_id = $1', [id]))[0];
async function until(fn, ms = 10_000) {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('timed out'); await sleep(25); }
}
async function cleared() {
  await clearKillSwitch(sql());
  await sql()("UPDATE switches SET on_since = NULL WHERE name = 'pause_generation'").catch(() => {});
}

test('ENGINE_REMOTE=1: the app queues a Best build and never runs it, even when the build worker is called', async () => {
  await cleared();
  const { client, id, jobId } = await queueBest();
  await sleep(300);
  assert.equal((await jobRow(jobId)).status, 'queued');
  assert.equal(await engineRow(jobId), undefined);
  const r = await fetch(`${s.builderOrigin}/.netlify/functions/build-background`, { method: 'POST',
    headers: { 'content-type': 'application/json', 'x-worker-secret': 'worker-secret' }, body: JSON.stringify({ jobId }) });
  assert.equal(r.status, 202);
  await sleep(200);
  const row = await jobRow(jobId);
  assert.equal(row.status, 'queued');
  assert.equal(Number(row.attempts), 0);
  assert.equal(await engineRow(jobId), undefined);
  const st = await client.get(`/api/projects/${id}/status`);
  assert.equal(st.data.status, 'queued');
  // Leave nothing queued for the next test.
  await sql()("UPDATE jobs SET status = 'failed', error_code = 'test' WHERE id = $1", [jobId]);
});

test('ENGINE_REMOTE=1 leaves Fast builds on the app', async () => {
  await cleared();
  const { client, id } = await newProject(s);
  s.setScript([{ kind: 'ok', text: (await import('./helpers.mjs')).HTML_OK() }]);
  const { build } = await approveAndBuild(client, id, { tier: 'fast' });
  assert.equal(build.status, 202);
  const st = await waitStatus(client, id, { timeoutMs: 15_000 });
  assert.equal(st.data.kind, 'build');
  assert.notEqual(st.data.status, 'queued');
});

test('the worker claims a Best job, runs it, and the result shows through the unchanged HTTP API', async () => {
  await cleared();
  const { client, id, jobId } = await queueBest();
  const w = worker();
  const out = await w.tick();
  assert.equal(out.claimed, true);
  assert.equal(out.jobId, jobId);
  const st = await waitStatus(client, id, { timeoutMs: 15_000 });
  assert.equal(st.data.status, 'done', JSON.stringify(st.data));
  assert.equal(st.data.kind, 'agent_build');
  assert.deepEqual(st.data.events.map((e) => e.kind), ['plan', 'write', 'write', 'write', 'write', 'run', 'test', 'done']);
  const index = await fetch(st.data.rawUrl);
  assert.equal(index.status, 200);
  assert.match(await index.text(), /Happy birthday, Maya!/);
  const dl = await fetch(`${s.builderOrigin}/api/projects/${id}/download`, { headers: { cookie: client.cookie } });
  assert.equal(dl.status, 200);
  const files = unzipStored(Buffer.from(await dl.arrayBuffer()));
  assert.deepEqual(files.map((f) => f.path ?? f.name).sort(), ['app.js', 'game.js', 'index.html', 'style.css']);
  const share = await client.post(`/api/projects/${id}/share`, {});
  assert.ok([200, 201].includes(share.status), JSON.stringify(share.data));
  assert.equal((await w.tick()).reason, 'idle');
});

test('two workers: exactly one claims a job; one worker runs one job at a time', async () => {
  await cleared();
  const slow = goodSteps().flatMap((x, i) => (i === 1 ? [x, { kind: 'sleep', ms: 600 }] : [x]));
  const a = await queueBest(slow);
  const b = await queueBest(slow);
  const w1 = worker();
  const w2 = worker();
  const t1 = w1.tick();
  await until(async () => (await jobRow(a.jobId)).status === 'running');
  // While w1 holds job a, w2 can't take a; it takes b. w1 never holds two at once.
  const t2 = w2.tick();
  await until(async () => (await jobRow(b.jobId)).status === 'running');
  assert.equal(w1.current.id, a.jobId);
  assert.equal(w2.current.id, b.jobId);
  const [r1, r2] = await Promise.all([t1, t2]);
  assert.equal(r1.jobId, a.jobId);
  assert.equal(r2.jobId, b.jobId);
  assert.equal(Number((await jobRow(a.jobId)).attempts), 1);
  assert.equal(Number((await jobRow(b.jobId)).attempts), 1);

  // Same job, two workers racing on it: one claim.
  const c = await queueBest(slow);
  const w3 = worker();
  const w4 = worker();
  const both = await Promise.all([w3.tick(), w4.tick()]);
  assert.deepEqual(both.map((x) => x.claimed).sort(), [false, true]);
  assert.equal(Number((await jobRow(c.jobId)).attempts), 1);
  assert.equal((await jobRow(c.jobId)).status, 'done');

  // One at a time: with two queued, a single tick runs one; the other stays queued until the next tick.
  const d = await queueBest(slow);
  const e = await queueBest(slow);
  const w5 = worker();
  const first = w5.tick();
  await until(async () => (await jobRow(d.jobId)).status === 'running');
  assert.equal((await jobRow(e.jobId)).status, 'queued');
  assert.equal((await first).jobId, d.jobId);
  assert.equal((await jobRow(e.jobId)).status, 'queued');
  assert.equal((await w5.tick()).jobId, e.jobId);
});

test('the worker heartbeats while it holds a job', async () => {
  await cleared();
  const steps = goodSteps().flatMap((x, i) => (i === 1 ? [x, { kind: 'sleep', ms: 900 }] : [x]));
  const { jobId } = await queueBest(steps);
  const w = worker({ WORKER_HEARTBEAT_MS: '100' });
  const run = w.tick();
  await until(async () => (await jobRow(jobId)).status === 'running');
  const seen = new Set();
  for (let i = 0; i < 12; i++) { seen.add(new Date((await jobRow(jobId)).heartbeat_at).getTime()); await sleep(70); }
  await run;
  assert.ok(seen.size >= 3, `heartbeats seen: ${seen.size}`);
});

test('a worker that died leaves a stale heartbeat; the next claim resumes the same run and charges only what was metered', async () => {
  await cleared();
  const { client, id, jobId } = await queueBest(goodSteps().flatMap((x, i) => (i === 1 ? [x, { kind: 'sleep', ms: 20_000 }] : [x])));
  const dead = worker();
  const run = dead.tick();
  await until(async () => (await engineRow(jobId))?.calls >= 1);
  // The process dies: its engine stops without touching the DB, and its heartbeat goes stale.
  await dead.ctx.engine.close();
  await sql()('UPDATE jobs SET heartbeat_at = $2::timestamptz WHERE id = $1', [jobId, new Date(Date.now() - 120_000).toISOString()]);
  const spentBefore = await dead.ctx.engine.spent(jobId);
  assert.ok(spentBefore > 0);
  const fresh = worker();
  setEngine(goodSteps());
  const out = await fresh.tick();
  assert.equal(out.jobId, jobId);
  const st = await waitStatus(client, id, { timeoutMs: 15_000 });
  assert.equal(st.data.status, 'done', JSON.stringify(st.data));
  const spentAfter = await fresh.ctx.engine.spent(jobId);
  const metered = (await sql()("SELECT COALESCE(SUM(actual_micros), 0)::bigint AS m FROM reservations WHERE idempotency_key LIKE $1 AND state = 'settled'", [`job:${jobId}:gw:%`]))[0].m;
  assert.equal(Number(spentAfter), Number(metered));
  run.catch(() => {});
  await Promise.race([run, sleep(3000)]);
});

test('the kill switch and pause generation block every claim; a kill stops a running build, a pause lets it finish', async () => {
  await cleared();
  const w = worker();
  const { jobId } = await queueBest();
  await sql()('UPDATE incident_kill SET tripped_at = $1::timestamptz WHERE id = 1', [new Date().toISOString()]);
  assert.equal(await stopReason(w.ctx), 'kill');
  assert.equal((await w.tick()).claimed, false);
  assert.equal((await jobRow(jobId)).status, 'queued');
  await clearKillSwitch(sql());
  await sql()("INSERT INTO switches (name, on_since) VALUES ('pause_generation', now()) ON CONFLICT (name) DO UPDATE SET on_since = now()");
  assert.equal((await w.tick()).claimed, false);
  assert.equal((await jobRow(jobId)).status, 'queued');
  await cleared();
  await w.tick(); // runs the queued one

  // Mid-run: the kill switch fails the job as a tripwire and stops the engine.
  const slow = goodSteps().flatMap((x, i) => (i === 1 ? [x, { kind: 'sleep', ms: 20_000 }] : [x]));
  const k = await queueBest(slow);
  const run = w.tick();
  await until(async () => (await engineRow(k.jobId))?.state === 'running');
  await sql()('UPDATE incident_kill SET tripped_at = $1::timestamptz WHERE id = 1', [new Date().toISOString()]);
  await run;
  assert.equal((await jobRow(k.jobId)).status, 'failed');
  assert.equal((await jobRow(k.jobId)).error_code, 'tripwire');
  assert.ok(['stopped', 'failed'].includes((await engineRow(k.jobId)).state));
  await cleared();

  // Mid-run: pause generation lets the current job finish (section 6), and blocks the next claim.
  const shortSlow = goodSteps().flatMap((x, i) => (i === 1 ? [x, { kind: 'sleep', ms: 2_500 }] : [x]));
  const p = await queueBest(shortSlow);
  const next = await queueBest(shortSlow);
  setEngine(shortSlow);
  const run2 = w.tick();
  await until(async () => (await engineRow(p.jobId))?.state === 'running');
  await sql()("INSERT INTO switches (name, on_since) VALUES ('pause_generation', now()) ON CONFLICT (name) DO UPDATE SET on_since = now()");
  await run2;
  assert.equal((await jobRow(p.jobId)).status, 'done');
  assert.equal((await engineRow(p.jobId)).state, 'ready');
  assert.equal((await w.tick()).claimed, false);
  assert.equal((await jobRow(next.jobId)).status, 'queued');
  await cleared();
  await w.tick();
});

test('host tripwires: a decoy read reported on the socket records an incident and sets the kill switch; other paths are ignored', async () => {
  await cleared();
  const w = worker();
  const sock = join(dir, 'run', 'tripwire.sock');
  const decoys = { aws: join(dir, 'home', '.aws', 'credentials'), ssh: join(dir, 'home', '.ssh', 'id_ed25519'), env: join(dir, 'engine', '.env') };
  const host = await startHostTripwires(w.ctx, { socketPath: sock, decoys });
  try {
    assert.deepEqual(host.files.map((f) => f.path).sort(), Object.values(decoys).sort());
    const say = (line) => new Promise((resolve, reject) => {
      const c = connect(sock, () => c.write(`${line}\n`));
      c.setEncoding('utf8');
      c.once('data', (d) => { resolve(d.trim()); c.end(); });
      c.once('error', reject);
    });
    assert.equal(await say(JSON.stringify({ path: '/etc/hostname' })), 'ignored');
    assert.equal(await killSwitchOn(sql()), false);
    assert.equal(await say(JSON.stringify({ path: decoys.ssh })), 'tripped');
    assert.equal(await killSwitchOn(sql()), true);
    const inc = await sql()("SELECT tripwire, seen FROM incidents WHERE tripwire = 'host_file' ORDER BY at DESC LIMIT 1");
    assert.match(inc[0].seen, /id_ed25519/);
    // The honey endpoint is live on loopback and trips too.
    await clearKillSwitch(sql());
    await fetch(host.honeyUrl).catch(() => {});
    await until(() => killSwitchOn(sql()));
  } finally { await host.close(); await cleared(); }
});

test('deployed (Netlify or the worker), a missing I7_SECRET and WORKER_SECRET refuses to start; locally a random one is fine', async () => {
  const { createContext } = await import('../lib/context.mjs');
  for (const env of [{ NETLIFY: 'true' }, { CONTEXT: 'production' }, { I7_DEPLOYED: '1' }]) {
    assert.throws(() => createContext({ env: { PROVIDER: 'fake', ...env }, sql: sql() }), /I7_SECRET or WORKER_SECRET must be set/, JSON.stringify(env));
    assert.ok(createContext({ env: { PROVIDER: 'fake', ...env, I7_SECRET: 'x'.repeat(32) }, sql: sql() }).secret);
    assert.ok(createContext({ env: { PROVIDER: 'fake', ...env, WORKER_SECRET: 'w'.repeat(32) }, sql: sql() }).secret);
  }
  // The worker always runs deployed.
  assert.throws(() => createWorker({ env: { PROVIDER: 'fake', ENGINE: 'fake', I7_DEPLOYED: '1' }, sql: sql() }), /must be set/);
  const a = createContext({ env: { PROVIDER: 'fake' }, sql: sql() });
  const b = createContext({ env: { PROVIDER: 'fake' }, sql: sql() });
  assert.notEqual(a.secret, b.secret);
});

test('the i7_worker role: only its tables, projects and visitors read-only, no DELETE', async () => {
  const w = asWorker();
  for (const q of ['SELECT * FROM shares', 'SELECT * FROM reports', 'SELECT * FROM imports', 'SELECT * FROM import_pending', 'SELECT * FROM search_results',
    'SELECT * FROM spec_feedback', 'UPDATE projects SET current_version = 1', 'INSERT INTO visitors (id) VALUES (gen_random_uuid())',
    'DELETE FROM projects', 'DELETE FROM jobs', 'DELETE FROM versions', 'DELETE FROM incidents', 'DELETE FROM engine_runs', "UPDATE switches SET on_since = now()",
    "UPDATE visitors SET under18 = false", "UPDATE projects SET spec_rev = 0", 'CREATE TABLE x (a int)',"INSERT INTO approvals (id) VALUES (gen_random_uuid())"]) {
    await assert.rejects(w(q), /permission denied|does not exist/, q);
  }
  for (const q of ['SELECT * FROM visitors', 'SELECT * FROM projects', 'SELECT * FROM jobs', 'SELECT * FROM approvals',
    'SELECT * FROM switches', 'SELECT * FROM incident_kill', 'SELECT * FROM engine_runs', 'SELECT * FROM ledger_total',
    'SELECT i7_set_current_version(gen_random_uuid(), 1, now())']) {
    await w(q);
  }
});
