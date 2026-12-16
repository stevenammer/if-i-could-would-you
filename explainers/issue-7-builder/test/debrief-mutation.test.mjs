// Mutation tests for lib/debrief.mjs (CONTRACT L1 section 3): the wrapper around debrief-core. Where
// test/debrief-core.test.mjs pins the pure functions and test/learning-loop.test.mjs pins the HTTP flow, this file
// pins the parts in between: how buildEvidencePacket builds the packet from a project's own rows (empty projects,
// jobs and versions in odd orders, caps on every list, the checks reading the newest version, the 16 KB trim),
// which provider and ledger failures fall back and what note they leave, and the once-only claim under a race.
//
// Import audit (every import checked against the repo at this commit):
// - node:test, node:assert/strict, node:crypto: builtins.
// - startServer from test/helpers.mjs: used for s.ctx (sql, clock, ledger, restReason), the same idiom as
//   test/api.test.mjs reading s.ctx.restReason() and test/best.test.mjs reading s.ctx.sql.
// - buildEvidencePacket, debriefOffered, createDebrief, debriefView, DEBRIEF_LABELS, validateDebrief from
//   lib/debrief.mjs: all exported there (validateDebrief is its re-export of debrief-core).
// - LESSONS from lib/learn/lessons.mjs: the same list lib/debrief.mjs validates against.
// - ProviderError from lib/providers/errors.mjs: constructor (status, message, { sent }).
// - ladderFor from lib/providers/index.mjs: names the rung a spec_turn fast call uses, so the stub providers
//   below sit under the exact key coachCall reads. No other imports; every other helper is defined in this file.
//
// SUSPECTED (see the pending row test): a debriefs row left in state 'pending' by a writer that died is never
// recovered. createDebrief's catch deletes the row only when the same process catches the error; a crashed
// process leaves it, waitForDebrief polls the full 400 rounds of 100 ms and returns null, and no code path
// clears a stale pending row, so one crash bricks that project's debrief and every retry waits 40 s first.
//
// Not covered here, on purpose: the coach call timeout. caps.mjs gives a spec_turn call 90 s and coachCall
// builds its abort timer from that constant with no seam to shorten it, so pinning the abort would hold the
// suite for 90 s. The settle rule it would exercise (an error that is not unsent settles at the full reserve)
// is pinned by the sent provider error test below.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { startServer } from './helpers.mjs';
import { buildEvidencePacket, debriefOffered, createDebrief, debriefView, DEBRIEF_LABELS, validateDebrief } from '../lib/debrief.mjs';
import { LESSONS } from '../lib/learn/lessons.mjs';
import { ProviderError } from '../lib/providers/errors.mjs';
import { ladderFor } from '../lib/providers/index.mjs';

const RUNG = ladderFor('spec_turn', 'fast')[0].rung;
const LESSON_ID = LESSONS[0].lessonId;
const USAGE = { promptTokenCount: 100, candidatesTokenCount: 50 };

let s;
before(async () => { s = await startServer(); });
after(async () => { await s.close(); });
const sql = () => s.ctx.sql;
const nowIso = () => new Date().toISOString();

// ------------------------------------------------------------------ seeding (direct rows, read back so the
// jsonb shapes match what the app hands buildEvidencePacket in production)

async function seedVisitor() {
  const id = randomUUID();
  await sql()('INSERT INTO visitors (id, token_hash, created_at) VALUES ($1, $2, $3::timestamptz)', [id, `tok-${id}`, nowIso()]);
  return { id };
}

async function seedProject(visitorId, fields = {}) {
  const id = randomUUID();
  const v = { skin: 'forum', see: null, spec: null, spec_rev: 0, coach_turns: 0, current_version: null, fixes_since_confirm: 0, ...fields };
  await sql()(`INSERT INTO projects (id, visitor_id, skin, see, spec, spec_rev, coach_turns, current_version, fixes_since_confirm, created_at, updated_at)
    VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7, $8, $9, $10::timestamptz, $10::timestamptz)`,
    [id, visitorId, v.skin, v.see ? JSON.stringify(v.see) : null, v.spec ? JSON.stringify(v.spec) : null,
      v.spec_rev, v.coach_turns, v.current_version, v.fixes_since_confirm, nowIso()]);
  return (await sql()('SELECT * FROM projects WHERE id = $1', [id]))[0];
}

