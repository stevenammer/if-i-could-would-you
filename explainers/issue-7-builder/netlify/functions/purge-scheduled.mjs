// The nightly purge (plan 6.7): 7 days online, opt-in projects wait for the laptop's ack, 14-day hard purge, shared
// versions stay until their link expires.
import { builderContext } from '../../lib/netlify-shared.mjs';
import { runPurge } from '../../lib/purge.mjs';
export const config = { schedule: '17 8 * * *' }; // 3:17 AM Eastern (UTC-5)
export default async () => {
  const result = await runPurge(builderContext());
  console.log('[i7] purge', JSON.stringify(result));
};
