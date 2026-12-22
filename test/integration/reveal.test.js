// Phase 4: the Christmas reveal over HTTP, and the data-reliability behaviour
// of gift submission. Real app, real database, test clock. Every "client
// says it's Christmas" trick is tried and must change nothing.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import pg from 'pg';
import { createApp } from '../../src/app.js';
import { createStore } from '../../src/db/store.js';
import { startTestApp } from '../helpers/app.js';
import { client, createTree, GIFT, mint, placeGift } from '../helpers/http.js';

let t;
/** owner A with three gifts: signed, anonymous, and one moderators will remove */
let A;
let B;
const ADDIS = '2027-01-06T21:00:00Z';
const before1s = new Date(Date.parse(ADDIS) - 1000).toISOString();
const SIGNED_MSG = 'Thank you for every Sunday dinner. Love, your sister';
const ANON_MSG = 'Someone here is very proud of you';
const REMOVED_MSG = 'this one will be removed by moderators';

const giftIds = async (treeId) => (await t.db.su.query('SELECT id, is_anonymous, shape FROM utt.gifts WHERE tree_id = $1 ORDER BY id', [treeId])).rows;
/** A's three gifts by what they are (they share one placement time on the test clock). */
const aGifts = async () => {
  const g = await giftIds(A.treeId);
  return { signed: g.find((x) => !x.is_anonymous), anon: g.find((x) => x.is_anonymous && x.shape !== 'tall'), removed: g.find((x) => x.shape === 'tall') };
};

before(async () => {
  t = await startTestApp();
  await t.db.setNow('2026-12-30T12:00:00Z');
  // createTree signs the given client in as the owner
  const ca = client(t.base);
  A = { c: ca, ...(await createTree(t, ca)) };
  const cb = client(t.base);
  B = { c: cb, ...(await createTree(t, cb, { display_name: 'Bekele' })) };
  assert.equal((await placeGift(t, client(t.base), A.slug, { message: SIGNED_MSG, sender_mode: 'signed', sender_name: 'Selam', category: 'thank_you' })).status, 303);
  assert.equal((await placeGift(t, client(t.base), A.slug, { message: ANON_MSG })).status, 303);
  assert.equal((await placeGift(t, client(t.base), A.slug, { message: REMOVED_MSG, shape: 'tall' })).status, 303);
  assert.equal((await placeGift(t, client(t.base), B.slug, { message: 'for B only' })).status, 303);
});
after(async () => { await t.stop(); });

const noContent = (html) => {
  for (const m of [SIGNED_MSG, ANON_MSG, REMOVED_MSG, 'Selam', 'for B only']) assert.ok(!html.includes(m), `leaked: ${m}`);
};

// ---------------------------------------------------------------- before

test('one second before the reveal: every reveal page is sealed (403), whatever the client claims', async () => {
  await t.db.setNow(before1s);
  const [g] = await giftIds(A.treeId);
  const tricks = [
    {},
    { headers: { Date: 'Thu, 07 Jan 2027 12:00:00 GMT' } },
    { headers: { Cookie: `utt_s=${A.c.jar.get('utt_s')}; revealed=1; now=2027-01-14` } },
  ];
  for (const path of ['/my-tree/open', `/my-tree/open/${g.id}`, '/my-tree/memories', '/my-tree/open?revealed=1&now=2027-01-14', `/my-tree/open/${g.id}?just=1&force=1`]) {
    for (const o of tricks) {
      const r = await A.c.get(path, o);
      assert.equal(r.status, 403, `${path} ${JSON.stringify(o)}`);
      assert.match(r.text, /still wrapped/);
      noContent(r.text);
      assert.equal(r.headers.get('cache-control'), 'no-store');
    }
  }
  const open = await A.c.post(`/my-tree/open/${g.id}`, { form: { form_token: mint(t.config, 'open', A.treeId), revealed: '1', now: '2027-01-14T00:00:00Z' } });
  assert.equal(open.status, 403);
  noContent(open.text);
  const rep = await A.c.post(`/my-tree/open/${g.id}/report`, { form: { form_token: mint(t.config, 'open', A.treeId), reason: 'spam' } });
  assert.equal(rep.status, 403);
  assert.equal((await t.db.su.query('SELECT count(*)::int n FROM utt.gifts WHERE tree_id = $1 AND opened_at IS NOT NULL', [A.treeId])).rows[0].n, 0);
  assert.equal((await t.db.su.query('SELECT count(*)::int n FROM utt.gift_reports WHERE tree_id = $1', [A.treeId])).rows[0].n, 0);
  // the owner page and the public API agree: not yet
  const api = (await client(t.base).get(`/api/trees/${A.slug}`)).json();
  assert.equal(api.revealed, false);
  assert.equal(api.revealAt, new Date(ADDIS).toISOString());
  const mine = await A.c.get('/my-tree');
  assert.doesNotMatch(mine.text, /Open your gifts/);
  noContent(mine.text);
});

