// Build discussion screenshots (fake provider/engine, $0): the question-and-reply
// thread, a proposed plan revision with its open diff and select button, and a
// comment queued while a build is still running. Reuses the visual journey's
// reader path (start, See comment, Spec comments, Spend authorization) and then
// stays in Build it!: comment during the (deliberately slowed) Best build, ask a
// pure question once version 1 is ready, then ask for a change so the fake
// discuss reply proposes a revision. Selecting the proposal is asserted after
// the proposal shot; nothing here authorizes the fix, so no second build runs.
// Screenshots land in E2E_SHOTS (default: a temp dir), named build-queued-390,
// build-discuss-<width> and build-proposal-<width>, each with a -full variant,
// matching e2e/visual.mjs. Viewport shots are scrolled to the entry they are
// about (the thread is long); full shots show the whole page including the
// living post and its fix-authorization button.
// Browser binary: see e2e/browser.mjs (E2E_CHROMIUM_PATH).
import { chromium } from 'playwright';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startDevServer } from '../dev-server.mjs';
import { goodSteps } from '../test/best-fixtures.mjs';
import { launchBrowser } from './browser.mjs';

const dir = mkdtempSync(join(tmpdir(), 'i7-e2e-discuss-shots-'));
const shots = process.env.E2E_SHOTS || dir;
mkdirSync(shots, { recursive: true });
writeFileSync(join(dir, 'script.json'), '[]');
// The sleep step holds the Best build open long enough to comment during it and
// capture the queued state for real, instead of racing a fast finish.
writeFileSync(join(dir, 'engine.json'), JSON.stringify(goodSteps([{ kind: 'sleep', ms: 25_000 }])));
let port = 10400 + Math.floor(Math.random() * 200) * 2;
let server;
for (let tries = 0; ; tries++) {
  try {
    server = await startDevServer({ port, log: null, env: { ...process.env, PROVIDER: 'fake', SEARCH: 'fake', ENGINE: 'fake', DATABASE: 'pglite',
      TURNSTILE_SECRET: '1x0000000000000000000000000000000AA', WORKER_SECRET: 'e2e-worker', ADMIN_TOKEN: 'e2e-admin', QUIET: '1', ENGINE_POLL_MS: '50',
      FAKE_SCRIPT: join(dir, 'script.json'), FAKE_CALL_LOG: join(dir, 'calls.log'), FAKE_ENGINE_SCRIPT: join(dir, 'engine.json') } });
    break;
  } catch (error) { if (error?.code !== 'EADDRINUSE' || tries >= 10) throw error; port += 2; }
}
const base = server.builderOrigin;
const check = (cond, message) => { if (!cond) throw new Error(`discuss-shots: ${message}`); console.log(`ok  discuss-shots: ${message}`); };

