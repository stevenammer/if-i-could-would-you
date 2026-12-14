// Living-spec provenance: no automatic writer (deterministic seed, imported plan, Spec coach
// draft) silently overwrites reader-confirmed content, tombstones hold on every path, and the
// recorded provenance says what actually wrote each field.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { seedSpec, applyImportedSpec, applyCoachSpec, manualSpecMeta, specIsPureSeed, recordSpecRevision, specRevisions, specHash } from '../lib/spec.mjs';
import { randomUUID } from 'node:crypto';
import { memoryDatabase } from '../lib/migrate.mjs';
import { pgliteSql } from '../lib/db.mjs';
import { startServer, waitStatus, SPEC, advance } from './helpers.mjs';

const MANUAL = { title: 'Mine', for_whom: 'my sister', moment: 'her birthday', look: 'warm',
  behaviors: [{ id: 'b1', when: 'they tap', then: 'it opens' }], words_to_include: ['hi'], out_of_scope: [] };
const PLAN = { title: 'Imported plan', for_whom: 'a friend', moment: 'a party', look: 'cool',
  behaviors: [{ id: 'b1', when: 'they open it', then: 'confetti' }], words_to_include: [], out_of_scope: ['sound'] };

test('seed after a manual save fills empty fields without claiming the spec', () => {
  const meta = manualSpecMeta({ existing: null, meta: null, spec: { title: 'Mine' } });
  const seeded = seedSpec({ existing: { title: 'Mine' }, existingMeta: meta,
    confirmed: [{ key: 'occurrence', value: 'her birthday' }, { key: 'better', value: 'a page she opens' }] });
  assert.equal(seeded.spec.title, 'Mine');
  assert.equal(seeded.spec.moment, 'her birthday');
  assert.equal(seeded.meta.seeded, false, 'a partly manual spec is never flipped back to seeded');
  assert.equal(seeded.meta.source, 'manual');
  assert.deepEqual(seeded.meta.protectedFields, ['title']);
  assert.ok(seeded.meta.fields.includes('moment'), 'seed-filled fields are still named');
  assert.equal(specIsPureSeed(seeded.spec, seeded.meta), false);
});

test('seed carries earlier seeded fields forward instead of forgetting them', () => {
  const first = seedSpec({ confirmed: [{ key: 'occurrence', value: 'her birthday' }] });
  assert.equal(first.meta.seeded, true);
  const second = seedSpec({ existing: first.spec, existingMeta: first.meta,
    confirmed: [{ key: 'better', value: 'a page she opens on the day' }] });
  assert.equal(second.meta.seeded, true, 'still a pure seed placeholder');
  assert.ok(second.meta.fields.includes('moment'), 'the first seed field is not forgotten');
  assert.ok(second.meta.fields.includes('behaviors'));
});

test('imported plan replaces only a pure seed, never manual, coach or imported content', () => {
  const seed = seedSpec({ confirmed: [{ key: 'occurrence', value: 'her birthday' }] });
  const overSeed = applyImportedSpec({ existing: seed.spec, meta: seed.meta, imported: PLAN });
  assert.equal(overSeed.spec.title, 'Imported plan', 'a reader-brought plan outranks the placeholder seed');
  assert.deepEqual(overSeed.meta.protectedFields, [], 'an imported plan is an unconfirmed draft, never protected');
  assert.deepEqual(overSeed.meta.fields.sort(), ['behaviors', 'for_whom', 'look', 'moment', 'out_of_scope', 'title'].sort());

  const manualMeta = manualSpecMeta({ existing: null, meta: null, spec: MANUAL });
  assert.equal(applyImportedSpec({ existing: MANUAL, meta: manualMeta, imported: PLAN }), null, 'manual spec stands');
  // Even a stale seeded flag over manual fields authorizes nothing.
  assert.equal(applyImportedSpec({ existing: MANUAL, meta: { seeded: true, fields: ['moment'] }, imported: PLAN }), null);
  const coach = applyCoachSpec({ existing: null, meta: null, draft: PLAN });
  assert.equal(applyImportedSpec({ existing: coach.spec, meta: coach.meta, imported: MANUAL }), null, 'coach spec stands');
  assert.equal(applyImportedSpec({ existing: overSeed.spec, meta: overSeed.meta, imported: MANUAL }), null, 'first imported plan stands');
});

