# Under the Tree: Phase 3 security report

17 December 2026 · branch `phase-3-security`, on top of Phase 2 (commit `68e1645` on `phase-2-core`) · **nothing pushed, nothing deployed**

Companion documents:

| File | What it holds |
|---|---|
| `01-SECURITY-FINDINGS.md` | the audit, written **before** any code change, now with statuses |
| `02-THREAT-MODEL.md` | STRIDE, as built |
| `04-ENDPOINT-INVENTORY.md` | every route, its access rules and what it returns |
| `evidence/` | raw test output, probes and dependency checks |

---

## A. Executive summary

**The audit.** Phase 3 began with an audit of the Phase 2 code: reading every route, migration and security module, and probing a live copy of the app. It found:

- **0 critical, 1 high, 5 medium, 8 low** findings, plus 8 informational.
- **No path to read a sealed message, unmask an anonymous sender, or control someone else's tree.** Those boundaries sit in the database, and the new tests attack them again from every side.

**The real problems were around the core:**

- **No moderation (HIGH).** Nothing let anyone report abuse, review it or take it down.
- **Two rate limits could be turned against users (MEDIUM).**
  - A handful of networks could block gifts to any chosen tree.
  - A common phrase like "Merry Christmas!" could be refused site-wide.
- **Retention promises in the Privacy Policy weren't implemented (MEDIUM).**
- **Database TLS could be switched off silently by a URL parameter (MEDIUM).**

**All 14 findings are fixed, and each fix is verified by a named test.** The main additions:

- **Moderation:**
  - Admin accounts are created only through the CLI, with an scrypt password plus TOTP and an append-only audit log.
  - A public tree-report form; owner gift reports after the reveal.
  - Admins can suspend or delete trees and remove gifts.
  - Admins can read a message only while it has an open report, and every read is audited.
- **Abuse limits that slow people down instead of refusing them:**
  - A proof-of-work puzzle solved in a Web Worker.
  - No per-tree hard cap, so gifts stay unlimited.
- **New owner controls:** pause new gifts, sign out everywhere, a security activity list, and key replacement that requires the current key.
- **A daily retention purge.**
- **A read-only production database checker.**

**Test results.**

| Run | Result |
|---|---|
| Full suite (`npm test`) | **203 / 203 pass** |
| Browser tests (Chromium) | **16 / 16 pass** |
| Every test file run on its own, for the table in §H | **219 / 219 pass** |

**What this report does *not* claim:**

- Firefox and WebKit browser tests were **not run** here (CI runs them).
- `npm audit signatures` was **not run** here (the sandbox blocks sigstore).
- Nothing was checked on a real Vercel or Supabase deployment, because none exists yet.

**Recommendation: READY WITH DOCUMENTED NON-CRITICAL RISKS** (§J).

## B. Findings

The full write-ups (component, description, impact, root cause, correction, verification) are in `01-SECURITY-FINDINGS.md`.

| ID | Severity | Finding | Status |
|---|---|---|---|
| P3-01 | HIGH | No moderation: abuse can't be reported, reviewed or taken down | Fixed, verified |
| P3-02 | MEDIUM | Per-tree hard limit: a few networks can block gifts to any tree | Fixed, verified (no-JS residual, §I) |
| P3-03 | MEDIUM | "Same message" hard limit refuses ordinary people | Fixed, verified |
| P3-04 | MEDIUM | `sslmode` etc. in `DATABASE_URL` silently override TLS | Fixed, verified |
| P3-05 | MEDIUM | Retention promises not implemented | Fixed, verified locally; the real cron is not verified |
| P3-06 | MEDIUM | Shared networks hit hard limits, with no challenge step | Fixed, verified |
| P3-07 | LOW | Ownership events leave no trail | Fixed, verified |
| P3-08 | LOW | A session holder could replace the key and lock the owner out | Fixed, verified |
| P3-09 | LOW | No way to stop new gifts or sign out other devices | Fixed, verified |
| P3-10 | LOW | Malformed URL encoding gives 500 | Fixed, verified |
| P3-11 | LOW | Migration runner has no lock | Fixed, verified |
| P3-12 | LOW | No production database checker | Fixed, verified on test databases |
| P3-13 | LOW | Privacy Policy overstated anonymity | Fixed (text; no legal review) |
| P3-14 | LOW | CI actions pinned by tag | Fixed, verified |
| P3-15 | INFO | Form tokens reusable for 2 h | Documented |
| P3-16 | INFO | Reveal time shows the UTC offset | Disclosed |
| P3-17 | INFO | 60-day owner sessions | Accepted; sign out everywhere added |
| P3-18 | INFO | Cookie `Path=/` (required by `__Host-`) | Accepted |
| P3-19 | INFO | Vercel CDN may skip app headers on static files | Mitigated in config; **not verified live** |
| P3-20 | INFO | `npm audit signatures` | **NOT RUN**; added to CI |
| P3-21 | INFO | OPTIONS answers `200 Allow` | No CORS; none needed |
| P3-22 | INFO | Playwright 1.66 available | Not upgraded (dev only) |

## C. Fixes

