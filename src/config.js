// Reads and validates configuration. Refuses to start with missing, weak or
// placeholder secrets. Error messages name variables, never values.

export const PLACEHOLDER = /(replace|change[-_ ]?me|example|placeholder|xxxx|your[-_ ]|secret[-_ ]?here|todo)/i;

export class ConfigError extends Error {
  /** @param {string[]} problems */
  constructor(problems) {
    super(`Invalid configuration:\n - ${problems.join('\n - ')}`);
    this.name = 'ConfigError';
    this.problems = problems;
  }
}

/** @param {string|undefined} v @param {string} name @param {string[]} problems */
function secretBytes(v, name, problems, min = 32) {
  if (!v) {
    problems.push(`${name} is required`);
    return null;
  }
  if (PLACEHOLDER.test(v)) {
    problems.push(`${name} looks like a placeholder; generate one with "npm run secrets"`);
    return null;
  }
  const buf = Buffer.from(v, 'base64');
  if (buf.length < min) {
    problems.push(`${name} must be base64 of at least ${min} random bytes`);
    return null;
  }
  if (buf.every((b) => b === buf[0])) {
    problems.push(`${name} is not random`);
    return null;
  }
  return buf;
}

/**
 * The message encryption keyring (also used by the admin CLI, which needs
 * nothing else from the app's configuration).
 * @param {NodeJS.ProcessEnv} env @param {string[]} problems
 */
export function messageKeysFrom(env, problems) {
  /** @type {Map<number, Buffer>} */
  const messageKeys = new Map();
  for (const part of (env.MESSAGE_KEYS ?? '').split(',').map((s) => s.trim()).filter(Boolean)) {
    const m = /^(\d{1,3}):(.+)$/.exec(part);
    const id = m ? Number(m[1]) : NaN;
    if (!m || id < 1 || id > 255) {
      problems.push('MESSAGE_KEYS entries must look like "1:<base64 of 32 bytes>"');
      continue;
    }
    const key = secretBytes(m[2], `MESSAGE_KEYS[${id}]`, problems);
    if (key && key.length !== 32) problems.push(`MESSAGE_KEYS[${id}] must be exactly 32 bytes`);
    else if (key) messageKeys.set(id, key);
  }
  if (messageKeys.size === 0) problems.push('MESSAGE_KEYS is required');
  const messageKeyCurrent = Number(env.MESSAGE_KEY_CURRENT ?? '');
  if (!messageKeys.has(messageKeyCurrent)) problems.push('MESSAGE_KEY_CURRENT must name one of the MESSAGE_KEYS ids');
  return { messageKeys, messageKeyCurrent };
}

