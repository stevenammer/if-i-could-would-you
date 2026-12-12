// The builder page. Every piece of model text (coach replies, titles, the spec, errors) is set with textContent.
// Gift HTML never comes here: the preview iframe loads it by URL from the separate gift site.
import { screenText } from './lib/privacy.mjs';
import { STARTERS } from './starters.mjs';
import { exportText } from './export.mjs';
import { renderThread, sendLabel, advanceLabel, composerPlaceholder, lineDiff } from './thread.mjs';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const STEPS = ['start', 'see', 'spec', 'approve', 'send', 'try', 'give'];
const DUMMY_TOKEN = 'XXXX.DUMMY.TOKEN.XXXX';

const state = { config: null, project: null, projectId: null, step: 'start', seeIndex: 0, approval: null, polling: null, fixApproval: null, lastStatus: null };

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
const IMPORT_ROUTE = 'For something longer, use "Already worked on this somewhere? Bring it in" and its Paste it box instead: that one takes a whole long document (a 23 KB paste fits whole), not just this box\'s limit.';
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
  if ((cut || used >= max) && !note.querySelector('button')) {
    const open = document.createElement('button');
    open.type = 'button'; open.className = 'link'; open.textContent = 'Open the bring-it-in paste box';
    open.addEventListener('click', openImportPaste);
    note.append(' ', open);
  }
}
function openImportPaste() {
  // The imports box lives in the demoted details on See it! and Spec it!; from anywhere
  // else, go to Spec it! first. Typed text stays put.
  if (!['see', 'spec'].includes(state.step)) go('spec');
  const more = $(`[data-step="${state.step}"] .under-hood`);
  if (more) more.open = true;
  $('#import-paste-box').open = true;
  $('#import-text').focus();
  $('#import-text').scrollIntoView({ block: 'center' });
}
for (const field of $$('textarea[maxlength]:not([readonly])')) {
  updateLimitNote(field);
  field.addEventListener('input', () => updateLimitNote(field));
  field.addEventListener('paste', (event) => {
    const text = event.clipboardData?.getData('text') || '';
    const room = Number(field.maxLength) - (field.value.length - ((field.selectionEnd ?? field.value.length) - (field.selectionStart ?? field.value.length)));
    if (text.length > room) setTimeout(() => updateLimitNote(field, { cut: true }), 0);
  });
}
function term(line) {
  const log = $('#term-log');
  log.textContent += `${line}\n`;
  const lines = log.textContent.split('\n');
  if (lines.length > 60) log.textContent = lines.slice(-60).join('\n');
}

const STEP_WORDS = { start: 'Start', see: 'See it!', spec: 'Spec it!', approve: 'Spend it!', send: 'Spend it!', try: 'Build it!', give: 'Build it!' };
// Approve and the Send page each have Fast/Best radios. Only the group on screen answers to name="tier", so a
// selector for the tier always means the one the reader can see.
// Where the reader was, kept in this browser: a plan that's complete moves the server's step on to Approve, but a
// refresh before the reader chose to go on should still land on Spec.
const LAST_STEP_KEY = 'i7_last_step';
function lastStepOf(id) {
  try { const d = JSON.parse(localStorage.getItem(LAST_STEP_KEY) || 'null'); return d && d.projectId === id ? d.step : null; } catch { return null; }
}
function go(step, { focus = true } = {}) {
  document.documentElement.removeAttribute('data-booting');
  // Spend it! is one living post. The old Approve screen is gone: its permission words
  // live in the post, and pressing Send it there is the authorization.
  if (step === 'approve') step = 'send';
  state.step = step;
  if (state.projectId && ['see', 'spec', 'send'].includes(step)) { try { localStorage.setItem(LAST_STEP_KEY, JSON.stringify({ projectId: state.projectId, step: step === 'send' ? 'approve' : step })); } catch {} }
  for (const section of $$('[data-step]')) section.hidden = section.dataset.step !== step;
  // The contract's iframe[data-gift] hook names the one gift on screen: the For Alex sample on Start, the preview after.
  $('#sample-frame').toggleAttribute('data-gift', step === 'start');
  $('#preview-frame').toggleAttribute('data-gift', step !== 'start');
  if (state.projectId) history.replaceState(null, '', `#project=${state.projectId}`);
  announce(STEP_WORDS[step] || step);
  if (focus) { const heading = state.projectId && step !== 'start' ? $('#living-title') : $(`[data-step="${step}"] [tabindex="-1"]`); heading?.focus(); }
  // Export stays reachable from See on, collapsed under the conversation. The import
  // area lives in the demoted details on See and Spec; Attach is the primary path.
  $('#export-details').hidden = step === 'start' || !state.projectId;
  const slot = $(`[data-step="${step}"] .imports-slot`);
  if (slot && !slot.contains($('[data-imports]'))) slot.appendChild($('[data-imports]'));
  if (slot && state.projectId) renderImports();
  if (step === 'see') { renderSee(); renderSeeStage(); }
  if (step !== 'spec') $('#spec-restored').hidden = true;
  if (step === 'spec') { renderSpec(); renderSpecStage(); }
  if (step === 'send') renderSend();
  if (step === 'try') renderTry();
  if (step === 'give') renderGive();
  renderStepper();
  placePrimary(step);
  renderThreadBox();
  renderLivingPost();
  if (state.projectId && step !== 'start') loadThread().catch(() => null);
  restoreStageDraft(step);
  renderDebrief();
}

