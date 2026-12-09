// Mutation tests for lib/learn (round 9): boundary cases the existing suites do not pin.
// Written against the real module at commit 3e40402, read in full before writing. Not run here.
//
// Imports, each verified as a real export of the named file:
//   test from 'node:test' (builtin), assert from 'node:assert/strict' (builtin)
//   renderIssue, quoteIsVerbatim, checkGenerated, blockIndexOfQuote, articleWithAnchors, voice,
//   parseFrontMatter: all exported by lib/learn/curriculum.mjs.
// Already covered elsewhere, so deliberately not repeated: single character edits, case changes,
// curly versus straight punctuation, dash versus hyphen in quotes, ordinary whitespace collapsing,
// quotes joining two paragraphs, mid word starts and ends with letter neighbours, the markdown
// escape and link sentence cases in a paragraph, cross issue quotes, unknown lesson drops, the
// anchor drop cascade, an empty card quote, and the buildLearn agreement case (test/learn.test.mjs
// and test/learn-build-mutation.test.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderIssue, quoteIsVerbatim, checkGenerated, blockIndexOfQuote, articleWithAnchors, voice, parseFrontMatter } from '../lib/learn/curriculum.mjs';

const srcOf = (md) => ({ blocks: renderIssue(md).blocks });

// ---------------------------------------------------------------- quoteIsVerbatim: the length floor

test('a quote under twelve characters is not verbatim, and the length is measured after flattening and trimming', () => {
  const src = srcOf('I saw a big red fox run past the gate today.');
  assert.equal(quoteIsVerbatim('big red fox', src), false, 'eleven characters, at word boundaries, still too short');
  assert.equal(quoteIsVerbatim('fox run past', src), true, 'exactly twelve characters passes');
  assert.equal(quoteIsVerbatim('a big red fox', src), true, 'control: thirteen characters passes');
  assert.equal(quoteIsVerbatim('  big red fox  ', src), false, 'padding is trimmed before the length is measured');
});

test('a non string quote is not verbatim and never throws, and an empty block list matches nothing', () => {
  const src = srcOf('The loop has an off ramp.');
  for (const q of [42, null, undefined, true, {}, ['The loop has an off ramp.']]) {
    assert.equal(quoteIsVerbatim(q, src), false, String(typeof q));
  }
  assert.equal(quoteIsVerbatim('The loop has an off ramp.', { blocks: [] }), false);
});

// ---------------------------------------------------------------- quoteIsVerbatim: which blocks a quote may live in

test('the front matter title and the first heading are not quotable: neither is in the blocks a reader quote is checked against', () => {
  const md = ['---', 'title: A Very Quotable Title Here', '---', '# The First Heading Text', '', 'Body words that carry the actual point here.'].join('\n');
  const r = renderIssue(md);
  assert.equal(r.title, 'A Very Quotable Title Here');
  assert.equal(quoteIsVerbatim('A Very Quotable Title Here', { blocks: r.blocks }), false, 'the meta title is not a block');
  assert.equal(quoteIsVerbatim('The First Heading Text', { blocks: r.blocks }), false, 'renderIssue removes the first heading from the article blocks');
  assert.equal(quoteIsVerbatim('Body words that carry the actual point here.', { blocks: r.blocks }), true, 'control: the body paragraph is quotable');
});

test('a quote from a second top level heading is verbatim: only the first heading is removed', () => {
  const md = ['# First Title Lives Here', '', 'Body text that carries on for a while.', '', '# Second Title Lives Here', '', 'More body text after the second one.'].join('\n');
  const src = srcOf(md);
  assert.equal(quoteIsVerbatim('First Title Lives Here', src), false);
  assert.equal(quoteIsVerbatim('Second Title Lives Here', src), true);
});

