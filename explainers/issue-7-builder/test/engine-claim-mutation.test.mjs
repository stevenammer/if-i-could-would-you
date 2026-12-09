// Mutation tests for the engine claim: the claim UPDATEs inside runJob (lib/jobs.mjs), which the
// app and bin/engine-worker.mjs share, and the worker's candidate loop in tick(). Companion to
// test/engine-worker-mutation.test.mjs (the round 5 rewrite), which pins the candidate query's
// own staleness edge, kill versus pause precedence, heartbeat fencing, config fallbacks, claim
// order and fail-closed startup. This file covers only boundaries that file and the existing
// suite do not: the started-job resume claim and what it measures staleness from, the claim's
// behavior when the project, approval, spec or visitor changed state around it, mixed kinds in
// one queue, the candidate loop skipping busy, missing and finished candidates, its LIMIT 10
// window, and the kill switch tripping between the candidate query and the claim update.
//
// Import audit (every import verified against the repo at the commit this file was written for):
//   node:test, node:assert/strict, node:crypto, node:fs, node:os, node:path
//     Node builtins (randomUUID from node:crypto seeds bare job rows).
//   ./helpers.mjs: startServer, newProject, approveAndBuild, waitStatus
//     All exported by test/helpers.mjs.
//   ./best-fixtures.mjs: goodSteps
//     Exported by test/best-fixtures.mjs.
//   ../bin/engine-worker.mjs: createWorker
//     Exported by bin/engine-worker.mjs. tick() is the candidate loop under test in section C.
//   ../lib/jobs.mjs: runJob
//     Exported by lib/jobs.mjs; the claim UPDATEs live inside it, so sections A and B call it
//     directly on a worker context. No existing test file imports it; nothing else is taken
//     from that module.
//   ../lib/engine/incidents.mjs: clearKillSwitch, killSwitchOn
//     Both exported by lib/engine/incidents.mjs.
// Helpers this file needs beyond the existing suite's (seedStarted, seedClaimed, insertJobRow,
// afterCandidates) are defined in this file.
//
// Setup mirrors test/engine-worker.test.mjs and the round 5 file: one server with ENGINE fake
// and ENGINE_REMOTE=1, the i7_worker role applied, workers built on asWorker(), Best jobs
// queued through newProject and approveAndBuild. Direct row surgery (seeding a running job,
// deleting an approval, deleting a project) goes through the app's own sql, standing in for
// the app or an operator, never through the worker's role.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer, newProject, approveAndBuild, waitStatus } from './helpers.mjs';
import { goodSteps } from './best-fixtures.mjs';
import { createWorker } from '../bin/engine-worker.mjs';
import { runJob } from '../lib/jobs.mjs';
import { clearKillSwitch, killSwitchOn } from '../lib/engine/incidents.mjs';

let s;
let dir;
let engineScript;
const workers = [];
before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'i7-claim-mut-'));
  engineScript = join(dir, 'engine.json');
  writeFileSync(engineScript, '[]');
  s = await startServer({ ENGINE: 'fake', ENGINE_REMOTE: '1', FAKE_ENGINE_SCRIPT: engineScript, ENGINE_POLL_MS: '20' });
  const roleSql = readFileSync(new URL('../ops/oracle/i7_worker_role.sql', import.meta.url), 'utf8').split('\n').filter((l) => !/^ALTER ROLE i7_worker LOGIN/.test(l)).join('\n');
  await s.ctx.sql.exec(roleSql);
});
const asWorker = () => {
  const run = (work) => s.ctx.sql.transaction(async (tx) => { await tx('SET LOCAL ROLE i7_worker'); return work(tx); });
  const q = (statement, values) => run((tx) => tx(statement, values));
  q.transaction = run;
  return q;
};
after(async () => {
  for (const w of workers) await w.stop().catch(() => {});
  await s.close();
});

