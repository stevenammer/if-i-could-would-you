// The background job runner: builds, fixes, spec turns and moderation rechecks all use it (plan 6.10, 6.21 round 9).
// Interview Coach's model_jobs shape: start once, the job row is authoritative, retryable error codes.
// The worker gets only a job id; provider, model, spec, owner, max tokens and reserve all come from the job row.
import { createHash } from 'node:crypto';
import { reserveMicros, usageMicros, limitFor, CAPS, SEARCH_MICROS, stageCap, STAGE_LIMITS } from './caps.mjs';
import { classifyProviderError, rejectedBeforeGeneration } from './errors.mjs';
import { ladderFor } from './providers/index.mjs';
import { ProviderError } from './providers/errors.mjs';
import { validateGift } from './validator.mjs';
import { prepareRawDocument } from './inject.mjs';
import { buildRequest, fixRequest, coachRequest, moderationRequest, specModerationRequest, extractHtml, applyFixEdits, SPEC_DRAFT_SCHEMA, discussRequest } from './prompts.mjs';
import { residualCheck, isCheckableFixProblem } from './fix-residual.mjs';
import { bundleMetaCsp } from './inject.mjs';
import { extOf } from './engine/bundle.mjs';
import { killSwitchOn } from './engine/incidents.mjs';
import { normalizeSpec, seedSpec, recordSpecRevision, applyImportedSpec, applyCoachSpec, currentSpecApproved } from './spec.mjs';
import { seeAssistRequest, specReviseRequest } from './prompts.mjs';
import { stageUsed, stageOfKind, validAssist, validRevise, jobSpend } from './stages.mjs';
import { usageTokens } from './ledger.mjs';
import { validateQuest, deriveQuest, safetyStop, nextQuestion as nextQuestionFn } from './quest.mjs';
import { createSearchProvider, cleanResults, searchRecord } from './search.mjs';
import { MESSAGES } from './messages.mjs';
import { importAssessRequest, importVisionRequest } from './prompts.mjs';
import { validAssessment, autofillQuest, specFromText, loadContextPacket } from './imports.mjs';
import { redactSecrets, redactSecretsDeep } from './privacy.mjs';
import { questCoachRequest, questExtractRequest } from './prompts.mjs';
import { validQuestCoachReply, validQuestExtract } from './stages.mjs';
import { coachState, applyTurn, applyExtract, areaLabel } from './coach.mjs';
import { appendEntry, appendEntrySafe, ensureBackfill, specRevisionEntry, queueSectionText, queueResolutionEntry, coachCommentBody, validSections, completeSections } from './thread.mjs';
import { renderBuildPlan, BUILD_PLAN_MAX } from './buildplan.mjs';
import { queuedComments } from './thread.mjs';
import { screenText } from './privacy.mjs';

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
  if (rows.length) await threadOnFinish(ctx, job, status, { code, message, result });
  return rows.length > 0;
}