test('a quote may span two list items: a list is one block, and its items flatten into one text', () => {
  const src = srcOf(['## Chores', '', '- Bring the loop back', '- and check the exit twice'].join('\n'));
  assert.equal(quoteIsVerbatim('Bring the loop back', src), true, 'control: inside one item');
  assert.equal(quoteIsVerbatim('loop back and check the exit twice', src), true, 'the join between items flattens to a space, unlike a paragraph break');
});

test('a quote may span the lines of a block quote: its lines join with a space inside one block', () => {
  const src = srcOf(['> The loop keeps going', '> until someone stops it.'].join('\n'));
  assert.equal(quoteIsVerbatim('The loop keeps going until someone stops it.', src), true);
});

test('a quote from a fenced code block is verbatim, with the code spacing flattened like any other text', () => {
  const md = ['Words before the code sample here.', '', '```', 'const msg = "a  b";', 'print(*args) loudly now', '```', '', 'Words after the code sample here.'].join('\n');
  const src = srcOf(md);
  assert.equal(quoteIsVerbatim('const msg = "a b";', src), true, 'the double space in the code flattens');
  assert.equal(quoteIsVerbatim('print(*args) loudly now', src), true, 'markdown characters inside code are literal reader text');
});

test('a quote may span table cells and rows: a table is one block whose cells flatten into one text', () => {
  const md = ['| Part | What it does |', '| Loop | repeats the steps |', '| Exit | stops the loop |'].join('\n');
  const src = srcOf(md);
  assert.equal(quoteIsVerbatim('What it does Loop repeats', src), true, 'across two cells');
  assert.equal(quoteIsVerbatim('repeats the steps Exit stops', src), true, 'across two rows');
});

test('a figure alt text is quotable, and its image file name is not', () => {
  const src = srcOf('![A drawing of the loop and its off ramp](the-loop-diagram.png)');
  assert.equal(quoteIsVerbatim('drawing of the loop and its off ramp', src), true, 'the reader sees the alt as the caption');
  assert.equal(quoteIsVerbatim('the-loop-diagram.png', src), false, 'the file name is not reader text');
});

test('an inline image contributes its alt text to its paragraph, and its file path is not quotable', () => {
  const src = srcOf('Look at ![a wide wooden desk](images/wide-desk-photo.png) before you sit down today.');
  assert.equal(quoteIsVerbatim('a wide wooden desk before you sit down', src), true);
  assert.equal(quoteIsVerbatim('wide-desk-photo.png', src), false);
});

test('a quote in a heading matches only after the heading link is read as its text', () => {
  const src = srcOf('## Read [the guide](https://x.test) before you start today');
  assert.equal(quoteIsVerbatim('Read the guide before you start today', src), true);
  assert.equal(quoteIsVerbatim('Read [the guide](https://x.test) before you start today', src), false, 'the syntax form matches nothing in the heading text');
});

test('a quote in a heading matches only after a markdown escape in the heading is undone', () => {
  const src = srcOf('## The \\*gasp\\* moment, in full detail');
  assert.equal(quoteIsVerbatim('The *gasp* moment, in full detail', src), true);
  assert.equal(quoteIsVerbatim('The \\*gasp\\* moment, in full detail', src), false);
});

test('a quote joining a heading and the paragraph after it is not verbatim: they are separate blocks', () => {
  const src = srcOf(['## The Heading Says This', '', 'The paragraph follows it here.'].join('\n'));
  assert.equal(quoteIsVerbatim('The Heading Says This The paragraph follows it here.', src), false);
});

// ---------------------------------------------------------------- quoteIsVerbatim: tabs and the other word characters

test('a tab in the quote or in the source flattens like any other whitespace', () => {
  const spaced = srcOf('The loop has an off ramp.');
  assert.equal(quoteIsVerbatim('The loop\thas an off ramp.', spaced), true, 'tab in the quote');
  const tabbed = srcOf('The loop\thas a tab inside it.');
  assert.equal(quoteIsVerbatim('The loop has a tab inside it.', tabbed), true, 'tab in the source');
});

