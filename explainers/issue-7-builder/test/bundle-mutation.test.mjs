// Mutation tests for the bundle checker (lib/engine/bundle.mjs). NEW tests only: the good bundle, the loose rule
// presence checks, the SVG namespace cases and the basic manifest are covered by test/bundle.test.mjs. These pin
// the exact structural boundaries (derived from BUNDLE_LIMITS, never hardcoded), the short circuit that keeps
// content checks from running after a structural failure, extension look-alikes, import resolution edges, the
// explain() fallback wording and its 120 character truncation, and manifest byte counting.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { checkBundle, bundleManifest, BUNDLE_LIMITS, extOf, contentTypeOf } from '../lib/engine/bundle.mjs';

const INDEX = '<!DOCTYPE html><html><body><button data-check="b1">a</button></body></html>';
const base = (extra = []) => [{ path: 'index.html', content: INDEX }, ...extra];
const rules = (files, opts = { behaviorIds: ['b1'] }) => checkBundle(files, opts).violations.map((v) => v.rule);
const okWith = (extra, opts) => checkBundle(base(extra), opts || { behaviorIds: ['b1'] });

// ------------------------------------------------------------------ exact structural boundaries

test('file count: exactly maxFiles files passes, maxFiles + 1 fails with file_count as the only finding', () => {
  const fill = (n) => Array.from({ length: n }, (_, i) => ({ path: `f${i}.txt`, content: 'x' }));
  const at = okWith(fill(BUNDLE_LIMITS.maxFiles - 1));
  assert.equal(at.ok, true, JSON.stringify(at.violations));
  const over = checkBundle(base(fill(BUNDLE_LIMITS.maxFiles)), { behaviorIds: ['b1'] });
  assert.equal(over.ok, false);
  assert.deepEqual(over.violations.map((v) => v.rule), ['file_count']);
});

test('total bytes: exactly maxTotalBytes passes, one byte over fails with bundle_too_large as the only finding', () => {
  const indexBytes = Buffer.byteLength(INDEX);
  const padTotal = BUNDLE_LIMITS.maxTotalBytes - indexBytes;
  const chunk = BUNDLE_LIMITS.maxFileBytes;
  const sizes = [];
  let left = padTotal;
  while (left > 0) { const n = Math.min(chunk, left); sizes.push(n); left -= n; }
  const pads = (list) => list.map((n, i) => ({ path: `pad${i}.txt`, content: Buffer.alloc(n) }));
  const at = okWith(pads(sizes));
  assert.equal(at.ok, true, JSON.stringify(at.violations));
  const overSizes = [...sizes];
  overSizes[overSizes.length - 1] += 1;
  const over = checkBundle(base(pads(overSizes)), { behaviorIds: ['b1'] });
  assert.deepEqual(over.violations.map((v) => v.rule), ['bundle_too_large']);
});

test('depth: a file at exactly maxDepth passes; one level deeper fails and the detail names the limit from BUNDLE_LIMITS', () => {
  const atPath = `${Array.from({ length: BUNDLE_LIMITS.maxDepth - 1 }, (_, i) => `d${i}`).join('/')}/leaf.txt`;
  assert.equal(okWith([{ path: atPath, content: 'x' }]).ok, true);
  const deepPath = `${Array.from({ length: BUNDLE_LIMITS.maxDepth }, (_, i) => `d${i}`).join('/')}/leaf.txt`;
  const r = checkBundle(base([{ path: deepPath, content: 'x' }]), { behaviorIds: ['b1'] });
  assert.deepEqual(r.violations.map((v) => v.rule), ['path']);
  assert.ok(r.violations[0].detail.includes(`deeper than ${BUNDLE_LIMITS.maxDepth} levels`), r.violations[0].detail);
});

// ------------------------------------------------------------------ check order and short circuit

test('a structural failure short circuits: a path violation plus a banned script in a valid file reports only the structural finding', () => {
  const r = checkBundle(base([
    { path: '../evil.txt', content: 'x' },
    { path: 'bad.js', content: 'fetch("/x");' },
  ]), { behaviorIds: ['b1'] });
  assert.deepEqual(r.violations.map((v) => v.rule), ['path'], 'content checks never ran, so no banned_global');
});

test('an empty list gives file_count and no_index together; a non-list gives bundle_shape alone', () => {
  assert.deepEqual(rules([]), ['file_count', 'no_index']);
  for (const notList of ['nope', null, undefined, 42, { length: 0 }]) {
    const r = checkBundle(notList);
    assert.equal(r.ok, false);
    assert.deepEqual(r.violations.map((v) => v.rule), ['bundle_shape'], String(notList));
  }
});

