// The abuse gate in front of tree creation and gift submission: rate limits
// (soft and hard), the proof-of-work challenge, and bot signals.
import { tooMany } from './errors.js';
import { log } from './logger.js';
import { challengeId, powValid } from './pow.js';
import { applyLimits } from './rate-limits.js';

/** Solutions stay usable as long as the form token they are bound to (2 h). */
const CHALLENGE_TTL_MS = 2 * 3600_000 + 60_000;

/**
 * Records a bot signal from this network (honeypot hit, forged token, wrong or
 * replayed challenge). Three within an hour make the network solve challenges.
 * @param {import('../db/store.js').Store} store @param {any} req @param {string} reason
 */
export async function flagSuspect(store, req, reason) {
  await applyLimits(store, [{ rule: 'suspect', subject: req.ipTag }]);
  log('warn', { event: 'suspicious', reqId: req.id, reason, ipTag: req.ipTag });
}

/**
 * @param {{ config: any, store: import('../db/store.js').Store }} deps
 * @param {any} req
 * @param {{ checks: { rule: import('./rate-limits.js').RuleName, subject: string }[], token: string, nonce: unknown, route: string }} o
 * @returns {Promise<{ ok: true, challenged: boolean } | { ok: false, reason: string }>}
 *   ok: false means a challenge was required and no valid, unused solution came with the request.
 * @throws {import('./errors.js').AppError} 429 when a hard limit is exceeded
 */
export async function abuseGate({ config, store }, req, o) {
  const { refused, soft } = await applyLimits(store, [...o.checks, { rule: 'suspect', subject: req.ipTag, peek: true }]);
  if (refused) {
    log('warn', { event: 'rate_limited', reqId: req.id, route: o.route, limit: refused.rule, ipTag: req.ipTag });
    throw tooMany(refused.retryAfter);
  }
  if (soft.length === 0) return { ok: true, challenged: false };
  if (powValid(o.token, o.nonce, config.powBits)
      && await store.useChallenge(challengeId(o.token), new Date(Date.now() + CHALLENGE_TTL_MS))) {
    log('info', { event: 'challenge_passed', reqId: req.id, route: o.route, limit: soft[0] });
    return { ok: true, challenged: true };
  }
  if (typeof o.nonce === 'string' && o.nonce !== '') await flagSuspect(store, req, 'bad_challenge');
  log('warn', { event: 'challenge_required', reqId: req.id, route: o.route, limit: soft[0], ipTag: req.ipTag });
  return { ok: false, reason: soft[0] };
}

/**
 * Hard limits only (owner actions, recovery, reports, admin): over the limit
 * means 429 with Retry-After.
 * @param {import('../db/store.js').Store} store @param {any} req
 * @param {{ rule: import('./rate-limits.js').RuleName, subject: string, peek?: boolean }[]} checks @param {string} route
 */
export async function enforceLimits(store, req, checks, route) {
  const { refused } = await applyLimits(store, checks);
  if (refused) {
    log('warn', { event: 'rate_limited', reqId: req.id, route, limit: refused.rule, ipTag: req.ipTag });
    throw tooMany(refused.retryAfter);
  }
}
