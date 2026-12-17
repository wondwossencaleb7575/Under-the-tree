# Under the Tree: threat model (Phase 3, as built)

17 December 2026 · updates `docs/phase-1/03-THREAT-MODEL.md` to the code as it now exists

The Phase 1 model was a design. This one describes **what is implemented and tested**:

- Every control below names the test that checks it.
- Where something isn't tested, or isn't verifiable here (a real deployment, for example), it says so.
- Categories follow STRIDE.

## 1. Assets

The IDs are the same as in Phase 1.

| ID | Asset | Where it lives now |
|---|---|---|
| A1 | Gift messages | `utt.gifts.message_enc`: AES-256-GCM, bound to the tree, gift and field (AAD); the app role can't select it |
| A2 | Sender names on signed gifts | `sender_name_enc`, same protection; NULL for anonymous gifts |
| A3 | Anonymity of anonymous senders | No name stored; the network is kept only as an HMAC code (`abuse_ref`), erased after 30 days |
| A4 | Owner credentials | Recovery key: shown once; only its HMAC with a pepper is stored. Session: a 256-bit token in an HttpOnly cookie; only its SHA-256 is stored. |
| A5 | Admin credentials | scrypt password hash; TOTP secret encrypted (AAD binds the admin id); 8 h session token, stored hashed |
| A6 | Reveal integrity | `reveal_at` is computed in the database from the owner's IANA zone; the only clock is `utt.app_now()` |
| A7 | Availability around the reveal | Rate limits with soft (puzzle) and hard (429) thresholds; no per-tree hard cap |
| A8 | Server secrets | Environment variables only; none in the repo (static test); `.vercelignore` excludes `.env*` |
| A9 | Public tree content | Name ≤ 40, greeting ≤ 160, HTML-escaped; reportable; suspendable by admins |
| A10 (new) | Reports and the moderation audit log | `tree_reports`, `gift_reports`, `admin_audit_log`; no app-role access except through definer functions; the log is append-only |

## 2. Attackers

The same as in Phase 1: T-OWN, T-VIS, T-SND, T-BOT, T-THF, T-INS, T-ADM, T-SUP. Phase 3 adds one:

- **T-RPT, the abusive reporter.** Files floods of reports to get trees taken down, or to learn things.

## 3. Trust boundaries

1. **Browser → app.**
   - Inputs are untrusted.
   - CSRF layer 1 is an Origin / Sec-Fetch-Site check; layer 2 is a signed form token.
   - Rate limits and the proof-of-work puzzle apply.
2. **App → database.**
   - The app connects as `utt_app`, which holds column grants only.
   - It has no access to secret columns or closed tables.
   - Every owner and admin action is a SECURITY DEFINER function keyed by a token hash.
   - RLS is on every table.
3. **Admin browser → admin routes.**
   - Separate cookie: SameSite=Strict, 8 h.
   - Password plus TOTP.
   - Admin accounts are created only through the CLI, as the database owner.
4. **CI / developer → production.**
   - Migrations need `MIGRATIONS_DATABASE_URL`; they take an advisory lock and verify checksums.
   - `check-prod-db` runs read-only.
   - Nothing deploys automatically.
5. **Vercel cron → `/cron/purge`.**
   - A bearer secret, compared in constant time.
   - The route returns counts only.
6. **App → platform.**
   - Vercel and Supabase logs may hold IP addresses (disclosed in the Privacy Policy).

## 4. Threats

Each row gives: the threat, the asset and attack surface, the impact, the controls in place (with the test that checks them), the remaining risk, and further mitigation.

### S · Spoofing

| # | Threat | Asset · surface | Impact | Controls in place (test) | Remaining risk | Further mitigation |
|---|---|---|---|---|---|---|
| S1 | Guess a recovery key | A4 · `POST /recover` | Tree takeover | 160-bit key; limits of 10 per 15 min per network and 2000/h globally, counted before the check; one generic answer (`security-ownership` "recovery has no oracle") | None practical (2^160) | none needed |
| S2 | Forge or steal-and-replay an owner session | A4 · cookie | Read gifts after the reveal; control the tree | 256-bit random token, stored as SHA-256; HttpOnly, SameSite=Lax, `__Host-` under https; checked by the database (`security-ownership` "invalid session cookies", "expired session") | A thief with the device or cookie has 60 days (P3-17) | Owner can **sign out everywhere** or replace the key (`security-ownership`) |
| S3 | Session fixation | A4 · `/recover`, `/create` | Attacker shares the owner's session | The server always issues a new token; a planted cookie is replaced (`security-ownership` "a new token after recovery") | none | none |
| S4 | Guess an admin password | A5 · `/admin/login` | Moderation power | scrypt (N=2^17); TOTP required; 5 per 15 min per network, 10/h per username, 100/h global; dummy hash for unknown names (`security-admin` "login limits", "failures look identical") | The per-username limit lets an attacker **lock the admin out** for an hour | The CLI still works; Phase 6 alerting |
| S5 | Replay a TOTP code | A5 | Second-factor bypass | `totp_last_step` must increase (`unit/security` TOTP; `sql/security` "a TOTP time step can be used once") | none | none |
| S6 | Use an owner cookie as an admin | A5 | Privilege escalation | Separate cookie and table; admin functions reject owner hashes (`security-admin` "an owner cannot become an admin"; `sql/security` "owner sessions … get no admin answer") | none | none |
| S7 | Call the cron route | `/cron/purge` | Early deletion | 404 without a secret; constant-time bearer check (`unit/security`; `security-ops` "cron purge"). Purge removes only data past its deadline (`sql/security` "purge") | Calling it early does nothing harmful | none |

