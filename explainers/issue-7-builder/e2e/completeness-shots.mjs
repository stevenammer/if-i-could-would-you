// Screenshot-completeness shots (fake provider/engine, $0): the surfaces the
// visual/discuss/keyboard suites do not name explicitly — first-response
// Established/Assumptions/Open questions in the viewport (not only full-page),
// the single composer, and locked Spec/Spend history (visual covers locked
// See). Screenshots land in E2E_SHOTS, named <name>-<width>.png (+ -full).
import { chromium } from 'playwright';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startDevServer } from '../dev-server.mjs';
import { goodSteps } from '../test/best-fixtures.mjs';
import { launchBrowser } from './browser.mjs';

const dir = mkdtempSync(join(tmpdir(), 'i7-e2e-completeness-'));
const shots = process.env.E2E_SHOTS || dir;
mkdirSync(shots, { recursive: true });
writeFileSync(join(dir, 'script.json'), '[]');
writeFileSync(join(dir, 'engine.json'), JSON.stringify(goodSteps()));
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
const check = (cond, message) => { if (!cond) throw new Error(`completeness: ${message}`); console.log(`ok  completeness: ${message}`); };

async function run(width) {
  const browser = await launchBrowser(chromium);
  try {
    const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 900 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const shot = async (name) => {
      await page.waitForTimeout(350);
      await page.screenshot({ path: join(shots, `${name}-${width}.png`), fullPage: false });
      await page.screenshot({ path: join(shots, `${name}-${width}-full.png`), fullPage: true });
      console.log(`shot ${name}-${width}.png (+full)`);
    };
    const oneComposer = async (stage) => {
      const counts = await page.evaluate(() => {
        const visible = (el) => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden';
        return {
          composers: [...document.querySelectorAll('#thread-composer')].filter(visible).length,
          inputs: [...document.querySelectorAll('#thread-input')].filter(visible).length,
          textareas: [...document.querySelectorAll('textarea')].filter(visible).length,
        };
      });
      check(counts.composers === 1 && counts.inputs === 1,
        `${width}px ${stage}: exactly one visible composer/input ${JSON.stringify(counts)}`);
      return counts;
    };

    await page.goto(base, { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Build a real one' }).click();
    await page.check('input[name="adult"][value="yes"]');
    await page.check('#agree');
    await page.click('#start-button');
    await page.waitForSelector('#living-post:visible');
    await oneComposer('see-empty');

    // First response: Established / Assumptions / Open questions, in viewport.
    await page.fill('#thread-input', 'A birthday page for my sister Maya. Her cards always arrive late, so this one should open on the day and make her smile.');
    await page.click('#thread-send');
    await page.waitForFunction(() => document.querySelectorAll('#thread-list .thread-entry').length >= 2
      && !document.querySelector('#thread-send').disabled, null, { timeout: 30_000 });
    await page.waitForFunction(() => {
      const body = document.querySelector('#living-body')?.textContent || '';
      return body.includes('Established') && body.includes('Assumptions') && body.includes('Open questions');
    }, null, { timeout: 15_000 });
    check(true, `${width}px first response carries Established/Assumptions/Open questions`);
    await page.evaluate(() => {
      const els = [...document.querySelectorAll('#living-body *')];
      const target = els.find((el) => el.children.length === 0 && /assumptions/i.test(el.textContent))
        || els.find((el) => /assumptions/i.test(el.textContent));
      target?.scrollIntoView({ block: 'center' });
    });
    await shot('first-response');
    await page.evaluate(() => window.scrollTo(0, 0));
    await oneComposer('see');
    await shot('single-composer');

    // Spec, complete it through comments (same answers as e2e/visual.mjs).
    await page.click('#thread-advance');
    await page.waitForFunction(() => document.querySelector('#living-post')?.dataset.stage === 'spec'
      && document.querySelector('#living-post')?.dataset.locked === 'false', null, { timeout: 15_000 });
    await oneComposer('spec');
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
      if (!(await page.textContent('#living-body')).includes('not complete yet')) break;
    }

    // Spend: locked Spec history from here.
    await page.click('#thread-advance');
    await page.waitForFunction(() => document.querySelector('#living-post')?.dataset.stage === 'spend'
      && document.querySelector('#living-post')?.dataset.locked === 'false', null, { timeout: 15_000 });
    await oneComposer('spend');
    await page.click('#stage-list button[aria-label^="Spec it! Locked"]');
    await page.waitForSelector('#locked-banner:not([hidden])');
    check(!(await page.isVisible('#thread-composer')), `${width}px completed Spec is locked with no composer`);
    await page.evaluate(() => window.scrollTo(0, 0));
    await shot('spec-locked');
    await page.click('#locked-return');
    await page.waitForFunction(() => document.querySelector('#living-post')?.dataset.stage === 'spend'
      && document.querySelector('#living-post')?.dataset.locked === 'false', null, { timeout: 15_000 });

    // Build: locked Spend history from here.
    await page.waitForFunction(() => document.querySelector('#spend-budget').value !== '', null, { timeout: 10_000 });
    await page.fill('#spend-budget', '0.30');
    await page.click('#thread-advance');
    await page.waitForFunction(() => document.querySelector('#build-status').textContent.includes('version 1 is ready'), null, { timeout: 60_000 });
    await oneComposer('build');
    await page.click('#stage-list button[aria-label^="Spend it! Locked"]');
    await page.waitForSelector('#locked-banner:not([hidden])');
    check(!(await page.isVisible('#thread-composer')), `${width}px completed Spend is locked with no composer`);
    await page.evaluate(() => window.scrollTo(0, 0));
    await shot('spend-locked');
    await page.click('#locked-return');

    check(errors.length === 0, `${width}px no page errors ${errors.join(' | ')}`);
    await context.close();
  } finally {
    await browser.close();
  }
}

try {
  for (const width of [390, 1280]) await run(width);
  console.log(`completeness-shots ok; screenshots in ${shots}`);
} finally {
  await server.close();
}
