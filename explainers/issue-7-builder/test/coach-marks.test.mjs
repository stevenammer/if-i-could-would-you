// Tests for public/coach-marks.mjs, run with node --test.
// No jsdom: the tiny fake DOM below covers only what the coach marks use.
// querySelector and querySelectorAll understand attribute selectors like
// [data-coach="see-idea"], [role="alert"], [data-money] and [data-consent].
// Each element has a box the test can set, and once the code positions an
// element with style.left and style.top, its box follows those, so the
// overlap tests check the real placement math.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCoachMarks } from '../public/coach-marks.mjs';

function makeStorage() {
  const map = new Map();
  return {
    map,
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
  };
}

function matchesSelector(el, selector) {
  const match = /^\[\s*([a-zA-Z0-9-]+)\s*(?:=\s*"([^"]*)")?\]$/.exec(String(selector).trim());
  if (!match) return false;
  if (!el.hasAttribute(match[1])) return false;
  return match[2] === undefined || el.getAttribute(match[1]) === match[2];
}

function queryAll(scope, selector) {
  const found = [];
  const walk = (node) => {
    for (const child of node.children) {
      if (matchesSelector(child, selector)) found.push(child);
      walk(child);
    }
  };
  walk(scope);
  return found;
}

function listenable(obj) {
  const listeners = new Map();
  obj.addEventListener = (type, fn) => {
    if (!listeners.has(type)) listeners.set(type, []);
    listeners.get(type).push(fn);
  };
  obj.removeEventListener = (type, fn) => {
    const list = listeners.get(type) || [];
    const at = list.indexOf(fn);
    if (at >= 0) list.splice(at, 1);
  };
  obj.dispatch = (type, event) => {
    for (const fn of [...(listeners.get(type) || [])]) fn(event);
  };
  return obj;
}

function makeWorld(storage = makeStorage()) {
  const observers = [];

  class FakeMutationObserver {
    constructor(callback) {
      this.callback = callback;
      this.disconnected = false;
      observers.push(this);
    }
    observe() {}
    disconnect() {
      this.disconnected = true;
    }
  }

  class FakeElement {
    constructor(tagName, ownerDocument) {
      this.tagName = String(tagName).toUpperCase();
      this.ownerDocument = ownerDocument || null;
      this.parentNode = null;
      this.children = [];
      this.attributes = new Map();
      this.style = {};
      this.tabIndex = 0;
      this._text = '';
      this._rect = { top: 0, left: 0, width: 120, height: 50 };
      const classes = new Set();
      this.classList = {
        add: (...names) => names.forEach((name) => classes.add(name)),
        remove: (...names) => names.forEach((name) => classes.delete(name)),
        contains: (name) => classes.has(name),
      };
      listenable(this);
    }
    setAttribute(name, value) {
      this.attributes.set(name, String(value));
    }
    getAttribute(name) {
      return this.attributes.has(name) ? this.attributes.get(name) : null;
    }
    hasAttribute(name) {
      return this.attributes.has(name);
    }
    appendChild(child) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    removeChild(child) {
      const at = this.children.indexOf(child);
      if (at >= 0) this.children.splice(at, 1);
      if (child.parentNode === this) child.parentNode = null;
      return child;
    }
    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
    }
    set textContent(value) {
      this._text = String(value);
      for (const child of [...this.children]) this.removeChild(child);
    }
    get textContent() {
      return this._text + this.children.map((child) => child.textContent).join('');
    }
    click() {
      this.dispatch('click', { type: 'click', preventDefault() {} });
    }
    focus() {
      if (this.ownerDocument) this.ownerDocument.activeElement = this;
    }
    getBoundingClientRect() {
      const hasLeft = this.style.left !== undefined && this.style.left !== '';
      const hasTop = this.style.top !== undefined && this.style.top !== '';
      const left = hasLeft ? parseFloat(this.style.left) : this._rect.left;
      const top = hasTop ? parseFloat(this.style.top) : this._rect.top;
      const width = this._rect.width;
      const height = this._rect.height;
      return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top };
    }
    querySelector(selector) {
      return queryAll(this, selector)[0] || null;
    }
    querySelectorAll(selector) {
      return queryAll(this, selector);
    }
  }

  class FakeDocument {
    constructor(view) {
      this.defaultView = view;
      this.activeElement = null;
      this.body = new FakeElement('body', this);
      this.children = [this.body];
      this.body.parentNode = this;
      listenable(this);
    }
    createElement(tagName) {
      return new FakeElement(tagName, this);
    }
    querySelector(selector) {
      return queryAll(this, selector)[0] || null;
    }
    querySelectorAll(selector) {
      return queryAll(this, selector);
    }
  }

  const view = {
    localStorage: storage,
    MutationObserver: FakeMutationObserver,
    innerWidth: 1024,
    innerHeight: 768,
    matchMedia: (query) => ({ matches: false, media: query }),
  };
  const doc = new FakeDocument(view);
  view.document = doc;

  return {
    doc,
    view,
    storage,
    triggerMutations() {
      for (const observer of [...observers]) {
        if (!observer.disconnected) observer.callback([], observer);
      }
    },
    pressEscape() {
      doc.dispatch('keydown', { key: 'Escape', preventDefault() {} });
    },
  };
}

