// The thread view: one persistent post-and-comment thread over the same project, rendered as
// cards by entry kind with a You/AI byline, attachment chips, queued state, a per-entry cost
// slot (only when the entry carries cost data), and revision entries with a line diff against
// the previous revision. Every piece of reader/model text is set with textContent.
//
// Adapted from See it. Spec it. Send it. demo/lib/ui.js renderThread/byline/avatar (lines
// 17-28, 74-114), commit 74a2649, Apache-2.0 (see VENDORED.md): the demo's client-DOM,
// text-node-only card dispatch, with its fictional roster replaced by You/AI/System, entry
// kinds post/comment/attachment/system/revision, and cost/attachment/queued slots added.
// lineDiff below is copied as-is from SSS core/diff.js (lines 1-18), same commit and license;
// only this header was added. SSS :root tokens are not copied; app.css token-remaps the card
// styles to both builder skins.

// Small, deterministic line diff for version history. It is presentation data, never authority.
export const lineDiff = (before = '', after = '') => {
  if (before === '' && after === '') return [];
  const oldLines = String(before).split('\n'); const newLines = String(after).split('\n');
  const lengths = Array.from({ length: oldLines.length + 1 }, () => Array(newLines.length + 1).fill(0));
  for (let oldAt = oldLines.length - 1; oldAt >= 0; oldAt -= 1) for (let newAt = newLines.length - 1; newAt >= 0; newAt -= 1) {
    lengths[oldAt][newAt] = oldLines[oldAt] === newLines[newAt]
      ? lengths[oldAt + 1][newAt + 1] + 1
      : Math.max(lengths[oldAt + 1][newAt], lengths[oldAt][newAt + 1]);
  }
  const result = []; let oldAt = 0; let newAt = 0;
  while (oldAt < oldLines.length || newAt < newLines.length) {
    if (oldAt < oldLines.length && newAt < newLines.length && oldLines[oldAt] === newLines[newAt]) { result.push({ kind: 'same', line: oldLines[oldAt] }); oldAt += 1; newAt += 1; }
    else if (newAt < newLines.length && (oldAt === oldLines.length || lengths[oldAt][newAt + 1] > lengths[oldAt + 1][newAt])) { result.push({ kind: 'added', line: newLines[newAt] }); newAt += 1; }
    else { result.push({ kind: 'removed', line: oldLines[oldAt] }); oldAt += 1; }
  }
  return result;
};

export const THREAD_STAGE_LABELS = Object.freeze({ see: 'See it!', spec: 'Spec it!', spend: 'Spend it!', build: 'Build it!' });
const KIND_LABELS = { post: 'Post', comment: '', attachment: 'Attachment', system: '', revision: 'Plan revision' };
const AUTHOR_LABELS = { you: 'You', ai: 'AI', system: 'System' };

// The one composer, in the active stage only. Post is always Post; the advance
// button names the act that moves on: Spec it! (See to Spec), On to Spend it! (Spec to
// Spend), Spend it! (the explicit authorization in Spend). Build has no advance:
// sharing lives in the Build post itself.
export function sendLabel() {
  return 'Post';
}
export function advanceLabel(stage) {
  if (stage === 'see') return 'Spec it!';
  if (stage === 'spec') return 'On to Spend it!';
  if (stage === 'spend') return 'Spend it!';
  return '';
}
export function composerPlaceholder() {
  return 'Answer questions, correct assumptions or add something new...';
}

function h(doc, tag, props = {}, ...kids) {
  const el = doc.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === false || value === null || value === undefined) continue;
    if (key === 'class') el.className = value;
    else if (key === 'text') el.textContent = value;
    else el.setAttribute(key, value === true ? '' : String(value));
  }
  for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) el.append(kid.nodeType ? kid : doc.createTextNode(String(kid)));
  return el;
}

const kb = (bytes) => (bytes < 1024 ? `${bytes} bytes` : `${Math.round(bytes / 1024)} KB`);

