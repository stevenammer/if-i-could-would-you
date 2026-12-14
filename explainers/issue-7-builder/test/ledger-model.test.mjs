// The link from proofs/Ledger.lean to lib/ledger.mjs. `model` below is a direct port of the Lean model (same
// functions, same order of checks, same outputs); the property test runs random operation traces against both the
// real ledger on PGlite and the model and requires identical results after every step.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { PGlite } from '@electric-sql/pglite';
import { applyMigrations } from '../lib/migrate.mjs';
import { pgliteSql } from '../lib/db.mjs';
import { createLedger } from '../lib/ledger.mjs';
import { easternDay } from '../lib/eastern.mjs';

// ---------------------------------------------------------------------------------------------------------------
// The model: a line-by-line port of proofs/Ledger.lean. States are never mutated; every step returns a new one.
// ---------------------------------------------------------------------------------------------------------------
export const EXPIRY_MS = 180_000; // expiryMs

// touches r s, as the list of scopes s for which it is true.
export function scopes(r) {
  // Site-paid counts against the network cap too (redteam B4); only the person
  // cap is reader-only. A missing network is the shared 'unknown' bucket.
  const list = ['total', `day|${r.day}`, `net|${r.net ?? 'unknown'}|${r.day}`];
  if (r.payer === 'reader') list.push(`person|${r.person}`);
  return list;
}
export function limit(caps, scope) {
  const kind = scope.split('|')[0];
  return { total: caps.total, day: caps.day, net: caps.network, person: caps.person }[kind];
}
const get = (m, s) => m.get(s) ?? 0;
export const init = (now) => ({ now, res: [], rsv: new Map(), stl: new Map() });
function bump(r, f, a) { const m = new Map(f); for (const s of scopes(r)) m.set(s, get(f, s) + a); return m; }
function drop(r, f, a) { const m = new Map(f); for (const s of scopes(r)) m.set(s, Math.max(0, get(f, s) - a)); return m; }
export const find = (k, l) => l.find((r) => r.key === k) ?? null;
const updateFirst = (k, f, l) => { const i = l.findIndex((r) => r.key === k); return i < 0 ? l : l.map((r, j) => (j === i ? f(r) : r)); };
const expirable = (t, r) => r.state === 'reserved' && !r.started && r.expiresAt < t;
const expireOne = (t, r) => (expirable(t, r) ? { ...r, state: 'expired' } : r);

export function expire(st) {
  let rsv = st.rsv;
  for (const r of st.res) if (expirable(st.now, r)) rsv = drop(r, rsv, r.micros); // sequential GREATEST(0, ...)
  return [{ ...st, res: st.res.map((r) => expireOne(st.now, r)), rsv }, st.res.filter((r) => expirable(st.now, r)).length];
}

export function firstFail(caps, st, r) {
  const used = (s) => get(st.rsv, s) + get(st.stl, s) + r.micros;
  if (!(used('total') <= caps.total)) return 'total';
  if (!(used(`day|${r.day}`) <= caps.day)) return 'day';
  if (!(used(`net|${r.net ?? 'unknown'}|${r.day}`) <= caps.network)) return 'network';
  if (r.payer === 'reader') {
    if (!(used(`person|${r.person}`) <= caps.person)) return 'person';
  }
  return null;
}

export function reserve(caps, dayOf, st, key, payer, person, net, micros) {
  const [st1] = expire(st);
  if (find(key, st1.res)) return [st, { ok: false, reason: 'duplicate' }];
  const r = { key, payer, person, net, day: dayOf(st.now), micros, state: 'reserved', started: false,
    expiresAt: st.now + EXPIRY_MS, actual: 0 };
  const why = firstFail(caps, st1, r);
  if (why) return [st, { ok: false, reason: why }];
  return [{ ...st1, res: [r, ...st1.res], rsv: bump(r, st1.rsv, micros) }, { ok: true }];
}

// Fixed Dec 8: only a pending reservation that still holds its room (started, or not yet past its expiry) can start.
export function markStarted(st, key) {
  const x = find(key, st.res);
  if (!x || x.state !== 'reserved' || expirable(st.now, x)) return [st, false];
  return [{ ...st, res: updateFirst(key, (r) => ({ ...r, started: true }), st.res) }, true];
}