test('a digit or an underscore next to the match is a word character: the quote is mid word there too', () => {
  const digit = srcOf('He named the file loop2 and moved on today.');
  assert.equal(quoteIsVerbatim('He named the file loop', digit), false, 'the next character is a digit');
  assert.equal(quoteIsVerbatim('He named the file loop2', digit), true, 'control: ending after the digit passes');
  const under = srcOf('He named the file loop_name and moved on.');
  assert.equal(quoteIsVerbatim('He named the file loop', under), false, 'the next character is an underscore');
  const before = srcOf('The counter hit 3loops before it stopped working.');
  assert.equal(quoteIsVerbatim('loops before it stopped', before), false, 'the character before is a digit');
});

test('an apostrophe next to the match is a word character: a possessive does not end a quote', () => {
  const src = srcOf("The readers' handbook covers loops in depth.");
  assert.equal(quoteIsVerbatim('The readers', src), false, 'the next character is the possessive apostrophe');
  assert.equal(quoteIsVerbatim("readers' handbook covers loops", src), true, 'control: the quote carrying its own apostrophe passes');
});

test('a match rejected at one occurrence is still found at a later clean occurrence', () => {
  const src = srcOf('The loop has an off rampx and more words follow. The loop has an off ramp.');
  assert.equal(quoteIsVerbatim('The loop has an off ramp', src), true, 'the first occurrence runs into a letter, the second ends at a period');
});

// ---------------------------------------------------------------- checkGenerated: lessons

const GEN_MD = ['# Gen', '', "The loop has an off ramp. It's a circle.", '', 'He paused — then kept going.'].join('\n');
const GEN = { blocks: renderIssue(GEN_MD).blocks };
const LESSON = { slug: 'loops', title: 'Loops', summary: 'A loop repeats.', anchorQuote: 'The loop has an off ramp.' };
const gen = (over = {}) => ({ lessons: [LESSON], cards: [], quiz: [], ...over });
const card = (over = {}) => ({ lesson: 'loops', front: 'What is it?', back: 'A circle.', quote: 'The loop has an off ramp.', ...over });
const quizItem = (over = {}) => ({ lesson: 'loops', question: 'What is it?', options: ['A loop', 'A line', 'A dot'], correctIndex: 0, explanation: 'Because the issue says so.', quote: 'The loop has an off ramp.', ...over });

test('a lesson slug with capitals, doubled or edge hyphens, or an underscore drops as a bad slug, and the drop carries the slug itself', () => {
  for (const slug of ['Loops', 'bad--slug', '-leading', 'trailing-', 'under_score', '']) {
    const out = checkGenerated('issue-01', gen({ lessons: [{ ...LESSON, slug }] }), GEN);
    assert.equal(out.lessons.length, 0, slug || '(empty)');
    assert.deepEqual(out.dropped.map((d) => [d.id, d.why]), [[slug, 'bad slug']], slug || '(empty)');
  }
});

test('a lesson slug of exactly 48 characters is kept and 49 drops as a bad slug', () => {
  const kept = checkGenerated('issue-01', gen({ lessons: [{ ...LESSON, slug: 'a'.repeat(48) }] }), GEN);
  assert.equal(kept.lessons.length, 1);
  assert.equal(kept.lessons[0].lessonId, `issue-01-${'a'.repeat(48)}`);
  const dropped = checkGenerated('issue-01', gen({ lessons: [{ ...LESSON, slug: 'a'.repeat(49) }] }), GEN);
  assert.equal(dropped.lessons.length, 0);
  assert.deepEqual(dropped.dropped.map((d) => d.why), ['bad slug']);
});

