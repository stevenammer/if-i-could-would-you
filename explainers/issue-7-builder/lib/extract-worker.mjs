// The worker side of lib/extract.mjs: one file in, one plain result out. Errors become plain answers, never stacks.
import { parentPort, workerData } from 'node:worker_threads';
import { extractCore, ExtractError, extOf, unsupported } from './extract-core.mjs';

try {
  const result = await extractCore(workerData);
  parentPort.postMessage({ ok: true, ...result });
} catch (error) {
  if (error instanceof ExtractError) parentPort.postMessage({ ok: false, code: error.code, message: error.message });
  else parentPort.postMessage({ ok: false, code: 'parse', message: unsupported(extOf(workerData?.name)) });
}
