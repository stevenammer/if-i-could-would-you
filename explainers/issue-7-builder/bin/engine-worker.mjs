#!/usr/bin/env node
// The Issue 7 engine worker (CONTRACT_HOSTING section 2): the only process that runs Best jobs once the app has
// ENGINE_REMOTE=1. It connects to the builder's DB with its own role, claims agent_build jobs one at a time with the
// app's own claim (queued, or running with a stale heartbeat), heartbeats every 15 s, and runs each through the same
// runJob/createEngine path the app used in process: the metering gateway here, the same ledger, the same sandbox.
// Results land in the same tables, so status, preview, share and download on Netlify are unchanged.
//
//   node bin/engine-worker.mjs              (systemd: ops/oracle/i7-engine-worker.service, env in /etc/i7-worker/worker.env)
//
// Env: DATABASE_URL, or I7_WORKER_DATABASE_URL (the i7_worker role) in production; ENGINE=fake|openhands|opencode
// (fake takes the same FAKE_ENGINE_SCRIPT / PROVIDER=fake / FAKE_SCRIPT env as the app), OPENHANDS_IMAGE / OPENCODE_IMAGE (pinned
// image ids), ENGINE_DATA_DIR, the provider key(s) for the gateway and the Fast moderation ladder, GIFT_ORIGIN,
// I7_SECRET (the app's secret, so preview capabilities match), DECOY_AWS / DECOY_SSH / DECOY_ENV (host decoy paths),
// TRIPWIRE_SOCKET (where the host watcher reports decoy reads), HONEY_PORT, WORKER_POLL_MS, WORKER_HEARTBEAT_MS.
import { createServer } from 'node:net';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createContext, isDeployed } from '../lib/context.mjs';
import { runJob } from '../lib/jobs.mjs';
import { killSwitchOn } from '../lib/engine/incidents.mjs';
import { startHoneyEndpoint, plantHostDecoys, reportFileAccess } from '../lib/engine/honey.mjs';

export const DEFAULT_IDLE_POLL_MS = 600_000;
const STALE_MS = 60_000; // the app's own stale-heartbeat window (lib/jobs.mjs)

// Why the worker must not touch a running build: the incident kill switch (or BUILDER_KILL), or pause generation.
export async function stopReason(ctx) {
  if (ctx.env.BUILDER_KILL === '1' || (await killSwitchOn(ctx.sql))) return 'kill';
  if (await ctx.switchOn('pause_generation')) return 'paused';
  return null;
}

export function createWorker({ env = process.env, sql, providers, log = () => {}, clock } = {}) {
  const ctx = createContext({ env: { ...env, ENGINE_REMOTE: '' }, sql, providers, log, clock, enqueue: () => {} });
  ctx.engineWorker = true;
  const heartbeatMs = Number(env.WORKER_HEARTBEAT_MS) || 15_000;
  // How long an idle worker waits before it looks for work again. Every look is a query, and a query every few
  // seconds kept the hosted database awake (and billing) around the clock. Ten minutes gives it room to sleep
  // between looks. Back-to-back jobs don't wait: after a claim the loop looks again at once. The cost is that the
  // first build after a quiet stretch can wait up to this long to start; set WORKER_POLL_MS lower to trade money
  // for speed (the old default was 3000).
  const pollMs = Number(env.WORKER_POLL_MS) || DEFAULT_IDLE_POLL_MS;
  let current = null; // { id, attempts } of the job this worker holds
  let stopping = false;
  let loop = null;
  let wake = null;

  ctx.onClaim = (job) => { current = { id: job.id, attempts: Number(job.attempts) }; };
  // Between steps only the kill switch stops a job; a pause turned on mid-job lets it finish (section 6).
  ctx.betweenSteps = async () => ((await stopReason(ctx)) === 'kill' ? 'kill' : null);

  // Before every claim: the kill switch and pause switch, then every other reason the app would rest (date, caps).
  async function claimBlocker() {
    return (await stopReason(ctx)) || (await ctx.restReason());
  }

  async function heartbeat() {
    if (!current) return;
    await sql(`UPDATE jobs SET heartbeat_at = $3::timestamptz WHERE id = $1 AND attempts = $2 AND status = 'running'`,
      [current.id, current.attempts, ctx.clock.now().toISOString()]).catch((e) => log('heartbeat', e?.message));
  }

  // One claim attempt. Runs at most one job to its end and reports what happened.
  async function tick() {
    const blocked = await claimBlocker();
    if (blocked) return { claimed: false, reason: blocked };
    const stale = new Date(ctx.clock.now().getTime() - STALE_MS).toISOString();
    const rows = await sql(`SELECT id FROM jobs WHERE kind = 'agent_build'
      AND (status = 'queued' OR (status = 'running' AND (heartbeat_at IS NULL OR heartbeat_at < $1::timestamptz)))
      ORDER BY seq LIMIT 10`, [stale]);
    for (const { id } of rows) {
      if (stopping) break;
      current = null;
      const timer = setInterval(() => { heartbeat(); }, heartbeatMs);
      let result;
      try { result = await runJob(ctx, id); } finally { clearInterval(timer); current = null; }
      if (result.reason === 'busy' || result.reason === 'finished' || result.reason === 'missing') continue;
      return { claimed: true, jobId: id, result };
    }
    return { claimed: false, reason: 'idle' };
  }

  async function run() {
    while (!stopping) {
      let out;
      try { out = await tick(); } catch (error) { log('tick', error?.message); out = { claimed: false }; }
      if (out.claimed || stopping) continue;
      await new Promise((r) => { wake = r; setTimeout(r, pollMs); });
      wake = null;
    }
  }

  return {
    ctx, tick, heartbeat, pollMs,
    get current() { return current; },
    start() { loop ??= run(); return loop; },
    async stop() {
      stopping = true;
      wake?.();
      await ctx.engine.close().catch(() => {});
      // A job cut off here keeps running in the DB with a stale heartbeat: the next claim resumes or fails it.
      await Promise.race([loop, new Promise((r) => setTimeout(r, 5_000).unref())]);
    },
  };
}

