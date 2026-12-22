// The builder page. Every piece of model text (coach replies, titles, the spec, errors) is set with textContent.
// Gift HTML never comes here: the preview iframe loads it by URL from the separate gift site.
import { screenText } from './lib/privacy.mjs';
import { renderThread, sendLabel, advanceLabel, composerPlaceholder, lineDiff } from './thread.mjs';
import { visiblePoll } from './poll.mjs';

const $ = (sel, root = document) => root.querySelector(sel);
// Reader run, Dec 16: a plan line the AI ended with a full stop read "corner.." once the page
// added its own, and "then She sees" kept the AI's capital. Trim trailing stops and lowercase a
// leading common word (never a name) wherever a plan line is set inside a sentence.
const noStop = (s) => String(s ?? '').trim().replace(/[.\s]+$/, '');
// Mid-sentence, a clause keeps its first capital only for a name ("then Leo sees"), not a verb ("then Show" read wrong,
// Dec 16). Names are the capitalized words the plan itself uses: anywhere in who it's for and the title, and after the
// first word of any requirement. Acronyms (QR) and "I" keep their capitals.
const NOT_NAMES = new Set(['A', 'An', 'The', 'It', 'They', 'This', 'That', 'Some', 'She', 'He', 'Her', 'His', 'Their', 'There', 'You', 'Your', 'We', 'Our', 'Each', 'Every', 'One', 'My', 'When', 'Then', 'If', 'And', 'For']);
function planNames(spec) {
  const names = new Set();
  const take = (text, skipFirst) => {
    const words = String(text ?? '').replace(/['\u2019]s\b/g, '').split(/[^A-Za-z]+/).filter(Boolean);
    words.forEach((w, i) => { if ((!skipFirst || i > 0) && /^[A-Z][a-z]+$/.test(w) && !NOT_NAMES.has(w)) names.add(w); });
  };
  if (!spec) return names;
  take(spec.for_whom, false); take(spec.title, false);
  for (const b of spec.behaviors || []) { take(b.when, true); take(b.then, true); }
  return names;
}
// A first word that is neither a plan name nor plainly a verb or article keeps its capital: a name the plan only ever
// starts a clause with ("then Maya hears") must not become "maya". A verb shows itself by a known verb or by what follows.
const CLAUSE_VERBS = new Set(['Show', 'Shows', 'Play', 'Plays', 'Animate', 'Animates', 'Display', 'Displays', 'Reveal', 'Reveals', 'Open', 'Opens', 'Start', 'Starts', 'Fade', 'Fades', 'Flip', 'Flips', 'Pop', 'Pops', 'Load', 'Loads', 'Appear', 'Appears', 'Slide', 'Slides', 'Move', 'Moves', 'Light', 'Lights', 'Change', 'Changes', 'Spin', 'Spins', 'Zoom', 'Zooms', 'Scroll', 'Scrolls', 'Tap', 'Taps', 'Click', 'Clicks', 'Press', 'Presses', 'Read', 'Reads', 'See', 'Sees', 'Hear', 'Hears', 'Wait', 'Waits', 'Keep', 'Keeps', 'Let', 'Lets', 'Make', 'Makes', 'Give', 'Gives', 'Tell', 'Tells', 'Say', 'Says', 'Count', 'Counts', 'Swim', 'Swims', 'Jump', 'Jumps', 'Bounce', 'Bounces', 'Glow', 'Glows', 'Type', 'Types', 'Write', 'Writes', 'Stop', 'Stops', 'Go', 'Goes', 'Turn', 'Turns', 'Add', 'Adds', 'Use', 'Uses', 'List', 'Lists', 'Ask', 'Asks', 'Celebrate', 'Celebrates', 'Confetti', 'Nothing', 'Everything', 'Both', 'All']);
const AFTER_VERB = /^(a|an|the|it|its|them|their|his|her|my|your|our|up|out|in|on|off|to|all|every|each|some|this|that|these|those|one|two|three)\b/;
const midSentence = (s, names = null) => {
  const text = noStop(s);
  const m = /^([A-Z][a-z]+)\b\s*(.*)$/.exec(text);
  if (!m || (names && names.has(m[1]))) return text;
  const verbish = NOT_NAMES.has(m[1]) || CLAUSE_VERBS.has(m[1]) || AFTER_VERB.test(m[2]);
  return verbish ? m[1].toLowerCase() + text.slice(m[1].length) : text;
};
const whenThen = (b, spec = null) => { const names = planNames(spec); return `When ${midSentence(b.when, names)}, then ${midSentence(b.then, names)}.`; };
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const DUMMY_TOKEN = 'XXXX.DUMMY.TOKEN.XXXX';

const state = { config: null, project: null, projectId: null, step: 'start', approval: null, polling: null, fixApproval: null, lastStatus: null, activeStage: null, viewStage: null, stageStates: null };

// ------------------------------------------------------------------ small helpers

async function api(method, path, body) {
  const response = await fetch(path, { method, headers: body === undefined ? {} : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), credentials: 'same-origin' });
  let data = null;
  try { data = await response.json(); } catch { data = null; }
  if (!response.ok) { const error = new Error((data && data.message) || "Well, that didn't work. Let's see if we can figure out why."); error.status = response.status; error.data = data || {}; throw error; }
  return data;
}
function showError(el, error) { el.textContent = typeof error === 'string' ? error : error.message; el.hidden = false; }
function clearError(el) { el.textContent = ''; el.hidden = true; }
function announce(text) { const live = $('#live'); live.textContent = ''; setTimeout(() => { live.textContent = text; }, 50); }

// Paste honesty, adapted from See it. Spec it. Send it. public/app.js limitNote (lines 131-150), commit 74a2649,
// Apache-2.0 (see VENDORED.md). Changes: the counter is always shown on capped boxes (not only past 80%), the
// overflow warning routes a long paste to the bring-it-in paste box, which takes a whole long document (a 23 KB
// paste fits whole there) instead of this box's character cap, and a button opens that box. Nothing typed or
// pasted here is ever cut off without the counter and, on overflow, this warning saying so.
const IMPORT_ROUTE = 'Paste something longer than this box and it comes in whole as an attachment instead of being cut off.';
function limitNote(field) {
  let note = field.parentElement.querySelector(`.limit-note[data-for="${field.id}"]`);
  if (!note) {
    note = document.createElement('small');
    note.className = 'limit-note';
    note.dataset.for = field.id;
    note.setAttribute('role', 'status');
    field.insertAdjacentElement('afterend', note);
    const described = (field.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean);
    if (field.id && !described.includes(`${field.id}-limit`)) { note.id = `${field.id}-limit`; field.setAttribute('aria-describedby', [...described, note.id].join(' ')); }
  }
  return note;
}
function updateLimitNote(field, { cut = false } = {}) {
  const max = Number(field.maxLength);
  if (!max || max < 0) return;
  const used = field.value.length;
  const note = limitNote(field);
  note.dataset.cut = cut || used > max ? 'true' : 'false';
  note.dataset.near = used >= max * 0.8 ? 'true' : 'false';
  note.textContent = cut
    ? `What you pasted was longer than this box's ${max.toLocaleString()}-character limit, so the end was cut off and is not in this box. ${used.toLocaleString()} of ${max.toLocaleString()} characters are here. ${IMPORT_ROUTE}`
    : used > max
      ? `${used.toLocaleString()} of ${max.toLocaleString()} characters. That is over this box's limit, so shorten it before sending. ${IMPORT_ROUTE}`
      : used >= max
        ? `${used.toLocaleString()} of ${max.toLocaleString()} characters. That is the limit; anything more won't fit in this box. ${IMPORT_ROUTE}`
        : `${used.toLocaleString()} of ${max.toLocaleString()} characters.`;
}
for (const field of $$('textarea[maxlength]:not([readonly])')) {
  updateLimitNote(field);
  field.addEventListener('input', () => updateLimitNote(field));
  field.addEventListener('paste', (event) => {
    const text = event.clipboardData?.getData('text') || '';
    if (field.id === 'thread-input' && text.length > 2000) return; // imports whole as an attachment
    const room = Number(field.maxLength) - (field.value.length - ((field.selectionEnd ?? field.value.length) - (field.selectionStart ?? field.value.length)));
    if (text.length > room) setTimeout(() => updateLimitNote(field, { cut: true }), 0);
  });
}

const STEP_WORDS = { start: 'Start', see: 'See it!', spec: 'Spec it!', approve: 'Spend it!', send: 'Spend it!', try: 'Build it!', give: 'Build it!' };
// Approve and the Send page each have Fast/Best radios. Only the group on screen answers to name="tier", so a
// selector for the tier always means the one the reader can see.
// Where the reader was, kept in this browser: a plan that's complete moves the server's step on to Approve, but a
// refresh before the reader chose to go on should still land on Spec.
function go(step, { focus = true } = {}) {
  document.documentElement.removeAttribute('data-booting');
  if (step === 'approve') step = 'send';
  if (step === 'give') step = 'try'; // sharing lives in the Build post now
  state.step = step;
  if (step !== 'start') {
    // Moving to a stage screen means it is the active stage; GET /thread then
    // confirms (or corrects) activeStage/stageStates from the server.
    state.activeStage = stageOf(step);
    state.viewStage = state.activeStage;
    state.lockedView = false;
    state.stageStates = deriveStageStates(state.activeStage);
  }
  for (const section of $$('[data-step]')) section.hidden = section.dataset.step !== step;
  $('#sample-frame').toggleAttribute('data-gift', step === 'start');
  $('#preview-frame').toggleAttribute('data-gift', step !== 'start');
  if (state.projectId) history.replaceState(null, '', `#project=${state.projectId}`);
  announce(STEP_WORDS[step] || step);
  if (focus) { const heading = state.projectId && step !== 'start' ? $('#living-title') : $(`[data-step="${step}"] [tabindex="-1"]`); heading?.focus(); }
  if (step !== 'spec') $('#spec-restored').hidden = true;
  if (step === 'see') renderSeeStage();
  if (step === 'spec') renderSpecStage();
  // A direct Build resume never visits Spend. Restore the server's current
  // tier limits before offering a fix, including after a browser reload.
  if (step === 'send' || step === 'try') renderSend();
  if (step === 'try') { renderTry(); renderGive(); }
  renderHeader();
  renderStepper();
  placePrimary();
  renderThreadBox();
  renderLivingPost();
  renderThreadList();
  if (state.projectId && step !== 'start') { loadThread().catch(() => null); renderImports().catch(() => null); }
  restoreStageDraft(step);
  renderDebrief();
}

// ------------------------------------------------------------------ four stages: See it! / Spec it! / Spend it! / Build it!
// One living post and one stage-specific conversation per stage. The server names
// the active stage (GET /thread: activeStage + stageStates); completed stages are
// locked, read-only history the reader can view, the active stage holds the one
// composer, and future stages cannot be entered early. Viewing a completed stage
// never changes where the work happens.
const STAGES = [
  { key: 'see', label: 'See it!', steps: ['see'] },
  { key: 'spec', label: 'Spec it!', steps: ['spec'] },
  { key: 'spend', label: 'Spend it!', steps: ['approve', 'send'] },
  { key: 'build', label: 'Build it!', steps: ['try', 'give'] },
];
const stageOf = (step) => STAGES.find((stage) => stage.steps.includes(step))?.key || null;
const stageIndex = (key) => STAGES.findIndex((stage) => stage.key === key);
const stageLabel = (key) => STAGES.find((stage) => stage.key === key)?.label || key;
const stepForStage = (key) => ({ see: 'see', spec: 'spec', spend: 'send', build: 'try' })[key] || 'see';
function deriveStageStates(active) {
  const at = stageIndex(active);
  return Object.fromEntries(STAGES.map((stage, i) => [stage.key, i < at ? 'completed' : i === at ? 'active' : 'future']));
}
const activeStage = () => state.activeStage || stageOf(state.step) || 'see';
const viewStage = () => state.viewStage || activeStage();
const stageStateOf = (key) => state.stageStates?.[key] || deriveStageStates(activeStage())[key];
const isLockedView = () => viewStage() !== activeStage();
// The server is the authority on which stage is active. If the reader is looking
// at locked history, keep them there; otherwise the view follows the active stage.
function syncStageData(data) {
  const next = data?.activeStage || null;
  if (!next || stageIndex(next) < 0) return;
  const wasLocked = state.lockedView && viewStage() !== next;
  state.activeStage = next;
  state.stageStates = data.stageStates && typeof data.stageStates === 'object'
    ? { ...deriveStageStates(next), ...data.stageStates } : deriveStageStates(next);
  if (!wasLocked) {
    state.viewStage = next;
    state.lockedView = false;
    state.step = stepForStage(next);
    for (const section of $$('[data-step]')) section.hidden = true;
    if (next === 'spend') renderSend();
    if (next === 'build') { renderTry(); renderGive(); }
  } else {
    state.lockedView = true;
  }
}
function renderHeader() {
  const name = $('#project-name');
  const exportAll = $('#export-all');
  const has = Boolean(state.projectId) && state.step !== 'start';
  name.hidden = !has;
  exportAll.hidden = !has;
  if (has) name.textContent = state.project?.spec?.title || 'New present';
}
function renderStepper() {
  const nav = $('#stage-stepper');
  nav.hidden = !state.projectId || state.step === 'start';
  if (nav.hidden) return;
  const list = $('#stage-list');
  list.textContent = '';
  for (const stage of STAGES) {
    const li = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'stage';
    const st = stageStateOf(stage.key);
    const viewing = stage.key === viewStage();
    button.dataset.state = st === 'completed' ? 'done' : st === 'active' ? 'now' : 'todo';
    button.dataset.viewing = viewing ? 'true' : 'false';
    if (viewing) button.setAttribute('aria-current', 'step');
    button.disabled = st === 'future';
    const mark = st === 'completed' ? '\u{1F512}' : st === 'active' ? '\u25C9' : '\u25CB';
    const stateWord = st === 'completed' ? 'Locked' : st === 'active' ? 'Active' : 'Not yet';
    button.setAttribute('aria-label', `${stage.label} ${stateWord}${viewing ? ', viewing' : ''}`);
    const icon = document.createElement('span');
    icon.className = 'stage-mark';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = mark;
    const label = document.createElement('span');
    label.textContent = stage.label;
    button.append(icon, label);
    button.addEventListener('click', () => setView(stage.key));
    li.appendChild(button);
    list.appendChild(li);
  }
}
// Typed-but-unsent context survives looking at locked history: the composer keeps
// its words in the DOM, and the spend budget / spec form are captured here.
const stageDrafts = {};
function captureStageDraft() {
  if (state.step === 'spec') stageDrafts.spec = { spec: $$('#behaviors li').length ? readSpecForm() : null };
  if (state.step === 'send') stageDrafts.send = { 'spend-budget': $('#spend-budget')?.value ?? '' };
}
function restoreStageDraft(step) {
  const draft = stageDrafts[step];
  if (!draft) return;
  if (step === 'send' && draft['spend-budget']) $('#spend-budget').value = draft['spend-budget'];
  if (step === 'spec' && draft.spec && JSON.stringify(draft.spec) !== JSON.stringify(state.project?.spec || null)) { fillSpecForm(draft.spec); keepSpecDraft({ spec: draft.spec }); }
}
// Look at a stage: completed stages read-only, the active stage to work in.
// Future stages are unreachable.
function setView(key, { focus = true } = {}) {
  if (stageStateOf(key) === 'future') return;
  captureStageDraft();
  state.viewStage = key;
  state.lockedView = key !== activeStage();
  if (!state.lockedView) {
    state.step = stepForStage(key);
    if (key === 'send' || key === 'spend') renderSend();
    if (key === 'build') { renderTry(); renderGive(); }
  }
  announce(state.lockedView ? `${stageLabel(key)} completed stage, read-only` : stageLabel(key));
  renderHeader();
  renderStepper();
  placePrimary();
  renderThreadBox();
  renderLivingPost();
  renderThreadList();
  renderResearch();
  renderDebrief();
  if (focus) $('#living-title')?.focus();
}
function returnToActive() { setView(activeStage()); }
$('#locked-return').addEventListener('click', returnToActive);
$('#locked-continue').addEventListener('click', returnToActive);
$('#export-all').addEventListener('click', async () => {
  if (!state.projectId) return;
  try {
    await download(`/api/projects/${state.projectId}/export?format=zip&include=imports`, 'my-project.zip');
    announce("Exported everything, including what you attached. That didn't count against your budget.");
  } catch (error) { showError($('#thread-error'), error); }
});
// ------------------------------------------------------------------ the living post + one composer
// Each stage opens as one living post with the conversation underneath it and the same
// composer throughout. The old stage screens are collapsed under the hood; their handlers
// and engines are reused, never navigated as the primary experience. The composer routes
// by stage: See and Spec comments run the existing coaches; Spend and Build comments queue
// (running job untouched) and get a grounded discussion reply in-thread: discussion never
// builds or spends on a build, and a proposed plan revision applies only when the reader
// selects it and then authorizes a build/fix. A Build comment with a version ready is also
// a fix request approved in the post itself.
let threadBusy = false;
// The composer's always-visible summary: total spent, what is left, and the
// brought-in capacity, in one line. Every figure behind it (stage breakdown,
// denominators, pending amounts, token counts, reply-cost estimate, context
// notes) stays in the details panel one tap away; the summary is built from
// the same ledger and tally data, never a second source of truth.
let summaryMoney = '';
let summaryCapacity = '';
function renderComposerSummary() {
  const el = $('#thread-summary');
  if (el) el.textContent = [summaryMoney, summaryCapacity].filter(Boolean).join(' · ') || 'Costs and capacity';
}
// A discussed plan revision the reader selected to apply in their next authorization.
// Selecting builds and spends nothing; the build/fix authorization naming it is the act
// that applies it, and the server refuses an already-applied or stale proposal.
function threadRenderOpts() {
  return { money, lastSeenSeq: threadLastSeen, selectedProposalId: state.applyProposalEntryId || null,
    // Locked history is read-only: no proposal can be selected from a completed stage.
    readOnly: isLockedView(),
    onProposal: (id) => { if (isLockedView()) return; state.applyProposalEntryId = id; loadThread().catch(() => null); } };
}
let threadLastSeen = 0;
// One id per composer draft, reused if the send is retried after a network error so a queued
// comment the server already stored is not stored twice. Editing the draft starts a new id.
let threadDraft = null;
function renderThreadBox() {
  const box = $('#thread-box');
  box.hidden = !state.projectId || state.step === 'start';
  if (box.hidden) return;
  const active = activeStage();
  const locked = isLockedView();
  $('#locked-banner').hidden = !locked;
  $('#stage-state-line').textContent = locked ? '' : `ACTIVE STAGE \u00B7 ${stageLabel(active)}`;
  $('#stage-state-line').hidden = locked;
  if (locked) {
    $('#locked-return').textContent = `Return to ${stageLabel(active)}`;
    $('#locked-text').textContent = `\u{1F512} This stage is locked. Continue the conversation in ${stageLabel(active)}.`;
    $('#locked-continue').textContent = `Continue in ${stageLabel(active)}`;
  }
  $('#thread-composer').hidden = locked;
  $('#locked-section').hidden = !locked;
  $('#thread-send').textContent = sendLabel();
  const advance = advanceLabel(active);
  $('#thread-advance').textContent = advance;
  $('#thread-advance').hidden = !advance;
  $('#thread-input').placeholder = composerPlaceholder();
  const replyCost = state.thread?.replyCosts?.[active];
  $('#thread-reply-cost').textContent = replyCost
    ? `One AI reply: usually about ${money(replyCost.typicalMicros)} of your budget (estimate from ${replyCost.basis}, not a charge); one try never costs more than ${money(replyCost.maxMicros)}. The exact cost shows on the reply.`
    : '';
  // Attachments lock once Spend starts (the server refuses them there), so the
  // button says so instead of dead-ending.
  const attach = $('#thread-attach');
  attach.disabled = !['see', 'spec'].includes(active);
  attach.title = attach.disabled ? 'Attachments are locked once you move to Spend' : 'Attach';
  $('#thread-label').textContent = active === 'see' ? 'What would you like to make?'
    : active === 'spec' ? 'Comment on the specification'
      : active === 'spend' ? 'Ask before you spend' : 'Discuss the build';
}
// Only the viewed stage's conversation: locked history stays in its own stage.
function renderThreadList() {
  const list = $('#thread-list');
  if (!list) return;
  const entries = (state.thread?.entries || []).filter((e) => e.stage === viewStage());
  renderThread(document, list, entries, threadRenderOpts());
}
async function loadThread() {
  if (!state.projectId) return;
  const data = await api('GET', `/api/projects/${state.projectId}/thread`);
  state.thread = data;
  syncStageData(data);
  renderHeader();
  renderStepper();
  renderThreadBox();
  const t = data.tally;
  const tally = $('#thread-tally');
  tally.textContent = '';
  if (t) {
    const tallyChip = (text, className) => {
      const el = document.createElement('span');
      el.className = className ? `cost-chip ${className}` : 'cost-chip';
      el.textContent = text;
      return el;
    };
    tally.append(
      tallyChip(`Attached: ${t.count} of ${t.maxImports} files`),
      tallyChip(`${kb(t.remainingBytes)} left`),
    );
    if (data.queuedCount) {
      tally.appendChild(tallyChip(`${data.queuedCount} queued ${data.queuedCount === 1 ? 'comment' : 'comments'} will go into the next build`, 'cost-chip-queued'));
    }
    summaryCapacity = `${t.count}/${t.maxImports} files \u00B7 ${kb(t.remainingBytes)} left`
      + (data.queuedCount ? ` \u00B7 ${data.queuedCount} queued` : '');
    renderComposerSummary();
  }
  const manifest = data.contextManifest;
  const contextParts = [];
  if (data.assessmentState?.message && data.assessmentState.status !== 'none') contextParts.push(data.assessmentState.message);
  if (manifest && manifest.omitted.length) contextParts.push(`The AI gets ${manifest.included.length} of the things here. ${manifest.omitted.length} did not fit and ${manifest.omitted.length === 1 ? 'was' : 'were'} left out whole, never cut silently.`);
  $('#thread-context').textContent = contextParts.join(' ');
  if (data.assessmentState?.status === 'assessing') watchAssessment();
  if (data.budget) renderCosts(data.budget);
  renderProgress(data.progress || null);
  if (data.progress) watchProgress();
  renderThreadList();
  const all = data.entries || [];
  threadLastSeen = all.length ? all[all.length - 1].seq : 0;
  placePrimary();
  renderLivingPost();
  renderResearch();
  renderDebrief();
}
// Reader words for job kinds: the raw kind ('quest_coach') never reaches the screen.
const KIND_WORDS = { agent_build: 'Best build', build: 'Build', fix: 'Fix', recheck: 'Recheck',
  quest_coach: 'Coach', spec_turn: 'Coach', quest_extract: 'Turning it into your plan',
  see_assist: 'See help', spec_revise: 'Plan revision', search: 'Search',
  import_assess: 'Reading what you brought', discuss: 'Reply' };
function renderProgress(progress) {
  const el = $('#thread-progress');
  if (!el) return;
  if (!progress) { el.hidden = true; el.textContent = ''; return; }
  const last = progress.events?.[progress.events.length - 1];
  el.hidden = false;
  el.textContent = `Progress: ${KIND_WORDS[progress.kind] || 'Work'} is ${STATUS_WORDS[progress.status] || progress.status}.`
    + (last ? ` Latest step: ${FORUM_EVENT[last.kind] || 'Step'}: ${last.text}` : '');
}
let progressWatch = null;
// Build progress is polled only while this tab is visible (poll.mjs). Hiding the tab ends the poll; coming back
// reloads the thread, and loadThread starts a fresh watch if the build is still running.
function watchProgress() {
  if (progressWatch || !state.projectId || document.visibilityState === 'hidden') return;
  const projectId = state.projectId;
  const deadline = Date.now() + 15 * 60_000;
  const handle = visiblePoll({
    isHidden: () => document.visibilityState === 'hidden',
    firstDelay: 5000,
    onEnd: () => { if (progressWatch === handle) progressWatch = null; },
    step: async () => {
      if (state.projectId !== projectId || Date.now() > deadline) return null;
      try {
        const data = await api('GET', `/api/projects/${projectId}/thread`);
        if (data.progress) {
          state.thread = data;
          syncStageData(data);
          showEvents(data.progress.events);
          renderProgress(data.progress);
          if (data.budget) renderCosts(data.budget);
          renderThreadList();
          renderLivingPost();
          return 5000;
        }
      } catch { return 8000; }
      if (progressWatch === handle) progressWatch = null;
      renderProgress(null);
      try { showEvents((await api('GET', `/api/projects/${projectId}/status`)).events); } catch {}
      await refreshProject().catch(() => null);
      await loadThread().catch(() => null);
      if (activeStage() === 'build') { renderTry(); renderGive(); }
      if (activeStage() === 'spend') renderSend();
      renderLivingPost();
      showStageBudget();
      return null;
    },
  });
  if (handle.active) progressWatch = handle;
}
let assessWatch = null;
function watchAssessment() {
  if (assessWatch || !state.projectId) return;
  const projectId = state.projectId;
  const deadline = Date.now() + 120_000;
  const tick = async () => {
    if (state.projectId !== projectId || Date.now() > deadline) { assessWatch = null; return; }
    try {
      const data = await api('GET', `/api/projects/${projectId}/thread`);
      if (data.assessmentState?.status === 'assessing') { assessWatch = setTimeout(tick, 2000); return; }
    } catch { assessWatch = setTimeout(tick, 4000); return; }
    assessWatch = null;
    await refreshProject().catch(() => null);
    await loadThread().catch(() => null);
    await renderImports().catch(() => null);
    showStageBudget();
    await loadQuestCoach().catch(() => {});
    renderLivingPost();
  };
  assessWatch = setTimeout(tick, 1500);
}
// Research from the composer: in See/Spec the words are a bounded search query;
// in Spend/Build the same button posts them as a discussion question instead.
// A natural "search for ..." in See/Spec routes the same way. Results are
// labeled as found-by-search, unchecked, and rendered with textContent only.
state.searchResults = {};
async function fetchSearch(stage) {
  if (!pid() || !['see', 'spec'].includes(stage)) return null;
  try {
    const data = await api('GET', `/api/projects/${pid()}/search?stage=${stage}`);
    state.searchResults[stage] = data;
    return data;
  } catch { return null; }
}
function renderResearch() {
  const box = $('#research-results');
  if (!box) return;
  const stage = viewStage();
  const data = state.searchResults[stage];
  box.textContent = '';
  if (!['see', 'spec'].includes(stage) || !data?.results?.length) { box.hidden = true; return; }
  box.hidden = false;
  const head = document.createElement('p');
  head.className = 'research-label';
  head.textContent = 'Found by search. Nobody has checked it.';
  box.appendChild(head);
  const list = document.createElement('ol');
  list.className = 'search-results';
  for (const s of data.results) {
    const li = document.createElement('li');
    const q = document.createElement('p'); q.textContent = `You searched: ${s.query}`; li.appendChild(q);
    const ul = document.createElement('ul');
    if (!s.results.length) { const none = document.createElement('li'); none.textContent = 'Nothing found.'; ul.appendChild(none); }
    for (const r of s.results) {
      const item = document.createElement('li');
      const title = document.createElement('strong'); title.textContent = r.title;
      const meta = document.createElement('span'); meta.textContent = ` (${r.source}${r.license ? `, ${r.license}` : ''}) `;
      const url = document.createElement('code'); url.textContent = r.url;
      const snippet = document.createElement('p'); snippet.textContent = r.snippet;
      item.append(title, meta, url, snippet);
      ul.appendChild(item);
    }
    li.appendChild(ul);
    list.appendChild(li);
  }
  box.appendChild(list);
  const used = document.createElement('p');
  used.className = 'hint';
  used.textContent = data.connected
    ? `${data.used} of ${data.max} searches used in ${stageLabel(stage)}. Each one that runs is a flat ${money(data.chargeMicros ?? 2000)} charge; a failed search costs nothing.`
    : "Search isn't connected here, so nothing gets checked.";
  box.appendChild(used);
}
async function runResearch(query) {
  if (isLockedView()) return; // new steering belongs only to the active stage
  const err = $('#thread-error');
  const note = $('#thread-note');
  clearError(err); note.hidden = true;
  const stage = activeStage();
  const text = String(query || '').trim();
  if (!['see', 'spec'].includes(stage)) {
    // Spend/Build: research is a discussion question in the conversation.
    if (!text) { note.textContent = 'Type your question first, then press research and it posts as a discussion question here.'; note.hidden = false; $('#thread-input').focus(); return; }
    return sendThreadComment();
  }
  if (text.length < 3) { note.textContent = 'Type what to search for first (at least 3 characters), then press research.'; note.hidden = false; $('#thread-input').focus(); return; }
  if (text.length > 200) return showError(err, 'Keep a search under 200 characters. Shorten it, or Post it as a comment instead.');
  if (!screenText(text).ok) return showError(err, 'That looks like private information. Keep private stuff private. Use a nickname or make up the details.');
  if (threadBusy) return;
  threadBusy = true;
  $('#thread-research').disabled = true;
  try {
    const status = await runHelper(`/api/projects/${pid()}/search`, { stage, query: text });
    if (status.status === 'done' && status.result && status.result.n === null) {
      note.textContent = "Search isn't connected here, so nothing was checked and nothing was charged.";
      note.hidden = false;
    } else if (status.status !== 'done') {
      showError(err, status.message || "Search didn't answer.");
    } else {
      $('#thread-input').value = '';
      updateLimitNote($('#thread-input'));
      announce('Search results are under the conversation, labeled as unchecked.');
    }
    await fetchSearch(stage);
  } catch (error) { showError(err, error); }
  finally {
    threadBusy = false;
    $('#thread-research').disabled = false;
    await loadThread().catch(() => null);
    showStageBudget();
  }
}
$('#thread-research').addEventListener('click', () => runResearch($('#thread-input').value));

async function sendThreadComment() {
  if (isLockedView()) return; // completed stages are read-only history
  const err = $('#thread-error');
  const note = $('#thread-note');
  clearError(err); note.hidden = true;
  const input = $('#thread-input');
  const message = input.value.trim();
  if (!message || threadBusy || !state.projectId) return;
  const stage = activeStage();
  // "search for ..." in See/Spec is research, not a comment.
  const searchMatch = ['see', 'spec'].includes(stage) && /^search(?:\s+for)?\s*[:\-]?\s+(.+)$/is.exec(message);
  if (searchMatch) return runResearch(searchMatch[1].trim());
  threadBusy = true;
  $('#thread-send').disabled = true;
  try {
    if (!threadDraft || threadDraft.message !== message || threadDraft.stage !== stage) {
      threadDraft = { message, stage, clientId: `draft-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}` };
    }
    const result = await api('POST', `/api/projects/${state.projectId}/thread/comment`, { message, stage, clientId: threadDraft.clientId });
    threadDraft = null;
    input.value = '';
    updateLimitNote(input);
    if (result.jobId) {
      const status = await pollUntilDone({ deadlineMs: 5 * 60_000 });
      // Timed out waiting, not failed: put the words back so posting again nudges the same
      // turn (the server re-enqueues a still-queued job) instead of losing the message.
      if (status.status === 'timeout' && !input.value) { input.value = message; updateLimitNote(input); }
      if (status.status !== 'done') showError(err, status.message || "Well, that didn't work. Let's see if we can figure out why.");
      if (result.note) { note.textContent = result.note; note.hidden = false; announce(result.note); }
      await refreshProject();
      await loadQuestCoach().catch(() => {});
    } else if (result.note) {
      note.textContent = result.note.replace('on the Try screen', 'in the post above');
      note.hidden = false;
      announce(note.textContent);
    }
    await loadThread();
    // A Build question is answered, not queued, so it must not arm the fix approval:
    // only a comment that stayed queued (a change) becomes the fix request.
    const posted = result.entry?.id
      ? (state.thread?.entries || []).find((e) => e.id === result.entry.id) : null;
    const discussedOnly = posted?.queueStatus === 'discussed';
    if ((result.action === 'fix' || result.fixRequest) && !discussedOnly) {
      state.pendingFix = message;
      renderLivingPost();
      $('#fix-approve')?.focus();
    } else {
      $('#thread-input').focus();
    }
  } catch (error) {
    showError(err, error);
    if (error.status === 409 && error.data?.error === 'stage_locked') {
      await loadThread().catch(() => null);
      note.textContent = `That stage is locked now. Continue the conversation in ${stageLabel(activeStage())}.`;
      note.hidden = false;
    }
  }
  finally { threadBusy = false; $('#thread-send').disabled = false; showStageBudget(); }
}
$('#thread-send').addEventListener('click', sendThreadComment);
// Progressive disclosure: the summary line is the toggle for every detailed
// figure. Opening it never moves focus or spends anything.
$('#thread-details-toggle').addEventListener('click', () => {
  const toggle = $('#thread-details-toggle');
  const details = $('#thread-details');
  const open = details.hidden;
  details.hidden = !open;
  toggle.setAttribute('aria-expanded', String(open));
});
$('#thread-input').addEventListener('keydown', (event) => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); sendThreadComment(); } });
// Attach uses the import flow (extraction, tally and auto-assess) with the
// active stage named, so the attachment lands in that stage's conversation.
$('#thread-attach').addEventListener('click', () => { if (!isLockedView()) $('#import-file').click(); });
// Paste: a file uploads; long text (>2000 characters) imports whole as an
// attachment instead of being truncated into the comment box.
$('#thread-input').addEventListener('paste', (event) => {
  const file = event.clipboardData?.files?.[0];
  const text = event.clipboardData?.getData('text') || '';
  if (!['see', 'spec'].includes(activeStage())) {
    if (file || text.length > 2000) {
      event.preventDefault();
      const note = $('#thread-note');
      note.textContent = 'Attachments are locked once you move to Spend. Shorten that to a comment, or discuss it here and it queues for the next build.';
      note.hidden = false;
    }
    return;
  }
  if (file) { event.preventDefault(); uploadFile(file); return; }
  if (text.length > 2000) { event.preventDefault(); importPastedText(text); }
});
async function importPastedText(text) {
  const err = $('#thread-error');
  clearError(err);
  try {
    const imp = await api('POST', `/api/projects/${pid()}/imports`, { source: 'pasted text', kind: 'notes', text, stage: activeStage() });
    const note = $('#thread-note');
    note.textContent = imp.trimmed ? imp.trimmedNote : `Brought in your pasted text whole as an attachment (${kb(imp.keptBytes ?? imp.bytes)}), in ${stageLabel(activeStage())}.`;
    note.hidden = false;
    announce(note.textContent);
  } catch (error) {
    showError(err, error);
    if (error.status === 409 && error.data?.error === 'stage_locked') await loadThread().catch(() => null);
  }
  await renderImports().catch(() => null);
  await loadThread().catch(() => null);
  showStageBudget();
}
// The advance button: Spec it! and Send it! move the active stage forward on the
// server (POST /thread/advance, sequential; the server refuses without context or
// a complete specification). Spend it! IS the explicit authorization: it submits
// the Spend form in the post. Build has no advance; sharing is in the post.
$('#thread-advance').addEventListener('click', async () => {
  if (isLockedView()) return; // advancing is an active-stage act only
  captureStageDraft();
  const stage = activeStage();
  const note = $('#thread-note');
  const err = $('#thread-error');
  clearError(err); note.hidden = true;
  if (stage === 'spend') {
    const form = $('form[data-spend]');
    if (form.requestSubmit) form.requestSubmit(); else form.dispatchEvent(new Event('submit', { cancelable: true }));
    return;
  }
  if (stage !== 'see' && stage !== 'spec') return;
  const to = stage === 'see' ? 'spec' : 'spend';
  // Words still in the composer are posted first, so advancing never drops them.
  if ($('#thread-input').value.trim()) {
    await sendThreadComment();
    if ($('#thread-input').value.trim()) return; // the post failed; its error is showing
  }
  try {
    if (stage === 'spec' && state.specFormDirty) await saveSpec();
    await api('POST', `/api/projects/${state.projectId}/thread/advance`, { to });
    await refreshProject().catch(() => null);
    await loadThread().catch(() => null);
    if (viewStage() !== to || activeStage() !== to) go(stepForStage(to));
    if (to === 'spend') showSendPage({ focus: false });
    announce(`${stageLabel(to)} is now the active stage.`);
    $('#living-title')?.focus();
  } catch (error) {
    if (error.status === 404) return advanceFallback(stage, note, err);
    showError(err, error);
    await loadThread().catch(() => null);
    if (stage === 'spec') {
      await refreshProject().catch(() => null);
      const missing = (state.project?.specProblems || []).join(', ');
      if (missing) {
        note.textContent = `The specification is missing something (${missing}). Comment below and the AI will fill it in with you, or press Edit specification in the post. Nothing has been spent.`;
        note.hidden = false;
      }
    }
  } finally { showStageBudget(); }
});
// Until the advance endpoint is live, moving on keeps the old client-side path:
// finish the See conversation into context, or check the plan is complete.
async function advanceFallback(stage, note, err) {
  if (stage === 'see') {
    if (state.coach?.canFinish && !state.coach?.done) {
      const ok = await finishCoach();
      if (!ok) return;
    }
    const hasContext = Boolean(state.project?.spec?.title || state.coach?.done
      || (state.thread?.tally?.count || 0) > 0 || (state.thread?.entries || []).length > 0
      || (state.project?.see?.answers || []).some(Boolean));
    if (!hasContext) {
      note.textContent = 'Tell me a little first, in your own words above, or attach what you already have. Then we will turn it into a plan together.';
      note.hidden = false;
      $('#thread-input').focus();
      return;
    }
    await refreshProject().catch(() => null);
    return go('spec');
  }
  try {
    if (state.specFormDirty) await saveSpec();
    await refreshProject().catch(() => null);
    if (!state.project?.specComplete) {
      const missing = (state.project?.specProblems || []).join(', ');
      note.textContent = `The specification is missing something (${missing || 'a part is empty'}). Comment below and the AI will fill it in with you, or press Edit specification in the post. Nothing has been spent.`;
      note.hidden = false;
      $('#thread-input').focus();
      return;
    }
    return showSendPage();
  } catch (error) { return showError(err, error); }
}

