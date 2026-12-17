// Phase 3 privacy tests: sealed gifts before the reveal at every layer, the
// opening reader (Phase 4's only door to messages) across owners, trees and
// timezones, anonymous senders, cached responses and background jobs.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { openGiftsForOwner } from '../../src/domain/opening.js';
import { decryptField, giftAad, hashToken } from '../../src/security/crypto.js';
import { setLogSink } from '../../src/security/logger.js';
import { startTestApp } from '../helpers/app.js';
import { appClient } from '../helpers/db.js';
import { captureLogs, client, createTree, placeGift } from '../helpers/http.js';

let t;
let alice; let bob; let pago;
const sessionOf = (c, o) => ({ treeId: o.treeId, tokenHash: hashToken(c.jar.get('utt_s')) });
const MSG_A1 = 'Alice canary message one';
const MSG_A2 = 'Alice canary message two';
const MSG_B1 = 'Bob canary message';
const SIGNER = 'CanarySignerName';
const SENDER_IP = '203.0.113.123';
let logs = [];

before(async () => {
  t = await startTestApp();
  const ca = client(t.base); const cb = client(t.base); const cp = client(t.base);
  alice = { c: ca, ...(await createTree(t, ca, { display_name: 'Alice' })) };
  bob = { c: cb, ...(await createTree(t, cb, { display_name: 'Bob' })) };
  pago = { c: cp, ...(await createTree(t, cp, { display_name: 'Pago', timezone: 'Pacific/Pago_Pago' })) };
  logs = await captureLogs(setLogSink, async () => {
    await placeGift(t, client(t.base, { ip: SENDER_IP }), alice.slug, { message: MSG_A1, category: 'memory' });
    await placeGift(t, client(t.base), alice.slug, { message: MSG_A2, sender_mode: 'signed', sender_name: SIGNER, category: 'blessing' });
    await placeGift(t, client(t.base), bob.slug, { message: MSG_B1 });
    await placeGift(t, client(t.base), pago.slug, { message: 'Pago message' });
  });
});
after(async () => { await t.db.setNow(null); await t.stop(); });

test('before the reveal: no page, API or owner reader returns gift content, to anyone', async () => {
  assert.deepEqual(await openGiftsForOwner({ config: t.config, store: t.store }, sessionOf(alice.c, alice)), []);
  const paths = [`/tree/${alice.slug}`, `/api/trees/${alice.slug}`, `/send/${alice.slug}`, `/tree/${alice.slug}/report`, `/tree/${alice.slug}/qr.svg`, '/my-tree', '/api/me'];
  for (const who of [client(t.base), alice.c, bob.c]) {
    for (const p of paths) {
      const r = await who.get(p);
      for (const secret of [MSG_A1, MSG_A2, SIGNER, SENDER_IP]) assert.ok(!r.text.includes(secret), `${p} leaks ${secret}`);
      // categories are hidden before the reveal (D13); the gift form lists them only as choices
      if (!p.startsWith('/send/')) assert.ok(!/blessing|"memory"|>memory</i.test(r.text), `${p} shows a category`);
    }
  }
});

test('after the reveal: each owner reads only their own tree, decrypted; anonymous gifts carry no sender', async () => {
  await t.db.setNow('2026-12-25T12:00:00Z');
  const a = await openGiftsForOwner({ config: t.config, store: t.store }, sessionOf(alice.c, alice));
  assert.deepEqual(a.map((g) => g.message).sort(), [MSG_A1, MSG_A2]);
  const anon = a.find((g) => g.message === MSG_A1);
  const signed = a.find((g) => g.message === MSG_A2);
  assert.equal(anon.anonymous, true);
  assert.equal(anon.sender, null);
  assert.equal(anon.category, 'memory');
  assert.equal(signed.sender, SIGNER);
  const b = await openGiftsForOwner({ config: t.config, store: t.store }, sessionOf(bob.c, bob));
  assert.deepEqual(b.map((g) => g.message), [MSG_B1]);
  // public pages stay sealed after the reveal too
  for (const p of [`/tree/${alice.slug}`, `/api/trees/${alice.slug}`]) {
    const r = await client(t.base).get(p);
    assert.ok(![MSG_A1, MSG_A2, SIGNER].some((s) => r.text.includes(s)), p);
  }
});

