// Money attribution + token recording (plan items 11 and 14, migration 0011): every spend
// site records what it was for and the provider's token counts, each coach reply carries its
// job's settled cost, stage totals reconcile with the ledger sums behind them, and a reply
// that reported no usage says tokens unavailable instead of inventing a count. Fake provider
// only: its deterministic usage is 1,200 prompt / 3,000 candidates / 400 thoughts tokens, so
// one flash call settles at 1200 + 3400*6 = 21,600 micros and one moderation call at
// ceil(1200*1.1 + 3400*5.5) = 20,020 micros.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { applyMigrations, migrationFiles, MIGRATIONS_DIR } from '../lib/migrate.mjs';
import { pgliteSql } from '../lib/db.mjs';
import { createLedger, usageTokens } from '../lib/ledger.mjs';
import { stageSpend, stageUsed, jobSpend, jobsSpend, callKindSpend } from '../lib/stages.mjs';
import { coachState, applyTurn, messageCost } from '../lib/coach.mjs';
import { createGateway } from '../lib/engine/gateway.mjs';
import { createFakeProvider } from '../lib/providers/fake.mjs';
import { startServer, specProject, approveAndBuild, waitStatus, advance } from './helpers.mjs';

const FLASH_CALL = 21_600;
const MODERATION_CALL = 20_020;
const FAKE_TOKENS = { inputTokens: 1200, cachedTokens: null, outputTokens: 3400, thoughtTokens: 400 };
const NOW = '2026-12-11T15:00:00.000Z';

async function freshDb() {
  const pg = new PGlite();
  await applyMigrations(pg);
  return { pg, sql: pgliteSql(pg) };
}
async function seedProject(sql) {
  const visitorId = randomUUID();
  const projectId = randomUUID();
  await sql('INSERT INTO visitors (id, token_hash, created_at) VALUES ($1, $2, $3)', [visitorId, `t-${visitorId}`, NOW]);
  await sql("INSERT INTO projects (id, visitor_id, skin, created_at, updated_at) VALUES ($1, $2, 'forum', $3, $3)", [projectId, visitorId, NOW]);
  return { visitorId, projectId };
}
async function seedJob(sql, projectId, visitorId, kind, stage = null) {
  const id = randomUUID();
  await sql('INSERT INTO jobs (id, project_id, visitor_id, kind, stage, idempotency_key, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7)',
    [id, projectId, visitorId, kind, stage, `k-${id}`, NOW]);
  return id;
}

// ------------------------------------------------------------------ ledger + usage shape

test('usageTokens: reported fields kept, unreported stay null, nothing reported is null', () => {
  assert.deepEqual(usageTokens({ promptTokenCount: 10, candidatesTokenCount: 5, thoughtsTokenCount: 2, cachedContentTokenCount: 4 }),
    { inputTokens: 10, cachedTokens: 4, outputTokens: 7, thoughtTokens: 2 });
  assert.deepEqual(usageTokens({ promptTokenCount: 10, candidatesTokenCount: 5 }),
    { inputTokens: 10, cachedTokens: null, outputTokens: 5, thoughtTokens: null });
  assert.equal(usageTokens(null), null);
  assert.equal(usageTokens({}), null);
  assert.equal(usageTokens({ promptTokenCount: 0, candidatesTokenCount: 0 }), null);
});

