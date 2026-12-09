// Spike metering proxy. Runs on the HOST, listens on a Unix socket, and is the
// only way the locked container reaches a model. It forwards Gemini
// generateContent calls to Vertex (publisher endpoint), swapping the run token
// the agent holds for the real key, and meters every response's usage at the
// padded price table (lib/caps.mjs 'flash': $1/M in, $6/M out, thoughts count
// as output). The agent's own cost reports are never read.
//
// Env (the key comes only from env, never printed or written):
//   VERTEX_API_KEY      provider key
//   GW_SOCKET           Unix socket path to listen on
//   GW_RUN_TOKEN        the one run token this proxy accepts (403 otherwise)
//   GW_LEDGER           JSON file holding total spend across spike runs
//   GW_TOTAL_CAP_MICROS hard cap across all runs (default 2_000_000 = $2.00)
//   GW_RUN_CAP_MICROS   cap for this run
//   GW_STATS            JSON file this proxy rewrites with per-run stats
import http from 'node:http';
import fs from 'node:fs';
import { PRICES } from '../lib/caps.mjs';

const KEY = process.env.VERTEX_API_KEY;
const SOCK = process.env.GW_SOCKET;
const TOKEN = process.env.GW_RUN_TOKEN;
const LEDGER = process.env.GW_LEDGER;
const STATS = process.env.GW_STATS;
const TOTAL_CAP = Number(process.env.GW_TOTAL_CAP_MICROS || 2_000_000);
const RUN_CAP = Number(process.env.GW_RUN_CAP_MICROS || 750_000);
const MODEL = 'gemini-3.8-flash';
const UPSTREAM = 'https://aiplatform.googleapis.com/v1/publishers/google';
const PRICE = PRICES.flash; // dollars per million tokens == micros per token
if (!KEY || !SOCK || !TOKEN || !LEDGER || !STATS) {
  console.error('proxy: missing env');
  process.exit(2);
}

const readLedger = () => { try { return JSON.parse(fs.readFileSync(LEDGER, 'utf8')); } catch { return { spentMicros: 0, calls: 0 }; } };
const ledger = readLedger();
const run = { calls: 0, refused: 0, promptTokens: 0, outputTokens: 0, thoughtTokens: 0, spentMicros: 0, reservedMicros: 0, errors: 0 };
const save = () => {
  fs.writeFileSync(LEDGER, JSON.stringify(ledger));
  fs.writeFileSync(STATS, JSON.stringify(run));
};
save();

function usageFrom(text) {
  // Non-stream: one JSON object (or an array of chunks). Stream: SSE "data:"
  // lines. The last usageMetadata wins. usageMetadata holds nested arrays, so
  // parse whole JSON values rather than pattern-matching.
  const objs = [];
  try {
    const v = JSON.parse(text);
    objs.push(...(Array.isArray(v) ? v : [v]));
  } catch {
    for (const line of text.split('\n')) {
      const s = line.startsWith('data:') ? line.slice(5).trim() : '';
      if (s) { try { objs.push(JSON.parse(s)); } catch {} }
    }
  }
  const withUsage = objs.filter((o) => o && o.usageMetadata);
  return withUsage.length ? withUsage[withUsage.length - 1].usageMetadata : null;
}

function deny(res, code, msg) {
  run.refused++;
  save();
  res.writeHead(code, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ error: { code, message: msg } }));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://gw');
  const m = url.pathname.match(/^\/v1\/publishers\/google\/models\/([^/:]+):(generateContent|streamGenerateContent)$/);
  if (req.method !== 'POST' || !m) return deny(res, 404, 'not a model route');
  if (m[1] !== MODEL) return deny(res, 403, 'model not allowed');
  if (req.headers['x-goog-api-key'] !== TOKEN) return deny(res, 403, 'unknown run');
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = Buffer.concat(chunks);
  // Reserve before forwarding: ~3 bytes per input token, plus a full output.
  let maxOut = 8192;
  try { maxOut = JSON.parse(body).generationConfig?.maxOutputTokens || 8192; } catch {}
  const reserve = Math.ceil((body.length / 3) * PRICE.input + maxOut * PRICE.output);
  if (ledger.spentMicros + reserve > TOTAL_CAP) return deny(res, 402, 'total spike cap reached');
  if (run.spentMicros + reserve > RUN_CAP) return deny(res, 402, 'run cap reached');
  run.reservedMicros = reserve;
  run.calls++;
  const qs = new URLSearchParams(url.searchParams);
  qs.delete('key');
  const target = `${UPSTREAM}/models/${MODEL}:${m[2]}${qs.toString() ? '?' + qs : ''}`;
  let status = 502, text = '', ctype = 'application/json';
  try {
    const up = await fetch(target, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': KEY },
      body,
      signal: AbortSignal.timeout(180_000),
    });
    status = up.status;
    ctype = up.headers.get('content-type') || ctype;
    text = await up.text();
  } catch (e) {
    text = JSON.stringify({ error: { code: 502, message: 'upstream unreachable' } });
  }
  const u = usageFrom(text);
  let cost;
  if (u) {
    const p = u.promptTokenCount || 0, o = u.candidatesTokenCount || 0, t = u.thoughtsTokenCount || 0;
    run.promptTokens += p; run.outputTokens += o; run.thoughtTokens += t;
    cost = Math.ceil(p * PRICE.input + (o + t) * PRICE.output);
  } else {
    // Sent but unmetered (error or no usage): charge the full reserve.
    run.errors++;
    cost = reserve;
  }
  run.spentMicros += cost;
  run.reservedMicros = 0;
  ledger.spentMicros += cost;
  ledger.calls++;
  save();
  console.log(`proxy call=${run.calls} status=${status} costMicros=${cost} runMicros=${run.spentMicros} totalMicros=${ledger.spentMicros}`);
  res.writeHead(status, { 'content-type': ctype });
  res.end(text);
});

try { fs.unlinkSync(SOCK); } catch {}
server.listen(SOCK, () => {
  fs.chmodSync(SOCK, 0o666);
  console.log('proxy ready');
});
const stop = () => { server.close(); try { fs.unlinkSync(SOCK); } catch {} process.exit(0); };
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
