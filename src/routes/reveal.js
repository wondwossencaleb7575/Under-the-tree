// Christmas morning: the owner opens their gifts (Phase 4).
//
// Every page goes through revealGate(): the session cookie is checked in the
// database, the tree comes from that session (never from the URL), and the
// reveal is decided by the database clock. Each database function repeats
// those checks itself, so a page that skipped the gate would still get
// nothing before the reveal. Content is fetched only for gifts that are being
// shown opened: a wrapped gift's message never leaves the database.
import { Router } from 'express';
import { decryptGift, revealGate } from '../domain/opening.js';
import { enforceLimits } from '../security/abuse.js';
import { AppError, forbidden, notFound } from '../security/errors.js';
import { privatePage } from '../security/headers.js';
import { log } from '../security/logger.js';
import { checkFormToken, getOwner, issueFormToken } from '../security/session.js';
import { cleanText } from '../validation/fields.js';
import { NOTE_MAX, REPORT_REASONS } from './reports.js';
import { publicTreeView, treeTiming } from './shared.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const REASON_VALUES = new Set(REPORT_REASONS.map((r) => r.value));
export const BOXES_PER_PAGE = 24;
export const MEMORIES_PER_PAGE = 12;
const MAX_PAGE = 2000;

const signedOut = () => new AppError(401, 'not_owner', 'You are not signed in as the owner of a tree on this device.');

/** ?page=N, 1-based; anything odd is page 1. @param {unknown} q */
export function pageNumber(q) {
  const n = typeof q === 'string' && /^[1-9][0-9]{0,4}$/.test(q) ? Number(q) : 1;
  return Math.min(n, MAX_PAGE);
}

