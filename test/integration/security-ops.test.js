// Phase 3 operations tests: tree reports, the retention purge endpoint, the
// proof-of-work gate and bot signals, the migration lock (P3-11), the
// production database checker (P3-12) and the moderator CLI.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { after, before, test } from 'node:test';
import pg from 'pg';
import { runMigrations } from '../../src/db/migrations.js';
import { base32Decode } from '../../src/security/admin-auth.js';
import { solvePow } from '../../src/security/pow.js';
import { runChecks } from '../../scripts/check-prod-db.js';
import { adminLogin } from '../helpers/admin.js';
import { startTestApp } from '../helpers/app.js';
import { createTestDb, SUPER_URL } from '../helpers/db.js';
import { client, createTree, field, GIFT, mint, placeGift } from '../helpers/http.js';

let t;
let tree;
before(async () => {
  t = await startTestApp();
  const c = client(t.base);
  tree = { c, ...(await createTree(t, c, { display_name: 'Reportable' })) };
});
after(async () => { await t.stop(); });

const report = (c, form) => c.post(`/tree/${tree.slug}/report`, { form: { form_token: mint(t.config, 'report', tree.slug), ...form } });
const openReports = async () => (await t.db.su.query("SELECT * FROM utt.tree_reports WHERE tree_id = $1 AND status = 'open' ORDER BY created_at", [tree.treeId])).rows;

// ---------------- reports ----------------

test('reports: visitors see the link, the owner does not; the form is private and unindexed', async () => {
  assert.match((await client(t.base).get(`/tree/${tree.slug}`)).text, new RegExp(`href="/tree/${tree.slug}/report"`));
  assert.doesNotMatch((await tree.c.get(`/tree/${tree.slug}`)).text, /Report this tree/);
  const f = await client(t.base).get(`/tree/${tree.slug}/report`);
  assert.equal(f.status, 200);
  assert.ok(field(f.text, 'form_token'));
  assert.match(f.text, /name="website"/, 'honeypot');
  assert.equal(f.headers.get('cache-control'), 'no-store');
});

test('reports: stored with a keyed network code; repeats and honeypots get the same answer and change nothing', async () => {
  const v = client(t.base, { ip: '198.18.0.5' });
  const first = await report(v, { reason: 'harassment', note: '  Line one\r\nLine two\u202E  ' });
  assert.equal(first.status, 200);
  assert.match(first.text, /Thank you for telling us/);
  let rows = await openReports();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].reason, 'harassment');
  assert.equal(rows[0].note, 'Line one\nLine two', 'note cleaned like every other text');
  assert.equal(rows[0].reporter_ref.length, 32);
  assert.ok(!rows[0].reporter_ref.toString('latin1').includes('198.18.0.5'));
  const again = await report(client(t.base, { ip: '198.18.0.5' }), { reason: 'spam' });
  const strip = (s) => s.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, '');
  assert.equal(strip(again.text), strip(first.text), 'no oracle for "already reported"');
  const bot = await report(client(t.base, { ip: '198.18.0.6' }), { reason: 'spam', website: 'http://spam.example' });
  assert.equal(strip(bot.text), strip(first.text));
  assert.equal((await openReports()).length, 1);
  await report(client(t.base, { ip: '198.18.0.7' }), { reason: 'hate' });
  rows = await openReports();
  assert.equal(rows.length, 2);
  assert.equal(rows[1].note, null);
});

test('reports: validation, forged forms, limits, and missing or suspended trees', async () => {
  const v = client(t.base, { ip: '198.18.0.9' });
  const bad = await report(v, { reason: 'because', note: 'keep me' });
  assert.equal(bad.status, 422);
  assert.match(bad.text, /keep me/);
  assert.equal((await report(v, { reason: 'other', note: 'x'.repeat(501) })).status, 422);
  assert.equal((await v.post(`/tree/${tree.slug}/report`, { form: { form_token: mint(t.config, 'report', 'aaaaaaaaaaaa'), reason: 'spam' } })).status, 403, 'token for another tree');
  assert.equal((await v.post(`/tree/${tree.slug}/report`, { form: { form_token: mint(t.config, 'report', tree.slug, 0), reason: 'spam' } })).status, 400, 'too fast');
  const flood = client(t.base, { ip: '198.18.0.10' });
  let last;
  for (let i = 0; i < 11; i++) last = await report(flood, { reason: 'spam' });
  assert.equal(last.status, 429);
  const gone = await createTree(t, client(t.base));
  await t.db.su.query("UPDATE utt.trees SET status = 'suspended' WHERE id = $1", [gone.treeId]);
  assert.equal((await client(t.base).get(`/tree/${gone.slug}/report`)).status, 404);
  assert.equal((await client(t.base).post(`/tree/${gone.slug}/report`, { form: { form_token: mint(t.config, 'report', gone.slug), reason: 'spam' } })).status, 404);
});

