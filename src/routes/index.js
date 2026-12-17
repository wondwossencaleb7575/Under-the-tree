import { Router } from 'express';
import { createRoutes as createTreeRoutes } from './create.js';
import { giftRoutes } from './gifts.js';
import { ownerRoutes } from './owner.js';
import { pageRoutes } from './pages.js';
import { publicTreeRoutes } from './public-tree.js';

/** @param {{ config: any, store: import('../db/store.js').Store }} deps */
export function createRoutes(deps) {
  const r = Router();
  r.use(pageRoutes(deps));
  r.use(createTreeRoutes(deps));
  r.use(publicTreeRoutes(deps));
  r.use(giftRoutes(deps));
  r.use(ownerRoutes(deps));
  return r;
}
