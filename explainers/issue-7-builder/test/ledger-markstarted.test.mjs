import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { applyMigrations } from '../lib/migrate.mjs';
import { pgliteSql } from '../lib/db.mjs';
import { createLedger } from '../lib/ledger.mjs';

// Companion test for the PROPOSED ledger-markstarted.patch. Status: UNVERIFIED, not run here,
// because Steven's repo (lib/ledger.mjs, PGlite, migrations) is not on this machine. Run it in
// the repo next to the job 3 tests, whose imports and helpers it copies.
//
// What it separates that the job 3 suite does not: the existing test "a second markStarted
// keeps the first start time and the first request id" calls markStarted the second time with
// NO id, so both readings of the update agree and it passes either way. This test passes a
// DIFFERENT non-null id on the second call. If the suspicion in the job 3 analysis is right
// (timestamp first-wins via COALESCE(provider_request_started_at, $2), id last-non-null-wins
// via COALESCE($3, provider_request_id)), the stored row pairs the first start time with the
// second id and this test FAILS against the current code. After the proposed patch (id made
// first-wins), it passes. If it passes against the current code unpatched, the suspicion is
// wrong and the patch should be dropped.
const BIG = { total: 1_000_000, day: 1_000_000, network: 1_000_000, person: 1_000_000 };

async function fresh(caps, start = '2026-12-08T15:00:00Z') {
  const pg = new PGlite();
  await applyMigrations(pg);
  const sql = pgliteSql(pg);
  const clock = { t: new Date(start) };
  const ledger = createLedger(sql, { caps, now: () => clock.t });
  return { sql, ledger, clock };
}

test('markStarted pairing: a second call with a different id keeps the first id with the first start time', async () => {
  const { ledger, clock, sql } = await fresh(BIG);
  const t0 = clock.t.getTime();
  await ledger.reserve({ key: 'a', visitorId: 'v1', netHash: 'n1', micros: 100 });
  assert.equal(await ledger.markStarted('a', 'req-first'), true);
  clock.t = new Date(t0 + 60_000);
  assert.equal(await ledger.markStarted('a', 'req-second'), true);
  const res = await ledger.reservation('a');
  assert.equal(new Date(res.provider_request_started_at).getTime(), t0);
  const rows = await sql('SELECT provider_request_id FROM reservations WHERE idempotency_key = $1', ['a']);
  assert.equal(rows[0].provider_request_id, 'req-first');
});
