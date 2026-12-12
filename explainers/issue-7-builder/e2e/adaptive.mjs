// Playwright click-through of bring-your-own-context in the reference model on
// PROVIDER=fake, ENGINE=fake ($0), in Chromium and Firefox at phone and desktop
// viewports: a long paste into the composer imports whole with a privacy flag
// (held back from the AI until confirmed, then auto-assessed), a file attached
// through the composer, a chat export pick, an unknown file type, a plan brought
// back from another AI, the visible trim on a huge paste, the assessment
// (automatic on import; the manual re-check when offered), the See coach starting
// from what was brought (one composer turn), header Export all, the Spec post
// starting from the imported plan (Edit specification shows the same plan), and
// the prep line on Spend. No legacy import panel, paste box, coach box or skin
// toggle is driven. Screenshots go to E2E_SHOTS if set.
// E2E_ONLY=chromium|firefox runs just that browser. Browser binary: see e2e/browser.mjs.
import { chromium, firefox } from 'playwright';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { unzipSync } from 'fflate';
import { startDevServer } from '../dev-server.mjs';
import { goodSteps } from '../test/best-fixtures.mjs';
import { docx, chatgptExport } from '../test/helpers/import-fixtures.mjs';
import { SPEC } from '../test/helpers.mjs';
import { launchBrowser } from './browser.mjs';

const dir = mkdtempSync(join(tmpdir(), 'i7-e2e-adaptive-'));
const shots = process.env.E2E_SHOTS || dir;
writeFileSync(join(dir, 'script.json'), '[]');
writeFileSync(join(dir, 'engine.json'), JSON.stringify(goodSteps()));
const files = {
  docx: join(dir, 'brief.docx'), chat: join(dir, 'conversations.json'), xyz: join(dir, 'thing.xyz'), plan: join(dir, 'plan-from-claude.md'),
};
// A brief that already answers most of the guide, the way a reader who brainstormed elsewhere would bring it.
writeFileSync(files.docx, docx(['occurrence: last Tuesday the card came two days late', 'problem: birthday cards arrive late', 'chair: the post office is slow',
  'depends: the mail', 'have: unavailable', 'pay_for: unavailable', 'free: unavailable', 'setting: unavailable', 'priority: on time beats fancy',
  'frontline: me, on her birthday', 'skeptic: my sister, who hates apps', 'strongest: it shows up on the day', 'first_test: send one to myself',
  'stop: if she never opens it', 'owner: me', 'informed: nobody else', 'risk: low', 'reversible: yes, delete the link', 'out_scope: printing',
  'impact: 2', 'repeat: 1', 'control: 4', 'evidence: 2', 'approach: build']));
writeFileSync(files.chat, JSON.stringify(chatgptExport()));
writeFileSync(files.xyz, new Uint8Array([0, 1, 2, 3, 0, 9]));
writeFileSync(files.plan, `## Review\nLooks good.\n\n## Plan\n\`\`\`json\n${JSON.stringify(SPEC)}\n\`\`\`\n`);

const port = 9500 + Math.floor(Math.random() * 100) * 2;
const server = await startDevServer({ port, log: null, env: { ...process.env, PROVIDER: 'fake', SEARCH: 'fake', ENGINE: 'fake', DATABASE: 'pglite',
  TURNSTILE_SECRET: '1x0000000000000000000000000000000AA', WORKER_SECRET: 'e2e-worker', ADMIN_TOKEN: 'e2e-admin', QUIET: '1', ENGINE_POLL_MS: '50',
  FAKE_SCRIPT: join(dir, 'script.json'), FAKE_CALL_LOG: join(dir, 'calls.log'), FAKE_ENGINE_SCRIPT: join(dir, 'engine.json') } });
