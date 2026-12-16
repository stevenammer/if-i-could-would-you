// The reference interaction model, checked in the shipped files (the e2e suites drive the rest):
// four stages over one project, completed stages locked read-only history, one composer in the
// active stage only, advance labels Spec it! / Send it! / Spend it! (the authorization), header
// Export all, structured Established/Assumptions/Open questions sections, and no legacy
// questionnaire/coach/search/import/starter/feedback/under-hood/skin interfaces.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const app = readFileSync(new URL('../public/app.mjs', import.meta.url), 'utf8');
const thread = readFileSync(new URL('../public/thread.mjs', import.meta.url), 'utf8');
const css = readFileSync(new URL('../public/app.css', import.meta.url), 'utf8');
const SLOW = 'This part can take a minute. You can leave and come back to this page in this same browser. Your gift will still be here.';

test('start screen: the sample gift comes first, then the doors, then the disclosures', () => {
  const start = html.slice(html.indexOf('data-step="start"'), html.indexOf('id="stage-panels"'));
  const frame = /<iframe id="sample-frame" data-gift sandbox="allow-scripts" title="[^"]+"/.exec(start);
  assert.ok(frame, 'sample iframe carries data-gift, allow-scripts only and a title');
  assert.doesNotMatch(html, /srcdoc/);
  const at = (s) => { const i = start.indexOf(s); assert.ok(i >= 0, s); return i; };
  assert.ok(frame.index < at('Build a real one') && at('Build a real one') < at('id="disclosures"'));
  assert.match(app, /sample-frame'\)\.src = `\$\{state\.config\.giftOrigin\}\/raw\/sample`/, 'loaded by URL from the gift origin');
});

test('waiting screens: the approved 10-second line, and no error-state words while waiting', () => {
  assert.ok(app.includes(`const SLOW = '${SLOW}';`));
  assert.equal((app.match(/slowEl: \$\('#(send|recheck)-slow'\)/g) || []).length, 2, 'build and recheck waits');
  assert.match(app, /setTimeout\(\(\) => \{ slowEl\.textContent = SLOW; slowEl\.hidden = false; \}, 10_000\)/);
  assert.ok(!html.includes("You haven't done anything wrong") && !app.includes("You haven't done anything wrong"));
});

test('build checks: a "Did this work?" checkbox per behavior; no single whole-gift question', () => {
  assert.ok(!html.includes('Did it work?') && !app.includes('Did it work?'));
  assert.match(app, /yi\.type = 'checkbox'.*yes\.append\(yi, ' Did this work\?'\)/s);
  assert.match(app, /looking right and working right are not the same thing/, 'trying it yourself is part of the Build post');
  assert.match(app, /That did not happen\./, '"Not yet" seeds the composer with what failed');
});

test('spec resume: coach text goes in with textContent and the living post carries the conversation', () => {
  const coach = app.slice(app.indexOf('async function loadQuestCoach'), app.indexOf('async function finishCoach'));
  assert.doesNotMatch(coach, /innerHTML|insertAdjacentHTML|outerHTML/);
  assert.match(coach, /renderLivingPost\(\)/, 'loading coach state refreshes the living plan post');
  assert.match(app, /async function restoreSpec\(\)/, 'a refresh during Spec restores draft and composer words');
  assert.doesNotMatch(app, /coach-box|quest-coach-input|quest-coach-finish/, 'no demoted coach box interface remains');
});

