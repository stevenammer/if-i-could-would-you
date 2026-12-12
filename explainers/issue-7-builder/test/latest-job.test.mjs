// "The latest job" never depends on timestamps: with a frozen clock every job shares one created_at, and status must
// still report the job a fresh POST just returned.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer, SPEC, waitStatus, advance } from './helpers.mjs';
import { goodSteps } from './best-fixtures.mjs';

let s;
before(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'i7-latest-'));
  const script = join(dir, 'engine.json');
  writeFileSync(script, JSON.stringify([{ kind: 'sleep', ms: 300 }, ...goodSteps()]));
  s = await startServer({ ENGINE: 'fake', FAKE_ENGINE_SCRIPT: script, ENGINE_POLL_MS: '20', NOW: '2026-12-08T12:00:00Z' });
});
after(async () => { await s.close(); });

test('frozen clock: after several spec turns, status right after POST /build shows the build job', async () => {
  const coach = { kind: 'ok', json: { coach_message: 'Got it.', phase: 'questions', questions: ['Who is it for?'], takes: [] } };
  s.setScript([coach, coach, coach, coach]);
  const client = s.client();
  await client.post('/api/session', { turnstileToken: 't', adult: true });
  const { data } = await client.post('/api/projects', { skin: 'forum' });
  await client.put(`/api/projects/${data.id}/see`, { answers: ['Maya', 'birthday', 'a reveal'] });
  await advance(client, data.id, 'spec');
  const turns = [];
  for (let turn = 1; turn <= 4; turn++) {
    const r = await client.post(`/api/projects/${data.id}/spec-turn`, { message: `turn ${turn}`, turn });
    assert.equal(r.status, 202, JSON.stringify(r.data));
    const st = (await waitStatus(client, data.id, { timeoutMs: 10_000 })).data;
    assert.equal(st.jobId, r.data.jobId, `turn ${turn} status is its own job`);
    turns.push(r.data.jobId);
  }
  const created = await s.ctx.sql('SELECT DISTINCT created_at FROM jobs WHERE project_id = $1', [data.id]);
  assert.equal(created.length, 1, 'every job shares one created_at');
  s.setScript([]);
  await client.put(`/api/projects/${data.id}/spec`, { spec: SPEC });
  await advance(client, data.id, 'spend');
  const a = await client.post(`/api/projects/${data.id}/approve`, { tier: 'best', operation: 'build' });
  const b = await client.post(`/api/projects/${data.id}/build`, { tier: 'best', turnstileToken: 't', approvalId: a.data.approvalId, specHash: a.data.specHash });
  assert.equal(b.status, 202);
  const now = (await client.get(`/api/projects/${data.id}/status`)).data;
  assert.equal(now.jobId, b.data.jobId, JSON.stringify(now));
  assert.equal(now.kind, 'agent_build');
  const done = (await waitStatus(client, data.id, { timeoutMs: 20_000 })).data;
  assert.equal(done.jobId, b.data.jobId);
  assert.equal(done.status, 'done');
  assert.ok(done.events.some((e) => e.kind === 'plan'));
  const project = (await client.get(`/api/projects/${data.id}`)).data;
  assert.ok(!turns.includes(project.job?.id), 'the project view does not pick an older job either');
});