// ------------------------------------------------------------------ the living post
// Dedupe (Dec 11 usability round), presentation only: the Spend form no longer repeats
// the post's spec summary or queued list, the Build post no longer repeats the queued
// list the plan and thread already carry, revision entries collapse their full text
// (the post is the current text), and a proposal no longer repeats the reply cost.
// The context packet, discussion grounding and ledger are unchanged by all of this.
// One post per stage, rendered from the project's real state with textContent only.
// See invites the reader's own words and shows what is established. Spec is the plan
// itself, already written, with assumptions, open questions and changed lines marked.
// Spend is what we are building plus the model choice, estimate and authorization.
// Build is the coding agent's plan, its progress, the preview and the fix approval.
// Primary controls are the existing nodes moved into the post, handlers and all; the
// The playable result leads the Build post and the share surface (Dec 11 usability
// round): gift-stage goes in the play slot above the post body, everything else
// (status, actions, fix approval, checks, share controls) follows in the slot below.
// No extra navigation: trying, commenting and sharing all stay in this one post.
// Primary controls are existing nodes moved into the active stage's post,
// handlers and all. A locked (completed) stage gets none of them: its post and
// conversation are read-only history. The playable gift leads the Build post.
const PRIMARY_NODES = {
  see: [],
  spec: ['spec-edit-panel'],
  spend: ['send-status', 'send-events', 'send-slow', 'send-offline', 'send-failed', 'spend'],
  build: ['gift-stage', 'gift-note', 'try-pending', 'build-status', 'try-actions', 'checks', 'fix-card', 'share-before', 'share-after', 'send-status', 'send-events', 'send-slow', 'send-offline', 'send-failed', 'recheck-slow'],
};
const PLAY_NODES = new Set(['gift-stage', 'gift-note']);
const nodeHomes = new Map();
function canRetryFirstBuild() {
  const project = state.project;
  return viewStage() === 'build' && !isLockedView() && !project?.currentVersion
    && ['build', 'agent_build'].includes(project?.job?.kind)
    && ['failed', 'blocked', 'safety_rule', 'resting'].includes(project.job.status);
}
function placePrimary() {
  const slot = $('#living-slot');
  const play = $('#living-play');
  if (!slot || !play) return;
  const retryFirstBuild = canRetryFirstBuild();
  const wanted = isLockedView() ? [] : [...(PRIMARY_NODES[viewStage()] || [])];
  if (retryFirstBuild) wanted.push('spend');
  $('#spend-send').hidden = !retryFirstBuild;
  $('#spend-instruction').hidden = retryFirstBuild;
  $('#retry-spend-instruction').hidden = !retryFirstBuild;
  for (const [id, home] of nodeHomes) {
    if (wanted.includes(id)) continue;
    const el = document.getElementById(id);
    if (el && (el.parentElement === slot || el.parentElement === play)) home.parent.insertBefore(el, home.next);
  }
  for (const id of wanted) {
    const el = document.getElementById(id);
    if (!el) continue;
    const target = PLAY_NODES.has(id) ? play : slot;
    if (!nodeHomes.has(id)) nodeHomes.set(id, { parent: el.parentElement, next: el.nextSibling });
    if (el.parentElement !== target) {
      if (id === 'gift-stage') giftLoads = 0; // moving the frame reloads the gift; that is not it navigating
      target.appendChild(el);
    }
  }
  if (viewStage() !== 'spec' || isLockedView()) {
    const panel = $('#spec-edit-panel');
    if (panel) panel.hidden = true;
    state.specEditing = false;
  }
}
function livingEl(tag, text, className) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined && text !== null) el.textContent = text;
  return el;
}
function livingList(body, heading, items, className) {
  if (!items.length) return;
  body.appendChild(livingEl('h3', heading, `section-heading ${className || ''}`));
  const ul = livingEl('ul', null, className);
  for (const item of items) ul.appendChild(livingEl('li', item));
  body.appendChild(ul);
}
// Every living post shows its sections, always, with honest empty text instead
// of quietly omitting what is assumed or still open.
function livingSection(body, heading, items, className, emptyText) {
  body.appendChild(livingEl('h3', heading, `section-heading ${className}`));
  if (!items.length) { body.appendChild(livingEl('p', emptyText, 'section-empty')); return; }
  const ul = livingEl('ul', null, className);
  for (const item of items) ul.appendChild(livingEl('li', item));
  body.appendChild(ul);
}
// Sections for a stage: the latest AI entry's meta.sections when the server
// sends them, falling back per list to the coach context already on the page.
// Spend and Build rarely write their own sections. They used to fall back to the See it! coach lists, so a question
// the plan had since answered still showed as open on Spend (Dec 16). They now inherit the latest later-stage sections.
const SECTION_FALLBACK = { see: ['see'], spec: ['spec'], spend: ['spend', 'spec'], build: ['build', 'spend', 'spec'] };
function sectionsFor(stage) {
  const lists = contextLists();
  let sec = {};
  for (const st of SECTION_FALLBACK[stage] || [stage]) {
    const entries = (state.thread?.entries || []).filter((e) => e.stage === st && e.meta?.sections);
    if (entries.length) { sec = entries[entries.length - 1].meta.sections; break; }
  }
  const clean = (v) => (Array.isArray(v) ? v.map((t) => String(t ?? '').trim()).filter(Boolean) : []);
  return {
    established: clean(sec.established).length ? clean(sec.established) : lists.confirmed,
    assumptions: clean(sec.assumptions).length ? clean(sec.assumptions) : lists.assumptions,
    // A post that listed its open questions, even as none, is the answer; the coach list is only for posts that didn't.
    openQuestions: Array.isArray(sec.openQuestions) ? clean(sec.openQuestions) : lists.open,
  };
}
function postSections(body, stage, { established = false } = {}) {
  const sec = sectionsFor(stage);
  if (established) livingSection(body, 'Established requirements', sec.established, 'list-established', 'Nothing established yet. Say what you would like to make, or attach what you already have.');
  livingSection(body, 'Assumptions', sec.assumptions, 'list-assumptions', 'No assumptions right now. If the AI is unsure about something, it will say so here instead of guessing quietly.');
  livingSection(body, 'Open questions', sec.openQuestions, 'list-open', 'No open questions right now.');
}
// What is established, assumed and still open, from the coach sidebar and the
// assessment of what the reader brought. One list each, duplicates removed.
function contextLists() {
  const side = state.coach?.sidebar || {};
  const assessment = state.coach?.assessment || null;
  const uniq = (items) => [...new Set(items.map((t) => String(t || '').trim()).filter(Boolean))];
  // The sidebar already folds the assessment in. Identical established values are
  // grouped under their labels once, so the post acknowledges without repeating.
  const byValue = new Map();
  for (const i of side.confirmed || []) {
    const value = String(i.value || '').trim();
    if (!value) continue;
    if (!byValue.has(value)) byValue.set(value, []);
    byValue.get(value).push(i.label);
  }
  return {
    confirmed: [...byValue.entries()].map(([value, labels]) => `${labels.join(', ')}: ${value}`),
    assumptions: uniq((side.assumptions || []).filter((a) => a.status === 'open').map((a) => a.text)),
    open: uniq([
      ...(side.unanswered || []).map((a) => a.question),
      ...(assessment?.conflicts || []).map((c) => `Two things you brought disagree about ${c.topic}. Which is right?`),
    ]),
  };
}
// Lines the latest plan revision added, so the post can mark what just changed.
function changedSpecLines() {
  const revisions = (state.thread?.entries || []).filter((e) => e.kind === 'revision' && e.stage === 'spec');
  if (revisions.length < 2) return new Set();
  const latest = revisions[revisions.length - 1];
  const previous = revisions[revisions.length - 2];
  return new Set(lineDiff(previous.body, latest.body).filter((l) => l.kind === 'added').map((l) => l.line));
}
const TIER_WORDS = {
  fast: 'Fast. Quicker and lighter, and it usually uses less of the budget.',
  best: 'Best. A coding agent builds a few files, runs its own checks and fixes them. Slower, and it uses more of the free budget.',
};
// Fast and Best are two different engines, so they read as two different cards
// (Dec 11 visual round): a serif name, a mono character line, then the same
// honest description the radio label always carried. Presentation only: the
// radios, their names, values and handlers are untouched, and the label text
// is rebuilt with textContent from the words already in the page.
const ENGINE_META = {
  fast: 'Quick sketch \u00B7 about a minute',
  best: 'Coding agent \u00B7 several minutes',
};
function dressEngineCards() {
  for (const label of $$('form[data-spend] fieldset label, .fix-tier label')) {
    const input = label.querySelector('input[type="radio"]');
    if (!input || label.dataset.dressed) continue;
    const words = TIER_WORDS[input.value] || label.textContent.trim();
    const dot = words.indexOf('. ');
    label.dataset.dressed = 'true';
    label.dataset.engine = input.value;
    label.classList.add('engine-card');
    label.textContent = '';
    const body = livingEl('span', null, 'engine-body');
    body.appendChild(livingEl('span', dot > 0 ? words.slice(0, dot) : words, 'engine-name'));
    if (ENGINE_META[input.value]) body.appendChild(livingEl('span', ENGINE_META[input.value], 'engine-meta'));
    if (dot > 0) body.appendChild(livingEl('span', words.slice(dot + 2), 'engine-desc'));
    label.append(input, body);
  }
}
dressEngineCards();
function estimateLine(tierValue) {
  const tiers = state.send?.tiers;
  const est = state.thread?.estimate;
  const typical = tiers?.[tierValue]?.typicalMicros
    ?? (tierValue === 'fast' && est?.fastTypicalMicros ? est.fastTypicalMicros : state.config?.expected?.[tierValue]);
  const basis = tierValue === 'fast' && est
    ? `based on ${est.basis} (${kb(est.packetBytes)} of context)`
    : "the server's typical figure for that choice";
  const time = tierValue === 'best' ? 'usually several minutes' : 'usually a minute or so';
  return typical === undefined || typical === null
    ? `Estimate, not a charge: the figure for ${tierValue === 'best' ? 'Best' : 'Fast'} loads with your budget below. Time: ${time}.`
    : `Estimate, not a charge: a typical ${tierValue === 'best' ? 'Best' : 'Fast'} try uses about ${money(typical)} (${basis}) and takes ${time}. The budget you set is the most a try can use, and it stops before going over.`;
}
function renderLivingPost() {
  const post = $('#living-post');
  if (!post || !state.projectId || state.step === 'start') return;
  const stage = viewStage();
  const locked = isLockedView();
  const project = state.project || {};
  const spec = project.spec || {};
  post.dataset.stage = stage;
  post.dataset.locked = locked ? 'true' : 'false';
  const body = $('#living-body');
  body.textContent = '';
  body.className = 'living-body';
  const kicker = $('#living-kicker');
  const title = $('#living-title');
  if (stage === 'see') {
    kicker.textContent = 'ORIGINAL VISION';
    title.textContent = spec.title || 'What would you like to make?';
    const entries = (state.thread?.entries || []).filter((e) => e.stage === 'see');
    // The original vision is the reader's first See entry: a 'post' when the coach
    // recorded it, a 'comment' on later paths. Either way it opens the See post.
    const firstYou = entries.find((e) => e.author === 'you' && (e.kind === 'post' || e.kind === 'comment'));
    const answers = (project.see?.answers || []).filter(Boolean);
    if (firstYou || answers.length) {
      body.appendChild(livingEl('p', 'You', 'post-author'));
      body.appendChild(livingEl('p', firstYou ? firstYou.body : answers.join(' ')));
    } else {
      body.appendChild(livingEl('p', 'Say it in your own words in the comment box, talk instead of typing, paste something long, or attach what you already have. The AI replies in the conversation below. First names only.'));
      if (state.coach?.opener) body.appendChild(livingEl('p', state.coach.opener));
    }
    const attachments = entries.filter((e) => e.kind === 'attachment' || e.meta?.importId);
    for (const a of attachments) {
      body.appendChild(livingEl('p', `\u{1F4CE} ${a.meta?.fileName || a.meta?.source || 'Attachment'} \u2713`, 'thread-attach'));
    }
    postSections(body, 'see', { established: true });
    if (!locked && state.coach?.done) body.appendChild(livingEl('p', 'We are ready to move forward. Press Spec it! below and the specification post will already be written from this conversation.', 'living-ready'));
    else if (!locked && state.coach?.canFinish) body.appendChild(livingEl('p', 'That is enough to write the specification whenever you are ready. Keep commenting to add more, or press Spec it! below.', 'living-ready'));
  } else if (stage === 'spec') {
    const rev = Math.max(1, Number(state.thread?.specRev || 0)
      || Math.max(0, ...(state.thread?.entries || []).filter((e) => e.kind === 'revision').map((e) => Number(e.specRev || 0))));
    kicker.textContent = `LIVING SPECIFICATION \u00B7 V${rev}`;
    title.textContent = spec.title || 'Your specification so far';
    if (spec.title || (spec.behaviors || []).length) {
      const summary = [spec.for_whom && `For ${noStop(spec.for_whom)}.`, spec.moment && `The moment: ${noStop(spec.moment)}.`, spec.look && `How it should look: ${noStop(spec.look)}.`].filter(Boolean).join(' ');
      if (summary) body.appendChild(livingEl('p', summary));
      if (!locked) {
        const edit = livingEl('button', state.specEditing ? 'Close specification editor' : 'Edit specification', 'edit-spec');
        edit.type = 'button';
        edit.setAttribute('aria-expanded', String(Boolean(state.specEditing)));
        edit.addEventListener('click', () => {
          state.specEditing = !state.specEditing;
          const panel = $('#spec-edit-panel');
          if (state.specEditing && !state.specFormDirty) fillSpecForm(state.project?.spec || {});
          if (panel) panel.hidden = !state.specEditing;
          renderLivingPost();
          if (state.specEditing) $('#spec-title-input')?.focus();
        });
        body.appendChild(edit);
      }
      const changed = changedSpecLines();
      body.appendChild(livingEl('h3', 'Requirements', 'section-heading'));
      const reqs = (spec.behaviors || []).filter((b) => b.when || b.then);
      if (!reqs.length) body.appendChild(livingEl('p', 'No requirements yet. Comment below and the AI will draft them with you.', 'section-empty'));
      else {
        const ul = livingEl('ul', null, 'list-requirements');
        for (const b of reqs) {
          const li = livingEl('li', whenThen(b, spec));
          if (changed.has(`When ${b.when || ''} -> ${b.then || ''} (${b.id || 'b?'})`)) {
            li.className = 'changed';
            li.appendChild(livingEl('span', 'Changed', 'changed-badge'));
          }
          ul.appendChild(li);
        }
        body.appendChild(ul);
      }
      if (spec.words_to_include?.length) body.appendChild(livingEl('p', `Words to include: ${spec.words_to_include.join(' / ')}`));
      if (spec.out_of_scope?.length) body.appendChild(livingEl('p', `Leave out: ${spec.out_of_scope.join(' / ')}`));
      body.appendChild(livingEl('p', 'Rules this build follows: one page, works offline, can\'t connect to other websites, saves nothing, no logins, no uploads.', 'hint'));
    } else {
      body.appendChild(livingEl('p', 'Your specification will appear here, written from the conversation. Comment below with what you would like to make, or attach what you already have, and the AI will draft it in this post.'));
      body.appendChild(livingEl('h3', 'Requirements', 'section-heading'));
      body.appendChild(livingEl('p', 'No requirements yet.', 'section-empty'));
    }
    postSections(body, 'spec');
    if (!locked) body.appendChild(livingEl('p', project.specComplete
      ? 'When this looks right, press On to Spend it! below. Nothing is spent by moving on.'
      : 'The specification is not complete yet. Comment below and the AI will fill in the missing parts with you.', 'living-ready'));
  } else if (stage === 'spend') {
    kicker.textContent = 'SPECIFICATION READY FOR BUILD';
    title.textContent = spec.title || 'Ready to build?';
    const summary = [spec.for_whom && `For ${noStop(spec.for_whom)}.`, spec.moment && `The moment: ${noStop(spec.moment)}.`, spec.look && `How it should look: ${noStop(spec.look)}.`].filter(Boolean).join(' ');
    if (summary) body.appendChild(livingEl('p', summary));
    if (!locked) {
      body.appendChild(livingEl('p', 'Pick Fast or Best, set the most one try can use, then press Spend it! by the comment box. Nothing spends on the build until you press it.'));
      body.appendChild(livingEl('h3', 'Engine selection and estimates', 'section-heading'));
      document.querySelector('#living-estimate')?.remove();
      const estimate = livingEl('p', estimateLine(spendTier()), 'living-ready');
      estimate.id = 'living-estimate';
      estimate.setAttribute('data-money', '');
      const spendFieldset = document.querySelector('form[data-spend] fieldset');
      if (spendFieldset) spendFieldset.insertAdjacentElement('afterend', estimate);
      else body.appendChild(estimate);
      const queued = state.thread?.queued || state.send?.queued || [];
      if (queued.length) livingList(body, 'Queued comments the next build will apply', queued.map((c) => `"${c.body}"${c.queueStatus === 'deferred' ? ' (deferred from the last build; still queued)' : ''}`), 'list-queued');
      if (state.applyProposalEntryId) {
        body.appendChild(livingEl('p', 'You selected a discussed plan revision: pressing Spend it! applies it as the plan for this build. Discussing it spent nothing on the build.', 'living-ready'));
      }
      body.appendChild(livingEl('p', 'The AI gets your specification and what you attached. It can only change this one gift page, never your device, files, or other projects. Not sure about Fast, Best or the estimate? Ask in the conversation below; asking spends nothing on the build itself, and the reply has its own small cost, shown by the comment box before you send.', 'hint'));
    }
    postSections(body, 'spend');
  } else {
    const planEntry = state.thread?.buildPlan?.text ? { body: state.thread.buildPlan.text, proposed: state.thread.buildPlan.proposed, proposalSummary: state.thread.buildPlan.proposalSummary } : null;
    const progress = state.thread?.progress;
    kicker.textContent = 'ACTUAL BUILD PLAN';
    title.textContent = spec.title || 'Your build';
    if (project.currentVersion && !progress) {
      body.appendChild(livingEl('p', `Version ${project.currentVersion} is ready at the top of this post, exactly as the person you share it with will see it. Try it yourself: looking right and working right are not the same thing. Comment below to request a change, or share it when you are happy.`, 'living-ready'));
    }
    if (planEntry) {
      body.appendChild(livingEl('p', planEntry.proposed
        ? 'A proposed revision of the implementation plan, from our discussion. It is not the plan yet: select it in the conversation and authorize a build to apply it.'
        : "The coding agent's actual implementation plan, the same text it builds from, including every queued comment it applies or defers. Ask about it below; discussing it never starts or changes a build."));
      if (planEntry.proposed && planEntry.proposalSummary?.what) {
        body.appendChild(livingEl('p', `What would change: ${planEntry.proposalSummary.what}`, 'proposal-what'));
        if (planEntry.proposalSummary.why) body.appendChild(livingEl('p', `Why: ${planEntry.proposalSummary.why}`, 'proposal-why'));
        const details = livingEl('details', null, 'proposal-plan');
        details.appendChild(livingEl('summary', 'The full proposed plan (technical)'));
        details.appendChild(livingEl('p', planEntry.body, 'living-plan'));
        body.appendChild(details);
      } else if (project.currentVersion && !progress) {
        const details = livingEl('details', null, 'build-plan-details');
        details.appendChild(livingEl('summary', 'The build plan it was built from (technical)'));
        details.appendChild(livingEl('p', planEntry.body, 'living-plan'));
        body.appendChild(details);
      } else {
        body.appendChild(livingEl('p', planEntry.body, 'living-plan'));
      }
    } else {
      body.appendChild(livingEl('p', 'When the plan is written, the coding agent\u2019s actual implementation plan appears in this post, including every queued comment it will apply or defer.'));
    }
    if (state.applyProposalEntryId) {
      body.appendChild(livingEl('p', 'You selected a discussed plan revision: your next build or fix authorization will apply it. Nothing has built or spent yet.', 'living-ready'));
    }
    if (progress) {
      body.appendChild(livingEl('p', `Progress: ${progress.kind === 'agent_build' ? 'Best build' : 'Build'} is ${STATUS_WORDS[progress.status] || progress.status}. Comment below while it runs: you get a reply here, your comment queues for the next build, and the running build never changes.`));
      const events = progress.events || [];
      if (events.length) livingList(body, 'Latest steps from the agent', events.slice(-8).map((e) => `${FORUM_EVENT[e.kind] || 'Step'}: ${e.text}`), 'agent-steps');
    }
    postSections(body, 'build');
  }
  renderFixCard();
}
// The fix approval lives in the Build post: a tier picker that is always on screen
// when a version is ready (a Best version can only be fixed with Best, and says so),
// the estimate for the chosen tier, and one deliberate approve button once the reader
// has commented what to change. No dead end, and nothing spends before approval.
function fixTier() {
  return $('input[name="fix-tier"]:checked')?.value || (state.project?.bundle ? 'best' : 'fast');
}
function reviewedPlan() {
  const p = state.project;
  if (!p?.specHash || !Number.isInteger(p.specRev) || p.id !== state.projectId) {
    throw new Error('Reload and review the latest plan before approving.');
  }
  return { expectedSpecHash: p.specHash, expectedSpecRev: p.specRev };
}
function fixBudget() {
  const tiers = state.send?.tiers;
  return fixTier() === 'best' ? tiers?.best?.maxMicros : tiers?.fast?.minFixMicros;
}
// The tier figures live on the Spend data (GET /send), which only the Spend
// stage used to load. A reader who resumes straight into Build (a reload, a
// resume link) never visited Spend this session, so the fix card had no
// maximum to show and approving a fix dead-ended on "Reload to check the
// cost" -- and reloading landed in Build again. Load the figures when the
// fix card needs them, keyed to the project they were fetched for.
let sendDataPromise = null;
function ensureSendData() {
  if (state.send?.tiers && state.sendProjectId === state.projectId) return Promise.resolve(state.send);
  sendDataPromise ??= renderSend().finally(() => { sendDataPromise = null; });
  return sendDataPromise;
}
function renderFixCard() {
  const card = $('#fix-card');
  if (!card) return;
  const ready = viewStage() === 'build' && !isLockedView() && Boolean(state.project?.currentVersion);
  card.hidden = !ready;
  if (!ready) return;
  // Resuming into Build skips Spend, so fetch the tier figures the card
  // quotes; renderSend re-renders the post (and this card) once they land.
  if (!state.send?.tiers || state.sendProjectId !== state.projectId) ensureSendData().catch(() => {});
  const bestOnly = Boolean(state.project?.bundle);
  if (!state.fixTierTouched) {
    const wanted = bestOnly ? 'best' : (state.fixTier || 'fast');
    for (const r of $$('input[name="fix-tier"]')) r.checked = r.value === wanted;
  }
  for (const r of $$('input[name="fix-tier"]')) r.disabled = bestOnly && r.value === 'fast';
  const tierValue = fixTier();
  const est = state.thread?.estimate;
  const typical = tierValue === 'best'
    ? (state.send?.tiers?.best?.typicalMicros ?? state.config?.expected?.best)
    : (est?.fastFixTypicalMicros ?? state.config?.expected?.fast);
  $('#fix-card-cost').textContent = `Estimate, not a charge: a typical ${tierValue === 'best' ? 'Best' : 'Fast'} fix uses about ${money(typical ?? 100_000)}${tierValue === 'fast' && est ? ` (based on ${est.basis})` : " (the server's typical figure for that choice)"}, out of your budget for this browser for everything here. The exact amount shows in your tries after it runs. Nothing is spent until you approve.`;
  if (fixBudget()) $('#fix-card-cost').textContent += ` Maximum for this fix: $${centsUp(fixBudget())}.`;
  $('#fix-card-note').textContent = bestOnly
    ? `This version was built with Best, so a fix uses Best too.${state.pendingFix ? ` Your comment: "${state.pendingFix}" Approve the fix here.` : ' Comment below what to change, then approve the fix here.'} Comment below to change it instead.`
    : state.pendingFix
      ? `Your comment: "${state.pendingFix}" Pick Fast or Best, then approve the fix.`
      : 'Comment below what to change. Your comment becomes the fix request, and you approve it here before anything is spent.';
  $('#fix-approve').hidden = !state.pendingFix;
  $('#fix-approve').disabled = !fixBudget();
  $('#fix-card-fresh').disabled = !fixBudget();
  if (!fixBudget()) $('#fix-card-cost').textContent += ' Waiting for the maximum cost. Reload if it doesn’t appear.';
  $('#fix-card-fresh').hidden = (state.project?.fixesSinceConfirm || 0) < 2;
}
for (const r of $$('input[name="fix-tier"]')) r.addEventListener('change', () => { state.fixTier = r.value; state.fixTierTouched = true; renderFixCard(); });

