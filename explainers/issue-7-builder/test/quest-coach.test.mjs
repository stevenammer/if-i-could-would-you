// The Vision Quest coach end to end on PROVIDER=fake and PGlite: a conversation that walks the interview to
// the Spec hand-off, imported context skipping covered areas, sidebar corrections the coach honors, the stage
// cap, a provider failure, the privacy screen, and the sidebar's ledger truth. Plus the static UI pins for
// voice and the collapsible sidebar, in the ui-static suite's style.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { startServer, waitStatus } from './helpers.mjs';

const read = (name) => readFileSync(new URL(`../public/${name}`, import.meta.url), 'utf8');

let s;
before(async () => { s = await startServer(); });
after(async () => { await s.close(); });

async function bareProject(s, client = s.client()) {
  const session = await client.post('/api/session', { turnstileToken: 't', adult: true });
  assert.equal(session.status, 200);
  const { data } = await client.post('/api/projects', { skin: 'forum' });
  return { client, id: data.id };
}
async function turn(client, id, message) {
  const r = await client.post(`/api/projects/${id}/quest-coach`, { message });
  assert.equal(r.status, 202, JSON.stringify(r.data));
  return (await waitStatus(client, id)).data;
}
async function finish(client, id) {
  const r = await client.post(`/api/projects/${id}/quest-coach/finish`, {});
  assert.equal(r.status, 202, JSON.stringify(r.data));
  return (await waitStatus(client, id)).data;
}
const view = (client, id) => client.get(`/api/projects/${id}/quest-coach`).then((r) => r.data);

test('a scripted conversation walks the interview to completion and lands in Spec with the context intact', async () => {
  const { client, id } = await bareProject(s);
  s.setScript([
    { json: { reply: "I'm assuming you want something small and personal. Who is it for?", ready: false, settled: [{ key: 'gift', value: 'a birthday card page' }], assumptions: ['You want it to feel personal, not store-bought.'] } },
    { json: { reply: "What's not working about how her birthday goes now?", ready: false, settled: [{ key: 'who', value: 'my sister Maya' }, { key: 'occurrence', value: 'her birthday' }], assumptions: [] } },
    { json: { reply: 'I have enough. Turn this into your plan whenever you are ready.', ready: true, settled: [{ key: 'problem', value: 'the card never arrives on time' }, { key: 'better', value: 'a page she opens on the day and smiles' }], assumptions: [] } },
    { json: { occurrence: 'Her birthday, next month.', problem: 'The card never arrives on time.', better: 'A page she opens on the day and smiles.', assumptions: ['The gift is a surprise.'] } },
  ]);
  assert.equal((await turn(client, id, 'I want to make a birthday card page')).status, 'done');
  assert.equal((await turn(client, id, 'My sister Maya, her birthday is next month')).status, 'done');
  assert.equal((await turn(client, id, 'The card never arrives on time, she should smile at a page instead')).status, 'done');
  let v = await view(client, id);
  assert.equal(v.ready, true);
  assert.equal(v.canFinish, true);
  assert.equal(v.messages.length, 6);
  assert.deepEqual(v.sidebar.confirmed.map((c) => c.key), ['gift', 'who', 'occurrence', 'problem', 'better']);
  assert.equal(v.sidebar.assumptions[0].text, 'You want it to feel personal, not store-bought.');
  assert.equal((await finish(client, id)).status, 'done');
  v = await view(client, id);
  assert.equal(v.done, true);
  assert.deepEqual(v.answers, ['Her birthday, next month.', 'The card never arrives on time.', 'A page she opens on the day and smiles.']);
  const project = await client.get(`/api/projects/${id}`);
  assert.equal(project.data.step, 'spec', 'a finished coach hands over to Spec exactly like a finished See');
  assert.deepEqual(project.data.see.answers, v.answers, 'the three answers sit in project.see, the shape Spec consumes');
  const file = await client.get(`/api/projects/${id}/see.md`);
  assert.equal(file.status, 200);
  assert.match(String(file.data), /The card never arrives on time\./);
});

