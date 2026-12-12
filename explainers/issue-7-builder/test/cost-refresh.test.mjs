// Costs update after every response (Track C): the thread payload carries the same budget
// shape as /budget (stage breakdown, settled vs pending, site-paid debrief, person remainder),
// /status carries the current job's live settled/pending cost on every poll, build thread
// entries carry their cost, and totals reconcile across payloads. Fake provider; no real spend.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, waitStatus, SPEC, HTML_OK, advance } from './helpers.mjs';
import { expectedMicros, reserveMicros, limitFor } from '../lib/caps.mjs';

let s;
before(async () => { s = await startServer(); });
after(async () => { await s.close(); });

async function project() {
  const client = s.client();
  await client.post('/api/session', { turnstileToken: 't', adult: true });
  const { data } = await client.post('/api/projects', { skin: 'forum' });
  return { client, id: data.id };
}

test('coach, extract, assessment: thread budget refreshes and reconciles with /budget', async () => {
  const { client, id } = await project();
  s.setScript([]);
  await client.post(`/api/projects/${id}/imports`,
    { source: 'my notes', kind: 'notes', stage: 'see', text: 'occurrence: her birthday\nproblem: the card is late\nbetter: a page she opens' });
  assert.equal((await waitStatus(client, id)).data.status, 'done', 'assessment done');
  let t = (await client.get(`/api/projects/${id}/thread`)).data;
  assert.ok(t.budget, 'thread payload carries the budget');
  assert.ok(t.budget.see.settledMicros > 0, 'assessment settled into See');
  assert.equal(t.budget.see.pendingMicros, 0);
  assert.ok(t.budget.see.capMicros > 0, 'labeled stage-cap denominator');
  assert.ok(t.budget.person.capMicros > 0 && t.budget.person.remainingMicros < t.budget.person.capMicros);
  const seeAfterAssess = t.budget.see.settledMicros;

  s.setScript([{ json: { reply: 'Who is it for?', ready: true, settled: [{ key: 'gift', value: 'a card page' }], assumptions: [] } }]);
  const turn = await client.post(`/api/projects/${id}/thread/comment`, { message: 'A birthday card page', stage: 'see' });
  assert.equal(turn.status, 202);
  const status = await waitStatus(client, id);
  assert.equal(status.data.status, 'done');
  assert.ok(status.data.cost.settledMicros > 0, 'status carries the coach job cost');
  assert.equal(status.data.cost.pendingMicros, 0);
  assert.ok(status.data.person.remainingMicros < status.data.person.capMicros);
  t = (await client.get(`/api/projects/${id}/thread`)).data;
  assert.ok(t.budget.see.settledMicros > seeAfterAssess, 'coach turn refreshed See settled');
  const ai = t.entries.find((e) => e.author === 'ai' && e.body === 'Who is it for?');
  assert.ok(ai.costMicros > 0, 'per-reply cost on the thread entry');

  s.setScript([{ json: { occurrence: 'her birthday', problem: 'the card is late', better: 'a page she opens', assumptions: [] } }]);
  const finish = await client.post(`/api/projects/${id}/quest-coach/finish`, {});
  assert.equal(finish.status, 202, JSON.stringify(finish.data));
  assert.equal((await waitStatus(client, id)).data.status, 'done');
  const budget = (await client.get(`/api/projects/${id}/budget`)).data;
  t = (await client.get(`/api/projects/${id}/thread`)).data;
  assert.equal(t.budget.see.settledMicros, budget.see.settledMicros, 'thread and /budget agree');
  assert.equal(t.budget.settledMicros,
    budget.see.settledMicros + budget.spec.settledMicros + budget.send.settledMicros + budget.debrief.settledMicros,
    'running total is the stage sum');
  assert.ok('tokens' in t.budget && 'tokensComplete' in t.budget, 'tokens present or labeled unavailable (null)');
});

