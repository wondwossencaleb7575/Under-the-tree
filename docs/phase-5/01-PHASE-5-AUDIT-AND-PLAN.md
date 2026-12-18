# Under the Tree: Phase 5 audit and plan

Written on 17 December 2026, **before any Phase 5 change**. Starting point: branch `phase-4-reveal`, commit `fd4bb54`.

What was checked:
- the Phase 1–4 reports;
- the code: `src/routes/admin.js`, `src/routes/reports.js`, `src/routes/reveal.js`, `src/security/*`, `src/db/store.js`, and every view;
- migrations 0001–0003;
- the existing tests.

The reports were not taken on trust. Each point below was confirmed in the code or the database.

## 1. What already exists and works

Phase 3 built a moderator console. Phase 5 builds on it and does not replace it.

| Area | What exists | Checked in |
|---|---|---|
| **Admin accounts** | Created only by `npm run admin create` as the database owner. Sign-in needs a password (scrypt) **and** an authenticator (TOTP) code. There are no default credentials. | `scripts/admin.js`, `admin_cli_create` |
| **Admin sessions** | One cookie, `__Host-utt_admin`. The database enforces 8 h absolute and 30 min idle limits, and re-checks the session on **every** call (`utt.admin_check`). Owner cookies grant nothing. | `admin-auth.js`, `admin_check`, `security-admin` tests |
| **Admin writes** | Each one needs an `admin` form token bound to that admin, plus a budget of 120 per 10 min. | `requireAdminWrite` |
| **Tree reports** | Anyone can report a tree. One open report per tree per network (a keyed hash of the network, erased after 30 days). Limit: 10 per hour per network. The confirmation is the same whether the report is new or a repeat. | `report_tree`, `reports.js` |
| **Gift reports** | Only the owner can report a gift, and only after opening it. One open report per gift. | `owner_report_gift`, `reveal.js` |
| **Reading a reported gift** | A moderator sees the message **only while a report on it is open**, and every view is written to the audit log in the same database call. An anonymous sender's name is never returned. | `admin_reported_gift` |
| **Moderator actions** | Suspend a tree (hide it), unsuspend it, dismiss its reports, delete it (by re-typing its code). Remove a gift, restore it, dismiss its report. | `admin_tree_action`, `admin_gift_action` |
| **Audit log** | Append-only: the database refuses UPDATE, DELETE and TRUNCATE, even from the table owner. | `audit_append_only` |
| **Removed gifts** | Filtered out of every public query, owner query, count and the memory book (`status = 'ok'`). | `store.js`, migration 0003 |
| **Caching** | Public tree pages are `private, no-cache`. Owner, admin and report pages are `no-store`. | `headers.js`, routes |
| **Logs** | Fields come from an allowlist: no bodies, cookies, keys, messages, names or IPs. | `logger.js` |
| **Database outage** | Returns 503 "Back in a moment" with a request id. | Phase 4 (P4-10) |
| **Owner controls** | Pause or resume new gifts, delete the tree, sign out everywhere, replace the key, open gifts after the reveal, report a gift. | `owner.js`, `reveal.js` |
| **Support pages** | Privacy Policy, Terms and Safety exist. | `views/` |

**Previous phases:** no P0 or high-severity issue is open. Two items from Phases 3–4 still matter for Phase 5:
- R14 / D12: the operator name and contact email are missing. This is a **launch blocker** and needs your input.
- The production backup drill has not been run. It needs a production database, which doesn't exist yet.

## 2. Findings

| # | Sev. | Finding | Evidence |
|---|---|---|---|
| **P5-01** | **High** (moderation) | **A wrongly removed gift can't be restored from the console.** Removing a gift closes its report. The only page with a "Restore" button needs an **open** report, so after a removal it returns 404. Restore works only through a hand-made POST. | `admin_reported_gift` (`rp.status = 'open'`); `admin-gift.ejs` |
| P5-02 | Medium | **No overview or metrics. The queue stops at 200 rows, with no filters and no pages. Trees can be found only by exact code**, not by name. No list of trees. | `admin_queue … LIMIT 200`; `/admin/find` |
| P5-03 | Medium | **Moderation records no reason and no note. There is no "under review" state.** Two requested report categories are missing: personal information, impersonation. | `admin_*_action` signatures; `CHECK (reason IN …)` |
| P5-04 | Medium | **Moderators can't stop new gifts to a tree without hiding it.** The owner's pause is the owner's to undo. | `admin_tree_action` has no pause |
| P5-05 | Medium | **No maintenance mode.** To stop new trees and gifts during an incident or a migration, the site would have to be taken down. | No such setting |
| P5-06 | Medium (accuracy) | **The home page overclaims.** It says "Anonymous means anonymous" and that messages are "only ever shown to the tree's owner". In fact moderators can read reported gifts, and a network code is kept for 30 days. The Privacy Policy says "We don't use analytics", which must change once aggregate counts exist. | `index.ejs`, `privacy.ejs` |
| P5-07 | Low | **No help or contact page.** The operator's details are missing (D12, carried over). | `partials/operator.ejs` |
| P5-08 | Low | **The Safety page doesn't explain reporting fully.** It says nothing about reporting a gift (the owner does it after opening), or what happens after a report. | `safety.ejs` |
| P5-09 | Low | **Senders aren't told enough before placing a gift.** Nothing says that a gift can't be edited or taken back, or *when* the owner can open it. | `send.ejs`, `placed.ejs` |
| P5-10 | Low | **The audit log shows 200 rows**, with no paging and no filter. | `admin_audit_recent` |
| P5-11 | Low | **Server errors (500) exist only in the hosting provider's logs.** The operator has no view of recent failures. | `app.js` error handler |
| P5-12 | Info | **Only the owner can report a gift.** This is by design: before the reveal nobody can read a gift, and afterwards only its owner can. Visitors report trees (name, greeting). This will be documented, not changed. | Architecture |
| P5-13 | Info | **All admins have equal rights.** Acceptable for a small, trusted team whose accounts are created only from the CLI. Roles are P2. | `utt.admins` |

