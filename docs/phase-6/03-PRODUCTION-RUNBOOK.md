# Under the Tree: production runbook and deployment approval report

Date: 18 December 2026. Planned hosting (approved defaults): **Vercel** for the app, **Supabase** for PostgreSQL.

**Nothing in this document has been run against production.** No Vercel project, Supabase project, domain or DNS record exists or was changed. Every step marked **APPROVAL** needs the project owner's explicit go-ahead before it is run.

All commands here exist in this repository (`package.json` scripts) or are standard `psql`, `pg_dump` and Vercel CLI commands. Hosting dashboard steps are described by what to set, not by exact menu paths, because those menus change.

---

## Part 1: Deployment approval report

### 1. What will change

A new production service goes live: the Under the Tree web app at the chosen domain, backed by a new, empty Supabase database. Nothing that exists today is replaced: there is no previous production version and no production data.

The code is the `phase-6-launch` branch:
- Phases 2–5, already reviewed;
- the Phase 6 fixes: Safari focus ring, the countdown on 320 px screens, the canonical link, test hardening, new tests, documents.

### 2. Which files will be deployed

Vercel builds from the repository. The function bundle is set by `vercel.json`:
- `api/index.js`, the entry, and `src/**`, the app;
- `includeFiles`: `src/views/**`, `public/**`, `db/**`;
- `node_modules` from `npm ci`, with 4 runtime dependencies: `express`, `ejs`, `pg`, `qrcode`.

`test/`, `docs/` and `scripts/` are in the repository but are not served. Every request is rewritten to the function, and there is no route to them.

There is no build step and no bundler.

### 3. Which environment variables are required

Set in the Vercel project, **Production** scope only. Generate the secrets with `npm run secrets` on a trusted machine. Store them in a password manager. Never put them in the repository, a chat, a ticket or a screenshot.

| Variable | Required | Value | Notes |
|---|---|---|---|
| `NODE_ENV` | yes | `production` | turns on every production check |
| `APP_ORIGIN` | yes | `https://<final domain>` | origin only; **https**. Every share link and QR code is built from it, so it must be the final domain **before** the first tree is made. |
| `DATABASE_URL` | yes | the Supabase **transaction pooler** URL for user `utt_app` | no `sslmode=` in the URL (refused) |
| `DATABASE_SSL` | no | `verify` (default in production) | `require` only if verification can't work; `off` is refused |
| `DATABASE_CA_CERT` | if needed | the Supabase CA certificate (PEM) | needed if Node does not trust Supabase's CA |
| `DB_POOL_MAX` | no | `3` (default) | 1–20, per function instance |
| `OWNER_KEY_PEPPER` | yes | from `npm run secrets` | **never rotate after launch**: every recovery key would stop working |
| `APP_HMAC_KEY` | yes | from `npm run secrets` | |
| `IP_HASH_KEY` | yes | from `npm run secrets` | |
| `MESSAGE_KEYS` | yes | `1:<base64>` from `npm run secrets` | **losing it loses every message**; back it up separately from the database |
| `MESSAGE_KEY_CURRENT` | yes | `1` | |
| `CLIENT_IP_HEADER` | yes | `x-real-ip` | the header Vercel sets |
| `CRON_SECRET` | yes | from `npm run secrets` | Vercel Cron sends it as a bearer token to `/cron/purge` |
| `OPERATOR_NAME` | yes | `Eagle Labs` (decided 18 Dec, D12) | shown on the privacy, terms, safety and help pages and in the footer |
| `CONTACT_EMAIL` | yes | `eaglelabs7575@gmail.com` (decided 18 Dec, D12) | shown as a mailto link on the same pages; public, so it will receive mail from strangers |
| `POW_BITS` | no | `15` (default) | 12–24 in production |
| `FORM_MIN_AGE_MS` | no | `3000` (default) | |
| `MAINTENANCE_MODE` | no | `off` | `on` = maintenance page for everyone |
| `MAINTENANCE_CACHE_MS` | no | `10000` (default) | |

**Not on Vercel:** `MIGRATIONS_DATABASE_URL` and `MIGRATIONS_DATABASE_SSL` (the database owner) are used only on the operator's trusted machine, for `migrate`, `check-prod-db`, `admin` and `purge`. Never give the running app the owner role.

**Preview deployments:** give them **no** production secrets and no production database. Previews have a different origin from `APP_ORIGIN`, so their forms would be refused by the CSRF check anyway.

