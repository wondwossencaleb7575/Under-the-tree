// Helpers shared by the public tree, gift and owner routes.
import { SLUG_RE } from '../security/crypto.js';
import { AppError, tooMany, treeNotFound } from '../security/errors.js';
import { log } from '../security/logger.js';
import { rl } from '../security/rate-limits.js';

/**
 * Loads a public tree by slug. Unknown slugs are rate-limited per IP so the
 * slug space cannot be scanned quickly. Suspended trees look like missing ones.
 * @param {import('../db/store.js').Store} store
 * @param {import('express').Request} req
 * @param {unknown} slug
 */
export async function loadPublicTree(store, req, slug) {
  const s = typeof slug === 'string' ? slug : '';
  const tree = SLUG_RE.test(s) ? await store.publicTree(s) : null;
  if (!tree || tree.status !== 'active') {
    const limits = await store.consumeRateLimits([rl('missingTreePerIp', /** @type {any} */ (req).ipTag)]);
    if (!limits.allowed) {
      log('warn', { event: 'rate_limited', reqId: /** @type {any} */ (req).id, limit: 'missingTreePerIp', ipTag: /** @type {any} */ (req).ipTag });
      throw tooMany(limits.retryAfter);
    }
    throw treeNotFound();
  }
  return tree;
}

/** Shapes the timing facts every tree page needs. @param {{ reveal_at: Date, server_now: Date, status: string }} tree */
export function treeTiming(tree) {
  const revealed = tree.server_now.getTime() >= tree.reveal_at.getTime();
  return {
    revealed,
    accepting: tree.status === 'active' && !revealed,
    revealAtIso: tree.reveal_at.toISOString(),
    serverNowIso: tree.server_now.toISOString(),
    remaining: countdownParts(tree.reveal_at.getTime() - tree.server_now.getTime()),
  };
}

/** @param {number} ms */
export function countdownParts(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  return {
    days: Math.floor(total / 86400),
    hours: Math.floor((total % 86400) / 3600),
    minutes: Math.floor((total % 3600) / 60),
    seconds: total % 60,
  };
}

/** Only the fields a visitor may see. Used for HTML and JSON alike. @param {Record<string, any>} tree */
export function publicTreeView(tree) {
  return {
    slug: tree.slug,
    display_name: tree.display_name,
    greeting: tree.greeting,
    theme: tree.theme,
    background: tree.background,
    lights: tree.lights,
    ornaments: tree.ornaments,
    topper: tree.topper,
    snow: tree.snow,
    gift_decor: tree.gift_decor,
    gift_count: tree.gift_count,
    reveal_at: tree.reveal_at,
  };
}

/** Accept-header JSON detection for the progressive-enhancement fetch paths. @param {import('express').Request} req */
export const wantsJson = (req) => (req.headers.accept ?? '').startsWith('application/json');

export const giftsClosed = () =>
  new AppError(409, 'not_accepting', 'This tree is no longer accepting gifts. Christmas morning has arrived!');