test('a duplicate lesson drops as a duplicate, and cards still resolve to the first copy', () => {
  const out = checkGenerated('issue-01', gen({ lessons: [LESSON, LESSON, LESSON], cards: [card()] }), GEN);
  assert.equal(out.lessons.length, 1);
  assert.equal(out.cards.length, 1, 'the slug still names the kept lesson');
  assert.deepEqual(out.dropped.map((d) => [d.id, d.why]), [['issue-01-loops', 'duplicate'], ['issue-01-loops', 'duplicate']]);
});

test('a duplicate is only counted against kept lessons: a valid lesson may reuse the slug of a dropped one', () => {
  const bad = { ...LESSON, anchorQuote: 'A sentence the issue never wrote.' };
  const out = checkGenerated('issue-01', gen({ lessons: [bad, LESSON], cards: [card()] }), GEN);
  assert.equal(out.lessons.length, 1);
  assert.equal(out.cards.length, 1);
  assert.deepEqual(out.dropped.map((d) => d.why), ['anchor quote not verbatim'], 'no duplicate drop: the first copy never landed');
});

test('lesson title and summary limits: exact limits pass, one over drops, whitespace only drops, and the length is the raw length', () => {
  const at = checkGenerated('issue-01', gen({ lessons: [{ ...LESSON, title: 'y'.repeat(80), summary: 'z'.repeat(400) }] }), GEN);
  assert.equal(at.lessons.length, 1, 'title 80 and summary 400 are kept');
  for (const l of [
    { ...LESSON, title: 'y'.repeat(81) },
    { ...LESSON, summary: 'z'.repeat(401) },
    { ...LESSON, title: '   ' },
    { ...LESSON, title: 42 },
    { ...LESSON, title: `${'y'.repeat(79)}  ` },
  ]) {
    const out = checkGenerated('issue-01', gen({ lessons: [l] }), GEN);
    assert.equal(out.lessons.length, 0);
    assert.deepEqual(out.dropped.map((d) => [d.id, d.why]), [['issue-01-loops', 'missing title or summary']]);
  }
});

test('a dash in a lesson summary or title drops it, and the dash is reported before a bad anchor', () => {
  const inSummary = checkGenerated('issue-01', gen({ lessons: [{ ...LESSON, summary: 'A loop repeats — and repeats.' }] }), GEN);
  assert.deepEqual(inSummary.dropped.map((d) => d.why), ['dash in our own words']);
  const inTitle = checkGenerated('issue-01', gen({ lessons: [{ ...LESSON, title: 'Loops – Revisited' }] }), GEN);
  assert.deepEqual(inTitle.dropped.map((d) => d.why), ['dash in our own words'], 'an en dash counts too');
  const both = checkGenerated('issue-01', gen({ lessons: [{ ...LESSON, summary: 'Repeats — a lot.', anchorQuote: 'A sentence the issue never wrote.' }] }), GEN);
  assert.deepEqual(both.dropped.map((d) => d.why), ['dash in our own words'], 'dash is checked before the anchor quote');
});

test('a kept lesson needs no cards: empty generated input of any shape yields empty output and no drops', () => {
  const alone = checkGenerated('issue-01', gen(), GEN);
  assert.equal(alone.lessons.length, 1);
  assert.deepEqual([alone.cards.length, alone.quiz.length, alone.dropped.length], [0, 0, 0]);
  for (const g of [{}, null, undefined, { lessons: 'nope', cards: 7, quiz: false }]) {
    const out = checkGenerated('issue-01', g, GEN);
    assert.deepEqual([out.lessons.length, out.cards.length, out.quiz.length, out.dropped.length], [0, 0, 0, 0]);
  }
});

test('a null entry in any of the three lists drops cleanly instead of throwing', () => {
  const out = checkGenerated('issue-01', { lessons: [null], cards: [null], quiz: [null] }, GEN);
  assert.deepEqual(out.dropped.map((d) => [d.kind, d.id, d.why]), [
    ['lesson', '', 'bad slug'],
    ['card', 'issue-01-c01', 'unknown lesson'],
    ['quiz', 'issue-01-q01', 'unknown lesson'],
  ]);
});

