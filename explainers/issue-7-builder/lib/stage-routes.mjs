// The See and Spec stage routes and the Send page's data (CONTRACT v4 sections 3 to 7). Registered by createBuilderApp
// with its own helpers, so every route has the v2 rules: someone else's project is 404, no session or under 18 is
// refused, and every answer is Cache-Control: private, no-store. Every model or search call here is a job that goes
// through callOnce, so it reserves, starts, settles or releases through the ledger. Nothing else spends.
import { emptyQuest, validateQuest, answerQuest, safetyStop, nextQuestion, playback, deriveQuest, STEPS } from './quest.mjs';
import { specComplete, specProblems, specHash } from './spec.mjs';
import { reserveMicros, limitFor, stageCap, SEARCH_MICROS, STAGE_LIMITS, TURN_BUDGET, AGENT, CAPS, expectedMicros } from './caps.mjs';
import { stageUsed, jobsUsed, seeMarkdown, specMarkdown, specExport, readFeedback, dollars, dollarsUp, dollarsDown, DRAFT_LABEL, FEEDBACK_LABEL, mdReader } from './stages.mjs';
import { searchRecord, SEARCH_LABEL } from './search.mjs';
import { MESSAGES } from './messages.mjs';
import { adaptiveItems, checkAdaptiveAnswer, autofillQuest, seeAdaptiveSections, importView, prefillMap, projectedQuest, entDeep, mdDataReader } from './imports.mjs';
import { coachState, parseCoachMessage, applyCorrection, sidebarView, readerTurns, OPENER } from './coach.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NO_STORE = { 'cache-control': 'private, no-store', 'x-robots-tag': 'noindex' };
const SEND_KINDS = "('build', 'fix', 'agent_build')";
const ASSIST_MAX = () => reserveMicros({ call: 'see_assist', tier: 'fast', inputBytes: limitFor('see_assist', 'fast').maxInputBytes });
const REVISE_MAX = () => reserveMicros({ call: 'spec_revise', tier: 'fast', inputBytes: limitFor('spec_revise', 'fast').maxInputBytes });
export const SPEC_TURN_MAX = () => reserveMicros({ call: 'spec_turn', tier: 'fast', inputBytes: limitFor('spec_turn', 'fast').maxInputBytes });
const QUEST_COACH_MAX = () => reserveMicros({ call: 'quest_coach', tier: 'fast', inputBytes: limitFor('quest_coach', 'fast').maxInputBytes });
const QUEST_EXTRACT_MAX = () => reserveMicros({ call: 'quest_extract', tier: 'fast', inputBytes: limitFor('quest_extract', 'fast').maxInputBytes });

const markdown = (body, filename) => new Response(body, { status: 200, headers: {
  'content-type': 'text/markdown; charset=utf-8', 'content-disposition': `attachment; filename="${filename}"`, 'x-content-type-options': 'nosniff', ...NO_STORE } });

