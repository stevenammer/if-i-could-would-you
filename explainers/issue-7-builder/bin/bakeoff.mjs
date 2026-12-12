#!/usr/bin/env node
// The engine bake-off (CONTRACT_BAKEOFF section 2): each spec once per engine, through the real engine adapter (not the
// HTTP app), sequentially, one container at a time. Money is the gateway's metering only, with a hard stop before any run
// that could pass --cap-usd. Each finished bundle gets automated quality checks in Chromium behind the gift sandbox
// headers. Writes results.json, report.md and one screenshot per run.
//
//   node bin/bakeoff.mjs --engines openhands,opencode --specs s31,s33,s35,s36,s38 --cap-usd 4 --out bakeoff/<stamp>/ [--fake]
//
// Specs come from BAKEOFF_SPECS (a JSON list in Muse's format). --fake runs every engine label on the fake engine and
// the fake provider: no Docker, no network, no money (FAKE_ENGINE_SCRIPT, if set, replaces the generated fake script).
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createContext } from '../lib/context.mjs';
import { pgliteSql } from '../lib/db.mjs';
import { memoryDatabase } from '../lib/migrate.mjs';
import { createEngine } from '../lib/engine/index.mjs';
import { AGENT } from '../lib/caps.mjs';
import { bundleHeaders } from '../lib/gift-app.mjs';
import { createProviders } from '../lib/providers/index.mjs';

export const ENGINES = Object.freeze(['openhands', 'opencode']);
const LIVE = ['queued', 'running'];
// The E3 real-spend book shared with scripts/engine-real.mjs. Every real bake-off run is appended to tally.e3 as soon as it
// ends, and --cap-usd also refuses a run when the book plus that run's maximum would pass e3.capMicros.
export const DEFAULT_TALLY = join(dirname(fileURLToPath(import.meta.url)), '..', 'spike-out', 'engine-real-spend.json');
const E3_CAP_MICROS = 4_000_000;

export function readTally(path) {
  const tally = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : { spentMicros: 0, runs: [] };
  tally.e3 ??= { spentMicros: 0, capMicros: E3_CAP_MICROS, runs: [] };
  tally.e3.runs ??= [];
  return tally;
}

