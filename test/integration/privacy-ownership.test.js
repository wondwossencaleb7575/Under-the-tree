// Pre-reveal privacy and ownership. Every response a visitor can get is
// checked for canary strings planted in gift messages and sender names.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { hashToken } from '../../src/security/crypto.js';
import { setLogSink } from '../../src/security/logger.js';
import { startTestApp } from '../helpers/app.js';
import { captureLogs, client, createTree, mint, placeGift, TREE } from '../helpers/http.js';

const MSG = 'CANARY-MESSAGE-7f3a';
const NAME = 'CANARY-SENDER-91bd';
let t;
let owner;
let ownerClient;
let logs = [];
const senderIp = '192.0.2.123';

before(async () => {
  t = await startTestApp();
  logs = await captureLogs(setLogSink, async () => {
    ownerClient = client(t.base);
    owner = await createTree(t, ownerClient);
    await placeGift(t, client(t.base, { ip: senderIp }), owner.slug, { message: `${MSG} signed`, sender_mode: 'signed', sender_name: NAME, category: 'blessing' });
    await placeGift(t, client(t.base, { ip: senderIp }), owner.slug, { message: `${MSG} anon`, category: 'memory' });
  });
});
after(async () => { await t.stop(); });

const visitorPaths = (s) => [`/tree/${s}`, `/api/trees/${s}`, `/send/${s}`, `/send/${s}/placed?box=square.red.satin.none`, `/tree/${s}/qr.svg`, '/', '/create', '/api/me', '/my-tree'];

function assertClean(text, where) {
  assert.ok(!text.includes(MSG), `${where}: message leaked`);
  assert.ok(!text.includes(NAME), `${where}: sender name leaked`);
  assert.ok(!text.includes(owner.key), `${where}: recovery key leaked`);
  assert.ok(!text.includes(owner.treeId), `${where}: internal tree id leaked`);
}

test('visitors never receive messages, sender names, keys or internal ids (HTML, JSON, SVG)', async () => {
  for (const p of visitorPaths(owner.slug)) {
    const r = await client(t.base).get(p);
    assert.ok([200].includes(r.status), `${p} -> ${r.status}`);
    assertClean(r.text, p);
  }
});

test('the public JSON is an exact allowlist: tree look, count, box designs and times only', async () => {
  const j = (await client(t.base).get(`/api/trees/${owner.slug}`)).json();
  assert.deepEqual(Object.keys(j).sort(), ['acceptingGifts', 'boxes', 'giftCount', 'revealAt', 'revealed', 'serverNow', 'tree']);
  assert.deepEqual(Object.keys(j.tree).sort(), ['background', 'displayName', 'giftDecor', 'greeting', 'lights', 'ornaments', 'slug', 'snow', 'theme', 'topper']);
  assert.equal(j.giftCount, 2);
  for (const b of j.boxes) assert.deepEqual(Object.keys(b).sort(), ['color', 'pattern', 'ribbon', 'shape']);
  const raw = JSON.stringify(j);
  assert.ok(!/blessing|memory|anonymous|is_anonymous|category|created_at|sender/i.test(raw), 'no categories, anonymity or timestamps');
});

