// Moderation console. Every request re-checks the admin session in the
// database (utt.admin_check), every write needs a same-origin form token bound
// to that admin, and every action is written to the append-only audit log in
// the same transaction as the change. Admins never see who sent an anonymous
// gift (nothing identifying is stored), and can read a gift's message only
// while a report on that gift is open; each such read is audited.
import { Router } from 'express';
import { enforceLimits } from '../security/abuse.js';
import {
  clearAdminCookie, getAdmin, openTotpSecret, setAdminCookie, newAdminSession, verifyDummy, verifyPassword, verifyTotp,
} from '../security/admin-auth.js';
import { decryptField, giftAad, hmac, SLUG_RE } from '../security/crypto.js';
import { AppError, forbidden } from '../security/errors.js';
import { privatePage } from '../security/headers.js';
import { log } from '../security/logger.js';
import { checkFormToken, issueFormToken } from '../security/session.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const USERNAME_RE = /^[a-z0-9][a-z0-9_.-]{2,31}$/;
const TREE_ACTIONS = new Set(['suspend', 'unsuspend', 'dismiss', 'delete']);
const GIFT_ACTIONS = new Set(['remove', 'restore', 'dismiss']);
const LOGIN_FAILED = 'That sign-in did not work. Check your username, password and code, then try again.';

const notAdmin = () => new AppError(401, 'not_admin', 'Please sign in as an administrator.');
const notFound = () => new AppError(404, 'not_found', "We couldn't find that.");

