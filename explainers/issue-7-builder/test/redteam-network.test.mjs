// Red team Dec 13, Track A + B2/B3: platform-IP trust, rate limits/quotas, session
// expiry/revocation/logout, cookie flags, malformed cookie, API headers, CSRF origin
// proof, approval expiry/supersede, share-disable preview-cap revocation.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, newProject, approveAndBuild, waitStatus } from './helpers.mjs';
import { clientIp } from '../lib/app.mjs';
import { createContext } from '../lib/context.mjs';
import { verifyTurnstile } from '../lib/turnstile.mjs';

let s;
before(async () => { s = await startServer(); });
after(async () => { await s.close(); });

test('clientIp: platform IP outranks spoofed headers; headers are local fallback only', () => {
  const req = new Request('http://x/', { headers: { 'x-nf-client-connection-ip': '198.51.100.1', 'x-forwarded-for': '198.51.100.2' } });
  assert.equal(clientIp(req, '203.0.113.9'), '203.0.113.9', 'rotating XFF cannot mint network buckets');
  assert.equal(clientIp(req, ''), '198.51.100.1');
  assert.equal(clientIp(new Request('http://x/', { headers: { 'x-forwarded-for': '5.6.7.8, 9.9.9.9' } })), '5.6.7.8');
  assert.equal(clientIp(new Request('http://x/')), 'unknown');
});

test('malformed cookie is no session, not a 500', async () => {
  const r = await s.client({ cookie: 'i7v=%E0%A4%A' }).get('/api/session');
  assert.equal(r.status, 200);
  assert.equal(r.data.session, false);
});

