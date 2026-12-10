// The builder page. Every piece of model text (coach replies, titles, the spec, errors) is set with textContent.
// Gift HTML never comes here: the preview iframe loads it by URL from the separate gift site.
import { screenText } from './lib/privacy.mjs';
import { STARTERS } from './starters.mjs';
import { exportText } from './export.mjs';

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
const cents = (micros) => `${Math.max(1, Math.round(micros / 10_000))} cents`;
function term(line) {
  const log = $('#term-log');
  log.textContent += `${line}\n`;
  const lines = log.textContent.split('\n');
  if (lines.length > 60) log.textContent = lines.slice(-60).join('\n');
}

const STEP_WORDS = { start: 'Start', see: 'See it', spec: 'Spec it', approve: 'Approve the plan', send: 'Building your gift', try: 'Try it', give: 'Give it' };
// Approve and the Send page each have Fast/Best radios. Only the group on screen answers to name="tier", so a
// selector for the tier always means the one the reader can see.
function tierHooks(step) {
  for (const r of $$('.tier input[type="radio"]')) r.name = step === 'send' ? 'approve-tier' : 'tier';
  for (const r of $$('form[data-spend] input[type="radio"]')) r.name = step === 'send' ? 'tier' : 'spend-tier';
}
// Where the reader was, kept in this browser: a plan that's complete moves the server's step on to Approve, but a
// refresh before the reader chose to go on should still land on Spec.
const LAST_STEP_KEY = 'i7_last_step';
function lastStepOf(id) {
  try { const d = JSON.parse(localStorage.getItem(LAST_STEP_KEY) || 'null'); return d && d.projectId === id ? d.step : null; } catch { return null; }
}
function go(step, { focus = true } = {}) {
  document.documentElement.removeAttribute('data-booting');
  state.step = step;
  if (state.projectId && ['see', 'spec', 'approve'].includes(step)) { try { localStorage.setItem(LAST_STEP_KEY, JSON.stringify({ projectId: state.projectId, step })); } catch {} }
  tierHooks(step);
  for (const section of $$('[data-step]')) section.hidden = section.dataset.step !== step;
  // The contract's iframe[data-gift] hook names the one gift on screen: the For Alex sample on Start, the preview after.
  $('#sample-frame').toggleAttribute('data-gift', step === 'start');
  $('#preview-frame').toggleAttribute('data-gift', step !== 'start');
  if (state.projectId) history.replaceState(null, '', `#project=${state.projectId}`);
  announce(STEP_WORDS[step] || step);
  if (focus) { const heading = $(`[data-step="${step}"] [tabindex="-1"]`); heading?.focus(); }
  // CONTRACT v5: Export on every screen from See on, and the import area on See and Spec.
  $('#export-bar').hidden = step === 'start' || !state.projectId;
  const slot = $(`[data-step="${step}"] .imports-slot`);
  if (slot && !slot.contains($('[data-imports]'))) slot.appendChild($('[data-imports]'));
  if (slot && state.projectId) renderImports();
  if (step === 'see') { renderSee(); renderSeeStage(); }
  if (step !== 'spec') $('#spec-restored').hidden = true;
  if (step === 'spec') { renderSpec(); renderSpecStage(); }
  if (step === 'approve') renderApprove();
  if (step === 'send') renderSend();
  if (step === 'try') renderTry();
  if (step === 'give') renderGive();
  renderDebrief();
}

// ------------------------------------------------------------------ skins

