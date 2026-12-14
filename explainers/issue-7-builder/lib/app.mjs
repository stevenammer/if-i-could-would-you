// The builder site's API (plan 6.10 plus CONTRACT v2), as one Web-standard handler: Request in, Response out.
// Netlify functions and dev-server.mjs both call it. Every /api/projects/:id route checks the cookie visitor owns the
// project (another visitor gets 404). Model text is data: the browser renders all of it with textContent.
import { randomBytes } from 'node:crypto';
import { CAPS, AGENT, reserveMicros, expectedMicros, limitFor } from './caps.mjs';
import { zipFiles } from './zip.mjs';
import { listIncidents, clearKillSwitch } from './engine/incidents.mjs';
import { reportFileAccess } from './engine/honey.mjs';
import { easternDay } from './eastern.mjs';
import { screenText, screenValue } from './privacy.mjs';
import { verifyTurnstile, TEST_SITE_KEY, TEST_SECRETS } from './turnstile.mjs';
import { normalizeSpec, specComplete, specProblems, specHash, recordSpecRevision, manualSpecMeta } from './spec.mjs';
import { ladderFor } from './providers/index.mjs';
import { runJob } from './jobs.mjs';
import { runPurge } from './purge.mjs';
import { MESSAGES } from './messages.mjs';
import { hashText, safeEqual, isDeployed } from './context.mjs';
import { registerStageRoutes, SPEC_TURN_MAX } from './stage-routes.mjs';
import { registerImportRoutes } from './import-routes.mjs';
import { stageOfKind, stageUsed, jobSpend } from './stages.mjs';
import { stageCap, STAGE_LIMITS } from './caps.mjs';
import { featuredGift, playPage } from './featured.mjs';
import { builderHeaders, DENIED_PERMISSIONS_POLICY } from './headers.mjs';
import { prepareExportDocument, isBundleHtmlPath } from './inject.mjs';
import { notifyReport } from './notify.mjs';
import { createDebrief, debriefOffered, debriefView } from './debrief.mjs';
import { appendEntrySafe, ensureBackfill, specRevisionEntry, snapshotQueued, queueSectionText, buildPlanEntry, queueResolutionEntry, queuedCount, resolveActiveStage, stageStatesFor, stageLockedExtra, firstResponseSections } from './thread.mjs';
import { loadContextPacket } from './imports.mjs';
import { renderBuildPlan, authorizedPlanText } from './buildplan.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Every API response carries the same framing/sniffing/referrer defenses as the static pages
// (function responses never see the _headers rules). JSON is never framed, scripted, or a form target.
const NO_STORE = { 'cache-control': 'private, no-store', 'x-robots-tag': 'noindex', 'permissions-policy': DENIED_PERMISSIONS_POLICY,
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff',
  'cross-origin-opener-policy': 'same-origin' };
const COOKIE = 'i7v';
const ACTIVE = ['queued', 'running'];
const SEND_JOB_KINDS = ['build', 'fix', 'agent_build', 'recheck'];
const REPORT_CATEGORIES = new Set(['scam', 'privacy', 'harassment', 'dangerous', 'copyright', 'other']);
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

class HttpError extends Error {
  constructor(status, code, message, extra = {}) { super(message); this.status = status; this.code = code; this.extra = extra; }
}
const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', ...NO_STORE, ...headers } });
const fail = (status, code, message, extra) => { throw new HttpError(status, code, message, extra); };

function randomCode(length) {
  const bytes = randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i++) out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  return out;
}

async function readJson(request, limit = 64 * 1024) {
  const text = await request.text();
  if (text.length > limit) fail(413, 'too_large', 'That was too much text.');
  if (!text) return {};
  try {
    const body = JSON.parse(text);
    if (!body || typeof body !== 'object' || Array.isArray(body)) fail(400, 'bad_json', 'Send a JSON object.');
    return body;
  } catch (error) {
    if (error instanceof HttpError) throw error;
    fail(400, 'bad_json', 'Send a JSON object.');
  }
}

function cookieValue(request, name) {
  const header = request.headers.get('cookie') || '';
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) {
      // A malformed percent-encoding is a corrupted cookie, not a 500: treat it as no cookie,
      // so the reader gets a fresh start instead of a scary error on every route.
      try { return decodeURIComponent(v.join('=')); } catch { return null; }
    }
  }
  return null;
}

// The platform IP (Netlify function context, passed as fallback) is the only trustworthy source:
// it keys the network cap and rate buckets, so client-supplied headers must never outrank it --
// rotating x-forwarded-for would otherwise mint unlimited network buckets whether or not the
// platform strips those headers. Headers are a local-dev fallback only, when no platform IP exists.
export function clientIp(request, fallback = '') {
  if (fallback && String(fallback).trim()) return String(fallback).trim();
  const nf = request.headers.get('x-nf-client-connection-ip');
  if (nf) return nf.trim();
  const xff = request.headers.get('x-forwarded-for');
  if (xff) return xff.split(',')[0].trim();
  return 'unknown';
}

// Best builds run under the engine worker's least-privilege role, which deliberately cannot
// read imports. The context packet is therefore assembled here, at job creation under the app
// role, frozen into the job input beside the approved spec, and rendered by the engine into
// the agent's spec file. The worker never queries imports.
async function bestContextInput(sql, project, queuedIncluded = []) {
  const packet = await loadContextPacket(sql, project, 12 * 1024, { includeQueued: false }).catch(() => null);
  const section = queueSectionText(queuedIncluded);
  const text = [packet?.text, section].filter(Boolean).join('\n\n');
  if (!text) return {};
  const manifest = { ...(packet?.manifest || { included: [], omitted: [] }), queuedCommentIds: queuedIncluded.map((c) => c.id) };
  return { context: { text, manifest } };
}

// Queued-comment snapshot for one authorized build/fix (Track C): taken before the job exists
// so the snapshot rides in the job input (the running job is never mutated by later comments),
// surfaced verbatim in the build-plan thread entry once the approval claim wins, with any
// overflow explicitly deferred. Resolution (addressed/returned) is appended at job finish.
async function queueSnapshotFor(sql, project) {
  try { return await snapshotQueued(sql, project.id); } catch { return { included: [], deferred: [] }; }
}
async function threadBuildPlan(ctx, sql, project, { jobId, tier, operation, snapshot, planText = null, proposalEntryId = null }) {
  await ensureBackfill(sql, project).catch((e) => ctx.log?.('thread backfill failed', e?.message));
  // The Build stage's first entry carries the same sections shape as See/Spec/Spend,
  // disclosing the actual assumptions and open questions still on record. "None
  // block this build" is said only when there genuinely are none recorded.
  const priorPlan = await sql(`SELECT 1 FROM thread_entries WHERE project_id = $1 AND stage = 'build'
    AND kind = 'revision' AND meta->>'buildPlan' = 'true' LIMIT 1`, [project.id]).catch(() => [1]);
  const sections = priorPlan.length ? null : firstResponseSections(project, {
    empty: { assumptions: 'No assumptions block this build.', openQuestions: 'No open questions block this build.' },
  });
  await appendEntrySafe(sql, buildPlanEntry({
    projectId: project.id, jobId, tier, operation, specRev: Number(project.spec_rev),
    included: snapshot.included, deferred: snapshot.deferred, at: ctx.clock.now().toISOString(),
    planText, proposalEntryId, sections,
  }), ctx.log);
  // A discussed proposal applied by this authorization is marked applied (append-only, like
  // queue resolutions), so it can never be applied twice and the thread shows when it landed.
  if (proposalEntryId) {
    await appendEntrySafe(sql, {
      projectId: project.id, stage: 'build', kind: 'system', author: 'system', jobId,
      at: ctx.clock.now().toISOString(),
      body: 'The discussed plan revision was applied by your authorization and is the plan for this build.',
      dedupeKey: `job:${jobId}:plan-applied`, meta: { planApplied: true, entryIds: [proposalEntryId] },
    }, ctx.log);
  }
  if (snapshot.deferred.length) {
    await appendEntrySafe(sql, queueResolutionEntry({
      projectId: project.id, jobId, status: 'deferred',
      entryIds: snapshot.deferred.map((c) => c.id), seqs: snapshot.deferred.map((c) => c.seq),
      reason: snapshot.deferred[0].reason, at: ctx.clock.now().toISOString(),
    }), ctx.log);
  }
}

