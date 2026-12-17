# Under the Tree: Security Checklist

Each control has a status:

- **Proven (draft)**: executed against `schema-draft.sql` on real PostgreSQL 16 in Phase 1 (`evidence/`).
- **Designed**: specified, not yet built. Nothing is marked done from reading code alone. A control moves to **Verified** only when a test has run and passed.

Categories follow the OWASP Top 10 (2021 edition). Re-check against the newest edition in Phase 5.

## A01 Broken access control

| # | Control | Status | Test (phase) |
|---|---|---|---|
| 1.1 | Sealed content readable only through `owner_open_gifts`, after `reveal_at`, by the DB clock | Proven (draft) | C10–C12, C14–C17, M1, M2 |
| 1.2 | Owner routes derive the tree from the session only; no tree ID accepted from the client | Designed | IDOR suite (3) |
| 1.3 | Gift actions (`opened`, `hide`, `report`) checked against the session's tree inside DB functions | Designed | IDOR suite (3) |
| 1.4 | Public responses contain only allowlisted fields (no content, sender, category, timestamps or IDs) | Designed | response-shape snapshot tests (3) |
| 1.5 | Admin routes require an admin session with MFA; checked on the server for every request | Designed | unauthenticated and owner-cookie admin tests (3) |
| 1.6 | No admin sign-up; accounts created by CLI only | Designed | route inventory test (3) |
| 1.7 | Supabase Data API cannot reach `utt` | Proven (draft) for grants; production check in Phase 6 | C07, C10; `check-prod-db.js` (6) |

## A02 Cryptographic failures

| # | Control | Status | Test |
|---|---|---|---|
| 2.1 | Recovery key 160 bits from `crypto.randomBytes`; stored only as an HMAC with a pepper | Designed | unit: entropy and format; DB has no plaintext (3) |
| 2.2 | Session tokens 256 bits; stored as SHA-256 | Designed | unit (3) |
| 2.3 | Messages and sender names encrypted with AES-256-GCM, with AAD binding to tree, gift and field | Designed (D10) | unit: tamper and swap fail (3) |
| 2.4 | HTTPS only, HSTS, `__Host-` + `Secure` cookies | Designed | header tests (3), live check (6) |
| 2.5 | DB connection TLS with certificate verification | Designed | Phase 6 production check |
| 2.6 | Admin passwords hashed with scrypt; TOTP secrets encrypted | Designed | unit (3) |

## A03 Injection (SQL, XSS)

| # | Control | Status | Test |
|---|---|---|---|
| 3.1 | Parameterised queries only; lint check bans template-string SQL | Designed | lint, injection payloads (3) |
| 3.2 | EJS `<%= %>` only for user data; `<%-` allowed only for trusted partials (lint) | Designed | lint, XSS payload suite (3) |
| 3.3 | CSP: `script-src 'self'`, no inline script or style, `object-src 'none'`, `base-uri 'none'` | Designed | header test, browser CSP-violation test (3) |
| 3.4 | Client JS writes user text with `textContent` only, never `innerHTML` | Designed | lint and review (3) |
| 3.5 | Input normalised to NFC; control and bidirectional-override characters stripped; length counted in code points | Designed | Unicode edge-case unit tests (3) |
| 3.6 | Strict types: arrays, objects and numbers-as-strings rejected where not expected | Designed | malformed-input tests (3) |

## A04 Insecure design

| # | Control | Status | Test |
|---|---|---|---|
| 4.1 | Reveal time computed in the DB from an allowlisted IANA zone; app cannot write it; bounded CHECK | Proven (draft) | C01–C06 |
| 4.2 | Timezone locked after the first gift or after the reveal | Proven (draft) | C13 |
| 4.3 | Gift window closes at the reveal (D7) | Proven (draft) | C16, C21 |
| 4.4 | Anonymity enforced by a DB CHECK | Proven (draft) | C08, M3 |
| 4.5 | Idempotent gift submission | Proven (draft) | C09; HTTP retry test (3) |
| 4.6 | Threat model kept current | Designed | review at each phase gate |

