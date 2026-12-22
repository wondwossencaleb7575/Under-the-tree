// Phase 4 performance measurements (not part of `npm test`; run with
// `npm run perf`). Real app, real PostgreSQL, throwaway databases. Prints the
// conditions and every number it measures; it invents nothing. Numbers from a
// local disposable cluster are a floor for what a hosted database will show,
// not a promise.
import { randomBytes, randomUUID } from 'node:crypto';
import os from 'node:os';
import { performance } from 'node:perf_hooks';
import pg from 'pg';
import { startTestApp } from '../helpers/app.js';
import { solvePow } from '../../src/security/pow.js';
import { client, createTree, GIFT, mint } from '../helpers/http.js';

/** A gift body as the real page sends it: the proof-of-work is solved while the sender writes. */
function giftBody(t, slug, message) {
  const form_token = mint(t.config, 'gift', slug);
  return { ...GIFT, message, form_token, pow: solvePow(form_token, t.config.powBits), idempotency_key: randomUUID() };
}

const SIZES = (process.env.PERF_SIZES ?? '0,1000,10000,50000').split(',').map(Number);
const REPEAT = Number(process.env.PERF_REPEAT ?? 25);
const out = [];
const say = (s) => { out.push(s); console.log(s); };

const ms = (n) => `${n.toFixed(1)} ms`;
function stats(xs) {
  const s = [...xs].sort((a, b) => a - b);
  const q = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
  return { p50: q(0.5), p95: q(0.95), max: s[s.length - 1] };
}
async function time(n, fn) {
  const xs = [];
  for (let i = 0; i < n; i++) {
    const t0 = performance.now();
    await fn(i);
    xs.push(performance.now() - t0);
  }
  return stats(xs);
}
const fmt = (s) => `p50 ${ms(s.p50)} · p95 ${ms(s.p95)} · max ${ms(s.max)}`;

const t = await startTestApp();
const su = t.db.su;
const [{ version }] = (await su.query('SELECT version()')).rows;
const settings = (await su.query("SELECT name, setting FROM pg_settings WHERE name IN ('fsync','shared_buffers','max_connections','synchronous_commit')")).rows;
say('# Under the Tree: Phase 4 performance measurements');
say(`date: ${new Date().toISOString()}`);
say(`node: ${process.version} · ${os.cpus().length} CPU (${os.cpus()[0]?.model ?? 'unknown'}) · ${Math.round(os.totalmem() / 2 ** 30)} GiB RAM · ${os.platform()}`);
say(`database: ${version.split(',')[0]} on the same machine · ${settings.map((r) => `${r.name}=${r.setting}`).join(' ')}`);
say('app: real Express app over HTTP on 127.0.0.1, pool max from config, statement_timeout 5 s');
say(`repeats per measurement: ${REPEAT}`);
say('');

async function fill(treeId, n, { opened = false } = {}) {
  if (n === 0) return;
  // realistic row sizes: ciphertext ~ a 1000-character message
  await su.query(`INSERT INTO utt.gifts (tree_id, idempotency_key, message_enc, sender_name_enc, is_anonymous, category, shape, wrapping_color, ribbon, pattern, abuse_ref, request_hash)
    SELECT $1, gen_random_uuid(), $2, CASE WHEN i % 3 = 0 THEN NULL ELSE $3::bytea END, i % 3 = 0, 'wish',
           (ARRAY['square','rectangle','tall','round'])[1 + i % 4], (ARRAY['red','green','gold','silver','blue','purple','white','pink'])[1 + i % 8],
           (ARRAY['classic_bow','satin','curly','star_bow'])[1 + i % 4], (ARRAY['none','stripes','dots','snowflakes','stars'])[1 + i % 5],
           sha256(i::text::bytea), sha256((i + 1)::text::bytea)
    FROM generate_series(1, $4) i`, [treeId, randomBytes(1040), randomBytes(60), n]);
  if (opened) await su.query("UPDATE utt.gifts SET opened_at = '2027-01-07T00:00:00Z' WHERE tree_id = $1", [treeId]);
}

// background: other trees in the database, so a tree's queries can't cheat by being alone
await t.db.setNow('2026-12-30T12:00:00Z');
await su.query(`INSERT INTO utt.trees (slug, display_name, theme, background, owner_key_hash, owner_timezone)
  SELECT 'bg' || lpad(i::text, 10, '0'), 'Background', 'classic', 'forest', sha256(i::text::bytea), 'UTC' FROM generate_series(1, 2000) i`);
await su.query(`INSERT INTO utt.gifts (tree_id, idempotency_key, message_enc, is_anonymous, category, shape, wrapping_color, ribbon)
  SELECT t.id, gen_random_uuid(), $1, true, 'wish', 'square', 'red', 'curly' FROM utt.trees t, generate_series(1, 20) WHERE t.slug LIKE 'bg%'`, [randomBytes(300)]);
