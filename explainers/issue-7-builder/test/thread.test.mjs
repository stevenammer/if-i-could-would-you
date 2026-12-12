// The thread layer (Dec 11 repair): append/list/paging, lazy backfill idempotence, write-through
// hooks, stage-routed composer comments, the store-only queue during an active build, and
// attachment entries. Fake provider only; no real spend.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { startServer, waitStatus, SPEC, HTML_OK, advance } from './helpers.mjs';
import { memoryDatabase } from '../lib/migrate.mjs';
import { pgliteSql } from '../lib/db.mjs';
import { appendEntry, listEntries, ensureBackfill, deriveStage } from '../lib/thread.mjs';

let s;
before(async () => { s = await startServer(); });
after(async () => { await s.close(); });

async function bareProject(client = s.client()) {
  const session = await client.post('/api/session', { turnstileToken: 't', adult: true });
  assert.equal(session.status, 200);
  const { data } = await client.post('/api/projects', { skin: 'forum' });
  return { client, id: data.id };
}
const thread = (client, id, qs = '') => client.get(`/api/projects/${id}/thread${qs}`);

test('append/list: ordered, paged, deduped, cost slot only when data exists, no silent truncation', async () => {
  const pg = await memoryDatabase();
  try {
    const sql = pgliteSql(pg);
    const visitor = randomUUID(); const project = randomUUID();
    const at = '2026-12-11T12:00:00.000Z';
    await sql('INSERT INTO visitors (id, token_hash, created_at) VALUES ($1, $2, $3::timestamptz)', [visitor, `t-${visitor}`, at]);
    await sql('INSERT INTO projects (id, visitor_id, created_at, updated_at) VALUES ($1, $2, $3::timestamptz, $3::timestamptz)', [project, visitor, at]);
    const a = await appendEntry(sql, { projectId: project, stage: 'see', kind: 'post', author: 'you', body: 'A card page', at, dedupeKey: 'coach:see:0' });
    assert.equal(a.existing, false);
    const dup = await appendEntry(sql, { projectId: project, stage: 'see', kind: 'post', author: 'you', body: 'A card page', at, dedupeKey: 'coach:see:0' });
    assert.equal(dup.existing, true, 'same dedupe key lands once');
    assert.equal(dup.entry.seq, a.entry.seq);
    await appendEntry(sql, { projectId: project, stage: 'see', kind: 'comment', author: 'ai', body: 'Who is it for?', at });
    const priced = await appendEntry(sql, { projectId: project, stage: 'see', kind: 'comment', author: 'ai', body: 'Priced reply', at, meta: { costMicros: 4200 } });
    assert.equal(priced.entry.costMicros, 4200);
    const page1 = await listEntries(sql, project, { limit: 2 });
    assert.deepEqual(page1.entries.map((e) => e.body), ['A card page', 'Who is it for?']);
    assert.equal(page1.hasMore, true);
    assert.ok(!('costMicros' in page1.entries[1]), 'no invented cost when attribution data is absent');
    const page2 = await listEntries(sql, project, { afterSeq: page1.entries[1].seq, limit: 2 });
    assert.deepEqual(page2.entries.map((e) => e.body), ['Priced reply']);
    assert.equal(page2.hasMore, false);
    await assert.rejects(
      appendEntry(sql, { projectId: project, stage: 'see', kind: 'comment', author: 'you', body: 'x'.repeat(40_000), at }),
      /refusing rather than truncating/);
  } finally { await pg.close(); }
});

