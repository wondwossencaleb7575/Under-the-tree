# Under the Tree: API and endpoint inventory (Phase 3, updated in Phases 4 and 5)

17 December 2026 · branch `phase-3-security`; Phase 4 rows (#39–#43) and changed rows (#11, #15, #38) updated on `phase-4-reveal`; Phase 5 rows (#44–#48) and changed admin rows (#29, #32–#37) updated on `phase-5-admin` (18 December 2026)

This lists every route the app serves: **48 routes** plus static files. The list is enforced by a test: `test/integration/security-api.test.js` → "inventory: every route in the code is in the reviewed list, and nothing else exists". That test reads every `r.get/post/use` in `src/routes/` and fails if a route exists that isn't here. A second test, "inventory: what an anonymous visitor gets from every route", checks each row's *Visitor gets* column against the running app.

## Layers every request passes

Applied in this order in `src/app.js`:

1. **Request id and client IP.** The client IP is read from the configured trusted header only (`CLIENT_IP_HEADER`; `trust proxy` stays off). It is turned into `ipTag`, a keyed hash of the address (IPv6 grouped by /64). The raw address is never stored or logged.
2. **Security headers on every response** (`src/security/headers.js`):
   - CSP with `default-src 'self'`, no inline script, `frame-ancestors 'none'`;
   - HSTS (production);
   - `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, Referrer-Policy `strict-origin-when-cross-origin` (`same-origin` on private pages), Permissions-Policy;
   - COOP and CORP `same-origin`.
3. **Static files** from `public/` (no dotfiles, no directory listing).
4. **Body parsers:** urlencoded and JSON only, 16 KB, at most 40 fields, `extended: false` (no nested objects, so no prototype pollution). Other content types leave the body empty, and the form-token check then refuses the request.
5. **CSRF layer 1, `originCheck`:** on every non-GET request, `Origin` must equal `APP_ORIGIN`, or else `Sec-Fetch-Site` must be `same-origin`. A cross-site request gets 403.
6. **The routes below.** Every state-changing route also checks **CSRF layer 2:** a signed form token `{purpose, scope, issued, nonce}` (HMAC-SHA256 with `APP_HMAC_KEY`). The token is bound to its purpose and scope (the tree slug, the tree id or the admin id), with a minimum age on public forms and a maximum age of 2 h (owner 12 h, admin 8 h).
7. **404 for anything else.** PUT, PATCH and DELETE match no route. Node refuses TRACE itself. OPTIONS answers `200 Allow` with no CORS headers (P3-21).
8. **Error handler:** a generic message and the request id; no stack trace, SQL or path. Express 4xx errors become 400 (P3-10).

**Roles.**

| Role | Who | How the server knows |
|---|---|---|
| visitor | anyone | nothing; no account exists |
| owner | holds a valid `utt_s` / `__Host-utt_s` session cookie | the cookie's SHA-256 is looked up by `utt.owner_session()` in the database (60-day expiry, by the database clock) |
| admin | holds a valid `utt_admin` / `__Host-utt_admin` cookie | its SHA-256 goes to `utt.admin_session()` (8 h absolute, 30 min idle). Admins are created only by the CLI. |
| cron | holds the `CRON_SECRET` bearer | compared in constant time; absent secret means the route doesn't exist |

**Authorization isn't a role check in JavaScript.** Every owner and admin function in the database takes the token *hash* and finds the tree or admin from it. A caller can only ever name *their own* tree; ids in the URL or body are never trusted for ownership. The app role `utt_app` has no direct access to the tables that hold secrets, reports, events, admin data, rate limits or the audit log (column grants plus RLS; `scripts/check-prod-db.js` verifies this).

**Rate-limit rules** (`src/security/rate-limits.js`). Soft: above it, a solved proof-of-work is required. Hard: above it, 429 with `Retry-After`.

| Rule | Window | Soft | Hard |
|---|---|---|---|
| giftPerIp | 10 min | 20 | 120 |
| giftPerIpDay | 24 h | 100 | 600 |
| giftPerTree | 10 min | 60 | none (unlimited gifts) |
| giftGlobal | 1 min | 3000 | 20 000 |
| sameMessage | 10 min | 5 | none |
| createPerIp | 1 h | 5 | 30 |
| createPerIpDay | 24 h | 20 | 60 |
| createGlobal | 1 min | 300 | 1000 |
| recoverPerIp | 15 min | n/a | 10 |
| recoverGlobal | 1 h | n/a | 2000 |
| reportPerIp | 1 h | n/a | 10 |
| ownerWrite (per tree) | 10 min | n/a | 120 |
| ownerWriteSession | 10 min | n/a | 60 |
| keyCheck (wrong current key) | 1 h | n/a | 10 |
| rotateKey | 24 h | n/a | 5 |
| missingTreePerIp (unknown slugs) | 10 min | n/a | 120 |
| adminLoginPerIp | 15 min | n/a | 5 |
| adminLoginPerUser (keyed username) | 1 h | n/a | 10 |
| adminLoginGlobal | 1 h | n/a | 100 |
| adminWrite (per admin) | 10 min | n/a | 120 |
| suspect (bot signals per network) | 1 h | 3 → all that network's gift and create posts need a solution | none |

## Routes

The "Visitor gets" column is what the inventory test asserts for an anonymous request. For POST routes, the test sends a valid form token and valid input but no session.

### Public pages

| # | Method | Path | Access | Authorization | Input and validation | Limits | Returns (sensitive?) | Cache | Visitor gets |
|---|---|---|---|---|---|---|---|---|---|
| 1 | GET | `/` | visitor | none | none | none | landing page; no personal data | public 60 s / CDN 300 s | 200 |
| 2 | GET | `/how-it-works` | visitor | none | none | none | fixed relative redirect to `/#how-it-works` (no user input, so no open redirect) | default | 301 |
| 3 | GET | `/privacy` | visitor | none | none | none | policy text | public 300 s | 200 |
| 4 | GET | `/terms` | visitor | none | none | none | terms text | public 300 s | 200 |
| 5 | GET | `/safety` | visitor | none | none | none | safety text | public 300 s | 200 |
| 44 | GET | `/help` | visitor | none | none | none | help, FAQ and contact text; the operator's name and email when configured, otherwise "will be published before launch" (Phase 5) | public 300 s | 200 |
| 6 | GET | `/healthz` | visitor | none | none | none | `{ok}` only: no versions, no errors | no-store | 200 |

### Creating a tree

| # | Method | Path | Access | Authorization | Input and validation | Limits | Returns (sensitive?) | Cache | Visitor gets |
|---|---|---|---|---|---|---|---|---|---|
| 7 | GET | `/create` | visitor | none | none | none | the form, a `create` form token, the puzzle difficulty | no-store | 200 |
| 8 | POST | `/create` | visitor | CSRF 1 + token `create` (min age 3 s) | name ≤ 40, greeting ≤ 160 (cleaned text); design fields are enums; timezone from `utt.timezones`; honeypot. The 13+ rule is a statement on the form, not a checked field. | createPerIp, createPerIpDay, createGlobal (soft → puzzle); suspect | **The recovery key, shown once** (only its HMAC is stored) and a new owner session cookie | no-store | 201 |

### Public tree

| # | Method | Path | Access | Authorization | Input and validation | Limits | Returns (sensitive?) | Cache | Visitor gets |
|---|---|---|---|---|---|---|---|---|---|
| 9 | GET | `/tree/:slug` | visitor (owner sees extra links) | none; `isOwner` is computed from the session, never from input | slug: 12 Crockford characters, else 404 | missingTreePerIp | name, greeting, design, gift count, box designs, reveal time. **No** message, sender, category or status. | private, no-cache; noindex | 200 |
| 10 | GET | `/tree/:slug/qr.svg` | visitor | none | slug | missingTreePerIp | QR code of the public URL | public 1 day | 200 |
| 11 | GET | `/api/trees/:slug` | visitor | none | slug | missingTreePerIp | same fields as #9 as JSON (allowlist test), plus `revealed` (decided by the database clock; the countdown asks it at zero) | no-store; noindex | 200 |

### Reports

| # | Method | Path | Access | Authorization | Input and validation | Limits | Returns (sensitive?) | Cache | Visitor gets |
|---|---|---|---|---|---|---|---|---|---|
| 12 | GET | `/tree/:slug/report` | visitor | none | slug (active trees only) | missingTreePerIp | the form and a `report` token | no-store; noindex | 200 |
| 13 | POST | `/tree/:slug/report` | visitor | CSRF 1 + token `report` scoped to the slug (min age 1 s) | reason from 7 values; note ≤ 500 (cleaned); honeypot | reportPerIp; suspect on a forged token | the same thanks page whether new, repeated or honeypot (no oracle). Stores a keyed reporter code, never the IP. | no-store; noindex | 200 |

### Sending a gift

| # | Method | Path | Access | Authorization | Input and validation | Limits | Returns (sensitive?) | Cache | Visitor gets |
|---|---|---|---|---|---|---|---|---|---|
| 14 | GET | `/send/:slug` | visitor | none | slug; closed and paused trees show a notice | missingTreePerIp | the form, a `gift` token and the puzzle settings | no-store; noindex | 200 |
| 15 | POST | `/send/:slug` | visitor | CSRF 1 + token `gift` scoped to the slug (min age 3 s) | message 1–1000 (cleaned); sender ≤ 40 or anonymous (the name is dropped); 4 design enums; idempotency key; honeypot. The database refuses paused, suspended, deleted or revealed trees. | giftPerIp, giftPerIpDay, giftPerTree (soft only), giftGlobal, sameMessage (soft only); suspect | 303 to `/placed`; JSON `{ok, giftCount}` counted after the insert. The same idempotency key with different content → 409 `already_placed` (nothing stored; the form comes back with a new key). Tree deleted meanwhile → 404. Database unavailable → 503 + `Retry-After`. Message and name are stored encrypted (AES-256-GCM) and never returned. | no-store | 303 |
| 16 | GET | `/send/:slug/placed` | visitor | none | slug | missingTreePerIp | confirmation and count | no-store; noindex | 200 |

### Owner

| # | Method | Path | Access | Authorization | Input and validation | Limits | Returns (sensitive?) | Cache | Visitor gets |
|---|---|---|---|---|---|---|---|---|---|
| 17 | GET | `/recover` | visitor | none | `n` notice from an allowlist | none | the form | no-store | 200 |
| 18 | POST | `/recover` | visitor | CSRF 1 + token `recover` (min age 1 s) | the key is normalised. Every failure (malformed, wrong, deleted tree) gets the **same** 422 message. | recoverPerIp, recoverGlobal, counted *before* the key is checked; suspect on a forged token | on success a **new** session token (no fixation) and the old session is ended | no-store | 422 (wrong key) |
| 19 | GET | `/api/me` | visitor / owner | session | none | none | `{owner: {slug, displayName, keyConfirmed}}` or `{owner: null}` | no-store | 200 `{owner:null}` |
| 20 | GET | `/my-tree` | owner | session → `utt.owner_tree` | `n` notice from an allowlist | none | owner page: settings, link, box designs, the last 8 security events (no IPs or secrets). **No messages before the reveal.** | no-store | 200 "no tree on this device" |
| 21 | GET | `/my-tree/delete` | owner | session | none | none | confirmation form with a `delete` token | no-store | 303 → `/my-tree` |
| 22 | POST | `/my-tree/customize` | owner | session + CSRF 1 + token `owner` scoped to the tree | same rules as create; timezone locked once gifts exist (database) | ownerWrite, ownerWriteSession | 303 or the form with errors | no-store | 401 |
| 23 | POST | `/my-tree/key-saved` | owner | same | none | same | 303 | no-store | 401 |
| 24 | POST | `/my-tree/recovery-key` | owner | same; **after confirmation, the current key is also required** (P3-08) | `current_key` | same + keyCheck (wrong guesses) + rotateKey (peeked, then counted on success) | **The new key, shown once**; other sessions keep working (P3-17) | no-store | 401 |
| 25 | POST | `/my-tree/gifts` | owner | same | `paused` must be `1` or `0`, else 400 | same | 303 `?n=paused` / `resumed` or JSON | no-store | 401 |
| 26 | POST | `/my-tree/sign-out` | owner | same | none | same | ends this session; clears the cookie | no-store | 401 |
| 27 | POST | `/my-tree/sign-out-everywhere` | owner | same | none | same | ends **every** session of the tree, this one included; recorded as an event | no-store | 401 |
| 28 | POST | `/my-tree/delete` | owner | session + token `delete` | `confirm` must be `delete` | same | deletes the tree and its gifts (database cascade) | no-store | 401 |

### Christmas morning (Phase 4)

Every row: the session is checked in the database; the tree comes from the session, never from the URL; the reveal is decided by `utt.reveal_reached()` on the database clock. Before the reveal: **403** with the sealed page (no content fetched). Not signed in: GET → 303 `/my-tree`, POST → 401. A gift of another tree, a removed gift or a malformed id: **404**. Query strings, cookies, headers and client clocks decide nothing.

| # | Method | Path | Access | Authorization | Input and validation | Limits | Returns (sensitive?) | Cache | Visitor gets |
|---|---|---|---|---|---|---|---|---|---|
| 39 | GET | `/my-tree/open` | owner, after the reveal | session → `utt.owner_gift_summary`, `utt.owner_gift_boxes` | `page` 1–2000 (else 1); past the last page 404 | none | box designs, gift ids and opened flags, 24 per page; **no content** | no-store; Referrer-Policy same-origin | 303 → `/my-tree` |
| 40 | GET | `/my-tree/open/:id` | owner, after the reveal | session → `utt.owner_gift` | UUID | none | wrapped: design only. Opened: message, category, and the sender's name if signed ("chose to stay anonymous" otherwise). **Never the placement time.** | no-store; same-origin | 303 → `/my-tree` |
| 41 | POST | `/my-tree/open/:id` | owner, after the reveal | session + CSRF 1 + token `open` scoped to the tree | UUID | ownerOpen (600 / 10 min / session) | records the first opening (atomic; repeats keep the first time); 303 to the gift | no-store | 401 |
| 42 | POST | `/my-tree/open/:id/report` | owner, after the reveal | same | reason from 7 values; note ≤ 500 (cleaned); 422 otherwise | ownerWrite, ownerWriteSession | stores one open report for moderators (`utt.owner_report_gift`); 303 | no-store | 401 |
| 43 | GET | `/my-tree/memories` | owner, after the reveal | session → `utt.owner_memory_book` | `page` as #39 | none | opened gifts with their content, 12 per page, in the order they were opened | no-store; same-origin | 303 → `/my-tree` |

### Admin

| # | Method | Path | Access | Authorization | Input and validation | Limits | Returns (sensitive?) | Cache | Visitor gets |
|---|---|---|---|---|---|---|---|---|---|
| 29 | GET | `/admin` | admin (login form otherwise) | admin session → `utt.admin_overview`, `admin_queue`, `admin_audit_page`, `admin_recent_errors` | none | none | **Phase 5 overview:** aggregate counts (trees, gifts, reports by status, 14 days of daily totals), the 10 oldest active reports, recent moderation, recent server errors (route pattern and reference only), database round trip. **No message text, slug list of owners, or credentials.** | no-store, noindex, nofollow | 200 (login form) |
| 30 | POST | `/admin/login` | visitor | CSRF 1 + token `admin-login` (min age 0.5 s) | username pattern; password ≤ 200; 6-digit TOTP | adminLoginPerIp, adminLoginPerUser, adminLoginGlobal, counted first | one generic failure message; dummy scrypt for unknown names; the `utt_admin` cookie on success | no-store | 401 |
| 31 | POST | `/admin/sign-out` | admin | admin session + token `admin` (scope = admin id) | none | adminWrite | revokes the session in the database; audited | no-store | 401 |
| 32 | GET | `/admin/find` | admin | admin session | `tree`: a slug or a full tree link (strict regex) | none | 303 to the tree page; 422 with the overview if it isn't one | no-store | 303 → `/admin` |
| 33 | GET | `/admin/trees/:slug` | admin | admin session → `utt.admin_tree_detail` | slug | none | code, name, greeting, status, owner and moderator pause flags, gift and removed counts, created and reveal times, owner timezone, tree reports (with status and resolution), gift reports (id, reason, status), moderation history (≤ 50). **No messages, no owner credentials.** | no-store | 303 → `/admin` |
| 34 | POST | `/admin/trees/:slug/:action` | admin | admin session + token `admin` | action ∈ review / suspend / unsuspend / dismiss / pause_gifts / resume_gifts / delete; every action but review needs a listed `reason` (422); optional `note` ≤ 300; delete needs the slug typed again (422); 409 if it no longer applies | adminWrite | 303; audited in the same transaction with reason and note | no-store | 401 |
| 35 | GET | `/admin/gift-reports/:id` | admin | admin session → `utt.admin_gift_report` (facts and history), plus `utt.admin_reported_gift` while active | UUID | none | report facts, status and history for any report; **the gift's message (and sender if signed) only while the report is pending or under review**, and every such view is audited. Closed reports show no message (Phase 5, P5-01). | no-store | 303 → `/admin` |
| 36 | POST | `/admin/gift-reports/:id/:action` | admin | admin session + token `admin` | UUID; action ∈ review / remove / restore / dismiss; every action but review needs a listed `reason` (422); note ≤ 300; 409 if it no longer applies. Restore works after the report closed. | adminWrite | 303; audited; the owner sees a removal event | no-store | 401 |
| 37 | GET | `/admin/audit` | admin | admin session → `utt.admin_audit_page` | `action` (allowlist), `before` (digits only) | none | 50 rows a page, newest first, keyset paging: time, moderator, action, target, reason, note (ids, slug, previous status; never message text) | no-store | 303 → `/admin` |
| 45 | GET | `/admin/trees` | admin | admin session → `utt.admin_trees` | `q` ≤ 60 (a code, a link, or part of a display name; wildcards escaped), `filter` ∈ all / active / hidden / paused / reported, `page` | none | 25 trees a page: code, name, status, pause flags, gift count, active reports, created, reveal. **No messages, no credentials.** | no-store | 303 → `/admin` |
| 46 | GET | `/admin/reports` | admin | admin session → `utt.admin_reports` | `kind`, `status`, `reason` (allowlists), `page` | none | 25 reports a page, active first: kind, tree, category, owner's note (truncated), status, times, resolution. **No message text.** | no-store | 303 → `/admin` |
| 47 | GET | `/admin/settings` | admin | admin session → `utt.service_state` | none | none | maintenance switch state and message; whether the operator details are configured (yes/no only) | no-store | 303 → `/admin` |
| 48 | POST | `/admin/settings/maintenance` | admin | admin session + token `admin` | `maintenance` ∈ on / off; `message` ≤ 200, one line; turning it on needs `confirm=yes` (422) | adminWrite | 303; audited (`maintenance_on/off`, with the message); this instance obeys at once, others within `MAINTENANCE_CACHE_MS` | no-store | 401 |

### Maintenance mode (Phase 5)

While maintenance is on (the `MAINTENANCE_MODE` env switch or the dashboard switch), every route except `/admin*`, `/cron/*`, `/healthz` and `/privacy`, `/terms`, `/safety`, `/help` answers **503** with `Retry-After: 300` and `Cache-Control: no-store`. The database separately refuses new trees and gifts (`utt:maintenance`). Pages cached publicly before it began (`/` for 60 s, CDN up to 300 s) may still be served from a cache for that long; they hold no personal data.

Phase 5 rows are numbered from 44 so that earlier numbers stay stable; they are listed next to the routes they belong with.

### Cron

| # | Method | Path | Access | Authorization | Input and validation | Limits | Returns (sensitive?) | Cache | Visitor gets |
|---|---|---|---|---|---|---|---|---|---|
| 38 | GET | `/cron/purge` | cron | `Authorization: Bearer CRON_SECRET`, compared with SHA-256 and `timingSafeEqual`; route is 404 when no secret is set | none | none (idempotent) | `{ok, done, purged: {counts}}`: counts only, no content. Works in batches for up to 8 s; whatever remains is done by the next run | no-store, noindex | 404 (no secret in the test config) / 401 |

### Static files (not routes)

`/css/*`, `/js/*`, `/fonts/*`, `/img/*`, `/favicon.svg`, `/robots.txt`. These are versioned by content hash and contain no user data. On Vercel they may be served by the CDN, so `vercel.json` repeats the essential headers for them (P3-19; **not verified on a real deployment**).

## Data that never leaves the server through any route

- **Recovery key verifiers, session token hashes, admin password hashes, TOTP secrets.** No route returns them, and `utt_app` can't even select those columns.
- **Gift message and sender name before the reveal.** They are stored only as AES-256-GCM ciphertext bound to the tree and gift. No route decrypts them, except #35 for a gift with an open report.
- **After the reveal:** routes #40 and #43 decrypt only the session owner's own gifts (`src/domain/opening.js`, AAD bound to the session's tree), and #40 only once the gift has been unwrapped. The database returns no content before the reveal, for another tree, or for a removed gift.
- **Anonymous senders:** no name is stored. The network is kept only as a keyed code, erased after 30 days.
- **IP addresses:** never stored or logged; only keyed `ipTag` codes.
