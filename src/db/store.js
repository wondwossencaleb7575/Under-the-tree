// All SQL lives here. Parameterised queries only; every column list is
// explicit so nothing private can be selected by accident (the database
// would refuse anyway: see db/migrations/0001_init.sql grants).
import { withTransaction } from './pool.js';

const PUBLIC_TREE_COLUMNS = `t.id, t.slug, t.display_name, t.greeting, t.theme, t.background, t.lights,
  t.ornaments, t.topper, t.snow, t.gift_decor, t.reveal_at, t.status`;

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
                utt.app_now() AS server_now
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
                utt.app_now() AS server_now
         FROM utt.trees t WHERE t.id = $1`,
        [treeId],
      );
      return rows[0] ?? null;
    },

    /** @param {string} treeId @param {Buffer} contentHash */
    async recentDuplicate(treeId, contentHash) {
      const { rows } = await pool.query(
        `SELECT 1 FROM utt.gifts g
         WHERE g.tree_id = $1 AND g.content_hash = $2 AND g.created_at > utt.app_now() - interval '24 hours' LIMIT 1`,
        [treeId, contentHash],
      );
      return rows.length > 0;
    },

    /**
     * Idempotent insert: a retry with the same key stores nothing new.
     * @returns {Promise<'created'|'retry'>}
     */
    async insertGift(/** @type {Record<string, any>} */ g) {
      const { rowCount } = await pool.query(
        `INSERT INTO utt.gifts (id, tree_id, idempotency_key, message_enc, sender_name_enc, is_anonymous,
                                category, shape, wrapping_color, ribbon, pattern, content_hash, abuse_ref)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
         ON CONFLICT (tree_id, idempotency_key) DO NOTHING`,
        [g.id, g.tree_id, g.idempotency_key, g.message_enc, g.sender_name_enc, g.is_anonymous, g.category, g.shape,
          g.wrapping_color, g.ribbon, g.pattern, g.content_hash, g.abuse_ref],
      );
      return rowCount === 1 ? 'created' : 'retry';
    },

    /** True when this exact submission (same idempotency key) was already stored. @param {string} treeId @param {string} key */
    async giftKeyUsed(treeId, key) {
      const { rows } = await pool.query('SELECT 1 FROM utt.gifts WHERE tree_id = $1 AND idempotency_key = $2', [treeId, key]);
      return rows.length > 0;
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
    /** @param {Buffer} tokenHash @param {Buffer} newKeyHash */
    async ownerRotateKey(tokenHash, newKeyHash) {
      const { rows } = await pool.query('SELECT utt.owner_rotate_key($1, $2) AS ok', [tokenHash, newKeyHash]);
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

    /**
     * @param {{ key: string, limit: number, window: number }[]} entries
     * @returns {Promise<{ allowed: boolean, retryAfter: number, failedKey: string|null }>}
     */
    async consumeRateLimits(entries) {
      if (entries.length === 0) return { allowed: true, retryAfter: 0, failedKey: null };
      const { rows } = await pool.query(
        `SELECT r.key, r.allowed, r.reset_at, utt.app_now() AS now FROM utt.consume_rate_limits($1, $2, $3) r`,
        [entries.map((e) => e.key), entries.map((e) => e.limit), entries.map((e) => e.window)],
      );
      const failed = rows.find((r) => !r.allowed);
      if (!failed) return { allowed: true, retryAfter: 0, failedKey: null };
      const retryAfter = Math.max(1, Math.ceil((failed.reset_at.getTime() - failed.now.getTime()) / 1000));
      return { allowed: false, retryAfter, failedKey: failed.key };
    },
  };
}

/** @typedef {ReturnType<typeof createStore>} Store */
