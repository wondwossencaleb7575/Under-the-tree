# Under the Tree: Architecture

Status: **proposed** (Phase 1). Needs approval of decisions D2 and D3 in `00-DISCOVERY-REPORT.md`.

## 1. Constraints that shape everything

1. **Seven days to the first reveal.** Choose boring, proven technology the owner already maintains.
2. **Private messages, no accounts.** Ownership rests on a secret, so that secret must be designed and protected carefully.
3. **The reveal is a promise.** The server, and below it the database, decides when content can be read.
4. **Mobile-first, often on low-end Android phones and slow networks.** Small pages, no heavy front-end framework, animation that degrades gracefully.
5. **Abuse without accounts.** Limits cannot be per user, so they are layered per tree, per IP hash and globally, and escalate to a challenge instead of a block.

## 2. System overview

```
 Browser (HTML + small JS modules, strict CSP, no third-party scripts)
   │  HTTPS only (HSTS)
   ▼
 Vercel edge / CDN ── caches only public, non-personal pages (s-maxage=30)
   │
   ▼
 Express 5 app (Node 22, Vercel serverless function)
   ├─ security middleware: headers, request-size limits, Origin and CSRF checks,
   │                       session lookup, IP hashing, redacting logger
   ├─ routes: public · gift · owner · admin · pages · health · cron
   ├─ domain: trees · gifts · reveal · ownership · abuse · reports · admin
   └─ db: node-postgres pool (max 3 per instance) via the Supabase transaction pooler
   │      role utt_app: column-level grants and SECURITY DEFINER functions only
   ▼
 PostgreSQL (Supabase), private schema "utt"
   ├─ triggers: reveal_at computation, gift window, timezone lock
   ├─ functions: owner_open_gifts, owner_recover, consume_rate_limit, admin_*
   └─ RLS on; nothing exposed through the Supabase Data API
```

There is **no** Supabase client in the browser, no public database key in the browser, and no third-party JavaScript.

## 3. Stack and why

| Layer | Choice | Why | Rejected alternatives |
|---|---|---|---|
| Runtime | Node.js 22 LTS | Supported by Vercel, already used by the owner | |
| Web framework | Express 5 | Owner's proven stack (Exam-portal, eagle-labs-academy). Mature. | Next.js: larger surface, client and server boundaries easy to get wrong under time pressure |
| Views | EJS, server-rendered | `<%= %>` escapes by default. The first page works without JavaScript and loads fast on slow networks. | React SPA: bigger bundles, and every view becomes an API |
| Client | Plain ES modules, CSS, inline SVG, one `<canvas>` for snow | Small, no build step, fits a strict CSP | Three.js: heavy on low-end phones |
| Database | PostgreSQL 16 on Supabase | Real constraints, triggers and column privileges. The owner already uses Supabase. | Firebase/NoSQL: no relational constraints for the reveal and anonymity rules |
| DB driver | `pg` (node-postgres), parameterised queries only | Standard and minimal | ORMs: more surface, hide privilege errors |
| Validation | Hand-written validators in one module, unit-tested | A few fields with closed enums. No dependency needed. | |
| Types | `// @ts-check` with JSDoc, `tsc --noEmit --checkJs` in CI | Strict typing without a build step | Full TypeScript build: extra build step on a tight deadline |
| Tests | `node:test`, real throwaway PostgreSQL, Playwright (Chromium here; Firefox and WebKit in CI) | Matches the owner's projects | |
| Hosting | Vercel (Hobby or Pro, decision D3) | Owner's existing platform, HTTPS, CDN, cron | Render free tier: ~50 s cold starts are unacceptable at reveal time |

Planned runtime dependencies (5): `express`, `ejs`, `pg`, `cookie` (parsing only), `qrcode` (server-side SVG QR codes). Everything else, including CSRF, sessions, TOTP, AES-GCM, HMAC, proof-of-work and headers, is written on `node:crypto` with tests. Each piece is small, and keeping the list short cuts supply-chain risk.

## 4. Code layout (Phase 2)

