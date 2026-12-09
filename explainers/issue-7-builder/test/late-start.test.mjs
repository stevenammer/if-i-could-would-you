// A job whose reservation expired before it could start (the bug the Lean proof found, fixed Dec 8): the ledger
// refuses the start, nothing is sent or charged for that attempt, and the job reserves again under the caps once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, newProject, approveAndBuild, waitStatus } from './helpers.mjs';

// Every matching reserve is followed by the clock jumping 4 minutes, as if the worker paused right after reserving.
function lateAfterReserve(s, { times }) {
  const ledger = s.ctx.ledger;
  const original = ledger.reserve.bind(ledger);
  let left = times;
  ledger.reserve = async (args) => {
    const out = await original(args);
    if (out.ok && left > 0) { left -= 1; s.ctx.clock.set(new Date(s.ctx.clock.now().getTime() + 4 * 60_000).toISOString()); }
    return out;
  };
}

test('a build whose first reservation expires before it starts re-reserves once and finishes; the late one costs nothing', async () => {
  const s = await startServer();
  try {
    const { client, id } = await newProject(s);
    s.setScript([]);
    lateAfterReserve(s, { times: 1 });
    await approveAndBuild(client, id);
    const st = await waitStatus(client, id);
    assert.equal(st.data.status, 'done');
    assert.deepEqual(s.calls().map((c) => c.call), ['build', 'moderation']);
    const rows = await s.ctx.sql("SELECT state, actual_micros, provider_request_started_at FROM reservations ORDER BY created_at");
    const late = rows[0];
    assert.notEqual(late.state, 'settled');
    assert.equal(late.provider_request_started_at, null);
    const totals = await s.ctx.ledger.totals();
    assert.equal(totals.totalReservedMicros, 0);
    const settled = rows.filter((r) => r.state === 'settled').reduce((a, r) => a + Number(r.actual_micros), 0);
    assert.equal(totals.totalSettledMicros, settled);
  } finally { await s.close(); }
});

test('a build that starts late twice fails plainly, sends nothing and charges nothing', async () => {
  const s = await startServer();
  try {
    const { client, id } = await newProject(s);
    s.setScript([]);
    lateAfterReserve(s, { times: 99 });
    await approveAndBuild(client, id);
    const st = await waitStatus(client, id);
    assert.equal(st.data.status, 'failed');
    assert.equal(st.data.errorCode, 'late_start');
    assert.match(st.data.message, /before it cost anything/);
    assert.equal(s.calls().length, 0);
    const totals = await s.ctx.ledger.totals();
    assert.equal(totals.totalSettledMicros, 0);
    assert.equal(totals.totalReservedMicros, 0);
  } finally { await s.close(); }
});
