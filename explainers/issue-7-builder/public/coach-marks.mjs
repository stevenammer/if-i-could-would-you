// Coach marks for the Issue 7 builder.
// Source: new file, written for the learning contract (CONTRACT_LEARNING.md
// sections 2 and 7). Small tips point at the real controls while a first
// time builder works. A tip moves on only when the page says the real action
// happened, by calling notify with the step id. There is no Next button, on
// purpose: doing the thing is what advances the tour.

const PROTECTED_SELECTORS = ['[role="alert"]', '[data-money]', '[data-consent]'];
// Builder fix (Issue 7): a floating tip must not sit on top of a control the reader needs next (the Next button, the
// next question), so placement steers around visible controls too.
const CONTROL_SELECTORS = ['button', 'input', 'select', 'textarea', 'a[href]', '[role="button"]', 'summary'];
const GAP_PX = 8;

function viewOf(root) {
  try {
    if (root && root.defaultView) return root.defaultView;
    if (root && root.ownerDocument && root.ownerDocument.defaultView) {
      return root.ownerDocument.defaultView;
    }
  } catch (err) {
    // A locked down frame can throw on access. Treat that as no view.
  }
  return null;
}

function storageOf(root) {
  const view = viewOf(root);
  try {
    if (view && view.localStorage) return view.localStorage;
  } catch (err) {
    // Fall through to the global below.
  }
  try {
    if (typeof localStorage !== 'undefined') return localStorage;
  } catch (err) {
    // No storage anywhere. The tour still works for this one page view.
  }
  return null;
}

function observerClassOf(root) {
  const view = viewOf(root);
  if (view && typeof view.MutationObserver === 'function') return view.MutationObserver;
  if (typeof MutationObserver !== 'undefined') return MutationObserver;
  return null;
}

function prefersReducedMotion(view) {
  try {
    if (view && typeof view.matchMedia === 'function') {
      return Boolean(view.matchMedia('(prefers-reduced-motion: reduce)').matches);
    }
  } catch (err) {
    // If we cannot tell, play it safe and skip the animation.
    return true;
  }
  return false;
}

function selectorForStep(id) {
  const safe = String(id).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return '[data-coach="' + safe + '"]';
}

// Builder fix (Issue 7): a control can be in the page but not shown (its step's section is hidden). Treat that as
// not there yet, so a tip never appears for something the reader can't see.
function isShown(el, view) {
  if (!el) return false;
  if (el.hidden) return false;
  if (typeof el.closest === 'function' && el.closest('[hidden]')) return false;
  if (view && typeof view.getComputedStyle === 'function') {
    try {
      const style = view.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
    } catch (err) {
      // Can't tell; treat it as shown.
    }
  }
  if (typeof el.getClientRects === 'function' && el.getClientRects().length === 0) return false;
  return true;
}

// Builder fix (Issue 7): don't pull focus out of a field the reader is typing in right now. A field that only has
// focus (the page put it there) doesn't count; one typed in during the last 1.5 seconds does.
const TYPING_MS = 1500;
function isTyping(root, tip, lastTypedAt) {
  if (!lastTypedAt || Date.now() - lastTypedAt > TYPING_MS) return false;
  const active = root && root.activeElement;
  if (!active || (tip && active === tip)) return false;
  const tag = String(active.tagName || '').toLowerCase();
  if (tag === 'textarea' || tag === 'select') return true;
  if (tag === 'input') return !['checkbox', 'radio', 'button', 'submit'].includes(String(active.type || '').toLowerCase());
  return Boolean(active.isContentEditable);
}

