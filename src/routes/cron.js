// Scheduled retention purge (Vercel Cron calls it with GET and
// "Authorization: Bearer <CRON_SECRET>"). Without a configured secret the
// route does not exist.
import { createHash, timingSafeEqual } from 'node:crypto';
import { Router } from 'express';
import { AppError, notFound } from '../security/errors.js';
import { log } from '../security/logger.js';

const digest = (/** @type {string} */ s) => createHash('sha256').update(s).digest();

/** Constant-time bearer check (both sides hashed to equal length). @param {unknown} header @param {string} secret */
export function bearerOk(header, secret) {
  if (typeof header !== 'string' || !header.startsWith('Bearer ') || header.length > 300) return false;
  return timingSafeEqual(digest(header.slice(7)), digest(secret));
}

/** @param {{ config: any, store: import('../db/store.js').Store }} deps */
export function cronRoutes({ config, store }) {
  const r = Router();
  r.get('/cron/purge', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    if (!config.cronSecret) throw notFound();
    if (!bearerOk(req.headers.authorization, config.cronSecret)) {
      log('warn', { event: 'cron_refused', reqId: req.id, ipTag: req.ipTag });
      throw new AppError(401, 'unauthorized', 'Not allowed.');
    }
    // Within the platform's function time limit; anything left is picked up by
    // the next scheduled run (or by `npm run purge`, which runs to completion).
    const r = await store.purgeExpired({ budgetMs: 8000 });
    log('info', { event: 'purge_done', reqId: req.id, detail: JSON.stringify({ done: r.done, calls: r.calls, ...r.totals }) });
    res.json({ ok: true, done: r.done, purged: r.totals });
  });
  return r;
}
