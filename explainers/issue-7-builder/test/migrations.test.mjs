// Migrations run in filename order, and 20261208000004_job_seq applies whether or not a 003 (another branch's) is present.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { applyMigrations, migrationFiles, MIGRATIONS_DIR } from '../lib/migrate.mjs';

function copyMigrations({ with003 }) {
  const dir = mkdtempSync(join(tmpdir(), 'i7-mig-'));
  for (const f of migrationFiles()) copyFileSync(join(MIGRATIONS_DIR, f), join(dir, f));
  if (with003) writeFileSync(join(dir, '20261208000003_stages.sql'), 'CREATE TABLE stage_probe (id int PRIMARY KEY);\nALTER TABLE jobs ADD COLUMN stage_probe text;\n');
  return dir;
}

test('the runner sorts by filename and 20261208000004_job_seq is in the list', () => {
  const files = migrationFiles();
  assert.deepEqual(files, [...files].sort());
  assert.ok(files.includes('20261208000004_job_seq.sql'));
  assert.ok(!files.includes('003_job_seq.sql'));
  const withProbe = migrationFiles(copyMigrations({ with003: true }));
  assert.ok(withProbe.indexOf('20261208000003_stages.sql') >= 0 && withProbe.indexOf('20261208000003_stages.sql') < withProbe.indexOf('20261208000004_job_seq.sql'), '003 runs before 004');
});

for (const with003 of [false, true]) {
  test(`20261208000004_job_seq applies ${with003 ? 'after a 003' : 'with no 003'}`, async () => {
    const pg = new PGlite();
    try {
      await applyMigrations(pg, copyMigrations({ with003 }));
      const cols = await pg.query("SELECT column_name FROM information_schema.columns WHERE table_name = 'jobs' AND column_name IN ('seq', 'stage_probe')");
      assert.deepEqual(cols.rows.map((r) => r.column_name).sort(), with003 ? ['seq', 'stage_probe'] : ['seq']);
    } finally { await pg.close(); }
  });
}
