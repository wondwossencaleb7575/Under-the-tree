# Under the Tree: Phase 3 security audit findings

17 December 2026 · audited code: commit `68e1645` (Phase 2) on branch `phase-2-core`

This audit was written **before any Phase 3 code change**, as the Phase 3 prompt asks. It covers what I read and what I actually ran:

- **Code read:** every route, the database migration, every security module, configuration, the deployment files, CI and the dependency tree.
- **Probes run:** live HTTP probes against a throwaway copy of the app and database (script: see §3).
- **Not done:** I assumed nothing about Phase 2 controls I hadn't tested.

**Status, updated at the end of Phase 3:** every finding below names the tests that prove its fix. All 219 tests pass (each test file run on its own: `evidence/per-file/`). `03-PHASE-3-SECURITY-REPORT.md` has the full results and the residual risks.

## Summary

| Severity | Count | IDs |
|---|---|---|
| Critical | 0 | none |
| High | 1 | P3-01 |
| Medium | 5 | P3-02, P3-03, P3-04, P3-05, P3-06 |
| Low | 8 | P3-07 to P3-14 |
| Informational | 8 | P3-15 to P3-22 |

**No critical findings.** No path was found to read a sealed message, to learn an anonymous sender, or to control another person's tree. Those boundaries are enforced in the database (column grants and SECURITY DEFINER functions keyed by the session-token hash), and the Phase 2 tests already exercised them. Phase 3 re-tests them and adds the attack cases the prompt lists.

## 1. Findings

### P3-01 · HIGH · No moderation: abuse can't be reported, reviewed or taken down

| | |
|---|---|
| Component | whole application (no admin area, no report route, no audit log) |
| Description | The Phase 1 design (Gate A) requires: anyone can report a tree; owners can report gifts after the reveal; an administrator can suspend trees and remove gifts; every admin action is audited. None of this exists. The `status` columns exist, but no code path changes them. |
| Impact | A tree with a hateful name or greeting, or a gift used for harassment, can only be removed by someone running SQL by hand as the database owner. That is slow, error-prone and leaves no audit trail. The Safety page promises the operator will act on reports. |
| Root cause | Phase 2 scope ended before moderation, as planned. |
| Correction | Build the approved Phase 1 design: <br>• **Accounts:** CLI-only admin creation; scrypt password plus TOTP. <br>• **Session:** `__Host-utt_admin` cookie (SameSite=Strict, 8 h absolute, 30 min idle). <br>• **Login limits:** per network and per username. <br>• **Reports:** a public tree-report form, and an owner gift-report function. <br>• **Admin powers:** a queue of reported items only; suspend, unsuspend or delete a tree; remove or restore a gift; dismiss reports. <br>• **Message access:** an admin can read a gift's message only when it has an open report, and that read is audited. <br>• **Audit log:** append-only (no UPDATE or DELETE grant, plus a trigger). |
| Verification | Admin tests: unauthenticated, public visitor, tree owner, forged or expired or idle session, wrong password or code, code replay, CSRF, unauthorised action, rate limits, audit row per action, audit log cannot be changed or deleted. |
| Status | **Fixed, verified.** Tests: all 10 in `integration/security-admin.test.js`; the 10 tests of the "administrators" suite in `sql/security.test.js` (no app access to admin tables, TOTP single use, idle and absolute expiry, read only while a report is open, append-only log); `integration/security-ops.test.js` (report form, moderator CLI); e2e "moderator sign-in and console". Every test passes. |

### P3-02 · MEDIUM · The per-tree hard limit lets a few networks block gifts to any tree

| | |
|---|---|
| Component | `src/routes/gifts.js`, `src/security/rate-limits.js` (`giftPerTree` 200 per 10 min, hard) |
| Description | **Probe:** I sent 230 gifts to one tree from 230 addresses. The tree refused gifts from request 200 onward, and **a genuine sender afterwards got 429**. The per-network cap is 30, so 7 addresses are enough. Refused requests still count, and the window renews every 10 minutes. |
| Impact | Targeted denial of service: a bully can stop people leaving gifts for a chosen person until Christmas, using a handful of mobile connections or VPN exits. |
| Root cause | The per-tree limit is a hard refusal. The Phase 1 design had it as a *soft* limit that triggers a challenge (D9), which Phase 2 deferred. |
| Correction | Per-tree becomes soft only: over it, senders must solve a proof-of-work challenge, and genuine senders still get through. There is no per-tree hard cap (gifts are unlimited). Also give owners **Pause new gifts**, and admins gift removal. |
| Verification | Re-run the flood: after it, a genuine sender who solves the challenge still places a gift. |
| Status | **Fixed, verified.** `giftPerTree` is soft only (no hard limit). Tests: `integration/gifts.test.js` (a flooded tree: an unsolved sender is challenged and a solved sender gets 303). Probe after the fix (`evidence/audit-probes-after.txt`): 300 solved gifts from 300 networks, then a genuine sender got 303 with the puzzle solved. **Residual:** on a flooded tree, a sender without JavaScript cannot solve the puzzle (see report §I). |

