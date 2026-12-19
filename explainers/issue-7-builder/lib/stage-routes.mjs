// The See and Spec stage routes and the Send page's data (CONTRACT v4 sections 3 to 7). Registered by createBuilderApp
// with its own helpers, so every route has the v2 rules: someone else's project is 404, no session or under 18 is
// refused, and every answer is Cache-Control: private, no-store. Every model or search call here is a job that goes
// through callOnce, so it reserves, starts, settles or releases through the ledger. Nothing else spends.
import { emptyQuest, validateQuest, answerQuest, safetyStop, nextQuestion, playback, deriveQuest, STEPS } from './quest.mjs';
import { specComplete, specProblems, specHash, seedSpec, recordSpecRevision, specRevisions, specStateView, currentSpecApproved } from './spec.mjs';
import { reserveMicros, limitFor, stageCap, SEARCH_MICROS, STAGE_LIMITS, TURN_BUDGET, AGENT, CAPS, expectedMicros, IMPORT_LIMITS } from './caps.mjs';
import { stageUsed, jobsUsed, stageSpend, sendSplitSpend, jobsSpend, callKindSpend, seeMarkdown, specMarkdown, specExport, readFeedback, dollars, dollarsUp, dollarsDown, DRAFT_LABEL, FEEDBACK_LABEL, mdReader } from './stages.mjs';
import { searchRecord, SEARCH_LABEL } from './search.mjs';
import { MESSAGES } from './messages.mjs';
import { adaptiveItems, checkAdaptiveAnswer, autofillQuest, seeAdaptiveSections, importView, prefillMap, projectedQuest, entDeep, mdDataReader, assessStateView, loadContextPacket } from './imports.mjs';
import { coachState, parseCoachMessage, applyCorrection, sidebarView, readerTurns, OPENER } from './coach.mjs';
import { appendEntry, ensureBackfill, listEntries, queuedCount, queuedComments, queueStates, specRevisionEntry, THREAD_STAGES, resolveActiveStage, stageStatesFor, stageLockedExtra, firstResponseSections } from './thread.mjs';
import { renderBuildPlan } from './buildplan.mjs';
import { DENIED_PERMISSIONS_POLICY } from './headers.mjs';
import { BACKGROUND_WORKER_LEASE_MS } from './jobs.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NO_STORE = { 'cache-control': 'private, no-store', 'x-robots-tag': 'noindex', 'permissions-policy': DENIED_PERMISSIONS_POLICY };
const SEND_KINDS = "('build', 'fix', 'agent_build')";
const ASSIST_MAX = () => reserveMicros({ call: 'see_assist', tier: 'fast', inputBytes: limitFor('see_assist', 'fast').maxInputBytes });
const REVISE_MAX = () => reserveMicros({ call: 'spec_revise', tier: 'fast', inputBytes: limitFor('spec_revise', 'fast').maxInputBytes });
export const SPEC_TURN_MAX = () => reserveMicros({ call: 'spec_turn', tier: 'fast', inputBytes: limitFor('spec_turn', 'fast').maxInputBytes });
const QUEST_COACH_MAX = () => reserveMicros({ call: 'quest_coach', tier: 'fast', inputBytes: limitFor('quest_coach', 'fast').maxInputBytes });
const QUEST_EXTRACT_MAX = () => reserveMicros({ call: 'quest_extract', tier: 'fast', inputBytes: limitFor('quest_extract', 'fast').maxInputBytes });
const ASSESS_MAX = () => reserveMicros({ call: 'import_assess', tier: 'fast', inputBytes: limitFor('import_assess', 'fast').maxInputBytes });
const DISCUSS_MAX = () => reserveMicros({ call: 'discuss', tier: 'fast', inputBytes: limitFor('discuss', 'fast').maxInputBytes });

const markdown = (body, filename) => new Response(body, { status: 200, headers: {
  'content-type': 'text/markdown; charset=utf-8', 'content-disposition': `attachment; filename="${filename}"`, 'x-content-type-options': 'nosniff', ...NO_STORE } });

