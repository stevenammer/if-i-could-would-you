// Everything a request or a job needs, built once per process: database, ledger, providers, clock, secrets, origins.
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { CAPS } from './caps.mjs';
import { createLedger } from './ledger.mjs';
import { createProviders } from './providers/index.mjs';
import { createSearchProvider } from './search.mjs';
import { easternDay, isRestDate } from './eastern.mjs';
import { runJob } from './jobs.mjs';
import { createEngine } from './engine/index.mjs';
import { killSwitchOn } from './engine/incidents.mjs';

export function createClock(env = process.env) {
  let override = null;
  return {
    now() {
      if (override) return new Date(override.getTime());
      if (env.NOW) { const d = new Date(env.NOW); if (!Number.isNaN(d.getTime())) return d; }
      return new Date();
    },
    set(iso) { const d = new Date(iso); if (Number.isNaN(d.getTime())) throw new TypeError('bad time'); override = d; },
  };
}

export const hashText = (s) => createHash('sha256').update(String(s)).digest('hex');
export function safeEqual(a, b) {
  const x = Buffer.from(String(a)); const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}

// A fixed-window burst limiter in memory (Netlify's config.rateLimit does this job in production).
function createRateLimiter(clock) {
  const windows = new Map();
  return (bucket, subject, limit, windowMs) => {
    const now = clock.now().getTime();
    const start = Math.floor(now / windowMs) * windowMs;
    const key = `${bucket}|${subject}|${start}`;
    const n = (windows.get(key) || 0) + 1;
    windows.set(key, n);
    if (windows.size > 5000) for (const k of windows.keys()) { if (!k.endsWith(`|${start}`)) windows.delete(k); }
    return n <= limit;
  };
}

// Deployed: on Netlify (NETLIFY=true, or its CONTEXT) or on the Oracle engine worker (I7_DEPLOYED=1).
export const isDeployed = (env) => env.NETLIFY === 'true' || Boolean(env.CONTEXT) || env.I7_DEPLOYED === '1';