// ---------------------------------------------------------------- checkGenerated: cards

test('card front and back limits: exact limits pass, one over or whitespace only drops as missing front or back', () => {
  const at = checkGenerated('issue-01', gen({ cards: [card({ front: 'f'.repeat(240), back: 'b'.repeat(400) })] }), GEN);
  assert.equal(at.cards.length, 1);
  for (const c of [card({ front: 'f'.repeat(241) }), card({ back: 'b'.repeat(401) }), card({ front: '   ' }), card({ front: undefined })]) {
    const out = checkGenerated('issue-01', gen({ cards: [c] }), GEN);
    assert.equal(out.cards.length, 0);
    assert.deepEqual(out.dropped.map((d) => d.why), ['missing front or back']);
  }
});

test('card and quiz ids keep their original positions: a dropped first item does not renumber the rest', () => {
  const out = checkGenerated('issue-01', gen({
    cards: [card({ quote: 'A sentence the issue never wrote.' }), card()],
    quiz: [quizItem({ quote: 'A sentence the issue never wrote.' }), quizItem()],
  }), GEN);
  assert.deepEqual(out.cards.map((c) => c.id), ['issue-01-c02']);
  assert.deepEqual(out.quiz.map((q) => q.id), ['issue-01-q02']);
  assert.deepEqual(out.dropped.map((d) => d.id), ['issue-01-c01', 'issue-01-q01']);
});

test('card checks run in order: unknown lesson beats missing front, which beats a dash, which beats a bad quote', () => {
  const cases = [
    [{ lesson: 'ghost', front: '', back: '', quote: 'A sentence the issue never wrote.' }, 'unknown lesson'],
    [card({ front: '', back: 'Dash — here' }), 'missing front or back'],
    [card({ front: 'Dash — here', quote: 'A sentence the issue never wrote.' }), 'dash in our own words'],
  ];
  for (const [c, why] of cases) {
    const out = checkGenerated('issue-01', gen({ cards: [c] }), GEN);
    assert.deepEqual(out.dropped.map((d) => d.why), [why]);
  }
});

test('a dash inside a quote is the issue words, not ours: a card and a lesson quoting the dash sentence are kept', () => {
  const out = checkGenerated('issue-01', gen({
    lessons: [{ ...LESSON, anchorQuote: 'He paused — then kept going.' }],
    cards: [card({ quote: 'He paused — then kept going.' })],
  }), GEN);
  assert.equal(out.lessons.length, 1);
  assert.equal(out.cards.length, 1);
  assert.deepEqual(out.dropped, []);
});

// ---------------------------------------------------------------- checkGenerated: quiz

test('a quiz needs three or four options: two, five, a non array, a blank option, or a 161 character option drops as a bad question or options', () => {
  const four = checkGenerated('issue-01', gen({ quiz: [quizItem({ options: ['A loop', 'A line', 'A dot', 'A box'] })] }), GEN);
  assert.equal(four.quiz.length, 1, 'control: four options are kept');
  for (const options of [['A loop', 'A line'], ['a', 'b', 'c', 'd', 'e'], 'not-an-array', ['A loop', '  ', 'A dot'], ['A loop', 'x'.repeat(161), 'A dot']]) {
    const out = checkGenerated('issue-01', gen({ quiz: [quizItem({ options })] }), GEN);
    assert.equal(out.quiz.length, 0);
    assert.deepEqual(out.dropped.map((d) => d.why), ['bad question or options']);
  }
  const at160 = checkGenerated('issue-01', gen({ quiz: [quizItem({ options: ['A loop', 'x'.repeat(160), 'A dot'] })] }), GEN);
  assert.equal(at160.quiz.length, 1, 'an option of exactly 160 characters is kept');
});

