// Helpers shared by the public tree, gift and owner routes.
import { SLUG_RE } from '../security/crypto.js';
import { enforceLimits } from '../security/abuse.js';
import { AppError, treeNotFound } from '../security/errors.js';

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
    await enforceLimits(store, req, [{ rule: 'missingTreePerIp', subject: /** @type {any} */ (req).ipTag }], 'tree_lookup');
    throw treeNotFound();
  }
  return tree;
}

/**
 * Shapes the timing facts every tree page needs, from the database clock.
 * @param {{ reveal_at: Date, server_now: Date, status: string, gifts_paused?: boolean, gifts_paused_by_admin?: boolean, revealed?: boolean }} tree
 */
export function treeTiming(tree) {
  // `revealed` comes from utt.reveal_reached() in the same query (the one
  // reveal rule); the comparison is only a fallback for rows built by hand.
  const revealed = typeof tree.revealed === 'boolean' ? tree.revealed : tree.server_now.getTime() >= tree.reveal_at.getTime();
  // paused by the owner, or by the moderators (P5-04); either one closes the door
  const pausedByModerators = tree.gifts_paused_by_admin === true;
  const paused = tree.gifts_paused === true || pausedByModerators;
  return {
    revealed,
    paused,
    pausedByModerators,
    accepting: tree.status === 'active' && !revealed && !paused,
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
    // the owner's own switch (My tree shows it as a toggle)
    gifts_paused: tree.gifts_paused === true,
    // visitors are told only that gifts are paused, never by whom
    paused_by_moderators: tree.gifts_paused_by_admin === true,
  };
}

/** Accept-header JSON detection for the progressive-enhancement fetch paths. @param {import('express').Request} req */
export const wantsJson = (req) => (req.headers.accept ?? '').startsWith('application/json');

/** @param {{ paused?: boolean, pausedByModerators?: boolean, revealed?: boolean }} [timing] */
export const giftsClosed = (timing) => {
  if (timing?.revealed) return new AppError(409, 'not_accepting', 'This tree is no longer accepting gifts. Christmas morning has arrived!');
  if (timing?.pausedByModerators) return new AppError(409, 'paused', "This tree isn't accepting new gifts right now.");
  if (timing?.paused) return new AppError(409, 'paused', "This tree isn't accepting new gifts right now. Its owner has paused them.");
  return new AppError(409, 'not_accepting', 'This tree is no longer accepting gifts. Christmas morning has arrived!');
};
