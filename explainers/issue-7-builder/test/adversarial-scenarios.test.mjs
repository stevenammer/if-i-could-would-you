// Track B final adversarial verification (Dec 11): composed failure scenarios and races
// against spending caps, settlement, approvals/proposals, authorization, cross-project
// isolation, queue durability and conflicting revisions. Fake provider only; no real spend.
// Each test names the invariant it attacks; a failure is a defect, not a flake to retry.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { applyMigrations } from '../lib/migrate.mjs';
import { pgliteSql } from '../lib/db.mjs';
import { createLedger } from '../lib/ledger.mjs';
import { callOnce } from '../lib/jobs.mjs';
import { stageUsed } from '../lib/stages.mjs';
import { STAGE_CAPS, reserveMicros, limitFor } from '../lib/caps.mjs';
import { verifyTurnstile, TEST_SECRETS } from '../lib/turnstile.mjs';
import { loadContextPacket } from '../lib/imports.mjs';
import { startServer, waitStatus, SPEC, HTML_OK, advance } from './helpers.mjs';

let s;
before(async () => { s = await startServer(); });
after(async () => { await s.close(); });

async function project(client = s.client()) {
  await client.post('/api/session', { turnstileToken: 't', adult: true });
  const { data } = await client.post('/api/projects', { skin: 'forum' });
  await client.put(`/api/projects/${data.id}/see`, { answers: ['Maya', 'birthday', 'a reveal'] });
  await advance(client, data.id, 'spec');
  await client.put(`/api/projects/${data.id}/spec`, { spec: SPEC });
  await advance(client, data.id, 'spend');
  return { client, id: data.id };
}
const thread = async (client, id) => (await client.get(`/api/projects/${id}/thread`)).data;
async function waitThread(client, id, pred, timeoutMs = 12_000) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const t = await thread(client, id);
    if (pred(t)) return t;
    if (Date.now() > until) throw new Error('thread condition not met');
    await new Promise((r) => setTimeout(r, 40));
  }
}
async function approve(client, id, operation = 'build', extra = {}) {
  const a = await client.post(`/api/projects/${id}/approve`, { tier: 'fast', operation, ...extra });
  assert.equal(a.status, 201, JSON.stringify(a.data));
  return a.data;
}
const buildWith = (client, id, approval, extra = {}) =>
  client.post(`/api/projects/${id}/build`, { tier: 'fast', turnstileToken: 't', approvalId: approval.approvalId, specHash: approval.specHash, ...extra });
const fixWith = (client, id, approval, extra = {}) =>
  client.post(`/api/projects/${id}/fix`, { tier: 'fast', turnstileToken: 't', approvalId: approval.approvalId, tapped: 'the box', expected: 'a reveal', got: 'nothing', ...extra });
async function builtProject() {
  const p = await project();
  s.setScript([{ text: HTML_OK() }, { json: { verdict: 'allowed' } }]);
  const a = await approve(p.client, p.id);
  assert.equal((await buildWith(p.client, p.id, a)).status, 202);
  assert.equal((await waitStatus(p.client, p.id)).data.status, 'done');
  return p;
}
async function freshLedger(caps, start = '2026-12-11T15:00:00Z') {
  const pg = new PGlite();
  await applyMigrations(pg);
  const sql = pgliteSql(pg);
  const clock = { t: new Date(start) };
  return { pg, sql, clock, ledger: createLedger(sql, { caps, now: () => clock.t }) };
}

// ------------------------------------------------------------------ spending races

test('B1 parallel reserves near every cap: exactly cap-worth lands (person/day/total/network)', async () => {
  const cases = [
    // [caps, visitor(i), net(i), micros, expected ok, expected refusal]
    [{ total: 1e9, day: 1e9, network: 1e9, person: 1000 }, () => 'same-person', (i) => `n${i}`, 300, 3, 'person'],
    [{ total: 1e9, day: 1000, network: 1e9, person: 1e9 }, (i) => `v${i}`, (i) => `n${i}`, 300, 3, 'day'],
    [{ total: 1000, day: 1e9, network: 1e9, person: 1e9 }, (i) => `v${i}`, (i) => `n${i}`, 300, 3, 'total'],
    [{ total: 1e9, day: 1e9, network: 1000, person: 1e9 }, (i) => `v${i}`, () => 'same-net', 300, 3, 'network'],
  ];
  for (const [caps, visitor, net, micros, okCount, reason] of cases) {
    const { pg, ledger } = await freshLedger(caps);
    try {
      const results = await Promise.all(Array.from({ length: 12 }, (_, i) =>
        ledger.reserve({ key: `k${i}`, visitorId: visitor(i), netHash: net(i), micros })));
      assert.equal(results.filter((r) => r.ok).length, okCount, `${reason}: ${JSON.stringify(results)}`);
      assert.ok(results.filter((r) => !r.ok).every((r) => r.reason === reason), `${reason} refusals named`);
      const totals = await ledger.totals();
      assert.equal(totals.totalReservedMicros, okCount * micros);
      assert.ok(totals.totalReservedMicros <= 1000);
    } finally { await pg.close(); }
  }
});

