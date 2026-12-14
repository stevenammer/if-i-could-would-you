// Local dev and test server: the builder at http://127.0.0.1:<port> and the gift site at http://127.0.0.1:<port+1>
// (a different origin), one process, the same handlers the Netlify functions use.
//   node dev-server.mjs --port 8870        PROVIDER=fake DATABASE=pglite (in memory) by default when no key is set
// Env (CONTRACT v2): PROVIDER, FAKE_SCRIPT, FAKE_CALL_LOG, DATABASE=pglite | DATABASE_URL, TURNSTILE_SECRET, WORKER_SECRET,
// ADMIN_TOKEN, BUILDER_KILL, NOW, GIFT_ORIGIN, BUILDER_ORIGIN, TEST_HOOKS.
import { createServer } from 'node:http';
import { readFileSync, statSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createContext } from './lib/context.mjs';
import { createBuilderApp } from './lib/app.mjs';
import { createGiftApp } from './lib/gift-app.mjs';
import { pgliteSql, productionSql } from './lib/db.mjs';
import { applyMigrations, memoryDatabase } from './lib/migrate.mjs';
import { builderHeaders, DENIED_PERMISSIONS_POLICY } from './lib/headers.mjs';
import { startHoney } from './lib/engine/honey.mjs';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';

const here = fileURLToPath(new URL('.', import.meta.url));
const BUILDER_PUBLIC = join(here, 'public');
const GIFT_PUBLIC = join(here, '..', 'issue-7-gifts', 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.md': 'text/markdown; charset=utf-8', '.txt': 'text/plain; charset=utf-8' };
// The browser also needs the privacy screen (it runs while typing). Only these lib files are served.
const SHARED_LIB = new Map([['/lib/privacy.mjs', join(here, 'lib', 'privacy.mjs')], ['/lib/vendor/sss-privacy-formats.js', join(here, 'lib', 'vendor', 'sss-privacy-formats.js')]]);

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

async function toRequest(req, origin) {
  const chunks = [];
  let size = 0;
  // A file upload can be up to 6 MB (CONTRACT_HOSTING section 4). Past 7 MB the body is cut and the request is marked too large, so
  // the route answers 413 instead of reading a truncated body.
  let tooLarge = false;
  for await (const chunk of req) { size += chunk.length; if (size > 7 * 1024 * 1024) { tooLarge = true; continue; } chunks.push(chunk); }
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v); else if (Array.isArray(v)) headers.set(k, v.join(', '));
  const body = ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks);
  const request = new Request(new URL(req.url, origin), { method: req.method, headers, body });
  // Simulate Netlify's platform context.ip: on loopback only, a test may name the platform IP
  // with the header Netlify itself sets; production code trusts __ip over every header, and a
  // non-loopback caller here gets its socket address, never a header it chose.
  const loopback = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
  request.__ip = (loopback && headers.get('x-nf-client-connection-ip')) || req.socket.remoteAddress;
  if (tooLarge) request.__tooLarge = true;
  return request;
}

async function send(res, response) {
  const headers = {};
  response.headers.forEach((v, k) => { if (k !== 'set-cookie') headers[k] = v; });
  const cookies = response.headers.getSetCookie?.() || [];
  if (cookies.length) headers['set-cookie'] = cookies;
  res.writeHead(response.status, headers);
  res.end(Buffer.from(await response.arrayBuffer()));
}

function serveStatic(res, root, pathname, extraHeaders) {
  let file = pathname === '/' ? '/index.html' : pathname;
  if (SHARED_LIB.has(file) && root === BUILDER_PUBLIC) file = SHARED_LIB.get(file);
  else {
    file = normalize(join(root, file));
    if (!file.startsWith(root)) { res.writeHead(403); return res.end(); }
  }
  try {
    if (statSync(file).isDirectory()) file = join(file, 'index.html');
    const body = readFileSync(file);
    res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream', ...extraHeaders });
    res.end(body);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', ...extraHeaders });
    res.end('Not found');
  }
}

