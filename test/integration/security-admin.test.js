// Phase 3 admin tests: no access without an admin session, no escalation
// from visitor or owner, password + TOTP login with replay protection and
// limits, moderation actions, and the append-only audit log.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { openGiftsForOwner } from '../../src/domain/opening.js';
import { hashToken } from '../../src/security/crypto.js';
import { adminLogin, adminToken, currentCode, makeAdmin, resetTotpStep } from '../helpers/admin.js';
import { startTestApp } from '../helpers/app.js';
import { appClient } from '../helpers/db.js';
import { client, createTree, field, mint, placeGift } from '../helpers/http.js';

let t;
let mod; let mod2;
let owner;
const audit = async (action) => (await t.db.su.query('SELECT * FROM utt.admin_audit_log WHERE action = $1 ORDER BY id', [action])).rows;
// Signs in for tests that are about something else. Login limits have their
// own test, so their counters are cleared here (test database only).
const signedIn = async (admin) => {
  await resetTotpStep(t, admin);
  await t.db.su.query("DELETE FROM utt.rate_limits WHERE key LIKE 'adminLogin%'");
  const { c, res } = await adminLogin(t, admin);
  assert.equal(res.status, 303, 'login');
  return c;
};

before(async () => {
  t = await startTestApp();
  mod = await makeAdmin(t, 'mod.one');
  mod2 = await makeAdmin(t, 'mod-two');
  const c = client(t.base);
  owner = { c, ...(await createTree(t, c, { display_name: 'Reported' })) };
});
after(async () => { await t.db.setNow(null); await t.stop(); });

test('unauthenticated and public users get no admin data and can take no admin action', async () => {
  const v = client(t.base);
  const home = await v.get('/admin');
  assert.equal(home.status, 200);
  assert.match(home.text, /Moderator sign-in/);
  assert.doesNotMatch(home.text, /Moderation queue|Reported/);
  assert.equal(home.headers.get('cache-control'), 'no-store');
  assert.match(home.headers.get('x-robots-tag'), /noindex/);
  for (const p of ['/admin/audit', '/admin/trees', '/admin/reports', '/admin/settings', `/admin/trees/${owner.slug}`, `/admin/find?tree=${owner.slug}`, `/admin/gift-reports/${crypto.randomUUID()}`]) {
    const r = await v.get(p);
    assert.equal(r.status, 303, p);
    assert.equal(r.headers.get('location'), '/admin');
  }
  for (const p of [`/admin/trees/${owner.slug}/suspend`, `/admin/trees/${owner.slug}/delete`, `/admin/gift-reports/${crypto.randomUUID()}/remove`, '/admin/sign-out', '/admin/settings/maintenance']) {
    const r = await v.post(p, { form: { form_token: mint(t.config, 'admin', mod.id), confirm: owner.slug, reason: 'spam', maintenance: 'on' } });
    assert.equal(r.status, 401, p);
  }
  // a forged admin cookie is just as useless
  const forged = await client(t.base).get('/admin/audit', { headers: { Cookie: `utt_admin=${'A'.repeat(43)}` } });
  assert.equal(forged.status, 303);
  assert.equal((await t.db.su.query("SELECT status FROM utt.trees WHERE id = $1", [owner.treeId])).rows[0].status, 'active');
});

test('an owner cannot become an admin: owner cookies and owner tokens grant nothing', async () => {
  const ownerCookie = owner.c.jar.get('utt_s');
  const asAdmin = await client(t.base).get('/admin/audit', { headers: { Cookie: `utt_admin=${ownerCookie}` } });
  assert.equal(asAdmin.status, 303, 'owner session token is not an admin session');
  const r = await owner.c.post(`/admin/trees/${owner.slug}/suspend`, { form: { form_token: owner.ownerToken } });
  assert.equal(r.status, 401);
  // a signed-in admin with an owner-purpose token is refused too (tokens are bound to purpose and admin)
  const c = await signedIn(mod);
  assert.equal((await c.post(`/admin/trees/${owner.slug}/suspend`, { form: { form_token: owner.ownerToken } })).status, 403);
  assert.equal((await c.post(`/admin/trees/${owner.slug}/suspend`, { form: { form_token: mint(t.config, 'admin', mod2.id) } })).status, 403, "another admin's token");
  assert.equal((await t.db.su.query("SELECT status FROM utt.trees WHERE id = $1", [owner.treeId])).rows[0].status, 'active');
});

