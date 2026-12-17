// Leaving a gift. The message and the signed name are encrypted before they
// reach the database and are never sent back to any visitor.
import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { CATEGORIES, COLORS, DEFAULT_GIFT, PATTERNS, RIBBONS, SHAPES, values } from '../domain/options.js';
import { abuseGate, flagSuspect } from '../security/abuse.js';
import { abuseRef } from '../security/client-ip.js';
import { encryptField, giftAad, hmac } from '../security/crypto.js';
import { AppError, forbidden } from '../security/errors.js';
import { log } from '../security/logger.js';
import { checkFormToken, issueFormToken } from '../security/session.js';
import { dedupText, validateGiftInput } from '../validation/fields.js';
import { giftsClosed, loadPublicTree, publicTreeView, treeTiming, wantsJson } from './shared.js';

/** @param {{ config: any, store: import('../db/store.js').Store }} deps */
export function giftRoutes({ config, store }) {
  const r = Router();

  /** @param {any} res @param {Record<string, any>} tree @param {{ values?: Record<string, any>, errors?: Record<string, string>, status?: number }} [o] */
  function renderSendForm(res, tree, { values: v = {}, errors = {}, status = 200 } = {}) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex');
    res.status(status).render('send', {
      title: `Leave a gift for ${tree.display_name}`,
      tree: publicTreeView(tree),
      timing: treeTiming(tree),
      values: { ...DEFAULT_GIFT, sender_mode: '', sender_name: '', message: '', ...v, idempotency_key: v.idempotency_key ?? randomUUID() },
      errors,
      formToken: issueFormToken(config, 'gift', tree.slug),
      powBits: config.powBits,
    });
  }

  r.get('/send/:slug', async (req, res) => {
    const tree = await loadPublicTree(store, req, req.params.slug);
    if (!treeTiming(tree).accepting) return renderClosed(res, tree, 200);
    return renderSendForm(res, tree);
  });

  r.post('/send/:slug', async (req, res) => {
    const body = req.body ?? {};
    const slug = String(req.params.slug);
    const json = wantsJson(req) || req.is('application/json');

    const token = checkFormToken(config, body.form_token, { purpose: 'gift', scope: slug, minAgeMs: config.formMinAgeMs });
    if (!token.ok && (token.reason === 'invalid' || token.reason === 'missing')) {
      log('warn', { event: 'form_rejected', reqId: req.id, route: '/send/:slug', reason: token.reason, ipTag: req.ipTag });
      await flagSuspect(store, req, `token_${token.reason}`);
      throw forbidden();
    }
    if (typeof body.website === 'string' && body.website.trim() !== '') {
      log('warn', { event: 'honeypot', reqId: req.id, route: '/send/:slug', ipTag: req.ipTag });
      await flagSuspect(store, req, 'honeypot');
      throw new AppError(400, 'bad_request', "We couldn't place that gift. Please try again.");
    }

    const tree = await loadPublicTree(store, req, slug);
    const timing = treeTiming(tree);
    if (!timing.accepting) {
      if (json) throw giftsClosed(timing);
      return renderClosed(res, tree, 409);
    }

    const v = validateGiftInput(body);
    const echo = echoGift(body);
    if (!token.ok) {
      // too_fast / expired: keep what they wrote and let them press the button again.
      const msg = token.reason === 'too_fast'
        ? 'That was quick! Please check your gift and press "Place Gift" again.'
        : 'This page was open for a long time. Please press "Place Gift" again.';
      if (json) throw new AppError(400, `form_${token.reason}`, msg);
      return renderSendForm(res, tree, { values: echo, errors: { form: msg }, status: 400 });
    }
    if (!v.ok) {
      if (json) return res.status(422).json({ error: 'invalid', fields: v.errors });
      return renderSendForm(res, tree, { values: echo, errors: v.errors, status: 422 });
    }
    const g = v.values;

    // A double-click or a retried request: the first one already stored it.
    if (await store.giftKeyUsed(tree.id, g.idempotency_key)) return placed(res, json, tree.slug, g, tree.gift_count);

    // Rate limits: hard ones refuse (429); soft ones require the proof-of-work
    // solution the page computed while the sender was writing.
    const textKey = hmac(config.appHmacKey, `utt:msg:v1:${dedupText(g.message)}`).subarray(0, 12).toString('base64url');
    const gate = await abuseGate({ config, store }, req, {
      route: '/send/:slug',
      token: body.form_token,
      nonce: body.pow,
      checks: [
        { rule: 'giftPerIp', subject: req.ipTag },
        { rule: 'giftPerIpDay', subject: req.ipTag },
        { rule: 'giftPerTree', subject: tree.id },
        { rule: 'giftGlobal', subject: 'all' },
        { rule: 'sameMessage', subject: textKey },
      ],
    });
    if (!gate.ok) {
      const msg = 'Lots of gifts are being wrapped right now. Please keep this page open for a few seconds, then press "Place Gift" again.';
      if (json) throw new AppError(429, 'challenge_required', msg);
      return renderSendForm(res, tree, { values: echo, errors: { form: msg }, status: 429 });
    }

    // Duplicate check is scoped to tree + sender network + text, and a hit is
    // answered exactly like a success. Scoping and the identical answer stop
    // anyone from using it to test guesses about what others wrote.
    const contentHash = hmac(config.appHmacKey, `utt:dedup:v1:${tree.id}:${req.ipTag}:${dedupText(g.message)}`);
    if (await store.recentDuplicate(tree.id, contentHash)) {
      log('info', { event: 'gift_duplicate', reqId: req.id, ipTag: req.ipTag });
      return placed(res, json, tree.slug, g, tree.gift_count);
    }

    const id = randomUUID();
    const keyId = config.messageKeyCurrent;
    try {
      const result = await store.insertGift({
        id,
        tree_id: tree.id,
        idempotency_key: g.idempotency_key,
        message_enc: encryptField(config.messageKeys, keyId, g.message, giftAad(tree.id, id, 'message')),
        sender_name_enc: g.is_anonymous ? null : encryptField(config.messageKeys, keyId, g.sender_name, giftAad(tree.id, id, 'sender_name')),
        is_anonymous: g.is_anonymous,
        category: g.category,
        shape: g.shape,
        wrapping_color: g.wrapping_color,
        ribbon: g.ribbon,
        pattern: g.pattern,
        content_hash: contentHash,
        abuse_ref: abuseRef(config.ipHashKey, req.clientIp),
      });
      log('info', { event: result === 'created' ? 'gift_created' : 'gift_retry', reqId: req.id, ipTag: req.ipTag });
      return placed(res, json, tree.slug, g, tree.gift_count + (result === 'created' ? 1 : 0));
    } catch (err) {
      const hint = /** @type {any} */ (err).hint;
      if (hint === 'utt:not_accepting' || hint === 'utt:paused') {
        if (json) throw giftsClosed({ paused: hint === 'utt:paused' });
        return renderClosed(res, { ...tree, gifts_paused: hint === 'utt:paused' }, 409);
      }
      throw err;
    }
  });

  r.get('/send/:slug/placed', async (req, res) => {
    const tree = await loadPublicTree(store, req, req.params.slug);
    const box = parseBox(req.query.box);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex');
    res.render('placed', { title: 'Your gift is under the tree', tree: publicTreeView(tree), box });
  });

  return r;
}

