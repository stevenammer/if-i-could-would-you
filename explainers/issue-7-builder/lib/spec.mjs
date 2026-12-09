// The spec shape (CONTRACT v2): { title, for_whom, moment, behaviors: [{ id, when, then }], look, words_to_include: [],
// out_of_scope: [] }. Anything can be saved; only a complete spec can be approved. Approval binds a hash of it.
import { createHash } from 'node:crypto';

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
