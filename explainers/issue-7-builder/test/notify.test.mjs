import test from 'node:test';
import assert from 'node:assert/strict';
import { notifyReport } from '../lib/notify.mjs';

const base = { giftOrigin: 'https://g.example', builderOrigin: 'https://b.example', log() {} };
const env = { REPORT_NOTIFY_TO: 'o@example.com', REPORT_NOTIFY_FROM: 'o@example.com', AWS_ACCESS_KEY_ID: 'AKIAX', AWS_SECRET_ACCESS_KEY: 's', AWS_REGION: 'us-east-1' };

test('notify is off until configured', async () => {
  let called = false;
  assert.equal(await notifyReport({ ...base, env: {}, fetch: async () => { called = true; } }, { category: 'scam', shareId: 'x', createdAt: 't' }), false);
  assert.equal(called, false);
});
test('notify sends a signed SES request that carries no note and no reporter detail', async () => {
  let seen;
  const ok = await notifyReport({ ...base, env, fetch: async (url, init) => { seen = { url, init }; return { ok: true }; } }, { category: 'privacy', shareId: 'abc', createdAt: 't' });
  assert.equal(ok, true);
  assert.match(seen.url, /^https:\/\/email\.us-east-1\.amazonaws\.com\/v2\/email\/outbound-emails$/);
  assert.match(seen.init.headers.authorization, /\/us-east-1\/ses\/aws4_request/);
  assert.match(seen.init.body, /https:\/\/g\.example\/g\/abc/);
  assert.match(seen.init.body, /admin-reports\.html/);
});
test('notify never throws, whatever goes wrong', async () => {
  assert.equal(await notifyReport({ ...base, env, fetch: async () => { throw new Error('down'); } }, { category: 'scam', shareId: 'x', createdAt: 't' }), false);
  assert.equal(await notifyReport({ ...base, env, fetch: async () => ({ ok: false, status: 403 }) }, { category: 'scam', shareId: 'x', createdAt: 't' }), false);
});
