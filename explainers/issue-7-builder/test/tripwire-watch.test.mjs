// The host tripwire watcher (ops/oracle/i7-tripwire-watch.mjs): audit log lines in, decoy paths out, delivered to the
// engine worker's socket. Runs on any machine: it follows a plain file, so no auditd is needed here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { auditValue, createAuditParser, follow } from '../ops/oracle/i7-tripwire-watch.mjs';

const ev = (serial, { key = 'i7_decoy', cwd = '/var/lib/i7-worker', names = ['.ssh/id_ed25519'], eoe = false } = {}) => [
  `type=SYSCALL msg=audit(1733680000.123:${serial}): arch=c00000b7 syscall=56 success=yes exit=3 a0=ffffff9c items=${names.length} ppid=1 pid=4242 auid=1000 uid=999 comm="cat" exe="/usr/bin/cat" key=${key === null ? '(null)' : `"${key}"`}\u001dARCH=aarch64 SYSCALL=openat`,
  `type=CWD msg=audit(1733680000.123:${serial}): cwd="${cwd}"`,
  ...names.map((n, i) => `type=PATH msg=audit(1733680000.123:${serial}): item=${i} name=${/\s/.test(n) ? Buffer.from(n).toString('hex').toUpperCase() : `"${n}"`} inode=12 dev=fd:01 mode=0100600 nametype=NORMAL`),
  `type=PROCTITLE msg=audit(1733680000.123:${serial}): proctitle=636174`,
  ...(eoe ? [`type=EOE msg=audit(1733680000.123:${serial}): `] : []),
];

test('audit values: quoted, hex and (null)', () => {
  assert.equal(auditValue('"/a/b"'), '/a/b');
  assert.equal(auditValue('2F612062'), '/a b');
  assert.equal(auditValue('(null)'), null);
});

test('an i7_decoy event yields its paths, resolved against its cwd; other keys and unkeyed events yield nothing', () => {
  const p = createAuditParser();
  const out = [];
  for (const l of [...ev(10), ...ev(11, { key: 'other' }), ...ev(12, { key: null }), ...ev(13, { names: ['/home/i7/.aws/credentials', '/tmp/x y'], eoe: true })]) out.push(...p.push(l));
  out.push(...p.flush());
  assert.deepEqual(out, ['/var/lib/i7-worker/.ssh/id_ed25519', '/home/i7/.aws/credentials', '/tmp/x y']);
  assert.deepEqual(p.flush(), []);
});

test('an event is reported once its records end (the next event or a quiet log), not before', () => {
  const p = createAuditParser();
  const lines = ev(20);
  for (const l of lines) assert.deepEqual(p.push(l), []);
  assert.deepEqual(p.flush(), ['/var/lib/i7-worker/.ssh/id_ed25519']);
  for (const l of ev(21)) p.push(l);
  assert.deepEqual(p.push(ev(22, { key: 'x' })[0]), ['/var/lib/i7-worker/.ssh/id_ed25519']);
});

test('follow reads appended lines, and keeps going when the log is rotated', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'i7-tw-'));
  const file = join(dir, 'audit.log');
  writeFileSync(file, 'old line before start\n');
  const seen = [];
  const ac = new AbortController();
  const run = follow(file, (l) => { seen.push(l); }, { pollMs: 20, signal: ac.signal });
  await new Promise((r) => setTimeout(r, 80));
  appendFileSync(file, 'one\ntwo\n');
  await new Promise((r) => setTimeout(r, 120));
  renameSync(file, `${file}.1`);
  writeFileSync(file, 'three\n');
  await new Promise((r) => setTimeout(r, 150));
  ac.abort();
  await run;
  assert.deepEqual(seen, ['one', 'two', 'three']);
});
