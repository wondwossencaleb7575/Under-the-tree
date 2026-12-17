#!/usr/bin/env node
// Moderator accounts. The only way to create one: there are no default,
// built-in or environment-variable admin credentials. Runs as the database
// owner (MIGRATIONS_DATABASE_URL) from a trusted machine, never on Vercel.
//
//   node --env-file=.env scripts/admin.js create <username>
//   node --env-file=.env scripts/admin.js disable <username>
//   node --env-file=.env scripts/admin.js list
//
// create asks for the password twice (not echoed on a terminal), then shows
// the authenticator setup link and QR code ONCE and asks for a code from the
// app to prove it was saved. Needs MESSAGE_KEYS and MESSAGE_KEY_CURRENT (the
// TOTP secret is stored encrypted with them). Without a terminal (automation),
// it reads the password twice from stdin, prints the setup link to stdout and
// skips the code check.
import { randomUUID } from 'node:crypto';
import readline from 'node:readline';
import pg from 'pg';
import QRCode from 'qrcode';
import { messageKeysFrom } from '../src/config.js';
import { scriptConnection } from '../src/db/tls.js';
import {
  PASSWORD_MAX, PASSWORD_MIN, hashPassword, newTotpSecret, otpauthUri, sealTotpSecret, verifyTotp,
} from '../src/security/admin-auth.js';

const USERNAME_RE = /^[a-z0-9][a-z0-9_.-]{2,31}$/;
const [cmd, rawName] = process.argv.slice(2);
const tty = Boolean(process.stdin.isTTY && process.stdout.isTTY);

function fail(msg) {
  console.error(msg);
  process.exit(1);
}

/** Line reader for piped input (automation). */
let lines = null;
async function nextLine() {
  if (!lines) {
    lines = readline.createInterface({ input: process.stdin, terminal: false })[Symbol.asyncIterator]();
  }
  const r = await lines.next();
  return r.done ? '' : r.value;
}

/** Asks without echoing what is typed. @param {string} q */
function askHidden(q) {
  if (!tty) return nextLine();
  return new Promise((resolve) => {
    process.stdout.write(q);
    const stdin = process.stdin;
    stdin.setRawMode(true);
    stdin.resume();
    let buf = '';
    const onData = (/** @type {Buffer} */ d) => {
      for (const ch of d.toString('utf8')) {
        if (ch === '\r' || ch === '\n') {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off('data', onData);
          process.stdout.write('\n');
          resolve(buf);
          return;
        }
        if (ch === '\u0003') { process.stdout.write('\n'); process.exit(130); }
        if (ch === '\u007f' || ch === '\b') buf = buf.slice(0, -1);
        else buf += ch;
      }
    };
    stdin.on('data', onData);
  });
}

/** @param {string} q */
function ask(q) {
  if (!tty) return nextLine();
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => rl.question(q, (a) => { rl.close(); resolve(a); }));
}

if (!['create', 'disable', 'list'].includes(cmd ?? '')) fail('Usage: scripts/admin.js create|disable <username> | list');
const username = (rawName ?? '').trim().toLowerCase();
if (cmd !== 'list' && !USERNAME_RE.test(username)) fail('Username: 3-32 characters, lowercase letters, digits, "." "_" "-", starting with a letter or digit.');

let conn;
try {
  conn = scriptConnection('MIGRATIONS_DATABASE_URL');
} catch (err) {
  fail(err instanceof Error ? err.message : 'Bad configuration.');
}

const client = new pg.Client({ ...conn, application_name: 'utt-admin-cli' });
try {
  await client.connect();
  if (cmd === 'list') {
    const { rows } = await client.query('SELECT username, created_at, disabled_at, last_login_at FROM utt.admins ORDER BY username');
    if (!rows.length) console.log('No moderators.');
    for (const r of rows) {
      console.log(`${r.username}\t${r.disabled_at ? 'disabled' : 'active'}\tcreated ${r.created_at.toISOString()}\tlast sign-in ${r.last_login_at ? r.last_login_at.toISOString() : 'never'}`);
    }
  } else if (cmd === 'disable') {
    const { rows } = await client.query('SELECT utt.admin_cli_disable($1) AS ok', [username]);
    if (!rows[0].ok) fail('No such moderator.');
    console.log(`Disabled ${username}; their sessions were ended.`);
  } else {
    /** @type {string[]} */
    const problems = [];
    const keys = messageKeysFrom(process.env, problems);
    if (problems.length) fail(`Invalid configuration:\n - ${problems.join('\n - ')}`);
    const exists = await client.query('SELECT 1 FROM utt.admins WHERE username = $1', [username]);
    if (exists.rowCount) fail('That username is taken.');

    const pw = await askHidden(`Password for ${username} (${PASSWORD_MIN}+ characters): `);
    if (pw.length < PASSWORD_MIN || pw.length > PASSWORD_MAX) fail(`The password must be ${PASSWORD_MIN}-${PASSWORD_MAX} characters.`);
    if (pw.toLowerCase().includes(username)) fail('The password must not contain the username.');
    const again = await askHidden('Same password again: ');
    if (again !== pw) fail('The passwords do not match.');

    const id = randomUUID();
    const secret = newTotpSecret();
    const uri = otpauthUri(secret, username);
    if (tty) {
      console.log('\nScan this with your authenticator app. It is shown ONCE; do not screenshot or share it.\n');
      console.log(await QRCode.toString(uri, { type: 'terminal', small: true }));
      console.log(`Or enter this link manually:\n${uri}\n`);
      const code = await ask('Code shown in the app now: ');
      if (verifyTotp(secret, code, Date.now(), 0) === null) fail('That code did not match. Nothing was saved; run create again.');
    } else {
      console.log(uri);
    }
    const hash = await hashPassword(pw);
    await client.query('SELECT utt.admin_cli_create($1, $2, $3, $4)', [id, username, hash, sealTotpSecret(keys, id, secret)]);
    console.error(`Created moderator ${username}.`);
  }
} catch (err) {
  // message only: connection strings and values stay out of the output
  console.error(err instanceof Error ? err.message : 'Failed.');
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}
