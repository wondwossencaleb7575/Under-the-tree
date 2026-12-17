// Migration 0003 (Phase 4): data integrity and the reveal engine, tested in
// the database as the least-privilege app role, on a throwaway PostgreSQL
// with a controllable clock. The superuser connection (db.su) only sets up
// data, inspects what was stored, and plays the "table owner" where a test
// shows that even the owner cannot break a rule.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { appClient, createTestDb } from '../helpers/db.js';

async function expectPgError(promise, code, hint) {
  await assert.rejects(promise, (err) => {
    assert.equal(err.code, code, `expected SQLSTATE ${code}, got ${err.code}: ${err.message}`);
    if (hint) assert.equal(err.hint, hint);
    return true;
  });
}

let slugN = 0;
const nextSlug = () => `r${String(slugN++).padStart(11, '0')}`.replace(/[ilou]/g, '0');

// Reveal instants (local midnight, 25 Dec 2026) for the zones used below.
const ADDIS = '2026-12-24T21:00:00Z'; // UTC+3, no DST
const at = (iso, deltaMs) => new Date(Date.parse(iso) + deltaMs).toISOString();

async function newTree(app, { tz = 'Africa/Addis_Ababa' } = {}) {
  const { rows } = await app.query(
    `INSERT INTO utt.trees (slug, display_name, theme, background, owner_key_hash, owner_timezone)
     VALUES ($1, 'Owner', 'classic', 'forest', $2, $3) RETURNING id, slug, reveal_at`,
    [nextSlug(), randomBytes(32), tz],
  );
  const token = randomBytes(32);
  await app.query('INSERT INTO utt.owner_sessions (tree_id, token_hash, expires_at) VALUES ($1,$2,$3)', [rows[0].id, token, '2027-02-01T00:00:00Z']);
  return { ...rows[0], token };
}

async function newGift(app, treeId, { anonymous = true, key = randomUUID() } = {}) {
  const { rows } = await app.query(
    `INSERT INTO utt.gifts (tree_id, idempotency_key, message_enc, sender_name_enc, is_anonymous, category, shape,
                            wrapping_color, ribbon, request_hash, abuse_ref)
     VALUES ($1, $2, $3, $4, $5, 'wish', 'round', 'gold', 'curly', $6, $7) RETURNING id`,
    [treeId, key, Buffer.alloc(40, 0xab), anonymous ? null : Buffer.alloc(40, 0xcd), anonymous, randomBytes(32), randomBytes(32)],
  );
  return rows[0].id;
}

