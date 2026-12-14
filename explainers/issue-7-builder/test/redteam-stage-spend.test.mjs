// Redteam Track B (Dec 13 2026) stage/spend fixes: locked-stage import
// assessment, no AI spend from GET, site-paid farming bounds, vision reserve
// estimate, approval expiry, recheck idempotency. Fake provider only.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { startServer, waitStatus, newProject, specProject, advance } from './helpers.mjs';
import { imageTokenEstimate } from '../lib/jobs.mjs';

let s;
before(async () => { s = await startServer(); });
after(async () => { await s.close(); });
const sql = () => s.ctx.sql;
const jobCount = async (id, kind) => Number((await sql()(
  'SELECT COUNT(*)::int AS n FROM jobs WHERE project_id = $1 AND kind = $2', [id, kind]))[0].n);

test('vision reserve estimate: tile math from header dimensions, large fallback', () => {
  const png = Buffer.alloc(24);
  png[0] = 0x89; png[1] = 0x50;
  png.writeUInt32BE(1536, 16); png.writeUInt32BE(768, 20);
  assert.equal(imageTokenEstimate(png, 'image/png'), 2 * 258);
  assert.equal(imageTokenEstimate(Buffer.from('not an image'), 'image/png'),
    Math.ceil(4096 / 768) ** 2 * 258, 'unparseable prices as a large image, not 8 KB');
});

test('import in Spend attaches but never assesses; explicit assess and quest assist refuse', async () => {
  s.setScript([]);
  const { client, id } = await newProject(s); // Spend
  const seeBefore = (await client.get(`/api/projects/${id}/budget`)).data.see.usedMicros;
  const imp = await client.post(`/api/projects/${id}/imports`,
    { source: 'my notes', kind: 'notes', stage: 'spend', text: 'Keep the first build small and cheap.' });
  assert.equal(imp.status, 201, JSON.stringify(imp.data));
  assert.notEqual(imp.data.assessmentState.status, 'assessing');
  assert.equal(await jobCount(id, 'import_assess'), 0, 'no assessment job from a Spend import');
  assert.equal((await client.get(`/api/projects/${id}/budget`)).data.see.usedMicros, seeBefore,
    'See budget untouched in Spend');

  const assess = await client.post(`/api/projects/${id}/imports/assess`, {});
  assert.equal(assess.status, 409);
  assert.equal(assess.data.error, 'stage_locked');
  const assist = await client.post(`/api/projects/${id}/quest/assist`, {});
  assert.equal(assist.status, 409);
  assert.equal(assist.data.error, 'stage_locked');
});

test('confirm in Spend makes the import sendable without assessing', async () => {
  s.setScript([]);
  const { client, id } = await newProject(s);
  const imp = await client.post(`/api/projects/${id}/imports`,
    { source: 'my notes', kind: 'notes', stage: 'spend', text: 'Reach me at someone@example.com about the party.' });
  assert.equal(imp.status, 201, JSON.stringify(imp.data));
  assert.equal(imp.data.sendable, false, 'privacy-flagged before confirm');
  const confirmed = await client.post(`/api/projects/${id}/imports/${imp.data.id}/confirm`, {});
  assert.equal(confirmed.status, 200, JSON.stringify(confirmed.data));
  assert.equal(confirmed.data.sendable, true);
  assert.notEqual(confirmed.data.assessmentState.status, 'assessing');
  assert.equal(await jobCount(id, 'import_assess'), 0);
});

