#!/usr/bin/env bash
# Sample Tracking migration test on a THROWAWAY local PostgreSQL cluster.
# - creates a cluster in a temp dir, unix socket only (listen_addresses=''), never TCP
# - clears every PG*/DATABASE_URL variable, never reads .env, installs/downloads nothing
# - applies ALL repo migrations in order to an empty database, with synthetic data only
# - cannot reach Staging or Production; the cluster is deleted on exit
# Usage: bash scripts/crafttrack-sample-tracking-pg.test.sh      (PG_BIN=/usr/lib/postgresql/16/bin by default)
set -u
for v in PGHOST PGHOSTADDR PGPORT PGUSER PGPASSWORD PGPASSFILE PGDATABASE PGSERVICE PGSERVICEFILE PGOPTIONS PGSSLMODE DATABASE_URL DIRECT_URL; do unset "$v"; done
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PG_BIN="${PG_BIN:-$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -1)}"
[ -x "$PG_BIN/initdb" ] || { echo "SKIP: no PostgreSQL server binaries (set PG_BIN)"; exit 0; }

# initdb refuses to run as root; hop to the 'postgres' OS user when needed.
RUN=""
if [ "$(id -u)" = 0 ]; then RUN="runuser -u postgres --"; fi
TMP="$(mktemp -d /tmp/ct-sample-pg.XXXXXX)"; chmod 755 "$TMP"
[ -n "$RUN" ] && chown postgres "$TMP"
DATA="$TMP/data"; SOCK="$TMP/sock"; mkdir -p "$SOCK"; [ -n "$RUN" ] && chown postgres "$SOCK"
cleanup() { $RUN "$PG_BIN/pg_ctl" -D "$DATA" -m immediate stop >/dev/null 2>&1; rm -rf "$TMP"; }
trap cleanup EXIT

$RUN "$PG_BIN/initdb" -D "$DATA" -U postgres --auth=trust >/dev/null 2>&1 || { echo "FAIL: initdb"; exit 1; }
$RUN "$PG_BIN/pg_ctl" -D "$DATA" -o "-c listen_addresses='' -c unix_socket_directories='$SOCK' -c max_connections=100" -w -l "$TMP/log" start >/dev/null 2>&1 || { echo "FAIL: start"; cat "$TMP/log"; exit 1; }

PSQL=("$PG_BIN/psql" -h "$SOCK" -U postgres -X -q -v ON_ERROR_STOP=1 -At)
q()  { "${PSQL[@]}" -d t "$@"; }
PASS=0; FAILN=0
ok()  { PASS=$((PASS+1)); echo "ok   - $1"; }
bad() { FAILN=$((FAILN+1)); echo "FAIL - $1  ${2:-}"; }
eq()  { [ "$2" = "$3" ] && ok "$1" || bad "$1" "(expected [$3] got [$2])"; }
# expect_err NAME PATTERN SQL : SQL must fail and the error must match PATTERN
expect_err() { local out; out="$(q -c "$3" 2>&1)"; local rc=$?; if [ $rc -ne 0 ] && echo "$out" | grep -qiE "$2"; then ok "$1"; else bad "$1" "(rc=$rc: ${out:0:160})"; fi; }

"${PSQL[@]}" -d postgres -c "CREATE DATABASE t" >/dev/null
# Supabase-style roles so the REVOKE branches really execute.
"${PSQL[@]}" -d t -c "CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;" >/dev/null
# Supabase grants new tables to these roles by default; reproduce that so the migration must undo it.
"${PSQL[@]}" -d t -c "ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;" >/dev/null

# ── apply all migrations in order ───────────────────────────────────────────
OLD=()
for d in $(ls "$ROOT/prisma/migrations" | grep -E '^[0-9]{14}_' | sort); do
  [ "$d" = "20261212120000_crafttrack_sample_tracking" ] && break
  OLD+=("$d")
  "${PSQL[@]}" -d t -f "$ROOT/prisma/migrations/$d/migration.sql" >/dev/null 2>"$TMP/err" && ok "migration $d applies" || { bad "migration $d applies" "$(head -c 200 "$TMP/err")"; exit 1; }
done