### P3-03 · MEDIUM · The "same message on many trees" limit refuses ordinary people

| | |
|---|---|
| Component | `sameMessageEverywhere` (20 per 10 min, hard, keyed by the normalised text) |
| Description | **Probe:** 25 different people on 25 different networks each sent "Merry Christmas!" to 25 different trees. **5 were refused with 429.** |
| Impact | On Christmas Eve, the busiest moment, anyone sending a common short message is refused. Someone can also pre-block a phrase site-wide. |
| Root cause | A spam heuristic was implemented as a hard refusal, not as an escalation. |
| Correction | Make it soft: a challenge, never a refusal. |
| Verification | 25 senders of the same text all succeed; those over the soft limit had to solve a challenge. |
| Status | **Fixed, verified.** `sameMessage` is soft only. Test: `integration/gifts.test.js` P3-03 (25 senders, same text, 25 trees: 0 refused). Probe after the fix: 20 of 25 were asked for the puzzle and 0 were refused after solving it. |

### P3-04 · MEDIUM · Database TLS can be silently turned off by `DATABASE_URL`

| | |
|---|---|
| Component | `src/db/pool.js`, `src/config.js`, `scripts/migrate.js` |
| Description | `pg` merges options from the connection string *over* the options in code. **Probe:** with `DATABASE_SSL=verify`, these query strings give the following TLS settings: <br>• `?sslmode=disable`: `ssl: false` <br>• `?sslmode=no-verify`: `{ rejectUnauthorized: false }` <br>• `?sslmode=require`: `{}`, and the configured CA is dropped. <br>Production config "requires TLS" and passes anyway. `scripts/migrate.js` sets no TLS at all, so it uses whatever the URL says (default: none). |
| Impact | One copied connection-string suffix sends the app's or the owner role's database password, session hashes, key verifiers and ciphertext over the internet unencrypted or unverified. A common fix for certificate errors, `sslmode=no-verify`, silently disables verification. |
| Root cause | TLS settings were validated in one place but accepted in two. |
| Correction | **Policy:** refuse TLS parameters inside any database URL (config error naming the variable, never the value). Strip them in the pool as a second layer. **Scripts:** migrate, admin and check scripts get the same TLS policy: verify by default, `off` only for localhost or when explicitly set. |
| Verification | Unit tests: each `ssl*` parameter is refused, and the pool's effective TLS options are checked. |
| Status | **Fixed, verified.** The config and every script refuse `sslmode`, `ssl*`, `requiressl` and `uselibpqcompat` in database URLs, and the pool strips them again as a second layer (`src/db/tls.js`). TLS comes only from `DATABASE_SSL` / `MIGRATIONS_DATABASE_SSL` (`verify` by default in production; `off` is refused there). Tests: `unit/security.test.js` P3-04; `integration/security-ops.test.js` "moderator CLI refuses database URLs that carry TLS settings". |

### P3-05 · MEDIUM · The privacy promises on retention aren't implemented

| | |
|---|---|
| Component | database (no purge), Privacy Policy |
| Description | **Promised:** <br>• rate-limit counters kept "up to one day"; <br>• everything deleted on 31 March 2027; <br>• (Phase 1 decision D8) network fingerprints on gifts cleared after 30 days. <br>**Implemented:** no job deletes anything. Expired sessions, revoked sessions and counters are kept forever. |
| Impact | The Privacy Policy is false from day two (counters), and from about 19 January 2027 (fingerprints). Data minimisation fails, so a later database leak holds more than promised. |
| Root cause | The purge job was planned for Phase 3. |
| Correction | **Database function** `utt.purge_expired()` deletes or clears: <br>• expired and revoked sessions; <br>• counters older than 48 h; <br>• used challenges; <br>• gift and reporter fingerprints after 30 days; <br>• all trees, gifts, reports, events and audit rows from 31 March 2027. <br>**Triggering:** a daily Vercel Cron call to `GET /cron/purge` with `Authorization: Bearer CRON_SECRET`, plus a manual script. Correct the Privacy Policy wording. |
| Verification | SQL tests with a simulated clock (each category before and after its deadline); route tests (no secret, wrong secret, right secret). |
| Status | **Fixed, verified locally.** `utt.purge_expired()` plus `GET /cron/purge` (bearer `CRON_SECRET`) and `npm run purge`. Tests: `sql/security.test.js` "purge: each kind of data goes at its deadline, not before"; `integration/security-ops.test.js` "cron purge"; `integration/security-privacy.test.js` "background jobs reveal nothing". **Not verified:** that Vercel cron actually calls it (no deployment exists). |