say('background data: 2,000 other trees with 20 gifts each (40,000 gifts)');
say('');

const trees = {};
for (const n of SIZES) {
  const c = client(t.base);
  const tr = await createTree(t, c, { display_name: `Perf ${n}` });
  await fill(tr.treeId, n);
  trees[n] = { ...tr, c };
}
await su.query('VACUUM ANALYZE utt.gifts');
await su.query('VACUUM ANALYZE utt.trees');

say('## Public tree (before the reveal)');
say('| gifts on tree | GET /tree/:slug | HTML size | GET /api/trees/:slug | count query (EXPLAIN ANALYZE) |');
say('|---:|---|---:|---|---|');
for (const n of SIZES) {
  const v = client(t.base);
  let size = 0;
  const page = await time(REPEAT, async () => { const r = await v.get(`/tree/${trees[n].slug}`); size = r.text.length; });
  const api = await time(REPEAT, () => v.get(`/api/trees/${trees[n].slug}`));
  const plan = (await su.query("EXPLAIN (ANALYZE, FORMAT JSON) SELECT count(*) FROM utt.gifts g WHERE g.tree_id = $1 AND g.status = 'ok'", [trees[n].treeId])).rows[0]['QUERY PLAN'][0];
  say(`| ${n.toLocaleString('en-US')} | ${fmt(page)} | ${size.toLocaleString('en-US')} B | ${fmt(api)} | ${plan['Execution Time'].toFixed(2)} ms, ${plan.Plan.Plans?.[0]?.['Node Type'] ?? plan.Plan['Node Type']} |`);
}
say('');

say('## Gift submission (POST /send/:slug, JSON, distinct senders)');
say('| gifts already on tree | sequential latency |');
say('|---:|---|');
for (const n of SIZES) {
  const s = await time(REPEAT, (i) => client(t.base).post(`/send/${trees[n].slug}`, {
    json: giftBody(t, trees[n].slug, `perf ${n} ${i} ${randomUUID()}`),
  }).then((r) => { if (r.status !== 201) throw new Error(`status ${r.status}`); }));
  say(`| ${n.toLocaleString('en-US')} | ${fmt(s)} |`);
}
say('');

for (const conc of [20, 50]) {
  const big = trees[SIZES[SIZES.length - 1]];
  const before = (await su.query('SELECT count(*)::int n FROM utt.gifts WHERE tree_id = $1', [big.treeId])).rows[0].n;
  const lat = [];
  const t0 = performance.now();
  const rs = await Promise.all(Array.from({ length: conc }, async (_, i) => {
    const a = performance.now();
    const r = await client(t.base).post(`/send/${big.slug}`, { json: giftBody(t, big.slug, `burst ${conc} ${i} ${randomUUID()}`) });
    lat.push(performance.now() - a);
    return r.status;
  }));
  const wall = performance.now() - t0;
  const after = (await su.query('SELECT count(*)::int n FROM utt.gifts WHERE tree_id = $1', [big.treeId])).rows[0].n;
  const ok = rs.filter((s) => s === 201).length;
  say(`concurrent burst: ${conc} gifts at once to one tree (${before.toLocaleString('en-US')} gifts): ${ok}/${conc} answered 201, stored ${after - before}, wall ${ms(wall)}, per request ${fmt(stats(lat))}`);
}
say('');

say('## Owner after the reveal (database functions, as the app role, over the pool)');
await t.db.setNow('2027-01-07T12:00:00Z');
say('| gifts | summary (reveal check + counts) | boxes page 1 | boxes last page | one gift | open one gift | memory book page 1 (all opened) | GET /my-tree/open |');
say('|---:|---|---|---|---|---|---|---|');
const { hashToken } = await import('../../src/security/crypto.js');
for (const n of SIZES) {
  const tok = hashToken(trees[n].c.jar.get('utt_s'));
  const ids = (await su.query('SELECT id FROM utt.gifts WHERE tree_id = $1 ORDER BY random() LIMIT $2', [trees[n].treeId, REPEAT])).rows.map((r) => r.id);
  const total = (await su.query('SELECT count(*)::int n FROM utt.gifts WHERE tree_id = $1', [trees[n].treeId])).rows[0].n;
  const summary = await time(REPEAT, () => t.store.ownerGiftSummary(tok));
  const p1 = await time(REPEAT, () => t.store.ownerGiftBoxes(tok, 24, 0));
  const last = await time(REPEAT, () => t.store.ownerGiftBoxes(tok, 24, Math.max(0, total - 24)));
  const one = ids.length ? await time(ids.length, (i) => t.store.ownerGift(tok, ids[i])) : null;
  const open = ids.length ? await time(ids.length, (i) => t.store.ownerOpenGift(tok, ids[i])) : null;
  await su.query("UPDATE utt.gifts SET opened_at = '2027-01-07T06:00:00Z' WHERE tree_id = $1 AND opened_at IS NULL", [trees[n].treeId]);
  await su.query('VACUUM ANALYZE utt.gifts');
  const book = await time(REPEAT, () => t.store.ownerMemoryBook(tok, 12, 0));
  const pageT = await time(REPEAT, () => trees[n].c.get('/my-tree/open'));
  say(`| ${n.toLocaleString('en-US')} | ${fmt(summary)} | ${fmt(p1)} | ${fmt(last)} | ${one ? fmt(one) : 'n/a'} | ${open ? fmt(open) : 'n/a'} | ${fmt(book)} | ${fmt(pageT)} |`);
}
say('');