test('no session: reveal pages send you to /my-tree, reveal actions are refused (401)', async () => {
  await t.db.setNow(ADDIS);
  const [g] = await giftIds(A.treeId);
  const v = client(t.base);
  for (const p of ['/my-tree/open', `/my-tree/open/${g.id}`, '/my-tree/memories']) {
    const r = await v.get(p);
    assert.equal(r.status, 303, p);
    assert.equal(r.headers.get('location'), '/my-tree');
  }
  // a valid-looking token for A's tree does not make a stranger the owner
  const r = await v.post(`/my-tree/open/${g.id}`, { form: { form_token: mint(t.config, 'open', A.treeId) } });
  assert.equal(r.status, 401);
  noContent(r.text);
  await t.db.setNow('2026-12-30T12:00:00Z');
});

// ---------------------------------------------------------------- after

test('at the exact reveal instant: the boxes are listed with wrapping only; a wrapped gift shows no content', async () => {
  await t.db.setNow(ADDIS);
  const api = (await client(t.base).get(`/api/trees/${A.slug}`)).json();
  assert.equal(api.revealed, true);
  assert.equal(api.acceptingGifts, false);
  const list = await A.c.get('/my-tree/open');
  assert.equal(list.status, 200);
  assert.match(list.text, /your gifts are here/);
  assert.match(list.text, /opened <strong>0<\/strong> of <strong>3 gifts/);
  noContent(list.text);
  const ids = await giftIds(A.treeId);
  for (const g of ids) assert.ok(list.text.includes(`/my-tree/open/${g.id}`));
  const one = await A.c.get(`/my-tree/open/${ids[0].id}`);
  assert.equal(one.status, 200);
  assert.match(one.text, /Unwrap this gift/);
  noContent(one.text);
  assert.equal(one.headers.get('cache-control'), 'no-store');
  assert.equal(one.headers.get('referrer-policy'), 'same-origin');
  // the owner page now leads to the gifts
  const mine = await A.c.get('/my-tree');
  assert.match(mine.text, /href="\/my-tree\/open"/);
});

test('unwrapping: the message appears, signed gifts show the sender, anonymous ones never do; reopening works', async () => {
  await t.db.setNow('2027-01-07T06:30:00Z');
  const { signed, anon } = await aGifts();
  const token = mint(t.config, 'open', A.treeId);
  const r = await A.c.post(`/my-tree/open/${signed.id}`, { form: { form_token: token } });
  assert.equal(r.status, 303);
  assert.equal(r.headers.get('location'), `/my-tree/open/${signed.id}?just=1`);
  const page = await A.c.get(`/my-tree/open/${signed.id}?just=1`);
  assert.ok(page.text.includes(SIGNED_MSG));
  assert.match(page.text, /From <strong dir="auto">Selam<\/strong>/);
  assert.match(page.text, /Thank You/);
  assert.match(page.text, /is-unwrapping/);
  assert.ok(!page.text.includes(ANON_MSG), 'only this gift');

  await t.db.setNow('2027-01-07T06:31:00Z');
  assert.equal((await A.c.post(`/my-tree/open/${anon.id}`, { form: { form_token: token } })).status, 303);
  const ap = await A.c.get(`/my-tree/open/${anon.id}`);
  assert.ok(ap.text.includes(ANON_MSG));
  assert.match(ap.text, /chose to stay anonymous/);
  assert.doesNotMatch(ap.text, /is-unwrapping/, 'the animation only plays right after unwrapping');
  // the sender of the anonymous gift is nowhere in the database to leak
  const row = (await t.db.su.query('SELECT sender_name_enc FROM utt.gifts WHERE id = $1', [anon.id])).rows[0];
  assert.equal(row.sender_name_enc, null);

  // the next day: still readable, first opening time kept
  await t.db.setNow('2027-01-08T09:00:00Z');
  const again = await A.c.get(`/my-tree/open/${signed.id}`);
  assert.ok(again.text.includes(SIGNED_MSG));
  assert.equal((await A.c.post(`/my-tree/open/${signed.id}`, { form: { form_token: token } })).status, 303);
  const opened = (await t.db.su.query('SELECT opened_at FROM utt.gifts WHERE id = $1', [signed.id])).rows[0].opened_at;
  assert.equal(opened.toISOString(), '2027-01-07T06:30:00.000Z');
});

