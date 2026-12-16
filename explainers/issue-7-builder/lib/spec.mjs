// The spec shape (CONTRACT v2): { title, for_whom, moment, behaviors: [{ id, when, then }], look, words_to_include: [],
// out_of_scope: [] }. Anything can be saved; only a complete spec can be approved. Approval binds a hash of it.
import { createHash } from 'node:crypto';
import { redactSecrets, redactSecretsDeep } from './privacy.mjs';

const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : undefined);
const strList = (v, maxItems, maxLen) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string').slice(0, maxItems).map((x) => x.slice(0, maxLen)) : undefined);

// CONTRACT v4 section 5: optional prior art, at most 5. An entry without a name or with a URL that isn't plain https
// (or is over 300 characters) is dropped, never repaired. specProblems ignores it; specHash covers it.
export const httpsUrl = (v) => {
  if (typeof v !== 'string' || v.length > 300 || !/^https:\/\//i.test(v)) return false;
  try { return new URL(v).protocol === 'https:'; } catch { return false; }
};
function priorArt(v) {
  if (!Array.isArray(v)) return undefined;
  return v.filter((p) => p && typeof p === 'object' && typeof p.name === 'string' && p.name.trim() && httpsUrl(p.url))
    .slice(0, 5).map((p) => ({ name: p.name.slice(0, 120), url: p.url, note: typeof p.note === 'string' ? p.note.slice(0, 300) : '' }));
}

export function normalizeSpec(input) {
  const s = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const spec = {
    title: str(s.title, 120),
    for_whom: str(s.for_whom, 200),
    moment: str(s.moment, 200),
    behaviors: Array.isArray(s.behaviors)
      ? s.behaviors.slice(0, 12).filter((b) => b && typeof b === 'object').map((b, i) => ({
        id: typeof b.id === 'string' && /^b\d{1,2}$/.test(b.id) ? b.id : `b${i + 1}`,
        when: str(b.when, 300) ?? '', then: str(b.then, 300) ?? '',
      }))
      : undefined,
    look: str(s.look, 300),
    words_to_include: strList(s.words_to_include, 12, 300),
    out_of_scope: strList(s.out_of_scope, 12, 200),
    prior_art: priorArt(s.prior_art),
  };
  for (const k of Object.keys(spec)) if (spec[k] === undefined) delete spec[k];
  return spec;
}

export function specProblems(spec) {
  const problems = [];
  if (!spec || typeof spec !== 'object') return ['spec'];
  for (const k of ['title', 'for_whom', 'moment', 'look']) if (typeof spec[k] !== 'string' || !spec[k].trim()) problems.push(k);
  if (!Array.isArray(spec.behaviors) || spec.behaviors.length === 0) problems.push('behaviors');
  else {
    const ids = new Set();
    for (const b of spec.behaviors) {
      if (!b.when?.trim() || !b.then?.trim()) problems.push(`behavior ${b.id}`);
      if (ids.has(b.id)) problems.push(`duplicate ${b.id}`);
      ids.add(b.id);
    }
  }
  if (!Array.isArray(spec.words_to_include)) problems.push('words_to_include');
  if (!Array.isArray(spec.out_of_scope)) problems.push('out_of_scope');
  return problems;
}
export const specComplete = (spec) => specProblems(spec).length === 0;

const canonical = (v) => (Array.isArray(v) ? `[${v.map(canonical).join(',')}]`
  : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`
    : JSON.stringify(v));
export const specHash = (spec) => createHash('sha256').update(canonical(spec)).digest('hex');

// ------------------------------------------------------------------ deterministic seed (Dec 11 repair)
// A spec used to exist only if the reader typed in the form, a starter was clicked, the Spec coach
// reached spec_ready, or a JSON plan was imported: with context sitting in confirmed/assessment/See,
// export faithfully rendered the empty template. seedSpec fills only empty fields from that context,
// deterministically, and marks the result a draft in spec_meta. Assumptions are listed in the meta,
// never written into spec fields (never auto-promoted to confirmed); unresolved conflicts are listed
// too. Field clips are word-boundary and named in meta.clipped; the context packet carries the full
// detail the small spec fields cannot. An existing reader-written field is never overwritten.
const clipWord = (v, max) => {
  const t = String(v ?? '').replace(/\s+/g, ' ').trim();
  if (t.length <= max) return { text: t, clipped: false };
  const cut = t.lastIndexOf(' ', max - 1);
  return { text: `${t.slice(0, cut > max * 0.5 ? cut : max - 1)}…`, clipped: true };
};
const firstSentence = (v) => String(v ?? '').split(/(?<=[.!?])\s/)[0];

export const SPEC_FIELDS = ['title', 'for_whom', 'moment', 'look', 'behaviors', 'words_to_include', 'out_of_scope'];

// Provenance (living-spec repair): spec_meta.fields lists the fields the deterministic seed
// filled and the reader has not since confirmed; spec_meta.protectedFields lists fields a
// reader-confirmed source owns (a manual save; an imported plan is only a draft). A spec counts as
// a replaceable seed placeholder only when every filled field is a seeded one and nothing is
// protected — the bare `seeded` flag alone never authorizes replacing content, so a stale or
// legacy flag cannot let an imported plan overwrite manual or coach-written fields.
export const specFieldFilled = (spec, f) => (f === 'behaviors'
  ? Array.isArray(spec?.behaviors) && spec.behaviors.some((b) => b.when?.trim() || b.then?.trim())
  : Array.isArray(spec?.[f]) ? spec[f].some((x) => String(x).trim()) : typeof spec?.[f] === 'string' && Boolean(spec[f].trim()));
export const filledSpecFields = (spec) => SPEC_FIELDS.filter((f) => specFieldFilled(spec, f));
const metaFields = (meta, key) => (Array.isArray(meta?.[key]) ? meta[key] : []).filter((f) => SPEC_FIELDS.includes(f));
export function specIsPureSeed(spec, meta) {
  if (!spec || !filledSpecFields(spec).length) return !spec?.prior_art?.length;
  if (spec.prior_art?.length || metaFields(meta, 'protectedFields').length) return false;
  const seeded = new Set(metaFields(meta, 'fields'));
  return Boolean(meta?.seeded) && filledSpecFields(spec).every((f) => seeded.has(f));
}
// The meta a manual save (PUT /spec, which is also how a starter plan is saved) records: every
// filled field becomes reader-confirmed, and a seeded field the reader emptied is tombstoned,
// so no later seed, coach draft or imported plan refills it. Clearing a reader-written field
// tombstones nothing (the Dec 11 decision: the seed may still help there, as a marked draft).
// Writing a field again lifts its tombstone.
export function manualSpecMeta({ existing = null, meta = null, spec = {}, at = null } = {}) {
  const cleared = new Set(metaFields(meta, 'clearedFields'));
  const seededFields = new Set(metaFields(meta, 'fields'));
  for (const f of SPEC_FIELDS) {
    if (specFieldFilled(spec, f)) cleared.delete(f);
    else if (specFieldFilled(existing, f) && seededFields.has(f)) cleared.add(f);
  }
  return {
    ...(meta || {}), seeded: false, draft: false, source: 'manual', at,
    fields: [], clipped: [], protectedFields: filledSpecFields(spec), clearedFields: [...cleared],
  };
}
// A plan the reader brought back may start Spec only over nothing or a pure seed placeholder.
// Over anything else (manual, coach-written, an earlier imported plan, protected fields) it
// replaces nothing and returns null; the assessment still records what was brought. Tombstoned
// fields stay cleared even in the imported plan. Its fields are a draft proposal, NOT protected:
// the reader has not confirmed a file someone may have handed them, so a coach draft or the
// reader's own edit can replace them; only a manual save protects fields.
export function applyImportedSpec({ existing = null, meta = null, imported = null, at = null, assumptions = [], conflicts = [] } = {}) {
  if (!imported || !specIsPureSeed(existing, meta)) return null;
  // A plan the reader brought back can carry a secret in a field. It is hidden before the spec
  // is stored, so no later prompt, export or thread entry can echo it.
  const spec = redactSecretsDeep(normalizeSpec(imported));
  const cleared = metaFields(meta, 'clearedFields');
  for (const f of cleared) spec[f] = f === 'behaviors' || Array.isArray(spec[f]) ? [] : '';
  if (!spec.title?.trim() && !specFieldFilled(spec, 'behaviors')) return null;
  return {
    spec,
    meta: {
      seeded: false, draft: true, source: 'imported-spec', at, fields: filledSpecFields(spec), clipped: [],
      protectedFields: [], assumptions, conflicts,
      ...(cleared.length ? { clearedFields: cleared } : {}),
    },
  };
}
// A Spec coach spec_ready draft is a proposal the reader asked for, but it must never silently
// overwrite reader-confirmed fields or refill a tombstoned one: protected fields and cleared
// fields keep their current (possibly empty) value, the draft fills or replaces the rest
// (seeded and earlier coach-draft fields are replaceable), and prior art already on the spec
// is kept. Provenance says spec-coach and names the protected fields it preserved.
export function applyCoachSpec({ existing = null, meta = null, draft = null, at = null, assumptions = [], conflicts = [] } = {}) {
  const spec = redactSecretsDeep(normalizeSpec(draft || {}));
  const cleared = metaFields(meta, 'clearedFields');
  // Legacy rows written before protectedFields existed: a manual source owns its filled
  // fields even without the list. An imported plan never does: it is an unconfirmed draft.
  const protectedFields = [...new Set([
    ...metaFields(meta, 'protectedFields'),
    ...(meta?.source === 'manual' ? filledSpecFields(existing) : []),
  ])];
  for (const f of protectedFields) {
    if (specFieldFilled(existing, f)) spec[f] = normalizeSpec(existing)[f];
    else delete spec[f];
  }
  for (const f of cleared) if (!protectedFields.includes(f)) spec[f] = f === 'behaviors' || Array.isArray(spec[f]) ? [] : '';
  if (existing?.prior_art?.length) spec.prior_art = normalizeSpec(existing).prior_art;
  return {
    spec: normalizeSpec(spec),
    meta: {
      seeded: false, draft: true, source: 'spec-coach', at, fields: [], clipped: [],
      protectedFields, assumptions, conflicts,
      ...(cleared.length ? { clearedFields: cleared } : {}),
    },
  };
}
// True when an approval binds exactly the spec now stored (same rev and hash). Automatic
// writers (seed on read, imported plan, coach draft) must not change an approved spec behind
// the reader's back and silently void that approval; only the reader's own save may.
export async function currentSpecApproved(sql, project) {
  if (!project?.spec) return false;
  const rows = await sql('SELECT id FROM approvals WHERE project_id = $1 AND spec_rev = $2 AND spec_hash = $3 LIMIT 1',
    [project.id, Number(project.spec_rev || 0), specHash(project.spec)]);
  return rows.length > 0;
}

export function seedSpec({ existing = null, existingMeta = null, confirmed = [], assessment = null, see = null, at = null, clearedFields = null } = {}) {
  // Tombstones (Dec 11 repair): a field the reader cleared by hand (spec_meta.clearedFields,
  // written by PUT /spec) is never refilled by the seed, however much context says otherwise.
  const cleared = new Set((Array.isArray(clearedFields) ? clearedFields : metaFields(existingMeta, 'clearedFields'))
    .filter((f) => SPEC_FIELDS.includes(f)));
  const values = new Map();
  const put = (key, value) => { if (key && typeof value === 'string' && value.trim() && !values.has(key)) values.set(key, redactSecrets(value.trim())); };
  for (const c of confirmed) put(c.key, c.value);
  for (const s of assessment?.settled || []) put(s.key, s.answer);
  const answers = Array.isArray(see?.answers) ? see.answers : [];
  ['occurrence', 'problem', 'better'].forEach((key, i) => put(key, answers[i]));
  if (!values.size) return null;
  const pick = (...keys) => { for (const k of keys) if (values.has(k)) return values.get(k); return ''; };

  const spec = normalizeSpec(existing || {});
  const fields = [];
  const clipped = [];
  const fill = (field, value, max) => {
    if (!value || cleared.has(field) || (typeof spec[field] === 'string' && spec[field].trim())) return;
    const { text, clipped: wasClipped } = clipWord(value, max);
    if (!text) return;
    spec[field] = text;
    fields.push(field);
    if (wasClipped) clipped.push(field);
  };
  fill('title', firstSentence(pick('title', 'gift')) || firstSentence(pick('better', 'problem')), 120);
  fill('for_whom', pick('who', 'owner', 'informed'), 200);
  fill('moment', pick('occurrence'), 200);
  fill('look', pick('look'), 300);

  const blankBehaviors = !Array.isArray(spec.behaviors) || !spec.behaviors.some((b) => b.when?.trim() || b.then?.trim());
  if (blankBehaviors && !cleared.has('behaviors')) {
    const seen = new Set();
    const candidates = [];
    for (const key of ['better', 'mechanics', 'preserve', 'constraints', 'gift', 'details', 'problem', 'approach', 'first_test']) {
      const v = values.get(key);
      if (v && !seen.has(v)) { seen.add(v); candidates.push(v); }
    }
    // Any other settled detail becomes a behavior too: it is governing context, not decoration.
    for (const [key, v] of values) {
      if (!seen.has(v) && !['title', 'who', 'owner', 'informed', 'occurrence', 'look', 'avoid', 'out_scope'].includes(key)) { seen.add(v); candidates.push(v); }
    }
    if (candidates.length) {
      const moment = pick('occurrence');
      spec.behaviors = candidates.slice(0, 12).map((v, i) => {
        const then = clipWord(v, 300);
        if (then.clipped && !clipped.includes('behaviors')) clipped.push('behaviors');
        // Read as "When it's Sam's birthday, then a small card page...", not "When Sam's birthday, then A small...".
        const when = i === 0 && moment ? clipWord(/^(when|on|at|it's|it is|they|she|he|we|i)\b/i.test(moment) ? moment : `it's ${moment}`, 300).text : 'they use it';
        const text = then.text.replace(/[.\s]+$/, '').replace(/^(A|An|The|It|They|This|That|Some|She|He|Her|His|Their|There|You|Your|We|Our|Each|Every|One)\b/, (w) => w.toLowerCase());
        return { id: `b${i + 1}`, when, then: text };
      });
      fields.push('behaviors');
    }
  }
  // words_to_include means exact words shown on screen (the bake-off checks them verbatim). A
  // "details" answer is a direction ("mention our first hike"), so it is never seeded here: copied
  // in, the builder printed the instruction itself on the gift (reader run, Dec 16). It still
  // reaches the builder through look and behaviors above, as something to act on.
  if (!Array.isArray(spec.words_to_include)) spec.words_to_include = [];
  if (!Array.isArray(spec.out_of_scope) || !spec.out_of_scope.length) {
    const avoid = cleared.has('out_of_scope') ? '' : pick('avoid', 'out_scope', 'frontline', 'skeptic');
    const parts = avoid ? avoid.split(/[;\n]/).map((p) => clipWord(p, 200).text).filter(Boolean).slice(0, 12) : [];
    spec.out_of_scope = parts;
    if (parts.length) fields.push('out_of_scope');
  }
  if (!fields.length) return null;
  // Provenance stays truthful when the seed only tops up a spec that already has content:
  // seeded is true only when every filled field came from the seed (this run or an earlier
  // one, whose fields are carried forward, not forgotten). Over manual, coach-written or
  // imported content the seed fills empty fields but claims neither the spec nor its source,
  // so nothing downstream treats reader-confirmed content as a replaceable placeholder.
  const priorSeeded = metaFields(existingMeta, 'fields').filter((f) => specFieldFilled(existing, f));
  const seededFields = [...new Set([...priorSeeded, ...fields])];
  const protectedFields = metaFields(existingMeta, 'protectedFields').filter((f) => specFieldFilled(existing, f));
  const seeded = !protectedFields.length && !spec.prior_art?.length
    && filledSpecFields(spec).every((f) => seededFields.includes(f));
  const meta = {
    ...(existingMeta || {}),
    seeded,
    draft: seeded ? true : Boolean(existingMeta?.draft ?? true),
    source: seeded ? 'context-seed' : (existingMeta?.source && existingMeta.source !== 'context-seed' ? existingMeta.source : 'context-seed'),
    at,
    fields: seededFields,
    clipped: [...new Set([...(Array.isArray(existingMeta?.clipped) ? existingMeta.clipped.filter((f) => priorSeeded.includes(f)) : []), ...clipped])],
    protectedFields,
    ...(cleared.size ? { clearedFields: [...cleared] } : { clearedFields: [] }),
    assumptions: assessment ? (assessment.assumptions || []).map((a) => a.text) : (existingMeta?.assumptions || []),
    conflicts: assessment ? (assessment.conflicts || []).map((c) => c.topic) : (existingMeta?.conflicts || []),
  };
  return { spec: normalizeSpec(spec), meta };
}

