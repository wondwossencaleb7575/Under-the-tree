// All SQL lives here. Parameterised queries only; every column list is
// explicit so nothing private can be selected by accident (the database
// would refuse anyway: see db/migrations/0001_init.sql grants).
import { withTransaction } from './pool.js';
import { runPurge } from './purge.js';

const PUBLIC_TREE_COLUMNS = `t.id, t.slug, t.display_name, t.greeting, t.theme, t.background, t.lights,
  t.ornaments, t.topper, t.snow, t.gift_decor, t.reveal_at, t.status, t.gifts_paused, t.gifts_paused_by_admin`;

export const BOX_LIMIT = 48;

/** @param {import('pg').Pool} pool */
export function createStore(pool) {
  /** @type {{ at: number, set: Set<string> } | null} */
  let tzCache = null;

  return {
    pool,

    async timezones() {
      if (tzCache && Date.now() - tzCache.at < 3_600_000) return tzCache.set;
      const { rows } = await pool.query('SELECT name FROM utt.allowed_timezones');
      tzCache = { at: Date.now(), set: new Set(rows.map((r) => r.name)) };
      return tzCache.set;
    },

    async now() {
      const { rows } = await pool.query('SELECT utt.app_now() AS now');
      return /** @type {Date} */ (rows[0].now);
    },

    /**
     * Creates the tree and the owner's first session in one transaction.
     * Retries on the (astronomically rare) slug collision.
     * @param {Record<string, any>} v validated tree fields
     * @param {{ keyHash: Buffer, tokenHash: Buffer, sessionExpiresAt: Date, newSlug: () => string }} cred
     */
    async createTree(v, cred) {
      for (let attempt = 0; attempt < 5; attempt++) {
        const slug = cred.newSlug();
        try {
          return await withTransaction(pool, async (c) => {
            const { rows } = await c.query(
              `INSERT INTO utt.trees (slug, display_name, greeting, theme, background, lights, ornaments,
                                      topper, snow, gift_decor, owner_key_hash, owner_timezone)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
               RETURNING id, slug, reveal_at`,
              [slug, v.display_name, v.greeting, v.theme, v.background, v.lights, v.ornaments, v.topper, v.snow,
                v.gift_decor, cred.keyHash, v.timezone],
            );
            await c.query('INSERT INTO utt.owner_sessions (tree_id, token_hash, expires_at) VALUES ($1, $2, $3)', [
              rows[0].id, cred.tokenHash, cred.sessionExpiresAt,
            ]);
            return /** @type {{ id: string, slug: string, reveal_at: Date }} */ (rows[0]);
          });
        } catch (err) {
          if (/** @type {any} */ (err).code === '23505' && /** @type {any} */ (err).constraint === 'trees_slug_key') continue;
          throw err;
        }
      }
      throw new Error('could not allocate a unique slug');
    },

    /** Public tree data only, with the gift count and the database clock. @param {string} slug */
    async publicTree(slug) {
      const { rows } = await pool.query(
        `SELECT ${PUBLIC_TREE_COLUMNS},
                (SELECT count(*) FROM utt.gifts g WHERE g.tree_id = t.id AND g.status = 'ok')::int AS gift_count,
                utt.app_now() AS server_now, utt.reveal_reached(t.reveal_at) AS revealed
         FROM utt.trees t WHERE t.slug = $1`,
        [slug],
      );
      return rows[0] ?? null;
    },

    /** Box designs only: never ids, timestamps, categories or content. @param {string} treeId */
    async giftBoxes(treeId, limit = BOX_LIMIT) {
      const { rows } = await pool.query(
        `SELECT g.shape, g.wrapping_color, g.ribbon, g.pattern
         FROM utt.gifts g WHERE g.tree_id = $1 AND g.status = 'ok'
         ORDER BY g.sort_key, g.id LIMIT $2`,
        [treeId, limit],
      );
      return rows;
    },

    /** @param {string} treeId */
    async ownerTree(treeId) {
      const { rows } = await pool.query(
        `SELECT ${PUBLIC_TREE_COLUMNS}, t.owner_timezone,
                (SELECT count(*) FROM utt.gifts g WHERE g.tree_id = t.id AND g.status = 'ok')::int AS gift_count,
                utt.app_now() AS server_now, utt.reveal_reached(t.reveal_at) AS revealed
         FROM utt.trees t WHERE t.id = $1`,
        [treeId],
      );
      return rows[0] ?? null;
    },

    /**
     * Idempotent insert: a retry with the same key stores nothing new. The
     * request hash lets the caller tell a retry from an edited resubmission.
     * @returns {Promise<'created'|'retry'>}
     */
    async insertGift(/** @type {Record<string, any>} */ g) {
      const { rowCount } = await pool.query(
        `INSERT INTO utt.gifts (id, tree_id, idempotency_key, message_enc, sender_name_enc, is_anonymous,
                                category, shape, wrapping_color, ribbon, pattern, request_hash, abuse_ref)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
         ON CONFLICT (tree_id, idempotency_key) DO NOTHING`,
        [g.id, g.tree_id, g.idempotency_key, g.message_enc, g.sender_name_enc, g.is_anonymous, g.category, g.shape,
          g.wrapping_color, g.ribbon, g.pattern, g.request_hash, g.abuse_ref],
      );
      return rowCount === 1 ? 'created' : 'retry';
    },

    /**
     * The submission already stored under this idempotency key, if any.
     * requestHash is null once the purge has cleared it (after a day).
     * @param {string} treeId @param {string} key
     * @returns {Promise<{ requestHash: Buffer|null }|null>}
     */
    async giftByKey(treeId, key) {
      const { rows } = await pool.query('SELECT request_hash FROM utt.gifts WHERE tree_id = $1 AND idempotency_key = $2', [treeId, key]);
      return rows[0] ? { requestHash: rows[0].request_hash } : null;
    },

    /** @param {string} treeId */
    async giftCount(treeId) {
      const { rows } = await pool.query(`SELECT count(*)::int AS n FROM utt.gifts WHERE tree_id = $1 AND status = 'ok'`, [treeId]);
      return /** @type {number} */ (rows[0].n);
    },

    // ---- owner (every call is keyed by the session token hash) ----
    /** @param {Buffer} tokenHash */
    async ownerSession(tokenHash) {
      const { rows } = await pool.query('SELECT * FROM utt.owner_session($1)', [tokenHash]);
      return rows[0] ?? null;
    },
    /** @param {Buffer} tokenHash @param {Record<string, any>} v */
    async ownerUpdateTree(tokenHash, v) {
      const { rows } = await pool.query(
        'SELECT utt.owner_update_tree($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) AS ok',
        [tokenHash, v.display_name, v.greeting, v.theme, v.background, v.lights, v.ornaments, v.topper, v.snow, v.gift_decor, v.timezone],
      );
      return rows[0].ok === true;
    },
    /** @param {Buffer} tokenHash */
    async ownerConfirmKeySaved(tokenHash) {
      const { rows } = await pool.query('SELECT utt.owner_confirm_key_saved($1) AS ok', [tokenHash]);
      return rows[0].ok === true;
    },
    /** @param {Buffer} tokenHash */
    async ownerSignOut(tokenHash) {
      await pool.query('SELECT utt.owner_sign_out($1)', [tokenHash]);
    },
    /** @param {Buffer} tokenHash */
    async ownerDeleteTree(tokenHash) {
      const { rows } = await pool.query('SELECT utt.owner_delete_tree($1) AS ok', [tokenHash]);
      return rows[0].ok === true;
    },
    /** @param {Buffer} keyHash @param {Buffer} tokenHash @param {Date} expiresAt */
    async ownerRecover(keyHash, tokenHash, expiresAt) {
      const { rows } = await pool.query('SELECT utt.owner_recover($1, $2, $3) AS tree_id', [keyHash, tokenHash, expiresAt]);
      return /** @type {string|null} */ (rows[0].tree_id);
    },

    /** @param {Buffer} tokenHash */
    async ownerSignOutEverywhere(tokenHash) {
      const { rows } = await pool.query('SELECT utt.owner_sign_out_everywhere($1) AS n', [tokenHash]);
      return /** @type {number|null} */ (rows[0].n);
    },
    /** @param {Buffer} tokenHash @param {boolean} paused */
    async ownerSetGiftsPaused(tokenHash, paused) {
      const { rows } = await pool.query('SELECT utt.owner_set_gifts_paused($1, $2) AS ok', [tokenHash, paused]);
      return rows[0].ok === true;
    },
    /**
     * @param {Buffer} tokenHash @param {Buffer} newKeyHash @param {Buffer|null} currentKeyHash
     * @returns {Promise<'ok'|'not_owner'|'wrong_key'>}
     */
    async ownerReplaceKey(tokenHash, newKeyHash, currentKeyHash) {
      const { rows } = await pool.query('SELECT utt.owner_replace_key($1, $2, $3) AS r', [tokenHash, newKeyHash, currentKeyHash]);
      return rows[0].r;
    },
    /** @param {Buffer} tokenHash */
    async ownerEvents(tokenHash, limit = 8) {
      const { rows } = await pool.query('SELECT event, created_at FROM utt.owner_events($1, $2)', [tokenHash, limit]);
      return /** @type {{ event: string, created_at: Date }[]} */ (rows);
    },
    /** Sealed content: rows only after the reveal, only for the session's own tree (Phase 4 renders them). @param {Buffer} tokenHash */
    async ownerOpenGifts(tokenHash, limit = 24, offset = 0) {
      const { rows } = await pool.query('SELECT * FROM utt.owner_open_gifts($1, $2, $3)', [tokenHash, limit, offset]);
      return rows;
    },

    // ---- the reveal (every function checks the session, its own tree and the
    // database clock; nothing is returned before the reveal) ----
    /** @param {Buffer} tokenHash @returns {Promise<{ revealed: boolean, total: number, opened: number }|null>} */
    async ownerGiftSummary(tokenHash) {
      const { rows } = await pool.query('SELECT revealed, total, opened FROM utt.owner_gift_summary($1)', [tokenHash]);
      return rows[0] ?? null;
    },
    /** Wrapping only, and whether each box has been opened. @param {Buffer} tokenHash */
    async ownerGiftBoxes(tokenHash, limit = 24, offset = 0) {
      const { rows } = await pool.query('SELECT id, shape, wrapping_color, ribbon, pattern, opened FROM utt.owner_gift_boxes($1, $2, $3)', [tokenHash, limit, offset]);
      return rows;
    },
    /** One gift; content columns are null until it has been opened. @param {Buffer} tokenHash @param {string} giftId */
    async ownerGift(tokenHash, giftId) {
      const { rows } = await pool.query('SELECT * FROM utt.owner_gift($1, $2)', [tokenHash, giftId]);
      return rows[0] ?? null;
    },
    /** Unwrap (first time only). True when the gift may be read. @param {Buffer} tokenHash @param {string} giftId */
    async ownerOpenGift(tokenHash, giftId) {
      const { rows } = await pool.query('SELECT utt.owner_open_gift($1, $2) AS ok', [tokenHash, giftId]);
      return rows[0].ok === true;
    },
    /** Opened gifts with content, in the order they were opened. @param {Buffer} tokenHash */
    async ownerMemoryBook(tokenHash, limit = 12, offset = 0) {
      const { rows } = await pool.query('SELECT * FROM utt.owner_memory_book($1, $2, $3)', [tokenHash, limit, offset]);
      return rows;
    },
    /** @param {Buffer} tokenHash @param {string} giftId @param {string} reason @param {string|null} note */
    async ownerReportGift(tokenHash, giftId, reason, note) {
      const { rows } = await pool.query('SELECT utt.owner_report_gift($1, $2, $3, $4) AS ok', [tokenHash, giftId, reason, note]);
      return rows[0].ok === true;
    },

    // ---- visitors ----
    /** @param {string} slug @param {string} reason @param {string|null} note @param {Buffer} reporterRef */
    async reportTree(slug, reason, note, reporterRef) {
      const { rows } = await pool.query('SELECT utt.report_tree($1, $2, $3, $4) AS ok', [slug, reason, note, reporterRef]);
      return rows[0].ok === true;
    },
    /** True the first time a solved challenge is presented. @param {string} id @param {Date} expiresAt */
    async useChallenge(id, expiresAt) {
      const { rows } = await pool.query('SELECT utt.use_challenge($1, $2) AS ok', [id, expiresAt]);
      return rows[0].ok === true;
    },

    /**
     * Counts (or peeks at) rate-limit windows in one round trip.
     * @param {{ key: string, window: number, increment: boolean }[]} entries
     * @returns {Promise<{ hits: number, reset_at: Date, now: Date }[]>} one row per entry, in order
     */
    async applyRateLimits(entries) {
      const { rows } = await pool.query(
        'SELECT r.limit_key, r.hits, r.reset_at, utt.app_now() AS now FROM utt.apply_rate_limits($1, $2, $3) r',
        [entries.map((e) => e.key), entries.map((e) => e.window), entries.map((e) => e.increment)],
      );
      return rows;
    },

    // ---- administrators (every call re-checks the admin session in the database) ----
    /** @param {string} username */
    async adminLoginMaterial(username) {
      const { rows } = await pool.query('SELECT * FROM utt.admin_login_material($1)', [username]);
      return rows[0] ?? null;
    },
    /** @param {string} adminId @param {Buffer} tokenHash @param {number} totpStep @param {Date} expiresAt */
    async adminStartSession(adminId, tokenHash, totpStep, expiresAt) {
      const { rows } = await pool.query('SELECT utt.admin_start_session($1, $2, $3, $4) AS ok', [adminId, tokenHash, totpStep, expiresAt]);
      return rows[0].ok === true;
    },
    /** @param {string} adminId */
    async adminLogFailure(adminId) {
      await pool.query('SELECT utt.admin_log_failure($1)', [adminId]);
    },
    /** @param {Buffer} tokenHash */
    async adminSession(tokenHash) {
      const { rows } = await pool.query('SELECT admin_id, username FROM utt.admin_session($1)', [tokenHash]);
      return rows[0] ?? null;
    },
    /** @param {Buffer} tokenHash */
    async adminSignOut(tokenHash) {
      await pool.query('SELECT utt.admin_sign_out($1)', [tokenHash]);
    },
    /** @param {Buffer} tokenHash */
    async adminQueue(tokenHash) {
      const { rows } = await pool.query('SELECT * FROM utt.admin_queue($1)', [tokenHash]);
      return rows;
    },
    /** @param {Buffer} tokenHash @param {string} slug */
    async adminTreeDetail(tokenHash, slug) {
      const { rows } = await pool.query('SELECT * FROM utt.admin_tree_detail($1, $2)', [tokenHash, slug]);
      return rows[0] ?? null;
    },
    /**
     * Every action but 'review' needs a moderation reason; 'delete' also needs the code typed again.
     * @param {Buffer} tokenHash @param {string} slug @param {string} action @param {string|null} confirm
     * @param {string|null} reason @param {string|null} note
     */
    async adminTreeAction(tokenHash, slug, action, confirm, reason, note) {
      const { rows } = await pool.query('SELECT utt.admin_tree_action($1, $2, $3, $4, $5, $6) AS r', [tokenHash, slug, action, confirm, reason, note]);
      return /** @type {string|null} */ (rows[0].r);
    },
    /** @param {Buffer} tokenHash @param {string} reportId */
    async adminReportedGift(tokenHash, reportId) {
      const { rows } = await pool.query('SELECT * FROM utt.admin_reported_gift($1, $2)', [tokenHash, reportId]);
      return rows[0] ?? null;
    },
    /** @param {Buffer} tokenHash @param {string} reportId @param {string} action @param {string|null} reason @param {string|null} note */
    async adminGiftAction(tokenHash, reportId, action, reason, note) {
      const { rows } = await pool.query('SELECT utt.admin_gift_action($1, $2, $3, $4, $5) AS r', [tokenHash, reportId, action, reason, note]);
      return /** @type {string|null} */ (rows[0].r);
    },
    /** A gift report's facts and history, never its message (works for closed reports too). @param {Buffer} tokenHash @param {string} reportId */
    async adminGiftReport(tokenHash, reportId) {
      const { rows } = await pool.query('SELECT * FROM utt.admin_gift_report($1, $2)', [tokenHash, reportId]);
      return rows[0] ?? null;
    },
    /** @param {Buffer} tokenHash */
    async adminAuditRecent(tokenHash, limit = 100) {
      const { rows } = await pool.query('SELECT * FROM utt.admin_audit_recent($1, $2)', [tokenHash, limit]);
      return rows;
    },

    /** Live figures, all-time totals and the last 14 days, as numbers only. @param {Buffer} tokenHash */
    async adminOverview(tokenHash) {
      const { rows } = await pool.query('SELECT utt.admin_overview($1) AS o', [tokenHash]);
      return rows[0].o;
    },
    /** @param {Buffer} tokenHash @param {number} limit */
    async adminRecentErrors(tokenHash, limit = 10) {
      const { rows } = await pool.query('SELECT * FROM utt.admin_recent_errors($1, $2)', [tokenHash, limit]);
      return rows;
    },
    /** @param {Buffer} tokenHash @param {string|null} query @param {string} filter @param {number} limit @param {number} offset */
    async adminTrees(tokenHash, query, filter, limit, offset) {
      const { rows } = await pool.query('SELECT * FROM utt.admin_trees($1, $2, $3, $4, $5)', [tokenHash, query, filter, limit, offset]);
      return rows;
    },
    /** @param {Buffer} tokenHash @param {string} kind @param {string} status @param {string} reason @param {number} limit @param {number} offset */
    async adminReports(tokenHash, kind, status, reason, limit, offset) {
      const { rows } = await pool.query('SELECT * FROM utt.admin_reports($1, $2, $3, $4, $5, $6)', [tokenHash, kind, status, reason, limit, offset]);
      return rows;
    },
    /** @param {Buffer} tokenHash @param {string|null} before @param {string|null} action @param {number} limit */
    async adminAuditPage(tokenHash, before, action, limit) {
      const { rows } = await pool.query('SELECT * FROM utt.admin_audit_page($1, $2, $3, $4)', [tokenHash, before, action, limit]);
      return rows;
    },
    /** @param {Buffer} tokenHash @param {boolean} on @param {string|null} message */
    async adminSetMaintenance(tokenHash, on, message) {
      const { rows } = await pool.query('SELECT utt.admin_set_maintenance($1, $2, $3) AS ok', [tokenHash, on, message]);
      return rows[0].ok === true;
    },
    /** Database round trip in milliseconds (shown on the overview). */
    async ping() {
      const start = process.hrtime.bigint();
      await pool.query('SELECT 1');
      return Number(process.hrtime.bigint() - start) / 1e6;
    },

    // ---- operations ----
    /** The maintenance switch as the public may see it. @returns {Promise<{ maintenance: boolean, message: string|null }>} */
    async serviceState() {
      const { rows } = await pool.query('SELECT * FROM utt.service_state()');
      return rows[0] ?? { maintenance: false, message: null };
    },
    /** Adds one to today's count of an app-side event ('gift_rejected' or 'reveal_visit'). @param {'gift_rejected'|'reveal_visit'} name */
    async countEvent(name) {
      await pool.query('SELECT utt.count_event($1)', [name]);
    },
    /** A server error: status, code, route pattern and request id only. @param {{ status: number, code: string, route: string, reqId: string }} e */
    async recordError(e) {
      await pool.query('SELECT utt.record_error($1, $2, $3, $4)', [e.status, e.code, e.route, e.reqId]);
    },

    /** Retention purge in batches, within a time budget. @param {{ budgetMs?: number, batch?: number }} [opts] */
    async purgeExpired(opts) {
      return runPurge((sql, params) => pool.query(sql, params), opts);
    },
  };
}

/** @typedef {ReturnType<typeof createStore>} Store */