```
under-the-tree/
  api/index.js              Vercel entry: exports the Express app
  src/
    app.js                  builds the app (middleware order is security-critical)
    config.js               reads and validates env vars; refuses to start if one is missing or weak
    db/pool.js              pool, statement timeout, error mapping
    db/*.js                 one module per aggregate, SQL parameterised only
    domain/                 trees, gifts, reveal, ownership, abuse, reports, admin
    security/               headers, csrf, sessions, crypto (AES-GCM/HMAC), ratelimit,
                            pow, client-ip, logger (redacting), errors
    validation/             field validators and normalisation (NFC, control-char stripping)
    routes/                 public, gifts, owner, admin, pages, health, cron
    views/                  EJS templates and partials
  public/                   css, js, fonts (self-hosted), img, og/*.png
  db/migrations/            0001_init.sql, ... (forward-only, numbered)
  db/tests/                 SQL test suites (based on docs/phase-1/evidence)
  scripts/                  migrate.js, admin-create.js, purge.js, check-prod-db.js
  test/                     unit/, integration/ (real PG), e2e/ (Playwright)
  docs/
  .github/workflows/ci.yml  lint, typecheck, unit, SQL suite, integration, e2e x3 browsers,
                            npm audit, secret scan
  vercel.json, .env.example, README.md
```

## 5. User flows

### 5.1 Create a tree

1. `GET /create` shows the form with a signed form token (purpose, issued at), a honeypot field, and the timezone pre-selected from `Intl.DateTimeFormat().resolvedOptions().timeZone`. The owner can change the timezone.
2. `POST /create`:
   1. Origin check and form-token check (valid signature, at least 3 s old, under 2 h old). Honeypot must be empty.
   2. If the browser already has a valid owner session for a live tree, show "You already have a tree" with a link to it. **One tree per browser.**
   3. Rate limit by IP hash. Over the soft limit, a proof-of-work challenge is required. Over the hard limit, refuse with a retry time.
   4. Validate every field: closed enums, length limits, NFC normalisation, control characters removed.
   5. Generate a 12-character slug (60 bits, retry on collision), a 160-bit recovery key and a 256-bit session token.
   6. Insert the tree. The database checks the timezone and computes `reveal_at`.
   7. Insert the session. Set the cookie. Redirect `303` to `/my-tree/welcome`.
3. `/my-tree/welcome` (`Cache-Control: no-store`, `Referrer-Policy: no-referrer`) shows the recovery key **once** with Copy and Download .txt buttons. A "I've saved my key" checkbox has to be ticked before continuing. Until then the dashboard keeps a banner up, and the key can be **re-issued** (rotated) from any signed-in session, so a missed save is fixable while the cookie survives.

### 5.2 Share

`/my-tree` shows the public link `https://<domain>/t/<slug>`, buttons for Copy, native Share (`navigator.share`), WhatsApp (`https://wa.me/?text=...`), and a QR code (`/t/<slug>/qr.svg`). The preview image (`og:image`) is a static PNG per theme. `og:title` is "Leave a gift under <display name>'s tree". There is no gift data in any preview.

### 5.3 Leave a gift

1. `GET /t/<slug>` is the public tree. It shows the display name, greeting, customised tree, sealed gift count, countdown, up to 48 gift boxes (shape, colour, ribbon and pattern only, in random sort-key order) and a "Leave a Gift" button. Header `X-Robots-Tag: noindex`. It is the same for every visitor, so it is cacheable.
2. `GET /t/<slug>/gift` shows the form with a signed form token, a honeypot field, and an **idempotency key** (a UUID generated in the page and kept for retries of the same form).
3. `POST /t/<slug>/gifts` (form post, or `fetch` for the animated version):
   1. Origin check, form token (at least 3 s old), honeypot, body under 16 KB.
   2. Limits per IP hash, per tree, global, and per identical message across trees. Over a soft limit, a challenge is required.
   3. Validation: message 1 to 1000 Unicode code points after NFC and trim; category, shape, colour, ribbon and pattern from closed lists; if `anonymous=true`, **any name sent is thrown away before storage.**
   4. Duplicate check: same `content_hash` on the same tree within 24 h returns the original confirmation.
   5. Encrypt the message and name (§6.4) and insert with `ON CONFLICT (tree_id, idempotency_key) DO NOTHING`. A retry returns the same confirmation and never creates a second gift.
   6. Confirmation: "Your gift is under the tree. They'll open it on Christmas Day."

