// First-response rendering (reference interaction prototype): the first AI response in
// See and Spec lists Established requirements / Assumptions / Open questions as distinct
// structured sections, Spec opens with the living specification, the Spend and Build
// posts disclose Assumptions and Open questions, and every AI reply that cost money
// carries its own settled cost. Fake provider only; scripted replies deliberately omit
// sections so the deterministic completion is what is under test, not the model.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { startServer, waitStatus, SPEC, HTML_OK, advance, approveAndBuild } from './helpers.mjs';
import { memoryDatabase } from '../lib/migrate.mjs';
import { pgliteSql } from '../lib/db.mjs';
import { ensureBackfill, listEntries } from '../lib/thread.mjs';
import { renderThread } from '../public/thread.mjs';
import { readFileSync } from 'node:fs';
import { COACH_SYSTEM, DISCUSS_SYSTEM, SPEC_DRAFT_SCHEMA } from '../lib/prompts.mjs';
import { INTERVIEW_SYSTEM } from '../lib/coach.mjs';

let s;
before(async () => { s = await startServer(); });
after(async () => { await s.close(); });

async function bareProject(client = s.client()) {
  const session = await client.post('/api/session', { turnstileToken: 't', adult: true });
  assert.equal(session.status, 200);
  const { data } = await client.post('/api/projects', { skin: 'forum' });
  return { client, id: data.id };
}
const entriesOf = async (client, id) => (await client.get(`/api/projects/${id}/thread`)).data.entries;

function assertCompleteSections(entry, label) {
  const sec = entry?.meta?.sections;
  assert.ok(sec, `${label}: entry carries meta.sections`);
  for (const key of ['established', 'assumptions', 'openQuestions']) {
    assert.ok(Array.isArray(sec[key]) && sec[key].length > 0 && sec[key].every((x) => typeof x === 'string' && x.trim()),
      `${label}: ${key} is a non-empty list, got ${JSON.stringify(sec[key])}`);
  }
  return sec;
}

test('prompts and schema ask every coach/discussion reply for the three sections', () => {
  for (const [name, prompt] of [['See coach', INTERVIEW_SYSTEM], ['Spec coach', COACH_SYSTEM], ['Spend/Build discussion', DISCUSS_SYSTEM]]) {
    for (const key of ['established', 'assumptions', 'openQuestions']) {
      assert.ok(prompt.includes(`"${key}"`), `${name} prompt names "${key}"`);
    }
  }
  for (const key of ['established', 'assumptions', 'openQuestions']) {
    assert.ok(SPEC_DRAFT_SCHEMA.required.includes(key), `spec schema requires ${key}, so a structured reply cannot omit it`);
    assert.equal(SPEC_DRAFT_SCHEMA.properties[key].type, 'ARRAY');
  }
});

test('living posts: See opens with the original vision, Spec with the living specification', () => {
  const app = readFileSync(new URL('../public/app.mjs', import.meta.url), 'utf8');
  assert.match(app, /e\.author === 'you' && \(e\.kind === 'post' \|\| e\.kind === 'comment'\)/,
    'the See post shows the reader\'s first entry (kind post) as the original vision');
  assert.match(app, /kicker\.textContent = 'ORIGINAL VISION'/);
  assert.match(app, /postSections\(body, 'see', \{ established: true \}\)/,
    'the See post renders Established requirements, Assumptions and Open questions');
  assert.match(app, /LIVING SPECIFICATION/, 'Spec opens with the living specification');
  assert.match(app, /postSections\(body, 'spec'\)/, 'the Spec post discloses Assumptions and Open questions');
  assert.match(app, /postSections\(body, 'spend'\)/, 'the Spend post discloses Assumptions and Open questions');
  assert.match(app, /postSections\(body, 'build'\)/, 'the Build post discloses Assumptions and Open questions');
});

test('See first AI response: complete sections and its own reply cost, even when the model omits sections', async () => {
  const { client, id } = await bareProject();
  s.setScript([{ json: { reply: 'Who is it for?', ready: false, settled: [{ key: 'gift', value: 'a chameleon painting game' }], assumptions: [] } }]);
  const r = await client.post(`/api/projects/${id}/thread/comment`, { message: 'A chameleon painting game', stage: 'see' });
  assert.equal(r.status, 202, JSON.stringify(r.data));
  assert.equal((await waitStatus(client, id)).data.status, 'done');
  const entries = await entriesOf(client, id);
  const ai = entries.find((e) => e.stage === 'see' && e.author === 'ai' && e.kind === 'comment');
  assertCompleteSections(ai, 'See first response');
  assert.ok(ai.costMicros > 0, `See first response carries its settled reply cost, got ${ai.costMicros}`);
});

