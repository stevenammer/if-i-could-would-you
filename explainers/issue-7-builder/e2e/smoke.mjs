// Playwright smoke of the living-post flow on the fake provider ($0): start, See post, a starter plan, Spend post, Build post, try the
// gift in its sandboxed frame, a fix, a revert, share (wrapper click-through on the gift origin), and download.
// Runs in Chromium and Firefox, each in the forum and terminal skins. WebKit runs too when E2E_WEBKIT=1.
import { chromium, firefox, webkit } from 'playwright';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startDevServer } from '../dev-server.mjs';
import { launchBrowser } from './browser.mjs';

const dir = mkdtempSync(join(tmpdir(), 'i7-e2e-'));
writeFileSync(join(dir, 'script.json'), '[]');
// Best builds run the fake agent engine: real engine events, a multi-file bundle with a module script (so the preview
// proves the bundle CSP and CORS headers let the sandboxed page load its own files).
const BEST_INDEX = '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Reveal</title><link rel="stylesheet" href="style.css"></head><body><main><button type="button" data-check="b1" id="box">Open the gift box</button><button type="button" data-check="b2" id="seal">Seal it back up</button><p id="msg" data-check-message hidden>Happy birthday, Maya!</p></main><script type="module" src="app.js"></script></body></html>';
const BEST_APP = "import { next } from './game.js';\nconst msg = document.getElementById('msg');\nlet open = false;\ndocument.getElementById('box').addEventListener('click', () => { open = next(open, 'open'); msg.hidden = !open; });\ndocument.getElementById('seal').addEventListener('click', () => { open = next(open, 'seal'); msg.hidden = !open; });\n";
writeFileSync(join(dir, 'engine.json'), JSON.stringify([
  { kind: 'event', event: 'plan', text: 'plan: index.html, style.css, game.js, app.js' }, { kind: 'model' }, { kind: 'sleep', ms: 3000 },
  { kind: 'write', path: 'index.html', content: BEST_INDEX }, { kind: 'sleep', ms: 3000 },
  { kind: 'write', path: 'style.css', content: 'body{font-family:system-ui;min-height:100dvh;margin:0;display:grid;place-items:center}button{min-height:44px;margin:.5rem}' },
  { kind: 'write', path: 'game.js', content: "export function next(open, action) { return action === 'open' ? true : false; }\n" },
  { kind: 'write', path: 'app.js', content: BEST_APP }, { kind: 'sleep', ms: 3000 },
  { kind: 'event', event: 'run', text: 'node /tmp/checks.mjs' }, { kind: 'event', event: 'test', text: '\u2713 4 checks passed' }, { kind: 'finish' },
]));
let port = 9300 + Math.floor(Math.random() * 400) * 2;
const startOn = (p) => startDevServer({ port: p, log: null, env: { ...process.env, PROVIDER: 'fake', DATABASE: 'pglite', TURNSTILE_SECRET: '1x0000000000000000000000000000000AA',
  WORKER_SECRET: 'e2e-worker', ADMIN_TOKEN: 'e2e-admin', FAKE_SCRIPT: join(dir, 'script.json'), FAKE_CALL_LOG: join(dir, 'calls.log'), QUIET: '1',
  ENGINE: 'fake', FAKE_ENGINE_SCRIPT: join(dir, 'engine.json'), ENGINE_POLL_MS: '50' } });
let server;
for (let tries = 0; ; tries++) {
  try { server = await startOn(port); break; } catch (error) { if (error?.code !== 'EADDRINUSE' || tries >= 10) throw error; port += 2; }
}
const base = server.builderOrigin;
const SLOW = 'This part can take a minute. You can leave and come back to this page in this same browser. Your gift will still be here.';
const HOSTILE = 'Love it. <img src=x id=pwn> Quick questions:';
const TITLE = 'Probe for Sam <img src=x id=pwn3>';
// Flip the skin and back, checking the approved title is visible text in both and the preview never changes.
async function bothSkins(page, where, extra = async () => {}) {
  for (let i = 0; i < 2; i++) {
    await page.click('button[data-skin-toggle]');
    const skin = await page.getAttribute('html', 'data-skin');
    if (where === 'spec') check(await page.inputValue('#spec-title-input') === TITLE, `title kept at spec in ${skin}`);
    else await page.locator('#living-post').getByText(TITLE, { exact: false }).first().waitFor({ state: 'visible', timeout: 3000 })
      .catch(() => { throw new Error(`title not visible at ${where} in ${skin}`); });
    check(await page.locator('#pwn3').count() === 0, 'title HTML stays literal');
    await extra(skin);
  }
}
// The coach's first reply carries HTML that must show as text; it and the build each wait 11 s so the 10-second line shows.
const setScript = () => writeFileSync(join(dir, 'script.json'), JSON.stringify([
  { kind: 'sleep', ms: 11_000, json: { coach_message: HOSTILE, phase: 'questions', questions: ['Who is it <b id=pwn2>for</b>?'], takes: [] } },
  { kind: 'sleep', ms: 11_000 },
]));