// ------------------------------------------------------------------ four stages: See it! / Spec it! / Spend it! / Build it!
// The stepper pattern is adapted from See it. Spec it. Send it. demo/lib/ui.js stages/renderStages (lines 30-48),
// commit 74a2649, Apache-2.0 (see VENDORED.md): a list of stages with done/now/todo state and aria-current on the
// current one. Changes: four stages over this builder's existing screens (Spend it! is Approve+Send, Build it! is
// Try+Give), stages are buttons that navigate without discarding typed context, and done is read from the real
// project state. The .next box follows SSS app/pages.js + public/app.css .next: one sentence naming the next
// action, with one primary button that takes the reader to that action.
const STAGES = [
  { key: 'see', label: 'See it!', steps: ['see'] },
  { key: 'spec', label: 'Spec it!', steps: ['spec'] },
  { key: 'spend', label: 'Spend it!', steps: ['approve', 'send'] },
  { key: 'build', label: 'Build it!', steps: ['try', 'give'] },
];
const stageOf = (step) => STAGES.find((stage) => stage.steps.includes(step))?.key || null;
function stageDone(key) {
  const p = state.project;
  if (!p) return false;
  if (key === 'see') return Boolean(p.specComplete || p.spec?.title || (p.see?.answers || []).some(Boolean) || state.coach?.done);
  if (key === 'spec') return Boolean(p.specComplete);
  if (key === 'spend') return Boolean(p.currentVersion);
  if (key === 'build') return Boolean(p.share);
  return false;
}
function stageReachable(key) {
  if (!state.projectId) return false;
  if (key === 'see' || key === 'spec') return true;
  if (key === 'spend') return Boolean(state.project?.specComplete || state.project?.currentVersion || ['approve', 'send', 'try', 'give'].includes(state.step));
  if (key === 'build') return Boolean(state.project?.currentVersion || state.project?.job);
  return false;
}
function renderStepper() {
  const nav = $('#stage-stepper');
  const current = stageOf(state.step);
  nav.hidden = !state.projectId || !current;
  if (nav.hidden) return;
  const list = $('#stage-list');
  list.textContent = '';
  for (const [index, stage] of STAGES.entries()) {
    const li = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'stage';
    const done = stageDone(stage.key) && stage.key !== current;
    button.dataset.state = stage.key === current ? 'now' : done ? 'done' : 'todo';
    if (stage.key === current) button.setAttribute('aria-current', 'step');
    button.disabled = !stageReachable(stage.key);
    button.textContent = `${done ? '\u2713 ' : `${index + 1}. `}${stage.label}`;
    button.addEventListener('click', () => goToStage(stage.key));
    li.appendChild(button);
    list.appendChild(li);
  }
}
// Typed-but-unsent context, kept per screen so stage navigation never discards it. Only the screen being left is
// captured, so a freshly seeded plan is never overwritten by a stale empty form.
const stageDrafts = {};
function captureStageDraft() {
  const grab = (ids) => Object.fromEntries(ids.map((id) => [id, $(`#${id}`)?.value ?? '']));
  if (state.step === 'see') stageDrafts.see = grab(['q0', 'q1', 'q2', 'quest-coach-input']);
  if (state.step === 'spec') stageDrafts.spec = { fields: grab(['coach-input', 'correction-input', 'feedback-source', 'feedback-text']), spec: $$('#behaviors li').length ? readSpecForm() : null };
  if (state.step === 'send') stageDrafts.send = grab(['spend-budget']);
  if (state.step === 'try') stageDrafts.try = grab(['fix-tapped', 'fix-expected', 'fix-got']);
}
function restoreStageDraft(step) {
  const draft = stageDrafts[step];
  if (!draft) return;
  const fields = draft.fields || draft;
  for (const [id, value] of Object.entries(fields)) { const el = $(`#${id}`); if (el && value) { el.value = value; if (el.maxLength > 0) updateLimitNote(el); } }
  if (step === 'spec' && draft.spec && JSON.stringify(draft.spec) !== JSON.stringify(state.project?.spec || null)) { fillSpecForm(draft.spec); keepSpecDraft({ spec: draft.spec }); }
}
function goToStage(key) {
  if (key === stageOf(state.step)) return;
  captureStageDraft();
  if (key === 'see') return go('see');
  if (key === 'spec') return go('spec');
  if (key === 'spend') return showSendPage();
  if (key === 'build') return state.project?.currentVersion ? go('try') : go('send');
}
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
    onProposal: (id) => { state.applyProposalEntryId = id; loadThread().catch(() => null); } };
}
let threadLastSeen = 0;
// One id per composer draft, reused if the send is retried after a network error so a queued
// comment the server already stored is not stored twice. Editing the draft starts a new id.
let threadDraft = null;
function renderThreadBox() {
  const box = $('#thread-box');
  box.hidden = !state.projectId || state.step === 'start';
  if (box.hidden) return;
  const stage = stageOf(state.step) || 'see';
  const entries = state.thread?.entries || [];
  $('#thread-send').textContent = sendLabel(stage, { hasEntries: entries.length > 0 });
  const advance = advanceLabel(stage, { share: Boolean(state.project?.share) });
  $('#thread-advance').textContent = advance;
  $('#thread-advance').hidden = !advance || state.step === 'give';
  $('#thread-input').placeholder = composerPlaceholder(stage);
  const replyCost = state.thread?.replyCosts?.[stage];
  $('#thread-reply-cost').textContent = replyCost
    ? `One AI reply: usually about ${money(replyCost.typicalMicros)} of your budget (estimate from ${replyCost.basis}, not a charge); one try never costs more than ${money(replyCost.maxMicros)}. The exact cost shows on the reply.`
    : '';
  $('#thread-label').textContent = stage === 'see'
    ? (entries.length ? 'Your reply' : 'What would you like to make?')
    : stage === 'spec' ? 'Comment on the plan'
      : stage === 'spend' ? 'Ask before you spend' : 'Discuss the build';
  // Coach marks point at the primary controls of the stage on screen, nowhere else.
  const mark = (el, id, on) => { if (!el) return; if (on) el.dataset.coach = id; else if (el.dataset.coach === id) delete el.dataset.coach; };
  mark($('#thread-input'), 'see-idea', stage === 'see');
  mark($('#thread-attach'), 'see-context', stage === 'see');
  mark($('#living-post'), 'spec-review', stage === 'spec');
}
async function loadThread() {
  if (!state.projectId) return;
  const data = await api('GET', `/api/projects/${state.projectId}/thread`);
  state.thread = data;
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
      tallyChip(`Brought in: ${t.count} of ${t.maxImports}`),
      tallyChip(`${kb(t.remainingBytes)} left`),
    );
    if (data.queuedCount) {
      tally.appendChild(tallyChip(`${data.queuedCount} queued ${data.queuedCount === 1 ? 'comment' : 'comments'} will go into the next build`, 'cost-chip-queued'));
    }
    summaryCapacity = `${t.count}/${t.maxImports} in · ${kb(t.remainingBytes)} left`
      + (data.queuedCount ? ` · ${data.queuedCount} queued` : '');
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
  const list = $('#thread-list');
  renderThread(document, list, data.entries, threadRenderOpts());
  threadLastSeen = data.entries.length ? data.entries[data.entries.length - 1].seq : 0;
  renderLivingPost();
}
function renderProgress(progress) {
  const el = $('#thread-progress');
  if (!el) return;
  if (!progress) { el.hidden = true; el.textContent = ''; return; }
  const last = progress.events?.[progress.events.length - 1];
  el.hidden = false;
  el.textContent = `Build progress: ${progress.kind === 'agent_build' ? 'Best build' : progress.kind} is ${STATUS_WORDS[progress.status] || progress.status}.`
    + (last ? ` Latest step: ${FORUM_EVENT[last.kind] || 'Step'}: ${last.text}` : '');
}
let progressWatch = null;
function watchProgress() {
  if (progressWatch || !state.projectId) return;
  const projectId = state.projectId;
  const deadline = Date.now() + 15 * 60_000;
  const tick = async () => {
    if (state.projectId !== projectId || Date.now() > deadline) { progressWatch = null; return; }
    try {
      const data = await api('GET', `/api/projects/${projectId}/thread`);
      if (data.progress) {
        state.thread = data;
        showEvents(data.progress.events);
        renderProgress(data.progress);
        if (data.budget) renderCosts(data.budget);
        renderThread(document, $('#thread-list'), data.entries, threadRenderOpts());
        threadLastSeen = data.entries.length ? data.entries[data.entries.length - 1].seq : 0;
        renderLivingPost();
        progressWatch = setTimeout(tick, 5000);
        return;
      }
    } catch { progressWatch = setTimeout(tick, 8000); return; }
    progressWatch = null;
    renderProgress(null);
    try { showEvents((await api('GET', `/api/projects/${projectId}/status`)).events); } catch {}
    await refreshProject().catch(() => null);
    await loadThread().catch(() => null);
    if (state.step === 'try') renderTry();
    if (state.step === 'send') renderSend();
    renderLivingPost();
    showStageBudget();
  };
  progressWatch = setTimeout(tick, 5000);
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
    if (state.step === 'spec') renderSpec();
    renderLivingPost();
  };
  assessWatch = setTimeout(tick, 1500);
}
async function sendThreadComment() {
  const err = $('#thread-error');
  const note = $('#thread-note');
  clearError(err); note.hidden = true;
  const input = $('#thread-input');
  const message = input.value.trim();
  if (!message || threadBusy || !state.projectId) return;
  threadBusy = true;
  $('#thread-send').disabled = true;
  try {
    const stage = stageOf(state.step) || state.thread?.stage || 'see';
    if (!threadDraft || threadDraft.message !== message || threadDraft.stage !== stage) {
      threadDraft = { message, stage, clientId: `draft-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}` };
    }
    const result = await api('POST', `/api/projects/${state.projectId}/thread/comment`, { message, stage, clientId: threadDraft.clientId });
    threadDraft = null;
    input.value = '';
    updateLimitNote(input);
    if (result.jobId) {
      const status = await pollUntilDone();
      if (status.status !== 'done') showError(err, status.message || "Well, that didn't work. Let's see if we can figure out why.");
      if (result.note) { note.textContent = result.note; note.hidden = false; announce(result.note); }
      await refreshProject();
      await loadQuestCoach().catch(() => {});
      if (state.step === 'spec') renderSpec();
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
      // The fix is approved in the Build post itself, with its tier picker and estimate.
      // The detailed fix form stays collapsed under the hood.
      state.pendingFix = message;
      const got = $('#fix-got');
      if (got && !got.value) got.value = message;
      go('try');
      renderLivingPost();
      $('#fix-approve')?.focus();
    } else {
      $('#thread-input').focus();
    }
  } catch (error) { showError(err, error); }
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
// Attach reuses the existing import flow (same picker, extraction, tally and auto-assess);
// the new attachment entry lands in the thread when the upload finishes.
$('#thread-attach').addEventListener('click', () => $('#import-file').click());
// The advance button beside the composer names the next stage. It never spends or
// begins anything by itself: See hands the conversation to Spec (finishing the coach
// first when there is one to finish), Spec checks the plan is complete before Spend,
// and Build goes to sharing. Spend has no advance button; Send it in the post is the
// deliberate authorization.
$('#thread-advance').addEventListener('click', async () => {
  captureStageDraft();
  const stage = stageOf(state.step) || 'see';
  const note = $('#thread-note');
  const err = $('#thread-error');
  clearError(err);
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
  if (stage === 'spec') {
    try {
      await saveSpec();
      if (!state.project?.specComplete) {
        const missing = (state.project?.specProblems || []).join(', ');
        note.textContent = `The plan is missing something (${missing || 'a part is empty'}). Comment below and the AI will fill it in with you, or open "Edit the details yourself" under the conversation. Nothing has been spent.`;
        note.hidden = false;
        $('#thread-input').focus();
        return;
      }
      return showSendPage();
    } catch (error) { return showError(err, error); }
  }
  if (stage === 'build') return go('give');
});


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
// rest of each old screen stays collapsed in its under-hood details.
// The playable result leads the Build post and the share surface (Dec 11 usability
// round): gift-stage goes in the play slot above the post body, everything else
// (status, actions, fix approval, checks, share controls) follows in the slot below.
// No extra navigation: trying, commenting and sharing all stay in this one post.
const PRIMARY_NODES = {
  send: ['send-status', 'send-events', 'send-slow', 'send-offline', 'send-failed', 'spend'],
  try: ['gift-stage', 'gift-note', 'try-pending', 'build-status', 'try-actions', 'fix-card', 'checks', 'send-status', 'send-events', 'send-slow', 'send-offline', 'send-failed', 'recheck-slow'],
  give: ['gift-stage', 'gift-note', 'share-before', 'share-after'],
};
const PLAY_NODES = new Set(['gift-stage', 'gift-note']);
const nodeHomes = new Map();
function placePrimary(step) {
  const slot = $('#living-slot');
  const play = $('#living-play');
  if (!slot || !play) return;
  const wanted = PRIMARY_NODES[step] || [];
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
}
function livingEl(tag, text, className) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined && text !== null) el.textContent = text;
  return el;
}
function livingList(body, heading, items, className) {
  if (!items.length) return;
  body.appendChild(livingEl('h3', heading));
  const ul = livingEl('ul', null, className);
  for (const item of items) ul.appendChild(livingEl('li', item));
  body.appendChild(ul);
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
function specPost(body, spec, { changed = new Set(), compact = false } = {}) {
  const dl = livingEl('dl', null, 'living-spec');
  const add = (term, value, line) => {
    if (!value) return;
    dl.appendChild(livingEl('dt', term));
    const dd = livingEl('dd', value);
    if (line && changed.has(line)) {
      dd.className = 'changed';
      dd.appendChild(livingEl('span', 'Changed', 'changed-badge'));
    }
    dl.appendChild(dd);
  };
  add('What we are making', spec.title, `Title: ${spec.title}`);
  add('Who it is for', spec.for_whom, `For: ${spec.for_whom}`);
  add('The moment', spec.moment, `Moment: ${spec.moment}`);
  if (!compact) add('How it should look', spec.look, `Look: ${spec.look}`);
  for (const b of compact ? [] : spec.behaviors || []) {
    add('What it does', `When ${b.when}, then ${b.then}.`, `When ${b.when || ''} -> ${b.then || ''} (${b.id || 'b?'})`);
  }
  if (!compact && spec.words_to_include?.length) add('Words to include', spec.words_to_include.join(' / '));
  if (!compact && spec.out_of_scope?.length) add('Leave out', spec.out_of_scope.join(' / '));
  body.appendChild(dl);
  if (changed.size) body.appendChild(livingEl('p', 'Lines marked Changed are new in the latest revision of this post.', 'hint'));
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
  const stage = stageOf(state.step) || 'see';
  const project = state.project || {};
  const spec = project.spec || {};
  post.dataset.stage = stage;
  const body = $('#living-body');
  body.textContent = '';
  body.className = 'living-body';
  const kicker = $('#living-kicker');
  const title = $('#living-title');
  const lists = contextLists();
  if (stage === 'see') {
    kicker.textContent = 'See it! · the post';
    title.textContent = 'What would you like to make?';
    body.appendChild(livingEl('p', 'Say it in your own words in the comment box, talk instead of typing, or attach what you already have. The AI replies in the comments and tells you when we are ready to move on. First names only.'));
    if (state.coach?.opener && !(state.thread?.entries || []).length && !lists.open.length) body.appendChild(livingEl('p', state.coach.opener));
    livingList(body, 'What we have established', lists.confirmed, 'list-established');
    livingList(body, 'Assumptions so far (not facts yet)', lists.assumptions, 'list-assumptions');
    livingList(body, 'Still to talk about', lists.open, 'list-open');
    if (state.coach?.done) body.appendChild(livingEl('p', 'We are ready to move forward. Press Spec it! below and the plan post will already be written from this conversation.', 'living-ready'));
    else if (state.coach?.canFinish) body.appendChild(livingEl('p', 'That is enough to write the plan whenever you are ready. Keep commenting to add more, or press Spec it! below.', 'living-ready'));
  } else if (stage === 'spec') {
    kicker.textContent = 'Spec it! · the living plan';
    title.textContent = spec.title || 'Your plan so far';
    if (spec.title || (spec.behaviors || []).length) {
      body.appendChild(livingEl('p', 'This plan was written from everything we have discussed. Comment below to change it, and this post updates.'));
      specPost(body, spec, { changed: changedSpecLines() });
    } else {
      body.appendChild(livingEl('p', 'Your plan will appear here, written from the conversation. Comment below with what you would like to make, or attach what you already have, and the AI will draft it in this post.'));
    }
    livingList(body, 'Assumptions in this plan (not facts yet)', lists.assumptions, 'list-assumptions');
    livingList(body, 'Unresolved questions', lists.open, 'list-open');
    if (!lists.assumptions.length && !lists.open.length && (lists.confirmed.length || spec.title)) {
      body.appendChild(livingEl('p', 'No open assumptions or unresolved questions right now. If the AI is unsure about something, it will say so here instead of guessing quietly.', 'hint'));
    }
    body.appendChild(livingEl('p', project.specComplete
      ? 'When this looks right, press Spend it! below. Nothing is spent by moving on.'
      : 'The plan is not complete yet. Comment below and the AI will fill in the missing parts with you.', 'living-ready'));
  } else if (stage === 'spend') {
    kicker.textContent = 'Spend it! · your choice, your budget';
    title.textContent = spec.title ? `Build "${spec.title}"?` : 'Ready to build?';
    body.appendChild(livingEl('p', 'Pick Fast or Best, set the most one try can use, then press Send it. Nothing spends on the build until you press it.'));
    // The model choice leads the post so both engine cards are on the first
    // phone screen: the plan recap and the explanations sit behind one
    // disclosure, and the estimate rides inside the form, right under the
    // cards it prices and above the budget it informs. Nothing is removed.
    const recap = livingEl('details', null, 'spend-recap');
    recap.appendChild(livingEl('summary', 'The plan so far, and what the AI gets'));
    if (spec.title) specPost(recap, spec, { compact: true });
    recap.appendChild(livingEl('p', 'The AI gets your plan and what you brought in. It can only change this one gift page, never your device, files, or other projects.', 'hint'));
    recap.appendChild(livingEl('p', 'Not sure about Fast, Best or the estimate? Ask in the comments below. The reply is grounded in your plan and these figures, and asking spends nothing on the build itself; the reply has its own small cost, shown by the comment box before you send.', 'hint'));
    body.appendChild(recap);
    body.appendChild(livingEl('h3', 'Your model options'));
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
      body.appendChild(livingEl('p', 'You selected a discussed plan revision: pressing Send it applies it as the plan for this build. Discussing it spent nothing on the build.', 'living-ready'));
    }
  } else {
    const planEntry = state.thread?.buildPlan?.text ? { body: state.thread.buildPlan.text, proposed: state.thread.buildPlan.proposed, proposalSummary: state.thread.buildPlan.proposalSummary } : null;
    const progress = state.thread?.progress;
    kicker.textContent = state.step === 'give' ? 'Build it! · share it' : 'Build it! · the build post';
    title.textContent = spec.title || 'Your build';
    if (project.currentVersion && !progress) {
      body.appendChild(livingEl('p', state.step === 'give'
        ? `Version ${project.currentVersion} is at the top of this post, exactly as the person you share it with will see it. Make your share link below when you are happy; no need to go anywhere else.`
        : `Version ${project.currentVersion} is ready at the top of this post. Try it yourself: looking right and working right are not the same thing. Comment below to request a change, or share it when you are happy.`, 'living-ready'));
    }
    if (planEntry) {
      body.appendChild(livingEl('p', planEntry.proposed
        ? 'A proposed revision of the implementation plan, from our discussion. It is not the plan yet: select it in the comments and authorize a build to apply it.'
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
    // Queued comments are not listed again here: the plan above names them verbatim and
    // each one is a thread entry below with its queue badge (dedupe, Dec 11).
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
function renderFixCard() {
  const card = $('#fix-card');
  if (!card) return;
  const ready = state.step === 'try' && Boolean(state.project?.currentVersion);
  card.hidden = !ready;
  if (!ready) return;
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
  $('#fix-card-cost').textContent = `Estimate, not a charge: a typical ${tierValue === 'best' ? 'Best' : 'Fast'} fix uses about ${money(typical ?? 100_000)}${tierValue === 'fast' && est ? ` (based on ${est.basis})` : " (the server's typical figure for that choice)"}, out of your per-person budget for everything here. The exact amount shows in your tries after it runs. Nothing is spent until you approve.`;
  if (fixBudget()) $('#fix-card-cost').textContent += ` Maximum for this fix: $${centsUp(fixBudget())}.`;
  $('#fix-card-note').textContent = bestOnly
    ? `This version was built with Best, so a fix uses Best too.${state.pendingFix ? ` Your comment: "${state.pendingFix}" Approve the fix here.` : ' Comment below what to change, then approve the fix here.'} Or build again with your own budget from the buttons above.`
    : state.pendingFix
      ? `Your comment: "${state.pendingFix}" Pick Fast or Best, then approve the fix.`
      : 'Comment below what to change. Your comment becomes the fix request, and you approve it here before anything is spent.';
  $('#fix-approve').hidden = !state.pendingFix;
  $('#fix-card-fresh').hidden = (state.project?.fixesSinceConfirm || 0) < 2;
}
for (const r of $$('input[name="fix-tier"]')) r.addEventListener('change', () => { state.fixTier = r.value; state.fixTierTouched = true; renderFixCard(); });

// ------------------------------------------------------------------ skins

function applySkin(skin) {
  document.documentElement.dataset.skin = skin;
  const toggle = $('[data-skin-toggle]');
  toggle.setAttribute('aria-pressed', String(skin === 'terminal'));
  toggle.textContent = skin === 'terminal' ? 'Workshop view' : 'Terminal view';
  $('.term').hidden = skin !== 'terminal';
  try { localStorage.setItem('i7-skin', skin); } catch {}
}
$('[data-skin-toggle]').addEventListener('click', async () => {
  const next = document.documentElement.dataset.skin === 'terminal' ? 'forum' : 'terminal';
  applySkin(next);
  if (state.projectId) { try { await api('PATCH', `/api/projects/${state.projectId}`, { skin: next }); } catch {} }
});

// ------------------------------------------------------------------ Turnstile

let turnstileReady = null;
function loadTurnstile() {
  if (state.config?.turnstileTestMode) return Promise.resolve(null);
  turnstileReady ??= new Promise((resolve) => {
    const script = document.createElement('script');
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    script.async = true;
    script.addEventListener('load', () => resolve(window.turnstile || null));
    script.addEventListener('error', () => resolve(null));
    document.head.appendChild(script);
  });
  return turnstileReady;
}
// Returns a fresh token for one action. In test mode the dummy token stands in (the server's test secret decides).
async function turnstileToken(containerId, action) {
  const ts = await loadTurnstile();
  if (!ts) return DUMMY_TOKEN;
  return new Promise((resolve) => {
    const el = document.getElementById(containerId);
    el.textContent = '';
    ts.render(el, { sitekey: state.config.turnstileSiteKey, action, appearance: action === 'session' ? 'always' : 'interaction-only',
      callback: (token) => resolve(token), 'error-callback': () => resolve(''), 'expired-callback': () => resolve('') });
  });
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
    const skin = document.documentElement.dataset.skin || 'forum';
    const project = await api('POST', '/api/projects', { skin });
    state.projectId = project.id;
    term('$ new project');
    go('see');
  } catch (error) {
    if (error.status === 403 && error.data?.error === 'turnstile') {
      showError(err, `${error.message} You're inside the LinkedIn app? Tap the menu and choose Open in browser, or your gift can get lost when you close this.`);
    } else showError(err, error);
  }
});

$('#resume-button').addEventListener('click', () => openProject(state.resumeId));

// ------------------------------------------------------------------ see

function renderSee() {
  const answers = state.project?.see?.answers || [];
  for (let i = 0; i < 3; i++) { const input = $(`#q${i}`); if (!input.value && answers[i]) input.value = answers[i]; }
  showQuestion(state.seeIndex);
}
function showQuestion(i) {
  state.seeIndex = i;
  for (const q of $$('.question')) q.hidden = Number(q.dataset.q) !== i;
  $('#see-back').hidden = i === 0;
  $('#see-next').textContent = i === 2 ? 'On to the plan' : 'Next';
  if ($('#see-more')?.open) $(`#q${i}`).focus();
}
function livePrivacy(input, out) {
  const check = () => {
    const result = screenText(input.value);
    out.textContent = result.ok ? '' : 'That looks like private information. Keep private stuff private. Use a nickname or make up the details.';
  };
  input.addEventListener('input', check);
  return check;
}
for (let i = 0; i < 3; i++) livePrivacy($(`#q${i}`), $(`#q${i}-privacy`));
$('#see-back').addEventListener('click', () => showQuestion(Math.max(0, state.seeIndex - 1)));
$('#see-next').addEventListener('click', async () => {
  const err = $('#see-error');
  clearError(err);
  const input = $(`#q${state.seeIndex}`);
  if (!input.value.trim()) return showError(err, 'Give this one a quick answer first.');
  if (!screenText(input.value).ok) return showError(err, 'That looks like private information. Keep private stuff private. Use a nickname or make up the details.');
  if (state.seeIndex < 2) return showQuestion(state.seeIndex + 1);
  try {
    await api('PUT', `/api/projects/${state.projectId}/see`, { answers: [0, 1, 2].map((i) => $(`#q${i}`).value.trim()) });
    await refreshProject();
    term('$ see: 3 answers saved');
    go('spec');
  } catch (error) { showError(err, error); }
});
for (let i = 0; i < 3; i++) $(`#q${i}`).addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); $('#see-next').click(); } });

