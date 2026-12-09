// Burst limit on the raw IP for this route (one of the five Netlify rate-limit rules, plan 6.10). Same handler as /api/*.
import { handle } from '../../lib/netlify-shared.mjs';
export const config = {
  path: ["/api/projects/:id/spec-turn"],
  rateLimit: { windowLimit: 12, windowSize: 60, aggregateBy: ['ip', 'domain'] },
};
export default handle;
