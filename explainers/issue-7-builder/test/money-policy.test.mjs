// Spending-policy decisions (Dec 11): rejected-before-generation attempts settle at 0,
// uncertain sent failures keep the full reserve, cached tokens price at the cached rate,
// orphaned started reservations settle at reserve after the grace, and the caps are
// unchanged and still hard under concurrency, retries and double-submit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { applyMigrations } from '../lib/migrate.mjs';
import { pgliteSql } from '../lib/db.mjs';
import { createLedger } from '../lib/ledger.mjs';
import { CAPS, STAGE_CAPS, STAGE_LIMITS, SEARCH_MICROS, AGENT, ORPHAN_GRACE_MS, usageMicros, stageCap, limitFor } from '../lib/caps.mjs';
import { classifyProviderError, rejectedBeforeGeneration } from '../lib/errors.mjs';

async function fresh(caps, start = '2026-12-11T15:00:00Z') {
  const pg = new PGlite();
  await applyMigrations(pg);
  const sql = pgliteSql(pg);
  const clock = { t: new Date(start) };
  return { sql, clock, ledger: createLedger(sql, { caps, now: () => clock.t }) };
}

test('cap values unchanged: $5 person-ever, stage caps, search, agent max', () => {
  assert.deepEqual(
    { total: CAPS.total, day: CAPS.day, network: CAPS.network, person: CAPS.person },
    { total: 100_000_000, day: 20_000_000, network: 10_000_000, person: 5_000_000 });
  assert.deepEqual({ ...STAGE_CAPS }, { see: 250_000, spec: 1_000_000 });
  assert.equal(SEARCH_MICROS, 2_000);
  assert.equal(AGENT.maxMicros, 1_000_000);
  assert.equal(STAGE_LIMITS.discussTurns, 20, 'discussion replies are capped per project');
  assert.equal(STAGE_LIMITS.sendTurns, 20);
  // Env stage-cap overrides: zero is a real cap, a negative or junk value falls back, never a negative budget.
  assert.equal(stageCap('see', { STAGE_CAP_SEE_MICROS: '0' }), 0);
  assert.equal(stageCap('see', { STAGE_CAP_SEE_MICROS: '-5' }), STAGE_CAPS.see);
  assert.equal(stageCap('spec', { STAGE_CAP_SPEC_MICROS: 'junk' }), STAGE_CAPS.spec);
  assert.throws(() => limitFor('build', 'bogus'), RangeError, 'an unknown tier never silently prices as fast');
  assert.throws(() => limitFor('bogus'), RangeError);
});

test('usageMicros prices cached prompt tokens at the cached rate, clamped to the prompt', () => {
  // 200 uncached x1.0 + 800 cached x0.25 + 100 out x6.0 = 1000 (was 1600 at full input price).
  assert.equal(usageMicros({ promptTokenCount: 1000, cachedContentTokenCount: 800, candidatesTokenCount: 100 }), 1000);
  assert.equal(usageMicros({ promptTokenCount: 100, cachedContentTokenCount: 9999 }), 25, 'cached cannot exceed prompt');
  assert.equal(usageMicros({ promptTokenCount: 1000, candidatesTokenCount: 100 }), 1600, 'no cached count, no change');
  assert.equal(usageMicros({ promptTokenCount: 1000, cachedContentTokenCount: 800 }, 'sonnet'), 3300,
    'a price row with no verified cached rate claims no discount');
  assert.equal(usageMicros({ promptTokenCount: -5, cachedContentTokenCount: -1, candidatesTokenCount: -2 }), 0);
  // Thought tokens are output and price as output: (100 + 50) x 6.0.
  assert.equal(usageMicros({ candidatesTokenCount: 100, thoughtsTokenCount: 50 }), 900);
});

test('rejected-before-generation set: busy/next_rung/rest/ops_access only', () => {
  const cls = (status, message = '', provider = '') => classifyProviderError({ status, message, provider });
  assert.equal(rejectedBeforeGeneration(cls(429, 'Resource exhausted')), true);
  assert.equal(rejectedBeforeGeneration(cls(403, 'PERMISSION_DENIED')), true);
  assert.equal(rejectedBeforeGeneration(cls(401)), true);
  assert.equal(rejectedBeforeGeneration(cls(404)), true);
  assert.equal(rejectedBeforeGeneration(cls(429, 'billing account quota exhausted')), true, 'rest');
  assert.equal(rejectedBeforeGeneration(cls(503, 'overloaded')), false, 'uncertain: may have generated');
  assert.equal(rejectedBeforeGeneration(cls(500)), false);
  assert.equal(rejectedBeforeGeneration(cls(0, 'timeout')), false);
  assert.equal(rejectedBeforeGeneration(cls(400, 'blocked SAFETY')), false, 'blocked may have generated');
});

