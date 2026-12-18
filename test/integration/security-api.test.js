// Phase 3 API tests: the endpoint inventory (every route reviewed, none
// unexpected), access per role, HTTP methods, CSRF on every write, malformed
// and oversized input, injection (SQL, HTML), redirects and error bodies.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import http from 'node:http';
import { after, before, test } from 'node:test';
import { adminLogin, adminToken, makeAdmin } from '../helpers/admin.js';
import { startTestApp } from '../helpers/app.js';
import { client, createTree, mint, placeGift } from '../helpers/http.js';

let t;
let owner;
let admin;
let adminC;

/**
 * The reviewed endpoint inventory (docs/phase-3/04-ENDPOINT-INVENTORY.md).
 * visitor: the status an anonymous visitor gets (GET) or with a valid
 * same-origin form token for the route but no session (POST).
 */
const S = '{slug}';
const INVENTORY = [
  ['GET', '/', 'public', 200],
  ['GET', '/how-it-works', 'public', 301],
  ['GET', '/privacy', 'public', 200],
  ['GET', '/terms', 'public', 200],
  ['GET', '/safety', 'public', 200],
  ['GET', '/help', 'public', 200],
  ['GET', '/healthz', 'public', 200],
  ['GET', '/create', 'public', 200],
  ['POST', '/create', 'public', 201],
  ['GET', `/tree/${S}`, 'public', 200],
  ['GET', `/tree/${S}/qr.svg`, 'public', 200],
  ['GET', `/api/trees/${S}`, 'public', 200],
  ['GET', `/tree/${S}/report`, 'public', 200],
  ['POST', `/tree/${S}/report`, 'public', 200],
  ['GET', `/send/${S}`, 'public', 200],
  ['POST', `/send/${S}`, 'public', 303],
  ['GET', `/send/${S}/placed`, 'public', 200],
  ['GET', '/recover', 'public', 200],
  ['POST', '/recover', 'public', 422],
  ['GET', '/api/me', 'public', 200],
  ['GET', '/my-tree', 'owner', 200],
  ['GET', '/my-tree/delete', 'owner', 303],
  ['POST', '/my-tree/customize', 'owner', 401],
  ['POST', '/my-tree/key-saved', 'owner', 401],
  ['POST', '/my-tree/recovery-key', 'owner', 401],
  ['POST', '/my-tree/gifts', 'owner', 401],
  ['POST', '/my-tree/sign-out', 'owner', 401],
  ['POST', '/my-tree/sign-out-everywhere', 'owner', 401],
  ['POST', '/my-tree/delete', 'owner', 401],
  ['GET', '/my-tree/open', 'owner', 303],
  ['GET', '/my-tree/open/:id', 'owner', 303],
  ['POST', '/my-tree/open/:id', 'owner', 401],
  ['POST', '/my-tree/open/:id/report', 'owner', 401],
  ['GET', '/my-tree/memories', 'owner', 303],
  ['GET', '/admin', 'admin', 200],
  ['POST', '/admin/login', 'public', 401],
  ['POST', '/admin/sign-out', 'admin', 401],
  ['GET', '/admin/find', 'admin', 303],
  ['GET', '/admin/trees', 'admin', 303],
  ['GET', `/admin/trees/${S}`, 'admin', 303],
  ['POST', `/admin/trees/${S}/:action`, 'admin', 401],
  ['GET', '/admin/gift-reports/:id', 'admin', 303],
  ['POST', '/admin/gift-reports/:id/:action', 'admin', 401],
  ['GET', '/admin/reports', 'admin', 303],
  ['GET', '/admin/audit', 'admin', 303],
  ['GET', '/admin/settings', 'admin', 303],
  ['POST', '/admin/settings/maintenance', 'admin', 401],
  ['GET', '/cron/purge', 'cron', 404],
];

