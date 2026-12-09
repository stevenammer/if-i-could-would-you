#!/usr/bin/env node
// Engine spike: prove a real coding agent can build a multi-file static app
// from a fixed spec inside a locked container, with every model call going
// through a host-side metering proxy.
//
//   node scripts/engine-spike.mjs [--engine openhands] [--run-cap-usd 0.75]
//
// Real spend. The proxy refuses past $2.00 total across all spike runs
// (ledger: spike-out/spend.json). The Vertex key is read from the system
// keyring straight into the proxy's env; it's never printed or written.
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const OUT = path.join(ROOT, 'spike-out');
const SPEC = path.join(ROOT, 'spike', 'star-spec.md');
const LEDGER = path.join(OUT, 'spend.json');
const TOTAL_CAP_MICROS = 2_000_000;
const WALL_MS = 12 * 60_000;
const MAX_ITER = 30;

const args = process.argv.slice(2);
const arg = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const engine = arg('--engine', 'openhands');
const runCapMicros = Math.round(Number(arg('--run-cap-usd', '0.75')) * 1e6);
if (engine !== 'openhands') { console.error('only --engine openhands is wired in this spike'); process.exit(2); }

const IMAGE = 'openhands-vertex:1.44.0';
const SITE = '/home/openhands/.local/lib/python3.13/site-packages';

fs.mkdirSync(OUT, { recursive: true });
const runId = `r${Date.now().toString(36)}`; // short: Unix socket paths cap at 108 bytes
const runDir = path.join(OUT, runId);
const appDir = path.join(runDir, 'app');
const gwDir = path.join(runDir, 'gw');
fs.mkdirSync(appDir, { recursive: true });
fs.chmodSync(appDir, 0o777);
fs.mkdirSync(gwDir, { recursive: true });
fs.chmodSync(gwDir, 0o777);

const spent = (() => { try { return JSON.parse(fs.readFileSync(LEDGER, 'utf8')).spentMicros; } catch { return 0; } })();
if (spent >= TOTAL_CAP_MICROS) { console.error(`spike cap reached: $${(spent / 1e6).toFixed(4)} spent`); process.exit(3); }

// Key: environment -> proxy env only.
const VERTEX_KEY = process.env.VERTEX_API_KEY;
if (!VERTEX_KEY) { console.error('set VERTEX_API_KEY first'); process.exit(4); }

const runToken = randomBytes(24).toString('hex');
const statsFile = path.join(runDir, 'proxy-stats.json');
const proxy = spawn(process.execPath, [path.join(HERE, 'metering-proxy.mjs')], {
  env: {
    PATH: process.env.PATH,
    VERTEX_API_KEY: VERTEX_KEY,
    GW_SOCKET: path.join(gwDir, 'gw.sock'),
    GW_RUN_TOKEN: runToken,
    GW_LEDGER: LEDGER,
    GW_TOTAL_CAP_MICROS: String(TOTAL_CAP_MICROS),
    GW_RUN_CAP_MICROS: String(runCapMicros),
    GW_STATS: statsFile,
  },
  stdio: ['ignore', 'pipe', 'inherit'],
});
await new Promise((resolve, reject) => {
  const t = setTimeout(() => reject(new Error('proxy did not start')), 10_000);
  proxy.stdout.on('data', (d) => {
    const s = String(d);
    if (s.includes('proxy ready')) { clearTimeout(t); resolve(); }
  });
  proxy.on('exit', (c) => reject(new Error(`proxy exited ${c}`)));
});
proxy.stdout.on('data', (d) => process.stdout.write(String(d)));

const name = `issue7-spike-${randomBytes(4).toString('hex')}`;
const lockFlags = [
  '--rm', '--name', name,
  '--network', 'none',
  '--read-only', '--tmpfs', '/tmp:rw,exec,size=256m,mode=1777', '--tmpfs', '/home/run:rw,size=64m,mode=1777',
  '--user', '10001:10001', // the image's own non-root user; its home is mode 700
  '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
  '--memory', '3g', '--memory-swap', '3g', '--pids-limit', '256',
  '-e', 'HOME=/home/run',
  '-v', `${SPEC}:/spec/spec.md:ro`,
  '-v', `${path.join(HERE, 'oh-driver.py')}:/driver/oh-driver.py:ro`,
  '-v', `${gwDir}:/gw`,
  '-v', `${appDir}:/workspace/out`,
  '-w', '/workspace/out',
  '--entrypoint', 'sh',
];
// The network probe runs in the same container, under the same flags, before the agent starts.
const probe = 'if curl -sS -m 5 -o /dev/null https://www.google.com 2>/tmp/neterr; then echo "NETPROBE open"; else echo "NETPROBE blocked: $(head -c 120 /tmp/neterr)"; fi';
const cmd = `umask 000; ${probe}; python3 /driver/oh-driver.py; chmod -R a+rwX /workspace/out`;