// Thread write-through at job completion (append hooks only; no job logic changes). Build/fix
// outcomes and plain failures land as system entries; a failed See coach turn also keeps the
// reader's words in the thread (the transcript only saves on success). Success entries for
// coach/assessment/spec are appended inside those jobs' own transactions, so this hook skips
// them. Best-effort throughout: the job outcome is already committed and dedupe keys make a
// later backfill land any missed entry exactly once.
async function threadOnFinish(ctx, job, status, { message, result }) {
  try {
    const sendKind = ['build', 'fix', 'agent_build'].includes(job.kind);
    const failed = status !== 'done';
    if (!sendKind && !(failed && ['quest_coach', 'spec_turn', 'quest_extract', 'import_assess', 'discuss'].includes(job.kind))) return;
    const project = (await ctx.sql('SELECT * FROM projects WHERE id = $1', [job.project_id]))[0];
    if (!project) return;
    await ensureBackfill(ctx.sql, project).catch((e) => ctx.log?.('thread backfill skipped', job.id, e?.message));
    const at = ctx.clock.now().toISOString();
    if (sendKind) {
      const version = result?.version;
      const cost = await jobCost(ctx, job).catch(() => null);
      await appendEntrySafe(ctx.sql, {
        projectId: job.project_id, stage: 'build', kind: 'system', author: 'ai', jobId: job.id, at,
        body: status === 'done'
          ? `${job.kind === 'fix' || job.input_json?.report ? 'Fix' : 'Build'} finished${version ? `: version ${version} is ready to try` : ''}.`
          : status === 'check_pending'
            ? 'Build finished; its safety check is still pending.'
            : `${job.kind === 'fix' || job.input_json?.report ? 'Fix' : 'Build'} didn't finish.${message ? ` ${message}` : ''}`,
        dedupeKey: `job:${job.id}:finished`,
        meta: { jobKind: job.kind, status, ...(version ? { version: Number(version) } : {}),
          ...(cost?.costMicros != null ? { costMicros: cost.costMicros, chargedMicros: cost.chargedMicros, pendingMicros: cost.pendingMicros } : {}) },
      }, ctx.log);
      // Queued comments this job's snapshot applied: addressed when the build landed, returned
      // to the queue when it did not, so a failed build never silently eats a reader comment.
      const applied = Array.isArray(job.input_json?.queuedComments) ? job.input_json.queuedComments : [];
      if (applied.length) {
        await appendEntrySafe(ctx.sql, queueResolutionEntry({
          projectId: job.project_id, jobId: job.id,
          status: ['done', 'check_pending'].includes(status) ? 'addressed' : 'returned',
          entryIds: applied.map((c) => c.id), seqs: applied.map((c) => c.seq), at,
        }), ctx.log);
      }
      return;
    }
    if (job.kind === 'quest_coach' && typeof job.input_json?.message === 'string' && job.input_json.message) {
      const index = coachState(project).messages.length;
      await appendEntrySafe(ctx.sql, {
        projectId: job.project_id, stage: 'see', kind: index === 0 ? 'post' : 'comment', author: 'you',
        body: job.input_json.message, jobId: job.id, at, dedupeKey: `coach:see:${index}`,
      }, ctx.log);
    }
    const stage = job.kind === 'spec_turn' ? 'spec' : job.kind === 'discuss' ? (job.input_json?.stage === 'spend' ? 'spend' : 'build') : 'see';
    const what = { quest_coach: 'That coach turn', spec_turn: 'That coach turn', quest_extract: 'Turning the conversation into your plan', import_assess: 'Reading what you brought', discuss: 'That reply' }[job.kind];
    const failCost = await jobCost(ctx, job).catch(() => null);
    await appendEntrySafe(ctx.sql, {
      projectId: job.project_id, stage, kind: 'system', author: 'system', jobId: job.id, at,
      body: `${what} didn't finish.${message ? ` ${message}` : ''}`,
      dedupeKey: `job:${job.id}:finished`,
      meta: { jobKind: job.kind, status, ...(failCost?.costMicros != null ? { costMicros: failCost.costMicros, pendingMicros: failCost.pendingMicros } : {}) },
    }, ctx.log);
  } catch (error) { ctx.log?.('thread finish hook failed', job.id, error?.message); }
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
    else if (job.kind === 'discuss') await runDiscuss(ctx, job);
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
  const rows = await ctx.sql(`SELECT p.id, p.spec_rev, p.current_version, v.under18, j.status, j.attempts FROM jobs j
    JOIN projects p ON p.id = j.project_id JOIN visitors v ON v.id = j.visitor_id WHERE j.id = $1`, [job.id]);
  const row = rows[0];
  if (!row) throw new Cancelled('gone');
  if (row.under18) {
    // The engine worker's role can't delete projects; the app deleted them when the visitor said they're under 18.
    if (!ctx.engineWorker) await ctx.sql('DELETE FROM projects WHERE visitor_id = $1', [job.visitor_id]);
    throw new Cancelled('under18');
  }
  if (row.status !== 'running' || Number(row.attempts) !== Number(job.attempts)) throw new Cancelled('superseded');
  if (job.input_json?.sourceVersion != null && job.input_json.sourceVersion !== row.current_version) {
    throw new JobStop('failed', 'version_changed', 'The version changed. Review it and approve a new fix.');
  }
  // A fix is authorized against a plan revision exactly like a build: if the plan changed
  // after authorization (even while the job sat queued), the approval is void and the job
  // must fail before spending, not build the old plan over the reader's edit.
  if (['build', 'fix', 'agent_build'].includes(job.kind) && job.spec_rev !== null && job.spec_rev !== undefined && Number(row.spec_rev) !== Number(job.spec_rev)) {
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
// The one door every provider call walks through (coach, assessment, Spec, Fast, moderation,
// search, vision). Secret-shaped values are hidden here, after any reader confirmation, so no
// prompt assembly path can send one by forgetting. The image payload is the one field left
// alone: it is the picture the reader asked to have read, and redacting base64 would corrupt it.
function redactRequest(request) {
  if (!request || typeof request !== 'object') return request;
  const out = { ...request };
  for (const field of ['system', 'user', 'query']) if (typeof out[field] === 'string') out[field] = redactSecrets(out[field]);
  for (const field of ['spec', 'imports', 'questCoach', 'feedback', 'message', 'discuss']) if (out[field] !== undefined) out[field] = redactSecretsDeep(out[field]);
  return out;
}

// Estimated provider input tokens for one image (redteam B7): 258 tokens per
// 768x768 tile (a small image is one tile), from the header dimensions when they
// parse. Unparseable headers price as a large image, never as the 8 KB the old
// reserve assumed while a multi-MB image went out. File size is not token size.
export function imageTokenEstimate(bytes, mime = '') {
  const b = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || []);
  let w = 0; let h = 0;
  const be32 = (o) => (o + 4 <= b.length ? b.readUInt32BE(o) : 0);
  const be16 = (o) => (o + 2 <= b.length ? b.readUInt16BE(o) : 0);
  const le16 = (o) => (o + 2 <= b.length ? b.readUInt16LE(o) : 0);
  const le24 = (o) => (o + 3 <= b.length ? b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) : 0);
  if (b.length >= 24 && b[0] === 0x89 && b[1] === 0x50) { w = be32(16); h = be32(20); } // PNG IHDR
  else if (b.length >= 10 && b.toString('ascii', 0, 3) === 'GIF') { w = le16(6); h = le16(8); }
  else if (b.length >= 30 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') {
    const kind = b.toString('ascii', 12, 16);
    if (kind === 'VP8X') { w = le24(24) + 1; h = le24(27) + 1; }
    else if (kind === 'VP8L' && b.length >= 25) { const v = b.readUInt32LE(21); w = (v & 0x3fff) + 1; h = ((v >> 14) & 0x3fff) + 1; }
    else if (kind === 'VP8 ' && b.length >= 30) { w = le16(26) & 0x3fff; h = le16(28) & 0x3fff; }
  } else if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) { // JPEG: walk segments to a start-of-frame
    let o = 2;
    while (o + 9 < b.length) {
      if (b[o] !== 0xff) break;
      const marker = b[o + 1];
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) { h = be16(o + 5); w = be16(o + 7); break; }
      const len = be16(o + 2);
      if (len < 2) break;
      o += 2 + len;
    }
  }
  if (!w || !h || w > 65536 || h > 65536) { w = 4096; h = 4096; }
  return Math.ceil(w / 768) * Math.ceil(h / 768) * 258;
}

