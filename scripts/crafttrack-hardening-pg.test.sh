#!/usr/bin/env bash
# scripts/crafttrack-hardening-pg.test.sh
#
# Repeatable test of prisma/migrations/20261205000000_harden_crafttrack_data_api
# on a THROWAWAY local PostgreSQL cluster that imitates Supabase's roles and
# default privileges (copied from the 16 Nov 2026 backup of the CraftTrack
# project). Synthetic data only.
#
# Safety:
#   - creates its own cluster in a fresh /tmp directory, listening ONLY on a
#     Unix socket inside it (listen_addresses=''), and deletes it on exit;
#   - unsets every PG* / DATABASE_URL variable first and never reads .env, so
#     it cannot reach any other database;
#   - installs and downloads nothing.
#
# Usage (macOS with Homebrew postgresql@17 installed):
#   bash scripts/crafttrack-hardening-pg.test.sh
# Other locations:  PG_BIN=/path/to/postgresql/17/bin bash scripts/crafttrack-hardening-pg.test.sh
# Another major version (e.g. CI with 16):  ALLOW_PG_VERSION=16 PG_BIN=... bash ...
#
# Exit code 0 = all checks passed.

set -u
for v in PGHOST PGHOSTADDR PGPORT PGUSER PGPASSWORD PGPASSFILE PGDATABASE PGSERVICE PGSERVICEFILE PGOPTIONS PGSSLMODE PGAPPNAME DATABASE_URL DIRECT_URL; do unset "$v"; done

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
MIG="$ROOT/prisma/migrations"
MAN="$ROOT/prisma/manual"
HARDEN="$MIG/20261205000000_harden_crafttrack_data_api/migration.sql"
WANT_MAJOR="${ALLOW_PG_VERSION:-17}"

if [ -z "${PG_BIN:-}" ]; then
  for c in /opt/homebrew/opt/postgresql@17/bin /usr/local/opt/postgresql@17/bin /usr/lib/postgresql/17/bin /Applications/Postgres.app/Contents/Versions/17/bin; do
    if [ -x "$c/postgres" ]; then PG_BIN="$c"; break; fi
  done
fi
if [ -z "${PG_BIN:-}" ] || [ ! -x "$PG_BIN/postgres" ]; then
  echo "No PostgreSQL $WANT_MAJOR server binaries found. Set PG_BIN=/path/to/bin (nothing is installed by this script)." >&2
  exit 2
fi
MAJOR="$("$PG_BIN/postgres" --version | sed -E 's/.* ([0-9]+)(\.[0-9]+)?.*/\1/')"
if [ "$MAJOR" != "$WANT_MAJOR" ]; then
  echo "Found PostgreSQL $MAJOR at $PG_BIN but expected $WANT_MAJOR (set ALLOW_PG_VERSION=$MAJOR to run anyway)." >&2
  exit 2
fi

WORK="$(mktemp -d /tmp/ct-harden.XXXXXX)"
SOCK="$WORK/sock"; mkdir -p "$SOCK"
PORT=55432
cleanup() {
  "$PG_BIN/pg_ctl" -D "$WORK/data" -m immediate -w stop >/dev/null 2>&1
  "$PG_BIN/pg_ctl" -D "$WORK/plain" -m immediate -w stop >/dev/null 2>&1
  rm -rf "$WORK"
}
trap cleanup EXIT

PASS=0; FAILN=0
ok()    { PASS=$((PASS+1)); echo "  PASS  $*"; }
bad()   { FAILN=$((FAILN+1)); echo "  FAIL  $*"; }
check() { if [ "$2" = "$3" ]; then ok "$1"; else bad "$1 (got: $2 | want: $3)"; fi; }
info()  { echo "  INFO  $*"; }

psql_() { "$PG_BIN/psql" -X -q -v ON_ERROR_STOP=1 -h "$SOCK" -p "$PORT" "$@"; }
SU() { psql_ -U supabase_admin -d "${DB:-app}" "$@"; }   # cluster superuser (Supabase's supabase_admin)
PG() { psql_ -U postgres -d "${DB:-app}" "$@"; }          # the role Prisma connects as (NOT a superuser)
Q()  { SU -tA -c "$1"; }
as_role() {   # ALLOWED or DENIED for: role, sql
  local out rc
  out="$("$PG_BIN/psql" -X -q -h "$SOCK" -p "$PORT" -U supabase_admin -d "${DB:-app}" -tA -c "SET ROLE $1; $2" 2>&1)"; rc=$?
  if [ $rc -eq 0 ] && ! printf '%s' "$out" | grep -qiE 'ERROR|permission denied'; then echo ALLOWED; else echo DENIED; fi
}
same() { if diff -q "$1" "$2" >/dev/null; then echo same; else echo different; fi; }