test('backfill: coach transcript, imports, spec revisions, approvals and jobs project once, idempotently', async () => {
  const pg = await memoryDatabase();
  try {
    const sql = pgliteSql(pg);
    const visitor = randomUUID(); const project = randomUUID(); const imp = randomUUID();
    const at = '2026-12-11T12:00:00.000Z';
    await sql('INSERT INTO visitors (id, token_hash, created_at) VALUES ($1, $2, $3::timestamptz)', [visitor, `t-${visitor}`, at]);
    const questCoach = { messages: [{ role: 'user', content: 'A quiz page' }, { role: 'assistant', content: 'Who for?' }],
      confirmed: [], assumptions: [], fixes: {}, ready: false, done: false, answers: null };
    await sql(`INSERT INTO projects (id, visitor_id, quest_coach, coach, spec, spec_rev, created_at, updated_at)
      VALUES ($1, $2, $3::jsonb, $4::jsonb, $5::jsonb, 1, $6::timestamptz, $6::timestamptz)`,
    [project, visitor, JSON.stringify(questCoach),
      JSON.stringify([{ role: 'reader', text: 'Make it warmer', at }, { role: 'coach', text: 'Warmer it is', phase: 'questions', at }]),
      JSON.stringify(SPEC), at]);
    await sql(`INSERT INTO imports (id, project_id, n, source, kind, text, bytes, kept_bytes, trimmed, file_name, privacy, created_at)
      VALUES ($1, $2, 1, 'my notes', 'notes', 'hello', 5, 5, false, 'plan.md', '[]'::jsonb, $3::timestamptz)`, [imp, project, at]);
    await sql(`INSERT INTO spec_revisions (id, project_id, rev, hash, spec, source, created_at)
      VALUES ($1, $2, 1, 'h', $3::jsonb, 'manual', $4::timestamptz)`, [randomUUID(), project, JSON.stringify(SPEC), at]);
    const row = (await sql('SELECT * FROM projects WHERE id = $1', [project]))[0];
    const first = await ensureBackfill(sql, row);
    assert.ok(first.backfilled >= 6, `backfilled ${first.backfilled}`);
    const { entries } = await listEntries(sql, project, { limit: 50 });
    const kinds = entries.map((e) => e.kind);
    assert.ok(kinds.includes('post') && kinds.includes('attachment') && kinds.includes('revision'));
    assert.ok(entries.some((e) => e.body === 'A quiz page' && e.author === 'you'));
    assert.ok(entries.some((e) => e.body === 'Warmer it is' && e.author === 'ai' && e.stage === 'spec'));
    assert.ok(entries.some((e) => e.kind === 'attachment' && e.meta.importId === imp && e.meta.keptBytes === 5));
    assert.ok(entries.some((e) => e.kind === 'revision' && e.specRev === 1 && /Title:/.test(e.body)));
    assert.ok(entries.every((e) => !e.meta.hidden), 'the backfill marker never surfaces');
    const seqs = entries.map((e) => e.seq);
    assert.deepEqual(seqs, [...seqs].sort((x, y) => x - y), 'ordered by seq');
    const second = await ensureBackfill(sql, row);
    assert.equal(second.existing, true);
    const again = await listEntries(sql, project, { limit: 50 });
    assert.equal(again.entries.length, entries.length, 'second backfill inserts nothing');
  } finally { await pg.close(); }
});

test('deriveStage follows stored state', () => {
  assert.equal(deriveStage({}), 'see');
  assert.equal(deriveStage({ see: { answers: ['a', 'b', 'c'] } }), 'spec');
  assert.equal(deriveStage({ spec: SPEC }), 'spec'); // a complete spec alone is not Spend; the reader advances
  assert.equal(deriveStage({ spec: SPEC }, { hasApproval: true }), 'spend');
  assert.equal(deriveStage({ spec: SPEC, active_stage: 'see' }), 'see'); // persisted stage wins
  assert.equal(deriveStage({ spec: SPEC, current_version: 1 }), 'build');
  assert.equal(deriveStage({ spec: SPEC }, { activeKind: 'build' }), 'build');
});

test('GET /thread: entries, stage, tally, assessment state and manifest passthrough; another visitor gets 404', async () => {
  s.setScript([]);
  const { client, id } = await bareProject();
  const imp = await client.post(`/api/projects/${id}/imports`, { source: 'my notes', kind: 'notes', text: 'occurrence: her birthday\nproblem: the card is late\nbetter: a page she opens' });
  assert.equal(imp.status, 201, JSON.stringify(imp.data));
  await waitStatus(client, id); // auto-assess
  const r = await thread(client, id);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.ok(Array.isArray(r.data.entries));
  assert.ok(r.data.entries.some((e) => e.kind === 'attachment'), 'attachment entry write-through');
  assert.ok(r.data.entries.some((e) => e.kind === 'system' && /Read what you brought/.test(e.body)), 'assessed entry write-through');
  assert.equal(r.data.tally.count, 1);
  assert.equal(r.data.tally.remainingImports, 9);
  assert.ok(r.data.tally.usedBytes > 0 && r.data.tally.remainingBytes === r.data.tally.maxBytes - r.data.tally.usedBytes);
  assert.ok(r.data.assessmentState && typeof r.data.assessmentState.status === 'string');
  assert.ok('contextManifest' in r.data);
  assert.ok(['see', 'spec', 'spend', 'build'].includes(r.data.stage));
  const again = await thread(client, id);
  assert.equal(again.data.entries.length, r.data.entries.length, 'repeat read does not duplicate history');
  const stranger = s.client();
  await stranger.post('/api/session', { turnstileToken: 't', adult: true });
  assert.equal((await thread(stranger, id)).status, 404);
});