| Finding | What changed | Main files |
|---|---|---|
| P3-01 | **Accounts and sessions:** admin tables; CLI create / disable / list; scrypt + TOTP login; one session per admin (8 h absolute, 30 min idle, both in the database). **Reports and actions:** report forms and owner gift reports; a queue without message text; suspend, unsuspend, dismiss, delete (re-type the slug); remove or restore a gift. **Access and audit:** message read only while a report is open; append-only audit log (triggers block UPDATE, DELETE and TRUNCATE). | `db/migrations/0002_security.sql`, `src/routes/admin.js`, `src/routes/reports.js`, `src/security/admin-auth.js`, `scripts/admin.js`, `src/views/admin-*.ejs` |
| P3-02, P3-03, P3-06 | Soft and hard thresholds. Over a soft limit, the request needs a proof-of-work solution: SHA-256 over the form token and a nonce, ≥ 15 leading zero bits by default, single use. `giftPerTree` and `sameMessage` have **no** hard limit. Three bot signals from a network force challenges for an hour. The browser solves the puzzle in a Web Worker while the person writes. | `src/security/rate-limits.js`, `pow.js`, `abuse.js`, `public/js/pow*.js`, `src/routes/gifts.js`, `create.js` |
| P3-04 | TLS settings in database URLs are refused by the config and the scripts, and stripped again by the pool. TLS comes only from `DATABASE_SSL` and `MIGRATIONS_DATABASE_SSL` (`verify` by default in production; `off` is refused there). | `src/db/tls.js`, `src/db/pool.js`, `src/config.js` |
| P3-05 | `utt.purge_expired()` deletes each kind of data at its deadline. It runs from `GET /cron/purge` (bearer `CRON_SECRET`, daily Vercel cron) or `npm run purge`. | migration, `src/routes/cron.js`, `scripts/purge.js`, `vercel.json` |
| P3-07 | `utt.tree_events`, written by the database functions; shown to the owner as "Recent activity". | migration, `src/routes/owner.js`, `my-tree.ejs` |
| P3-08 | `owner_replace_key` needs the current key once the key is confirmed. Wrong guesses: 10/h. Replacements: 5/day. The old `owner_rotate_key` is revoked. | migration, `src/routes/owner.js` |
| P3-09 | Pause / resume new gifts (enforced by the `gifts_guard` trigger); sign out everywhere. | migration, `src/routes/owner.js`, `tree.ejs`, `closed.ejs` |
| P3-10 | Express 4xx errors map to a plain 400. | `src/app.js` |
| P3-11 | `pg_advisory_lock` around migrations; each in its own transaction. | `src/db/migrations.js` |
| P3-12 | `scripts/check-prod-db.js` (`npm run check-prod-db`): 18 read-only checks. | `scripts/check-prod-db.js` |
| P3-13 | Privacy, Safety and Terms rewritten (keyed network code, "not anonymous in the strict sense", reports, moderator access, daily purge, pause, puzzle). | `src/views/privacy.ejs`, `safety.ejs`, `terms.ejs` |
| P3-14 | Actions pinned to full commit SHAs; `npm audit signatures` added. | `.github/workflows/ci.yml` |
| P3-19 | Security headers for static paths in `vercel.json`; `.vercelignore` keeps `.env`, tests, docs and scripts out of uploads. | `vercel.json`, `.vercelignore` |
| Also | Owner write budgets: 120 per tree and 60 per session per 10 min. `/admin` and `/cron/` disallowed in robots.txt; report pages noindex. | `src/routes/owner.js`, `public/robots.txt` |

**Database migration 0002 is additive.** It drops or rewrites no data. It was applied only to throwaway test databases.

## D. Ownership

**Credentials**

| Credential | Generated | Stored | Shown |
|---|---|---|---|
| Recovery key `UTT1-…` | 160 bits: 32 Crockford characters from `crypto.randomInt` | HMAC-SHA256 with `OWNER_KEY_PEPPER` | once, at creation or replacement |
| Owner session | 256 bits | SHA-256 | only in the cookie (HttpOnly) |

- **Never placed in a URL or a log.** The public URL is not a credential.
- **The cookie.** It is `utt_s` (`__Host-utt_s` under https), with:
  - HttpOnly;
  - Secure under https;
  - SameSite=Lax, so the owner can follow their own shared link;
  - Path=/, which `__Host-` requires;
  - 60 days, enforced by the database clock.

**Authorization**

- Every owner action goes through a SECURITY DEFINER function that takes the **token hash** and derives the tree.
- No owner route trusts a tree id from the request.
- Tested across trees: one owner can't read, change, pause, delete or report another tree's gifts, whatever ids they send.

**Session life cycle**

| Event | What happens |
|---|---|
| Recovery | Issues a **new** token (no fixation) and ends the device's previous session |
| Sign out | Ends this session |
| Sign out everywhere | Ends every session of the tree |
| Key replacement | Needs the current key once the key is confirmed; other sessions keep working (P3-17) |

**CSRF:** two layers on every owner write: the Origin / Sec-Fetch-Site check, and a signed form token bound to the purpose and the tree.

**Recovery**

- Limited to 10 per 15 min per network and 2000/h globally, counted **before** the key is checked.
- Every failure (malformed key, wrong key, deleted tree) gets the same message.
- Success is recorded as a tree event.

**If the recovery key is lost** and the owner has no device still signed in, **the tree cannot be recovered**. There is deliberately no bypass:

- no email;
- no admin override;
- no "answer a question" fallback.

An admin can suspend or delete a tree but cannot sign in as its owner. The owner page, the recovery page, the Privacy Policy and the Terms say this.

## E. Privacy

**Sealed messages**

- Messages and signed sender names are encrypted with AES-256-GCM. The AAD binds the tree, gift and field.
- The app's database role can't select the ciphertext columns.

**Before the reveal, no page, API, owner reader or admin view returns content.** The one exception is an admin reading a gift with an open report, and a gift report can only be filed **after** the reveal. Tested by:

- `security-privacy` "before the reveal…";
- e2e "network inspection: nothing a visitor downloads contains gift content".

**The reveal**

- `reveal_at` is computed in the database from the owner's IANA timezone; the only clock is `utt.app_now()`.
- Tested at midnight in Addis Ababa (+3) and Pago Pago (−11), and in zones with daylight saving or unusual offsets: New York, St John's (−3:30), Kathmandu (+5:45), Sydney and Kiritimati (+14).
- A phone's clock changes nothing.

**After the reveal**

- `openGiftsForOwner` decrypts only the session owner's gifts.
- Anonymous gifts carry no sender.
- A manipulated tree id fails to decrypt.

**Anonymous senders**

- No name is stored, and the browser doesn't even send the typed name when "anonymous" is chosen (e2e).
- The network is kept as an HMAC code for 30 days, for abuse handling only.
- Logs carry only keyed tags.
- The Privacy Policy says this is **not** anonymity in the strict sense: the words, legal process and platform logs can still identify someone.

**Caching:** private pages are `no-store`; the tree page is `private, no-cache`; only the landing and legal pages are publicly cacheable.

**Background jobs:** the purge returns counts only. No export exists.