test('the tree page renders boxes without fetching or embedding any gift content', async () => {
  const r = await client(t.base).get(`/tree/${owner.slug}`);
  assert.equal((r.text.match(/class="slot slot-\d+"/g) || []).length, 2);
  assert.ok(!/A Blessing|A Memory/.test(r.text), 'category labels are not on the tree page');
  assert.equal(r.headers.get('x-robots-tag'), 'noindex');
  assert.match(r.text, /<meta property="og:title" content="Hana&#39;s Christmas tree">/);
  const og = [...r.text.matchAll(/<meta (?:property|name)="(?:og|twitter):[^"]+" content="([^"]*)"/g)].map((m) => m[1]).join(' ');
  assertClean(og, 'social metadata');
});

test('the owner cannot read gifts before Christmas either (no page or API returns them)', async () => {
  for (const p of ['/my-tree', `/tree/${owner.slug}`, '/api/me']) {
    const r = await ownerClient.get(p);
    assert.equal(r.status, 200);
    assertClean(r.text, `owner ${p}`);
  }
});

test('after the reveal moment, public pages still never show gift content', async () => {
  await t.db.setNow('2026-12-25T12:00:00Z');
  for (const p of visitorPaths(owner.slug)) assertClean((await client(t.base).get(p)).text, `after reveal ${p}`);
  await t.db.setNow(null);
});

test('at rest: messages and names exist only as ciphertext in the database', async () => {
  const { rows } = await t.db.su.query("SELECT encode(message_enc,'escape') m, encode(coalesce(sender_name_enc,''::bytea),'escape') n, * FROM utt.gifts");
  assert.equal(rows.length, 2);
  for (const r of rows) {
    const all = JSON.stringify(r) + r.m + r.n;
    assert.ok(!all.includes(MSG) && !all.includes(NAME), 'plaintext found in the database');
  }
});

test('the app database role cannot read ciphertext columns directly', async () => {
  const pg = (await import('pg')).default;
  const c = new pg.Client({ connectionString: t.db.appUrl });
  await c.connect();
  await assert.rejects(c.query('SELECT message_enc FROM utt.gifts'), /permission denied/);
  await assert.rejects(c.query('SELECT sender_name_enc FROM utt.gifts'), /permission denied/);
  await assert.rejects(c.query('SELECT owner_key_hash FROM utt.trees'), /permission denied/);
  await assert.rejects(c.query('SELECT * FROM utt.owner_open_gifts($1, 10, 0)', [hashToken('nope')]).then((r) => { if (r.rows.length) throw new Error('rows'); throw new Error('permission denied (empty)'); }), /permission denied/);
  await c.end();
});

test('logs from creating and gifting contain no message, name, key or raw IP', () => {
  const all = logs.join('\n');
  assert.ok(logs.some((l) => l.includes('gift_created')));
  assert.ok(!all.includes(MSG) && !all.includes(NAME) && !all.includes(owner.key) && !all.includes(senderIp));
});

// ---------------- ownership ----------------

test('the public link is not a credential: without the owner cookie there is no control', async () => {
  const v = client(t.base);
  const page = await v.get('/my-tree');
  assert.match(page.text, /No tree on this device/);
  const tok = mint(t.config, 'owner', owner.treeId);
  for (const p of ['/my-tree/customize', '/my-tree/key-saved', '/my-tree/recovery-key', '/my-tree/sign-out']) {
    const r = await v.post(p, { form: { form_token: tok, ...TREE, display_name: 'Hacked' } });
    assert.equal(r.status, 401, p);
  }
  assert.equal((await v.post('/my-tree/delete', { form: { form_token: mint(t.config, 'delete', owner.treeId), confirm: 'delete' } })).status, 401);
  assert.equal((await t.db.su.query('SELECT display_name FROM utt.trees WHERE id = $1', [owner.treeId])).rows[0].display_name, 'Hana');
});

test('forged or stolen-looking cookies do not work', async () => {
  for (const bad of ['x', 'A'.repeat(43), `${'A'.repeat(42)}!`, "' OR 1=1 --"]) {
    const r = await client(t.base).get('/api/me', { headers: { Cookie: `utt_s=${bad}` } });
    assert.deepEqual(r.json(), { owner: null });
  }
});

test('owner customisation persists and is scoped to the owner\'s own tree only', async () => {
  const other = client(t.base);
  const o2 = await createTree(t, other, { display_name: 'Other' });
  // owner 2 holds a valid token for tree 1? Tokens are bound to the session's own tree.
  const stolenToken = mint(t.config, 'owner', owner.treeId);
  assert.equal((await other.post('/my-tree/customize', { form: { form_token: stolenToken, ...TREE, display_name: 'Pwned' } })).status, 403);
  const ok = await other.post('/my-tree/customize', { form: { form_token: o2.ownerToken, ...TREE, display_name: 'Other Renamed', theme: 'minimal', background: 'cozy_room' } });
  assert.equal(ok.status, 303);
  const rows = (await t.db.su.query('SELECT id, display_name, theme FROM utt.trees WHERE id = ANY($1)', [[owner.treeId, o2.treeId]])).rows;
  assert.equal(rows.find((r) => r.id === owner.treeId).display_name, 'Hana');
  assert.equal(rows.find((r) => r.id === o2.treeId).display_name, 'Other Renamed');
  const pub = (await client(t.base).get(`/api/trees/${o2.slug}`)).json().tree;
  assert.equal(pub.theme, 'minimal');
  assert.equal(pub.background, 'cozy_room');
});

test('timezone is locked once gifts exist (server and database enforce it)', async () => {
  const r = await ownerClient.post('/my-tree/customize', { form: { form_token: owner.ownerToken, ...TREE, timezone: 'Pacific/Kiritimati' } });
  assert.equal(r.status, 303);
  const row = (await t.db.su.query('SELECT owner_timezone, reveal_at FROM utt.trees WHERE id = $1', [owner.treeId])).rows[0];
  assert.equal(row.owner_timezone, 'Africa/Addis_Ababa');
  assert.equal(row.reveal_at.toISOString(), '2026-12-24T21:00:00.000Z');
});

test('recovery: the key restores ownership on a new device; wrong keys and floods are refused', async () => {
  const phone = client(t.base);
  const tok = () => mint(t.config, 'recover', 'recover');
  const bad = await phone.post('/recover', { form: { form_token: tok(), recovery_key: 'UTT1-0000-0000-0000-0000-0000-0000-0000-0000' } });
  assert.equal(bad.status, 422);
  const good = await phone.post('/recover', { form: { form_token: tok(), recovery_key: owner.key.toLowerCase().replaceAll('-', ' ') } });
  assert.equal(good.status, 303);
  assert.equal(good.headers.get('location'), '/my-tree?n=recovered');
  assert.equal((await phone.get('/api/me')).json().owner.slug, owner.slug);
  const flood = client(t.base, { ip: '192.0.2.250' });
  let last;
  for (let i = 0; i < 11; i++) last = await flood.post('/recover', { form: { form_token: tok(), recovery_key: `UTT1-${'1234-'.repeat(7)}123${i % 10}` } });
  assert.equal(last.status, 429);
});

test('a new recovery key revokes the old key and every other device', async () => {
  const laptop = client(t.base);
  await laptop.post('/recover', { form: { form_token: mint(t.config, 'recover', 'recover'), recovery_key: owner.key } });
  assert.ok((await laptop.get('/api/me')).json().owner);
  const r = await ownerClient.post('/my-tree/recovery-key', { form: { form_token: owner.ownerToken } });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  const newKey = /(UTT1(?:-[0-9A-Z]{4}){8})/.exec(r.text)[1];
  assert.notEqual(newKey, owner.key);
  assert.equal((await laptop.get('/api/me')).json().owner, null, 'other device signed out');
  assert.equal((await ownerClient.get('/api/me')).json().owner.slug, owner.slug, 'this device stays in');
  const old = await client(t.base).post('/recover', { form: { form_token: mint(t.config, 'recover', 'recover'), recovery_key: owner.key } });
  assert.equal(old.status, 422);
  const fresh = await client(t.base).post('/recover', { form: { form_token: mint(t.config, 'recover', 'recover'), recovery_key: newKey } });
  assert.equal(fresh.status, 303);
  owner.key = newKey;
});

test('key confirmation is recorded only for the owner', async () => {
  const r = await ownerClient.post('/my-tree/key-saved', { form: { form_token: owner.ownerToken, saved: 'yes' } });
  assert.equal(r.status, 303);
  assert.equal((await ownerClient.get('/api/me')).json().owner.keyConfirmed, true);
});

test('sign out ends the session in the database, not just in the browser', async () => {
  const c = client(t.base);
  const o = await createTree(t, c);
  const cookie = [...c.jar].map(([k, v]) => `${k}=${v}`).join('; ');
  const r = await c.post('/my-tree/sign-out', { form: { form_token: o.ownerToken } });
  assert.equal(r.status, 303);
  assert.match(r.headers.getSetCookie().join(), /Max-Age=0/);
  const replay = await client(t.base).get('/api/me', { headers: { Cookie: cookie } });
  assert.equal(replay.json().owner, null, 'an old copy of the cookie no longer works');
});

test('delete removes the tree and every gift, and needs explicit confirmation', async () => {
  const c = client(t.base);
  const o = await createTree(t, c);
  await placeGift(t, client(t.base), o.slug, { message: 'to be deleted' });
  const delTok = (await c.get('/my-tree/delete')).text.match(/name="form_token" value="([^"]+)"/)[1];
  const noConfirm = await c.post('/my-tree/delete', { form: { form_token: delTok } });
  assert.equal(noConfirm.status, 422);
  const wrongPurpose = await c.post('/my-tree/delete', { form: { form_token: o.ownerToken, confirm: 'delete' } });
  assert.equal(wrongPurpose.status, 403, 'an ordinary owner token cannot delete');
  const done = await c.post('/my-tree/delete', { form: { form_token: delTok, confirm: 'delete' } });
  assert.equal(done.status, 200);
  assert.equal((await client(t.base).get(`/tree/${o.slug}`)).status, 404);
  assert.equal((await t.db.su.query('SELECT count(*)::int n FROM utt.gifts WHERE tree_id = $1', [o.treeId])).rows[0].n, 0);
  assert.equal((await t.db.su.query('SELECT count(*)::int n FROM utt.owner_sessions WHERE tree_id = $1', [o.treeId])).rows[0].n, 0);
});

test('missing-tree probing is rate-limited (slug scanning)', async () => {
  const c = client(t.base, { ip: '192.0.2.99' });
  let last;
  for (let i = 0; i < 121; i++) last = await c.get(`/tree/${String(i).padStart(12, '0')}`);
  assert.equal(last.status, 429);
});

test('security headers on pages, JSON and errors', async () => {
  for (const p of ['/', `/tree/${owner.slug}`, `/api/trees/${owner.slug}`, '/does-not-exist', '/my-tree']) {
    const r = await client(t.base).get(p);
    const csp = r.headers.get('content-security-policy');
    assert.match(csp, /default-src 'self'/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval/);
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(r.headers.get('x-frame-options'), 'DENY');
    assert.equal(r.headers.get('x-powered-by'), null);
  }
  const err = await client(t.base).get('/api/trees/nope');
  assert.equal(err.status, 404);
  assert.deepEqual(Object.keys(err.json()).sort(), ['error', 'message', 'requestId']);
});
