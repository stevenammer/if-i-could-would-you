// CONTRACT L1 section 1: builds the Read and Study pages from the copied issues (learn/issues, see learn/SOURCE.json)
// and the model's drafts (learn/generated). Every card and quiz quote must be verbatim in its issue; anything that
// isn't is dropped and listed in learn/DROPPED.json. The build fails if a kept quote ever isn't verbatim.
//   node scripts/learn-build.mjs          writes public/learn/** and lib/learn/lessons.mjs
//   node scripts/learn-build.mjs --check  rebuilds in memory and fails if the committed files differ
// Deterministic: no timestamps, so --check can compare byte for byte.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderIssue, checkGenerated, articleWithAnchors, quoteIsVerbatim, escapeHtml, inlineText } from '../lib/learn/curriculum.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const EXPLAINER_HOST = /^https:\/\/(if-i-could-issue-(\d)\.netlify\.app|stevenammer\.github\.io\/if-i-could-would-you)\//;
// Deliverables on neither harvested host, named per issue.
const EXTRA_DELIVERABLES = { 1: [{ url: 'https://if-i-could-would-you.netlify.app/', title: 'The Voice Workshop Prompt' }] };
// Issue 2's explainer is linked only from the README, with the link text "live". Its name comes from the same line.
// Issue 7's own H1 is the bare newsletter name; its issue name is in the H2 under it.
const TITLE_OVERRIDES = { 7: 'If I Could, Would You? Issue #7: Moonshot' };
const README_TITLES = { 'https://if-i-could-issue-2.netlify.app/send-button/': 'What happens when you hit Send' };
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const longDate = (iso) => { const [y, m, d] = iso.split('-').map(Number); return `${MONTHS[m - 1]} ${d}, ${y}`; };

function linksIn(markdown) {
  const out = [];
  const re = /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g;
  let m;
  while ((m = re.exec(markdown))) out.push({ text: inlineText(m[1]).trim(), url: m[2] });
  return out;
}

