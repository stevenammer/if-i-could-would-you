// The background job runner: builds, fixes, spec turns and moderation rechecks all use it (plan 6.10, 6.21 round 9).
// Interview Coach's model_jobs shape: start once, the job row is authoritative, retryable error codes.
// The worker gets only a job id; provider, model, spec, owner, max tokens and reserve all come from the job row.
import { createHash } from 'node:crypto';
import { reserveMicros, usageMicros, limitFor, CAPS, SEARCH_MICROS, stageCap, STAGE_LIMITS } from './caps.mjs';
import { classifyProviderError } from './errors.mjs';
import { ladderFor } from './providers/index.mjs';
import { ProviderError } from './providers/errors.mjs';
import { validateGift } from './validator.mjs';
import { prepareRawDocument } from './inject.mjs';
import { buildRequest, fixRequest, coachRequest, moderationRequest, specModerationRequest, extractHtml, SPEC_DRAFT_SCHEMA } from './prompts.mjs';
import { bundleMetaCsp } from './inject.mjs';
import { extOf } from './engine/bundle.mjs';
import { killSwitchOn } from './engine/incidents.mjs';
import { normalizeSpec } from './spec.mjs';
import { seeAssistRequest, specReviseRequest } from './prompts.mjs';
import { stageUsed, stageOfKind, validAssist, validRevise } from './stages.mjs';
import { validateQuest, deriveQuest, safetyStop, nextQuestion as nextQuestionFn } from './quest.mjs';
import { createSearchProvider, cleanResults, searchRecord } from './search.mjs';
import { MESSAGES } from './messages.mjs';
import { importAssessRequest, importVisionRequest } from './prompts.mjs';
import { validAssessment, autofillQuest, specFromText } from './imports.mjs';
import { questCoachRequest, questExtractRequest } from './prompts.mjs';
import { validQuestCoachReply, validQuestExtract } from './stages.mjs';
import { coachState, applyTurn, applyExtract, areaLabel } from './coach.mjs';

const TERMINAL = new Set(['done', 'failed', 'blocked', 'safety_rule', 'check_pending', 'resting']);
const sha256 = (s) => createHash('sha256').update(s).digest('hex');

class JobStop extends Error {
  constructor(status, code, message, result = null) { super(message); this.status = status; this.code = code; this.result = result; }
}
class Cancelled extends Error {}

export async function loadJob(sql, jobId) {
  const rows = await sql('SELECT * FROM jobs WHERE id = $1', [jobId]);
  return rows[0] || null;
}

export async function finishJob(ctx, job, status, { code = null, message = null, result = null } = {}) {
  const rows = await ctx.sql(`UPDATE jobs SET status = $2, error_code = $3, message = $4, result_json = $5::jsonb, finished_at = $6::timestamptz
    WHERE id = $1 AND status IN ('queued', 'running') AND attempts = $7 RETURNING id`,
  [job.id, status, code, message, result ? JSON.stringify(result) : null, ctx.clock.now().toISOString(), job.attempts]);
  return rows.length > 0;
}

// Settles every reservation of this job that's still pending. Started ones settle at the reserve; unstarted release.
async function settleLeftovers(ctx, job) {
  const rows = await ctx.sql("SELECT idempotency_key FROM reservations WHERE idempotency_key LIKE $1 AND state = 'reserved'", [`job:${job.id}:%`]);
  for (const row of rows) await ctx.ledger.release(row.idempotency_key);
}

