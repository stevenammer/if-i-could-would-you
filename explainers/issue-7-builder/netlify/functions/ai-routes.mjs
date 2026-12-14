// Burst limit on the raw IP for the AI-spending and row-creating routes that previously had no
// platform rule (red team B3): discuss, coach, imports/assess, debrief, project creation, approve,
// plus the other session-only AI helpers. One shared per-IP bucket: a person clicking through the
// workshop stays far under it; a scripted session hits it in a minute. Same handler as /api/*.
import { handle } from '../../lib/netlify-shared.mjs';
export const config = {
  path: [
    "/api/projects",
    "/api/projects/:id/approve",
    "/api/projects/:id/debrief",
    "/api/projects/:id/thread/comment",
    "/api/projects/:id/thread/advance",
    "/api/projects/:id/quest-coach",
    "/api/projects/:id/quest-coach/finish",
    "/api/projects/:id/quest-coach/correct",
    "/api/projects/:id/quest/assist",
    "/api/projects/:id/search",
    "/api/projects/:id/spec/revise",
    "/api/projects/:id/spec/feedback",
    "/api/projects/:id/imports",
    "/api/projects/:id/imports/file",
    "/api/projects/:id/imports/pick",
    "/api/projects/:id/imports/assess",
    "/api/projects/:id/imports/:importId/confirm",
    "/api/projects/:id/recheck",
    "/api/projects/:id/keep",
  ],
  rateLimit: { windowLimit: 30, windowSize: 60, aggregateBy: ['ip', 'domain'] },
};
export default handle;
