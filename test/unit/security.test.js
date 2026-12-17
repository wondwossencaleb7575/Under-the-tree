// Phase 3 primitives: admin passwords and TOTP, proof-of-work, rate-limit
// arithmetic, the cron bearer check, database TLS settings.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { ConfigError, loadConfig, tlsParamsIn } from '../../src/config.js';
import { scriptConnection, sslOption, stripTlsParams } from '../../src/db/tls.js';
import { slugFrom } from '../../src/routes/admin.js';
import { bearerOk } from '../../src/routes/cron.js';
import { reporterRef } from '../../src/routes/reports.js';
import {
  base32Decode, base32Encode, hashPassword, newTotpSecret, openTotpSecret, otpauthUri, sealTotpSecret, totpCode, verifyPassword, verifyTotp,
} from '../../src/security/admin-auth.js';
import { challengeId, leadingZeroBits, powValid, solvePow } from '../../src/security/pow.js';
import { applyLimits, RULES } from '../../src/security/rate-limits.js';

const b64 = () => randomBytes(32).toString('base64');
const baseEnv = () => ({
  NODE_ENV: 'development', APP_ORIGIN: 'http://localhost:3000', DATABASE_URL: 'postgres://u:p@db.example.net:5432/x',
  OWNER_KEY_PEPPER: b64(), APP_HMAC_KEY: b64(), IP_HASH_KEY: b64(), MESSAGE_KEYS: `1:${b64()}`, MESSAGE_KEY_CURRENT: '1',
});

test('TOTP: RFC 6238 SHA-1 test vectors (last 6 digits)', () => {
  // RFC 6238 appendix B, secret "12345678901234567890", 8-digit values truncated to 6
  const secret = base32Encode(Buffer.from('12345678901234567890'));
  const vectors = [[59, '287082'], [1111111109, '081804'], [1111111111, '050471'], [1234567890, '005924'], [2000000000, '279037'], [20000000000, '353130']];
  for (const [t, code] of vectors) assert.equal(totpCode(secret, Math.floor(t / 30)), code, `T=${t}`);
});

test('TOTP: one step of drift either way, codes work once (step must increase), junk refused', () => {
  const s = newTotpSecret();
  const now = 1_800_000_000_000;
  const step = Math.floor(now / 30_000);
  assert.equal(verifyTotp(s, totpCode(s, step), now, 0), step);
  assert.equal(verifyTotp(s, totpCode(s, step - 1), now, 0), step - 1);
  assert.equal(verifyTotp(s, totpCode(s, step + 1), now, 0), step + 1);
  assert.equal(verifyTotp(s, totpCode(s, step - 2), now, 0), null, 'two steps old');
  assert.equal(verifyTotp(s, totpCode(s, step + 2), now, 0), null, 'two steps ahead');
  assert.equal(verifyTotp(s, totpCode(s, step), now, step), null, 'replay of the last used step');
  assert.equal(verifyTotp(s, totpCode(s, step - 1), now, step - 1), null, 'the last used step again');
  for (const junk of [undefined, 123456, '', '12345', '1234567', 'abcdef', '12 34 5x']) assert.equal(verifyTotp(s, junk, now, 0), null);
  assert.equal(base32Decode(s).length, 20, '160-bit secret');
  assert.deepEqual(base32Decode(base32Encode(Buffer.from([0, 1, 2, 250, 255]))), Buffer.from([0, 1, 2, 250, 255]));
  assert.match(otpauthUri(s, 'mod1'), /^otpauth:\/\/totp\/Under%20the%20Tree%3Amod1\?secret=[A-Z2-7]+&issuer=Under%20the%20Tree&algorithm=SHA1&digits=6&period=30$/);
});

test('TOTP secret is stored encrypted and bound to its admin (AAD)', () => {
  const config = { messageKeys: new Map([[1, randomBytes(32)]]), messageKeyCurrent: 1 };
  const s = newTotpSecret();
  const env = sealTotpSecret(config, 'a1', s);
  assert.ok(!env.toString('latin1').includes(s), 'not stored in clear');
  assert.equal(openTotpSecret(config, 'a1', env), s);
  assert.throws(() => openTotpSecret(config, 'a2', env), 'another admin id cannot open it');
});

