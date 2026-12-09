// The engine worker as a process (CONTRACT_HOSTING section 6): `node bin/engine-worker.mjs`, no arguments, until SIGTERM,
// on ENGINE=fake, against a real Postgres that the app (ENGINE_REMOTE=1) also uses. The worker logs in as i7_worker,
// created by ops/oracle/i7_worker_role.sql exactly as the owner runs it (psql's password variable filled in).
// Opt-in with DOCKER_TESTS=1: it starts one throwaway postgres container, removed in `after`.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer, newProject, approveAndBuild, waitStatus } from './helpers.mjs';
import { goodSteps } from './best-fixtures.mjs';
import { migrationFiles, MIGRATIONS_DIR } from '../lib/migrate.mjs';

const docker = process.env.DOCKER_TESTS === '1';
const IMAGE = process.env.PG_TEST_IMAGE || 'postgres:16-alpine';
const haveImage = docker && spawnSync('docker', ['image', 'inspect', IMAGE], { stdio: 'ignore' }).status === 0;
const skip = !docker ? 'set DOCKER_TESTS=1 (starts a postgres container)' : (!haveImage ? `image ${IMAGE} missing` : false);
const WORKER = fileURLToPath(new URL('../bin/engine-worker.mjs', import.meta.url));
const ROLE_SQL = fileURLToPath(new URL('../ops/oracle/i7_worker_role.sql', import.meta.url));

let name = null;
let port = null;
let s = null;
let child = null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

before(async () => {
  if (skip) return;
  name = `i7-pgtest-${process.pid}`;
  const run = spawnSync('docker', ['run', '-d', '--rm', '--name', name, '-e', 'POSTGRES_PASSWORD=owner-pw', '-p', '127.0.0.1::5432', '--memory', '512m', IMAGE], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  port = Number(spawnSync('docker', ['port', name, '5432/tcp'], { encoding: 'utf8' }).stdout.trim().split(':').pop());
  for (let i = 0; ; i++) {
    if (spawnSync('docker', ['exec', name, 'pg_isready', '-U', 'postgres', '-h', '127.0.0.1'], { stdio: 'ignore' }).status === 0) break;
    if (i > 120) throw new Error('postgres did not start');
    await sleep(250);
  }
  await sleep(500);
  const { default: pg } = await import('pg');
  const owner = new pg.Client({ connectionString: `postgresql://postgres:owner-pw@127.0.0.1:${port}/postgres` });
  await owner.connect();
  try {
    for (const f of migrationFiles()) await owner.query(readFileSync(join(MIGRATIONS_DIR, f), 'utf8'));
    // What psql -v i7_worker_password=... does to the file's one variable.
    await owner.query(readFileSync(ROLE_SQL, 'utf8').replace(":'i7_worker_password'", "'worker-pw'"));
  } finally { await owner.end(); }
});

after(async () => {
  if (child && child.exitCode === null) { try { process.kill(child.pid, 'SIGKILL'); } catch {} }
  if (s) await s.close().catch(() => {});
  if (name) spawnSync('docker', ['rm', '-f', name], { stdio: 'ignore' });
});

test('node bin/engine-worker.mjs on ENGINE=fake runs a Best build the app queued, as i7_worker, and stops on SIGTERM', { skip, timeout: 120_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'i7-wproc-'));
  const engineScript = join(dir, 'engine.json');
  writeFileSync(engineScript, JSON.stringify(goodSteps()));
  const ownerUrl = `postgresql://postgres:owner-pw@127.0.0.1:${port}/postgres`;
  s = await startServer({ DATABASE: '', DATABASE_URL: ownerUrl, ENGINE: 'fake', ENGINE_REMOTE: '1', FAKE_ENGINE_SCRIPT: engineScript, ENGINE_POLL_MS: '20' });
  const { client, id } = await newProject(s);
  const { build } = await approveAndBuild(client, id, { tier: 'best' });
  assert.equal(build.status, 202, JSON.stringify(build.data));
  await sleep(300);
  assert.equal((await client.get(`/api/projects/${id}/status`)).data.status, 'queued');

  let log = '';
  child = spawn(process.execPath, [WORKER], {
    env: { PATH: process.env.PATH, HOME: process.env.HOME, DATABASE_URL: ownerUrl, I7_WORKER_DATABASE_URL: `postgresql://i7_worker:worker-pw@127.0.0.1:${port}/postgres`,
      ENGINE: 'fake', FAKE_ENGINE_SCRIPT: engineScript, PROVIDER: 'fake', FAKE_SCRIPT: join(dir, 'none.json'), ENGINE_DATA_DIR: join(dir, 'data'),
      ENGINE_POLL_MS: '20', WORKER_POLL_MS: '100', WORKER_SECRET: 'worker-secret', GIFT_ORIGIN: s.giftOrigin, QUIET: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  const st = await waitStatus(client, id, { timeoutMs: 60_000 }).catch((e) => { throw new Error(`${e.message}\n${log}`); });
  assert.equal(st.data.status, 'done', `${JSON.stringify(st.data)}\n${log}`);
  assert.equal(st.data.kind, 'agent_build');
  assert.ok(st.data.events.some((e) => e.kind === 'done'));
  assert.equal((await fetch(st.data.rawUrl)).status, 200);
  assert.equal(child.exitCode, null, 'still running after the job');

  const exited = new Promise((r) => child.once('exit', (code, signal) => r({ code, signal })));
  process.kill(child.pid, 'SIGTERM');
  const out = await Promise.race([exited, sleep(15_000).then(() => null)]);
  assert.deepEqual(out, { code: 0, signal: null }, log);
});
