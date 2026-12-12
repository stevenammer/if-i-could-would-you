// Playwright click-through of bring-your-own-context on PROVIDER=fake, ENGINE=fake ($0), in Chromium and
// Firefox, each in the forum and terminal skins (the Chromium/forum run is at 390px, the rest desktop):
// paste with a privacy flag (held back from the AI until confirmed, then auto-assessed), a file, a chat
// export pick, an unknown file type, a plan brought back from another AI, the visible trim, the assessment
// (automatic on import; the manual re-check after a delete), the See coach starting from what was brought
// (one turn, because the imports settled most of it), export (zip and md), the Spec starting from the
// imported plan, and the prep line on Send. Screenshots go to E2E_SHOTS if set.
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

async function run(browserType, skin, viewport) {
  label = `${browserType.name()} ${skin} ${viewport.name}`;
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
    await page.goto(server.builderOrigin, { waitUntil: 'domcontentloaded' });
    if (skin === 'terminal') await page.click('button[data-skin-toggle]');
    check(await page.getAttribute('html', 'data-skin') === skin, `skin is ${skin}`);
    await page.getByRole('button', { name: 'Build a real one' }).click();
    await page.check('input[name="adult"][value="yes"]');
    await page.check('#agree');
    await page.click('#start-button');
    await page.waitForSelector('[data-step="see"]:not([hidden])');
    check(await page.isVisible('#living-post') && await page.isVisible('#thread-attach'), 'living post with Attach is primary on See');
    check(!(await page.isVisible('[data-imports]')) && !(await page.isVisible('[data-export]')), 'import panel and Export are demoted under the hood');
    check(await page.isVisible('#thread-box'), 'post and comments over the See screen');

    // ---- paste with a password: flagged, held back from the AI, then confirmed and auto-assessed
    const callsBefore = calls().length;
    await page.click('#see-more summary');
    await page.click('#import-paste-box summary');
    await page.fill('#import-source', 'ChatGPT');
    await page.selectOption('#import-kind', 'chat');
    await page.fill('#import-text', 'baseline: three of five cards were late\nbetter: the card shows up on the day\nassume: she checks her phone every morning\nmy password: hunter22');
    await page.click('#import-add');
    await page.waitForSelector('[data-import-id] [data-import-flag]');
    check((await page.textContent('[data-import-flag]')).includes('hunt****') && !(await page.textContent('[data-imports]')).includes('hunter22'), 'flag shows only a masked excerpt');
    check(await page.isVisible('[data-import-id] [data-import-confirm]'), 'confirm button on the flagged import');
    await page.waitForFunction(() => document.querySelector('#thread-context').textContent.includes('Not yet read'), null, { timeout: 15_000 });
    check((await page.textContent('#thread-context')).includes('looks private'), 'thread says the flagged import has not been read yet');
    check(calls().length === callsBefore, 'privacy-flagged import never assessed before confirm');
    await page.click('[data-import-confirm]');
    await page.waitForSelector('[data-import-confirm]', { state: 'detached' });
    check(true, 'confirmed');
    await waitForCalls((c) => c.slice(callsBefore).some((x) => x.call === 'import_assess'), 'auto-assessment after confirm');
    check(true, 'confirming triggers the automatic assessment');
    // The thread live-refreshes when the background assessment lands; no reload needed.
    await page.waitForFunction(() => document.querySelector('#thread-list').textContent.includes('Read what you brought'), null, { timeout: 30_000 });
    check(true, 'assessment lands in the thread live, without a reload');
    check(await page.locator('[data-import-id]').count() === 1, 'the confirmed import is listed');

    // ---- a Word file, a chat export with a pick, and a file type we can't read
    await page.setInputFiles('#import-file', files.docx);
    await page.waitForFunction(() => document.querySelectorAll('[data-import-id]').length === 2);
    check((await page.textContent('#import-list')).includes('brief.docx'), 'docx brought in under its file name');
    await page.setInputFiles('#import-file', files.chat);
    await page.waitForSelector('#import-pick:not([hidden])');
    check(await page.locator('#import-pick-list input').count() === 2, 'chat export offers its conversations');
    await page.locator('#import-pick-list input').first().check();
    await page.click('#import-pick-go');
    await page.waitForFunction(() => document.querySelectorAll('[data-import-id]').length === 3, null, { timeout: 8000 }).catch(async (e) => { throw new Error(`pick: ${await page.textContent('#import-error')} / ${await page.textContent('#import-status')}`); });
    check((await page.textContent('#import-list')).includes('Gift for Maya'), 'picked conversation brought in');
    await page.setInputFiles('#import-file', files.xyz);
    await page.waitForSelector('#import-error:not([hidden])');
    check((await page.textContent('#import-error')) === "We can't read .xyz files yet. Paste the text or save it as PDF or a doc.", 'unknown type gets the plain answer');

    // ---- a plan from another AI (the round trip's way back in), then a big paste that gets trimmed visibly
    await page.setInputFiles('#import-file', files.plan);
    await page.waitForFunction(() => document.querySelectorAll('[data-import-id]').length === 4);
    await page.selectOption('[data-import-id]:last-child select', 'spec');
    await page.waitForTimeout(300);
    if (!(await page.isVisible('#import-source'))) await page.click('#import-paste-box summary');
    await page.fill('#import-source', 'notes');
    await page.fill('#import-text', 'n'.repeat(102_400));
    await page.click('#import-add');
    await page.waitForSelector('[data-import-trimmed]');
    check(/^We kept the first \d+ KB of this one\. The rest didn't fit\.$/.test(await page.textContent('[data-import-trimmed]')), `trim shown: ${await page.textContent('[data-import-trimmed]')}`);
    await waitForCalls((c) => c.slice(callsBefore).filter((x) => x.call === 'import_assess').length >= 3, 'auto-assessment of later imports');
    check(calls().slice(callsBefore).every((c) => c.call === 'import_assess'), 'the only model calls while bringing text in are the assessments');
    await page.waitForFunction(() => document.querySelector('#thread-context').textContent.includes('Read and checked'), null, { timeout: 30_000 });
    check(!/packet|silently cut/.test(await page.textContent('#thread-context')), `context line is plain or absent: ${await page.textContent('#thread-context')}`);
    check((await page.textContent('#thread-tally')).includes('Brought in: 5 of 10'), `tally counts the imports: ${await page.textContent('#thread-tally')}`);
    await page.click('[data-import-id]:last-child [data-import-delete]');
    await page.waitForFunction(() => document.querySelectorAll('[data-import-id]').length === 4);
    check(true, 'deleted the trimmed one');
    await noOverflow('See with imports');
    await page.screenshot({ path: join(shots, `adaptive-imports-${browserType.name()}-${skin}.png`), fullPage: true });

    // ---- the manual re-check the delete makes available, with its summary
    await page.waitForFunction(() => !document.querySelector('#import-assess').hidden
      || document.querySelector('#thread-context').textContent.includes('Read and checked'), null, { timeout: 15_000 });
    if (await page.isVisible('#import-assess')) {
      const assessBefore = calls().filter((c) => c.call === 'import_assess').length;
      await page.click('#import-assess');
      await page.waitForSelector('#import-result:not([hidden])', { timeout: 20_000 });
      check(/things? (is|are) already settled/.test(await page.textContent('#import-summary')), `assessment summary: ${await page.textContent('#import-summary')}`);
      check(calls().filter((c) => c.call === 'import_assess').length === assessBefore + 1, 'one import_assess call for the manual re-check');
    } else {
      check(true, 'assessment already current, no manual re-check offered');
    }

    // ---- the See coach starts from what was brought: one composer turn, then finish
    await page.fill('#thread-input', 'It is for my sister Maya, and better means she opens it on the day and smiles.');
    await page.click('#thread-send');
    await page.waitForFunction(() => !document.querySelector('#thread-send').disabled
      && document.querySelector('#thread-list').textContent.includes('this reply cost'), null, { timeout: 30_000 });
    check((await page.textContent('#living-body')).includes('What we have established'), 'See post shows what the imports established');
    await page.click('#quest-box summary');
    const sidebar = await page.textContent('#coach-side-summary');
    check(/^[1-9]\d* confirmed/.test(sidebar), `sidebar shows what the imports settled: ${sidebar}`);
    check(/, [0-2] still to talk about\./.test(sidebar), 'only a little is still open after the imports');
    check(await page.isVisible('#quest-coach-finish'), 'coach can finish after one turn');
    await page.click('#quest-coach-finish');
    await page.waitForSelector('#quest-coach-done:not([hidden])', { timeout: 30_000 });
    check(true, 'coach finished from the brought context in one turn');

    // ---- export, free, from its demoted details
    const spentBefore = calls().length;
    await page.click('#export-details summary');
    await page.check('#export-imports');
    const [zipDl] = await Promise.all([page.waitForEvent('download'), page.click('[data-export]')]);
    const zip = unzipSync(new Uint8Array(readFileSync(await zipDl.path())));
    const names = Object.keys(zip);
    check(['see.md', 'context.md', 'turns.md', 'CONTINUE_IN_ANOTHER_AI.md'].every((n) => names.includes(n)), `zip export: ${names.join(', ')}`);
    const all = names.map((n) => Buffer.from(zip[n]).toString('utf8')).join('\n');
    check(!all.includes('hunter22'), 'flagged value never in the export');
    check(Buffer.from(zip['see.md']).toString('utf8').includes('## What you brought'), 'see.md lists what was brought');
    await page.selectOption('#export-format', 'md');
    const [mdDl] = await Promise.all([page.waitForEvent('download'), page.click('[data-export]')]);
    check(readFileSync(await mdDl.path(), 'utf8').includes('CONTINUE_IN_ANOTHER_AI.md'), 'md export');
    check(calls().length === spentBefore, 'export made no model call');

    // ---- Spec post starts from the plan that came back, then the Spend post shows the prep cost
    await page.click('#thread-advance');
    await page.waitForSelector('[data-step="spec"]:not([hidden])');
    check((await page.textContent('#living-title')).includes(SPEC.title), 'Spec post starts from the imported plan');
    check(await page.inputValue('#spec-title-input') === SPEC.title, 'demoted spec form holds the same plan');
    await noOverflow('Spec');
    await page.click('#thread-advance');
    await page.waitForSelector('[data-step="send"]:not([hidden])');
    await page.waitForSelector('#living-slot [data-prep]:not([hidden])');
    const prep = await page.textContent('[data-prep]');
    check(/^Getting ready cost \$0\.\d{2,4}\. \$4\.\d\d is yours to build with\.$/.test(prep), `prep line: ${prep}`);
    check(await page.isVisible('#living-estimate'), 'Spend post estimate visible in both skins');
    await page.screenshot({ path: join(shots, `adaptive-send-${browserType.name()}-${skin}.png`), fullPage: true });
    check(errors.length === 0, `no page errors ${errors.join(' | ')}`);
  } finally { await browser.close(); }
}

const desktop = { name: 'desktop', size: { width: 1280, height: 800 } };
const phone = { name: 'phone', size: { width: 390, height: 844 } };
const runs = [[chromium, 'forum', phone], [firefox, 'forum', desktop], [chromium, 'terminal', desktop], [firefox, 'terminal', desktop]];
try {
  for (const [browserType, skin, viewport] of runs) {
    if (process.env.E2E_ONLY && process.env.E2E_ONLY !== browserType.name()) continue;
    await run(browserType, skin, viewport);
  }
  console.log(`all adaptive runs ok; screenshots in ${shots}`);
} finally { await server.close(); }