const fill = (p) => p.replaceAll(S, owner.slug).replace('/:action', '/suspend').replace(':id', crypto.randomUUID());
const tokenFor = (method, p) => {
  if (method !== 'POST') return undefined;
  if (p === '/create') return mint(t.config, 'create', 'create');
  if (p.startsWith('/send/')) return mint(t.config, 'gift', owner.slug);
  if (p.startsWith('/my-tree/open')) return mint(t.config, 'open', owner.treeId);
  if (p.endsWith('/report')) return mint(t.config, 'report', owner.slug);
  if (p === '/recover') return mint(t.config, 'recover', 'recover');
  if (p === '/admin/login') return mint(t.config, 'admin-login', 'login');
  if (p.startsWith('/admin')) return mint(t.config, 'admin', admin.id);
  if (p === '/my-tree/delete') return mint(t.config, 'delete', owner.treeId);
  return mint(t.config, 'owner', owner.treeId);
};
const VALID = {
  '/create': { display_name: 'Inv', theme: 'snowy', background: 'village', lights: 'multicolor', ornaments: 'gold', topper: 'angel', snow: 'flurry', gift_decor: 'sparkles', timezone: 'UTC' },
  [`/send/${S}`]: { idempotency_key: '', message: 'inventory', sender_mode: 'anonymous', category: 'wish', shape: 'square', wrapping_color: 'red', ribbon: 'classic_bow', pattern: 'none' },
  [`/tree/${S}/report`]: { reason: 'spam' },
  '/recover': { recovery_key: 'UTT1-0000-0000-0000-0000-0000-0000-0000-0000' },
  '/admin/login': { username: 'nobody', password: 'x'.repeat(12), code: '123456' },
};

before(async () => {
  t = await startTestApp();
  const c = client(t.base);
  owner = { c, ...(await createTree(t, c)) };
  admin = await makeAdmin(t, 'inventory.mod');
  adminC = (await adminLogin(t, admin)).c;
});
after(async () => { await t.stop(); });