function rectsOverlap(a, b) {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

export function createCoachMarks({ steps, storageKey, root = document, reducedMotion } = {}) {
  const stepList = (Array.isArray(steps) ? steps : []).filter(
    (step) => step && typeof step.id === 'string'
  );
  const view = viewOf(root);
  const storage = storageOf(root);
  const motionOff =
    reducedMotion !== undefined ? Boolean(reducedMotion) : prefersReducedMotion(view);
  const ObserverClass = observerClassOf(root);

  let state = loadState();
  let live = false;
  let destroyed = false;
  let tipVisible = false;
  let tip = null;
  let tipText = null;
  let currentTarget = null;
  let observer = null;
  let focusedStep = null;
  let scrolledStep = null;
  let lastTypedAt = 0;
  let shownAt = 0;
  let actedAt = 0;
  const onInput = (event) => {
    const el = event && event.target;
    const tag = String((el && el.tagName) || '').toLowerCase();
    const textField = tag === 'textarea' || (tag === 'input' && !['checkbox', 'radio', 'button', 'submit', 'range', 'color', 'file'].includes(String(el.type || '').toLowerCase())) || Boolean(el && el.isContentEditable);
    actedAt = Date.now();
    if (textField) lastTypedAt = Date.now(); // ticking a box isn't typing
  };
  const onAct = () => { actedAt = Date.now(); };
  // Builder fix (Issue 7): the page can move focus on its own right after a step opens (See focuses its first field
  // once it loads). So the tip checks once more a moment later: if the reader hasn't typed, pressed or tapped anything
  // since it appeared, focus goes into the tip. It never pulls focus from someone who's doing something.
  const settleFocus = (stepId, at) => {
    if (!view || typeof view.setTimeout !== 'function') return;
    view.setTimeout(() => {
      if (destroyed || !tipVisible || !tip || focusedStep !== stepId || actedAt >= at) return;
      if (typeof tip.contains === 'function' && tip.contains(root.activeElement)) return;
      if (typeof tip.focus === 'function') tip.focus({ preventScroll: true });
    }, 350);
  };

  function clampIndex(value) {
    const num = Number(value);
    if (!Number.isFinite(num) || num < 0) return 0;
    return Math.min(Math.floor(num), stepList.length);
  }

  function loadState() {
    if (storage && storageKey) {
      try {
        const raw = storage.getItem(storageKey);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && ['active', 'done', 'skipped'].includes(parsed.status)) {
            return { status: parsed.status, index: clampIndex(parsed.index) };
          }
        }
      } catch (err) {
        // Corrupt saved state should never break the page. Start fresh.
      }
    }
    return { status: 'idle', index: 0 };
  }

  function saveState() {
    if (!storage || !storageKey) return;
    try {
      storage.setItem(storageKey, JSON.stringify({ status: state.status, index: state.index }));
    } catch (err) {
      // Storage can be full or blocked. The tour keeps working without it.
    }
  }

  function host() {
    return (root && root.body) || root;
  }

  function buildTip() {
    tip = root.createElement('div');
    tip.setAttribute('data-coach-tip', '');
    tip.setAttribute('role', 'dialog');
    tip.setAttribute('aria-label', 'Coach tip');
    tip.classList.add('coach-marks-tip');
    tip.tabIndex = -1;
    tip.style.position = 'absolute'; // not fixed: a fixed box has no offsetParent, which hides it from simple visibility checks
    tip.style.pointerEvents = 'none';
    tip.style.zIndex = '1000';
    if (!motionOff) {
      tip.style.transition = 'opacity 160ms ease';
    }
    tipText = root.createElement('p');
    tip.appendChild(tipText);
    const button = root.createElement('button');
    button.setAttribute('type', 'button');
    button.setAttribute('data-coach-skip', '');
    button.textContent = 'Skip';
    // Builder fix: the tip box lets clicks through to anything under it; only its own button takes them.
    button.style.pointerEvents = 'auto';
    button.addEventListener('click', () => skip());
    tip.appendChild(button);
  }

  function protectedRects(selectors = PROTECTED_SELECTORS) {
    const rects = [];
    for (const selector of selectors) {
      let found = [];
      try {
        found = root.querySelectorAll(selector);
      } catch (err) {
        found = [];
      }
      for (const el of found) {
        if (el === tip || (tip && typeof tip.contains === 'function' && tip.contains(el))) continue;
        try {
          const r = el.getBoundingClientRect();
          if (selectors !== PROTECTED_SELECTORS && !(r.width > 0 && r.height > 0)) continue;
          rects.push(r);
        } catch (err) {
          // An element we cannot measure cannot block a spot.
        }
      }
    }
    return rects;
  }

  // Tries below, above, right, then left of the target. A spot only counts if
  // the whole tip fits in the viewport and covers nothing protected. Returns
  // false when no spot works, and the caller hides the tip for this step.
  let lastSize = { width: 0, height: 0 };
  function placeTip(target) {
    const targetRect = target.getBoundingClientRect();
    // Builder fix: measure the tip at its real size even when it was hidden by an earlier miss.
    tip.style.visibility = 'hidden';
    tip.style.display = '';
    const tipRect = tip.getBoundingClientRect();
    tip.style.visibility = '';
    lastSize = { width: tipRect.width || 0, height: tipRect.height || 0 };
    const width = tipRect.width || 0;
    const height = tipRect.height || 0;
    const viewWidth = view && typeof view.innerWidth === 'number' ? view.innerWidth : Infinity;
    const viewHeight = view && typeof view.innerHeight === 'number' ? view.innerHeight : Infinity;
    const candidates = [
      { left: targetRect.left, top: targetRect.bottom + GAP_PX },
      { left: targetRect.left, top: targetRect.top - height - GAP_PX },
      { left: targetRect.right + GAP_PX, top: targetRect.top },
      { left: targetRect.left - width - GAP_PX, top: targetRect.top },
    ];
    const blocked = protectedRects();
    // Builder fix: best spot leaves every visible control uncovered; next best leaves every button uncovered (Next,
    // Send) and may sit over a field the reader isn't using yet. Money, consent and error text are never covered.
    const controls = protectedRects(CONTROL_SELECTORS);
    const buttons = protectedRects(['button', '[role="button"]', 'a[href]', 'summary']);
    // Builder fix: when the control is scrolled out of view (Tab moves the page) or has no clear spot beside it, dock
    // the tip in a corner of the window instead of hiding it, preferring a corner that covers nothing.
    const docks = [
      { left: viewWidth - width - 8, top: 8 }, { left: viewWidth - width - 8, top: viewHeight - height - 8 },
      { left: 8, top: viewHeight - height - 8 }, { left: 8, top: 8 },
    ];
    // With no clear spot beside the control (or the control out of view), dock the tip in a window corner: the tour
    // never stalls on layout. A corner is chosen only where it covers no money, consent or error text.
    const attempts = [[candidates, blocked.concat(controls)], [candidates, blocked.concat(buttons)],
      [docks, blocked.concat(controls)], [docks, blocked.concat(buttons)], [docks, blocked]];
    for (const [spots, avoid] of attempts) {
      for (const spot of spots) {
        const rect = { left: spot.left, top: spot.top, right: spot.left + width, bottom: spot.top + height };
        if (!Number.isFinite(rect.left) || !Number.isFinite(rect.top)) continue;
        if (rect.left < 0 || rect.top < 0 || rect.right > viewWidth || rect.bottom > viewHeight) continue;
        if (avoid.some((other) => rectsOverlap(rect, other))) continue;
        const sx = (view && view.scrollX) || 0;
        const sy = (view && view.scrollY) || 0;
        tip.style.left = spot.left + sx + 'px';
        tip.style.top = spot.top + sy + 'px';
        tip.style.display = '';
        return true;
      }
    }
    tip.style.display = 'none';
    return false;
  }

  function waitForTarget() {
    if (observer || !ObserverClass || !root) return;
    observer = new ObserverClass((records) => {
      const own = Array.isArray(records) && records.length > 0 && tip
        && records.every((r) => r && r.target && (r.target === tip || (typeof tip.contains === 'function' && tip.contains(r.target))));
      if (live && !destroyed && !own) showCurrent();
    });
    try {
      observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden'] });
    } catch (err) {
      observer = null;
    }
  }

  function stopWaiting() {
    if (observer) {
      try {
        observer.disconnect();
      } catch (err) {
        // Already gone. Nothing to do.
      }
      observer = null;
    }
  }

  function removeTip() {
    stopWaiting();
    focusedStep = null;
    tipVisible = false;
    if (tip) {
      if (typeof tip.remove === 'function') tip.remove();
      tip = null;
      tipText = null;
    }
  }

  let quiet = false;
  function showCurrent() {
    if (!live || destroyed) return;
    if (quiet) { removeTip(); return; }
    if (state.index >= stepList.length) {
      finish();
      return;
    }
    const step = stepList[state.index];
    let target = null;
    try {
      target = root.querySelector(selectorForStep(step.id));
    } catch (err) {
      target = null;
    }
    if (!target || !isShown(target, view)) {
      // The control is not on the page (or not shown) yet. Wait for it, do not crash.
      tipVisible = false;
      if (tip) tip.style.display = 'none';
      waitForTarget();
      return;
    }
    // Builder fix: keep watching while a tip is up, so a step that gets hidden takes its tip with it.
    waitForTarget();
    currentTarget = target;
    if (!tip) buildTip();
    if (!tip.parentNode) host().appendChild(tip);
    tipText.textContent = step.text || '';
    tip.setAttribute('data-coach-step', step.id);
    let placed = placeTip(target);
    // Builder fix (Issue 7): a control below the fold has no room for its tip. Bring it into view once per step,
    // then place the tip again, instead of leaving the tip hidden.
    if (!placed && scrolledStep !== step.id && typeof target.scrollIntoView === 'function') {
      scrolledStep = step.id;
      // Instant, so the tip can be placed right away (and nothing animates for reduced motion).
      // Builder fix: a tall target (See's imports box) leaves no room above or below when centered, so first try the
      // smallest scroll that opens room for the tip right below it.
      const r = target.getBoundingClientRect();
      const viewHeight = view && typeof view.innerHeight === 'number' ? view.innerHeight : Infinity;
      const need = r.bottom + GAP_PX + lastSize.height - viewHeight;
      try {
        if (need > 0 && r.top - need >= 0 && view && typeof view.scrollBy === 'function') view.scrollBy({ top: Math.ceil(need), behavior: 'auto' });
        else target.scrollIntoView({ block: 'center', behavior: 'auto' });
      } catch (err) { /* old browsers */ }
      placed = placeTip(target);
    }
    tipVisible = placed;
    // Focus moves to a tip once, when it first appears, and never out of a field mid-typing.
    if (placed && focusedStep !== step.id && !isTyping(root, tip, lastTypedAt) && typeof tip.focus === 'function') {
      focusedStep = step.id;
      shownAt = Date.now();
      tip.focus({ preventScroll: true });
      settleFocus(step.id, shownAt);
    }
  }

  function finish() {
    const target = currentTarget;
    state.status = 'done';
    state.index = stepList.length;
    saveState();
    live = false;
    removeTip();
    if (target && typeof target.focus === 'function') target.focus();
  }

  function advance() {
    state.index += 1;
    if (state.index >= stepList.length) {
      finish();
      return;
    }
    saveState();
    showCurrent();
  }

  function onKeydown(event) {
    if (!live || destroyed || !tipVisible) return;
    if (!event || (event.key !== 'Escape' && event.key !== 'Esc')) return;
    if (typeof event.preventDefault === 'function') event.preventDefault();
    // Escape closes this tip and skips its step. Builder fix (Issue 7): the next tip then waits quietly until the
    // reader does something, so Escape leaves nothing on screen. If this was the last tip, finish hands focus back
    // to the target.
    state.index += 1;
    if (state.index >= stepList.length) { finish(); return; }
    saveState();
    quiet = true;
    showCurrent();
  }

  function start() {
    if (destroyed || live) return;
    if (state.status === 'done' || state.status === 'skipped') return;
    if (state.status === 'idle') {
      state = { status: 'active', index: 0 };
      saveState();
    }
    if (state.index >= stepList.length) {
      finish();
      return;
    }
    live = true;
    showCurrent();
  }

  function skip() {
    if (destroyed) return;
    if (state.status === 'done' || state.status === 'skipped') {
      live = false;
      removeTip();
      return;
    }
    const target = currentTarget;
    state.status = 'skipped';
    saveState();
    live = false;
    removeTip();
    if (target && typeof target.focus === 'function') target.focus();
  }

  function replay() {
    if (destroyed) return;
    removeTip();
    currentTarget = null;
    state = { status: 'active', index: 0 };
    saveState();
    live = true;
    quiet = false;
    showCurrent();
  }

  function notify(stepId) {
    if (!live || destroyed || state.status !== 'active') return;
    // The reader is doing something: a tip that Escape put away comes back.
    if (quiet) { quiet = false; showCurrent(); }
    const step = stepList[state.index];
    if (!step || step.id !== stepId) return;
    advance();
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    live = false;
    removeTip();
    if (root && typeof root.removeEventListener === 'function') {
      root.removeEventListener('keydown', onKeydown);
      root.removeEventListener('input', onInput, true);
      root.removeEventListener('keydown', onAct, true);
      root.removeEventListener('pointerdown', onAct, true);
    }
    if (view && typeof view.removeEventListener === 'function') {
      view.removeEventListener('scroll', onMove, true);
      view.removeEventListener('resize', onMove);
    }
  }

  // Builder fix: the tip is placed in window coordinates, so it's placed again when the page scrolls or resizes (otherwise it
  // drifts away from its control and could end up over money, consent or error text).
  function onMove() {
    if (live && !destroyed && tip && currentTarget && tip.parentNode) tipVisible = placeTip(currentTarget);
  }
  if (root && typeof root.addEventListener === 'function') {
    root.addEventListener('keydown', onKeydown);
    root.addEventListener('input', onInput, true);
    root.addEventListener('keydown', onAct, true);
    root.addEventListener('pointerdown', onAct, true);
  }
  if (view && typeof view.addEventListener === 'function') {
    view.addEventListener('scroll', onMove, true);
    view.addEventListener('resize', onMove);
  }

  return { start, skip, replay, notify, destroy };
}
