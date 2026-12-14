// The money ledger (plan section 00, 6.6). Interview Coach's reserve/settle pattern on its db.js pool: one transaction
// per reserve, conditional UPDATEs on the cap rows in a fixed order (total, day, network, person); any zero-row update
// rolls the reserve back. No row locks and no per-visitor spend counters: these tables are the only record of spend.
import { randomUUID } from 'node:crypto';
import { CAPS, RESERVE_EXPIRY_MS, ORPHAN_GRACE_MS } from './caps.mjs';
import { easternDay } from './eastern.mjs';

class CapRefused extends Error { constructor(reason) { super(reason); this.reason = reason; } }

// Attribution (migration 0011): what a reservation was for, recorded beside the money so a
// per-reply cost and a token count are direct sums over reservations, not reconstructions
// from idempotency keys. Every field is optional; a caller that knows nothing records NULLs
// and the figure stays honestly unattributed. Amounts and cap mechanics never read these.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const label = (v, max = 64) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
const uuidOrNull = (v) => (typeof v === 'string' && UUID.test(v) ? v : null);
const tokenCount = (v) => {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
};
export const USAGE_SOURCES = Object.freeze(['provider', 'flat', 'no_usage', 'error_reserve', 'unsent_zero', 'rejected_zero']);

// Provider usage in Gemini names (Bedrock is mapped to the same names by its adapter) to the
// token counts worth recording, or null when the provider reported nothing usable. A field the
// provider didn't report stays null (unavailable), never 0: cached and thought counts are
// absent on most responses, and inventing zeros would make totals look complete when they
// aren't. Output is candidates plus thoughts, the same sum usageMicros prices.
export function usageTokens(usage) {
  if (!usage || typeof usage !== 'object') return null;
  const input = tokenCount(usage.promptTokenCount);
  const candidates = tokenCount(usage.candidatesTokenCount);
  if (!input && !candidates) return null;
  const thoughts = tokenCount(usage.thoughtsTokenCount);
  return {
    inputTokens: input,
    cachedTokens: tokenCount(usage.cachedContentTokenCount),
    outputTokens: candidates === null ? null : candidates + (thoughts || 0),
    thoughtTokens: thoughts,
  };
}

const pick = (caps, ...names) => { for (const n of names) if (caps[n] !== undefined && caps[n] !== null) return Number(caps[n]); return undefined; };