export function buildLearn(root = ROOT) {
  const source = JSON.parse(readFileSync(join(root, 'learn', 'SOURCE.json'), 'utf8'));
  const readme = readFileSync(join(root, 'learn', 'README.source.md'), 'utf8');
  const readmeLinks = linksIn(readme);
  const ids = readdirSync(join(root, 'learn', 'issues')).filter((f) => /^issue-\d\d\.md$/.test(f)).map((f) => f.slice(0, -3)).sort();
  const issues = [];
  const dropped = [];
  // Reviewed fixes to the drafts (learn/REVIEW.json), matched by a card's original front so they outlive regeneration.
  const reviewPath = join(root, 'learn', 'REVIEW.json');
  const review = existsSync(reviewPath) ? JSON.parse(readFileSync(reviewPath, 'utf8')) : { cards: [] };
  for (const id of ids) {
    const n = Number(id.slice(-2));
    const markdown = readFileSync(join(root, 'learn', 'issues', `${id}.md`), 'utf8');
    const artDir = join(root, 'public', 'learn', 'art', id);
    const artFiles = existsSync(artDir) ? readdirSync(artDir).sort() : [];
    const artUrl = (file) => `/learn/art/${id}/${file}`;
    const rewriteSrc = (src) => {
      const file = src.split('/').pop();
      return artFiles.includes(file) ? artUrl(file) : null;
    };
    // Repo-relative links (../assets/, ../covers/) point at files shown on the page already: keep the words, drop the link.
    const rewriteHref = (href) => (/^https?:\/\//i.test(href) ? href : null);
    const rendered = renderIssue(markdown, { rewriteSrc, rewriteHref });
    const fileMeta = source.files.find((f) => f.path === `issues/${id}.md`) || {};
    const date = rendered.meta.date || fileMeta.firstCommitted || null;
    const linkedIn = rendered.meta.source || (linksIn(markdown).find((l) => /linkedin\.com\/pulse\//.test(l.url)) || {}).url || null;
    const src = { markdown, blocks: rendered.blocks };
    let generated = {};
    const genPath = join(root, 'learn', 'generated', `${id}.json`);
    if (existsSync(genPath)) generated = JSON.parse(readFileSync(genPath, 'utf8'));
    const cut = new Set();
    if (Array.isArray(generated.cards)) {
      generated = { ...generated, cards: generated.cards.map((c, i) => {
        const fix = review.cards.find((r) => r.issue === id && c && r.match === c.front);
        if (!fix) return c;
        const cardId = `${id}-c${String(i + 1).padStart(2, '0')}`;
        if (fix.cut) { cut.add(cardId); return c; }
        const out = { ...c };
        for (const k of ['front', 'back', 'quote', 'lesson']) if (fix[k] !== undefined) out[k] = fix[k];
        return out;
      }) };
    }
    const checked = checkGenerated(id, generated, src);
    dropped.push(...checked.dropped);
    // A cut card keeps its id out of use, so nobody's saved study schedule moves to a different card.
    for (const cardId of cut) dropped.push({ issue: id, kind: 'card', id: cardId, why: 'cut in review (learn/REVIEW.json)' });
    checked.cards = checked.cards.filter((c) => !cut.has(c.id));
    for (const item of [...checked.cards, ...checked.quiz]) {
      if (!quoteIsVerbatim(item.source.quote, src)) throw new Error(`not verbatim after check: ${item.id}`);
    }
    const studyHref = (l) => `/learn/${id}/study/?lesson=${encodeURIComponent(l.lessonId)}`;
    const articleHtml = articleWithAnchors(rendered.blocks, checked.lessons, { studyHref });
    const cover = artFiles.find((f) => f === `${id}-cover.png`);
    // The comic is the picture under "This Week's Laugh".
    let comic = null;
    let underLaugh = false;
    for (const b of rendered.blocks) {
      if (b.kind === 'heading') underLaugh = /laugh|^comic\b/i.test(b.text);
      if (b.kind === 'figure' && underLaugh && !comic) { const f = b.src.split('/').pop(); if (artFiles.includes(f)) comic = { src: artUrl(f), alt: b.alt }; }
    }
    const explainers = [];
    const seen = new Set();
    const addExplainer = (url, title) => { if (seen.has(url)) return; seen.add(url); explainers.push({ title, url }); };
    for (const l of linksIn(markdown)) {
      const m = EXPLAINER_HOST.exec(l.url);
      if (m && (!m[2] || Number(m[2]) === n)) addExplainer(l.url, l.text);
    }
    for (const l of readmeLinks) {
      const m = EXPLAINER_HOST.exec(l.url);
      if (m && Number(m[2]) === n && README_TITLES[l.url]) addExplainer(l.url, README_TITLES[l.url]);
    }
    for (const d of EXTRA_DELIVERABLES[n] || []) addExplainer(d.url, d.title);
    issues.push({
      id, n, title: TITLE_OVERRIDES[n] || rendered.title, date, linkedIn,
      articleHtml,
      cover: cover ? { src: artUrl(cover), alt: `The cover of Issue ${n}` } : null,
      comic,
      explainers,
      lessons: checked.lessons.map((l) => ({ lessonId: l.lessonId, title: l.title, summary: l.summary, anchor: `#${l.lessonId}` })),
      cards: checked.cards,
      quiz: checked.quiz,
    });
  }
  const curriculum = { source: { repo: source.repo, commit: source.commit }, issues };
  const files = new Map();
  files.set('public/learn/curriculum.json', `${JSON.stringify(curriculum, null, 1)}\n`);
  files.set('learn/DROPPED.json', `${JSON.stringify(dropped, null, 1)}\n`);
  const lessonIndex = issues.flatMap((i) => i.lessons.map((l) => ({ lessonId: l.lessonId, issue: i.id, title: l.title })));
  files.set('lib/learn/lessons.mjs', `// Generated by scripts/learn-build.mjs from public/learn/curriculum.json. Don't edit by hand.
// The debrief (CONTRACT L1 section 3) only accepts lesson ids that are in this list.
export const LESSONS = Object.freeze(${JSON.stringify(lessonIndex, null, 1)}.map((l) => Object.freeze(l)));
export const LESSON_IDS = new Set(LESSONS.map((l) => l.lessonId));
`);
  files.set('public/learn/index.html', indexPage(issues));
  files.set('public/learn/study/index.html', studyPage(null, issues));
  for (const issue of issues) {
    files.set(`public/learn/${issue.id}/index.html`, readPage(issue));
    files.set(`public/learn/${issue.id}/study/index.html`, studyPage(issue, issues));
  }
  return { curriculum, dropped, files };
}

// ------------------------------------------------------------------ pages (static, no inline script or style: CSP)

const NAV = [['read', '/learn/', 'Read'], ['study', '/learn/study/', 'Study'], ['create', '/?start=see', 'Create'], ['builds', '/builds/', 'My builds']];
function shell({ title, current, body, scripts = [], styles = [] }) {
  return `<!DOCTYPE html>
<html lang="en" data-skin="forum">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)}</title>
  <link rel="stylesheet" href="/app.css">
  <link rel="stylesheet" href="/learn/learn.css">
${styles.map((s) => `  <link rel="stylesheet" href="${s}">`).join('\n')}
</head>
<body>
  <a class="skip" href="#main">Skip to the page</a>
  <header class="top">
    <p class="masthead"><a href="/learn/">IF I COULD, WOULD YOU?</a></p>
    <nav class="site-nav" aria-label="Site">
${NAV.map(([key, href, label]) => `      <a href="${href}"${key === current ? ' aria-current="page"' : ''}>${label}</a>`).join('\n')}
    </nav>
  </header>
${body}
  <footer class="foot"><p>Everything you study here stays in this browser. No account, no AI calls.</p></footer>
${scripts.map((s) => `  <script type="module" src="${s}"></script>`).join('\n')}
</body>
</html>
`;
}

function issueCard(i) {
  const art = i.cover
    ? `<a href="/learn/${i.id}/" tabindex="-1" aria-hidden="true"><img src="${i.cover.src}" alt="" decoding="async"></a>`
    : `<div class="issue-card-noart" aria-hidden="true">#${i.n}</div>`;
  const explainers = i.explainers.map((e) => ` <a href="${escapeHtml(e.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(e.title)}<span class="sr-only"> (opens in a new tab)</span></a>`).join('');
  return `    <li class="issue-card" data-issue="${i.id}">
      ${art}
      <div>
        <h2><a href="/learn/${i.id}/">${escapeHtml(i.title)}</a></h2>
        <p class="issue-date">${i.date ? longDate(i.date) : ''}</p>
        <p class="issue-links"><a href="/learn/${i.id}/">Read it</a> <a href="/learn/${i.id}/study/">Study it</a>${explainers}</p>
      </div>
    </li>`;
}

function indexPage(issues) {
  return shell({
    title: 'Read and study: If I Could, Would You?',
    current: 'read',
    body: `  <main id="main" class="learn">
    <h1 tabindex="-1">Every issue, in one place.</h1>
    <p>Read any issue the way it was published, or study it with flash cards and a quick quiz. Your progress stays in this browser.</p>
    <p class="row"><a class="button primary" href="/play/sample">Play the free gift</a> <a class="button" href="/?start=see">Make somebody a present</a> <a class="button" href="/learn/study/">Study everything</a></p>
    <ul class="issue-list">
${issues.slice().reverse().map(issueCard).join('\n')}
    </ul>
  </main>`,
  });
}

function readPage(i) {
  const lessons = i.lessons.length ? `    <aside class="lessons-toc" aria-labelledby="toc-${i.id}">
      <h2 id="toc-${i.id}">What you'll learn</h2>
      <ol>
${i.lessons.map((l) => `        <li><a href="${l.anchor}">${escapeHtml(l.title)}</a><span class="hint"> ${escapeHtml(l.summary)}</span></li>`).join('\n')}
      </ol>
    </aside>` : '';
  const explainers = i.explainers.length ? `    <p class="explainers">Try it yourself: ${i.explainers.map((e) => `<a href="${escapeHtml(e.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(e.title)}<span class="sr-only"> (opens in a new tab)</span></a>`).join(', ')}</p>` : '';
  const cover = i.cover ? `    <figure class="issue-cover"><img src="${i.cover.src}" alt="${escapeHtml(i.cover.alt)}" decoding="async"></figure>` : '';
  const study = `    <p class="row"><a class="button primary" href="/learn/${i.id}/study/">Study this issue</a></p>`;
  // When the article already opens with the cover, don't show it twice, and put the lesson links first.
  const coverInArticle = i.cover && i.articleHtml.includes(`src="${i.cover.src}"`);
  const top = (coverInArticle ? [lessons, study, explainers] : [cover, study, explainers, lessons]).join('\n');
  return shell({
    title: `${i.title}`,
    current: 'read',
    body: `  <main id="main" class="learn learn-read" data-issue="${i.id}">
    <p class="crumbs"><a href="/learn/">All issues</a></p>
    <h1 tabindex="-1">${escapeHtml(i.title)}</h1>
    <p class="issue-date">${i.date ? `${longDate(i.date)}. ` : ''}${i.linkedIn ? `<a href="${escapeHtml(i.linkedIn)}" target="_blank" rel="noopener noreferrer">Read it on LinkedIn<span class="sr-only"> (opens in a new tab)</span></a>` : ''}</p>
${top}
    <article class="article">
${i.articleHtml}
    </article>
    <section class="after-read" aria-labelledby="next-${i.id}">
      <h2 id="next-${i.id}">What's next?</h2>
      <p class="row"><a class="button primary" href="/learn/${i.id}/study/">Study this issue</a> <a class="button" href="/?start=see">Make somebody a present</a> <a class="button" href="/learn/">All issues</a></p>
    </section>
  </main>`,
    scripts: ['/learn/read.mjs'],
  });
}

// The study data rides in the page as JSON text inside an inert <template> (no script tag), so Study makes no
// network request at all. Every study page carries every issue's lessons, cards and quiz (not the articles), so
// progress on one issue's page never drops another issue's cards.
function studyData(issues) {
  const data = { issues: issues.map((x) => ({ id: x.id, n: x.n, title: x.title, lessons: x.lessons, cards: x.cards, quiz: x.quiz })) };
  return JSON.stringify(data).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
}

function studyPage(i, issues) {
  const scope = i ? i.id : 'all';
  const heading = i ? `Study: ${escapeHtml(i.title)}` : 'Study every issue';
  return shell({
    title: i ? `Study: ${i.title}` : 'Study every issue',
    current: 'study',
    styles: ['/learn/study.css', '/learn/nc-study.css'],
    scripts: ['/learn/study.mjs'],
    body: `  <main id="main" class="learn fc-main" data-study-scope="${scope}">
    <div id="study-live" class="sr-only" aria-live="polite" aria-atomic="true"></div>

    <div id="study-session-shell" class="study-session-shell" hidden>
      <div class="study-session-facts">
        <span class="study-session-mode" id="study-session-mode"></span>
        <span class="study-session-progress" id="study-session-progress"></span>
        <span class="study-session-remaining" id="study-session-remaining"></span>
      </div>
      <div class="study-session-actions">
        <button type="button" class="fc-btn-link" id="study-session-switch">Switch mode</button>
        <button type="button" class="fc-btn-link" id="study-session-end">End session</button>
      </div>
    </div>

    <div class="study-page-intro">
      <p class="crumbs">${i ? `<a href="/learn/${i.id}/">Back to the issue</a>` : '<a href="/learn/">All issues</a>'}</p>
      <h1 class="study-page-title" tabindex="-1">${heading}</h1>
      <div class="study-page-subtitle">Flash cards that come back right when you're about to forget them, and a quick quiz. Every answer points to the exact line in the issue it came from.</div>
    </div>

    <section class="fc-card study-progress-card study-gamification-timeline" aria-label="Your progress">
      <div class="study-progress-head">
        <div>
          <h2 class="fc-card-title study-progress-title">Your progress</h2>
          <div class="study-progress-sub">It's saved in this browser. Close the tab and it'll be here when you come back.</div>
        </div>
        <div class="study-momentum-row">
          <div class="study-momentum-count" id="study-today-count">0</div>
          <div>
            <div class="study-momentum-label" id="study-today-label">moves today</div>
            <div class="study-momentum-pips" id="study-today-pips"></div>
          </div>
          <div class="study-return-note" id="study-return-note">No streaks to keep up. Just come back and do one useful round.</div>
        </div>
      </div>
      <div class="study-progress-breakdown" id="study-progress-breakdown"></div>
    </section>

    <div class="study-modes" role="tablist" aria-label="Study modes">
      <button class="study-mode-btn active" id="tab-drill" aria-controls="panel-drill" data-mode="drill" role="tab" aria-selected="true" type="button">Flash Cards</button>
      <button class="study-mode-btn" id="tab-quiz" aria-controls="panel-quiz" data-mode="quiz" role="tab" aria-selected="false" type="button">Quick Quiz</button>
    </div>

    <p id="study-load-error" class="error" role="alert" hidden></p>

    <div class="study-panel active" id="panel-drill" role="tabpanel" aria-labelledby="tab-drill" tabindex="0">
      <div id="drill-start-area">
        <div class="fc-card">
          <h2 class="fc-card-title">Flash cards</h2>
          <div class="drill-meta">
            <div><div class="drill-due-count" id="drill-due-count">--</div><div class="drill-meta-label">cards due</div></div>
            <div class="drill-meta-of">of</div>
            <div><div class="drill-due-count drill-total" id="drill-total-count">--</div><div class="drill-meta-label">total</div></div>
          </div>
          <p class="study-help">Try to remember the answer first. Then tap Show answer and check. Rate how it went: Again brings it back soon, Good spaces it out, and Easy pushes it farther away. Keyboard: Space shows the answer, 1 to 3 rate it.</p>
          <details class="study-info">
            <summary>How the smart review works</summary>
            <p>Every card remembers how well you knew it, right here in this browser. It uses FSRS, a free, open spaced repetition method, to bring each card back right before you'd forget it. Nothing gets sent anywhere.</p>
          </details>
          <div class="fc-label" id="drill-cat-label">Lessons <span class="study-cat-label">(pick one or several)</span></div>
          <div id="drill-cat-chips" class="study-cat-row" role="group" aria-labelledby="drill-cat-label"></div>
          <div class="fc-label" id="drill-size-label">Session length <span class="study-cat-label">(how many cards you're rating right now)</span></div>
          <div id="drill-size-chips" class="study-cat-row" role="group" aria-labelledby="drill-size-label">
            <button class="fc-scenario-chip fc-chip-selected" data-size="8" type="button" aria-pressed="true">8 cards</button>
            <button class="fc-scenario-chip" data-size="20" type="button" aria-pressed="false">20 cards</button>
            <button class="fc-scenario-chip" data-size="all" type="button" aria-pressed="false">Everything that's due</button>
          </div>
          <button class="fc-btn" id="drill-start-btn" type="button">Start</button>
        </div>
      </div>

      <div id="drill-done-banner" class="hidden drill-done-banner fc-card">
        <div class="drill-done-title">You're caught up.</div>
        <div class="study-help">Nothing's due right now in these lessons. Come back later, or pick another lesson.</div>
        <button class="fc-btn fc-btn-secondary" id="drill-done-change-cats-btn" type="button">Pick lessons</button>
      </div>

      <div id="drill-card-area" class="hidden">
        <div class="drill-session-count" id="drill-session-count"></div>
        <div class="flashcard" id="drill-flashcard">
          <div class="flashcard-inner">
            <div class="flashcard-face flashcard-front">
              <div class="flashcard-category" id="drill-card-category"></div>
              <div class="flashcard-prompt" id="drill-card-front-text"></div>
              <div class="flashcard-hint">Tap to see the answer</div>
            </div>
            <div class="flashcard-face flashcard-back">
              <div class="flashcard-category" id="drill-card-category-back"></div>
              <div class="flashcard-answer" id="drill-card-back-text"></div>
              <blockquote class="flashcard-source" id="drill-card-quote"></blockquote>
              <a class="flashcard-readback" id="drill-card-readback" href="/learn/">Read this part</a>
            </div>
          </div>
        </div>
        <div class="drill-card-actions">
          <button class="fc-btn fc-btn-secondary" id="drill-flip-btn" type="button">Show answer</button>
          <button class="fc-btn fc-btn-secondary" id="drill-change-cats-btn" type="button">Pick lessons</button>
        </div>
        <div id="drill-rating-area" class="hidden">
          <div class="drill-rating-lead">How'd that go?</div>
          <div class="drill-rating-btns">
            <button class="drill-rating-btn drill-btn-again" id="drill-rating-again" type="button" aria-keyshortcuts="1">Again</button>
            <button class="drill-rating-btn drill-btn-good" id="drill-rating-good" type="button" aria-keyshortcuts="2">Good</button>
            <button class="drill-rating-btn drill-btn-easy" id="drill-rating-easy" type="button" aria-keyshortcuts="3">Easy</button>
          </div>
          <div class="drill-rating-caption">Again: missed it, it comes back soon. Good: got it. Easy: knew it instantly. Keys 1, 2 and 3 work too.</div>
        </div>
      </div>

      <div id="drill-finish" class="hidden fc-card">
        <h2 class="fc-card-title">Session done</h2>
        <div class="drill-finish-totals" id="drill-finish-totals"></div>
        <div class="drill-finish-carry" id="drill-finish-carry"></div>
        <div class="drill-finish-actions">
          <button class="fc-btn" id="drill-finish-again-btn" type="button">Run another set</button>
          <button class="fc-btn fc-btn-secondary" id="drill-finish-cats-btn" type="button">Pick lessons</button>
        </div>
      </div>
    </div>

    <div class="study-panel" id="panel-quiz" role="tabpanel" aria-labelledby="tab-quiz" tabindex="0" hidden>
      <div id="quiz-setup">
        <div class="fc-card">
          <h2 class="fc-card-title" id="quiz-topic-label">${i ? 'Quick quiz' : 'Pick an issue'}</h2>
          <div class="topic-chips" id="quiz-topic-chips" role="group" aria-labelledby="quiz-topic-label"></div>
          <p class="study-help">A few questions. You see the answer, and the line it came from, right after each one.</p>
          <div class="study-quiz-actions"><button class="fc-btn" id="quiz-start-btn" type="button">Start quiz</button></div>
          <div class="study-error hidden" id="quiz-error" role="alert" tabindex="-1"></div>
        </div>
      </div>
      <div id="quiz-area" class="hidden">
        <div class="fc-card">
          <div class="quiz-progress"><div class="quiz-progress-fill" id="quiz-progress-fill"></div></div>
          <div class="quiz-q-row">
            <div id="quiz-q-label" class="quiz-q-label">Question 1 of 5</div>
            <button class="fc-btn-link" id="quiz-exit-btn" type="button">Exit quiz</button>
          </div>
          <div id="quiz-retake-note" class="study-retake-note hidden"></div>
          <div id="quiz-q-text" class="quiz-q-text"></div>
          <div class="quiz-options" id="quiz-options"></div>
          <div id="quiz-feedback" class="quiz-feedback hidden">
            <div class="study-severity-label" id="quiz-severity-label"></div>
            <div class="study-severity-body" id="quiz-severity-body"></div>
            <blockquote class="quiz-source" id="quiz-source"></blockquote>
            <a class="flashcard-readback" id="quiz-readback" href="/learn/">Read this part</a>
          </div>
          <div class="quiz-next-row"><button class="fc-btn hidden" id="quiz-next-btn" type="button">Next question</button></div>
        </div>
      </div>
      <div id="quiz-summary" class="hidden">
        <div class="fc-card quiz-summary-card">
          <h2 class="fc-card-title">Result</h2>
          <div class="quiz-final-score" id="quiz-final-score"></div>
          <div class="quiz-score-bar" id="quiz-score-pips"></div>
          <div class="quiz-summary-msg" id="quiz-summary-msg"></div>
          <div id="quiz-retake-plan" class="study-retake-note hidden"></div>
          <div class="quiz-summary-actions">
            <button class="fc-btn fc-btn-secondary" id="quiz-back-btn" type="button">Back to issues</button>
            <button class="fc-btn" id="quiz-retake-btn" type="button">Retake this issue</button>
          </div>
        </div>
      </div>
    </div>
    <template id="study-data">${studyData(issues)}</template>
  </main>`,
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { curriculum, dropped, files } = buildLearn();
  const check = process.argv.includes('--check');
  let stale = 0;
  for (const [rel, text] of files) {
    const path = join(ROOT, rel);
    if (check) {
      const now = existsSync(path) ? readFileSync(path, 'utf8') : null;
      if (now !== text) { stale += 1; console.error(`stale: ${rel}`); }
    } else {
      mkdirSync(join(path, '..'), { recursive: true });
      writeFileSync(path, text);
    }
  }
  const counts = curriculum.issues.map((i) => `${i.id}: ${i.lessons.length} lessons, ${i.cards.length} cards, ${i.quiz.length} quiz`);
  console.log(counts.join('\n'));
  console.log(`dropped ${dropped.length} (see learn/DROPPED.json)`);
  if (check && stale) process.exit(1);
}