test('attach-first: the assessment is the See first response, with sections and reply cost', async () => {
  s.setScript([]);
  const { client, id } = await bareProject();
  const imp = await client.post(`/api/projects/${id}/imports`, {
    source: 'my notes', kind: 'notes',
    text: 'occurrence: her birthday\nproblem: the card is late\nbetter: a page she opens\nassume: It is a surprise.\nask: Should she be able to save designs?',
  });
  assert.equal(imp.status, 201, JSON.stringify(imp.data));
  await waitStatus(client, id); // auto-assess
  const entries = await entriesOf(client, id);
  const assessed = entries.find((e) => e.stage === 'see' && /Read what you brought/.test(e.body));
  assert.ok(assessed, 'assessment entry exists');
  const sec = assertCompleteSections(assessed, 'assessment first response');
  assert.ok(sec.assumptions.some((a) => /surprise/i.test(a)), `the brought assumption is disclosed: ${JSON.stringify(sec.assumptions)}`);
  assert.ok(assessed.costMicros > 0, `assessment carries its settled reply cost, got ${assessed.costMicros}`);
  assert.equal(assessed.meta.firstResponse, true, 'labeled the first response when nothing AI came before it');
});

test('Spec and Spend first responses: complete sections; Spend asks the engine question', async () => {
  s.setScript([]);
  const { client, id } = await bareProject();
  await client.put(`/api/projects/${id}/see`, { answers: ['Maya', 'birthday', 'a reveal'] });
  await advance(client, id, 'spec');
  let entries = await entriesOf(client, id);
  const specFirst = entries.find((e) => e.stage === 'spec' && e.meta?.firstResponse);
  assertCompleteSections(specFirst, 'Spec first response');
  await client.put(`/api/projects/${id}/spec`, { spec: SPEC });
  await advance(client, id, 'spend');
  entries = await entriesOf(client, id);
  const spendFirst = entries.find((e) => e.stage === 'spend' && e.meta?.firstResponse);
  const sec = assertCompleteSections(spendFirst, 'Spend first response');
  assert.ok(sec.openQuestions.some((q) => /Fast or Best/.test(q)), 'Spend open questions include the engine choice');
});

test('Build post discloses the actual assumptions and open questions, never a blanket "none"', async () => {
  s.setScript([]);
  const { client, id } = await bareProject();
  const imp = await client.post(`/api/projects/${id}/imports`, {
    source: 'my notes', kind: 'notes',
    text: 'occurrence: her birthday\nproblem: the card is late\nbetter: a page she opens\nassume: It is a surprise.\nask: Should she be able to save designs?',
  });
  assert.equal(imp.status, 201, JSON.stringify(imp.data));
  await waitStatus(client, id);
  await client.put(`/api/projects/${id}/see`, { answers: ['Maya', 'birthday', 'a reveal'] });
  await advance(client, id, 'spec');
  await client.put(`/api/projects/${id}/spec`, { spec: SPEC });
  await advance(client, id, 'spend');
  s.setScript([{ text: HTML_OK() }, { json: { verdict: 'allowed' } }]);
  const { build } = await approveAndBuild(client, id);
  assert.equal(build.status, 202, JSON.stringify(build.data));
  assert.equal((await waitStatus(client, id, { timeoutMs: 15_000 })).data.status, 'done');
  const entries = await entriesOf(client, id);
  const plan = entries.find((e) => e.stage === 'build' && e.meta?.buildPlan);
  assert.ok(plan, 'build plan entry exists');
  const sec = assertCompleteSections(plan, 'Build first post');
  assert.ok(sec.assumptions.some((a) => /surprise/i.test(a)),
    `Build discloses the real assumption instead of claiming none: ${JSON.stringify(sec.assumptions)}`);
  assert.ok(!sec.openQuestions.every((q) => /No open questions block/.test(q)),
    `Build discloses real open questions instead of claiming none: ${JSON.stringify(sec.openQuestions)}`);
  const finished = entries.find((e) => e.stage === 'build' && /Build finished/.test(e.body));
  assert.ok(finished.costMicros > 0, 'the finished build entry carries its settled cost');
});