export function createLedger(sql, { caps = CAPS, now = () => new Date() } = {}) {
  const limits = {
    total: pick(caps, 'total', 'totalMicros') ?? CAPS.total,
    day: pick(caps, 'day', 'dayMicros') ?? CAPS.day,
    network: pick(caps, 'network', 'networkMicros', 'networkDayMicros') ?? CAPS.network,
    person: pick(caps, 'person', 'personMicros') ?? CAPS.person,
  };
  const iso = () => now().toISOString();

  // Takes the reservation's own counters back out of every cap row it touched.
  async function unreserve(tx, row, settledMicros = null) {
    const reservedDelta = Number(row.micros);
    const settled = settledMicros === null ? 0 : Number(settledMicros);
    const day = row.day_et;
    await tx('UPDATE ledger_total SET reserved_micros = GREATEST(0, reserved_micros - $1), settled_micros = settled_micros + $2 WHERE id = 1', [reservedDelta, settled]);
    await tx('UPDATE ledger_days SET reserved_micros = GREATEST(0, reserved_micros - $2), settled_micros = settled_micros + $3 WHERE day_et = $1', [day, reservedDelta, settled]);
    // Network counts for every payer (redteam B4): site-paid spend is exempt from the
    // person cap only, so one network cannot farm site-paid paths past $10/day.
    // A reservation with no network hash sits in the shared 'unknown' bucket.
    if (row.net_hash) await tx('UPDATE ledger_network_days SET reserved_micros = GREATEST(0, reserved_micros - $3), settled_micros = settled_micros + $4 WHERE net_hash = $1 AND day_et = $2', [row.net_hash, day, reservedDelta, settled]);
    if (row.payer === 'reader' && row.visitor_id) await tx('UPDATE ledger_people SET reserved_micros = GREATEST(0, reserved_micros - $2), settled_micros = settled_micros + $3 WHERE visitor_id = $1', [row.visitor_id, reservedDelta, settled]);
  }
  async function expireIn(tx) {
    // Never expires one whose provider request has started: that one settles at the reserve
    // (round 10; orphaned started rows are settled by settleOrphans below, a separate sweep
    // so this expire step stays exactly the operation proofs/Ledger.lean models).
    const rows = await tx(`UPDATE reservations SET state = 'expired'
      WHERE state = 'reserved' AND provider_request_started_at IS NULL AND expires_at < $1::timestamptz
      RETURNING micros, payer, net_hash, visitor_id, to_char(day_et, 'YYYY-MM-DD') AS day_et`, [iso()]);
    for (const row of rows) await unreserve(tx, row);
    return rows.length;
  }


  return {
    caps: limits,

    // guard (optional): { lockKey, check(tx) } run inside the reserve transaction, after
    // taking a transaction-scoped advisory lock on lockKey and before any cap row moves.
    // It makes a caller-side budget that is derived from reservations (the See/Spec stage
    // caps) atomic with the reserve itself: parallel reserves under the same lockKey
    // serialize, and each check sees the previous reserve's pending row. A false check
    // refuses as 'stage_cap' and rolls back, exactly like a cap refusal. The modeled
    // reserve/settle core is unchanged; the guard only refuses earlier.
    async reserve({ key, visitorId = null, netHash = null, micros, payer = 'reader', attribution = null, guard = null } = {}) {
      if (typeof key !== 'string' || !key) throw new TypeError('reserve needs a key');
      const amount = Math.ceil(Number(micros));
      if (!Number.isFinite(amount) || amount < 0) throw new TypeError('reserve needs micros >= 0');
      if (payer !== 'reader' && payer !== 'site') throw new TypeError('payer is reader or site');
      const at = now();
      const day = easternDay(at);
      const id = randomUUID();
      try {
        await sql.transaction(async (tx) => {
          if (guard) await tx('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [String(guard.lockKey)]);
          await expireIn(tx);
          if (guard && !(await guard.check(tx))) throw new CapRefused('stage_cap');
          const existing = await tx('SELECT id FROM reservations WHERE idempotency_key = $1', [key]);
          if (existing.length) throw new CapRefused('duplicate');
          await tx('INSERT INTO ledger_days (day_et) VALUES ($1) ON CONFLICT (day_et) DO NOTHING', [day]);
          const total = await tx(`UPDATE ledger_total SET reserved_micros = reserved_micros + $1
            WHERE id = 1 AND reserved_micros + settled_micros + $1 <= $2 RETURNING id`, [amount, limits.total]);
          if (!total.length) throw new CapRefused('total');
          const dayRow = await tx(`UPDATE ledger_days SET reserved_micros = reserved_micros + $2
            WHERE day_et = $1 AND reserved_micros + settled_micros + $2 <= $3 RETURNING day_et`, [day, amount, limits.day]);
          if (!dayRow.length) throw new CapRefused('day');
          {
            const net = netHash || 'unknown';
            await tx('INSERT INTO ledger_network_days (net_hash, day_et) VALUES ($1, $2) ON CONFLICT (net_hash, day_et) DO NOTHING', [net, day]);
            const netRow = await tx(`UPDATE ledger_network_days SET reserved_micros = reserved_micros + $3
              WHERE net_hash = $1 AND day_et = $2 AND reserved_micros + settled_micros + $3 <= $4 RETURNING net_hash`, [net, day, amount, limits.network]);
            if (!netRow.length) throw new CapRefused('network');
          }
          if (payer === 'reader') {
            const person = visitorId || 'unknown';
            await tx('INSERT INTO ledger_people (visitor_id) VALUES ($1) ON CONFLICT (visitor_id) DO NOTHING', [person]);
            const personRow = await tx(`UPDATE ledger_people SET reserved_micros = reserved_micros + $2
              WHERE visitor_id = $1 AND reserved_micros + settled_micros + $2 <= $3 RETURNING visitor_id`, [person, amount, limits.person]);
            if (!personRow.length) throw new CapRefused('person');
          }
          const a = attribution && typeof attribution === 'object' ? attribution : {};
          await tx(`INSERT INTO reservations (id, idempotency_key, visitor_id, net_hash, day_et, payer, micros, created_at, expires_at,
              project_id, job_id, stage, call_kind, provider, model, price_name)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8::timestamptz, $9::timestamptz, $10, $11, $12, $13, $14, $15, $16)`,
          [id, key, payer === 'reader' ? (visitorId || 'unknown') : visitorId, netHash || 'unknown',
            day, payer, amount, at.toISOString(), new Date(at.getTime() + RESERVE_EXPIRY_MS).toISOString(),
            uuidOrNull(a.projectId), uuidOrNull(a.jobId), label(a.stage, 16), label(a.callKind), label(a.provider), label(a.model, 128), label(a.priceName)]);
        });
      } catch (error) {
        if (error instanceof CapRefused) return { ok: false, reason: error.reason };
        if (error && error.code === '23505') return { ok: false, reason: 'duplicate' }; // unique key raced
        throw error;
      }
      return { ok: true, id };
    },

    // Called immediately before the request goes to a provider. From here on the reservation never releases.
    // Only a reservation that still holds its room can start: pending, and either already started or not yet past its
    // expiry. An expired (or expirable), released or settled one refuses, and the caller must not send the request.
    async markStarted(key, providerRequestId = null) {
      const rows = await sql(`UPDATE reservations SET provider_request_started_at = COALESCE(provider_request_started_at, $2::timestamptz),
        provider_request_id = COALESCE(provider_request_id, $3)
        WHERE idempotency_key = $1 AND state = 'reserved' AND (provider_request_started_at IS NOT NULL OR expires_at >= $2::timestamptz)
        RETURNING id`, [key, iso(), providerRequestId]);
      return rows.length > 0;
    },

    // Settles once, against the reservation's own Eastern day, at the actual amount clamped to the reserve (the ledger
    // enforces that, not the caller). Only a pending reservation settles: an expired, released or settled one changes
    // nothing and is never charged, because its room may already belong to someone else. Returns { ok, micros }.
    // The optional usage record ({ source, inputTokens, cachedTokens, outputTokens, thoughtTokens,
    // providerRequestId }) is written in the same update: how the amount was arrived at, and the provider's
    // token counts when it reported them. It never changes the amount. No usage record, no claim: the
    // columns stay NULL and the tokens read as unavailable.
    async settle(key, actualMicros, usage = null) {
      const asked = Math.max(0, Math.ceil(Number(actualMicros) || 0));
      const u = usage && typeof usage === 'object' ? usage : {};
      const source = USAGE_SOURCES.includes(u.source) ? u.source : null;
      return sql.transaction(async (tx) => {
        const rows = await tx(`UPDATE reservations SET state = 'settled', actual_micros = LEAST(micros, $2), settled_at = $3::timestamptz,
            usage_source = $4, input_tokens = $5, cached_tokens = $6, output_tokens = $7, thought_tokens = $8,
            provider_request_id = COALESCE(provider_request_id, $9)
          WHERE idempotency_key = $1 AND state = 'reserved'
          RETURNING micros, actual_micros, payer, net_hash, visitor_id, to_char(day_et, 'YYYY-MM-DD') AS day_et`,
        [key, asked, iso(), source, tokenCount(u.inputTokens), tokenCount(u.cachedTokens), tokenCount(u.outputTokens),
          tokenCount(u.thoughtTokens), label(u.providerRequestId, 256)]);
        if (!rows.length) return { ok: false };
        const row = rows[0];
        await unreserve(tx, row, Number(row.actual_micros));
        return { ok: true, micros: Number(row.actual_micros) };
      });
    },

    // Gives the reserve back, but only for a confirmed zero-cost failure before the request was sent. A reservation
    // whose provider request started settles at the full reserve instead (Google or AWS may have billed it).
    async release(key) {
      const rows = await sql('SELECT micros, state, provider_request_started_at FROM reservations WHERE idempotency_key = $1', [key]);
      if (!rows.length) return { ok: false };
      if (rows[0].provider_request_started_at) {
        const settled = await this.settle(key, rows[0].micros, { source: 'no_usage' });
        return { ok: settled.ok, settled: true, micros: Number(rows[0].micros) };
      }
      return sql.transaction(async (tx) => {
        const released = await tx(`UPDATE reservations SET state = 'released', actual_micros = 0, settled_at = $2::timestamptz, usage_source = 'unsent_zero'
          WHERE idempotency_key = $1 AND state = 'reserved' AND provider_request_started_at IS NULL
          RETURNING micros, payer, net_hash, visitor_id, to_char(day_et, 'YYYY-MM-DD') AS day_et`, [key, iso()]);
        if (!released.length) return { ok: false };
        await unreserve(tx, released[0]);
        return { ok: true, released: true };
      });
    },

    async expireStale() {
      return sql.transaction((tx) => expireIn(tx));
    },

    // Orphan sweep (Dec 11 spending policy), run by the scheduled purge: a started reservation
    // older than ORPHAN_GRACE_MS belongs to a worker that died mid-call (no provider timeout
    // runs anywhere near that long). It settles at its reserve, labeled error_reserve, moving
    // the amount reserved -> settled so every cap holds exactly the same total; it is never
    // released to zero, because the provider may have billed it. One state transition out of
    // 'reserved', so a late settle/release or a second sweep racing it changes nothing, and
    // pending money cannot leak against the caps forever.
    async settleOrphans() {
      return sql.transaction(async (tx) => {
        const cutoff = new Date(now().getTime() - ORPHAN_GRACE_MS).toISOString();
        const orphans = await tx(`UPDATE reservations SET state = 'settled', actual_micros = micros,
            settled_at = $1::timestamptz, usage_source = 'error_reserve'
          WHERE state = 'reserved' AND provider_request_started_at IS NOT NULL
            AND provider_request_started_at < $2::timestamptz
          RETURNING micros, actual_micros, payer, net_hash, visitor_id, to_char(day_et, 'YYYY-MM-DD') AS day_et`,
        [iso(), cutoff]);
        for (const row of orphans) await unreserve(tx, row, Number(row.actual_micros));
        return orphans.length;
      });
    },

    async reservation(key) {
      const rows = await sql(`SELECT id, idempotency_key, state, micros, actual_micros, payer, provider_request_started_at,
        project_id, job_id, stage, call_kind, provider, model, price_name,
        input_tokens, cached_tokens, output_tokens, thought_tokens, usage_source, provider_request_id,
        to_char(day_et, 'YYYY-MM-DD') AS day_et FROM reservations WHERE idempotency_key = $1`, [key]);
      return rows[0] || null;
    },

    // Pending reservations count as reserved; settled ones count only as settled. Grouped by each reservation's own day.
    async totals() {
      const rows = await sql(`SELECT to_char(day_et, 'YYYY-MM-DD') AS day,
          COALESCE(SUM(CASE WHEN state = 'reserved' THEN micros ELSE 0 END), 0)::bigint AS reserved,
          COALESCE(SUM(CASE WHEN state = 'settled' THEN actual_micros ELSE 0 END), 0)::bigint AS settled
        FROM reservations GROUP BY day_et ORDER BY day_et`);
      const days = rows.map((r) => ({ day: r.day, reservedMicros: Number(r.reserved), settledMicros: Number(r.settled) }));
      return {
        totalReservedMicros: days.reduce((a, d) => a + d.reservedMicros, 0),
        totalSettledMicros: days.reduce((a, d) => a + d.settledMicros, 0),
        days,
      };
    },

    // What one person has left of their $5 (reserved and settled both count).
    async personRemaining(visitorId) {
      const rows = await sql('SELECT reserved_micros + settled_micros AS used FROM ledger_people WHERE visitor_id = $1', [visitorId]);
      return Math.max(0, limits.person - Number(rows[0]?.used || 0));
    },
  };
}
