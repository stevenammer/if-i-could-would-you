// The privacy screen: deterministic format detectors vendored from See it. Spec it. Send it. Runs on the server before any
// reader text reaches a model, and in the browser while the reader types. It needs no network and no model.
import { detect } from './vendor/sss-privacy-formats.js';

const KIND = { card_number: 'card', ssn: 'ssn', api_key: 'key', bank_account: 'bank', phone: 'phone', email: 'email', street_address: 'address', date_of_birth: 'dob' };

export function screenText(text) {
  if (typeof text !== 'string' || text === '') return { ok: true, findings: [] };
  const findings = detect(text).map(({ category, start, end }) => ({ kind: KIND[category] || category, start, end }));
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