test('duplicate_path is case sensitive: App.js and app.js coexist', () => {
  const r = okWith([
    { path: 'App.js', content: 'export const a = 1;' },
    { path: 'app.js', content: 'export const b = 2;' },
  ]);
  assert.equal(r.ok, true, JSON.stringify(r.violations));
});

// ------------------------------------------------------------------ path edges

test('path edges: a segment ending in a dot passes, a dot segment mid-path is a hidden file, a trailing slash is an empty segment', () => {
  assert.equal(okWith([{ path: 'a./b.js', content: 'export const a = 1;' }]).ok, true, 'a. is not a dotfile and not an empty segment');
  const hidden = checkBundle(base([{ path: 'a/.hidden.js', content: 'x' }]), { behaviorIds: ['b1'] });
  assert.deepEqual(hidden.violations.map((v) => v.rule), ['path']);
  assert.match(hidden.violations[0].detail, /hidden dotfile/);
  assert.deepEqual(rules(base([{ path: 'a/b.js/', content: 'x' }])), ['path']);
  assert.deepEqual(rules(base([{ path: 'dir/', content: 'x' }])), ['path']);
});

test('an uppercase extension is still its type: x.JS is checked and accepted as a script', () => {
  assert.equal(okWith([{ path: 'x.JS', content: 'export const a = 1;' }]).ok, true);
  assert.deepEqual(rules(base([{ path: 'x.JS', content: 'fetch("/x");' }])), ['banned_global'], 'the uppercase script is content checked, not waved through');
});

test('the index rule is exact and top level only: INDEX.HTML and sub/index.html both leave the bundle with no_index alone', () => {
  for (const p of ['INDEX.HTML', 'sub/index.html']) {
    const r = checkBundle([{ path: p, content: INDEX }], { behaviorIds: [] });
    assert.deepEqual(r.violations.map((v) => v.rule), ['no_index'], p);
  }
});

test('a .txt file with binary Buffer content is fine and counts bytes, not characters', () => {
  const bin = { path: 'bin.txt', content: Buffer.from([0xff, 0xfe, 0x00, 0x61]) };
  assert.equal(okWith([bin]).ok, true);
  assert.equal(bundleManifest([bin]).files[0].bytes, 4);
});

// ------------------------------------------------------------------ extension look-alikes

test('extension look-alikes: .htm and .jpe fail, .jpeg and .mjs pass, and only the last extension counts', () => {
  assert.deepEqual(rules(base([{ path: 'x.htm', content: 'x' }])), ['path']);
  assert.deepEqual(rules(base([{ path: 'x.jpe', content: 'x' }])), ['path']);
  assert.deepEqual(rules(base([{ path: 'x.tar.gz', content: 'x' }])), ['path']);
  assert.equal(okWith([{ path: 'x.jpeg', content: 'x' }]).ok, true);
  assert.equal(okWith([{ path: 'x.mjs', content: 'export const a = 1;' }]).ok, true);
  const disguised = okWith([{ path: 'x.js.txt', content: 'fetch("/x");' }]);
  assert.equal(disguised.ok, true, 'x.js.txt is a text file; its content is not script checked');
});

// ------------------------------------------------------------------ content checks: explain, imports, JSON, SVG, dedup

test('explain fallback: a rule with no EXPLAIN entry reads as breaks the "<rule>" safety rule, with the path prefixed', () => {
  const r = checkBundle(base([{ path: 'p.html', content: '<!DOCTYPE html><button formaction="#">x</button>' }]), { behaviorIds: ['b1'] });
  const v = r.violations.find((x) => x.rule === 'banned_attribute');
  assert.ok(v, JSON.stringify(r.violations));
  assert.equal(v.detail, 'p.html: breaks the "banned_attribute" safety rule (<button formaction>)');
});

test('explain truncates the wrapped detail at 120 characters', () => {
  const spec = `./${'a'.repeat(200)}.js`;
  const r = checkBundle(base([{ path: 'bad.js', content: `import x from '${spec}';` }]), { behaviorIds: ['b1'] });
  const v = r.violations.find((x) => x.rule === 'module_import');
  assert.ok(v, JSON.stringify(r.violations));
  assert.ok(v.detail.includes(`./${'a'.repeat(118)}`), 'the import path is cut at exactly 120 characters inside the parentheses');
  assert.ok(!v.detail.includes('a'.repeat(119)));
  assert.ok(v.detail.endsWith(')'));
});