export async function runJob(ctx, jobId) {
  let job = await loadJob(ctx.sql, jobId);
  if (!job) return { ran: false, reason: 'missing' };
  if (TERMINAL.has(job.status)) return { ran: false, reason: 'finished' };
  // CONTRACT_HOSTING section 1: with ENGINE_REMOTE=1 a Best job (an agent build or the Best fix it spawns, both
  // agent_build) is only ever run by the engine worker. Nothing here claims, touches or charges it.
  if (job.kind === 'agent_build' && ctx.engineRemote) return { ran: false, reason: 'remote' };
  const at = ctx.clock.now();

  // A repeat run after the provider request started never calls the model again (round 8, round 10): it settles at the
  // reserve and marks the job failed-uncertain, a free recovery for the reader.
  // An agent build is driven through the engine, which resumes its own run: a repeat worker call while the job's
  // heartbeat is fresh is busy; a stale one picks the same engine run back up (no new spec check once the run exists).
  if (job.kind === 'agent_build' && job.provider_request_started_at) {
    const fresh = job.status === 'running' && job.heartbeat_at && new Date(job.heartbeat_at).getTime() > at.getTime() - 60_000;
    if (fresh) return { ran: false, reason: 'busy' };
    // The heartbeat test is part of the UPDATE, so two workers that both saw a stale heartbeat can't both claim it.
    const claimed = await ctx.sql(`UPDATE jobs SET status = 'running', attempts = attempts + 1, heartbeat_at = $2::timestamptz
      WHERE id = $1 AND (status = 'queued' OR (status = 'running' AND (heartbeat_at IS NULL OR heartbeat_at < $3::timestamptz))) RETURNING *`,
    [job.id, at.toISOString(), new Date(at.getTime() - 60_000).toISOString()]);
    if (!claimed.length) return { ran: false, reason: 'busy' };
    job = claimed[0];
    ctx.onClaim?.(job);
    // The kill switch can trip after the worker's claimBlocker ran and before this claim landed: the candidate
    // query and the claim are separate statements, and neither claim UPDATE carries a kill condition. Recheck
    // the switch here, before runAgentBuild spends anything: a job resumed into a tripped switch fails as a
    // tripwire instead of moderating its spec a second time.
    if (await killSwitchOn(ctx.sql)) {
      await settleLeftovers(ctx, job);
      await finishJob(ctx, job, 'failed', { code: 'tripwire', message: MESSAGES.tripwire });
      return { ran: true, status: 'failed' };
    }
    try { await runAgentBuild(ctx, job); } catch (error) {
      if (error instanceof Cancelled) { await settleLeftovers(ctx, job); return { ran: true, cancelled: true }; }
      await settleLeftovers(ctx, job);
      if (error instanceof JobStop) { await finishJob(ctx, job, error.status, { code: error.code, message: error.message, result: error.result }); return { ran: true, status: error.status }; }
      await finishJob(ctx, job, 'failed', { code: 'internal', message: MESSAGES.failed });
      return { ran: true, status: 'failed' };
    }
    return { ran: true };
  }
  if (job.provider_request_started_at) {
    await ctx.sql('UPDATE jobs SET attempts = attempts + 1 WHERE id = $1', [job.id]);
    job = await loadJob(ctx.sql, jobId);
    await settleLeftovers(ctx, job);
    await finishJob(ctx, job, 'failed', { code: 'uncertain', message: MESSAGES.uncertain });
    return { ran: false, reason: 'uncertain' };
  }
  // Claim: queued, or running with a stale heartbeat (a worker died before it reached the provider).
  const stale = new Date(at.getTime() - 60_000).toISOString();
  const claimed = await ctx.sql(`UPDATE jobs SET status = 'running', attempts = attempts + 1, started_at = COALESCE(started_at, $2::timestamptz),
    heartbeat_at = $2::timestamptz WHERE id = $1 AND provider_request_started_at IS NULL
    AND (status = 'queued' OR (status = 'running' AND (heartbeat_at IS NULL OR heartbeat_at < $3::timestamptz))) RETURNING *`,
  [job.id, at.toISOString(), stale]);
  if (!claimed.length) return { ran: false, reason: 'busy' };
  job = claimed[0];
  ctx.onClaim?.(job);
  // Same recheck as the resume claim above, for the same reason: the switch can trip between the worker's
  // candidate query and this claim, and the first thing runAgentBuild does with a fresh Best job is moderate
  // its spec, which reserves and settles real money. The engine's own start check catches the same trip one
  // step later, after that moderation has already settled. Only Best jobs are gated here: the switch exists
  // for builds, and the app's routes already refuse new work of every kind while it is on.
  if (job.kind === 'agent_build' && (await killSwitchOn(ctx.sql))) {
    await finishJob(ctx, job, 'failed', { code: 'tripwire', message: MESSAGES.tripwire });
    return { ran: true, status: 'failed' };
  }

  try {
    await guard(ctx, job);
    if (job.kind === 'spec_turn') await runSpecTurn(ctx, job);
    else if (job.kind === 'search') await runSearch(ctx, job);
    else if (job.kind === 'see_assist') await runSeeAssist(ctx, job);
    else if (job.kind === 'spec_revise') await runSpecRevise(ctx, job);
    else if (job.kind === 'quest_coach') await runQuestCoach(ctx, job);
    else if (job.kind === 'quest_extract') await runQuestExtract(ctx, job);
    else if (job.kind === 'import_assess') await runImportAssess(ctx, job);
    else if (job.kind === 'import_vision') await runImportVision(ctx, job);
    else if (job.kind === 'recheck') await runRecheck(ctx, job);
    else if (job.kind === 'agent_build') await runAgentBuild(ctx, job);
    else await runBuild(ctx, job);
  } catch (error) {
    if (error instanceof Cancelled) {
      await settleLeftovers(ctx, job);
      return { ran: true, cancelled: true };
    }
    if (error instanceof JobStop) {
      await settleLeftovers(ctx, job);
      await finishJob(ctx, job, error.status, { code: error.code, message: error.message, result: error.result });
      return { ran: true, status: error.status };
    }
    await settleLeftovers(ctx, job);
    await finishJob(ctx, job, 'failed', { code: 'internal', message: MESSAGES.failed });
    ctx.log?.('job error', job.id, error?.message);
    return { ran: true, status: 'failed' };
  }
  return { ran: true };
}

