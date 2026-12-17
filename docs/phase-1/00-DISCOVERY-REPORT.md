# Under the Tree: Phase 1 Discovery Report

| | |
|---|---|
| Date | Thursday 17 December 2026 |
| Phase | 1, Discovery and Architecture |
| Code changed | None. No application code exists yet. Phase 1 produced documents, a draft schema and test evidence only. |
| Time to the first reveal | 2026-12-24 10:00 UTC (midnight in Pacific/Kiritimati), about 7 days away |
| Time to the Addis Ababa reveal | 2026-12-24 21:00 UTC (00:00 on 25 December, EAT) |

Companion documents in this folder:

| File | Contents |
|---|---|
| `01-ARCHITECTURE.md` | Recommended architecture, ownership and recovery, reveal engine, API boundaries, environment variables, deployment |
| `02-DATABASE-DESIGN.md` | Schema, roles and privileges, retention, migrations, backups |
| `03-THREAT-MODEL.md` | Assets, attackers, threats and mitigations |
| `04-SECURITY-CHECKLIST.md` | Verifiable controls, each tied to a test |
| `05-IMPLEMENTATION-PLAN.md` | Dated roadmap, launch gates, P0/P1/P2 |
| `schema-draft.sql` | Draft schema used to prove the core design (not a migration) |
| `evidence/` | Raw output of the reveal-time spike, the 25 design checks and the 3 mutation checks |

---

## 1. What was inspected

| Place | Method | Result |
|---|---|---|
| Session working directory `/home/user` | `ls -la`, `find` | **Empty.** No files, no git repository. |
| Container file system | `find /` for `*under*tree*` and `*.zip` (excluding system folders) | Nothing found. |
| GitHub repositories this session can see (12) | repository list | None is Under the Tree. The 12 are Exam-portal, HUMS-Portfolio, stars-language-school, exam-portal-testing, personal-portfolio, eagle-labs-academy, Clinic-website, Eagle-Labs-Portfolio, Eagle-Labs, Eagle-Lab, telegram-bot, ai-chat-bot. |
| Google Drive | search by title and full text for "Under the Tree" | No files. |
| Claude artifacts | search for "tree" | None. |

**Conclusion: there is no existing Under the Tree project.** There is no framework, backend, database, authentication, hosting or deployment configuration to audit. The 10 audit items in the master prompt (architecture, dependencies, secrets, migrations, routes and so on) all come back as "does not exist". This is a greenfield build.

If code exists somewhere I could not see (a ZIP on your computer, another GitHub account, a private repository not connected to Claude), **send it before Phase 2.** It would change the plan.

### Environment facts (relevant to building and testing)

| Item | Value |
|---|---|
| Node.js | v22.23.5 (npm 10.9.9) |
| PostgreSQL | 16 server binaries installed. Throwaway test databases can run in this container. |
| Browsers | Chromium only (Playwright 1.63). Firefox and WebKit are not installed, and their download host is not on this session's network allowlist. |
| Network | Package registries and GitHub are reachable. Supabase and Vercel hosts are **not** on the allowlist, so this session cannot provision, migrate or deploy production. |
| Persistence | The container is temporary. Anything not pushed to a repository or downloaded by you is lost when the session ends. |

---

## 2. Current project condition

| Area | Status |
|---|---|
| Source code | Does not exist |
| Repository | Does not exist |
| Database | Does not exist (draft schema written and verified on a throwaway local PostgreSQL) |
| Hosting, domain, TLS | Not provisioned |
| Secrets | None exist, so none are exposed |
| Dependencies | None, so no known vulnerable packages |
| Legal pages | Do not exist. The operator's name and contact details are unknown. |
| Tests | 25 design checks and 3 mutation checks on the draft schema (Section 4). No application tests yet. |

---

## 3. Findings

Severity follows the master prompt: CRITICAL, HIGH, MEDIUM, LOW, INFORMATIONAL. Two kinds of finding are listed:

- **State**: something true about the project today.
- **Design hazard**: a trap found while designing. An obvious implementation would fall into it, and the design now blocks it. The cell says whether that was proven.

