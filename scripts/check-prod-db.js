#!/usr/bin/env node
// Read-only checks of a deployed database's security settings (finding P3-12).
// Changes nothing. Run from a trusted machine as the database owner:
//   node --env-file=.env scripts/check-prod-db.js
// Prints PASS / FAIL / N/A per check (names and booleans only, never values)
// and exits 1 if anything fails.
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { loadMigrations } from '../src/db/migrations.js';
import { scriptConnection } from '../src/db/tls.js';

const APP_ROLE = 'utt_app';
// Columns the app role must never read directly (functions are the only door).
const SECRET_COLUMNS = [
  ['trees', 'owner_key_hash'], ['trees', 'key_confirmed_at'],
  ['gifts', 'message_enc'], ['gifts', 'sender_name_enc'], ['gifts', 'is_anonymous'], ['gifts', 'category'], ['gifts', 'abuse_ref'], ['gifts', 'opened_at'],
  ['gifts', 'content_hash'],
  ['owner_sessions', 'token_hash'],
];
// Tables the app role must have no privileges on at all.
const CLOSED_TABLES = ['admins', 'admin_sessions', 'admin_audit_log', 'tree_reports', 'gift_reports', 'tree_events', 'used_challenges', 'rate_limits',
  'settings', 'daily_metrics', 'error_events'];
// Functions that must not be executable by the app role (internal or CLI-only).
const CLOSED_FUNCTIONS = ['admin_check', 'admin_audit', 'admin_cli_create', 'admin_cli_disable', 'session_tree', 'owner_rotate_key', 'consume_rate_limit', 'consume_rate_limits',
  'metric_add', 'metrics_compact', 'metrics_count_rows', 'metrics_gift_opened'];
const API_ROLES = ['anon', 'authenticated', 'service_role'];

/**
 * @param {pg.Client} c
 * @param {{ local?: boolean }} [opts]
 * @returns {Promise<{ name: string, result: 'PASS'|'FAIL'|'N/A', note?: string }[]>}
 */
