// Playwright check of the learning loop (CONTRACT L1) on the fake provider ($0), Chromium:
// /learn and an issue page, a Study round (Show answer, then Good) that survives a reload, the quiz, /play/sample,
// ?start=see through the gates into See with the first coach tip, Skip and "Show the tips again", and My builds.
import { chromium, firefox } from 'playwright';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startDevServer } from '../dev-server.mjs';
import { launchBrowser } from './browser.mjs';

const dir = mkdtempSync(join(tmpdir(), 'i7-learn-e2e-'));
writeFileSync(join(dir, 'script.json'), '[]');
let port = 9700 + Math.floor(Math.random() * 200) * 2;
const startOn = (p) => startDevServer({ port: p, log: null, env: { ...process.env, PROVIDER: 'fake', DATABASE: 'pglite', TURNSTILE_SECRET: '1x0000000000000000000000000000000AA',
  WORKER_SECRET: 'e2e-worker', ADMIN_TOKEN: 'e2e-admin', FAKE_SCRIPT: join(dir, 'script.json'), FAKE_CALL_LOG: join(dir, 'calls.log'), QUIET: '1' } });
let server;
for (let tries = 0; ; tries++) {
  try { server = await startOn(port); break; } catch (error) { if (error?.code !== 'EADDRINUSE' || tries >= 10) throw error; port += 2; }
}
const base = server.builderOrigin;
const check = (ok, what) => { if (!ok) throw new Error(`failed: ${what}`); };