/** Accepts a slug or a full tree link. @param {unknown} q */
export function slugFrom(q) {
  if (typeof q !== 'string' || q.length > 300) return null;
  // the code must stand alone or follow a "/", so a longer string never yields a different tree's code
  const m = /(?:^|\/)([0-9a-z]{12})\/?(?:[?#].*)?$/i.exec(q.trim());
  const s = m ? m[1].toLowerCase() : null;
  return s && SLUG_RE.test(s) ? s : null;
}

/** @param {{ config: any, store: import('../db/store.js').Store }} deps */
export function adminRoutes({ config, store }) {
  const r = Router();

  // Nothing under /admin may be cached or indexed.
  r.use('/admin', (_req, res, next) => {
    privatePage(res);
    next();
  });

  /** For GET pages: the admin, or a redirect to the sign-in page. */
  async function adminOrSignIn(req, res) {
    const admin = await getAdmin(req, config, store);
    if (!admin) res.redirect(303, '/admin');
    return admin;
  }

  /** Every admin POST: a live admin session, a form token bound to that admin, and a write budget. */
  async function requireAdminWrite(req) {
    const admin = await getAdmin(req, config, store);
    if (!admin) throw notAdmin();
    const token = checkFormToken(config, req.body?.form_token, { purpose: 'admin', scope: admin.adminId, maxAgeMs: 8 * 3600_000 });
    if (!token.ok) {
      log('warn', { event: 'form_rejected', reqId: req.id, route: req.path, reason: token.reason, ipTag: req.ipTag });
      throw forbidden();
    }
    await enforceLimits(store, req, [{ rule: 'adminWrite', subject: admin.adminId }], '/admin');
    return admin;
  }

  const formToken = (admin) => issueFormToken(config, 'admin', admin.adminId);

  const renderLogin = (res, { error = null, status = 200 } = {}) => res.status(status).render('admin-login', {
    title: 'Moderator sign-in', error, formToken: issueFormToken(config, 'admin-login', 'login'),
  });

  r.get('/admin', async (req, res) => {
    const admin = await getAdmin(req, config, store);
    if (!admin) return renderLogin(res);
    const queue = await store.adminQueue(admin.tokenHash);
    const notice = /** @type {Record<string, string>} */ ({
      deleted: 'The tree and its gifts were deleted.',
      removed: 'The gift was removed. Its owner will not see it.',
      restored: 'The gift was restored.',
      dismissed: 'The report was dismissed.',
    })[String(req.query.n ?? '')] ?? null;
    return res.render('admin-queue', { title: 'Moderation', admin, queue, notice, formToken: formToken(admin), findError: null });
  });

  r.post('/admin/login', async (req, res) => {
    const body = req.body ?? {};
    const token = checkFormToken(config, body.form_token, { purpose: 'admin-login', scope: 'login', minAgeMs: 500 });
    if (!token.ok) {
      log('warn', { event: 'form_rejected', reqId: req.id, route: '/admin/login', reason: token.reason, ipTag: req.ipTag });
      if (token.reason === 'invalid' || token.reason === 'missing') throw forbidden();
      return renderLogin(res, { error: 'Please try again.', status: 400 });
    }
    const username = typeof body.username === 'string' ? body.username.trim().toLowerCase() : '';
    const userKey = hmac(config.appHmacKey, `utt:adminuser:v1:${username}`).subarray(0, 16).toString('base64url');
    // counted before anything is checked, so every guess spends budget
    await enforceLimits(store, req, [
      { rule: 'adminLoginPerIp', subject: req.ipTag },
      { rule: 'adminLoginPerUser', subject: userKey },
      { rule: 'adminLoginGlobal', subject: 'all' },
    ], '/admin/login');

    const material = USERNAME_RE.test(username) ? await store.adminLoginMaterial(username) : null;
    if (!material || material.disabled) {
      await verifyDummy(body.password);
      log('warn', { event: 'admin_login_failed', reqId: req.id, ipTag: req.ipTag });
      return renderLogin(res, { error: LOGIN_FAILED, status: 401 });
    }
    const passwordOk = await verifyPassword(body.password, material.password_hash);
    let step = null;
    if (passwordOk) {
      const secret = openTotpSecret(config, material.admin_id, material.totp_secret_enc);
      step = verifyTotp(secret, body.code, Date.now(), Number(material.totp_last_step));
    }
    if (!passwordOk || step === null) {
      await store.adminLogFailure(material.admin_id);
      log('warn', { event: 'admin_login_failed', reqId: req.id, ipTag: req.ipTag });
      return renderLogin(res, { error: LOGIN_FAILED, status: 401 });
    }
    // expiry from the database clock; the database also caps it at 8 hours
    const session = newAdminSession((await store.now()).getTime());
    const started = await store.adminStartSession(material.admin_id, session.tokenHash, step, session.expiresAt);
    if (!started) {
      // the code's time step was already used (replay) or the admin was disabled meanwhile
      await store.adminLogFailure(material.admin_id);
      return renderLogin(res, { error: LOGIN_FAILED, status: 401 });
    }
    setAdminCookie(config, res, session.token);
    log('info', { event: 'admin_login', reqId: req.id, ipTag: req.ipTag });
    return res.redirect(303, '/admin');
  });

  r.post('/admin/sign-out', async (req, res) => {
    const admin = await requireAdminWrite(req);
    await store.adminSignOut(admin.tokenHash);
    clearAdminCookie(config, res);
    return res.redirect(303, '/admin');
  });

  r.get('/admin/find', async (req, res) => {
    const admin = await adminOrSignIn(req, res);
    if (!admin) return undefined;
    const slug = slugFrom(req.query.tree);
    if (slug) return res.redirect(303, `/admin/trees/${slug}`);
    const queue = await store.adminQueue(admin.tokenHash);
    return res.status(422).render('admin-queue', {
      title: 'Moderation', admin, queue, notice: null, formToken: formToken(admin), findError: 'Paste a tree link or its 12-character code.',
    });
  });

  r.get('/admin/trees/:slug', async (req, res) => {
    const admin = await adminOrSignIn(req, res);
    if (!admin) return undefined;
    const slug = slugFrom(req.params.slug);
    const tree = slug ? await store.adminTreeDetail(admin.tokenHash, slug) : null;
    if (!tree) throw notFound();
    return res.render('admin-tree', { title: `Moderate ${tree.display_name}'s tree`, admin, tree, formToken: formToken(admin), error: null, notice: noticeFor(req.query.n) });
  });

  r.post('/admin/trees/:slug/:action', async (req, res) => {
    const admin = await requireAdminWrite(req);
    const slug = slugFrom(req.params.slug);
    const action = String(req.params.action);
    if (!slug || !TREE_ACTIONS.has(action)) throw notFound();
    const confirm = typeof req.body?.confirm === 'string' ? req.body.confirm.trim().toLowerCase() : null;
    if (action === 'delete' && confirm !== slug) {
      const tree = await store.adminTreeDetail(admin.tokenHash, slug);
      if (!tree) throw notFound();
      return res.status(422).render('admin-tree', {
        title: `Moderate ${tree.display_name}'s tree`, admin, tree, formToken: formToken(admin), notice: null,
        error: 'To delete this tree, type its code exactly as shown.',
      });
    }
    const result = await store.adminTreeAction(admin.tokenHash, slug, action, confirm);
    if (!result) throw notFound();
    log('info', { event: 'admin_tree_action', reqId: req.id, reason: action });
    if (result === 'deleted') return res.redirect(303, '/admin?n=deleted');
    return res.redirect(303, `/admin/trees/${slug}?n=${result}`);
  });

  r.get('/admin/gift-reports/:id', async (req, res) => {
    const admin = await adminOrSignIn(req, res);
    if (!admin) return undefined;
    const id = String(req.params.id);
    const g = UUID_RE.test(id) ? await store.adminReportedGift(admin.tokenHash, id) : null;
    if (!g) throw notFound();
    const message = decryptField(config.messageKeys, g.message_enc, giftAad(g.tree_id, g.gift_id, 'message'));
    const sender = g.is_anonymous || !g.sender_name_enc ? null : decryptField(config.messageKeys, g.sender_name_enc, giftAad(g.tree_id, g.gift_id, 'sender_name'));
    return res.render('admin-gift', {
      title: 'Reported gift', admin, reportId: id, formToken: formToken(admin),
      gift: { message, sender, anonymous: g.is_anonymous, category: g.category, status: g.gift_status, treeSlug: g.tree_slug, reason: g.reason, note: g.note, reportedAt: g.reported_at },
    });
  });

  r.post('/admin/gift-reports/:id/:action', async (req, res) => {
    const admin = await requireAdminWrite(req);
    const id = String(req.params.id);
    const action = String(req.params.action);
    if (!UUID_RE.test(id) || !GIFT_ACTIONS.has(action)) throw notFound();
    const result = await store.adminGiftAction(admin.tokenHash, id, action);
    if (!result) throw new AppError(409, 'not_allowed', 'That action does not apply to this gift any more.');
    log('info', { event: 'admin_gift_action', reqId: req.id, reason: action });
    return res.redirect(303, `/admin?n=${action === 'dismiss' ? 'dismissed' : action === 'remove' ? 'removed' : 'restored'}`);
  });

  r.get('/admin/audit', async (req, res) => {
    const admin = await adminOrSignIn(req, res);
    if (!admin) return undefined;
    const rows = await store.adminAuditRecent(admin.tokenHash, 200);
    return res.render('admin-audit', { title: 'Audit log', admin, rows, formToken: formToken(admin) });
  });

  return r;
}

/** @param {unknown} n */
function noticeFor(n) {
  return /** @type {Record<string, string>} */ ({
    suspended: 'The tree is suspended. Visitors now see "tree not found".',
    active: 'The tree is visible again.',
    dismissed: 'The open reports were dismissed.',
  })[String(n ?? '')] ?? null;
}
