# Under the Tree: backup, restore and migration recovery runbook

17 December 2026 · Phase 4 (finding P4-05) · applies to the Vercel + Supabase deployment (D3)

This runbook says what must be backed up, how often, how long copies are kept, how to restore, and how to recover from a failed migration.

**Status:**
- **Tested:** the procedure, end to end, on throwaway databases. It runs automatically in `npm test` (`test/integration/backup-restore.test.js`).
- **Not tested yet:** a restore of the real production database. No production database exists yet. Step 7 below is a launch prerequisite.

## 1. What must be backed up

Back up two things, and **keep them in different places**.

### The database

**Contents:** trees, gifts, owner sessions, events, reports, moderators and their audit log, rate-limit counters, and the migration ledger (`utt_migrations.applied`).

**What is encrypted:**
- Messages and signed names are AES-256-GCM ciphertext.
- Display names, greetings, report notes and keyed network codes are **not** encrypted. The dump file itself must therefore be encrypted at rest (step 3).

### The application secrets

These are environment variables in Vercel, never in the repository.

| Secret | If it is lost | If it leaks |
|---|---|---|
| `MESSAGE_KEYS` (all key ids ever used) | **Every gift message and signed name becomes permanently unreadable**, in the live database and in every backup. Moderators' TOTP secrets become unreadable too. Nothing can recover them. | Anyone holding both a backup and the keys can read every message. Rotate: add a new key id, set it as current. Old ciphertext keeps its key id, so old keys must stay until re-encryption. |
| `OWNER_KEY_PEPPER` | Recovery keys stop working. Signed-in owners keep their sessions (session tokens don't use it). There is no recovery bypass (Phase 1 rule). | Recovery-key hashes could be attacked offline. The 160-bit keys make that impractical, but replace the keys anyway. |
| `APP_HMAC_KEY` | Open forms and puzzles fail once. Retries within 1 day can't be told from edited resubmissions until the purge clears the old fingerprints. | Form tokens and puzzles could be forged. Rotate. |
| `IP_HASH_KEY` | Rate-limit and report codes restart (harmless). | Network codes could be linked to IP addresses. Rotate. |
| `CRON_SECRET` | The daily purge stops until it is set again. | Anyone could trigger the purge. It only deletes what is already due, but rotate. |
| `MIGRATIONS_DATABASE_URL`, `DATABASE_URL` | Get new credentials from Supabase. | Rotate the database password **with approval** (rule: no credential change without approval). |

**Rule:** a database backup without `MESSAGE_KEYS` holds no readable gift. `MESSAGE_KEYS` without a backup holds no gift at all. Keep both, apart:
- the dump goes to encrypted backup storage;
- the keys go to the operator's password manager, plus one offline copy.

The drill proves this split: the restored copy decrypts with the kept keys and **fails** with any other key.

## 2. How often, and for how long

| Period | Frequency | Why |
|---|---|---|
| Until 17 Dec | daily | few gifts yet |
| **18 to 26 Dec** | **every 6 hours** | peak gifting, then the reveal. At most 6 hours of gifts at risk in a disaster |
| 27 Dec to 31 Mar 2027 | daily | the memory book is read, not written |
| from 31 Mar 2027 | none | data is deleted (D8). The last backups expire by **14 April 2027** |

**Retention: 14 days, rolling.** Each run deletes copies older than 14 days.

This is the period the Privacy Policy now states: "Backups are kept for no more than 14 days … The last backups are deleted by 14 April 2027." If the provider's own backups (below) keep copies longer than 14 days, the operator must shorten them or change the policy text **before launch**.

**Provider backups.** Do not assume they exist. In the Supabase dashboard (**Database → Backups**), check what the project's plan actually keeps and for how long. Treat it as a second copy only after a restore from it has been tested. **The primary backup is our own `pg_dump`.**

## 3. Taking a backup

Run from a trusted machine, as the migrations (owner) role. Credentials go in environment variables, never on the command line or in logs:

```bash
export PGHOST=… PGPORT=… PGUSER=… PGDATABASE=… PGSSLMODE=verify-full PGSSLROOTCERT=…   # from the password manager
export PGPASSWORD=…
```

```bash
stamp=$(date -u +%Y%m%dT%H%MZ)
pg_dump --format=custom --no-password --file "utt-$stamp.dump"
pg_restore --list "utt-$stamp.dump" > /dev/null && echo "dump readable"
sha256sum "utt-$stamp.dump" > "utt-$stamp.dump.sha256"
```

Then:
1. **Encrypt** the file with the operator's backup key before it leaves the machine, using any standard tool, e.g. `age -r <public key>`.
2. **Upload** the encrypted file and its checksum to backup storage that is **separate from Supabase and Vercel**.
3. **Delete** the plaintext dump from the machine.
4. **Delete** copies older than 14 days.

Use `pg_dump` from the same major version as the server, or newer.

**Who has access:** only the operator, with two-factor sign-in on the backup storage. Moderators never get backup access.

**What the drill measured** (local disposable cluster, 3 trees, 6 gifts, plus the 449-row zone list; restore with the §4 flags): dump 120,798 bytes in 103 ms; restore 100 ms (`evidence/per-file/integration-backup-restore.tap`). Size and time grow with data. **Run a timed backup of production before Gate A**, so the 6-hour cadence is known to fit.

## 4. Restoring

**Never restore over the production database.** Restore into a **new, empty** database, verify it, then switch the app to it. Switching the app means changing `DATABASE_URL` and `MIGRATIONS_DATABASE_URL`: a credential change that **needs approval**.

1. **Verify the backup file.** Check the checksum (`sha256sum -c`), decrypt, then run `pg_restore --list` on it. A damaged file fails here, before anything is touched. The drill checks this too.
2. **Create the target.** Make a new Supabase project (or a separate database) on PostgreSQL 16, then create the app role. Roles are not inside a dump:

   ```sql
   CREATE ROLE utt_app NOLOGIN;
   ```

3. **Restore** as the owner role, in one transaction, stopping at the first error:

   ```bash
   pg_restore --exit-on-error --single-transaction --no-owner --no-password --dbname "$TARGET_DB" utt-<stamp>.dump
   ```

   - `--no-owner` makes the restoring (owner) role the owner of everything, as in production. Its `SECURITY DEFINER` functions then run with the right rights.
   - Privileges, including every column grant to `utt_app`, are restored. **Do not** add `--no-privileges`.

4. **Check the copy:**
   - Run `npm run check-prod-db` with `MIGRATIONS_DATABASE_URL` pointing at the target. Every check must PASS: real clock, migrations and checksums, grants, RLS, reveal times (P4-14), no early openings, validated constraints.
   - Compare row counts per table with the source, if the source is still reachable.
5. **Give the app role a login** (new password from the password manager):

   ```sql
   ALTER ROLE utt_app LOGIN PASSWORD '…';
   ```

   Then point a **preview** deployment, with the **same** `MESSAGE_KEYS` and `OWNER_KEY_PEPPER`, at the copy. Confirm the following:
   - a known public tree loads;
   - an owner's session still works (sessions are restored);
   - after the reveal, a test gift opens and reads correctly.
6. **Switch production** to the copy **only after approval**. Then:
   - keep the old database read-only until the copy has run for a day;
   - delete the old database, and any temporary copies, after that day. Their contents fall under the same 14-day rule.
7. **Launch prerequisite (not yet run; needs a production database):** before Gate A (≈20 Dec), take one real production backup and restore it into a separate Supabase project using steps 1–5. Record the times, then delete that project.

**What a restore loses:**
- gifts placed after the backup was taken;
- deletions and openings made after it. **A tree deleted after the backup comes back.**

If the restored copy predates any owner's deletion, reapply those deletions after the restore. The `admin_audit_log` and the owner's own request are the record. Whoever restores is responsible for this.

## 5. Migrations: applying, and recovering when one fails

**Applying a migration to production:**
1. Approval first.
2. Take a backup (§3).
3. Run `npm run check-prod-db`.
4. Run `npm run migrate`.
5. Run `npm run check-prod-db` again.
6. Deploy the code that needs the migration.

Migrations run one transaction each, under an advisory lock, and are checksummed. Two runs at once apply each file once (Phase 3 test).

**If a migration fails while running:** PostgreSQL rolls the whole file back, and the database is exactly as before. Fix the migration in a **new** file and try again.
- **Never reset, drop or re-create the production database to get past a failing migration** (Phase 4 rule).
- **Never edit an applied migration file.** The checksum check exists to catch that.

**If a migration applied but the app misbehaves,** recover by moving forward. There are no "down" scripts (P4-19), on purpose: a down script that drops columns destroys data. Use, in order of preference:
1. Fix the code.
2. Add a new migration that restores the previous behaviour (e.g. re-grant a privilege).
3. As a last resort, restore a backup into a new database (§4). Gifts placed since the backup would be lost, so this needs approval.

### Migration 0003 specifically

**Deploy together:** migration `0003` and the Phase 4 code. Phase 3 code writes `gifts.content_hash`, and after 0003 the app role can't. Phase 3 code on a 0003 database would fail **every gift submission**.

**Roll back to Phase 3 code only together with a forward migration** that reverses the grants:

```sql
GRANT INSERT (content_hash), SELECT (content_hash) ON utt.gifts TO utt_app;
-- and recreate the content-dedup index that Phase 3 code queries
CREATE INDEX gifts_dedup ON utt.gifts (tree_id, content_hash, created_at);
```

Everything else in 0003 is additive, and Phase 3 code ignores it.

**Data effect of 0003:** no row is deleted or rewritten. Existing `content_hash` values stay until the purge clears them at 30 days. The column becomes nullable.

## 6. If time-zone rules change (P4-14)

`reveal_at` is computed once, when a tree is created or its zone is changed, from the database server's time-zone data.

**The risk:** if a government changes its clocks before Christmas and the provider updates that data, stored reveal times would no longer be local midnight.

**Detection:** `check-prod-db` compares every tree against the current rules, counts only. Run it daily from 18 Dec.

**If it fails:** a reviewed migration recomputes `reveal_at` for the affected trees, and **only for trees whose reveal has not passed**. Because the reveal time is the core promise, this needs approval and a backup first.

## 7. Deletion and retention at a glance

| What | When it goes | How | Can a backup still hold it? |
|---|---|---|---|
| A tree the owner deletes, with its gifts, sessions, events and reports | immediately | `owner_delete_tree`, one transaction, cascade | yes, up to 14 days |
| A tree moderators delete | immediately; the audit log keeps the action, admin, slug and ids (no content) | `admin_tree_action` | yes, up to 14 days |
| A gift moderators remove | hidden from everyone immediately (`status = removed_by_admin`); row deleted with its tree | moderation | yes |
| Submission fingerprint (`request_hash`) | 1 day after the gift | batched purge | yes, up to 14 days |
| Network codes (`abuse_ref`, retired `content_hash`, reporter codes) | 30 days | batched purge | yes, up to 14 days |
| Rate-limit counters | 48 hours | batched purge | yes |
| Expired or revoked sessions | at expiry / 1 day after revocation | batched purge | yes |
| Everything else | 31 March 2027 | batched purge | yes, until 14 April 2027 |

**Never tell anyone that something is "permanently deleted" while a backup that holds it can still exist.** The Privacy Policy says "deleted from the live service immediately", and gives the backup period separately.