| ID | Severity | Kind | Finding | Response | Launch blocker? |
|---|---|---|---|---|---|
| UTT-001 | **CRITICAL** | State | No application exists. Every P0 feature has to be built, tested and deployed before the reveal, and each day of delay is one less day for friends to leave gifts. | Dated plan with two launch gates (`05-IMPLEMENTATION-PLAN.md`): gifting goes live first, opening is shipped before 24 December. | **Yes** |
| UTT-002 | **HIGH** | Design hazard (proven) | PostgreSQL accepts non-IANA timezone strings. `XXX-20` gives a reveal of 2026-12-24 04:00 UTC, 6 hours before the earliest real midnight and 17 hours early for an Addis Ababa owner. `UTC+12` silently means UTC−12. Passing the browser's timezone straight to the database would break the server-enforced reveal. | IANA allowlist, a database trigger that computes `reveal_at` itself, a column grant that stops the app writing `reveal_at`, and a CHECK that bounds it to 24 Dec 10:00 UTC to 25 Dec 12:00 UTC. Proven by checks C01, C02, C05 and C06. | Prevented by design |
| UTT-003 | **HIGH** | State | No repository. All work lives in a temporary container. | Create a private GitHub repository; I push only to a work branch (decision D4). | **Yes** |
| UTT-004 | **HIGH** | State | No hosting, database, domain or secrets. This session cannot reach Supabase or Vercel. | You provision them, following the runbook I write in Phase 6, or you allow those hosts. Decisions D3 and D5. | **Yes** |
| UTT-005 | **HIGH** | Design hazard (proven) | Supabase publishes tables in the `public` schema through its Data API, using a key that is public by design. Gift tables there without correct row-level security could be read by anyone. | All tables live in a private `utt` schema that is not exposed. The browser never receives a Supabase key. Row-level security is on, with no policy for the API roles. The app role has column-level grants only. Proven by checks C07 and C10 to C12, and mutation M1. | Prevented by design |
| UTT-006 | **HIGH** | Product risk | Abusive gifts cannot be seen, and so cannot be screened, before the reveal. Harassment would reach the recipient on Christmas morning. | Owner hide and report, admin removal, rate limits and challenges. An optional flag-only text filter at submission is P1. Stated honestly on the Safety page. | Basic reporting is P0 |
| UTT-007 | **HIGH** | State | The operator's identity and contact details for the Privacy, Terms and Safety pages are unknown. | You supply them (decision D12). I will not invent a legal entity. | **Yes** (P0 pages) |
| UTT-008 | MEDIUM | Design hazard | Ethiopian mobile networks and school Wi-Fi put many people behind one IP address (carrier-grade NAT). Strict per-IP limits would block whole classrooms. | Per-IP limits stay generous and trigger a proof-of-work challenge rather than a block. Per-tree and global limits are the main defence. | No |
| UTT-009 | MEDIUM | Risk | The free plans of the likely hosts have limits I cannot verify from here: Vercel Hobby is for non-commercial use, and Supabase's free plan has limits on pausing, connections and backups. | You check the current plan terms (D3). Backups via a nightly encrypted `pg_dump` if the plan has none. | Must be decided |
| UTT-010 | MEDIUM | Limitation | "One tree per person" cannot truly be enforced without accounts. Clearing cookies or switching browsers makes a second tree possible. | Best effort: one tree per browser session, creation rate limits, no fingerprinting. Documented honestly. | No |
| UTT-011 | MEDIUM | Risk | A lost recovery key plus a cleared browser means permanent loss of ownership, possibly discovered on Christmas Day. | The key can be re-issued from any signed-in device, the dashboard nags until the key is saved, and a .txt download is offered. The consequences are explained clearly. | No |
| UTT-012 | MEDIUM | Design hazard | Timing and order can unmask senders. "The newest box appeared right after Dawit said he'd send one." | Public pages never expose gift IDs, timestamps, insertion order or category. Boxes are ordered by a random sort key. | Prevented by design |
| UTT-013 | MEDIUM | Risk | Reveal-time load comes as rolling spikes at each timezone's midnight. Serverless instances can run out of database connections. | Supabase transaction pooler, a small pool per instance, a short CDN cache on public tree pages, a load test in Phase 5. | No |
| UTT-014 | MEDIUM | Limitation | Firefox and WebKit cannot be tested in this container. | Run the Playwright suite on GitHub Actions, which needs the repository (D4). | Needed for Phase 5 |
| UTT-015 | LOW | Design hazard | An owner could pick the earliest timezone (UTC+14) to open their gifts up to 11 hours before their own midnight. | The timezone locks once the first gift arrives (check C13). The remaining risk only affects the owner's own gifts, so it is accepted and documented. | No |
| UTT-016 | LOW | Design hazard | Public tree pages could be indexed by search engines, exposing names and greetings beyond the people the link was shared with. | `noindex` on tree pages. Only the landing and information pages are indexable. | No |
| UTT-017 | LOW | Design hazard | WhatsApp and most social previews ignore SVG images, and a dynamic preview could leak data. | Static PNG preview per theme. The preview shows the owner's public display name only, never gift data. | No |
| UTT-018 | LOW | Risk | If message encryption at rest is approved (D10), losing the key loses every message. | Versioned keys and an offline key backup procedure, checked before launch. | No |
| UTT-019 | INFO | State | Your existing projects (Exam-portal, eagle-labs-academy, Nova Market) use patterns that fit here: Express, PostgreSQL functions, `consume_rate_limit`, cookie sessions, `node:test` with Playwright. | The recommended stack follows them, so you can maintain it. | No |
| UTT-020 | INFO | State | No secrets, credentials or vulnerable dependencies exist, because nothing exists yet. | Secret scanning and `npm audit` go into CI from the first commit. | No |

