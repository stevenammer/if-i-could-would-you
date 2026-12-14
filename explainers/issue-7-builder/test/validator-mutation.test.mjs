// Mutation tests for lib/validator.mjs (round 2, job 5). These are NEW cases: test/validator.test.mjs already covers
// the basics, so everything here pins a boundary, an ordering, an exact finding code or detail, or the nearest
// allowed look-alike of a banned pattern. Each test names the mutation it kills (an operator flip, a constant
// change, a removed call, a swapped check order, a loosened regex) that the existing suite would let through.
// Where an existing test touches the same area loosely (rule present, wording unchecked), the comment says so.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateGift, validateScriptFile, validateCssFile, resolveBundlePath } from '../lib/validator.mjs';

const page = (body, script = '') => `<!DOCTYPE html><html><head><meta charset="utf-8"><title>t</title></head><body>${body}${script ? `<script>${script}</script>` : ''}</body></html>`;
const raw = (inner) => `<!DOCTYPE html><html><head><meta charset="utf-8"><title>t</title></head><body>${inner}</body></html>`;
const ok = (html, ids = [], opts = {}) => { const r = validateGift(html, { behaviorIds: ids, ...opts }); assert.equal(r.ok, true, JSON.stringify(r.violations)); return r; };
const bad = (html, rule, ids = [], opts = {}) => {
  const r = validateGift(html, { behaviorIds: ids, ...opts });
  assert.equal(r.ok, false, `expected a violation for ${html.slice(0, 120)}`);
  if (rule) assert.ok(r.violations.some((v) => v.rule === rule), `expected rule ${rule}, got ${JSON.stringify(r.violations)}`);
  return r;
};
const rules = (r) => r.violations.map((v) => v.rule);

// ---------------------------------------------------------- 1. Size limits (kills: > mutated to >=, byteLength
// replaced by string length, the second size check deleted, the empty check returning a different rule)

test('size: a page exactly at a custom maxBytes passes, one byte less of room fails with only too_large', () => {
  const html = page('<p>hi</p>');
  const n = Buffer.byteLength(html, 'utf8');
  const atCap = validateGift(html, { maxBytes: n });
  assert.equal(atCap.ok, true, JSON.stringify(atCap.violations));
  const over = validateGift(html, { maxBytes: n - 1 });
  assert.deepEqual(rules(over), ['too_large']);
  assert.equal(over.violations[0].detail, `over ${n - 1} bytes`);
  const under = validateGift(html, { maxBytes: n + 1 });
  assert.equal(under.ok, true, JSON.stringify(under.violations));
});

test('size: multibyte characters count as bytes, not characters', () => {
  const html = page(`<p>${'é'.repeat(20)}</p>`); // each é is 2 bytes in UTF-8
  const bytes = Buffer.byteLength(html, 'utf8');
  assert.ok(bytes > html.length, 'fixture must have more bytes than characters');
  // Room equal to the character count is not enough: kills a mutant that measures string length.
  assert.deepEqual(rules(validateGift(html, { maxBytes: html.length })), ['too_large']);
  assert.equal(validateGift(html, { maxBytes: bytes }).ok, true);
});

test('size: the second check catches a page pushed over the limit by the "use strict" prepend', () => {
  const html = page('<p>x</p>', 'var a = 1;');
  const n = Buffer.byteLength(html, 'utf8'); // exactly at the cap as submitted, so the first check passes
  const r = validateGift(html, { maxBytes: n });
  assert.deepEqual(rules(r), ['too_large']);
  assert.match(r.violations[0].detail, /after strict mode/);
});

test('size: too_large short-circuits, so banned content inside an oversized page is never reported', () => {
  const html = page('<iframe></iframe>', "fetch('/x')");
  const r = validateGift(html, { maxBytes: 10 });
  assert.deepEqual(rules(r), ['too_large']);
  assert.equal(r.checks.size, 0);
});

test('size and empty: whitespace-only and non-string inputs report the exact rule empty (tightens the existing ok-check)', () => {
  for (const input of ['', '   \n\t  ', null, undefined, 42, {}]) {
    const r = validateGift(input);
    assert.equal(r.ok, false);
    assert.deepEqual(r.violations, [{ rule: 'empty', detail: 'no HTML' }], `input ${String(input)}`);
  }
});

// ---------------------------------------------------------- 2. Banned patterns and their nearest allowed
// look-alikes (kills: a name dropped from a banned set, the scope check removed, the Object/Reflect special
// case widened to any object, literalKey accepting computed keys, the timer argument kinds loosened)