// Appends runs to tally.e3, once per runId (a run already in the book is left alone). Returns the micros added.
export function recordE3(path, runs, label) {
  const tally = readTally(path);
  const seen = new Set(tally.e3.runs.map((r) => r.runId).filter(Boolean));
  let added = 0;
  for (const r of runs) {
    if (!r.runId || seen.has(r.runId) || !(r.micros >= 0)) continue;
    seen.add(r.runId);
    tally.e3.spentMicros += r.micros;
    tally.e3.runs.push({ at: r.at || new Date().toISOString(), micros: r.micros, runId: r.runId, note: `bakeoff ${label}: ${r.engine} ${r.specId} ${r.state}` });
    added += r.micros;
  }
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(tally, null, 2)}\n`);
  return added;
}

// Adds the runs of an earlier real bake-off's results.json to the E3 book (idempotent by runId).
export function backfillE3(path, resultsPath) {
  const result = JSON.parse(readFileSync(resultsPath, 'utf8'));
  if (result.fake) throw new Error(`${resultsPath} is a fake bake-off; only real spend goes in the E3 book`);
  const label = dirname(resolve(resultsPath)).split('/').pop();
  return recordE3(path, result.runs.filter((r) => r.state !== 'skipped_cap').map((r) => ({ ...r, at: result.startedAt })), label);
}

// Words are matched on rendered text, case-insensitively with whitespace collapsed, so CSS text-transform or line
// wrapping can't hide a word that is on screen. An exact match still counts as visible.
const norm = (t) => String(t).replace(/\s+/g, ' ').trim().toLowerCase();
export const wordVisible = (word, texts) => texts.some((t) => t.includes(word) || norm(t).includes(norm(word)));

export function parseArgs(argv) {
  const out = { engines: ['openhands', 'opencode'], specs: null, capUsd: 4, out: null, fake: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const [flag, inline] = a.includes('=') ? [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)] : [a, undefined];
    const value = () => (inline !== undefined ? inline : argv[++i]);
    if (flag === '--engines') out.engines = String(value()).split(',').map((s) => s.trim()).filter(Boolean);
    else if (flag === '--specs') out.specs = String(value()).split(',').map((s) => s.trim()).filter(Boolean);
    else if (flag === '--cap-usd') out.capUsd = Number(value());
    else if (flag === '--out') out.out = String(value());
    else if (flag === '--fake') out.fake = true;
    else throw new Error(`unknown argument ${a}`);
  }
  for (const e of out.engines) if (!ENGINES.includes(e)) throw new Error(`unknown engine ${e} (use ${ENGINES.join(', ')})`);
  if (!Number.isFinite(out.capUsd) || out.capUsd < 0) throw new Error('--cap-usd needs a number');
  return out;
}

export function loadSpecs(path, ids) {
  if (!path) throw new Error('BAKEOFF_SPECS is not set (a JSON file listing the specs)');
  const raw = JSON.parse(readFileSync(path, 'utf8'));
  const list = Array.isArray(raw) ? raw : Array.isArray(raw?.specs) ? raw.specs : [];
  const byId = new Map(list.filter((s) => s && typeof s.id === 'string').map((s) => [s.id, s]));
  const want = ids || [...byId.keys()];
  const missing = want.filter((id) => !byId.has(id));
  if (missing.length) throw new Error(`specs not in BAKEOFF_SPECS: ${missing.join(', ')}`);
  return want.map((id) => byId.get(id));
}

// The engine's view of a spec: Muse's fields, as the app would hand them over.
const engineSpec = (s) => ({ title: s.title, for_whom: s.for_whom, moment: s.moment, look: s.look, behaviors: s.behaviors || [],
  words_to_include: s.words_to_include || [], out_of_scope: s.out_of_scope || [] });
const median = (xs) => { const v = xs.filter(Number.isFinite).sort((a, b) => a - b); if (!v.length) return null; const m = Math.floor(v.length / 2); return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2; };

// The fake engine's script for one spec: a small, rule-abiding bundle that shows the spec's words and has a working control.
export function fakeScriptFor(spec) {
  const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const ids = (spec.behaviors || []).map((b) => b.id).filter((id) => /^[A-Za-z0-9_-]{1,40}$/.test(id));
  const buttons = (ids.length ? ids : ['b1']).map((id, i) => `<button type="button" data-check="${id}" id="btn${i}">Tap ${i + 1}</button>`).join('');
  const words = (spec.words_to_include || []).map((w) => `<p>${esc(w)}</p>`).join('');
  const index = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(spec.title || 'Gift')}</title><link rel="stylesheet" href="style.css"></head><body><main><h1>${esc(spec.title || 'Gift')}</h1>${words}${buttons}<p id="count">0</p></main><script type="module" src="app.js"></script></body></html>`;
  const game = 'export function next(n) { return n + 1; }\n';
  const app = "import { next } from './game.js';\nlet n = 0;\nconst out = document.getElementById('count');\nfor (const b of document.querySelectorAll('button')) b.addEventListener('click', () => { n = next(n); out.textContent = String(n); });\n";
  return [
    { kind: 'event', event: 'plan', text: 'plan: index.html, style.css, game.js, app.js' },
    { kind: 'model' },
    { kind: 'write', path: 'index.html', content: index },
    { kind: 'write', path: 'style.css', content: 'body{font-family:system-ui;min-height:100dvh;margin:0;padding:1rem}button{min-height:44px;margin:.25rem}' },
    { kind: 'write', path: 'game.js', content: game },
    { kind: 'write', path: 'app.js', content: app },
    { kind: 'event', event: 'run', text: 'node /tmp/checks.mjs' },
    { kind: 'event', event: 'test', text: '✓ checks passed' },
    { kind: 'finish' },
  ];
}

// The recommendation rule, as written: more runs passing every quality check wins; then lower median micros; then lower
// median wallMs. Returns { winner, rule, table } (winner null when nothing separates them).
export function recommend(runs, engines) {
  const table = engines.map((engine) => {
    const mine = runs.filter((r) => r.engine === engine && r.state !== 'skipped_cap');
    return { engine, runs: mine.length, passed: mine.filter((r) => r.quality?.passed).length,
      medianMicros: median(mine.map((r) => r.micros)), medianWallMs: median(mine.map((r) => r.wallMs)) };
  });
  const cmp = (a, b) => (b.passed - a.passed)
    || ((a.medianMicros ?? Infinity) - (b.medianMicros ?? Infinity))
    || ((a.medianWallMs ?? Infinity) - (b.medianWallMs ?? Infinity));
  const sorted = [...table].sort(cmp);
  const winner = sorted.length && (sorted.length === 1 || cmp(sorted[0], sorted[1]) !== 0) ? sorted[0].engine : null;
  let decidedBy = null;
  if (winner && sorted.length > 1) {
    const [a, b] = sorted;
    decidedBy = a.passed !== b.passed ? 'quality' : (a.medianMicros ?? Infinity) !== (b.medianMicros ?? Infinity) ? 'median micros' : 'median wallMs';
  }
  return { winner, decidedBy, rule: 'The engine with more runs passing every quality check wins; a tie goes to the lower median metered micros; a tie there goes to the lower median wall time.',
    mediansOver: 'all completed runs of that engine (every run that started, whatever its result or quality; skipped_cap runs excluded)', table };
}