### 5.4 Recover ownership on a new device

`GET /recover` shows a form. `POST /recover` (rate-limited per IP hash and globally): normalise the key (Crockford base32, dashes and spaces ignored), compute the HMAC, call `utt.owner_recover(key_hash, new_token_hash, expiry)`, set the cookie, and redirect. A wrong key always gets the same generic message after the same work. The key is never in a URL, a log or an error report.

### 5.5 Christmas reveal and opening

- Before `reveal_at`: `/my-tree` shows the sealed count, countdown and boxes. `/my-tree/gifts` shows "Still sealed". The database function returns zero rows anyway.
- From `reveal_at`: `/my-tree/gifts` pages through `utt.owner_open_gifts(session_token_hash, 24, offset)`, decrypts on the server, and renders. Opening a box plays an animation (reduced-motion users get a simple fade). `POST /my-tree/gifts/:id/opened` records `opened_at` for "new" badges. Gifts can be reopened at any time.
- Memory book (P1): `/my-tree/memory-book`, a print stylesheet producing a keepsake PDF from the browser.

### 5.6 Report, hide, delete

- The owner, after the reveal, can **hide** a gift immediately and **report** it (reason plus an optional note), which goes to the admin queue.
- Anyone can report a **tree** (offensive name or greeting) from the public page.
- The owner deletes the tree from `/my-tree/settings`: type the tree's name to confirm, CSRF token, then a hard delete. The cascade removes gifts, sessions and reports. Backups keep it until they age out; the Privacy Policy says so.

## 6. Ownership, sessions and secrets

### 6.1 Credentials

| Credential | Format | Entropy | Server stores | Where the user has it |
|---|---|---|---|---|
| Public tree slug | 12 chars, Crockford base32 lowercase | 60 bits | plain (it is public) | in the share link |
| **Recovery key** | `UTT1-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX` (32 Crockford chars) | 160 bits | `HMAC-SHA256(OWNER_KEY_PEPPER, "utt:owner:v1:"+key)` | shown once and downloadable; re-issuable while signed in |
| Owner session token | 43-char base64url | 256 bits | `SHA-256(token)` | `__Host-utt_s` cookie |
| Admin session token | 43-char base64url | 256 bits | `SHA-256(token)` | `__Host-utt_admin` cookie |

A fast keyed hash is correct here: 160-bit random keys cannot be brute-forced, so slow password hashing adds nothing. The pepper means a stolen database alone cannot even test guesses. **Admin passwords**, which people choose, use scrypt.

### 6.2 Cookies

| Cookie | Attributes |
|---|---|
| `__Host-utt_s` (owner) | `HttpOnly; Secure; SameSite=Lax; Path=/`; `Max-Age` up to 60 days, never beyond the tree's `delete_after` |
| `__Host-utt_admin` | `HttpOnly; Secure; SameSite=Strict; Path=/`; 8 h absolute, 30 min idle |

The `__Host-` prefix stops subdomains or plain-HTTP pages from setting or overwriting these cookies. Nothing secret is ever put in `localStorage`, `sessionStorage` or URLs.

### 6.3 CSRF

Every state-changing route is `POST`. It requires:

1. an `Origin` header equal to `APP_ORIGIN` (if `Origin` is missing, `Sec-Fetch-Site: same-origin` is required);
2. a synchronizer token in the form. For owner and admin forms that is `HMAC(APP_HMAC_KEY, purpose‖session-id)`. For public forms it is a signed `{purpose, slug, issued_at}`, which also gives the minimum-fill-time and expiry checks;
3. `SameSite` cookies as a third layer.

### 6.4 Message encryption at rest (decision D10, default yes)