const sql = () => s.ctx.sql;
const setEngine = (steps) => writeFileSync(engineScript, JSON.stringify(steps));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function worker(extra = {}) {
  const w = createWorker({ env: { PROVIDER: 'fake', ENGINE: 'fake', FAKE_ENGINE_SCRIPT: engineScript, ENGINE_POLL_MS: '20', ENGINE_DATA_DIR: join(dir, 'engine'),
    GIFT_ORIGIN: s.giftOrigin, I7_SECRET: s.ctx.secret, WORKER_POLL_MS: '30', WORKER_HEARTBEAT_MS: '100', ...extra }, sql: asWorker(), providers: s.ctx.providers });
  workers.push(w);
  return w;
}
function workerOn(sqlFn, extra = {}) {
  const w = createWorker({ env: { PROVIDER: 'fake', ENGINE: 'fake', FAKE_ENGINE_SCRIPT: engineScript, ENGINE_POLL_MS: '20', ENGINE_DATA_DIR: join(dir, 'engine'),
    GIFT_ORIGIN: s.giftOrigin, I7_SECRET: s.ctx.secret, WORKER_POLL_MS: '30', WORKER_HEARTBEAT_MS: '100', ...extra }, sql: sqlFn, providers: s.ctx.providers });
  workers.push(w);
  return w;
}
async function queueBest(steps = goodSteps()) {
  setEngine(steps);
  s.setScript([]);
  const { client, id } = await newProject(s);
  const { build } = await approveAndBuild(client, id, { tier: 'best' });
  assert.equal(build.status, 202, JSON.stringify(build.data));
  return { client, id, jobId: build.data.jobId };
}
const jobRow = async (id) => (await sql()('SELECT * FROM jobs WHERE id = $1', [id]))[0];
const engineRow = async (id) => (await sql()('SELECT * FROM engine_runs WHERE run_id = $1', [id]))[0];
const reservationsFor = async (jobId) => sql()('SELECT * FROM reservations WHERE idempotency_key LIKE $1', [`job:${jobId}:%`]);
async function until(fn, ms = 10_000) {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('timed out'); await sleep(25); }
}
async function cleared() {
  await clearKillSwitch(sql());
  await sql()("UPDATE switches SET on_since = NULL WHERE name = 'pause_generation'").catch(() => {});
}
const tripKill = () => sql()('UPDATE incident_kill SET tripped_at = $1::timestamptz WHERE id = 1', [new Date().toISOString()]);
const failJob = (id) => sql()("UPDATE jobs SET status = 'failed', error_code = 'test' WHERE id = $1", [id]);
const slowSteps = (ms) => goodSteps().flatMap((x, i) => (i === 1 ? [x, { kind: 'sleep', ms }] : [x]));

// Fabricates a running job whose provider request already started (the resume claim's input),
// with chosen attempts, heartbeat and started_at. The engine run itself is not fabricated:
// when the resume claim lands, runAgentBuild finds no run and starts one, as it does for a
// worker that died before its engine wrote anything.
async function seedStarted(jobId, { attempts = 1, heartbeatAt, startedAt }) {
  await sql()(`UPDATE jobs SET status = 'running', attempts = $2, provider_request_started_at = $3::timestamptz,
    heartbeat_at = $4::timestamptz, started_at = $5::timestamptz WHERE id = $1`,
  [jobId, attempts, startedAt, heartbeatAt, startedAt]);
}
// Fabricates a job that was claimed once and died before the provider request started: the
// general claim's input. started_at is already set, provider_request_started_at is NULL.
async function seedClaimed(jobId, { attempts = 1, heartbeatAt, startedAt }) {
  await sql()(`UPDATE jobs SET status = 'running', attempts = $2, heartbeat_at = $3::timestamptz,
    started_at = $4::timestamptz WHERE id = $1`, [jobId, attempts, heartbeatAt, startedAt]);
}
// A bare job row on an existing project, for kinds and states the API will not leave sitting
// in the queue. Only the columns the candidate query and runJob's early returns look at are
// meaningful; a row that reaches runAgentBuild is always a real queueBest job instead.
async function insertJobRow({ projectId, visitorId, kind, status = 'queued', attempts = 0, heartbeatAt = null }) {
  const id = randomUUID();
  await sql()(`INSERT INTO jobs (id, project_id, visitor_id, kind, status, idempotency_key, attempts, heartbeat_at, created_at)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8::timestamptz, now())`,
  [id, projectId, visitorId, kind, status, `seed:${id}`, attempts, heartbeatAt]);
  return id;
}
// Wraps the worker's sql so a mutation lands after the candidate query has returned its rows
// but before tick() calls runJob on any of them: the seam between the query and the claim
// update. The mutation runs once, through the app's sql, standing in for another actor (a
// competing worker, the app, an operator). Returns the wrapped sql function.
function afterCandidates(mutate) {
  const base = asWorker();
  let fired = false;
  const q = async (statement, values) => {
    const rows = await base(statement, values);
    if (!fired && /SELECT id FROM jobs/.test(statement)) { fired = true; await mutate(rows); }
    return rows;
  };
  q.transaction = base.transaction;
  return q;
}