const calls = () => { try { return readFileSync(join(dir, 'calls.log'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
async function waitForCalls(pred, what, timeout = 30_000) {
  const started = Date.now();
  while (!pred(calls())) {
    if (Date.now() - started > timeout) throw new Error(`timed out waiting for ${what}; calls: ${calls().map((c) => c.call).join(',')}`);
    await new Promise((r) => setTimeout(r, 250));
  }
}
let label = '';
const check = (cond, message) => { if (!cond) throw new Error(`${label}: ${message}`); console.log(`ok  ${label}: ${message}`); };

async function run(browserType, viewport) {
  label = `${browserType.name()} ${viewport.name}`;
  const browser = await launchBrowser(browserType);
  try {
    const context = await browser.newContext({ acceptDownloads: true, viewport: viewport.size });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    if (process.env.E2E_DEBUG) { page.on('response', (r) => console.log('resp', r.status(), r.request().method(), r.url())); page.on('console', (m) => console.log('console', m.text())); }
    const noOverflow = async (where) => {
      if (viewport.name !== 'phone') return;
      const widths = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, inner: window.innerWidth }));
      check(widths.scroll <= widths.inner + 1, `no horizontal overflow at ${where} (${widths.scroll} <= ${widths.inner})`);
    };
    const tally = async (n) => page.waitForFunction((count) =>
      document.querySelector('#thread-tally').textContent.includes(`Attached: ${count} of 10 files`), n, { timeout: 20_000 });
    const pasteIntoComposer = async (text) => {
      await page.evaluate((t) => {
        const event = new Event('paste', { bubbles: true, cancelable: true });
        Object.defineProperty(event, 'clipboardData', { value: { files: [], getData: () => t } });
        document.querySelector('#thread-input').dispatchEvent(event);
      }, text);
    };
    await page.goto(server.builderOrigin, { waitUntil: 'domcontentloaded' });
    check(await page.getAttribute('html', 'data-skin') === 'forum', 'the one skin');
    check(await page.locator('button[data-skin-toggle]').count() === 0, 'no skin toggle');
    await page.getByRole('button', { name: 'Build a real one' }).click();
    await page.check('input[name="adult"][value="yes"]');
    await page.check('#agree');
    await page.click('#start-button');
    await page.waitForFunction(() => document.querySelector('#living-post')?.dataset.stage === 'see', null, { timeout: 15_000 });
    check(await page.isVisible('#living-post') && await page.isVisible('#thread-attach'), 'living post with Attach is primary on See');
    check(await page.isVisible('#export-all'), 'header Export all is present');
    check(await page.locator('[data-imports], [data-export], #import-paste-box, #import-text').count() === 0,
      'no legacy import panel or paste box');
    check((await page.textContent('#thread-advance')).trim() === 'Spec it!', 'advance reads Spec it!');

    // ---- long paste with a password: imports whole, flagged, held back from the AI, then confirmed and auto-assessed
    const callsBefore = calls().length;
    const flaggedPaste = ['baseline: three of five cards were late', 'better: the card shows up on the day',
      'assume: she checks her phone every morning', 'my password: hunter22',
      ...Array.from({ length: 60 }, (_, i) => `note ${i}: the reveal should feel warm and simple, with big friendly words`)].join('\n');
    check(flaggedPaste.length > 2000, 'paste is longer than the composer cap, so it imports whole');
    await pasteIntoComposer(flaggedPaste);
    await page.waitForSelector('[data-import-flag]', { timeout: 15_000 });
    check((await page.textContent('[data-import-flag]')).includes('hunt****')
      && !(await page.textContent('body')).includes('hunter22'), 'flag shows only a masked excerpt');
    check(await page.isVisible('[data-import-confirm]'), 'confirm button on the flagged import');
    await page.waitForFunction(() => document.querySelector('#thread-context').textContent.includes('Not yet read'), null, { timeout: 15_000 });
    check((await page.textContent('#thread-context')).includes('looks private'), 'thread says the flagged import has not been read yet');
    check(calls().length === callsBefore, 'privacy-flagged import never assessed before confirm');
    await page.click('[data-import-confirm]');
    await page.waitForSelector('[data-import-confirm]', { state: 'detached' });
    check(true, 'confirmed');
    await waitForCalls((c) => c.slice(callsBefore).some((x) => x.call === 'import_assess'), 'auto-assessment after confirm');
    check(true, 'confirming triggers the automatic assessment');
    await page.waitForFunction(() => document.querySelector('#thread-list').textContent.includes('Read what you brought'), null, { timeout: 30_000 });
    check(true, 'assessment lands in the thread live, without a reload');
    await tally(1);

    // ---- a Word file through Attach, a chat export with a pick, and a file type we can't read
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('#thread-attach')]);
    await chooser.setFiles(files.docx);
    await tally(2);
    check((await page.textContent('#thread-list')).includes('brief.docx'), 'docx brought in under its file name');
    await page.setInputFiles('#import-file', files.chat);
    await page.waitForSelector('#import-pick:not([hidden])');
    check(await page.locator('#import-pick-list input').count() === 2, 'chat export offers its conversations');
    await page.locator('#import-pick-list input').first().check();
    await page.click('#import-pick-go');
    await tally(3).catch(async (e) => { throw new Error(`pick: ${await page.textContent('#import-error')} / ${await page.textContent('#import-status')}`); });
    await page.waitForFunction(() => document.querySelector('#thread-list').textContent.includes('conversations.json · chat'),
      null, { timeout: 15_000 });
    check((await page.textContent('#import-status')).includes('Brought in 1 conversation, in See it!.')
      || (await page.textContent('#thread-list')).includes('conversations.json'), 'picked conversation brought in');
    await page.setInputFiles('#import-file', files.xyz);
    await page.waitForSelector('#import-error:not([hidden])');
    check((await page.textContent('#import-error')) === "We can't read .xyz files yet. Paste the text or save it as PDF or a doc.",
      'unknown type gets the plain answer');

    // ---- a plan from another AI (the round trip's way back in), then a huge paste that gets trimmed visibly
    await page.setInputFiles('#import-file', files.plan);
    await tally(4);
    check((await page.textContent('#thread-list')).includes('plan-from-claude.md · spec'), 'plan file recognized as a spec');
    await pasteIntoComposer('n'.repeat(102_400));
    await page.waitForSelector('[data-import-trimmed]', { timeout: 20_000 });
    check(/We kept the first \d+ KB of this one\. The rest didn't fit\.$/.test((await page.textContent('[data-import-trimmed]')).trim()),
      `trim shown: ${await page.textContent('[data-import-trimmed]')}`);
    await waitForCalls((c) => c.slice(callsBefore).filter((x) => x.call === 'import_assess').length >= 3, 'auto-assessment of later imports');
    check(calls().slice(callsBefore).every((c) => c.call === 'import_assess'), 'the only model calls while bringing text in are the assessments');
    await page.waitForFunction(() => document.querySelector('#thread-context').textContent.includes('Read and checked'), null, { timeout: 30_000 });
    check(!/packet|silently cut/.test(await page.textContent('#thread-context')),
      `context line is plain or absent: ${await page.textContent('#thread-context')}`);
    await tally(5);
    check((await page.textContent('#thread-summary')).includes('5/10 files'), 'composer summary carries attached capacity');
    await noOverflow('See with imports');
    await page.screenshot({ path: join(shots, `adaptive-imports-${browserType.name()}-${viewport.name}.png`), fullPage: true });

    // ---- the manual re-check, when the composer offers one
    await page.waitForFunction(() => !document.querySelector('#import-assess').hidden
      || document.querySelector('#thread-context').textContent.includes('Read and checked'), null, { timeout: 15_000 });
    if (await page.isVisible('#import-assess')) {
      const assessBefore = calls().filter((c) => c.call === 'import_assess').length;
      await page.click('#import-assess');
      await page.waitForFunction(() => document.querySelector('#import-status').textContent.includes('Done. The post above'),
        null, { timeout: 20_000 });
      check(true, `manual re-check summary: ${await page.textContent('#import-status')}`);
      check(calls().filter((c) => c.call === 'import_assess').length === assessBefore + 1, 'one import_assess call for the manual re-check');
    } else {
      check(true, 'assessment already current, no manual re-check offered');
    }

    // ---- the See coach starts from what was brought: one composer turn
    await page.fill('#thread-input', 'It is for my sister Maya, and better means she opens it on the day and smiles.');
    await page.click('#thread-send');
    await page.waitForFunction(() => !document.querySelector('#thread-send').disabled
      && document.querySelector('#thread-list').textContent.includes('this reply cost'), null, { timeout: 30_000 });
    const seeBody = await page.textContent('#living-body');
    check(seeBody.includes('Established requirements') && seeBody.includes('Assumptions') && seeBody.includes('Open questions'),
      'See post shows what the imports established, assumed and left open');
    check(/enough to write the specification|ready to move forward/.test(seeBody),
      'coach is ready from the brought context in one turn');

    // ---- header Export all, free, attachments included
    const spentBefore = calls().length;
    const [zipDl] = await Promise.all([page.waitForEvent('download'), page.click('#export-all')]);
    check(zipDl.suggestedFilename().endsWith('.zip'), 'Export all downloads a zip');
    const zip = unzipSync(new Uint8Array(readFileSync(await zipDl.path())));
    const names = Object.keys(zip);
    check(['see.md', 'thread.md', 'context.md', 'turns.md', 'budget.json', 'CONTINUE_IN_ANOTHER_AI.md'].every((n) => names.includes(n)),
      `zip export: ${names.join(', ')}`);
    check(names.some((n) => n.startsWith('imports/')), 'export includes what was attached');
    const all = names.map((n) => Buffer.from(zip[n]).toString('utf8')).join('\n');
    check(!all.includes('hunter22'), 'flagged value never in the export');
    check(Buffer.from(zip['see.md']).toString('utf8').includes('## What you brought'), 'see.md lists what was brought');
    check(Buffer.from(zip['thread.md']).toString('utf8').includes('Established'), 'thread.md carries the structured sections');
    check(calls().length === spentBefore, 'export made no model call');

    // ---- Spec post starts from the plan that came back, then the Spend post shows the prep cost
    await page.click('#thread-advance');
    await page.waitForFunction(() => document.querySelector('#living-post')?.dataset.stage === 'spec', null, { timeout: 15_000 });
    check((await page.textContent('#thread-advance')).trim() === 'Send it!', 'Spec advance reads Send it!');
    check((await page.textContent('#living-title')).includes(SPEC.title), 'Spec post starts from the imported plan');
    await page.click('.edit-spec');
    await page.waitForSelector('#spec-edit-panel:not([hidden])');
    check(await page.inputValue('#spec-title-input') === SPEC.title, 'Edit specification holds the same plan');
    await noOverflow('Spec');
    await page.click('#thread-advance');
    await page.waitForFunction(() => document.querySelector('#living-post')?.dataset.stage === 'spend', null, { timeout: 15_000 });
    check((await page.textContent('#thread-advance')).trim() === 'Spend it!', 'Spend advance is the Spend it! authorization');
    await page.waitForSelector('#living-slot [data-prep]:not([hidden])');
    const prep = await page.textContent('[data-prep]');
    check(/^Getting ready cost \$0\.\d{2,4}\. \$4\.\d\d is yours to build with\.$/.test(prep), `prep line: ${prep}`);
    check(await page.isVisible('#living-estimate'), 'Spend post estimate visible');
    await page.screenshot({ path: join(shots, `adaptive-spend-${browserType.name()}-${viewport.name}.png`), fullPage: true });
    check(errors.length === 0, `no page errors ${errors.join(' | ')}`);
  } finally { await browser.close(); }
}

const desktop = { name: 'desktop', size: { width: 1280, height: 800 } };
const phone = { name: 'phone', size: { width: 390, height: 844 } };
const runs = [[chromium, phone], [firefox, desktop], [chromium, desktop], [firefox, phone]];
try {
  for (const [browserType, viewport] of runs) {
    if (process.env.E2E_ONLY && process.env.E2E_ONLY !== browserType.name()) continue;
    await run(browserType, viewport);
  }
  console.log(`all adaptive runs ok; screenshots in ${shots}`);
} finally { await server.close(); }
