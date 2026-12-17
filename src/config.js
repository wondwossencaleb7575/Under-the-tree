// Reads and validates configuration. Refuses to start with missing, weak or
// placeholder secrets. Error messages name variables, never values.

const PLACEHOLDER = /(replace|change[-_ ]?me|example|placeholder|xxxx|your[-_ ]|secret[-_ ]?here|todo)/i;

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

  const ownerKeyPepper = secretBytes(env.OWNER_KEY_PEPPER, 'OWNER_KEY_PEPPER', problems);
  const appHmacKey = secretBytes(env.APP_HMAC_KEY, 'APP_HMAC_KEY', problems);
  const ipHashKey = secretBytes(env.IP_HASH_KEY, 'IP_HASH_KEY', problems);
  const distinct = [ownerKeyPepper, appHmacKey, ipHashKey].filter(Boolean).map((b) => b.toString('base64'));
  if (new Set(distinct).size !== distinct.length) problems.push('OWNER_KEY_PEPPER, APP_HMAC_KEY and IP_HASH_KEY must all be different');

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
  });
}