// ---------------------------------------------------------------------------
// Section A: the resume claim inside runJob, for a job whose provider request already
// started. It reads staleness from heartbeat_at only. Two layers decide: the fresh check
// (running and heartbeat newer than now minus 60,000 ms is busy) and the claim UPDATE's own
// condition (heartbeat strictly older than now minus 60,000 ms). The round 5 file pins the
// same edge on the worker's candidate query for unstarted jobs; this is the other claim,
// reached only through runJob, and it also owns started_at, which it never writes.
// The clock is frozen with env NOW at an ordinary Tuesday, as in the round 5 file.
const FIXED_NOW = '2026-12-08T15:00:00.000Z';
const fixedMinus = (ms) => new Date(Date.parse(FIXED_NOW) - ms).toISOString();
const frozenWorker = () => worker({ NOW: FIXED_NOW });

test('resume claim: a started job with a heartbeat 59,999 ms old is busy, attempts untouched', async () => {
  await cleared();
  const { jobId } = await queueBest();
  await seedStarted(jobId, { attempts: 2, heartbeatAt: fixedMinus(59_999), startedAt: fixedMinus(300_000) });
  const out = await runJob(frozenWorker().ctx, jobId);
  assert.deepEqual(out, { ran: false, reason: 'busy' });
  const row = await jobRow(jobId);
  assert.equal(row.status, 'running');
  assert.equal(Number(row.attempts), 2);
  await failJob(jobId);
});

test('resume claim: a heartbeat exactly 60,000 ms old is still busy (both layers refuse at the edge)', async () => {
  await cleared();
  const { jobId } = await queueBest();
  await seedStarted(jobId, { attempts: 2, heartbeatAt: fixedMinus(60_000), startedAt: fixedMinus(300_000) });
  // The fresh check lets it through (fresh means strictly newer), and the claim UPDATE then
  // refuses it (stale means strictly older). Same answer, second layer: the edge is pinned
  // where a mutation to either comparison would have to break both to change the outcome.
  const out = await runJob(frozenWorker().ctx, jobId);
  assert.deepEqual(out, { ran: false, reason: 'busy' });
  const row = await jobRow(jobId);
  assert.equal(row.status, 'running');
  assert.equal(Number(row.attempts), 2);
  await failJob(jobId);
});

test('resume claim: a heartbeat 60,001 ms old is claimed, and the claim leaves started_at untouched', async () => {
  await cleared();
  const { client, id, jobId } = await queueBest();
  await seedStarted(jobId, { attempts: 2, heartbeatAt: fixedMinus(60_001), startedAt: fixedMinus(300_000) });
  setEngine(goodSteps());
  const out = await runJob(frozenWorker().ctx, jobId);
  assert.equal(out.ran, true);
  const row = await jobRow(jobId);
  assert.equal(Number(row.attempts), 3, 'the resume claim increments attempts exactly once');
  assert.equal(new Date(row.started_at).getTime(), Date.parse(fixedMinus(300_000)), 'the resume claim never writes started_at');
  assert.equal(new Date(row.heartbeat_at).getTime(), Date.parse(FIXED_NOW), 'the claim restamps the heartbeat to the claim time');
  const st = await waitStatus(client, id, { timeoutMs: 15_000 });
  assert.equal(st.data.status, 'done', JSON.stringify(st.data));
});