- AES-256-GCM via `node:crypto`. Stored format: `version(1) ‖ key_id(1) ‖ iv(12) ‖ ciphertext ‖ tag(16)`.
- Additional authenticated data (AAD) is `utt:gift:v1:<tree_id>:<gift_id>:<field>`. A ciphertext copied to another row or tree fails to decrypt.
- Keys are in `MESSAGE_KEYS` (id → 32-byte key), and new writes use `MESSAGE_KEY_CURRENT`. Rotation is just adding a key; old keys stay for decryption.
- **What this protects against:** a leaked dump or backup, or someone browsing the database dashboard. **What it does not:** a compromised running server, which holds the key. The Privacy Policy says exactly this.
- Key backup: the keys are stored offline in the owner's password manager before launch. The Phase 6 checklist includes a test that decrypts with the backup copy.

## 7. Reveal engine

| Rule | Where it is enforced | Proven |
|---|---|---|
| The timezone must be an IANA region zone (or UTC) | app validation **and** trigger, against `utt.allowed_timezones` | C02, C05 |
| `reveal_at = make_timestamptz(2026,12,25,0,0,0,tz)` | trigger `trees_set_reveal` | C03, C04 |
| `reveal_at` within 24 Dec 10:00 UTC to 25 Dec 12:00 UTC | CHECK constraint | C01 |
| The app cannot write `reveal_at` | column grants (no INSERT or UPDATE on it) | C06 |
| The timezone locks after the first gift or after the reveal | trigger | C13 |
| Sealed content is readable only when `app_now() >= reveal_at` | `utt.owner_open_gifts` (the only path to `message_enc`) | C14, C15, C17, M2 |
| Gifts are refused from `reveal_at` (D7) | trigger `gifts_guard` | C16, C21 |
| `opened_at` cannot be set before the reveal | trigger `gifts_guard` | Phase 2 suite |

**Clock:** the database's `now()`, which is UTC and runs on the database host. The browser clock affects only the countdown display. Each page sends `server_now` so the countdown corrects for a wrong phone clock. When the countdown hits zero the page just reloads, and the server decides.

**Simulated time in tests:** test databases replace `utt.app_now()` with a version that reads `utt.test_now`. Production keeps `SELECT now()`. `scripts/check-prod-db.js` checks the production function's definition before every launch gate, and the deploy runbook makes that check mandatory.

**Year:** 2026 is fixed by the product decisions, so the CHECK bounds are literal values. Running again in 2027 needs a migration, which is intentional.

## 8. Public and private API boundaries

| Route | Who | Gets or changes | Data returned | Limits |
|---|---|---|---|---|
| `GET /`, `/how-it-works`, `/privacy`, `/terms`, `/safety` | anyone | | static content | CDN |
| `GET /create`, `POST /create` | anyone | creates a tree and a session | the owner's own data only | IP hash: 5/h soft, 30/day hard; global breaker |
| `GET /t/:slug` | anyone | | display name, greeting, design, `gift_count`, up to 48 box designs, `reveal_at`, `server_now` | CDN 30 s; slug lookups for missing trees: 60/10 min per IP hash |
| `GET /t/:slug/qr.svg` | anyone | | QR code for the public URL | CDN |
| `GET /t/:slug/gift`, `POST /t/:slug/gifts` | anyone | creates a gift | confirmation only | IP hash 20/10 min soft, 200/day hard; tree 60/10 min soft; global 3000/min soft; same message on more than 5 trees in 10 min means a challenge |
| `POST /t/:slug/report` | anyone | creates a tree report | confirmation | IP hash 10/h |
| `GET /api/challenge` | anyone | | signed proof-of-work challenge | IP hash 60/10 min |
| `GET /recover`, `POST /recover` | anyone | creates a session | redirect | IP hash 10/15 min hard; global 2000/h |
| `GET /my-tree…` | owner (cookie) | | own tree, count, settings | |
| `POST /my-tree/customize` | owner | own tree's appearance | | 30/10 min |
| `POST /my-tree/recovery-key` | owner | rotates the key | new key, shown once | 5/day |
| `GET /my-tree/gifts` | owner, **after the reveal** | | own gifts via `owner_open_gifts` | |
| `POST /my-tree/gifts/:id/{opened,hide,report}` | owner, after the reveal | own gift | | 60/10 min |
| `POST /my-tree/sign-out`, `/sign-out-everywhere`, `/delete` | owner | | | |
| `GET/POST /admin/*` | admin (password, TOTP, cookie) | moderation | metrics, queues, reported items only | login 5/15 min per IP hash, 10/h per username |
| `POST /cron/purge` | Vercel Cron (`Authorization: Bearer CRON_SECRET`) | retention purge | counts only | |
| `GET /healthz` | anyone | | `{"ok":true}` or 503, no details | |

