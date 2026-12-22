// Migration 0005 (reveal on Genna, 7 January 2027) applied the way production
// applies it: on top of a database already at 0004 that may hold trees. The
// other suites build fresh databases, so only this file covers the upgrade.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, describe, test } from 'node:test';
import pg from 'pg';
import { loadMigrations, runMigrations } from '../../src/db/migrations.js';
import { SUPER_URL, TEST_CLOCK_SQL } from '../helpers/db.js';

const ZONES = {
  'Pacific/Kiritimati': '2027-01-06T10:00:00.000Z', // first midnight on Earth (UTC+14)
  'Africa/Addis_Ababa': '2027-01-06T21:00:00.000Z',
  'America/New_York': '2027-01-07T05:00:00.000Z',
  'Pacific/Midway': '2027-01-07T11:00:00.000Z', // last allowed zone (UTC-11)
};
const dropped = [];
after(async () => {
  const a = new pg.Client({ connectionString: SUPER_URL });
  await a.connect();
  for (const name of dropped) await a.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await a.end();
});

/** A throwaway database migrated to 0004 only, as production was before 0005. */
async function databaseAt0004() {
  const name = `utt_t_${randomBytes(6).toString('hex')}`;
  const a = new pg.Client({ connectionString: SUPER_URL });
  await a.connect();
  await a.query(`CREATE DATABASE ${name}`);
  await a.end();
  dropped.push(name);
  const u = new URL(SUPER_URL);
  u.pathname = `/${name}`;
  const su = new pg.Client({ connectionString: u.toString() });
  await su.connect();
  await su.query(`CREATE SCHEMA utt_migrations;
    CREATE TABLE utt_migrations.applied (version text PRIMARY KEY, file text NOT NULL, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now());`);
  for (const m of (await loadMigrations()).filter((x) => x.version < '0005')) {
    await su.query('BEGIN');
    await su.query(m.sql);
    await su.query('INSERT INTO utt_migrations.applied (version, file, checksum) VALUES ($1, $2, $3)', [m.version, m.file, m.checksum]);
    await su.query('COMMIT');
  }
  return su;
}

const addTrees = (su) => su.query(
  `INSERT INTO utt.trees (slug, display_name, theme, background, owner_key_hash, owner_timezone, reveal_at)
   SELECT lpad(i::text, 12, 'a'), 'Tree ' || i, 'classic', 'forest', sha256(('key' || i)::bytea), tz, now()
   FROM unnest($1::text[]) WITH ORDINALITY AS z(tz, i)`, [Object.keys(ZONES)]);
const reveals = async (su) => Object.fromEntries((await su.query('SELECT owner_timezone, reveal_at FROM utt.trees')).rows.map((r) => [r.owner_timezone, r.reveal_at.toISOString()]));
const ledger = async (su) => (await su.query('SELECT version FROM utt_migrations.applied ORDER BY version')).rows.map((r) => r.version);
const checkDef = async (su) => (await su.query("SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname = 'trees_reveal_at_check'")).rows[0].d;

describe('migration 0005: Genna reveal, applied on top of 0004', () => {
  test('existing trees move to local midnight on 7 January 2027, and new trees get it too', async () => {
    const su = await databaseAt0004();
    try {
      await addTrees(su);
      const before = await reveals(su);
      assert.equal(before['Africa/Addis_Ababa'], '2026-12-24T21:00:00.000Z', 'set up on the old date');

      assert.deepEqual(await runMigrations(su), ['0005_genna_reveal.sql']);
      assert.deepEqual(await reveals(su), ZONES);
      assert.deepEqual(await ledger(su), ['0001', '0002', '0003', '0004', '0005']);
      assert.match(await checkDef(su), /2027-01-06 10:00:00\+00.*2027-01-07 12:00:00\+00/);
      const [trg] = (await su.query("SELECT tgenabled FROM pg_trigger WHERE tgname = 'trees_set_reveal'")).rows;
      assert.equal(trg.tgenabled, 'O', 'the reveal trigger is switched back on');

      await su.query(`INSERT INTO utt.trees (slug, display_name, theme, background, owner_key_hash, owner_timezone, reveal_at)
                      VALUES ('newtreeaaaaa', 'New', 'classic', 'forest', sha256('new'::bytea), 'Africa/Addis_Ababa', now())`);
      const [fresh] = (await su.query("SELECT reveal_at FROM utt.trees WHERE slug = 'newtreeaaaaa'")).rows;
      assert.equal(fresh.reveal_at.toISOString(), '2027-01-06T21:00:00.000Z');
      await su.query("UPDATE utt.trees SET reveal_at = now() WHERE slug = 'newtreeaaaaa'");
      const [kept] = (await su.query("SELECT reveal_at FROM utt.trees WHERE slug = 'newtreeaaaaa'")).rows;
      assert.equal(kept.reveal_at.toISOString(), '2027-01-06T21:00:00.000Z', 'reveal_at is still not writable');
    } finally {
      await su.end();
    }
  });

  test('refuses, and changes nothing, once a gift has been opened', async () => {
    const su = await databaseAt0004();
    try {
      await addTrees(su);
      await su.query(`SET session_replication_role = replica;
        INSERT INTO utt.gifts (tree_id, idempotency_key, message_enc, is_anonymous, category, shape, wrapping_color, ribbon, opened_at)
        SELECT id, gen_random_uuid(), decode(repeat('ab', 64), 'hex'), true, 'appreciation', 'square', 'red', 'classic_bow', now()
        FROM utt.trees LIMIT 1;
        SET session_replication_role = DEFAULT;`);
      await assert.rejects(runMigrations(su), /refusing to move the reveal date/);
      assert.deepEqual(await ledger(su), ['0001', '0002', '0003', '0004']);
      assert.equal((await reveals(su))['Africa/Addis_Ababa'], '2026-12-24T21:00:00.000Z');
      assert.match(await checkDef(su), /2026-12-24 10:00:00\+00/);
    } finally {
      await su.end();
    }
  });

  test('refuses once any tree has reached its reveal on the old date', async () => {
    const su = await databaseAt0004();
    try {
      await addTrees(su);
      await su.query(TEST_CLOCK_SQL);
      await su.query("UPDATE utt_test.clock SET fake_now = '2026-12-24T10:00:00Z'"); // Kiritimati's old reveal
      await assert.rejects(runMigrations(su), /refusing to move the reveal date/);
      assert.deepEqual(await ledger(su), ['0001', '0002', '0003', '0004']);
    } finally {
      await su.end();
    }
  });
});