test('tombstones hold on the imported-plan and coach paths, and clearing a seeded field tombstones it', () => {
  const seed = seedSpec({ confirmed: [{ key: 'occurrence', value: 'her birthday' }] });
  const clearedMeta = { ...seed.meta, clearedFields: ['moment', 'title'] };
  const imported = applyImportedSpec({ existing: { ...seed.spec, moment: '' }, meta: clearedMeta, imported: PLAN });
  assert.equal(imported.spec.moment, '', 'imported plan does not refill a cleared field');
  assert.equal(imported.spec.title, '', 'not even its own title');
  assert.deepEqual(imported.meta.clearedFields.sort(), ['moment', 'title']);

  const coach = applyCoachSpec({ existing: { title: 'Mine', moment: '' },
    meta: { ...manualSpecMeta({ existing: null, meta: null, spec: { title: 'Mine' } }), clearedFields: ['moment'] }, draft: PLAN });
  assert.equal(coach.spec.title, 'Mine', 'coach draft preserves the manual field');
  assert.equal(coach.spec.moment, '', 'coach draft does not refill a cleared field');
  assert.equal(coach.spec.look, 'cool', 'the draft still fills the rest');

  // Clearing a seeded field tombstones it; clearing a reader-written field does not
  // (Dec 11 decision: the seed may still help there, as a marked draft).
  const seededMeta = { seeded: true, source: 'context-seed', fields: ['moment'] };
  const meta = manualSpecMeta({ existing: MANUAL, meta: seededMeta, spec: { ...MANUAL, moment: '' } });
  assert.ok(meta.clearedFields.includes('moment'));
  assert.equal(meta.draft, false, 'a manual save is not a draft');
  assert.ok(!meta.protectedFields.includes('moment'));
  const manualMeta = manualSpecMeta({ existing: MANUAL, meta: manualSpecMeta({ existing: null, meta: null, spec: MANUAL }),
    spec: { ...MANUAL, moment: '' } });
  assert.ok(!manualMeta.clearedFields.includes('moment'));
});

let s;
before(async () => { s = await startServer(); });
after(async () => { await s.close(); });

async function fresh() {
  const client = s.client();
  await client.post('/api/session', { turnstileToken: 't', adult: true });
  const { data } = await client.post('/api/projects', { skin: 'forum' });
  return { client, id: data.id };
}
const waitJob = async (client, id) => (await waitStatus(client, id, { timeoutMs: 15_000 })).data;

test('end to end: seed after manual PUT does not flip seeded, and an imported plan cannot replace the manual spec', async () => {
  const { client, id } = await fresh();
  s.setScript([]);
  await client.post(`/api/projects/${id}/imports`, { source: 'notes', kind: 'chat', text: 'occurrence: her birthday dinner' });
  assert.equal((await waitJob(client, id)).status, 'done');
  const seeded = (await client.get(`/api/projects/${id}/spec.json`)).data;
  assert.equal(seeded.specState.seeded, true);
  assert.equal(seeded.spec.moment, 'her birthday dinner');

  // The reader replaces it with their own title only; the seeded moment is cleared by hand.
  await advance(client, id, 'spec');
  const put = await client.put(`/api/projects/${id}/spec`, { spec: { title: 'My manual title' } });
  assert.equal(put.status, 200, JSON.stringify(put.data));

  // New context arrives; assessment seeds the still-empty behaviors. Provenance must stay manual.
  await client.post(`/api/projects/${id}/imports`, { source: 'notes', kind: 'chat', text: 'better: a page she opens on the day' });
  assert.equal((await waitJob(client, id)).status, 'done');
  const topped = (await client.get(`/api/projects/${id}/spec.json`)).data;
  assert.equal(topped.spec.title, 'My manual title');
  assert.ok(!topped.spec.moment, 'the cleared seeded field stays cleared');
  assert.ok(topped.spec.behaviors?.length, 'the seed still helps with empty fields');
  assert.equal(topped.specState.seeded, false, 'seeded never flips back over manual content');
  assert.equal(topped.specState.source, 'manual');
  assert.deepEqual(topped.specState.protectedFields, ['title']);

  // A brought-back plan now must not replace the partly manual spec.
  await client.post(`/api/projects/${id}/imports`, { source: 'Claude', kind: 'spec', text: JSON.stringify(PLAN) });
  assert.equal((await waitJob(client, id)).status, 'done');
  const after2 = (await client.get(`/api/projects/${id}/spec.json`)).data;
  assert.equal(after2.spec.title, 'My manual title', 'imported plan did not overwrite the manual spec');
  assert.equal(after2.specState.source, 'manual');
  assert.ok(!after2.specState.revisions.some((r) => r.source === 'imported-spec'), 'no imported-spec revision was recorded');
});

