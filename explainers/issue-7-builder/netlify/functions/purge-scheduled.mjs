// The nightly purge: projects and shared versions are kept indefinitely (best effort, guaranteed
// at least 30 days) and are never auto-deleted here; only expired share links and day-old
// unpicked chat-export conversations are removed, plus stale ledger settling.
import { builderContext } from '../../lib/netlify-shared.mjs';
import { runPurge } from '../../lib/purge.mjs';
export const config = { schedule: '17 8 * * *' }; // 3:17 AM Eastern (UTC-5)
export default async () => {
  const result = await runPurge(builderContext());
  console.log('[i7] purge', JSON.stringify(result));
};