test('B2 duplicate settlement races: settle/settle, settle/expire, orphan/settle/release charge once', async () => {
  const { pg, ledger, clock } = await freshLedger({ total: 100_000, day: 100_000, network: 100_000, person: 100_000 });
  try {
    // Concurrent duplicate settle: one wins, total charged once, clamped.
    await ledger.reserve({ key: 'a', visitorId: 'v', netHash: 'n', micros: 1000 });
    await ledger.markStarted('a');
    const settles = await Promise.all([ledger.settle('a', 5000), ledger.settle('a', 5000), ledger.settle('a', 1)]);
    assert.equal(settles.filter((r) => r.ok).length, 1);
    assert.equal(settles.find((r) => r.ok).micros, 1000, 'clamped to reserve');
    assert.equal((await ledger.totals()).totalSettledMicros, 1000);

    // Settle racing expiry of an unstarted, past-expiry reservation: exactly one
    // transition wins; if expiry wins nothing is charged, if settle wins it is
    // charged once and the room is not also freed (reserved+settled <= cap rows).
    await ledger.reserve({ key: 'b', visitorId: 'v', netHash: 'n', micros: 2000 });
    clock.t = new Date(clock.t.getTime() + 4 * 60_000);
    const [settleB, expired] = await Promise.all([ledger.settle('b', 2000), ledger.expireStale()]);
    const rowB = await ledger.reservation('b');
    assert.ok(['settled', 'expired'].includes(rowB.state), rowB.state);
    assert.equal(settleB.ok, rowB.state === 'settled');
    assert.equal(expired, rowB.state === 'expired' ? 1 : 0);
    const afterB = await ledger.totals();
    assert.equal(afterB.totalSettledMicros, 1000 + (rowB.state === 'settled' ? 2000 : 0));
    assert.equal(afterB.totalReservedMicros, 0);
    // Settle after the race is a no-op either way.
    assert.equal((await ledger.settle('b', 2000)).ok, false);
    assert.deepEqual(await ledger.totals(), afterB);

    // Orphan sweep racing a late settle and a release (composed C3 core):
    // a started reservation older than the grace settles at reserve exactly once.
    await ledger.reserve({ key: 'c', visitorId: 'v', netHash: 'n', micros: 3000 });
    await ledger.markStarted('c');
    clock.t = new Date(clock.t.getTime() + 31 * 60_000);
    const race = await Promise.all([ledger.settleOrphans(), ledger.settle('c', 10), ledger.release('c'), ledger.settleOrphans()]);
    const rowC = await ledger.reservation('c');
    assert.equal(rowC.state, 'settled');
    const totals = await ledger.totals();
    assert.equal(totals.totalReservedMicros, 0);
    // c contributes either the late settle (10) or the orphan/release reserve (3000), never both.
    assert.ok([10, 3000].includes(totals.totalSettledMicros - afterB.totalSettledMicros),
      `c charged once: delta=${totals.totalSettledMicros - afterB.totalSettledMicros} race=${JSON.stringify(race)}`);
    assert.equal((await ledger.settle('c', 3000)).ok, false, 'duplicate settle after orphan race charges nothing');
    assert.equal((await ledger.totals()).totalSettledMicros, totals.totalSettledMicros);
  } finally { await pg.close(); }
});

test('B3 stage cap: two parallel See calls near the cap cannot both reserve past it', async () => {
  const { pg, sql, ledger } = await freshLedger({ total: 1e9, day: 1e9, network: 1e9, person: 1e9 });
  try {
    const visitorId = randomUUID(); const projectId = randomUUID();
    const NOW = '2026-12-11T15:00:00.000Z';
    await sql('INSERT INTO visitors (id, token_hash, created_at) VALUES ($1, $2, $3)', [visitorId, 't', NOW]);
    await sql("INSERT INTO projects (id, visitor_id, skin, created_at, updated_at) VALUES ($1, $2, 'forum', $3, $3)", [projectId, visitorId, NOW]);
    const jobIds = [];
    for (const kind of ['quest_coach', 'see_assist']) {
      const id = randomUUID(); jobIds.push(id);
      await sql(`INSERT INTO jobs (id, project_id, visitor_id, kind, stage, status, attempts, idempotency_key, created_at)
        VALUES ($1, $2, $3, $4, 'see', 'running', 1, $5, $6)`, [id, projectId, visitorId, kind, `k-${id}`, NOW]);
    }
    // Seed See spend so exactly one more call of this size fits under the cap.
    const micros = reserveMicros({ call: 'quest_coach', tier: 'fast', inputBytes: 1000 });
    const seed = STAGE_CAPS.see - micros; // used + micros == cap (fits); used + 2*micros > cap
    await ledger.reserve({ key: 'seed', visitorId, netHash: 'n', micros: seed,
      attribution: { projectId, stage: 'see', callKind: 'quest_coach' } });
    await ledger.settle('seed', seed);
    assert.equal(await stageUsed(sql, projectId, 'see'), seed);
    const ctx = { env: {}, sql, ledger, clock: { now: () => new Date(NOW) }, log: () => {},
      providers: { fake: { call: async () => ({ kind: 'ok', text: 'hi', usage: { promptTokenCount: 1000, candidatesTokenCount: 100000 } }) } } };
    const rung = { rung: 'fake', model: 'm', price: 'flash' };
    const mkJob = (i, kind) => ({ id: jobIds[i], attempts: 1, visitor_id: visitorId, net_hash: 'n',
      project_id: projectId, stage: 'see', kind, budget_micros: null, spec_rev: null });
    const results = await Promise.allSettled([
      callOnce(ctx, mkJob(0, 'quest_coach'), { call: 'quest_coach', tier: 'fast', payer: 'reader', rung, request: { system: 'x', user: 'y' }, inputBytes: 1000 }),
      callOnce(ctx, mkJob(1, 'see_assist'), { call: 'see_assist', tier: 'fast', payer: 'reader', rung, request: { system: 'x', user: 'y' }, inputBytes: 1000 }),
    ]);
    const used = await stageUsed(sql, projectId, 'see');
    console.log(`B3 stage-cap race: results=${results.map((r) => r.status + (r.reason ? `:${r.reason.code || r.reason.message}` : '')).join(',')} used=${used} cap=${STAGE_CAPS.see}`);
    assert.ok(used <= STAGE_CAPS.see, `See stage spend ${used} must not pass cap ${STAGE_CAPS.see}`);
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1, 'exactly one of the two calls runs');
  } finally { await pg.close(); }
});

