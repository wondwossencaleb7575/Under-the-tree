# Under the Tree: Phase 6 final audit

Date: 18 December 2026. Branch: `phase-6-launch`, created from `phase-5-admin` (`02f9ce9`).

Scope: every phase report (1–5), the code, the four migrations, the tests, the CI history on GitHub and the deployment configuration. This audit was done **before** any Phase 6 fix. Every PASS below names the evidence behind it, and no area is marked PASS because the code for it merely exists.

---

## 1. Area table

| Area | Status | Findings and evidence |
|---|---|---|
| **Frontend** | **PASS after fix** (verified in all three browsers by CI after the push, §2) | Chromium e2e passes, 22/22 (Phase 5 evidence). **But every CI run on GitHub failed on WebKit** (§2): 4 of the 5 failures were test races, and 1 was a real Safari focus bug (radio choices had no visible focus ring when moved with the arrow keys). Both are fixed in this branch. WebKit can only be re-verified by CI after an approved push. |
| **Backend** | **PASS** | `npm test`: 286/286 pass (`evidence/npm-test-phase-6-audit.tap`, run in this audit). It covers Express 5 async errors, central error pages, config validation that refuses unsafe production settings, and the same rules for no-JS and JS clients. |
| **Database** | **PASS (code) · NOT VERIFIED (production)** | Four forward-only migrations with checksums. The `utt_app` role has column-level grants only. RLS is on every table; SECURITY DEFINER functions pin `search_path`. One clock (`utt.app_now()`) and one reveal rule (`utt.reveal_reached()`). `scripts/check-prod-db.js` checks grants on a live database. **No production database exists yet**, so production grants, backups and recovery are unverified. |
| **Ownership** | **PASS** | The owner key is hashed with a pepper and shown once. Sessions are hashed server-side. `__Host-` cookie in production, HttpOnly, SameSite=Lax. Every owner write checks the session in SQL. Tests: `privacy-ownership`, `security-owner`, `security-api` (another owner's session, forged tokens, CSRF Origin check). |
| **Tree creation** | **PASS, Low gap** | Validation, a unique 12-character slug, form token with a minimum age, honeypot, abuse gate. A repeat POST after success gets 409 "already" (no second tree). **Low:** with JavaScript off, a fast double-click *before* the first response sets the cookie can create two trees; with JavaScript on, `data-once` blocks the second click. Recorded; not fixed (no data harm, one extra empty tree). |
| **Gift submission** | **PASS** | Signed and anonymous, 7 categories, 4×8×4×5 designs, empty message refused, 1,000 characters enforced in the database and the server (not only the browser), idempotency key, duplicate-content window, rate limits per network and per tree, proof-of-work when a network is over a soft limit. Tests: `gifts`, `security-abuse`, `integrity-reveal`, e2e double-click. |
| **Reveal security** | **PASS, 2 test gaps** | The server decides with the database clock; the client clock only changes the countdown display. Covered before Phase 6: −1 s and exact instant over HTTP; SQL boundaries for DST zones (Sydney, Santiago), UTC+14 (Kiritimati), UTC−11 (Pago Pago); invalid timezones refused; a phone clock set a year ahead (e2e); no content in any pre-reveal response. **Gaps:** no explicit +1 s HTTP test, and no browser-clock-*backward* test. Added in Phase 6 (see validation). |
| **Admin security** | **PASS** | Admins are created by CLI only: scrypt password + TOTP, one-time TOTP step, 8 h absolute and 30 min idle sessions, `SameSite=Strict` cookie, `__Host-` in production. Every admin function checks the session in SQL, and every action is audited in the same transaction (append-only, invisible to the app role). A gift message is visible only on an active report's review page, and each view is audited. Tests: `security-admin`, `admin-dashboard`, `moderation-ops`. |
| **Moderation** | **PASS** | Owner gift reports after the reveal, public tree reports, statuses (open, reviewing, actioned, dismissed), required reasons, restore, moderator pause the owner can't lift, maintenance mode. Same tests as above, plus an e2e keyboard-only action. |
| **Privacy** | **PASS, 1 blocker** | No third-party scripts, analytics, fonts or trackers (CSP `default-src 'self'`). Messages and sender names encrypted with AES-256-GCM. Network codes are keyed hashes, erased after 30 days. All data deleted on 31 March 2027. The privacy page is honest that anonymous is "not the same as untraceable". **Blocker:** the operator name and contact email (D12) are not set; production refuses to start without them, and the legal pages need them. |
| **Performance** | **PASS with documented limits** | Measured in this audit (`evidence/perf-phase-6.txt`, `evidence/perf-admin-phase-6.txt`). A public tree with 50,000 gifts: page p95 under 20 ms locally. Admin overview with 50,000 trees and 500,000 gifts: p50 274 ms, because it counts whole tables; this grows linearly (see §4). |
| **Deployment** | **FAIL (not yet deployable)** | The config exists and is checked by tests: `vercel.json`, `api/index.js`, the cron, static headers, the production config rules. But: (1) **CI has never been green** (§2); (2) operator identity missing (D12); (3) no domain; (4) no production database, so no backup has been configured or tested. None of these is a code vulnerability, but each one blocks launch. |

---

## 2. Critical audit finding: CI never passed

Checked read-only with `gh run list` and `gh run view` on `wondwossencaleb7575/Under-the-tree`.

- Every workflow run on `phase-2-core`, `phase-3-security` and `phase-4-reveal` ended as **failure**.
- In each run, `test` (`npm ci`, `npm audit`, `npm audit signatures`, `npm test`), `e2e (chromium)` and `e2e (firefox)` **passed**. Only **`e2e (webkit)`** failed.
- Phase 4 WebKit log: 15 pass, 5 fail.

| # | Failing WebKit test | Root cause | Kind | Fix (this branch) |
|---|---|---|---|---|
| 2 | countdown shows `08` hours | The test froze the server clock exactly on an hour boundary. WebKit ticks once immediately, so it correctly showed `08:59:59` instead of `09`. | Test race | The clock is set 30 s past the hour (`test/e2e/reveal.test.js`). |
| 5, 14, 19 | create tree, report, sign in | The test waited for a URL the form *already* had (forms that post to their own URL). WebKit could read the old page before the new one loaded. | Test race | A `submitAndLoad` helper waits for the next `load` event (`test/e2e/ui.test.js`). |
| 9 | keyboard: visible focus on radio choices | **Safari does not treat arrow-key moves inside a radio group as `:focus-visible`.** Keyboard users saw no focus ring on the gift and tree choices. | **Real accessibility bug** | `.choice input:focus + .choice-face` now also draws the gold ring (`public/css/app.css`). |

The Phase 2–5 reports said the e2e tests "run in CI". That was true, but they never *passed* in WebKit there, and no earlier report caught it. This is the most important correction of this audit.

**Status:** fixed and verified in Chromium.

**Update, 18 Dec 04:33 UTC:** after the approved push, CI run 50225214412 on `phase-6-launch` (`b9ad443`) passed every job: `test`, `e2e (chromium)`, `e2e (firefox)` and `e2e (webkit)`. This is the first green CI run in the project's history (`evidence/ci-history.txt`). **WebKit is now VERIFIED.**

---

## 3. Other checks done in this audit

| Check | Result | Evidence |
|---|---|---|
| `npm audit --omit=dev` | 0 vulnerabilities | run 18 Dec 2026 |
| `npm audit` (with dev) | 0 vulnerabilities | run 18 Dec 2026 |
| `npm audit signatures` | **Could not run here**: this sandbox's network blocks the Sigstore TUF host. It passes in CI (the `test` job is green). | CI logs |
| Security headers, live | CSP (`default-src 'self'`, `frame-ancestors 'none'`, `object-src 'none'`, `base-uri 'none'`, `form-action 'self'`), `X-Content-Type-Options`, `Referrer-Policy` (`same-origin` on owner and admin pages), `X-Frame-Options: DENY`, COOP, CORP, `Permissions-Policy`. No `X-Powered-By`, no CORS headers. HSTS is sent only when `secureCookies` is on (production). | `scratchpad/headers.mjs` against a live test app |
| Caching | Public pages `max-age=60, s-maxage=300`; legal pages `s-maxage=3600`; owner, admin, create, error pages `no-store`; assets immutable with content hashes. | same |
| Social metadata | `og:*` and `twitter:*` complete, absolute image URLs from `APP_ORIGIN`. **Missing: `<link rel="canonical">`** (Low). Fixed in Phase 6. | same |
| Gift count query | `count(*)` on the partial index `gifts_render (tree_id, sort_key) WHERE status = 'ok'`. 50,000 gifts on one tree: page p95 under 20 ms. | `evidence/perf-phase-6.txt` |
| `.env.example` | Placeholders only (`CHANGE_ME`, empty secrets). `.env` and `.env.*` are git-ignored; only `.env.example` is tracked. | `git ls-files` |
| Vercel function time | `maxDuration` 10 s; purge budget 8 s, and each purge batch takes under 100 ms locally. A batch started just before 8 s on a very slow database could be cut off at 10 s. Its transaction then rolls back, and the next daily run continues. **Low**, documented. | `src/routes/cron.js`, perf purge section |
| Earlier accepted risks | P3-17 (60-day owner sessions, no idle timeout) and P3-18 (`Path=/` cookie, required by `__Host-`) are still accepted and still documented. | `docs/phase-3/01-SECURITY-FINDINGS.md` |
| Backups | **Not configured. Not tested.** No production database exists. The local restore drill from Phase 4 is the only recovery test performed. | `docs/phase-4/02-BACKUP-AND-RECOVERY.md` |

---

## 4. Performance limits found

- **Admin overview** counts whole tables: 274 ms (p50) at 50,000 trees and 500,000 gifts on this machine. It grows linearly with the data. The function stays under the 5 s statement timeout until roughly 15–20× that size; above that the overview page would fail with an error page while every other page keeps working. It is used by a few moderators, not the public. Documented; no change made.
- **The retention purge** handled 240,000 gifts in 101 batch calls per kind, each under 100 ms. If a day's work is larger than the 8 s budget, the rest is done on the next days' runs. The end-of-service deletion on 31 March 2027 may therefore take several days at large scale.
- **The admin tree search** by name fragment scans the trees table: 17 ms at 50,000 trees.

---

## 5. What blocks launch, from this audit

| # | Blocker | Kind | Who can resolve it |
|---|---|---|---|
| B1 | ~~CI has never been green~~ **Resolved 18 Dec:** green in all three browsers after the approved push | Verification | Done |
| B2 | Operator name and contact email (D12) not set | Legal and operational | You |
| B3 | No domain | Operational | You |
| B4 | No production database: grants, backups and a recovery drill not verified | Operational | You (create the Supabase project), then a guided drill |

No unresolved **critical code vulnerability** was found.
