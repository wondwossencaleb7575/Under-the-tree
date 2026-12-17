# Under the Tree: Phase 2 completion report (Core Product)

17 December 2026 · branch `phase-2-core` · not deployed, not pushed

## Verdict

**Phase 2 is functionally complete and verified locally.** Every feature in this report works end to end against a real PostgreSQL 16 database. None of it is mocked. Every result below comes from a run whose output is saved in [`evidence/`](evidence/).

These items stop it from going live. None of them is a code defect:

- **D12 is still open:** the operator name and contact email. The legal pages show a placeholder, and production configuration refuses to start without them. Needed by 19 December.
- **Hosting is not provisioned** (Supabase project, Vercel project, domain). The Vercel entry point exists but has never run on Vercel; that check is Phase 6.
- **Firefox and WebKit browser tests are written but have only run in Chromium here.** CI runs all three browsers once the branch is pushed.
- **The 31 March 2027 deletion job is not built yet** (Phase 3). The Privacy Policy promises that deletion, so the job must exist before launch.

## 1. Features implemented

| Area | What works |
|---|---|
| Landing page | The exact hero copy, "Create My Tree" (goes to the real flow), "How It Works" (goes to the section), a live tree scene with snow, lights and gifts, a countdown to the visitor's own Christmas midnight, the three steps, a privacy explainer, a call to action, and a footer with the legal pages. |
| Tree creation `/create` | Fields: display name (max 40), optional greeting (max 160), the 4 themes, the 4 backgrounds, lights, ornaments, topper, snow, gift decoration, and IANA timezone (auto-detected and editable). The live preview flips data attributes on the same SVG markup the saved tree uses, so the preview is exact; an e2e test checks this. Validation runs in the browser and again on the server. A honeypot field, a signed form token and a minimum fill time guard the form. |
| Ownership screen | Titled "Your Christmas tree is ready!", with the public link, Copy, WhatsApp, native share (falls back to copying), QR code and its download, the recovery key shown **once** (copy and download as .txt), and a clear warning that losing the key can make recovery impossible. The page is never cached and sends no referrer to other sites. The key never appears in any URL. |
| Public tree `/tree/:slug` | Shows the name, greeting, chosen tree, background and decorations, the sealed-gift count, up to 48 gift boxes drawn with each gift's shape, colour, ribbon and pattern, a "+N more" badge, a countdown on the server's clock in the owner's timezone, and "Leave a Gift". The owner sees a share panel and "Manage my tree". |
| Gift submission `/send/:slug` | Message (1–1,000 characters, live counter), category (6), "Sign your gift" or "Send anonymously", shape (4), colour (8), ribbon (4), pattern (5), and a live box preview. Clicking "Place Gift" leads to the exact text "Your gift is under the tree. They'll open it on Christmas Day." with your box, the updated count, and a button back to the tree. |
| Sharing | Copy link with success and failure messages, a correctly encoded WhatsApp link with the exact suggested message, native share with a copy fallback, a QR code (SVG, downloadable), and Open Graph plus Twitter/X metadata with 1200×630 preview images. |
| Owner area `/my-tree` | Edit every customisation; the timezone locks once gifts exist. Also: make a new recovery key (the old key stops working and other devices are signed out), confirm the key was saved, sign out (ends the session in the database), and delete the tree with all its gifts (needs explicit confirmation). |
| Recovery `/recover` | The recovery key restores ownership on a new device. It forgives lower case, spaces, and O/0 and I/1 mix-ups. Attempts are rate-limited. |
| Legal | Privacy Policy, Terms of Service and Safety pages, written to match what the code actually does. The operator name and contact come from configuration (see D12). |
| Design | The approved palette, Cormorant Garamond and Inter (self-hosted, OFL), four painted SVG backgrounds, four tree styles, 4×8×4×5 gift box designs, gentle motion, and no external requests at all. |
| Without JavaScript | Creating a tree and leaving a gift both work with JavaScript off (e2e-tested). Scripts only add snow, live countdowns, copy and share, and friendlier validation. |