// Stale-job guard (round 10 #12): the project must still exist on the same revision, the job must still be ours,
// and the visitor must not have been marked under 18.
async function guard(ctx, job) {
  const rows = await ctx.sql(`SELECT p.id, p.spec_rev, v.under18, j.status, j.attempts FROM jobs j
    JOIN projects p ON p.id = j.project_id JOIN visitors v ON v.id = j.visitor_id WHERE j.id = $1`, [job.id]);
  const row = rows[0];
  if (!row) throw new Cancelled('gone');
  if (row.under18) {
    // The engine worker's role can't delete projects; the app deleted them when the visitor said they're under 18.
    if (!ctx.engineWorker) await ctx.sql('DELETE FROM projects WHERE visitor_id = $1', [job.visitor_id]);
    throw new Cancelled('under18');
  }
  if (row.status !== 'running' || Number(row.attempts) !== Number(job.attempts)) throw new Cancelled('superseded');
  if ((job.kind === 'build' || job.kind === 'agent_build') && job.spec_rev !== null && Number(row.spec_rev) !== Number(job.spec_rev)) {
    throw new JobStop('failed', 'spec_changed', MESSAGES.specChanged);
  }
  await ctx.sql('UPDATE jobs SET heartbeat_at = $2::timestamptz WHERE id = $1', [job.id, ctx.clock.now().toISOString()]);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// CONTRACT v4: before every reservation (retries included), the job's stage cap, then a Send turn's own budget. Both
// refuse before anything is reserved or sent. The ledger's own caps still decide last, in reserve().
async function checkStageAndTurn(ctx, job, call, micros) {
  const stage = job.stage || stageOfKind(job.kind);
  if (stage === 'see' || stage === 'spec') {
    const cap = stageCap(stage, ctx.env || {});
    if ((await stageUsed(ctx.sql, job.project_id, stage)) + micros > cap) throw new JobStop('failed', 'stage_cap', stage === 'see' ? MESSAGES.stageCapSee : MESSAGES.stageCapSpec);
  }
  // A Fast turn with a reader-set budget: every call but moderation counts (moderation keeps its v2/v3 payer).
  if (job.budget_micros !== null && job.budget_micros !== undefined && call !== 'moderation' && (job.kind === 'build' || job.kind === 'fix')) {
    if ((job._turnUsed || 0) + micros > Number(job.budget_micros)) throw new JobStop('failed', 'turn_budget', MESSAGES.turnBudget);
  }
}

// One provider call on one rung, with its own reservation. Returns a result or { error, status, message }.
// A search passes its own provider and a flat amount (fixedMicros); everything else reserves by the price table.
export async function callOnce(ctx, job, { call, tier, payer, rung, request, inputBytes, fixedMicros = null, provider = null }) {
  const micros = fixedMicros ?? reserveMicros({ call, tier, inputBytes, price: rung.price });
  const counted = (amount) => { if (call !== 'moderation') job._turnUsed = (job._turnUsed || 0) + amount; };
  // Reserve, then start. If the reservation expired before it could start (a late worker), its room may already be
  // someone else's: the ledger refuses the start, nothing is sent or charged, and the call reserves again under the
  // caps once. A second late start fails the job plainly, with nothing charged for either attempt.
  let key = null;
  for (let attempt = 0; attempt < 2 && !key; attempt++) {
    await checkStageAndTurn(ctx, job, call, micros);
    const n = (job._calls = (job._calls || 0) + 1);
    const tryKey = `job:${job.id}:${job.attempts}:${n}`;
    const reserved = await ctx.ledger.reserve({ key: tryKey, visitorId: job.visitor_id, netHash: job.net_hash, micros, payer });
    if (!reserved.ok) {
      if (reserved.reason === 'total' || reserved.reason === 'day') throw new JobStop('resting', `cap_${reserved.reason}`, MESSAGES.resting);
      throw new JobStop('failed', 'budget', MESSAGES.budgetUsedUp);
    }
    await guard(ctx, job);
    if (await ctx.ledger.markStarted(tryKey)) key = tryKey;
    else await ctx.ledger.release(tryKey); // a no-op once it has expired; gives the room back if it hadn't been swept yet
  }
  if (!key) throw new JobStop('failed', 'late_start', MESSAGES.lateStart);
  const startedAt = ctx.clock.now().toISOString();
  await ctx.sql('UPDATE jobs SET provider_request_started_at = COALESCE(provider_request_started_at, $2::timestamptz) WHERE id = $1', [job.id, startedAt]);
  const limit = limitFor(call, tier);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), limit.timeoutMs);
  let result;
  try {
    result = await Promise.race([
      (provider || ctx.providers[rung.rung]).call({ ...request, call, tier, rung: rung.rung, model: rung.model, maxOutputTokens: limit.maxOutputTokens, timeoutMs: limit.timeoutMs, signal: controller.signal }),
      new Promise((_, reject) => controller.signal.addEventListener('abort', () => reject(new ProviderError(0, 'timeout')), { once: true })),
    ]);
  } catch (error) {
    clearTimeout(timer);
    const status = error instanceof ProviderError ? error.status : 0;
    // 6.6, 6.22 item 6: once the request was sent, any error settles at the full reserve (never released to zero).
    // Only a request that provably never left (no credentials configured) settles at 0.
    if (error instanceof ProviderError && error.sent === false) await ctx.ledger.settle(key, 0);
    else { await ctx.ledger.settle(key, micros); counted(micros); }
    const message = String(error?.message || '');
    return { error: status === 0 ? 'timeout' : classifyProviderError({ status, message, provider: rung.rung }), status, message };
  }
  clearTimeout(timer);
  const hasUsage = result.usage && (result.usage.promptTokenCount || result.usage.candidatesTokenCount);
  const actual = hasUsage ? Math.min(micros, usageMicros(result.usage, rung.price)) : micros;
  await ctx.ledger.settle(key, actual);
  counted(actual);
  job._spent = (job._spent || 0) + actual;
  return { ...result, rung: rung.rung };
}

// Walks the ladder: busy and retry stay on the rung (2 retries, backoff); next_rung moves down; rest stops.
export async function callLadder(ctx, job, { call, tier, payer, request, inputBytes, approved = null }) {
  let rungs = ladderFor(call, tier);
  // An approval names a provider and a maximum deduction; that rung goes first.
  if (approved) rungs = [...rungs.filter((r) => r.rung === approved.provider), ...rungs.filter((r) => r.rung !== approved.provider)];
  let last = null;
  for (let i = 0; i < rungs.length; i++) {
    const rung = rungs[i];
    // 6.22 item 11: falling back to a rung that changes the provider or raises the max deduction pauses the build and
    // asks the reader to approve again. Nothing is reserved for the new rung until they do.
    if (approved && i > 0) {
      const maxMicros = reserveMicros({ call, tier, inputBytes: limitFor(call, tier).maxInputBytes, price: rung.price });
      if (rung.rung !== approved.provider || maxMicros > approved.maxMicros) {
        throw new JobStop('failed', 'reapprove', MESSAGES.reapprove, { provider: rung.rung, maxMicros });
      }
    }
    for (let attempt = 0; attempt < 3; attempt++) {
      const result = await callOnce(ctx, job, { call, tier, payer, rung, request, inputBytes });
      if (!result.error) return result;
      last = result;
      if (result.error === 'busy' || result.error === 'retry') {
        if (attempt < 2) { await sleep(ctx.backoffMs * (attempt + 1)); continue; }
        break; // give up on this rung's transient errors; the job reports busy/failed
      }
      if (result.error === 'timeout') throw new JobStop('failed', 'timeout', MESSAGES.timeout);
      if (result.error === 'blocked') return { kind: 'block_output', text: '', rung: rung.rung };
      if (result.error === 'rest') { ctx.markResting?.('quota'); throw new JobStop('resting', 'quota', MESSAGES.resting); }
      break; // next_rung or ops_access: try the next rung
    }
    if (last && (last.error === 'busy' || last.error === 'retry')) break;
  }
  if (!last) throw new JobStop('failed', 'internal', MESSAGES.failed);
  if (last.error === 'busy') throw new JobStop('failed', 'busy', MESSAGES.busy);
  if (last.error === 'retry') throw new JobStop('failed', 'unavailable', MESSAGES.unavailable);
  if (last.error === 'ops_access') throw new JobStop('failed', 'ops_access', MESSAGES.opsAccess);
  // Every rung said no (403s): rest only now (round 10 #4).
  ctx.markResting?.('providers');
  throw new JobStop('resting', 'providers_out', MESSAGES.resting);
}

