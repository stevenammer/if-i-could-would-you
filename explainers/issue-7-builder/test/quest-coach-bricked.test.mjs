// The bricked quest_coach turn (Dec 16 screenshot): a coach job sat queued forever, Post
// greyed out polling it with no deadline, and every retry handed back the same stranded job.
// These tests pin the recovery: a still-queued job is re-enqueued on the next post, a running
// job never is, the insert winner always enqueues, and the thread poll gives up honestly.
// Server half runs the real registerStageRoutes with fake deps (no DB, no provider, no spend).
// Client half is static pins in the ui-static style, since public/app.mjs is a page script.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerStageRoutes } from '../lib/stage-routes.mjs';

const read = (name) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');

function harness({ active = null, created = { id: 'job-new', existing: false }, afterCreate } = {}) {
  let made = false;
  const enqueued = [];
  const fail = (status, code, message, extra = {}) => {
    throw Object.assign(new Error(message), { status, code, ...extra });
  };
  const routes = registerStageRoutes({
    on: () => {}, json: (status, body) => ({ status, body }), fail,
    adult: async () => ({ id: 'visitor-1' }), ownProject: async () => project,
    readJson: async () => ({}), privacyCheck: () => {},
    activeJob: async () => (made && afterCreate !== undefined ? afterCreate : active),
    createJob: async () => { made = true; return created; },
    refuseIfResting: async () => {}, rate: () => {},
    ctx: {
      sql: async () => [{ n: 0 }], env: {}, log: () => {},
      clock: { now: () => new Date() },
      enqueue: async (jobId) => { enqueued.push(jobId); return true; },
    },
    agentMaxMicros: 0,
  });
  const project = { id: 'project-1', quest_coach: { messages: [] } };
  return { routes, enqueued, project, visitor: { id: 'visitor-1' }, request: {} };
}

test('a stranded queued coach job is re-enqueued on the next post, same job back', async () => {
  const h = harness({ active: { id: 'job-stuck', kind: 'quest_coach', status: 'queued' } });
  const turn = await h.routes.startQuestCoachTurn(h.project, h.visitor, h.request, 'Hello?');
  assert.deepEqual(turn, { jobId: 'job-stuck', existing: true });
  assert.deepEqual(h.enqueued, ['job-stuck'], 'the retry must enqueue the queued job, not just return it');
});

test('a running coach job is never re-enqueued', async () => {
  const h = harness({ active: { id: 'job-running', kind: 'quest_coach', status: 'running' } });
  const turn = await h.routes.startQuestCoachTurn(h.project, h.visitor, h.request, 'Hello?');
  assert.deepEqual(turn, { jobId: 'job-running', existing: true });
  assert.deepEqual(h.enqueued, [], 'a repeat run after the provider started is the uncertain-failure path');
});

test('a stranded queued job of another kind is re-enqueued before the busy refusal', async () => {
  const h = harness({ active: { id: 'job-extract', kind: 'quest_extract', status: 'queued' } });
  await assert.rejects(
    () => h.routes.startQuestCoachTurn(h.project, h.visitor, h.request, 'Hello?'),
    (error) => error.status === 409 && error.code === 'busy_project');
  assert.deepEqual(h.enqueued, ['job-extract'], 'any post nudges the stranded job, so the project unbricks');
});

test('a new coach job is enqueued and awaited before the turn answers', async () => {
  const h = harness();
  const turn = await h.routes.startQuestCoachTurn(h.project, h.visitor, h.request, 'A card for my sister');
  assert.deepEqual(turn, { jobId: 'job-new', existing: false });
  assert.deepEqual(h.enqueued, ['job-new']);
});

test('an existing job from a lost insert race is enqueued too while it is still queued', async () => {
  const h = harness({ created: { id: 'job-raced', existing: true }, afterCreate: { id: 'job-raced', kind: 'quest_coach', status: 'queued' } });
  const turn = await h.routes.startQuestCoachTurn(h.project, h.visitor, h.request, 'A card for my sister');
  assert.deepEqual(turn, { jobId: 'job-raced', existing: true });
  assert.deepEqual(h.enqueued, ['job-raced'], 'whoever answers existing still enqueues, like the build route');
});

test('an existing job that already reached the provider is never enqueued again', async () => {
  for (const afterCreate of [
    { id: 'job-raced', kind: 'quest_coach', status: 'running', provider_request_started_at: new Date().toISOString() },
    { id: 'job-raced', kind: 'quest_coach', status: 'queued', provider_request_started_at: new Date().toISOString() },
    null,
  ]) {
    const h = harness({ created: { id: 'job-raced', existing: true }, afterCreate });
    const turn = await h.routes.startQuestCoachTurn(h.project, h.visitor, h.request, 'A card for my sister');
    assert.deepEqual(turn, { jobId: 'job-raced', existing: true });
    assert.deepEqual(h.enqueued, [], 'a repeat worker call would end the live turn as uncertain');
  }
});

test('the Netlify enqueue never throws and reports refusal as false', () => {
  const src = read('lib/netlify-shared.mjs');
  assert.match(src, /enqueue: async \(jobId\) => \{\s+try \{/);
  assert.match(src, /enqueue refused', response\.status\); return false;/);
  assert.match(src, /enqueue failed', error\?\.name \|\| 'Error'\);\s+return false;/);
});

test('the thread poll has a deadline, restores the words, and never shows the raw kind', () => {
  const src = read('public/app.mjs');
  assert.match(src, /pollUntilDone\(\{ deadlineMs: 5 \* 60_000 \}\)/, 'thread comment waits with a deadline');
  assert.match(src, /status\.status === 'timeout' && !input\.value/, 'timeout puts the message back in the box');
  assert.match(src, /function pollUntilDone\(\{ onTick = \(\) => \{\}, slowEl = null, deadlineMs = 0 \} = \{\}\)/);
  assert.match(src, /deadlineMs && Date\.now\(\) - started > deadlineMs/);
  assert.match(src, /quest_coach: 'Coach'/, 'reader label for the coach kind');
  assert.doesNotMatch(src, /Build progress: \$\{progress\.kind/, 'raw kind no longer reaches the screen');
});
