// Stage budgets for See, Spec and Send (CONTRACT v4): one definition of what a stage has spent, the two Markdown
// deliverables, the free copy-out prompt and the strict paste-back. The copy-out and paste-back follow the pattern of
// See it. Spec it. Send it. public/vision-quest.js portableQuestPrompt / importPortableMemo (Apache-2.0): a free prompt
// out, and a size-capped paste back in that's labeled as model output and can't change anything by itself.
import { validateQuest, deriveQuest, playback, STEPS, QUEST_MODEL_LABEL } from './quest.mjs';
import { specProblems, specHash } from './spec.mjs';
import { SEARCH_LABEL } from './search.mjs';

// The drafting/preflight.js label, on every model draft.
export const DRAFT_LABEL = "Model output, review required. It can't approve or change anything.";
export const FEEDBACK_LABEL = 'Pasted from another chat. Treat it as a suggestion.';
export const MAX_MD_BYTES = 64 * 1024;

// ------------------------------------------------------------------ stage spend (section 2)

export const STAGE_KINDS = Object.freeze({ see: ['see_assist', 'import_assess', 'import_vision', 'quest_coach', 'quest_extract'], spec: ['spec_turn', 'spec_revise'], send: ['build', 'fix', 'agent_build', 'recheck'] });
export function stageOfKind(kind, stage = null) {
  if (kind === 'search') return stage === 'see' || stage === 'spec' ? stage : null;
  for (const [name, kinds] of Object.entries(STAGE_KINDS)) if (kinds.includes(kind)) return name;
  return null;
}

// Pending micros plus settled actual_micros of the reservations of a project's jobs in one stage. Released and expired
// reservations count as zero. Every project job's reservation key starts with job:<jobId>: (callOnce and the gateway),
// so this generalizes runLedgerMicros from one run to one stage.
const USED = "COALESCE(SUM(CASE WHEN r.state = 'settled' THEN r.actual_micros WHEN r.state = 'reserved' THEN r.micros ELSE 0 END), 0)::bigint";
const STAGE_SQL = `CASE WHEN j.kind = 'search' THEN j.stage ${Object.entries(STAGE_KINDS).map(([stage, kinds]) => `WHEN j.kind IN (${kinds.map((k) => `'${k}'`).join(', ')}) THEN '${stage}'`).join(' ')} END`;

// With { payer: 'reader' } only what the reader was charged (site-paid moderation and free regenerations are left
// out), which is what the person ledger counts; CONTRACT v5 section 1's figures use that.
export async function stageUsed(sql, projectId, stage, { payer = null } = {}) {
  const rows = await sql(`SELECT ${USED} AS used FROM reservations r JOIN jobs j ON r.idempotency_key LIKE 'job:%' AND split_part(r.idempotency_key, ':', 2) = j.id::text
    WHERE j.project_id = $1 AND (${STAGE_SQL}) = $2${payer ? ' AND r.payer = $3' : ''}`, payer ? [projectId, stage, payer] : [projectId, stage]);
  return Number(rows[0]?.used || 0);
}

// The same sum for one job (a Send turn's usedMicros).
export async function jobUsed(sql, jobId) {
  const rows = await sql(`SELECT ${USED} AS used FROM reservations r WHERE r.idempotency_key LIKE 'job:%' AND split_part(r.idempotency_key, ':', 2) = $1`, [String(jobId)]);
  return Number(rows[0]?.used || 0);
}
export async function jobsUsed(sql, jobIds, { payer = null } = {}) {
  if (!jobIds.length) return new Map();
  const rows = await sql(`SELECT split_part(r.idempotency_key, ':', 2) AS job_id, ${USED} AS used FROM reservations r
    WHERE r.idempotency_key LIKE 'job:%' AND split_part(r.idempotency_key, ':', 2) = ANY($1::text[])${payer ? ' AND r.payer = $2' : ''} GROUP BY 1`, payer ? [jobIds.map(String), payer] : [jobIds.map(String)]);
  return new Map(rows.map((r) => [r.job_id, Number(r.used)]));
}

// ------------------------------------------------------------------ money words

export const dollars = (micros) => `$${(Math.max(0, Number(micros) || 0) / 1_000_000).toFixed(2)}`;
export const dollarsDown = (micros) => `$${(Math.floor((Math.max(0, Number(micros) || 0)) / 10_000) / 100).toFixed(2)}`;
// A minimum shown in dollars rounds up to whole cents, so the shown number always covers it.
export const dollarsUp = (micros) => `$${(Math.ceil((Math.max(0, Number(micros) || 0)) / 10_000) / 100).toFixed(2)}`;

