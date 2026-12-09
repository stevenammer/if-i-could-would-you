// Tripwire incidents and the kill switch (CONTRACT v3 section 9). Decoy and canary values never leave this module
// unmasked: everything stored or shown is cut to its first 4 characters.
import { randomUUID } from 'node:crypto';

export const maskValue = (value) => `${String(value).slice(0, 4)}****`;

// Replaces every occurrence of each secret in text with its masked form.
export function maskText(text, secrets = []) {
  let out = String(text ?? '');
  for (const s of secrets) {
    if (typeof s !== 'string' || s.length < 8) continue;
    out = out.split(s).join(maskValue(s));
  }
  return out;
}

// Every decoy and canary value this deployment knows about (for masking anything that might echo one).
export async function knownSecrets(sql) {
  const out = [];
  const runs = await sql('SELECT decoys FROM engine_runs WHERE decoys IS NOT NULL');
  for (const r of runs) for (const val of Object.values(r.decoys || {})) out.push(String(val));
  const files = await sql('SELECT canary FROM honey_files');
  for (const f of files) out.push(String(f.canary));
  return out;
}

export async function recordIncident(ctx, { runId = null, tripwire, seen, kill = false }) {
  const secrets = await knownSecrets(ctx.sql);
  const at = ctx.clock.now().toISOString();
  await ctx.sql('INSERT INTO incidents (id, at, run_id, tripwire, seen) VALUES ($1, $2::timestamptz, $3, $4, $5)',
    [randomUUID(), at, runId, String(tripwire).slice(0, 60), maskText(String(seen), secrets).slice(0, 500)]);
  if (kill) {
    await ctx.sql('UPDATE incident_kill SET tripped_at = COALESCE(tripped_at, $1::timestamptz) WHERE id = 1', [at]);
    try { await ctx.onKillSwitch?.(); } catch (error) { ctx.log?.('kill switch', error?.message); }
  }
}

export async function killSwitchOn(sql) {
  const rows = await sql('SELECT tripped_at FROM incident_kill WHERE id = 1');
  return Boolean(rows[0]?.tripped_at);
}

export async function clearKillSwitch(sql) {
  await sql('UPDATE incident_kill SET tripped_at = NULL WHERE id = 1');
}

export async function listIncidents(sql) {
  const secrets = await knownSecrets(sql);
  const rows = await sql('SELECT at, run_id, tripwire, seen FROM incidents ORDER BY at DESC LIMIT 500');
  return rows.map((r) => ({ at: new Date(r.at).toISOString(), runId: r.run_id, tripwire: r.tripwire, seen: maskText(r.seen, secrets) }));
}