## 2. Files created

Everything outside `docs/phase-1/` is new in Phase 2.

| Group | Files |
|---|---|
| App entry | `src/app.js`, `src/server.js`, `api/index.js` (Vercel), `vercel.json` |
| Config | `src/config.js`, `.env.example`, `.gitignore` |
| Database | `db/migrations/0001_init.sql`, `src/db/migrations.js`, `src/db/pool.js`, `src/db/store.js`, `scripts/migrate.js` |
| Security | `src/security/{crypto,session,headers,errors,logger,rate-limits,client-ip}.js`, `src/validation/fields.js` |
| Domain and rendering | `src/domain/options.js`, `src/render/{tree,gift,scenes,samples,format,util}.js` |
| Routes | `src/routes/{index,pages,create,public-tree,gifts,owner,shared}.js` |
| Views (27) | `src/views/*.ejs` (18 pages) and `src/views/partials/*.ejs` (9 partials) |
| Front end | `public/css/app.css`, `public/js/{site,preview,gift-form}.js`, `public/fonts/*` (6 woff2 files and 2 licences), `public/img/{og-default.jpg,og-tree.jpg,apple-touch-icon.png}`, `public/favicon.svg`, `public/robots.txt` |
| Scripts | `scripts/gen-secrets.js`, `scripts/build-og.js`, `scripts/gen-slots.js` |
| Tests | `test/helpers/{db,app,http}.js`; `test/unit/{validation,crypto,config}.test.js`; `test/static/source.test.js`; `test/sql/schema.test.js`; `test/integration/{create,gifts,privacy-ownership,production-mode}.test.js`; `test/e2e/ui.test.js` |
| CI | `.github/workflows/ci.yml` |
| Docs | this report, and `docs/phase-2/evidence/{npm-test,npm-test-e2e-chromium,network-responses}.txt` |
| Packages | `package.json`, `package-lock.json` |

## 3. Files modified

- `README.md`: Phase 2 status, how to run, test, and use the scripts.
- The Phase 1 documents are **unchanged**. Two differences from them are deliberate:
  - **Routes.** The architecture doc used `/t/:slug`; Phase 2 uses `/tree/:treeSlug` and `/send/:treeSlug`, as the Phase 2 prompt specifies.
  - **Function privileges.** The migration adds a function-privilege fix (P2-01 below) that the draft schema lacked.

## 4. Database changes

There is one migration, `db/migrations/0001_init.sql`, built from the approved Phase 1 draft. It has only been applied to throwaway test databases. **No destructive operation was run on any real database, and no real database exists yet.**

- **Schema and roles.**
  - A private schema `utt`.
  - A login-less `utt_app` role, which is the only role the app uses.
  - Privileges are revoked from `PUBLIC`, and from Supabase's `anon`, `authenticated` and `service_role` roles where those exist.
- **Tables.**
  - `trees`: public look, `owner_key_hash` (HMAC only), owner timezone, a computed `reveal_at`, status, and `delete_after` (2027-03-31).
  - `gifts`: AES-256-GCM ciphertext for the message and the signed name, box design, category, dedup hash and abuse reference. A random `sort_key` decides box placement.
  - `owner_sessions`: stores the SHA-256 of the cookie only.
  - `rate_limits`.
  - `allowed_timezones`: IANA region zones plus UTC. This blocks POSIX strings like `XXX-20`, which PostgreSQL would otherwise accept.
- **Rules the database enforces itself.**
  - **Reveal.** `reveal_at` is computed by a trigger at 2026-12-25 00:00 in the owner's zone, and the client can never write it.
  - **Timezone lock.** The timezone locks once gifts exist.
  - **Closing.** Gifts are refused at or after the reveal, or when the tree is suspended.
  - **Anonymity.** `is_anonymous` must match "no name stored".
  - **Sealed until opened.** Gifts can't be marked opened before the reveal.
  - **Sessions.** Session expiry is capped at 60 days and at the deletion date.