### P3-06 · MEDIUM · Shared networks hit hard limits, with no challenge step

| | |
|---|---|
| Component | `giftPerIp` (30 per 10 min, hard), `createPerIp` (10 per hour, hard) |
| Description | Many Ethiopian mobile and school users share one public IP (finding UTT-008). Every limit is a hard 429. The approved design (D9) puts a proof-of-work challenge at soft limits and keeps hard limits high. |
| Impact | Legitimate users on busy carrier networks are refused at peak, while a determined bot with many addresses isn't slowed. |
| Root cause | Escalation was deferred from Phase 2. |
| Correction | A self-hosted proof-of-work: SHA-256 over the signed form token, solved in a Web Worker while the person types, and single-use. **Soft limits:** a challenge is required. **Hard limits:** higher. **Repeat bot signals** from one network (honeypot, forged tokens, bad challenges) require a challenge for an hour. |
| Verification | Tests: under the soft limit, no challenge is needed; over it, a missing, wrong or replayed solution is refused; a valid one passes. Repeat bot signals switch on the challenge; hard limits still answer 429 with `Retry-After`. Browser test: the real page solves and submits. |
| Status | **Fixed, verified.** Soft limits now require a single-use proof-of-work solution, solved in a Web Worker. Tests: `unit/security.test.js` (proof-of-work); `sql/security.test.js` (single use, expiry); `integration/security-ops.test.js` (replay refused, bot signals); `integration/create.test.js` and `gifts.test.js` (soft then hard); e2e (solved in the browser; no-JS limitation shown). **Residual:** this slows bots down but does not stop a determined one. |

### P3-07 · LOW · Ownership events leave no audit trail

| | |
|---|---|
| Component | `/recover`, `/my-tree/recovery-key`, sign-out |
| Description | Recoveries and key rotations are app-log lines with no tree reference. Nobody, the owner included, can see that the tree was recovered on another device. |
| Impact | If a recovery key leaks, the owner has no signal that someone else signed in. |
| Correction | Add a `utt.tree_events` table written by the database functions: created, recovered, key replaced, signed out everywhere, gifts paused or resumed. No IPs and no secrets. The owner sees the recent list on My tree. |
| Verification | Tests: each event is recorded once, appears only to that tree's owner, and holds no secret. |
| Status | **Fixed, verified.** Table `utt.tree_events`, written by the database functions themselves, shown to the owner as "Recent activity". Tests: `sql/security.test.js` "security events"; `integration/security-ownership.test.js` "sign out everywhere … is recorded". |

### P3-08 · LOW · Whoever holds a session can take over the tree for good

| | |
|---|---|
| Component | `POST /my-tree/recovery-key` |
| Description | Issuing a new recovery key needs only the session. It also signs out every other device. A person who borrows or steals an unlocked browser can lock the real owner out permanently. |
| Impact | Tree takeover by anyone with brief device access. Cookie theft by script is already blocked (HttpOnly and a strict CSP). |
| Correction | Once the owner has confirmed saving the key, replacing it requires typing the current key, with attempts rate-limited. Before confirmation, the Phase 1 rule stands (a missed save can be fixed). |
| Verification | Tests: confirmed owner without the key, refused; with a wrong key, refused; with the right key, works. Unconfirmed owner, works. Attempts are rate-limited. |
| Status | **Fixed, verified.** Once the key is confirmed, `owner_replace_key` requires the current key (wrong guesses limited to 10/hour; at most 5 replacements/day). Tests: `sql/security.test.js` "replace key"; two P3-08 tests in `integration/security-ownership.test.js`. The old `owner_rotate_key` is revoked from the app role. |

### P3-09 · LOW · Owners can't stop new gifts or sign out other devices