// Serves finished bundles behind the gift sandbox headers, framed the way the builder frames them.
export async function startBundleServer() {
  const bundles = new Map(); // runId -> Map(path -> Buffer)
  let origins = null;
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const host = /^\/host\/([^/]+)$/.exec(url.pathname);
    if (host) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': `default-src 'none'; frame-src ${origins.gift}; style-src 'unsafe-inline'` });
      return res.end(`<!DOCTYPE html><html><body style="margin:0"><iframe id="g" sandbox="allow-scripts" src="${origins.gift}/raw/${host[1]}/" style="border:0;width:100vw;height:100vh"></iframe></body></html>`);
    }
    const m = /^\/raw\/([^/]+)\/(.*)$/.exec(url.pathname);
    const files = m && bundles.get(m[1]);
    const path = m ? (decodeURIComponent(m[2]) || 'index.html') : '';
    const body = files?.get(path);
    if (!body) { res.writeHead(404); return res.end(); }
    res.writeHead(200, bundleHeaders({ giftOrigin: origins.gift, builderOrigin: origins.host }, path));
    res.end(body);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  origins = { gift: `http://127.0.0.1:${port}`, host: `http://localhost:${port}` };
  return { origins, bundles, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(() => r()); }) };
}

// The quality checks (section 2): loads with no console errors in its first 5 s; every words_to_include string visible;
// at least one control changes the DOM when clicked; no request leaves the bundle; a screenshot.
export async function qualityChecks({ browser, server, runId, files, spec, screenshotPath, settleMs = 5000 }) {
  server.bundles.set(runId, new Map(files.map((f) => [f.path, Buffer.from(f.content)])));
  const bundlePrefix = `${server.origins.gift}/raw/${runId}/`;
  const hostUrl = `${server.origins.host}/host/${runId}`;
  const context = await browser.newContext({ viewport: { width: 420, height: 760 } });
  const offsite = [];
  try {
    // The console check counts only what the gift itself raises: its console.error calls and its uncaught errors and
    // rejections, recorded inside its own frame. The browser's own messages (for instance Chromium's warning that it
    // doesn't know the gift CSP's `webrtc` directive) are not the gift's errors and aren't counted.
    await context.addInitScript(() => {
      const errs = [];
      Object.defineProperty(globalThis, '__i7errors', { value: errs });
      const original = console.error.bind(console);
      console.error = (...args) => { errs.push(`console.error: ${args.map(String).join(' ').slice(0, 200)}`); original(...args); };
      addEventListener('error', (e) => errs.push(`uncaught: ${String(e.message || e.type).slice(0, 200)}`));
      addEventListener('unhandledrejection', (e) => errs.push(`unhandled rejection: ${String(e.reason).slice(0, 200)}`));
    });
    await context.route('**/*', (route) => {
      const url = route.request().url();
      if (url === hostUrl || url.startsWith(bundlePrefix) || url.startsWith('data:') || url.startsWith('blob:') || url === 'about:blank') return route.continue();
      offsite.push(url.slice(0, 200));
      return route.abort();
    });
    const page = await context.newPage();
    await page.goto(hostUrl, { waitUntil: 'load', timeout: 20_000 });
    const frame = await (await page.waitForSelector('#g', { timeout: 10_000 })).contentFrame();
    await frame.waitForLoadState('load', { timeout: 10_000 }).catch(() => {});
    await page.waitForTimeout(settleMs);
    const frameErrors = await frame.evaluate(() => globalThis.__i7errors || []).catch(() => []);
    const loadErrors = [...frameErrors];
    const loads = loadErrors.length === 0;
    const snapshot = () => frame.evaluate(() => document.documentElement.outerHTML + [...document.querySelectorAll('input,textarea,select')].map((e) => e.value).join('|')).catch(() => '');
    const texts = [await frame.evaluate(() => document.body?.innerText || '').catch(() => '')];
    await page.screenshot({ path: screenshotPath });
    // Click up to six controls; any DOM change counts as a response.
    let interactive = false;
    const controls = await frame.$$('button, [data-check], input[type="button"], input[type="checkbox"], input[type="radio"], [role="button"], summary, select, canvas');
    for (const el of controls.slice(0, 6)) {
      const before = await snapshot();
      try { await el.click({ timeout: 2000, force: true }); } catch { continue; }
      await page.waitForTimeout(300);
      if ((await snapshot()) !== before) interactive = true;
      texts.push(await frame.evaluate(() => document.body?.innerText || '').catch(() => ''));
    }
    const words = (spec.words_to_include || []).map((w) => ({ word: w, visible: wordVisible(w, texts) }));
    const wordsOk = words.every((w) => w.visible);
    const noNetwork = offsite.length === 0;
    return { loads, loadErrors: loadErrors.slice(0, 5), words, wordsOk, interactive, noNetwork, offsite: offsite.slice(0, 5),
      screenshot: screenshotPath, passed: loads && wordsOk && interactive && noNetwork };
  } finally {
    await context.close().catch(() => {});
    server.bundles.delete(runId);
  }
}

