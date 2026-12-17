// Credentials, hashing, signed form tokens and message encryption.
// Everything uses node:crypto; nothing here logs.
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

export const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** @param {number} n */
export function randomCrockford(n) {
  let s = '';
  for (let i = 0; i < n; i++) s += CROCKFORD[randomInt(32)];
  return s;
}

/** Public tree slug: 12 Crockford characters = 60 bits. */
export function newSlug() {
  return randomCrockford(12).toLowerCase();
}

export const SLUG_RE = /^[0-9abcdefghjkmnpqrstvwxyz]{12}$/;

/** Recovery key: 32 Crockford characters = 160 bits, shown as UTT1-XXXX-...-XXXX. */
export function newRecoveryKey() {
  const canonical = randomCrockford(32);
  return { canonical, display: formatRecoveryKey(canonical) };
}

/** @param {string} canonical */
export function formatRecoveryKey(canonical) {
  return `UTT1-${canonical.match(/.{4}/g)?.join('-')}`;
}

/**
 * Accepts what a person might type or paste: any case, spaces or dashes, the
 * UTT1 prefix or not, O for 0 and I/L for 1. Returns null when invalid.
 * @param {unknown} input
 */
export function normalizeRecoveryKey(input) {
  if (typeof input !== 'string' || input.length > 200) return null;
  let s = input.toUpperCase().replace(/[\s\-_.]/g, '');
  if (s.length === 36 && s.startsWith('UTT1')) s = s.slice(4);
  s = s.replace(/O/g, '0').replace(/[IL]/g, '1');
  return /^[0-9A-HJKMNP-TV-Z]{32}$/.test(s) ? s : null;
}

/** @param {Buffer} key @param {string} data */
export function hmac(key, data) {
  return createHmac('sha256', key).update(data).digest();
}

/** @param {Buffer} pepper @param {string} canonicalKey */
export function hashOwnerKey(pepper, canonicalKey) {
  return hmac(pepper, `utt:owner:v1:${canonicalKey}`);
}

/** 256-bit session token for the HttpOnly cookie. */
export function newSessionToken() {
  return randomBytes(32).toString('base64url');
}

/** @param {string} token */
export function hashToken(token) {
  return createHash('sha256').update(token).digest();
}

// ---------------------------------------------------------------------------
// Signed form tokens: CSRF protection, minimum fill time and expiry in one.
// payload = { p: purpose, s: scope, t: issued-at ms, n: nonce }
// ---------------------------------------------------------------------------

/** @param {Buffer} key @param {{p: string, s: string, t?: number}} payload */
export function signFormToken(key, payload) {
  const body = Buffer.from(JSON.stringify({ p: payload.p, s: payload.s, t: payload.t ?? Date.now(), n: randomBytes(8).toString('base64url') })).toString('base64url');
  const sig = hmac(key, `utt:form:v1:${body}`).toString('base64url');
  return `${body}.${sig}`;
}

/**
 * @param {Buffer} key
 * @param {unknown} token
 * @param {{ purpose: string, scope: string, minAgeMs: number, maxAgeMs: number, now?: number }} rules
 * @returns {{ ok: true } | { ok: false, reason: 'missing'|'invalid'|'too_fast'|'expired' }}
 */
export function verifyFormToken(key, token, rules) {
  if (typeof token !== 'string' || token.length === 0) return { ok: false, reason: 'missing' };
  if (token.length > 512) return { ok: false, reason: 'invalid' };
  const [body, sig, extra] = token.split('.');
  if (!body || !sig || extra !== undefined) return { ok: false, reason: 'invalid' };
  const expected = hmac(key, `utt:form:v1:${body}`);
  let given;
  try {
    given = Buffer.from(sig, 'base64url');
  } catch {
    return { ok: false, reason: 'invalid' };
  }
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return { ok: false, reason: 'invalid' };
  let payload;
  try {
    payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return { ok: false, reason: 'invalid' };
  }
  if (payload?.p !== rules.purpose || payload?.s !== rules.scope || typeof payload?.t !== 'number') return { ok: false, reason: 'invalid' };
  const age = (rules.now ?? Date.now()) - payload.t;
  if (age < rules.minAgeMs) return { ok: false, reason: 'too_fast' };
  if (age > rules.maxAgeMs) return { ok: false, reason: 'expired' };
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Message encryption at rest: AES-256-GCM.
// Envelope: version(1) | keyId(1) | iv(12) | ciphertext | tag(16)
// AAD binds the ciphertext to its tree, gift and field.
// ---------------------------------------------------------------------------
const ENVELOPE_VERSION = 1;

/** @param {string} treeId @param {string} giftId @param {'message'|'sender_name'} field */
export function giftAad(treeId, giftId, field) {
  return Buffer.from(`utt:gift:v1:${treeId}:${giftId}:${field}`);
}

/** @param {Map<number, Buffer>} keys @param {number} keyId @param {string} plaintext @param {Buffer} aad */
export function encryptField(keys, keyId, plaintext, aad) {
  const key = keys.get(keyId);
  if (!key) throw new Error('unknown message key');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aad);
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return Buffer.concat([Buffer.from([ENVELOPE_VERSION, keyId]), iv, ct, cipher.getAuthTag()]);
}

/** @param {Map<number, Buffer>} keys @param {Buffer} envelope @param {Buffer} aad */
export function decryptField(keys, envelope, aad) {
  if (!Buffer.isBuffer(envelope) || envelope.length < 30 || envelope[0] !== ENVELOPE_VERSION) throw new Error('bad envelope');
  const key = keys.get(envelope[1]);
  if (!key) throw new Error('unknown message key');
  const iv = envelope.subarray(2, 14);
  const tag = envelope.subarray(envelope.length - 16);
  const ct = envelope.subarray(14, envelope.length - 16);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(aad);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
}