| | |
|---|---|
| Component | owner area |
| Description | The Phase 3 prompt lists "disable future submissions" as an owner power, and the architecture lists "sign out everywhere". Neither exists. |
| Impact | An owner being spammed has no immediate defence, and an owner who fears a device was compromised must rotate their key to sign it out. |
| Correction | **Pause new gifts:** a toggle, enforced by the `gifts_guard` trigger as well as the route. **Sign out everywhere.** Both are recorded as events. |
| Verification | Tests: a paused tree refuses gifts at the route and at the database; another owner can't pause it; sign-out-everywhere revokes every session. |
| Status | **Fixed, verified.** Pause/resume new gifts (enforced in `gifts_guard`), and sign out everywhere. Tests: `sql/security.test.js` (pause ×2, sign out everywhere); `integration/security-ownership.test.js` (pause, sign out everywhere); e2e "owner controls". |

### P3-10 · LOW · A malformed URL produces a 500 and an error-level log

| | |
|---|---|
| Component | the error handler in `src/app.js` |
| Description | **Probe:** `GET /tree/%E0%A4%A` returns **500** and logs `unhandled_error`. There is no stack trace or detail in the response. |
| Impact | Monitoring noise, and an easy way to fill error logs. |
| Correction | Treat client errors raised by Express or its parsers (status 400–499) as `400 bad_request`. |
| Verification | Test: bad encodings return 400 with no error-level log line. |
| Status | **Fixed, verified.** Other 4xx errors from Express are mapped to a plain 400. Test: `integration/security-api.test.js` P3-10. Probe after the fix: malformed percent-encoding gives 400. |

### P3-11 · LOW · The migration runner has no lock

| | |
|---|---|
| Component | `src/db/migrations.js` |
| Description | Two migration runs at once can both apply the same file. Each runs in a transaction, but the second fails late or interleaves. |
| Correction | Hold a PostgreSQL advisory lock for the whole run. |
| Verification | Test: two concurrent runs, so one waits and applies nothing. |
| Status | **Fixed, verified.** Migrations take `pg_advisory_lock` and apply in one transaction each. Test: `integration/security-ops.test.js` P3-11 (two concurrent runs apply each migration exactly once). |

### P3-12 · LOW · The production database check the design relies on doesn't exist