// ------------------------------------------------------------------ Markdown

// Third-party and model text: every Markdown control character is backslash-escaped, line breaks become spaces, so it
// can't make a heading, a list, a link or HTML.
export const mdEscape = (v) => String(v ?? '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').replace(/\r?\n|\r/g, ' ')
  .replace(/[\\`*_{}[\]()#+\-.!|<>~&:]/g, (c) => `\\${c}`);
// The reader's own words: only what could make a link, HTML or code is escaped, so their text reads as they typed it.
export const mdReader = (v) => String(v ?? '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').replace(/\r?\n|\r/g, ' ')
  .replace(/[\\`[\]<>]/g, (c) => `\\${c}`);

function capBytes(text, max = MAX_MD_BYTES) {
  if (Buffer.byteLength(text) <= max) return text;
  let cut = text.slice(0, max);
  while (Buffer.byteLength(cut) > max - 40) cut = cut.slice(0, -256);
  return `${cut}\n\n(Cut here to keep the file small.)\n`;
}

function resultLines(searches) {
  const lines = [];
  for (const s of searches) {
    lines.push(`Search ${s.n}: ${mdReader(s.query)}`);
    if (!s.results?.length) { lines.push('', '- Nothing found.', ''); continue; }
    lines.push('');
    for (const r of s.results) {
      lines.push(`- ${mdEscape(r.title)} (${mdEscape(r.source)}${r.license ? `, ${mdEscape(r.license)}` : ''}): ${mdEscape(r.url)}. ${mdEscape(r.snippet)}`);
    }
    lines.push('');
  }
  return lines;
}

const CHECK_KEYS = ['have', 'pay_for', 'free', 'setting'];
const optionLabel = (key, value) => STEPS.find((s) => s.key === key)?.options?.find(([v]) => v === value)?.[1] || value;

// see.md (section 3). The caller has already checked the quest is done or stopped.
export function seeMarkdown({ quest, searches = [], used = 0, cap = 0, assist = null }) {
  const { answers } = validateQuest(quest);
  const draft = deriveQuest(quest);
  const title = `# See: ${mdReader(String(answers.problem?.value || 'your idea').slice(0, 80))}`;
  if (draft.stopped) return capBytes(`${title}\n\n${draft.message}\n`);
  const lines = [title, '', '## In your words', ''];
  for (const step of STEPS) {
    const a = answers[step.key];
    if (!a) continue;
    lines.push(`- ${step.question}`, `  ${mdReader(step.options ? optionLabel(step.key, a.value) : a.value)}${a.note ? ` (note: ${mdReader(a.note)})` : ''}`);
  }
  lines.push('', '## Playback', '');
  for (const line of playback(quest).split('\n')) lines.push(mdReader(line), '');
  lines.push('## What already exists', '');
  for (const key of CHECK_KEYS) {
    const a = answers[key];
    lines.push(`- ${STEPS.find((s) => s.key === key).question} ${mdReader(optionLabel(key, a.value))}${a.note ? ` (note: ${mdReader(a.note)})` : ''}`);
  }
  lines.push('');
  if (searches.length) lines.push(SEARCH_LABEL, '', ...resultLines(searches));
  else lines.push('No searches yet.', '');
  lines.push('## Recommendation', '', `${draft.recommendation}. ${draft.reason}`, '',
    `Signal score ${draft.signal.score} (threshold ${draft.signal.threshold}). ${draft.signal.note}`, '');
  lines.push('## Spend', '', `AI help used: ${dollars(used)} of ${dollars(cap)}.`, '');
  if (assist) {
    lines.push('## AI draft', '', QUEST_MODEL_LABEL, '', mdEscape(assist.summary), '');
    for (const q of assist.questions || []) lines.push(`- ${mdEscape(q)}`);
    lines.push('');
  }
  return capBytes(lines.join('\n'));
}

// spec.md (section 5), in exportText's plain list style.
export function specMarkdown({ spec = {}, searches = [] }) {
  const problems = specProblems(spec);
  const lines = [];
  if (problems.length) lines.push(`Not finished yet: ${problems.join(', ')}`, '');
  lines.push(`# Spec: ${mdReader(spec.title || 'Untitled')}`, '');
  lines.push('## For', '', mdReader(spec.for_whom || ''), '');
  lines.push('## The moment', '', mdReader(spec.moment || ''), '');
  lines.push('## What it does', '');
  for (const b of spec.behaviors || []) lines.push(`- ${b.id}: when ${mdReader(b.when)}, then ${mdReader(b.then)}`);
  lines.push('', '## Look', '', mdReader(spec.look || ''), '');
  lines.push('## Words to include', '');
  for (const w of spec.words_to_include || []) lines.push(`- ${mdReader(w)}`);
  lines.push('', '## Out of scope', '');
  for (const w of spec.out_of_scope || []) lines.push(`- ${mdReader(w)}`);
  lines.push('', '## Already out there', '');
  for (const p of spec.prior_art || []) lines.push(`- ${mdEscape(p.name)}: ${mdEscape(p.url)}${p.note ? `. ${mdEscape(p.note)}` : ''}`);
  if (searches.length) lines.push(...(spec.prior_art?.length ? [''] : []), SEARCH_LABEL, '', ...resultLines(searches));
  else if (!spec.prior_art?.length) lines.push('Nothing listed yet.', '');
  lines.push('', '## Spec hash', '', specHash(spec), '');
  return capBytes(lines.join('\n'));
}

