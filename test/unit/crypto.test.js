import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import {
  SLUG_RE, decryptField, encryptField, giftAad, hashOwnerKey, newRecoveryKey, newSlug, normalizeRecoveryKey, signFormToken, verifyFormToken,
} from '../../src/security/crypto.js';

test('slugs: 12 Crockford characters, no collisions in 20k draws', () => {
  const seen = new Set();
  for (let i = 0; i < 20000; i++) {
    const s = newSlug();
    assert.match(s, SLUG_RE);
    seen.add(s);
  }
  assert.equal(seen.size, 20000);
});

test('slugs: every alphabet character appears (not predictable or biased to a subset)', () => {
  const counts = new Map();
  for (let i = 0; i < 4000; i++) for (const ch of newSlug()) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  assert.equal(counts.size, 32);
  const expected = (4000 * 12) / 32;
  for (const n of counts.values()) assert.ok(n > expected * 0.8 && n < expected * 1.2, `biased count ${n}`);
});

test('recovery keys: 160 bits, display form round-trips, typos normalised', () => {
  const k = newRecoveryKey();
  assert.match(k.canonical, /^[0-9A-HJKMNP-TV-Z]{32}$/);
  assert.match(k.display, /^UTT1(-[0-9A-Z]{4}){8}$/);
  assert.equal(normalizeRecoveryKey(k.display), k.canonical);
  assert.equal(normalizeRecoveryKey(k.display.toLowerCase().replaceAll('-', ' ')), k.canonical);
  assert.equal(normalizeRecoveryKey('UTT1-0000-0000-0000-0000-0000-0000-0000-000O'), '0'.repeat(32));
  assert.equal(normalizeRecoveryKey('short'), null);
  assert.equal(normalizeRecoveryKey(42), null);
});

test('owner key hash depends on the server pepper', () => {
  const k = newRecoveryKey().canonical;
  assert.notDeepEqual(hashOwnerKey(randomBytes(32), k), hashOwnerKey(randomBytes(32), k));
  const pepper = randomBytes(32);
  assert.deepEqual(hashOwnerKey(pepper, k), hashOwnerKey(pepper, k));
});

test('form tokens: purpose, scope, age and signature are all enforced', () => {
  const key = randomBytes(32);
  const now = Date.now();
  const t = signFormToken(key, { p: 'gift', s: 'abc', t: now - 5000 });
  const rules = { purpose: 'gift', scope: 'abc', minAgeMs: 3000, maxAgeMs: 7200_000, now };
  assert.deepEqual(verifyFormToken(key, t, rules), { ok: true });
  assert.equal(verifyFormToken(key, t, { ...rules, scope: 'other' }).reason, 'invalid');
  assert.equal(verifyFormToken(key, t, { ...rules, purpose: 'create' }).reason, 'invalid');
  assert.equal(verifyFormToken(randomBytes(32), t, rules).reason, 'invalid');
  assert.equal(verifyFormToken(key, t, { ...rules, minAgeMs: 10_000 }).reason, 'too_fast');
  assert.equal(verifyFormToken(key, t, { ...rules, now: now + 3 * 3600_000 }).reason, 'expired');
  assert.equal(verifyFormToken(key, undefined, rules).reason, 'missing');
  const [body, sig] = t.split('.');
  const forged = Buffer.from(JSON.stringify({ p: 'gift', s: 'abc', t: now - 99999, n: 'x' })).toString('base64url');
  assert.equal(verifyFormToken(key, `${forged}.${sig}`, rules).reason, 'invalid');
  assert.equal(verifyFormToken(key, `${body}.${sig}.x`, rules).reason, 'invalid');
});

test('message encryption: AES-256-GCM round trip, bound to tree, gift and field', () => {
  const keys = new Map([[1, randomBytes(32)], [2, randomBytes(32)]]);
  const aad = giftAad('t1', 'g1', 'message');
  const env = encryptField(keys, 2, 'Merry Christmas 🎄', aad);
  assert.equal(env[0], 1);
  assert.equal(env[1], 2);
  assert.ok(!env.includes(Buffer.from('Merry')));
  assert.equal(decryptField(keys, env, aad), 'Merry Christmas 🎄');
  assert.throws(() => decryptField(keys, env, giftAad('t2', 'g1', 'message')));
  assert.throws(() => decryptField(keys, env, giftAad('t1', 'g1', 'sender_name')));
  const tampered = Buffer.from(env);
  tampered[20] ^= 1;
  assert.throws(() => decryptField(keys, tampered, aad));
  assert.notDeepEqual(encryptField(keys, 1, 'same', aad), encryptField(keys, 1, 'same', aad));
});
