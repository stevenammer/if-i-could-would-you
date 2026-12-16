// CONTRACT L1 section 2: the free gift. Featured gifts are a server-side allowlist, served from the gift origin like any
// shared gift (/play/<slug> page, /raw/play/<slug> gift), playable with no session, no age gate and no build.
// Until Steven's real game exists, the list holds the existing sample gift (the For Alex card, lib/sample-gift.mjs).
import { SAMPLE_GIFT_HTML } from './sample-gift.mjs';

export const DEFAULT_FEATURED_SLUG = 'sample';
export const FEATURED_GIFTS = Object.freeze({
  sample: Object.freeze({
    slug: 'sample',
    title: 'For Alex',
    blurb: 'A little card I made with AI. Tap the button.',
    html: SAMPLE_GIFT_HTML,
  }),
});
const SLUG = /^[a-z0-9-]{1,40}$/;
export function featuredGift(slug) {
  if (typeof slug !== 'string' || !SLUG.test(slug) || !Object.hasOwn(FEATURED_GIFTS, slug)) return null;
  return FEATURED_GIFTS[slug];
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// CONTRACT L1 section 2: the featured gift page. Fixed markup like the wrapper; only allowlisted text goes in. It's
// Steven's own gift, so there's no click-through: the sandboxed frame loads at once from this same gift origin.
// /play-guard.js (shipped on both origins) tears the frame down if the gift navigates itself (Dec 13 F1).
export function playPage(gift, builderOrigin, giftOrigin, css = '/g.css') {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(gift.title)}: a free gift to play with</title><link rel="stylesheet" href="${esc(css)}"></head>
<body data-play="${esc(gift.slug)}">
<main class="wrap play">
  <h1>Here's a gift. It's free. Go play with it.</h1>
  <p>${esc(gift.blurb)}</p>
</main>
<div class="play-stage">
  <iframe class="gift" data-gift sandbox="allow-scripts" width="100%" height="440" src="${esc(giftOrigin)}/raw/play/${esc(gift.slug)}" title="${esc(gift.title)}, a gift you can play with" referrerpolicy="no-referrer"></iframe>
  <p data-gift-note role="status" hidden></p>
</div>
<script src="/play-guard.js"></script>
<main class="wrap play">
  <p>I made this with AI, and you can make one for somebody too. No coding, about 20 to 30 minutes.</p>
  <div class="actions">
    <a class="primary" href="${esc(builderOrigin)}/?start=see">Make one yourself</a>
    <a href="${esc(builderOrigin)}/learn/">Read the newsletter</a>
  </div>
</main>
</body></html>`;
}

