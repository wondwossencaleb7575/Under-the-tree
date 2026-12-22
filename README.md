# Under the Tree

*Some gifts are meant to be opened with the heart.*

Under the Tree lets anyone create a personal Christmas tree, share its link, and collect sealed gift messages. The owner opens them at midnight on 7 January 2027, Ethiopian Christmas (Genna), in their own timezone.

## Status

- **Phase 1 (Discovery and Architecture):** complete and approved. See [docs/phase-1](docs/phase-1/00-DISCOVERY-REPORT.md).
- **Phase 2 (Core Product):** built and tested locally. Not deployed. See the [Phase 2 report](docs/phase-2/PHASE-2-REPORT.md).
- **Phase 3 (Security and Ownership hardening):** built and tested locally. Not deployed. See the [Phase 3 security report](docs/phase-3/03-PHASE-3-SECURITY-REPORT.md), the [findings](docs/phase-3/01-SECURITY-FINDINGS.md), the [threat model](docs/phase-3/02-THREAT-MODEL.md) and the [endpoint inventory](docs/phase-3/04-ENDPOINT-INVENTORY.md).
- **Phase 4 (Database integrity, gift lifecycle, Christmas reveal, data reliability):** built and tested locally. Not deployed. See the [Phase 4 report](docs/phase-4/03-PHASE-4-REPORT.md), the [audit](docs/phase-4/01-PHASE-4-AUDIT.md) and the [backup and recovery runbook](docs/phase-4/02-BACKUP-AND-RECOVERY.md).
- **Phase 5 (Admin dashboard, moderation, user experience, operational readiness):** built and tested locally. Not deployed. See the [Phase 5 report](docs/phase-5/02-PHASE-5-REPORT.md) and the [audit and plan](docs/phase-5/01-PHASE-5-AUDIT-AND-PLAN.md).
- **Phase 6 (Final validation and launch preparation):** validated locally. **Not ready for launch** until the operator details, the domain and a tested production backup are in place. CI passes in Chromium, Firefox and WebKit on `phase-6-launch`. Not deployed. See the [final report](docs/phase-6/05-FINAL-REPORT.md), the [audit](docs/phase-6/01-FINAL-AUDIT.md), [validation and security](docs/phase-6/02-VALIDATION-AND-SECURITY.md), the [production runbook](docs/phase-6/03-PRODUCTION-RUNBOOK.md) and the [launch checklist](docs/phase-6/04-LAUNCH-CHECKLIST.md).

## Stack

Node 22, Express 5, EJS templates, plain CSS and JavaScript, inline SVG art, PostgreSQL 16 (Supabase planned), Vercel planned. Four runtime dependencies: `express`, `ejs`, `pg`, `qrcode`.

## Run it locally

You need Node 22 and a PostgreSQL 16 server you control.

1. Install dependencies.

   ```bash
   npm ci
   ```

2. Create a `.env` from the example and fill in the secrets. Never commit `.env`.

   ```bash
   cp .env.example .env
   ```

   ```bash
   npm run secrets
   ```

   Paste the printed values into `.env`. `DATABASE_URL` must log in as the restricted `utt_app` role; `MIGRATIONS_DATABASE_URL` uses the database owner.

   Put no TLS settings (`sslmode=…`) in the database URLs: the app and scripts refuse them. Set `DATABASE_SSL` and `MIGRATIONS_DATABASE_SSL` to `verify` (the default in production and for remote hosts), `require`, or `off` (local development only; refused in production). `DATABASE_CA_CERT` takes a PEM certificate if the host needs one.

   Other Phase 3 settings:

   | Setting | What it does |
   |---|---|
   | `CRON_SECRET` | bearer secret for the daily purge (`GET /cron/purge`); required in production. Without it the route doesn't exist. |
   | `POW_BITS` | difficulty of the anti-flood puzzle (default 15; at least 12 in production) |
   | `OPERATOR_NAME`, `CONTACT_EMAIL` | shown on the legal and help pages; required in production |
   | `MAINTENANCE_MODE` | `on` shows every visitor the maintenance page (503) without touching the database; use it when the database is down or being migrated. Default `off`. Moderators can also switch maintenance on from the dashboard. |
   | `MAINTENANCE_CACHE_MS` | how often each server copy re-reads the dashboard's maintenance switch (default 10000 ms, at most 60000) |

