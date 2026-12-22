// Database rules, tested as the least-privilege app role against a real
// throwaway PostgreSQL. Extends the Phase 1 design checks (C01-C25) to the
// real migration and the Phase 2 owner functions, plus mutation checks that
// prove these tests fail when a rule is removed.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { appClient, createTestDb } from '../helpers/db.js';

const h = (s) => createHash('sha256').update(s).digest();
const bytes = (n, fill) => Buffer.alloc(n, fill);

async function expectPgError(promise, code) {
  await assert.rejects(promise, (err) => {
    assert.equal(err.code, code, `expected SQLSTATE ${code}, got ${err.code}: ${err.message}`);
    return true;
  });
}

async function insertTree(c, { slug, tz = 'Africa/Addis_Ababa', keyHash = randomBytes(32), name = 'Abebe' }) {
  const { rows } = await c.query(
    `INSERT INTO utt.trees (slug, display_name, theme, background, owner_key_hash, owner_timezone)
     VALUES ($1, $2, 'classic', 'forest', $3, $4) RETURNING id, reveal_at`,
    [slug, name, keyHash, tz],
  );
  return rows[0];
}

async function insertGift(c, treeId, { anonymous = true, name = null, key = randomUUID(), hash = randomBytes(32) } = {}) {
  return c.query(
    `INSERT INTO utt.gifts (tree_id, idempotency_key, message_enc, sender_name_enc, is_anonymous,
                            category, shape, wrapping_color, ribbon, request_hash)
     VALUES ($1, $2, $3, $4, $5, 'wish', 'round', 'gold', 'curly', $6)
     ON CONFLICT (tree_id, idempotency_key) DO NOTHING RETURNING id`,
    [treeId, key, bytes(40, 0xab), name, anonymous, hash],
  );
}