function check(cond, message) { if (!cond) throw new Error(message); }
// Playwright's Firefox sometimes stalls on a navigation right after another browser ran (seen about 1 run in 3 here);
// one labeled retry keeps that from hiding real failures behind it.
async function open(page, url, label) {
  try { await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 15_000 }); }
  catch (error) { console.error(`retrying ${label}: ${error.message.split('\n')[0]}`); await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 }); }
}

async function run(browserType, skin, { fix = false, best = false } = {}) {
  const browser = await launchBrowser(browserType);
  try {
  const context = await browser.newContext({ acceptDownloads: true });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await open(page, base, 'start page');
  if (skin === 'terminal') { await page.click('button[data-skin-toggle]'); check(await page.getAttribute('html', 'data-skin') === 'terminal', 'skin toggle'); }
  await page.waitForSelector('[data-step="start"]:not([hidden])');
  setScript();
  // Gift first: the For Alex sample is visible, sandboxed, loaded by URL from the gift origin, above the doors.
  check(await page.locator('iframe[data-gift]').count() === 1, 'one gift iframe hook');
  const sample = page.locator('iframe[data-gift]');
  await sample.waitFor({ state: 'visible' });
  check(await sample.getAttribute('sandbox') === 'allow-scripts', 'sample sandbox');
  check(await sample.getAttribute('src') === `${server.giftOrigin}/raw/sample`, 'sample loads by URL from the gift origin');
  check((await sample.getAttribute('title') || '').length > 0, 'sample has a title');
  check(!(await page.locator('iframe[srcdoc]').count()), 'no srcdoc on start');
  await page.frameLocator('iframe[data-gift]').locator('body').waitFor();
  const sampleBox = await sample.boundingBox();
  check(sampleBox && sampleBox.height > 100 && sampleBox.width > 100, 'sample has real size');
  await page.getByRole('button', { name: 'Build a real one' }).click();
  await page.locator('#disclosures').waitFor({ state: 'visible' });
  // Measured in one pass, in page coordinates, after the click (the click can scroll, and the terminal log grows).
  const order = await page.evaluate(() => {
    const top = (sel) => { const r = document.querySelector(sel).getBoundingClientRect(); return { top: r.top + scrollY, bottom: r.bottom + scrollY }; };
    return { frame: top('#sample-frame'), doors: top('.doors'), disclosures: top('#disclosures') };
  });
  check(order.frame.bottom <= order.doors.top, `sample sits above the doors ${JSON.stringify(order)}`);
  check(order.doors.bottom <= order.disclosures.top, `doors sit above the disclosures ${JSON.stringify(order)}`);
  await page.getByLabel('Yes').check();
  await page.locator('#agree').check();
  await page.getByRole('button', { name: "Let's make something" }).click();
  await page.waitForSelector('[data-step="see"]:not([hidden])');
  check(await page.isVisible('#living-post') && !(await page.isVisible('#q0')), 'See opens as a post; the question form is demoted');
  await page.click('#see-more summary');
  await page.fill('#q0', 'my sister Maya');
  await page.getByRole('button', { name: 'Next' }).click();
  await page.fill('#q1', 'her birthday');
  await page.getByRole('button', { name: 'Next' }).click();
  await page.fill('#q2', 'a little reveal with a message');
  await page.getByRole('button', { name: 'On to the plan' }).click();
  await page.waitForSelector('[data-step="spec"]:not([hidden])');
  // One coach turn from the demoted coach box: the 10-second line shows while it waits; then a reload
  // resumes at Spec with the reply in the comments, as text.
  await page.click('#spec-more summary');
  await page.locator('#coach-box summary').click();
  await page.fill('#coach-input', 'a birthday reveal for my sister');
  await page.getByRole('button', { name: 'Send to the coach' }).click();
  const coachSlow = page.locator('#coach-slow');
  await coachSlow.waitFor({ state: 'visible', timeout: 14_000 });
  check(await coachSlow.textContent() === SLOW, 'coach wait shows the approved 10-second line');
  await page.locator('#coach-log li.from-coach').waitFor({ timeout: 20_000 });
  check(await coachSlow.isHidden(), 'the 10-second line goes away when the wait ends');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-step="spec"]:not([hidden])');
  const reply = page.locator('#thread-list .thread-entry').last();
  await reply.waitFor({ state: 'visible' });
  check((await page.textContent('#thread-list')).includes(HOSTILE), 'resumed Spec shows the coach reply literally in the comments');
  check((await page.textContent('#thread-list')).includes('Who is it <b id=pwn2>for</b>?'), 'coach questions show as text in the comments');
  await page.click('#spec-more summary');
  check(await page.locator('#pwn, #pwn2').count() === 0, 'coach HTML never becomes an element');
  await page.getByRole('button', { name: /A surprise reveal/ }).click();
  await page.waitForFunction(() => document.querySelector('#spec-title-input').value.includes('Maya'));
  await page.fill('#spec-title-input', TITLE);
  await bothSkins(page, 'spec');
  await page.click('#thread-advance');
  await page.waitForSelector('[data-step="send"]:not([hidden])');
  await bothSkins(page, 'send');
  if (best) await page.locator('form[data-spend] input[name="tier"][value="best"]').check();
  // One Spend post in both skins: no Approve screen, no type-yes; Send it is the authorization.
  check(await page.locator('[data-step="approve"]').count() === 0, 'no Approve screen');
  await page.waitForSelector('#living-slot form[data-spend]:not([hidden])');
  await page.waitForFunction(() => document.querySelector('#spend-budget').value !== '');
  check(await page.isChecked(`form[data-spend] input[value="${best ? 'best' : 'fast'}"]`), 'Spend post starts on the chosen tier');
  check(await page.inputValue('#spend-budget') === (best ? '1.00' : '0.23'), `budget starts at that tier's default: ${await page.inputValue('#spend-budget')}`);
  await page.getByRole('button', { name: 'Send it', exact: true }).click();
  check(!(await page.locator('#thread-box').innerText()).includes("You haven't done anything wrong"), 'the plain wait has no error-state words');
  const sendSlow = page.locator('#send-slow');
  await sendSlow.waitFor({ state: 'visible', timeout: 14_000 });
  check(await sendSlow.textContent() === SLOW, 'build wait shows the approved 10-second line');
  if (best) {
    // The real engine events, as they happen: a plain list in the forum skin, a log in the terminal skin.
    // Seen while the build is still running (the engine sleeps between steps), not only after it ends.
    await page.waitForFunction(() => document.querySelectorAll('#living-slot #send-events li').length >= 2
      && !document.querySelector('#send-events').hidden, null, { timeout: 40_000 });
    const items = await page.locator('#send-events li').allTextContents();
    check(items[0].startsWith('Planning: plan: index.html'), `first event is the plan: ${items[0]}`);
  }
  // The turn ends on the Build post with the new version ready to try in place.
  await page.waitForFunction(() => document.querySelector('#build-status').textContent.includes('is ready'), null, { timeout: 30_000 });
  await page.waitForSelector('[data-step="try"]:not([hidden])', { timeout: 30_000 });
  if (best) {
    await page.waitForFunction(() => [...document.querySelectorAll('#send-events li')].some((li) => li.textContent.startsWith('Checked:')), null, { timeout: 20_000 });
    const items = await page.locator('#send-events li').allTextContents();
    check(items.some((t) => t === 'Wrote: app.js') && items.some((t) => t === 'Checked: \u2713 4 checks passed'), `every engine event listed: ${items.join(' | ')}`);
    const log = await page.textContent('#term-log');
    for (const line of ['> plan plan: index.html', '> write index.html', '> write app.js', '> run node /tmp/checks.mjs', '\u2713 4 checks passed']) check(log.includes(line), `terminal shows "${line}"`);
    check(!log.includes('$ writing gift.html'), 'no invented terminal lines for a Best build');
  }
  // One "Did this work?" checkbox per spec behavior; the stopping-rule questions stay.
  const behaviors = await page.locator('#checks li').count();
  check(behaviors >= 1 && await page.getByRole('checkbox', { name: 'Did this work?' }).count() === behaviors, `a "Did this work?" checkbox per behavior (${behaviors})`);
  check(!(await page.locator('[data-step="try"]').innerText()).includes('Did it work?'), 'no single whole-gift "Did it work?"');
  check(await page.locator('ul.stopping li').count() === 5, 'stopping-rule questions kept');
  // Skins keep the spec and the preview: same title on screen, same /raw/ path, same sandboxed frame.
  const previewSrc = await page.getAttribute('iframe[data-gift]', 'src');
  if (best && browserType.name() === 'chromium') {
    // A late five-second progress poll used to reload the same version and erase the first tap.
    const preview = page.frameLocator('#preview-frame');
    await preview.locator('#box').click();
    await preview.locator('#msg').waitFor({ state: 'visible' });
    await page.waitForTimeout(6700);
    check(await preview.locator('#msg').isVisible(), 'first tap survives the final progress refresh');
    await preview.locator('#seal').click();
    await preview.locator('#msg').waitFor({ state: 'hidden' });
  }
  await bothSkins(page, 'try', async (skin) => {
    check(await page.locator('iframe[data-gift]').count() === 1, `one gift frame in ${skin}`);
    check(await page.getAttribute('iframe[data-gift]', 'src') === previewSrc, `same preview in ${skin}`);
    check(await page.getAttribute('iframe[data-gift]', 'sandbox') === 'allow-scripts', `sandbox kept in ${skin}`);
    check(await page.locator('iframe[data-gift]').isVisible(), `preview visible in ${skin}`);
  });
  await page.getByRole('checkbox', { name: 'Did this work?' }).first().check();
  // The preview runs: its error reporter's heartbeat reaches the page (checked in-page, not through Playwright's frames).
  check(await page.evaluate(() => new Promise((resolve) => {
    const f = document.querySelector('#preview-frame');
    addEventListener('message', (e) => { if (e.source === f.contentWindow && e.data && e.data.i7 === 'gift-alive') resolve(true); });
    setTimeout(() => resolve(false), 6000);
  })), 'the preview gift is running');
  // Playwright's Firefox loses track of a sandboxed cross-origin frame that loads after a long wait (the heartbeat above
  // shows the gift is running). Reloading resumes on the Send page (the last turn had a budget), then "Try the newest
  // version" is a real reader path back to Try, and Playwright gets the frame back.
  if (browserType.name() === 'firefox') {
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#living-slot form[data-spend]:not([hidden])');
    await page.click('#spend-try');
    await page.waitForSelector('[data-step="try"]:not([hidden])');
  }
  const src = await page.getAttribute('iframe[data-gift]', 'src');
  if (best) check(src && /\/raw\/[0-9a-f-]{36}\/c\/[^/]+\/$/.test(src.replace(server.giftOrigin, '')), `bundle preview carries the cap in the path: ${src}`);
  else check(src && src.startsWith(server.giftOrigin + '/raw/') && src.includes('cap='), `preview loads by URL from the gift site: ${src}`);
  check(await page.getAttribute('iframe[data-gift]', 'sandbox') === 'allow-scripts', 'sandbox is allow-scripts only');
  check(!(await page.locator('iframe[srcdoc]').count()), 'no srcdoc');
  const frame = page.frameLocator('iframe[data-gift]');
  await frame.locator('[data-check="b1"]').click();
  await frame.locator('[data-check-message]').waitFor({ state: 'visible' });

  if (fix) {
    // Comment in the composer, approve the fix in the Build post.
    await page.fill('#thread-input', 'The message shows but there is no confetti.');
    await page.click('#thread-send');
    await page.waitForFunction(() => !document.querySelector('#fix-approve').hidden, null, { timeout: 15_000 });
    await page.click('#fix-approve');
    await page.waitForSelector('#versions li:nth-child(2)', { state: 'attached', timeout: 30_000 });
    const originalVersion = new URL(src).pathname;
    await page.waitForFunction((old) => new URL(document.querySelector('#preview-frame').src).pathname !== old, originalVersion);
    await page.click('#try-more summary');
    await page.getByRole('button', { name: 'Go back to version 1' }).click();
    await page.waitForFunction(() => document.querySelector('#versions').textContent.includes('Version 1, the one you see now'));
    check(new URL(await page.getAttribute('#preview-frame', 'src')).pathname === originalVersion, 'revert restores the original preview');
  }

  await page.getByRole('button', { name: "It works. Let's give it." }).click();
  await page.waitForSelector('[data-step="give"]:not([hidden])');
  await bothSkins(page, 'give');
  await page.getByRole('button', { name: 'Make my share link' }).click();
  await page.waitForSelector('#share-after:not([hidden])');
  const shareUrl = await page.textContent('#share-url');
  check(shareUrl.startsWith(server.giftOrigin + '/g/'), `share url on the gift origin: ${shareUrl}`);
  check(!shareUrl.includes(await page.textContent('#manage-code')), 'manage code never in the URL');

  // The debrief loads async below and shifts layout; open the demoted details directly.
  await page.evaluate(() => { document.querySelector('#give-more').open = true; document.querySelector('details.more').open = true; });
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download', exact: true }).click()]);
  check(best ? /\.zip$/.test(download.suggestedFilename()) : /\.html$/.test(download.suggestedFilename()), `download is ${best ? 'a zip' : 'an html file'}`);

  const recipient = await (await browser.newContext()).newPage();
  await open(recipient, shareUrl, 'share wrapper');
  check(await recipient.locator('iframe').count() === 0, 'no iframe before the click-through');
  check((await recipient.textContent('#warning')).includes("I didn't make it or check it"), "Steven's click-through words");
  await recipient.getByRole('button', { name: 'Open gift' }).click();
  const wrapped = recipient.locator('iframe');
  await wrapped.waitFor();
  check((await wrapped.getAttribute('sandbox')) === 'allow-scripts', 'wrapper sandbox');
  check((best ? /^\/raw\/[0-9a-f-]{36}\/$/ : /^\/raw\/[0-9a-f-]{36}$/).test(await wrapped.getAttribute('src')), 'wrapper iframe uses /raw/<id> with no cap');
  await recipient.frameLocator('iframe').locator('[data-check="b1"]').click();
  await recipient.frameLocator('iframe').locator('[data-check-message]').waitFor({ state: 'visible' });

  // Resume: reopening / in the same browser lands on the project's step.
  const again = await context.newPage();
  await open(again, base, 'resume'); // Playwright's Firefox 'load' tracking stalls on a sandboxed cross-origin subframe; window load does fire
  await again.waitForSelector('[data-step="give"]:not([hidden]), [data-step="try"]:not([hidden])');
  check(errors.length === 0, `page errors: ${errors.join('; ')}`);
  return `${browserType.name()} ${skin}${fix ? ' +fix/revert' : ''}${best ? ' Best' : ''}: ok`;
  } finally { await browser.close().catch(() => {}); }
}

const results = [];
let failed = false;
const runs = [[chromium, 'forum', { fix: true }], [firefox, 'forum', { fix: true }], [chromium, 'terminal', {}], [firefox, 'terminal', {}],
  [chromium, 'forum', { best: true }], [chromium, 'terminal', { best: true }], [firefox, 'forum', { best: true }]];
// E2E_BEST=1 runs only the Best runs.
if (process.env.E2E_BEST === '1') runs.splice(0, runs.length, ...runs.filter(([, , o]) => o.best));
// E2E_ONLY=firefox (or chromium) runs just that browser's runs.
const only = process.env.E2E_ONLY;
if (only) runs.splice(0, runs.length, ...runs.filter(([t]) => t.name() === only));
if (process.env.E2E_WEBKIT === '1') runs.push([webkit, 'forum', {}]);
for (const [type, skin, opts] of runs) {
  try { results.push(await run(type, skin, opts)); } catch (error) { failed = true; results.push(`${type.name()} ${skin}${opts.best ? ' Best' : ''}: FAILED ${error.message.split("\n").slice(0, 6).join(" | ")}`); }
}
await server.close();
console.log(results.join('\n'));
process.exit(failed ? 1 : 0);
