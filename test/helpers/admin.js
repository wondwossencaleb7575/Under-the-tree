// Test moderators, created the same way the CLI does (utt.admin_cli_create as
// the database owner), with random passwords and TOTP secrets per run.
import { randomBytes, randomUUID } from 'node:crypto';
import { hashPassword, newTotpSecret, sealTotpSecret, totpCode, TOTP_STEP_MS } from '../../src/security/admin-auth.js';
import { client, field, mint } from './http.js';

/** @param {any} t from startTestApp @param {string} username */
export async function makeAdmin(t, username) {
  const id = randomUUID();
  const password = `pw-${randomBytes(12).toString('base64url')}`;
  const secret = newTotpSecret();
  // log2N 14: fastest setting the verifier accepts; production uses 17
  await t.db.su.query('SELECT utt.admin_cli_create($1, $2, $3, $4)', [id, username, await hashPassword(password, 14), sealTotpSecret(t.config, id, secret)]);
  return { id, username, password, secret };
}

/** Lets the next login reuse the current time step (tests log in more often than people do). */
export const resetTotpStep = (t, admin) => t.db.su.query('UPDATE utt.admins SET totp_last_step = 0 WHERE id = $1', [admin.id]);

export const currentCode = (admin, offset = 0) => totpCode(admin.secret, Math.floor(Date.now() / TOTP_STEP_MS) + offset);

/**
 * Signs in through the real login form. Returns the client and the response.
 * @param {any} t @param {any} admin @param {{ password?: string, code?: string, username?: string, formToken?: string, c?: any }} [o]
 */
export async function adminLogin(t, admin, o = {}) {
  const c = o.c ?? client(t.base);
  const res = await c.post('/admin/login', {
    form: { form_token: o.formToken ?? mint(t.config, 'admin-login', 'login'), username: o.username ?? admin.username, password: o.password ?? admin.password, code: o.code ?? currentCode(admin) },
  });
  return { c, res };
}

/** The admin form token on any signed-in admin page. */
export async function adminToken(c) {
  return field((await c.get('/admin')).text, 'form_token');
}
