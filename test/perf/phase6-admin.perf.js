// Phase 6 performance measurements for the admin dashboard (not part of
// `npm test`; run with `node test/perf/phase6-admin.perf.js`). Real app over
// HTTP, real PostgreSQL, a throwaway database, a real moderator signed in
// through the login form. Prints the conditions and every number it measures;
// it invents nothing. A local disposable cluster is a floor for what a hosted
// database will show, not a promise.
import { randomBytes } from 'node:crypto';
import os from 'node:os';
import { performance } from 'node:perf_hooks';
import { startTestApp } from '../helpers/app.js';
import { adminLogin, makeAdmin } from '../helpers/admin.js';

const TREES = Number(process.env.PERF_TREES ?? 50000);
const GIFTS_PER_TREE = Number(process.env.PERF_GIFTS_PER_TREE ?? 10);
const REPORTS = Number(process.env.PERF_REPORTS ?? 2000);
const AUDIT_ROWS = Number(process.env.PERF_AUDIT_ROWS ?? 20000);
const REPEAT = Number(process.env.PERF_REPEAT ?? 20);

const ms = (n) => `${n.toFixed(1)} ms`;
function stats(xs) {
  const s = [...xs].sort((a, b) => a - b);
  const q = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
  return { p50: q(0.5), p95: q(0.95), max: s[s.length - 1] };
}
const fmt = (s) => `p50 ${ms(s.p50)} · p95 ${ms(s.p95)} · max ${ms(s.max)}`;

