// GET /g/<shareId>: the fixed wrapper with Steven's click-through; the gift loads only after "Open gift".
// GET /play/<slug> (CONTRACT L1 section 2): a featured gift from the server-side allowlist, no session needed.
import { giftHandle } from '../../../issue-7-builder/lib/netlify-gift-shared.mjs';
export const config = { path: ['/g/*', '/play/*'] };
export default giftHandle;
