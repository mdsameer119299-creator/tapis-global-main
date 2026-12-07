#!/usr/bin/env bash
# apply-hardening-migration.sh   (revision 2 - safety corrections)
#
# Applies 20261205000000_harden_crafttrack_data_api to the PRODUCTION CraftTrack
# Supabase project (tapis-global-crafttrack-dev, ref qgltrhszzqtgmaaglbfz) with
# `prisma migrate deploy`, after hard pre-checks, and verifies the result.
# Run it in a Terminal on the Mac:   bash apply-hardening-migration.sh
#
# SAFETY DESIGN
#  * The production target is PINNED in this file (host, port, user, database).
#    There are no environment-variable overrides for the target, the paths or
#    the password. Stray PG*/DATABASE_URL variables are unset on start.
#  * The password is read from the terminal (/dev/tty) with echo off. It is never
#    printed, never written to a file, never put on a command line; it reaches
#    psql / prisma through their environment only. Saved output is redacted.
#  * Any failed pre-check, failed migration or failed verification STOPS the run.
#    There is NO automatic repair and NO automatic rollback.
#  * This script never commits, pushes, deploys or changes Supabase/Vercel
#    settings, and applies no migration other than the one in the hardening
#    worktree.
#
# Output folder: ~/Downloads/tapis-crafttrack-migration-apply-<date-time>/

set -euo pipefail
umask 077
unset PGPASSWORD PGPASSFILE PGSERVICE PGSERVICEFILE PGHOST PGHOSTADDR PGPORT PGUSER PGDATABASE PGOPTIONS PGSSLMODE PGSSLCERT PGSSLKEY PGSSLROOTCERT PGSSLCRL PGREQUIRESSL PGCHANNELBINDING DATABASE_URL DIRECT_URL SHADOW_DATABASE_URL PWV PWENC

# ===================== PINNED CONFIGURATION (no overrides) =====================
REF="qgltrhszzqtgmaaglbfz"
PIN_HOST="aws-1-ap-south-1.pooler.supabase.com"   # [CFG:HOST]
PIN_PORT="5432"                                    # [CFG:PORT]
PIN_USER="postgres.qgltrhszzqtgmaaglbfz"           # [CFG:USER]
PIN_DB="postgres"                                  # [CFG:DB]
SSLMODE="require"                                  # [CFG:SSL]
EXPECT_PG_MAJOR="17"                               # [CFG:MAJOR]
WT="$HOME/Downloads/tapis-global-main-crafttrack-hardening"            # [CFG:WT]
MAINREPO="$HOME/tapis-global-main"                                      # [CFG:MAINREPO]
BACKUP="$HOME/Downloads/tapis-crafttrack-fresh-backup-20261207-0138"   # [CFG:BACKUP]
OUT_ROOT="$HOME/Downloads"                                              # [CFG:OUTROOT]
PG_DIRS="/opt/homebrew/opt/postgresql@17/bin /usr/local/opt/postgresql@17/bin /opt/homebrew/opt/postgresql@18/bin /usr/local/opt/postgresql@18/bin"   # [CFG:PGDIRS]

MIGRATION="20261205000000_harden_crafttrack_data_api"
INIT="20260718182440_init"
EXPECT_SHA="ac49e040b12d79720802016cf516d20329263356c48f198feecfaf2efb295b8a"
EXPECT_INIT_SHA="9d04ad585bbff5e37cb60217a1fb03efea574499e8d58ebdb922cd7d48031374"
EXPECT_SCHEMA_SHA="bcb83721d0847b3b36c3dfaecad8dfa785acace73e6fd29152fe0452d650816a"
EXPECT_VERIFY_SHA="94c3f89b4504629cd080958e16a6ed970d789417a868793ea070deebff12cbbb"
EXPECT_BRANCH="security/crafttrack-data-api-hardening"
PRISMA_BIN="$MAINREPO/node_modules/.bin/prisma"
STAMP="$(date +%Y%m%d-%H%M%S)"
OUT="$OUT_ROOT/tapis-crafttrack-migration-apply-$STAMP"
TABLES="crafttrack_customers crafttrack_orders crafttrack_journey_templates crafttrack_template_stages crafttrack_journeys crafttrack_journey_stages crafttrack_journey_media crafttrack_journey_messages crafttrack_stage_events crafttrack_notifications crafttrack_admin_users _prisma_migrations"

