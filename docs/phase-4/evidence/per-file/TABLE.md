| # | Suite | Test (states the expected behaviour) | Actual | Result |
|---|---|---|---|---|
| 1 | `unit/config.test.js` | valid development config loads | All assertions held | **PASS** |
| 2 | `unit/config.test.js` | missing or weak secrets are refused, and errors never echo values | All assertions held | **PASS** |
| 3 | `unit/config.test.js` | production requires https, client IP header, legal contact, cron secret and TLS to the database | All assertions held | **PASS** |
| 4 | `unit/config.test.js` | APP_ORIGIN must be a bare origin | All assertions held | **PASS** |
| 5 | `unit/crypto.test.js` | slugs: 12 Crockford characters, no collisions in 20k draws | All assertions held | **PASS** |
| 6 | `unit/crypto.test.js` | slugs: every alphabet character appears (not predictable or biased to a subset) | All assertions held | **PASS** |
| 7 | `unit/crypto.test.js` | recovery keys: 160 bits, display form round-trips, typos normalised | All assertions held | **PASS** |
| 8 | `unit/crypto.test.js` | owner key hash depends on the server pepper | All assertions held | **PASS** |
| 9 | `unit/crypto.test.js` | form tokens: purpose, scope, age and signature are all enforced | All assertions held | **PASS** |
| 10 | `unit/crypto.test.js` | message encryption: AES-256-GCM round trip, bound to tree, gift and field | All assertions held | **PASS** |
| 11 | `unit/security.test.js` | TOTP: RFC 6238 SHA-1 test vectors (last 6 digits) | All assertions held | **PASS** |
| 12 | `unit/security.test.js` | TOTP: one step of drift either way, codes work once (step must increase), junk refused | All assertions held | **PASS** |
| 13 | `unit/security.test.js` | TOTP secret is stored encrypted and bound to its admin (AAD) | All assertions held | **PASS** |
| 14 | `unit/security.test.js` | admin passwords: scrypt verifier, constant-time check, bounded parameters, length policy | All assertions held | **PASS** |
| 15 | `unit/security.test.js` | proof-of-work: bound to the form token, nonce format strict, difficulty enforced, replay id stable | All assertions held | **PASS** |
| 16 | `unit/security.test.js` | rate-limit arithmetic: hard limits refuse above the limit, soft limits flag, peeks count the current request | All assertions held | **PASS** |
| 17 | `unit/security.test.js` | cron bearer check is exact and constant-time | All assertions held | **PASS** |
| 18 | `unit/security.test.js` | P3-04: TLS settings inside database URLs are refused or stripped; TLS comes only from explicit modes | All assertions held | **PASS** |
| 19 | `unit/security.test.js` | config: CRON_SECRET and POW_BITS are validated | All assertions held | **PASS** |
| 20 | `unit/security.test.js` | admin tree lookup accepts a slug or a full link and nothing else | All assertions held | **PASS** |
| 21 | `unit/security.test.js` | reporter references are keyed 32-byte hashes, the same for one network, never the address | All assertions held | **PASS** |
| 22 | `unit/validation.test.js` | cleanText: trims, NFC-normalises, strips bidi overrides and control characters | All assertions held | **PASS** |
| 23 | `unit/validation.test.js` | cleanText: counts characters (code points), keeps emoji joiners | All assertions held | **PASS** |
| 24 | `unit/validation.test.js` | cleanText: rejects non-strings and lone surrogates | All assertions held | **PASS** |
| 25 | `unit/validation.test.js` | tree: valid input passes, defaults fill optional decorations | All assertions held | **PASS** |
| 26 | `unit/validation.test.js` | tree: name required and limited to 40 characters | All assertions held | **PASS** |
| 27 | `unit/validation.test.js` | tree: unknown enum values and timezones are refused | All assertions held | **PASS** |
| 28 | `unit/validation.test.js` | tree: mass assignment is impossible (only known fields are copied) | All assertions held | **PASS** |
| 29 | `unit/validation.test.js` | gift: anonymous discards any name that was sent | All assertions held | **PASS** |
| 30 | `unit/validation.test.js` | gift: anonymity cannot be forced by extra fields | All assertions held | **PASS** |
| 31 | `unit/validation.test.js` | gift: signed requires a name | All assertions held | **PASS** |
| 32 | `unit/validation.test.js` | gift: message 1..1000 characters | All assertions held | **PASS** |
| 33 | `unit/validation.test.js` | gift: HTML is kept as plain text (escaped on output, never interpreted) | All assertions held | **PASS** |
| 34 | `unit/validation.test.js` | gift: enums and idempotency key are strict | All assertions held | **PASS** |
| 35 | `static/deploy.test.js` | vercel.json: daily purge cron, and security headers on static files (P3-19) | All assertions held | **PASS** |
| 36 | `static/deploy.test.js` | .vercelignore keeps secrets, tests, docs and tooling out of the deployment | All assertions held | **PASS** |
| 37 | `static/deploy.test.js` | robots.txt keeps private and moderation pages out of search engines | All assertions held | **PASS** |
| 38 | `static/deploy.test.js` | P3-14: CI actions are pinned to full commit SHAs | All assertions held | **PASS** |
| 39 | `static/deploy.test.js` | .env.example documents every Phase 3 setting with no values for secrets | All assertions held | **PASS** |
| 40 | `static/deploy.test.js` | dependencies stay pinned to exact versions with integrity hashes | All assertions held | **PASS** |
| 41 | `static/source.test.js` | templates: unescaped output (<%-) is only used for includes and server-built SVG | All assertions held | **PASS** |
| 42 | `static/source.test.js` | templates: no inline styles or inline scripts (the CSP forbids them) | All assertions held | **PASS** |
| 43 | `static/source.test.js` | browser code never builds HTML from strings or evaluates code | All assertions held | **PASS** |
| 44 | `static/source.test.js` | SQL: queries are parameterised (no interpolation except fixed column lists) | All assertions held | **PASS** |
| 45 | `static/source.test.js` | the option lists match the database CHECK constraints exactly | All assertions held | **PASS** |
| 46 | `static/source.test.js` | no secrets are committed: .env is ignored and the example has no values | All assertions held | **PASS** |
| 47 | `sql/integrity-reveal.test.js` | I1 a gift needs a real tree; a gift report must name its own gift's tree (even for the table owner) | All assertions held | **PASS** |
| 48 | `sql/integrity-reveal.test.js` | I2 the retired content fingerprint can be neither written nor read by the app; request_hash is 32 bytes | All assertions held | **PASS** |
| 49 | `sql/integrity-reveal.test.js` | I3 a new gift cannot arrive already opened, and the opening time is set once, after the reveal only | All assertions held | **PASS** |
| 50 | `sql/integrity-reveal.test.js` | C1 (P4-06) a timezone change waits for a gift in flight, then is refused because the gift exists | All assertions held | **PASS** |
| 51 | `sql/integrity-reveal.test.js` | C2 (P4-06) a pause or a deletion during a gift in flight waits for it; nothing is half-stored | All assertions held | **PASS** |
| 52 | `sql/integrity-reveal.test.js` | C3 many gifts at once on one tree: all stored, none blocks another | All assertions held | **PASS** |
| 53 | `sql/integrity-reveal.test.js` | R1 every allowed zone reveals at its own local midnight on 25 December 2026 | All assertions held | **PASS** |
| 54 | `sql/integrity-reveal.test.js` | R2 Africa/Addis_Ababa (UTC+3): sealed at -1 s, open at the exact instant and at +1 s | All assertions held | **PASS** |
| 55 | `sql/integrity-reveal.test.js` | R2 Pacific/Kiritimati (first place on Earth (UTC+14)): sealed at -1 s, open at the exact instant and at +1 s | All assertions held | **PASS** |
| 56 | `sql/integrity-reveal.test.js` | R2 Pacific/Pago_Pago (among the last (UTC-11)): sealed at -1 s, open at the exact instant and at +1 s | All assertions held | **PASS** |
| 57 | `sql/integrity-reveal.test.js` | R2 Australia/Sydney (summer time in December (UTC+11)): sealed at -1 s, open at the exact instant and at +1 s | All assertions held | **PASS** |
| 58 | `sql/integrity-reveal.test.js` | R2 America/Santiago (summer time in December (UTC-3)): sealed at -1 s, open at the exact instant and at +1 s | All assertions held | **PASS** |
| 59 | `sql/integrity-reveal.test.js` | R2 Asia/Kathmandu (UTC+5:45): sealed at -1 s, open at the exact instant and at +1 s | All assertions held | **PASS** |
| 60 | `sql/integrity-reveal.test.js` | R2 America/St_Johns (UTC-3:30): sealed at -1 s, open at the exact instant and at +1 s | All assertions held | **PASS** |
| 61 | `sql/integrity-reveal.test.js` | R2 UTC (UTC): sealed at -1 s, open at the exact instant and at +1 s | All assertions held | **PASS** |
| 62 | `sql/integrity-reveal.test.js` | R3 gifts close at the reveal instant: -1 s accepted, exact refused | All assertions held | **PASS** |
| 63 | `sql/integrity-reveal.test.js` | O1 before the reveal nothing opens and nothing is returned, even with a valid session | All assertions held | **PASS** |
| 64 | `sql/integrity-reveal.test.js` | O2 after the reveal a wrapped gift shows only its wrapping; unwrapping reveals it, once and for good | All assertions held | **PASS** |
| 65 | `sql/integrity-reveal.test.js` | O3 another owner, a revoked session or a forged token get nothing; a gift id from another tree opens nothing | All assertions held | **PASS** |
| 66 | `sql/integrity-reveal.test.js` | O4 a gift removed by moderators disappears from every owner view and cannot be opened | All assertions held | **PASS** |
| 67 | `sql/integrity-reveal.test.js` | O5 (concurrency) ten simultaneous unwraps of one gift: all succeed, one opening time | All assertions held | **PASS** |
| 68 | `sql/integrity-reveal.test.js` | O6 (concurrency) moderation while the owner is opening: never an error, never removed content | All assertions held | **PASS** |
| 69 | `sql/integrity-reveal.test.js` | O7 paging is bounded: at most 100 boxes and 50 memories per call; negative offsets are treated as 0 | All assertions held | **PASS** |
| 70 | `sql/integrity-reveal.test.js` | P1 (P4-02) the purge works in batches and reports when more is left; callers loop until done | All assertions held | **PASS** |
| 71 | `sql/integrity-reveal.test.js` | D1 (P4-14) check-prod-db notices a stored reveal time that no longer matches the time-zone rules | All assertions held | **PASS** |
| 72 | `sql/integrity-reveal.test.js` | M1 the reveal tests above would catch a broken reveal rule | All assertions held | **PASS** |
| 73 | `sql/schema.test.js` | C01 every allowlisted zone yields a reveal inside the CHECK bounds | All assertions held | **PASS** |
| 74 | `sql/schema.test.js` | C02 POSIX and abbreviation strings are not allowlisted | All assertions held | **PASS** |
| 75 | `sql/schema.test.js` | C03/C04 reveal_at is midnight on 25 Dec in the owner timezone | All assertions held | **PASS** |
| 76 | `sql/schema.test.js` | C05 a POSIX timezone is rejected on insert | All assertions held | **PASS** |
| 77 | `sql/schema.test.js` | C06 the app role cannot write reveal_at (insert or update) | All assertions held | **PASS** |
| 78 | `sql/schema.test.js` | C07 the app role cannot read owner_key_hash or key_confirmed_at | All assertions held | **PASS** |
| 79 | `sql/schema.test.js` | the app role cannot UPDATE or DELETE trees or gifts directly | All assertions held | **PASS** |
| 80 | `sql/schema.test.js` | the app role cannot read or modify sessions or rate limits directly | All assertions held | **PASS** |
| 81 | `sql/schema.test.js` | C08 an anonymous gift can never carry a sender name; a signed one must | All assertions held | **PASS** |
| 82 | `sql/schema.test.js` | C09 the same idempotency key stores one gift | All assertions held | **PASS** |
| 83 | `sql/schema.test.js` | C10-C12 the app role cannot read message, sender, anonymity or category | All assertions held | **PASS** |
| 84 | `sql/schema.test.js` | C13 the timezone locks once gifts exist | All assertions held | **PASS** |
| 85 | `sql/schema.test.js` | owner_update_tree changes only the session tree, and validates enums | All assertions held | **PASS** |
| 86 | `sql/schema.test.js` | owner_session resolves only valid sessions | All assertions held | **PASS** |
| 87 | `sql/schema.test.js` | session expiry is capped at 60 days | All assertions held | **PASS** |
| 88 | `sql/schema.test.js` | C14 sealed: nothing comes out on 17 Dec | All assertions held | **PASS** |
| 89 | `sql/schema.test.js` | C15/C16 sealed one second before Addis midnight, and gifts still accepted | All assertions held | **PASS** |
| 90 | `sql/schema.test.js` | C17-C20 opens at Addis midnight, own tree only, anonymous gifts have no sender | All assertions held | **PASS** |
| 91 | `sql/schema.test.js` | C21 gifts are refused from the reveal moment | All assertions held | **PASS** |
| 92 | `sql/schema.test.js` | suspended trees refuse gifts | All assertions held | **PASS** |
| 93 | `sql/schema.test.js` | C22 sign-out revokes the session | All assertions held | **PASS** |
| 94 | `sql/schema.test.js` | C23/C24 recovery: correct key hash starts a session, wrong one does not | All assertions held | **PASS** |
| 95 | `sql/schema.test.js` | key rotation: old key stops working, other sessions are revoked, caller stays | All assertions held | **PASS** |
| 96 | `sql/schema.test.js` | confirm key saved flips only the session tree | All assertions held | **PASS** |
| 97 | `sql/schema.test.js` | C25 rate limits: counted and peeked windows, batched (apply_rate_limits) | All assertions held | **PASS** |
| 98 | `sql/schema.test.js` | delete tree cascades to gifts and sessions; only via the session | All assertions held | **PASS** |
| 99 | `sql/schema.test.js` | Supabase-style API roles get nothing (simulated anon role) | All assertions held | **PASS** |
| 100 | `sql/schema.test.js` | M1 granting message_enc to the app role makes it readable | All assertions held | **PASS** |
| 101 | `sql/schema.test.js` | M2 removing the timezone allowlist check lets XXX-20 through (caught by CHECK bounds) | All assertions held | **PASS** |
| 102 | `sql/schema.test.js` | M3 dropping the anonymity CHECK lets a named anonymous gift in | All assertions held | **PASS** |
| 103 | `sql/schema.test.js` | M4 removing the reveal condition lets sealed gifts out early | All assertions held | **PASS** |
| 104 | `sql/security.test.js` | pause: a paused tree refuses gifts in the database itself; resuming accepts again | All assertions held | **PASS** |
| 105 | `sql/security.test.js` | pause: another owner, a stranger or a revoked session cannot pause a tree | All assertions held | **PASS** |
| 106 | `sql/security.test.js` | gifts are immutable: content, anonymity, tree and design cannot change, even for the table owner | All assertions held | **PASS** |
| 107 | `sql/security.test.js` | replace key: free before the key is confirmed; afterwards the current key is required | All assertions held | **PASS** |
| 108 | `sql/security.test.js` | sign out everywhere ends every session of the tree, the caller included, and nothing else | All assertions held | **PASS** |
| 109 | `sql/security.test.js` | security events: recorded by the database, visible only to that tree's owner, no secrets | All assertions held | **PASS** |
| 110 | `sql/security.test.js` | tree reports: active trees only, one open report per reporter network, no direct table access | All assertions held | **PASS** |
| 111 | `sql/security.test.js` | gift reports: only the owner, only their own gift, only after the reveal | All assertions held | **PASS** |
| 112 | `sql/security.test.js` | proof-of-work challenges are single-use and expire | All assertions held | **PASS** |
| 113 | `sql/security.test.js` | the app role cannot create admins, read admin tables or call CLI-only functions | All assertions held | **PASS** |
| 114 | `sql/security.test.js` | login material exists only for real usernames; disabled admins are flagged | All assertions held | **PASS** |
| 115 | `sql/security.test.js` | a TOTP time step can be used once; disabled admins cannot start sessions | All assertions held | **PASS** |
| 116 | `sql/security.test.js` | owner sessions, forged tokens and nothing at all get no admin answer | All assertions held | **PASS** |
| 117 | `sql/security.test.js` | the queue lists open reports without message text | All assertions held | **PASS** |
| 118 | `sql/security.test.js` | a reported gift can be read only while its report is open, and every read is audited | All assertions held | **PASS** |
| 119 | `sql/security.test.js` | remove / restore / dismiss a reported gift; actions are audited and the owner sees a removal event | All assertions held | **PASS** |
| 120 | `sql/security.test.js` | suspend closes the tree and its reports; delete needs the slug typed again; all audited | All assertions held | **PASS** |
| 121 | `sql/security.test.js` | admin sessions end after 30 idle minutes and after 8 hours at most; sign-out is audited | All assertions held | **PASS** |
| 122 | `sql/security.test.js` | the audit log is append-only: no UPDATE, DELETE or TRUNCATE, not even for the table owner | All assertions held | **PASS** |
| 123 | `sql/security.test.js` | purge: each kind of data goes at its deadline, not before | All assertions held | **PASS** |
| 124 | `sql/security.test.js` | nothing in utt is executable by PUBLIC; new tables grant the app role nothing directly | All assertions held | **PASS** |
| 125 | `integration/backup-restore.test.js` | backup drill: pg_dump, restore into a separate empty database, verify everything | All assertions held | **PASS** |
| 126 | `integration/backup-restore.test.js` | a damaged backup file is detected before anything is restored | All assertions held | **PASS** |
| 127 | `integration/create.test.js` | GET /create shows the form with a signed token, honeypot and timezone list | All assertions held | **PASS** |
| 128 | `integration/create.test.js` | creating a tree: 201, owner cookie, recovery key shown once, verifier stored, reveal computed server-side | All assertions held | **PASS** |
| 129 | `integration/create.test.js` | slugs are unique and unpredictable across many trees | All assertions held | **PASS** |
| 130 | `integration/create.test.js` | ownership fields, slug and reveal time cannot be supplied by the client (mass assignment) | All assertions held | **PASS** |
| 131 | `integration/create.test.js` | invalid input is refused with 422 and nothing is stored | All assertions held | **PASS** |
| 132 | `integration/create.test.js` | HTML in names and greetings is stored as text and escaped on every page | All assertions held | **PASS** |
| 133 | `integration/create.test.js` | CSRF: missing or foreign tokens and cross-site origins are refused | All assertions held | **PASS** |
| 134 | `integration/create.test.js` | a form submitted faster than a person could is asked to try again (no tree made) | All assertions held | **PASS** |
| 135 | `integration/create.test.js` | honeypot submissions are refused | All assertions held | **PASS** |
| 136 | `integration/create.test.js` | one tree per browser: a second create with the owner cookie is refused | All assertions held | **PASS** |
| 137 | `integration/create.test.js` | tree creation: over 5 an hour per network needs a solved challenge; over 30 is refused (429) | All assertions held | **PASS** |
| 138 | `integration/create.test.js` | logs never contain the recovery key, names, session token or raw IP | All assertions held | **PASS** |
| 139 | `integration/gifts.test.js` | GET /send/:slug renders the form with a token and a fresh idempotency key | All assertions held | **PASS** |
| 140 | `integration/gifts.test.js` | anonymous gift: stored encrypted, no name at all, box design saved, count goes up | All assertions held | **PASS** |
| 141 | `integration/gifts.test.js` | signed gift: the name is stored encrypted and bound to this gift | All assertions held | **PASS** |
| 142 | `integration/gifts.test.js` | signed without a name is refused; a missing sender choice is refused | All assertions held | **PASS** |
| 143 | `integration/gifts.test.js` | extra fields cannot change anonymity, target tree, status, id or reveal state | All assertions held | **PASS** |
| 144 | `integration/gifts.test.js` | validation: message length, enums, unknown trees | All assertions held | **PASS** |
| 145 | `integration/gifts.test.js` | an invalid enum on a re-shown form never breaks the page | All assertions held | **PASS** |
| 146 | `integration/gifts.test.js` | HTML in a message is never executed: it is stored as text | All assertions held | **PASS** |
| 147 | `integration/gifts.test.js` | duplicates: the same submission twice stores one gift | All assertions held | **PASS** |
| 148 | `integration/gifts.test.js` | P4-01: the same words from the same network are separate gifts, never silently dropped | All assertions held | **PASS** |
| 149 | `integration/gifts.test.js` | P4-08: the same idempotency key with different content is refused (409), not dropped or overwritten | All assertions held | **PASS** |
| 150 | `integration/gifts.test.js` | concurrent identical submissions still store one gift | All assertions held | **PASS** |
| 151 | `integration/gifts.test.js` | oversized and malformed payloads are refused before any work | All assertions held | **PASS** |
| 152 | `integration/gifts.test.js` | JSON clients get the same rules and a JSON answer | All assertions held | **PASS** |
| 153 | `integration/gifts.test.js` | CSRF and form-token rules apply to gifts | All assertions held | **PASS** |
| 154 | `integration/gifts.test.js` | rate limit: over 20 gifts per network in 10 minutes needs a solved challenge; over 120 is refused (429) | All assertions held | **PASS** |
| 155 | `integration/gifts.test.js` | rate limit: IPv6 addresses in the same /64 share a budget | All assertions held | **PASS** |
| 156 | `integration/gifts.test.js` | P3-03: many people sending the same popular message are never refused | All assertions held | **PASS** |
| 157 | `integration/gifts.test.js` | a suspended tree looks like a missing one | All assertions held | **PASS** |
| 158 | `integration/gifts.test.js` | at the reveal moment gifts close (server clock, owner timezone) | All assertions held | **PASS** |
| 159 | `integration/privacy-ownership.test.js` | visitors never receive messages, sender names, keys or internal ids (HTML, JSON, SVG) | All assertions held | **PASS** |
| 160 | `integration/privacy-ownership.test.js` | the public JSON is an exact allowlist: tree look, count, box designs and times only | All assertions held | **PASS** |
| 161 | `integration/privacy-ownership.test.js` | the tree page renders boxes without fetching or embedding any gift content | All assertions held | **PASS** |
| 162 | `integration/privacy-ownership.test.js` | the owner cannot read gifts before Christmas either (no page or API returns them) | All assertions held | **PASS** |
| 163 | `integration/privacy-ownership.test.js` | after the reveal moment, public pages still never show gift content | All assertions held | **PASS** |
| 164 | `integration/privacy-ownership.test.js` | at rest: messages and names exist only as ciphertext in the database | All assertions held | **PASS** |
| 165 | `integration/privacy-ownership.test.js` | the app database role cannot read ciphertext columns directly | All assertions held | **PASS** |
| 166 | `integration/privacy-ownership.test.js` | logs from creating and gifting contain no message, name, key or raw IP | All assertions held | **PASS** |
| 167 | `integration/privacy-ownership.test.js` | the public link is not a credential: without the owner cookie there is no control | All assertions held | **PASS** |
| 168 | `integration/privacy-ownership.test.js` | forged or stolen-looking cookies do not work | All assertions held | **PASS** |
| 169 | `integration/privacy-ownership.test.js` | owner customisation persists and is scoped to the owner's own tree only | All assertions held | **PASS** |
| 170 | `integration/privacy-ownership.test.js` | timezone is locked once gifts exist (server and database enforce it) | All assertions held | **PASS** |
| 171 | `integration/privacy-ownership.test.js` | recovery: the key restores ownership on a new device; wrong keys and floods are refused | All assertions held | **PASS** |
| 172 | `integration/privacy-ownership.test.js` | a new recovery key revokes the old key and every other device | All assertions held | **PASS** |
| 173 | `integration/privacy-ownership.test.js` | key confirmation is recorded only for the owner | All assertions held | **PASS** |
| 174 | `integration/privacy-ownership.test.js` | sign out ends the session in the database, not just in the browser | All assertions held | **PASS** |
| 175 | `integration/privacy-ownership.test.js` | delete removes the tree and every gift, and needs explicit confirmation | All assertions held | **PASS** |
| 176 | `integration/privacy-ownership.test.js` | missing-tree probing is rate-limited (slug scanning) | All assertions held | **PASS** |
| 177 | `integration/privacy-ownership.test.js` | security headers on pages, JSON and errors | All assertions held | **PASS** |
| 178 | `integration/production-mode.test.js` | https origin: __Host- session cookie with Secure, HSTS and upgrade-insecure-requests | All assertions held | **PASS** |
| 179 | `integration/production-mode.test.js` | the Origin must match the configured https origin exactly | All assertions held | **PASS** |
| 180 | `integration/production-mode.test.js` | static assets exist and are cached; social images are real JPEGs | All assertions held | **PASS** |
| 181 | `integration/reveal.test.js` | one second before the reveal: every reveal page is sealed (403), whatever the client claims | All assertions held | **PASS** |
| 182 | `integration/reveal.test.js` | no session: reveal pages send you to /my-tree, reveal actions are refused (401) | All assertions held | **PASS** |
| 183 | `integration/reveal.test.js` | at the exact reveal instant: the boxes are listed with wrapping only; a wrapped gift shows no content | All assertions held | **PASS** |
| 184 | `integration/reveal.test.js` | unwrapping: the message appears, signed gifts show the sender, anonymous ones never do; reopening works | All assertions held | **PASS** |
| 185 | `integration/reveal.test.js` | the memory book lists opened gifts in the order they were opened, with safe display | All assertions held | **PASS** |
| 186 | `integration/reveal.test.js` | HTML in a message is shown as text, never run | All assertions held | **PASS** |
| 187 | `integration/reveal.test.js` | another owner gets nothing from A's gifts: 404, nothing opened, nothing reported | All assertions held | **PASS** |
| 188 | `integration/reveal.test.js` | reporting a gift after the reveal: stored for moderators, shown to the owner, nothing about the sender | All assertions held | **PASS** |
| 189 | `integration/reveal.test.js` | a gift removed by moderators disappears from the owner's list, page and memory book | All assertions held | **PASS** |
| 190 | `integration/reveal.test.js` | double open: five simultaneous unwraps of one gift all land on it, one opening time | All assertions held | **PASS** |
| 191 | `integration/reveal.test.js` | a tree with no gifts gets a kind page at the reveal, not an error | All assertions held | **PASS** |
| 192 | `integration/reveal.test.js` | pagination: 30 gifts over two pages of boxes, every gift exactly once | All assertions held | **PASS** |
| 193 | `integration/reveal.test.js` | P4-09: counts returned to concurrent senders come from the database after their own insert | All assertions held | **PASS** |
| 194 | `integration/reveal.test.js` | P4-07: a tree deleted while a gift is on its way gives "tree not found" (404), not a server error | All assertions held | **PASS** |
| 195 | `integration/reveal.test.js` | P4-10: database unreachable gives 503 with Retry-After and a request id; no internals | All assertions held | **PASS** |
| 196 | `integration/security-admin.test.js` | unauthenticated and public users get no admin data and can take no admin action | All assertions held | **PASS** |
| 197 | `integration/security-admin.test.js` | an owner cannot become an admin: owner cookies and owner tokens grant nothing | All assertions held | **PASS** |
| 198 | `integration/security-admin.test.js` | login: password and current TOTP code; cookie is HttpOnly, SameSite=Strict, 8 hours; audited | All assertions held | **PASS** |
| 199 | `integration/security-admin.test.js` | login failures look identical; unknown users are not recorded; codes cannot be replayed | All assertions held | **PASS** |
| 200 | `integration/security-admin.test.js` | login limits: 5 per 15 minutes per network, 10 per hour per username across networks | All assertions held | **PASS** |
| 201 | `integration/security-admin.test.js` | admin sessions: one at a time, 30 minutes idle, 8 hours at most, sign-out revokes in the database | All assertions held | **PASS** |
| 202 | `integration/security-admin.test.js` | tree moderation: report, suspend (public 404, owner notice), restore, delete only with confirmation; all audited | All assertions held | **PASS** |
| 203 | `integration/security-admin.test.js` | gift moderation: messages readable only while a report is open, every view audited, anonymous stays anonymous | All assertions held | **PASS** |
| 204 | `integration/security-admin.test.js` | audit log: append-only for everyone, invisible to the app role, shown to admins | All assertions held | **PASS** |
| 205 | `integration/security-admin.test.js` | admin writes are budgeted (120 per 10 minutes per admin) | All assertions held | **PASS** |
| 206 | `integration/security-api.test.js` | inventory: every route in the code is in the reviewed list, and nothing else exists | All assertions held | **PASS** |
| 207 | `integration/security-api.test.js` | inventory: what an anonymous visitor gets from every route (no 5xx, no data behind a role) | All assertions held | **PASS** |
| 208 | `integration/security-api.test.js` | HTTP methods: PUT, PATCH, DELETE and TRACE do nothing anywhere | All assertions held | **PASS** |
| 209 | `integration/security-api.test.js` | CSRF: every state-changing route refuses cross-site requests and missing tokens, even with a valid session | All assertions held | **PASS** |
| 210 | `integration/security-api.test.js` | P3-10: malformed URLs and bodies are client errors (400/413/422), never 500 | All assertions held | **PASS** |
| 211 | `integration/security-api.test.js` | injection: SQL and HTML payloads in every parameter are inert | All assertions held | **PASS** |
| 212 | `integration/security-api.test.js` | no open redirects, SSRF or unsafe deserialisation | All assertions held | **PASS** |
| 213 | `integration/security-api.test.js` | error responses carry no internals (stack traces, SQL, paths) | All assertions held | **PASS** |
| 214 | `integration/security-api.test.js` | admin and cron pages are not exposed to search engines | All assertions held | **PASS** |
| 215 | `integration/security-ops.test.js` | reports: visitors see the link, the owner does not; the form is private and unindexed | All assertions held | **PASS** |
| 216 | `integration/security-ops.test.js` | reports: stored with a keyed network code; repeats and honeypots get the same answer and change nothing | All assertions held | **PASS** |
| 217 | `integration/security-ops.test.js` | reports: validation, forged forms, limits, and missing or suspended trees | All assertions held | **PASS** |
| 218 | `integration/security-ops.test.js` | cron purge: absent without a secret; with one, only the exact bearer token runs it | All assertions held | **PASS** |
| 219 | `integration/security-ops.test.js` | bot signals: three from one network make it solve challenges for the hour; other networks are unaffected | All assertions held | **PASS** |
| 220 | `integration/security-ops.test.js` | a solved challenge works once: the same token and nonce cannot be replayed | All assertions held | **PASS** |
| 221 | `integration/security-ops.test.js` | the gift and create forms carry the puzzle settings and the solver scripts | All assertions held | **PASS** |
| 222 | `integration/security-ops.test.js` | P3-11: two migration runs at once apply each migration exactly once | All assertions held | **PASS** |
| 223 | `integration/security-ops.test.js` | P3-12: check-prod-db passes on a correctly migrated database and catches the test clock | All assertions held | **PASS** |
| 224 | `integration/security-ops.test.js` | P3-12: check-prod-db fails on weakened grants, disabled RLS, public functions and missing TLS | All assertions held | **PASS** |
| 225 | `integration/security-ops.test.js` | moderator CLI: create (no built-in credentials), sign in with the new authenticator, list, disable | All assertions held | **PASS** |
| 226 | `integration/security-ops.test.js` | moderator CLI refuses database URLs that carry TLS settings | All assertions held | **PASS** |
| 227 | `integration/security-ownership.test.js` | missing session: every owner action is refused (401) and nothing changes | All assertions held | **PASS** |
| 228 | `integration/security-ownership.test.js` | invalid session cookies (forged, malformed, oversized, injected) are refused | All assertions held | **PASS** |
| 229 | `integration/security-ownership.test.js` | expired session: refused once its time has passed (database clock) | All assertions held | **PASS** |
| 230 | `integration/security-ownership.test.js` | session cookie: HttpOnly, SameSite=Lax, Path=/, 60 days; a new token after recovery (no fixation) | All assertions held | **PASS** |
| 231 | `integration/security-ownership.test.js` | cross-tree: one owner cannot act on another tree, whatever ids they send | All assertions held | **PASS** |
| 232 | `integration/security-ownership.test.js` | pause gifts: the public page says so, new gifts are refused at every layer, resume restores them | All assertions held | **PASS** |
| 233 | `integration/security-ownership.test.js` | sign out everywhere ends every device, this one included, and is recorded | All assertions held | **PASS** |
| 234 | `integration/security-ownership.test.js` | P3-08: once the key is confirmed, replacing it needs the current key; wrong guesses are limited | All assertions held | **PASS** |
| 235 | `integration/security-ownership.test.js` | P3-08: key replacements are capped at 5 per day per tree; wrong guesses do not use that budget | All assertions held | **PASS** |
| 236 | `integration/security-ownership.test.js` | recovery has no oracle: malformed and wrong keys get the same answer; floods are refused even for the right key | All assertions held | **PASS** |
| 237 | `integration/security-ownership.test.js` | owner writes are budgeted per session (60 per 10 minutes) | All assertions held | **PASS** |
| 238 | `integration/security-ownership.test.js` | a suspended tree: hidden from visitors, the owner sees a notice and keeps control | All assertions held | **PASS** |
| 239 | `integration/security-privacy.test.js` | before the reveal: no page, API or owner reader returns gift content, to anyone | All assertions held | **PASS** |
| 240 | `integration/security-privacy.test.js` | after the reveal: each owner reads only their own tree, decrypted; anonymous gifts carry no sender | All assertions held | **PASS** |
| 241 | `integration/security-privacy.test.js` | manipulated identities fail closed: another tree id cannot decrypt, a forged session reads nothing | All assertions held | **PASS** |
| 242 | `integration/security-privacy.test.js` | reveal is per owner timezone, from the database clock (Addis opens, Pago Pago still sealed) | All assertions held | **PASS** |
| 243 | `integration/security-privacy.test.js` | midnight on 25 December in zones with daylight saving, half-hours and +14 | All assertions held | **PASS** |
| 244 | `integration/security-privacy.test.js` | anonymous senders at every layer: no name stored, network only as a keyed code, nothing in logs | All assertions held | **PASS** |
| 245 | `integration/security-privacy.test.js` | the app role cannot read reports, events, admin data or rate limits directly | All assertions held | **PASS** |
| 246 | `integration/security-privacy.test.js` | cached responses: private pages are never stored, public pages never shared-cached with private data | All assertions held | **PASS** |
| 247 | `integration/security-privacy.test.js` | background jobs reveal nothing: the purge returns counts only | All assertions held | **PASS** |
| 248 | `e2e/reveal.test.js` | at zero the countdown asks the server, and keeps the gifts sealed until the SERVER reaches the reveal | All assertions held | **PASS** |
| 249 | `e2e/reveal.test.js` | a phone clock set to next year reveals nothing: the countdown follows the server clock | All assertions held | **PASS** |
| 250 | `e2e/reveal.test.js` | the sealed page moves on to the gifts by itself once the server reaches the reveal | All assertions held | **PASS** |
| 251 | `e2e/reveal.test.js` | Christmas morning on a phone: open a gift, read it, find it in the memory book; nothing overflows | All assertions held | **PASS** |
| 252 | `e2e/ui.test.js` | full journey in a phone-sized browser: create, preview matches saved tree, share, gift, count | All assertions held | **PASS** |
| 253 | `e2e/ui.test.js` | network inspection: nothing a visitor downloads contains gift content | All assertions held | **PASS** |
| 254 | `e2e/ui.test.js` | no horizontal scrolling at common widths, on every page | All assertions held | **PASS** |
| 255 | `e2e/ui.test.js` | touch targets: buttons, links in nav and choices are at least 44px tall on a phone | All assertions held | **PASS** |
| 256 | `e2e/ui.test.js` | keyboard: skip link, visible focus, radio groups work with arrow keys | All assertions held | **PASS** |
| 257 | `e2e/ui.test.js` | form labels: every visible field has an accessible name | All assertions held | **PASS** |
| 258 | `e2e/ui.test.js` | front-end validation stops an empty gift before it is sent, and explains why | All assertions held | **PASS** |
| 259 | `e2e/ui.test.js` | choosing "anonymous" means the typed name is not even sent | All assertions held | **PASS** |
| 260 | `e2e/ui.test.js` | double-clicking "Place Gift" places one gift | All assertions held | **PASS** |
| 261 | `e2e/ui.test.js` | works without JavaScript: create a tree and leave a gift | All assertions held | **PASS** |
| 262 | `e2e/ui.test.js` | reduced motion: animations and falling snow are switched off | All assertions held | **PASS** |
| 263 | `e2e/ui.test.js` | many gifts: the page draws at most 48 boxes, stays small and shows "+N more" | All assertions held | **PASS** |
| 264 | `e2e/ui.test.js` | proof-of-work: on a flagged network the browser solves the puzzle in a worker and the gift goes through | All assertions held | **PASS** |
| 265 | `e2e/ui.test.js` | proof-of-work without JavaScript: a flagged network gets a clear message, keeps its words, and cannot send (known limitation) | All assertions held | **PASS** |
| 266 | `e2e/ui.test.js` | owner controls and report page work in the browser without console errors | All assertions held | **PASS** |
| 267 | `e2e/ui.test.js` | moderator sign-in and console render without console errors, on a phone too | All assertions held | **PASS** |
