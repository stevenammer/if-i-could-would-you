// Hostile fixtures for the validator hardening pass (Dec 11 security track): aliasing, computed and
// concatenated member names, destructuring, dynamic URL assignment, navigator reach, meta and data-SVG
// smuggling. Every case here passed the validator before this pass unless noted; the allowed cases pin
// the legitimate patterns the hardening must not break.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateGift, validateScriptFile, validateCssFile } from '../lib/validator.mjs';

const page = (body, script = '') => `<!DOCTYPE html><html><head><meta charset="utf-8"><title>t</title></head><body>${body}${script ? `<script>"use strict";\n${script}</script>` : ''}</body></html>`;
const blocked = (html, label) => {
  const r = validateGift(html);
  assert.equal(r.ok, false, `expected blocked: ${label}`);
  return r;
};
const allowed = (html, label) => {
  const r = validateGift(html);
  assert.equal(r.ok, true, `expected allowed: ${label}: ${JSON.stringify(r.violations)}`);
  return r;
};

test('validator: boxed, returned and parameter document aliases cannot write', () => {
  for (const [label, js] of [
    ['boxed concat write', "const b = { d: document }; b.d['wr' + 'ite']('<p>x</p>');"],
    ['array boxed write', "const box = [document]; box[0].write('x');"],
    ['returned document', "function g() { return document; } g().write('x');"],
    ['parameter document', "function f(d) { d.write('x'); } f(document);"],
    ['split name through a variable', "let k = 'loc'; k += 'ation'; const d = document; d[k] = 'x';"],
    ['split name through two variables', "const a = 'loc'; const k = a + 'ation'; const b = { d: document }; b.d[k] = 'x';"],
    ['reversed name', "const b = { d: document }; b.d['etirw'.split('').reverse().join('')]('x');"],
    ['sliced name', "const b = { d: document }; b.d['xwrite'.slice(1)]('x');"],
    ['joined name', "const b = { d: document }; b.d[['wr', 'ite'].join('')]('x');"],
    ['replaced name', "const b = { d: document }; b.d['wrXite'.replace('X', '')]('x');"],
    ['lowercased name', "const b = { d: document }; b.d['WRITE'.toLowerCase()]('x');"],
    ['atob name', "const b = { d: document }; b.d[atob('d3JpdGU=')]('x');"],
    ['char code name', "const b = { d: document }; b.d[String.fromCharCode(119, 114, 105, 116, 101)]('x');"],
    ['template name', "const b = { d: document }; b.d[`wr${'ite'}`]('x');"],
  ]) blocked(page('<p>x</p>', js), label);
});

test('validator: destructuring cannot hand out banned capabilities', () => {
  for (const [label, js] of [
    ['param location', "function f({ location }) { location.href = '#x'; } f(document);"],
    ['param write', "function f({ write }) { write('x'); } f(document);"],
    ['param fetch', "function f({ fetch }) { fetch('x'); }"],
    ['nested location', 'const { a: { location } } = document;'],
    ['computed key', "const k = 'loc' + 'ation'; const { [k]: l } = document;"],
    ['for-of location', 'for (const { location } of [document]) { document.title = "x"; }'],
    ['catch location', 'try {} catch ({ location }) {}'],
    ['clipboard', 'const { clipboard } = navigator; clipboard.readText();'],
    ['sendBeacon', 'const { sendBeacon } = navigator; sendBeacon("x");'],
    ['constructor', 'const { constructor: c } = (() => {});'],
  ]) blocked(page('<p>x</p>', js), label);
  allowed(page('<p>x</p>', 'const { title, ready } = { title: "Hi", ready: true }; document.title = title;'), 'plain destructuring');
});

