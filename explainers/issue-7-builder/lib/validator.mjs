// The gift validator (plan 6.5, 6.18, 6.20, round 7, round 10). Server-side, before anything is stored.
// HTML is parsed with parse5 and every inline script with acorn, so checks run on trees, not on text. Script checks are
// scope-aware: a local variable or object property named `top` or `location` is fine; the global one isn't.
// Every rule here has a fixture in test/validator.test.mjs.
import { parse, parseFragment, serialize } from 'parse5';
import * as acorn from 'acorn';
import { MAX_GIFT_BYTES } from './caps.mjs';

const STRICT = '"use strict";\n';
const JS_TYPES = new Set(['', 'text/javascript', 'application/javascript', 'application/ecmascript', 'text/ecmascript', 'application/x-javascript']);

// Elements a gift may never contain (any namespace).
const BANNED_ELEMENTS = new Set(['iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'base', 'form', 'portal', 'fencedframe', 'link',
  // SMIL: a known sanitizer-bypass class. Gifts animate with CSS.
  'animate', 'set', 'animatetransform', 'animatemotion', 'animatecolor', 'discard']);
// Attributes that carry a URL. Only same-page fragments (#...) or inline data: media are allowed.
const URL_ATTRS = new Set(['src', 'href', 'xlink:href', 'poster', 'srcset', 'data', 'ping', 'formaction', 'action', 'background', 'cite',
  'longdesc', 'manifest', 'usemap', 'codebase', 'archive', 'lowsrc', 'dynsrc', 'profile', 'imagesrcset', 'icon', 'itemtype']);
