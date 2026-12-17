// Backup and restore drill (Phase 4, P4-05). Runs the documented procedure
// (docs/phase-4/02-BACKUP-AND-RECOVERY.md) end to end against throwaway
// databases only: fill a database through the real app, take a pg_dump
// custom-format backup, restore it into a SEPARATE, empty database, and prove
// the copy is complete and usable: same rows, same migration checksums, every
// message decrypts with the separately kept keys (and with nothing else), the
// production checks pass, owners stay signed in, and the app serves it.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { promisify } from 'node:util';
import pg from 'pg';
import { runChecks } from '../../scripts/check-prod-db.js';
import { createApp } from '../../src/app.js';
import { createPool } from '../../src/db/pool.js';
import { createStore } from '../../src/db/store.js';
import { decryptField, giftAad } from '../../src/security/crypto.js';
import { startTestApp } from '../helpers/app.js';
import { SUPER_URL, createTestDb } from '../helpers/db.js';
import { client, createTree, mint, placeGift } from '../helpers/http.js';

const run = promisify(execFile);

/** libpq settings from a URL, passed in the environment so no password appears in a process list. */
function pgEnv(url) {
  const u = new URL(url);
  return {
    ...process.env,
    PGHOST: u.hostname,
    PGPORT: u.port || '5432',
    PGUSER: decodeURIComponent(u.username),
    PGPASSWORD: decodeURIComponent(u.password),
    PGDATABASE: u.pathname.slice(1),
  };
}

async function toolsUsable() {
  try {
    const { stdout } = await run('pg_dump', ['--version']);
    const c = new pg.Client({ connectionString: SUPER_URL });
    await c.connect();
    const { rows } = await c.query('SHOW server_version_num');
    await c.end();
    const tool = Number(/(\d+)\.\d+/.exec(stdout)?.[1]);
    const server = Math.floor(Number(rows[0].server_version_num) / 10000);
    return tool >= server ? null : `pg_dump ${tool} is older than the server (${server})`;
  } catch {
    return 'pg_dump / pg_restore are not installed';
  }
}

const TABLES = ['trees', 'gifts', 'owner_sessions', 'tree_events', 'tree_reports', 'gift_reports', 'admins', 'admin_audit_log', 'rate_limits', 'used_challenges', 'allowed_timezones'];

async function snapshot(c) {
  /** @type {Record<string, any>} */
  const out = {};
  for (const tbl of TABLES) {
    // a content checksum per table: same rows, same values, any order
    const { rows } = await c.query(`SELECT count(*)::int AS n, coalesce(md5(string_agg(md5(x::text), '' ORDER BY md5(x::text))), '') AS sum FROM utt.${tbl} x`);
    out[tbl] = rows[0];
  }
  out.migrations = (await c.query('SELECT version, checksum FROM utt_migrations.applied ORDER BY version')).rows;
  return out;
}

const skip = await toolsUsable();
let src; // the "production" database of this drill (no test clock: real functions)
let t; // the app on top of it
let dir;
const created = [];

before(async () => {
  if (skip) return;
  src = await createTestDb({ clock: false });
  t = await startTestApp({ db: src });
  dir = await mkdtemp(join(tmpdir(), 'utt-backup-'));
  // real data through the real app
  for (let i = 0; i < 3; i++) {
    const c = client(t.base);
    const tree = await createTree(t, c, { display_name: `Backup ${i}` });
    created.push({ ...tree, c });
    await placeGift(t, client(t.base), tree.slug, { message: `signed message ${i}`, sender_mode: 'signed', sender_name: `Sender ${i}` });
    await placeGift(t, client(t.base), tree.slug, { message: `anonymous message ${i}` });
  }
  await client(t.base).post(`/tree/${created[0].slug}/report`, { form: { form_token: mint(t.config, 'report', created[0].slug), reason: 'spam' } });
});
after(async () => {
  await t?.stop();
  await src?.drop();
  if (dir) await rm(dir, { recursive: true, force: true });
});