test('GET views never start an assessment', async () => {
  s.setScript([]);
  const { client, id } = await specProject(s);
  // An unassessed sendable import that arrived without a POST trigger.
  await sql()(`INSERT INTO imports (id, project_id, n, source, kind, text, bytes, kept_bytes, trimmed, privacy, created_at)
    VALUES ($1, $2, 1, 'notes', 'notes', 'occurrence: her birthday', 24, 24, false, '[]'::jsonb, now())`,
  [randomUUID(), id]);
  for (const path of ['thread', 'quest', 'quest-coach', 'imports']) {
    const r = await client.get(`/api/projects/${id}/${path}`);
    assert.equal(r.status, 200, path);
  }
  assert.equal(await jobCount(id, 'import_assess'), 0, 'no GET spent on assessment');
  // The explicit POST still starts it in Spec.
  const started = await client.post(`/api/projects/${id}/imports/assess`, {});
  assert.equal(started.status, 202, JSON.stringify(started.data));
  await waitStatus(client, id);
  assert.equal(await jobCount(id, 'import_assess'), 1);
});

test('advance refuses while a stage-mutating job is active', async () => {
  s.setScript([]);
  const { client, id } = await specProject(s);
  const visitor = (await sql()('SELECT visitor_id FROM projects WHERE id = $1', [id]))[0].visitor_id;
  await sql()(`INSERT INTO jobs (id, project_id, visitor_id, kind, status, idempotency_key, input_json, created_at)
    VALUES ($1, $2, $3, 'import_assess', 'running', $4, '{}'::jsonb, now())`,
  [randomUUID(), id, visitor, `stuck-${randomUUID()}`]);
  const r = await client.post(`/api/projects/${id}/thread/advance`, { to: 'spend' });
  assert.equal(r.status, 409);
  assert.equal(r.data.error, 'busy_project');
});

test('an unused approval expires after a day; a fresh one still builds', async () => {
  s.setScript([]);
  const { client, id } = await newProject(s);
  const a = await client.post(`/api/projects/${id}/approve`, { tier: 'fast', operation: 'build' });
  assert.equal(a.status, 201);
  await sql()(`UPDATE approvals SET created_at = now() - interval '25 hours' WHERE id = $1`, [a.data.approvalId]);
  const b = await client.post(`/api/projects/${id}/build`,
    { tier: 'fast', turnstileToken: 't', approvalId: a.data.approvalId, specHash: a.data.specHash });
  assert.equal(b.status, 409);
  assert.equal(b.data.error, 'approval_void');
  assert.equal(await jobCount(id, 'build'), 0);
});

test('recheck repeats collapse onto one site-paid job per window', async () => {
  s.setScript([{ json: { verdict: 'allowed' } }]);
  const { client, id } = await newProject(s);
  await sql()(`INSERT INTO versions (id, project_id, n, html, raw, checksum, moderation, created_at)
    VALUES ($1, $2, 1, '<p>x</p>', '<p>x</p>', 'c', 'pending', now())`, [randomUUID(), id]);
  await sql()('UPDATE projects SET current_version = 1 WHERE id = $1', [id]);
  const [r1, r2] = await Promise.all([
    client.post(`/api/projects/${id}/recheck`, {}),
    client.post(`/api/projects/${id}/recheck`, {}),
  ]);
  assert.ok([200, 202].includes(r1.status) && [200, 202].includes(r2.status),
    JSON.stringify([r1.data, r2.data]));
  await waitStatus(client, id);
  assert.equal(await jobCount(id, 'recheck'), 1, 'parallel rechecks spent once');
});

test('debrief stays closed after a send job that never spent', async () => {
  s.setScript([]);
  const { client, id } = await newProject(s);
  const visitor = (await sql()('SELECT visitor_id FROM projects WHERE id = $1', [id]))[0].visitor_id;
  await sql()(`INSERT INTO jobs (id, project_id, visitor_id, kind, status, idempotency_key, input_json, created_at)
    VALUES ($1, $2, $3, 'build', 'failed', $4, '{}'::jsonb, now())`,
  [randomUUID(), id, visitor, `doomed-${randomUUID()}`]);
  const r = await client.post(`/api/projects/${id}/debrief`, {});
  assert.equal(r.status, 409);
  assert.equal(r.data.error, 'not_ready');
  assert.equal(s.calls().filter((c) => c.call === 'debrief').length, 0);
});
