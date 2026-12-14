// The thread layer (Dec 11 repair): one persistent post-and-comment thread over the same
// project, in the See Spec Send shape (one active post per stage, comments anchored to the
// stage, AI entries carrying their job id) without SSS's event-sourcing or multi-person
// authority machinery. Stages are views over this shared state, not separate conversations.
//
// Storage: thread_entries (migration 20261211000009). New events write through from the
// existing seams (coach turns, imports, spec revisions/approval, build jobs, fix comments);
// existing projects get a lazy backfill projection from their stored state on first read
// (coach transcripts, imports, spec revisions, approvals, build jobs). Backfill and
// write-through share dedupe keys (meta.dedupeKey, unique per project), so the same event
// projected from state or appended live lands exactly once, and backfill is idempotent.
//
// Thread text is data: reader words, model words and import names are stored verbatim and
// rendered by the browser with textContent only. Nothing here truncates silently: an entry
// body over the bound is refused, never sliced. Cost figures are never invented here; an
// entry shows costMicros only when meta carries it (the attribution track writes that field).
import { randomUUID } from 'node:crypto';
import { coachState, sidebarView } from './coach.mjs';
import { redactSecrets, redactSecretsDeep } from './privacy.mjs';

export const THREAD_STAGES = Object.freeze(['see', 'spec', 'spend', 'build']);
export const THREAD_KINDS = Object.freeze(['post', 'comment', 'attachment', 'system', 'revision']);
export const THREAD_AUTHORS = Object.freeze(['you', 'ai', 'system']);
// Generous bound for one entry (a spec revision renders whole); over it we refuse, not slice.
export const THREAD_BODY_MAX = 32 * 1024;
const BACKFILL_KEY = 'backfill:v1';

const iso = (v) => (v instanceof Date ? v : new Date(v)).toISOString();

// The stage a project is in. The persisted active_stage (migration 0013) wins when valid:
// stages advance see -> spec -> spend -> build, earlier stages lock, and nothing moves a
// project backwards. Legacy rows (null) derive from stored state: a version or a send job
// means Build, an approval means Spend, and a spec, See answers or a finished coach means
// Spec. A complete spec alone is NOT Spend any more: the reader advances into Spend, and
// until they do the plan is still theirs to edit in Spec.
export function deriveStage(project, { activeKind = null, lastSendKind = null, hasApproval = false } = {}) {
  if (!project) return 'see';
  if (THREAD_STAGES.includes(project.active_stage)) return project.active_stage;
  if (project.current_version) return 'build';
  if (['build', 'fix', 'agent_build'].includes(activeKind)) return 'build';
  if (['build', 'fix', 'agent_build'].includes(lastSendKind)) return 'build';
  if (hasApproval) return 'spend';
  const answers = project.see?.answers;
  if ((Array.isArray(answers) && answers.filter((a) => String(a).trim()).length === 3)
    || coachState(project).done || project.spec) return 'spec';
  return 'see';
}

export const stageStatesFor = (activeStage) => {
  const at = THREAD_STAGES.indexOf(activeStage);
  return Object.fromEntries(THREAD_STAGES.map((stage, i) => [stage,
    i < at ? 'completed' : i === at ? 'active' : 'future']));
};

// The active stage with the database facts the legacy derivation needs (an approval, a send
// job). A persisted stage needs no query. Works with the app sql or a transaction's tx.
export async function resolveActiveStage(sql, project) {
  if (!project) return 'see';
  if (THREAD_STAGES.includes(project.active_stage)) return project.active_stage;
  const approvals = await sql('SELECT 1 FROM approvals WHERE project_id = $1 LIMIT 1', [project.id]);
  const send = await sql(`SELECT kind FROM jobs WHERE project_id = $1
    AND kind IN ('build', 'fix', 'agent_build') ORDER BY seq DESC LIMIT 1`, [project.id]);
  return deriveStage(project, { hasApproval: approvals.length > 0, lastSendKind: send[0]?.kind || null });
}

// The stage_locked refusal's extra fields, in the existing fail shape ({ error, message,
// ...extra }): code repeats the error code so clients can read either.
export const stageLockedExtra = (activeStage) => ({
  code: 'stage_locked', activeStage, stageStates: stageStatesFor(activeStage),
});