const STEPS = [
  { id: 'see-idea', text: 'Start with an idea. You do not need to know how to build it.' },
  { id: 'spec-review', text: 'Give the plan a quick read before anything gets built.' },
  { id: 'give-share', text: 'Share the link with the person it is for.' },
];
const KEY = 'coach-test';

function addTarget(doc, id, rect) {
  const el = doc.createElement('button');
  el.setAttribute('data-coach', id);
  if (rect) el._rect = rect;
  doc.body.appendChild(el);
  return el;
}

function addAllTargets(doc) {
  return STEPS.map((step) => addTarget(doc, step.id));
}

function tipOf(doc) {
  return doc.querySelector('[data-coach-tip]');
}

function buttonsInside(el) {
  const found = [];
  const walk = (node) => {
    for (const child of node.children) {
      if (child.tagName === 'BUTTON') found.push(child);
      walk(child);
    }
  };
  walk(el);
  return found;
}

function savedState(storage) {
  const raw = storage.getItem(KEY);
  return raw ? JSON.parse(raw) : null;
}

function overlaps(a, b) {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

test('shows the first tip and advances only when notify names the current step', () => {
  const world = makeWorld();
  addAllTargets(world.doc);
  const coach = createCoachMarks({ steps: STEPS, storageKey: KEY, root: world.doc });
  coach.start();
  const tip = tipOf(world.doc);
  assert.ok(tip, 'a tip shows after start');
  assert.equal(tip.getAttribute('role'), 'dialog');
  assert.equal(tip.getAttribute('data-coach-step'), 'see-idea');
  assert.match(tip.textContent, /Start with an idea/);

  coach.notify('spec-review');
  assert.equal(tipOf(world.doc).getAttribute('data-coach-step'), 'see-idea', 'no advance on the wrong id');
  coach.notify('nonsense');
  assert.equal(tipOf(world.doc).getAttribute('data-coach-step'), 'see-idea', 'no advance on an unknown id');

  coach.notify('see-idea');
  assert.equal(tipOf(world.doc).getAttribute('data-coach-step'), 'spec-review');
  coach.notify('spec-review');
  assert.equal(tipOf(world.doc).getAttribute('data-coach-step'), 'give-share');
  coach.notify('give-share');
  assert.equal(tipOf(world.doc), null, 'the tip is gone when the tour ends');
  assert.equal(savedState(world.storage).status, 'done');
});

test('the only button in a tip is Skip, there is no Next button', () => {
  const world = makeWorld();
  addAllTargets(world.doc);
  const coach = createCoachMarks({ steps: STEPS, storageKey: KEY, root: world.doc });
  coach.start();
  const buttons = buttonsInside(tipOf(world.doc));
  assert.equal(buttons.length, 1);
  assert.equal(buttons[0].textContent, 'Skip');
});

test('focus moves into the tip when it shows', () => {
  const world = makeWorld();
  addAllTargets(world.doc);
  const coach = createCoachMarks({ steps: STEPS, storageKey: KEY, root: world.doc });
  coach.start();
  assert.equal(world.doc.activeElement, tipOf(world.doc));
});

test('skip ends the tour for good and the choice is saved', () => {
  const storage = makeStorage();
  const world = makeWorld(storage);
  addAllTargets(world.doc);
  const coach = createCoachMarks({ steps: STEPS, storageKey: KEY, root: world.doc });
  coach.start();
  buttonsInside(tipOf(world.doc))[0].click();
  assert.equal(tipOf(world.doc), null, 'the tip goes away on skip');
  assert.equal(savedState(storage).status, 'skipped');

  const nextVisit = makeWorld(storage);
  addAllTargets(nextVisit.doc);
  const coachAgain = createCoachMarks({ steps: STEPS, storageKey: KEY, root: nextVisit.doc });
  coachAgain.start();
  assert.equal(tipOf(nextVisit.doc), null, 'a skipped tour does not come back on its own');
});

test('replay starts the tour over after a skip', () => {
  const world = makeWorld();
  addAllTargets(world.doc);
  const coach = createCoachMarks({ steps: STEPS, storageKey: KEY, root: world.doc });
  coach.start();
  coach.skip();
  assert.equal(tipOf(world.doc), null);
  coach.replay();
  const tip = tipOf(world.doc);
  assert.ok(tip, 'replay shows a tip again');
  assert.equal(tip.getAttribute('data-coach-step'), 'see-idea');
  assert.equal(savedState(world.storage).status, 'active');
  assert.equal(savedState(world.storage).index, 0);
});

test('a tour in progress resumes where it left off after a reload', () => {
  const storage = makeStorage();
  const first = makeWorld(storage);
  addAllTargets(first.doc);
  const coach = createCoachMarks({ steps: STEPS, storageKey: KEY, root: first.doc });
  coach.start();
  coach.notify('see-idea');
  assert.equal(savedState(storage).index, 1);

  const second = makeWorld(storage);
  addAllTargets(second.doc);
  const coachAgain = createCoachMarks({ steps: STEPS, storageKey: KEY, root: second.doc });
  coachAgain.start();
  const tip = tipOf(second.doc);
  assert.ok(tip, 'the tour resumes with a tip');
  assert.equal(tip.getAttribute('data-coach-step'), 'spec-review');
  assert.match(tip.textContent, /Give the plan a quick read/);
});

test('a finished tour stays finished after a reload', () => {
  const storage = makeStorage();
  const first = makeWorld(storage);
  addAllTargets(first.doc);
  const coach = createCoachMarks({ steps: STEPS, storageKey: KEY, root: first.doc });
  coach.start();
  coach.notify('see-idea');
  coach.notify('spec-review');
  coach.notify('give-share');
  assert.equal(savedState(storage).status, 'done');

  const second = makeWorld(storage);
  addAllTargets(second.doc);
  const coachAgain = createCoachMarks({ steps: STEPS, storageKey: KEY, root: second.doc });
  coachAgain.start();
  assert.equal(tipOf(second.doc), null, 'a finished tour does not restart on its own');
});

test('Escape closes the tip and skips its step; the next tip waits until the reader acts', () => {
  const world = makeWorld();
  const targets = addAllTargets(world.doc);
  const coach = createCoachMarks({ steps: STEPS, storageKey: KEY, root: world.doc });
  coach.start();
  assert.equal(tipOf(world.doc).getAttribute('data-coach-step'), 'see-idea');

  world.pressEscape();
  assert.equal(tipOf(world.doc), null, 'Escape leaves no tip on screen');
  assert.equal(savedState(world.storage).index, 1, 'the tour is still going, past the skipped step');

  coach.notify('see-idea');
  const tip = tipOf(world.doc);
  assert.ok(tip, 'the next tip comes back once the reader does something');
  assert.equal(tip.getAttribute('data-coach-step'), 'spec-review', 'only the first tip was skipped');

  coach.notify('spec-review');
  world.pressEscape();
  assert.equal(tipOf(world.doc), null, 'Escape on the last tip ends the tour');
  assert.equal(world.doc.activeElement, targets[2], 'focus returns to the target');
});

test('a missing target does not crash, and the tip shows when the target appears', () => {
  const world = makeWorld();
  const coach = createCoachMarks({ steps: STEPS, storageKey: KEY, root: world.doc });
  coach.start();
  assert.equal(tipOf(world.doc), null, 'no tip while the target is missing');

  addTarget(world.doc, 'see-idea');
  world.triggerMutations();
  const tip = tipOf(world.doc);
  assert.ok(tip, 'the tip shows once the target is on the page');
  assert.equal(tip.getAttribute('data-coach-step'), 'see-idea');
});

test('a tip never covers an alert, it moves to a spot that fits', () => {
  const world = makeWorld();
  addTarget(world.doc, 'see-idea', { top: 100, left: 100, width: 120, height: 40 });
  const alert = world.doc.createElement('div');
  alert.setAttribute('role', 'alert');
  alert._rect = { top: 140, left: 60, width: 400, height: 120 };
  world.doc.body.appendChild(alert);

  const coach = createCoachMarks({ steps: STEPS, storageKey: KEY, root: world.doc });
  coach.start();
  const tip = tipOf(world.doc);
  assert.ok(tip, 'the tip still shows');
  assert.notEqual(tip.style.display, 'none');
  const tipRect = tip.getBoundingClientRect();
  assert.equal(
    overlaps(tipRect, alert.getBoundingClientRect()),
    false,
    'the tip moved off the alert'
  );
  assert.equal(tipRect.top, 42, 'the tip went above the target, the first spot that fits');
});

test('a tip hides when every spot would cover something protected', () => {
  const world = makeWorld();
  addTarget(world.doc, 'see-idea', { top: 200, left: 200, width: 100, height: 40 });
  const banner = world.doc.createElement('div');
  banner.setAttribute('data-money', '');
  banner._rect = { top: 0, left: 0, width: 5000, height: 5000 }; // money everywhere: no corner is free either
  world.doc.body.appendChild(banner);

  const coach = createCoachMarks({ steps: STEPS, storageKey: KEY, root: world.doc });
  coach.start();
  const tip = tipOf(world.doc);
  assert.ok(tip, 'the tip element exists');
  assert.equal(tip.style.display, 'none', 'the tip hides rather than cover the money area');
  assert.equal(world.doc.activeElement, null, 'a hidden tip does not take focus');

  coach.notify('see-idea');
  assert.equal(savedState(world.storage).index, 1, 'the tour still advances past a hidden tip');
});

test('reduced motion turns off the tip animation, and only then', () => {
  const calm = makeWorld();
  addAllTargets(calm.doc);
  const calmCoach = createCoachMarks({
    steps: STEPS,
    storageKey: KEY,
    root: calm.doc,
    reducedMotion: true,
  });
  calmCoach.start();
  assert.ok(!tipOf(calm.doc).style.transition, 'no transition when reduced motion is on');

  const lively = makeWorld();
  addAllTargets(lively.doc);
  const livelyCoach = createCoachMarks({ steps: STEPS, storageKey: KEY, root: lively.doc });
  livelyCoach.start();
  assert.match(tipOf(lively.doc).style.transition, /opacity/, 'a transition when motion is fine');
});

test('destroy removes the tip and stops the tour listening', () => {
  const world = makeWorld();
  addAllTargets(world.doc);
  const coach = createCoachMarks({ steps: STEPS, storageKey: KEY, root: world.doc });
  coach.start();
  assert.ok(tipOf(world.doc));
  coach.destroy();
  assert.equal(tipOf(world.doc), null);
  world.pressEscape();
  coach.notify('see-idea');
  assert.equal(tipOf(world.doc), null, 'nothing comes back after destroy');
  assert.equal(savedState(world.storage).index, 0, 'nothing advanced after destroy');
});