test('ledger records attribution at reserve and usage at settle, amounts untouched', async () => {
  const { pg, sql } = await freshDb();
  try {
    const { projectId } = await seedProject(sql);
    const jobId = randomUUID();
    const ledger = createLedger(sql, { now: () => new Date(NOW) });
    const r = await ledger.reserve({ key: 'a', visitorId: 'v', netHash: 'n', micros: 50_000,
      attribution: { projectId, jobId, stage: 'see', callKind: 'quest_coach', provider: 'vertex', model: 'm1', priceName: 'flash' } });
    assert.equal(r.ok, true);
    let row = await ledger.reservation('a');
    assert.equal(row.project_id, projectId);
    assert.equal(row.job_id, jobId);
    assert.equal(row.stage, 'see');
    assert.equal(row.call_kind, 'quest_coach');
    assert.equal(row.provider, 'vertex');
    assert.equal(row.input_tokens, null, 'pending: no token claim yet');
    assert.equal(row.usage_source, null);
    assert.deepEqual(await ledger.settle('a', FLASH_CALL, { source: 'provider', ...FAKE_TOKENS, providerRequestId: 'req-1' }),
      { ok: true, micros: FLASH_CALL });
    row = await ledger.reservation('a');
    assert.equal(Number(row.actual_micros), FLASH_CALL);
    assert.equal(Number(row.input_tokens), 1200);
    assert.equal(row.cached_tokens, null);
    assert.equal(Number(row.output_tokens), 3400);
    assert.equal(Number(row.thought_tokens), 400);
    assert.equal(row.usage_source, 'provider');
    assert.equal(row.provider_request_id, 'req-1');

    // No usage record: columns stay null (unavailable), and a made-up source is dropped.
    await ledger.reserve({ key: 'b', visitorId: 'v', netHash: 'n', micros: 1000 });
    await ledger.settle('b', 1000, { source: 'made_up', inputTokens: -5 });
    row = await ledger.reservation('b');
    assert.equal(row.usage_source, null);
    assert.equal(row.input_tokens, null);
    // A non-uuid job id never reaches the uuid column.
    await ledger.reserve({ key: 'c', visitorId: 'v', netHash: 'n', micros: 1000, attribution: { jobId: 'not-a-uuid', stage: 'see' } });
    assert.equal((await ledger.reservation('c')).job_id, null);
  } finally { await pg.close(); }
});

// ------------------------------------------------------------------ spend sums reconcile

test('stageSpend/jobSpend: settled vs pending split, tokens, approximate, legacy fallback', async () => {
  const { pg, sql } = await freshDb();
  try {
    const { visitorId, projectId } = await seedProject(sql);
    const coachJob = await seedJob(sql, projectId, visitorId, 'quest_coach', 'see');
    const searchJob = await seedJob(sql, projectId, visitorId, 'search', 'see');
    const ledger = createLedger(sql, { now: () => new Date(NOW) });
    const attr = (jobId, callKind) => ({ projectId, jobId, stage: 'see', callKind, provider: 'vertex', model: 'm', priceName: 'flash' });
    // One failed try at the reserve, then the reply that landed.
    await ledger.reserve({ key: `job:${coachJob}:1:1`, visitorId, netHash: 'n', micros: 9000, attribution: attr(coachJob, 'quest_coach') });
    await ledger.markStarted(`job:${coachJob}:1:1`);
    await ledger.settle(`job:${coachJob}:1:1`, 9000, { source: 'error_reserve' });
    await ledger.reserve({ key: `job:${coachJob}:1:2`, visitorId, netHash: 'n', micros: 50_000, attribution: attr(coachJob, 'quest_coach') });
    await ledger.markStarted(`job:${coachJob}:1:2`);
    await ledger.settle(`job:${coachJob}:1:2`, FLASH_CALL, { source: 'provider', ...FAKE_TOKENS });
    // A flat search charge and one still-pending reservation.
    await ledger.reserve({ key: `job:${searchJob}:1:1`, visitorId, netHash: 'n', micros: 2000, attribution: attr(searchJob, 'search') });
    await ledger.markStarted(`job:${searchJob}:1:1`);
    await ledger.settle(`job:${searchJob}:1:1`, 2000, { source: 'flat' });
    await ledger.reserve({ key: `job:${searchJob}:1:2`, visitorId, netHash: 'n', micros: 2000, attribution: attr(searchJob, 'search') });
    // A legacy row with no attribution columns at all: derived from its key, as before 0011.
    await sql(`INSERT INTO reservations (id, idempotency_key, visitor_id, net_hash, day_et, payer, micros, actual_micros, state, created_at, expires_at)
      VALUES ($1, $2, $3, 'n', '2026-12-11', 'reader', 7000, 7000, 'settled', $4, $4)`,
    [randomUUID(), `job:${searchJob}:0:9`, visitorId, NOW]);

    const job = await jobSpend(sql, coachJob);
    assert.equal(job.settledMicros, 9000 + FLASH_CALL, 'the reply carries the failed try and the retry');
    assert.equal(job.pendingMicros, 0);
    assert.equal(job.usedMicros, job.settledMicros);
    assert.deepEqual(job.tokens, FAKE_TOKENS);
    assert.equal(job.tokensComplete, false, 'the failed try reported no tokens');
    assert.equal(job.approximate, true);
    assert.deepEqual(job.usageSources, ['error_reserve', 'provider']);

    const stage = await stageSpend(sql, projectId, 'see');
    assert.equal(stage.settledMicros, 9000 + FLASH_CALL + 2000 + 7000);
    assert.equal(stage.pendingMicros, 2000, 'pending is its own figure, at the reserve');
    assert.equal(stage.usedMicros, stage.settledMicros + stage.pendingMicros);
    assert.equal(await stageUsed(sql, projectId, 'see'), stage.usedMicros, 'stageUsed is the same sum');
    const perJob = await jobsSpend(sql, [coachJob, searchJob]);
    assert.equal(perJob.get(String(coachJob)).usedMicros + perJob.get(String(searchJob)).usedMicros, stage.usedMicros,
      'stage total is the sum of its jobs');
    assert.equal(stage.approximate, true, 'legacy basis unknown counts as approximate');
    assert.equal(stage.tokensComplete, false);

    const empty = await stageSpend(sql, projectId, 'spec');
    assert.deepEqual([empty.usedMicros, empty.settledMicros, empty.pendingMicros, empty.tokens, empty.tokensComplete],
      [0, 0, 0, null, false], 'no spend: tokens unavailable, not zero');
  } finally { await pg.close(); }
});