// ---------------- retention purge ----------------

test('cron purge: absent without a secret; with one, only the exact bearer token runs it', async () => {
  assert.equal((await client(t.base).get('/cron/purge')).status, 404);
  const secret = randomBytes(32).toString('hex');
  const t2 = await startTestApp({ db: t.db, env: { CRON_SECRET: secret } });
  try {
    const c = client(t2.base);
    assert.equal((await c.get('/cron/purge')).status, 401);
    assert.equal((await c.get('/cron/purge', { headers: { Authorization: `Bearer ${secret.slice(0, -1)}x` } })).status, 401);
    assert.equal((await c.get('/cron/purge', { headers: { Authorization: secret } })).status, 401);
    assert.equal((await c.get(`/cron/purge?token=${secret}`)).status, 401, 'never from the URL');
    assert.equal((await c.post('/cron/purge', { headers: { Authorization: `Bearer ${secret}` } })).status, 404, 'GET only');
    await t.db.su.query("INSERT INTO utt.rate_limits (key, window_start, count) VALUES ('old:x', now() - interval '3 days', 1)");
    const ok = await c.get('/cron/purge', { headers: { Authorization: `Bearer ${secret}` } });
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get('cache-control'), 'no-store');
    const body = ok.json();
    assert.equal(body.ok, true);
    assert.ok(body.purged.rate_limits >= 1);
    assert.equal((await t.db.su.query("SELECT count(*)::int n FROM utt.rate_limits WHERE key = 'old:x'")).rows[0].n, 0);
  } finally { await t2.stop(); }
});

// ---------------- proof-of-work gate ----------------

test('bot signals: three from one network make it solve challenges for the hour; other networks are unaffected', async () => {
  const ip = '198.18.1.1';
  for (let i = 0; i < 3; i++) {
    const r = await client(t.base, { ip }).post(`/send/${tree.slug}`, { form: { ...GIFT, form_token: 'forged.token', idempotency_key: crypto.randomUUID() } });
    assert.equal(r.status, 403);
  }
  const plain = await placeGift(t, client(t.base, { ip }), tree.slug, { message: 'from a flagged network' });
  assert.equal(plain.status, 429, 'challenge required');
  const wrong = await placeGift(t, client(t.base, { ip }), tree.slug, { message: 'wrong nonce', pow: '1' });
  assert.equal(wrong.status, 429, 'an unsolved nonce is refused');
  const solved = await placeGift(t, client(t.base, { ip }), tree.slug, { message: 'solved', solve: true });
  assert.equal(solved.status, 303);
  assert.equal((await placeGift(t, client(t.base, { ip: '198.18.1.2' }), tree.slug, { message: 'neighbour' })).status, 303);
  // the same goes for creating trees
  assert.equal((await createTree(t, client(t.base, { ip }))).res.status, 429);
  assert.equal((await createTree(t, client(t.base, { ip }), { solve: true })).res.status, 201);
});

test('a solved challenge works once: the same token and nonce cannot be replayed', async () => {
  const ip = '198.18.1.3';
  for (let i = 0; i < 3; i++) await client(t.base, { ip }).post(`/send/${tree.slug}`, { form: { ...GIFT, website: 'bot', form_token: mint(t.config, 'gift', tree.slug), idempotency_key: crypto.randomUUID() } });
  const token = mint(t.config, 'gift', tree.slug);
  const pow = solvePow(token, t.config.powBits);
  assert.equal((await placeGift(t, client(t.base, { ip }), tree.slug, { message: 'first use', form_token: token, pow })).status, 303);
  assert.equal((await placeGift(t, client(t.base, { ip }), tree.slug, { message: 'replayed', form_token: token, pow })).status, 429);
});