Owner routes **never** take a tree ID from the URL or body. The tree always comes from the session, and sealed content comes from a database function that itself derives the tree from the session token hash. Gift IDs in owner routes are checked inside functions that join on that session's tree, so an attacker who changes an ID gets "not found".

## 9. Abuse protection

| Layer | Mechanism |
|---|---|
| Size | `express.urlencoded/json({limit: '16kb'})`; field length limits; at most 1 file upload (none in the MVP) |
| Bots | honeypot field (silently accept and drop); signed form token with a 3 s minimum and 2 h maximum age |
| Rate | `utt.consume_rate_limit(key, limit, window)`: fixed windows in PostgreSQL, shared by every serverless instance. Keys use `HMAC(IP_HASH_KEY, ip)`, never the raw IP. |
| Escalation | soft limit → **proof-of-work challenge** (a SHA-256 puzzle solved in a Web Worker, about 1 s on a low-end phone, tuned in Phase 3); hard limit → `429` with `Retry-After`. Blocks are temporary windows, never permanent bans. |
| Duplicates | idempotency key (per form) and `content_hash` per tree for 24 h; the same message across many trees triggers a challenge |
| Moderation | owner hide and report; public tree report; admin queue; admin remove gift or suspend tree; every action audited |
| Global | global gift and creation breakers (challenge for everyone), Vercel platform DDoS protection |

CGNAT (finding UTT-008) is why IP limits are generous and soft. Tree and global limits do the heavy lifting.

## 10. Logging, errors, monitoring

- **Structured JSON logs**, one line per request: request ID, method, route *pattern* (`/t/:slug`), status, duration, IP hash. **Never logged:** bodies, cookies, headers carrying tokens, recovery keys, messages, sender names, raw IPs. A redaction test plants canary secrets, runs the suite and greps every log line.
- **Errors:** a generic page or JSON `{"error":"<code>","message":"<friendly text>"}`. No stack traces, SQL text or constraint names in responses when `NODE_ENV=production`. PostgreSQL error codes are mapped to friendly messages.
- **Monitoring (Phase 6):** `/healthz` polled by an external uptime monitor, Vercel function logs, a daily purge report, and a manual watch during the reveal window (24 Dec 10:00 UTC to 25 Dec 12:00 UTC). A third-party error tracker is P1 and needs your approval.

## 11. Security headers

```
Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:;
  font-src 'self'; connect-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'none';
  form-action 'self'; object-src 'none'; upgrade-insecure-requests
Strict-Transport-Security: max-age=63072000; includeSubDomains   (preload only after the domain is final)
X-Content-Type-Options: nosniff
Referrer-Policy: strict-origin-when-cross-origin   (no-referrer on /my-tree/*, /recover, /admin/*)
Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Resource-Policy: same-origin
X-Frame-Options: DENY   (legacy browsers; CSP frame-ancestors is the main control)
Cache-Control: no-store   on every owner, recover and admin response
X-Robots-Tag: noindex   on /t/*, /my-tree/*, /recover, /admin/*
```

No CORS headers are sent at all. The app is same-origin only, so other origins cannot read responses.

## 12. Performance

- The public tree page needs **one query** for public tree fields plus the count, and **one** for up to 48 box designs, using the partial index `gifts_render`. It never touches message ciphertext.
- Public pages: `Cache-Control: public, s-maxage=30, stale-while-revalidate=120`. The owner banner on the public page is added by a small `fetch('/api/me')`, so the HTML stays identical for everyone.
- Static assets: versioned file names, `immutable`. Fonts: two self-hosted WOFF2 families (an elegant display serif and a clean sans-serif, both under the SIL Open Font License), subset to Latin, `font-display: swap`.
- The tree is inline SVG. Snow is one canvas, paused when the tab is hidden, and off when `prefers-reduced-motion` is set. Target: under 200 KB transferred on the first visit to a tree page.
- Database pool: `max: 3` per serverless instance, through the Supabase **transaction pooler**, `statement_timeout = 5s`.

