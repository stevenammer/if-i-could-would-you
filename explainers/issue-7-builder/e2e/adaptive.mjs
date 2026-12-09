// Playwright click-through of CONTRACT v5 (bring your own context) on PROVIDER=fake, ENGINE=fake ($0), in Chromium and
// Firefox, each in the forum and terminal skins: paste with a privacy flag and confirm, a file, a chat export pick, an
// unknown file type, the visible trim, the assessment and the shortened quest, export (zip and md), a plan brought
// back from another AI becoming the Spec, and the prep line on Send. Screenshots go to E2E_SHOTS if set.
import { chromium, firefox } from 'playwright';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { unzipSync, strToU8 } from 'fflate';
import { startDevServer } from '../dev-server.mjs';
import { goodSteps } from '../test/best-fixtures.mjs';
import { docx, chatgptExport } from '../test/helpers/import-fixtures.mjs';
import { SPEC } from '../test/helpers.mjs';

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
let label = '';
const check = (cond, message) => { if (!cond) throw new Error(`${label}: ${message}`); console.log(`ok  ${label}: ${message}`); };

async function run(browserType, skin) {
  label = `${browserType.name()} ${skin}`;
  const browser = await browserType.launch();
  try {
    const context = await browser.newContext({ acceptDownloads: true });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    if (process.env.E2E_DEBUG) { page.on('response', (r) => console.log('resp', r.status(), r.request().method(), r.url())); page.on('console', (m) => console.log('console', m.text())); }
    await page.goto(server.builderOrigin, { waitUntil: 'domcontentloaded' });
    if (skin === 'terminal') await page.click('button[data-skin-toggle]');
    check(await page.getAttribute('html', 'data-skin') === skin, `skin is ${skin}`);
    await page.getByRole('button', { name: 'Build a real one' }).click();
    await page.check('input[name="adult"][value="yes"]');
    await page.check('#agree');
    await page.click('#start-button');
    await page.waitForSelector('[data-step="see"]:not([hidden])');
    check(await page.isVisible('[data-imports]'), 'import area on See');
    check(await page.isVisible('[data-export]'), 'Export on See');

    // ---- paste with a password: flagged, held back, then confirmed
    const callsBefore = calls().length;
    await page.click('#import-paste-box summary');
    await page.fill('#import-source', 'ChatGPT');
    await page.selectOption('#import-kind', 'chat');
    await page.fill('#import-text', 'baseline: three of five cards were late\nbetter: the card shows up on the day\nassume: she checks her phone every morning\nmy password: hunter22');
    await page.click('#import-add');
    await page.waitForSelector('[data-import-id] [data-import-flag]');
    check((await page.textContent('[data-import-flag]')).includes('hunt****') && !(await page.textContent('[data-imports]')).includes('hunter22'), 'flag shows only a masked excerpt');
    check(await page.isVisible('[data-import-id] [data-import-confirm]'), 'confirm button on the flagged import');
    await page.click('[data-import-confirm]');
    await page.waitForSelector('[data-import-confirm]', { state: 'detached' });
    check(true, 'confirmed');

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
    await page.fill('#import-source', 'notes');
    await page.fill('#import-text', 'n'.repeat(102_400));
    await page.click('#import-add');
    await page.waitForSelector('[data-import-trimmed]');
    check(/^We kept the first \d+ KB of this one\. The rest didn't fit\.$/.test(await page.textContent('[data-import-trimmed]')), `trim shown: ${await page.textContent('[data-import-trimmed]')}`);
    check(calls().length === callsBefore, 'nothing went to a model while bringing text in');
    await page.click('[data-import-id]:last-child [data-import-delete]');
    await page.waitForFunction(() => document.querySelectorAll('[data-import-id]').length === 4);
    check(true, 'deleted the trimmed one');
    await page.screenshot({ path: join(shots, `adaptive-imports-${browserType.name()}-${skin}.png`), fullPage: true });

    // ---- the assessment, then only what's open
    await page.click('#import-assess');
    await page.waitForSelector('#import-result:not([hidden])', { timeout: 20_000 });
    check(calls().some((c) => c.call === 'import_assess'), 'one import_assess call');
    check(await page.isVisible('#quest-prefilled'), 'prefilled answers shown and changeable');
    await page.waitForSelector('#quest-ask:not([hidden])');
    check((await page.textContent('#quest-options-legend').catch(() => '')).startsWith('Is this right?') || (await page.textContent('#quest-q')).length > 0, 'the quest asks what is open');
    let asked = 0;
    for (let i = 0; i < 30; i++) {
      if (await page.isHidden('#quest-ask')) break;
      const before = await page.textContent('#quest-count');
      if (await page.isVisible('#quest-options')) {
        const values = await page.$$eval('#quest-options input', (els) => els.map((e) => e.value));
        const want = ['yes', 'a', 'build', 'low', 'unavailable'].find((v) => values.includes(v)) || values[0];
        await page.check(`#quest-options input[value="${want}"]`);
      } else await page.fill('#quest-answer', 'One real example, in my words.');
      await page.click('#quest-next');
      await page.waitForFunction((b) => document.querySelector('#quest-ask').hidden || document.querySelector('#quest-count').textContent !== b, before);
      asked += 1;
    }
    await page.waitForSelector('#quest-done:not([hidden])');
    check(asked <= 6, `shortened quest: ${asked} questions instead of the full guide`);

    // ---- export, free
    const spentBefore = calls().length;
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

    // ---- Spec starts from the plan that came back, then Send shows what getting ready cost
    await page.click('#quest-on');
    await page.waitForSelector('[data-step="spec"]:not([hidden])');
    check(await page.isVisible('[data-step="spec"] [data-imports]') && await page.isVisible('[data-export]'), 'imports and Export on Spec');
    check(await page.inputValue('#spec-title-input') === SPEC.title, 'Spec starts from the imported plan');
    await page.click('#spec-nothing');
    await page.waitForSelector('[data-step="approve"]:not([hidden])');
    check(await page.isVisible('[data-export]'), 'Export on Approve');
    if (skin === 'terminal') { await page.fill('#approve-yn', 'y'); await page.press('#approve-yn', 'Enter'); } else await page.click('[data-step="approve"] [data-go="send"]');
    await page.waitForSelector('[data-step="send"]:not([hidden]) [data-prep]:not([hidden])');
    const prep = await page.textContent('[data-prep]');
    check(/^Getting ready cost \$0\.\d\d\. \$4\.\d\d is yours to build with\.$/.test(prep), `prep line: ${prep}`);
    check(await page.isVisible('[data-export]'), 'Export on Send');
    await page.screenshot({ path: join(shots, `adaptive-send-${browserType.name()}-${skin}.png`), fullPage: true });
    check(errors.length === 0, `no page errors ${errors.join(' | ')}`);
  } finally { await browser.close(); }
}

try {
  for (const [b, skin] of [[chromium, 'forum'], [firefox, 'forum'], [chromium, 'terminal'], [firefox, 'terminal']]) await run(b, skin);
  console.log(`all adaptive runs ok; screenshots in ${shots}`);
} finally { await server.close(); }
