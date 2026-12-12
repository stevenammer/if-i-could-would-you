// The chameleon journey (Track E acceptance): a fresh project at 390px, attach
// test/fixtures/CAMO_FINAL_IMPORT.txt through the composer's Attach button, the coach
// acknowledges the garden painting game without redundant questions, the Spec post is
// populated with assumptions visible, a comment revises the post with the change
// highlighted, the Spend estimate changes between Fast and Best, authorizing opens the
// Build plan post, a comment during the build is queued and then addressed by the fix
// build, then preview and share. PROVIDER=fake, ENGINE=fake ($0). The fake coach and
// spec coach are deterministic stand-ins; what is proven here is the reader experience
// and that the attached context reaches the post, not model quality.
// Browser binary: see e2e/browser.mjs (E2E_CHROMIUM_PATH for a system/@sparticuz Chromium).
import { chromium } from 'playwright';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startDevServer } from '../dev-server.mjs';
import { goodSteps } from '../test/best-fixtures.mjs';
import { launchBrowser } from './browser.mjs';

const dir = mkdtempSync(join(tmpdir(), 'i7-e2e-chameleon-'));
const shots = process.env.E2E_SHOTS || dir;
writeFileSync(join(dir, 'script.json'), '[]');
writeFileSync(join(dir, 'engine.json'), JSON.stringify(goodSteps()));
const CAMO = fileURLToPath(new URL('../test/fixtures/CAMO_FINAL_IMPORT.txt', import.meta.url));
const port = 9900 + Math.floor(Math.random() * 90) * 2;
const server = await startDevServer({ port, log: null, env: { ...process.env, PROVIDER: 'fake', SEARCH: 'fake', ENGINE: 'fake', DATABASE: 'pglite',
  TURNSTILE_SECRET: '1x0000000000000000000000000000000AA', WORKER_SECRET: 'e2e-worker', ADMIN_TOKEN: 'e2e-admin', QUIET: '1', ENGINE_POLL_MS: '50',
  FAKE_SCRIPT: join(dir, 'script.json'), FAKE_CALL_LOG: join(dir, 'calls.log'), FAKE_ENGINE_SCRIPT: join(dir, 'engine.json') } });

