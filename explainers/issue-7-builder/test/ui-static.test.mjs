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
  assert.ok(frame.index < at('Practice (no AI at all)') && at('Practice (no AI at all)') < at('Build a real one') && at('Build a real one') < at('id="disclosures"'));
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

test('spec resume: coach text goes in with textContent and the coach box opens when there is a reply', () => {
  const coach = app.slice(app.indexOf('function renderCoach'), app.indexOf('livePrivacy($(\'#coach-input\')'));
  assert.doesNotMatch(coach, /innerHTML|insertAdjacentHTML|outerHTML/);
  assert.match(coach, /some\(\(t\) => t\.role === 'coach'\)\) \$\('#coach-box'\)\.open = true/);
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