---

## 4. What was actually tested in Phase 1

Every result below was produced by running it. Raw output is in `evidence/`.

| Test | Result |
|---|---|
| Reveal-time calculation for 12 zones (UTC+14 to UTC−12, half-hour and 45-minute offsets, southern-hemisphere summer time) | PostgreSQL and an independent Node `Intl` calculation agree |
| Non-IANA timezone input | PostgreSQL accepts `XXX-20`, `<+15>-15`, `UTC+12` and `EST` (finding UTT-002) |
| Draft schema, 25 design checks, as the least-privilege app role | **25/25 PASS**: reveal maths, allowlist, `reveal_at` not writable, secret columns not readable, anonymity constraint, duplicate submission stored once, sealed until exactly 00:00:00 owner time, opens at 00:00:00, own tree only, revoked and unknown sessions get nothing, gifts refused after reveal, recovery, rate limiting |
| 3 mutation checks (break a rule on purpose, confirm a check fails) | **3/3 caught**: granting `message_enc`, removing the reveal condition, dropping the anonymity constraint |

**Not tested** (nothing exists yet): the application, the browser UI, the hosted database, deployment, load, and browsers other than Chromium.

---

## 5. Recommended architecture (summary)

Full detail is in `01-ARCHITECTURE.md`.

- **One server-rendered web app:** Node.js 22, Express 5 and EJS templates (escaped by default), with plain JavaScript and CSS/SVG animation on the client. No front-end framework, no build step, and a strict Content Security Policy with no inline scripts. It is fast on low-end Android phones and matches the stack you already maintain.
- **PostgreSQL**, hosted on Supabase, used **only from the server** through a least-privilege `utt_app` role in a private `utt` schema. The browser never talks to Supabase.
- **Database-enforced core rules:** the reveal time, the gift window, anonymity, idempotency, and the column privileges that make sealed content unreadable before the reveal.
- **Sealed content leaves the database only through one function.** It derives the tree from the owner's session and compares against the database clock. A bug in the app's route code cannot read another person's gifts, or anyone's gifts early.
- **Ownership without accounts:** a 160-bit recovery key, shown once, re-issuable, and stored only as a keyed hash. Browsing uses a separate HttpOnly session cookie.
- **Abuse controls:** limits stored in PostgreSQL per tree, per IP hash and globally. Past a limit, a self-hosted proof-of-work challenge appears instead of a hard block. Also a honeypot field, a minimum form time, duplicate detection, and reporting with an admin queue.
- **Hosting:** Vercel serverless functions and Supabase PostgreSQL (D3). The domain is yours to choose (D5).

---

## 6. Database and ownership design (summary)

Full detail is in `02-DATABASE-DESIGN.md`. Proven parts are in `schema-draft.sql`.

- `trees`: public profile and customisation, `owner_key_hash` (never readable by the app), timezone, `reveal_at` (computed by the database), status, `delete_after`.
- `gifts`: encrypted message and sender name. The anonymity CHECK means an anonymous gift has no name. Also category and design, a status, an idempotency key, a content hash for duplicate detection, a short-lived abuse reference, and a random sort key.
- `owner_sessions`: only the SHA-256 of the cookie token. No IP address or user agent.
- `gift_reports`, `tree_reports`, `admins`, `admin_sessions`, `admin_audit_logs` (append-only), `rate_limits`, `used_challenges`, `allowed_timezones`.

