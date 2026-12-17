// Throwaway test databases. Each test file gets its own database, created from
// TEST_DATABASE_URL (a superuser connection to a disposable cluster), migrated,
// and given a controllable clock. Never point TEST_DATABASE_URL at real data.
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { runMigrations } from '../../src/db/migrations.js';

export const SUPER_URL = process.env.TEST_DATABASE_URL ?? 'postgres://postgres@127.0.0.1:55432/postgres';
const APP_PASSWORD = 'utt_app_test_only';

function withDb(url, db) {
  const u = new URL(url);
  u.pathname = `/${db}`;
  return u.toString();
}

/** Replaces utt.app_now() with a clock tests can move. Test databases only. */
export const TEST_CLOCK_SQL = `
  CREATE SCHEMA utt_test;
  CREATE TABLE utt_test.clock (fake_now timestamptz);
  INSERT INTO utt_test.clock VALUES (NULL);
  CREATE OR REPLACE FUNCTION utt.app_now() RETURNS timestamptz
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS
    $$ SELECT coalesce((SELECT fake_now FROM utt_test.clock LIMIT 1), now()) $$;
`;

/**
 * @param {{ clock?: boolean, mutate?: string }} [opts]
 */
export async function createTestDb(opts = {}) {
  const name = `utt_t_${randomBytes(6).toString('hex')}`;
  const admin = new pg.Client({ connectionString: SUPER_URL });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();

  const superUrl = withDb(SUPER_URL, name);
  const su = new pg.Client({ connectionString: superUrl });
  await su.connect();
  await runMigrations(su);
  await su.query(`ALTER ROLE utt_app LOGIN PASSWORD '${APP_PASSWORD}'`);
  if (opts.clock !== false) await su.query(TEST_CLOCK_SQL);
  if (opts.mutate) await su.query(opts.mutate);

  const appUrlObj = new URL(superUrl);
  appUrlObj.username = 'utt_app';
  appUrlObj.password = APP_PASSWORD;
  const appUrl = appUrlObj.toString();

  return {
    name,
    superUrl,
    appUrl,
    /** superuser client for assertions on stored data */
    su,
    /** @param {string|Date|null} when */
    async setNow(when) {
      await su.query('UPDATE utt_test.clock SET fake_now = $1', [when === null ? null : new Date(when)]);
    },
    async drop() {
      await su.end().catch(() => {});
      const a = new pg.Client({ connectionString: SUPER_URL });
      await a.connect();
      await a.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await a.end();
    },
  };
}

/** A client connected as the least-privilege application role. */
export async function appClient(db) {
  const c = new pg.Client({ connectionString: db.appUrl });
  await c.connect();
  return c;
}