test('manipulated identities fail closed: another tree id cannot decrypt, a forged session reads nothing', async () => {
  await t.db.setNow('2026-12-25T12:00:00Z');
  // Bob's session paired with Alice's tree id: rows are Bob's, and the AAD check refuses them
  await assert.rejects(openGiftsForOwner({ config: t.config, store: t.store }, { treeId: alice.treeId, tokenHash: hashToken(bob.c.jar.get('utt_s')) }));
  // a forged or revoked session gets no rows at all
  assert.deepEqual(await t.store.ownerOpenGifts(hashToken('A'.repeat(43))), []);
  // stored ciphertext moved to another tree or gift no longer decrypts
  const row = (await t.db.su.query('SELECT id, message_enc FROM utt.gifts WHERE tree_id = $1 LIMIT 1', [alice.treeId])).rows[0];
  assert.throws(() => decryptField(t.config.messageKeys, row.message_enc, giftAad(bob.treeId, row.id, 'message')));
  assert.throws(() => decryptField(t.config.messageKeys, row.message_enc, giftAad(alice.treeId, crypto.randomUUID(), 'message')));
  assert.throws(() => decryptField(t.config.messageKeys, row.message_enc, giftAad(alice.treeId, row.id, 'sender_name')));
});

test('reveal is per owner timezone, from the database clock (Addis opens, Pago Pago still sealed)', async () => {
  // Addis Ababa (UTC+3) opened at 21:00 UTC on the 24th; Pago Pago (UTC-11) opens at 11:00 UTC on the 25th
  await t.db.setNow('2026-12-24T21:00:00Z');
  assert.equal((await openGiftsForOwner({ config: t.config, store: t.store }, sessionOf(alice.c, alice))).length, 2);
  await t.db.setNow('2026-12-24T20:59:59.999Z');
  assert.equal((await openGiftsForOwner({ config: t.config, store: t.store }, sessionOf(alice.c, alice))).length, 0, '1 ms before midnight');
  await t.db.setNow('2026-12-25T10:59:59Z');
  assert.equal((await openGiftsForOwner({ config: t.config, store: t.store }, sessionOf(pago.c, pago))).length, 0);
  await t.db.setNow('2026-12-25T11:00:00Z');
  assert.equal((await openGiftsForOwner({ config: t.config, store: t.store }, sessionOf(pago.c, pago))).length, 1);
  // the browser's clock plays no part: no request field changes any of this
  await t.db.setNow(null);
});

test('midnight on 25 December in zones with daylight saving, half-hours and +14', async () => {
  const cases = {
    'America/New_York': '2026-12-25T05:00:00.000Z', // EST in December
    'Australia/Sydney': '2026-12-24T13:00:00.000Z', // AEDT (summer time) in December
    'Asia/Kathmandu': '2026-12-24T18:15:00.000Z', // +05:45
    'Pacific/Kiritimati': '2026-12-24T10:00:00.000Z', // +14, the first midnight on Earth
    'America/St_Johns': '2026-12-25T03:30:00.000Z', // -03:30
    UTC: '2026-12-25T00:00:00.000Z',
  };
  for (const [tz, iso] of Object.entries(cases)) {
    const o = await createTree(t, client(t.base), { timezone: tz });
    const row = (await t.db.su.query('SELECT reveal_at FROM utt.trees WHERE id = $1', [o.treeId])).rows[0];
    assert.equal(row.reveal_at.toISOString(), iso, tz);
  }
  for (const bad of ['XXX-20', 'Etc/GMT+12', '+14:00', 'America/Fake', '']) {
    assert.equal((await createTree(t, client(t.base), { timezone: bad })).res.status, 422, bad);
  }
});

