// Every /api route not claimed by a rate-limited function below.
import { handle } from '../../lib/netlify-shared.mjs';
export const config = { path: ['/api/*'] };
export default handle;
