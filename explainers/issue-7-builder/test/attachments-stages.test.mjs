// Attachments throughout (Track C): attach works at See/Spec/Spend/Build, the entry lands in
// that stage, the tally updates, auto-assess triggers (including after a privacy confirm), and
// the content reaches the packet for the coach, the Spend estimate and the next build.
// CAMO fixture at Spec, the living-spec PDF at Build. Fake provider only; no real spend.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { startServer, waitStatus, SPEC, HTML_OK, advance } from './helpers.mjs';

const CAMO = readFileSync(new URL('./fixtures/CAMO_FINAL_IMPORT.txt', import.meta.url), 'utf8');
const PDF_PATH = [new URL('../../../../../WEEK7_CAMOUFLAGE_LIVING_SPEC_V4.pdf', import.meta.url),
  `${process.env.HOME}/workspace/issue7-moonshot/WEEK7_CAMOUFLAGE_LIVING_SPEC_V4.pdf`].find((p) => existsSync(p));

let s;
before(async () => { s = await startServer(); });
after(async () => { await s.close(); });

async function project({ spec = false, spend = true } = {}) {
  const client = s.client();
  await client.post('/api/session', { turnstileToken: 't', adult: true });
  const { data } = await client.post('/api/projects', { skin: 'forum' });
  if (spec) {
    await client.put(`/api/projects/${data.id}/see`, { answers: ['Maya', 'birthday', 'a reveal'] });
    await advance(client, data.id, 'spec');
    await client.put(`/api/projects/${data.id}/spec`, { spec: SPEC });
    if (spend) await advance(client, data.id, 'spend');
  }
  return { client, id: data.id };
}
async function upload(client, id, name, bytes, stage) {
  const form = new FormData();
  form.append('file', new Blob([bytes]), name);
  if (stage) form.append('stage', stage);
  const r = await fetch(`${s.builderOrigin}/api/projects/${id}/imports/file`,
    { method: 'POST', headers: client.cookie ? { cookie: client.cookie } : {}, body: form });
  const text = await r.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: r.status, data };
}
const thread = async (client, id) => (await client.get(`/api/projects/${id}/thread`)).data;
async function settleAssess(client, id) {
  for (let i = 0; i < 50; i++) {
    const t = await thread(client, id);
    if (t.assessmentState.status !== 'assessing') return t;
    await waitStatus(client, id);
  }
  return thread(client, id);
}

test('attach at See and Spend: entries land in that stage, tally updates', async () => {
  s.setScript([]);
  const { client, id } = await project();
  const see = await client.post(`/api/projects/${id}/imports`,
    { source: 'my notes', kind: 'notes', stage: 'see', text: 'occurrence: her birthday\nproblem: the card is late\nbetter: a page she opens' });
  assert.equal(see.status, 201, JSON.stringify(see.data));
  await settleAssess(client, id);
  await client.put(`/api/projects/${id}/see`, { answers: ['Maya', 'birthday', 'a reveal'] });
  await advance(client, id, 'spec');
  await client.put(`/api/projects/${id}/spec`, { spec: SPEC });
  await advance(client, id, 'spend');
  const spend = await client.post(`/api/projects/${id}/imports`,
    { source: 'budget notes', kind: 'notes', stage: 'spend', text: 'Keep the first build small and cheap.' });
  assert.equal(spend.status, 201, JSON.stringify(spend.data));
  const t = await settleAssess(client, id);
  assert.equal(t.tally.count, 2);
  assert.ok(t.entries.some((e) => e.kind === 'attachment' && e.stage === 'see'));
  assert.ok(t.entries.some((e) => e.kind === 'attachment' && e.stage === 'spend'), 'Spend-stage attach is tagged spend');
  assert.ok(t.estimate && t.estimate.packetBytes > 0, 'estimate carries packet context');
});

test('CAMO attached at Spec: assessed, in the packet, Spec coach turn runs with it', async () => {
  const { client, id } = await project({ spec: true, spend: false });
  s.setScript([]);
  const up = await upload(client, id, 'CAMO_FINAL_IMPORT.txt', Buffer.from(CAMO), 'spec');
  assert.equal(up.status, 201, JSON.stringify(up.data).slice(0, 300));
  assert.ok(up.data.keptBytes > 20_000, `kept ${up.data.keptBytes}`);
  let t = await settleAssess(client, id);
  assert.equal(t.tally.count, 1);
  assert.ok(t.entries.some((e) => e.kind === 'attachment' && e.stage === 'spec'), 'Spec-stage attach tagged spec');
  assert.ok(t.contextManifest.included.some((i) => i.kind === 'import_excerpt'), 'CAMO excerpts in the packet');
  assert.equal(t.assessmentState.status, 'assessed');
  s.setScript([{ json: { coach_message: 'Painting and the garden, got it.', phase: 'questions', questions: [], takes: [] } }]);
  const turn = await client.post(`/api/projects/${id}/thread/comment`, { message: 'Keep the garden and the painting', stage: 'spec' });
  assert.equal(turn.status, 202, JSON.stringify(turn.data));
  assert.equal((await waitStatus(client, id)).data.status, 'done');
  t = await thread(client, id);
  assert.ok(t.entries.some((e) => e.stage === 'spec' && e.author === 'ai' && /Painting and the garden/.test(e.body)));
});

