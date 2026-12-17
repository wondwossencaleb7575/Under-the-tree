# Under the Tree: Phase 4 audit (database, gift lifecycle, reveal engine)

17 December 2026 · audited code: commit `91c0532` (Phase 3) on branch `phase-3-security` · written **before** any Phase 4 change

## How the audit was done

**Read:**
- migrations `0001_init.sql` and `0002_security.sql` in full: tables, constraints, indexes, foreign keys, triggers, functions, grants, RLS;
- `src/db/store.js`, the migration runner and the pool settings;
- every route that creates, reads, reports, moderates or deletes data;
- the countdown script;
- the Phase 1, 2 and 3 reports.

**Probed:**
- a throwaway copy of the app and database with a controllable clock (`evidence/audit-probes.txt`);
- volume tests with up to 200,000 gifts as the app role, under the app's real 5-second statement timeout (`evidence/audit-volume.txt`).

**Not touched:** no production system exists.

## Summary

| Severity | Count | IDs |
|---|---|---|
| Critical | 0 | none |
| High | 2 | P4-01, P4-02 |
| Medium | 3 | P4-03, P4-04, P4-05 |
| Low | 9 | P4-06 to P4-14 |
| Informational | 5 | P4-15 to P4-19 |

**No sealed message is reachable before the reveal, and no owner can reach another tree's gifts.** Phase 3 tested these again, and nothing here changes them.

The two high findings are about **data reliability**:

- **P4-01:** a legitimate gift can be thrown away while its sender is told it was placed.
- **P4-02:** the retention purge stops working completely at modest volume.

## 1. Findings

### P4-01 · HIGH · Legitimate gifts are silently discarded as "duplicates"

| | |
|---|---|
| Component | `src/routes/gifts.js` (`recentDuplicate`), `gifts.content_hash` |
| Description | **Rule:** before saving, the route checks for a gift to the same tree, from the **same network**, with the same text (ignoring case and spaces) in the last 24 hours. If it finds one, it answers exactly as if the gift had been saved, and saves nothing. **Probe:** on one network, "Mom" (signed), "Dad" (signed) and an anonymous third person each sent "Merry Christmas, Grandma!" to one tree. All three got `303 placed`; **1 gift was stored**. |
| Impact | People sharing a network lose their gifts without knowing: a household, an office, or **everyone behind a mobile carrier's shared address (carrier-grade NAT), common on mobile networks**. Short, common messages are the ones most likely to be lost. The system reports success for a write that never happened. |
| Root cause | A spam heuristic built on message text. The idempotency key already handles double clicks and retries, and the rate limits and puzzle already handle floods. |
| Correction | Remove the content-based duplicate check. Duplicate *requests* are recognised by their idempotency key only. Stop writing `content_hash` (see P4-04). |
| Verification | Three senders, one network, one text: 3 gifts stored. Double clicks and retries still store exactly one. |

### P4-02 · HIGH · The retention purge fails completely once there is real volume

| | |
|---|---|
| Component | `utt.purge_expired()`, `GET /cron/purge` (app pool: `statement_timeout` 5 s) |
| Description | **How it runs:** the purge is a single statement that does every step in one transaction. **Volume probe (2,000 trees × 100 gifts):** on 25 January, clearing the 30-day network codes of 200,000 gifts took **more than 5 s**. The statement was cancelled (`57014`) and **the whole purge rolled back**: expired sessions, rate-limit counters and used puzzle solutions were not deleted either. The same work would be retried, and fail, every day. Clearing is slow because each row update runs the `gifts_guard` trigger, which looks up the tree even when nothing but a fingerprint is cleared. Deleting all 200,000 gifts on 31 March alone took 1.1 s, but it would hit the same limit at around a million gifts. |
| Impact | The Privacy Policy's deadlines (network codes after 30 days, counters after 2 days, everything on 31 March 2027) would silently stop being met. The daily cron would just return 500. |
| Root cause | One unbounded all-or-nothing statement, run under the app's short timeout, plus an expensive per-row trigger. |
| Correction | Purge in **bounded batches**: each call does at most N rows per kind and reports whether more remains. The cron route repeats calls within a time budget, and `npm run purge` runs to completion. `gifts_guard` skips the tree lookup when only fingerprints are cleared. Add the indexes the cascades need. |
| Verification | The same 200,000-gift volume purges under the 5 s timeout, in batches, with every promised deletion done. Timings recorded. |

