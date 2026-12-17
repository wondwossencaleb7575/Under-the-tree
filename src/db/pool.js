// node-postgres pool for the least-privilege app role (utt_app).
// Small pool per serverless instance; statement timeouts keep spikes bounded.
import pg from 'pg';
import { sslOption, stripTlsParams } from './tls.js';

// timestamptz -> Date (default), bytea -> Buffer (default). int8 counts are
// cast to int in SQL, so no BigInt handling is needed here.

/** @param {ReturnType<typeof import('../config.js').loadConfig>} config */
export function createPool(config) {
  /** @type {import('pg').PoolConfig} */
  const opts = {
    // config refuses TLS parameters in the URL; stripping them again here means
    // a URL can never override the TLS options below (finding P3-04)
    connectionString: stripTlsParams(config.databaseUrl),
    max: config.poolMax,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 5_000,
    statement_timeout: 5_000,
    idle_in_transaction_session_timeout: 10_000,
    application_name: 'under-the-tree',
  };
  const ssl = sslOption(/** @type {any} */ (config.dbSsl), config.dbCaCert);
  if (ssl) opts.ssl = ssl;
  const pool = new pg.Pool(opts);
  // An idle client error must not crash the process; the next query reconnects.
  pool.on('error', () => {});
  return pool;
}

/**
 * Run fn inside a transaction on one client.
 * @template T
 * @param {import('pg').Pool} pool
 * @param {(client: import('pg').PoolClient) => Promise<T>} fn
 */
export async function withTransaction(pool, fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
