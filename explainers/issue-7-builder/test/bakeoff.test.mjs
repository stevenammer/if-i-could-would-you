// bin/bakeoff.mjs (CONTRACT_BAKEOFF section 2) in --fake mode: no Docker, no network, no money. Covers the arguments,
// the spec file, the cap hard stop, results.json, report.md, the quality checks and the recommendation rule.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, loadSpecs, recommend, fakeScriptFor, runBakeoff, qualityChecks, startBundleServer, wordVisible, readTally, backfillE3 } from '../bin/bakeoff.mjs';
import { AGENT } from '../lib/caps.mjs';
import { launchBrowser } from '../e2e/browser.mjs';

const SPECS = fileURLToPath(new URL('./fixtures/bakeoff-specs.json', import.meta.url));
const BIN = fileURLToPath(new URL('../bin/bakeoff.mjs', import.meta.url));
const quiet = () => {};

test('arguments: engines, specs, cap and out; unknown engines and flags are refused', () => {
  const o = parseArgs(['--engines', 'openhands,opencode', '--specs', 's31,s33', '--cap-usd', '4', '--out', 'x/', '--fake']);
  assert.deepEqual(o, { engines: ['openhands', 'opencode'], specs: ['s31', 's33'], capUsd: 4, out: 'x/', fake: true });
  assert.equal(parseArgs(['--cap-usd=2.5']).capUsd, 2.5);
  assert.throws(() => parseArgs(['--engines', 'claude']));
  assert.throws(() => parseArgs(['--nope']));
  assert.throws(() => parseArgs(['--cap-usd', 'lots']));
});

test('specs come from BAKEOFF_SPECS by id, in the order asked; a missing id or file is an error', () => {
  assert.deepEqual(loadSpecs(SPECS, ['s33', 's31']).map((s) => s.id), ['s33', 's31']);
  assert.throws(() => loadSpecs(SPECS, ['s99']), /s99/);
  assert.throws(() => loadSpecs(undefined, ['s31']), /BAKEOFF_SPECS/);
});

test('the recommendation rule: more full passes, then lower median micros, then lower median wallMs', () => {
  const run = (engine, passed, micros, wallMs) => ({ engine, state: 'ready', micros, wallMs, quality: { passed } });
  assert.equal(recommend([run('openhands', true, 900, 9), run('opencode', false, 10, 1)], ['openhands', 'opencode']).winner, 'openhands');
  const byCost = recommend([run('openhands', true, 500, 1), run('opencode', true, 300, 99)], ['openhands', 'opencode']);
  assert.equal(byCost.winner, 'opencode');
  assert.equal(byCost.decidedBy, 'median micros');
  const byTime = recommend([run('openhands', true, 300, 50), run('opencode', true, 300, 60)], ['openhands', 'opencode']);
  assert.equal(byTime.winner, 'openhands');
  assert.equal(byTime.decidedBy, 'median wallMs');
  assert.equal(recommend([run('openhands', true, 3, 3), run('opencode', true, 3, 3)], ['openhands', 'opencode']).winner, null);
  // Medians, not means; skipped runs don't count.
  const med = recommend([run('openhands', true, 1, 1), run('openhands', true, 2, 1), run('openhands', true, 100, 1), { engine: 'openhands', state: 'skipped_cap', micros: 0, wallMs: 0 }], ['openhands']);
  assert.equal(med.table[0].medianMicros, 2);
  assert.equal(med.table[0].runs, 3);
});

test('--fake end to end: every run through the adapter, checked in Chromium, results.json and report.md written', { timeout: 180_000 }, async () => {
  const out = mkdtempSync(join(tmpdir(), 'i7-bake-out-'));
  const { result } = await runBakeoff(parseArgs(['--engines', 'openhands,opencode', '--specs', 's31,s33', '--cap-usd', '4', '--out', out, '--fake']),
    { log: quiet, env: { BAKEOFF_SPECS: SPECS } });
  assert.equal(result.fake, true);
  assert.equal(result.runs.length, 4);
  for (const r of result.runs) {
    for (const k of ['engine', 'specId', 'state', 'error', 'micros', 'calls', 'wallMs', 'files', 'bundleOk', 'quality']) assert.ok(k in r, `${k} recorded`);
    assert.equal(r.state, 'ready', JSON.stringify(r));
    assert.ok(r.micros > 0 && r.calls === 1 && r.files.count === 4 && r.files.bytes > 0 && r.bundleOk);
    assert.deepEqual([r.quality.loads, r.quality.wordsOk, r.quality.interactive, r.quality.noNetwork, r.quality.passed], [true, true, true, true, true], JSON.stringify(r.quality));
    assert.ok(existsSync(r.quality.screenshot));
  }
  assert.equal(result.totalMicros, result.runs.reduce((n, r) => n + r.micros, 0));
  const saved = JSON.parse(readFileSync(join(out, 'results.json'), 'utf8'));
  assert.deepEqual(saved.runs.map((r) => `${r.engine}/${r.specId}`), ['openhands/s31', 'opencode/s31', 'openhands/s33', 'opencode/s33']);
  const md = readFileSync(join(out, 'report.md'), 'utf8');
  assert.match(md, /Rule: The engine with more runs passing every quality check wins/);
  assert.match(md, /\| openhands \| s31 \| ready/);
  assert.match(md, /Recommended default: \*\*|No recommendation/);
});

