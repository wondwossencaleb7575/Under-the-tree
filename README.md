# Under the Tree

*Some gifts are meant to be opened with the heart.*

Under the Tree lets anyone create a personal Christmas tree, share its link, and collect sealed gift messages. The owner opens them at midnight on 25 December 2026 in their own timezone.

## Status

- **Phase 1 (Discovery and Architecture):** complete and approved. See [docs/phase-1](docs/phase-1/00-DISCOVERY-REPORT.md).
- **Phase 2 (Core Product):** built and tested locally. Not deployed. See the [Phase 2 report](docs/phase-2/PHASE-2-REPORT.md).
- Next: Phase 3 (Security and Ownership hardening), Phase 4 (Reveal Engine).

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

`npm test` runs unit, static, SQL and integration tests. `npm run test:e2e` runs the browser tests (Chromium by default; set `E2E_BROWSER=firefox` or `webkit`). CI runs all of them, in all three browsers: [.github/workflows/ci.yml](.github/workflows/ci.yml).

## Useful scripts

| Command | What it does |
|---|---|
| `npm run secrets` | prints fresh random secrets for `.env` |
| `npm run migrate -- --dry-run` | lists pending migrations without applying them |
| `npm run build:og` | re-renders the social preview images and home-screen icon |
| `node scripts/gen-slots.js` | regenerates the gift positions under the tree in `public/css/app.css` |

## Layout

| Path | |
|---|---|
| `src/routes/` | pages and endpoints (create, public tree, gifts, owner, legal pages) |
| `src/security/` | sessions, CSRF, rate limits, headers, logging, crypto |
| `src/db/` | the only place SQL lives; migrations runner |
| `src/render/` | tree, gift box and background art as SVG |
| `src/views/` | EJS templates |
| `public/` | CSS, browser scripts, fonts, images |
| `db/migrations/` | versioned SQL migrations |
| `docs/` | phase reports and evidence |
