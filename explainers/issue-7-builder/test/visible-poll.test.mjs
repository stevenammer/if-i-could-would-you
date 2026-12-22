// CX-3: a hidden tab must not poll, and an idle worker must wait long enough for the hosted database to sleep.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { visiblePoll } from '../public/poll.mjs';
import { createWorker, DEFAULT_IDLE_POLL_MS } from '../bin/engine-worker.mjs';

// Fake timers: run() fires the next pending timer, like time passing.
function fakeClock() {
  const timers = [];
  return {
    timers,
    setTimer: (fn, ms) => { const t = { fn, ms }; timers.push(t); return t; },
    clearTimer: (t) => { const i = timers.indexOf(t); if (i >= 0) timers.splice(i, 1); },
    async run() { const t = timers.shift(); if (t) await t.fn(); return Boolean(t); },
  };
}

test('no polling while the tab is hidden: a hidden start makes no request and sets no timer', async () => {
  const clock = fakeClock();
  let calls = 0;
  const poll = visiblePoll({ isHidden: () => true, firstDelay: 5000, step: async () => { calls += 1; return 5000; }, ...clock });
  assert.equal(poll.active, false);
  assert.equal(clock.timers.length, 0);
  assert.equal(calls, 0);
});

test('hiding the tab stops the poll before the next request, and nothing is scheduled after', async () => {
  const clock = fakeClock();
  let hidden = false, calls = 0, ended = 0;
  const poll = visiblePoll({ isHidden: () => hidden, firstDelay: 5000, onEnd: () => { ended += 1; }, step: async () => { calls += 1; return 5000; }, ...clock });
  await clock.run(); await clock.run();
  assert.equal(calls, 2, 'polls while visible');
  hidden = true;
  for (let i = 0; i < 10; i += 1) await clock.run();
  assert.equal(calls, 2, 'not one request while hidden');
  assert.equal(clock.timers.length, 0);
  assert.equal(poll.active, false);
  assert.equal(ended, 1, 'the page is told the watch ended, so it can start a fresh one on return');
});

test('the poll ends when step says done, and stop() clears the pending timer', async () => {
  const clock = fakeClock();
  let calls = 0;
  visiblePoll({ isHidden: () => false, firstDelay: 1, step: async () => { calls += 1; return calls < 3 ? 1 : null; }, ...clock });
  while (await clock.run());
  assert.equal(calls, 3);
  const c2 = fakeClock();
  const p = visiblePoll({ isHidden: () => false, firstDelay: 1, step: async () => 1, ...c2 });
  p.stop();
  assert.equal(c2.timers.length, 0);
  assert.equal(p.active, false);
});

test('the build-progress watch in the page uses the visibility-aware poll', () => {
  const app = readFileSync(new URL('../public/app.mjs', import.meta.url), 'utf8');
  const body = app.slice(app.indexOf('function watchProgress()'), app.indexOf('let assessWatch'));
  assert.match(body, /visiblePoll\(/);
  assert.match(body, /isHidden: \(\) => document\.visibilityState === 'hidden'/);
  assert.doesNotMatch(body, /progressWatch = setTimeout/, 'no raw timer loop left that ignores visibility');
});

test('an idle worker waits long enough for the database to sleep, and WORKER_POLL_MS still overrides it', () => {
  assert.ok(DEFAULT_IDLE_POLL_MS >= 5 * 60_000, 'longer than a typical 5 minute scale-to-zero window');
  const sql = async () => [];
  assert.equal(createWorker({ env: {}, sql, providers: {} }).pollMs, DEFAULT_IDLE_POLL_MS);
  assert.equal(createWorker({ env: { WORKER_POLL_MS: '30' }, sql, providers: {} }).pollMs, 30);
});
