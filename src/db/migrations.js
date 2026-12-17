// Forward-only, checksummed SQL migrations.
// Applied files are recorded in utt_migrations.applied (a private schema that
// is never exposed). A changed file that was already applied stops the run.
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MIGRATIONS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../db/migrations');

/** @returns {Promise<{version: string, file: string, sql: string, checksum: string}[]>} */
export async function loadMigrations(dir = MIGRATIONS_DIR) {
  const files = (await readdir(dir)).filter((f) => /^\d{4}_[a-z0-9_]+\.sql$/.test(f)).sort();
  return Promise.all(
    files.map(async (file) => {
      const sql = await readFile(path.join(dir, file), 'utf8');
      return { version: file.slice(0, 4), file, sql, checksum: createHash('sha256').update(sql).digest('hex') };
    }),
  );
}

/**
 * @param {import('pg').Client} client connected as the migration owner
 * @param {{ dryRun?: boolean, log?: (msg: string) => void }} [opts]
 */
export async function runMigrations(client, opts = {}) {
  // One run at a time (finding P3-11): a second runner waits here, then finds
  // nothing pending. Session-level lock, released in finally.
  await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK]);
  try {
    return await runLocked(client, opts);
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK]).catch(() => {});
  }
}

/** Arbitrary constant identifying the migration lock. */
const MIGRATION_LOCK = 7_272_025;

/** @param {import('pg').Client} client @param {{ dryRun?: boolean, log?: (msg: string) => void }} opts */
async function runLocked(client, opts) {
  const log = opts.log ?? (() => {});
  await client.query(`
    CREATE SCHEMA IF NOT EXISTS utt_migrations;
    REVOKE ALL ON SCHEMA utt_migrations FROM PUBLIC;
    CREATE TABLE IF NOT EXISTS utt_migrations.applied (
      version    text PRIMARY KEY,
      file       text NOT NULL,
      checksum   text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    );`);
  const { rows } = await client.query('SELECT version, file, checksum FROM utt_migrations.applied');
  const applied = new Map(rows.map((r) => [r.version, r]));
  const migrations = await loadMigrations();
  const pending = [];
  for (const m of migrations) {
    const done = applied.get(m.version);
    if (done) {
      if (done.checksum !== m.checksum) {
        throw new Error(`Migration ${m.file} was changed after it was applied (checksum mismatch). Write a new migration instead.`);
      }
      continue;
    }
    pending.push(m);
  }
  if (opts.dryRun) {
    for (const m of pending) log(`pending: ${m.file}`);
    return pending.map((m) => m.file);
  }
  for (const m of pending) {
    await client.query('BEGIN');
    try {
      await client.query("SET LOCAL lock_timeout = '5s'");
      await client.query(m.sql);
      await client.query('INSERT INTO utt_migrations.applied (version, file, checksum) VALUES ($1, $2, $3)', [
        m.version,
        m.file,
        m.checksum,
      ]);
      await client.query('COMMIT');
      log(`applied: ${m.file}`);
    } catch (err) {
      await client.query('ROLLBACK');
      throw new Error(`Migration ${m.file} failed and was rolled back: ${err instanceof Error ? err.message : err}`);
    }
  }
  return pending.map((m) => m.file);
}
