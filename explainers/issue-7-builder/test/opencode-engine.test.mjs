// ENGINE=opencode (CONTRACT_BAKEOFF section 1) through the same adapter as OpenHands. The full runs start the real
// i7-opencode container (exactly `docker run ...containerArgs(...) image cmd`) against a gateway whose explicit upstream is
// a local fake OpenAI server, so they cost nothing; they're opt-in with DOCKER_TESTS=1 like the other container tests.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createContext } from '../lib/context.mjs';
import { pgliteSql } from '../lib/db.mjs';
import { memoryDatabase } from '../lib/migrate.mjs';
import { createEngine } from '../lib/engine/index.mjs';
import { containerName } from '../lib/engine/sandbox.mjs';
import { OPENCODE_IMAGE, OPENCODE_COMMAND } from '../lib/engine/opencode.mjs';
import { meterMicros } from '../lib/engine/gateway.mjs';
import { B_INDEX, B_GAME, B_APP } from './best-fixtures.mjs';

const docker = process.env.DOCKER_TESTS === '1';
const skip = docker ? false : 'set DOCKER_TESTS=1 (runs real containers)';
const SPEC = { title: 'Gift', behaviors: [{ id: 'b1', when: 'they tap Open', then: 'the message shows' }, { id: 'b2', when: 'they tap Seal', then: 'it hides' }] };
const req = (runId, extra = {}) => ({ runId, projectId: 'p', approvalId: 'a', specHash: 'h', spec: SPEC, maxMicros: 500_000, tier: 'best', ...extra });

let upstream; let script = []; let calls = 0; let usage = { prompt_tokens: 120, completion_tokens: 30 };
before(async () => {
  upstream = createServer(async (rq, rs) => {
    for await (const c of rq) void c; // drain
    const msg = script[calls] || { role: 'assistant', content: 'Done.' };
    calls += 1;
    rs.writeHead(200, { 'content-type': 'application/json' });
    rs.end(JSON.stringify({ id: `x${calls}`, object: 'chat.completion', model: 'm', choices: [{ index: 0, message: msg, finish_reason: msg.tool_calls ? 'tool_calls' : 'stop' }], usage }));
  });
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
});
after(async () => { await new Promise((r) => upstream.close(() => r())); });

async function setup(env = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'i7-oc-'));
  const ctx = createContext({ env: { PROVIDER: 'fake', ENGINE: 'opencode', ENGINE_DATA_DIR: dir, ...env }, sql: pgliteSql(await memoryDatabase()),
    upstream: { url: `http://127.0.0.1:${upstream.address().port}/v1`, key: 'fake-upstream-key' } });
  ctx.dataDir = dir;
  const engine = createEngine(ctx);
  return { ctx, engine, dir, close: async () => { await engine.close(); rmSync(dir, { recursive: true, force: true }); } };
}
async function settle(engine, runId, ms = 150_000) {
  const t0 = Date.now();
  for (;;) {
    const s = await engine.status(runId);
    if (!['queued', 'running'].includes(s.state)) return s;
    if (Date.now() - t0 > ms) throw new Error(`still ${s.state}`);
    await new Promise((r) => setTimeout(r, 300));
  }
}
const write = (id, path, content) => ({ role: 'assistant', content: null, tool_calls: [{ id, type: 'function', function: { name: 'write', arguments: JSON.stringify({ filePath: `/workspace/out/${path}`, content }) } }] });

test('the OpenCode image and command are pinned and built from this repo', () => {
  assert.equal(OPENCODE_IMAGE, 'i7-opencode:1.19.5');
  assert.deepEqual([...OPENCODE_COMMAND], ['node', '/driver/oc-driver.mjs']);
});

test('a missing OpenCode image ends the run engine_unavailable with nothing charged', async () => {
  const s = await setup({ OPENCODE_IMAGE: 'i7-no-such-opencode-image:none' });
  try {
    await s.engine.start(req('oc-missing'));
    const st = await settle(s.engine, 'oc-missing', 30_000);
    assert.equal(st.state, 'failed');
    assert.equal(st.error.code, 'engine_unavailable');
    assert.equal(await s.engine.spent('oc-missing'), 0);
  } finally { await s.close(); }
});

