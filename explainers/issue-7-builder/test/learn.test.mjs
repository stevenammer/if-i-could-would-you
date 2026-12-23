// CONTRACT L1 section 1: Read and Study. The curriculum, its quotes, the art, the pages and the ported FSRS mechanics.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { renderIssue, quoteIsVerbatim, checkGenerated, inlineHtml, parseFrontMatter } from '../lib/learn/curriculum.mjs';
import { buildLearn } from '../scripts/learn-build.mjs';
import { LESSONS, LESSON_IDS } from '../lib/learn/lessons.mjs';
import { createCard, scheduleCard, getDueCards, loadDeck, saveDeck } from '../public/learn/fsrs.mjs';
import { pickQuizQuestions, owedForIssue, issueQuizCleared, localDayKey, friendlyStudyError, StudyUserError } from '../public/learn/study-utils.mjs';
import { readBackUrl, studyUrl, recentStudiedLessons, issueOfLesson } from '../public/learn/learning-loop.mjs';
import { startServer } from './helpers.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const curriculum = JSON.parse(read('public/learn/curriculum.json'));
const source = JSON.parse(read('learn/SOURCE.json'));
const decode = (s) => s.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

test('curriculum: issues 1 to 7, each with the contract fields, built from a recorded commit', () => {
  assert.equal(curriculum.source.repo, 'stevenammer/if-i-could-would-you');
  assert.match(curriculum.source.commit, /^[0-9a-f]{40}$/);
  assert.equal(curriculum.source.commit, source.commit);
  assert.deepEqual(curriculum.issues.map((i) => i.id), ['issue-01', 'issue-02', 'issue-03', 'issue-04', 'issue-05', 'issue-06', 'issue-07']);
  for (const i of curriculum.issues) {
    for (const k of ['id', 'title', 'date', 'articleHtml', 'cover', 'comic', 'explainers', 'lessons', 'cards', 'quiz']) assert.ok(k in i, `${i.id} ${k}`);
    assert.match(i.date, /^2026-\d\d-\d\d$/);
    assert.ok(i.lessons.length >= 3, `${i.id} lessons`);
    assert.ok(i.cards.length >= 6, `${i.id} cards`);
    assert.ok(i.quiz.length >= 5, `${i.id} quiz`);
    for (const l of i.lessons) assert.ok(i.articleHtml.includes(`id="${l.lessonId}"`), `${l.lessonId} anchored in the article`);
  }
});

test('every card and quiz quote is verbatim in its issue (the issue as the reader sees it, and the words on the page)', () => {
  let n = 0;
  const flat = (t) => t.replace(/\s+/g, ' ');
  for (const i of curriculum.issues) {
    const markdown = read(`learn/issues/${i.id}.md`);
    const blocks = renderIssue(markdown).blocks;
    const pageText = flat(decode(i.articleHtml));
    for (const item of [...i.cards, ...i.quiz]) {
      assert.equal(item.source.issue, i.id);
      assert.ok(quoteIsVerbatim(item.source.quote, { markdown, blocks }), `${item.id} quote in source: ${item.source.quote}`);
      assert.ok(pageText.includes(flat(item.source.quote).trim()), `${item.id} quote on the page`);
      assert.ok(LESSON_IDS.has(item.lessonId));
      n += 1;
    }
  }
  assert.ok(n > 60, `${n} items`);
});

test('the copied issues are byte-identical to the published repo files the build recorded', () => {
  for (const f of source.files) {
    const buf = readFileSync(join(ROOT, f.to));
    assert.equal(createHash('sha256').update(buf).digest('hex'), f.sha256, f.to);
  }
});

test('the build is reproducible: the committed pages and curriculum are exactly what learn:build writes', () => {
  const { files } = buildLearn(ROOT);
  for (const [rel, text] of files) assert.equal(read(rel), text, `${rel} is stale; run npm run learn:build`);
});