async function useFreeRecovery(ctx, job) {
  const rows = await ctx.sql(`UPDATE visitors SET free_recoveries_used = free_recoveries_used + 1
    WHERE id = $1 AND free_recoveries_used < $2 RETURNING free_recoveries_used`, [job.visitor_id, ctx.caps.freeRecoveries ?? CAPS.freeRecoveries]);
  return rows.length > 0;
}

async function moderate(ctx, job, spec, html, request = moderationRequest(spec, html)) {
  const inputBytes = Buffer.byteLength(request.system + request.user);
  try {
    const result = await callLadder(ctx, job, { call: 'moderation', tier: 'fast', payer: 'site', request: { ...request, json: true, spec }, inputBytes: Math.min(inputBytes, 96 * 1024) });
    if (result.kind !== 'ok') return 'pending';
    let json = result.json;
    if (!json && result.text) { try { json = JSON.parse(result.text); } catch { json = null; } }
    if (!json || typeof json !== 'object') return 'pending';
    if (['allowed', 'hosting_restricted', 'prohibited'].includes(json.verdict)) return json.verdict;
    if (typeof json.safe === 'boolean') return json.safe ? 'allowed' : 'hosting_restricted';
    return 'pending'; // a failed or unreadable check is never approval
  } catch (error) {
    if (error instanceof JobStop && error.status === 'resting') return 'pending';
    if (error instanceof JobStop) return 'pending';
    throw error;
  }
}

async function runBuild(ctx, job) {
  const input = job.input_json || {};
  const spec = input.spec;
  const behaviorIds = (spec.behaviors || []).map((b) => b.id);
  const call = job.kind === 'fix' ? 'fix' : 'build';
  const payer = input.payer === 'site' ? 'site' : 'reader';
  let previous = null;
  if (job.kind === 'fix') {
    const rows = await ctx.sql('SELECT html FROM versions WHERE project_id = $1 AND n = $2', [job.project_id, input.sourceVersion]);
    if (!rows.length) throw new JobStop('failed', 'no_version', MESSAGES.failed);
    previous = rows[0].html;
  }
  const makeRequest = (extra) => (job.kind === 'fix'
    ? fixRequest(spec, previous, { ...input.report, freshStart: input.freshStart, ...extra })
    : buildRequest(spec, extra));
  const sizeOf = (r) => Math.min(Buffer.byteLength(r.system + r.user), limitFor(call, job.tier).maxInputBytes);
  let approved = null;
  if (job.approval_id) {
    const rows = await ctx.sql('SELECT provider, max_micros FROM approvals WHERE id = $1', [job.approval_id]);
    if (rows.length) approved = { provider: rows[0].provider, maxMicros: Number(rows[0].max_micros) };
  }

  let request = makeRequest({});
  let result = await callLadder(ctx, job, { call, tier: job.tier, payer, request: { ...request, spec }, inputBytes: sizeOf(request), approved });
  let retriedOutput = false;
  let regenerated = false;
  for (;;) {
    if (result.kind === 'block_prompt' || result.kind === 'block_output') throw new JobStop('blocked', result.kind, MESSAGES.blocked);
    if (result.kind === 'recitation' || result.kind === 'max_tokens') {
      if (retriedOutput) throw new JobStop(result.kind === 'recitation' ? 'blocked' : 'failed', result.kind, result.kind === 'recitation' ? MESSAGES.blocked : MESSAGES.tooLong);
      retriedOutput = true;
      if (!(await useFreeRecovery(ctx, job))) throw new JobStop('failed', 'recoveries_used_up', MESSAGES.usedUp);
      request = makeRequest({ recitation: result.kind === 'recitation' });
      result = await callLadder(ctx, job, { call, tier: job.tier, payer: 'site', request: { ...request, spec }, inputBytes: sizeOf(request), approved });
      continue;
    }
    const checked = validateGift(extractHtml(result.text), { behaviorIds });
    if (checked.ok) { await commitVersion(ctx, job, spec, checked, result); return; }
    if (regenerated) throw new JobStop('safety_rule', 'safety_rule', MESSAGES.safetyRule);
    // One automatic regeneration with the violations named, free to the reader (counts toward 3 free recoveries).
    if (!(await useFreeRecovery(ctx, job))) throw new JobStop('failed', 'recoveries_used_up', MESSAGES.usedUp);
    regenerated = true;
    request = makeRequest({ violations: checked.violations.slice(0, 12) });
    result = await callLadder(ctx, job, { call, tier: job.tier, payer: 'site', request: { ...request, spec }, inputBytes: sizeOf(request), approved });
  }
}

async function commitVersion(ctx, job, spec, checked, result) {
  const raw = prepareRawDocument(checked.html);
  const verdict = await moderate(ctx, job, spec, checked.html);
  if (verdict === 'prohibited') throw new JobStop('blocked', 'prohibited', MESSAGES.blocked);
  await guard(ctx, job);
  const id = ctx.uuid();
  const now = ctx.clock.now().toISOString();
  await ctx.sql.transaction(async (tx) => {
    const max = await tx('SELECT COALESCE(MAX(n), 0) AS n FROM versions WHERE project_id = $1', [job.project_id]);
    const n = Math.max(Number(max[0].n) + 1, Number(job.target_version) || 1);
    await tx(`INSERT INTO versions (id, project_id, n, html, raw, summary, cost_micros, validator_result, moderation, checksum, created_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11::timestamptz)`,
    [id, job.project_id, n, checked.html, raw, job.kind === 'fix' ? 'fix' : 'build', job._spent || 0, JSON.stringify({ ok: true }), verdict, sha256(raw), now]);
    await tx('SELECT i7_set_current_version($1, $2, $3::timestamptz)', [job.project_id, n, now]); // migration 006
    job._version = n;
  });
  if (verdict === 'pending') await finishJob(ctx, job, 'check_pending', { code: 'check_pending', message: MESSAGES.checkPending, result: { version: job._version } });
  else await finishJob(ctx, job, 'done', { result: { version: job._version, moderation: verdict } });
  await ctx.event?.('version', job.project_id);
}