test('the quality checks catch a broken bundle: a console error, a missing word, a dead control', { timeout: 180_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'i7-bake-bad-'));
  const spec = loadSpecs(SPECS, ['s31'])[0];
  const steps = fakeScriptFor({ ...spec, words_to_include: [] }); // the word never appears
  const i = steps.findIndex((s) => s.path === 'app.js');
  // A dead control, and a script that throws on load. (A network call can't pass the bundle checker, so the network check
  // is proved through the checker's own refusal below; the browser check is the second line.)
  steps[i] = { kind: 'write', path: 'app.js', content: "import { next } from './game.js';\nconst x = next(1);\nthrow new Error('broken ' + x);\n" };
  writeFileSync(join(dir, 'engine.json'), JSON.stringify(steps));
  const out = join(dir, 'out');
  const { result } = await runBakeoff(parseArgs(['--engines', 'opencode', '--specs', 's31', '--cap-usd', '1', '--out', out, '--fake']),
    { log: quiet, env: { BAKEOFF_SPECS: SPECS, FAKE_ENGINE_SCRIPT: join(dir, 'engine.json') } });
  const q = result.runs[0].quality;
  assert.equal(result.runs[0].state, 'ready');
  assert.equal(q.loads, false, JSON.stringify(q));
  assert.equal(q.wordsOk, false);
  assert.equal(q.interactive, false);
  assert.equal(q.passed, false);
  assert.equal(result.recommendation.table[0].passed, 0);
});

test('hard stop: a run whose maxMicros could pass the cap never starts; the rest are skipped_cap', { timeout: 180_000 }, async () => {
  const out = mkdtempSync(join(tmpdir(), 'i7-bake-cap-'));
  // Room for one run's maxMicros plus 2 micros: after the first run's (small, real) metered spend the next can't fit.
  const cap = (AGENT.maxMicros + 2) / 1e6;
  const { result } = await runBakeoff(parseArgs(['--engines', 'openhands,opencode', '--specs', 's31,s33,s35', '--cap-usd', String(cap), '--out', out, '--fake']),
    { log: quiet, env: { BAKEOFF_SPECS: SPECS } });
  const states = result.runs.map((r) => r.state);
  assert.equal(states.length, 6);
  const firstSkip = states.indexOf('skipped_cap');
  assert.equal(firstSkip, 1, states.join(','));
  for (const [n, r] of result.runs.entries()) {
    const spentBefore = result.runs.slice(0, n).reduce((m, x) => m + x.micros, 0);
    if (r.state === 'skipped_cap') { assert.ok(n >= firstSkip); assert.equal(r.micros, 0); }
    else assert.ok(spentBefore + AGENT.maxMicros <= cap * 1e6, `run ${n} started with ${spentBefore} spent`);
  }
  assert.ok(states.slice(firstSkip).every((s) => s === 'skipped_cap'));
  assert.ok(result.totalMicros <= cap * 1e6);
  assert.match(readFileSync(join(out, 'report.md'), 'utf8'), /skipped because the next run could have passed/);
});

test('a cap below one run starts nothing', { timeout: 60_000 }, async () => {
  const out = mkdtempSync(join(tmpdir(), 'i7-bake-zero-'));
  const { result } = await runBakeoff(parseArgs(['--engines', 'opencode', '--specs', 's31', '--cap-usd', '0.5', '--out', out, '--fake']), { log: quiet, env: { BAKEOFF_SPECS: SPECS } });
  assert.deepEqual(result.runs.map((r) => r.state), ['skipped_cap']);
  assert.equal(result.totalMicros, 0);
});

test('the CLI runs --fake end to end and says where it wrote', { timeout: 180_000 }, () => {
  const out = mkdtempSync(join(tmpdir(), 'i7-bake-cli-'));
  const r = spawnSync(process.execPath, [BIN, '--engines', 'openhands,opencode', '--specs', 's33', '--cap-usd', '4', '--out', out, '--fake'],
    { encoding: 'utf8', env: { ...process.env, BAKEOFF_SPECS: SPECS }, timeout: 170_000 });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /results\.json and report\.md/);
  assert.ok(existsSync(join(out, 'results.json')) && existsSync(join(out, 'report.md')));
  const bad = spawnSync(process.execPath, [BIN, '--engines', 'nope', '--fake'], { encoding: 'utf8', env: { ...process.env, BAKEOFF_SPECS: SPECS } });
  assert.equal(bad.status, 1);
});