### P4-03 · MEDIUM · The reveal experience doesn't exist yet

| | |
|---|---|
| Component | owner routes; `gifts.opened_at`; `utt.owner_report_gift` |
| Description | After the reveal, the owner page says *"Opening your gifts arrives in the next update."* Gaps: <br>• no route lets an owner see, open, reopen or browse their gifts (`openGiftsForOwner` exists but nothing calls it); <br>• **no code path can set `opened_at`**: the app role has no privilege on it and no function writes it (probe P9); <br>• `owner_report_gift` exists in the database but no route uses it. |
| Impact | Gate B (opening by 23 December) can't ship. Owners couldn't report a hurtful gift after the reveal. |
| Root cause | Phase 4 scope, as planned. |
| Correction | Build owner functions to list boxes, read one gift, mark it opened (first time only), list a memory book and report a gift. All reveal checks happen in the database through one function. Add the owner pages, and a countdown that asks the server at zero. |
| Verification | Reveal tests: one second before (denied), exactly at (allowed), one second after; other owners and visitors denied; anonymous gifts have no sender; concurrent opens set `opened_at` once. |

### P4-04 · MEDIUM · A network-derived fingerprint is kept far longer than the Privacy Policy allows

| | |
|---|---|
| Component | `gifts.content_hash` = HMAC(`APP_HMAC_KEY`, tree id + **network tag** + message text) |
| Description | The Privacy Policy says the code made from a sender's network is erased after 30 days. `abuse_ref` is erased, but `content_hash` also encodes the network tag, and **the purge never clears it** (probe P11: after 34 days `abuse_ref` was cleared, `content_hash` was not). It stays until the tree is deleted (31 March 2027). |
| Impact | Anyone holding the database **and** the server keys could test which IPv4 address sent a known message. The IPv4 space is small enough to search, so an anonymous gift could be linked to its sender's network address months after the promised erasure. |
| Root cause | The column served the P4-01 duplicate check and wasn't included in the retention rules. |
| Correction | Stop writing it (it has no purpose once P4-01 is fixed). The purge clears existing values on the 30-day schedule. The app role loses INSERT and SELECT on it. |
| Verification | New gifts have no `content_hash`; the purge clears old ones at 30 days; the grants test proves the app can't write it. |

### P4-05 · MEDIUM · No backup or restore procedure, and backups would be unreadable without the keys

| | |
|---|---|
| Component | operations |
| Description | No database exists yet, so nothing is backed up. No restore procedure exists or has been tested. Messages and sender names are encrypted with `MESSAGE_KEYS` and recovery keys are verified with `OWNER_KEY_PEPPER`; **a database backup without those keys can't be read or used to sign owners back in.** |
| Impact | A bad migration, operator error or provider incident before Christmas could lose every gift for good. |
| Root cause | Phase 4 scope. |
| Correction | A written backup plan: provider backups if the plan includes them, plus our own encrypted `pg_dump` before every migration and daily during the event; the keys kept separately; retention; access. A restore runbook. A **restore drill** run here into a separate database: verify row counts, that messages decrypt, migration checksums and `check-prod-db`. |
| Verification | The drill passes. The runbook states plainly what can't be verified until Supabase exists. |

### P4-06 · LOW · The timezone can still change after the first gift arrives (race)

| | |
|---|---|
| Component | `trees_set_reveal` (timezone lock), `gifts_guard` |
| Description | **The lock rule:** the timezone locks once a tree has gifts. **The race:** when a gift insert hasn't committed yet, the owner's timezone change can't see it. **Probe P5:** the change from Addis Ababa to Kiritimati succeeded while a gift was in flight. Both committed, so the tree held a gift while its reveal moved **11 hours earlier** (24 Dec 21:00 UTC → 24 Dec 10:00 UTC). |
| Impact | The rule that a sender's gift opens at the midnight they were shown can be broken in a narrow window. Only the owner's own tree is affected. |
| Root cause | The gift insert takes only the foreign key's `KEY SHARE` lock on the tree row, which doesn't conflict with an UPDATE of ordinary columns. |
| Correction | `gifts_guard` locks the tree row `FOR SHARE` while checking it. Inserts still don't block each other, but a timezone change, pause, suspension or deletion waits for in-flight gifts and then sees them. |
| Verification | The same two-transaction race: the timezone change waits, then fails with `timezone_locked`. |