/** @param {NodeJS.ProcessEnv} env */
export function loadConfig(env = process.env) {
  /** @type {string[]} */
  const problems = [];
  const nodeEnv = env.NODE_ENV ?? 'development';
  const isProd = nodeEnv === 'production';

  let appOrigin = '';
  try {
    const u = new URL(env.APP_ORIGIN ?? '');
    if (u.origin !== env.APP_ORIGIN) problems.push('APP_ORIGIN must be an origin only, e.g. https://tree.example.com (no path or trailing slash)');
    if (isProd && u.protocol !== 'https:') problems.push('APP_ORIGIN must use https in production');
    appOrigin = u.origin;
  } catch {
    problems.push('APP_ORIGIN is required and must be a URL origin');
  }

  if (!env.DATABASE_URL) problems.push('DATABASE_URL is required');
  else {
    // TLS is configured only through DATABASE_SSL / DATABASE_CA_CERT. node-postgres
    // lets URL parameters override the code's TLS options (sslmode=disable turns
    // TLS off), so such parameters are refused outright (finding P3-04).
    const bad = tlsParamsIn(env.DATABASE_URL);
    if (bad === null) problems.push('DATABASE_URL must be a postgres:// URL');
    else if (bad.length) problems.push(`DATABASE_URL must not contain TLS settings (${bad.join(', ')}); use DATABASE_SSL and DATABASE_CA_CERT`);
  }

  const ownerKeyPepper = secretBytes(env.OWNER_KEY_PEPPER, 'OWNER_KEY_PEPPER', problems);
  const appHmacKey = secretBytes(env.APP_HMAC_KEY, 'APP_HMAC_KEY', problems);
  const ipHashKey = secretBytes(env.IP_HASH_KEY, 'IP_HASH_KEY', problems);
  const distinct = [ownerKeyPepper, appHmacKey, ipHashKey].filter(Boolean).map((b) => b.toString('base64'));
  if (new Set(distinct).size !== distinct.length) problems.push('OWNER_KEY_PEPPER, APP_HMAC_KEY and IP_HASH_KEY must all be different');

  const { messageKeys, messageKeyCurrent } = messageKeysFrom(env, problems);

  const clientIpHeader = (env.CLIENT_IP_HEADER ?? '').trim().toLowerCase();
  if (clientIpHeader && !/^[a-z0-9-]+$/.test(clientIpHeader)) problems.push('CLIENT_IP_HEADER must be a header name');
  if (isProd && !clientIpHeader) problems.push('CLIENT_IP_HEADER is required in production (Vercel: x-real-ip)');

  const operatorName = (env.OPERATOR_NAME ?? '').trim();
  const contactEmail = (env.CONTACT_EMAIL ?? '').trim();
  if (contactEmail && !/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(contactEmail)) problems.push('CONTACT_EMAIL is not a valid e-mail address');
  if (isProd && (!operatorName || !contactEmail)) problems.push('OPERATOR_NAME and CONTACT_EMAIL are required in production (legal pages)');

  const dbSsl = env.DATABASE_SSL ?? (isProd ? 'verify' : 'off');
  if (!['off', 'require', 'verify'].includes(dbSsl)) problems.push('DATABASE_SSL must be off, require or verify');
  if (isProd && dbSsl === 'off') problems.push('DATABASE_SSL cannot be off in production');

  const poolMax = Number(env.DB_POOL_MAX ?? 3);
  if (!Number.isInteger(poolMax) || poolMax < 1 || poolMax > 20) problems.push('DB_POOL_MAX must be 1-20');

  const formMinAgeMs = Number(env.FORM_MIN_AGE_MS ?? 3000);
  if (!Number.isInteger(formMinAgeMs) || formMinAgeMs < 1000 || formMinAgeMs > 30000) {
    problems.push('FORM_MIN_AGE_MS must be 1000-30000');
  }

  // Daily retention purge (GET /cron/purge, sent by Vercel Cron with this bearer secret).
  const cronSecret = env.CRON_SECRET ?? '';
  if (cronSecret && (cronSecret.length < 32 || PLACEHOLDER.test(cronSecret) || /\s/.test(cronSecret))) {
    problems.push('CRON_SECRET must be at least 32 random characters with no spaces');
  }
  if (isProd && !cronSecret) problems.push('CRON_SECRET is required in production (the daily retention purge)');

  // Proof-of-work difficulty in bits (D9). About 1 s on a low-end phone at 15.
  const powBits = Number(env.POW_BITS ?? 15);
  if (!Number.isInteger(powBits) || powBits < 8 || powBits > 24) problems.push('POW_BITS must be 8-24');
  if (isProd && powBits < 12) problems.push('POW_BITS must be at least 12 in production');

  // Maintenance mode from the environment, for when the database itself is
  // unavailable or being migrated. Admins can also switch it on in the dashboard.
  const maintenanceRaw = (env.MAINTENANCE_MODE ?? '').trim().toLowerCase();
  if (!['', '0', '1', 'true', 'false', 'on', 'off'].includes(maintenanceRaw)) problems.push('MAINTENANCE_MODE must be on or off');
  const maintenanceMode = ['1', 'true', 'on'].includes(maintenanceRaw);
  // How long each instance trusts its copy of the dashboard's maintenance switch.
  const maintenanceCacheMs = Number(env.MAINTENANCE_CACHE_MS ?? 10_000);
  if (!Number.isInteger(maintenanceCacheMs) || maintenanceCacheMs < 0 || maintenanceCacheMs > 60_000) problems.push('MAINTENANCE_CACHE_MS must be 0-60000');

  if (problems.length) throw new ConfigError(problems);

  return Object.freeze({
    nodeEnv,
    isProd,
    port: Number(env.PORT ?? 3000),
    appOrigin,
    secureCookies: appOrigin.startsWith('https:'),
    databaseUrl: /** @type {string} */ (env.DATABASE_URL),
    dbSsl,
    dbCaCert: env.DATABASE_CA_CERT || null,
    poolMax,
    ownerKeyPepper: /** @type {Buffer} */ (ownerKeyPepper),
    appHmacKey: /** @type {Buffer} */ (appHmacKey),
    ipHashKey: /** @type {Buffer} */ (ipHashKey),
    messageKeys,
    messageKeyCurrent,
    clientIpHeader: clientIpHeader || null,
    operatorName: operatorName || null,
    contactEmail: contactEmail || null,
    formMinAgeMs,
    logLevel: env.LOG_LEVEL ?? 'info',
    cronSecret: cronSecret || null,
    powBits,
    maintenanceMode,
    maintenanceCacheMs,
  });
}

/** Query parameters that would change TLS behaviour in node-postgres or libpq. */
const TLS_PARAM = /^(ssl.*|uselibpqcompat|requiressl)$/i;

/**
 * Names of TLS-related parameters in a database URL ([] if none), or null when
 * it is not a postgres URL. Never returns values.
 * @param {string} url
 */
export function tlsParamsIn(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== 'postgres:' && u.protocol !== 'postgresql:') return null;
  return [...new Set([...u.searchParams.keys()].filter((k) => TLS_PARAM.test(k)))];
}
