// Reader run, Dec 16: the reader told the coach "Mention our first hike at Wekiwa Springs" and the
// gift printed "an official note to mention our first hike". The seed had copied that direction
// into words_to_include, which every builder shows on screen word for word.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { seedSpec } from '../lib/spec.mjs';
import { BUILDER_SYSTEM, COACH_SYSTEM } from '../lib/prompts.mjs';

const NOTE = 'Mention our first hike at Wekiwa Springs';

test('a details answer is never seeded as exact on-screen words', () => {
  const seeded = seedSpec({ confirmed: [{ key: 'gift', value: 'A birthday card page' }, { key: 'who', value: 'Sam' },
    { key: 'occurrence', value: "Sam's birthday" }, { key: 'details', value: NOTE }] });
  assert.deepEqual(seeded.spec.words_to_include, []);
  assert.ok(!seeded.meta.fields.includes('words_to_include'));
  const text = JSON.stringify([seeded.spec.look, seeded.spec.behaviors]);
  assert.ok(text.includes(NOTE), 'the note still reaches the builder as something to act on');
});

test('words the reader already set stay exactly as they are', () => {
  const seeded = seedSpec({ existing: { words_to_include: ['Happy birthday, Sam!'] },
    confirmed: [{ key: 'gift', value: 'A card' }, { key: 'details', value: NOTE }] });
  assert.deepEqual(seeded.spec.words_to_include, ['Happy birthday, Sam!']);
});

test('every builder is told notes are directions, never page text', () => {
  for (const [name, text] of [['fast', BUILDER_SYSTEM],
    ['opencode', readFileSync(new URL('../lib/engine/opencode/oc-driver.mjs', import.meta.url), 'utf8')],
    ['openhands', readFileSync(new URL('../lib/engine/oh-driver.py', import.meta.url), 'utf8')]]) {
    assert.match(text, /notes are directions for you, not text for the page/, name);
    assert.match(text, /Never copy an instruction onto the page/, name);
  }
  assert.match(COACH_SYSTEM, /words_to_include holds only exact words/);
});