on_err() { echo "STOP: unexpected error at script line $2 (exit $1). Nothing further was run." >&2; if [ -d "$OUT" ]; then echo "STOP: unexpected error at script line $2 (exit $1)" >> "$OUT/REPORT.txt"; fi; }
trap 'on_err $? $LINENO' ERR
die()  { echo "STOP: $*" >&2; if [ -d "$OUT" ]; then echo "STOP: $*" >> "$OUT/REPORT.txt"; fi; exit "${2:-1}"; }
info() { echo "-- $*"; }
sha()  { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$@"; else shasum -a 256 "$@"; fi; }
filesha() { sha "$1" | awk '{print $1}'; }

# ---------- production fence: the pins above must be exactly the production target ----------
[ "$PIN_PORT" != "6543" ] || die "port 6543 is the transaction pooler. Use the session pooler on 5432."
[ "$PIN_HOST" = "aws-1-ap-south-1.pooler.supabase.com" ] || die "pinned host is not the production session pooler (aws-1-ap-south-1.pooler.supabase.com)."   # [FENCE:HOST]
[ "$PIN_PORT" = "5432" ] || die "pinned port is not 5432."                                                                                   # [FENCE:PORT]
[ "$PIN_USER" = "postgres.qgltrhszzqtgmaaglbfz" ] || die "pinned user is not postgres.qgltrhszzqtgmaaglbfz (the production project)."          # [FENCE:USER]
[ "$PIN_DB" = "postgres" ] || die "pinned database is not postgres."                                                                          # [FENCE:DB]
[ "$SSLMODE" = "require" ] || die "sslmode must be require."                                                                                  # [FENCE:SSL]
( : < /dev/tty ) 2>/dev/null || die "no terminal available: the password must be typed at a hidden prompt in an interactive Terminal."

mkdir "$OUT" 2>/dev/null || die "cannot create $OUT (already exists or not writable)."
: > "$OUT/REPORT.txt"
chmod 700 "$OUT"
FAILS=0
rec()  { echo "$*" | tee -a "$OUT/REPORT.txt"; }
pass() { rec "PASS  $*"; }
fail() { rec "FAIL  $*"; FAILS=$((FAILS+1)); }
rec "CraftTrack hardening migration apply (revision 2) - $(date '+%Y-%m-%d %H:%M:%S %Z')"
rec "Script SHA-256: $(filesha "$0")"
rec "Target: project $REF via $PIN_HOST:$PIN_PORT as $PIN_USER (database $PIN_DB)"

# ---------- tools ----------
PG_BIN=""
for d in $PG_DIRS; do
  if [ -x "$d/psql" ]; then PG_BIN="$d"; break; fi
done
[ -n "$PG_BIN" ] || die "psql not found in the Homebrew postgresql@17/@18 locations."
[ -x "$PRISMA_BIN" ] || die "Prisma binary not found at $PRISMA_BIN (needs node_modules in $MAINREPO)."
PRISMA_VER="$(cd "$WT" && "$PRISMA_BIN" --version 2>&1 | awk '/^prisma +:/{print $3; exit}')" || true
case "${PRISMA_VER:-}" in 6.*) : ;; *) die "Prisma CLI version is '${PRISMA_VER:-unknown}', expected 6.x (schema uses url = env(...))." ;; esac

# ---------- A. local pre-checks (no database yet) ----------
info "A. local pre-checks"
[ -d "$WT/prisma/migrations" ] || die "worktree not found: $WT"
if [ "$(cd "$WT" && git branch --show-current 2>/dev/null)" = "$EXPECT_BRANCH" ]; then pass "worktree branch is $EXPECT_BRANCH"; else die "worktree branch is not $EXPECT_BRANCH."; fi
ACTUAL_DIRS="$(find "$WT/prisma/migrations" -mindepth 1 -maxdepth 1 -type d | sed 's|.*/||' | LC_ALL=C sort | tr '\n' ' ')"
if [ "$ACTUAL_DIRS" = "$INIT $MIGRATION " ]; then pass "migration directory contains exactly: $ACTUAL_DIRS"; else die "migration directory is '$ACTUAL_DIRS', expected exactly '$INIT $MIGRATION '."; fi
if [ "$(filesha "$WT/prisma/migrations/$MIGRATION/migration.sql")" = "$EXPECT_SHA" ]; then pass "hardening migration.sql SHA-256 = $EXPECT_SHA"; else die "hardening migration.sql SHA-256 differs from the reviewed version."; fi
if [ "$(filesha "$WT/prisma/migrations/$INIT/migration.sql")" = "$EXPECT_INIT_SHA" ]; then pass "init migration.sql SHA-256 = $EXPECT_INIT_SHA"; else die "init migration.sql SHA-256 differs from the applied checksum."; fi
[ -f "$WT/prisma/schema.prisma" ] || die "schema.prisma missing."
if [ "$(filesha "$WT/prisma/schema.prisma")" = "$EXPECT_SCHEMA_SHA" ]; then pass "schema.prisma SHA-256 = $EXPECT_SCHEMA_SHA (Prisma $PRISMA_VER)"; else die "schema.prisma SHA-256 differs from the reviewed version."; fi
[ -f "$WT/prisma/manual/crafttrack-hardening-verify.sql" ] || die "crafttrack-hardening-verify.sql missing."
if [ "$(filesha "$WT/prisma/manual/crafttrack-hardening-verify.sql")" = "$EXPECT_VERIFY_SHA" ]; then pass "crafttrack-hardening-verify.sql SHA-256 = $EXPECT_VERIFY_SHA"; else die "crafttrack-hardening-verify.sql SHA-256 differs from the reviewed version (the output parser is written for that exact file)."; fi
if grep -q '^RESULT: PASS' "$BACKUP/backup-verification.txt" 2>/dev/null; then pass "backup report says RESULT: PASS ($BACKUP)"; else die "backup verification report missing or not PASS."; fi
if ( cd "$BACKUP" && if command -v sha256sum >/dev/null 2>&1; then sha256sum -c SHA256SUMS.txt; else shasum -a 256 -c SHA256SUMS.txt; fi ) >/dev/null 2>&1; then pass "backup files match SHA256SUMS.txt"; else die "backup files do not match SHA256SUMS.txt."; fi
[ -s "$BACKUP/live-row-counts-after.txt" ] || die "backup row-count file missing."
rec "worktree status (for the record): $(cd "$WT" && git status --short | wc -l | tr -d ' ') untracked/changed entries, HEAD $(cd "$WT" && git rev-parse --short HEAD)"

