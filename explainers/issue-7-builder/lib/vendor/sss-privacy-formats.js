// Vendored from See it. Spec it. Send it. (Copyright 2026 Steven Ammer, Apache-2.0; see LICENSE-APACHE and NOTICE).
// Source: provider/privacy.js at commit 4443b7915b4b029b5c85d06212cb691c3b256c60, lines 1-122 (layer 1, deterministic
// formats) only. Modified: the node:crypto import and the unused digest helper were removed so the file also runs in
// the browser; layer 2 (local model) and configuration were not copied. See VENDORED.md.
// Local privacy screen. It runs BEFORE any visitor or employee text is sent to a cloud model.
//
// Two layers, both local, nothing leaves the host:
//   1. Deterministic detectors for formats (card numbers with Luhn, SSN-like, phone, email, street address, keys and tokens,
//      IBAN and routing numbers, dates of birth). This is the hard floor: it needs no model and cannot be talked out of a hit.
//   2. A local OpenAI-compatible model (a small Qwen on the Oracle box) for judgment calls the formats cannot see: customer
//      names with account details, internal financials, HR details, unreleased plans, credentials described in words,
//      "company confidential" content. A small model is a filter, not a guarantee.
//
// Flagged text is held and never sent. If the local model is down, slow or answers badly, the screen fails CLOSED.
// Logs carry categories and counts, never text.

export const FORMAT_CATEGORIES = Object.freeze(['card_number', 'ssn', 'phone', 'email', 'street_address', 'api_key', 'bank_account', 'date_of_birth']);
export const JUDGMENT_CATEGORIES = Object.freeze(['customer_account', 'internal_financials', 'employee_hr', 'unreleased_plans', 'credentials_described', 'company_confidential']);
export const CATEGORIES = Object.freeze([...FORMAT_CATEGORIES, ...JUDGMENT_CATEGORIES]);
// These can never be waved through as "made up": a real card, SSN, key or bank number is too costly to get wrong.
export const NEVER_CONFIRMABLE = Object.freeze(['card_number', 'ssn', 'api_key', 'bank_account', 'credentials_described']);


// ---------- layer 1: deterministic detectors ----------
export function luhn(digits) {
  let sum = 0, double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = digits.charCodeAt(i) - 48;
    if (double) { n *= 2; if (n > 9) n -= 9; }
    sum += n; double = !double;
  }
  return digits.length > 0 && sum % 10 === 0;
}
export function abaChecksum(d) {
  if (!/^\d{9}$/.test(d)) return false;
  const n = [...d].map(Number);
  return (3 * (n[0] + n[3] + n[6]) + 7 * (n[1] + n[4] + n[7]) + (n[2] + n[5] + n[8])) % 10 === 0;
}
export function ibanValid(raw) {
  const iban = raw.replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) return false;
  const moved = iban.slice(4) + iban.slice(0, 4);
  let remainder = 0;
  for (const ch of moved) {
    const value = ch >= 'A' ? String(ch.charCodeAt(0) - 55) : ch;
    for (const digit of value) remainder = (remainder * 10 + Number(digit)) % 97;
  }
  return remainder === 1;
}
const entropy = value => {
  const counts = new Map(); for (const ch of value) counts.set(ch, (counts.get(ch) || 0) + 1);
  let h = 0; for (const n of counts.values()) { const p = n / value.length; h -= p * Math.log2(p); }
  return h;
};
// Reserved for fiction (RFC 2606 and the North American 555-01xx block): invented demo data passes on purpose.
const FICTIONAL_EMAIL_DOMAIN = /(^|\.)(example\.(com|org|net)|example|test|invalid|localhost)$/i;
const MONTH = '(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)';
const DATE = new RegExp(`\\b(?:\\d{4}-\\d{1,2}-\\d{1,2}|\\d{1,2}[/.]\\d{1,2}[/.](?:\\d{4}|\\d{2})|${MONTH}\\.? \\d{1,2},? \\d{4}|\\d{1,2} ${MONTH}\\.?,? \\d{4})\\b`, 'gi');
const BIRTH_WORD = /\b(?:dob|d\.o\.b\.?|date of birth|birth ?date|birthday|born(?: on)?|b\.)(?=[\s:.,)(-]|$)/i;
const STREET_SUFFIX = '(?:Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Drive|Dr|Lane|Ln|Court|Ct|Way|Place|Pl|Parkway|Pkwy|Highway|Hwy|Circle|Cir|Terrace|Ter|Trail|Trl)';

function* matches(text, regex) { regex.lastIndex = 0; let m; while ((m = regex.exec(text))) { yield m; if (m[0].length === 0) regex.lastIndex++; } }