test('a quote that is not verbatim is dropped, never kept', () => {
  const md = '---\ntitle: T\ndate: 2026-01-01\n---\n# T\n\nThe loop has an off ramp. It\'s a circle.\n\nUse [the link](https://x.test) here today.\n';
  const r = renderIssue(md);
  const src = { markdown: md, blocks: r.blocks };
  assert.equal(quoteIsVerbatim('The loop has an off ramp.', src), true);
  assert.equal(quoteIsVerbatim('It\u2019s a circle.', src), false, 'curly vs straight apostrophe is not verbatim');
  assert.equal(quoteIsVerbatim("It's a circle.", src), true);
  assert.equal(quoteIsVerbatim('Use the link here today.', src), true, 'reader text wins: link text, not link syntax');
  assert.equal(quoteIsVerbatim('Use [the link](https://x.test) here today.', src), false, 'link syntax is not what the reader sees');
  assert.equal(quoteIsVerbatim('The loop has  an\noff ramp.', src), true, 'whitespace runs read as one space');
  assert.equal(quoteIsVerbatim('  The loop has an off ramp.  ', src), true, 'the quote is trimmed');
  assert.equal(quoteIsVerbatim('he loop has an off ramp.', src), false, 'starts mid word');
  assert.equal(quoteIsVerbatim('The loop has an off ram', src), false, 'ends mid word');
  assert.equal(quoteIsVerbatim('The loop has an off ramp', src), true, 'a period after is a boundary');
  assert.equal(quoteIsVerbatim('The loop has an off ramp', src), true);
  const out = checkGenerated('issue-09', {
    lessons: [{ slug: 'loops', title: 'Loops', summary: 'A loop repeats.', anchorQuote: 'The loop has an off ramp.' }],
    cards: [{ lesson: 'loops', front: 'What is it?', back: 'A circle.', quote: 'The loop has an off ramp.' },
      { lesson: 'loops', front: 'Made up?', back: 'Yes.', quote: 'A loop never ends, ever.' },
      { lesson: 'nope', front: 'x', back: 'y', quote: 'The loop has an off ramp.' },
      { lesson: 'loops', front: 'Dash — here', back: 'y', quote: 'The loop has an off ramp.' }],
    quiz: [{ lesson: 'loops', question: 'Q?', options: ['a', 'b', 'c'], correctIndex: 1, explanation: 'Because.', quote: 'invented sentence here' }],
  }, src);
  assert.equal(out.cards.length, 1);
  assert.equal(out.quiz.length, 0);
  assert.deepEqual(out.dropped.map((d) => d.why).sort(), ['dash in our own words', 'quote not verbatim', 'quote not verbatim', 'unknown lesson']);
});

test('markdown: links open in a new tab, text is escaped, emphasis and code render', () => {
  assert.equal(inlineHtml('a [b](https://x.test/y_(z)) <c>'), 'a <a href="https://x.test/y_(z)" target="_blank" rel="noopener noreferrer">b</a> &lt;c&gt;');
  assert.equal(inlineHtml('**bold** and *it* and `x<y`'), '<strong>bold</strong> and <em>it</em> and <code>x&lt;y</code>');
  assert.equal(inlineHtml('snake_case_name stays'), 'snake_case_name stays');
  assert.equal(parseFrontMatter('---\ntitle: "Quoted"\n---\nbody').meta.title, 'Quoted');
});

test('art: covers and comics are served from this site as byte-identical copies', () => {
  const withCover = curriculum.issues.filter((i) => i.cover).map((i) => i.id);
  assert.deepEqual(withCover, ['issue-02', 'issue-03', 'issue-04', 'issue-05', 'issue-06', 'issue-07']);
  assert.deepEqual(curriculum.issues.filter((i) => i.comic).map((i) => i.id), ['issue-03', 'issue-04', 'issue-05', 'issue-06', 'issue-07']);
  for (const i of curriculum.issues) {
    for (const art of [i.cover, i.comic].filter(Boolean)) {
      assert.match(art.src, /^\/learn\/art\/issue-0\d\//, 'not hotlinked');
      const file = join(ROOT, 'public', art.src);
      const entry = source.files.find((f) => join(ROOT, f.to) === file);
      assert.ok(entry, art.src);
      assert.equal(createHash('sha256').update(readFileSync(file)).digest('hex'), entry.sha256);
    }
    for (const m of i.articleHtml.matchAll(/<img src="([^"]+)"/g)) assert.ok(existsSync(join(ROOT, 'public', m[1])), m[1]);
  }
});

test('every published if-i-could-issue-N.netlify.app link is kept and opens in a new tab', () => {
  for (const i of curriculum.issues) {
    const markdown = read(`learn/issues/${i.id}.md`);
    for (const m of markdown.matchAll(/\((https:\/\/if-i-could-issue-\d\.netlify\.app[^)\s]*)\)/g)) {
      assert.ok(i.articleHtml.includes(`href="${m[1]}" target="_blank" rel="noopener noreferrer"`), `${i.id} ${m[1]}`);
    }
  }
  const all = curriculum.issues.flatMap((i) => i.explainers.map((e) => e.url));
  for (const url of ['https://if-i-could-issue-2.netlify.app/send-button/', 'https://if-i-could-issue-3.netlify.app/loop/', 'https://if-i-could-issue-4.netlify.app/', 'https://if-i-could-issue-5.netlify.app/', 'https://if-i-could-issue-6.netlify.app/']) {
    assert.ok(all.includes(url), url);
  }
});

