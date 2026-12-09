// The privacy screen: deterministic format detectors vendored from See it. Spec it. Send it. Runs on the server before any
// reader text reaches a model, and in the browser while the reader types. It needs no network and no model.
import { detect, luhn } from './vendor/sss-privacy-formats.js';

const KIND = { card_number: 'card', ssn: 'ssn', api_key: 'key', bank_account: 'bank', phone: 'phone', email: 'email', street_address: 'address', date_of_birth: 'dob' };

// Supplemental pass, in this file rather than the vendored one: shapes the vendored detectors miss, each held to the
// same gate the vendored pass uses for its category. Findings merge with the vendored ones below.
const FICTIONAL_EMAIL_DOMAIN = /(^|\.)(example\.(com|org|net)|example|test|invalid|localhost)$/i;
const STREET_SUFFIX = '(?:Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Drive|Dr|Lane|Ln|Court|Ct|Way|Place|Pl|Parkway|Pkwy|Highway|Hwy|Circle|Cir|Terrace|Ter|Trail|Trl)';
const ADDRESS_STOPWORD = new Set(['the', 'a', 'an', 'my', 'your', 'his', 'her', 'their', 'our', 'on', 'in', 'at', 'to', 'of', 'down', 'up', 'across', 'along', 'over', 'under', 'per']);

function supplemental(text) {
  const out = [];
  // Cards with dot or line break separators. The vendored separator class is space and dash only, so a card pasted
  // from a wrapped email or written with dots matches nothing there. Same gate: 13 to 19 digits and Luhn.
  for (const m of text.matchAll(/(?<![\d.-])\d(?:[\s.-]?\d){12,18}(?![\d.-]?\d)/g)) {
    const digits = m[0].replace(/\D/g, '');
    if (digits.length >= 13 && digits.length <= 19 && luhn(digits)) out.push({ kind: 'card', start: m.index, end: m.index + m[0].length });
  }
  // An SSN with space separators and no label. The vendored unlabeled pattern demands dashes; the labeled one
  // accepts spaces. Same invalid ranges as the dashed pattern.
  for (const m of text.matchAll(/(?<![\d-])(?!000|666|9\d\d)\d{3} (?!00)\d{2} (?!0000)\d{4}(?!\d|-\d| \d)/g))
    out.push({ kind: 'ssn', start: m.index, end: m.index + m[0].length });
  // An email address spelled with the word at. Same fictional domain carve-out as the vendored pass. The trailing
  // lookahead rejects a chain link ("me at maya.rivera at gmail.com"), so the span lands on the address itself.
  for (const m of text.matchAll(/(?<![\w.])([A-Za-z0-9_%+-]+(?:\.[A-Za-z0-9_%+-]+)*)\s+at\s+([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})(?![\w-])(?!\s+at\s+[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})/gi))
    if (!FICTIONAL_EMAIL_DOMAIN.test(m[2])) out.push({ kind: 'email', start: m.index, end: m.index + m[0].length });
  // A street address in lowercase. The vendored pattern is case sensitive. Same shape here, plus one guard the
  // capital version does not need: the word before the suffix cannot be a stopword, so "5 people on my street"
  // and "2 cats on my way" stay clean.
  for (const m of text.matchAll(new RegExp(`\\b\\d{1,6}\\s+(?:[NSEW]\\.?\\s+)?((?:[A-Za-z][A-Za-z0-9.'-]*\\s+){1,3})${STREET_SUFFIX}\\b\\.?(?:,?\\s+(?:Apt|Suite|Ste|Unit|#)\\.?\\s*[\\w-]+)?`, 'gi'))) {
    const last = m[1].trim().split(/\s+/).pop().toLowerCase();
    if (!ADDRESS_STOPWORD.has(last)) out.push({ kind: 'address', start: m.index, end: m.index + m[0].length });
  }
  return out;
}

export function screenText(text) {
  if (typeof text !== 'string' || text === '') return { ok: true, findings: [] };
  const all = detect(text).map(({ category, start, end }) => ({ kind: KIND[category] || category, start, end }));
  all.push(...supplemental(text));
  // Same merge as the vendored pass: sort, and a span wholly inside a kept span adds nothing.
  all.sort((a, b) => a.start - b.start || b.end - a.end);
  const findings = [];
  for (const f of all) if (!findings.some((k) => k.start <= f.start && k.end >= f.end)) findings.push(f);
  return { ok: findings.length === 0, findings };
}

// Screens every string inside a JSON-ish value. Returns the first finding's kind, or null.
export function screenValue(value) {
  const stack = [value];
  while (stack.length) {
    const item = stack.pop();
    if (typeof item === 'string') { const r = screenText(item); if (!r.ok) return r.findings[0].kind; }
    else if (Array.isArray(item)) stack.push(...item);
    else if (item && typeof item === 'object') stack.push(...Object.values(item));
  }
  return null;
}
