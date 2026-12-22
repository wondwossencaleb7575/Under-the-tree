// Tree creation: no account. Generates the public slug, the private recovery
// key (shown once, stored only as an HMAC) and the owner session cookie.
import { Router } from 'express';
import QRCode from 'qrcode';
import { BACKGROUNDS, DEFAULT_TREE, GIFT_DECOR, LIGHTS, ORNAMENTS, SNOW, THEMES, TOPPERS, values } from '../domain/options.js';
import { formatDateTime, timezoneGroups } from '../render/format.js';
import { abuseGate, flagSuspect } from '../security/abuse.js';
import { AppError, forbidden } from '../security/errors.js';
import { hashOwnerKey, newRecoveryKey, newSlug } from '../security/crypto.js';
import { privatePage } from '../security/headers.js';
import { log } from '../security/logger.js';
import { checkFormToken, getOwner, issueFormToken, newSession, setSessionCookie } from '../security/session.js';
import { validateTreeInput } from '../validation/fields.js';

export const shareText = "I made a Christmas tree! Leave me a little gift under it. I'll open it on Genna, 7 January. 🎄";

/** @param {string} origin @param {string} slug */
export const treeUrl = (origin, slug) => `${origin}/tree/${slug}`;

/** @param {string} url */
export async function qrSvg(url) {
  return QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#10182B', light: '#F5F3EE' } });
}

/** @param {{ config: any, store: import('../db/store.js').Store }} deps */
export function createRoutes({ config, store }) {
  const r = Router();

  async function renderForm(req, res, { values = { ...DEFAULT_TREE, display_name: '', greeting: '', timezone: '' }, errors = {}, status = 200 } = {}) {
    const zones = timezoneGroups(await store.timezones());
    res.setHeader('Cache-Control', 'no-store');
    res.status(status).render('create', {
      title: 'Create your tree',
      values,
      errors,
      zones,
      formToken: issueFormToken(config, 'create', 'create'),
      powBits: config.powBits,
    });
  }

  r.get('/create', async (req, res) => {
    const owner = await getOwner(req, config, store);
    if (owner) {
      res.setHeader('Cache-Control', 'no-store');
      return res.status(200).render('already', { title: 'You already have a tree', owner });
    }
    return renderForm(req, res);
  });

  r.post('/create', async (req, res) => {
    const body = req.body ?? {};
    const token = checkFormToken(config, body.form_token, { purpose: 'create', scope: 'create', minAgeMs: config.formMinAgeMs });
    if (!token.ok) {
      log('warn', { event: 'form_rejected', reqId: req.id, route: '/create', reason: token.reason, ipTag: req.ipTag });
      if (token.reason === 'invalid' || token.reason === 'missing') {
        await flagSuspect(store, req, `token_${token.reason}`);
        throw forbidden();
      }
      return renderForm(req, res, { values: { ...DEFAULT_TREE, ...pickEcho(body) }, errors: { form: token.reason === 'too_fast' ? 'That was very fast! Please check your choices and press Create again.' : 'This form expired. Please press Create again.' }, status: 400 });
    }
    // Honeypot: real people never see or fill this field.
    if (typeof body.website === 'string' && body.website.trim() !== '') {
      log('warn', { event: 'honeypot', reqId: req.id, route: '/create', ipTag: req.ipTag });
      await flagSuspect(store, req, 'honeypot');
      throw new AppError(400, 'bad_request', "We couldn't create that tree. Please try again.");
    }

    const owner = await getOwner(req, config, store);
    if (owner) {
      res.setHeader('Cache-Control', 'no-store');
      return res.status(409).render('already', { title: 'You already have a tree', owner });
    }

    const v = validateTreeInput(body, { timezones: await store.timezones() });
    if (!v.ok) return renderForm(req, res, { values: { ...DEFAULT_TREE, ...pickEcho(body) }, errors: v.errors, status: 422 });

    const gate = await abuseGate({ config, store }, req, {
      route: '/create',
      token: body.form_token,
      nonce: body.pow,
      checks: [
        { rule: 'createPerIp', subject: req.ipTag },
        { rule: 'createPerIpDay', subject: req.ipTag },
        { rule: 'createGlobal', subject: 'all' },
      ],
    });
    if (!gate.ok) {
      return renderForm(req, res, {
        values: { ...DEFAULT_TREE, ...pickEcho(body) },
        errors: { form: 'Lots of trees are being planted right now. Please keep this page open for a few seconds, then press Create again.' },
        status: 429,
      });
    }

    const key = newRecoveryKey();
    const session = newSession();
    let tree;
    try {
      tree = await store.createTree(v.values, {
        keyHash: hashOwnerKey(config.ownerKeyPepper, key.canonical),
        tokenHash: session.tokenHash,
        sessionExpiresAt: session.expiresAt,
        newSlug,
      });
    } catch (err) {
      if (/** @type {any} */ (err).hint === 'utt:invalid_timezone') {
        return renderForm(req, res, { values: { ...DEFAULT_TREE, ...pickEcho(body) }, errors: { timezone: 'Please choose your timezone from the list.' }, status: 422 });
      }
      throw err;
    }
    setSessionCookie(config, res, session.token, session.expiresAt);
    log('info', { event: 'tree_created', reqId: req.id, ipTag: req.ipTag });

    // The recovery key exists only in this response: it is not stored, not in
    // any URL, and this page is never cached.
    privatePage(res);
    const url = treeUrl(config.appOrigin, tree.slug);
    res.status(201).render('welcome', {
      title: 'Your Christmas tree is ready!',
      tree: { ...v.values, slug: tree.slug, reveal_at: tree.reveal_at },
      recoveryKey: key.display,
      publicUrl: url,
      qr: await qrSvg(url),
      shareText,
      revealText: formatDateTime(tree.reveal_at, v.values.timezone),
      ownerToken: issueFormToken(config, 'owner', tree.id),
      isNewTree: true,
    });
  });

  return r;
}

const ENUMS = { theme: THEMES, background: BACKGROUNDS, lights: LIGHTS, ornaments: ORNAMENTS, topper: TOPPERS, snow: SNOW, gift_decor: GIFT_DECOR };

/**
 * Re-show what the person typed after an error. Free text is escaped by the
 * template; design choices are only echoed when they are real options (the
 * SVG renderers refuse anything else).
 * @param {Record<string, unknown>} body
 */
export function pickEcho(body) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const k of ['display_name', 'greeting', 'timezone']) {
    if (typeof body[k] === 'string') out[k] = body[k].slice(0, 400);
  }
  for (const [k, list] of Object.entries(ENUMS)) {
    if (typeof body[k] === 'string' && values(list).includes(body[k])) out[k] = body[k];
  }
  return out;
}
