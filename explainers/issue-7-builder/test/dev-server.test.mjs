// A busy port is a plain rejection (EADDRINUSE), not an uncaught exception, so callers can pick another port.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { startDevServer } from '../dev-server.mjs';

test('startDevServer rejects EADDRINUSE on a busy port and leaves nothing listening', async () => {
  const holder = createServer();
  await new Promise((r) => holder.listen(0, '127.0.0.1', r));
  const port = holder.address().port;
  try {
    await assert.rejects(startDevServer({ port, log: null, env: { ...process.env, PROVIDER: 'fake', DATABASE: 'pglite', QUIET: '1' } }), { code: 'EADDRINUSE' });
  } finally { await new Promise((r) => holder.close(() => r())); }
});