test('resume claim: an ancient started_at does not make a job stale while its heartbeat is fresh', async () => {
  await cleared();
  const { jobId } = await queueBest();
  // Started an hour ago, heartbeat one second old. If staleness were measured from
  // started_at this would be claimed; the claim reads heartbeat_at only.
  await seedStarted(jobId, { attempts: 1, heartbeatAt: fixedMinus(1_000), startedAt: fixedMinus(3_600_000) });
  const out = await runJob(frozenWorker().ctx, jobId);
  assert.deepEqual(out, { ran: false, reason: 'busy' });
  assert.equal(Number((await jobRow(jobId)).attempts), 1);
  await failJob(jobId);
});

test('general claim: a job claimed once and lost before the provider keeps its first started_at (COALESCE)', async () => {
  await cleared();
  const { client, id, jobId } = await queueBest();
  await seedClaimed(jobId, { attempts: 1, heartbeatAt: fixedMinus(120_000), startedAt: fixedMinus(300_000) });
  setEngine(goodSteps());
  const out = await runJob(frozenWorker().ctx, jobId);
  assert.equal(out.ran, true);
  const row = await jobRow(jobId);
  assert.equal(Number(row.attempts), 2);
  assert.equal(new Date(row.started_at).getTime(), Date.parse(fixedMinus(300_000)), 'started_at is the first claim time, kept by COALESCE');
  assert.equal(new Date(row.heartbeat_at).getTime(), Date.parse(FIXED_NOW));
  const st = await waitStatus(client, id, { timeoutMs: 15_000 });
  assert.equal(st.data.status, 'done', JSON.stringify(st.data));
});

// ---------------------------------------------------------------------------
// Section B: the claim against a world that changed after the job was queued. The claim
// itself checks none of this; the guard and runAgentBuild decide, after attempts has
// already moved. Each test pins what the claim costs and what it does not touch.

test('claim, then approval gone: the claim lands, the job fails approval_required, no engine run, no money', async () => {
  await cleared();
  const { jobId } = await queueBest();
  const approvalId = (await jobRow(jobId)).approval_id;
  assert.ok(approvalId);
  await sql()('DELETE FROM approvals WHERE id = $1', [approvalId]);
  const out = await worker().tick();
  assert.equal(out.claimed, true);
  assert.equal(out.jobId, jobId);
  const row = await jobRow(jobId);
  assert.equal(Number(row.attempts), 1, 'the claim landed before the approval was ever checked');
  assert.equal(row.status, 'failed');
  assert.equal(row.error_code, 'approval_required');
  assert.equal(await engineRow(jobId), undefined, 'the engine was never started');
  assert.deepEqual(await reservationsFor(jobId), [], 'no reservation was made for the job');
});

test('claim, then spec changed: the claim lands, the guard fails the job as spec_changed before any spend', async () => {
  await cleared();
  const { id, jobId } = await queueBest();
  await sql()('UPDATE projects SET spec_rev = spec_rev + 1 WHERE id = $1', [id]);
  const out = await worker().tick();
  assert.equal(out.claimed, true);
  const row = await jobRow(jobId);
  assert.equal(Number(row.attempts), 1);
  assert.equal(row.status, 'failed');
  assert.equal(row.error_code, 'spec_changed');
  assert.equal(await engineRow(jobId), undefined);
  assert.deepEqual(await reservationsFor(jobId), []);
});

