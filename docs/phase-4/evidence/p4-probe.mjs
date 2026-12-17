// Phase 4 audit probes: run against a throwaway app + database (test cluster).
// Prints facts only; no secrets, no message content beyond test strings.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { startTestApp } from '/home/user/under-the-tree/test/helpers/app.js';
import { createTestDb, appClient } from '/home/user/under-the-tree/test/helpers/db.js';
import { client, createTree, mint, placeGift, TREE } from '/home/user/under-the-tree/test/helpers/http.js';

const out = [];
const say = (k, v) => { const line = `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`; out.push(line); console.log(line); };
const sha = (s) => createHash('sha256').update(s).digest();

const t = await startTestApp();
const su = t.db.su;
const count = async (treeId, all = false) => Number((await su.query(`SELECT count(*) FROM utt.gifts WHERE tree_id=$1 ${all ? '' : "AND status='ok'"}`, [treeId])).rows[0].count);
try {
  await t.db.setNow('2026-12-17T12:00:00Z');

  // P1: two different people on one network, same words, different keys
  {
    const owner = client(t.base); const tr = await createTree(t, owner);
    const home = client(t.base); // one shared network (same IP)
    const a = await placeGift(t, home, tr.slug, { message: 'Merry Christmas, Grandma!', sender_mode: 'signed', sender_name: 'Mom' });
    const b = await placeGift(t, home, tr.slug, { message: 'Merry Christmas, Grandma!', sender_mode: 'signed', sender_name: 'Dad' });
    say('P1 same network, same text, two senders: responses', [a.status, b.status]);
    say('P1 gifts stored', await count(tr.treeId));
    const c = await placeGift(t, home, tr.slug, { message: 'merry   CHRISTMAS, grandma!', sender_mode: 'anonymous' });
    say('P1b differently spaced/cased text, third sender: response / stored', [c.status, await count(tr.treeId)]);
  }

  // P2: same idempotency key, different message
  {
    const owner = client(t.base); const tr = await createTree(t, owner);
    const v = client(t.base); const key = randomUUID();
    const a = await placeGift(t, v, tr.slug, { idempotency_key: key, message: 'First version' });
    const b = await placeGift(t, v, tr.slug, { idempotency_key: key, message: 'Edited second version' });
    say('P2 same key, edited text: responses / stored', [a.status, b.status, await count(tr.treeId)]);
  }

  // P3: 40 parallel distinct gifts from 40 networks
  {
    const owner = client(t.base); const tr = await createTree(t, owner);
    const res = await Promise.all(Array.from({ length: 40 }, (_, i) => placeGift(t, client(t.base, { ip: `203.0.113.${i + 1}` }), tr.slug, { message: `parallel gift ${i}` })));
    const st = res.reduce((m, r) => { m[r.status] = (m[r.status] ?? 0) + 1; return m; }, {});
    say('P3 40 parallel distinct gifts: statuses / stored', [st, await count(tr.treeId)]);
  }

  // P4: 5 parallel requests with one idempotency key (double click / retries)
  {
    const owner = client(t.base); const tr = await createTree(t, owner);
    const v = client(t.base); const key = randomUUID(); const tok = mint(t.config, 'gift', tr.slug);
    const form = { form_token: tok, idempotency_key: key, message: 'double click', sender_mode: 'anonymous', category: 'wish', shape: 'round', wrapping_color: 'gold', ribbon: 'satin', pattern: 'dots' };
    const res = await Promise.all(Array.from({ length: 5 }, () => v.post(`/send/${tr.slug}`, { form })));
    say('P4 5 parallel same-key requests: statuses / stored', [res.map((r) => r.status), await count(tr.treeId)]);
  }

  // P5: owner changes timezone while a gift insert is in flight (two transactions)
  {
    const owner = client(t.base); const tr = await createTree(t, owner);
    const token = owner.jar.get('utt_s');
    const c1 = await appClient(t.db); const c2 = await appClient(t.db);
    await c1.query('BEGIN');
    await c1.query(`INSERT INTO utt.gifts (id, tree_id, idempotency_key, message_enc, is_anonymous, category, shape, wrapping_color, ribbon, pattern, content_hash)
                    VALUES ($1,$2,$3,$4,true,'wish','square','red','satin','none',$5)`, [randomUUID(), tr.treeId, randomUUID(), randomBytes(64), randomBytes(32)]);
    let upd;
    const p = c2.query('SELECT utt.owner_update_tree($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) AS ok',
      [sha(token), TREE.display_name, TREE.greeting, TREE.theme, TREE.background, TREE.lights, TREE.ornaments, TREE.topper, TREE.snow, TREE.gift_decor, 'Pacific/Kiritimati'])
      .then((r) => { upd = `ok=${r.rows[0].ok}`; }, (e) => { upd = `error ${e.code} ${e.hint ?? ''}`; });
    await new Promise((r) => setTimeout(r, 300));
    say('P5 timezone update while gift uncommitted (after 300 ms)', upd ?? 'still waiting (blocked)');
    await c1.query('COMMIT');
    await p;
    const { rows } = await su.query('SELECT owner_timezone, reveal_at FROM utt.trees WHERE id=$1', [tr.treeId]);
    say('P5 result: update outcome / gifts / timezone / reveal_at', [upd, await count(tr.treeId), rows[0].owner_timezone, rows[0].reveal_at.toISOString()]);
    await c1.end(); await c2.end();
  }

  // P6: the tree disappears between page load and insert (simulated in-statement)
  {
    const owner = client(t.base); const tr = await createTree(t, owner);
    await su.query(`CREATE FUNCTION utt.probe_delete_tree() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
      BEGIN IF NEW.tree_id = '${tr.treeId}' THEN DELETE FROM utt.trees WHERE id = NEW.tree_id; END IF; RETURN NEW; END $$;
      CREATE TRIGGER probe_delete_tree BEFORE INSERT ON utt.gifts FOR EACH ROW EXECUTE FUNCTION utt.probe_delete_tree();`);
    const r = await placeGift(t, client(t.base), tr.slug, { message: 'raced deletion' });
    say('P6 tree deleted during submission: status', r.status);
    await su.query('DROP TRIGGER probe_delete_tree ON utt.gifts; DROP FUNCTION utt.probe_delete_tree();');
  }

  // P7: reported counts under concurrency (JSON)
  {
    const owner = client(t.base); const tr = await createTree(t, owner);
    const res = await Promise.all(Array.from({ length: 10 }, (_, i) => {
      const c = client(t.base, { ip: `192.0.2.${i + 1}` });
      return c.post(`/send/${tr.slug}`, { json: { form_token: mint(t.config, 'gift', tr.slug), idempotency_key: randomUUID(), message: `json ${i}`, sender_mode: 'anonymous', category: 'wish', shape: 'square', wrapping_color: 'red', ribbon: 'satin', pattern: 'none' } });
    }));
    const counts = res.map((r) => (r.status === 201 ? r.json().giftCount : r.status)).sort((a, b) => a - b);
    say('P7 10 parallel JSON gifts: giftCount values returned / stored', [counts, await count(tr.treeId)]);
  }

  // P8: every allowed timezone: reveal is local midnight; DST changes near Christmas
  {
    const { rows } = await su.query(`
      SELECT count(*)::int AS zones,
             count(*) FILTER (WHERE (make_timestamptz(2026,12,25,0,0,0,name) AT TIME ZONE name) <> '2026-12-25 00:00:00')::int AS not_midnight,
             count(*) FILTER (WHERE (make_timestamptz(2026,12,25,0,0,0,name) - interval '1 day') AT TIME ZONE name <> '2026-12-24 00:00:00'
                                 OR (make_timestamptz(2026,12,25,0,0,0,name) + interval '1 day') AT TIME ZONE name <> '2026-12-26 00:00:00')::int AS offset_change_within_a_day,
             min(make_timestamptz(2026,12,25,0,0,0,name)) AS earliest, max(make_timestamptz(2026,12,25,0,0,0,name)) AS latest
      FROM utt.allowed_timezones`);
    say('P8 allowed zones / not local midnight / offset change within ±1 day / earliest / latest',
      [rows[0].zones, rows[0].not_midnight, rows[0].offset_change_within_a_day, rows[0].earliest.toISOString(), rows[0].latest.toISOString()]);
    const bad = await su.query(`SELECT count(*)::int AS n FROM pg_timezone_names WHERE name IN ('XXX-20','EST5EDT','Etc/GMT-14','Mars/Olympus')`);
    say('P8b junk/POSIX/Etc names in pg_timezone_names (exist in PG) vs in allowlist', [bad.rows[0].n,
      Number((await su.query(`SELECT count(*) FROM utt.allowed_timezones WHERE name IN ('XXX-20','EST5EDT','Etc/GMT-14','Mars/Olympus')`)).rows[0].count)]);
  }

  // P9: opened_at and owner gift reports: is there any way to reach them?
  {
    const grants = await su.query(`SELECT privilege_type FROM information_schema.column_privileges WHERE grantee='utt_app' AND table_name='gifts' AND column_name='opened_at'`);
    const fns = await su.query(`SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='utt' AND p.prosrc ~ 'opened_at\\s*='`);
    say('P9 app privileges on gifts.opened_at / functions that set it', [grants.rows.map((r) => r.privilege_type), fns.rows.map((r) => r.proname)]);
  }

  // P10: gift_reports.tree_id can disagree with the gift's tree (schema level)
  {
    const o1 = client(t.base); const t1 = await createTree(t, o1);
    const o2 = client(t.base); const t2 = await createTree(t, o2);
    await placeGift(t, client(t.base), t1.slug, { message: 'for tree one' });
    const g = (await su.query('SELECT id FROM utt.gifts WHERE tree_id=$1 LIMIT 1', [t1.treeId])).rows[0].id;
    let r;
    try { await su.query(`INSERT INTO utt.gift_reports (gift_id, tree_id, reason) VALUES ($1,$2,'spam')`, [g, t2.treeId]); r = 'accepted (mismatched tree stored)'; } catch (e) { r = `refused ${e.code}`; }
    say('P10 gift report pointing at another tree (as table owner)', r);
  }

  // P11: network-derived content_hash retention vs the 30-day promise
  {
    const owner = client(t.base); const tr = await createTree(t, owner);
    await placeGift(t, client(t.base), tr.slug, { message: 'retention probe' });
    await t.db.setNow('2027-01-20T12:00:00Z');
    await t.store.purgeExpired();
    const { rows } = await su.query('SELECT abuse_ref IS NULL AS abuse_cleared, content_hash IS NULL AS hash_cleared FROM utt.gifts WHERE tree_id=$1', [tr.treeId]);
    say('P11 after 34 days + purge: abuse_ref cleared / content_hash cleared', [rows[0].abuse_cleared, rows[0].hash_cleared]);
    await t.db.setNow('2026-12-17T12:00:00Z');
  }

  // P12: double delete, sequential and concurrent
  {
    const owner = client(t.base); const tr = await createTree(t, owner);
    const cookie = owner.jar.get('utt_s');
    const form = { form_token: mint(t.config, 'delete', tr.treeId), confirm: 'delete' };
    const replay = client(t.base, { ip: owner.ip }); replay.jar.set('utt_s', cookie);
    const [a, b] = await Promise.all([owner.post('/my-tree/delete', { form }), replay.post('/my-tree/delete', { form })]);
    say('P12 two concurrent deletes: statuses / tree rows left', [[a.status, b.status].sort(), Number((await su.query('SELECT count(*) FROM utt.trees WHERE id=$1', [tr.treeId])).rows[0].count)]);
  }
} finally {
  await t.stop();
}

// P13: database unavailable
{
  const db = await createTestDb();
  const t2 = await startTestApp({ db, env: { DATABASE_URL: db.appUrl.replace(/:55432\//, ':1/') } });
  const r1 = await fetch(`${t2.base}/`); const r2 = await fetch(`${t2.base}/healthz`); const r3 = await fetch(`${t2.base}/tree/abcdefghjkmn`);
  say('P13 database unreachable: / , /healthz , /tree/x', [r1.status, r2.status, r3.status, r1.headers.get('retry-after')]);
  await t2.stop(); await db.drop();
}
process.stdout.write('\nDONE\n');