test('one skin, spec kept as text: header and living post show the title; the page never posts into the gift', () => {
  assert.match(html, /<html lang="en" data-skin="forum">/);
  assert.ok(!html.includes('data-skin-toggle') && !app.includes('data-skin-toggle'), 'no skin toggle');
  assert.ok(!html.includes('terminal') && !app.includes('terminal') && !css.includes('terminal'), 'terminal skin removed');
  assert.match(app, /\$\('#project-name'\)/, 'header carries the project name');
  assert.match(app, /name\.textContent = state\.project\?\.spec\?\.title/, 'header title is text, never markup');
  assert.match(app, /title\.textContent = spec\.title/, 'living post title is text, never markup');
  for (const f of ['app.mjs', 'thread.mjs', 'export.mjs', 'guide.mjs', 'report.mjs', 'save-guide.mjs']) {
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
  assert.match(app, /See it! \$\{money\(b\.see\.settledMicros\)\}.*of \$\{money\(b\.see\.capMicros\)\}/, 'See chip labels its cap denominator');
  assert.match(app, /Spec it! \$\{money\(b\.spec\.settledMicros\)\}.*of \$\{money\(b\.spec\.capMicros\)\}/, 'Spec chip labels its cap denominator');
  assert.match(app, /Total settled \$\{money\(b\.settledMicros\)\}/, 'total settled named');
  assert.match(app, /budget for this browser for everything here/, 'budget is per browser, not per verified person');
  assert.doesNotMatch(app, /per-person budget/, 'no per-person overclaim');
  assert.match(app, /Daily and total site limits can pause building sooner/, 'day/total caps bound the $5');
  assert.match(app, /Estimate, not a charge:/);
});

test('policy copy: $5 per browser bounded by day/total caps; retention indefinite, guaranteed 30 days', () => {
  const privacy = readFileSync(new URL('../public/privacy.html', import.meta.url), 'utf8');
  assert.match(html, /Each browser gets \$5 of AI budget, ever/, 'start disclosure names $5 per browser');
  assert.match(html, /daily and total site limits/, 'start disclosure names the bounding caps');
  assert.doesNotMatch(html, /\$5 per person|per-person budget/, 'no per-person overclaim on the start page');
  assert.match(privacy, /\$5 per browser, ever/, 'privacy names $5 per browser');
  assert.match(privacy, /isn't \$5 per verified person/, 'privacy says plainly it is not per verified person');
  assert.match(privacy, /Daily and total site limits bound the whole workshop/, 'privacy names day/total bounds');
  assert.match(privacy, /indefinitely on a best-effort basis, and I guarantee it stays for at least 30 days/, 'retention: keep forever, guarantee 30');
  assert.match(privacy, /share link itself expires 30 days/, 'link expiry distinguished from version retention');
  assert.match(privacy, /never longer than a day/, 'pending chat-export cleanup disclosed');
  assert.doesNotMatch(privacy, /stays online 7 days|deleted at 7 days|deleted on schedule|deleted after 14 days/, 'no 7/14-day deletion claim remains');
  assert.match(privacy, /hide the private-looking part before anything is sent to the AI/, 'flagged secrets redacted by default, disclosed');
});

test('money honesty: the composer send path refreshes the stage budget line after the billable response', () => {
  const send = app.slice(app.indexOf('async function sendThreadComment('), app.indexOf("$('#thread-send').addEventListener"));
  assert.match(send, /finally \{[^}]*showStageBudget\(\); \}/, 'budget refresh runs whether the turn succeeded or failed');
  const advance = app.slice(app.indexOf("$('#thread-advance').addEventListener"), app.indexOf('async function advanceFallback'));
  assert.match(advance, /finally \{ showStageBudget\(\); \}/, 'advancing refreshes the budget too');
});

test('paste honesty: the composer counter, and a long paste imports whole instead of being cut off', () => {
  assert.match(app, /function limitNote\(field\)/, 'SSS limitNote adapted');
  assert.match(app, /74a2649/, 'source commit named in the header');
  assert.match(app, /textarea\[maxlength\]:not\(\[readonly\]\)/, 'every capped textarea is wired, the composer included');
  assert.match(html, /id="thread-input"[^>]*maxlength="2000"/, 'composer keeps its cap');
  assert.match(app, /the end was cut off and is not in this box/, 'paste overflow is disclosed, never silent');
  assert.match(app, /Paste something longer than this box and it comes in whole as an attachment instead of being cut off\./,
    'overflow routes to a whole attachment, not truncation');
  assert.match(app, /if \(text\.length > 2000\) \{ event\.preventDefault\(\); importPastedText\(text\); \}/,
    'a long paste in See/Spec imports whole');
  assert.match(app, /Attachments are locked once you move to Spend/, 'a long paste in Spend/Build is refused plainly');
  for (const id of ['quest-coach-input', 'coach-input', 'import-text']) {
    assert.ok(!html.includes(`id="${id}"`), `${id} legacy box is gone`);
  }
  assert.doesNotMatch(app, /innerHTML|insertAdjacentHTML|outerHTML/, 'textContent-only rendering everywhere in app.mjs');
});

test('four stages, locked history: stepper over the post, composer only in the active stage, legacy interfaces removed', () => {
  for (const label of ['See it!', 'Spec it!', 'Spend it!', 'Build it!']) assert.ok(app.includes(label), label);
  assert.ok(!html.includes('Built it!') && !app.includes('Built it!'), 'never "Built it!"');
  assert.ok(html.includes('id="stage-stepper"') && html.includes('id="stage-list"'));
  assert.ok(html.includes('id="locked-banner"') && html.includes('Completed stage') && html.includes('Read-only project history'));
  assert.ok(html.includes('id="locked-return"') && html.includes('id="locked-continue"') && html.includes('id="locked-section"'));
  assert.match(app, /button\.disabled = st === 'future'/, 'future stages cannot be entered early');
  assert.match(app, /st === 'completed' \? 'Locked' : st === 'active' \? 'Active' : 'Not yet'/, 'stage states are named');
  assert.match(app, /aria-current', 'step'/, 'viewed stage is announced');
  assert.match(app, /\$\('#thread-composer'\)\.hidden = locked/, 'the one composer hides in locked history');
  assert.match(app, /`Return to \$\{stageLabel\(active\)\}`/, 'locked banner returns to the named active stage');
  assert.match(app, /`Continue in \$\{stageLabel\(active\)\}`/, 'locked section continues in the named active stage');
  assert.match(app, /This stage is locked\. Continue the conversation in/, 'locked section says so plainly');
  assert.match(app, /if \(stageStateOf\(key\) === 'future'\) return;/, 'future stages are unreachable, not just disabled');
  assert.match(app, /readOnly: isLockedView\(\)/, 'locked thread entries render read-only');
  assert.match(thread, /!readOnly && typeof onProposal === 'function'/, 'no proposal can be selected from locked history');
  assert.ok((app.match(/if \(isLockedView\(\)\) return;/g) || []).length >= 3,
    'post, research and advance all refuse to act from locked history');
  // Explicit transitions only: resume lands on the persisted active stage,
  // never on a step inferred from completeness (spec complete is not Spend).
  assert.match(app, /stageIndex\(state\.project\.activeStage\) >= 0/, 'resume reads the persisted active stage');
  assert.match(app, /go\(resumeStage \? stepForStage\(resumeStage\) : state\.project\.step/,
    'resume opens the active stage, not an inferred step');
  assert.match(app, /captureStageDraft\(\)/, 'looking at locked history captures typed context before leaving');
  assert.match(app, /restoreStageDraft\(step\)/, 'and restores it on return');
  assert.ok(html.indexOf('id="living-post"') < html.indexOf('data-step="start"'), 'post first');
  assert.ok(html.includes('id="export-all"') && html.includes('Export all'), 'header Export all');
  assert.match(app, /export\?format=zip&include=imports/, 'Export all downloads everything, attachments included');
  assert.match(html, /Edit the specification/, 'spec editing lives in the Spec post panel');
  assert.match(app, /'Edit specification'/, 'the Spec post offers Edit specification');
  assert.ok(html.includes('id="spec-edit-panel" hidden'), 'spec editor starts closed');
  for (const id of ['next-box', 'approve-yn', 'see-more', 'spec-more', 'try-more', 'give-more', 'export-details',
    'q0', 'quest-box', 'coach-box', 'starters', 'outside-box', 'feedback-text', 'revise-button',
    'import-paste-box', 'import-list', 'versions', 'build-tries', 'try-spend', 'spend-try']) {
    assert.ok(!html.includes(`id="${id}"`), `${id} legacy interface is gone`);
  }
  for (const step of ['see', 'spec', 'approve', 'send', 'try', 'give']) {
    assert.ok(!html.includes(`data-step="${step}"`), `no separate ${step} screen`);
  }
  assert.doesNotMatch(html, /under-hood/, 'no under-the-hood details forms');
});

test('living post per stage: kickers, always-rendered sections, requirements, spend choice, build plan, fix picker', () => {
  assert.match(app, /function renderLivingPost\(\)/);
  for (const kicker of ['ORIGINAL VISION', 'LIVING SPECIFICATION', 'SPECIFICATION READY FOR BUILD', 'ACTUAL BUILD PLAN']) {
    assert.ok(app.includes(kicker), kicker);
  }
  assert.match(app, /What would you like to make\?/, 'See opens as an invitation post');
  assert.match(app, /livingSection\(body, 'Established requirements'/, 'See acknowledges what is established');
  assert.match(app, /livingSection\(body, 'Assumptions'/, 'assumptions section always rendered');
  assert.match(app, /livingSection\(body, 'Open questions'/, 'open questions section always rendered');
  assert.match(app, /No assumptions right now\./, 'empty assumptions say so instead of vanishing');
  assert.match(app, /No open questions right now\./, 'empty open questions say so instead of vanishing');
  assert.match(thread, /'Established requirements'/, 'structured sections render on AI entries too');
  assert.match(thread, /AI · First response|First response/, 'the first AI response is labeled');
  assert.match(app, /changedSpecLines/, 'Spec post marks changed lines from the revision diff');
  assert.match(app, /'Changed', 'changed-badge'/, 'changed lines carry a badge');
  assert.match(app, /Engine selection and estimates/, 'Spend post shows Fast and Best');
  assert.match(app, /Nothing spends on the build until you press it/, 'Spend authorization is explicit');
  assert.match(app, /actual implementation plan, the same text it builds from/, 'Build post is the agent plan artifact');
  assert.match(app, /applyProposalEntryId/, 'authorization can apply a discussed proposal');
  assert.ok(html.includes('id="fix-card"') && html.includes('name="fix-tier"'), 'fix approval card with tier picker in the Build post');
  assert.match(app, /built with Best, so a fix uses Best too/, 'a Best version never dead-ends on fix');
  assert.match(app, /placePrimary\(\)/, 'primary controls move into the post, handlers and all');
  assert.match(app, /isLockedView\(\) \? \[\]/, 'a locked stage gets no primary controls');
  assert.ok(html.indexOf('id="living-play"') < html.indexOf('id="living-body"'), 'playable result slot sits above the post body');
  assert.match(app, /build: \['gift-stage'/, 'Build completion leads with the playable gift');
  assert.match(app, /'share-before', 'share-after'/, 'share controls live in the Build post');
  assert.match(app, /ready at the top of this post/, 'completion copy points at the playable result first');
  assert.match(app, /The build plan it was built from \(technical\)/, 'plan is secondary once a version exists');
});

test('Spend it! and Build it! views use real state: spec summary, tier differences, authorization, per-try cost, tally', () => {
  assert.ok(!html.includes('id="spend-spec"'), 'Spend form does not repeat the post spec summary (dedupe)');
  assert.ok(!html.includes('id="spend-queued"'), 'Spend form does not repeat the queued list (dedupe)');
  assert.match(app, /Queued comments the next build will apply/, 'the Spend post lists queued comments once');
  assert.ok(html.includes('A coding agent builds a few files, runs its own checks and fixes them'), 'Best difference stated');
  assert.ok(html.includes('Pressing Spend it! by the comment box is your go-ahead to spend up to the budget above'), 'explicit spend authorization');
  assert.ok(html.includes('id="spend-send" class="primary" hidden'), 'the hidden form submit is not a second authorization button');
  assert.ok(html.includes('id="build-status"'), 'Build shows its status');
  assert.match(app, /this try cost you \$\{money\(t\.chargedMicros/, 'per-try cost from the charged amount');
  assert.match(app, /Maximum for this fix:/, 'fix maximum stated before approval');
  // Resuming straight into Build skips Spend, so the fix card loads the tier
  // figures itself and approving awaits them: no "Reload to check the cost"
  // dead end that a reload (landing in Build again) cannot clear.
  assert.match(app, /function ensureSendData\(\)/, 'tier figures load on demand outside Spend');
  assert.match(app, /state\.sendProjectId !== state\.projectId\) ensureSendData\(\)/, 'fix card fetches figures for this project');
  assert.match(app, /await ensureSendData\(\)\.catch\(\(\) => \{\}\);\s+const budgetMicros = fixBudget\(\);/, 'fix approval awaits the figures before quoting a maximum');
  assert.match(app, /Attached: \$\{t\.count\} of \$\{t\.maxImports\} files/, 'attachment tally shows used and capacity');
  assert.match(app, /files attached \(\$\{Math\.max\(0, data\.maxImports - data\.imports\.length\)\} left\)/, 'import status shows remaining');
});

test('mobile: 390px layout rules keep the stepper on one row', () => {
  assert.match(css, /grid-template-columns: repeat\(4, minmax\(0, 1fr\)\)/);
  assert.match(css, /@media \(max-width: 40rem\)[\s\S]*#stage-list \.stage/);
  assert.match(css, /\.living-post \{[^}]*var\(--line\)[^}]*var\(--panel\)/, 'living post uses skin tokens, not copied SSS tokens');
});

test('thread + one composer: comments under the post, Post and advance labels, attach/mic/research, textContent-only', () => {
  assert.ok(html.includes('id="thread-box"') && html.includes('id="thread-list"') && html.includes('id="thread-composer"'));
  assert.ok(html.indexOf('id="thread-box"') < html.indexOf('data-step="start"'), 'thread is the main column before the start screen');
  for (const id of ['thread-input', 'thread-attach', 'thread-mic', 'thread-research', 'thread-send', 'thread-advance', 'thread-tally']) {
    assert.ok(html.includes(`id="${id}"`), id);
  }
  assert.match(app, /from '.\/thread\.mjs'/);
  assert.match(app, /\/thread\/comment/, 'composer posts to the stage-routed endpoint');
  assert.match(app, /\/thread\/advance/, 'advance moves the active stage on the server');
  assert.match(app, /stage_locked/, 'a locked-stage refusal is handled plainly');
  assert.match(app, /\$\('#thread-attach'\)\.addEventListener\('click', \(\) => \{ if \(!isLockedView\(\)\) \$\('#import-file'\)\.click\(\); \}\)/,
    'attach reuses the import flow, active stage only');
  assert.match(app, /attachMic\(\$\('#thread-mic'\), \$\('#thread-input'\)\)/, 'composer mic reuses existing dictation');
  assert.match(app, /\$\('#thread-research'\)\.addEventListener\('click'/, 'research button wired');
  assert.match(app, /search\(\?:\\s\+for\)\?/, 'natural "search for ..." routes to research in See/Spec');
  assert.match(app, /Found by search\. Nobody has checked it\./, 'research results are labeled unchecked');
  for (const label of ['Post', 'Spec it!', 'On to Spend it!', 'Spend it!']) assert.ok(thread.includes(`'${label}'`), label);
  assert.ok(!thread.includes("'Reply'") && !thread.includes("'Share it!'"), 'no Reply/Share advance labels in the reference model');
  assert.doesNotMatch(thread, /innerHTML|insertAdjacentHTML|outerHTML/, 'thread rendering is textContent-only');
  assert.match(thread, /74a2649/, 'SSS source commit named in the header');
  assert.match(thread, /core\/diff\.js/, 'lineDiff source named');
  assert.match(thread, /Number\.isFinite\(entry\.costMicros\)/, 'cost slot only when cost data exists');
  assert.ok(html.includes('id="thread-reply-cost"'), 'composer carries the pre-send reply cost line');
  assert.match(app, /replyCosts\?\.\[active\]/, 'the same reply-cost shape prices the active stage');
  assert.match(app, /one try never costs more than/, 'pre-send maximum stated plainly');
  assert.match(app, /The exact cost shows on the reply/, 'settled cost promised on the entry');
  assert.match(thread, /this reply cost/, 'settled cost named on the reply itself');
  assert.match(thread, /What would change:/, 'proposal summary reads first, in plain words');
  assert.match(thread, /The full proposed plan \(technical\)/, 'full plan text collapsed as technical detail');
  assert.doesNotMatch(thread, /thread-diff', \{[^}]*open: true/, 'the technical diff starts collapsed');
  assert.match(thread, /The full text of this revision/, 'revision history collapses its full text');
  assert.match(css, /\.thread-entry \{[^}]*var\(--line\)[^}]*var\(--panel\)/, 'thread cards use skin tokens');
  assert.match(css, /\.composer-bar > button \{ min-height: 44px; \}/, '44px composer buttons');
  assert.match(html, /id="thread-details-toggle" aria-expanded="false" aria-controls="thread-details"/,
    'summary line toggles the cost details');
  assert.match(html, /<textarea id="thread-input" rows="1"/, 'composer rests as a one-line input');
  // The default (and only) skin is Steven's own NextCall language (warm
  // near-black, cream pill, electric blue live), extracted from his live site.
  // SSS tokens are not copied; the vendored SSS shapes stay token-remapped.
  assert.match(css, /--bg: #0c0c0b/, 'NextCall warm near-black is the default surface');
  assert.match(css, /--accent: #ece6d6/, 'cream is the one filled action');
  assert.match(css, /--live: #6ea8ff/, 'electric blue is reserved for live/AI state');
});

test('visual design round: compact composer, summary always visible, details one tap away, engines are cards', () => {
  const composer = html.slice(html.indexOf('id="thread-composer"'), html.indexOf('id="locked-section"'));
  for (const id of ['thread-summary', 'thread-tally', 'thread-costs', 'thread-context', 'thread-progress', 'thread-reply-cost']) {
    assert.ok(composer.includes(`id="${id}"`), `${id} rides in the composer`);
  }
  const details = composer.slice(composer.indexOf('id="thread-details"'), composer.indexOf('id="thread-progress"'));
  for (const id of ['thread-tally', 'thread-costs', 'thread-context', 'thread-reply-cost',
    'import-status', 'import-error', 'import-flags', 'import-pick', 'import-assess']) {
    assert.ok(details.includes(`id="${id}"`), `${id} is behind the details disclosure, not removed`);
  }
  assert.match(app, /summaryMoney/, 'summary carries spent and left from the same ledger data');
  assert.match(app, /summaryCapacity/, 'summary carries attached capacity from the same tally');
  // Details carry costs by all four stages and token data or its plain absence.
  for (const stage of ['See it!', 'Spec it!', 'Spend it!', 'Build it!']) {
    assert.ok(app.includes(`chip(\`${stage} `), `${stage} cost chip in the details`);
  }
  assert.match(app, /Token count unavailable/, 'missing token data is named, never silent');
  assert.match(app, /cached\)/, 'cached tokens shown when reported');
  assert.match(app, /thinking\)/, 'thinking tokens shown when reported');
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