export async function runChecks(c, opts = {}) {
  /** @type {{ name: string, result: 'PASS'|'FAIL'|'N/A', note?: string }[]} */
  const out = [];
  const check = (name, ok, note) => out.push({ name, result: ok ? 'PASS' : 'FAIL', ...(note ? { note } : {}) });
  const q = async (sql, params = []) => (await c.query(sql, params)).rows;

  // 1. the real clock, no test schema
  const [clock] = await q("SELECT pg_get_functiondef('utt.app_now()'::regprocedure) AS def");
  check('utt.app_now() is the real clock (now())', /SELECT now\(\)/.test(clock.def) && !/utt_test/.test(clock.def));
  const [tschema] = await q("SELECT count(*)::int AS n FROM pg_namespace WHERE nspname = 'utt_test'");
  check('no utt_test schema', tschema.n === 0);

  // 2. migrations match the files in this checkout
  const files = await loadMigrations();
  const applied = new Map((await q('SELECT version, checksum FROM utt_migrations.applied')).map((r) => [r.version, r.checksum]));
  const missing = files.filter((f) => !applied.has(f.version)).map((f) => f.file);
  const changed = files.filter((f) => applied.has(f.version) && applied.get(f.version) !== f.checksum).map((f) => f.file);
  check('every migration applied', missing.length === 0, missing.length ? `pending: ${missing.join(', ')}` : undefined);
  check('applied migrations match their files (checksums)', changed.length === 0, changed.length ? `changed: ${changed.join(', ')}` : undefined);

  // 3. PUBLIC can do nothing in the schema
  const pubFns = await q(`SELECT p.proname FROM pg_proc p, LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                          WHERE p.pronamespace = 'utt'::regnamespace AND a.grantee = 0 AND a.privilege_type = 'EXECUTE'`);
  check('no utt function is executable by PUBLIC', pubFns.length === 0, pubFns.length ? pubFns.map((r) => r.proname).join(', ') : undefined);
  const [pubSchema] = await q("SELECT has_schema_privilege('public', 'utt', 'USAGE') AS u");
  check('PUBLIC has no USAGE on schema utt', !pubSchema.u);

  // 4. Supabase API roles (if present) cannot reach utt
  const present = (await q('SELECT rolname FROM pg_roles WHERE rolname = ANY($1)', [API_ROLES])).map((r) => r.rolname);
  if (!present.length) out.push({ name: 'Supabase API roles have no access to utt', result: 'N/A', note: 'roles not present' });
  for (const role of present) {
    const [s] = await q("SELECT has_schema_privilege($1, 'utt', 'USAGE') AS u", [role]);
    const tables = await q(`SELECT c.relname FROM pg_class c WHERE c.relnamespace = 'utt'::regnamespace AND c.relkind IN ('r','v','m','p')
                              AND (has_table_privilege($1, c.oid, 'SELECT') OR has_table_privilege($1, c.oid, 'INSERT')
                                OR has_table_privilege($1, c.oid, 'UPDATE') OR has_table_privilege($1, c.oid, 'DELETE'))`, [role]);
    check(`${role} has no USAGE on utt and no table privileges`, !s.u && tables.length === 0);
  }
  const [auth] = await q("SELECT count(*)::int AS n FROM pg_roles WHERE rolname = 'authenticator'");
  if (auth.n === 0) out.push({ name: 'utt is not exposed through the Data API (pgrst.db_schemas)', result: 'N/A', note: 'no authenticator role' });
  else {
    const settings = await q(`SELECT unnest(s.setconfig) AS kv FROM pg_db_role_setting s JOIN pg_roles r ON r.oid = s.setrole WHERE r.rolname = 'authenticator'`);
    const schemas = settings.map((r) => r.kv).filter((kv) => kv.startsWith('pgrst.db_schemas=')).join(',');
    check('utt is not exposed through the Data API (pgrst.db_schemas)', !/(^|[=,\s])utt([,\s]|$)/.test(schemas));
  }

  // 5. the app role is least-privilege
  const [role] = await q('SELECT rolsuper, rolcreaterole, rolcreatedb, rolbypassrls, rolreplication FROM pg_roles WHERE rolname = $1', [APP_ROLE]);
  check(`${APP_ROLE} exists`, Boolean(role));
  if (role) {
    check(`${APP_ROLE} is not superuser / createrole / createdb / bypassrls / replication`,
      !role.rolsuper && !role.rolcreaterole && !role.rolcreatedb && !role.rolbypassrls && !role.rolreplication);
    const readable = [];
    for (const [t, col] of SECRET_COLUMNS) {
      const [r] = await q('SELECT has_column_privilege($1, $2, $3, \'SELECT\') AS s, has_column_privilege($1, $2, $3, \'UPDATE\') AS u', [APP_ROLE, `utt.${t}`, col]);
      if (r.s || r.u) readable.push(`${t}.${col}`);
    }
    check(`${APP_ROLE} cannot read or change secret columns`, readable.length === 0, readable.length ? readable.join(', ') : undefined);
    const open = [];
    for (const t of CLOSED_TABLES) {
      const [r] = await q(`SELECT has_table_privilege($1, $2, 'SELECT') OR has_table_privilege($1, $2, 'INSERT')
                               OR has_table_privilege($1, $2, 'UPDATE') OR has_table_privilege($1, $2, 'DELETE') AS any`, [APP_ROLE, `utt.${t}`]);
      if (r.any) open.push(t);
    }
    check(`${APP_ROLE} has no table privileges on admin, report, event and limit tables`, open.length === 0, open.length ? open.join(', ') : undefined);
    const [noUpd] = await q(`SELECT has_table_privilege($1, 'utt.trees', 'UPDATE') OR has_table_privilege($1, 'utt.trees', 'DELETE')
                                 OR has_table_privilege($1, 'utt.gifts', 'UPDATE') OR has_table_privilege($1, 'utt.gifts', 'DELETE') AS any`, [APP_ROLE]);
    check(`${APP_ROLE} cannot UPDATE or DELETE trees and gifts directly`, !noUpd.any);
    const fnOpen = await q(`SELECT p.proname FROM pg_proc p WHERE p.pronamespace = 'utt'::regnamespace AND p.proname = ANY($2)
                              AND has_function_privilege($1, p.oid, 'EXECUTE')`, [APP_ROLE, CLOSED_FUNCTIONS]);
    check(`${APP_ROLE} cannot run internal or CLI-only functions`, fnOpen.length === 0, fnOpen.length ? fnOpen.map((r) => r.proname).join(', ') : undefined);
  }

  // 6. RLS on every table; definer functions pin their search_path
  const noRls = await q("SELECT relname FROM pg_class WHERE relnamespace = 'utt'::regnamespace AND relkind = 'r' AND NOT relrowsecurity");
  check('row-level security is enabled on every utt table', noRls.length === 0, noRls.length ? noRls.map((r) => r.relname).join(', ') : undefined);
  const looseDefiner = await q(`SELECT proname FROM pg_proc WHERE pronamespace = 'utt'::regnamespace AND prosecdef
                                  AND NOT EXISTS (SELECT 1 FROM unnest(coalesce(proconfig, '{}')) cfg WHERE cfg LIKE 'search_path=%')`);
  check('every SECURITY DEFINER function pins search_path', looseDefiner.length === 0, looseDefiner.length ? looseDefiner.map((r) => r.proname).join(', ') : undefined);

  // 7. the audit log is append-only
  const [trg] = await q(`SELECT count(*)::int AS n FROM pg_trigger WHERE tgrelid = 'utt.admin_audit_log'::regclass AND NOT tgisinternal AND tgenabled <> 'D'`);
  check('audit log append-only triggers are present and enabled', trg.n >= 2);

  // 8. data integrity and the reveal (Phase 4). Counts only, never rows.
  const [drift] = await q(`SELECT count(*)::int AS n FROM utt.trees t
                            WHERE t.reveal_at IS DISTINCT FROM make_timestamptz(2027, 1, 7, 0, 0, 0, t.owner_timezone)`);
  check('every reveal time is local midnight, 7 Jan 2027 (Genna), under this server\'s time-zone data (P4-14)', drift.n === 0,
    drift.n ? `${drift.n} tree(s) differ: time-zone rules changed since they were stored; see the backup runbook` : undefined);
  const [unknownTz] = await q(`SELECT count(*)::int AS n FROM utt.trees t
                                WHERE NOT EXISTS (SELECT 1 FROM utt.allowed_timezones z WHERE z.name = t.owner_timezone)
                                   OR NOT EXISTS (SELECT 1 FROM pg_timezone_names n WHERE n.name = t.owner_timezone)`);
  check('every tree\'s time zone is allowed and known to this server', unknownTz.n === 0, unknownTz.n ? `${unknownTz.n} tree(s)` : undefined);
  const [early] = await q('SELECT count(*)::int AS n FROM utt.gifts g JOIN utt.trees t ON t.id = g.tree_id WHERE g.opened_at < t.reveal_at');
  check('no gift was opened before its reveal', early.n === 0, early.n ? `${early.n} gift(s)` : undefined);
  const guards = await q(`SELECT tgname FROM pg_trigger WHERE tgrelid IN ('utt.gifts'::regclass, 'utt.trees'::regclass)
                            AND tgname IN ('gifts_guard', 'trees_set_reveal') AND tgenabled <> 'D'`);
  check('gift and reveal guard triggers are present and enabled', guards.length === 2);
  const unvalidated = await q(`SELECT conname FROM pg_constraint WHERE connamespace = 'utt'::regnamespace AND contype IN ('f','c') AND NOT convalidated`);
  check('every foreign key and CHECK constraint is validated', unvalidated.length === 0,
    unvalidated.length ? unvalidated.map((r) => r.conname).join(', ') : undefined);

  // 9. this connection is encrypted
  const [ssl] = await q('SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()');
  if (opts.local) out.push({ name: 'connection uses TLS', result: 'N/A', note: 'local database' });
  else check('connection uses TLS', ssl?.ssl === true);

  return out;
}

