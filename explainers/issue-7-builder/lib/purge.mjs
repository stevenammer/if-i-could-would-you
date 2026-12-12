// The scheduled purge (plan 6.7). Projects stay 7 days online. Opt-in ("keep") projects are deleted after 7 days only
// once every version is acked by the laptop export, and after 14 days regardless. A version with an unexpired, enabled
// share link stays until the link expires: its project row stays, stripped to what that version needs.
const DAY = 86400_000;

export async function runPurge(ctx) {
  const { sql, clock } = ctx;
  const now = clock.now();
  const nowIso = now.toISOString();
  const d7 = new Date(now.getTime() - 7 * DAY).toISOString();
  const d14 = new Date(now.getTime() - 14 * DAY).toISOString();
  await ctx.ledger.expireStale();
  await ctx.ledger.settleOrphans(); // started rows orphaned by a dead worker settle at reserve
  await sql(`DELETE FROM shares WHERE expires_at <= $1::timestamptz`, [nowIso]);

  const candidates = await sql(`SELECT p.id, p.keep, p.created_at,
      EXISTS (SELECT 1 FROM shares s WHERE s.project_id = p.id AND s.disabled = false AND s.expires_at > $1::timestamptz) AS shared,
      NOT EXISTS (SELECT 1 FROM versions v WHERE v.project_id = p.id AND v.acked_at IS NULL) AS all_acked
    FROM projects p WHERE p.created_at < $2::timestamptz`, [nowIso, d7]);
  let deleted = 0;
  let stripped = 0;
  for (const p of candidates) {
    const old14 = new Date(p.created_at).toISOString() < d14;
    const due = !p.keep || p.all_acked || old14;
    if (!due) continue; // a kept project waits for the laptop's ack (until the 14-day hard purge)
    if (p.shared) {
      // Keep only the shared versions and nothing the share doesn't need.
      await sql(`DELETE FROM versions v WHERE v.project_id = $1 AND NOT EXISTS (SELECT 1 FROM shares s WHERE s.version_id = v.id AND s.disabled = false AND s.expires_at > $2::timestamptz)`, [p.id, nowIso]);
      await sql(`UPDATE projects SET see = NULL, coach = '[]'::jsonb WHERE id = $1`, [p.id]);
      stripped += 1;
      continue;
    }
    await sql('DELETE FROM projects WHERE id = $1', [p.id]);
    deleted += 1;
  }
  return { ok: true, deleted, stripped, at: nowIso };
}