test('members: defineProperty and getOwnPropertyDescriptor are banned on any object (Dec 13 F1)', () => {
  // An alias (const O = Object; O.defineProperty) defeated the Object-only check, so the member
  // names themselves are refused wherever they appear; a local method renames.
  bad(page('<p>x</p>', "Object.defineProperty({}, 'x', {});"), 'banned_member');
  bad(page('<p>x</p>', "Object.getOwnPropertyDescriptor({}, 'x');"), 'banned_member');
  bad(page('<p>x</p>', "const o = { defineProperty(a, b, c) {} }; o.defineProperty(1, 'y', {});"), 'banned_member');
  bad(page('<p>x</p>', 'const o = {}; o.getOwnPropertyDescriptor;'), 'banned_member');
});

test('members: a shadowed Object parameter does not disarm the member ban', () => {
  bad(page('<p>x</p>', 'function f(Object) { return Object.defineProperty; }'), 'banned_member');
});

test('members: dynamic access needs provably local data or a numeric key (Dec 13 F1)', () => {
  // x['constructor'] is banned in the existing suite; the same access through a variable key
  // on an unprovable object was the universal bypass. Local data and numeric indexes stay fine.
  bad(page('<p>x</p>', 'function f(x, k) { return x[k]; }'), 'computed_unknown_key');
  ok(page('<p>x</p>', 'const o = { a: 1 }; function f(k) { return o[k]; }'));
  ok(page('<p>x</p>', 'const items = [1, 2]; function f(i) { return items[i]; }'));
  ok(page('<p>x</p>', 'function f(cells) { for (let i = 0; i < 3; i++) cells[i].textContent = String(i); }'));
});

test('globals: a fetch parameter and a local window object are fine, where the globals are banned', () => {
  ok(page('<p>x</p>', "function f(fetch) { return fetch('/x'); }"));
  ok(page('<p>x</p>', 'const window = { open: 1 }; window.open;'));
});

test('document members: .cookie/.location/.domain are banned on any object, alias or not', () => {
  // Track D (Dec 11): const d = document; d.location = ... and box.d.location navigated the gift
  // frame past the document-only check, so these member names are refused on every object. The
  // property key in an object literal stays fine; reading it back by that name does not.
  bad(page('<p>x</p>', "const jar = { cookie: 'a=b' }; jar.cookie;"), 'banned_member');
  bad(page('<p>x</p>', "const jar = { cookie: 'a=b' }; document.title = jar['coo' + 'kie'];"), 'banned_member');
});

test('timers: identifier and member arguments are fine, a call result is a string_timer (existing suite covers literals only)', () => {
  ok(page('<p>x</p>', 'function go() {} setTimeout(go, 1);'));
  ok(page('<p>x</p>', 'const o = { go() {} }; setTimeout(o.go, 1);'));
  bad(page('<p>x</p>', 'function go() {} setTimeout(go(), 1);'), 'string_timer');
});

test('createElement: a no-expression template literal tag is still a literal, and a harmless tag passes', () => {
  bad(page('<p>x</p>', 'document.createElement(`script`);'), 'dynamic_element');
  ok(page('<p>x</p>', "document.createElement('div');"));
});

test("setAttribute: 'title' is fine where 'href' is banned, and 'style' is banned too (existing suite covers onclick and href)", () => {
  ok(page('<p id="a">x</p>', "const el = document.getElementById('a'); el.setAttribute('title', 'hi');"));
  bad(page('<p id="a">x</p>', "const el = document.getElementById('a'); el.setAttribute('style', 'color:red');"), 'dynamic_attribute');
});

// ---------------------------------------------------------- 3. The this boundary (kills: inMethod dropped
// for one node kind, the PropertyDefinition context changed, arrows treated like plain functions)
// Existing suite covers: class method, class getter, class field, static block, object method and get/set,
// and bans plain functions, listener functions, object property function expressions and top-level arrows.

test('this: a class setter and a class static method keep the method this (uncovered neighbors)', () => {
  ok(page('<p>x</p>', 'class A { set s(v) { this.v = v; } }'));
  ok(page('<p>x</p>', 'class A { static m() { return this; } }'));
});

test('this: a class field holding an arrow keeps this, the same field holding a plain function loses it', () => {
  ok(page('<p>x</p>', 'class A { f = () => this; }'));
  bad(page('<p>x</p>', 'class A { f = function () { return this; }; }'), 'this_outside_method');
});

test('this: an arrow stored as an object property still has no method this', () => {
  bad(page('<p>x</p>', 'const o = { f: () => this };'), 'this_outside_method');
});

// ---------------------------------------------------------- 4. Order of checks, exact codes, dedup
// (kills: checkCss steps reordered, the dedup filter removed, the 200 character slice changed,
// the data-check detail reworded)

test('order: in one style block, css_import is reported before css_url', () => {
  const r = bad(page("<style>@import 'theme.css'; body { background: url(https://evil.example/a.png); }</style>"), 'css_import');
  assert.deepEqual(rules(r).slice(0, 2), ['css_import', 'css_url']);
});

