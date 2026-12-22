# Under the Tree: Phase 6 final engineering report

## Final validation, production preparation, deployment and launch

Date: 18 December 2026. Branch `phase-6-launch`, built on `phase-5-admin`.

Companion documents:
- [01: final audit](01-FINAL-AUDIT.md)
- [02: validation and security](02-VALIDATION-AND-SECURITY.md)
- [03: production runbook and deployment approval report](03-PRODUCTION-RUNBOOK.md)
- [04: launch checklist](04-LAUNCH-CHECKLIST.md)
- [evidence](evidence/)

**Nothing was deployed, pushed, or changed outside this repository's working tree.** No DNS, production database or production secret exists or was touched.

---

## A. Executive summary

Under the Tree's code works and is secure as far as every test run in this phase can show.

**Tests:**
- 294 unit, static, SQL and integration tests pass.
- 44 Chromium browser tests pass. They include a new two-browser acceptance test of the whole journey, 16 of 16 steps, and a new sweep of 20 pages at 6 screen sizes.
- The reveal holds at one second before, the exact instant and one second after midnight in four timezones.
- The reveal also holds when the browser's clock is moved forward or back, and when the server's own clock is moved back.

**Security:**
- The OWASP review found no critical or high vulnerability.
- No earlier security control was weakened.

**But it is not ready for real people yet.** The final audit found something no earlier phase reported: **CI on GitHub had never passed.** Every run failed in WebKit, the engine behind Safari and every iPhone browser.
- Most failures were timing races in the tests.
- One was a real Safari accessibility bug: keyboard users saw no focus ring on the gift and tree choices. It is fixed.
- The races stopped those tests early, so the core journey had never been checked in Safari's engine.

**Update, 18 Dec 04:33 UTC:** after the approved push, CI run 50225214412 on `phase-6-launch` (`b9ad443`) passed every job: `test`, `e2e (chromium)`, `e2e (firefox)` and `e2e (webkit)`. This is the first green CI run in the project's history (`evidence/ci-history.txt`). The journey is now verified in Chromium, Firefox and WebKit.

Four things only the project owner can provide are still missing:
- the operator name and contact email, without which production refuses to start;
- a domain;
- a production database;
- a tested backup.

Today is 18 December. The first gifts open on 24 December at 10:00 UTC (Kiritimati), so every day of delay shortens the gifting window.

**Verdict (J): NOT READY FOR LAUNCH.** None of the remaining critical items needs new application code.

## B. Final audit results

Full table with evidence: [01-FINAL-AUDIT.md](01-FINAL-AUDIT.md).

| Area | Status |
|---|---|
| Frontend | PASS after fixes (Chromium, Firefox and WebKit verified in CI on 18 Dec) |
| Backend | PASS |
| Database | PASS (code) · NOT VERIFIED (production: none exists) |
| Ownership | PASS |
| Tree creation | PASS (Low: no-JS double-click can make 2 trees) |
| Gift submission | PASS |
| Reveal security | PASS (gaps found in the audit, closed with new tests) |
| Admin security | PASS |
| Moderation | PASS |
| Privacy | PASS in code · operator identity missing (blocker) |
| Performance | PASS with documented limits |
| Deployment | **FAIL**: no operator, domain, database or backup (CI is now green) |

## C. Functional test results

All executed on 18 December 2026, Chromium, real app, real PostgreSQL 16, throwaway databases, test clock.