test('imports: a JS import of a bundle .css or .json file is module_import; only .js and .mjs targets pass', () => {
  const css = okWith([
    { path: 'style.css', content: 'p{color:red}' },
    { path: 'app.js', content: "import './style.css';" },
  ]);
  assert.ok(css.violations.some((v) => v.rule === 'module_import'), JSON.stringify(css.violations));
  const json = okWith([
    { path: 'data.json', content: '{}' },
    { path: 'app.js', content: "import d from './data.json';" },
  ]);
  assert.ok(json.violations.some((v) => v.rule === 'module_import'), JSON.stringify(json.violations));
});

test('imports: escaping the bundle root is module_import, from the top level and from a deep file; a parent import inside the root passes', () => {
  assert.ok(rules(base([{ path: 'app.js', content: "import x from '../../outside.js';" }])).includes('module_import'));
  assert.ok(rules(base([{ path: 'a/b/c.js', content: "import x from '../../../outside.js';" }])).includes('module_import'));
  const inside = okWith([
    { path: 'a/n.js', content: 'export const n = 1;' },
    { path: 'a/b/c.js', content: "import { n } from '../n.js';\ndocument.body.dataset.n = String(n);" },
  ]);
  assert.equal(inside.ok, true, JSON.stringify(inside.violations));
});

test('JSON: a BOM or a trailing comma is json_syntax; padded valid JSON passes', () => {
  assert.deepEqual(rules(base([{ path: 'd.json', content: '\uFEFF{"a":1}' }])), ['json_syntax']);
  assert.deepEqual(rules(base([{ path: 'd.json', content: '{"a":1,}' }])), ['json_syntax']);
  assert.equal(okWith([{ path: 'd.json', content: '  { "a": 1 }  ' }]).ok, true);
});

test('SVG: an entity declaration is svg_entity with its plain detail; an xml-stylesheet instruction is svg_external; a data: url() passes', () => {
  const ent = checkBundle(base([{ path: 'a.svg', content: '<!DOCTYPE svg [<!ENTITY x "y">]><svg xmlns="http://www.w3.org/2000/svg"><text>&x;</text></svg>' }]), { behaviorIds: ['b1'] });
  const ev = ent.violations.find((x) => x.rule === 'svg_entity');
  assert.ok(ev, JSON.stringify(ent.violations));
  assert.equal(ev.detail, 'a.svg: SVG declares XML entities');
  const pi = rules(base([{ path: 'a.svg', content: '<?xml-stylesheet type="text/css" href="evil.css"?><svg xmlns="http://www.w3.org/2000/svg"></svg>' }]));
  assert.ok(pi.includes('svg_external'), pi.join(','));
  const dataUrl = okWith([{ path: 'a.svg', content: '<svg xmlns="http://www.w3.org/2000/svg"><rect style="fill:url(data:image/png;base64,AA)"/></svg>' }]);
  assert.equal(dataUrl.ok, true, JSON.stringify(dataUrl.violations));
});

test('dedup: the same banned script in two files gives two findings (the path differs); twice in one file gives one', () => {
  const two = checkBundle(base([
    { path: 'a.js', content: 'fetch(1);' },
    { path: 'b.js', content: 'fetch(1);' },
  ]), { behaviorIds: ['b1'] });
  assert.equal(two.violations.filter((v) => v.rule === 'banned_global').length, 2);
  const once = checkBundle(base([{ path: 'a.js', content: 'fetch(1); fetch(1);' }]), { behaviorIds: ['b1'] });
  assert.equal(once.violations.filter((v) => v.rule === 'banned_global').length, 1);
});

// ------------------------------------------------------------------ manifest and small helpers

test('bundleManifest: an empty file hashes to the empty sha256, multibyte text counts UTF-8 bytes, and Buffer and string agree', () => {
  const empty = bundleManifest([{ path: 'e.txt', content: '' }]);
  assert.equal(empty.files[0].bytes, 0);
  assert.equal(empty.files[0].sha256, 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  const asString = bundleManifest([{ path: 'e.txt', content: 'é' }]).files[0];
  const asBuffer = bundleManifest([{ path: 'e.txt', content: Buffer.from('é', 'utf8') }]).files[0];
  assert.equal(asString.bytes, 2);
  assert.equal(asBuffer.bytes, 2);
  assert.equal(asString.sha256, asBuffer.sha256);
  assert.equal(asString.sha256, createHash('sha256').update(Buffer.from('é', 'utf8')).digest('hex'));
});

test('extOf and contentTypeOf neighbors: case folding, a trailing dot, a double extension, an unknown type', () => {
  assert.equal(extOf('x.JS'), '.js');
  assert.equal(extOf('archive.tar.gz'), '.gz');
  assert.equal(extOf('x.'), '');
  assert.equal(extOf('noext'), '');
  assert.equal(contentTypeOf('x.svg'), 'image/svg+xml');
  assert.equal(contentTypeOf('x.bin'), 'application/octet-stream');
});