test('login: password and current TOTP code; cookie is HttpOnly, SameSite=Strict, 8 hours; audited', async () => {
  await resetTotpStep(t, mod);
  const before = (await audit('login')).length;
  const { c, res } = await adminLogin(t, mod);
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('location'), '/admin');
  const set = res.headers.getSetCookie().find((s) => s.startsWith('utt_admin='));
  assert.match(set, /; Path=\/; HttpOnly; SameSite=Strict; Max-Age=28800$/);
  const q = await c.get('/admin');
  assert.match(q.text, /Overview<\/h1>/);
  assert.match(q.text, /Signed in as <strong>mod\.one/);
  assert.equal((await audit('login')).length, before + 1);
  const row = (await t.db.su.query('SELECT token_hash FROM utt.admin_sessions WHERE admin_id = $1 AND revoked_at IS NULL', [mod.id])).rows[0];
  assert.equal(row.token_hash.length, 32, 'only a hash of the session token is stored');
});

test('login failures look identical; unknown users are not recorded; codes cannot be replayed', async () => {
  const generic = /That sign-in did not work/;
  await resetTotpStep(t, mod);
  const failedBefore = (await audit('login_failed')).length;
  const cases = [
    { password: 'wrong-password-123' },
    { code: '000000' === currentCode(mod) ? '111111' : '000000' },
    { code: currentCode(mod, -3) },
    { code: 'abcdef' },
  ];
  for (const o of cases) {
    const { res } = await adminLogin(t, mod, o);
    assert.equal(res.status, 401);
    assert.match(res.text, generic);
    assert.equal(res.headers.getSetCookie().filter((s) => s.startsWith('utt_admin=')).length, 0);
  }
  assert.equal((await audit('login_failed')).length, failedBefore + cases.length, 'failures for a real admin are audited');
  const unknown = await adminLogin(t, mod, { username: 'nobody.here' });
  assert.equal(unknown.res.status, 401);
  assert.match(unknown.res.text, generic);
  const injected = await adminLogin(t, mod, { username: "admin' OR '1'='1" });
  assert.equal(injected.res.status, 401);
  assert.equal((await audit('login_failed')).length, failedBefore + cases.length, 'unknown names are never stored');
  // the same code twice: the second login is refused (time step already used)
  const code = currentCode(mod);
  assert.equal((await adminLogin(t, mod, { code })).res.status, 303);
  const replay = await adminLogin(t, mod, { code });
  assert.equal(replay.res.status, 401);
  // a disabled admin cannot sign in, and their sessions end
  const tmp = await makeAdmin(t, 'temp.mod');
  const tc = await signedIn(tmp);
  await t.db.su.query('SELECT utt.admin_cli_disable($1)', ['temp.mod']);
  assert.equal((await tc.get('/admin/audit')).status, 303);
  await resetTotpStep(t, tmp);
  assert.equal((await adminLogin(t, tmp)).res.status, 401);
});

