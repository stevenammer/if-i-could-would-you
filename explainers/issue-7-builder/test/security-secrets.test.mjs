// Hostile fixtures for the secrets pass (Dec 11 security track): a confirmed import still never
// sends its private-looking part to a provider. Fake keys only, built by concatenation so this
// file itself holds no credential-shaped literal. The callOnce test captures the exact request
// object a provider would receive and asserts on its text.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, waitStatus } from './helpers.mjs';
import { makePdf } from './helpers/import-fixtures.mjs';
import { redactSecrets, redactSecretsDeep } from '../lib/privacy.mjs';
import { assembleContext, privacyFlags } from '../lib/imports.mjs';
import { seedSpec, applyImportedSpec, applyCoachSpec } from '../lib/spec.mjs';
import { threadEntryView, queueSectionText } from '../lib/thread.mjs';
import { buildEvidencePacket } from '../lib/debrief.mjs';
import { importVisionRequest, importAssessRequest, coachRequest, buildRequest } from '../lib/prompts.mjs';
import { callOnce } from '../lib/jobs.mjs';

const KEY = 'sk-' + 'aB3'.repeat(12);
const PASS = 'hunter' + '22secret';
const CARD = '4242 4242 4242 4242';
const MAIL = 'maya.rivera@' + 'gmail.com'; // concatenated, like the fake keys above
const clean = (text, label) => {
  const s = typeof text === 'string' ? text : JSON.stringify(text);
  for (const secret of [KEY, PASS, CARD, MAIL]) assert.ok(!s.includes(secret), `${label} leaked ${secret.slice(0, 6)}...`);
};

test('redactSecrets hides every secret shape and keeps ordinary text and data URIs', () => {
  for (const [label, text] of [
    ['api key', `my key is ${KEY} ok`],
    ['labeled password', `password: ${PASS}`],
    ['password in words', `the password is ${PASS} today`],
    ['json api key', `{"api_key": "allletterssecretvalue"}`],
    ['url credentials', 'see https://user:s3cr3tpass@example.com/x'],
    ['basic auth', 'Authorization: Basic dXNlcjpwYXNzd29yZA=='],
    ['card', `card ${CARD}`],
    ['email', `mail ${MAIL} please`],
    ['split key', 'wrapped sk- abcd1234 efgh5678 ijkl9012 end'],
    ['zero width key', `key ${KEY.slice(0, 3)}\u200b${KEY.slice(3)}`],
    ['private key block', '-----BEGIN ' + 'PRIVATE KEY-----\nMIIabc123secret\n-----END PRIVATE KEY----- after'],
  ]) {
    const out = redactSecrets(text);
    clean(out, label);
    assert.ok(out.includes('[private detail hidden]'), `${label}: ${out}`);
  }
  assert.equal(redactSecrets('a birthday cake for mum, token of thanks'), 'a birthday cake for mum, token of thanks');
  const uri = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  assert.equal(redactSecrets(`img ${uri} end`), `img ${uri} end`);
  clean(redactSecretsDeep({ spec: { title: KEY }, list: [`password: ${PASS}`] }), 'deep');
  // The confirm gate flags the same shapes redaction hides.
  for (const text of [`password is ${PASS}`, '{"api_key": "allletterssecretvalue"}', 'https://user:s3cr3tpass@example.com/x']) {
    assert.ok(privacyFlags(text).length > 0, `flagged: ${text.slice(0, 24)}`);
  }
});