**Technical debt noticed:**
- UTC date formatting is copied into every admin view.
- The admin gift and tree action functions take positional parameters that need new arguments, so they are replaced, not overloaded.

## 3. Plan

Changes are additive. One migration (0004). No existing row is changed except where a new column's default fills it in.

### P0: required for safe operation and launch

| # | Work | Fixes |
|---|---|---|
| 1 | **Report history page.** A report's facts and moderation history, **without** the message, for open and closed reports, with Restore for removed gifts. | P5-01 |
| 2 | **Report statuses.** Pending → Under review → Action taken / Dismissed, with timestamps. A required moderation reason and an optional internal note on every action. Both go in the report and in the audit log. Add the personal information and impersonation categories. Messages stay readable only while a report is *Pending* or *Under review*. | P5-03 |
| 3 | **Admin pause of new gifts on a tree**, separate from the owner's pause. The database enforces it (`gifts_guard`), the owner can't undo it, and it is audited. | P5-04 |
| 4 | **Trees section.** List, search by code, link or display name, filter (active, hidden, paused, reported), paged. Shows creation date, gift count, status, when gifts open, and report count. **No** messages, keys or session data. | P5-02 |
| 5 | **Reports section.** Tree and gift reports with filters (kind, status, category), paged, linking to the review and history pages. | P5-02 |
| 6 | **Accurate public text.** Home page anonymity and visibility claims; Privacy Policy (aggregate counts, error records); Safety page reporting section; a **Help & contact** page. | P5-06, P5-07, P5-08 |
| 7 | **Sender clarity.** Say when the owner can open the gift and that it can't be edited or taken back. | P5-09 |
| 8 | **Tests** for every item above, plus a full regression of Phases 2–4. | — |

### P1: important

| # | Work | Fixes |
|---|---|---|
| 9 | **Overview with real figures.** Trees (total, accepting, hidden, paused), gifts (stored, accepted, rejected attempts, removed, opened), reports by status, the last 14 days, recent moderation, recent errors, and a live database round-trip time. | P5-02 |
| 10 | **Aggregate metrics.** Daily totals per event, no identifiers. Database triggers count trees and gifts created, gifts opened and reports filed. The app counts rejected gift attempts, reveal visits and server errors. | Section 8 of the prompt |
| 11 | **Recent errors list.** Status, error code, route *pattern*, request id and time. No URL, IP, body or message. Kept 30 days. | P5-11 |
| 12 | **Maintenance mode.** An admin toggle (audited) plus a `MAINTENANCE_MODE` environment switch for when the database itself is down. The public sees a 503 page. Admin, cron, health and legal pages keep working. The database refuses new trees and gifts while it is on, so a cached flag can't let one through. Reveal and ownership checks are untouched. | P5-05 |
| 13 | **Activity log** with paging and an action filter. | P5-10 |

### P2: optional, not planned for this phase

| Work | Why not now |
|---|---|
| **Admin roles** (moderator vs admin) | One small, trusted team; CLI-only accounts |
| **Share-click counting** | Needs a client beacon. The QR image is cached by the CDN, so server-side counts would be wrong. |
| **Spam scoring to sort the queue** | Reports are expected to be few. Sorting by age is enough. |
| **Email or push alerts to moderators** | Needs an email provider (a new dependency and cost) |
| **Per-request latency percentiles in the dashboard** | Request time is already in every log line; the dashboard shows database round-trip time |

### What will not change

- **Who can read messages:**
  - the owner, after the reveal;
  - a moderator, only while a report on that gift is active, and audited.

  The new reports and trees pages never show message text.
- **Anonymous senders:** nothing that identifies them is stored with the gift, so no screen can show it.
- **The reveal rule** (`utt.reveal_reached`), ownership checks, rate limits and column grants. Maintenance mode can only *block*: it never opens or exposes anything.
- **No new dependencies.**