test('login limits: 5 per 15 minutes per network, 10 per hour per username across networks', async () => {
  const ip = client(t.base, { ip: '192.0.2.201' });
  let last;
  for (let i = 0; i < 6; i++) last = (await adminLogin(t, mod2, { c: ip, password: `nope-${i}-xxxxxxxx` })).res;
  assert.equal(last.status, 429);
  assert.ok(Number(last.headers.get('retry-after')) > 0);
  // per username: 10 per hour, whatever the network; the right password is refused after that
  const victim = await makeAdmin(t, 'victim.mod');
  for (let i = 0; i < 10; i++) await adminLogin(t, victim, { password: `guess-${i}-xxxxxxxx` });
  await resetTotpStep(t, victim);
  const blocked = await adminLogin(t, victim);
  assert.equal(blocked.res.status, 429, 'locked for the hour (documented: the CLI can still manage accounts)');
  // forged login forms are refused before anything else
  assert.equal((await client(t.base).post('/admin/login', { form: { form_token: 'x.y', username: mod.username, password: mod.password, code: currentCode(mod) } })).status, 403);
  assert.equal((await client(t.base).post('/admin/login', { form: { form_token: mint(t.config, 'admin-login', 'login'), username: mod.username }, headers: { Origin: 'https://evil.example' } })).status, 403);
});

test('admin sessions: one at a time, 30 minutes idle, 8 hours at most, sign-out revokes in the database', async () => {
  const first = await signedIn(mod);
  const second = await signedIn(mod);
  assert.equal((await first.get('/admin/audit')).status, 303, 'a new sign-in ends the older session');
  assert.equal((await second.get('/admin/audit')).status, 200);
  const now = await t.store.now();
  await t.db.setNow(new Date(now.getTime() + 29 * 60_000));
  assert.equal((await second.get('/admin/audit')).status, 200, 'active within 30 minutes');
  await t.db.setNow(new Date(now.getTime() + 60 * 60_000));
  assert.equal((await second.get('/admin/audit')).status, 303, 'idle for over 30 minutes');
  await t.db.setNow(null);
  // 8 hours absolute, even when active
  const c = await signedIn(mod);
  const start = await t.store.now();
  for (let m = 25; m <= 8 * 60; m += 25) {
    await t.db.setNow(new Date(start.getTime() + m * 60_000));
    assert.equal((await c.get('/admin')).text.includes('Overview</h1>'), true, `minute ${m}`);
  }
  await t.db.setNow(new Date(start.getTime() + 8 * 3600_000 + 60_000));
  assert.match((await c.get('/admin')).text, /Moderator sign-in/);
  await t.db.setNow(null);
  const d = await signedIn(mod);
  const cookie = d.jar.get('utt_admin');
  const out = await d.post('/admin/sign-out', { form: { form_token: await adminToken(d) } });
  assert.equal(out.status, 303);
  assert.equal((await client(t.base).get('/admin/audit', { headers: { Cookie: `utt_admin=${cookie}` } })).status, 303, 'old cookie dead');
  assert.ok((await audit('logout')).length >= 1);
});