const settleRow = (a) => (r) => ({ ...r, state: 'settled', actual: a });
// Fixed Dec 8: only a pending reservation settles, at the amount clamped to its reserve; anything else is a no-op.
export function settle(st, key, asked) {
  const x = find(key, st.res);
  if (!x || x.state !== 'reserved') return [st, { ok: false }];
  const a = Math.min(asked, x.micros);
  return [{ ...st, res: updateFirst(key, settleRow(a), st.res), rsv: drop(x, st.rsv, x.micros), stl: bump(x, st.stl, a) },
    { ok: true, micros: a }];
}

export function release(st, key) {
  const x = find(key, st.res);
  if (!x) return [st, { ok: false }];
  if (x.started) {
    const [st2, o] = settle(st, key, x.micros);
    return [st2, { ok: o.ok, settled: true, micros: x.micros }];
  }
  if (x.state === 'reserved') {
    return [{ ...st, res: updateFirst(key, (r) => ({ ...r, state: 'released', actual: 0 }), st.res),
      rsv: drop(x, st.rsv, x.micros), stl: bump(x, st.stl, 0) }, { ok: true, released: true }];
  }
  return [st, { ok: false }];
}

export function step(caps, dayOf, st, op) {
  switch (op.op) {
    case 'reserve': return reserve(caps, dayOf, st, op.key, op.payer, op.person, op.net, op.micros);
    case 'markStarted': return markStarted(st, op.key);
    case 'settle': return settle(st, op.key, op.actual);
    case 'release': return release(st, op.key);
    case 'expireStale': return expire(st);
    case 'tick': return [{ ...st, now: st.now + op.ms }, undefined];
    default: throw new Error(`unknown op ${op.op}`);
  }
}

