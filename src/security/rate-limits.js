// Rate-limit rules. Stored in PostgreSQL so every serverless instance shares
// them. Per-IP limits are generous because many Ethiopian mobile and school
// users share one public IP (carrier-grade NAT, finding UTT-008). Phase 3 adds
// a proof-of-work challenge at soft limits; Phase 2 refuses with 429.

export const RULES = Object.freeze({
  giftPerIp: { limit: 30, window: 600 },
  giftPerIpDay: { limit: 300, window: 86_400 },
  giftPerTree: { limit: 200, window: 600 },
  giftGlobal: { limit: 5000, window: 60 },
  sameMessageEverywhere: { limit: 20, window: 600 },
  createPerIp: { limit: 10, window: 3600 },
  createPerIpDay: { limit: 50, window: 86_400 },
  createGlobal: { limit: 1000, window: 60 },
  recoverPerIp: { limit: 10, window: 900 },
  recoverGlobal: { limit: 2000, window: 3600 },
  ownerWrite: { limit: 60, window: 600 },
  rotateKey: { limit: 5, window: 86_400 },
  missingTreePerIp: { limit: 120, window: 600 },
});

/** @param {keyof typeof RULES} rule @param {string} subject */
export function rl(rule, subject) {
  return { key: `${rule}:${subject}`, ...RULES[rule] };
}