**Retention**

| Data | Deleted |
|---|---|
| Network codes (gifts and reports) | 30 days |
| Rate-limit counters | 48 hours |
| Used puzzle solutions | at their expiry |
| Owner sessions | at expiry, or 1 day after being revoked |
| Admin sessions | when expired, revoked or idle for 30 minutes |
| Everything else (trees, gifts, reports, the audit log) | 31 March 2027 (D8) |

**Fingerprinting:** none beyond the keyed network code. No device IDs, canvas tricks or third-party scripts.

## F. API and database

**API.** `04-ENDPOINT-INVENTORY.md` lists all 38 routes. The inventory test fails if a route is added without review.

- **Methods:** PUT, PATCH, DELETE and TRACE do nothing.
- **CORS:** none.
- **Errors:** generic.

Attack tests run (all pass, §H):

| Attack | Result |
|---|---|
| IDOR / cross-tree | refused |
| SQL injection in every parameter | inert |
| Stored and reflected XSS | escaped; CSP blocks inline |
| CSRF on every write, with and without a session | refused |
| Auth bypass (missing, forged, malformed, oversized, expired cookies) | refused |
| Session fixation | new token |
| Privilege escalation (owner → admin, app role → admin functions) | refused |
| Information disclosure (errors, headers, caches) | none |
| Resource consumption (16 KB bodies, 40 fields, limits) | bounded |
| Deserialisation (`extended: false`, strict JSON) | safe |
| SSRF | no server-side fetch of user URLs |
| Open redirect | only fixed relative redirects |

**Database**

- **The app role.** The app connects as `utt_app`:
  - created NOLOGIN by the migration; a database administrator gives it LOGIN and a password;
  - not superuser, createrole, createdb, bypassrls or replication;
  - SELECT only on non-secret columns;
  - no UPDATE or DELETE on trees or gifts;
  - no access to reports, events, admin data, rate limits or the audit log.
- **Functions.**
  - All writes go through SECURITY DEFINER functions with `search_path` pinned to `pg_catalog, utt`.
  - Nothing in `utt` is executable by PUBLIC.
  - RLS is enabled on every table.
- **`npm run check-prod-db` verifies all of this.** Run on a freshly migrated database: all 15 applicable checks pass, and 3 are N/A locally (Supabase roles, Data API exposure, TLS). Evidence: `evidence/check-prod-db.txt`. Tests prove it fails on weakened grants, disabled RLS, PUBLIC functions, the test clock and missing TLS.
- **It has not been run against Supabase**, because the project doesn't exist yet. It is a Gate A step.

## G. Admin

**Accounts**

- Created only by `npm run admin create <name>`, run by a person with the database owner URL.
- **No built-in or default credentials exist.**
- The CLI asks for the password twice, hidden, and refuses passwords that:
  - are shorter than 12 or longer than 200 characters;
  - contain the username.
- It then shows a TOTP QR code in the terminal and requires a correct code before saving.
- `disable` and `list` exist. Disabling ends the admin's sessions.

**Login**

- Password (scrypt, N=2^17) **and** a current TOTP code; ±1 step of drift; each step usable once.
- One generic error for every failure; unknown usernames are checked against a dummy hash, so timing is similar.
- Limits: 5 per 15 min per network, 10/h per username, 100/h overall.

**Session**

- Cookie `__Host-utt_admin`: HttpOnly, Secure, SameSite=Strict.
- 8 h absolute, 30 min idle, both enforced in the database.
- One session per admin; sign-out revokes it in the database.

**Authorization**

- Every admin route checks the admin session in the database on every request.
- Writes also need an `admin` form token bound to the admin, and a budget of 120 per 10 min.
- Owner cookies grant nothing.
- `/admin` and `/cron/` are not in any public API, are disallowed in robots.txt and send `noindex`.

**Audit**

- Every login, failure, logout, gift view, suspension, deletion, removal, restore and dismissal writes a row **inside the same database function**, so no action can skip it.
- Rows hold ids, slugs and previous statuses, never message text.
- The log is append-only for everyone, including the table owner, except during the 2027-03-31 purge.

## H. Tests

**Two separate runs**

- **Full suite.** `npm test` runs unit, static, SQL and integration tests in one process: **203 tests, 203 pass, 0 fail** (`evidence/npm-test.tap`). `npm run test:e2e` with Chromium: **16 tests, 16 pass** (`evidence/e2e-chromium.tap`).
- **Per file, for the table below.** Every test file was then run **on its own**: **219 tests (= 203 + 16), 219 pass, 0 fail, 0 skipped, 0 cancelled** (`evidence/per-file/*.tap`).

In the table:

- The test name states the expected behaviour.
- "All assertions held" means every assertion in that test ran and passed. The assertions are in the test files.
- Database tests run against throwaway PostgreSQL 16 databases created and dropped by the test helpers. No production data exists or was touched.

### H.1 Per suite

| Suite file | Tests | Pass | Fail | Skipped | Cancelled |
|---|---|---|---|---|---|
| `test/unit/config.test.js` | 4 | 4 | 0 | 0 | 0 |
| `test/unit/crypto.test.js` | 6 | 6 | 0 | 0 | 0 |
| `test/unit/security.test.js` | 11 | 11 | 0 | 0 | 0 |
| `test/unit/validation.test.js` | 13 | 13 | 0 | 0 | 0 |
| `test/static/deploy.test.js` | 6 | 6 | 0 | 0 | 0 |
| `test/static/source.test.js` | 6 | 6 | 0 | 0 | 0 |
| `test/sql/schema.test.js` | 31 | 31 | 0 | 0 | 0 |
| `test/sql/security.test.js` | 21 | 21 | 0 | 0 | 0 |
| `test/integration/create.test.js` | 12 | 12 | 0 | 0 | 0 |
| `test/integration/gifts.test.js` | 19 | 19 | 0 | 0 | 0 |
| `test/integration/privacy-ownership.test.js` | 19 | 19 | 0 | 0 | 0 |
| `test/integration/production-mode.test.js` | 3 | 3 | 0 | 0 | 0 |
| `test/integration/security-admin.test.js` | 10 | 10 | 0 | 0 | 0 |
| `test/integration/security-api.test.js` | 9 | 9 | 0 | 0 | 0 |
| `test/integration/security-ops.test.js` | 12 | 12 | 0 | 0 | 0 |
| `test/integration/security-ownership.test.js` | 12 | 12 | 0 | 0 | 0 |
| `test/integration/security-privacy.test.js` | 9 | 9 | 0 | 0 | 0 |
| `e2e-ui.tap` | 16 | 16 | 0 | 0 | 0 |
| **Total** | **219** | **219** | **0** | **0** | **0** |