describe('database rules (migration 0001, as utt_app)', () => {
  let db, app, treeA, treeB;
  const tokA = h('session-a');
  const tokB = h('session-b');
  const keyA = h('recovery-key-a');

  before(async () => {
    db = await createTestDb();
    await db.setNow('2026-12-30T12:00:00Z');
    app = await appClient(db);
    treeA = await insertTree(app, { slug: 'aaaaaaaaaaaa', keyHash: keyA });
    treeB = await insertTree(app, { slug: 'bbbbbbbbbbbb', tz: 'America/New_York', name: 'Sara' });
    await app.query('INSERT INTO utt.owner_sessions (tree_id, token_hash, expires_at) VALUES ($1,$2,$3),($4,$5,$3)', [
      treeA.id, tokA, '2027-02-14T00:00:00Z', treeB.id, tokB,
    ]);
  });
  after(async () => {
    await app?.end();
    await db?.drop();
  });

  test('C01 every allowlisted zone yields a reveal inside the CHECK bounds', async () => {
    const { rows } = await db.su.query(`
      SELECT count(*)::int AS n,
             bool_and(make_timestamptz(2027,1,7,0,0,0,name) BETWEEN '2027-01-06 10:00+00' AND '2027-01-07 12:00+00') AS ok
      FROM utt.allowed_timezones`);
    assert.ok(rows[0].n > 400);
    assert.equal(rows[0].ok, true);
  });

  test('C02 POSIX and abbreviation strings are not allowlisted', async () => {
    const { rows } = await app.query(
      `SELECT name FROM utt.allowed_timezones WHERE name = ANY($1)`,
      [['XXX-20', 'UTC+12', 'EST', 'Etc/GMT+12', '<+15>-15']],
    );
    assert.deepEqual(rows, []);
  });

  test('C03/C04 reveal_at is midnight on 7 Jan (Genna) in the owner timezone', async () => {
    assert.equal(treeA.reveal_at.toISOString(), '2027-01-06T21:00:00.000Z');
    assert.equal(treeB.reveal_at.toISOString(), '2027-01-07T05:00:00.000Z');
  });

  test('C05 a POSIX timezone is rejected on insert', async () => {
    await expectPgError(insertTree(app, { slug: 'cccccccccccc', tz: 'XXX-20' }), '22023');
  });

  test('C06 the app role cannot write reveal_at (insert or update)', async () => {
    await expectPgError(
      app.query(`INSERT INTO utt.trees (slug, display_name, theme, background, owner_key_hash, owner_timezone, reveal_at)
                 VALUES ('dddddddddddd','X','classic','forest',$1,'UTC','2026-12-30')`, [randomBytes(32)]),
      '42501',
    );
    await expectPgError(app.query(`UPDATE utt.trees SET reveal_at = now()`), '42501');
  });

  test('C07 the app role cannot read owner_key_hash or key_confirmed_at', async () => {
    await expectPgError(app.query('SELECT owner_key_hash FROM utt.trees'), '42501');
    await expectPgError(app.query('SELECT key_confirmed_at FROM utt.trees'), '42501');
  });

  test('the app role cannot UPDATE or DELETE trees or gifts directly', async () => {
    await expectPgError(app.query(`UPDATE utt.trees SET display_name = 'x'`), '42501');
    await expectPgError(app.query('DELETE FROM utt.trees'), '42501');
    await expectPgError(app.query(`UPDATE utt.gifts SET status = 'ok'`), '42501');
    await expectPgError(app.query('DELETE FROM utt.gifts'), '42501');
  });

  test('the app role cannot read or modify sessions or rate limits directly', async () => {
    await expectPgError(app.query('SELECT token_hash FROM utt.owner_sessions'), '42501');
    await expectPgError(app.query('UPDATE utt.owner_sessions SET revoked_at = now()'), '42501');
    await expectPgError(app.query('SELECT * FROM utt.rate_limits'), '42501');
  });

  test('C08 an anonymous gift can never carry a sender name; a signed one must', async () => {
    await expectPgError(insertGift(app, treeA.id, { anonymous: true, name: bytes(40, 1) }), '23514');
    await expectPgError(insertGift(app, treeA.id, { anonymous: false, name: null }), '23514');
  });

  test('C09 the same idempotency key stores one gift', async () => {
    const key = randomUUID();
    const first = await insertGift(app, treeA.id, { key });
    const retry = await insertGift(app, treeA.id, { key });
    assert.equal(first.rowCount, 1);
    assert.equal(retry.rowCount, 0);
    const { rows } = await db.su.query('SELECT count(*)::int AS n FROM utt.gifts WHERE idempotency_key = $1', [key]);
    assert.equal(rows[0].n, 1);
  });

  test('C10-C12 the app role cannot read message, sender, anonymity or category', async () => {
    for (const col of ['message_enc', 'sender_name_enc', 'is_anonymous', 'category', 'abuse_ref', 'opened_at', 'content_hash']) {
      await expectPgError(app.query(`SELECT ${col} FROM utt.gifts`), '42501');
    }
  });

  test('C13 the timezone locks once gifts exist', async () => {
    const ok = await app.query(
      `SELECT utt.owner_update_tree($1,'Abebe',NULL,'classic','forest','warm','classic','star','gentle','ribbons','Pacific/Kiritimati') AS r`,
      [tokA],
    ).catch((e) => e);
    assert.equal(ok.code, '55000');
  });

  test('owner_update_tree changes only the session tree, and validates enums', async () => {
    const r = await app.query(
      `SELECT utt.owner_update_tree($1,'Sara B','Merry!','fantasy','village','twinkle','gold','angel','flurry','sparkles','Europe/London') AS r`,
      [tokB],
    );
    assert.equal(r.rows[0].r, true);
    const { rows } = await app.query(`SELECT display_name, theme, owner_timezone, reveal_at FROM utt.trees WHERE id = $1`, [treeB.id]);
    assert.deepEqual(
      { ...rows[0], reveal_at: rows[0].reveal_at.toISOString() },
      { display_name: 'Sara B', theme: 'fantasy', owner_timezone: 'Europe/London', reveal_at: '2027-01-07T00:00:00.000Z' },
    );
    const a = await app.query(`SELECT display_name FROM utt.trees WHERE id = $1`, [treeA.id]);
    assert.equal(a.rows[0].display_name, 'Abebe');
    await expectPgError(
      app.query(`SELECT utt.owner_update_tree($1,'Sara','x','neon','village','warm','gold','angel','none','plain','Europe/London')`, [tokB]),
      '23514',
    );
    const unknown = await app.query(
      `SELECT utt.owner_update_tree($1,'Hacker',NULL,'classic','forest','warm','classic','star','gentle','ribbons','UTC') AS r`,
      [h('nobody')],
    );
    assert.equal(unknown.rows[0].r, false);
  });

  test('owner_session resolves only valid sessions', async () => {
    const ok = await app.query('SELECT * FROM utt.owner_session($1)', [tokA]);
    assert.equal(ok.rows.length, 1);
    assert.equal(ok.rows[0].tree_id, treeA.id);
    assert.equal(ok.rows[0].slug, 'aaaaaaaaaaaa');
    const bad = await app.query('SELECT * FROM utt.owner_session($1)', [h('nope')]);
    assert.equal(bad.rows.length, 0);
  });

  test('session expiry is capped at 60 days', async () => {
    const tok = h('long-session');
    await app.query('INSERT INTO utt.owner_sessions (tree_id, token_hash, expires_at) VALUES ($1,$2,$3)', [treeA.id, tok, '2030-01-01']);
    const { rows } = await db.su.query('SELECT expires_at FROM utt.owner_sessions WHERE token_hash = $1', [tok]);
    assert.equal(rows[0].expires_at.toISOString(), '2027-02-28T12:00:00.000Z');
  });

  test('C14 sealed: nothing comes out on 17 Dec', async () => {
    const { rows } = await app.query('SELECT * FROM utt.owner_open_gifts($1, 50, 0)', [tokA]);
    assert.equal(rows.length, 0);
  });

  test('C15/C16 sealed one second before Addis midnight, and gifts still accepted', async () => {
    await db.setNow('2027-01-06T20:59:59Z');
    const { rows } = await app.query('SELECT * FROM utt.owner_open_gifts($1, 50, 0)', [tokA]);
    assert.equal(rows.length, 0);
    const ins = await insertGift(app, treeA.id, { anonymous: false, name: bytes(40, 2) });
    assert.equal(ins.rowCount, 1);
  });

  test('C17-C20 opens at Addis midnight, own tree only, anonymous gifts have no sender', async () => {
    await db.setNow('2027-01-06T21:00:00Z');
    const a = await app.query('SELECT * FROM utt.owner_open_gifts($1, 50, 0)', [tokA]);
    const { rows: count } = await db.su.query(`SELECT count(*)::int AS n FROM utt.gifts WHERE tree_id = $1`, [treeA.id]);
    assert.equal(a.rows.length, count[0].n);
    for (const g of a.rows) if (g.is_anonymous) assert.equal(g.sender_name_enc, null);
    const b = await app.query('SELECT * FROM utt.owner_open_gifts($1, 50, 0)', [tokB]);
    assert.equal(b.rows.length, 0);
    const none = await app.query('SELECT * FROM utt.owner_open_gifts($1, 50, 0)', [h('stranger')]);
    assert.equal(none.rows.length, 0);
  });

  test('C21 gifts are refused from the reveal moment', async () => {
    await expectPgError(insertGift(app, treeA.id), '55000');
  });

  test('suspended trees refuse gifts', async () => {
    await db.setNow('2026-12-30T12:00:00Z');
    await db.su.query(`UPDATE utt.trees SET status = 'suspended' WHERE id = $1`, [treeB.id]);
    await expectPgError(insertGift(app, treeB.id), '55000');
    await db.su.query(`UPDATE utt.trees SET status = 'active' WHERE id = $1`, [treeB.id]);
  });

  test('C22 sign-out revokes the session', async () => {
    const tok = h('to-sign-out');
    await app.query('INSERT INTO utt.owner_sessions (tree_id, token_hash, expires_at) VALUES ($1,$2,$3)', [treeA.id, tok, '2027-01-14']);
    assert.equal((await app.query('SELECT utt.owner_sign_out($1) AS r', [tok])).rows[0].r, true);
    assert.equal((await app.query('SELECT * FROM utt.owner_session($1)', [tok])).rows.length, 0);
  });

  test('C23/C24 recovery: correct key hash starts a session, wrong one does not', async () => {
    const tok = h('recovered');
    const ok = await app.query('SELECT utt.owner_recover($1,$2,$3) AS t', [keyA, tok, '2027-01-14']);
    assert.equal(ok.rows[0].t, treeA.id);
    const bad = await app.query('SELECT utt.owner_recover($1,$2,$3) AS t', [h('wrong'), h('x'), '2027-01-14']);
    assert.equal(bad.rows[0].t, null);
  });

  test('key rotation: old key stops working, other sessions are revoked, caller stays', async () => {
    const other = h('other-device');
    await app.query('INSERT INTO utt.owner_sessions (tree_id, token_hash, expires_at) VALUES ($1,$2,$3)', [treeA.id, other, '2027-01-14']);
    const newKey = h('recovery-key-a-2');
    // migration 0002: rotation goes through owner_replace_key (the old function is no longer granted)
    await expectPgError(app.query('SELECT utt.owner_rotate_key($1,$2) AS r', [tokA, newKey]), '42501');
    assert.equal((await app.query('SELECT utt.owner_replace_key($1,$2,NULL) AS r', [tokA, newKey])).rows[0].r, 'ok');
    assert.equal((await app.query('SELECT utt.owner_recover($1,$2,$3) AS t', [keyA, h('y'), '2027-01-14'])).rows[0].t, null);
    assert.equal((await app.query('SELECT * FROM utt.owner_session($1)', [other])).rows.length, 0);
    assert.equal((await app.query('SELECT * FROM utt.owner_session($1)', [tokA])).rows.length, 1);
    assert.equal((await app.query('SELECT utt.owner_recover($1,$2,$3) AS t', [newKey, h('z'), '2027-01-14'])).rows[0].t, treeA.id);
  });

  test('confirm key saved flips only the session tree', async () => {
    assert.equal((await app.query('SELECT utt.owner_confirm_key_saved($1) AS r', [tokB])).rows[0].r, true);
    const { rows } = await db.su.query('SELECT slug, key_confirmed_at IS NOT NULL AS c FROM utt.trees ORDER BY slug');
    assert.deepEqual(rows.map((r) => [r.slug, r.c]), [['aaaaaaaaaaaa', false], ['bbbbbbbbbbbb', true]]);
  });

  test('C25 rate limits: counted and peeked windows, batched (apply_rate_limits)', async () => {
    const hits = async (keys, inc) => (await app.query('SELECT limit_key, hits FROM utt.apply_rate_limits($1, $2, $3)',
      [keys, keys.map(() => 600), inc])).rows.map((r) => [r.limit_key, r.hits]);
    assert.deepEqual(await hits(['t:k'], [true]), [['t:k', 1]]);
    assert.deepEqual(await hits(['t:k'], [true]), [['t:k', 2]]);
    assert.deepEqual(await hits(['t:k', 't:a'], [false, false]), [['t:k', 2], ['t:a', 0]], 'peeking counts nothing');
    assert.deepEqual(await hits(['t:a', 't:k'], [true, true]), [['t:a', 1], ['t:k', 3]]);
    await expectPgError(app.query('SELECT * FROM utt.apply_rate_limits($1,$2,$3)', [['x'], [0], [true]]), '22023');
    // the Phase 2 functions are no longer granted to the app role
    await expectPgError(app.query(`SELECT * FROM utt.consume_rate_limit('t:k', 2, 600)`), '42501');
  });

  test('delete tree cascades to gifts and sessions; only via the session', async () => {
    assert.equal((await app.query('SELECT utt.owner_delete_tree($1) AS r', [h('nobody')])).rows[0].r, false);
    assert.equal((await app.query('SELECT utt.owner_delete_tree($1) AS r', [tokA])).rows[0].r, true);
    const { rows } = await db.su.query(
      `SELECT (SELECT count(*) FROM utt.trees WHERE id = $1)::int AS t,
              (SELECT count(*) FROM utt.gifts WHERE tree_id = $1)::int AS g,
              (SELECT count(*) FROM utt.owner_sessions WHERE tree_id = $1)::int AS s`,
      [treeA.id],
    );
    assert.deepEqual(rows[0], { t: 0, g: 0, s: 0 });
    const b = await db.su.query('SELECT count(*)::int AS n FROM utt.trees WHERE id = $1', [treeB.id]);
    assert.equal(b.rows[0].n, 1);
  });

  test('Supabase-style API roles get nothing (simulated anon role)', async () => {
    await db.su.query(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon_sim') THEN CREATE ROLE anon_sim; END IF; END $$;`);
    const { rows } = await db.su.query(`
      SELECT has_schema_privilege('anon_sim', 'utt', 'USAGE') AS usage,
             has_table_privilege('anon_sim', 'utt.gifts', 'SELECT') AS gifts,
             has_function_privilege('anon_sim', 'utt.owner_open_gifts(bytea,integer,integer)', 'EXECUTE') AS fn`);
    assert.deepEqual(rows[0], { usage: false, gifts: false, fn: false });
    // No function in utt is executable by PUBLIC.
    const pub = await db.su.query(`
      SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'utt' AND has_function_privilege('anon_sim', p.oid, 'EXECUTE')`);
    assert.deepEqual(pub.rows, []);
  });
});

describe('mutation checks: the tests above fail when a rule is removed', () => {
  async function withMutation(sql, fn) {
    const db = await createTestDb({ mutate: sql });
    const app = await appClient(db);
    try {
      await db.setNow('2026-12-30T12:00:00Z');
      await fn(db, app);
    } finally {
      await app.end();
      await db.drop();
    }
  }

  test('M1 granting message_enc to the app role makes it readable', async () => {
    await withMutation('GRANT SELECT (message_enc) ON utt.gifts TO utt_app', async (_db, app) => {
      await app.query('SELECT message_enc FROM utt.gifts'); // would be 42501 without the mutation
    });
  });

  test('M2 removing the timezone allowlist check lets XXX-20 through (caught by CHECK bounds)', async () => {
    await withMutation(
      `CREATE OR REPLACE FUNCTION utt.trees_set_reveal() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN NEW.reveal_at := make_timestamptz(2027,1,7,0,0,0,NEW.owner_timezone); RETURN NEW; END $$;`,
      async (_db, app) => {
        // Without the allowlist, the CHECK constraint is the remaining defence: 23514 instead of 22023.
        await expectPgError(insertTree(app, { slug: 'eeeeeeeeeeee', tz: 'XXX-20' }), '23514');
      },
    );
  });

  test('M3 dropping the anonymity CHECK lets a named anonymous gift in', async () => {
    await withMutation('ALTER TABLE utt.gifts DROP CONSTRAINT gifts_anonymity', async (_db, app) => {
      const t = await insertTree(app, { slug: 'ffffffffffff' });
      const r = await insertGift(app, t.id, { anonymous: true, name: bytes(40, 1) });
      assert.equal(r.rowCount, 1);
    });
  });

  test('M4 removing the reveal condition lets sealed gifts out early', async () => {
    await withMutation(
      `CREATE OR REPLACE FUNCTION utt.owner_open_gifts(p_token_hash bytea, p_limit integer, p_offset integer)
       RETURNS TABLE (id uuid, message_enc bytea, sender_name_enc bytea, is_anonymous boolean, category text,
                      shape text, wrapping_color text, ribbon text, pattern text, opened_at timestamptz)
       LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, utt AS $$
         SELECT g.id, g.message_enc, g.sender_name_enc, g.is_anonymous, g.category, g.shape, g.wrapping_color,
                g.ribbon, g.pattern, g.opened_at
         FROM utt.owner_sessions s JOIN utt.gifts g ON g.tree_id = s.tree_id
         WHERE s.token_hash = p_token_hash $$;`,
      async (_db, app) => {
        const t = await insertTree(app, { slug: 'gggggggggggg' });
        const tok = h('m4');
        await app.query('INSERT INTO utt.owner_sessions (tree_id, token_hash, expires_at) VALUES ($1,$2,$3)', [t.id, tok, '2027-01-14']);
        await insertGift(app, t.id);
        const { rows } = await app.query('SELECT * FROM utt.owner_open_gifts($1, 50, 0)', [tok]);
        assert.equal(rows.length, 1); // C14 would fail
      },
    );
  });
});
