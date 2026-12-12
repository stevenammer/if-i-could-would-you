// Netlify build for the builder site: public/ plus the browser half of the privacy screen, into
// dist/, and dist/_headers with the CSP whose frame-src names the gift site (GIFT_ORIGIN, set per deploy context).
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { builderHeaders, DENIED_PERMISSIONS_POLICY } from './lib/headers.mjs';
import { FEATURED_GIFTS, playPage } from './lib/featured.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const dist = join(here, 'dist');
rmSync(dist, { recursive: true, force: true });
mkdirSync(join(dist, 'lib', 'vendor'), { recursive: true });
cpSync(join(here, 'public'), dist, { recursive: true });
cpSync(join(here, 'lib', 'privacy.mjs'), join(dist, 'lib', 'privacy.mjs'));
cpSync(join(here, 'lib', 'vendor', 'sss-privacy-formats.js'), join(dist, 'lib', 'vendor', 'sss-privacy-formats.js'));

const giftOrigin = process.env.GIFT_ORIGIN;
if (!giftOrigin) {
  console.error('GIFT_ORIGIN is not set: previews would be blocked by frame-src. Set it in the site env for every deploy context.');
  process.exit(1);
}
const headers = builderHeaders({ giftOrigin });
// /* is the builder pages (microphone=(self) for Talk dictation). The /api/* rule after it
// re-denies microphone/camera/geolocation for the function routes: later matching rules win
// for a repeated header, and the API responses also set the denied policy themselves.
const lines = ['/*', ...Object.entries(headers).map(([k, v]) => `  ${k}: ${v}`), '  strict-transport-security: max-age=31536000', '',
  '/api/*', `  permissions-policy: ${DENIED_PERMISSIONS_POLICY}`, ''];
writeFileSync(join(dist, '_headers'), lines.join('\n'));
// CONTRACT L1 section 2: /play/<slug> is a page on this site, with the gift in a sandboxed frame from the gift origin.
const builderOrigin = (process.env.URL || process.env.BUILDER_ORIGIN || '').replace(/\/$/, '');
for (const gift of Object.values(FEATURED_GIFTS)) {
  mkdirSync(join(dist, 'play', gift.slug), { recursive: true });
  writeFileSync(join(dist, 'play', gift.slug, 'index.html'), playPage(gift, builderOrigin, giftOrigin.replace(/\/$/, ''), '/app.css'));
}
console.log(`built dist/ with frame-src ${giftOrigin}`);