### H.2 Every test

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
| 47 | `sql/schema.test.js` | C01 every allowlisted zone yields a reveal inside the CHECK bounds | All assertions held | **PASS** |
| 48 | `sql/schema.test.js` | C02 POSIX and abbreviation strings are not allowlisted | All assertions held | **PASS** |
| 49 | `sql/schema.test.js` | C03/C04 reveal_at is midnight on 25 Dec in the owner timezone | All assertions held | **PASS** |
| 50 | `sql/schema.test.js` | C05 a POSIX timezone is rejected on insert | All assertions held | **PASS** |
| 51 | `sql/schema.test.js` | C06 the app role cannot write reveal_at (insert or update) | All assertions held | **PASS** |
| 52 | `sql/schema.test.js` | C07 the app role cannot read owner_key_hash or key_confirmed_at | All assertions held | **PASS** |
| 53 | `sql/schema.test.js` | the app role cannot UPDATE or DELETE trees or gifts directly | All assertions held | **PASS** |
| 54 | `sql/schema.test.js` | the app role cannot read or modify sessions or rate limits directly | All assertions held | **PASS** |
| 55 | `sql/schema.test.js` | C08 an anonymous gift can never carry a sender name; a signed one must | All assertions held | **PASS** |
| 56 | `sql/schema.test.js` | C09 the same idempotency key stores one gift | All assertions held | **PASS** |
| 57 | `sql/schema.test.js` | C10-C12 the app role cannot read message, sender, anonymity or category | All assertions held | **PASS** |
| 58 | `sql/schema.test.js` | C13 the timezone locks once gifts exist | All assertions held | **PASS** |
| 59 | `sql/schema.test.js` | owner_update_tree changes only the session tree, and validates enums | All assertions held | **PASS** |
| 60 | `sql/schema.test.js` | owner_session resolves only valid sessions | All assertions held | **PASS** |
| 61 | `sql/schema.test.js` | session expiry is capped at 60 days | All assertions held | **PASS** |
| 62 | `sql/schema.test.js` | C14 sealed: nothing comes out on 17 Dec | All assertions held | **PASS** |
| 63 | `sql/schema.test.js` | C15/C16 sealed one second before Addis midnight, and gifts still accepted | All assertions held | **PASS** |
| 64 | `sql/schema.test.js` | C17-C20 opens at Addis midnight, own tree only, anonymous gifts have no sender | All assertions held | **PASS** |
| 65 | `sql/schema.test.js` | C21 gifts are refused from the reveal moment | All assertions held | **PASS** |
| 66 | `sql/schema.test.js` | suspended trees refuse gifts | All assertions held | **PASS** |
| 67 | `sql/schema.test.js` | C22 sign-out revokes the session | All assertions held | **PASS** |
| 68 | `sql/schema.test.js` | C23/C24 recovery: correct key hash starts a session, wrong one does not | All assertions held | **PASS** |
| 69 | `sql/schema.test.js` | key rotation: old key stops working, other sessions are revoked, caller stays | All assertions held | **PASS** |
| 70 | `sql/schema.test.js` | confirm key saved flips only the session tree | All assertions held | **PASS** |
| 71 | `sql/schema.test.js` | C25 rate limits: counted and peeked windows, batched (apply_rate_limits) | All assertions held | **PASS** |
| 72 | `sql/schema.test.js` | delete tree cascades to gifts and sessions; only via the session | All assertions held | **PASS** |
| 73 | `sql/schema.test.js` | Supabase-style API roles get nothing (simulated anon role) | All assertions held | **PASS** |
| 74 | `sql/schema.test.js` | M1 granting message_enc to the app role makes it readable | All assertions held | **PASS** |
| 75 | `sql/schema.test.js` | M2 removing the timezone allowlist check lets XXX-20 through (caught by CHECK bounds) | All assertions held | **PASS** |
| 76 | `sql/schema.test.js` | M3 dropping the anonymity CHECK lets a named anonymous gift in | All assertions held | **PASS** |
| 77 | `sql/schema.test.js` | M4 removing the reveal condition lets sealed gifts out early | All assertions held | **PASS** |
| 78 | `sql/security.test.js` | pause: a paused tree refuses gifts in the database itself; resuming accepts again | All assertions held | **PASS** |
| 79 | `sql/security.test.js` | pause: another owner, a stranger or a revoked session cannot pause a tree | All assertions held | **PASS** |
| 80 | `sql/security.test.js` | gifts are immutable: content, anonymity, tree and design cannot change, even for the table owner | All assertions held | **PASS** |
| 81 | `sql/security.test.js` | replace key: free before the key is confirmed; afterwards the current key is required | All assertions held | **PASS** |
| 82 | `sql/security.test.js` | sign out everywhere ends every session of the tree, the caller included, and nothing else | All assertions held | **PASS** |
| 83 | `sql/security.test.js` | security events: recorded by the database, visible only to that tree's owner, no secrets | All assertions held | **PASS** |
| 84 | `sql/security.test.js` | tree reports: active trees only, one open report per reporter network, no direct table access | All assertions held | **PASS** |
| 85 | `sql/security.test.js` | gift reports: only the owner, only their own gift, only after the reveal | All assertions held | **PASS** |
| 86 | `sql/security.test.js` | proof-of-work challenges are single-use and expire | All assertions held | **PASS** |
| 87 | `sql/security.test.js` | the app role cannot create admins, read admin tables or call CLI-only functions | All assertions held | **PASS** |
| 88 | `sql/security.test.js` | login material exists only for real usernames; disabled admins are flagged | All assertions held | **PASS** |
| 89 | `sql/security.test.js` | a TOTP time step can be used once; disabled admins cannot start sessions | All assertions held | **PASS** |
| 90 | `sql/security.test.js` | owner sessions, forged tokens and nothing at all get no admin answer | All assertions held | **PASS** |
| 91 | `sql/security.test.js` | the queue lists open reports without message text | All assertions held | **PASS** |
| 92 | `sql/security.test.js` | a reported gift can be read only while its report is open, and every read is audited | All assertions held | **PASS** |
| 93 | `sql/security.test.js` | remove / restore / dismiss a reported gift; actions are audited and the owner sees a removal event | All assertions held | **PASS** |
| 94 | `sql/security.test.js` | suspend closes the tree and its reports; delete needs the slug typed again; all audited | All assertions held | **PASS** |
| 95 | `sql/security.test.js` | admin sessions end after 30 idle minutes and after 8 hours at most; sign-out is audited | All assertions held | **PASS** |
| 96 | `sql/security.test.js` | the audit log is append-only: no UPDATE, DELETE or TRUNCATE, not even for the table owner | All assertions held | **PASS** |
| 97 | `sql/security.test.js` | purge: each kind of data goes at its deadline, not before | All assertions held | **PASS** |
| 98 | `sql/security.test.js` | nothing in utt is executable by PUBLIC; new tables grant the app role nothing directly | All assertions held | **PASS** |
| 99 | `integration/create.test.js` | GET /create shows the form with a signed token, honeypot and timezone list | All assertions held | **PASS** |
| 100 | `integration/create.test.js` | creating a tree: 201, owner cookie, recovery key shown once, verifier stored, reveal computed server-side | All assertions held | **PASS** |
| 101 | `integration/create.test.js` | slugs are unique and unpredictable across many trees | All assertions held | **PASS** |
| 102 | `integration/create.test.js` | ownership fields, slug and reveal time cannot be supplied by the client (mass assignment) | All assertions held | **PASS** |
| 103 | `integration/create.test.js` | invalid input is refused with 422 and nothing is stored | All assertions held | **PASS** |
| 104 | `integration/create.test.js` | HTML in names and greetings is stored as text and escaped on every page | All assertions held | **PASS** |
| 105 | `integration/create.test.js` | CSRF: missing or foreign tokens and cross-site origins are refused | All assertions held | **PASS** |
| 106 | `integration/create.test.js` | a form submitted faster than a person could is asked to try again (no tree made) | All assertions held | **PASS** |
| 107 | `integration/create.test.js` | honeypot submissions are refused | All assertions held | **PASS** |
| 108 | `integration/create.test.js` | one tree per browser: a second create with the owner cookie is refused | All assertions held | **PASS** |
| 109 | `integration/create.test.js` | tree creation: over 5 an hour per network needs a solved challenge; over 30 is refused (429) | All assertions held | **PASS** |
| 110 | `integration/create.test.js` | logs never contain the recovery key, names, session token or raw IP | All assertions held | **PASS** |
| 111 | `integration/gifts.test.js` | GET /send/:slug renders the form with a token and a fresh idempotency key | All assertions held | **PASS** |
| 112 | `integration/gifts.test.js` | anonymous gift: stored encrypted, no name at all, box design saved, count goes up | All assertions held | **PASS** |
| 113 | `integration/gifts.test.js` | signed gift: the name is stored encrypted and bound to this gift | All assertions held | **PASS** |
| 114 | `integration/gifts.test.js` | signed without a name is refused; a missing sender choice is refused | All assertions held | **PASS** |
| 115 | `integration/gifts.test.js` | extra fields cannot change anonymity, target tree, status, id or reveal state | All assertions held | **PASS** |
| 116 | `integration/gifts.test.js` | validation: message length, enums, unknown trees | All assertions held | **PASS** |
| 117 | `integration/gifts.test.js` | an invalid enum on a re-shown form never breaks the page | All assertions held | **PASS** |
| 118 | `integration/gifts.test.js` | HTML in a message is never executed: it is stored as text | All assertions held | **PASS** |
| 119 | `integration/gifts.test.js` | duplicates: the same submission twice stores one gift | All assertions held | **PASS** |
| 120 | `integration/gifts.test.js` | duplicates: the same text again from the same network within 24h is stored once, answered the same way | All assertions held | **PASS** |
| 121 | `integration/gifts.test.js` | concurrent identical submissions still store one gift | All assertions held | **PASS** |
| 122 | `integration/gifts.test.js` | oversized and malformed payloads are refused before any work | All assertions held | **PASS** |
| 123 | `integration/gifts.test.js` | JSON clients get the same rules and a JSON answer | All assertions held | **PASS** |
| 124 | `integration/gifts.test.js` | CSRF and form-token rules apply to gifts | All assertions held | **PASS** |
| 125 | `integration/gifts.test.js` | rate limit: over 20 gifts per network in 10 minutes needs a solved challenge; over 120 is refused (429) | All assertions held | **PASS** |
| 126 | `integration/gifts.test.js` | rate limit: IPv6 addresses in the same /64 share a budget | All assertions held | **PASS** |
| 127 | `integration/gifts.test.js` | P3-03: many people sending the same popular message are never refused | All assertions held | **PASS** |
| 128 | `integration/gifts.test.js` | a suspended tree looks like a missing one | All assertions held | **PASS** |
| 129 | `integration/gifts.test.js` | at the reveal moment gifts close (server clock, owner timezone) | All assertions held | **PASS** |
| 130 | `integration/privacy-ownership.test.js` | visitors never receive messages, sender names, keys or internal ids (HTML, JSON, SVG) | All assertions held | **PASS** |
| 131 | `integration/privacy-ownership.test.js` | the public JSON is an exact allowlist: tree look, count, box designs and times only | All assertions held | **PASS** |
| 132 | `integration/privacy-ownership.test.js` | the tree page renders boxes without fetching or embedding any gift content | All assertions held | **PASS** |
| 133 | `integration/privacy-ownership.test.js` | the owner cannot read gifts before Christmas either (no page or API returns them) | All assertions held | **PASS** |
| 134 | `integration/privacy-ownership.test.js` | after the reveal moment, public pages still never show gift content | All assertions held | **PASS** |
| 135 | `integration/privacy-ownership.test.js` | at rest: messages and names exist only as ciphertext in the database | All assertions held | **PASS** |
| 136 | `integration/privacy-ownership.test.js` | the app database role cannot read ciphertext columns directly | All assertions held | **PASS** |
| 137 | `integration/privacy-ownership.test.js` | logs from creating and gifting contain no message, name, key or raw IP | All assertions held | **PASS** |
| 138 | `integration/privacy-ownership.test.js` | the public link is not a credential: without the owner cookie there is no control | All assertions held | **PASS** |
| 139 | `integration/privacy-ownership.test.js` | forged or stolen-looking cookies do not work | All assertions held | **PASS** |
| 140 | `integration/privacy-ownership.test.js` | owner customisation persists and is scoped to the owner's own tree only | All assertions held | **PASS** |
| 141 | `integration/privacy-ownership.test.js` | timezone is locked once gifts exist (server and database enforce it) | All assertions held | **PASS** |
| 142 | `integration/privacy-ownership.test.js` | recovery: the key restores ownership on a new device; wrong keys and floods are refused | All assertions held | **PASS** |
| 143 | `integration/privacy-ownership.test.js` | a new recovery key revokes the old key and every other device | All assertions held | **PASS** |
| 144 | `integration/privacy-ownership.test.js` | key confirmation is recorded only for the owner | All assertions held | **PASS** |
| 145 | `integration/privacy-ownership.test.js` | sign out ends the session in the database, not just in the browser | All assertions held | **PASS** |
| 146 | `integration/privacy-ownership.test.js` | delete removes the tree and every gift, and needs explicit confirmation | All assertions held | **PASS** |
| 147 | `integration/privacy-ownership.test.js` | missing-tree probing is rate-limited (slug scanning) | All assertions held | **PASS** |
| 148 | `integration/privacy-ownership.test.js` | security headers on pages, JSON and errors | All assertions held | **PASS** |
| 149 | `integration/production-mode.test.js` | https origin: __Host- session cookie with Secure, HSTS and upgrade-insecure-requests | All assertions held | **PASS** |
| 150 | `integration/production-mode.test.js` | the Origin must match the configured https origin exactly | All assertions held | **PASS** |
| 151 | `integration/production-mode.test.js` | static assets exist and are cached; social images are real JPEGs | All assertions held | **PASS** |
| 152 | `integration/security-admin.test.js` | unauthenticated and public users get no admin data and can take no admin action | All assertions held | **PASS** |
| 153 | `integration/security-admin.test.js` | an owner cannot become an admin: owner cookies and owner tokens grant nothing | All assertions held | **PASS** |
| 154 | `integration/security-admin.test.js` | login: password and current TOTP code; cookie is HttpOnly, SameSite=Strict, 8 hours; audited | All assertions held | **PASS** |
| 155 | `integration/security-admin.test.js` | login failures look identical; unknown users are not recorded; codes cannot be replayed | All assertions held | **PASS** |
| 156 | `integration/security-admin.test.js` | login limits: 5 per 15 minutes per network, 10 per hour per username across networks | All assertions held | **PASS** |
| 157 | `integration/security-admin.test.js` | admin sessions: one at a time, 30 minutes idle, 8 hours at most, sign-out revokes in the database | All assertions held | **PASS** |
| 158 | `integration/security-admin.test.js` | tree moderation: report, suspend (public 404, owner notice), restore, delete only with confirmation; all audited | All assertions held | **PASS** |
| 159 | `integration/security-admin.test.js` | gift moderation: messages readable only while a report is open, every view audited, anonymous stays anonymous | All assertions held | **PASS** |
| 160 | `integration/security-admin.test.js` | audit log: append-only for everyone, invisible to the app role, shown to admins | All assertions held | **PASS** |
| 161 | `integration/security-admin.test.js` | admin writes are budgeted (120 per 10 minutes per admin) | All assertions held | **PASS** |
| 162 | `integration/security-api.test.js` | inventory: every route in the code is in the reviewed list, and nothing else exists | All assertions held | **PASS** |
| 163 | `integration/security-api.test.js` | inventory: what an anonymous visitor gets from every route (no 5xx, no data behind a role) | All assertions held | **PASS** |
| 164 | `integration/security-api.test.js` | HTTP methods: PUT, PATCH, DELETE and TRACE do nothing anywhere | All assertions held | **PASS** |
| 165 | `integration/security-api.test.js` | CSRF: every state-changing route refuses cross-site requests and missing tokens, even with a valid session | All assertions held | **PASS** |
| 166 | `integration/security-api.test.js` | P3-10: malformed URLs and bodies are client errors (400/413/422), never 500 | All assertions held | **PASS** |
| 167 | `integration/security-api.test.js` | injection: SQL and HTML payloads in every parameter are inert | All assertions held | **PASS** |
| 168 | `integration/security-api.test.js` | no open redirects, SSRF or unsafe deserialisation | All assertions held | **PASS** |
| 169 | `integration/security-api.test.js` | error responses carry no internals (stack traces, SQL, paths) | All assertions held | **PASS** |
| 170 | `integration/security-api.test.js` | admin and cron pages are not exposed to search engines | All assertions held | **PASS** |
| 171 | `integration/security-ops.test.js` | reports: visitors see the link, the owner does not; the form is private and unindexed | All assertions held | **PASS** |
| 172 | `integration/security-ops.test.js` | reports: stored with a keyed network code; repeats and honeypots get the same answer and change nothing | All assertions held | **PASS** |
| 173 | `integration/security-ops.test.js` | reports: validation, forged forms, limits, and missing or suspended trees | All assertions held | **PASS** |
| 174 | `integration/security-ops.test.js` | cron purge: absent without a secret; with one, only the exact bearer token runs it | All assertions held | **PASS** |
| 175 | `integration/security-ops.test.js` | bot signals: three from one network make it solve challenges for the hour; other networks are unaffected | All assertions held | **PASS** |
| 176 | `integration/security-ops.test.js` | a solved challenge works once: the same token and nonce cannot be replayed | All assertions held | **PASS** |
| 177 | `integration/security-ops.test.js` | the gift and create forms carry the puzzle settings and the solver scripts | All assertions held | **PASS** |
| 178 | `integration/security-ops.test.js` | P3-11: two migration runs at once apply each migration exactly once | All assertions held | **PASS** |
| 179 | `integration/security-ops.test.js` | P3-12: check-prod-db passes on a correctly migrated database and catches the test clock | All assertions held | **PASS** |
| 180 | `integration/security-ops.test.js` | P3-12: check-prod-db fails on weakened grants, disabled RLS, public functions and missing TLS | All assertions held | **PASS** |
| 181 | `integration/security-ops.test.js` | moderator CLI: create (no built-in credentials), sign in with the new authenticator, list, disable | All assertions held | **PASS** |
| 182 | `integration/security-ops.test.js` | moderator CLI refuses database URLs that carry TLS settings | All assertions held | **PASS** |
| 183 | `integration/security-ownership.test.js` | missing session: every owner action is refused (401) and nothing changes | All assertions held | **PASS** |
| 184 | `integration/security-ownership.test.js` | invalid session cookies (forged, malformed, oversized, injected) are refused | All assertions held | **PASS** |
| 185 | `integration/security-ownership.test.js` | expired session: refused once its time has passed (database clock) | All assertions held | **PASS** |
| 186 | `integration/security-ownership.test.js` | session cookie: HttpOnly, SameSite=Lax, Path=/, 60 days; a new token after recovery (no fixation) | All assertions held | **PASS** |
| 187 | `integration/security-ownership.test.js` | cross-tree: one owner cannot act on another tree, whatever ids they send | All assertions held | **PASS** |
| 188 | `integration/security-ownership.test.js` | pause gifts: the public page says so, new gifts are refused at every layer, resume restores them | All assertions held | **PASS** |
| 189 | `integration/security-ownership.test.js` | sign out everywhere ends every device, this one included, and is recorded | All assertions held | **PASS** |
| 190 | `integration/security-ownership.test.js` | P3-08: once the key is confirmed, replacing it needs the current key; wrong guesses are limited | All assertions held | **PASS** |
| 191 | `integration/security-ownership.test.js` | P3-08: key replacements are capped at 5 per day per tree; wrong guesses do not use that budget | All assertions held | **PASS** |
| 192 | `integration/security-ownership.test.js` | recovery has no oracle: malformed and wrong keys get the same answer; floods are refused even for the right key | All assertions held | **PASS** |
| 193 | `integration/security-ownership.test.js` | owner writes are budgeted per session (60 per 10 minutes) | All assertions held | **PASS** |
| 194 | `integration/security-ownership.test.js` | a suspended tree: hidden from visitors, the owner sees a notice and keeps control | All assertions held | **PASS** |
| 195 | `integration/security-privacy.test.js` | before the reveal: no page, API or owner reader returns gift content, to anyone | All assertions held | **PASS** |
| 196 | `integration/security-privacy.test.js` | after the reveal: each owner reads only their own tree, decrypted; anonymous gifts carry no sender | All assertions held | **PASS** |
| 197 | `integration/security-privacy.test.js` | manipulated identities fail closed: another tree id cannot decrypt, a forged session reads nothing | All assertions held | **PASS** |
| 198 | `integration/security-privacy.test.js` | reveal is per owner timezone, from the database clock (Addis opens, Pago Pago still sealed) | All assertions held | **PASS** |
| 199 | `integration/security-privacy.test.js` | midnight on 25 December in zones with daylight saving, half-hours and +14 | All assertions held | **PASS** |
| 200 | `integration/security-privacy.test.js` | anonymous senders at every layer: no name stored, network only as a keyed code, nothing in logs | All assertions held | **PASS** |
| 201 | `integration/security-privacy.test.js` | the app role cannot read reports, events, admin data or rate limits directly | All assertions held | **PASS** |
| 202 | `integration/security-privacy.test.js` | cached responses: private pages are never stored, public pages never shared-cached with private data | All assertions held | **PASS** |
| 203 | `integration/security-privacy.test.js` | background jobs reveal nothing: the purge returns counts only | All assertions held | **PASS** |
| 204 | `e2e-ui.tap` | full journey in a phone-sized browser: create, preview matches saved tree, share, gift, count | All assertions held | **PASS** |
| 205 | `e2e-ui.tap` | network inspection: nothing a visitor downloads contains gift content | All assertions held | **PASS** |
| 206 | `e2e-ui.tap` | no horizontal scrolling at common widths, on every page | All assertions held | **PASS** |
| 207 | `e2e-ui.tap` | touch targets: buttons, links in nav and choices are at least 44px tall on a phone | All assertions held | **PASS** |
| 208 | `e2e-ui.tap` | keyboard: skip link, visible focus, radio groups work with arrow keys | All assertions held | **PASS** |
| 209 | `e2e-ui.tap` | form labels: every visible field has an accessible name | All assertions held | **PASS** |
| 210 | `e2e-ui.tap` | front-end validation stops an empty gift before it is sent, and explains why | All assertions held | **PASS** |
| 211 | `e2e-ui.tap` | choosing "anonymous" means the typed name is not even sent | All assertions held | **PASS** |
| 212 | `e2e-ui.tap` | double-clicking "Place Gift" places one gift | All assertions held | **PASS** |
| 213 | `e2e-ui.tap` | works without JavaScript: create a tree and leave a gift | All assertions held | **PASS** |
| 214 | `e2e-ui.tap` | reduced motion: animations and falling snow are switched off | All assertions held | **PASS** |
| 215 | `e2e-ui.tap` | many gifts: the page draws at most 48 boxes, stays small and shows "+N more" | All assertions held | **PASS** |
| 216 | `e2e-ui.tap` | proof-of-work: on a flagged network the browser solves the puzzle in a worker and the gift goes through | All assertions held | **PASS** |
| 217 | `e2e-ui.tap` | proof-of-work without JavaScript: a flagged network gets a clear message, keeps its words, and cannot send (known limitation) | All assertions held | **PASS** |
| 218 | `e2e-ui.tap` | owner controls and report page work in the browser without console errors | All assertions held | **PASS** |
| 219 | `e2e-ui.tap` | moderator sign-in and console render without console errors, on a phone too | All assertions held | **PASS** |

