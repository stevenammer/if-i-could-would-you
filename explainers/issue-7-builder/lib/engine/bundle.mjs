// The bundle checker (CONTRACT v3 section 5): every rule a multi-file gift must pass before it's stored or served.
// Pure: no disk, no network. Files arrive as { path, content: string | Buffer }; nothing is rewritten.
import { createHash } from 'node:crypto';
import { validateGift, validateScriptFile, validateCssFile, resolveBundlePath } from '../validator.mjs';

export const BUNDLE_LIMITS = Object.freeze({ minFiles: 1, maxFiles: 40, maxTotalBytes: 3 * 1024 * 1024, maxFileBytes: 1024 * 1024, maxDepth: 4 });
export const ALLOWED_EXTENSIONS = Object.freeze(['.html', '.css', '.js', '.mjs', '.json', '.svg', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.txt', '.md', '.ico']);
export const CONTENT_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.gif': 'image/gif', '.txt': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8', '.ico': 'image/x-icon',
});
const PATH_CHARS = /^[A-Za-z0-9._/-]+$/;

export const extOf = (path) => { const m = /\.[A-Za-z0-9]+$/.exec(String(path)); return m ? m[0].toLowerCase() : ''; };
export const contentTypeOf = (path) => CONTENT_TYPES[extOf(path)] || 'application/octet-stream';
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const toBuffer = (content) => (Buffer.isBuffer(content) ? content : content instanceof Uint8Array ? Buffer.from(content) : Buffer.from(String(content ?? ''), 'utf8'));

// Plain-English reasons, written so the agent's one fix round (and a person) can act on them.
const EXPLAIN = {
  banned_global: 'uses a browser feature gifts can\'t use (network, storage, dialogs, other windows or code from text)',
  banned_member: 'reaches for an object property that could escape the sandbox',
  document_navigation: 'tries to navigate or rewrite the page through the document',
  computed_global_access: 'looks up global names with computed keys, which hides what it touches',
  dynamic_import: 'loads code at runtime with import() or import.meta',
  module_import: 'imports a module that isn\'t one of this bundle\'s own files',
  external_url: 'contains a link to another website; gifts work offline only',
  external_script: 'loads a script that isn\'t one of this bundle\'s own files',
  banned_element: 'uses an HTML element gifts can\'t contain (forms, frames, embeds, links to other pages)',
  event_handler_attribute: 'uses an on* attribute; attach handlers with addEventListener instead',
  javascript_uri: 'uses a javascript: link',
  this_outside_method: 'uses `this` outside a class or object method',
  string_timer: 'passes a string to setTimeout or setInterval',
  script_syntax: 'has a JavaScript syntax error',
  data_check: 'doesn\'t mark each behavior\'s main control with data-check exactly once',
  css_url: 'loads a CSS url() that isn\'t inline data',
  css_import: 'uses @import in CSS',
  css_escape: 'hides CSS behind backslash escapes',
  css_script: 'uses scripted CSS (expression, behavior or -moz-binding)',
  dynamic_element: 'creates an element gifts can\'t create at runtime',
  dynamic_attribute: 'sets an attribute that could load or run something',
  dynamic_event: 'listens for an event name built at runtime; write the event name out in the code',
  dynamic_html: 'builds markup at runtime; put text on the page with textContent and fixed markup only',
  dynamic_url: 'assigns a URL built at runtime; only a fixed data: URI written out in the code may load',
  html_parser: 'parses HTML from text at runtime',
  password_input: 'has a password field',
  file_input: 'has a file picker field',
  // Dec 13 redteam: the computed-key closure and the device/URL-read bans need fix-round words
  // the agent can act on (use a Map, known keys or numeric indexes instead).
  computed_unknown_key: 'looks up a property with a key built at runtime on something that isn\'t provably its own data; use a Map, a key written out in the code, or a numeric index into its own array',
  banned_destructure: 'destructures a name gifts can\'t use; rename its own state instead',
  banned_event: 'listens for a device, clipboard or page-leave event gifts can\'t use',
  banned_name_string: 'carries a banned property name as text, which hides what it touches',
  link_href: 'links somewhere that isn\'t a same-page fragment',
  meta_charset: 'declares a character set gifts can\'t use',
  meta_http_equiv: 'uses a meta refresh or other http-equiv gifts can\'t contain',
  meta_referrer: 'sets a referrer policy gifts can\'t change',
  script_in_string: 'carries script markup inside a string',
  script_src_body: 'has a script that both loads a file and carries inline code',
  script_type: 'uses a script type gifts can\'t run',
  svg_data_script: 'embeds an SVG data URI that carries script or handlers',
  svg_script: 'contains script or embedded content inside an SVG',
  svg_handler: 'contains an on* event attribute inside an SVG',
  svg_external: 'refers to something outside itself inside an SVG',
  svg_entity: 'declares XML entities inside an SVG',
  svg_smil: 'uses SMIL animation inside an SVG; animate with CSS instead',
  svg_import: 'uses @import inside an SVG stylesheet',
  url_read: 'reads back a URL-bearing property (href, src and friends), which reveals the gift\'s own address',
  with_statement: 'uses a with statement, which hides what names refer to',
  empty: 'is empty',
  too_large: 'is too large',
};
const explain = (rule, detail) => `${EXPLAIN[rule] || `breaks the "${rule}" safety rule`}${detail ? ` (${String(detail).slice(0, 120)})` : ''}`;
const v = (rule, detail, path) => ({ rule, detail: path ? `${path}: ${detail}` : detail, ...(path ? { path } : {}) });

