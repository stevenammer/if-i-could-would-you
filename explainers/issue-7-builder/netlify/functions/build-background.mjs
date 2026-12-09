// The build worker (a Netlify background function: -background suffix and config.background). It accepts only a job id
// plus the server secret in x-worker-secret, ignores every other body field, and reads provider, model, spec, owner, max
// tokens and reserve from the job row. A repeat call after the provider request started makes no new provider call.
import { builderApp } from '../../lib/netlify-shared.mjs';
export const config = { background: true };
export default async (request) => {
  request.__wait = true; // a background function may run to completion (up to 15 minutes)
  const response = await builderApp()(request);
  return response || new Response(null, { status: 404 });
};
