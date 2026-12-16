/**
 * study.mjs - the newsletter's Study page (CONTRACT L1 section 1).
 *
 * Ported from my study app's shell (my study app, public/js/study.js): the mode switcher with real tab
 * semantics, the compact session shell, the polite announcer, the soft momentum counter (no streaks), the bounded FSRS
 * Flash Card session (exactly N ratings, "Show answer" then Again, Good or Easy, keyboard Space and 1 to 3, Again carried forward on its own schedule), and the
 * Quick Quiz (feedback right after each answer, misses come back first on a retake).
 * Taken out: sales content, the diagnostic, teach-back, scenarios, memorizer, branching, certification tiers, leader
 * cards, auth and server sync. Questions come from the static curriculum, never from a model.
 * Progress is browser-local only (localStorage). The cards and quiz are in the page itself, so Study makes no
 * network request.
 * CSP-safe: no inline scripts or styles, no eval. Every piece of curriculum text is set with textContent.
 */

import { createCard, scheduleCard, loadDeck, saveDeck, getDueCards } from './fsrs.mjs';
import { localDayKey, friendlyStudyError, StudyUserError, pickQuizQuestions, owedForIssue, issueQuizCleared } from './study-utils.mjs';
import { readBackUrl, issueOfLesson } from './learning-loop.mjs';

const PROGRESS_KEY = 'i7_learn_progress';
const MOMENTUM_KEY = 'i7_learn_momentum';
const QUIZ_SIZE = 5;
const QUIZ_PASS_THRESHOLD = 0.6;

const el = (id) => document.getElementById(id);
const show = (id) => el(id)?.classList.remove('hidden');
const hide = (id) => el(id)?.classList.add('hidden');

const scope = document.querySelector('main')?.dataset.studyScope || 'all';
let curriculum = null;
let issuesInScope = [];
let lessonById = new Map();
let issueById = new Map();

function setProgressBucket(target, pct) {
  if (!target) return;
  const bucket = Math.max(0, Math.min(100, Math.round(pct / 5) * 5));
  target.dataset.progress = String(bucket);
  target.className = target.className.replace(/\bquiz-progress-pct-\d+\b/g, '').trim();
  target.classList.add(`quiz-progress-pct-${bucket}`);
}

// ---------------------------------------------------------------------------
// Progress (browser-local)
// ---------------------------------------------------------------------------

function loadProgress() {
  try { return JSON.parse(localStorage.getItem(PROGRESS_KEY) || '{}') || {}; } catch { return {}; }
}
function saveProgress(data) {
  try { localStorage.setItem(PROGRESS_KEY, JSON.stringify(data)); } catch { /* storage disabled */ }
  try { renderProgressBreakdown(data); } catch { /* not ready yet */ }
}

// One lesson's evidence: how many answers and ratings, how many right, and when.
function recordLessonEvidence(lessonId, correct) {
  if (!lessonById.has(lessonId)) return;
  const progress = loadProgress();
  progress.lessons ||= {};
  const rec = progress.lessons[lessonId] || { attempts: 0, correct: 0 };
  rec.attempts += 1;
  if (correct) rec.correct += 1;
  rec.lastStudiedAt = new Date().toISOString();
  progress.lessons[lessonId] = rec;
  saveProgress(progress);
}

/** Record that a study action happened today. A soft counter: no streak resets, no punishment for gaps. */
function recordStudyAction() {
  const today = localDayKey();
  let momentum;
  try { momentum = JSON.parse(localStorage.getItem(MOMENTUM_KEY) || '{"date":"","count":0,"total":0}'); } catch { momentum = { date: '', count: 0, total: 0 }; }
  if (momentum.date === today) momentum.count = (momentum.count || 0) + 1;
  else { momentum.date = today; momentum.count = 1; }
  momentum.total = (momentum.total || 0) + 1;
  try { localStorage.setItem(MOMENTUM_KEY, JSON.stringify(momentum)); } catch { /* ignore */ }
  renderProgressRow();
  return momentum;
}

function getMomentum() {
  try {
    const s = JSON.parse(localStorage.getItem(MOMENTUM_KEY) || '{}');
    const count = s.date === localDayKey() ? (s.count || 0) : 0;
    return { count, total: s.total || 0, date: s.date || '' };
  } catch { return { count: 0, total: 0, date: '' }; }
}

