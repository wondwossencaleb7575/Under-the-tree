// Migration 0004 (Phase 5): moderation states, the restore path, the moderator
// pause, maintenance mode, aggregate metrics, error records and the admin
// lists. Run in the database as the least-privilege app role, with a
// controllable clock. db.su (superuser) only sets up admins and inspects what
// was stored.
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
const nextSlug = () => `m${String(slugN++).padStart(11, '0')}`.replace(/[ilou]/g, '0');
const BEFORE = '2026-12-17T12:00:00Z';
const CHRISTMAS_MORNING = '2026-12-25T09:00:00Z'; // Addis opened at 21:00Z on the 24th; Pago Pago opens at 11:00Z

async function newTree(app, { tz = 'Africa/Addis_Ababa', name = 'Owner' } = {}) {
  const { rows } = await app.query(
    `INSERT INTO utt.trees (slug, display_name, theme, background, owner_key_hash, owner_timezone)
     VALUES ($1, $2, 'classic', 'forest', $3, $4) RETURNING id, slug, reveal_at`,
    [nextSlug(), name, randomBytes(32), tz],
  );
  const token = randomBytes(32);
  await app.query('INSERT INTO utt.owner_sessions (tree_id, token_hash, expires_at) VALUES ($1,$2,$3)', [rows[0].id, token, '2027-02-01T00:00:00Z']);
  return { ...rows[0], token };
}

async function newGift(app, treeId, { anonymous = true, key = randomUUID() } = {}) {
  const { rows } = await app.query(
    `INSERT INTO utt.gifts (tree_id, idempotency_key, message_enc, sender_name_enc, is_anonymous, category, shape,
                            wrapping_color, ribbon, request_hash, abuse_ref)
     VALUES ($1, $2, $3, $4, $5, 'wish', 'round', 'gold', 'curly', $6, $7)
     ON CONFLICT (tree_id, idempotency_key) DO NOTHING RETURNING id`,
    [treeId, key, Buffer.alloc(40, 0xab), anonymous ? null : Buffer.alloc(40, 0xcd), anonymous, randomBytes(32), randomBytes(32)],
  );
  return rows[0]?.id ?? null;
}