### H.3 Not run

These are **not** counted as passing.

| Check | Expected | Actual | Result |
|---|---|---|---|
| Browser tests in Firefox | 16 pass | not run: only Chromium is installed here; the CI matrix runs Firefox | **NOT RUN** |
| Browser tests in WebKit | 16 pass | not run (as above) | **NOT RUN** |
| `npm audit signatures` | all registry signatures valid | not run: the sandbox proxy blocks `tuf-repo-cdn.sigstore.dev`; added to CI | **NOT RUN** |
| Security headers on static files from the Vercel CDN (P3-19) | headers from `vercel.json` present | no deployment exists | **NOT RUN** |
| Vercel cron calls `/cron/purge` daily | 200 with counts | no deployment exists | **NOT RUN** |
| `npm run check-prod-db` on Supabase | all checks pass, TLS verified | no Supabase project exists | **NOT RUN** |
| Admin TOTP with a real authenticator app | code accepted | tests compute codes per RFC 6238 (and check the RFC test vectors); no phone app was used | **NOT RUN** |
| Load test of the reveal peak | no errors at expected peak | not in scope for Phase 3 (Phase 5) | **NOT RUN** |

### H.4 Manual probes

These are in addition to the tests. The probe scripts are not part of the suite.

| Probe | Expected | Actual | Result |
|---|---|---|---|
| Bad percent-encoding in a URL | 400, no 500 | 400, no stack trace | PASS |
| 25 senders, the same text, 25 trees | none refused | 20 asked for the puzzle; 0 refused after solving | PASS |
| 300 solved gifts to one tree from 300 networks, then a genuine sender | the genuine sender gets through | 429 without the puzzle, 303 with it | PASS |
| `npm run check-prod-db` / `npm run purge` on a fresh database | all checks pass; purge returns counts | 15 PASS, 3 N/A; counts only | PASS |

