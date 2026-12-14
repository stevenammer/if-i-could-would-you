// The API through dev-server.mjs on the fake provider: the fixed-spec flow, the sandbox routes and every interruption
// case in round 10 #22 that the fake provider can drive.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, newProject, specProject, advance, approveAndBuild, waitStatus, SPEC, HTML_OK, HTML_BAD, FAIL } from './helpers.mjs';

let s;
before(async () => { s = await startServer(); });
after(async () => { await s.close(); });

test('session: cookie flags, and a failed Turnstile sets no cookie', async () => {
  const c = s.client();
  const ok = await c.post('/api/session', { turnstileToken: 't', adult: true });
  assert.equal(ok.status, 200);
  const cookie = ok.setCookie.find((x) => x.startsWith('i7v='));
  assert.match(cookie, /HttpOnly/); assert.match(cookie, /SameSite=Lax/); assert.match(cookie, /Max-Age=31536000/);
  const missing = await s.client().post('/api/session', { adult: true });
  assert.ok(missing.status >= 400 && missing.status < 500 && missing.status !== 404);
  assert.equal(missing.setCookie.length, 0);
});

test('session: a failing Turnstile secret refuses with 403 and no cookie', async () => {
  const t = await startServer({ TURNSTILE_SECRET: FAIL });
  try {
    const r = await t.client().post('/api/session', { turnstileToken: 't', adult: true });
    assert.equal(r.status, 403); assert.equal(r.setCookie.length, 0);
  } finally { await t.close(); }
});

test('age gate is server-side and sticky for that cookie', async () => {
  const c = s.client();
  await c.post('/api/session', { turnstileToken: 't', adult: false });
  assert.equal((await c.post('/api/projects', { skin: 'forum' })).status, 403);
  await c.post('/api/session', { turnstileToken: 't', adult: true });
  assert.equal((await c.post('/api/projects', { skin: 'forum' })).status, 403);
  assert.equal((await s.client().post('/api/projects', { skin: 'forum' })).status, 401);
});