The app refuses to start in production if any required value is missing, a placeholder, too short, reused between keys, or unsafe. This is tested in `test/unit/config.test.js` and `test/integration/production-mode.test.js`.

### 4. Whether database migrations are required

**Yes, all five, once:**
- `0001_init`
- `0002_security`
- `0003_integrity_reveal`
- `0004_moderation_ops`
- `0005_genna_reveal` (added 22 Dec): every tree opens at local midnight on **7 January 2027, Ethiopian Christmas (Genna)**, instead of 25 December 2026. On a database already at 0004 it is the only pending file: it moves any existing trees to the new date, and **refuses, changing nothing**, if any gift has been opened or any tree has reached its old reveal. `npm run migrate -- --dry-run` should list just this file.

They are forward-only and checksummed, and a lock stops two runs from colliding. On an empty database nothing can be lost. Steps are in Part 2. **APPROVAL** is required before running them.

### 5. Whether any production data could be affected

**No production data exists**, so the first deployment can't affect any. Once real users exist, these actions *would* affect data:
- a database restore, which loses everything after the backup;
- rotating `MESSAGE_KEYS` without keeping the old key, which loses every message;
- rotating `OWNER_KEY_PEPPER`, which breaks every recovery key;
- turning on maintenance mode, which blocks new gifts but changes nothing stored.

Each needs approval and is covered in the Phase 4 backup runbook.

### 6. Whether rollback is possible

**App: yes.** Vercel keeps earlier deployments, and an earlier one can be promoted back to production. Because this is the first deployment, "rollback" before launch means turning on `MAINTENANCE_MODE=on` or removing the domain.

**Database: forward-only.** There are no down migrations, by design. If a later migration fails, it rolls back in its own transaction, and the app keeps running on the previous schema. If data is damaged, restore into a **new** database (Phase 4 runbook, §4), never over production.

**Rolling the app back after a future migration:** only if that migration kept the older code working. All four current migrations are needed by the current code, so the app can't go back past them.

### 7. What will be verified after deployment

See Part 3. In short:
- `check-prod-db` passes;
- every page loads over https with the right headers;
- a test tree and gift work end to end;
- a moderator can sign in;
- the cron is registered and authenticates;
- the first backup is taken **and restored into a separate project**;
- the test data is deleted through the app.

---

## Part 2: Step by step

Decisions needed first, from the project owner:
- ~~the operator name and contact email (D12)~~ decided 18 Dec: Eagle Labs, eaglelabs7575@gmail.com;
- the domain;
- the Supabase plan and region (it decides the provider backups);
- the Vercel plan;
- who watches reports from launch to 8 January.

### Step 1: Secrets (trusted machine)

```bash
npm ci
```

```bash
npm run secrets
```

Copy the output into a password manager entry. Make a **separate**, offline copy of `MESSAGE_KEYS`, `OWNER_KEY_PEPPER` and `APP_HMAC_KEY` (Phase 4 runbook, §1).

### Step 2: Supabase project

1. Create the project in the chosen region. Pick the Vercel function region to match.
2. **Check the PostgreSQL major version.** Every test ran on PostgreSQL 16. If the project is on a newer major version, run `npm test` against a disposable cluster of that version before migrating. **Not yet verified.**
3. Note the direct (or session) connection string for the owner role. This becomes `MIGRATIONS_DATABASE_URL`, on the trusted machine only. Also note the **transaction pooler** connection string, for `DATABASE_URL`.
4. Check what the plan backs up and for how long. Align it with the privacy policy's 14 days (Phase 4 runbook, §2).

### Step 3: Migrations (**APPROVAL**)

On the trusted machine, with a `.env` holding `MIGRATIONS_DATABASE_URL`, `MIGRATIONS_DATABASE_SSL=verify` and the app secrets:

```bash
npm run migrate -- --dry-run
```

Expect 4 pending. Then:

```bash
npm run migrate
```

Give the app role a login. As the owner, in `psql`, use a password generated for it and kept in the password manager:

```sql
ALTER ROLE utt_app LOGIN PASSWORD '<from the password manager>';
```

Then the read-only production check. Every line must PASS:

```bash
npm run check-prod-db
```

It checks:
- grants, RLS, definer functions and audit triggers;
- that the real clock is used, not the test clock;
- migration checksums and reveal times against the server's zone data;
- that no gift is opened early;
- validated constraints and TLS.