test('dedup: the identical violation twice is reported once, in both HTML and script checks', () => {
  const imgs = bad(page('<img src="https://evil.example/x.png"><img src="https://evil.example/x.png">'), 'external_url');
  assert.equal(imgs.violations.filter((v) => v.rule === 'external_url').length, 1);
  const fetches = bad(page('<p>x</p>', 'fetch(1); fetch(1);'), 'banned_global');
  assert.equal(fetches.violations.length, 1);
});

test('details are truncated at exactly 200 characters', () => {
  const longName = 'a'.repeat(250);
  const r = bad(page('<p>x</p>', `const v = ${longName}[k];`), 'computed_global_access');
  assert.equal(r.violations[0].detail.length, 200);
});

test('data_check: the detail names the exact count, 0 and 2 (existing suite asserts the rule only)', () => {
  const zero = bad(page('<p>x</p>'), 'data_check', ['b1']);
  assert.equal(zero.violations[0].detail, 'data-check="b1" appears 0 times (needs exactly 1)');
  const two = bad(page('<p data-check="b1">a</p><p data-check="b1">b</p>'), 'data_check', ['b1']);
  assert.equal(two.violations[0].detail, 'data-check="b1" appears 2 times (needs exactly 1)');
  assert.equal(two.checks.get('b1'), 2);
});

// ---------------------------------------------------------- 5. URL and attribute edges (kills: cleanUrl
// losing its control-character strip or its lowercase, the formaction branch moved after the fragment
// allowance, the srcset loop dropped, the plain-attribute URL scan removed)

test('urls: an uppercase scheme and a leading control character still read as a javascript URI', () => {
  bad(page('<a href="JaVaScRiPt:alert(1)">a</a>'), 'javascript_uri');
  bad(page('<a href="&#x01;javascript:alert(1)">a</a>'), 'javascript_uri');
});

test('urls: formaction is a banned attribute even with a harmless fragment value', () => {
  bad(page('<button formaction="#">a</button>'), 'banned_attribute');
});

test('urls: a srcset mixing one data URL and one external URL is still external_url', () => {
  bad(page('<img srcset="data:image/png;base64,AA 1x, https://evil.example/a.png 2x">'), 'external_url');
});

test('urls: a fragment-only src on an img passes, because the fragment allowance sits in the generic branch', () => {
  ok(page('<img src="#frag" alt="">'));
});

test('urls: a protocol-relative URL in a plain attribute is external_url via the text scan', () => {
  bad(page('<div data-x="//evil.example/x">a</div>'), 'external_url');
});

// ---------------------------------------------------------- 6. CSS edges (kills: comment stripping removed,
// the data: and fragment allowances in the url check dropped, the escape check removed, checkCss not
// being called for style attributes)

test('css: an @import inside a comment is stripped before checking and passes; in a style attribute it is css_import', () => {
  ok(page("<style>/* @import 'x.css'; */ body { color: red; }</style>"));
  bad(page(`<div style="@import 'x.css'">a</div>`), 'css_import');
});

test('css: expression() in a comment passes, live expression() is css_script (a rule the existing suite never fires)', () => {
  ok(page('<style>/* body { width: expression(alert(1)); } */ body { color: red; }</style>'));
  bad(page('<style>body{width:expression(alert(1))}</style>'), 'css_script');
});

test('css: url() with a data target or a fragment target passes in a style element', () => {
  ok(page('<style>body{background:url(data:image/png;base64,AA)} svg{fill:url(#grad)}</style>'));
});

test('css: a backslash-escaped url is css_escape', () => {
  bad(page('<style>body{background:\\75rl(https://evil.example/a.png)}</style>'), 'css_escape');
});

test('css: image-set with an external URL is css_url', () => {
  bad(page('<style>body{background:image-set("https://evil.example/a.png")}</style>'), 'css_url');
});

// ---------------------------------------------------------- 7. Bundle paths and bundle mode (kills:
// resolveBundlePath letting .. escape, the scheme or backslash guards dropped, query stripping removed,
// bundleRef accepting a missing file or the wrong file kind)

test('resolveBundlePath: escapes, absolutes, schemes and backslashes are refused', () => {
  assert.equal(resolveBundlePath('', '../x.js'), null);
  assert.equal(resolveBundlePath('assets/', '../../secret.js'), null);
  assert.equal(resolveBundlePath('', '/abs.js'), null);
  assert.equal(resolveBundlePath('', 'https://evil.example/x.js'), null);
  assert.equal(resolveBundlePath('', 'a\\b.js'), null);
  assert.equal(resolveBundlePath('', ''), null);
});