// What lib/ledger.mjs totals() reports, computed from the model's reservations.
export function modelTotals(st) {
  const byDay = new Map();
  for (const r of st.res) {
    const d = byDay.get(r.day) ?? { day: r.day, reservedMicros: 0, settledMicros: 0 };
    if (r.state === 'reserved') d.reservedMicros += r.micros;
    if (r.state === 'settled') d.settledMicros += r.actual;
    byDay.set(r.day, d);
  }
  const days = [...byDay.values()].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
  return {
    totalReservedMicros: days.reduce((a, d) => a + d.reservedMicros, 0),
    totalSettledMicros: days.reduce((a, d) => a + d.settledMicros, 0),
    days,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// The real ledger on one shared PGlite, reset between traces.
// ---------------------------------------------------------------------------------------------------------------
const START = Date.parse('2026-12-08T04:50:00Z'); // 23:50 Eastern, so small clock advances cross the Eastern day
const dayOf = (ms) => easternDay(new Date(ms));
let pg;
async function database() {
  if (!pg) { pg = new PGlite(); await applyMigrations(pg); }
  await pg.exec(`TRUNCATE reservations, ledger_days, ledger_network_days, ledger_people;
    UPDATE ledger_total SET reserved_micros = 0, settled_micros = 0;`);
  return pgliteSql(pg);
}

async function dbRows(sql) {
  const rows = new Map();
  const put = (k, r) => { const v = { reserved: Number(r.reserved_micros), settled: Number(r.settled_micros) }; if (v.reserved || v.settled) rows.set(k, v); };
  for (const r of await sql('SELECT reserved_micros, settled_micros FROM ledger_total')) put('total', r);
  for (const r of await sql("SELECT to_char(day_et, 'YYYY-MM-DD') AS d, reserved_micros, settled_micros FROM ledger_days")) put(`day|${r.d}`, r);
  for (const r of await sql("SELECT net_hash, to_char(day_et, 'YYYY-MM-DD') AS d, reserved_micros, settled_micros FROM ledger_network_days")) put(`net|${r.net_hash}|${r.d}`, r);
  for (const r of await sql('SELECT visitor_id, reserved_micros, settled_micros FROM ledger_people')) put(`person|${r.visitor_id}`, r);
  return rows;
}
function modelRows(st) {
  const rows = new Map();
  for (const k of new Set([...st.rsv.keys(), ...st.stl.keys()])) {
    const v = { reserved: get(st.rsv, k), settled: get(st.stl, k) };
    if (v.reserved || v.settled) rows.set(k, v);
  }
  return rows;
}
const sortedEntries = (m) => [...m.entries()].sort(([a], [b]) => (a < b ? -1 : 1));

async function dbReservations(sql) {
  const rows = await sql(`SELECT idempotency_key AS key, state, micros, actual_micros, provider_request_started_at IS NOT NULL AS started
    FROM reservations ORDER BY idempotency_key`);
  return rows.map((r) => ({ key: r.key, state: r.state, micros: Number(r.micros), started: r.started,
    actual: r.actual_micros === null ? null : Number(r.actual_micros) }));
}
const modelReservations = (st) => st.res.map((r) => ({ key: r.key, state: r.state, micros: r.micros, started: r.started,
  actual: r.state === 'settled' || r.state === 'released' ? r.actual : null })).sort((a, b) => (a.key < b.key ? -1 : 1));

// Runs the real call for one op. The model gets the same inputs, with null person/network mapped to 'unknown' the way
// reserve() does.
async function realStep(ledger, clock, op) {
  switch (op.op) {
    case 'reserve': {
      const out = await ledger.reserve({ key: op.key, payer: op.payer, visitorId: op.visitorId, netHash: op.netHash, micros: op.micros });
      return out.ok ? { ok: true } : out; // the id is a random UUID
    }
    case 'markStarted': return ledger.markStarted(op.key);
    case 'settle': return ledger.settle(op.key, op.actual);
    case 'release': return ledger.release(op.key);
    case 'expireStale': return ledger.expireStale();
    case 'tick': clock.t = new Date(clock.t.getTime() + op.ms); return undefined;
    default: throw new Error(op.op);
  }
}
function toModelOp(op) {
  if (op.op !== 'reserve') return op;
  return { ...op, person: op.visitorId || 'unknown', net: op.netHash || 'unknown' };
}

// Replays a trace on both sides and compares after every step. Returns the final model state.
async function replay(caps, ops, { onStep } = {}) {
  const sql = await database();
  const clock = { t: new Date(START) };
  const ledger = createLedger(sql, { caps, now: () => clock.t });
  const dayFn = dayOf;
  let st = init(START);
  for (const [i, raw] of ops.entries()) {
    const op = typeof raw === 'function' ? raw(st) : raw; // amounts resolved against the pre-step state
    const real = await realStep(ledger, clock, op);
    const [next, out] = step(caps, dayFn, st, toModelOp(op));
    st = next;
    const where = `step ${i} ${JSON.stringify(op)}`;
    assert.deepEqual(real, out, `result differs at ${where}`);
    assert.deepEqual(sortedEntries(await dbRows(sql)), sortedEntries(modelRows(st)), `cap rows differ at ${where}`);
    assert.deepEqual(await ledger.totals(), modelTotals(st), `totals differ at ${where}`);
    assert.deepEqual(await dbReservations(sql), modelReservations(st), `reservations differ at ${where}`);
    if (onStep) await onStep({ st, sql, caps });
  }
  return { st, sql };
}

// Safety, checked on the real database rows after every step of every trace. Like the Lean `safety` theorem since
// Dec 8, this has no caller rule: settle amounts above the reserve, late settles and late starts are all in the mix.
async function assertCapsHold({ sql, caps }) {
  for (const [scope, v] of await dbRows(sql)) {
    assert.ok(v.reserved + v.settled <= limit(caps, scope), `cap ${scope} breached: ${v.reserved} + ${v.settled}`);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Generators. Amounts are resolved against the model's state just before the step, so they land on cap boundaries.
// ---------------------------------------------------------------------------------------------------------------
const KEYS = ['k0', 'k1', 'k2', 'k3', 'k4'];
const arbCaps = fc.record({
  total: fc.integer({ min: 0, max: 3000 }),
  day: fc.integer({ min: 0, max: 3000 }),
  network: fc.integer({ min: 0, max: 3000 }),
  person: fc.integer({ min: 0, max: 3000 }),
});
const arbKey = fc.constantFrom(...KEYS);
// How much is left under one of the reservation's caps right now, plus -1, 0 or +1.
const arbReserveAmount = fc.oneof(
  { weight: 3, arbitrary: fc.record({ kind: fc.constant('edge'), scope: fc.constantFrom('total', 'day', 'net', 'person'), delta: fc.constantFrom(-1, 0, 1) }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant('abs'), v: fc.integer({ min: 0, max: 1500 }) }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('abs'), v: fc.constantFrom(0, 1) }) },
);
// Mostly within the reserve (what lib/jobs.mjs does), sometimes zero, sometimes above it.
const arbSettleAmount = fc.oneof(
  { weight: 3, arbitrary: fc.record({ kind: fc.constant('frac'), num: fc.integer({ min: 0, max: 4 }) }) }, // micros * num / 4
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('above'), v: fc.integer({ min: 1, max: 500 }) }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('abs'), v: fc.integer({ min: 0, max: 1500 }) }) },
);
const arbTick = fc.oneof(
  fc.constantFrom(0, 1, 1000, 60_000, 179_999, 180_000, 180_001, 240_000, 3_600_000, 86_400_000),
  fc.integer({ min: 0, max: 400_000 }),
);
const arbOp = fc.oneof(
  { weight: 5, arbitrary: fc.record({ op: fc.constant('reserve'), key: arbKey, payer: fc.constantFrom('reader', 'reader', 'reader', 'site'),
    visitorId: fc.constantFrom('v1', 'v2', 'v3', null), netHash: fc.constantFrom('n1', 'n2', null), amount: arbReserveAmount }) },
  { weight: 2, arbitrary: fc.record({ op: fc.constant('markStarted'), key: arbKey }) },
  { weight: 3, arbitrary: fc.record({ op: fc.constant('settle'), key: arbKey, amount: arbSettleAmount }) },
  { weight: 2, arbitrary: fc.record({ op: fc.constant('release'), key: arbKey }) },
  { weight: 1, arbitrary: fc.constant({ op: 'expireStale' }) },
  { weight: 3, arbitrary: fc.record({ op: fc.constant('tick'), ms: arbTick }) },
  // Jump the clock to one reservation's expires_at, plus -1, 0 or +1 ms (the strict `<` boundary).
  { weight: 2, arbitrary: fc.record({ op: fc.constant('tickToExpiry'), key: arbKey, delta: fc.constantFrom(-1, 0, 1) }) },
);