// ------------------------------------------------------------------ Turnstile

let turnstileReady = null;
function loadTurnstile() {
  turnstileReady ??= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    script.async = true;
    const failed = () => {
      clearTimeout(timer);
      script.remove();
      reject(new Error("Cloudflare's check couldn't load. Try again, or open this page in your regular browser."));
    };
    const timer = setTimeout(failed, 15_000);
    script.addEventListener('load', () => {
      if (!window.turnstile) return failed();
      clearTimeout(timer);
      resolve(window.turnstile);
    }, { once: true });
    script.addEventListener('error', failed, { once: true });
    document.head.appendChild(script);
  }).catch((error) => {
    turnstileReady = null;
    throw error;
  });
  return turnstileReady;
}
// Returns a fresh token for one action. In test mode the dummy token stands in (the server's test secret decides).
async function turnstileToken(containerId, action) {
  if (state.config?.turnstileTestMode) return DUMMY_TOKEN;
  const ts = await loadTurnstile();
  let widgetId;
  let timer;
  try {
    return await new Promise((resolve, reject) => {
      const failed = () => reject(new Error("Cloudflare's check didn't finish. Try again."));
      timer = setTimeout(failed, 90_000);
      widgetId = ts.render(document.getElementById(containerId), {
        sitekey: state.config.turnstileSiteKey, action,
        appearance: action === 'session' ? 'always' : 'interaction-only',
        callback: resolve, 'error-callback': failed, 'expired-callback': failed, 'timeout-callback': failed,
      });
    });
  } finally {
    clearTimeout(timer);
    if (widgetId != null) ts.remove(widgetId);
  }
}

