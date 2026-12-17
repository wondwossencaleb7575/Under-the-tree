# Under the Tree: Prioritised Implementation Plan

Dates are East Africa Time (UTC+3). The plan assumes your approvals (D1–D4, D12) arrive on 17 December. Each phase ends with a short report and your go-ahead. **No push to `main`, deploy or production migration happens without your explicit approval.**

## 1. Key dates

| When (UTC) | When (EAT) | Event |
|---|---|---|
| 24 Dec 10:00 | 24 Dec 13:00 | First reveal anywhere (Pacific/Kiritimati) |
| 24 Dec 21:00 | **25 Dec 00:00** | Reveal for owners in Africa/Addis_Ababa |
| 25 Dec 05:00 | 25 Dec 08:00 | Reveal for America/New_York |
| 25 Dec 11:00 | 25 Dec 14:00 | Last inhabited reveal (Pacific/Pago_Pago) |

The opening experience must be in production, verified and sealed **before 24 Dec 10:00 UTC**.

## 2. Two launch gates (decision D6)

| Gate | Target | Goes live | Requirements |
|---|---|---|---|
| **A: Gifting** | Sun 20 Dec | landing, create, customise, share, public tree, leave gift, recover, delete, report tree, legal pages, admin moderation | Phases 2–3 done; Phase 5 tests for these features pass; `check-prod-db` PASS; your approval. **The deployed code has no route that returns gift messages.** |
| **B: Opening** | Wed 23 Dec (24 Dec 13:00 EAT at the latest) | reveal engine, gift opening, gift report and hide, memory book | Phase 4 done; full Phase 5 suite including simulated-clock tests; Phase 6 report; `check-prod-db` PASS; your approval |

Why this is safe: before Gate B, the safest possible pre-reveal API is the one that does not exist. Gate A gives people 4+ days to leave gifts instead of 1–2.

If anything P0 in Gate B fails verification, **opening stays off** while gifts remain safely stored. The fallback announcement: "Your gifts are safe; opening will be available shortly." That is better than shipping an unverified reveal.

## 3. Schedule

### Thu 17 Dec: Phase 1 (done) and setup

- [x] Discovery, architecture, database design, threat model, checklist, plan
- [x] Draft schema proven: 25/25 checks, 3/3 mutations
- [ ] **You:** decisions D1–D4, D12; create the private repository; start the Supabase and Vercel projects; choose the domain

### Fri 18 Dec: Phase 2, core product

1. Project skeleton, `config.js` with secret validation, CI (lint, checkJs, tests, `npm audit`, secret scan)
2. Migration `0001_init.sql` from the draft, plus the Phase 2 tables; SQL suite in CI; `migrate.js`
3. Design system: palette, typography, tree SVG (4 themes), 4 backgrounds, gift box SVGs (4 shapes × 8 colours × ribbons and patterns), snow canvas, reduced-motion support
4. Landing page, How It Works, create flow, recovery-key screen
5. Public tree page, gift form, submission with idempotency
6. Sharing: copy, native share, WhatsApp, QR, static preview PNGs
7. Phase 2 report

### Sat 19 Dec: Phase 3, security and ownership (verified, not just written)

1. Sessions, recover, rotate key, sign out (everywhere), delete tree
2. CSRF, Origin checks, headers, CSP, error handler, redacting logger
3. Rate limits, proof-of-work challenge, honeypot, minimum fill time, duplicate detection
4. Message encryption (D10), key handling
5. Admin: CLI account creation, login with TOTP, report queue, suspend and remove, audit log
6. **Attack suite run:** IDOR, early read, CSRF, XSS payloads, SQL injection, mass assignment, oversized and malformed input, duplicates, rate limits, admin bypass, response-shape snapshots, log canaries
7. Privacy, Terms and Safety pages (from D12 and the retention policy)
8. Phase 3 report

### Sun 20 Dec: Phase 5 subset, then Launch Gate A

1. E2E for the Gate A features on Chromium (here) and Firefox and WebKit (CI); mobile viewports
2. Load test of the public tree page and gift submission
3. Deploy runbook; `check-prod-db.js`
4. **You:** apply migrations and deploy (or approve me doing it if access is granted), then smoke tests, then announce

### Mon 21 Dec: Phase 4, Christmas reveal engine

1. `/my-tree/gifts` and gift opening animation; reopen; "new" badges
2. Owner hide and report after the reveal
3. Countdown with server-time correction
4. Simulated-clock tests: 1 s before and at midnight for 6+ zones (UTC+14, +5:45, +3, 0, −3:30, −11); wrong phone clocks; sessions from other trees
5. Memory book (print stylesheet) if time allows (P1)

### Tue 22 Dec: Phase 5, full QA and security testing

The full functional, security, browser, device and reliability matrix from the master prompt (DB down, network loss, retries, 10,000 gifts on one tree, invalid keys, timezone edge cases), and the test report with severity for every open issue.

### Wed 23 Dec: Phase 6, polish and production readiness, then Launch Gate B

Accessibility pass (WCAG 2.2 AA target), performance budget, SEO for public pages, monitoring and uptime check, backup and restore drill, key-backup drill, final readiness report. Gate B deploy with your approval. Opening stays sealed until each owner's midnight.

### Thu 24 to Fri 25 Dec: reveal watch

Watch from 24 Dec 13:00 EAT to 25 Dec 14:00 EAT. Hotfixes only, each one approved.

## 4. Priority mapping

| P0 (both gates) | P1 (if time allows, never at P0's expense) | P2 (after Christmas) |
|---|---|---|
| Landing, create, recovery key, unique links, public tree, gifts (signed and anonymous), persistence, server-side authorization, secure reveal, timezone handling, privacy before reveal, rate limits, tree and gift reporting, tree deletion, responsive design, Privacy, Terms and Safety | Full customisation set (lights, ornaments, topper, snow, gift decor), opening animations, memory book, QR codes, preview images, admin dashboard metrics, abuse analytics, flag-only content filter | More languages (Amharic first), more themes, seasonal features, error-tracker integration |

## 5. What I need from you, and when

| Item | Needed by | Blocks |
|---|---|---|
| D1–D4 answers | **today** | Phase 2 start |
| Private GitHub repository created | **today** | saving work; CI; cross-browser tests |
| D12 operator name and contact email | Sat 19 Dec | legal pages, so Gate A |
| Supabase project (region chosen) and `utt_app` password set, Vercel project, domain | Sat 19 Dec | Gate A |
| Offline storage of production secrets (password manager) | Sat 19 Dec | Gate A |
| First admin account (you run the CLI) | Sun 20 Dec | moderation at Gate A |
| Go or no-go for each gate | 20 Dec, 23 Dec | deploys |

## 6. Risks to the schedule

| Risk | Response |
|---|---|
| Approvals or hosting arrive late | Gate A slips day by day; Gate B's latest date does not move. Cut P1 first. |
| Firefox or WebKit failures found late | CI runs from day 1 of Phase 2, not only in Phase 5 |
| Proof-of-work too slow on low-end phones | Tune difficulty on a real budget Android phone (you test on one); a fallback lower difficulty is behind a config value |
| Free-tier limits hit on launch day | Watch usage; have the upgrade decision (D3) made in advance |
