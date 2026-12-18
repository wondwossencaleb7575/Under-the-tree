import { Router } from 'express';
import { adminRoutes } from './admin.js';
import { createRoutes as createTreeRoutes } from './create.js';
import { cronRoutes } from './cron.js';
import { giftRoutes } from './gifts.js';
import { ownerRoutes } from './owner.js';
import { pageRoutes } from './pages.js';
import { publicTreeRoutes } from './public-tree.js';
import { reportRoutes } from './reports.js';
import { revealRoutes } from './reveal.js';

/** @param {{ config: any, store: import('../db/store.js').Store, onMaintenanceChange?: () => void }} deps */
export function createRoutes(deps) {
  const r = Router();
  r.use(pageRoutes(deps));
  r.use(createTreeRoutes(deps));
  r.use(publicTreeRoutes(deps));
  r.use(giftRoutes(deps));
  r.use(ownerRoutes(deps));
  r.use(revealRoutes(deps));
  r.use(reportRoutes(deps));
  r.use(adminRoutes(deps));
  r.use(cronRoutes(deps));
  return r;
}