| Suite | Result | Evidence |
|---|---|---|
| `npm test` at the start of the audit, before any Phase 6 change | 286 / 286 | `evidence/npm-test-phase-6-audit.tap` |
| `npm test` after Phase 6 | **294 / 294**, exit 0 | `evidence/npm-test-after-phase-6.tap` |
| `npm run test:e2e` (Chromium) after Phase 6 | **44 / 44**, exit 0 | `evidence/e2e-chromium-after-phase-6.tap` |
| Two-browser acceptance test | **16 / 16 steps** + no console errors | `evidence/e2e-uat-chromium.tap` |
| Device sweep, 6 sizes × 20 pages | pass | `evidence/e2e-devices-chromium.tap` |
| `npm ci` | exit 0, 0 vulnerabilities | `evidence/npm-ci.txt` |
| Firefox and WebKit e2e | **not run here** (not installed). In CI, after the approved push: **all pass** (run 50225214412, `b9ad443`). The first push, `6366aaa`, failed one Firefox check in the new device sweep: a request the browser cancels when the test moves on was counted as an error. The check was fixed in `b9ad443`. | `evidence/ci-history.txt` |
| Lint and typecheck | **not configured** in this project; adding them would add dependencies. `node --check` passes on every JS file; static source tests guard risky patterns. | run 18 Dec |

**New tests in Phase 6:**

| File | Tests | Covers |
|---|---|---|
| `test/integration/reveal-boundaries.test.js` | 6 | −1 s, exact and +1 s in 4 timezones; the same instant in different zones; the server clock moved back |
| `test/integration/launch-security.test.js` | 2 | Host and forwarding-header spoofing, header reflection |
| `test/e2e/uat.test.js` | 16 steps | the acceptance test |
| `test/e2e/devices.test.js` | 2 | the device sweep |
| `test/e2e/reveal.test.js` | 2 | the browser clock moved back |
| `test/integration/production-mode.test.js` | updated | the canonical link |
| `test/perf/phase6-admin.perf.js` | measurement | admin pages at 50,000 trees |