- **Access.**
  - The app role can read only the public columns. It **cannot** select ciphertext or key hashes; the tests check this.
  - Owner actions go through `SECURITY DEFINER` functions keyed by the session-token hash.
  - Sealed content can only leave through `owner_open_gifts`, which is reserved for Phase 4 and returns nothing before the reveal.
- **Indexes:** a partial render index, a dedup index and an abuse-reference index.

## 5. Endpoints

| Method and path | Who | Purpose |
|---|---|---|
| GET `/` | anyone | landing page |
| GET `/create` · POST `/create` | anyone (one tree per browser) | creation form · create the tree (201 with the ownership page) |
| GET `/tree/:slug` | anyone with the link | public tree page |
| GET `/tree/:slug/qr.svg` | anyone with the link | QR code (`?download=1` to download it) |
| GET `/api/trees/:slug` | anyone with the link | allowlisted JSON: look, count, box designs, times |
| GET `/send/:slug` · POST `/send/:slug` | anyone with the link, until the reveal | gift form · place a gift (303 redirect, or 201 JSON) |
| GET `/send/:slug/placed` | anyone | confirmation page |
| GET `/my-tree` | owner cookie | owner area |
| POST `/my-tree/customize`, `/key-saved`, `/recovery-key`, `/sign-out` | owner cookie and an owner form token | owner actions |
| GET · POST `/my-tree/delete` | owner cookie and a delete-only token | delete the tree and its gifts |
| GET · POST `/recover` | anyone (rate-limited) | recovery key to a new owner session |
| GET `/api/me` | anyone | `{ owner: null }` or the owner's slug, name and key-confirmed flag |
| GET `/privacy`, `/terms`, `/safety` | anyone | legal pages |
| GET `/healthz` | anyone | `{ ok: true }` when the database answers |

## 6. Security controls

- **Ownership.**
  - **Credentials.**
    - The recovery key carries 160 bits. Only `HMAC-SHA256(pepper, key)` is stored.
    - The session cookie carries 256 bits. It is HttpOnly and SameSite=Lax; under https it is also `__Host-` and Secure. Only its SHA-256 is stored.
    - The public slug carries 60 bits and grants **nothing**.
  - **Revocation.** A new recovery key revokes every other session. Sign-out revokes the session in the database.
- **CSRF.**
  - An Origin or Sec-Fetch-Site check runs on every POST.
  - HMAC-signed form tokens are bound to purpose, scope (the tree) and time (minimum fill time, 2-hour maximum).
  - Deleting needs its own token purpose.
- **Input handling.**
  - **Validation.** Strict server-side validation copies only known fields, so mass assignment is impossible. Each field must be a single string. Text is NFC-normalised, invisible direction-override characters are stripped, and lengths are counted in characters.
  - **Size limits.** Bodies are capped at 16 KB and 40 parameters.
  - **Escaping and SQL.** Every template output is escaped; unescaped output is limited to includes and server-built SVG, and a static test enforces this. All SQL is parameterised, also enforced by a static test.
- **Browser hardening.**
  - **CSP.** `script-src 'self'`, `style-src 'self'` and `frame-ancestors 'none'`, with no inline script or style anywhere. All page content is set with `textContent`; `innerHTML` is banned by a static test.
  - **Other headers.** HSTS under https, nosniff, X-Frame-Options, Referrer-Policy, Permissions-Policy, COOP and CORP.
- **Privacy.**
  - **Encryption.** Messages and signed names are encrypted with AES-256-GCM before storage. The encryption is bound to the tree, the gift and the field.
  - **Anonymous gifts.** No name is stored. When "anonymous" is chosen, the browser doesn't even send a typed name.
  - **Public responses.** They carry an exact allowlist of fields and never include ids, categories or timestamps.
  - **Indexing.** Tree pages send `X-Robots-Tag: noindex` but stay fetchable, so link previews work.
