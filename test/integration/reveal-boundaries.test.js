// Phase 6: the reveal boundary matrix over HTTP. For trees in four timezones
// (+14, daylight saving in the south, +3, daylight-saving-free -5), at one
// second before, the exact instant and one second after midnight on 7
// January (Genna) in the OWNER's timezone: what the owner, a visitor, the public API
// and the gift form are allowed. Then the server clock is moved back, to show
// that nothing (cookies, caches, earlier opening) keeps a tree open: the
// database clock is the only authority. Test clock only; no real dates change.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { startTestApp } from '../helpers/app.js';
import { client, createTree, mint, placeGift } from '../helpers/http.js';

const ZONES = {
  'Pacific/Kiritimati': '2027-01-06T10:00:00.000Z', // UTC+14
  'Australia/Sydney': '2027-01-06T13:00:00.000Z', // AEDT, summer time in January
  'Africa/Addis_Ababa': '2027-01-06T21:00:00.000Z', // UTC+3, no daylight saving
  'America/New_York': '2027-01-07T05:00:00.000Z', // EST in January
};
const at = (iso, deltaMs) => new Date(Date.parse(iso) + deltaMs).toISOString();
const canary = (tz) => `BOUNDARY-CANARY-${tz.replace(/\W/g, '-')}`;

let t;
/** @type {Record<string, { c: any, slug: string, treeId: string, giftId: string }>} */
const trees = {};

before(async () => {
  t = await startTestApp();
  await t.db.setNow('2026-12-30T12:00:00Z');
  for (const tz of Object.keys(ZONES)) {
    const c = client(t.base);
    const tr = await createTree(t, c, { display_name: `Zone ${tz.split('/')[1].slice(0, 20)}`, timezone: tz });
    assert.equal((await placeGift(t, client(t.base), tr.slug, { message: canary(tz), sender_mode: 'signed', sender_name: 'Edge' })).status, 303);
    const { rows } = await t.db.su.query('SELECT id FROM utt.gifts WHERE tree_id = $1', [tr.treeId]);
    trees[tz] = { c, slug: tr.slug, treeId: tr.treeId, giftId: rows[0].id };
  }
});
after(async () => { await t.db.setNow(null); await t.stop(); });

const noCanary = (html) => { for (const tz of Object.keys(ZONES)) assert.ok(!html.includes(canary(tz)), `leaked ${tz}`); };

test('each tree reveals at midnight 7 January (Genna) in its own timezone, as the API reports it', async () => {
  for (const [tz, iso] of Object.entries(ZONES)) {
    const api = (await client(t.base).get(`/api/trees/${trees[tz].slug}`)).json();
    assert.equal(api.revealAt, iso, tz);
    assert.equal(api.revealed, false, tz);
  }
});

test('one second before: sealed for the owner, still open for gifts, nothing leaks anywhere', async () => {
  for (const [tz, iso] of Object.entries(ZONES)) {
    const tr = trees[tz];
    await t.db.setNow(at(iso, -1000));
    const api = (await client(t.base).get(`/api/trees/${tr.slug}`)).json();
    assert.equal(api.revealed, false, tz);
    assert.equal(api.acceptingGifts, true, tz);
    noCanary(JSON.stringify(api));
    for (const p of ['/my-tree/open', `/my-tree/open/${tr.giftId}`, '/my-tree/memories']) {
      const r = await tr.c.get(p);
      assert.equal(r.status, 403, `${tz} ${p}`);
      noCanary(r.text);
    }
    const open = await tr.c.post(`/my-tree/open/${tr.giftId}`, { form: { form_token: mint(t.config, 'open', tr.treeId) } });
    assert.equal(open.status, 403, tz);
    noCanary(open.text);
    noCanary((await client(t.base).get(`/tree/${tr.slug}`)).text);
    noCanary((await tr.c.get('/my-tree')).text);
    // the last second still takes gifts
    assert.equal((await placeGift(t, client(t.base), tr.slug, { message: `last second ${tz}` })).status, 303, tz);
  }
  const opened = (await t.db.su.query('SELECT count(*)::int n FROM utt.gifts WHERE opened_at IS NOT NULL')).rows[0].n;
  assert.equal(opened, 0);
});