test('the memory book lists opened gifts in the order they were opened, with safe display', async () => {
  await t.db.setNow('2027-01-08T09:00:00Z');
  const r = await A.c.get('/my-tree/memories');
  assert.equal(r.status, 200);
  const i1 = r.text.indexOf(SIGNED_MSG);
  const i2 = r.text.indexOf(ANON_MSG);
  assert.ok(i1 > 0 && i2 > i1, 'signed (opened first) before anonymous');
  assert.ok(!r.text.includes(REMOVED_MSG), 'unopened gifts are not in the book');
  assert.match(r.text, /2 gifts opened, 1 still wrapped/);
  assert.match(r.text, /dir="auto"/);
});

test('HTML in a message is shown as text, never run', async () => {
  const s = client(t.base);
  await t.db.setNow('2026-12-30T12:00:00Z');
  const c = client(t.base);
  const o = await createTree(t, c, { display_name: 'Xss' });
  assert.equal((await placeGift(t, s, o.slug, { message: '<img src=x onerror=alert(1)> & "quotes"' })).status, 303);
  await t.db.setNow(ADDIS);
  const [g] = await giftIds(o.treeId);
  await c.post(`/my-tree/open/${g.id}`, { form: { form_token: mint(t.config, 'open', o.treeId) } });
  const page = await c.get(`/my-tree/open/${g.id}`);
  assert.ok(page.text.includes('&lt;img src=x onerror=alert(1)&gt; &amp; &#34;quotes&#34;'));
  assert.ok(!page.text.includes('<img src=x'));
  const book = await c.get('/my-tree/memories');
  assert.ok(!book.text.includes('<img src=x'));
});

test('another owner gets nothing from A\'s gifts: 404, nothing opened, nothing reported', async () => {
  await t.db.setNow('2027-01-08T09:00:00Z');
  const ids = await giftIds(A.treeId);
  const third = (await aGifts()).removed;
  for (const g of ids) {
    const r = await B.c.get(`/my-tree/open/${g.id}`);
    assert.equal(r.status, 404);
    noContent(r.text);
  }
  const op = await B.c.post(`/my-tree/open/${third.id}`, { form: { form_token: mint(t.config, 'open', B.treeId) } });
  assert.equal(op.status, 404);
  const rep = await B.c.post(`/my-tree/open/${third.id}/report`, { form: { form_token: mint(t.config, 'open', B.treeId), reason: 'spam' } });
  assert.equal(rep.status, 404);
  // A's token in B's session: refused before anything happens
  const cross = await B.c.post(`/my-tree/open/${third.id}`, { form: { form_token: mint(t.config, 'open', A.treeId) } });
  assert.equal(cross.status, 403);
  assert.equal((await t.db.su.query('SELECT opened_at FROM utt.gifts WHERE id = $1', [third.id])).rows[0].opened_at, null);
  // B's own list only has B's gift
  const bl = await B.c.get('/my-tree/open');
  assert.match(bl.text, /of <strong>1 gift</);
  for (const g of ids) assert.ok(!bl.text.includes(g.id));
  // malformed ids and pages
  assert.equal((await A.c.get('/my-tree/open/not-a-uuid')).status, 404);
  assert.equal((await A.c.get('/my-tree/open?page=99')).status, 404);
  assert.equal((await A.c.get('/my-tree/open?page=-1')).status, 200);
});