test('an image whose command crashes before doing anything ends engine_error, charged only what was metered', { skip, timeout: 120_000 }, async () => {
  const s = await setup({ OPENCODE_IMAGE: process.env.PROBE_IMAGE || 'node:22-alpine' }); // no /driver/oc-driver.mjs inside
  try {
    await s.engine.start(req('oc-crash'));
    const st = await settle(s.engine, 'oc-crash');
    assert.equal(st.state, 'failed');
    assert.equal(st.error.code, 'engine_error');
    assert.equal(await s.engine.spent('oc-crash'), 0);
  } finally { await s.close(); }
});

test('a full OpenCode run: real container, gateway-only model calls, honest events, a checked bundle', { skip, timeout: 200_000 }, async () => {
  calls = 0;
  usage = { prompt_tokens: 120, completion_tokens: 30 };
  script = [
    { role: 'assistant', content: 'Plan: index.html, style.css, game.js, app.js.', tool_calls: write('w1', 'index.html', B_INDEX).tool_calls },
    write('w2', 'style.css', 'body{font-family:system-ui;min-height:100dvh}'),
    write('w3', 'game.js', B_GAME),
    write('w4', 'app.js', B_APP),
    { role: 'assistant', content: null, tool_calls: [{ id: 'r1', type: 'function', function: { name: 'bash', arguments: JSON.stringify({ command: 'ls /workspace/out', description: 'list' }) } }] },
    { role: 'assistant', content: 'All four files are written.' },
  ];
  const s = await setup();
  try {
    await s.engine.start(req('oc-full'));
    const st = await settle(s.engine, 'oc-full');
    assert.equal(st.state, 'ready', JSON.stringify(st));
    assert.deepEqual(st.bundle.files.map((f) => f.path).sort(), ['app.js', 'game.js', 'index.html', 'style.css']);
    const kinds = st.events.map((e) => `${e.kind}:${e.text}`);
    assert.equal(kinds[0], 'plan:Plan: index.html, style.css, game.js, app.js.');
    for (const f of ['index.html', 'style.css', 'game.js', 'app.js']) assert.ok(kinds.includes(`write:${f}`), kinds.join(' | '));
    assert.ok(kinds.includes('run:ls /workspace/out'));
    assert.ok(kinds.at(-1).startsWith('done:'));
    assert.ok(!kinds.some((k) => k.includes('All four files are written')), 'a closing summary is not invented as a plan');
    assert.equal(kinds.filter((k) => k.startsWith('plan:')).length, 1);
    // Every model call went through the gateway and was metered from the upstream's usage.
    assert.equal(calls, script.length);
    assert.equal(await s.engine.spent('oc-full'), calls * meterMicros({ promptTokens: 120, outputTokens: 30 }));
    const left = spawnSync('docker', ['ps', '-aq', '--filter', `name=${containerName('oc-full')}`], { encoding: 'utf8' });
    assert.equal(left.stdout.trim(), '');
  } finally { await s.close(); }
});

test('OpenCode hits the same gateway cap: past maxMicros the call gets 402 and the run ends cap_reached', { skip, timeout: 200_000 }, async () => {
  calls = 0;
  script = Array.from({ length: 20 }, (_, i) => ({ role: 'assistant', content: null, tool_calls: [{ id: `l${i}`, type: 'function', function: { name: 'bash', arguments: JSON.stringify({ command: 'true', description: 'x' }) } }] }));
  usage = { prompt_tokens: 100, completion_tokens: 8000 }; // ~48k micros a call, against a ~125k worst-case reserve
  const s = await setup();
  try {
    await s.engine.start(req('oc-cap', { maxMicros: 200_000 }));
    const st = await settle(s.engine, 'oc-cap');
    assert.equal(st.state, 'failed');
    assert.equal(st.error.code, 'cap_reached');
    assert.ok(calls >= 1 && calls < 20, `forwarded ${calls}`);
    assert.ok((await s.engine.spent('oc-cap')) <= 200_000);
    assert.equal(await s.engine.spent('oc-cap'), calls * meterMicros({ promptTokens: 100, outputTokens: 8000 }));
  } finally { await s.close(); }
});