describe('Phase 4 database rules (migration 0003, as utt_app)', () => {
  /** @type {Awaited<ReturnType<typeof createTestDb>>} */
  let db;
  /** @type {import('pg').Client} */
  let app;
  const one = async (sql, params) => (await app.query(sql, params)).rows[0];
  const rows = async (sql, params) => (await app.query(sql, params)).rows;

  before(async () => {
    db = await createTestDb();
    await db.setNow('2026-12-17T12:00:00Z');
    app = await appClient(db);
  });
  after(async () => {
    await app?.end();
    await db?.drop();
  });

  // ------------------------------------------------------------ integrity
  test('I1 a gift needs a real tree; a gift report must name its own gift\'s tree (even for the table owner)', async () => {
    await db.setNow('2026-12-17T12:00:00Z');
    await expectPgError(newGift(app, randomUUID()), '23503');
    const a = await newTree(app);
    const b = await newTree(app);
    const g = await newGift(app, a.id);
    await expectPgError(db.su.query("INSERT INTO utt.gift_reports (gift_id, tree_id, reason) VALUES ($1, $2, 'spam')", [g, b.id]), '23503');
    await db.su.query("INSERT INTO utt.gift_reports (gift_id, tree_id, reason) VALUES ($1, $2, 'spam')", [g, a.id]);
    // deleting the tree removes its gifts and their reports: nothing is left pointing nowhere
    await db.su.query('DELETE FROM utt.trees WHERE id = $1', [a.id]);
    const orphans = (await db.su.query(`SELECT
        (SELECT count(*) FROM utt.gifts g WHERE NOT EXISTS (SELECT 1 FROM utt.trees t WHERE t.id = g.tree_id))::int AS gifts,
        (SELECT count(*) FROM utt.gift_reports r WHERE NOT EXISTS (SELECT 1 FROM utt.gifts g WHERE g.id = r.gift_id))::int AS reports,
        (SELECT count(*) FROM utt.owner_sessions s WHERE NOT EXISTS (SELECT 1 FROM utt.trees t WHERE t.id = s.tree_id))::int AS sessions`)).rows[0];
    assert.deepEqual(orphans, { gifts: 0, reports: 0, sessions: 0 });
  });

  test('I2 the retired content fingerprint can be neither written nor read by the app; request_hash is 32 bytes', async () => {
    const t = await newTree(app);
    await expectPgError(app.query(
      `INSERT INTO utt.gifts (tree_id, idempotency_key, message_enc, is_anonymous, category, shape, wrapping_color, ribbon, content_hash)
       VALUES ($1, $2, $3, true, 'wish', 'round', 'gold', 'curly', $4)`, [t.id, randomUUID(), Buffer.alloc(40, 1), randomBytes(32)]), '42501');
    await expectPgError(app.query('SELECT content_hash FROM utt.gifts LIMIT 1'), '42501');
    await expectPgError(app.query(
      `INSERT INTO utt.gifts (tree_id, idempotency_key, message_enc, is_anonymous, category, shape, wrapping_color, ribbon, request_hash)
       VALUES ($1, $2, $3, true, 'wish', 'round', 'gold', 'curly', $4)`, [t.id, randomUUID(), Buffer.alloc(40, 1), randomBytes(16)]), '23514');
    // the same idempotency key twice on one tree is one gift; on another tree it is a different gift
    const key = randomUUID();
    await newGift(app, t.id, { key });
    await expectPgError(newGift(app, t.id, { key }), '23505');
    const other = await newTree(app);
    assert.ok(await newGift(app, other.id, { key }));
  });

  test('I3 a new gift cannot arrive already opened, and the opening time is set once, after the reveal only', async () => {
    await db.setNow('2026-12-17T12:00:00Z');
    const t = await newTree(app);
    const g = await newGift(app, t.id);
    await expectPgError(db.su.query(
      `INSERT INTO utt.gifts (tree_id, idempotency_key, message_enc, is_anonymous, category, shape, wrapping_color, ribbon, opened_at)
       VALUES ($1, $2, $3, true, 'wish', 'round', 'gold', 'curly', now())`, [t.id, randomUUID(), Buffer.alloc(40, 1)]), '55000', 'utt:sealed');
    await expectPgError(db.su.query('UPDATE utt.gifts SET opened_at = now() WHERE id = $1', [g]), '55000', 'utt:sealed');
    await db.setNow(ADDIS);
    await db.su.query("UPDATE utt.gifts SET opened_at = '2026-12-25T08:00:00Z' WHERE id = $1", [g]);
    await expectPgError(db.su.query("UPDATE utt.gifts SET opened_at = '2026-12-25T09:00:00Z' WHERE id = $1", [g]), '55000', 'utt:immutable');
    await expectPgError(db.su.query('UPDATE utt.gifts SET opened_at = NULL WHERE id = $1', [g]), '55000', 'utt:immutable');
    // fingerprints may only be cleared, never replaced
    await expectPgError(db.su.query('UPDATE utt.gifts SET request_hash = $2 WHERE id = $1', [g, randomBytes(32)]), '55000', 'utt:immutable');
    await db.su.query('UPDATE utt.gifts SET request_hash = NULL WHERE id = $1', [g]);
    await db.setNow('2026-12-17T12:00:00Z');
  });

  // ------------------------------------------------------------ concurrency
  test('C1 (P4-06) a timezone change waits for a gift in flight, then is refused because the gift exists', async () => {
    await db.setNow('2026-12-17T12:00:00Z');
    const t = await newTree(app);
    const a = await appClient(db);
    try {
      await a.query('BEGIN');
      await newGift(a, t.id);
      let settled = false;
      const change = db.su.query("UPDATE utt.trees SET owner_timezone = 'Pacific/Kiritimati' WHERE id = $1", [t.id])
        .finally(() => { settled = true; });
      await new Promise((r) => setTimeout(r, 400));
      assert.equal(settled, false, 'the change waits for the uncommitted gift');
      await a.query('COMMIT');
      await expectPgError(change, '55000', 'utt:timezone_locked');
      const after = (await db.su.query('SELECT owner_timezone, reveal_at FROM utt.trees WHERE id = $1', [t.id])).rows[0];
      assert.equal(after.owner_timezone, 'Africa/Addis_Ababa');
      assert.equal(after.reveal_at.toISOString(), new Date(ADDIS).toISOString());
    } finally {
      await a.end();
    }
  });

  test('C2 (P4-06) a pause or a deletion during a gift in flight waits for it; nothing is half-stored', async () => {
    const t = await newTree(app);
    const a = await appClient(db);
    try {
      await a.query('BEGIN');
      await newGift(a, t.id);
      const pause = app.query('SELECT utt.owner_set_gifts_paused($1, true) AS ok', [t.token]);
      await new Promise((r) => setTimeout(r, 300));
      await a.query('COMMIT');
      assert.equal((await pause).rows[0].ok, true);
      assert.equal((await db.su.query('SELECT count(*)::int n FROM utt.gifts WHERE tree_id = $1', [t.id])).rows[0].n, 1, 'the gift that was on its way is kept');
      await expectPgError(newGift(app, t.id), '55000', 'utt:paused');

      const d = await newTree(app);
      await a.query('BEGIN');
      await newGift(a, d.id);
      const del = app.query('SELECT utt.owner_delete_tree($1) AS ok', [d.token]);
      await new Promise((r) => setTimeout(r, 300));
      await a.query('COMMIT');
      assert.equal((await del).rows[0].ok, true);
      assert.equal((await db.su.query('SELECT count(*)::int n FROM utt.gifts WHERE tree_id = $1', [d.id])).rows[0].n, 0, 'deleted with its tree');
      await expectPgError(newGift(app, d.id), '23503');
    } finally {
      await a.end();
    }
  });

  test('C3 many gifts at once on one tree: all stored, none blocks another', async () => {
    const t = await newTree(app);
    const clients = await Promise.all(Array.from({ length: 8 }, () => appClient(db)));
    try {
      await Promise.all(clients.map((c) => c.query('BEGIN')));
      await Promise.all(clients.map((c) => newGift(c, t.id)));
      await Promise.all(clients.map((c) => c.query('COMMIT')));
    } finally {
      await Promise.all(clients.map((c) => c.end()));
    }
    assert.equal((await db.su.query('SELECT count(*)::int n FROM utt.gifts WHERE tree_id = $1', [t.id])).rows[0].n, 8);
  });

  // ------------------------------------------------------------ reveal rule
  test('R1 every allowed zone reveals at its own local midnight on 25 December 2026', async () => {
    const bad = (await db.su.query(`SELECT z.name FROM utt.allowed_timezones z
       WHERE (make_timestamptz(2026, 12, 25, 0, 0, 0, z.name) AT TIME ZONE z.name) <> '2026-12-25 00:00:00'::timestamp`)).rows;
    assert.deepEqual(bad, []);
  });

  for (const [tz, instant, why] of [
    ['Africa/Addis_Ababa', '2026-12-24T21:00:00Z', 'UTC+3'],
    ['Pacific/Kiritimati', '2026-12-24T10:00:00Z', 'first place on Earth (UTC+14)'],
    ['Pacific/Pago_Pago', '2026-12-25T11:00:00Z', 'among the last (UTC-11)'],
    ['Australia/Sydney', '2026-12-24T13:00:00Z', 'summer time in December (UTC+11)'],
    ['America/Santiago', '2026-12-25T03:00:00Z', 'summer time in December (UTC-3)'],
    ['Asia/Kathmandu', '2026-12-24T18:15:00Z', 'UTC+5:45'],
    ['America/St_Johns', '2026-12-25T03:30:00Z', 'UTC-3:30'],
    ['UTC', '2026-12-25T00:00:00Z', 'UTC'],
  ]) {
    test(`R2 ${tz} (${why}): sealed at -1 s, open at the exact instant and at +1 s`, async () => {
      await db.setNow('2026-12-17T12:00:00Z');
      const t = await newTree(app, { tz });
      assert.equal(t.reveal_at.toISOString(), new Date(instant).toISOString());
      const g = await newGift(app, t.id, { anonymous: false });
      for (const [delta, open] of [[-1000, false], [0, true], [1000, true]]) {
        await db.setNow(at(instant, delta));
        const s = await one('SELECT * FROM utt.owner_gift_summary($1)', [t.token]);
        assert.equal(s.revealed, open, `${tz} ${delta} ms`);
        assert.equal((await rows('SELECT id FROM utt.owner_gift_boxes($1, 100, 0)', [t.token])).length, open ? 1 : 0);
        assert.equal((await rows('SELECT * FROM utt.owner_gift($1, $2)', [t.token, g])).length, open ? 1 : 0);
        assert.equal((await rows('SELECT id FROM utt.owner_open_gifts($1, 100, 0)', [t.token])).length, open ? 1 : 0);
      }
      await db.setNow('2026-12-17T12:00:00Z');
    });
  }

  test('R3 gifts close at the reveal instant: -1 s accepted, exact refused', async () => {
    await db.setNow('2026-12-17T12:00:00Z');
    const t = await newTree(app);
    await db.setNow(at(ADDIS, -1000));
    assert.ok(await newGift(app, t.id));
    await db.setNow(ADDIS);
    await expectPgError(newGift(app, t.id), '55000', 'utt:not_accepting');
    await db.setNow('2026-12-17T12:00:00Z');
  });

  // ------------------------------------------------------------ opening
  test('O1 before the reveal nothing opens and nothing is returned, even with a valid session', async () => {
    await db.setNow(at(ADDIS, -1000));
    const t = await newTree(app);
    const g = await newGift(app, t.id, { anonymous: false });
    assert.equal((await one('SELECT utt.owner_open_gift($1, $2) AS ok', [t.token, g])).ok, false);
    assert.deepEqual(await rows('SELECT * FROM utt.owner_gift($1, $2)', [t.token, g]), []);
    assert.deepEqual(await rows('SELECT * FROM utt.owner_memory_book($1, 50, 0)', [t.token]), []);
    assert.deepEqual(await one('SELECT * FROM utt.owner_gift_summary($1)', [t.token]), { revealed: false, total: 1, opened: 0 });
    assert.equal((await db.su.query('SELECT opened_at FROM utt.gifts WHERE id = $1', [g])).rows[0].opened_at, null);
    await expectPgError(app.query('UPDATE utt.gifts SET opened_at = now() WHERE id = $1', [g]), '42501');
    await expectPgError(app.query('SELECT message_enc FROM utt.gifts WHERE id = $1', [g]), '42501');
    await db.setNow('2026-12-17T12:00:00Z');
  });

  test('O2 after the reveal a wrapped gift shows only its wrapping; unwrapping reveals it, once and for good', async () => {
    await db.setNow('2026-12-17T12:00:00Z');
    const t = await newTree(app);
    const signed = await newGift(app, t.id, { anonymous: false });
    const anon = await newGift(app, t.id);
    await db.setNow(ADDIS);
    const wrapped = await one('SELECT * FROM utt.owner_gift($1, $2)', [t.token, signed]);
    assert.equal(wrapped.opened_at, null);
    assert.equal(wrapped.message_enc, null);
    assert.equal(wrapped.sender_name_enc, null);
    assert.equal(wrapped.category, null);
    assert.equal(wrapped.is_anonymous, null);
    assert.equal(wrapped.shape, 'round');
    assert.ok(!('created_at' in wrapped), 'placement time is never returned');

    await db.setNow('2026-12-25T07:00:00Z');
    assert.equal((await one('SELECT utt.owner_open_gift($1, $2) AS ok', [t.token, signed])).ok, true);
    const opened = await one('SELECT * FROM utt.owner_gift($1, $2)', [t.token, signed]);
    assert.ok(Buffer.isBuffer(opened.message_enc));
    assert.ok(Buffer.isBuffer(opened.sender_name_enc));
    assert.equal(opened.is_anonymous, false);
    assert.equal(opened.category, 'wish');
    assert.equal(opened.opened_at.toISOString(), '2026-12-25T07:00:00.000Z');

    // reopening later: still readable, the first opening time is kept
    await db.setNow('2026-12-26T10:00:00Z');
    assert.equal((await one('SELECT utt.owner_open_gift($1, $2) AS ok', [t.token, signed])).ok, true);
    assert.equal((await one('SELECT opened_at FROM utt.owner_gift($1, $2)', [t.token, signed])).opened_at.toISOString(), '2026-12-25T07:00:00.000Z');

    // anonymous: no sender, ever
    await one('SELECT utt.owner_open_gift($1, $2) AS ok', [t.token, anon]);
    const a = await one('SELECT * FROM utt.owner_gift($1, $2)', [t.token, anon]);
    assert.equal(a.is_anonymous, true);
    assert.equal(a.sender_name_enc, null);

    const book = await rows('SELECT id, opened_at FROM utt.owner_memory_book($1, 50, 0)', [t.token]);
    assert.deepEqual(book.map((r) => r.id), [signed, anon], 'in the order they were opened');
    assert.deepEqual(await one('SELECT * FROM utt.owner_gift_summary($1)', [t.token]), { revealed: true, total: 2, opened: 2 });
    await db.setNow('2026-12-17T12:00:00Z');
  });

  test('O3 another owner, a revoked session or a forged token get nothing; a gift id from another tree opens nothing', async () => {
    await db.setNow('2026-12-17T12:00:00Z');
    const a = await newTree(app);
    const b = await newTree(app);
    const g = await newGift(app, a.id, { anonymous: false });
    await db.setNow(ADDIS);
    assert.equal((await one('SELECT utt.owner_open_gift($1, $2) AS ok', [b.token, g])).ok, false);
    assert.deepEqual(await rows('SELECT * FROM utt.owner_gift($1, $2)', [b.token, g]), []);
    assert.equal((await one('SELECT utt.owner_open_gift($1, $2) AS ok', [randomBytes(32), g])).ok, false);
    assert.equal((await one('SELECT utt.owner_report_gift($1, $2, $3, NULL) AS ok', [b.token, g, 'spam'])).ok, false);
    assert.equal((await db.su.query('SELECT opened_at FROM utt.gifts WHERE id = $1', [g])).rows[0].opened_at, null);
    await app.query('SELECT utt.owner_sign_out($1)', [a.token]);
    assert.equal((await one('SELECT utt.owner_open_gift($1, $2) AS ok', [a.token, g])).ok, false);
    assert.equal(await one('SELECT * FROM utt.owner_gift_summary($1)', [a.token]), undefined);
    await db.setNow('2026-12-17T12:00:00Z');
  });

  test('O4 a gift removed by moderators disappears from every owner view and cannot be opened', async () => {
    await db.setNow('2026-12-17T12:00:00Z');
    const t = await newTree(app);
    const keep = await newGift(app, t.id);
    const gone = await newGift(app, t.id);
    await db.setNow(ADDIS);
    await app.query('SELECT utt.owner_open_gift($1, $2)', [t.token, gone]);
    await db.su.query("UPDATE utt.gifts SET status = 'removed_by_admin' WHERE id = $1", [gone]);
    assert.deepEqual((await rows('SELECT id FROM utt.owner_gift_boxes($1, 100, 0)', [t.token])).map((r) => r.id), [keep]);
    assert.deepEqual(await rows('SELECT * FROM utt.owner_gift($1, $2)', [t.token, gone]), []);
    assert.equal((await one('SELECT utt.owner_open_gift($1, $2) AS ok', [t.token, gone])).ok, false);
    assert.deepEqual(await rows('SELECT id FROM utt.owner_memory_book($1, 50, 0)', [t.token]), []);
    assert.deepEqual(await one('SELECT * FROM utt.owner_gift_summary($1)', [t.token]), { revealed: true, total: 1, opened: 0 });
    await db.setNow('2026-12-17T12:00:00Z');
  });

  test('O5 (concurrency) ten simultaneous unwraps of one gift: all succeed, one opening time', async () => {
    await db.setNow('2026-12-17T12:00:00Z');
    const t = await newTree(app);
    const g = await newGift(app, t.id);
    await db.setNow(ADDIS);
    const clients = await Promise.all(Array.from({ length: 10 }, () => appClient(db)));
    try {
      const oks = await Promise.all(clients.map((c) => c.query('SELECT utt.owner_open_gift($1, $2) AS ok', [t.token, g])));
      assert.ok(oks.every((r) => r.rows[0].ok === true));
    } finally {
      await Promise.all(clients.map((c) => c.end()));
    }
    const { rows: r } = await db.su.query('SELECT opened_at FROM utt.gifts WHERE id = $1', [g]);
    assert.equal(r.length, 1);
    assert.ok(r[0].opened_at);
    await db.setNow('2026-12-17T12:00:00Z');
  });

  test('O6 (concurrency) moderation while the owner is opening: never an error, never removed content', async () => {
    await db.setNow('2026-12-17T12:00:00Z');
    const t = await newTree(app);
    const ids = [];
    for (let i = 0; i < 6; i++) ids.push(await newGift(app, t.id));
    await db.setNow(ADDIS);
    const opener = await appClient(db);
    try {
      await Promise.all([
        ...ids.map((g) => opener.query('SELECT utt.owner_open_gift($1, $2) AS ok', [t.token, g])),
        db.su.query("UPDATE utt.gifts SET status = 'removed_by_admin' WHERE id = ANY($1)", [ids.slice(0, 3)]),
      ]);
    } finally {
      await opener.end();
    }
    const visible = await rows('SELECT id FROM utt.owner_memory_book($1, 50, 0)', [t.token]);
    assert.ok(visible.every((v) => !ids.slice(0, 3).includes(v.id)), 'removed gifts never appear');
    await db.setNow('2026-12-17T12:00:00Z');
  });

  test('O7 paging is bounded: at most 100 boxes and 50 memories per call; negative offsets are treated as 0', async () => {
    await db.setNow('2026-12-17T12:00:00Z');
    const t = await newTree(app);
    await db.su.query(`INSERT INTO utt.gifts (tree_id, idempotency_key, message_enc, is_anonymous, category, shape, wrapping_color, ribbon)
      SELECT $1, gen_random_uuid(), $2, true, 'wish', 'round', 'gold', 'curly' FROM generate_series(1, 130)`, [t.id, Buffer.alloc(40, 1)]);
    await db.setNow(ADDIS);
    assert.equal((await rows('SELECT id FROM utt.owner_gift_boxes($1, 1000, -5)', [t.token])).length, 100);
    const all = [];
    for (let off = 0; off < 130; off += 24) all.push(...(await rows('SELECT id FROM utt.owner_gift_boxes($1, 24, $2)', [t.token, off])));
    assert.equal(new Set(all.map((r) => r.id)).size, 130, 'pages cover every gift exactly once');
    await db.su.query('UPDATE utt.gifts SET opened_at = $2 WHERE tree_id = $1', [t.id, ADDIS]);
    assert.equal((await rows('SELECT id FROM utt.owner_memory_book($1, 1000, 0)', [t.token])).length, 50);
    await db.setNow('2026-12-17T12:00:00Z');
  });

  // ------------------------------------------------------------ retention
  test('P1 (P4-02) the purge works in batches and reports when more is left; callers loop until done', async () => {
    await db.setNow('2026-12-17T12:00:00Z');
    const trees = [];
    for (let i = 0; i < 3; i++) trees.push(await newTree(app));
    for (const t of trees) {
      await db.su.query(`INSERT INTO utt.gifts (tree_id, idempotency_key, message_enc, is_anonymous, category, shape, wrapping_color, ribbon, content_hash, abuse_ref, request_hash)
        SELECT $1, gen_random_uuid(), $2, true, 'wish', 'round', 'gold', 'curly', $3, $3, $3 FROM generate_series(1, 5)`, [t.id, Buffer.alloc(40, 1), randomBytes(32)]);
    }
    const ids = trees.map((t) => t.id);
    const left = async () => (await db.su.query(`SELECT
        (SELECT count(*) FROM utt.gifts WHERE tree_id = ANY($1) AND request_hash IS NOT NULL)::int AS req,
        (SELECT count(*) FROM utt.gifts WHERE tree_id = ANY($1) AND (abuse_ref IS NOT NULL OR content_hash IS NOT NULL))::int AS net,
        (SELECT count(*) FROM utt.gifts WHERE tree_id = ANY($1))::int AS gifts,
        (SELECT count(*) FROM utt.trees WHERE id = ANY($1))::int AS trees`, [ids])).rows[0];

    await db.setNow('2026-12-18T11:59:00Z'); // just under a day: nothing yet
    await app.query('SELECT utt.purge_expired(4)');
    assert.equal((await left()).req, 15);
    await db.setNow('2026-12-18T12:01:00Z');
    const first = (await one('SELECT utt.purge_expired(4) AS o')).o;
    assert.equal(first.more, true);
    assert.equal(first.request_fingerprints_cleared, 4);
    let calls = 1;
    while ((await one('SELECT utt.purge_expired(4) AS o')).o.more) calls++;
    assert.ok(calls >= 3);
    assert.deepEqual(await left(), { req: 0, net: 15, gifts: 15, trees: 3 });

    await db.setNow('2027-01-16T12:01:00Z'); // 30 days: network codes, including the retired fingerprint
    while ((await one('SELECT utt.purge_expired(4) AS o')).o.more);
    assert.deepEqual(await left(), { req: 0, net: 0, gifts: 15, trees: 3 });

    await db.setNow('2027-03-31T00:00:01Z'); // deletion date: gifts first, then the empty trees
    let o;
    do { o = (await one('SELECT utt.purge_expired(4) AS o')).o; } while (o.more);
    assert.deepEqual(await left(), { req: 0, net: 0, gifts: 0, trees: 0 });
    await db.setNow('2026-12-17T12:00:00Z');
  });

  // ------------------------------------------------------------ production checks
  test('D1 (P4-14) check-prod-db notices a stored reveal time that no longer matches the time-zone rules', async () => {
    const probe = await createTestDb({ clock: false });
    try {
      const pa = await appClient(probe);
      let tree;
      try { tree = await newTree(pa); } finally { await pa.end(); }
      const { runChecks } = await import('../../scripts/check-prod-db.js');
      const name = (r) => r.name.startsWith('every reveal time is local midnight');
      assert.equal((await runChecks(probe.su, { local: true })).find(name).result, 'PASS');
      // simulate stored data drifting from the server's tzdata (the trigger is bypassed on purpose)
      await probe.su.query('ALTER TABLE utt.trees DISABLE TRIGGER trees_set_reveal');
      await probe.su.query("UPDATE utt.trees SET reveal_at = reveal_at + interval '1 hour' WHERE id = $1", [tree.id]);
      await probe.su.query('ALTER TABLE utt.trees ENABLE TRIGGER trees_set_reveal');
      const r = (await runChecks(probe.su, { local: true })).find(name);
      assert.equal(r.result, 'FAIL');
      assert.match(r.note, /^1 tree\(s\) differ/);
      assert.doesNotMatch(r.note, new RegExp(tree.slug), 'counts only, never which tree');
    } finally {
      await probe.drop();
    }
  });

  // ------------------------------------------------------------ mutation check
  test('M1 the reveal tests above would catch a broken reveal rule', async () => {
    const probe = await createTestDb({ mutate: 'CREATE OR REPLACE FUNCTION utt.reveal_reached(p_reveal_at timestamptz) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT true $$;' });
    try {
      await probe.setNow(at(ADDIS, -1000));
      const pa = await appClient(probe);
      try {
        const t = await newTree(pa);
        // with the rule broken, gifts are refused (the tree looks revealed) and owner views open early
        await expectPgError(newGift(pa, t.id), '55000', 'utt:not_accepting');
        assert.equal((await pa.query('SELECT revealed FROM utt.owner_gift_summary($1)', [t.token])).rows[0].revealed, true,
          'R2/O1 would fail: the summary says revealed one second early');
      } finally {
        await pa.end();
      }
    } finally {
      await probe.drop();
    }
  });
});