// The host side: the loopback honey endpoint, the decoy files, and a Unix socket where the root tripwire watcher
// (ops/oracle/i7-tripwire-watch.mjs) reports a read of a watched path. A report of a decoy records an incident and
// sets the kill switch; anything else is ignored.
export async function startHostTripwires(ctx, { socketPath, honeyPort = 0, decoys = {}, decoyDir }) {
  const honey = await startHoneyEndpoint(ctx, { port: honeyPort });
  ctx.honeyUrl = honey.url;
  const files = await plantHostDecoys(ctx, decoyDir || join(ctx.dataDir || tmpdir(), 'honey'), honey.url, decoys);
  let server = null;
  if (socketPath) {
    mkdirSync(dirname(socketPath), { recursive: true });
    rmSync(socketPath, { force: true });
    server = createServer((sock) => {
      let buf = '';
      sock.setEncoding('utf8');
      sock.on('data', (d) => {
        buf += d;
        if (buf.length > 8192) { sock.destroy(); return; }
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i); buf = buf.slice(i + 1);
          let path = null;
          try { path = JSON.parse(line).path; } catch { path = null; }
          if (typeof path !== 'string') { sock.write('bad\n'); continue; }
          reportFileAccess(ctx, path).then((hit) => sock.write(hit ? 'tripped\n' : 'ignored\n'), () => sock.write('error\n'));
        }
      });
      sock.on('error', () => {});
    });
    await new Promise((r, j) => { server.once('error', j); server.listen(socketPath, r); });
    chmodSync(socketPath, 0o600);
  }
  return {
    honeyUrl: honey.url, files,
    async close() { await honey.close(); if (server) await new Promise((r) => server.close(() => r())); },
  };
}

// Engine containers left by a worker that died: nothing else on this host runs them, so they all go.
export function removeLeftoverContainers() {
  const ps = spawnSync('docker', ['ps', '-aq', '--filter', 'name=^i7-run-'], { encoding: 'utf8' });
  const ids = String(ps.stdout || '').split('\n').filter(Boolean);
  if (ids.length) spawnSync('docker', ['rm', '-f', ...ids], { stdio: 'ignore' });
  return ids.length;
}

async function main() {
  const env = process.env; // on Oracle, /etc/i7-worker/host.env sets I7_DEPLOYED=1 (no random secret)
  const log = (...a) => console.error('[i7-worker]', ...a.map((x) => String(x).slice(0, 300)));
  // Section 6: DATABASE_URL, which I7_WORKER_DATABASE_URL overrides in production.
  const url = env.I7_WORKER_DATABASE_URL || env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL (or I7_WORKER_DATABASE_URL) is not set');
  const kind = String(env.ENGINE || 'fake').toLowerCase();
  if (!['fake', 'openhands', 'opencode'].includes(kind)) throw new Error('ENGINE must be fake, openhands or opencode');
  if (isDeployed(env)) {
    for (const name of ['DECOY_AWS', 'DECOY_SSH', 'DECOY_ENV', 'TRIPWIRE_SOCKET', 'ENGINE_DATA_DIR']) if (!env[name]) throw new Error(`${name} is not set (see /etc/i7-worker/host.env)`);
  }
  const { urlSql } = await import('../lib/db.mjs');
  const sql = await urlSql(url);
  if (kind !== 'fake') {
    const left = removeLeftoverContainers();
    if (left) log(`removed ${left} leftover engine container(s)`);
  }
  // Its own data folder; results go through the DB only. Locally, decoys default to a folder under it.
  const dataDir = env.ENGINE_DATA_DIR || mkdtempSync(join(tmpdir(), 'i7-worker-'));
  env.ENGINE_DATA_DIR = dataDir;
  const decoyDir = env.DECOY_DIR || join(dataDir, 'honey');
  const worker = createWorker({ env, sql, log });
  const host = await startHostTripwires(worker.ctx, {
    socketPath: env.TRIPWIRE_SOCKET || null, honeyPort: Number(env.HONEY_PORT) || 0,
    decoys: { aws: env.DECOY_AWS, ssh: env.DECOY_SSH, env: env.DECOY_ENV }, decoyDir,
  });
  log(`engine ${worker.ctx.engine.kind}, honey ${host.honeyUrl}, ${host.files.length} decoys, tripwire socket ${env.TRIPWIRE_SOCKET || 'off'}`);
  let closing = false;
  const shutdown = async (signal) => {
    if (closing) return;
    closing = true;
    log(`${signal}: stopping (a running job is left with a stale heartbeat for the next claim)`);
    await worker.stop().catch(() => {});
    await host.close().catch(() => {});
    await sql.end?.().catch(() => {});
    process.exit(0);
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  await worker.start();
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => { console.error('[i7-worker] fatal', error?.message || error); process.exit(1); });
}
