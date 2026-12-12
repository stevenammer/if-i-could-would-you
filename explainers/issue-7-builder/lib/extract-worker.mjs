// The worker side of lib/extract.mjs: one file in, one plain result out. Errors become plain answers, never
// stacks, and never a masked "can't read .<ext> files yet" for a failure that was ours: an unexpected error is
// code 'worker_error' with the honest retry sentence. The real error's name/code/message rides along as
// `detail` for the parent to log server-side; the parent strips it, so it never reaches a reader, and file
// content is never included.
import { parentPort, workerData } from 'node:worker_threads';
import { extractCore, ExtractError, errorDetail, WORKER_FAILURE } from './extract-core.mjs';

try {
  const result = await extractCore(workerData);
  parentPort.postMessage({ ok: true, ...result });
} catch (error) {
  if (error instanceof ExtractError) {
    parentPort.postMessage({ ok: false, code: error.code, message: error.message, ...(error.detail ? { detail: error.detail } : {}) });
  } else {
    parentPort.postMessage({ ok: false, code: 'worker_error', message: WORKER_FAILURE, detail: errorDetail(error) });
  }
}