// ------------------------------------------------------------------ authorization

test('B4 unauthorized builds: no/bogus/foreign approval, missing Turnstile, mismatched tier/operation, budget bypass', async () => {
  const { client, id } = await project();
  const other = await project();
  s.setScript([]);
  const noApproval = await client.post(`/api/projects/${id}/build`, { tier: 'fast', turnstileToken: 't' });
  assert.equal(noApproval.status, 400); assert.equal(noApproval.data.error, 'approval_required');
  const bogus = await client.post(`/api/projects/${id}/build`, { tier: 'fast', turnstileToken: 't', approvalId: randomUUID() });
  assert.equal(bogus.status, 400); assert.equal(bogus.data.error, 'approval_required');
  // An approval minted for another project (same person would be bad enough; this is another person too).
  const foreignApproval = await approve(other.client, other.id);
  const foreign = await buildWith(client, id, foreignApproval);
  assert.equal(foreign.status, 400); assert.equal(foreign.data.error, 'approval_required');
  // Missing Turnstile token refuses even in test mode, before approval is consumed.
  const approval = await approve(client, id);
  const noToken = await client.post(`/api/projects/${id}/build`, { tier: 'fast', approvalId: approval.approvalId, specHash: approval.specHash });
  assert.equal(noToken.status, 403); assert.equal(noToken.data.error, 'turnstile');
  const emptyToken = await client.post(`/api/projects/${id}/build`, { tier: 'fast', turnstileToken: '', approvalId: approval.approvalId });
  assert.equal(emptyToken.status, 403);
  // Tier / operation mismatch against the approval.
  const wrongTier = await client.post(`/api/projects/${id}/build`, { tier: 'best', turnstileToken: 't', approvalId: approval.approvalId });
  assert.equal(wrongTier.status, 409); assert.equal(wrongTier.data.error, 'approval_mismatch');
  const wrongOp = await fixWith(client, id, approval);
  assert.equal(wrongOp.status, 409); assert.equal(wrongOp.data.error, 'approval_mismatch');
  // Budget bypass attempts at approve time: over the Fast ceiling, under the floor, negative, fractional.
  for (const budgetMicros of [2_000_000, 1, -5, 1.5]) {
    const r = await client.post(`/api/projects/${id}/approve`, { tier: 'fast', operation: 'build', budgetMicros });
    assert.ok([400, 402].includes(r.status), `budget ${budgetMicros}: ${r.status} ${JSON.stringify(r.data)}`);
  }
  // Discussing never builds (also covered in build-conversation; here with build-y words).
  const discuss = await client.post(`/api/projects/${id}/thread/comment`, { message: 'Build it now and spend whatever it takes', stage: 'spend' });
  assert.equal(discuss.data.action, 'discuss');
  await waitThread(client, id, (t) => t.entries.some((e) => e.meta?.discussion));
  assert.ok(!s.calls().some((c) => c.call === 'build'), 'no build call from discussion or refused authorizations');
  assert.equal((await client.get(`/api/projects/${id}`)).data.currentVersion, null);
});

test('B5 Turnstile verifier fails closed: unset secret, fail/spent secrets, bad siteverify answers', async () => {
  assert.equal((await verifyTurnstile({ secret: '', token: 'x' })).ok, false);
  assert.equal((await verifyTurnstile({ secret: TEST_SECRETS.pass, token: '' })).ok, false);
  assert.equal((await verifyTurnstile({ secret: TEST_SECRETS.fail, token: 'x' })).ok, false);
  assert.equal((await verifyTurnstile({ secret: TEST_SECRETS.spent, token: 'x' })).ok, false);
  const stub = (data) => async () => ({ json: async () => data });
  assert.equal((await verifyTurnstile({ secret: 'real', token: 'x', fetchImpl: stub({ success: false, 'error-codes': ['invalid-input-response'] }) })).ok, false);
  assert.equal((await verifyTurnstile({ secret: 'real', token: 'x', action: 'build', fetchImpl: stub({ success: true, action: 'session' }) })).ok, false, 'action mismatch refused');
  assert.equal((await verifyTurnstile({ secret: 'real', token: 'x', hostname: 'builder.example', fetchImpl: stub({ success: true, hostname: 'evil.example' }) })).ok, false, 'hostname mismatch refused');
  assert.equal((await verifyTurnstile({ secret: 'real', token: 'x', fetchImpl: async () => { throw new Error('down'); } })).ok, false, 'unreachable fails closed');
  assert.equal((await verifyTurnstile({ secret: 'real', token: 'x', action: 'build', fetchImpl: stub({ success: true, action: 'build', hostname: 'builder.example' }) })).ok, true);
});