# synthetic production-tracking data, to prove the sample migration leaves it alone
q -c "INSERT INTO crafttrack_customers (id,name,email,\"createdAt\") VALUES ('c1','Cust One','one@example.test',now()),('c2','Cust Two','two@example.test',now());" >/dev/null
COUNTS_SQL="SELECT (SELECT count(*) FROM crafttrack_customers)||','||(SELECT count(*) FROM crafttrack_orders)||','||(SELECT count(*) FROM crafttrack_journeys)||','||(SELECT count(*) FROM crafttrack_journey_stages)||','||(SELECT count(*) FROM crafttrack_notifications)||','||(SELECT count(*) FROM crafttrack_production_updates)||','||(SELECT count(*) FROM crafttrack_admin_users)"
SCHEMA_SQL="SELECT md5(string_agg(table_name||'.'||column_name||':'||data_type||':'||is_nullable, ',' ORDER BY table_name, ordinal_position)) FROM information_schema.columns WHERE table_schema='public' AND table_name NOT LIKE 'crafttrack_sample_%'"
BEFORE_COUNTS="$(q -c "$COUNTS_SQL")"; BEFORE_SCHEMA="$(q -c "$SCHEMA_SQL")"

# ── preflight (before) ──────────────────────────────────────────────────────
"${PSQL[@]}" -d t -f "$ROOT/prisma/manual/crafttrack-sample-tracking-preflight.sql" >/dev/null 2>"$TMP/err" && ok "preflight script runs (read-only) before migration" || bad "preflight script runs" "$(head -c 200 "$TMP/err")"

# ── apply the new migration ─────────────────────────────────────────────────
"${PSQL[@]}" -d t -f "$ROOT/prisma/migrations/20261212120000_crafttrack_sample_tracking/migration.sql" >/dev/null 2>"$TMP/err" && ok "sample tracking migration applies" || { bad "sample tracking migration applies" "$(head -c 300 "$TMP/err")"; exit 1; }
eq "production tracking row counts unchanged" "$(q -c "$COUNTS_SQL")" "$BEFORE_COUNTS"
eq "production tracking table/column definitions unchanged" "$(q -c "$SCHEMA_SQL")" "$BEFORE_SCHEMA"
eq "10 sample tables created" "$(q -c "SELECT count(*) FROM pg_tables WHERE schemaname='public' AND tablename LIKE 'crafttrack_sample_%'")" "10"
eq "7 sample enums created" "$(q -c "SELECT count(*) FROM pg_type WHERE typtype='e' AND typname LIKE 'Sample%'")" "7"
eq "decision enum is exactly APPROVED,NOT_APPROVED" "$(q -c "SELECT string_agg(enumlabel,',' ORDER BY enumsortorder) FROM pg_enum e JOIN pg_type t ON t.oid=e.enumtypid WHERE t.typname='SampleEvaluationDecision'")" "APPROVED,NOT_APPROVED"
eq "no enum label anywhere mentions revision" "$(q -c "SELECT count(*) FROM pg_enum e JOIN pg_type t ON t.oid=e.enumtypid WHERE t.typname LIKE 'Sample%' AND enumlabel ~* 'revis'")" "0"

