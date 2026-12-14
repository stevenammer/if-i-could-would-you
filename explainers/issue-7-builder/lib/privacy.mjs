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

// ------------------------------------------------------------------ redaction before any provider
// Confirming a flagged import lets the rest of it be read. It never lets the private-looking part
// itself reach a model: every provider-bound string passes through here first, confirmed or not.
// The replacement carries no prefix of the value. A genuine inline raster image is a protected
// span: it is not a secret, and shredding it would corrupt the page a fix call is trying to repair.
// Other data URIs are scanned (see dataUriVerdict below).
const HIDDEN = '[private detail hidden]';
const EXTRA_SECRET_PATTERNS = [
  // [pattern, kind] pairs; kind names the flag the reader sees.
  // A whole private key block, not just its header line.
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, 'key'],
  // Credentials inside a URL or connection string: scheme://user:password@host
  [/\b[a-z][a-z0-9+.-]*:\/\/[^\s/@:]+:([^\s/@]+)@/gi, 'key'],
  // Authorization headers, basic included (bearer is already in the vendored pass).
  [/\bAuthorization\s*:\s*(?:Basic|Bearer|Token)\s+([A-Za-z0-9._~+/=-]{8,})/gi, 'key'],
  // Labeled assignments the vendored pass misses because the value is all letters, quoted, or
  // JSON-shaped: "api_key": "hunterhunter", secret = '...', token: ...
  [/["']?\b(?:api[_-]?key|apikey|secret(?:[_-]?key)?|access[_-]?token|auth[_-]?token|refresh[_-]?token|token|client[_-]?secret|password|passwd|passcode|credential|private[_-]?key)\b["']?\s*[:=]\s*["']?([^\s"',;}\]]{4,})/gi, 'key'],
  // A password stated in words, with a colon or equals sign, or quoted as a whole phrase.
  // This is the same shape the import confirm gate flags (lib/imports.mjs PASSWORD), so a
  // flagged PIN/password is always hidden here too, never only flagged.
  [/\b(?:password|passwd|passcode|pwd|pin)\b\s*(?:is|[:=])\s*(["'])(.+?)\1/gi, 'password'],
  [/\b(?:password|passwd|passcode|pwd|pin)\b\s*(?:is|[:=])\s*["']?([^\s"']{4,})/gi, 'password'],
  // "secret is ..." stated in words (the labeled-assignment pattern above covers secret = / secret:).
  [/\bsecret\b\s+is\s*(["'])(.+?)\1/gi, 'key'],
  [/\bsecret\b\s+is\s+["']?([^\s"']{6,})/gi, 'key'],
  // A labeled account/member/routing number, spaced or dashed digits included. Same shape the
  // import confirm gate flags (lib/imports.mjs ACCOUNT), with at least six digits required.
  [/\b(?:account|acct|routing|member)\s*(?:number|no\.?|#)?\s*[:#]?\s*(\d(?:[ -]?\d){5,22})\b/gi, 'account'],
  // An unlabeled AWS secret access key: exactly 40 base64 characters with a slash or plus,
  // mixed case and a digit. A 40-hex git SHA has no slash/plus and stays clean.
  [/(?<![A-Za-z0-9/+=])(?=[A-Za-z0-9/+=]{40}(?![A-Za-z0-9/+=]))(?=[A-Za-z0-9+/=]*[a-z])(?=[A-Za-z0-9+/=]*[A-Z])(?=[A-Za-z0-9+/=]*\d)(?=[A-Za-z0-9+/=]*[/+])[A-Za-z0-9/+=]{40}/g, 'key'],
  // An email spelled out with spaces around the dots and/or the at sign. At least one
  // spaced separator is required, so ordinary "room @ 3.30" wording stays clean.
  [/\b[A-Za-z0-9_%+-]+(?:\s*\.\s*[A-Za-z0-9_%+-]+)*(?:\s+@\s*|\s*@\s+)[A-Za-z0-9-]+(?:\s*\.\s*[A-Za-z0-9-]+)*\s*\.\s*[A-Za-z]{2,}\b/g, 'email'],
  [/\b[A-Za-z0-9_%+-]+(?:\s+\.\s+[A-Za-z0-9_%+-]+)+\s*@\s*[A-Za-z0-9-]+(?:\s*\.\s*[A-Za-z0-9-]+)*\s*\.\s*[A-Za-z]{2,}\b/g, 'email'],
  [/\b[A-Za-z0-9_%+-]+(?:\s*\.\s*[A-Za-z0-9_%+-]+)*@[A-Za-z0-9-]+(?:\s+\.\s+[A-Za-z0-9-]+)+\b/g, 'email'],
  // Any email or phone shape, fictional domains and 555 numbers included: an import flags those,
  // so confirming one must not send them either.
  [/[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63})+/g, 'email'],
  [/(?<![\d-])(?:\+?1[ .-]?)?\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}(?![\d-])/g, 'phone'],
  // Known key shapes split by single spaces, dashes or line breaks, as a wrapped paste produces:
  // sk- abcd efgh..., ghp_ abcd..., AKIA ... . The total must still look like a key.
  [/\b(?:sk|ghp|gho|ghu|ghs|ghr|github_pat|xox[baprs]|AKIA|AIza|sk_live|sk_test|pk_live)[\s_-]+[A-Za-z0-9][A-Za-z0-9_-]{7,}(?:[\s-][A-Za-z0-9_-]{4,}){0,6}\b/g, 'key'],
];
export function secretSpans(text) {
  const s = String(text ?? '');
  const spans = screenText(s).findings.map((f) => ({ start: f.start, end: f.end, kind: f.kind }));
  for (const [pattern, kind] of EXTRA_SECRET_PATTERNS) {
    pattern.lastIndex = 0;
    let m;
    while ((m = pattern.exec(s))) {
      // The last capture group, when present, is the value; the label itself may stay.
      // (Quoted-value patterns capture the quote first and the value second.)
      const value = m[2] !== undefined ? m[2] : m[1];
      if (value) {
        const at = m[0].lastIndexOf(value);
        spans.push({ start: m.index + at, end: m.index + at + value.length, kind });
      } else spans.push({ start: m.index, end: m.index + m[0].length, kind });
      if (m[0].length === 0) pattern.lastIndex++;
    }
  }
  spans.sort((a, b) => a.start - b.start || b.end - a.end);
  const kept = [];
  for (const span of spans) if (!kept.some((k) => k.start <= span.start && k.end >= span.end)) kept.push(span);
  return kept;
}

// Only a raster-image data URI whose payload really starts with that image's magic bytes is
// shielded from redaction (a gift's inline picture). Any other data URI is scanned like text,
// and a text-like payload that decodes to something private-looking is hidden whole, so
// base64 or percent-encoding is not a way around the screen.
const IMAGE_MAGIC = {
  'image/png': [0x89, 0x50, 0x4e, 0x47], 'image/jpeg': [0xff, 0xd8, 0xff],
  'image/gif': [0x47, 0x49, 0x46, 0x38], 'image/webp': [0x52, 0x49, 0x46, 0x46],
};
function dataUriVerdict(uri) {
  const m = /^data:([a-z0-9.+-]+\/[a-z0-9.+-]+)?((?:;[a-z0-9.+-]+(?:=[^;,]*)?)*),([\s\S]*)$/i.exec(uri);
  if (!m) return 'scan';
  const type = (m[1] || 'text/plain').toLowerCase();
  const payload = m[3];
  const base64 = /;base64(?:;|$)/i.test(`${m[2]};`);
  if (IMAGE_MAGIC[type] && base64 && /^[A-Za-z0-9+/]+={0,2}$/.test(payload)) {
    try {
      const head = Buffer.from(payload.slice(0, 24), 'base64');
      const webpOk = type !== 'image/webp' || head.subarray(8, 12).toString('latin1') === 'WEBP';
      if (webpOk && IMAGE_MAGIC[type].every((b, i) => head[i] === b)) return 'shield';
    } catch { /* fall through to the decoded-text screen below */ }
  }
  if (/^(?:font|audio|video)\//.test(type)) return 'shield';
  // Text-like payloads: decode (bounded) and screen what a reader of the export would see.
  if (payload.length > 256 * 1024) return 'scan';
  let decoded = null;
  try { decoded = base64 ? Buffer.from(payload, 'base64').toString('utf8') : decodeURIComponent(payload); } catch { decoded = null; }
  if (decoded && secretSpans(decoded).length) return 'hide';
  return 'scan';
}

export function redactSecrets(text) {
  if (typeof text !== 'string' || text === '') return text;
  // Zero-width and bidi marks inside a key are how a split secret hides from format checks.
  const cleaned = text.replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, '');
  // Protect genuine inline images, hide encoded private text, redact the rest.
  const protectedParts = [];
  const shielded = cleaned.replace(/data:[a-z0-9.+-]+\/[a-z0-9.+-]+(?:;[a-z0-9.+-]+(?:=[^;,]*)?)*,[^\s"'<>]+/gi, (m) => {
    const verdict = dataUriVerdict(m);
    if (verdict === 'hide') return HIDDEN;
    if (verdict !== 'shield') return m;
    protectedParts.push(m);
    return `\u0000${protectedParts.length - 1}\u0000`;
  });
  const spans = secretSpans(shielded);
  let out = shielded;
  for (const span of [...spans].sort((a, b) => b.start - a.start)) {
    out = out.slice(0, span.start) + HIDDEN + out.slice(span.end);
  }
  return out.replace(/\u0000(\d+)\u0000/g, (_, i) => protectedParts[Number(i)] ?? '');
}

// Every string in a JSON-ish value, keys included. Numbers, booleans and null pass through.
export function redactSecretsDeep(value) {
  if (typeof value === 'string') return redactSecrets(value);
  if (Array.isArray(value)) return value.map(redactSecretsDeep);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [redactSecrets(k), redactSecretsDeep(v)]));
  }
  return value;
}
