// Best-effort owner email when a report is stored (plan: reports build spec, piece 4). The database row is the
// record; this is only a nudge. Off unless REPORT_NOTIFY_TO, REPORT_NOTIFY_FROM and AWS credentials are all set.
// The report's note is never put in the email (a note could hold something sensitive); the admin page shows it.
import { signV4 } from './vendor/sss-bedrock.js';

export async function notifyReport(ctx, { category, shareId, createdAt }) {
  try {
    const env = ctx.env || {};
    const to = env.REPORT_NOTIFY_TO, from = env.REPORT_NOTIFY_FROM;
    if (!to || !from || !env.AWS_ACCESS_KEY_ID || !env.AWS_SECRET_ACCESS_KEY) return false;
    const region = env.AWS_REGION || env.AWS_DEFAULT_REGION || 'us-east-1';
    const host = `email.${region}.amazonaws.com`;
    const text = [`Category: ${category}`, `Gift: ${ctx.giftOrigin}/g/${shareId}`, `Time: ${createdAt}`, '',
      `Review it here: ${ctx.builderOrigin}/admin-reports.html`].join('\n');
    const body = JSON.stringify({
      FromEmailAddress: from, Destination: { ToAddresses: [to] },
      Content: { Simple: { Subject: { Data: `New gift report: ${category}` }, Body: { Text: { Data: text } } } },
    });
    const headers = signV4({ method: 'POST', host, path: '/v2/email/outbound-emails', body, region, service: 'ses',
      accessKeyId: env.AWS_ACCESS_KEY_ID, secretAccessKey: env.AWS_SECRET_ACCESS_KEY, sessionToken: env.AWS_SESSION_TOKEN });
    const res = await (ctx.fetch || fetch)(`https://${host}/v2/email/outbound-emails`, {
      method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body, signal: AbortSignal.timeout(3000) });
    if (!res.ok) throw new Error(`ses ${res.status}`);
    return true;
  } catch (e) {
    try { ctx.log?.('report notify failed', String(e && e.message || e).slice(0, 120)); } catch {}
    return false;
  }
}
