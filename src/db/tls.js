// One TLS policy for every database connection (app, migrations, admin CLI,
// checks). node-postgres lets parameters inside a connection string override
// the TLS options given in code (finding P3-04), so TLS parameters are
// refused in URLs and removed before connecting; TLS comes only from the
// explicit mode below.
import { tlsParamsIn } from '../config.js';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/** @param {string} url */
export function stripTlsParams(url) {
  const u = new URL(url);
  for (const k of [...u.searchParams.keys()]) if (/^(ssl.*|uselibpqcompat|requiressl)$/i.test(k)) u.searchParams.delete(k);
  return u.toString();
}

/**
 * @param {'off'|'require'|'verify'} mode
 * @param {string|null} [ca] PEM text of the server's CA, if not in Node's store
 * @returns {false | import('node:tls').ConnectionOptions}
 */
export function sslOption(mode, ca = null) {
  if (mode === 'verify') return ca ? { rejectUnauthorized: true, ca } : { rejectUnauthorized: true };
  if (mode === 'require') return { rejectUnauthorized: false };
  return false;
}

/**
 * Connection options for scripts run from a trusted machine. TLS is verified by
 * default; it may be off only for a database on this machine, or when the
 * caller sets the mode variable to "off" explicitly.
 * @param {string} varName e.g. MIGRATIONS_DATABASE_URL (named in errors; values never are)
 * @param {NodeJS.ProcessEnv} env
 */
export function scriptConnection(varName, env = process.env) {
  const url = env[varName];
  if (!url) throw new Error(`${varName} is not set.`);
  const bad = tlsParamsIn(url);
  if (bad === null) throw new Error(`${varName} must be a postgres:// URL.`);
  if (bad.length) throw new Error(`${varName} must not contain TLS settings (${bad.join(', ')}); use ${varName.replace(/_URL$/, '')}_SSL instead.`);
  const host = new URL(url).hostname;
  const modeVar = varName.replace(/_URL$/, '_SSL');
  const mode = env[modeVar] ?? (LOCAL_HOSTS.has(host) ? 'off' : 'verify');
  if (!['off', 'require', 'verify'].includes(mode)) throw new Error(`${modeVar} must be off, require or verify.`);
  return { connectionString: url, ssl: sslOption(/** @type {any} */ (mode), env.DATABASE_CA_CERT || null) };
}
