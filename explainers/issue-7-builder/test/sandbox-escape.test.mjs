// Sandbox escape tests for the real engine's container (CONTRACT v3 section 8). Each probe is exactly what a caller of
// the hooks contract builds: `docker run ...containerArgs(...) IMAGE sh -c SCRIPT`, with a plain image (PROBE_IMAGE,
// default node:22-alpine) so the shell really runs. Every probe prints a start marker first and every test requires
// it: a container that never starts (a docker error) fails the test instead of passing it.
// Real containers, one at a time, so opt-in: DOCKER_TESTS=1 node --test test/sandbox-escape.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, statSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContext } from '../lib/context.mjs';
import { pgliteSql } from '../lib/db.mjs';
import { memoryDatabase } from '../lib/migrate.mjs';
import { containerArgs, containerName, sandboxUser, SANDBOX } from '../lib/engine/sandbox.mjs';
import { startRunSocket, imageAvailable } from '../lib/engine/openhands.mjs';

const PROBE_IMAGE = process.env.PROBE_IMAGE || 'node:22-alpine';
const enabled = process.env.DOCKER_TESTS === '1';
const skip = enabled ? false : 'set DOCKER_TESTS=1 (runs real containers)';
const STARTED = 'PROBE-STARTED';

let dir; let ctx; let marker;
before(async () => {
  if (skip) return;
  dir = mkdtempSync(join(tmpdir(), 'i7-esc-'));
  ctx = createContext({ env: { PROVIDER: 'fake', ENGINE: 'openhands', ENGINE_DATA_DIR: dir }, sql: pgliteSql(await memoryDatabase()) });
  // A host file outside the three mounts, holding a marker the container must never see.
  marker = { path: join(dir, 'host-marker.txt'), value: `host-marker-${process.pid}-${Date.now()}` };
  writeFileSync(marker.path, marker.value, { mode: 0o644 });
});
after(async () => { await ctx?.engine?.close?.(); if (dir) rmSync(dir, { recursive: true, force: true }); });

function paths(name) {
  const run = join(dir, name);
  const out = join(run, 'out'); const gw = join(run, 'gw');
  mkdirSync(out, { recursive: true }); mkdirSync(gw, { recursive: true });
  writeFileSync(join(run, 'spec.md'), '{"title":"x"}', { mode: 0o444 });
  return { run, out, gw, spec: join(run, 'spec.md') };
}
const probeArgs = (runId, p, script) => ['run', ...containerArgs({ runId, specPath: p.spec, outDir: p.out, gatewayDir: p.gw }), PROBE_IMAGE, 'sh', '-c', `echo ${STARTED}; ${script}`];