// SUSPECTED: a job cancelled by the guard (here, the visitor marked under 18 after queueing)
// is never finished by the worker. runJob returns cancelled without calling finishJob, so the
// job stays running, goes stale, and is claimed and cancelled again every stale window,
// attempts climbing, until the app deletes the project and the cascade takes the job with it.
// No money moves (the guard runs before any provider call on this path), but the job has no
// terminal state of its own. Pinned as observed; the fix belongs on the app side or in
// runJob's Cancelled handling, not in this test.
test('claim, then under 18: the claim lands, the run cancels, and the job is left running to be claimed again', async () => {
  await cleared();
  const { jobId } = await queueBest();
  const visitorId = (await jobRow(jobId)).visitor_id;
  await sql()('UPDATE visitors SET under18 = true WHERE id = $1', [visitorId]);
  const w = worker();
  const first = await w.tick();
  assert.equal(first.claimed, true);
  assert.equal(first.result.cancelled, true);
  let row = await jobRow(jobId);
  assert.equal(row.status, 'running', 'a cancelled job is not finished; it stays running');
  assert.equal(Number(row.attempts), 1);
  assert.equal(await engineRow(jobId), undefined);
  assert.deepEqual(await reservationsFor(jobId), [], 'the guard cancelled before any reservation');
  await sql()('UPDATE jobs SET heartbeat_at = $2::timestamptz WHERE id = $1', [jobId, new Date(Date.now() - 120_000).toISOString()]);
  const second = await w.tick();
  assert.equal(second.claimed, true);
  assert.equal(second.result.cancelled, true);
  row = await jobRow(jobId);
  assert.equal(row.status, 'running');
  assert.equal(Number(row.attempts), 2, 'the same job is claimed and cancelled again one stale window later');
  await sql()('UPDATE visitors SET under18 = false WHERE id = $1', [visitorId]);
  await failJob(jobId);
});

test('runJob on a job whose project was deleted reports missing and touches nothing', async () => {
  await cleared();
  const { id, jobId } = await queueBest();
  await sql()('DELETE FROM projects WHERE id = $1', [id]);
  assert.equal(await jobRow(jobId), undefined, 'the jobs row went with its project (ON DELETE CASCADE)');
  const out = await runJob(worker().ctx, jobId);
  assert.deepEqual(out, { ran: false, reason: 'missing' });
  assert.equal(await engineRow(jobId), undefined);
  assert.deepEqual(await reservationsFor(jobId), []);
});

test('project deleted mid-run: the run cancels, the engine is stopped, and no reservation is left held', async () => {
  await cleared();
  const { id, jobId } = await queueBest(slowSteps(20_000));
  const w = worker();
  const run = w.tick();
  await until(async () => (await engineRow(jobId))?.calls >= 1);
  await sql()('DELETE FROM projects WHERE id = $1', [id]);
  const out = await run;
  assert.equal(out.claimed, true);
  assert.equal(out.result.cancelled, true, 'the next guard check finds no project and cancels the run');
  assert.equal(await jobRow(jobId), undefined, 'the job row was cascade deleted under the running worker');
  assert.equal((await engineRow(jobId)).state, 'stopped', 'the engine run was stopped, not left going');
  const held = (await reservationsFor(jobId)).filter((r) => r.state === 'reserved');
  assert.deepEqual(held, [], 'settleLeftovers left nothing reserved for the deleted job');
});

test('approval deleted mid-run: the build completes anyway (the approval is read once, at entry)', async () => {
  await cleared();
  const { jobId } = await queueBest(slowSteps(2_500));
  const approvalId = (await jobRow(jobId)).approval_id;
  const w = worker();
  const run = w.tick();
  await until(async () => (await engineRow(jobId))?.state === 'running');
  await sql()('DELETE FROM approvals WHERE id = $1', [approvalId]);
  await run;
  const row = await jobRow(jobId);
  assert.equal(row.status, 'done', 'nothing re-reads the approval after runAgentBuild entry, so the build finishes');
  assert.equal(Number(row.attempts), 1);
});

// ---------------------------------------------------------------------------
// Section C: the worker's candidate loop. tick() asks for agent_build candidates only,
// ordered by seq, at most 10, and walks the list: a candidate whose runJob answers busy,
// finished or missing does not end the tick, the next candidate gets its chance.

