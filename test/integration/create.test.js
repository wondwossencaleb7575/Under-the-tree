import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { hashOwnerKey, normalizeRecoveryKey, SLUG_RE } from '../../src/security/crypto.js';
import { setLogSink } from '../../src/security/logger.js';
import { startTestApp } from '../helpers/app.js';
import { captureLogs, client, createTree, field, mint, TREE } from '../helpers/http.js';

let t;
before(async () => { t = await startTestApp(); });
after(async () => { await t.stop(); });

test('GET /create shows the form with a signed token, honeypot and timezone list', async () => {
  const c = client(t.base);
  const r = await c.get('/create');
  assert.equal(r.status, 200);
  assert.ok(field(r.text, 'form_token'));
  assert.match(r.text, /name="website"/);
  assert.match(r.text, /<option value="Africa\/Addis_Ababa">/);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.match(r.headers.get('content-security-policy'), /script-src 'self'/);
});

test('creating a tree: 201, owner cookie, recovery key shown once, verifier stored, reveal computed server-side', async () => {
  const c = client(t.base);
  const { res, slug, key, treeId } = await createTree(t, c);
  assert.equal(res.status, 201);
  assert.match(slug, SLUG_RE);
  assert.match(res.text, /Your Christmas tree is ready!/);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.headers.get('referrer-policy'), 'same-origin');
  const cookie = res.headers.getSetCookie().join('\n');
  assert.match(cookie, /utt_s=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=\d+/);
  assert.ok(!res.text.includes(`/tree/${slug}?`), 'no query string on the public link');
  assert.ok(!new RegExp(`/tree/${slug}[^"<\\s]*UTT1`).test(res.text), 'key never in a URL');

  const { rows } = await t.db.su.query('SELECT * FROM utt.trees WHERE id = $1', [treeId]);
  const row = rows[0];
  assert.deepEqual(row.owner_key_hash, hashOwnerKey(t.config.ownerKeyPepper, normalizeRecoveryKey(key)));
  assert.equal(row.reveal_at.toISOString(), '2027-01-06T21:00:00.000Z');
  assert.equal(row.theme, 'snowy');
  assert.equal(row.topper, 'angel');
  const dump = JSON.stringify(row);
  assert.ok(!dump.includes(normalizeRecoveryKey(key)), 'raw key not stored');
  const sessions = await t.db.su.query('SELECT token_hash FROM utt.owner_sessions WHERE tree_id = $1', [treeId]);
  assert.equal(sessions.rows.length, 1);
  assert.equal(sessions.rows[0].token_hash.length, 32);
});

test('slugs are unique and unpredictable across many trees', async () => {
  const slugs = new Set();
  for (let i = 0; i < 6; i++) {
    const { slug } = await createTree(t, client(t.base));
    assert.match(slug, SLUG_RE);
    slugs.add(slug);
  }
  assert.equal(slugs.size, 6);
});

test('ownership fields, slug and reveal time cannot be supplied by the client (mass assignment)', async () => {
  const c = client(t.base);
  const { treeId, slug } = await createTree(t, c, {
    slug: 'aaaaaaaaaaaa', owner_key_hash: 'deadbeef', reveal_at: '2020-01-01T00:00:00Z', status: 'suspended', key_confirmed_at: '2020-01-01', id: '00000000-0000-4000-8000-000000000000',
  });
  assert.notEqual(slug, 'aaaaaaaaaaaa');
  const { rows } = await t.db.su.query('SELECT status, reveal_at, key_confirmed_at, id FROM utt.trees WHERE id = $1', [treeId]);
  assert.equal(rows[0].status, 'active');
  assert.equal(rows[0].key_confirmed_at, null);
  assert.equal(rows[0].reveal_at.toISOString(), '2027-01-06T21:00:00.000Z');
  assert.notEqual(rows[0].id, '00000000-0000-4000-8000-000000000000');
});

test('invalid input is refused with 422 and nothing is stored', async () => {
  const before = (await t.db.su.query('SELECT count(*)::int n FROM utt.trees')).rows[0].n;
  for (const bad of [{ display_name: '' }, { display_name: 'x'.repeat(41) }, { timezone: 'XXX-20' }, { timezone: 'Mars/Olympus' }, { theme: 'neon' }, { background: '../etc' }, { greeting: 'g'.repeat(161) }]) {
    const r = await client(t.base).post('/create', { form: { form_token: mint(t.config, 'create', 'create'), ...TREE, ...bad } });
    assert.equal(r.status, 422, JSON.stringify(bad));
    assert.match(r.text, /field-error/);
  }
  const afterN = (await t.db.su.query('SELECT count(*)::int n FROM utt.trees')).rows[0].n;
  assert.equal(afterN, before);
});

