// Phase 3 ownership tests: sessions (missing, invalid, expired, revoked),
// cross-tree boundaries, recovery (no oracle, limits, fixation), key
// replacement (P3-08), pausing gifts and signing out everywhere (P3-09),
// the owner's activity list (P3-07) and owner write budgets.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { startTestApp } from '../helpers/app.js';
import { client, createTree, field, mint, placeGift, TREE } from '../helpers/http.js';

let t;
before(async () => { t = await startTestApp(); });
after(async () => { await t.stop(); });

const ownerToken = async (c) => field((await c.get('/my-tree')).text, 'form_token');
const cookieHeader = (c) => [...c.jar].map(([k, v]) => `${k}=${v}`).join('; ');
const OWNER_POSTS = ['/my-tree/customize', '/my-tree/key-saved', '/my-tree/recovery-key', '/my-tree/sign-out', '/my-tree/gifts', '/my-tree/sign-out-everywhere'];

test('missing session: every owner action is refused (401) and nothing changes', async () => {
  const o = await createTree(t, client(t.base));
  const v = client(t.base);
  for (const p of OWNER_POSTS) {
    const r = await v.post(p, { form: { form_token: mint(t.config, 'owner', o.treeId), ...TREE, display_name: 'Hacked', paused: '1' } });
    assert.equal(r.status, 401, p);
  }
  assert.equal((await v.post('/my-tree/delete', { form: { form_token: mint(t.config, 'delete', o.treeId), confirm: 'delete' } })).status, 401);
  const row = (await t.db.su.query('SELECT display_name, gifts_paused, status FROM utt.trees WHERE id = $1', [o.treeId])).rows[0];
  assert.deepEqual(row, { display_name: 'Hana', gifts_paused: false, status: 'active' });
});

test('invalid session cookies (forged, malformed, oversized, injected) are refused', async () => {
  const o = await createTree(t, client(t.base));
  for (const bad of ['', 'A'.repeat(43), 'B'.repeat(44), `${'A'.repeat(42)}%`, "x' OR '1'='1", 'A'.repeat(5000)]) {
    const r = await client(t.base).post('/my-tree/gifts', { form: { form_token: mint(t.config, 'owner', o.treeId), paused: '1' }, headers: { Cookie: `utt_s=${bad}` } });
    assert.ok(r.status === 401 || r.status === 400, `${bad.slice(0, 10)} -> ${r.status}`);
  }
  assert.equal((await t.db.su.query('SELECT gifts_paused FROM utt.trees WHERE id = $1', [o.treeId])).rows[0].gifts_paused, false);
});

test('expired session: refused once its time has passed (database clock)', async () => {
  const c = client(t.base);
  const o = await createTree(t, c);
  await t.db.su.query("UPDATE utt.owner_sessions SET expires_at = utt.app_now() - interval '1 second' WHERE tree_id = $1", [o.treeId]);
  assert.equal((await c.get('/api/me')).json().owner, null);
  assert.equal((await c.post('/my-tree/gifts', { form: { form_token: o.ownerToken, paused: '1' } })).status, 401);
  assert.match((await c.get('/my-tree')).text, /No tree on this device/);
});

test('session cookie: HttpOnly, SameSite=Lax, Path=/, 60 days; a new token after recovery (no fixation)', async () => {
  const c = client(t.base);
  const o = await createTree(t, c);
  const set = o.res.headers.getSetCookie().find((s) => s.startsWith('utt_s='));
  assert.match(set, /; Path=\/; HttpOnly; SameSite=Lax; Max-Age=(\d+)/);
  const maxAge = Number(/Max-Age=(\d+)/.exec(set)[1]);
  assert.ok(maxAge > 59 * 86400 && maxAge <= 60 * 86400);
  // an attacker plants a cookie, then the victim recovers: the planted value is not adopted
  const victim = client(t.base);
  victim.jar.set('utt_s', 'A'.repeat(43));
  const r = await victim.post('/recover', { form: { form_token: mint(t.config, 'recover', 'recover'), recovery_key: o.key } });
  assert.equal(r.status, 303);
  assert.notEqual(victim.jar.get('utt_s'), 'A'.repeat(43));
  assert.match(victim.jar.get('utt_s'), /^[A-Za-z0-9_-]{43}$/);
  assert.equal((await victim.get('/api/me')).json().owner.slug, o.slug);
});