test('backup drill: pg_dump, restore into a separate empty database, verify everything', { skip: skip ?? false }, async () => {
  const file = join(dir, 'utt.dump');
  const timings = {};

  // 1. back up (custom format, compressed; what the runbook prescribes)
  let t0 = Date.now();
  await run('pg_dump', ['--format=custom', '--no-password', '--file', file], { env: pgEnv(src.superUrl) });
  timings.dumpMs = Date.now() - t0;
  const size = (await stat(file)).size;
  assert.ok(size > 1000);
  // the dump is listable (a corrupt or empty file fails here, not on the day it is needed)
  const { stdout: listing } = await run('pg_restore', ['--list', file]);
  assert.match(listing, /TABLE DATA utt gifts/);
  assert.match(listing, /TABLE DATA utt_migrations applied/);

  // 2. restore into a new, separate, empty database
  const target = `utt_restore_${randomBytes(5).toString('hex')}`;
  const admin = new pg.Client({ connectionString: SUPER_URL });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${target}`);
  const targetUrl = new URL(src.superUrl);
  targetUrl.pathname = `/${target}`;
  let restored;
  try {
    t0 = Date.now();
    await run('pg_restore', ['--exit-on-error', '--single-transaction', '--no-owner', '--no-password', '--dbname', target, file], { env: pgEnv(targetUrl.toString()) });
    timings.restoreMs = Date.now() - t0;
    restored = new pg.Client({ connectionString: targetUrl.toString() });
    await restored.connect();

    // 3. same rows, same values, same migrations
    const before = await snapshot(src.su);
    const afterSnap = await snapshot(restored);
    assert.deepEqual(afterSnap, before);
    assert.equal(before.gifts.n, 6);

    // 4. every message decrypts with the separately kept keys...
    const gifts = (await restored.query('SELECT id, tree_id, message_enc, sender_name_enc, is_anonymous FROM utt.gifts ORDER BY id')).rows;
    for (const g of gifts) {
      const m = decryptField(t.config.messageKeys, g.message_enc, giftAad(g.tree_id, g.id, 'message'));
      assert.match(m, /^(signed|anonymous) message \d$/);
      if (g.is_anonymous) assert.equal(g.sender_name_enc, null);
      else assert.match(decryptField(t.config.messageKeys, g.sender_name_enc, giftAad(g.tree_id, g.id, 'sender_name')), /^Sender \d$/);
    }
    // ...and with nothing else: a database backup alone does not expose messages
    const wrongKeys = new Map([[1, randomBytes(32)]]);
    assert.throws(() => decryptField(wrongKeys, gifts[0].message_enc, giftAad(gifts[0].tree_id, gifts[0].id, 'message')));

    // 5. the restored database passes the production checks
    const checks = await runChecks(restored, { local: true });
    const failed = checks.filter((r) => r.result === 'FAIL');
    assert.deepEqual(failed, [], JSON.stringify(failed));

    // 6. the app runs on the copy: public pages work and owners are still signed in
    const appUrl = new URL(src.appUrl);
    appUrl.pathname = `/${target}`;
    const config = { ...t.config, databaseUrl: appUrl.toString() };
    const pool = createPool(config);
    const app = createApp({ config, store: createStore(pool) });
    const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    try {
      const base = `http://127.0.0.1:${server.address().port}`;
      const pub = await fetch(`${base}/api/trees/${created[0].slug}`, { headers: { 'x-test-ip': '203.0.113.50' } });
      assert.equal(pub.status, 200);
      assert.equal((await pub.json()).giftCount, 2);
      const cookie = [...created[1].c.jar].map(([k, v]) => `${k}=${v}`).join('; ');
      const mine = await fetch(`${base}/my-tree`, { headers: { cookie, 'x-test-ip': '203.0.113.51' } });
      assert.equal(mine.status, 200);
      assert.match(await mine.text(), /Backup 1/);
    } finally {
      await new Promise((r) => server.close(r));
      await pool.end();
    }
    // the drill's own measurements, for the report
    console.log(`# backup drill: ${before.trees.n} trees, ${before.gifts.n} gifts, dump ${size} bytes in ${timings.dumpMs} ms, restore ${timings.restoreMs} ms`);
  } finally {
    await restored?.end().catch(() => {});
    await admin.query(`DROP DATABASE IF EXISTS ${target} WITH (FORCE)`);
    await admin.end();
  }
});

test('a damaged backup file is detected before anything is restored', { skip: skip ?? false }, async () => {
  const bad = join(dir, 'damaged.dump');
  await writeFile(bad, Buffer.concat([Buffer.from('PGDMP'), randomBytes(200)]));
  await assert.rejects(run('pg_restore', ['--list', bad]));
  // and a checksum recorded at backup time catches silent corruption of a good file
  const good = join(dir, 'good.dump');
  await run('pg_dump', ['--format=custom', '--no-password', '--file', good], { env: pgEnv(src.superUrl) });
  const sum = createHash('sha256').update(await readFile(good)).digest('hex');
  const copy = Buffer.from(await readFile(good));
  copy[copy.length - 10] ^= 0xff;
  assert.notEqual(createHash('sha256').update(copy).digest('hex'), sum);
});
