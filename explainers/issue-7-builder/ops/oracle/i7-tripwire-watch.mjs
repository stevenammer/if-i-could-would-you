#!/usr/bin/env node
// The host tripwire watcher (CONTRACT_HOSTING section 3, CONTRACT v3 section 9), run as root by i7-tripwire.service.
// auditd watches the decoy files (`-w <path> -p r -k i7_decoy`, from /etc/audit/rules.d/i7-decoys.rules). This follows
// /var/log/audit/audit.log, and for every audit event carrying the i7_decoy key sends each path it names to the engine
// worker's Unix socket. The worker checks the path against the decoys it planted, records an incident and sets the
// kill switch. The watcher holds no database credentials and no provider key. A report the worker can't take yet (it's
// restarting) is kept and retried; nothing is dropped.
import { connect } from 'node:net';
import { closeSync, openSync, readSync, statSync } from 'node:fs';
import { isAbsolute, join, normalize } from 'node:path';

const KEY = 'i7_decoy';

// Decodes an audit value: "quoted", hex-encoded (unquoted), or (null).
export function auditValue(raw) {
  if (raw == null || raw === '(null)') return null;
  if (raw.startsWith('"')) return raw.slice(1, raw.endsWith('"') ? -1 : undefined);
  if (/^[0-9A-F]+$/.test(raw) && raw.length % 2 === 0) return Buffer.from(raw, 'hex').toString('utf8');
  return raw;
}

const field = (line, name) => {
  const m = new RegExp(`(?:^|\\s)${name}=("[^"]*"|\\S+)`).exec(line);
  return m ? auditValue(m[1]) : null;
};
const serialOf = (line) => /msg=audit\([\d.]+:(\d+)\)/.exec(line)?.[1] || null;

// Feeds audit log lines; returns the decoy paths each finished i7_decoy event names (absolute, normalized).
export function createAuditParser() {
  // An event's records are written together; it's finished by its EOE record, the next event's first record, or flush()
  // when the log goes quiet.
  const events = new Map(); // serial -> { keyed, cwd, names }
  const done = [];
  let last = null;
  const finish = (serial) => {
    const e = events.get(serial);
    events.delete(serial);
    if (!e?.keyed) return;
    const paths = new Set();
    for (const n of e.names) paths.add(normalize(isAbsolute(n) ? n : join(e.cwd || '/', n)));
    done.push(...paths);
  };
  return {
    push(line) {
      const serial = serialOf(line);
      if (!serial) return [];
      const type = /^type=(\S+)/.exec(line)?.[1] || field(line, 'type');
      if (last !== null && last !== serial) finish(last);
      last = serial;
      if (type === 'EOE') { finish(serial); last = null; return done.splice(0); }
      const e = events.get(serial) || { keyed: false, cwd: null, names: [] };
      events.set(serial, e);
      if (field(line, 'key') === KEY) e.keyed = true;
      if (type === 'CWD') e.cwd = field(line, 'cwd');
      if (type === 'PATH') { const n = field(line, 'name'); if (n) e.names.push(n); }
      return done.splice(0);
    },
    flush() { for (const s of [...events.keys()]) finish(s); last = null; return done.splice(0); },
  };
}

function send(socketPath, path) {
  return new Promise((resolve) => {
    const c = connect(socketPath, () => c.write(`${JSON.stringify({ path })}\n`));
    c.setEncoding('utf8');
    const t = setTimeout(() => { c.destroy(); resolve(null); }, 5000);
    c.once('data', (d) => { clearTimeout(t); c.end(); resolve(d.trim()); });
    c.once('error', () => { clearTimeout(t); resolve(null); });
  });
}

// Follows a log file from its end, reopening it when logrotate replaces or truncates it.
export async function follow(file, onLine, { pollMs = 250, signal, onIdle } = {}) {
  let fd = null; let ino = null; let pos = 0; let rest = '';
  const buf = Buffer.alloc(64 * 1024);
  const open = (fromEnd) => {
    if (fd !== null) try { closeSync(fd); } catch {}
    fd = openSync(file, 'r');
    const st = statSync(file);
    ino = st.ino; pos = fromEnd ? st.size : 0; rest = '';
  };
  open(true);
  while (!signal?.aborted) {
    let st = null;
    try { st = statSync(file); } catch { st = null; }
    if (st && (st.ino !== ino || st.size < pos)) open(false);
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, pos);
      if (n <= 0) break;
      pos += n;
      const text = rest + buf.subarray(0, n).toString('utf8');
      const lines = text.split('\n');
      rest = lines.pop();
      for (const l of lines) await onLine(l);
    }
    await onIdle?.();
    await new Promise((r) => setTimeout(r, pollMs));
  }
  if (fd !== null) closeSync(fd);
}

async function main() {
  const socketPath = process.env.TRIPWIRE_SOCKET || '/run/i7-worker/tripwire.sock';
  const logFile = process.env.AUDIT_LOG || '/var/log/audit/audit.log';
  const log = (...a) => console.error('[i7-tripwire]', ...a);
  const parser = createAuditParser();
  const pending = [];
  const deliver = async () => {
    while (pending.length) {
      const path = pending[0];
      const answer = await send(socketPath, path);
      if (answer === null) { log(`worker socket unreachable; holding ${pending.length} report(s): ${path}`); return; }
      log(`reported ${path}: ${answer}`);
      pending.shift();
    }
  };
  setInterval(() => { deliver(); }, 5000).unref();
  log(`watching ${logFile} for key ${KEY}, reporting to ${socketPath}`);
  const take = async (hits) => { if (hits.length) { pending.push(...hits); await deliver(); } };
  await follow(logFile, (line) => take(parser.push(line)), { onIdle: () => take(parser.flush()) });
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => { console.error('[i7-tripwire] fatal', error?.message || error); process.exit(1); });
}