test('orphan: started reservation settles at reserve after grace, caps held unchanged, sweep idempotent', async () => {
  const { ledger, clock } = await fresh({ total: 10_000, day: 10_000, network: 10_000, person: 10_000 });
  await ledger.reserve({ key: 'orphan', visitorId: 'v', netHash: 'n', micros: 1000 });
  await ledger.markStarted('orphan');
  await ledger.reserve({ key: 'young', visitorId: 'v', netHash: 'n', micros: 500 });
  await ledger.markStarted('young');
  assert.equal(await ledger.personRemaining('v'), 8500);

  clock.t = new Date(clock.t.getTime() + ORPHAN_GRACE_MS - 60_000);
  assert.equal(await ledger.settleOrphans(), 0, 'inside the grace nothing is swept');
  assert.equal((await ledger.reservation('orphan')).state, 'reserved');

  clock.t = new Date(clock.t.getTime() + 120_000); // both past grace now
  assert.equal(await ledger.settleOrphans(), 2);
  const row = await ledger.reservation('orphan');
  assert.equal(row.state, 'settled');
  assert.equal(Number(row.actual_micros), 1000, 'settles at the reserve, never released to zero');
  assert.equal(row.usage_source, 'error_reserve');
  assert.equal(await ledger.personRemaining('v'), 8500, 'reserved -> settled: cap held is identical');
  const totals = await ledger.totals();
  assert.equal(totals.totalReservedMicros, 0, 'nothing pending forever');
  assert.equal(totals.totalSettledMicros, 1500);

  assert.equal(await ledger.settleOrphans(), 0, 'second sweep is a no-op');
  assert.deepEqual(await ledger.settle('orphan', 10), { ok: false }, 'late settle cannot double-charge');
  assert.equal((await ledger.totals()).totalSettledMicros, 1500);
});

test('caps hard under concurrency: 20 parallel reserves against a 1000 person cap land exactly 10', async () => {
  const { ledger } = await fresh({ total: 1_000_000, day: 1_000_000, network: 1_000_000, person: 1000 });
  const results = await Promise.all(Array.from({ length: 20 }, (_, i) =>
    ledger.reserve({ key: `c${i}`, visitorId: 'v', netHash: 'n', micros: 100 })));
  assert.equal(results.filter((r) => r.ok).length, 10);
  assert.equal(await ledger.personRemaining('v'), 0);
  // Zero-settling the landed ones (rejected attempts) frees exactly their room, no more:
  // a retry storm can reuse freed room but can never hold more than the cap at once.
  for (let i = 0; i < 20; i++) await ledger.settle(`c${i}`, 0, { source: 'rejected_zero' });
  assert.equal(await ledger.personRemaining('v'), 1000);
  const again = await Promise.all(Array.from({ length: 20 }, (_, i) =>
    ledger.reserve({ key: `d${i}`, visitorId: 'v', netHash: 'n', micros: 100 })));
  assert.equal(again.filter((r) => r.ok).length, 10, 'retries after zero-settles still cannot pass the cap');
});

test('double-submit: same key reserves once; double-settle charges once', async () => {
  const { ledger } = await fresh({ total: 10_000, day: 10_000, network: 10_000, person: 10_000 });
  const [a, b] = await Promise.all([
    ledger.reserve({ key: 'same', visitorId: 'v', netHash: 'n', micros: 700 }),
    ledger.reserve({ key: 'same', visitorId: 'v', netHash: 'n', micros: 700 }),
  ]);
  assert.equal([a, b].filter((r) => r.ok).length, 1);
  assert.equal([a, b].filter((r) => !r.ok && r.reason === 'duplicate').length, 1);
  const settles = await Promise.all([ledger.settle('same', 700), ledger.settle('same', 700)]);
  assert.equal(settles.filter((r) => r.ok).length, 1);
  assert.equal((await ledger.totals()).totalSettledMicros, 700);
  assert.equal(await ledger.personRemaining('v'), 9300);
});