# ---------- password: hidden prompt on the terminal, nothing else ----------
printf 'Production database password for %s (input hidden, never stored): ' "$PIN_USER" > /dev/tty
IFS= read -rs PW < /dev/tty
printf '\n' > /dev/tty
[ -n "$PW" ] || die "empty password."
export PWV="$PW"
PWENC="$(printf '%s' "$PW" | perl -ne 's/([^A-Za-z0-9\-._~])/sprintf("%%%02X",ord($1))/ge; print')"
export PWENC
redact() { perl -pe 'BEGIN{$p=$ENV{PWV};$e=$ENV{PWENC}} s/\Q$p\E/***/g if length $p; s/\Q$e\E/***/g if length $e;'; }
DBURL="postgresql://${PIN_USER}:${PWENC}@${PIN_HOST}:${PIN_PORT}/${PIN_DB}?sslmode=${SSLMODE}"
rpsql() { PGPASSWORD="$PW" PGSSLMODE="$SSLMODE" PGCONNECT_TIMEOUT=25 "$PG_BIN/psql" -X -q -w -h "$PIN_HOST" -p "$PIN_PORT" -U "$PIN_USER" -d "$PIN_DB" -v ON_ERROR_STOP=1 "$@"; }
q() {   # one read-only query -> stdout; on failure print the (redacted) error and stop
  local o
  if o="$(rpsql -tA -c "$1" 2>&1)"; then [ -z "$o" ] || printf '%s\n' "$o" | redact
  else printf '%s\n' "$o" | redact >&2; die "query failed (see above)."; fi
}
# prisma, run so the URL never appears on a command line (it is exported inside the subshell only)
prisma_run() { ( cd "$WT" && export DATABASE_URL="$DBURL" CHECKPOINT_DISABLE=1 PRISMA_HIDE_UPDATE_MESSAGE=1 && unset DIRECT_URL SHADOW_DATABASE_URL && "$PRISMA_BIN" "$@" --schema "$WT/prisma/schema.prisma" ) 2>&1 | redact; }