function inScope(lessonId) { return scope === 'all' || lessonId.startsWith(`${scope}-`); }

function renderProgressBreakdown(progress = loadProgress()) {
  const container = el('study-progress-breakdown');
  if (!container || !curriculum) return;
  const cards = [...drillDeck.values()].filter((c) => inScope(c.lessonId || ''));
  const reviewed = cards.filter((c) => (c.reps || 0) > 0).length;
  const quizzed = issuesInScope.filter((i) => i.quiz.length);
  const cleared = quizzed.filter((i) => issueQuizCleared(progress, i)).length;
  container.textContent = '';
  for (const line of [`Cards you've reviewed: ${reviewed} of ${cards.length}`, `Issue quizzes passed: ${cleared} of ${quizzed.length}`]) {
    const item = document.createElement('div');
    item.className = 'study-progress-item';
    item.textContent = line;
    container.appendChild(item);
  }
}

function renderProgressRow() {
  const { count, total, date } = getMomentum();
  const countEl = el('study-today-count');
  const labelEl = el('study-today-label');
  const pipsEl = el('study-today-pips');
  const noteEl = el('study-return-note');
  if (countEl) countEl.textContent = String(count);
  if (labelEl) labelEl.textContent = count === 1 ? 'move today' : 'moves today';
  if (pipsEl) {
    pipsEl.textContent = '';
    for (let i = 0; i < 5; i++) {
      const pip = document.createElement('div');
      pip.className = `study-momentum-pip${i < Math.min(count, 5) ? ' done' : ''}`;
      pipsEl.appendChild(pip);
    }
  }
  if (noteEl) {
    noteEl.textContent = total > 0
      ? `Last saved ${date || 'recently'}. ${total} total study ${total === 1 ? 'move' : 'moves'}.`
      : 'No streaks to keep up. Just come back and do one useful round.';
  }
}

// ---------------------------------------------------------------------------
// Mode switcher, announcer and the compact session shell
// ---------------------------------------------------------------------------

const MODE_LABELS = { drill: 'Flash Cards', quiz: 'Quick Quiz' };
let activeStudyMode = 'drill';

// One polite region, written only on deliberate events (mode change, a graded answer, a finished session).
function announceStudy(message) {
  const region = el('study-live');
  if (!region) return;
  region.textContent = '';
  setTimeout(() => { region.textContent = message; }, 30);
}

let activeSessionEnder = null;
function setStudySession(session) {
  const shell = el('study-session-shell');
  if (!shell) return;
  if (!session) {
    activeSessionEnder = null;
    shell.hidden = true;
    document.body.classList.remove('study-session-active');
    return;
  }
  activeSessionEnder = typeof session.onEnd === 'function' ? session.onEnd : null;
  el('study-session-mode').textContent = session.mode || '';
  el('study-session-progress').textContent = session.progress || '';
  el('study-session-remaining').textContent = session.remaining || '';
  shell.hidden = false;
  document.body.classList.add('study-session-active');
}
function endStudySession() {
  const ender = activeSessionEnder;
  setStudySession(null);
  if (ender) ender();
}
function initSessionShell() {
  el('study-session-end')?.addEventListener('click', () => { endStudySession(); announceStudy('Session ended.'); });
  el('study-session-switch')?.addEventListener('click', () => { endStudySession(); el(`tab-${activeStudyMode}`)?.focus(); });
}

function initModeSwitcher() {
  const btns = document.querySelectorAll('.study-mode-btn');
  const panels = document.querySelectorAll('.study-panel');
  btns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.mode;
      if (target === activeStudyMode) return;
      // Leaving a mode ends whatever was running in it, so the shell never describes a session you can't see.
      endStudySession();
      btns.forEach((b) => { b.classList.remove('active'); b.setAttribute('aria-selected', 'false'); });
      panels.forEach((p) => { p.classList.remove('active'); p.hidden = true; });
      btn.classList.add('active');
      btn.setAttribute('aria-selected', 'true');
      const panel = el(`panel-${target}`);
      if (panel) { panel.classList.add('active'); panel.hidden = false; }
      activeStudyMode = target;
      announceStudy(`${MODE_LABELS[target] || target} selected.`);
    });
    // Arrow keys move between tabs (the WAI tabs pattern).
    btn.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      const list = [...btns];
      const next = list[(list.indexOf(btn) + (e.key === 'ArrowRight' ? 1 : list.length - 1)) % list.length];
      next.focus();
      next.click();
    });
  });
}

