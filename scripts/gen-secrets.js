// Prints fresh random secrets in .env format. Paste them into your local
// .env (never commit it) or your host's environment settings.
import { randomBytes } from 'node:crypto';

const b64 = () => randomBytes(32).toString('base64');
process.stdout.write([
  `OWNER_KEY_PEPPER=${b64()}`,
  `APP_HMAC_KEY=${b64()}`,
  `IP_HASH_KEY=${b64()}`,
  `MESSAGE_KEYS=1:${b64()}`,
  'MESSAGE_KEY_CURRENT=1',
  '',
].join('\n'));
