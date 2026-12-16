// The gift site (a separate origin): /raw/<versionId> serves one stored gift, /g/<shareId> serves the fixed wrapper.
// /raw checks the version's state on every request (round 10): a preview needs a short-lived owner capability; the
// published form needs an unexpired, enabled share of that exact version, not taken down, execution not paused.
// Anything else is 410. Gift HTML only ever leaves here as the body of /raw, never inside the wrapper's markup.
import { SAMPLE_GIFT_HTML } from './sample-gift.mjs';
import { contentTypeOf } from './engine/bundle.mjs';
import { featuredGift, playPage } from './featured.mjs';
import { DENIED_PERMISSIONS_POLICY } from './headers.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHARE_ID = /^[A-Za-z0-9_-]{22,64}$/;

export function rawCsp(ctx) {
  const ancestors = [ctx.builderOrigin, ctx.giftOrigin].filter(Boolean).join(' ') || "'self'";
  // navigate-to 'self' (Dec 13 redteam F1 defense in depth): where a browser enforces it, the gift
  // frame may only navigate within the gift origin, never out to an attacker URL carrying typed
  // input. Chrome does not enforce navigate-to yet; there the validator closure plus the wrapper
  // heartbeat/load teardown are the controls. Header only: meta CSP cannot carry navigate-to.
  return `sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'; navigate-to 'self'; webrtc 'block'; frame-ancestors ${ancestors}`;
}
export const WRAPPER_CSP = "default-src 'none'; frame-src 'self' about:; style-src 'self'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

// Bundle files (CONTRACT v3 11.1, 11.2): every v2 raw header, except that script-src and style-src also allow the exact
// gift origin, and Access-Control-Allow-Origin: * so the sandboxed (opaque-origin) page can load its module scripts.
export function bundleCsp(ctx) {
  return rawCsp(ctx).replace("script-src 'unsafe-inline'", `script-src 'unsafe-inline' ${ctx.giftOrigin}`).replace("style-src 'unsafe-inline'", `style-src 'unsafe-inline' ${ctx.giftOrigin}`);
}
export const bundleHeaders = (ctx, path) => ({
  'content-type': contentTypeOf(path),
  'content-security-policy': bundleCsp(ctx),
  'x-content-type-options': 'nosniff',
  'cross-origin-resource-policy': 'cross-origin',
  'access-control-allow-origin': '*',
  'referrer-policy': 'no-referrer',
  'permissions-policy': DENIED_PERMISSIONS_POLICY,
  'x-robots-tag': 'noindex',
  'cache-control': 'private, no-store',
});
const CAP = /^\d{9,12}\.[A-Za-z0-9_-]{32}$/;

const rawHeaders = (ctx) => ({
  'content-type': 'text/html; charset=utf-8',
  'content-security-policy': rawCsp(ctx),
  'x-content-type-options': 'nosniff',
  'cross-origin-resource-policy': 'cross-origin',
  'referrer-policy': 'no-referrer',
  'permissions-policy': DENIED_PERMISSIONS_POLICY,
  'x-robots-tag': 'noindex',
  'cache-control': 'private, no-store',
});
const wrapperHeaders = {
  'content-type': 'text/html; charset=utf-8',
  'content-security-policy': WRAPPER_CSP,
  'x-frame-options': 'DENY',
  'x-robots-tag': 'noindex',
  'cross-origin-opener-policy': 'same-origin',
  'referrer-policy': 'no-referrer',
  'permissions-policy': DENIED_PERMISSIONS_POLICY,
  'x-content-type-options': 'nosniff',
  'cache-control': 'private, no-store',
};

const GONE_RAW = '<!DOCTYPE html><meta charset="utf-8"><title>Gone</title><p>This gift isn\'t available anymore.</p>';
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function sampleHtml() { return SAMPLE_GIFT_HTML; }

function gonePage(message) {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>This gift is gone</title><link rel="stylesheet" href="/g.css"></head>
<body><main class="wrap"><h1>This gift isn't here anymore.</h1><p>${esc(message)}</p></main></body></html>`;
}