async function runRecheck(ctx, job) {
  const rows = await ctx.sql('SELECT v.id, v.html, v.files, p.spec FROM versions v JOIN projects p ON p.id = v.project_id WHERE v.project_id = $1 AND v.n = p.current_version', [job.project_id]);
  if (!rows.length) throw new JobStop('failed', 'no_version', MESSAGES.failed);
  const text = rows[0].files ? bundleText(await ctx.sql('SELECT path, content FROM version_files WHERE version_id = $1 ORDER BY path', [rows[0].id])) : rows[0].html;
  const verdict = await moderate(ctx, job, rows[0].spec, text);
  await guard(ctx, job);
  if (verdict === 'pending') throw new JobStop('check_pending', 'check_pending', MESSAGES.checkPending);
  await ctx.sql('UPDATE versions SET moderation = $2 WHERE id = $1', [rows[0].id, verdict]);
  if (verdict === 'prohibited') throw new JobStop('blocked', 'prohibited', MESSAGES.blocked);
  await finishJob(ctx, job, 'done', { result: { moderation: verdict } });
}

function validCoachReply(json) {
  if (!json || typeof json !== 'object' || typeof json.coach_message !== 'string') return null;
  if (!['questions', 'takes', 'spec_ready'].includes(json.phase)) return null;
  const reply = {
    coach_message: json.coach_message.slice(0, 2000), phase: json.phase,
    questions: Array.isArray(json.questions) ? json.questions.filter((q) => typeof q === 'string').slice(0, 4).map((q) => q.slice(0, 300)) : [],
    takes: Array.isArray(json.takes) ? json.takes.filter((t) => t && typeof t.name === 'string').slice(0, 3).map((t) => ({ name: t.name.slice(0, 120), summary: String(t.summary || '').slice(0, 400) })) : [],
  };
  if (json.phase === 'spec_ready' && json.spec_draft) reply.spec_draft = normalizeSpec(json.spec_draft);
  return reply;
}

async function runSpecTurn(ctx, job) {
  const rows = await ctx.sql('SELECT * FROM projects WHERE id = $1', [job.project_id]);
  const project = rows[0];
  const message = job.input_json.message;
  const request = coachRequest({ ...project, coach_turns: job.input_json.turn }, message);
  const turn = Number(job.input_json.turn) || 1;
  const schema = turn >= 3 ? SPEC_DRAFT_SCHEMA : undefined;
  const inputBytes = Math.min(Buffer.byteLength(request.system + request.user), 24 * 1024);
  const result = await callLadder(ctx, job, { call: 'spec_turn', tier: 'fast', payer: 'reader', request: { ...request, json: true, schema, turn }, inputBytes });
  if (result.kind === 'block_prompt' || result.kind === 'block_output' || result.kind === 'recitation') throw new JobStop('blocked', result.kind, MESSAGES.blockedCoach);
  if (result.kind === 'max_tokens') throw new JobStop('failed', 'max_tokens', MESSAGES.tooLong);
  let json = result.json;
  if (!json && result.text) { try { json = JSON.parse(result.text); } catch { json = null; } }
  const reply = validCoachReply(json);
  if (!reply) throw new JobStop('failed', 'invalid_output', MESSAGES.coachConfused);
  await guard(ctx, job);
  const now = ctx.clock.now().toISOString();
  await ctx.sql.transaction(async (tx) => {
    await tx(`UPDATE projects SET coach = coach || $2::jsonb, updated_at = $3::timestamptz WHERE id = $1`,
      [job.project_id, JSON.stringify([{ role: 'coach', text: reply.coach_message, phase: reply.phase, questions: reply.questions, takes: reply.takes, at: now }]), now]);
    if (reply.spec_draft) await tx('UPDATE projects SET spec = $2::jsonb, spec_rev = spec_rev + 1 WHERE id = $1', [job.project_id, JSON.stringify(reply.spec_draft)]);
  });
  await finishJob(ctx, job, 'done', { result: { phase: reply.phase } });
}

// ------------------------------------------------------------------ Best: the agent engine (CONTRACT v3)

// Everything a reader could see in a bundle, as text for the output check (images are left out).
function bundleText(files) {
  const parts = [];
  for (const f of files) {
    if (!['.html', '.css', '.js', '.mjs', '.json', '.svg', '.txt', '.md'].includes(extOf(f.path))) continue;
    parts.push(`--- ${f.path}\n${Buffer.from(f.content).toString('utf8')}`);
  }
  return parts.join('\n').slice(0, 64 * 1024);
}

const AGENT_ERRORS = {
  tripwire: ['failed', 'tripwire', 'tripwire'],
  cap_reached: ['failed', 'cap_reached', 'capReached'],
  validator: ['failed', 'validator', 'bundleSafetyRule'],
  timeout: ['failed', 'timeout', 'agentTimeout'],
  kill_switch: ['failed', 'tripwire', 'tripwire'],
};