// Correct or missed. Nothing in a newsletter quiz can fail a real call, so my study app's third, "stop" level isn't used.
const SEVERITY_COPY = { confirmed: "Right. You've got that one.", now: 'Not quite. Here\'s what the issue says.' };
function applySeverityClass(node, severity) {
  if (!node) return;
  node.classList.remove('study-sev-stop', 'study-sev-now', 'study-sev-confirmed');
  node.classList.add(`study-sev-${severity}`);
}

function setReadBack(link, lessonId) {
  const href = readBackUrl(lessonId);
  if (!link) return;
  link.hidden = !href;
  if (href) link.href = href;
}

// ---------------------------------------------------------------------------
// Quick Quiz
// ---------------------------------------------------------------------------

let quizState = { issueId: null, questions: [], current: 0, answers: [], misses: [], answered: false };

function quizIssues() {
  return issuesInScope.filter((i) => i.quiz.length);
}

function initQuiz() {
  const chips = el('quiz-topic-chips');
  chips.textContent = '';
  // On a per issue page the page is the selector (same as Flash Cards): no chips, the page's issue is picked.
  if (scope === 'all') {
    for (const issue of quizIssues()) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'topic-chip';
      chip.dataset.topic = issue.id;
      chip.setAttribute('aria-pressed', 'false');
      chip.textContent = `Issue ${issue.n}`;
      chip.addEventListener('click', () => selectQuizIssue(issue.id));
      chips.appendChild(chip);
    }
  } else if (quizIssues().some((i) => i.id === scope)) {
    selectQuizIssue(scope);
  }
  el('quiz-start-btn').addEventListener('click', startQuiz);
  el('quiz-next-btn').addEventListener('click', nextQuestion);
  el('quiz-back-btn').addEventListener('click', backToQuizTopics);
  el('quiz-exit-btn').addEventListener('click', () => { endStudySession(); });
  el('quiz-retake-btn').addEventListener('click', retakeQuizTopic);
}