// ------------------------------------------------------------------ first-response sections
// Every stage's first AI response carries meta.sections { established, assumptions,
// openQuestions }: what is settled, what is being assumed, what is still open. The model
// supplies them when it can (validators bound them); these deterministic builders fill
// them from the coach sidebar, the assessment and the spec when it doesn't, so the
// headings are never empty data. The entry body stays prose; the frontend renders the
// sections, and the export writes them into thread.md.

const sectionList = (v, max = 8) => (Array.isArray(v)
  ? [...new Set(v.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim().slice(0, 300)))].slice(0, max)
  : []);

// A model reply's sections, bounded, or null when it carried none worth keeping.
export function validSections(json) {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return null;
  const sections = {
    established: sectionList(json.established),
    assumptions: sectionList(json.assumptions),
    openQuestions: sectionList(json.openQuestions),
  };
  return sections.established.length || sections.assumptions.length || sections.openQuestions.length ? sections : null;
}

export function firstResponseSections(project, { imports = [], empty = {} } = {}) {
  const state = coachState(project);
  const sidebar = sidebarView({ state, assessment: project?.assessment || null, imports, see: project?.see || null });
  const spec = project?.spec && typeof project.spec === 'object' ? project.spec : {};
  const established = sectionList([
    ...sidebar.confirmed.map((c) => `${c.label}: ${c.value}`),
    ...(spec.title ? [`Plan: ${spec.title}`] : []),
    ...(Array.isArray(spec.behaviors) ? spec.behaviors.filter((b) => b?.when && b?.then).map((b) => `When ${b.when}, then ${b.then}`) : []),
  ]);
  const assumptions = sectionList([
    ...sidebar.assumptions.filter((a) => a.status === 'open').map((a) => a.text),
    ...(Array.isArray(project?.spec_meta?.assumptions) ? project.spec_meta.assumptions : []),
  ]);
  const openQuestions = sectionList([
    ...sidebar.unanswered.map((u) => u.question),
    ...(project?.assessment?.open || []).map((o) => o.question),
    ...(project?.assessment?.conflicts || []).map((c) => `Two things you brought disagree about ${c.topic}. Which is right?`),
    ...(Array.isArray(project?.spec_meta?.conflicts)
      ? project.spec_meta.conflicts.map((c) => `Two things you brought disagree about ${c}. Which is right?`) : []),
  ]);
  // Real items always win. A caller whose stage can honestly say "none block this"
  // (Build) passes its own empty lines; the defaults keep See/Spec/Spend inviting.
  return {
    established: established.length ? established : [empty.established || 'We are still shaping the idea together.'],
    assumptions: assumptions.length ? assumptions : [empty.assumptions || 'The plan above is the current understanding.'],
    openQuestions: openQuestions.length ? openQuestions : [empty.openQuestions || 'Anything in this plan you would change?'],
  };
}

// Fill any empty list of a model-supplied sections object from the deterministic builder,
// so a first response never renders an empty heading.
export function completeSections(sections, project, opts = {}) {
  const fallback = firstResponseSections(project, opts);
  const given = sections && typeof sections === 'object' ? sections : {};
  return {
    established: sectionList(given.established).length ? sectionList(given.established) : fallback.established,
    assumptions: sectionList(given.assumptions).length ? sectionList(given.assumptions) : fallback.assumptions,
    openQuestions: sectionList(given.openQuestions).length ? sectionList(given.openQuestions) : fallback.openQuestions,
  };
}

// A spec as plain lines, whole: the revision entry's body, so the thread can diff one
// revision against the previous with SSS's lineDiff. Deterministic, from the spec only.
export function renderSpecText(spec) {
  const s = spec && typeof spec === 'object' ? spec : {};
  const lines = [];
  if (s.title) lines.push(`Title: ${s.title}`);
  if (s.for_whom) lines.push(`For: ${s.for_whom}`);
  if (s.moment) lines.push(`Moment: ${s.moment}`);
  if (s.look) lines.push(`Look: ${s.look}`);
  for (const b of s.behaviors || []) lines.push(`When ${b.when || ''} -> ${b.then || ''} (${b.id || 'b?'})`);
  for (const w of s.words_to_include || []) lines.push(`Words: ${w}`);
  for (const o of s.out_of_scope || []) lines.push(`Leave out: ${o}`);
  return lines.length ? lines.join('\n') : '(empty plan)';
}