// Run only when started directly (the tests import runChecks). Compare URLs the way
// Node builds the main module's: on Windows argv[1] is "C:\..." while import.meta.url
// is "file:///C:/...", and a path with a space or a symlink differs too. A plain
// string compare made the check exit 0 on Windows having checked nothing (found at launch).
const startedDirectly = () => {
  try {
    return import.meta.url === pathToFileURL(realpathSync(process.argv[1] ?? '')).href;
  } catch {
    return false;
  }
};
if (startedDirectly()) {
  let conn;
  try {
    conn = scriptConnection('MIGRATIONS_DATABASE_URL');
  } catch (err) {
    console.error(err instanceof Error ? err.message : 'Bad configuration.');
    process.exit(1);
  }
  const client = new pg.Client({ ...conn, application_name: 'utt-check-prod-db' });
  try {
    await client.connect();
    const local = ['localhost', '127.0.0.1', '::1'].includes(new URL(/** @type {string} */ (conn.connectionString)).hostname);
    const results = await runChecks(client, { local });
    for (const r of results) console.log(`${r.result.padEnd(4)}  ${r.name}${r.note ? `  (${r.note})` : ''}`);
    const failed = results.filter((r) => r.result === 'FAIL').length;
    console.log(failed ? `\n${failed} check(s) FAILED.` : '\nAll checks passed.');
    process.exitCode = failed ? 1 : 0;
  } catch (err) {
    console.error(err instanceof Error ? err.message : 'Check failed.');
    process.exitCode = 1;
  } finally {
    await client.end().catch(() => {});
  }
}