**To verify on the first preview against a non-production copy, or on production with approval:** that the transaction pooler honours the 5 s `statement_timeout` the app sets per connection. If it does not, the same limit can be set on the role (`ALTER ROLE utt_app SET statement_timeout = '5s'`), with approval.

### Step 4: First moderator

```bash
npm run admin create <username>
```

It asks for a password twice and shows an authenticator setup code. There are no built-in accounts. Keep the recovery material in the password manager.

### Step 5: Vercel project (**APPROVAL** to deploy)

1. Import the GitHub repository `wondwossencaleb7575/Under-the-tree`. Framework preset: none / Other. Node version: 22 (from `engines`).
   **Set the production branch to `phase-6-launch`** (project settings, Git). The repository's default branch is `phase-2-core`, an early version, and Vercel would otherwise deploy that one to production.
2. Add the environment variables from Part 1 §3, **Production scope only**.
3. Set the function region to match Supabase.
4. Deploy. `vercel.json` configures:
   - the function and its included files;
   - the catch-all rewrite;
   - static asset headers;
   - the daily cron at 02:23 UTC.

### Step 6: Domain and HTTPS (**APPROVAL**; DNS is changed only by the owner or with explicit approval)

1. Add the domain to the Vercel project, and create the DNS records Vercel asks for at the registrar.
2. Wait for the certificate. Check that `https://<domain>` serves the app and that `http://` redirects to it.
3. `APP_ORIGIN` must equal `https://<domain>` exactly. Redeploy if it was changed.

**HSTS:** the app sends `max-age=63072000; includeSubDomains`, so every subdomain must also be https. Decide this before launch.

### Step 7: Backups before announcing (**APPROVAL**)

Follow the Phase 4 runbook, §3–4:
- one `pg_dump` of production, encrypted and stored away from Supabase and Vercel;
- a **restore into a separate, temporary project**, and `check-prod-db` on it;
- record the times, then delete the temporary project.

Until this is done, backups are **NOT VERIFIED**.

Cadence from now to 8 January: **every 6 hours**.

---

## Part 3: Post-deployment verification

Run against production after Step 6. Record each result.

| # | Check | How | Pass when |
|---|---|---|---|
| 1 | Database | `npm run check-prod-db` (trusted machine) | every check PASS |
| 2 | Pages and headers | open `/`, `/create`, `/privacy`, `/terms`, `/safety`, `/help`, `/robots.txt`; look at the response headers | 200. CSP, HSTS, `X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options` present. `<link rel="canonical">` and `og:url` use `https://<domain>`. Operator name and email shown. |
| 3 | Cookies | create a test tree | the cookie is `__Host-utt_s`, Secure, HttpOnly, SameSite=Lax |
| 4 | Journey | on a phone, as a second person: leave a signed and an anonymous gift | the gifts are counted; the owner sees "sealed"; `/my-tree/open` is 403 |
| 5 | Moderation | the moderator signs in (password + TOTP), opens Overview, Trees, Reports, Activity log, Settings | all load; the sign-in is in the activity log |
| 6 | Cron | Vercel shows the cron job; a request to `/cron/purge` without the bearer secret | refused with 401, recorded as `cron_refused` in the logs; the next day, Vercel shows the scheduled run succeeded |
| 7 | Errors | open a missing page | the 404 page, with no internals |
| 8 | Maintenance | the moderator turns maintenance on, checks the public page, turns it off | the public sees the maintenance page within ~10 s; back to normal after |
| 9 | Clean up | the owner deletes the test tree through **Delete my tree** | the link gives 404 |
| 10 | Backup | Step 7 done | a restore into a separate project passed `check-prod-db` |

---

## Part 4: Rollback and incident actions

| Situation | Action | Approval |
|---|---|---|
| A bad app release | In Vercel, promote the previous good deployment | yes |
| The site must stop taking gifts now | Dashboard → Settings → Maintenance on, or `MAINTENANCE_MODE=on` and redeploy. Stored gifts are untouched. | owner or moderator |
| The database is unreachable | The app shows 503 pages by itself. Check Supabase status; turn on maintenance if it lasts. | no |
| Damaged data | Restore into a **new** database (Phase 4 runbook, §4), verify, then switch `DATABASE_URL` | yes |
| A key leaked | Phase 4 runbook, §1 (what each key's loss means, and how to rotate) | yes |
| A failed migration | It rolls back in its own transaction; the app stays on the old schema. Fix the migration in code; never reset the database. | yes |