### P4-07 · LOW · A tree deleted during a submission gives a 500

| | |
|---|---|
| Component | `src/routes/gifts.js` insert error handling |
| Description | If the tree is deleted between loading the page and saving the gift, the foreign key refuses the insert (`23503`) and the route returns **500** (probe P6). Nothing is stored. |
| Impact | A confusing error, logged as a server fault. No data problem. |
| Correction | Map `23503` on gift insert to the normal "tree not found" answer. |
| Verification | Probe P6 as a test: 404, nothing stored. |

### P4-08 · LOW · Resubmitting an edited gift with the same idempotency key silently keeps the first version

| | |
|---|---|
| Component | idempotency (`UNIQUE (tree_id, idempotency_key)`, `ON CONFLICT DO NOTHING`) |
| Description | **Probe P2:** a sender submitted with key K, then edited the message and submitted again with the same key K (for example, after a network error and the Back button). Both answers said "placed", but only the first text is stored. |
| Impact | The sender believes the edited words were sent. |
| Correction | Store a short-lived `request_hash`: HMAC over the idempotency key and every submitted field, kept for 1 day. A repeat with the same key and the **same** content is a retry (success). The same key with **different** content gets 409: "This gift was already placed. To send a different one, start a new gift." |
| Verification | Same key and same content: success, 1 stored. Same key, edited content: 409, still 1 stored, the original unchanged. |

### P4-09 · LOW · The gift count returned after a submission is wrong under concurrency

| | |
|---|---|
| Component | `placed()` in `src/routes/gifts.js` |
| Description | The count returned is the count read *before* inserting, plus 1. **Probe P7:** 10 gifts sent at once to an empty tree all reported `giftCount: 1`, while 10 were stored. |
| Impact | Cosmetic, but it's a count the server reports as fact. |
| Correction | Return the count from the database after the insert. |
| Verification | Concurrent submissions: every returned count is between 1 and N, and the last is N. |

### P4-10 · LOW · Database outages and timeouts return 500 with no Retry-After

| | |
|---|---|
| Component | error handler in `src/app.js` |
| Description | **Probe P13**, with the database unreachable: a tree page gives 500 and no `Retry-After`. Statement timeouts (`57014`) also give 500. |
| Impact | Clients and monitoring can't tell "try again shortly" from a bug. |
| Correction | Connection failures, the pool's connect timeout, `57014` and the `57P0x` / `53300` / `08xxx` classes map to **503** with `Retry-After: 30` and a friendly message. The log records the error code only. |
| Verification | Database unreachable: 503 with `Retry-After`, no internals in the body. |

### P4-11 · LOW · A gift report's tree isn't tied to its gift's tree

| | |
|---|---|
| Component | `utt.gift_reports` |
| Description | `gift_id` and `tree_id` are separate foreign keys. **Probe P10:** the table owner inserted a report for tree 1's gift that names tree 2, and it was accepted. Today only `owner_report_gift` writes reports, and it checks this, so the schema is weaker than the code. |
| Correction | `UNIQUE (id, tree_id)` on gifts, and a composite foreign key `(gift_id, tree_id)` from gift reports. |
| Verification | The mismatched insert is refused (`23503`). |

### P4-12 · LOW · The countdown never asks the server again at zero

| | |
|---|---|
| Component | `public/js/site.js` |
| Description | At zero the countdown shows "Merry Christmas!" and stops. It never asks the server whether the reveal has happened. If the browser clock or the skew estimate is off, the page and reality disagree until a manual reload. It also keeps no timer state across sleep beyond the next tick. |
| Correction | At zero, fetch `/api/trees/:slug`. If the server says revealed, reload; if not, resynchronise to the server's clock and keep counting, with backoff. Recompute immediately when the tab becomes visible. |
| Verification | Browser test with a deliberately wrong skew: the page doesn't claim the reveal until the server agrees. |

