// Builds a real app instance against a throwaway test database, with fresh
// random secrets for every run (no secret is ever hard-coded).
import { randomBytes } from 'node:crypto';
import net from 'node:net';
import { createApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { createPool } from '../../src/db/pool.js';
import { createStore } from '../../src/db/store.js';
import { setLogSink } from '../../src/security/logger.js';
import { createTestDb } from './db.js';

// Keep test output readable; set TEST_LOGS=1 to see the app's log lines.
export const quietSink = process.env.TEST_LOGS === '1' ? (l) => process.stdout.write(`${l}\n`) : () => {};
setLogSink(quietSink);

export function testEnv(overrides = {}) {
  const b64 = () => randomBytes(32).toString('base64');
  return {
    NODE_ENV: 'test',
    APP_ORIGIN: 'http://127.0.0.1:3999',
    DATABASE_URL: 'postgres://unused',
    OWNER_KEY_PEPPER: b64(),
    APP_HMAC_KEY: b64(),
    IP_HASH_KEY: b64(),
    MESSAGE_KEYS: `1:${b64()}`,
    MESSAGE_KEY_CURRENT: '1',
    CLIENT_IP_HEADER: 'x-test-ip',
    FORM_MIN_AGE_MS: '1000',
    // easy puzzles keep the suite fast; the rules are the same at any difficulty
    POW_BITS: '8',
    ...overrides,
  };
}

/**
 * @param {{ env?: Record<string, string>, db?: Awaited<ReturnType<typeof createTestDb>> }} [opts]
 */
export async function startTestApp(opts = {}) {
  const db = opts.db ?? (await createTestDb());
  // APP_ORIGIN must be the real origin (the CSRF Origin check compares it), so pick the port first.
  const port0 = await new Promise((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
  const config = loadConfig(testEnv({ DATABASE_URL: db.appUrl, APP_ORIGIN: `http://127.0.0.1:${port0}`, ...(opts.env ?? {}) }));
  const pool = createPool(config);
  const store = createStore(pool);
  const app = createApp({ config, store });
  const server = await new Promise((resolve) => {
    const s = app.listen(port0, '127.0.0.1', () => resolve(s));
  });
  const port = /** @type {import('node:net').AddressInfo} */ (server.address()).port;
  return {
    db,
    config,
    store,
    pool,
    port,
    base: `http://127.0.0.1:${port}`,
    async stop() {
      await new Promise((r) => server.close(r));
      await pool.end();
      if (!opts.db) await db.drop();
    },
  };
}