test('the network check: a request that leaves the bundle (even one the CSP allows) fails it, and is never served', { timeout: 120_000 }, async () => {
  const { chromium } = await import('playwright');
  const browser = await launchBrowser(chromium);
  const server = await startBundleServer();
  const dir = mkdtempSync(join(tmpdir(), 'i7-bake-net-'));
  try {
    const steps = fakeScriptFor({ title: 'T', words_to_include: ['Hi there'], behaviors: [{ id: 'b1' }] });
    const files = steps.filter((x) => x.kind === 'write').map((x) => ({ path: x.path, content: x.content }));
    const app = files.find((f) => f.path === 'app.js');
    app.content += "import('../another-run/evil.js').catch(() => {});\n"; // same gift origin, outside this bundle
    const q = await qualityChecks({ browser, server, runId: 'net1', files, spec: { words_to_include: ['Hi there'] }, screenshotPath: join(dir, 'n.png'), settleMs: 1500 });
    assert.equal(q.noNetwork, false, JSON.stringify(q));
    assert.ok(q.offsite.some((u) => u.includes('another-run/evil.js')));
    assert.equal(q.passed, false);
    const clean = await qualityChecks({ browser, server, runId: 'net2', files: steps.filter((x) => x.kind === 'write').map((x) => ({ path: x.path, content: x.content })),
      spec: { words_to_include: ['Hi there'] }, screenshotPath: join(dir, 'c.png'), settleMs: 1500 });
    assert.equal(clean.passed, true, JSON.stringify(clean));
  } finally { await server.close(); await browser.close(); }
});

test("the console check counts the gift's own console.error, not the browser's header warnings", { timeout: 120_000 }, async () => {
  const { chromium } = await import('playwright');
  const browser = await launchBrowser(chromium);
  const server = await startBundleServer();
  const dir = mkdtempSync(join(tmpdir(), 'i7-bake-con-'));
  const filesOf = (steps) => steps.filter((x) => x.kind === 'write').map((x) => ({ path: x.path, content: x.content }));
  try {
    const clean = filesOf(fakeScriptFor({ title: 'T', words_to_include: ['Hi'], behaviors: [{ id: 'b1' }] }));
    // Served with the real gift headers (whose webrtc directive Chromium warns about): still a clean load.
    const ok = await qualityChecks({ browser, server, runId: 'con1', files: clean, spec: { words_to_include: ['Hi'] }, screenshotPath: join(dir, 'a.png'), settleMs: 1000 });
    assert.equal(ok.loads, true, JSON.stringify(ok.loadErrors));
    const noisy = clean.map((f) => (f.path === 'app.js' ? { ...f, content: `${f.content}console.error('gift says no');\n` } : f));
    const bad = await qualityChecks({ browser, server, runId: 'con2', files: noisy, spec: { words_to_include: ['Hi'] }, screenshotPath: join(dir, 'b.png'), settleMs: 1000 });
    assert.equal(bad.loads, false);
    assert.ok(bad.loadErrors.some((e) => e.includes('gift says no')), JSON.stringify(bad.loadErrors));
  } finally { await server.close(); await browser.close(); }
});

test('FAKE_SCRIPT is consumed in call order across every run of the bake-off, never restarted', { timeout: 180_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'i7-bake-fs-'));
  const script = join(dir, 'fake.json');
  // One gateway call per run (the generated fake engine script has one model step): four entries, four different usages.
  const tokens = [1000, 2000, 3000, 4000];
  writeFileSync(script, JSON.stringify(tokens.map((t) => ({ kind: 'ok', usage: { promptTokenCount: 100, candidatesTokenCount: t, thoughtsTokenCount: 0 } }))));
  const out = join(dir, 'out');
  const { result } = await runBakeoff(parseArgs(['--engines', 'openhands,opencode', '--specs', 's31,s33', '--cap-usd', '4', '--out', out, '--fake']),
    { log: quiet, env: { BAKEOFF_SPECS: SPECS, FAKE_SCRIPT: script } });
  const micros = result.runs.map((r) => r.micros);
  assert.equal(new Set(micros).size, 4, micros.join(','));
  for (let i = 1; i < micros.length; i++) assert.ok(micros[i] > micros[i - 1], `run ${i + 1} metered the next entry: ${micros.join(',')}`);
  assert.deepEqual(result.runOrder, ['1. openhands/s31', '2. opencode/s31', '3. openhands/s33', '4. opencode/s33']);
  assert.deepEqual(result.runs.map((r) => r.order), [1, 2, 3, 4]);
  assert.equal(result.maxMicrosPerRun, AGENT.maxMicros);
  assert.match(result.capRule, /maxMicrosPerRun/);
  assert.match(result.recommendation.mediansOver, /all completed runs/);
  const md = readFileSync(join(out, 'report.md'), 'utf8');
  assert.match(md, /Run order: 1\. openhands\/s31, 2\. opencode\/s31/);
  assert.match(md, /that run's maximum \(\$1\.0000\)/);
  assert.match(md, /Medians are over all completed runs/);
});

