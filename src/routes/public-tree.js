// The public tree page and its read-only JSON. Visitors only ever receive the
// tree's public fields, a count, and box designs (shape/colour/ribbon/pattern).
// Never: messages, sender names, categories, gift ids or timestamps.
import { Router } from 'express';
import { BOX_LIMIT } from '../db/store.js';
import { getOwner } from '../security/session.js';
import { qrSvg, shareText, treeUrl } from './create.js';
import { loadPublicTree, publicTreeView, treeTiming } from './shared.js';

/** @param {{ config: any, store: import('../db/store.js').Store }} deps */
export function publicTreeRoutes({ config, store }) {
  const r = Router();

  r.get('/tree/:slug', async (req, res) => {
    const tree = await loadPublicTree(store, req, req.params.slug);
    const [boxes, owner] = await Promise.all([store.giftBoxes(tree.id, BOX_LIMIT), getOwner(req, config, store)]);
    res.setHeader('Cache-Control', 'private, no-cache');
    res.setHeader('X-Robots-Tag', 'noindex');
    res.render('tree', {
      title: `${tree.display_name}'s Christmas tree`,
      tree: publicTreeView(tree),
      boxes,
      extraBoxes: Math.max(0, tree.gift_count - boxes.length),
      timing: treeTiming(tree),
      isOwner: owner?.treeId === tree.id,
      publicUrl: treeUrl(config.appOrigin, tree.slug),
      shareText,
      og: {
        title: `${tree.display_name}'s Christmas tree`,
        description: 'Leave a little gift under it. It stays sealed until Genna, 7 January.',
        image: `${config.appOrigin}/img/og-tree.jpg`,
        url: treeUrl(config.appOrigin, tree.slug),
      },
    });
  });

  r.get('/tree/:slug/qr.svg', async (req, res) => {
    const tree = await loadPublicTree(store, req, req.params.slug);
    res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    if (req.query.download === '1') res.setHeader('Content-Disposition', 'attachment; filename="under-the-tree-qr.svg"');
    res.send(await qrSvg(treeUrl(config.appOrigin, tree.slug)));
  });

  r.get('/api/trees/:slug', async (req, res) => {
    const tree = await loadPublicTree(store, req, req.params.slug);
    const boxes = await store.giftBoxes(tree.id, BOX_LIMIT);
    const t = treeTiming(tree);
    const v = publicTreeView(tree);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex');
    res.json({
      tree: {
        slug: v.slug,
        displayName: v.display_name,
        greeting: v.greeting,
        theme: v.theme,
        background: v.background,
        lights: v.lights,
        ornaments: v.ornaments,
        topper: v.topper,
        snow: v.snow,
        giftDecor: v.gift_decor,
      },
      giftCount: v.gift_count,
      boxes: boxes.map((b) => ({ shape: b.shape, color: b.wrapping_color, ribbon: b.ribbon, pattern: b.pattern })),
      revealAt: t.revealAtIso,
      serverNow: t.serverNowIso,
      revealed: t.revealed,
      acceptingGifts: t.accepting,
    });
  });

  return r;
}
