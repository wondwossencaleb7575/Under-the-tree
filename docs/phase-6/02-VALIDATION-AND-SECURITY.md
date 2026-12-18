# Under the Tree: Phase 6 validation and security review

Date: 18 December 2026. Branch `phase-6-launch`. Every result below comes from a test that was **run in this session**; the evidence file is named in each section. Nothing was run against a production system: none exists yet.

**Test fixtures used.** These are the only ones:
- a throwaway PostgreSQL 16 database per test file;
- the test clock (`utt.app_now()` frozen with `setNow`, refused by `check-prod-db` on a real database);
- moderators created through `utt.admin_cli_create`, the same function the admin CLI uses;
- signed form tokens minted with the test run's own random key.

No test edits a database record to make a step pass. Tests only **read** the database to confirm what a page claims.

---

## 1. Functional validation

| Journey | Checked by | Result |
|---|---|---|
| Landing page: links work, no placeholders, no fake numbers or testimonials | e2e `ui` (every footer and nav link visited in the device sweep); a source scan for TODO, lorem, invented statistics, ratings, "certified" or "guaranteed" claims | PASS. No statistics or testimonials exist. The anonymity wording is honest ("not the same as untraceable"). |
| Tree creation: validation, unique link, credentials, refresh safety, no duplicate | integration `create`, `security-ownership`; e2e `ui`, `uat` step 1 | PASS. Refreshing the welcome page re-posts and gets **409 "already"**: no second tree, no second key. **Low gap:** with JavaScript off, a double-click before the first response can make two trees. |
| Public tree | integration `privacy-ownership`, `security-api` (route inventory); e2e `ui`, `uat` step 5 | PASS |
| Gift submission: signed, anonymous, categories, designs, empty refused, 1,000-character limit on the server, duplicates, rate limits | integration `gifts` (validation, duplicates, idempotency, concurrency, rate limits, IPv6 /64), `security-ops` (bot signals, challenges); SQL `integrity-reveal`; e2e `ui` (double-click places one gift, no-JS form, proof-of-work), `uat` steps 6–7 | PASS |
| Reveal and memory book, mobile and desktop | integration `reveal`, `reveal-boundaries`; e2e `reveal`, `uat` step 13, `devices` (after the reveal, 6 sizes) | PASS |

## 2. Reveal security audit