# BEGIN parse_verify_output
# Strict parser for the output of: psql -A -F'|' -f crafttrack-hardening-verify.sql
# $1 = output file, $2 = server major version (>=17: MAINTAIN columns must be 'f'; <17: must be empty).
# Exit 0 only if the output has EXACTLY the seven expected result sections, in order, each with its
# exact column header, a correct "(N rows)" footer, the expected row counts and every value as expected.
# Anything else (missing/extra/reordered section, changed header, blank or stray line, error text,
# wrong row count, unknown/duplicate table, wrong value, truncated output) prints "FAIL <reason>" and exits 1.
parse_verify_output() {
  awk -v maj="$2" '
  function fail(m) { msg = m; failed = 1; exit }
  BEGIN {
    hdr[1] = "table_name|owner|rls_enabled|rls_forced|policies";                       want[1] = 12
    hdr[2] = "object_name|grantee|privilege_type|is_grantable";                          want[2] = 0
    hdr[3] = "table_name|anon_select|anon_other|anon_maintain|authenticated_select|authenticated_other|authenticated_maintain|postgres_crud|postgres_owns"; want[3] = 12
    hdr[4] = "scope|object_type|grantee|privilege_type";                                 want[4] = 0
    hdr[5] = "sequence_name";                                                            want[5] = 0
    hdr[6] = "tablename|policyname|roles";                                               want[6] = 0
    hdr[7] = "for_role|scope|object_type|acl";                                           want[7] = -1
    nt = split("crafttrack_customers crafttrack_orders crafttrack_journey_templates crafttrack_template_stages crafttrack_journeys crafttrack_journey_stages crafttrack_journey_media crafttrack_journey_messages crafttrack_stage_events crafttrack_notifications crafttrack_admin_users _prisma_migrations", tn, " ")
    for (i = 1; i <= nt; i++) known[tn[i]] = 1
    mx = (maj + 0 >= 17) ? "f" : ""
    sec = 1; st = "S"; n = 0; failed = 0
  }
  {
    if (st == "S" || st == "G") {
      if (st == "G" && $0 == "") next
      if (sec > 7) fail("unexpected text after section 7: [" $0 "]")
      if ($0 != hdr[sec]) fail("section " sec " header mismatch: got [" $0 "]")
      st = "R"; n = 0; next
    }
    if ($0 ~ /^\([0-9]+ rows?\)$/) {
      m = $0; gsub(/[^0-9]/, "", m)
      if (m + 0 != n) fail("section " sec " footer says " m " rows but " n " data rows were present")
      expfoot = (n == 1) ? "(1 row)" : "(" n " rows)"
      if ($0 != expfoot) fail("section " sec " footer is [" $0 "], expected exactly [" expfoot "]")
      if (want[sec] >= 0 && n != want[sec]) fail("section " sec " has " n " rows, expected " want[sec])
      cnt[sec] = n; sec++; st = "G"; next
    }
    if ($0 == "") fail("blank line inside section " sec)
    if ($0 ~ /^(ERROR|FATAL|psql:|WARNING|NOTICE|HINT|DETAIL|LINE )/) fail("error/notice text inside section " sec ": [" $0 "]")
    n++
    if (sec == 1) {
      if (split($0, f, "|") != 5) fail("section 1 row " n " does not have 5 fields: [" $0 "]")
      if (!(f[1] in known)) fail("section 1: unknown table [" f[1] "]")
      if (f[1] in seen1) fail("section 1: duplicate table [" f[1] "]")
      seen1[f[1]] = 1
      if (f[2] != "postgres") fail("section 1: " f[1] " owner is [" f[2] "], expected postgres")
      if (f[3] != "t") fail("section 1: RLS not enabled on " f[1])
      if (f[4] != "f") fail("section 1: RLS is FORCED on " f[1] " (the migration must not force it)")
      if (f[5] != "0") fail("section 1: " f[1] " has " f[5] " policies, expected 0")
    } else if (sec == 3) {
      if (split($0, f, "|") != 9) fail("section 3 row " n " does not have 9 fields: [" $0 "]")
      if (!(f[1] in known)) fail("section 3: unknown table [" f[1] "]")
      if (f[1] in seen3) fail("section 3: duplicate table [" f[1] "]")
      seen3[f[1]] = 1
      if (f[2] != "f" || f[3] != "f" || f[5] != "f" || f[6] != "f") fail("section 3: anon/authenticated still hold a privilege on " f[1])
      if (f[4] != mx || f[7] != mx) fail("section 3: MAINTAIN columns for " f[1] " are [" f[4] "][" f[7] "], expected [" mx "]")
      if (f[8] != "t") fail("section 3: postgres lacks SELECT/INSERT/UPDATE/DELETE on " f[1])
      if (f[9] != "t") fail("section 3: postgres does not own " f[1])
    } else if (sec == 7) {
      if (split($0, f, "|") < 4) fail("section 7 row " n " has fewer than 4 fields: [" $0 "]")
    } else {
      fail("section " sec " should have no rows but has: [" $0 "]")
    }
  }
  END {
    if (!failed && !(sec == 8 && st == "G")) { failed = 1; msg = "output incomplete or truncated: only " (sec - 1) " of 7 sections were complete" }
    if (failed) { print "FAIL " msg; exit 1 }
    print "OK sections=7 s1=" cnt[1] " s2=" cnt[2] " s3=" cnt[3] " s4=" cnt[4] " s5=" cnt[5] " s6=" cnt[6] " s7=" cnt[7]
  }' "$1"
}
# END parse_verify_output

