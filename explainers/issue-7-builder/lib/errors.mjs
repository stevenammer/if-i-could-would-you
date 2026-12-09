// Maps one provider error to what the build job does next (plan 6.6, 6.21, round 10).
//   busy       429 burst: tell the reader "busy", retry with backoff, never rest. A 429 is busy by default, even when
//              it mentions quota (Vertex's ordinary rate limit says "Resource has been exhausted (e.g. check quota)").
//   retry      overload or transient (503, 500, 502, 504, timeouts): retry with backoff
//   next_rung  this rung can't serve us (403 permission/billing, 401, 404): fall to the next rung
//   rest       quota, credit or spend-cap exhaustion: the builder rests
//   ops_access Bedrock model access not granted: an ops fix for Steven, not rest
//   blocked    the provider's safety system refused the prompt or output
const QUOTA = /(billing|credit|spend(ing)?[ -]?cap|spend limit|budget|quota[ _-]?exhausted|exhausted.*quota|exceeded your current quota|insufficient[_ ]?quota|free trial|trial (has )?ended|payment)/i;
// A 429 rests only when it clearly names money: billing, credit, a spend cap or limit, a budget, payment, or a free
// trial. "Quota exhausted for billing account" rests through "billing"; plain "quota" talk stays busy.
const QUOTA_429 = /(billing|\bcredits?\b|spend(ing)?[ -]?(cap|limit)|budget|free[ -]trial|trial (has )?ended|payment)/i;
const BLOCK = /(blocked|blockReason|\bSAFETY\b|content (was )?filtered|prohibited content|ValidationException.*content)/i;
const ACCESS = /(AccessDeniedException|don't have access to the model|not authorized to (perform|invoke)|model access|You don't have access)/i;

export function classifyProviderError({ status, message = '', provider = '' } = {}) {
  const text = String(message || '');
  const code = Number(status) || 0;
  if (BLOCK.test(text) && code !== 429 && code !== 503) return 'blocked';
  if (code === 429 || /RESOURCE_EXHAUSTED|ThrottlingException|Too Many Requests/i.test(text)) {
    return QUOTA_429.test(text) ? 'rest' : 'busy';
  }
  if (/bedrock/i.test(provider) && ACCESS.test(text)) return 'ops_access';
  if (code === 403 || code === 401 || code === 404 || /PERMISSION_DENIED|BILLING_DISABLED|billing.*disabled/i.test(text)) {
    return 'next_rung';
  }
  if (QUOTA.test(text) && code >= 400 && code < 500) return 'rest';
  if (code >= 500 || code === 0 || code === 408 || /timeout|timed out|ECONNRESET|ETIMEDOUT|UNAVAILABLE|overloaded|ServiceUnavailable/i.test(text)) return 'retry';
  return 'retry';
}