test('quiz options that differ only by case or surrounding space are duplicates', () => {
  for (const options of [['Yes', ' yes ', 'No'], ['Yes', 'YES', 'No']]) {
    const out = checkGenerated('issue-01', gen({ quiz: [quizItem({ options })] }), GEN);
    assert.equal(out.quiz.length, 0);
    assert.deepEqual(out.dropped.map((d) => d.why), ['duplicate options']);
  }
});

test('a correctIndex must be an integer inside the options: minus one, the length, a fraction, a string, and a boolean all drop', () => {
  for (const correctIndex of [-1, 3, 1.5, '1', true]) {
    const out = checkGenerated('issue-01', gen({ quiz: [quizItem({ correctIndex })] }), GEN);
    assert.equal(out.quiz.length, 0, String(correctIndex));
    assert.deepEqual(out.dropped.map((d) => d.why), ['bad correctIndex']);
  }
  const last = checkGenerated('issue-01', gen({ quiz: [quizItem({ correctIndex: 2 })] }), GEN);
  assert.equal(last.quiz.length, 1, 'control: the last index is kept');
});

test('a quiz explanation of exactly 400 characters is kept, and a missing or 401 character one drops as a missing explanation', () => {
  const at = checkGenerated('issue-01', gen({ quiz: [quizItem({ explanation: 'e'.repeat(400) })] }), GEN);
  assert.equal(at.quiz.length, 1);
  for (const explanation of [undefined, 'e'.repeat(401)]) {
    const out = checkGenerated('issue-01', gen({ quiz: [quizItem({ explanation })] }), GEN);
    assert.equal(out.quiz.length, 0);
    assert.deepEqual(out.dropped.map((d) => d.why), ['missing explanation']);
  }
});

test('quiz checks run in order: options, duplicates, correctIndex, explanation, dash, quote', () => {
  const items = [
    quizItem({ options: ['a', 'b'], correctIndex: 9 }),
    quizItem({ options: ['Yes', 'yes', 'No'], correctIndex: 9 }),
    quizItem({ correctIndex: 9, explanation: undefined }),
    quizItem({ question: 'Which one — really?', explanation: undefined }),
    quizItem({ question: 'Which one — really?', quote: 'A sentence the issue never wrote.' }),
  ];
  const out = checkGenerated('issue-01', gen({ quiz: items }), GEN);
  assert.equal(out.quiz.length, 0);
  assert.deepEqual(out.dropped.map((d) => d.why), [
    'bad question or options', 'duplicate options', 'bad correctIndex', 'missing explanation', 'dash in our own words',
  ]);
});

test('a dash in a quiz option or explanation drops as a dash in our own words', () => {
  const inOption = checkGenerated('issue-01', gen({ quiz: [quizItem({ options: ['A loop — maybe', 'A line', 'A dot'] })] }), GEN);
  assert.deepEqual(inOption.dropped.map((d) => d.why), ['dash in our own words']);
  const inExplanation = checkGenerated('issue-01', gen({ quiz: [quizItem({ explanation: 'Because — the issue says so.' })] }), GEN);
  assert.deepEqual(inExplanation.dropped.map((d) => d.why), ['dash in our own words']);
});

test('drops are reported lessons first, then cards, then quiz, each in its own order', () => {
  const out = checkGenerated('issue-01', gen({
    lessons: [{ ...LESSON, slug: 'bad', anchorQuote: 'A sentence the issue never wrote.' }, LESSON],
    cards: [card({ quote: 'A sentence the issue never wrote.' })],
    quiz: [quizItem({ quote: 'A sentence the issue never wrote.' })],
  }), GEN);
  assert.deepEqual(out.dropped.map((d) => d.kind), ['lesson', 'card', 'quiz']);
  assert.deepEqual(out.dropped.map((d) => d.why), ['anchor quote not verbatim', 'quote not verbatim', 'quote not verbatim']);
});