const FRAGMENT_ONLY = new Set(['a', 'area', 'use']);
const SAFE_DATA = /^data:(image\/(png|jpe?g|gif|webp|avif|bmp|svg\+xml)|audio\/[a-z0-9.+-]+|video\/[a-z0-9.+-]+|font\/[a-z0-9.+-]+)[;,]/i;
const EXTERNAL_IN_TEXT = /(\b(?:https?|wss?|ftp|file|blob|javascript|vbscript):|(?:^|[\s'"`(=,])\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*(?:[:/?#]|$)|^\/\/)/i;

// Free (global) identifiers a gift script may not reference at all.
const BANNED_GLOBALS = new Set(['fetch', 'XMLHttpRequest', 'WebSocket', 'WebTransport', 'EventSource', 'eval', 'Function', 'importScripts',
  'location', 'open', 'top', 'parent', 'opener', 'frames', 'frameElement', 'globalThis', 'window', 'self', 'history', 'name', 'external',
  'RTCPeerConnection', 'webkitRTCPeerConnection', 'mozRTCPeerConnection', 'RTCDataChannel', 'RTCSessionDescription', 'RTCIceCandidate',
  'Worker', 'SharedWorker', 'ServiceWorker', 'localStorage', 'sessionStorage', 'indexedDB', 'caches', 'cookieStore',
  'alert', 'confirm', 'prompt', 'print', 'Reflect', 'postMessage', 'BroadcastChannel', 'Notification', 'PaymentRequest',
  'showOpenFilePicker', 'showSaveFilePicker', 'showDirectoryPicker', 'navigation', 'launchQueue', 'webkitURL',
  'customElements', 'HTMLElement', 'ShadowRoot', 'CSSStyleSheet', 'DOMParser',
  'SpeechRecognition', 'webkitSpeechRecognition', 'MediaRecorder']);
// Member names banned on any object, in dot or computed-literal form. location/cookie/domain sit here, not only in
// DOCUMENT_MEMBERS: an alias (const d = document; d.location = ...) or a boxed document (box.d.location) is still
// navigation, and the object a member hangs off cannot be proven not to be the document. A gift that wants a place
// names the property something else; the regeneration prompt says so.
const BANNED_MEMBERS = new Set(['constructor', '__proto__', 'prototype', 'defaultView', 'ownerDocument', 'parentWindow', 'contentWindow',
  'location', 'cookie', 'domain',
  'contentDocument', 'source', 'view', 'sendBeacon', 'srcdoc', 'getPrototypeOf', 'setPrototypeOf', '__defineGetter__', '__defineSetter__',
  '__lookupGetter__', '__lookupSetter__', 'serviceWorker', 'opener', 'frameElement', 'insertAdjacentHTML', 'getRootNode',
  'createContextualFragment', 'execCommand', 'pushState', 'replaceState', 'requestStorageAccess', 'formAction', 'eval',
  // The same capabilities under a member name, on any object: boxing or aliasing the holder (box.d.write,
  // x.fetch, o.localStorage) must not launder a banned global into a plain property read. A gift that wants
  // one of these words for its own state names the property something else; the prompt says so.
  'write', 'writeln', 'fetch', 'XMLHttpRequest', 'WebSocket', 'WebTransport', 'EventSource', 'Function', 'importScripts',
  'Worker', 'SharedWorker', 'ServiceWorker', 'RTCPeerConnection', 'webkitRTCPeerConnection', 'mozRTCPeerConnection',
  'localStorage', 'sessionStorage', 'indexedDB', 'caches', 'cookieStore', 'postMessage', 'BroadcastChannel',
  'Notification', 'PaymentRequest', 'showOpenFilePicker', 'showSaveFilePicker', 'showDirectoryPicker',
  'attachShadow', 'shadowRoot', 'adoptedStyleSheets', 'paintWorklet', 'createObjectURL', 'submit', 'requestSubmit',
  'globalThis', 'window', 'self', 'SpeechRecognition', 'webkitSpeechRecognition', 'MediaRecorder']);
// Member names banned when the object is the document (or something that can be the document).
const DOCUMENT_MEMBERS = new Set(['location', 'write', 'writeln', 'open', 'cookie', 'domain', 'URL', 'documentURI', 'baseURI', 'links', 'forms', 'anchors',
  'embeds', 'plugins', 'applets', 'scripts', 'images', 'all']);
// Navigator members that reach outside the page (clipboard, location, devices, sharing, storage).
const NAVIGATOR_MEMBERS = new Set(['clipboard', 'geolocation', 'mediaDevices', 'credentials', 'storage', 'share', 'bluetooth',
  'usb', 'serial', 'hid', 'wakeLock', 'locks', 'permissions', 'userAgentData', 'contacts', 'presentation', 'xr', 'gpu', 'keyboard', 'ink']);
// Member assignments that load or navigate. The value must be fixed safe data (or a canvas snapshot);
// an unknown value could be a URL built at runtime, which is exactly the smuggling route.
const URL_ASSIGN_MEMBERS = new Set(['src', 'srcset', 'imagesrcset', 'poster', 'action', 'formaction', 'ping', 'dynsrc', 'lowsrc', 'longdesc', 'usemap', 'codebase', 'archive']);
// Strings that only make sense as a way around the name rules (e.g. const k = 'location'; document.body[k]).
const BANNED_NAME_STRINGS = new Set(['constructor', '__proto__', 'prototype', 'defaultView', 'ownerDocument', 'location', 'fetch', 'eval',
  'globalThis', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'sendBeacon', 'RTCPeerConnection', 'contentWindow', 'getPrototypeOf',
  'setPrototypeOf', 'getRootNode', 'srcdoc', 'cookie', 'domain', 'innerHTML', 'outerHTML', 'href', 'write', 'writeln',
  'postMessage', 'localStorage', 'sessionStorage', 'indexedDB', 'Worker', 'importScripts', 'Function',
  'SpeechRecognition', 'webkitSpeechRecognition', 'MediaRecorder']);
// Element names a script may not create at runtime.
const BANNED_CREATE = new Set([...BANNED_ELEMENTS, 'script', 'a', 'area', 'meta', 'style', 'svg', 'use', 'image', 'math']);

const violation = (rule, detail) => ({ rule, detail: String(detail).slice(0, 200) });

// ---------------------------------------------------------------- HTML

function attrName(attr) { return (attr.prefix ? `${attr.prefix}:${attr.name}` : attr.name).toLowerCase(); }
function cleanUrl(value) {
  // Browsers ignore tabs, newlines and leading control characters inside URLs; so do we, before checking the scheme.
  return String(value).replace(/[\u0000- \u007f-\u009f]+/g, '').toLowerCase();
}

// CSS escapes decode before any check runs: @\69mport is @import and https\3a// is https:// to a browser,
// so the checks below see what the browser sees. A content escape like \201C decodes to the quote it is.
function decodeCssEscapes(css) {
  return String(css)
    .replace(/\\([0-9a-f]{1,6})(?:\r\n|[ \t\n\f])?/gi, (_, hex) => {
      const code = parseInt(hex, 16);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '\uFFFD';
    })
    .replace(/\\(\r\n|[\n\f\r])/g, '')
    .replace(/\\(.)/gs, '$1');
}

function checkCss(css, where, out) {
  const raw = String(css).replace(/\/\*[\s\S]*?\*\//g, ' ');
  const text = decodeCssEscapes(raw);
  if (/@import/i.test(text)) out.push(violation('css_import', `${where}: @import`));
  if (/expression\s*\(|-moz-binding|behavior\s*:/i.test(text)) out.push(violation('css_script', `${where}: scripted CSS`));
  const urlCall = /\b(?:url|image|image-set|src)\s*\(\s*(['"]?)([^'")]*)\1\s*\)/gi;
  let m;
  while ((m = urlCall.exec(text))) {
    const target = cleanUrl(m[2].replace(/\\/g, ''));
    if (!target.startsWith('data:') && !target.startsWith('#')) out.push(violation('css_url', `${where}: url(${m[2].slice(0, 60)})`));
  }
  // The escape itself is still named when it was hiding a url or an import, beside the decoded checks above.
  if (/\\(?:75|55|69|49)\b|\\[0-9a-f]{1,6}\s?(?:rl|mport)\b|\b(?:u|ur)\\|@\\|\\@/i.test(raw)) out.push(violation('css_escape', `${where}: escaped CSS`));
  const bare = text.replace(/\b(?:url|image|image-set|src)\s*\(\s*(['"]?)data:[^)]*\)/gi, '');
  if (EXTERNAL_IN_TEXT.test(bare)) out.push(violation('external_url', `${where}: URL in CSS`));
}

// Bundle mode (CONTRACT v3 section 5, 11.1): a reference to another file of the same bundle is allowed where a static
// page would load it (script src, stylesheet link, media src). Anything else keeps the single-file rules.
const BUNDLE_REFS = { script: /\.m?js$/, link: /\.css$/, img: /\.(png|jpe?g|webp|gif|svg|ico)$/, source: /\.(png|jpe?g|webp|gif|svg)$/ };
export function resolveBundlePath(base, ref) {
  const raw = String(ref ?? '').trim();
  if (!raw || /^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith('/') || raw.startsWith('\\') || /[\\\u0000-\u001f]/.test(raw)) return null;
  const clean = raw.split(/[?#]/)[0];
  if (!clean) return null;
  const parts = [];
  for (const seg of `${base}${clean}`.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') { if (!parts.length) return null; parts.pop(); continue; }
    parts.push(seg);
  }
  return parts.join('/');
}
function bundleRef(bundle, tag, name, value) {
  if (!bundle || !BUNDLE_REFS[tag]) return false;
  if (!(name === 'src' || (tag === 'link' && name === 'href'))) return false;
  const target = resolveBundlePath(bundle.base, value);
  return Boolean(target && bundle.paths.has(target) && BUNDLE_REFS[tag].test(target));
}

function srcsetUrls(value) {
  // The candidate URLs of a srcset attribute. A plain split on commas is wrong here: a data: URL
  // contains a comma between its header and its payload, so splitting hands the payload to the
  // checker as if it were its own URL. Instead, a candidate URL runs to the next whitespace (any
  // commas inside that run belong to the URL, except trailing ones, which are the separator),
  // and its descriptor, if any, runs from that whitespace to the next comma.
  const urls = [];
  let rest = String(value);
  while (rest.trim()) {
    rest = rest.replace(/^[\s,]+/, '');
    if (!rest) break;
    const match = /^\S+/.exec(rest);
    let url = match[0];
    rest = rest.slice(url.length);
    if (url.endsWith(',')) {
      url = url.replace(/,+$/, '');
    } else {
      const comma = rest.indexOf(',');
      rest = comma === -1 ? '' : rest.slice(comma);
    }
    if (url) urls.push(url);
  }
  return urls;
}

function checkAttributes(el, tag, out, bundle = null) {
  for (const attr of el.attrs || []) {
    const name = attrName(attr);
    const value = attr.value ?? '';
    const cleaned = cleanUrl(value);
    if (bundleRef(bundle, tag, name, value)) continue;
    if (name.startsWith('on')) out.push(violation('event_handler_attribute', `<${tag} ${name}>`));
    if (/^(?:javascript|vbscript|livescript):/.test(cleaned) || /(^|[^a-z])javascript:/.test(cleaned)) out.push(violation('javascript_uri', `<${tag} ${name}>`));
    if (name === 'style') checkCss(value, `<${tag} style>`, out);
    if (name === 'srcdoc') out.push(violation('banned_attribute', `<${tag} srcdoc>`));
    // An SVG data URI is a document, not just a picture: script or a handler inside it must not ride
    // in under the image allowance, encoded or not.
    if (/^data:image\/svg\+xml/i.test(value.trim())) {
      let decoded = value;
      try { decoded = decodeURIComponent(value); } catch { /* keep raw; the checks below still run */ }
      if (/<\s*script|\son[a-z]+\s*=|javascript\s*:|<\s*(?:iframe|object|embed|a)\b[^>]*\bhref\s*=\s*['"]?(?!#)/i.test(decoded)) {
        out.push(violation('svg_data_script', `<${tag} ${name}> holds scripted SVG`));
      }
    }
    if (URL_ATTRS.has(name) || name.endsWith(':href')) {
      if (cleaned === '') continue;
      if (name === 'formaction' || name === 'action' || name === 'ping' || name === 'manifest' || name === 'codebase' || name === 'archive') {
        out.push(violation('banned_attribute', `<${tag} ${name}>`));
      } else if (FRAGMENT_ONLY.has(tag) && (name === 'href' || name.endsWith(':href'))) {
        if (!cleaned.startsWith('#')) out.push(violation('link_href', `<${tag} href="${value.slice(0, 60)}">`));
      } else if (name === 'srcset' || name === 'imagesrcset') {
        for (const part of srcsetUrls(value)) {
          const u = cleanUrl(part);
          if (u && !SAFE_DATA.test(u)) out.push(violation('external_url', `<${tag} ${name}>`));
        }
      } else if (!cleaned.startsWith('#') && !SAFE_DATA.test(value.trim())) {
        out.push(violation('external_url', `<${tag} ${name}="${value.slice(0, 60)}">`));
      }
    } else if (EXTERNAL_IN_TEXT.test(value)) {
      out.push(violation('external_url', `<${tag} ${name}> holds a URL`));
    }
  }
}

function walkHtml(root, ctx) {
  const stack = [{ node: root, inSvg: false, inTemplate: false }];
  while (stack.length) {
    const { node, inSvg, inTemplate } = stack.pop();
    const tag = (node.tagName || '').toLowerCase();
    const svgNs = node.namespaceURI === 'http://www.w3.org/2000/svg';
    if (node.tagName) {
      ctx.elements += 1;
      const stylesheet = tag === 'link' && ctx.bundle && (node.attrs.find((a) => a.name === 'rel')?.value || '').trim().toLowerCase() === 'stylesheet'
        && bundleRef(ctx.bundle, 'link', 'href', node.attrs.find((a) => a.name === 'href')?.value);
      if (BANNED_ELEMENTS.has(tag) && !stylesheet) ctx.out.push(violation('banned_element', `<${tag}>`));
      if (tag === 'input') {
        const type = (node.attrs.find((a) => a.name === 'type')?.value || '').trim().toLowerCase();
        if (type === 'password') ctx.out.push(violation('password_input', '<input type=password>'));
        if (type === 'file') ctx.out.push(violation('file_input', '<input type=file>'));
      }
      if (tag === 'meta') {
        const equiv = (node.attrs.find((a) => a.name === 'http-equiv')?.value || '').trim().toLowerCase();
        // A gift-written content-security-policy can only restrict further: reporting, sandbox and
        // frame-ancestors directives are ignored in meta-delivered policies, and the server header
        // policy still applies on top. Refresh and the rest stay refused.
        if (equiv && !['content-type', 'content-security-policy'].includes(equiv)) ctx.out.push(violation('meta_http_equiv', `<meta http-equiv=${equiv}>`));
        const charset = node.attrs.find((a) => a.name === 'charset')?.value;
        if (charset !== undefined && charset.trim().toLowerCase() !== 'utf-8') ctx.out.push(violation('meta_charset', `<meta charset=${charset.slice(0, 30)}>`));
        const metaName = (node.attrs.find((a) => a.name === 'name')?.value || '').trim().toLowerCase();
        if (metaName === 'referrer') ctx.out.push(violation('meta_referrer', '<meta name=referrer>'));
      }
      checkAttributes(node, tag, ctx.out, ctx.bundle);
      if (!inTemplate) {
        const check = node.attrs.find((a) => a.name === 'data-check');
        if (check) ctx.checks.set(check.value, (ctx.checks.get(check.value) || 0) + 1);
      }
      if (tag === 'style') checkCss(textOf(node), '<style>', ctx.out);
      if (tag === 'noscript') checkMarkupString(textOf(node), ctx.out);
      if (tag === 'script') ctx.scripts.push({ node, inSvg: inSvg || svgNs });
    }
    const children = node.childNodes || [];
    for (let i = children.length - 1; i >= 0; i--) stack.push({ node: children[i], inSvg: inSvg || svgNs, inTemplate });
    if (node.content && node.content.childNodes) {
      for (const child of node.content.childNodes) stack.push({ node: child, inSvg, inTemplate: true });
    }
  }
}

const textOf = (node) => (node.childNodes || []).filter((c) => c.nodeName === '#text').map((c) => c.value).join('');

// Strings inside scripts that look like markup get the same element and attribute rules (innerHTML injection).
function checkMarkupString(text, out) {
  if (!/<\s*[a-z!/]/i.test(text)) return;
  const frag = parseFragment(text);
  const inner = { out: [], checks: new Map(), scripts: [], elements: 0 };
  walkHtml(frag, inner);
  for (const v of inner.out) out.push(violation(v.rule, `in a script string: ${v.detail}`));
  if (inner.scripts.length) out.push(violation('script_in_string', 'a script string builds a <script>'));
}

// ---------------------------------------------------------------- JavaScript

function childNodesOf(node) {
  const kids = [];
  for (const key of Object.keys(node)) {
    if (key === 'type' || key === 'start' || key === 'end' || key === 'loc' || key === 'range') continue;
    const value = node[key];
    if (Array.isArray(value)) { for (const v of value) if (v && typeof v.type === 'string') kids.push(v); }
    else if (value && typeof value.type === 'string') kids.push(value);
  }
  return kids;
}

class Scope {
  constructor(parent, isFunction) { this.parent = parent; this.isFunction = isFunction; this.names = new Set(); }
  functionScope() { let s = this; while (!s.isFunction) s = s.parent; return s; }
  has(name) { for (let s = this; s; s = s.parent) if (s.names.has(name)) return true; return false; }
}

function patternNames(pattern, into) {
  if (!pattern) return;
  switch (pattern.type) {
    case 'Identifier': into.push(pattern.name); break;
    case 'ObjectPattern': for (const p of pattern.properties) patternNames(p.type === 'RestElement' ? p.argument : p.value, into); break;
    case 'ArrayPattern': for (const e of pattern.elements) patternNames(e, into); break;
    case 'RestElement': patternNames(pattern.argument, into); break;
    case 'AssignmentPattern': patternNames(pattern.left, into); break;
    default: break;
  }
}

// Pass 1: build scopes and record every declaration, so pass 2 can resolve references with hoisting.
function buildScopes(program) {
  const scopeOf = new Map();
  const root = new Scope(null, true);
  scopeOf.set(program, root);
  const visit = (node, scope) => {
    let inner = scope;
    switch (node.type) {
      case 'FunctionDeclaration':
        if (node.id) scope.names.add(node.id.name);
      // falls through
      case 'FunctionExpression':
      case 'ArrowFunctionExpression': {
        inner = new Scope(scope, true);
        if (node.type === 'FunctionExpression' && node.id) inner.names.add(node.id.name);
        const names = []; for (const p of node.params) patternNames(p, names);
        names.forEach((n) => inner.names.add(n));
        scopeOf.set(node, inner);
        break;
      }
      case 'ClassDeclaration': if (node.id) scope.names.add(node.id.name); inner = new Scope(scope, false); scopeOf.set(node, inner); break;
      case 'ClassExpression': inner = new Scope(scope, false); if (node.id) inner.names.add(node.id.name); scopeOf.set(node, inner); break;
      case 'BlockStatement': case 'ForStatement': case 'ForInStatement': case 'ForOfStatement': case 'SwitchStatement': case 'StaticBlock':
        inner = new Scope(scope, false); scopeOf.set(node, inner); break;
      case 'CatchClause': {
        inner = new Scope(scope, false); scopeOf.set(node, inner);
        const names = []; patternNames(node.param, names); names.forEach((n) => inner.names.add(n));
        break;
      }
      case 'ImportSpecifier': case 'ImportDefaultSpecifier': case 'ImportNamespaceSpecifier':
        scope.names.add(node.local.name); return;
      case 'VariableDeclaration': {
        const target = node.kind === 'var' ? scope.functionScope() : scope;
        for (const d of node.declarations) { const names = []; patternNames(d.id, names); names.forEach((n) => target.names.add(n)); }
        break;
      }
      default: break;
    }
    for (const child of childNodesOf(node)) visit(child, inner);
  };
  visit(program, root);
  return scopeOf;
}

const literalKey = (node) => {
  if (!node) return null;
  if (node.type === 'Literal' && (typeof node.value === 'string' || typeof node.value === 'number')) return String(node.value);
  if (node.type === 'TemplateLiteral' && node.expressions.length === 0) return node.quasis.map((q) => q.value.cooked).join('');
  return null;
};

// A string whose whole value is known at check time: a literal, an expression-free template, or a
// concatenation of those. Anything else (a variable, a call, atob) is unknown, and unknown markup
// or an unknown link target is refused where a known one would be checked.
function constString(node, env = null, decode = true) {
  if (!node) return null;
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node.type === 'Identifier' && env) return env.get(node.name) ?? null;
  if (node.type === 'TemplateLiteral') {
    let out = '';
    for (let i = 0; i < node.quasis.length; i++) {
      out += node.quasis[i].value.cooked ?? '';
      if (i < node.expressions.length) {
        const part = constString(node.expressions[i], env, decode);
        if (part === null) return null;
        out += part;
      }
    }
    return out;
  }
  if (node.type === 'BinaryExpression' && node.operator === '+') {
    const left = constString(node.left, env, decode);
    const right = constString(node.right, env, decode);
    return left === null || right === null ? null : left + right;
  }
  // Fixed decodings of fixed text are still fixed text: atob('bG9jYXRpb24=') is 'location'.
  if (node.type === 'CallExpression' && node.arguments.length === 1) {
    const arg = decode ? constString(node.arguments[0], env, decode) : null;
    const callee = node.callee;
    if (arg !== null && callee.type === 'Identifier' && callee.name === 'atob') {
      try { return Buffer.from(arg, 'base64').toString('utf8'); } catch { return null; }
    }
    if (arg !== null && callee.type === 'Identifier' && (callee.name === 'decodeURIComponent' || callee.name === 'decodeURI' || callee.name === 'unescape')) {
      try { return decodeURIComponent(arg); } catch { return null; }
    }
  }
  // Fixed string surgery on fixed text: 'etirw'.split('').reverse().join(''), 'xwrite'.slice(1),
  // 'WRITE'.toLowerCase(), ['wr', 'ite'].join('') are all still the fixed word they build.
  if (node.type === 'CallExpression' && node.callee.type === 'MemberExpression') {
    const method = memberKey(node.callee, env);
    const args = node.arguments.map((a) => (a.type === 'Literal' ? a.value : constString(a, env)));
    const receiver = constString(node.callee.object, env);
    if (receiver !== null && args.every((a) => a !== null && a !== undefined)) {
      try {
        if (['slice', 'substring', 'substr', 'charAt', 'replace', 'replaceAll', 'toLowerCase', 'toUpperCase', 'trim', 'concat', 'repeat', 'padStart', 'padEnd'].includes(method)
          && args.every((a) => typeof a === 'string' || typeof a === 'number')) return String(receiver[method](...args));
      } catch { return null; }
    }
    if (method === 'join') {
      const parts = constStringArray(node.callee.object, env);
      if (parts && (args.length === 0 || typeof args[0] === 'string')) return parts.join(args[0] ?? ',');
    }
  }
  if (node.type === 'CallExpression' && node.callee.type === 'MemberExpression' && !node.callee.computed
    && node.callee.object.type === 'Identifier' && node.callee.object.name === 'String'
    && (node.callee.property.name === 'fromCharCode' || node.callee.property.name === 'fromCodePoint')
    && node.arguments.every((a) => a.type === 'Literal' && typeof a.value === 'number')) {
    try { return String.fromCodePoint(...node.arguments.map((a) => a.value)); } catch { return null; }
  }
  return null;
}
function constStringArray(node, env = null) {
  if (!node) return null;
  if (node.type === 'ArrayExpression') {
    const parts = node.elements.map((e) => constString(e, env));
    return parts.every((x) => x !== null) ? parts : null;
  }
  if (node.type === 'CallExpression' && node.callee.type === 'MemberExpression') {
    const method = memberKey(node.callee, env);
    if (method === 'split') {
      const receiver = constString(node.callee.object, env);
      const sep = node.arguments.length ? constString(node.arguments[0], env) : undefined;
      if (receiver !== null && sep !== null) return receiver.split(sep);
    }
    if (method === 'reverse') {
      const parts = constStringArray(node.callee.object, env);
      if (parts) return [...parts].reverse();
    }
    if (method === 'concat') {
      const parts = constStringArray(node.callee.object, env);
      const more = node.arguments.map((a) => constString(a, env));
      if (parts && more.every((x) => x !== null)) return [...parts, ...more];
    }
  }
  return null;
}
// The known prefix of a string expression ('#' + id, `#${id}`), or null when even the start is unknown.
// A member name known at check time, computed concatenation included: x['constr' + 'uctor'] is
// x.constructor, and a['hr' + 'ef'] is a.href. Unknown computed names stay null and are judged by
// the computed-access rules instead.
const memberKey = (node, env = null) => (node.computed ? constString(node.property, env) ?? literalKey(node.property) : node.property.name);

function stringPrefix(node, env = null) {
  const whole = constString(node, env);
  if (whole !== null) return whole;
  if (node?.type === 'TemplateLiteral') return node.quasis[0]?.value.cooked ?? null;
  if (node?.type === 'BinaryExpression' && node.operator === '+') return stringPrefix(node.left, env);
  return null;
}

function checkScript(source, out, { module = false, imports = null } = {}) {
  let program;
  try {
    program = acorn.parse(source, { ecmaVersion: 'latest', sourceType: module ? 'module' : 'script', allowHashBang: false, allowReturnOutsideFunction: false });
  } catch (error) {
    out.push(violation('script_syntax', error.message));
    return;
  }
  const scopeOf = buildScopes(program);
  // Names bound to the document itself (const d = document; const e = d), collected to a fixpoint so
  // DOCUMENT_MEMBERS checks follow the alias. Name-based, not scope-based: a same-named local elsewhere
  // may draw a false positive, which the regeneration prompt can rename away. Boxing the document in an
  // object or array is not tracked; location/cookie/domain are banned members on any object for that case.
  const documentNames = new Set(['document']);
  const bindings = [];
  const collectBindings = (node) => {
    if (node.type === 'VariableDeclarator' && node.id.type === 'Identifier' && node.init) bindings.push([node.id.name, node.init, '=']);
    if (node.type === 'AssignmentExpression' && node.left.type === 'Identifier') bindings.push([node.left.name, node.right, node.operator]);
    for (const child of childNodesOf(node)) collectBindings(child);
  };
  collectBindings(program);
  // Fixed string values, followed through variables: const k = 'loc' + 'ation'; box.d[k] is box.d.location,
  // and let k = 'loc'; k += 'ation' is the same. A name bound to two different fixed values, or to anything
  // unknown, is poisoned and stays unknown. Name-based like documentNames: a false positive renames away.
  const stringEnv = new Map();
  const poisoned = new Set();
  for (const [name, , op] of bindings) if (op !== '=' && op !== '+=') poisoned.add(name);
  for (let grew = true; grew;) {
    grew = false;
    for (const [name, init, op] of bindings) {
      if (poisoned.has(name)) continue;
      const value = op === '+='
        ? (stringEnv.has(name) && constString(init, stringEnv) !== null ? stringEnv.get(name) + constString(init, stringEnv) : null)
        : constString(init, stringEnv);
      if (value === null) continue;
      if (stringEnv.has(name) && stringEnv.get(name) !== value && op === '=') { poisoned.add(name); stringEnv.delete(name); grew = true; }
      else if (!stringEnv.has(name) || stringEnv.get(name) !== value) { stringEnv.set(name, value); grew = true; }
    }
  }
  // A name ever bound to something unknown is unknown, however fixed its other bindings look:
  // const u = 'data:...'; u = somethingElse; img.src = u must not ride the fixed value.
  for (let grew = true; grew;) {
    grew = false;
    for (const [name, init, op] of bindings) {
      if (!stringEnv.has(name)) continue;
      const known = op === '+=' ? constString(init, stringEnv) !== null : constString(init, stringEnv) !== null;
      if (!known) { stringEnv.delete(name); grew = true; }
    }
  }
  for (const name of poisoned) stringEnv.delete(name);
  const cs = (node) => constString(node, stringEnv);
  // const t = setTimeout; t('go()') is a string timer under a fresh name.
  const timerNames = new Set(['setTimeout', 'setInterval']);
  for (const [name, init] of bindings) {
    if (init.type === 'Identifier' && timerNames.has(init.name)) timerNames.add(name);
    if (init.type === 'MemberExpression' && timerNames.has(memberKey(init, stringEnv))) timerNames.add(name);
  }
  const mk = (node) => memberKey(node, stringEnv);
  // An expression that can evaluate to the document itself. The name document counts even when shadowed:
  // function f(document) { document.write() } called with the real document is the same write.
  const isDocumentish = (node) => {
    if (!node) return false;
    if (node.type === 'ChainExpression') return isDocumentish(node.expression);
    if (node.type === 'Identifier') return documentNames.has(node.name);
    if (node.type === 'MemberExpression') {
      const key = mk(node);
      return key === 'document' || key === 'parentNode' || key === 'getRootNode';
    }
    if (node.type === 'CallExpression') return isDocumentish(node.callee);
    return false;
  };
  for (let grew = true; grew;) {
    grew = false;
    for (const [name, init] of bindings) {
      if (!documentNames.has(name) && isDocumentish(init)) { documentNames.add(name); grew = true; }
    }
  }
  // Same aliasing for navigator: const n = navigator; n.clipboard is still the clipboard.
  const navigatorNames = new Set(['navigator']);
  const isNavigatorish = (node) => {
    if (!node) return false;
    if (node.type === 'ChainExpression') return isNavigatorish(node.expression);
    if (node.type === 'Identifier') return navigatorNames.has(node.name);
    if (node.type === 'MemberExpression') return mk(node) === 'navigator';
    return false;
  };
  for (let grew = true; grew;) {
    grew = false;
    for (const [name, init] of bindings) {
      if (!navigatorNames.has(name) && isNavigatorish(init)) { navigatorNames.add(name); grew = true; }
    }
  }
  // Destructuring the document (const { location } = document) hands out the same objects the member
  // rules refuse, under a fresh local name the global rules cannot see.
  // Destructuring hands out the same objects the member rules refuse, under a fresh local name the
  // global rules cannot see: const { location } = document, function f({ write }) { ... } called with
  // the document, const { fetch: f } = anything. The source cannot be proven safe, so the key is
  // refused wherever a pattern binds it. Nested patterns are visited as their own nodes below.
  const checkDestructure = (pattern) => {
    if (!pattern || pattern.type !== 'ObjectPattern') return;
    for (const prop of pattern.properties) {
      if (prop.type !== 'Property') continue;
      const key = prop.computed ? cs(prop.key) ?? literalKey(prop.key) : prop.key.name ?? literalKey(prop.key);
      if (key && (DOCUMENT_MEMBERS.has(key) || BANNED_MEMBERS.has(key) || BANNED_GLOBALS.has(key)
        || NAVIGATOR_MEMBERS.has(key))) {
        out.push(violation('banned_destructure', `{ ${key} } destructured`));
      }
    }
  };
  const scanPatterns = (node) => {
    if (node.type === 'ObjectPattern') checkDestructure(node);
    for (const child of childNodesOf(node)) scanPatterns(child);
  };
  scanPatterns(program);

  const visit = (node, scope, ctx) => {
    const own = scopeOf.get(node) || scope;
    let next = ctx.computedObject ? { ...ctx, computedObject: false } : ctx;
    switch (node.type) {
      case 'Identifier': {
        if (BANNED_GLOBALS.has(node.name) && !scope.has(node.name)) out.push(violation('banned_global', node.name));
        return;
      }
      case 'ThisExpression':
        // 00 and 6.18: `this` only inside methods and class bodies (not at top level, not in plain functions).
        if (!ctx.inMethod) out.push(violation('this_outside_method', ctx.inFunction ? 'this inside a plain function' : 'this at top level'));
        if (ctx.computedObject) out.push(violation('computed_global_access', 'this[...]'));
        return;
      case 'MemberExpression': {
        const key = mk(node);
        if (key !== null) {
          if (BANNED_MEMBERS.has(key)) out.push(violation('banned_member', `.${key}`));
          if (DOCUMENT_MEMBERS.has(key) && isDocumentish(node.object, scope)) out.push(violation('document_navigation', `document.${key}`));
          if (NAVIGATOR_MEMBERS.has(key) && isNavigatorish(node.object)) out.push(violation('banned_member', `navigator.${key}`));
          if (key === 'getOwnPropertyDescriptor' || key === 'getOwnPropertyDescriptors' || key === 'defineProperty' || key === 'defineProperties') {
            if (node.object.type === 'Identifier' && (node.object.name === 'Object' || node.object.name === 'Reflect') && !scope.has(node.object.name)) {
              out.push(violation('banned_member', `Object.${key}`));
            }
          }
        }
        if (node.computed) {
          const obj = node.object.type === 'ChainExpression' ? node.object.expression : node.object;
          if (obj.type === 'Identifier' && !scope.has(obj.name)) out.push(violation('computed_global_access', `${obj.name}[...]`));
          if (obj.type === 'ThisExpression') out.push(violation('computed_global_access', 'this[...]'));
          if (key === null && isDocumentish(obj, scope)) out.push(violation('computed_global_access', 'document[...]'));
          visit(node.object, scope, { ...next, computedObject: true });
          visit(node.property, scope, next);
        } else {
          visit(node.object, scope, next);
        }
        return;
      }
      case 'ImportExpression': out.push(violation('dynamic_import', 'import()')); break;
      case 'ImportDeclaration': case 'ExportNamedDeclaration': case 'ExportAllDeclaration':
        // A module may import only other files of its own bundle (checked by the bundle checker).
        if (node.source) { if (imports) imports.push(String(node.source.value)); else out.push(violation('module_import', `import from "${String(node.source.value).slice(0, 60)}"`)); }
        break;
      case 'MetaProperty': out.push(violation('dynamic_import', 'import.meta')); break;
      case 'WithStatement': out.push(violation('with_statement', 'with')); break;
      case 'Literal':
        if (typeof node.value === 'string') {
          if (EXTERNAL_IN_TEXT.test(node.value)) out.push(violation('external_url', `string "${node.value.slice(0, 60)}"`));
          if (BANNED_NAME_STRINGS.has(node.value.trim())) out.push(violation('banned_name_string', `"${node.value.trim()}"`));
          checkMarkupString(node.value, out);
        }
        return;
      case 'TemplateLiteral': {
        const joined = node.quasis.map((q) => q.value.cooked ?? q.value.raw).join('\u0000');
        if (EXTERNAL_IN_TEXT.test(joined.replace(/\u0000/g, ''))) out.push(violation('external_url', 'template string with a URL'));
        if (node.expressions.length === 0 && BANNED_NAME_STRINGS.has(joined.trim())) out.push(violation('banned_name_string', `\`${joined.trim()}\``));
        checkMarkupString(joined.replace(/\u0000/g, 'x'), out);
        break;
      }
      case 'AssignmentExpression': {
        const left = node.left.type === 'ChainExpression' ? node.left.expression : node.left;
        if (left.type === 'MemberExpression') {
          const key = mk(left);
          if (key === 'innerHTML' || key === 'outerHTML') {
            // Markup assigned as HTML gets the HTML rules on its whole known value, concatenation
            // included. A value the checker cannot know (a variable, atob, a call) is refused:
            // textContent and createElement are the way to put unknown text on the page.
            const value = constString(node.right, null, false);
            if (value === null) out.push(violation('dynamic_html', `${key} assigned a value that is not fixed markup`));
            else {
              if (EXTERNAL_IN_TEXT.test(value)) out.push(violation('external_url', `${key} markup holds a URL`));
              checkMarkupString(value, out);
            }
          }
          if (key === 'href') {
            // Links are same-page fragments, in script exactly as in markup. A known fragment
            // prefix ('#' + id) is fine; anything else could navigate the gift frame away.
            const prefix = stringPrefix(node.right, stringEnv);
            if (prefix === null || !prefix.startsWith('#')) out.push(violation('link_href', 'href assigned a non-fragment value'));
          }
          if (key === 'style' || key === 'cssText' || key === 'background' || key === 'backgroundImage' || key === 'listStyleImage' || key === 'cursor' || key === 'content') {
            const whole = cs(node.right);
            if (whole !== null) checkCss(whole, `style.${key}`, out);
            else {
              const prefix = stringPrefix(node.right, stringEnv) || '';
              if (/url\(\s*['"]?(?!data:|#)/i.test(prefix) || /@import/i.test(prefix)) out.push(violation('css_url', `style.${key} built around a url()`));
            }
          }
          if (key !== null && URL_ASSIGN_MEMBERS.has(key)) {
            // Loading members get fixed safe data only: a data: media URI written out (or built
            // from a fixed prefix), a fragment, empty, or a canvas snapshot. A variable holding
            // a fixed data URI resolves through stringEnv; anything unknown could be a URL
            // assembled at runtime (fromCharCode, input value, decoded text).
            const prefix = stringPrefix(node.right, stringEnv);
            const snapshot = node.right.type === 'CallExpression' && node.right.callee.type === 'MemberExpression'
              && mk(node.right.callee) === 'toDataURL';
            const safe = snapshot || (prefix !== null && (prefix === '' || prefix.startsWith('#')
              || /^data:(image\/|audio\/|video\/|font\/)/i.test(prefix)));
            if (!safe) out.push(violation('dynamic_url', `${key} assigned a value that is not fixed data`));
          }
        }
        break;
      }
      case 'CallExpression':
      case 'NewExpression': {
        const callee = node.callee.type === 'ChainExpression' ? node.callee.expression : node.callee;
        const calleeName = callee.type === 'Identifier' ? callee.name : callee.type === 'MemberExpression' ? mk(callee) : null;
        const arg0 = node.arguments[0];
        if (timerNames.has(calleeName) && arg0) {
          const okKinds = ['FunctionExpression', 'ArrowFunctionExpression', 'Identifier', 'MemberExpression'];
          // A variable holding fixed text is still a string timer: const s = 'go()'; setTimeout(s).
          if (!okKinds.includes(arg0.type) || cs(arg0) !== null) out.push(violation('string_timer', `${calleeName} with a non-function`));
        }
        if (calleeName === 'setProperty' && node.arguments[1]) {
          const whole = cs(node.arguments[1]);
          if (whole !== null) checkCss(whole, 'style.setProperty', out);
          else if (/url\(\s*['"]?(?!data:|#)/i.test(stringPrefix(node.arguments[1], stringEnv) || '')) out.push(violation('css_url', 'style.setProperty built around a url()'));
          else if (['background-image', 'list-style-image', 'cursor', 'content'].includes((cs(node.arguments[0]) || '').toLowerCase())) out.push(violation('css_url', 'style.setProperty with an unknown image value'));
        }
        if (calleeName === 'createAttribute' || calleeName === 'createAttributeNS' || calleeName === 'setAttributeNode' || calleeName === 'setAttributeNodeNS' || calleeName === 'setNamedItem') {
          out.push(violation('dynamic_attribute', `${calleeName} builds an attribute outside setAttribute rules`));
        }
        if ((calleeName === 'parse' || calleeName === 'assign') && node.arguments.some((a) => (cs(a) || '').includes('__proto__'))) {
          out.push(violation('banned_member', '__proto__ in parsed or assigned data'));
        }
        // Object.assign(document, { location: unknown }) navigates without ever writing
        // .location; Object.create descriptors do the same. A state object merely holding a
        // place called location stays allowed: only these two calls hand the key to a target.
        if ((calleeName === 'assign' || calleeName === 'create')
          && callee.type === 'MemberExpression' && callee.object.type === 'Identifier'
          && callee.object.name === 'Object' && !scope.has('Object')) {
          for (const arg of node.arguments.slice(1)) {
            if (arg.type !== 'ObjectExpression') continue;
            for (const prop of arg.properties) {
              if (prop.type !== 'Property') continue;
              const key = prop.computed ? cs(prop.key) ?? literalKey(prop.key) : prop.key.name ?? literalKey(prop.key);
              if (['location', 'cookie', 'domain', 'srcdoc'].includes(key)) {
                out.push(violation('banned_member', `${key} handed to Object.${calleeName}`));
              }
            }
          }
        }
        if (calleeName === 'createElement' || calleeName === 'createElementNS') {
          const tagArg = calleeName === 'createElementNS' ? node.arguments[1] : arg0;
          const tag = cs(tagArg) ?? literalKey(tagArg);
          if (tag === null) out.push(violation('dynamic_element', `${calleeName} with a computed name`));
          else if (BANNED_CREATE.has(tag.toLowerCase())) out.push(violation('dynamic_element', `${calleeName}('${tag}')`));
        }
        if (calleeName === 'setAttribute' || calleeName === 'setAttributeNS' || calleeName === 'toggleAttribute') {
          const nameArg = calleeName === 'setAttributeNS' ? node.arguments[1] : arg0;
          const attr = cs(nameArg) ?? literalKey(nameArg);
          if (attr === null) out.push(violation('dynamic_attribute', `${calleeName} with a computed name`));
          else {
            const a = attr.toLowerCase();
            if (a.startsWith('on') || URL_ATTRS.has(a) || a.endsWith(':href') || a === 'srcdoc' || a === 'http-equiv' || a === 'style') {
              out.push(violation('dynamic_attribute', `${calleeName}('${attr}')`));
            }
          }
        }
        if (calleeName === 'parseFromString' || calleeName === 'DOMParser') out.push(violation('html_parser', calleeName));
        if (callee.type === 'Identifier' && callee.name === 'DOMParser' && !scope.has('DOMParser')) out.push(violation('html_parser', 'DOMParser'));
        break;
      }
      case 'FunctionDeclaration':
      case 'FunctionExpression':
        // A plain function gets its own `this` (window in sloppy code, undefined in strict); only a method's is allowed.
        next = { ...next, inFunction: true, inMethod: !!ctx.methodValue, methodValue: false };
        break;
      case 'StaticBlock':
        next = { ...next, inFunction: true, inMethod: true };
        break;
      case 'Property':
      case 'MethodDefinition':
      case 'PropertyDefinition': {
        // Non-computed keys aren't references; values are.
        const key = !node.computed ? (node.key.type === 'Identifier' ? node.key.name : literalKey(node.key)) : cs(node.key) ?? literalKey(node.key);
        if (key === '__proto__') out.push(violation('banned_member', '__proto__ key'));
        // An object literal is how Object.assign and defineProperty descriptors smuggle the
        // assignment rules: { innerHTML: unknown } and { href: unknown } are refused here too.
        if (node.type === 'Property' && (key === 'innerHTML' || key === 'outerHTML')) {
          const value = constString(node.value, null, false);
          if (value === null) out.push(violation('dynamic_html', `${key} in an object is not fixed markup`));
          else checkMarkupString(value, out);
        }
        if (node.type === 'Property' && (key === 'href' || key === 'action' || key === 'formaction')) {
          const prefix = stringPrefix(node.value, stringEnv);
          if (prefix === null || !prefix.startsWith('#')) out.push(violation('link_href', `${key} in an object is not a fragment`));
        }
        if (node.type === 'Property' && key !== null && URL_ASSIGN_MEMBERS.has(key)) {
          const prefix = stringPrefix(node.value, stringEnv);
          const snapshot = node.value.type === 'CallExpression' && node.value.callee.type === 'MemberExpression'
            && mk(node.value.callee) === 'toDataURL';
          const safe = snapshot || (prefix !== null && (prefix === '' || prefix.startsWith('#')
            || /^data:(image\/|audio\/|video\/|font\/)/i.test(prefix)));
          if (!safe) out.push(violation('dynamic_url', `${key} in an object is not fixed data`));
        }
        if (node.type === 'Property' && ['style', 'cssText', 'background', 'backgroundImage', 'listStyleImage', 'cursor', 'content'].includes(key)
          && node.value.type !== 'ObjectExpression') {
          const whole = cs(node.value);
          if (whole !== null) checkCss(whole, `style.${key} in an object`, out);
          else {
            const prefix = stringPrefix(node.value, stringEnv) || '';
            if (/url\(\s*['"]?(?!data:|#)/i.test(prefix) || /@import/i.test(prefix)) out.push(violation('css_url', `style.${key} in an object built around a url()`));
          }
        }

        if (node.computed) visit(node.key, own, next);
        if (node.type === 'PropertyDefinition') { if (node.value) visit(node.value, own, { ...next, inFunction: true, inMethod: true }); return; }
        const isMethod = node.type === 'MethodDefinition' || node.method || node.kind === 'get' || node.kind === 'set';
        if (node.value) visit(node.value, own, { ...next, methodValue: isMethod && node.value.type === 'FunctionExpression' });
        return;
      }
      case 'LabeledStatement': visit(node.body, own, next); return;
      case 'BreakStatement': case 'ContinueStatement': return;
      default: break;
    }
    for (const child of childNodesOf(node)) visit(child, own, next);
  };
  visit(program, scopeOf.get(program), { inFunction: false, inMethod: false, methodValue: false, computedObject: false });
}

// ---------------------------------------------------------------- entry point

export function validateGift(html, { behaviorIds = [], bundle = null, maxBytes = MAX_GIFT_BYTES } = {}) {
  const out = [];
  const source = typeof html === 'string' ? html : '';
  if (!source.trim()) return { ok: false, html: source, violations: [violation('empty', 'no HTML')], checks: new Map() };
  if (Buffer.byteLength(source, 'utf8') > maxBytes) {
    return { ok: false, html: source, violations: [violation('too_large', `over ${maxBytes} bytes`)], checks: new Map() };
  }
  const document = parse(source);
  const ctx = { out, checks: new Map(), scripts: [], elements: 0, bundle };
  walkHtml(document, ctx);
  const imports = bundle ? [] : null;

  for (const { node, inSvg } of ctx.scripts) {
    if (inSvg) { out.push(violation('svg_script', '<svg><script>')); continue; }
    const typeAttr = node.attrs.find((a) => a.name === 'type');
    const type = typeAttr ? typeAttr.value.trim().toLowerCase() : '';
    const module = Boolean(bundle) && type === 'module';
    const srcAttr = node.attrs.find((a) => a.name === 'src');
    if (srcAttr) {
      // In a bundle, <script src> may name one of the bundle's own JS files; that file is checked on its own.
      if (!bundleRef(bundle, 'script', 'src', srcAttr.value)) { out.push(violation('external_script', '<script src>')); continue; }
      if (!JS_TYPES.has(type) && !module) { out.push(violation('script_type', `<script type="${type.slice(0, 40)}">`)); continue; }
      if (textOf(node).trim()) out.push(violation('script_src_body', '<script src> with inline text'));
      continue;
    }
    if (!JS_TYPES.has(type) && !module) { out.push(violation('script_type', `<script type="${type.slice(0, 40)}">`)); continue; }
    const text = textOf(node);
    let strictText = text;
    if (!/^\s*(["'])use strict\1/.test(text)) strictText = STRICT + text;
    // Write the strict version back into the tree so the returned HTML carries it.
    const textNode = node.childNodes.find((c) => c.nodeName === '#text');
    if (textNode) { textNode.value = strictText; node.childNodes = [textNode]; }
    else node.childNodes = [{ nodeName: '#text', value: strictText, parentNode: node }];
    checkScript(strictText, out, { module, imports });
  }

  for (const id of behaviorIds) {
    const n = ctx.checks.get(id) || 0;
    if (n !== 1) out.push(violation('data_check', `data-check="${id}" appears ${n} times (needs exactly 1)`));
  }

  const result = serialize(document);
  if (Buffer.byteLength(result, 'utf8') > maxBytes) out.push(violation('too_large', `over ${maxBytes} bytes after strict mode`));
  // De-duplicate identical findings so the regeneration prompt stays short.
  const seen = new Set();
  const violations = out.filter((v) => { const k = `${v.rule}|${v.detail}`; if (seen.has(k)) return false; seen.add(k); return true; });
  return { ok: violations.length === 0, html: result, violations, checks: ctx.checks, imports: imports || [] };
}

// One external script file of a bundle (CONTRACT v3 11.1): the same script rules as an inline gift script. The
// inline-only rules (no <script src>, "use strict" insertion) don't apply; the file is checked exactly as stored.
export function validateScriptFile(source, { module = false } = {}) {
  const out = [];
  const imports = [];
  checkScript(String(source), out, { module, imports });
  const seen = new Set();
  const violations = out.filter((v) => { const k = `${v.rule}|${v.detail}`; if (seen.has(k)) return false; seen.add(k); return true; });
  return { ok: violations.length === 0, violations, imports };
}

// A stylesheet file of a bundle: the same CSS rules as an inline <style>.
export function validateCssFile(source, where = 'stylesheet') {
  const out = [];
  checkCss(String(source), where, out);
  return { ok: out.length === 0, violations: out };
}