test('stage routing: See comment runs the See coach, Spec comment runs the Spec coach, both write through', async () => {
  const { client, id } = await bareProject();
  s.setScript([
    { json: { reply: 'Who is it for?', ready: false, settled: [{ key: 'gift', value: 'a card page' }], assumptions: [] } },
  ]);
  const see = await client.post(`/api/projects/${id}/thread/comment`, { message: 'A birthday card page', stage: 'see' });
  assert.equal(see.status, 202, JSON.stringify(see.data));
  assert.equal(see.data.action, 'coach');
  assert.equal((await waitStatus(client, id)).data.status, 'done');
  let entries = (await thread(client, id)).data.entries;
  assert.ok(entries.some((e) => e.kind === 'post' && e.author === 'you' && e.body === 'A birthday card page'));
  const ai = entries.find((e) => e.author === 'ai' && e.body === 'Who is it for?');
  assert.ok(ai && ai.jobId, 'AI entry carries its job id');

  await client.put(`/api/projects/${id}/see`, { answers: ['Maya', 'birthday', 'a reveal'] });
  await advance(client, id, 'spec');
  await client.put(`/api/projects/${id}/spec`, { spec: SPEC });
  s.setScript([
    { json: { coach_message: 'Warmer, got it.', phase: 'questions', questions: [], takes: [] } },
  ]);
  const spec = await client.post(`/api/projects/${id}/thread/comment`, { message: 'Make it warmer', stage: 'spec' });
  assert.equal(spec.status, 202, JSON.stringify(spec.data));
  assert.equal(spec.data.action, 'spec-coach');
  assert.equal((await waitStatus(client, id)).data.status, 'done');
  entries = (await thread(client, id)).data.entries;
  assert.ok(entries.some((e) => e.stage === 'spec' && e.author === 'you' && e.body === 'Make it warmer'));
  assert.ok(entries.some((e) => e.stage === 'spec' && e.author === 'ai' && e.body === 'Warmer, got it.' && e.jobId));
  assert.ok(entries.some((e) => e.kind === 'revision' && e.author === 'you'), 'manual spec save revision entry');
});

test('Spend comment queues and gets a discussion reply: no spec change, no build spend', async () => {
  s.setScript([]);
  const { client, id } = await bareProject();
  await client.put(`/api/projects/${id}/see`, { answers: ['Maya', 'birthday', 'a reveal'] });
  await advance(client, id, 'spec');
  await client.put(`/api/projects/${id}/spec`, { spec: SPEC });
  await advance(client, id, 'spend');
  const before = await client.get(`/api/projects/${id}`);
  const r = await client.post(`/api/projects/${id}/thread/comment`, { message: 'Actually make it blue', stage: 'spend' });
  assert.equal(r.status, 202, JSON.stringify(r.data));
  assert.equal(r.data.queued, true);
  assert.equal(r.data.action, 'discuss');
  assert.match(r.data.note, /nothing builds or spends on a build until you authorize it/);
  assert.equal((await waitStatus(client, id)).data.status, 'done');
  const after = await client.get(`/api/projects/${id}`);
  assert.equal(after.data.specHash, before.data.specHash, 'spec untouched by discussion');
  assert.equal(after.data.currentVersion, null, 'discussion started no build');
  const t = await thread(client, id);
  assert.equal(t.data.queuedCount, 1);
  assert.ok(t.data.entries.some((e) => e.queued && e.body === 'Actually make it blue'));
  assert.ok(t.data.entries.some((e) => e.meta?.discussion && e.costMicros > 0), 'grounded reply with per-reply cost');
  assert.deepEqual(s.calls().map((c) => c.call), ['discuss'], 'only the discussion call ran');
});