test('words are matched case-insensitively with whitespace collapsed, so CSS text-transform cannot hide them', { timeout: 120_000 }, async () => {
  assert.equal(wordVisible('Ahoy, match!', ['say Ahoy, match! now']), true);
  assert.equal(wordVisible('Ahoy, match!', ['AHOY,\n  MATCH!']), true);
  assert.equal(wordVisible('Ahoy, match!', ['Ahoy, mate!']), false);
  const { chromium } = await import('playwright');
  const browser = await launchBrowser(chromium);
  const server = await startBundleServer();
  const dir = mkdtempSync(join(tmpdir(), 'i7-bake-tt-'));
  try {
    const files = fakeScriptFor({ title: 'T', words_to_include: ['Ahoy, match!', 'Plain words'], behaviors: [{ id: 'b1' }] })
      .filter((x) => x.kind === 'write').map((x) => ({ path: x.path, content: x.path === 'style.css' ? `${x.content}\np:first-of-type { text-transform: uppercase; }\n` : x.content }));
    assert.ok(files.some((f) => f.path === 'style.css' && f.content.includes('uppercase')));
    const q = await qualityChecks({ browser, server, runId: 'tt1', files, spec: { words_to_include: ['Ahoy, match!', 'Plain words', 'Not on screen'] }, screenshotPath: join(dir, 'a.png'), settleMs: 500 });
    assert.deepEqual(q.words.map((w) => w.visible), [true, true, false], JSON.stringify(q.words));
  } finally { await server.close(); await browser.close(); }
});

test('every bake-off run is appended to the E3 book, and a run the book could not afford is skipped_cap', { timeout: 180_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'i7-bake-e3-'));
  const tally = join(dir, 'spend.json');
  const max = AGENT.maxMicros;
  // The book has exactly room for one more run's maximum; --cap-usd is generous, so only the book can stop run 2.
  writeFileSync(tally, JSON.stringify({ spentMicros: 123, runs: [], e3: { spentMicros: 4_000_000 - max, capMicros: 4_000_000, runs: [{ micros: 4_000_000 - max, note: 'earlier' }] } }));
  const { result } = await runBakeoff(parseArgs(['--engines', 'openhands,opencode', '--specs', 's31', '--cap-usd', '100', '--out', join(dir, 'out'), '--fake']),
    { log: quiet, env: { BAKEOFF_SPECS: SPECS, BAKEOFF_TALLY: tally } });
  assert.deepEqual(result.runs.map((r) => r.state), ['ready', 'skipped_cap']);
  const book = readTally(tally);
  assert.equal(book.spentMicros, 123);
  assert.equal(book.e3.runs.length, 2);
  assert.equal(book.e3.runs[1].runId, result.runs[0].runId);
  assert.ok(result.runs[0].micros > 0);
  assert.equal(book.e3.spentMicros, 4_000_000 - max + result.runs[0].micros);
  assert.equal(result.e3Book.spentMicros, book.e3.spentMicros);
  assert.match(result.capRule, /E3 book/);
});

test('backfill adds a real bake-off to the E3 book once, and refuses a fake one', () => {
  const dir = mkdtempSync(join(tmpdir(), 'i7-bake-bf-'));
  const tally = join(dir, 'spend.json');
  const res = join(dir, 'results.json');
  writeFileSync(res, JSON.stringify({ fake: false, startedAt: '2026-12-08T00:00:00Z', runs: [
    { runId: 'a', engine: 'openhands', specId: 's31', state: 'ready', micros: 100 },
    { runId: 'b', engine: 'opencode', specId: 's31', state: 'failed', micros: 50 },
    { engine: 'opencode', specId: 's33', state: 'skipped_cap', micros: 0 }] }));
  assert.equal(backfillE3(tally, res), 150);
  assert.equal(backfillE3(tally, res), 0);
  assert.equal(readTally(tally).e3.spentMicros, 150);
  assert.equal(readTally(tally).e3.runs.length, 2);
  writeFileSync(res, JSON.stringify({ fake: true, runs: [{ runId: 'c', micros: 1 }] }));
  assert.throws(() => backfillE3(tally, res), /fake/);
});
