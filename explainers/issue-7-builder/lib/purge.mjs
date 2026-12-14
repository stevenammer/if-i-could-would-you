// The scheduled purge. Retention policy (Steven, Dec 13): projects and shared versions are
// kept indefinitely on a best-effort basis, guaranteed at least 30 days; nothing here
// auto-deletes a project, a version, or anything a project brought in, at 7 days, 30 days,
// or any other age. Manual deletion and takedown are separate routes. The only rows this
// job removes are transient ones: share links that have already expired (the shared
// version itself stays with the project) and chat-export conversations still waiting for
// a pick after a day (disclosed on the privacy page). It also settles stale ledger rows.
const DAY = 86400_000;

export async function runPurge(ctx) {
  const { sql, clock } = ctx;
  const now = clock.now();
  const nowIso = now.toISOString();
  await ctx.ledger.expireStale();
  await ctx.ledger.settleOrphans(); // started rows orphaned by a dead worker settle at reserve
  const expiredShares = await sql(`DELETE FROM shares WHERE expires_at <= $1::timestamptz RETURNING id`, [nowIso]);
  // Chat-export conversations waiting for a pick are held for a day at most, picked or not.
  const pending = await sql(`DELETE FROM import_pending WHERE created_at < $1::timestamptz RETURNING project_id`,
    [new Date(now.getTime() - DAY).toISOString()]);
  return { ok: true, deleted: 0, stripped: 0, expiredShares: expiredShares.length, pendingDeleted: pending.length, at: nowIso };
}