const browser = await launchBrowser(chromium);
try {
  const context = await browser.newContext();
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // Chromium warns about the gift CSP's webrtc directive; that line predates L1.
  page.on('console', (m) => { if (m.type() === 'error' && !/directive 'webrtc'/.test(m.text())) errors.push(m.text()); });

  // Read
  await page.goto(`${base}/learn/`);
  check(await page.locator('a[href="/play/sample"]').count() > 0, '/learn links to the free gift');
  for (const label of ['Read', 'Study', 'Create', 'My builds']) check(await page.locator('nav.site-nav a', { hasText: label }).count() === 1, `nav ${label}`);
  await page.goto(`${base}/learn/issue-03/`);
  check((await page.locator('h1').textContent()).length > 0, 'issue title');
  check(await page.locator('img[src^="/learn/art/issue-03/"]').count() > 0, 'art served from this site');
  check(await page.locator('.lesson-mark').count() >= 3, 'lesson anchors');
  // Every image on every issue page really loads, in Chromium and Firefox.
  for (const type of [chromium, firefox].filter((t) => !process.env.E2E_ONLY || process.env.E2E_ONLY === t.name())) {
    const b = type === chromium ? browser : await launchBrowser(firefox);
    try {
      const p = await (type === chromium ? context : await b.newContext()).newPage();
      for (let n = 1; n <= 6; n++) {
        await p.goto(`${base}/learn/issue-0${n}/`, { waitUntil: 'load' });
        const bad = await p.evaluate(() => [...document.images].filter((img) => !img.complete || img.naturalWidth === 0).map((img) => img.src));
        check(bad.length === 0, `${type.name()} issue ${n} images load: ${bad.join(', ')}`);
      }
      if (type === chromium) await p.close();
    } finally { if (type !== chromium) await b.close(); }
  }

  // Study: open, Show answer, then Good, with no network request after the page itself. The rating sticks after a reload.
  const requests = [];
  const onRequest = (r) => requests.push(r.url());
  page.on('request', onRequest);
  await page.goto(`${base}/learn/issue-03/study/`);
  await page.waitForSelector('body[data-study-ready]');
  await page.getByRole('button', { name: 'Show answer' }).click();
  await page.getByRole('button', { name: 'Good' }).waitFor({ state: 'visible' });
  check(await page.getByRole('button', { name: 'Hard' }).count() === 0, 'no Hard button');
  await page.getByRole('button', { name: 'Good' }).click();
  const saved = await page.evaluate(() => Object.values(JSON.parse(localStorage.getItem('i7_learn_fsrs') || '{}')).filter((c) => c.reps > 0).length);
  check(saved === 1, `one card rated (${saved})`);
  await page.reload();
  await page.waitForSelector('body[data-study-ready]');
  check(await page.evaluate(() => Object.values(JSON.parse(localStorage.getItem('i7_learn_fsrs') || '{}')).filter((c) => c.reps > 0).length) === 1, 'rating survives reload');
  page.off('request', onRequest);
  const extra = requests.filter((u) => !/\/learn\/issue-03\/study\/$|\.(css|mjs)$|favicon/.test(u));
  check(extra.length === 0, `study makes no network requests: ${extra.join(', ')}`);

  // Quiz
  await page.getByRole('button', { name: 'Switch mode' }).click();
  await page.getByRole('tab', { name: /Quiz/i }).click();
  check(await page.locator('#quiz-topic-chips button').count() === 0, 'no chips on an issue page: the page is the selector');
  await page.locator('#quiz-start-btn').click();
  await page.locator('#quiz-options button').first().click();
  check(await page.locator('#quiz-feedback').isVisible(), 'quiz feedback shows');

  // The free gift, no session
  await page.goto(`${base}/play/sample`);
  check(new URL(page.url()).origin === server.builderOrigin, 'play stays on the builder origin');
  const giftFrame = page.frames().find((f) => f.url().startsWith(server.giftOrigin));
  check(Boolean(giftFrame), 'a frame from the gift origin');
  await giftFrame.locator('button, [data-check]').first().waitFor({ state: 'visible', timeout: 10_000 });
  check((await page.locator('iframe[data-gift]').getAttribute('src')) === `${server.giftOrigin}/raw/play/sample`, 'gift loads from the gift origin');
  await page.frameLocator('iframe[data-gift]').getByRole('button').first().click();
  check(await page.getByRole('link', { name: 'Make one yourself' }).isVisible(), 'make one yourself visible');
  check(await page.locator('iframe[data-gift]').getAttribute('sandbox') === 'allow-scripts', 'gift sandboxed');
  check(await page.locator(`a[href="${base}/?start=see"]`).count() === 1, 'make one yourself');

  // The plain start page and ?start=see both show "Skip to the site".
  await page.goto(base);
  await page.waitForSelector('[data-step="start"]:not([hidden])');
  check(await page.getByRole('link', { name: 'Skip to the site' }).isVisible(), 'skip to the site on the start page');
  // ?start=see: gates first, then See, with the first tip on the real control.
  await page.goto(`${base}/?start=see`);
  check(await page.getByRole('link', { name: 'Skip to the site' }).isVisible(), 'skip to the site on ?start=see');
  await page.locator('#disclosures').waitFor({ state: 'visible' });
  await page.getByLabel('Yes').check();
  await page.locator('#agree').check();
  await page.getByRole('button', { name: "Let's make something" }).click();
  await page.waitForSelector('[data-step="see"]:not([hidden])');
  const tip = page.locator('[data-coach-tip][data-coach-step="see-idea"]');
  await tip.waitFor({ state: 'visible' });
  check(['dialog', 'tooltip'].includes(await tip.getAttribute('role')), 'tip role');
  check(await tip.getByRole('button', { name: 'Skip' }).count() === 1, 'tip has Skip');
  await page.waitForTimeout(700);
  check(await page.evaluate(() => Boolean(document.activeElement?.closest('[data-coach-tip]'))), `focus moves into the tip (${await page.evaluate(() => document.activeElement?.id || document.activeElement?.tagName)})`);
  await page.locator('#thread-input').click();
  await page.locator('#thread-input').pressSequentially('a birthday page for my sister Maya', { delay: 20 });
  await tip.waitFor({ state: 'hidden' });
  check(await page.evaluate(() => JSON.parse(localStorage.getItem('i7_coach')).index >= 1), 'typing finished tip 1');
  await page.locator('[data-coach-tip][data-coach-step="see-context"]').waitFor({ state: 'visible' });
  check(await page.evaluate(() => document.activeElement?.id) === 'thread-input', 'typing kept focus in the composer');
  await page.keyboard.press('Escape');
  await page.locator('[data-coach-tip][data-coach-step="see-context"]').waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: 'Show the tips again' }).click();
  await page.locator('[data-coach-tip][data-coach-step="see-idea"]').waitFor({ state: 'visible' });
  await page.locator('[data-coach-skip]').click();
  await page.locator('[data-coach-tip]').waitFor({ state: 'detached' });
  await page.reload();
  await page.waitForTimeout(900);
  check(await page.locator('[data-coach-tip]').count() === 0, 'skip sticks after reload');

  // A fresh reader: fill the first field and press Tab. The tip moves on even when Tab scrolls the page, and a reload
  // resumes at that tip, not from the start.
  const fresh = await (await browser.newContext()).newPage();
  await fresh.goto(`${base}/?start=see`);
  await fresh.locator('#disclosures').waitFor({ state: 'visible' });
  await fresh.getByLabel('Yes').check();
  await fresh.locator('#agree').check();
  await fresh.getByRole('button', { name: "Let's make something" }).click();
  await fresh.waitForSelector('[data-step="see"]:not([hidden])');
  const tipText = async () => { const t = fresh.locator('[data-coach-tip]:visible').first(); return (await t.count()) ? (await t.innerText()).replace(/\s+/g, ' ').trim() : ''; };
  await fresh.locator('[data-coach-tip]').first().waitFor({ state: 'visible' });
  const firstTip = await tipText();
  await fresh.locator('[data-coach="see-idea"]').fill('A little star game for my brother Sam on his birthday');
  await fresh.keyboard.press('Tab');
  await fresh.waitForFunction((t) => { const e = [...document.querySelectorAll('[data-coach-tip]')].find((x) => x.getClientRects().length); return e && e.innerText.replace(/\s+/g, ' ').trim() !== t; }, firstTip, { timeout: 10_000 });
  const secondTip = await tipText();
  await fresh.reload();
  await fresh.waitForSelector('[data-step="see"]:not([hidden])');
  await fresh.locator('[data-coach-tip]:visible').first().waitFor({ timeout: 10_000 });
  check((await tipText()) === secondTip, 'a reload resumes at the second tip');
  await fresh.close();

  // My builds: the project just started is listed, Resume goes back to it.
  await page.goto(`${base}/builds/`);
  await page.locator('#builds li').first().waitFor();
  check(await page.locator('#builds li').count() === 1, 'one build');
  const resume = await page.locator('#builds li a', { hasText: 'Resume' }).getAttribute('href');
  check(/^\/#project=[0-9a-f-]{36}$/.test(resume), 'resume link');
  await page.locator('#builds li a', { hasText: 'Resume' }).click();
  await page.waitForSelector('[data-step="see"]:not([hidden])', { timeout: 10_000 });
  check(await page.locator('#q0').inputValue() !== null, 'resumed at See');
  // Someone else can't open it.
  const stranger = await (await browser.newContext()).newPage();
  await stranger.goto(`${base}${resume}`);
  await stranger.waitForTimeout(1200);
  check(await stranger.locator('[data-step="see"]:not([hidden])').count() === 0, 'a stranger cannot open it');
  await stranger.close();

  // A refresh during Spec comes back to Spec, conversation and draft plan intact, with one line. Nothing is re-sent.
  await page.click('#see-more summary');
  await page.fill('#q0', 'my sister Maya');
  await page.getByRole('button', { name: 'Next' }).click();
  await page.fill('#q1', 'her birthday');
  await page.getByRole('button', { name: 'Next' }).click();
  await page.fill('#q2', 'a little reveal with a message');
  await page.getByRole('button', { name: 'On to the plan' }).click();
  await page.waitForSelector('[data-step="spec"]:not([hidden])');
  check(await page.locator('#spec-restored').isHidden(), 'no restore line on the way in');
  const turnPosts = [];
  page.on('request', (r) => { if (r.method() === 'POST' && r.url().includes('/thread/comment')) turnPosts.push(r.url()); });
  await page.fill('#thread-input', 'a birthday reveal for my sister');
  await page.click('#thread-send');
  await page.waitForFunction(() => document.querySelector('#thread-send').disabled);
  check(turnPosts.length === 1, 'one coach turn sent');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-step="spec"]:not([hidden])');
  check((await page.locator('#spec-restored').textContent()) === "You're back where you left off.", 'restore line');
  await page.locator('#spec-restored').waitFor({ state: 'visible' });
  await page.waitForFunction(() => document.querySelector('#thread-list').textContent.includes('Nice idea'), null, { timeout: 20_000 });
  check(turnPosts.length === 1, 'the coach turn is not sent again after a reload');
  // Plan edits and unsent composer words from the last moment before a refresh come back too.
  await page.click('#spec-more summary');
  await page.fill('#spec-title-input', 'Kept through a refresh');
  await page.fill('#thread-input', 'not sent yet');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-step="spec"]:not([hidden])');
  await page.waitForFunction(() => document.querySelector('#spec-title-input').value === 'Kept through a refresh');
  check(await page.inputValue('#thread-input') === 'not sent yet', 'unsent composer words come back');
  check((await page.textContent('#thread-list')).includes('Nice idea'), 'conversation intact in the comments');
  check(turnPosts.length === 1, 'nothing re-sent');
  await page.waitForTimeout(900);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('#spec-title-input').value === 'Kept through a refresh');
  // The Start page doesn't flash while a resume link finds its project.
  check(await page.locator('[data-step="start"]').isHidden(), 'no Start flash on reload');
  // A complete plan doesn't move a refresh on to Spend: the reader hasn't chosen to go on.
  await page.click('#spec-more summary');
  await page.getByRole('button', { name: /A surprise reveal/ }).click();
  await page.waitForFunction(() => document.querySelector('#behaviors .b-then')?.value);
  await page.waitForTimeout(1200);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-step="spec"]:not([hidden])');
  check(await page.locator('[data-step="send"]:not([hidden])').count() === 0 && await page.locator('[data-step="see"]:not([hidden])').count() === 0, 'a complete plan still reloads onto Spec');
  check((await page.locator('#spec-restored').textContent()) === "You're back where you left off.", 'restore line with a complete plan');
  // A fresh browser (cookies only, nothing remembered) on the plain site opens the Spend post for a
  // complete plan; a link to the project opens it at its own stage (Spend for a complete plan).
  const projectId = /#project=([0-9a-f-]{36})/.exec(page.url())[1];
  const cookies = (await page.context().storageState()).cookies;
  const freshCtx = await browser.newContext(); await freshCtx.addCookies(cookies);
  const fresh2 = await freshCtx.newPage();
  await fresh2.goto(`${base}/`);
  await fresh2.locator('[data-step="send"]').waitFor({ state: 'visible', timeout: 8000 });
  check(await fresh2.locator('[data-step="spec"]:not([hidden])').count() === 0, 'a plain load of a complete plan shows the Spend post');
  const linked = await freshCtx.newPage();
  await linked.goto(`${base}/#project=${projectId}`);
  await linked.locator('[data-step="send"]').waitFor({ state: 'visible', timeout: 8000 });
  check(await linked.locator('[data-step="spec"]:not([hidden])').count() === 0, 'a project link opens at its own stage');
  await freshCtx.close();

  check(errors.length === 0, `no page errors: ${errors.join(' | ')}`);
  console.log('learn e2e: ok');
} finally {
  await browser.close();
  await server.close();
}