// ------------------------------------------------------------------ start

function inAppBrowser() { return /FBAN|FBAV|FB_IAB|Instagram|LinkedInApp|LinkedIn/i.test(navigator.userAgent); }
for (const button of $$('.copy-link')) button.addEventListener('click', () => navigator.clipboard?.writeText(location.href.split('#')[0]));

$('#door-build').addEventListener('click', () => {
  const box = $('#disclosures');
  box.hidden = false;
  $('#door-build').setAttribute('aria-expanded', 'true');
  $('#age legend').focus?.();
  box.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
});

$('#start-button').addEventListener('click', async () => {
  const err = $('#start-error');
  clearError(err);
  const choice = $('input[name="adult"]:checked');
  if (!choice) return showError(err, 'Answer the age question first.');
  if (!$('#agree').checked) return showError(err, "Check the box to say you've read the privacy notice and agree to the terms.");
  const adult = choice.value === 'yes';
  try {
    const token = await turnstileToken('turnstile-session', 'session');
    const result = await api('POST', '/api/session', { turnstileToken: token, adult });
    if (!result.adult) { $('#disclosures').hidden = true; $('#under18').hidden = false; announce('Live AI building here is for adults.'); return; }
    const project = await api('POST', '/api/projects', { skin: 'forum' });
    state.projectId = project.id;
    go('see');
  } catch (error) {
    if (error.status === 403 && error.data?.error === 'turnstile') {
      showError(err, `${error.message} You're inside the LinkedIn app? Tap the menu and choose Open in browser, or your gift can get lost when you close this.`);
    } else showError(err, error);
  }
});