test('mixed kinds: earlier jobs of other kinds are invisible to the worker, stale or not', async () => {
  await cleared();
  // The other-kind jobs sit on their own project, not the one under test: activeJob() counts any
  // queued or running job on a project as a build already running, whatever its kind, so seeding
  // them on the project being built makes the app refuse the build with 409 busy_project before
  // the worker ever looks at the queue. That refusal is the app working as written (one active
  // job per project), and it is not what this test pins. The worker's candidate query is global
  // and kind filtered, so the pin is identical from over here: three earlier-seq jobs of other
  // kinds, one of them a stale running build, and the only agent_build job still gets claimed.
  const other = await newProject(s);
  const otherVisitorId = (await sql()('SELECT visitor_id FROM projects WHERE id = $1', [other.id]))[0].visitor_id;
  const buildQueued = await insertJobRow({ projectId: other.id, visitorId: otherVisitorId, kind: 'build' });
  const specQueued = await insertJobRow({ projectId: other.id, visitorId: otherVisitorId, kind: 'spec_turn' });
  const buildStale = await insertJobRow({ projectId: other.id, visitorId: otherVisitorId, kind: 'build', status: 'running', attempts: 2, heartbeatAt: new Date(Date.now() - 120_000).toISOString() });
  const { client, id } = await newProject(s);
  const { build } = await approveAndBuild(client, id, { tier: 'best' });
  assert.equal(build.status, 202, JSON.stringify(build.data));
  const jobId = build.data.jobId;
  setEngine(goodSteps());
  const out = await worker().tick();
  assert.equal(out.claimed, true);
  assert.equal(out.jobId, jobId, 'the only agent_build job is claimed despite its later seq');
  assert.equal((await jobRow(jobId)).status, 'done');
  for (const [seeded, status, attempts] of [[buildQueued, 'queued', 0], [specQueued, 'queued', 0], [buildStale, 'running', 2]]) {
    const row = await jobRow(seeded);
    assert.equal(row.status, status, 'a job of another kind is left exactly as seeded');
    assert.equal(Number(row.attempts), attempts);
    await failJob(seeded);
  }
});

test('candidate loop: a candidate claimed by someone else between the query and runJob is skipped as busy', async () => {
  await cleared();
  const a = await queueBest();
  const b = await queueBest();
  setEngine(goodSteps());
  const wrapped = afterCandidates(async () => {
    // A competing worker's claim on A lands in the seam: running, started, heartbeat fresh.
    await sql()(`UPDATE jobs SET status = 'running', attempts = attempts + 1,
      provider_request_started_at = now(), heartbeat_at = now() WHERE id = $1`, [a.jobId]);
  });
  const out = await workerOn(wrapped).tick();
  assert.equal(out.claimed, true);
  assert.equal(out.jobId, b.jobId, 'tick moved past the busy candidate and claimed the next one');
  assert.equal((await jobRow(b.jobId)).status, 'done');
  const rowA = await jobRow(a.jobId);
  assert.equal(rowA.status, 'running');
  assert.equal(Number(rowA.attempts), 1, 'only the competing claim moved A; runJob added nothing');
  await failJob(a.jobId);
});

test('candidate loop: a candidate whose project is deleted between the query and runJob is skipped as missing', async () => {
  await cleared();
  const a = await queueBest();
  const b = await queueBest();
  setEngine(goodSteps());
  const wrapped = afterCandidates(async () => { await sql()('DELETE FROM projects WHERE id = $1', [a.id]); });
  const out = await workerOn(wrapped).tick();
  assert.equal(out.claimed, true);
  assert.equal(out.jobId, b.jobId);
  assert.equal(await jobRow(a.jobId), undefined);
  assert.equal((await jobRow(b.jobId)).status, 'done');
});

