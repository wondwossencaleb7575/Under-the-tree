// Opening gifts after the reveal.
//
// Protection is layered: the database returns content only for the caller's
// own valid session, only once the DATABASE clock has reached the tree's
// reveal time (utt.reveal_reached), and only for gifts that are not removed;
// every ciphertext is bound by AES-GCM AAD to its tree and gift, so a row from
// another tree could not decrypt under this owner's tree id even if one were
// ever returned. The client's clock, countdown, query string or page state
// never decide anything.
import { labelOf, CATEGORIES } from './options.js';
import { decryptField, giftAad } from '../security/crypto.js';

/**
 * The one reveal gate for owner pages: who is asking (session checked in the
 * database), whether their tree's reveal has been reached by the database
 * clock, and the counts. Pages use it to choose what to render; the database
 * functions they call enforce the same rule again on their own.
 * @param {import('../db/store.js').Store} store
 * @param {{ tokenHash: Buffer }|null} owner from getOwner(); never from user input
 * @returns {Promise<{ state: 'signed_out' } | { state: 'sealed'|'open', total: number, opened: number }>}
 */
export async function revealGate(store, owner) {
  if (!owner) return { state: 'signed_out' };
  const s = await store.ownerGiftSummary(owner.tokenHash);
  if (!s) return { state: 'signed_out' };
  return { state: s.revealed ? 'open' : 'sealed', total: s.total, opened: s.opened };
}

/**
 * A decrypted gift for display. Anonymous gifts never carry a sender (the
 * database withholds the column too).
 * @param {{ messageKeys: Map<number, Buffer> }} config
 * @param {string} treeId the session's tree, never user input
 * @param {Record<string, any>} g a row from an owner_* function
 */
export function decryptGift(config, treeId, g) {
  const anonymous = g.is_anonymous === true;
  return {
    id: /** @type {string} */ (g.id),
    message: decryptField(config.messageKeys, g.message_enc, giftAad(treeId, g.id, 'message')),
    sender: anonymous || !g.sender_name_enc ? null : decryptField(config.messageKeys, g.sender_name_enc, giftAad(treeId, g.id, 'sender_name')),
    anonymous,
    category: /** @type {string} */ (g.category),
    categoryLabel: labelOf(CATEGORIES, g.category),
    box: { shape: g.shape, wrapping_color: g.wrapping_color, ribbon: g.ribbon, pattern: g.pattern },
    openedAt: g.opened_at ?? null,
  };
}

/**
 * Every gift with content, opened or not (used by tests and exports; the pages
 * use the per-gift functions so that unopened gifts stay wrapped).
 * @param {{ config: { messageKeys: Map<number, Buffer> }, store: import('../db/store.js').Store }} deps
 * @param {{ treeId: string, tokenHash: Buffer }} owner from getOwner(); never from user input
 * @param {{ limit?: number, offset?: number }} [page]
 */
export async function openGiftsForOwner({ config, store }, owner, { limit = 24, offset = 0 } = {}) {
  const rows = await store.ownerOpenGifts(owner.tokenHash, limit, offset);
  return rows.map((g) => decryptGift(config, owner.treeId, g));
}
