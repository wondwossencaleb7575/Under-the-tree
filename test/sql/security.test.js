// Migration 0002 (Phase 3) database rules, tested as the least-privilege app
// role on a throwaway PostgreSQL with a controllable clock. Superuser access
// (db.su) is used only to set up data and to inspect what was stored.
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { appClient, createTestDb } from '../helpers/db.js';

const h = (s) => createHash('sha256').update(s).digest();

async function expectPgError(promise, code, hint) {
  await assert.rejects(promise, (err) => {
    assert.equal(err.code, code, `expected SQLSTATE ${code}, got ${err.code}: ${err.message}`);
    if (hint) assert.equal(err.hint, hint);
    return true;
  });
}

let slugN = 0;
const nextSlug = () => `s${String(slugN++).padStart(11, '0')}`.replace(/[ilou]/g, '0');

async function newTree(app, { tz = 'Africa/Addis_Ababa', key = randomBytes(32) } = {}) {
  const { rows } = await app.query(
    `INSERT INTO utt.trees (slug, display_name, theme, background, owner_key_hash, owner_timezone)
     VALUES ($1, 'Owner', 'classic', 'forest', $2, $3) RETURNING id, slug`,
    [nextSlug(), key, tz],
  );
  const token = randomBytes(32);
  await app.query('INSERT INTO utt.owner_sessions (tree_id, token_hash, expires_at) VALUES ($1,$2,$3)', [rows[0].id, token, '2027-02-01T00:00:00Z']);
  return { ...rows[0], token, key };
}

async function newGift(app, treeId, { anonymous = true } = {}) {
  const { rows } = await app.query(
    `INSERT INTO utt.gifts (tree_id, idempotency_key, message_enc, sender_name_enc, is_anonymous, category, shape,
                            wrapping_color, ribbon, request_hash, abuse_ref)
     VALUES ($1, $2, $3, $4, $5, 'wish', 'round', 'gold', 'curly', $6, $7) RETURNING id`,
    [treeId, randomUUID(), Buffer.alloc(40, 0xab), anonymous ? null : Buffer.alloc(40, 0xcd), anonymous, randomBytes(32), randomBytes(32)],
  );
  return rows[0].id;
}