test('reporting a gift after the reveal: stored for moderators, shown to the owner, nothing about the sender', async () => {
  await t.db.setNow('2027-01-08T09:00:00Z');
  const { signed } = await aGifts();
  const bad = await A.c.post(`/my-tree/open/${signed.id}/report`, { form: { form_token: mint(t.config, 'open', A.treeId), reason: 'nonsense' } });
  assert.equal(bad.status, 422);
  const r = await A.c.post(`/my-tree/open/${signed.id}/report`, { form: { form_token: mint(t.config, 'open', A.treeId), reason: 'harassment', note: 'not nice' } });
  assert.equal(r.status, 303);
  const page = await A.c.get(`/my-tree/open/${signed.id}`);
  assert.match(page.text, /You reported this gift/);
  const rep = (await t.db.su.query('SELECT gift_id, tree_id, reason, note, status FROM utt.gift_reports WHERE gift_id = $1', [signed.id])).rows;
  assert.deepEqual(rep, [{ gift_id: signed.id, tree_id: A.treeId, reason: 'harassment', note: 'not nice', status: 'open' }]);
  // twice: still one open report
  await A.c.post(`/my-tree/open/${signed.id}/report`, { form: { form_token: mint(t.config, 'open', A.treeId), reason: 'spam' } });
  assert.equal((await t.db.su.query('SELECT count(*)::int n FROM utt.gift_reports WHERE gift_id = $1', [signed.id])).rows[0].n, 1);
});

test('a gift removed by moderators disappears from the owner\'s list, page and memory book', async () => {
  await t.db.setNow('2027-01-08T09:00:00Z');
  const { removed } = await aGifts();
  await t.db.su.query("UPDATE utt.gifts SET status = 'removed_by_admin' WHERE id = $1", [removed.id]);
  assert.equal((await A.c.get(`/my-tree/open/${removed.id}`)).status, 404);
  const list = await A.c.get('/my-tree/open');
  assert.ok(!list.text.includes(removed.id));
  assert.match(list.text, /of <strong>2 gifts/);
  assert.equal((await A.c.post(`/my-tree/open/${removed.id}`, { form: { form_token: mint(t.config, 'open', A.treeId) } })).status, 404);
});

test('double open: five simultaneous unwraps of one gift all land on it, one opening time', async () => {
  await t.db.setNow('2026-12-30T12:00:00Z');
  const c = client(t.base);
  const o = await createTree(t, c, { display_name: 'Race' });
  await placeGift(t, client(t.base), o.slug, { message: 'race me' });
  await t.db.setNow(ADDIS);
  const [g] = await giftIds(o.treeId);
  const rs = await Promise.all(Array.from({ length: 5 }, () => c.post(`/my-tree/open/${g.id}`, { form: { form_token: mint(t.config, 'open', o.treeId) } })));
  for (const r of rs) assert.equal(r.status, 303);
  const { rows } = await t.db.su.query('SELECT opened_at FROM utt.gifts WHERE id = $1', [g.id]);
  assert.equal(rows.length, 1);
  assert.ok(rows[0].opened_at);
});

test('a tree with no gifts gets a kind page at the reveal, not an error', async () => {
  await t.db.setNow('2026-12-30T12:00:00Z');
  const c = client(t.base);
  await createTree(t, c, { display_name: 'Empty' });
  await t.db.setNow(ADDIS);
  const r = await c.get('/my-tree/open');
  assert.equal(r.status, 200);
  assert.match(r.text, /No gifts were left under your tree/);
  assert.equal((await c.get('/my-tree/memories')).status, 200);
});

test('pagination: 30 gifts over two pages of boxes, every gift exactly once', async () => {
  await t.db.setNow('2026-12-30T12:00:00Z');
  const c = client(t.base);
  const o = await createTree(t, c, { display_name: 'Many' });
  await t.db.su.query(`INSERT INTO utt.gifts (tree_id, idempotency_key, message_enc, is_anonymous, category, shape, wrapping_color, ribbon)
    SELECT $1, gen_random_uuid(), $2, true, 'wish', 'square', 'red', 'curly' FROM generate_series(1, 30)`, [o.treeId, Buffer.alloc(40, 1)]);
  await t.db.setNow(ADDIS);
  const p1 = await c.get('/my-tree/open');
  const p2 = await c.get('/my-tree/open?page=2');
  const ids = (html) => [...html.matchAll(/href="\/my-tree\/open\/([0-9a-f-]{36})"/g)].map((m) => m[1]);
  assert.equal(ids(p1.text).length, 24);
  assert.equal(ids(p2.text).length, 6);
  assert.equal(new Set([...ids(p1.text), ...ids(p2.text)]).size, 30);
  assert.match(p1.text, /rel="next"/);
  assert.equal((await c.get('/my-tree/open?page=3')).status, 404);
});

