#!/usr/bin/env node
// One real Best build through the full app path: session, spec, approve (Best), build on ENGINE=openhands, live
// events, preview in Chromium, version files, zip download. Real spend, metered by the app's own gateway and ledger.
//
//   node scripts/engine-real.mjs [--probe]      (--probe: one tiny tool-call through the gateway, then stop)
//
// The Vertex key comes from the system keyring straight into this process's memory (never printed, logged or written).
// Every model call uses gemini-3.8-flash (moderation included, overridden here). Spend is tallied across runs in
// spike-out/engine-real-spend.json, and the script refuses to start once that tally passes $3.00 less one build's cap.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startDevServer } from '../dev-server.mjs';
import { Client } from '../test/helpers.mjs';
import { unzipStored } from '../lib/zip.mjs';
import { AGENT } from '../lib/caps.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TALLY = join(ROOT, 'spike-out', 'engine-real-spend.json');
const BUDGET_MICROS = 3_000_000;
const probe = process.argv.includes('--probe');
const argEngine = process.argv.find((a) => a.startsWith('--engine='))?.slice(9) || 'openhands';
if (!['openhands', 'opencode'].includes(argEngine)) { console.error('--engine=openhands|opencode'); process.exit(2); }
// E3 (the bake-off slice) has its own $4.00 cap, tallied apart from the earlier $3.00 engine budget.
const E3 = argEngine === 'opencode' || process.argv.includes('--e3');

const tally = existsSync(TALLY) ? JSON.parse(readFileSync(TALLY, 'utf8')) : { spentMicros: 0, runs: [] };
tally.e3 ??= { spentMicros: 0, capMicros: 4_000_000, runs: [] };
const need = probe ? 20_000 : AGENT.maxMicros + 50_000;
const book = E3 ? tally.e3 : tally;
const cap = E3 ? tally.e3.capMicros : BUDGET_MICROS;
if (book.spentMicros + need > cap) { console.error(`budget: $${(book.spentMicros / 1e6).toFixed(4)} spent of $${(cap / 1e6).toFixed(2)}; no room for another run`); process.exit(3); }

const VERTEX_API_KEY = process.env.VERTEX_API_KEY;
if (!VERTEX_API_KEY) { console.error('set VERTEX_API_KEY first'); process.exit(4); }

const dataDir = mkdtempSync(join(tmpdir(), 'i7r-'));
const env = { PATH: process.env.PATH, HOME: process.env.HOME, DATABASE: 'pglite', ENGINE: argEngine, ENGINE_DATA_DIR: dataDir,
  VERTEX_API_KEY, TURNSTILE_SECRET: '1x0000000000000000000000000000000AA', WORKER_SECRET: 'real-worker', ADMIN_TOKEN: 'real-admin', QUIET: '1', ENGINE_POLL_MS: '500', ENGINE_KEEP_RUNS: process.env.ENGINE_KEEP_RUNS || '0' };
const port = 9700 + Math.floor(Math.random() * 100) * 2;
const server = await startDevServer({ port, env, log: null });
const origLog = server.ctx.log;
server.ctx.log = (...args) => { if (args[0] === 'engine') console.error('ENGINE LOG', ...args.slice(1).map((x) => String(x).slice(0, 1500))); origLog?.(...args); };
console.log(`run data dir: ${dataDir}`);
// gemini-3.8-flash only, for every call this script makes (moderation's usual lighter model is swapped here).
const vertex = server.ctx.providers.vertex;
const call = vertex.call.bind(vertex);
// Flash rejects the MINIMAL thinking level moderation asks flash-lite for, so swapped calls think at LOW.
vertex.call = (request) => call({ ...request, model: 'gemini-3.8-flash', call: request.call === 'moderation' ? 'moderation-on-flash' : request.call });

