import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fallbackDebrief, validateDebrief } from '../lib/debrief-core.mjs';

const lessons = [
  { lessonId: 'l-judgment', issue: 'issue-01', title: 'Your judgment comes first' },
  { lessonId: 'l-plan', issue: 'issue-04', title: 'A good plan is just good context' },
  { lessonId: 'l-test', issue: 'issue-03', title: 'Test it like you mean it' },
  { lessonId: 'l-permission', issue: 'issue-06', title: 'Read the permission before you approve' },
];
const lessonIds = new Set(lessons.map((l) => l.lessonId));

const readyPacket = {
  projectId: 'p-ready',
  outcome: 'ready',
  items: [
    { evidenceId: 'e-goal', kind: 'goal', text: 'Make a trivia game for Maya.' },
    { evidenceId: 'e-settled', kind: 'see_settled', text: 'For Maya, who loves space.' },
    { evidenceId: 'e-spec', kind: 'spec_version', text: 'Plan version 1.' },
    { evidenceId: 'e-approve', kind: 'approval', text: 'Approved plan version 1.' },
    { evidenceId: 'e-spend', kind: 'spend', text: 'Spent 41 cents of the budget.' },
    { evidenceId: 'e-pass', kind: 'check_pass', text: 'The score goes up on a right answer.' },
    { evidenceId: 'e-final', kind: 'final', text: 'Ready to share.' },
  ],
};

const failedPacket = {
  projectId: 'p-failed',
  outcome: 'failed',
  items: [
    { evidenceId: 'f-goal', kind: 'goal', text: 'Make a countdown for Dad.' },
    { evidenceId: 'f-open', kind: 'see_open', text: 'Still unsure about the date.' },
    { evidenceId: 'f-spec', kind: 'spec_version', text: 'Plan version 1.' },
    { evidenceId: 'f-engine', kind: 'engine_outcome', text: 'The build stopped with an error.' },
    { evidenceId: 'f-final', kind: 'final', text: 'Not finished.' },
  ],
};

const stoppedPacket = {
  projectId: 'p-stopped',
  outcome: 'stopped',
  items: [
    { evidenceId: 's-goal', kind: 'goal', text: 'Make a card for Sam.' },
    { evidenceId: 's-spec', kind: 'spec_version', text: 'Plan version 1.' },
    { evidenceId: 's-approve', kind: 'approval', text: 'Approved plan version 1.' },
    { evidenceId: 's-final', kind: 'final', text: 'Stopped by the reader.' },
  ],
};

function hasScoreKey(value) {
  if (Array.isArray(value)) return value.some(hasScoreKey);
  if (value && typeof value === 'object') {
    return Object.entries(value).some(([key, child]) => /score|grade|rating|percent/i.test(key) || hasScoreKey(child));
  }
  return false;
}

function assertCitationsReal(debrief, packet) {
  const ids = new Set(packet.items.map((i) => i.evidenceId));
  for (const item of [...debrief.strengths, ...debrief.improvements]) {
    assert.ok(item.evidenceIds.length > 0, 'every item cites something');
    for (const id of item.evidenceIds) assert.ok(ids.has(id), `cites real evidence: ${id}`);
    assert.ok(lessonIds.has(item.lessonId), `lesson is real: ${item.lessonId}`);
  }
}

test('validateDebrief keeps a clean coach debrief and echoes the packet', () => {
  const raw = {
    summary: 'You planned it, approved it, and it works.',
    strengths: [{ observation: 'You knew who it was for.', evidenceIds: ['e-settled'], lessonId: 'l-judgment' }],
    improvements: [{ observation: 'You never saw a spend line.', evidenceIds: ['e-spend'], action: 'Glance at the budget before you approve.', lessonId: 'l-judgment' }],
    nextActions: ['Send it to Maya.'],
    outcome: 'failed',
  };
  const out = validateDebrief(raw, readyPacket, lessons);
  assert.equal(out.source, 'coach');
  assert.equal(out.outcome, 'ready');
  assert.deepEqual(out.evidence, readyPacket.items);
  assert.equal(out.strengths.length, 1);
  assert.equal(out.improvements.length, 1);
  assert.equal(out.improvements[0].lessonId, 'l-judgment');
  // Builder change: the contract rejects a missing lessonId too.
  assert.equal(validateDebrief({ summary: 'x', strengths: [{ observation: 'No lesson.', evidenceIds: ['e-goal'], lessonId: null }] }, readyPacket, lessons), null);
});