export function detect(text) {
  const found = [];
  const add = (category, start, end) => found.push({ category, start, end, layer: 'format' });

  for (const m of matches(text, /(?<![\d-])\d(?:[ -]?\d){12,18}(?![\d-]?\d)/g)) {
    const digits = m[0].replace(/\D/g, '');
    if (digits.length >= 13 && digits.length <= 19 && luhn(digits)) add('card_number', m.index, m.index + m[0].length);
  }
  for (const m of matches(text, /(?<![\d-])(?!000|666|9\d\d)\d{3}-(?!00)\d{2}-(?!0000)\d{4}(?![\d-])/g)) add('ssn', m.index, m.index + m[0].length);
  for (const m of matches(text, /\b(?:ssn|social security(?: number| no\.?)?)\b[^\d\n]{0,15}(\d{3}[ -]?\d{2}[ -]?\d{4})(?!\d)/gi))
    add('ssn', m.index + m[0].length - m[1].length, m.index + m[0].length);
  for (const m of matches(text, /(?<![\w.])(?:[A-Za-z0-9_%+-]+(?:\.[A-Za-z0-9_%+-]+)*)@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})(?![\w-])/g))
    if (!FICTIONAL_EMAIL_DOMAIN.test(m[1])) add('email', m.index, m.index + m[0].length);
  for (const m of matches(text, /(?<![\d\w])(?:\+?1[ .-]?)?(?:\(\d{3}\)[ .-]?|\d{3}[ .-])\d{3}[ .-]\d{4}(?![\d\w])/g)) {
    const digits = m[0].replace(/\D/g, '').slice(-10);
    if (digits.slice(3, 6) !== '555' || digits.slice(6, 8) !== '01') add('phone', m.index, m.index + m[0].length);
  }
  for (const m of matches(text, /(?<![\d\w])\+(?!1[ .-]?\d{3}[ .-]\d{3}[ .-]\d{4})\d{1,3}[ .-]?\(?\d{1,4}\)?(?:[ .-]?\d{2,4}){2,4}(?![\d\w])/g)) {
    const digits = m[0].replace(/\D/g, '');
    if (digits.length >= 9 && digits.length <= 15) add('phone', m.index, m.index + m[0].length);
  }
  for (const m of matches(text, new RegExp(`\\b\\d{1,6}\\s+(?:[NSEW]\\.?\\s+)?(?:[A-Z][A-Za-z0-9.'-]*\\s+){0,3}${STREET_SUFFIX}\\b\\.?(?:,?\\s+(?:Apt|Suite|Ste|Unit|#)\\.?\\s*[\\w-]+)?`, 'g')))
    add('street_address', m.index, m.index + m[0].length);
  for (const m of matches(text, /\bP\.?\s?O\.?\s+Box\s+\d{1,7}\b/gi)) add('street_address', m.index, m.index + m[0].length);

  for (const m of matches(text, /\b(?:sk-[A-Za-z0-9_-]{20,}|sk_(?:live|test)_[A-Za-z0-9]{16,}|pk_live_[A-Za-z0-9]{16,}|AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{30,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})/g)) add('api_key', m.index, m.index + m[0].length);
  for (const m of matches(text, /-----BEGIN [A-Z ]*PRIVATE KEY-----/g)) add('api_key', m.index, m.index + m[0].length);
  for (const m of matches(text, /\bBearer\s+([A-Za-z0-9._~+/-]{20,}=*)/g)) add('api_key', m.index + m[0].length - m[1].length, m.index + m[0].length);
  for (const m of matches(text, /\b(?:api[_ -]?key|secret|token|passw(?:or)?d|pwd|passcode|pin)\b["']?\s*(?:is|=|:)\s*["']?([^\s"',;]{6,})/gi)) {
    if (/\d|[^A-Za-z]/.test(m[1])) add('api_key', m.index + m[0].length - m[1].length, m.index + m[0].length);
  }
  for (const m of matches(text, /(?<![\w-])[A-Za-z0-9_-]{32,}(?![\w-])/g)) {
    const word = m[0];
    if (/[a-z]/.test(word) && /[A-Z]/.test(word) && /\d/.test(word) && entropy(word) >= 4) add('api_key', m.index, m.index + word.length);
  }

  for (const m of matches(text, /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?\b/g)) if (ibanValid(m[0])) add('bank_account', m.index, m.index + m[0].length);
  for (const m of matches(text, /\b(?:routing|aba|transit)(?: number| no\.?| #)?\b[^\d\n]{0,20}(\d{9})(?!\d)/gi))
    if (abaChecksum(m[1])) add('bank_account', m.index + m[0].length - 9, m.index + m[0].length);
  for (const m of matches(text, /\b(?:account|acct)\.?(?: number| no\.?| #)?\b[^\d\n]{0,10}(\d{6,17})(?!\d)/gi)) add('bank_account', m.index + m[0].length - m[1].length, m.index + m[0].length);

  for (const m of matches(text, DATE)) {
    const before = text.slice(Math.max(0, m.index - 32), m.index), after = text.slice(m.index + m[0].length, m.index + m[0].length + 4);
    if (BIRTH_WORD.test(before.slice(-32)) || /^\W{0,2}(?:dob|b\.)/i.test(after)) add('date_of_birth', m.index, m.index + m[0].length);
  }
  // A span wholly inside a longer one adds nothing: keep the outermost, then sort.
  found.sort((a, b) => a.start - b.start || b.end - a.end);
  const kept = [];
  for (const span of found) if (!kept.some(k => k.start <= span.start && k.end >= span.end)) kept.push(span);
  return kept;
}

// Titles, browser history and other compact labels should not repeat a format match that the screen would hold.
// This deliberately covers only the deterministic categories. Judgment calls need the local model and must not run while rendering.
export function redactFormats(text) {
  if (typeof text !== 'string') return '';
  const spans = detect(text);
  let out = text;
  for (const span of [...spans].reverse()) out = `${out.slice(0, span.start)}[${span.category} redacted]${out.slice(span.end)}`;
  return out;
}
