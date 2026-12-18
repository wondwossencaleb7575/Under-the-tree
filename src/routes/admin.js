// The admin dashboard (Phase 3 console, extended in Phase 5).
//
// Every request re-checks the admin session in the database (utt.admin_check
// inside each function); owner cookies and anything the browser says count for
// nothing. Every write needs a same-origin form token bound to that admin and a
// share of the write budget, and is written to the append-only audit log in the
// same transaction as the change. Lists and the overview show public tree
// fields, states and counts only: a gift's message is shown on exactly one page,
// the review page of a report that is still active, and every such view is
// audited. Nothing identifies an anonymous sender, because nothing that could is
// stored. No admin page shows owner keys or sessions, and no admin action can act
// as an owner.
import { Router } from 'express';
import {
  CLEAR_REASONS, MOD_NOTE_MAX, REPORT_REASONS, REPORT_REASON_VALUES, STATUS_LABELS, ACTION_LABELS,
} from '../domain/moderation.js';
import { enforceLimits } from '../security/abuse.js';
import {
  clearAdminCookie, getAdmin, openTotpSecret, setAdminCookie, newAdminSession, verifyDummy, verifyPassword, verifyTotp,
} from '../security/admin-auth.js';
import { decryptField, giftAad, hmac, SLUG_RE } from '../security/crypto.js';
import { AppError, forbidden } from '../security/errors.js';
import { privatePage } from '../security/headers.js';
import { log } from '../security/logger.js';
import { checkFormToken, issueFormToken } from '../security/session.js';
import { cleanText } from '../validation/fields.js';
import { pageNumber } from './reveal.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const USERNAME_RE = /^[a-z0-9][a-z0-9_.-]{2,31}$/;
const LOGIN_FAILED = 'That sign-in did not work. Check your username, password and code, then try again.';

export const TREES_PER_PAGE = 25;
export const REPORTS_PER_PAGE = 25;
export const AUDIT_PER_PAGE = 50;
const TREE_FILTERS = ['all', 'active', 'hidden', 'paused', 'reported'];
const REPORT_KINDS = ['all', 'tree', 'gift'];
const REPORT_STATUSES = ['active', 'open', 'reviewing', 'actioned', 'dismissed', 'closed', 'all'];

// Which reasons fit which action: acting against content needs the rule it
// broke; dismissing or reversing needs why not. 'review' needs none.
const VIOLATION = new Set(REPORT_REASON_VALUES);
const CLEARING = new Set(CLEAR_REASONS.map((r) => r.value));
/** @type {Record<string, Set<string>|null>} */
const TREE_ACTIONS = {
  review: null, suspend: VIOLATION, pause_gifts: VIOLATION, delete: VIOLATION,
  unsuspend: CLEARING, resume_gifts: CLEARING, dismiss: CLEARING,
};
/** @type {Record<string, Set<string>|null>} */
const GIFT_ACTIONS = { review: null, remove: VIOLATION, restore: CLEARING, dismiss: CLEARING };

const TREE_DONE = /** @type {Record<string, string>} */ ({
  reviewing: 'The reports are now marked "Under review".',
  suspended: 'The tree is hidden. Visitors now see "tree not found".',
  active: 'The tree is visible again.',
  dismissed: 'The reports were dismissed.',
  paused: 'New gifts to this tree are paused. Its owner can see this, and cannot undo it.',
  resumed: 'New gifts to this tree are allowed again.',
});
const GIFT_DONE = /** @type {Record<string, string>} */ ({
  reviewing: 'The report is now marked "Under review".',
  removed_by_admin: 'The gift was removed. Its owner will not see it. You can restore it from this page.',
  ok: 'The gift was restored. Its owner can see it again.',
  dismissed: 'The report was dismissed.',
});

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

/** @param {unknown} v @param {string[]} allowed @param {string} fallback */
const oneOf = (v, allowed, fallback) => (typeof v === 'string' && allowed.includes(v) ? v : fallback);

/**
 * The reason and note sent with a moderation action, checked against the action.
 * @param {Record<string, any>} body @param {Set<string>|null} allowed
 * @returns {{ ok: true, reason: string|null, note: string|null } | { ok: false, error: string }}
 */
export function moderationInput(body, allowed) {
  const rawNote = typeof body?.note === 'string' ? body.note : '';
  const note = cleanText(rawNote, { max: MOD_NOTE_MAX, multiline: true });
  if ('error' in note) return { ok: false, error: `Please keep the note under ${MOD_NOTE_MAX} characters, without unusual characters.` };
  if (allowed === null) return { ok: true, reason: null, note: note.value || null };
  const reason = typeof body?.reason === 'string' && allowed.has(body.reason) ? body.reason : null;
  if (!reason) return { ok: false, error: 'Please choose a reason for this action. It is recorded in the activity log.' };
  return { ok: true, reason, note: note.value || null };
}