const check = (cond, message) => { if (!cond) throw new Error(`chameleon: ${message}`); console.log(`ok  chameleon: ${message}`); };
const browser = await launchBrowser(chromium);
try {
  const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const noOverflow = async (where) => {
    const widths = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, inner: window.innerWidth }));
    check(widths.scroll <= widths.inner + 1, `no horizontal overflow at ${where} (${widths.scroll} <= ${widths.inner})`);
  };

  // Fresh project: an invitation post, comments, one composer. No form first.
  await page.goto(server.builderOrigin, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Build a real one' }).click();
  await page.check('input[name="adult"][value="yes"]');
  await page.check('#agree');
  await page.click('#start-button');
  await page.waitForSelector('#living-post');
  check((await page.textContent('#living-title')).trim() === 'What would you like to make?', 'See opens as an invitation post');
  check(await page.locator('#q0, #coach-input, #quest-coach-input').count() === 0, 'no legacy question/coach form exists');
  check((await page.textContent('#thread-advance')).trim() === 'Spec it!' && await page.isVisible('#export-all'), 'advance reads Spec it! and header Export all is present');
  await noOverflow('See');

  // Attach the camo import through the composer.
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('#thread-attach')]);
  await chooser.setFiles(CAMO);
  await page.waitForFunction(() => document.querySelector('#thread-list').textContent.includes('CAMO_FINAL_IMPORT.txt'), null, { timeout: 20_000 });
  check(true, 'attachment lands in the comments');
  await page.waitForFunction(() => document.querySelector('#thread-list').textContent.includes('Read what you brought'), null, { timeout: 30_000 });
  check(true, 'auto-assessment of the attachment lands live in the thread');
  await page.waitForFunction(() => document.querySelector('#thread-tally').textContent.includes('Attached: 1 of 10 files'), null, { timeout: 15_000 });
  check((await page.textContent('#thread-tally')).includes('left'), `attachment capacity visible: ${await page.textContent('#thread-tally')}`);

  // One comment in the reader's own words. The coach acknowledges and is ready,
  // without asking again what the attachment and comment already settled.
  await page.fill('#thread-input', 'Build the garden painting game from the file I attached. It is for my friend, just because. The old version had no painting and that falls flat. She should smile when she paints herself into the garden and hides from the seeker.');
  await page.click('#thread-send');
  await page.waitForFunction(() => !document.querySelector('#thread-send').disabled
    && /enough to write the specification|ready to move forward/.test(document.querySelector('#living-body').textContent), null, { timeout: 30_000 });
  const thread = await page.textContent('#thread-list');
  check(thread.includes('garden painting game'), 'reader comment in the thread');
  check(/this reply cost \$0\.\d{4}/.test(thread), 'AI reply carries its own settled cost');
  check((await page.textContent('#living-body')).includes('Established requirements'), 'post acknowledges what is established');
  check((await page.textContent('#living-body')).includes('Assumptions') && (await page.textContent('#living-body')).includes('Open questions'), 'assumptions and open questions sections always shown');
  check((await page.textContent('#thread-costs')).includes('Total settled'), 'stage and total spending visible');
  await page.screenshot({ path: join(shots, 'chameleon-see.png'), fullPage: true });

  // Spec it!: the plan post is already populated, assumptions visible, no form.
  await page.click('#thread-advance');
  await page.waitForFunction(() => document.querySelector('#living-post')?.dataset.stage === 'spec', null, { timeout: 15_000 });
  await page.waitForFunction(() => document.querySelector('#living-kicker').textContent.includes('LIVING SPECIFICATION')
    && document.querySelector('#living-body').textContent.includes('Requirements'), null, { timeout: 15_000 });
  const specBody = await page.textContent('#living-body');
  check(specBody.includes('Requirements') && specBody.includes('Assumptions') && specBody.includes('Open questions'),
    'Spec post already written from the conversation, with its sections');
  check((await page.textContent('#thread-advance')).trim() === 'Send it!', 'Spec advance reads Send it!');
  check(!(await page.isVisible('#spec-form')), 'spec editor closed, never required');
  // See is now locked history: read-only, no composer, Return restores Spec.
  await page.click('#stage-list button[data-state="done"]');
  await page.waitForSelector('#locked-banner:not([hidden])');
  check(!(await page.isVisible('#thread-composer')), 'completed See has no composer');
  await page.click('#locked-return');
  await page.waitForFunction(() => document.querySelector('#living-post')?.dataset.stage === 'spec'
    && document.querySelector('#living-post')?.dataset.locked === 'false', null, { timeout: 15_000 });
  await noOverflow('Spec');

  // Comment to revise: the AI responds and the post updates with the change highlighted.
  // The fake spec coach needs its turns to reach a revised plan; comment until it lands.
  for (let i = 0; i < 3; i++) {
    const before = await page.evaluate(() => document.querySelectorAll('#thread-list .thread-entry').length);
    await page.fill('#thread-input', [
      'Painting on the character is the heart of it. Sampling garden colors, painting body parts, patterns, undo, and poses.',
      'Yes, that is the plan. Keep the garden, the seeker, and actual painting.',
      'Confirmed. Write that plan into the post, please.',
    ][i]);
    await page.click('#thread-send');
    await page.waitForFunction((n) => document.querySelectorAll('#thread-list .thread-entry').length > n
      && !document.querySelector('#thread-send').disabled, before, { timeout: 30_000 })
;
    if (await page.evaluate(() => document.querySelector('#living-body .changed'))) break;
  }
  check(await page.evaluate(() => Boolean(document.querySelector('#living-body .changed .changed-badge'))), 'revised plan post highlights the changed lines');
  check((await page.textContent('#thread-list')).includes('Painting on the character'), 'revision comment in the thread');
  await page.screenshot({ path: join(shots, 'chameleon-spec.png'), fullPage: true });

  // Spend it!: estimate changes with Fast/Best, nothing spends before Spend it!
  await page.click('#thread-advance');
  await page.waitForFunction(() => document.querySelector('#living-post')?.dataset.stage === 'spend', null, { timeout: 15_000 });
  check((await page.textContent('#thread-advance')).trim() === 'Spend it!', 'Spend advance is the Spend it! authorization');
  await page.waitForFunction(() => document.querySelector('#spend-budget').value !== '', null, { timeout: 10_000 });
  const fastEstimate = await page.textContent('#living-estimate');
  check(fastEstimate.includes('Fast'), `Fast estimate: ${fastEstimate}`);
  await page.check('form[data-spend] input[name="tier"][value="best"]');
  const bestEstimate = await page.textContent('#living-estimate');
  check(bestEstimate !== fastEstimate && bestEstimate.includes('Best') && bestEstimate.includes('several minutes'), `Best estimate updates: ${bestEstimate}`);
  await page.check('form[data-spend] input[name="tier"][value="fast"]');
  check((await page.textContent('#spend-line')).includes('Spent on building and discussing so far: $0.00'), 'nothing spent on the build before authorization');
  await noOverflow('Spend');

  // Authorize: the Build post opens with the agent plan. Comment during the build:
  // it queues, then the fix build addresses it.
  await page.fill('#spend-budget', '0.30');
  check(!(await page.isVisible('#spend-send')), 'no second authorization button in the Spend form');
  await page.click('#thread-advance');
  await page.waitForFunction(() => document.querySelector('#living-post')?.dataset.stage === 'build', null, { timeout: 15_000 });
  check(!(await page.isVisible('#thread-advance')), 'Build has no advance button');
  await page.fill('#thread-input', 'Make the seeker a little slower so painting time feels relaxed.');
  await page.click('#thread-send');
  await page.waitForFunction(() => document.querySelector('#build-status').textContent.includes('version 1 is ready'), null, { timeout: 60_000 });
  check((await page.textContent('#living-body')).includes('Build plan:'), 'Build post shows the implementation plan');
  const afterBuild = await page.textContent('#thread-list');
  check(afterBuild.includes('Make the seeker a little slower'), 'comment during the build is in the thread, queued or as a fix request');
  await page.frameLocator('#preview-frame').locator('button[data-check="b1"]').waitFor({ timeout: 15_000 });
  check(true, 'preview playable in the Build post');
  await noOverflow('Build');

  // Address the queued comment: approve the fix in the post if it became a fix
  // request, otherwise comment again and approve. Either way a new version lands
  // and the thread records the comment as addressed.
  if (!(await page.isVisible('#fix-approve'))) {
    await page.fill('#thread-input', 'Make the seeker a little slower so painting time feels relaxed.');
    await page.click('#thread-send');
    await page.waitForFunction(() => !document.querySelector('#fix-approve').hidden, null, { timeout: 15_000 });
  }
  check(await page.isVisible('input[name="fix-tier"][value="fast"]'), 'fix tier picker on screen');
  await page.click('#fix-approve');
  await page.waitForFunction(() => document.querySelector('#build-status').textContent.includes('version 2 is ready'), null, { timeout: 60_000 });
  check(true, 'fix build landed as version 2');
  await page.waitForFunction(() => /addressed/i.test(document.querySelector('#thread-list').textContent), null, { timeout: 15_000 });
  check(true, 'queued comment recorded as addressed in the thread');
  await page.screenshot({ path: join(shots, 'chameleon-build.png'), fullPage: true });

  // Share from the post.
  await page.click('#try-good');
  await page.waitForSelector('#share-before:not([hidden])');
  await page.click('#share-button');
  await page.waitForSelector('#share-after:not([hidden])');
  const shareUrl = (await page.textContent('#share-url')).trim();
  check(shareUrl.startsWith(server.giftOrigin + '/g/'), `share url on the gift origin: ${shareUrl}`);
  check(errors.length === 0, `no page errors ${errors.join(' | ')}`);
  console.log(`chameleon journey ok; screenshots in ${shots}`);
} finally {
  await browser.close();
  await server.close();
}
