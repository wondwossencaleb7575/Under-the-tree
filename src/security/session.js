// Owner sessions (HttpOnly cookie holding a random token; the database keeps
// only its SHA-256), CSRF/Origin checks and signed form tokens.
import { forbidden } from './errors.js';
import { hashToken, newSessionToken, signFormToken, verifyFormToken } from './crypto.js';

const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
export const SESSION_DAYS = 60;

/** @param {{ secureCookies: boolean }} config */
export const cookieName = (config) => (config.secureCookies ? '__Host-utt_s' : 'utt_s');

/** @param {string|undefined} header */
export function parseCookies(header) {
  /** @type {Record<string, string>} */
  const out = {};
  if (!header || header.length > 4096) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 1) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k && !(k in out)) out[k] = v;
  }
  return out;
}

/** @param {{ secureCookies: boolean }} config @param {import('express').Response} res @param {string} token @param {Date} expiresAt */
export function setSessionCookie(config, res, token, expiresAt) {
  const maxAge = Math.max(0, Math.floor((expiresAt.getTime() - Date.now()) / 1000));
  const attrs = [`${cookieName(config)}=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAge}`];
  if (config.secureCookies) attrs.push('Secure');
  res.append('Set-Cookie', attrs.join('; '));
}

/** @param {{ secureCookies: boolean }} config @param {import('express').Response} res */
export function clearSessionCookie(config, res) {
  const attrs = [`${cookieName(config)}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0'];
  if (config.secureCookies) attrs.push('Secure');
  res.append('Set-Cookie', attrs.join('; '));
}

export function newSession(now = new Date()) {
  const token = newSessionToken();
  return { token, tokenHash: hashToken(token), expiresAt: new Date(now.getTime() + SESSION_DAYS * 86_400_000) };
}

/**
 * Loads the owner session once per request.
 * @param {import('express').Request} req
 * @param {{ secureCookies: boolean }} config
 * @param {import('../db/store.js').Store} store
 * @returns {Promise<null | { sessionId: string, treeId: string, slug: string, displayName: string, keyConfirmed: boolean, tokenHash: Buffer }>}
 */
export async function getOwner(req, config, store) {
  const r = /** @type {any} */ (req);
  if (r._owner !== undefined) return r._owner;
  const token = parseCookies(req.headers.cookie)[cookieName(config)];
  r._owner = null;
  if (token && TOKEN_RE.test(token)) {
    const tokenHash = hashToken(token);
    const s = await store.ownerSession(tokenHash);
    if (s) {
      r._owner = {
        sessionId: s.session_id, treeId: s.tree_id, slug: s.slug, displayName: s.display_name, keyConfirmed: s.key_confirmed, tokenHash,
      };
    }
  }
  return r._owner;
}

/**
 * CSRF layer 1: for state-changing requests, the browser's Origin (or
 * Sec-Fetch-Site) must say same-origin. Non-browser clients without either
 * header still need a valid signed form token (layer 2).
 * @param {{ appOrigin: string }} config
 */
export function originCheck(config) {
  return (/** @type {import('express').Request} */ req, /** @type {any} */ _res, /** @type {(e?: unknown) => void} */ next) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
    const origin = req.headers.origin;
    if (origin !== undefined) {
      return origin === config.appOrigin ? next() : next(forbidden());
    }
    const site = req.headers['sec-fetch-site'];
    if (site !== undefined && site !== 'same-origin') return next(forbidden());
    return next();
  };
}

/** @param {{ appHmacKey: Buffer }} config @param {string} purpose @param {string} scope */
export function issueFormToken(config, purpose, scope) {
  return signFormToken(config.appHmacKey, { p: purpose, s: scope });
}

/**
 * @param {{ appHmacKey: Buffer }} config
 * @param {unknown} token
 * @param {{ purpose: string, scope: string, minAgeMs?: number, maxAgeMs?: number }} rules
 */
export function checkFormToken(config, token, rules) {
  return verifyFormToken(config.appHmacKey, token, {
    purpose: rules.purpose,
    scope: rules.scope,
    minAgeMs: rules.minAgeMs ?? 0,
    maxAgeMs: rules.maxAgeMs ?? 2 * 3600_000,
  });
}