// ------------------------------------------------------------------ spec

function renderStarters() {
  const box = $('#starters');
  if (box.childElementCount) return;
  for (const starter of STARTERS) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'starter';
    const title = document.createElement('span'); title.textContent = starter.label; button.appendChild(title);
    if (starter.note) { const note = document.createElement('small'); note.textContent = starter.note; button.appendChild(note); }
    button.addEventListener('click', async () => {
      fillSpecForm(starter.spec);
      await saveSpec();
      announce('Draft plan filled in. Comment below to change it, or press Spend it! when it looks right.');
      renderLivingPost();
      $('#thread-input').focus();
    });
    box.appendChild(button);
  }
}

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
  renderDraftText(spec);
}
// The plan so far as plain text beside the form, so it reads (and is read aloud) without opening each field.
function renderDraftText(spec) {
  const box = $('#spec-draft');
  const title = String(spec.title || '').trim();
  const behaviors = (spec.behaviors || []).filter((b) => (b.when || '').trim() || (b.then || '').trim());
  box.hidden = !title && behaviors.length === 0;
  $('#spec-draft-title').textContent = title;
  const ul = $('#spec-draft-list');
  ul.textContent = '';
  for (const b of behaviors) {
    const li = document.createElement('li');
    li.textContent = `When ${(b.when || '').trim()}: ${(b.then || '').trim()}`;
    ul.appendChild(li);
  }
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
$('#coach-input').addEventListener('input', () => keepSpecDraft({ coachInput: $('#coach-input').value }));
// Unsent composer words on Spec survive a refresh too, in the same draft slot.
$('#thread-input').addEventListener('input', () => { if (state.step === 'spec') keepSpecDraft({ coachInput: $('#thread-input').value }); });
// Puts back what only this browser had, then waits on a coach turn that was already sent. Nothing is sent again.
async function restoreSpec() {
  const d = loadSpecDraft(state.projectId);
  if (d?.spec && JSON.stringify(d.spec) !== JSON.stringify(state.project?.spec || null)) { fillSpecForm(d.spec); saveSpecSoon(); }
  if (d?.coachInput && !$('#thread-input').value) { $('#thread-input').value = d.coachInput; updateLimitNote($('#thread-input')); }
  // The saved conversation (adopted feedback) comes back with the draft, in the same render as the back line.
  await renderFeedback();
  $('#spec-restored').hidden = false;
  let status = null;
  try { status = await api('GET', `/api/projects/${state.projectId}/status`); } catch { return; }
  if (!['queued', 'running'].includes(status?.status)) return;
  $('#coach-send').disabled = true;
  const wait = $('#coach-slow');
  try {
    await pollUntilDone({ slowEl: wait });
    await refreshProject();
    // Only the conversation: the plan form may have been edited while this waited.
    if (state.step === 'spec') { renderCoach(); renderLivingPost(); }
    loadThread().catch(() => null);
  } finally { $('#coach-send').disabled = false; }
}
let saveTimer = null;
function saveSpecSoon() { clearTimeout(saveTimer); saveTimer = setTimeout(() => saveSpec().catch(() => {}), 600); }
$('#spec-form').addEventListener('input', () => {
  const spec = readSpecForm();
  keepSpecDraft({ spec });
  renderDraftText(spec);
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
  await refreshProject();
  return result;
}

function renderCoach() {
  const log = $('#coach-log');
  log.textContent = '';
  for (const turn of state.project?.coach || []) {
    const li = document.createElement('li');
    li.className = turn.role === 'coach' ? 'from-coach' : 'from-reader';
    const who = document.createElement('strong'); who.textContent = turn.role === 'coach' ? 'AI coach: ' : 'You: ';
    const text = document.createElement('span'); text.textContent = turn.text;
    li.append(who, text);
    const cost = turn.role === 'coach' ? replyCostText(turn) : '';
    if (cost) { const small = document.createElement('small'); small.className = 'reply-cost'; small.textContent = cost; li.appendChild(small); }
    if (turn.questions?.length) { const ul = document.createElement('ul'); for (const q of turn.questions) { const qi = document.createElement('li'); qi.textContent = q; ul.appendChild(qi); } li.appendChild(ul); }
    if (turn.takes?.length) {
      const ul = document.createElement('ul');
      for (const t of turn.takes) {
        const ti = document.createElement('li');
        const name = document.createElement('strong'); name.textContent = t.name;
        const summary = document.createElement('span'); summary.textContent = ` ${t.summary}`;
        ti.append(name, summary); ul.appendChild(ti);
      }
      li.appendChild(ul);
    }
    log.appendChild(li);
  }
  const left = state.project?.turnsLeft ?? 6;
  $('#coach-turns').textContent = `${left} of 6 coach questions left.`;
  $('#coach-cap').hidden = left > 0;
  $('#coach-send').disabled = left <= 0;
}
function renderSpec() {
  renderStarters();
  if (state.project?.spec) fillSpecForm(state.project.spec); else if (!$$('#behaviors li').length) fillSpecForm({});
  renderCoach();
  renderLivingPost();
}
livePrivacy($('#coach-input'), $('#coach-privacy'));
async function sendCoach(message) {
  const err = $('#coach-error');
  clearError(err);
  if (!message.trim()) return showError(err, 'Say something to the coach first.');
  if (!screenText(message).ok) return showError(err, 'That looks like private information. Keep private stuff private. Use a nickname or make up the details.');
  try {
    $('#coach-send').disabled = true;
    term('$ coach: asking the AI coach');
    await api('POST', `/api/projects/${state.projectId}/spec-turn`, { message, turn: (state.project?.coachTurns ?? 0) + 1 });
    $('#coach-input').value = '';
    updateLimitNote($('#coach-input'));
    dropSpecDraft('coachInput');
    const status = await pollUntilDone({ slowEl: $('#coach-slow') });
    await refreshProject();
    renderSpec();
    if (status.status !== 'done') showError(err, status.message || "Well, that didn't work. Let's see if we can figure out why.");
    else announce('The coach answered.');
  } catch (error) {
    if (error.data?.error === 'turn_cap') { $('#coach-cap').hidden = false; }
    showError(err, error);
  } finally { $('#coach-send').disabled = (state.project?.turnsLeft ?? 0) <= 0; loadThread().catch(() => null); showStageBudget(); }
}
$('#coach-send').addEventListener('click', () => sendCoach($('#coach-input').value));
$('#cap-review').addEventListener('click', () => { $('#spec-more').open = true; $('#spec-form').scrollIntoView(); });
$('#cap-simplify').addEventListener('click', () => { $$('#behaviors li').slice(1).forEach((li) => li.remove()); saveSpecSoon(); $('#spec-more').open = true; $('#spec-form').scrollIntoView(); });
$('#cap-stop').addEventListener('click', () => { location.href = 'guide.html'; });
$('#spec-fix-words').addEventListener('click', () => {
  const words = $('#correction-input').value.trim();
  if (words) sendCoach(`What you got wrong: ${words}`); else $('#thread-input').focus();
});
$('#spec-nothing').addEventListener('click', async () => {
  const err = $('#spec-error');
  try {
    await saveSpec();
    if (!state.project.specComplete) return showError(err, 'The plan is missing something. Fill in every part first.');
    showSendPage();
  } catch (error) { showError(err, error); }
});

// ------------------------------------------------------------------ approve and build

function specView(dl, spec) {
  dl.textContent = '';
  const add = (term, value) => { const dt = document.createElement('dt'); dt.textContent = term; const dd = document.createElement('dd'); dd.textContent = value; dl.append(dt, dd); };
  add('Title', spec.title); add('For', spec.for_whom); add('The moment', spec.moment); add('Look', spec.look);
  for (const b of spec.behaviors || []) add(`Check ${b.id}`, `When ${b.when}, then ${b.then}.`);
  if (spec.words_to_include?.length) add('Words to include', spec.words_to_include.join(' / '));
  if (spec.out_of_scope?.length) add('Leave out', spec.out_of_scope.join(' / '));
}
function tier() { return spendTier(); }

// ------------------------------------------------------------------ waiting (status polling)

// The approved words for any wait past 10 seconds.
const SLOW = 'This part can take a minute. You can leave and come back to this page in this same browser. Your gift will still be here.';

// Polls the tiny status route: 2 s backing off to 5 s, paused while the tab is hidden. With slowEl, the SLOW line shows
// there once the wait passes 10 seconds and goes away when it ends.
function pollUntilDone({ onTick = () => {}, slowEl = null } = {}) {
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
const TERM_EVENT = { plan: '> plan', read: '> read', write: '> write', run: '> run', fix: '> fix', done: '\u2713', error: '\u2717' };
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
    term(e.kind === 'test' ? text : `${TERM_EVENT[e.kind] || '>'} ${text}`.trim());
    const li = document.createElement('li');
    li.dataset.kind = String(e.kind);
    li.textContent = `${FORUM_EVENT[e.kind] || 'Step'}: ${text}`;
    list.append(li);
  }
}
async function waitForBuild({ stay = false } = {}) {
  $('form[data-spend]').hidden = true;
  $('#spend-try').hidden = true;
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
  await renderSend().catch(() => null);
  showStageBudget();
  loadThread().catch(() => null);
  // A fallback to a different AI needs a fresh approval; the next approve names that provider.
  state.provider = status.errorCode === 'reapprove' && status.reapprove ? status.reapprove.provider : undefined;
  $('form[data-spend]').hidden = false;
  if (status.status === 'done' || status.status === 'check_pending') {
    if (status.kind !== 'agent_build') {
      term('$ checking safety rules: passed');
      term('$ writing gift.html');
    }
    term('$ waiting for you');
    announce('Done. Your gift is at the top of the post: try it, comment to change it, or share it.');
    // A reader who already tried it and moved on to sharing stays there: the
    // build finishing late must not yank them back and hide the share controls.
    if (state.step !== 'give') go('try');
    return;
  }
  // A stopped build returns to the Spend post, where the reason and the retry live.
  if (state.step !== 'send') go('send', { focus: false });
  await renderSend();
  term(`$ stopped: ${status.status}`);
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
      ev.textContent = `Based on: ${item.evidenceIds.map((id) => evidence.get(id) || id).join(' ')}`;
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
  if (!ended || state.step === 'start') { box.hidden = true; return; }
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
$('#send-retry').addEventListener('click', () => showSendPage());
$('#send-simplify').addEventListener('click', () => { go('spec'); $('#thread-input').focus(); });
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
  if (giftFrame().getAttribute('src') !== p.rawUrl) setGiftSrc(p.rawUrl);
  // The approved plan stays on screen in both skins. Titles can hold HTML, so it's text only.
  $('#try-plan-title').textContent = p.spec?.title || '';
  specView($('#try-spec'), p.spec || {});
  $('#gift-note').hidden = true;
  const pending = $('#try-pending');
  pending.hidden = p.moderation !== 'pending' && p.moderation !== 'hosting_restricted';
  pending.textContent = p.moderation === 'pending' ? 'Safety check pending. You can try your gift now. Sharing and download open up once the check runs.' : 'Download only for this one. You can download it, but it can\'t get a share link.';
  $('#try-recheck').hidden = p.moderation !== 'pending';
  const checks = $('#checks');
  checks.textContent = '';
  for (const b of p.spec?.behaviors || []) {
    const li = document.createElement('li');
    li.dataset.behavior = b.id;
    const text = document.createElement('p'); text.id = `check-text-${b.id}`; text.textContent = `When ${b.when}, then ${b.then}.`;
    // Plan 2.x: each spec behavior has its own checkbox, "Did this work?".
    const yes = document.createElement('label'); const yi = document.createElement('input'); yi.type = 'checkbox'; yi.name = `check-${b.id}`; yi.value = 'yes';
    yi.setAttribute('aria-describedby', text.id); yes.append(yi, ' Did this work?');
    const no = document.createElement('button'); no.type = 'button'; no.className = 'link'; no.textContent = 'Not yet';
    no.setAttribute('aria-describedby', text.id);
    no.addEventListener('click', () => { yi.checked = false; $('#fix-tapped').value = b.when; $('#fix-expected').value = b.then; const input = $('#thread-input'); if (!input.value) { input.value = `When ${b.when}, I expected: ${b.then}. That did not happen.`; updateLimitNote(input); } input.focus(); input.scrollIntoView({ block: 'center' }); });
    li.append(text, yes, no);
    checks.appendChild(li);
  }
  const versions = $('#versions');
  versions.textContent = '';
  for (const v of p.versions || []) {
    const li = document.createElement('li');
    const label = document.createElement('span');
    label.textContent = `Version ${v.n}${v.summary === 'fix' ? ' (a fix)' : ''}${v.n === p.currentVersion ? ', the one you see now' : ''}`;
    li.appendChild(label);
    if (v.n !== p.currentVersion) {
      const back = document.createElement('button'); back.type = 'button'; back.textContent = `Go back to version ${v.n}`;
      back.addEventListener('click', async () => { await api('POST', `/api/projects/${state.projectId}/revert/${v.n}`); await refreshProject(); renderTry(); announce(`Back to version ${v.n}.`); });
      li.appendChild(back);
    }
    versions.appendChild(li);
  }
  $('#build-status').textContent = p.currentVersion
    ? `Build status: version ${p.currentVersion} is ready to try at the top of this post.${p.job ? ` Last job: ${p.job.kind}, ${STATUS_WORDS[p.job.status] || p.job.status}.` : ''}`
    : 'Build status: no version yet.';
  fillBuildTries();
  $('#fresh').hidden = (p.fixesSinceConfirm || 0) < 2;
  renderFixCard();
  const fixEst = state.thread?.estimate;
  $('#fix-cost').textContent = `Estimate, not a charge: a typical fix uses about ${money(fixEst?.fastFixTypicalMicros ?? state.config?.expected?.fast ?? 100_000)} (${fixEst ? `based on ${fixEst.basis}` : "the server's typical Fast figure"}), out of your per-person budget for everything here. The exact amount shows in your tries after it runs.`;
}
// Per-try cost where the server links a job to what it charged (the /send turns, chargedMicros). A fix try is
// the comment-to-revise path, so its cost is the cost of that comment's revision. No linkage, no invented number.
async function fillBuildTries() {
  const list = $('#build-tries');
  if (!list || !state.projectId) return;
  let data;
  try { data = await api('GET', `/api/projects/${state.projectId}/send`); } catch { return; }
  state.send = data;
  renderFixCard();
  list.textContent = '';
  if (!data.turns?.length) { const li = document.createElement('li'); li.textContent = 'No tries yet, so nothing spent on building.'; list.appendChild(li); return; }
  for (const t of data.turns) {
    const li = document.createElement('li');
    li.textContent = `${t.tier === 'best' ? 'Best' : 'Fast'} ${t.operation === 'fix' ? 'fix (from your comment)' : t.operation}: this try cost you ${money(t.chargedMicros ?? t.usedMicros)} of the ${money(t.budgetMicros)} you allowed, ${STATUS_WORDS[t.status] || t.status}${t.version ? `, version ${t.version}` : ''}.`;
    list.appendChild(li);
  }
}
for (const id of ['fix-tapped', 'fix-expected', 'fix-got']) livePrivacy($(`#${id}`), $('#fix-privacy'));
// A fix is approved in the Build post (or, for readers who opened it, the detailed
// form under the hood). Either way the tier comes from the post's always-visible
// picker, so a Best version never dead-ends on a Fast approval the server refuses.
async function askFix(freshStart, { report: given = null, errEl = null } = {}) {
  const err = errEl || $('#fix-error');
  clearError(err);
  const report = given || { tapped: $('#fix-tapped').value.trim(), expected: $('#fix-expected').value.trim(), got: $('#fix-got').value.trim() };
  if (!report.tapped || !report.expected || !report.got) return showError(err, 'Comment below what to change first, or fill in what you did, what you expected, and what actually happened.');
  try {
    const budgetMicros = fixBudget();
    if (!budgetMicros) throw new Error('Reload to check the cost before approving a fix.');
    const approval = await api('POST', `/api/projects/${state.projectId}/approve`, { ...reviewedPlan(), expectedSourceVersion: state.project.currentVersion, budgetMicros, tier: fixTier(), operation: 'fix', provider: state.provider });
    const token = await turnstileToken('turnstile-fix', 'build');
    term('$ asking the AI to fix it');
    await api('POST', `/api/projects/${state.projectId}/fix`, { ...report, error: state.lastGiftError, tier: approval.tier, turnstileToken: token, approvalId: approval.approvalId, freshStart, applyProposalEntryId: state.applyProposalEntryId || undefined });
    state.pendingFix = null;
    state.applyProposalEntryId = null;
    go('try');
    await loadThread().catch(() => null);
    await waitForBuild();
  } catch (error) { showError(err, error); }
}
$('#fix-button').addEventListener('click', () => askFix(false));
$('#fresh-button').addEventListener('click', () => askFix(true));
$('#fix-approve').addEventListener('click', () => askFix(false, {
  report: { tapped: 'I tried the gift', expected: 'It works the way the plan says', got: state.pendingFix || '' },
  errEl: $('#fix-card-error'),
}));
$('#fix-card-fresh').addEventListener('click', () => askFix(true, {
  report: { tapped: 'I tried the gift', expected: 'It works the way the plan says', got: state.pendingFix || 'The last fixes did not land. Start fresh from the plan.' },
  errEl: $('#fix-card-error'),
}));
$('#try-spend').addEventListener('click', () => showSendPage());
$('#try-good').addEventListener('click', async () => {
  try { await api('POST', `/api/projects/${state.projectId}/confirm`, { works: true }); } catch {}
  go('give');
});
$('#try-recheck').addEventListener('click', async () => {
  try { await api('POST', `/api/projects/${state.projectId}/recheck`, {}); await pollUntilDone({ slowEl: $('#recheck-slow') }); } catch {}
  await refreshProject(); renderTry(); showStageBudget(); loadThread().catch(() => null);
});

// ------------------------------------------------------------------ give

function renderGive() {
  const share = state.project?.share;
  $('#gift-stage').hidden = !state.project?.currentVersion;
  if (state.project?.rawUrl && giftFrame().getAttribute('src') !== state.project.rawUrl) setGiftSrc(state.project.rawUrl);
  $('#give-plan-title').textContent = state.project?.spec?.title || '';
  $('#share-before').hidden = Boolean(share && state.shareShown);
  $('#share-after').hidden = !(share && state.shareShown);
}
$('#share-back').addEventListener('click', () => go('try'));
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
$('#download-button').addEventListener('click', async () => {
  const err = $('#download-error');
  clearError(err);
  const response = await fetch(`/api/projects/${state.projectId}/download`, { credentials: 'same-origin' });
  if (!response.ok) { let m = 'That download didn\'t work.'; try { m = (await response.json()).message; } catch {} return showError(err, m); }
  const blob = await response.blob();
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  // A Best (bundle) version downloads as a zip of its files; a Fast one as its single page.
  a.download = (response.headers.get('content-type') || '').startsWith('application/zip') ? 'gift.zip' : 'gift.html';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
});
$('#keep-button').addEventListener('click', async () => {
  try {
    const { recoveryCode } = await api('POST', `/api/projects/${state.projectId}/keep`, {});
    const box = $('#keep-code'); box.textContent = `Your recovery code: ${recoveryCode}. Write it down. It's the only way to ask for this copy back.`; box.hidden = false;
  } catch (error) { showError($('#share-error'), error); }
});
$('#delete-button').addEventListener('click', () => { $('#delete-confirm').hidden = false; $('#delete-yes').focus(); });
$('#delete-no').addEventListener('click', () => { $('#delete-confirm').hidden = true; });
$('#delete-yes').addEventListener('click', async () => {
  await api('DELETE', `/api/projects/${state.projectId}`);
  state.project = null; state.projectId = null;
  history.replaceState(null, '', location.pathname);
  go('start');
  announce('Deleted from the live site.');
});
for (const b of $$('.export-button')) b.addEventListener('click', () => {
  const text = exportText({ see: state.project?.see, spec: state.project?.spec });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/markdown' }));
  a.download = 'build-it-yourself.md';
  document.body.appendChild(a); a.click(); a.remove();
});

for (const b of $$('.start-over')) b.addEventListener('click', async () => {
  state.project = null; state.projectId = null; state.approval = null; state.shareShown = false;
  for (let i = 0; i < 3; i++) $(`#q${i}`).value = '';
  fillSpecForm({});
  try { const p = await api('POST', '/api/projects', { skin: document.documentElement.dataset.skin }); state.projectId = p.id; await refreshProject(); go('see'); }
  catch { go('start'); }
});


// ------------------------------------------------------------------ stage budgets (See, Spec and Send)
// Search results, pasted feedback and model drafts are third-party text: every piece goes in with textContent.

const DRAFT_LABEL = "Model output, review required. It can't approve or change anything.";
const FEEDBACK_LABEL = 'Pasted from another chat. Treat it as a suggestion.';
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
function replyCostText(m) {
  if (!m || m.costMicros === undefined || m.costMicros === null) return '';
  const tokens = m.tokens && (m.tokens.inputTokens !== null || m.tokens.outputTokens !== null)
    ? ` · ${(m.tokens.inputTokens ?? 0).toLocaleString('en-US')} tokens in, ${(m.tokens.outputTokens ?? 0).toLocaleString('en-US')} tokens out${m.tokensComplete === false ? ' (some tries did not report tokens)' : ''}`
    : ' · token count unavailable';
  const pending = m.pendingMicros > 0 ? ` · up to ${money(m.pendingMicros)} still settling` : '';
  const approx = m.approximate ? ' (approximate: includes a try charged at the reserved amount)' : '';
  return ` this reply cost ${money(m.costMicros)}${approx}${tokens}${pending}`;
}
const pid = () => state.projectId;

// One cost rendering for every refresh path (Track C): stage breakdown with labeled
// denominators, settled vs still-settling kept separate, site-paid debrief named, running
// total, per-person remainder, tokens or plainly unavailable. money() keeps sub-cent
// precision, so a real charge never reads as $0.00.
function renderCosts(b) {
  if (!b) return;
  const person = b.person ? ` That is part of your ${money(b.person.capMicros)} per-person budget for everything here; ${moneyDown(b.person.remainingMicros)} of that is left.` : '';
  for (const el of $$('[data-see-budget]')) el.textContent = `AI help used in See it!: ${money(b.see.usedMicros)} of the ${money(b.see.capMicros)} See it! stage cap.${person}`;
  for (const el of $$('[data-spec-budget]')) el.textContent = `AI help used in Spec it!: ${money(b.spec.usedMicros)} of the ${money(b.spec.capMicros)} Spec it! stage cap.${person}`;
  const line = $('#thread-costs');
  if (!line) return;
  const pending = (m) => (m > 0 ? ` (+ ${money(m)} still settling)` : '');
  const tokens = b.tokens && (b.tokens.inputTokens !== null || b.tokens.outputTokens !== null)
    ? `${(b.tokens.inputTokens ?? 0).toLocaleString('en-US')} tokens in, ${(b.tokens.outputTokens ?? 0).toLocaleString('en-US')} out${b.tokensComplete === false ? ' (some calls did not report tokens)' : ''}`
    : '';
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
    chip(`Build it! ${money(b.send.settledMicros)}${pending(b.send.pendingMicros)}`),
  );
  if (b.debrief.settledMicros > 0 || b.debrief.pendingMicros > 0) {
    line.appendChild(chip(`debrief ${money(b.debrief.settledMicros)}${pending(b.debrief.pendingMicros)} (paid by the site)`));
  }
  line.appendChild(chip(`Total settled ${money(b.settledMicros)}${pending(b.pendingMicros)}`
    + (b.person ? ` of your ${money(b.person.capMicros)} budget, ${moneyDown(b.person.remainingMicros)} left` : ''), 'cost-chip-total'));
  if (tokens) line.appendChild(chip(tokens));
  summaryMoney = `${money(b.settledMicros)} spent${b.pendingMicros > 0 ? ` (+${money(b.pendingMicros)} settling)` : ''}`
    + (b.person ? ` · ${moneyDown(b.person.remainingMicros)} left` : '');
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

// ---- See: the Vision Quest coach (Issue 4's interview, in this app's clothes)

async function renderSeeStage() {
  showStageBudget();
  for (const box of $$('.search-box[data-stage="see"]')) renderSearch(box);
  if (!pid()) return;
  try { await loadQuestCoach(); } catch {}
}
async function loadQuestCoach() {
  state.coach = await api('GET', `/api/projects/${pid()}/quest-coach`);
  renderQuestCoach();
}
function coachBubble(role, text, meta = null) {
  const log = $('#quest-coach-log');
  const li = document.createElement('li');
  li.className = role === 'user' ? 'me' : 'ai';
  li.textContent = text;
  const cost = role === 'assistant' ? replyCostText(meta) : '';
  if (cost) { const small = document.createElement('small'); small.className = 'reply-cost'; small.textContent = cost; li.appendChild(small); }
  log.appendChild(li);
}
function renderQuestCoach() {
  const c = state.coach;
  if (!c) return;
  const log = $('#quest-coach-log');
  log.textContent = '';
  coachBubble('assistant', c.opener);
  for (const m of c.messages) coachBubble(m.role, m.content, m);
  log.scrollTop = log.scrollHeight;
  $('#quest-coach-ask').hidden = c.done;
  $('#quest-coach-finish').hidden = !c.canFinish;
  $('#quest-coach-done').hidden = !c.done;
  renderCoachSidebar(c);
  renderLivingPost();
}
// The sidebar renders only what the coach view already carries: the project's own records and the ledger's
// budget block. Rendering it never calls anything.
function renderCoachSidebar(c) {
  const s = c.sidebar;
  const openCount = s.assumptions.filter((a) => a.status === 'open').length;
  $('#coach-side-summary').textContent = `${s.confirmed.length} confirmed, ${openCount} ${openCount === 1 ? 'assumption' : 'assumptions'}, ${s.unanswered.length} still to talk about. ${money(c.budget.usedMicros)} of the ${money(c.budget.capMicros)} See it! stage cap used.`;
  const fill = (id, items, empty, make) => {
    const ul = $(id); ul.textContent = '';
    if (!items.length) { const li = document.createElement('li'); li.textContent = empty; ul.appendChild(li); return; }
    for (const item of items) ul.appendChild(make(item));
  };
  fill('#coach-confirmed', s.confirmed, 'Nothing confirmed yet.', (item) => {
    const li = document.createElement('li');
    li.textContent = `${item.label}: ${item.value} `;
    const src = document.createElement('span'); src.className = 'hint';
    src.textContent = item.source === 'import' ? '(from what you brought)' : item.source === 'reader' ? '(you settled this)' : '(from the conversation)';
    li.appendChild(src);
    return li;
  });
  fill('#coach-assumptions', s.assumptions, 'None so far.', (a) => {
    const li = document.createElement('li');
    const text = document.createElement('span');
    text.textContent = a.status === 'confirmed' ? `${a.value || a.text} (you said that's right)` : a.status === 'rejected' ? `${a.text} (you said no)` : a.text;
    li.appendChild(text);
    if (a.status === 'open') {
      const yes = document.createElement('button'); yes.type = 'button'; yes.className = 'link'; yes.textContent = "That's right";
      yes.addEventListener('click', () => correctAssumption(a.id, 'confirm'));
      const fix = document.createElement('button'); fix.type = 'button'; fix.className = 'link'; fix.textContent = 'Fix it';
      fix.addEventListener('click', () => {
        const input = document.createElement('input'); input.maxLength = 1000; input.value = a.text; input.setAttribute('aria-label', 'Your corrected version');
        const save = document.createElement('button'); save.type = 'button'; save.className = 'link'; save.textContent = 'Save';
        save.addEventListener('click', () => { if (input.value.trim()) correctAssumption(a.id, 'confirm', input.value.trim()); });
        li.replaceChildren(text, input, save);
        input.focus();
      });
      const no = document.createElement('button'); no.type = 'button'; no.className = 'link'; no.textContent = 'Not right';
      no.addEventListener('click', () => correctAssumption(a.id, 'reject'));
      li.append(' ', yes, ' ', fix, ' ', no);
    }
    return li;
  });
  fill('#coach-open', s.unanswered, 'Nothing. The coach has what it needs.', (a) => {
    const li = document.createElement('li'); li.textContent = a.question; return li;
  });
  fill('#coach-imported', s.imported.sources, 'Nothing brought in yet.', (i) => {
    const li = document.createElement('li'); li.textContent = `${i.source} (${i.kind})`; return li;
  });
  if (s.imported.hasAssessment) {
    const li = document.createElement('li');
    li.textContent = `The check settled ${s.imported.settled.length} ${s.imported.settled.length === 1 ? 'thing' : 'things'} and left ${s.imported.openCount} open.`;
    $('#coach-imported').appendChild(li);
  }
  $('#coach-budget').textContent = c.person.remainingMicros === null || c.person.remainingMicros === undefined
    ? `AI help for See it!: ${money(c.budget.usedMicros)} of the ${money(c.budget.capMicros)} See it! stage cap used.`
    : `AI help for See it!: ${money(c.budget.usedMicros)} of the ${money(c.budget.capMicros)} See it! stage cap used. You have ${moneyDown(c.person.remainingMicros)} left of your per-person budget for everything here.`;
}
async function correctAssumption(id, action, text) {
  const err = $('#quest-coach-error');
  clearError(err);
  try {
    state.coach = await api('POST', `/api/projects/${pid()}/quest-coach/correct`, { id, action, ...(text ? { text } : {}) });
    renderQuestCoach();
    announce('Saved. The coach will go with that.');
  } catch (error) { showError(err, error); }
}
livePrivacy($('#quest-coach-input'), $('#quest-coach-privacy'));
livePrivacy($('#thread-input'), $('#thread-privacy'));
let coachBusy = false;
async function sendCoachMessage() {
  const err = $('#quest-coach-error');
  clearError(err);
  const input = $('#quest-coach-input');
  const text = input.value.trim();
  if (!text || coachBusy) return;
  coachBusy = true;
  $('#quest-coach-send').disabled = true;
  try {
    term('$ see: coach turn');
    const status = await runHelper(`/api/projects/${pid()}/quest-coach`, { message: text });
    if (status.status !== 'done') return showError(err, status.message || "Well, that didn't work. Let's see if we can figure out why.");
    input.value = '';
    updateLimitNote(input);
    await loadQuestCoach();
    $('#quest-coach-input').focus();
  } catch (error) { showError(err, error); }
  finally { coachBusy = false; $('#quest-coach-send').disabled = false; loadThread().catch(() => null); showStageBudget(); }
}
$('#quest-coach-send').addEventListener('click', sendCoachMessage);
$('#quest-coach-input').addEventListener('keydown', (event) => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); sendCoachMessage(); } });
async function finishCoach() {
  const err = $('#quest-coach-error');
  clearError(err);
  $('#quest-coach-finish').disabled = true;
  try {
    term('$ see: turning the conversation into the plan answers');
    const status = await runHelper(`/api/projects/${pid()}/quest-coach/finish`, {});
    if (status.status !== 'done') { showError(err, status.message || "Well, that didn't work. Let's see if we can figure out why."); return false; }
    await loadQuestCoach();
    await refreshProject();
    announce('Done. Your answers are saved and the plan post has them.');
    return true;
  } catch (error) { showError(err, error); return false; }
  finally { $('#quest-coach-finish').disabled = false; loadThread().catch(() => null); showStageBudget(); }
}
$('#quest-coach-finish').addEventListener('click', finishCoach);
$('#see-download').addEventListener('click', () => download(`/api/projects/${pid()}/see.md`, 'see.md').catch((e) => showError($('#quest-coach-error'), e)));
$('#quest-on').addEventListener('click', async () => { await refreshProject(); go('spec'); });
$('#coach-export').addEventListener('click', () => download(`/api/projects/${pid()}/export?format=zip`, 'my-project.zip').catch((e) => showError($('#quest-coach-error'), e)));
// The sidebar collapses to its summary line. It starts collapsed on a narrow screen; the toggle works anywhere.
$('#coach-side-toggle').addEventListener('click', () => {
  const body = $('#coach-side-body');
  const open = body.hidden;
  body.hidden = !open;
  $('#coach-side-toggle').setAttribute('aria-expanded', String(open));
});
if (window.matchMedia && window.matchMedia('(max-width: 40rem)').matches) {
  $('#coach-side-body').hidden = true;
  $('#coach-side-toggle').setAttribute('aria-expanded', 'false');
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
attachMic($('#quest-coach-mic'), $('#quest-coach-input'));
attachMic($('#thread-mic'), $('#thread-input'));

// ---- bounded search (See and Spec)

async function renderSearch(box) {
  if (!pid()) return;
  let data;
  try { data = await api('GET', `/api/projects/${pid()}/search?stage=${box.dataset.stage}`); } catch { return; }
  $('.search-used', box).textContent = data.connected ? `${data.used} of ${data.max} searches used. Each one that runs is a flat ${money(data.chargeMicros ?? 2000)} charge; a failed search costs nothing.` : "Search isn't connected here, so nothing gets checked.";
  $('.search-go', box).disabled = data.connected && data.used >= data.max;
  const list = $('.search-results', box);
  list.textContent = '';
  $('.search-label', box).hidden = !data.results.length;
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
}
for (const box of $$('.search-box')) {
  $('.search-go', box).addEventListener('click', async () => {
    const err = $('.search-error', box);
    clearError(err);
    const query = $('.search-q', box).value.trim();
    if (query.length < 3) return showError(err, 'Search for at least 3 characters.');
    if (!screenText(query).ok) return showError(err, 'That looks like private information. Keep private stuff private. Use a nickname or make up the details.');
    $('.search-go', box).disabled = true;
    try {
      term(`$ search (${box.dataset.stage}): ${query}`);
      const status = await runHelper(`/api/projects/${pid()}/search`, { stage: box.dataset.stage, query });
      if (status.status === 'done' && status.result && status.result.n === null) showError(err, "Search isn't connected here, so nothing was checked.");
      else if (status.status !== 'done') showError(err, status.message || "Search didn't answer.");
      $('.search-q', box).value = '';
    } catch (error) { showError(err, error); } finally { $('.search-go', box).disabled = false; await renderSearch(box); showStageBudget(); }
  });
}

// ---- Spec: the files, outside feedback and revise

async function renderSpecStage() {
  showStageBudget();
  if (pid()) loadQuestCoach().catch(() => {});
  for (const box of $$('.search-box[data-stage="spec"]')) renderSearch(box);
  renderFeedback();
}
$('#spec-md').addEventListener('click', () => download(`/api/projects/${pid()}/spec.md`, 'spec.md').catch((e) => showError($('#feedback-error'), e)));
$('#spec-prompt').addEventListener('click', async () => {
  try {
    const { prompt } = await api('GET', `/api/projects/${pid()}/spec/export`);
    const box = $('#spec-prompt-text');
    box.value = prompt; box.hidden = false; $('#spec-prompt-label').hidden = false;
    box.focus(); box.select();
  } catch (error) { showError($('#feedback-error'), error); }
});
livePrivacy($('#feedback-text'), $('#feedback-privacy'));
async function renderFeedback() {
  if (!pid()) return;
  let data;
  try { data = await api('GET', `/api/projects/${pid()}/spec/feedback`); } catch { return; }
  state.feedback = data;
  const list = $('#feedback-list');
  list.textContent = '';
  for (const r of data.rounds) {
    const li = document.createElement('li');
    const head = document.createElement('p'); head.textContent = `Round ${r.round}, from ${r.source}. ${FEEDBACK_LABEL}`;
    const body = document.createElement('p'); body.className = 'pasted'; body.textContent = r.text;
    li.append(head, body);
    list.appendChild(li);
  }
  $('#feedback-save').disabled = data.rounds.length >= data.max;
  $('#revise-button').hidden = !data.rounds.length;
  $('#revise-button').disabled = data.revisesUsed >= data.revisesMax;
  $('#revise-left').textContent = data.rounds.length ? `${data.revisesUsed} of ${data.revisesMax} revisions used. ${data.rounds.length} of ${data.max} rounds of feedback saved.` : '';
}
$('#feedback-save').addEventListener('click', async () => {
  const err = $('#feedback-error');
  clearError(err);
  const source = $('#feedback-source').value.trim() || 'Another chat';
  const text = $('#feedback-text').value;
  if (!text.trim()) return showError(err, 'Paste what the other chat said first.');
  if (!screenText(text).ok) return showError(err, 'That looks like private information. Keep private stuff private. Use a nickname or make up the details.');
  try {
    await api('POST', `/api/projects/${pid()}/spec/feedback`, { source, text });
    $('#feedback-text').value = '';
    updateLimitNote($('#feedback-text'));
    announce('Feedback saved.');
  } catch (error) { showError(err, error); }
  renderFeedback();
});
function showProposal(result) {
  state.proposal = result.proposal;
  $('#revise-proposal').hidden = false;
  $('#revise-proposal .draft-label').textContent = result.label || DRAFT_LABEL;
  const list = $('#revise-changes'); list.textContent = '';
  for (const c of result.changes || []) { const li = document.createElement('li'); li.textContent = `${c.part}: ${c.why}`; list.appendChild(li); }
  specView($('#revise-spec'), result.proposal || {});
}
$('#revise-button').addEventListener('click', async () => {
  const err = $('#feedback-error');
  clearError(err);
  const ids = (state.feedback?.rounds || []).slice(-3).map((r) => r.feedbackId);
  $('#revise-button').disabled = true;
  try {
    term('$ spec: asking the AI to revise the plan');
    const status = await runHelper(`/api/projects/${pid()}/spec/revise`, { feedbackIds: ids });
    if (status.status !== 'done' || !status.result) showError(err, status.message || "Well, that didn't work. Let's see if we can figure out why.");
    else { showProposal(status.result); announce('A revised plan is ready to review. Nothing changed yet.'); }
  } catch (error) { showError(err, error); } finally { renderFeedback(); showStageBudget(); }
});
$('#revise-use').addEventListener('click', async () => {
  if (!state.proposal) return;
  try {
    await api('PUT', `/api/projects/${pid()}/spec`, { spec: state.proposal });
    state.approval = null; state.proposal = null;
    await refreshProject();
    fillSpecForm(state.project.spec || {});
    $('#revise-proposal').hidden = true;
    renderLivingPost();
    loadThread().catch(() => null);
    announce('Your plan now uses the revision.');
  } catch (error) { showError($('#feedback-error'), error); }
});
$('#revise-keep').addEventListener('click', () => { state.proposal = null; $('#revise-proposal').hidden = true; });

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
  $('#spend-try').hidden = !state.project?.currentVersion;
  // The Spend post's intro already says pick, set, press Send it; the status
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
  let data;
  try { data = await api('GET', `/api/projects/${pid()}/send`); } catch { return; }
  state.send = data;
  renderStepper();
  // What the reader was charged (not the site-paid safety check), so Spent, Getting ready and left add up.
  $('#spend-line').textContent = `Spent on building and discussing so far: ${money(data.charged?.sendMicros ?? data.spentMicros)}. You have ${moneyDown(data.person.remainingMicros)} left of your ${money(data.person.capMicros)} per-person budget for everything here.`;
  const prep = $('[data-prep]');
  prep.hidden = !data.prep;
  if (data.prep) prep.textContent = `Getting ready cost ${money(data.prep.spentMicros)}. ${moneyDown(data.person.remainingMicros)} is yours to build with.`;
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
  const err = $('#spend-error');
  clearError(err);
  const raw = $('#spend-budget').value.trim();
  const dollarsIn = Number(raw);
  if (!raw || !Number.isFinite(dollarsIn)) return showError(err, 'Type a budget in dollars, like 0.50.');
  const budgetMicros = Math.round(dollarsIn * 100) * 10_000;
  const button = $('#spend-send');
  button.disabled = true;
  try {
    const t = spendTier();
    const approval = await api('POST', `/api/projects/${pid()}/approve`, { ...reviewedPlan(), tier: t, operation: 'build', budgetMicros, provider: state.provider });
    const token = await turnstileToken('turnstile-build', 'build');
    term(`$ send: ${t === 'best' ? 'Best' : 'Fast'}, up to ${money(budgetMicros)}`);
    await api('POST', `/api/projects/${pid()}/build`, { tier: approval.tier, turnstileToken: token, approvalId: approval.approvalId, specHash: approval.specHash, applyProposalEntryId: state.applyProposalEntryId || undefined });
    state.applyProposalEntryId = null;
    go('try');
    await loadThread().catch(() => null);
    await waitForBuild();
  } catch (error) {
    if (error.data?.error === 'turnstile') showError(err, `${error.message} If you're inside the LinkedIn app, tap the menu and choose Open in browser.`);
    else showError(err, error);
  } finally { button.disabled = false; }
});
$('#spend-try').addEventListener('click', async () => { await refreshProject(); go('try'); });