test('context packet, manifest, seed, imported and coach specs carry no secret', () => {
  const packet = assembleContext({
    confirmed: [{ key: 'gift', label: 'gift', value: `a reveal, key ${KEY}` }],
    assessment: { settled: [{ key: 'who', answer: `for Maya, password: ${PASS}`, from: [{ importId: '1', quote: `password: ${PASS}` }] }],
      assumptions: [{ text: `mail ${MAIL}` }], conflicts: [], open: [] },
    imports: [{ id: '1', source: `notes ${KEY}`, kind: 'notes', sendable: true, text: `problem: cards late\nkey ${KEY}\ncard ${CARD}` },
      { id: '2', source: `held password: ${PASS}`, kind: 'notes', sendable: false, text: `password: ${PASS}`, keptBytes: 10 }],
    transcriptSummary: `- my key is ${KEY}`,
    queued: [{ seq: 1, stage: 'build', body: `use ${KEY} please` }],
    maxBytes: 12 * 1024,
  });
  clean(packet.text, 'packet text');
  clean(packet.manifest, 'packet manifest');
  assert.ok(packet.text.includes('cards late'), 'the rest of the import still reaches the model');

  const seeded = seedSpec({ confirmed: [{ key: 'gift', value: `reveal ${KEY}` }], assessment: { settled: [{ key: 'who', answer: `Maya, password: ${PASS}` }] }, at: 'now' });
  clean(seeded.spec, 'spec seed');
  const imported = applyImportedSpec({ existing: null, meta: null, at: 'now',
    imported: { title: `Gift ${KEY}`, behaviors: [{ id: 'b1', when: 'tap', then: `show password: ${PASS}` }] } });
  clean(imported.spec, 'imported spec');
  const coached = applyCoachSpec({ existing: null, meta: null, at: 'now', draft: { title: `Gift ${KEY}` } });
  clean(coached.spec, 'coach spec');
});

test('thread view, queued section, debrief packet and vision filename carry no secret', async () => {
  clean(threadEntryView({ id: '1', seq: 1, stage: 'see', kind: 'comment', author: 'you', body: `key ${KEY}`, meta: {}, created_at: new Date() }), 'thread view');
  clean(queueSectionText([{ seq: 1, stage: 'build', body: `password: ${PASS}` }]), 'queued section');
  clean(importVisionRequest(`photo-${KEY}.png`).user, 'vision filename');
  const packet = await buildEvidencePacket(async () => [], {
    id: 'p1', spec: { title: `Gift ${KEY}`, behaviors: [{ when: 'tap', then: `show password: ${PASS}` }], out_of_scope: [CARD] },
    see: { answers: [`Maya ${KEY}`, 'birthday', 'reveal'] }, spec_rev: 1, coach_turns: 0, current_version: null, fixes_since_confirm: 0,
  });
  clean(packet, 'debrief packet');
});

test('callOnce hides secrets from the exact request every provider receives', async () => {
  let captured = null;
  const ctx = {
    env: {}, clock: { now: () => new Date() },
    sql: async (q) => (q.includes('FROM jobs j')
      ? [{ id: 'p1', spec_rev: 1, under18: false, status: 'running', attempts: 1 }] : []),
    ledger: { reserve: async () => ({ ok: true }), markStarted: async () => true, settle: async () => {} },
    providers: { fake: { call: async (request) => { captured = request; return { kind: 'ok', text: 'hi', usage: { promptTokenCount: 1, candidatesTokenCount: 1 } }; } } },
  };
  const job = { id: 'job1', attempts: 1, visitor_id: 'v1', net_hash: 'n', project_id: 'p1', stage: 'send', kind: 'build', budget_micros: null, spec_rev: null };
  const rung = { rung: 'fake', model: 'm', price: 'flash' };
  // One request carrying every structured field any path attaches, plus prompt text.
  const request = {
    system: `system ${KEY}`,
    user: [coachRequest({ see: { answers: [KEY] }, coach: [], coach_turns: 1 }, `password: ${PASS}`).user,
      buildRequest({ title: KEY }, {}).user,
      importAssessRequest([{ id: '1', source: KEY, kind: 'notes', text: `card ${CARD}` }]).user].join('\n'),
    query: `search ${KEY}`,
    spec: { title: KEY },
    imports: [{ id: '1', source: KEY, text: `password: ${PASS}` }],
    questCoach: { state: { messages: [{ role: 'user', content: KEY }] }, message: `password: ${PASS}` },
    feedback: [{ source: 'chat', text: CARD }],
    message: `password: ${PASS}`,
    discuss: { message: KEY, planText: `plan password: ${PASS}`, queued: [{ body: CARD }] },
    image: { mime: 'image/png', base64: 'aGVsbG8=' },
  };
  const result = await callOnce(ctx, job, { call: 'build', tier: 'fast', payer: 'reader', rung, request, inputBytes: 100 });
  assert.equal(result.kind, 'ok');
  clean(captured, 'provider request');
  assert.equal(captured.image.base64, 'aGVsbG8=', 'the image payload is left alone');
  assert.ok(captured.user.includes('[private detail hidden]'));
});

