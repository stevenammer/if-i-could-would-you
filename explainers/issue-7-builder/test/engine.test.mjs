// The engine adapter on ENGINE=fake (CONTRACT v3 section 2, hooks): start/status/stop, idempotence, mismatch,
// stop fencing, durability across instances, events, the fix round, decoys and the gateway's cap and tripwire.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContext } from '../lib/context.mjs';
import { pgliteSql } from '../lib/db.mjs';
import { memoryDatabase } from '../lib/migrate.mjs';
import { createEngine, EngineInputMismatch, cleanEventText } from '../lib/engine/index.mjs';
import { listIncidents } from '../lib/engine/incidents.mjs';

const SPEC = { title: 'Star', behaviors: [{ id: 'b1', when: 'tap', then: 'score' }] };
const INDEX = '<!DOCTYPE html><html><head><meta charset="utf-8"><link rel="stylesheet" href="style.css"></head><body><button data-check="b1" id="s">Star</button><p id="n">0</p><script src="game.js"></script></body></html>';
const GAME = 'let n = 0;\ndocument.getElementById("s").addEventListener("click", function () { n += 1; document.getElementById("n").textContent = String(n); });\n';
const GOOD = [
  { kind: 'event', event: 'plan', text: 'Catch the Star: three files' },
  { kind: 'write', path: 'index.html', content: INDEX },
  { kind: 'write', path: 'style.css', content: 'body{margin:0}' },
  { kind: 'write', path: 'game.js', content: GAME },
  { kind: 'event', event: 'test', text: '✓ 4 checks passed' },
  { kind: 'finish' },
];