async function addJob(project, visitorId, { kind = 'build', status = 'done', input = {} } = {}) {
  const id = randomUUID();
  await sql()(`INSERT INTO jobs (id, project_id, visitor_id, kind, status, idempotency_key, input_json, created_at)
    VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::timestamptz)`,
    [id, project.id, visitorId, kind, status, `job-${id}`, JSON.stringify(input), nowIso()]);
  return id;
}

async function addVersion(project, { n, moderation = 'allowed', validator = null } = {}) {
  const id = randomUUID();
  await sql()(`INSERT INTO versions (id, project_id, n, html, raw, checksum, moderation, validator_result, created_at)
    VALUES ($1, $2, $3, 'x', 'x', 'c', $4, $5::jsonb, $6::timestamptz)`,
    [id, project.id, n, moderation, validator ? JSON.stringify(validator) : null, nowIso()]);
  return id;
}

async function addApproval(project, { tier = 'fast', operation = 'build', max = 900000, budget = null, at }) {
  // provider is NOT NULL in migration 001 (the rung the reader approved, written by lib/app.mjs on every
  // approval); 'vertex' is the real fast rung name from lib/providers/index.mjs.
  await sql()(`INSERT INTO approvals (id, project_id, spec_hash, spec_rev, tier, operation, provider, max_micros, budget_micros, created_at)
    VALUES ($1, $2, 'hash', 0, $3, $4, 'vertex', $5, $6, $7::timestamptz)`,
    [randomUUID(), project.id, tier, operation, max, budget, at]);
}

async function addShareWithReports(project, versionId, categories) {
  const shareId = `share-${randomUUID()}`;
  await sql()(`INSERT INTO shares (id, version_id, project_id, manage_hash, manage_sealed, created_at, expires_at)
    VALUES ($1, $2, $3, 'mh', 'ms', $4::timestamptz, $4::timestamptz)`, [shareId, versionId, project.id, nowIso()]);
  // reports has UNIQUE (share_id, reporter_hash) in migration 001, and the app inserts with ON CONFLICT
  // DO NOTHING: one report per reporter per share by design. Each seeded report is its own reporter.
  for (const [i, category] of categories.entries()) {
    await sql()(`INSERT INTO reports (id, share_id, version_id, reporter_hash, category, created_at)
      VALUES ($1, $2, $3, $4, $5, $6::timestamptz)`, [randomUUID(), shareId, versionId, `rh-${i}`, category, nowIso()]);
  }
  return shareId;
}

const item = (packet, evidenceId) => packet.items.find((i) => i.evidenceId === evidenceId);
const hasItem = (packet, evidenceId) => Boolean(item(packet, evidenceId));

// A project with one finished build, the smallest record a real debrief is made from.
async function seedBuiltProject() {
  const visitor = await seedVisitor();
  const project = await seedProject(visitor.id, { see: { answers: ['Maya', 'birthday', 'a reveal'] }, spec: { title: 'Reveal', behaviors: [] } });
  await addJob(project, visitor.id, { kind: 'build', status: 'done' });
  return { visitor, project };
}

function countingProvider(impl) {
  const provider = { calls: 0, async call(request) { provider.calls += 1; return impl(request); } };
  return provider;
}
const stubCtx = (overrides = {}) => ({ ...s.ctx, ...overrides });
const coachJson = () => ({ summary: 'You built it and it works.', strengths: [{ observation: 'You named the goal first.', evidenceIds: ['goal'], lessonId: LESSON_ID }], improvements: [], nextActions: ['Send it.'] });

// ------------------------------------------------------------------ packet construction

test('packet: a project with nothing in it still gets the full skeleton, and no check items', async () => {
  const visitor = await seedVisitor();
  const project = await seedProject(visitor.id);
  const packet = await buildEvidencePacket(sql(), project);
  assert.equal(packet.projectId, project.id);
  assert.equal(item(packet, 'goal').text, 'No goal was written down.');
  for (const id of ['see-1', 'see-2', 'see-3']) assert.equal(item(packet, id).kind, 'see_open', id);
  assert.equal(item(packet, 'spec-plan').kind, 'goal');
  assert.equal(item(packet, 'spec-plan').text, 'No plan was saved.');
  assert.equal(item(packet, 'approval-none').kind, 'spend');
  assert.equal(item(packet, 'versions').text, 'No version was built.');
  assert.equal(hasItem(packet, 'check-rules'), false);
  assert.equal(hasItem(packet, 'check-moderation'), false);
  assert.equal(item(packet, 'final').text, 'Final status: not built.');
  assert.equal(packet.outcome, 'stopped');
});