test('kept items are put in the house voice, and quotes are preserved exactly as given', () => {
  const out = checkGenerated('issue-01', gen({
    lessons: [{ ...LESSON, title: 'Do not skip the warm up', summary: 'The author keeps it simple and short.', anchorQuote: 'The loop has  an off ramp.' }],
    cards: [card({ front: 'What does the author call it?', back: 'It is a loop', quote: 'The loop has  an off ramp.' })],
    quiz: [quizItem({ question: 'Do not guess at this one', explanation: 'It is not a trick question.' })],
  }), GEN);
  assert.equal(out.lessons[0].title, "Don't skip the warm up");
  assert.equal(out.lessons[0].summary, 'Steven keeps it simple and short.');
  assert.equal(out.lessons[0].anchorQuote, 'The loop has  an off ramp.', 'the anchor quote is stored as given, not flattened');
  assert.equal(out.cards[0].front, 'What does Steven call it?');
  assert.equal(out.cards[0].back, "It's a loop");
  assert.equal(out.cards[0].source.quote, 'The loop has  an off ramp.', 'the card quote is stored as given');
  assert.equal(out.quiz[0].question, "Don't guess at this one");
  assert.equal(out.quiz[0].explanation, "It isn't a trick question.", 'is not contracts to isn\'t; the it is rule is the one held back before not, so it never reads it\'s not');
});

// ---------------------------------------------------------------- renderIssue edges

test('only the first top heading leaves the blocks: the second stays, rendered one level down', () => {
  const r = renderIssue(['# First Title Lives Here', '', 'Body text that carries on for a while.', '', '# Second Title Lives Here'].join('\n'));
  assert.equal(r.title, 'First Title Lives Here');
  assert.deepEqual(r.blocks.map((b) => b.kind), ['p', 'heading']);
  assert.equal(r.blocks[1].html, '<h2>Second Title Lives Here</h2>');
});

test('heading levels shift down one for the page and stop at six', () => {
  const r = renderIssue(['## Section Heading Text', '', '###### Deepest Heading Text Here'].join('\n'));
  assert.equal(r.blocks[0].html, '<h3>Section Heading Text</h3>');
  assert.equal(r.blocks[1].html, '<h6>Deepest Heading Text Here</h6>');
});

test('an issue with no front matter and no heading has an empty title, and empty markdown has no blocks', () => {
  const r = renderIssue('Just a paragraph with enough words in it.');
  assert.equal(r.title, '');
  assert.deepEqual(r.blocks.map((b) => b.kind), ['p']);
  const empty = renderIssue('');
  assert.equal(empty.title, '');
  assert.deepEqual(empty.blocks, []);
});

test('a hash with no space after it starts a paragraph, not a heading', () => {
  const r = renderIssue('#NoSpace is not a heading at all');
  assert.equal(r.blocks[0].kind, 'p');
  assert.ok(r.blocks[0].html.startsWith('<p>'));
});

test('a list ends a paragraph even without a blank line, and numbered lines make an ordered list', () => {
  const r = renderIssue(['Intro words that start the thing', '- first item text here', '- second item text here'].join('\n'));
  assert.deepEqual(r.blocks.map((b) => b.kind), ['p', 'ul']);
  const o = renderIssue(['Steps:', '', '1. first step text here', '2. second step text here'].join('\n'));
  assert.deepEqual(o.blocks.map((b) => b.kind), ['p', 'ol']);
});

test('an unterminated code fence makes the rest of the issue one code block', () => {
  const r = renderIssue(['```', 'const first = "one";', 'const second = "two";'].join('\n'));
  assert.equal(r.blocks.length, 1);
  assert.equal(r.blocks[0].kind, 'code');
  assert.ok(r.blocks[0].text.includes('const second = "two";'));
});

test('an issue written with CRLF line endings renders with its front matter title and quotable body', () => {
  const md = ['---', 'title: CRLF Title Here', '---', '# Head', '', 'The loop has an off ramp.'].join('\r\n');
  const r = renderIssue(md);
  assert.equal(r.title, 'CRLF Title Here');
  assert.equal(quoteIsVerbatim('The loop has an off ramp.', { blocks: r.blocks }), true);
});

