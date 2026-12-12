// Visual review + ordinary-reader journey proof (fake provider, $0).
// Drives one fresh reader from the start page to a share link using only the
// living posts, the one composer, and the primary actions in the posts. Completed
// stages are locked read-only history (visited and asserted, composer hidden);
// there is no collapsed legacy form to open, and it asserts that.
// Screenshots land in E2E_SHOTS (default: a temp dir), named <stage>-<width>.png
// for 390px and 1280px. It also reports visible tap targets under 44px.
// Browser binary: see e2e/browser.mjs (E2E_CHROMIUM_PATH).
import { chromium } from 'playwright';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startDevServer } from '../dev-server.mjs';
import { goodSteps } from '../test/best-fixtures.mjs';
import { launchBrowser } from './browser.mjs';

const dir = mkdtempSync(join(tmpdir(), 'i7-e2e-visual-'));
const shots = process.env.E2E_SHOTS || dir;
mkdirSync(shots, { recursive: true });
writeFileSync(join(dir, 'script.json'), '[]');
writeFileSync(join(dir, 'engine.json'), JSON.stringify(goodSteps()));
let port = 10100 + Math.floor(Math.random() * 200) * 2;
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
const check = (cond, message) => { if (!cond) throw new Error(`visual: ${message}`); console.log(`ok  visual: ${message}`); };

