// Applies netlify/database/migrations/*.sql in order. Netlify applies them on deploy; tests and the dev server use this.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const MIGRATIONS_DIR = fileURLToPath(new URL('../netlify/database/migrations/', import.meta.url));

// Filename order (zero-padded numbers), so a migration merged in later with a lower number still runs before higher ones.
export function migrationFiles(dir = MIGRATIONS_DIR) {
  return readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
}

export async function applyMigrations(pg, dir = MIGRATIONS_DIR) {
  for (const file of migrationFiles(dir)) {
    await pg.exec(readFileSync(join(dir, file), 'utf8'));
  }
}

// An in-memory PGlite with the migrations applied (dev server and tests).
export async function memoryDatabase() {
  const { PGlite } = await import('@electric-sql/pglite');
  const pg = new PGlite();
  await applyMigrations(pg);
  return pg;
}