$('#resume-button').addEventListener('click', () => openProject(state.resumeId));

// ------------------------------------------------------------------ privacy screening, as you type

function livePrivacy(input, out) {
  const check = () => {
    const result = screenText(input.value);
    out.textContent = result.ok ? '' : 'That looks like private information. Keep private stuff private. Use a nickname or make up the details.';
  };
  input.addEventListener('input', check);
  return check;
}

// ------------------------------------------------------------------ spec

function behaviorRow(b, i) {
  const li = document.createElement('li');
  li.dataset.id = b.id || `b${i + 1}`;
  const id = li.dataset.id;
  const whenLabel = document.createElement('label'); whenLabel.textContent = `${id}: when`; whenLabel.htmlFor = `when-${id}`;
  const when = document.createElement('input'); when.id = `when-${id}`; when.className = 'b-when'; when.maxLength = 300; when.value = b.when || '';
  const thenLabel = document.createElement('label'); thenLabel.textContent = 'then'; thenLabel.htmlFor = `then-${id}`;
  const then = document.createElement('input'); then.id = `then-${id}`; then.className = 'b-then'; then.maxLength = 300; then.value = b.then || '';
  const remove = document.createElement('button'); remove.type = 'button'; remove.textContent = `Remove ${id}`;
  remove.addEventListener('click', () => { li.remove(); saveSpecSoon(); });
  li.append(whenLabel, when, thenLabel, then, remove);
  return li;
}
function fillSpecForm(spec = {}) {
  $('#spec-title-input').value = spec.title || '';
  $('#spec-for').value = spec.for_whom || '';
  $('#spec-moment').value = spec.moment || '';
  $('#spec-look').value = spec.look || '';
  $('#spec-words').value = (spec.words_to_include || []).join('\n');
  $('#spec-out').value = (spec.out_of_scope || []).join('\n');
  const list = $('#behaviors');
  list.textContent = '';
  (spec.behaviors?.length ? spec.behaviors : [{ id: 'b1', when: '', then: '' }]).forEach((b, i) => list.appendChild(behaviorRow(b, i)));
}
function readSpecForm() {
  const lines = (v) => v.split('\n').map((s) => s.trim()).filter(Boolean);
  return {
    title: $('#spec-title-input').value.trim(), for_whom: $('#spec-for').value.trim(), moment: $('#spec-moment').value.trim(), look: $('#spec-look').value.trim(),
    behaviors: $$('#behaviors li').map((li) => ({ id: li.dataset.id, when: $('.b-when', li).value.trim(), then: $('.b-then', li).value.trim() })),
    words_to_include: lines($('#spec-words').value), out_of_scope: lines($('#spec-out').value),
  };
}
$('#add-behavior').addEventListener('click', () => {
  const ids = $$('#behaviors li').map((li) => Number(li.dataset.id.slice(1)));
  const next = `b${(ids.length ? Math.max(...ids) : 0) + 1}`;
  $('#behaviors').appendChild(behaviorRow({ id: next }, 0));
});
// Approved Dec 8: a refresh (or closing and reopening) during Spec comes back to Spec with the conversation and the
// draft plan intact. The conversation is on the server already; this browser also keeps what the server may not have
// yet: plan edits from the last moment before the autosave, and words typed into the coach box but not sent.
const SPEC_DRAFT_KEY = 'i7_spec_draft';
function loadSpecDraft(id) {
  try { const d = JSON.parse(localStorage.getItem(SPEC_DRAFT_KEY) || 'null'); return d && d.projectId === id ? d : null; } catch { return null; }
}
function keepSpecDraft(part) {
  if (!state.projectId) return;
  try { localStorage.setItem(SPEC_DRAFT_KEY, JSON.stringify({ ...(loadSpecDraft(state.projectId) || {}), projectId: state.projectId, ...part })); } catch {}
}
function dropSpecDraft(field) {
  const d = loadSpecDraft(state.projectId);
  if (!d) return;
  delete d[field];
  try { localStorage.setItem(SPEC_DRAFT_KEY, JSON.stringify(d)); } catch {}
}
// Unsent composer words on Spec survive a refresh too, in the same draft slot.
$('#thread-input').addEventListener('input', () => { if (state.step === 'spec') keepSpecDraft({ coachInput: $('#thread-input').value }); });
// Puts back what only this browser had: unsent manual edits and composer words.
// Nothing is sent again; a turn already running is waited on, not repeated.
async function restoreSpec() {
  const d = loadSpecDraft(state.projectId);
  if (d?.spec && JSON.stringify(d.spec) !== JSON.stringify(state.project?.spec || null)) {
    fillSpecForm(d.spec); state.specFormDirty = true; saveSpecSoon();
  }
  if (d?.coachInput && !$('#thread-input').value) { $('#thread-input').value = d.coachInput; updateLimitNote($('#thread-input')); }
  $('#spec-restored').hidden = false;
  let status = null;
  try { status = await api('GET', `/api/projects/${state.projectId}/status`); } catch { return; }
  if (!['queued', 'running'].includes(status?.status)) return;
  await pollUntilDone();
  await refreshProject().catch(() => null);
  loadThread().catch(() => null);
}
let saveTimer = null;
function saveSpecSoon() { clearTimeout(saveTimer); saveTimer = setTimeout(() => saveSpec().catch(() => {}), 600); }
$('#spec-form').addEventListener('input', () => {
  const spec = readSpecForm();
  state.specFormDirty = true;
  keepSpecDraft({ spec });
  const flagged = !screenText(JSON.stringify(spec)).ok;
  $('#spec-privacy').textContent = flagged ? 'That looks like private information. Keep private stuff private. Use a nickname or make up the details.' : '';
  if (!flagged) saveSpecSoon();
});
async function saveSpec() {
  clearTimeout(saveTimer);
  const err = $('#spec-error');
  clearError(err);
  const sent = readSpecForm();
  const result = await api('PUT', `/api/projects/${state.projectId}/spec`, { spec: sent });
  if (JSON.stringify(loadSpecDraft(state.projectId)?.spec) === JSON.stringify(sent)) dropSpecDraft('spec');
  state.approval = null;
  state.specFormDirty = false;
  await refreshProject();
  renderHeader();
  renderLivingPost();
  return result;
}

// ------------------------------------------------------------------ waiting (status polling)

// The approved words for any wait past 10 seconds.
const SLOW = 'This part can take a minute. You can leave and come back to this page in this same browser. Your gift will still be here.';