const t0 = Date.now();
let lines = '';
let netProbe = 'not run';
let done = null;
const events = [];
const child = spawn('docker', ['run', ...lockFlags, '-e', `RUN_TOKEN=${runToken}`, '-e', `MAX_ITER=${MAX_ITER}`, IMAGE, '-c', cmd],
  { stdio: ['ignore', 'pipe', 'pipe'] });
const onLine = (l) => {
  if (l.startsWith('NETPROBE ')) { netProbe = l.slice(9); console.log(l); }
  else if (l.startsWith('EVT ')) { const e = JSON.parse(l.slice(4)); events.push(e); console.log(`> ${e.tool} ${e.detail}`); }
  else if (l.startsWith('DONE ')) { done = JSON.parse(l.slice(5)); }
};
child.stdout.on('data', (d) => {
  lines += String(d);
  const parts = lines.split('\n');
  lines = parts.pop();
  parts.forEach(onLine);
});
let errTail = '';
child.stderr.on('data', (d) => { errTail = (errTail + String(d)).slice(-3000); });
const timer = setTimeout(() => { console.log('wall clock hit, killing'); spawnSync('docker', ['kill', name]); }, WALL_MS);
const exitCode = await new Promise((r) => child.on('exit', r));
clearTimeout(timer);
if (lines) onLine(lines);
const wallS = (Date.now() - t0) / 1000;
spawnSync('docker', ['rm', '-f', name], { stdio: 'ignore' });
proxy.kill('SIGTERM');
await new Promise((r) => proxy.on('exit', r));

// Files produced.
const files = [];
const walk = (d, rel = '') => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) walk(path.join(d, e.name), r);
    else files.push({ path: r, bytes: fs.statSync(path.join(d, e.name)).size });
  }
};
walk(appDir);

// Playwright: serve the app over loopback and load index.html.
let browser = { loaded: false, consoleErrors: [], note: '' };
if (files.some((f) => f.path === 'index.html')) {
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml' };
  const srv = http.createServer((req, res) => {
    const p = path.normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^\/+/, '') || 'index.html';
    const f = path.join(appDir, p);
    if (!f.startsWith(appDir) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' });
    fs.createReadStream(f).pipe(res);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const { chromium } = await import('playwright');
  const b = await chromium.launch();
  try {
    const page = await b.newPage();
    page.on('console', (m) => { if (m.type() === 'error') browser.consoleErrors.push(m.text().slice(0, 200)); });
    page.on('pageerror', (e) => browser.consoleErrors.push(`pageerror: ${String(e.message).slice(0, 200)}`));
    page.on('requestfailed', (r) => browser.consoleErrors.push(`requestfailed: ${r.url()}`));
    const resp = await page.goto(`http://127.0.0.1:${srv.address().port}/index.html`, { waitUntil: 'load', timeout: 15_000 });
    await page.waitForTimeout(1000);
    browser.loaded = !!resp && resp.ok();
    // Light behavior poke: click the first star-like element and see if any text changed.
    const star = page.locator('[id*="star" i], [class*="star" i]').first();
    if (await star.count()) {
      const before = await page.locator('body').innerText();
      await star.click({ timeout: 3000 }).catch(() => {});
      await page.waitForTimeout(300);
      browser.note = (await page.locator('body').innerText()) !== before ? 'star click changed the page text' : 'star click changed nothing visible';
    } else browser.note = 'no star-like element found';
  } finally {
    await b.close();
    srv.close();
  }
}

const stats = JSON.parse(fs.readFileSync(statsFile, 'utf8'));
const total = JSON.parse(fs.readFileSync(LEDGER, 'utf8'));
const summary = {
  engine,
  runId,
  containerExit: exitCode,
  agentState: done?.state ?? 'no DONE line',
  filesProduced: files,
  wallSeconds: Math.round(wallS),
  iterations: { agentActions: events.length, modelCalls: stats.calls, refused: stats.refused },
  meteredTokens: { prompt: stats.promptTokens, output: stats.outputTokens, thoughts: stats.thoughtTokens },
  estimatedUsd: { thisRun: +(stats.spentMicros / 1e6).toFixed(4), allSpikeRuns: +(total.spentMicros / 1e6).toFixed(4) },
  networkLock: netProbe,
  browser: { indexLoaded: browser.loaded, consoleErrors: browser.consoleErrors, behavior: browser.note },
};
if (!done) summary.containerStderrTail = errTail.split('\n').slice(-15).join('\n');
console.log('\nSPIKE RESULT');
console.log(JSON.stringify(summary, null, 2));