### P4-13 · LOW · The reveal rule is written in six places

| | |
|---|---|
| Component | SQL: `gifts_guard` (twice), `trees_set_reveal`, `owner_open_gifts`, `owner_report_gift`; JS: `treeTiming` |
| Description | All use the same rule today: revealed when the database clock ≥ `reveal_at`. But six copies invite drift. |
| Correction | One database function, `utt.reveal_reached(reveal_at)`, used by every database check. JS `treeTiming` is display-only; data access is decided in the database. |
| Verification | Source test: no other `app_now() >= reveal_at` comparisons remain in SQL. |

### P4-14 · LOW · Nothing detects reveal times drifting after a time-zone rule change

| | |
|---|---|
| Component | `trees.reveal_at` (fixed at creation from the database's tz rules) |
| Description | **Today it's correct:** all 449 allowed zones give exactly local midnight on 25 December, no zone changes its UTC offset within a day of it, and the instants span 24 Dec 10:00 UTC (Kiritimati) to 25 Dec 11:00 UTC (Pago Pago) (probe P8). **The risk:** if a government changes its time-zone rules and the database's tz data is updated before Christmas, stored instants would no longer be local midnight, and nothing would notice. |
| Correction | `check-prod-db` compares every tree's `reveal_at` with local midnight under the current rules and fails on any difference. The runbook says what to do: trees without gifts may be recomputed; trees with gifts are left as promised and documented. |
| Verification | Check tests: it passes on a clean database and fails on a deliberately shifted reveal. |

### Informational

| ID | Finding | Action |
|---|---|---|
| P4-15 | Gift status `hidden_by_owner` is allowed by the CHECK constraint, but no code path can set it. | Documented as reserved; owners report harmful gifts instead. |
| P4-16 | Phase 2 tables default `created_at` to `now()`; Phase 3 tables use `utt.app_now()`. In production both are the same clock; only the test clock differs. | Fixed in migration 0003: every default now uses `utt.app_now()` (found again while testing the purge, whose day-1 deadline was measured against the wall clock). |
| P4-17 | The public gift count is `count(*)` per page view. | Measured in §J of the report before any change (a counter column would make every gift to one tree contend on one row). |
| P4-18 | The Privacy Policy says backups may hold a copy "for a short time". | Replaced with the retention the backup plan sets. |
| P4-19 | Migrations have no "down" scripts. | Deliberate (data-preserving forward fixes); the runbook gives rollback by forward migration or restore. |

## 2. Verified as working (no finding)

- **Trees:**
  - Unique 12-character slugs (`UNIQUE` + format `CHECK`).
  - Unique owner-key verifier (`UNIQUE`, 32 bytes).
  - Every design field limited by `CHECK` to the same lists the app uses (static test).
  - Display name 1–40 and greeting ≤ 160 enforced in the database.
  - `reveal_at` computed by trigger from an IANA allowlist; the app can never write it.
  - The allowlist excludes POSIX strings such as `XXX-20`, `EST5EDT` and `Etc/*` (probe P8b).
- **Gifts:**
  - `tree_id NOT NULL` foreign key with `ON DELETE CASCADE`, so no orphans are possible.
  - `UNIQUE (tree_id, idempotency_key)`.
  - `is_anonymous = (sender_name_enc IS NULL)` enforced by `CHECK`.
  - Content, design, anonymity and tree immutable after insert (trigger, Phase 3).
  - Public reads return box designs only; the app role can't select message, sender, anonymity, category or `opened_at`.
- **Concurrency:**
  - 40 different gifts sent at once from 40 networks: 40 stored, 40 successes (P3).
  - 5 identical requests at once with one idempotency key: 1 stored, 5 successes (P4).
  - Two delete requests at once: the tree is deleted exactly once, with no error (P12). The second answer depends on timing: in one run both said "deleted" (`200, 200`); in the recorded run the second said "not signed in" (`200, 401`), because its session had already gone with the tree. The browser's double-submit guard normally prevents the second request.
- **Transactions:** tree creation (tree + first session) is one transaction; a gift is one atomic statement.
- **Deletion:** deleting one tree with 50,000 gifts as the app role took **152 ms** (10,000: 25 ms; 1,000: 7 ms). Gifts, sessions, events and reports cascade; the admin audit log keeps ids and slug only.
- **Reveal boundary:** every check uses `>=`, so the reveal happens exactly at local midnight. Gifts close at the same instant (D7). Phase 2/3 tests cover one second before, exactly at, and the per-zone order.
- **Migrations:** versioned files with checksums, applied in order, one transaction each, under an advisory lock (Phase 3).

## 3. Status after the Phase 4 work

Added after the fixes, so this audit's findings can be traced to their evidence. Test names are in the report's section K; `evidence/per-file/` holds every run.

| ID | Status | Fix | Proven by |
|---|---|---|---|
| P4-01 | **Fixed** | content duplicate check removed; idempotency key only | `integration/gifts`: "P4-01: the same words from the same network are separate gifts"; existing double-click and concurrent-retry tests still store one |
| P4-02 | **Fixed** | `purge_expired(batch)` bounded per kind, with a `more` flag; cron loops within 8 s; `npm run purge` loops to completion; guard trigger skips the tree lookup for fingerprint clearing; FK and age indexes | `sql/integrity-reveal` P1; `evidence/performance.md`: 240,000 gifts purged in 101–121 calls, slowest call 146 ms (limit 5,000 ms) |
| P4-03 | **Fixed** | reveal engine: owner boxes, wrapped gift, unwrap (once), memory book, gift reports; all in `SECURITY DEFINER` functions behind the session and the reveal rule | `sql/integrity-reveal` O1–O7; `integration/reveal`; `e2e/reveal` |
| P4-04 | **Fixed** | `content_hash` no longer written; app role can't insert or read it; purge clears old values at 30 days | `sql/integrity-reveal` I2, P1; `check-prod-db` secret-column check |
| P4-05 | **Fixed (tested on throwaway databases); production drill is a launch prerequisite** | runbook `02-BACKUP-AND-RECOVERY.md`; automated drill | `integration/backup-restore` |
| P4-06 | **Fixed** | gift insert locks its tree row `FOR SHARE` | `sql/integrity-reveal` C1, C2, C3 |
| P4-07 | **Fixed** | `23503` → 404 `tree_not_found` | `integration/reveal` "P4-07" |
| P4-08 | **Fixed** | `request_hash` (1 day) tells a retry from an edited resubmission; edited → 409 with the text kept and a fresh key | `integration/gifts` "P4-08" |
| P4-09 | **Fixed** | count read after the insert | `integration/reveal` "P4-09" |
| P4-10 | **Fixed** | connection, timeout and overload errors → 503, `Retry-After: 30`, request id, no internals | `integration/reveal` "P4-10" |
| P4-11 | **Fixed** | composite foreign key `(gift_id, tree_id)` | `sql/integrity-reveal` I1 |
| P4-12 | **Fixed** | at zero the countdown asks the server; resyncs, backs off, catches up after sleep | `e2e/reveal` (frozen server clock, phone clock in 2027, sealed page moving on) |
| P4-13 | **Fixed** | `utt.reveal_reached()` used by every trigger, function and the page queries | `sql/integrity-reveal` R2, M1 (mutation) |
| P4-14 | **Fixed** | `check-prod-db` drift check (counts only) | `sql/integrity-reveal` D1 |
| P4-15 | Documented | `hidden_by_owner` stays reserved; owners report instead | n/a |
| P4-16 | **Fixed** | see table above | full suite |
| P4-17 | Measured, no change needed | `count(*)` is an index-only scan: 6.6 ms at 50,000 gifts | `evidence/performance.md` |
| P4-18 | **Fixed** | Privacy Policy states 14-day backup retention, last backups by 14 April 2027; the one-day submission code and the opening time are now listed | `views/privacy.ejs` |
| P4-19 | Documented | forward-only recovery; ready rollback SQL for 0003 | runbook §5 |