test('validator: banned capabilities stay banned as member names on any object', () => {
  for (const [label, js] of [
    ['member fetch', "const o = {}; o['fet' + 'ch']('x');"],
    ['member storage', 'const x = {}; x.indexedDB.open("d");'],
    ['member localStorage', 'const x = {}; x.localStorage.setItem("a", "b");'],
    ['member worker', "const x = {}; new x.Worker('y');"],
    ['member postMessage', "const x = {}; x.postMessage('y', '*');"],
    ['member Function', "const x = {}; x.Function('return 1')();"],
    ['member eval', "const x = {}; x.eval('1');"],
    ['constructor through a variable', "const k = 'constr' + 'uctor'; const f = (() => {})[k];"],
    ['proto through a variable', "const k = '__pro' + 'to__'; const o = {}; o[k] = { polluted: 1 };"],
    ['proto through JSON', 'Object.assign({}, JSON.parse(\'{\\"__pro\' + \'to__\\":\\{"x\\":1}\\}\'));'],
    ['proto through a JSON variable', 'const s = \'{\\"__proto__\\":\\{"x\\":1}\\}\'; Object.assign({}, JSON.parse(s));'],
    ['shadow root', "document.body.attachShadow({ mode: 'open' });"],
    ['custom element', "customElements.define('x-foo', class extends HTMLElement {});"],
    ['constructed stylesheet', "const s = new CSSStyleSheet(); s.replaceSync('body{}'); document.adoptedStyleSheets = [s];"],
    ['object URL', "const u = URL.createObjectURL(new Blob(['x'])); document.title = u;"],
    ['form submit', "document.querySelector('form').submit();"],
  ]) blocked(page('<p>x</p>', js), label);
});

test('validator: navigator reach outside the page is refused, plain facts are fine', () => {
  for (const [label, js] of [
    ['clipboard', "navigator.clipboard.writeText('x');"],
    ['clipboard alias', "const n = navigator; n.clipboard.readText();"],
    ['geolocation', 'navigator.geolocation.getCurrentPosition(() => {});'],
    ['media devices', 'navigator.mediaDevices.getUserMedia({ video: true });'],
    ['share', "navigator.share({ text: 'x' });"],
    ['storage', 'navigator.storage.persist();'],
    ['credentials', 'navigator.credentials.get({});'],
  ]) blocked(page('<p>x</p>', js), label);
  blocked(page('<p>x</p>', 'navigator.vibrate(100);'), 'vibrate (Dec 13 F3)');
  allowed(page('<p>x</p>', 'document.title = navigator.language;'), 'language');
});

test('validator: dynamic URL assignment needs fixed safe data', () => {
  for (const [label, js] of [
    ['src from title', "const i = document.createElement('img'); i.src = document.title;"],
    ['src from object property', "const s = { src: 'data:image/png;base64,AA' }; const i = document.createElement('img'); i.src = s.src;"],
    ['srcset from title', "const i = document.createElement('img'); i.srcset = document.title;"],
    ['poster from title', "const v = document.createElement('video'); v.poster = document.title;"],
    ['action from title', "const f = document.body; f.action = document.title;"],
    ['computed src', "const k = 'sr' + 'c'; const i = document.createElement('img'); i[k] = document.title;"],
    ['assign innerHTML', 'Object.assign(document.body, { innerHTML: document.title });'],
    ['assign href', "Object.assign(document.body, { href: document.title });"],
    ['createAttribute href', "const at = document.createAttribute('href'); at.value = 'x';"],
    ['style url built up', "document.body.style.backgroundImage = 'url(' + document.title + ')';"],
    ['setProperty url built up', "document.body.style.setProperty('background', 'url(' + document.title + ')');"],
    ['setProperty unknown image', "document.body.style.setProperty('background-image', document.title);"],
  ]) blocked(page('<p>x</p>', js), label);
  allowed(page('<p>x</p>', "const u = 'data:image/png;base64,AAAA'; const i = document.createElement('img'); i.src = u;"), 'src from fixed data variable');
  allowed(page('<p>x</p>', "const c = document.createElement('canvas'); const i = document.createElement('img'); i.src = c.toDataURL();"), 'src from canvas snapshot');
  allowed(page('<p>x</p>', "document.body.style.background = document.title; document.body.style.setProperty('--c', document.title);"), 'dynamic color stays allowed');
});

test('validator: string timers stay string timers through variables and aliases', () => {
  blocked(page('<p>x</p>', "const s = 'go()'; setTimeout(s, 0);"), 'timer text variable');
  blocked(page('<p>x</p>', "const t = setTimeout; t('go()', 0);"), 'timer alias');
  blocked(page('<p>x</p>', "const x = { setTimeout }; x.setTimeout('go()', 0);"), 'timer member');
  allowed(page('<p>x</p>', 'const go = () => {}; setTimeout(go, 0);'), 'timer function variable');
});

