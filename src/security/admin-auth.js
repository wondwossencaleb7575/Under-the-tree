// Administrator authentication: scrypt password verifiers, TOTP (RFC 6238)
// second factor, and the admin session cookie. Administrators are created only
// with the CLI (scripts/admin.js) as the database owner; there are no default
// or built-in credentials anywhere.
import { createHmac, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { decryptField, encryptField, hashToken, newSessionToken } from './crypto.js';
import { parseCookies } from './session.js';

const scrypt = /** @type {(pw: string|Buffer, salt: Buffer, len: number, opts: object) => Promise<Buffer>} */ (promisify(scryptCb));

// ---------------------------------------------------------------------------
// Passwords: scrypt$<log2N>$<r>$<p>$<salt b64url>$<hash b64url>
// ---------------------------------------------------------------------------
export const SCRYPT_LOG2N = 17; // N = 131072, r = 8: about 128 MiB and a few hundred ms per check
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const HASH_LEN = 32;
export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 200;

const scryptOpts = (log2N) => ({ N: 2 ** log2N, r: SCRYPT_R, p: SCRYPT_P, maxmem: 256 * (2 ** log2N) * SCRYPT_R });

/** @param {string} password @param {number} [log2N] */
export async function hashPassword(password, log2N = SCRYPT_LOG2N) {
  if (typeof password !== 'string' || password.length < PASSWORD_MIN || password.length > PASSWORD_MAX) {
    throw new Error(`password must be ${PASSWORD_MIN}-${PASSWORD_MAX} characters`);
  }
  const salt = randomBytes(16);
  const hash = await scrypt(password.normalize('NFKC'), salt, HASH_LEN, scryptOpts(log2N));
  return `scrypt$${log2N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('base64url')}$${hash.toString('base64url')}`;
}

/**
 * Constant-time check of a password against a stored verifier. Parameters are
 * bounded so a tampered row cannot make the server burn unbounded memory.
 * @param {unknown} password @param {string} stored
 */
export async function verifyPassword(password, stored) {
  const parts = typeof stored === 'string' ? stored.split('$') : [];
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const log2N = Number(parts[1]);
  if (!Number.isInteger(log2N) || log2N < 14 || log2N > 20 || parts[2] !== String(SCRYPT_R) || parts[3] !== String(SCRYPT_P)) return false;
  const salt = Buffer.from(parts[4], 'base64url');
  const expected = Buffer.from(parts[5], 'base64url');
  if (salt.length !== 16 || expected.length !== HASH_LEN) return false;
  const pw = typeof password === 'string' && password.length <= PASSWORD_MAX ? password : '';
  const got = await scrypt(pw.normalize('NFKC'), salt, HASH_LEN, scryptOpts(log2N));
  return timingSafeEqual(got, expected) && pw !== '';
}

/** @type {Promise<string> | null} */
let dummy = null;
/**
 * Unknown or disabled usernames are checked against a throwaway verifier, so
 * a login takes about as long whether or not the username exists.
 * @param {unknown} password
 */
export async function verifyDummy(password) {
  dummy ??= hashPassword(randomBytes(24).toString('base64url'));
  await verifyPassword(password, await dummy);
  return false;
}

// ---------------------------------------------------------------------------
// TOTP: HMAC-SHA1, 30-second steps, 6 digits, one step of clock drift either
// way. The database stores the last accepted step, so a code works once.
// ---------------------------------------------------------------------------
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const TOTP_STEP_MS = 30_000;

/** @param {Buffer} buf */
export function base32Encode(buf) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

/** @param {string} s */
export function base32Decode(s) {
  const clean = s.toUpperCase().replace(/[\s=]/g, '');
  if (!/^[A-Z2-7]+$/.test(clean)) throw new Error('bad base32');
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of clean) {
    value = (value << 5) | B32.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** A new 160-bit TOTP secret, base32 encoded (what authenticator apps expect). */
export const newTotpSecret = () => base32Encode(randomBytes(20));

/** @param {string} secretB32 @param {number} step */
export function totpCode(secretB32, step) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac('sha1', base32Decode(secretB32)).update(counter).digest();
  const off = mac[mac.length - 1] & 15;
  const n = ((mac[off] & 0x7f) << 24) | (mac[off + 1] << 16) | (mac[off + 2] << 8) | mac[off + 3];
  return String(n % 1_000_000).padStart(6, '0');
}

/**
 * Returns the matching time step, or null. Steps at or before lastStep are
 * refused (replay); the database enforces the same rule atomically.
 * @param {string} secretB32 @param {unknown} code @param {number} nowMs @param {number} lastStep
 */
export function verifyTotp(secretB32, code, nowMs, lastStep) {
  if (typeof code !== 'string') return null;
  const c = code.replace(/\s/g, '');
  if (!/^\d{6}$/.test(c)) return null;
  const current = Math.floor(nowMs / TOTP_STEP_MS);
  let match = null;
  for (const step of [current - 1, current, current + 1]) {
    const ok = timingSafeEqual(Buffer.from(totpCode(secretB32, step)), Buffer.from(c));
    if (ok && step > lastStep && match === null) match = step;
  }
  return match;
}

/** @param {string} secretB32 @param {string} username @param {string} issuer */
export function otpauthUri(secretB32, username, issuer = 'Under the Tree') {
  const label = encodeURIComponent(`${issuer}:${username}`);
  return `otpauth://totp/${label}?secret=${secretB32}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}

/** The TOTP secret is stored encrypted with the message keys, bound to its admin. @param {string} adminId */
const totpAad = (adminId) => Buffer.from(`utt:admin:v1:${adminId}:totp`);

/** @param {{ messageKeys: Map<number, Buffer>, messageKeyCurrent: number }} config @param {string} adminId @param {string} secretB32 */
export const sealTotpSecret = (config, adminId, secretB32) => encryptField(config.messageKeys, config.messageKeyCurrent, secretB32, totpAad(adminId));

/** @param {{ messageKeys: Map<number, Buffer> }} config @param {string} adminId @param {Buffer} envelope */
export const openTotpSecret = (config, adminId, envelope) => decryptField(config.messageKeys, envelope, totpAad(adminId));

// ---------------------------------------------------------------------------
// Admin session cookie: HttpOnly, SameSite=Strict, Path=/ (required by the
// __Host- prefix), 8 hours absolute; the database also enforces 30 minutes idle.
// ---------------------------------------------------------------------------
export const ADMIN_SESSION_MS = 8 * 3600_000;
const ADMIN_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

/** @param {{ secureCookies: boolean }} config */
export const adminCookieName = (config) => (config.secureCookies ? '__Host-utt_admin' : 'utt_admin');

export function newAdminSession(now = Date.now()) {
  const token = newSessionToken();
  return { token, tokenHash: hashToken(token), expiresAt: new Date(now + ADMIN_SESSION_MS) };
}

/** @param {{ secureCookies: boolean }} config @param {import('express').Response} res @param {string} token */
export function setAdminCookie(config, res, token) {
  const attrs = [`${adminCookieName(config)}=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Strict', `Max-Age=${ADMIN_SESSION_MS / 1000}`];
  if (config.secureCookies) attrs.push('Secure');
  res.append('Set-Cookie', attrs.join('; '));
}

/** @param {{ secureCookies: boolean }} config @param {import('express').Response} res */
export function clearAdminCookie(config, res) {
  const attrs = [`${adminCookieName(config)}=`, 'Path=/', 'HttpOnly', 'SameSite=Strict', 'Max-Age=0'];
  if (config.secureCookies) attrs.push('Secure');
  res.append('Set-Cookie', attrs.join('; '));
}

/**
 * The admin session for this request, checked in the database every time.
 * @param {import('express').Request} req @param {{ secureCookies: boolean }} config @param {import('../db/store.js').Store} store
 * @returns {Promise<null | { adminId: string, username: string, tokenHash: Buffer }>}
 */
export async function getAdmin(req, config, store) {
  const r = /** @type {any} */ (req);
  if (r._admin !== undefined) return r._admin;
  r._admin = null;
  const token = parseCookies(req.headers.cookie)[adminCookieName(config)];
  if (token && ADMIN_TOKEN_RE.test(token)) {
    const tokenHash = hashToken(token);
    const s = await store.adminSession(tokenHash);
    if (s) r._admin = { adminId: s.admin_id, username: s.username, tokenHash };
  }
  return r._admin;
}