### T · Tampering

| # | Threat | Asset · surface | Impact | Controls in place (test) | Remaining risk | Further mitigation |
|---|---|---|---|---|---|---|
| T1 | Act on another tree (IDOR) | A1–A4 · owner routes | Change or delete someone's tree | No tree id is taken from input; the database derives it from the token hash (`security-ownership` "cross-tree") | none found | none |
| T2 | CSRF on owner, gift, report or admin writes | all writes | Forced actions | Origin / Sec-Fetch-Site check plus a purpose- and scope-bound signed token (`security-api` "CSRF: every state-changing route…") | Form tokens are reusable for 2 h (P3-15), but each use still passes CSRF and limits | none |
| T3 | Change a gift after sending, or move it to another tree | A1 | Content swap | `gifts_guard` makes content, anonymity, tree and design immutable, even for the table owner (`sql/security` "gifts are immutable") | The DB owner can disable triggers | Supabase access controls |
| T4 | SQL injection | DB | Everything | Parameterised queries only; no callable database function builds SQL (dynamic SQL exists only in migration-time REVOKE blocks, quoted with `%I`) (`security-api` "injection"; `static/source` test) | none found | none |
| T5 | Stored XSS through name, greeting, message or report note | browsers | Session theft | EJS escaping; strict CSP with no inline script (`security-api` "injection"; e2e no console errors) | none found | none |
| T6 | Tamper with the audit log | A10 | Hide abuse | No UPDATE/DELETE/TRUNCATE for anyone, through triggers; delete only during the purge (`sql/security` "the audit log is append-only") | The **DB owner** can drop triggers | Supabase access logs; restrict who holds the owner password |
| T7 | Reveal early by changing the timezone | A6 | Owner opens early | The timezone locks once gifts exist (`sql/schema` C13) | Before any gift, an owner can pick an earlier zone (at most about 11 h earlier; only their own tree) | Accepted (Phase 1) |
| T8 | Swap ciphertext between gifts or trees | A1 | Read or misattribute | AAD binds the tree, gift and field (`security-privacy` "another tree id cannot decrypt") | none | none |

### R · Repudiation

| # | Threat | Asset · surface | Impact | Controls in place (test) | Remaining risk | Further mitigation |
|---|---|---|---|---|---|---|
| R1 | An admin denies reading or removing something | A10 | No accountability | Every login, failure, view of a reported message and action writes an audit row inside the same database function (`security-admin` "all audited"; `sql/security`) | Audit rows are deleted with everything else on 2027-03-31 | State this in the Privacy Policy (done) |
| R2 | An owner doesn't notice someone else used the tree | A4 | Silent takeover | `tree_events`: recovery, key replacement, sign out everywhere, pause, removals; shown as "Recent activity" (`sql/security` "security events") | Events record no device or IP (by design) | none |

### I · Information disclosure

| # | Threat | Asset · surface | Impact | Controls in place (test) | Remaining risk | Further mitigation |
|---|---|---|---|---|---|---|
| I1 | Read a message before the reveal | A1 · every route | Core promise broken | No route returns messages; the app role can't select ciphertext; opening is a domain function gated by the database clock (`security-privacy` "before the reveal: no page, API or owner reader…"; e2e network inspection) | A compromised **running server** holds the key (Phase 1 accepted risk) | Key rotation plan (Phase 6) |
| I2 | Read another owner's gifts after the reveal | A1, A2 | Privacy breach | `owner_open_gifts` takes the session hash; AAD is bound to the tree (`security-privacy` "each owner reads only their own tree") | none found | none |
| I3 | Unmask an anonymous sender | A3 | Harm to the sender | No name stored; the IP is kept only as an HMAC code, erased after 30 days; nothing in logs (`security-privacy` "anonymous senders at every layer") | The words themselves, legal process, platform logs | Stated plainly in Privacy and Safety ("Anonymous does not mean untraceable") |
| I4 | Admin reads any message | A1 | Insider snooping | Message access only while a report is open, each view audited (`sql/security` "readable only while its report is open"; `security-admin`) | None found: a gift report can be filed only by that tree's owner, after the reveal, when the owner can read the gift anyway | none |
| I5 | Cached private pages | A1, A4 | Leak through a shared cache | no-store on private pages; tree page `private, no-cache` (`security-privacy` "cached responses") | Vercel CDN behaviour isn't verified (P3-19) | Phase 6 live header check |
| I6 | Background jobs or exports leak content | A1 | Leak | Purge returns counts only; no export exists (`security-privacy` "background jobs reveal nothing") | none | none |
| I7 | Error messages reveal internals | DB, code | Reconnaissance | Generic errors with a request id; 4xx mapped to 400 (`security-api` "error responses carry no internals", P3-10) | none | none |
| I8 | Report form used as an oracle | A10 | Learn whether a tree is suspended or already reported | The same thanks page for new, repeated and honeypot reports; suspended trees look missing (`security-ops` "reports: … same answer") | none | none |
| I9 | Reveal time shows the owner's UTC offset | owner region | Rough location | Inherent to a public countdown (P3-16), disclosed | Accepted | none |
| I10 | Slug enumeration | A9 | Find trees | 60-bit random slugs; `missingTreePerIp` 120 per 10 min; noindex | none practical | none |