- **Abuse.**
  - **Rate limits.** Database-backed, so they hold across serverless instances:
    - per network (IPv6 grouped by /64), per tree and globally;
    - per identical message across all trees;
    - per IP for creating trees and for recovery;
    - per IP for probing missing trees.
  - **Duplicates.** Idempotency keys make double-clicks and retries harmless. Repeated text from the same network within 24 hours is stored once.
  - **Bots.** A honeypot field.
- **Logs.** Logs are allowlisted JSON that records route patterns, not raw URLs. IPs appear only as keyed tags. Tests confirm logs never contain keys, tokens, names, messages or raw IPs.
- **Secrets.** All secrets come from the environment. They are validated at boot (length, uniformity, distinctness, production rules), and error messages name variables, never values. `.env` is git-ignored, and tests generate random keys on every run.

### Security findings during Phase 2 (all fixed and re-tested)

| ID | Severity | Finding | Fix and proof |
|---|---|---|---|
| P2-01 | High | PostgreSQL grants EXECUTE on new functions to `PUBLIC` by default. `ALTER DEFAULT PRIVILEGES ... IN SCHEMA` cannot remove that grant, so on Supabase the `anon` role could have called the owner functions. | Added `REVOKE ALL ON ALL FUNCTIONS IN SCHEMA utt FROM PUBLIC`. An SQL test now checks that no `utt` function is executable by PUBLIC or by a simulated `anon` role. |
| P2-02 | Medium (functional) | Owner pages sent `Referrer-Policy: no-referrer`, which makes browsers send `Origin: null`. Our own CSRF check then blocked the owner's buttons. Found in a real browser. | Private pages now use `same-origin` (still nothing goes to other sites). The e2e journey clicks through it. |
| P2-03 | Medium | An invalid tree style sent to `/create` caused a 500 instead of a friendly error, because the form re-rendered with an unknown value. | Echoed choices are now validated. Tested, along with the same case on the gift form. |
| P2-04 | Low | "Link copied!" never appeared, because the status lookup searched the wrong container. | Fixed; the e2e journey asserts the message. |
| P2-05 | Design | A naive duplicate check ("this exact message is already under this tree") would let anyone test guesses about what others wrote. | The check is scoped to tree, sender network and text, and a duplicate gets **exactly the same response** as a success. Tested. |

## 7. Tests executed

```bash
npm test
```

```bash
npm run test:e2e
```

```bash
npm audit
```

| Suite | File(s) | Tests |
|---|---|---|
| Unit | validation, crypto, config | 23 |
| Static | source rules and enum-vs-database sync | 6 |
| SQL | schema rules, privileges, 4 mutation tests | 31 |
| Integration: creation | create.test.js | 12 |
| Integration: gifts | gifts.test.js | 18 |
| Integration: privacy and ownership | privacy-ownership.test.js | 19 |
| Integration: production mode | production-mode.test.js | 3 |
| Browser (Chromium) | ui.test.js | 12 |

The tests cover every scenario the prompt lists:

- **Creation and validation.** Tree creation, and input validation for both trees and gifts.
- **Public pages.** Public retrieval, plus pre-reveal privacy: canary strings are checked in every visitor response, in the owner's responses, after the reveal, at rest in the database, in logs and in browser network traffic.
- **Gifts.** Submission, anonymous gifts (including a manipulated anonymity field), signed gifts, the gift count, and duplicates (the same key, the same text, and 5 concurrent submissions).
- **Rate limits.** Per network, IPv6 /64, creation, recovery and slug probing.
- **Ownership.** No cookie, forged cookies, another owner's token, rotation, sign-out replay, delete.
- **Responsive UI.** 5 widths × 12 pages, touch targets, keyboard use, labels, reduced motion, no JavaScript.
- **Many gifts.** 1,500 gifts render as 48 boxes and "+1,452 more", with a page under 200 KB.

## 8. Actual results

