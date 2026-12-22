import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { decryptField, giftAad } from '../../src/security/crypto.js';
import { startTestApp } from '../helpers/app.js';
import { client, createTree, field, GIFT, mint, placeGift } from '../helpers/http.js';

let t;
let slug;
let treeId;
const gifts = async () => (await t.db.su.query('SELECT * FROM utt.gifts WHERE tree_id = $1 ORDER BY created_at', [treeId])).rows;
const count = async (s = slug) => (await client(t.base).get(`/api/trees/${s}`)).json().giftCount;

before(async () => {
  t = await startTestApp();
  ({ slug, treeId } = await createTree(t, client(t.base)));
});
after(async () => { await t.stop(); });

test('GET /send/:slug renders the form with a token and a fresh idempotency key', async () => {
  const r = await client(t.base).get(`/send/${slug}`);
  assert.equal(r.status, 200);
  assert.match(field(r.text, 'idempotency_key'), /^[0-9a-f-]{36}$/);
  assert.notEqual(field(r.text, 'idempotency_key'), field((await client(t.base).get(`/send/${slug}`)).text, 'idempotency_key'));
  assert.match(r.text, /Place Gift/);
  assert.equal(r.headers.get('cache-control'), 'no-store');
});

test('anonymous gift: stored encrypted, no name at all, box design saved, count goes up', async () => {
  const before = await count();
  const r = await placeGift(t, client(t.base), slug, { message: 'Anon hello 🎄', sender_name: 'Should Not Be Kept', shape: 'tall', wrapping_color: 'purple', ribbon: 'curly', pattern: 'stars', category: 'wish' });
  assert.equal(r.status, 303);
  assert.match(r.headers.get('location'), new RegExp(`^/send/${slug}/placed\\?box=tall\\.purple\\.curly\\.stars$`));
  const g = (await gifts()).at(-1);
  assert.equal(g.is_anonymous, true);
  assert.equal(g.sender_name_enc, null);
  assert.equal(g.shape, 'tall');
  assert.equal(g.wrapping_color, 'purple');
  assert.equal(g.ribbon, 'curly');
  assert.equal(g.pattern, 'stars');
  assert.equal(g.category, 'wish');
  assert.ok(!g.message_enc.includes(Buffer.from('Anon hello')));
  assert.equal(decryptField(t.config.messageKeys, g.message_enc, giftAad(treeId, g.id, 'message')), 'Anon hello 🎄');
  assert.ok(!JSON.stringify(await t.db.su.query('SELECT * FROM utt.gifts')).includes('Should Not Be Kept'));
  assert.equal(await count(), before + 1);
});

test('signed gift: the name is stored encrypted and bound to this gift', async () => {
  const r = await placeGift(t, client(t.base), slug, { message: 'Signed hello', sender_mode: 'signed', sender_name: 'Abel' });
  assert.equal(r.status, 303);
  const g = (await gifts()).at(-1);
  assert.equal(g.is_anonymous, false);
  assert.ok(!g.sender_name_enc.includes(Buffer.from('Abel')));
  assert.equal(decryptField(t.config.messageKeys, g.sender_name_enc, giftAad(treeId, g.id, 'sender_name')), 'Abel');
  assert.throws(() => decryptField(t.config.messageKeys, g.sender_name_enc, giftAad(treeId, g.id, 'message')));
});

test('signed without a name is refused; a missing sender choice is refused', async () => {
  assert.equal((await placeGift(t, client(t.base), slug, { sender_mode: 'signed', sender_name: '' })).status, 422);
  assert.equal((await placeGift(t, client(t.base), slug, { sender_mode: '' })).status, 422);
  assert.equal((await placeGift(t, client(t.base), slug, { sender_mode: 'admin' })).status, 422);
});