describe('database rules (migration 0002, as utt_app)', () => {
  /** @type {Awaited<ReturnType<typeof createTestDb>>} */
  let db;
  /** @type {import('pg').Client} */
  let app;
  const sel = async (sql, params) => (await app.query(sql, params)).rows;
  const one = async (sql, params) => (await sel(sql, params))[0];

  before(async () => {
    db = await createTestDb();
    await db.setNow('2026-12-17T12:00:00Z');
    app = await appClient(db);
  });
  after(async () => {
    await app?.end();
    await db?.drop();
  });

  // ---------------------------------------------------------------- owners
  test('pause: a paused tree refuses gifts in the database itself; resuming accepts again', async () => {
    const t = await newTree(app);
    assert.equal((await one('SELECT utt.owner_set_gifts_paused($1, true) AS r', [t.token])).r, true);
    await expectPgError(newGift(app, t.id), '55000', 'utt:paused');
    assert.equal((await one('SELECT utt.owner_set_gifts_paused($1, false) AS r', [t.token])).r, true);
    assert.ok(await newGift(app, t.id));
  });

  test('pause: another owner, a stranger or a revoked session cannot pause a tree', async () => {
    const a = await newTree(app);
    const b = await newTree(app);
    assert.equal((await one('SELECT utt.owner_set_gifts_paused($1, true) AS r', [b.token])).r, true); // pauses b only
    assert.equal((await one('SELECT utt.owner_set_gifts_paused($1, true) AS r', [h('stranger')])).r, false);
    const { rows } = await db.su.query('SELECT id, gifts_paused FROM utt.trees WHERE id = ANY($1)', [[a.id, b.id]]);
    assert.deepEqual(Object.fromEntries(rows.map((r) => [r.id, r.gifts_paused])), { [a.id]: false, [b.id]: true });
    await app.query('SELECT utt.owner_sign_out($1)', [a.token]);
    assert.equal((await one('SELECT utt.owner_set_gifts_paused($1, true) AS r', [a.token])).r, false);
  });

  test('gifts are immutable: content, anonymity, tree and design cannot change, even for the table owner', async () => {
    const t = await newTree(app);
    const other = await newTree(app);
    const g = await newGift(app, t.id);
    for (const [col, val] of [['message_enc', Buffer.alloc(40, 1)], ['is_anonymous', false], ['tree_id', other.id], ['category', 'memory'],
      ['shape', 'tall'], ['sender_name_enc', Buffer.alloc(40, 2)], ['abuse_ref', randomBytes(32)]]) {
      await expectPgError(db.su.query(`UPDATE utt.gifts SET ${col} = $1 WHERE id = $2`, [val, g]), '55000', 'utt:immutable');
    }
    // allowed: moderation status, and clearing the abuse fingerprint (retention)
    await db.su.query("UPDATE utt.gifts SET status = 'removed_by_admin' WHERE id = $1", [g]);
    await db.su.query('UPDATE utt.gifts SET abuse_ref = NULL WHERE id = $1', [g]);
    await expectPgError(app.query("UPDATE utt.gifts SET status = 'ok' WHERE id = $1", [g]), '42501'); // app: no UPDATE at all
  });

  test('replace key: free before the key is confirmed; afterwards the current key is required', async () => {
    const keyA = h('key-a');
    const t = await newTree(app, { key: keyA });
    const other = randomBytes(32);
    await app.query('INSERT INTO utt.owner_sessions (tree_id, token_hash, expires_at) VALUES ($1,$2,$3)', [t.id, other, '2027-01-10']);
    // unconfirmed: works without the current key (a missed save can be fixed)
    const keyB = h('key-b');
    assert.equal((await one('SELECT utt.owner_replace_key($1,$2,NULL) AS r', [t.token, keyB])).r, 'ok');
    assert.equal((await sel('SELECT * FROM utt.owner_session($1)', [other])).length, 0, 'other devices are signed out');
    // confirmed: needs the current key
    await app.query('SELECT utt.owner_confirm_key_saved($1)', [t.token]);
    const keyC = h('key-c');
    assert.equal((await one('SELECT utt.owner_replace_key($1,$2,NULL) AS r', [t.token, keyC])).r, 'wrong_key');
    assert.equal((await one('SELECT utt.owner_replace_key($1,$2,$3) AS r', [t.token, keyC, keyA])).r, 'wrong_key', 'an old key is not enough');
    assert.equal((await one('SELECT utt.owner_replace_key($1,$2,$3) AS r', [t.token, keyC, keyB])).r, 'ok');
    assert.equal((await one('SELECT utt.owner_replace_key($1,$2,$3) AS r', [h('stranger'), h('x'), keyC])).r, 'not_owner');
    assert.equal((await one('SELECT utt.owner_recover($1,$2,$3) AS t', [keyC, randomBytes(32), '2027-01-01'])).t, t.id);
  });

  test('sign out everywhere ends every session of the tree, the caller included, and nothing else', async () => {
    const a = await newTree(app);
    const b = await newTree(app);
    const second = randomBytes(32);
    await app.query('INSERT INTO utt.owner_sessions (tree_id, token_hash, expires_at) VALUES ($1,$2,$3)', [a.id, second, '2027-01-10']);
    assert.equal((await one('SELECT utt.owner_sign_out_everywhere($1) AS n', [a.token])).n, 2);
    assert.equal((await sel('SELECT * FROM utt.owner_session($1)', [a.token])).length, 0);
    assert.equal((await sel('SELECT * FROM utt.owner_session($1)', [second])).length, 0);
    assert.equal((await sel('SELECT * FROM utt.owner_session($1)', [b.token])).length, 1, "another tree's owner stays signed in");
    assert.equal((await one('SELECT utt.owner_sign_out_everywhere($1) AS n', [a.token])).n, null);
  });

  test('security events: recorded by the database, visible only to that tree\'s owner, no secrets', async () => {
    const key = h('events-key');
    const t = await newTree(app, { key });
    const other = await newTree(app);
    await app.query('SELECT utt.owner_recover($1,$2,$3)', [key, randomBytes(32), '2027-01-01']);
    await app.query('SELECT utt.owner_set_gifts_paused($1, true)', [t.token]);
    await app.query('SELECT utt.owner_replace_key($1,$2,NULL)', [t.token, h('events-key-2')]);
    const mine = (await sel('SELECT event FROM utt.owner_events($1, 10)', [t.token])).map((r) => r.event).sort();
    assert.deepEqual(mine, ['created', 'gifts_paused', 'key_replaced', 'recovered']);
    const theirs = (await sel('SELECT event FROM utt.owner_events($1, 10)', [other.token])).map((r) => r.event);
    assert.deepEqual(theirs, ['created']);
    assert.equal((await sel('SELECT * FROM utt.owner_events($1, 10)', [h('nobody')])).length, 0);
    await expectPgError(app.query('SELECT * FROM utt.tree_events'), '42501');
    const cols = (await db.su.query(`SELECT column_name FROM information_schema.columns WHERE table_schema='utt' AND table_name='tree_events'`)).rows.map((r) => r.column_name).sort();
    assert.deepEqual(cols, ['created_at', 'event', 'id', 'tree_id'], 'no IP, user agent, key or token column');
  });

  // ---------------------------------------------------------------- reports
  test('tree reports: active trees only, one open report per reporter network, no direct table access', async () => {
    const t = await newTree(app);
    const ref = randomBytes(32);
    assert.equal((await one("SELECT utt.report_tree($1, 'hate', NULL, $2) AS r", [t.slug, ref])).r, true);
    assert.equal((await one("SELECT utt.report_tree($1, 'spam', 'again', $2) AS r", [t.slug, ref])).r, true, 'same answer on repeat');
    assert.equal((await one("SELECT utt.report_tree($1, 'spam', NULL, $2) AS r", [t.slug, randomBytes(32)])).r, true);
    assert.equal((await db.su.query('SELECT count(*)::int AS n FROM utt.tree_reports WHERE tree_id = $1', [t.id])).rows[0].n, 2);
    assert.equal((await one("SELECT utt.report_tree('zzzzzzzzzzzz', 'hate', NULL, $1) AS r", [ref])).r, false);
    await expectPgError(app.query("SELECT utt.report_tree($1, 'bogus', NULL, $2)", [t.slug, randomBytes(32)]), '23514');
    await expectPgError(app.query('SELECT * FROM utt.tree_reports'), '42501');
    await expectPgError(app.query("INSERT INTO utt.tree_reports (tree_id, reason) VALUES ($1, 'hate')", [t.id]), '42501');
  });

  test('gift reports: only the owner, only their own gift, only after the reveal', async () => {
    const t = await newTree(app);
    const other = await newTree(app);
    const g = await newGift(app, t.id);
    assert.equal((await one("SELECT utt.owner_report_gift($1,$2,'threat',NULL) AS r", [t.token, g])).r, false, 'sealed: not before the reveal');
    await db.setNow('2026-12-25T00:00:00+03:00');
    try {
      assert.equal((await one("SELECT utt.owner_report_gift($1,$2,'threat',NULL) AS r", [other.token, g])).r, false, "not another owner's gift");
      assert.equal((await one("SELECT utt.owner_report_gift($1,$2,'threat',NULL) AS r", [h('nobody'), g])).r, false);
      assert.equal((await one("SELECT utt.owner_report_gift($1,$2,'threat','scary') AS r", [t.token, g])).r, true);
      assert.equal((await one("SELECT utt.owner_report_gift($1,$2,'threat',NULL) AS r", [t.token, g])).r, true);
      assert.equal((await db.su.query("SELECT count(*)::int AS n FROM utt.gift_reports WHERE gift_id = $1 AND status='open'", [g])).rows[0].n, 1);
    } finally {
      await db.setNow('2026-12-17T12:00:00Z');
    }
  });

  // ---------------------------------------------------------------- challenges
  test('proof-of-work challenges are single-use and expire', async () => {
    const id = randomBytes(12).toString('base64url');
    assert.equal((await one('SELECT utt.use_challenge($1, $2) AS r', [id, '2026-12-17T14:00:00Z'])).r, true);
    assert.equal((await one('SELECT utt.use_challenge($1, $2) AS r', [id, '2026-12-17T14:00:00Z'])).r, false, 'replay');
    assert.equal((await one('SELECT utt.use_challenge($1, $2) AS r', ['expired-challenge', '2026-12-17T11:00:00Z'])).r, false);
    await expectPgError(app.query('SELECT * FROM utt.used_challenges'), '42501');
  });

  // ---------------------------------------------------------------- admins
  describe('administrators', () => {
    const adminId = randomUUID();
    const disabledId = randomUUID();
    const sessionA = randomBytes(32);
    let reportId;
    let giftId;
    let tree;
    let west;

    before(async () => {
      await db.su.query("SELECT utt.admin_cli_create($1, 'mod.one', 'scrypt$test$hash', $2)", [adminId, Buffer.alloc(40, 7)]);
      await db.su.query("SELECT utt.admin_cli_create($1, 'mod.two', 'scrypt$test$hash', $2)", [disabledId, Buffer.alloc(40, 7)]);
      await db.su.query("SELECT utt.admin_cli_disable('mod.two')");
      tree = await newTree(app);
      west = await newTree(app, { tz: 'Pacific/Pago_Pago' }); // reveal 25 Dec 11:00 UTC
      giftId = await newGift(app, tree.id, { anonymous: false });
      await db.setNow('2026-12-25T09:00:00Z');
      await app.query("SELECT utt.owner_report_gift($1,$2,'harassment','please look')", [tree.token, giftId]);
      reportId = (await db.su.query('SELECT id FROM utt.gift_reports WHERE gift_id = $1', [giftId])).rows[0].id;
      await app.query("SELECT utt.report_tree($1, 'hate', 'bad name', $2)", [tree.slug, randomBytes(32)]);
    });
    after(() => db.setNow('2026-12-17T12:00:00Z'));

    test('the app role cannot create admins, read admin tables or call CLI-only functions', async () => {
      await expectPgError(app.query("SELECT utt.admin_cli_create($1, 'evil', 'scrypt$x', $2)", [randomUUID(), Buffer.alloc(40, 1)]), '42501');
      await expectPgError(app.query("SELECT utt.admin_cli_disable('mod.one')"), '42501');
      await expectPgError(app.query('SELECT * FROM utt.admin_check($1)', [sessionA]), '42501');
      for (const table of ['admins', 'admin_sessions', 'admin_audit_log']) {
        await expectPgError(app.query(`SELECT * FROM utt.${table}`), '42501');
      }
      await expectPgError(app.query("INSERT INTO utt.admin_audit_log (admin_username, action) VALUES ('x', 'login')"), '42501');
    });

    test('login material exists only for real usernames; disabled admins are flagged', async () => {
      assert.equal((await sel('SELECT * FROM utt.admin_login_material($1)', ['nobody'])).length, 0);
      const r = await one('SELECT admin_id, disabled FROM utt.admin_login_material($1)', ['mod.one']);
      assert.equal(r.admin_id, adminId);
      assert.equal(r.disabled, false);
      assert.equal((await one('SELECT disabled FROM utt.admin_login_material($1)', ['mod.two'])).disabled, true);
    });

    test('a TOTP time step can be used once; disabled admins cannot start sessions', async () => {
      assert.equal((await one('SELECT utt.admin_start_session($1,$2,$3,$4) AS ok', [adminId, sessionA, 100, '2026-12-26T00:00:00Z'])).ok, true);
      assert.equal((await one('SELECT utt.admin_start_session($1,$2,$3,$4) AS ok', [adminId, randomBytes(32), 100, '2026-12-26T00:00:00Z'])).ok, false, 'replayed code');
      assert.equal((await one('SELECT utt.admin_start_session($1,$2,$3,$4) AS ok', [disabledId, randomBytes(32), 500, '2026-12-26T00:00:00Z'])).ok, false);
      const s = (await db.su.query('SELECT expires_at, created_at FROM utt.admin_sessions WHERE token_hash = $1', [sessionA])).rows[0];
      assert.ok(s.expires_at.getTime() - s.created_at.getTime() <= 8 * 3600_000, 'capped at 8 hours');
      assert.equal((await one('SELECT username FROM utt.admin_session($1)', [sessionA])).username, 'mod.one');
    });

    test('owner sessions, forged tokens and nothing at all get no admin answer', async () => {
      for (const tok of [tree.token, h('forged'), randomBytes(32)]) {
        assert.equal((await sel('SELECT * FROM utt.admin_session($1)', [tok])).length, 0);
        assert.equal((await sel('SELECT * FROM utt.admin_queue($1)', [tok])).length, 0);
        assert.equal((await sel('SELECT * FROM utt.admin_reported_gift($1,$2)', [tok, reportId])).length, 0);
        assert.equal((await one("SELECT utt.admin_tree_action($1,$2,'suspend',NULL,'spam',NULL) AS r", [tok, tree.slug])).r, null);
        assert.equal((await one("SELECT utt.admin_gift_action($1,$2,'remove','spam',NULL) AS r", [tok, reportId])).r, null);
        assert.equal((await sel('SELECT * FROM utt.admin_audit_recent($1, 10)', [tok])).length, 0);
      }
      assert.equal((await db.su.query("SELECT status FROM utt.trees WHERE id = $1", [tree.id])).rows[0].status, 'active');
    });

    test('the queue lists open reports without message text', async () => {
      const q = await sel('SELECT kind, ref, title, reasons, open_count FROM utt.admin_queue($1)', [sessionA]);
      assert.ok(q.some((r) => r.kind === 'gift' && r.ref === reportId), 'the reported gift is queued by report id');
      assert.ok(q.some((r) => r.kind === 'tree' && r.ref === tree.slug && r.reasons === 'hate'), 'the reported tree is queued by slug');
      assert.ok(!JSON.stringify(q).includes('please look'), 'report notes and messages are not in the queue');
      const cols = (await app.query('SELECT * FROM utt.admin_queue($1)', [sessionA])).fields.map((f) => f.name);
      assert.deepEqual(cols, ['kind', 'ref', 'title', 'reasons', 'open_count', 'oldest_at']);
    });

    test('a reported gift can be read only while its report is open, and every read is audited', async () => {
      const before = (await db.su.query("SELECT count(*)::int AS n FROM utt.admin_audit_log WHERE action = 'view_reported_gift'")).rows[0].n;
      const r = await one('SELECT gift_id, is_anonymous, sender_name_enc FROM utt.admin_reported_gift($1,$2)', [sessionA, reportId]);
      assert.equal(r.gift_id, giftId);
      const after = (await db.su.query("SELECT count(*)::int AS n FROM utt.admin_audit_log WHERE action = 'view_reported_gift'")).rows[0].n;
      assert.equal(after, before + 1);
      // an unreported gift has no door at all: there is no admin function taking a gift id
      const fns = (await db.su.query(`SELECT p.proname, pg_get_function_identity_arguments(p.oid) AS args FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'utt' AND p.proname LIKE 'admin%' AND has_function_privilege('utt_app', p.oid, 'EXECUTE')`)).rows;
      assert.ok(fns.every((f) => !/gift_id/.test(f.args)), 'no granted admin function takes a raw gift id');
    });

    test('remove / restore / dismiss a reported gift; actions are audited and the owner sees a removal event', async () => {
      assert.equal((await one("SELECT utt.admin_gift_action($1,$2,'remove','harassment',NULL) AS r", [sessionA, reportId])).r, 'removed_by_admin');
      assert.equal((await db.su.query('SELECT status FROM utt.gifts WHERE id = $1', [giftId])).rows[0].status, 'removed_by_admin');
      assert.equal((await sel('SELECT * FROM utt.admin_reported_gift($1,$2)', [sessionA, reportId])).length, 0, 'report closed: no more reading');
      assert.equal((await one("SELECT utt.admin_gift_action($1,$2,'remove','harassment',NULL) AS r", [sessionA, reportId])).r, null, 'already removed');
      assert.equal((await one("SELECT utt.admin_gift_action($1,$2,'restore','mistake',NULL) AS r", [sessionA, reportId])).r, 'ok');
      const actions = (await db.su.query('SELECT action, target_id FROM utt.admin_audit_log WHERE admin_id = $1 ORDER BY id', [adminId])).rows.map((r) => r.action);
      assert.ok(actions.includes('gift_removed') && actions.includes('gift_restored'));
      assert.ok((await sel('SELECT event FROM utt.owner_events($1, 20)', [tree.token])).some((e) => e.event === 'gift_removed'));
    });

    test('suspend closes the tree and its reports; delete needs the slug typed again; all audited', async () => {
      assert.ok(await newGift(app, west.id), 'still accepting before its own midnight');
      await app.query("SELECT utt.report_tree($1, 'spam', NULL, $2)", [west.slug, randomBytes(32)]);
      assert.equal((await one("SELECT utt.admin_tree_action($1,$2,'suspend',NULL,'spam',NULL) AS r", [sessionA, west.slug])).r, 'suspended');
      await expectPgError(newGift(app, west.id), '55000', 'utt:not_accepting');
      assert.equal((await db.su.query("SELECT count(*)::int AS n FROM utt.tree_reports WHERE tree_id = $1 AND status = 'open'", [west.id])).rows[0].n, 0);
      assert.ok((await sel('SELECT event FROM utt.owner_events($1, 20)', [west.token])).some((e) => e.event === 'suspended'), 'the owner is told');
      assert.equal((await one("SELECT utt.admin_tree_action($1,$2,'unsuspend',NULL,'resolved',NULL) AS r", [sessionA, west.slug])).r, 'active');
      assert.ok(await newGift(app, west.id));
      assert.equal((await one("SELECT utt.admin_tree_action($1,$2,'delete','wrong','hate',NULL) AS r", [sessionA, tree.slug])).r, null);
      assert.equal((await one("SELECT utt.admin_tree_action($1,$2,'delete',NULL,'hate',NULL) AS r", [sessionA, tree.slug])).r, null);
      assert.equal((await one("SELECT utt.admin_tree_action($1,$2,'delete',$2,'hate',NULL) AS r", [sessionA, tree.slug])).r, 'deleted');
      assert.equal((await db.su.query('SELECT count(*)::int AS n FROM utt.trees WHERE id = $1', [tree.id])).rows[0].n, 0);
      const westAudit = (await db.su.query('SELECT action FROM utt.admin_audit_log WHERE target_id = $1 ORDER BY id', [west.id])).rows;
      assert.deepEqual(westAudit.map((a) => a.action), ['tree_suspended', 'tree_unsuspended']);
      const del = (await db.su.query("SELECT detail FROM utt.admin_audit_log WHERE target_id = $1 AND action = 'tree_deleted'", [tree.id])).rows;
      assert.equal(del.length, 1);
      assert.equal(del[0].detail.slug, tree.slug);
      assert.ok(!JSON.stringify(del[0].detail).includes('Owner'), 'no personal data in the audit detail');
    });

    test('admin sessions end after 30 idle minutes and after 8 hours at most; sign-out is audited', async () => {
      const s = randomBytes(32);
      await db.setNow('2026-12-25T10:00:00Z');
      assert.equal((await one('SELECT utt.admin_start_session($1,$2,$3,$4) AS ok', [adminId, s, 200, '2026-12-26T00:00:00Z'])).ok, true);
      assert.equal((await sel('SELECT * FROM utt.admin_session($1)', [sessionA])).length, 0, 'a new login ends the earlier session');
      await db.setNow('2026-12-25T10:29:00Z');
      assert.equal((await sel('SELECT * FROM utt.admin_session($1)', [s])).length, 1, 'activity keeps it alive');
      await db.setNow('2026-12-25T11:00:00Z');
      assert.equal((await sel('SELECT * FROM utt.admin_session($1)', [s])).length, 0, '31 idle minutes');
      const s2 = randomBytes(32);
      assert.equal((await one('SELECT utt.admin_start_session($1,$2,$3,$4) AS ok', [adminId, s2, 300, '2026-12-26T00:00:00Z'])).ok, true);
      // active every 25 minutes from 11:00 until 18:55 UTC: never idle, so only the 8-hour cap can end it
      for (let m = 25; m <= 475; m += 25) {
        const t = new Date(Date.parse('2026-12-25T11:00:00Z') + m * 60_000);
        await db.setNow(t);
        assert.equal((await sel('SELECT * FROM utt.admin_session($1)', [s2])).length, 1, `still active at ${t.toISOString()}`);
      }
      await db.setNow('2026-12-25T19:01:00Z');
      assert.equal((await sel('SELECT * FROM utt.admin_session($1)', [s2])).length, 0, 'over 8 hours: ended even with activity');
      const s3 = randomBytes(32);
      await app.query('SELECT utt.admin_start_session($1,$2,$3,$4)', [adminId, s3, 400, '2026-12-26T09:00:00Z']);
      assert.equal((await one('SELECT utt.admin_sign_out($1) AS r', [s3])).r, true);
      assert.equal((await sel('SELECT * FROM utt.admin_session($1)', [s3])).length, 0);
      const last = (await db.su.query('SELECT action FROM utt.admin_audit_log ORDER BY id DESC LIMIT 1')).rows[0].action;
      assert.equal(last, 'logout');
    });

    test('the audit log is append-only: no UPDATE, DELETE or TRUNCATE, not even for the table owner', async () => {
      await expectPgError(db.su.query("UPDATE utt.admin_audit_log SET action = 'login'"), '42501', 'utt:append_only');
      await expectPgError(db.su.query('DELETE FROM utt.admin_audit_log'), '42501', 'utt:append_only');
      await expectPgError(db.su.query('TRUNCATE utt.admin_audit_log'), '42501', 'utt:append_only');
      await expectPgError(app.query('DELETE FROM utt.admin_audit_log'), '42501');
      // a failed login for a real admin is recorded; unknown usernames never are
      await app.query('SELECT utt.admin_log_failure($1)', [adminId]);
      await app.query('SELECT utt.admin_log_failure($1)', [randomUUID()]);
      const fails = (await db.su.query("SELECT admin_username FROM utt.admin_audit_log WHERE action = 'login_failed'")).rows;
      assert.deepEqual(fails.map((f) => f.admin_username), ['mod.one']);
    });
  });

  // ---------------------------------------------------------------- retention
  test('purge: each kind of data goes at its deadline, not before', async () => {
    await db.setNow('2026-12-18T00:00:00Z');
    const t = await newTree(app);
    const g = (await db.su.query(
      `INSERT INTO utt.gifts (tree_id, idempotency_key, message_enc, is_anonymous, category, shape, wrapping_color, ribbon,
                              content_hash, abuse_ref, created_at)
       VALUES ($1, $2, $3, true, 'wish', 'round', 'gold', 'curly', $4, $4, '2026-12-18T00:00:00Z') RETURNING id`,
      [t.id, randomUUID(), Buffer.alloc(40, 1), randomBytes(32)])).rows[0].id;
    await app.query("SELECT utt.report_tree($1, 'spam', NULL, $2)", [t.slug, randomBytes(32)]);
    await app.query('SELECT * FROM utt.apply_rate_limits($1,$2,$3)', [['purge:test'], [600], [true]]);
    await app.query('SELECT utt.use_challenge($1,$2)', ['purge-challenge', '2026-12-18T02:00:00Z']);
    const shortLived = randomBytes(32);
    await app.query('INSERT INTO utt.owner_sessions (tree_id, token_hash, expires_at) VALUES ($1,$2,$3)', [t.id, shortLived, '2026-12-19T00:00:00Z']);

    const state = async () => (await db.su.query(`SELECT
        (SELECT count(*) FROM utt.rate_limits WHERE key = 'purge:test')::int AS rl,
        (SELECT count(*) FROM utt.used_challenges WHERE challenge_id = 'purge-challenge')::int AS ch,
        (SELECT count(*) FROM utt.owner_sessions WHERE token_hash = $1)::int AS sess,
        (SELECT abuse_ref IS NOT NULL OR content_hash IS NOT NULL FROM utt.gifts WHERE id = $2) AS gift_ref,
        (SELECT bool_and(reporter_ref IS NOT NULL) FROM utt.tree_reports WHERE tree_id = $3) AS rep_ref,
        (SELECT count(*) FROM utt.trees WHERE id = $3)::int AS tree`, [shortLived, g, t.id])).rows[0];

    await db.setNow('2026-12-19T12:00:00Z'); // 36 h later
    await app.query('SELECT utt.purge_expired()');
    assert.deepEqual(await state(), { rl: 1, ch: 0, sess: 0, gift_ref: true, rep_ref: true, tree: 1 });
    await db.setNow('2026-12-20T00:10:00Z'); // just over 48 h
    await app.query('SELECT utt.purge_expired()');
    assert.equal((await state()).rl, 0);
    await db.setNow('2027-01-16T23:59:00Z'); // 29.99 days
    await app.query('SELECT utt.purge_expired()');
    assert.deepEqual(await state(), { rl: 0, ch: 0, sess: 0, gift_ref: true, rep_ref: true, tree: 1 });
    await db.setNow('2027-01-17T00:01:00Z'); // 30 days
    await app.query('SELECT utt.purge_expired()');
    assert.deepEqual(await state(), { rl: 0, ch: 0, sess: 0, gift_ref: false, rep_ref: false, tree: 1 });
    await db.setNow('2027-03-30T23:59:00Z');
    await app.query('SELECT utt.purge_expired()');
    assert.equal((await state()).tree, 1, 'not before 31 March 2027');
    await db.setNow('2027-03-31T00:00:00Z');
    const out = (await one('SELECT utt.purge_expired() AS o')).o;
    assert.ok(out.trees >= 1);
    assert.equal((await db.su.query('SELECT count(*)::int AS n FROM utt.trees')).rows[0].n, 0, 'every tree is gone');
    for (const table of ['gifts', 'owner_sessions', 'tree_reports', 'gift_reports', 'tree_events', 'admin_audit_log']) {
      assert.equal((await db.su.query(`SELECT count(*)::int AS n FROM utt.${table}`)).rows[0].n, 0, `${table} is empty`);
    }
    await db.setNow('2026-12-17T12:00:00Z');
  });

  // ---------------------------------------------------------------- privileges
  test('nothing in utt is executable by PUBLIC; new tables grant the app role nothing directly', async () => {
    const pub = (await db.su.query(`SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'utt' AND has_function_privilege('public', p.oid, 'EXECUTE')`)).rows;
    assert.deepEqual(pub, []);
    for (const table of ['tree_events', 'admins', 'admin_sessions', 'admin_audit_log', 'tree_reports', 'gift_reports', 'used_challenges']) {
      const r = (await db.su.query(`SELECT has_table_privilege('utt_app', $1, 'SELECT') OR has_table_privilege('utt_app', $1, 'INSERT')
        OR has_table_privilege('utt_app', $1, 'UPDATE') OR has_table_privilege('utt_app', $1, 'DELETE') AS any`, [`utt.${table}`])).rows[0];
      assert.equal(r.any, false, table);
    }
    const rls = (await db.su.query(`SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'utt' AND c.relkind = 'r' AND NOT c.relrowsecurity`)).rows;
    assert.deepEqual(rls, [], 'row-level security is on for every table');
  });
});
