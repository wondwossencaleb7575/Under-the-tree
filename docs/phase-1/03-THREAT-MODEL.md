# Under the Tree: Threat Model

Method: list what we protect and who attacks it, walk each trust boundary, and map every threat to a mitigation and a test. Threat categories follow STRIDE (Spoofing, Tampering, Repudiation, Information disclosure, Denial of service, Elevation of privilege). The OWASP Top 10 mapping is in `04-SECURITY-CHECKLIST.md`.

## 1. Assets

| ID | Asset | Why it matters |
|---|---|---|
| A1 | **Gift messages** | Personal words. The product's core promise is that they stay sealed until Christmas. |
| A2 | **Sender names on signed gifts** | Visible to the owner only after the reveal |
| A3 | **Anonymity of anonymous senders** | Nobody, the owner included, should be able to identify them through the product |
| A4 | **Owner credentials** (recovery key, session cookie) | Whoever holds them controls the tree and reads the gifts |
| A5 | **Admin credentials** | Moderation power, including reading *reported* messages |
| A6 | **Reveal integrity** | Gifts open at midnight on 25 December in the owner's timezone, not earlier |
| A7 | **Availability around the reveal** | Rolling midnights from 24 Dec 10:00 UTC to 25 Dec 12:00 UTC |
| A8 | **Server secrets** (DB password, pepper, HMAC and encryption keys) | Their compromise undoes most other controls |
| A9 | **Public tree content** (name, greeting) | Could be used to harass or impersonate |

## 2. Attackers

| ID | Attacker | Capability | Goal |
|---|---|---|---|
| T-OWN | Impatient or curious **owner** | Has the owner cookie and recovery key; can edit requests, change their phone's clock, call APIs directly | Read gifts early; unmask anonymous senders |
| T-VIS | **Visitor** with the public link | Can send any HTTP request | Read someone's gifts, take over the tree, inject script |
| T-SND | **Malicious sender** | Can submit gifts | Harass, spam, inject script, flood |
| T-BOT | **Automated abuser** | Scripts, many IPs, CGNAT | Mass-create trees, flood gifts, enumerate slugs, guess keys |
| T-THF | **Credential thief** | Shared or stolen phone, shoulder surfing, phishing, XSS | Steal the owner session or recovery key |
| T-INS | **Insider or DB-access holder** | Supabase dashboard, leaked backup | Read messages in bulk |
| T-ADM | **Compromised admin account** | Admin session | Read or delete content |
| T-SUP | **Supply chain** | A malicious npm package | Run code on the server |

## 3. Trust boundaries

1. Browser → app (the internet): every input is untrusted.
2. App → database: the app is trusted code, but held to least privilege so its bugs are contained.
3. Admin browser → admin routes: a separate authentication domain.
4. Developer machine or CI → production (migrations and deploys): human approval gate.
5. App → platform (Vercel logs, Supabase dashboard): metadata leaves our control.

## 4. Threats and mitigations