## A05 Security misconfiguration

| # | Control | Status | Test |
|---|---|---|---|
| 5.1 | Full header set (`01-ARCHITECTURE.md` §11) on every response | Designed | header test on every route (3) |
| 5.2 | No CORS headers; same-origin only | Designed | test (3) |
| 5.3 | `NODE_ENV=production` hides details; no debug routes; `x-powered-by` off | Designed | route inventory, error tests (3) |
| 5.4 | `config.js` refuses to start with missing, placeholder or weak secrets | Designed | unit (2) |
| 5.5 | `noindex` on tree, owner, recover and admin pages | Designed | header test (3) |
| 5.6 | Production `app_now()` is `SELECT now()` | Designed | `check-prod-db.js` (6) |

## A06 Vulnerable and outdated components

| # | Control | Status | Test |
|---|---|---|---|
| 6.1 | At most 5 runtime dependencies; lockfile committed | Designed | CI |
| 6.2 | `npm audit --omit=dev` shows 0 high or critical | Designed | CI (2 onward) |

## A07 Identification and authentication failures

| # | Control | Status | Test |
|---|---|---|---|
| 7.1 | `/recover` limited per IP hash and globally; generic error | Designed | rate-limit test (3) |
| 7.2 | New session token at creation and recovery; revocation; sign out everywhere | Partly proven (revocation C22) | session tests (3) |
| 7.3 | Recovery key rotation invalidates the old key | Designed | test (3) |
| 7.4 | Admin: scrypt, TOTP, 5 per 15 min, 30 min idle, 8 h absolute | Designed | tests (3) |
| 7.5 | One tree per browser (live session → "you already have a tree") | Designed | E2E (3) |

## A08 Software and data integrity failures

| # | Control | Status | Test |
|---|---|---|---|
| 8.1 | Migrations checksummed and forward-only; production changes need approval | Designed | migrate tests (2) |
| 8.2 | No third-party scripts or CDNs at runtime; fonts self-hosted | Designed | CSP test (3) |
| 8.3 | CI on every push; protected `main` | Designed | GitHub settings (owner) |

## A09 Security logging and monitoring failures

| # | Control | Status | Test |
|---|---|---|---|
| 9.1 | Structured request logs; IP hash only; no secrets, messages, names, keys or cookies | Designed | log-canary test (3) |
| 9.2 | Security events logged (`rate_limited`, `csrf_rejected`, `recover_failed`, `admin_login_failed`) without secrets | Designed | tests (3) |
| 9.3 | Admin audit log is append-only | Designed | SQL test (3) |
| 9.4 | Uptime monitor and reveal-window watch plan | Designed | Phase 6 |

## A10 Server-side request forgery

| # | Control | Status | Test |
|---|---|---|---|
| 10.1 | The server makes no outbound requests based on user input (QR codes and previews are generated locally) | Designed | code review and test (3) |

## Abuse and privacy (beyond the OWASP list)

| # | Control | Status | Test |
|---|---|---|---|
| P.1 | DB-backed rate limits shared by all instances | Proven (draft) | C25; HTTP tests (3) |
| P.2 | Proof-of-work challenge at soft limits; signed, expiring, single-use | Designed | unit and replay tests (3) |
| P.3 | Honeypot and minimum fill time | Designed | tests (3) |
| P.4 | No emails, phone numbers, legal names, raw IPs or user agents stored | Designed | schema review (2), DB scan (5) |
| P.5 | Abuse references deleted after 30 days; data deleted 31 March 2027 | Designed | purge tests with a simulated clock (4) |
| P.6 | Owner hide and report; public tree report; admin queue | Designed | E2E (3) |
| P.7 | Privacy, Terms and Safety pages accurate to the real behaviour | Blocked on D12 | content review (6) |

## Launch-gate rule

A launch gate passes only when every control needed by the features in that gate is **Verified** by an executed test, and `check-prod-db.js` passes against production. Anything else is listed as a blocker in that gate's report.