/** @param {{ config: any, store: import('../db/store.js').Store }} deps */
export function revealRoutes({ config, store }) {
  const r = Router();

  /** The owner and the gate, or a response already sent (signed out / sealed). */
  async function ownerAtReveal(req, res) {
    const owner = await getOwner(req, config, store);
    const gate = await revealGate(store, owner);
    if (gate.state === 'signed_out' || !owner) {
      privatePage(res);
      res.redirect(303, '/my-tree');
      return null;
    }
    const tree = await store.ownerTree(owner.treeId);
    if (!tree) throw signedOut();
    if (gate.state === 'sealed') {
      log('info', { event: 'reveal_denied', reqId: req.id, route: req.route?.path ?? req.path });
      renderSealed(res, tree);
      return null;
    }
    return { owner, gate, tree };
  }

  function renderSealed(res, tree) {
    privatePage(res);
    res.status(403).render('sealed', {
      title: 'Your gifts are still sealed',
      tree: { ...publicTreeView(tree), timezone: tree.owner_timezone },
      timing: treeTiming(tree),
    });
  }

  /** POST guard: session, a form token bound to this tree, and a flood limit. */
  async function ownerPost(req, rules) {
    const owner = await getOwner(req, config, store);
    if (!owner) throw signedOut();
    const token = checkFormToken(config, req.body?.form_token, { purpose: 'open', scope: owner.treeId, minAgeMs: 0, maxAgeMs: 12 * 3600_000 });
    if (!token.ok) {
      log('warn', { event: 'form_rejected', reqId: req.id, route: req.route?.path ?? req.path, reason: token.reason, ipTag: req.ipTag });
      throw forbidden();
    }
    await enforceLimits(store, req, rules(owner), req.route?.path ?? req.path);
    return owner;
  }

  /** After a refused open or report: sealed (403) or not one of theirs (404). */
  async function refused(res, owner) {
    const gate = await revealGate(store, owner);
    if (gate.state === 'sealed') {
      const tree = await store.ownerTree(owner.treeId);
      if (tree) return renderSealed(res, tree);
    }
    throw notFound();
  }

  // ---- the boxes under the tree ----
  r.get('/my-tree/open', async (req, res) => {
    const ctx = await ownerAtReveal(req, res);
    if (!ctx) return;
    const page = pageNumber(req.query.page);
    const pages = Math.max(1, Math.ceil(ctx.gate.total / BOXES_PER_PAGE));
    if (page > pages) throw notFound();
    const boxes = await store.ownerGiftBoxes(ctx.owner.tokenHash, BOXES_PER_PAGE, (page - 1) * BOXES_PER_PAGE);
    // today's aggregate count of visits to the opening page (no tree or owner recorded)
    if (page === 1) await store.countEvent('reveal_visit').catch(() => {});
    privatePage(res);
    res.render('open', {
      title: 'Open your gifts',
      tree: publicTreeView(ctx.tree),
      boxes,
      total: ctx.gate.total,
      opened: ctx.gate.opened,
      page,
      pages,
      perPage: BOXES_PER_PAGE,
    });
  });

  // ---- one gift: wrapped until the owner unwraps it, then readable for good ----
  r.get('/my-tree/open/:id', async (req, res) => {
    const id = String(req.params.id);
    if (!UUID_RE.test(id)) throw notFound();
    const ctx = await ownerAtReveal(req, res);
    if (!ctx) return;
    const g = await store.ownerGift(ctx.owner.tokenHash, id);
    if (!g) throw notFound();
    privatePage(res);
    const opened = g.opened_at !== null;
    res.render('gift', {
      title: opened ? 'A gift for you' : 'A wrapped gift',
      tree: publicTreeView(ctx.tree),
      gift: opened ? decryptGift(config, ctx.owner.treeId, g) : { id: g.id, box: { shape: g.shape, wrapping_color: g.wrapping_color, ribbon: g.ribbon, pattern: g.pattern } },
      opened,
      // cosmetic only: plays the unwrap animation right after the POST
      justOpened: opened && req.query.just === '1',
      reported: g.reported === true,
      reasons: REPORT_REASONS,
      noteMax: NOTE_MAX,
      formToken: issueFormToken(config, 'open', ctx.owner.treeId),
    });
  });

  r.post('/my-tree/open/:id', async (req, res) => {
    const id = String(req.params.id);
    const owner = await ownerPost(req, (o) => [{ rule: 'ownerOpen', subject: o.sessionId }]);
    if (!UUID_RE.test(id)) throw notFound();
    if (await store.ownerOpenGift(owner.tokenHash, id)) {
      log('info', { event: 'gift_opened', reqId: req.id });
      privatePage(res);
      return res.redirect(303, `/my-tree/open/${id}?just=1`);
    }
    return refused(res, owner);
  });

  r.post('/my-tree/open/:id/report', async (req, res) => {
    const id = String(req.params.id);
    const owner = await ownerPost(req, (o) => [
      { rule: 'ownerWrite', subject: o.treeId },
      { rule: 'ownerWriteSession', subject: o.sessionId },
    ]);
    if (!UUID_RE.test(id)) throw notFound();
    const body = req.body ?? {};
    const reason = typeof body.reason === 'string' && REASON_VALUES.has(body.reason) ? body.reason : null;
    const note = cleanText(typeof body.note === 'string' ? body.note : '', { max: NOTE_MAX, multiline: true });
    if (!reason || 'error' in note) {
      throw new AppError(422, 'invalid', !reason ? 'Please choose what the problem is.' : `Please keep the note under ${NOTE_MAX} characters, without unusual characters.`);
    }
    const ok = await store.ownerReportGift(owner.tokenHash, id, reason, note.value === '' ? null : note.value);
    if (!ok) return refused(res, owner);
    log('info', { event: 'gift_reported', reqId: req.id, reason });
    privatePage(res);
    return res.redirect(303, `/my-tree/open/${id}`);
  });

  // ---- the memory book: every opened gift, in the order it was opened ----
  r.get('/my-tree/memories', async (req, res) => {
    const ctx = await ownerAtReveal(req, res);
    if (!ctx) return;
    const page = pageNumber(req.query.page);
    const pages = Math.max(1, Math.ceil(ctx.gate.opened / MEMORIES_PER_PAGE));
    if (page > pages) throw notFound();
    const rows = await store.ownerMemoryBook(ctx.owner.tokenHash, MEMORIES_PER_PAGE, (page - 1) * MEMORIES_PER_PAGE);
    privatePage(res);
    res.render('memories', {
      title: 'Memory book',
      tree: publicTreeView(ctx.tree),
      gifts: rows.map((g) => decryptGift(config, ctx.owner.treeId, g)),
      total: ctx.gate.total,
      opened: ctx.gate.opened,
      page,
      pages,
      startIndex: (page - 1) * MEMORIES_PER_PAGE,
    });
  });

  return r;
}
