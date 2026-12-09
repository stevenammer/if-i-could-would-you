import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateGift } from '../lib/validator.mjs';

const page = (body, script = '') => `<!DOCTYPE html><html><head><meta charset="utf-8"><title>t</title></head><body>${body}${script ? `<script>${script}</script>` : ''}</body></html>`;
const ok = (html, ids = []) => { const r = validateGift(html, { behaviorIds: ids }); assert.equal(r.ok, true, JSON.stringify(r.violations)); return r; };
const bad = (html, rule, ids = []) => {
  const r = validateGift(html, { behaviorIds: ids });
  assert.equal(r.ok, false, `expected a violation for ${html.slice(0, 120)}`);
  if (rule) assert.ok(r.violations.some((v) => v.rule === rule), `expected rule ${rule}, got ${JSON.stringify(r.violations)}`);
  return r;
};

test('a normal gift passes, and "use strict" is prepended to each inline script', () => {
  const r = ok(page('<button data-check="b1" id="b">Open</button><p id="m" hidden>Hi</p>',
    `// a comment with https://example.com is fine
const top = 3; let location = { x: 1 }; const state = { top: 1, location: 'the park' };
const el = document.getElementById('b');
el.addEventListener('click', function (event) { event.currentTarget.textContent = 'Opened'; document.getElementById('m').hidden = false; });
const r = el.getBoundingClientRect().top; setTimeout(() => {}, 10);
const d = document.getElementById('dlg'); if (d) d.open = true;
class A { m() { return this; } static n = this; x = this; static { this.y = 1; } get g() { return this; } }
const o = { m() { return this; }, get g() { return this; }, set s(v) { this.v = v; } };`), ['b1']);
  assert.match(r.html, /<script>"use strict";\n\/\/ a comment/);
  assert.deepEqual(r.violations, []);
});

test('an existing "use strict" is not doubled', () => {
  const r = ok(page('<p>x</p>', '"use strict";\nvar a = 1;'));
  assert.equal(r.html.match(/use strict/g).length, 1);
});

test('each behavior id must appear as data-check exactly once', () => {
  bad(page('<p>x</p>'), 'data_check', ['b1']);
  bad(page('<p data-check="b1">a</p><p data-check="b1">b</p>'), 'data_check', ['b1']);
  ok(page('<p data-check="b1">a</p><p data-check="b2">b</p>'), ['b1', 'b2']);
});

const scriptCases = {
  banned_global: ["fetch('/x')", 'new XMLHttpRequest()', "new WebSocket('x')", "new EventSource('x')", "eval('1')", "Function('x')", "location = 'x'",
    "open('x')", 'top.x', 'parent.x', 'opener.x', 'frames.x', 'globalThis.x', 'window.x', 'self.x', 'history.back()', 'new RTCPeerConnection()',
    'new webkitRTCPeerConnection()', 'new RTCDataChannel()', "new Worker('x')", 'localStorage.x = 1', 'sessionStorage.x', "alert('hi')", "confirm('x')",
    "prompt('x')", "Reflect.get(a, 'b')", 'postMessage(1)'],
  banned_member: ['(() => {}).constructor', "x['constructor']", 'x[`constructor`]', 'x.__proto__', "x['__proto__']", 'X.prototype.y = 1',
    'document.defaultView.fetch', 'document.body.ownerDocument', 'e.source', 'e.view', "navigator.sendBeacon('x')", 'Object.getPrototypeOf(x)',
    'Object.setPrototypeOf(x, y)', 'el.getRootNode()'],
  this_outside_method: ['this.x = 1', '(() => this)()', 'function f() { return this; }', "el.addEventListener('click', function () { this.hidden = true; })",
    'const o = { f: function () { return this; } }', 'class A { m() { return function () { return this; }; } }', 'function F() { this.a = 1; }'],
  computed_global_access: ["document['loc' + 'ation'] = 'x'", 'document[k]', 'navigator[k]'],
  document_navigation: ["document.write('x')", 'document.location', 'document.cookie', "document.domain = 'x'", 'document.open()', 'el.parentNode.location'],
  string_timer: ["setTimeout('go()', 1)", 'setTimeout(`go()`, 1)', "setInterval('x' + y, 1)"],
  dynamic_import: ["import('x')"],
  external_url: ["const u = 'https://evil.example/x'", "const u = '//evil.example/x'", 'const u = `http://x.example`', "const u = 'wss://x.example'"],
  banned_name_string: ["const k = 'location'", "const k = 'constructor'"],
  dynamic_element: ["document.createElement('iframe')", "document.createElement('script')", 'document.createElement(tag)', "document.createElement('a')"],
  dynamic_attribute: ["el.setAttribute('onclick', 'x')", "el.setAttribute('href', u)", 'el.setAttribute(name, v)'],
  script_syntax: ['with (x) {}', 'let let = 1', 'function ('],
};
for (const [rule, snippets] of Object.entries(scriptCases)) {
  test(`script rule ${rule}`, () => { for (const s of snippets) bad(page('<p>x</p>', s), rule === 'script_syntax' ? null : rule); });
}