export async function startDevServer({ port = 8870, host = '127.0.0.1', env = process.env, log = console.log } = {}) {
  const builderOrigin = env.BUILDER_ORIGIN || `http://${host}:${port}`;
  const giftOrigin = env.GIFT_ORIGIN || `http://${host}:${port + 1}`;
  const merged = { ...env, BUILDER_ORIGIN: builderOrigin, GIFT_ORIGIN: giftOrigin };
  if (!merged.PROVIDER && !merged.VERTEX_API_KEY) merged.PROVIDER = 'fake';
  if (!merged.ENGINE) merged.ENGINE = 'fake';
  if (!merged.ENGINE_DATA_DIR) merged.ENGINE_DATA_DIR = mkdtempSync(join(tmpdir(), 'i7-data-'));
  let sql;
  if (merged.DATABASE_URL && merged.DATABASE !== 'pglite') {
    process.env.NETLIFY_DB_URL ??= merged.DATABASE_URL;
    sql = productionSql();
    if (merged.MIGRATE === '1') {
      const { getDatabase } = await import('@netlify/database');
      await applyMigrations({ exec: (text) => getDatabase().pool.query(text) });
    }
  } else {
    sql = pgliteSql(await memoryDatabase());
  }
  const ctx = createContext({ env: merged, sql, log: (...a) => env.QUIET === '1' ? null : console.error('[i7]', ...a) });
  // Host honeytokens: decoy files beside the engine's data and a loopback honey endpoint (CONTRACT v3 section 9).
  const honey = await startHoney(ctx, { dir: join(merged.ENGINE_DATA_DIR, 'honey') });
  ctx.honeyUrl = honey.honeyUrl;
  const builder = createBuilderApp(ctx);
  const gift = createGiftApp(ctx);
  const staticHeaders = builderHeaders({ giftOrigin });

  const builderServer = createServer(async (req, res) => {
    try {
      const request = await toRequest(req, builderOrigin);
      const response = await builder(request);
      if (response) return send(res, response);
      const { pathname } = new URL(req.url, builderOrigin);
      serveStatic(res, BUILDER_PUBLIC, pathname, staticHeaders);
    } catch (error) { res.writeHead(500); res.end(String(error?.message || error)); }
  });
  const giftServer = createServer(async (req, res) => {
    try {
      const request = await toRequest(req, giftOrigin);
      const response = await gift(request);
      if (response) return send(res, response);
      const { pathname } = new URL(req.url, giftOrigin);
      if (!/^\/(g\.js|g\.css)$/.test(pathname)) { res.writeHead(404, { 'content-type': 'text/plain' }); return res.end('Not found'); }
      serveStatic(res, GIFT_PUBLIC, pathname, { 'x-content-type-options': 'nosniff', 'cache-control': 'public, max-age=300', 'permissions-policy': DENIED_PERMISSIONS_POLICY });
    } catch (error) { res.writeHead(500); res.end(String(error?.message || error)); }
  });
  // A busy port rejects (EADDRINUSE) instead of crashing the process, and nothing started here is left running.
  const listen = (server, p) => new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(p, host, () => { server.off('error', onError); resolve(); });
  });
  try {
    await listen(builderServer, port);
    await listen(giftServer, port + 1);
  } catch (error) {
    await ctx.engine.close().catch(() => {});
    await Promise.all([builderServer, giftServer].map((s) => new Promise((r) => (s.listening ? s.close(() => r()) : r()))));
    await honey.close().catch(() => {});
    throw error;
  }
  log?.(`builder ${builderOrigin}  gifts ${giftOrigin}  provider ${ctx.providers.fake ? 'fake' : 'real'}`);
  return {
    ctx, builderOrigin, giftOrigin,
    close: async () => {
      await ctx.engine.close();
      builderServer.closeAllConnections?.(); giftServer.closeAllConnections?.();
      await Promise.all([new Promise((r) => builderServer.close(r)), new Promise((r) => giftServer.close(r)), honey.close()]);
    },
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === normalize(process.argv[1])) {
  const port = Number(arg('port', process.env.PORT || 8870));
  startDevServer({ port }).catch((error) => { console.error(error); process.exit(1); });
}