test('extra fields cannot change anonymity, target tree, status, id or reveal state', async () => {
  const { treeId: otherId, slug: otherSlug } = await createTree(t, client(t.base));
  const id = randomUUID();
  const r = await placeGift(t, client(t.base), slug, {
    message: 'mass assignment probe', is_anonymous: 'false', sender_name: 'Mallory', tree_id: otherId, status: 'hidden_by_owner', id, opened_at: '2026-01-01', category: 'memory',
  });
  assert.equal(r.status, 303);
  const g = (await gifts()).at(-1);
  assert.equal(g.tree_id, treeId);
  assert.equal(g.is_anonymous, true);
  assert.equal(g.sender_name_enc, null);
  assert.equal(g.status, 'ok');
  assert.notEqual(g.id, id);
  assert.equal(g.opened_at, null);
  assert.equal(await count(otherSlug), 0);
});

test('validation: message length, enums, unknown trees', async () => {
  const c = client(t.base);
  assert.equal((await placeGift(t, c, slug, { message: '   ' })).status, 422);
  assert.equal((await placeGift(t, c, slug, { message: 'a'.repeat(1001) })).status, 422);
  assert.equal((await placeGift(t, c, slug, { message: 'b'.repeat(1000) })).status, 303);
  assert.equal((await placeGift(t, c, slug, { wrapping_color: 'black' })).status, 422);
  assert.equal((await placeGift(t, c, slug, { shape: '<svg onload=alert(1)>' })).status, 422);
  assert.equal((await placeGift(t, c, slug, { category: 'admin' })).status, 422);
  assert.equal((await placeGift(t, c, slug, { idempotency_key: "1' OR '1'='1" })).status, 422);
  assert.equal((await c.post('/send/zzzzzzzzzzzz', { form: { form_token: mint(t.config, 'gift', 'zzzzzzzzzzzz'), ...GIFT, idempotency_key: randomUUID() } })).status, 404);
  assert.equal((await c.get("/send/abc'--")).status, 404);
});

test('an invalid enum on a re-shown form never breaks the page', async () => {
  const r = await placeGift(t, client(t.base), slug, { message: '', shape: 'heart', wrapping_color: 'x', ribbon: 'y', pattern: 'z' });
  assert.equal(r.status, 422);
  assert.match(r.text, /field-error/);
});