## 7. Reveal-system design (summary)

- The browser only suggests a timezone. The server checks it against the IANA allowlist. The **database** computes `make_timestamptz(2026,12,25,0,0,0,tz)`, stores `reveal_at`, and refuses any value outside 24 Dec 10:00 UTC to 25 Dec 12:00 UTC.
- The app can never write `reveal_at`. The timezone locks once the first gift arrives or the reveal has passed.
- Opening uses the **database clock** (`now()`), never the browser's clock and not even the app server's. The countdown on screen is decoration only.
- New gifts stop at the reveal moment (default for D7), enforced by a trigger.
- Tests simulate dates by swapping a test-only `app_now()` in throwaway databases, never in production. A deploy check confirms that production's `app_now()` is `now()`.

## 8. Implementation roadmap (summary)

Full detail is in `05-IMPLEMENTATION-PLAN.md`. Dates assume your approvals arrive today, and each phase ends with your sign-off.

| Date (EAT) | Work |
|---|---|
| Thu 17 Dec | Phase 1 (this report). Your decisions. Repository and hosting set up. |
| Fri 18 Dec | Phase 2: core product |
| Sat 19 Dec | Phase 3: security and ownership, verified by tests |
| Sun 20 Dec | Phase 5 subset for gifting, then **Launch Gate A: creating trees and leaving gifts goes live** (with your approval) |
| Mon 21 Dec | Phase 4: reveal engine and gift opening, tested with simulated clocks |
| Tue 22 Dec | Phase 5: full QA and security testing, cross-browser runs in CI |
| Wed 23 Dec | Phase 6: polish and readiness report, then **Launch Gate B: opening is deployed but stays sealed until each owner's midnight** |
| Thu 24 Dec 13:00 EAT | First real reveal (Kiritimati). Monitoring watch begins. |

**Why two gates:** a tree is only useful if friends have days to leave gifts. Before the reveal engine ships, the production app contains **no code path that returns gift messages at all.** That is the strongest pre-reveal guarantee possible, so launching gifting first does not weaken privacy.

---

## 9. Decisions I need from you

Defaults are what I will build if you say "approve defaults". Items marked ★ block Phase 2.

| # | Decision | My recommendation (default) |
|---|---|---|
| D1 ★ | Is there existing code anywhere? | None. Greenfield build. |
| D2 ★ | Stack | Node 22, Express 5, EJS, plain JS/CSS/SVG, PostgreSQL |
| D3 ★ | Hosting | Vercel (serverless) and Supabase PostgreSQL. Check that Vercel's plan terms fit a free public product run by Eagle Labs. Consider Supabase Pro for launch week to get backups and avoid pausing; this costs money, so it is your call. |
| D4 ★ | Code location | You create a **private** GitHub repository `under-the-tree`. I push only to a work branch, never to `main`, and never deploy. |
| D5 | Domain | A subdomain of a domain you already own (for example under buildwitheagle.com.et), or a new domain |
| D6 | Launch sequencing | Two gates: gifting about 20 Dec, opening by 23 Dec |
| D7 | Gifts after the reveal | Closed at the owner's reveal moment |
| D8 | Data retention | Trees and gifts deleted automatically on **31 March 2027**. Owners can delete any time before that, and can save a printable memory book first. |
| D9 | Spam challenge | Self-hosted proof-of-work (no third party, no tracking). Cloudflare Turnstile is the alternative. |
| D10 | Message encryption at rest | Yes: AES-256-GCM in the app, versioned keys, offline key backup |
| D11 | Minimum age | 13+ stated in the Terms |
| D12 ★ | Operator name and contact email for Privacy, Terms and Safety | **Needed from you** (for example "Eagle Labs" and a contact address you choose) |
| D13 | Gift category before the reveal | Hidden. Boxes show only shape, colour, ribbon and pattern. |

## 10. Immediate next steps

1. You answer D1 to D4 and D12 (or say "approve defaults" and give D12).
2. You create the private repository. I can bring up GitHub's create-repository form for you to confirm.
3. I start Phase 2. The first commit holds this folder, the project skeleton, migration `0001` (built from `schema-draft.sql`), CI, and the SQL test suite.
4. In parallel, you create the Supabase project and the Vercel project, and pick the domain. You will need them for Launch Gate A on 20 December.