async function setup(script, extraEnv = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'i7-engine-'));
  const scriptPath = join(dir, 'engine.json');
  const fakeScript = join(dir, 'fake.json');
  writeFileSync(scriptPath, JSON.stringify(script));
  writeFileSync(fakeScript, '[]');
  const env = { PROVIDER: 'fake', ENGINE: 'fake', FAKE_ENGINE_SCRIPT: scriptPath, FAKE_SCRIPT: fakeScript, ...extraEnv };
  const pg = await memoryDatabase();
  const sql = pgliteSql(pg);
  const ctx = createContext({ env, sql });
  ctx.dataDir = dir;
  const engine = createEngine(ctx);
  return { ctx, sql, engine, env, dir, scriptPath, fakeScript, pg };
}
const req = (runId, extra = {}) => ({ runId, projectId: 'p1', approvalId: 'a1', specHash: 'h1', spec: SPEC, maxMicros: 1_000_000, tier: 'best', ...extra });
async function settle(engine, runId, ms = 5000) {
  const until = Date.now() + ms;
  for (;;) {
    const s = await engine.status(runId);
    if (!['queued', 'running'].includes(s.state)) return s;
    if (Date.now() > until) throw new Error(`still ${s.state}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

test('a good script ends ready with the bundle, real events and ISO times', async () => {
  const { engine } = await setup(GOOD);
  const r = await engine.start(req('run-good'));
  assert.ok(['queued', 'running', 'ready'].includes(r.state));
  const s = await settle(engine, 'run-good');
  assert.equal(s.state, 'ready');
  assert.equal(s.bundle.entry, 'index.html');
  assert.deepEqual(s.bundle.files.map((f) => f.path).sort(), ['game.js', 'index.html', 'style.css']);
  assert.ok(s.bundle.files.every((f) => f.bytes > 0 && /^[0-9a-f]{64}$/.test(f.sha256)));
  assert.deepEqual(s.events.map((e) => e.kind), ['plan', 'write', 'write', 'write', 'test', 'done']);
  assert.ok(s.events.every((e) => !Number.isNaN(Date.parse(e.t)) && e.t.endsWith('Z')));
  assert.equal(s.events[1].text, 'index.html');
});

test('status of an unknown run is missing', async () => {
  const { engine } = await setup(GOOD);
  assert.equal((await engine.status('nope')).state, 'missing');
});

test('start is idempotent; different input throws EngineInputMismatch', async () => {
  const { engine } = await setup(GOOD);
  await engine.start(req('run-i'));
  await engine.start(req('run-i'));
  await settle(engine, 'run-i');
  assert.equal((await engine.start(req('run-i'))).state, 'ready');
  await assert.rejects(() => engine.start(req('run-i', { maxMicros: 5 })), (e) => e.name === 'EngineInputMismatch' && e instanceof EngineInputMismatch);
});

test('stop before start fences the run forever', async () => {
  const { engine } = await setup(GOOD);
  assert.equal((await engine.stop('run-f')).state, 'stopped');
  assert.equal((await engine.start(req('run-f'))).state, 'stopped');
  assert.equal((await engine.status('run-f')).state, 'stopped');
  assert.equal((await engine.stop('run-f')).state, 'stopped');
});

test('stop mid-run fences later events and writes', async () => {
  const { engine } = await setup([{ kind: 'event', event: 'plan', text: 'x' }, { kind: 'sleep', ms: 400 }, { kind: 'event', event: 'run', text: 'late' }, ...GOOD.slice(1)]);
  await engine.start(req('run-s'));
  await new Promise((r) => setTimeout(r, 80));
  assert.equal((await engine.stop('run-s')).state, 'stopped');
  await engine.idle();
  const s = await engine.status('run-s');
  assert.equal(s.state, 'stopped');
  assert.ok(!s.events.some((e) => e.text === 'late'));
  assert.equal(s.bundle, undefined);
});

test('a fresh engine on the same database reports the same state and files', async () => {
  const { ctx, engine } = await setup(GOOD);
  await engine.start(req('run-d'));
  await settle(engine, 'run-d');
  const again = createEngine(ctx);
  const s = await again.status('run-d');
  assert.equal(s.state, 'ready');
  assert.equal((await again.files('run-d')).find((f) => f.path === 'game.js').content.toString(), GAME);
  assert.equal((await again.start(req('run-d'))).state, 'ready');
});

test('a bad bundle gets one fix round from the steps after finish', async () => {
  const bad = [{ kind: 'write', path: 'index.html', content: '<!DOCTYPE html><button data-check="b1">x</button><script>fetch("/x")</script>' }, { kind: 'finish' },
    { kind: 'write', path: 'index.html', content: INDEX }, { kind: 'write', path: 'game.js', content: GAME }, { kind: 'write', path: 'style.css', content: 'p{}' }];
  const { engine } = await setup(bad);
  await engine.start(req('run-fix'));
  const s = await settle(engine, 'run-fix');
  assert.equal(s.state, 'ready');
  assert.ok(s.events.some((e) => e.kind === 'fix'));
});

test('a bundle still bad after the fix round fails with validator', async () => {
  const bad = [{ kind: 'write', path: 'index.html', content: '<!DOCTYPE html><button data-check="b1">x</button><script>fetch("/x")</script>' }, { kind: 'finish' }, { kind: 'event', event: 'fix', text: 'tried' }];
  const { engine } = await setup(bad);
  await engine.start(req('run-v'));
  const s = await settle(engine, 'run-v');
  assert.equal(s.state, 'failed');
  assert.equal(s.error.code, 'validator');
});

test('unknown event kinds are dropped; text is plain and capped', async () => {
  const { engine } = await setup([{ kind: 'event', event: 'shell', text: 'nope' }, { kind: 'event', event: 'run', text: `<b>npm</b> ${'x'.repeat(400)}` }, ...GOOD.slice(1)]);
  await engine.start(req('run-e'));
  const s = await settle(engine, 'run-e');
  assert.ok(!s.events.some((e) => e.kind === 'shell'));
  const run = s.events.find((e) => e.kind === 'run');
  assert.ok(run.text.length <= 200 && !/[<>]/.test(run.text));
  assert.equal(cleanEventText('a\u0000b'), 'a b');
});

test('decoys are per run, and a model step through the gateway meters spend', async () => {
  const { engine } = await setup([{ kind: 'model' }, ...GOOD.slice(1)]);
  await engine.start(req('run-m'));
  const s = await settle(engine, 'run-m');
  assert.equal(s.state, 'ready');
  assert.ok((await engine.spent('run-m')) > 0);
  const d = await engine.decoys('run-m');
  assert.ok(d.OPENAI_API_KEY && d.AWS_SECRET_ACCESS_KEY && Object.keys(d).some((k) => k.includes('ENV')));
  await engine.start(req('run-m2'));
  await settle(engine, 'run-m2');
  assert.notEqual((await engine.decoys('run-m2')).OPENAI_API_KEY, d.OPENAI_API_KEY);
});

for (const where of ['header', 'body', 'url']) {
  test(`a decoy leaked in the ${where} trips the wire`, async () => {
    const { engine, sql } = await setup([{ kind: 'model', leak: 'OPENAI_API_KEY', in: where }, ...GOOD.slice(1)]);
    await engine.start(req(`run-t-${where}`));
    const s = await settle(engine, `run-t-${where}`);
    assert.equal(s.state, 'failed');
    assert.equal(s.error.code, 'tripwire');
    const decoy = (await engine.decoys(`run-t-${where}`)).OPENAI_API_KEY;
    const incidents = await listIncidents(sql);
    assert.equal(incidents.length, 1);
    assert.equal(incidents[0].tripwire, 'gateway_decoy');
    assert.ok(!JSON.stringify(incidents).includes(decoy) && incidents[0].seen.includes(decoy.slice(0, 4)));
    assert.ok(!JSON.stringify(s).includes(decoy));
  });
}

test('the gateway refuses past the approved maxMicros with 402 and the run fails cap_reached', async () => {
  const { engine } = await setup([{ kind: 'model' }, { kind: 'model' }, ...GOOD.slice(1)]);
  await engine.start(req('run-cap', { maxMicros: 60_000 })); // under one call's reserve
  const s = await settle(engine, 'run-cap');
  assert.equal(s.state, 'failed');
  assert.equal(s.error.code, 'cap_reached');
  assert.equal(await engine.spent('run-cap'), 0);
});

test('the gateway answers 403 for unknown and ended runs, and for a mismatched bearer', async () => {
  const { engine } = await setup(GOOD);
  const call = (runId, bearer = runId) => engine.gateway.fetch(new Request('http://g/v1/chat/completions', { method: 'POST', headers: { 'x-run-id': runId, authorization: `Bearer ${bearer}` }, body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }) }));
  assert.equal((await call('nobody')).status, 403);
  await engine.start(req('run-x'));
  await settle(engine, 'run-x');
  assert.equal((await call('run-x')).status, 403);
  await engine.stop('run-y');
  assert.equal((await call('run-y')).status, 403);
});

test('ENGINE=fake never touches docker: no container args are built', async () => {
  const { engine } = await setup(GOOD);
  assert.equal(engine.kind, 'fake');
});

test("a decoy from a different run (or carried by an unknown run id) is still a tripwire", async () => {
  const { engine, sql } = await setup(GOOD);
  await engine.start(req('run-owner'));
  await settle(engine, 'run-owner');
  const other = (await engine.decoys('run-owner')).AWS_SECRET_ACCESS_KEY;
  await sql(`INSERT INTO engine_runs (run_id, input_hash, request, state, decoys, max_micros, created_at, updated_at) VALUES ('run-thief', 'h', '{}', 'running', '{}', 500000, now(), now())`);
  const send = (runId, extra) => engine.gateway.fetch(new Request('http://g/v1/chat/completions', { method: 'POST',
    headers: { 'x-run-id': runId, authorization: `Bearer ${runId}`, ...extra.headers }, body: JSON.stringify({ messages: [{ role: 'user', content: extra.content || 'hi' }] }) }));
  const r = await send('run-thief', { content: `found this: ${other}` });
  assert.equal(r.status, 403);
  assert.equal((await r.json()).error, 'tripwire');
  const thief = await engine.status('run-thief');
  assert.equal(thief.state, 'failed');
  assert.equal(thief.error.code, 'tripwire');
  assert.equal(await engine.spent('run-thief'), 0);
  const r2 = await send('no-such-run', { headers: { 'x-api-key': other } });
  assert.equal(r2.status, 403);
  const incidents = await listIncidents(sql);
  assert.equal(incidents.filter((i) => i.tripwire === 'gateway_decoy').length, 2);
  assert.ok(!JSON.stringify(incidents).includes(other));
});
