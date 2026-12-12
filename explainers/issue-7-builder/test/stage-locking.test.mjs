// Stage locking (Dec 12): persisted active stage, sequential advance, 409 stage_locked
// for completed/future writes, first-response sections, and export completeness.
// Fake provider only; no real spend.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, waitStatus, SPEC, newProject, advance } from './helpers.mjs';
import { unzipStored } from '../lib/zip.mjs';

let s;
before(async () => { s = await startServer(); });
after(async () => { await s.close(); });

async function bareProject(client = s.client()) {
  const session = await client.post('/api/session', { turnstileToken: 't', adult: true });
  assert.equal(session.status, 200);
  const { data } = await client.post('/api/projects', { skin: 'forum' });
  return { client, id: data.id };
}

const locked = (r, activeStage) => {
  assert.equal(r.status, 409, JSON.stringify(r.data));
  assert.equal(r.data.error, 'stage_locked');
  assert.equal(r.data.code, 'stage_locked');
  assert.equal(r.data.activeStage, activeStage);
  assert.equal(r.data.stageStates[activeStage], 'active');
};

test('advance is sequential only: skip, backwards and spend->build are refused', async () => {
  s.setScript([]);
  const { client, id } = await bareProject();
  locked(await client.post(`/api/projects/${id}/thread/advance`, { to: 'spec' }), 'see'); // no context yet
  await client.put(`/api/projects/${id}/see`, { answers: ['Maya', 'birthday', 'a reveal'] });
  locked(await client.post(`/api/projects/${id}/thread/advance`, { to: 'spend' }), 'see'); // skip
  locked(await client.post(`/api/projects/${id}/thread/advance`, { to: 'build' }), 'see'); // skip
  const toSpec = await advance(client, id, 'spec');
  assert.equal(toSpec.activeStage, 'spec');
  assert.deepEqual(toSpec.stageStates, { see: 'completed', spec: 'active', spend: 'future', build: 'future' });
  locked(await client.post(`/api/projects/${id}/thread/advance`, { to: 'see' }), 'spec'); // backwards
  locked(await client.post(`/api/projects/${id}/thread/advance`, { to: 'spec' }), 'spec'); // same
  await client.put(`/api/projects/${id}/spec`, { spec: SPEC });
  await advance(client, id, 'spend');
  locked(await client.post(`/api/projects/${id}/thread/advance`, { to: 'build' }), 'spend'); // build is authorized, not advanced
});

test('spec->spend with an incomplete spec is refused', async () => {
  s.setScript([]);
  const { client, id } = await bareProject();
  await client.put(`/api/projects/${id}/see`, { answers: ['Maya', 'birthday', 'a reveal'] });
  await advance(client, id, 'spec');
  locked(await client.post(`/api/projects/${id}/thread/advance`, { to: 'spend' }), 'spec');
});

test('future and completed stage comments are rejected; absent stage is the active one', async () => {
  s.setScript([]);
  const { client, id } = await bareProject();
  locked(await client.post(`/api/projects/${id}/thread/comment`, { message: 'Build it now', stage: 'spend' }), 'see');
  locked(await client.post(`/api/projects/${id}/thread/comment`, { message: 'Plan it now', stage: 'spec' }), 'see');
  await client.put(`/api/projects/${id}/see`, { answers: ['Maya', 'birthday', 'a reveal'] });
  await advance(client, id, 'spec');
  locked(await client.post(`/api/projects/${id}/thread/comment`, { message: 'Back to see', stage: 'see' }), 'spec');
  const thread = await client.get(`/api/projects/${id}/thread`);
  assert.equal(thread.data.activeStage, 'spec');
  assert.deepEqual(thread.data.stageStates, { see: 'completed', spec: 'active', spend: 'future', build: 'future' });
  const view = await client.get(`/api/projects/${id}`);
  assert.equal(view.data.activeStage, 'spec');
  assert.equal(view.data.stageStates.spec, 'active');
});

test('spec edit after spend is rejected, as are see writes and spec turns', async () => {
  s.setScript([]);
  const { client, id } = await newProject(s); // ends in spend
  locked(await client.put(`/api/projects/${id}/spec`, { spec: SPEC }), 'spend');
  locked(await client.put(`/api/projects/${id}/see`, { answers: ['a', 'b', 'c'] }), 'spend');
  locked(await client.post(`/api/projects/${id}/spec-turn`, { message: 'Change it' }), 'spend');
  locked(await client.post(`/api/projects/${id}/search`, { stage: 'spec', query: 'birthday reveal' }), 'spend');
  locked(await client.post(`/api/projects/${id}/spec/feedback`, { source: 'ChatGPT', text: 'Bigger buttons' }), 'spend');
});

