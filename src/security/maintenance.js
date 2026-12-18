// Maintenance mode (P5-05). While it is on, the public sees a short "back
// soon" page (503 with Retry-After) instead of any tree, gift or owner page.
// Moderators keep the dashboard; the cron job, the health check and the legal
// and help pages keep working.
//
// Two switches, either one is enough:
//   * MAINTENANCE_MODE=on in the environment, for when the database itself is
//     down or being migrated (needs a redeploy);
//   * the switch on the dashboard's Settings page (utt.settings), read at most
//     every MAINTENANCE_CACHE_MS per instance.
// The database also refuses new trees and gifts while its switch is on
// (utt:maintenance), so a stale cache can't let one through. Maintenance mode
// only ever blocks: it never opens a gift or skips an ownership check.
import { AppError } from './errors.js';
import { log } from './logger.js';

/** Paths that stay available during maintenance. */
const ALWAYS_OPEN = [/^\/admin(\/|$)/, /^\/cron\//, /^\/healthz$/, /^\/(privacy|terms|safety|help)$/];

export const MAINTENANCE_DEFAULT_MESSAGE = 'Under the Tree is having a little maintenance. Every gift is safe and still sealed. Please come back in a few minutes.';

/** @param {string|null} [message] */
export const maintenanceError = (message) => new AppError(503, 'maintenance', message || MAINTENANCE_DEFAULT_MESSAGE, { retryAfter: 300 });

/** A database refusal raised because maintenance mode is on. @param {any} err */
export const isMaintenanceRefusal = (err) => err?.hint === 'utt:maintenance';

/**
 * The middleware has a forget() method: the Settings page calls it after the
 * switch changes, so this instance obeys at once (others within the cache time).
 * @param {{ config: any, store: import('../db/store.js').Store }} deps
 * @returns {import('express').RequestHandler & { forget: () => void }}
 */
export function maintenanceGate({ config, store }) {
  /** @type {{ at: number, state: { maintenance: boolean, message: string|null } } | null} */
  let cached = null;

  async function current() {
    if (config.maintenanceMode) return { maintenance: true, message: null };
    const now = Date.now();
    if (cached && now - cached.at < config.maintenanceCacheMs) return cached.state;
    let state;
    try {
      state = await store.serviceState();
    } catch {
      // Database unreachable: don't guess. The request goes on and fails on its
      // own with the usual 503 if it needs the database.
      state = { maintenance: false, message: null };
    }
    cached = { at: now, state };
    return state;
  }

  /** @type {any} */
  const gate = async (/** @type {any} */ req, /** @type {any} */ res, /** @type {any} */ next) => {
    if (ALWAYS_OPEN.some((re) => re.test(req.path))) return next();
    const state = await current();
    if (!state.maintenance) return next();
    res.locals.maintenance = true;
    log('info', { event: 'maintenance_page', reqId: req.id, method: req.method });
    return next(maintenanceError(state.message));
  };
  gate.forget = () => { cached = null; };
  return gate;
}
