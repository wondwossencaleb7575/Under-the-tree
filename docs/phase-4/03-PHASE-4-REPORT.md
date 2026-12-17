# Under the Tree: Phase 4 report

**Phase 4:** database integrity, gift lifecycle, Christmas reveal engine, data reliability
17 December 2026 · branch `phase-4-reveal` (from `phase-3-security`) · local only: not pushed, not deployed

**Read with:**
- [01-PHASE-4-AUDIT.md](01-PHASE-4-AUDIT.md): the audit, written before any change;
- [02-BACKUP-AND-RECOVERY.md](02-BACKUP-AND-RECOVERY.md): the runbook;
- `evidence/`: TAP output of every test file, the performance run, the script runs, and the audit probes.

---

## A. Executive summary

The discovery audit found **19 issues**:
- **2 high:** P4-01 and P4-02. Both are data-reliability problems, not leaks.
- **3 medium**, **9 low**, **5 informational**.

**No finding exposed a sealed gift or let one owner reach another's gifts.** Every finding is now fixed, measured or documented (audit §3).

**What changed:**

1. **No more lost gifts (P4-01).** The content-based "duplicate" filter silently threw away real gifts: three family members on one Wi-Fi sending "Merry Christmas!" stored one gift. It is gone.
   - Duplicate *requests* are now recognised only by their idempotency key.
   - An edited resubmission under an old key is refused openly with 409 (P4-08). It is never dropped and never overwrites the first gift.
2. **The purge survives real volume (P4-02).** It used to be one statement that hit the 5-second timeout and rolled everything back. It now works in bounded batches:
   - 240,000 gifts were purged at every deadline;
   - the slowest single call took 146 ms.
3. **The Christmas reveal exists (P4-03).** From local midnight on 25 December, judged by the database clock, the owner can:
   - see their boxes;
   - unwrap each gift once;
   - read it again at any time;
   - report a harmful one;
   - browse a memory book of opened gifts, in the order they were opened.

   Content leaves the database only:
   - after the reveal;
   - for the session's own tree;
   - for gifts not removed by moderators;
   - for gifts that have been unwrapped.
4. **One reveal rule (P4-13).** `utt.reveal_reached()` is used by every trigger, every owner function and the page queries. A mutation test shows the suite fails if the rule is broken.
5. **Integrity and reliability:**
   - gift inserts lock their tree row, so a timezone change can't slip past a gift in flight (P4-06);
   - a gift report must name its own gift's tree (P4-11);
   - outages answer 503 with `Retry-After` (P4-10);
   - a deleted tree answers 404 (P4-07);
   - counts are read after the insert (P4-09);
   - every timestamp default follows the one clock (P4-16);
   - `check-prod-db` detects reveal times drifting from the time-zone rules (P4-14).
6. **Backups (P4-05).** A runbook says what to back up (the database **and** `MESSAGE_KEYS`, kept apart), how often, for how long (14 days, now stated in the Privacy Policy), how to restore, and how to recover from a failed migration.
   - The drill runs in `npm test`: back up, restore into a separate empty database, verify rows, checksums, decryption, production checks, sessions and the running app.

**Tests:** every test file, run on its own: **267 tests, 267 PASS, 0 FAIL** (`evidence/per-file/`). `npm test` covers 247 of them; the Chromium browser tests cover 20. The Phase 2 and 3 regression suites are included and pass. Not run here: Firefox and WebKit browser tests (CI only), and a restore of the **production** database (none exists yet). Both are listed in K.

**Verdict (section M): READY WITH DOCUMENTED NON-CRITICAL RISKS.**

---

## B. Database architecture

```
allowed_timezones (449 IANA zones)
        ▲ name
trees ──┬─< gifts ──────────────< gift_reports  (gift_id, tree_id) → gifts(id, tree_id)  [0003]
        ├─< owner_sessions
        ├─< tree_events
        ├─< tree_reports
        └─< gift_reports (tree_id)
admins ─┬─< admin_sessions
        └─< admin_audit_log (append-only; deleted only by the purge after 31 Mar 2027)
rate_limits, used_challenges (no foreign keys; short-lived)
utt_migrations.applied (version, checksum)
```

**Every foreign key cascades on delete from `trees`**, so no orphan can exist. Test I1 deletes a tree that has a gift, a report and a session, then counts orphans: 0.

**Roles:**
- `utt_app` (the running app) has column-level grants only. It can't `UPDATE` or `DELETE` trees or gifts, and it can't read message, sender, anonymity, category, `opened_at`, `abuse_ref` or the retired `content_hash`.
- Every change of state goes through `SECURITY DEFINER` functions with a pinned `search_path`, keyed by the session token hash.
- RLS is enabled on every table.
- `check-prod-db` verifies all of this on any database.

**Added in Phase 4 (migration 0003):**

| Object | Purpose |
|---|---|
| `utt.reveal_reached(timestamptz)` | the one reveal rule: database clock `>= reveal_at` |
| `gifts.request_hash` (32 bytes, nullable) | keyed fingerprint of one submission; cleared after 1 day |
| `gifts.content_hash` made nullable; app grants revoked | retired (P4-01, P4-04) |
| `UNIQUE (id, tree_id)` on gifts + composite FK from `gift_reports` | a report's tree is its gift's tree |
| `gifts_guard` → `SECURITY DEFINER`, `FOR SHARE` on the tree for inserts | P4-06; no tree lookup when only fingerprints or status change (P4-02) |
| `owner_gift_summary`, `owner_gift_boxes`, `owner_gift`, `owner_open_gift`, `owner_memory_book` | the reveal engine (E) |
| `purge_expired(p_batch)` | batched retention (H) |
| defaults `created_at` / `updated_at` / `last_seen_at` → `utt.app_now()` | one clock (P4-16) |

**Indexes.** Each one serves a measured or named query:

| Index | Serves |
|---|---|
| `gifts_request_hash_age (created_at) WHERE request_hash IS NOT NULL` | 1-day fingerprint purge |
| `gifts_network_age (created_at) WHERE abuse_ref IS NOT NULL OR content_hash IS NOT NULL` | 30-day purge |
| `gifts_opened (tree_id, opened_at, id) WHERE status='ok' AND opened_at IS NOT NULL` | memory book order |
| `gifts_id_tree UNIQUE (id, tree_id)` | composite FK |
| `gift_reports (gift_id)`, `gift_reports (tree_id)`, `tree_reports (tree_id)` | cascade deletes (the existing indexes were partial) |

**Removed:** `gifts_dedup`, whose only user was the content filter.

**Not added**, deliberately:
- A gift counter column. `count(*)` is an index-only scan taking 6.6 ms at 50,000 gifts (J). A counter would make every gift to one tree contend on one row.
- Keyset pagination (J).

---

## C. Migrations

**`0003_integrity_reveal.sql` is additive.** No row is deleted and no stored value is rewritten. Existing `content_hash` values stay until the 30-day purge.

**How it was verified:**
- It is applied, with 0001 and 0002, to **every** throwaway database the suite creates: over 60 fresh databases per full run.
- Two migration runners started at once apply each file exactly once (Phase 3 test, updated to three files).
- `check-prod-db` passes on a freshly migrated database (`evidence/scripts-run.txt`) and on a restored copy (backup drill).
- Five new checks pass: reveal-time drift, zone validity, no early openings, guard triggers present, every constraint validated.

**Not applied to production:** none exists. Applying it later needs approval and follows the runbook §5:
1. backup;
2. `check-prod-db`;
3. `migrate`;
4. `check-prod-db`;
5. deploy.

**Deployment order:** apply 0003 together with the Phase 4 code. Phase 3 code writes `content_hash`, which 0003 revokes. Old code on the new schema would fail every gift submission. The runbook gives the forward-migration SQL needed to roll back to Phase 3 code.

**No "down" scripts (P4-19).** A failed migration rolls back by itself, since each file runs in one transaction. Recovery after a bad but applied migration moves forward. The production database is never reset or dropped to get past a migration.

---

## D. Gift lifecycle

**Stored state is deliberately small: one column `status`, plus `opened_at`.** "Sealed" and "available" are not stored. They are derived from the database clock, so nothing has to flip at midnight and nothing can be left half-flipped.