test('lessons index: generated from the curriculum, ids unique and stable in shape', () => {
  const ids = curriculum.issues.flatMap((i) => i.lessons.map((l) => l.lessonId));
  assert.deepEqual(LESSONS.map((l) => l.lessonId), ids);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ids) assert.match(id, /^issue-0\d-[a-z0-9]+(-[a-z0-9]+)*$/);
});

test('study code makes no model or provider calls, and no network request at all', () => {
  const files = readdirSync(join(ROOT, 'public', 'learn')).filter((f) => /\.mjs$/.test(f));
  for (const f of files) {
    const text = read(`public/learn/${f}`);
    assert.doesNotMatch(text, /googleapis|aiplatform|anthropic|bedrock|openai|generativelanguage|\/api\//i, f);
    assert.doesNotMatch(text, /\bfetch\(|XMLHttpRequest|sendBeacon|WebSocket|EventSource/, f);
  }
  // The study pages carry their data in the page, and it's the same cards and quiz as the curriculum.
  for (const i of curriculum.issues) {
    const page = read(`public/learn/${i.id}/study/index.html`);
    const m = /<template id="study-data">([^<]*)<\/template>/.exec(page);
    assert.ok(m, `${i.id} study data`);
    const data = JSON.parse(m[1]);
    assert.deepEqual(data.issues.find((x) => x.id === i.id).cards, i.cards);
    assert.deepEqual(data.issues.find((x) => x.id === i.id).quiz, i.quiz);
  }
});

test('pages: no inline scripts or styles, Study has Show answer then Again, Good and Easy', () => {
  const pages = ['public/learn/index.html', 'public/learn/study/index.html', ...curriculum.issues.flatMap((i) => [`public/learn/${i.id}/index.html`, `public/learn/${i.id}/study/index.html`])];
  for (const p of pages) {
    const html = read(p);
    assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/, `${p} inline script`);
    assert.doesNotMatch(html, /\sstyle=/, `${p} inline style`);
    for (const label of ['Read', 'Study', 'Create', 'My builds']) assert.match(html, new RegExp(`<nav class="site-nav"[\\s\\S]*>${label}</a>`), `${p} nav ${label}`);
  }
  const study = read('public/learn/issue-01/study/index.html');
  assert.match(study, />Show answer<\/button>/);
  for (const r of ['Again', 'Good', 'Easy']) assert.match(study, new RegExp(`>${r}</button>`));
  assert.doesNotMatch(study, />Hard</);
});

// ------------------------------------------------------------------ ported my study app mechanics (test/fsrs-priority.test.mjs, bughunt-study)

test('FSRS: a due Again card comes before unseen cards (ported from my study app)', () => {
  const now = 1_700_000_000_000;
  const lapsed = scheduleCard({ ...createCard('lapsed'), reps: 2, stability: 3, difficulty: 5, lastReview: now - 86_400_000 }, 'again', now - 10 * 60 * 1000);
  const deck = new Map([['new-one', createCard('new-one')], ['lapsed', lapsed], ['new-two', createCard('new-two')]]);
  assert.deepEqual(getDueCards(deck, now).map((c) => c.id), ['lapsed', 'new-one', 'new-two']);
  assert.deepEqual(getDueCards(new Map([['a', createCard('a')], ['b', createCard('b')]]), now).map((c) => c.id), ['a', 'b']);
});

test('FSRS: an Again never makes a card more stable; Good and Easy space it out', () => {
  const now = 1_700_000_000_000;
  const seen = scheduleCard(createCard('x'), 'good', now);
  const later = now + 30 * 86_400_000;
  const again = scheduleCard(seen, 'again', later);
  assert.ok(again.stability <= seen.stability);
  assert.equal(again.due, later + 10 * 60 * 1000);
  const good = scheduleCard(seen, 'good', later);
  const easy = scheduleCard(seen, 'easy', later);
  assert.ok(easy.due > good.due && good.due > later);
});

test('FSRS progress survives a reload (localStorage round trip, its own key)', () => {
  const store = new Map();
  globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) };
  try {
    const deck = new Map([['issue-01-c01', { ...scheduleCard(createCard('issue-01-c01'), 'good', 1_700_000_000_000), lessonId: 'issue-01-x' }]]);
    saveDeck(deck);
    assert.ok(store.has('i7_learn_fsrs'));
    const back = loadDeck();
    assert.deepEqual(back.get('issue-01-c01'), deck.get('issue-01-c01'));
  } finally { delete globalThis.localStorage; }
});

