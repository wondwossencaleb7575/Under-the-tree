# Under the Tree: Phase 5 report

## Admin dashboard, moderation, user experience and operational readiness

18 December 2026 · branch `phase-5-admin` (on top of `phase-4-reveal`, `fd4bb54`) · **not pushed, not deployed**

---

## A. Executive summary

Phase 5 started with an audit of Phases 1–4 (code, schema, tests, reports) before any change: [01-PHASE-5-AUDIT-AND-PLAN.md](01-PHASE-5-AUDIT-AND-PLAN.md). The audit found 13 issues (P5-01 to P5-13). The most serious, P5-01 (High), meant a wrongly removed gift could not be restored from the console. All P0 and P1 plan items are built and tested. The P2 items stay unbuilt, as planned.

What a moderator gets now:

- A **dashboard** in five sections: Overview, Trees, Reports, Activity log, Settings. Every number comes from the database. No list page shows message text or owner credentials.
- **Moderation with a record.**
  - Reports move through four statuses: **Pending → Under review → Action taken / Dismissed**.
  - Every action needs a listed reason and takes an optional internal note (300 characters at most). Both are stored on the report and in the append-only audit log, in the same transaction.
  - Two report categories were added: personal information and impersonation.
- **Restore from history (fixes P5-01).** Every gift report keeps a history page after it closes. A removed gift can be restored from there. The message is no longer shown once the report is closed.
- **A moderator pause** on new gifts. It is separate from the owner's own pause: the owner can't lift it, and the database enforces it.
- **Maintenance mode**, switched on either from the dashboard (audited) or by the `MAINTENANCE_MODE` env setting.
  - The public sees a 503 "back very soon" page.
  - The database refuses new trees and gifts.
  - Moderators, the purge job, the health check and the legal and help pages keep working.
  - It only ever blocks: nothing opens early.
- **Privacy-conscious analytics.** Daily totals only: a date, an event name and a number. They are counted by database triggers, so they can't be skipped.
- **Recent server errors** on the dashboard: route pattern and reference number only, kept for 30 days.
- **Honest public text.**
  - The home page no longer says "Anonymous means anonymous".
  - The Privacy Policy no longer says "We don't use analytics".
  - The Safety page explains gift reporting and what each report status means.
  - A new **Help & contact** page.
  - Senders are told that a gift can't be edited or taken back, and when it can be opened.

**Bugs I found and fixed during the phase.** None of these is in any earlier commit; all were introduced and caught within Phase 5:

1. **Gift submissions serialised behind a counter row (would have been a Christmas Eve bottleneck).**
   - The first metrics design added to one row per day and event. That row stayed locked until each transaction committed, so every gift being placed waited for every other.
   - The Phase 4 concurrency test caught it by hanging.
   - Fix: the counts are now append-only rows, so inserts never wait for each other, and the daily purge folds each past day into one row per event.
   - Regression tests: SQL A3 (an open gift transaction doesn't block another gift) and A4 (compaction keeps totals).
2. **Maintenance switch lag on the moderator's own server copy.** After a moderator turned maintenance on, that same copy kept serving the public for up to 10 s from its cache. It now obeys at once; other copies follow within `MAINTENANCE_CACHE_MS`. Covered by an integration test.
3. **Admin Reports and Trees pages scrolled sideways on phones.** Visually hidden labels inside table cells escaped the table's scroll box. Fixed in CSS, and covered by an e2e test at 390 px.
4. **A raw-HTML slot in the new admin action partial.** The existing static template guard caught it. The slot was unused, and is removed.

**Verdict (section H): READY WITH KNOWN LIMITATIONS.** The engineering is done and tested. Launch still needs:
- the operator name and contact email (D12; production refuses to start without them);
- a domain;
- a production backup drill.

---

## B. Audit findings and what happened to each

| # | Sev. | Finding | Status | Where |
|---|---|---|---|---|
| P5-01 | High | Removed gift couldn't be restored from the UI | **Fixed.** History page for every report; Restore while the gift is removed, whatever the report's state | `admin_gift_report`, `admin_gift_action`, `admin-gift.ejs` |
| P5-02 | Medium | No overview; queue capped at 200; find by exact code only | **Fixed.** Overview; Trees (search by code, link or name; filters; 25 a page); Reports (filters; 25 a page) | `admin_overview`, `admin_trees`, `admin_reports` |
| P5-03 | Medium | No reason or note; no "under review"; missing categories | **Fixed.** Four statuses with timestamps; required reason, optional note; personal_info and impersonation added | migration 0004 §1–2 |
| P5-04 | Medium | No moderator pause | **Fixed.** `trees.gifts_paused_by_admin`, enforced in `gifts_guard`; owner sees a notice and can't undo it | 0004 §3 |
| P5-05 | Medium | No maintenance mode | **Fixed.** Env switch plus dashboard switch; database guard | `src/security/maintenance.js`, 0004 §4 |
| P5-06 | Medium | Home page and privacy overclaims | **Fixed** (text below) | `index.ejs`, `privacy.ejs` |
| P5-07 | Low | No help or contact page; operator unknown | **Page added.** Operator details are still **missing** (D12): the page says they will be published before launch | `help.ejs` |
| P5-08 | Low | Safety page lacked gift reporting | **Fixed** | `safety.ejs` |
| P5-09 | Low | Senders not told about editing or timing | **Fixed** | `send.ejs`, `placed.ejs`, `terms.ejs` |
| P5-10 | Low | Audit log: 200 rows, no paging | **Fixed.** 50 a page, keyset paging, action filter | `admin_audit_page` |
| P5-11 | Low | 500s only in platform logs | **Fixed.** `utt.error_events` (pattern and reference only), shown on the overview | `record_error` |
| P5-12 | Info | Only owners report gifts | **By design.** Documented on Safety, Help and the Reports page | — |
| P5-13 | Info | No admin roles | **Not built** (P2). One small trusted team; accounts only from the CLI | — |

---

## C. Admin dashboard and tree management

**Access (unchanged from Phase 3, extended to every new route).**
- Server-side sessions only: CLI-created admins with password and TOTP, 8 h absolute and 30 min idle.
- Every admin database function checks `utt.admin_check(token_hash)`. A visitor or an owner reaches nothing.
- Every POST needs a form token bound to the admin, and counts against the `adminWrite` budget (120 per 10 min).
- Pages are `no-store` and `noindex`.
- Tested: visitor, owner cookie, owner token, forged token and another admin's token, on every new route.

| Section | What it shows | What it never shows |
|---|---|---|
| **Overview** | Trees (total, accepting, hidden, paused by owner or by moderators, opened); gifts (stored, removed, opened); submitted = accepted + refused; reports by status; 14 days of daily totals; the 10 oldest active reports; recent moderation; recent server errors; database round-trip time; maintenance state | Messages, sender names, owner keys, session data |
| **Trees** | Search by code, full link or part of the display name (case-insensitive; `%` and `_` are literal); filters all, active, hidden, paused, reported; 25 a page; code, name, status, gift count, active reports, created, opens | Same |
| **Tree page** | Facts, owner timezone, tree reports with their resolution, gift reports, moderation history. Actions: start review, dismiss reports, hide or make visible, pause or resume new gifts, delete. Delete needs a reason **and** the code typed again | Messages, credentials. There is **no** way to act as the owner |
| **Reports** | Tree and gift reports; filters for kind, status and category; active first, oldest first; links to review and history | Message text (only the owner's short note, truncated) |
| **Activity log** | Every sign-in and action: time, moderator, action, target, reason, note; filter; 50 a page | Message text (tested over every audit row) |
| **Settings** | Maintenance switch, with a confirmation needed to turn it on; whether the operator details are set (yes or no) | Secret values |

Destructive actions ask for confirmation (a browser `confirm` on hide, pause and remove; typing the code to delete). Empty states are written out ("No active reports", "Nothing to show"). Errors re-render the page with the reason (422 or 409).

---

## D. Gift reporting and moderation

**Who reports what.**
- Anyone can report a tree: its name and greeting are public. Limit: `reportPerIp`, 10 an hour.
- A tree's owner can report a gift they have opened, from Christmas Day. Limits: `ownerWrite`, 120 per 10 min per tree, and `ownerWriteSession`, 60 per 10 min.
- **Duplicates:** one active report per gift (`gift_reports_one_active`) and one per tree per network (`tree_reports_one_active`). A repeat report is accepted without adding a row.

**Categories:** spam, harassment, threats or abuse, hate, sexual content, personal information, impersonation, self-harm, other.

**Life of a gift report:**

1. **Pending.** The moderator sees the facts. While the report is active, the review page also shows the message, and every view is audited (`view_reported_gift`).
2. **Under review.** Records who started it and when.
3. Then one of:
   - **Remove** the gift → Action taken. The owner no longer sees it in their list, on its page (404) or in the memory book.
   - **Dismiss** → Dismissed.
4. **Closed.** The history page remains, with no message. **Restore** returns a removed gift to the owner. Every step goes in the history and the audit log.

**Anonymity.**
- No name is stored with an anonymous gift, and no screen shows anything about a sender.
- The review page tells moderators the honest version: "a keyed network code is kept for abuse handling only, and erased 30 days after the gift was placed".
- The word "untraceable" is used only to say anonymity is *not* that (tested).

**No leaks through another route** (tested with a canary message on a reported gift):
- the public tree, the public JSON API, the report lists, the audit log and another owner's session all return none of it;
- admin and private pages are `no-store`.

---

## E. Owner controls, user journeys and support pages

**Owner controls.**
- Unchanged: pause and resume new gifts, sign out everywhere, a new recovery key, delete.
- New: when moderators pause gifts, **My tree** says so plainly and explains that only a moderator can lift it. The activity list shows "New gifts paused / resumed by our moderators".

**Journeys reviewed.**

| Journey | Change |
|---|---|
| Making and sharing a tree | Footer links to Help & contact |
| Leaving a gift | Before placing: "can't be edited or taken back", and when the owner can open it. After placing: what happens next |
| A visitor finds gifts closed | A moderator pause shows a neutral message ("isn't accepting new gifts right now") that doesn't blame the owner. The owner's own pause keeps its message |
| Christmas morning and reporting | Safety and Help explain the gift report link and each status |

**Public text, checked against the implementation.**

- **Home page:**
  - Messages are shown to the owner from Christmas Day. Moderators can read a reported gift while reviewing it, and that is logged.
  - "Send anonymously if you like… not the same as untraceable."
- **Privacy Policy:**
  - New sections "When a tree's owner reports a gift" and "Counts and error records" (what is counted, that nothing links to a person or device, retention).
  - "Who can see what" corrected: the old text said nothing identifying is stored with a gift, but a keyed network code is stored for 30 days.
- **Safety:** gift reporting, the categories, and the four statuses with plain meanings. It also says response time can't be promised on Christmas Day.
- **Terms:** gift reports, moderator actions, "can't be edited or taken back".
- **Help & contact (`/help`):** an FAQ checked against the code, and contact through the operator partial. **No address, email or entity was invented:** with `OPERATOR_NAME` and `CONTACT_EMAIL` unset, the page says they "will be published here before launch". That remains a launch blocker (D12).

---

## F. Analytics, maintenance, errors, logging, backups

**Aggregate analytics (`utt.daily_metrics`).**
- Each row: `id` (its own sequence number, linked to nothing), `day` (UTC), `metric`, `count`.
- Counted:

  | Metric | Counted by |
  |---|---|
  | `tree_created`, `tree_deleted` | database triggers |
  | `gift_accepted` (statement-level, so a same-key retry that inserts nothing isn't counted) | database trigger |
  | `gift_opened` (first unwrap only) | database trigger |
  | `gift_report`, `tree_report` | database triggers |
  | `gift_rejected` (validation, limits, closed trees) | the app |
  | `reveal_visit` (page 1 of the opening page) | the app |
  | `server_error` | the app |

- The app role can call `count_event` for its two events only. It cannot read or write the table.
- Deleted on 31 March 2027.
- No paid service, no client script, no cookie.
- Not measured: page views, shares, devices, locations.

**Maintenance mode** (see A).
- Turning it on needs a ticked confirmation.
- The message is one line, 200 characters at most, audited with the action.
- The `MAINTENANCE_MODE` env switch needs no database.
- Known caveat: pages that a browser or CDN cached *before* maintenance began (`/` for up to 60 s, CDN up to 300 s; legal pages longer) can still be served from that cache. They hold no personal data.

**Errors.**
- Unchanged: a 500 shows a generic message and a reference.
- New: `utt.error_events` stores the status, a code, the **route pattern** (for example `/api/trees/:slug`, never which tree) and the reference. Nothing else.
- At most 300 records per 10 minutes are stored; the count keeps going above that.
- Kept 30 days.
- Tested: an injected exception whose text holds a fake secret. The secret is in neither the response nor the record.

**Logging.**
- The logger's field allowlist is unchanged.
- New events carry only an event name, the request id, the action name or the HTTP method. No message, note, slug or maintenance text is logged.

**Backups.**
- Nothing changed. There is **still no production database**, so no production backup has been configured or tested. Status: **NOT VERIFIED.**
- The Phase 4 runbook applies, plus the new tables:
  - `settings` is restored with the rest;
  - `daily_metrics` and `error_events` hold no personal data.

---

## G. Tests and accessibility (all executed in this session)

| Suite | Result | Evidence |
|---|---|---|
| Baseline before any Phase 5 change (`npm test`) | 247 / 247 pass | [evidence/baseline-before-phase-5.tap](evidence/baseline-before-phase-5.tap) |
| `npm test` after Phase 5 (unit, static, SQL, integration) | **286 / 286 pass**, exit 0 | [evidence/npm-test-after-phase-5.tap](evidence/npm-test-after-phase-5.tap) |
| Chromium e2e (`npm run test:e2e`) | **22 / 22 pass**, exit 0 | [evidence/e2e-chromium-after-phase-5.tap](evidence/e2e-chromium-after-phase-5.tap) |

**New tests (+39 in `npm test`, +2 e2e).**

- **`test/sql/moderation-ops.test.js`, 17 tests, against migration 0004 as `utt_app`:**
  - statuses, duplicates, restore after close, moderator pause;
  - maintenance guards, metrics (A1–A4, including the no-waiting and compaction tests);
  - error records and their cap;
  - the admin lists and the audit page;
  - retention and privileges.
- **`test/integration/admin-dashboard.test.js`, 10 tests:**
  - access control on every new route;
  - overview numbers checked against the database;
  - search, filters, paging and wildcard escaping;
  - the moderator pause, including that the owner can't lift it;
  - the full gift-report journey, run through the real owner form;
  - a leak canary;
  - maintenance mode: public 503, admin and legal pages still work, the database guard, no reveal bypass;
  - error records;
  - honest support text;
  - the `MAINTENANCE_MODE` env switch with an operator configured.
- **`test/unit/contrast.test.js`, 12 tests.** WCAG AA contrast of every text and background token pair, read from the stylesheet. Translucent colours are blended the way the browser draws them.
- **Updated:**
  - Phase 3 admin and API tests for the new signatures (a reason is now required) and the 5 new routes;
  - the migration-count test now counts the files instead of a hard-coded 3.
- **e2e:**
  - every admin page at 390 px and 1280 px, with no sideways scroll, `aria-current` on the nav, and no console errors;
  - a keyboard-only moderation action: Enter opens it, Tab moves in, a reason is chosen, it is submitted;
  - the maintenance page on a phone.

**Accessibility.**
- Admin nav: a list of links with `aria-current="page"`. 44 px targets.
- Tables have captions and `scope` headers, and sit in a labelled, focusable scroll region.
- Actions are `<details>` with a real form: a required reason select, a labelled note, a confirm button.
- Status and error messages use `role="status"` and `role="alert"`.
- The focus ring is gold (3:1 or better, tested).
- The design was not changed beyond the admin pages: the same tokens and components.

**Not done in this phase:**
- Firefox and WebKit e2e (they run in CI only; not run here).
- A screen-reader pass with real assistive technology.
- Performance of the new admin queries at 50,000 trees. Planned for Phase 6.

---

## H. Verdict

### **READY WITH KNOWN LIMITATIONS**

Every P0 and P1 plan item is built. Every finding is fixed or documented. All 286 `npm test` tests and all 22 Chromium e2e tests pass. No earlier security control was weakened. The previously signed Phase 3 and 4 tests still pass, adjusted only where a reason is now required.

It is not "ready for final validation" with no qualifier, because these remain open:

1. **D12, operator name and contact email: launch blocker.** Production refuses to start without them, and the legal, help and safety pages need them.
2. **The domain is still TBD.**
3. **No production backup drill** (NOT VERIFIED), carried over from Phase 4.
4. Admin query performance at scale not yet measured (Phase 6).

---

## I. Remaining issues and next steps

| Severity | Issue | Next step |
|---|---|---|
| Blocker for launch | D12 operator and contact missing | The owner provides them; set `OPERATOR_NAME`, `CONTACT_EMAIL` |
| Blocker for launch | Production backups not configured or tested | Phase 4 runbook drill on the real Supabase project |
| Medium | Maintenance lag: other server copies obey within `MAINTENANCE_CACHE_MS` (10 s); the database guard covers that window; CDN-cached public pages up to 5 min | Documented; acceptable |
| Low | Moderation response time can't be guaranteed on Christmas Day | Said on the Safety page; staff the moderator rota |
| Low | No admin roles (P2) | Only if the team grows |
| Low | Firefox and WebKit e2e not run locally | Run CI before deploying |
| Info | Only owners report gifts | By design |

**Change-management rules followed:**
- one additive migration (0004), and no existing row changed except new defaults;
- no new dependencies or frameworks; no secrets committed;
- the reveal rule, ownership checks, column grants and rate limits are untouched;
- nothing pushed or deployed.

The new admin and maintenance routes are in the endpoint inventory ([docs/phase-3/04-ENDPOINT-INVENTORY.md](../phase-3/04-ENDPOINT-INVENTORY.md), now 48 routes, enforced by a test).
