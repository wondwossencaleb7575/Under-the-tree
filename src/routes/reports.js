// Reporting a tree. Anyone can report; the page never reveals whether a report
// already existed, and the reporter is stored only as a keyed hash of their
// network (cleared after 30 days by the purge). Gift reports are an owner
// action after the reveal (Phase 4 UI; utt.owner_report_gift is ready).
import { Router } from 'express';
import { enforceLimits, flagSuspect } from '../security/abuse.js';
import { hmac } from '../security/crypto.js';
import { AppError, forbidden } from '../security/errors.js';
import { normalizeIp } from '../security/client-ip.js';
import { privatePage } from '../security/headers.js';
import { log } from '../security/logger.js';
import { checkFormToken, issueFormToken } from '../security/session.js';
import { cleanText } from '../validation/fields.js';
import { loadPublicTree, publicTreeView } from './shared.js';

export const REPORT_REASONS = Object.freeze([
  { value: 'harassment', label: 'Bullying or harassment' },
  { value: 'hate', label: 'Hate or discrimination' },
  { value: 'sexual', label: 'Sexual content' },
  { value: 'threat', label: 'Threats or violence' },
  { value: 'spam', label: 'Spam or a scam' },
  { value: 'self_harm', label: 'Someone may be at risk of harming themselves' },
  { value: 'other', label: 'Something else' },
]);
const REASON_VALUES = new Set(REPORT_REASONS.map((r) => r.value));
export const NOTE_MAX = 500;

/** 32-byte keyed reference to the reporter's network, so one network files one open report per tree. */
export const reporterRef = (key, ip) => hmac(key, `utt:reporter:v1:${normalizeIp(ip)}`);

/** @param {{ config: any, store: import('../db/store.js').Store }} deps */
export function reportRoutes({ config, store }) {
  const r = Router();

  const render = (res, tree, { values = { reason: '', note: '' }, errors = {}, status = 200 } = {}) => {
    privatePage(res);
    res.setHeader('X-Robots-Tag', 'noindex');
    res.status(status).render('report', {
      title: `Report ${tree.display_name}'s tree`,
      tree: publicTreeView(tree),
      reasons: REPORT_REASONS,
      values,
      errors,
      noteMax: NOTE_MAX,
      formToken: issueFormToken(config, 'report', tree.slug),
    });
  };

  r.get('/tree/:slug/report', async (req, res) => {
    const tree = await loadPublicTree(store, req, req.params.slug);
    return render(res, tree);
  });

  r.post('/tree/:slug/report', async (req, res) => {
    const tree = await loadPublicTree(store, req, req.params.slug);
    const body = req.body ?? {};
    const token = checkFormToken(config, body.form_token, { purpose: 'report', scope: tree.slug, minAgeMs: 1000 });
    if (!token.ok) {
      log('warn', { event: 'form_rejected', reqId: req.id, route: '/tree/:slug/report', reason: token.reason, ipTag: req.ipTag });
      if (token.reason === 'invalid' || token.reason === 'missing') {
        await flagSuspect(store, req, `token_${token.reason}`);
        throw forbidden();
      }
      throw new AppError(400, 'stale_form', 'This page was open for a long time. Please go back, reload it and try again.');
    }
    if (typeof body.website === 'string' && body.website !== '') {
      await flagSuspect(store, req, 'honeypot');
      // the same page a real report gets: bots learn nothing
      return thanks(res, tree);
    }
    await enforceLimits(store, req, [{ rule: 'reportPerIp', subject: req.ipTag }], '/tree/:slug/report');

    const reason = typeof body.reason === 'string' && REASON_VALUES.has(body.reason) ? body.reason : null;
    const rawNote = typeof body.note === 'string' ? body.note : '';
    const note = cleanText(rawNote, { max: NOTE_MAX, multiline: true });
    /** @type {Record<string, string>} */
    const errors = {};
    if (!reason) errors.reason = 'Please choose what the problem is.';
    if ('error' in note) errors.note = note.error === 'too_long' ? `Please keep this under ${NOTE_MAX} characters.` : 'Please remove any unusual characters.';
    if (Object.keys(errors).length) {
      const echo = { reason: reason ?? '', note: 'value' in note ? note.value : '' };
      return render(res, tree, { values: echo, errors, status: 422 });
    }
    const noteValue = 'value' in note && note.value !== '' ? note.value : null;
    await store.reportTree(tree.slug, /** @type {string} */ (reason), noteValue, reporterRef(config.ipHashKey, req.clientIp));
    log('info', { event: 'tree_reported', reqId: req.id, reason: /** @type {string} */ (reason) });
    return thanks(res, tree);
  });

  return r;
}

/** One confirmation for new, repeated and honeypot reports alike. */
function thanks(res, tree) {
  privatePage(res);
  res.setHeader('X-Robots-Tag', 'noindex');
  return res.status(200).render('reported', { title: 'Thank you for your report', tree: publicTreeView(tree) });
}
