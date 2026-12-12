// Permissions-Policy per surface (Dec 11 mic fix). Talk dictation (SpeechRecognition) runs on
// builder pages, so those pages allow microphone=(self) and nothing else. The API, downloads,
// the gift wrapper and the raw gift deny microphone, camera and geolocation outright: a gift
// must never reach a microphone, and (self) on the builder page does not delegate to the
// cross-origin gift frame (no allow attribute, sandbox without microphone, gift origin denies).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { startServer } from './helpers.mjs';
import { builderHeaders, builderCsp, BUILDER_PERMISSIONS_POLICY, DENIED_PERMISSIONS_POLICY } from '../lib/headers.mjs';
import { bundleHeaders } from '../lib/gift-app.mjs';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

test('the two policies are exactly builder-self-mic and deny-all', () => {
  assert.equal(BUILDER_PERMISSIONS_POLICY, 'camera=(), microphone=(self), geolocation=()');
  assert.equal(DENIED_PERMISSIONS_POLICY, 'geolocation=(), camera=(), microphone=()');
  assert.equal(builderHeaders({ giftOrigin: 'https://gifts.example' })['permissions-policy'], BUILDER_PERMISSIONS_POLICY);
  assert.equal(bundleHeaders({ builderOrigin: 'https://b.example', giftOrigin: 'https://g.example' }, 'index.html')['permissions-policy'],
    DENIED_PERMISSIONS_POLICY);
  // The CSP names the gift origin for the preview frame and refuses framing of the builder itself.
  const csp = builderCsp({ giftOrigin: 'https://gifts.example' });
  assert.match(csp, /frame-src https:\/\/gifts\.example https:\/\/challenges\.cloudflare\.com/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /object-src 'none'/);
  assert.match(csp, /base-uri 'none'/);
});

test('static header rules agree per route, so file precedence cannot matter', () => {
  const builderToml = read('../netlify.toml');
  assert.match(builderToml, /for = "\/\*"[\s\S]*?Permissions-Policy = "camera=\(\), microphone=\(self\), geolocation=\(\)"/);
  assert.match(builderToml, /for = "\/api\/\*"[\s\S]*?Permissions-Policy = "geolocation=\(\), camera=\(\), microphone=\(\)"/);
  const giftToml = read('../../issue-7-gifts/netlify.toml');
  assert.match(giftToml, /Permissions-Policy = "geolocation=\(\), camera=\(\), microphone=\(\)"/);
  assert.doesNotMatch(giftToml, /microphone=\(self\)/, 'the gift site never allows a microphone');
  // build.mjs writes dist/_headers: /* from builderHeaders, then an /api/* denial after it.
  const build = read('../build.mjs');
  assert.match(build, /'\/api\/\*', ` {2}permissions-policy: \$\{DENIED_PERMISSIONS_POLICY\}`/);
});

test('Talk degrades honestly: hidden without recognition, named failure with it', () => {
  const app = read('../public/app.mjs');
  const html = read('../public/index.html');
  assert.match(html, /id="thread-mic" hidden/, 'composer Talk ships hidden');
  assert.match(html, /id="quest-coach-mic" hidden/, 'coach Talk ships hidden');
  assert.match(app, /if \(!SR \|\| !button \|\| !input\) return;/, 'no recognition, no button: typing is the path');
  assert.match(app, /Mic blocked\. Type instead\./, 'a blocked microphone says so');
  assert.match(app, /Didn't hear that\. Tap to try again\./);
  assert.match(app, /Talk needs a connection\. Type instead\./);
  assert.doesNotMatch(app, /MediaRecorder|getUserMedia/, 'dictation only: nothing records or uploads audio');
  // The gift frame carries no microphone delegation from the builder page.
  assert.doesNotMatch(html, /allow="[^"]*microphone/, 'no allow=microphone on any frame');
});

let s;
before(async () => { s = await startServer(); });
after(async () => { await s.close(); });

test('live surfaces: builder page allows self mic, API and gift surfaces deny all', async () => {
  const page = await fetch(`${s.builderOrigin}/`);
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('permissions-policy'), BUILDER_PERMISSIONS_POLICY, 'builder page');
  await page.text();

  const api = await fetch(`${s.builderOrigin}/api/config`);
  assert.equal(api.status, 200);
  assert.equal(api.headers.get('permissions-policy'), DENIED_PERMISSIONS_POLICY, 'API response');
  await api.text();

  const raw = await s.raw('/raw/sample');
  assert.equal(raw.status, 200);
  assert.equal(raw.headers.get('permissions-policy'), DENIED_PERMISSIONS_POLICY, 'gift raw');
  await raw.text();

  const wrapper = await s.raw('/g/not-a-real-share');
  assert.equal(wrapper.headers.get('permissions-policy'), DENIED_PERMISSIONS_POLICY, 'gift wrapper (gone page)');
  await wrapper.text();

  const play = await s.raw('/play/sample');
  assert.equal(play.status, 200);
  assert.equal(play.headers.get('permissions-policy'), DENIED_PERMISSIONS_POLICY, 'gift play wrapper');
  await play.text();

  const missing = await s.raw('/raw/play/no-such-gift');
  assert.equal(missing.status, 404);
  assert.equal(missing.headers.get('permissions-policy'), DENIED_PERMISSIONS_POLICY, 'gift 404');
  await missing.text();

  const method = await s.raw('/g/whatever', { method: 'POST' });
  assert.equal(method.status, 405);
  assert.equal(method.headers.get('permissions-policy'), DENIED_PERMISSIONS_POLICY, 'gift 405');
  await method.text();

  const script = await s.raw('/g.js');
  assert.equal(script.headers.get('permissions-policy'), DENIED_PERMISSIONS_POLICY, 'gift static script');
  await script.text();
});