| Requirement | Evidence | Result |
|---|---|---|
| IANA timezone validation | The `allowed_timezones` table, filled from the server's zone data. `XXX-20`, `Etc/GMT+12`, `+14:00`, `America/Fake`, `Mars/Olympus` and empty are refused with 422 (`security-privacy`, `create`). | PASS |
| Midnight local → UTC, including DST | `reveal_at` is computed in the database (`make_timestamptz(2026,12,25,0,0,0,tz)`), never by the client. Tests: Sydney (AEDT), Santiago, New York (EST), Kathmandu (+05:45), St John's (−03:30), Kiritimati (+14), Pago Pago (−11). | PASS |
| Server time authority | One clock (`utt.app_now()`), one rule (`utt.reveal_reached()`). The browser's clock is used only to tick the countdown display, resynced from `serverNow`. | PASS |
| No early leak through APIs, caches, errors, analytics | Every sealed page is `no-store`. `/api/trees/:slug` returns only counts, dates and flags. Error pages carry no content. There is no analytics. Tests: `security-privacy` (before the reveal, every page and API), `reveal-boundaries` (canaries checked in every response), e2e network inspection, `uat` step 9 (every response the owner's browser received). | PASS |
| **−1 s** | `reveal-boundaries` (4 zones): owner 403 on every reveal page and action, no opened gift; gifts still accepted | PASS |
| **Exact instant** | `reveal-boundaries`: boxes listed (wrapping only); a gift posted at that instant is refused; no gift stored at or after any tree's reveal | PASS |
| **+1 s** | `reveal-boundaries` (**new in Phase 6**): the owner unwraps and reads their own gift; another owner reads nothing | PASS |
| Browser clock moved forward | e2e `reveal`: phone clock in June 2027; countdown follows the server, `/my-tree/open` is 403 | PASS |
| Browser clock moved **back** | e2e `reveal` (**2 new tests**): a phone clock in 2025 neither hides opened gifts after the reveal nor changes the countdown before it | PASS |
| Server clock moved back | `reveal-boundaries` (**new**): after gifts were opened, moving the database clock before the reveal seals every tree again. No cookie, cache or earlier opening keeps a tree open. | PASS |
| Different timezones at the same instant | `reveal-boundaries`: at 21:00 UTC on 24 Dec, Kiritimati, Sydney and Addis Ababa are open and New York is sealed | PASS |
| Invalid timezone | see the first row | PASS |
| Unauthorized visitor | No session: reveal pages redirect, reveal actions get 401, even with a valid-looking form token (`reveal`, `reveal-boundaries`, `uat` step 11) | PASS |
| Owner before and after | all of the above | PASS |

The real reveal date was not modified. Only the throwaway test databases' clocks moved.

## 3. OWASP Top 10 (2021) review

| # | Category | Controls in place | Tests (all run, all pass) | Findings in Phase 6 |
|---|---|---|---|---|
| A01 | Broken access control | Every owner and admin action is checked **in SQL** against a hashed session, never in the browser. No ids grant access. Admin functions call `utt.admin_check`. Owner pages are `no-store`. | `security-ownership` (12), `security-admin` (10), `security-privacy` (9), `admin-dashboard`, `uat` steps 10–11 | None |
| A02 | Cryptographic failures | AES-256-GCM for messages and sender names, with key ids for rotation. Peppered hashes for owner keys, sessions and network codes. scrypt for admin passwords. TLS to the database enforced in production (`verify`). HSTS in production. | unit `crypto`, `production-mode`, `security-ops` (`check-prod-db`) | None |
| A03 | Injection | Parameterised SQL only. Every value is escaped by EJS (`<%=`); raw `<%-` is used only for trusted partials and SVG, and a static test guards this. Strict CSP with no inline script or style. | `security-api` "injection" (SQL and HTML payloads in every parameter), static `source` | None |
| A04 | Insecure design | The reveal is a database rule, not a UI rule. Anonymous gifts store no name at all. Rate limits, proof-of-work, idempotency keys. | `reveal-boundaries`, `gifts` (rate limits), `security-ops`, SQL `integrity-reveal` | None |
| A05 | Security misconfiguration | Production config refuses unsafe values (http origin, TLS off, weak or placeholder secrets, missing operator, missing cron secret). Security headers checked live. No `X-Powered-By`, no CORS. | unit `config`, `production-mode`, static `deploy`, live header probe | **Low, fixed:** no `<link rel="canonical">`. **Info:** `LOG_LEVEL` is read but has no effect. |
| A06 | Vulnerable and outdated components | 4 pinned runtime dependencies plus a lockfile. `npm audit` shows 0. CI also runs `npm audit signatures`. | `npm audit` run 18 Dec | None (signatures could not be checked from this sandbox; CI checks them) |
| A07 | Identification and authentication failures | Owner: a 160-bit recovery key shown once, no oracle, recovery floods refused, `__Host-` cookie, sign-out everywhere. Admin: password + TOTP, replay refused, 5/15 min per network and 10/h per user, 30 min idle, 8 h max. | `security-ownership`, `security-admin` | **Accepted (P3-17):** owner sessions last 60 days with no idle timeout |
| A08 | Software and data integrity failures | Migration checksums. `npm ci` from the lockfile. No deserialisation of untrusted data. Signed form tokens. | `security-ops` (P3-11, P3-12), `security-api` | None |
| A09 | Security logging and monitoring failures | Structured logs with no messages, names, keys or IPs. Append-only admin audit log in the same transaction. Error records with reference numbers. Dashboard error count. | `security-privacy`, `privacy-ownership`, `create` (nothing sensitive in logs), SQL `moderation-ops` (audit, error records) | **Medium, operational:** nothing alerts a person when errors spike. Someone must check the dashboard during 18–26 Dec. |
| A10 | Server-side request forgery | The server makes no outbound requests. | `security-api` "SSRF" | None |

**New probes in Phase 6** (`test/integration/launch-security.test.js`):
- A spoofed `Host`, `X-Forwarded-Host`, `X-Forwarded-Proto`, `Forwarded` or `X-Original-URL` changes no link the app writes: share links, canonical and social URLs come from `APP_ORIGIN` only.
- A cross-site `Origin` that matches the spoofed host is still refused (403).
- Request headers are never reflected in responses.

Sent as raw HTTP. Node's `fetch` silently drops a custom `Host` header, so a `fetch`-based probe would have proved nothing; this was caught and corrected while writing it. **Result: PASS.**

**Vulnerabilities found in Phase 6:** no critical, no high. Fixed: 1 low (canonical link), 1 accessibility bug (Safari focus ring), 1 cosmetic bug (countdown labels on 320 px screens). Open: the items in the final report, §H.

## 4. Database validation

| Check | Result |
|---|---|
| Migrations | 4, forward-only, checksummed, concurrency-safe (P3-11). They apply cleanly to a fresh database in every test file. |
| Permissions | `utt_app` has column grants only. RLS is on. Definer functions pin `search_path`. Supabase API roles have no access. Checked by `test/sql/security.test.js`, and on a live database by `npm run check-prod-db`. |
| Constraints | Message length, enums, timezone, reveal window, one active report per gift: all enforced in the database and tested. |
| Backups | **NOT CONFIGURED.** No production database exists. The only recovery test performed is the local drill in `npm test` (`backup-restore`: `pg_dump`, then restore into a new database, then verify). **No production recovery test has been performed.** |
| Production data | None exists. No production data was read, changed or deleted. |

## 5. UI and device testing

**Device sweep** (`test/e2e/devices.test.js`, **new**; evidence `evidence/e2e-devices-chromium.tap`):
- **Sizes:** small phone 320×568, standard phone 390×844, large phone 430×932, tablet 768×1024, laptop 1366×768, desktop 1920×1080.
- **Pages, before the reveal (15):** home, create, tree, send, placed, my tree, sealed, delete, recover, privacy, terms, safety, help, report and 404.
- **Pages, after the reveal (5):** my tree, gift list, one gift, memory book and the tree page.

On every page at every size:
- no sideways scroll;
- every visible control is on screen and not covered by another element (checked with `elementFromPoint`);
- countdown text stays inside its box;
- no console error, no failed request, and no error response other than the deliberate 403 and 404 pages.

**Found and fixed:** on a 320 px phone, "MINUTES" and "SECONDS" spilled out of the countdown boxes. Fix: tighter label type below 360 px. The new check fails without the fix and passes with it.

**Also checked by eye** (screenshots, not stored):
- tree and send pages at 320 px;
- home at 1920×1080 after the intro animation;
- my tree at 768 px.

**Existing coverage, still passing:**
- touch targets of at least 44 px;
- keyboard skip link, focus and radio arrows;
- accessible names on every field;
- reduced motion: animations and snow off;
- no-JS create and gift;
- 1,000 gifts drawn as at most 48 boxes;
- the admin pages at 390 and 1280 px.

**Browsers:** Chromium locally, 44/44 (`evidence/e2e-chromium-after-phase-6.tap`). Firefox and WebKit run in CI. **Update, 18 Dec 04:33 UTC:** after the approved push, CI run 50225214412 on `phase-6-launch` (`b9ad443`) passed every job: `test`, `e2e (chromium)`, `e2e (firefox)` and `e2e (webkit)`. This is the first green CI run in the project's history (`evidence/ci-history.txt`). No screen-reader pass with real assistive technology has been done.

## 6. Two-browser user acceptance test

`test/e2e/uat.test.js` (**new**). Browser A is the owner at 1280×900. Browser B is the sender at 390×844. Extra contexts: C (key recovery) and M (moderator). Evidence: `evidence/e2e-uat-chromium.tap`, Chromium, 18 Dec 2026: **16/16 steps pass**, plus a no-console-error check.

| Step | What the test did | Result |
|---|---|---|
| 1. A creates a tree | From the landing page's button: name, greeting, Addis Ababa timezone, created | PASS |
| 3. A saves the recovery credential | Done on the welcome page, the only place the key is shown, so it runs right after step 1. Key copied, "saved" confirmed. **Proven:** browser C typed the key (lowercase, spaces) and regained the tree. | PASS |
| 2. A customizes | New greeting, Fantasy theme, night-sky background saved; the public page shows them | PASS |
| 4. A copies the public link | Copy button; the clipboard matches; the link has no part of the key | PASS |
| 5. B opens the link | 200; title, greeting, 0 sealed gifts, countdown | PASS |
| 6. B sends a signed gift | Message, signed with a name, Thank You, rectangle, gold; placed | PASS |
| 7. B sends an anonymous gift | Typed a name, then chose anonymous: **the name was in no request B's browser sent**; count now 2 | PASS |
| 8. A sees gifts arrived | Owner page and tree page show 2 sealed gifts, 2 boxes | PASS |
| 9. A cannot read sealed messages | 403 "still wrapped"; **no response A's browser received contained either message or the sender's name** | PASS |
| 10. B cannot access owner-only info | "No tree on this device"; owner URLs redirect; no key, timezone or owner link on B's page; `/api/me` knows nothing | PASS |
| 11. Unauthorized attempts rejected | 5 owner actions with a forged token: 401 or 403. Cross-site post from A's own browser: 403. Admin console asks for sign-in. A wrong recovery key gets a generic refusal. Nothing changed. | PASS |
| 12. Reveal simulated safely | Test clock: 1 s before, still 403; at midnight Addis Ababa, `revealed: true`, gifts closed | PASS |
| 13. A opens the gifts | Open your gifts, then unwrap both; the signed one shows the message and the sender's name | PASS |
| 14. Anonymous identity hidden | "chose to stay anonymous"; no name on the page or in the memory book; the database row has no name (read only) | PASS |
| 15. Reporting and moderation | A reports the anonymous gift. Moderator M signs in with password + TOTP, reviews it (the message is visible only while the report is active), removes it with a reason. The activity log records it. A no longer sees it; the signed gift stays. | PASS |
| 16. Tree deletion | Refused without the confirmation (browser **and** server). Confirmed: deleted page. B's link gives 404. A has no tree. The recovery key no longer works. No tree, gift or report is left (read only). | PASS |

## 7. Performance

Local disposable cluster, 4 vCPU. These numbers are a floor, not a promise for a hosted database. Evidence: `evidence/perf-phase-6.txt`, `evidence/perf-admin-phase-6.txt`.

| Measurement | Result |
|---|---|
| Public tree page, 50,000 gifts on one tree | p95 under 20 ms. The count uses a partial index. |
| Gift submission, 50,000 gifts already on the tree | p50 11.6 ms |
| 50 gifts at once to one tree | 50/50 stored, 212 ms in total |
| Owner after the reveal, 50,000 gifts | Summary 3.5 ms. The last page of boxes is 56 ms (offset paging); other operations under 13 ms. |
| Owner deletes a tree with 50,000 gifts | 289 ms |
| Retention purge | 240,000 gifts in batches, slowest call 95 ms, against a 5 s statement limit |
| **Admin, 50,000 trees and 500,000 gifts** | Overview **274 ms** (p50; whole-table counts). Tree list, search, filters, reports and activity log all under 20 ms. |
| Page weight | No bundler; no third-party code. 2 self-hosted fonts preloaded; immutable hashed assets. |
| Database failure | P4-10: the database unreachable gives a 503 page, never a 500 with internals |

**Capacity limits, honestly:**
- The admin overview grows linearly. Around 15–20× this size it would hit the 5 s statement limit, and only that page would fail.
- The pool is 3 connections per function instance, and Supabase's pooler limits the total. A sudden viral spike is limited by the database plan, **not measured here**.
- The daily purge does at most 8 s of work per run.

## 8. Content, brand, legal, privacy and safety review

**Brand and content:**
- No fake statistics, testimonials or ratings.
- No compliance badges or certifications are claimed.
- The terms say "provided as it is, without guarantees".

**Anonymity claims:** consistent across home, help, safety and privacy: no name is stored, but it is "not the same as untraceable" (30-day network code, the words themselves, lawful requests).

**Unresolved legal and operational questions.** These are flagged, not settled.
1. **Operator identity (D12).** The legal pages currently say "name and contact details will be published here before launch". Production refuses to start until `OPERATOR_NAME` and `CONTACT_EMAIL` are set. **Blocker.**
2. **Backup promise.** The privacy policy says backups are kept "no more than 14 days" and deleted by 14 April 2027. No backup exists yet. Before launch, the Supabase plan's own backup retention must be checked, and shortened or the text changed (runbook in `docs/phase-4/02-BACKUP-AND-RECOVERY.md`).
3. **Hosting providers are not named** ("our hosting providers"), and neither is where data is stored. Recommended: name Vercel and Supabase and the chosen region once decided. Some privacy laws expect the recipients and international transfers to be disclosed.
4. **Which laws apply** has not been reviewed by a lawyer. The operator is in Ethiopia (Ethiopia's 2024 personal data protection law may apply); users may be anywhere, so EU or UK users bring GDPR. The minimum age is 13; some EU countries set 14–16 for consent. **Get advice; no compliance is claimed.**
5. **Illegal content and lawful requests.** There is no written procedure for law-enforcement requests, or for reporting the most serious illegal content (for example child sexual abuse material) to the right authority. Moderators can remove content, but the escalation path is undefined.
6. **Moderation staffing.** The safety page makes no response-time promise (correct). Someone still needs to watch reports from 18 to 26 December.