test('tree moderation: report, suspend (public 404, owner notice), restore, delete only with confirmation; all audited', async () => {
  const visitor = client(t.base);
  const page = await visitor.get(`/tree/${owner.slug}/report`);
  await new Promise((r) => setTimeout(r, 1050));
  const rep = await visitor.post(`/tree/${owner.slug}/report`, { form: { form_token: field(page.text, 'form_token'), reason: 'harassment', note: '<script>alert(1)</script> mean words' } });
  assert.equal(rep.status, 200);
  const c = await signedIn(mod);
  const q = await c.get('/admin');
  assert.match(q.text, /Reported/);
  assert.match(q.text, /harassment/);
  const detail = await c.get(`/admin/trees/${owner.slug}`);
  assert.match(detail.text, /&lt;script&gt;alert\(1\)&lt;\/script&gt; mean words/, 'report notes are escaped');
  assert.doesNotMatch(detail.text, /<script>alert/);
  const tok = await adminToken(c);
  const noReason = await c.post(`/admin/trees/${owner.slug}/suspend`, { form: { form_token: tok } });
  assert.equal(noReason.status, 422, 'hiding a tree needs a recorded reason');
  const s = await c.post(`/admin/trees/${owner.slug}/suspend`, { form: { form_token: tok, reason: 'harassment' } });
  assert.equal(s.status, 303);
  assert.equal((await client(t.base).get(`/tree/${owner.slug}`)).status, 404);
  assert.match((await owner.c.get('/my-tree')).text, /Your tree is suspended/);
  assert.match((await owner.c.get('/my-tree')).text, /Tree suspended by our moderators/);
  const a = (await audit('tree_suspended')).at(-1);
  assert.equal(a.admin_username, 'mod.one');
  assert.equal(a.target_id, owner.treeId);
  assert.equal(a.detail.slug, owner.slug);
  assert.equal(a.detail.reason, 'harassment');
  assert.equal((await c.post(`/admin/trees/${owner.slug}/unsuspend`, { form: { form_token: tok, reason: 'resolved' } })).status, 303);
  assert.equal((await client(t.base).get(`/tree/${owner.slug}`)).status, 200);
  assert.equal((await audit('tree_unsuspended')).length, 1);
  // delete needs the code typed again
  const victim = await createTree(t, client(t.base), { display_name: 'ToDelete' });
  const wrong = await c.post(`/admin/trees/${victim.slug}/delete`, { form: { form_token: tok, confirm: 'nope', reason: 'spam' } });
  assert.equal(wrong.status, 422);
  assert.equal((await client(t.base).get(`/tree/${victim.slug}`)).status, 200);
  const del = await c.post(`/admin/trees/${victim.slug}/delete`, { form: { form_token: tok, confirm: victim.slug.toUpperCase(), reason: 'spam' } });
  assert.equal(del.status, 303);
  assert.equal((await client(t.base).get(`/tree/${victim.slug}`)).status, 404);
  const d = (await audit('tree_deleted')).at(-1);
  assert.equal(d.target_id, victim.treeId, 'the audit row outlives the tree');
  // unknown actions and trees
  assert.equal((await c.post(`/admin/trees/${owner.slug}/promote`, { form: { form_token: tok, reason: 'spam' } })).status, 404);
  assert.equal((await c.post('/admin/trees/zzzzzzzzzzzz/suspend', { form: { form_token: tok, reason: 'spam' } })).status, 404);
  assert.equal((await c.get("/admin/trees/' OR 1=1")).status, 404);
});

test('gift moderation: messages readable only while a report is open, every view audited, anonymous stays anonymous', async () => {
  await placeGift(t, client(t.base, { ip: '203.0.113.240' }), owner.slug, { message: 'Abusive anonymous text' });
  await placeGift(t, client(t.base), owner.slug, { message: 'A kind signed note', sender_mode: 'signed', sender_name: 'Kind Person' });
  await t.db.setNow('2027-01-07T12:00:00Z');
  const sess = { treeId: owner.treeId, tokenHash: hashToken(owner.c.jar.get('utt_s')) };
  const opened = await openGiftsForOwner({ config: t.config, store: t.store }, sess);
  const bad = opened.find((g) => g.message === 'Abusive anonymous text');
  assert.equal(await t.store.ownerReportGift(sess.tokenHash, bad.id, 'harassment', 'please look'), true);
  // another owner cannot report this gift
  const other = client(t.base);
  await t.db.setNow(null);
  const o2 = await createTree(t, other);
  await t.db.setNow('2027-01-07T12:00:00Z');
  assert.equal(await t.store.ownerReportGift(hashToken(other.jar.get('utt_s')), bad.id, 'spam', null), false);
  void o2;
  const reportId = (await t.db.su.query('SELECT id FROM utt.gift_reports WHERE gift_id = $1', [bad.id])).rows[0].id;
  const c = await signedIn(mod2);
  const q = await c.get('/admin');
  assert.doesNotMatch(q.text, /Abusive anonymous text/, 'the queue never shows message text');
  const views = (await audit('view_reported_gift')).length;
  const page = await c.get(`/admin/gift-reports/${reportId}`);
  assert.equal(page.status, 200);
  assert.match(page.text, /Abusive anonymous text/);
  assert.match(page.text, /Anonymous: no name was given\. This console never shows anything about the sender\./);
  assert.doesNotMatch(page.text, /untraceable/i);
  assert.doesNotMatch(page.text, /203\.0\.113\.240/);
  assert.equal(page.headers.get('cache-control'), 'no-store');
  assert.equal((await audit('view_reported_gift')).length, views + 1);
  const tok = await adminToken(c);
  assert.equal((await c.post(`/admin/gift-reports/${reportId}/remove`, { form: { form_token: tok } })).status, 422, 'removing needs a recorded reason');
  assert.equal((await c.post(`/admin/gift-reports/${reportId}/remove`, { form: { form_token: tok, reason: 'harassment' } })).status, 303);
  const after = await openGiftsForOwner({ config: t.config, store: t.store }, sess);
  assert.ok(!after.some((g) => g.id === bad.id), 'removed gifts are not opened');
  assert.equal((await audit('gift_removed')).at(-1).target_id, bad.id);
  // the report is closed now: its history page stays (so the gift can be
  // restored, P5-01) but the message can no longer be read, and reading it is not audited again
  const viewsBefore = (await audit('view_reported_gift')).length;
  const closed = await c.get(`/admin/gift-reports/${reportId}`);
  assert.equal(closed.status, 200);
  assert.doesNotMatch(closed.text, /Abusive anonymous text/);
  assert.match(closed.text, /Restore gift/);
  assert.equal((await audit('view_reported_gift')).length, viewsBefore);
  assert.equal((await c.post(`/admin/gift-reports/${reportId}/restore`, { form: { form_token: tok, reason: 'mistake' } })).status, 303);
  assert.equal((await openGiftsForOwner({ config: t.config, store: t.store }, sess)).length, opened.length);
  assert.equal((await c.post(`/admin/gift-reports/${reportId}/dismiss`, { form: { form_token: tok, reason: 'no_violation' } })).status, 409, 'nothing open to dismiss');
  assert.equal((await c.get('/admin/gift-reports/not-a-uuid')).status, 404);
  await t.db.setNow(null);
});