# ---------- B. identity ----------
info "B. live identity"
IDENT="$(rpsql -tA -F'|' -c "select current_user, current_setting('server_version_num'), current_database(), pg_is_in_recovery()" 2>&1 | redact)" || die "cannot connect: $IDENT"
IFS='|' read -r I_USER I_VER I_DB I_REC <<EOF
$IDENT
EOF
rec "connected: user=$I_USER server_version_num=$I_VER database=$I_DB in_recovery=$I_REC"
if [ "$I_USER" = "postgres" ] && [ "$I_DB" = "$PIN_DB" ] && [ "$I_REC" = "f" ]; then :; else die "unexpected identity ($IDENT)."; fi
case "$I_VER" in *[!0-9]*|"") die "unexpected server_version_num '$I_VER'." ;; esac
[ "${I_VER%????}" = "$EXPECT_PG_MAJOR" ] || die "server_version_num $I_VER is not PostgreSQL $EXPECT_PG_MAJOR.x."
pass "session pooler, port $PIN_PORT, project $REF, PostgreSQL server_version_num $I_VER"

# ---------- C. live row counts vs backup ----------
info "C. row counts vs 01:38 backup"
SQLC=""; for t in $TABLES; do SQLC="${SQLC}${SQLC:+ union all }select '$t|'||count(*) from public.\"$t\""; done
q "$SQLC" | LC_ALL=C sort > "$OUT/live-row-counts-before-apply.txt" || die "row count query failed."
LC_ALL=C sort "$BACKUP/live-row-counts-after.txt" > "$OUT/backup-row-counts.sorted.txt"
if diff "$OUT/backup-row-counts.sorted.txt" "$OUT/live-row-counts-before-apply.txt" > "$OUT/row-count-diff.txt"; then
  pass "all $(wc -l < "$OUT/live-row-counts-before-apply.txt" | tr -d ' ') live row counts equal the verified backup"
else
  rec "Row counts differ from the backup (< backup, > live):"; tee -a "$OUT/REPORT.txt" < "$OUT/row-count-diff.txt"
  die "live row counts differ from the backup. NOT applying. Decide whether to take a new backup." 3
fi

# ---------- D. migration history, pending state, and the privilege baseline ----------
info "D. migration history and privilege baseline"
q "select migration_name||'|'||checksum||'|'||(finished_at is not null)::text||'|'||(rolled_back_at is not null)::text from public._prisma_migrations order by started_at, migration_name" > "$OUT/history-before.txt" || die "history query failed."
if [ "$(cat "$OUT/history-before.txt")" = "$INIT|$EXPECT_INIT_SHA|true|false" ]; then pass "history = exactly the completed init migration (checksum matches)"; else cat "$OUT/history-before.txt"; die "migration history is not exactly the completed init migration." 4; fi
RLS_BEFORE="$(q "select count(*) from pg_class where relnamespace='public'::regnamespace and relkind='r' and relrowsecurity")"
if [ "$RLS_BEFORE" = "0" ]; then pass "pre-state: RLS enabled on 0 public tables (hardening not applied)"; else die "pre-state: $RLS_BEFORE tables already have RLS; hardening may be partly applied." 4; fi
trap - ERR; set +e
prisma_run migrate status > "$OUT/migrate-status-before.txt"
set -e; trap 'on_err $? $LINENO' ERR
if grep -qi "have not yet been applied" "$OUT/migrate-status-before.txt" && grep -q "$MIGRATION" "$OUT/migrate-status-before.txt" && ! grep -qi "up to date" "$OUT/migrate-status-before.txt"; then
  pass "prisma migrate status: $MIGRATION is pending"
else cat "$OUT/migrate-status-before.txt"; die "prisma migrate status does not show $MIGRATION as the pending migration." 4; fi

