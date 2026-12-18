// Phase 5 dashboard tests: access control on every new admin route, the
// overview's numbers, tree search, filters and paging, the moderator pause,
// the full gift-report journey (pending, under review, removed, restored from
// history), what never appears on admin pages, maintenance mode, error
// records and the support pages.
import assert from 'node:assert/strict';
import { after, afterEach, before, describe, test } from 'node:test';
import { openGiftsForOwner } from '../../src/domain/opening.js';
import { hashToken } from '../../src/security/crypto.js';
import { adminLogin, adminToken, makeAdmin, resetTotpStep } from '../helpers/admin.js';
import { startTestApp } from '../helpers/app.js';
import { client, createTree, mint, placeGift } from '../helpers/http.js';

const CHRISTMAS = '2026-12-25T12:00:00Z';

describe('admin dashboard (Phase 5)', () => {
  let t;
  let mod;
  /** @type {ReturnType<typeof client>} */
  let c;
  let tok;
  const audit = async (action) => (await t.db.su.query('SELECT * FROM utt.admin_audit_log WHERE action = $1 ORDER BY id', [action])).rows;
  const signedIn = async (admin) => {
    await resetTotpStep(t, admin);
    await t.db.su.query("DELETE FROM utt.rate_limits WHERE key LIKE 'adminLogin%'");
    const r = await adminLogin(t, admin);
    assert.equal(r.res.status, 303);
    return r.c;
  };

  before(async () => {
    t = await startTestApp({ env: { MAINTENANCE_CACHE_MS: '0' } });
    mod = await makeAdmin(t, 'dash.mod');
    c = await signedIn(mod);
    tok = await adminToken(c);
  });
  after(async () => { await t.db.setNow(null); await t.stop(); });
  // a failed test must not leave the next one on Christmas Day
  afterEach(async () => { await t.db.setNow(null); });

  test('every new route is closed to visitors, owners and forged tokens', async () => {
    const owner = client(t.base);
    const tr = await createTree(t, owner, { display_name: 'Gatekeeper' });
    for (const p of ['/admin/trees', '/admin/trees?q=gate', '/admin/reports', '/admin/reports?status=all', '/admin/settings', '/admin/audit?action=login']) {
      const v = await client(t.base).get(p);
      assert.equal(v.status, 303, p);
      assert.equal(v.headers.get('location'), '/admin');
      assert.equal((await owner.get(p)).status, 303, `owner cookie: ${p}`);
    }
    const posts = [`/admin/trees/${tr.slug}/pause_gifts`, `/admin/trees/${tr.slug}/review`, '/admin/settings/maintenance'];
    for (const p of posts) {
      const form = { form_token: mint(t.config, 'admin', mod.id), reason: 'spam', maintenance: 'on', confirm: 'yes' };
      assert.equal((await client(t.base).post(p, { form })).status, 401, `visitor: ${p}`);
      assert.equal((await owner.post(p, { form: { ...form, form_token: tr.ownerToken } })).status, 401, `owner: ${p}`);
      assert.equal((await c.post(p, { form: { ...form, form_token: tr.ownerToken } })).status, 403, `admin with an owner token: ${p}`);
      assert.equal((await c.post(p, { form: { ...form, form_token: 'forged.token' } })).status, 403, `forged token: ${p}`);
    }
    assert.equal((await t.db.su.query('SELECT gifts_paused_by_admin FROM utt.trees WHERE id = $1', [tr.treeId])).rows[0].gifts_paused_by_admin, false);
    assert.equal((await t.db.su.query('SELECT maintenance FROM utt.settings')).rows[0].maintenance, false);
    // admin pages are never cached and never indexed
    for (const p of ['/admin', '/admin/trees', '/admin/reports', '/admin/audit', '/admin/settings']) {
      const r = await c.get(p);
      assert.equal(r.status, 200, p);
      assert.equal(r.headers.get('cache-control'), 'no-store', p);
      assert.match(r.headers.get('x-robots-tag'), /noindex/, p);
    }
  });

  test('overview: numbers come from the database; nothing private appears', async () => {
    const owner = client(t.base);
    const tr = await createTree(t, owner, { display_name: 'Counted' });
    await placeGift(t, client(t.base), tr.slug, { message: 'A secret overview message' });
    const page = await c.get('/admin');
    assert.equal(page.status, 200);
    const n = (await t.db.su.query('SELECT count(*)::int AS n FROM utt.trees')).rows[0].n;
    const stored = (await t.db.su.query('SELECT count(*)::int AS n FROM utt.gifts')).rows[0].n;
    assert.match(page.text, new RegExp(`<dt>Now in the database</dt><dd>${n.toLocaleString('en')}</dd>`));
    assert.match(page.text, new RegExp(`<dt>Stored now</dt><dd>${stored.toLocaleString('en')}</dd>`));
    assert.doesNotMatch(page.text, /A secret overview message/);
    assert.doesNotMatch(page.text, new RegExp(tr.key));
    assert.doesNotMatch(page.text, /owner_key_hash|message_enc|token_hash/);
  });

  test('trees: search by name or code, filters, paging; no owner credentials or messages', async () => {
    const owner = client(t.base);
    const named = await createTree(t, owner, { display_name: 'Zebra Findme' });
    await placeGift(t, client(t.base), named.slug, { message: 'Hidden list message' });
    const byName = await c.get('/admin/trees?q=zebra%20find');
    assert.equal(byName.status, 200);
    assert.match(byName.text, new RegExp(named.slug));
    assert.match(byName.text, /Zebra Findme/);
    assert.doesNotMatch(byName.text, /Hidden list message/);
    assert.doesNotMatch(byName.text, new RegExp(named.key));
    const byCode = await c.get(`/admin/trees?q=${named.slug.toUpperCase()}`);
    assert.match(byCode.text, new RegExp(named.slug));
    const byLink = await c.get(`/admin/trees?q=${encodeURIComponent(`${t.base}/tree/${named.slug}`)}`);
    assert.match(byLink.text, new RegExp(named.slug));
    // wildcards are literal: '%' matches only names that contain '%'
    const wild = await c.get('/admin/trees?q=%25');
    assert.doesNotMatch(wild.text, new RegExp(named.slug));
    assert.equal((await c.get(`/admin/trees?q=${'x'.repeat(61)}`)).status, 422);
    // unknown filters fall back to all; odd pages are safe
    assert.equal((await c.get('/admin/trees?filter=drop%20table&page=-4')).status, 200);
    // paging: 25 a page, with a next link while more remain
    for (let i = 0; i < 26; i++) await createTree(t, client(t.base), { display_name: `Pagey ${i}` });
    const p1 = await c.get('/admin/trees?q=pagey');
    assert.equal((p1.text.match(/<tr>\s*<td>/g) ?? []).length || (p1.text.match(/Pagey \d+/g) ?? []).length, 25);
    assert.match(p1.text, /rel="next"/);
    const p2 = await c.get('/admin/trees?q=pagey&page=2');
    assert.equal((p2.text.match(/Pagey \d+/g) ?? []).length, 1);
    assert.doesNotMatch(p2.text, /rel="next"/);
  });

  test("moderator pause: visitors can't send, the owner can't lift it, resuming reopens; audited with a reason", async () => {
    const owner = client(t.base);
    const tr = await createTree(t, owner, { display_name: 'Pausable' });
    assert.equal((await c.post(`/admin/trees/${tr.slug}/pause_gifts`, { form: { form_token: tok } })).status, 422, 'a reason is required');
    assert.equal((await c.post(`/admin/trees/${tr.slug}/pause_gifts`, { form: { form_token: tok, reason: 'nonsense' } })).status, 422, 'only listed reasons');
    const r = await c.post(`/admin/trees/${tr.slug}/pause_gifts`, { form: { form_token: tok, reason: 'spam', note: 'flood of junk' } });
    assert.equal(r.status, 303);
    const sent = await placeGift(t, client(t.base), tr.slug);
    assert.equal(sent.status, 409);
    assert.match(sent.text, /isn(&#39;|')t accepting new gifts right now/);
    assert.doesNotMatch(sent.text, /Pausable has paused/, "a moderator pause is not blamed on the owner");
    const sendPage = await client(t.base).get(`/send/${tr.slug}`);
    assert.doesNotMatch(sendPage.text, /name="message"/, 'no gift form while paused');
    const mine = await owner.get('/my-tree');
    assert.match(mine.text, /Our moderators have paused new gifts/);
    // the owner's own switch can't lift the moderators' pause
    await owner.post('/my-tree/gifts', { form: { form_token: tr.ownerToken, paused: '0' } });
    assert.equal((await placeGift(t, client(t.base), tr.slug)).status, 409);
    const a = (await audit('tree_gifts_paused')).at(-1);
    assert.equal(a.detail.reason, 'spam');
    assert.equal(a.detail.note, 'flood of junk');
    assert.equal((await c.post(`/admin/trees/${tr.slug}/pause_gifts`, { form: { form_token: tok, reason: 'spam' } })).status, 409, 'already paused');
    assert.equal((await c.post(`/admin/trees/${tr.slug}/resume_gifts`, { form: { form_token: tok, reason: 'resolved' } })).status, 303);
    assert.equal((await placeGift(t, client(t.base), tr.slug)).status, 303);
    assert.match((await owner.get('/my-tree')).text, /New gifts resumed by our moderators/);
  });

  test('gift reports: pending, under review, removed, history without the message, restored, all logged', async () => {
    await t.db.setNow(null);
    const owner = client(t.base);
    const tr = await createTree(t, owner, { display_name: 'Journey' });
    await placeGift(t, client(t.base, { ip: '203.0.113.77' }), tr.slug, { message: 'Nasty anonymous words' });
    await placeGift(t, client(t.base), tr.slug, { message: 'A lovely signed note', sender_mode: 'signed', sender_name: 'Aunt May' });
    await t.db.setNow(CHRISTMAS);
    const sess = { treeId: tr.treeId, tokenHash: hashToken(owner.jar.get('utt_s')) };
    const opened = await openGiftsForOwner({ config: t.config, store: t.store }, sess);
    const bad = opened.find((g) => g.message === 'Nasty anonymous words');
    // the owner reports through the real form
    const page = await owner.get(`/my-tree/open/${bad.id}`);
    const form = /name="form_token" value="([^"]+)"/.exec(page.text)[1];
    const rep = await owner.post(`/my-tree/open/${bad.id}/report`, { form: { form_token: form, reason: 'personal_info', note: 'it has my address' } });
    assert.equal(rep.status, 303);
    // a second report of the same gift while the first is active adds nothing (idempotent)
    const again = await owner.post(`/my-tree/open/${bad.id}/report`, { form: { form_token: form, reason: 'spam' } });
    assert.equal(again.status, 303);
    assert.equal((await t.db.su.query('SELECT count(*)::int AS n FROM utt.gift_reports WHERE gift_id = $1', [bad.id])).rows[0].n, 1);
    const reportId = (await t.db.su.query('SELECT id FROM utt.gift_reports WHERE gift_id = $1', [bad.id])).rows[0].id;
    // moving the clock 8 days ends real sessions (30 minutes idle), so a
    // second moderator signs in on Christmas Day itself
    const xmod = await makeAdmin(t, 'dash.xmas');
    const xc = await signedIn(xmod);
    const xt = await adminToken(xc);

    const list = await xc.get('/admin/reports');
    assert.match(list.text, /Pending/);
    assert.match(list.text, /personal information/);
    assert.doesNotMatch(list.text, /Nasty anonymous words/, 'lists never show messages');
    assert.match(list.text, new RegExp(reportId));

    const views = (await audit('view_reported_gift')).length;
    const active = await xc.get(`/admin/gift-reports/${reportId}`);
    assert.match(active.text, /Nasty anonymous words/);
    assert.doesNotMatch(active.text, /203\.0\.113\.77/);
    assert.equal(active.headers.get('cache-control'), 'no-store');
    assert.equal((await audit('view_reported_gift')).length, views + 1, 'reading it is logged');

    assert.equal((await xc.post(`/admin/gift-reports/${reportId}/review`, { form: { form_token: xt } })).status, 303);
    assert.match((await xc.get('/admin/reports')).text, /Under review/);
    assert.equal((await t.db.su.query('SELECT status FROM utt.gift_reports WHERE id = $1', [reportId])).rows[0].status, 'reviewing');
    assert.equal((await xc.post(`/admin/gift-reports/${reportId}/review`, { form: { form_token: xt } })).status, 409, 'already under review');

    assert.equal((await xc.post(`/admin/gift-reports/${reportId}/remove`, { form: { form_token: xt, reason: 'personal_info', note: 'address removed' } })).status, 303);
    const afterRemove = await openGiftsForOwner({ config: t.config, store: t.store }, sess);
    assert.ok(!afterRemove.some((g) => g.id === bad.id), 'the owner no longer sees it');
    const ownerView = await owner.get(`/my-tree/open/${bad.id}`);
    assert.equal(ownerView.status, 404);
    assert.doesNotMatch((await owner.get('/my-tree/memories')).text, /Nasty anonymous words/);

    // closed: history stays, the message does not (P5-01)
    const closed = await xc.get(`/admin/gift-reports/${reportId}`);
    assert.equal(closed.status, 200);
    assert.doesNotMatch(closed.text, /Nasty anonymous words/);
    assert.match(closed.text, /Action taken/);
    assert.match(closed.text, /address removed/);
    assert.match(closed.text, /Restore gift/);
    assert.match((await xc.get('/admin/reports?status=closed')).text, new RegExp(reportId));
    assert.equal((await xc.post(`/admin/gift-reports/${reportId}/restore`, { form: { form_token: xt, reason: 'mistake', note: 'owner asked' } })).status, 303);
    assert.ok((await openGiftsForOwner({ config: t.config, store: t.store }, sess)).some((g) => g.id === bad.id), 'restored');
    assert.equal((await xc.post(`/admin/gift-reports/${reportId}/restore`, { form: { form_token: xt, reason: 'mistake' } })).status, 409, 'nothing to restore');
    const hist = await xc.get(`/admin/gift-reports/${reportId}`);
    for (const label of ['Started reviewing a gift report', 'Removed a gift', 'Restored a gift']) assert.match(hist.text, new RegExp(label));
    // the audit log holds reasons and short notes, never message text
    for (const r of (await t.db.su.query('SELECT detail FROM utt.admin_audit_log')).rows) {
      assert.ok(!/Nasty anonymous words|lovely signed/.test(JSON.stringify(r.detail)));
    }
    await t.db.setNow(null);
  });

  test('a reported gift leaks nowhere: public API, public tree, other owners', async () => {
    const owner = client(t.base);
    const tr = await createTree(t, owner, { display_name: 'Leakproof' });
    await placeGift(t, client(t.base), tr.slug, { message: 'Leak canary words' });
    await t.db.setNow(CHRISTMAS);
    const sess = { treeId: tr.treeId, tokenHash: hashToken(owner.jar.get('utt_s')) };
    const [g] = await openGiftsForOwner({ config: t.config, store: t.store }, sess);
    assert.equal(await t.store.ownerReportGift(sess.tokenHash, g.id, 'harassment', null), true);
    const v = client(t.base);
    for (const p of [`/api/trees/${tr.slug}`, `/tree/${tr.slug}`, `/my-tree/open/${g.id}`, '/admin/reports']) {
      const r = await v.get(p);
      assert.doesNotMatch(r.text, /Leak canary words/, p);
    }
    const other = client(t.base);
    await t.db.setNow(null);
    await createTree(t, other);
    await t.db.setNow(CHRISTMAS);
    const o = await other.get(`/my-tree/open/${g.id}`);
    assert.equal(o.status, 404);
    assert.doesNotMatch(o.text, /Leak canary words/);
    await t.db.setNow(null);
  });

  test('maintenance mode: the public gets 503, moderators and support pages keep working, nothing opens early', async () => {
    const owner = client(t.base);
    const tr = await createTree(t, owner, { display_name: 'Maint' });
    assert.equal((await c.post('/admin/settings/maintenance', { form: { form_token: tok, maintenance: 'on' } })).status, 422, 'needs the confirm box');
    assert.equal((await c.post('/admin/settings/maintenance', { form: { form_token: tok, maintenance: 'on', confirm: 'yes', message: 'Back at 10' } })).status, 303);
    for (const p of ['/', `/tree/${tr.slug}`, `/send/${tr.slug}`, '/create', '/my-tree', `/api/trees/${tr.slug}`]) {
      const r = await client(t.base).get(p);
      assert.equal(r.status, 503, p);
      assert.equal(r.headers.get('retry-after'), '300', p);
      assert.equal(r.headers.get('cache-control'), 'no-store', p);
    }
    const home = await client(t.base).get('/');
    assert.match(home.text, /Back at 10/);
    assert.equal((await placeGift(t, client(t.base), tr.slug)).status, 503);
    for (const p of ['/privacy', '/terms', '/safety', '/help', '/healthz', '/admin', '/admin/settings']) {
      assert.equal((await (p.startsWith('/admin') ? c : client(t.base)).get(p)).status, 200, p);
    }
    // the database refuses new gifts even if an instance hasn't noticed yet
    await assert.rejects(t.db.su.query(`INSERT INTO utt.gifts (tree_id, idempotency_key, message_enc, is_anonymous, category, shape, wrapping_color, ribbon, content_hash)
      VALUES ($1, gen_random_uuid(), $2, true, 'wish', 'round', 'gold', 'curly', $3)`, [tr.treeId, Buffer.alloc(40), Buffer.alloc(32)]), (e) => e.hint === 'utt:maintenance');
    // after the reveal, maintenance still blocks: it never opens anything
    await t.db.setNow(CHRISTMAS);
    assert.equal((await owner.get('/my-tree/open')).status, 503);
    await t.db.setNow(null);
    const st = await c.get('/admin/settings');
    assert.match(st.text, /Status: <strong>On<\/strong>/);
    assert.equal((await audit('maintenance_on')).at(-1).detail.message, 'Back at 10');
    assert.equal((await c.post('/admin/settings/maintenance', { form: { form_token: tok, maintenance: 'off' } })).status, 303);
    assert.equal((await client(t.base).get('/')).status, 200);
    assert.equal((await placeGift(t, client(t.base), tr.slug)).status, 303);
    assert.equal((await audit('maintenance_off')).length, 1);
  });

  test('server errors: the visitor gets a reference; the record keeps route pattern and reference only', async () => {
    const owner = client(t.base);
    const tr = await createTree(t, owner, { display_name: 'Boom' });
    const original = t.store.publicTree;
    t.store.publicTree = async () => { throw new Error('boom with Secret-Value-123'); };
    try {
      const r = await client(t.base).get(`/api/trees/${tr.slug}`);
      assert.equal(r.status, 500);
      const body = r.json();
      assert.doesNotMatch(r.text, /Secret-Value-123|boom/);
      const row = (await t.db.su.query('SELECT * FROM utt.error_events WHERE req_id = $1', [body.requestId])).rows[0];
      assert.ok(row, 'recorded');
      assert.equal(row.route, '/api/trees/:slug', 'the pattern, never the tree');
      assert.equal(row.status, 500);
      assert.ok(!JSON.stringify(row).includes(tr.slug));
    } finally {
      t.store.publicTree = original;
    }
    const ov = await c.get('/admin');
    assert.match(ov.text, /\/api\/trees\/:slug/);
    assert.doesNotMatch(ov.text, /Secret-Value-123/);
  });

  test('support pages are honest and reachable', async () => {
    const v = client(t.base);
    const home = await v.get('/');
    assert.doesNotMatch(home.text, /Anonymous means anonymous/);
    assert.doesNotMatch(home.text, /only ever shown to the tree/);
    assert.match(home.text, /href="\/help"/);
    const privacy = await v.get('/privacy');
    assert.doesNotMatch(privacy.text, /We don(&#39;|')t use analytics/);
    assert.match(privacy.text, /Counts and error records/);
    assert.match(privacy.text, /deleted after <strong>30 days<\/strong>/);
    const safety = await v.get('/safety');
    for (const s of ['Pending', 'Under review', 'Action taken', 'Dismissed']) assert.match(safety.text, new RegExp(s));
    const help = await v.get('/help');
    assert.equal(help.status, 200);
    assert.match(help.text, /can(&#39;|')t be edited or taken back/);
    // with no operator configured, the page says so instead of inventing one
    assert.match(help.text, /name and contact details will be published here before launch/);
    // anonymity is described as what the recipient sees, never as untraceable
    assert.match(home.text, /not the same as untraceable/);
    assert.match(help.text, /it isn(&#39;|')t untraceable/);
    for (const page of ['/', '/privacy', '/terms', '/safety', '/help']) {
      const text = (await v.get(page)).text;
      assert.doesNotMatch(text, /completely anonymous|fully anonymous|100% anonymous|can(&#39;|')t be traced|cannot be traced/i, page);
    }
  });
});

describe('support pages with an operator configured, and the environment switch', () => {
  let t;
  before(async () => {
    t = await startTestApp({ env: { OPERATOR_NAME: 'Example Operator', CONTACT_EMAIL: 'help@example.org', MAINTENANCE_MODE: 'on' } });
  });
  after(async () => { await t.stop(); });

  test('MAINTENANCE_MODE=on: public 503, help shows the configured contact, dashboard explains the switch', async () => {
    assert.equal((await client(t.base).get('/')).status, 503);
    const help = await client(t.base).get('/help');
    assert.equal(help.status, 200);
    assert.match(help.text, /Example Operator/);
    assert.match(help.text, /mailto:help@example\.org/);
    const mod = await makeAdmin(t, 'env.mod');
    const { c, res } = await adminLogin(t, mod);
    assert.equal(res.status, 303);
    const st = await c.get('/admin/settings');
    assert.equal(st.status, 200);
    assert.match(st.text, /MAINTENANCE_MODE/);
    assert.match(st.text, /operator name and contact email are set/);
  });

  test('legal and help pages name the operator in plain sentences, with no placeholder left', async () => {
    for (const p of ['/privacy', '/terms', '/safety', '/help']) {
      const r = await client(t.base).get(p);
      assert.equal(r.status, 200, p);
      const text = r.text.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ');
      assert.match(text, /Example Operator/, p);
      assert.match(r.text, /href="mailto:help@example\.org"/, p);
      assert.doesNotMatch(text, /will be published here before launch/, p);
      assert.doesNotMatch(text, /contact Example Operator, who you can contact/, `${p}: "contact X, who you can contact"`);
    }
    const privacy = (await client(t.base).get('/privacy')).text.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ');
    assert.match(privacy, /run by Example Operator, who you can contact at help@example\.org\./);
    assert.match(privacy, /contact Example Operator at help@example\.org\./);
  });
});
