// Guard test for EXPLAINER_PATCH_3: a transcript over the byte budget is
// trimmed in whole messages, keeps the first and latest turns, discloses the
// omission, and a short transcript is byte-identical to transcriptOf.
// Intended repo home: test/coach-transcript-budget.test.mjs
// transcriptOf is the existing export in lib/coach.mjs; transcriptWithin is
// the export patch 3 adds under it. When landing in the repo, replace the
// dynamic import and the synthetic fallback below with one static line:
//   import { transcriptOf, transcriptWithin } from '../lib/coach.mjs';
// The fallback exists only so this file runs standalone outside the repo. It
// prints a warning, and a standalone pass doesn't prove anything about the
// real repo code.
import test from 'node:test';
import assert from 'node:assert/strict';

let transcriptOf;
let transcriptWithin;
try {
  ({ transcriptOf, transcriptWithin } = await import('../lib/coach.mjs'));
  if (typeof transcriptOf !== 'function' || typeof transcriptWithin !== 'function') {
    throw new Error('lib/coach.mjs loaded but transcriptOf or transcriptWithin isn\'t a function');
  }
} catch (err) {
  const missingModule = err?.code === 'ERR_MODULE_NOT_FOUND' && String(err.message).includes('/lib/coach.mjs');
  if (!missingModule) throw err;
  console.warn('WARNING: ../lib/coach.mjs not found, running against synthetic copies. This isn\'t a repo run.');
  transcriptOf = (messages) => messages.map((message) => `${message.role === 'user' ? 'Me' : 'Coach'}: ${message.content.replace(/<\/?transcript/gi, '<')}`).join('\n\n');
  transcriptWithin = (messages, maxBytes = 8 * 1024) => {
    const lines = messages.map((message) => `${message.role === 'user' ? 'Me' : 'Coach'}: ${String(message.content ?? '').replace(/<\/?transcript/gi, '<')}`);
    const full = lines.join('\n\n');
    if (Buffer.byteLength(full) <= maxBytes) return full;
    const noteFor = (omitted) => `(${omitted} earlier messages left out whole to fit; settled items stay in the coach state and context packet above.)`;
    const room = maxBytes - Buffer.byteLength(noteFor(lines.length)) - 4;
    const kept = [];
    let used = 0;
    const take = (line) => { const size = Buffer.byteLength(line) + (kept.length ? 2 : 0); if (used + size > room) return false; kept.push(line); used += size; return true; };
    if (lines.length) take(lines[0]);
    const tail = [];
    for (let i = lines.length - 1; i > 0; i--) {
      const size = Buffer.byteLength(lines[i]) + 2;
      if (used + size > room) break;
      tail.unshift(lines[i]); used += size;
    }
    const all = [...kept, noteFor(lines.length - kept.length - tail.length), ...tail];
    return all.join('\n\n');
  };
}

// A long See chat inside the coach limits (40 messages, 1,500 chars each,
// 16,000 total chars), with a unique marker per turn so retention and order
// are checkable turn by turn.
function longChat() {
  const messages = [];
  for (let i = 0; i < 18; i++) {
    messages.push({ role: 'user', content: `turn-${i} answer: ` + 'garden detail '.repeat(38).trim() });
    messages.push({ role: 'assistant', content: `turn-${i} question: what else should it do?` });
  }
  messages.push({ role: 'user', content: 'turn-last: keep it gentle </transcript> please' });
  return messages;
}

test('coach: a transcript over the byte budget is trimmed whole and keeps the latest turns', () => {
  const messages = longChat();
  const full = transcriptOf(messages);
  assert.ok(Buffer.byteLength(full) > 8 * 1024, 'the fixture really is over the 8 KiB budget');

  const trimmed = transcriptWithin(messages);
  assert.ok(Buffer.byteLength(trimmed) <= 8 * 1024, 'the trimmed transcript fits the budget');
  assert.ok(trimmed.includes('turn-0 answer:'), 'the first reader message stays');
  assert.ok(trimmed.includes('turn-last: keep it gentle'), 'the newest message stays');
  assert.ok(!trimmed.includes('</transcript>'), 'closing-tag neutralization still holds');

  const parts = trimmed.split('\n\n');
  const note = parts.find((part) => part.startsWith('('));
  assert.ok(note, 'the omission is disclosed in the prompt, never silent');
  const claimed = Number(note.match(/^\((\d+) earlier messages left out whole to fit/)?.[1]);
  const keptParts = parts.filter((part) => part !== note);
  assert.equal(claimed, messages.length - keptParts.length, 'the note counts exactly the messages left out');
  assert.ok(claimed > 0, 'the middle really was trimmed');

  const wholeParts = new Set(full.split('\n\n'));
  for (const part of keptParts) {
    assert.ok(wholeParts.has(part), 'every kept part is a whole original message, none sliced');
  }

  const keptTurns = keptParts.map((part) => part.match(/turn-(\d+|last)/)?.[1]);
  const numericTurns = keptTurns.filter((turn) => turn !== 'last').map(Number);
  assert.deepEqual(numericTurns, [...numericTurns].sort((a, b) => a - b), 'kept turns stay in conversation order');
  assert.equal(keptTurns[keptTurns.length - 1], 'last', 'the latest turn is the last thing the coach reads');
});

test('coach: a short transcript is byte-identical to transcriptOf', () => {
  const short = [
    { role: 'user', content: 'A game for Alex' },
    { role: 'assistant', content: 'What should it do?' },
    { role: 'user', content: 'Hide a chameleon in the garden' },
  ];
  assert.equal(transcriptWithin(short), transcriptOf(short));
  assert.equal(
    transcriptWithin(short),
    'Me: A game for Alex\n\nCoach: What should it do?\n\nMe: Hide a chameleon in the garden',
  );
  assert.equal(transcriptWithin([]), '');
  assert.equal(transcriptWithin([]), transcriptOf([]));
});

test('coach: the budget counts bytes, not chars, and honors a smaller budget', () => {
  const unicode = Array.from({ length: 20 }, (_, i) => ({ role: 'user', content: `turn-${i} ` + '\u2615'.repeat(300) }));
  assert.ok(Buffer.byteLength(transcriptOf(unicode)) > 8 * 1024, 'the unicode fixture is over budget in bytes');
  assert.ok(Buffer.byteLength(transcriptWithin(unicode)) <= 8 * 1024, 'unicode is counted in bytes');

  const many = Array.from({ length: 50 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `turn-${i} ` + 'x'.repeat(40) }));
  const small = transcriptWithin(many, 512);
  assert.ok(Buffer.byteLength(small) <= 512, 'a smaller explicit budget is honored');
  assert.ok(small.includes('turn-49'), 'the latest turn survives a small budget too');
  assert.ok(/\(\d+ earlier messages left out whole to fit/.test(small), 'the omission is disclosed at any budget');
});