test('packet: the goal falls back from the plan title to the See idea to the third See answer', async () => {
  const visitor = await seedVisitor();
  const a = await seedProject(visitor.id, { spec: { title: 'Plan title', behaviors: [] }, see: { idea: 'See idea', answers: [] } });
  assert.equal(item(await buildEvidencePacket(sql(), a), 'goal').text, 'The goal: Plan title');
  const b = await seedProject(visitor.id, { see: { idea: 'See idea', answers: ['x', 'y', 'third'] } });
  assert.equal(item(await buildEvidencePacket(sql(), b), 'goal').text, 'The goal: See idea');
  const c = await seedProject(visitor.id, { see: { answers: ['x', 'y', 'third answer'] } });
  assert.equal(item(await buildEvidencePacket(sql(), c), 'goal').text, 'The goal: third answer');
  const d = await seedProject(visitor.id, { spec: { behaviors: [] }, see: { answers: [] } });
  assert.equal(item(await buildEvidencePacket(sql(), d), 'goal').text, 'No goal was written down.');
});

test('packet: See answers that are blank or not strings stay open, and the quest count is its own item', async () => {
  const visitor = await seedVisitor();
  const project = await seedProject(visitor.id, { see: { answers: ['Maya', '   ', 42] } });
  const packet = await buildEvidencePacket(sql(), project);
  assert.equal(item(packet, 'see-1').kind, 'see_settled');
  assert.equal(item(packet, 'see-2').kind, 'see_open');
  assert.equal(item(packet, 'see-3').kind, 'see_open');
  assert.equal(hasItem(packet, 'see-quest'), false);
  await sql()('UPDATE projects SET quest = $2::jsonb WHERE id = $1', [project.id, JSON.stringify({ answers: { q1: 'a', q2: 'b' } })]);
  const fresh = (await sql()('SELECT * FROM projects WHERE id = $1', [project.id]))[0];
  const withQuest = await buildEvidencePacket(sql(), fresh);
  assert.equal(item(withQuest, 'see-quest').text, 'The See questions: 2 answered.');
});

test('packet: the plan caps behaviors at 8 and out of scope at 5, and one revision is singular', async () => {
  const visitor = await seedVisitor();
  const spec = { title: 'Big plan', behaviors: Array.from({ length: 9 }, (_, i) => ({ when: `w${i}`, then: `t${i}` })),
    out_of_scope: ['one', 'two', 'three', 'four', 'five', 'sixth'] };
  const project = await seedProject(visitor.id, { spec, spec_rev: 1 });
  const packet = await buildEvidencePacket(sql(), project);
  assert.equal(item(packet, 'spec-plan').text, 'The plan, revised 1 time, lists 9 things it should do.');
  assert.ok(hasItem(packet, 'spec-behavior-8'));
  assert.equal(hasItem(packet, 'spec-behavior-9'), false);
  assert.equal(item(packet, 'spec-out').text, 'Left out on purpose: one; two; three; four; five');
  const again = await seedProject(visitor.id, { spec: { title: 'P', behaviors: [] }, spec_rev: 2 });
  assert.match(item(await buildEvidencePacket(sql(), again), 'spec-plan').text, /revised 2 times, lists 0 things/);
});

test('packet: approvals cap at 6 in the order they were made, and a set budget beats the max', async () => {
  const visitor = await seedVisitor();
  const project = await seedProject(visitor.id);
  const base = Date.parse('2026-12-01T00:00:00Z');
  for (let i = 0; i < 7; i++) {
    await addApproval(project, { max: 100000 * (i + 1), budget: i === 1 ? 250000 : null, at: new Date(base + i * 60000).toISOString() });
  }
  const packet = await buildEvidencePacket(sql(), project);
  assert.equal(item(packet, 'approval-1').text, 'Approved a Fast build for up to $0.10.');
  assert.equal(item(packet, 'approval-2').text, 'Approved a Fast build for up to $0.25.', 'budget_micros wins over max_micros');
  assert.ok(hasItem(packet, 'approval-6'));
  assert.equal(hasItem(packet, 'approval-7'), false);
  assert.equal(hasItem(packet, 'approval-none'), false);
});