test('the gift and create forms carry the puzzle settings and the solver scripts', async () => {
  for (const p of [`/send/${tree.slug}`, '/create']) {
    const r = await client(t.base).get(p);
    assert.match(r.text, new RegExp(`data-pow-bits="${t.config.powBits}"`));
    assert.match(r.text, /data-pow-worker="\/js\/pow-worker\.js\?v=[^"]+"/);
    assert.match(r.text, /name="pow" value=""/);
    assert.match(r.text, /src="\/js\/pow\.js\?v=/);
  }
  const w = await client(t.base).get('/js/pow-worker.js');
  assert.equal(w.status, 200);
  assert.match(w.headers.get('content-type'), /javascript/);
});

// ---------------- migrations ----------------

test('P3-11: two migration runs at once apply each migration exactly once', async () => {
  const name = `utt_lock_${randomBytes(5).toString('hex')}`;
  const admin = new pg.Client({ connectionString: SUPER_URL });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  const url = new URL(SUPER_URL);
  url.pathname = `/${name}`;
  const a = new pg.Client({ connectionString: url.toString() });
  const b = new pg.Client({ connectionString: url.toString() });
  try {
    await a.connect();
    await b.connect();
    // every migration file in the repository (0001 to 0004 in Phase 5)
    const versions = readdirSync(new URL('../../db/migrations/', import.meta.url)).filter((f) => /^\d{4}_.+\.sql$/.test(f)).map((f) => f.slice(0, 4)).sort();
    assert.ok(versions.length >= 4);
    const [ra, rb] = await Promise.all([runMigrations(a), runMigrations(b)]);
    assert.equal(ra.length + rb.length, versions.length, 'each file applied once in total');
    assert.ok(ra.length === 0 || rb.length === 0, 'one runner did the work, the other found nothing pending');
    const { rows } = await a.query('SELECT version FROM utt_migrations.applied ORDER BY version');
    assert.deepEqual(rows.map((r) => r.version), versions);
  } finally {
    await a.end().catch(() => {});
    await b.end().catch(() => {});
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.end();
  }
});

// ---------------- production database checker ----------------

test('P3-12: check-prod-db passes on a correctly migrated database and catches the test clock', async () => {
  const clean = await createTestDb({ clock: false });
  try {
    const results = await runChecks(clean.su, { local: true });
    const failed = results.filter((r) => r.result === 'FAIL');
    assert.deepEqual(failed, [], JSON.stringify(failed));
    assert.ok(results.filter((r) => r.result === 'PASS').length >= 14);
    assert.ok(results.some((r) => r.name === 'connection uses TLS' && r.result === 'N/A'));
  } finally { await clean.drop(); }
  const withClock = await runChecks(t.db.su, { local: true });
  const names = withClock.filter((r) => r.result === 'FAIL').map((r) => r.name);
  assert.ok(names.includes('utt.app_now() is the real clock (now())'));
  assert.ok(names.includes('no utt_test schema'));
});

test('P3-12: check-prod-db fails on weakened grants, disabled RLS, public functions and missing TLS', async () => {
  const db = await createTestDb({ clock: false });
  try {
    await db.su.query('GRANT SELECT (message_enc) ON utt.gifts TO utt_app');
    await db.su.query('ALTER TABLE utt.tree_reports DISABLE ROW LEVEL SECURITY');
    await db.su.query('GRANT EXECUTE ON FUNCTION utt.admin_check(bytea) TO PUBLIC');
    await db.su.query('GRANT SELECT ON utt.admin_audit_log TO utt_app');
    await db.su.query('ALTER TABLE utt.admin_audit_log DISABLE TRIGGER admin_audit_append_only');
    const failed = (await runChecks(db.su, { local: false })).filter((r) => r.result === 'FAIL').map((r) => r.name);
    for (const expected of [
      'utt_app cannot read or change secret columns',
      'row-level security is enabled on every utt table',
      'no utt function is executable by PUBLIC',
      'utt_app cannot run internal or CLI-only functions',
      'utt_app has no table privileges on admin, report, event and limit tables',
      'audit log append-only triggers are present and enabled',
      'connection uses TLS',
    ]) assert.ok(failed.includes(expected), `${expected} should fail; failed: ${failed.join(' | ')}`);
  } finally { await db.drop(); }
});

// ---------------- moderator CLI ----------------

/** Runs scripts/admin.js with piped input; returns { code, stdout, stderr }. */
function cli(args, input, db) {
  return new Promise((resolve) => {
    const env = {
      PATH: process.env.PATH,
      MIGRATIONS_DATABASE_URL: db.superUrl,
      MESSAGE_KEYS: [...t.config.messageKeys].map(([id, k]) => `${id}:${k.toString('base64')}`).join(','),
      MESSAGE_KEY_CURRENT: String(t.config.messageKeyCurrent),
    };
    const p = spawn(process.execPath, ['scripts/admin.js', ...args], { env, cwd: new URL('../../', import.meta.url).pathname });
    let stdout = ''; let stderr = '';
    p.stdout.on('data', (d) => { stdout += d; });
    p.stderr.on('data', (d) => { stderr += d; });
    p.on('close', (code) => resolve({ code, stdout, stderr }));
    p.stdin.end(input);
  });
}

test('moderator CLI: create (no built-in credentials), sign in with the new authenticator, list, disable', async () => {
  const pw = `cli-${randomBytes(9).toString('base64url')}`;
  assert.equal((await cli(['create', 'Bad Name!'], '', t.db)).code, 1);
  assert.match((await cli(['create', 'cli.mod'], 'short\nshort\n', t.db)).stderr, /12-200 characters/);
  assert.match((await cli(['create', 'cli.mod'], `${pw}\n${pw}x\n`, t.db)).stderr, /do not match/);
  assert.match((await cli(['create', 'cli.mod'], 'cli.mod-password\ncli.mod-password\n', t.db)).stderr, /must not contain the username/);
  const made = await cli(['create', 'cli.mod'], `${pw}\n${pw}\n`, t.db);
  assert.equal(made.code, 0, made.stderr);
  const uri = made.stdout.trim();
  assert.match(uri, /^otpauth:\/\/totp\/Under%20the%20Tree%3Acli\.mod\?secret=[A-Z2-7]{32}&/);
  assert.ok(!made.stdout.includes(pw) && !made.stderr.includes(pw), 'the password is never printed');
  const secret = /secret=([A-Z2-7]+)/.exec(uri)[1];
  assert.equal(base32Decode(secret).length, 20);
  const row = (await t.db.su.query("SELECT id, password_hash, totp_secret_enc FROM utt.admins WHERE username = 'cli.mod'")).rows[0];
  assert.match(row.password_hash, /^scrypt\$17\$8\$1\$/);
  assert.ok(!row.totp_secret_enc.toString('latin1').includes(secret), 'TOTP secret stored encrypted');
  assert.equal((await cli(['create', 'cli.mod'], `${pw}\n${pw}\n`, t.db)).code, 1, 'names are unique');
  const login = await adminLogin(t, { username: 'cli.mod', password: pw, secret });
  assert.equal(login.res.status, 303);
  const list = await cli(['list'], '', t.db);
  assert.match(list.stdout, /cli\.mod\tactive/);
  const dis = await cli(['disable', 'cli.mod'], '', t.db);
  assert.equal(dis.code, 0);
  assert.equal((await login.c.get('/admin/audit')).status, 303, 'sessions end when disabled');
  assert.match((await cli(['list'], '', t.db)).stdout, /cli\.mod\tdisabled/);
  assert.equal((await cli(['disable', 'nobody.at.all'], '', t.db)).code, 1);
  const audit = (await t.db.su.query("SELECT action FROM utt.admin_audit_log WHERE admin_username = 'cli.mod' ORDER BY id")).rows.map((r) => r.action);
  assert.deepEqual(audit, ['admin_created', 'login', 'admin_disabled']);
});

test('moderator CLI refuses database URLs that carry TLS settings', async () => {
  const p = await new Promise((resolve) => {
    const c = spawn(process.execPath, ['scripts/admin.js', 'list'], { env: { PATH: process.env.PATH, MIGRATIONS_DATABASE_URL: `${t.db.superUrl}?sslmode=disable` }, cwd: new URL('../../', import.meta.url).pathname });
    let err = '';
    c.stderr.on('data', (d) => { err += d; });
    c.on('close', (code) => resolve({ code, err }));
  });
  assert.equal(p.code, 1);
  assert.match(p.err, /must not contain TLS settings/);
});
