// Deployment and supply-chain settings that only show up in config files.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

test('vercel.json: daily purge cron, and security headers on static files (P3-19)', () => {
  const v = JSON.parse(read('vercel.json'));
  assert.deepEqual(v.crons, [{ path: '/cron/purge', schedule: '23 2 * * *' }]);
  const sources = v.headers.map((h) => h.source);
  assert.ok(sources.includes('/(css|js|fonts|img)/(.*)'));
  for (const h of v.headers) {
    const keys = Object.fromEntries(h.headers.map((x) => [x.key, x.value]));
    assert.equal(keys['X-Content-Type-Options'], 'nosniff');
    assert.match(keys['Content-Security-Policy'], /frame-ancestors 'none'/);
    assert.match(keys['Strict-Transport-Security'], /max-age=\d{8}/);
  }
  assert.equal(v.functions['api/index.js'].maxDuration, 10);
});

test('vercel.json pins the "Other" preset, so api/index.js stays the only server entry', () => {
  // Vercel's Express preset runs src/app.js directly, which exports a factory, not an
  // app: every request then failed with "Invalid export found in module src/app.js"
  // (first production deploy, 18 Dec). null means "Other" and overrides the dashboard.
  const v = JSON.parse(read('vercel.json'));
  assert.ok('framework' in v && v.framework === null);
  assert.deepEqual(Object.keys(v.functions), ['api/index.js']);
  assert.deepEqual(v.rewrites, [{ source: '/(.*)', destination: '/api/index.js' }]);
});

test('.vercelignore keeps secrets, tests, docs and tooling out of the deployment', () => {
  const lines = read('.vercelignore').split('\n').map((l) => l.trim());
  for (const p of ['.env', '.env.*', '!.env.example', 'test', 'docs', 'scripts', '.github']) assert.ok(lines.includes(p), p);
});

test('robots.txt keeps private and moderation pages out of search engines', () => {
  const r = read('public/robots.txt');
  for (const p of ['/my-tree', '/recover', '/api/', '/admin', '/cron/']) assert.match(r, new RegExp(`^Disallow: ${p}$`, 'm'));
});

test('P3-14: CI actions are pinned to full commit SHAs', () => {
  const uses = [...read('.github/workflows/ci.yml').matchAll(/uses:\s*([^\s#]+)/g)].map((m) => m[1]);
  assert.ok(uses.length >= 2);
  for (const u of uses) assert.match(u, /^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/, u);
});

test('.env.example documents every Phase 3 setting with no values for secrets', () => {
  const e = read('.env.example');
  for (const k of ['CRON_SECRET=', 'POW_BITS=15', 'MIGRATIONS_DATABASE_SSL=', 'DATABASE_CA_CERT=']) assert.match(e, new RegExp(`^${k}`, 'm'), k);
  assert.match(e, /^CRON_SECRET=$/m);
  assert.doesNotMatch(e, /^[A-Z_]+=postgres\S*[?&](ssl|sslmode)=/im, 'no TLS settings inside example URLs');
});

test('dependencies stay pinned to exact versions with integrity hashes', () => {
  const pkg = JSON.parse(read('package.json'));
  for (const [name, v] of Object.entries({ ...pkg.dependencies, ...pkg.devDependencies })) assert.match(v, /^\d+\.\d+\.\d+$/, name);
  const lock = JSON.parse(read('package-lock.json'));
  for (const [p, info] of Object.entries(lock.packages)) {
    if (!p) continue;
    assert.match(info.integrity ?? '', /^sha512-/, p);
    assert.match(info.resolved ?? '', /^https:\/\/registry\.npmjs\.org\//, p);
  }
});