test('packet: jobs are numbered in seq order, fixes are numbered only among fixes, and fix text is clipped', async () => {
  const visitor = await seedVisitor();
  const project = await seedProject(visitor.id);
  await addJob(project, visitor.id, { kind: 'fix', status: 'done', input: { tapped: 't'.repeat(200), expected: 'a smile', got: 'nothing' } });
  await addJob(project, visitor.id, { kind: 'build', status: 'done' });
  await addJob(project, visitor.id, { kind: 'fix', status: 'failed', input: { tapped: 'seal', expected: 'it hides', got: 'it stayed' } });
  const packet = await buildEvidencePacket(sql(), project);
  assert.match(item(packet, 'send-1').text, /^fix ended done/);
  assert.match(item(packet, 'send-2').text, /^build ended done/);
  assert.match(item(packet, 'send-3').text, /^fix ended failed/);
  assert.match(item(packet, 'fix-1').text, /^Fix asked for: tapped "t+…", expected "a smile", got "nothing"\.$/);
  assert.ok(item(packet, 'fix-1').text.length <= 280);
  assert.match(item(packet, 'fix-2').text, /tapped "seal"/);
  assert.equal(hasItem(packet, 'fix-3'), false);
});

test('packet: six fixes produce five fix items but all six send items', async () => {
  const visitor = await seedVisitor();
  const project = await seedProject(visitor.id);
  for (let i = 0; i < 6; i++) await addJob(project, visitor.id, { kind: 'fix', status: 'done', input: { tapped: `b${i}`, expected: 'x', got: 'y' } });
  const packet = await buildEvidencePacket(sql(), project);
  assert.ok(hasItem(packet, 'send-6'));
  assert.ok(hasItem(packet, 'fix-5'));
  assert.equal(hasItem(packet, 'fix-6'), false);
});

test('packet: the checks describe the highest version, not the current one and not the first inserted', async () => {
  const visitor = await seedVisitor();
  const project = await seedProject(visitor.id, { current_version: 1 });
  await addVersion(project, { n: 2, moderation: 'prohibited', validator: { violations: [{}, {}] } });
  await addVersion(project, { n: 1, moderation: 'allowed', validator: { violations: [] } });
  const packet = await buildEvidencePacket(sql(), project);
  assert.equal(item(packet, 'versions').text, '2 versions built. The current one is version 1.');
  assert.equal(item(packet, 'check-rules').kind, 'check_fail');
  assert.match(item(packet, 'check-rules').text, /flagged 2 things/);
  assert.equal(item(packet, 'check-moderation').kind, 'check_fail');
  assert.match(item(packet, 'check-moderation').text, /: prohibited\.$/);

  const other = await seedProject(visitor.id);
  await addVersion(other, { n: 1, moderation: 'prohibited', validator: { violations: [{}] } });
  await addVersion(other, { n: 2, moderation: 'allowed', validator: { violations: [] } });
  const clean = await buildEvidencePacket(sql(), other);
  assert.equal(item(clean, 'versions').text, '2 versions built. The current one is version 2.');
  assert.equal(item(clean, 'check-rules').kind, 'check_pass');
  assert.equal(item(clean, 'check-moderation').kind, 'check_pass');
});

test('packet: one violation is singular, a null validator result passes, and pending moderation fails', async () => {
  const visitor = await seedVisitor();
  const a = await seedProject(visitor.id);
  await addVersion(a, { n: 1, moderation: 'pending', validator: { violations: [{}] } });
  const pa = await buildEvidencePacket(sql(), a);
  assert.match(item(pa, 'check-rules').text, /flagged 1 thing on the last version\.$/);
  assert.equal(item(pa, 'check-moderation').kind, 'check_fail');
  assert.match(item(pa, 'check-moderation').text, /: pending\.$/);
  const b = await seedProject(visitor.id);
  await addVersion(b, { n: 1, moderation: 'allowed', validator: null });
  const pb = await buildEvidencePacket(sql(), b);
  assert.equal(item(pb, 'check-rules').kind, 'check_pass');
});