async function run(width) {
  const browser = await launchBrowser(chromium);
  try {
    const context = await browser.newContext({ acceptDownloads: true, viewport: { width, height: width === 390 ? 844 : 900 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    // Viewport shot scrolled to the element the shot is about, then the full page.
    const shot = async (name, focus, dy = 0) => {
      await page.waitForTimeout(350);
      if (focus) {
        // Instant (not smooth) and top-aligned: these entries are taller than
        // the viewport, so centering + smooth scroll captured black frames.
        await focus.evaluate((el, offset) => { el.scrollIntoView({ block: 'start', behavior: 'instant' }); window.scrollBy(0, -24 + offset); }, dy);
        await page.waitForTimeout(400);
      } else {
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.waitForTimeout(150);
      }
      await page.screenshot({ path: join(shots, `${name}-${width}.png`), fullPage: false });
      await page.screenshot({ path: join(shots, `${name}-${width}-full.png`), fullPage: true });
      const composer = await page.evaluate(() => ({
        micVisible: Boolean(document.querySelector('#thread-mic')?.getClientRects().length),
        micText: document.querySelector('#thread-mic')?.textContent.trim(),
        placeholder: document.querySelector('#thread-input')?.placeholder,
        sendLabel: document.querySelector('#thread-send')?.textContent.trim(),
        label: document.querySelector('#thread-label')?.textContent.trim(),
      }));
      console.log(`shot ${name}-${width}.png (+full) composer=${JSON.stringify(composer)}`);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      check(overflow <= 1, `${name} at ${width}px has no horizontal overflow (${overflow})`);
    };
    const entryWith = (text) => page.locator('#thread-list .thread-entry', { hasText: text }).first();
    const comment = async (text) => {
      await page.fill('#thread-input', text);
      await page.click('#thread-send');
    };

    // Start, See and Spec: the same ordinary-reader path as e2e/visual.mjs.
    await page.goto(base, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-step="start"]:not([hidden])');
    await page.getByRole('button', { name: 'Build a real one' }).click();
    await page.waitForSelector('#disclosures:not([hidden])');
    await page.check('input[name="adult"][value="yes"]');
    await page.check('#agree');
    await page.click('#start-button');
    await page.waitForSelector('#living-post:visible');
    check((await page.textContent('#thread-advance')).trim() === 'Spec it!', `${width}px See advance reads Spec it!`);
    await comment('A birthday page for my sister Maya. Her cards always arrive late, so this one should open on the day and make her smile.');
    await page.waitForFunction(() => document.querySelectorAll('#thread-list .thread-entry').length >= 2
      && !document.querySelector('#thread-send').disabled, null, { timeout: 30_000 });
    await page.click('#thread-advance');
    await page.waitForFunction(() => document.querySelector('#living-post')?.dataset.stage === 'spec', null, { timeout: 15_000 });
    check((await page.textContent('#thread-advance')).trim() === 'Send it!', `${width}px Spec advance reads Send it!`);
    await page.waitForFunction(() => document.querySelector('#living-kicker').textContent.includes('LIVING SPECIFICATION')
      && document.querySelector('#living-body').textContent.includes('Requirements'), null, { timeout: 15_000 });
    for (const answer of [
      'It is for my sister Maya, for her birthday. She should feel remembered and smile.',
      'The reveal way sounds right. One tap opens a hidden message with confetti.',
      'Yes, that plan looks right. Warm and simple, with big friendly words.',
      'Confirmed. Write that plan into the post, please.',
    ]) {
      const before = await page.evaluate(() => document.querySelectorAll('#thread-list .thread-entry').length);
      await comment(answer);
      await page.waitForFunction((n) => document.querySelectorAll('#thread-list .thread-entry').length > n
        && !document.querySelector('#thread-send').disabled, before, { timeout: 30_000 });
      if (!(await page.textContent('#living-body')).includes('not complete yet')) break;
    }
    check(!(await page.textContent('#living-body')).includes('not complete yet'), `${width}px plan completed through comments alone`);

    // Spend: authorize a Best build (the engine path, so the sleep step holds it open).
    await page.click('#thread-advance');
    await page.waitForFunction(() => document.querySelector('#living-post')?.dataset.stage === 'spend', null, { timeout: 15_000 });
    check((await page.textContent('#thread-advance')).trim() === 'Spend it!', `${width}px Spend advance is the Spend it! authorization`);
    await page.waitForFunction(() => document.querySelector('#spend-budget').value !== '', null, { timeout: 10_000 });
    await page.check('form[data-spend] input[name="tier"][value="best"]');
    await page.fill('#spend-budget', '0.50');
    await page.click('#thread-advance');
    await page.waitForFunction(() => document.querySelector('#living-post')?.dataset.stage === 'build', null, { timeout: 15_000 });
    check(!(await page.isVisible('#thread-advance')), `${width}px Build has no advance button`);

    // (e) Queued during the build: comment while it runs. No change-trigger words,
    // so the discuss reply answers without proposing a revision yet.
    await comment('While that builds, one note for the next version: a confetti feeling when she taps, please.');
    await page.waitForFunction(() => document.querySelector('#thread-list').textContent.includes('Queued for the next build')
      && document.querySelector('#thread-list').textContent.includes('does not start or change any build'), null, { timeout: 20_000 });
    check(!(await page.textContent('#build-status')).includes('version 1 is ready'),
      `${width}px queued comment captured while the build is still running (status: ${(await page.textContent('#build-status')).trim()})`);
    if (width === 390) await shot('build-queued', entryWith('confetti feeling when she taps'));

    await page.waitForFunction(() => document.querySelector('#build-status').textContent.includes('version 1 is ready'), null, { timeout: 90_000 });
    await page.frameLocator('#preview-frame').locator('button[data-check="b1"]').waitFor({ timeout: 15_000 });
    check((await page.textContent('#living-body')).includes('Build plan:'), `${width}px Build opens with the plan post`);

    // (a)+(b) A pure question in the composer, answered in the thread. Still no
    // proposal: a question is discussion, not a change request.
    await comment('Why does the plan open with a tap before showing the message?');
    await page.waitForFunction(() => document.querySelector('#thread-list').textContent.includes('Version 1 is the current one')
      && !document.querySelector('#thread-send').disabled, null, { timeout: 30_000 });
    check(await page.locator('.proposal-apply').count() === 0, `${width}px pure question got a discuss reply and no proposal`);
    await shot('build-discuss', entryWith('Version 1 is the current one'));

    // (c)+(d) A change request: proposed revision entry with its diff open and the
    // select button, plus the fix-authorization button in the living post.
    await comment('Please add a confetti feeling and make the message bigger when she taps.');
    await page.waitForSelector('.proposal-apply', { timeout: 30_000 });
    await page.waitForFunction(() => !document.querySelector('#fix-approve').hidden, null, { timeout: 15_000 });
    check((await page.textContent('#thread-list')).includes('What would change:'), `${width}px proposal summary reads first in plain words`);
    check(await page.locator('.thread-diff[open]').count() === 0, `${width}px technical diff starts collapsed`);
    const diffLines = await page.locator('.thread-diff .diff-line').allTextContents();
    check(diffLines.some((l) => l.includes('Discussed change')), `${width}px proposal diff shows the change when opened: ${JSON.stringify(diffLines)}`);
    check((await page.textContent('.proposal-apply')).trim() === 'Apply this revision in my next build',
      `${width}px select affordance reads "Apply this revision in my next build"`);
    console.log(`note ${width}px fix authorization button: "${(await page.textContent('#fix-approve')).trim()}"`);
    await shot('build-proposal', page.locator('.thread-proposal').first());

    // Selecting builds and spends nothing; it only names what the next
    // authorization would apply. Asserted, not shot (the shot above is the
    // affordance itself).
    await page.click('.proposal-apply');
    await page.waitForFunction(() => document.querySelector('#thread-list').textContent.includes('Selected: your next build or fix authorization will apply this plan revision')
      && document.querySelector('#living-body').textContent.includes('You selected a discussed plan revision'), null, { timeout: 15_000 });
    check(true, `${width}px selecting the proposal marks it selected in thread and post, nothing built`);

    check(errors.length === 0, `${width}px no page errors ${errors.join(' | ')}`);
    await context.close();
  } finally {
    await browser.close();
  }
}

try {
  for (const width of [390, 1280]) await run(width);
  console.log(`discuss-shots ok; screenshots in ${shots}`);
} finally {
  await server.close();
}