/** @param {any} res @param {Record<string, any>} tree @param {number} status */
function renderClosed(res, tree, status) {
  res.setHeader('Cache-Control', 'no-store');
  res.status(status).render('closed', { title: 'Gifts are closed', tree: publicTreeView(tree), timing: treeTiming(tree) });
}

/** @param {any} res @param {boolean} json @param {string} slug @param {Record<string, any>} g @param {number} giftCount */
function placed(res, json, slug, g, giftCount) {
  const box = `${g.shape}.${g.wrapping_color}.${g.ribbon}.${g.pattern}`;
  if (json) return res.status(201).json({ ok: true, giftCount, next: `/send/${slug}/placed?box=${box}` });
  return res.redirect(303, `/send/${slug}/placed?box=${box}`);
}

/** The box design in the confirmation URL is public information; it is validated like any other input. @param {unknown} q */
export function parseBox(q) {
  if (typeof q !== 'string' || q.length > 60) return null;
  const [shape, color, ribbon, pattern] = q.split('.');
  if (!values(SHAPES).includes(shape) || !values(COLORS).includes(color) || !values(RIBBONS).includes(ribbon) || !values(PATTERNS).includes(pattern)) return null;
  return { shape, color, ribbon, pattern };
}

/** What the sender typed, to show again after an error (escaped by the template, never logged). @param {Record<string, unknown>} body */
function echoGift(body) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const k of ['message', 'sender_mode', 'sender_name', 'category', 'shape', 'wrapping_color', 'ribbon', 'pattern', 'idempotency_key']) {
    if (typeof body[k] === 'string') out[k] = body[k].slice(0, k === 'message' ? 8000 : 200);
  }
  for (const [k, list] of /** @type {const} */ ([['category', CATEGORIES], ['shape', SHAPES], ['wrapping_color', COLORS], ['ribbon', RIBBONS], ['pattern', PATTERNS]])) {
    if (out[k] !== undefined && !values(list).includes(out[k])) delete out[k];
  }
  if (out.sender_mode !== undefined && out.sender_mode !== 'signed' && out.sender_mode !== 'anonymous') delete out.sender_mode;
  if (out.idempotency_key !== undefined && !/^[0-9a-f-]{36}$/.test(out.idempotency_key)) delete out.idempotency_key;
  return out;
}