# ── hardening ───────────────────────────────────────────────────────────────
eq "RLS enabled on all 10, none forced, zero policies" "$(q -c "SELECT count(*) FILTER (WHERE relrowsecurity AND NOT relforcerowsecurity)||'/'||(SELECT count(*) FROM pg_policies WHERE tablename LIKE 'crafttrack_sample_%') FROM pg_class WHERE relkind='r' AND relname LIKE 'crafttrack_sample_%'")" "10/0"
eq "no ACL entry for PUBLIC/anon/authenticated on any sample table" "$(q -c "SELECT count(*) FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a WHERE c.relname LIKE 'crafttrack_sample_%' AND (a.grantee=0 OR pg_get_userbyid(a.grantee) IN ('anon','authenticated'))")" "0"
eq "anon/authenticated have no privilege (has_table_privilege)" "$(q -c "SELECT count(*) FROM pg_class c WHERE c.relname LIKE 'crafttrack_sample_%' AND c.relkind='r' AND (has_table_privilege('anon',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR has_table_privilege('authenticated',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'))")" "0"
eq "postgres (the Prisma role) keeps full CRUD on all 10" "$(q -c "SELECT count(*) FROM pg_class c WHERE c.relname LIKE 'crafttrack_sample_%' AND c.relkind='r' AND has_table_privilege('postgres',c.oid,'SELECT') AND has_table_privilege('postgres',c.oid,'INSERT') AND has_table_privilege('postgres',c.oid,'UPDATE') AND has_table_privilege('postgres',c.oid,'DELETE')")" "10"
expect_err "anon cannot read sample orders" "permission denied" "SET ROLE anon; SELECT * FROM crafttrack_sample_orders;"
expect_err "authenticated cannot read evaluations" "permission denied" "SET ROLE authenticated; SELECT * FROM crafttrack_sample_evaluations;"
expect_err "anon cannot insert a sample order" "permission denied" "SET ROLE anon; INSERT INTO crafttrack_sample_orders (id) VALUES ('x');"

"${PSQL[@]}" -d t -f "$ROOT/prisma/manual/crafttrack-sample-tracking-verify.sql" >/dev/null 2>"$TMP/err" && ok "verify script runs (read-only) after migration" || bad "verify script runs" "$(head -c 200 "$TMP/err")"

# ── constraints ─────────────────────────────────────────────────────────────
ins_sample() { echo "INSERT INTO crafttrack_sample_orders (id,\"sampleNumber\",\"customerId\",\"productName\",\"updatedAt\") VALUES ('$1','$2','${3:-c1}','Rug',now());"; }
q -c "$(ins_sample s1 TGI-SMP-2026-0001)" >/dev/null && ok "valid TGI-SMP-2026-0001 accepted"
q -c "$(ins_sample s2 TGI-SMP-2026-12345)" >/dev/null && ok "5-digit sequence accepted (no cap at 9999)"
expect_err "duplicate sample number rejected (UNIQUE)" "duplicate key|unique" "$(ins_sample s3 TGI-SMP-2026-0001)"
for bad_no in 'SMP-2026-0001' 'TGI-2026-0001' 'TGI-SMP-26-0001' 'TGI-SMP-2026-001' 'tgi-smp-2026-0001' 'TGI-SMP-2026-0001 '; do
  expect_err "format CHECK rejects [$bad_no]" "check constraint" "$(ins_sample sx "$bad_no")"
done
expect_err "quantity must be >= 1" "check constraint" "UPDATE crafttrack_sample_orders SET quantity=0 WHERE id='s1';"
expect_err "unknown customer rejected (FK)" "foreign key" "$(ins_sample s4 TGI-SMP-2026-0004 nobody)"
expect_err "customer with samples cannot be deleted (RESTRICT)" "foreign key|violates" "DELETE FROM crafttrack_customers WHERE id='c1';"
eq "customer still exists after the blocked delete" "$(q -c "SELECT count(*) FROM crafttrack_customers WHERE id='c1'")" "1"

q -c "INSERT INTO crafttrack_sample_stages (id,\"sampleOrderId\",stage,sequence) VALUES ('st1','s1','ORDER_RECEIVED',1);" >/dev/null
expect_err "one row per stage per sample (UNIQUE)" "duplicate key|unique" "INSERT INTO crafttrack_sample_stages (id,\"sampleOrderId\",stage,sequence) VALUES ('st2','s1','ORDER_RECEIVED',1);"
expect_err "stage sequence limited to 1..6" "check constraint" "INSERT INTO crafttrack_sample_stages (id,\"sampleOrderId\",stage,sequence) VALUES ('st3','s1','PREPARATION',7);"

QC="INSERT INTO crafttrack_sample_quality_checks (id,\"sampleOrderId\",result,\"dimensionsOk\",\"colourOk\",\"finishOk\",\"packagingOk\",\"checkedBy\")"
expect_err "PASS with a failed check is rejected" "check constraint" "$QC VALUES ('q1','s1','PASS',true,false,true,true,'a');"
q -c "$QC VALUES ('q2','s1','PASS',true,true,true,true,'a');" >/dev/null && ok "PASS with all four checks accepted"
q -c "$QC VALUES ('q3','s1','FAIL',true,false,true,true,'a');" >/dev/null && ok "FAIL with a failed check accepted"

DSP="INSERT INTO crafttrack_sample_dispatches (id,\"sampleOrderId\",\"courierName\",\"trackingNumber\",\"dispatchedAt\",\"recordedBy\",\"updatedAt\")"
expect_err "blank courier rejected" "check constraint" "$DSP VALUES ('d1','s1','   ','T1',now(),'a',now());"
expect_err "blank tracking number rejected" "check constraint" "$DSP VALUES ('d2','s1','DHL','  ',now(),'a',now());"
q -c "$DSP VALUES ('d3','s1','DHL','T1',now(),'a',now());" >/dev/null && ok "valid dispatch accepted"
expect_err "only one dispatch per sample" "duplicate key|unique" "$DSP VALUES ('d4','s1','UPS','T2',now(),'a',now());"

EV="INSERT INTO crafttrack_sample_evaluations (id,\"sampleOrderId\",decision,rating,feedback,\"submittedByCustomerId\")"
expect_err "decision REVISION is not an enum value" "invalid input value for enum" "$EV VALUES ('e1','s1','REVISION',3,NULL,'c1');"
expect_err "rating 0 rejected" "check constraint" "$EV VALUES ('e2','s1','APPROVED',0,NULL,'c1');"
expect_err "rating 6 rejected" "check constraint" "$EV VALUES ('e3','s1','APPROVED',6,NULL,'c1');"
expect_err "feedback over 2000 chars rejected" "check constraint" "$EV VALUES ('e4','s1','APPROVED',3,repeat('x',2001),'c1');"
q -c "$EV VALUES ('e5','s1','NOT_APPROVED',NULL,NULL,'c1');" >/dev/null && ok "rating and feedback are optional (NULL accepted)"
expect_err "one evaluation per sample (submit once)" "duplicate key|unique" "$EV VALUES ('e6','s1','APPROVED',5,'again','c1');"

q -c "INSERT INTO crafttrack_sample_updates (id,\"sampleOrderId\",stage,title,body,\"updatedAt\") VALUES ('u1','s1','PREPARATION','t','b',now());" >/dev/null
NT="INSERT INTO crafttrack_sample_notifications (id,\"sampleOrderId\",\"updateId\",type,\"recipientEmail\",subject,\"idempotencyKey\")"
q -c "$NT VALUES ('n1','s1','u1','UPDATE_PUBLISHED','x@example.test','s','sample-update:u1');" >/dev/null && ok "notification accepted"
expect_err "duplicate idempotency key rejected" "duplicate key|unique" "$NT VALUES ('n2','s1','u1','UPDATE_PUBLISHED','x@example.test','s','sample-update:u1');"
q -c "DELETE FROM crafttrack_sample_updates WHERE id='u1';" >/dev/null
eq "deleting an update keeps its notification (SET NULL)" "$(q -c "SELECT count(*)||'/'||count(\"updateId\") FROM crafttrack_sample_notifications WHERE id='n1'")" "1/0"

# ── concurrent number allocation: exactly the SQL the app uses ──────────────
ALLOC="$(sed -n 's/^.*ALLOCATE_SAMPLE_SEQUENCE_SQL *= *`\(.*\)`.*$/\1/p' "$ROOT/lib/crafttrack/samples/sample-number.ts" | head -1)"
if [ -z "$ALLOC" ]; then ALLOC="$(node -e "const s=require('fs').readFileSync('$ROOT/lib/crafttrack/samples/sample-number.ts','utf8');const m=/ALLOCATE_SAMPLE_SEQUENCE_SQL\s*=\s*([\s\S]*?)\n\n/.exec(s);console.log(m?m[1]:'')")"; fi
ALLOC_SQL="INSERT INTO \"crafttrack_sample_number_sequences\" (\"year\", \"lastValue\") VALUES (:y, 1) ON CONFLICT (\"year\") DO UPDATE SET \"lastValue\" = \"crafttrack_sample_number_sequences\".\"lastValue\" + 1 RETURNING \"lastValue\""
grep -q 'ON CONFLICT ("year") DO UPDATE SET "lastValue" = "crafttrack_sample_number_sequences"."lastValue" + 1 RETURNING "lastValue"' "$ROOT/lib/crafttrack/samples/sample-number.ts" && ok "allocation SQL in the test matches the app source" || bad "allocation SQL in the test matches the app source"

q -c "DELETE FROM crafttrack_sample_orders" >/dev/null
alloc_one() { # one session = one transaction: allocate, then insert the sample row with that number
  "${PSQL[@]}" -d t -v y=2026 -c "BEGIN; WITH n AS ($ALLOC_SQL) INSERT INTO crafttrack_sample_orders (id,\"sampleNumber\",\"customerId\",\"productName\",\"updatedAt\") SELECT 'p$1','TGI-SMP-2026-'||lpad(\"lastValue\"::text,4,'0'),'c1','Rug',now() FROM n; COMMIT;" >/dev/null 2>>"$TMP/alloc-err"
}
: > "$TMP/alloc-err"
for i in $(seq 1 25); do alloc_one "$i" & done; wait
eq "25 parallel creations all succeeded" "$(q -c "SELECT count(*) FROM crafttrack_sample_orders")" "25"
eq "25 DISTINCT numbers" "$(q -c "SELECT count(DISTINCT \"sampleNumber\") FROM crafttrack_sample_orders")" "25"
eq "numbers are exactly 0001..0025 (no gaps, no duplicates)" "$(q -c "SELECT min(\"sampleNumber\")||' '||max(\"sampleNumber\") FROM crafttrack_sample_orders")" "TGI-SMP-2026-0001 TGI-SMP-2026-0025"
eq "sequence counter equals the number issued" "$(q -c "SELECT \"lastValue\" FROM crafttrack_sample_number_sequences WHERE year=2026")" "25"
eq "no allocation errors in any session" "$(wc -c < "$TMP/alloc-err" | tr -d ' ')" "0"
# rolled-back creation leaves no gap
"${PSQL[@]}" -d t -v y=2026 -c "BEGIN; $ALLOC_SQL; ROLLBACK;" >/dev/null
"${PSQL[@]}" -d t -v y=2026 -c "$ALLOC_SQL" -t >/dev/null
eq "a rolled-back allocation does not burn a number" "$(q -c "SELECT \"lastValue\" FROM crafttrack_sample_number_sequences WHERE year=2026")" "26"
"${PSQL[@]}" -d t -v y=2027 -c "$ALLOC_SQL" >/dev/null
eq "a new year restarts at 1 independently" "$(q -c "SELECT \"lastValue\" FROM crafttrack_sample_number_sequences WHERE year=2027")" "1"
eq "production order numbers are untouched by sample allocation" "$(q -c "SELECT count(*) FROM crafttrack_orders")" "0"
expect_err "sequence year restricted to 2000..2999" "check constraint" "INSERT INTO crafttrack_sample_number_sequences (year) VALUES (1999);"