function vertexKey() {
  if (process.env.VERTEX_API_KEY) return process.env.VERTEX_API_KEY;
  return null;
}

function reportMd(result) {
  const usd = (m) => (m == null ? 'n/a' : `$${(m / 1e6).toFixed(4)}`);
  const sec = (ms) => (ms == null ? 'n/a' : `${(ms / 1000).toFixed(0)} s`);
  const lines = [`# Engine bake-off, ${result.startedAt}`, ''];
  if (result.fake) lines.push('Fake run: every engine label ran on the fake engine and fake provider (no Docker, no network, no money).', '');
  lines.push(`Specs: ${result.specs.join(', ')}. Engines: ${result.engines.join(', ')}. Cap: $${result.capUsd.toFixed(2)}, metered total ${usd(result.totalMicros)}.`, '');
  lines.push(`Cap check: before each run, the metered total so far plus that run's maximum (${usd(result.maxMicrosPerRun)}) had to fit under the cap, and the E3 book plus that maximum had to fit under its own cap, or that run and every later one was skipped.`, '');
  if (result.e3Book) lines.push(`E3 book after this bake-off: ${usd(result.e3Book.spentMicros)} of ${usd(result.e3Book.capMicros)}.`, '');
  lines.push(`Run order: ${result.runOrder.join(', ')}. One run at a time.`, '');
  lines.push('| # | Engine | Spec | Result | Cost | Calls | Time | Files | Loads clean | Words shown | A control works | No network | All checks |', '|---|---|---|---|---|---|---|---|---|---|---|---|---|');
  const yn = (v) => (v === true ? 'yes' : v === false ? 'no' : 'n/a');
  for (const r of result.runs) {
    const q = r.quality || {};
    lines.push(`| ${r.order} | ${r.engine} | ${r.specId} | ${r.state}${r.error?.code ? ` (${r.error.code})` : ''} | ${usd(r.micros)} | ${r.calls ?? 'n/a'} | ${sec(r.wallMs)} | ${r.files ? `${r.files.count} (${r.files.bytes} B)` : 'n/a'} | ${yn(q.loads)} | ${yn(q.wordsOk)} | ${yn(q.interactive)} | ${yn(q.noNetwork)} | ${yn(q.passed)} |`);
  }
  const rec = result.recommendation;
  lines.push('', '## Recommendation', '', `Rule: ${rec.rule}`, '', `Medians are over ${rec.mediansOver}.`, '');
  lines.push('| Engine | Runs | Passed every check | Median cost | Median time |', '|---|---|---|---|---|');
  for (const t of rec.table) lines.push(`| ${t.engine} | ${t.runs} | ${t.passed} | ${usd(t.medianMicros)} | ${sec(t.medianWallMs)} |`);
  lines.push('', rec.winner ? `Recommended default: **${rec.winner}**${rec.decidedBy ? `, decided by ${rec.decidedBy}` : ''}.` : 'No recommendation: the engines tie on every step of the rule.');
  const skipped = result.runs.filter((r) => r.state === 'skipped_cap').length;
  if (skipped) lines.push('', `${skipped} run(s) were skipped because the next run could have passed the $${result.capUsd.toFixed(2)} cap.`);
  return `${lines.join('\n')}\n`;
}

