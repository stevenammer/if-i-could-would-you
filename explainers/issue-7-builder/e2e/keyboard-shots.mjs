// Keyboard-open screenshots: 390x420 visible area (phone with keyboard up),
// composer focused with text, at See/Spec/Spend/Build. Fake provider, $0.
import { chromium } from 'playwright';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startDevServer } from '../dev-server.mjs';
import { goodSteps } from '../test/best-fixtures.mjs';
import { launchBrowser } from './browser.mjs';

const dir = mkdtempSync(join(tmpdir(), 'i7-e2e-keyboard-'));
const shots = process.env.E2E_SHOTS || dir;
writeFileSync(join(dir, 'script.json'), '[]');
writeFileSync(join(dir, 'engine.json'), JSON.stringify(goodSteps()));
const port = 10100 + Math.floor(Math.random() * 90) * 2;
const server = await startDevServer({ port, log: null, env: { ...process.env, PROVIDER: 'fake', SEARCH: 'fake', ENGINE: 'fake', DATABASE: 'pglite',
  TURNSTILE_SECRET: '1x0000000000000000000000000000000AA',
  FAKE_SCRIPT: join(dir, 'script.json'), FAKE_CALL_LOG: join(dir, 'calls.log'), FAKE_ENGINE_SCRIPT: join(dir, 'engine.json') } });
const browser = await launchBrowser(chromium);
try {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(server.builderOrigin, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Build a real one' }).click();
  await page.check('input[name="adult"][value="yes"]');
  await page.check('#agree');
  await page.click('#start-button');
  await page.waitForSelector('#living-post');
  const keyboardShot = async (name) => {
    await page.setViewportSize({ width: 390, height: 420 });
    await page.fill('#thread-input', 'Typing with the keyboard open…');
    await page.focus('#thread-input');
    await page.waitForTimeout(350);
    const box = await page.evaluate(() => {
      const c = document.querySelector('#thread-composer').getBoundingClientRect();
      return { top: c.top, bottom: c.bottom, height: c.height, inner: window.innerHeight };
    });
    console.log(`keyboard ${name}: composer ${JSON.stringify(box)}`);
    if (box.bottom > box.inner + 1) throw new Error(`keyboard: composer off-screen at ${name}`);
    await page.screenshot({ path: join(shots, `${name}-390-keyboard.png`) });
    await page.fill('#thread-input', '');
    await page.setViewportSize({ width: 390, height: 844 });
  };
  await page.fill('#thread-input', 'A garden painting game for my friend, just because. She paints herself into the garden and hides from the seeker.');
  await page.click('#thread-send');
  await page.waitForFunction(() => !document.querySelector('#thread-send').disabled, null, { timeout: 30_000 });
  await keyboardShot('see');
  await page.click('#thread-advance');
  await page.waitForFunction(() => document.querySelector('#living-post')?.dataset.stage === 'spec', null, { timeout: 15_000 });
  await keyboardShot('spec');
  for (let i = 0; i < 3; i++) {
    const before = await page.evaluate(() => document.querySelectorAll('#thread-list .thread-entry').length);
    await page.fill('#thread-input', [
      'Painting on the character is the heart of it. Sampling garden colors, painting body parts, patterns, undo, and poses.',
      'Yes, that is the plan. Keep the garden, the seeker, and actual painting.',
      'Confirmed. Write that plan into the post, please.',
    ][i]);
    await page.click('#thread-send');
    await page.waitForFunction((n) => document.querySelectorAll('#thread-list .thread-entry').length > n
      && !document.querySelector('#thread-send').disabled, before, { timeout: 30_000 });
    if (await page.evaluate(() => document.querySelector('#living-body .changed'))) break;
  }
  await page.click('#thread-advance');
  await page.waitForFunction(() => document.querySelector('#living-post')?.dataset.stage === 'spend', null, { timeout: 15_000 });
  await keyboardShot('spend');
  await page.waitForFunction(() => document.querySelector('#spend-budget').value !== '', null, { timeout: 10_000 });
  await page.click('#thread-advance');
  await page.waitForFunction(() => document.querySelector('#living-post')?.dataset.stage === 'build'
    && document.querySelector('#preview-frame')?.getAttribute('src'), null, { timeout: 60_000 });
  await keyboardShot('build');
  if (errors.length) throw new Error(`keyboard: page errors ${errors.join('; ')}`);
  console.log(`keyboard-shots ok; screenshots in ${shots}`);
} finally {
  await browser.close();
  await server.close?.();
}
