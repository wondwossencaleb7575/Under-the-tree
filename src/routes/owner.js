// Owner pages. Authority comes ONLY from the HttpOnly session cookie, checked
// in the database on every request (SECURITY DEFINER functions keyed by the
// token hash). The public tree URL grants nothing.
import { Router } from 'express';
import { BOX_LIMIT } from '../db/store.js';
import { timezoneGroups } from '../render/format.js';
import { AppError, forbidden, tooMany } from '../security/errors.js';
import { hashOwnerKey, newRecoveryKey, normalizeRecoveryKey } from '../security/crypto.js';
import { privatePage } from '../security/headers.js';
import { log } from '../security/logger.js';
import { rl } from '../security/rate-limits.js';
import { checkFormToken, clearSessionCookie, getOwner, issueFormToken, newSession, setSessionCookie } from '../security/session.js';
import { validateTreeInput } from '../validation/fields.js';
import { pickEcho, qrSvg, shareText, treeUrl } from './create.js';
import { publicTreeView, treeTiming, wantsJson } from './shared.js';

const signedOut = () => new AppError(401, 'not_owner', 'You are not signed in as the owner of a tree on this device.');

/** @param {{ config: any, store: import('../db/store.js').Store }} deps */
export function ownerRoutes({ config, store }) {
  const r = Router();

  /** Every owner POST: a session, a same-origin form token bound to that tree, and a write budget. */
  async function requireOwnerWrite(req, purpose = 'owner') {
    const owner = await getOwner(req, config, store);
    if (!owner) throw signedOut();
    const token = checkFormToken(config, req.body?.form_token, { purpose, scope: owner.treeId, minAgeMs: 0, maxAgeMs: 12 * 3600_000 });
    if (!token.ok) {
      log('warn', { event: 'form_rejected', reqId: req.id, route: req.path, reason: token.reason, ipTag: req.ipTag });
      throw forbidden();
    }
    const limits = await store.consumeRateLimits([rl('ownerWrite', owner.treeId)]);
    if (!limits.allowed) throw tooMany(limits.retryAfter);
    return owner;
  }

  async function renderOwnerPage(req, res, owner, { values = null, errors = {}, status = 200, notice = null } = {}) {
    const tree = await store.ownerTree(owner.treeId);
    if (!tree) throw signedOut();
    const [boxes, zones] = await Promise.all([store.giftBoxes(tree.id, BOX_LIMIT), store.timezones()]);
    const timing = treeTiming(tree);
    const publicUrl = treeUrl(config.appOrigin, tree.slug);
    privatePage(res);
    res.status(status).render('my-tree', {
      title: 'My tree',
      tree: { ...publicTreeView(tree), timezone: tree.owner_timezone },
      values: values ?? { ...publicTreeView(tree), greeting: tree.greeting ?? '', timezone: tree.owner_timezone },
      errors,
      notice,
      boxes,
      extraBoxes: Math.max(0, tree.gift_count - boxes.length),
      timing,
      zones: timezoneGroups(zones),
      timezoneLocked: tree.gift_count > 0 || timing.revealed,
      keyConfirmed: owner.keyConfirmed,
      publicUrl,
      qr: await qrSvg(publicUrl),
      shareText,
      formToken: issueFormToken(config, 'owner', owner.treeId),
    });
  }

  r.get('/my-tree', async (req, res) => {
    const owner = await getOwner(req, config, store);
    if (!owner) {
      privatePage(res);
      return res.status(200).render('no-tree', { title: 'My tree' });
    }
    const notice = { saved: 'Your tree has been updated.', keysaved: 'Thank you! Keep that recovery key somewhere safe.', recovered: 'Welcome back! You are signed in to your tree on this device.' }[String(req.query.n ?? '')] ?? null;
    return renderOwnerPage(req, res, owner, { notice });
  });

  r.post('/my-tree/customize', async (req, res) => {
    const owner = await requireOwnerWrite(req);
    const current = await store.ownerTree(owner.treeId);
    if (!current) throw signedOut();
    const body = { ...req.body };
    const locked = current.gift_count > 0 || treeTiming(current).revealed;
    if (locked) body.timezone = current.owner_timezone; // shown read-only; the database also refuses a change
    const v = validateTreeInput(body, { timezones: await store.timezones() });
    if (!v.ok) return renderOwnerPage(req, res, owner, { values: { ...current, ...pickEcho(body) }, errors: v.errors, status: 422 });
    try {
      const ok = await store.ownerUpdateTree(owner.tokenHash, v.values);
      if (!ok) throw signedOut();
    } catch (err) {
      const hint = /** @type {any} */ (err).hint;
      if (hint === 'utt:timezone_locked' || hint === 'utt:invalid_timezone') {
        const msg = hint === 'utt:timezone_locked' ? 'Your timezone can no longer change because gifts have already been placed.' : 'Please choose your timezone from the list.';
        return renderOwnerPage(req, res, owner, { values: { ...current, ...pickEcho(body) }, errors: { timezone: msg }, status: 422 });
      }
      throw err;
    }
    log('info', { event: 'tree_updated', reqId: req.id });
    return res.redirect(303, '/my-tree?n=saved');
  });

  r.post('/my-tree/key-saved', async (req, res) => {
    const owner = await requireOwnerWrite(req);
    await store.ownerConfirmKeySaved(owner.tokenHash);
    if (wantsJson(req)) return res.json({ ok: true });
    return res.redirect(303, '/my-tree?n=keysaved');
  });

  // A new recovery key: the old one stops working and other devices are signed out.
  r.post('/my-tree/recovery-key', async (req, res) => {
    const owner = await requireOwnerWrite(req);
    const limits = await store.consumeRateLimits([rl('rotateKey', owner.treeId)]);
    if (!limits.allowed) throw tooMany(limits.retryAfter);
    const key = newRecoveryKey();
    const ok = await store.ownerRotateKey(owner.tokenHash, hashOwnerKey(config.ownerKeyPepper, key.canonical));
    if (!ok) throw signedOut();
    log('info', { event: 'key_rotated', reqId: req.id });
    privatePage(res);
    return res.status(200).render('key', {
      title: 'Your new recovery key',
      recoveryKey: key.display,
      ownerToken: issueFormToken(config, 'owner', owner.treeId),
    });
  });

  r.post('/my-tree/sign-out', async (req, res) => {
    const owner = await requireOwnerWrite(req);
    await store.ownerSignOut(owner.tokenHash);
    clearSessionCookie(config, res);
    log('info', { event: 'signed_out', reqId: req.id });
    return res.redirect(303, '/');
  });

  r.get('/my-tree/delete', async (req, res) => {
    const owner = await getOwner(req, config, store);
    if (!owner) return res.redirect(303, '/my-tree');
    privatePage(res);
    return res.render('delete', { title: 'Delete my tree', owner, formToken: issueFormToken(config, 'delete', owner.treeId), error: null });
  });

  r.post('/my-tree/delete', async (req, res) => {
    const owner = await requireOwnerWrite(req, 'delete');
    if (req.body?.confirm !== 'delete') {
      privatePage(res);
      return res.status(422).render('delete', {
        title: 'Delete my tree', owner, formToken: issueFormToken(config, 'delete', owner.treeId),
        error: 'Please tick the box to confirm you want to delete your tree and every gift under it.',
      });
    }
    const ok = await store.ownerDeleteTree(owner.tokenHash);
    if (!ok) throw signedOut();
    clearSessionCookie(config, res);
    log('info', { event: 'tree_deleted', reqId: req.id });
    privatePage(res);
    return res.status(200).render('deleted', { title: 'Your tree has been deleted' });
  });

  // ---- recovery: the recovery key restores ownership on a new device ----
  const renderRecover = (res, { error = null, status = 200 } = {}) => {
    privatePage(res);
    res.status(status).render('recover', { title: 'Recover my tree', error, formToken: issueFormToken(config, 'recover', 'recover') });
  };

  r.get('/recover', (_req, res) => renderRecover(res));

  r.post('/recover', async (req, res) => {
    const token = checkFormToken(config, req.body?.form_token, { purpose: 'recover', scope: 'recover', minAgeMs: 1000 });
    if (!token.ok) {
      if (token.reason === 'invalid' || token.reason === 'missing') throw forbidden();
      return renderRecover(res, { error: 'Please try again.', status: 400 });
    }
    const limits = await store.consumeRateLimits([rl('recoverPerIp', req.ipTag), rl('recoverGlobal', 'all')]);
    if (!limits.allowed) {
      log('warn', { event: 'rate_limited', reqId: req.id, route: '/recover', limit: limits.failedKey?.split(':')[0], ipTag: req.ipTag });
      throw tooMany(limits.retryAfter);
    }
    const canonical = normalizeRecoveryKey(req.body?.recovery_key);
    const generic = "That recovery key doesn't match a tree. Check it and try again.";
    if (!canonical) return renderRecover(res, { error: generic, status: 422 });

    const previous = await getOwner(req, config, store);
    const session = newSession();
    const treeId = await store.ownerRecover(hashOwnerKey(config.ownerKeyPepper, canonical), session.tokenHash, session.expiresAt);
    if (!treeId) {
      log('warn', { event: 'recover_failed', reqId: req.id, ipTag: req.ipTag });
      return renderRecover(res, { error: generic, status: 422 });
    }
    if (previous) await store.ownerSignOut(previous.tokenHash);
    setSessionCookie(config, res, session.token, session.expiresAt);
    log('info', { event: 'recovered', reqId: req.id, ipTag: req.ipTag });
    privatePage(res);
    return res.redirect(303, '/my-tree?n=recovered');
  });

  r.get('/api/me', async (req, res) => {
    const owner = await getOwner(req, config, store);
    privatePage(res);
    res.json({ owner: owner ? { slug: owner.slug, displayName: owner.displayName, keyConfirmed: owner.keyConfirmed } : null });
  });

  return r;
}