// ------------------------------------------------------------------ CONTRACT v5: bring your own context

const KIND_WORDS = { chat: 'a chat', research: 'research', spec: 'a plan', notes: 'notes' };
const FLAG_WORDS = { key: 'a key', password: 'a password', card: 'a card number', account: 'an account number', email: 'an email address', phone: 'a phone number', ssn: 'an ID number', address: 'a street address', birthday: 'a birth date' };
const kb = (bytes) => (bytes < 1024 ? `${bytes} bytes` : `${Math.round(bytes / 1024)} KB`);

async function renderImports() {
  if (!pid()) return;
  loadThread().catch(() => null);
  let data;
  try { data = await api('GET', `/api/projects/${pid()}/imports`); } catch { return; }
  state.imports = data;
  if (data.assessmentState?.status === 'assessing') watchAssessment();
  const list = $('#import-list');
  list.textContent = '';
  for (const imp of data.imports) {
    const li = document.createElement('li');
    li.dataset.importId = imp.id;
    const title = document.createElement('p');
    const strong = document.createElement('strong'); strong.textContent = imp.source;
    title.append(strong, ` (${KIND_WORDS[imp.kind] || imp.kind}, ${kb(imp.keptBytes)}${imp.fileName && imp.fileName !== imp.source ? `, from ${imp.fileName}` : ''})`);
    li.appendChild(title);
    if (imp.trimmed) {
      const t = document.createElement('p'); t.className = 'trimmed'; t.setAttribute('data-import-trimmed', '');
      t.textContent = imp.trimmedNote || `We kept the first ${Math.floor(imp.keptBytes / 1024)} KB of this one. The rest didn't fit.`;
      li.appendChild(t);
    }
    for (const flag of imp.privacy?.flags || []) {
      const f = document.createElement('p'); f.className = 'flag'; f.setAttribute('data-import-flag', flag.type);
      f.textContent = imp.confirmed
        ? `This has what looks like ${FLAG_WORDS[flag.type] || 'something private'} (${flag.excerpt}). You said it's okay to send the rest. We'll still hide the private-looking part before anything is sent.`
        : `This has what looks like ${FLAG_WORDS[flag.type] || 'something private'} (${flag.excerpt}). It won't go to the AI unless you say it's okay. Even then, we'll hide the private-looking part before anything is sent.`;
      li.appendChild(f);
    }
    const actions = document.createElement('div'); actions.className = 'actions';
    const kindLabel = document.createElement('label'); kindLabel.className = 'sr-only'; kindLabel.htmlFor = `kind-${imp.id}`; kindLabel.textContent = `What ${imp.source} is`;
    const kind = document.createElement('select'); kind.id = `kind-${imp.id}`;
    for (const [v, w] of Object.entries(KIND_WORDS)) { const o = document.createElement('option'); o.value = v; o.textContent = w[0].toUpperCase() + w.slice(1); o.selected = v === imp.kind; kind.appendChild(o); }
    kind.addEventListener('change', () => importAction(() => api('PATCH', `/api/projects/${pid()}/imports/${imp.id}`, { kind: kind.value })));
    actions.append(kindLabel, kind);
    if (imp.privacy?.flags?.length && !imp.confirmed) {
      const ok = document.createElement('button'); ok.type = 'button'; ok.setAttribute('data-import-confirm', '');
      ok.textContent = "It's okay to send";
      ok.addEventListener('click', () => importAction(() => api('POST', `/api/projects/${pid()}/imports/${imp.id}/confirm`, {}), 'Ok. That one can go to the AI now, with the private-looking part hidden.'));
      actions.appendChild(ok);
    }
    const del = document.createElement('button'); del.type = 'button'; del.setAttribute('data-import-delete', '');
    del.textContent = 'Delete';
    del.setAttribute('aria-label', `Delete ${imp.source}`);
    del.addEventListener('click', () => importAction(() => api('DELETE', `/api/projects/${pid()}/imports/${imp.id}`), 'Deleted.'));
    actions.appendChild(del);
    li.appendChild(actions);
    list.appendChild(li);
  }
  const maxBytes = data.maxBytes ?? 100 * 1024;
  $('#import-total').textContent = `${data.imports.length} of ${data.maxImports} brought in (${Math.max(0, data.maxImports - data.imports.length)} left), ${kb(data.totalBytes)} of ${kb(maxBytes)} used (${kb(Math.max(0, maxBytes - data.totalBytes))} left).`;
  const sendable = data.imports.some((i) => i.sendable);
  const assess = $('#import-assess');
  assess.hidden = !sendable || (Boolean(data.assessedAt) && !data.changed);
  assess.textContent = data.assessedAt ? 'Check what changed' : 'Check what you brought';
  $('#import-assess-hint').hidden = assess.hidden;
  renderAssessment(state.coach?.assessment || null);
  // A flagged import needs a reader decision before it can be read. That one action
  // opens the demoted details; everything else about imports stays in the thread.
  if (data.imports.some((i) => i.privacy?.flags?.length && !i.confirmed)) {
    const more = $('[data-imports]')?.closest('.under-hood');
    if (more) more.open = true;
  }
}
function renderAssessment(a) {
  const box = $('#import-result');
  box.hidden = !a;
  if (!a) return;
  const parts = [`${a.settled.length} ${a.settled.length === 1 ? 'thing is' : 'things are'} already settled, with quotes from what you brought.`];
  const asks = a.open.length + a.assumptions.length + a.conflicts.length;
  parts.push(asks ? `${asks} ${asks === 1 ? 'question is' : 'questions are'} left for you below.` : 'Nothing is left to ask about those.');
  if (a.conflicts.length) parts.push(`${a.conflicts.length} ${a.conflicts.length === 1 ? 'place where' : 'places where'} two of your sources disagree.`);
  $('#import-summary').textContent = parts.join(' ');
}
async function importAction(fn, said = '') {
  const err = $('#import-error');
  clearError(err);
  try { await fn(); if (said) announce(said); } catch (error) { showError(err, error); showError($('#thread-error'), error); }
  await renderImports();
  await loadQuestCoach().catch(() => {});
  renderLivingPost();
  showStageBudget();
}
livePrivacy($('#import-text'), $('#import-text-privacy'));
$('#import-add').addEventListener('click', async () => {
  const err = $('#import-error');
  clearError(err);
  const text = $('#import-text').value;
  const source = $('#import-source').value.trim() || 'my notes';
  if (!text.trim()) return showError(err, 'Paste some text first.');
  $('#import-add').disabled = true;
  try {
    const imp = await api('POST', `/api/projects/${pid()}/imports`, { source, kind: $('#import-kind').value, text, stage: stageOf(state.step) || undefined });
    $('#import-text').value = ''; $('#import-source').value = '';
    term(`$ import: ${imp.source} (${kb(imp.keptBytes ?? imp.bytes)})`);
    announce(imp.trimmed ? imp.trimmedNote : `Brought in ${imp.source}.`);
  } catch (error) { showError(err, error); } finally { $('#import-add').disabled = false; }
  await renderImports();
  showStageBudget();
});
async function uploadFile(file) {
  const err = $('#import-error');
  clearError(err);
  if (!file) return;
  if (file.size > 6 * 1024 * 1024) return showError(err, 'That file is over 6 MB. Save a smaller copy, or paste the part that matters.');
  $('#import-status').textContent = `Reading ${file.name}...`;
  const form = new FormData();
  form.append('file', file, file.name);
  const attachStage = stageOf(state.step);
  if (attachStage) form.append('stage', attachStage);
  try {
    const response = await fetch(`/api/projects/${pid()}/imports/file`, { method: 'POST', body: form, credentials: 'same-origin' });
    let data = null;
    try { data = await response.json(); } catch {}
    if (!response.ok) throw new Error(data?.message || "We couldn't read that file. Paste the text or save it as PDF or a doc.");
    if (response.status === 200 && data.conversations) { showPicker(data.conversations); $('#import-status').textContent = `${data.conversations.length} conversations in that export. Pick the ones that matter.`; return; }
    term(`$ import: ${data.source} (${kb(data.keptBytes ?? data.bytes)})`);
    $('#import-status').textContent = data.trimmed ? data.trimmedNote : `Brought in ${data.source}.`;
    announce($('#import-status').textContent);
    showStageBudget(); // vision settled and/or the assessment started: refresh either way
  } catch (error) { $('#import-status').textContent = ''; showError(err, error); showError($('#thread-error'), error); }
  finally { $('#import-file').value = ''; }
  await renderImports();
  await loadQuestCoach().catch(() => {});
  renderLivingPost();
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
  const more = $('[data-imports]')?.closest('.under-hood');
  if (more) more.open = true;
  box.querySelector('input')?.focus();
}
$('#import-pick-go').addEventListener('click', async () => {
  const refs = $$('#import-pick-list input:checked').map((i) => i.value);
  const err = $('#import-error');
  clearError(err);
  if (!refs.length) return showError(err, 'Pick at least one conversation.');
  try {
    const { imports } = await api('POST', `/api/projects/${pid()}/imports/pick`, { refs, stage: stageOf(state.step) || undefined });
    $('#import-pick').hidden = true;
    $('#import-status').textContent = `Brought in ${imports.length} ${imports.length === 1 ? 'conversation' : 'conversations'}.`;
  } catch (error) { showError(err, error); }
  await renderImports();
  showStageBudget();
});
$('#import-file').addEventListener('change', (e) => uploadFile(e.target.files?.[0]));
{
  const drop = $('#import-drop');
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); uploadFile(e.dataTransfer?.files?.[0]); });
}
$('#import-assess').addEventListener('click', async () => {
  const err = $('#import-error');
  clearError(err);
  const button = $('#import-assess');
  button.disabled = true;
  $('#import-status').textContent = 'Reading what you brought...';
  term('$ see: asking the AI to read what you brought');
  try {
    const status = await runHelper(`/api/projects/${pid()}/imports/assess`, {});
    if (status.status !== 'done') throw new Error(status.message || "Well, that didn't work. Let's see if we can figure out why.");
    await refreshProject();
    await loadQuestCoach();
    $('#import-status').textContent = 'Done. The coach below starts from what you brought and only asks what is still open.';
    announce($('#import-status').textContent);
    if (state.step === 'spec') renderSpec();
  } catch (error) { $('#import-status').textContent = ''; showError(err, error); }
  finally { button.disabled = false; showStageBudget(); }
  await renderImports();
});
$('[data-export]').addEventListener('click', async () => {
  const err = $('#export-error');
  clearError(err);
  const format = $('#export-format').value;
  const include = $('#export-imports').checked ? '&include=imports' : '';
  try {
    await download(`/api/projects/${pid()}/export?format=${format}${include}`, `my-project.${format}`);
    term(`$ export: ${format}, free`);
    announce("Exported. That didn't count against your budget.");
  } catch (error) { showError(err, error); }
});