function selectQuizIssue(issueId) {
  quizState.issueId = issueId;
  document.querySelectorAll('#quiz-topic-chips .topic-chip').forEach((c) => {
    const on = c.dataset.topic === issueId;
    c.classList.toggle('selected', on);
    c.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  hideQuizError();
}

function owedFor(issueId) {
  const issue = issueById.get(issueId);
  return issue ? owedForIssue(loadProgress(), issue) : [];
}

function startQuiz() {
  if (!quizState.issueId) {
    showQuizError('Pick an issue first, then start.');
    el('quiz-error')?.focus();
    return;
  }
  hideQuizError();
  const issueId = quizState.issueId;
  const owed = owedFor(issueId);
  try {
    const questions = pickQuizQuestions(issueById.get(issueId)?.quiz || [], { owed, size: QUIZ_SIZE });
    if (questions.length === 0) throw new StudyUserError("There aren't any questions for that issue yet.");
    quizState = { issueId, questions, current: 0, answers: [], misses: [], answered: false };
  } catch (err) {
    showQuizError(friendlyStudyError(err));
    return;
  }
  const carried = quizState.questions.filter((q) => owed.includes(q.id)).length;
  const note = el('quiz-retake-note');
  if (carried > 0) {
    note.textContent = `First, the ${carried} you missed last time. Then ${quizState.questions.length - carried} more.`;
    note.classList.remove('hidden');
  } else {
    note.textContent = '';
    note.classList.add('hidden');
  }
  hide('quiz-setup');
  hide('quiz-summary');
  show('quiz-area');
  renderQuestion();
}

function renderQuestion() {
  const q = quizState.questions[quizState.current];
  if (!q) return;
  quizState.answered = false;
  const total = quizState.questions.length;
  setProgressBucket(el('quiz-progress-fill'), (quizState.current / total) * 100);
  el('quiz-q-label').textContent = `Question ${quizState.current + 1} of ${total}`;
  el('quiz-q-text').textContent = q.question;
  setStudySession({ mode: MODE_LABELS.quiz, progress: `Question ${quizState.current + 1} of ${total}`, remaining: `${total - quizState.current} left`, onEnd: backToQuizTopics });
  const options = el('quiz-options');
  options.textContent = '';
  q.options.forEach((opt, i) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'quiz-option';
    btn.textContent = opt;
    btn.dataset.idx = String(i);
    btn.addEventListener('click', () => selectAnswer(i));
    options.appendChild(btn);
  });
  const feedback = el('quiz-feedback');
  feedback.className = 'quiz-feedback hidden';
  el('quiz-severity-label').textContent = '';
  el('quiz-severity-body').textContent = '';
  el('quiz-source').textContent = '';
  hide('quiz-next-btn');
  options.querySelector('button')?.focus();
}

function selectAnswer(idx) {
  if (quizState.answered) return;
  quizState.answered = true;
  const q = quizState.questions[quizState.current];
  const correct = idx === q.correctIndex;
  const severity = correct ? 'confirmed' : 'now';
  quizState.answers.push(correct);
  if (!correct) quizState.misses.push(q.id);
  recordLessonEvidence(q.lessonId, correct);
  // A miss is owed right away, so leaving mid-quiz (Exit quiz) still brings it back next time.
  const progress = loadProgress();
  progress.owedQuiz ||= {};
  const stillOwed = owedFor(quizState.issueId).filter((id) => !quizState.questions.slice(0, quizState.current + 1).some((x) => x.id === id && quizState.answers[quizState.questions.indexOf(x)]));
  progress.owedQuiz[quizState.issueId] = [...new Set([...stillOwed.filter((id) => id !== q.id || !correct), ...quizState.misses])];
  saveProgress(progress);

  document.querySelectorAll('.quiz-option').forEach((btn, i) => {
    btn.disabled = true;
    if (i === q.correctIndex) btn.classList.add('correct');
    else if (i === idx && !correct) btn.classList.add('wrong');
  });
  const feedback = el('quiz-feedback');
  feedback.className = `quiz-feedback${correct ? '' : ' wrong-feedback'}`;
  applySeverityClass(feedback, severity);
  el('quiz-severity-label').textContent = SEVERITY_COPY[severity];
  el('quiz-severity-body').textContent = q.explanation;
  el('quiz-source').textContent = q.source.quote;
  setReadBack(el('quiz-readback'), q.lessonId);
  feedback.classList.remove('hidden');
  announceStudy(`${SEVERITY_COPY[severity]} ${q.explanation}`);
  const next = el('quiz-next-btn');
  next.textContent = quizState.current + 1 < quizState.questions.length ? 'Next question' : 'See results';
  show('quiz-next-btn');
  next.focus();
  recordStudyAction();
}

function nextQuestion() {
  quizState.current += 1;
  if (quizState.current >= quizState.questions.length) showQuizSummary();
  else renderQuestion();
}

function showQuizSummary() {
  hide('quiz-area');
  show('quiz-summary');
  const hits = quizState.answers.filter(Boolean).length;
  const total = quizState.answers.length;
  const passed = total > 0 && hits / total >= QUIZ_PASS_THRESHOLD;
  el('quiz-final-score').textContent = `${hits} / ${total}`;
  const pips = el('quiz-score-pips');
  pips.textContent = '';
  for (const correct of quizState.answers) {
    const pip = document.createElement('div');
    pip.className = `quiz-score-pip ${correct ? 'hit' : 'miss'}`;
    pips.appendChild(pip);
  }
  el('quiz-summary-msg').textContent = !passed
    ? `You need ${Math.ceil(total * QUIZ_PASS_THRESHOLD)} of ${total} to pass this one. Run it back.`
    : hits === total ? 'Perfect. That one stuck.' : 'Done. The ones you missed come back first next time.';
  const progress = loadProgress();
  progress.owedQuiz ||= {};
  progress.owedQuiz[quizState.issueId] = quizState.misses;
  if (passed) { progress.quizClearedIssues ||= {}; progress.quizClearedIssues[quizState.issueId] = true; }
  saveProgress(progress);
  const plan = el('quiz-retake-plan');
  const carry = quizState.misses.length;
  if (carry > 0) {
    plan.textContent = `A retake asks your ${carry} miss${carry === 1 ? '' : 'es'} first, then fills in with the rest.`;
    plan.classList.remove('hidden');
  } else { plan.textContent = ''; plan.classList.add('hidden'); }
  el('quiz-retake-btn').textContent = carry > 0 ? `Retake: ${carry} miss${carry === 1 ? '' : 'es'} first` : 'Retake this issue';
  setStudySession(null);
  announceStudy(`Quiz finished. ${hits} of ${total} right.`);
  el('quiz-retake-btn').focus();
}

function backToQuizTopics() {
  const issueId = quizState.issueId;
  quizState = { issueId, questions: [], current: 0, answers: [], misses: [], answered: false };
  hide('quiz-summary');
  hide('quiz-area');
  show('quiz-setup');
  setStudySession(null);
  el('quiz-retake-note')?.classList.add('hidden');
}

function retakeQuizTopic() {
  hide('quiz-summary');
  startQuiz();
}

function showQuizError(msg) { const e = el('quiz-error'); if (e) { e.textContent = msg; e.classList.remove('hidden'); } }
function hideQuizError() { const e = el('quiz-error'); if (e) { e.textContent = ''; e.classList.add('hidden'); } }

// ---------------------------------------------------------------------------
// Flash Cards (FSRS spaced repetition)
// ---------------------------------------------------------------------------

let drillDeck = new Map();
let drillQueue = [];
let drillCurrentCard = null;
let drillFlipped = false;
let drillCategories = new Set(['all']);
let drillSessionSize = 8;
// A bounded session: `limit` is the exact number of ratings that ends it, so "8 cards" means 8 ratings.
let drillSession = null;

// A chip is a lesson id (one issue's page) or an issue id (the study-everything page).
const matches = (card, chip) => card.lessonId === chip || (card.lessonId || '').startsWith(`${chip}-`);
function filterDrillByCategory(cards) {
  const inPage = cards.filter((c) => c.lessonId && inScope(c.lessonId) && cardData.has(c.id));
  if (drillCategories.has('all')) return inPage;
  return inPage.filter((c) => [...drillCategories].some((chip) => matches(c, chip)));
}

let cardData = new Map();
function drillChips() {
  if (scope === 'all') return issuesInScope.filter((i) => i.cards.length).map((i) => ({ key: i.id, label: `Issue ${i.n}` }));
  return issuesInScope.flatMap((i) => i.lessons.filter((l) => i.cards.some((c) => c.lessonId === l.lessonId)).map((l) => ({ key: l.lessonId, label: l.title })));
}

function renderDrillCategoryChips() {
  el('drill-cat-chips').querySelectorAll('.fc-scenario-chip').forEach((btn) => {
    const on = drillCategories.has(btn.dataset.cat);
    btn.classList.toggle('fc-chip-selected', on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
}

function initDrill() {
  drillDeck = loadDeck();
  let changed = false;
  for (const issue of curriculum.issues) {
    for (const c of issue.cards) {
      cardData.set(c.id, c);
      const existing = drillDeck.get(c.id);
      if (!existing) { drillDeck.set(c.id, { ...createCard(c.id), lessonId: c.lessonId }); changed = true; }
      else if (existing.lessonId !== c.lessonId) { drillDeck.set(c.id, { ...existing, lessonId: c.lessonId }); changed = true; }
    }
  }
  if (changed) saveDeck(drillDeck);

  const row = el('drill-cat-chips');
  row.textContent = '';
  for (const chip of [{ key: 'all', label: 'All' }, ...drillChips()]) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'fc-scenario-chip';
    btn.dataset.cat = chip.key;
    btn.textContent = chip.label;
    btn.addEventListener('click', () => {
      if (chip.key === 'all') drillCategories = new Set(['all']);
      else {
        drillCategories.delete('all');
        if (drillCategories.has(chip.key)) drillCategories.delete(chip.key); else drillCategories.add(chip.key);
        if (drillCategories.size === 0) drillCategories.add('all');
      }
      renderDrillCategoryChips();
      renderDrillDue();
    });
    row.appendChild(btn);
  }
  renderDrillCategoryChips();

  el('drill-size-chips').querySelectorAll('.fc-scenario-chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      drillSessionSize = btn.dataset.size === 'all' ? 'all' : Number(btn.dataset.size);
      el('drill-size-chips').querySelectorAll('.fc-scenario-chip').forEach((b) => {
        b.classList.toggle('fc-chip-selected', b === btn);
        b.setAttribute('aria-pressed', b === btn ? 'true' : 'false');
      });
    });
  });

  renderDrillDue();
  el('drill-flip-btn').addEventListener('click', flipDrillCard);
  // Tap the card itself to flip (both ways). A tap on the "Read this part" link follows the link instead.
  el('drill-flashcard').addEventListener('click', (e) => { if (!e.target.closest('a')) flipDrillCard(); });
  document.addEventListener('keydown', handleDrillKey);
  for (const r of ['again', 'good', 'easy']) el(`drill-rating-${r}`).addEventListener('click', () => rateDrill(r));
  el('drill-start-btn').addEventListener('click', startDrill);
  for (const id of ['drill-change-cats-btn', 'drill-done-change-cats-btn', 'drill-finish-cats-btn']) el(id)?.addEventListener('click', changeDrillCategories);
  el('drill-finish-again-btn').addEventListener('click', () => { hide('drill-finish'); startDrill(); });
}