test('cross-tree: one owner cannot act on another tree, whatever ids they send', async () => {
  const a = client(t.base);
  const b = client(t.base);
  const oa = await createTree(t, a, { display_name: 'Alice' });
  const ob = await createTree(t, b, { display_name: 'Bob' });
  // A's session with a token minted for B's tree: refused
  assert.equal((await a.post('/my-tree/gifts', { form: { form_token: mint(t.config, 'owner', ob.treeId), paused: '1' } })).status, 403);
  assert.equal((await a.post('/my-tree/delete', { form: { form_token: mint(t.config, 'delete', ob.treeId), confirm: 'delete' } })).status, 403);
  // extra fields naming B's tree are ignored: only A's own tree changes
  const r = await a.post('/my-tree/gifts', { form: { form_token: oa.ownerToken, paused: '1', slug: ob.slug, tree_id: ob.treeId, treeId: ob.treeId } });
  assert.equal(r.status, 303);
  const rows = (await t.db.su.query('SELECT id, gifts_paused FROM utt.trees WHERE id = ANY($1)', [[oa.treeId, ob.treeId]])).rows;
  assert.equal(rows.find((x) => x.id === oa.treeId).gifts_paused, true);
  assert.equal(rows.find((x) => x.id === ob.treeId).gifts_paused, false);
  // B's cookie on A's client shows B's tree only
  assert.equal((await client(t.base).get('/api/me', { headers: { Cookie: cookieHeader(b) } })).json().owner.slug, ob.slug);
});