test('API responses carry CSP/XFO/referrer/COOP/nosniff', async () => {
  const r = await s.client().get('/api/config');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-security-policy'), /default-src 'none'/);
  assert.match(r.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.equal(r.headers.get('x-frame-options'), 'DENY');
  assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(r.headers.get('cross-origin-opener-policy'), 'same-origin');
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  const err = await s.client().get('/api/nope');
  assert.equal(err.headers.get('x-frame-options'), 'DENY', 'errors too');
});

test('CSRF: cross-site Origin / Sec-Fetch-Site refused, same-origin allowed', async () => {
  const c = s.client();
  await c.post('/api/session', { turnstileToken: 't', adult: true });
  const evil = await c.post('/api/projects', {}, { origin: 'https://evil.example' });
  assert.equal(evil.status, 403);
  assert.equal(evil.data.error, 'csrf');
  const fetchSite = await c.post('/api/projects', {}, { 'sec-fetch-site': 'cross-site' });
  assert.equal(fetchSite.status, 403);
  const same = await c.post('/api/projects', {}, { origin: s.builderOrigin });
  assert.equal(same.status, 201);
});

test('logout revokes the session server-side; the copied cookie dies too', async () => {
  const c = s.client();
  await c.post('/api/session', { turnstileToken: 't', adult: true });
  const stolen = c.cookie;
  assert.ok(stolen.startsWith('i7v='));
  assert.equal((await c.get('/api/session')).data.session, true);
  const out = await c.post('/api/session/logout', {});
  assert.equal(out.status, 200);
  assert.ok(out.setCookie.some((x) => x.startsWith('i7v=;') && /Max-Age=0/.test(x) && /HttpOnly/.test(x) && /SameSite=Lax/.test(x)));
  assert.equal((await s.client({ cookie: stolen }).get('/api/session')).data.session, false, 'revoked, not just cleared');
});

test('session lasts 1 year server-side: alive at 96 idle days, expires after a year idle', async () => {
  const t = await startServer();
  try {
    await t.client().post('/__test/clock', { now: '2026-12-14T12:00:00Z' });
    const c = t.client();
    const created = await c.post('/api/session', { turnstileToken: 't', adult: true });
    assert.ok(created.setCookie.some((x) => x.startsWith('i7v=') && /Max-Age=31536000/.test(x) && /HttpOnly/.test(x) && /SameSite=Lax/.test(x)), 'cookie flags and 1-year Max-Age kept');
    const rows = await t.ctx.sql('SELECT session_expires_at FROM visitors');
    const horizonDays = (new Date(rows[0].session_expires_at) - new Date('2026-12-14T12:00:00Z')) / 86400_000;
    assert.ok(horizonDays > 364 && horizonDays <= 365, `server horizon is 1 year, not 90 days (got ${horizonDays})`);
    assert.equal((await c.get('/api/session')).data.session, true);
    await t.client().post('/__test/clock', { now: '2027-03-20T12:00:00Z' }); // 96 days later, no activity
    assert.equal((await c.get('/api/session')).data.session, true, 'still alive past the old 90-day horizon');
    await t.client().post('/__test/clock', { now: '2028-03-21T12:00:00Z' }); // over a year after that activity
    assert.equal((await c.get('/api/session')).data.session, false, 'expires after a year idle');
  } finally { await t.close(); }
});

test('rate limiter: on by default when deployed, off locally, RATE_LIMIT=0 kills it', () => {
  const sql = async () => [];
  const deployed = createContext({ env: { NETLIFY: 'true', I7_SECRET: 'x', PROVIDER: 'fake' }, sql });
  assert.equal(deployed.rateOk('b', '1.2.3.4', 2, 60_000), true);
  assert.equal(deployed.rateOk('b', '1.2.3.4', 2, 60_000), true);
  assert.equal(deployed.rateOk('b', '1.2.3.4', 2, 60_000), false, 'third in the window is limited');
  const local = createContext({ env: { PROVIDER: 'fake' }, sql });
  for (let i = 0; i < 5; i++) assert.equal(local.rateOk('b', '127.0.0.1', 2, 60_000), true);
  const killed = createContext({ env: { NETLIFY: 'true', I7_SECRET: 'x', PROVIDER: 'fake', RATE_LIMIT: '0' }, sql });
  for (let i = 0; i < 5; i++) assert.equal(killed.rateOk('b', '1.2.3.4', 2, 60_000), true);
});

test('platform rate-limit functions cover discuss/coach/imports/debrief/projects/approve/admin', async () => {
  const ai = await import('../netlify/functions/ai-routes.mjs');
  for (const p of ['/api/projects', '/api/projects/:id/approve', '/api/projects/:id/debrief',
    '/api/projects/:id/thread/comment', '/api/projects/:id/quest-coach', '/api/projects/:id/imports',
    '/api/projects/:id/imports/assess']) assert.ok(ai.config.path.includes(p), p);
  assert.ok(ai.config.rateLimit.windowLimit > 0);
  const admin = await import('../netlify/functions/admin.mjs');
  assert.deepEqual(admin.config.path, ['/api/admin/*']);
  assert.ok(admin.config.rateLimit.windowLimit > 0);
});

test('approve is burst-limited when the limiter is on', async () => {
  const t = await startServer({ RATE_LIMIT: '1' });
  try {
    const { client, id } = await newProject(t);
    let last;
    for (let i = 0; i < 11; i++) last = await client.post(`/api/projects/${id}/approve`, { tier: 'fast', operation: 'build' });
    assert.equal(last.status, 429);
    assert.equal(last.data.error, 'rate_limited');
  } finally { await t.close(); }
});

test('per-visitor project quota bounds row creation', async () => {
  const c = s.client();
  await c.post('/api/session', { turnstileToken: 't', adult: true });
  for (let i = 0; i < 50; i++) assert.equal((await c.post('/api/projects', {})).status, 201);
  const over = await c.post('/api/projects', {});
  assert.equal(over.status, 429);
  assert.equal(over.data.error, 'project_quota');
});

test('a fresh approval supersedes unused earlier ones', async () => {
  const { client, id } = await newProject(s);
  const a1 = await client.post(`/api/projects/${id}/approve`, { tier: 'fast', operation: 'build' });
  const a2 = await client.post(`/api/projects/${id}/approve`, { tier: 'fast', operation: 'build' });
  assert.equal(a1.status, 201); assert.equal(a2.status, 201);
  const stale = await client.post(`/api/projects/${id}/build`, { tier: 'fast', turnstileToken: 't', approvalId: a1.data.approvalId });
  assert.equal(stale.status, 400, 'superseded approval no longer authorizes');
});

test('an unused approval expires after 24 hours', async () => {
  const t = await startServer();
  try {
    await t.client().post('/__test/clock', { now: '2026-12-14T12:00:00Z' });
    const { client, id } = await newProject(t);
    const a = await client.post(`/api/projects/${id}/approve`, { tier: 'fast', operation: 'build' });
    assert.equal(a.status, 201);
    await t.client().post('/__test/clock', { now: '2026-12-15T13:00:00Z' }); // 25 hours later
    const b = await client.post(`/api/projects/${id}/build`, { tier: 'fast', turnstileToken: 't', approvalId: a.data.approvalId });
    assert.equal(b.status, 409);
    assert.equal(b.data.error, 'approval_expired');
  } finally { await t.close(); }
});

test('share-disable revokes preview caps issued before it; owner can mint a fresh one', async () => {
  s.setScript([]);
  const { client, id } = await newProject(s);
  const { build } = await approveAndBuild(client, id);
  assert.equal(build.status, 202);
  const st = await waitStatus(client, id);
  assert.equal(st.data.status, 'done');
  const capUrl = st.data.rawUrl;
  assert.equal((await fetch(capUrl)).status, 200, 'preview cap works before disable');
  const share = await client.post(`/api/projects/${id}/share`, {});
  assert.equal(share.status, 201);
  assert.equal((await fetch(capUrl)).status, 200, 'still works while shared');
  const dis = await s.client().post(`/api/shares/${share.data.shareId}/disable`, { manageCode: share.data.manageCode });
  assert.equal(dis.status, 200);
  assert.equal((await fetch(capUrl)).status, 410, 'pre-disable preview cap is revoked');
  const fresh = await client.get(`/api/projects/${id}/status`);
  assert.ok(fresh.data.rawUrl && fresh.data.rawUrl !== capUrl);
  assert.equal((await fetch(fresh.data.rawUrl)).status, 200, 'fresh owner preview still works');
});

test('turnstile hostname is verified when expected', async () => {
  const fetchImpl = async () => ({ json: async () => ({ success: true, hostname: 'evil.example', action: 'session' }) });
  const bad = await verifyTurnstile({ secret: 'real', token: 'tok', action: 'session', hostname: 'if-i-could-issue-7.netlify.app', fetchImpl });
  assert.equal(bad.ok, false);
  const noHost = await verifyTurnstile({ secret: 'real', token: 'tok', action: 'session', hostname: 'if-i-could-issue-7.netlify.app',
    fetchImpl: async () => ({ json: async () => ({ success: true, action: 'session' }) }) });
  assert.equal(noHost.ok, false, 'missing hostname fails closed when one is expected');
});
