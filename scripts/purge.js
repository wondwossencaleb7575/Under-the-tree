#!/usr/bin/env node
// Runs the retention purge by hand (the deployed app runs it daily through
// GET /cron/purge). Same database function, same deadlines; this one keeps
// going, batch after batch, until nothing expired is left.
//   node --env-file=.env scripts/purge.js
import pg from 'pg';
import { runPurge } from '../src/db/purge.js';
import { scriptConnection } from '../src/db/tls.js';

let conn;
try {
  conn = scriptConnection('MIGRATIONS_DATABASE_URL');
} catch (err) {
  console.error(err instanceof Error ? err.message : 'Bad configuration.');
  process.exit(1);
}
const client = new pg.Client({ ...conn, application_name: 'utt-purge' });
try {
  await client.connect();
  const r = await runPurge((sql, params) => client.query(sql, params), { budgetMs: Infinity });
  console.log(JSON.stringify({ done: r.done, calls: r.calls, ...r.totals }));
} catch (err) {
  console.error(err instanceof Error ? err.message : 'Purge failed.');
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}
