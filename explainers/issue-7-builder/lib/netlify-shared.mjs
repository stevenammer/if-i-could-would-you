// One context per function instance: the Netlify DB pool (Interview Coach's db.js), the provider ladder from env, and
// an enqueue that hands a job id to the build-background function with the worker secret.
import { productionSql } from './db.mjs';
import { createContext } from './context.mjs';
import { createBuilderApp } from './app.mjs';
import { redactSecrets } from './privacy.mjs';
import { DENIED_PERMISSIONS_POLICY } from './headers.mjs';

let app;
let ctx;
export function builderContext() {
  if (ctx) return ctx;
  const origin = process.env.BUILDER_ORIGIN || process.env.DEPLOY_PRIME_URL || process.env.URL || '';
  ctx = createContext({
    env: { ...process.env, BUILDER_ORIGIN: process.env.BUILDER_ORIGIN || origin },
    sql: productionSql(),
    // Logs carry ids and error names, never content: redact as a backstop in case an error
    // message ever echoes reader text or a provider response.
    log: (...a) => console.error('[i7]', ...a.map((x) => redactSecrets(String(x)).slice(0, 200))),
    // Never throws: a refused or dropped enqueue is logged and reported as false, so callers
    // that await it still answer with the job id and the reader's retry re-enqueues the
    // still-queued job (refuseBusy) instead of the request dying after the job row exists.
    enqueue: async (jobId) => {
      try {
        const response = await fetch(`${origin}/.netlify/functions/build-background`, {
          method: 'POST', headers: { 'content-type': 'application/json', 'x-worker-secret': process.env.WORKER_SECRET || '' }, body: JSON.stringify({ jobId }),
        });
        if (response.status >= 300) { console.error('[i7] enqueue refused', response.status); return false; }
        return true;
      } catch (error) {
        console.error('[i7] enqueue failed', error?.name || 'Error');
        return false;
      }
    },
  });
  return ctx;
}
export function builderApp() { app ??= createBuilderApp(builderContext()); return app; }
export async function handle(request, context) {
  if (context?.ip) request.__ip = context.ip;
  const response = await builderApp()(request);
  return response || new Response('Not found', { status: 404, headers: { 'permissions-policy': DENIED_PERMISSIONS_POLICY,
    'content-security-policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff',
    'cross-origin-opener-policy': 'same-origin', 'cache-control': 'private, no-store', 'x-robots-tag': 'noindex' } });
}