The step-by-step acceptance results are in [02 §6](02-VALIDATION-AND-SECURITY.md#6-two-browser-user-acceptance-test).

## D. Security assessment

OWASP Top 10 review with controls, tests and findings: [02 §3](02-VALIDATION-AND-SECURITY.md#3-owasp-top-10-2021-review). Reveal audit: [02 §2](02-VALIDATION-AND-SECURITY.md#2-reveal-security-audit).

**Found and fixed in Phase 6:**

| Finding | Severity | Component | Fix | Regression test |
|---|---|---|---|---|
| Radio choices had no visible focus ring in Safari when moved with the arrow keys | Medium (accessibility) | `public/css/app.css` | `.choice input:focus + .choice-face` also draws the ring | e2e keyboard test: passes in Chromium, Firefox and WebKit (CI) |
| No `<link rel="canonical">` | Low | `src/views/partials/head.ejs` | canonical from `APP_ORIGIN`, without query strings | `production-mode` |
| Countdown labels spilled out of their boxes on 320 px phones | Low (cosmetic) | `public/css/app.css` | tighter label type below 360 px | `devices` (fails without the fix) |
| 4 e2e tests raced the page load in WebKit | Test defect | `test/e2e/*.js` | wait for the next `load`; the countdown clock set off the hour boundary | CI green in all three browsers |
| `FORM_MIN_AGE_MS` missing from `.env.example` | Info | `.env.example` | documented | n/a |

**Probed, no vulnerability found (new tests):**
- spoofed `Host`, `X-Forwarded-*` and `Forwarded` headers can't change links or bypass the CSRF check;
- request headers are not reflected;
- no early reveal at any boundary, in any zone, with any client clock.

**Remaining risks (accepted or open):**
- **Accepted (P3-17):** owner sessions last 60 days with no idle timeout.
- **Accepted (P3-18):** the `Path=/` cookie, which `__Host-` requires.
- **Open:** no automatic alerting on errors.
- **Open:** anonymous senders can still be identified by their words or by a lawful request during the 30-day network-code window. This is stated on the site.

**No critical unresolved vulnerability.**

## E. Database assessment

- **Schema health:**
  - 4 forward-only migrations, checksummed and concurrency-safe;
  - every constraint that guards a rule is in the database: message length, enums, timezone, reveal window, one active report per gift, gifts refused after the reveal or while paused, content immutable;
  - one clock and one reveal rule.
- **Migration status:** applied cleanly in every test run. **Not applied to production**, because none exists. Production needs all 4 (approval required).
- **Permissions:**
  - `utt_app` has column-level grants only; RLS is on everywhere; definer functions pin `search_path`; Supabase API roles have no access; the audit log is append-only.
  - `check-prod-db` verifies all of this on a live database, and its own tests prove it fails on weakened grants, disabled RLS, public functions and missing TLS.
- **Backups:** **NOT CONFIGURED, NOT TESTED in production.** The only recovery test performed is the local `pg_dump` and restore drill in `npm test`. The privacy policy promises 14-day backup retention, so the provider's retention must be checked against it.
- **Recovery:** documented in [docs/phase-4/02-BACKUP-AND-RECOVERY.md](../phase-4/02-BACKUP-AND-RECOVERY.md). It restores into a new database, never over production.
- **Untested:** the Supabase PostgreSQL major version (tests ran on 16), and whether the transaction pooler applies the per-connection 5 s statement timeout.

## F. Performance assessment

Measured locally (4 vCPU, PostgreSQL 16 on the same machine). Treat these as a floor. Details: [02 §7](02-VALIDATION-AND-SECURITY.md#7-performance), `evidence/perf-phase-6.txt`, `evidence/perf-admin-phase-6.txt`.

**Public side:**
- a tree with 50,000 gifts: p95 under 20 ms;
- gift submission p50 under 12 ms;
- 50 gifts at once: all stored, 212 ms in total.

**Owner after the reveal:** every operation under 13 ms, except the last page of boxes on a 50,000-gift tree (56 ms).

**Admin, 50,000 trees and 500,000 gifts:**
- overview 274 ms (whole-table counts; grows linearly);
- every list and search under 20 ms.

**Not measured:**
- the hosted database's latency;
- Supabase pooler limits under a viral spike;
- Vercel cold starts.

## G. Production preparation

Everything is in [03-PRODUCTION-RUNBOOK.md](03-PRODUCTION-RUNBOOK.md).

**Configuration in place and tested:**
- `vercel.json`: function, included files, rewrite, static headers, daily cron;
- `api/index.js`;
- production config checks that refuse unsafe settings;
- security headers, HSTS and `__Host-` cookies in production;
- `.env.example` with placeholders only;
- scripts: `npm run secrets`, `npm run migrate` (with `--dry-run`), `npm run check-prod-db`, `npm run admin`, `npm run purge`.

**Required actions, all by or with approval of the project owner:**
1. ~~Provide `OPERATOR_NAME` and `CONTACT_EMAIL` (D12).~~ **Decided 18 Dec:** Eagle Labs, eaglelabs7575@gmail.com. Set them in Vercel at deployment.
2. Choose the domain. `APP_ORIGIN` must be final before the first tree, because share links and QR codes contain it.
3. ~~Approve pushing the work branches so CI can run.~~ **Done 18 Dec:** both pushed, and CI on `phase-6-launch` is green in all three browsers. Deploy from `phase-6-launch`.
4. Create the Supabase project. Check its PostgreSQL version and backup retention.
5. Approve: migrations, the `utt_app` login, the first moderator.
6. Create the Vercel project; set the Production environment variables; approve the deployment.
7. DNS records for the domain, by the owner or with explicit approval.
8. Before announcing: post-deployment verification (runbook Part 3) and a real backup **and restore** into a separate project.
9. Name who watches reports and errors from launch to 8 January.

## H. Remaining issues

**Blockers** must be resolved before launch. **Optional** items are improvements.

| ID | Severity | Issue | Blocker? | Resolves it |
|---|---|---|---|---|
| C1 | **Critical**, partly resolved | Operator name and contact email (D12). **Decided 18 Dec:** Eagle Labs, eaglelabs7575@gmail.com; the pages render them correctly (tested). Production still refuses to start until they are entered in Vercel. | **Blocker** until set | Set in Vercel at deployment |
| C2 | ~~Critical~~ **Resolved** | The core journey had never passed in WebKit. After the approved push, CI passes in all three browsers (run 50225214412). | Resolved | Done |
| C3 | **Critical** | No production database, so backups are not configured and no restore has been tested. The privacy policy promises 14-day backups. | **Blocker** | Runbook Steps 2, 3 and 7 |
| H1 | High | No domain. `APP_ORIGIN` can't change after trees are shared without breaking their links. | **Blocker** | Owner chooses; DNS with approval |
| H2 | High | No legal review: which law applies (Ethiopia's 2024 data protection law, GDPR for EU/UK users), age 13 vs 14–16 consent ages, a procedure for law-enforcement requests and for reporting the most serious illegal content. Also: whether "Eagle Labs" is a registered business; if it is not, a lawyer may advise naming the responsible person on the privacy page | Not a code blocker; **owner decision** | Legal advice |
| M1 | Medium | No automatic alerting; errors appear only on the dashboard | No | Owner watches the dashboard daily; optional alerting later |
| M2 | Medium | Supabase PostgreSQL major version may not be 16 (untested) | Check before migrating | Run `npm test` on that version |
| M3 | Medium | Transaction pooler and the per-connection `statement_timeout`: unverified | Check after migrating | Runbook Step 3 |
| M4 | Medium | The privacy policy doesn't name the hosting providers or data location | No (recommended) | Edit text once the region is chosen |
| M5 | Medium | No screen-reader pass with real assistive technology | No | Manual test (VoiceOver, TalkBack, NVDA) |
| M6 | Medium | Nobody named to watch reports from launch to 8 Jan | Operational | Owner |
| L1 | Low | With JavaScript off, a fast double-click on Create can make 2 trees | No | Optional |
| L2 | Low | Admin overview grows linearly (274 ms at 50,000 trees) | No | Optional |
| L3 | Low | A purge batch started at ~8 s on a very slow database could be cut off at Vercel's 10 s; it rolls back and the next run continues | No | None needed |
| L4 | Low | `LOG_LEVEL` is read but has no effect | No | Optional cleanup |
| L5 | Low (accepted) | P3-17 60-day owner sessions; P3-18 `Path=/` cookie | No | Accepted in Phase 3 |
| L6 | ~~Low~~ **Resolved** | Firefox with the Phase 5 and 6 changes: passes in CI (run 50225214412) | Resolved | Done |
| H3 | ~~High~~ **Resolved** (18 Dec, found during setup) | On Windows, `npm run check-prod-db` printed nothing and exited 0, so it **checked nothing while looking like a pass**. The script compared its own path to the start-up path as plain strings (`C:\…` against `file:///C:/…`). It now compares URLs the way Node does. `test/unit/scripts.test.js` reproduces the mismatch on Linux (a path with a space, through a symlink): it fails on the old code and passes now. `npm test` 297/297 | Resolved | Done; re-run the check after pulling |
| H4 | ~~High~~ **Resolved** (18 Dec, first production deploy) | The Vercel project had the **Express** framework preset. That preset runs `src/app.js` directly (it exports a factory, not an app), so every request failed with "Invalid export found in module src/app.js". `vercel.json` now pins `"framework": null` ("Other"), which overrides the dashboard. Checked with Vercel's own build tool (CLI 69.5.0, `vercel build`): with the Express preset and the pin, the only function is `api/index.js`, with 63 files (all 45 templates, 4 SQL files and 19 static files), `maxDuration` 10 and the purge cron. `test/static/deploy.test.js` checks the pin. `npm test` 298/298 | Resolved | Done |

## I. Deployment instructions

Exact, project-specific steps with every command: [03-PRODUCTION-RUNBOOK.md, Part 2](03-PRODUCTION-RUNBOOK.md#part-2-step-by-step). In short, in order, each **after approval**:

```bash
npm ci
```

```bash
npm run secrets
```

Store the output in a password manager. Then create the Supabase project, and put `MIGRATIONS_DATABASE_URL` and the secrets in `.env` on the trusted machine.

```bash
npm run migrate -- --dry-run
```

```bash
npm run migrate
```

Then, as the database owner in `psql`: `ALTER ROLE utt_app LOGIN PASSWORD '<generated>';`

```bash
npm run check-prod-db
```

```bash
npm run admin create <username>
```

Then:
1. Create the Vercel project from the GitHub repository.
2. Set the Production environment variables (runbook Part 1 §3), with the region next to Supabase.
3. Deploy.
4. Add the domain; DNS by the owner.
5. Post-deployment verification (runbook Part 3).
6. Backup **and** restore drill (runbook Step 7).
7. Only then, announce.

## J. Final launch recommendation

### **3. NOT READY FOR LAUNCH**

**Why not 1 or 2.** Option 2 requires that "no critical blockers remain". Two critical blockers and one high blocker remain:

1. **The app can't run in production yet.** The operator was chosen on 18 Dec (Eagle Labs), but it only counts once it is set in the production environment (C1).
2. **There is no production database, so no backup exists or has been restored** (C3). The privacy policy already promises one.
3. **There is no domain** (H1). Share links contain it, so it must be final before the first tree.

The third critical item found in this phase, Safari (C2), is **resolved**. CI is green in Chromium, Firefox and WebKit after the approved push (`evidence/ci-history.txt`).

**Why the code itself is sound.** These results are from tests run today:
- 294/294 server-side tests and 44/44 browser tests;
- 16/16 acceptance steps;
- reveal boundaries in four timezones, with clocks moved both ways;
- no critical or high vulnerability;
- no earlier control weakened.

**What would change the verdict.** No new application code is needed. It would move to **READY FOR DEPLOYMENT APPROVAL** once these are done:
1. the owner provides the domain, and the Eagle Labs operator details are set in Vercel;
2. after an approved deployment, the backup and restore drill passes.

Before announcing, it would still carry the High and Medium items above as **documented limitations**. The most important are the legal review and naming who watches reports.

---

## K. Change after the report: gifts open on Genna (22 December)

**Decision (owner, 18–22 Dec):** every tree opens on **Ethiopian Christmas (Genna), 7 January 2027**, at midnight in the owner's timezone. It is one date for everyone; owners don't choose. The rules stay the same: the database computes the reveal from its own clock and the tree's IANA zone, and the client's time is never trusted.

**What changed:**
- **Migration `0005_genna_reveal.sql`** (forward-only):
  - the reveal trigger computes 7 January 2027;
  - the reveal-window CHECK moves by 13 days, from 6 Jan 10:00 UTC (UTC+14) to 7 Jan 12:00 UTC;
  - trees that already exist are moved to the new date;
  - it refuses, and changes nothing, if a gift was opened or a tree reached its old reveal.
- **The app:** the landing-page countdown, the browser countdown and the timezone-offset probe; the wording on every page, including privacy, terms and help (their "last updated" is now 22 December 2026); the share text; the two share images (regenerated).
- **`check-prod-db`** checks for local midnight on 7 January 2027.
- **Unchanged:** the deletion date (31 March 2027) and every security control.

**Evidence (22 Dec):**
- **`npm test`: 301/301.** Every test time tied to the reveal was moved by exactly 13 days, so each test keeps its meaning.
- **`test/sql/genna-migration.test.js` (new)** applies 0005 on top of a 0004 database that holds trees in Kiritimati, Addis Ababa, New York and Midway. All four move to local midnight on 7 January. Both refusal cases roll back completely. Deliberately breaking the migration (trigger left off, brake removed) makes it fail.
- **Browser tests in Chromium: 44/44.** This includes the two-browser acceptance run and the 6-size device sweep.

**Production:** run `npm run migrate -- --dry-run`, which should list only `0005_genna_reveal.sql`, then `npm run migrate`, then `npm run check-prod-db`. Running the migration on production needs the owner's approval, as before.