| Run | Result | Evidence |
|---|---|---|
| `npm test` | **112 passed, 0 failed, 0 skipped**, exit 0 | [evidence/npm-test.txt](evidence/npm-test.txt) |
| `npm run test:e2e` (Chromium 1.63) | **12 passed, 0 failed**, exit 0 | [evidence/npm-test-e2e-chromium.txt](evidence/npm-test-e2e-chromium.txt) |
| Recorded network responses | No public response contains the message, sender name, recovery key or internal id | [evidence/network-responses.txt](evidence/network-responses.txt) |
| `npm audit` (all and production) | 0 vulnerabilities | run on 17 Dec 2026 |
| Firefox and WebKit e2e | **Not run here.** Configured in CI and will run on the first push. | n/a |

Earlier runs failed on the real bugs P2-02, P2-03 and P2-04 and on several test mistakes (all corrected). Only the final runs are recorded.

## 9. Outstanding bugs

**None known.** Every test passes and every finding above is fixed.

## 10. Known limitations

- **Not deployed.**
  - **Hosting.** The Vercel entry point and `vercel.json` are unverified on Vercel. Locally, Express doesn't compress responses; Vercel compresses at its edge.
  - **D12.** Without the operator name and contact email, the legal pages show a placeholder and production won't start.
- **Signed names are not verified.** Anyone can type any name; the Safety page says so.
- **"If signed, allow an optional display name."** We read this as: a signed gift needs a name, and "Send anonymously" is the no-name choice. That keeps the database rule "anonymous ⇔ no name" simple.
- **One tree per person is best effort.** It is enforced per browser cookie, plus 10 trees per network per hour. Clearing cookies allows another tree.
- **Shared networks.** Many people behind one mobile or school IP share the per-network budget of 30 gifts per 10 minutes. Phase 3 adds the proof-of-work challenge so busy networks are slowed rather than refused.
- **Duplicate check residue.** Someone on the same network can only see that their own repeated text was not stored twice. The response itself gives no signal.
- **Gift opening is Phase 4.** On Christmas Day the owner currently sees "Opening your gifts arrives in the next update."
- **No moderation tools yet.** There is no report button and no admin removal. The Safety page points to the contact email.
- **Retention jobs not built.** Deleting everything on 2027-03-31 and clearing old abuse references and rate-limit rows are Phase 3 jobs, and **must ship before launch** because the Privacy Policy promises them.
- **Accessibility is checked by automated tests only.** A manual screen-reader pass (TalkBack and VoiceOver) is still to do.
- **Legal text is a plain-language draft, not legal advice.** The operator should review it.
- **QR caching.** The QR image is cached publicly for a day.

## 11. Remaining Phase 3 requirements

1. **Proof-of-work challenge (D9)** at soft rate limits, replacing hard 429s for busy shared networks.
2. **Report and abuse handling:**
   - a report button;
   - an admin or operator path to suspend a tree and remove a gift, using the existing `status` columns;
   - review of `abuse_ref` handling.
3. **Retention jobs:**
   - delete everything on 2027-03-31;
   - clear abuse references after 30 days;
   - clean up `rate_limits` rows.
4. **Production database setup on Supabase:**
   - the `utt_app` login;
   - TLS with `DATABASE_SSL=verify`;
   - a check that the `anon` and `authenticated` roles reach nothing, re-running the privilege tests against the real project.
5. **Key handling:**
   - a message-key rotation procedure;
   - a pepper backup plan;
   - documented incident steps.
6. **Session hardening review:**
   - session listing or "sign out everywhere";
   - review of the 60-day session lifetime.
7. **Security re-test** of everything above, plus the items the Phase 1 threat model (`docs/phase-1/03-THREAT-MODEL.md`) assigns to Phase 3.
8. **Inputs needed from you:**
   - **D12** operator name and contact email;
   - the domain;
   - permission to create the Supabase and Vercel projects.

## Repository state

- **Branch.** All work is on the local branch `phase-2-core`, committed locally.
- **Not pushed.** The Phase 2 prompt says "Do not automatically push to GitHub", so nothing has been pushed.
- **Default branch.** The GitHub repository is still empty, so the first branch pushed becomes its default branch.
- **Never.** `main` is never pushed, and nothing is ever deployed.
