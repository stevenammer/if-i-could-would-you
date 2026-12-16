// Fast-fix residual check: catch "applied but the fault remains" before
// commit. It runs after the edits applier returns ok, beside validateGift.
// A flag means the edits answer is unusable and the caller takes the
// whole-page fallback, the same route a refused answer takes. It never
// edits anything and never calls a model.
//
// Small edits are only offered when the problem is checkable, and a plain
// error doesn't count as checkable. isCheckableFixProblem is the one
// definition: validator violations on the structured report, or an error
// naming a missing identifier that L1 can check. A reader report, a plain
// error string, or a TypeError on its own isn't checkable, and those fixes
// take the whole-page route.
//
// L1: only "ReferenceError: NAME is not defined" yields a token. Flag if
// NAME still occurs as an identifier in a script region and isn't declared
// with a value there. A bare declaration still flags.
// L2 is validateGift itself, run by the caller on the same candidate. This
// file deliberately carries no safety pattern map: the real rule names are
// the validator's, and a second pattern list would drift from them.
// L3: an undeclared identifier an edit removed in one place and left in
// untouched script text. The declared-anywhere guard keeps removing one
// use of a shared variable from flagging. L3 has a written stop rule in
// the port doc: remove it if it flags more than 2 percent of the 30
// catalogue faults wrongly.
const RESIDUAL_KEYWORDS = new Set(['const', 'let', 'var', 'function', 'return', 'if', 'else', 'for', 'while', 'new', 'typeof', 'true', 'false', 'null', 'undefined', 'this', 'class', 'await', 'async']);
const RESIDUAL_GLOBALS = new Set(['document', 'window', 'console', 'Math', 'JSON', 'String', 'Number', 'Boolean', 'Array', 'Object', 'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'requestAnimationFrame', 'parseInt', 'parseFloat', 'isNaN']);
const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function isCheckableFixProblem(problem) {
  if (!problem || typeof problem !== 'object') return false;
  if (Array.isArray(problem.violations) && problem.violations.length) return true;
  return /ReferenceError:\s*[A-Za-z_$][A-Za-z0-9_$]*\s+is not defined/.test(String(problem.error || ''));
}

function scriptRegions(html) {
  const regions = [];
  const re = /<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi;
  let m;
  while ((m = re.exec(html))) {
    const start = m.index + m[0].indexOf(m[1]);
    regions.push([start, start + m[1].length]);
  }
  return regions;
}
const stripQuoted = (s) => s.replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`/g, '""');

export function residualCheck({ editedHtml, edits, spans, problem }) {
  const reasons = [];
  if (!Array.isArray(spans) || spans.some(([a, b]) => !(a >= 0 && b >= a && b <= editedHtml.length))) {
    return { flag: true, unverified: true, reasons: [{ leg: 'span', token: null, where: 'span_invalid', count: 0 }] };
  }
  const inSpan = (idx) => spans.some(([a, b]) => idx >= a && idx < b);
  const regions = scriptRegions(editedHtml);
  const inScript = (idx) => regions.some(([a, b]) => idx >= a && idx < b);
  const code = regions.map(([a, b]) => editedHtml.slice(a, b)).join('\n');
  const occurrences = (token) => [...editedHtml.matchAll(new RegExp(`(?<![A-Za-z0-9_$])${escapeRegExp(token)}(?![A-Za-z0-9_$])`, 'g'))].map((m) => m.index);
  const error = typeof problem === 'string' ? problem : (problem?.error || '');

  const ref = String(error).match(/ReferenceError:\s*([A-Za-z_$][A-Za-z0-9_$]*)\s+is not defined/);
  if (ref) {
    const token = ref[1];
    const occ = occurrences(token).filter(inScript);
    const declaredWithValue = new RegExp(`\\b(?:let|var|const)\\s+${escapeRegExp(token)}\\s*=|\\bfunction\\s+${escapeRegExp(token)}\\s*\\(|\\bclass\\s+${escapeRegExp(token)}\\b`).test(code);
    if (occ.length && !declaredWithValue) {
      reasons.push({ leg: 'L1', token, where: occ.some((i) => !inSpan(i)) ? 'untouched' : 'reintroduced', count: occ.length });
    }
  }

  const removed = new Set();
  for (const edit of edits || []) {
    const inReplace = new Set([...stripQuoted(edit.replace).matchAll(/[A-Za-z_$][A-Za-z0-9_$]*/g)].map((m) => m[0]));
    for (const m of stripQuoted(edit.find).matchAll(/(?<![A-Za-z0-9_$.])[A-Za-z_$][A-Za-z0-9_$]*/g)) {
      const token = m[0];
      if (token.length >= 3 && !inReplace.has(token) && !RESIDUAL_KEYWORDS.has(token) && !RESIDUAL_GLOBALS.has(token)) removed.add(token);
    }
  }
  for (const token of removed) {
    if (reasons.some((r) => r.token === token)) continue;
    if (new RegExp(`\\b(?:let|var|const|function|class)\\s+${escapeRegExp(token)}\\b`).test(code)) continue;
    const occ = occurrences(token).filter((i) => inScript(i) && !inSpan(i));
    if (occ.length) reasons.push({ leg: 'L3', token, where: 'untouched', count: occ.length });
  }

  return { flag: reasons.length > 0, unverified: !isCheckableFixProblem(problem), reasons };
}