function renderDrillDue() {
  const due = filterDrillByCategory(getDueCards(drillDeck));
  el('drill-due-count').textContent = String(due.length);
  el('drill-total-count').textContent = String(filterDrillByCategory([...drillDeck.values()]).length);
}

function startDrill() {
  const due = filterDrillByCategory(getDueCards(drillDeck));
  if (due.length === 0) {
    hide('drill-start-area'); hide('drill-finish'); show('drill-done-banner');
    setStudySession(null);
    el('drill-done-change-cats-btn').focus();
    return;
  }
  const limit = drillSessionSize === 'all' ? due.length : Math.min(Number(drillSessionSize), due.length);
  drillQueue = due.slice(0, limit);
  drillSession = { limit, rated: 0, right: 0, missed: 0, carriedForward: 0 };
  hide('drill-start-area'); hide('drill-done-banner'); hide('drill-finish');
  show('drill-card-area');
  loadNextDrillCard();
  el('drill-flip-btn').focus();
}

function changeDrillCategories() {
  drillQueue = [];
  drillCurrentCard = null;
  drillSession = null;
  setStudySession(null);
  hide('drill-card-area'); hide('drill-done-banner'); hide('drill-finish');
  show('drill-start-area');
  renderDrillCategoryChips();
  renderDrillDue();
}