test('invented evidenceIds never survive validation', () => {
  const raw = {
    summary: 'A summary.',
    strengths: [{ observation: 'Made up.', evidenceIds: ['e-nope'], lessonId: 'l-judgment' }],
    improvements: [],
    nextActions: [],
  };
  assert.equal(validateDebrief(raw, readyPacket, lessons), null);
});

test('an item with even one bad evidenceId is dropped whole', () => {
  const raw = {
    summary: 'A summary.',
    strengths: [
      { observation: 'Half real.', evidenceIds: ['e-goal', 'e-nope'], lessonId: 'l-judgment' },
      { observation: 'All real.', evidenceIds: ['e-goal'], lessonId: 'l-judgment' },
    ],
    improvements: [],
    nextActions: [],
  };
  const out = validateDebrief(raw, readyPacket, lessons);
  assert.equal(out.strengths.length, 1);
  assert.equal(out.strengths[0].observation, 'All real.');
});

test('invented lessonIds never survive validation', () => {
  const raw = {
    summary: 'A summary.',
    strengths: [
      { observation: 'Bad lesson.', evidenceIds: ['e-goal'], lessonId: 'l-invented' },
      { observation: 'Good lesson.', evidenceIds: ['e-goal'], lessonId: 'l-plan' },
    ],
    improvements: [],
    nextActions: [],
  };
  const out = validateDebrief(raw, readyPacket, lessons);
  assert.equal(out.strengths.length, 1);
  assert.equal(out.strengths[0].lessonId, 'l-plan');
});

test('score, grade, rating and percent fields are stripped wherever they hide', () => {
  const raw = {
    summary: 'A summary.',
    score: 98,
    strengths: [{
      observation: 'You planned first.',
      evidenceIds: ['e-spec'],
      lessonId: 'l-judgment',
      grade: 'A',
      meta: { percent: 90, deep: [{ rating: 5, note: 'x' }] },
    }],
    improvements: [],
    nextActions: [],
    overallRating: { score: 1 },
  };
  const out = validateDebrief(raw, readyPacket, lessons);
  assert.ok(out);
  assert.equal(hasScoreKey(out), false);
  assert.equal(out.strengths.length, 1);
});

test('validateDebrief returns null on garbage input', () => {
  for (const raw of [null, undefined, 'a string', 42, [], {}, { summary: '' }, { summary: 42 }]) {
    assert.equal(validateDebrief(raw, readyPacket, lessons), null, `null for ${JSON.stringify(raw)}`);
  }
  assert.equal(validateDebrief({ summary: 'Words but no items.' }, readyPacket, lessons), null);
  assert.equal(validateDebrief({ strengths: [{ observation: 'No summary.', evidenceIds: ['e-goal'], lessonId: 'l-judgment' }] }, readyPacket, lessons), null);
  assert.equal(validateDebrief({ summary: 'No packet.', strengths: [{ observation: 'x', evidenceIds: ['e-goal'], lessonId: 'l-judgment' }] }, null, lessons), null);
});

test('validateDebrief enforces the length and count caps', () => {
  const raw = {
    summary: 's'.repeat(1000),
    strengths: Array.from({ length: 6 }, (_, i) => ({ observation: `Strength ${i} ` + 'o'.repeat(500), evidenceIds: ['e-goal'], lessonId: 'l-judgment' })),
    improvements: Array.from({ length: 6 }, (_, i) => ({ observation: `Improvement ${i}`, evidenceIds: ['e-goal'], action: 'Do a thing.', lessonId: 'l-judgment' })),
    nextActions: ['One.', 'Two.', 'Three.', 'Four.', 'Five.'],
  };
  const out = validateDebrief(raw, readyPacket, lessons);
  assert.equal(out.summary.length, 600);
  assert.equal(out.strengths.length, 4);
  assert.ok(out.strengths.every((s) => s.observation.length <= 300));
  assert.equal(out.improvements.length, 4);
  assert.deepEqual(out.nextActions, ['One.', 'Two.', 'Three.']);
});

test('validateDebrief never passes markup through', () => {
  const raw = {
    summary: 'Done <b>well</b>.',
    strengths: [{ observation: 'Tap <script></script>this <i>one</i>.', evidenceIds: ['e-pass'], lessonId: 'l-judgment' }],
    improvements: [],
    nextActions: ['Send <a href="https://example.com">it</a>.'],
  };
  const out = validateDebrief(raw, readyPacket, lessons);
  const everything = JSON.stringify(out);
  assert.ok(!everything.includes('<') && !everything.includes('>'), 'no angle brackets anywhere');
  assert.match(out.strengths[0].observation, /Tap this one/);
});