/** @param {{ config: any, store: import('../db/store.js').Store, onMaintenanceChange?: () => void }} deps */
export function adminRoutes({ config, store, onMaintenanceChange = () => {} }) {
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

  /** Values every admin page needs. */
  const base = (admin, section) => ({
    admin,
    section,
    formToken: issueFormToken(config, 'admin', admin.adminId),
    labels: { status: STATUS_LABELS, action: ACTION_LABELS },
    reasons: { report: REPORT_REASONS, clear: CLEAR_REASONS },
    noteMax: MOD_NOTE_MAX,
  });

  const renderLogin = (res, { error = null, status = 200 } = {}) => res.status(status).render('admin-login', {
    title: 'Moderator sign-in', error, formToken: issueFormToken(config, 'admin-login', 'login'),
  });

  // ---------------------------------------------------------------- overview
  async function renderOverview(res, admin, { findError = null, status = 200 } = {}) {
    const [overview, queue, recent, errors, dbMs] = await Promise.all([
      store.adminOverview(admin.tokenHash),
      store.adminQueue(admin.tokenHash),
      store.adminAuditPage(admin.tokenHash, null, null, 8),
      store.adminRecentErrors(admin.tokenHash, 10),
      store.ping(),
    ]);
    if (!overview) throw notAdmin();
    return res.status(status).render('admin-overview', {
      ...base(admin, 'overview'),
      title: 'Overview',
      o: overview,
      days: dailyTable(overview.daily, overview.now),
      queue: queue.slice(0, 10),
      queueTotal: queue.length,
      recent,
      errors,
      dbMs: Math.round(dbMs * 10) / 10,
      envMaintenance: config.maintenanceMode,
      findError,
    });
  }

  r.get('/admin', async (req, res) => {
    const admin = await getAdmin(req, config, store);
    if (!admin) return renderLogin(res);
    return renderOverview(res, admin);
  });

  // ---------------------------------------------------------------- sign-in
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

  // ---------------------------------------------------------------- trees
  /** Look up one tree by its code or link (the overview's search box). */
  r.get('/admin/find', async (req, res) => {
    const admin = await adminOrSignIn(req, res);
    if (!admin) return undefined;
    const slug = slugFrom(req.query.tree);
    if (slug) return res.redirect(303, `/admin/trees/${slug}`);
    return renderOverview(res, admin, { findError: 'Paste a tree link or its 12-character code. To search by name, use Trees.', status: 422 });
  });

  r.get('/admin/trees', async (req, res) => {
    const admin = await adminOrSignIn(req, res);
    if (!admin) return undefined;
    const rawQ = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const q = slugFrom(rawQ) ?? rawQ;
    const filter = oneOf(req.query.filter, TREE_FILTERS, 'all');
    const page = pageNumber(req.query.page);
    let error = null;
    let rows = [];
    if (q.length > 60) {
      error = 'Please search with 60 characters or fewer.';
    } else {
      rows = await store.adminTrees(admin.tokenHash, q || null, filter, TREES_PER_PAGE + 1, (page - 1) * TREES_PER_PAGE);
    }
    return res.status(error ? 422 : 200).render('admin-trees', {
      ...base(admin, 'trees'),
      title: 'Trees',
      q: rawQ.slice(0, 300),
      filter,
      filters: TREE_FILTERS,
      trees: rows.slice(0, TREES_PER_PAGE),
      page,
      hasNext: rows.length > TREES_PER_PAGE,
      query: { q: rawQ.slice(0, 60), filter },
      error,
      notice: req.query.n === 'deleted' ? 'The tree and every gift under it were deleted. The activity log keeps a record of it.' : null,
    });
  });

  async function renderTree(res, admin, slug, { notice = null, error = null, status = 200 } = {}) {
    const tree = await store.adminTreeDetail(admin.tokenHash, slug);
    if (!tree) throw notFound();
    return res.status(status).render('admin-tree', {
      ...base(admin, 'trees'),
      title: `${tree.display_name}'s tree`,
      tree,
      publicUrl: `${config.appOrigin}/tree/${tree.slug}`,
      activeReports: tree.reports.filter((x) => x.status === 'open' || x.status === 'reviewing'),
      pendingReports: tree.reports.filter((x) => x.status === 'open').length,
      notice,
      error,
    });
  }

  r.get('/admin/trees/:slug', async (req, res) => {
    const admin = await adminOrSignIn(req, res);
    if (!admin) return undefined;
    const slug = slugFrom(req.params.slug);
    if (!slug) throw notFound();
    return renderTree(res, admin, slug, { notice: TREE_DONE[String(req.query.n ?? '')] ?? null });
  });

  r.post('/admin/trees/:slug/:action', async (req, res) => {
    const admin = await requireAdminWrite(req);
    const slug = slugFrom(req.params.slug);
    const action = String(req.params.action);
    if (!slug || !Object.hasOwn(TREE_ACTIONS, action)) throw notFound();
    const input = moderationInput(req.body, TREE_ACTIONS[action]);
    if (!input.ok) return renderTree(res, admin, slug, { error: input.error, status: 422 });
    const confirm = typeof req.body?.confirm === 'string' ? req.body.confirm.trim().toLowerCase() : null;
    if (action === 'delete' && confirm !== slug) {
      return renderTree(res, admin, slug, { error: 'To delete this tree, type its code exactly as shown.', status: 422 });
    }
    const result = await store.adminTreeAction(admin.tokenHash, slug, action, confirm, input.reason, input.note);
    if (!result) {
      // the tree is gone, or the action no longer applies (e.g. already hidden)
      if (!(await store.adminTreeDetail(admin.tokenHash, slug))) throw notFound();
      return renderTree(res, admin, slug, { error: 'That action does not apply to this tree any more. The page now shows its current state.', status: 409 });
    }
    log('info', { event: 'admin_tree_action', reqId: req.id, reason: action });
    if (result === 'deleted') return res.redirect(303, '/admin/trees?n=deleted');
    return res.redirect(303, `/admin/trees/${slug}?n=${result}`);
  });

  // ---------------------------------------------------------------- reports
  r.get('/admin/reports', async (req, res) => {
    const admin = await adminOrSignIn(req, res);
    if (!admin) return undefined;
    const kind = oneOf(req.query.kind, REPORT_KINDS, 'all');
    const status = oneOf(req.query.status, REPORT_STATUSES, 'active');
    const reason = oneOf(req.query.reason, ['all', ...REPORT_REASON_VALUES], 'all');
    const page = pageNumber(req.query.page);
    const rows = await store.adminReports(admin.tokenHash, kind, status, reason, REPORTS_PER_PAGE + 1, (page - 1) * REPORTS_PER_PAGE);
    return res.render('admin-reports', {
      ...base(admin, 'reports'),
      title: 'Reports',
      kind,
      status,
      reason,
      kinds: REPORT_KINDS,
      statuses: REPORT_STATUSES,
      reports: rows.slice(0, REPORTS_PER_PAGE),
      page,
      hasNext: rows.length > REPORTS_PER_PAGE,
      query: { kind, status, reason },
    });
  });

  /**
   * A gift report. While it is active (pending or under review) the page shows
   * the message, and that view is audited. Once closed it shows the facts and
   * history only, with Restore when the gift was removed (P5-01).
   */
  async function renderGiftReport(req, res, admin, id, { notice = null, error = null, status = 200 } = {}) {
    const report = await store.adminGiftReport(admin.tokenHash, id);
    if (!report) throw notFound();
    let gift = null;
    if (report.status === 'open' || report.status === 'reviewing') {
      const g = await store.adminReportedGift(admin.tokenHash, id);
      if (g) {
        gift = {
          message: decryptField(config.messageKeys, g.message_enc, giftAad(g.tree_id, g.gift_id, 'message')),
          sender: g.is_anonymous || !g.sender_name_enc ? null : decryptField(config.messageKeys, g.sender_name_enc, giftAad(g.tree_id, g.gift_id, 'sender_name')),
          anonymous: g.is_anonymous,
          category: g.category,
        };
        log('info', { event: 'admin_viewed_reported_gift', reqId: req.id });
      }
    }
    return res.status(status).render('admin-gift', {
      ...base(admin, 'reports'),
      title: 'Gift report',
      report,
      gift,
      notice,
      error,
    });
  }

  r.get('/admin/gift-reports/:id', async (req, res) => {
    const admin = await adminOrSignIn(req, res);
    if (!admin) return undefined;
    const id = String(req.params.id);
    if (!UUID_RE.test(id)) throw notFound();
    return renderGiftReport(req, res, admin, id, { notice: GIFT_DONE[String(req.query.n ?? '')] ?? null });
  });

  r.post('/admin/gift-reports/:id/:action', async (req, res) => {
    const admin = await requireAdminWrite(req);
    const id = String(req.params.id);
    const action = String(req.params.action);
    if (!UUID_RE.test(id) || !Object.hasOwn(GIFT_ACTIONS, action)) throw notFound();
    const input = moderationInput(req.body, GIFT_ACTIONS[action]);
    if (!input.ok) return renderGiftReport(req, res, admin, id, { error: input.error, status: 422 });
    const result = await store.adminGiftAction(admin.tokenHash, id, action, input.reason, input.note);
    if (!result) throw new AppError(409, 'not_allowed', 'That action does not apply to this gift any more.');
    log('info', { event: 'admin_gift_action', reqId: req.id, reason: action });
    return res.redirect(303, `/admin/gift-reports/${id}?n=${result}`);
  });

  // ---------------------------------------------------------------- activity log
  r.get('/admin/audit', async (req, res) => {
    const admin = await adminOrSignIn(req, res);
    if (!admin) return undefined;
    const action = oneOf(req.query.action, Object.keys(ACTION_LABELS), '') || null;
    const before = typeof req.query.before === 'string' && /^[1-9][0-9]{0,17}$/.test(req.query.before) ? req.query.before : null;
    const rows = await store.adminAuditPage(admin.tokenHash, before, action, AUDIT_PER_PAGE + 1);
    const shown = rows.slice(0, AUDIT_PER_PAGE);
    return res.render('admin-audit', {
      ...base(admin, 'audit'),
      title: 'Activity log',
      rows: shown,
      action,
      actions: Object.keys(ACTION_LABELS),
      nextBefore: rows.length > AUDIT_PER_PAGE ? String(shown[shown.length - 1].id) : null,
      isFirstPage: before === null,
    });
  });

  // ---------------------------------------------------------------- settings
  async function renderSettings(res, admin, { notice = null, error = null, status = 200 } = {}) {
    const state = await store.serviceState();
    return res.status(status).render('admin-settings', {
      ...base(admin, 'settings'),
      title: 'Settings',
      state,
      envMaintenance: config.maintenanceMode,
      operatorSet: Boolean(config.operatorName && config.contactEmail),
      notice,
      error,
    });
  }

  r.get('/admin/settings', async (req, res) => {
    const admin = await adminOrSignIn(req, res);
    if (!admin) return undefined;
    const notice = { on: 'Maintenance mode is on. The public now sees the maintenance page.', off: 'Maintenance mode is off. The site is open again.' }[String(req.query.n ?? '')] ?? null;
    return renderSettings(res, admin, { notice });
  });

  r.post('/admin/settings/maintenance', async (req, res) => {
    const admin = await requireAdminWrite(req);
    const on = req.body?.maintenance === 'on';
    if (!on && req.body?.maintenance !== 'off') return renderSettings(res, admin, { error: 'Please choose on or off.', status: 422 });
    const msg = cleanText(typeof req.body?.message === 'string' ? req.body.message : '', { max: 200, multiline: false });
    if ('error' in msg) return renderSettings(res, admin, { error: 'Please keep the message under 200 characters, on one line.', status: 422 });
    if (on && req.body?.confirm !== 'yes') {
      return renderSettings(res, admin, { error: 'Tick the box to confirm: maintenance mode stops new trees and gifts for everyone.', status: 422 });
    }
    const ok = await store.adminSetMaintenance(admin.tokenHash, on, on ? (msg.value || null) : null);
    if (!ok) throw notAdmin();
    onMaintenanceChange();
    log('warn', { event: on ? 'maintenance_on' : 'maintenance_off', reqId: req.id });
    return res.redirect(303, `/admin/settings?n=${on ? 'on' : 'off'}`);
  });

  return r;
}

/**
 * The last 14 UTC days as rows of counts, newest first, with every day
 * present (a quiet day shows zeros rather than disappearing).
 * @param {{ day: string, metric: string, count: number }[]} daily @param {string} nowIso
 */
export function dailyTable(daily, nowIso) {
  const today = new Date(String(nowIso).slice(0, 10) + 'T00:00:00Z');
  const rows = [];
  for (let i = 0; i < 14; i += 1) {
    const d = new Date(today.getTime() - i * 86_400_000).toISOString().slice(0, 10);
    /** @type {Record<string, number>} */
    const counts = {};
    for (const m of daily) if (String(m.day).slice(0, 10) === d) counts[m.metric] = Number(m.count);
    rows.push({ day: d, counts });
  }
  return rows;
}
