// The report workflow end to end, through dev-server.mjs on the fake provider: a reader reports a gift, the report
// is stored once per reporter, the owner reads it through the admin list, the owner takes the gift down, and every
// door the gift had (wrapper, raw, the maker's preview and download) answers gone.
//
// What passes against today's code (commit 3e40402): the whole first test (submission, dedupe, the admin list and
// its auth ladder, takedown, the 410 confirmations, the maker effects) and the validation test. Both restate ground
// that test/api.test.mjs already covers in part; this file exists to walk the workflow as one story, the way Steven
// asked for it, and to hold the spec pieces in one place.
//
// What waits on BUILD_SPEC.md and fails until it lands: the two tests whose names start with "spec:". They cover
// Piece 1 (POST /api/admin/reports/:id/dismiss) and Piece 2 (the ?status= filter and the giftUrl field on
// GET /api/admin/reports). Piece 3 (the static owner page) is plain HTML over these same endpoints and is not
// exercised here. Piece 4 (the SES email) is not exercised either: the test env sets no REPORT_NOTIFY_* values,
// which by spec makes the notify call a no-op, and the report still stores, which is the behavior that matters.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { startServer, newProject, approveAndBuild, waitStatus } from './helpers.mjs';

const ADMIN = { authorization: 'Bearer admin-token' };

let s;
before(async () => { s = await startServer(); });
after(async () => { await s.close(); });

const listReports = async (qs = '') => (await s.client().get(`/api/admin/reports${qs}`, ADMIN)).data.reports;
const reportsFor = async (shareId, qs = '') => (await listReports(qs)).filter((r) => r.share_id === shareId);

async function builtShare() {
  const { client, id } = await newProject(s);
  s.setScript([]);
  await approveAndBuild(client, id);
  const st = await waitStatus(client, id);
  const share = (await client.post(`/api/projects/${id}/share`, {})).data;
  const versionId = new URL(st.data.rawUrl).pathname.split('/').pop();
  return { client, id, share, versionId };
}

