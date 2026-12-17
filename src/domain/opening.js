// Opening gifts after the reveal. Phase 3 ships only this domain function and
// its tests: the deployed routes return no gift messages before Gate B
// (Phase 4 adds the opening experience on top of it).
//
// Protection is layered: the database returns rows only for the caller's own
// valid session and only once the database clock has passed the tree's reveal
// time (utt.owner_open_gifts); every ciphertext is bound by AES-GCM AAD to its
// tree and gift, so a row from another tree could not decrypt under this
// owner's tree id even if one were ever returned.
import { decryptField, giftAad } from '../security/crypto.js';

/**
 * @param {{ config: { messageKeys: Map<number, Buffer> }, store: import('../db/store.js').Store }} deps
 * @param {{ treeId: string, tokenHash: Buffer }} owner from getOwner(); never from user input
 * @param {{ limit?: number, offset?: number }} [page]
 */
export async function openGiftsForOwner({ config, store }, owner, { limit = 24, offset = 0 } = {}) {
  const rows = await store.ownerOpenGifts(owner.tokenHash, limit, offset);
  return rows.map((g) => ({
    id: /** @type {string} */ (g.id),
    message: decryptField(config.messageKeys, g.message_enc, giftAad(owner.treeId, g.id, 'message')),
    // anonymous gifts have no stored sender name at all; the database also withholds it
    sender: g.is_anonymous || !g.sender_name_enc ? null : decryptField(config.messageKeys, g.sender_name_enc, giftAad(owner.treeId, g.id, 'sender_name')),
    anonymous: g.is_anonymous === true,
    category: /** @type {string} */ (g.category),
    box: { shape: g.shape, wrapping_color: g.wrapping_color, ribbon: g.ribbon, pattern: g.pattern },
    openedAt: g.opened_at ?? null,
  }));
}