async function run(width) {
  const browser = await launchBrowser(chromium);
  try {
    const context = await browser.newContext({ acceptDownloads: true, viewport: { width, height: width === 390 ? 844 : 900 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const shot = async (name, fullPage = true) => {
      await page.waitForTimeout(350);
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.waitForTimeout(150);
      await page.screenshot({ path: join(shots, `${name}-${width}.png`), fullPage: false });
      if (fullPage) await page.screenshot({ path: join(shots, `${name}-${width}-full.png`), fullPage: true });
      const small = await page.evaluate(() => [...document.querySelectorAll('button, a[href], summary, input, select, textarea, label')]
        .filter((el) => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden')
        .map((el) => { const r = el.getBoundingClientRect(); return { tag: el.tagName.toLowerCase(), id: el.id || '', text: (el.innerText || el.value || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().slice(0, 40), w: Math.round(r.width), h: Math.round(r.height) }; })
        .filter((t) => (t.h > 0 && t.h < 44) || (t.w > 0 && t.w < 24)));
      console.log(`shot ${name}-${width}.png small-targets=${JSON.stringify(small)}`);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      check(overflow <= 1, `${name} at ${width}px has no horizontal overflow (${overflow})`);
    };
    const noFormsOpened = async (where) => {
      const legacy = await page.evaluate(() => [...document.querySelectorAll('details.under-hood, #q0, #coach-input, #quest-coach-input, #starters, #export-details')].length);
      check(legacy === 0, `${where}: no legacy form exists to open (${legacy})`);
    };
    const activeStage = async (stage, advance) => {
      await page.waitForFunction((st) => document.querySelector('#living-post')?.dataset.stage === st
        && document.querySelector('#living-post')?.dataset.locked === 'false', stage, { timeout: 15_000 });
      check((await page.textContent('#thread-send')).trim() === 'Post', `${width}px ${stage} composer posts with Post`);
      if (advance) check((await page.textContent('#thread-advance')).trim() === advance, `${width}px ${stage} advance reads ${advance}`);
      else check(!(await page.isVisible('#thread-advance')), `${width}px ${stage} has no advance button`);
      check(await page.isVisible('#export-all'), `${width}px header Export all visible in ${stage}`);
    };

    // Start and consent (the only gate before the conversation).
    await page.goto(base, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-step="start"]:not([hidden])');
    await shot('start');
    await page.getByRole('button', { name: 'Build a real one' }).click();
    await page.waitForSelector('#disclosures:not([hidden])');
    await shot('start-consent');
    await page.check('input[name="adult"][value="yes"]');
    await page.check('#agree');
    await page.click('#start-button');
    await page.waitForSelector('#living-post:visible');
    check((await page.textContent('#living-title')).trim() === 'What would you like to make?', `${width}px See opens as an invitation post`);
    await activeStage('see', 'Spec it!');
    check(await page.evaluate(() => [...document.querySelectorAll('#stage-list button')].filter((b) => b.disabled).length === 3),
      `${width}px future stages cannot be entered early`);
    await shot('see-empty');
    const composerBox = await page.locator('#thread-composer').boundingBox();
    check(composerBox && composerBox.y + composerBox.height <= (width === 390 ? 844 : 900) + 1, `${width}px composer fits the first screen (bottom ${Math.round(composerBox.y + composerBox.height)})`);
    await noFormsOpened('See empty');

    // See: one comment in the reader's own words.
    await page.fill('#thread-input', 'A birthday page for my sister Maya. Her cards always arrive late, so this one should open on the day and make her smile.');
    await page.click('#thread-send');
    await page.waitForFunction(() => document.querySelectorAll('#thread-list .thread-entry').length >= 2
      && !document.querySelector('#thread-send').disabled, null, { timeout: 30_000 });
    check((await page.textContent('#thread-costs')).includes('Total'), `${width}px See shows stage and total spending`);
    await shot('see');
    await noFormsOpened('See');

    // Spec: the plan post is already written. Comment to revise it.
    await page.click('#thread-advance');
    await activeStage('spec', 'Send it!');
    await page.waitForFunction(() => document.querySelector('#living-kicker').textContent.includes('LIVING SPECIFICATION')
      && document.querySelector('#living-body').textContent.includes('Requirements')
      && document.querySelector('#living-body').textContent.includes('Assumptions')
      && document.querySelector('#living-body').textContent.includes('Open questions'), null, { timeout: 15_000 });
    // Locked history: See is read-only, composer hidden, Return brings the work back.
    await page.click('#stage-list button[data-state="done"]');
    await page.waitForSelector('#locked-banner:not([hidden])');
    check(!(await page.isVisible('#thread-composer')) && await page.isVisible('#locked-section'),
      `${width}px completed See is locked with no composer`);
    await shot('see-locked');
    await page.click('#locked-return');
    await activeStage('spec', 'Send it!');
    await shot('spec');
    // Answer the coach in comments until the plan post says it is complete.
    // This is the ordinary path: no form, just the conversation.
    for (const answer of [
      'It is for my sister Maya, for her birthday. She should feel remembered and smile.',
      'The reveal way sounds right. One tap opens a hidden message with confetti.',
      'Yes, that plan looks right. Warm and simple, with big friendly words.',
      'Confirmed. Write that plan into the post, please.',
    ]) {
      const before = await page.evaluate(() => document.querySelectorAll('#thread-list .thread-entry').length);
      await page.fill('#thread-input', answer);
      await page.click('#thread-send');
      await page.waitForFunction((n) => document.querySelectorAll('#thread-list .thread-entry').length > n
        && !document.querySelector('#thread-send').disabled, before, { timeout: 30_000 });
      const body = await page.textContent('#living-body');
      if (!body.includes('not complete yet')) break;
    }
    check(!(await page.textContent('#living-body')).includes('not complete yet'), `${width}px plan completed through comments alone`);
    await shot('spec-revised');
    await noFormsOpened('Spec');

    // Spend: compare Fast and Best in the post, then authorize with Spend it!
    await page.click('#thread-advance');
    await activeStage('spend', 'Spend it!');
    await page.waitForFunction(() => document.querySelector('#spend-budget').value !== '', null, { timeout: 10_000 });
    const fastEstimate = await page.textContent('#living-estimate');
    await page.check('form[data-spend] input[name="tier"][value="best"]');
    const bestEstimate = await page.textContent('#living-estimate');
    check(bestEstimate !== fastEstimate, `${width}px Spend estimate changes between Fast and Best`);
    await page.check('form[data-spend] input[name="tier"][value="fast"]');
    check((await page.textContent('#spend-line')).includes('Spent on building and discussing so far: $0.00'), `${width}px nothing spent before Spend it!`);
    await shot('spend');
    await page.fill('#spend-budget', '0.30');
    check(!(await page.isVisible('#spend-send')), `${width}px Spend it! by the composer is the one authorization`);
    await page.click('#thread-advance');

    // Build: plan post, preview, then comment a fix and approve it in the post.
    await page.waitForFunction(() => document.querySelector('#build-status').textContent.includes('version 1 is ready'), null, { timeout: 60_000 });
    await page.frameLocator('#preview-frame').locator('button[data-check="b1"]').waitFor({ timeout: 15_000 });
    await activeStage('build', null);
    check((await page.textContent('#living-body')).includes('Build plan:'), `${width}px Build opens with the plan post`);
    await shot('build');
    await page.fill('#thread-input', 'The message shows, but it needs a confetti feeling when she taps.');
    await page.click('#thread-send');
    await page.waitForFunction(() => !document.querySelector('#fix-approve').hidden, null, { timeout: 15_000 });
    await shot('build-fix');
    await page.click('#fix-approve');
    await page.waitForFunction(() => document.querySelector('#build-status').textContent.includes('version 2 is ready'), null, { timeout: 60_000 });
    await noFormsOpened('Build');

    // Share from the Build post itself, then open the link logged out.
    await page.click('#try-good');
    await page.waitForSelector('#share-before:not([hidden])');
    await shot('share-before');
    await page.click('#share-button');
    await page.waitForSelector('#share-after:not([hidden])');
    const shareUrl = (await page.textContent('#share-url')).trim();
    check(shareUrl.startsWith(server.giftOrigin + '/g/'), `${width}px share url on the gift origin`);
    await shot('share');
    await noFormsOpened('Share');
    const stranger = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 900 } });
    const gift = await stranger.newPage();
    await gift.goto(shareUrl, { waitUntil: 'domcontentloaded' });
    await gift.waitForTimeout(1200);
    await gift.screenshot({ path: join(shots, `share-logged-out-${width}.png`), fullPage: true });
    console.log(`shot share-logged-out-${width}.png`);
    await stranger.close();

    // Debrief, below the conversation.
    const debrief = page.locator('[data-debrief]');
    if (await debrief.isVisible()) {
      if (await page.locator('#debrief-get:visible').count()) {
        await page.click('#debrief-get');
        await page.waitForSelector('#debrief-body:not([hidden])', { timeout: 30_000 });
      }
      check((await page.textContent('#debrief-summary')).trim().length > 0, `${width}px debrief has a summary`);
      await debrief.scrollIntoViewIfNeeded();
      await page.waitForTimeout(350);
      await debrief.screenshot({ path: join(shots, `debrief-${width}.png`) });
      await page.screenshot({ path: join(shots, `debrief-${width}-full.png`), fullPage: true });
      console.log(`shot debrief-${width}.png (element)`);
    } else {
      console.log(`note ${width}px debrief section not visible after share`);
    }

    // My builds, then resume with the thread intact.
    const threadBefore = await page.textContent('#thread-list');
    check(threadBefore.includes('confetti feeling'), `${width}px thread holds the fix comment before leaving`);
    await page.goto(`${base}/builds/`);
    await page.locator('#builds li').first().waitFor();
    await shot('my-builds');
    await page.locator('#builds li a', { hasText: 'Resume' }).first().click();
    await page.waitForSelector('#thread-box:not([hidden])', { timeout: 15_000 });
    await page.waitForFunction(() => document.querySelector('#thread-list').textContent.includes('confetti feeling'), null, { timeout: 15_000 });
    check(true, `${width}px resume brings the thread back intact`);
    await shot('resume');

    // The larger site: newsletter home, a past issue, study, flashcards, quiz.
    await page.goto(`${base}/learn/`);
    await page.waitForTimeout(600);
    await shot('learn');
    await page.goto(`${base}/learn/issue-03/`);
    await page.waitForTimeout(600);
    await shot('learn-issue', false);
    await page.goto(`${base}/learn/study/`);
    await page.waitForTimeout(600);
    await shot('study');
    await page.goto(`${base}/learn/issue-03/study/`);
    await page.waitForSelector('body[data-study-ready]');
    await shot('flashcards');
    await page.getByRole('button', { name: 'Switch mode' }).click();
    await page.getByRole('tab', { name: /Quiz/i }).click();
    await page.locator('#quiz-start-btn').click();
    await page.locator('#quiz-options button').first().waitFor();
    await shot('quiz');

    check(errors.length === 0, `${width}px no page errors ${errors.join(' | ')}`);
    await context.close();
  } finally {
    await browser.close();
  }
}

try {
  for (const width of [390, 1280]) await run(width);
  console.log(`visual journey ok; screenshots in ${shots}`);
} finally {
  await server.close();
}