say('## Moderation queue');
await t.db.setNow('2027-01-08T12:00:00Z');
const bigTree = trees[SIZES[SIZES.length - 1]];
await su.query(`INSERT INTO utt.gift_reports (gift_id, tree_id, reason)
  SELECT g.id, g.tree_id, 'spam' FROM utt.gifts g WHERE g.tree_id = $1 LIMIT 1000`, [bigTree.treeId]);
await su.query(`INSERT INTO utt.tree_reports (tree_id, reason, reporter_ref)
  SELECT t.id, 'spam', sha256(t.id::text::bytea) FROM utt.trees t WHERE t.slug LIKE 'bg%' LIMIT 1000`);
await su.query('ANALYZE utt.gift_reports; ANALYZE utt.tree_reports');
const qplan = (await su.query(`EXPLAIN (ANALYZE, FORMAT JSON) SELECT r.id FROM utt.gift_reports r WHERE r.status = 'open' ORDER BY r.created_at LIMIT 50`)).rows[0]['QUERY PLAN'][0];
say(`1,000 open gift reports + 1,000 open tree reports: oldest-50 gift reports query ${qplan['Execution Time'].toFixed(2)} ms (${qplan.Plan.Plans?.[0]?.['Node Type'] ?? qplan.Plan['Node Type']})`);
say('');

say('## Deletion (owner deletes a tree; gifts, sessions, events and reports go with it)');
say('| gifts | owner_delete_tree |');
say('|---:|---|');
for (const n of [...SIZES].reverse()) {
  const tok = hashToken(trees[n].c.jar.get('utt_s'));
  const a = performance.now();
  const ok = await t.store.ownerDeleteTree(tok);
  say(`| ${n.toLocaleString('en-US')} | ${ms(performance.now() - a)} (${ok ? 'deleted' : 'FAILED'}) |`);
}
say('');

say('## Retention purge (P4-02 scenario: 2,000 trees × 100 gifts reach their deletion date)');
await t.db.setNow('2026-12-30T12:00:00Z');
await su.query(`INSERT INTO utt.trees (slug, display_name, theme, background, owner_key_hash, owner_timezone)
  SELECT 'pg' || lpad(i::text, 10, '0'), 'Purge', 'classic', 'forest', sha256(('p' || i)::text::bytea), 'UTC' FROM generate_series(1, 2000) i`);
await su.query(`INSERT INTO utt.gifts (tree_id, idempotency_key, message_enc, is_anonymous, category, shape, wrapping_color, ribbon, abuse_ref, request_hash)
  SELECT t.id, gen_random_uuid(), $1, true, 'wish', 'square', 'red', 'curly', sha256(gen_random_uuid()::text::bytea), sha256(gen_random_uuid()::text::bytea)
  FROM utt.trees t, generate_series(1, 100) WHERE t.slug LIKE 'pg%'`, [randomBytes(300)]);
await su.query('VACUUM ANALYZE utt.gifts');
const gcount = (await su.query('SELECT count(*)::int n FROM utt.gifts')).rows[0].n;
say(`gifts in the database before: ${gcount.toLocaleString('en-US')}`);
for (const [when, label] of [['2026-12-31T12:01:00Z', 'day 1: submission fingerprints'], ['2027-01-30T12:01:00Z', 'day 30: network codes'], ['2027-03-31T00:00:01Z', '31 March: trees and gifts deleted']]) {
  await t.db.setNow(when);
  const calls = [];
  let more = true;
  const a = performance.now();
  while (more) {
    const c0 = performance.now();
    const r = await t.pool.query('SELECT utt.purge_expired($1) AS o', [2000]);
    calls.push(performance.now() - c0);
    more = r.rows[0].o.more;
  }
  const s = stats(calls);
  say(`${label}: ${calls.length} batch calls (2,000 rows per kind per call), total ${ms(performance.now() - a)}, slowest call ${ms(s.max)} (limit 5,000 ms)`);
}
const left = (await su.query('SELECT count(*)::int n FROM utt.gifts')).rows[0].n;
say(`gifts left after 31 March: ${left}`);

await t.stop();
if (process.env.PERF_OUT) {
  const { writeFile } = await import('node:fs/promises');
  await writeFile(process.env.PERF_OUT, `${out.join('\n')}\n`);
}
