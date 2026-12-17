// Proof-of-work challenge (decision D9). The puzzle is bound to the signed
// form token the page already carries: find a decimal nonce such that
//   SHA-256("utt:pow:v1:" + formToken + ":" + nonce)
// starts with `bits` zero bits. The browser solves it in a Web Worker while
// the person writes (public/js/pow-worker.js, WebCrypto). The server checks it
// only when a soft limit is exceeded, and each solved token is accepted once
// (utt.used_challenges). Standard SHA-256 only; no custom cryptography.
import { createHash } from 'node:crypto';

export const POW_PREFIX = 'utt:pow:v1:';
const NONCE_RE = /^\d{1,12}$/;

/** @param {Uint8Array} buf */
export function leadingZeroBits(buf) {
  let n = 0;
  for (const byte of buf) {
    if (byte === 0) { n += 8; continue; }
    return n + Math.clz32(byte) - 24;
  }
  return n;
}

/** @param {unknown} token @param {unknown} nonce @param {number} bits */
export function powValid(token, nonce, bits) {
  if (typeof token !== 'string' || token.length === 0 || token.length > 512) return false;
  if (typeof nonce !== 'string' || !NONCE_RE.test(nonce)) return false;
  return leadingZeroBits(createHash('sha256').update(`${POW_PREFIX}${token}:${nonce}`).digest()) >= bits;
}

/** Replay key for a solved token (never the token itself). @param {string} token */
export function challengeId(token) {
  return createHash('sha256').update(`utt:powid:v1:${token}`).digest('base64url').slice(0, 32);
}

/** Reference solver (tests and tooling; the browser has its own). @param {string} token @param {number} bits */
export function solvePow(token, bits) {
  for (let n = 0; n < 2 ** 32; n++) if (powValid(token, String(n), bits)) return String(n);
  throw new Error('no solution');
}