async function runAgentBuild(ctx, job) {
  const engine = ctx.engine;
  if (!engine) throw new JobStop('failed', 'engine_unavailable', MESSAGES.agentFailed);
  const input = job.input_json || {};
  const spec = input.spec;
  let approved = null;
  if (job.approval_id) {
    const rows = await ctx.sql('SELECT spec_hash, max_micros FROM approvals WHERE id = $1', [job.approval_id]);
    if (rows.length) approved = rows[0];
  }
  if (!approved) throw new JobStop('failed', 'approval_required', MESSAGES.failed);

  // 1. Spec moderation, before any build money is spent. A failed or unavailable check is never approval.
  const existing = await engine.status(job.id);
  if (existing.state === 'missing') {
    const verdict = await moderate(ctx, job, spec, '', specModerationRequest(spec));
    if (verdict === 'prohibited') throw new JobStop('blocked', 'spec_blocked', MESSAGES.specBlocked);
    if (verdict === 'pending') throw new JobStop('check_pending', 'check_pending', MESSAGES.specCheckPending);
    await guard(ctx, job);
  }

  // 2. The engine run. Its id is this job's id, so a repeat worker call resumes the same run.
  const request = { runId: job.id, projectId: job.project_id, approvalId: job.approval_id, specHash: approved.spec_hash, spec,
    maxMicros: Number(approved.max_micros), tier: 'best' };
  if (input.report) request.feedback = input.report;
  if (input.sourceVersionId) request.baseVersionId = input.sourceVersionId;
  await engine.start(request);
  const pollMs = Number(ctx.env?.ENGINE_POLL_MS) || 250;
  let status;
  let lastGuard = 0;
  for (;;) {
    status = await engine.status(job.id);
    if (!['queued', 'running'].includes(status.state)) break;
    if (Date.now() - lastGuard > 2000) {
      lastGuard = Date.now();
      try { await guard(ctx, job); } catch (error) { await engine.stop(job.id); throw error; }
      // CONTRACT_HOSTING section 2: the engine worker checks the kill switch and the pause switches between steps.
      const stopFor = await ctx.betweenSteps?.(job);
      if (stopFor) {
        await engine.stop(job.id);
        job._spent = await engine.spent(job.id);
        if (stopFor === 'kill') throw new JobStop('failed', 'tripwire', MESSAGES.tripwire);
        throw new JobStop('failed', 'paused', MESSAGES.agentStopped);
      }
    }
    await sleep(pollMs);
  }
  // A run that ended from outside (stopped through the app on another host, or failed by the gateway) still has its
  // process here: end it. A no-op when this engine has no process for the run.
  await engine.halt?.(job.id);
  job._spent = await engine.spent(job.id);
  if (status.state === 'stopped') throw new JobStop('failed', 'stopped', MESSAGES.agentStopped);
  if (status.state === 'failed') {
    const [st, code, msg] = AGENT_ERRORS[status.error?.code] || ['failed', status.error?.code || 'agent_failed', 'agentFailed'];
    // CONTRACT v5 section 5: the call limit is steps, not money. The spending-limit words stay for money.
    if (status.error?.code === 'cap_reached' && /model calls/i.test(String(status.error?.message || ''))) throw new JobStop(st, code, MESSAGES.outOfSteps(job._spent || 0));
    throw new JobStop(st, code, MESSAGES[msg]);
  }

  // 3. The output check on the finished bundle, then the version.
  const files = await engine.files(job.id);
  const verdict = await moderate(ctx, job, spec, bundleText(files));
  if (verdict === 'prohibited') throw new JobStop('blocked', 'prohibited', MESSAGES.blocked);
  await guard(ctx, job);
  const index = files.find((f) => f.path === 'index.html');
  const html = Buffer.from(index.content).toString('utf8');
  const raw = prepareRawDocument(html, { csp: bundleMetaCsp(ctx.giftOrigin) });
  const manifest = (status.bundle?.files || []).map((f) => ({ path: f.path, bytes: f.bytes, sha256: f.sha256 }));
  const id = ctx.uuid();
  const now = ctx.clock.now().toISOString();
  await ctx.sql.transaction(async (tx) => {
    const max = await tx('SELECT COALESCE(MAX(n), 0) AS n FROM versions WHERE project_id = $1', [job.project_id]);
    const n = Math.max(Number(max[0].n) + 1, Number(job.target_version) || 1);
    await tx(`INSERT INTO versions (id, project_id, n, html, raw, summary, cost_micros, validator_result, moderation, checksum, created_at, files)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11::timestamptz, $12::jsonb)`,
    [id, job.project_id, n, html, raw, input.report ? 'fix' : 'build', job._spent || 0, JSON.stringify({ ok: true, bundle: true }), verdict,
      sha256(raw + JSON.stringify(manifest)), now, JSON.stringify(manifest)]);
    for (const f of files) await tx('INSERT INTO version_files (version_id, path, content) VALUES ($1, $2, $3)', [id, f.path, Buffer.from(f.content)]);
    await tx('SELECT i7_set_current_version($1, $2, $3::timestamptz)', [job.project_id, n, now]); // migration 006
    job._version = n;
  });
  if (verdict === 'pending') await finishJob(ctx, job, 'check_pending', { code: 'check_pending', message: MESSAGES.checkPending, result: { version: job._version } });
  else await finishJob(ctx, job, 'done', { result: { version: job._version, moderation: verdict } });
  await ctx.event?.('version', job.project_id);
}

// ------------------------------------------------------------------ CONTRACT v4: See and Spec helpers

function parseJson(result) {
  if (result.json && typeof result.json === 'object') return result.json;
  if (result.text) { try { return JSON.parse(result.text); } catch { return null; } }
  return null;
}
// A helper call (see_assist, spec_revise) gets one retry when the model ran out of room, asking for a shorter reply.
// The retry goes back through callOnce, so the stage cap is checked before its reservation (contract section 2).
async function callHelper(ctx, job, args) {
  const result = await callLadder(ctx, job, args);
  if (result.kind !== 'max_tokens') return result;
  const shorter = { ...args.request, user: `${args.request.user}\n\nYour last reply ran out of room. Keep this one shorter.` };
  return callLadder(ctx, job, { ...args, request: shorter });
}

function stopOnModelKind(result) {
  if (result.kind === 'block_prompt' || result.kind === 'block_output' || result.kind === 'recitation') throw new JobStop('blocked', result.kind, MESSAGES.blockedCoach);
  if (result.kind === 'max_tokens') throw new JobStop('failed', 'max_tokens', MESSAGES.tooLong);
}

// One bounded search, through callOnce: the stage cap, then the ledger, then the provider, with a flat SEARCH_MICROS.
// A search that started and failed settles at its reserve (the ledger rule) and still counts.
async function runSearch(ctx, job) {
  const input = job.input_json || {};
  const at = () => ctx.clock.now().toISOString();
  if (!ctx.search || input.provider === 'none') {
    await finishJob(ctx, job, 'done', { result: { n: null, count: 0, record: searchRecord({ status: 'not connected' }) } });
    return;
  }
  const result = await callOnce(ctx, job, { call: 'search', tier: 'fast', payer: 'reader', rung: { rung: 'search', model: ctx.search.name, price: 'flash' },
    request: { query: input.query }, inputBytes: 0, fixedMicros: SEARCH_MICROS, provider: ctx.search });
  if (result.error) throw new JobStop('failed', 'search_failed', MESSAGES.searchFailed, { n: input.n, count: 0, record: searchRecord({ status: 'failed', at: at() }) });
  const results = cleanResults(result.results, STAGE_LIMITS.resultsPerSearch);
  await guard(ctx, job);
  await ctx.sql(`INSERT INTO search_results (project_id, stage, n, query, results, created_at) VALUES ($1, $2, $3, $4, $5::jsonb, $6::timestamptz)
    ON CONFLICT (project_id, stage, n) DO NOTHING`, [job.project_id, job.stage, input.n, input.query, JSON.stringify(results), at()]);
  await finishJob(ctx, job, 'done', { result: { n: input.n, count: results.length, record: searchRecord({ status: 'checked', count: results.length, at: at() }) } });
}