test('the reader can move on early, before the coach says it has enough', async () => {
  const { client, id } = await bareProject(s);
  s.setScript([
    { json: { reply: 'Who is it for?', ready: false, settled: [{ key: 'gift', value: 'a quiz page' }], assumptions: [] } },
    { json: { occurrence: 'His graduation, in May.', problem: 'We live far apart and a card feels thin.', better: 'A quiz about our years as roommates.', assumptions: [] } },
  ]);
  await turn(client, id, 'A quiz page for my old roommate');
  const v = await view(client, id);
  assert.equal(v.ready, false);
  assert.equal(v.canFinish, true, 'one answered question is enough to allow moving on');
  assert.equal((await finish(client, id)).status, 'done');
  const done = await view(client, id);
  assert.equal(done.done, true);
  assert.equal(done.answers[0], 'His graduation, in May.');
});

test('an extraction that cannot fill the three answers fails plainly and keeps the conversation', async () => {
  const { client, id } = await bareProject(s);
  s.setScript([
    { json: { reply: 'What would you like to make?', ready: false, settled: [], assumptions: [] } },
    { json: { occurrence: '', problem: '', better: 'A page.', assumptions: [] } },
  ]);
  await turn(client, id, 'Something small');
  const status = await finish(client, id);
  assert.equal(status.status, 'failed');
  assert.match(status.message, /still needs to hear about/);
  const v = await view(client, id);
  assert.equal(v.done, false);
  assert.equal(v.messages.length, 2, 'the conversation is still there to continue');
});

