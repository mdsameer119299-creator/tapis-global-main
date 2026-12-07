# CraftTrack: default EXECUTE privilege on functions (open security decision)

Status: **OPEN, not implemented.** Migration
`20261205000000_harden_crafttrack_data_api` deliberately does not change
function privileges or function default privileges. This note records what
was found so the decision can be made separately.

Project: Supabase `tapis-global-crafttrack-dev` (`qgltrhszzqtgmaaglbfz`),
PostgreSQL 17.11. Evidence: the verified database backup of 16 Nov 2026
(grant and ownership statements only) and an isolated PostgreSQL test
(`scripts/crafttrack-hardening-pg.test.sh`).

## The gap

A function that `postgres` creates in `public` in future is executable by the
Data API roles `anon` and `authenticated`, for two independent reasons:

1. **Schema-specific default privilege (Supabase setup):**
   `ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated, postgres, service_role`.
2. **PostgreSQL's built-in global default:** every new function grants
   `EXECUTE` to `PUBLIC` (every role). A schema-specific `REVOKE` cannot remove
   a global default.

Revoking only (1) changes nothing in practice, because (2) still applies.
Closing the gap needs, for role `postgres`, both
`ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM anon, authenticated`
and the global
`ALTER DEFAULT PRIVILEGES FOR ROLE postgres REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC`.
In the isolated test this made a new function non-executable for `anon` while
`postgres` kept `EXECUTE`.

## Current exposure: none today

- The backup contains **no function in `public`**, and **no function in any
  schema owned by `postgres`**.
- Existing functions are owned by Supabase-managed roles: `auth`
  (supabase_auth_admin, 4), `storage` (supabase_storage_admin, 24), `realtime`
  (supabase_realtime_admin, 19), `extensions` (supabase_admin, 6),
  `graphql_public` (1) and `pgbouncer` (1).
- The application uses Prisma as `postgres` and never calls the Data API
  (no `@supabase/*` client, no `/rest/v1` or RPC calls).

## Impact of the global revoke, if adopted

Default privileges only apply to objects created **later** by the named role.

| Area | Impact |
|---|---|
| Existing functions (all schemas) | None. Existing ACLs are not changed. |
| Supabase-managed functions created by their own admin roles | None. Defaults of other roles are untouched. |
| CraftTrack app (Prisma as `postgres`) | None. The owner always keeps `EXECUTE`. |
| Future functions created by `postgres` (any schema, incl. triggers or RLS helper functions written in migrations) | Not callable by any other role unless granted explicitly. RLS policies that call such a function as `anon`/`authenticated` would fail until `GRANT EXECUTE` is added. |
| Extensions installed later | Depends on which role Supabase uses to create the extension's functions. If `postgres` owns them, other roles would need explicit grants. **Not verified.** Check before installing extensions. |
| Supabase dashboard features run as `postgres` that create functions (e.g. SQL snippets, database functions UI) | Those functions would not be callable by API roles unless granted. |

## Options

1. **Leave as is.** Acceptable while `public` holds no functions and the Data
   API is unused. Every future function must be reviewed for exposure.
2. **Adopt both revokes** in a separate, reviewed migration (recommended
   before any function is added to `public`), with explicit `GRANT EXECUTE`
   for any function that must be callable.
3. **Remove `public` from the Data API's exposed schemas.** That is a
   dashboard setting, outside migrations.

Decision owner: project owner. Record the decision and date here.
