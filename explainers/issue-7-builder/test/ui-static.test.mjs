// The start screen's order and the approved waiting words, checked in the shipped files (the smoke drives the rest).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const app = readFileSync(new URL('../public/app.mjs', import.meta.url), 'utf8');
const SLOW = 'This part can take a minute. You can leave and come back to this page in this same browser. Your gift will still be here.';

test('start screen: the sample gift comes first, then the doors, then the disclosures', () => {
  const start = html.slice(html.indexOf('data-step="start"'), html.indexOf('data-step="see"'));
  const frame = /<iframe id="sample-frame" data-gift sandbox="allow-scripts" title="[^"]+"/.exec(start);
  assert.ok(frame, 'sample iframe carries data-gift, allow-scripts only and a title');
  assert.doesNotMatch(html, /srcdoc/);
  const at = (s) => { const i = start.indexOf(s); assert.ok(i >= 0, s); return i; };
  assert.ok(frame.index < at('Build a real one') && at('Build a real one') < at('id="disclosures"'));
  assert.match(app, /sample-frame'\)\.src = `\$\{state\.config\.giftOrigin\}\/raw\/sample`/, 'loaded by URL from the gift origin');
});

test('waiting screens: the approved 10-second line, and no error-state words while waiting', () => {
  assert.ok(app.includes(`const SLOW = '${SLOW}';`));
  assert.equal((app.match(/slowEl: \$\('#(send|coach|recheck)-slow'\)/g) || []).length, 3, 'build, coach and recheck waits');
  assert.match(app, /setTimeout\(\(\) => \{ slowEl\.textContent = SLOW; slowEl\.hidden = false; \}, 10_000\)/);
  assert.ok(!html.includes("You haven't done anything wrong") && !app.includes("You haven't done anything wrong"));
});

test('try screen: a "Did this work?" checkbox per behavior; no single whole-gift question; stopping rules kept', () => {
  assert.ok(!html.includes('Did it work?'));
  assert.match(app, /yi\.type = 'checkbox'.*yes\.append\(yi, ' Did this work\?'\)/s);
  for (const q of ['Does it do what I asked?', 'Did I actually test it?', 'Is it safe enough for who gets it?', 'Is it good enough to give?']) assert.ok(html.includes(q), q);
});

test('spec resume: coach text goes in with textContent and the living post carries the conversation', () => {
  const coach = app.slice(app.indexOf('function renderCoach'), app.indexOf("livePrivacy($('#coach-input')"));
  assert.doesNotMatch(coach, /innerHTML|insertAdjacentHTML|outerHTML/);
  assert.doesNotMatch(app, /coach-box'\)\.open = true/, 'the demoted coach box never auto-opens over the post');
  assert.match(coach, /renderLivingPost\(\)/, 'rendering Spec refreshes the living plan post');
});

test('skins keep the spec: Try and Give show the approved title as text; the page never posts into the gift', () => {
  const html2 = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const tryStep = html2.slice(html2.indexOf('data-step="try"'), html2.indexOf('data-step="give"'));
  assert.ok(tryStep.includes('id="try-plan-title"') && tryStep.includes('id="try-spec"'));
  assert.ok(html2.includes('id="give-plan-title"'));
  assert.match(app, /\$\('#try-plan-title'\)\.textContent = p\.spec\?\.title/);
  assert.match(app, /\$\('#give-plan-title'\)\.textContent = state\.project\?\.spec\?\.title/);
  const skin = app.slice(app.indexOf('function applySkin'), app.indexOf('// ------------------------------------------------------------------ turnstile') > 0 ? app.indexOf('// ------------------------------------------------------------------ turnstile') : app.indexOf('function loadTurnstile'));
  assert.doesNotMatch(skin, /data-gift|giftFrame|setGiftSrc|\.src\b/, 'a skin switch leaves the preview alone');
  for (const f of ['app.mjs', 'export.mjs', 'guide.mjs', 'report.mjs', 'save-guide.mjs', 'starters.mjs']) {
    assert.doesNotMatch(readFileSync(new URL(`../public/${f}`, import.meta.url), 'utf8'), /postMessage/, f);
  }
});

test('money honesty: sub-cent amounts never round to $0.00, and denominators are labeled', () => {
  const def = app.slice(app.indexOf('const money ='), app.indexOf('const centsUp'));
  const money = new Function(`${def}; return money;`)();
  assert.equal(money(0), '$0.00');
  assert.equal(money(10), 'under $0.0001');
  assert.equal(money(4200), '$0.0042');
  assert.equal(money(30_000), '$0.0300');
  assert.equal(money(250_000), '$0.25');
  assert.equal(money(1_000_000), '$1.00');
  assert.equal(money(5_000_000), '$5.00');
  const moneyDown = new Function(`${def}; return moneyDown;`)();
  assert.equal(moneyDown(4_999_999), '$4.99', 'remaining rounds down');
  assert.equal(moneyDown(4200), '$0.0042');
  assert.match(app, /of the \$\{money\(b\.see\.capMicros\)\} See it! stage cap/);
  assert.match(app, /of the \$\{money\(b\.spec\.capMicros\)\} Spec it! stage cap/);
  assert.match(app, /per-person budget for everything here/);
  assert.match(app, /Estimate, not a charge:/);
});

test('money honesty: the Spec coach send path refreshes the stage budget line after the billable response', () => {
  const send = app.slice(app.indexOf('async function sendCoach('), app.indexOf("$('#coach-send').addEventListener"));
  assert.match(send, /finally \{[^}]*showStageBudget\(\); \}/, 'budget refresh runs whether the coach turn succeeded or failed');
});

