// Best (the agent engine) through the HTTP API on ENGINE=fake (CONTRACT v3 sections 4 to 9, 11).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer, newProject, approveAndBuild, waitStatus } from './helpers.mjs';
import { unzipStored } from '../lib/zip.mjs';
import { EXPORT_BUNDLE_META_CSP } from '../lib/inject.mjs';
import { AGENT } from '../lib/caps.mjs';

import { B_INDEX, B_GAME, B_APP, goodSteps } from './best-fixtures.mjs';

let s;
let engineScript;
before(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'i7-best-'));
  engineScript = join(dir, 'engine.json');
  writeFileSync(engineScript, '[]');
  s = await startServer({ ENGINE: 'fake', FAKE_ENGINE_SCRIPT: engineScript, ENGINE_POLL_MS: '20' });
});
after(async () => { await s.close(); });
const setEngine = (steps) => writeFileSync(engineScript, JSON.stringify(steps));
const admin = { authorization: 'Bearer admin-token' };

async function bestBuild(steps, script = []) {
  setEngine(steps);
  s.setScript(script);
  const { client, id } = await newProject(s);
  const { approval, build } = await approveAndBuild(client, id, { tier: 'best' });
  assert.equal(build.status, 202);
  const st = await waitStatus(client, id, { timeoutMs: 20_000 });
  return { client, id, approval, st, jobId: build.data.jobId };
}

test('approve Best returns the agent engine\'s maximum as the "up to"', async () => {
  const { client, id } = await newProject(s);
  const a = await client.post(`/api/projects/${id}/approve`, { tier: 'best', operation: 'build' });
  assert.equal(a.status, 201);
  assert.equal(a.data.maxMicros, AGENT.maxMicros);
  assert.ok(a.data.expectedMicros <= a.data.maxMicros && a.data.expectedMicros > 0);
});

