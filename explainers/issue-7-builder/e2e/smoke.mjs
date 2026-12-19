// Playwright smoke of the reference interaction model on the fake provider ($0): start, See post
// and composer comment, Spec post with Edit specification, Spend post, Spend it! authorization,
// Build post, try the gift in its sandboxed frame, a fix, locked stage history, share (wrapper
// click-through on the gift origin), and header Export all. Runs in Chromium and Firefox.
// WebKit runs too when E2E_WEBKIT=1. No legacy questionnaire/coach/skin/revert/download
// interface is driven; the reference equivalents cover the same ground.
import { chromium, firefox, webkit } from 'playwright';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { unzipSync } from 'fflate';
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
  { kind: 'event', event: 'run', text: 'node /tmp/checks.mjs' }, { kind: 'event', event: 'test', text: '✓ 4 checks passed' }, { kind: 'finish' },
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
// The approved title is visible text in the post and header, never markup.
async function titleIsText(page, where, title = TITLE) {
  await page.locator('#living-post').getByText(title, { exact: false }).first().waitFor({ state: 'visible', timeout: 3000 })
    .catch(() => { throw new Error(`title not visible at ${where}`); });
  check(await page.locator('#pwn3').count() === 0, 'title HTML stays literal');
}
// The coach's first reply carries HTML that must show as text; it and the build each wait 11 s so the 10-second line shows.
// On the Best path, markup in the conversation context stops the agent build on
// a safety rule, so the hostile reply/title coverage runs on the Fast path and
// Best gets the same words without markup.
const setScript = (best) => writeFileSync(join(dir, 'script.json'), JSON.stringify([
  { kind: 'sleep', ms: 11_000, json: { reply: best ? 'Love it. Quick questions:' : HOSTILE, ready: true, assumptions: [],
    settled: [{ key: 'who', value: 'my sister Maya' }, { key: 'occurrence', value: 'her birthday' },
      { key: 'problem', value: 'her birthday cards always arrive late' },
      { key: 'better', value: 'she opens it on the day and smiles' },
      { key: 'gift', value: 'a birthday reveal page' }],
    established: ['A birthday reveal for Maya.'], openQuestions: [best ? 'Who is it for?' : 'Who is it <b id=pwn2>for</b>?'] } },
  { kind: 'sleep', ms: 11_000 },
]));

function check(cond, message) { if (!cond) throw new Error(message); }
// Playwright's Firefox sometimes stalls on a navigation right after another browser ran (seen about 1 run in 3 here);
// one labeled retry keeps that from hiding real failures behind it.
async function open(page, url, label) {
  try { await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 15_000 }); }
  catch (error) { console.error(`retrying ${label}: ${error.message.split('\n')[0]}`); await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 }); }
}