test('end to end: a Spec coach spec_ready draft preserves manual fields', async () => {
  const { client, id } = await fresh();
  await client.put(`/api/projects/${id}/see`, { answers: ['Maya', 'birthday', 'a reveal'] });
  await advance(client, id, 'spec');
  await client.put(`/api/projects/${id}/spec`, { spec: SPEC });
  s.setScript([]);
  for (let i = 0; i < 3; i++) {
    assert.equal((await client.post(`/api/projects/${id}/spec-turn`, { message: `turn ${i + 1}` })).status, 202);
    assert.equal((await waitJob(client, id)).status, 'done');
  }
  const view = (await client.get(`/api/projects/${id}/spec.json`)).data;
  assert.equal(view.spec.title, SPEC.title, 'the coach draft did not overwrite the manual title');
  assert.equal(view.spec.for_whom, SPEC.for_whom);
  assert.deepEqual(view.spec.behaviors, SPEC.behaviors);
  assert.equal(view.specState.source, 'spec-coach');
  assert.ok(view.specState.protectedFields.includes('title'));
});

test('end to end: an approved spec is not topped up or replaced by assessment', async () => {
  const { client, id } = await fresh();
  const spec = { ...SPEC, words_to_include: [], out_of_scope: [] };
  await client.put(`/api/projects/${id}/see`, { answers: ['Maya', 'birthday', 'a reveal'] });
  await advance(client, id, 'spec');
  const put = await client.put(`/api/projects/${id}/spec`, { spec });
  assert.equal(put.status, 200, JSON.stringify(put.data));
  await advance(client, id, 'spend');
  const approval = await client.post(`/api/projects/${id}/approve`, { tier: 'fast', operation: 'build' });
  assert.equal(approval.status, 201, JSON.stringify(approval.data));

  // Redteam B5: assessment spends the See budget and rewrites See/Spec context,
  // so in Spend it does not run at all - the import is attachment context only,
  // and even the explicit assess POST refuses. That is stronger than the old
  // behavior this test staged (assessment ran in Spend and merely declined to
  // top up the approved spec); the spec assertions below still hold, now with
  // no job and no provider call behind them.
  s.setScript([]);
  const imported = await client.post(`/api/projects/${id}/imports`, { source: 'Claude', kind: 'spec',
    text: `details: paint with an eyedropper\navoid: no timers\n${JSON.stringify(PLAN)}` });
  assert.equal(imported.status, 201, JSON.stringify(imported.data));
  assert.equal(imported.data.assessmentState.status, 'not_yet_read', 'no assessment starts in Spend');
  assert.equal((await waitJob(client, id)).status, 'idle', 'no assessment job was created');
  const assess = await client.post(`/api/projects/${id}/imports/assess`, {});
  assert.equal(assess.status, 409, JSON.stringify(assess.data));
  assert.equal(assess.data.error, 'stage_locked');
  assert.equal(s.calls().length, 0, 'nothing was sent to a provider');
  const view = (await client.get(`/api/projects/${id}/spec.json`)).data;
  assert.equal(view.spec.title, SPEC.title, 'approved spec not replaced by the imported plan');
  assert.deepEqual(view.spec.words_to_include, [], 'approved spec not topped up by the seed');
  assert.equal(view.specState.revisions.at(-1).rev, approval.data.specRev, 'revision unchanged, approval still binds');
  assert.equal(view.specHash, approval.data.specHash);
});

test('recordSpecRevision is append-only: re-recording a rev never rewrites its history', async () => {
  const pg = await memoryDatabase();
  try {
    const sql = pgliteSql(pg);
    const visitor = randomUUID(); const proj = randomUUID();
    const at = '2026-12-11T12:00:00.000Z';
    await sql('INSERT INTO visitors (id, token_hash, created_at) VALUES ($1, $2, $3::timestamptz)', [visitor, `t-${visitor}`, at]);
    await sql('INSERT INTO projects (id, visitor_id, created_at, updated_at) VALUES ($1, $2, $3::timestamptz, $3::timestamptz)', [proj, visitor, at]);
    await recordSpecRevision(sql, { id: randomUUID(), projectId: proj, rev: 1, spec: MANUAL, source: 'manual', at });
    await recordSpecRevision(sql, { id: randomUUID(), projectId: proj, rev: 1, spec: PLAN, source: 'spec-coach', at });
    const revisions = await specRevisions(sql, proj);
    assert.equal(revisions.length, 1);
    assert.equal(revisions[0].hash, specHash(MANUAL), 'the first recorded rev 1 stands');
    assert.equal(revisions[0].source, 'manual');
  } finally { await pg.close(); }
});