| # | STRIDE | Threat | Attacker | Mitigation | Verified by |
|---|---|---|---|---|---|
| 1 | I | Owner calls the gifts API before the reveal | T-OWN | No app path returns content before Gate B; `owner_open_gifts` compares against the **database clock**; secret columns cannot be selected by the app role | C10–C12, C14, C15, M1, M2; Phase 4 HTTP tests |
| 2 | T | Owner changes the phone's clock | T-OWN | The browser clock affects only the countdown display | Phase 4 E2E with a shifted browser clock |
| 3 | T | Owner sends a fake timezone (`XXX-20`, `UTC+12`) | T-OWN | IANA allowlist (app and trigger), `reveal_at` computed by the DB, CHECK bounds | C01, C02, C05 |
| 4 | T | Owner sends `reveal_at` directly (mass assignment) | T-OWN | Validators copy only known fields; column grant forbids it; trigger overwrites it | C06; Phase 3 tests |
| 5 | T | Owner switches to UTC+14 after gifts arrive | T-OWN | Timezone locks at the first gift or after the reveal | C13 |
| 6 | I | Visitor reads another tree's gifts by changing an ID (IDOR) | T-VIS | Owner routes take the tree only from the session; DB functions derive the tree from the token hash; gift IDs are checked against it | C19, C20; Phase 3 IDOR tests |
| 7 | I | Public page or API leaks content, names, categories, timestamps or IDs | T-VIS | The public query selects explicit safe columns; response snapshot tests forbid other keys | Phase 3 response-shape tests |
| 8 | I | Anonymity broken via the payload (name sent with `anonymous=true`) | T-OWN | App throws the name away; DB CHECK makes it impossible to store | C08, M3; Phase 3 tests |
| 9 | I | Anonymity broken through timing or order | T-OWN | No timestamps, IDs or insertion order exposed; random `sort_key`; `created_at` never sent | Phase 3 response-shape tests |
| 10 | I | Anonymity broken via the admin report flow | T-OWN, T-ADM | Report views show the message only; admin tools show no `abuse_ref` or IP data to owners; IP hashes deleted after 30 days | Phase 3 |
| 11 | S | Guessing recovery keys | T-BOT | 160-bit keys; per-IP and global limits on `/recover`; generic failure message | C24; Phase 3 rate-limit test |
| 12 | S | Stealing the session cookie with XSS | T-THF | `HttpOnly`; CSP with no inline script; escaped templates; no `innerHTML` with user data | Phase 3 XSS suite and CSP browser test |
| 13 | S | Key exposed through URL, history, referrer, logs or analytics | T-THF | Key only in POST bodies and the one-time page (`no-store`, `no-referrer`); redacting logger; no analytics scripts | Phase 3 log-canary test |
| 14 | S | Session fixation | T-THF | A new token is issued at creation and at recovery; a token from a request is never reused | Phase 3 |
| 15 | S | Shared or lost phone | T-THF | "Sign out" and "Sign out everywhere"; re-issue the recovery key (old one stops working) | Phase 3 |
| 16 | T | CSRF: a hostile site deletes the tree or changes settings | T-VIS | Origin check, synchronizer token, SameSite cookies, POST-only | Phase 3 CSRF tests |
| 17 | T | Clickjacking the delete button | T-VIS | `frame-ancestors 'none'`, `X-Frame-Options: DENY` | Phase 3 header test |
| 18 | T | Stored XSS through a message, name, greeting or display name | T-SND | Server validation and NFC normalisation; EJS escaping; CSP; lint bans raw output | Phase 3 payload suite (scripts, SVG/`onerror`, `javascript:` URLs, Unicode tricks) |
| 19 | T | SQL injection | T-VIS | Parameterised queries only; lint check for string-built SQL; least-privilege role | Phase 3 injection payloads |
| 20 | D | Gift flood on one tree | T-BOT | Per-tree soft limit, then challenge; idempotency; duplicate detection; owner can hide after the reveal | Phase 3 rate-limit tests |
| 21 | D | Mass tree creation | T-BOT | One tree per browser; per-IP soft and hard limits; global breaker; proof-of-work | Phase 3 |
| 22 | D | Large or deep payloads | T-BOT | 16 KB body limit; flat form fields only; strict types (arrays and objects rejected) | Phase 3 |
| 23 | D | Database connections exhausted at reveal time | everyone | Transaction pooler; `max: 3` per instance; CDN cache on public pages; statement timeouts | Phase 5 load test |
| 24 | D | Slug enumeration | T-BOT | 60-bit slugs; rate-limited lookups of missing trees; `noindex` | Phase 3 |
| 25 | R | Admin abuses powers and denies it | T-ADM | Append-only audit log for every admin action, including viewing a reported message | Phase 3 |
| 26 | E | Brute-forcing or phishing the admin login | T-ADM | scrypt; TOTP MFA; rate limits; no sign-up route; CLI-only account creation | Phase 3 |
| 27 | I | Bulk reading through the DB dashboard or a leaked backup | T-INS | AES-256-GCM at rest (D10); keys only in Vercel and an offline backup | Phase 3 crypto tests; Phase 6 key-backup drill |
| 28 | I | Supabase Data API exposes the tables | T-VIS | Private schema; RLS with no API policies; `check-prod-db.js` | C07, C10; Phase 6 production check |
| 29 | E | Test clock (`app_now` override) shipped to production | T-OWN | Override exists only in test setup; `check-prod-db.js` blocks the launch | Phase 6 |
| 30 | E | Malicious dependency | T-SUP | 5 runtime dependencies; lockfile; `npm audit`; pinned versions; CI secret scan | CI |
| 31 | I | Secrets in the repository or browser files | T-VIS | Git-ignored `.env`; placeholder-only `.env.example`; CI secret scan; scan of served files for secret names | CI, Phase 5 |
| 32 | I | Error pages leak SQL, stack traces or constraint names | T-VIS | Central error handler; production mode hides details | Phase 3 tests that force DB errors |
| 33 | T | Harassment hidden until Christmas morning | T-SND | Hide and report; admin removal; Safety page sets expectations; optional flag-only filter (P1) | Phase 3/5; **residual risk** |
| 34 | S | Phishing copies of the site asking for recovery keys | T-THF | The site never asks for the key except on `/recover`; the Safety page says "we will never ask for your key in a message" | Content review |

## 5. Residual risks (accepted, documented to users)

| Risk | Why accepted | Where disclosed |
|---|---|---|
| One tree per person is best effort | Real enforcement needs identity or invasive fingerprinting, both rejected | Terms, FAQ |
| A lost key plus a cleared browser means ownership is lost | No accounts by design | Creation screen, Privacy, FAQ |
| An owner can choose an earlier timezone before any gift arrives | It affects only their own gifts, by at most about 11 hours | Security doc |
| Anonymity is "through the product", not against legal process or the message's own wording | IP hashes are kept 30 days for abuse handling | Privacy Policy, gift form |
| Platform metadata (Vercel and Supabase logs may hold IPs) | Hosting requirement | Privacy Policy, list of processors |
| A compromised running server could read messages | Encryption at rest cannot protect against the key holder | Privacy Policy, Security doc |
| Abusive content cannot be screened before the reveal | Messages are sealed by design | Safety page |