test('quiz picks: misses come first, then fresh questions, in scope only', () => {
  const pool = [1, 2, 3, 4, 5, 6, 7].map((n) => ({ id: `q${n}`, lessonId: n < 7 ? 'L' : 'M' }));
  assert.deepEqual(pickQuizQuestions(pool, { lessonId: 'L', owed: ['q5', 'q9'] }).map((q) => q.id), ['q5', 'q1', 'q2', 'q3', 'q4']);
  assert.deepEqual(pickQuizQuestions(pool, { lessonId: 'M' }).map((q) => q.id), ['q7']);
  assert.match(localDayKey(new Date(2026, 0, 2)), /^2026-01-02$/);
  assert.equal(friendlyStudyError(new StudyUserError('Pick one.')), 'Pick one.');
  assert.equal(friendlyStudyError(new Error('Failed to fetch')), "Something didn't go through. Try that again in a moment.");
});

test('learning loop: links only for real ids', () => {
  assert.equal(readBackUrl('issue-03-the-loop'), '/learn/issue-03/#issue-03-the-loop');
  assert.equal(readBackUrl('javascript:alert(1)'), null);
  assert.equal(issueOfLesson('issue-03-x'), 'issue-03');
  assert.equal(studyUrl('issue-02', 'issue-02-ctx'), '/learn/issue-02/study/?lesson=issue-02-ctx');
  assert.equal(studyUrl('issue-02', 'issue-03-ctx'), '/learn/issue-02/study/');
  assert.equal(studyUrl('../x'), null);
  const known = new Set(['issue-01-a', 'issue-01-b']);
  assert.deepEqual(recentStudiedLessons({ lessons: {
    'issue-01-a': { attempts: 1, lastStudiedAt: '2026-12-01T00:00:00Z' },
    'issue-01-b': { attempts: 2, lastStudiedAt: '2026-12-02T00:00:00Z' },
    junk: { attempts: 9, lastStudiedAt: '2099-01-01T00:00:00Z' },
  } }, known), ['issue-01-b', 'issue-01-a']);
});

// ------------------------------------------------------------------ served by the dev server

test('served: /learn, every issue page, its study page, the curriculum and the art', async () => {
  const s = await startServer();
  try {
    const index = await fetch(`${s.builderOrigin}/learn`);
    assert.equal(index.status, 200);
    const indexHtml = await index.text();
    for (const i of curriculum.issues) {
      assert.ok(indexHtml.includes(`href="/learn/${i.id}/"`));
      const page = await fetch(`${s.builderOrigin}/learn/${i.id}`);
      assert.equal(page.status, 200, i.id);
      const html = await page.text();
      assert.ok(html.includes(i.articleHtml.slice(0, 400)), `${i.id} article`);
      assert.match(page.headers.get('content-security-policy') || '', /script-src 'self'/);
      const study = await fetch(`${s.builderOrigin}/learn/${i.id}/study`);
      assert.equal(study.status, 200);
      if (i.cover) {
        const art = await fetch(`${s.builderOrigin}${i.cover.src}`);
        assert.equal(art.status, 200);
        assert.equal(Buffer.from(await art.arrayBuffer()).length, readFileSync(join(ROOT, 'public', i.cover.src)).length);
      }
    }
    const cur = await fetch(`${s.builderOrigin}/learn/curriculum.json`);
    assert.equal(cur.status, 200);
    assert.equal((await cur.json()).issues.length, 7);
    assert.equal(s.calls().length, 0, 'no provider calls');
  } finally { await s.close(); }
});