function resolver(caps, spec) {
  if (spec.op === 'reserve') {
    return (st) => {
      const a = spec.amount;
      let micros = a.v;
      if (a.kind === 'edge') {
        const person = spec.visitorId || 'unknown';
        const net = spec.netHash || 'unknown';
        const day = dayOf(st.now);
        const scope = { total: 'total', day: `day|${day}`, net: `net|${net}|${day}`, person: `person|${person}` }[a.scope];
        micros = limit(caps, scope) - get(st.rsv, scope) - get(st.stl, scope) + a.delta;
      }
      const { amount, ...op } = spec;
      return { ...op, micros: Math.max(0, micros) };
    };
  }
  if (spec.op === 'settle') {
    return (st) => {
      const x = find(spec.key, st.res);
      const base = x ? x.micros : 0;
      const a = spec.amount;
      const actual = a.kind === 'frac' ? Math.floor((base * a.num) / 4) : a.kind === 'above' ? base + a.v : a.v;
      const { amount, ...op } = spec;
      return { ...op, actual };
    };
  }
  if (spec.op === 'tickToExpiry') {
    return (st) => {
      const x = find(spec.key, st.res);
      const target = x ? x.expiresAt + spec.delta : st.now;
      return { op: 'tick', ms: Math.max(0, target - st.now) };
    };
  }
  return spec;
}
const arbTrace = fc.tuple(arbCaps, fc.array(arbOp, { minLength: 1, maxLength: 60, size: 'max' }));

// ---------------------------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------------------------
const NUM_RUNS = Number(process.env.LEDGER_MODEL_RUNS) || 300;

test(`lib/ledger.mjs and the Lean model agree on ${NUM_RUNS} random traces (and every cap holds after every step)`, { timeout: 600_000 }, async () => {
  let traces = 0;
  let steps = 0;
  await fc.assert(fc.asyncProperty(arbTrace, async ([caps, specs]) => {
    traces += 1;
    steps += specs.length;
    await replay(caps, specs.map((s) => resolver(caps, s)), {
      onStep: async (ctx) => { await assertCapsHold(ctx); },
    });
  }), { numRuns: NUM_RUNS });
  assert.equal(traces >= NUM_RUNS, true);
  assert.ok(steps > NUM_RUNS, `ran ${steps} steps`);
});