function applySkin(skin) {
  document.documentElement.dataset.skin = skin;
  const toggle = $('[data-skin-toggle]');
  toggle.setAttribute('aria-pressed', String(skin === 'terminal'));
  toggle.textContent = skin === 'terminal' ? 'Forum view' : 'Terminal view';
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
  $(`#q${i}`).focus();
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
      announce('Draft plan filled in. What did I get wrong?');
      $('#correction-input').focus();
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
// Puts back what only this browser had, then waits on a coach turn that was already sent. Nothing is sent again.
async function restoreSpec() {
  const d = loadSpecDraft(state.projectId);
  if (d?.spec && JSON.stringify(d.spec) !== JSON.stringify(state.project?.spec || null)) { fillSpecForm(d.spec); saveSpecSoon(); }
  if (d?.coachInput && !$('#coach-input').value) { $('#coach-input').value = d.coachInput; $('#coach-box').open = true; }
  // The saved conversation (adopted feedback) comes back with the draft, in the same render as the back line.
  await renderFeedback();
  $('#spec-restored').hidden = false;
  let status = null;
  try { status = await api('GET', `/api/projects/${state.projectId}/status`); } catch { return; }
  if (!['queued', 'running'].includes(status?.status)) return;
  $('#coach-box').open = true;
  $('#coach-send').disabled = true;
  const wait = $('#coach-slow');
  try {
    await pollUntilDone({ slowEl: wait });
    await refreshProject();
    // Only the conversation: the plan form may have been edited while this waited.
    if (state.step === 'spec') renderCoach();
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
  // Coming back to a conversation in progress: the coach's latest reply and questions are on screen, not folded away.
  if ((state.project?.coach || []).some((t) => t.role === 'coach')) $('#coach-box').open = true;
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
    dropSpecDraft('coachInput');
    const status = await pollUntilDone({ slowEl: $('#coach-slow') });
    await refreshProject();
    renderSpec();
    if (status.status !== 'done') showError(err, status.message || "Well, that didn't work. Let's see if we can figure out why.");
    else announce('The coach answered.');
  } catch (error) {
    if (error.data?.error === 'turn_cap') { $('#coach-cap').hidden = false; }
    showError(err, error);
  } finally { $('#coach-send').disabled = (state.project?.turnsLeft ?? 0) <= 0; }
}
$('#coach-send').addEventListener('click', () => sendCoach($('#coach-input').value));
$('#cap-review').addEventListener('click', () => $('#spec-form').scrollIntoView());
$('#cap-simplify').addEventListener('click', () => { $$('#behaviors li').slice(1).forEach((li) => li.remove()); saveSpecSoon(); $('#spec-form').scrollIntoView(); });
$('#cap-stop').addEventListener('click', () => { location.href = 'guide.html'; });
$('#spec-fix-words').addEventListener('click', () => {
  const words = $('#correction-input').value.trim();
  $('#coach-box').open = true;
  if (words) sendCoach(`What you got wrong: ${words}`); else $('#coach-input').focus();
});
$('#spec-nothing').addEventListener('click', async () => {
  const err = $('#spec-error');
  try {
    await saveSpec();
    if (!state.project.specComplete) return showError(err, 'The plan is missing something. Fill in every part first.');
    go('approve');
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
function tier() { return $('.tier input[type="radio"]:checked')?.value || 'fast'; }
function renderMeter() {
  const remaining = state.project?.budget?.remainingMicros ?? 5_000_000;
  const expected = state.config?.expected?.[tier()] ?? 100_000;
  $('#meter-line').textContent = `This build: up to ${cents(expected)} of your free $5. You've got about $${(remaining / 1_000_000).toFixed(2)} left.`;
}
for (const r of $$('.tier input[type="radio"]')) r.addEventListener('change', renderMeter);
function renderApprove() {
  specView($('#approve-spec'), state.project?.spec || {});
  renderMeter();
  clearError($('#approve-error'));
  $('#approve-yn').value = '';
}
// Every build turn starts on the Send page. Approve's one forward action opens it with the tier the reader leaned
// toward; the approval itself happens when they press "Send it" (approve, then build, both checked by the server).
$('#approve-back').addEventListener('click', () => go('spec'));
$('#approve-budget').addEventListener('click', () => showSendPage({ tier: tier() }));
$('#approve-yn').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  e.preventDefault();
  const v = e.target.value.trim();
  if (/^(y|yes)$/i.test(v)) showSendPage({ tier: tier() });
  else if (/^(n|no)$/i.test(v)) go('spec');
});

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
    const started = Date.now();
    let lastSpoken = Date.now();
    const tick = async () => {
      if (document.visibilityState === 'hidden') { state.polling = setTimeout(tick, 1000); return; }
      try {
        const status = await api('GET', `/api/projects/${state.projectId}/status`);
        $('#send-offline').hidden = true;
        state.lastStatus = status;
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
  await refreshProject();
  // A fallback to a different AI needs a fresh approval; the next approve names that provider.
  state.provider = status.errorCode === 'reapprove' && status.reapprove ? status.reapprove.provider : undefined;
  $('form[data-spend]').hidden = false;
  if (status.status === 'done' || status.status === 'check_pending') {
    if (status.kind !== 'agent_build') {
      term('$ checking safety rules: passed');
      term('$ writing gift.html');
    }
    term('$ waiting for you');
    // A turn sent from the spending page stays there, so the next turn is one tap away.
    if (stay) {
      await renderSend();
      $('#send-status').textContent = 'Done. Try it, or send another try.';
      $('#spend-try').hidden = false;
      announce('Done. Try it, or send another try.');
      return;
    }
    go('try');
    return;
  }
  if (stay) await renderSend();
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
    $('#debrief-status').textContent = '';
    announce('Your debrief is ready.');
    $('#debrief-title').focus();
  } catch (error) {
    $('#debrief-status').textContent = '';
    showError($('#debrief-error'), error);
  } finally { button.disabled = false; }
});
$('#send-retry').addEventListener('click', () => showSendPage());
$('#send-simplify').addEventListener('click', () => { go('spec'); $('#coach-box').open = true; $('#coach-input').focus(); });
$('#send-check').addEventListener('click', () => waitForBuild());

// ------------------------------------------------------------------ try

let giftLoads = 0;
let giftAlive = 0;
const giftFrame = () => $('#preview-frame');
function setGiftSrc(url) {
  const frame = giftFrame();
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
document.addEventListener('visibilitychange', () => { giftAlive = Date.now(); });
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
    no.addEventListener('click', () => { yi.checked = false; $('#fix-box').open = true; $('#fix-tapped').value = b.when; $('#fix-expected').value = b.then; $('#fix-got').focus(); });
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
  $('#fresh').hidden = (p.fixesSinceConfirm || 0) < 2;
  $('#fix-cost').textContent = `A fix uses up to ${cents(state.config?.expected?.fast ?? 100_000)} of your free $5.`;
}
for (const id of ['fix-tapped', 'fix-expected', 'fix-got']) livePrivacy($(`#${id}`), $('#fix-privacy'));
async function askFix(freshStart) {
  const err = $('#fix-error');
  clearError(err);
  const report = { tapped: $('#fix-tapped').value.trim(), expected: $('#fix-expected').value.trim(), got: $('#fix-got').value.trim() };
  if (!report.tapped || !report.expected || !report.got) return showError(err, 'Tell the AI what you did, what you expected, and what actually happened.');
  try {
    const approval = await api('POST', `/api/projects/${state.projectId}/approve`, { tier: tier(), operation: 'fix', provider: state.provider });
    const token = await turnstileToken('turnstile-fix', 'build');
    term('$ asking the AI to fix it');
    await api('POST', `/api/projects/${state.projectId}/fix`, { ...report, error: state.lastGiftError, tier: approval.tier, turnstileToken: token, approvalId: approval.approvalId, freshStart });
    go('send');
    waitForBuild();
  } catch (error) { showError(err, error); }
}
$('#fix-button').addEventListener('click', () => askFix(false));
$('#fresh-button').addEventListener('click', () => askFix(true));
$('#try-spend').addEventListener('click', () => showSendPage());
$('#try-good').addEventListener('click', async () => {
  try { await api('POST', `/api/projects/${state.projectId}/confirm`, { works: true }); } catch {}
  go('give');
});
$('#try-recheck').addEventListener('click', async () => {
  try { await api('POST', `/api/projects/${state.projectId}/recheck`, {}); await pollUntilDone({ slowEl: $('#recheck-slow') }); } catch {}
  await refreshProject(); renderTry();
});

// ------------------------------------------------------------------ give

function renderGive() {
  const share = state.project?.share;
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
const money = (m) => `$${(Math.max(0, Number(m) || 0) / 1_000_000).toFixed(2)}`;
const moneyDown = (m) => `$${(Math.floor(Math.max(0, Number(m) || 0) / 10_000) / 100).toFixed(2)}`;
const centsUp = (m) => (Math.ceil(Math.max(0, Number(m) || 0) / 10_000) / 100).toFixed(2);
const pid = () => state.projectId;

async function showStageBudget() {
  if (!pid()) return;
  try {
    const b = await api('GET', `/api/projects/${pid()}/budget`);
    for (const el of $$('[data-see-budget]')) el.textContent = `AI help used: ${money(b.see.usedMicros)} of ${money(b.see.capMicros)}`;
    for (const el of $$('[data-spec-budget]')) el.textContent = `AI help used: ${money(b.spec.usedMicros)} of ${money(b.spec.capMicros)}`;
  } catch {}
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
function coachBubble(role, text) {
  const log = $('#quest-coach-log');
  const li = document.createElement('li');
  li.className = role === 'user' ? 'me' : 'ai';
  li.textContent = text;
  log.appendChild(li);
}
function renderQuestCoach() {
  const c = state.coach;
  if (!c) return;
  if (c.messages.length || c.done) $('#quest-box').open = true;
  const log = $('#quest-coach-log');
  log.textContent = '';
  coachBubble('assistant', c.opener);
  for (const m of c.messages) coachBubble(m.role, m.content);
  log.scrollTop = log.scrollHeight;
  $('#quest-coach-ask').hidden = c.done;
  $('#quest-coach-finish').hidden = !c.canFinish;
  $('#quest-coach-done').hidden = !c.done;
  renderCoachSidebar(c);
}
// The sidebar renders only what the coach view already carries: the project's own records and the ledger's
// budget block. Rendering it never calls anything.
function renderCoachSidebar(c) {
  const s = c.sidebar;
  const openCount = s.assumptions.filter((a) => a.status === 'open').length;
  $('#coach-side-summary').textContent = `${s.confirmed.length} confirmed, ${openCount} ${openCount === 1 ? 'assumption' : 'assumptions'}, ${s.unanswered.length} still to talk about. ${money(c.budget.usedMicros)} of ${money(c.budget.capMicros)} of the See budget used.`;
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
    ? `AI help for See: ${money(c.budget.usedMicros)} of ${money(c.budget.capMicros)} used.`
    : `AI help for See: ${money(c.budget.usedMicros)} of ${money(c.budget.capMicros)} used. You have ${moneyDown(c.person.remainingMicros)} left in all.`;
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
    await loadQuestCoach();
    $('#quest-coach-input').focus();
  } catch (error) { showError(err, error); }
  finally { coachBusy = false; $('#quest-coach-send').disabled = false; showStageBudget(); }
}
$('#quest-coach-send').addEventListener('click', sendCoachMessage);
$('#quest-coach-input').addEventListener('keydown', (event) => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); sendCoachMessage(); } });
$('#quest-coach-finish').addEventListener('click', async () => {
  const err = $('#quest-coach-error');
  clearError(err);
  $('#quest-coach-finish').disabled = true;
  try {
    term('$ see: turning the conversation into the plan answers');
    const status = await runHelper(`/api/projects/${pid()}/quest-coach/finish`, {});
    if (status.status !== 'done') return showError(err, status.message || "Well, that didn't work. Let's see if we can figure out why.");
    await loadQuestCoach();
    await refreshProject();
    announce('Done. Your answers are saved and the plan step has them.');
  } catch (error) { showError(err, error); }
  finally { $('#quest-coach-finish').disabled = false; showStageBudget(); }
});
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
// typed path uses; nothing is recorded, uploaded, or charged. Where the browser has none, the button stays hidden.
(() => {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) return;
  const button = $('#quest-coach-mic');
  button.hidden = false;
  let recognition = null;
  button.addEventListener('click', () => {
    if (recognition) { recognition.stop(); return; }
    recognition = new SR();
    recognition.lang = document.documentElement.lang || 'en-US';
    recognition.interimResults = false;
    button.textContent = 'Listening. Tap to stop.';
    recognition.addEventListener('result', (event) => {
      const text = [...event.results].map((r) => r[0]?.transcript || '').join(' ').trim();
      const input = $('#quest-coach-input');
      if (text) input.value = (input.value.trim() ? `${input.value.trimEnd()} ` : '') + text;
    });
    recognition.addEventListener('end', () => { recognition = null; button.textContent = 'Talk instead'; });
    recognition.addEventListener('error', () => { recognition = null; button.textContent = 'Talk instead'; });
    try { recognition.start(); } catch { recognition = null; button.textContent = 'Talk instead'; }
  });
})();