test('anonymous senders at every layer: no name stored, network only as a keyed code, nothing in logs', async () => {
  const g = (await t.db.su.query('SELECT sender_name_enc, is_anonymous, abuse_ref FROM utt.gifts WHERE tree_id = $1 ORDER BY created_at LIMIT 1', [alice.treeId])).rows[0];
  assert.equal(g.is_anonymous, true);
  assert.equal(g.sender_name_enc, null);
  assert.equal(g.abuse_ref.length, 32);
  assert.ok(!g.abuse_ref.toString('latin1').includes(SENDER_IP));
  const all = logs.join('\n');
  assert.ok(logs.length > 0);
  for (const s of [SENDER_IP, MSG_A1, MSG_A2, SIGNER]) assert.ok(!all.includes(s), `logs contain ${s}`);
  // the app role cannot read who sent what, even with SQL
  const app = await appClient(t.db);
  try {
    for (const col of ['abuse_ref', 'sender_name_enc', 'message_enc', 'is_anonymous', 'category']) {
      await assert.rejects(app.query(`SELECT ${col} FROM utt.gifts LIMIT 1`), /permission denied/, col);
    }
  } finally { await app.end(); }
});

test('the app role cannot read reports, events, admin data or rate limits directly', async () => {
  const app = await appClient(t.db);
  try {
    for (const tbl of ['tree_reports', 'gift_reports', 'tree_events', 'admins', 'admin_sessions', 'admin_audit_log', 'used_challenges', 'rate_limits']) {
      await assert.rejects(app.query(`SELECT * FROM utt.${tbl} LIMIT 1`), /permission denied/, tbl);
    }
    await assert.rejects(app.query('UPDATE utt.gifts SET status = \'ok\''), /permission denied/);
    await assert.rejects(app.query('DELETE FROM utt.gifts'), /permission denied/);
    // and the owner reader refuses a session that is not the caller's
    const { rows } = await app.query('SELECT * FROM utt.owner_open_gifts($1, 100, 0)', [hashToken('B'.repeat(43))]);
    assert.equal(rows.length, 0);
  } finally { await app.end(); }
});

test('cached responses: private pages are never stored, public pages never shared-cached with private data', async () => {
  const expect = {
    [`/tree/${alice.slug}`]: /^private, no-cache$/,
    [`/api/trees/${alice.slug}`]: /^no-store$/,
    [`/send/${alice.slug}`]: /^no-store$/,
    [`/tree/${alice.slug}/report`]: /^no-store$/,
    '/my-tree': /^no-store$/,
    '/api/me': /^no-store$/,
    '/recover': /^no-store$/,
    '/admin': /^no-store$/,
  };
  for (const [p, re] of Object.entries(expect)) {
    for (const who of [client(t.base), alice.c]) {
      const r = await who.get(p);
      assert.match(r.headers.get('cache-control') ?? '', re, `${p} -> ${r.headers.get('cache-control')}`);
    }
  }
  // the owner's view of their own public page carries the owner panel: it must not be cacheable by shared caches
  const own = await alice.c.get(`/tree/${alice.slug}`);
  assert.match(own.text, /This is your tree/);
  assert.doesNotMatch(own.headers.get('cache-control'), /public/);
  // the only publicly cacheable dynamic response is the QR code of the public link
  const qr = await client(t.base).get(`/tree/${alice.slug}/qr.svg`);
  assert.match(qr.headers.get('cache-control'), /^public/);
  assert.ok(!qr.text.includes(alice.treeId));
});

test('background jobs reveal nothing: the purge returns counts only', async () => {
  const out = await t.store.purgeExpired();
  assert.deepEqual(Object.keys(out).sort(), ['calls', 'done', 'totals']);
  assert.equal(typeof out.done, 'boolean');
  for (const [k, v] of Object.entries(out.totals)) {
    assert.match(k, /^[a-z_]+$/);
    assert.equal(typeof v, 'number');
  }
});