function checkPath(path) {
  if (typeof path !== 'string' || !path) return 'has an empty file name';
  if (!PATH_CHARS.test(path)) return 'has characters a bundle path can\'t use (only letters, digits, dot, dash, underscore and /)';
  if (path.startsWith('/')) return 'starts with /; bundle paths are relative';
  const parts = path.split('/');
  if (parts.some((p) => p === '..')) return 'climbs out of the bundle with ..';
  if (parts.some((p) => p === '' || p === '.')) return 'has an empty or "." folder in its path';
  if (parts.some((p) => p.startsWith('.'))) return 'is a hidden dotfile or sits in a hidden folder';
  if (parts.length > BUNDLE_LIMITS.maxDepth) return `is nested deeper than ${BUNDLE_LIMITS.maxDepth} levels`;
  if (!ALLOWED_EXTENSIONS.includes(extOf(path))) return `has a file type bundles can't hold (allowed: ${ALLOWED_EXTENSIONS.join(' ')})`;
  return null;
}

// SVG files are XML: an element or attribute can carry any namespace prefix (<svg:script>, <x:svg x:onload=...>), so
// every rule matches the local name after the prefix, in any namespace.
const SVG_BANNED_ELEMENTS = new Set(['script', 'foreignobject', 'iframe', 'object', 'embed', 'handler', 'listener']);
// SMIL (Dec 13 redteam F6): the HTML validator bans these elements, the bundle .svg checker did
// not. SMIL can retarget href and animate values without script; gifts animate with CSS.
const SVG_SMIL_ELEMENTS = new Set(['animate', 'set', 'animatetransform', 'animatemotion', 'animatecolor', 'discard', 'mpath']);
const SVG_REF_ATTRS = new Set(['href', 'src']);
function checkSvg(text, path, out) {
  const noComments = text.replace(/<!--[\s\S]*?-->/g, '');
  const tags = /<\s*(?![!?\/])([^\s/>]+)([^>]*)>/g;
  const attrs = /(?:^|[\s"'\/])([^\s=/>"']+)\s*=\s*("([^"]*)"|'([^']*)'|[^\s>]+)/g;
  const local = (name) => name.slice(name.lastIndexOf(':') + 1).toLowerCase();
  const seen = new Set();
  const add = (rule, detail) => { const k = `${rule}|${detail}`; if (!seen.has(k)) { seen.add(k); out.push(v(rule, detail, path)); } };
  let t;
  while ((t = tags.exec(noComments))) {
    const el = local(t[1]);
    if (el === 'script') add('svg_script', 'SVG contains a <script>');
    else if (SVG_SMIL_ELEMENTS.has(el)) add('svg_smil', `SVG contains a SMIL <${el}> element; animate with CSS instead`);
    else if (SVG_BANNED_ELEMENTS.has(el)) add('svg_script', `SVG contains a <${el}> element`);
    let a;
    attrs.lastIndex = 0;
    while ((a = attrs.exec(t[2]))) {
      const full = a[1].toLowerCase();
      if (full === 'xmlns' || full.startsWith('xmlns:')) continue;
      const name = local(full);
      const value = (a[3] ?? a[4] ?? a[2] ?? '').trim();
      if (name.startsWith('on')) add('svg_handler', 'SVG contains an on* event attribute');
      if (SVG_REF_ATTRS.has(name) && !value.startsWith('#')) add('svg_external', `SVG refers to something outside itself (${value.slice(0, 60)})`);
    }
  }
  const noNs = noComments.replace(/\sxmlns(?::[^\s=]+)?\s*=\s*("[^"]*"|'[^']*')/gi, '');
  const urls = /url\(\s*(['"]?)([^'")]*)\1\s*\)/gi;
  let m;
  while ((m = urls.exec(noNs))) { const target = m[2].trim(); if (!target.startsWith('#') && !/^data:/i.test(target)) add('svg_external', `SVG loads url(${target.slice(0, 60)})`); }
  if (/\b(?:https?|ftp|file|javascript|wss?):/i.test(noNs)) add('svg_external', 'SVG contains a URL to somewhere else');
  // @import inside an SVG <style> (Dec 13 F6): the string form (@import 'other.css') carries no
  // url() for the check above to catch, and CSS escapes (@\\69mport) hide the keyword. Decode
  // escapes the way the CSS checker does, then refuse any @import, relative or not: a bundle SVG
  // is self-contained, its own files included.
  const cssDecoded = noNs.replace(/\\([0-9a-fA-F]{1,6})\s?/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16))).replace(/\\(.)/g, '$1');
  if (/@import\b/i.test(cssDecoded)) add('svg_import', 'SVG stylesheet uses @import');
  if (/<!ENTITY|<!DOCTYPE[^>]*\[/i.test(text)) add('svg_entity', 'SVG declares XML entities');
  if (/<\?xml-stylesheet/i.test(text)) add('svg_external', 'SVG pulls in a stylesheet');
}

// Returns { ok, violations: [{ rule, detail, path? }] }. `detail` is plain English.
export function checkBundle(files, { behaviorIds = [] } = {}) {
  const violations = [];
  if (!Array.isArray(files)) return { ok: false, violations: [v('bundle_shape', 'The bundle isn\'t a list of files.')] };
  if (files.length < BUNDLE_LIMITS.minFiles) violations.push(v('file_count', 'The bundle is empty. It needs at least index.html.'));
  if (files.length > BUNDLE_LIMITS.maxFiles) violations.push(v('file_count', `The bundle has ${files.length} files; the most it can have is ${BUNDLE_LIMITS.maxFiles}.`));
  const seen = new Set();
  const entries = [];
  let total = 0;
  for (const file of files) {
    const path = file && typeof file.path === 'string' ? file.path : '';
    const problem = checkPath(path);
    if (problem) { violations.push(v('path', `This file ${problem}.`, path || '(no name)')); continue; }
    if (seen.has(path)) { violations.push(v('duplicate_path', 'This file appears twice.', path)); continue; }
    seen.add(path);
    const buf = toBuffer(file.content);
    total += buf.length;
    if (buf.length > BUNDLE_LIMITS.maxFileBytes) violations.push(v('file_too_large', `This file is ${buf.length} bytes; one file can be at most 1 MB.`, path));
    entries.push({ path, buf });
  }
  if (total > BUNDLE_LIMITS.maxTotalBytes) violations.push(v('bundle_too_large', `The bundle is ${total} bytes; the most it can be is 3 MB.`));
  if (!seen.has('index.html')) violations.push(v('no_index', 'The bundle has no index.html at its top level.'));
  if (violations.length) return { ok: false, violations };

  const paths = new Set(entries.map((e) => e.path));
  const checks = new Map();
  for (const { path, buf } of entries) {
    const ext = extOf(path);
    const text = buf.toString('utf8');
    const dir = path.includes('/') ? `${path.slice(0, path.lastIndexOf('/'))}/` : '';
    const importsOk = (imports) => {
      for (const spec of imports) {
        const target = /^\.\.?\//.test(spec) ? resolveBundlePath(dir, spec) : null;
        if (!target || !paths.has(target) || !/\.m?js$/.test(target)) violations.push(v('module_import', explain('module_import', spec), path));
      }
    };
    if (ext === '.html') {
      const r = validateGift(text, { behaviorIds: [], bundle: { paths, base: dir }, maxBytes: BUNDLE_LIMITS.maxFileBytes });
      for (const x of r.violations) violations.push(v(x.rule, explain(x.rule, x.detail), path));
      for (const [id, n] of r.checks) checks.set(id, (checks.get(id) || 0) + n);
      importsOk(r.imports || []);
    } else if (ext === '.js' || ext === '.mjs') {
      let r = validateScriptFile(text, { module: ext === '.mjs' });
      if (ext === '.js' && r.violations.some((x) => x.rule === 'script_syntax')) {
        const asModule = validateScriptFile(text, { module: true });
        if (!asModule.violations.some((x) => x.rule === 'script_syntax')) r = asModule;
      }
      for (const x of r.violations) violations.push(v(x.rule, explain(x.rule, x.detail), path));
      importsOk(r.imports);
    } else if (ext === '.css') {
      for (const x of validateCssFile(text, path).violations) violations.push(v(x.rule, explain(x.rule, x.detail), path));
    } else if (ext === '.svg') {
      checkSvg(text, path, violations);
    } else if (ext === '.json') {
      try { JSON.parse(text); } catch { violations.push(v('json_syntax', 'This JSON file doesn\'t parse.', path)); }
    }
  }
  for (const id of behaviorIds) {
    const n = checks.get(id) || 0;
    if (n !== 1) violations.push(v('data_check', `The control for behavior "${id}" must carry data-check="${id}" exactly once across the HTML files; it appears ${n} times.`));
  }
  const seenV = new Set();
  const unique = violations.filter((x) => { const k = `${x.rule}|${x.detail}`; if (seenV.has(k)) return false; seenV.add(k); return true; });
  return { ok: unique.length === 0, violations: unique };
}

// The stored manifest of a checked bundle.
export function bundleManifest(files) {
  return { entry: 'index.html', files: files.map((f) => { const buf = toBuffer(f.content); return { path: f.path, bytes: buf.length, sha256: sha256(buf) }; }) };
}
export { toBuffer };
