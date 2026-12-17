// Volume probe: how long do purge and single-tree deletion take, as the app role
// with the app's 5 s statement_timeout? Throwaway database only.
import { createTestDb, appClient } from '/home/user/under-the-tree/test/helpers/db.js';
const [trees, perTree] = process.argv.slice(2).map(Number);
const db = await createTestDb();
const su = db.su;
try {
  await db.setNow('2026-12-17T12:00:00Z');
  const t0 = Date.now();
  await su.query(`INSERT INTO utt.trees (slug, display_name, theme, background, owner_key_hash, owner_timezone)
    SELECT substr(md5(i::text), 1, 12) , 'T' || i, 'classic', 'forest', sha256(i::text::bytea), 'Africa/Addis_Ababa'
    FROM generate_series(1, $1) i`, [trees]);
  await su.query(`UPDATE utt.trees SET slug = translate(slug, 'ilou', 'mnpq')`);
  await su.query(`INSERT INTO utt.gifts (tree_id, idempotency_key, message_enc, is_anonymous, category, shape, wrapping_color, ribbon, content_hash, abuse_ref)
    SELECT t.id, gen_random_uuid(), (sha256(random()::text::bytea) || sha256(random()::text::bytea) || sha256(random()::text::bytea) || sha256(random()::text::bytea)), true, 'wish', 'square', 'red', 'satin', sha256(random()::text::bytea), sha256(random()::text::bytea)
    FROM utt.trees t, generate_series(1, $1)`, [perTree]);
  await su.query('VACUUM ANALYZE utt.gifts'); await su.query('VACUUM ANALYZE utt.trees');
  console.log(`setup: ${trees} trees x ${perTree} gifts = ${trees * perTree} gifts in ${Date.now() - t0} ms`);
  const app = await appClient(db);
  await app.query("SET statement_timeout = '5s'");
  if (process.argv[4] === 'split') {
    await db.setNow('2027-01-25T02:23:00Z');
    const ta = Date.now();
    try { const { rows } = await app.query('SELECT utt.purge_expired() AS out'); console.log(`30-day clearing only (25 Jan): OK in ${Date.now() - ta} ms`, JSON.stringify(rows[0].out)); }
    catch (e) { console.log(`30-day clearing only (25 Jan): FAILED after ${Date.now() - ta} ms (${e.code})`); await su.query('UPDATE utt.gifts SET abuse_ref = NULL'); }
  }
  // one big tree deletion through the owner path is measured separately; here: purge on the deadline
  await db.setNow('2027-03-31T02:23:00Z');
  const t1 = Date.now();
  try {
    const { rows } = await app.query('SELECT utt.purge_expired() AS out');
    console.log(`purge as app role (5 s timeout): OK in ${Date.now() - t1} ms`, JSON.stringify(rows[0].out));
  } catch (e) {
    console.log(`purge as app role (5 s timeout): FAILED after ${Date.now() - t1} ms with ${e.code} (${e.message})`);
  }
  const left = await su.query('SELECT (SELECT count(*) FROM utt.trees)::int AS trees, (SELECT count(*) FROM utt.gifts)::int AS gifts');
  console.log('left after purge attempt:', JSON.stringify(left.rows[0]));
  await app.end();
} finally {
  await db.drop();
}