export async function callOnce(ctx, job, { call, tier, payer, rung, request, inputBytes, fixedMicros = null, provider = null }) {
  request = redactRequest(request);
  // Reserve on the prompt that actually goes out (redteam B7): callers used to
  // truncate inputBytes at the call cap while sending the whole prompt, so the
  // settle clamp could undercount true cost. Now the reserve basis is the real
  // system+user size (plus the image token estimate), and a prompt over the call
  // cap is refused before anything is reserved or sent.
  let effectiveInputBytes = inputBytes;
  if (fixedMicros === null || fixedMicros === undefined) {
    const promptBytes = Buffer.byteLength(String(request?.system || '')) + Buffer.byteLength(String(request?.user || ''));
    const imageTokens = request?.image?.base64
      ? imageTokenEstimate(Buffer.from(request.image.base64, 'base64'), request.image.mime) : 0;
    effectiveInputBytes = Math.max(Number(inputBytes) || 0, promptBytes + imageTokens);
    if (effectiveInputBytes > limitFor(call, tier).maxInputBytes) {
      throw new JobStop('failed', 'input_too_large', MESSAGES.failed);
    }
  }
  const micros = fixedMicros ?? reserveMicros({ call, tier, inputBytes: effectiveInputBytes, price: rung.price });
  const counted = (amount) => { if (call !== 'moderation') job._turnUsed = (job._turnUsed || 0) + amount; };
  // Reserve, then start. If the reservation expired before it could start (a late worker), its room may already be
  // someone else's: the ledger refuses the start, nothing is sent or charged, and the call reserves again under the
  // caps once. A second late start fails the job plainly, with nothing charged for either attempt.
  let key = null;
  for (let attempt = 0; attempt < 2 && !key; attempt++) {
    await checkStageAndTurn(ctx, job, call, micros);
    const n = (job._calls = (job._calls || 0) + 1);
    const tryKey = `job:${job.id}:${job.attempts}:${n}`;
    // Attribution rides on the reservation (migration 0011): this job, its project and stage,
    // the exact call (a moderation check inside a build job says so, instead of hiding in the
    // host job's kind), and the rung that will serve it. The stage is the host job's: a
    // moderation check belongs to Send exactly as stageUsed has always counted it.
    // The stage cap is checked again inside the reserve transaction, under a per-project
    // advisory lock (see ledger.reserve's guard): checkStageAndTurn above is only a
    // pre-check, and two parallel See/Spec jobs could both pass it before either reserved,
    // settling past the stage cap. Inside the transaction the second reserve sees the
    // first one's pending row and refuses.
    const stage = job.stage || stageOfKind(job.kind);
    const stageGuard = (stage === 'see' || stage === 'spec') ? {
      lockKey: `stage-cap:${job.project_id}:${stage}`,
      check: async (tx) => (await stageUsed(tx, job.project_id, stage)) + micros <= stageCap(stage, ctx.env || {}),
    } : null;
    const reserved = await ctx.ledger.reserve({ key: tryKey, visitorId: job.visitor_id, netHash: job.net_hash, micros, payer, guard: stageGuard,
      attribution: { projectId: job.project_id, jobId: job.id, stage, callKind: call,
        provider: rung.rung, model: rung.model, priceName: rung.price } });
    if (!reserved.ok) {
      if (reserved.reason === 'total' || reserved.reason === 'day') throw new JobStop('resting', `cap_${reserved.reason}`, MESSAGES.resting);
      if (reserved.reason === 'stage_cap') throw new JobStop('failed', 'stage_cap', stage === 'see' ? MESSAGES.stageCapSee : MESSAGES.stageCapSpec);
      throw new JobStop('failed', 'budget', MESSAGES.budgetUsedUp);
    }
    await guard(ctx, job);
    if (await ctx.ledger.markStarted(tryKey)) key = tryKey;
    else await ctx.ledger.release(tryKey); // a no-op once it has expired; gives the room back if it hadn't been swept yet
  }
  if (!key) throw new JobStop('failed', 'late_start', MESSAGES.lateStart);
  const startedAt = ctx.clock.now().toISOString();
  const firstStart = await ctx.sql(`UPDATE jobs SET provider_request_started_at = $2::timestamptz
    WHERE id = $1 AND provider_request_started_at IS NULL RETURNING id`, [job.id, startedAt]);
  // Fresh-start eligibility (redteam B4): the counter moves only when a fix first
  // reaches the provider, once per job - a doomed fix that never sent (budget,
  // resting) no longer manufactures a site-paid fresh start. A fresh start itself
  // resets the counter at authorization and does not re-increment here.
  if (firstStart.length && (job.kind === 'fix' || (job.kind === 'agent_build' && job.input_json?.report)) && !job.input_json?.freshStart) {
    await ctx.sql('UPDATE projects SET fixes_since_confirm = fixes_since_confirm + 1 WHERE id = $1', [job.project_id]);
  }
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
    const message = String(error?.message || '');
    const classification = status === 0 ? 'timeout' : classifyProviderError({ status, message, provider: rung.rung });
    // Spending policy (Dec 11): an attempt the provider rejected before generation (busy,
    // permission/billing rung, quota rest, model access) settles at 0, labeled rejected_zero -
    // no reply was generated and the reader does not pay the full reserve for each retry of a
    // busy signal. A flat-charge call (search) that failed also settles at 0: the flat charge
    // is for a search that ran. Uncertain sent failures (5xx, timeout, blocked) still settle at
    // the full reserve, because generation may have been billed. The reserve was cap-checked
    // before the attempt either way, so no cap can be raced past by a zero settle.
    if (error instanceof ProviderError && error.sent === false) await ctx.ledger.settle(key, 0, { source: 'unsent_zero' });
    else if (fixedMicros !== null && fixedMicros !== undefined) await ctx.ledger.settle(key, 0, { source: 'rejected_zero' });
    else if (rejectedBeforeGeneration(classification)) await ctx.ledger.settle(key, 0, { source: 'rejected_zero' });
    else { await ctx.ledger.settle(key, micros, { source: 'error_reserve' }); counted(micros); job._spent = (job._spent || 0) + micros; }
    return { error: classification, status, message };
  }
  clearTimeout(timer);
  const hasUsage = result.usage && (result.usage.promptTokenCount || result.usage.candidatesTokenCount);
  const actual = hasUsage ? Math.min(micros, usageMicros(result.usage, rung.price)) : micros;
  // Record the provider's token counts beside the settled amount (item 14). A flat charge
  // (search) and a reply with no usage reported settle as before, labeled as what they are,
  // with token counts left unavailable rather than estimated from bytes.
  const tokens = hasUsage ? usageTokens(result.usage) : null;
  await ctx.ledger.settle(key, actual, tokens
    ? { source: 'provider', ...tokens, providerRequestId: result.requestId || null }
    : { source: fixedMicros !== null && fixedMicros !== undefined ? 'flat' : 'no_usage', providerRequestId: result.requestId || null });
  counted(actual);
  job._spent = (job._spent || 0) + actual;
  return { ...result, rung: rung.rung, costMicros: actual, tokens, reservationKey: key };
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
      // Legacy clients omit a turn budget. Their approval still quotes a maximum
      // reader charge. Count previous attempts before authorizing another send.
      if (approved && payer === 'reader' && job.budget_micros == null &&
          (job._turnUsed || 0) + reserveMicros({ call, tier, inputBytes, price: rung.price }) > approved.maxMicros) {
        throw new JobStop('failed', 'turn_budget', MESSAGES.turnBudget);
      }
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

