import { readFile } from 'node:fs/promises';
import pg from 'pg';

export function createPool(connectionString) {
  const pool = new pg.Pool({ connectionString, connectionTimeoutMillis: 5000 });
  pool.on('error', (error) => console.error('PostgreSQL pool error', error.code));
  return pool;
}

export async function transaction(pool, run) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await run(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export function migrate(pool) {
  return transaction(pool, async (db) => {
    await db.query('SELECT pg_advisory_xact_lock(507198)');
    await db.query('CREATE TABLE IF NOT EXISTS schema_migrations (version integer PRIMARY KEY)');
    const migrations = [[1, '001_initial.sql'], [2, '002_display_name.sql']];
    for (const [version, filename] of migrations) {
      const { rowCount } = await db.query('SELECT 1 FROM schema_migrations WHERE version = $1', [version]);
      if (rowCount) continue;
      const sql = await readFile(new URL('../migrations/' + filename, import.meta.url), 'utf8');
      await db.query(sql);
      await db.query('INSERT INTO schema_migrations VALUES ($1)', [version]);
    }
  });
}
