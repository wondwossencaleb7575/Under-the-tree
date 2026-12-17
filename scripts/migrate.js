#!/usr/bin/env node
// Applies pending migrations. Uses MIGRATIONS_DATABASE_URL (the owner role),
// never the app's DATABASE_URL. Run from a trusted machine, never on Vercel.
//   npm run migrate -- --dry-run   lists pending migrations without applying
//   TLS: verified by default (MIGRATIONS_DATABASE_SSL=off only for a local database).
import pg from 'pg';
import { runMigrations } from '../src/db/migrations.js';
import { scriptConnection } from '../src/db/tls.js';

let conn;
try {
  conn = scriptConnection('MIGRATIONS_DATABASE_URL');
} catch (err) {
  console.error(err instanceof Error ? err.message : 'Bad configuration.');
  process.exit(1);
}
const dryRun = process.argv.includes('--dry-run');
const client = new pg.Client({ ...conn, application_name: 'utt-migrate' });
try {
  await client.connect();
  const files = await runMigrations(client, { dryRun, log: (m) => console.log(m) });
  console.log(files.length ? `${dryRun ? 'Pending' : 'Applied'}: ${files.length}` : 'Up to date.');
} catch (err) {
  // Print the message only: connection strings and SQL values stay out of logs.
  console.error(err instanceof Error ? err.message : 'Migration failed.');
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}