test('migration 0011 backfills linkage from keys and leaves historical tokens unavailable', async () => {
  const pg = new PGlite();
  try {
    const files = migrationFiles();
    const at = files.indexOf('20261211000011_attribution.sql');
    assert.ok(at > 0, 'migration 0011 exists');
    for (const f of files.slice(0, at)) await pg.exec(readFileSync(join(MIGRATIONS_DIR, f), 'utf8'));
    const sql = pgliteSql(pg);
    const { visitorId, projectId } = await seedProject(sql);
    const coachJob = await seedJob(sql, projectId, visitorId, 'quest_coach', 'see');
    const buildJob = await seedJob(sql, projectId, visitorId, 'agent_build', 'send');
    const insert = (key, actual) => sql(`INSERT INTO reservations (id, idempotency_key, visitor_id, day_et, payer, micros, actual_micros, state, created_at, expires_at)
      VALUES ($1, $2, $3, '2026-12-11', 'reader', $4, $4, 'settled', $5, $5)`, [randomUUID(), key, visitorId, actual, NOW]);
    await insert(`job:${coachJob}:1:1`, 4000);
    await insert(`job:${buildJob}:gw:1`, 9000);
    await insert(`debrief:${projectId}`, 3000);
    await pg.exec(readFileSync(join(MIGRATIONS_DIR, files[at]), 'utf8'));
    for (const f of files.slice(at + 1)) await pg.exec(readFileSync(join(MIGRATIONS_DIR, f), 'utf8'));

    const rows = await sql('SELECT * FROM reservations ORDER BY actual_micros');
    const [debrief, coach, build] = rows;
    assert.equal(debrief.project_id, projectId);
    assert.equal(debrief.call_kind, 'debrief');
    assert.equal(debrief.stage, null, 'the debrief belongs to no stage');
    assert.equal(coach.job_id, coachJob);
    assert.equal(coach.project_id, projectId);
    assert.equal(coach.stage, 'see');
    assert.equal(coach.call_kind, 'quest_coach');
    assert.equal(build.job_id, buildJob);
    assert.equal(build.stage, 'send');
    assert.equal(build.call_kind, 'agent_build');
    for (const row of rows) {
      assert.equal(row.input_tokens, null, 'historical usage was discarded: unavailable');
      assert.equal(row.usage_source, null);
    }
    const spend = await callKindSpend(sql, projectId, 'debrief');
    assert.equal(spend.settledMicros, 3000);
    assert.equal(spend.tokens, null);
  } finally { await pg.close(); }
});