Evidence: `evidence/audit-probes-after.txt`, `evidence/check-prod-db.txt`.

### H.5 Dependencies

- `npm audit`: **0 vulnerabilities**, both with and without dev dependencies.
- `npm outdated`: only Playwright 1.63 → 1.66 (dev only).
- Evidence: `evidence/dependencies.txt`.

## I. Remaining vulnerabilities and risks

None is critical or high. Each is either a deliberate trade-off or needs a real deployment to close.

| # | Risk | Severity | Why it remains | What reduces it |
|---|---|---|---|---|
| R1 | **Senders without JavaScript can't pass a puzzle.** On a flagged network, or to a tree or phrase over its soft limit, they are asked to wait. | LOW | The puzzle needs JS; without it the soft limit acts like a short hard limit | Clear message, the text is kept; affects only bursts; e2e-tested. A no-JS fallback could come later |
| R2 | The proof-of-work slows bots but doesn't stop a determined one | LOW | It's a speed bump by design (D9); no CAPTCHA vendor, no fingerprinting | Hard per-network limits, admin removal, owner pause |
| R3 | An attacker can **lock the admin out** for an hour (10 wrong logins per username) | LOW | Trade-off against password guessing | The CLI works regardless; Phase 6 alerting |
| R4 | A compromised app process could forge admin sessions (passwords are verified in the app) | MEDIUM in theory | Moving verification into the database would put scrypt in SQL | Every admin action is still audited, and message reads need an open report |
| R5 | The database owner can disable triggers (audit log, gift immutability) | LOW | Owners can always do this in PostgreSQL | Keep the Supabase owner password with one person; Supabase logs |
| R6 | A stolen owner session lasts up to 60 days; recovery doesn't end other sessions | LOW | Owners must come back at Christmas; P3-17 | Sign out everywhere, event list |
| R7 | The reveal time reveals the owner's UTC offset | INFO | Inherent to a countdown | Disclosed |
| R8 | Form tokens reusable for 2 h | INFO | Stateless tokens | CSRF and limits still apply |
| R9 | Static-file headers and the purge cron not verified on Vercel | LOW until checked | No deployment | Phase 6 must check live headers and the first cron run |
| R10 | `check-prod-db` not run on Supabase | MEDIUM until run | No project yet | **Gate A step:** run it before launch |
| R11 | `npm audit signatures` not run | LOW | Sandbox blocks sigstore | Runs in CI |
| R12 | Firefox and WebKit not tested locally | LOW | Only Chromium here | CI matrix |
| R13 | The moderators' audit log is deleted with everything else on 2027-03-31 | INFO | D8 says all data goes then | Disclosed in the Privacy Policy |
| R14 | Policy text has had **no legal review**; **operator name and contact email (D12) are still missing** | MEDIUM for launch | Needs the owner's details | Must be filled before launch (production config refuses to start without `OPERATOR_NAME` and `CONTACT_EMAIL`) |

## J. Recommendation

**READY WITH DOCUMENTED NON-CRITICAL RISKS**

**Why:**

- Every finding is fixed and every fix is verified by a named test that passes.
- No critical or high risk remains.
- The core promises hold under attack:
  - sealed until midnight in the owner's own timezone;
  - anonymous senders unknown to the owner;
  - nobody controls a tree but its owner.

**Before launch** (not blockers for starting Phase 4, the reveal engine):

1. **D12:** set the operator name and contact email (`OPERATOR_NAME`, `CONTACT_EMAIL`).
2. Create the Supabase project. Run `npm run migrate`, then `npm run check-prod-db`, and get **all PASS** with TLS verified.
3. Deploy a preview to Vercel. Check the static-file headers (P3-19) and the first `/cron/purge` run.
4. Create the first moderator with `npm run admin create <name>` and test sign-in with a real authenticator app.
5. Let CI run once to cover Firefox, WebKit and `npm audit signatures`.