// ---- bounded search (See and Spec)

async function renderSearch(box) {
  if (!pid()) return;
  let data;
  try { data = await api('GET', `/api/projects/${pid()}/search?stage=${box.dataset.stage}`); } catch { return; }
  $('.search-used', box).textContent = data.connected ? `${data.used} of ${data.max} searches used.` : "Search isn't connected here, so nothing gets checked.";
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
  if (data.results.length) box.open = true;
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
  if (data.rounds.length) $('#outside-box').open = true;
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
    announce('Your plan now uses the revision.');
  } catch (error) { showError($('#feedback-error'), error); }
});
$('#revise-keep').addEventListener('click', () => { state.proposal = null; $('#revise-proposal').hidden = true; });

// ---- Send: the spending page

// The spending page itself: the Send step with its form showing and ready, from Approve, Try or a resume.
// With a tier (from Approve), that tier is picked and the budget starts at its default, which renderSend fills in.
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
  $('#send-status').textContent = 'Pick Fast or Best, set the most this try can use, then send it.';
}
function spendTier() { return $('form[data-spend] input[type="radio"]:checked')?.value || 'fast'; }
function setBudgetBounds(reset = false) {
  const t = state.send?.tiers?.[spendTier()];
  if (!t) return;
  const input = $('#spend-budget');
  input.min = centsUp(t.minMicros);
  input.max = (t.maxMicros / 1_000_000).toFixed(2);
  if (reset || !input.value) input.value = spendTier() === 'fast' ? centsUp(t.minMicros) : (t.maxMicros / 1_000_000).toFixed(2);
  $('#spend-hint').textContent = `${spendTier() === 'best' ? 'Best' : 'Fast'}: from $${centsUp(t.minMicros)} to ${money(t.maxMicros)} a try. A typical one uses about ${money(t.typicalMicros)}.`;
}
const STATUS_WORDS = { queued: 'waiting', running: 'working', done: 'done', check_pending: 'done, check pending', failed: "didn't finish", blocked: 'blocked', safety_rule: 'stopped by a safety rule', resting: 'resting' };
async function renderSend() {
  if (!pid()) return;
  let data;
  try { data = await api('GET', `/api/projects/${pid()}/send`); } catch { return; }
  state.send = data;
  // What the reader was charged (not the site-paid safety check), so Spent, Getting ready and left add up.
  $('#spend-line').textContent = `Spent ${money(data.charged?.sendMicros ?? data.spentMicros)}. You have ${moneyDown(data.person.remainingMicros)} left.`;
  const prep = $('[data-prep]');
  prep.hidden = !data.prep;
  if (data.prep) prep.textContent = `Getting ready cost ${money(data.prep.spentMicros)}. ${moneyDown(data.person.remainingMicros)} is yours to build with.`;
  const list = $('ol[data-turns]');
  list.textContent = '';
  for (const t of data.turns) {
    const li = document.createElement('li');
    li.dataset.status = t.status;
    li.textContent = `${t.tier === 'best' ? 'Best' : 'Fast'} ${t.operation}: budget ${money(t.budgetMicros)}, used ${money(t.chargedMicros ?? t.usedMicros)}, ${STATUS_WORDS[t.status] || t.status}${t.version ? `, version ${t.version}` : ''}.`;
    list.appendChild(li);
  }
  setBudgetBounds();
}
for (const r of $$('form[data-spend] input[type="radio"]')) r.addEventListener('change', () => setBudgetBounds(true));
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
    const approval = await api('POST', `/api/projects/${pid()}/approve`, { tier: t, operation: 'build', budgetMicros, provider: state.provider });
    const token = await turnstileToken('turnstile-build', 'build');
    term(`$ send: ${t === 'best' ? 'Best' : 'Fast'}, up to ${money(budgetMicros)}`);
    await api('POST', `/api/projects/${pid()}/build`, { tier: approval.tier, turnstileToken: token, approvalId: approval.approvalId, specHash: approval.specHash });
    await waitForBuild({ stay: true });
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
  let data;
  try { data = await api('GET', `/api/projects/${pid()}/imports`); } catch { return; }
  state.imports = data;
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
        ? `This has what looks like ${FLAG_WORDS[flag.type] || 'something private'} (${flag.excerpt}). You said it's okay to send.`
        : `This has what looks like ${FLAG_WORDS[flag.type] || 'something private'} (${flag.excerpt}). It won't go to the AI unless you say it's okay.`;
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
      ok.addEventListener('click', () => importAction(() => api('POST', `/api/projects/${pid()}/imports/${imp.id}/confirm`, {}), 'Ok. That one can go to the AI now.'));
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
  $('#import-total').textContent = data.imports.length ? `${data.imports.length} of ${data.maxImports} brought in, ${kb(data.totalBytes)} of 100 KB.` : '';
  const sendable = data.imports.some((i) => i.sendable);
  const assess = $('#import-assess');
  assess.hidden = !sendable || (Boolean(data.assessedAt) && !data.changed);
  assess.textContent = data.assessedAt ? 'Check what changed' : 'Check what you brought';
  $('#import-assess-hint').hidden = assess.hidden;
  renderAssessment(state.coach?.assessment || null);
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
  try { await fn(); if (said) announce(said); } catch (error) { showError(err, error); }
  await renderImports();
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
    const imp = await api('POST', `/api/projects/${pid()}/imports`, { source, kind: $('#import-kind').value, text });
    $('#import-text').value = ''; $('#import-source').value = '';
    term(`$ import: ${imp.source} (${kb(imp.keptBytes ?? imp.bytes)})`);
    announce(imp.trimmed ? imp.trimmedNote : `Brought in ${imp.source}.`);
  } catch (error) { showError(err, error); } finally { $('#import-add').disabled = false; }
  await renderImports();
});
async function uploadFile(file) {
  const err = $('#import-error');
  clearError(err);
  if (!file) return;
  if (file.size > 6 * 1024 * 1024) return showError(err, 'That file is over 6 MB. Save a smaller copy, or paste the part that matters.');
  $('#import-status').textContent = `Reading ${file.name}...`;
  const form = new FormData();
  form.append('file', file, file.name);
  try {
    const response = await fetch(`/api/projects/${pid()}/imports/file`, { method: 'POST', body: form, credentials: 'same-origin' });
    let data = null;
    try { data = await response.json(); } catch {}
    if (!response.ok) throw new Error(data?.message || "We couldn't read that file. Paste the text or save it as PDF or a doc.");
    if (response.status === 200 && data.conversations) { showPicker(data.conversations); $('#import-status').textContent = `${data.conversations.length} conversations in that export. Pick the ones that matter.`; return; }
    term(`$ import: ${data.source} (${kb(data.keptBytes ?? data.bytes)})`);
    $('#import-status').textContent = data.trimmed ? data.trimmedNote : `Brought in ${data.source}.`;
    announce($('#import-status').textContent);
    if (data.jobId) showStageBudget();
  } catch (error) { $('#import-status').textContent = ''; showError(err, error); }
  finally { $('#import-file').value = ''; }
  await renderImports();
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
  box.querySelector('input')?.focus();
}
$('#import-pick-go').addEventListener('click', async () => {
  const refs = $$('#import-pick-list input:checked').map((i) => i.value);
  const err = $('#import-error');
  clearError(err);
  if (!refs.length) return showError(err, 'Pick at least one conversation.');
  try {
    const { imports } = await api('POST', `/api/projects/${pid()}/imports/pick`, { refs });
    $('#import-pick').hidden = true;
    $('#import-status').textContent = `Brought in ${imports.length} ${imports.length === 1 ? 'conversation' : 'conversations'}.`;
  } catch (error) { showError(err, error); }
  await renderImports();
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