# ── rollback script: refuses with data, works when empty, migration re-applies ──
DOWN="$ROOT/prisma/manual/20261212120000_crafttrack_sample_tracking.down.sql"
"${PSQL[@]}" -d t -f "$DOWN" >/dev/null 2>"$TMP/err" && bad "rollback refuses while sample data exists" || { grep -qi "sample" "$TMP/err" && ok "rollback refuses while sample data exists" || bad "rollback refuses (wrong error)" "$(head -c 200 "$TMP/err")"; }
eq "tables still present after the refused rollback" "$(q -c "SELECT count(*) FROM pg_tables WHERE tablename LIKE 'crafttrack_sample_%'")" "10"
q -c "DELETE FROM crafttrack_sample_orders; DELETE FROM crafttrack_sample_number_sequences;" >/dev/null
"${PSQL[@]}" -d t -f "$DOWN" >/dev/null 2>"$TMP/err" && ok "rollback succeeds once sample tables are empty" || bad "rollback succeeds when empty" "$(head -c 200 "$TMP/err")"
eq "rollback removed all 10 tables and 7 enums" "$(q -c "SELECT (SELECT count(*) FROM pg_tables WHERE tablename LIKE 'crafttrack_sample_%')||'/'||(SELECT count(*) FROM pg_type WHERE typname LIKE 'Sample%' AND typtype='e')")" "0/0"
eq "rollback left production tracking row counts unchanged" "$(q -c "$COUNTS_SQL")" "$BEFORE_COUNTS"
eq "rollback left production tracking definitions unchanged" "$(q -c "$SCHEMA_SQL")" "$BEFORE_SCHEMA"
"${PSQL[@]}" -d t -f "$ROOT/prisma/migrations/20261212120000_crafttrack_sample_tracking/migration.sql" >/dev/null 2>"$TMP/err" && ok "migration re-applies cleanly after rollback" || bad "migration re-applies after rollback" "$(head -c 200 "$TMP/err")"
q -c "DELETE FROM crafttrack_customers WHERE id IN ('c1','c2')" >/dev/null && ok "customers deletable again once no sample references them"

echo "----"; echo "passed: $PASS  failed: $FAILN"; [ "$FAILN" = 0 ]