function renderDrillSessionMeta() {
  if (!drillSession) return;
  const cardNumber = Math.min(drillSession.rated + 1, drillSession.limit);
  const remaining = drillSession.limit - drillSession.rated;
  const stillDue = filterDrillByCategory(getDueCards(drillDeck)).length;
  el('drill-session-count').textContent = `Card ${cardNumber} of ${drillSession.limit} this round. ${stillDue} card${stillDue === 1 ? '' : 's'} due in all.`;
  setStudySession({ mode: MODE_LABELS.drill, progress: `Card ${cardNumber} of ${drillSession.limit}`, remaining: `${remaining} left`, onEnd: changeDrillCategories });
}

function loadNextDrillCard() {
  if (!drillSession) return;
  if (drillSession.rated >= drillSession.limit || drillQueue.length === 0) { showDrillFinish(); return; }
  drillCurrentCard = drillQueue.shift();
  drillFlipped = false;
  el('drill-flashcard').classList.remove('flipped');
  const data = cardData.get(drillCurrentCard.id);
  const lesson = lessonById.get(data.lessonId);
  const issue = issueById.get(data.source.issue);
  const label = `${issue ? `Issue ${issue.n}: ` : ''}${lesson ? lesson.title : ''}`;
  el('drill-card-category').textContent = label;
  el('drill-card-category-back').textContent = label;
  el('drill-card-front-text').textContent = data.front;
  el('drill-card-back-text').textContent = data.back;
  el('drill-card-quote').textContent = data.source.quote;
  setReadBack(el('drill-card-readback'), data.lessonId);
  hide('drill-rating-area');
  show('drill-flip-btn');
  renderDrillDue();
  renderDrillSessionMeta();
}

function showDrillFinish() {
  const session = drillSession;
  drillCurrentCard = null;
  drillQueue = [];
  hide('drill-card-area'); hide('drill-done-banner');
  setStudySession(null);
  if (!session) { show('drill-start-area'); return; }
  const totals = el('drill-finish-totals');
  totals.textContent = `${session.rated} rated. ${session.right} right, ${session.missed} missed.`;
  applySeverityClass(totals, session.missed > 0 ? 'now' : 'confirmed');
  const stillDue = filterDrillByCategory(getDueCards(drillDeck)).length;
  const parts = [];
  // An Again card is rescheduled by FSRS and comes back on its own; it isn't pushed back into this bounded set.
  if (session.carriedForward > 0) parts.push(`${session.carriedForward} card${session.carriedForward === 1 ? '' : 's'} you rated Again come${session.carriedForward === 1 ? 's' : ''} back in about ten minutes.`);
  parts.push(stillDue > 0 ? `${stillDue} card${stillDue === 1 ? ' is' : 's are'} still due here.` : "Nothing else is due here right now.");
  el('drill-finish-carry').textContent = parts.join(' ');
  show('drill-finish');
  announceStudy(`Session done. ${session.right} right, ${session.missed} missed.`);
  drillSession = null;
  renderDrillDue();
  el('drill-finish-again-btn').focus();
}

