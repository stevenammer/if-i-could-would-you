// Copied verbatim from Interview Coach src/db.js (see VENDORED.md). One lazy module-level pool; a transaction is
// pool.connect(), BEGIN, the caller's statements, COMMIT or ROLLBACK, release().
import { getDatabase } from '@netlify/database';

// Netlify Database (the replacement for the discontinued @netlify/neon extension).
// Migrations in netlify/database/migrations are applied by Netlify on deploy.
let pool;
export function productionSql() {
  if (!pool) {
    pool = getDatabase().pool;
    // Added (not in Interview Coach): an idle client whose server went away emits 'error' on the pool, which crashes the
    // process unless something listens. The next query gets a fresh connection.
    pool.on?.('error', (error) => console.error('[i7] db pool:', String(error?.message || error).slice(0, 200)));
  }
  const sql = async (statement, values = []) => (await pool.query(statement, values)).rows;
  sql.transaction = async (work) => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await work(async (statement, values = []) => (await client.query(statement, values)).rows);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  };
  return sql;
}

export function pgliteSql(database) {
  const sql = async (statement, values = []) => (await database.query(statement, values)).rows;
  sql.transaction = (work) => database.transaction((tx) => work(async (statement, values = []) => (await tx.query(statement, values)).rows));
  sql.exec = (text) => database.exec(text); // several statements at once (tests apply ops SQL files with it)
  return sql;
}

// The engine worker's connection (CONTRACT_HOSTING section 2): its own role on the builder's Netlify DB, by URL.
// Same shape as productionSql: sql(statement, values) and sql.transaction(work).
export async function urlSql(url, { max = 4 } = {}) {
  const { default: pg } = await import('pg');
  // TLS as the URL says (sslmode=require on the Netlify DB); a local Postgres URL without sslmode connects plainly.
  const pool = new pg.Pool({ connectionString: url, max });
  pool.on('error', (error) => console.error('[i7-worker] db pool:', String(error?.message || error).slice(0, 200)));
  const sql = async (statement, values = []) => (await pool.query(statement, values)).rows;
  sql.transaction = async (work) => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await work(async (statement, values = []) => (await client.query(statement, values)).rows);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  };
  sql.end = () => pool.end();
  return sql;
}