| State | Stored as | Entered when | Enforced by | Leaves to |
|---|---|---|---|---|
| **submitted** | nothing (request in flight) | the sender presses "Place Gift" | form token, CSRF, validation, rate limits / puzzle | accepted, or an honest error (never a false "placed") |
| **accepted** | row with `status='ok'`, ciphertext, `request_hash` | the `INSERT` commits | one atomic statement; `UNIQUE (tree_id, idempotency_key)`; `gifts_guard` (tree active, not paused, not revealed; locks the tree row `FOR SHARE`) | sealed (immediately) |
| **sealed** | derived: `NOT reveal_reached(reveal_at)` | always, until local midnight 25 Dec | every owner function and page | available |
| **available** | derived: `reveal_reached(reveal_at)`, `opened_at IS NULL` | the database clock reaches `reveal_at` | same rule everywhere | opened |
| **opened** | `opened_at` set once | the owner unwraps it | `owner_open_gift` (atomic `UPDATE … WHERE opened_at IS NULL`); trigger: only after the reveal, set once, never cleared | stays opened (reopen = read again) |
| **reported** | an open `gift_reports` row (the gift's own state is unchanged) | the owner reports it after the reveal, or anyone reports the tree | `owner_report_gift`: own tree, after the reveal, not removed; one open report per gift | moderators remove, restore or dismiss |
| **hidden** | `status='removed_by_admin'` | a moderator removes it | audited; the owner sees an event; the gift vanishes from every owner view | restored (`ok`) or deleted with its tree |
| **deleted** | row gone | the owner or a moderator deletes the tree, or the purge on 31 Mar 2027 | one transaction, cascade | n/a |

`hidden_by_owner` stays reserved and unused (P4-15).

**Submission integrity:**
- Success is reported only after the insert's result is known.
- An error before commit leaves nothing behind (single statement).
- A tree deleted meanwhile → 404.
- Paused or closed → 409.
- Database down → 503.
- The response count is read from the database after the insert.

**Duplicates:**

| Case | What happens |
|---|---|
| Double click, network retry, 5 parallel copies of one request | **1 gift**; every request gets success (tests: "the same submission twice", "concurrent identical submissions") |
| Same key, different content | **409**; first gift unchanged; form shown again with the text kept and a fresh key (P4-08) |
| Same words from different people (one network or many) | **separate gifts**, all stored (P4-01) |

---

## E. Reveal engine

**Computing the instant:**
- `reveal_at = make_timestamptz(2026, 12, 25, 0, 0, 0, owner_timezone)`, set by trigger on insert or zone change. The app can never write it.
- The zone must be in the 449-name IANA allowlist.
- The conversion is done by PostgreSQL's time-zone library (IANA tzdata), not by manual offsets. It is stored as a UTC instant (`timestamptz`).
- A `CHECK` keeps it between 2026-12-24 10:00Z and 2026-12-25 12:00Z.
- The zone locks once gifts exist or the reveal has passed. The lock now also covers gifts still in flight (P4-06).

**The one rule:** `utt.reveal_reached(reveal_at) = utt.app_now() >= reveal_at`. It is used by:
- `trees_set_reveal`, `gifts_guard`;
- `owner_open_gifts`, `owner_report_gift`;
- the five new owner functions;
- the `publicTree` / `ownerTree` queries behind every page's `revealed` flag.

**The eligibility check**, for every reveal page (`src/domain/opening.js` → `revealGate`, then the database):
1. read the session cookie, then hash it;
2. find the session in the database. This verifies the owner and yields **their** tree; the URL never names the tree;
3. read the server time (database clock);
4. compare it with `reveal_at` (`>=`);
5. deny (403 sealed page, nothing fetched) or allow;
6. each database function **repeats steps 2–4 itself**, so a route that skipped the gate would still get nothing.

**Never trusted:** client time, the countdown, query parameters (`?revealed=1`, `?now=…`), cookies other than the session, `Date` headers, local storage, page state. Test "one second before the reveal" sends each of these. All get 403, and nothing is opened or reported.

**Boundaries tested in the database** (R2), for each zone at −1 s (sealed), exactly at (open) and +1 s (open):

| Zone | Why it's there | Reveal (UTC) |
|---|---|---|
| Africa/Addis_Ababa | UTC+3 | 24 Dec 21:00 |
| Pacific/Kiritimati | first on Earth, UTC+14 | 24 Dec 10:00 |
| Pacific/Pago_Pago | among the last, UTC−11 | 25 Dec 11:00 |
| Australia/Sydney | summer time in December (DST) | 24 Dec 13:00 |
| America/Santiago | summer time in December (DST) | 25 Dec 03:00 |
| Asia/Kathmandu | +5:45 | 24 Dec 18:15 |
| America/St_Johns | −3:30 | 25 Dec 03:30 |
| UTC | n/a | 25 Dec 00:00 |

**Also tested:**
- R1: all 449 allowlisted zones resolve to local midnight.
- R3: gifts are accepted at −1 s and refused exactly at the reveal.

**Test clock:**
- Tests replace `utt.app_now()` with a settable clock in throwaway databases only.
- `check-prod-db` fails if a database has the test clock or the `utt_test` schema.
- The production reveal date is a constant in the migration, never changed by tests.

**Countdown** (`public/js/site.js`), informational only:
- runs on the server's clock (skew from `data-server-now`);
- days, hours, minutes, seconds, never negative;
- catches up when a sleeping tab becomes visible, and re-reads the server clock after more than 60 s hidden;
- at zero it asks `/api/trees/:slug`. If the server says revealed, it reloads (or the sealed page moves on to `/my-tree/open`). If not, it resyncs and backs off (1 s … 60 s).

**Browser tests of the countdown:**
- with the server clock frozen 3 s before the reveal, the page counted to zero, asked, and kept showing the countdown;
- once the server clock reached the reveal, it reloaded into the revealed state;
- a phone clock set to June 2027 still showed "7 days 09 hours", and `/my-tree/open` still answered 403.

---

## F. Integrity

**Constraints:**
- `NOT NULL` on every required column.
- `UNIQUE`: slug, owner-key verifier, session token hash, `(tree_id, idempotency_key)`, `(id, tree_id)`.
- `CHECK`: every design and category field; name and greeting lengths; ciphertext sizes; hash lengths (32 bytes); reveal range; `is_anonymous = (sender_name_enc IS NULL)`; status values; report reasons and notes.
- Foreign keys as in B.
- Immutability by trigger: content, design, anonymity and tree never change. Fingerprints may only be cleared. `opened_at` is set once, after the reveal.
- Tested **even as the table owner** (I3).

**Transactions:**
- tree creation is one transaction (tree plus first session);
- a gift is one statement;
- opening is one conditional `UPDATE`;
- deletion is one statement with cascades;
- each purge batch is one statement per kind, so a timeout loses one batch, not the day.

**Concurrency, as tested:**

| Scenario | Result | Test |
|---|---|---|
| 8 uncommitted gift inserts on one tree at once | all stored; none blocked another (`FOR SHARE` is shared) | C3 |
| Timezone change while a gift is uncommitted | waits, then refused (`timezone_locked`); reveal unchanged | C1 |
| Pause while a gift is uncommitted | waits; the gift in flight is kept; later gifts refused | C2 |
| Tree deletion while a gift is uncommitted | waits, then deletes the tree with the gift; later insert fails `23503`; over HTTP → 404 | C2, "P4-07" |
| 10 parallel JSON submissions | 10 stored; counts 1…10, max 10 | "P4-09" |
| 50 gifts at once to a 50,000-gift tree | 50/50 stored, wall 244 ms | J |
| 10 simultaneous unwraps of one gift (DB) / 5 over HTTP | all succeed; one `opened_at` | O5, "double open" |
| Moderation removing gifts while the owner opens them | no error; removed gifts never shown | O6 |
| Two deletes of one tree at once | deleted once, no error (Phase 3 probe P12) | audit §2 |

**Counts** are always `count(*)` of `status='ok'` rows at read time. There is no cached counter that could drift.

---

## G. Privacy and pre-reveal protection

**At every layer, nothing private exists before the reveal:**

| Layer | What protects it | Evidence |
|---|---|---|
| Database | `utt_app` can't select content columns; owner functions return no rows before the reveal; `owner_gift` returns content columns as NULL until the gift is unwrapped | O1, O2, schema C10–C12 |
| Queries | content is fetched only by the per-gift and memory-book functions, and only for opened gifts. Pages never fetch and then hide | `src/routes/reveal.js` |
| API | `/api/trees/:slug` is an allowlist (count, box designs, times, `revealed`) | privacy-ownership allowlist test |
| HTML | the sealed page and the box list contain no content | "one second before…", "at the exact reveal instant…" |
| Caches | every reveal page is `no-store` with `Referrer-Policy: same-origin`; the public page is `private, no-cache` | reveal tests assert the headers |
| Background jobs | the purge returns counts only | "background jobs reveal nothing" |
| Exports | none exist | inventory test: no other routes |
| Admin | a moderator sees a message only while it has an open report; every view is audited (Phase 3) | security-admin tests |
| Logs | events carry no gift id, message, name or token (`gift_opened`, `gift_reported` + reason, `reveal_denied`) | source review; Phase 3 log tests |

**After the reveal:**
- the session must belong to the tree;
- another owner gets 404 for every gift, and a forged or cross-tree form token gets 403;
- removed gifts disappear from every view;
- anonymous gifts have no sender stored, so none can be shown;
- **no view returns a gift's placement time**, because for an anonymous gift it could hint at the sender;
- messages are escaped (HTML test) and shown with `dir="auto"`.

The Privacy Policy now also lists:
- the one-day submission code;
- that the time a gift is first opened is recorded;
- the 14-day backup period.

---

## H. Deletion and retention

**Owner deletion:**
- The owner must type `delete` on a confirmation page (Phase 2/3).
- One transaction deletes the tree, its gifts, sessions (so every device is signed out), events and reports.
- Pages are `no-store`, so no cached copy of the owner's pages remains. The public tree page answers 404 at once.
- Two deletes at once: deleted once.

**Moderator deletion:**
- The slug must be typed again.
- It is audited with ids and slug only.

**Immediate vs retained:** the table in the runbook §7 is the reference.
- Deletion is immediate in the live database.
- Backups may hold a copy for up to 14 days; the last ones are deleted by 14 April 2027. The Privacy Policy now says exactly this.
- Nothing claims "permanent deletion" while a backup can exist.

**Scheduled deadlines:**
- submission fingerprint: 1 day;
- network codes (including the retired `content_hash`): 30 days;
- counters: 48 h;
- everything: 31 March 2027.

The purge meets each deadline in batches (P1). The cron route works for up to 8 s and the next run continues. `npm run purge` runs to completion.

**No destructive production test was run:** no production exists, and every test uses throwaway databases.

---

## I. Backup and recovery

The plan is in the runbook:
- what to back up (database, plus `MESSAGE_KEYS` and the other secrets, kept apart);
- how often (daily; every 6 h on 18–26 Dec);
- retention (14 days);
- the procedure (`pg_dump -Fc`, checksum, encrypt, off-provider storage);
- restore into a **new** database, never over production;
- migration recovery, access, credentials, tz drift.

**The drill**, `test/integration/backup-restore.test.js`, run in `npm test`:
1. Fill a database through the real app: 3 trees, 6 gifts (signed and anonymous), a report.
2. `pg_dump --format=custom`, then `pg_restore --list`.
3. Restore into a **separate, empty** database with the runbook's flags (`--exit-on-error --single-transaction --no-owner`).
4. Every table's row count and content checksum is identical, and the migration ledger matches.
5. Every message and signed name decrypts with the kept keys, and **fails with any other key**.
6. `check-prod-db` passes on the copy.
7. The app runs on the copy: a public tree loads, and an owner's existing session still works.
8. A damaged dump is rejected by `pg_restore --list`. A flipped byte changes the recorded checksum.

**Measured:** dump 120,798 bytes in 103 ms; restore 100 ms.

**NOT RUN:**
- **A restore of the production database.** None exists. It is a launch prerequisite, runbook §4 step 7: before Gate A.
- **Verification of Supabase's own backups.** The runbook treats them as unverified until tested.

---

## J. Performance

Full numbers: `evidence/performance.md`. Script: `npm run perf`.

**Conditions:**
- 4 vCPU Xeon @ 2.1 GHz, 16 GiB, Linux, Node 22.23.5.
- PostgreSQL 16.15 on the same machine, `fsync=off`. This is a disposable cluster, so these numbers are a floor, not a promise for a hosted database.
- Real Express app over HTTP on 127.0.0.1.
- 2,000 background trees with 40,000 gifts.
- 25 repeats per measurement.

| Measurement | 0 gifts | 1,000 | 10,000 | 50,000 |
|---|---|---|---|---|
| `GET /tree/:slug` p50 / p95 | 4.8 / 10.9 ms | 4.9 / 6.8 | 5.9 / 9.5 | 10.2 / 16.9 |
| HTML size (box cap 48) | 39 KB | 115 KB | 114 KB | 116 KB |
| gift count query (EXPLAIN ANALYZE, index-only) | 0.02 ms | 0.16 | 1.96 | 6.62 |
| `POST /send` p50 / p95 | 6.5 / 11.0 ms | 6.4 / 7.9 | 8.3 / 9.7 | 14.1 / 18.1 |
| owner summary (reveal check + 2 counts) p50 | 0.9 ms | 0.6 | 1.3 | 4.3 |
| boxes page 1 / last page p50 | 0.9 / 1.0 ms | 1.0 / 1.6 | 0.6 / 11.5 | 0.7 / 63.7 |
| one gift / unwrap p50 | 1.1 / 0.7 ms | 0.8 / 0.8 | 0.6 / 0.5 | 1.0 / 0.8 |
| memory book page 1 (all opened) p50 | 1.3 ms | 1.2 | 1.0 | 1.2 |
| `GET /my-tree/open` p50 | 5.6 ms | 6.8 | 8.0 | 20.5 |
| owner deletes the tree | 1.4 ms | 8.5 | 81.5 | 356.5 |

**Other measurements:**
- **Bursts:** 20 gifts at once → 20/20 stored, 118 ms wall. 50 at once → 50/50 stored, 244 ms wall (p95 222 ms per request).
- **Moderation:** oldest 50 of 1,000 open gift reports: 0.04 ms (index scan).
- **Purge (P4-02 scenario):** 240,000 gifts.

  | Deadline | Calls | Total | Slowest call |
  |---|---|---|---|
  | 1-day fingerprints | 101 | 6.9 s | 88 ms |
  | 30-day codes | 101 | 6.8 s | 146 ms |
  | 31 March deletion (all gifts and trees) | 121 | 4.7 s | 108 ms; 0 gifts left |

  Before the fix, one call failed after 5 s and rolled back.
- **N+1:** none. Each reveal page makes a fixed number of queries (session, summary, tree, one page query) whatever the gift count. Decryption is in-process.

**Observations:**
- The **last page** of boxes uses `OFFSET` and grows with tree size: 64 ms at 50,000 gifts, which is 2,084 pages of 24. That is acceptable; keyset pagination would remove it if trees that large appear.
- Deleting a 50,000-gift tree takes 0.36 s, inside the 5 s timeout.

---

## K. Tests

**How they were run:**
- **Every file on its own**, TAP reporter: `evidence/per-file/*.tap`, summary in `evidence/per-file/SUMMARY.md`.
- **Plus the combined runs:**
  - `npm test`, `evidence/npm-test.tap`: **247/247**, the final run on the committed code.
  - `npm run test:e2e`, `evidence/e2e-chromium.tap`: 20/20.
- **Environment:** PostgreSQL 16.15 disposable cluster, Node 22.23.5, Chromium (Playwright 1.63).

**Totals:** 267 tests: **267 PASS, 0 FAIL**, plus the NOT RUN items below.

**By area:**

| Area | Files | Tests | Result |
|---|---|---|---|
| Database integrity, lifecycle, reveal, concurrency, purge, drift, mutation (new) | `sql/integrity-reveal` | 26 | 26 PASS |
| Reveal over HTTP, submission reliability, outage (new) | `integration/reveal` | 15 | 15 PASS |
| Backup and restore drill (new) | `integration/backup-restore` | 2 | 2 PASS |
| Browser: countdown, wrong clocks, unwrap on a phone (new) | `e2e/reveal` | 4 | 4 PASS |
| Gift duplicates rewritten for P4-01 / P4-08 | `integration/gifts` | 20 | 20 PASS |
| Phase 2 and 3 regression (unchanged or adjusted for 0003, listed below) | all other files | 200 | 200 PASS |

**Phase 2/3 tests changed, and why:**

| Test | Change |
|---|---|
| `integration/gifts` "duplicates: the same text again from the same network within 24h is stored once" | **Replaced.** It asserted the behaviour P4-01 removes. New tests assert the opposite (three senders → three gifts) and P4-08. |
| Gift inserts in `sql/schema`, `sql/security`, `integration/security-ownership`, `e2e/ui` | write `request_hash` instead of `content_hash` (the app can no longer write it) |
| `sql/schema` secret-column list; `sql/security` purge test | `content_hash` added: it must be unreadable, and cleared at 30 days |
| `integration/security-ops` "P3-11" | expects three migration files |
| `integration/security-privacy` "background jobs reveal nothing" | the purge now returns `{done, calls, totals}`; still counts only |
| `integration/privacy-ownership` JSON allowlist | `revealed` added to the allowlist |
| `integration/security-api` inventory | five reveal routes added, each checked for what an anonymous visitor gets |

**NOT RUN:**

| Test | Expected | Actual | Result |
|---|---|---|---|
| Browser tests in Firefox and WebKit | the same 20 tests pass | not installed in this environment; CI runs them (`.github/workflows/ci.yml`) | **NOT RUN** (here) |
| Restore of the production database into a separate project (runbook §4.7) | restored copy passes §4 checks | no production database exists | **NOT RUN** |
| Supabase provider backup restore | a provider backup restores and passes §4 checks | no Supabase project exists | **NOT RUN** |
| Performance on the hosted database (Supabase) and Vercel functions | numbers recorded under real network latency | not deployed | **NOT RUN** |
| Cron purge on Vercel within the function time limit | one run finishes or continues the next day | not deployed | **NOT RUN** |

**Every test.** The name states the expected behaviour. "All assertions held" means every `assert` in it passed when it ran.

| # | Suite | Test (states the expected behaviour) | Actual | Result |
|---|---|---|---|---|
| 1 | `unit/config.test.js` | valid development config loads | All assertions held | **PASS** |
| 2 | `unit/config.test.js` | missing or weak secrets are refused, and errors never echo values | All assertions held | **PASS** |
| 3 | `unit/config.test.js` | production requires https, client IP header, legal contact, cron secret and TLS to the database | All assertions held | **PASS** |
| 4 | `unit/config.test.js` | APP_ORIGIN must be a bare origin | All assertions held | **PASS** |
| 5 | `unit/crypto.test.js` | slugs: 12 Crockford characters, no collisions in 20k draws | All assertions held | **PASS** |
| 6 | `unit/crypto.test.js` | slugs: every alphabet character appears (not predictable or biased to a subset) | All assertions held | **PASS** |
| 7 | `unit/crypto.test.js` | recovery keys: 160 bits, display form round-trips, typos normalised | All assertions held | **PASS** |
| 8 | `unit/crypto.test.js` | owner key hash depends on the server pepper | All assertions held | **PASS** |
| 9 | `unit/crypto.test.js` | form tokens: purpose, scope, age and signature are all enforced | All assertions held | **PASS** |
| 10 | `unit/crypto.test.js` | message encryption: AES-256-GCM round trip, bound to tree, gift and field | All assertions held | **PASS** |
| 11 | `unit/security.test.js` | TOTP: RFC 6238 SHA-1 test vectors (last 6 digits) | All assertions held | **PASS** |
| 12 | `unit/security.test.js` | TOTP: one step of drift either way, codes work once (step must increase), junk refused | All assertions held | **PASS** |
| 13 | `unit/security.test.js` | TOTP secret is stored encrypted and bound to its admin (AAD) | All assertions held | **PASS** |
| 14 | `unit/security.test.js` | admin passwords: scrypt verifier, constant-time check, bounded parameters, length policy | All assertions held | **PASS** |
| 15 | `unit/security.test.js` | proof-of-work: bound to the form token, nonce format strict, difficulty enforced, replay id stable | All assertions held | **PASS** |
| 16 | `unit/security.test.js` | rate-limit arithmetic: hard limits refuse above the limit, soft limits flag, peeks count the current request | All assertions held | **PASS** |
| 17 | `unit/security.test.js` | cron bearer check is exact and constant-time | All assertions held | **PASS** |
| 18 | `unit/security.test.js` | P3-04: TLS settings inside database URLs are refused or stripped; TLS comes only from explicit modes | All assertions held | **PASS** |
| 19 | `unit/security.test.js` | config: CRON_SECRET and POW_BITS are validated | All assertions held | **PASS** |
| 20 | `unit/security.test.js` | admin tree lookup accepts a slug or a full link and nothing else | All assertions held | **PASS** |
| 21 | `unit/security.test.js` | reporter references are keyed 32-byte hashes, the same for one network, never the address | All assertions held | **PASS** |
| 22 | `unit/validation.test.js` | cleanText: trims, NFC-normalises, strips bidi overrides and control characters | All assertions held | **PASS** |
| 23 | `unit/validation.test.js` | cleanText: counts characters (code points), keeps emoji joiners | All assertions held | **PASS** |
| 24 | `unit/validation.test.js` | cleanText: rejects non-strings and lone surrogates | All assertions held | **PASS** |
| 25 | `unit/validation.test.js` | tree: valid input passes, defaults fill optional decorations | All assertions held | **PASS** |
| 26 | `unit/validation.test.js` | tree: name required and limited to 40 characters | All assertions held | **PASS** |
| 27 | `unit/validation.test.js` | tree: unknown enum values and timezones are refused | All assertions held | **PASS** |
| 28 | `unit/validation.test.js` | tree: mass assignment is impossible (only known fields are copied) | All assertions held | **PASS** |
| 29 | `unit/validation.test.js` | gift: anonymous discards any name that was sent | All assertions held | **PASS** |
| 30 | `unit/validation.test.js` | gift: anonymity cannot be forced by extra fields | All assertions held | **PASS** |
| 31 | `unit/validation.test.js` | gift: signed requires a name | All assertions held | **PASS** |
| 32 | `unit/validation.test.js` | gift: message 1..1000 characters | All assertions held | **PASS** |
| 33 | `unit/validation.test.js` | gift: HTML is kept as plain text (escaped on output, never interpreted) | All assertions held | **PASS** |
| 34 | `unit/validation.test.js` | gift: enums and idempotency key are strict | All assertions held | **PASS** |
| 35 | `static/deploy.test.js` | vercel.json: daily purge cron, and security headers on static files (P3-19) | All assertions held | **PASS** |
| 36 | `static/deploy.test.js` | .vercelignore keeps secrets, tests, docs and tooling out of the deployment | All assertions held | **PASS** |
| 37 | `static/deploy.test.js` | robots.txt keeps private and moderation pages out of search engines | All assertions held | **PASS** |
| 38 | `static/deploy.test.js` | P3-14: CI actions are pinned to full commit SHAs | All assertions held | **PASS** |
| 39 | `static/deploy.test.js` | .env.example documents every Phase 3 setting with no values for secrets | All assertions held | **PASS** |
| 40 | `static/deploy.test.js` | dependencies stay pinned to exact versions with integrity hashes | All assertions held | **PASS** |
| 41 | `static/source.test.js` | templates: unescaped output (<%-) is only used for includes and server-built SVG | All assertions held | **PASS** |
| 42 | `static/source.test.js` | templates: no inline styles or inline scripts (the CSP forbids them) | All assertions held | **PASS** |
| 43 | `static/source.test.js` | browser code never builds HTML from strings or evaluates code | All assertions held | **PASS** |
| 44 | `static/source.test.js` | SQL: queries are parameterised (no interpolation except fixed column lists) | All assertions held | **PASS** |
| 45 | `static/source.test.js` | the option lists match the database CHECK constraints exactly | All assertions held | **PASS** |
| 46 | `static/source.test.js` | no secrets are committed: .env is ignored and the example has no values | All assertions held | **PASS** |
| 47 | `sql/integrity-reveal.test.js` | I1 a gift needs a real tree; a gift report must name its own gift's tree (even for the table owner) | All assertions held | **PASS** |
| 48 | `sql/integrity-reveal.test.js` | I2 the retired content fingerprint can be neither written nor read by the app; request_hash is 32 bytes | All assertions held | **PASS** |
| 49 | `sql/integrity-reveal.test.js` | I3 a new gift cannot arrive already opened, and the opening time is set once, after the reveal only | All assertions held | **PASS** |
| 50 | `sql/integrity-reveal.test.js` | C1 (P4-06) a timezone change waits for a gift in flight, then is refused because the gift exists | All assertions held | **PASS** |
| 51 | `sql/integrity-reveal.test.js` | C2 (P4-06) a pause or a deletion during a gift in flight waits for it; nothing is half-stored | All assertions held | **PASS** |
| 52 | `sql/integrity-reveal.test.js` | C3 many gifts at once on one tree: all stored, none blocks another | All assertions held | **PASS** |
| 53 | `sql/integrity-reveal.test.js` | R1 every allowed zone reveals at its own local midnight on 25 December 2026 | All assertions held | **PASS** |
| 54 | `sql/integrity-reveal.test.js` | R2 Africa/Addis_Ababa (UTC+3): sealed at -1 s, open at the exact instant and at +1 s | All assertions held | **PASS** |
| 55 | `sql/integrity-reveal.test.js` | R2 Pacific/Kiritimati (first place on Earth (UTC+14)): sealed at -1 s, open at the exact instant and at +1 s | All assertions held | **PASS** |
| 56 | `sql/integrity-reveal.test.js` | R2 Pacific/Pago_Pago (among the last (UTC-11)): sealed at -1 s, open at the exact instant and at +1 s | All assertions held | **PASS** |
| 57 | `sql/integrity-reveal.test.js` | R2 Australia/Sydney (summer time in December (UTC+11)): sealed at -1 s, open at the exact instant and at +1 s | All assertions held | **PASS** |
| 58 | `sql/integrity-reveal.test.js` | R2 America/Santiago (summer time in December (UTC-3)): sealed at -1 s, open at the exact instant and at +1 s | All assertions held | **PASS** |
| 59 | `sql/integrity-reveal.test.js` | R2 Asia/Kathmandu (UTC+5:45): sealed at -1 s, open at the exact instant and at +1 s | All assertions held | **PASS** |
| 60 | `sql/integrity-reveal.test.js` | R2 America/St_Johns (UTC-3:30): sealed at -1 s, open at the exact instant and at +1 s | All assertions held | **PASS** |
| 61 | `sql/integrity-reveal.test.js` | R2 UTC (UTC): sealed at -1 s, open at the exact instant and at +1 s | All assertions held | **PASS** |
| 62 | `sql/integrity-reveal.test.js` | R3 gifts close at the reveal instant: -1 s accepted, exact refused | All assertions held | **PASS** |
| 63 | `sql/integrity-reveal.test.js` | O1 before the reveal nothing opens and nothing is returned, even with a valid session | All assertions held | **PASS** |
| 64 | `sql/integrity-reveal.test.js` | O2 after the reveal a wrapped gift shows only its wrapping; unwrapping reveals it, once and for good | All assertions held | **PASS** |
| 65 | `sql/integrity-reveal.test.js` | O3 another owner, a revoked session or a forged token get nothing; a gift id from another tree opens nothing | All assertions held | **PASS** |
| 66 | `sql/integrity-reveal.test.js` | O4 a gift removed by moderators disappears from every owner view and cannot be opened | All assertions held | **PASS** |
| 67 | `sql/integrity-reveal.test.js` | O5 (concurrency) ten simultaneous unwraps of one gift: all succeed, one opening time | All assertions held | **PASS** |
| 68 | `sql/integrity-reveal.test.js` | O6 (concurrency) moderation while the owner is opening: never an error, never removed content | All assertions held | **PASS** |
| 69 | `sql/integrity-reveal.test.js` | O7 paging is bounded: at most 100 boxes and 50 memories per call; negative offsets are treated as 0 | All assertions held | **PASS** |
| 70 | `sql/integrity-reveal.test.js` | P1 (P4-02) the purge works in batches and reports when more is left; callers loop until done | All assertions held | **PASS** |
| 71 | `sql/integrity-reveal.test.js` | D1 (P4-14) check-prod-db notices a stored reveal time that no longer matches the time-zone rules | All assertions held | **PASS** |
| 72 | `sql/integrity-reveal.test.js` | M1 the reveal tests above would catch a broken reveal rule | All assertions held | **PASS** |
| 73 | `sql/schema.test.js` | C01 every allowlisted zone yields a reveal inside the CHECK bounds | All assertions held | **PASS** |
| 74 | `sql/schema.test.js` | C02 POSIX and abbreviation strings are not allowlisted | All assertions held | **PASS** |
| 75 | `sql/schema.test.js` | C03/C04 reveal_at is midnight on 25 Dec in the owner timezone | All assertions held | **PASS** |
| 76 | `sql/schema.test.js` | C05 a POSIX timezone is rejected on insert | All assertions held | **PASS** |
| 77 | `sql/schema.test.js` | C06 the app role cannot write reveal_at (insert or update) | All assertions held | **PASS** |
| 78 | `sql/schema.test.js` | C07 the app role cannot read owner_key_hash or key_confirmed_at | All assertions held | **PASS** |
| 79 | `sql/schema.test.js` | the app role cannot UPDATE or DELETE trees or gifts directly | All assertions held | **PASS** |
| 80 | `sql/schema.test.js` | the app role cannot read or modify sessions or rate limits directly | All assertions held | **PASS** |
| 81 | `sql/schema.test.js` | C08 an anonymous gift can never carry a sender name; a signed one must | All assertions held | **PASS** |
| 82 | `sql/schema.test.js` | C09 the same idempotency key stores one gift | All assertions held | **PASS** |
| 83 | `sql/schema.test.js` | C10-C12 the app role cannot read message, sender, anonymity or category | All assertions held | **PASS** |
| 84 | `sql/schema.test.js` | C13 the timezone locks once gifts exist | All assertions held | **PASS** |
| 85 | `sql/schema.test.js` | owner_update_tree changes only the session tree, and validates enums | All assertions held | **PASS** |
| 86 | `sql/schema.test.js` | owner_session resolves only valid sessions | All assertions held | **PASS** |
| 87 | `sql/schema.test.js` | session expiry is capped at 60 days | All assertions held | **PASS** |
| 88 | `sql/schema.test.js` | C14 sealed: nothing comes out on 17 Dec | All assertions held | **PASS** |
| 89 | `sql/schema.test.js` | C15/C16 sealed one second before Addis midnight, and gifts still accepted | All assertions held | **PASS** |
| 90 | `sql/schema.test.js` | C17-C20 opens at Addis midnight, own tree only, anonymous gifts have no sender | All assertions held | **PASS** |
| 91 | `sql/schema.test.js` | C21 gifts are refused from the reveal moment | All assertions held | **PASS** |
| 92 | `sql/schema.test.js` | suspended trees refuse gifts | All assertions held | **PASS** |
| 93 | `sql/schema.test.js` | C22 sign-out revokes the session | All assertions held | **PASS** |
| 94 | `sql/schema.test.js` | C23/C24 recovery: correct key hash starts a session, wrong one does not | All assertions held | **PASS** |
| 95 | `sql/schema.test.js` | key rotation: old key stops working, other sessions are revoked, caller stays | All assertions held | **PASS** |
| 96 | `sql/schema.test.js` | confirm key saved flips only the session tree | All assertions held | **PASS** |
| 97 | `sql/schema.test.js` | C25 rate limits: counted and peeked windows, batched (apply_rate_limits) | All assertions held | **PASS** |
| 98 | `sql/schema.test.js` | delete tree cascades to gifts and sessions; only via the session | All assertions held | **PASS** |
| 99 | `sql/schema.test.js` | Supabase-style API roles get nothing (simulated anon role) | All assertions held | **PASS** |
| 100 | `sql/schema.test.js` | M1 granting message_enc to the app role makes it readable | All assertions held | **PASS** |
| 101 | `sql/schema.test.js` | M2 removing the timezone allowlist check lets XXX-20 through (caught by CHECK bounds) | All assertions held | **PASS** |
| 102 | `sql/schema.test.js` | M3 dropping the anonymity CHECK lets a named anonymous gift in | All assertions held | **PASS** |
| 103 | `sql/schema.test.js` | M4 removing the reveal condition lets sealed gifts out early | All assertions held | **PASS** |
| 104 | `sql/security.test.js` | pause: a paused tree refuses gifts in the database itself; resuming accepts again | All assertions held | **PASS** |
| 105 | `sql/security.test.js` | pause: another owner, a stranger or a revoked session cannot pause a tree | All assertions held | **PASS** |
| 106 | `sql/security.test.js` | gifts are immutable: content, anonymity, tree and design cannot change, even for the table owner | All assertions held | **PASS** |
| 107 | `sql/security.test.js` | replace key: free before the key is confirmed; afterwards the current key is required | All assertions held | **PASS** |
| 108 | `sql/security.test.js` | sign out everywhere ends every session of the tree, the caller included, and nothing else | All assertions held | **PASS** |
| 109 | `sql/security.test.js` | security events: recorded by the database, visible only to that tree's owner, no secrets | All assertions held | **PASS** |
| 110 | `sql/security.test.js` | tree reports: active trees only, one open report per reporter network, no direct table access | All assertions held | **PASS** |
| 111 | `sql/security.test.js` | gift reports: only the owner, only their own gift, only after the reveal | All assertions held | **PASS** |
| 112 | `sql/security.test.js` | proof-of-work challenges are single-use and expire | All assertions held | **PASS** |
| 113 | `sql/security.test.js` | the app role cannot create admins, read admin tables or call CLI-only functions | All assertions held | **PASS** |
| 114 | `sql/security.test.js` | login material exists only for real usernames; disabled admins are flagged | All assertions held | **PASS** |
| 115 | `sql/security.test.js` | a TOTP time step can be used once; disabled admins cannot start sessions | All assertions held | **PASS** |
| 116 | `sql/security.test.js` | owner sessions, forged tokens and nothing at all get no admin answer | All assertions held | **PASS** |
| 117 | `sql/security.test.js` | the queue lists open reports without message text | All assertions held | **PASS** |
| 118 | `sql/security.test.js` | a reported gift can be read only while its report is open, and every read is audited | All assertions held | **PASS** |
| 119 | `sql/security.test.js` | remove / restore / dismiss a reported gift; actions are audited and the owner sees a removal event | All assertions held | **PASS** |
| 120 | `sql/security.test.js` | suspend closes the tree and its reports; delete needs the slug typed again; all audited | All assertions held | **PASS** |
| 121 | `sql/security.test.js` | admin sessions end after 30 idle minutes and after 8 hours at most; sign-out is audited | All assertions held | **PASS** |
| 122 | `sql/security.test.js` | the audit log is append-only: no UPDATE, DELETE or TRUNCATE, not even for the table owner | All assertions held | **PASS** |
| 123 | `sql/security.test.js` | purge: each kind of data goes at its deadline, not before | All assertions held | **PASS** |
| 124 | `sql/security.test.js` | nothing in utt is executable by PUBLIC; new tables grant the app role nothing directly | All assertions held | **PASS** |
| 125 | `integration/backup-restore.test.js` | backup drill: pg_dump, restore into a separate empty database, verify everything | All assertions held | **PASS** |
| 126 | `integration/backup-restore.test.js` | a damaged backup file is detected before anything is restored | All assertions held | **PASS** |
| 127 | `integration/create.test.js` | GET /create shows the form with a signed token, honeypot and timezone list | All assertions held | **PASS** |
| 128 | `integration/create.test.js` | creating a tree: 201, owner cookie, recovery key shown once, verifier stored, reveal computed server-side | All assertions held | **PASS** |
| 129 | `integration/create.test.js` | slugs are unique and unpredictable across many trees | All assertions held | **PASS** |
| 130 | `integration/create.test.js` | ownership fields, slug and reveal time cannot be supplied by the client (mass assignment) | All assertions held | **PASS** |
| 131 | `integration/create.test.js` | invalid input is refused with 422 and nothing is stored | All assertions held | **PASS** |
| 132 | `integration/create.test.js` | HTML in names and greetings is stored as text and escaped on every page | All assertions held | **PASS** |
| 133 | `integration/create.test.js` | CSRF: missing or foreign tokens and cross-site origins are refused | All assertions held | **PASS** |
| 134 | `integration/create.test.js` | a form submitted faster than a person could is asked to try again (no tree made) | All assertions held | **PASS** |
| 135 | `integration/create.test.js` | honeypot submissions are refused | All assertions held | **PASS** |
| 136 | `integration/create.test.js` | one tree per browser: a second create with the owner cookie is refused | All assertions held | **PASS** |
| 137 | `integration/create.test.js` | tree creation: over 5 an hour per network needs a solved challenge; over 30 is refused (429) | All assertions held | **PASS** |
| 138 | `integration/create.test.js` | logs never contain the recovery key, names, session token or raw IP | All assertions held | **PASS** |
| 139 | `integration/gifts.test.js` | GET /send/:slug renders the form with a token and a fresh idempotency key | All assertions held | **PASS** |
| 140 | `integration/gifts.test.js` | anonymous gift: stored encrypted, no name at all, box design saved, count goes up | All assertions held | **PASS** |
| 141 | `integration/gifts.test.js` | signed gift: the name is stored encrypted and bound to this gift | All assertions held | **PASS** |
| 142 | `integration/gifts.test.js` | signed without a name is refused; a missing sender choice is refused | All assertions held | **PASS** |
| 143 | `integration/gifts.test.js` | extra fields cannot change anonymity, target tree, status, id or reveal state | All assertions held | **PASS** |
| 144 | `integration/gifts.test.js` | validation: message length, enums, unknown trees | All assertions held | **PASS** |
| 145 | `integration/gifts.test.js` | an invalid enum on a re-shown form never breaks the page | All assertions held | **PASS** |
| 146 | `integration/gifts.test.js` | HTML in a message is never executed: it is stored as text | All assertions held | **PASS** |
| 147 | `integration/gifts.test.js` | duplicates: the same submission twice stores one gift | All assertions held | **PASS** |
| 148 | `integration/gifts.test.js` | P4-01: the same words from the same network are separate gifts, never silently dropped | All assertions held | **PASS** |
| 149 | `integration/gifts.test.js` | P4-08: the same idempotency key with different content is refused (409), not dropped or overwritten | All assertions held | **PASS** |
| 150 | `integration/gifts.test.js` | concurrent identical submissions still store one gift | All assertions held | **PASS** |
| 151 | `integration/gifts.test.js` | oversized and malformed payloads are refused before any work | All assertions held | **PASS** |
| 152 | `integration/gifts.test.js` | JSON clients get the same rules and a JSON answer | All assertions held | **PASS** |
| 153 | `integration/gifts.test.js` | CSRF and form-token rules apply to gifts | All assertions held | **PASS** |
| 154 | `integration/gifts.test.js` | rate limit: over 20 gifts per network in 10 minutes needs a solved challenge; over 120 is refused (429) | All assertions held | **PASS** |
| 155 | `integration/gifts.test.js` | rate limit: IPv6 addresses in the same /64 share a budget | All assertions held | **PASS** |
| 156 | `integration/gifts.test.js` | P3-03: many people sending the same popular message are never refused | All assertions held | **PASS** |
| 157 | `integration/gifts.test.js` | a suspended tree looks like a missing one | All assertions held | **PASS** |
| 158 | `integration/gifts.test.js` | at the reveal moment gifts close (server clock, owner timezone) | All assertions held | **PASS** |
| 159 | `integration/privacy-ownership.test.js` | visitors never receive messages, sender names, keys or internal ids (HTML, JSON, SVG) | All assertions held | **PASS** |
| 160 | `integration/privacy-ownership.test.js` | the public JSON is an exact allowlist: tree look, count, box designs and times only | All assertions held | **PASS** |
| 161 | `integration/privacy-ownership.test.js` | the tree page renders boxes without fetching or embedding any gift content | All assertions held | **PASS** |
| 162 | `integration/privacy-ownership.test.js` | the owner cannot read gifts before Christmas either (no page or API returns them) | All assertions held | **PASS** |
| 163 | `integration/privacy-ownership.test.js` | after the reveal moment, public pages still never show gift content | All assertions held | **PASS** |
| 164 | `integration/privacy-ownership.test.js` | at rest: messages and names exist only as ciphertext in the database | All assertions held | **PASS** |
| 165 | `integration/privacy-ownership.test.js` | the app database role cannot read ciphertext columns directly | All assertions held | **PASS** |
| 166 | `integration/privacy-ownership.test.js` | logs from creating and gifting contain no message, name, key or raw IP | All assertions held | **PASS** |
| 167 | `integration/privacy-ownership.test.js` | the public link is not a credential: without the owner cookie there is no control | All assertions held | **PASS** |
| 168 | `integration/privacy-ownership.test.js` | forged or stolen-looking cookies do not work | All assertions held | **PASS** |
| 169 | `integration/privacy-ownership.test.js` | owner customisation persists and is scoped to the owner's own tree only | All assertions held | **PASS** |
| 170 | `integration/privacy-ownership.test.js` | timezone is locked once gifts exist (server and database enforce it) | All assertions held | **PASS** |
| 171 | `integration/privacy-ownership.test.js` | recovery: the key restores ownership on a new device; wrong keys and floods are refused | All assertions held | **PASS** |
| 172 | `integration/privacy-ownership.test.js` | a new recovery key revokes the old key and every other device | All assertions held | **PASS** |
| 173 | `integration/privacy-ownership.test.js` | key confirmation is recorded only for the owner | All assertions held | **PASS** |
| 174 | `integration/privacy-ownership.test.js` | sign out ends the session in the database, not just in the browser | All assertions held | **PASS** |
| 175 | `integration/privacy-ownership.test.js` | delete removes the tree and every gift, and needs explicit confirmation | All assertions held | **PASS** |
| 176 | `integration/privacy-ownership.test.js` | missing-tree probing is rate-limited (slug scanning) | All assertions held | **PASS** |
| 177 | `integration/privacy-ownership.test.js` | security headers on pages, JSON and errors | All assertions held | **PASS** |
| 178 | `integration/production-mode.test.js` | https origin: __Host- session cookie with Secure, HSTS and upgrade-insecure-requests | All assertions held | **PASS** |
| 179 | `integration/production-mode.test.js` | the Origin must match the configured https origin exactly | All assertions held | **PASS** |
| 180 | `integration/production-mode.test.js` | static assets exist and are cached; social images are real JPEGs | All assertions held | **PASS** |
| 181 | `integration/reveal.test.js` | one second before the reveal: every reveal page is sealed (403), whatever the client claims | All assertions held | **PASS** |
| 182 | `integration/reveal.test.js` | no session: reveal pages send you to /my-tree, reveal actions are refused (401) | All assertions held | **PASS** |
| 183 | `integration/reveal.test.js` | at the exact reveal instant: the boxes are listed with wrapping only; a wrapped gift shows no content | All assertions held | **PASS** |
| 184 | `integration/reveal.test.js` | unwrapping: the message appears, signed gifts show the sender, anonymous ones never do; reopening works | All assertions held | **PASS** |
| 185 | `integration/reveal.test.js` | the memory book lists opened gifts in the order they were opened, with safe display | All assertions held | **PASS** |
| 186 | `integration/reveal.test.js` | HTML in a message is shown as text, never run | All assertions held | **PASS** |
| 187 | `integration/reveal.test.js` | another owner gets nothing from A's gifts: 404, nothing opened, nothing reported | All assertions held | **PASS** |
| 188 | `integration/reveal.test.js` | reporting a gift after the reveal: stored for moderators, shown to the owner, nothing about the sender | All assertions held | **PASS** |
| 189 | `integration/reveal.test.js` | a gift removed by moderators disappears from the owner's list, page and memory book | All assertions held | **PASS** |
| 190 | `integration/reveal.test.js` | double open: five simultaneous unwraps of one gift all land on it, one opening time | All assertions held | **PASS** |
| 191 | `integration/reveal.test.js` | a tree with no gifts gets a kind page at the reveal, not an error | All assertions held | **PASS** |
| 192 | `integration/reveal.test.js` | pagination: 30 gifts over two pages of boxes, every gift exactly once | All assertions held | **PASS** |
| 193 | `integration/reveal.test.js` | P4-09: counts returned to concurrent senders come from the database after their own insert | All assertions held | **PASS** |
| 194 | `integration/reveal.test.js` | P4-07: a tree deleted while a gift is on its way gives "tree not found" (404), not a server error | All assertions held | **PASS** |
| 195 | `integration/reveal.test.js` | P4-10: database unreachable gives 503 with Retry-After and a request id; no internals | All assertions held | **PASS** |
| 196 | `integration/security-admin.test.js` | unauthenticated and public users get no admin data and can take no admin action | All assertions held | **PASS** |
| 197 | `integration/security-admin.test.js` | an owner cannot become an admin: owner cookies and owner tokens grant nothing | All assertions held | **PASS** |
| 198 | `integration/security-admin.test.js` | login: password and current TOTP code; cookie is HttpOnly, SameSite=Strict, 8 hours; audited | All assertions held | **PASS** |
| 199 | `integration/security-admin.test.js` | login failures look identical; unknown users are not recorded; codes cannot be replayed | All assertions held | **PASS** |
| 200 | `integration/security-admin.test.js` | login limits: 5 per 15 minutes per network, 10 per hour per username across networks | All assertions held | **PASS** |
| 201 | `integration/security-admin.test.js` | admin sessions: one at a time, 30 minutes idle, 8 hours at most, sign-out revokes in the database | All assertions held | **PASS** |
| 202 | `integration/security-admin.test.js` | tree moderation: report, suspend (public 404, owner notice), restore, delete only with confirmation; all audited | All assertions held | **PASS** |
| 203 | `integration/security-admin.test.js` | gift moderation: messages readable only while a report is open, every view audited, anonymous stays anonymous | All assertions held | **PASS** |
| 204 | `integration/security-admin.test.js` | audit log: append-only for everyone, invisible to the app role, shown to admins | All assertions held | **PASS** |
| 205 | `integration/security-admin.test.js` | admin writes are budgeted (120 per 10 minutes per admin) | All assertions held | **PASS** |
| 206 | `integration/security-api.test.js` | inventory: every route in the code is in the reviewed list, and nothing else exists | All assertions held | **PASS** |
| 207 | `integration/security-api.test.js` | inventory: what an anonymous visitor gets from every route (no 5xx, no data behind a role) | All assertions held | **PASS** |
| 208 | `integration/security-api.test.js` | HTTP methods: PUT, PATCH, DELETE and TRACE do nothing anywhere | All assertions held | **PASS** |
| 209 | `integration/security-api.test.js` | CSRF: every state-changing route refuses cross-site requests and missing tokens, even with a valid session | All assertions held | **PASS** |
| 210 | `integration/security-api.test.js` | P3-10: malformed URLs and bodies are client errors (400/413/422), never 500 | All assertions held | **PASS** |
| 211 | `integration/security-api.test.js` | injection: SQL and HTML payloads in every parameter are inert | All assertions held | **PASS** |
| 212 | `integration/security-api.test.js` | no open redirects, SSRF or unsafe deserialisation | All assertions held | **PASS** |
| 213 | `integration/security-api.test.js` | error responses carry no internals (stack traces, SQL, paths) | All assertions held | **PASS** |
| 214 | `integration/security-api.test.js` | admin and cron pages are not exposed to search engines | All assertions held | **PASS** |
| 215 | `integration/security-ops.test.js` | reports: visitors see the link, the owner does not; the form is private and unindexed | All assertions held | **PASS** |
| 216 | `integration/security-ops.test.js` | reports: stored with a keyed network code; repeats and honeypots get the same answer and change nothing | All assertions held | **PASS** |
| 217 | `integration/security-ops.test.js` | reports: validation, forged forms, limits, and missing or suspended trees | All assertions held | **PASS** |
| 218 | `integration/security-ops.test.js` | cron purge: absent without a secret; with one, only the exact bearer token runs it | All assertions held | **PASS** |
| 219 | `integration/security-ops.test.js` | bot signals: three from one network make it solve challenges for the hour; other networks are unaffected | All assertions held | **PASS** |
| 220 | `integration/security-ops.test.js` | a solved challenge works once: the same token and nonce cannot be replayed | All assertions held | **PASS** |
| 221 | `integration/security-ops.test.js` | the gift and create forms carry the puzzle settings and the solver scripts | All assertions held | **PASS** |
| 222 | `integration/security-ops.test.js` | P3-11: two migration runs at once apply each migration exactly once | All assertions held | **PASS** |
| 223 | `integration/security-ops.test.js` | P3-12: check-prod-db passes on a correctly migrated database and catches the test clock | All assertions held | **PASS** |
| 224 | `integration/security-ops.test.js` | P3-12: check-prod-db fails on weakened grants, disabled RLS, public functions and missing TLS | All assertions held | **PASS** |
| 225 | `integration/security-ops.test.js` | moderator CLI: create (no built-in credentials), sign in with the new authenticator, list, disable | All assertions held | **PASS** |
| 226 | `integration/security-ops.test.js` | moderator CLI refuses database URLs that carry TLS settings | All assertions held | **PASS** |
| 227 | `integration/security-ownership.test.js` | missing session: every owner action is refused (401) and nothing changes | All assertions held | **PASS** |
| 228 | `integration/security-ownership.test.js` | invalid session cookies (forged, malformed, oversized, injected) are refused | All assertions held | **PASS** |
| 229 | `integration/security-ownership.test.js` | expired session: refused once its time has passed (database clock) | All assertions held | **PASS** |
| 230 | `integration/security-ownership.test.js` | session cookie: HttpOnly, SameSite=Lax, Path=/, 60 days; a new token after recovery (no fixation) | All assertions held | **PASS** |
| 231 | `integration/security-ownership.test.js` | cross-tree: one owner cannot act on another tree, whatever ids they send | All assertions held | **PASS** |
| 232 | `integration/security-ownership.test.js` | pause gifts: the public page says so, new gifts are refused at every layer, resume restores them | All assertions held | **PASS** |
| 233 | `integration/security-ownership.test.js` | sign out everywhere ends every device, this one included, and is recorded | All assertions held | **PASS** |
| 234 | `integration/security-ownership.test.js` | P3-08: once the key is confirmed, replacing it needs the current key; wrong guesses are limited | All assertions held | **PASS** |
| 235 | `integration/security-ownership.test.js` | P3-08: key replacements are capped at 5 per day per tree; wrong guesses do not use that budget | All assertions held | **PASS** |
| 236 | `integration/security-ownership.test.js` | recovery has no oracle: malformed and wrong keys get the same answer; floods are refused even for the right key | All assertions held | **PASS** |
| 237 | `integration/security-ownership.test.js` | owner writes are budgeted per session (60 per 10 minutes) | All assertions held | **PASS** |
| 238 | `integration/security-ownership.test.js` | a suspended tree: hidden from visitors, the owner sees a notice and keeps control | All assertions held | **PASS** |
| 239 | `integration/security-privacy.test.js` | before the reveal: no page, API or owner reader returns gift content, to anyone | All assertions held | **PASS** |
| 240 | `integration/security-privacy.test.js` | after the reveal: each owner reads only their own tree, decrypted; anonymous gifts carry no sender | All assertions held | **PASS** |
| 241 | `integration/security-privacy.test.js` | manipulated identities fail closed: another tree id cannot decrypt, a forged session reads nothing | All assertions held | **PASS** |
| 242 | `integration/security-privacy.test.js` | reveal is per owner timezone, from the database clock (Addis opens, Pago Pago still sealed) | All assertions held | **PASS** |
| 243 | `integration/security-privacy.test.js` | midnight on 25 December in zones with daylight saving, half-hours and +14 | All assertions held | **PASS** |
| 244 | `integration/security-privacy.test.js` | anonymous senders at every layer: no name stored, network only as a keyed code, nothing in logs | All assertions held | **PASS** |
| 245 | `integration/security-privacy.test.js` | the app role cannot read reports, events, admin data or rate limits directly | All assertions held | **PASS** |
| 246 | `integration/security-privacy.test.js` | cached responses: private pages are never stored, public pages never shared-cached with private data | All assertions held | **PASS** |
| 247 | `integration/security-privacy.test.js` | background jobs reveal nothing: the purge returns counts only | All assertions held | **PASS** |
| 248 | `e2e/reveal.test.js` | at zero the countdown asks the server, and keeps the gifts sealed until the SERVER reaches the reveal | All assertions held | **PASS** |
| 249 | `e2e/reveal.test.js` | a phone clock set to next year reveals nothing: the countdown follows the server clock | All assertions held | **PASS** |
| 250 | `e2e/reveal.test.js` | the sealed page moves on to the gifts by itself once the server reaches the reveal | All assertions held | **PASS** |
| 251 | `e2e/reveal.test.js` | Christmas morning on a phone: open a gift, read it, find it in the memory book; nothing overflows | All assertions held | **PASS** |
| 252 | `e2e/ui.test.js` | full journey in a phone-sized browser: create, preview matches saved tree, share, gift, count | All assertions held | **PASS** |
| 253 | `e2e/ui.test.js` | network inspection: nothing a visitor downloads contains gift content | All assertions held | **PASS** |
| 254 | `e2e/ui.test.js` | no horizontal scrolling at common widths, on every page | All assertions held | **PASS** |
| 255 | `e2e/ui.test.js` | touch targets: buttons, links in nav and choices are at least 44px tall on a phone | All assertions held | **PASS** |
| 256 | `e2e/ui.test.js` | keyboard: skip link, visible focus, radio groups work with arrow keys | All assertions held | **PASS** |
| 257 | `e2e/ui.test.js` | form labels: every visible field has an accessible name | All assertions held | **PASS** |
| 258 | `e2e/ui.test.js` | front-end validation stops an empty gift before it is sent, and explains why | All assertions held | **PASS** |
| 259 | `e2e/ui.test.js` | choosing "anonymous" means the typed name is not even sent | All assertions held | **PASS** |
| 260 | `e2e/ui.test.js` | double-clicking "Place Gift" places one gift | All assertions held | **PASS** |
| 261 | `e2e/ui.test.js` | works without JavaScript: create a tree and leave a gift | All assertions held | **PASS** |
| 262 | `e2e/ui.test.js` | reduced motion: animations and falling snow are switched off | All assertions held | **PASS** |
| 263 | `e2e/ui.test.js` | many gifts: the page draws at most 48 boxes, stays small and shows "+N more" | All assertions held | **PASS** |
| 264 | `e2e/ui.test.js` | proof-of-work: on a flagged network the browser solves the puzzle in a worker and the gift goes through | All assertions held | **PASS** |
| 265 | `e2e/ui.test.js` | proof-of-work without JavaScript: a flagged network gets a clear message, keeps its words, and cannot send (known limitation) | All assertions held | **PASS** |
| 266 | `e2e/ui.test.js` | owner controls and report page work in the browser without console errors | All assertions held | **PASS** |
| 267 | `e2e/ui.test.js` | moderator sign-in and console render without console errors, on a phone too | All assertions held | **PASS** |

---

## L. Remaining risks

Nothing below is critical. Items marked **launch prerequisite** must be done before Gate A.

| # | Risk | Severity | Owner / action |
|---|---|---|---|
| 1 | The production backup and restore drill has not been run. No production exists. | Medium | **Launch prerequisite:** runbook §4 step 7, before Gate A (~20 Dec). |
| 2 | Supabase's own backup retention may be longer than the 14 days the Privacy Policy now states. | Medium | **Launch prerequisite:** the operator checks the plan and aligns it (or the policy text) before launch. |
| 3 | `MESSAGE_KEYS` loss makes every gift unreadable forever, including in backups. | Medium (by design) | The operator stores the keys in a password manager plus one offline copy (runbook §1). |
| 4 | Operator name and contact email (D12) are still missing. | Medium (legal) | **Launch prerequisite** (carried from Phase 3). |
| 5 | Performance was measured on a local cluster with `fsync=off`; hosted latency will be higher. | Low | Measure on a preview deployment with `npm run perf` pointed at a staging database. |
| 6 | The cron budget (8 s) must fit the Vercel function limit of the chosen plan. | Low | Check on deployment. Lower `budgetMs` if needed: work then continues the next day, and `npm run purge` can always finish. |
| 7 | Time-zone rule changes are detected, not corrected automatically. | Low | `check-prod-db` daily from 18 Dec. A recompute needs an approved migration (runbook §6). |
| 8 | A restore brings back trees deleted after the backup was taken. | Low | Runbook §4: reapply the deletions after a restore. |
| 9 | The last page of a 50,000-gift tree's boxes takes 64 ms (`OFFSET`). | Low | Keyset pagination if such trees appear. |
| 10 | The unwrap limit is 600 per 10 minutes per session. An owner with thousands of gifts unwrapping very fast could briefly see a 429. | Low | Tunable in `rate-limits.js`. |
| 11 | Firefox and WebKit browser tests only run in CI. | Low | Check the CI run after the branch is pushed (with approval). |

---

## M. Completion criteria and verdict

| # | Criterion | Status | Evidence |
|---|---|---|---|
| 1 | Schema consistent | Met | B; `check-prod-db` constraint and trigger checks |
| 2 | Relations enforced | Met | composite FK, cascades, I1 orphan count = 0 |
| 3 | Migrations verified | Met (throwaway DBs) | C; applied in every test DB; P3-11; drill |
| 4 | Transaction-safe submissions | Met | D; C2; "P4-07"; "P4-10" (no false success) |
| 5 | Duplicates handled without losing legitimate gifts | Met | P4-01, P4-08, concurrent identical tests |
| 6 | Counts accurate | Met | "P4-09"; `count(*)` at read time |
| 7 | Lifecycle documented | Met | D |
| 8 | Timezone validated | Met | allowlist, C02/C05, R1 |
| 9 | Reveal correct | Met | R2 (8 zones incl. DST, ±1 s), R3 |
| 10 | UTC consistent | Met | `timestamptz` everywhere; one clock (P4-16) |
| 11 | Server-authoritative | Met | E; "one second before…" with client tricks; e2e wrong clock |
| 12 | Pre-reveal inaccessible | Met | G table; O1; HTML / API tests |
| 13 | Post-reveal ownership enforced | Met | O3; "another owner gets nothing" |
| 14 | Anonymity intact | Met | O2; HTTP unwrap test; no placement time returned |
| 15 | Concurrency tested | Met | F table |
| 16 | Deletion verified | Met | H; C2; deletion timings |
| 17 | Backup/recovery documented and tested | Met on throwaway databases; the production drill is a launch prerequisite | I; runbook |
| 18 | Performance measured | Met (local) | J |
| 19 | Tests pass | Met | K: 267/267 |
| 20 | No unresolved critical issue | Met | L has none critical |

### Verdict: **READY WITH DOCUMENTED NON-CRITICAL RISKS**

Phase 5 can start. Before launch, three things in L must happen:
- the production restore drill (1);
- the provider backup retention check (2);
- the operator details (4).

Nothing has been pushed or deployed.
