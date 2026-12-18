// Phase 6 security probes not covered by the Phase 3 suites: spoofed Host and
// forwarding headers must not change any link the app writes (share links,
// canonical and social URLs come from APP_ORIGIN only), and request headers
// are never echoed back.
import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, test } from 'node:test';
import { startTestApp } from '../helpers/app.js';
import { client, createTree, mint } from '../helpers/http.js';

let t;
let tree;
before(async () => {
  t = await startTestApp();
  tree = await createTree(t, client(t.base));
});
after(async () => { await t.stop(); });

/** A raw request: fetch() silently replaces a custom Host header, http.request sends it as given. */
function raw(method, path, headers, body) {
  return new Promise((resolve, reject) => {
    const req = http.request(`${t.base}${path}`, { method, headers: { 'x-test-ip': '192.0.2.77', ...headers } }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { text += d; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

const SPOOF = { Host: 'evil.example', 'X-Forwarded-Host': 'evil.example', 'X-Forwarded-Proto': 'http', Forwarded: 'host=evil.example;proto=http', 'X-Original-URL': '/admin' };

test('spoofed Host and forwarding headers change no link the app writes', async () => {
  for (const path of ['/', `/tree/${tree.slug}`, '/privacy', '/help', '/no-such-page']) {
    const r = await raw('GET', path, SPOOF);
    assert.ok(r.status < 500, path);
    assert.ok(!r.text.includes('evil.example'), `${path} echoed the spoofed host`);
    assert.ok(!String(r.headers.location ?? '').includes('evil.example'));
    if (r.status === 200) assert.match(r.text, new RegExp(`<link rel="canonical" href="${t.base.replace(/[.]/g, '\\.')}`), path);
  }
  // the share link on the welcome page, made right after creating a tree
  const form = new URLSearchParams({ form_token: mint(t.config, 'create', 'create'), display_name: 'Spoof', theme: 'snowy', background: 'village', lights: 'multicolor', ornaments: 'gold', topper: 'angel', snow: 'flurry', gift_decor: 'sparkles', timezone: 'UTC' }).toString();
  // the CSRF check compares Origin with APP_ORIGIN, never with the Host header
  const forged = await raw('POST', '/create', { ...SPOOF, Origin: 'http://evil.example', 'Content-Type': 'application/x-www-form-urlencoded' }, form);
  assert.equal(forged.status, 403, 'an Origin that matches the spoofed Host is still cross-site');
  const res = await raw('POST', '/create', { ...SPOOF, Origin: t.base, 'Content-Type': 'application/x-www-form-urlencoded' }, form);
  assert.equal(res.status, 201);
  assert.ok(!res.text.includes('evil.example'));
  assert.match(res.text, new RegExp(`${t.base.replace(/[.]/g, '\\.')}/tree/[0-9a-z]{12}`));
  // X-Original-URL / path override headers do not route anywhere else
  const home = await raw('GET', '/', SPOOF);
  assert.doesNotMatch(home.text, /Moderator sign-in/);
});

test('request headers are never reflected in responses', async () => {
  const marker = 'reflect-<script>x</script>-7731';
  const r = await client(t.base).get(`/tree/${tree.slug}`, { headers: { 'User-Agent': marker, Referer: `https://x.example/${marker}`, 'Accept-Language': marker } });
  assert.equal(r.status, 200);
  assert.ok(!r.text.includes(marker));
  for (const [, v] of r.headers) assert.ok(!v.includes(marker));
});