test('candidate loop: a candidate that fails between the query and runJob is skipped as finished', async () => {
  await cleared();
  const a = await queueBest();
  const b = await queueBest();
  setEngine(goodSteps());
  const wrapped = afterCandidates(async () => { await failJob(a.jobId); });
  const out = await workerOn(wrapped).tick();
  assert.equal(out.claimed, true);
  assert.equal(out.jobId, b.jobId, 'a terminal candidate does not end the tick');
  assert.equal((await jobRow(a.jobId)).status, 'failed');
  assert.equal(Number((await jobRow(a.jobId)).attempts), 0, 'runJob never claimed the finished candidate');
  assert.equal((await jobRow(b.jobId)).status, 'done');
});

test('candidate loop: the LIMIT 10 window means an eleventh claimable job waits for a later tick', async () => {
  await cleared();
  await sql()("UPDATE jobs SET status = 'failed', error_code = 'test' WHERE kind = 'agent_build' AND status IN ('queued', 'running')");
  const { id } = await newProject(s);
  const visitorId = (await sql()('SELECT visitor_id FROM projects WHERE id = $1', [id]))[0].visitor_id;
  const seeded = [];
  for (let i = 0; i < 10; i++) seeded.push(await insertJobRow({ projectId: id, visitorId, kind: 'agent_build' }));
  const q = await queueBest();
  setEngine(goodSteps());
  // Every candidate in the window is claimed by someone else in the seam, so each runJob
  // answers busy and the loop walks off the end of its list of 10 without reaching Q.
  const wrapped = afterCandidates(async (rows) => {
    for (const r of rows) {
      await sql()(`UPDATE jobs SET status = 'running', attempts = attempts + 1,
        provider_request_started_at = now(), heartbeat_at = now() WHERE id = $1`, [r.id]);
    }
  });
  const out = await workerOn(wrapped).tick();
  assert.equal(out.claimed, false);
  assert.equal(out.reason, 'idle');
  const rowQ = await jobRow(q.jobId);
  assert.equal(rowQ.status, 'queued', 'the eleventh job was never in the window this tick');
  assert.equal(Number(rowQ.attempts), 0);
  for (const seededId of seeded) await failJob(seededId);
  await failJob(q.jobId);
});

// CONFIRMED BUG (round 10 triage), in two halves. The word half was the test's mistake: when
// the switch is already on, engine.start creates the run in state 'stopped', the poll loop
// breaks before any between-steps check, and the job ends failed with error_code 'stopped'.
// That word is honest for that path; 'tripwire' belongs to a kill caught between steps of a
// run that actually started. The money half was real: nothing between the claim and
// engine.start reads the switch, and runAgentBuild moderates the spec first, so on unpatched
// code the moderation reserved and settled site money after the trip, and only then did
// engine.start notice. The patch (patches-engine-claim.diff) rechecks killSwitchOn in runJob
// right after each claim, so a Best job claimed into a tripped switch fails as a tripwire
// before any provider call. This test pins the patched behavior; on unpatched code it fails
// twice over, on the error_code ('stopped', not 'tripwire') and on the settled reservation.
test('kill switch trips between the candidate query and the claim: the claim lands, the recheck fails it as a tripwire, and no money moves', async () => {
  await cleared();
  const { jobId } = await queueBest(slowSteps(20_000));
  const wrapped = afterCandidates(async () => { await tripKill(); });
  const out = await workerOn(wrapped).tick();
  assert.equal(await killSwitchOn(sql()), true);
  assert.equal(out.claimed, true, 'the claim was not blocked by a switch that tripped after claimBlocker ran');
  assert.equal(out.jobId, jobId);
  assert.equal(out.result.status, 'failed');
  const row = await jobRow(jobId);
  assert.equal(Number(row.attempts), 1);
  assert.equal(row.status, 'failed');
  assert.equal(row.error_code, 'tripwire', 'the recheck right after the claim stopped the job before anything ran');
  assert.equal(await engineRow(jobId), undefined, 'the engine run was never started');
  assert.deepEqual(await reservationsFor(jobId), [], 'no reservation was made, so no moderation money settled after the trip');
  await cleared();
});