test('living-spec PDF attached at Build reaches the next build packet', { skip: !PDF_PATH && 'living-spec PDF not present' }, async () => {
  const { client, id } = await project({ spec: true });
  s.setScript([{ text: HTML_OK() }, { json: { verdict: 'allowed' } }]);
  const a = await client.post(`/api/projects/${id}/approve`, { tier: 'fast', operation: 'build' });
  const b = await client.post(`/api/projects/${id}/build`, { tier: 'fast', turnstileToken: 't', approvalId: a.data.approvalId, specHash: a.data.specHash });
  assert.equal(b.status, 202, JSON.stringify(b.data));
  assert.equal((await waitStatus(client, id)).data.status, 'done');
  s.setScript([]);
  const up = await upload(client, id, 'WEEK7_CAMOUFLAGE_LIVING_SPEC_V4.pdf', readFileSync(PDF_PATH), 'build');
  assert.equal(up.status, 201, JSON.stringify(up.data).slice(0, 300));
  assert.ok(up.data.keptBytes > 1000, `PDF extracted ${up.data.keptBytes} bytes`);
  const t = await settleAssess(client, id);
  assert.ok(t.entries.some((e) => e.kind === 'attachment' && e.stage === 'build'), 'Build-stage attach tagged build');
  assert.equal(t.tally.count, 1);
  assert.ok(t.contextManifest.included.some((i) => i.kind === 'import_excerpt'), 'PDF excerpts in the packet for the next build');
  // The next authorized build (a fix) runs with that packet and finishes.
  s.setScript([{ text: HTML_OK() }, { json: { verdict: 'allowed' } }]);
  const fa = await client.post(`/api/projects/${id}/approve`, { tier: 'fast', operation: 'fix' });
  assert.equal(fa.status, 201, JSON.stringify(fa.data));
  assert.ok(fa.data.estimate.packetBytes > 0, 'fix estimate grounded in packet');
  const fb = await client.post(`/api/projects/${id}/fix`,
    { tier: 'fast', turnstileToken: 't', approvalId: fa.data.approvalId, tapped: 'the box', expected: 'a reveal', got: 'nothing' });
  assert.equal(fb.status, 202, JSON.stringify(fb.data));
  assert.equal((await waitStatus(client, id)).data.status, 'done');
});

test('confirming a privacy-flagged import triggers the assessment', async () => {
  s.setScript([]);
  const { client, id } = await project();
  const imp = await client.post(`/api/projects/${id}/imports`,
    { source: 'my notes', kind: 'notes', stage: 'see', text: 'occurrence: her birthday\nproblem: mail me at someone@example.com about the card\nbetter: a page she opens' });
  assert.equal(imp.status, 201, JSON.stringify(imp.data));
  assert.equal(imp.data.sendable, false, 'privacy-flagged is not sendable before confirm');
  let t = await thread(client, id);
  assert.equal(t.assessmentState.status, 'awaiting_confirmation');
  const confirmed = await client.post(`/api/projects/${id}/imports/${imp.data.id}/confirm`, {});
  assert.equal(confirmed.status, 200, JSON.stringify(confirmed.data));
  assert.ok(confirmed.data.assessmentState, 'confirm returns the assessment state');
  t = await settleAssess(client, id);
  assert.equal(t.assessmentState.status, 'assessed', 'confirm started the check');
});

test('Spend estimate grows with what was brought in, labeled with its basis', async () => {
  const { client, id } = await project({ spec: true });
  s.setScript([]);
  const before = (await client.get(`/api/projects/${id}/send`)).data;
  const imp = await client.post(`/api/projects/${id}/imports`,
    { source: 'CAMO_FINAL_IMPORT.txt', kind: 'spec', stage: 'spend', text: CAMO });
  assert.equal(imp.status, 201, JSON.stringify(imp.data).slice(0, 200));
  await settleAssess(client, id);
  const after = (await client.get(`/api/projects/${id}/send`)).data;
  assert.ok(after.tiers.estimate.packetBytes > before.tiers.estimate.packetBytes,
    `packet ${before.tiers.estimate.packetBytes} -> ${after.tiers.estimate.packetBytes}`);
  assert.ok(after.tiers.fast.typicalMicros > before.tiers.fast.typicalMicros,
    `typical ${before.tiers.fast.typicalMicros} -> ${after.tiers.fast.typicalMicros}`);
  assert.match(after.tiers.estimate.basis, /context packet/);
  const approval = await client.post(`/api/projects/${id}/approve`, { tier: 'fast', operation: 'build' });
  assert.equal(approval.status, 201, JSON.stringify(approval.data));
  assert.ok(approval.data.estimate.packetBytes > 0);
  assert.ok(approval.data.expectedMicros >= after.tiers.fast.typicalMicros - 1);
});