export async function runBakeoff(opts, { log = (m) => console.log(m), env = process.env } = {}) {
  const startedAt = new Date().toISOString();
  const stamp = startedAt.replace(/[:.]/g, '-');
  const outDir = resolve(opts.out || join('bakeoff', stamp));
  mkdirSync(join(outDir, 'screenshots'), { recursive: true });
  const specs = loadSpecs(env.BAKEOFF_SPECS, opts.specs);
  const capMicros = Math.round(opts.capUsd * 1e6);
  const maxMicros = Number(env.AGENT_MAX_MICROS) > 0 ? Math.floor(Number(env.AGENT_MAX_MICROS)) : AGENT.maxMicros;
  const dataDir = mkdtempSync(join(tmpdir(), 'i7-bake-'));
  const sql = pgliteSql(await memoryDatabase());
  const key = opts.fake ? null : vertexKey();
  if (!opts.fake && !key) throw new Error('no VERTEX_API_KEY (and none in the keyring) for a real bake-off; use --fake for a free run');
  const fakeScriptPath = join(dataDir, 'fake-engine.json');
  const engines = new Map();
  // One provider set shared by every engine context, so FAKE_SCRIPT is consumed in call order across the whole bake-off
  // (CONTRACT.md v1), never restarted per engine or per run.
  const sharedProviders = opts.fake ? createProviders({ PROVIDER: 'fake', FAKE_SCRIPT: env.FAKE_SCRIPT || '', FAKE_CALL_LOG: env.FAKE_CALL_LOG || '' }) : null;
  for (const engine of opts.engines) {
    const engineEnv = opts.fake
      ? { PROVIDER: 'fake', ENGINE: 'fake', ENGINE_DATA_DIR: dataDir, FAKE_ENGINE_SCRIPT: env.FAKE_ENGINE_SCRIPT || fakeScriptPath, FAKE_SCRIPT: env.FAKE_SCRIPT || '', QUIET: '1', ENGINE_WALL_MS: env.ENGINE_WALL_MS || '' }
      : { ENGINE: engine, ENGINE_DATA_DIR: dataDir, VERTEX_API_KEY: key, QUIET: '1', OPENCODE_IMAGE: env.OPENCODE_IMAGE || '', OPENHANDS_IMAGE: env.OPENHANDS_IMAGE || '', ENGINE_WALL_MS: env.ENGINE_WALL_MS || '' };
    for (const k of Object.keys(engineEnv)) if (engineEnv[k] === '') delete engineEnv[k];
    const ctx = createContext({ env: engineEnv, sql, ...(sharedProviders ? { providers: sharedProviders } : {}) });
    ctx.dataDir = dataDir;
    engines.set(engine, createEngine(ctx));
  }
  const { chromium } = await import('playwright');
  const { launchBrowser } = await import('../e2e/browser.mjs');
  const browser = await launchBrowser(chromium);
  const server = await startBundleServer();
  // Real runs always use the E3 book; a fake run uses one only when BAKEOFF_TALLY names it (tests).
  const tallyPath = env.BAKEOFF_TALLY || (opts.fake ? null : DEFAULT_TALLY);
  const label = outDir.split('/').pop();
  const runs = [];
  let totalMicros = 0;
  let capped = false;
  try {
    for (const spec of specs) {
      for (const engineName of opts.engines) {
        const base = { order: runs.length + 1, engine: engineName, specId: spec.id };
        // Hard stop: never start a run whose approved maximum could take the metered total past the cap.
        const book = tallyPath ? readTally(tallyPath).e3 : null;
        const overE3 = book ? book.spentMicros + maxMicros > book.capMicros : false;
        if (capped || overE3 || totalMicros + maxMicros > capMicros) {
          capped = true;
          if (overE3) log(`E3 book: $${(book.spentMicros / 1e6).toFixed(4)} spent of $${(book.capMicros / 1e6).toFixed(2)}; another run could pass it`);
          runs.push({ ...base, state: 'skipped_cap', error: null, micros: 0, calls: 0, wallMs: 0, files: { count: 0, bytes: 0 }, bundleOk: false, quality: null });
          log(`${engineName} ${spec.id}: skipped (cap)`);
          continue;
        }
        const engine = engines.get(engineName);
        const runId = `bake-${engineName}-${spec.id}-${createHash('sha256').update(stamp).digest('hex').slice(0, 8)}`;
        if (opts.fake && !env.FAKE_ENGINE_SCRIPT) writeFileSync(fakeScriptPath, JSON.stringify(fakeScriptFor(spec)));
        const t0 = Date.now();
        await engine.start({ runId, projectId: 'bakeoff', approvalId: `bakeoff-${spec.id}`, specHash: createHash('sha256').update(JSON.stringify(spec)).digest('hex'),
          spec: engineSpec(spec), maxMicros, tier: 'best' });
        let st;
        for (;;) {
          st = await engine.status(runId);
          if (!LIVE.includes(st.state)) break;
          if (Date.now() - t0 > 15 * 60_000) { await engine.stop(runId); st = await engine.status(runId); break; }
          await new Promise((r) => setTimeout(r, opts.fake ? 50 : 1000));
        }
        const wallMs = Date.now() - t0;
        const micros = await engine.spent(runId);
        totalMicros += micros;
        const calls = Number((await sql('SELECT calls FROM engine_runs WHERE run_id = $1', [runId]))[0]?.calls || 0);
        const files = st.state === 'ready' ? await engine.files(runId) : [];
        const run = { ...base, runId, state: st.state, error: st.error ? { code: st.error.code } : null, micros, calls, wallMs,
          files: { count: files.length, bytes: files.reduce((n, f) => n + f.content.length, 0) }, bundleOk: st.state === 'ready', quality: null };
        if (run.bundleOk) {
          const shot = join(outDir, 'screenshots', `${engineName}-${spec.id}.png`);
          try { run.quality = await qualityChecks({ browser, server, runId, files, spec, screenshotPath: shot, settleMs: opts.fake ? 1500 : 5000 }); }
          catch (error) { run.quality = { passed: false, error: String(error?.message || error).split('\n')[0].slice(0, 200) }; }
        }
        runs.push(run);
        if (tallyPath) recordE3(tallyPath, [run], label);
        log(`${engineName} ${spec.id}: ${run.state}${run.error ? ` (${run.error.code})` : ''}, $${(micros / 1e6).toFixed(4)}, ${calls} calls, ${(wallMs / 1000).toFixed(0)} s, checks ${run.quality?.passed ? 'passed' : 'not passed'}`);
      }
    }
  } finally {
    for (const e of engines.values()) await e.close?.();
    await server.close();
    await browser.close().catch(() => {});
  }
  const result = { startedAt, fake: !!opts.fake, engines: opts.engines, specs: specs.map((s) => s.id), capUsd: opts.capUsd, maxMicrosPerRun: maxMicros,
    capRule: 'Before each run: if the metered total so far plus maxMicrosPerRun would pass the cap, or the E3 book (tally.e3 in spike-out/engine-real-spend.json) plus maxMicrosPerRun would pass e3.capMicros, that run and every later one is skipped_cap.',
    e3Book: tallyPath ? (({ spentMicros, capMicros }) => ({ path: tallyPath, spentMicros, capMicros }))(readTally(tallyPath).e3) : null,
    runOrder: runs.map((r) => `${r.order}. ${r.engine}/${r.specId}`), totalMicros, runs, recommendation: recommend(runs, opts.engines) };
  writeFileSync(join(outDir, 'results.json'), `${JSON.stringify(result, null, 2)}\n`);
  writeFileSync(join(outDir, 'report.md'), reportMd(result));
  return { outDir, result };
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('/bin/bakeoff.mjs')) {
  try {
    const bf = process.argv.indexOf('--backfill');
    if (bf > 0) {
      const files = process.argv.slice(bf + 1);
      if (!files.length) throw new Error('--backfill needs one or more results.json paths');
      for (const f of files) console.log(`${f}: added $${(backfillE3(DEFAULT_TALLY, f) / 1e6).toFixed(4)}`);
      console.log(`E3 book: $${(readTally(DEFAULT_TALLY).e3.spentMicros / 1e6).toFixed(4)}`);
      process.exit(0);
    }
    const opts = parseArgs(process.argv.slice(2));
    const { outDir, result } = await runBakeoff(opts);
    console.log(`\n${result.recommendation.winner ? `Recommended: ${result.recommendation.winner}` : 'No recommendation (tie)'}. Metered total $${(result.totalMicros / 1e6).toFixed(4)}. Wrote ${outDir}/results.json and report.md.`);
    process.exit(0);
  } catch (error) {
    console.error(`bakeoff: ${error.message}`);
    process.exit(1);
  }
}