test('a report travels from a reader to a takedown, and the gift is gone everywhere', async () => {
  const { client, id, share, versionId } = await builtShare();
  const anon = s.client();

  // The reader reports without a session, and a report alone takes nothing down.
  const first = await anon.post(`/api/report/${share.shareId}`, { category: 'scam', note: 'looks fake' });
  assert.equal(first.status, 202);
  assert.equal((await s.raw(`/g/${share.shareId}`)).status, 200, 'wrapper still up after a report');
  assert.equal((await s.raw(`/raw/${versionId}`)).status, 200, 'gift still up after a report');

  // The same reader reporting again, even with a different complaint, is absorbed: one row, the first one wins.
  const second = await anon.post(`/api/report/${share.shareId}`, { category: 'privacy', note: 'second thoughts' });
  assert.equal(second.status, 202);
  let mine = await reportsFor(share.shareId);
  assert.equal(mine.length, 1);
  assert.equal(mine[0].category, 'scam');
  assert.equal(mine[0].note, 'looks fake');
  assert.equal(mine[0].review_status, 'new');
  assert.equal(mine[0].version_id, versionId);

  // A signed-in visitor is a different reporter (the hash keys on the visitor, not the IP), so the maker reporting
  // their own gift lands as a second row.
  const makerReport = await client.post(`/api/report/${share.shareId}`, { category: 'other', note: 'testing my own link' });
  assert.equal(makerReport.status, 202);
  mine = await reportsFor(share.shareId);
  assert.equal(mine.length, 2);

  // The owner list is behind the token: nothing without it, nothing with a wrong one.
  assert.equal((await s.client().get('/api/admin/reports')).status, 401);
  assert.equal((await s.client().get('/api/admin/reports', { authorization: 'Bearer nope' })).status, 403);

  // The owner takes the gift down through the real admin path.
  const down = await s.client().post(`/api/admin/takedown/${share.shareId}`, {}, ADMIN);
  assert.equal(down.status, 200);
  assert.equal(down.data.takenDown, true);

  // Both reports for the share are marked handled by the takedown, with the action named.
  mine = await reportsFor(share.shareId);
  assert.equal(mine.length, 2);
  for (const r of mine) {
    assert.equal(r.review_status, 'actioned');
    assert.equal(r.action_taken, 'taken_down');
  }

  // Confirmation: the wrapper, the raw gift and the maker's own doors all answer gone.
  const wrapper = await s.raw(`/g/${share.shareId}`);
  assert.equal(wrapper.status, 410);
  assert.match(await wrapper.text(), /isn't here anymore/);
  assert.equal((await s.raw(`/raw/${versionId}`)).status, 410);
  const st = await client.get(`/api/projects/${id}/status`);
  assert.equal(st.data.rawUrl, undefined, 'no preview link for a taken-down version');
  const version = await client.get(`/api/projects/${id}/versions/1`);
  assert.equal(version.data.rawUrl, null);
  const download = await client.get(`/api/projects/${id}/download`);
  assert.equal(download.status, 410);
  assert.equal(download.data.error, 'taken_down');
  const reshare = await client.post(`/api/projects/${id}/share`, {});
  assert.equal(reshare.status, 410);
  assert.equal(reshare.data.error, 'taken_down');

  // The project itself survives: only the taken-down version is dead.
  assert.equal((await client.get(`/api/projects/${id}`)).status, 200);
});

test('report validation: an unknown share is 404 and an unknown category is 400', async () => {
  const anon = s.client();
  const missing = await anon.post(`/api/report/${'A'.repeat(22)}`, { category: 'scam' });
  assert.equal(missing.status, 404);
  const { share } = await builtShare();
  const bad = await anon.post(`/api/report/${share.shareId}`, { category: 'rude' });
  assert.equal(bad.status, 400);
  assert.equal((await reportsFor(share.shareId)).length, 0, 'a refused report stores nothing');
});

test('spec: a report can be dismissed without a takedown, and the open list filters (BUILD_SPEC Piece 1 and 2)', async () => {
  const { share } = await builtShare();
  const anon = s.client();
  assert.equal((await anon.post(`/api/report/${share.shareId}`, { category: 'other', note: 'just a joke gift' })).status, 202);
  const [report] = await reportsFor(share.shareId);
  assert.equal(report.review_status, 'new');

  // The open list shows it; the handled list does not.
  assert.ok((await reportsFor(share.shareId, '?status=new')).some((r) => r.id === report.id));
  assert.ok(!(await reportsFor(share.shareId, '?status=dismissed')).some((r) => r.id === report.id));

  // Dismissing needs the token too.
  assert.equal((await s.client().post(`/api/admin/reports/${report.id}/dismiss`, {})).status, 401);
  const dismissed = await s.client().post(`/api/admin/reports/${report.id}/dismiss`, {}, ADMIN);
  assert.equal(dismissed.status, 200);

  const [after] = await reportsFor(share.shareId);
  assert.equal(after.review_status, 'dismissed');
  assert.equal(after.action_taken, null);
  assert.ok(!(await reportsFor(share.shareId, '?status=new')).some((r) => r.id === report.id));

  // The gift was never touched: a dismissal is a paperwork outcome, not a takedown.
  assert.equal((await s.raw(`/g/${share.shareId}`)).status, 200);

  // A second dismissal is a conflict, and a made-up id is a 404.
  assert.equal((await s.client().post(`/api/admin/reports/${report.id}/dismiss`, {}, ADMIN)).status, 409);
  assert.equal((await s.client().post(`/api/admin/reports/${randomUUID()}/dismiss`, {}, ADMIN)).status, 404);
});

test('spec: the reports list carries a ready-made gift link (BUILD_SPEC Piece 2)', async () => {
  const { share } = await builtShare();
  const anon = s.client();
  assert.equal((await anon.post(`/api/report/${share.shareId}`, { category: 'copyright', note: 'uses a song' })).status, 202);
  const [report] = await reportsFor(share.shareId);
  assert.equal(report.giftUrl, `${s.giftOrigin}/g/${share.shareId}`);
});