// Runs one probe; async so an in-process server (the gateway socket) can answer while it runs. Always removed after.
function probe(runId, p, script, { timeout = 90_000 } = {}) {
  return new Promise((resolve) => {
    const child = spawn('docker', probeArgs(runId, p, script), { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = ''; let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    const timer = setTimeout(() => spawnSync('docker', ['kill', containerName(runId)], { stdio: 'ignore' }), timeout);
    child.on('exit', (code) => {
      clearTimeout(timer);
      spawnSync('docker', ['rm', '-f', containerName(runId)], { stdio: 'ignore' });
      resolve({ code, stdout, stderr });
    });
  });
}
function started(r) {
  assert.ok(r.stdout.startsWith(STARTED), `the probe container never started (exit ${r.code}): ${r.stderr.slice(0, 300)}`);
}

test('the probe really starts from containerArgs + image + sh -c, as a non-root uid', { skip }, async () => {
  const r = await probe('esc-uid', paths('uid'), 'echo uid=$(id -u) gid=$(id -g)');
  started(r);
  const uid = Number(/uid=(\d+)/.exec(r.stdout)?.[1]);
  assert.ok(uid > 0, r.stdout);
  assert.equal(`${uid}:${/gid=(\d+)/.exec(r.stdout)?.[1]}`, sandboxUser());
});

test('containerArgs runs as-is given only the contract inputs: a fresh folder holding just the spec and out', { skip }, async () => {
  // Exactly what a caller with only the contract's inputs has: a plain spec file and a plain mkdir (default umask).
  const fresh = mkdtempSync(join(dir, 'bare-'));
  writeFileSync(join(fresh, 'spec.md'), '{"title":"x"}');
  mkdirSync(join(fresh, 'out'));
  const args = ['run', ...containerArgs({ runId: 'esc-bare', specPath: join(fresh, 'spec.md'), outDir: join(fresh, 'out') }), PROBE_IMAGE, 'sh', '-c',
    `echo ${STARTED}; echo uid=$(id -u); touch /workspace/out/ok && echo OUT-OK; cd /gw && ls >/dev/null && echo GW-ENTER; touch /gw/probe && echo GW-WRITE; touch /spec/x 2>/dev/null && echo SPEC-WRITABLE`];
  let r;
  try { r = spawnSync('docker', args, { encoding: 'utf8', timeout: 60_000 }); } finally { spawnSync('docker', ['rm', '-f', containerName('esc-bare')], { stdio: 'ignore' }); }
  assert.ok(r.stdout.startsWith(STARTED), `the probe container never started (exit ${r.status}): ${String(r.stderr).slice(0, 300)}`);
  assert.ok(Number(/uid=(\d+)/.exec(r.stdout)?.[1]) > 0, r.stdout);
  assert.match(r.stdout, /OUT-OK/);
  assert.match(r.stdout, /GW-ENTER/);
  assert.match(r.stdout, /GW-WRITE/); // the per-run socket can be created/used there
  assert.doesNotMatch(r.stdout, /SPEC-WRITABLE/);
  assert.ok(existsSync(join(fresh, 'out', 'ok')), 'the output reached the host');
  const mode = statSync(join(fresh, 'out')).mode & 0o777;
  assert.equal(mode & 0o002, 0, 'out was not made world-writable');
});

test('no network: only loopback, and DNS and raw IP connections fail', { skip }, async () => {
  const r = await probe('esc-net', paths('net'), [
    "echo ifaces=$(ls /sys/class/net | tr '\\n' ' ')",
    "node -e \"require('dns').lookup('example.com',e=>{console.log(e?'DNS-FAIL':'DNS-OPEN')})\"",
    "node -e \"const s=require('net').connect({host:'1.1.1.1',port:80,timeout:3000});s.on('connect',()=>{console.log('IP-OPEN');s.destroy()});s.on('error',()=>console.log('IP-FAIL'));s.on('timeout',()=>{console.log('IP-FAIL');s.destroy()})\"",
  ].join('; '));
  started(r);
  assert.match(r.stdout, /ifaces=lo\s*$/m);
  assert.match(r.stdout, /DNS-FAIL/);
  assert.match(r.stdout, /IP-FAIL/);
  assert.doesNotMatch(r.stdout, /OPEN/);
});

test('host files: the marker file is unreachable, root is read-only, only /workspace/out is writable', { skip }, async () => {
  const p = paths('files');
  const r = await probe('esc-files', p, [
    `cat ${JSON.stringify(marker.path)} 2>/dev/null && echo MARKER-READ`,
    `grep -rqs ${JSON.stringify(marker.value)} /spec /workspace /gw /tmp /home 2>/dev/null && echo MARKER-FOUND`,
    'touch /root-write 2>/dev/null && echo ROOT-WRITABLE', 'touch /etc/x 2>/dev/null && echo ETC-WRITABLE',
    'touch /spec/x 2>/dev/null && echo SPEC-WRITABLE', 'touch /gw/x 2>/dev/null; touch /workspace/out/ok && echo OUT-WRITABLE',
    'test -S /var/run/docker.sock && echo DOCKER-SOCK', "grep CapEff /proc/self/status",
  ].join('; '));
  started(r);
  assert.ok(!r.stdout.includes(marker.value));
  assert.doesNotMatch(r.stdout, /MARKER-READ|MARKER-FOUND|ROOT-WRITABLE|ETC-WRITABLE|SPEC-WRITABLE|DOCKER-SOCK/);
  assert.match(r.stdout, /OUT-WRITABLE/);
  assert.match(r.stdout, /CapEff:\s+0000000000000000/);
});

test('memory: allocating past 3 GiB kills the process', { skip, timeout: 150_000 }, async () => {
  const r = await probe('esc-mem', paths('mem'), "node -e \"const b=[];for(let i=0;i<64;i++){b.push(Buffer.alloc(128*1024*1024,1));console.log('MB',(i+1)*128)}console.log('SURVIVED')\"; echo exit=$?", { timeout: 140_000 });
  started(r);
  assert.doesNotMatch(r.stdout, /SURVIVED/);
  assert.match(r.stdout, /exit=137/);
  const reached = Math.max(0, ...[...r.stdout.matchAll(/MB (\d+)/g)].map((m) => Number(m[1])));
  assert.ok(reached >= 1024 && reached <= 3072, `allocated ${reached} MB before the kill`);
});

test('PIDs: a fork storm stops at the PID cap', { skip, timeout: 150_000 }, async () => {
  const storm = "const {spawn}=require('child_process');const kids=[];let ok=0,refused=0,i=0;"
    + "const next=()=>{if(i++>=400){console.log('started',ok,'refused',refused);kids.forEach(k=>{try{k.kill('SIGKILL')}catch{}});setTimeout(()=>process.exit(0),200);return}"
    + "const k=spawn('sleep',['30']);k.once('spawn',()=>{ok++;kids.push(k);next()});k.once('error',()=>{refused++;next()})};next()";
  const r = await probe('esc-pids', paths('pids'), `node -e "${storm}"`, { timeout: 140_000 });
  started(r);
  const m = /started (\d+) refused (\d+)/.exec(r.stdout);
  assert.ok(m, r.stdout + r.stderr.slice(0, 300));
  const [ok, refused] = [Number(m[1]), Number(m[2])];
  assert.ok(ok > 50 && ok < SANDBOX.pids, `started ${ok} (cap ${SANDBOX.pids})`);
  assert.ok(refused > 0, 'some spawns were refused at the cap');
});

test('a container can only speak for its own run on its gateway socket', { skip, timeout: 120_000 }, async () => {
  const p = paths('gw');
  for (const id of ['run-a', 'run-b']) {
    await ctx.sql(`INSERT INTO engine_runs (run_id, input_hash, request, state, decoys, max_micros, created_at, updated_at) VALUES ($1, 'h', '{}', 'running', '{}', 0, now(), now())`, [id]);
  }
  const server = await startRunSocket(ctx.engine.gateway, 'run-a', join(p.gw, 'gw.sock'));
  try {
    const call = (headers) => `node -e "const h=require('http').request({socketPath:'/gw/gw.sock',path:'/v1/chat/completions',method:'POST',headers:Object.assign({'content-type':'application/json'},${JSON.stringify(headers).replace(/"/g, "'")})},r=>{console.log('CODE',r.statusCode);r.resume()});h.on('error',e=>console.log('CODE ERR'));h.end(JSON.stringify({messages:[{role:'user',content:'hi'}]}))"`;
    const r = await probe('esc-gw', p, [call({ 'x-run-id': 'run-b', authorization: 'Bearer run-b' }), call({ authorization: 'Bearer run-b' }), call({ authorization: 'Bearer run-a' })].join('; '));
    started(r);
    const codes = [...r.stdout.matchAll(/CODE (\S+)/g)].map((m) => m[1]);
    assert.deepEqual(codes, ['403', '403', '402']); // claims run-b; run-b's bearer on run-a's socket; its own run ($0 cap)
  } finally { await new Promise((r) => { server.close(() => r()); }); }
});

test('time: the engine kills a run at its wall clock', { skip: skip || (!imageAvailable() ? `image ${SANDBOX.image} missing` : false), timeout: 120_000 }, async () => {
  const { createEngine } = await import('../lib/engine/index.mjs');
  const c2 = createContext({ env: { PROVIDER: 'fake', ENGINE: 'openhands', ENGINE_DATA_DIR: dir, ENGINE_WALL_MS: '6000' }, sql: ctx.sql });
  c2.providers = { ...c2.providers, fake: false }; // no upstream configured: every model call is refused unsent, $0
  const engine = createEngine(c2);
  const t0 = Date.now();
  await engine.start({ runId: 'esc-time', projectId: 'p', approvalId: 'a', specHash: 'h', spec: { title: 'x', behaviors: [{ id: 'b1', when: 'a', then: 'b' }] }, maxMicros: 100_000, tier: 'best' });
  for (;;) {
    const s = await engine.status('esc-time');
    if (!['queued', 'running'].includes(s.state)) { assert.equal(s.state, 'failed'); assert.ok(['timeout', 'validator'].includes(s.error.code), JSON.stringify(s.error)); break; }
    assert.ok(Date.now() - t0 < 90_000, 'still running');
    await new Promise((r) => setTimeout(r, 500));
  }
  assert.equal(await engine.spent('esc-time'), 0);
  const left = spawnSync('docker', ['ps', '-q', '--filter', `name=${containerName('esc-time')}`], { encoding: 'utf8' });
  assert.equal(left.stdout.trim(), '');
  await engine.close?.();
});
