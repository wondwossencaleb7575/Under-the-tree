import { Router } from 'express';
import { countdownParts } from './shared.js';

const CHRISTMAS_UTC = new Date('2026-12-25T00:00:00Z');

/** @param {{ config: any, store: import('../db/store.js').Store }} deps */
export function pageRoutes({ store }) {
  const r = Router();

  r.get('/', async (_req, res) => {
    const now = await store.now().catch(() => new Date());
    res.setHeader('Cache-Control', 'public, max-age=60, s-maxage=300');
    res.render('index', {
      title: null,
      countdown: {
        revealAtIso: CHRISTMAS_UTC.toISOString(),
        serverNowIso: now.toISOString(),
        remaining: countdownParts(CHRISTMAS_UTC.getTime() - now.getTime()),
        label: 'Christmas Day is coming',
        localChristmas: true,
      },
    });
  });

  for (const page of ['privacy', 'terms', 'safety', 'help']) {
    r.get(`/${page}`, (_req, res) => {
      res.setHeader('Cache-Control', 'public, max-age=300, s-maxage=3600');
      res.render(page, { title: { privacy: 'Privacy Policy', terms: 'Terms of Service', safety: 'Safety', help: 'Help and contact' }[page] });
    });
  }

  r.get('/how-it-works', (_req, res) => res.redirect(301, '/#how-it-works'));

  r.get('/healthz', async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      await store.now();
      res.json({ ok: true });
    } catch {
      res.status(503).json({ ok: false });
    }
  });

  return r;
}