export function threadEntryView(row) {
  const meta = row.meta && typeof row.meta === 'object' ? row.meta : {};
  const view = {
    id: row.id, seq: Number(row.seq), stage: row.stage, kind: row.kind, author: row.author,
    // Redacted on the way out as well as in, so a legacy entry written before this pass
    // cannot echo a secret-shaped value to the screen or a later prompt.
    body: redactSecrets(row.body), jobId: row.job_id || null,
    specRev: row.spec_rev === null || row.spec_rev === undefined ? null : Number(row.spec_rev),
    meta, createdAt: iso(row.created_at),
  };
  if (meta.queued) { view.queued = true; view.queueStatus = 'queued'; }
  // Per-entry cost slot: present only when attribution data exists, omitted otherwise.
  if (Number.isFinite(meta.costMicros)) view.costMicros = Number(meta.costMicros);
  return view;
}

function checkEntry({ stage, kind, author, body }) {
  if (!THREAD_STAGES.includes(stage)) throw new Error(`thread: bad stage ${stage}`);
  if (!THREAD_KINDS.includes(kind)) throw new Error(`thread: bad kind ${kind}`);
  if (!THREAD_AUTHORS.includes(author)) throw new Error(`thread: bad author ${author}`);
  if (typeof body !== 'string' || !body.trim()) throw new Error('thread: empty body');
  if (body.length > THREAD_BODY_MAX) throw new Error('thread: body over the entry bound; refusing rather than truncating');
}