// The free copy-out: the MD plus fixed words for another chat.
export const MAX_FEEDBACK_CHARS = 8000;
export function specExport({ spec = {}, searches = [] }) {
  const md = specMarkdown({ spec, searches });
  const prompt = `${md}\n---\n\nAbove is the plan for a small gift web page. Read it and tell me what you'd change.\n`
    + `Reply as plain text of at most ${MAX_FEEDBACK_CHARS} characters, one line per change, each line like this:\n`
    + '<part>: <change> because <reason>\n'
    + 'The part is one of: title, for, moment, what it does, look, words to include, out of scope, already out there.\n'
    + "No code and no links you haven't checked. Don't rewrite the whole plan.\n";
  return { md, prompt };
}

// The strict paste-back: source 1 to 40 characters, text 1 to 8000. Returns { ok, source, text } or { ok: false }.
export function readFeedback(body) {
  const source = typeof body?.source === 'string' ? body.source.trim() : '';
  const text = typeof body?.text === 'string' ? body.text : '';
  if (!source || source.length > 40) return { ok: false, field: 'source' };
  if (!text.trim() || text.length > MAX_FEEDBACK_CHARS) return { ok: false, field: 'text' };
  return { ok: true, source, text };
}

// ------------------------------------------------------------------ model output checks

export function validAssist(json) {
  if (!json || typeof json !== 'object' || typeof json.summary !== 'string' || !json.summary.trim()) return null;
  const questions = Array.isArray(json.questions) ? json.questions.filter((q) => typeof q === 'string' && q.trim()).slice(0, 3).map((q) => q.slice(0, 200)) : [];
  return { summary: json.summary.slice(0, 600), questions, label: DRAFT_LABEL };
}

// The Vision Quest coach's two replies, checked like every other model reply here. A turn: one reply, an
// optional ready flag, the areas it settled (known keys only, the reader's words), the assumptions it named.
// The extraction: the three See answers (any may be empty; the job, not this check, decides that is not enough)
// and what it had to guess.
export function validQuestCoachReply(json) {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return null;
  if (typeof json.reply !== 'string' || !json.reply.trim()) return null;
  const settled = Array.isArray(json.settled)
    ? json.settled.filter((s) => s && typeof s.key === 'string' && typeof s.value === 'string' && s.value.trim()).slice(0, 7)
      .map((s) => ({ key: s.key.slice(0, 40), value: s.value.trim().slice(0, 1000) }))
    : [];
  const assumptions = Array.isArray(json.assumptions)
    ? json.assumptions.filter((a) => typeof a === 'string' && a.trim()).slice(0, 5).map((a) => a.trim().slice(0, 300))
    : [];
  return { reply: json.reply.trim().slice(0, 1200), ready: Boolean(json.ready), settled, assumptions };
}

export function validQuestExtract(json) {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return null;
  const field = (v) => (typeof v === 'string' ? v.trim().slice(0, 1000) : '');
  const assumptions = Array.isArray(json.assumptions)
    ? json.assumptions.filter((a) => typeof a === 'string' && a.trim()).slice(0, 8).map((a) => a.trim().slice(0, 300))
    : [];
  return { occurrence: field(json.occurrence), problem: field(json.problem), better: field(json.better), assumptions };
}

export function validRevise(json, normalizeSpec) {
  if (!json || typeof json !== 'object' || !json.proposal || typeof json.proposal !== 'object' || Array.isArray(json.proposal)) return null;
  const proposal = normalizeSpec(json.proposal);
  const changes = Array.isArray(json.changes)
    ? json.changes.filter((c) => c && typeof c.part === 'string' && c.part.trim()).slice(0, 12).map((c) => ({ part: c.part.slice(0, 60), why: String(c.why ?? '').slice(0, 300) }))
    : [];
  return { proposal, changes, label: DRAFT_LABEL };
}