// ---------------------------------------------------------------- submission reliability

test('P4-09: counts returned to concurrent senders come from the database after their own insert', async () => {
  await t.db.setNow('2026-12-30T12:00:00Z');
  const c = client(t.base);
  const o = await createTree(t, c, { display_name: 'Count' });
  // different words from different networks: no soft limit applies
  const rs = await Promise.all(Array.from({ length: 10 }, (_, i) => client(t.base).post(`/send/${o.slug}`, {
    json: { ...GIFT, message: `count test ${i}`, form_token: mint(t.config, 'gift', o.slug), idempotency_key: randomUUID() },
  })));
  for (const r of rs) assert.equal(r.status, 201);
  const counts = rs.map((r) => r.json().giftCount);
  assert.equal(Math.max(...counts), 10);
  assert.ok(counts.every((n) => n >= 1 && n <= 10));
  assert.ok(new Set(counts).size > 1, `not all the same: ${counts}`);
  assert.equal((await client(t.base).get(`/api/trees/${o.slug}`)).json().giftCount, 10);
});

test('P4-07: a tree deleted while a gift is on its way gives "tree not found" (404), not a server error', async () => {
  await t.db.setNow('2026-12-30T12:00:00Z');
  const c = client(t.base);
  const o = await createTree(t, c, { display_name: 'Gone' });
  const original = t.store.giftByKey;
  t.store.giftByKey = async (treeId, key) => {
    await t.db.su.query('DELETE FROM utt.trees WHERE id = $1', [treeId]);
    return original(treeId, key);
  };
  try {
    const r = await client(t.base).post(`/send/${o.slug}`, { json: { ...GIFT, message: 'on its way', form_token: mint(t.config, 'gift', o.slug), idempotency_key: randomUUID() } });
    assert.equal(r.status, 404);
    assert.equal(r.json().error, 'tree_not_found');
  } finally {
    t.store.giftByKey = original;
  }
  assert.equal((await t.db.su.query('SELECT count(*)::int n FROM utt.gifts WHERE tree_id = $1', [o.treeId])).rows[0].n, 0);
});

test('P4-10: database unreachable gives 503 with Retry-After and a request id; no internals', async () => {
  // a second app whose pool points at a port where nothing listens
  const config = { ...t.config };
  const pool = new pg.Pool({ host: '127.0.0.1', port: 1, user: 'x', database: 'x', connectionTimeoutMillis: 1000 });
  const app = createApp({ config, store: createStore(pool) });
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    for (const p of [`/tree/${A.slug}`, `/api/trees/${A.slug}`, `/send/${A.slug}`]) {
      const r = await fetch(base + p, { headers: { 'x-test-ip': '203.0.113.9', ...(p.startsWith('/api') ? { accept: 'application/json' } : {}) } });
      const text = await r.text();
      assert.equal(r.status, 503, p);
      assert.equal(r.headers.get('retry-after'), '30');
      assert.doesNotMatch(text, /ECONNREFUSED|127\.0\.0\.1:1|stack|at \w+ \(/);
      if (p.startsWith('/api')) {
        assert.equal(JSON.parse(text).error, 'service_unavailable');
        assert.ok(JSON.parse(text).requestId);
      }
    }
    // a gift submission while the database is down is not reported as placed
    const send = await fetch(`${base}/send/${A.slug}`, {
      method: 'POST',
      headers: { 'x-test-ip': '203.0.113.9', Origin: config.appOrigin, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ ...GIFT, form_token: mint(config, 'gift', A.slug), idempotency_key: randomUUID() }),
    });
    assert.equal(send.status, 503);
    assert.doesNotMatch(await send.text(), /"ok":true/);
  } finally {
    await new Promise((r) => server.close(r));
    await pool.end();
  }
});
