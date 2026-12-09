// The OpenHands image (CONTRACT_HOSTING section 2: the portable build in lib/engine/openhands/Dockerfile, the one Oracle
// builds for arm64) runs a full build through the adapter against a gateway whose explicit upstream is a local fake
// OpenAI server, so it costs nothing. Opt-in with DOCKER_TESTS=1. I7_OPENHANDS_TEST_IMAGE picks the image (default:
// the pinned SANDBOX.image), so the same test checks the spike image and the portable one.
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
import { SANDBOX } from '../lib/engine/sandbox.mjs';
import { imageAvailable } from '../lib/engine/openhands.mjs';
import { meterMicros } from '../lib/engine/gateway.mjs';
import { B_INDEX, B_GAME, B_APP } from './best-fixtures.mjs';

const docker = process.env.DOCKER_TESTS === '1';
const IMAGE = process.env.I7_OPENHANDS_TEST_IMAGE || SANDBOX.image;
const skip = !docker ? 'set DOCKER_TESTS=1 (runs real containers)' : (!imageAvailable(IMAGE) ? `image ${IMAGE} missing` : false);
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
  const dir = mkdtempSync(join(tmpdir(), 'i7-ohp-'));
  const ctx = createContext({ env: { PROVIDER: 'fake', ENGINE: 'openhands', OPENHANDS_IMAGE: IMAGE, ENGINE_DATA_DIR: dir, ...env }, sql: pgliteSql(await memoryDatabase()),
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
const call = (id, name, args, content = null) => ({ role: 'assistant', content, tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
const write = (id, path, text, content = null) => call(id, 'file_editor', { command: 'create', path: `/workspace/out/${path}`, file_text: text }, content);


test('a full OpenHands run in the image: real container, gateway-only model calls, events, a checked bundle', { skip, timeout: 240_000 }, async () => {
  calls = 0;
  usage = { prompt_tokens: 120, completion_tokens: 30 };
  script = [
    write('w1', 'index.html', B_INDEX, 'Plan: index.html, style.css, game.js, app.js.'),
    write('w2', 'style.css', 'body{font-family:system-ui;min-height:100dvh}'),
    write('w3', 'game.js', B_GAME),
    write('w4', 'app.js', B_APP),
    call('r1', 'terminal', { command: 'ls /workspace/out' }),
    call('f1', 'finish', { message: 'All four files are written.' }),
  ];
  const s = await setup();
  try {
    await s.engine.start(req('ohp-full'));
    const st = await settle(s.engine, 'ohp-full');
    assert.equal(st.state, 'ready', JSON.stringify(st));
    assert.deepEqual(st.bundle.files.map((f) => f.path).sort(), ['app.js', 'game.js', 'index.html', 'style.css']);
    const kinds = st.events.map((e) => `${e.kind}:${e.text}`);
    for (const f of ['index.html', 'style.css', 'game.js', 'app.js']) assert.ok(kinds.some((k) => k.startsWith('write:') && k.includes(f)), kinds.join(' | '));
    assert.ok(kinds.some((k) => k.startsWith('run:') && k.includes('ls /workspace/out')), kinds.join(' | '));
    // Every model call went through the gateway and was metered from the upstream's usage.
    assert.ok(calls >= script.length - 1, `calls ${calls}`);
    assert.equal(await s.engine.spent('ohp-full'), calls * meterMicros({ promptTokens: 120, outputTokens: 30 }));
    const left = spawnSync('docker', ['ps', '-aq', '--filter', `name=${containerName('ohp-full')}`], { encoding: 'utf8' });
    assert.equal(left.stdout.trim(), '');
  } finally { await s.close(); }
});
