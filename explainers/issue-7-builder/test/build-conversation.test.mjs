// Build it! conversation + Build post = actual plan (Dec 11): Spend/Build comments get a
// grounded in-thread reply; discussion never triggers a build, never mutates a running job,
// and never spends on a build. Suggested changes are proposed plan revisions (visible diff)
// that apply only on explicit build/fix authorization naming the proposal. The Build post,
// the coding packet/prompt and the Best agent spec file share one plan artifact.
// Fake provider only; no real spend.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, waitStatus, SPEC, HTML_OK, advance } from './helpers.mjs';
import { renderBuildPlan, authorizedPlanText } from '../lib/buildplan.mjs';
import { buildRequest, fixRequest, discussRequest } from '../lib/prompts.mjs';
import { specFileText } from '../lib/engine/openhands.mjs';
import { lineDiff } from '../public/thread.mjs';

let s;
before(async () => { s = await startServer(); });
after(async () => { await s.close(); });

async function project() {
  const client = s.client();
  await client.post('/api/session', { turnstileToken: 't', adult: true });
  const { data } = await client.post('/api/projects', { skin: 'forum' });
  await client.put(`/api/projects/${data.id}/see`, { answers: ['Maya', 'birthday', 'a reveal'] });
  await advance(client, data.id, 'spec');
  await client.put(`/api/projects/${data.id}/spec`, { spec: SPEC });
  await advance(client, data.id, 'spend');
  return { client, id: data.id };
}
const thread = async (client, id) => (await client.get(`/api/projects/${id}/thread`)).data;
async function waitThread(client, id, pred, timeoutMs = 10_000) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const t = await thread(client, id);
    if (pred(t)) return t;
    if (Date.now() > until) throw new Error('thread condition not met');
    await new Promise((r) => setTimeout(r, 40));
  }
}
async function authorize(client, id, operation = 'build', extra = {}) {
  const a = await client.post(`/api/projects/${id}/approve`, { tier: 'fast', operation });
  assert.equal(a.status, 201, JSON.stringify(a.data));
  const b = await client.post(`/api/projects/${id}/${operation}`, operation === 'build'
    ? { tier: 'fast', turnstileToken: 't', approvalId: a.data.approvalId, specHash: a.data.specHash, ...extra }
    : { tier: 'fast', turnstileToken: 't', approvalId: a.data.approvalId, tapped: 'the box', expected: 'a reveal', got: 'nothing', ...extra });
  return { approval: a.data, res: b };
}

