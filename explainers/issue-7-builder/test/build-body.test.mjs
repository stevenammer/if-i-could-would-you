// POST /build ignores every field it doesn't define: a reader can't pick the engine, the provider, the cap or the sandbox.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer, SPEC, waitStatus, advance } from './helpers.mjs';
import { goodSteps } from './best-fixtures.mjs';

// The configured engine's own plan text, with the line breaks and spacing an engine might really write.
const PLAN = 'fake engine plan 7f3a:\n  1. index.html\n  2. style.css,  game.js, app.js';
import { AGENT } from '../lib/caps.mjs';

let s; let engineScript;
before(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'i7-body-'));
  engineScript = join(dir, 'engine.json');
  writeFileSync(engineScript, JSON.stringify([{ kind: 'event', event: 'plan', text: PLAN }, ...goodSteps().slice(1)]));
  s = await startServer({ ENGINE: 'fake', FAKE_ENGINE_SCRIPT: engineScript, ENGINE_POLL_MS: '20' });
});
after(async () => { await s.close(); });

test('extra build-body fields are ignored; the configured engine runs and its plan event shows when done', async () => {
  const client = s.client();
  await client.post('/api/session', { turnstileToken: 't', adult: true });
  const { data } = await client.post('/api/projects', { skin: 'terminal' });
  await client.put(`/api/projects/${data.id}/see`, { answers: ['Maya', 'birthday', 'a reveal'] });
  await advance(client, data.id, 'spec');
  await client.put(`/api/projects/${data.id}/spec`, { spec: SPEC });
  await advance(client, data.id, 'spend');
  const EXTRA = { maxMicros: 1e15, engine: 'openhands', provider: 'opus', ENGINE: 'openhands', network: 'host', caps: { person: 1e12 } };
  const a = await client.post(`/api/projects/${data.id}/approve`, { tier: 'best', operation: 'build', ...EXTRA });
  const b = await client.post(`/api/projects/${data.id}/build`, { tier: 'best', turnstileToken: 't', approvalId: a.data.approvalId, specHash: a.data.specHash,
    maxMicros: 1e15, engine: 'openhands', provider: 'opus', ENGINE: 'openhands', network: 'host', caps: { person: 1e12 } });
  assert.equal(b.status, 202, JSON.stringify(b.data));
  const st = (await waitStatus(client, data.id, { timeoutMs: 20_000 })).data;
  assert.equal(st.status, 'done', JSON.stringify(st));
  assert.ok(st.events.some((e) => e.kind === 'plan' && e.text === PLAN), JSON.stringify(st.events));
  const run = (await s.ctx.sql('SELECT request, max_micros FROM engine_runs WHERE run_id = $1', [b.data.jobId]))[0];
  assert.equal(Number(run.max_micros), AGENT.maxMicros);
  const text = JSON.stringify(run.request);
  for (const bad of ['opus', 'host', '1000000000000', 'openhands']) assert.ok(!text.includes(bad), bad);
});
