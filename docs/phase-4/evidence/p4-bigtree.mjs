// How long does deleting one tree with N gifts take for the app role (5 s timeout)?
import { createHash, randomBytes } from 'node:crypto';
import { createTestDb, appClient } from '/home/user/under-the-tree/test/helpers/db.js';
const sizes = process.argv.slice(2).map(Number);
const db = await createTestDb();
const su = db.su;
try {
  await db.setNow('2026-12-17T12:00:00Z');
  const app = await appClient(db);
  await app.query("SET statement_timeout = '5s'");
  for (const n of sizes) {
    const token = randomBytes(32);
    const { rows } = await su.query(`INSERT INTO utt.trees (slug, display_name, theme, background, owner_key_hash, owner_timezone)
      VALUES (translate(substr(md5(random()::text),1,12),'ilou','mnpq'), 'Big', 'classic', 'forest', sha256(random()::text::bytea), 'Europe/London') RETURNING id`);
    const id = rows[0].id;
    await su.query('INSERT INTO utt.owner_sessions (tree_id, token_hash, expires_at) VALUES ($1, $2, now() + interval \'30 days\')', [id, createHash('sha256').update(token).digest()]);
    await su.query(`INSERT INTO utt.gifts (tree_id, idempotency_key, message_enc, is_anonymous, category, shape, wrapping_color, ribbon, content_hash, abuse_ref)
      SELECT $1, gen_random_uuid(), sha256(random()::text::bytea) || sha256(random()::text::bytea) || sha256(random()::text::bytea), true, 'wish', 'square', 'red', 'satin', sha256(random()::text::bytea), sha256(random()::text::bytea)
      FROM generate_series(1, $2)`, [id, n]);
    await su.query('VACUUM ANALYZE utt.gifts');
    const t = Date.now();
    try {
      const r = await app.query('SELECT utt.owner_delete_tree($1) AS ok', [createHash('sha256').update(token).digest()]);
      console.log(`delete one tree with ${n} gifts: ok=${r.rows[0].ok} in ${Date.now() - t} ms`);
    } catch (e) {
      console.log(`delete one tree with ${n} gifts: FAILED after ${Date.now() - t} ms (${e.code})`);
      await su.query('DELETE FROM utt.trees WHERE id = $1', [id]);
    }
  }
  await app.end();
} finally { await db.drop(); }