async function searchesFor(ctx, projectId, stage) {
  return ctx.sql('SELECT n, query, results FROM search_results WHERE project_id = $1 AND stage = $2 ORDER BY n', [projectId, stage]);
}

// ------------------------------------------------------------------ the Vision Quest coach (lib/coach.mjs)

// One interview turn. The state is saved only after a checked reply comes back, inside one transaction, so a
// provider failure mid-conversation costs the turn and keeps everything gathered so far.
async function runQuestCoach(ctx, job) {
  const rows = await ctx.sql('SELECT * FROM projects WHERE id = $1', [job.project_id]);
  const project = rows[0];
  const state = coachState(project);
  if (state.done) throw new JobStop('failed', 'coach_done', 'The coach already handed this over to the plan step.');
  const message = String(job.input_json?.message || '');
  const max = limitFor('quest_coach', 'fast').maxInputBytes;
  const request = questCoachRequest(project, state, message);
  const inputBytes = Math.min(Buffer.byteLength(request.system + request.user), max);
  const result = await callHelper(ctx, job, { call: 'quest_coach', tier: 'fast', payer: 'reader', request: { ...request, json: true }, inputBytes });
  stopOnModelKind(result);
  const reply = validQuestCoachReply(parseJson(result));
  if (!reply) throw new JobStop('failed', 'invalid_output', MESSAGES.coachConfused);
  await guard(ctx, job);
  const now = ctx.clock.now().toISOString();
  await ctx.sql.transaction(async (tx) => {
    const fresh = (await tx('SELECT quest_coach FROM projects WHERE id = $1 FOR UPDATE', [job.project_id]))[0];
    const next = applyTurn(coachState({ quest_coach: fresh?.quest_coach }), message, reply);
    await tx('UPDATE projects SET quest_coach = $2::jsonb, updated_at = $3::timestamptz WHERE id = $1', [job.project_id, JSON.stringify(next), now]);
  });
  await finishJob(ctx, job, 'done', { result: { reply: reply.reply, ready: reply.ready } });
}

// The extraction: Issue 4's second call. The transcript becomes the three See answers, written into project.see
// in exactly the shape a finished quest writes them (seeFromQuest in stage-routes.mjs), so the step logic moves
// on to Spec and nothing downstream changes. An answer the conversation never settled fails the job plainly and
// changes nothing, so the reader can keep talking and try again.
async function runQuestExtract(ctx, job) {
  const rows = await ctx.sql('SELECT * FROM projects WHERE id = $1', [job.project_id]);
  const project = rows[0];
  const state = coachState(project);
  if (state.done) throw new JobStop('failed', 'coach_done', 'The coach already handed this over to the plan step.');
  if (!state.messages.some((m) => m.role === 'user')) throw new JobStop('failed', 'coach_empty', 'Answer at least one question first, then turn it into your plan.');
  const max = limitFor('quest_extract', 'fast').maxInputBytes;
  const request = questExtractRequest(project, state);
  const inputBytes = Math.min(Buffer.byteLength(request.system + request.user), max);
  const result = await callHelper(ctx, job, { call: 'quest_extract', tier: 'fast', payer: 'reader', request: { ...request, json: true }, inputBytes });
  stopOnModelKind(result);
  const extract = validQuestExtract(parseJson(result));
  if (!extract) throw new JobStop('failed', 'invalid_output', MESSAGES.coachConfused);
  const missing = [['occurrence', extract.occurrence], ['problem', extract.problem], ['better', extract.better]].filter(([, v]) => !v).map(([k]) => areaLabel(k).toLowerCase());
  if (missing.length) throw new JobStop('failed', 'coach_incomplete', `The coach still needs to hear about ${missing.join(' and ')}. Keep talking, then try again.`);
  await guard(ctx, job);
  const now = ctx.clock.now().toISOString();
  await ctx.sql.transaction(async (tx) => {
    const fresh = (await tx('SELECT quest_coach, see FROM projects WHERE id = $1 FOR UPDATE', [job.project_id]))[0];
    const next = applyExtract(coachState({ quest_coach: fresh?.quest_coach }), extract);
    const see = { ...(fresh?.see || {}), answers: [extract.occurrence, extract.problem, extract.better] };
    await tx('UPDATE projects SET quest_coach = $2::jsonb, see = $3::jsonb, updated_at = $4::timestamptz WHERE id = $1',
      [job.project_id, JSON.stringify(next), JSON.stringify(see), now]);
  });
  await finishJob(ctx, job, 'done', { result: { answers: [extract.occurrence, extract.problem, extract.better], assumptions: extract.assumptions } });
}

// The See helper: one model call that rewrites deriveQuest's memo in plain words. Its output is a labeled draft.
async function runSeeAssist(ctx, job) {
  const rows = await ctx.sql('SELECT quest FROM projects WHERE id = $1', [job.project_id]);
  const quest = rows[0]?.quest;
  if (!quest) throw new JobStop('failed', 'see_incomplete', MESSAGES.seeIncomplete);
  if (safetyStop(quest)) throw new JobStop('failed', 'quest_stopped', MESSAGES.questStopped);
  let memo;
  try { memo = deriveQuest(quest); } catch { throw new JobStop('failed', 'see_incomplete', MESSAGES.seeIncomplete); }
  const answers = Object.fromEntries(Object.entries(validateQuest(quest).answers).map(([k, a]) => [k, a.note ? { value: a.value, note: a.note } : a.value]));
  const max = limitFor('see_assist', 'fast').maxInputBytes;
  const request = seeAssistRequest({ answers, memo }, await searchesFor(ctx, job.project_id, 'see'), max);
  const result = await callHelper(ctx, job, { call: 'see_assist', tier: 'fast', payer: 'reader', request: { ...request, json: true }, inputBytes: max });
  stopOnModelKind(result);
  const reply = validAssist(parseJson(result));
  if (!reply) throw new JobStop('failed', 'invalid_output', MESSAGES.helperConfused);
  await guard(ctx, job);
  await finishJob(ctx, job, 'done', { result: reply });
}