test('admin passwords: scrypt verifier, constant-time check, bounded parameters, length policy', async () => {
  const h = await hashPassword('correct horse battery', 14);
  assert.match(h, /^scrypt\$14\$8\$1\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{43}$/);
  assert.notEqual(await hashPassword('correct horse battery', 14), h, 'salted');
  assert.equal(await verifyPassword('correct horse battery', h), true);
  assert.equal(await verifyPassword('correct horse batterY', h), false);
  assert.equal(await verifyPassword(undefined, h), false);
  assert.equal(await verifyPassword('', h), false);
  assert.equal(await verifyPassword('x'.repeat(500), h), false);
  // a tampered verifier cannot demand unbounded memory or odd parameters
  assert.equal(await verifyPassword('correct horse battery', h.replace('scrypt$14$', 'scrypt$30$')), false);
  assert.equal(await verifyPassword('correct horse battery', h.replace('$8$1$', '$1$1$')), false);
  assert.equal(await verifyPassword('correct horse battery', 'plain'), false);
  await assert.rejects(hashPassword('short'), /12-200/);
});

test('proof-of-work: bound to the form token, nonce format strict, difficulty enforced, replay id stable', () => {
  assert.equal(leadingZeroBits(Buffer.from([0, 0x0f])), 12);
  assert.equal(leadingZeroBits(Buffer.from([0x80])), 0);
  const token = 'tok.sig';
  const n = solvePow(token, 16);
  assert.equal(powValid(token, n, 16), true);
  assert.equal(powValid('another.sig', n, 16), false, 'a solution belongs to its own form token');
  assert.equal(powValid(token, n, 30), false, 'harder puzzle not satisfied');
  for (const bad of [undefined, 5, '', '-1', '1e3', ' 12', '0x10', '1234567890123']) assert.equal(powValid(token, bad, 1), false, String(bad));
  assert.equal(powValid('', '1', 0), false);
  assert.equal(challengeId(token), challengeId(token));
  assert.notEqual(challengeId(token), challengeId('tok.sig2'));
  assert.ok(!challengeId(token).includes(token));
});

test('rate-limit arithmetic: hard limits refuse above the limit, soft limits flag, peeks count the current request', async () => {
  const fake = (hits) => ({ applyRateLimits: async (e) => e.map(() => ({ hits, reset_at: new Date(Date.now() + 61_000), now: new Date() })) });
  assert.equal((await applyLimits(fake(RULES.giftPerIp.hard), [{ rule: 'giftPerIp', subject: 'x' }])).refused, null);
  const over = await applyLimits(fake(RULES.giftPerIp.hard + 1), [{ rule: 'giftPerIp', subject: 'x' }]);
  assert.equal(over.refused.rule, 'giftPerIp');
  assert.ok(over.refused.retryAfter >= 60 && over.refused.retryAfter <= 62);
  assert.deepEqual((await applyLimits(fake(RULES.giftPerIp.soft), [{ rule: 'giftPerIp', subject: 'x' }])).soft, []);
  assert.deepEqual((await applyLimits(fake(RULES.giftPerIp.soft + 1), [{ rule: 'giftPerIp', subject: 'x' }])).soft, ['giftPerIp']);
  assert.deepEqual((await applyLimits(fake(RULES.suspect.soft), [{ rule: 'suspect', subject: 'x', peek: true }])).soft, ['suspect']);
  assert.equal((await applyLimits(fake(RULES.rotateKey.hard), [{ rule: 'rotateKey', subject: 'x', peek: true }])).refused.rule, 'rotateKey');
  // the per-tree and same-message rules can never refuse (P3-02, P3-03): no hard limit
  assert.equal(RULES.giftPerTree.hard, null);
  assert.equal(RULES.sameMessage.hard, null);
  assert.equal((await applyLimits(fake(1e9), [{ rule: 'giftPerTree', subject: 'x' }])).refused, null);
});

test('cron bearer check is exact and constant-time', () => {
  const secret = randomBytes(32).toString('hex');
  assert.equal(bearerOk(`Bearer ${secret}`, secret), true);
  for (const h of [undefined, '', secret, `bearer ${secret}`, `Bearer ${secret} `, `Bearer ${secret.slice(1)}`, `Basic ${secret}`, `Bearer ${'a'.repeat(400)}`]) {
    assert.equal(bearerOk(h, secret), false, String(h).slice(0, 20));
  }
});