test('validator: meta, noscript, file input and scripted SVG data cannot smuggle', () => {
  allowed(page('<meta http-equiv="content-security-policy" content="default-src \'none\'">'), 'gift-written CSP only restricts');
  blocked(page('<meta http-equiv="refresh" content="0;url=https://evil.example">'), 'meta refresh');
  blocked(page('<meta name="referrer" content="unsafe-url">'), 'referrer policy');
  blocked(page('<meta charset="utf-7">'), 'utf-7 charset');
  blocked(page('<noscript><iframe src="https://evil.example"></iframe></noscript>'), 'noscript iframe');
  blocked(page('<input type="file">'), 'file input');
  blocked(page('<img src="data:image/svg+xml,<svg onload=alert(1)>">'), 'svg onload data URI');
  blocked(page('<img src="data:image/svg+xml,%3Csvg%3E%3Cscript%3Ealert(1)%3C/script%3E%3C/svg%3E">'), 'encoded svg script data URI');
  allowed(page('<img src="data:image/svg+xml,<svg xmlns=%22http://www.w3.org/2000/svg%22><circle r=%224%22/></svg>">'), 'plain svg data URI');
  allowed(page('<noscript><p>Turn on JavaScript to play.</p></noscript>'), 'plain noscript text');
});

test('validator: bundle script and css files get the same hardening', () => {
  assert.equal(validateScriptFile("const b = { d: document }; b.d['wr' + 'ite']('x');").ok, false);
  assert.equal(validateScriptFile('function f({ location }) { return location; }').ok, false);
  assert.equal(validateScriptFile('export const go = () => { document.title = "hi"; };', { module: true }).ok, true);
  assert.equal(validateCssFile("@\\69mport 'https://evil.example/x.css';").ok, false);
  assert.equal(validateCssFile('body { background: url(data:image/png;base64,AA); }').ok, true);
});

test('validator: Object.assign cannot smuggle loading, style or navigation members (Dec 11 release sweep)', () => {
  for (const [label, js] of [
    ['assign src unknown', "const i = document.createElement('img'); Object.assign(i, { src: document.title });"],
    ['assign srcset unknown', "const i = document.createElement('img'); Object.assign(i, { srcset: document.title });"],
    ['assign poster unknown', "const v = document.createElement('video'); Object.assign(v, { poster: document.title });"],
    ['assign background url built up', "Object.assign(document.body.style, { backgroundImage: 'url(' + document.title + ')' });"],
    ['assign style string url built up', "Object.assign(document.body, { style: 'background-image:url(' + document.title + ')' });"],
    ['style string assignment url built up', "document.body.style = 'background-image:url(' + document.title + ')';"],
    ['assign location', "Object.assign(document, { location: document.title });"],
    ['assign cookie', "Object.assign(document, { cookie: document.title });"],
    ['assign srcdoc', "const f = document.body; Object.assign(f, { srcdoc: document.title });"],
    ['computed assign src', "const k = 'sr' + 'c'; const i = document.createElement('img'); Object.assign(i, { [k]: document.title });"],
  ]) blocked(page('<p>x</p>', js), label);
  allowed(page('<p>x</p>', "const i = document.createElement('img'); Object.assign(i, { src: 'data:image/png;base64,AAAA' });"), 'assign fixed data src');
  allowed(page('<p>x</p>', "const c = document.createElement('canvas'); const i = document.createElement('img'); Object.assign(i, { src: c.toDataURL() });"), 'assign canvas snapshot src');
  allowed(page('<p>x</p>', "Object.assign(document.body.style, { color: 'red', transform: 'scale(2)' });"), 'assign plain style');
  allowed(page('<p>x</p>', "const state = { score: 0 }; const k = 'score'; state[k] += 1; document.title = String(state.score);"), 'computed own-state access');
  allowed(page('<p>x</p>', "const state = { location: 'the park' }; document.title = 'x';"), 'a place called location in state');
});

test('validator: a gift never gets a microphone, and navigator destructuring matches member rules', () => {
  for (const [label, js] of [
    ['speech recognition', 'const r = new webkitSpeechRecognition(); r.start();'],
    ['speech recognition standard name', 'const r = new SpeechRecognition(); r.start();'],
    ['media recorder', 'const m = new MediaRecorder(null);'],
    ['boxed speech recognition', 'const x = {}; const r = new x.webkitSpeechRecognition();'],
    ['destructured share', 'const { share } = navigator; share({ text: "x" });'],
    ['destructured bluetooth', 'const { bluetooth } = navigator;'],
    ['destructured wakeLock', 'function f({ wakeLock }) { return wakeLock; }'],
  ]) blocked(page('<p>x</p>', js), label);
});