test('reviewed card fixes (learn/REVIEW.json) hold on every rebuild', () => {
  const { curriculum, dropped } = buildLearn();
  const cardsOf = (id) => curriculum.issues.find((i) => i.id === id).cards;
  // issue-01-c06 (the dictionary definition of iteration) is cut, and its id isn't reused.
  assert.ok(!cardsOf('issue-01').some((c) => c.id === 'issue-01-c06'));
  assert.ok(cardsOf('issue-01').some((c) => c.id === 'issue-01-c07'));
  assert.ok(dropped.some((d) => d.id === 'issue-01-c06' && /review/.test(d.why)));
  // issue-03-c04 teaches what issue 3 says, with its own verbatim quote (not c03's).
  const c03 = cardsOf('issue-03').find((c) => c.id === 'issue-03-c03');
  const c04 = cardsOf('issue-03').find((c) => c.id === 'issue-03-c04');
  assert.match(c04.back, /equals sign/);
  assert.match(c04.back, /reset the exit check to no/);
  assert.notEqual(c04.source.quote, c03.source.quote);
  assert.match(c04.source.quote, /setting the answer to no/);
  const md = readFileSync(join(fileURLToPath(new URL('..', import.meta.url)), 'learn', 'issues', 'issue-03.md'), 'utf8');
  assert.ok(md.includes(c04.source.quote));
});

test('issue quiz: draws across lessons, owed first; owed falls back to old per lesson misses', () => {
  const issue = {
    id: 'issue-01',
    lessons: [{ lessonId: 'issue-01-a' }, { lessonId: 'issue-01-b' }, { lessonId: 'issue-01-c' }],
    quiz: [1, 2, 3, 4, 5, 6, 7].map((n) => ({ id: `q${n}`, lessonId: n < 4 ? 'issue-01-a' : n < 6 ? 'issue-01-b' : 'issue-01-c' })),
  };
  const fresh = pickQuizQuestions(issue.quiz, { owed: [], size: 5 });
  assert.deepEqual(fresh.map((q) => q.id), ['q1', 'q2', 'q3', 'q4', 'q5']);
  assert.deepEqual(pickQuizQuestions(issue.quiz, { owed: ['q6', 'q4'], size: 5 }).map((q) => q.id), ['q6', 'q4', 'q1', 'q2', 'q3']);
  assert.deepEqual(owedForIssue({ owedQuiz: { 'issue-01': ['q2'] } }, issue), ['q2']);
  assert.deepEqual(owedForIssue({ owedQuiz: { 'issue-01': [] , 'issue-01-a': ['q1'] } }, issue), []);
  assert.deepEqual(owedForIssue({ owedQuiz: { 'issue-01-c': ['q6'], 'issue-01-a': ['q3', 'q1'], 'issue-02-a': ['q1'] } }, issue), ['q1', 'q3', 'q6']);
  assert.deepEqual(owedForIssue({}, issue), []);
});

test('issue quiz: cleared by a new issue pass or by every old lesson pass', () => {
  const issue = {
    id: 'issue-01',
    lessons: [{ lessonId: 'issue-01-a' }, { lessonId: 'issue-01-b' }, { lessonId: 'issue-01-empty' }],
    quiz: [{ id: 'q1', lessonId: 'issue-01-a' }, { id: 'q2', lessonId: 'issue-01-b' }],
  };
  assert.equal(issueQuizCleared({}, issue), false);
  assert.equal(issueQuizCleared({ quizClearedIssues: { 'issue-01': true } }, issue), true);
  assert.equal(issueQuizCleared({ quizCleared: { 'issue-01-a': true } }, issue), false);
  assert.equal(issueQuizCleared({ quizCleared: { 'issue-01-a': true, 'issue-01-b': true } }, issue), true);
  assert.equal(issueQuizCleared({}, { id: 'x', lessons: [], quiz: [] }), false);
});

test('a read page shows its cover once, with the lesson links above it when the article carries it', () => {
  const page = readFileSync(new URL('../public/learn/issue-07/index.html', import.meta.url), 'utf8');
  assert.equal(page.split('src="/learn/art/issue-07/issue-07-cover.png"').length - 1, 1);
  assert.ok(page.indexOf('class="lessons-toc"') < page.indexOf('issue-07-cover.png'));
});