test('coachState shapes stored cost fields; applyTurn stores the linkage on the reply', () => {
  const state = applyTurn(coachState({}), 'hello', { reply: 'hi', settled: [], assumptions: [] },
    { jobId: 'job-1', costMicros: FLASH_CALL, pendingMicros: 0, tokens: FAKE_TOKENS, tokensComplete: true, approximate: false, usageSources: ['provider'] });
  const reply = state.messages[1];
  assert.equal(reply.costMicros, FLASH_CALL);
  assert.deepEqual(reply.tokens, FAKE_TOKENS);
  const reread = coachState({ quest_coach: state });
  assert.deepEqual(reread.messages[1], reply, 'cost survives a store/read round trip');
  // Legacy and hand-edited state can't invent a figure.
  assert.deepEqual(messageCost({ costMicros: -1, tokens: { inputTokens: 'x' } }), { tokens: { inputTokens: null, cachedTokens: null, outputTokens: null, thoughtTokens: null } });
  const legacy = coachState({ quest_coach: { messages: [{ role: 'assistant', content: 'old' }] } });
  assert.deepEqual(legacy.messages[0], { role: 'assistant', content: 'old' });
});

// ------------------------------------------------------------------ gateway

test('gateway reservations carry job/project attribution and provider tokens', async () => {
  const { pg, sql } = await freshDb();
  try {
    const { visitorId, projectId } = await seedProject(sql);
    const jobId = await seedJob(sql, projectId, visitorId, 'agent_build', 'send');
    await sql('INSERT INTO engine_runs (run_id, state, max_micros, calls, created_at, updated_at) VALUES ($1, $2, $3, 0, $4, $4)',
      [jobId, 'running', 1_000_000, NOW]);
    const ledger = createLedger(sql, { now: () => new Date(NOW) });
    const fake = createFakeProvider({ scriptPath: null, logPath: null });
    const gw = createGateway({ sql, ledger, env: {}, clock: { now: () => new Date(NOW) }, providers: { fake: true, vertex: fake } });
    const res = await gw.fetch(new Request('http://gateway/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-run-id': jobId, authorization: `Bearer ${jobId}` },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'build it' }] }),
    }));
    assert.equal(res.status, 200);
    const row = await ledger.reservation(`job:${jobId}:gw:1`);
    assert.equal(row.job_id, jobId);
    assert.equal(row.project_id, projectId);
    assert.equal(row.stage, 'send');
    assert.equal(row.call_kind, 'agent_build');
    assert.equal(row.usage_source, 'provider');
    assert.equal(Number(row.input_tokens), 1200);
    assert.equal(Number(row.output_tokens), 3400);
    const spend = await jobSpend(sql, jobId);
    assert.equal(spend.settledMicros, FLASH_CALL);
    assert.deepEqual(spend.tokens, FAKE_TOKENS);
    assert.equal(spend.tokensComplete, true);
  } finally { await pg.close(); }
});

// ------------------------------------------------------------------ end to end, fake provider

let s;
before(async () => { s = await startServer(); });
after(async () => { await s.close(); });

async function freshProject() {
  const client = s.client();
  await client.post('/api/session', { turnstileToken: 't', adult: true });
  const { data } = await client.post('/api/projects', { skin: 'forum' });
  return { client, id: data.id };
}

