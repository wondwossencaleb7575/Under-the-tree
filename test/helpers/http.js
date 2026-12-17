// Minimal HTTP client for integration tests: a cookie jar, the test client-IP
// header, and helpers that mint signed form tokens (tests know the test-only
// HMAC key, so they don't have to sleep for the minimum fill time).
import { randomUUID } from 'node:crypto';
import { signFormToken } from '../../src/security/crypto.js';
import { solvePow } from '../../src/security/pow.js';

let ipCounter = 10;
export const nextIp = () => `198.51.100.${ipCounter++}`;

export function client(base, { ip = nextIp() } = {}) {
  const jar = new Map();
  async function req(method, path, { form, json, raw, headers = {}, origin = true, contentType } = {}) {
    /** @type {Record<string, string>} */
    const h = { 'x-test-ip': ip, ...headers };
    if (origin && method !== 'GET' && !('Origin' in headers)) h.Origin = base;
    if (jar.size) h.Cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    let body;
    if (form) { body = new URLSearchParams(form).toString(); h['Content-Type'] = 'application/x-www-form-urlencoded'; }
    if (json) { body = JSON.stringify(json); h['Content-Type'] = 'application/json'; h.Accept = 'application/json'; }
    if (raw !== undefined) { body = raw; h['Content-Type'] = contentType ?? 'application/x-www-form-urlencoded'; }
    const res = await fetch(base + path, { method, headers: h, body, redirect: 'manual' });
    for (const c of res.headers.getSetCookie()) {
      const [kv] = c.split(';');
      const i = kv.indexOf('=');
      const k = kv.slice(0, i);
      const v = kv.slice(i + 1);
      if (/Max-Age=0/i.test(c) || v === '') jar.delete(k);
      else jar.set(k, v);
    }
    const text = await res.text();
    return { status: res.status, headers: res.headers, text, json: () => JSON.parse(text) };
  }
  return { ip, jar, get: (p, o) => req('GET', p, o), post: (p, o) => req('POST', p, o) };
}

export const field = (html, name) => {
  const m = new RegExp(`name="${name}" value="([^"]*)"`).exec(html);
  return m ? m[1].replaceAll('&#34;', '"').replaceAll('&amp;', '&') : undefined;
};

/** A valid token that is already older than the minimum fill time. */
export const mint = (config, purpose, scope, ageMs = 5000) => signFormToken(config.appHmacKey, { p: purpose, s: scope, t: Date.now() - ageMs });

export const TREE = Object.freeze({
  display_name: 'Hana', greeting: 'Merry Christmas!', theme: 'snowy', background: 'village', lights: 'multicolor',
  ornaments: 'gold', topper: 'angel', snow: 'flurry', gift_decor: 'sparkles', timezone: 'Africa/Addis_Ababa',
});

/** Creates a tree through the real HTTP endpoint. Pass { solve: true } to include a solved challenge. */
export async function createTree(t, c, overrides = {}) {
  const { solve, ...rest } = overrides;
  const form = { form_token: mint(t.config, 'create', 'create'), ...TREE, ...rest };
  if (solve) form.pow = solvePow(form.form_token, t.config.powBits);
  const res = await c.post('/create', { form });
  if (res.status !== 201) return { res };
  const slug = /\/tree\/([0-9a-z]{12})/.exec(res.text)[1];
  const key = /(UTT1(?:-[0-9A-Z]{4}){8})/.exec(res.text)[1];
  const ownerToken = field(res.text, 'form_token');
  const { rows } = await t.db.su.query('SELECT id FROM utt.trees WHERE slug = $1', [slug]);
  return { res, slug, key, ownerToken, treeId: rows[0].id };
}

export const GIFT = Object.freeze({
  message: 'You make Christmas brighter.', sender_mode: 'anonymous', category: 'appreciation',
  shape: 'square', wrapping_color: 'red', ribbon: 'classic_bow', pattern: 'none',
});

/** Places a gift through the real HTTP endpoint. Pass { solve: true } to include a solved challenge. */
export async function placeGift(t, c, slug, overrides = {}) {
  const { solve, ...rest } = overrides;
  const form = { form_token: mint(t.config, 'gift', slug), idempotency_key: randomUUID(), ...GIFT, ...rest };
  if (solve) form.pow = solvePow(form.form_token, t.config.powBits);
  return c.post(`/send/${slug}`, { form });
}

/** Captures log lines while fn runs. */
export async function captureLogs(setLogSink, fn) {
  const lines = [];
  setLogSink((l) => lines.push(l));
  try {
    await fn();
  } finally {
    const { quietSink } = await import('./app.js');
    setLogSink(quietSink);
  }
  return lines;
}