function byline(doc, entry, money, { firstAi = false } = {}) {
  const extras = [];
  const kindLabel = entry.meta?.proposedPlan ? 'Proposed plan revision'
    : entry.meta?.buildPlan ? 'Build plan' : KIND_LABELS[entry.kind];
  if (kindLabel) extras.push(h(doc, 'span', { class: 'badge tag', text: entry.kind === 'revision' && entry.specRev && !entry.meta?.buildPlan && !entry.meta?.proposedPlan ? `${kindLabel} ${entry.specRev}` : kindLabel }));
  extras.push(h(doc, 'span', { class: 'badge stage-tag', text: THREAD_STAGE_LABELS[entry.stage] || entry.stage }));
  const queueLabel = { queued: 'Queued for the next build', applying: 'In this build', addressed: 'Addressed in a build', deferred: 'Deferred', discussed: 'Discussed, not queued for a build' }[entry.queueStatus]
    || (entry.queued || entry.meta?.queued ? 'Queued for the next build' : null);
  if (queueLabel) extras.push(h(doc, 'span', { class: `badge queued queue-${entry.queueStatus || 'queued'}`, text: queueLabel }));
  // Per-entry cost slot: rendered only when the entry carries cost data, omitted otherwise.
  if (Number.isFinite(entry.costMicros) && typeof money === 'function' && !entry.meta?.proposedPlan) {
    const label = entry.author === 'ai' && (entry.kind === 'comment' || firstAi)
      ? `this reply cost ${money(entry.costMicros)}` : `${money(entry.costMicros)} AI cost`;
    extras.push(h(doc, 'span', { class: 'badge cost', text: label }));
  }
  return h(doc, 'div', { class: 'byline' },
    h(doc, 'span', { class: 'avatar', 'data-author': entry.author, 'aria-hidden': 'true', text: entry.author === 'ai' ? 'AI' : entry.author === 'you' ? 'You' : '·' }),
    h(doc, 'strong', { text: firstAi ? 'AI \u00B7 First response' : (AUTHOR_LABELS[entry.author] || entry.author) }),
    ...extras);
}

function attachmentChip(doc, entry) {
  const m = entry.meta || {};
  if (entry.kind !== 'attachment' && !m.importId) return null;
  const parts = [m.fileName || m.source || 'Attachment'];
  if (m.importKind) parts.push(m.importKind);
  if (Number.isFinite(m.keptBytes)) parts.push(kb(m.keptBytes));
  if (m.trimmed) parts.push('trimmed to fit, and it says so above');
  return h(doc, 'p', { class: 'thread-attach', text: parts.join(' · ') });
}

function revisionDiff(doc, entry, previous) {
  if (entry.kind !== 'revision' || !previous) return null;
  const lines = lineDiff(previous.body, entry.body).filter((l) => l.kind !== 'same');
  const details = h(doc, 'details', { class: 'thread-diff' },
    h(doc, 'summary', { text: lines.length
      ? (entry.stage === 'build' ? 'What changed in the plan' : `What changed since revision ${previous.specRev ?? ''}`.trim())
      : 'No line changes since the previous revision' }));
  for (const line of lines) {
    details.append(h(doc, 'p', { class: 'diff-line', 'data-diff': line.kind, text: `${line.kind === 'added' ? '+' : '-'} ${line.line}` }));
  }
  return details;
}

// A proposal reads plainly first: what would change and why, in the summary the
// discussion returned. The full plan text is technical detail, collapsed underneath
// with the diff; a legacy proposal without a summary still gets a plain first line.
// A revision entry is history; the living post is the current text. Show its first
// line and keep the full text collapsed, so the same plan is not printed twice on
// one screen (the diff underneath says what changed).
function revisionBodyBlock(doc, entry) {
  if (entry.kind !== 'revision' || entry.meta?.proposedPlan) return null;
  const firstLine = String(entry.body || '').split('\n')[0];
  return h(doc, 'div', { class: 'revision-body' },
    h(doc, 'p', { class: 'thread-body', text: firstLine }),
    h(doc, 'details', { class: 'revision-full' },
      h(doc, 'summary', { text: 'The full text of this revision' }),
      h(doc, 'p', { class: 'thread-body', text: entry.body })));
}
function proposalSummaryBlock(doc, entry) {
  if (!entry.meta?.proposedPlan) return null;
  const s = entry.meta.proposalSummary;
  const wrap = h(doc, 'div', { class: 'proposal-summary' });
  if (s && typeof s.what === 'string' && s.what.trim()) {
    wrap.append(h(doc, 'p', { class: 'proposal-what', text: `What would change: ${s.what.trim()}` }));
    if (typeof s.why === 'string' && s.why.trim()) {
      wrap.append(h(doc, 'p', { class: 'proposal-why', text: `Why: ${s.why.trim()}` }));
    }
  } else {
    wrap.append(h(doc, 'p', { class: 'proposal-what', text: 'What would change: the plan, as discussed in the reply above.' }));
  }
  return wrap;
}
function proposalPlanDetails(doc, entry) {
  if (!entry.meta?.proposedPlan) return null;
  return h(doc, 'details', { class: 'proposal-plan' },
    h(doc, 'summary', { text: 'The full proposed plan (technical)' }),
    h(doc, 'p', { class: 'thread-body', text: entry.body }));
}
function proposalAction(doc, entry, { onProposal, selectedProposalId, appliedProposals, readOnly = false }) {
  if (!entry.meta?.proposedPlan) return null;
  if (appliedProposals.has(entry.id)) {
    return h(doc, 'p', { class: 'thread-proposal-state', text: 'Applied by your authorization; this was the plan for that build.' });
  }
  const selected = selectedProposalId === entry.id;
  const wrap = h(doc, 'div', { class: 'thread-proposal' },
    h(doc, 'p', { class: 'hint', text: selected
      ? 'Selected: your next build or fix authorization will apply this plan revision. Nothing has built or spent yet.'
      : 'Proposal only: nothing changes until you select it and then authorize a build or fix.' }));
  // In locked (completed-stage) history the proposal is read-only: it stays
  // readable, but selecting it belongs to the active stage only.
  if (!readOnly && typeof onProposal === 'function') {
    const button = h(doc, 'button', { type: 'button', class: 'proposal-apply', 'data-proposal-id': entry.id,
      text: selected ? 'Do not apply this revision' : 'Apply this revision in my next build' });
    button.addEventListener('click', () => onProposal(selected ? null : entry.id));
    wrap.append(button);
  }
  return wrap;
}

