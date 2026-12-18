// With an https origin (as in production) cookies get the __Host- prefix and
// Secure, and HSTS is sent. Also checks the shared assets the pages rely on.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { startTestApp } from '../helpers/app.js';
import { client, mint, TREE } from '../helpers/http.js';

const ORIGIN = 'https://tree.example.test';
let t;
before(async () => { t = await startTestApp({ env: { APP_ORIGIN: ORIGIN } }); });
after(async () => { await t.stop(); });

test('https origin: __Host- session cookie with Secure, HSTS and upgrade-insecure-requests', async () => {
  const c = client(t.base);
  const r = await c.post('/create', { form: { form_token: mint(t.config, 'create', 'create'), ...TREE }, headers: { Origin: ORIGIN } });
  assert.equal(r.status, 201);
  const cookie = r.headers.getSetCookie()[0];
  assert.match(cookie, /^__Host-utt_s=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=\d+; Secure$/);
  assert.match(r.headers.get('strict-transport-security'), /max-age=63072000/);
  assert.match(r.headers.get('content-security-policy'), /upgrade-insecure-requests/);
  assert.match(r.text, /https:\/\/tree\.example\.test\/tree\/[0-9a-z]{12}/);
  const plain = await client(t.base).get('/api/me', { headers: { Cookie: cookie.split(';')[0].replace('__Host-', '') } });
  assert.equal(plain.json().owner, null, 'the unprefixed cookie name is not accepted in https mode');
});

test('the Origin must match the configured https origin exactly', async () => {
  const r = await client(t.base).post('/create', { form: { form_token: mint(t.config, 'create', 'create'), ...TREE }, headers: { Origin: 'http://tree.example.test' } });
  assert.equal(r.status, 403);
});

test('static assets exist and are cached; social images are real JPEGs', async () => {
  const c = client(t.base);
  for (const [p, type] of [['/img/og-default.jpg', 'image/jpeg'], ['/img/og-tree.jpg', 'image/jpeg'], ['/img/apple-touch-icon.png', 'image/png'], ['/favicon.svg', 'image/svg+xml'], ['/css/app.css', 'text/css'], ['/js/site.js', 'text/javascript']]) {
    const r = await c.get(p);
    assert.equal(r.status, 200, p);
    assert.ok(r.headers.get('content-type').startsWith(type), `${p}: ${r.headers.get('content-type')}`);
    assert.match(r.headers.get('cache-control'), /immutable/, p);
  }
  const robots = await c.get('/robots.txt');
  assert.match(robots.text, /Disallow: \/my-tree/);
  assert.doesNotMatch(robots.text, /Disallow: \/tree\//, 'tree pages stay fetchable for link previews');
  const home = await c.get('/');
  assert.match(home.text, /<meta property="og:image" content="https:\/\/tree\.example\.test\/img\/og-default\.jpg">/);
  assert.match(home.text, /<meta name="twitter:card" content="summary_large_image">/);
  // canonical URLs use APP_ORIGIN and never carry a query string
  assert.match(home.text, /<link rel="canonical" href="https:\/\/tree\.example\.test\/">/);
  const privacy = await c.get('/privacy?utm_source=x');
  assert.match(privacy.text, /<link rel="canonical" href="https:\/\/tree\.example\.test\/privacy">/);
});