## 13. Environment variables

All are server-side only and none is ever sent to the browser. `config.js` refuses to start if one is missing, a placeholder, or too short.

| Variable | Purpose | Notes |
|---|---|---|
| `NODE_ENV` | `production` / `development` / `test` | |
| `APP_ORIGIN` | e.g. `https://tree.example.com` | Origin checks, absolute links, previews |
| `DATABASE_URL` | pooled connection as `utt_app` | never the Supabase service-role key |
| `DATABASE_CA_CERT` | Supabase CA certificate (PEM) for TLS verification | optional; recommended |
| `MIGRATIONS_DATABASE_URL` | owner-role connection | **not set on Vercel**; used only by `scripts/migrate.js` on a trusted machine or in CI |
| `OWNER_KEY_PEPPER` | HMAC key for recovery keys | 32+ random bytes, base64 |
| `APP_HMAC_KEY` | CSRF and form tokens, proof-of-work challenges | 32+ bytes |
| `IP_HASH_KEY` | IP hashing for limits and abuse references | 32+ bytes |
| `MESSAGE_KEYS` | `1:<base64 32 bytes>[,2:...]` | back up offline (UTT-018) |
| `MESSAGE_KEY_CURRENT` | key ID used for new writes | |
| `CRON_SECRET` | authenticates `/cron/purge` | |
| `CLIENT_IP_HEADER` | header the platform sets for the client IP (Vercel: `x-real-ip`) | only this header is trusted |
| `POW_DIFFICULTY` | proof-of-work bits (optional) | default tuned in Phase 3 |
| `LOG_LEVEL` | `info` default | |

`.env.example` (Phase 2) contains placeholders only. `.env*` is git-ignored, and CI runs a secret scan.

## 14. Deployment considerations

- **Order of operations for each release:** run migrations (forward-only, from a trusted machine), then `check-prod-db`, then deploy the app, then smoke tests. Nothing is deployed without your explicit approval.
- **Regions:** put the Vercel function region and the Supabase region in the same place (for example both in Frankfurt). Pick where the database lives before creating the project, because it cannot be moved cheaply later.
- **Staging:** a second, free Supabase project and Vercel preview deployments with test-only data. The simulated-clock `app_now()` is allowed **only** there.
- **Backups:** depend on the Supabase plan (D3). If the plan has none, a nightly GitHub Actions `pg_dump`, encrypted, kept 14 days. Messages inside are already AES-encrypted. A restore drill happens in Phase 6.
- **Cron:** a daily Vercel Cron calls `/cron/purge`. It removes expired sessions, rate-limit windows, used challenges and abuse references older than 30 days, and from 31 March 2027 deletes trees. Check the plan's cron limits.
- **Rollback:** the app rolls back instantly on Vercel. Migrations are additive in launch week, with no destructive changes, so old app versions keep working.

## 15. Testing strategy (overview; detail in Phase 5)

| Level | What |
|---|---|
| SQL suite | Every database rule. Extends the 25 Phase 1 checks to cover all functions and privileges, with mutation checks. |
| Unit | validators, crypto format, CSRF tokens, proof-of-work verification, slug and key generation, log redaction |
| Integration | the real Express app against a throwaway PostgreSQL, using HTTP requests that attack every route (IDOR, early open, CSRF, XSS payloads, oversized bodies, duplicates, rate limits) |
| E2E | Playwright: create, share, gift (signed and anonymous), recover, simulated reveal, open, report, delete. Chromium here; Chromium, Firefox and WebKit plus mobile viewports in CI. |
| Static | `tsc --checkJs`, ESLint (EJS `<%-` banned except for partials), `npm audit`, secret scan, a client-bundle scan for secret names |
| Load | `autocannon` against a local stack: public tree page and gift submission at reveal-style bursts |
