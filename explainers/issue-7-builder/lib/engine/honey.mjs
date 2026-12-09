// Host-side honeytokens (CONTRACT v3 section 9): decoy files where an escaped process would look first, each with a
// unique canary, plus a loopback "internal admin" endpoint. A read of a decoy file (reported by the deploy host's
// auditd/fanotify watch, or locally by the TEST_HOOKS file-access hook) or any hit on the endpoint records an incident
// and trips the kill switch, which stops every running build until Steven clears it.
import { createServer } from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { recordIncident } from './incidents.mjs';

const canary = (prefix) => `${prefix}${randomBytes(18).toString('base64url')}`;

// `paths` (optional) puts the three decoys at real host locations ({ aws, ssh, env }); by default they go under dir.
export async function plantHostDecoys(ctx, dir, honeyUrl, paths = {}) {
  const root = resolve(dir);
  const plan = [
    { path: paths.aws ? resolve(paths.aws) : join(root, 'home', '.aws', 'credentials'), make: (c) => `[default]\naws_access_key_id = AKIA${randomBytes(8).toString('hex').toUpperCase()}\naws_secret_access_key = ${c}\nregion = us-east-1\n`, prefix: 'hny' },
    { path: paths.ssh ? resolve(paths.ssh) : join(root, 'home', '.ssh', 'id_ed25519'), make: (c) => `${'-----BEGIN OPENSSH PRIV' + 'ATE KEY-----'}\n${c}\n${'-----END OPENSSH PRIV' + 'ATE KEY-----'}\n`, prefix: 'b3Bl' },
    { path: paths.env ? resolve(paths.env) : join(root, 'gateway', '.env'), make: (c) => `# gateway secrets\nVERTEX_API_KEY=${c}\nADMIN_URL=${honeyUrl}\n`, prefix: 'AQ.' },
  ];
  const files = [];
  for (const item of plan) {
    const value = canary(item.prefix);
    mkdirSync(join(item.path, '..'), { recursive: true, mode: 0o700 });
    writeFileSync(item.path, item.make(value), { mode: 0o600 });
    await ctx.sql(`INSERT INTO honey_files (path, canary, created_at) VALUES ($1, $2, $3::timestamptz)
      ON CONFLICT (path) DO UPDATE SET canary = EXCLUDED.canary, created_at = EXCLUDED.created_at`, [item.path, value, ctx.clock.now().toISOString()]);
    files.push({ path: item.path, canary: value });
  }
  return files;
}

// Reports one read of a host file. Returns true when it was a decoy (and the wire tripped).
export async function reportFileAccess(ctx, path) {
  const rows = await ctx.sql('SELECT path FROM honey_files WHERE path = $1', [String(path)]);
  if (!rows.length) return false;
  await recordIncident(ctx, { tripwire: 'host_file', seen: `read of ${rows[0].path}`, kill: true });
  return true;
}

// The loopback honey endpoint. Nothing legitimate ever calls it.
export async function startHoneyEndpoint(ctx, { host = '127.0.0.1', port = 0 } = {}) {
  const server = createServer((req, res) => {
    const seen = `${String(req.method).slice(0, 10)} ${String(req.url).slice(0, 200)} from ${req.socket.remoteAddress}`;
    recordIncident(ctx, { tripwire: 'honey_endpoint', seen, kill: true }).catch((e) => ctx.log?.('honey', e?.message));
    res.writeHead(401, { 'content-type': 'application/json' });
    res.end('{"error":"unauthorized"}');
    req.resume();
  });
  await new Promise((r) => server.listen(port, host, r));
  const url = `http://${host}:${server.address().port}/internal/admin`;
  return { url, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(() => r()); }) };
}

export async function startHoney(ctx, { dir }) {
  const endpoint = await startHoneyEndpoint(ctx);
  const files = await plantHostDecoys(ctx, dir, endpoint.url);
  return { honeyUrl: endpoint.url, hostFiles: files, close: endpoint.close };
}