test('packet: fixes since confirm flips its check, and reports count every report with deduped categories', async () => {
  const visitor = await seedVisitor();
  const project = await seedProject(visitor.id, { fixes_since_confirm: 2 });
  const versionId = await addVersion(project, { n: 1 });
  await addShareWithReports(project, versionId, ['broken', 'broken', 'scary']);
  const packet = await buildEvidencePacket(sql(), project);
  assert.equal(item(packet, 'check-confirm').kind, 'confirm_pending');
  assert.match(item(packet, 'check-confirm').text, /Fixes asked since the reader last said it works: 2\./);
  const reports = item(packet, 'reports');
  assert.equal(reports.kind, 'reader_report');
  assert.match(reports.text, /^Reports from people who opened it: 3 \(/);
  assert.ok(reports.text.includes('broken') && reports.text.includes('scary'));
  assert.equal(reports.text.split('broken').length - 1, 1, 'a repeated category is named once');
  const calm = await seedProject(visitor.id);
  const calmPacket = await buildEvidencePacket(sql(), calm);
  assert.equal(item(calmPacket, 'check-confirm').kind, 'check_pass');
  assert.equal(hasItem(calmPacket, 'reports'), false);
});

test('packet: the final status and outcome follow the newest job, even when an older build finished', async () => {
  const visitor = await seedVisitor();
  const a = await seedProject(visitor.id);
  await addJob(a, visitor.id, { kind: 'build', status: 'done' });
  await addJob(a, visitor.id, { kind: 'fix', status: 'running' });
  const pa = await buildEvidencePacket(sql(), a);
  assert.equal(item(pa, 'final').text, 'Final status: running.');
  assert.equal(pa.outcome, 'stopped');

  const b = await seedProject(visitor.id);
  const v = await addVersion(b, { n: 1 });
  await addShareWithReports(b, v, []);
  await addJob(b, visitor.id, { kind: 'build', status: 'done' });
  const pb = await buildEvidencePacket(sql(), b);
  assert.equal(item(pb, 'final').text, 'Final status: shared.');
  assert.equal(pb.outcome, 'ready');

  const c = await seedProject(visitor.id);
  await addJob(c, visitor.id, { kind: 'build', status: 'check_pending' });
  const pc = await buildEvidencePacket(sql(), c);
  assert.equal(item(pc, 'final').text, 'Final status: check pending.');
  assert.equal(pc.outcome, 'ready');

  const d = await seedProject(visitor.id);
  await addJob(d, visitor.id, { kind: 'build', status: 'safety_rule' });
  assert.equal((await buildEvidencePacket(sql(), d)).outcome, 'failed');
});

test('packet: the 16 KB trim keeps the goal first, the final item last, and more than the floor of four', async () => {
  const visitor = await seedVisitor();
  const project = await seedProject(visitor.id);
  // 200 short send items total about 16.2 KB, under the cap, so nothing gets trimmed; 300 push the packet
  // well over 16 KB and the trim has to work. The trim in lib/debrief.mjs splices the second to last item
  // over and over, so it drops the newest send items first and keeps the goal, the early items and the
  // final item, which is the priority the code states and the debrief needs.
  for (let i = 0; i < 300; i++) await addJob(project, visitor.id, { kind: 'build', status: 'done' });
  const packet = await buildEvidencePacket(sql(), project);
  assert.ok(Buffer.byteLength(JSON.stringify(packet.items)) <= 16 * 1024, 'the packet fits one Fast call');
  assert.equal(packet.items[0].evidenceId, 'goal');
  assert.equal(packet.items[packet.items.length - 1].evidenceId, 'final');
  assert.ok(packet.items.length > 4);
  assert.ok(packet.items.filter((i) => i.kind === 'engine_outcome' && i.evidenceId.startsWith('send-')).length < 300, 'the trim dropped send items');
  assert.ok(hasItem(packet, 'send-1'), 'the earliest send item survives the trim');
  assert.equal(hasItem(packet, 'send-300'), false, 'the newest send item is dropped first');
  assert.equal(packet.outcome, 'ready');
});

// ------------------------------------------------------------------ debriefOffered

test('offered: only the newest Send job decides, and every terminal status offers', async () => {
  const visitor = await seedVisitor();
  const none = await seedProject(visitor.id);
  assert.equal(await debriefOffered(sql(), none), false);
  const specOnly = await seedProject(visitor.id);
  await addJob(specOnly, visitor.id, { kind: 'spec_turn', status: 'done' });
  assert.equal(await debriefOffered(sql(), specOnly), false, 'a finished spec turn is not a build');
  const queued = await seedProject(visitor.id);
  await addJob(queued, visitor.id, { kind: 'build', status: 'queued' });
  assert.equal(await debriefOffered(sql(), queued), false);
  const superseded = await seedProject(visitor.id);
  await addJob(superseded, visitor.id, { kind: 'build', status: 'done' });
  await addJob(superseded, visitor.id, { kind: 'fix', status: 'running' });
  assert.equal(await debriefOffered(sql(), superseded), false, 'a newer running fix closes the offer again');
  const resumed = await seedProject(visitor.id);
  await addJob(resumed, visitor.id, { kind: 'fix', status: 'running' });
  await addJob(resumed, visitor.id, { kind: 'fix', status: 'done' });
  await addVersion(resumed, { n: 1 });
  assert.equal(await debriefOffered(sql(), resumed), true);
  for (const status of ['done', 'failed', 'blocked', 'safety_rule', 'check_pending', 'resting']) {
    const p = await seedProject(visitor.id);
    await addJob(p, visitor.id, { kind: 'build', status });
    await addVersion(p, { n: 1 });
    assert.equal(await debriefOffered(sql(), p), true, status);
  }
  // Redteam B4: a terminal send job that never spent and built nothing (budget or
  // resting failure) does not unlock the site-paid debrief.
  const noSpend = await seedProject(visitor.id);
  await addJob(noSpend, visitor.id, { kind: 'build', status: 'failed' });
  assert.equal(await debriefOffered(sql(), noSpend), false, 'no version and no settled send spend');
});

// ------------------------------------------------------------------ createDebrief: fallback triggers

test('create: a blocked provider result becomes the labeled fallback, and the note names the kind', async () => {
  for (const kind of ['block_prompt', 'recitation']) {
    const { visitor, project } = await seedBuiltProject();
    const provider = countingProvider(async () => ({ kind, text: '', usage: USAGE }));
    const { created, row } = await createDebrief(stubCtx({ providers: { [RUNG]: provider } }), project, visitor);
    assert.equal(created, true);
    assert.equal(row.state, 'ready');
    assert.equal(row.source, 'fallback', kind);
    assert.equal(row.note, kind);
    assert.equal(provider.calls, 1);
    assert.match(row.body.summary, /ready to give/);
  }
});

test('create: model text that is not JSON becomes the fallback with note bad_json', async () => {
  const { visitor, project } = await seedBuiltProject();
  const provider = countingProvider(async () => ({ kind: 'ok', text: 'this is not json at all', usage: USAGE }));
  const { row } = await createDebrief(stubCtx({ providers: { [RUNG]: provider } }), project, visitor);
  assert.equal(row.source, 'fallback');
  assert.equal(row.note, 'bad_json');
});

test('create: model JSON that is not an object becomes the fallback with note rejected', async () => {
  const { visitor, project } = await seedBuiltProject();
  const provider = countingProvider(async () => ({ kind: 'ok', json: ['a', 'list'], usage: USAGE }));
  const { row } = await createDebrief(stubCtx({ providers: { [RUNG]: provider } }), project, visitor);
  assert.equal(row.source, 'fallback');
  assert.equal(row.note, 'rejected');
});

test('create: a usable summary with unusable points is salvaged, and the stored body carries no source or evidence', async () => {
  const { visitor, project } = await seedBuiltProject();
  const provider = countingProvider(async () => ({ kind: 'ok', json: { summary: 'A fine summary.', strengths: 'junk' }, usage: USAGE }));
  const { row } = await createDebrief(stubCtx({ providers: { [RUNG]: provider } }), project, visitor);
  assert.equal(row.source, 'coach');
  assert.equal(row.note, 'points rebuilt from the record');
  assert.equal(row.body.summary, 'A fine summary.');
  assert.ok(row.body.strengths.length + row.body.improvements.length > 0, 'the points come from the record');
  assert.equal('source' in row.body, false);
  assert.equal('evidence' in row.body, false);
});

test('create: an unsent provider error settles the debrief reservation at zero, a sent one at the full reserve', async () => {
  const unsent = await seedBuiltProject();
  const p1 = countingProvider(async () => { throw new ProviderError(500, 'never left', { sent: false }); });
  const r1 = await createDebrief(stubCtx({ providers: { [RUNG]: p1 } }), unsent.project, unsent.visitor);
  assert.equal(r1.row.source, 'fallback');
  const rows1 = await sql()('SELECT * FROM reservations WHERE idempotency_key = $1', [`debrief:${unsent.project.id}`]);
  assert.equal(rows1.length, 1);
  assert.equal(rows1[0].state, 'settled');
  assert.equal(Number(rows1[0].actual_micros), 0);
  assert.equal(rows1[0].payer, 'site');

  const sent = await seedBuiltProject();
  const p2 = countingProvider(async () => { throw new ProviderError(503, 'went out'); });
  const r2 = await createDebrief(stubCtx({ providers: { [RUNG]: p2 } }), sent.project, sent.visitor);
  assert.equal(r2.row.source, 'fallback');
  const rows2 = await sql()('SELECT * FROM reservations WHERE idempotency_key = $1', [`debrief:${sent.project.id}`]);
  assert.equal(Number(rows2[0].actual_micros), Number(rows2[0].micros), 'a sent call settles at its reserve');
  assert.ok(Number(rows2[0].micros) > 0);
});

test('create: when the site cap refuses the reserve, no call is made and the note names the cap', async () => {
  const { visitor, project } = await seedBuiltProject();
  const ledgerCalls = [];
  const ledger = {
    reserve: async () => ({ ok: false, reason: 'total' }),
    markStarted: async () => { ledgerCalls.push('markStarted'); return true; },
    release: async () => { ledgerCalls.push('release'); },
    settle: async () => { ledgerCalls.push('settle'); },
  };
  const provider = countingProvider(async () => ({ kind: 'ok', json: coachJson(), usage: USAGE }));
  const { row } = await createDebrief(stubCtx({ ledger, providers: { [RUNG]: provider } }), project, visitor);
  assert.equal(row.source, 'fallback');
  assert.equal(row.note, 'cap_total');
  assert.equal(provider.calls, 0);
  assert.deepEqual(ledgerCalls, []);
});

test('create: a reserve that cannot start is released, no call is made, and the note says late_start', async () => {
  const { visitor, project } = await seedBuiltProject();
  const released = [];
  const ledger = {
    reserve: async () => ({ ok: true }),
    markStarted: async () => false,
    release: async (key) => { released.push(key); },
    settle: async () => { throw new Error('settle must not run'); },
  };
  const provider = countingProvider(async () => ({ kind: 'ok', json: coachJson(), usage: USAGE }));
  const { row } = await createDebrief(stubCtx({ ledger, providers: { [RUNG]: provider } }), project, visitor);
  assert.equal(row.source, 'fallback');
  assert.equal(row.note, 'late_start');
  assert.deepEqual(released, [`debrief:${project.id}`]);
  assert.equal(provider.calls, 0);
});

test('create: while the site is resting, the fallback is stored without touching the ledger or the provider', async () => {
  const { visitor, project } = await seedBuiltProject();
  let ledgerTouched = false;
  const ledger = {
    reserve: async () => { ledgerTouched = true; return { ok: true }; },
    markStarted: async () => { ledgerTouched = true; return true; },
    release: async () => { ledgerTouched = true; },
    settle: async () => { ledgerTouched = true; },
  };
  const provider = countingProvider(async () => ({ kind: 'ok', json: coachJson(), usage: USAGE }));
  const ctx = stubCtx({ ledger, providers: { [RUNG]: provider }, restReason: async () => 'paused' });
  const { row } = await createDebrief(ctx, project, visitor);
  assert.equal(row.source, 'fallback');
  assert.equal(row.note, 'resting');
  assert.equal(ledgerTouched, false);
  assert.equal(provider.calls, 0);
});

// ------------------------------------------------------------------ createDebrief: once only

test('create: two racing calls make one model call, and both callers get the same debrief', async () => {
  const { visitor, project } = await seedBuiltProject();
  const provider = countingProvider(async () => {
    await new Promise((r) => setTimeout(r, 250));
    return { kind: 'ok', json: coachJson(), usage: USAGE };
  });
  const ctx = stubCtx({ providers: { [RUNG]: provider } });
  const [a, b] = await Promise.all([createDebrief(ctx, project, visitor), createDebrief(ctx, project, visitor)]);
  assert.equal(provider.calls, 1);
  assert.deepEqual([a.created, b.created].sort(), [false, true]);
  assert.equal(a.row.source, 'coach');
  assert.deepEqual(a.row.body, b.row.body);
  const rows = await sql()('SELECT * FROM reservations WHERE idempotency_key = $1', [`debrief:${project.id}`]);
  assert.equal(rows.length, 1, 'one reservation for the one call');
});

test('create: a pending row from another writer is waited for, never duplicated and never called for', async () => {
  const { visitor, project } = await seedBuiltProject();
  await sql()("INSERT INTO debriefs (project_id, state, created_at) VALUES ($1, 'pending', $2::timestamptz)", [project.id, nowIso()]);
  const provider = countingProvider(async () => ({ kind: 'ok', json: coachJson(), usage: USAGE }));
  const pending = createDebrief(stubCtx({ providers: { [RUNG]: provider } }), project, visitor);
  let settled = false;
  pending.then(() => { settled = true; }, () => { settled = true; });
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(settled, false, 'the second caller waits instead of starting its own call');
  assert.equal(provider.calls, 0);
  const body = { summary: 'Written by the other writer.', strengths: [], improvements: [], nextActions: [] };
  const packet = { projectId: project.id, outcome: 'ready', items: [] };
  await sql()("UPDATE debriefs SET state = 'ready', source = 'fallback', body = $2::jsonb, packet = $3::jsonb WHERE project_id = $1",
    [project.id, JSON.stringify(body), JSON.stringify(packet)]);
  const { created, row } = await pending;
  assert.equal(created, false);
  assert.equal(row.body.summary, 'Written by the other writer.');
  assert.equal(provider.calls, 0);
});

test('create: if building the packet fails, the pending claim is removed and a retry can succeed', async () => {
  const { visitor, project } = await seedBuiltProject();
  const realSql = sql();
  const flakySql = (q, p) => { if (String(q).includes('FROM versions')) throw new Error('boom'); return realSql(q, p); };
  const provider = countingProvider(async () => ({ kind: 'ok', json: coachJson(), usage: USAGE }));
  await assert.rejects(createDebrief(stubCtx({ sql: flakySql, providers: { [RUNG]: provider } }), project, visitor), /boom/);
  assert.equal((await realSql('SELECT * FROM debriefs WHERE project_id = $1', [project.id])).length, 0, 'no pending row is left behind');
  const retry = await createDebrief(stubCtx({ providers: { [RUNG]: provider } }), project, visitor);
  assert.equal(retry.created, true);
  assert.equal(retry.row.source, 'coach');
});

// ------------------------------------------------------------------ the view and the wrapper validation edge

test('view: the label, the evidence and the created date all come from the stored row', () => {
  const packet = { projectId: 'p', outcome: 'ready', items: [{ evidenceId: 'goal', kind: 'goal', text: 'g' }] };
  const body = { summary: 'Done.', strengths: [], improvements: [], nextActions: [] };
  const created = new Date('2026-12-08T12:00:00.000Z');
  const coach = debriefView({ source: 'coach', body, packet, created_at: created });
  assert.equal(coach.label, "Written by AI from your project's own record. It can't change your project or spend anything.");
  assert.equal(coach.label, DEBRIEF_LABELS.coach);
  assert.equal(coach.source, 'coach');
  assert.deepEqual(coach.evidence, packet.items);
  assert.equal(coach.createdAt, '2026-12-08T12:00:00.000Z');
  const fallback = debriefView({ source: 'fallback', body, packet, created_at: created });
  assert.equal(fallback.label, "The AI coach wasn't available, so this one's built straight from your project's record. No AI wrote it.");
  assert.equal(fallback.summary, 'Done.');
});

test('validate through the wrapper: a summary that is all score talk gives way to the first point', () => {
  const packet = { projectId: 'p', outcome: 'ready', items: [{ evidenceId: 'goal', kind: 'goal', text: 'g' }] };
  const out = validateDebrief({ summary: 'You scored 9/10 overall.', strengths: [{ observation: 'You named who it was for.', evidenceIds: ['goal'], lessonId: LESSON_ID }], improvements: [] }, packet, LESSONS);
  assert.ok(out);
  assert.equal(out.source, 'coach');
  assert.equal(out.summary, 'You named who it was for.');
});