export function registerStageRoutes(d) {
  const { on, json, fail, adult, ownProject, readJson, privacyCheck, activeJob, createJob, refuseIfResting, rate, ctx, agentMaxMicros } = d;
  const { sql } = ctx;
  const nowIso = () => ctx.clock.now().toISOString();

  // Stage locking (Dec 12): the persisted active stage governs; earlier stages are
  // completed and locked, later stages are future and locked. Refusals are 409
  // stage_locked with the active stage and every stage's state, in the fail shape.
  async function requireStage(project, allowed) {
    const activeStage = await resolveActiveStage(sql, project);
    if (!allowed.includes(activeStage)) {
      fail(409, 'stage_locked', 'That stage is locked. Finish the current stage first; earlier stages stay as they are.', stageLockedExtra(activeStage));
    }
    return activeStage;
  }

  // ------------------------------------------------------------------ shared pieces

  // usedMicros is settled plus pending (what the cap checks); the split and the token totals
  // ride along so the screen can say which part is final and what the provider reported.
  // tokens is null when no settled call reported usage: unavailable, never estimated.
  async function stageBlock(projectId, stage) {
    const capMicros = stageCap(stage, ctx.env);
    const spend = await stageSpend(sql, projectId, stage);
    return { capMicros, usedMicros: spend.usedMicros, settledMicros: spend.settledMicros, pendingMicros: spend.pendingMicros,
      remainingMicros: Math.max(0, capMicros - spend.usedMicros), tokens: spend.tokens, tokensComplete: spend.tokensComplete };
  }
  // The whole cost picture in one shape (Track C): stage breakdown with labeled denominators
  // (stage caps for See/Spec, the per-person cap overall), settled vs pending kept separate,
  // site-paid debrief named as itself, tokens null when unavailable. /budget and /thread both
  // carry it, so every screen and every reload refreshes from the same ledger sums.
  async function budgetView(project, visitor) {
    const see = await stageBlock(project.id, 'see');
    const spec = await stageBlock(project.id, 'spec');
    const sendSpend = await stageSpend(sql, project.id, 'send');
    // The same Send money split by reader stage, so Spend discussion is never read as Build
    // spend: spend + build = send, by construction (see sendSplitSpend).
    const sendSplit = await sendSplitSpend(sql, project.id);
    const splitBlock = (s) => ({ spentMicros: s.usedMicros, settledMicros: s.settledMicros, pendingMicros: s.pendingMicros,
      tokens: s.tokens, tokensComplete: s.tokensComplete });
    const debriefSpend = await callKindSpend(sql, project.id, 'debrief');
    const blocks = [see, spec, sendSpend, debriefSpend];
    const known = blocks.filter((b) => b.tokens);
    const sumTokens = (key) => known.some((b) => b.tokens[key] !== null)
      ? known.reduce((n, b) => n + (b.tokens[key] || 0), 0) : null;
    const settledMicros = blocks.reduce((n, b) => n + b.settledMicros, 0);
    const pendingMicros = blocks.reduce((n, b) => n + b.pendingMicros, 0);
    return {
      see, spec,
      send: { spentMicros: sendSpend.usedMicros, settledMicros: sendSpend.settledMicros, pendingMicros: sendSpend.pendingMicros,
        tokens: sendSpend.tokens, tokensComplete: sendSpend.tokensComplete, turns: await countJobs(project.id, `kind IN ${SEND_KINDS}`) },
      spend: splitBlock(sendSplit.spend),
      build: splitBlock(sendSplit.build),
      debrief: { payer: 'site', spentMicros: debriefSpend.usedMicros, settledMicros: debriefSpend.settledMicros,
        pendingMicros: debriefSpend.pendingMicros, tokens: debriefSpend.tokens, tokensComplete: debriefSpend.tokensComplete },
      settledMicros, pendingMicros, usedMicros: settledMicros + pendingMicros,
      tokens: known.length ? { inputTokens: sumTokens('inputTokens'), cachedTokens: sumTokens('cachedTokens'),
        outputTokens: sumTokens('outputTokens'), thoughtTokens: sumTokens('thoughtTokens') } : null,
      tokensComplete: known.length > 0 && blocks.every((b) => b.tokensComplete || (b.settledMicros ?? b.usedMicros) === 0),
      charged: await chargedOf(project.id),
      prep: await prepOf(project.id),
      person: { capMicros: ctx.ledger.caps.person ?? CAPS.person, remainingMicros: visitor ? await ctx.ledger.personRemaining(visitor.id) : null },
      resting: Boolean(await ctx.restReason()),
    };
  }
  // What one reply costs, before the reader sends (Dec 11 usability round): the same code
  // pricing the ledger reserves and settles with, grounded in this project's actual
  // plan/packet size. typicalMicros is expectedMicros at that input size; maxMicros is the
  // one-try reserve cap at the call's full input bound. An estimate, never a charge; the
  // settled cost lands on the reply entry itself. Coach and discussion stages carry the
  // same shape so every composer says the same thing.
  function replyCostsView(project, packet, state, queued) {
    const packetBytes = packet?.manifest?.bytes || 0;
    const specBytes = project.spec ? Buffer.byteLength(JSON.stringify(project.spec)) : 0;
    const queuedBytes = (queued || []).reduce((n, c) => n + Buffer.byteLength(c.body) + 96, 0);
    const view = (call, inputBytes) => {
      const limit = limitFor(call, 'fast');
      const bytes = Math.max(0, Math.min(inputBytes, limit.maxInputBytes));
      return { call, inputBytes: bytes,
        typicalMicros: expectedMicros({ call, tier: 'fast', inputBytes: bytes }),
        maxMicros: reserveMicros({ call, tier: 'fast', inputBytes: limit.maxInputBytes }),
        basis: 'the size of your plan and what you brought in' };
    };
    const discuss = view('discuss', specBytes + packetBytes + queuedBytes + 2000);
    return {
      see: view('quest_coach', packetBytes + Buffer.byteLength(JSON.stringify(state?.messages || [])) + 2000),
      spec: view('spec_turn', specBytes + packetBytes + 2000),
      spend: discuss, build: discuss,
    };
  }
  // The route's stage check, before any job exists: the stage cap first (the ledger's caps decide later, in reserve).
  async function refuseOverStage(projectId, stage, micros) {
    const block = await stageBlock(projectId, stage);
    if (block.usedMicros + micros > block.capMicros) fail(402, 'stage_cap', stage === 'see' ? MESSAGES.stageCapSee : MESSAGES.stageCapSpec, { stage, ...block });
  }
  async function refuseBusy(projectId, kind) {
    const active = await activeJob(projectId);
    if (!active) return null;
    // A still-queued job's enqueue was lost (a refused or dropped background call), so enqueue
    // it again before answering, whatever kind it is: returning it stuck bricks the project,
    // with the reader polling a job nothing will ever run (Dec 16 screenshot). Same recovery
    // replayApprovalJob gives builds. Safe to repeat: the worker claim is one atomic UPDATE
    // (lib/jobs.mjs), so a duplicate enqueue cannot double-run or double-spend. A running job
    // is never re-enqueued.
    if (active.status === 'queued') {
      try { await ctx.enqueue(active.id); } catch (error) { ctx.log?.('re-enqueue', active.id, error?.message); }
    }
    if (active.kind === kind) return active;
    fail(409, 'busy_project', 'Something is already running. Wait for it to finish.', { jobId: active.id });
  }
  const countJobs = async (projectId, where, params = []) => Number((await sql(`SELECT COUNT(*)::int AS n FROM jobs WHERE project_id = $1 AND ${where}`, [projectId, ...params]))[0].n);
  async function searches(projectId, stage) {
    return (await sql('SELECT n, query, results, created_at FROM search_results WHERE project_id = $1 AND stage = $2 ORDER BY n', [projectId, stage]))
      .map((r) => ({ n: r.n, query: r.query, results: r.results || [], at: new Date(r.created_at).toISOString() }));
  }

  // Auto-assess (Dec 11 repair): what the reader brought used to sit inert until they found the
  // "Check what you brought" button. Now the first See/coach view after an import starts the same
  // assessment job the button starts, under the same limits: the assessment count cap, the See
  // stage budget at worst-case reserve, one job at a time, and the resting switches. Privacy-flagged
  // imports are never sendable, so they are never assessed before the reader confirms them. When it
  // cannot run, the reason is persisted (projects.assessment_state) and returned in the view, so
  // "not yet read" is explicit state, never silence. Returns the assessStateView for the response.
  // start=false is the read-only form every GET uses: a read never spends
  // (redteam B5). Assessment starts only from an import/confirm POST or the
  // explicit assess POST, and only while See/Spec is the active stage - in
  // Spend/Build an attachment is context for the next build, never a reason to
  // spend the See budget or rewrite locked See/Spec state.
  async function autoAssess(project, visitor, request, { start = true } = {}) {
    const imports = await importsOf(project.id);
    const active = await activeJob(project.id);
    const assessing = active?.kind === 'import_assess';
    const view = assessStateView({ imports, assessment: project.assessment || null, stored: project.assessment_state || null, assessing });
    if (!start || !view.unassessedImportIds.length || assessing || !visitor || !request) return view;
    const activeStage = await resolveActiveStage(sql, project);
    if (!['see', 'spec'].includes(activeStage)) return view;
    const persist = async (state) => {
      const stored = { status: state.status, reason: state.reason, message: state.message, importIds: view.unassessedImportIds, jobId: state.jobId || null, updatedAt: nowIso() };
      if (JSON.stringify(project.assessment_state || null) !== JSON.stringify(stored)) {
        await sql('UPDATE projects SET assessment_state = $2::jsonb WHERE id = $1', [project.id, JSON.stringify(stored)]);
        project.assessment_state = stored;
      }
      return assessStateView({ imports, assessment: project.assessment || null, stored, assessing: state.status === 'assessing' });
    };
    if (active) return persist({ status: 'blocked', reason: 'busy' });
    const used = await countJobs(project.id, "kind = 'import_assess'");
    if (used >= STAGE_LIMITS.assessments) return persist({ status: 'blocked', reason: 'assessment_cap' });
    const see = await stageBlock(project.id, 'see');
    if (see.usedMicros + ASSESS_MAX() > see.capMicros) return persist({ status: 'blocked', reason: 'see_budget' });
    if (await ctx.restReason()) return persist({ status: 'blocked', reason: 'resting' });
    const job = await createJob(project, visitor, request, { kind: 'import_assess', key: `${project.id}:assess:${used + 1}`, stage: 'see', input: { auto: true } });
    if (!job.existing) await ctx.enqueue(job.id);
    return persist({ status: 'assessing', reason: null, jobId: job.id });
  }


  // Deterministic spec seed on read (Dec 11 repair): whenever confirmed/assessment/See context
  // exists, empty spec fields are filled from it and persisted as a marked draft with a revision
  // row, so spec.json/spec.md/export are populated instead of rendering the empty template. An
  // empty project seeds nothing and exports honestly. Reader-written fields are never overwritten.
  async function ensureSpecSeed(project) {
    // Locked stages stay as they are: a read in Spend/Build never tops up the
    // Spec draft (that would bump the revision under a locked stage).
    if (['spend', 'build'].includes(await resolveActiveStage(sql, project))) return project;
    // An approved spec is reader-confirmed: a read must not top it up and silently void the
    // approval by bumping the revision. Only the reader's own save changes it from here.
    if (await currentSpecApproved(sql, project)) return project;
    const seeded = seedSpec({ existing: project.spec, existingMeta: project.spec_meta || null, confirmed: coachState(project).confirmed,
      assessment: project.assessment || null, see: project.see || null, at: nowIso() });
    if (!seeded) return project;
    const rev = Number(project.spec_rev || 0) + 1;
    const rows = await sql(`UPDATE projects SET spec = $2::jsonb, spec_rev = $3, spec_meta = $4::jsonb, updated_at = $5::timestamptz
      WHERE id = $1 AND spec_rev = $6 RETURNING *`,
    [project.id, JSON.stringify(seeded.spec), rev, JSON.stringify(seeded.meta), nowIso(), Number(project.spec_rev || 0)]);
    if (!rows.length) return (await sql('SELECT * FROM projects WHERE id = $1', [project.id]))[0] || project;
    await recordSpecRevision(sql, { id: ctx.uuid(), projectId: project.id, rev, spec: seeded.spec, source: 'context-seed', at: nowIso() });
    // Thread write-through: backfill (which now includes this revision) lands history first,
    // then the revision entry itself, deduped by rev either way.
    await ensureBackfill(sql, rows[0]);
    await appendEntry(sql, specRevisionEntry({ projectId: project.id, rev, spec: seeded.spec, source: 'context-seed', at: nowIso() }));
    return rows[0];
  }

  // ------------------------------------------------------------------ See: the Vision Quest (section 3)

  async function questView(project, visitor = null, request = null) {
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
      assessment, assessmentState: await autoAssess(project, visitor, request, { start: false }), adaptive: {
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
    const visitor = await adult(request);
    const project = await ownProject(visitor, id);
    return json(200, await questView(project, visitor, request));
  });

  // ------------------------------------------------------------------ See: the Vision Quest coach

  // The coach's whole view in one read: the conversation, and the sidebar (confirmed context, assumptions,
  // what's still open, what the reader brought) assembled from the project's own records, plus the budget
  // block from the same ledger sums the budget page uses. Reading it spends nothing and calls nothing.
  async function coachView(project, visitor, request = null) {
    const state = coachState(project);
    const imports = await importsOf(project.id);
    const assessmentState = await autoAssess(project, visitor, request, { start: false });
    project = await ensureSpecSeed(project);
    const packet = await loadContextPacket(sql, project, Math.max(0, limitFor('quest_coach', 'fast').maxInputBytes - Buffer.byteLength(JSON.stringify(state.messages)) - 4096));
    return {
      opener: OPENER,
      messages: state.messages,
      ready: state.ready, done: state.done, answers: state.answers,
      turns: { used: readerTurns(state), max: STAGE_LIMITS.questCoachTurns },
      canFinish: !state.done && readerTurns(state) >= 1,
      sidebar: sidebarView({ state, assessment: project.assessment || null, imports, see: project.see || null, assessmentState }),
      assessment: project.assessment || null,
      assessmentState,
      contextManifest: packet?.manifest || null,
      estimate: await estimateView(project, packet),
      replyCosts: replyCostsView(project, packet, state, []),
      budget: await stageBlock(project.id, 'see'),
      person: { capMicros: ctx.ledger.caps.person ?? CAPS.person, remainingMicros: visitor ? await ctx.ledger.personRemaining(visitor.id) : null },
    };
  }

  on('GET', /^\/api\/projects\/([^/]+)\/quest-coach$/, async (request, [id]) => {
    const visitor = await adult(request);
    const project = await ownProject(visitor, id);
    return json(200, await coachView(project, visitor, request));
  });

  // One See coach turn, shared by the coach route and the thread composer (POST /thread/comment
  // in See): same parse, privacy screen, turn cap, stage budget and job. No second copy.
  async function startQuestCoachTurn(project, visitor, request, message) {
    const state = coachState(project);
    if (state.done) fail(409, 'coach_done', 'The coach already handed this over to the plan step.');
    const parsed = parseCoachMessage({ message }, state);
    if (parsed.error) fail(400, 'bad_request', parsed.error);
    privacyCheck(parsed.message);
    if (readerTurns(state) >= STAGE_LIMITS.questCoachTurns) fail(409, 'coach_cap', "That's a long conversation. Turn it into your plan, or start a new gift.");
    const running = await refuseBusy(project.id, 'quest_coach');
    if (running) return { jobId: running.id, existing: true };
    await refuseOverStage(project.id, 'see', QUEST_COACH_MAX());
    await refuseIfResting();
    const used = await countJobs(project.id, "kind = 'quest_coach'");
    const job = await createJob(project, visitor, request, { kind: 'quest_coach', key: `${project.id}:quest-coach:${used + 1}`, stage: 'see', input: { message: parsed.message } });
    // Enqueue whoever won the insert, existing or not, and await it: if a concurrent post won
    // and its enqueue was lost, answering "existing" without enqueueing strands the turn. The
    // build route already does this (lib/app.mjs, the claim-race comment). Awaited so the
    // background call cannot be dropped when the instance freezes after responding; the
    // Netlify enqueue never throws and logs a refusal (lib/netlify-shared.mjs).
    // Re-enqueue an existing job only while it is still queued, to recover a lost enqueue
    // without scheduling extra deliveries for a running turn.
    const live = job.existing ? await activeJob(project.id) : null;
    if (!job.existing || (live && live.id === job.id && live.status === 'queued' && !live.provider_request_started_at)) await ctx.enqueue(job.id);
    return { jobId: job.id, existing: Boolean(job.existing) };
  }

  on('POST', /^\/api\/projects\/([^/]+)\/quest-coach$/, async (request, [id]) => {
    const visitor = await adult(request);
    const project = await ownProject(visitor, id);
    rate(request, 'quest-coach', 12);
    const body = await readJson(request, 8 * 1024);
    if (Object.keys(body).some((key) => key !== 'message')) fail(400, 'bad_request', 'Unexpected field.');
    await requireStage(project, ['see']);
    const turn = await startQuestCoachTurn(project, visitor, request, body.message);
    return json(202, turn.existing ? { jobId: turn.jobId, existing: true } : { jobId: turn.jobId });
  });

  on('POST', /^\/api\/projects\/([^/]+)\/quest-coach\/finish$/, async (request, [id]) => {
    const visitor = await adult(request);
    const project = await ownProject(visitor, id);
    rate(request, 'quest-coach-finish', 6);
    await readJson(request, 1024);
    await requireStage(project, ['see']);
    const state = coachState(project);
    if (state.done) fail(409, 'coach_done', 'The coach already handed this over to the plan step.');
    if (readerTurns(state) < 1) fail(409, 'coach_empty', 'Answer at least one question first, then turn it into your plan.');
    const running = await refuseBusy(project.id, 'quest_extract');
    if (running) return json(202, { jobId: running.id, existing: true });
    await refuseOverStage(project.id, 'see', QUEST_EXTRACT_MAX());
    await refuseIfResting();
    const used = await countJobs(project.id, "kind = 'quest_extract'");
    const job = await createJob(project, visitor, request, { kind: 'quest_extract', key: `${project.id}:quest-extract:${used + 1}`, stage: 'see', input: {} });
    if (!job.existing) await ctx.enqueue(job.id);
    return json(202, { jobId: job.id });
  });

  // Correcting an assumption in the sidebar. Free: no job, no provider call, no ledger row. It writes the same
  // quest_coach state the interview reads, with the same optimistic guard the quest answers use.
  on('POST', /^\/api\/projects\/([^/]+)\/quest-coach\/correct$/, async (request, [id]) => {
    const visitor = await adult(request);
    const project = await ownProject(visitor, id);
    const body = await readJson(request, 8 * 1024);
    await requireStage(project, ['see']);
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
    const updated = await d.stageWrite(project, ['see'], (tx) => tx(`UPDATE projects SET quest_coach = $2::jsonb, updated_at = $3::timestamptz
      WHERE id = $1 AND quest_coach IS NOT DISTINCT FROM $4::jsonb RETURNING *`,
    [project.id, JSON.stringify(next), nowIso(), project.quest_coach ? JSON.stringify(project.quest_coach) : null]));
    if (!updated.length) fail(409, 'busy_project', 'Try that again.');
    return json(200, await coachView(updated[0], visitor, request));
  });

  // Answering is free: no job, no provider call, no ledger row.
  on('PUT', /^\/api\/projects\/([^/]+)\/quest$/, async (request, [id]) => {
    const project = await ownProject(await adult(request), id);
    const body = await readJson(request, 8 * 1024);
    await requireStage(project, ['see']);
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
      const updated = await d.stageWrite(project, ['see'], (tx) => tx(`UPDATE projects SET adaptive = $2::jsonb, quest = $5::jsonb, see = $6::jsonb, updated_at = $3::timestamptz
        WHERE id = $1 AND adaptive IS NOT DISTINCT FROM $4::jsonb RETURNING *`,
      [project.id, JSON.stringify(adaptive), nowIso(), project.adaptive ? JSON.stringify(project.adaptive) : null, JSON.stringify(quest), (() => { const see = seeFromQuest(quest, project.see); return see ? JSON.stringify(see) : null; })()]));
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
      const updated = await d.stageWrite(project, ['see'], (tx) => tx(`UPDATE projects SET adaptive = $2::jsonb, updated_at = $3::timestamptz WHERE id = $1 AND adaptive IS NOT DISTINCT FROM $4::jsonb RETURNING *`,
        [project.id, JSON.stringify(adaptive), nowIso(), project.adaptive ? JSON.stringify(project.adaptive) : null]));
      if (!updated.length) fail(409, 'busy_project', 'Try that again.');
      return json(200, await questView(updated[0]));
    }
    // Then every next step the assessment settled fills in again, up to the next genuinely open one.
    if (project.assessment) quest = autofillQuest(quest, project.assessment, project.adaptive);
    const see = seeFromQuest(quest, project.see);
    const updated = await d.stageWrite(project, ['see'], (tx) => tx(`UPDATE projects SET quest = $2::jsonb, see = $3::jsonb, updated_at = $4::timestamptz
      WHERE id = $1 AND quest IS NOT DISTINCT FROM $5::jsonb RETURNING *`,
    [project.id, JSON.stringify(quest), see ? JSON.stringify(see) : null, nowIso(), project.quest ? JSON.stringify(project.quest) : null]));
    if (!updated.length) fail(409, 'busy_project', 'Try that again.');
    return json(200, await questView(updated[0]));
  });

  on('POST', /^\/api\/projects\/([^/]+)\/quest\/assist$/, async (request, [id]) => {
    const visitor = await adult(request);
    const project = await ownProject(visitor, id);
    rate(request, 'assist', 6);
    await readJson(request, 1024);
    await requireStage(project, ['see']);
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
    if (!job.existing) await ctx.enqueue(job.id);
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
    await requireStage(project, [stage]);
    const running = await refuseBusy(project.id, 'search');
    if (running) fail(409, 'busy_project', 'A search is already running. Wait for it to finish.', { jobId: running.id });
    // No provider: the record says "not connected", and nothing is reserved, sent or counted.
    if (!ctx.search) {
      const job = await createJob(project, visitor, request, { kind: 'search', key: `${project.id}:search:${stage}:none:${ctx.uuid()}`, stage, input: { query, provider: 'none', n: null } });
      await ctx.enqueue(job.id);
      return json(202, { jobId: job.id, record: searchRecord({ status: 'not connected' }) });
    }
    const used = await countJobs(project.id, "kind = 'search' AND stage = $2 AND COALESCE(input_json->>'provider', '') <> 'none'", [stage]);
    if (used >= STAGE_LIMITS.searchesPerStage) fail(409, 'search_cap', "That's three searches here. Use what you found, or skip ahead.");
    await refuseOverStage(project.id, stage, SEARCH_MICROS);
    await refuseIfResting();
    const n = used + 1;
    const job = await createJob(project, visitor, request, { kind: 'search', key: `${project.id}:search:${stage}:${n}`, stage, input: { query, n, provider: ctx.search.name } });
    if (!job.existing) await ctx.enqueue(job.id);
    return json(202, { jobId: job.id });
  });

  on('GET', /^\/api\/projects\/([^/]+)\/search$/, async (request, [id], url) => {
    const project = await ownProject(await adult(request), id);
    const stage = url.searchParams.get('stage');
    if (stage !== 'see' && stage !== 'spec') fail(400, 'bad_request', 'Ask for stage=see or stage=spec.');
    const used = await countJobs(project.id, "kind = 'search' AND stage = $2 AND COALESCE(input_json->>'provider', '') <> 'none'", [stage]);
    return json(200, { stage, used, max: STAGE_LIMITS.searchesPerStage, label: SEARCH_LABEL, connected: Boolean(ctx.search),
      // The charge is a flat site-set amount per search that runs, not metered provider usage;
      // a failed search settles at 0. Named here so no surface presents it as a metered actual.
      chargeMicros: SEARCH_MICROS, chargeBasis: 'flat', failedChargeMicros: 0,
      results: await searches(project.id, stage) });
  });

  // ------------------------------------------------------------------ Spec: files, outside feedback, revise (section 5)

  on('GET', /^\/api\/projects\/([^/]+)\/spec\.json$/, async (request, [id]) => {
    let project = await ownProject(await adult(request), id);
    project = await ensureSpecSeed(project);
    const spec = project.spec || {};
    const specState = specStateView({ spec: project.spec, meta: project.spec_meta || null, revisions: await specRevisions(sql, project.id) });
    return json(200, { version: 'spec/1', spec, specHash: specHash(spec), complete: specComplete(spec), problems: specProblems(spec), specState });
  });

  on('GET', /^\/api\/projects\/([^/]+)\/spec\.md$/, async (request, [id]) => {
    let project = await ownProject(await adult(request), id);
    project = await ensureSpecSeed(project);
    const hasImports = (await sql('SELECT 1 FROM imports WHERE project_id = $1 LIMIT 1', [project.id])).length > 0;
    return markdown(specMarkdown({ spec: hasImports ? entDeep(project.spec || {}) : (project.spec || {}), searches: await searches(project.id, 'spec'), meta: hasImports && project.spec_meta ? entDeep(project.spec_meta) : (project.spec_meta || null) }), `spec-${project.id}.md`);
  });

  // Free: no job, no provider call.
  on('GET', /^\/api\/projects\/([^/]+)\/spec\/export$/, async (request, [id]) => {
    let project = await ownProject(await adult(request), id);
    project = await ensureSpecSeed(project);
    const hasImports = (await sql('SELECT 1 FROM imports WHERE project_id = $1 LIMIT 1', [project.id])).length > 0;
    return json(200, specExport({ spec: hasImports ? entDeep(project.spec || {}) : (project.spec || {}), searches: await searches(project.id, 'spec'),
      meta: hasImports && project.spec_meta ? entDeep(project.spec_meta) : (project.spec_meta || null) }));
  });

  on('POST', /^\/api\/projects\/([^/]+)\/spec\/feedback$/, async (request, [id]) => {
    const project = await ownProject(await adult(request), id);
    rate(request, 'feedback', 10);
    const body = await readJson(request, 40 * 1024);
    await requireStage(project, ['spec']);
    const read = readFeedback(body);
    if (!read.ok) fail(400, 'bad_request', read.field === 'source' ? 'Say where it came from, in 40 characters or fewer.' : 'Paste between 1 and 8000 characters.');
    privacyCheck({ source: read.source, text: read.text });
    const rounds = Number((await sql('SELECT COUNT(*)::int AS n FROM spec_feedback WHERE project_id = $1', [project.id]))[0].n);
    if (rounds >= STAGE_LIMITS.feedbackRounds) fail(409, 'feedback_cap', "That's three rounds of outside feedback. Revise with what you have, or approve the plan.");
    const feedbackId = ctx.uuid();
    try {
      await d.stageWrite(project, ['spec'], (tx) => tx('INSERT INTO spec_feedback (id, project_id, round, source, text, created_at) VALUES ($1, $2, $3, $4, $5, $6::timestamptz)',
        [feedbackId, project.id, rounds + 1, read.source, read.text, nowIso()]));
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
    await requireStage(project, ['spec']);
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
    if (!job.existing) await ctx.enqueue(job.id);
    return json(202, { jobId: job.id });
  });

  // ------------------------------------------------------------------ the thread (See Spec Send model)
  // One persistent thread over the same project. GET backfills history lazily, then returns the
  // entries plus the shared state the composer shows: current stage, upload tally, assessment
  // state and the context manifest (the same packet manifest the coach view carries).
  // POST /thread/comment is the one composer: it routes by the stage the reader is in to the
  // existing handlers (See coach turn, Spec coach turn) and never duplicates their logic or
  // bypasses their caps/privacy screens. In Spend and Build, a comment is recorded queued
  // (never mutating an approved plan or a running job) and a discuss job replies in-thread,
  // grounded in the plan artifact; discussion never builds or spends on a build, and a
  // proposed plan revision applies only on explicit authorization. A Build comment with a
  // version ready is also a queued fix request; the fix itself still goes through the
  // existing approval + Turnstile flow.

  on('GET', /^\/api\/projects\/([^/]+)\/thread$/, async (request, [id], url) => {
    const visitor = await adult(request);
    let project = await ownProject(visitor, id);
    await ensureBackfill(sql, project);
    project = await ensureSpecSeed(project);
    const assessmentState = await autoAssess(project, visitor, request, { start: false });
    const imports = await importsOf(project.id);
    const usedBytes = imports.reduce((n, i) => n + i.keptBytes, 0);
    const state = coachState(project);
    const packet = await loadContextPacket(sql, project, Math.max(0, limitFor('quest_coach', 'fast').maxInputBytes - Buffer.byteLength(JSON.stringify(state.messages)) - 4096));
    const active = await activeJob(project.id);
    // A queued job can miss its initial dispatch. An expired coach worker can also
    // leave the thread blocked. Let the worker claim either case atomically.
    const stale = new Date(ctx.clock.now().getTime() - BACKGROUND_WORKER_LEASE_MS).toISOString();
    const stuck = await sql(`SELECT id FROM jobs WHERE project_id = $1 AND (
      (status = 'queued' AND created_at < now() - interval '15 seconds') OR
      (kind = 'quest_coach' AND status = 'running' AND provider_request_started_at IS NOT NULL
        AND (heartbeat_at IS NULL OR heartbeat_at < $2::timestamptz)
        AND (started_at IS NULL OR started_at < $2::timestamptz))
      ) ORDER BY seq DESC LIMIT 1`, [project.id, stale]);
    if (stuck[0]) await ctx.enqueue(stuck[0].id);
    const afterSeq = Number(url.searchParams.get('after')) || 0;
    const limit = Number(url.searchParams.get('limit')) || 100;
    const applyingIds = Array.isArray(active?.input_json?.queuedComments)
      ? active.input_json.queuedComments.map((c) => c.id) : [];
    const { entries, hasMore } = await listEntries(sql, project.id, { afterSeq, limit, applyingIds });
    const queued = await queuedComments(sql, project.id, { applyingIds });
    const activeStage = await resolveActiveStage(sql, project);
    return json(200, {
      entries, hasMore,
      stage: activeStage, activeStage, stageStates: stageStatesFor(activeStage),
      specRev: Number(project.spec_rev || 0),
      tally: {
        usedBytes, maxBytes: IMPORT_LIMITS.maxTotalBytes,
        remainingBytes: Math.max(0, IMPORT_LIMITS.maxTotalBytes - usedBytes),
        count: imports.length, maxImports: IMPORT_LIMITS.maxImports,
        remainingImports: Math.max(0, IMPORT_LIMITS.maxImports - imports.length),
      },
      assessmentState,
      contextManifest: packet?.manifest || null,
      estimate: await estimateView(project, packet),
      replyCosts: replyCostsView(project, packet, state, queued),
      activeJob: active ? { id: active.id, kind: active.kind, status: active.status } : null,
      queuedCount: queued.length,
      // Unresolved queued comments with honest status, so Spend/Build can surface exactly what
      // the next authorized build will apply or has deferred, before any money moves.
      queued: queued.map((c) => ({ id: c.id, seq: c.seq, stage: c.stage, body: c.body, queueStatus: c.queueStatus, queueReason: c.queueReason })),
      // The Build living post's plan artifact: the latest authorized plan (or discussed
      // proposal) from the thread, else the prospective artifact the next authorization
      // would freeze, rendered by the same renderer. One text, discussed and executed.
      buildPlan: await (async () => {
        const rows = await sql(`SELECT id, body, meta, spec_rev FROM thread_entries WHERE project_id = $1 AND stage = 'build'
          AND kind = 'revision' AND (meta->>'buildPlan' = 'true' OR meta->>'proposedPlan' = 'true') ORDER BY seq DESC LIMIT 1`, [project.id]);
        if (rows.length) return { text: rows[0].body, entryId: rows[0].id, proposed: Boolean(rows[0].meta?.proposedPlan), proposalSummary: rows[0].meta?.proposalSummary || null, specRev: Number(rows[0].spec_rev || 0) };
        try {
          return { text: renderBuildPlan({ spec: project.spec, specRev: project.spec_rev, tier: null,
            operation: project.current_version ? 'fix' : 'build', currentVersion: project.current_version || null,
            queuedIncluded: queued.map((c) => ({ seq: c.seq, stage: c.stage, body: c.body })),
            assessment: project.assessment || null, manifest: packet?.manifest || null }),
            entryId: null, proposed: false, specRev: Number(project.spec_rev || 0) };
        } catch { return null; }
      })(),
      budget: await budgetView(project, visitor),
      // Build progress beyond the Send screen (Track C): the active job and, for Best, the
      // engine's real recent events, so the thread at any stage (and after a reload) shows
      // what is happening. Fast builds have no event source; their honest progress is the
      // job status itself, never invented steps.
      progress: active ? {
        jobId: active.id, kind: active.kind, status: active.status,
        events: active.kind === 'agent_build'
          ? ((await ctx.engine.status(active.id).catch(() => null))?.events || []).slice(-20)
            .map((e) => ({ t: e.t, kind: e.kind, text: String(e.text || '').slice(0, 200) }))
          : [],
      } : null,
    });
  });

  on('POST', /^\/api\/projects\/([^/]+)\/thread\/comment$/, async (request, [id]) => {
    const visitor = await adult(request);
    const project = await ownProject(visitor, id);
    rate(request, 'thread-comment', 12);
    const body = await readJson(request, 8 * 1024);
    const message = typeof body.message === 'string' ? body.message.trim() : '';
    if (!message) fail(400, 'bad_request', 'Say something first.');
    if (message.length > 2000) fail(400, 'bad_request', 'Keep a comment under 2000 characters. For something longer, bring it in as an attachment instead.');
    // The composer names each draft with a client id and reuses it when a send is retried after a
    // network error, so a queued comment the server already stored lands once, not twice. A new
    // draft (a deliberate repeat of the same words) carries a new id and lands as its own entry.
    if (body.clientId !== undefined && (typeof body.clientId !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(body.clientId))) {
      fail(400, 'bad_request', 'That comment id does not look right. Refresh and try again.');
    }
    const dedupeKey = body.clientId ? `comment:${body.clientId}` : undefined;
    const active = await activeJob(project.id);
    // Stage locking: a comment lands only in the active stage. A named stage that is
    // completed or future is refused, never silently rerouted; an absent stage is the
    // active one.
    const stage = await resolveActiveStage(sql, project);
    if (body.stage !== undefined && body.stage !== stage) {
      fail(409, 'stage_locked', 'That stage is locked. Comment in the current stage; earlier stages stay as they are.', stageLockedExtra(stage));
    }
    privacyCheck(message);
    await ensureBackfill(sql, project);

    // Spend and Build comments are a conversation with the coding agent (Dec 11): the
    // reader's words are appended provisionally queued first (never forgotten, running job
    // never mutated), then a discuss job replies in-thread and its structured intent
    // decides whether the comment stays queued (a change) or is marked discussed and
    // leaves the queue (a question or an ambiguous musing),
    // grounded in the actual plan artifact, current version, queued comments and packet.
    // Discussion never triggers a build and never spends on one; a suggested change comes
    // back as a proposed plan revision that applies only on explicit authorization.
    // When a reply cannot run (discussion turn cap, person budget, resting switches), the
    // comment still queues and the note says plainly that no reply is coming yet.
    if (stage === 'spend' || stage === 'build') {
      const fixRequest = stage === 'build' && Boolean(project.current_version);
      const { entry, existing } = await d.stageWrite(project, [stage], (tx) => appendEntry(tx, {
        projectId: project.id, stage, kind: 'comment', author: 'you', body: message, at: nowIso(), dedupeKey,
        specRev: Number(project.spec_rev || 0),
        meta: { queued: true, ...(active ? { queuedForJobId: active.id } : {}), ...(fixRequest ? { fixRequest: true } : {}) },
      }));
      if (existing) {
        const state = (await queueStates(sql, project.id)).get(String(entry.id));
        const discussed = state?.status === 'discussed';
        return json(201, { entry: { ...entry, queueStatus: state?.status || 'queued', queued: !discussed },
          existing, queued: !discussed, action: discussed ? 'discussed' : 'queued', stage, fixRequest,
          note: discussed
            ? 'Already saved and discussed; a question is not queued for a build.'
            : 'Already saved in the thread; it stays queued for the next build.' });
      }
      const queuedOnly = (note) => json(201, { entry, existing, queued: true, action: 'queued', stage, fixRequest, note });
      if (await ctx.restReason()) {
        return queuedOnly('Saved and queued for the next build. Replies are resting right now, so no answer yet; nothing has been spent.');
      }
      const remaining = await ctx.ledger.personRemaining(visitor.id).catch(() => null);
      if (remaining !== null && remaining < DISCUSS_MAX()) {
        return queuedOnly('Saved and queued for the next build. Your budget for this browser does not cover a reply right now, so nothing was spent on one.');
      }
      const estimate = stage === 'spend' ? await (async () => {
        const est = await estimateView(project).catch(() => null);
        return { fastTypicalMicros: est?.fastTypicalMicros ?? null, fastFixTypicalMicros: est?.fastFixTypicalMicros ?? null,
          basis: est?.basis ?? null, bestTypicalMicros: AGENT.expectedMicros, bestMaxMicros: agentMaxMicros ?? AGENT.maxMicros,
          personRemainingMicros: remaining };
      })() : null;
      // Serialize admission through INSERT on one connection. The lock and reads must
      // be separate statements so a waiting transaction sees its predecessor's commit.
      const job = await sql.transaction(async (tx) => {
        await tx("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`discuss:${project.id}`]);
        // One reply at a time, but words are never refused: a comment posted while a reply is
        // being written queues like any other and is grounded into the next discussion/build.
        const activeDiscuss = (await tx(`SELECT id FROM jobs WHERE project_id = $1 AND kind = 'discuss'
          AND status IN ('queued', 'running') ORDER BY seq DESC LIMIT 1`, [project.id]))[0];
        if (activeDiscuss) {
          return queuedOnly('Saved and queued for the next build. I am still answering your last comment; this one is in the thread and the next build will address it.');
        }
        const [{ n: used }] = await tx("SELECT COUNT(*)::int AS n FROM jobs WHERE project_id = $1 AND kind = 'discuss'", [project.id]);
        if (used >= STAGE_LIMITS.discussTurns) {
          return queuedOnly('Saved and queued for the next build. That is the discussion limit here, so no reply this time; authorizing a build is what applies it.');
        }
        return createJob(project, visitor, request, { kind: 'discuss', key: `discuss:${entry.id}`,
          stage: 'send', input: { stage, message, entryId: entry.id, ...(estimate ? { estimate } : {}) } }, tx);
      });
      if (job instanceof Response) return job;
      if (!job.existing) await ctx.enqueue(job.id);
      return json(202, { entry, existing, queued: true, action: 'discuss', stage, fixRequest, jobId: job.id,
        note: active
          ? 'Saved. The running build keeps going exactly as approved; the reply below is discussion only and changes nothing about it. A question is just answered; a change stays queued for the next build.'
          : 'Saved. The reply is discussion only: nothing builds or spends on a build until you authorize it. A question is just answered and is not queued; a change stays queued for the next build.' });
    }
    if (stage === 'see') {
      const turn = await startQuestCoachTurn(project, visitor, request, message);
      return json(202, { jobId: turn.jobId, ...(turn.existing ? { existing: true } : {}), action: 'coach', stage: 'see' });
    }
    // Spec comments go to the Spec coach, whose reply can revise the plan as a new
    // revision entry. Same handler as POST /spec-turn.
    const turn = await d.startSpecTurn(project, visitor, request, message);
    return json(202, { jobId: turn.jobId, ...(turn.existing ? { existing: true } : {}), action: 'spec-coach', stage: 'spec' });
  });

  // Advance one stage: see -> spec -> spend. Sequential only; spend -> build happens by
  // authorizing a build, never here, and nothing moves backwards. Entering Spec seeds
  // the spec and posts the AI first response (established / assumptions / open
  // questions, built deterministically from the sidebar, assessment and spec);
  // entering Spend posts its first response with the engine-choice question. Both
  // entries dedupe, so a retried advance lands them once.
  on('POST', /^\/api\/projects\/([^/]+)\/thread\/advance$/, async (request, [id]) => {
    const visitor = await adult(request);
    let project = await ownProject(visitor, id);
    rate(request, 'thread-advance', 12);
    const body = await readJson(request, 4096);
    const to = body.to;
    if (!THREAD_STAGES.includes(to)) fail(400, 'bad_request', 'Advance to spec or spend.');
    const before = await resolveActiveStage(sql, project);
    if (to === 'spec' && before === 'see') project = await ensureSpecSeed(project);
    const result = await sql.transaction(async (tx) => {
      const fresh = (await tx('SELECT * FROM projects WHERE id = $1 FOR UPDATE', [project.id]))[0] || project;
      const activeStage = await resolveActiveStage(tx, fresh);
      const locked = (message) => fail(409, 'stage_locked', message, stageLockedExtra(activeStage));
      if (THREAD_STAGES.indexOf(to) !== THREAD_STAGES.indexOf(activeStage) + 1 || to === 'build') {
        locked('Stages advance one at a time, in order. Build starts when you authorize it in Spend.');
      }
      // Coach admission takes this same lock before INSERT. A delayed answer
      // must finish before its stage can become immutable.
      const pending = await tx(`SELECT 1 FROM jobs WHERE project_id = $1
        AND status IN ('queued', 'running') AND kind IN
        ('spec_turn', 'spec_revise', 'quest_coach', 'quest_extract', 'see_assist', 'search') LIMIT 1`, [project.id]);
      if (pending.length) fail(409, 'busy_project', 'Wait for the current reply to finish, then continue.');
      if (to === 'spec') {
        const state = coachState(fresh);
        const entries = await tx(`SELECT 1 FROM thread_entries WHERE project_id = $1
          AND COALESCE(meta->>'hidden', '') <> 'true' LIMIT 1`, [project.id]);
        const imports = await tx('SELECT 1 FROM imports WHERE project_id = $1 LIMIT 1', [project.id]);
        const hasContext = entries.length > 0 || imports.length > 0 || Boolean(fresh.spec)
          || (Array.isArray(fresh.see?.answers) && fresh.see.answers.some((a) => String(a).trim()))
          || state.messages.length > 0 || state.confirmed.length > 0 || state.done;
        if (!hasContext) locked('Say a little about the gift first, or bring something in, then move to the plan.');
      }
      if (to === 'spend' && !(fresh.spec && specComplete(fresh.spec))) {
        locked('The plan is missing something. Fill in every part first, then move to Spend.');
      }
      // A stage-mutating job still running (assessment, coach turn, extraction,
      // revise, search) would land its write in a stage that just locked
      // (redteam B5). Advance waits for it; the job's own landing guard is the
      // backstop if one starts after this check.
      const mutating = await tx(`SELECT kind FROM jobs WHERE project_id = $1 AND status IN ('queued', 'running')
        AND kind IN ('import_assess', 'import_vision', 'quest_coach', 'quest_extract', 'see_assist', 'spec_turn', 'spec_revise', 'search') LIMIT 1`, [project.id]);
      if (mutating.length) fail(409, 'busy_project', 'Something is still being read or written for this stage. Wait for it to finish, then move on.', { jobKind: mutating[0].kind });
      await tx('UPDATE projects SET active_stage = $2, updated_at = $3::timestamptz WHERE id = $1',
        [project.id, to, nowIso()]);
      await ensureBackfill(tx, fresh);
      const sections = firstResponseSections(fresh);
      let entry = null;
      if (to === 'spec') {
        const title = fresh.spec?.title ? `: ${fresh.spec.title}` : '';
        entry = (await appendEntry(tx, {
          projectId: project.id, stage: 'spec', kind: 'post', author: 'ai', at: nowIso(),
          body: `Here's the plan as I understand it so far${title}. Tell me what I got wrong, and we'll shape it together before any money is spent.`,
          specRev: Number(fresh.spec_rev || 0), dedupeKey: 'stage:spec:first-response',
          meta: { sections, firstResponse: true, stageEntry: true },
        })).entry;
      } else if (to === 'spend') {
        const spendSections = { ...sections,
          openQuestions: ['Fast or Best: which engine should build it?',
            ...sections.openQuestions.filter((q) => !/Fast or Best/.test(q))].slice(0, 8) };
        entry = (await appendEntry(tx, {
          projectId: project.id, stage: 'spend', kind: 'post', author: 'ai', at: nowIso(),
          body: 'The plan is ready to price. Fast is one quick try; Best is the agent engine with more room to work. Nothing spends until you authorize a build. Which engine do you want?',
          specRev: Number(fresh.spec_rev || 0), dedupeKey: 'stage:spend:first-response',
          meta: { sections: spendSections, firstResponse: true, stageEntry: true },
        })).entry;
      }
      return { activeStage: to, stageStates: stageStatesFor(to), entry };
    });
    return json(200, result);
  });

  // ------------------------------------------------------------------ Send page and the budget view (sections 6, 7)

  async function turnsOf(projectId) {
    const rows = await sql(`SELECT j.id, j.kind, j.tier, j.status, j.result_json, j.input_json, j.budget_micros, a.budget_micros AS approved_budget, a.max_micros, a.operation
      FROM jobs j LEFT JOIN approvals a ON a.id = j.approval_id WHERE j.project_id = $1 AND j.kind IN ${SEND_KINDS} ORDER BY j.seq`, [projectId]);
    const used = await jobsSpend(sql, rows.map((r) => r.id));
    const charged = await jobsSpend(sql, rows.map((r) => r.id), { payer: 'reader' });
    return rows.map((r, i) => {
      const budget = r.approved_budget ?? r.budget_micros ?? r.max_micros;
      const turn = { n: i + 1, jobId: r.id, tier: r.tier, operation: r.operation || (r.kind === 'fix' || r.input_json?.report ? 'fix' : 'build'),
        budgetMicros: budget === null || budget === undefined ? null : Number(budget),
        usedMicros: used.get(String(r.id))?.usedMicros || 0,
        settledMicros: used.get(String(r.id))?.settledMicros || 0,
        pendingMicros: used.get(String(r.id))?.pendingMicros || 0,
        // CONTRACT v5: what this turn actually cost the reader (usedMicros also has the site-paid safety check).
        chargedMicros: charged.get(String(r.id))?.usedMicros || 0,
        tokens: used.get(String(r.id))?.tokens ?? null,
        tokensComplete: used.get(String(r.id))?.tokensComplete ?? false,
        approximate: used.get(String(r.id))?.approximate ?? false, status: r.status };
      if (r.result_json?.version) turn.version = Number(r.result_json.version);
      return turn;
    });
  }
  // Spend estimate context (Track C): the typical figure is grounded in this project's actual
  // plan + context packet (attachments and queued comments included), not a flat 4 KB guess.
  // It stays an estimate, labeled with its basis; the approved maximum is unchanged.
  async function estimateView(project, packet = undefined) {
    const pkt = packet === undefined
      ? await loadContextPacket(sql, project, 12 * 1024).catch(() => null) : packet;
    const specBytes = project.spec ? Buffer.byteLength(JSON.stringify(project.spec)) : 0;
    const packetBytes = pkt?.manifest?.bytes || 0;
    const inputBytes = Math.min(limitFor('build', 'fast').maxInputBytes, specBytes + packetBytes + 2000);
    return {
      inputBytes, specBytes, packetBytes,
      fastTypicalMicros: expectedMicros({ call: 'build', tier: 'fast', inputBytes }),
      fastFixTypicalMicros: expectedMicros({ call: 'fix', tier: 'fast', inputBytes }),
      basis: 'your plan plus the context packet from what you brought in',
    };
  }
  const tiersView = async (project) => {
    const estimate = await estimateView(project);
    return {
      fast: { minMicros: TURN_BUDGET.fast.minMicros('build'), maxMicros: TURN_BUDGET.fast.maxMicros, typicalMicros: estimate.fastTypicalMicros, minFixMicros: TURN_BUDGET.fast.minMicros('fix') },
      best: { minMicros: TURN_BUDGET.best.minMicros(), maxMicros: d.agentMaxMicros, typicalMicros: Math.min(AGENT.expectedMicros, d.agentMaxMicros) },
      estimate,
    };
  };

  on('GET', /^\/api\/projects\/([^/]+)\/send$/, async (request, [id]) => {
    const visitor = await adult(request);
    const project = await ownProject(visitor, id);
    const turns = await turnsOf(project.id);
    return json(200, {
      turns, spentMicros: await stageUsed(sql, project.id, 'send'),
      charged: await chargedOf(project.id),
      person: { capMicros: ctx.ledger.caps.person ?? CAPS.person, remainingMicros: await ctx.ledger.personRemaining(visitor.id) },
      prep: await prepOf(project.id),
      tiers: await tiersView(project), maxTurns: STAGE_LIMITS.sendTurns, resting: Boolean(await ctx.restReason()),
      queued: (await queuedComments(sql, project.id)).map((c) => ({ id: c.id, seq: c.seq, stage: c.stage, body: c.body, queueStatus: c.queueStatus, queueReason: c.queueReason })),
    });
  });

  on('GET', /^\/api\/projects\/([^/]+)\/budget$/, async (request, [id]) => {
    const visitor = await adult(request);
    const project = await ownProject(visitor, id);
    return json(200, await budgetView(project, visitor));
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
    questView, seeFile, importsOf, searches, turnsOf, stageBlock, refuseOverStage, refuseBusy, countJobs, prepOf, autoAssess, startQuestCoachTurn, estimateView, requireStage, budgetView, ensureSpecSeed,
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