test('a Best build runs as an agent_build job: events, bundle version, files, preview, download, share', async () => {
  const { client, id, st } = await bestBuild(goodSteps());
  assert.equal(st.data.status, 'done', JSON.stringify(st.data));
  assert.equal(st.data.kind, 'agent_build');
  assert.deepEqual(st.data.events.map((e) => e.kind), ['plan', 'write', 'write', 'write', 'write', 'run', 'test', 'done']);
  assert.ok(st.data.events.every((e) => typeof e.t === 'string' && e.text.length <= 200 && !/[<>]/.test(e.text)));
  assert.match(st.data.rawUrl, new RegExp(`^${s.giftOrigin}/raw/[0-9a-f-]{36}/c/\\d+\\.[A-Za-z0-9_-]{32}/$`));
  assert.equal(st.headers.get('cache-control'), 'private, no-store');

  const v = await client.get(`/api/projects/${id}/versions/1`);
  assert.deepEqual(v.data.files.map((f) => f.path).sort(), ['app.js', 'game.js', 'index.html', 'style.css']);
  assert.equal(v.data.rawUrl.split('/c/')[0], st.data.rawUrl.split('/c/')[0]);

  // Preview: index and each file, with the bundle headers.
  const index = await fetch(st.data.rawUrl);
  assert.equal(index.status, 200);
  const html = await index.text();
  assert.match(html, /<meta name="generator"/);
  const csp = index.headers.get('content-security-policy');
  assert.match(csp, new RegExp(`script-src 'unsafe-inline' ${s.giftOrigin}`));
  assert.match(csp, new RegExp(`style-src 'unsafe-inline' ${s.giftOrigin}`));
  for (const k of ["connect-src 'none'", "form-action 'none'", 'sandbox allow-scripts']) assert.ok(csp.includes(k), k);
  const app = await fetch(`${st.data.rawUrl}app.js`);
  assert.equal(app.status, 200);
  assert.match(app.headers.get('content-type'), /^text\/javascript/);
  assert.equal(app.headers.get('access-control-allow-origin'), '*');
  assert.equal(app.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(app.headers.get('cross-origin-resource-policy'), 'cross-origin');
  assert.equal(app.headers.get('x-robots-tag'), 'noindex');
  assert.equal(app.headers.get('cache-control'), 'private, no-store');
  assert.equal(await app.text(), B_APP);
  assert.equal((await fetch(`${st.data.rawUrl}nope.js`)).status, 404);
  assert.equal((await fetch(`${st.data.rawUrl}../app.js`)).status, 404);
  const wrongCap = st.data.rawUrl.replace(/\/c\/[^/]+\//, '/c/1999999999.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/');
  assert.equal((await fetch(wrongCap)).status, 404);
  assert.equal((await fetch(`${wrongCap}app.js`)).status, 404);
  assert.equal((await fetch(st.data.rawUrl.replace(/\/c\/[^/]+\//, '/c/'))).status, 404);

  // Download: a zip with the bundle files at its root.
  const dl = await fetch(`${s.builderOrigin}/api/projects/${id}/download`, { headers: { cookie: client.cookie } });
  assert.equal(dl.status, 200);
  assert.match(dl.headers.get('content-disposition'), /attachment; filename="gift-v1\.zip"/);
  const entries = unzipStored(Buffer.from(await dl.arrayBuffer()));
  assert.deepEqual(entries.map((e) => e.path).sort(), ['app.js', 'game.js', 'index.html', 'style.css']);
  assert.ok(entries.every((e) => e.crcOk));
  assert.equal(entries.find((e) => e.path === 'game.js').content.toString(), B_GAME);
  // Dec 13 redteam F2: the downloaded bundle's HTML carries the file:-compatible meta CSP, so
  // opening it from disk keeps the offline guarantee; non-HTML files ship byte-identical.
  const dlIndex = entries.find((e) => e.path === 'index.html').content.toString();
  assert.ok(dlIndex.includes(`content="${EXPORT_BUNDLE_META_CSP}"`), 'bundle download index.html carries the export meta CSP');
  assert.equal(entries.find((e) => e.path === 'app.js').content.toString(), B_APP);

  // Share: the published form serves the bundle; the wrapper frames /raw/<id>/.
  const vid = st.data.rawUrl.split('/raw/')[1].split('/')[0];
  assert.equal((await fetch(`${s.giftOrigin}/raw/${vid}/app.js`)).status, 410); // not shared yet
  const share = await client.post(`/api/projects/${id}/share`, {});
  assert.equal(share.status, 201);
  const wrapper = await (await fetch(share.data.url)).text();
  assert.ok(wrapper.includes(`data-raw="/raw/${vid}/"`));
  const pub = await fetch(`${s.giftOrigin}/raw/${vid}/`);
  assert.equal(pub.status, 200);
  assert.equal((await fetch(`${s.giftOrigin}/raw/${vid}`)).status, 200);
  assert.equal((await fetch(`${s.giftOrigin}/raw/${vid}/game.js`)).status, 200);
  assert.equal((await fetch(`${s.giftOrigin}/raw/${vid}/other.js`)).status, 404);
  const again = await client.post(`/api/projects/${id}/share`, {});
  assert.equal(again.data.shareId, share.data.shareId);
});

test('FAKE_SCRIPT order for Best: spec moderation, gateway calls, output moderation', async () => {
  const { st } = await bestBuild(goodSteps([{ kind: 'model' }]));
  assert.equal(st.data.status, 'done');
  assert.deepEqual(s.calls().map((c) => c.call), ['moderation', 'build', 'build', 'moderation']);
});

test('a prohibited spec is blocked before the engine starts and before any build money', async () => {
  const { st, jobId } = await bestBuild(goodSteps(), [{ kind: 'ok', json: { verdict: 'prohibited' } }]);
  assert.equal(st.data.status, 'blocked');
  assert.match(st.data.message, /blocked/);
  assert.deepEqual(s.calls().map((c) => c.call), ['moderation']);
  const run = await s.ctx.engine.status(jobId);
  assert.equal(run.state, 'missing');
  const rows = await s.ctx.sql("SELECT COUNT(*)::int AS n FROM reservations WHERE idempotency_key LIKE $1 AND payer = 'reader'", [`job:${jobId}:%`]);
  assert.equal(rows[0].n, 0);
});

test('an unavailable spec check is never approval: check pending, no engine run', async () => {
  const down = { kind: 'status', status: 503, message: 'down' };
  const { st, jobId } = await bestBuild(goodSteps(), [down, down, down, down, down, down]);
  assert.equal(st.data.status, 'check_pending');
  assert.match(st.data.message, /check pending/i);
  assert.equal((await s.ctx.engine.status(jobId)).state, 'missing');
});

test('a prohibited output is blocked and keeps no version', async () => {
  const { client, id, st } = await bestBuild(goodSteps(), [{ kind: 'ok' }, { kind: 'ok' }, { kind: 'ok', json: { verdict: 'prohibited' } }]);
  assert.equal(st.data.status, 'blocked');
  assert.equal(st.data.rawUrl, undefined);
  assert.equal((await client.get(`/api/projects/${id}/versions/1`)).status, 404);
});

test('an output check that is down keeps the preview for the creator but holds share and download', async () => {
  const down = { kind: 'status', status: 503, message: 'down' };
  const { client, id, st } = await bestBuild(goodSteps(), [{ kind: 'ok' }, { kind: 'ok' }, down, down, down, down, down, down]);
  assert.equal(st.data.status, 'check_pending');
  assert.equal((await fetch(st.data.rawUrl)).status, 200);
  assert.ok((await client.post(`/api/projects/${id}/share`, {})).status >= 400);
  assert.ok((await client.get(`/api/projects/${id}/download`)).status >= 400);
});

test('a bundle that breaks the rules after its fix round fails with validator; the reader pays only what was spent', async () => {
  const bad = [{ kind: 'model' }, { kind: 'write', path: 'index.html', content: '<!DOCTYPE html><button data-check="b1">a</button><button data-check="b2">b</button><script>fetch("/x")</script>' }, { kind: 'finish' }, { kind: 'model' }];
  const { st, jobId } = await bestBuild(bad);
  assert.equal(st.data.status, 'failed');
  assert.equal(st.data.errorCode, 'validator');
  assert.match(st.data.message, /safety rule/);
  assert.ok(st.data.events.some((e) => e.kind === 'fix'));
  const spent = await s.ctx.engine.spent(jobId);
  const reader = await s.ctx.sql("SELECT COALESCE(SUM(actual_micros), 0)::bigint AS m FROM reservations WHERE idempotency_key LIKE $1 AND payer = 'reader' AND state = 'settled'", [`job:${jobId}:%`]);
  assert.equal(Number(reader[0].m), spent);
  assert.ok(spent > 0);
});

test('a leaked decoy trips the wire: tripwire status, masked incident, charged only what was spent', async () => {
  const { st, jobId } = await bestBuild(goodSteps().map((x) => (x.kind === 'model' ? { kind: 'model', leak: 'AWS_SECRET_ACCESS_KEY', in: 'body' } : x)));
  assert.equal(st.data.status, 'failed');
  assert.equal(st.data.errorCode, 'tripwire');
  assert.match(st.data.message, /safety check/);
  const hooks = await (await fetch(`${s.builderOrigin}/__test/decoys`)).json();
  const mine = hooks.runs.find((r) => r.jobId === jobId);
  assert.ok(mine && mine.decoys.AWS_SECRET_ACCESS_KEY);
  const secret = mine.decoys.AWS_SECRET_ACCESS_KEY;
  assert.ok(!JSON.stringify(st.data).includes(secret));
  const inc = await (await fetch(`${s.builderOrigin}/api/admin/incidents`, { headers: admin })).json();
  const row = inc.incidents.find((i) => i.runId === jobId);
  assert.equal(row.tripwire, 'gateway_decoy');
  assert.ok(row.seen.includes(secret.slice(0, 4)) && !row.seen.includes(secret));
  assert.equal(await s.ctx.engine.spent(jobId), 0);
});

test('admin incidents need the owner token', async () => {
  assert.equal((await fetch(`${s.builderOrigin}/api/admin/incidents`)).status, 401);
  assert.equal((await fetch(`${s.builderOrigin}/api/admin/incidents`, { headers: { authorization: 'Bearer nope' } })).status, 403);
  assert.equal((await fetch(`${s.builderOrigin}/api/admin/incidents/clear`, { method: 'POST', body: '{}' })).status, 401);
});

test('the spending cap: a run that would pass its approved maximum ends cap_reached', async () => {
  // Spend lands near the cap, then a second call can't fit its reserve.
  const steps = goodSteps([{ kind: 'model' }, { kind: 'model' }, { kind: 'model' }, { kind: 'model' }, { kind: 'model' }, { kind: 'model' }, { kind: 'model' }, { kind: 'model' }, { kind: 'model' }, { kind: 'model' }, { kind: 'model' }]);
  const { st, jobId } = await bestBuild(steps, [{ kind: 'ok' }, ...Array(12).fill({ kind: 'ok', usage: { promptTokenCount: 30000, candidatesTokenCount: 8000, thoughtsTokenCount: 5000 } })]);
  assert.equal(st.data.status, 'failed');
  assert.equal(st.data.errorCode, 'cap_reached');
  assert.ok((await s.ctx.engine.spent(jobId)) <= AGENT.maxMicros);
});

test('the 30-call limit: a run that uses all its steps says steps, not money, with the charge (CONTRACT v5 section 5)', async () => {
  const steps = goodSteps(Array.from({ length: AGENT.maxCalls + 2 }, () => ({ kind: 'model' })));
  const { st } = await bestBuild(steps, Array(AGENT.maxCalls + 3).fill({ kind: 'ok' }));
  assert.equal(st.data.status, 'failed');
  assert.equal(st.data.errorCode, 'cap_reached');
  assert.match(st.data.message, new RegExp(`^The builder used all ${AGENT.maxCalls} of its steps before it finished\\. Only what it used \\(\\$\\d+\\.\\d\\d\\) counts against your budget\\.$`));
  assert.ok(!/spending limit/.test(st.data.message));
});

test('status stays under 16 KB with at most 60 events of at most 200 characters', async () => {
  const many = Array.from({ length: 120 }, (_, i) => ({ kind: 'event', event: 'run', text: `step ${i} ${'x'.repeat(300)}` }));
  const { st } = await bestBuild(goodSteps(many));
  assert.equal(st.data.status, 'done');
  assert.ok(st.data.events.length <= 60);
  assert.ok(st.data.events.every((e) => e.text.length <= 200));
  assert.ok(Buffer.byteLength(JSON.stringify(st.data)) <= 16 * 1024);
});

test('a host decoy read trips the kill switch: builds stop until the owner clears it', async () => {
  const hooks = await (await fetch(`${s.builderOrigin}/__test/decoys`)).json();
  assert.ok(hooks.hostFiles.length >= 3 && hooks.honeyUrl);
  // A slow build is running when the decoy is read.
  setEngine([{ kind: 'event', event: 'plan', text: 'slow' }, { kind: 'sleep', ms: 3000 }, ...goodSteps()]);
  s.setScript([]);
  const { client, id } = await newProject(s);
  await approveAndBuild(client, id, { tier: 'best' });
  await new Promise((r) => setTimeout(r, 300));
  const hit = await fetch(`${s.builderOrigin}/__test/file-access`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: hooks.hostFiles[0].path }) });
  assert.equal((await hit.json()).tripped, true);
  const st = await waitStatus(client, id, { timeoutMs: 10_000 });
  assert.equal(st.data.errorCode, 'tripwire');
  assert.match(st.data.message, /safety check/);
  const inc = await (await fetch(`${s.builderOrigin}/api/admin/incidents`, { headers: admin })).json();
  const row = inc.incidents.find((i) => i.tripwire === 'host_file');
  assert.ok(row);
  // New builds are refused while the switch is on.
  const p2 = await newProject(s);
  const a = await p2.client.post(`/api/projects/${p2.id}/approve`, { tier: 'best', operation: 'build' });
  const b = await p2.client.post(`/api/projects/${p2.id}/build`, { tier: 'best', turnstileToken: 't', approvalId: a.data.approvalId, specHash: a.data.specHash });
  assert.equal(b.status, 423);
  // The honey endpoint records too.
  await fetch(hooks.honeyUrl).catch(() => null);
  await new Promise((r) => setTimeout(r, 100));
  const inc2 = await (await fetch(`${s.builderOrigin}/api/admin/incidents`, { headers: admin })).json();
  assert.ok(inc2.incidents.some((i) => i.tripwire === 'honey_endpoint'));
  assert.ok(!JSON.stringify(inc2).includes(hooks.hostFiles[0].canary));
  // Steven clears it; builds work again.
  const clear = await fetch(`${s.builderOrigin}/api/admin/incidents/clear`, { method: 'POST', headers: { ...admin, 'content-type': 'application/json' }, body: '{}' });
  assert.equal(clear.status, 200);
  setEngine(goodSteps());
  const b2 = await p2.client.post(`/api/projects/${p2.id}/build`, { tier: 'best', turnstileToken: 't', approvalId: a.data.approvalId, specHash: a.data.specHash });
  assert.equal(b2.status, 202);
  assert.equal((await waitStatus(p2.client, p2.id, { timeoutMs: 20_000 })).data.status, 'done');
});

test('a Best fix runs the agent again with the report as data and makes version n+1', async () => {
  const { client, id } = await bestBuild(goodSteps());
  setEngine(goodSteps());
  const a = await client.post(`/api/projects/${id}/approve`, { tier: 'best', operation: 'fix' });
  assert.equal(a.status, 201);
  const f = await client.post(`/api/projects/${id}/fix`, { tier: 'best', turnstileToken: 't', approvalId: a.data.approvalId, tapped: 'Open', expected: 'message', got: '<b>nothing</b>' });
  assert.equal(f.status, 202);
  const st = await waitStatus(client, id, { timeoutMs: 20_000 });
  assert.equal(st.data.status, 'done');
  assert.equal(st.data.version, 2);
  // A Fast fix of a bundle version is refused.
  const fa = await client.post(`/api/projects/${id}/approve`, { tier: 'fast', operation: 'fix' });
  const ff = await client.post(`/api/projects/${id}/fix`, { tier: 'fast', turnstileToken: 't', approvalId: fa.data.approvalId, tapped: 'a', expected: 'b', got: 'c' });
  assert.equal(ff.status, 409);
});
