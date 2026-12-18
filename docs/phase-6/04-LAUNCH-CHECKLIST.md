# Under the Tree: launch checklist

Date: 18 December 2026.

**Rules:**
- An item is ticked only when its **behaviour was verified** by a test run in Phase 6, never because the code exists.
- "Local" means it was verified against the real app and a real PostgreSQL 16 database, in Chromium, on this machine.
- Nothing has been verified on production, because production does not exist yet.

Evidence lives in `docs/phase-6/evidence/`:
- `npm-test-after-phase-6.tap`: 294/294;
- `e2e-chromium-after-phase-6.tap`: 44/44;
- `e2e-uat-chromium.tap`;
- `e2e-devices-chromium.tap`;
- the `perf-*` files.

## Product

- [x] Landing page works: links, no placeholders, six screen sizes (`devices`, `ui`). Local.
- [x] Tree creation works (`create`, `uat` step 1). Local.
- [x] Tree customization works (`uat` step 2, `ui` preview test). Local.
- [x] Public sharing works: link, copy, WhatsApp, QR (`uat` step 4, `ui`). Local.
- [x] Gift submission works (`gifts`, `uat` steps 6–7). Local.
- [x] Signed gifts work (`uat` steps 6 and 13). Local.
- [x] Anonymous gifts work (`uat` steps 7 and 14). Local.
- [x] Gift designs work (`ui` design preview equals the placed box). Local.
- [x] Countdown works, follows the server clock, and fits a 320 px screen (`reveal` e2e, `devices`). Local.
- [x] Reveal works at −1 s, 0 and +1 s in four timezones (`reveal-boundaries`, `uat` steps 12–13). Local, test clock.
- [x] Tree deletion works (`uat` step 16). Local.

## Security

- [x] Owner authorization verified (`security-ownership`, `uat` steps 10–11). Local.
- [x] Admin authorization verified (`security-admin`, `admin-dashboard`, `uat` step 15). Local.
- [x] Reveal security verified (`reveal-boundaries`, `security-privacy`, `reveal`). Local.
- [x] Anonymous identity protection verified (`uat` step 7: the name is never sent; step 14; `security-privacy`). Local.
- [x] Rate limiting verified (`gifts`, `security-admin`, `security-ownership`, `security-ops`). Local.
- [x] Input validation verified (`gifts`, `create`, `security-api` injection and malformed input). Local.
- [x] Database permissions reviewed (SQL `security`; `check-prod-db` tested on a correct database and on deliberately weakened ones). Local. **Production: run `check-prod-db` after migrating.**
- [ ] **Secrets protected.** Code side verified: the config refuses weak, placeholder or reused secrets; nothing secret is in the repository; logs are clean. **Not done:** production secrets don't exist yet, so their storage (password manager, offline copy of `MESSAGE_KEYS`) is unverified.
- [ ] **HTTPS verified.** The app forces https origins, `__Host-` cookies and HSTS in production mode (`production-mode` test). **Not done:** no domain or certificate exists.
- [x] No critical unresolved vulnerabilities (OWASP review, `02-VALIDATION-AND-SECURITY.md` §3).

## Operations

- [x] Logging reviewed: no messages, names, keys or IPs in logs (`security-privacy`, `privacy-ownership`, `create`).
- [x] Error handling reviewed: no 500s with internals, a 503 when the database is down (`security-api`, `reveal` P4-10).
- [ ] **Backup configuration verified.** **No.** No production database; provider backups unknown; no production backup or restore performed. A local drill passes (`backup-restore`).
- [x] Recovery procedure documented (`docs/phase-4/02-BACKUP-AND-RECOVERY.md`; `03-PRODUCTION-RUNBOOK.md` Part 4).
- [x] Moderation dashboard works (`admin-dashboard`, e2e admin pages at 390 and 1280 px, `uat` step 15). Local.
- [x] Reporting works: owner gift reports and visitor tree reports (`uat` step 15, `security-ops`). Local.
- [x] Maintenance procedure documented and tested (`admin-dashboard` maintenance test, e2e maintenance page, runbook Part 4).

## Experience

- [x] Mobile tested: 320, 390 and 430 px phones (`devices`, `uat` B on 390 px). Chromium locally; Chromium, Firefox and WebKit in CI.
- [x] Desktop tested: 1366 and 1920 px (`devices`, `uat` A on 1280 px). Chromium locally; all three engines in CI.
- [ ] **Accessibility reviewed.** Done:
  - automated checks of contrast, labels, focus, keyboard, touch targets and reduced motion;
  - a Safari focus bug fixed.

  **Not done:**
  - a screen-reader pass with real assistive technology.

  The automated browser checks now pass in Chromium, Firefox and WebKit (CI run 50225214412).
- [x] Loading states work: busy labels on submit, the double-click guard, the proof-of-work worker (`ui`). Local.
- [x] Error states work: validation messages, 403/404/409/422/429/503 pages (`ui`, `uat`, `security-api`). Local.
- [ ] **Privacy page reviewed.** Wording reviewed and honest. **Open:** operator name and contact missing; the 14-day backup promise is not yet true; hosting providers not named; no legal review (`02-VALIDATION-AND-SECURITY.md` §8).
- [ ] **Terms reviewed.** Wording reviewed. **Open:** operator missing; no legal review.
- [x] Safety page reviewed: honest anonymity text, no response-time promise, report paths described. Operator contact still missing.

## Deployment

- [x] Production build succeeds. There is no build step. Verified: `npm ci` (0 vulnerabilities); production-mode boot (`production-mode` test); `vercel.json` checks (static `deploy` test). **Not verified:** a real Vercel build.
- [x] Environment variables documented (`03-PRODUCTION-RUNBOOK.md` Part 1 §3; `.env.example` has placeholders only).
- [ ] **Domain configuration verified.** **No domain chosen.**
- [x] Database migrations reviewed: 4 migrations, checksummed, applied in every test run, concurrency-safe. **Not run on production** (needs approval).
- [x] Deployment instructions prepared (`03-PRODUCTION-RUNBOOK.md`).
- [x] Rollback procedure documented (`03-PRODUCTION-RUNBOOK.md` Part 4).
- [ ] **Deployment explicitly approved by the project owner.** **Not given.**

## Not on the original list, but needed

- [x] **CI green in all three browsers.** Run 50225214412 on `b9ad443`, 18 Dec: `test`, Chromium, Firefox and WebKit all pass. The first green run in the project's history.
- [ ] **Operator name and contact email (D12) set in production.** Decided 18 Dec: Eagle Labs, eaglelabs7575@gmail.com. The pages were checked locally with these values (`admin-dashboard` operator test). Still to do: enter them in Vercel.
- [ ] **Someone named to watch reports and errors** from launch to 26 December.