// Structured sections an AI entry may carry (meta.sections): what is established,
// what is only assumed (violet), and what is still open (amber). Rendered as lists
// with textContent. A later reply repeats only the sections it carries (the living
// post always shows all three), but a stage's FIRST AI response always renders all
// three distinct headings, with honest empty text instead of a vanishing section.
const SECTION_DEFS = [
  ['established', 'Established requirements', 'list-established', 'Nothing established yet.'],
  ['assumptions', 'Assumptions', 'list-assumptions', 'No assumptions right now.'],
  ['openQuestions', 'Open questions', 'list-open', 'No open questions right now.'],
];
export function sectionsBlock(doc, sections, { complete = false } = {}) {
  if (!complete && (!sections || typeof sections !== 'object')) return null;
  const wrap = h(doc, 'div', { class: 'entry-sections' });
  let any = false;
  for (const [key, heading, className, emptyText] of SECTION_DEFS) {
    const items = (Array.isArray(sections?.[key]) ? sections[key] : [])
      .map((t) => String(t ?? '').trim()).filter(Boolean);
    if (!items.length && !complete) continue;
    any = true;
    wrap.append(h(doc, 'h4', { class: `section-heading ${className}`, text: heading }));
    if (!items.length) { wrap.append(h(doc, 'p', { class: 'section-empty', text: emptyText })); continue; }
    const ul = h(doc, 'ul', { class: className });
    for (const item of items) ul.append(h(doc, 'li', { text: item }));
    wrap.append(ul);
  }
  return any ? wrap : null;
}

// Render one stage's conversation into an <ol>. Entries arrive ordered by seq from GET /thread.
// A proposed plan revision (from Build/Spend discussion) carries an explicit select button:
// selecting it does not build or spend; it only names the proposal the next build/fix
// authorization will apply. Applied proposals say so and offer no button.
export function renderThread(doc, root, entries, { money = null, lastSeenSeq = 0, onProposal = null, selectedProposalId = null, readOnly = false } = {}) {
  root.replaceChildren();
  if (!entries?.length) {
    root.append(h(doc, 'li', { class: 'thread-empty', text: 'Nothing here yet.' }));
    return;
  }
  const appliedProposals = new Set(entries.flatMap((e) => (e.meta?.planApplied && Array.isArray(e.meta.entryIds) ? e.meta.entryIds : [])));
  const previousRevisionByStage = new Map();
  const aiSeenByStage = new Set();
  for (const entry of entries) {
    const firstAi = entry.author === 'ai' && (entry.meta?.firstResponse || ((entry.kind === 'comment' || entry.kind === 'post') && !aiSeenByStage.has(entry.stage)));
    if (entry.author === 'ai' && (entry.kind === 'comment' || entry.kind === 'post')) aiSeenByStage.add(entry.stage);
    const card = h(doc, 'article', {
      class: `thread-entry kind-${entry.kind} author-${entry.author}${entry.seq > lastSeenSeq && lastSeenSeq ? ' fresh' : ''}${entry.meta?.proposedPlan ? ' is-proposal' : ''}${entry.meta?.proposedPlan && selectedProposalId === entry.id ? ' proposal-selected' : ''}`,
      'data-seq': String(entry.seq), 'data-kind': entry.kind,
    }, byline(doc, entry, money, { firstAi }),
    proposalSummaryBlock(doc, entry),
    revisionBodyBlock(doc, entry),
    entry.meta?.proposedPlan || entry.kind === 'revision' ? null
      : h(doc, 'p', { class: entry.kind === 'system' ? 'thread-body sys' : 'thread-body', text: entry.body }),
    sectionsBlock(doc, entry.meta?.sections, { complete: firstAi }),
    entry.queueStatus === 'deferred' && entry.queueReason
      ? h(doc, 'p', { class: 'thread-queue-reason', text: entry.queueReason }) : null,
    attachmentChip(doc, entry),
    proposalAction(doc, entry, { onProposal, selectedProposalId, appliedProposals, readOnly }),
    revisionDiff(doc, entry, previousRevisionByStage.get(entry.stage)),
    proposalPlanDetails(doc, entry));
    if (entry.kind === 'revision') previousRevisionByStage.set(entry.stage, entry);
    root.append(h(doc, 'li', {}, card));
  }
}