test('import stage mismatch is rejected; absent stage lands in the active stage', async () => {
  s.setScript([]);
  const { client, id } = await bareProject();
  locked(await client.post(`/api/projects/${id}/imports`, { source: 'my notes', kind: 'notes', text: 'a reveal page', stage: 'spec' }), 'see');
  const ok = await client.post(`/api/projects/${id}/imports`, { source: 'my notes', kind: 'notes', text: 'a reveal page for Maya' });
  assert.equal(ok.status, 201, JSON.stringify(ok.data));
  await waitStatus(client, id);
  const thread = await client.get(`/api/projects/${id}/thread`);
  const attachment = thread.data.entries.find((e) => e.kind === 'attachment');
  assert.equal(attachment.stage, 'see');
  // PATCH/DELETE lock once the project reaches spend.
  await client.put(`/api/projects/${id}/see`, { answers: ['Maya', 'birthday', 'a reveal'] });
  await advance(client, id, 'spec');
  await client.put(`/api/projects/${id}/spec`, { spec: SPEC });
  await advance(client, id, 'spend');
  const patch = await client.req('PATCH', `/api/projects/${id}/imports/${ok.data.id}`, { source: 'renamed' });
  locked(patch, 'spend');
  locked(await client.del(`/api/projects/${id}/imports/${ok.data.id}`), 'spend');
});

test('first AI responses carry established / assumptions / openQuestions sections', async () => {
  s.setScript([]);
  const { client, id } = await bareProject();
  const comment = await client.post(`/api/projects/${id}/thread/comment`, { message: 'Make a birthday page for my sister', stage: 'see' });
  assert.equal(comment.status, 202, JSON.stringify(comment.data));
  await waitStatus(client, id);
  let thread = await client.get(`/api/projects/${id}/thread`);
  const seeReply = thread.data.entries.find((e) => e.stage === 'see' && e.author === 'ai' && e.kind === 'comment');
  assert.ok(seeReply, 'see coach reply in thread');
  for (const key of ['established', 'assumptions', 'openQuestions']) {
    assert.ok(Array.isArray(seeReply.meta.sections?.[key]) && seeReply.meta.sections[key].length, `see sections.${key} non-empty`);
  }
  const toSpec = await advance(client, id, 'spec');
  for (const key of ['established', 'assumptions', 'openQuestions']) {
    assert.ok(toSpec.entry.meta.sections[key].length, `spec sections.${key} non-empty`);
  }
  await client.put(`/api/projects/${id}/spec`, { spec: SPEC });
  const toSpend = await advance(client, id, 'spend');
  for (const key of ['established', 'assumptions', 'openQuestions']) {
    assert.ok(toSpend.entry.meta.sections[key].length, `spend sections.${key} non-empty`);
  }
  assert.match(toSpend.entry.meta.sections.openQuestions[0], /Fast or Best/);
  thread = await client.get(`/api/projects/${id}/thread`);
  assert.ok(thread.data.entries.some((e) => e.meta?.firstResponse && e.stage === 'spec'));
  assert.ok(thread.data.entries.some((e) => e.meta?.firstResponse && e.stage === 'spend'));
});

test('export contains thread.md with sections, budget.json, transcripts and revisions', async () => {
  s.setScript([]);
  const { client, id } = await newProject(s);
  const md = await client.get(`/api/projects/${id}/export?format=md&include=imports`);
  assert.equal(md.status, 200);
  for (const name of ['thread.md', 'budget.json', 'spec-coach.md', 'spec-revisions.json', 'spec-feedback.json', 'spec-meta.json', 'coach.md']) {
    assert.ok(String(md.data).includes(`## ${name}`), `export md has ${name}`);
  }
  assert.match(String(md.data), /### Established/);
  assert.match(String(md.data), /### Open questions/);
  const zipRes = await fetch(`${s.builderOrigin}/api/projects/${id}/export?format=zip&include=imports`, { headers: { cookie: client.cookie } });
  const names = unzipStored(Buffer.from(await zipRes.arrayBuffer())).map((f) => f.path);
  for (const name of ['thread.md', 'budget.json', 'spec.md', 'spec.json', 'spec-meta.json', 'spec-coach.md', 'spec-revisions.json', 'spec-feedback.json']) {
    assert.ok(names.includes(name), `export zip has ${name}: ${names.join(', ')}`);
  }
});