async function run(browserType, { fix = false, best = false } = {}) {
  const browser = await launchBrowser(browserType);
  try {
  const context = await browser.newContext({ acceptDownloads: true });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const activeStage = async (stage, advance) => {
    await page.waitForFunction((st) => document.querySelector('#living-post')?.dataset.stage === st
      && document.querySelector('#living-post')?.dataset.locked === 'false', stage, { timeout: 15_000 });
    if (advance) check((await page.textContent('#thread-advance')).trim() === advance, `${stage} advance reads ${advance}`);
    else check(!(await page.isVisible('#thread-advance')), `${stage} has no advance button`);
  };
  await open(page, base, 'start page');
  check(await page.locator('button[data-skin-toggle]').count() === 0, 'no skin toggle');
  await page.waitForSelector('[data-step="start"]:not([hidden])');
  setScript(best);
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
  const order = await page.evaluate(() => {
    const top = (sel) => { const r = document.querySelector(sel).getBoundingClientRect(); return { top: r.top + scrollY, bottom: r.bottom + scrollY }; };
    return { frame: top('#sample-frame'), doors: top('.doors'), disclosures: top('#disclosures') };
  });
  check(order.frame.bottom <= order.doors.top, `sample sits above the doors ${JSON.stringify(order)}`);
  check(order.doors.bottom <= order.disclosures.top, `doors sit above the disclosures ${JSON.stringify(order)}`);
  await page.getByLabel('Yes').check();
  await page.locator('#agree').check();
  await page.getByRole('button', { name: "Let's make something" }).click();
  await activeStage('see', 'Spec it!');
  check(await page.isVisible('#living-post') && await page.locator('#q0, #coach-input, #quest-coach-input').count() === 0,
    'See opens as a post; no legacy question/coach form');
  check(await page.isVisible('#export-all'), 'header Export all');
  // One composer comment: the coach waits 11 s; the reply's HTML shows as text in the comments.
  await page.fill('#thread-input', 'A birthday reveal for my sister Maya. Her cards always arrive late.');
  await page.click('#thread-send');
  await page.waitForFunction(() => document.querySelector('#thread-send').disabled, null, { timeout: 10_000 });
  check(!(await page.locator('#thread-box').innerText()).includes("You haven't done anything wrong"),
    'the plain wait has no error-state words');
  await page.waitForFunction(() => document.querySelector('#thread-list').textContent.includes('Quick questions')
    && !document.querySelector('#thread-send').disabled, null, { timeout: 30_000 });
  if (!best) {
    check((await page.textContent('#thread-list')).includes(HOSTILE), 'coach reply shows literally in the comments');
    check((await page.textContent('#thread-list')).includes('Who is it <b id=pwn2>for</b>?'), 'coach questions show as text in the comments');
  }
  check(await page.locator('#pwn, #pwn2').count() === 0, 'coach HTML never becomes an element');
  // Advance to Spec; a reload resumes at the active Spec stage, See locked behind it.
  await page.click('#thread-advance');
  await activeStage('spec', 'On to Spend it!');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await activeStage('spec', 'On to Spend it!');
  await page.click('#stage-list button[aria-label^="See it! Locked"]');
  await page.waitForSelector('#locked-banner:not([hidden])');
  check(!(await page.isVisible('#thread-composer')), 'completed See is locked with no composer');
  if (!best) check((await page.textContent('#thread-list')).includes(HOSTILE), 'locked See history keeps the coach reply as text');
  await page.click('#locked-return');
  await activeStage('spec', 'On to Spend it!');
  // Edit specification in the post: complete the plan, hostile title and all.
  await page.click('.edit-spec');
  await page.waitForSelector('#spec-edit-panel:not([hidden])');
  // The hostile title proves text-only rendering on the Fast path. On the Best
  // path the same markup in the plan context stops the agent build on a safety
  // rule (asserted in the Fast run's thread instead), so Best uses a plain title.
  const title = best ? 'A birthday reveal for Maya' : TITLE;
  await page.fill('#spec-title-input', title);
  await page.fill('#spec-for', 'my sister Maya');
  await page.fill('#spec-moment', 'her birthday');
  await page.fill('#spec-look', 'warm and simple, big friendly words');
  await page.fill('#behaviors li:first-child .b-when', 'Maya taps the gift box');
  await page.fill('#behaviors li:first-child .b-then', 'a birthday message appears');
  // Keep one behavior: the seeded second row is removed in the editor.
  while (await page.locator('#behaviors li').count() > 1) {
    await page.locator('#behaviors li:nth-child(2) button').click();
  }
  await page.fill('#spec-words', 'Happy birthday, Maya!');
  await page.waitForFunction((t) => document.querySelector('#living-title').textContent.includes(t), title.split(' <')[0], { timeout: 15_000 });
  await titleIsText(page, 'spec', title);
  await page.click('#thread-advance');
  await activeStage('spend', 'Spend it!');
  await titleIsText(page, 'spend', title);
  if (best) await page.locator('form[data-spend] input[name="tier"][value="best"]').check();
  // One Spend post: no Approve screen, no type-yes; Spend it! is the authorization.
  check(await page.locator('[data-step="approve"], [data-step="send"], [data-step="try"], [data-step="give"]').count() === 0,
    'no separate stage screens');
  await page.waitForSelector('#living-slot form[data-spend]:not([hidden])');
  await page.waitForFunction(() => document.querySelector('#spend-budget').value !== '');
  check(await page.isChecked(`form[data-spend] input[value="${best ? 'best' : 'fast'}"]`), 'Spend post starts on the chosen tier');
  check(await page.inputValue('#spend-budget') === (best ? '1.00' : '0.23'), `budget starts at that tier's default: ${await page.inputValue('#spend-budget')}`);
  check(!(await page.isVisible('#spend-send')), 'no second authorization button in the form');
  await page.click('#thread-advance');
  check(!(await page.locator('#thread-box').innerText()).includes("You haven't done anything wrong"), 'the plain wait has no error-state words');
  const sendSlow = page.locator('#send-slow');
  await sendSlow.waitFor({ state: 'visible', timeout: 14_000 });
  check(await sendSlow.textContent() === SLOW, 'build wait shows the approved 10-second line');
  if (best) {
    // The real engine events, as they happen: a plain list in the post.
    await page.waitForFunction(() => document.querySelectorAll('#send-events li').length >= 2
      && !document.querySelector('#send-events').hidden, null, { timeout: 40_000 });
    const items = await page.locator('#send-events li').allTextContents();
    check(items[0].startsWith('Planning: plan: index.html'), `first event is the plan: ${items[0]}`);
  }
  // The turn ends on the Build post with the new version ready to try in place.
  await page.waitForFunction(() => document.querySelector('#build-status').textContent.includes('is ready'), null, { timeout: 60_000 })
    .catch(async (e) => { throw new Error(`build not ready: status=${await page.textContent('#build-status')} send=${await page.textContent('#send-status')} msg=${await page.textContent('#send-message')} err=${await page.textContent('#spend-error')} thread=${(await page.textContent('#thread-list')).slice(-400)}`); });
  await activeStage('build', null);
  await sendSlow.waitFor({ state: 'hidden', timeout: 15_000 });
  check(true, 'the 10-second line goes away when the wait ends');
  if (best) {
    await page.waitForFunction(() => [...document.querySelectorAll('#send-events li')].some((li) => li.textContent.startsWith('Checked:')), null, { timeout: 20_000 });
    const items = await page.locator('#send-events li').allTextContents();
    check(items.some((t) => t === 'Wrote: app.js') && items.some((t) => t === 'Checked: ✓ 4 checks passed'), `every engine event listed: ${items.join(' | ')}`);
    check(!items.some((t) => t.includes('$ writing gift.html')), 'no invented event lines for a Best build');
  }
  // One "Did this work?" checkbox per spec behavior; no single whole-gift question.
  const behaviors = await page.locator('#checks li').count();
  check(behaviors >= 1 && await page.getByRole('checkbox', { name: 'Did this work?' }).count() === behaviors,
    `a "Did this work?" checkbox per behavior (${behaviors})`);
  check(!(await page.locator('#living-post').innerText()).includes('Did it work?'), 'no single whole-gift "Did it work?"');
  await titleIsText(page, 'build', title);
  // The preview: same sandboxed frame, loaded by URL from the gift site.
  const previewSrc = await page.getAttribute('iframe[data-gift]', 'src');
  check(await page.locator('iframe[data-gift]').count() === 1, 'one gift frame in Build');
  check(await page.getAttribute('iframe[data-gift]', 'sandbox') === 'allow-scripts', 'sandbox kept in Build');
  check(await page.locator('iframe[data-gift]').isVisible(), 'preview visible in Build');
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
  await page.getByRole('checkbox', { name: 'Did this work?' }).first().check();
  // The preview runs: its error reporter's heartbeat reaches the page (checked in-page, not through Playwright's frames).
  check(await page.evaluate(() => new Promise((resolve) => {
    const f = document.querySelector('#preview-frame');
    addEventListener('message', (e) => { if (e.source === f.contentWindow && e.data && e.data.i7 === 'gift-alive') resolve(true); });
    setTimeout(() => resolve(false), 6000);
  })), 'the preview gift is running');
  // Playwright's Firefox loses track of a sandboxed cross-origin frame that loads after a long wait (the heartbeat above
  // shows the gift is running). Reloading resumes on the active Build stage and Playwright gets the frame back.
  if (browserType.name() === 'firefox') {
    await page.reload({ waitUntil: 'domcontentloaded' });
    await activeStage('build', null);
    await page.waitForFunction(() => document.querySelector('#build-status').textContent.includes('is ready'), null, { timeout: 15_000 });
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
    await page.waitForFunction(() => document.querySelector('#fix-card-cost').textContent.includes('Maximum for this fix: $'));
    check(await page.isEnabled('#fix-approve'), 'fix approval has a server budget after the Build screen loads');
    await page.click('#fix-approve');
    await page.waitForFunction(() => document.querySelector('#build-status').textContent.includes('version 2 is ready'), null, { timeout: 30_000 });
    const originalVersion = new URL(previewSrc).pathname;
    await page.waitForFunction((old) => new URL(document.querySelector('#preview-frame').src).pathname !== old, originalVersion);
    check(true, 'fix landed as a new preview version');
    // Earlier stages stay locked history; both gift versions are retained in the export.
    await page.click('#stage-list button[aria-label^="Spend it! Locked"]');
    await page.waitForSelector('#locked-banner:not([hidden])');
    check(!(await page.isVisible('#thread-composer')), 'completed Spend is locked');
    await page.click('#locked-continue');
    await activeStage('build', null);
  }

  await page.getByRole('button', { name: "It works. Let's give it." }).click();
  await page.waitForSelector('#share-before:not([hidden])');
  await titleIsText(page, 'share', title);
  await page.getByRole('button', { name: 'Make my share link' }).click();
  await page.waitForSelector('#share-after:not([hidden])');
  const shareUrl = await page.textContent('#share-url');
  check(shareUrl.startsWith(server.giftOrigin + '/g/'), `share url on the gift origin: ${shareUrl}`);
  check(!shareUrl.includes(await page.textContent('#manage-code')), 'manage code never in the URL');

  // Header Export all: the complete project, gift versions included.
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#export-all')]);
  check(/\.zip$/.test(download.suggestedFilename()), 'Export all downloads a zip');
  const zip = unzipSync(new Uint8Array(readFileSync(await download.path())));
  const names = Object.keys(zip);
  check(['see.md', 'thread.md', 'spec.md', 'turns.md', 'budget.json'].every((n) => names.includes(n)),
    `export carries the record: ${names.join(', ')}`);
  if (best) check(names.includes('gift/app.js') && names.includes('gift/index.html'), 'export carries the Best bundle');
  else check(names.includes('gift/index.html'), 'export carries the gift page');
  if (fix) check(names.some((n) => n.startsWith('gift/v1/')) && names.some((n) => n.startsWith('gift/v2/')),
    'export retains both gift versions');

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

  // Resume: reopening / in the same browser lands on the project's active stage.
  const again = await context.newPage();
  await open(again, base, 'resume');
  await again.waitForFunction(() => document.querySelector('#living-post')?.dataset.stage === 'build', null, { timeout: 15_000 });
  check(errors.length === 0, `page errors: ${errors.join('; ')}`);
  return `${browserType.name()}${fix ? ' +fix' : ''}${best ? ' Best' : ''}: ok`;
  } finally { await browser.close().catch(() => {}); }
}

const results = [];
let failed = false;
const runs = [[chromium, { fix: true }], [firefox, { fix: true }], [chromium, { best: true }], [firefox, { best: true }]];
// E2E_BEST=1 runs only the Best runs.
if (process.env.E2E_BEST === '1') runs.splice(0, runs.length, ...runs.filter(([, o]) => o.best));
// E2E_ONLY=firefox (or chromium) runs just that browser's runs.
const only = process.env.E2E_ONLY;
if (only) runs.splice(0, runs.length, ...runs.filter(([t]) => t.name() === only));
if (process.env.E2E_WEBKIT === '1') runs.push([webkit, {}]);
for (const [type, opts] of runs) {
  try { results.push(await run(type, opts)); } catch (error) { failed = true; results.push(`${type.name()}${opts.best ? ' Best' : ''}: FAILED ${error.stack.split("\n").slice(0, 4).join(" | ")}`); }
}
await server.close();
console.log(results.join('\n'));
process.exit(failed ? 1 : 0);
