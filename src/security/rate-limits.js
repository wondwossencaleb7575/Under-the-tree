// Rate-limit rules, stored in PostgreSQL so every serverless instance shares
// them. Each rule counts requests in a fixed window and may have:
//   soft: above it, the request must carry a solved proof-of-work challenge
//         (decision D9). People still get through; bots pay for every request.
//   hard: above it, the request is refused with 429 and Retry-After.
// Per-network limits are generous because many Ethiopian mobile and school
// users share one public IP (carrier-grade NAT, finding UTT-008). Gifts per
// tree have NO hard limit: a tree takes unlimited gifts, and a hard per-tree
// limit let a few networks block a tree (finding P3-02).

export const RULES = Object.freeze({
  // gifts
  giftPerIp: { window: 600, soft: 20, hard: 120 },
  giftPerIpDay: { window: 86_400, soft: 100, hard: 600 },
  giftPerTree: { window: 600, soft: 60, hard: null },
  giftGlobal: { window: 60, soft: 3000, hard: 20_000 },
  // the same text on many trees: a spam signal, never a refusal (finding P3-03)
  sameMessage: { window: 600, soft: 5, hard: null },
  // tree creation
  createPerIp: { window: 3600, soft: 5, hard: 30 },
  createPerIpDay: { window: 86_400, soft: 20, hard: 60 },
  createGlobal: { window: 60, soft: 300, hard: 1000 },
  // recovery (160-bit keys cannot be guessed; this stops floods)
  recoverPerIp: { window: 900, soft: null, hard: 10 },
  recoverGlobal: { window: 3600, soft: null, hard: 2000 },
  // reports
  reportPerIp: { window: 3600, soft: null, hard: 10 },
  // owners: per tree and per session
  ownerWrite: { window: 600, soft: null, hard: 120 },
  ownerWriteSession: { window: 600, soft: null, hard: 60 },
  // unwrapping gifts after the reveal: idempotent, so only a flood guard
  ownerOpen: { window: 600, soft: null, hard: 600 },
  rotateKey: { window: 86_400, soft: null, hard: 5 },
  keyCheck: { window: 3600, soft: null, hard: 10 },
  // slug scanning
  missingTreePerIp: { window: 600, soft: null, hard: 120 },
  // administrators
  adminLoginPerIp: { window: 900, soft: null, hard: 5 },
  adminLoginPerUser: { window: 3600, soft: null, hard: 10 },
  adminLoginGlobal: { window: 3600, soft: null, hard: 100 },
  adminWrite: { window: 600, soft: null, hard: 120 },
  // bot signals from one network (honeypot, forged tokens, bad challenges):
  // at 3 within an hour, that network must solve challenges for the rest of it
  suspect: { window: 3600, soft: 3, hard: null },
});

/** @typedef {keyof typeof RULES} RuleName */

/**
 * Counts (or, with peek, only reads) the given rules in one database round trip.
 * @param {import('../db/store.js').Store} store
 * @param {{ rule: RuleName, subject: string, peek?: boolean }[]} checks
 * @returns {Promise<{ refused: null | { rule: RuleName, retryAfter: number }, soft: RuleName[] }>}
 */
export async function applyLimits(store, checks) {
  if (checks.length === 0) return { refused: null, soft: [] };
  const rows = await store.applyRateLimits(checks.map((c) => ({
    key: `${c.rule}:${c.subject}`,
    window: RULES[c.rule].window,
    increment: !c.peek,
  })));
  /** @type {RuleName[]} */
  const soft = [];
  let refused = null;
  checks.forEach((c, i) => {
    const r = RULES[c.rule];
    const hits = rows[i].hits;
    // a peek reads the count before this request: at the limit already means this one would be over it
    if (r.hard !== null && (c.peek ? hits >= r.hard : hits > r.hard) && !refused) {
      refused = { rule: c.rule, retryAfter: Math.max(1, Math.ceil((rows[i].reset_at.getTime() - rows[i].now.getTime()) / 1000)) };
    }
    if (r.soft !== null && (c.peek ? hits >= r.soft : hits > r.soft)) soft.push(c.rule);
  });
  return { refused, soft };
}
