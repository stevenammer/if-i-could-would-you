// An explicit gateway upstream wins over the fake provider (CONTRACT_V3_HOOKS clarification, Dec 8), and every gateway
// rule holds against it: reserve before forwarding, 402 past maxMicros, metering from the upstream's own usage, 403 for
// unknown, finished or stopped runs with nothing forwarded, the provider key added by the gateway, the agent's bearer kept.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer, SPEC, waitStatus, advance } from './helpers.mjs';
import { goodSteps } from './best-fixtures.mjs';
import { createContext } from '../lib/context.mjs';
import { pgliteSql } from '../lib/db.mjs';
import { memoryDatabase } from '../lib/migrate.mjs';
import { meterMicros } from '../lib/engine/gateway.mjs';

const UP_KEY = 'upstream-provider-key-123';
let upstream; let seen = []; let usage = { prompt_tokens: 10, completion_tokens: 10 };
let s; let engineScript;

before(async () => {
  upstream = createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    seen.push({ url: req.url, headers: req.headers, body });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id: 'x', object: 'chat.completion', model: 'up', choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }], usage }));
  });
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  const dir = mkdtempSync(join(tmpdir(), 'i7-up-'));
  engineScript = join(dir, 'engine.json');
  writeFileSync(engineScript, '[]');
  s = await startServer({ ENGINE: 'fake', FAKE_ENGINE_SCRIPT: engineScript, ENGINE_POLL_MS: '20', AGENT_MAX_MICROS: '200000',
    GATEWAY_PROVIDER: 'openai', GATEWAY_UPSTREAM_URL: `http://127.0.0.1:${upstream.address().port}/v1`, GATEWAY_UPSTREAM_KEY: UP_KEY });
});
after(async () => {
  try { await s?.close(); } finally { await new Promise((r) => upstream.close(() => r())); }
});

async function bestBuild(steps) {
  writeFileSync(engineScript, JSON.stringify(steps));
  s.setScript([]);
  seen = [];
  const client = s.client();
  await client.post('/api/session', { turnstileToken: 't', adult: true });
  const { data } = await client.post('/api/projects', { skin: 'forum' });
  await client.put(`/api/projects/${data.id}/see`, { answers: ['Maya', 'birthday', 'a reveal'] });
  await advance(client, data.id, 'spec');
  await client.put(`/api/projects/${data.id}/spec`, { spec: SPEC });
  await advance(client, data.id, 'spend');
  const a = await client.post(`/api/projects/${data.id}/approve`, { tier: 'best', operation: 'build' });
  const b = await client.post(`/api/projects/${data.id}/build`, { tier: 'best', turnstileToken: 't', approvalId: a.data.approvalId, specHash: a.data.specHash });
  const st = await waitStatus(client, data.id, { timeoutMs: 20_000 });
  return { st: st.data, jobId: b.data.jobId };
}
const sixModels = () => [{ kind: 'event', event: 'plan', text: 'plan' }, ...Array.from({ length: 6 }, () => ({ kind: 'model' })), ...goodSteps().slice(2)];

test('every model call goes to the explicit upstream, with its key, never the agent bearer; metered from its usage', async () => {
  usage = { prompt_tokens: 10, completion_tokens: 10 };
  const r = await bestBuild(sixModels());
  assert.equal(r.st.status, 'done', JSON.stringify(r.st));
  assert.equal(seen.length, 6); // small responses: all six fit under the cap
  for (const call of seen) {
    assert.equal(call.headers.authorization, `Bearer ${UP_KEY}`);
    assert.ok(!JSON.stringify(call.headers).includes(r.jobId), 'the run id/bearer is not forwarded');
    assert.equal(call.url, '/v1/chat/completions');
  }
  assert.ok(!s.calls().some((c) => c.call === 'build'), 'the fake provider served no gateway call');
  const rows = await s.ctx.sql("SELECT actual_micros FROM reservations WHERE idempotency_key LIKE $1 AND state = 'settled'", [`job:${r.jobId}:gw:%`]);
  assert.equal(rows.length, 6);
  for (const row of rows) assert.equal(Number(row.actual_micros), meterMicros({ promptTokens: 10, outputTokens: 10 }));
});

test('402 past maxMicros: bigger upstream usage allows fewer calls, later model steps never run, the run ends cap_reached', async () => {
  usage = { prompt_tokens: 40, completion_tokens: 8000 };
  const r = await bestBuild(sixModels());
  assert.equal(r.st.status, 'failed');
  assert.equal(r.st.errorCode, 'cap_reached');
  assert.ok(seen.length < 6 && seen.length >= 1, `forwarded ${seen.length}`);
  assert.ok(!r.st.events.some((e) => e.kind === 'write'), 'no step after the 402 ran');
  const spent = await s.ctx.engine.spent(r.jobId);
  assert.ok(spent <= 200_000);
  assert.equal(spent, seen.length * meterMicros({ promptTokens: 40, outputTokens: 8000 }));
});

test('403 with nothing forwarded for unknown, finished and stopped runs', async () => {
  usage = { prompt_tokens: 10, completion_tokens: 10 };
  const done = await bestBuild(goodSteps());
  assert.equal(done.st.status, 'done');
  const gw = s.ctx.engine.gateway;
  const call = (runId) => gw.fetch(new Request('http://g/v1/chat/completions', { method: 'POST', headers: { 'x-run-id': runId, authorization: `Bearer ${runId}` }, body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }) }));
  await s.ctx.sql(`INSERT INTO engine_runs (run_id, input_hash, request, state, decoys, max_micros, created_at, updated_at) VALUES ('stop-me', 'h', '{}', 'running', '{}', 100000, now(), now())`);
  await s.ctx.engine.stop('stop-me');
  seen = [];
  for (const id of ['no-such-run', done.jobId, 'stop-me']) assert.equal((await call(id)).status, 403, id);
  assert.equal(seen.length, 0);
});

test('ctx.upstream passed in also wins over PROVIDER=fake', async () => {
  const ctx = createContext({ env: { PROVIDER: 'fake', ENGINE: 'fake' }, sql: pgliteSql(await memoryDatabase()), upstream: { url: `http://127.0.0.1:${upstream.address().port}/v1`, key: UP_KEY } });
  try {
    await ctx.sql(`INSERT INTO engine_runs (run_id, input_hash, request, state, decoys, max_micros, created_at, updated_at) VALUES ('r1', 'h', '{}', 'running', '{}', 200000, now(), now())`);
    seen = [];
    usage = { prompt_tokens: 7, completion_tokens: 3 };
    const res = await ctx.engine.gateway.fetch(new Request('http://g/v1/chat/completions', { method: 'POST', headers: { 'x-run-id': 'r1', authorization: 'Bearer r1' }, body: JSON.stringify({ max_tokens: 100, messages: [{ role: 'user', content: 'hi' }] }) }));
    assert.equal(res.status, 200);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].headers.authorization, `Bearer ${UP_KEY}`);
    assert.equal(await ctx.engine.spent('r1'), meterMicros({ promptTokens: 7, outputTokens: 3 }));
  } finally { await ctx.engine.close?.(); }
});
