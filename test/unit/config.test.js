import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { ConfigError, loadConfig } from '../../src/config.js';

const b64 = () => randomBytes(32).toString('base64');
const base = () => ({
  NODE_ENV: 'development', APP_ORIGIN: 'http://localhost:3000', DATABASE_URL: 'postgres://x',
  OWNER_KEY_PEPPER: b64(), APP_HMAC_KEY: b64(), IP_HASH_KEY: b64(), MESSAGE_KEYS: `1:${b64()}`, MESSAGE_KEY_CURRENT: '1',
});

test('valid development config loads', () => {
  const c = loadConfig(base());
  assert.equal(c.secureCookies, false);
  assert.equal(c.messageKeys.get(1).length, 32);
});

test('missing or weak secrets are refused, and errors never echo values', () => {
  const env = { ...base(), OWNER_KEY_PEPPER: 'short' };
  try {
    loadConfig(env);
    assert.fail('should throw');
  } catch (e) {
    assert.ok(e instanceof ConfigError);
    assert.ok(!String(e.message).includes(env.APP_HMAC_KEY));
  }
  assert.throws(() => loadConfig({ ...base(), APP_HMAC_KEY: undefined }), ConfigError);
  const same = b64();
  assert.throws(() => loadConfig({ ...base(), OWNER_KEY_PEPPER: same, APP_HMAC_KEY: same }), ConfigError);
  assert.throws(() => loadConfig({ ...base(), MESSAGE_KEY_CURRENT: '2' }), ConfigError);
});

test('production requires https, client IP header, legal contact, cron secret and TLS to the database', () => {
  const prod = { ...base(), NODE_ENV: 'production', CRON_SECRET: randomBytes(32).toString('hex') };
  assert.throws(() => loadConfig(prod), ConfigError);
  assert.throws(() => loadConfig({ ...prod, CRON_SECRET: undefined, APP_ORIGIN: 'https://tree.example.com', CLIENT_IP_HEADER: 'x-real-ip', OPERATOR_NAME: 'Op', CONTACT_EMAIL: 'op@example.com' }), ConfigError);
  const ok = loadConfig({ ...prod, APP_ORIGIN: 'https://tree.example.com', CLIENT_IP_HEADER: 'x-real-ip', OPERATOR_NAME: 'Op', CONTACT_EMAIL: 'op@example.com' });
  assert.equal(ok.secureCookies, true);
  assert.equal(ok.dbSsl, 'verify');
  assert.throws(() => loadConfig({ ...prod, APP_ORIGIN: 'https://tree.example.com', CLIENT_IP_HEADER: 'x-real-ip', OPERATOR_NAME: 'Op', CONTACT_EMAIL: 'op@example.com', DATABASE_SSL: 'off' }), ConfigError);
});

test('APP_ORIGIN must be a bare origin', () => {
  assert.throws(() => loadConfig({ ...base(), APP_ORIGIN: 'http://localhost:3000/' }), ConfigError);
  assert.throws(() => loadConfig({ ...base(), APP_ORIGIN: 'http://localhost:3000/x' }), ConfigError);
});