test('HTML in a message is never executed: it is stored as text', async () => {
  const r = await placeGift(t, client(t.base), slug, { message: '<script>alert(1)</script>' });
  assert.equal(r.status, 303);
  const g = (await gifts()).at(-1);
  assert.equal(decryptField(t.config.messageKeys, g.message_enc, giftAad(treeId, g.id, 'message')), '<script>alert(1)</script>');
  const re = await placeGift(t, client(t.base), slug, { message: '<script>alert(1)</script>', sender_mode: '' });
  assert.equal(re.status, 422);
  assert.ok(!re.text.includes('<script>alert(1)</script>'));
  assert.ok(re.text.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
});

test('duplicates: the same submission twice stores one gift', async () => {
  const c = client(t.base);
  const key = randomUUID();
  const before = await count();
  const a = await placeGift(t, c, slug, { message: 'double click', idempotency_key: key });
  const b = await placeGift(t, c, slug, { message: 'double click', idempotency_key: key });
  assert.equal(a.status, 303);
  assert.equal(b.status, 303);
  assert.equal(await count(), before + 1);
});

test('P4-01: the same words from the same network are separate gifts, never silently dropped', async () => {
  const c = client(t.base);
  const before = await count();
  const mom = await placeGift(t, c, slug, { message: 'Merry Christmas, we love you!', sender_mode: 'signed', sender_name: 'Mom' });
  const dad = await placeGift(t, c, slug, { message: 'Merry Christmas, we love you!', sender_mode: 'signed', sender_name: 'Dad' });
  const anon = await placeGift(t, c, slug, { message: 'Merry Christmas, we love you!' });
  for (const r of [mom, dad, anon]) assert.equal(r.status, 303);
  assert.equal(await count(), before + 3);
});

test('P4-08: the same idempotency key with different content is refused (409), not dropped or overwritten', async () => {
  const c = client(t.base);
  const key = randomUUID();
  const before = await count();
  assert.equal((await placeGift(t, c, slug, { message: 'first version', idempotency_key: key })).status, 303);
  const edited = await placeGift(t, c, slug, { message: 'edited version', idempotency_key: key });
  assert.equal(edited.status, 409);
  assert.match(edited.text, /already under the tree/);
  assert.ok(edited.text.includes('edited version'), 'what they wrote is kept on the page');
  const fresh = /name="idempotency_key" value="([0-9a-f-]{36})"/.exec(edited.text)?.[1];
  assert.ok(fresh && fresh !== key, 'the form carries a new key, so pressing again sends a new gift');
  assert.equal(await count(), before + 1);
  const g = (await t.db.su.query('SELECT message_enc, id FROM utt.gifts WHERE tree_id = $1 AND idempotency_key = $2', [treeId, key])).rows[0];
  assert.equal(decryptField(t.config.messageKeys, g.message_enc, giftAad(treeId, g.id, 'message')), 'first version');
  const json = await c.post(`/send/${slug}`, { json: { ...GIFT, form_token: mint(t.config, 'gift', slug), idempotency_key: key, message: 'edited version' } });
  assert.equal(json.status, 409);
  assert.equal(json.json().error, 'already_placed');
});

test('concurrent identical submissions still store one gift', async () => {
  const c = client(t.base);
  const key = randomUUID();
  const before = await count();
  const rs = await Promise.all(Array.from({ length: 5 }, () => placeGift(t, c, slug, { message: 'race', idempotency_key: key })));
  for (const r of rs) assert.equal(r.status, 303);
  assert.equal(await count(), before + 1);
});

test('oversized and malformed payloads are refused before any work', async () => {
  const c = client(t.base);
  const big = await c.post(`/send/${slug}`, { raw: `message=${'a'.repeat(20_000)}` });
  assert.equal(big.status, 413);
  const many = await c.post(`/send/${slug}`, { raw: Array.from({ length: 60 }, (_, i) => `f${i}=1`).join('&') });
  assert.equal(many.status, 400);
  const badJson = await c.post(`/send/${slug}`, { raw: '{"message":', contentType: 'application/json' });
  assert.equal(badJson.status, 400);
  assert.ok(!badJson.text.includes('SyntaxError'));
  // repeated fields arrive as arrays and are refused, not coerced
  const params = new URLSearchParams({ form_token: mint(t.config, 'gift', slug), idempotency_key: randomUUID(), ...GIFT });
  params.append('message', 'second copy');
  const arr = await c.post(`/send/${slug}`, { raw: params.toString() });
  assert.equal(arr.status, 422);
});

test('JSON clients get the same rules and a JSON answer', async () => {
  const c = client(t.base);
  const ok = await c.post(`/send/${slug}`, { json: { form_token: mint(t.config, 'gift', slug), idempotency_key: randomUUID(), ...GIFT, message: 'via json' } });
  assert.equal(ok.status, 201);
  assert.equal(ok.json().ok, true);
  const bad = await c.post(`/send/${slug}`, { json: { form_token: mint(t.config, 'gift', slug), idempotency_key: randomUUID(), ...GIFT, message: ['array'] } });
  assert.equal(bad.status, 422);
  assert.deepEqual(Object.keys(bad.json()).sort(), ['error', 'fields']);
});

test('CSRF and form-token rules apply to gifts', async () => {
  const c = client(t.base);
  const base = { ...GIFT, idempotency_key: randomUUID() };
  assert.equal((await c.post(`/send/${slug}`, { form: base })).status, 403);
  assert.equal((await c.post(`/send/${slug}`, { form: { ...base, form_token: mint(t.config, 'gift', 'othertreeslg') } })).status, 403);
  assert.equal((await c.post(`/send/${slug}`, { form: { ...base, form_token: mint(t.config, 'gift', slug) }, headers: { Origin: 'http://evil.example' } })).status, 403);
  const fast = await c.post(`/send/${slug}`, { form: { ...base, message: 'keep my words', form_token: mint(t.config, 'gift', slug, 0) } });
  assert.equal(fast.status, 400);
  assert.match(fast.text, /keep my words/, 'what they wrote is kept');
});

test('rate limit: over 20 gifts per network in 10 minutes needs a solved challenge; over 120 is refused (429)', async () => {
  const { slug: s2 } = await createTree(t, client(t.base));
  const c = client(t.base, { ip: '192.0.2.50' });
  const statuses = [];
  for (let i = 0; i < 20; i++) statuses.push((await placeGift(t, c, s2, { message: `note ${i}` })).status);
  assert.deepEqual(statuses, Array(20).fill(303));
  const challenged = await placeGift(t, c, s2, { message: 'needs a puzzle' });
  assert.equal(challenged.status, 429);
  assert.match(challenged.text, /keep this page open for a few seconds/);
  assert.match(challenged.text, /needs a puzzle/, 'what they wrote is kept');
  assert.equal(await count(s2), 20, 'nothing stored without a solution');
  // the refused attempt above counted too: 21 requests so far, the hard limit is 120
  for (let i = 0; i < 99; i++) assert.equal((await placeGift(t, c, s2, { message: `solved ${i}`, solve: true })).status, 303, `gift ${i + 21}`);
  const hard = await placeGift(t, c, s2, { message: 'one too many', solve: true });
  assert.equal(hard.status, 429);
  assert.ok(Number(hard.headers.get('retry-after')) > 0);
  assert.equal(await count(s2), 119);
  // P3-02: the busy tree is not blocked for genuine senders; past the per-tree
  // soft limit they just solve the puzzle their page already computed
  const other = client(t.base, { ip: '192.0.2.51' });
  assert.equal((await placeGift(t, other, s2, { message: 'different network' })).status, 429);
  assert.equal((await placeGift(t, other, s2, { message: 'different network', solve: true })).status, 303);
});

test('rate limit: IPv6 addresses in the same /64 share a budget', async () => {
  const { slug: s3 } = await createTree(t, client(t.base));
  for (let i = 0; i < 20; i++) {
    const r = await placeGift(t, client(t.base, { ip: `2001:db8:1:2::${(i + 1).toString(16)}` }), s3, { message: `v6 ${i}` });
    assert.equal(r.status, 303);
  }
  assert.equal((await placeGift(t, client(t.base, { ip: '2001:db8:1:2:ffff::9' }), s3, { message: 'v6 more' })).status, 429);
  assert.equal((await placeGift(t, client(t.base, { ip: '2001:db8:1:3::9' }), s3, { message: 'next /64' })).status, 303);
});

test('P3-03: many people sending the same popular message are never refused', async () => {
  const { slug: s6 } = await createTree(t, client(t.base));
  const results = [];
  for (let i = 0; i < 25; i++) {
    const c = client(t.base, { ip: `192.0.2.${100 + i}` });
    let r = await placeGift(t, c, s6, { message: 'Merry Christmas!' });
    if (r.status === 429) r = await placeGift(t, c, s6, { message: 'Merry Christmas!', solve: true });
    results.push(r.status);
  }
  assert.deepEqual(results, Array(25).fill(303));
  assert.equal(await count(s6), 25);
});

test('a suspended tree looks like a missing one', async () => {
  const { slug: s4, treeId: id4 } = await createTree(t, client(t.base));
  await t.db.su.query("UPDATE utt.trees SET status = 'suspended' WHERE id = $1", [id4]);
  assert.equal((await client(t.base).get(`/tree/${s4}`)).status, 404);
  assert.equal((await placeGift(t, client(t.base), s4)).status, 404);
});

test('at the reveal moment gifts close (server clock, owner timezone)', async () => {
  const { slug: s5 } = await createTree(t, client(t.base), { timezone: 'Pacific/Kiritimati' });
  await t.db.setNow('2027-01-06T09:59:59Z');
  assert.equal((await placeGift(t, client(t.base), s5, { message: 'just in time' })).status, 303);
  await t.db.setNow('2027-01-06T10:00:00Z');
  const late = await placeGift(t, client(t.base), s5, { message: 'too late' });
  assert.equal(late.status, 409);
  const page = await client(t.base).get(`/send/${s5}`);
  assert.match(page.text, /Gifts are closed/);
  assert.ok(!(await client(t.base).get(`/tree/${s5}`)).text.includes('Leave a Gift'));
  assert.equal((await placeGift(t, client(t.base), slug, { message: 'Addis still open' })).status, 303, 'other timezones still open');
  await t.db.setNow(null);
});