3. Create the schema, then give the `utt_app` role a password and LOGIN (as a database administrator).

   ```bash
   npm run migrate
   ```

4. Start the app on http://localhost:3000.

   ```bash
   npm run dev
   ```

## Tests

Tests create and drop their own throwaway databases. Point `TEST_DATABASE_URL` at a **disposable** PostgreSQL 16 cluster as a superuser (default `postgres://postgres@127.0.0.1:55432/postgres`). Never point it at real data.

```bash
npm test
```

```bash
npm run test:e2e
```

`npm test` runs unit, static, SQL and integration tests, including a backup-and-restore drill (needs `pg_dump`/`pg_restore` 16 or newer on the PATH; skipped with a reason otherwise). `npm run test:e2e` runs the browser tests (Chromium by default; set `E2E_BROWSER=firefox` or `webkit`). CI runs all of them, in all three browsers: [.github/workflows/ci.yml](.github/workflows/ci.yml).

## Useful scripts

| Command | What it does |
|---|---|
| `npm run secrets` | prints fresh random secrets for `.env` |
| `npm run migrate -- --dry-run` | lists pending migrations without applying them |
| `npm run check-prod-db` | read-only check of a migrated database: grants, RLS, definer functions, audit triggers, clock, migration checksums, reveal times against the server's time-zone data, no early openings, validated constraints, TLS. Run it before launch, and daily from 18 Dec. |
| `npm run admin create <name>` | creates a moderator (asks for a password and sets up an authenticator app). Also `admin disable <name>` and `admin list`. Uses `MIGRATIONS_DATABASE_URL`. |
| `npm run purge` | runs the retention purge by hand, batch after batch until nothing expired is left (the daily cron does the same within 8 s per run) |
| `npm run perf` | Phase 4 performance measurements on a throwaway database (prints conditions and numbers; `PERF_OUT=file.md` saves them) |
| `node test/perf/phase6-admin.perf.js` | Phase 6 admin dashboard measurements at 50,000 trees on a throwaway database (`PERF_TREES`, `PERF_GIFTS_PER_TREE` change the size) |
| `npm run build:og` | re-renders the social preview images and home-screen icon |
| `node scripts/gen-slots.js` | regenerates the gift positions under the tree in `public/css/app.css` |

## Layout

| Path | |
|---|---|
| `src/routes/` | pages and endpoints (create, public tree, gifts, owner, opening gifts, reports, admin, cron, legal pages) |
| `src/security/` | sessions, CSRF, rate limits, proof-of-work, admin sign-in, headers, logging, crypto |
| `src/domain/` | design options, and the reveal gate and decryption for opening gifts |
| `src/db/` | the only place SQL lives; migrations runner |
| `src/render/` | tree, gift box and background art as SVG |
| `src/views/` | EJS templates |
| `public/` | CSS, browser scripts, fonts, images |
| `db/migrations/` | versioned SQL migrations |
| `docs/` | phase reports and evidence |

## Christmas morning

From midnight on 7 January (Genna) in the owner's time zone (decided by the database clock, never the visitor's), **My tree** links to **Open your gifts**. The owner unwraps each gift once, can read it again at any time, can report a harmful one to the moderators, and keeps a **memory book** of everything opened, in the order it was opened. Before the reveal, every one of these pages answers with the sealed page (403) and fetches nothing.

## Moderation

There are no built-in admin accounts. A person with the database owner URL creates each moderator from a terminal:

```bash
npm run admin create alice
```

It asks for a password twice (12 to 200 characters, without the username), then shows a QR code for an authenticator app and asks for one code to confirm. Moderators sign in at `/admin` with the password and a current code. Every sign-in and action is written to an append-only audit log.

The dashboard (Phase 5) has five sections:
- **Overview:** daily totals and recent errors, with no message text.
- **Trees:** search by code, link or name, and filter.
- **Reports:** reports move through Pending → Under review → Action taken / Dismissed. Each action needs a reason and takes an optional internal note.
- **Activity log.**
- **Settings:** maintenance mode.

Moderators can hide a tree, pause its new gifts (the owner can't undo this), remove a reported gift and restore it later, or delete a tree after typing its code again. A gift's message is shown only while its report is active, and every view is logged.