test('backfill: legacy first responses keep their sections and reply costs', async () => {
  const pg = await memoryDatabase();
  try {
    const sql = pgliteSql(pg);
    const visitor = randomUUID(); const project = randomUUID();
    const at = '2026-12-11T12:00:00.000Z';
    await sql('INSERT INTO visitors (id, token_hash, created_at) VALUES ($1, $2, $3::timestamptz)', [visitor, `t-${visitor}`, at]);
    const questCoach = {
      messages: [
        { role: 'user', content: 'A chameleon painting game' },
        { role: 'assistant', content: 'Who is it for?', costMicros: 4200 },
        { role: 'user', content: 'My daughter' },
        { role: 'assistant', content: 'Lovely. When is the moment?', costMicros: 3900 },
      ],
      confirmed: [{ key: 'gift', label: 'Gift', value: 'a chameleon painting game', source: 'coach' }],
      assumptions: [{ id: 'c1', text: 'It is a surprise.', status: 'open', source: 'coach' }],
      fixes: {}, ready: false, done: false, answers: null,
    };
    const assessment = {
      at, maturity: 'partial',
      settled: [{ key: 'gift', answer: 'a chameleon painting game', from: [] }],
      open: [{ key: 'who', question: 'Who is it for?', why: 'Not said yet.' }],
      assumptions: [{ text: 'It is a surprise.', from: [], approved: false }],
      conflicts: [], opportunities: [], inferred: [], costMicros: 3300,
    };
    await sql(`INSERT INTO projects (id, visitor_id, quest_coach, coach, assessment, spec, spec_rev, created_at, updated_at)
      VALUES ($1, $2, $3::jsonb, $4::jsonb, $5::jsonb, $6::jsonb, 1, $7::timestamptz, $7::timestamptz)`,
    [project, visitor, JSON.stringify(questCoach),
      JSON.stringify([
        { role: 'reader', text: 'Make it warmer', at },
        { role: 'coach', text: 'Warmer it is', phase: 'questions', at, costMicros: 5100,
          sections: { established: ['Plan: Birthday Reveal'], assumptions: ['Warm colors fit.'], openQuestions: ['Which colors?'] } },
      ]),
      JSON.stringify(assessment), JSON.stringify(SPEC), at]);
    const row = (await sql('SELECT * FROM projects WHERE id = $1', [project]))[0];
    await ensureBackfill(sql, row);
    const { entries } = await listEntries(sql, project, { limit: 50 });
    const seeAi = entries.filter((e) => e.stage === 'see' && e.author === 'ai' && e.kind === 'comment');
    assert.equal(seeAi.length, 2);
    assertCompleteSections(seeAi[0], 'backfilled See first response');
    assert.equal(seeAi[0].costMicros, 4200, 'backfilled See reply keeps its settled cost');
    assert.equal(seeAi[1].costMicros, 3900, 'later backfilled See replies keep their costs too');
    const assessed = entries.find((e) => /Read what you brought/.test(e.body));
    assertCompleteSections(assessed, 'backfilled assessment');
    assert.equal(assessed.costMicros, 3300, 'backfilled assessment keeps its settled cost');
    const specAi = entries.find((e) => e.stage === 'spec' && e.author === 'ai' && e.kind === 'comment');
    const sec = assertCompleteSections(specAi, 'backfilled Spec first response');
    assert.deepEqual(sec.assumptions, ['Warm colors fit.'], 'stored Spec sections survive backfill verbatim');
    assert.equal(specAi.costMicros, 5100, 'backfilled Spec reply keeps its settled cost');
  } finally { await pg.close(); }
});

// Minimal DOM stand-in: renderThread only creates elements, sets text/class/attrs,
// appends children and replaces the root's children.
class El {
  constructor(tag) { this.tagName = tag; this.nodeType = 1; this.children = []; this.className = ''; this.attrs = {}; this._text = ''; }
  set textContent(v) { this._text = String(v); this.children = []; }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(''); }
  setAttribute(k, v) { this.attrs[k] = v; }
  addEventListener() {}
  append(...kids) { for (const k of kids) this.children.push(k); }
  replaceChildren() { this.children = []; this._text = ''; }
}
const fakeDoc = {
  createElement: (tag) => new El(tag),
  createTextNode: (text) => { const el = new El('#text'); el._text = String(text); return el; },
};
function headingsOf(el, out = []) {
  if (/^h[34]$/.test(el.tagName)) out.push({ text: el.textContent, className: el.className });
  for (const c of el.children) headingsOf(c, out);
  return out;
}

test('rendering: a first response shows all three distinct section headings and its reply cost', () => {
  const money = (m) => `$${(m / 1_000_000).toFixed(4)}`;
  const root = new El('ol');
  renderThread(fakeDoc, root, [{
    id: 'e1', seq: 1, stage: 'spec', kind: 'post', author: 'ai', body: 'Here is the plan so far.',
    costMicros: 12400,
    meta: { firstResponse: true, sections: { established: ['Painting studio'], assumptions: [], openQuestions: ['Save designs?'] } },
  }], { money });
  const headings = headingsOf(root);
  assert.deepEqual(headings.map((h) => h.text), ['Established requirements', 'Assumptions', 'Open questions'],
    'all three headings render, in order, even when one list is empty');
  assert.deepEqual(headings.map((h) => h.className),
    ['section-heading list-established', 'section-heading list-assumptions', 'section-heading list-open'],
    'each section is visually distinct');
  assert.match(root.textContent, /AI · First response/);
  assert.match(root.textContent, /this reply cost \$0\.0124/, 'the reply cost is named on the first response itself');
  assert.match(root.textContent, /No assumptions right now\./, 'an empty list says so instead of vanishing');
});