// ---------------------------------------------------------------- parseFrontMatter edges

test('front matter values keep everything after the first colon, and a line with no colon is ignored', () => {
  const { meta, body } = parseFrontMatter('---\ntitle: T\nsource: https://x.test/a:b\njust words\n---\nbody');
  assert.equal(meta.source, 'https://x.test/a:b');
  assert.deepEqual(Object.keys(meta).sort(), ['source', 'title']);
  assert.equal(body, 'body');
});

test('front matter that does not start the file is not front matter', () => {
  const { meta, body } = parseFrontMatter('\n---\ntitle: T\n---\nbody');
  assert.deepEqual(meta, {});
  assert.ok(body.includes('title: T'));
});

// ---------------------------------------------------------------- blockIndexOfQuote and articleWithAnchors

test('blockIndexOfQuote returns the first block holding the quote, and minus one when none does', () => {
  const { blocks } = renderIssue(['The loop has an off ramp.', '', 'The loop has an off ramp.'].join('\n'));
  assert.equal(blockIndexOfQuote('The loop has an off ramp.', blocks), 0);
  const second = renderIssue(['A different opening entirely here.', '', 'The loop has an off ramp.'].join('\n')).blocks;
  assert.equal(blockIndexOfQuote('The loop has an off ramp.', second), 1);
  assert.equal(blockIndexOfQuote('Words that appear nowhere at all.', blocks), -1);
});

test('two lessons anchored in one block stack in order before it, and a lesson whose anchor is missing is skipped quietly', () => {
  const { blocks } = renderIssue(['Para one has the anchor words here.', '', 'Para two is a different block entirely.'].join('\n'));
  const lessons = [
    { lessonId: 'issue-01-one', title: 'One', anchorQuote: 'anchor words here' },
    { lessonId: 'issue-01-two', title: 'Two', anchorQuote: 'the anchor words' },
    { lessonId: 'issue-01-three', title: 'Three', anchorQuote: 'words that are not anywhere' },
  ];
  const html = articleWithAnchors(blocks, lessons, { studyHref: (l) => `/study/${l.lessonId}` });
  const one = html.indexOf('id="issue-01-one"');
  const two = html.indexOf('id="issue-01-two"');
  assert.ok(one !== -1 && two !== -1 && one < two, 'both marks, in lesson order');
  assert.ok(two < html.indexOf('<p>Para one'), 'the marks sit before the block they anchor');
  assert.ok(!html.includes('issue-01-three'), 'no mark for the missing anchor, and no throw');
  assert.ok(html.includes('href="/study/issue-01-one"'), 'the study href comes from the caller');
});

// ---------------------------------------------------------------- voice

test('voice contracts our own words, holds it is back before not and a lot, and names Steven', () => {
  assert.equal(voice('Do not wait.'), "Don't wait.");
  assert.equal(voice('You are right and you will see.'), "You're right and you'll see.");
  assert.equal(voice('It is not late.'), "It isn't late.", 'is not contracts; it is is held back before not, so the contraction lands on the not');
  assert.equal(voice('It is a lot to carry.'), 'It is a lot to carry.', 'it is is held back before a lot, and nothing else in the sentence can contract');
  assert.equal(voice('It is not a lot to carry.'), "It isn't a lot to carry.", 'with both present, is not still contracts and it is stays whole');
  assert.equal(voice('That is a lot to carry.'), "That's a lot to carry.", 'the a lot hold back belongs to the it is rule only, not to that is');
  assert.equal(voice('It is fine.'), "It's fine.");
  assert.equal(voice('You cannot skip it.'), "You can't skip it.");
  assert.equal(voice('The author wrote it.'), 'Steven wrote it.');
  assert.equal(voice('The author’s own copy.'), "Steven's own copy.");
});