test('build: pending visible on status polls, settled after, entry cost matches', async () => {
  const { client, id } = await project();
  await client.put(`/api/projects/${id}/see`, { answers: ['Maya', 'birthday', 'a reveal'] });
  await advance(client, id, 'spec');
  await client.put(`/api/projects/${id}/spec`, { spec: SPEC });
  await advance(client, id, 'spend');
  s.setScript([{ kind: 'sleep', ms: 900 }, { text: HTML_OK() }, { json: { verdict: 'allowed' } }]);
  const a = await client.post(`/api/projects/${id}/approve`, { tier: 'fast', operation: 'build' });
  const b = await client.post(`/api/projects/${id}/build`,
    { tier: 'fast', turnstileToken: 't', approvalId: a.data.approvalId, specHash: a.data.specHash });
  assert.equal(b.status, 202);
  let sawPending = false;
  for (let i = 0; i < 60; i++) {
    const st = (await client.get(`/api/projects/${id}/status`)).data;
    if (st.cost?.pendingMicros > 0) { sawPending = true; break; }
    if (!['queued', 'running'].includes(st.status)) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.ok(sawPending, 'pending reservation visible while the build runs');
  const done = await waitStatus(client, id, { timeoutMs: 15_000 });
  assert.equal(done.data.status, 'done');
  assert.ok(done.data.cost.settledMicros > 0 && done.data.cost.pendingMicros === 0, 'settled after finish');
  assert.ok(done.data.cost.chargedMicros > 0 && done.data.cost.chargedMicros <= done.data.cost.settledMicros,
    'reader share named separately from site-paid safety check');
  const t = (await client.get(`/api/projects/${id}/thread`)).data;
  const finished = t.entries.find((e) => /Build finished/.test(e.body));
  assert.ok(finished.costMicros > 0, 'build thread entry carries its cost');
  assert.equal(finished.costMicros, done.data.cost.settledMicros, 'entry cost reconciles with status cost');
  assert.ok(t.budget.send.settledMicros >= finished.costMicros);
  assert.equal(t.budget.send.pendingMicros, 0);
  assert.equal(t.budget.spend.settledMicros, 0, 'no Spend discussion, so Spend is zero');
  assert.equal(t.budget.build.settledMicros, t.budget.send.settledMicros, 'build money attributed to Build');
  assert.equal(t.budget.spend.settledMicros + t.budget.build.settledMicros, t.budget.send.settledMicros,
    'spend + build = send after a build');

  // Debrief: site-paid, in its own budget block and on the debrief payload itself.
  s.setScript([]);
  const debrief = await client.post(`/api/projects/${id}/debrief`, {});
  assert.ok([200, 201].includes(debrief.status), JSON.stringify(debrief.data).slice(0, 300));
  assert.ok(debrief.data.cost, 'debrief payload carries its cost');
  assert.equal(debrief.data.cost.payer, 'site');
  const budget = (await client.get(`/api/projects/${id}/budget`)).data;
  assert.equal(budget.debrief.payer, 'site');
  assert.ok(budget.debrief.settledMicros >= debrief.data.cost.costMicros);
  const t2 = (await client.get(`/api/projects/${id}/thread`)).data;
  assert.equal(t2.budget.debrief.settledMicros, budget.debrief.settledMicros, 'reload refresh shows the debrief cost');
});

test('build progress is in the thread payload at any stage, gone when finished', async () => {
  const { client, id } = await project();
  await client.put(`/api/projects/${id}/see`, { answers: ['Maya', 'birthday', 'a reveal'] });
  await advance(client, id, 'spec');
  await client.put(`/api/projects/${id}/spec`, { spec: SPEC });
  await advance(client, id, 'spend');
  s.setScript([{ kind: 'sleep', ms: 900 }, { text: HTML_OK() }, { json: { verdict: 'allowed' } }]);
  const a = await client.post(`/api/projects/${id}/approve`, { tier: 'fast', operation: 'build' });
  await client.post(`/api/projects/${id}/build`,
    { tier: 'fast', turnstileToken: 't', approvalId: a.data.approvalId, specHash: a.data.specHash });
  const during = (await client.get(`/api/projects/${id}/thread`)).data;
  assert.ok(during.progress, 'progress present while building (reload-safe)');
  assert.equal(during.progress.kind, 'build');
  assert.ok(['queued', 'running'].includes(during.progress.status));
  assert.deepEqual(during.progress.events, [], 'Fast has no event source; none invented');
  assert.equal((await waitStatus(client, id, { timeoutMs: 15_000 })).data.status, 'done');
  const after = (await client.get(`/api/projects/${id}/thread`)).data;
  assert.equal(after.progress, null);
});

test('reply cost is explicit before sending, from code pricing, at every stage; settled cost on the entry', async () => {
  const { client, id } = await project();
  await client.put(`/api/projects/${id}/see`, { answers: ['Maya', 'birthday', 'a reveal'] });
  await advance(client, id, 'spec');
  await client.put(`/api/projects/${id}/spec`, { spec: SPEC });
  await advance(client, id, 'spend');
  let t = (await client.get(`/api/projects/${id}/thread`)).data;
  for (const [stage, call] of [['see', 'quest_coach'], ['spec', 'spec_turn'], ['spend', 'discuss'], ['build', 'discuss']]) {
    const rc = t.replyCosts[stage];
    assert.ok(rc, `${stage} carries a pre-send reply cost`);
    assert.equal(rc.call, call);
    assert.equal(rc.maxMicros, reserveMicros({ call, tier: 'fast', inputBytes: limitFor(call, 'fast').maxInputBytes }),
      `${stage} max is the one-try reserve cap from the price table`);
    assert.equal(rc.typicalMicros, expectedMicros({ call, tier: 'fast', inputBytes: rc.inputBytes }),
      `${stage} typical is expectedMicros at the grounded input size`);
    assert.ok(rc.typicalMicros > 0 && rc.typicalMicros < rc.maxMicros, `${stage} estimate is a real range`);
    assert.match(rc.basis, /your plan/);
  }
  assert.deepEqual(t.replyCosts.spend, t.replyCosts.build, 'Spend and Build discussion price the same');
  // Post-reply: the settled cost is on the discussion entry and inside the quoted range.
  s.setScript([]);
  await client.post(`/api/projects/${id}/thread/comment`, { message: 'Why would I pick Best?', stage: 'spend' });
  assert.equal((await waitStatus(client, id)).data.status, 'done');
  t = (await client.get(`/api/projects/${id}/thread`)).data;
  const reply = t.entries.find((e) => e.meta?.discussion);
  assert.ok(reply.costMicros > 0, 'settled cost on the reply entry');
  assert.ok(reply.costMicros <= t.replyCosts.spend.maxMicros, 'settled inside the pre-send maximum');
  assert.equal(t.budget.send.settledMicros, reply.costMicros, 'entry cost reconciles with the stage total');
  // Costs by stage means all four stages: Spend discussion is Spend's figure, not Build's,
  // and the split reconciles with the combined Send total it partitions.
  assert.equal(t.budget.spend.settledMicros, reply.costMicros, 'Spend discussion attributed to Spend');
  assert.equal(t.budget.build.settledMicros, 0, 'nothing built yet, so Build is zero');
  assert.equal(t.budget.spend.settledMicros + t.budget.build.settledMicros, t.budget.send.settledMicros,
    'spend + build = send');
  assert.equal(t.budget.spend.pendingMicros + t.budget.build.pendingMicros, t.budget.send.pendingMicros);
  const budget = (await client.get(`/api/projects/${id}/budget`)).data;
  assert.equal(budget.spend.settledMicros, t.budget.spend.settledMicros, '/budget carries the same split');
  // Export all carries the metrics too: budget.json with the split, thread.md with the reply cost.
  const md = String((await client.get(`/api/projects/${id}/export?format=md&include=imports`)).data);
  const replyDollars = reply.costMicros < 10_000
    ? (reply.costMicros / 1_000_000).toFixed(4) : (reply.costMicros / 1_000_000).toFixed(2);
  assert.ok(md.includes(`Reply cost: $${replyDollars}`), 'per-reply cost in the exported thread');
  assert.ok(md.includes('"spend"') && md.includes('"build"'), 'exported budget.json carries the stage split');
});