function flipDrillCard() {
  if (!drillCurrentCard) return;
  drillFlipped = !drillFlipped;
  el('drill-flashcard').classList.toggle('flipped', drillFlipped);
  if (drillFlipped) { hide('drill-flip-btn'); show('drill-rating-area'); el('drill-rating-good').focus(); }
  else { show('drill-flip-btn'); hide('drill-rating-area'); el('drill-flip-btn').focus(); }
}

function handleDrillKey(e) {
  if (!el('panel-drill')?.classList.contains('active')) return;
  if (el('drill-card-area')?.classList.contains('hidden')) return;
  // Enter or Space on a focused control keeps its normal meaning; only bare keypresses flip the card.
  if (e.target?.closest?.('button, a, input, textarea, select')) {
    if (!/^[1-3]$/.test(e.key)) return;
  }
  if ((e.key === ' ' || e.key === 'Enter') && !e.target?.closest?.('button, a')) {
    e.preventDefault();
    if (!drillFlipped) flipDrillCard();
  }
  if (drillFlipped) {
    const r = { 1: 'again', 2: 'good', 3: 'easy' }[e.key];
    if (r) { e.preventDefault(); rateDrill(r); }
  }
}

function rateDrill(rating) {
  if (!drillCurrentCard) return;
  // The scheduler contract is untouched: the same four rating strings go to the same scheduleCard() call.
  const updated = scheduleCard(drillCurrentCard, rating);
  updated.lessonId = drillCurrentCard.lessonId;
  drillDeck.set(updated.id, updated);
  saveDeck(drillDeck);
  if (drillSession) {
    drillSession.rated += 1;
    if (rating === 'again') { drillSession.missed += 1; drillSession.carriedForward += 1; } else drillSession.right += 1;
  }
  recordLessonEvidence(updated.lessonId, rating !== 'again');
  recordStudyAction();
  loadNextDrillCard();
  if (drillCurrentCard) el('drill-flip-btn').focus();
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

function applyLessonDeepLink() {
  const lessonId = new URLSearchParams(location.search).get('lesson');
  if (!lessonId || !lessonById.has(lessonId) || !inScope(lessonId)) return;
  if (drillChips().some((c) => c.key === lessonId)) { drillCategories = new Set([lessonId]); renderDrillCategoryChips(); renderDrillDue(); }
  const quizIssue = issueOfLesson(lessonId);
  if (quizIssue && issueById.get(quizIssue)?.quiz.some((q) => q.lessonId === lessonId) && quizIssues().some((i) => i.id === quizIssue)) selectQuizIssue(quizIssue);
}

async function boot() {
  try {
    // The data is in the page (JSON text in a <template>, written by scripts/learn-build.mjs): no network request.
    const block = document.getElementById('study-data');
    if (!block) throw new Error('The study data is missing from this page.');
    curriculum = JSON.parse(block.content ? block.content.textContent : block.textContent);
  } catch (error) {
    const e = el('study-load-error');
    e.textContent = friendlyStudyError(error);
    e.hidden = false;
    return;
  }
  issuesInScope = curriculum.issues.filter((i) => scope === 'all' || i.id === scope);
  for (const i of curriculum.issues) { issueById.set(i.id, i); for (const l of i.lessons) lessonById.set(l.lessonId, l); }
  initModeSwitcher();
  initSessionShell();
  initDrill();
  initQuiz();
  applyLessonDeepLink();
  renderProgressRow();
  renderProgressBreakdown();
  // Flash cards open ready to go: the first due card and its Show answer button, no extra Start tap. (A quiz deep
  // link or nothing due leaves the picker up.)
  if (el('panel-drill')?.classList.contains('active') && filterDrillByCategory(getDueCards(drillDeck)).length > 0) startDrill();
  document.body.dataset.studyReady = 'true';
}

boot();