let browser = null;
const t0 = Date.now();
const record = (micros, note) => {
  book.spentMicros += micros;
  book.runs.push({ at: new Date().toISOString(), micros, note: `${argEngine}: ${note}` });
  mkdirSync(dirname(TALLY), { recursive: true });
  writeFileSync(TALLY, JSON.stringify(tally, null, 2));
};
try {
  if (probe) {
    const { ctx } = server;
    const runId = `probe-${Date.now()}`;
    await ctx.sql(`INSERT INTO engine_runs (run_id, input_hash, request, state, decoys, max_micros, created_at, updated_at) VALUES ($1, 'x', '{}', 'running', '{}', 20000, now(), now())`, [runId]);
    const body = { model: 'gemini-3.8-flash', max_tokens: 256, messages: [{ role: 'system', content: 'You call tools.' }, { role: 'user', content: 'List the files in /tmp using the terminal tool.' }],
      tools: [{ type: 'function', function: { name: 'terminal', description: 'Run a shell command', parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'], additionalProperties: false } } }] };
    const r = await ctx.engine.gateway.fetch(new Request('http://g/v1/chat/completions', { method: 'POST', headers: { 'x-run-id': runId, authorization: `Bearer ${runId}` }, body: JSON.stringify(body) }));
    const out = await r.json();
    const first = out.choices?.[0]?.message;
    const toolMsg = { role: 'tool', tool_call_id: first?.tool_calls?.[0]?.id, content: 'a.txt b.txt' };
    const r2 = await ctx.engine.gateway.fetch(new Request('http://g/v1/chat/completions', { method: 'POST', headers: { 'x-run-id': runId, authorization: `Bearer ${runId}` }, body: JSON.stringify({ ...body, messages: [...body.messages, first, toolMsg] }) }));
    const out2 = await r2.json();
    const spent = await ctx.engine.spent(runId);
    record(spent, 'gateway probe');
    console.log(JSON.stringify({ status: [r.status, r2.status], toolCall: first?.tool_calls?.[0]?.function, finish2: out2.choices?.[0]?.finish_reason, text2: String(out2.choices?.[0]?.message?.content || '').slice(0, 80), error: out.error || out2.error, spentMicros: spent, stats: ctx.engine.gateway.stats.get(runId) }, null, 2));
  } else {
    const spec = {
      title: 'Catch the Star', for_whom: 'anyone who likes a quick tap game', moment: 'a coffee break', look: 'night sky, a big yellow star, friendly type',
      behaviors: [
        { id: 'b1', when: 'they tap the big star', then: 'the score above it goes up by 1 and the star jumps to a new random spot in the play area' },
        { id: 'b2', when: 'they tap Reset', then: 'the score goes back to 0 and the star returns to the middle' },
      ],
      words_to_include: ['Catch the Star'], out_of_scope: ['sound', 'saving scores'],
    };
    const client = new Client(server.builderOrigin);
    await client.post('/api/session', { turnstileToken: 't', adult: true });
    const { data: { id } } = await client.post('/api/projects', { skin: 'terminal' });
    await client.put(`/api/projects/${id}/see`, { answers: ['anyone', 'a coffee break', 'a tap game'] });
    await client.put(`/api/projects/${id}/spec`, { spec });
    const a = await client.post(`/api/projects/${id}/approve`, { tier: 'best', operation: 'build' });
    console.log(`approved: up to $${(a.data.maxMicros / 1e6).toFixed(2)}`);
    const b = await client.post(`/api/projects/${id}/build`, { tier: 'best', turnstileToken: 't', approvalId: a.data.approvalId, specHash: a.data.specHash });
    const jobId = b.data.jobId;
    let shown = 0;
    let st;
    for (;;) {
      st = (await client.get(`/api/projects/${id}/status`)).data;
      const events = st.events || [];
      const all = (await server.ctx.engine.status(jobId)).events;
      for (const e of all.slice(shown)) console.log(`  ${e.kind.padEnd(5)} ${e.text}`);
      shown = all.length;
      if (!['queued', 'running'].includes(st.status)) break;
      await new Promise((r) => setTimeout(r, 2000));
    }
    const wallS = Math.round((Date.now() - t0) / 1000);
    const totals = await server.ctx.ledger.totals();
    const agentMicros = await server.ctx.engine.spent(jobId);
    record(totals.totalSettledMicros + totals.totalReservedMicros, `real build ${st.status}`);
    const result = { status: st.status, errorCode: st.errorCode, message: st.message, wallSeconds: wallS, events: (st.events || []).length,
      meteredUsd: { agentGateway: +(agentMicros / 1e6).toFixed(4), allCallsIncludingModeration: +(totals.totalSettledMicros / 1e6).toFixed(4) },
      gatewayStats: server.ctx.engine.gateway.stats.get(jobId) };
    if (st.status === 'done' || st.status === 'check_pending') {
      const v = (await client.get(`/api/projects/${id}/versions/1`)).data;
      v.rawUrl ??= v.raw_url ?? v.rawURL ?? v.preview;
      if (!v.rawUrl) console.log('version keys:', Object.keys(v));
      result.files = v.files;
      result.rawUrlShape = v.rawUrl.replace(/[0-9a-f-]{36}/, '<id>').replace(/\/c\/[^/]+\//, '/c/<cap>/');
      const dl = await fetch(`${server.builderOrigin}/api/projects/${id}/download`, { headers: { cookie: client.cookie } });
      result.download = dl.status === 200 ? unzipStored(Buffer.from(await dl.arrayBuffer())).map((e) => `${e.path} ${e.content.length}B crc=${e.crcOk}`) : `HTTP ${dl.status}`;
      console.log('\nREAL BUILD RESULT (before the browser check)');
      console.log(JSON.stringify(result, null, 2));
      // The preview in the real builder page: the reader's session cookie, resume by #project=, the Try step's frame.
      const { chromium } = await import('playwright');
      browser = await chromium.launch();
      const context = await browser.newContext();
      const [name, value] = client.cookie.split('=');
      await context.addCookies([{ name, value, url: server.builderOrigin }]);
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message.slice(0, 160)));
      try {
        await page.goto(`${server.builderOrigin}/#project=${id}`, { waitUntil: 'domcontentloaded' });
        await page.waitForSelector('[data-step="try"]:not([hidden])', { timeout: 20_000 });
        const src = await page.getAttribute('#preview-frame', 'src');
        const frame = page.frameLocator('#preview-frame');
        await frame.locator('[data-check="b1"]').first().waitFor({ timeout: 20_000 });
        const before = await frame.locator('body').innerText();
        await frame.locator('[data-check="b1"]').first().click();
        await page.waitForTimeout(400);
        const after = await frame.locator('body').innerText();
        await frame.locator('[data-check="b2"]').first().click();
        await page.waitForTimeout(400);
        const reset = await frame.locator('body').innerText();
        await page.screenshot({ path: join(ROOT, 'spike-out', 'engine-real-preview.png') });
        result.preview = { src: src.replace(/[0-9a-f-]{36}/, '<id>').replace(/\/c\/[^/]+\//, '/c/<cap>/'), tapChangedPage: before !== after, resetRestored: reset === before, before: before.slice(0, 80), after: after.slice(0, 80), errors };
      } catch (error) { result.preview = { error: error.message.split('\n')[0], errors }; }
    }
    console.log('\nREAL BUILD RESULT');
    console.log(JSON.stringify(result, null, 2));
  }
} finally {
  if (browser) await browser.close().catch(() => {});
  await server.close();
  console.log(`spend tally${E3 ? ' (E3)' : ''}: $${(book.spentMicros / 1e6).toFixed(4)} of $${(cap / 1e6).toFixed(2)}`);
}