export function registerStageRoutes(d) {
  const { on, json, fail, adult, ownProject, readJson, privacyCheck, activeJob, createJob, refuseIfResting, rate, ctx } = d;
  const { sql } = ctx;
  const nowIso = () => ctx.clock.now().toISOString();

  // ------------------------------------------------------------------ shared pieces

  async function stageBlock(projectId, stage) {
    const capMicros = stageCap(stage, ctx.env);
    const usedMicros = await stageUsed(sql, projectId, stage);
    return { capMicros, usedMicros, remainingMicros: Math.max(0, capMicros - usedMicros) };
  }
  // The route's stage check, before any job exists: the stage cap first (the ledger's caps decide later, in reserve).
  async function refuseOverStage(projectId, stage, micros) {
    const block = await stageBlock(projectId, stage);
    if (block.usedMicros + micros > block.capMicros) fail(402, 'stage_cap', stage === 'see' ? MESSAGES.stageCapSee : MESSAGES.stageCapSpec, { stage, ...block });
  }
  async function refuseBusy(projectId, kind) {
    const active = await activeJob(projectId);
    if (!active) return null;
    if (active.kind === kind) return active;
    fail(409, 'busy_project', 'Something is already running. Wait for it to finish.', { jobId: active.id });
  }
  const countJobs = async (projectId, where, params = []) => Number((await sql(`SELECT COUNT(*)::int AS n FROM jobs WHERE project_id = $1 AND ${where}`, [projectId, ...params]))[0].n);
  async function searches(projectId, stage) {
    return (await sql('SELECT n, query, results, created_at FROM search_results WHERE project_id = $1 AND stage = $2 ORDER BY n', [projectId, stage]))
      .map((r) => ({ n: r.n, query: r.query, results: r.results || [], at: new Date(r.created_at).toISOString() }));
  }

  // ------------------------------------------------------------------ See: the Vision Quest (section 3)

  async function questView(project) {
    const quest = project.quest || emptyQuest('reader');
    const { answers, confirmed } = validateQuest(quest);
    const stopped = safetyStop(quest);
    const step = nextQuestion(quest);
    // CONTRACT v5: with an assessment, the reader is asked only what it left open: its conflicts and assumptions
    // first, then open questions outside the guide, then whatever guide steps it didn't settle (settled ones are
    // already filled in, and the reader can change them).
    const assessment = project.assessment || null;
    const adaptiveAnswers = project.adaptive?.answers || {};
    const items = adaptiveItems(assessment);
    const pending = stopped ? null : items.find((item) => !adaptiveAnswers[item.key]) || null;
    const done = step === null && confirmed && !pending;
    let draft = null;
    if (stopped || (step === null && confirmed)) { try { draft = deriveQuest(quest); } catch { draft = null; } }
    const open = assessment?.open?.find((o) => o.key === step?.key);
    const next = pending ? { key: pending.key, question: pending.question, ...(pending.options ? { options: pending.options } : {}), ...(pending.why ? { why: pending.why } : {}), from: 'assessment' }
      : step ? { key: step.key, question: step.question, ...(step.options ? { options: step.options } : {}), ...(open?.why ? { why: open.why } : {}) } : null;
    // Every step with a ready answer from what the reader brought is shown filled in and can be changed, even the ones
    // the guide hasn't reached yet (those fill in for real when the reader gets there).
    const ready = assessment ? prefillMap(assessment, project.adaptive) : new Map();
    const shown = assessment ? projectedQuest(quest, assessment, project.adaptive) : quest;
    const shownAnswers = {};
    for (const t of shown.turns) shownAnswers[t.step] = t.value;
    const prefilled = STEPS.map((s) => s.key).filter((k) => ready.has(k));
    return {
      quest: shown, next,
      playback: !stopped && answers.setting ? playback(quest) : null,
      done, stopped, draft,
      budget: await stageBlock(project.id, 'see'),
      assessment, adaptive: {
        items: items.map((item) => ({ ...item, answer: adaptiveAnswers[item.key] || null })), prefilled,
        // What the screen shows so the reader can change a prefilled answer: the guide's question and the answer now.
        prefilledAnswers: prefilled.map((key) => {
          const st = STEPS.find((x) => x.key === key);
          return { key, question: st.question, value: shownAnswers[key] ?? '', ...(st.options ? { options: st.options } : {}) };
        }),
      },
    };
  }

  on('GET', /^\/api\/projects\/([^/]+)\/quest$/, async (request, [id]) => {
    const project = await ownProject(await adult(request), id);
    return json(200, await questView(project));
  });

  // ------------------------------------------------------------------ See: the Vision Quest coach

  // The coach's whole view in one read: the conversation, and the sidebar (confirmed context, assumptions,
  // what's still open, what the reader brought) assembled from the project's own records, plus the budget
  // block from the same ledger sums the budget page uses. Reading it spends nothing and calls nothing.
  async function coachView(project, visitor) {
    const state = coachState(project);
    const imports = await importsOf(project.id);
    return {
      opener: OPENER,
      messages: state.messages,
      ready: state.ready, done: state.done, answers: state.answers,
      turns: { used: readerTurns(state), max: STAGE_LIMITS.questCoachTurns },
      canFinish: !state.done && readerTurns(state) >= 1,
      sidebar: sidebarView({ state, assessment: project.assessment || null, imports, see: project.see || null }),
      assessment: project.assessment || null,
      budget: await stageBlock(project.id, 'see'),
      person: { capMicros: ctx.ledger.caps.person ?? CAPS.person, remainingMicros: visitor ? await ctx.ledger.personRemaining(visitor.id) : null },
    };
  }

  on('GET', /^\/api\/projects\/([^/]+)\/quest-coach$/, async (request, [id]) => {
    const visitor = await adult(request);
    const project = await ownProject(visitor, id);
    return json(200, await coachView(project, visitor));
  });

  on('POST', /^\/api\/projects\/([^/]+)\/quest-coach$/, async (request, [id]) => {
    const visitor = await adult(request);
    const project = await ownProject(visitor, id);
    rate(request, 'quest-coach', 12);
    const body = await readJson(request, 8 * 1024);
    const state = coachState(project);
    if (state.done) fail(409, 'coach_done', 'The coach already handed this over to the plan step.');
    const parsed = parseCoachMessage(body, state);
    if (parsed.error) fail(400, 'bad_request', parsed.error);
    privacyCheck(parsed.message);
    if (readerTurns(state) >= STAGE_LIMITS.questCoachTurns) fail(409, 'coach_cap', "That's a long conversation. Turn it into your plan, or start a new gift.");
    const running = await refuseBusy(project.id, 'quest_coach');
    if (running) return json(202, { jobId: running.id, existing: true });
    await refuseOverStage(project.id, 'see', QUEST_COACH_MAX());
    await refuseIfResting();
    const used = await countJobs(project.id, "kind = 'quest_coach'");
    const job = await createJob(project, visitor, request, { kind: 'quest_coach', key: `${project.id}:quest-coach:${used + 1}`, stage: 'see', input: { message: parsed.message } });
    if (!job.existing) ctx.enqueue(job.id);
    return json(202, { jobId: job.id });
  });

  on('POST', /^\/api\/projects\/([^/]+)\/quest-coach\/finish$/, async (request, [id]) => {
    const visitor = await adult(request);
    const project = await ownProject(visitor, id);
    rate(request, 'quest-coach-finish', 6);
    await readJson(request, 1024);
    const state = coachState(project);
    if (state.done) fail(409, 'coach_done', 'The coach already handed this over to the plan step.');
    if (readerTurns(state) < 1) fail(409, 'coach_empty', 'Answer at least one question first, then turn it into your plan.');
    const running = await refuseBusy(project.id, 'quest_extract');
    if (running) return json(202, { jobId: running.id, existing: true });
    await refuseOverStage(project.id, 'see', QUEST_EXTRACT_MAX());
    await refuseIfResting();
    const used = await countJobs(project.id, "kind = 'quest_extract'");
    const job = await createJob(project, visitor, request, { kind: 'quest_extract', key: `${project.id}:quest-extract:${used + 1}`, stage: 'see', input: {} });
    if (!job.existing) ctx.enqueue(job.id);
    return json(202, { jobId: job.id });
  });

  // Correcting an assumption in the sidebar. Free: no job, no provider call, no ledger row. It writes the same
  // quest_coach state the interview reads, with the same optimistic guard the quest answers use.
  on('POST', /^\/api\/projects\/([^/]+)\/quest-coach\/correct$/, async (request, [id]) => {
    const visitor = await adult(request);
    const project = await ownProject(visitor, id);
    const body = await readJson(request, 8 * 1024);
    const bad = () => fail(400, 'bad_request', "That correction doesn't fit.");
    if (typeof body.id !== 'string' || !/^(c|i|k)\d+$/.test(body.id)) bad();
    if (!['confirm', 'reject'].includes(body.action)) bad();
    if (body.text !== undefined && (typeof body.text !== 'string' || body.text.length > 1000)) bad();
    if (body.text) privacyCheck(body.text);
    let importText = null;
    if (body.id.startsWith('i') || body.id.startsWith('k')) {
      const at = Number(body.id.slice(1));
      importText = body.id.startsWith('i') ? project.assessment?.assumptions?.[at]?.text
        : (project.assessment?.conflicts?.[at] ? `Two things you brought disagree about ${project.assessment.conflicts[at].topic}. Which is right?` : null);
      if (!importText) fail(404, 'not_found', "That assumption isn't there anymore.");
    }
    const next = applyCorrection(coachState(project), { id: body.id, action: body.action, text: body.text, importText });
    if (!next) fail(404, 'not_found', "That assumption isn't there anymore.");
    const updated = await sql(`UPDATE projects SET quest_coach = $2::jsonb, updated_at = $3::timestamptz
      WHERE id = $1 AND quest_coach IS NOT DISTINCT FROM $4::jsonb RETURNING *`,
    [project.id, JSON.stringify(next), nowIso(), project.quest_coach ? JSON.stringify(project.quest_coach) : null]);
    if (!updated.length) fail(409, 'busy_project', 'Try that again.');
    return json(200, await coachView(updated[0], visitor));
  });

  // Answering is free: no job, no provider call, no ledger row.
  on('PUT', /^\/api\/projects\/([^/]+)\/quest$/, async (request, [id]) => {
    const project = await ownProject(await adult(request), id);
    const body = await readJson(request, 8 * 1024);
    const note = body.note === undefined ? '' : body.note;
    const bad = () => fail(400, 'bad_request', "That answer doesn't fit this question.");
    if (typeof body.key !== 'string' || typeof body.value !== 'string' || typeof note !== 'string' || body.value.length > 2000 || note.length > 2000) bad();
    privacyCheck({ value: body.value, note });
    // An answer to one of the assessment's own questions (conflict, assumption, or an open question outside the guide).
    if (/^(conflict|assumption|open):/.test(body.key)) {
      const item = adaptiveItems(project.assessment).find((i) => i.key === body.key);
      if (!checkAdaptiveAnswer(item, body.value, note)) bad();
      const adaptive = { ...(project.adaptive || {}), answers: { ...(project.adaptive?.answers || {}), [body.key]: { value: body.value, note } } };
      // A settled conflict about a guide step answers that step, and the steps after it that were settled fill in.
      const quest = autofillQuest(project.quest, project.assessment, adaptive);
      const updated = await sql(`UPDATE projects SET adaptive = $2::jsonb, quest = $5::jsonb, see = $6::jsonb, updated_at = $3::timestamptz
        WHERE id = $1 AND adaptive IS NOT DISTINCT FROM $4::jsonb RETURNING *`,
      [project.id, JSON.stringify(adaptive), nowIso(), project.adaptive ? JSON.stringify(project.adaptive) : null, JSON.stringify(quest), (() => { const see = seeFromQuest(quest, project.see); return see ? JSON.stringify(see) : null; })()]);
      if (!updated.length) fail(409, 'busy_project', 'Try that again.');
      return json(200, await questView(updated[0]));
    }
    const before = project.quest || emptyQuest('reader');
    let quest;
    try { quest = answerQuest(before, body.key, body.value, note); } catch {
      // A change to a prefilled step the guide hasn't reached yet is kept with the other ready answers and fills in
      // when the reader gets there. Anything else out of order is still refused.
      if (!project.assessment || !prefillMap(project.assessment, project.adaptive).has(body.key)) bad();
      const step = STEPS.find((x) => x.key === body.key);
      if (!body.value.trim() || (step.options && !step.options.some(([v]) => v === body.value))) bad();
      const adaptive = { ...(project.adaptive || {}), overrides: { ...(project.adaptive?.overrides || {}), [body.key]: { value: body.value, note: note || 'You changed this.' } } };
      const updated = await sql(`UPDATE projects SET adaptive = $2::jsonb, updated_at = $3::timestamptz WHERE id = $1 AND adaptive IS NOT DISTINCT FROM $4::jsonb RETURNING *`,
        [project.id, JSON.stringify(adaptive), nowIso(), project.adaptive ? JSON.stringify(project.adaptive) : null]);
      if (!updated.length) fail(409, 'busy_project', 'Try that again.');
      return json(200, await questView(updated[0]));
    }
    // Then every next step the assessment settled fills in again, up to the next genuinely open one.
    if (project.assessment) quest = autofillQuest(quest, project.assessment, project.adaptive);
    const see = seeFromQuest(quest, project.see);
    const updated = await sql(`UPDATE projects SET quest = $2::jsonb, see = $3::jsonb, updated_at = $4::timestamptz
      WHERE id = $1 AND quest IS NOT DISTINCT FROM $5::jsonb RETURNING *`,
    [project.id, JSON.stringify(quest), see ? JSON.stringify(see) : null, nowIso(), project.quest ? JSON.stringify(project.quest) : null]);
    if (!updated.length) fail(409, 'busy_project', 'Try that again.');
    return json(200, await questView(updated[0]));
  });

  on('POST', /^\/api\/projects\/([^/]+)\/quest\/assist$/, async (request, [id]) => {
    const visitor = await adult(request);
    const project = await ownProject(visitor, id);
    rate(request, 'assist', 6);
    await readJson(request, 1024);
    const view = await questView(project);
    if (view.stopped) fail(409, 'quest_stopped', MESSAGES.questStopped);
    if (!view.done) fail(409, 'see_incomplete', MESSAGES.seeIncomplete);
    const used = await countJobs(project.id, "kind = 'see_assist'");
    if (used >= STAGE_LIMITS.seeAssists) fail(409, 'assist_cap', "That's three AI passes on this idea. Download your See file and keep going.");
    const running = await refuseBusy(project.id, 'see_assist');
    if (running) return json(202, { jobId: running.id, existing: true });
    await refuseOverStage(project.id, 'see', ASSIST_MAX());
    await refuseIfResting();
    const job = await createJob(project, visitor, request, { kind: 'see_assist', key: `${project.id}:assist:${used + 1}`, stage: 'see', input: {} });
    if (!job.existing) ctx.enqueue(job.id);
    return json(202, { jobId: job.id });
  });

  on('GET', /^\/api\/projects\/([^/]+)\/see\.md$/, async (request, [id]) => {
    const project = await ownProject(await adult(request), id);
    const view = await questView(project);
    if (!view.done && !view.stopped && !coachState(project).done) fail(409, 'see_incomplete', MESSAGES.seeIncomplete);
    return markdown(await seeFile(project, view), `see-${project.id}.md`);
  });

  // A finished, unstopped quest also fills v2's three See answers, so the step logic moves on to spec.
  function seeFromQuest(quest, see) {
    if (!safetyStop(quest) && nextQuestion(quest) === null && validateQuest(quest).confirmed) {
      const a = validateQuest(quest).answers;
      return { ...(see || {}), answers: ['occurrence', 'problem', 'better'].map((k) => String(a[k].value).slice(0, 1000)) };
    }
    return see;
  }

  async function importsOf(projectId) {
    return (await sql('SELECT id, n, source, kind, bytes, kept_bytes, trimmed, file_name, privacy, confirmed, created_at FROM imports WHERE project_id = $1 ORDER BY n', [projectId])).map(importView);
  }
  // see.md as of right now. A finished (or stopped) quest gets the v4 file; a quest in progress gets what's answered so
  // far, with everything unanswered under "Still open" (CONTRACT v5 section 3b). v5's sections come last, never with
  // the raw imported text.
  async function seeFile(project, view = null) {
    view = view || await questView(project);
    // The file is built from the stored quest; ready answers the guide hasn't reached yet are listed by stillOpen's caller.
    view = { ...view, quest: project.quest || emptyQuest('reader') };
    const imports = await importsOf(project.id);
    // With imports, answers may hold imported words: every string is entity-escaped before v4's renderer sees it.
    if (imports.length || project.assessment) view.quest = entDeep(view.quest);
    const extra = seeAdaptiveSections({ imports, assessment: project.assessment, adaptive: project.adaptive, quest: view.quest }).join('\n');
    const found = view.stopped ? [] : await searches(project.id, 'see');
    // A project the coach finished has no completed quest to render: its See file is the three answers the
    // coach handed over, the assumptions it named, and the same v5 sections and spend line as any See file.
    const cState = coachState(project);
    if (cState.done && !view.done && !view.stopped) {
      const lines = [`# See: ${mdDataReader(String(cState.answers[1] || 'your idea').slice(0, 80))}`, '', '## In your words', ''];
      for (const [key, i] of [['occurrence', 0], ['problem', 1], ['better', 2]]) {
        lines.push(`- ${STEPS.find((s) => s.key === key).question}`, `  ${mdDataReader(cState.answers[i])}`);
      }
      const open = cState.assumptions.filter((a) => a.status === 'open');
      lines.push('', '## Assumptions the coach named', '');
      if (open.length) for (const a of open) lines.push(`- ${mdDataReader(a.text)}`);
      else lines.push('None.');
      lines.push('', '## Spend', '', `AI help used: ${dollars(view.budget.usedMicros)} of ${dollars(view.budget.capMicros)}.`, '');
      const extra = imports.length || project.assessment ? seeAdaptiveSections({ imports, assessment: project.assessment, adaptive: project.adaptive, quest: null }).join('\n') : '';
      return extra ? `${lines.join('\n')}\n${extra}` : lines.join('\n');
    }
    if (view.stopped) return seeMarkdown({ quest: view.quest, searches: [], used: view.budget.usedMicros, cap: view.budget.capMicros });
    if (view.done) {
      const assist = (await sql(`SELECT result_json FROM jobs WHERE project_id = $1 AND kind = 'see_assist' AND status = 'done'
        ORDER BY seq DESC LIMIT 1`, [project.id]))[0]?.result_json || null;
      const v4 = seeMarkdown({ quest: view.quest, searches: found, used: view.budget.usedMicros, cap: view.budget.capMicros, assist });
      // With nothing brought in, a finished see.md is exactly the v4 file.
      return imports.length || project.assessment ? `${v4}\n${extra}` : v4;
    }
    // Mid-quest, "In your words" also lists the ready answers from what the reader brought that the guide hasn't reached.
    const answers = {};
    for (const t of projectedQuest(project.quest || emptyQuest('reader'), project.assessment, project.adaptive).turns) answers[t.step] = t;
    const lines = [`# See: ${mdDataReader(String(answers.problem?.value || 'your idea').slice(0, 80))}`, '', 'Not finished yet. What you have answered so far is below; the rest is under Still open.', '', '## In your words', ''];
    let any = false;
    for (const step of STEPS) {
      const a = answers[step.key];
      if (!a) continue;
      any = true;
      lines.push(`- ${step.question}`, `  ${mdDataReader(a.value)}${a.note ? ` (note: ${mdDataReader(a.note)})` : ''}`);
    }
    if (!any) lines.push('Nothing answered yet.');
    lines.push('', extra, '## Spend', '', `AI help used: ${dollars(view.budget.usedMicros)} of ${dollars(view.budget.capMicros)}.`, '');
    return lines.join('\n');
  }

  // ------------------------------------------------------------------ bounded search (section 4)

  on('POST', /^\/api\/projects\/([^/]+)\/search$/, async (request, [id]) => {
    const visitor = await adult(request);
    const project = await ownProject(visitor, id);
    rate(request, 'search', 10);
    const body = await readJson(request, 4096);
    if (body.stage !== 'see' && body.stage !== 'spec') fail(400, 'bad_request', 'Search from the See step or the Spec step.');
    const query = typeof body.query === 'string' ? body.query.trim() : '';
    if (query.length < 3 || query.length > 200) fail(400, 'bad_request', 'Search for 3 to 200 characters.');
    privacyCheck(query);
    const stage = body.stage;
    const running = await refuseBusy(project.id, 'search');
    if (running) fail(409, 'busy_project', 'A search is already running. Wait for it to finish.', { jobId: running.id });
    // No provider: the record says "not connected", and nothing is reserved, sent or counted.
    if (!ctx.search) {
      const job = await createJob(project, visitor, request, { kind: 'search', key: `${project.id}:search:${stage}:none:${ctx.uuid()}`, stage, input: { query, provider: 'none', n: null } });
      ctx.enqueue(job.id);
      return json(202, { jobId: job.id, record: searchRecord({ status: 'not connected' }) });
    }
    const used = await countJobs(project.id, "kind = 'search' AND stage = $2 AND COALESCE(input_json->>'provider', '') <> 'none'", [stage]);
    if (used >= STAGE_LIMITS.searchesPerStage) fail(409, 'search_cap', "That's three searches here. Use what you found, or skip ahead.");
    await refuseOverStage(project.id, stage, SEARCH_MICROS);
    await refuseIfResting();
    const n = used + 1;
    const job = await createJob(project, visitor, request, { kind: 'search', key: `${project.id}:search:${stage}:${n}`, stage, input: { query, n, provider: ctx.search.name } });
    if (!job.existing) ctx.enqueue(job.id);
    return json(202, { jobId: job.id });
  });

  on('GET', /^\/api\/projects\/([^/]+)\/search$/, async (request, [id], url) => {
    const project = await ownProject(await adult(request), id);
    const stage = url.searchParams.get('stage');
    if (stage !== 'see' && stage !== 'spec') fail(400, 'bad_request', 'Ask for stage=see or stage=spec.');
    const used = await countJobs(project.id, "kind = 'search' AND stage = $2 AND COALESCE(input_json->>'provider', '') <> 'none'", [stage]);
    return json(200, { stage, used, max: STAGE_LIMITS.searchesPerStage, label: SEARCH_LABEL, connected: Boolean(ctx.search), results: await searches(project.id, stage) });
  });

  // ------------------------------------------------------------------ Spec: files, outside feedback, revise (section 5)

  on('GET', /^\/api\/projects\/([^/]+)\/spec\.json$/, async (request, [id]) => {
    const project = await ownProject(await adult(request), id);
    const spec = project.spec || {};
    return json(200, { version: 'spec/1', spec, specHash: specHash(spec), complete: specComplete(spec), problems: specProblems(spec) });
  });

  on('GET', /^\/api\/projects\/([^/]+)\/spec\.md$/, async (request, [id]) => {
    const project = await ownProject(await adult(request), id);
    const hasImports = (await sql('SELECT 1 FROM imports WHERE project_id = $1 LIMIT 1', [project.id])).length > 0;
    return markdown(specMarkdown({ spec: hasImports ? entDeep(project.spec || {}) : (project.spec || {}), searches: await searches(project.id, 'spec') }), `spec-${project.id}.md`);
  });

  // Free: no job, no provider call.
  on('GET', /^\/api\/projects\/([^/]+)\/spec\/export$/, async (request, [id]) => {
    const project = await ownProject(await adult(request), id);
    return json(200, specExport({ spec: project.spec || {}, searches: await searches(project.id, 'spec') }));
  });

  on('POST', /^\/api\/projects\/([^/]+)\/spec\/feedback$/, async (request, [id]) => {
    const project = await ownProject(await adult(request), id);
    rate(request, 'feedback', 10);
    const body = await readJson(request, 40 * 1024);
    const read = readFeedback(body);
    if (!read.ok) fail(400, 'bad_request', read.field === 'source' ? 'Say where it came from, in 40 characters or fewer.' : 'Paste between 1 and 8000 characters.');
    privacyCheck({ source: read.source, text: read.text });
    const rounds = Number((await sql('SELECT COUNT(*)::int AS n FROM spec_feedback WHERE project_id = $1', [project.id]))[0].n);
    if (rounds >= STAGE_LIMITS.feedbackRounds) fail(409, 'feedback_cap', "That's three rounds of outside feedback. Revise with what you have, or approve the plan.");
    const feedbackId = ctx.uuid();
    try {
      await sql('INSERT INTO spec_feedback (id, project_id, round, source, text, created_at) VALUES ($1, $2, $3, $4, $5, $6::timestamptz)',
        [feedbackId, project.id, rounds + 1, read.source, read.text, nowIso()]);
    } catch (error) {
      if (error?.code === '23505') fail(409, 'busy_project', 'Try that again.');
      throw error;
    }
    return json(201, { feedbackId, round: rounds + 1 });
  });

  on('GET', /^\/api\/projects\/([^/]+)\/spec\/feedback$/, async (request, [id]) => {
    const project = await ownProject(await adult(request), id);
    const rows = await sql('SELECT id, round, source, text, created_at FROM spec_feedback WHERE project_id = $1 ORDER BY round', [project.id]);
    const revises = await countJobs(project.id, "kind = 'spec_revise'");
    return json(200, { label: FEEDBACK_LABEL, max: STAGE_LIMITS.feedbackRounds, revisesUsed: revises, revisesMax: STAGE_LIMITS.revises,
      rounds: rows.map((r) => ({ feedbackId: r.id, round: r.round, source: r.source, text: r.text, at: new Date(r.created_at).toISOString() })) });
  });

  on('POST', /^\/api\/projects\/([^/]+)\/spec\/revise$/, async (request, [id]) => {
    const visitor = await adult(request);
    const project = await ownProject(visitor, id);
    rate(request, 'revise', 6);
    const body = await readJson(request, 4096);
    const ids = body.feedbackIds;
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > 3 || ids.some((x) => typeof x !== 'string')) fail(400, 'bad_request', 'Pick one to three rounds of feedback.');
    if (new Set(ids).size !== ids.length) fail(400, 'bad_request', 'Pick each round once.');
    if (ids.some((x) => !UUID.test(x))) fail(404, 'not_found', "That feedback isn't on this plan.");
    const found = await sql('SELECT id FROM spec_feedback WHERE project_id = $1 AND id::text = ANY($2::text[])', [project.id, ids]);
    if (found.length !== ids.length) fail(404, 'not_found', "That feedback isn't on this plan.");
    const used = await countJobs(project.id, "kind = 'spec_revise'");
    if (used >= STAGE_LIMITS.revises) fail(409, 'revise_cap', "That's three revisions. Edit the plan yourself from here.");
    const running = await refuseBusy(project.id, 'spec_revise');
    if (running) return json(202, { jobId: running.id, existing: true });
    await refuseOverStage(project.id, 'spec', REVISE_MAX());
    await refuseIfResting();
    const job = await createJob(project, visitor, request, { kind: 'spec_revise', key: `${project.id}:revise:${used + 1}`, stage: 'spec', input: { feedbackIds: ids } });
    if (!job.existing) ctx.enqueue(job.id);
    return json(202, { jobId: job.id });
  });

  // ------------------------------------------------------------------ Send page and the budget view (sections 6, 7)

  async function turnsOf(projectId) {
    const rows = await sql(`SELECT j.id, j.kind, j.tier, j.status, j.result_json, j.input_json, j.budget_micros, a.budget_micros AS approved_budget, a.max_micros, a.operation
      FROM jobs j LEFT JOIN approvals a ON a.id = j.approval_id WHERE j.project_id = $1 AND j.kind IN ${SEND_KINDS} ORDER BY j.seq`, [projectId]);
    const used = await jobsUsed(sql, rows.map((r) => r.id));
    const charged = await jobsUsed(sql, rows.map((r) => r.id), { payer: 'reader' });
    return rows.map((r, i) => {
      const budget = r.approved_budget ?? r.budget_micros ?? r.max_micros;
      const turn = { n: i + 1, jobId: r.id, tier: r.tier, operation: r.operation || (r.kind === 'fix' || r.input_json?.report ? 'fix' : 'build'),
        budgetMicros: budget === null || budget === undefined ? null : Number(budget), usedMicros: used.get(String(r.id)) || 0,
        // CONTRACT v5: what this turn actually cost the reader (usedMicros also has the site-paid safety check).
        chargedMicros: charged.get(String(r.id)) || 0, status: r.status };
      if (r.result_json?.version) turn.version = Number(r.result_json.version);
      return turn;
    });
  }
  const tiersView = () => ({
    fast: { minMicros: TURN_BUDGET.fast.minMicros('build'), maxMicros: TURN_BUDGET.fast.maxMicros, typicalMicros: expectedMicros({ call: 'build', tier: 'fast', inputBytes: 4000 }), minFixMicros: TURN_BUDGET.fast.minMicros('fix') },
    best: { minMicros: TURN_BUDGET.best.minMicros(), maxMicros: d.agentMaxMicros, typicalMicros: Math.min(AGENT.expectedMicros, d.agentMaxMicros) },
  });

  on('GET', /^\/api\/projects\/([^/]+)\/send$/, async (request, [id]) => {
    const visitor = await adult(request);
    const project = await ownProject(visitor, id);
    const turns = await turnsOf(project.id);
    return json(200, {
      turns, spentMicros: await stageUsed(sql, project.id, 'send'),
      charged: await chargedOf(project.id),
      person: { capMicros: ctx.ledger.caps.person ?? CAPS.person, remainingMicros: await ctx.ledger.personRemaining(visitor.id) },
      prep: await prepOf(project.id),
      tiers: tiersView(), maxTurns: STAGE_LIMITS.sendTurns, resting: Boolean(await ctx.restReason()),
    });
  });

  on('GET', /^\/api\/projects\/([^/]+)\/budget$/, async (request, [id]) => {
    const visitor = await adult(request);
    const project = await ownProject(visitor, id);
    return json(200, {
      see: await stageBlock(project.id, 'see'), spec: await stageBlock(project.id, 'spec'),
      send: { spentMicros: await stageUsed(sql, project.id, 'send'), turns: await countJobs(project.id, `kind IN ${SEND_KINDS}`) },
      charged: await chargedOf(project.id),
      prep: await prepOf(project.id),
      person: { capMicros: ctx.ledger.caps.person ?? CAPS.person, remainingMicros: await ctx.ledger.personRemaining(visitor.id) },
      resting: Boolean(await ctx.restReason()),
    });
  });

  // CONTRACT v5 section 1: what getting ready (See plus Spec) actually spent. The rest of the pot is the reader's to build with.
  async function prepOf(projectId) {
    return { spentMicros: (await stageUsed(sql, projectId, 'see', { payer: 'reader' })) + (await stageUsed(sql, projectId, 'spec', { payer: 'reader' })) };
  }

  // What the reader was actually charged, from the same reservations the person ledger counts. v4's Send spentMicros
  // also has the site-paid safety check (v4 section 8 item 7 sums every stage to the site totals), so the figures the
  // reader sees use these: person.remainingMicros = cap - prepMicros - sendMicros, exactly, for a one-project reader.
  async function chargedOf(projectId) {
    const prep = await prepOf(projectId);
    return { prepMicros: prep.spentMicros, sendMicros: await stageUsed(sql, projectId, 'send', { payer: 'reader' }) };
  }

  // The Send turn checks (section 6), used by approve and again by build and fix, all before any job or provider call.
  return {
    questView, seeFile, importsOf, searches, turnsOf, stageBlock, refuseOverStage, refuseBusy, countJobs, prepOf,
    async checkTurn(project, visitor, { tier, operation, budgetMicros }) {
      if (budgetMicros !== null && budgetMicros !== undefined) {
        const name = tier === 'best' ? 'Best' : 'Fast';
        const min = tier === 'best' ? TURN_BUDGET.best.minMicros() : TURN_BUDGET.fast.minMicros(operation);
        const max = tier === 'best' ? d.agentMaxMicros : TURN_BUDGET.fast.maxMicros;
        if (budgetMicros < min) fail(402, 'turn_budget', `That budget won't cover one ${name} try. It needs at least ${dollarsUp(min)}.`, { minMicros: min, maxMicros: max });
        if (budgetMicros > max) fail(402, 'turn_budget', `${name} tops out at ${dollars(max)} a try.`, { minMicros: min, maxMicros: max });
        const remaining = await ctx.ledger.personRemaining(visitor.id);
        if (budgetMicros > remaining) fail(402, 'person_cap', `You have ${dollarsDown(remaining)} left. Pick a budget at or under that.`, { remainingMicros: remaining });
        await refuseIfResting();
      }
      const turns = await countJobs(project.id, `kind IN ${SEND_KINDS}`);
      if (turns >= STAGE_LIMITS.sendTurns) fail(409, 'send_turn_cap', "That's 20 tries on this gift. Start a new one to keep going.");
    },
  };
}

