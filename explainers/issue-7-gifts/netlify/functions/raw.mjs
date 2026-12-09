// GET /raw/<versionId>[?cap=...]: one stored gift, its state checked on every request (410 otherwise).
import { giftHandle } from '../../../issue-7-builder/lib/netlify-gift-shared.mjs';
export const config = { path: ['/raw/*'] };
export default giftHandle;