// Polls the tiny status route: 2 s backing off to 5 s, paused while the tab is hidden. With slowEl, the SLOW line shows
// there once the wait passes 10 seconds and goes away when it ends.
function pollUntilDone({ onTick = () => {}, slowEl = null, deadlineMs = 0 } = {}) {
  if (slowEl) { slowEl.textContent = ''; slowEl.hidden = true; }
  const slowTimer = slowEl ? setTimeout(() => { slowEl.textContent = SLOW; slowEl.hidden = false; }, 10_000) : null;
  return new Promise((resolve) => {
    let delay = 2000;
    let lastBudgetAt = 0;
    const started = Date.now();
    let lastSpoken = Date.now();
    const tick = async () => {
      if (document.visibilityState === 'hidden') { state.polling = setTimeout(tick, 1000); return; }
      try {
        const status = await api('GET', `/api/projects/${state.projectId}/status`);
        $('#send-offline').hidden = true;
        state.lastStatus = status;
        if (['queued', 'running'].includes(status.status)) {
          renderProgress({ kind: status.kind, status: status.status, events: status.events || [] });
        } else renderProgress(null);
        if (['queued', 'running'].includes(status.status) && Date.now() - lastBudgetAt > 10_000) {
          lastBudgetAt = Date.now();
          showStageBudget();
        }
        onTick(status, Date.now() - started);
        if (Date.now() - lastSpoken > 30_000 && ['queued', 'running'].includes(status.status)) { announce('Still working.'); lastSpoken = Date.now(); }
        if (!['queued', 'running'].includes(status.status)) { state.polling = null; return resolve(status); }
        // A deadline resolves as 'timeout', never as failure: the job may still finish, and
        // the caller re-enables its button instead of greying it forever on a stranded job.
        // No deadline by default, so long builds keep waiting exactly as before.
        if (deadlineMs && Date.now() - started > deadlineMs) {
          state.polling = null;
          return resolve({ status: 'timeout', kind: status.kind,
            message: "That's taking longer than it should. Your words are back in the box. Post again in a minute to nudge it." });
        }
      } catch (error) {
        if (!error.status) $('#send-offline').hidden = false; // dropped connection, not a failed build
        else if (error.status === 404 || error.status === 401) { state.polling = null; return resolve({ status: 'failed', message: error.message }); }
      }
      delay = Math.min(5000, delay + 1000);
      state.polling = setTimeout(tick, delay);
    };
    state.polling = setTimeout(tick, 600);
  }).finally(() => { clearTimeout(slowTimer); if (slowEl) slowEl.hidden = true; });
}
// Best builds: every line comes from a real engine event (CONTRACT v3 section 7). Text is set with textContent only.
const FORUM_EVENT = { plan: 'Planning', read: 'Read', write: 'Wrote', run: 'Ran', test: 'Checked', fix: 'Fixing', done: 'Done', error: 'Stopped' };
function showEvents(events) {
  const list = $('#send-events');
  if (!Array.isArray(events)) return;
  list.hidden = events.length === 0;
  const seen = state.eventsSeen || (state.eventsSeen = new Set());
  for (const e of events) {
    const key = `${e.t}|${e.kind}|${e.text}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const text = String(e.text || '');
    const li = document.createElement('li');
    li.dataset.kind = String(e.kind);
    li.textContent = `${FORUM_EVENT[e.kind] || 'Step'}: ${text}`;
    list.append(li);
  }
}
async function waitForBuild({ stay = false } = {}) {
  $('form[data-spend]').hidden = true;
  $('#send-failed').hidden = true;
  $('#send-status').textContent = '';
  state.eventsSeen = new Set();
  $('#send-events').replaceChildren();
  $('#send-events').hidden = true;
  const status = await pollUntilDone({ slowEl: $('#send-slow'), onTick: (s) => showEvents(s.events) });
  showEvents(status.events);
  // The agent's last steps can land just after the job reads done; one more status
  // read so the Build post lists every real step, not most of them.
  try { showEvents((await api('GET', `/api/projects/${state.projectId}/status`)).events); } catch {}
  await refreshProject();
  showStageBudget();
  await loadThread().catch(() => null);
  state.provider = status.errorCode === 'reapprove' && status.reapprove ? status.reapprove.provider : undefined;
  if (canRetryFirstBuild()) await renderSend();
  $('form[data-spend]').hidden = false;
  if (status.status === 'done' || status.status === 'check_pending') {
    announce('Done. Your gift is at the top of the Build post: try it, comment to change it, or share it.');
    if (!isLockedView() && viewStage() !== 'build') go('try');
    else { renderTry(); renderGive(); renderLivingPost(); }
    return;
  }
  // A stopped build: the reason and the retry live in whichever stage is active
  // now (Spend for a new authorization, Build for a fix), never in locked history.
  if (!isLockedView() && activeStage() === 'spend') showSendPage({ focus: false });
  else if (!isLockedView()) { placePrimary(); renderLivingPost(); }
  $('#send-status').textContent = "Well, that didn't work. Let's see if we can figure out why.";
  $('#send-message').textContent = status.message || "Well, that didn't work. Let's see if we can figure out why.";
  $('#send-failed').hidden = false;
  $('#send-simplify').hidden = status.status !== 'blocked';
  announce('The build stopped.');
  renderDebrief();
}

// ------------------------------------------------------------------ debrief (CONTRACT L1 section 3)

const ENDED = ['done', 'failed', 'blocked', 'safety_rule', 'check_pending', 'resting'];
const SEND_KINDS = ['build', 'fix', 'agent_build', 'recheck'];
function lessonHref(lessonId) {
  const m = /^(issue-\d\d)-[a-z0-9-]+$/.exec(lessonId || '');
  return m ? `/learn/${m[1]}/#${lessonId}` : null;
}
function showDebrief(d) {
  const costEl = $('#debrief-cost');
  if (costEl) {
    costEl.textContent = d.cost
      ? `This debrief cost ${money(d.cost.costMicros)}${d.cost.pendingMicros > 0 ? ` (+ ${money(d.cost.pendingMicros)} still settling)` : ''}, paid by the site, not your budget.${d.cost.tokens ? '' : ' Token count unavailable.'}`
      : 'No AI call was charged for this debrief.';
  }
  const evidence = new Map((d.evidence || []).map((e) => [e.evidenceId, e.text]));
  $('#debrief-label').textContent = d.label || '';
  $('#debrief-summary').textContent = d.summary;
  const fill = (list, items, withAction) => {
    list.replaceChildren();
    for (const item of items) {
      const li = document.createElement('li');
      const p = document.createElement('p');
      p.textContent = item.observation;
      li.append(p);
      if (withAction && item.action) { const a = document.createElement('p'); a.className = 'debrief-action'; a.textContent = `Try this: ${item.action}`; li.append(a); }
      const ev = document.createElement('p');
      ev.className = 'hint';
      // Reader run, Dec 16: citing the whole plan made one wall of text. Show up to three sources,
      // each cut to a short line, and count the rest.
      const cites = item.evidenceIds.map((id) => String(evidence.get(id) || id));
      const clipLine = (t) => (t.length > 110 ? `${t.slice(0, 107).trimEnd()}...` : t);
      const shown = cites.slice(0, 3).map(clipLine).join(' · ');
      ev.textContent = `Based on: ${shown}${cites.length > 3 ? ` · and ${cites.length - 3} more from your plan` : ''}`;
      li.append(ev);
      const href = lessonHref(item.lessonId);
      if (href) { const link = document.createElement('a'); link.href = href; link.textContent = 'Read the lesson'; li.append(link); }
      list.append(li);
    }
  };
  fill($('#debrief-strengths'), d.strengths || [], false);
  fill($('#debrief-improvements'), d.improvements || [], true);
  $('#debrief-next').replaceChildren(...(d.nextActions || []).map((t) => { const li = document.createElement('li'); li.textContent = t; return li; }));
  $('#debrief-evidence').replaceChildren(...(d.evidence || []).map((e) => { const li = document.createElement('li'); li.textContent = e.text; return li; }));
  $('#debrief-get').hidden = true;
  $('#debrief-body').hidden = false;
}
async function renderDebrief() {
  const box = $('[data-debrief]');
  const job = state.project?.job;
  const ended = state.projectId && job && SEND_KINDS.includes(job.kind) && ENDED.includes(job.status);
  if (!ended || state.step === 'start' || viewStage() !== 'build') { box.hidden = true; return; }
  box.hidden = false;
  if (state.debriefFor === state.projectId) return;
  try {
    const d = await api('GET', `/api/projects/${state.projectId}/debrief`);
    state.debriefFor = state.projectId;
    showDebrief(d);
  } catch {
    $('#debrief-body').hidden = true;
    $('#debrief-get').hidden = false;
  }
  if (state.wantDebrief) { state.wantDebrief = false; box.scrollIntoView(); $('#debrief-title').focus({ preventScroll: true }); }
}
$('#debrief-get').addEventListener('click', async () => {
  const button = $('#debrief-get');
  clearError($('#debrief-error'));
  button.disabled = true;
  $('#debrief-status').textContent = 'Writing your debrief. This can take a minute.';
  try {
    const d = await api('POST', `/api/projects/${state.projectId}/debrief`, {});
    state.debriefFor = state.projectId;
    showDebrief(d);
    showStageBudget();
    loadThread().catch(() => null);
    $('#debrief-status').textContent = '';
    announce('Your debrief is ready.');
    $('#debrief-title').focus();
  } catch (error) {
    $('#debrief-status').textContent = '';
    showError($('#debrief-error'), error);
  } finally { button.disabled = false; }
});
// Try again used to re-show the Spend form that was already showing, so the reader saw nothing happen (Dec 16).
// It now says plainly what's next and puts them on it. Pressing Spend it! is still the go-ahead: Try again never spends.
$('#send-retry').addEventListener('click', () => {
  if (activeStage() === 'spend') showSendPage({ focus: false });
  else {
    returnToActive();
    if (!canRetryFirstBuild()) { $('#thread-input')?.focus(); return; }
  }
  $('#send-status').textContent = 'Ready for another try. Check the budget, then press Spend it! to start it. Nothing is spent until you press it.';
  const budget = $('#spend-budget');
  budget?.scrollIntoView({ block: 'center' });
  budget?.focus();
});
$('#send-simplify').addEventListener('click', () => {
  returnToActive();
  const input = $('#thread-input');
  if (!input.value) { input.value = 'Please simplify the specification so it can build: '; updateLimitNote(input); }
  input.focus();
});
$('#send-check').addEventListener('click', () => waitForBuild());

// ------------------------------------------------------------------ try

let giftLoads = 0;
let giftAlive = 0;
const giftFrame = () => $('#preview-frame');
function setGiftSrc(url) {
  const frame = giftFrame();
  // A late progress poll can refresh the two-hour signature seconds after
  // the reader starts playing. Keep that document, never a different version.
  const signature = /^(.*\/raw\/[0-9a-f-]{36}(?:\/c\/|\?cap=))(\d{9,12})\.[\w-]{32}\/?$/;
  const before = frame.getAttribute('src')?.match(signature);
  const after = url?.match(signature);
  if (before && after && before[1] === after[1] && Number(before[2]) * 1000 > Date.now() + 60_000) return;
  giftLoads = 0;
  if (url) frame.src = url; else frame.removeAttribute('src');
}
giftFrame().addEventListener('load', () => {
  if (!giftFrame().getAttribute('src')) return;
  giftLoads += 1;
  // A second load event means the gift navigated itself. Tear it down and explain.
  if (giftLoads > 1) {
    giftFrame().removeAttribute('src');
    const note = $('#gift-note'); note.textContent = 'This gift tried to open another page, so I stopped it. Ask for a fix and say it shouldn\'t leave the page.'; note.hidden = false;
  }
});
window.addEventListener('message', (event) => {
  // Only messages from our own preview frame, and only as text.
  if (event.source !== giftFrame().contentWindow) return;
  const data = event.data;
  if (!data || typeof data !== 'object') return;
  if (data.i7 === 'gift-alive') { giftAlive = Date.now(); return; }
  if (data.i7 === 'gift-error') {
    const note = $('#gift-note');
    note.textContent = `Something in the gift broke: ${String(data.message || '').slice(0, 200)}`;
    note.hidden = false;
    state.lastGiftError = String(data.message || '').slice(0, 300);
  }
});
document.addEventListener('visibilitychange', () => {
  giftAlive = Date.now();
  // Coming back to the tab (or reconnecting) refreshes thread, tally and costs from the server.
  if (document.visibilityState === 'visible' && state.projectId) { loadThread().catch(() => null); showStageBudget(); }
});
setInterval(() => {
  if (state.step === 'try' && document.visibilityState === 'visible' && giftAlive && Date.now() - giftAlive > 12_000) {
    const note = $('#gift-note'); note.textContent = 'The gift seems stuck. Try going back and opening this version again.'; note.hidden = false;
  }
}, 4000);

$('#fullscreen').addEventListener('click', () => { $('#gift-stage').classList.add('full'); $('#fullscreen').hidden = true; $('#exit-fullscreen').hidden = false; $('#exit-fullscreen').focus(); });
function exitFull() { $('#gift-stage').classList.remove('full'); $('#fullscreen').hidden = false; $('#exit-fullscreen').hidden = true; $('#fullscreen').focus(); }
$('#exit-fullscreen').addEventListener('click', exitFull);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && $('#gift-stage').classList.contains('full')) exitFull(); });

function renderTry() {
  const p = state.project;
  if (!p) return;
  $('#gift-stage').hidden = !p.currentVersion;
  // With no version there is nothing to check or give, so neither the checks nor "It works. Let's give it." show (Dec 16).
  $('#try-actions').hidden = !p.currentVersion;
  $('#checks').hidden = !p.currentVersion;
  if (giftFrame().getAttribute('src') !== p.rawUrl) setGiftSrc(p.rawUrl);
  $('#gift-note').hidden = true;
  const pending = $('#try-pending');
  pending.hidden = p.moderation !== 'pending' && p.moderation !== 'hosting_restricted';
  pending.textContent = p.moderation === 'pending' ? 'Safety check pending. You can try your gift now. Sharing opens up once the check runs.' : 'Export only for this one. You can export it from the top of the page, but it can\'t get a share link.';
  $('#try-recheck').hidden = p.moderation !== 'pending';
  const checks = $('#checks');
  checks.textContent = '';
  for (const b of p.spec?.behaviors || []) {
    const li = document.createElement('li');
    li.dataset.behavior = b.id;
    const text = document.createElement('p'); text.id = `check-text-${b.id}`; text.textContent = whenThen(b, p.spec);
    // Plan 2.x: each spec behavior has its own checkbox, "Did this work?".
    const yes = document.createElement('label'); const yi = document.createElement('input'); yi.type = 'checkbox'; yi.name = `check-${b.id}`; yi.value = 'yes';
    yi.setAttribute('aria-describedby', text.id); yes.append(yi, ' Did this work?');
    const no = document.createElement('button'); no.type = 'button'; no.className = 'link'; no.textContent = 'Not yet';
    no.setAttribute('aria-describedby', text.id);
    no.addEventListener('click', () => { yi.checked = false; const input = $('#thread-input'); if (!input.value) { { const names = planNames(p.spec); input.value = `When ${midSentence(b.when, names)}, I expected: ${midSentence(b.then, names)}. That did not happen.`; } updateLimitNote(input); } input.focus(); input.scrollIntoView({ block: 'center' }); });
    li.append(text, yes, no);
    checks.appendChild(li);
  }
  $('#build-status').textContent = p.currentVersion
    ? `Build status: version ${p.currentVersion} is ready to try at the top of this post.${p.job ? ` Last job: ${p.job.kind}, ${STATUS_WORDS[p.job.status] || p.job.status}.` : ''}`
    : 'Build status: no version yet.';
  renderFixCard();
}
async function askFix(freshStart, { report = null, errEl = null } = {}) {
  const err = errEl || $('#fix-card-error');
  clearError(err);
  if (!report?.tapped || !report?.expected || !report?.got) return showError(err, 'Comment below what to change first, then approve the fix here.');
  try {
    // Never approve against figures that were never loaded (resume into
    // Build): fetch them first, and only then quote a maximum.
    await ensureSendData().catch(() => {});
    const budgetMicros = fixBudget();
    if (!budgetMicros) throw new Error('Reload to check the cost before approving a fix.');
    const approval = await api('POST', `/api/projects/${state.projectId}/approve`, { ...reviewedPlan(), expectedSourceVersion: state.project.currentVersion, budgetMicros, tier: fixTier(), operation: 'fix', provider: state.provider });
    const token = await turnstileToken('turnstile-fix', 'build');
    await api('POST', `/api/projects/${state.projectId}/fix`, { ...report, error: state.lastGiftError, tier: approval.tier, turnstileToken: token, approvalId: approval.approvalId, freshStart, applyProposalEntryId: state.applyProposalEntryId || undefined });
    state.pendingFix = null;
    state.applyProposalEntryId = null;
    go('try');
    await loadThread().catch(() => null);
    await waitForBuild();
  } catch (error) { showError(err, error); }
}
$('#fix-approve').addEventListener('click', () => askFix(false, {
  report: { tapped: 'I tried the gift', expected: 'It works the way the plan says', got: state.pendingFix || '' },
  errEl: $('#fix-card-error'),
}));
$('#fix-card-fresh').addEventListener('click', () => askFix(true, {
  report: { tapped: 'I tried the gift', expected: 'It works the way the plan says', got: state.pendingFix || 'The last fixes did not land. Start fresh from the plan.' },
  errEl: $('#fix-card-error'),
}));
$('#try-good').addEventListener('click', async () => {
  try { await api('POST', `/api/projects/${state.projectId}/confirm`, { works: true }); } catch {}
  renderGive();
  $('#share-before').scrollIntoView({ block: 'center' });
  $('#share-button')?.focus();
});
$('#try-recheck').addEventListener('click', async () => {
  try { await api('POST', `/api/projects/${state.projectId}/recheck`, {}); await pollUntilDone({ slowEl: $('#recheck-slow') }); } catch {}
  await refreshProject(); renderTry(); showStageBudget(); loadThread().catch(() => null);
});