TABLES="'crafttrack_customers','crafttrack_orders','crafttrack_journey_templates','crafttrack_template_stages','crafttrack_journeys','crafttrack_journey_stages','crafttrack_journey_media','crafttrack_journey_messages','crafttrack_stage_events','crafttrack_notifications','crafttrack_admin_users','_prisma_migrations'"

# Everything the migration may touch, plus everything it must NOT touch.
# ACL entries are sorted so only content, not entry order, is compared.
snapshot() { Q "
select 'rel '||c.relname||' rls='||c.relrowsecurity||' force='||c.relforcerowsecurity||' owner='||pg_get_userbyid(c.relowner)
       ||' acl='||coalesce((select string_agg(a::text, ',' order by a::text) from unnest(c.relacl) a),'NULL')
  from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','S') and c.relname not like 'enquiry\_%'
union all
select 'defacl '||pg_get_userbyid(defaclrole)||' scope='||coalesce((select nspname from pg_namespace where oid = defaclnamespace),'GLOBAL')
       ||' type='||defaclobjtype::text||' acl='||(select string_agg(a::text, ',' order by a::text) from unnest(defaclacl) a)
  from pg_default_acl
union all
select 'managed '||n.nspname||'.'||c.relname||' rls='||c.relrowsecurity||' owner='||pg_get_userbyid(c.relowner)
       ||' acl='||coalesce((select string_agg(a::text, ',' order by a::text) from unnest(c.relacl) a),'NULL')
  from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname in ('auth','storage') and c.relkind = 'r'
union all
select 'schema '||nspname||' owner='||pg_get_userbyid(nspowner)||' acl='||coalesce(nspacl::text,'NULL') from pg_namespace where nspname in ('public','auth','storage')
union all
select 'policies '||count(*) from pg_policies
order by 1"; }
roles_snapshot() { Q "
select 'role '||rolname||' super='||rolsuper||' bypassrls='||rolbypassrls||' login='||rolcanlogin||' inherit='||rolinherit||' createrole='||rolcreaterole||' config='||coalesce(array_to_string(rolconfig,';'),'')
  from pg_roles where rolname not like 'pg\_%'
union all
select 'member '||pg_get_userbyid(roleid)||' -> '||pg_get_userbyid(member)||' admin='||admin_option from pg_auth_members
  where pg_get_userbyid(roleid) not like 'pg\_%'
order by 1"; }
restore_sql() { DB="$1" SU -tA -f "$MAN/crafttrack-hardening-preflight.sql" | grep -E '^(ALTER TABLE|GRANT|ALTER DEFAULT PRIVILEGES) '; }

echo "== PostgreSQL $("$PG_BIN/postgres" --version | sed 's/^postgres //') at $PG_BIN  (throwaway cluster in $WORK)"
"$PG_BIN/initdb" -D "$WORK/data" -U supabase_admin -A trust >/dev/null || { echo "initdb failed"; exit 1; }
"$PG_BIN/pg_ctl" -D "$WORK/data" -o "-k $SOCK -p $PORT -c listen_addresses=''" -l "$WORK/log" -w start >/dev/null || { cat "$WORK/log"; exit 1; }
VNUM="$(DB=postgres Q 'show server_version_num')"

echo "== 1. Supabase-like roles and default privileges"
DB=postgres SU <<'SQL'
CREATE ROLE postgres LOGIN NOSUPERUSER CREATEDB CREATEROLE BYPASSRLS;
CREATE ROLE anon NOLOGIN NOINHERIT;
CREATE ROLE authenticated NOLOGIN NOINHERIT;
CREATE ROLE service_role NOLOGIN NOINHERIT BYPASSRLS;
CREATE ROLE authenticator LOGIN NOINHERIT;
CREATE ROLE supabase_auth_admin NOLOGIN;
CREATE ROLE supabase_storage_admin NOLOGIN;
GRANT anon, authenticated, service_role TO authenticator;
GRANT anon, authenticated, service_role TO postgres;
CREATE DATABASE app OWNER postgres;
CREATE DATABASE app_global OWNER postgres;
SQL

setup_db() {   # $1 = database
  DB="$1" SU <<'SQL'
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
GRANT CREATE ON SCHEMA public TO postgres;
-- public-schema defaults exactly as found in the CraftTrack backup
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, postgres, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, postgres, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated, postgres, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, postgres, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, postgres, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated, postgres, service_role;
-- stand-ins for Supabase-managed schemas (must stay untouched)
CREATE SCHEMA auth AUTHORIZATION supabase_auth_admin;
CREATE TABLE auth.users (id uuid PRIMARY KEY, email text);
ALTER TABLE auth.users OWNER TO supabase_auth_admin;
GRANT ALL ON auth.users TO postgres;
ALTER DEFAULT PRIVILEGES FOR ROLE supabase_auth_admin IN SCHEMA auth GRANT ALL ON TABLES TO postgres;
CREATE SCHEMA storage AUTHORIZATION supabase_storage_admin;
CREATE TABLE storage.objects (id uuid PRIMARY KEY, name text);
ALTER TABLE storage.objects OWNER TO supabase_storage_admin;
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
GRANT USAGE ON SCHEMA storage TO anon, authenticated, service_role;
GRANT ALL ON storage.objects TO anon, authenticated, service_role, postgres;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA storage GRANT ALL ON TABLES TO anon, authenticated, postgres, service_role;
SQL
  DB="$1" PG -f "$MIG/20260718182440_init/migration.sql"
  DB="$1" PG <<'SQL'
CREATE TABLE "_prisma_migrations" ("id" VARCHAR(36) PRIMARY KEY NOT NULL, "checksum" VARCHAR(64) NOT NULL, "finished_at" TIMESTAMPTZ,
  "migration_name" VARCHAR(255) NOT NULL, "logs" TEXT, "rolled_back_at" TIMESTAMPTZ, "started_at" TIMESTAMPTZ NOT NULL DEFAULT now(), "applied_steps_count" INTEGER NOT NULL DEFAULT 0);
INSERT INTO "_prisma_migrations" (id, checksum, migration_name, finished_at, applied_steps_count) VALUES ('m1', repeat('a', 64), '20260718182440_init', now(), 1);
INSERT INTO crafttrack_customers (id, name, email) VALUES ('c1', 'Test Customer', 'test@example.invalid');
INSERT INTO crafttrack_admin_users (id, email, "passwordHash", name) VALUES ('a1', 'admin@example.invalid', 'not-a-real-hash', 'Test Admin');
INSERT INTO crafttrack_journey_templates (id, name, "updatedAt") VALUES ('t1', 'Template', now());
INSERT INTO crafttrack_orders (id, "orderNumber", "customerId", "updatedAt") VALUES ('o1', 'TEST-0001', 'c1', now());
INSERT INTO crafttrack_journeys (id, "orderId", "journeyTemplateId", "productName", "updatedAt") VALUES ('j1', 'o1', 't1', 'Rug', now());
SQL
}
setup_db app
roles_snapshot > "$WORK/roles0.txt"

echo "== 2. BEFORE the migration (reproduces the audit finding)"
check "anon can SELECT customers"            "$(as_role anon 'select count(*) from crafttrack_customers')" ALLOWED
check "authenticated can UPDATE admin_users" "$(as_role authenticated 'update crafttrack_admin_users set name = name')" ALLOWED
check "RLS disabled on all 12" "$(Q "select count(*) from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' and relname in ($TABLES) and relrowsecurity")" 0
if [ "$VNUM" -ge 170000 ]; then check "PG17: anon holds MAINTAIN (part of GRANT ALL)" "$(Q "select has_table_privilege('anon', 'crafttrack_customers', 'MAINTAIN')")" t; fi
snapshot > "$WORK/snap0.txt"
restore_sql app > "$WORK/restore.sql"
if [ -s "$WORK/restore.sql" ]; then ok "preflight generated $(wc -l < "$WORK/restore.sql" | tr -d ' ') restore statements"; else bad "preflight generated no restore SQL"; fi

echo "== 3. apply the migration as postgres (non-superuser, as Prisma does on Supabase)"
if PG -f "$HARDEN"; then ok "migration applies"; else bad "migration failed"; fi
snapshot > "$WORK/snap1.txt"

echo "== 4. AFTER: anon / authenticated"
for r in anon authenticated; do
  for t in crafttrack_customers crafttrack_admin_users _prisma_migrations; do
    check "$r SELECT $t denied" "$(as_role $r "select count(*) from $t")" DENIED
  done
  check "$r INSERT denied"   "$(as_role $r "insert into crafttrack_customers (id, name, email) values ('x', 'x', 'x')")" DENIED
  check "$r UPDATE denied"   "$(as_role $r 'update crafttrack_orders set "orderNumber" = "orderNumber"')" DENIED
  check "$r DELETE denied"   "$(as_role $r 'delete from crafttrack_journeys')" DENIED
  check "$r TRUNCATE denied" "$(as_role $r 'truncate crafttrack_stage_events')" DENIED
done
check "no privilege of any kind left (aclexplode, incl. grant options)" "$(Q "select count(*) from pg_class c cross join lateral aclexplode(c.relacl) a where c.relnamespace = 'public'::regnamespace and c.relname in ($TABLES) and a.grantee <> 0 and pg_get_userbyid(a.grantee) in ('anon','authenticated')")" 0
if [ "$VNUM" -ge 170000 ]; then
  check "PG17: anon MAINTAIN revoked"          "$(Q "select has_table_privilege('anon', 'crafttrack_customers', 'MAINTAIN')")" f
  check "PG17: authenticated MAINTAIN revoked" "$(Q "select has_table_privilege('authenticated', 'crafttrack_admin_users', 'MAINTAIN')")" f
  check "PG17: anon cannot run VACUUM/ANALYZE (MAINTAIN)" "$(as_role anon 'analyze crafttrack_customers')" DENIED
  check "PG17: postgres keeps MAINTAIN"        "$(Q "select has_table_privilege('postgres', 'crafttrack_customers', 'MAINTAIN')")" t
else
  info "PostgreSQL $MAJOR has no MAINTAIN privilege; MAINTAIN checks need PostgreSQL 17"
fi
check "RLS on 12 / forced 0" "$(Q "select count(*) filter (where relrowsecurity)||'/'||count(*) filter (where relforcerowsecurity) from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' and relname in ($TABLES)")" "12/0"
check "zero policies" "$(Q "select count(*) from pg_policies")" 0
check "postgres owns all 12" "$(Q "select count(*) from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' and relname in ($TABLES) and pg_get_userbyid(relowner) = 'postgres'")" 12
check "service_role unchanged (still allowed)" "$(as_role service_role 'select count(*) from crafttrack_customers')" ALLOWED

echo "== 5. Prisma access as postgres"
prisma_crud() {
  PG >/dev/null 2>&1 <<'SQL'
BEGIN;
INSERT INTO crafttrack_customers (id, name, email) VALUES ('c2', 'Second', 'second@example.invalid');
UPDATE crafttrack_customers SET name = 'Second (edited)' WHERE id = 'c2';
INSERT INTO crafttrack_customers (id, name, email) VALUES ('c2', 'x', 'second@example.invalid') ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name;
SELECT count(*) FROM crafttrack_customers c JOIN crafttrack_orders o ON o."customerId" = c.id;
DELETE FROM crafttrack_customers WHERE id = 'c2';
INSERT INTO "_prisma_migrations" (id, checksum, migration_name) VALUES ('m9', repeat('b', 64), 'probe');
DELETE FROM "_prisma_migrations" WHERE id = 'm9';
SELECT count(*) FROM crafttrack_admin_users;
COMMIT;
SQL
}
if prisma_crud; then ok "CRUD, upsert, join and _prisma_migrations writes (BYPASSRLS, as on Supabase)"; else bad "postgres CRUD failed"; fi
check "postgres sees every row through RLS" "$(PG -tA -c 'select count(*) from crafttrack_customers')" 1
DB=postgres SU -c "ALTER ROLE postgres NOBYPASSRLS"
if prisma_crud; then ok "CRUD still works WITHOUT BYPASSRLS (owner exemption alone)"; else bad "owner-only CRUD failed"; fi
DB=postgres SU -c "ALTER ROLE postgres BYPASSRLS"

echo "== 6. idempotency"
if PG -f "$HARDEN"; then ok "second run succeeds"; else bad "second run failed"; fi
snapshot > "$WORK/snap1b.txt"
check "second run changes nothing" "$(same "$WORK/snap1.txt" "$WORK/snap1b.txt")" same

echo "== 7. Supabase-managed schemas and roles unchanged"
check "auth/storage tables, schema ACLs and their defaults" "$(diff <(grep -E '^(managed|schema)|scope=(auth|storage)' "$WORK/snap0.txt") <(grep -E '^(managed|schema)|scope=(auth|storage)' "$WORK/snap1.txt") >/dev/null && echo same || echo different)" same
check "default privileges of every role other than postgres" "$(diff <(grep '^defacl' "$WORK/snap0.txt" | grep -v '^defacl postgres ') <(grep '^defacl' "$WORK/snap1.txt" | grep -v '^defacl postgres ') >/dev/null && echo same || echo different)" same
check "postgres FUNCTIONS defaults untouched" "$(diff <(grep '^defacl postgres .* type=f' "$WORK/snap0.txt") <(grep '^defacl postgres .* type=f' "$WORK/snap1.txt") >/dev/null && echo same || echo different)" same
roles_snapshot > "$WORK/roles1.txt"
check "role attributes and memberships" "$(same "$WORK/roles0.txt" "$WORK/roles1.txt")" same

echo "== 8. rollback A: restore SQL generated by the preflight"
if SU -f "$WORK/restore.sql" >/dev/null; then ok "generated restore runs"; else bad "generated restore failed"; fi
snapshot > "$WORK/snap2.txt"
if diff "$WORK/snap0.txt" "$WORK/snap2.txt" > "$WORK/diffA.txt"; then ok "exact original state restored (ACLs incl. MAINTAIN, RLS, default privileges)"; else bad "generated restore differs:"; cat "$WORK/diffA.txt"; fi
check "anon can read again (exposure really returns)" "$(as_role anon 'select count(*) from crafttrack_customers')" ALLOWED
if PG -f "$HARDEN"; then ok "re-applied"; else bad "re-apply failed"; fi
snapshot > "$WORK/snap3.txt"
check "re-applied state equals first application" "$(same "$WORK/snap1.txt" "$WORK/snap3.txt")" same

echo "== 9. rollback B: static fallback down.sql (valid for the audited state)"
if SU -f "$MAN/20261205000000_harden_crafttrack_data_api.down.sql" >/dev/null; then ok "down.sql runs"; else bad "down.sql failed"; fi
snapshot > "$WORK/snap4.txt"
if diff "$WORK/snap0.txt" "$WORK/snap4.txt" > "$WORK/diffB.txt"; then ok "exact original state restored"; else bad "down.sql differs:"; cat "$WORK/diffB.txt"; fi
PG -f "$HARDEN" >/dev/null && ok "re-applied again"

echo "== 10. future objects created by postgres"
PG <<'SQL'
CREATE TABLE crafttrack_future (id serial PRIMARY KEY, note text);
CREATE FUNCTION public.future_fn() RETURNS int LANGUAGE sql AS 'select 1';
SQL
check "new table: anon has nothing"          "$(Q "select has_table_privilege('anon', 'crafttrack_future', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')")" f
check "new table: authenticated has nothing" "$(Q "select has_table_privilege('authenticated', 'crafttrack_future', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')")" f
check "new sequence: anon has nothing"       "$(Q "select has_sequence_privilege('anon', 'crafttrack_future_id_seq', 'USAGE,SELECT,UPDATE')")" f
check "new table: postgres and service_role keep their defaults" "$(Q "select has_table_privilege('postgres', 'crafttrack_future', 'SELECT') and has_table_privilege('service_role', 'crafttrack_future', 'SELECT')")" t
if [ "$VNUM" -ge 170000 ]; then check "PG17: new table: anon has no MAINTAIN" "$(Q "select has_table_privilege('anon', 'crafttrack_future', 'MAINTAIN')")" f; fi
info "new function: anon EXECUTE = $(Q "select has_function_privilege('anon', 'public.future_fn()', 'EXECUTE')") (function defaults are a separate decision; see docs/CRAFTTRACK-FUNCTION-PRIVILEGES-DECISION.md)"
info "new table has RLS = $(Q "select relrowsecurity from pg_class where relname = 'crafttrack_future'") (every new table needs its own ENABLE ROW LEVEL SECURITY)"
SU -c "CREATE TABLE public.made_by_supabase_admin (id int)"
info "table created by supabase_admin: anon SELECT = $(Q "select has_table_privilege('anon', 'public.made_by_supabase_admin', 'SELECT')") (supabase_admin's defaults are outside postgres's control)"

# Later migrations present in this checkout (none on the hardening-only branch).
LATER_MIGRATIONS=""
for m in 20261206000000_add_enquiry_notification_queue 20261206120000_add_enquiry_content_digest 20261206180000_enable_enquiry_rls; do
  [ -f "$MIG/$m/migration.sql" ] && LATER_MIGRATIONS="$LATER_MIGRATIONS $m"
done

echo "== 11. later (enquiry) migrations after the hardening"
if [ -n "$LATER_MIGRATIONS" ]; then
  for m in $LATER_MIGRATIONS; do
    if PG -f "$MIG/$m/migration.sql"; then ok "$m applies"; else bad "$m failed"; fi
  done
  check "enquiry tables: anon/authenticated get nothing" "$(Q "select count(*) from pg_class c, unnest(array['anon','authenticated']) r where c.relname like 'enquiry\_%' and c.relkind = 'r' and has_table_privilege(r, c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')")" 0
  check "enquiry tables: RLS on all 4" "$(Q "select count(*) from pg_class where relname like 'enquiry\_%' and relkind = 'r' and relrowsecurity")" 4
else
  info "no enquiry migrations in this checkout (hardening-only branch): section skipped"
fi
if SU -tA -f "$MAN/crafttrack-hardening-verify.sql" >/dev/null; then ok "verify.sql runs"; else bad "verify.sql failed"; fi
check "verify.sql 'expect zero rows' query 2 (privileges) is empty" "$(Q "select count(*) from pg_class c cross join lateral aclexplode(c.relacl) a where c.relnamespace = 'public'::regnamespace and c.relname in ($TABLES) and a.grantee <> 0 and pg_get_userbyid(a.grantee) in ('anon','authenticated')")" 0

echo "== 12. GLOBAL defaults and grant options (database app_global)"
setup_db app_global
DB=app_global SU <<'SQL'
ALTER DEFAULT PRIVILEGES FOR ROLE postgres GRANT SELECT ON TABLES TO anon;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres GRANT USAGE ON SEQUENCES TO authenticated;
GRANT SELECT ON crafttrack_orders TO authenticated WITH GRANT OPTION;
SQL
DB=app_global snapshot > "$WORK/g0.txt"
restore_sql app_global > "$WORK/g_restore.sql"
check "restore SQL keeps the grant option" "$(grep -c 'WITH GRANT OPTION' "$WORK/g_restore.sql")" 1
check "restore SQL includes the global defaults" "$(grep -cE '^ALTER DEFAULT PRIVILEGES FOR ROLE postgres GRANT' "$WORK/g_restore.sql")" 2
if DB=app_global PG -f "$HARDEN"; then ok "migration applies with global defaults present"; else bad "migration failed (global)"; fi
DB=app_global PG -c "CREATE TABLE crafttrack_future_g (id serial PRIMARY KEY)"
check "global SELECT default no longer reaches anon" "$(DB=app_global Q "select has_table_privilege('anon', 'crafttrack_future_g', 'SELECT')")" f
check "global USAGE default no longer reaches authenticated" "$(DB=app_global Q "select has_sequence_privilege('authenticated', 'crafttrack_future_g_id_seq', 'USAGE')")" f
DB=app_global PG -c "DROP TABLE crafttrack_future_g"
if DB=app_global SU -f "$WORK/g_restore.sql" >/dev/null; then ok "generated restore runs (global)"; else bad "generated restore failed (global)"; fi
DB=app_global snapshot > "$WORK/g2.txt"
if diff "$WORK/g0.txt" "$WORK/g2.txt" > "$WORK/diffG.txt"; then ok "exact original restored: global defaults and grant option"; else bad "global restore differs:"; cat "$WORK/diffG.txt"; fi

"$PG_BIN/pg_ctl" -D "$WORK/data" -w stop >/dev/null

echo "== 13. plain PostgreSQL without Supabase roles or _prisma_migrations (as in enquiry-queue-sql.test.sh)"
"$PG_BIN/initdb" -D "$WORK/plain" -U postgres -A trust >/dev/null
"$PG_BIN/pg_ctl" -D "$WORK/plain" -o "-k $SOCK -p $((PORT+1)) -c listen_addresses=''" -l "$WORK/log2" -w start >/dev/null
P2() { "$PG_BIN/psql" -X -q -v ON_ERROR_STOP=1 -h "$SOCK" -p $((PORT+1)) -U postgres -d postgres "$@"; }
plain_ok=1
for m in 20260718182440_init 20261205000000_harden_crafttrack_data_api $LATER_MIGRATIONS; do
  P2 -f "$MIG/$m/migration.sql" || { plain_ok=0; bad "$m failed on plain PostgreSQL"; }
done
[ $plain_ok -eq 1 ] && ok "full migration chain applies on plain PostgreSQL"

echo
echo "RESULT: $PASS passed, $FAILN failed  (PostgreSQL $MAJOR)"
[ $FAILN -eq 0 ]