test('See coach reply carries jobId, settled cost and tokens; budget reconciles', async () => {
  // Small scripted usage, under the reserve, so the settled figure is exact: 100 + 100*6.
  s.setScript([{ kind: 'ok', usage: { promptTokenCount: 100, candidatesTokenCount: 100, thoughtsTokenCount: 0 } }]);
  const { client, id } = await freshProject();
  const posted = await client.post(`/api/projects/${id}/quest-coach`, { message: 'A birthday page for a friend' });
  assert.equal(posted.status, 202);
  await waitStatus(client, id);
  const view = (await client.get(`/api/projects/${id}/quest-coach`)).data;
  const reply = view.messages.find((m) => m.role === 'assistant');
  assert.equal(reply.jobId, posted.data.jobId);
  assert.equal(reply.costMicros, 700, 'turn cost equals the settled reservation');
  assert.equal(reply.pendingMicros, 0);
  assert.deepEqual(reply.tokens, { inputTokens: 100, cachedTokens: null, outputTokens: 100, thoughtTokens: 0 });
  assert.equal(reply.tokensComplete, true);
  assert.equal(reply.approximate, false);
  assert.equal(view.budget.settledMicros, 700);
  assert.equal(view.budget.pendingMicros, 0);
  assert.deepEqual(view.budget.tokens, reply.tokens);
  const budget = (await client.get(`/api/projects/${id}/budget`)).data;
  assert.equal(budget.see.settledMicros, reply.costMicros, 'stage sum reconciles with the reply');
  assert.equal(budget.spec.settledMicros, 0);
  assert.equal(budget.send.settledMicros, 0);
  assert.deepEqual(budget.tokens, reply.tokens);
  assert.equal(budget.tokensComplete, true);
});

test('Spec coach reply carries its cost in project state; budget reconciles', async () => {
  s.setScript([]);
  const { client, id } = await specProject(s);
  const posted = await client.post(`/api/projects/${id}/spec-turn`, { message: 'Make it warmer', turn: 1 });
  assert.equal(posted.status, 202, JSON.stringify(posted.data));
  await waitStatus(client, id);
  const project = (await client.get(`/api/projects/${id}`)).data;
  const entry = project.coach.find((t) => t.role === 'coach');
  assert.equal(entry.costMicros, FLASH_CALL);
  assert.deepEqual(entry.tokens, FAKE_TOKENS);
  assert.ok(entry.jobId);
  const budget = (await client.get(`/api/projects/${id}/budget`)).data;
  assert.equal(budget.spec.settledMicros, entry.costMicros);
  assert.deepEqual(budget.spec.tokens, FAKE_TOKENS);
});

test('a busy try plus its retry: the rejected try settles at zero, the reply carries only its own charge', async () => {
  s.setScript([{ kind: 'status', status: 429, message: 'busy' },
    { kind: 'ok', usage: { promptTokenCount: 100, candidatesTokenCount: 100, thoughtsTokenCount: 0 } }]);
  const { client, id } = await freshProject();
  await client.post(`/api/projects/${id}/quest-coach`, { message: 'A thank-you page' });
  await waitStatus(client, id);
  const view = (await client.get(`/api/projects/${id}/quest-coach`)).data;
  const reply = view.messages.find((m) => m.role === 'assistant');
  assert.equal(reply.costMicros, 700, 'busy try rejected before generation settles at 0, not the full reserve');
  assert.equal(reply.approximate, false);
  assert.deepEqual(reply.usageSources, ['provider', 'rejected_zero']);
  assert.deepEqual(reply.tokens, { inputTokens: 100, cachedTokens: null, outputTokens: 100, thoughtTokens: 0 });
  assert.equal(reply.tokensComplete, true, 'the zero-settled busy try charged nothing, so the token total is complete');
  const budget = (await client.get(`/api/projects/${id}/budget`)).data;
  assert.equal(budget.see.settledMicros, reply.costMicros, 'stage sum is still the ledger sum');
  assert.equal(budget.tokensComplete, true);
});