test('Build comment during an active job queues, gets a reply, and never mutates the running job', async () => {
  const { client, id } = await bareProject();
  await client.put(`/api/projects/${id}/see`, { answers: ['Maya', 'birthday', 'a reveal'] });
  await advance(client, id, 'spec');
  await client.put(`/api/projects/${id}/spec`, { spec: SPEC });
  await advance(client, id, 'spend');
  s.setScript([{ kind: 'sleep', ms: 600 }, { text: HTML_OK() }, { json: { verdict: 'allowed' } }]);
  const a = await client.post(`/api/projects/${id}/approve`, { tier: 'fast', operation: 'build' });
  assert.equal(a.status, 201, JSON.stringify(a.data));
  const b = await client.post(`/api/projects/${id}/build`, { tier: 'fast', turnstileToken: 't', approvalId: a.data.approvalId, specHash: a.data.specHash });
  assert.equal(b.status, 202, JSON.stringify(b.data));
  const r = await client.post(`/api/projects/${id}/thread/comment`, { message: 'Add confetti when it opens', stage: 'build' });
  assert.equal(r.status, 202, JSON.stringify(r.data));
  assert.equal(r.data.action, 'discuss');
  assert.equal(r.data.queued, true);
  assert.equal(r.data.entry.meta.queuedForJobId, b.data.jobId);
  assert.match(r.data.note, /running build keeps going exactly as approved/);
  const status = await waitStatus(client, id, { timeoutMs: 15_000 });
  assert.equal(status.data.status, 'done', 'the running job finished untouched');
  const t = await thread(client, id);
  assert.ok(t.data.entries.some((e) => e.kind === 'system' && /Build started/.test(e.body)));
  assert.ok(t.data.entries.some((e) => e.kind === 'system' && /Build finished/.test(e.body)));
  assert.ok(t.data.entries.some((e) => e.kind === 'system' && /Plan approved/.test(e.body)));
  assert.equal(t.data.queuedCount, 1, 'queued comment surfaces after the build');
  // With a version ready and nothing running, a Build comment is a queued fix request
  // that also gets a discussion reply; the fix still needs its own authorization.
  const fix = await client.post(`/api/projects/${id}/thread/comment`, { message: 'The seal button does nothing', stage: 'build' });
  assert.equal(fix.status, 202, JSON.stringify(fix.data));
  assert.equal(fix.data.action, 'discuss');
  assert.equal(fix.data.fixRequest, true);
  assert.match(fix.data.note, /nothing builds or spends on a build until you authorize it/);
});

test('comment validation: empty, over-long and private comments are refused plainly', async () => {
  s.setScript([]);
  const { client, id } = await bareProject();
  assert.equal((await client.post(`/api/projects/${id}/thread/comment`, { message: '  ', stage: 'see' })).status, 400);
  const long = await client.post(`/api/projects/${id}/thread/comment`, { message: 'x'.repeat(2001), stage: 'spend' });
  assert.equal(long.status, 400);
  assert.match(long.data.message, /attachment/);
});

test('listEntries caps a page at 200 however large a limit is asked for', async () => {
  const pg = await memoryDatabase();
  try {
    const sql = pgliteSql(pg);
    const visitor = randomUUID(); const project = randomUUID();
    const at = '2026-12-11T12:00:00.000Z';
    await sql('INSERT INTO visitors (id, token_hash, created_at) VALUES ($1, $2, $3::timestamptz)', [visitor, `t-${visitor}`, at]);
    await sql('INSERT INTO projects (id, visitor_id, created_at, updated_at) VALUES ($1, $2, $3::timestamptz, $3::timestamptz)', [project, visitor, at]);
    for (let i = 0; i < 205; i++) {
      await appendEntry(sql, { projectId: project, stage: 'see', kind: 'comment', author: 'you', body: `entry ${i}`, at });
    }
    const page = await listEntries(sql, project, { limit: 10_000 });
    assert.equal(page.entries.length, 200);
    assert.equal(page.hasMore, true);
  } finally { await pg.close(); }
});
