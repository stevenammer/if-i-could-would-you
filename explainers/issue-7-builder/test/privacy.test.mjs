// The vendored privacy formats as used by the builder (server-side screen and the in-browser warning share them).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { screenText, screenValue } from '../lib/privacy.mjs';

test('ordinary gift wording passes', () => {
  for (const t of ['Happy 30th, Maya! Remember the beach in 2019?', 'Tap the box three times', 'Our song is at 3:45', 'Room 1204, the blue one']) assert.equal(screenText(t).ok, true, t);
});

test('sensitive formats are caught with positions', () => {
  const cases = [['card', 'pay with 4111-1111-1111-1111'], ['card', '5500 0000 0000 0004'], ['ssn', 'mine is 078-05-1120'], ['key', 'AKIA' + 'IOSFODNN7EXAMPLE']];
  for (const [kind, text] of cases) {
    const r = screenText(text);
    assert.equal(r.ok, false, text);
    assert.ok(r.findings.some((f) => f.kind === kind), `${text}: ${JSON.stringify(r.findings)}`);
    for (const f of r.findings) assert.ok(f.start >= 0 && f.end > f.start && f.end <= text.length);
  }
});

test('screenValue walks nested specs and returns the first kind or null', () => {
  assert.equal(screenValue({ title: 'ok', behaviors: [{ when: 'tap', then: 'show 4111 1111 1111 1111' }] }), 'card');
  assert.equal(screenValue({ title: 'ok', behaviors: [{ when: 'tap', then: 'show hi' }] }), null);
});