// ------------------------------------------------------------------ boot

async function refreshProject() {
  if (!state.projectId) return null;
  state.project = await api('GET', `/api/projects/${state.projectId}`);
  return state.project;
}
function isReload() { return performance.getEntriesByType?.('navigation')?.[0]?.type === 'reload'; }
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
  applySkin(state.project.skin);
  state.shareShown = Boolean(state.project.share);
  if (state.project.share) {
    state.share = null;
    $('#share-url').textContent = state.project.share.url;
    $('#share-expires').textContent = new Date(state.project.share.expiresAt).toLocaleDateString();
  }
  const job = state.project.job;
  if (state.project.step === 'send' && job?.budgeted && !['queued', 'running'].includes(job.status)) return showSendPage({ focus: false });
  // A fresh load of a plan that's complete but not yet approved opens on Spec (where it can still be changed), not
  // on Approve: the reader never chose to go on in this browser.
  // Only a server step of exactly 'approve' is touched. A link to a project (#project=) opens it at its own stage,
  // except that a refresh right after the reader was on Spec stays on Spec. A plain load of the site (a new tab, a
  // fresh browser) goes back to Spec unless the reader had already moved on to Approve here.
  const seen = lastStepOf(id);
  let holdSpec = false;
  if (restored && state.project.step === 'approve') {
    if (explicit) holdSpec = seen === 'spec' && isReload();
    else if (seen !== 'approve') {
      // A plain load of a complete plan shows Approve, unless the reader had already brought outside feedback in:
      // that means they were in the middle of the Spec conversation, so it opens there.
      try { holdSpec = ((await api('GET', `/api/projects/${id}/spec/feedback`)).rounds || []).length > 0; } catch { holdSpec = false; }
    }
  }
  const step = holdSpec ? 'spec' : state.project.step;
  go(step, { focus: false });
  if (restored && step === 'spec') restoreSpec().catch(() => {});
  if (state.project.step === 'send') waitForBuild({ stay: Boolean(job?.budgeted) });
}

async function boot() {
  try { applySkin(localStorage.getItem('i7-skin') === 'terminal' ? 'terminal' : 'forum'); } catch { applySkin('forum'); }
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
      const skin = document.documentElement.dataset.skin || 'forum';
      const project = await api('POST', '/api/projects', { skin });
      state.projectId = project.id;
      term('$ new project');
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