test('fallback is deterministic for ready, failed and stopped packets', () => {
  for (const packet of [readyPacket, failedPacket, stoppedPacket]) {
    assert.deepEqual(fallbackDebrief(packet, lessons), fallbackDebrief(packet, lessons));
  }
});

test('fallback invents nothing: every citation comes from the packet', () => {
  for (const packet of [readyPacket, failedPacket, stoppedPacket]) {
    const out = fallbackDebrief(packet, lessons);
    assert.equal(out.source, 'fallback');
    assert.equal(out.outcome, packet.outcome);
    assert.deepEqual(out.evidence, packet.items);
    assertCitationsReal(out, packet);
    assert.ok(out.strengths.length <= 4 && out.improvements.length <= 4 && out.nextActions.length <= 3);
  }
});

test('fallback is honest about a failed build', () => {
  const out = fallbackDebrief(failedPacket, lessons);
  assert.match(out.summary, /didn't finish/);
  assert.ok(out.improvements.some((i) => i.evidenceIds.includes('f-engine')));
  assert.ok(out.improvements.some((i) => i.evidenceIds.includes('f-open')));
});

test('fallback says what went right on a ready build', () => {
  const out = fallbackDebrief(readyPacket, lessons);
  assert.match(out.summary, /ready to give/);
  const settled = out.strengths.find((s) => s.evidenceIds.includes('e-settled'));
  assert.ok(settled, 'the see_settled item becomes a strength');
  assert.equal(settled.observation, 'You knew who it was for and what would make it special.');
  const planned = out.strengths.find((s) => s.evidenceIds.includes('e-spec'));
  assert.equal(planned.lessonId, 'l-plan');
});

// Builder change: every point needs a real lesson (contract section 3), so with no title match the fallback uses the
// first lesson in the list, and with no lessons at all it has no points to make.
test('fallback falls back to the first lesson when no title matches', () => {
  const out = fallbackDebrief(readyPacket, [{ lessonId: 'l-zzz', issue: 'issue-02', title: 'Zebra crossings of the world' }]);
  assert.ok(out.strengths.length > 0);
  assert.ok(out.strengths.every((s) => s.lessonId === 'l-zzz'));
  assert.deepEqual(fallbackDebrief(readyPacket, []).strengths, []);
});

test('score-like words never pass validation (builder addition)', () => {
  const out = validateDebrief({ summary: 'Fine.', strengths: [{ observation: 'You scored 9/10.', evidenceIds: ['e-goal'], lessonId: 'l-plan' }, { observation: 'You named it.', evidenceIds: ['e-goal'], lessonId: 'l-plan' }],
    nextActions: ['Aim for 100%.', 'Reread it.'] }, readyPacket, lessons);
  assert.deepEqual(out.strengths.map((s) => s.observation), ['You named it.']);
  assert.deepEqual(out.nextActions, ['Reread it.']);
});

test('fallback still answers on an empty packet', () => {
  const out = fallbackDebrief({ projectId: 'p-empty', outcome: 'stopped', items: [] }, lessons);
  assert.equal(out.source, 'fallback');
  assert.equal(out.outcome, 'stopped');
  assert.deepEqual(out.strengths, []);
  assert.deepEqual(out.improvements, []);
  assert.deepEqual(out.evidence, []);
  assert.ok(out.nextActions.length > 0);
});

test('fallback: an unconfirmed fix says so without claiming a check failed', () => {
  const packet = {
    projectId: 'p-pending',
    outcome: 'ready',
    items: [
      { evidenceId: 'c-goal', kind: 'goal', text: 'Make a thank-you page for Maya.' },
      { evidenceId: 'c-spec', kind: 'spec_version', text: 'Plan version 1.' },
      { evidenceId: 'c-pending', kind: 'confirm_pending', text: 'Fixes asked since the reader last said it works: 1.' },
      { evidenceId: 'c-final', kind: 'final', text: 'Ready to share.' },
    ],
  };
  const out = fallbackDebrief(packet, lessons);
  const all = JSON.stringify(out);
  assert.doesNotMatch(all, /checks? (didn't|did not) pass/i);
  assert.match(all, /hasn't had your OK yet/);
});