export function createContext({ env = process.env, sql, clock = createClock(env), providers, enqueue, log = () => {}, upstream } = {}) {
  // A random secret differs per process: on Netlify every function instance would sign raw links, seal manage codes and
  // hash networks differently. Deployed, a missing secret is a refusal to start; the random one is for local runs only.
  if (!env.I7_SECRET && !env.WORKER_SECRET && isDeployed(env)) {
    throw new Error('I7_SECRET or WORKER_SECRET must be set when deployed (Netlify or the engine worker); refusing to start with a per-process random secret.');
  }
  const secret = env.I7_SECRET || (env.WORKER_SECRET ? hashText(`i7|${env.WORKER_SECRET}`) : randomBytes(32).toString('hex'));
  const ctx = {
    env, sql, clock, log,
    // An explicit gateway upstream ({ url, key }, OpenAI-compatible) wins over the fake provider (hooks clarification, Dec 8).
    upstream: upstream || undefined,
    caps: CAPS,
    secret,
    // Without WORKER_SECRET nobody outside this process can call the worker.
    workerSecret: env.WORKER_SECRET || null,
    adminToken: env.ADMIN_TOKEN || null,
    testHooks: env.TEST_HOOKS === '1',
    builderOrigin: (env.BUILDER_ORIGIN || '').replace(/\/$/, ''),
    giftOrigin: (env.GIFT_ORIGIN || '').replace(/\/$/, ''),
    uuid: () => randomUUID(),
    // Burst limits: Netlify's config.rateLimit per route group (see netlify/functions) is the platform
    // backstop, and this in-process limiter is ON BY DEFAULT wherever deployed (Netlify/Oracle) so every
    // rate() call in the route files actually limits in production. Locally it stays opt-in
    // (RATE_LIMIT=1) so test suites from 127.0.0.1 don't trip it; RATE_LIMIT=0 is the explicit kill
    // switch anywhere. Per-instance on Netlify, so approximate -- the platform rules carry the burst.
    rateOk: env.RATE_LIMIT === '0' ? () => true
      : (env.RATE_LIMIT === '1' || isDeployed(env)) ? createRateLimiter(clock) : () => true,
    restOverride: null,
    event: async (kind, projectId = null) => { try { await sql('INSERT INTO events (kind, project_id, created_at) VALUES ($1, $2, $3::timestamptz)', [kind, projectId, clock.now().toISOString()]); } catch {} },
  };
  ctx.ledger = createLedger(sql, { caps: CAPS, now: () => clock.now() });
  ctx.providers = providers || createProviders(env, { now: () => clock.now() });
  // Bounded search (CONTRACT v4 section 4): fake, GitHub's public search, or null (not connected, nothing charged).
  ctx.search = createSearchProvider(env, { now: () => clock.now() });
  ctx.backoffMs = Number(env.BACKOFF_MS) || (ctx.providers.fake ? 40 : 1500);
  ctx.markResting = (reason) => { ctx.restOverride = { reason, until: clock.now().getTime() + 10 * 60_000 }; };
  ctx.enqueue = enqueue || ((jobId) => { setImmediate(() => { runJob(ctx, jobId).catch((e) => log('job', jobId, e?.message)); }); });

  // Short-lived owner capability for a preview: <expiry seconds>.<hmac>. The version's
  // preview_epoch is inside the HMAC (format unchanged): disabling a share bumps it, revoking
  // every preview cap issued before the disable; a fresh owner preview afterwards still works.
  ctx.previewCap = (versionId, ttlSeconds = 2 * 3600, epoch = 0) => {
    const exp = Math.floor(clock.now().getTime() / 1000) + ttlSeconds;
    const e = Number.isSafeInteger(Number(epoch)) && Number(epoch) >= 0 ? Number(epoch) : 0;
    return `${exp}.${createHmac('sha256', secret).update(`raw|${versionId}|${exp}|${e}`).digest('base64url').slice(0, 32)}`;
  };
  ctx.checkCap = (versionId, cap, epoch = 0) => {
    const m = /^(\d{9,12})\.([A-Za-z0-9_-]{32})$/.exec(String(cap || ''));
    if (!m) return false;
    if (Number(m[1]) * 1000 < clock.now().getTime()) return false;
    const e = Number.isSafeInteger(Number(epoch)) && Number(epoch) >= 0 ? Number(epoch) : 0;
    const want = createHmac('sha256', secret).update(`raw|${versionId}|${m[1]}|${e}`).digest('base64url').slice(0, 32);
    return safeEqual(want, m[2]);
  };
  ctx.rawUrl = (versionId, epoch = 0) => `${ctx.giftOrigin}/raw/${versionId}?cap=${ctx.previewCap(versionId, 2 * 3600, epoch)}`;

  // Manage codes: a hash to check, and a sealed copy so the creator can see the same code again.
  const sealKey = createHash('sha256').update(`seal|${secret}`).digest();
  ctx.codeHash = (code) => createHmac('sha256', secret).update(`code|${String(code).toUpperCase()}`).digest('hex');
  ctx.seal = (text) => {
    const iv = randomBytes(12); const c = createCipheriv('aes-256-gcm', sealKey, iv);
    const body = Buffer.concat([c.update(text, 'utf8'), c.final()]);
    return `${iv.toString('base64url')}.${body.toString('base64url')}.${c.getAuthTag().toString('base64url')}`;
  };
  ctx.unseal = (sealed) => {
    const [iv, body, tag] = String(sealed).split('.');
    const d = createDecipheriv('aes-256-gcm', sealKey, Buffer.from(iv, 'base64url'));
    d.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([d.update(Buffer.from(body, 'base64url')), d.final()]).toString('utf8');
  };

  // Salted network hashes: IPv4 /32 or IPv6 /64 per Eastern day for dollars; IPv6 /48 for the hourly build limit only.
  ctx.networkOf = (ip) => {
    const raw = String(ip || 'unknown').trim().replace(/^::ffff:/, '');
    if (raw.includes(':')) {
      const parts = expandV6(raw);
      return { n64: parts.slice(0, 4).join(':'), n48: parts.slice(0, 3).join(':'), v6: true };
    }
    return { n64: raw, n48: null, v6: false };
  };
  ctx.netHash = (ip, day) => hashText(`net|${secret}|${ctx.networkOf(ip).n64}|${day}`).slice(0, 32);
  // Only IPv6 has a /48; IPv4 clients get no /48 row (the hourly /48 limit is an IPv6 rule).
  ctx.net48Hash = (ip) => { const n = ctx.networkOf(ip); return n.v6 ? hashText(`net48|${secret}|${n.n48}`).slice(0, 32) : null; };

  ctx.switchOn = async (name) => (await sql('SELECT on_since FROM switches WHERE name = $1 AND on_since IS NOT NULL', [name])).length > 0;
  // Rest mode (6.6): kill switch, Dec 29 Eastern, the pause switch, a site cap reached, or every rung out.
  ctx.restReason = async () => {
    if (env.BUILDER_KILL === '1') return 'kill';
    if (await killSwitchOn(sql)) return 'incident'; // a host tripwire fired; builds stay off until Steven clears it
    if (isRestDate(clock.now())) return 'date';
    if (ctx.restOverride && ctx.restOverride.until > clock.now().getTime()) return ctx.restOverride.reason;
    if (await ctx.switchOn('pause_generation')) return 'paused';
    const rows = await sql('SELECT reserved_micros + settled_micros AS used FROM ledger_total WHERE id = 1');
    const floor = 250_000; // one Fast build's reserve, about 22 cents
    if (Number(rows[0]?.used || 0) + floor > CAPS.total) return 'cap_total';
    const day = await sql('SELECT reserved_micros + settled_micros AS used FROM ledger_days WHERE day_et = $1', [easternDay(clock.now())]);
    if (Number(day[0]?.used || 0) + floor > CAPS.day) return 'cap_day';
    return null;
  };
  // The agent engine behind Best (CONTRACT v3). Its gateway meters through this same ledger.
  ctx.dataDir = env.ENGINE_DATA_DIR || null;
  // CONTRACT_HOSTING: with ENGINE_REMOTE=1 (Netlify) Best jobs run only on the engine worker (bin/engine-worker.mjs),
  // which sets engineWorker and so is never itself remote.
  ctx.engineWorker = false;
  Object.defineProperty(ctx, 'engineRemote', { get: () => env.ENGINE_REMOTE === '1' && !ctx.engineWorker, enumerable: true });
  ctx.engine = createEngine(ctx);
  ctx.onKillSwitch = () => ctx.engine.haltAll('kill_switch', 'The build stopped for a safety check.');
  return ctx;
}

function expandV6(ip) {
  const clean = ip.split('%')[0];
  const [head, tail] = clean.split('::');
  const h = head ? head.split(':') : [];
  const t = tail !== undefined && tail ? tail.split(':') : [];
  const fill = tail !== undefined ? Array(Math.max(0, 8 - h.length - t.length)).fill('0') : [];
  return [...h, ...fill, ...t].map((p) => (p || '0').toLowerCase().replace(/^0+(?=.)/, ''));
}

// The one context packet (Dec 11 repair): assembled in lib/imports.mjs (pure, no cycle back into
// this module's job runner) and re-exported here, where callers look for context assembly.
export { assembleContext, assessStateView } from './imports.mjs';
