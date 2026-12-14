// Turns validated gift HTML into the stored raw document (plan 6.5, 6.16). Uses parse5 to insert, never string
// concatenation. Run only on HTML that already passed validateGift: the reporter below uses parent.postMessage, which
// the validator would (rightly) reject in a gift.
import { parse, parseFragment, serialize } from 'parse5';

export const GIFT_META_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'";
export const GENERATOR = 'AI-generated with the If I Could, Would You? builder';

// Forwards error and unhandledrejection to the parent as short text, and sends a heartbeat so the parent can tell a
// frozen gift (only while visible). The parent accepts these only from its own iframe and only as text.
export const REPORTER = `"use strict";
(function () {
  var p = parent;
  function send(kind, message) { try { p.postMessage({ i7: kind, message: String(message || '').slice(0, 300) }, '*'); } catch (e) {} }
  addEventListener('error', function (e) { send('gift-error', e && e.message); });
  addEventListener('unhandledrejection', function (e) { var r = e && e.reason; send('gift-error', r && r.message ? r.message : r); });
  setInterval(function () { send('gift-alive', ''); }, 2000);
})();`;

const HEAD_HTML = `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${GIFT_META_CSP}"><meta name="generator" content="${GENERATOR}"><meta name="robots" content="noindex"><script>${REPORTER}</script>`;

function findHead(node) {
  if (node.tagName === 'head') return node;
  for (const child of node.childNodes || []) { const found = findHead(child); if (found) return found; }
  return null;
}

// A bundle's index.html may load its own files from the gift origin (CONTRACT v3 11.1); everything else is unchanged.
export const bundleMetaCsp = (giftOrigin) => GIFT_META_CSP.replace("script-src 'unsafe-inline'", `script-src 'unsafe-inline' ${giftOrigin}`).replace("style-src 'unsafe-inline'", `style-src 'unsafe-inline' ${giftOrigin}`);

// Dec 13 redteam F2: an exported/downloaded bundle opened from disk (file://) or re-hosted by the
// recipient must carry its own meta CSP, not rely on the gift origin's headers. Its own files are
// same-folder relative references: 'self' covers a re-hosted copy, file: covers disk (a file:
// document's origin is opaque, so 'self' alone does not match its sibling files in Chrome).
// Nothing else opens up: connect-src stays 'none', so the offline guarantee travels with the zip.
export const EXPORT_BUNDLE_META_CSP = "default-src 'none'; script-src 'unsafe-inline' 'self' file:; style-src 'unsafe-inline' 'self' file:; img-src data: 'self' file:; font-src data: 'self' file:; media-src data: 'self' file:; connect-src 'none'; form-action 'none'; base-uri 'none'";

// The document an export/download ships for one gift HTML file. Single-file gifts ship the stored
// raw document (meta CSP + reporter already injected at build time); a pre-injection HTML string
// (legacy rows without raw) gets the same injection here. Bundle HTML files get the export CSP
// above. Run only on validated HTML, like prepareRawDocument.
export function prepareExportDocument(html, { bundle = false } = {}) {
  return prepareRawDocument(html, { csp: bundle ? EXPORT_BUNDLE_META_CSP : GIFT_META_CSP });
}
export const isBundleHtmlPath = (path) => /\.html?$/i.test(String(path));

export function prepareRawDocument(html, { csp = GIFT_META_CSP } = {}) {
  const document = parse(String(html));
  const head = findHead(document); // parse5 always builds a <head>
  const inserted = parseFragment(csp === GIFT_META_CSP ? HEAD_HTML : HEAD_HTML.replace(GIFT_META_CSP, csp.replace(/"/g, ''))).childNodes;
  for (const node of inserted) node.parentNode = head;
  head.childNodes = [...inserted, ...head.childNodes];
  return serialize(document);
}