test('P3-04: TLS settings inside database URLs are refused or stripped; TLS comes only from explicit modes', () => {
  for (const q of ['sslmode=disable', 'sslmode=no-verify', 'sslmode=require', 'ssl=false', 'SSLMODE=disable', 'sslrootcert=/x', 'uselibpqcompat=true', 'requiressl=0']) {
    assert.throws(() => loadConfig({ ...baseEnv(), DATABASE_URL: `postgres://u:p@db.example.net/x?${q}` }), ConfigError, q);
    assert.throws(() => scriptConnection('MIGRATIONS_DATABASE_URL', { MIGRATIONS_DATABASE_URL: `postgres://u:p@db.example.net/x?${q}` }), /must not contain TLS settings/, q);
  }
  assert.deepEqual(tlsParamsIn('postgres://u:p@h/x?application_name=a'), []);
  assert.equal(tlsParamsIn('mysql://h/x'), null);
  assert.equal(stripTlsParams('postgres://u:p@h/x?sslmode=disable&application_name=a&ssl=0'), 'postgres://u:p@h/x?application_name=a');
  assert.deepEqual(sslOption('verify'), { rejectUnauthorized: true });
  assert.deepEqual(sslOption('verify', 'PEM'), { rejectUnauthorized: true, ca: 'PEM' });
  assert.deepEqual(sslOption('require'), { rejectUnauthorized: false });
  assert.equal(sslOption('off'), false);
  // scripts verify TLS by default for remote hosts; off only for this machine or when asked explicitly
  assert.deepEqual(scriptConnection('M_URL', { M_URL: 'postgres://u:p@db.example.net/x' }).ssl, { rejectUnauthorized: true });
  assert.equal(scriptConnection('M_URL', { M_URL: 'postgres://u:p@127.0.0.1/x' }).ssl, false);
  assert.throws(() => scriptConnection('M_URL', { M_URL: 'postgres://u:p@h/x', M_SSL: 'maybe' }), /off, require or verify/);
  // errors name the variable, never its value
  try { scriptConnection('M_URL', { M_URL: 'postgres://u:hunter2secret@h/x?sslmode=disable' }); } catch (e) { assert.ok(!String(e.message).includes('hunter2secret')); }
});

test('config: CRON_SECRET and POW_BITS are validated', () => {
  assert.equal(loadConfig(baseEnv()).cronSecret, null);
  assert.equal(loadConfig(baseEnv()).powBits, 15);
  assert.throws(() => loadConfig({ ...baseEnv(), CRON_SECRET: 'short' }), ConfigError);
  assert.throws(() => loadConfig({ ...baseEnv(), CRON_SECRET: `replace-me-${'a'.repeat(40)}` }), ConfigError);
  assert.throws(() => loadConfig({ ...baseEnv(), CRON_SECRET: `${'a'.repeat(20)} ${'b'.repeat(20)}` }), ConfigError);
  assert.throws(() => loadConfig({ ...baseEnv(), POW_BITS: '7' }), ConfigError);
  assert.throws(() => loadConfig({ ...baseEnv(), POW_BITS: '25' }), ConfigError);
  assert.throws(() => loadConfig({ ...baseEnv(), POW_BITS: 'x' }), ConfigError);
});

test('admin tree lookup accepts a slug or a full link and nothing else', () => {
  assert.equal(slugFrom('abcdefghjkmn'), 'abcdefghjkmn');
  assert.equal(slugFrom('https://tree.example.com/tree/ABCDEFGHJKMN'), 'abcdefghjkmn');
  assert.equal(slugFrom('https://tree.example.com/tree/abcdefghjkmn/'), 'abcdefghjkmn');
  for (const bad of [undefined, '', "' OR 1=1--", 'abcdefghjkmo', 'abcdefghjkm', 'x'.repeat(400), 'abcdefghjkmnx']) assert.equal(slugFrom(bad), null, String(bad));
});

test('reporter references are keyed 32-byte hashes, the same for one network, never the address', () => {
  const key = randomBytes(32);
  const a = reporterRef(key, '203.0.113.9');
  assert.equal(a.length, 32);
  assert.deepEqual(reporterRef(key, '203.0.113.9'), a);
  assert.deepEqual(reporterRef(key, '2001:db8:1:2::1'), reporterRef(key, '2001:db8:1:2::ffff'), 'IPv6 /64');
  assert.notDeepEqual(reporterRef(randomBytes(32), '203.0.113.9'), a, 'depends on the server key');
  assert.ok(!a.toString('latin1').includes('203.0.113.9'));
});