// Living-spec-lite: one row per recorded change (seed, coach draft, imported plan, manual form
// save via PUT /spec with source 'manual'). Rev+hash bind approval exactly as before.
export async function recordSpecRevision(sql, { id, projectId, rev, spec, source, at }) {
  await sql(`INSERT INTO spec_revisions (id, project_id, rev, hash, spec, source, created_at)
    VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7::timestamptz) ON CONFLICT (project_id, rev) DO NOTHING`,
  [id, projectId, rev, specHash(spec), JSON.stringify(spec), source, at]);
}
export async function specRevisions(sql, projectId) {
  const rows = await sql('SELECT rev, hash, source, created_at FROM spec_revisions WHERE project_id = $1 ORDER BY rev', [projectId]);
  return rows.map((r) => ({ rev: Number(r.rev), hash: r.hash, source: r.source, at: new Date(r.created_at).toISOString() }));
}
// The spec state the screen and export read: seeded/draft provenance, open assumptions and
// unresolved conflicts (never inside the spec), and the revision history.
export function specStateView({ spec = null, meta = null, revisions = [] } = {}) {
  return {
    seeded: Boolean(meta?.seeded),
    draft: Boolean(meta?.draft ?? meta?.seeded),
    source: meta?.source || null,
    seededAt: meta?.at || null,
    seededFields: meta?.fields || [],
    protectedFields: meta?.protectedFields || [],
    clearedFields: meta?.clearedFields || [],
    clippedFields: meta?.clipped || [],
    assumptions: meta?.assumptions || [],
    conflicts: meta?.conflicts || [],
    revisions,
    complete: spec ? specComplete(spec) : false,
    problems: spec ? specProblems(spec) : ['spec'],
  };
}
