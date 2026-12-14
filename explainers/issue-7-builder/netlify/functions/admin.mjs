// Burst limit on the raw IP for the owner-token surface, so online token guessing is bounded at
// the platform edge as well as in-process. Same handler as /api/*.
import { handle } from '../../lib/netlify-shared.mjs';
export const config = {
  path: ["/api/admin/*"],
  rateLimit: { windowLimit: 30, windowSize: 60, aggregateBy: ['ip', 'domain'] },
};
export default handle;