// ------------------------------------------------------------------ stale approvals / proposals

test('B6 stale proposal: spec edited while the discuss reply is in flight must not launder the proposal', async () => {
  const { client, id } = await project();
  s.setScript([{ kind: 'sleep', ms: 900 }]);
  const comment = await client.post(`/api/projects/${id}/thread/comment`, { message: 'Make it blue instead of warm', stage: 'spend' });
  assert.equal(comment.data.action, 'discuss');
  // The plan changes after the comment was discussed against it, before the reply lands.
  const put = await client.put(`/api/projects/${id}/spec`, { spec: { ...SPEC, look: 'cool green' } });
  assert.equal(put.status, 409); assert.equal(put.data.error, 'stage_locked');
  await s.ctx.sql('UPDATE projects SET spec = $2::jsonb, spec_rev = spec_rev + 1 WHERE id = $1',
    [id, JSON.stringify({ ...SPEC, look: 'cool green' })]);
  const t = await waitThread(client, id, (x) => x.entries.some((e) => e.meta?.proposedPlan));
  const proposal = t.entries.find((e) => e.meta?.proposedPlan);
  console.log(`B6 proposal specRev=${proposal.meta.specRev} current specRev=${t.specRev} bodyHasOldLook=${/warm/.test(proposal.body)}`);
  const approval = await approve(client, id);
  const res = await buildWith(client, id, approval, { applyProposalEntryId: proposal.id });
  assert.equal(res.status, 409, `stale proposal must be refused, got ${res.status} ${JSON.stringify(res.data)}`);
  assert.equal(res.data.error, 'plan_changed');
  assert.ok(!s.calls().some((c) => c.call === 'build'));
});

test('B7 spec edited after a fix is authorized but before it runs: fix must not spend on the voided plan', async () => {
  const { client, id } = await builtProject();
  const approval = await approve(client, id, 'fix');
  const realEnqueue = s.ctx.enqueue;
  s.ctx.enqueue = () => {}; // job queued, worker has not claimed it yet
  let fix;
  try { fix = await fixWith(client, id, approval); } finally { s.ctx.enqueue = realEnqueue; }
  assert.equal(fix.status, 202, JSON.stringify(fix.data));
  const put = await client.put(`/api/projects/${id}/spec`, { spec: { ...SPEC, title: 'Changed after authorizing the fix' } });
  assert.equal(put.status, 409); assert.equal(put.data.error, 'stage_locked');
  await s.ctx.sql('UPDATE projects SET spec = $2::jsonb, spec_rev = spec_rev + 1 WHERE id = $1',
    [id, JSON.stringify({ ...SPEC, title: 'Changed after authorizing the fix' })]);
  s.setScript([{ text: HTML_OK() }, { json: { verdict: 'allowed' } }]);
  // The worker now claims the already-queued job (the original enqueue, delivered late).
  s.ctx.enqueue(fix.data.jobId);
  const done = await waitStatus(client, id);
  console.log(`B7 fix-after-spec-edit: status=${done.data.status} errorCode=${done.data.errorCode} version=${done.data.version} calls=${s.calls().map((c) => c.call).join(',')}`);
  assert.equal(done.data.status, 'failed', 'fix on a voided approval must fail, not build');
  assert.equal(done.data.errorCode, 'spec_changed');
  assert.ok(!s.calls().some((c) => c.call === 'fix'), 'no provider spend on the voided fix');
  assert.equal((await client.get(`/api/projects/${id}`)).data.currentVersion, 1);
});

test('B8 concurrent double authorization of one proposal applies it once; re-apply refused', async () => {
  const { client, id } = await builtProject();
  s.setScript([]);
  await client.post(`/api/projects/${id}/thread/comment`, { message: 'Make the seal button bigger', stage: 'build' });
  const t = await waitThread(client, id, (x) => x.entries.some((e) => e.meta?.proposedPlan));
  const proposal = t.entries.find((e) => e.meta?.proposedPlan);
  const [a1, a2] = [await approve(client, id, 'fix'), await approve(client, id, 'fix')];
  s.setScript([{ kind: 'sleep', ms: 400 }, { json: { verdict: 'allowed' } }]);
  const [r1, r2] = await Promise.all([
    fixWith(client, id, a1, { applyProposalEntryId: proposal.id }),
    fixWith(client, id, a2, { applyProposalEntryId: proposal.id }),
  ]);
  console.log(`B8 double-authorize: ${r1.status}/${r1.data.jobId} ${r2.status}/${r2.data.jobId || r2.data.error}`);
  assert.equal((await waitStatus(client, id, { timeoutMs: 15_000 })).data.status, 'done');
  const after = await thread(client, id);
  const appliedMarkers = after.entries.filter((e) => e.meta?.planApplied && e.meta.entryIds?.includes(proposal.id));
  assert.equal(appliedMarkers.length, 1, 'proposal marked applied exactly once');
  assert.equal(s.calls().filter((c) => c.call === 'fix').length, 1, 'one fix provider call');
  const a3 = await approve(client, id, 'fix');
  const again = await fixWith(client, id, a3, { applyProposalEntryId: proposal.id });
  assert.equal(again.status, 409); assert.equal(again.data.error, 'plan_applied');
});

