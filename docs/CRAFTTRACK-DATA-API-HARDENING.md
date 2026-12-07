# CraftTrack: Supabase Data API hardening (runbook)

Migration: `prisma/migrations/20261205000000_harden_crafttrack_data_api`
Project: Supabase `tapis-global-crafttrack-dev` (`qgltrhszzqtgmaaglbfz`), PostgreSQL 17

## Why

The audit of 2026-12-07 found that all 11 `crafttrack_*` tables and
`_prisma_migrations` had RLS disabled, no policies, and that the Data API roles
`anon` and `authenticated` held every table privilege. Anyone with the
project's anon key could read or change CraftTrack data (including customer
and admin password hashes) through Supabase's REST/GraphQL API.

## What the migration does

1. Enables RLS on the 11 CraftTrack tables and `_prisma_migrations`. It creates
   no policies and does not use `FORCE`.
2. Revokes **all** table privileges (incl. `TRUNCATE`, `REFERENCES`, `TRIGGER`,
   and `MAINTAIN` on PostgreSQL 17) from `anon` and `authenticated` on those 12
   tables, plus any sequence they own (none today).
3. Revokes `postgres`'s default privileges that would grant `anon` and
   `authenticated` access to future tables and sequences, both
   schema-specific (present today) and global (none today).

Unchanged: structure, data, indexes, foreign keys, enums, ownership, `postgres`,
`service_role`, `PUBLIC`, function privileges (see
`CRAFTTRACK-FUNCTION-PRIVILEGES-DECISION.md`), other roles' defaults and every
Supabase-managed schema. Prisma connects as `postgres`, the owner, which is
exempt from RLS. The app does not use the Data API.

Visible side effect: the dashboard setting **"Automatically expose new tables"**
(Integrations, then Data API) will show **off**, because it reflects these
default privileges.

## Files

| File | Purpose |
|---|---|
| `prisma/migrations/20261205000000_harden_crafttrack_data_api/migration.sql` | The migration (idempotent) |
| `prisma/manual/crafttrack-hardening-preflight.sql` | Read-only snapshot **before** applying. Section 7 prints the exact restore SQL. |
| `prisma/manual/crafttrack-hardening-verify.sql` | Read-only checks **after** applying, each with its expected result |
| `prisma/manual/20261205000000_harden_crafttrack_data_api.down.sql` | Fallback rollback for the audited state |
| `scripts/crafttrack-data-api-hardening.test.mjs` | Offline static tests (`node --test …`) |
| `scripts/crafttrack-hardening-pg.test.sh` | Throwaway local PostgreSQL test with Supabase-like roles (`bash …`) |
| `docs/CRAFTTRACK-FUNCTION-PRIVILEGES-DECISION.md` | Open decision on function `EXECUTE` defaults |

## Test before review

```bash
node --test scripts/crafttrack-data-api-hardening.test.mjs
bash scripts/crafttrack-hardening-pg.test.sh   # uses Homebrew postgresql@17; installs nothing
```

## Apply (only after approval; not done yet)

1. **Preflight:** run `crafttrack-hardening-preflight.sql` against Production as
   `postgres` and save the whole output. Save section 7's lines separately as
   `restore-<date>.sql`.
2. **Backup:** take a fresh `pg_dump` (custom format) and keep it off the machine.
3. **Deploy from this branch's checkout,** which contains only `init` and this
   migration, so nothing else is applied:
   `DATABASE_URL="<session-mode or direct URL>" npx prisma migrate deploy`.
   Never use `migrate dev`, `db push` or `migrate reset`. Never use the
   transaction pooler (port 6543).
4. **Verify:** run `crafttrack-hardening-verify.sql`. Every "expect" must hold.
5. **Smoke test:** admin login, customer login, the dashboard and journey pages,
   and a stage publish.

## Rollback

Run the saved `restore-<date>.sql` as `postgres`. If it is unavailable and the
preflight matched the audited state, use the fallback `down.sql`. Then run
`npx prisma migrate resolve --rolled-back 20261205000000_harden_crafttrack_data_api`.
Rolling back re-opens Data API access to CraftTrack data.

## Known limits

- Tables created by `supabase_admin` in `public` still receive its default
  grants (`postgres` cannot change them).
- New tables do not get RLS automatically. Each table migration must enable it.
- Function `EXECUTE` defaults are an open decision (no functions exist today).
- Tested on PostgreSQL 16 and 17 locally, not yet in a live Supabase
  environment (its `supautils` restrictions and DDL event triggers).