// Each refusal reason, the 3-minute boundary and the site-payer rule, replayed deterministically through the same harness.
test('fixed traces: every refusal reason, the 3-minute expiry boundary, site payer skipping person but not network', async () => {
  const caps = { total: 1000, day: 800, network: 600, person: 400 };
  const r = (key, micros, visitorId = 'v1', netHash = 'n1', payer = 'reader') => ({ op: 'reserve', key, micros, visitorId, netHash, payer });
  const { st } = await replay(caps, [
    r('a', 400), r('b', 1), r('c', 200, 'v2'), r('d', 1, 'v3'), r('e', 200, 'v4', 'n2'), r('f', 1, 'v5', 'n3'), r('a', 1),
    { op: 'tick', ms: 180_000 }, { op: 'expireStale' }, { op: 'tick', ms: 1 }, { op: 'markStarted', key: 'c' }, { op: 'expireStale' },
    { op: 'release', key: 'c' }, { op: 'release', key: 'a' }, { op: 'settle', key: 'a', actual: 0 },
    r('s', 400, 'v1', 'n1', 'site'), r('t', 400, null, null),
  ]);
  // c tried to start after its expiry (refused), so it expired and was never charged; so did a (fixed Dec 8).
  assert.deepEqual(st.res.find((x) => x.key === 'c').state, 'expired');
  assert.deepEqual(st.res.find((x) => x.key === 'a').state, 'expired');
});

// The Lean counterexamples, replayed on the real ledger: model and code agree on them.
const demoCaps = { total: 1000, day: 1000, network: 1000, person: 1000 };
const lateSettle = [
  { op: 'reserve', key: '1', payer: 'reader', visitorId: 'v1', netHash: 'n1', micros: 600 }, { op: 'tick', ms: 240_000 },
  { op: 'reserve', key: '2', payer: 'reader', visitorId: 'v2', netHash: 'n2', micros: 1000 }, { op: 'settle', key: '1', actual: 600 },
];
const startAfterExpiry = [
  { op: 'reserve', key: '1', payer: 'reader', visitorId: 'v1', netHash: 'n1', micros: 600 }, { op: 'tick', ms: 240_000 },
  { op: 'expireStale' }, { op: 'reserve', key: '2', payer: 'reader', visitorId: 'v2', netHash: 'n2', micros: 1000 },
  { op: 'markStarted', key: '1' }, { op: 'release', key: '1' },
];
test('the Lean counterexamples no longer breach a cap: the expired reservation is never charged', async () => {
  for (const trace of [lateSettle, startAfterExpiry]) {
    const { st } = await replay(demoCaps, trace);
    assert.equal(get(st.rsv, 'total') + get(st.stl, 'total'), 1000);
    assert.equal(find('1', st.res).state, 'expired');
  }
});

// The two bugs the Lean proof found (fixed Dec 8): caps hold on these traces with no caller rule at all.
for (const [name, trace] of [['late settle of an expired reservation', lateSettle], ['markStarted after expiry, then release', startAfterExpiry]]) {
  test(`fixed: ${name} keeps every cap`, async () => {
    await replay(demoCaps, trace, { onStep: assertCapsHold });
  });
}

test('markStarted refuses an expired, released or settled reservation; settle clamps to the reserve', async () => {
  const r = (key, micros) => ({ op: 'reserve', key, payer: 'reader', visitorId: 'v1', netHash: 'n1', micros });
  const { st } = await replay(demoCaps, [
    r('late', 100), { op: 'tick', ms: 180_001 }, { op: 'markStarted', key: 'late' },       // past expiry, not yet swept
    r('rel', 100), { op: 'release', key: 'rel' }, { op: 'markStarted', key: 'rel' },
    r('set', 100), { op: 'settle', key: 'set', actual: 50 }, { op: 'markStarted', key: 'set' }, { op: 'settle', key: 'set', actual: 90 },
    r('big', 100), { op: 'settle', key: 'big', actual: 5000 },
  ], { onStep: assertCapsHold });
  assert.equal(find('late', st.res).started, false);
  assert.equal(find('set', st.res).actual, 50);
  assert.equal(find('big', st.res).actual, 100);
});
