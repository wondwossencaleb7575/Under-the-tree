// Prints fresh random secrets in .env format. Paste them into your local
// .env (never commit it) or your host's environment settings.
import { randomBytes } from 'node:crypto';
import { PLACEHOLDER } from '../src/config.js';

// The config check refuses values that look like placeholders ("todo",
// "example", ...); a random value could spell one by chance, so draw again.
const fresh = (/** @type {() => string} */ make) => {
  for (;;) {
    const v = make();
    if (!PLACEHOLDER.test(v)) return v;
  }
};
const b64 = () => fresh(() => randomBytes(32).toString('base64'));
process.stdout.write([
  `OWNER_KEY_PEPPER=${b64()}`,
  `APP_HMAC_KEY=${b64()}`,
  `IP_HASH_KEY=${b64()}`,
  `MESSAGE_KEYS=1:${b64()}`,
  'MESSAGE_KEY_CURRENT=1',
  `CRON_SECRET=${randomBytes(32).toString('hex')}`,
  '',
].join('\n'));