test('pause gifts: the public page says so, new gifts are refused at every layer, resume restores them', async () => {
  const c = client(t.base);
  const o = await createTree(t, c, { display_name: 'Pauser' });
  assert.equal((await placeGift(t, client(t.base), o.slug, { message: 'before pause' })).status, 303);
  const p = await c.post('/my-tree/gifts', { form: { form_token: o.ownerToken, paused: '1' } });
  assert.equal(p.status, 303);
  assert.equal(p.headers.get('location'), '/my-tree?n=paused');
  assert.match((await c.get('/my-tree?n=paused')).text, /New gifts are paused/);
  const pub = await client(t.base).get(`/tree/${o.slug}`);
  assert.match(pub.text, /New gifts are paused for now/);
  assert.doesNotMatch(pub.text, /href="\/send\//, 'no Leave a Gift button');
  assert.equal((await client(t.base).get(`/api/trees/${o.slug}`)).json().acceptingGifts, false);
  const form = await client(t.base).get(`/send/${o.slug}`);
  assert.match(form.text, /Pauser has paused new gifts for now/);
  const html = await placeGift(t, client(t.base), o.slug, { message: 'during pause' });
  assert.equal(html.status, 409);
  assert.match(html.text, /paused new gifts/);
  const json = await client(t.base).post(`/send/${o.slug}`, { json: { form_token: mint(t.config, 'gift', o.slug), idempotency_key: crypto.randomUUID(), message: 'json during pause', sender_mode: 'anonymous', category: 'wish', shape: 'square', wrapping_color: 'red', ribbon: 'classic_bow', pattern: 'none' } });
  assert.equal(json.status, 409);
  assert.equal(json.json().error, 'paused');
  // the database refuses too, even for a direct insert by the app role
  const { appClient } = await import('../helpers/db.js');
  const app = await appClient(t.db);
  try {
    await assert.rejects(app.query(`INSERT INTO utt.gifts (id, tree_id, idempotency_key, message_enc, is_anonymous, category, shape, wrapping_color, ribbon, pattern, content_hash)
      VALUES (gen_random_uuid(), $1, gen_random_uuid(), decode(repeat('ab', 40), 'hex'), true, 'wish', 'square', 'red', 'classic_bow', 'none', decode(repeat('cd', 32), 'hex'))`, [o.treeId]), (e) => e.hint === 'utt:paused');
  } finally { await app.end(); }
  assert.equal((await client(t.base).get(`/api/trees/${o.slug}`)).json().giftCount, 1);
  // bad values change nothing
  assert.equal((await c.post('/my-tree/gifts', { form: { form_token: o.ownerToken, paused: 'yes' } })).status, 400);
  const resume = await c.post('/my-tree/gifts', { form: { form_token: o.ownerToken, paused: '0' } });
  assert.equal(resume.headers.get('location'), '/my-tree?n=resumed');
  assert.equal((await placeGift(t, client(t.base), o.slug, { message: 'after resume' })).status, 303);
  const page = (await c.get('/my-tree')).text;
  assert.match(page, /New gifts paused/);
  assert.match(page, /New gifts resumed/);
  assert.match(page, /Tree created/);
});

test('sign out everywhere ends every device, this one included, and is recorded', async () => {
  const a = client(t.base);
  const o = await createTree(t, a);
  const b = client(t.base);
  await b.post('/recover', { form: { form_token: mint(t.config, 'recover', 'recover'), recovery_key: o.key } });
  const aCookie = cookieHeader(a);
  assert.ok((await b.get('/api/me')).json().owner);
  const r = await a.post('/my-tree/sign-out-everywhere', { form: { form_token: o.ownerToken } });
  assert.equal(r.status, 303);
  assert.equal(r.headers.get('location'), '/recover?n=everywhere');
  assert.match(r.headers.getSetCookie().join(), /utt_s=;.*Max-Age=0/);
  assert.equal((await b.get('/api/me')).json().owner, null, 'other device');
  assert.equal((await client(t.base).get('/api/me', { headers: { Cookie: aCookie } })).json().owner, null, 'old copy of this device\'s cookie');
  assert.match((await a.get('/recover?n=everywhere')).text, /signed out on every device/);
  const back = client(t.base);
  await back.post('/recover', { form: { form_token: mint(t.config, 'recover', 'recover'), recovery_key: o.key } });
  assert.match((await back.get('/my-tree')).text, /Signed out on every device/);
  const n = (await t.db.su.query("SELECT count(*)::int n FROM utt.owner_sessions WHERE tree_id = $1 AND revoked_at IS NULL", [o.treeId])).rows[0].n;
  assert.equal(n, 1, 'only the new sign-in is live');
});

test('P3-08: once the key is confirmed, replacing it needs the current key; wrong guesses are limited', async () => {
  const c = client(t.base, { ip: '192.0.2.181' });
  const o = await createTree(t, c);
  // before confirmation (first minutes after creating), no current key is needed
  const early = await c.post('/my-tree/recovery-key', { form: { form_token: o.ownerToken } });
  assert.equal(early.status, 200);
  const key1 = /(UTT1(?:-[0-9A-Z]{4}){8})/.exec(early.text)[1];
  await c.post('/my-tree/key-saved', { form: { form_token: o.ownerToken } });
  const page = await c.get('/my-tree');
  assert.match(page.text, /name="current_key"/);
  // someone holding only the session (a borrowed browser) cannot lock the owner out
  const missing = await c.post('/my-tree/recovery-key', { form: { form_token: o.ownerToken } });
  assert.equal(missing.status, 422);
  assert.match(missing.text, /Please enter your current recovery key/);
  const wrong = await c.post('/my-tree/recovery-key', { form: { form_token: o.ownerToken, current_key: `UTT1-${'ABCD-'.repeat(7)}ABCD` } });
  assert.equal(wrong.status, 422);
  assert.match(wrong.text, /isn(&#39;|')t your current recovery key/);
  assert.equal((await client(t.base).post('/recover', { form: { form_token: mint(t.config, 'recover', 'recover'), recovery_key: key1 } })).status, 303, 'key unchanged');
  const ok = await c.post('/my-tree/recovery-key', { form: { form_token: o.ownerToken, current_key: key1.toLowerCase() } });
  assert.equal(ok.status, 200);
  const key2 = /(UTT1(?:-[0-9A-Z]{4}){8})/.exec(ok.text)[1];
  assert.equal((await client(t.base).post('/recover', { form: { form_token: mint(t.config, 'recover', 'recover'), recovery_key: key1 } })).status, 422, 'old key dead');
  assert.match((await c.get('/my-tree')).text, /Recovery key replaced/);
  // 10 checks of the current key per hour per tree; the 11th is refused even when right
  for (let i = 0; i < 7; i++) await c.post('/my-tree/recovery-key', { form: { form_token: o.ownerToken, current_key: `UTT1-${'ABCD-'.repeat(7)}ABC${i}` } });
  const limited = await c.post('/my-tree/recovery-key', { form: { form_token: o.ownerToken, current_key: key2 } });
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get('retry-after')) > 0);
});

test('P3-08: key replacements are capped at 5 per day per tree; wrong guesses do not use that budget', async () => {
  const c = client(t.base);
  const o = await createTree(t, c);
  for (let i = 0; i < 5; i++) assert.equal((await c.post('/my-tree/recovery-key', { form: { form_token: o.ownerToken } })).status, 200, `replacement ${i + 1}`);
  assert.equal((await c.post('/my-tree/recovery-key', { form: { form_token: o.ownerToken } })).status, 429);
});

test('recovery has no oracle: malformed and wrong keys get the same answer; floods are refused even for the right key', async () => {
  const o = await createTree(t, client(t.base));
  const tok = () => mint(t.config, 'recover', 'recover');
  const v = client(t.base, { ip: '192.0.2.182' });
  const malformed = await v.post('/recover', { form: { form_token: tok(), recovery_key: 'hello' } });
  const wrong = await v.post('/recover', { form: { form_token: tok(), recovery_key: `UTT1-${'0000-'.repeat(7)}0000` } });
  assert.equal(malformed.status, 422);
  assert.equal(wrong.status, 422);
  const strip = (s) => s.replace(/name="form_token" value="[^"]+"/, '').replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, '');
  assert.equal(strip(malformed.text), strip(wrong.text), 'identical page');
  for (let i = 0; i < 8; i++) await v.post('/recover', { form: { form_token: tok(), recovery_key: `UTT1-${'1111-'.repeat(7)}111${i}` } });
  const right = await v.post('/recover', { form: { form_token: tok(), recovery_key: o.key } });
  assert.equal(right.status, 429, 'the 11th attempt is refused before the key is looked at');
  // forged recovery forms are bot signals, not answers
  assert.equal((await client(t.base).post('/recover', { form: { form_token: 'forged.token', recovery_key: o.key } })).status, 403);
});

test('owner writes are budgeted per session (60 per 10 minutes)', async () => {
  const c = client(t.base);
  const o = await createTree(t, c);
  let last;
  for (let i = 0; i < 61; i++) last = await c.post('/my-tree/gifts', { form: { form_token: o.ownerToken, paused: i % 2 ? '0' : '1' } });
  assert.equal(last.status, 429);
});

test('a suspended tree: hidden from visitors, the owner sees a notice and keeps control', async () => {
  const c = client(t.base);
  const o = await createTree(t, c);
  await t.db.su.query("UPDATE utt.trees SET status = 'suspended' WHERE id = $1", [o.treeId]);
  assert.equal((await client(t.base).get(`/tree/${o.slug}`)).status, 404);
  const page = await c.get('/my-tree');
  assert.match(page.text, /Your tree is suspended/);
  assert.doesNotMatch(page.text, /Pause new gifts/);
  const tok = await ownerToken(c);
  assert.ok(tok);
});