test('audit log: append-only for everyone, invisible to the app role, shown to admins', async () => {
  const app = await appClient(t.db);
  try {
    await assert.rejects(app.query('SELECT * FROM utt.admin_audit_log'), /permission denied/);
    await assert.rejects(app.query("INSERT INTO utt.admin_audit_log (admin_username, action, target_type) VALUES ('x', 'login', 'admin')"), /permission denied/);
    await assert.rejects(app.query('SELECT utt.admin_audit(NULL, $1, $2, $3, NULL, NULL)', ['x', 'login', 'admin']), /permission denied/);
  } finally { await app.end(); }
  // even the table owner cannot edit or delete history (outside the scheduled purge)
  await assert.rejects(t.db.su.query("UPDATE utt.admin_audit_log SET admin_username = 'someone-else'"), (e) => e.hint === 'utt:append_only');
  await assert.rejects(t.db.su.query('DELETE FROM utt.admin_audit_log'), (e) => e.hint === 'utt:append_only');
  await assert.rejects(t.db.su.query('TRUNCATE utt.admin_audit_log'), (e) => e.hint === 'utt:append_only');
  const c = await signedIn(mod);
  const page = await c.get('/admin/audit');
  assert.match(page.text, /<td>Hid a tree<\/td>/);
  assert.match(page.text, /<td>Read a reported gift<\/td>/);
  assert.match(page.text, /mod-two/);
  assert.doesNotMatch(page.text, /Abusive anonymous text/, 'the log holds no message text');
  for (const r of (await t.db.su.query('SELECT detail FROM utt.admin_audit_log')).rows) {
    assert.ok(!/password|totp|secret|message|token/i.test(JSON.stringify(r.detail)), JSON.stringify(r.detail));
  }
});

test('admin writes are budgeted (120 per 10 minutes per admin)', async () => {
  const c = await signedIn(mod2);
  const tok = await adminToken(c);
  let last;
  for (let i = 0; i < 121; i++) last = await c.post(`/admin/trees/${owner.slug}/dismiss`, { form: { form_token: tok, reason: 'no_violation' } });
  assert.equal(last.status, 429);
});
