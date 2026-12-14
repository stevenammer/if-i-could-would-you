import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { applyMigrations } from '../lib/migrate.mjs';
import { pgliteSql } from '../lib/db.mjs';
import { createLedger } from '../lib/ledger.mjs';

async function fresh(caps, start = '2026-12-08T15:00:00Z') {
  const pg = new PGlite();
  await applyMigrations(pg);
  const sql = pgliteSql(pg);
  const clock = { t: new Date(start) };
  const ledger = createLedger(sql, { caps, now: () => clock.t });
  return { sql, ledger, clock };
}

test('each cap refuses at its exact boundary, in the fixed order', async () => {
  const { ledger } = await fresh({ total: 1000, day: 800, network: 600, person: 400 });
  assert.equal((await ledger.reserve({ key: 'a', visitorId: 'v1', netHash: 'n1', micros: 400 })).ok, true);
  assert.deepEqual(await ledger.reserve({ key: 'b', visitorId: 'v1', netHash: 'n1', micros: 1 }), { ok: false, reason: 'person' });
  assert.equal((await ledger.reserve({ key: 'c', visitorId: 'v2', netHash: 'n1', micros: 200 })).ok, true);
  assert.deepEqual(await ledger.reserve({ key: 'd', visitorId: 'v3', netHash: 'n1', micros: 1 }), { ok: false, reason: 'network' });
  assert.equal((await ledger.reserve({ key: 'e', visitorId: 'v4', netHash: 'n2', micros: 200 })).ok, true);
  assert.deepEqual(await ledger.reserve({ key: 'f', visitorId: 'v5', netHash: 'n3', micros: 1 }), { ok: false, reason: 'day' });
  assert.deepEqual(await ledger.reserve({ key: 'a', visitorId: 'v9', netHash: 'n9', micros: 1 }), { ok: false, reason: 'duplicate' });
});

test('total cap refuses before day', async () => {
  const { ledger, clock } = await fresh({ total: 500, day: 400, network: 1000, person: 1000 });
  assert.equal((await ledger.reserve({ key: 'a', visitorId: 'v1', netHash: 'n1', micros: 400 })).ok, true);
  await ledger.settle('a', 400);
  clock.t = new Date('2026-12-09T15:00:00Z');
  assert.equal((await ledger.reserve({ key: 'b', visitorId: 'v2', netHash: 'n2', micros: 100 })).ok, true);
  assert.deepEqual(await ledger.reserve({ key: 'c', visitorId: 'v3', netHash: 'n3', micros: 1 }), { ok: false, reason: 'total' });
});

test('site payer counts against total, day and network, never person', async () => {
  const { ledger } = await fresh({ total: 1000, day: 1000, network: 500, person: 10 });
  assert.equal((await ledger.reserve({ key: 's', payer: 'site', visitorId: 'v1', netHash: 'n1', micros: 500 })).ok, true,
    'site reserve far past the person cap still lands');
  assert.deepEqual(await ledger.reserve({ key: 'r', visitorId: 'v1', netHash: 'n1', micros: 10 }),
    { ok: false, reason: 'network' }, 'the network cap is full of site spend');
  assert.equal((await ledger.reserve({ key: 'r2', visitorId: 'v1', netHash: 'n2', micros: 10 })).ok, true,
    'person cap untouched by the site reserve');
});

test('settle once at actual usage on the reservation\'s own Eastern day', async () => {
  const { ledger, clock } = await fresh({ total: 10_000, day: 10_000, network: 10_000, person: 10_000 }, '2026-12-08T04:30:00Z');
  await ledger.reserve({ key: 'a', visitorId: 'v', netHash: 'n', micros: 1000 });
  clock.t = new Date('2026-12-08T05:30:00Z'); // a new Eastern day
  assert.deepEqual(await ledger.settle('a', 300), { ok: true, micros: 300 });
  assert.deepEqual(await ledger.settle('a', 300), { ok: false });
  const totals = await ledger.totals();
  assert.deepEqual(totals.days, [{ day: '2026-12-07', reservedMicros: 0, settledMicros: 300 }]);
  assert.equal(totals.totalSettledMicros, 300);
});

test('release gives back an unstarted reserve; a started one settles at the reserve', async () => {
  const { ledger } = await fresh({ total: 10_000, day: 10_000, network: 10_000, person: 10_000 });
  await ledger.reserve({ key: 'a', visitorId: 'v', netHash: 'n', micros: 1000 });
  assert.equal((await ledger.release('a')).released, true);
  await ledger.reserve({ key: 'b', visitorId: 'v', netHash: 'n', micros: 1000 });
  await ledger.markStarted('b');
  const r = await ledger.release('b');
  assert.equal(r.settled, true); assert.equal(r.micros, 1000);
  assert.equal((await ledger.totals()).totalSettledMicros, 1000);
});