// What one job has cost so far, from its reservations: every attempt, failed tries included.
// This is the linkage a coach reply, an assessment or a build result carries (jobId +
// settled cost + tokens where the provider reported them), so the screen never has to guess
// which charge belongs to which comment. costMicros is every payer; chargedMicros is the
// reader's share. Pending stays its own figure, never folded into the settled cost.
async function jobCost(ctx, job) {
  const [all, reader] = await Promise.all([jobSpend(ctx.sql, job.id), jobSpend(ctx.sql, job.id, { payer: 'reader' })]);
  return { jobId: String(job.id), costMicros: all.settledMicros, chargedMicros: reader.settledMicros,
    pendingMicros: all.pendingMicros, tokens: all.tokens, tokensComplete: all.tokensComplete,
    approximate: all.approximate, usageSources: all.usageSources };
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


// One context packet for every planning/build prompt (Dec 11 repair, prompt construction only):
// confirmed requirements, See answers, assessment, open assumptions/conflicts, a transcript
// summary, and excerpts of the sendable imports, whole-item truncated to whatever room the call's
// existing cap leaves after the rest of the prompt. Privacy-flagged imports the reader has not
// confirmed are never queried, so they can never reach a prompt. The manifest travels with the
// packet text, so omissions are disclosed to the model and available to the screen.
const contextPacket = (ctx, project, maxBytes, opts) => loadContextPacket(ctx.sql, project, maxBytes, opts);
const packetBudget = (capBytes, request) => capBytes - Buffer.byteLength(request.system + request.user) - 64;
async function packetFor(ctx, project, capBytes, baseRequest, { reserveBytes = 0, includeQueued = true } = {}) {
  const packet = await contextPacket(ctx, project, packetBudget(capBytes, baseRequest) - reserveBytes, { includeQueued });
  return packet?.text ? packet : null;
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
  const project = (await ctx.sql('SELECT * FROM projects WHERE id = $1', [job.project_id]))[0] || null;
  const baseRequest = job.kind === 'fix'
    ? fixRequest(spec, previous, { ...input.report, freshStart: input.freshStart })
    : buildRequest(spec, {});
  // The authorized queued-comment snapshot rides as its own section, reserved out of the
  // packet budget so it always reaches the model whole; the packet itself excludes queued
  // comments here, so nothing is duplicated and later comments never join a running job.
  const queueSection = queueSectionText(Array.isArray(input.queuedComments) ? input.queuedComments : []);
  // The plan artifact frozen at authorization (the Build post text). Jobs authorized before
  // it existed render the same artifact here from the job's own spec/snapshot, so the agent
  // always executes from a plan, never from a summary written afterwards.
  let plan = typeof input.buildPlan === 'string' && input.buildPlan.trim() ? input.buildPlan : null;
  if (!plan) {
    try {
      plan = renderBuildPlan({ spec, specRev: job.spec_rev, tier: job.tier, operation: job.kind === 'fix' ? 'fix' : 'build',
        currentVersion: input.sourceVersion || project?.current_version || null,
        queuedIncluded: Array.isArray(input.queuedComments) ? input.queuedComments : [],
        assessment: project?.assessment || null, report: input.report || null });
    } catch (error) { ctx.log?.('build plan render failed', job.id, error?.message); plan = null; }
  }
  const packet = await packetFor(ctx, project, limitFor(call, job.tier).maxInputBytes, baseRequest,
    { reserveBytes: Buffer.byteLength(queueSection) + (plan ? Buffer.byteLength(plan) + 32 : 0), includeQueued: false });
  const packetWithQueue = queueSection
    ? { text: [packet?.text, queueSection].filter(Boolean).join('\n\n'), manifest: packet?.manifest || null }
    : packet;
  const makeRequest = (extra) => (job.kind === 'fix'
    ? fixRequest(spec, previous, { ...input.report, freshStart: input.freshStart, packet: packetWithQueue, plan, ...extra })
    : buildRequest(spec, { packet: packetWithQueue, plan, ...extra }));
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
  let lastViolations = [];
  for (;;) {
    if (result.kind === 'block_prompt' || result.kind === 'block_output') throw new JobStop('blocked', result.kind, MESSAGES.blocked);
    if (result.kind === 'recitation' || result.kind === 'max_tokens') {
      if (retriedOutput) throw new JobStop(result.kind === 'recitation' ? 'blocked' : 'failed', result.kind, result.kind === 'recitation' ? MESSAGES.blocked : MESSAGES.tooLong);
      retriedOutput = true;
      if (!(await useFreeRecovery(ctx, job))) throw new JobStop('failed', 'recoveries_used_up', MESSAGES.usedUp);
      request = makeRequest({ recitation: result.kind === 'recitation', ...(regenerated ? { violations: lastViolations } : {}) });
      result = await callLadder(ctx, job, { call, tier: job.tier, payer: 'site', request: { ...request, spec }, inputBytes: sizeOf(request), approved });
      continue;
    }
    let candidate = extractHtml(result.text);
    let editOutcome = null;
    let residual = null;
    if (job.kind === 'fix' && job.tier === 'fast' && !input.freshStart && !regenerated
        && /^\s*(?:```(?:json)?\s*\n?)?\{/.test(String(result.text || ''))) {
      if (!isCheckableFixProblem(input.report || {})) {
        editOutcome = { ok: false, reason: 'not_checkable' };
        candidate = '';
      } else {
        const edited = applyFixEdits(previous, result.text);
        editOutcome = edited.ok
          ? { ok: true, editCount: edited.editCount, changes: edited.changes }
          : { ok: false, reason: edited.reason };
        candidate = edited.ok ? edited.html : '';
        if (edited.ok) {
          residual = residualCheck({ editedHtml: edited.html, edits: edited.edits, spans: edited.spans, problem: input.report || {} });
        }
      }
    }
    const validated = editOutcome && editOutcome.ok ? validateGift(candidate, { behaviorIds }) : null;
    const checked = editOutcome && !editOutcome.ok
      ? { ok: false, violations: [{ rule: 'fix_edits_unusable', detail: editOutcome.reason }] }
      : residual && residual.flag
        ? { ok: false, violations: [{ rule: 'fix_residual_unresolved', detail: residual.reasons.map((r) => `${r.leg}:${r.token}@${r.where}`).join(', ') }, ...validated.violations] }
        : validated || validateGift(candidate, { behaviorIds });
    ctx.log?.('fix_edits', job.id, JSON.stringify({
      outputBytes: Buffer.byteLength(String(result.text || '')),
      shape: editOutcome ? 'edits' : (job.kind === 'fix' ? 'whole_page' : 'build'),
      editSuccess: editOutcome ? editOutcome.ok : null,
      editCount: editOutcome?.editCount ?? null,
      changes: editOutcome?.changes ?? null,
      reason: editOutcome?.reason ?? null,
      residualFlag: residual ? residual.flag : null,
      residualUnverified: residual ? residual.unverified : null,
      residualReasons: residual ? residual.reasons : null,
      validatorOk: validated ? validated.ok : checked.ok,
      fallback: !checked.ok && !regenerated,
      regenerated,
      previousBytes: previous ? Buffer.byteLength(previous) : null,
      costMicros: result.costMicros ?? null,
    }));
    if (checked.ok) { await commitVersion(ctx, job, spec, checked, result); return; }
    if (regenerated) throw new JobStop('safety_rule', 'safety_rule', MESSAGES.safetyRule);
    // One automatic regeneration with the violations named, free to the reader (counts toward 3 free recoveries).
    if (!(await useFreeRecovery(ctx, job))) throw new JobStop('failed', 'recoveries_used_up', MESSAGES.usedUp);
    regenerated = true;
    lastViolations = checked.violations.slice(0, 12);
    request = makeRequest({ violations: lastViolations });
    result = await callLadder(ctx, job, { call, tier: job.tier, payer: 'site', request: { ...request, spec }, inputBytes: sizeOf(request), approved });
  }
}

async function commitVersion(ctx, job, spec, checked, result) {
  const raw = prepareRawDocument(checked.html);
  const verdict = await moderate(ctx, job, spec, checked.html);
  if (verdict === 'prohibited') throw new JobStop('blocked', 'prohibited', MESSAGES.blocked);
  await guard(ctx, job);
  // versions.cost_micros is the ledger truth for this job: every settled attempt that produced
  // this version (failed tries and site-paid moderation/regenerations included), the same sum
  // jobCost reports - not just the successful calls' actuals job._spent accumulates.
  const versionCostMicros = (await jobCost(ctx, job)).costMicros;
  const id = ctx.uuid();
  const now = ctx.clock.now().toISOString();
  await ctx.sql.transaction(async (tx) => {
    const max = await tx('SELECT COALESCE(MAX(n), 0) AS n FROM versions WHERE project_id = $1', [job.project_id]);
    const n = Math.max(Number(max[0].n) + 1, Number(job.target_version) || 1);
    await tx(`INSERT INTO versions (id, project_id, n, html, raw, summary, cost_micros, validator_result, moderation, checksum, created_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11::timestamptz)`,
    [id, job.project_id, n, checked.html, raw, job.kind === 'fix' ? 'fix' : 'build', versionCostMicros, JSON.stringify({ ok: true }), verdict, sha256(raw), now]);
    await tx('SELECT i7_set_current_version($1, $2, $3::timestamptz)', [job.project_id, n, now]); // migration 006
    job._version = n;
  });
  if (verdict === 'pending') await finishJob(ctx, job, 'check_pending', { code: 'check_pending', message: MESSAGES.checkPending, result: { version: job._version, ...(await jobCost(ctx, job)) } });
  else await finishJob(ctx, job, 'done', { result: { version: job._version, moderation: verdict, ...(await jobCost(ctx, job)) } });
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
  const sections = validSections(json);
  if (sections) reply.sections = sections;
  if (json.phase === 'spec_ready' && json.spec_draft) reply.spec_draft = normalizeSpec(json.spec_draft);
  return reply;
}

// Whether this reply will be the stage's first AI thread entry (the one whose sections
// are completed deterministically when the model omits them).
async function isFirstAiEntry(tx, projectId, stage) {
  const rows = await tx(`SELECT 1 FROM thread_entries WHERE project_id = $1 AND stage = $2 AND author = 'ai'
    AND kind IN ('comment', 'post') AND COALESCE(meta->>'hidden', '') <> 'true' LIMIT 1`, [projectId, stage]);
  return rows.length === 0;
}

async function runSpecTurn(ctx, job) {
  const rows = await ctx.sql('SELECT * FROM projects WHERE id = $1', [job.project_id]);
  const project = rows[0];
  const message = job.input_json.message;
  const packet = await packetFor(ctx, project, limitFor('spec_turn', 'fast').maxInputBytes,
    coachRequest({ ...project, coach_turns: job.input_json.turn }, message));
  const request = coachRequest({ ...project, coach_turns: job.input_json.turn }, message, packet);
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
  const cost = await jobCost(ctx, job);
  await ctx.sql.transaction(async (tx) => {
    // Fresh row under lock: a manual save that landed while the coach was thinking is the
    // spec this draft merges against, and the revision is computed from it — never a stale
    // rev reused over the reader's edit.
    const fresh = (await tx('SELECT * FROM projects WHERE id = $1 FOR UPDATE', [job.project_id]))[0] || project;
    await ensureBackfill(tx, fresh);
    const sections = await isFirstAiEntry(tx, job.project_id, 'spec')
      ? completeSections(reply.sections, fresh) : reply.sections;
    await tx(`UPDATE projects SET coach = coach || $2::jsonb, updated_at = $3::timestamptz WHERE id = $1`,
      [job.project_id, JSON.stringify([{ role: 'coach', text: reply.coach_message, phase: reply.phase, questions: reply.questions, takes: reply.takes, ...(sections ? { sections } : {}), at: now, ...cost }]), now]);
    await appendEntry(tx, {
      projectId: job.project_id, stage: 'spec', kind: 'comment', author: 'ai', body: coachCommentBody({ text: reply.coach_message, questions: reply.questions, takes: reply.takes }),
      jobId: job.id, at: now, dedupeKey: `coach:spec:${Array.isArray(fresh.coach) ? fresh.coach.length : 0}`,
      meta: { phase: reply.phase, ...(sections ? { sections } : {}), ...(cost?.costMicros != null ? { costMicros: cost.costMicros } : {}) },
    });
    // An approved spec is not rewritten by a coach draft either; the coach message above
    // still lands, and the reader's own save is what changes an approved plan.
    if (reply.spec_draft && !(await currentSpecApproved(tx, fresh))) {
      const applied = applyCoachSpec({ existing: fresh.spec, meta: fresh.spec_meta, draft: reply.spec_draft, at: now,
        assumptions: (fresh.assessment?.assumptions || []).map((a) => a.text), conflicts: (fresh.assessment?.conflicts || []).map((c) => c.topic) });
      const rev = Number(fresh.spec_rev || 0) + 1;
      await tx('UPDATE projects SET spec = $2::jsonb, spec_rev = $3, spec_meta = $4::jsonb WHERE id = $1',
        [job.project_id, JSON.stringify(applied.spec), rev, JSON.stringify(applied.meta)]);
      await recordSpecRevision(tx, { id: ctx.uuid(), projectId: job.project_id, rev, spec: applied.spec, source: 'spec-coach', at: now });
      await appendEntry(tx, specRevisionEntry({ projectId: job.project_id, rev, spec: applied.spec, source: 'spec-coach', at: now }));
    }
  });
  await finishJob(ctx, job, 'done', { result: { phase: reply.phase, ...cost } });
}

// ------------------------------------------------------------------ Spend/Build discussion
// One grounded reply in the thread. This job can only talk: it creates no build, mutates no
// running job, and changes no approved plan. A suggested change lands as a proposed plan
// revision entry (diffed against the current plan in the thread) and applies only when the
// reader explicitly authorizes a build/fix naming it. The reader's comment was already
// appended provisionally queued by the route; this reply's structured intent decides
// whether it stays queued (a change suggestion, addressed by the next authorized build) or
// leaves the queue as discussed (a pure question, or an ambiguous comment treated as
// discussion with an offer to propose it). If this reply never succeeds the comment stays
// queued, never forgotten. Money: one 'discuss' call through callLadder, attributed to
// Send, reserving/settling through the ledger's person/total/day/network caps and the
// resting/kill switches exactly like every other call; per-reply cost rides the entry meta.
async function runDiscuss(ctx, job) {
  const input = job.input_json || {};
  const stage = input.stage === 'spend' ? 'spend' : 'build';
  const message = String(input.message || '');
  const project = (await ctx.sql('SELECT * FROM projects WHERE id = $1', [job.project_id]))[0];
  if (!project) throw new JobStop('failed', 'gone', MESSAGES.failed);
  const queued = await queuedComments(ctx.sql, job.project_id).catch(() => []);
  // Grounding plan: the latest Build plan artifact in the thread (an authorized plan, or
  // the latest discussed proposal), else the prospective artifact the next authorization
  // would freeze. Never a summary written for the discussion.
  const planRows = await ctx.sql(`SELECT body, meta FROM thread_entries WHERE project_id = $1 AND stage = 'build'
    AND kind = 'revision' AND (meta->>'buildPlan' = 'true' OR meta->>'proposedPlan' = 'true') ORDER BY seq DESC LIMIT 1`, [job.project_id]);
  let planText = planRows[0]?.body || null;
  if (!planText) {
    try {
      planText = renderBuildPlan({ spec: project.spec, specRev: project.spec_rev, tier: null,
        operation: project.current_version ? 'fix' : 'build', currentVersion: project.current_version || null,
        queuedIncluded: queued.map((c) => ({ seq: c.seq, stage: c.stage, body: c.body })),
        assessment: project.assessment || null });
    } catch { planText = '(the plan is not written yet)'; }
  }
  const activeRows = await ctx.sql(`SELECT kind, status FROM jobs WHERE project_id = $1 AND status IN ('queued', 'running')
    AND kind IN ('build', 'fix', 'agent_build') ORDER BY seq DESC LIMIT 1`, [job.project_id]);
  const grounding = { stage, message, planText, currentVersion: project.current_version || null,
    queued: queued.map((c) => ({ seq: c.seq, stage: c.stage, body: c.body })),
    estimate: input.estimate || null, activeBuild: activeRows[0] || null };
  const packet = await packetFor(ctx, project, limitFor('discuss', 'fast').maxInputBytes, discussRequest(grounding));
  const request = discussRequest({ ...grounding, packet });
  const inputBytes = Math.min(Buffer.byteLength(request.system + request.user), limitFor('discuss', 'fast').maxInputBytes);
  const result = await callLadder(ctx, job, { call: 'discuss', tier: 'fast', payer: 'reader',
    request: { ...request, json: true, discuss: grounding }, inputBytes });
  stopOnModelKind(result);
  const json = parseJson(result);
  let reply = json && typeof json.reply === 'string' ? json.reply.trim().slice(0, 2000) : '';
  if (!reply) throw new JobStop('failed', 'invalid_output', MESSAGES.coachConfused);
  // Intent comes from the responder's structured output, never from guessing at the words
  // here. A missing or unknown intent defaults to discussion (ambiguous), except that a
  // reply carrying a proposal plan is plainly proposing a change. Questions and ambiguous
  // comments are answered and marked discussed, never queued and never proposed.
  const intent = ['question', 'change', 'ambiguous'].includes(json.intent) ? json.intent
    : (typeof json.proposalPlan === 'string' && json.proposalPlan.trim() ? 'change' : 'ambiguous');
  if (intent === 'ambiguous' && !/propos/i.test(reply)) {
    reply = `${reply.slice(0, 1800)} If you would like that as a change, say so and I will propose it for your next build. Nothing is queued from this comment.`;
  }
  // A proposal must be a full revised plan artifact, different from the current one, inside
  // the artifact bound, and free of flagged private information. Anything else is dropped
  // (the reply still lands) rather than stored as a plan the reader might authorize.
  let proposalPlan = intent === 'change' && typeof json.proposalPlan === 'string' ? json.proposalPlan.trim() : null;
  if (proposalPlan && (proposalPlan === planText.trim() || !proposalPlan.startsWith('Build plan:')
    || Buffer.byteLength(proposalPlan) > BUILD_PLAN_MAX || !screenText(proposalPlan).ok)) proposalPlan = null;
  // The plain-language what/why the reader sees first. A missing, malformed or flagged
  // summary falls back to a deterministic one from the reader's own words, so a proposal
  // never lands as bare technical plan text.
  let proposalSummary = null;
  if (proposalPlan) {
    const s = json.proposalSummary;
    const what = s && typeof s.what === 'string' ? s.what.trim().slice(0, 300) : '';
    const why = s && typeof s.why === 'string' ? s.why.trim().slice(0, 300) : '';
    proposalSummary = what && why && screenText(`${what} ${why}`).ok
      ? { what, why }
      : { what: `Change the plan as you asked: ${message.trim().slice(0, 240)}`,
          why: 'So the next build follows that instead of the current plan, if you authorize it.' };
  }
  await guard(ctx, job);
  const now = ctx.clock.now().toISOString();
  const cost = await jobCost(ctx, job);
  let proposalEntryId = null;
  await ctx.sql.transaction(async (tx) => {
    const fresh = (await tx('SELECT * FROM projects WHERE id = $1 FOR UPDATE', [job.project_id]))[0] || project;
    await ensureBackfill(tx, fresh);
    await appendEntry(tx, {
      projectId: job.project_id, stage, kind: 'comment', author: 'ai', body: reply,
      jobId: job.id, at: now, dedupeKey: `discuss:${job.id}:reply`,
      meta: { discussion: true, intent, ...(validSections(json) ? { sections: validSections(json) } : {}), ...(input.entryId ? { inReplyTo: input.entryId } : {}),
        ...(intent !== 'change' && input.entryId ? { queueResolution: 'discussed', entryIds: [input.entryId] } : {}),
        ...(cost?.costMicros != null ? { costMicros: cost.costMicros } : {}) },
    });
    if (proposalPlan) {
      // Stamp the revision the discussion was grounded in (the job's spec_rev, frozen when
      // the comment was taken), never the fresh revision at reply time: a plan edit landing
      // while the reply was in flight must make this proposal stale at authorization, not
      // launder it into a proposal against a plan it was never discussed against. If the
      // edit landed before the job even started, the stamp is older than the grounding and
      // authorization refuses fail-closed; discussing again proposes against the new plan.
      const discussedRev = Number(job.spec_rev ?? project.spec_rev ?? 0);
      const appended = await appendEntry(tx, {
        projectId: job.project_id, stage: 'build', kind: 'revision', author: 'ai', body: proposalPlan,
        jobId: job.id, at: now, specRev: discussedRev, dedupeKey: `discuss:${job.id}:proposal`,
        // No costMicros here: the reply entry above carries the settled cost once.
        meta: { proposedPlan: true, proposalSummary, specRev: discussedRev, discussionStage: stage, currentVersion: fresh.current_version ?? project.current_version ?? null },
      });
      proposalEntryId = appended.entry.id;
    }
  });
  await finishJob(ctx, job, 'done', { result: { reply, intent, ...(proposalEntryId ? { proposalEntryId, proposalSummary } : {}), ...cost } });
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
  // Same packet as Fast, assembled at job creation under the app role and frozen into the job
  // input: the engine worker's least-privilege role deliberately cannot read imports, so it
  // must never assemble the packet itself. Approved spec and hash untouched; the engine renders
  // context.text into the agent's spec file. Jobs created before this carry no packet and build
  // from the approved spec alone, exactly as before.
  const request = { runId: job.id, projectId: job.project_id, approvalId: job.approval_id, specHash: approved.spec_hash, spec,
    maxMicros: Number(approved.max_micros), tier: 'best',
    ...(typeof input.buildPlan === 'string' && input.buildPlan.trim() ? { buildPlan: input.buildPlan } : {}),
    ...(input.context?.text ? { context: input.context } : {}) };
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
  // Same ledger-exact semantics as Fast: settled sum over this job's reservations (gateway
  // calls, moderation, failed attempts), not the engine's own spent figure.
  const versionCostMicros = (await jobCost(ctx, job)).costMicros;
  const id = ctx.uuid();
  const now = ctx.clock.now().toISOString();
  await ctx.sql.transaction(async (tx) => {
    const max = await tx('SELECT COALESCE(MAX(n), 0) AS n FROM versions WHERE project_id = $1', [job.project_id]);
    const n = Math.max(Number(max[0].n) + 1, Number(job.target_version) || 1);
    await tx(`INSERT INTO versions (id, project_id, n, html, raw, summary, cost_micros, validator_result, moderation, checksum, created_at, files)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11::timestamptz, $12::jsonb)`,
    [id, job.project_id, n, html, raw, input.report ? 'fix' : 'build', versionCostMicros, JSON.stringify({ ok: true, bundle: true }), verdict,
      sha256(raw + JSON.stringify(manifest)), now, JSON.stringify(manifest)]);
    for (const f of files) await tx('INSERT INTO version_files (version_id, path, content) VALUES ($1, $2, $3)', [id, f.path, Buffer.from(f.content)]);
    await tx('SELECT i7_set_current_version($1, $2, $3::timestamptz)', [job.project_id, n, now]); // migration 006
    job._version = n;
  });
  if (verdict === 'pending') await finishJob(ctx, job, 'check_pending', { code: 'check_pending', message: MESSAGES.checkPending, result: { version: job._version, ...(await jobCost(ctx, job)) } });
  else await finishJob(ctx, job, 'done', { result: { version: job._version, moderation: verdict, ...(await jobCost(ctx, job)) } });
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
// A search that failed settles at 0 (the flat charge is for a search that ran) but still counts toward the search limit.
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
  const packet = await packetFor(ctx, project, max, questCoachRequest(project, state, message));
  const request = questCoachRequest(project, state, message, packet);
  const inputBytes = Math.min(Buffer.byteLength(request.system + request.user), max);
  const result = await callHelper(ctx, job, { call: 'quest_coach', tier: 'fast', payer: 'reader', request: { ...request, json: true }, inputBytes });
  stopOnModelKind(result);
  const reply = validQuestCoachReply(parseJson(result));
  if (!reply) throw new JobStop('failed', 'invalid_output', MESSAGES.coachConfused);
  await guard(ctx, job);
  const now = ctx.clock.now().toISOString();
  const cost = await jobCost(ctx, job);
  await ctx.sql.transaction(async (tx) => {
    const fresh = (await tx('SELECT * FROM projects WHERE id = $1 FOR UPDATE', [job.project_id]))[0];
    const before = coachState({ quest_coach: fresh?.quest_coach });
    await ensureBackfill(tx, fresh || project);
    const next = applyTurn(before, message, reply, cost);
    await tx('UPDATE projects SET quest_coach = $2::jsonb, updated_at = $3::timestamptz WHERE id = $1', [job.project_id, JSON.stringify(next), now]);
    const at = before.messages.length;
    await appendEntry(tx, {
      projectId: job.project_id, stage: 'see', kind: at === 0 ? 'post' : 'comment', author: 'you',
      body: message, jobId: job.id, at: now, dedupeKey: `coach:see:${at}`,
    });
    const replySections = validSections({ established: reply.established, assumptions: reply.assumptions, openQuestions: reply.openQuestions });
    const sections = await isFirstAiEntry(tx, job.project_id, 'see')
      ? completeSections(replySections, { ...fresh, quest_coach: next }) : replySections;
    await appendEntry(tx, {
      projectId: job.project_id, stage: 'see', kind: 'comment', author: 'ai',
      body: reply.reply, jobId: job.id, at: now, dedupeKey: `coach:see:${at + 1}`,
      meta: { ...(sections ? { sections } : {}), ...(cost?.costMicros != null ? { costMicros: cost.costMicros } : {}) },
    });
  });
  await finishJob(ctx, job, 'done', { result: { reply: reply.reply, ready: reply.ready, ...cost } });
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
  const packet = await packetFor(ctx, project, max, questExtractRequest(project, state));
  const request = questExtractRequest(project, state, packet);
  const inputBytes = Math.min(Buffer.byteLength(request.system + request.user), max);
  const result = await callHelper(ctx, job, { call: 'quest_extract', tier: 'fast', payer: 'reader', request: { ...request, json: true }, inputBytes });
  stopOnModelKind(result);
  const extract = validQuestExtract(parseJson(result));
  if (!extract) throw new JobStop('failed', 'invalid_output', MESSAGES.coachConfused);
  const missing = [['occurrence', extract.occurrence], ['problem', extract.problem], ['better', extract.better]].filter(([, v]) => !v).map(([k]) => areaLabel(k).toLowerCase());
  if (missing.length) throw new JobStop('failed', 'coach_incomplete', `The coach still needs to hear about ${missing.join(' and ')}. Keep talking, then try again.`);
  await guard(ctx, job);
  const now = ctx.clock.now().toISOString();
  const cost = await jobCost(ctx, job);
  await ctx.sql.transaction(async (tx) => {
    const fresh = (await tx('SELECT * FROM projects WHERE id = $1 FOR UPDATE', [job.project_id]))[0];
    await ensureBackfill(tx, fresh || project);
    const next = applyExtract(coachState({ quest_coach: fresh?.quest_coach }), extract);
    const see = { ...(fresh?.see || {}), answers: [extract.occurrence, extract.problem, extract.better] };
    await tx('UPDATE projects SET quest_coach = $2::jsonb, see = $3::jsonb, updated_at = $4::timestamptz WHERE id = $1',
      [job.project_id, JSON.stringify(next), JSON.stringify(see), now]);
    // Deterministic seed: the hand-off to Spec starts from a populated draft, not the empty template.
    // Never over an approved spec (see currentSpecApproved).
    const seeded = fresh && !(await currentSpecApproved(tx, fresh)) ? seedSpec({ existing: fresh.spec, existingMeta: fresh.spec_meta || null,
      confirmed: next.confirmed, assessment: fresh.assessment, see, at: now }) : null;
    if (seeded) {
      const rev = Number(fresh?.spec_rev || 0) + 1;
      await tx('UPDATE projects SET spec = $2::jsonb, spec_rev = $3, spec_meta = $4::jsonb WHERE id = $1',
        [job.project_id, JSON.stringify(seeded.spec), rev, JSON.stringify(seeded.meta)]);
      await recordSpecRevision(tx, { id: ctx.uuid(), projectId: job.project_id, rev, spec: seeded.spec, source: 'context-seed', at: now });
      await appendEntry(tx, specRevisionEntry({ projectId: job.project_id, rev, spec: seeded.spec, source: 'context-seed', at: now }));
    }
    await appendEntry(tx, {
      projectId: job.project_id, stage: 'see', kind: 'system', author: 'system', jobId: job.id, at: now,
      body: 'The conversation became your See answers. On to the plan.', dedupeKey: 'see:extract',
      meta: { ...(cost?.costMicros != null ? { costMicros: cost.costMicros } : {}) },
    });
  });
  await finishJob(ctx, job, 'done', { result: { answers: [extract.occurrence, extract.problem, extract.better], assumptions: extract.assumptions, ...cost } });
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
  await finishJob(ctx, job, 'done', { result: { ...reply, ...(await jobCost(ctx, job)) } });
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
  await finishJob(ctx, job, 'done', { result: { ...reply, ...(await jobCost(ctx, job)) } });
}

// ------------------------------------------------------------------ CONTRACT v5: what the reader brought

// The images the file route is reading right now, by job id. The image itself is never stored: if the request that
// holds it is gone, the job ends plainly and nothing is charged.
export const VISION_IMAGES = new Map();

// One assessment of every sendable import (no flag, or a flag the reader confirmed), charged to See as the reader's.
async function runImportAssess(ctx, job) {
  const rows = await ctx.sql(`SELECT id, source, kind, text FROM imports WHERE project_id = $1 AND (privacy = '[]'::jsonb OR confirmed = true) ORDER BY n`, [job.project_id]);
  // Confirmed means the rest may be read. The private-looking part is hidden before the prompt
  // is assembled, and the assessment checks its quotes against this same redacted text, so a
  // stored quote can never carry the secret back into later prompts, the seed or the thread.
  const imports = rows.map((i) => ({ ...i, source: redactSecrets(i.source), text: redactSecrets(i.text) }));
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
  const cost = await jobCost(ctx, job);
  const stored = { ...assessment, at, importIds: imports.map((i) => String(i.id)), ...cost };
  await ctx.sql.transaction(async (tx) => {
    const rows = await tx('SELECT * FROM projects WHERE id = $1 FOR UPDATE', [job.project_id]);
    const project = rows[0];
    // Locked stages stay as they are (redteam B5): an assessment that was still
    // running when the reader advanced to Spend/Build does not rewrite See/Spec
    // context on landing. The job still finishes with its result; nothing lands.
    if (['spend', 'build'].includes(project.active_stage)) return;
    await ensureBackfill(tx, project);
    const quest = autofillQuest(project.quest, assessment);
    let see = project.see;
    try {
      const v = validateQuest(quest);
      if (!safetyStop(quest) && v.confirmed && !nextQuestionOf(quest)) see = { ...(see || {}), answers: ['occurrence', 'problem', 'better'].map((k) => String(v.answers[k].value).slice(0, 1000)) };
    } catch {}
    // A plan the reader brought back (this app's spec.json, or a JSON plan in another AI's reply) starts Spec, when
    // there's no plan yet — or only the deterministic seed draft, which auto-assess on an earlier
    // import may have written before the plan itself arrived; a reader-brought plan outranks the
    // placeholder seed, never reader-confirmed, coach-written or earlier imported content
    // (applyImportedSpec checks the fields themselves, not just the seeded flag, and keeps
    // tombstoned fields cleared). An approved spec is never rewritten here either.
    // Otherwise the deterministic seed fills empty fields from the assessment,
    // confirmed context and See answers, so Spec and export are populated whenever context exists.
    let specWrite = null;
    if (!(await currentSpecApproved(tx, project))) {
      for (const i of [...imports].reverse()) {
        if (i.kind !== 'spec') continue;
        const found = specFromText(i.text);
        if (!found) continue;
        const applied = applyImportedSpec({ existing: project.spec, meta: project.spec_meta, imported: found, at,
          assumptions: assessment.assumptions.map((a) => a.text), conflicts: assessment.conflicts.map((c) => c.topic) });
        if (applied) { specWrite = { ...applied, source: 'imported-spec' }; break; }
      }
      if (!specWrite) {
        const seeded = seedSpec({ existing: project.spec, existingMeta: project.spec_meta || null, confirmed: coachState(project).confirmed, assessment, see, at });
        if (seeded) specWrite = { spec: seeded.spec, meta: seeded.meta, source: 'context-seed' };
      }
    }
    const assessState = { status: 'assessed', reason: null, message: 'Read and checked.', importIds: stored.importIds, jobId: String(job.id), updatedAt: at };
    const rev = Number(project.spec_rev || 0) + 1;
    await tx(`UPDATE projects SET assessment = $2::jsonb, adaptive = $3::jsonb, quest = $4::jsonb, see = $5::jsonb, updated_at = $6::timestamptz, assessment_state = $7::jsonb
      ${specWrite ? ', spec = $8::jsonb, spec_rev = $9, spec_meta = $10::jsonb' : ''} WHERE id = $1`,
    [job.project_id, JSON.stringify(stored), JSON.stringify({ answers: {}, at }), JSON.stringify(quest), see ? JSON.stringify(see) : null, at, JSON.stringify(assessState),
      ...(specWrite ? [JSON.stringify(specWrite.spec), rev, JSON.stringify(specWrite.meta)] : [])]);
    if (specWrite) {
      await recordSpecRevision(tx, { id: ctx.uuid(), projectId: job.project_id, rev, spec: specWrite.spec, source: specWrite.source, at });
      await appendEntry(tx, specRevisionEntry({ projectId: job.project_id, rev, spec: specWrite.spec, source: specWrite.source, at }));
    }
    // Attach-first, this assessment IS the See first response: it carries the same
    // structured sections (established / assumptions / open questions, from the
    // assessment just stored) and its settled reply cost as a coach first reply.
    const firstAi = await isFirstAiEntry(tx, job.project_id, 'see');
    await appendEntry(tx, {
      projectId: job.project_id, stage: 'see', kind: 'system', author: 'ai', jobId: job.id, at,
      body: 'Read what you brought and checked it against your idea.',
      dedupeKey: `assessment:${at}`,
      meta: { importIds: stored.importIds,
        sections: completeSections(null, { ...project, assessment: stored,
          spec: specWrite?.spec ?? project.spec, spec_meta: specWrite?.meta ?? project.spec_meta }),
        ...(firstAi ? { firstResponse: true } : {}),
        ...(cost?.costMicros != null ? { costMicros: cost.costMicros } : {}) },
    });
  });
  await finishJob(ctx, job, 'done', { result: { ...assessment, ...cost } });
}

// One vision read of an uploaded image, charged to See. The text it returns is stored by the file route as an import.
async function runImportVision(ctx, job) {
  const image = VISION_IMAGES.get(String(job.id));
  if (!image) throw new JobStop('failed', 'image_gone', MESSAGES.imageGone);
  const request = importVisionRequest(job.input_json?.fileName);
  const inputBytes = Buffer.byteLength(request.system + request.user) + imageTokenEstimate(image.bytes, image.mime);
  const result = await callLadder(ctx, job, { call: 'import_vision', tier: 'fast', payer: 'reader', inputBytes,
    request: { ...request, image: { mime: image.mime, base64: Buffer.from(image.bytes).toString('base64') } } });
  stopOnModelKind(result);
  const text = String(result.text || '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim().slice(0, 4000);
  if (!text) throw new JobStop('failed', 'invalid_output', MESSAGES.imageUnread);
  await guard(ctx, job);
  await finishJob(ctx, job, 'done', { result: { text, ...(await jobCost(ctx, job)) } });
}

function nextQuestionOf(quest) {
  try { return nextQuestionFn(quest); } catch { return true; }
}