// ------------------------------------------------------------------ share (in the Build post)

function renderGive() {
  const share = state.project?.share;
  const hasVersion = Boolean(state.project?.currentVersion);
  $('#gift-stage').hidden = !hasVersion;
  if (state.project?.rawUrl && giftFrame().getAttribute('src') !== state.project.rawUrl) setGiftSrc(state.project.rawUrl);
  $('#share-before').hidden = !hasVersion || Boolean(share && state.shareShown);
  $('#share-after').hidden = !hasVersion || !(share && state.shareShown);
}
$('#share-button').addEventListener('click', async () => {
  const err = $('#share-error');
  clearError(err);
  try {
    const share = await api('POST', `/api/projects/${state.projectId}/share`, {});
    state.share = share;
    state.shareShown = true;
    if (state.project) state.project.share = share;
    renderThreadBox();
    renderStepper();
    renderLivingPost();
    $('#share-url').textContent = share.url;
    $('#share-expires').textContent = new Date(share.expiresAt).toLocaleDateString();
    $('#manage-code').textContent = share.manageCode;
    $('#share-before').hidden = true;
    $('#share-after').hidden = false;
    $('#share-off').hidden = true;
    announce('Your share link is ready.');
  } catch (error) { showError(err, error); }
});
$('#copy-share').addEventListener('click', () => navigator.clipboard?.writeText($('#share-url').textContent));
$('#disable-share').addEventListener('click', async () => {
  if (!state.share) return;
  try { await api('POST', `/api/shares/${state.share.shareId}/disable`, { manageCode: state.share.manageCode }); $('#share-off').hidden = false; announce('This link is off now.'); } catch (error) { showError($('#share-error'), error); }
});

// ------------------------------------------------------------------ stage budgets (See, Spec and Send)
// Search results and model drafts are third-party text: every piece goes in with textContent.

// Sub-cent honesty (adapted from See it. Spec it. Send it. app/pages.js toFixed(4) dollars, commit 74a2649,
// Apache-2.0; see VENDORED.md): a real charge under ten cents shows four decimals instead of rounding to $0.00,
// and a nonzero amount too small for four decimals says so instead of claiming zero.
const money = (m) => {
  const micros = Math.max(0, Number(m) || 0);
  const dollars = micros / 1_000_000;
  if (micros > 0 && dollars < 0.00005) return 'under $0.0001';
  return `$${dollars < 0.1 && micros > 0 ? dollars.toFixed(4) : dollars.toFixed(2)}`;
};
// Remaining money rounds down, so the page never promises more than is left; under a cent it keeps four decimals.
const moneyDown = (m) => {
  const micros = Math.max(0, Number(m) || 0);
  if (micros > 0 && micros < 10_000) return `$${(Math.floor(micros / 100) / 10_000).toFixed(4)}`;
  return `$${(Math.floor(micros / 10_000) / 100).toFixed(2)}`;
};
const centsUp = (m) => (Math.ceil(Math.max(0, Number(m) || 0) / 10_000) / 100).toFixed(2);
// One reply's own cost, from the job linkage the server stored on the message. No linkage, no
// number. Tokens are the provider's counts or plainly unavailable; a figure that includes a
// try charged at its reserve says approximate; pending money is named, never folded in.
const pid = () => state.projectId;

// One cost rendering for every refresh path (Track C): stage breakdown with labeled
// denominators, settled vs still-settling kept separate, site-paid debrief named, running
// total, per-browser remainder, tokens or plainly unavailable. money() keeps sub-cent
// precision, so a real charge never reads as $0.00.
function renderCosts(b) {
  if (!b) return;
  const personLeft = b.person && b.person.remainingMicros !== null && b.person.remainingMicros !== undefined
    ? moneyDown(b.person.remainingMicros) : null;
  const line = $('#thread-costs');
  if (!line) return;
  const pending = (m) => (m > 0 ? ` (+ ${money(m)} still settling)` : '');
  // Every token figure the provider reported, or plainly unavailable: silence would read as
  // zero. Cached and thinking tokens show only when reported and nonzero.
  const tok = (n) => Number(n).toLocaleString('en-US');
  const tokens = b.tokens && (b.tokens.inputTokens !== null || b.tokens.outputTokens !== null)
    ? `${tok(b.tokens.inputTokens ?? 0)} tokens in${b.tokens.cachedTokens ? ` (${tok(b.tokens.cachedTokens)} cached)` : ''}, ${tok(b.tokens.outputTokens ?? 0)} out${b.tokens.thoughtTokens ? ` (${tok(b.tokens.thoughtTokens)} thinking)` : ''}${b.tokensComplete === false ? ' (some calls did not report tokens)' : ''}`
    : 'Token count unavailable';
  // The same figures, as chips in the composer (Dec 11 visual round): every
  // stage, denominator, pending amount and the total stays on screen, in two
  // compact rows instead of a paragraph. Text is set with textContent only.
  const chip = (text, className) => {
    const el = document.createElement('span');
    el.className = className ? `cost-chip ${className}` : 'cost-chip';
    el.textContent = text;
    return el;
  };
  line.textContent = '';
  line.append(
    chip('Spent so far', 'cost-chip-label'),
    chip(`See it! ${money(b.see.settledMicros)}${pending(b.see.pendingMicros)} of ${money(b.see.capMicros)}`),
    chip(`Spec it! ${money(b.spec.settledMicros)}${pending(b.spec.pendingMicros)} of ${money(b.spec.capMicros)}`),
    // Costs by stage means all four stages: Spend discussion is its own figure, never folded
    // into Build. An older payload without the split falls back to the combined Send figure.
    ...(b.spend && b.build ? [
      chip(`Spend it! ${money(b.spend.settledMicros)}${pending(b.spend.pendingMicros)}`),
      chip(`Build it! ${money(b.build.settledMicros)}${pending(b.build.pendingMicros)}`),
    ] : [chip(`Build it! ${money(b.send.settledMicros)}${pending(b.send.pendingMicros)}`)]),
  );
  if (b.debrief.settledMicros > 0 || b.debrief.pendingMicros > 0) {
    line.appendChild(chip(`debrief ${money(b.debrief.settledMicros)}${pending(b.debrief.pendingMicros)} (paid by the site)`));
  }
  line.appendChild(chip(`Total settled ${money(b.settledMicros)}${pending(b.pendingMicros)}`
    + (b.person ? ` of your ${money(b.person.capMicros)} budget${personLeft ? `, ${personLeft} left` : ''}` : ''), 'cost-chip-total'));
  line.appendChild(chip(tokens));
  summaryMoney = `${money(b.settledMicros)} spent${b.pendingMicros > 0 ? ` (+${money(b.pendingMicros)} settling)` : ''}`
    + (personLeft ? ` · ${personLeft} left` : '');
  renderComposerSummary();
}
async function showStageBudget() {
  if (!pid()) return;
  try { renderCosts(await api('GET', `/api/projects/${pid()}/budget`)); } catch {}
}
async function download(path, name) {
  const response = await fetch(path, { credentials: 'same-origin' });
  if (!response.ok) { let m = "That download didn't work."; try { m = (await response.json()).message; } catch {} throw new Error(m); }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(await response.blob());
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
// One helper job (search, See help, revise): start it, wait for it, hand back its status.
async function runHelper(path, body) {
  await api('POST', path, body);
  return pollUntilDone();
}

// ---- See context: the coach state behind the post's sections (no coach interface;
// the conversation is the thread, the sections are in the living post)

async function renderSeeStage() {
  showStageBudget();
  fetchSearch('see').then(() => renderResearch()).catch(() => null);
  if (!pid()) return;
  try { await loadQuestCoach(); } catch {}
}
async function loadQuestCoach() {
  state.coach = await api('GET', `/api/projects/${pid()}/quest-coach`);
  renderLivingPost();
}
livePrivacy($('#thread-input'), $('#thread-privacy'));
// Fallback only, until POST /thread/advance is live: turn the See conversation
// into the context the specification is written from.
async function finishCoach() {
  const err = $('#thread-error');
  clearError(err);
  try {
    const status = await runHelper(`/api/projects/${pid()}/quest-coach/finish`, {});
    if (status.status !== 'done') { showError(err, status.message || "Well, that didn't work. Let's see if we can figure out why."); return false; }
    await loadQuestCoach();
    await refreshProject();
    announce('Done. Your answers are saved and the specification post has them.');
    return true;
  } catch (error) { showError(err, error); return false; }
  finally { loadThread().catch(() => null); showStageBudget(); }
}
// Voice: the browser's own speech recognition, behind a feature check. The words land in the same input the
// typed path uses; nothing is recorded, uploaded, or charged. Where the browser has none, the button stays hidden
// and typing is the path. Where recognition exists but the microphone is blocked or nothing is heard, the button
// says so plainly instead of silently resetting: a dead Talk button with no explanation reads as broken.
function attachMic(button, input) {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR || !button || !input) return;
  button.hidden = false;
  // The idle face may be an icon plus a screen-reader label (the composer mic);
  // keep those nodes so the words below can replace and then restore them.
  const idleNodes = [...button.childNodes];
  let recognition = null;
  let failed = false;
  button.addEventListener('click', () => {
    if (recognition) { recognition.stop(); return; }
    recognition = new SR();
    recognition.lang = document.documentElement.lang || 'en-US';
    recognition.interimResults = false;
    failed = false;
    button.textContent = 'Listening. Tap to stop.';
    recognition.addEventListener('result', (event) => {
      const text = [...event.results].map((r) => r[0]?.transcript || '').join(' ').trim();
      if (text) { input.value = (input.value.trim() ? `${input.value.trimEnd()} ` : '') + text; updateLimitNote(input); }
    });
    // An error is followed by end; the failure words stay on the button until the next tap.
    recognition.addEventListener('end', () => { recognition = null; if (!failed) button.replaceChildren(...idleNodes); });
    recognition.addEventListener('error', (event) => {
      recognition = null;
      failed = true;
      button.textContent = event.error === 'no-speech' || event.error === 'aborted'
        ? "Didn't hear that. Tap to try again."
        : event.error === 'network'
          ? 'Talk needs a connection. Type instead.'
          : 'Mic blocked. Type instead.';
    });
    try { recognition.start(); } catch { recognition = null; failed = true; button.textContent = 'Mic blocked. Type instead.'; }
  });
}
attachMic($('#thread-mic'), $('#thread-input'));

// ---- Spec stage entry: context, prior research, and the edit panel's form

async function renderSpecStage() {
  showStageBudget();
  fetchSearch('spec').then(() => renderResearch()).catch(() => null);
  if (pid()) loadQuestCoach().catch(() => {});
  if (!state.specFormDirty && state.project?.spec) fillSpecForm(state.project.spec);
  renderLivingPost();
}

// ---- Send: the spending page

// The Spend post: the Send step with its form moved into the living post, ready.
// With a tier, that tier is picked and the budget starts at its default, which renderSend fills in.
function showSendPage({ focus = true, tier: lean = null } = {}) {
  if (lean) {
    for (const r of $$('form[data-spend] input[type="radio"]')) r.checked = r.value === lean;
    $('#spend-budget').value = '';
  }
  go('send', { focus });
  $('#spend').hidden = false;
  const form = $('form[data-spend]');
  form.hidden = false;
  for (const el of form.querySelectorAll('input, button')) el.disabled = false;
  $('#send-failed').hidden = true;
  // The Spend post's intro already says pick, set, press Spend it!; the status
  // line stays empty until there is a real status to report (dedupe).
  $('#send-status').textContent = '';
}
function spendTier() { return $('form[data-spend] input[type="radio"]:checked')?.value || 'fast'; }
function setBudgetBounds(reset = false) {
  const t = state.send?.tiers?.[spendTier()];
  if (!t) return;
  const input = $('#spend-budget');
  input.min = centsUp(t.minMicros);
  input.max = (t.maxMicros / 1_000_000).toFixed(2);
  if (reset || !input.value) input.value = spendTier() === 'fast' ? centsUp(t.minMicros) : (t.maxMicros / 1_000_000).toFixed(2);
  const est = state.send?.tiers?.estimate;
  const basis = spendTier() === 'fast' && est ? `based on ${est.basis} (${kb(est.packetBytes)} of context)` : "the server's typical figure for that choice";
  $('#spend-hint').textContent = `${spendTier() === 'best' ? 'Best' : 'Fast'}: you can allow from $${centsUp(t.minMicros)} to ${money(t.maxMicros)} for this try, and it stops before going over what you allow. Estimate, not a charge: a typical ${spendTier() === 'best' ? 'Best' : 'Fast'} try uses about ${money(t.typicalMicros)} (${basis}). What a try actually used shows under Your tries after it runs.`;
}
const STATUS_WORDS = { queued: 'waiting', running: 'working', done: 'done', check_pending: 'done, check pending', failed: "didn't finish", blocked: 'blocked', safety_rule: 'stopped by a safety rule', resting: 'resting' };
async function renderSend() {
  if (!pid()) return;
  const projectId = pid();
  let data;
  try { data = await api('GET', `/api/projects/${projectId}/send`); } catch { return; }
  state.send = data;
  state.sendProjectId = projectId;
  renderStepper();
  // What the reader was charged (not the site-paid safety check), so Spent, Getting ready and left add up.
  $('#spend-line').textContent = `Spent on building and build comments so far (getting ready is counted separately): ${money(data.charged?.sendMicros ?? data.spentMicros)}. You have ${moneyDown(data.person.remainingMicros)} left of your ${money(data.person.capMicros)} budget for this browser for everything here. Daily and total site limits can pause building sooner.`;
  const prep = $('[data-prep]');
  prep.hidden = !data.prep;
  if (data.prep) prep.textContent = `Getting ready (See it! and Spec it!) cost ${money(data.prep.spentMicros)}. ${moneyDown(data.person.remainingMicros)} is yours to build with.`;
  const list = $('ol[data-turns]');
  list.textContent = '';
  for (const t of data.turns) {
    const li = document.createElement('li');
    li.dataset.status = t.status;
    li.textContent = `${t.tier === 'best' ? 'Best' : 'Fast'} ${t.operation}: you allowed up to ${money(t.budgetMicros)}, this try cost you ${money(t.chargedMicros ?? t.usedMicros)}, ${STATUS_WORDS[t.status] || t.status}${t.version ? `, version ${t.version}` : ''}.`;
    list.appendChild(li);
  }
  setBudgetBounds();
  renderLivingPost();
}
for (const r of $$('form[data-spend] input[type="radio"]')) r.addEventListener('change', () => {
  setBudgetBounds(true);
  const estimate = $('#living-estimate');
  if (estimate) estimate.textContent = estimateLine(spendTier());
});
$('form[data-spend]').addEventListener('submit', async (e) => {
  e.preventDefault();
  const button = $('#spend-send');
  if (button.disabled || isLockedView() || (activeStage() !== 'spend' && !canRetryFirstBuild())) return;
  const err = $('#spend-error');
  clearError(err);
  const raw = $('#spend-budget').value.trim();
  const dollarsIn = Number(raw);
  if (!raw || !Number.isFinite(dollarsIn)) return showError(err, 'Type a budget in dollars, like 0.50.');
  const budgetMicros = Math.round(dollarsIn * 100) * 10_000;
  button.disabled = true;
  try {
    const t = spendTier();
    // Dec 16: the Cloudflare check can take a while with nothing on screen, so Spend it! looked dead. Say so.
    $('#send-status').textContent = 'Starting your try. A quick Cloudflare check runs first and can take a few seconds. Nothing is spent until it passes.';
    const approval = await api('POST', `/api/projects/${pid()}/approve`, { ...reviewedPlan(), tier: t, operation: 'build', budgetMicros, provider: state.provider });
    const token = await turnstileToken('turnstile-build', 'build');
    const build = await api('POST', `/api/projects/${pid()}/build`, { tier: approval.tier, turnstileToken: token, approvalId: approval.approvalId, specHash: approval.specHash, applyProposalEntryId: state.applyProposalEntryId || undefined });
    state.project.job = { id: build.jobId, kind: approval.tier === 'best' ? 'agent_build' : 'build', status: 'queued' };
    state.applyProposalEntryId = null;
    go('try');
    await loadThread().catch(() => null);
    await waitForBuild();
  } catch (error) {
    $('#send-status').textContent = '';
    if (error.data?.error === 'turnstile') showError(err, `${error.message} If you're inside the LinkedIn app, tap the menu and choose Open in browser.`);
    else showError(err, error);
  } finally { button.disabled = false; showStageBudget(); }
});