### D · Denial of service

| # | Threat | Asset · surface | Impact | Controls in place (test) | Remaining risk | Further mitigation |
|---|---|---|---|---|---|---|
| D1 | Flood one tree so nobody else can send | A7 | Targeted harassment | **No per-tree hard limit** (P3-02); over the soft limit, senders solve a puzzle; owners can pause; admins remove gifts (`gifts.test.js`; probe: 300 flood gifts, then a genuine sender succeeds) | Senders **without JavaScript** cannot send to a flooded tree until the window passes | Document; Phase 6 could add a no-JS fallback (e.g. a wait page) |
| D2 | Block a common phrase site-wide | A7 | Ordinary senders refused | `sameMessage` is soft only (P3-03 test: 25 senders, 0 refused) | Senders without JS sending a common phrase in a busy minute must wait | none |
| D3 | Mass tree creation | DB | Storage, spam | create limits: soft → puzzle, hard 30/h and 60/day per network, 1000/min globally (`create.test.js`) | A botnet with many networks; the puzzle is only a speed bump | Phase 6 monitoring |
| D4 | Large or malformed requests | app | Crashes | 16 KB bodies, 40 fields, length checks before database calls, 6 KB cookies ignored (`security-api` P3-10) | Platform limits apply first | none |
| D5 | Report flood | A10 | Moderator overload; pressure to suspend | 10 reports/h per network; one open report per reporter per tree; reports alone never suspend (`sql/security` "tree reports") | Many networks can still fill the queue | Queue groups reports per tree |
| D6 | Lock the owner out | A4 | Lose access | No per-tree recovery lock (limits are per network and global); key replacement needs the current key (`security-ownership` P3-08) | Global recovery cap (2000/h) could be exhausted by a large botnet | Phase 6 alerting |
| D7 | Admin lockout through the username limit | A5 | Moderation delayed by an hour | See S4 | Accepted | CLI; alerting |

### E · Elevation of privilege

| # | Threat | Asset · surface | Impact | Controls in place (test) | Remaining risk | Further mitigation |
|---|---|---|---|---|---|---|
| E1 | The app role reads or writes beyond its grants | DB | Bulk leak | Column grants, RLS on every table, nothing EXECUTE-able by PUBLIC, pinned `search_path` (`sql/security`; `security-privacy` "the app role cannot read reports…"; `check-prod-db`) | **Not yet checked on the real Supabase database** (it doesn't exist) | Run `npm run check-prod-db` before launch (Gate A) |
| E2 | Create an admin through the app | A5 | Full moderation power | `admin_cli_create` is not granted to `utt_app`; no route creates admins (`sql/security` "the app role cannot create admins") | none | none |
| E3 | A compromised app process acts as an admin | A5 | Moderation abuse | Every admin action is still audited, and message reads need an open report | Password verification happens in the app, so a compromised app could forge admin sessions | Accepted; noted in §I of the report |
| E4 | Supply chain | server | Code execution | 4 production dependencies, exact pins, sha512 integrity, no install scripts, CI actions pinned to commits (`static/deploy` P3-14; `npm audit`: 0) | `npm audit signatures` **not run** here (sigstore blocked) | Added to CI; Dependabot in Phase 6 |
| E5 | Deserialisation, SSRF, open redirect | server | Code execution or pivot | No server-side fetches of user URLs; `extended: false` parsers; only fixed relative redirects (`security-api` "no open redirects, SSRF or unsafe deserialisation") | none | none |

## 5. Changes from the Phase 1 model

- **D1 is mitigated differently.** The design had a soft per-tree limit with a challenge. It is now implemented (PoW in a Web Worker); the hard per-tree limit that Phase 2 shipped is gone.
- **New assets and threats:** reports and the audit log (A10, T-RPT; D5, I8, R1, T6).
- **New owner controls:** pause and sign out everywhere (S2, D1).
- **New residual risks:**
  - no-JS senders on flagged or flooded networks (D1, D2);
  - admin lockout by username limit (D7);
  - the app process verifies admin passwords (E3).