const t = await startTestApp();
const su = t.db.su;
try {
  const [{ version }] = (await su.query('SELECT version()')).rows;
  const settings = (await su.query("SELECT name, setting FROM pg_settings WHERE name IN ('fsync','shared_buffers','max_connections','synchronous_commit')")).rows;
  console.log('# Under the Tree: Phase 6 admin dashboard performance');
  console.log(`date: ${new Date().toISOString()}`);
  console.log(`node: ${process.version} · ${os.cpus().length} CPU (${os.cpus()[0]?.model ?? 'unknown'}) · ${Math.round(os.totalmem() / 2 ** 30)} GiB RAM · ${os.platform()}`);
  console.log(`database: ${version.split(',')[0]} on the same machine · ${settings.map((r) => `${r.name}=${r.setting}`).join(' ')}`);
  console.log(`repeats per measurement: ${REPEAT}`);
  console.log('');

  // Data: TREES trees (a few hidden or paused), GIFTS_PER_TREE gifts each with
  // ~300-byte ciphertexts, REPORTS open reports, AUDIT_ROWS audit entries.
  let a = performance.now();
  await su.query(`INSERT INTO utt.trees (slug, display_name, theme, background, owner_key_hash, owner_timezone)
    SELECT 'pf' || lpad(i::text, 10, '0'), 'Perf tree ' || i, 'classic', 'forest', sha256(('k' || i)::bytea),
           (ARRAY['UTC','Europe/London','America/New_York','Asia/Tokyo','Africa/Addis_Ababa'])[1 + i % 5]
    FROM generate_series(1, $1) i`, [TREES]);
  await su.query(`INSERT INTO utt.gifts (tree_id, idempotency_key, message_enc, is_anonymous, category, shape, wrapping_color, ribbon)
    SELECT t.id, gen_random_uuid(), $1, true, 'wish', 'square', 'red', 'curly'
    FROM utt.trees t, generate_series(1, $2) WHERE t.slug LIKE 'pf%' `, [randomBytes(300), GIFTS_PER_TREE]);
  // gifts first: the database refuses gifts to hidden or paused trees
  await su.query(`UPDATE utt.trees SET status = 'suspended' WHERE slug LIKE 'pf%' AND right(slug, 3) = '777'`);
  await su.query(`UPDATE utt.trees SET gifts_paused = true WHERE slug LIKE 'pf%' AND right(slug, 3) = '555'`);
  await su.query(`INSERT INTO utt.gift_reports (gift_id, tree_id, reason)
    SELECT g.id, g.tree_id, 'spam' FROM (SELECT DISTINCT ON (tree_id) id, tree_id FROM utt.gifts ORDER BY tree_id, id LIMIT $1) g`, [REPORTS / 2]);
  await su.query(`INSERT INTO utt.tree_reports (tree_id, reason, reporter_ref)
    SELECT t.id, 'other', sha256(t.id::text::bytea) FROM utt.trees t WHERE t.slug LIKE 'pf%' ORDER BY t.slug DESC LIMIT $1`, [REPORTS / 2]);
  const admin = await makeAdmin(t, 'perf.admin');
  await su.query(`INSERT INTO utt.admin_audit_log (admin_id, admin_username, action, target_type, target_id, detail)
    SELECT $1, 'perf.admin', (ARRAY['gift_removed','tree_suspended','gift_report_dismissed','login'])[1 + i % 4], 'tree', NULL, '{}'::jsonb
    FROM generate_series(1, $2) i`, [admin.id, AUDIT_ROWS]);
  await su.query('VACUUM ANALYZE');
  const counts = (await su.query(`SELECT (SELECT count(*) FROM utt.trees) AS trees, (SELECT count(*) FROM utt.gifts) AS gifts,
    (SELECT count(*) FROM utt.gift_reports) + (SELECT count(*) FROM utt.tree_reports) AS reports,
    (SELECT count(*) FROM utt.admin_audit_log) AS audit`)).rows[0];
  console.log(`data: ${Number(counts.trees).toLocaleString('en-US')} trees · ${Number(counts.gifts).toLocaleString('en-US')} gifts · ${Number(counts.reports).toLocaleString('en-US')} open reports · ${Number(counts.audit).toLocaleString('en-US')} audit entries (loaded in ${ms(performance.now() - a)})`);
  console.log('');

  const { c, res } = await adminLogin(t, admin);
  if (res.status !== 303) throw new Error(`admin sign-in failed: ${res.status}`);

  console.log('## Admin pages over HTTP (signed-in moderator)');
  console.log('| page | status | latency | HTML size |');
  console.log('|---|---:|---|---:|');
  const pages = [
    ['/admin', 'Overview (all counters)'],
    ['/admin/trees', 'Trees, newest first, page 1'],
    ['/admin/trees?page=40', 'Trees, page 40 (offset 1,950)'],
    ['/admin/trees?q=pf0000012345', 'Trees, search by exact code'],
    ['/admin/trees?q=tree%2049', 'Trees, search by name fragment'],
    ['/admin/trees?filter=reported', 'Trees, filter reported'],
    ['/admin/trees?filter=paused', 'Trees, filter paused'],
    ['/admin/reports', 'Reports, active first'],
    ['/admin/reports?status=all&kind=gift', 'Reports, all gift reports'],
    ['/admin/audit', 'Activity log, newest'],
    ['/admin/audit?action=tree_suspended', 'Activity log, one action'],
    ['/admin/trees/pf0000012345', 'One tree'],
  ];
  for (const [p, label] of pages) {
    const xs = [];
    let status = 0;
    let size = 0;
    for (let i = 0; i < REPEAT; i++) {
      const t0 = performance.now();
      const r = await c.get(p);
      xs.push(performance.now() - t0);
      status = r.status;
      size = r.text.length;
    }
    console.log(`| ${label} \`${p}\` | ${status} | ${fmt(stats(xs))} | ${size.toLocaleString('en-US')} B |`);
  }
  console.log('');

  console.log('## Query plans (EXPLAIN ANALYZE as the database owner, same SQL the functions run)');
  const plans = [
    ['overview: gift counters (whole table)', `SELECT count(*), count(*) FILTER (WHERE status = 'ok'), count(*) FILTER (WHERE status = 'removed_by_admin'), count(*) FILTER (WHERE opened_at IS NOT NULL) FROM utt.gifts`],
    ['overview: tree counters (whole table)', `SELECT count(*), count(*) FILTER (WHERE status = 'active'), count(*) FILTER (WHERE utt.reveal_reached(reveal_at)) FROM utt.trees`],
    ['trees page 1 with per-row gift counts', `SELECT t.slug, (SELECT count(*) FROM utt.gifts g WHERE g.tree_id = t.id AND g.status = 'ok') FROM utt.trees t ORDER BY t.created_at DESC, t.id DESC LIMIT 51`],
    ['trees name search', `SELECT t.slug FROM utt.trees t WHERE lower(t.display_name) LIKE '%tree 49%' ORDER BY t.created_at DESC, t.id DESC LIMIT 51`],
  ];
  for (const [label, sql] of plans) {
    const [{ 'QUERY PLAN': [plan] }] = (await su.query(`EXPLAIN (ANALYZE, FORMAT JSON) ${sql}`)).rows;
    console.log(`- ${label}: ${plan['Execution Time'].toFixed(2)} ms (top node: ${plan.Plan['Node Type']})`);
  }
} finally {
  await t.stop();
}
