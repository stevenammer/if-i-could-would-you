// CONTRACT L1 section 2: coach marks, the page side. The engine (public/coach-marks.mjs, written by Muse, reviewed
// and fixed here) shows one tip at a time next to a real control marked data-coach="<step>". This file says what
// counts as really doing each step and tells the engine with notify(step); there's no Next button. Skip ends the
// tour, Escape moves past one tip, "Show the tips again" replays it. Progress lives in localStorage under its own key.

import { createCoachMarks } from './coach-marks.mjs';

export const COACH_KEY = 'i7_coach';
export const COACH_STEPS = Object.freeze([
  { id: 'see-idea', text: "Start here. Type who it's for. A first name or a nickname is plenty." },
  { id: 'see-context', text: "Already talked this over with another AI, or wrote some notes? Bring them in here. It's optional, and it can save you questions later." },
  { id: 'spec-review', text: "Read the plan the AI wrote. If it got it right, say so. If not, tell it what's off." },
  { id: 'send-budget', text: 'Pick the most this try can use from your free budget. It stops before it goes over.' },
  { id: 'try-check', text: "Tap around your gift, then check each thing that works. Looking right isn't the same as working right." },
  { id: 'give-share', text: 'Happy with it? Make a share link and send it to them.' },
]);
const ORDER = COACH_STEPS.map((s) => s.id);

// What counts as doing the thing, per step. Event-driven checks get the event; state checks run on every tick.
const filled = (el) => el && typeof el.value === 'string' && el.value.trim().length > 0;
const DONE_ON = {
  'see-idea': { event: (e, target) => (e.type === 'input' || e.type === 'change') && target.contains(e.target) && filled(e.target) },
  'see-context': {
    // The tip points at the imports heading; what counts is anything brought into the imports box around it.
    event: (e, target) => (e.type === 'change' && e.target.type === 'file' && Boolean(target.closest('[data-imports]')?.contains(e.target)) && e.target.files?.length > 0),
    state: (target) => Boolean(target.closest('[data-imports]')?.querySelector('#import-list li')),
  },
  'spec-review': { event: (e, target) => e.type === 'click' && Boolean(e.target.closest?.('button')) && target.contains(e.target) },
  'send-budget': { event: (e, target) => ((e.type === 'input' || e.type === 'change') && target.contains(e.target) && filled(e.target)) || (e.type === 'submit' && e.target.contains?.(target)) },
  'try-check': { event: (e, target) => e.type === 'change' && e.target.type === 'checkbox' && e.target.checked && target.contains(e.target) },
  'give-share': { event: (e, target) => e.type === 'click' && target.contains(e.target) },
};

// The page wiring: the engine (public/coach-marks.mjs) draws the tips; this file decides when the reader really did
// the thing and tells it with notify(step). The engine ignores a notify for any step that isn't the current one.
export function startCoach(doc = document) {
  const marks = createCoachMarks({ steps: COACH_STEPS, storageKey: COACH_KEY, root: doc });
  const targetOf = (step) => doc.querySelector(`[data-coach="${step}"]`);
  function onEvent(e) {
    for (const step of ORDER) {
      const target = targetOf(step);
      if (target && DONE_ON[step].event?.(e, target)) marks.notify(step);
    }
  }
  for (const type of ['input', 'change', 'click', 'submit']) doc.addEventListener(type, onEvent, true);
  // Things that can be true before this page view (something already brought in) count too. So does moving on: an
  // optional step (bringing in context) that the reader passed by shouldn't hold the next tips back.
  const shown = (el) => Boolean(el && !el.closest('[hidden]') && el.getClientRects().length > 0);
  const stateTimer = setInterval(() => {
    ORDER.forEach((step, i) => {
      const target = targetOf(step);
      if (target && DONE_ON[step].state?.(target)) marks.notify(step);
      else if (!shown(target) && ORDER.slice(i + 1).some((later) => shown(targetOf(later)))) marks.notify(step);
    });
  }, 400);
  for (const button of doc.querySelectorAll('[data-coach-replay]')) {
    button.addEventListener('click', () => {
      marks.replay();
      const live = doc.getElementById('live');
      if (live) { live.textContent = ''; setTimeout(() => { live.textContent = 'The tips are back on.'; }, 50); }
    });
  }
  marks.start();
  return { ...marks, destroy: () => { clearInterval(stateTimer); marks.destroy(); } };
}

if (typeof document !== 'undefined' && document.querySelector('[data-coach]')) startCoach();
