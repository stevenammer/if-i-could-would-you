// Cloudflare Turnstile server-side check. Cloudflare's published test secrets behave as documented
// (1x...AA always passes, 2x...AA always fails, 3x...AA "token already spent") and are answered here without a network
// call, so tests and local dev never leave the machine. A missing token always fails. An unset secret fails closed.
export const TEST_SECRETS = Object.freeze({
  pass: '1x0000000000000000000000000000000AA',
  fail: '2x0000000000000000000000000000000AA',
  spent: '3x0000000000000000000000000000000AA',
});
export const TEST_SITE_KEY = '1x00000000000000000000AA';
export const DUMMY_TOKEN = 'XXXX.DUMMY.TOKEN.XXXX';

export async function verifyTurnstile({ secret, token, ip, action, hostname, fetchImpl = fetch } = {}) {
  if (typeof token !== 'string' || token.length === 0 || token.length > 2048) return { ok: false, reason: 'missing-input-response' };
  if (!secret) return { ok: false, reason: 'not-configured' };
  if (secret === TEST_SECRETS.pass) return { ok: true, test: true };
  if (secret === TEST_SECRETS.fail) return { ok: false, reason: 'invalid-input-response', test: true };
  if (secret === TEST_SECRETS.spent) return { ok: false, reason: 'timeout-or-duplicate', test: true };
  try {
    const body = new URLSearchParams({ secret, response: token, ...(ip ? { remoteip: ip } : {}) });
    const response = await fetchImpl('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body, signal: AbortSignal.timeout(8000) });
    const data = await response.json();
    if (!data.success) return { ok: false, reason: (data['error-codes'] || ['failed']).join(',') };
    if (hostname && data.hostname && data.hostname !== hostname) return { ok: false, reason: 'hostname' };
    if (action && data.action && data.action !== action) return { ok: false, reason: 'action' };
    return { ok: true };
  } catch {
    return { ok: false, reason: 'unreachable' };
  }
}