test('HTML in names and greetings is stored as text and escaped on every page', async () => {
  const c = client(t.base);
  const evil = '<img src=x onerror=alert(1)>';
  const { res, slug } = await createTree(t, c, { display_name: evil.slice(0, 40), greeting: '"><script>alert(2)</script>' });
  assert.ok(!res.text.includes('<img src=x'));
  const page = await client(t.base).get(`/tree/${slug}`);
  assert.ok(!page.text.includes('<img src=x'));
  assert.ok(!page.text.includes('<script>alert(2)'));
  assert.ok(page.text.includes('&lt;img src=x onerror=alert(1)&gt;'));
  const api = await client(t.base).get(`/api/trees/${slug}`);
  assert.equal(api.json().tree.displayName, evil.slice(0, 40));
  assert.match(api.headers.get('content-type'), /application\/json/);
});

test('CSRF: missing or foreign tokens and cross-site origins are refused', async () => {
  const c = client(t.base);
  assert.equal((await c.post('/create', { form: { ...TREE } })).status, 403);
  assert.equal((await c.post('/create', { form: { ...TREE, form_token: mint(t.config, 'gift', 'create') } })).status, 403);
  assert.equal((await c.post('/create', { form: { ...TREE, form_token: 'abc.def' } })).status, 403);
  assert.equal((await c.post('/create', { form: { ...TREE, form_token: mint(t.config, 'create', 'create') }, headers: { Origin: 'https://evil.example' } })).status, 403);
  assert.equal((await c.post('/create', { form: { ...TREE, form_token: mint(t.config, 'create', 'create') }, origin: false, headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
});

test('a form submitted faster than a person could is asked to try again (no tree made)', async () => {
  const r = await client(t.base).post('/create', { form: { ...TREE, form_token: mint(t.config, 'create', 'create', 0) } });
  assert.equal(r.status, 400);
  assert.match(r.text, /very fast/);
});

test('honeypot submissions are refused', async () => {
  const r = await client(t.base).post('/create', { form: { ...TREE, website: 'http://spam', form_token: mint(t.config, 'create', 'create') } });
  assert.equal(r.status, 400);
});

test('one tree per browser: a second create with the owner cookie is refused', async () => {
  const c = client(t.base);
  await createTree(t, c);
  const again = await c.post('/create', { form: { form_token: mint(t.config, 'create', 'create'), ...TREE } });
  assert.equal(again.status, 409);
  assert.match(again.text, /You already have a tree/);
  assert.equal((await c.get('/create')).text.includes('You already have a tree'), true);
});

test('tree creation: over 5 an hour per network needs a solved challenge; over 30 is refused (429)', async () => {
  const ip = '203.0.113.77';
  const make = (o = {}) => createTree(t, client(t.base, { ip }), o);
  for (let i = 0; i < 5; i++) assert.equal((await make()).res.status, 201, `create ${i + 1}`);
  const challenged = await make();
  assert.equal(challenged.res.status, 429, 'soft limit: no solution, no tree');
  assert.match(challenged.res.text, /keep this page open for a few seconds/);
  assert.equal((await make({ solve: true })).res.status, 201, 'soft limit: a solved challenge gets through');
  // a solution works once: replaying the same token and nonce is refused
  const token = mint(t.config, 'create', 'create');
  const { solvePow } = await import('../../src/security/pow.js');
  const nonce = solvePow(token, t.config.powBits);
  assert.equal((await client(t.base, { ip }).post('/create', { form: { ...TREE, form_token: token, pow: nonce } })).status, 201);
  assert.equal((await client(t.base, { ip }).post('/create', { form: { ...TREE, form_token: token, pow: nonce } })).status, 429);
  // hard limit: 30 per hour per network, even with solutions
  let last;
  for (let i = 0; i < 25; i++) last = await make({ solve: true });
  assert.equal(last.res.status, 429);
  assert.ok(Number(last.res.headers.get('retry-after')) > 0);
  assert.equal((await make({ solve: true })).res.status, 429);
  const other = await client(t.base, { ip: '203.0.113.78' }).post('/create', { form: { form_token: mint(t.config, 'create', 'create'), ...TREE } });
  assert.equal(other.status, 201, 'other networks are unaffected');
});

test('logs never contain the recovery key, names, session token or raw IP', async () => {
  const ip = '203.0.113.200';
  let created;
  const lines = await captureLogs(setLogSink, async () => {
    created = await createTree(t, client(t.base, { ip }), { display_name: 'CanaryOwnerName' });
  });
  const all = lines.join('\n');
  assert.ok(lines.length >= 2);
  assert.ok(!all.includes(created.key) && !all.includes(normalizeRecoveryKey(created.key)));
  assert.ok(!all.includes('CanaryOwnerName'));
  assert.ok(!all.includes(ip));
  const token = created.res.headers.getSetCookie()[0].split(';')[0].split('=')[1];
  assert.ok(!all.includes(token));
});