test('inventory: every route in the code is in the reviewed list, and nothing else exists', () => {
  const dir = new URL('../../src/routes/', import.meta.url);
  const found = new Set();
  for (const f of readdirSync(dir)) {
    const src = readFileSync(new URL(f, dir), 'utf8');
    for (const m of src.matchAll(/r\.(get|post|put|patch|delete|all)\(\s*['`]([^'`]+)['`]/g)) found.add(`${m[1].toUpperCase()} ${m[2]}`);
  }
  // pages.js registers privacy/terms/safety/help in a loop
  found.delete('GET /${page}');
  for (const p of ['/privacy', '/terms', '/safety', '/help']) found.add(`GET ${p}`);
  const listed = new Set(INVENTORY.map(([m, p]) => `${m} ${p.replaceAll(S, ':slug')}`));
  assert.deepEqual([...found].sort(), [...listed].sort());
  assert.ok(![...found].some((r) => /^(PUT|PATCH|DELETE|ALL) /.test(r)), 'only GET and POST routes');
});

test('inventory: what an anonymous visitor gets from every route (no 5xx, no data behind a role)', async () => {
  for (const [method, path, access, expected] of INVENTORY) {
    const p = fill(path);
    const form = { form_token: tokenFor(method, path), ...(VALID[path] ?? {}) };
    if (form.idempotency_key === '') form.idempotency_key = crypto.randomUUID();
    const v = client(t.base);
    const r = method === 'GET' ? await v.get(p === '/send/' + owner.slug + '/placed' ? `${p}?box=square.red.classic_bow.none` : p) : await v.post(p, { form });
    assert.equal(r.status, expected, `${method} ${path} (${access}) -> ${r.status}`);
    if (access === 'admin') assert.doesNotMatch(r.text, /Signed in as|Overview<\/h1>|Activity log<\/h1>/, path);
    if (access === 'owner' && method === 'GET') assert.doesNotMatch(r.text, /Customise your tree/, path);
  }
});

test('HTTP methods: PUT, PATCH, DELETE and TRACE do nothing anywhere', async () => {
  const before = (await t.db.su.query('SELECT count(*)::int n FROM utt.trees')).rows[0].n;
  for (const [, path] of INVENTORY) {
    for (const m of ['PUT', 'PATCH', 'DELETE']) {
      const r = await fetch(t.base + fill(path), { method: m, headers: { Origin: t.base, Cookie: `utt_s=${owner.c.jar.get('utt_s')}` }, redirect: 'manual' });
      assert.ok([403, 404].includes(r.status), `${m} ${path} -> ${r.status}`);
      await r.text();
    }
  }
  const trace = await new Promise((resolve) => {
    const req = http.request(`${t.base}/`, { method: 'TRACE' }, (res) => { res.resume(); resolve(res.statusCode); });
    req.on('error', () => resolve('refused'));
    req.end();
  });
  assert.ok(trace === 'refused' || trace >= 400, `TRACE -> ${trace}`);
  assert.equal((await t.db.su.query('SELECT count(*)::int n FROM utt.trees')).rows[0].n, before);
});

test('CSRF: every state-changing route refuses cross-site requests and missing tokens, even with a valid session', async () => {
  const posts = INVENTORY.filter(([m]) => m === 'POST').map(([, p]) => p);
  for (const path of posts) {
    const who = path.startsWith('/admin') && path !== '/admin/login' ? adminC : owner.c;
    const form = { form_token: tokenFor('POST', path), ...(VALID[path] ?? {}), paused: '1' };
    const p = fill(path);
    assert.equal((await who.post(p, { form, headers: { Origin: 'https://evil.example' } })).status, 403, `foreign Origin ${path}`);
    assert.equal((await who.post(p, { form, origin: false, headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403, `cross-site fetch ${path}`);
    const { form_token: _drop, ...noToken } = form;
    const r = await who.post(p, { form: noToken });
    assert.equal(r.status, 403, `missing token ${path} -> ${r.status}`);
  }
  // nothing changed
  const row = (await t.db.su.query('SELECT status, gifts_paused FROM utt.trees WHERE id = $1', [owner.treeId])).rows[0];
  assert.deepEqual(row, { status: 'active', gifts_paused: false });
  // a JSON body cannot dodge the token either; text/plain and other types are refused outright
  assert.equal((await owner.c.post('/my-tree/gifts', { json: { paused: '1' } })).status, 403);
  assert.equal((await owner.c.post('/my-tree/gifts', { raw: 'paused=1', contentType: 'text/plain' })).status, 403);
});

test('P3-10: malformed URLs and bodies are client errors (400/413/422), never 500', async () => {
  for (const p of ['/tree/%E0%A4%A', '/tree/%', '/send/%ZZ', '/admin/trees/%E0', '/admin/gift-reports/%', '/api/trees/%C0%AF']) {
    const r = await client(t.base).get(p);
    assert.equal(r.status, 400, `${p} -> ${r.status}`);
    assert.doesNotMatch(r.text, /URIError|at .*\.js/);
  }
  // a stray % outside a route parameter matches no route at all
  assert.equal((await client(t.base).get(`/tree/${owner.slug}/report%`)).status, 404);
  const c = owner.c;
  assert.equal((await c.post('/my-tree/gifts', { raw: '{"paused":', contentType: 'application/json' })).status, 400);
  assert.equal((await c.post('/my-tree/gifts', { raw: `paused=1&form_token=${owner.ownerToken}&x=${'a'.repeat(20_000)}` })).status, 413);
  assert.equal((await c.post('/my-tree/gifts', { raw: Array.from({ length: 60 }, (_, i) => `k${i}=1`).join('&') })).status, 400);
  // repeated fields arrive as arrays and are refused, not coerced
  const rep = await client(t.base).post(`/tree/${owner.slug}/report`, { raw: `form_token=${encodeURIComponent(mint(t.config, 'report', owner.slug))}&reason=spam&reason=hate` });
  assert.equal(rep.status, 422);
  const pausedTwice = await c.post('/my-tree/gifts', { raw: `form_token=${encodeURIComponent(owner.ownerToken)}&paused=1&paused=0` });
  assert.equal(pausedTwice.status, 400);
  const long = await client(t.base).post(`/tree/${owner.slug}/report`, { form: { form_token: mint(t.config, 'report', owner.slug), reason: 'other', note: 'n'.repeat(501) } });
  assert.equal(long.status, 422);
});

test('injection: SQL and HTML payloads in every parameter are inert', async () => {
  const before = (await t.db.su.query('SELECT count(*)::int n FROM utt.trees')).rows[0].n;
  const sqli = ["' OR '1'='1", "x'; DROP TABLE utt.trees; --", '1 UNION SELECT message_enc FROM utt.gifts', '%27%20OR%201%3D1'];
  for (const s of sqli) {
    const e = encodeURIComponent(s);
    for (const p of [`/tree/${e}`, `/api/trees/${e}`, `/send/${e}`, `/tree/${e}/report`, `/admin/trees/${e}`, `/admin/find?tree=${e}`, `/admin/gift-reports/${e}`]) {
      const r = await (p.startsWith('/admin') ? adminC : client(t.base)).get(p);
      assert.ok([404, 422, 400, 429].includes(r.status), `${p} -> ${r.status}`);
    }
    const rec = await client(t.base).post('/recover', { form: { form_token: mint(t.config, 'recover', 'recover'), recovery_key: s } });
    assert.equal(rec.status, 422);
  }
  assert.equal((await t.db.su.query('SELECT count(*)::int n FROM utt.trees')).rows[0].n, before);
  // reflected parameters: nothing from the query string is echoed into pages
  const xss = '<script>alert(1)</script>';
  for (const p of [`/my-tree?n=${encodeURIComponent(xss)}`, `/recover?n=${encodeURIComponent(xss)}`, `/admin?n=${encodeURIComponent(xss)}`, `/send/${owner.slug}/placed?box=${encodeURIComponent(xss)}`, `/admin/find?tree=${encodeURIComponent(xss)}`]) {
    const r = await (p.startsWith('/admin') ? adminC : owner.c).get(p);
    assert.ok(!r.text.includes(xss), p);
  }
  // stored: a gift message with HTML is never rendered as HTML (it is never rendered at all before the reveal)
  await placeGift(t, client(t.base), owner.slug, { message: xss });
  assert.ok(!(await client(t.base).get(`/tree/${owner.slug}`)).text.includes(xss));
});

test('no open redirects, SSRF or unsafe deserialisation', async () => {
  const r = await adminC.get(`/admin/find?tree=${encodeURIComponent(`https://evil.example/tree/${owner.slug}`)}`);
  assert.equal(r.status, 303);
  assert.equal(r.headers.get('location'), `/admin/trees/${owner.slug}`, 'only ever a local path');
  for (const p of ['/admin/find?tree=//evil.example', '/recover?next=https://evil.example', '/my-tree?return=//evil.example']) {
    const x = await adminC.get(p);
    assert.ok(!(x.headers.get('location') ?? '').includes('evil'), p);
  }
  // prototype pollution through JSON or form bodies has no effect
  await client(t.base).post('/recover', { raw: '{"__proto__":{"polluted":"yes"},"constructor":{"prototype":{"polluted":"yes"}}}', contentType: 'application/json' });
  await client(t.base).post('/recover', { raw: '__proto__[polluted]=yes&constructor[prototype][polluted]=yes' });
  assert.equal(({}).polluted, undefined);
  // the server never fetches a URL it was given: no route takes one (inventory above), and the CSP blocks other origins
  const page = await client(t.base).get('/');
  assert.match(page.headers.get('content-security-policy'), /connect-src 'self'/);
});

test('error responses carry no internals (stack traces, SQL, paths)', async () => {
  const probes = [
    await client(t.base).get('/nope'),
    await client(t.base).get('/tree/%E0%A4%A'),
    await client(t.base).post('/create', { form: { form_token: 'x' } }),
    await client(t.base).post('/admin/login', { raw: '{', contentType: 'application/json' }),
    await client(t.base).get('/api/trees/zzzzzzzzzzzz', { headers: { Accept: 'application/json' } }),
  ];
  for (const r of probes) {
    assert.doesNotMatch(r.text, /at [\w.<>]+ \(|node_modules|\/home\/|SELECT |utt\.|pg_|ERROR:/);
  }
  const j = probes.at(-1).json();
  assert.deepEqual(Object.keys(j).sort(), ['error', 'message', 'requestId']);
});

test('admin and cron pages are not exposed to search engines', async () => {
  const robots = await client(t.base).get('/robots.txt');
  for (const p of ['/admin', '/cron/', '/my-tree', '/recover']) assert.match(robots.text, new RegExp(`Disallow: ${p}`));
  // report pages are not blocked in robots.txt (tree pages must stay fetchable for link previews); they send noindex instead
  assert.match((await client(t.base).get(`/tree/${owner.slug}/report`)).headers.get('x-robots-tag'), /noindex/);
  const tok = await adminToken(adminC);
  assert.ok(tok);
});
