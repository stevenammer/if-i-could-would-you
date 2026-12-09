// One context per function instance: the Netlify DB pool (Interview Coach's db.js), the provider ladder from env, and
// an enqueue that hands a job id to the build-background function with the worker secret.
import { productionSql } from './db.mjs';
import { createContext } from './context.mjs';
import { createBuilderApp } from './app.mjs';

let app;
let ctx;
export function builderContext() {
  if (ctx) return ctx;
  const origin = process.env.BUILDER_ORIGIN || process.env.DEPLOY_PRIME_URL || process.env.URL || '';
  ctx = createContext({
    env: { ...process.env, BUILDER_ORIGIN: process.env.BUILDER_ORIGIN || origin },
    sql: productionSql(),
    log: (...a) => console.error('[i7]', ...a.map((x) => String(x).slice(0, 200))),
    enqueue: async (jobId) => {
      const response = await fetch(`${origin}/.netlify/functions/build-background`, {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-worker-secret': process.env.WORKER_SECRET || '' }, body: JSON.stringify({ jobId }),
      });
      if (response.status >= 300) console.error('[i7] enqueue refused', response.status);
    },
  });
  return ctx;
}
export function builderApp() { app ??= createBuilderApp(builderContext()); return app; }
export async function handle(request, context) {
  if (context?.ip) request.__ip = context.ip;
  const response = await builderApp()(request);
  return response || new Response('Not found', { status: 404 });
}
