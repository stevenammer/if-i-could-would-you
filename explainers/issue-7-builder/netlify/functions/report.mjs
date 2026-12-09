// Burst limit on the raw IP for this route (one of the five Netlify rate-limit rules, plan 6.10). Same handler as /api/*.
import { handle } from '../../lib/netlify-shared.mjs';
export const config = {
  path: ["/api/report/:shareId","/api/shares/:shareId/disable"],
  rateLimit: { windowLimit: 10, windowSize: 60, aggregateBy: ['ip', 'domain'] },
};
export default handle;