test('a 4-minute-old pending reservation with no started marker expires; a started one never does', async () => {
  const { ledger, clock } = await fresh({ total: 1000, day: 1000, network: 1000, person: 1000 });
  await ledger.reserve({ key: 'old', visitorId: 'v', netHash: 'n', micros: 600 });
  await ledger.reserve({ key: 'live', visitorId: 'v2', netHash: 'n2', micros: 400 });
  await ledger.markStarted('live');
  assert.equal((await ledger.reserve({ key: 'x', visitorId: 'v3', netHash: 'n3', micros: 1 })).ok, false);
  clock.t = new Date(clock.t.getTime() + 4 * 60_000);
  assert.equal((await ledger.reserve({ key: 'y', visitorId: 'v3', netHash: 'n3', micros: 600 })).ok, true);
  assert.equal((await ledger.reservation('old')).state, 'expired');
  assert.equal((await ledger.reservation('live')).state, 'reserved');
  // A late settle of an expired one is refused and charges nothing: its room already went to 'y' (fixed Dec 8).
  assert.equal((await ledger.settle('old', 50)).ok, false);
  assert.equal((await ledger.markStarted('old')), false);
  assert.equal((await ledger.totals()).totalSettledMicros, 0);
});

test('ten simultaneous reserves at a cap boundary: exactly the ones that fit succeed', async () => {
  const { ledger } = await fresh({ total: 1500, day: 1500, network: 1500, person: 1500 });
  const results = await Promise.all(Array.from({ length: 10 }, (_, i) => ledger.reserve({ key: `k${i}`, visitorId: `v${i}`, netHash: `n${i}`, micros: 500 })));
  assert.equal(results.filter((r) => r.ok).length, 3);
  assert.equal((await ledger.totals()).totalReservedMicros, 1500);
});

test('expireStale: only an unstarted reservation older than 3 minutes expires; a started one settles at the reserve', async () => {
  const { ledger, clock } = await fresh({ total: 10_000, day: 10_000, network: 10_000, person: 10_000 });
  await ledger.reserve({ key: 'idle', visitorId: 'v', netHash: 'n', micros: 700 });
  await ledger.reserve({ key: 'sent', visitorId: 'v', netHash: 'n', micros: 900 });
  await ledger.markStarted('sent');
  clock.t = new Date(clock.t.getTime() + 2 * 60_000);
  assert.equal(await ledger.expireStale(), 0);
  clock.t = new Date(clock.t.getTime() + 61_000);
  assert.equal(await ledger.expireStale(), 1);
  assert.equal((await ledger.reservation('idle')).state, 'expired');
  assert.equal((await ledger.reservation('sent')).state, 'reserved');
  clock.t = new Date(clock.t.getTime() + 3600_000);
  assert.equal(await ledger.expireStale(), 0, 'expire never touches a started reservation');
  assert.equal((await ledger.reservation('sent')).state, 'reserved');
  const r = await ledger.release('sent');
  assert.equal(r.micros, 900);
  const totals = await ledger.totals();
  assert.equal(totals.totalSettledMicros, 900); assert.equal(totals.totalReservedMicros, 0);
});

test('no row locks and no per-visitor spend columns in the ledger code or migrations', async () => {
  const { readFileSync, readdirSync } = await import('node:fs');
  const dir = new URL('../netlify/database/migrations/', import.meta.url);
  const texts = [readFileSync(new URL('../lib/ledger.mjs', import.meta.url), 'utf8'), ...readdirSync(dir).filter((f) => f.endsWith('.sql')).map((f) => readFileSync(new URL(f, dir), 'utf8'))];
  for (const t of texts) { assert.doesNotMatch(t, /spent_micros/i); assert.doesNotMatch(t, /for\s+update/i); }
});

test('fractional micros round up, a negative settle clamps to zero, site settle charges network but never person', async () => {
  const { ledger } = await fresh({ total: 10_000, day: 10_000, network: 550, person: 100 });
  await ledger.reserve({ key: 'frac', visitorId: 'v1', netHash: 'n1', micros: 10.2 });
  assert.equal(Number((await ledger.reservation('frac')).micros), 11, 'reserve never rounds down');
  assert.deepEqual(await ledger.settle('frac', -500), { ok: true, micros: 0 }, 'settle cannot create cap room');
  assert.equal(await ledger.personRemaining('v1'), 100);
  // A site-paid reservation settles against total/day/network, never the person
  // cap (redteam B4): one network cannot farm site-paid paths past its cap.
  await ledger.reserve({ key: 'site', payer: 'site', visitorId: 'v1', netHash: 'n1', micros: 500 });
  assert.deepEqual(await ledger.settle('site', 500), { ok: true, micros: 500 });
  assert.equal(await ledger.personRemaining('v1'), 100, 'site spend does not eat the person cap');
  assert.deepEqual(await ledger.reserve({ key: 'reader', visitorId: 'v1', netHash: 'n1', micros: 100 }),
    { ok: false, reason: 'network' }, 'site settle counts against the network cap');
  assert.equal((await ledger.reserve({ key: 'reader2', visitorId: 'v1', netHash: 'n2', micros: 100 })).ok, true,
    'a different network still has room');
});