test('imported context feeds the coach: covered areas are not asked again', async () => {
  const { client, id } = await bareProject(s);
  s.setScript([]);
  const imp = await client.post(`/api/projects/${id}/imports`, { source: 'Claude chat', kind: 'chat', text: 'occurrence: her birthday dinner\nproblem: the card never arrives on time\nassume: she loves surprises' });
  assert.equal(imp.status, 201, JSON.stringify(imp.data));
  const assess = await client.post(`/api/projects/${id}/imports/assess`, {});
  assert.equal(assess.status, 202);
  assert.equal((await waitStatus(client, id)).data.status, 'done');
  const before = await view(client, id);
  assert.deepEqual(before.sidebar.confirmed.map((c) => c.key), ['occurrence', 'problem']);
  assert.ok(before.sidebar.confirmed.every((c) => c.source === 'import'));
  assert.deepEqual(before.sidebar.unanswered.map((a) => a.key), ['gift', 'who', 'better', 'details', 'avoid']);
  assert.equal(before.sidebar.imported.sources[0].source, 'Claude chat');
  assert.equal(before.sidebar.assumptions[0].text, 'she loves surprises');
  // No script: the fake's defaults work from the state they are given, and occurrence and problem are covered.
  assert.equal((await turn(client, id, 'I want to make something for my sister')).status, 'done');
  const after = await view(client, id);
  const lastReply = after.messages[after.messages.length - 1].content;
  assert.doesNotMatch(lastReply, /What's the moment|falls flat/, 'the coach does not re-ask what the reader brought');
  assert.match(lastReply, /better look like/i, 'it asks about the first area still open');
});

test('a sidebar correction is free, and the next coach turn honors it', async () => {
  const { client, id } = await bareProject(s);
  s.setScript([
    { json: { reply: 'What would you like to make?', ready: false, settled: [], assumptions: ['She loves surprises.'] } },
  ]);
  await turn(client, id, 'A page for my sister');
  const callsBefore = s.calls().length;
  const corrected = await client.post(`/api/projects/${id}/quest-coach/correct`, { id: 'c1', action: 'confirm', text: 'She hates surprises. Keep it calm.' });
  assert.equal(corrected.status, 200, JSON.stringify(corrected.data));
  assert.equal(s.calls().length, callsBefore, 'correcting an assumption makes no provider call');
  assert.ok(corrected.data.sidebar.confirmed.some((c) => c.value === 'She hates surprises. Keep it calm.'));
  assert.equal(corrected.data.sidebar.assumptions[0].status, 'confirmed');
  s.setScript([]);
  assert.equal((await turn(client, id, 'Her birthday is next month and the card never arrives on time')).status, 'done');
  const v = await view(client, id);
  const lastReply = v.messages[v.messages.length - 1].content;
  assert.match(lastReply, /She hates surprises\. Keep it calm\./, 'the coach repeats the corrected version back');
  assert.doesNotMatch(lastReply, /loves surprises/i);
});

test('the sidebar budget is the ledger\u2019s numbers, and rendering it spends nothing', async () => {
  const { client, id } = await bareProject(s);
  s.setScript([
    { json: { reply: 'Who is it for?', ready: false, settled: [], assumptions: [] }, usage: { promptTokenCount: 100, candidatesTokenCount: 50, thoughtsTokenCount: 0 } },
  ]);
  await turn(client, id, 'A card page');
  const budget = (await client.get(`/api/projects/${id}/budget`)).data;
  const v = await view(client, id);
  assert.equal(v.budget.usedMicros, budget.see.usedMicros, 'sidebar spend equals the budget endpoint, from the same ledger sums');
  assert.equal(v.budget.capMicros, budget.see.capMicros);
  assert.equal(v.budget.remainingMicros, budget.see.capMicros - budget.see.usedMicros);
  assert.equal(v.person.remainingMicros, budget.person.remainingMicros);
  assert.ok(v.budget.usedMicros > 0, 'the turn really settled something');
  assert.ok(!('tokens' in v) && !('tokens' in v.sidebar), 'no token figure is shown: the system records settled micros, not tokens');
  const calls = s.calls().length;
  await view(client, id);
  await view(client, id);
  const exported = await client.get(`/api/projects/${id}/export?format=md`);
  assert.equal(exported.status, 200);
  assert.equal(s.calls().length, calls, 'reading the sidebar and exporting make no provider calls');
});

test('export mid-interview carries confirmed, assumed, and imported context', async () => {
  const { client, id } = await bareProject(s);
  s.setScript([]);
  await client.post(`/api/projects/${id}/imports`, { source: 'my notes', kind: 'notes', text: 'problem: the card never arrives on time' });
  await client.post(`/api/projects/${id}/imports/assess`, {});
  assert.equal((await waitStatus(client, id)).data.status, 'done');
  s.setScript([
    { json: { reply: 'Who is it for?', ready: false, settled: [{ key: 'gift', value: 'a birthday card page' }], assumptions: ['You want it to feel personal, not store-bought.'] } },
  ]);
  await turn(client, id, 'I want to make a birthday card page');
  const exported = await client.get(`/api/projects/${id}/export?format=md`);
  assert.equal(exported.status, 200);
  const text = String(exported.data);
  assert.match(text, /coach\.md/);
  assert.match(text, /What the gift is: a birthday card page/, 'confirmed context is in the export');
  assert.match(text, /You want it to feel personal, not store-bought\./, 'open assumptions are in the export');
  assert.match(text, /the card never arrives on time/, 'imported context is in the export');
});

test('the See stage cap stops the coach the way it stops the rest of See', async () => {
  const s2 = await startServer({ STAGE_CAP_SEE_MICROS: '1000' });
  try {
  const { client, id } = await bareProject(s2);
  const stopped = await client.post(`/api/projects/${id}/quest-coach`, { message: 'A card page' });
  assert.equal(stopped.status, 402);
  assert.equal(stopped.data.error, 'stage_cap');
  const search = await client.post(`/api/projects/${id}/search`, { stage: 'see', query: 'birthday cards' });
  assert.equal(search.status, 402, 'the same cap, the same answer, as See search');
  assert.equal(search.data.error, 'stage_cap');
  } finally { await s2.close(); }
});

test('a provider failure mid-conversation keeps everything gathered so far', async () => {
  const { client, id } = await bareProject(s);
  s.setScript([
    { json: { reply: 'Who is it for?', ready: false, settled: [{ key: 'gift', value: 'a card page' }], assumptions: [] } },
  ]);
  await turn(client, id, 'A card page');
  s.setScript([{ kind: 'status', status: 503 }, { kind: 'status', status: 503 }, { kind: 'status', status: 503 }]);
  const failed = await turn(client, id, 'My sister');
  assert.equal(failed.status, 'failed');
  const v = await view(client, id);
  assert.equal(v.messages.length, 2, 'the failed turn added nothing and lost nothing');
  assert.deepEqual(v.sidebar.confirmed.map((c) => c.key), ['gift']);
  s.setScript([{ json: { reply: "What's the moment?", ready: false, settled: [{ key: 'who', value: 'my sister' }], assumptions: [] } }]);
  assert.equal((await turn(client, id, 'My sister, for her birthday')).status, 'done');
  assert.equal((await view(client, id)).messages.length, 4, 'the conversation picks up where it left off');
});

test('the privacy screen blocks a pasted secret in a coach answer before any job exists', async () => {
  const { client, id } = await bareProject(s);
  const callsBefore = s.calls().length;
  const blocked = await client.post(`/api/projects/${id}/quest-coach`, { message: 'Her card is 4111 1111 1111 1111, use it' });
  assert.equal(blocked.status, 400);
  assert.equal(blocked.data.error, 'private_info');
  assert.equal(s.calls().length, callsBefore, 'nothing reached a provider');
  const v = await view(client, id);
  assert.equal(v.messages.length, 0);
});

test('voice is the browser\u2019s own recognition in the one composer: static pins', () => {
  const app = read('app.mjs');
  const html = read('index.html');
  assert.match(app, /webkitSpeechRecognition/);
  assert.match(app, /SpeechRecognition/);
  assert.match(html, /id="thread-mic"[^>]*hidden/, 'the composer mic ships hidden and is only shown where recognition exists');
  assert.doesNotMatch(app, /MediaRecorder/, 'no recording or upload path was added');
  assert.doesNotMatch(app, /transcribe/, 'no transcription service is called');
  assert.doesNotMatch(html, /quest-coach-mic|coach-side|quest-box|coach-box/, 'legacy coach interfaces are gone');
});

test('duplicate delivery leaves an active coach turn untouched; abandoned work recovers once', async () => {
  const { runJob } = await import('../lib/jobs.mjs');
  const { client, id } = await bareProject(s);
  s.setScript([{ kind: 'sleep', ms: 1000 }]);
  const posted = await client.post(`/api/projects/${id}/quest-coach`, { message: 'A card for my sister' });
  assert.equal(posted.status, 202);
  const jobId = posted.data.jobId;
  let job;
  for (let i = 0; i < 100; i++) {
    job = (await s.ctx.sql('SELECT * FROM jobs WHERE id = $1', [jobId]))[0];
    if (job?.provider_request_started_at) break;
    await new Promise(r => setTimeout(r, 20));
  }
  assert.ok(job.provider_request_started_at);
  const rows = () => s.ctx.sql('SELECT * FROM reservations WHERE idempotency_key LIKE $1 ORDER BY idempotency_key', [`job:${jobId}:%`]);
  const before = await rows();
  assert.deepEqual(await runJob(s.ctx, jobId), { ran: false, reason: 'busy' });
  assert.deepEqual(await rows(), before);
  assert.deepEqual((await s.ctx.sql('SELECT * FROM jobs WHERE id = $1', [jobId]))[0], job);
  assert.equal((await waitStatus(client, id)).data.status, 'done');
  assert.equal(s.calls().filter(c => c.call === 'quest_coach').length, 1);
  assert.equal((await view(client, id)).messages.length, 2);
  const settled = await rows();
  assert.equal(settled.length, 1);
  assert.equal(settled[0].state, 'settled');

  const key = `job:${jobId}:abandoned-test`;
  assert.equal((await s.ctx.ledger.reserve({ key, micros: 1000, payer: 'site' })).ok, true);
  assert.equal((await s.ctx.ledger.markStarted(key)), true);
  const old = new Date(Date.now() - 17 * 60_000).toISOString();
  await s.ctx.sql(`UPDATE jobs SET status = 'running', started_at = $2, heartbeat_at = $2 WHERE id = $1`, [jobId, old]);
  assert.equal((await client.get(`/api/projects/${id}/thread`)).status, 200);
  const failed = await waitStatus(client, id);
  assert.equal(failed.data.status, 'failed');
  assert.equal(failed.data.errorCode, 'uncertain');
  const recovered = await rows();
  const abandoned = recovered.find(r => r.idempotency_key === key);
  assert.equal(abandoned.state, 'settled');
  assert.equal(Number(abandoned.actual_micros), 1000);
  assert.deepEqual(recovered.filter(r => r.idempotency_key !== key), settled);
  assert.deepEqual(await runJob(s.ctx, jobId), { ran: false, reason: 'finished' });
  assert.equal(s.calls().filter(c => c.call === 'quest_coach').length, 1);
});