test('paste honesty: capped coach boxes carry a counter, and overflow warns and routes to the import paste', () => {
  assert.match(app, /function limitNote\(field\)/, 'SSS limitNote adapted');
  assert.match(app, /74a2649/, 'source commit named in the header');
  assert.match(app, /textarea\[maxlength\]:not\(\[readonly\]\)/, 'every capped textarea is wired, coach boxes included');
  for (const id of ['quest-coach-input', 'coach-input']) {
    assert.match(html, new RegExp(`id="${id}"[^>]*maxlength="(1500|2000)"`), `${id} keeps its cap`);
  }
  assert.match(app, /the end was cut off and is not in this box/, 'paste overflow is disclosed, never silent');
  assert.match(app, /23 KB paste fits whole/, 'overflow routes to the import paste that fits it whole');
  assert.match(app, /Open the bring-it-in paste box/);
  assert.doesNotMatch(app, /innerHTML|insertAdjacentHTML|outerHTML/, 'textContent-only rendering everywhere in app.mjs');
});

test('four stages, one living post each: stepper over the post, no navigation shell, old screens demoted', () => {
  for (const label of ['See it!', 'Spec it!', 'Spend it!', 'Build it!']) assert.ok(html.includes(label) && app.includes(label), label);
  assert.ok(!html.includes('Built it!') && !app.includes('Built it!'), 'never "Built it!"');
  assert.ok(html.includes('id="stage-stepper"'));
  assert.ok(!html.includes('id="next-box"'), 'the .next navigation box is cut; the post says what is next');
  assert.ok(!html.includes('data-step="approve"') && !html.includes('id="approve-yn"'), 'no separate Approve screen or type-yes form');
  assert.match(app, /aria-current', 'step'/, 'current stage is announced');
  assert.match(app, /captureStageDraft\(\)/, 'stage navigation captures typed context before leaving');
  assert.match(app, /restoreStageDraft\(step\)/, 'and restores it on return');
  assert.ok(html.indexOf('id="living-post"') < html.indexOf('data-step="see"'), 'post first');
  for (const id of ['see-more', 'spec-more', 'try-more', 'give-more', 'export-details']) {
    assert.match(html, new RegExp(`<details class="under-hood" id="${id}"`), `${id} is a collapsed details`);
  }
  assert.match(html, /Edit the details yourself/, 'the spec form is demoted, never required');
  assert.doesNotMatch(html, /<details class="under-hood"[^>]* open/, 'nothing under the hood starts open');
});

test('living post per stage: invitation, plan with assumptions, spend choice, build plan, fix picker', () => {
  assert.match(app, /function renderLivingPost\(\)/);
  assert.match(app, /What would you like to make\?/, 'See opens as an invitation post');
  assert.match(app, /What we have established/, 'See acknowledges what is established');
  assert.match(app, /Assumptions in this plan \(not facts yet\)/, 'Spec post shows assumptions');
  assert.match(app, /Unresolved questions/, 'Spec post shows unresolved questions');
  assert.match(app, /changedSpecLines/, 'Spec post marks changed lines from the revision diff');
  assert.match(app, /Your model options/, 'Spend post shows Fast and Best');
  assert.match(app, /Nothing spends on the build until you press it/, 'Spend authorization is explicit');
  assert.match(app, /actual implementation plan, the same text it builds from/, 'Build post is the agent plan artifact');
  assert.match(app, /applyProposalEntryId/, 'authorization can apply a discussed proposal');
  assert.ok(html.includes('id="fix-card"') && html.includes('name="fix-tier"'), 'fix approval card with tier picker in the Build post');
  assert.match(app, /built with Best, so a fix uses Best too/, 'a Best version never dead-ends on fix');
  assert.match(app, /placePrimary\(step\)/, 'primary controls move into the post, handlers and all');
  assert.ok(html.indexOf('id="living-play"') < html.indexOf('id="living-body"'), 'playable result slot sits above the post body');
  assert.match(app, /try: \['gift-stage'/, 'Build completion leads with the playable gift');
  assert.match(app, /give: \['gift-stage', 'gift-note', 'share-before', 'share-after'\]/, 'share surface leads with the playable gift, share controls after');
  assert.match(app, /ready at the top of this post/, 'completion copy points at the playable result first');
  assert.match(app, /The build plan it was built from \(technical\)/, 'plan is secondary once a version exists');
});

test('Spend it! and Build it! views use real state: spec summary, tier differences, authorization, per-try cost, tally', () => {
  assert.ok(!html.includes('id="spend-spec"'), 'Spend form does not repeat the post spec summary (dedupe)');
  assert.ok(!html.includes('id="spend-queued"'), 'Spend form does not repeat the queued list (dedupe)');
  assert.match(app, /specPost\(recap, spec, \{ compact: true \}\)/, 'the Spend post shows the spec summary once, behind its recap disclosure');
  assert.ok(html.includes('A coding agent builds a few files, runs its own checks and fixes them'), 'Best difference stated');
  assert.ok(html.includes('Pressing Send it is your go-ahead to spend up to the budget above'), 'explicit spend authorization');
  assert.ok(html.includes('id="build-status"') && html.includes('id="build-tries"'), 'Build shows status and per-try costs');
  assert.match(app, /fix \(from your comment\)' : t\.operation\}: this try cost you/, 'comment-to-revise cost from job-linked chargedMicros');
  assert.match(app, /brought in \(\$\{Math\.max\(0, data\.maxImports - data\.imports\.length\)\} left\)/, 'upload tally shows used and remaining');
});

test('mobile: 390px layout rules keep the stepper on one row in both skins', () => {
  const css = readFileSync(new URL('../public/app.css', import.meta.url), 'utf8');
  assert.match(css, /grid-template-columns: repeat\(4, minmax\(0, 1fr\)\)/);
  assert.match(css, /@media \(max-width: 40rem\)[\s\S]*#stage-list \.stage/);
  assert.match(css, /\.living-post \{[^}]*var\(--line\)[^}]*var\(--panel\)/, 'living post uses skin tokens, not copied SSS tokens');
});

test('thread + one composer: comments under the post, Post/Reply labels, attach/mic reuse, textContent-only', () => {
  const thread = readFileSync(new URL('../public/thread.mjs', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../public/app.css', import.meta.url), 'utf8');
  assert.ok(html.includes('id="thread-box"') && html.includes('id="thread-list"') && html.includes('id="thread-composer"'));
  assert.ok(html.indexOf('id="thread-box"') < html.indexOf('data-step="see"'), 'thread is the main column before the stage screens');
  for (const id of ['thread-input', 'thread-attach', 'thread-mic', 'thread-send', 'thread-advance', 'thread-tally']) {
    assert.ok(html.includes(`id="${id}"`), id);
  }
  assert.match(app, /from '.\/thread\.mjs'/);
  assert.match(app, /\/thread\/comment/, 'composer posts to the stage-routed endpoint');
  assert.match(app, /\$\('#thread-attach'\)\.addEventListener\('click', \(\) => \$\('#import-file'\)\.click\(\)\)/, 'attach reuses the import flow');
  assert.match(app, /attachMic\(\$\('#thread-mic'\), \$\('#thread-input'\)\)/, 'composer mic reuses existing dictation');
  assert.match(app, /attachMic\(\$\('#quest-coach-mic'\), \$\('#quest-coach-input'\)\)/, 'coach mic still wired');
  for (const label of ['Post', 'Reply', 'Spec it!', 'Spend it!', 'Share it!']) assert.ok(thread.includes(`'${label}'`), label);
  assert.doesNotMatch(thread, /innerHTML|insertAdjacentHTML|outerHTML/, 'thread rendering is textContent-only');
  assert.match(thread, /74a2649/, 'SSS source commit named in the header');
  assert.match(thread, /core\/diff\.js/, 'lineDiff source named');
  assert.match(thread, /Number\.isFinite\(entry\.costMicros\)/, 'cost slot only when cost data exists');
  assert.ok(html.includes('id="thread-reply-cost"'), 'composer carries the pre-send reply cost line');
  assert.match(app, /replyCosts\?\.\[stage\]/, 'the same reply-cost shape prices every stage, coach included');
  assert.match(app, /one try never costs more than/, 'pre-send maximum stated plainly');
  assert.match(app, /The exact cost shows on the reply/, 'settled cost promised on the entry');
  assert.match(thread, /this reply cost/, 'settled cost named on the reply itself');
  assert.match(thread, /What would change:/, 'proposal summary reads first, in plain words');
  assert.match(thread, /The full proposed plan \(technical\)/, 'full plan text collapsed as technical detail');
  assert.doesNotMatch(thread, /thread-diff', \{[^}]*open: true/, 'the technical diff starts collapsed');
  assert.match(thread, /The full text of this revision/, 'revision history collapses its full text');
  assert.match(app, /Queued comments are not listed again here/, 'Build post does not repeat the queued list');
  assert.match(css, /\.thread-entry \{[^}]*var\(--line\)[^}]*var\(--panel\)/, 'thread cards use skin tokens');
  assert.match(css, /\.composer-bar > button \{ min-height: 44px; \}/, '44px composer buttons');
  assert.match(html, /id="thread-details-toggle" aria-expanded="false" aria-controls="thread-details"/,
    'summary line toggles the cost details');
  assert.match(html, /<textarea id="thread-input" rows="1"/, 'composer rests as a one-line input');
  // Dec 11 visual round: the default skin is Steven's own NextCall language
  // (warm near-black, cream pill, electric blue live), extracted from his live
  // site. The old pin guarded against copying the SSS demo's :root over the
  // skins; SSS tokens are still not copied, and the vendored SSS shapes stay
  // token-remapped. The stored skin name "forum" is unchanged on purpose.
  assert.match(css, /--bg: #0c0c0b/, 'NextCall warm near-black is the default surface');
  assert.match(css, /--accent: #ece6d6/, 'cream is the one filled action');
  assert.match(css, /--live: #6ea8ff/, 'electric blue is reserved for live/AI state');
  assert.match(css, /\[data-skin="terminal"\]/, 'terminal skin still exists over the same components');
});

test('visual design round: compact composer, summary always visible, details one tap away, engines are cards', () => {
  const css = readFileSync(new URL('../public/app.css', import.meta.url), 'utf8');
  const composer = html.slice(html.indexOf('id="thread-composer"'), html.indexOf('data-step="start"'));
  for (const id of ['thread-summary', 'thread-tally', 'thread-costs', 'thread-context', 'thread-progress', 'thread-reply-cost']) {
    assert.ok(composer.includes(`id="${id}"`), `${id} rides in the composer`);
  }
  const details = composer.slice(composer.indexOf('id="thread-details"'), composer.indexOf('id="thread-progress"'));
  for (const id of ['thread-tally', 'thread-costs', 'thread-context', 'thread-reply-cost']) {
    assert.ok(details.includes(`id="${id}"`), `${id} is behind the details disclosure, not removed`);
  }
  assert.match(app, /summaryMoney/, 'summary carries spent and left from the same ledger data');
  assert.match(app, /summaryCapacity/, 'summary carries brought-in capacity from the same tally');
  assert.match(css, /\.composer \{[^}]*position: sticky/, 'composer stays on screen');
  assert.match(css, /\.composer textarea \{[^}]*min-height: 44px/, 'one-line resting input');
  assert.match(css, /textarea:not\(:placeholder-shown\)/, 'composer grows while it holds words');
  assert.doesNotMatch(css, /\.composer:focus-within \.limit-note/,
    'counter never grows the composer on focus alone (mid-tap shift)');
  assert.match(app, /function dressEngineCards\(\)/, 'Fast and Best dress as engine cards');
  assert.match(app, /Quick sketch/, 'Fast has a character line');
  assert.match(app, /Coding agent/, 'Best has a character line');
  assert.match(css, /\.engine-card:has\(input:checked\)/, 'engine selection is unmistakable');
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[\s\S]*animation: none !important/,
    'reduced motion kills rise and pulse');
  assert.doesNotMatch(html, / style=/, 'no inline styles under the CSP');
  assert.doesNotMatch(css, /@import|fonts\.googleapis/, 'no webfonts under the CSP');
});