TLIST=""; for t in $TABLES; do TLIST="${TLIST}${TLIST:+,}'$t'"; done
INSCOPE="(c.relname = any (array[$TLIST]) or (c.relkind = 'S' and exists (select 1 from pg_depend d join pg_class t on t.oid = d.refobjid where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype in ('a','i') and t.relname = any (array[$TLIST]))))"
# grants to PUBLIC written directly on the 12 tables or their sequences (the migration does NOT remove these)
PUB_SQL="select c.relname||'|'||c.relkind::text||'|'||a.privilege_type from pg_class c cross join lateral aclexplode(c.relacl) a where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','S') and $INSCOPE and a.grantee = 0"
# default privileges: every grantee entry of every default ACL, flagged when it is IN SCOPE of this hardening:
#   role postgres (the role Prisma creates tables as), TABLES or SEQUENCES, GLOBAL or schema public.
# Function defaults, other schemas (storage, ...) and other roles (supabase_admin, ...) are out of scope.
DEFQ_BASE="select pg_get_userbyid(d.defaclrole) as r, d.defaclnamespace as ns, d.defaclobjtype::text as t, g, a.privilege_type as p, a.is_grantable as ig, (pg_get_userbyid(d.defaclrole) = 'postgres' and d.defaclobjtype in ('r','S') and (d.defaclnamespace = 0 or d.defaclnamespace = 'public'::regnamespace)) as in_scope from pg_default_acl d cross join lateral aclexplode(d.defaclacl) a cross join lateral (select case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end as g) x"
RISK_SQL="select r||'|'||(case when ns = 0 then 'GLOBAL' else ns::regnamespace::text end)||'|'||t||'|'||g||'|'||p from ($DEFQ_BASE) z where in_scope and g in ('PUBLIC','anon','authenticated')"
RISK_PUBLIC_SQL="select r||'|'||(case when ns = 0 then 'GLOBAL' else ns::regnamespace::text end)||'|'||t||'|'||g||'|'||p from ($DEFQ_BASE) z where in_scope and g = 'PUBLIC'"
OOS_SQL="select r||'|'||(case when ns = 0 then 'GLOBAL' else ns::regnamespace::text end)||'|'||t||'|'||g||'|'||p||'|'||ig::text from ($DEFQ_BASE) z where not in_scope and g in ('PUBLIC','anon','authenticated')"
PUB_BEFORE="$(q "$PUB_SQL")"
if [ -z "$PUB_BEFORE" ]; then pass "pre-state: no grants to PUBLIC on the 12 tables or their sequences"; else rec "$PUB_BEFORE"; die "pre-state: PUBLIC holds privileges on CraftTrack objects; the migration does not revoke PUBLIC. NOT applying." 4; fi
RISKP_BEFORE="$(q "$RISK_PUBLIC_SQL")"
if [ -z "$RISKP_BEFORE" ]; then pass "pre-state: no default privileges grant tables/sequences to PUBLIC (global or schema public)"; else rec "$RISKP_BEFORE"; die "pre-state: postgres default privileges grant to PUBLIC; the migration does not revoke PUBLIC. NOT applying." 4; fi
q "$RISK_SQL" | LC_ALL=C sort > "$OUT/default-privs-in-scope-before.txt"
rec "pre-state: $(wc -l < "$OUT/default-privs-in-scope-before.txt" | tr -d ' ') in-scope default-privilege entries for PUBLIC/anon/authenticated (expected > 0; these are what the migration removes)"
q "$OOS_SQL" | LC_ALL=C sort > "$OUT/default-privs-out-of-scope-before.txt"
rec "pre-state: $(wc -l < "$OUT/default-privs-out-of-scope-before.txt" | tr -d ' ') out-of-scope default-privilege entries for PUBLIC/anon/authenticated (must be identical after; includes function defaults, storage schema, other roles)"

ACLQ="select * from (
 select 'rel|'||c.relname||'|'||g||'|'||a.privilege_type||'|'||a.is_grantable::text as l, g from pg_class c cross join lateral aclexplode(c.relacl) a cross join lateral (select case when a.grantee=0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end as g) x where c.relnamespace='public'::regnamespace and c.relkind in ('r','p','v','m','f','S')
 union all
 select 'col|'||c.relname||'.'||t.attname||'|'||g||'|'||a.privilege_type||'|'||a.is_grantable::text, g from pg_attribute t join pg_class c on c.oid=t.attrelid cross join lateral aclexplode(t.attacl) a cross join lateral (select case when a.grantee=0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end as g) x where c.relnamespace='public'::regnamespace and t.attacl is not null
 union all
 select 'def|'||pg_get_userbyid(d.defaclrole)||'|'||d.defaclnamespace::text||'|'||d.defaclobjtype::text||'|'||g||'|'||a.privilege_type||'|'||a.is_grantable::text, g from pg_default_acl d cross join lateral aclexplode(d.defaclacl) a cross join lateral (select case when a.grantee=0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end as g) x
) s where g not in ('anon','authenticated','PUBLIC')"
q "select l from ($ACLQ) z" | LC_ALL=C sort > "$OUT/acl-other-roles-before.txt" || die "ACL snapshot failed."
rec "snapshot of every privilege held by roles other than anon/authenticated/PUBLIC (postgres, service_role, ...): $(wc -l < "$OUT/acl-other-roles-before.txt" | tr -d ' ') entries"