| | |
|---|---|
| Component | `scripts/check-prod-db.js` (named in migration 0001 and the Phase 1 plan) |
| Description | The design makes "the production clock is `now()`" and "the API roles can reach nothing" mandatory pre-launch checks. The script that checks them was never written. |
| Impact | A test-only clock or a stray privilege could reach production unnoticed. |
| Correction | Write the script. It checks: <br>• the clock function definition; <br>• no test schema; <br>• grants to PUBLIC, `anon`, `authenticated` and `service_role`; <br>• the app role's attributes and secret-column access; <br>• RLS on every table; <br>• migration checksums; <br>• that the connection uses TLS; <br>• that `utt` isn't an exposed Supabase API schema. |
| Verification | Test: it passes on a correctly migrated database and fails on each of several deliberately broken ones. |
| Status | **Fixed, verified on test databases.** `scripts/check-prod-db.js` (read-only). Tests: two P3-12 tests in `integration/security-ops.test.js` (passes on a correct database; fails on weakened grants, disabled RLS, PUBLIC functions, the test clock, missing TLS). **Not run** against the real Supabase database (it doesn't exist yet). |

### P3-13 · LOW · The Privacy Policy overstates how anonymous the network fingerprint is

| | |
|---|---|
| Component | `src/views/privacy.ejs` |
| Description | It calls the stored network value "one-way" and says the IP isn't stored. That is true, but a keyed hash of an IPv4 address can be matched by whoever holds the key by trying all about 4.3 billion addresses. The policy also doesn't say the fingerprint is cleared after 30 days. |
| Impact | An honesty problem in a privacy promise (the Phase 3 prompt: "do not claim absolute anonymity"). |
| Correction | Say plainly that the operator, holding the key, could link a fingerprint to an address, and that it is cleared after 30 days. Also describe reports, owner security events and the admin audit log. |
| Verification | Review of the page text against the code (purge tests prove the 30 days). |
| Status | **Fixed (text).** Privacy Policy, Safety and Terms rewritten: the network code is "not anonymous in the strict sense", "Anonymous does not mean untraceable", and reports, moderator access and the daily purge are described. Reviewed by reading; there's no automated test of the wording, and **it has had no legal review**. |

### P3-14 · LOW · CI actions are pinned by tag, not by commit

| | |
|---|---|
| Component | `.github/workflows/ci.yml` (`actions/checkout@v4`, `actions/setup-node@v4`) |
| Description | A moved tag would run different code in CI. The workflow is read-only and holds no secrets, so the impact is limited to CI results. |
| Correction | Pin to full commit SHAs, keeping the tag as a comment. |
| Status | **Fixed, verified.** Both actions are pinned to full commit SHAs (looked up with `git ls-remote`; `gh api` was blocked). Test: `static/deploy.test.js` P3-14. |

### Informational

| ID | Finding | Action |
|---|---|---|
| P3-15 | **Gift and create form tokens are reusable for 2 hours.** This is stateless by design. Each use still passes rate limits, and with P3-06 every challenged request needs a new single-use solution. | Documented |
| P3-16 | **The reveal time shown to visitors reveals the owner's UTC offset** (a rough region). This is inherent to a public countdown. | Stated in the Privacy Policy |
| P3-17 | **Owner sessions last 60 days with no idle timeout.** This is deliberate: most trees are made 1–4 weeks before Christmas, and owners must come back on the day. The cookie is HttpOnly, SameSite=Lax and `__Host-` under https. Sessions can be revoked one by one, by key replacement, or (new) everywhere. | Accepted; documented |
| P3-18 | **The session cookie uses `Path=/`.** The `__Host-` prefix *requires* `Path=/`, and it gives the stronger guarantee (subdomains and plain http can't set or overwrite the cookie). The cookie is also needed on `/tree/:slug`, `/create` and `/api/me`. Path isn't a security boundary inside one origin. | Accepted; documented |
| P3-19 | **Vercel may serve `public/` from its CDN**, without the app's security headers. This is unverified until the first deploy. | **Mitigated in config:** `vercel.json` sets nosniff, CORP, CSP, Referrer-Policy and HSTS on the static paths, and `.vercelignore` keeps `.env`, tests, docs and scripts out of uploads (test: `static/deploy.test.js`). **NOT verified on a real deployment**; Phase 6 must check the live headers. |
| P3-20 | **`npm audit signatures` could not run here:** the sandbox blocks the sigstore host. `npm audit` shows 0 vulnerabilities, all 111 lockfile packages carry sha512 integrity from registry.npmjs.org, and none has an install script. | **NOT RUN.** Added as a CI step (`npm audit signatures`); it runs on the first CI run after a push. |
| P3-21 | **OPTIONS answers `200 Allow: POST`.** No CORS headers are ever sent (probed with a foreign Origin), so other sites can't read responses. | None needed |
| P3-22 | **Playwright 1.63 → 1.66 is available.** It is a dev-only dependency pinned to the browsers installed here. | Not upgraded (no security fix involved) |

## 2. Verified as working (no finding)

Each of these was probed or read; the Phase 3 test suite turns them into permanent tests.

- **No open redirect.** Probed `//evil.example`, `/\evil.example`, and directory redirects; the only redirect is `/css` → `/css/`, which is relative.
- **No path traversal** (`/%2e%2e/package.json`, `/..%2f.env`, `/js/../../package.json`) and no dotfiles: all 404.
- **No prototype pollution** from JSON or form bodies (`__proto__`, `constructor[prototype]`).
- **No session fixation.** A planted cookie before recovery is replaced by a new server-generated token, and owners never get a token they didn't receive from the server.
- **The `Host` and `X-Forwarded-Host` headers are never reflected.** Every absolute URL uses the configured `APP_ORIGIN`; `trust proxy` is off.
- **CORS is closed:** no `Access-Control-Allow-*` header on any response.
- **Unsupported methods:** PUT, PATCH and DELETE give 404; Node itself refuses TRACE.
- **Caching:** every owner, recovery, form and API response is `no-store`. The tree page is `private, no-cache`, so it can't sit in a shared cache. Only the landing and legal pages are publicly cacheable, and they carry no personal data.
- **Malformed and wrong-type bodies:** malformed JSON gives 400 with only a request id; arrays and `text/plain` give 403. A 6 KB cookie is ignored safely.
- **Dependencies:** 4 direct production dependencies (express, ejs, pg, qrcode); `npm audit` shows 0 vulnerabilities; no install scripts; the lockfile's integrity is complete.
- **Credentials:**
  - Slugs, recovery keys and session tokens come from `crypto.randomInt` and `randomBytes`.
  - Only HMAC (pepper) or SHA-256 verifiers are stored.
  - The app role can't select verifier or ciphertext columns.
  - No credential appears in any URL, log line or error.

## 3. How the probes were run

The script is kept with the evidence at `docs/phase-3/evidence/audit-probes.txt`. It starts the real app on a throwaway database with random keys, sends each attack request, and prints status, headers and flags. No production system or real data exists or was touched.