test('the fixed-spec flow: build, status, preview headers, share, wrapper, disable', async () => {
  s.setScript([]);
  const { client, id } = await newProject(s);
  const { build } = await approveAndBuild(client, id);
  assert.equal(build.status, 202);
  const st = await waitStatus(client, id);
  assert.equal(st.data.status, 'done');
  assert.equal(st.data.version, 1);
  assert.match(st.headers.get('cache-control'), /private, no-store/);
  assert.ok(JSON.stringify(st.data).length < 4096);
  assert.ok(st.data.rawUrl.startsWith(`${s.giftOrigin}/raw/`));
  assert.deepEqual(s.calls().map((c) => c.call), ['build', 'moderation']);

  const raw = await fetch(st.data.rawUrl);
  assert.equal(raw.status, 200);
  const csp = raw.headers.get('content-security-policy');
  for (const part of ['sandbox allow-scripts', "default-src 'none'", "connect-src 'none'", "webrtc 'block'", 'frame-ancestors']) assert.ok(csp.includes(part), part);
  assert.equal(raw.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(raw.headers.get('cross-origin-resource-policy'), 'cross-origin');
  assert.equal(raw.headers.get('referrer-policy'), 'no-referrer');
  assert.match(raw.headers.get('cache-control'), /no-store/);
  assert.match(raw.headers.get('x-robots-tag'), /noindex/);
  const body = await raw.text();
  assert.ok(body.includes('name="generator"') && body.includes('"use strict"'));

  const versionId = new URL(st.data.rawUrl).pathname.split('/').pop();
  assert.equal((await s.raw(`/raw/${versionId}`)).status, 410, 'unshared without cap');
  assert.equal((await s.raw(`/raw/${versionId}?cap=123.abc`)).status, 410, 'wrong cap');
  assert.equal((await s.raw('/raw/00000000-0000-0000-0000-000000000000')).status, 410, 'unknown');

  const share = await client.post(`/api/projects/${id}/share`, {});
  assert.equal(share.status, 201);
  assert.ok(share.data.shareId.length >= 22 && /^[A-Za-z0-9_-]+$/.test(share.data.shareId));
  assert.ok(share.data.manageCode.length >= 6 && share.data.manageCode.length <= 16);
  assert.equal(share.data.url, `${s.giftOrigin}/g/${share.data.shareId}`);
  const days = (new Date(share.data.expiresAt) - Date.now()) / 86400_000;
  assert.ok(days > 29.9 && days < 30.1);
  const again = await client.post(`/api/projects/${id}/share`, {});
  assert.equal(again.data.shareId, share.data.shareId);
  assert.equal(again.data.manageCode, share.data.manageCode);

  assert.equal((await s.raw(`/raw/${versionId}`)).status, 200, 'published form');
  const wrapper = await s.raw(`/g/${share.data.shareId}`);
  assert.equal(wrapper.status, 200);
  const html = await wrapper.text();
  assert.ok(!html.includes('<iframe'), 'no iframe before the click-through');
  assert.ok(html.includes("I didn't make it or check it"));
  assert.ok(!html.includes('Happy birthday'), 'gift HTML never in the wrapper');
  assert.equal(wrapper.headers.get('x-frame-options'), 'DENY');
  assert.match(wrapper.headers.get('content-security-policy'), /frame-ancestors 'none'/);

  assert.equal((await s.client().post(`/api/shares/${share.data.shareId}/disable`, { manageCode: 'WRONG123' })).status, 403);
  assert.equal((await s.client().post(`/api/shares/${share.data.shareId}/disable`, { manageCode: share.data.manageCode })).status, 200);
  assert.equal((await s.raw(`/raw/${versionId}`)).status, 410);
  assert.equal((await s.raw(`/g/${share.data.shareId}`)).status, 410);
});

test('another visitor gets 404 on every project route', async () => {
  const { id } = await newProject(s);
  const other = s.client();
  await other.post('/api/session', { turnstileToken: 't', adult: true });
  const routes = [['GET', `/api/projects/${id}/status`], ['PUT', `/api/projects/${id}/see`, { answers: ['a', 'b', 'c'] }], ['PUT', `/api/projects/${id}/spec`, { spec: SPEC }],
    ['POST', `/api/projects/${id}/approve`, { tier: 'fast', operation: 'build' }], ['POST', `/api/projects/${id}/spec-turn`, { message: 'hi' }],
    ['GET', `/api/projects/${id}/versions/1`], ['POST', `/api/projects/${id}/revert/1`, {}], ['GET', `/api/projects/${id}/download`],
    ['POST', `/api/projects/${id}/share`, {}], ['POST', `/api/projects/${id}/keep`, {}], ['DELETE', `/api/projects/${id}`],
    ['POST', `/api/projects/${id}/build`, { tier: 'fast', turnstileToken: 't', approvalId: '00000000-0000-0000-0000-000000000000' }]];
  for (const [method, path, body] of routes) assert.equal((await other.req(method, path, body)).status, 404, `${method} ${path}`);
});

test('incomplete specs can be saved but not approved; any edit voids the approval', async () => {
  const { client, id } = await specProject(s);
  assert.equal((await client.put(`/api/projects/${id}/spec`, { spec: { title: 'x', behaviors: [] } })).status, 200);
  const refused = await client.post(`/api/projects/${id}/approve`, { tier: 'fast', operation: 'build' });
  assert.ok(refused.status >= 400 && refused.status < 500);
  await client.put(`/api/projects/${id}/spec`, { spec: SPEC });
  await advance(client, id, 'spend');
  const a = await client.post(`/api/projects/${id}/approve`, { tier: 'fast', operation: 'build' });
  // The spec locks in Spend; a change under the approval (another writer) voids it.
  assert.equal((await client.put(`/api/projects/${id}/spec`, { spec: { ...SPEC, title: 'Changed' } })).status, 409);
  await s.ctx.sql('UPDATE projects SET spec = $2::jsonb, spec_rev = spec_rev + 1 WHERE id = $1',
    [id, JSON.stringify({ ...SPEC, title: 'Changed' })]);
  s.setScript([]);
  const b = await client.post(`/api/projects/${id}/build`, { tier: 'fast', turnstileToken: 't', approvalId: a.data.approvalId, specHash: a.data.specHash });
  assert.ok(b.status >= 400 && b.status < 500);
  assert.equal(s.calls().length, 0);
});

test('Turnstile is required on every build: missing or failing means no provider call', async () => {
  const { client, id } = await newProject(s);
  s.setScript([]);
  const a = await client.post(`/api/projects/${id}/approve`, { tier: 'fast', operation: 'build' });
  const r = await client.post(`/api/projects/${id}/build`, { tier: 'fast', approvalId: a.data.approvalId, specHash: a.data.specHash });
  assert.ok(r.status >= 400 && r.status < 500 && r.status !== 404);
  await new Promise((x) => setTimeout(x, 100));
  assert.equal(s.calls().length, 0);
});

test('double-tap and refresh reuse the same job; a second approval while running is 409', async () => {
  const { client, id } = await newProject(s);
  s.setScript([{ kind: 'sleep', ms: 400 }]);
  const { approval, build } = await approveAndBuild(client, id);
  const again = await client.post(`/api/projects/${id}/build`, { tier: 'fast', turnstileToken: 't', approvalId: approval.approvalId, specHash: approval.specHash });
  assert.equal(again.data.jobId, build.data.jobId);
  const second = await client.post(`/api/projects/${id}/approve`, { tier: 'fast', operation: 'build' });
  const other = await client.post(`/api/projects/${id}/build`, { tier: 'fast', turnstileToken: 't', approvalId: second.data.approvalId, specHash: second.data.specHash });
  assert.ok(other.status === 409 || other.data.jobId === build.data.jobId);
  await waitStatus(client, id);
  assert.equal(s.calls().filter((c) => c.call === 'build').length, 1);
});

test('a 429 burst says busy and never rests', async () => {
  const { client, id } = await newProject(s);
  s.setScript([{ kind: 'status', status: 429, message: 'Resource exhausted. Try again later.' }, { kind: 'status', status: 429, message: 'Resource exhausted.' }, { kind: 'status', status: 429, message: 'Resource exhausted.' }]);
  await approveAndBuild(client, id);
  const st = await waitStatus(client, id);
  assert.equal(st.data.status, 'failed');
  assert.match(st.data.message, /busy/);
  assert.equal(s.calls().length, 3);
  const calls = s.calls();
  assert.ok(new Date(calls[2].at) - new Date(calls[0].at) >= 10, 'retries back off');
  assert.equal(await s.ctx.restReason(), null, 'a burst never rests the site');
  const p2 = await newProject(s);
  s.setScript([]);
  await approveAndBuild(p2.client, p2.id);
  assert.equal((await waitStatus(p2.client, p2.id)).data.status, 'done');
});

test('uncertain sent errors (503) settle at the full reserve, never zero', async () => {
  const admin = { authorization: 'Bearer admin-token' };
  const { client, id } = await newProject(s);
  const before = (await s.client().get('/api/admin/spend', admin)).data;
  s.setScript([{ kind: 'status', status: 503, message: 'overloaded' }, { kind: 'status', status: 503 }, { kind: 'status', status: 503 }]);
  const { approval } = await approveAndBuild(client, id);
  const failed = (await waitStatus(client, id)).data;
  assert.equal(failed.status, 'failed');
  assert.equal(failed.errorCode, 'turn_budget');
  assert.equal(s.calls().length, 1, 'another full reserve would exceed the quoted maximum');
  const after = (await s.client().get('/api/admin/spend', admin)).data;
  const charged = after.totalSettledMicros - before.totalSettledMicros;
  assert.ok(charged >= 2 * 16_384 * 6 && charged <= approval.budgetMicros, 'uncertain send settled within approval');
  assert.equal(after.totalReservedMicros, 0);
});

test('a larger explicit budget permits three uncertain attempts, all charged within the approval', async () => {
  const { client, id } = await newProject(s);
  const budgetMicros = 700000;
  const a = await client.post(`/api/projects/${id}/approve`, { tier: 'fast', operation: 'build', budgetMicros });
  assert.equal(a.status, 201);
  s.setScript(Array.from({ length: 3 }, () => ({ kind: 'status', status: 503 })));
  const b = await client.post(`/api/projects/${id}/build`, { approvalId: a.data.approvalId, turnstileToken: 't', specHash: a.data.specHash });
  assert.equal(b.status, 202);
  assert.equal((await waitStatus(client, id)).data.status, 'failed');
  const rows = await s.ctx.sql('SELECT micros, actual_micros, state FROM reservations WHERE job_id = $1', [b.data.jobId]);
  assert.equal(rows.length, 3);
  assert.ok(rows.every(r => r.state === 'settled' && Number(r.actual_micros) === Number(r.micros) && Number(r.micros) > 0));
  assert.ok(rows.reduce((sum, r) => sum + Number(r.actual_micros), 0) <= budgetMicros);
});

test('one 429 then ok: the retry succeeds', async () => {
  const { client, id } = await newProject(s);
  s.setScript([{ kind: 'status', status: 429, message: 'Resource exhausted.' }]);
  await approveAndBuild(client, id);
  assert.equal((await waitStatus(client, id)).data.status, 'done');
});

test('403 on the approved rung pauses for re-approval; approving the fallback builds on it', async () => {
  const { client, id } = await newProject(s);
  s.setScript([{ kind: 'status', status: 403, message: 'PERMISSION_DENIED' }]);
  const { approval } = await approveAndBuild(client, id);
  assert.equal(approval.provider, 'vertex');
  const st = await waitStatus(client, id);
  assert.equal(st.data.status, 'failed');
  assert.equal(st.data.errorCode, 'reapprove');
  assert.equal(st.data.reapprove.provider, 'bedrock');
  assert.ok(st.data.reapprove.maxMicros > approval.maxMicros);
  assert.match(st.data.message, /approve again/);
  assert.equal(s.calls().length, 1, 'nothing sent to the fallback before the reader approves');
  const a = await client.post(`/api/projects/${id}/approve`, { tier: 'fast', operation: 'build', provider: 'bedrock' });
  assert.equal(a.data.provider, 'bedrock');
  assert.equal(a.data.maxMicros, st.data.reapprove.maxMicros);
  await client.post(`/api/projects/${id}/build`, { tier: 'fast', turnstileToken: 't', approvalId: a.data.approvalId, specHash: a.data.specHash });
  assert.equal((await waitStatus(client, id)).data.status, 'done');
  assert.equal(s.calls().filter((c) => c.call === 'build').at(-1).provider, 'bedrock');
  assert.equal((await client.post(`/api/projects/${id}/approve`, { tier: 'fast', operation: 'build', provider: 'elsewhere' })).status, 400);
});

test('a 429 that names billing or spend cap rests the builder', async () => {
  const t = await startServer();
  try {
    const { client, id } = await newProject(t);
    t.setScript([{ kind: 'status', status: 429, message: 'Your project has exceeded its spend cap' }]);
    await approveAndBuild(client, id);
    assert.equal((await waitStatus(client, id)).data.status, 'resting');
    assert.equal(t.calls().length, 1);
  } finally { await t.close(); }
});

test('blocked prompt and blocked output say blocked and use no free recovery', async () => {
  for (const kind of ['block_prompt', 'block_output']) {
    const { client, id } = await newProject(s);
    s.setScript([{ kind }]);
    await approveAndBuild(client, id);
    const st = await waitStatus(client, id);
    assert.equal(st.data.status, 'blocked');
    assert.match(st.data.message, /blocked/);
    assert.equal((await client.get(`/api/projects/${id}`)).data.freeRecoveriesLeft, 3);
  }
});

test('a validator failure regenerates once for free; twice is "safety rule"', async () => {
  const { client, id } = await newProject(s);
  s.setScript([{ kind: 'ok', html: HTML_BAD }, { kind: 'ok', html: HTML_OK() }]);
  await approveAndBuild(client, id);
  assert.equal((await waitStatus(client, id)).data.status, 'done');
  assert.deepEqual(s.calls().map((c) => c.call), ['build', 'build', 'moderation']);
  assert.equal((await client.get(`/api/projects/${id}`)).data.freeRecoveriesLeft, 2);

  const p2 = await newProject(s);
  s.setScript([{ kind: 'ok', html: HTML_BAD }, { kind: 'ok', html: HTML_BAD }]);
  await approveAndBuild(p2.client, p2.id);
  const st = await waitStatus(p2.client, p2.id);
  assert.equal(st.data.status, 'safety_rule');
  assert.match(st.data.message, /safety rule/);
});

test('max_tokens and recitation retry once as a free recovery', async () => {
  for (const kind of ['max_tokens', 'recitation']) {
    const { client, id } = await newProject(s);
    s.setScript([{ kind }]);
    await approveAndBuild(client, id);
    assert.equal((await waitStatus(client, id)).data.status, 'done', kind);
    assert.deepEqual(s.calls().map((c) => c.kind), [kind, 'ok', 'ok']);
  }
});

test('the 4th free recovery is refused with "used up"', async () => {
  const { client, id } = await newProject(s);
  for (let i = 0; i < 3; i++) {
    s.setScript([{ kind: 'ok', html: HTML_BAD }, { kind: 'ok', html: HTML_OK() }]);
    await approveAndBuild(client, id);
    assert.equal((await waitStatus(client, id)).data.status, 'done');
  }
  s.setScript([{ kind: 'ok', html: HTML_BAD }]);
  await approveAndBuild(client, id);
  const st = await waitStatus(client, id);
  assert.equal(st.data.status, 'failed');
  assert.match(st.data.message, /used up/);
  assert.equal(s.calls().length, 1);
});

test('moderation down means check pending: preview works, download and share refused, Check again recovers', async () => {
  const { client, id } = await newProject(s);
  s.setScript([{ kind: 'ok' }, { kind: 'status', status: 503 }, { kind: 'status', status: 503 }, { kind: 'status', status: 503 }]);
  await approveAndBuild(client, id);
  const st = await waitStatus(client, id);
  assert.equal(st.data.status, 'check_pending');
  assert.match(st.data.message, /check pending/);
  assert.ok(st.data.rawUrl);
  const dl = await client.get(`/api/projects/${id}/download`);
  assert.ok(dl.status >= 400 && dl.status < 500);
  const sh = await client.post(`/api/projects/${id}/share`, {});
  assert.ok(sh.status >= 400 && sh.status < 500);
  s.setScript([]);
  await client.post(`/api/projects/${id}/recheck`, {});
  assert.equal((await waitStatus(client, id)).data.status, 'done');
  assert.equal((await client.get(`/api/projects/${id}/download`)).status, 200);
});

test('flagged moderation gives download only; prohibited gives neither', async () => {
  const { client, id } = await newProject(s);
  s.setScript([{ kind: 'ok' }, { kind: 'ok', json: { verdict: 'hosting_restricted' } }]);
  await approveAndBuild(client, id);
  assert.equal((await waitStatus(client, id)).data.status, 'done');
  assert.equal((await client.get(`/api/projects/${id}/download`)).status, 200);
  assert.equal((await client.post(`/api/projects/${id}/share`, {})).status, 403);

  const p2 = await newProject(s);
  s.setScript([{ kind: 'ok' }, { kind: 'ok', json: { safe: false } }]);
  await approveAndBuild(p2.client, p2.id);
  await waitStatus(p2.client, p2.id);
  assert.equal((await p2.client.post(`/api/projects/${p2.id}/share`, {})).status, 403);

  const p3 = await newProject(s);
  s.setScript([{ kind: 'ok' }, { kind: 'ok', json: { verdict: 'prohibited' } }]);
  await approveAndBuild(p3.client, p3.id);
  const st = await waitStatus(p3.client, p3.id);
  assert.equal(st.data.status, 'blocked');
  assert.equal(st.data.rawUrl, undefined);
  assert.ok((await p3.client.get(`/api/projects/${p3.id}/download`)).status >= 400);
});

test('worker: missing or wrong secret refused; a repeat after the provider started makes no new call', async () => {
  assert.equal((await s.client().post('/.netlify/functions/build-background', { jobId: '00000000-0000-0000-0000-000000000000' })).status, 401);
  assert.equal((await s.client().post('/.netlify/functions/build-background', { jobId: '00000000-0000-0000-0000-000000000000' }, { 'x-worker-secret': 'nope' })).status, 403);
  const { client, id } = await newProject(s);
  s.setScript([{ kind: 'sleep', ms: 600 }]);
  const { build } = await approveAndBuild(client, id);
  await new Promise((r) => setTimeout(r, 150));
  const repeat = await s.client().post('/.netlify/functions/build-background', { jobId: build.data.jobId, provider: 'evil', spec: {} }, { 'x-worker-secret': 'worker-secret' });
  assert.ok(repeat.status < 300);
  await new Promise((r) => setTimeout(r, 900));
  const st = await waitStatus(client, id);
  assert.equal(s.calls().filter((c) => c.call === 'build').length, 1);
  assert.equal(st.data.status, 'failed');
  assert.equal(st.data.errorCode, 'uncertain');
  const spend = await s.client().get('/api/admin/spend', { authorization: 'Bearer admin-token' });
  assert.equal(spend.data.totalReservedMicros, 0, 'nothing left pending');
});

test('under 18 mid-build stops the job and deletes the project', async () => {
  const { client, id } = await newProject(s);
  s.setScript([{ kind: 'sleep', ms: 300 }]);
  await approveAndBuild(client, id);
  await new Promise((r) => setTimeout(r, 100));
  await client.post('/api/session', { turnstileToken: 't', adult: false });
  await new Promise((r) => setTimeout(r, 500));
  assert.equal((await client.get(`/api/projects/${id}/status`)).status, 404);
});

test('delete mid-build: no version lands, shares off, ledger keeps the dollars', async () => {
  const { client, id } = await newProject(s);
  s.setScript([{ kind: 'sleep', ms: 300 }]);
  const before = (await s.client().get('/api/admin/spend', { authorization: 'Bearer admin-token' })).data.totalSettledMicros;
  await approveAndBuild(client, id);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal((await client.del(`/api/projects/${id}`)).status, 200);
  await new Promise((r) => setTimeout(r, 500));
  assert.equal((await client.get(`/api/projects/${id}/status`)).status, 404);
  const after = (await s.client().get('/api/admin/spend', { authorization: 'Bearer admin-token' })).data.totalSettledMicros;
  assert.ok(after > before, 'the provider call was paid for and stays in the ledger');
});

test('fix makes version n+1; revert keeps every version', async () => {
  const { client, id } = await newProject(s);
  s.setScript([]);
  await approveAndBuild(client, id);
  await waitStatus(client, id);
  const a = await client.post(`/api/projects/${id}/approve`, { tier: 'fast', operation: 'fix' });
  const f = await client.post(`/api/projects/${id}/fix`, { tapped: 'box', expected: 'confetti', got: 'nothing', tier: 'fast', turnstileToken: 't', approvalId: a.data.approvalId });
  assert.equal(f.status, 202);
  const st = await waitStatus(client, id);
  assert.equal(st.data.version, 2);
  assert.deepEqual(s.calls().map((c) => c.call).slice(-2), ['fix', 'moderation']);
  const v1 = await client.get(`/api/projects/${id}/versions/1`);
  assert.equal(v1.data.n, 1); assert.ok(v1.data.rawUrl);
  await client.post(`/api/projects/${id}/revert/1`, {});
  assert.equal((await client.get(`/api/projects/${id}/status`)).data.version, 1);
  assert.equal((await client.get(`/api/projects/${id}/versions/2`)).status, 200);
});

test('two simultaneous posts of the same spec turn make one job and one provider call', async () => {
  const { client, id } = await specProject(s);
  s.setScript([{ kind: 'sleep', ms: 150 }]);
  const [a, b] = await Promise.all([client.post(`/api/projects/${id}/spec-turn`, { message: 'hello', turn: 1 }), client.post(`/api/projects/${id}/spec-turn`, { message: 'hello', turn: 1 })]);
  assert.equal(a.status, 202); assert.equal(b.status, 202);
  assert.equal(a.data.jobId, b.data.jobId);
  await waitStatus(client, id);
  const resend = await client.post(`/api/projects/${id}/spec-turn`, { message: 'hello', turn: 1 });
  assert.equal(resend.data.jobId, a.data.jobId, 'a resend of a finished turn returns that turn');
  assert.equal(s.calls().filter((c) => c.call === 'spec_turn').length, 1);
  assert.equal((await client.get(`/api/projects/${id}`)).data.coachTurns, 1);
});

test('spec turns: phase-aware jobs, in-flight duplicate returns the same job, capped at 6', async () => {
  const { client, id } = await specProject(s);
  s.setScript([{ kind: 'sleep', ms: 200 }]);
  const t1 = await client.post(`/api/projects/${id}/spec-turn`, { message: 'a birthday thing for my sister' });
  const dup = await client.post(`/api/projects/${id}/spec-turn`, { message: 'a birthday thing for my sister' });
  assert.equal(dup.data.jobId, t1.data.jobId);
  await waitStatus(client, id);
  let project = (await client.get(`/api/projects/${id}`)).data;
  assert.equal(project.coach.at(-1).phase, 'questions');
  for (let i = 2; i <= 6; i++) {
    const r = await client.post(`/api/projects/${id}/spec-turn`, { message: `turn ${i}` });
    assert.equal(r.status, 202);
    await waitStatus(client, id);
  }
  project = (await client.get(`/api/projects/${id}`)).data;
  assert.equal(project.coachTurns, 6);
  assert.equal(project.coach.filter((t) => t.role === 'coach').at(-1).phase, 'spec_ready');
  const seventh = await client.post(`/api/projects/${id}/spec-turn`, { message: 'one more' });
  assert.ok(seventh.status >= 400 && seventh.status < 500);
  assert.deepEqual(seventh.data.options, ['review', 'simplify', 'stop']);
  assert.equal(s.calls().filter((c) => c.call === 'spec_turn').length, 6);
});

test('the privacy screen refuses card numbers in reader text', async () => {
  const client = s.client();
  await client.post('/api/session', { turnstileToken: 't', adult: true });
  const { data } = await client.post('/api/projects', { skin: 'forum' });
  const id = data.id;
  const r = await client.put(`/api/projects/${id}/see`, { answers: ['Maya', 'birthday', 'card 4111 1111 1111 1111'] });
  assert.equal(r.status, 400);
  assert.equal(r.data.kind, 'card');
});

test('report needs no session and takes nothing down; admin takedown does', async () => {
  const { client, id } = await newProject(s);
  s.setScript([]);
  await approveAndBuild(client, id);
  const st = await waitStatus(client, id);
  const share = (await client.post(`/api/projects/${id}/share`, {})).data;
  const anon = s.client();
  assert.equal((await anon.post(`/api/report/${share.shareId}`, { category: 'scam', note: 'looks fake' })).status, 202);
  assert.equal((await s.raw(`/g/${share.shareId}`)).status, 200);
  assert.equal((await anon.post(`/api/admin/takedown/${share.shareId}`, {})).status, 401);
  assert.equal((await anon.post(`/api/admin/takedown/${share.shareId}`, {}, { authorization: 'Bearer nope' })).status, 403);
  assert.equal((await anon.post(`/api/admin/takedown/${share.shareId}`, {}, { authorization: 'Bearer admin-token' })).status, 200);
  const versionId = new URL(st.data.rawUrl).pathname.split('/').pop();
  assert.equal((await s.raw(`/raw/${versionId}`)).status, 410);
  assert.equal((await fetch(st.data.rawUrl)).status, 410, 'preview of a taken-down version');
  assert.equal((await s.raw(`/g/${share.shareId}`)).status, 410);
});

test('admin spend, export (keep only) and per-version ack', async () => {
  const admin = { authorization: 'Bearer admin-token' };
  const spend = await s.client().get('/api/admin/spend', admin);
  assert.equal(spend.status, 200);
  assert.ok(Array.isArray(spend.data.days) && typeof spend.data.totalReservedMicros === 'number' && typeof spend.data.totalSettledMicros === 'number');
  assert.match(spend.data.days[0].day, /^\d{4}-\d{2}-\d{2}$/);
  const { client, id } = await newProject(s);
  s.setScript([]);
  await approveAndBuild(client, id);
  await waitStatus(client, id);
  const before = await s.client().get('/api/admin/export?since=2026-01-01T00:00:00Z', admin);
  assert.ok(!before.data.versions.some((v) => v.projectId === id));
  const keep = await client.post(`/api/projects/${id}/keep`, {});
  assert.ok(keep.data.recoveryCode.length >= 16);
  const exp = await s.client().get('/api/admin/export?since=2026-01-01T00:00:00Z', admin);
  const mine = exp.data.versions.filter((v) => v.projectId === id);
  assert.equal(mine.length, 1);
  assert.match(mine[0].checksum, /^[0-9a-f]{64}$/);
  assert.equal((await s.client().post('/api/admin/ack-export', { versionIds: [mine[0].versionId] }, admin)).data.acked, 1);
});

test('test hooks: clock drives rest mode and share expiry; purge never deletes projects or shared versions', async () => {
  const { client, id } = await newProject(s);
  s.setScript([]);
  await approveAndBuild(client, id);
  await waitStatus(client, id);
  const share = (await client.post(`/api/projects/${id}/share`, {})).data;
  const plain = await newProject(s);
  await s.client().post('/__test/clock', { now: new Date(Date.now() + 8 * 86400_000).toISOString() });
  const purge8 = await s.client().post('/__test/run-scheduled', { job: 'purge' });
  assert.equal(purge8.status, 200);
  assert.equal(purge8.data.deleted, 0, 'purge deletes no projects at day 8');
  assert.equal(purge8.data.stripped, 0, 'purge strips no projects at day 8');
  assert.equal((await s.raw(`/g/${share.shareId}`)).status, 200, 'day-8 share still opens');
  assert.equal((await plain.client.get(`/api/projects/${plain.id}/status`)).status, 200, 'unshared project kept at day 8');
  await s.client().post('/__test/clock', { now: new Date(Date.now() + 31 * 86400_000).toISOString() });
  assert.equal((await s.raw(`/g/${share.shareId}`)).status, 410, 'share link itself expires at 30 days');
  const purge31 = await s.client().post('/__test/run-scheduled', { job: 'purge' });
  assert.equal(purge31.data.deleted, 0, 'purge deletes no projects at day 31');
  assert.equal(purge31.data.stripped, 0, 'purge strips no projects at day 31');
  assert.equal((await plain.client.get(`/api/projects/${plain.id}/status`)).status, 200, 'unshared project kept past 30 days');
  assert.equal((await client.get(`/api/projects/${id}/status`)).status, 200, 'shared project kept after its link expired');
  // Far past every old horizon the rows themselves are still there (checked in the DB,
  // since a session that old has legitimately expired).
  await s.client().post('/__test/clock', { now: new Date(Date.now() + 400 * 86400_000).toISOString() });
  const purge400 = await s.client().post('/__test/run-scheduled', { job: 'purge' });
  assert.equal(purge400.data.deleted, 0);
  assert.equal(purge400.data.stripped, 0);
  const kept = await s.ctx.sql('SELECT (SELECT COUNT(*)::int FROM projects WHERE id = $1) AS project, (SELECT COUNT(*)::int FROM versions WHERE project_id = $1) AS versions, (SELECT COUNT(*)::int FROM projects WHERE id = $2) AS plain', [id, plain.id]);
  assert.deepEqual(kept[0], { project: 1, versions: 1, plain: 1 }, 'project, shared version and unshared project all kept indefinitely');
  await s.client().post('/__test/clock', { now: '2026-12-29T12:00:00Z' });
  const p = await newProject(s);
  const a = await p.client.post(`/api/projects/${p.id}/approve`, { tier: 'fast', operation: 'build' });
  const b = await p.client.post(`/api/projects/${p.id}/build`, { tier: 'fast', turnstileToken: 't', approvalId: a.data.approvalId, specHash: a.data.specHash });
  assert.ok(b.status >= 400 && b.status < 500);
  assert.equal((await p.client.get(`/api/projects/${p.id}/status`)).data.status, 'resting');
  await s.client().post('/__test/clock', { now: new Date().toISOString() });
});

test('without TEST_HOOKS the hooks are 404', async () => {
  const t = await startServer({ TEST_HOOKS: '' });
  try {
    assert.equal((await t.client().post('/__test/clock', { now: '2026-12-29T00:00:00Z' })).status, 404);
    assert.equal((await t.client().post('/__test/run-scheduled', { job: 'purge' })).status, 404);
  } finally { await t.close(); }
});

test('kill switch rests the builder', async () => {
  const t = await startServer({ BUILDER_KILL: '1' });
  try {
    const { client, id } = await newProject(t);
    const a = await client.post(`/api/projects/${id}/approve`, { tier: 'fast', operation: 'build' });
    const b = await client.post(`/api/projects/${id}/build`, { tier: 'fast', turnstileToken: 't', approvalId: a.data.approvalId, specHash: a.data.specHash });
    assert.ok(b.status >= 400 && b.status < 500);
    assert.equal((await client.get(`/api/projects/${id}/status`)).data.status, 'resting');
  } finally { await t.close(); }
});

test('IPv6 /48 hourly build limit, rotating /64s', async () => {
  const t = await startServer();
  try {
    let limited = false;
    for (let i = 0; i < 22 && !limited; i++) {
      const c = t.client({ 'x-nf-client-connection-ip': `2001:db8:abcd:${(i + 1).toString(16)}::1` });
      const { id } = await newProject(t, c);
      const a = await c.post(`/api/projects/${id}/approve`, { tier: 'fast', operation: 'build' });
      const b = await c.post(`/api/projects/${id}/build`, { tier: 'fast', turnstileToken: 't', approvalId: a.data.approvalId, specHash: a.data.specHash });
      if (b.status === 429) { limited = true; assert.equal(i, 20); }
    }
    assert.ok(limited);
  } finally { await t.close(); }
});

test('delete turns off share links and previews; download is an attachment', async () => {
  const { client, id } = await newProject(s);
  s.setScript([]);
  await approveAndBuild(client, id);
  const st = await waitStatus(client, id);
  const dl = await client.get(`/api/projects/${id}/download`);
  assert.match(dl.headers.get('content-disposition'), /^attachment/);
  const share = (await client.post(`/api/projects/${id}/share`, {})).data;
  const versionId = new URL(st.data.rawUrl).pathname.split('/').pop();
  assert.equal((await client.del(`/api/projects/${id}`)).status, 200);
  assert.equal((await fetch(st.data.rawUrl)).status, 410);
  assert.equal((await s.raw(`/raw/${versionId}`)).status, 410);
  assert.equal((await s.raw(`/g/${share.shareId}`)).status, 410);
});

test('client IP falls back to x-forwarded-for', async () => {
  const { clientIp } = await import('../lib/app.mjs');
  assert.equal(clientIp(new Request('http://x/', { headers: { 'x-nf-client-connection-ip': '1.2.3.4', 'x-forwarded-for': '5.6.7.8' } })), '1.2.3.4');
  assert.equal(clientIp(new Request('http://x/', { headers: { 'x-forwarded-for': '5.6.7.8, 9.9.9.9' } })), '5.6.7.8');
});

test('midnight rollover: a build reserved at 23:59 Eastern settles on that Eastern day', async () => {
  const t = await startServer();
  const admin = { authorization: 'Bearer admin-token' };
  try {
    await t.client().post('/__test/clock', { now: '2026-12-10T04:59:30Z' }); // 23:59:30 Eastern, Dec 9
    const { client, id } = await newProject(t);
    t.setScript([{ kind: 'sleep', ms: 400 }]);
    await approveAndBuild(client, id);
    await new Promise((r) => setTimeout(r, 150));
    await t.client().post('/__test/clock', { now: '2026-12-10T05:00:30Z' }); // 00:00:30 Eastern, Dec 10
    await waitStatus(client, id);
    const days = (await t.client().get('/api/admin/spend', admin)).data.days;
    const dec9 = days.find((d) => d.day === '2026-12-09');
    assert.ok(dec9 && dec9.settledMicros > 0, JSON.stringify(days));
    const dec10 = days.find((d) => d.day === '2026-12-10');
    assert.ok(!dec10 || dec10.settledMicros < dec9.settledMicros, 'only the moderation call lands on the new day');
  } finally { await t.close(); }
});

test('project routes with no cookie, a bad cookie or a malformed id are 404 and change nothing', async () => {
  const { client, id } = await newProject(s);
  const before = (await client.get(`/api/projects/${id}`)).data;
  for (const c of [s.client(), s.client({ cookie: 'i7v=garbage' })]) {
    for (const [m, p, b] of [['GET', `/api/projects/${id}`], ['GET', `/api/projects/${id}/status`], ['PUT', `/api/projects/${id}/spec`, { spec: { ...SPEC, title: 'Hacked' } }],
      ['DELETE', `/api/projects/${id}`], ['POST', `/api/projects/${id}/share`, {}], ['GET', '/api/projects/not-a-uuid/status'], ['GET', '/api/projects/%E0%A4%A/status']]) {
      assert.equal((await c.req(m, p, b)).status, 404, `${m} ${p}`);
    }
  }
  const after = (await client.get(`/api/projects/${id}`)).data;
  assert.equal(after.spec.title, before.spec.title);
});