# ---------- E. APPLY ----------
info "E. prisma migrate deploy  (applying to PRODUCTION)"
trap - ERR; set +e
prisma_run migrate deploy | tee "$OUT/prisma-migrate-deploy.txt"
DEPLOY_RC="${PIPESTATUS[0]}"
set -e; trap 'on_err $? $LINENO' ERR
rec "prisma migrate deploy exit code: $DEPLOY_RC"
if [ "$DEPLOY_RC" != "0" ]; then
  rec "MIGRATION FAILED. No repair and no rollback attempted. Read-only state after the failure:"
  { echo "history:"; q "select migration_name||'|'||(finished_at is not null)::text||'|'||(rolled_back_at is not null)::text||'|'||coalesce(left(logs,200),'') from public._prisma_migrations order by started_at"; echo "tables with RLS: $(q "select count(*) from pg_class where relnamespace='public'::regnamespace and relkind='r' and relrowsecurity")"; } 2>&1 | tee -a "$OUT/REPORT.txt"
  die "prisma migrate deploy failed (exit $DEPLOY_RC). Waiting for your instructions." 5
fi
pass "prisma migrate deploy exited 0"

# ---------- F. verification ----------
info "F. verification"
trap - ERR; set +e
prisma_run migrate status > "$OUT/migrate-status-after.txt"
ST_RC="${PIPESTATUS[0]}"
set -e; trap 'on_err $? $LINENO' ERR
if [ "$ST_RC" = "0" ] && ! grep -qi "have not yet been applied" "$OUT/migrate-status-after.txt"; then pass "prisma migrate status: exit 0, no pending migrations"; else fail "prisma migrate status exit $ST_RC / pending migrations remain"; fi

q "select migration_name||'|'||checksum||'|'||(finished_at is not null)::text||'|'||(rolled_back_at is not null)::text||'|'||applied_steps_count::text from public._prisma_migrations order by started_at, migration_name" > "$OUT/history-after.txt"
EXPECT_HIST="$INIT|$EXPECT_INIT_SHA|true|false|1
$MIGRATION|$EXPECT_SHA|true|false|1"
if [ "$(cat "$OUT/history-after.txt")" = "$EXPECT_HIST" ]; then pass "history = init + hardening, both finished, none rolled back, checksums match"; else fail "migration history differs from expectation:"; tee -a "$OUT/REPORT.txt" < "$OUT/history-after.txt"; fi

# the saved verification SQL: stdout and stderr kept apart; psql must exit 0 and print nothing on stderr
trap - ERR; set +e
rpsql -A -F'|' -f "$WT/prisma/manual/crafttrack-hardening-verify.sql" > "$OUT/verify-sql-output.txt" 2> "$OUT/verify-sql-stderr.txt"
VRC=$?
set -e; trap 'on_err $? $LINENO' ERR
redact < "$OUT/verify-sql-output.txt" > "$OUT/verify-sql-output.red" && mv "$OUT/verify-sql-output.red" "$OUT/verify-sql-output.txt"
redact < "$OUT/verify-sql-stderr.txt" > "$OUT/verify-sql-stderr.red" && mv "$OUT/verify-sql-stderr.red" "$OUT/verify-sql-stderr.txt"
if [ "$VRC" = "0" ] && [ ! -s "$OUT/verify-sql-stderr.txt" ] && [ -s "$OUT/verify-sql-output.txt" ]; then
  PARSE="$(parse_verify_output "$OUT/verify-sql-output.txt" "${I_VER%????}" || true)"
  case "$PARSE" in
    "OK sections=7 "*) pass "crafttrack-hardening-verify.sql: all 7 sections present with exact headers and expected values ($PARSE)"
       pass "verify #1: 12 tables, owner postgres, RLS enabled, not forced, 0 policies each"
       pass "verify #2: 0 rows - no anon/authenticated privilege entries on the 12 tables or sequences"
       pass "verify #3: anon/authenticated have NO privilege on any of the 12 tables; postgres owns them and keeps full CRUD"
       pass "verify #4: 0 rows - no default privileges for anon/authenticated (postgres, GLOBAL or schema public)"
       pass "verify #5: 0 rows - no sequence usable by anon/authenticated"
       pass "verify #6: 0 rows - no policies on the 12 tables" ;;
    *) fail "verification SQL output rejected by the strict parser: ${PARSE:-no parser output}" ;;
  esac
else
  fail "verification SQL did not run cleanly (psql exit $VRC; stderr: $(head -c 300 "$OUT/verify-sql-stderr.txt" | tr '\n' ' '); stdout bytes: $(wc -c < "$OUT/verify-sql-output.txt" | tr -d ' '))"
fi