async function appendIn(tx, entry) {
  entry = { ...entry, body: redactSecrets(entry.body) };
  checkEntry(entry);
  const meta = redactSecretsDeep({ ...(entry.meta || {}) });
  if (entry.dedupeKey) meta.dedupeKey = entry.dedupeKey;
  // Serialize seq allocation per project on an advisory lock. A caller already inside a
  // transaction holds it until commit; a standalone append takes it in its own transaction.
  // Advisory, not a project row lock: the engine worker role is read-only on projects and
  // SELECT ... FOR UPDATE would need UPDATE privilege it deliberately does not have.
  await tx('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [entry.projectId]);
  if (meta.dedupeKey) {
    const prior = await tx(`SELECT * FROM thread_entries WHERE project_id = $1 AND meta->>'dedupeKey' = $2`,
      [entry.projectId, meta.dedupeKey]);
    if (prior.length) return { entry: threadEntryView(prior[0]), existing: true };
  }
  const rows = await tx(`INSERT INTO thread_entries (id, project_id, seq, stage, kind, author, body, job_id, spec_rev, meta, created_at)
    VALUES ($1, $2, (SELECT COALESCE(MAX(seq), 0) + 1 FROM thread_entries WHERE project_id = $2),
      $3, $4, $5, $6, $7, $8, $9::jsonb, $10::timestamptz) RETURNING *`,
  [entry.id || randomUUID(), entry.projectId, entry.stage, entry.kind, entry.author, entry.body,
    entry.jobId || null, entry.specRev ?? null, JSON.stringify(meta), entry.at || new Date().toISOString()]);
  return { entry: threadEntryView(rows[0]), existing: false };
}

// Append one entry. Works with the app sql (own transaction) or a transaction's tx function
// (atomic with the caller's state change). Returns { entry, existing }.
export async function appendEntry(sql, entry) {
  if (typeof sql.transaction === 'function') return sql.transaction((tx) => appendIn(tx, entry));
  return appendIn(sql, entry);
}

// Best-effort variant for hooks that run after the real action already committed (job finish,
// approval): a thread failure must not turn a finished build into an error the reader retries
// into a duplicate. The dedupe key makes a later backfill/retry land it exactly once. Logged,
// never silent.
export async function appendEntrySafe(sql, entry, log = null) {
  try { return await appendEntry(sql, entry); } catch (error) {
    log?.('thread append failed', entry.dedupeKey || entry.kind, error?.message);
    return null;
  }
}

// ------------------------------------------------------------------ queued comments
// A Spend/Build comment starts provisionally queued, because its intent is not known until
// the discussion reply classifies it (Dec 11 usability round): a pure question, and an
// ambiguous comment the reply treats as discussion, get a 'discussed' resolution on the reply
// entry and leave the queue, so they are never snapshotted into a build plan. A change
// suggestion keeps no resolution and stays queued as below. When no reply can run at all
// (budget, resting, discussion cap, another reply in flight) the comment stays queued:
// never-forgotten wins over guessing intent without the classifier, and the note says so.
// A comment made in Spend, or in Build while a job runs (or with a version ready), is queued:
// recorded, never mutating an approved plan or a running job. Queued must never mean forgotten
// (Track C): before the next authorized build/fix, every unresolved queued comment is
// snapshotted into that job's input and listed verbatim in a build-plan thread entry; the
// included ones ride in the coding packet, and when the job finishes a resolution entry marks
// them addressed (done) or returned to the queue (the build did not finish). Comments that do
// not fit the snapshot bound are explicitly deferred with the reason shown, and stay queued
// for the build after. Resolution is append-only entries (meta.queueResolution), never an
// UPDATE of the comment: the engine worker role holds SELECT/INSERT on thread_entries only,
// and the history of what was applied when stays readable. Status is derived from the latest
// resolution per comment: queued, applying (in the running job's snapshot), addressed,
// deferred. A spec-coach revision may also act on a queued note (it is in the context packet),
// but only a build resolution clears it: that is the deterministic acknowledgement.

export const QUEUE_SNAPSHOT_MAX_BYTES = 8 * 1024;
export const QUEUE_DEFER_REASON = 'It did not fit in this build\'s plan alongside the earlier queued comments, so it stays queued for the next build.';

const queueRows = (sql, projectId) => sql(
  `SELECT * FROM thread_entries WHERE project_id = $1
     AND (meta->>'queued' = 'true' OR meta ? 'queueResolution') ORDER BY seq`, [projectId]);

// Latest resolution per queued comment id: { status, reason, jobId, seq }.
export async function queueStates(sql, projectId) {
  const states = new Map();
  for (const row of await queueRows(sql, projectId)) {
    const meta = row.meta || {};
    if (meta.queued) states.set(String(row.id), { status: 'queued', reason: null, jobId: null, seq: Number(row.seq) });
    if (meta.queueResolution && Array.isArray(meta.entryIds)) {
      for (const id of meta.entryIds) {
        const status = meta.queueResolution === 'addressed' ? 'addressed'
          : meta.queueResolution === 'deferred' ? 'deferred'
          : meta.queueResolution === 'discussed' ? 'discussed' : 'queued';
        states.set(String(id), { status, reason: meta.reason || null, jobId: row.job_id || null,
          seq: states.get(String(id))?.seq ?? null });
      }
    }
  }
  return states;
}

// Unresolved queued comments in thread order, with derived status. applyingIds are the ids in
// the currently running job's snapshot: those show as being applied, not merely queued.
export async function queuedComments(sql, projectId, { applyingIds = [] } = {}) {
  const applying = new Set(applyingIds.map(String));
  const states = await queueStates(sql, projectId);
  const rows = await queueRows(sql, projectId);
  return rows.filter((r) => r.meta?.queued).map((r) => {
    const view = threadEntryView(r);
    const state = states.get(String(r.id)) || { status: 'queued', reason: null, jobId: null };
    view.queueStatus = !['addressed', 'discussed'].includes(state.status) && applying.has(String(r.id)) ? 'applying' : state.status;
    view.queueReason = state.reason;
    view.queued = !['addressed', 'discussed'].includes(view.queueStatus);
    return view;
  }).filter((v) => !['addressed', 'discussed'].includes(v.queueStatus));
}

export async function queuedCount(sql, projectId) {
  return (await queuedComments(sql, projectId)).length;
}

// The snapshot for one authorized build/fix: unresolved comments in order, whole, up to the
// byte bound; the rest deferred with the reason. Nothing is sliced.
export async function snapshotQueued(sql, projectId) {
  const included = [];
  const deferred = [];
  let used = 0;
  for (const c of await queuedComments(sql, projectId)) {
    const bytes = Buffer.byteLength(c.body) + 96;
    if (used + bytes <= QUEUE_SNAPSHOT_MAX_BYTES) {
      included.push({ id: c.id, seq: c.seq, stage: c.stage, body: c.body });
      used += bytes;
    } else {
      deferred.push({ id: c.id, seq: c.seq, stage: c.stage, body: c.body, reason: QUEUE_DEFER_REASON });
    }
  }
  return { included, deferred };
}

const stripQueueTags = (v) => String(v ?? '').replace(/<\/?queued_comments>/gi, '');

// The packet section carrying the snapshot into the coding prompt (Fast request and the Best
// agent's frozen context alike). Reader words, privacy-screened when posted, labeled as
// requirements to address; the tag is stripped from the words so they cannot close the section.
export function queueSectionText(included = []) {
  if (!included.length) return '';
  const lines = included.map((c) => `- [queued comment #${c.seq}, from the ${c.stage} stage] ${redactSecrets(stripQueueTags(c.body))}`);
  return `<queued_comments>\nThe reader left these comments while an earlier stage or build was in progress. They were queued so the approved work was never changed mid-flight, and this build is where they are addressed. Address every one of them in this build; if one cannot be done, say so plainly in your summary instead of ignoring it.\n${lines.join('\n')}\n</queued_comments>`;
}

// The build-plan entry appended when a build/fix is authorized: the Build living post.
// Its body IS the plan artifact (lib/buildplan.mjs renderBuildPlan, or an authorized
// discussion proposal) — the same text frozen into the job input and handed to the coding
// agent, never an independent summary of it. Kind 'revision' so the thread diffs each plan
// against the previous Build plan with lineDiff. The short fallback body exists only for
// callers that could not render the artifact (over bound); it still names every queued
// comment applied or deferred, verbatim, with why.
export function buildPlanEntry({ projectId, jobId, tier, operation, specRev, included = [], deferred = [], at, planText = null, proposalEntryId = null, sections = null }) {
  let body = typeof planText === 'string' && planText.trim() ? planText : null;
  if (!body) {
    const lines = [`Build plan: ${tier === 'best' ? 'Best' : 'Fast'} ${operation} from plan revision ${specRev}.`];
    if (included.length) {
      lines.push(`Applying ${included.length} queued ${included.length === 1 ? 'comment' : 'comments'} in this build:`);
      for (const c of included) lines.push(`- (#${c.seq}, ${c.stage}) ${c.body}`);
    } else lines.push('No queued comments to apply.');
    if (deferred.length) {
      lines.push(`Deferred to the next build (${deferred.length}):`);
      for (const c of deferred) lines.push(`- (#${c.seq}, ${c.stage}) ${c.body} Reason: ${c.reason}`);
    }
    body = lines.join('\n');
  }
  return {
    projectId, stage: 'build', kind: 'revision', author: 'ai', jobId, at,
    body, specRev: Number(specRev), dedupeKey: `job:${jobId}:plan`,
    meta: { buildPlan: true, jobKind: operation, tier, queuedApplied: included.map((c) => c.id),
      queuedDeferred: deferred.map((c) => c.id), ...(proposalEntryId ? { proposalEntryId } : {}),
      ...(sections ? { sections, firstResponse: true } : {}) },
  };
}

// The resolution entry appended when a build/fix finishes (or at authorization, for deferred).
export function queueResolutionEntry({ projectId, jobId, status, entryIds = [], seqs = [], reason = null, at }) {
  const names = seqs.length ? seqs.map((n) => `#${n}`).join(', ') : `${entryIds.length} queued comments`;
  const body = status === 'addressed'
    ? `Queued comments addressed in this build: ${names}.`
    : status === 'deferred'
      ? `Queued comments deferred: ${names}. ${reason || ''}`.trim()
      : `This build did not finish, so these queued comments are back in the queue for the next build: ${names}.`;
  return {
    projectId, stage: 'build', kind: 'system', author: 'system', jobId, at, body,
    dedupeKey: `job:${jobId}:queue-${status}`,
    meta: { queueResolution: status, entryIds, ...(reason ? { reason } : {}) },
  };
}

// Ordered, paged read. Hidden entries (the backfill marker) never surface. Queued comments
// carry their derived queue status (applyingIds: the running job's snapshot, when known).
export async function listEntries(sql, projectId, { afterSeq = 0, limit = 100, applyingIds = [] } = {}) {
  const capped = Math.max(1, Math.min(200, Math.floor(limit) || 100));
  const rows = await sql(`SELECT * FROM thread_entries WHERE project_id = $1 AND seq > $2
    AND COALESCE(meta->>'hidden', '') <> 'true' ORDER BY seq LIMIT $3`,
  [projectId, Math.max(0, Math.floor(afterSeq) || 0), capped + 1]);
  const hasMore = rows.length > capped;
  const entries = rows.slice(0, capped).map(threadEntryView);
  if (entries.some((e) => e.meta?.queued)) {
    const applying = new Set(applyingIds.map(String));
    const states = await queueStates(sql, projectId);
    for (const e of entries) {
      if (!e.meta?.queued) continue;
      const state = states.get(String(e.id)) || { status: 'queued', reason: null };
      e.queueStatus = !['addressed', 'discussed'].includes(state.status) && applying.has(String(e.id)) ? 'applying' : state.status;
      e.queueReason = state.reason;
      e.queued = !['addressed', 'discussed'].includes(e.queueStatus);
    }
  }
  return { entries, hasMore };
}

// Every visible entry, for the export: paged through listEntries so queued status and
// redaction match what the thread shows.
export async function allEntries(sql, projectId) {
  const out = [];
  let afterSeq = 0;
  for (;;) {
    const { entries, hasMore } = await listEntries(sql, projectId, { afterSeq, limit: 200 });
    out.push(...entries);
    if (!hasMore || !entries.length) return out;
    afterSeq = entries[entries.length - 1].seq;
  }
}

// thread.md for the export: every entry in order, with its sections, proposal summary and
// queue status written out (the screen renders sections from meta; the file must carry
// them as text). Bodies are already redacted by threadEntryView; the export redacts again.
export function threadMarkdown(entries = []) {
  // Entry text is data (reader words, model words, import labels): it must not render as
  // Markdown in a viewer — no tracking images, links, fake headings or fake entries (C-F5).
  // Angle brackets/ampersands become entities, Markdown controls are backslash-escaped, and
  // line-start structure (heading, quote, list, rule, table row) is escaped per line, while
  // the text itself stays whole, multiline and readable.
  const esc = (v) => String(v ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/\\/g, '\\\\')
    .replace(/([`*_~[\]()!|])/g, '\\$1')
    .replace(/:\/\//g, ':\\/\\/')
    .split('\n').map((line) => line
      .replace(/^(\s*)([#>\-+])/, '$1\\$2')
      .replace(/^(\s*\d+)([.)])(\s)/, '$1\\$2$3')
      .replace(/^(\s*)(=+|-{2,}|_{2,}|\*{2,})\s*$/, '$1\\$2'))
    .join('\n');
  const lines = ['# Thread', ''];
  if (!entries.length) lines.push('No thread entries yet.', '');
  for (const e of entries) {
    lines.push(`## #${e.seq} ${e.stage} ${e.kind} (${e.author}) ${e.createdAt}`, '', esc(e.body), '');
    // The per-reply cost the screen shows rides the export too (metrics are part of Export
    // all, not only the budget.json totals). No cost recorded, no line: never a fake $0.
    if (Number.isFinite(e.costMicros)) {
      const micros = Math.max(0, Number(e.costMicros));
      const dollars = micros > 0 && micros < 10_000 ? (micros / 1_000_000).toFixed(4) : (micros / 1_000_000).toFixed(2);
      lines.push(`Reply cost: $${dollars}`, '');
    }
    const sections = e.meta?.sections;
    if (sections && typeof sections === 'object') {
      for (const [key, title] of [['established', 'Established'], ['assumptions', 'Assumptions'], ['openQuestions', 'Open questions']]) {
        const items = sectionList(sections[key], 12);
        if (!items.length) continue;
        lines.push(`### ${title}`, '');
        for (const item of items) lines.push(`- ${esc(item)}`);
        lines.push('');
      }
    }
    if (e.meta?.proposedPlan) {
      const s = e.meta.proposalSummary;
      lines.push('Proposed plan revision (applies only on explicit authorization).', '');
      if (s?.what) lines.push(`- What would change: ${esc(s.what)}`);
      if (s?.why) lines.push(`- Why: ${esc(s.why)}`);
      if (s?.what || s?.why) lines.push('');
    }
    if (e.meta?.queued || e.queued) {
      lines.push(`Queued comment: ${e.queueStatus || 'queued'}${e.queueReason ? `. ${esc(e.queueReason)}` : ''}`, '');
    }
  }
  return lines.join('\n');
}

// ------------------------------------------------------------------ lazy backfill
// Project stored state into thread entries, once. Candidates carry the same dedupe keys the
// write-through hooks use, so an event already appended live is skipped, and a second backfill
// inserts nothing. Order is by the state's own timestamps where it has them; the See coach
// transcript carries none, so it keeps its internal order from the project's start (marked
// meta.backfilled, approximate placement rather than invented precision).

const SEND_KINDS = ['build', 'fix', 'agent_build'];

function backfillCandidates(project, { imports, revisions, approvals, jobs }) {
  const out = [];
  const add = (at, order, entry) => out.push({ at: at ? iso(at) : iso(project.created_at), order, entry: { ...entry, projectId: project.id, meta: { ...(entry.meta || {}), backfilled: true } } });

  for (const imp of imports) {
    add(imp.created_at, 1, {
      stage: 'see', kind: 'attachment', author: 'you', dedupeKey: `import:${imp.id}`,
      body: `Brought in ${imp.file_name || imp.source} (${imp.kind}).`,
      meta: { importId: imp.id, source: imp.source, importKind: imp.kind, fileName: imp.file_name || null,
        bytes: Number(imp.bytes), keptBytes: Number(imp.kept_bytes), trimmed: Boolean(imp.trimmed) },
    });
  }
  if (project.assessment?.at) {
    add(project.assessment.at, 2, {
      stage: 'see', kind: 'system', author: 'ai', dedupeKey: `assessment:${iso(project.assessment.at)}`,
      body: 'Read what you brought and checked it against your idea.',
      // The same disclosure the live assessment entry carries: sections from the
      // stored assessment, and its settled cost when attribution recorded one.
      meta: { importIds: project.assessment.importIds || [], sections: completeSections(null, project),
        ...(Number.isFinite(project.assessment.costMicros) ? { costMicros: Number(project.assessment.costMicros) } : {}) },
    });
  }
  const coach = coachState(project);
  let seeFirstAi = true;
  coach.messages.forEach((m, i) => {
    const ai = m.role !== 'user';
    add(null, 3 + i / 1000, {
      stage: 'see', kind: i === 0 && m.role === 'user' ? 'post' : 'comment',
      author: m.role === 'user' ? 'you' : 'ai', body: m.content, dedupeKey: `coach:see:${i}`,
      // Reply costs were stored on the message; the first AI reply also gets the
      // structured sections, completed from stored state like the live path.
      ...(ai ? { meta: {
        ...(Number.isFinite(m.costMicros) ? { costMicros: Number(m.costMicros) } : {}),
        ...(seeFirstAi ? { sections: completeSections(null, project), firstResponse: true } : {}),
      } } : {}),
    });
    if (ai) seeFirstAi = false;
  });
  if (coach.done) {
    add(null, 4, {
      stage: 'see', kind: 'system', author: 'system', dedupeKey: 'see:extract',
      body: 'The conversation became your See answers. On to the plan.',
    });
  }
  const specCoach = Array.isArray(project.coach) ? project.coach : [];
  let specFirstAi = true;
  specCoach.forEach((m, i) => {
    if (!m || typeof m.text !== 'string') return;
    const ai = m.role === 'coach';
    // Stored sections and reply cost ride along verbatim; the first AI reply's
    // sections are completed so all three headings render even for legacy turns
    // recorded before the model returned them.
    const sections = ai ? (specFirstAi ? completeSections(m.sections, project) : validSections(m.sections)) : null;
    add(m.at || null, 5 + i / 1000, {
      stage: 'spec', kind: 'comment', author: ai ? 'ai' : 'you',
      body: coachCommentBody(m), dedupeKey: `coach:spec:${i}`,
      meta: { ...(m.phase ? { phase: m.phase } : {}),
        ...(sections ? { sections } : {}),
        ...(ai && specFirstAi ? { firstResponse: true } : {}),
        ...(ai && Number.isFinite(m.costMicros) ? { costMicros: Number(m.costMicros) } : {}) },
    });
    if (ai) specFirstAi = false;
  });
  for (const rev of revisions) {
    add(rev.created_at, 6, {
      stage: 'spec', kind: 'revision', author: rev.source === 'manual' ? 'you' : 'ai',
      body: renderSpecText(rev.spec), specRev: Number(rev.rev), dedupeKey: `spec-rev:${rev.rev}`,
      meta: { source: rev.source },
    });
  }
  for (const a of approvals) {
    add(a.created_at, 7, {
      stage: 'spend', kind: 'system', author: 'you', dedupeKey: `approval:${a.id}`,
      body: `Plan approved for a ${a.tier === 'best' ? 'Best' : 'Fast'} ${a.operation} (revision ${a.spec_rev}).`,
      specRev: Number(a.spec_rev),
      meta: { approvalId: a.id, tier: a.tier, operation: a.operation, maxMicros: Number(a.max_micros) },
    });
  }
  for (const job of jobs) {
    if (!SEND_KINDS.includes(job.kind)) continue;
    if (job.finished_at && ['done', 'failed', 'blocked', 'safety_rule', 'check_pending', 'resting'].includes(job.status)) {
      const version = job.result_json?.version;
      add(job.finished_at, 8, {
        stage: 'build', kind: 'system', author: 'ai', jobId: job.id, dedupeKey: `job:${job.id}:finished`,
        body: job.status === 'done'
          ? `Build finished${version ? `: version ${version} is ready to try` : ''}.`
          : `Build ${job.status === 'check_pending' ? 'finished; its safety check is still pending' : "didn't finish"}.`,
        meta: { jobKind: job.kind, status: job.status, ...(version ? { version: Number(version) } : {}) },
      });
    }
  }
  return out.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.order - b.order));
}

// Ensure the backfill projection exists. Safe inside a caller's transaction (pass tx) or
// standalone (own transaction). Write-through hooks call this before appending their event so
// history lands before the new entry; the marker check is one indexed query after that.
export async function ensureBackfill(sql, project) {
  if (!project?.id) return { backfilled: 0, existing: true };
  const work = async (tx) => {
    await tx('SELECT id FROM projects WHERE id = $1 FOR UPDATE', [project.id]);
    const marker = await tx(`SELECT id FROM thread_entries WHERE project_id = $1 AND meta->>'dedupeKey' = $2`,
      [project.id, BACKFILL_KEY]);
    if (marker.length) return { backfilled: 0, existing: true };
    // Re-read the project inside the lock: the caller's copy may predate a state change.
    const fresh = (await tx('SELECT * FROM projects WHERE id = $1', [project.id]))[0] || project;
    const imports = await tx('SELECT id, source, kind, bytes, kept_bytes, trimmed, file_name, created_at FROM imports WHERE project_id = $1 ORDER BY n', [project.id]);
    const revisions = await tx('SELECT rev, spec, source, created_at FROM spec_revisions WHERE project_id = $1 ORDER BY rev', [project.id]);
    const approvals = await tx('SELECT id, tier, operation, spec_rev, max_micros, created_at FROM approvals WHERE project_id = $1 ORDER BY created_at', [project.id]);
    const jobs = await tx(`SELECT id, kind, status, result_json, finished_at FROM jobs WHERE project_id = $1 AND kind IN ('build', 'fix', 'agent_build') ORDER BY seq`, [project.id]);
    let backfilled = 0;
    for (const c of backfillCandidates(fresh, { imports, revisions, approvals, jobs })) {
      const r = await appendIn(tx, { ...c.entry, at: c.at });
      if (!r.existing) backfilled += 1;
    }
    await appendIn(tx, {
      projectId: project.id, stage: deriveStage(fresh), kind: 'system', author: 'system',
      body: 'Earlier work on this gift, brought into this thread.', dedupeKey: BACKFILL_KEY,
      meta: { hidden: true }, at: iso(fresh.created_at),
    });
    return { backfilled, existing: false };
  };
  if (typeof sql.transaction === 'function') return sql.transaction(work);
  return work(sql);
}

// A Spec coach reply as one comment: the message, its questions, and its takes.
// The conversation is the interface, so nothing the coach asks lives only in a
// demoted coach log the reader would have to open.
export function coachCommentBody(m) {
  const lines = [String(m?.text ?? m?.coach_message ?? '').trim()];
  for (const q of m?.questions || []) if (typeof q === 'string' && q.trim()) lines.push(q.trim());
  for (const t of m?.takes || []) if (t?.name) lines.push(`${t.name}: ${t.summary || ''}`.trim());
  return lines.filter(Boolean).join('\n');
}

// Revision entry for a spec change, shared by every seam that records one (seed, coach draft,
// imported plan, manual save). Author: the reader for manual, the AI otherwise.
export function specRevisionEntry({ projectId, rev, spec, source, at }) {
  return {
    projectId, stage: 'spec', kind: 'revision', author: source === 'manual' ? 'you' : 'ai',
    body: renderSpecText(spec), specRev: Number(rev), dedupeKey: `spec-rev:${rev}`,
    meta: { source }, ...(at ? { at } : {}),
  };
}