// Steven's click-through words (6.22). The wrapper is fixed markup; only ids that we generated go into it.
function wrapperPage({ shareId, versionId, reportUrl, bundle = false }) {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>Somebody made you something</title><link rel="stylesheet" href="/g.css"></head>
<body data-raw="/raw/${esc(versionId)}${bundle ? '/' : ''}" data-share="${esc(shareId)}">
<main class="wrap" id="before">
  <h1>Somebody made you something!</h1>
  <p id="warning">Somebody made you a little gift with AI on my free workshop. I didn't make it or check it. It runs in a sealed box. Like any web page you visit, it could see your rough area from your internet connection. Open it if you know who sent it.</p>
  <div class="actions">
    <button type="button" id="open" class="primary">Open gift</button>
    <button type="button" id="decline">No thanks</button>
    <a id="report" href="${esc(reportUrl)}" rel="noreferrer">Report a problem</a>
  </div>
  <p id="declined" hidden>No problem. You can close this page.</p>
</main>
<div id="stage" hidden>
  <div class="banner" role="note"><span>Made with AI on Steven's free workshop. He didn't make or check it.</span>
    <a href="${esc(reportUrl)}" rel="noreferrer">Report a problem</a> <button type="button" id="close">Close</button></div>
  <div id="frame-slot"></div>
  <p id="frame-note" role="status" hidden></p>
</div>
<script src="/g.js"></script>
</body></html>`;
}

export function createGiftApp(ctx) {
  const { sql, clock } = ctx;

  // One file of a bundle version. Preview: the capability sits in the path. Published: an enabled, unexpired share of
  // this exact version, moderation allowed, execution not paused. A path outside the bundle is 404.
  async function bundleResponse(id, cap, path) {
    const notFound = () => new Response('Not found', { status: 404, headers: { ...bundleHeaders(ctx, 'x.txt'), 'content-type': 'text/plain; charset=utf-8' } });
    const gone = () => new Response(GONE_RAW, { status: 410, headers: rawHeaders(ctx) });
    if (!UUID.test(id)) return cap !== null ? notFound() : gone();
    const rows = await sql('SELECT v.id, v.raw, v.files, v.taken_down, v.moderation, v.preview_epoch FROM versions v JOIN projects p ON p.id = v.project_id WHERE v.id = $1', [id]);
    const version = rows[0];
    if (cap !== null) {
      // A wrong, missing, or revoked (pre-share-disable epoch) cap is 404 (11.3).
      if (!CAP.test(cap) || !version || !ctx.checkCap(id, cap, version.preview_epoch)) return notFound();
      if (!version || version.taken_down || version.moderation === 'prohibited') return gone();
      if (await ctx.switchOn('pause_execution')) return gone(); // a pause revokes preview caps too, not just shares
    } else {
      if (!version || version.taken_down || version.moderation === 'prohibited') return gone();
      if (await ctx.switchOn('pause_execution')) return gone();
      const shares = await sql('SELECT id FROM shares WHERE version_id = $1 AND disabled = false AND expires_at > $2::timestamptz', [id, clock.now().toISOString()]);
      if (!shares.length || version.moderation !== 'allowed') return gone();
    }
    if (!version.files) return path === 'index.html' ? new Response(version.raw, { status: 200, headers: rawHeaders(ctx) }) : notFound();
    if (!version.files.some((f) => f.path === path)) return notFound();
    if (path === 'index.html') return new Response(version.raw, { status: 200, headers: bundleHeaders(ctx, path) });
    const file = await sql('SELECT content FROM version_files WHERE version_id = $1 AND path = $2', [id, path]);
    if (!file.length) return notFound();
    return new Response(Buffer.from(file[0].content), { status: 200, headers: bundleHeaders(ctx, path) });
  }

  async function rawResponse(id, cap) {
    if (!UUID.test(id)) return new Response(GONE_RAW, { status: 410, headers: rawHeaders(ctx) });
    const rows = await sql('SELECT v.id, v.raw, v.files, v.taken_down, v.moderation, v.preview_epoch FROM versions v JOIN projects p ON p.id = v.project_id WHERE v.id = $1', [id]);
    const version = rows[0];
    const gone = () => new Response(GONE_RAW, { status: 410, headers: rawHeaders(ctx) });
    if (!version || version.taken_down || version.moderation === 'prohibited') return gone();
    if (cap !== null) {
      if (!ctx.checkCap(id, cap, version.preview_epoch)) return gone();
      if (await ctx.switchOn('pause_execution')) return gone(); // a pause revokes preview caps too, not just shares
      return new Response(version.raw, { status: 200, headers: rawHeaders(ctx) });
    }
    if (await ctx.switchOn('pause_execution')) return gone();
    const shares = await sql('SELECT id FROM shares WHERE version_id = $1 AND disabled = false AND expires_at > $2::timestamptz', [id, clock.now().toISOString()]);
    if (!shares.length || version.moderation !== 'allowed') return gone();
    return new Response(version.raw, { status: 200, headers: version.files ? bundleHeaders(ctx, 'index.html') : rawHeaders(ctx) });
  }

  async function wrapperResponse(shareId) {
    const gone = (msg) => new Response(gonePage(msg), { status: 410, headers: wrapperHeaders });
    if (!SHARE_ID.test(shareId)) return gone('This link was turned off, or it expired.');
    const rows = await sql(`SELECT s.id, s.version_id, s.disabled, s.expires_at, v.taken_down, v.moderation, v.files IS NOT NULL AS bundle FROM shares s
      JOIN versions v ON v.id = s.version_id JOIN projects p ON p.id = s.project_id WHERE s.id = $1`, [shareId]);
    const share = rows[0];
    if (!share || share.disabled || new Date(share.expires_at) <= clock.now() || share.taken_down || share.moderation !== 'allowed') {
      return gone('This link was turned off, or it expired.');
    }
    if (await ctx.switchOn('pause_execution')) return gone("Gifts are paused right now. Try again later.");
    const reportUrl = `${ctx.builderOrigin}/report.html#${share.id}`;
    return new Response(wrapperPage({ shareId: share.id, versionId: share.version_id, reportUrl, bundle: share.bundle }), { status: 200, headers: wrapperHeaders });
  }

  return async function handle(request) {
    const url = new URL(request.url);
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response("That action isn't allowed here.", { status: 405, headers: wrapperHeaders });
    let m;
    // Bundle routes: /raw/<id>/c/<cap>/[path] (preview) and /raw/<id>/[path] (published).
    if ((m = /^\/raw\/([^/]+)\/c\/([^/]+)\/(.*)$/.exec(url.pathname)) && CAP.test(m[2])) {
      let path;
      try { path = decodeURIComponent(m[3]) || 'index.html'; } catch { path = '\u0000'; }
      return bundleResponse(m[1], m[2], path);
    }
    if ((m = /^\/raw\/([^/]+)\/c\/([^/]*)\/?$/.exec(url.pathname))) return bundleResponse(m[1], m[2] || '', 'index.html');
    if ((m = /^\/raw\/([^/]+)\/c\//.exec(url.pathname))) return bundleResponse(m[1], '', 'index.html'); // a malformed cap: 404
    // Featured gifts (CONTRACT L1 section 2): /raw/play/<slug> and /play/<slug>. Unknown slugs are 404.
    if ((m = /^\/raw\/play\/([^/]+)$/.exec(url.pathname))) {
      const gift = featuredGift(m[1]);
      return gift ? new Response(gift.html, { status: 200, headers: rawHeaders(ctx) }) : new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8', 'permissions-policy': DENIED_PERMISSIONS_POLICY, 'x-content-type-options': 'nosniff' } });
    }
    if ((m = /^\/play\/([^/]+)\/?$/.exec(url.pathname))) {
      const gift = featuredGift(m[1]);
      if (!gift) return new Response(gonePage("There's no gift by that name."), { status: 404, headers: wrapperHeaders });
      return new Response(playPage(gift, ctx.builderOrigin, ctx.giftOrigin), { status: 200, headers: { ...wrapperHeaders, 'cache-control': 'public, max-age=300' } });
    }
    if ((m = /^\/raw\/([^/]+)\/(.*)$/.exec(url.pathname)) && m[1] !== 'sample') {
      let path;
      try { path = decodeURIComponent(m[2]) || 'index.html'; } catch { path = '\u0000'; }
      return bundleResponse(m[1], null, path);
    }
    if ((m = /^\/raw\/([^/]+)$/.exec(url.pathname))) {
      if (m[1] === 'sample') return new Response(sampleHtml(), { status: 200, headers: rawHeaders(ctx) });
      return rawResponse(decodeURIComponent(m[1]), url.searchParams.has('cap') ? url.searchParams.get('cap') : null);
    }
    if ((m = /^\/g\/([^/]+)$/.exec(url.pathname))) return wrapperResponse(decodeURIComponent(m[1]));
    return null; // static files (g.js, g.css) are served by the caller
  };
}