test('resolveBundlePath: query and hash are stripped, dot segments normalize, a base joins and may climb within the root', () => {
  assert.equal(resolveBundlePath('', 'app.js?v=2#top'), 'app.js');
  assert.equal(resolveBundlePath('', './lib/../app.js'), 'app.js');
  assert.equal(resolveBundlePath('assets/', 'img/cat.png'), 'assets/img/cat.png');
  assert.equal(resolveBundlePath('assets/', '../secret.js'), 'secret.js');
});

test('bundle mode: bundle files pass where the single-file rules would refuse, missing files do not', () => {
  const bundle = { base: '', paths: new Set(['app.js', 'style.css', 'cat.png']) };
  ok(raw('<script type="module" src="app.js"></script>'), [], { bundle });
  ok(raw('<link rel="stylesheet" href="style.css">'), [], { bundle });
  ok(raw('<img src="cat.png" alt="">'), [], { bundle });
  bad(raw('<script src="missing.js"></script>'), 'external_script', [], { bundle });
  bad(raw('<link rel="stylesheet" href="other.css">'), 'banned_element', [], { bundle });
});

// ---------------------------------------------------------- 8. Script and CSS file entry points (kills:
// validateScriptFile flagging imports instead of collecting them, validateCssFile skipping checkCss)

test('validateScriptFile: a module import is collected in imports, not flagged; a banned global still is', () => {
  const r = validateScriptFile("import x from './other.js';\nexport { x };", { module: true });
  assert.equal(r.ok, true, JSON.stringify(r.violations));
  assert.deepEqual(r.imports, ['./other.js']);
  const f = validateScriptFile("fetch('/x');");
  assert.equal(f.ok, false);
  assert.ok(f.violations.some((v) => v.rule === 'banned_global'));
});

test('validateScriptFile: without module mode an import statement is a syntax finding, matching the inline path', () => {
  const r = validateScriptFile("import x from './y.js';");
  assert.equal(r.ok, false);
  assert.ok(r.violations.some((v) => v.rule === 'script_syntax'), JSON.stringify(r.violations));
});

test('validateCssFile: @import is css_import, a clean sheet passes, an external url is css_url', () => {
  const imp = validateCssFile("@import 'x.css';");
  assert.equal(imp.ok, false);
  assert.ok(imp.violations.some((v) => v.rule === 'css_import'));
  assert.equal(validateCssFile('body { color: red; }').ok, true);
  const url = validateCssFile('body { background: url(https://evil.example/a.png); }');
  assert.ok(url.violations.some((v) => v.rule === 'css_url'), JSON.stringify(url.violations));
});

// ---------------------------------------------------------- 9. Scope edges (kills: scope.has walking only
// one level, catch and destructured names never registered, var hoisting to the wrong scope)

test('scope: a banned name declared only inside a function does not protect the same name outside it', () => {
  bad(page('<p>x</p>', "function f() { const fetch = 1; return fetch; } fetch('/x');"), 'banned_global');
});

test('scope: a banned name declared at the top protects uses inside nested functions', () => {
  ok(page('<p>x</p>', 'const fetch = () => 1; function f() { return fetch(); } f();'));
});

test('scope: a catch parameter shadows banned globals; a destructured parameter does not', () => {
  ok(page('<p>x</p>', 'try { throw 1; } catch (location) { location.x; }'));
  // Deliberate hardening (Dec 11 security track): f({ fetch, location }) called with the window or
  // the document hands out exactly what the member rules refuse, so the pattern itself is refused.
  bad(page('<p>x</p>', 'function f({ fetch, location }) { return fetch(location); }'));
});

test('scope: a var declared in a block hoists to the whole function', () => {
  ok(page('<p>x</p>', 'function f() { if (1) { var fetch = 1; } return fetch; }'));
});

// ---------------------------------------------------------- 10. Script type edges (kills: the type value
// no longer trimmed or lowercased before the JS_TYPES lookup, the empty type dropped from the set)

test('script type: surrounding whitespace and uppercase still count as JavaScript, and an empty type is fine', () => {
  ok(raw('<script type=" TEXT/JAVASCRIPT ">var a = 1;</script>'));
  ok(raw('<script type="">var a = 1;</script>'));
});

test('script type: a module script in bundle mode collects its imports on the result', () => {
  const bundle = { base: '', paths: new Set(['app.js']) };
  const r = ok(raw('<script type="module">import x from "./app.js";</script>'), [], { bundle });
  assert.deepEqual(r.imports, ['./app.js']);
});

test('urls: a control character inside the scheme does not hide a javascript URI', () => {
  const html = '<!DOCTYPE html><html><body><a href="java\tscript:alert(1)">x</a><button data-check="b1">b</button></body></html>';
  const r = validateGift(html, { behaviorIds: ['b1'] });
  assert.ok(r.violations.some((v) => v.rule === 'javascript_uri'), JSON.stringify(r.violations));
});