test('a reply with no usage reported: settled at reserve, tokens unavailable everywhere', async () => {
  s.setScript([{ kind: 'ok', usage: null }]);
  const { client, id } = await freshProject();
  await client.post(`/api/projects/${id}/quest-coach`, { message: 'A just-because page' });
  await waitStatus(client, id);
  const view = (await client.get(`/api/projects/${id}/quest-coach`)).data;
  const reply = view.messages.find((m) => m.role === 'assistant');
  assert.ok(reply.costMicros > 0, 'settled at the reserve, as before');
  assert.equal(reply.tokens, null, 'unavailable, never estimated from bytes');
  assert.equal(reply.approximate, true);
  assert.deepEqual(reply.usageSources, ['no_usage']);
  const budget = (await client.get(`/api/projects/${id}/budget`)).data;
  assert.equal(budget.see.settledMicros, reply.costMicros);
  assert.equal(budget.see.tokens, null);
  assert.equal(budget.tokens, null);
  assert.equal(budget.tokensComplete, false);
});

test('assessment carries its job cost; build turn and debrief are attributed too', async () => {
  // Redteam B5: assessment is See/Spec only and no GET spends, so the import
  // happens in Spec (the old staging imported in Spend and let a quest-coach
  // GET start the See-paid assessment). Attribution assertions are unchanged.
  s.setScript([]);
  const { client, id } = await specProject(s);
  const imported = await client.post(`/api/projects/${id}/imports`, { source: 'notes', kind: 'notes', text: 'problem: cards arrive late' });
  assert.equal(imported.status, 201, JSON.stringify(imported.data));
  assert.equal(imported.data.assessmentState.status, 'assessing', 'the import POST starts the assessment in Spec');
  await waitStatus(client, id);
  const view = (await client.get(`/api/projects/${id}/quest-coach`)).data;
  assert.equal(view.assessment.costMicros, FLASH_CALL, 'the assessment response carries its settled cost');
  assert.deepEqual(view.assessment.tokens, FAKE_TOKENS);
  assert.ok(view.assessment.jobId);

  await advance(client, id, 'spend');
  await approveAndBuild(client, id);
  await waitStatus(client, id);
  const send = (await client.get(`/api/projects/${id}/send`)).data;
  const turn = send.turns[0];
  // The safety check settles at min(reserve, metered) like every call, so its exact figure
  // depends on the reserve; what must hold is build + check, reader charged the build only.
  assert.ok(turn.usedMicros > FLASH_CALL && turn.usedMicros <= FLASH_CALL + MODERATION_CALL,
    `build plus its site-paid safety check: ${turn.usedMicros}`);
  assert.equal(turn.chargedMicros, FLASH_CALL, 'the reader paid for the build only');
  assert.equal(turn.settledMicros, turn.usedMicros);
  assert.equal(turn.pendingMicros, 0);
  assert.deepEqual(turn.tokens, { inputTokens: 2400, cachedTokens: null, outputTokens: 6800, thoughtTokens: 800 });
  assert.equal(turn.tokensComplete, true);

  const debrief = await client.post(`/api/projects/${id}/debrief`, {});
  assert.equal(debrief.status, 201, JSON.stringify(debrief.data));
  assert.equal(debrief.data.cost.payer, 'site');
  assert.equal(debrief.data.cost.costMicros, FLASH_CALL);
  assert.deepEqual(debrief.data.cost.tokens, FAKE_TOKENS);

  const budget = (await client.get(`/api/projects/${id}/budget`)).data;
  assert.equal(budget.see.settledMicros, FLASH_CALL, 'assessment only');
  assert.equal(budget.send.settledMicros, turn.usedMicros);
  assert.equal(budget.debrief.payer, 'site');
  assert.equal(budget.debrief.settledMicros, FLASH_CALL);
  // Project token totals: assessment + build + moderation + debrief, all reported.
  assert.deepEqual(budget.tokens, { inputTokens: 4800, cachedTokens: null, outputTokens: 13_600, thoughtTokens: 1600 });
  assert.equal(budget.tokensComplete, true);
});