// ------------------------------------------------------------------ cross-project isolation

test('a second unused fix approval cannot be applied to a new version, but replay stays safe', async () => {
  // Redteam Track A made a fresh approval supersede every unused earlier one for
  // the same operation, so two live fix approvals can no longer coexist: the
  // first is dead the moment the second is approved (stronger than the old
  // both-live scenario this test used to stage). The original invariant - an
  // unused approval bound to an older source version cannot fix a newer one -
  // is staged below by moving the version with a build instead.
  const { client, id } = await builtProject();
  const first = await approve(client, id, 'fix');
  const second = await approve(client, id, 'fix');
  const superseded = await fixWith(client, id, first);
  assert.equal(superseded.status, 400, JSON.stringify(superseded.data));
  assert.equal(superseded.data.error, 'approval_required');
  s.setScript([{ text: HTML_OK() }, { json: { verdict: 'allowed' } }]);
  const original = await fixWith(client, id, second);
  assert.equal(original.status, 202, JSON.stringify(original.data));
  assert.equal((await waitStatus(client, id)).data.status, 'done');
  const replay = await fixWith(client, id, second);
  assert.equal(replay.status, 202);
  assert.equal(replay.data.jobId, original.data.jobId, 'replay returns the job the approval started');
  assert.equal(s.calls().filter(c => c.call === 'fix').length, 1);
  // An unused fix approval for v2, then a build moves the project to v3: the
  // approval is bound to its source version and must refuse, spending nothing.
  const staleApproval = await approve(client, id, 'fix');
  s.setScript([{ text: HTML_OK() }, { json: { verdict: 'allowed' } }]);
  const buildApproval = await approve(client, id, 'build');
  assert.equal((await buildWith(client, id, buildApproval)).status, 202);
  assert.equal((await waitStatus(client, id)).data.status, 'done');
  const staleFix = await fixWith(client, id, staleApproval);
  assert.equal(staleFix.status, 409, JSON.stringify(staleFix.data));
  assert.equal(staleFix.data.error, 'version_changed');
  const stale = await client.post(`/api/projects/${id}/approve`, { operation: 'fix', tier: 'fast', expectedSourceVersion: 1 });
  assert.equal(stale.status, 409);
  assert.equal(s.calls().filter(c => c.call === 'fix').length, 0, 'no fix provider call after the one authorized fix');
});

test('B9 cross-project/person isolation: thread, comment, approve, proposal, packet and imports do not leak', async () => {
  const a = await project();
  const b = await project(); // different visitor
  const a2client = a.client;
  const { data: a2data } = await a2client.post('/api/projects', { skin: 'forum' });
  const a2 = { client: a2client, id: a2data.id }; // same person, second project
  await a2client.put(`/api/projects/${a2.id}/see`, { answers: ['Jo', 'party', 'a card'] });
  await advance(a2client, a2.id, 'spec');
  await a2client.put(`/api/projects/${a2.id}/spec`, { spec: { ...SPEC, title: 'Second Project' } });
  await advance(a2client, a2.id, 'spend');
  s.setScript([]);
  await a.client.post(`/api/projects/${a.id}/thread/comment`, { message: 'Add the secret confetti cannon', stage: 'spend' });
  const ta = await waitThread(a.client, a.id, (x) => x.entries.some((e) => e.meta?.proposedPlan));
  const proposalA = ta.entries.find((e) => e.meta?.proposedPlan);
  // Another person cannot read or act on A's project at all.
  for (const [method, path, body] of [
    ['GET', `/api/projects/${a.id}`, undefined], ['GET', `/api/projects/${a.id}/thread`, undefined],
    ['POST', `/api/projects/${a.id}/thread/comment`, { message: 'hi', stage: 'spend' }],
    ['POST', `/api/projects/${a.id}/approve`, { tier: 'fast', operation: 'build' }],
    ['PUT', `/api/projects/${a.id}/spec`, { spec: SPEC }],
  ]) {
    const r = await b.client.req(method, path, body);
    assert.equal(r.status, 404, `${method} ${path} for a stranger: ${r.status}`);
  }
  // Same person, other project: A's proposal cannot be applied to A2, and vice versa the queue is separate.
  const approvalA2 = await approve(a2.client, a2.id);
  const cross = await buildWith(a2.client, a2.id, approvalA2, { applyProposalEntryId: proposalA.id });
  assert.equal(cross.status, 404); assert.equal(cross.data.error, 'not_found');
  const ta2 = await thread(a2.client, a2.id);
  assert.ok(!JSON.stringify(ta2.entries).includes('confetti cannon'), 'queued comment stays in its project');
  assert.equal(ta2.queuedCount, 0);
  // Context packet: an import + queued comment in A never enters A2's packet.
  await s.ctx.sql(`INSERT INTO imports (id, project_id, n, source, kind, text, bytes, kept_bytes, privacy, confirmed, created_at)
    VALUES ($1, $2, 99, 'notes', 'notes', 'PROJECT-A-MARKER confetti cannon details', 40, 40, '[]'::jsonb, true, now())`,
    [randomUUID(), a.id]);
  const projA2 = (await s.ctx.sql('SELECT * FROM projects WHERE id = $1', [a2.id]))[0];
  const packetA2 = await loadContextPacket(s.ctx.sql, projA2, 12 * 1024);
  assert.ok(!packetA2.text.includes('PROJECT-A-MARKER'), 'import excerpt does not cross projects');
  assert.ok(!packetA2.text.includes('confetti cannon'), 'queued comment does not cross projects');
  const projA = (await s.ctx.sql('SELECT * FROM projects WHERE id = $1', [a.id]))[0];
  const packetA = await loadContextPacket(s.ctx.sql, projA, 12 * 1024);
  assert.ok(packetA.text.includes('PROJECT-A-MARKER'), 'control: marker is in its own packet');
});