// ------------------------------------------------------------------ end to end on the fake provider
let s;
before(async () => { s = await startServer({ SEARCH: 'fake' }); });
after(async () => { await s.close(); });

async function fresh() {
  const client = s.client();
  await client.post('/api/session', { turnstileToken: 't', adult: true });
  const { data } = await client.post('/api/projects', { skin: 'forum' });
  return { client, id: data.id };
}

test('confirmed paste, txt and pdf imports: assessment, thread, spec and export carry no secret', async () => {
  const { client, id } = await fresh();
  // A secret in the source label itself is refused outright by the privacy screen.
  const refusedSource = await client.post(`/api/projects/${id}/imports`, { source: `notes ${KEY}`, kind: 'notes', text: 'hello' });
  assert.notEqual(refusedSource.status, 201);
  clean(refusedSource.data, 'refused source response');
  const paste = (await client.post(`/api/projects/${id}/imports`, {
    source: 'notes', kind: 'notes',
    text: `problem: cards arrive late\nbetter: the card shows on her birthday\nmy key is ${KEY}\npassword: ${PASS}`,
  })).data;
  assert.ok(paste.privacy.flags.length > 0, 'flagged before confirm');
  clean(paste.source, 'import source label');
  await client.post(`/api/projects/${id}/imports/${paste.id}/confirm`, {});
  assert.equal((await waitStatus(client, id, { timeoutMs: 15_000 })).data.status, 'done');

  const form = new FormData();
  form.append('file', new Blob([`who: Maya\ncard ${CARD}\nmail ${MAIL}`]), `plan-${KEY}.txt`);
  const up = await fetch(`${s.builderOrigin}/api/projects/${id}/imports/file`,
    { method: 'POST', headers: { cookie: client.cookie }, body: form });
  assert.equal(up.status, 201);
  const uploaded = await up.json();
  clean(uploaded.fileName, 'uploaded file name');
  if (uploaded.privacy.flags.length && !uploaded.confirmed) {
    await client.post(`/api/projects/${id}/imports/${uploaded.id}/confirm`, {});
    await waitStatus(client, id, { timeoutMs: 15_000 });
  }

  const pdfForm = new FormData();
  pdfForm.append('file', new Blob([makePdf(['who: Maya', `password: ${PASS}`])]), 'notes.pdf');
  const pdfUp = await fetch(`${s.builderOrigin}/api/projects/${id}/imports/file`,
    { method: 'POST', headers: { cookie: client.cookie }, body: pdfForm });
  assert.equal(pdfUp.status, 201);
  const pdfImport = await pdfUp.json();
  if (pdfImport.privacy.flags.length && !pdfImport.confirmed) {
    await client.post(`/api/projects/${id}/imports/${pdfImport.id}/confirm`, {});
    await waitStatus(client, id, { timeoutMs: 15_000 });
  }

  const imports = (await client.get(`/api/projects/${id}/imports`)).data;
  clean(imports, 'imports view with assessment state');
  const thread = (await client.get(`/api/projects/${id}/thread`)).data;
  clean(thread, 'thread');
  const project = (await client.get(`/api/projects/${id}`)).data;
  clean(project, 'project view');
  const exported = await client.get(`/api/projects/${id}/export?format=md`);
  clean(exported.data, 'markdown export');
  const zip = await fetch(`${s.builderOrigin}/api/projects/${id}/export?format=zip&include=imports`,
    { headers: { cookie: client.cookie } });
  const zipText = Buffer.from(await zip.arrayBuffer()).toString('latin1');
  clean(zipText, 'zip export');
  // Stored state too: the assessment quotes, the seeded spec, thread rows and frozen job
  // inputs are all later prompt material, so none of them may carry the secret either.
  const stored = await s.ctx.sql('SELECT assessment, spec, quest_coach, coach FROM projects WHERE id = $1', [id]);
  clean(stored, 'stored project state');
  clean(await s.ctx.sql('SELECT body, meta FROM thread_entries WHERE project_id = $1', [id]), 'stored thread rows');
  clean(await s.ctx.sql('SELECT input_json, result_json FROM jobs WHERE project_id = $1', [id]), 'stored job inputs and results');
});