export function createBuilderApp(ctx) {
  const { sql, clock } = ctx;
  const nowIso = () => clock.now().toISOString();
  // A bundle version's preview carries its capability in the path (CONTRACT v3 11.3); a single file keeps ?cap=.
  const rawFor = (v) => (v.files ? `${ctx.giftOrigin}/raw/${v.id}/c/${ctx.previewCap(v.id, 2 * 3600, v.preview_epoch)}/` : ctx.rawUrl(v.id, v.preview_epoch));
  const agentMaxMicros = Number(ctx.env.AGENT_MAX_MICROS) > 0 ? Math.floor(Number(ctx.env.AGENT_MAX_MICROS)) : AGENT.maxMicros;
  const fileList = (v) => (v.files ? v.files.map((f) => ({ path: f.path, bytes: f.bytes })) : [{ path: 'index.html', bytes: Buffer.byteLength(v.raw || v.html || '') }]);

  // Server-side session lifetime: 1 year, sliding (Steven, Dec 13: leave the 1-year cookie
  // alone, no shortening). Logout/revocation still kills it at once, and the cookie's own
  // Max-Age (also 1 year) no longer decides anything on its own.
  const SESSION_MS = 365 * 86400_000;
  async function visitorOf(request) {
    const token = cookieValue(request, COOKIE);
    if (!token || token.length > 200) return null;
    const rows = await sql('SELECT * FROM visitors WHERE token_hash = $1', [hashText(`visitor|${token}`)]);
    const visitor = rows[0];
    if (!visitor || visitor.session_revoked_at) return null;
    const expires = visitor.session_expires_at ? new Date(visitor.session_expires_at).getTime() : null;
    if (expires !== null && expires <= clock.now().getTime()) return null;
    // Slide the horizon, at most one write per ~10 days of activity (or once for a legacy row).
    if (expires === null || expires - clock.now().getTime() < SESSION_MS - 10 * 86400_000) {
      const until = new Date(clock.now().getTime() + SESSION_MS).toISOString();
      await sql('UPDATE visitors SET session_expires_at = $2::timestamptz WHERE id = $1', [visitor.id, until]).catch(() => {});
      visitor.session_expires_at = until;
    }
    return visitor;
  }
  // Every AI-capable route refuses a missing or under-18 session (round 10 #8).
  async function adult(request) {
    const visitor = await visitorOf(request);
    if (!visitor) fail(401, 'no_session', 'Start from the first page in this browser.');
    if (visitor.under18) fail(403, 'under18', 'Live AI building here is for adults.');
    return visitor;
  }
  async function ownProject(visitor, id) {
    if (!UUID.test(id)) fail(404, 'not_found', 'This looks like a different browser. Open the link where you started.');
    const rows = await sql('SELECT * FROM projects WHERE id = $1 AND visitor_id = $2', [id, visitor.id]);
    if (!rows.length) fail(404, 'not_found', 'This looks like a different browser. Open the link where you started.');
    return rows[0];
  }
  // Stage locking (Dec 12): only the active stage accepts writes; completed and future
  // stages refuse with 409 stage_locked carrying the stage states.
  async function requireStage(project, allowed, query = sql) {
    const activeStage = await resolveActiveStage(query, project);
    if (!allowed.includes(activeStage)) {
      fail(409, 'stage_locked', 'That stage is locked. Finish the current stage first; earlier stages stay as they are.', stageLockedExtra(activeStage));
    }
    return activeStage;
  }
  // A second tab can advance while a body or an attachment is being read. Perform
  // the last stage check under the same project lock as advance, through the write.
  function stageWrite(project, allowed, write) {
    return sql.transaction(async (tx) => {
      const [fresh] = await tx('SELECT * FROM projects WHERE id = $1 AND visitor_id = $2 FOR UPDATE', [project.id, project.visitor_id]);
      if (!fresh) fail(404, 'not_found', 'Open the project in the browser where you started.');
      await requireStage(fresh, allowed, tx);
      return write(tx, fresh);
    });
  }
  function rate(request, bucket, limit, windowMs = 60_000) {
    if (!ctx.rateOk(bucket, clientIp(request, request.__ip), limit, windowMs)) fail(429, 'rate_limited', 'Slow down a little and try again in a minute.');
  }
  async function turnstile(request, token, action) {
    let hostname = null;
    try { hostname = ctx.builderOrigin ? new URL(ctx.builderOrigin).hostname : null; } catch { hostname = null; }
    const result = await verifyTurnstile({ secret: ctx.env.TURNSTILE_SECRET, token, ip: clientIp(request, request.__ip), action, hostname });
    if (!result.ok) fail(403, 'turnstile', "We couldn't check you're a person. Try again, or open this page in your real browser.");
  }
  function privacyCheck(value) {
    const kind = screenValue(value);
    if (kind) fail(400, 'private_info', 'That looks like private information. Keep private stuff private. Use a nickname or make up the details.', { kind });
  }
  // The blocking active job. A discussion job (Spend/Build conversation) never blocks:
  // the reader can ask the coding agent why while a build runs, and can authorize a build
  // while a discussion reply is still being written. Discussion concurrency is bounded in
  // its own route (one at a time), and every call still reserves through the ledger caps.
  async function activeJob(projectId) {
    const rows = await sql(`SELECT * FROM jobs WHERE project_id = $1 AND status IN ('queued', 'running') AND kind <> 'discuss' ORDER BY seq DESC LIMIT 1`, [projectId]);
    return rows[0] || null;
  }
  async function currentVersion(project) {
    if (!project.current_version) return null;
    const rows = await sql('SELECT * FROM versions WHERE project_id = $1 AND n = $2', [project.id, project.current_version]);
    return rows[0] || null;
  }

  // Deletes a visitor's projects and stops their jobs (under-18 mark, or a DELETE).
  async function deleteProject(projectId) {
    await sql(`UPDATE jobs SET status = 'failed', error_code = 'deleted', finished_at = $2::timestamptz WHERE project_id = $1 AND status IN ('queued', 'running')`, [projectId, nowIso()]);
    await sql('DELETE FROM projects WHERE id = $1', [projectId]);
  }

  function stepOf(project, version, job, share) {
    if (share) return 'give';
    if (job && ACTIVE.includes(job.status) && SEND_JOB_KINDS.includes(job.kind)) return 'send';
    // CONTRACT v4: a reader who spends from the Send page (a turn with their own budget) comes back to that page.
    if (job && SEND_JOB_KINDS.includes(job.kind) && job.approved_budget !== null && job.approved_budget !== undefined) return 'send';
    if (version) return 'try';
    if (job && SEND_JOB_KINDS.includes(job.kind) && ['failed', 'blocked', 'safety_rule', 'resting'].includes(job.status)) return 'send';
    if (project.spec && specComplete(project.spec)) return 'approve';
    if (project.see && Array.isArray(project.see.answers) && project.see.answers.filter((a) => a.trim()).length === 3) return 'spec';
    return 'see';
  }

  async function projectView(project, visitor) {
    const version = await currentVersion(project);
    const versions = await sql('SELECT n, moderation, summary, taken_down, created_at FROM versions WHERE project_id = $1 ORDER BY n', [project.id]);
    // The step follows the last Send job; a search or helper pass on See or Spec doesn't move the reader along.
    const jobs = await sql(`SELECT j.*, a.budget_micros AS approved_budget FROM jobs j LEFT JOIN approvals a ON a.id = j.approval_id
      WHERE j.project_id = $1 AND j.kind IN ('build', 'fix', 'agent_build', 'recheck', 'spec_turn') ORDER BY j.seq DESC LIMIT 1`, [project.id]);
    const shareRows = version ? await sql('SELECT * FROM shares WHERE version_id = $1 AND disabled = false', [version.id]) : [];
    const share = shareRows[0] && new Date(shareRows[0].expires_at) > clock.now() ? shareRows[0] : null;
    const remaining = await ctx.ledger.personRemaining(visitor.id);
    const activeStage = await resolveActiveStage(sql, project);
    return {
      activeStage, stageStates: stageStatesFor(activeStage),
      id: project.id, skin: project.skin, see: project.see, spec: project.spec,
      specComplete: project.spec ? specComplete(project.spec) : false,
      specProblems: project.spec ? specProblems(project.spec) : ['spec'],
      specHash: project.spec ? specHash(project.spec) : null, specRev: Number(project.spec_rev),
      coach: project.coach, coachTurns: project.coach_turns, turnsLeft: Math.max(0, 6 - project.coach_turns),
      currentVersion: project.current_version, versions: versions.map((v) => ({ n: v.n, moderation: v.moderation, summary: v.summary, takenDown: v.taken_down, createdAt: v.created_at })),
      moderation: version ? version.moderation : null,
      rawUrl: version && !version.taken_down && version.moderation !== 'prohibited' ? rawFor(version) : null,
      files: version ? fileList(version) : null,
      // A Best (bundle) version can only be fixed with Best; the client needs this
      // plainly, since files lists a single index.html for Fast versions too.
      bundle: Boolean(version?.files),
      share: share ? { shareId: share.id, url: `${ctx.giftOrigin}/g/${share.id}`, expiresAt: new Date(share.expires_at).toISOString() } : null,
      keep: project.keep, fixesSinceConfirm: project.fixes_since_confirm,
      freeRecoveriesLeft: Math.max(0, CAPS.freeRecoveries - visitor.free_recoveries_used),
      budget: { personCapMicros: CAPS.person, remainingMicros: remaining },
      step: stepOf(project, version, jobs[0], share),
      job: jobs[0] ? { id: jobs[0].id, kind: jobs[0].kind, status: jobs[0].status, budgeted: jobs[0].approved_budget !== null && jobs[0].approved_budget !== undefined } : null,
    };
  }

  async function createJob(project, visitor, request, { kind, key, tier = 'fast', targetVersion = null, approvalId = null, input, stage = null, budgetMicros = null }, query = sql) {
    const id = ctx.uuid();
    const ip = clientIp(request, request.__ip);
    const day = easternDay(clock.now());
    // ON CONFLICT DO NOTHING, not a caught unique violation: createJob also runs
    // inside the locked send-job transaction, where a 23505 would abort the
    // transaction and the existing-job lookup with it.
    const insert = (q) => q(`INSERT INTO jobs (id, project_id, visitor_id, kind, idempotency_key, tier, target_version, approval_id, spec_rev, input_json, net_hash, net48_hash, created_at, stage, budget_micros)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11, $12, $13::timestamptz, $14, $15)
      ON CONFLICT (idempotency_key) WHERE status IN ('queued', 'running', 'done', 'check_pending') DO NOTHING RETURNING id`,
    [id, project.id, visitor.id, kind, key, tier, targetVersion, approvalId, project.spec_rev, JSON.stringify(input), ctx.netHash(ip, day), ctx.net48Hash(ip), nowIso(),
      stageOfKind(kind, stage), budgetMicros]);
    // Assessment and vision are billed to See but may run on attachments in
    // any stage. A coach/search job belongs to its particular active stage.
    const steering = ['quest_coach', 'quest_extract', 'see_assist', 'spec_turn', 'spec_revise', 'search'].includes(kind);
    const inserted = steering ? await stageWrite(project, [stageOfKind(kind, stage)], insert) : await insert(query);
    if (!inserted.length) {
      const rows = await query(`SELECT id FROM jobs WHERE idempotency_key = $1 AND status IN ('queued', 'running', 'done', 'check_pending')`, [key]);
      if (rows.length) return { id: rows[0].id, existing: true };
      throw new Error('job insert conflicted with no live job to return');
    }
    return { id, existing: false };
  }

  async function hourlyBuildLimits(request) {
    const since = new Date(clock.now().getTime() - 3600_000).toISOString();
    const site = await sql(`SELECT COUNT(*)::int AS n FROM jobs WHERE kind IN ('build', 'fix', 'agent_build') AND created_at > $1::timestamptz`, [since]);
    if (site[0].n >= CAPS.hourlyBuildsSite) fail(429, 'busy', "It's busy right now. Try again in a few minutes.");
    const n48 = ctx.net48Hash(clientIp(request, request.__ip));
    if (!n48) return;
    const mine = await sql(`SELECT COUNT(*)::int AS n FROM jobs WHERE kind IN ('build', 'fix', 'agent_build') AND created_at > $1::timestamptz AND net48_hash = $2`, [since, n48]);
    if (mine[0].n >= CAPS.hourlyBuilds48) fail(429, 'rate_limited', "That's a lot of builds from your network this hour. Try again later.");
  }

  // Build/fix job creation under advisory locks (redteam B6/B8): the hourly
  // site/network counts, the per-project send-turn count and the proposal
  // single-apply check are recounted inside the same transaction that inserts
  // the job, so parallel submissions cannot all pass a check-then-create gap.
  // Lock order is fixed: hourly site, hourly network, project turns, proposal.
  async function createSendJobLocked(project, visitor, request, jobArgs, proposalEntryId = null) {
    const since = new Date(clock.now().getTime() - 3600_000).toISOString();
    const n48 = ctx.net48Hash(clientIp(request, request.__ip));
    return sql.transaction(async (tx) => {
      await tx('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', ['hourly-builds:site']);
      const site = await tx(`SELECT COUNT(*)::int AS n FROM jobs WHERE kind IN ('build', 'fix', 'agent_build') AND created_at > $1::timestamptz`, [since]);
      if (site[0].n >= CAPS.hourlyBuildsSite) fail(429, 'busy', "It's busy right now. Try again in a few minutes.");
      if (n48) {
        await tx('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`hourly-builds:${n48}`]);
        const mine = await tx(`SELECT COUNT(*)::int AS n FROM jobs WHERE kind IN ('build', 'fix', 'agent_build') AND created_at > $1::timestamptz AND net48_hash = $2`, [since, n48]);
        if (mine[0].n >= CAPS.hourlyBuilds48) fail(429, 'rate_limited', "That's a lot of builds from your network this hour. Try again later.");
      }
      await tx('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`send-turns:${project.id}`]);
      const turns = await tx(`SELECT COUNT(*)::int AS n FROM jobs WHERE project_id = $1 AND kind IN ('build', 'fix', 'agent_build')`, [project.id]);
      if (turns[0].n >= STAGE_LIMITS.sendTurns) fail(409, 'send_turn_cap', "That's 20 tries on this gift. Start a new one to keep going.");
      if (proposalEntryId) {
        await tx('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`proposal:${proposalEntryId}`]);
        const applied = await tx(`SELECT id FROM jobs WHERE project_id = $1 AND input_json->>'proposalEntryId' = $2
          UNION ALL SELECT id FROM thread_entries WHERE project_id = $1 AND meta->>'planApplied' = 'true' AND meta->'entryIds' @> $3::jsonb LIMIT 1`,
          [project.id, proposalEntryId, JSON.stringify([proposalEntryId])]);
        if (applied.length) fail(409, 'plan_applied', 'That plan revision was already applied by an earlier authorization.');
      }
      return createJob(project, visitor, request, jobArgs, tx);
    });
  }

  async function refuseIfResting() {
    const reason = await ctx.restReason();
    if (reason) fail(423, 'resting', MESSAGES.resting, { reason });
  }

  // ------------------------------------------------------------------ routes

  const routes = [];
  const on = (method, pattern, handler) => routes.push({ method, pattern, handler });

  on('GET', /^\/api\/config$/, async () => {
    const reason = await ctx.restReason();
    const secret = ctx.env.TURNSTILE_SECRET || '';
    const testMode = !ctx.env.TURNSTILE_SITE_KEY || Object.values(TEST_SECRETS).includes(secret);
    return json(200, {
      turnstileSiteKey: ctx.env.TURNSTILE_SITE_KEY || TEST_SITE_KEY, turnstileTestMode: testMode,
      giftOrigin: ctx.giftOrigin, resting: Boolean(reason), restReason: reason,
      personCapMicros: CAPS.person,
      expected: { fast: expectedMicros({ call: 'build', tier: 'fast', inputBytes: 4000 }), best: agentMaxMicros },
    });
  });

  // CONTRACT L1 section 2: /play/<slug> is a page on the builder origin (no session, no age gate, no build) with the
  // gift in a sandboxed frame from the gift origin, the same frame the gift site's own /play/<slug> uses.
  on('GET', /^\/play\/([a-z0-9-]{1,40})\/?$/, async (_request, [slug]) => {
    const gift = featuredGift(slug);
    if (!gift) return json(404, { error: 'not_found', message: "There's no gift by that name." });
    return new Response(playPage(gift, ctx.builderOrigin, ctx.giftOrigin, '/app.css'), { status: 200, headers: { ...builderHeaders(ctx), 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
  });

  on('GET', /^\/api\/session$/, async (request) => {
    const visitor = await visitorOf(request);
    if (!visitor) return json(200, { session: false });
    const rows = visitor.under18 ? [] : await sql('SELECT * FROM projects WHERE visitor_id = $1 ORDER BY updated_at DESC LIMIT 1', [visitor.id]);
    return json(200, { session: true, adult: !visitor.under18, project: rows[0] ? { id: rows[0].id, step: (await projectView(rows[0], visitor)).step } : null });
  });

  on('POST', /^\/api\/session$/, async (request) => {
    rate(request, 'session', 20);
    const body = await readJson(request, 4096);
    if (typeof body.adult !== 'boolean') fail(400, 'bad_request', 'Answer the age question.');
    await turnstile(request, body.turnstileToken, 'session');
    const ip = clientIp(request, request.__ip);
    let visitor = await visitorOf(request);
    let token = cookieValue(request, COOKIE);
    if (visitor) {
      if (body.adult === false && !visitor.under18) {
        await sql('UPDATE visitors SET under18 = true WHERE id = $1', [visitor.id]);
        // A running job stops and the project is deleted (CONTRACT v2, plan 6.15).
        const projects = await sql('SELECT id FROM projects WHERE visitor_id = $1', [visitor.id]);
        for (const p of projects) await deleteProject(p.id);
        visitor.under18 = true;
      }
    } else {
      token = randomBytes(32).toString('base64url');
      visitor = { id: ctx.uuid(), under18: body.adult === false };
      await sql('INSERT INTO visitors (id, token_hash, net_hash, under18, created_at, session_expires_at) VALUES ($1, $2, $3, $4, $5::timestamptz, $6::timestamptz)',
        [visitor.id, hashText(`visitor|${token}`), ctx.netHash(ip, easternDay(clock.now())), visitor.under18, nowIso(),
          new Date(clock.now().getTime() + SESSION_MS).toISOString()]);
    }
    // Secure whenever this could be production -- https origin, a deployed environment, or an
    // https request -- never silently dropped because BUILDER_ORIGIN was unset. Plain-http local
    // dev is the only place it is omitted (a Secure cookie would never come back there).
    const secure = (/^https:/i.test(ctx.builderOrigin) || isDeployed(ctx.env) || /^https:/i.test(request.url)) ? '; Secure' : '';
    return json(200, { ok: true, adult: !visitor.under18 }, { 'set-cookie': `${COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000${secure}` });
  });

  // Logout revokes the session server-side at once: the token hash is rotated to a value nobody
  // holds and the row is marked revoked, so a copied cookie dies everywhere, not just here.
  on('POST', /^\/api\/session\/logout$/, async (request) => {
    rate(request, 'session', 20);
    await readJson(request, 1024).catch(() => ({}));
    const visitor = await visitorOf(request);
    if (visitor) {
      await sql('UPDATE visitors SET session_revoked_at = $2::timestamptz, token_hash = $3 WHERE id = $1',
        [visitor.id, nowIso(), hashText(`revoked|${visitor.id}|${randomBytes(32).toString('base64url')}`)]);
    }
    const secure = (/^https:/i.test(ctx.builderOrigin) || isDeployed(ctx.env) || /^https:/i.test(request.url)) ? '; Secure' : '';
    return json(200, { ok: true, session: false },
      { 'set-cookie': `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}` });
  });

  on('POST', /^\/api\/projects$/, async (request) => {
    const visitor = await adult(request);
    rate(request, 'projects', 20);
    // Per-visitor project quota: row creation is bounded even for a scripted session that stays
    // under every burst limit. Generous for a person making presents; projects are kept
    // indefinitely, so this quota (not a purge) is what bounds row growth per browser.
    const mine = await sql('SELECT COUNT(*)::int AS n FROM projects WHERE visitor_id = $1', [visitor.id]);
    if (mine[0].n >= 50) fail(429, 'project_quota', "That's a lot of presents in progress. Finish or delete one, then start another.");
    const body = await readJson(request, 4096);
    const skin = body.skin === 'terminal' ? 'terminal' : 'forum';
    const id = ctx.uuid();
    // New projects start persisted in See; only an advance (or a build authorization)
    // moves them, so saving See answers never silently locks the See stage.
    await sql("INSERT INTO projects (id, visitor_id, skin, active_stage, created_at, updated_at) VALUES ($1, $2, $3, 'see', $4::timestamptz, $4::timestamptz)", [id, visitor.id, skin, nowIso()]);
    await ctx.event('project_started', id);
    return json(201, { id });
  });

  on('GET', /^\/api\/projects\/([^/]+)$/, async (request, [id]) => {
    const visitor = await adult(request);
    const project = await ownProject(visitor, id);
    return json(200, await projectView(project, visitor));
  });

  on('PATCH', /^\/api\/projects\/([^/]+)$/, async (request, [id]) => {
    const visitor = await adult(request);
    const project = await ownProject(visitor, id);
    const body = await readJson(request, 4096);
    if (body.skin === 'forum' || body.skin === 'terminal') await sql('UPDATE projects SET skin = $2 WHERE id = $1', [project.id, body.skin]);
    return json(200, { ok: true });
  });

  on('DELETE', /^\/api\/projects\/([^/]+)$/, async (request, [id]) => {
    const visitor = await visitorOf(request);
    if (!visitor) fail(401, 'no_session', 'Start from the first page in this browser.');
    const project = await ownProject(visitor, id);
    await deleteProject(project.id); // shares and versions go with it; the ledger keeps the dollars
    await ctx.event('project_deleted', null);
    return json(200, { ok: true, deleted: true });
  });

  // ------------------------------------------------------------------ CONTRACT L1 section 3: the debrief

  on('GET', /^\/api\/projects\/([^/]+)\/debrief$/, async (request, [id]) => {
    const visitor = await adult(request);
    const project = await ownProject(visitor, id);
    const rows = await sql(`SELECT * FROM debriefs WHERE project_id = $1 AND state = 'ready'`, [project.id]);
    if (!rows.length) return json(404, { error: 'no_debrief', message: 'No debrief yet.', offered: await debriefOffered(sql, project) });
    return json(200, debriefView(rows[0]));
  });

  on('POST', /^\/api\/projects\/([^/]+)\/debrief$/, async (request, [id]) => {
    rate(request, 'debrief', 6);
    const visitor = await adult(request);
    const project = await ownProject(visitor, id);
    rate(request, 'debrief', 6);
    await readJson(request, 1024);
    const existing = await sql(`SELECT * FROM debriefs WHERE project_id = $1 AND state = 'ready'`, [project.id]);
    if (existing.length) return json(200, debriefView(existing[0]));
    if (!(await debriefOffered(sql, project))) fail(409, 'not_ready', 'The debrief opens once a build has finished.');
    const { created, row } = await createDebrief(ctx, project, visitor, ctx.netHash(clientIp(request, request.__ip), easternDay(clock.now())));
    if (!row) fail(409, 'busy_project', 'Your debrief is still being written. Try again in a moment.');
    return json(created ? 201 : 200, debriefView(row));
  });

  // ------------------------------------------------------------------ CONTRACT L1 section 4: my builds

  on('GET', /^\/api\/builds$/, async (request) => {
    const visitor = await visitorOf(request);
    if (!visitor || visitor.under18) return json(200, { builds: [] });
    // Newest by last activity: the latest of the project's own edits and anything that happened in it (approvals,
    // builds and fixes, versions, shares, imports, the debrief, events).
    const rows = await sql(`SELECT * FROM (
        SELECT p.*, (SELECT COUNT(*) FROM debriefs d WHERE d.project_id = p.id AND d.state = 'ready')::int AS debriefs,
          GREATEST(p.updated_at, p.created_at,
            (SELECT MAX(a.created_at) FROM approvals a WHERE a.project_id = p.id),
            (SELECT MAX(GREATEST(j.created_at, COALESCE(j.started_at, j.created_at), COALESCE(j.finished_at, j.created_at))) FROM jobs j WHERE j.project_id = p.id),
            (SELECT MAX(v.created_at) FROM versions v WHERE v.project_id = p.id),
            (SELECT MAX(sh.created_at) FROM shares sh WHERE sh.project_id = p.id),
            (SELECT MAX(i.created_at) FROM imports i WHERE i.project_id = p.id),
            (SELECT MAX(d.created_at) FROM debriefs d WHERE d.project_id = p.id),
            (SELECT MAX(e.created_at) FROM events e WHERE e.project_id = p.id)) AS last_activity
        FROM projects p WHERE p.visitor_id = $1) x
      ORDER BY x.last_activity DESC, x.created_at DESC,
        (SELECT MAX(e.id) FROM events e WHERE e.project_id = x.id AND e.kind = 'project_started') DESC NULLS LAST LIMIT 100`, [visitor.id]);
    const builds = [];
    for (const p of rows) {
      const view = await projectView(p, visitor);
      let spent = 0;
      for (const stage of ['see', 'spec', 'send']) spent += await stageUsed(sql, p.id, stage);
      const answers = Array.isArray(p.see?.answers) ? p.see.answers : [];
      const title = p.spec?.title || (answers[0] ? `For ${answers[0]}` : '') || 'An unnamed gift';
      builds.push({ id: p.id, title: String(title).slice(0, 120), stage: view.step, updatedAt: new Date(p.last_activity).toISOString(),
        lastVersion: p.current_version ?? null, spentMicros: spent, hasDebrief: p.debriefs > 0 });
    }
    return json(200, { builds });
  });

  on('PUT', /^\/api\/projects\/([^/]+)\/see$/, async (request, [id]) => {
    const visitor = await adult(request);
    const project = await ownProject(visitor, id);
    const body = await readJson(request, 16 * 1024);
    await requireStage(project, ['see']);
    const answers = body.answers;
    if (!Array.isArray(answers) || answers.length !== 3 || answers.some((a) => typeof a !== 'string' || a.length > 1000)) fail(400, 'bad_request', 'Answer the three questions.');
    const see = { answers };
    for (const k of ['who', 'moment', 'idea']) if (typeof body[k] === 'string') see[k] = body[k].slice(0, 500);
    privacyCheck(see);
    await stageWrite(project, ['see'], (tx) => tx('UPDATE projects SET see = $2::jsonb, updated_at = $3::timestamptz WHERE id = $1', [project.id, JSON.stringify(see), nowIso()]));
    return json(200, { ok: true });
  });

  // One Spec coach turn, shared by POST /spec-turn and the thread composer (POST /thread/comment
  // in Spec): same resend guards, turn cap, privacy screen, stage budget and job. The reader's
  // comment writes through to the thread here; the coach's reply writes through in lib/jobs.mjs.
  async function startSpecTurn(project, visitor, request, message, turnInput = undefined) {
    await requireStage(project, ['spec']);
    const body = { message, ...(turnInput === undefined ? {} : { turn: turnInput }) };
    if (typeof body.message !== 'string' || !body.message.trim() || body.message.length > 2000) fail(400, 'bad_request', 'Say something to the coach first.');
    // A resend of a turn the server already has (the client sends its turn number) returns that turn's job.
    if (Number.isInteger(body.turn) && body.turn >= 1 && body.turn <= project.coach_turns) {
      const prior = await sql(`SELECT id FROM jobs WHERE idempotency_key = $1 ORDER BY seq DESC LIMIT 1`, [`${project.id}:turn:${body.turn}`]);
      if (prior.length) return { jobId: prior[0].id, existing: true };
    }
    // A double-tap from a client that sends no turn number: if the second post is read after the first turn already
    // finished, the server's own count has moved on. The last turn's job row says what was asked and when; the same
    // words within a few seconds are that turn again, not a new one.
    if (!Number.isInteger(body.turn) && project.coach_turns >= 1) {
      const since = new Date(clock.now().getTime() - 10_000).toISOString();
      const prior = await sql(`SELECT id FROM jobs WHERE idempotency_key = $1 AND input_json->>'message' = $2 AND created_at > $3::timestamptz
        ORDER BY seq DESC LIMIT 1`, [`${project.id}:turn:${project.coach_turns}`, body.message, since]);
      if (prior.length) return { jobId: prior[0].id, existing: true };
    }
    if (Number.isInteger(body.turn) && body.turn > project.coach_turns + 1) fail(409, 'stale_turn', 'Refresh and try that again.');
    const active = await activeJob(project.id);
    if (active && active.kind === 'spec_turn') return { jobId: active.id, existing: true };
    if (active) fail(409, 'busy_project', 'Wait for the build to finish first.');
    if (project.coach_turns >= 6) {
      fail(409, 'turn_cap', "That's six questions. Review the draft plan, make it simpler, or stop here.", { options: ['review', 'simplify', 'stop'] });
    }
    privacyCheck(body.message);
    // CONTRACT v4: coach turns count against the Spec cap, checked before any job exists.
    if ((await stageUsed(sql, project.id, 'spec')) + SPEC_TURN_MAX() > stageCap('spec', ctx.env)) fail(402, 'stage_cap', MESSAGES.stageCapSpec);
    await refuseIfResting();
    await ensureBackfill(sql, project);
    const turn = project.coach_turns + 1;
    // The job row comes first: its idempotency key (project + turn number) is unique while live, so two simultaneous
    // posts of the same turn get one job and one provider call. The turn counter moves only for the winner.
    const job = await createJob(project, visitor, request, { kind: 'spec_turn', key: `${project.id}:turn:${turn}`, input: { message: body.message, turn } });
    if (job.existing) return { jobId: job.id, existing: true };
    const bumped = await sql(`UPDATE projects SET coach_turns = coach_turns + 1, coach = coach || $3::jsonb, updated_at = $4::timestamptz
      WHERE id = $1 AND coach_turns = $2 RETURNING coach_turns`, [project.id, project.coach_turns, JSON.stringify([{ role: 'reader', text: body.message, at: nowIso() }]), nowIso()]);
    if (!bumped.length) {
      await sql(`UPDATE jobs SET status = 'failed', finished_at = $2::timestamptz WHERE id = $1 AND status = 'queued'`, [job.id, nowIso()]);
      fail(409, 'busy_project', 'Try that again.');
    }
    await appendEntrySafe(sql, {
      projectId: project.id, stage: 'spec', kind: 'comment', author: 'you', body: body.message,
      jobId: job.id, at: nowIso(), dedupeKey: `coach:spec:${Array.isArray(project.coach) ? project.coach.length : 0}`,
    }, ctx.log);
    ctx.enqueue(job.id);
    return { jobId: job.id, existing: false };
  }

  on('POST', /^\/api\/projects\/([^/]+)\/spec-turn$/, async (request, [id]) => {
    const visitor = await adult(request);
    const project = await ownProject(visitor, id);
    rate(request, 'spec_turn', 12);
    const body = await readJson(request, 8 * 1024);
    const turn = await startSpecTurn(project, visitor, request, body.message, body.turn);
    return json(202, turn.existing ? { jobId: turn.jobId, existing: true } : { jobId: turn.jobId });
  });

  on('PUT', /^\/api\/projects\/([^/]+)\/spec$/, async (request, [id]) => {
    const visitor = await adult(request);
    const project = await ownProject(visitor, id);
    const body = await readJson(request, 32 * 1024);
    await requireStage(project, ['spec']);
    if (!body.spec || typeof body.spec !== 'object' || Array.isArray(body.spec)) fail(400, 'bad_request', 'Send the plan.');
    const spec = normalizeSpec(body.spec);
    privacyCheck(spec);
    // A manual save (also how a starter plan is saved) makes every filled field
    // reader-confirmed (manualSpecMeta): seeded provenance ends, protectedFields names what
    // no automatic writer may replace, and a seeded field emptied here is tombstoned. Read and
    // written under the row lock, so a seed or coach draft landing mid-save cannot be
    // silently overwritten with stale provenance, or vice versa.
    const rev = await stageWrite(project, ['spec'], async (tx, fresh) => {
      const meta = manualSpecMeta({ existing: fresh.spec, meta: fresh.spec_meta, spec, at: nowIso() });
      // Any edit bumps the revision, which voids every earlier approval.
      const rows = await tx('UPDATE projects SET spec = $2::jsonb, spec_rev = spec_rev + 1, spec_meta = $3::jsonb, updated_at = $4::timestamptz WHERE id = $1 RETURNING spec_rev',
        [project.id, JSON.stringify(spec), JSON.stringify(meta), nowIso()]);
      const nextRev = Number(rows[0].spec_rev);
      await recordSpecRevision(tx, { id: ctx.uuid(), projectId: project.id, rev: nextRev, spec, source: 'manual', at: nowIso() });
      return nextRev;
    });
    await ensureBackfill(sql, project);
    await appendEntrySafe(sql, specRevisionEntry({ projectId: project.id, rev, spec, source: 'manual', at: nowIso() }), ctx.log);
    return json(200, { ok: true, complete: specComplete(spec), problems: specProblems(spec), specHash: specHash(spec), specRev: rev });
  });

  on('POST', /^\/api\/projects\/([^/]+)\/approve$/, async (request, [id]) => {
    rate(request, 'approve', 10);
    const visitor = await adult(request);
    const project = await ownProject(visitor, id);
    rate(request, 'approve', 12);
    const body = await readJson(request, 4096);
    const tier = body.tier === 'best' ? 'best' : body.tier === 'fast' || body.tier === undefined ? 'fast' : null;
    const operation = body.operation === 'fix' ? 'fix' : body.operation === 'build' || body.operation === undefined ? 'build' : null;
    if (!tier || !operation) fail(400, 'bad_request', 'Pick Fast or Best.');
    await requireStage(project, ['spend', 'build']);
    // Review->approve race (Dec 11 repair): the client may name the plan it reviewed, by hash
    // (expectedSpecHash, or specHash as the build call already sends) and/or revision (expectedSpecRev /
    // specRev). A mismatch refuses with 409 instead of silently approving a plan the reader never saw;
    // absent fields keep the old behavior exactly. The current hash/revision ride along so the client can
    // show the plan that is actually there.
    const hash = project.spec ? specHash(project.spec) : null;
    for (const field of ['expectedSpecHash', 'specHash']) {
      if (body[field] === undefined || body[field] === null) continue;
      if (typeof body[field] !== 'string' || !body[field]) fail(400, 'bad_request', 'Send the plan hash you reviewed, or leave it out.');
      if (body[field] !== hash) fail(409, 'spec_changed', 'The plan changed since you reviewed it. Look at the current plan and approve it again.', { specHash: hash, specRev: Number(project.spec_rev) });
    }
    for (const field of ['expectedSpecRev', 'specRev']) {
      if (body[field] === undefined || body[field] === null) continue;
      const rev = typeof body[field] === 'string' && /^\d+$/.test(body[field]) ? Number(body[field]) : body[field];
      if (!Number.isSafeInteger(rev) || rev < 0) fail(400, 'bad_request', 'Send the plan revision you reviewed, or leave it out.');
      if (rev !== Number(project.spec_rev)) fail(409, 'spec_changed', 'The plan changed since you reviewed it. Look at the current plan and approve it again.', { specHash: hash, specRev: Number(project.spec_rev) });
    }
    if (!project.spec || !specComplete(project.spec)) fail(400, 'spec_incomplete', 'The plan is missing something. Fill in every part first.', { problems: specProblems(project.spec) });
    if (operation === 'fix' && body.expectedSourceVersion !== undefined && body.expectedSourceVersion !== project.current_version) {
      fail(409, 'version_changed', 'The version changed. Reload and check the latest version before approving a fix.');
    }
    if (operation === 'fix' && !project.current_version) fail(409, 'no_version', 'Build it once before you fix it.');
    // CONTRACT v4 section 6: the reader's own budget for this turn, checked here and again at build or fix.
    let budgetMicros = null;
    if (body.budgetMicros !== undefined && body.budgetMicros !== null) {
      if (!Number.isSafeInteger(body.budgetMicros) || body.budgetMicros < 0) fail(400, 'bad_request', 'Set the budget in dollars and cents.');
      budgetMicros = body.budgetMicros;
    }
    await stages.checkTurn(project, visitor, { tier, operation, budgetMicros });
    const call = operation === 'fix' ? 'fix' : 'build';
    // The reader approves one provider and its maximum deduction. After a "reapprove" pause the client sends the
    // fallback provider the status named.
    // Best is the agent engine (CONTRACT v3): one approved maximum for the whole run, metered by its gateway.
    // One live approval per project+operation, expiring in 24 hours: a fresh approval supersedes
    // every unused earlier one (parallel approves serialize on the project lock and leave exactly
    // one usable), and an approval nobody spends dies instead of authorizing a build forever.
    const insertApproval = (approvalId, provider, maxMicros) => sql.transaction(async (tx) => {
      await tx('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`approve:${project.id}`]);
      await tx('DELETE FROM approvals WHERE project_id = $1 AND operation = $2 AND job_id IS NULL', [project.id, operation]);
      await tx(`INSERT INTO approvals (id, project_id, spec_hash, spec_rev, source_version, tier, operation, provider, max_micros, created_at, budget_micros, expires_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::timestamptz, $11, $12::timestamptz)`,
      [approvalId, project.id, hash, project.spec_rev, project.current_version, tier, operation, provider, maxMicros, nowIso(), budgetMicros,
        new Date(clock.now().getTime() + 24 * 3600_000).toISOString()]);
    });
    if (tier === 'best') {
      const approvalId = ctx.uuid();
      // Best: the reader's budget is the run's approved maximum, so the v3 gateway's run cap enforces it.
      const maxMicros = budgetMicros ?? agentMaxMicros;
      await insertApproval(approvalId, 'agent', maxMicros);
      await threadApproval(project, { approvalId, tier, operation, maxMicros });
      return json(201, { approvalId, specHash: hash, specRev: Number(project.spec_rev), tier, operation, provider: 'agent', engine: 'agent', expectedMicros: Math.min(AGENT.expectedMicros, maxMicros), maxMicros, budgetMicros: maxMicros, queuedComments: await queuedCount(sql, project.id).catch(() => null) });
    }
    const ladder = ladderFor(call, tier);
    const rung = body.provider === undefined ? ladder[0] : ladder.find((r) => r.rung === body.provider);
    if (!rung) fail(400, 'bad_request', "That AI isn't one of the choices.");
    const maxMicros = reserveMicros({ call, tier, inputBytes: limitFor(call, tier).maxInputBytes, price: rung.price });
    const approvalId = ctx.uuid();
    await insertApproval(approvalId, rung.rung, maxMicros);
    await threadApproval(project, { approvalId, tier, operation, maxMicros });
    const estimate = await stages.estimateView(project).catch(() => null);
    return json(201, { approvalId, specHash: hash, specRev: Number(project.spec_rev), tier, operation, provider: rung.rung, expectedMicros: expectedMicros({ call, tier, inputBytes: estimate?.inputBytes ?? 4000, price: rung.price }), estimate, maxMicros, budgetMicros: budgetMicros ?? maxMicros, queuedComments: await queuedCount(sql, project.id).catch(() => null) });
  });

  // Thread write-through for an approval (Spend it!): history first via backfill, then the
  // approval entry, deduped by approval id. Best-effort: the approval already exists.
  async function threadApproval(project, { approvalId, tier, operation, maxMicros }) {
    await ensureBackfill(sql, project).catch((e) => ctx.log?.('thread backfill failed', e?.message));
    await appendEntrySafe(sql, {
      projectId: project.id, stage: 'spend', kind: 'system', author: 'you', at: nowIso(),
      body: `Plan approved for a ${tier === 'best' ? 'Best' : 'Fast'} ${operation} (revision ${Number(project.spec_rev)}).`,
      specRev: Number(project.spec_rev), dedupeKey: `approval:${approvalId}`,
      meta: { approvalId, tier, operation, maxMicros },
    }, ctx.log);
  }

  // The plan artifact for one explicit authorization (Build conversation): either the
  // discussed proposal the reader named (applyProposalEntryId — discussion alone never
  // applies anything; this authorization is the act that does), or a fresh render of the
  // same artifact from the approved spec and the queued snapshot. The returned text is
  // frozen into the job input and posted verbatim as the Build living post.
  async function planArtifactFor(project, { tier, operation, snapshot, report = null, applyProposalEntryId = null }) {
    if (applyProposalEntryId !== null && applyProposalEntryId !== undefined) {
      if (typeof applyProposalEntryId !== 'string' || !UUID.test(applyProposalEntryId)) {
        fail(400, 'bad_request', 'That plan revision does not look right. Refresh and try again.');
      }
      const rows = await sql(`SELECT * FROM thread_entries WHERE id = $1 AND project_id = $2`, [applyProposalEntryId, project.id]);
      const proposal = rows[0];
      if (!proposal || !proposal.meta?.proposedPlan) fail(404, 'not_found', "That discussed plan revision isn't here anymore. Comment again and I'll propose a fresh one.");
      // The applied record is the authorizing job itself (its input names the
      // proposal, written in the job-creation transaction), with the thread
      // marker as a second witness - a failed best-effort marker append can no
      // longer make a proposal apply twice (redteam B8).
      const applied = await sql(`SELECT id FROM jobs WHERE project_id = $1 AND input_json->>'proposalEntryId' = $2
        UNION ALL SELECT id FROM thread_entries WHERE project_id = $1 AND meta->>'planApplied' = 'true'
        AND meta->'entryIds' @> $3::jsonb LIMIT 1`, [project.id, applyProposalEntryId, JSON.stringify([applyProposalEntryId])]);
      if (applied.length) fail(409, 'plan_applied', 'That plan revision was already applied by an earlier authorization.');
      if (Number(proposal.meta.specRev ?? proposal.spec_rev) !== Number(project.spec_rev)) {
        fail(409, 'plan_changed', 'The plan changed since that revision was discussed. Look at the current plan and discuss it again before applying.');
      }
      if (proposal.meta.currentVersion !== undefined && proposal.meta.currentVersion !== null
          && Number(proposal.meta.currentVersion) !== Number(project.current_version)) {
        fail(409, 'plan_changed', 'A newer version was built since that revision was discussed. Look at the current version and discuss it again before applying.');
      }
      return { planText: authorizedPlanText(proposal.body, { tier, operation, specRev: project.spec_rev }), proposalEntryId: applyProposalEntryId };
    }
    let manifest = null;
    try { manifest = (await loadContextPacket(sql, project, 12 * 1024, { includeQueued: false }))?.manifest || null; } catch { manifest = null; }
    try {
      return { planText: renderBuildPlan({ spec: project.spec, specRev: project.spec_rev, tier, operation,
        currentVersion: project.current_version || null, queuedIncluded: snapshot.included,
        queuedDeferred: snapshot.deferred, assessment: project.assessment || null, manifest, report }),
        proposalEntryId: null };
    } catch (error) {
      // Over the artifact bound: the short plan entry still names every queued comment, and
      // the job renders its own plan from spec+snapshot. Logged, never silent.
      ctx.log?.('build plan render failed', project.id, error?.message);
      return { planText: null, proposalEntryId: null };
    }
  }

  async function approvalFor(project, approvalId, operation) {
    if (typeof approvalId !== 'string' || !UUID.test(approvalId)) fail(400, 'approval_required', 'Approve the plan first.');
    const rows = await sql('SELECT * FROM approvals WHERE id = $1 AND project_id = $2', [approvalId, project.id]);
    if (!rows.length) fail(400, 'approval_required', 'Approve the plan first.');
    const approval = rows[0];
    if (approval.operation !== operation) fail(409, 'approval_mismatch', 'That approval was for something else. Approve again.');
    const expiresAt = approval.expires_at ? new Date(approval.expires_at).getTime()
      : new Date(approval.created_at).getTime() + 24 * 3600_000;
    if (!approval.job_id && expiresAt <= clock.now().getTime()) {
      fail(409, 'approval_expired', 'That approval expired. Approve the plan again to build it.');
    }
    return approval;
  }
  // A replay of an approval that already started its job returns that job. If the job is still
  // queued, its enqueue was lost (a refused or dropped background call), so enqueue it again:
  // returning it stuck would leave the reader polling a build nothing will ever run. A running
  // job is never re-enqueued; a repeat run after the provider started is the uncertain-failure
  // path, and a reload must not trip it.
  async function replayApprovalJob(approval) {
    if (!approval.job_id) return null;
    const rows = await sql('SELECT status FROM jobs WHERE id = $1', [approval.job_id]);
    if (rows[0]?.status === 'queued') ctx.enqueue(approval.job_id);
    return approval.job_id;
  }
  function checkApprovalCurrent(project, approval, body) {
    // An unused approval expires after a day (redteam B8): approving again is
    // one tap, and a stale approval cannot authorize a build the reader no
    // longer remembers approving. An approval that already started its job
    // still replays that job, however old.
    if (!approval.job_id && approval.created_at
        && clock.now().getTime() - new Date(approval.created_at).getTime() > 24 * 3600_000) {
      fail(409, 'approval_void', 'That approval is from a while ago. Approve the plan again to build it.');
    }
    if (Number(approval.spec_rev) !== Number(project.spec_rev) || approval.spec_hash !== specHash(project.spec || {})) {
      fail(409, 'approval_void', 'The plan changed after you approved it. Approve the new plan to build it.');
    }
    if (body.specHash !== undefined && body.specHash !== approval.spec_hash) fail(409, 'approval_void', 'The plan changed after you approved it. Approve the new plan to build it.');
    if (body.tier !== undefined && body.tier !== approval.tier) fail(409, 'approval_mismatch', 'That approval was for the other speed. Approve again.');
  }

  on('POST', /^\/api\/projects\/([^/]+)\/build$/, async (request, [id]) => {
    const visitor = await adult(request);
    const project = await ownProject(visitor, id);
    rate(request, 'build', 10);
    const body = await readJson(request, 8 * 1024);
    await turnstile(request, body.turnstileToken, 'build');
    await requireStage(project, ['spend', 'build']);
    const approval = await approvalFor(project, body.approvalId, 'build');
    // An approval for an older plan is void even if it already started a job: check it before the replay below.
    checkApprovalCurrent(project, approval, body);
    // A rebuild after a page refresh reuses the job its approval started.
    const replayJobId = await replayApprovalJob(approval);
    if (replayJobId) {
      await sql("UPDATE projects SET active_stage = 'build', updated_at = $2::timestamptz WHERE id = $1", [project.id, nowIso()]);
      return json(202, { jobId: replayJobId, existing: true });
    }
    const active = await activeJob(project.id);
    if (active) {
      if (active.approval_id === approval.id) return json(202, { jobId: active.id, existing: true });
      fail(409, 'busy_project', 'A build is already running. Wait for it to finish.', { jobId: active.id });
    }
    const turnBudget = approval.budget_micros === null || approval.budget_micros === undefined ? null : Number(approval.budget_micros);
    await stages.checkTurn(project, visitor, { tier: approval.tier, operation: 'build', budgetMicros: turnBudget });
    await refuseIfResting();
    await hourlyBuildLimits(request);
    const max = await sql('SELECT COALESCE(MAX(n), 0) AS n FROM versions WHERE project_id = $1', [project.id]);
    const target = Number(max[0].n) + 1;
    const kind = approval.tier === 'best' ? 'agent_build' : 'build';
    const snapshot = await queueSnapshotFor(sql, project);
    const artifact = await planArtifactFor(project, { tier: approval.tier, operation: 'build', snapshot, applyProposalEntryId: body.applyProposalEntryId });
    const job = await createSendJobLocked(project, visitor, request, { kind, key: `${project.id}:v${target}`, tier: approval.tier, targetVersion: target, approvalId: approval.id, input: { spec: project.spec, payer: 'reader', queuedComments: snapshot.included, queuedDeferred: snapshot.deferred.map((c) => c.id), ...(artifact.planText ? { buildPlan: artifact.planText } : {}), ...(artifact.proposalEntryId ? { proposalEntryId: artifact.proposalEntryId } : {}), ...(kind === 'agent_build' ? await bestContextInput(sql, project, snapshot.included) : {}) },
      budgetMicros: approval.tier === 'fast' ? turnBudget : null }, artifact.proposalEntryId);
    const claimed = await sql('UPDATE approvals SET job_id = $2 WHERE id = $1 AND job_id IS NULL RETURNING id', [approval.id, job.id]);
    // Whoever inserted the job enqueues it, even when a concurrent submit won the approval claim:
    // the claim winner may hold an existing-job answer and enqueue nothing, which would strand it.
    if (!job.existing) {
      // Authorizing the build is the spend -> build advance.
      await sql("UPDATE projects SET active_stage = 'build', updated_at = $2::timestamptz WHERE id = $1", [project.id, nowIso()]);
      await threadBuildPlan(ctx, sql, project, { jobId: job.id, tier: approval.tier, operation: 'build', snapshot, planText: artifact.planText, proposalEntryId: artifact.proposalEntryId });
      await appendEntrySafe(sql, {
        projectId: project.id, stage: 'build', kind: 'system', author: 'system', jobId: job.id, at: nowIso(),
        body: `Build started (${approval.tier === 'best' ? 'Best' : 'Fast'}), from plan revision ${Number(project.spec_rev)}.`,
        specRev: Number(project.spec_rev), dedupeKey: `job:${job.id}:started`, meta: { jobKind: kind, tier: approval.tier },
      }, ctx.log);
      ctx.enqueue(job.id);
    }
    if (!claimed.length) {
      const again = await sql('SELECT job_id FROM approvals WHERE id = $1', [approval.id]);
      if (again[0]?.job_id) return json(202, { jobId: again[0].job_id, existing: true });
    }
    return json(202, { jobId: job.id, queuedApplied: snapshot.included.map((c) => c.id), queuedDeferred: snapshot.deferred.map((c) => c.id) });
  });

  on('POST', /^\/api\/projects\/([^/]+)\/fix$/, async (request, [id]) => {
    const visitor = await adult(request);
    const project = await ownProject(visitor, id);
    rate(request, 'build', 10);
    const body = await readJson(request, 16 * 1024);
    await turnstile(request, body.turnstileToken, 'build');
    const approval = await approvalFor(project, body.approvalId, 'fix');
    checkApprovalCurrent(project, approval, body);
    // After the approval checks, so a mismatched approval still says so; a fix itself
    // only runs in Build.
    await requireStage(project, ['build']);
    const replayJobId = await replayApprovalJob(approval);
    if (replayJobId) {
      await sql("UPDATE projects SET active_stage = 'build', updated_at = $2::timestamptz WHERE id = $1", [project.id, nowIso()]);
      return json(202, { jobId: replayJobId, existing: true });
    }
    if (!project.current_version) fail(409, 'no_version', 'Build it once before you fix it.');
    if (approval.source_version !== project.current_version) {
      fail(409, 'version_changed', 'The version changed after approval. Review it and approve a new fix.');
    }
    const report = {};
    for (const k of ['tapped', 'expected', 'got']) {
      if (typeof body[k] !== 'string' || !body[k].trim() || body[k].length > 1000) fail(400, 'bad_request', 'Tell the AI what you did, what you expected, and what actually happened.');
      report[k] = body[k];
    }
    if (typeof body.error === 'string') report.error = body.error.slice(0, 300);
    privacyCheck(report);
    const active = await activeJob(project.id);
    if (active) {
      if (active.approval_id === approval.id) return json(202, { jobId: active.id, existing: true });
      fail(409, 'busy_project', 'Something is already running. Wait for it to finish.', { jobId: active.id });
    }
    const turnBudget = approval.budget_micros === null || approval.budget_micros === undefined ? null : Number(approval.budget_micros);
    await stages.checkTurn(project, visitor, { tier: approval.tier, operation: 'fix', budgetMicros: turnBudget });
    await refuseIfResting();
    await hourlyBuildLimits(request);
    // Fresh start: offered after 2 fixes in a row that didn't work; free to the reader, counts as a free recovery.
    let payer = 'reader';
    let freshStart = false;
    if (body.freshStart === true) {
      if (project.fixes_since_confirm < 2) fail(409, 'not_offered', 'A fresh start opens up after two fixes that didn\'t work.');
      const used = await sql(`UPDATE visitors SET free_recoveries_used = free_recoveries_used + 1 WHERE id = $1 AND free_recoveries_used < $2 RETURNING id`, [visitor.id, CAPS.freeRecoveries]);
      if (!used.length && body.confirmPaid !== true) fail(409, 'used_up', MESSAGES.usedUp);
      payer = used.length ? 'site' : 'reader';
      freshStart = true;
    }
    const max = await sql('SELECT COALESCE(MAX(n), 0) AS n FROM versions WHERE project_id = $1', [project.id]);
    const target = Number(max[0].n) + 1;
    const source = await currentVersion(project);
    // A bundle (Best) version is fixed by the agent engine; the reader's report goes in as untrusted feedback.
    if (source?.files && approval.tier !== 'best') fail(409, 'approval_mismatch', 'This one was built with Best. Approve a Best fix to change it.');
    const agentFix = approval.tier === 'best';
    const snapshot = await queueSnapshotFor(sql, project);
    const artifact = await planArtifactFor(project, { tier: approval.tier, operation: 'fix', snapshot, report, applyProposalEntryId: body.applyProposalEntryId });
    let job;
    try {
      job = await createSendJobLocked(project, visitor, request, { kind: agentFix ? 'agent_build' : 'fix', key: `${project.id}:v${target}`, tier: approval.tier, targetVersion: target, approvalId: approval.id,
        input: { spec: project.spec, payer, report, freshStart, sourceVersion: project.current_version, queuedComments: snapshot.included, queuedDeferred: snapshot.deferred.map((c) => c.id), ...(artifact.planText ? { buildPlan: artifact.planText } : {}), ...(artifact.proposalEntryId ? { proposalEntryId: artifact.proposalEntryId } : {}), ...(agentFix && source ? { sourceVersionId: source.id } : {}), ...(agentFix ? await bestContextInput(sql, project, snapshot.included) : {}) },
        budgetMicros: agentFix ? null : turnBudget }, artifact.proposalEntryId);
    } catch (error) {
      // A fresh start that never became a job gives its free recovery back.
      if (freshStart && payer === 'site') {
        await sql('UPDATE visitors SET free_recoveries_used = GREATEST(0, free_recoveries_used - 1) WHERE id = $1', [visitor.id]).catch(() => {});
      }
      throw error;
    }
    if (job.existing && freshStart && payer === 'site') {
      // This request created nothing (a parallel/replayed submit won): refund
      // the duplicate recovery consumption; the winner's stands.
      await sql('UPDATE visitors SET free_recoveries_used = GREATEST(0, free_recoveries_used - 1) WHERE id = $1', [visitor.id]).catch(() => {});
    }
    const claimed = await sql('UPDATE approvals SET job_id = $2 WHERE id = $1 AND job_id IS NULL RETURNING id', [approval.id, job.id]);
    if (claimed.length && freshStart) {
      // The counter resets on a fresh start; ordinary fixes increment it only
      // when they first reach the provider (lib/jobs.mjs callOnce, redteam B4).
      await sql('UPDATE projects SET fixes_since_confirm = 0 WHERE id = $1', [project.id]);
    }
    // Same claim race as build: the inserter enqueues even when it loses the approval claim.
    if (!job.existing) {
      await sql("UPDATE projects SET active_stage = 'build', updated_at = $2::timestamptz WHERE id = $1", [project.id, nowIso()]);
      await ensureBackfill(sql, project).catch((e) => ctx.log?.('thread backfill failed', e?.message));
      await appendEntrySafe(sql, {
        projectId: project.id, stage: 'build', kind: 'comment', author: 'you', jobId: job.id, at: nowIso(),
        body: `Fix request. Tapped: ${report.tapped} Expected: ${report.expected} Got: ${report.got}`,
        dedupeKey: `job:${job.id}:fix-comment`, meta: { fixRequest: true },
      }, ctx.log);
      await threadBuildPlan(ctx, sql, project, { jobId: job.id, tier: approval.tier, operation: 'fix', snapshot, planText: artifact.planText, proposalEntryId: artifact.proposalEntryId });
      await appendEntrySafe(sql, {
        projectId: project.id, stage: 'build', kind: 'system', author: 'system', jobId: job.id, at: nowIso(),
        body: `Fix started (${approval.tier === 'best' ? 'Best' : 'Fast'}), from plan revision ${Number(project.spec_rev)}.`,
        specRev: Number(project.spec_rev), dedupeKey: `job:${job.id}:started`, meta: { jobKind: agentFix ? 'agent_build' : 'fix', tier: approval.tier },
      }, ctx.log);
      ctx.enqueue(job.id);
    }
    if (!claimed.length) {
      const again = await sql('SELECT job_id FROM approvals WHERE id = $1', [approval.id]);
      if (again[0]?.job_id) return json(202, { jobId: again[0].job_id, existing: true });
    }
    return json(202, { jobId: job.id, queuedApplied: snapshot.included.map((c) => c.id), queuedDeferred: snapshot.deferred.map((c) => c.id) });
  });

  // The reader's "it works" (resets the fresh-start counter) after trying a version.
  on('POST', /^\/api\/projects\/([^/]+)\/confirm$/, async (request, [id]) => {
    const visitor = await adult(request);
    const project = await ownProject(visitor, id);
    const body = await readJson(request, 1024);
    if (body.works === true) await sql('UPDATE projects SET fixes_since_confirm = 0 WHERE id = $1', [project.id]);
    await ctx.event(body.works === true ? 'human_confirmed' : 'human_not_yet', project.id);
    return json(200, { ok: true });
  });

  // "Check again" when moderation was down: one moderation call, site-paid.
  on('POST', /^\/api\/projects\/([^/]+)\/recheck$/, async (request, [id]) => {
    const visitor = await adult(request);
    const project = await ownProject(visitor, id);
    rate(request, 'recheck', 6);
    const version = await currentVersion(project);
    if (!version) fail(409, 'no_version', 'There is nothing to check yet.');
    if (version.moderation !== 'pending') return json(200, { ok: true, moderation: version.moderation });
    const active = await activeJob(project.id);
    if (active) return json(202, { jobId: active.id, existing: true });
    // Site-paid moderation, bounded (redteam B4): at most 10 rechecks per
    // project ever, and parallel/rapid repeats collapse onto one job per
    // version per 10-minute window instead of each spending again.
    const prior = await sql(`SELECT COUNT(*)::int AS n FROM jobs WHERE project_id = $1 AND kind = 'recheck'`, [project.id]);
    if (prior[0].n >= 10) fail(409, 'recheck_cap', 'This version has been checked again enough times. It stays as it is for now.');
    const window = Math.floor(clock.now().getTime() / 600_000);
    const job = await createJob(project, visitor, request, { kind: 'recheck', key: `${project.id}:recheck:${version.n}:${window}`, input: { versionN: version.n } });
    if (!job.existing) ctx.enqueue(job.id);
    return json(202, { jobId: job.id, ...(job.existing ? { existing: true } : {}) });
  });

  on('GET', /^\/api\/projects\/([^/]+)\/status$/, async (request, [id]) => {
    const visitor = await visitorOf(request);
    if (!visitor) fail(401, 'no_session', 'Start from the first page in this browser.');
    const project = await ownProject(visitor, id);
    // Status follows the work that matters: an active build/fix outranks a discussion reply
    // being written beside it, so build polling never reports the discussion's completion
    // as the build's. With nothing building, the latest job (a discussion included) reports.
    const jobs = await sql(`SELECT id, kind, stage, status, error_code, message, result_json FROM jobs WHERE project_id = $1
      ORDER BY (status IN ('queued', 'running') AND kind IN ('build', 'fix', 'agent_build')) DESC, seq DESC LIMIT 1`, [project.id]);
    const job = jobs[0];
    const version = await currentVersion(project);
    const body = {};
    if (job) { body.status = job.status; body.jobId = job.id; body.kind = job.kind; body.stage = job.stage || stageOfKind(job.kind); }
    else body.status = 'idle';
    // CONTRACT v4 section 7: the See and Spec helpers' results ride on status. Model text stays data (textContent).
    // Section 7: a search's result is exactly { n, count } (the dated record lives on GET /search and the job row).
    if (job && job.kind === 'search' && job.result_json) body.result = { n: job.result_json.n ?? null, count: Number(job.result_json.count) || 0 };
    else if (job && ['see_assist', 'spec_revise', 'import_assess', 'import_vision'].includes(job.kind) && job.result_json) body.result = job.result_json;
    if (!job || !ACTIVE.includes(job.status)) {
      const reason = await ctx.restReason();
      if (reason && (!job || job.status !== 'done') && job?.error_code !== 'tripwire') { body.status = 'resting'; body.message = MESSAGES.resting; }
    }
    if (version) {
      body.version = version.n;
      if (!version.taken_down && version.moderation !== 'prohibited') body.rawUrl = rawFor(version);
      body.moderation = version.moderation;
    }
    if (job?.error_code) body.errorCode = job.error_code;
    // Cost refresh on every poll (Track C): this job's settled vs pending from its own
    // reservations (live while it runs, final when it ends, failed attempts included), plus
    // the per-person remainder. Tokens null when the provider reported none: unavailable,
    // never estimated. Amounts come straight from the ledger sums; nothing is recomputed.
    if (job) {
      try {
        const [all, reader] = await Promise.all([jobSpend(sql, job.id), jobSpend(sql, job.id, { payer: 'reader' })]);
        body.cost = { jobId: String(job.id), settledMicros: all.settledMicros, pendingMicros: all.pendingMicros,
          chargedMicros: reader.settledMicros, chargedPendingMicros: reader.pendingMicros,
          tokens: all.tokens, tokensComplete: all.tokensComplete, approximate: all.approximate };
      } catch { body.cost = null; }
    }
    body.person = { capMicros: CAPS.person, remainingMicros: await ctx.ledger.personRemaining(visitor.id).catch(() => null) };
    if (job?.error_code === 'reapprove' && job.result_json) body.reapprove = { provider: job.result_json.provider, maxMicros: Number(job.result_json.maxMicros) };
    if (job?.message && !body.message) body.message = job.message.slice(0, 600);
    // Agent builds carry the engine's real events: newest 60, plain text, 200 characters each, 16 KB in all (11.4).
    if (job?.kind === 'agent_build') {
      const run = await ctx.engine.status(job.id);
      let events = (run.events || []).slice(-60).map((e) => ({ t: e.t, kind: e.kind, text: String(e.text || '').slice(0, 200) }));
      while (events.length && Buffer.byteLength(JSON.stringify({ ...body, events })) > 16_000) events = events.slice(1);
      body.events = events;
    }
    return json(200, body);
  });

  on('GET', /^\/api\/projects\/([^/]+)\/versions\/(\d+)$/, async (request, [id, n]) => {
    const visitor = await adult(request);
    const project = await ownProject(visitor, id);
    const rows = await sql('SELECT id, n, taken_down, moderation, created_at, files, preview_epoch, octet_length(raw) AS raw_bytes FROM versions WHERE project_id = $1 AND n = $2', [project.id, Number(n)]);
    if (!rows.length) fail(404, 'not_found', 'That version is gone.');
    const v = rows[0];
    const files = v.files ? fileList(v) : [{ path: 'index.html', bytes: Number(v.raw_bytes) }];
    return json(200, { n: v.n, rawUrl: v.taken_down || v.moderation === 'prohibited' ? null : rawFor(v), files, moderation: v.moderation, createdAt: v.created_at });
  });

  on('POST', /^\/api\/projects\/([^/]+)\/revert\/(\d+)$/, async (request, [id, n]) => {
    const visitor = await adult(request);
    const project = await ownProject(visitor, id);
    await requireStage(project, ['build']);
    const rows = await sql('SELECT id, n, files, preview_epoch FROM versions WHERE project_id = $1 AND n = $2', [project.id, Number(n)]);
    if (!rows.length) fail(404, 'not_found', 'That version is gone.');
    const active = await activeJob(project.id);
    if (active && active.kind !== 'spec_turn') fail(409, 'busy_project', 'Wait for the build to finish first.');
    await sql('UPDATE projects SET current_version = $2, updated_at = $3::timestamptz WHERE id = $1', [project.id, Number(n), nowIso()]);
    return json(200, { n: Number(n), rawUrl: rawFor(rows[0]) });
  });

  on('GET', /^\/api\/projects\/([^/]+)\/download$/, async (request, [id]) => {
    const visitor = await visitorOf(request);
    if (!visitor) fail(401, 'no_session', 'Start from the first page in this browser.');
    const project = await ownProject(visitor, id);
    const version = await currentVersion(project);
    if (!version) fail(409, 'no_version', 'There is nothing to download yet.');
    if (version.taken_down) fail(410, 'taken_down', 'This version was taken down.');
    if (version.moderation === 'pending') fail(409, 'check_pending', MESSAGES.checkPending);
    if (version.moderation === 'prohibited') fail(403, 'prohibited', MESSAGES.blocked);
    await ctx.event('download', project.id);
    if (version.files) {
      const files = await sql('SELECT path, content FROM version_files WHERE version_id = $1 ORDER BY path', [version.id]);
      // Dec 13 redteam F2: bundle HTML in the download zip carries the file:-compatible meta CSP,
      // like the single-file download's stored raw document, so opening it from disk stays offline.
      const zip = zipFiles(files.map((f) => ({ path: f.path,
        content: isBundleHtmlPath(f.path) ? Buffer.from(prepareExportDocument(Buffer.from(f.content).toString('utf8'), { bundle: true }), 'utf8') : Buffer.from(f.content) })), clock.now());
      return new Response(zip, { status: 200, headers: { 'content-type': 'application/zip', 'content-disposition': `attachment; filename="gift-v${version.n}.zip"`,
        'x-content-type-options': 'nosniff', ...NO_STORE } });
    }
    const name = `gift-v${version.n}.html`;
    return new Response(version.raw, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', 'content-disposition': `attachment; filename="${name}"`,
      'x-content-type-options': 'nosniff', ...NO_STORE, 'content-security-policy': 'sandbox' } });
  });

  on('POST', /^\/api\/projects\/([^/]+)\/share$/, async (request, [id]) => {
    const visitor = await adult(request);
    const project = await ownProject(visitor, id);
    rate(request, 'share', 10);
    await readJson(request, 1024);
    await requireStage(project, ['build']);
    if (await ctx.switchOn('pause_shares')) fail(423, 'shares_paused', 'New share links are paused right now. You can still download your gift.');
    const version = await currentVersion(project);
    if (!version) fail(409, 'no_version', 'Build it first.');
    if (version.taken_down) fail(410, 'taken_down', 'This version was taken down.');
    if (version.moderation === 'pending') fail(409, 'check_pending', MESSAGES.checkPending);
    if (version.moderation !== 'allowed') fail(403, 'download_only', 'Download only for this one. You can still download it and send the file.');
    const existing = await sql('SELECT * FROM shares WHERE version_id = $1', [version.id]);
    if (existing.length && !existing[0].disabled && new Date(existing[0].expires_at) > clock.now()) {
      const s = existing[0];
      return json(200, { shareId: s.id, url: `${ctx.giftOrigin}/g/${s.id}`, manageCode: ctx.unseal(s.manage_sealed), expiresAt: new Date(s.expires_at).toISOString() });
    }
    if (existing.length) await sql('DELETE FROM shares WHERE id = $1', [existing[0].id]);
    const shareId = randomBytes(16).toString('base64url');
    const manageCode = randomCode(8);
    const created = clock.now();
    const expiresAt = new Date(created.getTime() + 30 * 86400_000);
    await sql(`INSERT INTO shares (id, version_id, project_id, manage_hash, manage_sealed, created_at, expires_at) VALUES ($1, $2, $3, $4, $5, $6::timestamptz, $7::timestamptz)`,
      [shareId, version.id, project.id, ctx.codeHash(manageCode), ctx.seal(manageCode), created.toISOString(), expiresAt.toISOString()]);
    await ctx.event('share', project.id);
    return json(201, { shareId, url: `${ctx.giftOrigin}/g/${shareId}`, manageCode, expiresAt: expiresAt.toISOString() });
  });

  on('POST', /^\/api\/projects\/([^/]+)\/keep$/, async (request, [id]) => {
    const visitor = await adult(request);
    const project = await ownProject(visitor, id);
    rate(request, 'keep', 5);
    await readJson(request, 1024);
    const recoveryCode = randomCode(20);
    await sql('UPDATE projects SET keep = true, recovery_hash = $2 WHERE id = $1', [project.id, ctx.codeHash(recoveryCode)]);
    return json(200, { recoveryCode });
  });

  on('POST', /^\/api\/shares\/([^/]+)\/disable$/, async (request, [shareId]) => {
    rate(request, 'report', 10); // the manage code shares the report rule's rate limit (6.22 #5)
    const body = await readJson(request, 1024);
    const rows = await sql('SELECT s.*, p.visitor_id FROM shares s JOIN projects p ON p.id = s.project_id WHERE s.id = $1', [String(shareId).slice(0, 64)]);
    if (!rows.length) fail(404, 'not_found', "That link doesn't exist.");
    const share = rows[0];
    const visitor = await visitorOf(request);
    const owner = visitor && visitor.id === share.visitor_id;
    const codeOk = typeof body.manageCode === 'string' && body.manageCode.length <= 32 && safeEqual(ctx.codeHash(body.manageCode.trim()), share.manage_hash);
    if (!codeOk && !(owner && body.manageCode === undefined)) fail(403, 'wrong_code', "That code doesn't match this link.");
    await sql('UPDATE shares SET disabled = true WHERE id = $1', [share.id]);
    // Disabling revokes preview capabilities too: bumping the epoch invalidates every cap issued
    // before now (the owner can still mint a fresh preview from the builder afterwards).
    await sql('UPDATE versions SET preview_epoch = preview_epoch + 1 WHERE id = $1', [share.version_id]);
    return json(200, { ok: true, disabled: true });
  });

  on('POST', /^\/api\/report\/([^/]+)$/, async (request, [shareId]) => {
    rate(request, 'report', 10);
    const body = await readJson(request, 4096);
    if (!REPORT_CATEGORIES.has(body.category)) fail(400, 'bad_request', 'Pick what is wrong with it.');
    const rows = await sql('SELECT id, version_id FROM shares WHERE id = $1', [String(shareId).slice(0, 64)]);
    if (!rows.length) fail(404, 'not_found', "That link doesn't exist.");
    const visitor = await visitorOf(request);
    const reporter = hashText(`reporter|${ctx.secret}|${visitor ? visitor.id : clientIp(request, request.__ip)}`);
    const note = typeof body.note === 'string' ? body.note.slice(0, 1000) : null;
    const inserted = await sql(`INSERT INTO reports (id, share_id, version_id, reporter_hash, category, note, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz)
      ON CONFLICT (share_id, reporter_hash) DO NOTHING RETURNING id`, [ctx.uuid(), rows[0].id, rows[0].version_id, reporter, body.category, note, nowIso()]);
    if (inserted.length) {
      await sql('UPDATE shares SET reports = reports + 1 WHERE id = $1', [rows[0].id]);
      await notifyReport(ctx, { category: body.category, shareId: rows[0].id, createdAt: nowIso() });
    }
    // A report never takes anything down by itself.
    return json(202, { ok: true });
  });

  // ------------------------------------------------------------------ CONTRACT v4: See, Spec and Send stage routes

  // CONTRACT.md errors: a missing session is 401, not 404. The v4 stage routes answer it that way; the v2 project routes
  // keep their 404 (api.test.mjs, round-10 acceptance fix) until that choice is settled.
  const onStage = (method, pattern, handler) => routes.push({ method, pattern, handler, sessionStatus: true });
  const stages = registerStageRoutes({ stageWrite, on: onStage, json, fail, adult, ownProject, readJson, privacyCheck, activeJob, createJob, refuseIfResting, rate, ctx, agentMaxMicros, startSpecTurn });
  registerImportRoutes({ stageWrite, on: onStage, json, fail, adult, ownProject, readJson, privacyCheck, createJob, refuseIfResting, rate, ctx, stages });

  // ------------------------------------------------------------------ worker and admin

  on('POST', /^\/\.netlify\/functions\/build-background$/, async (request) => {
    rate(request, 'worker', 60);
    const given = request.headers.get('x-worker-secret');
    if (!given) fail(401, 'worker_secret', 'Missing worker secret.');
    if (!ctx.workerSecret || !safeEqual(given, ctx.workerSecret)) fail(403, 'worker_secret', 'Wrong worker secret.');
    const body = await readJson(request, 2048);
    const jobId = body.jobId; // every other field is ignored
    if (typeof jobId !== 'string' || !UUID.test(jobId)) fail(400, 'bad_request', 'Send a job id.');
    const job = await sql('SELECT id, visitor_id FROM jobs WHERE id = $1', [jobId]);
    if (!job.length) fail(404, 'not_found', 'No such job.');
    const v = await sql('SELECT under18 FROM visitors WHERE id = $1', [job[0].visitor_id]);
    if (!v.length || v[0].under18) fail(403, 'under18', 'Live AI building here is for adults.');
    if (request.__wait) { const r = await runJob(ctx, jobId); return json(200, r); }
    runJob(ctx, jobId).catch((e) => ctx.log('job', jobId, e?.message));
    return json(202, { accepted: true });
  });

  function admin(request) {
    rate(request, 'admin', 30); // token guessing is burst-limited per IP, on top of the platform rule
    const header = request.headers.get('authorization') || '';
    const m = /^Bearer\s+(.+)$/i.exec(header);
    if (!m) fail(401, 'admin', 'Owner token needed.');
    if (!ctx.adminToken || !safeEqual(m[1].trim(), ctx.adminToken)) fail(403, 'admin', 'Wrong owner token.');
  }

  on('GET', /^\/api\/admin\/spend$/, async (request) => { admin(request); return json(200, await ctx.ledger.totals()); });

  on('GET', /^\/api\/admin\/export$/, async (request, _m, url) => {
    admin(request);
    const since = url.searchParams.get('since');
    const sinceDate = since ? new Date(since) : new Date(0);
    if (Number.isNaN(sinceDate.getTime())) fail(400, 'bad_request', 'since must be an ISO time.');
    const rows = await sql(`SELECT v.id, v.project_id, v.n, v.checksum, v.raw, v.created_at, p.spec FROM versions v JOIN projects p ON p.id = v.project_id
      WHERE p.keep = true AND v.created_at >= $1::timestamptz AND v.acked_at IS NULL ORDER BY v.created_at`, [sinceDate.toISOString()]);
    return json(200, { versions: rows.map((r) => ({ versionId: r.id, projectId: r.project_id, n: r.n, checksum: r.checksum, createdAt: r.created_at, html: r.raw, spec: r.spec })) });
  });

  on('POST', /^\/api\/admin\/ack-export$/, async (request) => {
    admin(request);
    const body = await readJson(request, 256 * 1024);
    const ids = Array.isArray(body.versionIds) ? body.versionIds.filter((x) => typeof x === 'string' && UUID.test(x)) : [];
    let acked = 0;
    for (const vid of ids) acked += (await sql('UPDATE versions SET acked_at = $2::timestamptz WHERE id = $1 AND acked_at IS NULL RETURNING id', [vid, nowIso()])).length;
    return json(200, { acked });
  });

  on('POST', /^\/api\/admin\/takedown\/([^/]+)$/, async (request, [shareId]) => {
    admin(request);
    const rows = await sql('SELECT version_id FROM shares WHERE id = $1', [String(shareId).slice(0, 64)]);
    if (!rows.length) fail(404, 'not_found', 'No such share.');
    await sql('UPDATE versions SET taken_down = true WHERE id = $1', [rows[0].version_id]);
    await sql("UPDATE reports SET review_status = 'actioned', action_taken = 'taken_down' WHERE share_id = $1", [shareId]);
    return json(200, { ok: true, takenDown: true });
  });

  on('POST', /^\/api\/admin\/switch$/, async (request) => {
    admin(request);
    const body = await readJson(request, 1024);
    if (!['pause_generation', 'pause_shares', 'pause_execution'].includes(body.name)) fail(400, 'bad_request', 'Unknown switch.');
    await sql(`INSERT INTO switches (name, on_since) VALUES ($1, $2::timestamptz) ON CONFLICT (name) DO UPDATE SET on_since = EXCLUDED.on_since`,
      [body.name, body.on ? nowIso() : null]);
    return json(200, { ok: true });
  });

  on('GET', /^\/api\/admin\/reports$/, async (request) => {
    admin(request);
    const status = new URL(request.url).searchParams.get('status');
    if (status !== null && !['new', 'actioned', 'dismissed'].includes(status)) fail(400, 'bad_request', 'Unknown status.');
    const cols = 'id, share_id, version_id, category, note, review_status, action_taken, created_at';
    const rows = status
      ? await sql(`SELECT ${cols} FROM reports WHERE review_status = $1 ORDER BY created_at DESC LIMIT 200`, [status])
      : await sql(`SELECT ${cols} FROM reports ORDER BY created_at DESC LIMIT 200`);
    return json(200, { reports: rows.map((r) => ({ ...r, giftUrl: `${ctx.giftOrigin}/g/${r.share_id}` })) });
  });
  on('POST', /^\/api\/admin\/reports\/([^/]+)\/dismiss$/, async (request, [reportId]) => {
    admin(request);
    await readJson(request, 1024);
    const rows = await sql("UPDATE reports SET review_status = 'dismissed' WHERE id = $1 AND review_status = 'new' RETURNING id", [String(reportId)]);
    if (!rows.length) {
      const exists = await sql('SELECT review_status FROM reports WHERE id = $1', [String(reportId)]);
      if (!exists.length) fail(404, 'not_found', 'No such report.');
      fail(409, 'already_handled', 'That report was already handled.');
    }
    return json(200, { ok: true, dismissed: true });
  });

  // Tripwire incidents (CONTRACT v3 section 9). Never shown to readers; decoy and canary values are masked.
  on('GET', /^\/api\/admin\/incidents$/, async (request) => { admin(request); return json(200, { incidents: await listIncidents(sql) }); });
  on('POST', /^\/api\/admin\/incidents\/clear$/, async (request) => {
    admin(request);
    await readJson(request, 1024);
    await clearKillSwitch(sql);
    return json(200, { ok: true, cleared: true });
  });

  // ------------------------------------------------------------------ test hooks (TEST_HOOKS=1 only)

  on('GET', /^\/__test\/decoys$/, async () => {
    if (!ctx.testHooks) fail(404, 'not_found', 'Not found.');
    const rows = await sql(`SELECT r.run_id, r.decoys, j.id AS job_id, j.project_id FROM engine_runs r LEFT JOIN jobs j ON j.id::text = r.run_id
      WHERE r.decoys IS NOT NULL ORDER BY r.created_at`);
    const hostFiles = (await sql('SELECT path, canary FROM honey_files ORDER BY path')).map((f) => ({ path: f.path, canary: f.canary }));
    return json(200, { runs: rows.map((r) => ({ runId: r.run_id, ...(r.job_id ? { jobId: r.job_id, projectId: r.project_id } : {}), decoys: r.decoys })),
      hostFiles, honeyUrl: ctx.honeyUrl || null });
  });
  on('POST', /^\/__test\/file-access$/, async (request) => {
    if (!ctx.testHooks) fail(404, 'not_found', 'Not found.');
    const body = await readJson(request, 4096);
    if (typeof body.path !== 'string') fail(400, 'bad_request', 'Send a path.');
    return json(200, { tripped: await reportFileAccess(ctx, body.path) });
  });

  on('POST', /^\/__test\/clock$/, async (request) => {
    if (!ctx.testHooks) fail(404, 'not_found', 'Not found.');
    const body = await readJson(request, 1024);
    try { clock.set(body.now); } catch { fail(400, 'bad_request', 'now must be an ISO time.'); }
    return json(200, { now: clock.now().toISOString() });
  });
  on('POST', /^\/__test\/run-scheduled$/, async (request) => {
    if (!ctx.testHooks) fail(404, 'not_found', 'Not found.');
    const body = await readJson(request, 1024);
    if (body.job !== 'purge') fail(400, 'bad_request', 'Only the purge job exists.');
    return json(200, await runPurge(ctx));
  });

  return async function handle(request) {
    const url = new URL(request.url);
    let matched = null;
    try {
      // CSRF defense in depth beyond SameSite=Lax: a state-changing request that carries an
      // Origin must carry ours (the builder origin, or the origin it was actually sent to on a
      // deploy preview). Browsers always send Origin on cross-site POSTs and on same-origin
      // fetch POSTs; non-browser callers without an Origin still face the cookie/secret checks.
      // Sec-Fetch-Site: cross-site is refused outright for the same reason.
      if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
        const origin = request.headers.get('origin');
        if (request.headers.get('sec-fetch-site') === 'cross-site') {
          fail(403, 'csrf', "That request didn't come from this site.");
        }
        if (origin && origin !== ctx.builderOrigin && origin !== url.origin) {
          fail(403, 'csrf', "That request didn't come from this site.");
        }
      }
      for (const route of routes) {
        const m = route.pattern.exec(url.pathname);
        if (!m) continue;
        if (route.method !== request.method) continue;
        let params;
        try { params = m.slice(1).map((s) => decodeURIComponent(s)); } catch { return json(404, { error: 'not_found', message: 'Not found.' }); }
        matched = route;
        return await route.handler(request, params, url);
      }
      if (/^\/(api|__test)\//.test(url.pathname) || url.pathname === '/.netlify/functions/build-background') {
        const known = routes.some((r) => r.pattern.test(url.pathname));
        return json(known ? 405 : 404, { error: known ? 'method' : 'not_found', message: known ? 'Wrong method.' : 'Not found.' });
      }
      return null; // not an API route: the caller serves static files
    } catch (error) {
      // A project route with no session (or one we don't know) is a 404, the same as someone else's project.
      if (error instanceof HttpError && error.code === 'no_session' && !matched?.sessionStatus && /^\/api\/projects\/[^/]+/.test(url.pathname)) {
        return json(404, { error: 'not_found', message: 'This looks like a different browser. Open the link where you started.' });
      }
      if (error instanceof HttpError) return json(error.status, { error: error.code, message: error.message, ...error.extra });
      ctx.log('request error', url.pathname, error?.stack || error?.message);
      return json(500, { error: 'internal', message: "Well, that didn't work. Let's see if we can figure out why." });
    }
  };
}