test('arrows inside methods keep the method this', () => {
  ok(page('<p>x</p>', 'class A { m() { return [1].map(() => this); } } const o = { m() { setTimeout(() => this, 1); } };'));
});

test('scope-aware: locals and properties named like globals are fine', () => {
  ok(page('<p>x</p>', 'const top = 1; const location = { lat: 1 }; function open(){} open(); var history = []; history.push(1); const score = { top: 2, parent: 3 }; score.top += 1;'));
  ok(page('<p>x</p>', 'function f(window) { return window; } const self = 1; f(self);'));
});

test('markup in script strings gets the HTML rules (innerHTML injection)', () => {
  bad(page('<p id="a">x</p>', "document.getElementById('a').innerHTML = '<img src=x onerror=alert(1)>';"), 'event_handler_attribute');
  bad(page('<p id="a">x</p>', "document.getElementById('a').innerHTML = '<iframe></iframe>';"));
  ok(page('<ul id="a"></ul>', "document.getElementById('a').innerHTML = '<li>one</li><li>two</li>';"));
});

const htmlCases = {
  event_handler_attribute: ['<button onclick="x()">a</button>', '<svg onload="x()"></svg>', '<img src="data:image/png;base64,AA" onerror="x">'],
  javascript_uri: ['<a href="javascript:alert(1)">a</a>', '<a href=" jav&#x09;ascript:alert(1)">a</a>', '<div data-x="javascript:1">a</div>'],
  link_href: ['<a href="page2.html">a</a>', '<area href="x">', '<svg><use href="other.svg#a"/></svg>'],
  external_url: ['<img src="https://e.example/x.png">', '<img src="cat.png">', '<video poster="//e.example/p.jpg"></video>', '<img srcset="https://e.example/a.png 1x">',
    '<div title="see https://e.example">a</div>'],
  css_import: ["<style>@import 'x.css';</style>", '<style>@import url(data:text/css,a);</style>'],
  css_url: ['<div style="background:url(https://e.example/a.png)">a</div>', '<style>body{background:url(a.png)}</style>'],
  banned_element: ['<iframe></iframe>', '<object></object>', '<embed>', '<base href="#">', '<form></form>', '<link rel="stylesheet" href="x.css">',
    '<svg><animate attributeName="x"/></svg>', '<svg><set attributeName="x"/></svg>', '<svg><animateTransform/></svg>', '<svg><animateMotion/></svg>'],
  password_input: ['<input type="password">', '<input type=PASSWORD>'],
  meta_http_equiv: ['<meta http-equiv="refresh" content="0;url=x">', '<meta http-equiv="set-cookie" content="a=b">'],
  svg_script: ['<svg><script>1</script></svg>'],
  script_type: ['<script type="module">1</script>', '<script type="text/babel">1</script>', '<script type="application/json">{}</script>'],
  external_script: ['<script src="x.js"></script>', '<script src="data:text/javascript,1"></script>'],
  banned_attribute: ['<button formaction="x">a</button>'],
};
for (const [rule, snippets] of Object.entries(htmlCases)) {
  test(`html rule ${rule}`, () => { for (const s of snippets) bad(page(s), rule); });
}

test('data: images, fragment links, CSP meta and CSS data urls are allowed', () => {
  ok(page('<a href="#top">up</a><img alt="" src="data:image/png;base64,AAAA"><div style="background:url(data:image/png;base64,AA)">a</div><svg><use href="#s"/></svg>'));
  ok(`<!DOCTYPE html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'"></head><body>x</body></html>`);
});

test('over 64 KB is rejected', () => {
  bad(page(`<p>${'a'.repeat(66 * 1024)}</p>`), 'too_large');
});

test('the parent-posting error reporter itself would fail validation (it is injected after)', () => {
  bad(page('<p>x</p>', 'parent.postMessage({}, "*")'), 'banned_global');
});

test('empty or non-string input fails', () => {
  assert.equal(validateGift('', {}).ok, false);
  assert.equal(validateGift(null, {}).ok, false);
});