// The Spec revise pass: a proposal only. Nothing changes until the reader saves it with PUT /spec.
async function runSpecRevise(ctx, job) {
  const rows = await ctx.sql('SELECT spec FROM projects WHERE id = $1', [job.project_id]);
  const spec = rows[0]?.spec || {};
  const ids = (job.input_json?.feedbackIds || []).map(String);
  const feedback = (await ctx.sql('SELECT id, round, source, text FROM spec_feedback WHERE project_id = $1 AND id::text = ANY($2::text[]) ORDER BY round', [job.project_id, ids]))
    .map((f) => ({ source: f.source, text: f.text }));
  const searches = await searchesFor(ctx, job.project_id, 'spec');
  const max = limitFor('spec_revise', 'fast').maxInputBytes;
  let request = specReviseRequest(spec, feedback, searches);
  // Keep the request inside what was reserved: trim the pasted feedback (never the plan) until it fits.
  while (Buffer.byteLength(request.system + request.user) > max && feedback.some((f) => f.text.length > 200)) {
    for (const f of feedback) f.text = f.text.slice(0, Math.floor(f.text.length * 0.8));
    request = specReviseRequest(spec, feedback, searches);
  }
  const result = await callHelper(ctx, job, { call: 'spec_revise', tier: 'fast', payer: 'reader', request: { ...request, json: true, spec }, inputBytes: max });
  stopOnModelKind(result);
  const reply = validRevise(parseJson(result), normalizeSpec);
  if (!reply) throw new JobStop('failed', 'invalid_output', MESSAGES.helperConfused);
  await guard(ctx, job);
  await finishJob(ctx, job, 'done', { result: reply });
}

// ------------------------------------------------------------------ CONTRACT v5: what the reader brought

// The images the file route is reading right now, by job id. The image itself is never stored: if the request that
// holds it is gone, the job ends plainly and nothing is charged.
export const VISION_IMAGES = new Map();

// One assessment of every sendable import (no flag, or a flag the reader confirmed), charged to See as the reader's.
async function runImportAssess(ctx, job) {
  const imports = await ctx.sql(`SELECT id, source, kind, text FROM imports WHERE project_id = $1 AND (privacy = '[]'::jsonb OR confirmed = true) ORDER BY n`, [job.project_id]);
  if (!imports.length) throw new JobStop('failed', 'nothing_to_assess', MESSAGES.nothingToAssess);
  const max = limitFor('import_assess', 'fast').maxInputBytes;
  const request = importAssessRequest(imports, max);
  const result = await callHelper(ctx, job, { call: 'import_assess', tier: 'fast', payer: 'reader', inputBytes: max,
    request: { ...request, json: true, imports: imports.map((i) => ({ id: String(i.id), source: i.source, kind: i.kind, text: i.text })) } });
  stopOnModelKind(result);
  const assessment = validAssessment(parseJson(result), imports);
  if (!assessment) throw new JobStop('failed', 'invalid_output', MESSAGES.helperConfused);
  await guard(ctx, job);
  const at = ctx.clock.now().toISOString();
  const stored = { ...assessment, at, importIds: imports.map((i) => String(i.id)) };
  await ctx.sql.transaction(async (tx) => {
    const rows = await tx('SELECT quest, see, spec FROM projects WHERE id = $1 FOR UPDATE', [job.project_id]);
    const project = rows[0];
    const quest = autofillQuest(project.quest, assessment);
    let see = project.see;
    try {
      const v = validateQuest(quest);
      if (!safetyStop(quest) && v.confirmed && !nextQuestionOf(quest)) see = { ...(see || {}), answers: ['occurrence', 'problem', 'better'].map((k) => String(v.answers[k].value).slice(0, 1000)) };
    } catch {}
    // A plan the reader brought back (this app's spec.json, or a JSON plan in another AI's reply) starts Spec, when
    // there's no plan yet. Saving it bumps the revision like any edit.
    let spec = null;
    if (!project.spec) {
      for (const i of [...imports].reverse()) {
        if (i.kind !== 'spec') continue;
        const found = specFromText(i.text);
        if (found) { const n = normalizeSpec(found); if (n.title || n.behaviors?.length) { spec = n; break; } }
      }
    }
    await tx(`UPDATE projects SET assessment = $2::jsonb, adaptive = $3::jsonb, quest = $4::jsonb, see = $5::jsonb, updated_at = $6::timestamptz
      ${spec ? ', spec = $7::jsonb, spec_rev = spec_rev + 1' : ''} WHERE id = $1`,
    [job.project_id, JSON.stringify(stored), JSON.stringify({ answers: {}, at }), JSON.stringify(quest), see ? JSON.stringify(see) : null, at, ...(spec ? [JSON.stringify(spec)] : [])]);
  });
  await finishJob(ctx, job, 'done', { result: assessment });
}

// One vision read of an uploaded image, charged to See. The text it returns is stored by the file route as an import.
async function runImportVision(ctx, job) {
  const image = VISION_IMAGES.get(String(job.id));
  if (!image) throw new JobStop('failed', 'image_gone', MESSAGES.imageGone);
  const request = importVisionRequest(job.input_json?.fileName);
  const max = limitFor('import_vision', 'fast').maxInputBytes;
  const result = await callLadder(ctx, job, { call: 'import_vision', tier: 'fast', payer: 'reader', inputBytes: max,
    request: { ...request, image: { mime: image.mime, base64: Buffer.from(image.bytes).toString('base64') } } });
  stopOnModelKind(result);
  const text = String(result.text || '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim().slice(0, 4000);
  if (!text) throw new JobStop('failed', 'invalid_output', MESSAGES.imageUnread);
  await guard(ctx, job);
  await finishJob(ctx, job, 'done', { result: { text } });
}

function nextQuestionOf(quest) {
  try { return nextQuestionFn(quest); } catch { return true; }
}
