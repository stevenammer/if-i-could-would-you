// Reader run, Dec 16: wording and mapping fixes found by using the explainer as a reader would.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { seedSpec } from '../lib/spec.mjs';
import { debriefView, DEBRIEF_LABELS } from '../lib/debrief.mjs';
import { advanceLabel } from '../public/thread.mjs';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');

test('a details note is not filed under how it should look, and the first behavior reads as a sentence', () => {
  const { spec } = seedSpec({ confirmed: [{ key: 'gift', value: 'A small birthday card page' }, { key: 'who', value: 'Sam' },
    { key: 'occurrence', value: "Sam's birthday" }, { key: 'details', value: 'Mention our first hike' }] });
  assert.ok(!String(spec.look || '').includes('Mention our first hike'));
  assert.equal(spec.behaviors[0].when, "it's Sam's birthday");
  assert.match(spec.behaviors[0].then, /^a small birthday card page/);
});

test('the Spec stage button names the stage it moves to', () => {
  assert.equal(advanceLabel('spec'), 'On to Spend it!');
});

test('a fallback debrief after a paid attempt does not claim the coach was unavailable', () => {
  const row = { source: 'fallback', body: { cost: { payer: 'site', costMicros: 4000 } }, packet: { items: [] }, created_at: Date.now() };
  assert.equal(debriefView(row).label, DEBRIEF_LABELS.fallbackAfterCall);
  assert.equal(debriefView({ ...row, body: { cost: null } }).label, DEBRIEF_LABELS.fallback);
});

test('reader-facing wording: time estimate, gift warning, study counters', () => {
  assert.match(read('../public/index.html'), /about 20 to 30 minutes/);
  assert.doesNotMatch(read('../lib/gift-app.mjs'), /badly made page/);
  const study = read('../public/learn/study.mjs');
  assert.match(study, /Issue quizzes passed/);
  assert.match(study, /this round/);
});