// ------------------------------------------------------------------ attachments (composer only)

const FLAG_WORDS = { key: 'a key', password: 'a password', card: 'a card number', account: 'an account number', email: 'an email address', phone: 'a phone number', ssn: 'an ID number', address: 'a street address', birthday: 'a birth date' };
const kb = (bytes) => (bytes < 1024 ? `${bytes} bytes` : `${Math.round(bytes / 1024)} KB`);

// Attachments show in the conversation as chips; the composer details hold only
// the status, any privacy decision still needed, and the conversation picker.
async function renderImports() {
  if (!pid()) return;
  let data;
  try { data = await api('GET', `/api/projects/${pid()}/imports`); } catch { return; }
  state.imports = data;
  if (data.assessmentState?.status === 'assessing') watchAssessment();
  const flags = $('#import-flags');
  flags.textContent = '';
  let needsDecision = false;
  for (const imp of data.imports) {
    if (imp.trimmed) {
      const t = document.createElement('p'); t.className = 'trimmed'; t.setAttribute('data-import-trimmed', '');
      t.textContent = `${imp.source}: ${imp.trimmedNote || `We kept the first ${Math.floor(imp.keptBytes / 1024)} KB of this one. The rest didn't fit.`}`;
      flags.appendChild(t);
    }
    for (const flag of imp.privacy?.flags || []) {
      const f = document.createElement('p'); f.className = 'flag'; f.setAttribute('data-import-flag', flag.type);
      f.textContent = imp.confirmed
        ? `${imp.source} has what looks like ${FLAG_WORDS[flag.type] || 'something private'} (${flag.excerpt}). You said it's okay to send the rest. We'll still hide the private-looking part before anything is sent.`
        : `${imp.source} has what looks like ${FLAG_WORDS[flag.type] || 'something private'} (${flag.excerpt}). It won't go to the AI unless you say it's okay. Even then, we'll hide the private-looking part before anything is sent.`;
      flags.appendChild(f);
    }
    if (imp.privacy?.flags?.length && !imp.confirmed) {
      needsDecision = true;
      const actions = document.createElement('div'); actions.className = 'actions';
      const ok = document.createElement('button'); ok.type = 'button'; ok.setAttribute('data-import-confirm', '');
      ok.textContent = "It's okay to send";
      ok.addEventListener('click', () => importAction(() => api('POST', `/api/projects/${pid()}/imports/${imp.id}/confirm`, {}), 'Ok. That one can go to the AI now, with the private-looking part hidden.'));
      const del = document.createElement('button'); del.type = 'button'; del.setAttribute('data-import-delete', '');
      del.textContent = 'Delete it instead';
      del.setAttribute('aria-label', `Delete ${imp.source}`);
      del.addEventListener('click', () => importAction(() => api('DELETE', `/api/projects/${pid()}/imports/${imp.id}`), 'Deleted.'));
      actions.append(ok, del);
      flags.appendChild(actions);
    }
  }
  const maxBytes = data.maxBytes ?? 100 * 1024;
  const a = state.coach?.assessment || null;
  const assessed = a ? ` The check settled ${a.settled.length} ${a.settled.length === 1 ? 'thing' : 'things'} and left ${a.open.length + a.assumptions.length + a.conflicts.length} open.` : '';
  $('#import-status').textContent = `${data.imports.length} of ${data.maxImports} files attached (${Math.max(0, data.maxImports - data.imports.length)} left), ${kb(data.totalBytes)} of ${kb(maxBytes)} used (${kb(Math.max(0, maxBytes - data.totalBytes))} left).${assessed}`;
  const sendable = data.imports.some((i) => i.sendable);
  const assess = $('#import-assess');
  assess.hidden = !sendable || (Boolean(data.assessedAt) && !data.changed);
  assess.textContent = data.assessedAt ? 'Check what changed' : 'Check what you attached';
  $('#import-assess-hint').hidden = assess.hidden;
  if (needsDecision) openComposerDetails();
}
function openComposerDetails() {
  const details = $('#thread-details');
  if (details.hidden) {
    details.hidden = false;
    $('#thread-details-toggle').setAttribute('aria-expanded', 'true');
  }
}
async function importAction(fn, said = '') {
  const err = $('#import-error');
  clearError(err);
  try { await fn(); if (said) announce(said); } catch (error) { showError(err, error); showError($('#thread-error'), error); }
  await renderImports();
  await loadQuestCoach().catch(() => {});
  await loadThread().catch(() => null);
  showStageBudget();
}
async function uploadFile(file) {
  const err = $('#import-error');
  clearError(err);
  if (!file) return;
  if (file.size > 6 * 1024 * 1024) return showError(err, 'That file is over 6 MB. Save a smaller copy, or paste the part that matters.');
  $('#import-status').textContent = `Reading ${file.name}...`;
  const form = new FormData();
  form.append('file', file, file.name);
  form.append('stage', activeStage());
  try {
    const response = await fetch(`/api/projects/${pid()}/imports/file`, { method: 'POST', body: form, credentials: 'same-origin' });
    let data = null;
    try { data = await response.json(); } catch {}
    if (!response.ok) {
      const error = new Error(data?.message || "We couldn't read that file. Paste the text or save it as PDF or a doc.");
      error.status = response.status; error.data = data || {};
      throw error;
    }
    if (response.status === 200 && data.conversations) { showPicker(data.conversations); $('#import-status').textContent = `${data.conversations.length} conversations in that export. Pick the ones that matter.`; return; }
    $('#import-status').textContent = data.trimmed ? data.trimmedNote : `Brought in ${data.source}, in ${stageLabel(activeStage())}.`;
    announce($('#import-status').textContent);
  } catch (error) {
    $('#import-status').textContent = '';
    showError(err, error); showError($('#thread-error'), error);
    if (error.status === 409 && error.data?.error === 'stage_locked') await loadThread().catch(() => null);
  } finally { $('#import-file').value = ''; }
  await renderImports();
  await loadQuestCoach().catch(() => {});
  await loadThread().catch(() => null);
  showStageBudget();
}
function showPicker(conversations) {
  const box = $('#import-pick-list');
  box.textContent = '';
  for (const c of conversations) {
    const l = document.createElement('label');
    const input = document.createElement('input'); input.type = 'checkbox'; input.value = c.ref;
    l.append(input, ` ${c.title} (${c.messages} messages, ${kb(c.bytes)})`);
    box.appendChild(l);
  }
  $('#import-pick').hidden = false;
  openComposerDetails();
  box.querySelector('input')?.focus();
}
$('#import-pick-go').addEventListener('click', async () => {
  const refs = $$('#import-pick-list input:checked').map((i) => i.value);
  const err = $('#import-error');
  clearError(err);
  if (!refs.length) return showError(err, 'Pick at least one conversation.');
  try {
    const { imports } = await api('POST', `/api/projects/${pid()}/imports/pick`, { refs, stage: activeStage() });
    $('#import-pick').hidden = true;
    $('#import-status').textContent = `Brought in ${imports.length} ${imports.length === 1 ? 'conversation' : 'conversations'}, in ${stageLabel(activeStage())}.`;
  } catch (error) {
    showError(err, error);
    if (error.status === 409 && error.data?.error === 'stage_locked') await loadThread().catch(() => null);
  }
  await renderImports();
  await loadThread().catch(() => null);
  showStageBudget();
});
$('#import-file').addEventListener('change', (e) => uploadFile(e.target.files?.[0]));
$('#import-assess').addEventListener('click', async () => {
  const err = $('#import-error');
  clearError(err);
  const button = $('#import-assess');
  button.disabled = true;
  $('#import-status').textContent = 'Reading what you attached...';
  try {
    const status = await runHelper(`/api/projects/${pid()}/imports/assess`, {});
    if (status.status !== 'done') throw new Error(status.message || "Well, that didn't work. Let's see if we can figure out why.");
    await refreshProject();
    await loadQuestCoach();
    $('#import-status').textContent = 'Done. The post above starts from what you attached and only asks what is still open.';
    announce($('#import-status').textContent);
  } catch (error) { $('#import-status').textContent = ''; showError(err, error); }
  finally { button.disabled = false; showStageBudget(); }
  await renderImports();
  await loadThread().catch(() => null);
});

// ------------------------------------------------------------------ boot

async function refreshProject() {
  if (!state.projectId) return null;
  state.project = await api('GET', `/api/projects/${state.projectId}`);
  return state.project;
}
async function openProject(id, { restored = false, explicit = false } = {}) {
  state.projectId = id;
  try {
    await refreshProject();
  } catch (error) {
    state.projectId = null;
    $('#other-browser').hidden = false;
    go('start');
    return;
  }
  state.shareShown = Boolean(state.project.share);
  if (state.project.share) {
    state.share = null;
    $('#share-url').textContent = state.project.share.url;
    $('#share-expires').textContent = new Date(state.project.share.expiresAt).toLocaleDateString();
  }
  const job = state.project.job;
  // The server's persisted active stage opens the project, never an inferred
  // step: a complete specification does not move the reader into Spend, and a
  // finished See conversation does not move them into Spec. Only the explicit
  // advance (Spec it! / On to Spend it! / Spend it!) changes the active stage, so a
  // resume lands exactly where the reader left the work. GET /thread then
  // confirms the same stage authoritatively.
  const resumeStage = stageIndex(state.project.activeStage) >= 0 ? state.project.activeStage : null;
  go(resumeStage ? stepForStage(resumeStage) : state.project.step, { focus: false });
  if (restored && (resumeStage === 'spec' || (!resumeStage && ['spec', 'approve'].includes(state.project.step)))) restoreSpec().catch(() => {});
  if (job && ['queued', 'running'].includes(job.status) && SEND_KINDS.includes(job.kind)) waitForBuild();
}

async function boot() {
  state.config = await api('GET', '/api/config');
  $('#sample-frame').src = `${state.config.giftOrigin}/raw/sample`;
  if (inAppBrowser()) $('#inapp').hidden = false;
  if (state.config.resting) { $('#resting').hidden = false; $('#door-build').hidden = true; }
  const hashId = /#project=([0-9a-f-]{36})/i.exec(location.hash)?.[1];
  state.wantDebrief = /&debrief\b/.test(location.hash);
  const session = await api('GET', '/api/session');
  if (session.session && !session.adult) { $('#under18').hidden = false; $('#door-build').hidden = true; }
  if (hashId) {
    if (!session.session || !session.adult) { $('#other-browser').hidden = false; return go('start', { focus: false }); }
    return openProject(hashId, { restored: true, explicit: true });
  }
  // CONTRACT L1 section 2: the newsletter CTA opens /?start=see. The age, privacy and consent gates still come first;
  // a reader who already passed them goes straight into See (their open See project, or a new one; older projects
  // are never touched).
  if (new URLSearchParams(location.search).get('start') === 'see' && !state.config.resting) {
    if (session.session && session.adult) {
      const forceNew = new URLSearchParams(location.search).get('new') === '1';
      if (!forceNew && session.project && session.project.step === 'see') return openProject(session.project.id);
      const project = await api('POST', '/api/projects', { skin: 'forum' });
      state.projectId = project.id;
      return go('see');
    }
    if (!session.session) {
      go('start', { focus: false });
      $('#door-build').click();
      return;
    }
  }
  if (session.project) {
    state.resumeId = session.project.id;
    // Same browser: pick up where they left off.
    return openProject(session.project.id, { restored: true });
  }
  go('start', { focus: false });
}
boot().catch(() => { go('start', { focus: false }); });

// CONTRACT L1 section 4: Resume links are /#project=<id>. Arriving on this page through a hash change alone (already
// on /, so no reload) still opens that project at its stage. Another person's id gets the same "other browser" note
// as on a fresh load, since the server answers 404 for it.
window.addEventListener('hashchange', async () => {
  const id = /#project=([0-9a-f-]{36})/i.exec(location.hash)?.[1];
  if (!id || id === state.projectId) return;
  state.wantDebrief = /&debrief\b/.test(location.hash);
  try {
    const session = await api('GET', '/api/session');
    if (!session.session || !session.adult) { $('#other-browser').hidden = false; go('start', { focus: false }); return; }
    await openProject(id);
  } catch { $('#other-browser').hidden = false; go('start', { focus: false }); }
});