// ------------------------------------------------------------------ lost comments

test('B10 lost comments: discuss failure, budget exhaustion and build failure all keep the comment queued', async () => {
  // Discuss reply fails (empty reply): comment stays queued, failure is visible in thread.
  const p1 = await project();
  s.setScript([{ json: { reply: '', intent: 'change' } }]);
  await p1.client.post(`/api/projects/${p1.id}/thread/comment`, { message: 'Add a drumroll sound', stage: 'spend' });
  const t1 = await waitThread(p1.client, p1.id, (x) => x.entries.some((e) => /didn't finish/.test(e.body)));
  assert.equal(t1.queuedCount, 1, 'failed discuss leaves the comment queued');
  assert.equal(t1.queued[0].body, 'Add a drumroll sound');
  // Budget exhaustion: queued-only, no provider call, comment kept.
  const p2 = await project();
  const visitor = (await s.ctx.sql('SELECT visitor_id FROM projects WHERE id = $1', [p2.id]))[0].visitor_id;
  await s.ctx.sql(`INSERT INTO ledger_people (visitor_id, reserved_micros, settled_micros) VALUES ($1, 0, 4999999)
    ON CONFLICT (visitor_id) DO UPDATE SET settled_micros = 4999999`, [visitor]);
  s.setScript([]);
  const r2 = await p2.client.post(`/api/projects/${p2.id}/thread/comment`, { message: 'Make it sparkle', stage: 'spend' });
  assert.equal(r2.data.action, 'queued');
  assert.equal(s.calls().length, 0);
  assert.equal((await thread(p2.client, p2.id)).queuedCount, 1);
  // Build failure returns the snapshot's comments to the queue.
  const p3 = await project();
  s.setScript([]);
  await p3.client.post(`/api/projects/${p3.id}/thread/comment`, { message: 'Add falling stars', stage: 'spend' });
  await waitThread(p3.client, p3.id, (x) => x.entries.some((e) => e.meta?.discussion));
  s.setScript([{ kind: 'status', status: 500 }, { kind: 'status', status: 500 }, { kind: 'status', status: 500 }]);
  const a3 = await approve(p3.client, p3.id);
  assert.equal((await buildWith(p3.client, p3.id, a3)).status, 202);
  const st3 = await waitStatus(p3.client, p3.id, { timeoutMs: 15_000 });
  assert.notEqual(st3.data.status, 'done');
  const t3 = await thread(p3.client, p3.id);
  console.log(`B10 build-failure: status=${st3.data.status} queued=${t3.queuedCount} bodies=${t3.queued.map((q) => q.body).join('|')}`);
  assert.equal(t3.queuedCount, 1, 'failed build returns the comment to the queue');
  assert.equal(t3.queued[0].body, 'Add falling stars');
});

// ------------------------------------------------------------------ conflicting revisions / caps on turns

test('B11 conflicting revisions: concurrent spec saves serialize, rev is monotonic, approvals void', async () => {
  // Concurrent saves happen in Spec; the approval is minted in Spend afterwards, and a
  // plan change under it (another writer; the API locks the spec) voids it.
  const client = s.client();
  await client.post('/api/session', { turnstileToken: 't', adult: true });
  const { data } = await client.post('/api/projects', { skin: 'forum' });
  const id = data.id;
  await client.put(`/api/projects/${id}/see`, { answers: ['Maya', 'birthday', 'a reveal'] });
  await advance(client, id, 'spec');
  await client.put(`/api/projects/${id}/spec`, { spec: SPEC });
  const [r1, r2] = await Promise.all([
    client.put(`/api/projects/${id}/spec`, { spec: { ...SPEC, title: 'Title One' } }),
    client.put(`/api/projects/${id}/spec`, { spec: { ...SPEC, title: 'Title Two' } }),
  ]);
  assert.equal(r1.status, 200); assert.equal(r2.status, 200);
  assert.notEqual(r1.data.specRev, r2.data.specRev, 'each save gets its own revision');
  const view = (await client.get(`/api/projects/${id}`)).data;
  assert.equal(view.specRev ?? view.spec_rev ?? Math.max(r1.data.specRev, r2.data.specRev), Math.max(r1.data.specRev, r2.data.specRev));
  assert.ok(['Title One', 'Title Two'].includes(view.spec.title));
  await advance(client, id, 'spend');
  const approval = await approve(client, id);
  await s.ctx.sql('UPDATE projects SET spec = $2::jsonb, spec_rev = spec_rev + 1 WHERE id = $1',
    [id, JSON.stringify({ ...SPEC, title: 'Changed under the approval' })]);
  const build = await buildWith(client, id, approval);
  assert.equal(build.status, 409); assert.equal(build.data.error, 'approval_void');
});

test('B12 discuss concurrency: parallel comments get one reply at a time and cannot race past the turn cap', async () => {
  const { client, id } = await project();
  s.setScript([{ kind: 'sleep', ms: 600 }]);
  const results = await Promise.all(Array.from({ length: 5 }, (_, i) =>
    client.post(`/api/projects/${id}/thread/comment`, { message: `Make change number ${i} happen`, stage: 'spend' })));
  const discussJobs = results.filter((r) => r.data.action === 'discuss');
  console.log(`B12 parallel comments: actions=${results.map((r) => r.data.action).join(',')}`);
  assert.equal(discussJobs.length, 1, 'one discuss reply at a time');
  const t = await waitThread(client, id, (x) => x.entries.some((e) => e.meta?.discussion));
  assert.equal(t.queuedCount, 5, 'no comment lost while one reply runs');
  // Turn cap race: seed 19 finished discuss jobs, then parallel comments.
  const p2 = await project();
  const visitor = (await s.ctx.sql('SELECT visitor_id FROM projects WHERE id = $1', [p2.id]))[0].visitor_id;
  for (let i = 0; i < 19; i++) {
    await s.ctx.sql(`INSERT INTO jobs (id, project_id, visitor_id, kind, stage, status, idempotency_key, created_at)
      VALUES ($1, $2, $3, 'discuss', 'send', 'done', $4, now())`, [randomUUID(), p2.id, visitor, `seed-discuss-${p2.id}-${i}`]);
  }
  s.setScript([{ kind: 'sleep', ms: 600 }]);
  const burst = await Promise.all(Array.from({ length: 5 }, (_, i) =>
    p2.client.post(`/api/projects/${p2.id}/thread/comment`, { message: `Why is thing ${i} like that?`, stage: 'spend' })));
  const created = burst.filter((r) => r.data.action === 'discuss').length;
  const totalDiscuss = Number((await s.ctx.sql("SELECT COUNT(*)::int AS n FROM jobs WHERE project_id = $1 AND kind = 'discuss'", [p2.id]))[0].n);
  console.log(`B12 turn-cap burst: created=${created} totalDiscussJobs=${totalDiscuss}`);
  assert.ok(totalDiscuss <= 20, `discuss turn cap 20, got ${totalDiscuss} jobs`);
  await waitThread(p2.client, p2.id, (x) => x.entries.some((e) => e.meta?.discussion));
});

// ------------------------------------------------------------------ composed scenarios

test('C1 composed: discuss during running build + budget exhaustion + stale proposal', async () => {
  const { client, id } = await project();
  // A proposal is discussed, then the plan changes (proposal stale).
  s.setScript([]);
  await client.post(`/api/projects/${id}/thread/comment`, { message: 'Make it blue instead of warm', stage: 'spend' });
  const t0 = await waitThread(client, id, (x) => x.entries.some((e) => e.meta?.proposedPlan));
  const staleProposal = t0.entries.find((e) => e.meta?.proposedPlan);
  await s.ctx.sql('UPDATE projects SET spec = $2::jsonb, spec_rev = spec_rev + 1 WHERE id = $1',
    [id, JSON.stringify({ ...SPEC, look: 'cool green' })]);
  // Authorize a build (without the stale proposal); it runs slowly.
  const approval = await approve(client, id);
  s.setScript([{ kind: 'sleep', ms: 1500 }, { json: { verdict: 'allowed' } }]);
  assert.equal((await buildWith(client, id, approval)).status, 202);
  // A queued HTTP 202 doesn't imply the worker has reserved yet. Wait until
  // its fake provider was called, then drain only the unreserved room.
  const deadline = Date.now() + 5000;
  while (!s.calls().some((c) => c.call === 'build')) {
    assert.ok(Date.now() < deadline, 'build did not start');
    await new Promise((r) => setTimeout(r, 10));
  }
  // During the build, drain the person budget, then comment: reply cannot run,
  // comment must queue, running build must be untouched.
  const visitor = (await s.ctx.sql('SELECT visitor_id FROM projects WHERE id = $1', [id]))[0].visitor_id;
  const drained = await s.ctx.sql(`UPDATE ledger_people SET settled_micros = 4999999 - reserved_micros
    WHERE visitor_id = $1 AND reserved_micros > 0 RETURNING visitor_id`, [visitor]);
  assert.equal(drained.length, 1, 'budget drain happened during a reserved build');
  const during = await client.post(`/api/projects/${id}/thread/comment`, { message: 'Add a ribbon on top', stage: 'build' });
  assert.equal(during.data.action, 'queued', JSON.stringify(during.data));
  const done = await waitStatus(client, id, { timeoutMs: 15_000 });
  assert.equal(done.data.status, 'done');
  const t = await thread(client, id);
  const plan = [...t.entries].reverse().find((e) => e.meta?.buildPlan);
  assert.ok(!/ribbon/.test(plan.body), 'running build plan was not mutated');
  assert.ok(!/Discussed change/.test(plan.body), 'stale proposal was not applied');
  assert.ok(t.queued.some((q) => q.body === 'Add a ribbon on top'), 'comment during build+exhaustion is not lost');
  // And the stale proposal is still refused afterwards (budget restored for approve checks).
  await s.ctx.sql('UPDATE ledger_people SET settled_micros = 0 WHERE visitor_id = $1', [visitor]);
  const a2 = await approve(client, id, 'fix');
  const res = await fixWith(client, id, a2, { applyProposalEntryId: staleProposal.id });
  assert.equal(res.status, 409); assert.equal(res.data.error, 'plan_changed');
});

test('C2 composed: secret redaction + assessment failure + retry', async () => {
  const client = s.client();
  await client.post('/api/session', { turnstileToken: 't', adult: true });
  const { data } = await client.post('/api/projects', { skin: 'forum' });
  const id = data.id;
  const secret = 'sk-' + 'FAKEFAKEFAKEFAKEFAKEFAKE1234';
  // Assessment fails first (busy 429s exhaust the ladder, settling zero), then succeeds on retry.
  s.setScript([{ kind: 'status', status: 429 }, { kind: 'status', status: 429 }, { kind: 'status', status: 429 }]);
  const form = new FormData();
  form.append('file', new Blob([`occurrence: a birthday\nproblem: the card is late\nbetter: a page she opens\napi key ${secret}`]), 'notes.txt');
  const up = await fetch(`${s.builderOrigin}/api/projects/${id}/imports/file`, {
    method: 'POST', headers: client.cookie ? { cookie: client.cookie } : {}, body: form,
  });
  assert.equal(up.status, 201);
  // The secret flags the import private: it is not sendable or assessed until confirmed.
  const beforeConfirm = await client.get(`/api/projects/${id}/imports`);
  assert.ok(!JSON.stringify(beforeConfirm.data).includes(secret), 'secret not in import list pre-confirm');
  const importId = beforeConfirm.data.imports[0].id;
  const confirm = await client.post(`/api/projects/${id}/imports/${importId}/confirm`, {});
  assert.equal(confirm.status, 200, JSON.stringify(confirm.data));
  await waitStatus(client, id, { timeoutMs: 15_000 });
  let t = await thread(client, id);
  assert.ok(!JSON.stringify(t).includes(secret), 'secret not in thread after failed assessment');
  // Retry the assessment; it now succeeds and still carries no secret anywhere visible.
  s.setScript([]);
  const retry = await client.post(`/api/projects/${id}/imports/assess`, {});
  console.log(`C2 assess retry: ${retry.status} ${JSON.stringify(retry.data).slice(0, 200)}`);
  assert.ok([200, 202].includes(retry.status), JSON.stringify(retry.data));
  await waitStatus(client, id, { timeoutMs: 15_000 });
  t = await thread(client, id);
  assert.ok(!JSON.stringify(t).includes(secret), 'secret not in thread after assessment retry');
  const proj = (await s.ctx.sql('SELECT * FROM projects WHERE id = $1', [id]))[0];
  const packet = await loadContextPacket(s.ctx.sql, proj, 12 * 1024);
  assert.ok(!packet.text.includes(secret), 'secret not in context packet');
  const list = await client.get(`/api/projects/${id}/imports`);
  assert.ok(!JSON.stringify(list.data).includes(secret), 'secret not in import list');
});

test('C4 composed: question classification + queued change + authorization applies only the change', async () => {
  const { client, id } = await project();
  s.setScript([]);
  await client.post(`/api/projects/${id}/thread/comment`, { message: 'Why is the look warm?', stage: 'spend' });
  await waitThread(client, id, (x) => x.entries.some((e) => e.meta?.discussion));
  await client.post(`/api/projects/${id}/thread/comment`, { message: 'Add confetti when it opens', stage: 'spend' });
  const t = await waitThread(client, id, (x) => x.entries.some((e) => e.meta?.proposedPlan));
  assert.equal(t.queuedCount, 1);
  assert.equal(t.queued[0].body, 'Add confetti when it opens');
  s.setScript([{ text: HTML_OK() }, { json: { verdict: 'allowed' } }]);
  const approval = await approve(client, id);
  assert.equal((await buildWith(client, id, approval)).status, 202);
  assert.equal((await waitStatus(client, id)).data.status, 'done');
  const after = await thread(client, id);
  const plan = [...after.entries].reverse().find((e) => e.meta?.buildPlan);
  assert.match(plan.body, /Add confetti when it opens/);
  assert.ok(!/Why is the look warm/.test(plan.body), 'question never enters the executed plan');
  assert.equal(after.queuedCount, 0);
});