RLS12="$(q "select count(*) from pg_class where relnamespace='public'::regnamespace and relkind='r' and relrowsecurity")"; TBL12="$(q "select count(*) from pg_class where relnamespace='public'::regnamespace and relkind='r'")"
if [ "$RLS12" = "12" ] && [ "$TBL12" = "12" ]; then pass "RLS enabled on $RLS12 of $TBL12 public tables"; else fail "RLS enabled on $RLS12 of $TBL12 public tables"; fi
POL="$(q "select count(*) from pg_policies where schemaname='public'")"; if [ "$POL" = "0" ]; then pass "policies in schema public: 0"; else fail "policies in schema public: $POL"; fi
PRIVQ="select count(*) from pg_class c cross join (values ('anon'),('authenticated')) r(rol) where c.relnamespace='public'::regnamespace and c.relkind in ('r','p','v','m','f') and (has_table_privilege(r.rol,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')"
if [ "$I_VER" -ge 170000 ]; then PRIVQ="$PRIVQ or has_table_privilege(r.rol,c.oid,'MAINTAIN')"; fi
PRIVN="$(q "$PRIVQ)")"; if [ "$PRIVN" = "0" ]; then pass "anon/authenticated table privileges (any kind, incl. inherited from PUBLIC) across all public relations: 0"; else fail "anon/authenticated still hold privileges on $PRIVN relation/role pairs"; fi
COLN="$(q "select count(*) from pg_attribute a join pg_class c on c.oid=a.attrelid where c.relnamespace='public'::regnamespace and a.attacl is not null and a.attnum>0 and not a.attisdropped")"; if [ "$COLN" = "0" ]; then pass "column-level privilege rows: 0"; else fail "column-level privilege rows: $COLN"; fi
PUB_AFTER="$(q "$PUB_SQL")"; if [ -z "$PUB_AFTER" ]; then pass "no grants to PUBLIC on the 12 tables or their sequences"; else fail "PUBLIC holds privileges on CraftTrack objects: $(echo "$PUB_AFTER" | tr '\n' ' ')"; fi
RISK_AFTER="$(q "$RISK_SQL")"; if [ -z "$RISK_AFTER" ]; then pass "default privileges (role postgres, tables+sequences, GLOBAL and schema public): no entry for PUBLIC, anon or authenticated"; else fail "default privileges still grant to PUBLIC/anon/authenticated: $(echo "$RISK_AFTER" | tr '\n' ' ')"; fi
q "$OOS_SQL" | LC_ALL=C sort > "$OUT/default-privs-out-of-scope-after.txt"
if diff "$OUT/default-privs-out-of-scope-before.txt" "$OUT/default-privs-out-of-scope-after.txt" > "$OUT/default-privs-out-of-scope.diff"; then pass "out-of-scope default privileges (functions, other schemas, other roles) unchanged ($(wc -l < "$OUT/default-privs-out-of-scope-after.txt" | tr -d ' ') entries identical)"; else fail "out-of-scope default privileges changed:"; tee -a "$OUT/REPORT.txt" < "$OUT/default-privs-out-of-scope.diff"; fi
q "select l from ($ACLQ) z" | LC_ALL=C sort > "$OUT/acl-other-roles-after.txt"
if diff "$OUT/acl-other-roles-before.txt" "$OUT/acl-other-roles-after.txt" > "$OUT/acl-other-roles.diff"; then pass "postgres, service_role and all other non-API roles: privileges unchanged ($(wc -l < "$OUT/acl-other-roles-after.txt" | tr -d ' ') entries identical before/after)"; else fail "privileges of other roles changed:"; tee -a "$OUT/REPORT.txt" < "$OUT/acl-other-roles.diff"; fi
q "$SQLC" | LC_ALL=C sort > "$OUT/live-row-counts-after-apply.txt"
awk -F'|' 'BEGIN{OFS="|"} $1=="_prisma_migrations"{$2=$2+1} {print}' "$OUT/backup-row-counts.sorted.txt" | LC_ALL=C sort > "$OUT/expected-row-counts-after.txt"
if diff "$OUT/expected-row-counts-after.txt" "$OUT/live-row-counts-after-apply.txt" > "$OUT/row-count-diff-after.txt"; then pass "postgres reads all 12 tables (RLS does not block the owner); the 11 CraftTrack row counts are unchanged and _prisma_migrations = backup + 1 (the new history row)"; else fail "row counts after apply differ from expectation (< expected, > live):"; tee -a "$OUT/REPORT.txt" < "$OUT/row-count-diff-after.txt"; fi

# ---------- report ----------
rec ""
if [ "$FAILS" = "0" ]; then rec "OVERALL: PASS - migration applied and all verifications matched expectations."; else rec "OVERALL: FAIL - $FAILS verification(s) did not match. NO repair or rollback was attempted. Waiting for instructions."; fi
( cd "$OUT" && sha $(ls | grep -v '^SHA256SUMS.txt$') > SHA256SUMS.txt )
echo; echo "Report folder: $OUT"
if [ "$FAILS" = "0" ]; then exit 0; else exit 1; fi