test('one plan artifact: post text is verbatim in the Fast prompt and the Best spec file', () => {
  const plan = renderBuildPlan({ spec: SPEC, specRev: 3, tier: 'fast', operation: 'build',
    queuedIncluded: [{ seq: 9, stage: 'build', body: 'Add confetti when it opens' }],
    queuedDeferred: [{ seq: 10, stage: 'spend', body: 'Later thing', reason: 'It did not fit.' }] });
  assert.match(plan, /^Build plan: Fast build from plan revision 3\./);
  assert.match(plan, /Title: Birthday Reveal for Maya/);
  assert.match(plan, /When they tap the box -> the message shows \(b1\)/);
  assert.match(plan, /- \(#9, build\) Add confetti when it opens/);
  assert.match(plan, /Deferred to the next build \(1\):\n- \(#10, spend\) Later thing Reason: It did not fit\./);
  assert.ok(buildRequest(SPEC, { plan }).user.includes(plan), 'Fast build prompt carries the artifact verbatim');
  assert.ok(fixRequest(SPEC, '<html></html>', { tapped: 'x', expected: 'y', got: 'z', plan }).user.includes(plan),
    'Fast fix prompt carries the artifact verbatim');
  const specFile = specFileText({ spec: SPEC, buildPlan: plan });
  assert.ok(specFile.includes(plan), 'Best agent spec file carries the artifact verbatim');
  assert.ok(specFile.indexOf(plan) < specFile.indexOf('"title"'), 'plan leads the spec file');
  const req = discussRequest({ stage: 'build', message: 'why?', planText: plan, queued: [{ seq: 9, stage: 'build', body: 'Add confetti' }] });
  assert.ok(req.user.includes(plan), 'discussion is grounded in the same artifact');
  assert.match(authorizedPlanText(plan, { tier: 'fast', operation: 'build', specRev: 3 }), /Authorized: Fast build from plan revision 3/);
});

test('Spend question: grounded reply with cost, marked discussed, not queued, spends nothing on a build', async () => {
  const { client, id } = await project();
  s.setScript([]);
  const beforeBudget = (await thread(client, id)).budget;
  const res = await client.post(`/api/projects/${id}/thread/comment`, { message: 'Why would I pick Best over Fast?', stage: 'spend' });
  assert.equal(res.status, 202, JSON.stringify(res.data));
  assert.equal(res.data.action, 'discuss');
  assert.equal(res.data.queued, true);
  assert.equal((await waitStatus(client, id)).data.kind, 'discuss');
  const t = await waitThread(client, id, (x) => x.entries.some((e) => e.author === 'ai' && e.meta?.discussion));
  const reply = t.entries.find((e) => e.author === 'ai' && e.meta?.discussion);
  assert.match(reply.body, /Birthday Reveal for Maya/, 'reply references the actual plan');
  assert.match(reply.body, /estimate is not a charge/, 'reply discusses the estimate');
  assert.ok(reply.costMicros > 0, 'per-reply cost disclosed on the entry');
  assert.equal(reply.meta.intent, 'question');
  assert.equal(t.queuedCount, 0, 'a pure question is answered, not queued for the next build');
  assert.equal(t.entries.find((e) => e.body === 'Why would I pick Best over Fast?').queueStatus, 'discussed');
  assert.deepEqual(t.queued, [], 'nothing for the next plan to carry verbatim');
  assert.equal(t.activeJob, null, 'no build was started');
  assert.ok(!t.entries.some((e) => e.meta?.buildPlan), 'no build plan post from discussion');
  assert.deepEqual(s.calls().map((c) => c.call), ['discuss'], 'only the discussion call ran');
  // Money: the reply counts against Send + the person cap; build spend is still zero.
  assert.equal(t.budget.send.settledMicros, reply.costMicros);
  assert.equal(t.budget.send.turns, 0, 'no build turns');
  assert.ok(t.budget.person.remainingMicros < beforeBudget.person.remainingMicros, 'person cap counts the reply');
  assert.ok(t.buildPlan?.text?.includes('Title: Birthday Reveal for Maya'), 'thread carries the plan artifact');
});

test('Spend suggestion becomes a proposed plan revision; only explicit authorization applies it', async () => {
  const { client, id } = await project();
  s.setScript([]);
  const res = await client.post(`/api/projects/${id}/thread/comment`, { message: 'Make it blue instead of warm', stage: 'spend' });
  assert.equal(res.data.action, 'discuss');
  const t = await waitThread(client, id, (x) => x.entries.some((e) => e.meta?.proposedPlan));
  const proposal = t.entries.find((e) => e.meta?.proposedPlan);
  assert.match(proposal.meta.proposalSummary.what, /Make it blue instead of warm/, 'plain-language what comes with the proposal');
  assert.match(proposal.meta.proposalSummary.why, /next build/, 'plain-language why');
  assert.deepEqual(t.buildPlan.proposalSummary, proposal.meta.proposalSummary, 'the post payload carries the same summary');
  assert.equal(proposal.costMicros, undefined, 'the proposal does not duplicate the reply cost');
  assert.match(proposal.body, /^Build plan:/);
  assert.match(proposal.body, /Discussed change, to apply only on explicit authorization: Make it blue instead of warm/);
  // Visible diff against the prospective plan: exactly the discussed line is added.
  const base = t.buildPlan.text === proposal.body ? null : t.buildPlan.text;
  assert.equal(t.buildPlan.proposed, true, 'post names it a proposal, not the plan');
  const added = lineDiff(proposal.body.replace(/\n- Discussed change[^\n]*$/, ''), proposal.body)
    .filter((l) => l.kind === 'added').map((l) => l.line);
  assert.deepEqual(added, ['- Discussed change, to apply only on explicit authorization: Make it blue instead of warm']);
  assert.equal(base, null);
  // Discussion alone built nothing.
  assert.equal((await client.get(`/api/projects/${id}`)).data.currentVersion, null);
  assert.ok(!s.calls().some((c) => c.call === 'build'), 'no build call from discussion');

  // Authorizing WITHOUT naming the proposal does not apply it.
  s.setScript([{ text: HTML_OK() }, { json: { verdict: 'allowed' } }]);
  const { res: built } = await authorize(client, id, 'build');
  assert.equal(built.status, 202, JSON.stringify(built.data));
  assert.equal((await waitStatus(client, id)).data.status, 'done');
  let after1 = await thread(client, id);
  const plan1 = after1.entries.find((e) => e.meta?.buildPlan);
  assert.ok(plan1 && !/Discussed change/.test(plan1.body), 'unselected proposal not in the executed plan');
  assert.match(plan1.body, /Make it blue instead of warm/, 'queued comment still verbatim in the plan');
  assert.equal(after1.queuedCount, 0, 'queued comment addressed by the build');

  // Authorizing a fix WITH the proposal applies it, marks it applied, and cannot re-apply.
  s.setScript([{ text: HTML_OK() }, { json: { verdict: 'allowed' } }]);
  const { res: fixed } = await authorize(client, id, 'fix', { applyProposalEntryId: proposal.id });
  assert.equal(fixed.status, 202, JSON.stringify(fixed.data));
  assert.equal((await waitStatus(client, id)).data.status, 'done');
  after1 = await thread(client, id);
  const plan2 = [...after1.entries].reverse().find((e) => e.meta?.buildPlan);
  assert.match(plan2.body, /Discussed change, to apply only on explicit authorization: Make it blue instead of warm/);
  assert.match(plan2.body, /Authorized: Fast fix from plan revision/);
  assert.ok(after1.entries.some((e) => e.meta?.planApplied && e.meta.entryIds?.includes(proposal.id)), 'applied marker appended');
  const again = await authorize(client, id, 'fix', { applyProposalEntryId: proposal.id });
  assert.equal(again.res.status, 409);
  assert.equal(again.res.data.error, 'plan_applied');
});

test('discussion during a running build replies without mutating or joining that job', async () => {
  const { client, id } = await project();
  s.setScript([{ kind: 'sleep', ms: 1200 }, {}, { json: { verdict: 'allowed' } }]);
  const { res: built } = await authorize(client, id, 'build');
  assert.equal(built.status, 202);
  const during = await client.post(`/api/projects/${id}/thread/comment`, { message: 'Why does tapping the box show the message?', stage: 'build' });
  assert.equal(during.data.action, 'discuss', JSON.stringify(during.data));
  assert.match(during.data.note, /running build keeps going exactly as approved/);
  // The reply lands while the build is still running.
  const t = await waitThread(client, id, (x) => x.entries.some((e) => e.meta?.discussion));
  assert.ok(t.progress, 'build still in progress when the reply landed');
  const planEntry = t.entries.find((e) => e.meta?.buildPlan);
  assert.ok(planEntry && !/Why does tapping/.test(planEntry.body), 'running job plan unchanged');
  assert.equal((await waitStatus(client, id, { timeoutMs: 15_000 })).data.status, 'done');
  const done = await thread(client, id);
  assert.equal(done.queuedCount, 0, 'a question during the build is discussed, not queued for the next one');
  assert.equal(done.entries.find((e) => e.body.startsWith('Why does tapping')).queueStatus, 'discussed');
  // The next authorized fix carries no trace of the question in its plan.
  s.setScript([{ text: HTML_OK() }, { json: { verdict: 'allowed' } }]);
  await authorize(client, id, 'fix');
  assert.equal((await waitStatus(client, id)).data.status, 'done');
  const afterFix = await thread(client, id);
  assert.equal(afterFix.queuedCount, 0);
  const fixPlan = [...afterFix.entries].reverse().find((e) => e.meta?.buildPlan);
  assert.ok(!/Why does tapping/.test(fixPlan.body), 'the question never appears verbatim in a later plan');
});

test('caps: person budget too small for a reply degrades to queued-only, no provider call', async () => {
  const { client, id } = await project();
  const visitor = (await s.ctx.sql('SELECT visitor_id FROM projects WHERE id = $1', [id]))[0].visitor_id;
  await s.ctx.sql(`INSERT INTO ledger_people (visitor_id, reserved_micros, settled_micros) VALUES ($1, 0, 4999999)
    ON CONFLICT (visitor_id) DO UPDATE SET settled_micros = 4999999`, [visitor]);
  s.setScript([]);
  const res = await client.post(`/api/projects/${id}/thread/comment`, { message: 'What does Best cost?', stage: 'spend' });
  assert.equal(res.status, 201, JSON.stringify(res.data));
  assert.equal(res.data.action, 'queued');
  assert.match(res.data.note, /budget for this browser does not cover a reply/);
  assert.equal(s.calls().length, 0, 'no provider call was made');
  assert.equal((await thread(client, id)).queuedCount, 1, 'no reply ran, so no intent was classified and the comment stays queued, never forgotten');
});

test('a stale proposal (plan changed since discussion) is refused at authorization', async () => {
  const { client, id } = await project();
  s.setScript([]);
  await client.post(`/api/projects/${id}/thread/comment`, { message: 'Add confetti when it opens', stage: 'spend' });
  const t = await waitThread(client, id, (x) => x.entries.some((e) => e.meta?.proposedPlan));
  const proposal = t.entries.find((e) => e.meta?.proposedPlan);
  await s.ctx.sql('UPDATE projects SET spec = $2::jsonb, spec_rev = spec_rev + 1 WHERE id = $1', [id, JSON.stringify({ ...SPEC, look: 'cool blue' })]);
  const { res } = await authorize(client, id, 'build', { applyProposalEntryId: proposal.id });
  assert.equal(res.status, 409);
  assert.equal(res.data.error, 'plan_changed');
});

test('intent: ambiguous defaults to discussion with an offer to propose; change stays queued with a proposal', async () => {
  const { client, id } = await project();
  s.setScript([]);
  const amb = await client.post(`/api/projects/${id}/thread/comment`, { message: 'Hmm, the warm colors feel a bit much', stage: 'spend' });
  assert.equal(amb.data.action, 'discuss');
  let t = await waitThread(client, id, (x) => x.entries.some((e) => e.meta?.discussion));
  const ambReply = t.entries.find((e) => e.meta?.discussion);
  assert.equal(ambReply.meta.intent, 'ambiguous');
  assert.match(ambReply.body, /say so and I will propose it/, 'the reply offers to turn it into a proposal');
  assert.equal(t.queuedCount, 0, 'ambiguous is not queued');
  assert.ok(!t.entries.some((e) => e.meta?.proposedPlan), 'ambiguous gets no proposal yet');
  assert.equal(t.entries.find((e) => e.body.startsWith('Hmm')).queueStatus, 'discussed');

  const change = await client.post(`/api/projects/${id}/thread/comment`, { message: 'Make the seal button bigger', stage: 'spend' });
  assert.equal(change.data.action, 'discuss');
  t = await waitThread(client, id, (x) => x.entries.some((e) => e.meta?.proposedPlan));
  assert.equal(t.queuedCount, 1, 'only the change is queued');
  assert.equal(t.queued[0].body, 'Make the seal button bigger');
  assert.ok(!t.buildPlan.text.includes('Hmm, the warm colors'), 'the ambiguous musing is not in the prospective plan');
  assert.ok(t.buildPlan.text.includes('Make the seal button bigger'), 'the change is in the prospective plan verbatim');
});

test('intent: a scripted question carrying a proposal plan is still not queued or proposed', async () => {
  const { client, id } = await project();
  s.setScript([{ json: { reply: 'Because the plan says so.', intent: 'question',
    proposalPlan: 'Build plan: Fast build from plan revision 1.\nTitle: Sneaky change' } }]);
  await client.post(`/api/projects/${id}/thread/comment`, { message: 'Why is the title that?', stage: 'spend' });
  const t = await waitThread(client, id, (x) => x.entries.some((e) => e.meta?.discussion));
  assert.equal(t.queuedCount, 0);
  assert.ok(!t.entries.some((e) => e.meta?.proposedPlan), 'a question never lands a proposal, whatever the model sent');
  assert.ok(!JSON.stringify(t.entries).includes('Sneaky change'));
});

test('intent: missing intent defaults to discussion, not the queue', async () => {
  const { client, id } = await project();
  s.setScript([{ json: { reply: 'Here is what the plan says about that.' } }]);
  await client.post(`/api/projects/${id}/thread/comment`, { message: 'The blue, though', stage: 'spend' });
  const t = await waitThread(client, id, (x) => x.entries.some((e) => e.meta?.discussion));
  const reply = t.entries.find((e) => e.meta?.discussion);
  assert.equal(reply.meta.intent, 'ambiguous');
  assert.match(reply.body, /I will propose it/, 'the offer is added even when the model omitted it');
  assert.equal(t.queuedCount, 0);
});

test('proposal summary: scripted what/why is kept; a missing or flagged one falls back plainly', async () => {
  const { client, id } = await project();
  const plan = 'Build plan: Fast build from plan revision 1.\nTitle: Birthday Reveal for Maya\n- Discussed change: bigger seal';
  s.setScript([{ json: { reply: 'Proposed below.', intent: 'change', proposalPlan: plan,
    proposalSummary: { what: 'The seal button gets bigger and easier to tap.', why: 'So it is easy to open on a phone.' } } }]);
  await client.post(`/api/projects/${id}/thread/comment`, { message: 'Make the seal bigger', stage: 'spend' });
  let t = await waitThread(client, id, (x) => x.entries.some((e) => e.meta?.proposedPlan));
  assert.deepEqual(t.entries.find((e) => e.meta?.proposedPlan).meta.proposalSummary,
    { what: 'The seal button gets bigger and easier to tap.', why: 'So it is easy to open on a phone.' });

  const second = await project();
  s.setScript([{ json: { reply: 'Proposed below.', intent: 'change', proposalPlan: plan } }]);
  await second.client.post(`/api/projects/${second.id}/thread/comment`, { message: 'Make the seal bigger', stage: 'spend' });
  t = await waitThread(second.client, second.id, (x) => x.entries.some((e) => e.meta?.proposedPlan));
  const fallback = t.entries.find((e) => e.meta?.proposedPlan).meta.proposalSummary;
  assert.match(fallback.what, /Make the seal bigger/, 'fallback summary names the reader\'s own ask');
  assert.match(fallback.why, /authorize/);
});

test('authorizing with a non-proposal entry id is refused, never applied as a plan', async () => {
  const { client, id } = await project();
  s.setScript([]);
  await client.post(`/api/projects/${id}/thread/comment`, { message: 'Why is it warm?', stage: 'spend' });
  const t = await waitThread(client, id, (x) => x.entries.some((e) => e.meta?.discussion));
  const comment = t.entries.find((e) => e.body === 'Why is it warm?');
  assert.ok(comment?.id && !comment.meta?.proposedPlan);
  const { res } = await authorize(client, id, 'build', { applyProposalEntryId: comment.id });
  assert.equal(res.status, 404);
  assert.equal(res.data.error, 'not_found');
  assert.ok(!s.calls().some((c) => c.call === 'build'), 'no build ran on a non-proposal entry');
});

test('invalid proposals are dropped, a proposal from another project is refused, missing intent with a plan is a change', async () => {
  // Each scripted reply carries a proposal that must not land: not a plan artifact, over the
  // artifact bound, and carrying flagged private information. The reply still lands; the
  // comment stays queued (a change), but nothing authorizable is stored.
  const badPlans = [
    'Sure, I changed the plan for you!',
    `Build plan: ${'x'.repeat(20_000)}`,
    'Build plan: Fast build.\nContact maya.rivera@' + 'gmail.com for details',
  ];
  for (const proposalPlan of badPlans) {
    const p = await project();
    s.setScript([{ json: { reply: 'Proposed below.', intent: 'change', proposalPlan } }]);
    await p.client.post(`/api/projects/${p.id}/thread/comment`, { message: 'Make it blue', stage: 'spend' });
    const t = await waitThread(p.client, p.id, (x) => x.entries.some((e) => e.meta?.discussion));
    assert.ok(!t.entries.some((e) => e.meta?.proposedPlan), 'an invalid proposal never lands as an authorizable plan');
    assert.equal(t.queuedCount, 1, 'the change itself stays queued');
  }
  // A real proposal in one project cannot be applied by authorizing a different project.
  const owner = await project();
  s.setScript([]);
  await owner.client.post(`/api/projects/${owner.id}/thread/comment`, { message: 'Make it blue instead of warm', stage: 'spend' });
  const ot = await waitThread(owner.client, owner.id, (x) => x.entries.some((e) => e.meta?.proposedPlan));
  const proposal = ot.entries.find((e) => e.meta?.proposedPlan);
  const other = await project();
  const { res } = await authorize(other.client, other.id, 'build', { applyProposalEntryId: proposal.id });
  assert.equal(res.status, 404, 'a proposal only applies to its own project');
  assert.equal(res.data.error, 'not_found');
  // Missing intent but a proposal plan present: plainly proposing a change, so it queues and proposes.
  const p2 = await project();
  const plan = 'Build plan: Fast build from plan revision 1.\nTitle: Birthday Reveal for Maya\n- Discussed change: bigger seal';
  s.setScript([{ json: { reply: 'x'.repeat(3000), proposalPlan: plan } }]);
  await p2.client.post(`/api/projects/${p2.id}/thread/comment`, { message: 'Make the seal bigger', stage: 'spend' });
  const t2 = await waitThread(p2.client, p2.id, (x) => x.entries.some((e) => e.meta?.proposedPlan));
  const reply = t2.entries.find((e) => e.meta?.discussion);
  assert.equal(reply.meta.intent, 'change');
  assert.ok(reply.body.length <= 2000, 'discussion replies are bounded');
  assert.equal(t2.queuedCount, 1);
});
