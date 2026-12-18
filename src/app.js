// Builds the Express app. Middleware order matters for security:
// request context -> headers -> static -> size-limited body parsing ->
// Origin check -> routes -> 404 -> error handler.
import { createHash, randomUUID } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import ejs from 'ejs';
import * as options from './domain/options.js';
import { actionLabel, reasonLabel, statusLabel } from './domain/moderation.js';
import { formatDateTime, plural } from './render/format.js';
import { giftDefs, giftSvg } from './render/gift.js';
import { HERO_TREE, SAMPLE_BOXES } from './render/samples.js';
import { sceneSvg } from './render/scenes.js';
import { treeSvg } from './render/tree.js';
import { AppError, isDatabaseUnavailable, notFound, serviceUnavailable } from './security/errors.js';
import { securityHeaders } from './security/headers.js';
import { clientIp, ipTag } from './security/client-ip.js';
import { isMaintenanceRefusal, maintenanceError, maintenanceGate } from './security/maintenance.js';
import { log, routePattern } from './security/logger.js';
import { originCheck } from './security/session.js';
import { createRoutes } from './routes/index.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const VIEWS_DIR = path.join(ROOT, 'src', 'views');

/** Content hashes for cache-busting static asset URLs. */
function assetVersions() {
  /** @type {Map<string, string>} */
  const map = new Map();
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else map.set(`/${path.relative(PUBLIC_DIR, full).split(path.sep).join('/')}`, createHash('sha256').update(readFileSync(full)).digest('hex').slice(0, 10));
    }
  };
  walk(PUBLIC_DIR);
  return map;
}

/**
 * @param {{ config: ReturnType<typeof import('./config.js').loadConfig>, store: import('./db/store.js').Store }} deps
 */
export function createApp({ config, store }) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', false);
  app.set('etag', false);
  app.engine('ejs', ejs.renderFile);
  app.set('view engine', 'ejs');
  app.set('views', VIEWS_DIR);
  if (config.isProd) app.set('view cache', true);

  const versions = assetVersions();
  Object.assign(app.locals, {
    asset: (/** @type {string} */ p) => `${p}?v=${versions.get(p) ?? 'dev'}`,
    svg: { tree: treeSvg, scene: sceneSvg, gift: giftSvg, giftDefs },
    o: options,
    labelOf: options.labelOf,
    plural,
    formatDateTime,
    /** A timestamp as "2026-12-24 21:00 UTC" (admin pages). @param {unknown} d */
    utc: (d) => {
      const t = d instanceof Date ? d : new Date(String(d));
      return Number.isNaN(t.getTime()) ? '' : `${t.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
    },
    mod: { reasonLabel, statusLabel, actionLabel },
    samples: { boxes: SAMPLE_BOXES, heroTree: HERO_TREE },
    site: {
      name: 'Under the Tree',
      tagline: 'Some gifts are meant to be opened with the heart.',
      origin: config.appOrigin,
      operatorName: config.operatorName,
      contactEmail: config.contactEmail,
    },
  });

  // Request context: id, client IP (kept in memory only), keyed IP tag for logs and limits.
  app.use((req, res, next) => {
    const r = /** @type {any} */ (req);
    r.id = randomUUID();
    r.clientIp = clientIp(req, config.clientIpHeader);
    r.ipTag = ipTag(config.ipHashKey, r.clientIp);
    const start = process.hrtime.bigint();
    res.on('finish', () => {
      log(res.statusCode >= 500 ? 'error' : 'info', {
        event: 'request', reqId: r.id, method: req.method, route: routePattern(req), status: res.statusCode,
        ms: Number((process.hrtime.bigint() - start) / 1_000_000n), ipTag: r.ipTag,
      });
    });
    res.locals.reqId = r.id;
    res.locals.path = req.path;
    next();
  });

  app.use(securityHeaders(config));

  app.use(express.static(PUBLIC_DIR, {
    index: false,
    dotfiles: 'ignore',
    etag: false,
    setHeaders: (res, filePath) => {
      res.setHeader('Cache-Control', filePath.endsWith('robots.txt') ? 'public, max-age=3600' : 'public, max-age=31536000, immutable');
    },
  }));

  app.use(express.urlencoded({ extended: false, limit: '16kb', parameterLimit: 40 }));
  app.use(express.json({ limit: '16kb', strict: true }));
  app.use(originCheck(config));
  const gate = maintenanceGate({ config, store });
  app.use(gate);

  app.use(createRoutes({ config, store, onMaintenanceChange: gate.forget }));

  app.use((_req, _res, next) => next(notFound()));

  // eslint-disable-next-line no-unused-vars
  app.use(async (/** @type {any} */ err, /** @type {import('express').Request} */ req, /** @type {import('express').Response} */ res, /** @type {any} */ _next) => {
    /** @type {AppError} */
    let e;
    if (err instanceof AppError) e = err;
    // maintenance switched on while this request was on its way (P5-05)
    else if (isMaintenanceRefusal(err)) e = maintenanceError();
    else if (err?.type === 'entity.too.large') e = new AppError(413, 'too_large', 'That was too much to fit in one gift. Please shorten it and try again.');
    else if (err?.type === 'entity.parse.failed' || err?.type === 'parameters.too.many') e = new AppError(400, 'bad_request', "We couldn't read that request.");
    // other client errors raised by Express or its parsers (e.g. a malformed
    // %-escape in the URL: P3-10) are the client's mistake, not ours
    else if (Number.isInteger(err?.status) && err.status >= 400 && err.status < 500) e = new AppError(400, 'bad_request', "We couldn't read that request.");
    // the database is down, overloaded or timed out: say so and when to retry (P4-10)
    else if (isDatabaseUnavailable(err)) {
      e = serviceUnavailable();
      log('error', { event: 'database_unavailable', reqId: /** @type {any} */ (req).id, route: routePattern(req), errCode: err?.code ?? 'connection' });
    } else {
      e = new AppError(500, 'server_error', 'Something went wrong on our side. Please try again in a moment.');
      log('error', { event: 'unhandled_error', reqId: /** @type {any} */ (req).id, route: routePattern(req), errName: err?.name, errCode: err?.code });
      // the dashboard's "recent errors" list: status, code, route pattern and
      // request id only (P5-11). Best effort, and never slower than a second.
      await Promise.race([
        store.recordError({ status: 500, code: 'server_error', route: routePattern(req), reqId: /** @type {any} */ (req).id }),
        new Promise((resolve) => { setTimeout(resolve, 1000).unref(); }),
      ]).catch(() => {});
    }
    if (e.retryAfter) res.setHeader('Retry-After', String(e.retryAfter));
    res.setHeader('Cache-Control', 'no-store');
    res.status(e.status);
    const wantsJson = req.path.startsWith('/api/') || req.is('application/json') || (req.headers.accept ?? '').startsWith('application/json');
    if (wantsJson) return res.json({ error: e.code, message: e.publicMessage, requestId: /** @type {any} */ (req).id });
    const title = e.code === 'maintenance' ? 'Back soon' : e.status === 404 ? 'Not found' : e.status === 503 ? 'Back in a moment' : 'Something went wrong';
    return res.render('error', { title, status: e.status, code: e.code, message: e.publicMessage });
  });

  return app;
}