describe('Phase 5 database rules (migration 0004, as utt_app)', () => {
  /** @type {Awaited<ReturnType<typeof createTestDb>>} */
  let db;
  /** @type {import('pg').Client} */
  let app;
  const one = async (sql, params) => (await app.query(sql, params)).rows[0];
  const rows = async (sql, params) => (await app.query(sql, params)).rows;
  const adminId = randomUUID();
  let step = 1000;
  /** A fresh admin session at the current (fake) time. */
  const adminSession = async () => {
    const tok = randomBytes(32);
    const now = (await one('SELECT utt.app_now() AS n')).n;
    const ok = (await one('SELECT utt.admin_start_session($1,$2,$3,$4) AS ok', [adminId, tok, step++, new Date(now.getTime() + 3600_000)])).ok;
    assert.equal(ok, true, 'admin session started');
    return tok;
  };
  const metric = async (name) => Number((await db.su.query('SELECT coalesce(sum(count),0) AS n FROM utt.daily_metrics WHERE metric = $1', [name])).rows[0].n);
  const auditFor = async (target) => (await db.su.query('SELECT action, detail FROM utt.admin_audit_log WHERE target_id = $1 ORDER BY id', [target])).rows;

  before(async () => {
    db = await createTestDb();
    await db.setNow(BEFORE);
    app = await appClient(db);
    await db.su.query("SELECT utt.admin_cli_create($1, 'mod.five', 'scrypt$test$hash', $2)", [adminId, Buffer.alloc(40, 7)]);
  });
  after(async () => {
    await app?.end();
    await db?.drop();
  });

  // ------------------------------------------------------------ reports
  test('R1 new report categories are accepted, unknown ones refused; one active report per gift and per network', async () => {
    await db.setNow(BEFORE);
    const t = await newTree(app);
    const g = await newGift(app, t.id);
    assert.equal((await one("SELECT utt.report_tree($1,'personal_info',NULL,$2) AS r", [t.slug, randomBytes(32)])).r, true);
    assert.equal((await one("SELECT utt.report_tree($1,'impersonation',NULL,$2) AS r", [t.slug, randomBytes(32)])).r, true);
    await expectPgError(app.query("SELECT utt.report_tree($1,'made_up',NULL,$2)", [t.slug, randomBytes(32)]), '23514');
    await db.setNow(CHRISTMAS_MORNING);
    assert.equal((await one("SELECT utt.owner_report_gift($1,$2,'impersonation',NULL) AS r", [t.token, g])).r, true);
    assert.equal((await one("SELECT utt.owner_report_gift($1,$2,'spam','again') AS r", [t.token, g])).r, true, 'same answer');
    const n = (await db.su.query('SELECT count(*)::int AS n FROM utt.gift_reports WHERE gift_id = $1', [g])).rows[0].n;
    assert.equal(n, 1, 'a repeat while the first is active adds nothing');
    // still one while it is under review
    const rid = (await db.su.query('SELECT id FROM utt.gift_reports WHERE gift_id = $1', [g])).rows[0].id;
    const s = await adminSession();
    assert.equal((await one("SELECT utt.admin_gift_action($1,$2,'review',NULL,NULL) AS r", [s, rid])).r, 'reviewing');
    await one("SELECT utt.owner_report_gift($1,$2,'spam',NULL) AS r", [t.token, g]);
    assert.equal((await db.su.query('SELECT count(*)::int AS n FROM utt.gift_reports WHERE gift_id = $1', [g])).rows[0].n, 1);
    // the same network reporting a tree again while its report is under review adds nothing either
    const ref = randomBytes(32);
    await one("SELECT utt.report_tree($1,'spam',NULL,$2) AS r", [t.slug, ref]);
    assert.equal((await one("SELECT utt.admin_tree_action($1,$2,'review',NULL,NULL,NULL) AS r", [s, t.slug])).r, 'reviewing');
    await one("SELECT utt.report_tree($1,'spam',NULL,$2) AS r", [t.slug, ref]);
    assert.equal((await db.su.query('SELECT count(*)::int AS n FROM utt.tree_reports WHERE tree_id = $1 AND reporter_ref = $2', [t.id, ref])).rows[0].n, 1);
  });

  test('R2 pending -> under review -> closed; content readable only while active; reason required; reason and note audited', async () => {
    await db.setNow(BEFORE);
    const t = await newTree(app);
    const g = await newGift(app, t.id, { anonymous: false });
    await db.setNow(CHRISTMAS_MORNING);
    await one("SELECT utt.owner_report_gift($1,$2,'harassment','owner note') AS r", [t.token, g]);
    const rid = (await db.su.query('SELECT id FROM utt.gift_reports WHERE gift_id = $1', [g])).rows[0].id;
    const s = await adminSession();
    assert.equal((await rows('SELECT * FROM utt.admin_reported_gift($1,$2)', [s, rid]))[0].report_status, 'open');
    assert.equal((await one("SELECT utt.admin_gift_action($1,$2,'review',NULL,NULL) AS r", [s, rid])).r, 'reviewing');
    assert.equal((await one("SELECT utt.admin_gift_action($1,$2,'review',NULL,NULL) AS r", [s, rid])).r, null, 'already under review');
    const r = (await db.su.query('SELECT status, review_started_at, review_started_by FROM utt.gift_reports WHERE id = $1', [rid])).rows[0];
    assert.equal(r.status, 'reviewing');
    assert.ok(r.review_started_at instanceof Date);
    assert.equal(r.review_started_by, adminId);
    assert.equal((await rows('SELECT * FROM utt.admin_reported_gift($1,$2)', [s, rid])).length, 1, 'readable while under review');
    // no reason, an unknown reason, or a note over 300 characters: nothing happens
    assert.equal((await one("SELECT utt.admin_gift_action($1,$2,'dismiss',NULL,NULL) AS r", [s, rid])).r, null);
    assert.equal((await one("SELECT utt.admin_gift_action($1,$2,'dismiss','because',NULL) AS r", [s, rid])).r, null);
    assert.equal((await one("SELECT utt.admin_gift_action($1,$2,'dismiss','no_violation',$3) AS r", [s, rid, 'x'.repeat(301)])).r, null);
    assert.equal((await db.su.query('SELECT status FROM utt.gift_reports WHERE id = $1', [rid])).rows[0].status, 'reviewing');
    assert.equal((await one("SELECT utt.admin_gift_action($1,$2,'dismiss','no_violation','Friendly teasing between siblings') AS r", [s, rid])).r, 'dismissed');
    const closed = (await db.su.query('SELECT status, resolved_at, resolved_by, resolution_reason, resolution_note FROM utt.gift_reports WHERE id = $1', [rid])).rows[0];
    assert.deepEqual([closed.status, closed.resolved_by, closed.resolution_reason, closed.resolution_note], ['dismissed', adminId, 'no_violation', 'Friendly teasing between siblings']);
    assert.ok(closed.resolved_at instanceof Date);
    assert.equal((await rows('SELECT * FROM utt.admin_reported_gift($1,$2)', [s, rid])).length, 0, 'closed: the message cannot be read any more');
    const audit = await auditFor(rid);
    assert.deepEqual(audit.map((a) => a.action), ['view_reported_gift', 'gift_report_reviewing', 'view_reported_gift', 'gift_report_dismissed']);
    assert.equal(audit[3].detail.reason, 'no_violation');
    assert.equal(audit[3].detail.note, 'Friendly teasing between siblings');
  });

  test('R3 P5-01: a removed gift can be restored from its closed report; the history shows every step without the message', async () => {
    await db.setNow(BEFORE);
    const t = await newTree(app);
    const g = await newGift(app, t.id);
    await db.setNow(CHRISTMAS_MORNING);
    await one("SELECT utt.owner_report_gift($1,$2,'threat',NULL) AS r", [t.token, g]);
    const rid = (await db.su.query('SELECT id FROM utt.gift_reports WHERE gift_id = $1', [g])).rows[0].id;
    const s = await adminSession();
    assert.equal((await one('SELECT total FROM utt.owner_gift_summary($1)', [t.token])).total, 1);
    assert.equal((await one("SELECT utt.admin_gift_action($1,$2,'remove','threat',NULL) AS r", [s, rid])).r, 'removed_by_admin');
    assert.equal((await one('SELECT total FROM utt.owner_gift_summary($1)', [t.token])).total, 0, 'the owner no longer sees it');
    const before = await one('SELECT * FROM utt.admin_gift_report($1,$2)', [s, rid]);
    assert.equal(before.status, 'actioned');
    assert.equal(before.gift_status, 'removed_by_admin');
    assert.equal(before.resolved_by, 'mod.five');
    const cols = Object.keys(before);
    for (const forbidden of ['message_enc', 'sender_name_enc', 'is_anonymous', 'category', 'abuse_ref', 'request_hash']) {
      assert.ok(!cols.includes(forbidden), `history has no ${forbidden}`);
    }
    // removing again needs an active report; restoring doesn't
    assert.equal((await one("SELECT utt.admin_gift_action($1,$2,'remove','threat',NULL) AS r", [s, rid])).r, null);
    assert.equal((await one("SELECT utt.admin_gift_action($1,$2,'restore',NULL,NULL) AS r", [s, rid])).r, null, 'restore needs a reason too');
    assert.equal((await one("SELECT utt.admin_gift_action($1,$2,'restore','mistake','Misread the context') AS r", [s, rid])).r, 'ok');
    assert.equal((await one("SELECT utt.admin_gift_action($1,$2,'restore','mistake',NULL) AS r", [s, rid])).r, null, 'nothing to restore');
    assert.equal((await one('SELECT total FROM utt.owner_gift_summary($1)', [t.token])).total, 1, 'the owner sees it again');
    const after = await one('SELECT history, gift_status FROM utt.admin_gift_report($1,$2)', [s, rid]);
    assert.equal(after.gift_status, 'ok');
    assert.deepEqual(after.history.map((h) => h.action), ['gift_restored', 'gift_removed']);
    assert.equal(after.history[0].detail.note, 'Misread the context');
  });

  // ------------------------------------------------------------ moderator pause
  test('P1 the moderator pause stops new gifts; the owner cannot undo it; the owner is told; audited', async () => {
    await db.setNow(BEFORE);
    const t = await newTree(app);
    const s = await adminSession();
    assert.ok(await newGift(app, t.id));
    assert.equal((await one("SELECT utt.admin_tree_action($1,$2,'pause_gifts',NULL,NULL,NULL) AS r", [s, t.slug])).r, null, 'needs a reason');
    assert.equal((await one("SELECT utt.admin_tree_action($1,$2,'pause_gifts',NULL,'spam','Bot flood') AS r", [s, t.slug])).r, 'paused');
    assert.equal((await one("SELECT utt.admin_tree_action($1,$2,'pause_gifts',NULL,'spam',NULL) AS r", [s, t.slug])).r, null, 'already paused');
    await expectPgError(newGift(app, t.id), '55000', 'utt:paused');
    // the owner's own resume doesn't reopen it
    await one('SELECT utt.owner_set_gifts_paused($1, true) AS r', [t.token]);
    await one('SELECT utt.owner_set_gifts_paused($1, false) AS r', [t.token]);
    await expectPgError(newGift(app, t.id), '55000', 'utt:paused');
    // nor can the app role flip the column
    await expectPgError(app.query('UPDATE utt.trees SET gifts_paused_by_admin = false WHERE id = $1', [t.id]), '42501');
    const events = (await rows('SELECT event FROM utt.owner_events($1, 20)', [t.token])).map((e) => e.event);
    assert.ok(events.includes('gifts_paused_by_moderators'));
    assert.equal((await one("SELECT utt.admin_tree_action($1,$2,'resume_gifts',NULL,'resolved',NULL) AS r", [s, t.slug])).r, 'resumed');
    assert.ok(await newGift(app, t.id));
    assert.deepEqual((await auditFor(t.id)).map((a) => a.action), ['tree_gifts_paused', 'tree_gifts_resumed']);
    assert.equal((await auditFor(t.id))[0].detail.note, 'Bot flood');
  });

  test('P2 suspend / restore a tree record the reason; dismiss needs an active report; delete still needs the code', async () => {
    await db.setNow(BEFORE);
    const t = await newTree(app);
    const s = await adminSession();
    assert.equal((await one("SELECT utt.admin_tree_action($1,$2,'dismiss',NULL,'no_violation',NULL) AS r", [s, t.slug])).r, null, 'no report to dismiss');
    await one("SELECT utt.report_tree($1,'hate',NULL,$2) AS r", [t.slug, randomBytes(32)]);
    assert.equal((await one("SELECT utt.admin_tree_action($1,$2,'suspend',NULL,'hate','Slur in the name') AS r", [s, t.slug])).r, 'suspended');
    assert.equal((await one("SELECT utt.admin_tree_action($1,$2,'suspend',NULL,'hate',NULL) AS r", [s, t.slug])).r, null, 'already hidden');
    const rep = (await db.su.query('SELECT status, resolution_reason, resolution_note FROM utt.tree_reports WHERE tree_id = $1', [t.id])).rows[0];
    assert.deepEqual(rep, { status: 'actioned', resolution_reason: 'hate', resolution_note: 'Slur in the name' });
    assert.equal((await one("SELECT utt.admin_tree_action($1,$2,'unsuspend',NULL,'resolved','Owner renamed it') AS r", [s, t.slug])).r, 'active');
    assert.equal((await one("SELECT utt.admin_tree_action($1,$2,'delete',$2,NULL,NULL) AS r", [s, t.slug])).r, null, 'delete needs a reason');
    assert.equal((await one("SELECT utt.admin_tree_action($1,$2,'delete','nope','hate',NULL) AS r", [s, t.slug])).r, null);
    assert.equal((await one("SELECT utt.admin_tree_action($1,$2,'delete',$2,'hate',NULL) AS r", [s, t.slug])).r, 'deleted');
    const audit = await auditFor(t.id);
    assert.deepEqual(audit.map((a) => a.action), ['tree_suspended', 'tree_unsuspended', 'tree_deleted']);
    assert.equal(audit[0].detail.reason, 'hate');
  });

  // ------------------------------------------------------------ maintenance
  test('MT1 maintenance refuses new trees and gifts in the database; nothing is opened early; audited', async () => {
    await db.setNow('2026-12-24T20:59:59Z'); // one second before Addis midnight
    const t = await newTree(app);
    const g = await newGift(app, t.id);
    const s = await adminSession();
    assert.deepEqual(await one('SELECT * FROM utt.service_state()'), { maintenance: false, message: null });
    assert.equal((await one('SELECT utt.admin_set_maintenance($1, true, $2) AS ok', [s, 'Upgrading, back by 10:00 UTC'])).ok, true);
    assert.deepEqual(await one('SELECT * FROM utt.service_state()'), { maintenance: true, message: 'Upgrading, back by 10:00 UTC' });
    await expectPgError(newTree(app), '55000', 'utt:maintenance');
    await expectPgError(newGift(app, t.id), '55000', 'utt:maintenance');
    // still sealed: maintenance never opens anything
    assert.equal((await one('SELECT revealed FROM utt.owner_gift_summary($1)', [t.token])).revealed, false);
    assert.equal((await one('SELECT utt.owner_open_gift($1,$2) AS r', [t.token, g])).r, false);
    // the app role can't switch it off by writing the table
    await expectPgError(app.query('UPDATE utt.settings SET maintenance = false'), '42501');
    await expectPgError(app.query('SELECT * FROM utt.settings'), '42501');
    // owner tokens and forged tokens can't switch it
    assert.equal((await one('SELECT utt.admin_set_maintenance($1, false, NULL) AS ok', [t.token])).ok, false);
    assert.equal((await one('SELECT utt.admin_set_maintenance($1, false, NULL) AS ok', [randomBytes(32)])).ok, false);
    assert.equal((await one('SELECT utt.admin_set_maintenance($1, true, $2) AS ok', [s, 'x'.repeat(201)])).ok, false, 'message too long');
    assert.equal((await one('SELECT utt.admin_set_maintenance($1, false, NULL) AS ok', [s])).ok, true);
    assert.ok(await newGift(app, t.id));
    const audit = (await db.su.query("SELECT action, target_type, detail FROM utt.admin_audit_log WHERE action LIKE 'maintenance%' ORDER BY id")).rows;
    assert.deepEqual(audit.map((a) => a.action), ['maintenance_on', 'maintenance_off']);
    assert.equal(audit[0].target_type, 'settings');
  });

  // ------------------------------------------------------------ metrics
  test('A1 daily counts come from triggers: trees, accepted gifts (retries not counted), openings, reports, deletions', async () => {
    await db.setNow(BEFORE);
    const base = {
      tree_created: await metric('tree_created'), gift_accepted: await metric('gift_accepted'), gift_opened: await metric('gift_opened'),
      tree_report: await metric('tree_report'), gift_report: await metric('gift_report'), tree_deleted: await metric('tree_deleted'),
    };
    const t = await newTree(app);
    const key = randomUUID();
    const g = await newGift(app, t.id, { key });
    assert.equal(await newGift(app, t.id, { key }), null, 'a retry stores nothing');
    await newGift(app, t.id);
    await one("SELECT utt.report_tree($1,'spam',NULL,$2) AS r", [t.slug, randomBytes(32)]);
    await db.setNow(CHRISTMAS_MORNING);
    assert.equal((await one('SELECT utt.owner_open_gift($1,$2) AS r', [t.token, g])).r, true);
    assert.equal((await one('SELECT utt.owner_open_gift($1,$2) AS r', [t.token, g])).r, true, 'opening twice');
    await one("SELECT utt.owner_report_gift($1,$2,'spam',NULL) AS r", [t.token, g]);
    await one('SELECT utt.owner_delete_tree($1) AS r', [t.token]);
    assert.equal(await metric('tree_created') - base.tree_created, 1);
    assert.equal(await metric('gift_accepted') - base.gift_accepted, 2);
    assert.equal(await metric('gift_opened') - base.gift_opened, 1, 'opened once, counted once');
    assert.equal(await metric('tree_report') - base.tree_report, 1);
    assert.equal(await metric('gift_report') - base.gift_report, 1);
    assert.equal(await metric('tree_deleted') - base.tree_deleted, 1);
    // the counts are bare numbers: no tree, gift, network or session in them
    // (id is the row's own sequence number, linked to nothing)
    const cols = (await db.su.query("SELECT column_name FROM information_schema.columns WHERE table_schema = 'utt' AND table_name = 'daily_metrics' ORDER BY ordinal_position")).rows.map((r) => r.column_name);
    assert.deepEqual(cols, ['id', 'day', 'metric', 'count']);
  });

  test('A3 counting never makes one gift wait for another: an open transaction does not block other gifts', async () => {
    await db.setNow(BEFORE);
    const t1 = await newTree(app);
    const t2 = await newTree(app);
    const slow = await appClient(db);
    try {
      await slow.query('BEGIN');
      await slow.query("SET LOCAL lock_timeout = '2s'");
      await newGift(slow, t1.id); // counted, not committed
      // a second sender, on another connection, must not wait for the first
      await app.query("SET lock_timeout = '2s'");
      const before = await metric('gift_accepted');
      assert.ok(await newGift(app, t2.id), 'placed while the other transaction is still open');
      assert.equal(await metric('gift_accepted'), before + 1);
      await slow.query('COMMIT');
      assert.equal(await metric('gift_accepted'), before + 2);
    } finally {
      await app.query('RESET lock_timeout');
      await slow.query('ROLLBACK').catch(() => {});
      await slow.end();
    }
  });

  test('A4 the daily purge folds past days into one row per event, keeping the totals', async () => {
    await db.setNow('2026-12-18T10:00:00Z');
    const t = await newTree(app);
    for (let i = 0; i < 3; i++) await newGift(app, t.id);
    const rowsFor = async (day) => (await db.su.query("SELECT count(*)::int AS n, coalesce(sum(count),0)::int AS total FROM utt.daily_metrics WHERE day = $1 AND metric = 'gift_accepted'", [day])).rows[0];
    const before = await rowsFor('2026-12-18');
    assert.ok(before.n >= 3, 'one row per counted statement');
    await app.query('SELECT utt.purge_expired()');
    assert.equal((await rowsFor('2026-12-18')).n, before.n, "today's rows are left alone");
    await db.setNow('2026-12-19T00:05:00Z');
    const r = (await one('SELECT utt.purge_expired() AS r')).r;
    assert.ok(r.metrics_compacted >= 1);
    const after = await rowsFor('2026-12-18');
    assert.deepEqual(after, { n: 1, total: before.total }, 'one row, same total');
    await db.setNow(BEFORE);
  });

  test('A2 the app may count only its two events, and cannot read or write the counts directly', async () => {
    const before = await metric('reveal_visit');
    await app.query("SELECT utt.count_event('reveal_visit')");
    await app.query("SELECT utt.count_event('gift_rejected')");
    assert.equal(await metric('reveal_visit'), before + 1);
    await expectPgError(app.query("SELECT utt.count_event('tree_created')"), '22023');
    await expectPgError(app.query("SELECT utt.metric_add('tree_created', 1000)"), '42501');
    await expectPgError(app.query('SELECT * FROM utt.daily_metrics'), '42501');
    await expectPgError(app.query("INSERT INTO utt.daily_metrics (day, metric, count) VALUES (current_date, 'tree_created', 5)"), '42501');
  });

  test('E1 error records keep a route pattern and request id only; odd input is refused; a flood is capped at 300 rows per 10 minutes', async () => {
    await db.setNow(BEFORE);
    const req = randomUUID();
    await app.query("SELECT utt.record_error(500, 'server_error', '/tree/:slug', $1)", [req]);
    const stored = (await db.su.query('SELECT status, code, route, req_id FROM utt.error_events WHERE req_id = $1', [req])).rows;
    assert.deepEqual(stored, [{ status: 500, code: 'server_error', route: '/tree/:slug', req_id: req }]);
    await expectPgError(app.query("SELECT utt.record_error(500, 'server_error', '/tree/abc?message=hello there', $1)", [randomUUID()]), '23514');
    await expectPgError(app.query("SELECT utt.record_error(404, 'not_found', '/x', $1)", [randomUUID()]), '23514');
    await expectPgError(app.query("SELECT utt.record_error(500, 'Bad Code!', '/x', $1)", [randomUUID()]), '23514');
    await expectPgError(app.query('SELECT * FROM utt.error_events'), '42501');
    const errorsBefore = await metric('server_error');
    await db.setNow('2026-12-17T13:00:00Z');
    for (let i = 0; i < 305; i += 1) await app.query("SELECT utt.record_error(500, 'server_error', 'unmatched', $1)", [randomUUID()]);
    const n = (await db.su.query("SELECT count(*)::int AS n FROM utt.error_events WHERE created_at = '2026-12-17T13:00:00Z'")).rows[0].n;
    assert.equal(n, 300, 'stored up to the cap');
    assert.equal(await metric('server_error') - errorsBefore, 305, 'but every one is counted');
  });

  // ------------------------------------------------------------ admin lists
  test('L1 the overview matches the real rows and holds numbers only; non-admins get nothing', async () => {
    await db.setNow(BEFORE);
    const s = await adminSession();
    const o = (await one('SELECT utt.admin_overview($1) AS o', [s])).o;
    const real = (await db.su.query(`SELECT (SELECT count(*) FROM utt.trees)::int AS trees,
        (SELECT count(*) FROM utt.trees WHERE status = 'suspended')::int AS hidden,
        (SELECT count(*) FROM utt.gifts)::int AS gifts, (SELECT count(*) FROM utt.gifts WHERE status = 'removed_by_admin')::int AS removed,
        (SELECT count(*) FROM utt.gifts WHERE opened_at IS NOT NULL)::int AS opened,
        (SELECT count(*) FROM utt.gift_reports WHERE status = 'dismissed')::int AS dismissed`)).rows[0];
    assert.equal(o.trees.total, real.trees);
    assert.equal(o.trees.hidden, real.hidden);
    assert.equal(o.gifts.stored, real.gifts);
    assert.equal(o.gifts.removed, real.removed);
    assert.equal(o.gifts.opened, real.opened);
    assert.equal(o.gift_reports.dismissed, real.dismissed);
    assert.equal(o.totals.tree_created, await metric('tree_created'));
    assert.equal(o.maintenance, false);
    assert.ok(Array.isArray(o.daily) && o.daily.length > 0);
    assert.doesNotMatch(JSON.stringify(o), /message|sender|key|token|slug|display_name/i);
    for (const tok of [randomBytes(32), (await newTree(app)).token]) {
      assert.equal((await one('SELECT utt.admin_overview($1) AS o', [tok])).o, null);
      assert.equal((await rows('SELECT * FROM utt.admin_recent_errors($1, 10)', [tok])).length, 0);
      assert.equal((await rows("SELECT * FROM utt.admin_trees($1, NULL, 'all', 10, 0)", [tok])).length, 0);
      assert.equal((await rows("SELECT * FROM utt.admin_reports($1, 'all', 'all', 'all', 10, 0)", [tok])).length, 0);
      assert.equal((await rows('SELECT * FROM utt.admin_audit_page($1, NULL, NULL, 10)', [tok])).length, 0);
      assert.equal((await rows('SELECT * FROM utt.admin_gift_report($1, $2)', [tok, randomUUID()])).length, 0);
    }
    const errs = await rows('SELECT * FROM utt.admin_recent_errors($1, 5)', [s]);
    assert.equal(errs.length, 5);
    assert.deepEqual(Object.keys(errs[0]), ['created_at', 'status', 'code', 'route', 'req_id']);
  });

  test('L2 trees: search by code or name (wildcards are literal), filters, paging; public fields and counts only', async () => {
    await db.setNow(BEFORE);
    const s = await adminSession();
    const marta = await newTree(app, { name: 'Marta Kebede' });
    await newTree(app, { name: 'MARTHA' });
    const pct = await newTree(app, { name: '100% Joy' });
    await newGift(app, marta.id);
    await newGift(app, marta.id);
    const search = async (q, filter = 'all', limit = 50, offset = 0) => rows('SELECT * FROM utt.admin_trees($1,$2,$3,$4,$5)', [s, q, filter, limit, offset]);
    const bySlug = await search(marta.slug.toUpperCase());
    assert.equal(bySlug.length, 1);
    assert.equal(bySlug[0].display_name, 'Marta Kebede');
    assert.equal(bySlug[0].gift_count, 2);
    assert.deepEqual((await search('mart')).map((r) => r.display_name).sort(), ['MARTHA', 'Marta Kebede']);
    assert.deepEqual((await search('%')).map((r) => r.slug), [pct.slug], '"%" matches only names with a "%" in them');
    assert.equal((await search('_')).length, 0, '"_" is literal too');
    assert.equal((await search('x'.repeat(61))).length, 0, 'over-long query: nothing');
    assert.equal((await search(null, 'bogus')).length, 0, 'unknown filter: nothing');
    const cols = Object.keys(bySlug[0]);
    for (const secret of ['owner_key_hash', 'token_hash', 'id', 'owner_timezone']) assert.ok(!cols.includes(secret), `no ${secret}`);
    // filters
    await one("SELECT utt.admin_tree_action($1,$2,'pause_gifts',NULL,'spam',NULL) AS r", [s, pct.slug]);
    assert.ok((await search(null, 'paused')).some((r) => r.slug === pct.slug));
    assert.ok(!(await search(null, 'hidden')).some((r) => r.slug === pct.slug));
    await one("SELECT utt.report_tree($1,'spam',NULL,$2) AS r", [marta.slug, randomBytes(32)]);
    const reported = await search(null, 'reported');
    assert.ok(reported.some((r) => r.slug === marta.slug && r.active_reports === 1));
    // newest first, paged
    const page1 = await search(null, 'all', 2, 0);
    const page2 = await search(null, 'all', 2, 2);
    assert.equal(page1.length, 2);
    assert.ok(page1[0].created_at >= page1[1].created_at);
    assert.ok(!page2.some((r) => page1.some((p) => p.slug === r.slug)), 'pages do not overlap');
  });

  test('L3 reports: filter by kind, status and category; active first; no message text anywhere', async () => {
    await db.setNow(BEFORE);
    const s = await adminSession();
    const all = await rows("SELECT * FROM utt.admin_reports($1,'all','all','all',100,0)", [s]);
    assert.ok(all.length >= 4);
    const firstClosed = all.findIndex((r) => !['open', 'reviewing'].includes(r.status));
    const lastActive = all.map((r) => ['open', 'reviewing'].includes(r.status)).lastIndexOf(true);
    assert.ok(firstClosed === -1 || lastActive < firstClosed, 'active reports come first');
    const gifts = await rows("SELECT * FROM utt.admin_reports($1,'gift','closed','all',100,0)", [s]);
    assert.ok(gifts.length > 0 && gifts.every((r) => r.kind === 'gift' && ['actioned', 'dismissed'].includes(r.status)));
    const imp = await rows("SELECT * FROM utt.admin_reports($1,'all','all','impersonation',100,0)", [s]);
    assert.ok(imp.length > 0 && imp.every((r) => r.reason === 'impersonation'));
    assert.equal((await rows("SELECT * FROM utt.admin_reports($1,'all','bogus','all',100,0)", [s])).length, 0);
    assert.equal((await rows("SELECT * FROM utt.admin_reports($1,'all','all','bogus',100,0)", [s])).length, 0);
    const cols = (await app.query("SELECT * FROM utt.admin_reports($1,'all','all','all',1,0)", [s])).fields.map((f) => f.name);
    assert.ok(!cols.some((c) => /message|sender|anonymous|category|reporter/.test(c)), cols.join(','));
  });

  test('L4 activity log: newest first, paged by id, filtered by action', async () => {
    const s = await adminSession();
    const page = await rows('SELECT * FROM utt.admin_audit_page($1, NULL, NULL, 5)', [s]);
    assert.equal(page.length, 5);
    assert.ok(page[0].id > page[4].id);
    const next = await rows('SELECT * FROM utt.admin_audit_page($1, $2, NULL, 5)', [s, page[4].id]);
    assert.ok(next.every((r) => r.id < page[4].id));
    const logins = await rows("SELECT * FROM utt.admin_audit_page($1, NULL, 'login', 100)", [s]);
    assert.ok(logins.length > 0 && logins.every((r) => r.action === 'login'));
  });

  // ------------------------------------------------------------ retention, privileges
  test('X1 the purge removes error records after 30 days and the daily counts on 31 March 2027', async () => {
    await db.setNow('2027-01-20T00:00:00Z');
    await app.query('SELECT utt.purge_expired()');
    assert.equal((await db.su.query("SELECT count(*)::int AS n FROM utt.error_events WHERE created_at < '2026-12-21'")).rows[0].n, 0);
    assert.ok((await db.su.query('SELECT count(*)::int AS n FROM utt.daily_metrics')).rows[0].n > 0, 'counts kept until the end date');
    await db.setNow('2027-03-31T00:00:01Z');
    let more = true;
    while (more) more = (await one('SELECT utt.purge_expired() AS r')).r.more;
    assert.equal((await db.su.query('SELECT count(*)::int AS n FROM utt.daily_metrics')).rows[0].n, 0);
    await db.setNow(BEFORE);
  });

  test('X2 privileges: new tables have no grants, internal functions are not callable, nothing is executable by PUBLIC', async () => {
    for (const table of ['settings', 'daily_metrics', 'error_events']) {
      const g = (await db.su.query("SELECT count(*)::int AS n FROM information_schema.role_table_grants WHERE table_schema = 'utt' AND table_name = $1 AND grantee = 'utt_app'", [table])).rows[0].n;
      assert.equal(g, 0, `${table}: no table grants`);
      const rls = (await db.su.query("SELECT relrowsecurity FROM pg_class WHERE oid = ('utt.' || $1)::regclass", [table])).rows[0].relrowsecurity;
      assert.equal(rls, true, `${table}: row level security on`);
    }
    for (const fn of ['metric_add(text,bigint)', 'metrics_compact()', 'metrics_count_rows()', 'metrics_gift_opened()', 'admin_check(bytea)', 'admin_audit(uuid,text,text,text,uuid,jsonb)']) {
      const ok = (await db.su.query(`SELECT has_function_privilege('utt_app', 'utt.${fn}', 'EXECUTE') AS ok`)).rows[0].ok;
      assert.equal(ok, false, `utt_app cannot run ${fn}`);
    }
    const pub = (await db.su.query(`SELECT p.proname FROM pg_proc p WHERE p.pronamespace = 'utt'::regnamespace
       AND has_function_privilege('public', p.oid, 'EXECUTE')`)).rows;
    assert.deepEqual(pub, [], 'no utt function is executable by PUBLIC');
    // the old signatures are gone, so nothing can call them without a reason
    const old = (await db.su.query(`SELECT count(*)::int AS n FROM pg_proc WHERE pronamespace = 'utt'::regnamespace
       AND ((proname = 'admin_tree_action' AND pronargs = 4) OR (proname = 'admin_gift_action' AND pronargs = 3))`)).rows[0].n;
    assert.equal(old, 0);
  });
});