test('the exact instant: the owner can see the boxes; gifts close; a stranger still gets nothing', async () => {
  for (const [tz, iso] of Object.entries(ZONES)) {
    const tr = trees[tz];
    await t.db.setNow(iso);
    const api = (await client(t.base).get(`/api/trees/${tr.slug}`)).json();
    assert.equal(api.revealed, true, tz);
    assert.equal(api.acceptingGifts, false, tz);
    noCanary(JSON.stringify(api));
    const list = await tr.c.get('/my-tree/open');
    assert.equal(list.status, 200, tz);
    noCanary(list.text); // wrapping only until a gift is unwrapped
    const late = await placeGift(t, client(t.base), tr.slug, { message: `too late ${tz}` });
    assert.notEqual(late.status, 303, `${tz}: a gift at the reveal instant must be refused`);
    // a visitor with no session is sent away, and cannot open with a valid-looking token
    const v = client(t.base);
    assert.equal((await v.get(`/my-tree/open/${tr.giftId}`)).status, 303, tz);
    const forged = await v.post(`/my-tree/open/${tr.giftId}`, { form: { form_token: mint(t.config, 'open', tr.treeId) } });
    assert.equal(forged.status, 401, tz);
    noCanary(forged.text);
  }
  const lateRows = (await t.db.su.query("SELECT count(*)::int n FROM utt.gifts g JOIN utt.trees t ON t.id = g.tree_id WHERE g.created_at >= t.reveal_at")).rows[0].n;
  assert.equal(lateRows, 0, 'no gift was stored at or after its tree\'s reveal');
});

test('one second after: the owner unwraps and reads their own gift, and only their own', async () => {
  for (const [tz, iso] of Object.entries(ZONES)) {
    const tr = trees[tz];
    await t.db.setNow(at(iso, 1000));
    const r = await tr.c.post(`/my-tree/open/${tr.giftId}`, { form: { form_token: mint(t.config, 'open', tr.treeId) } });
    assert.equal(r.status, 303, tz);
    const page = await tr.c.get(`/my-tree/open/${tr.giftId}`);
    assert.equal(page.status, 200, tz);
    assert.ok(page.text.includes(canary(tz)), `${tz}: the owner reads the message`);
    for (const other of Object.keys(ZONES).filter((z) => z !== tz)) assert.ok(!page.text.includes(canary(other)), `${tz} shows ${other}`);
    // another owner cannot open this tree's gift, even after both have revealed
    const otherTz = Object.keys(ZONES).find((z) => z !== tz);
    const cross = await trees[otherTz].c.get(`/my-tree/open/${tr.giftId}`);
    assert.ok(!cross.text.includes(canary(tz)), `${otherTz} read ${tz}`);
  }
});

test('the same UTC instant is before Christmas in one zone and after it in another', async () => {
  await t.db.setNow('2027-01-06T21:00:00Z'); // midnight in Addis Ababa
  const expect = { 'Pacific/Kiritimati': true, 'Australia/Sydney': true, 'Africa/Addis_Ababa': true, 'America/New_York': false };
  for (const [tz, revealed] of Object.entries(expect)) {
    assert.equal((await client(t.base).get(`/api/trees/${trees[tz].slug}`)).json().revealed, revealed, tz);
    assert.equal((await trees[tz].c.get('/my-tree/open')).status, revealed ? 200 : 403, tz);
  }
});

test('the server clock is the only authority: moved back before the reveal, every tree is sealed again', async () => {
  // e.g. a clock correction on the server. Earlier opening, cookies and caches keep nothing open.
  await t.db.setNow('2027-01-06T09:59:59Z');
  for (const [tz, tr] of Object.entries(trees)) {
    for (const p of ['/my-tree/open', `/my-tree/open/${tr.giftId}`, '/my-tree/memories']) {
      const r = await tr.c.get(p);
      assert.equal(r.status, 403, `${tz} ${p}`);
      assert.equal(r.headers.get('cache-control'), 'no-store');
      noCanary(r.text);
    }
    assert.equal((await client(t.base).get(`/api/trees/${tr.slug}`)).json().revealed, false, tz);
  }
});
