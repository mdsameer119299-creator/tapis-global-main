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

# Prisma creates _prisma_migrations itself; reproduce it (with the earlier migrations recorded) so the preflight's check 2 can run.
q -c "CREATE TABLE _prisma_migrations (id varchar(36) PRIMARY KEY, checksum varchar(64) NOT NULL, finished_at timestamptz, migration_name varchar(255) NOT NULL, logs text, rolled_back_at timestamptz, started_at timestamptz NOT NULL DEFAULT now(), applied_steps_count int NOT NULL DEFAULT 0)" >/dev/null
for d in "${OLD[@]}"; do q -c "INSERT INTO _prisma_migrations (id,checksum,finished_at,migration_name,applied_steps_count) VALUES (md5('$d'),'x',now(),'$d',1)" >/dev/null; done
eq "4 earlier migrations recorded (as Prisma would)" "$(q -c "SELECT count(*) FROM _prisma_migrations")" "4"

# synthetic production-tracking data, to prove the sample migration leaves it alone
q -c "INSERT INTO crafttrack_customers (id,name,email,\"createdAt\") VALUES ('c1','Cust One','one@example.test',now()),('c2','Cust Two','two@example.test',now());" >/dev/null
COUNTS_SQL="SELECT (SELECT count(*) FROM crafttrack_customers)||','||(SELECT count(*) FROM crafttrack_orders)||','||(SELECT count(*) FROM crafttrack_journeys)||','||(SELECT count(*) FROM crafttrack_journey_stages)||','||(SELECT count(*) FROM crafttrack_notifications)||','||(SELECT count(*) FROM crafttrack_production_updates)||','||(SELECT count(*) FROM crafttrack_admin_users)"
SCHEMA_SQL="SELECT md5(string_agg(table_name||'.'||column_name||':'||data_type||':'||is_nullable, ',' ORDER BY table_name, ordinal_position)) FROM information_schema.columns WHERE table_schema='public' AND table_name NOT LIKE 'crafttrack_sample_%'"
ENUM_SQL="SELECT md5(string_agg(t.typname||':'||e.enumlabel, ',' ORDER BY t.typname, e.enumsortorder)) FROM pg_enum e JOIN pg_type t ON t.oid=e.enumtypid WHERE t.typname NOT LIKE 'Sample%'"
BEFORE_ENUMS="$(q -c "$ENUM_SQL")"
BEFORE_COUNTS="$(q -c "$COUNTS_SQL")"; BEFORE_SCHEMA="$(q -c "$SCHEMA_SQL")"

# ── preflight (before) ──────────────────────────────────────────────────────
"${PSQL[@]}" -d t -f "$ROOT/prisma/manual/crafttrack-sample-tracking-preflight.sql" >/dev/null 2>"$TMP/err" && ok "preflight script runs (read-only) before migration" || bad "preflight script runs" "$(head -c 200 "$TMP/err")"

# ── apply the new migration ─────────────────────────────────────────────────
"${PSQL[@]}" -d t -f "$ROOT/prisma/migrations/20261212120000_crafttrack_sample_tracking/migration.sql" >/dev/null 2>"$TMP/err" && ok "sample tracking migration applies" || { bad "sample tracking migration applies" "$(head -c 300 "$TMP/err")"; exit 1; }
eq "production tracking row counts unchanged" "$(q -c "$COUNTS_SQL")" "$BEFORE_COUNTS"
eq "production tracking table/column definitions unchanged" "$(q -c "$SCHEMA_SQL")" "$BEFORE_SCHEMA"
eq "12 sample tables created" "$(q -c "SELECT count(*) FROM pg_tables WHERE schemaname='public' AND tablename LIKE 'crafttrack_sample_%'")" "12"
eq "composite order-isolation keys + composite unique targets exist (5 FKs, 3 unique indexes)" "$(q -c "SELECT (SELECT count(*) FROM pg_constraint WHERE contype='f' AND conname IN ('crafttrack_sample_dispatch_items_dispatchId_fkey','crafttrack_sample_dispatch_items_sampleItemId_fkey','crafttrack_sample_media_updateId_fkey','crafttrack_sample_media_sampleItemId_fkey','crafttrack_sample_media_dispatchId_fkey' ) AND array_length(conkey,1)=2) || '/' || (SELECT count(*) FROM pg_indexes WHERE indexname IN ('crafttrack_sample_items_id_sampleOrderId_key','crafttrack_sample_updates_id_sampleOrderId_key','crafttrack_sample_dispatches_id_sampleOrderId_key')) ")" "5/3"
eq "10 sample enums created" "$(q -c "SELECT count(*) FROM pg_type WHERE typtype='e' AND typname LIKE 'Sample%'")" "10"
eq "decision enum is exactly APPROVED,NOT_APPROVED (no revision value)" "$(q -c "SELECT string_agg(enumlabel,',' ORDER BY enumsortorder) FROM pg_enum e JOIN pg_type t ON t.oid=e.enumtypid WHERE t.typname='SampleEvaluationDecision'")" "APPROVED,NOT_APPROVED"
eq "no enum label anywhere mentions revision" "$(q -c "SELECT count(*) FROM pg_enum e JOIN pg_type t ON t.oid=e.enumtypid WHERE t.typname LIKE 'Sample%' AND enumlabel ILIKE '%revis%'")" "0"
eq "existing (non-sample) enums unchanged" "$(q -c "$ENUM_SQL")" "$BEFORE_ENUMS"

# ── verify script (read-only) ───────────────────────────────────────────────
VOUT="$("${PSQL[@]}" -d t -f "$ROOT/prisma/manual/crafttrack-sample-tracking-verify.sql" 2>"$TMP/err")"; [ $? -eq 0 ] && ok "verify script runs (read-only) after migration" || bad "verify script runs" "$(head -c 300 "$TMP/err")"
eq "RLS enabled on 12/12 sample tables, no policies" "$(q -c "SELECT count(*) FILTER (WHERE c.relrowsecurity AND NOT c.relforcerowsecurity) || '/' || count(*) || '/' || (SELECT count(*) FROM pg_policies WHERE tablename LIKE 'crafttrack_sample_%') FROM pg_class c WHERE c.relkind='r' AND c.relname LIKE 'crafttrack_sample_%'")" "12/12/0"
eq "anon/authenticated/PUBLIC hold NO privilege on any sample table" "$(q -c "SELECT count(*) FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a WHERE c.relkind='r' AND c.relname LIKE 'crafttrack_sample_%' AND (a.grantee=0 OR pg_get_userbyid(a.grantee) IN ('anon','authenticated'))")" "0"
eq "anon cannot SELECT any sample table" "$(q -c "SELECT count(*) FROM pg_class c WHERE c.relkind='r' AND c.relname LIKE 'crafttrack_sample_%' AND has_table_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,DELETE')")" "0"
eq "authenticated cannot touch any sample table" "$(q -c "SELECT count(*) FROM pg_class c WHERE c.relkind='r' AND c.relname LIKE 'crafttrack_sample_%' AND has_table_privilege('authenticated', c.oid, 'SELECT,INSERT,UPDATE,DELETE')")" "0"
expect_err "anon role really is denied at runtime" "permission denied" "SET ROLE anon; SELECT * FROM crafttrack_sample_orders;"
expect_err "authenticated role really is denied at runtime" "permission denied" "SET ROLE authenticated; INSERT INTO crafttrack_sample_events (id) VALUES ('x');"
eq "FK sample_orders.customerId is RESTRICT" "$(q -c "SELECT confdeltype FROM pg_constraint WHERE conname='crafttrack_sample_orders_customerId_fkey'")" "r"
eq "dispatch_items -> items is RESTRICT" "$(q -c "SELECT confdeltype FROM pg_constraint WHERE conname='crafttrack_sample_dispatch_items_sampleItemId_fkey'")" "r"
eq "notification -> update is SET NULL" "$(q -c "SELECT confdeltype FROM pg_constraint WHERE conname='crafttrack_sample_notifications_updateId_fkey'")" "n"

# ── synthetic sample data (superuser connection; RLS bypassed as the server role would) ─────────
q -c "
INSERT INTO crafttrack_sample_orders (id,\"sampleNumber\",\"customerId\",workflow,\"currentStage\",\"updatedAt\") VALUES
 ('o1','TGI-SMP-2026-0001','c1','CUSTOMER_REQUEST','ORDER_RECEIVED',now()),
 ('o2','TGI-SMP-2026-0002','c1','READY_DISPATCH','SAMPLES_BEING_SENT',now());
INSERT INTO crafttrack_sample_items (id,\"sampleOrderId\",\"sampleType\",\"productName\",\"quantityRequested\",\"updatedAt\") VALUES
 ('i1','o1','HAND_TUFTED','Rug A',5,now()),('i2','o2','JUTE','Swatch',2,now());
INSERT INTO crafttrack_sample_stages (id,\"sampleOrderId\",workflow,stage,sequence) VALUES ('s1','o1','CUSTOMER_REQUEST','ORDER_RECEIVED',1),('s2','o2','READY_DISPATCH','SAMPLES_BEING_SENT',1);
INSERT INTO crafttrack_sample_updates (id,\"sampleOrderId\",workflow,stage,title,body,\"updatedAt\") VALUES ('u1','o1','CUSTOMER_REQUEST','ORDER_RECEIVED','t','b',now());
" >/dev/null && ok "synthetic sample data inserts (both workflows)" || bad "synthetic sample data inserts"

# ── numbering / uniqueness ──────────────────────────────────────────────────
expect_err "duplicate sample number is rejected (UNIQUE)" "unique|duplicate" "INSERT INTO crafttrack_sample_orders (id,\"sampleNumber\",\"customerId\",workflow,\"currentStage\",\"updatedAt\") VALUES ('dup','TGI-SMP-2026-0001','c2','CUSTOMER_REQUEST','ORDER_RECEIVED',now())"
for bad_no in 'SMP-2026-0001' 'TGI-SMP-26-0001' 'TGI-SMP-2026-001' 'tgi-smp-2026-0009' 'TGI-SMP-2026-0001-D01'; do
  expect_err "sample number '$bad_no' violates the format CHECK" "format_check|check constraint" "INSERT INTO crafttrack_sample_orders (id,\"sampleNumber\",\"customerId\",workflow,\"currentStage\",\"updatedAt\") VALUES ('f','$bad_no','c1','CUSTOMER_REQUEST','ORDER_RECEIVED',now())"
done
q -c "INSERT INTO crafttrack_sample_orders (id,\"sampleNumber\",\"customerId\",workflow,\"currentStage\",\"updatedAt\") VALUES ('big','TGI-SMP-2026-12345','c2','CUSTOMER_REQUEST','ORDER_RECEIVED',now())" >/dev/null && ok "TGI-SMP-2026-12345 accepted" || bad "TGI-SMP-2026-12345 accepted"
q -c "DELETE FROM crafttrack_sample_orders WHERE id='big'" >/dev/null

# ── workflow / stage rules ──────────────────────────────────────────────────
expect_err "ready-dispatch order cannot sit at PREPARATION" "stage_workflow_check" "UPDATE crafttrack_sample_orders SET \"currentStage\"='PREPARATION' WHERE id='o2'"
expect_err "ready-dispatch order cannot sit at QUALITY_CHECK" "stage_workflow_check" "UPDATE crafttrack_sample_orders SET \"currentStage\"='QUALITY_CHECK' WHERE id='o2'"
expect_err "ready-dispatch order cannot sit at CLIENT_EVALUATION" "stage_workflow_check" "UPDATE crafttrack_sample_orders SET \"currentStage\"='CLIENT_EVALUATION' WHERE id='o2'"
expect_err "customer-request order cannot sit at READY_TO_DISPATCH" "stage_workflow_check" "UPDATE crafttrack_sample_orders SET \"currentStage\"='READY_TO_DISPATCH' WHERE id='o1'"
q -c "UPDATE crafttrack_sample_orders SET \"currentStage\"='READY_TO_DISPATCH' WHERE id='o2'; UPDATE crafttrack_sample_orders SET \"currentStage\"='READY_TO_DISPATCH' WHERE id='o2'" >/dev/null && ok "ready-dispatch order may sit at READY_TO_DISPATCH" || bad "ready-dispatch READY_TO_DISPATCH"
expect_err "ready-dispatch order cannot get a progress update (composite FK + CHECK)" "foreign key|workflow_check" "INSERT INTO crafttrack_sample_updates (id,\"sampleOrderId\",workflow,stage,title,body,\"updatedAt\") VALUES ('ux','o2','CUSTOMER_REQUEST','ORDER_RECEIVED','t','b',now())"
expect_err "ready-dispatch order cannot get a progress update even if labelled READY_DISPATCH" "workflow_check" "INSERT INTO crafttrack_sample_updates (id,\"sampleOrderId\",workflow,stage,title,body,\"updatedAt\") VALUES ('uy','o2','READY_DISPATCH','ORDER_RECEIVED','t','b',now())"
expect_err "ready-dispatch order cannot get a quality check" "foreign key|workflow_check" "INSERT INTO crafttrack_sample_quality_checks (id,\"sampleOrderId\",result,\"checkedBy\") VALUES ('qx','o2','PASS','a')"
q -c "INSERT INTO crafttrack_sample_quality_checks (id,\"sampleOrderId\",result,\"checkedBy\") VALUES ('q1','o1','PASS','a')" >/dev/null && ok "customer-request order accepts a quality check" || bad "customer-request quality check"
expect_err "quality result must be PASS or FAIL" "invalid input value for enum" "INSERT INTO crafttrack_sample_quality_checks (id,\"sampleOrderId\",result,\"checkedBy\") VALUES ('q2','o1','MAYBE','a')"
expect_err "the order's workflow cannot be changed once updates reference it" "foreign key|workflow_check|workflow_stage_check" "UPDATE crafttrack_sample_orders SET workflow='READY_DISPATCH', \"currentStage\"='SAMPLES_BEING_SENT' WHERE id='o1'"
expect_err "stage rows are unique per order" "unique|duplicate" "INSERT INTO crafttrack_sample_stages (id,\"sampleOrderId\",workflow,stage,sequence) VALUES ('s9','o1','CUSTOMER_REQUEST','ORDER_RECEIVED',1)"

# ── closing / evaluation rules ──────────────────────────────────────────────
expect_err "cannot close a sample before evaluation was requested" "closed_check" "UPDATE crafttrack_sample_orders SET \"closedAt\"=now(), outcome='APPROVED' WHERE id='o1'"
expect_err "closedAt without outcome is rejected" "closed_check" "UPDATE crafttrack_sample_orders SET \"closedAt\"=now(), \"evaluationRequestedAt\"=now(), \"evaluationRequestedBy\"='a' WHERE id='o1'"
expect_err "evaluationRequestedAt and By must come together" "eval_request_check" "UPDATE crafttrack_sample_orders SET \"evaluationRequestedAt\"=now() WHERE id='o1'"
for d in REVISION REVISION_REQUESTED REQUEST_REVISION; do expect_err "decision '$d' cannot be stored" "invalid input value for enum" "INSERT INTO crafttrack_sample_evaluations (id,\"sampleOrderId\",decision,\"submittedByCustomerId\") VALUES ('e','o1','$d','c1')"; done
expect_err "rating 0 rejected" "rating_check" "INSERT INTO crafttrack_sample_evaluations (id,\"sampleOrderId\",decision,rating,\"submittedByCustomerId\") VALUES ('e','o1','APPROVED',0,'c1')"
expect_err "rating 6 rejected" "rating_check" "INSERT INTO crafttrack_sample_evaluations (id,\"sampleOrderId\",decision,rating,\"submittedByCustomerId\") VALUES ('e','o1','APPROVED',6,'c1')"
expect_err "feedback over 2000 chars rejected" "feedback_check" "INSERT INTO crafttrack_sample_evaluations (id,\"sampleOrderId\",decision,feedback,\"submittedByCustomerId\") VALUES ('e','o1','APPROVED',repeat('x',2001),'c1')"
q -c "INSERT INTO crafttrack_sample_evaluations (id,\"sampleOrderId\",decision,rating,\"submittedByCustomerId\") VALUES ('e1','o1','NOT_APPROVED',1,'c1')" >/dev/null && ok "evaluation with rating 1, no feedback accepted" || bad "evaluation accepted"
expect_err "only one evaluation per sample (UNIQUE)" "unique|duplicate" "INSERT INTO crafttrack_sample_evaluations (id,\"sampleOrderId\",decision,\"submittedByCustomerId\") VALUES ('e2','o1','APPROVED','c1')"
q -c "DELETE FROM crafttrack_sample_evaluations WHERE id='e1'" >/dev/null

# ── items / quantities ──────────────────────────────────────────────────────
expect_err "requested quantity must be >= 1" "quantities_check" "INSERT INTO crafttrack_sample_items (id,\"sampleOrderId\",\"sampleType\",\"productName\",\"quantityRequested\",\"updatedAt\") VALUES ('iz','o1','JUTE','x',0,now())"
expect_err "dispatched quantity can never exceed requested (DB backstop)" "quantities_check" "UPDATE crafttrack_sample_items SET \"quantityDispatched\"=6 WHERE id='i1'"
expect_err "dispatched quantity cannot be negative" "quantities_check" "UPDATE crafttrack_sample_items SET \"quantityDispatched\"=-1 WHERE id='i1'"
expect_err "CUSTOM sample type needs a label" "custom_label_check" "INSERT INTO crafttrack_sample_items (id,\"sampleOrderId\",\"sampleType\",\"productName\",\"quantityRequested\",\"updatedAt\") VALUES ('ic','o1','CUSTOM','x',1,now())"
expect_err "blank item name rejected" "name_check" "INSERT INTO crafttrack_sample_items (id,\"sampleOrderId\",\"sampleType\",\"productName\",\"quantityRequested\",\"updatedAt\") VALUES ('in','o1','JUTE','   ',1,now())"
eq "all 7 sample types accepted" "$(q -c "SELECT count(*) FROM pg_enum e JOIN pg_type t ON t.oid=e.enumtypid WHERE t.typname='SampleType'")" "7"

# ── dispatches ──────────────────────────────────────────────────────────────
DSQL="INSERT INTO crafttrack_sample_dispatches (id,\"sampleOrderId\",\"dispatchNumber\",reference,\"courierName\",\"trackingNumber\",\"dispatchedAt\",\"recordedBy\",\"updatedAt\") VALUES"
q -c "$DSQL ('d1','o1',1,'TGI-SMP-2026-0001-D01','DHL','AWB1','2026-06-01','a',now()),('d2','o1',2,'TGI-SMP-2026-0001-D02','FedEx','AWB2','2026-06-05','a',now())" >/dev/null && ok "multiple dispatches D01 and D02 on one sample, different couriers/dates" || bad "multiple dispatches"
expect_err "duplicate dispatch reference rejected" "unique|duplicate" "$DSQL ('dx','o2',1,'TGI-SMP-2026-0001-D01','DHL','AWB','2026-06-01','a',now())"
expect_err "duplicate dispatch number within an order rejected" "unique|duplicate" "$DSQL ('dx','o1',2,'TGI-SMP-2026-0001-D09','DHL','AWB','2026-06-01','a',now())"
for r in 'TGI-SMP-2026-0001' 'TGI-SMP-2026-0001-D1' 'SMP-2026-0001-D01' 'TGI-SMP-2026-0001-X01'; do expect_err "dispatch reference '$r' violates the format CHECK" "reference_check" "$DSQL ('dx','o1',9,'$r','DHL','AWB','2026-06-01','a',now())"; done
expect_err "blank courier rejected" "courier_check" "$DSQL ('dx','o1',9,'TGI-SMP-2026-0001-D09','  ','AWB','2026-06-01','a',now())"
expect_err "blank AWB rejected" "courier_check" "$DSQL ('dx','o1',9,'TGI-SMP-2026-0001-D09','DHL','','2026-06-01','a',now())"
expect_err "delivery before dispatch rejected" "delivery_check" "UPDATE crafttrack_sample_dispatches SET \"actualDeliveryAt\"='2026-05-01' WHERE id='d1'"
q -c "UPDATE crafttrack_sample_dispatches SET \"actualDeliveryAt\"='2026-06-10' WHERE id='d1'" >/dev/null && ok "delivery on/after dispatch accepted" || bad "delivery accepted"
q -c "INSERT INTO crafttrack_sample_dispatch_items (id,\"sampleOrderId\",\"dispatchId\",\"sampleItemId\",quantity) VALUES ('l1','o1','d1','i1',2)" >/dev/null && ok "dispatch line accepted" || bad "dispatch line"
expect_err "same item twice in one dispatch rejected" "unique|duplicate" "INSERT INTO crafttrack_sample_dispatch_items (id,\"sampleOrderId\",\"dispatchId\",\"sampleItemId\",quantity) VALUES ('l2','o1','d1','i1',1)"
expect_err "dispatch line quantity must be >= 1" "quantity_check" "INSERT INTO crafttrack_sample_dispatch_items (id,\"sampleOrderId\",\"dispatchId\",\"sampleItemId\",quantity) VALUES ('l3','o1','d2','i1',0)"
expect_err "an item with dispatch history cannot be deleted (RESTRICT)" "foreign key|violates" "DELETE FROM crafttrack_sample_items WHERE id='i1'"
expect_err "a customer with samples cannot be deleted (RESTRICT)" "foreign key|violates" "DELETE FROM crafttrack_customers WHERE id='c1'"

# ── media parents ───────────────────────────────────────────────────────────
MSQL="INSERT INTO crafttrack_sample_media (id,\"sampleOrderId\",kind,\"updateId\",\"sampleItemId\",\"dispatchId\",\"blobPath\") VALUES"
q -c "$MSQL ('m1','o1','UPDATE_PHOTO','u1',NULL,NULL,'p/1.jpg'),('m2','o2','ITEM_PHOTO',NULL,'i2',NULL,'p/2.jpg'),('m3','o1','COURIER_DOCUMENT',NULL,NULL,'d1','p/3.jpg')" >/dev/null && ok "media accepted for each of the 3 kinds with the right single parent" || bad "media kinds"
expect_err "media with no parent rejected" "parent_check" "$MSQL ('mx','o1','UPDATE_PHOTO',NULL,NULL,NULL,'p')"
expect_err "media with two parents rejected" "parent_check" "$MSQL ('mx','o1','ITEM_PHOTO',NULL,'i1','d1','p')"
expect_err "media kind must match its parent" "parent_check" "$MSQL ('mx','o1','COURIER_DOCUMENT','u1',NULL,NULL,'p')"
expect_err "media is private by default and 'published' needs a timestamp" "published_check" "UPDATE crafttrack_sample_media SET \"isPublished\"=true WHERE id='m1'"
eq "new media is unpublished" "$(q -c "SELECT count(*) FROM crafttrack_sample_media WHERE \"isPublished\"")" "0"
q -c "UPDATE crafttrack_sample_media SET \"isPublished\"=true, \"publishedAt\"=now() WHERE id='m1'; UPDATE crafttrack_sample_media SET \"isPublished\"=false, \"publishedAt\"=NULL WHERE id='m1'" >/dev/null && ok "publish / unpublish toggles consistently" || bad "publish toggle"

# ── events / notifications ──────────────────────────────────────────────────
q -c "INSERT INTO crafttrack_sample_notifications (id,\"sampleOrderId\",type,\"recipientEmail\",subject,\"idempotencyKey\") VALUES ('n1','o1','DISPATCHED','c@example.test','s','sample-dispatched:d1')" >/dev/null && ok "notification row accepted" || bad "notification row"
expect_err "duplicate notification idempotency key rejected" "unique|duplicate" "INSERT INTO crafttrack_sample_notifications (id,\"sampleOrderId\",type,\"recipientEmail\",subject,\"idempotencyKey\") VALUES ('n2','o1','DISPATCHED','c@example.test','s','sample-dispatched:d1')"


# ── progress update stage restriction ───────────────────────────────────────
USQL="INSERT INTO crafttrack_sample_updates (id,\"sampleOrderId\",workflow,stage,title,body,\"updatedAt\") VALUES"
for st in SAMPLES_BEING_SENT READY_TO_DISPATCH; do
  expect_err "update stage $st is rejected (CUSTOMER_REQUEST order)" "updates_stage_check" "$USQL ('ux','o1','CUSTOMER_REQUEST','$st','t','b',now())"
  expect_err "update stage $st is rejected even via a direct edit of an existing update" "updates_stage_check" "UPDATE crafttrack_sample_updates SET stage='$st' WHERE id='u1'"
done
for st in ORDER_RECEIVED PREPARATION QUALITY_CHECK READY_FOR_DISPATCH DISPATCHED CLIENT_EVALUATION; do
  q -c "$USQL ('uv-$st','o1','CUSTOMER_REQUEST','$st','t','b',now())" >/dev/null && ok "update stage $st is accepted" || bad "update stage $st accepted"
done
eq "exactly the six valid stages were stored (plus the original)" "$(q -c "SELECT count(DISTINCT stage) FROM crafttrack_sample_updates")" "6"
eq "no update uses a Ready Sample Dispatch stage (verify query 11 is empty)" "$(q -c "SELECT count(*) FROM crafttrack_sample_updates WHERE stage NOT IN ('ORDER_RECEIVED','PREPARATION','QUALITY_CHECK','READY_FOR_DISPATCH','DISPATCHED','CLIENT_EVALUATION')")" "0"
q -c "DELETE FROM crafttrack_sample_updates WHERE id LIKE 'uv-%'" >/dev/null

# ── NEGATIVE TESTS: cross-order relationships must be rejected by the database ───────────────
# Setup: two orders, each with its own item / dispatch / update. o1 (CUSTOMER_REQUEST) owns u1,i1,d1,d2; o2 (READY_DISPATCH) owns i2,d3.
q -c "$DSQL ('d3','o2',1,'TGI-SMP-2026-0002-D01','DHL','AWB3','2026-06-01','a',now())" >/dev/null && ok "negative-test setup: dispatch d3 on order o2" || bad "setup d3"
LSQL="INSERT INTO crafttrack_sample_dispatch_items (id,\"sampleOrderId\",\"dispatchId\",\"sampleItemId\",quantity) VALUES"
q -c "$LSQL ('lok','o2','d3','i2',1)" >/dev/null && ok "control: dispatch line whose dispatch AND item belong to the same order is accepted" || bad "control line"
q -c "DELETE FROM crafttrack_sample_dispatch_items WHERE id='lok'" >/dev/null
expect_err "CROSS-ORDER: line links dispatch d1 (o1) to item i2 (o2), labelled o1 -> item key rejected" "dispatch_items_sampleItemId_fkey" "$LSQL ('lx1','o1','d1','i2',1)"
expect_err "CROSS-ORDER: line links dispatch d1 (o1) to item i2 (o2), labelled o2 -> dispatch key rejected" "dispatch_items_dispatchId_fkey" "$LSQL ('lx2','o2','d1','i2',1)"
expect_err "CROSS-ORDER: line links dispatch d3 (o2) to item i1 (o1), labelled o1" "dispatch_items_dispatchId_fkey" "$LSQL ('lx3','o1','d3','i1',1)"
expect_err "CROSS-ORDER: line links dispatch d3 (o2) to item i1 (o1), labelled o2" "dispatch_items_sampleItemId_fkey" "$LSQL ('lx4','o2','d3','i1',1)"
expect_err "CROSS-ORDER: line labelled with a third, unrelated order" "foreign key" "$LSQL ('lx5','oq','d2','i1',1)"
expect_err "CROSS-ORDER: an existing line cannot be re-pointed at another order's item" "dispatch_items_sampleItemId_fkey" "UPDATE crafttrack_sample_dispatch_items SET \"sampleItemId\"='i2' WHERE id='l1'"
expect_err "CROSS-ORDER: an existing line cannot be re-pointed at another order's dispatch" "dispatch_items_dispatchId_fkey" "UPDATE crafttrack_sample_dispatch_items SET \"dispatchId\"='d3' WHERE id='l1'"
expect_err "a dispatch line must state its order (NOT NULL)" "null value" "INSERT INTO crafttrack_sample_dispatch_items (id,\"dispatchId\",\"sampleItemId\",quantity) VALUES ('ln','d1','i1',1)"

MSQL2="INSERT INTO crafttrack_sample_media (id,\"sampleOrderId\",kind,\"updateId\",\"sampleItemId\",\"dispatchId\",\"blobPath\") VALUES"
q -c "$MSQL2 ('mok1','o1','UPDATE_PHOTO','u1',NULL,NULL,'p/ok1'),('mok2','o2','ITEM_PHOTO',NULL,'i2',NULL,'p/ok2'),('mok3','o2','COURIER_DOCUMENT',NULL,NULL,'d3','p/ok3')" >/dev/null && ok "control: media whose parent belongs to the same order is accepted (update, item, dispatch)" || bad "control media"
q -c "DELETE FROM crafttrack_sample_media WHERE id IN ('mok1','mok2','mok3')" >/dev/null
expect_err "CROSS-ORDER: UPDATE_PHOTO for o2 pointing at o1's update u1" "media_updateId_fkey" "$MSQL2 ('mx1','o2','UPDATE_PHOTO','u1',NULL,NULL,'p')"
expect_err "CROSS-ORDER: ITEM_PHOTO for o1 pointing at o2's item i2" "media_sampleItemId_fkey" "$MSQL2 ('mx2','o1','ITEM_PHOTO',NULL,'i2',NULL,'p')"
expect_err "CROSS-ORDER: ITEM_PHOTO for o2 pointing at o1's item i1" "media_sampleItemId_fkey" "$MSQL2 ('mx3','o2','ITEM_PHOTO',NULL,'i1',NULL,'p')"
expect_err "CROSS-ORDER: COURIER_DOCUMENT for o1 pointing at o2's dispatch d3" "media_dispatchId_fkey" "$MSQL2 ('mx4','o1','COURIER_DOCUMENT',NULL,NULL,'d3','p')"
expect_err "CROSS-ORDER: COURIER_DOCUMENT for o2 pointing at o1's dispatch d1" "media_dispatchId_fkey" "$MSQL2 ('mx5','o2','COURIER_DOCUMENT',NULL,NULL,'d1','p')"
expect_err "CROSS-ORDER: media labelled with an unrelated third order" "foreign key" "$MSQL2 ('mx6','oq','ITEM_PHOTO',NULL,'i1',NULL,'p')"
q -c "$MSQL2 ('mmv','o1','UPDATE_PHOTO','u1',NULL,NULL,'p/mv')" >/dev/null
expect_err "CROSS-ORDER: existing media cannot be moved to another order" "media_updateId_fkey" "UPDATE crafttrack_sample_media SET \"sampleOrderId\"='o2' WHERE id='mmv'"
expect_err "CROSS-ORDER: existing media cannot be re-pointed to another order's update" "media_updateId_fkey|media_sampleItemId_fkey|parent_check" "UPDATE crafttrack_sample_media SET \"updateId\"=NULL, \"sampleItemId\"='i2', kind='ITEM_PHOTO' WHERE id='mmv'"
q -c "DELETE FROM crafttrack_sample_media WHERE id='mmv'" >/dev/null
eq "after all negative attempts no cross-order row exists (verify queries 9b/9c/9d are empty)" "$(q -c "SELECT (SELECT count(*) FROM crafttrack_sample_media m LEFT JOIN crafttrack_sample_updates u ON u.id=m.\"updateId\" LEFT JOIN crafttrack_sample_items i ON i.id=m.\"sampleItemId\" LEFT JOIN crafttrack_sample_dispatches d ON d.id=m.\"dispatchId\" WHERE coalesce(u.\"sampleOrderId\",i.\"sampleOrderId\",d.\"sampleOrderId\") <> m.\"sampleOrderId\") || '/' || (SELECT count(*) FROM crafttrack_sample_dispatch_items l JOIN crafttrack_sample_dispatches d ON d.id=l.\"dispatchId\" JOIN crafttrack_sample_items i ON i.id=l.\"sampleItemId\" WHERE l.\"sampleOrderId\"<>d.\"sampleOrderId\" OR l.\"sampleOrderId\"<>i.\"sampleOrderId\")")" "0/0"
q -c "DELETE FROM crafttrack_sample_orders WHERE 1=0" >/dev/null

# ── stage / workflow integrity ──────────────────────────────────────────────
SSQL="INSERT INTO crafttrack_sample_stages (id,\"sampleOrderId\",workflow,stage,sequence) VALUES"
q -c "$SSQL ('sok1','o2','READY_DISPATCH','READY_TO_DISPATCH',2),('sok2','o2','READY_DISPATCH','DISPATCHED',3),('sok3','o1','CUSTOMER_REQUEST','PREPARATION',2),('sok4','o1','CUSTOMER_REQUEST','QUALITY_CHECK',3),('sok5','o1','CUSTOMER_REQUEST','READY_FOR_DISPATCH',4),('sok6','o1','CUSTOMER_REQUEST','DISPATCHED',5),('sok7','o1','CUSTOMER_REQUEST','CLIENT_EVALUATION',6)" >/dev/null && ok "controls: every legitimate stage row of both workflows is accepted (3 + 6 incl. the existing)" || bad "control stages"
eq "ready-dispatch order has exactly its 3 stages; customer-request order its 6" "$(q -c "SELECT (SELECT count(*) FROM crafttrack_sample_stages WHERE \"sampleOrderId\"='o2') || '/' || (SELECT count(*) FROM crafttrack_sample_stages WHERE \"sampleOrderId\"='o1')")" "3/6"
for st in 'ORDER_RECEIVED:1' 'PREPARATION:2' 'QUALITY_CHECK:3' 'READY_FOR_DISPATCH:4' 'CLIENT_EVALUATION:6'; do
  n=${st%%:*}; sq=${st##*:}
  expect_err "READY_DISPATCH order cannot acquire stage row $n (labelled READY_DISPATCH)" "workflow_stage_check" "$SSQL ('sx','o2','READY_DISPATCH','$n',$sq)"
  expect_err "READY_DISPATCH order cannot acquire stage row $n (mislabelled CUSTOMER_REQUEST)" "stages_sampleOrderId_fkey" "$SSQL ('sx','o2','CUSTOMER_REQUEST','$n',$sq)"
done
for st in 'SAMPLES_BEING_SENT:1' 'READY_TO_DISPATCH:2'; do
  n=${st%%:*}; sq=${st##*:}
  expect_err "CUSTOMER_REQUEST order cannot acquire stage row $n (labelled CUSTOMER_REQUEST)" "workflow_stage_check" "$SSQL ('sx','o1','CUSTOMER_REQUEST','$n',$sq)"
  expect_err "CUSTOMER_REQUEST order cannot acquire stage row $n (mislabelled READY_DISPATCH)" "stages_sampleOrderId_fkey" "$SSQL ('sx','o1','READY_DISPATCH','$n',$sq)"
done
expect_err "stage row with the wrong sequence position is rejected (READY_TO_DISPATCH at 5)" "workflow_stage_check|sequence_check" "$SSQL ('sx','oq','CUSTOMER_REQUEST','READY_TO_DISPATCH',5)"
expect_err "stage DISPATCHED in a ready-dispatch order must be position 3, not 5" "workflow_stage_check" "$SSQL ('sx','o2','READY_DISPATCH','DISPATCHED',5)"
expect_err "an existing stage row cannot be switched to the other workflow" "stages_sampleOrderId_fkey|workflow_stage_check" "UPDATE crafttrack_sample_stages SET workflow='CUSTOMER_REQUEST' WHERE id='s2'"
expect_err "an existing ready-dispatch stage row cannot be renamed to a six-stage stage" "workflow_stage_check" "UPDATE crafttrack_sample_stages SET stage='PREPARATION' WHERE id='s2'"
eq "no stage row disagrees with its order's workflow (verify query 9e is empty)" "$(q -c "SELECT count(*) FROM crafttrack_sample_stages s JOIN crafttrack_sample_orders o ON o.id=s.\"sampleOrderId\" WHERE s.workflow<>o.workflow OR (o.workflow='READY_DISPATCH' AND s.stage NOT IN ('SAMPLES_BEING_SENT','READY_TO_DISPATCH','DISPATCHED')) OR (o.workflow='CUSTOMER_REQUEST' AND s.stage NOT IN ('ORDER_RECEIVED','PREPARATION','QUALITY_CHECK','READY_FOR_DISPATCH','DISPATCHED','CLIENT_EVALUATION'))")" "0"

# ── notification sentAt ─────────────────────────────────────────────────────
NSQL="INSERT INTO crafttrack_sample_notifications (id,\"sampleOrderId\",type,\"recipientEmail\",subject,\"idempotencyKey\",status,\"sentAt\") VALUES"
eq "a new notification row has sentAt NULL and a stamped attemptedAt" "$(q -c "SELECT (\"sentAt\" IS NULL) || '/' || (\"attemptedAt\" IS NOT NULL) || '/' || status FROM crafttrack_sample_notifications WHERE id='n1'")" "true/true/PENDING"
expect_err "PENDING with a sentAt is rejected" "sent_check" "$NSQL ('nx1','o1','DISPATCHED','c@example.test','s','k-p','PENDING',now())"
expect_err "FAILED with a sentAt is rejected" "sent_check" "$NSQL ('nx2','o1','DISPATCHED','c@example.test','s','k-f','FAILED',now())"
expect_err "SENT without a sentAt is rejected" "sent_check" "$NSQL ('nx3','o1','DISPATCHED','c@example.test','s','k-s0','SENT',NULL)"
q -c "$NSQL ('nok1','o1','DISPATCHED','c@example.test','s','k-s1','SENT',now()),('nok2','o1','DISPATCHED','c@example.test','s','k-f1','FAILED',NULL),('nok3','o1','DISPATCHED','c@example.test','s','k-p1','PENDING',NULL)" >/dev/null && ok "SENT with sentAt, FAILED without, PENDING without are all accepted" || bad "notification controls"
expect_err "marking a row SENT without stamping sentAt is rejected" "sent_check" "UPDATE crafttrack_sample_notifications SET status='SENT' WHERE id='nok3'"
expect_err "a FAILED row cannot be given a sentAt" "sent_check" "UPDATE crafttrack_sample_notifications SET \"sentAt\"=now() WHERE id='nok2'"
q -c "UPDATE crafttrack_sample_notifications SET status='SENT', \"sentAt\"=now() WHERE id='nok3'" >/dev/null && ok "PENDING -> SENT with sentAt is accepted" || bad "pending to sent"
eq "no notification has sentAt unless SENT (verify query 9f is empty)" "$(q -c "SELECT count(*) FROM crafttrack_sample_notifications WHERE (status='SENT') <> (\"sentAt\" IS NOT NULL)")" "0"
q -c "DELETE FROM crafttrack_sample_notifications WHERE id LIKE 'nok%'" >/dev/null

# ── concurrency (real parallel connections) ─────────────────────────────────
# 1) sample-number allocation: the exact upsert the app uses, 24 parallel sessions, one shared sequence
cat > "$TMP/alloc.sql" <<'SQL'
BEGIN;
WITH n AS (
  INSERT INTO "crafttrack_sample_number_sequences" ("year","lastValue") VALUES (2031, 1)
  ON CONFLICT ("year") DO UPDATE SET "lastValue" = "crafttrack_sample_number_sequences"."lastValue" + 1 RETURNING "lastValue"
)
INSERT INTO crafttrack_sample_orders (id,"sampleNumber","customerId",workflow,"currentStage","updatedAt")
SELECT 'conc-' || md5(random()::text || clock_timestamp()::text), 'TGI-SMP-2031-' || lpad("lastValue"::text, 4, '0'), 'c1', 'CUSTOMER_REQUEST', 'ORDER_RECEIVED', now() FROM n;
COMMIT;
SQL
pids=(); for i in $(seq 1 24); do "${PSQL[@]}" -d t -f "$TMP/alloc.sql" >/dev/null 2>>"$TMP/alloc.err" & pids+=($!); done; for p in "${pids[@]}"; do wait "$p"; done
eq "24 parallel allocations created 24 orders, no errors" "$(q -c "SELECT count(*) FROM crafttrack_sample_orders WHERE \"sampleNumber\" LIKE 'TGI-SMP-2031-%'")|$(wc -c < "$TMP/alloc.err" 2>/dev/null | tr -d ' ' || echo 0)" "24|0"
eq "numbers are unique and gap-free 0001..0024" "$(q -c "SELECT count(DISTINCT \"sampleNumber\") || '|' || min(\"sampleNumber\") || '|' || max(\"sampleNumber\") FROM crafttrack_sample_orders WHERE \"sampleNumber\" LIKE 'TGI-SMP-2031-%'")" "24|TGI-SMP-2031-0001|TGI-SMP-2031-0024"
eq "sequence row for 2031 ends at 24" "$(q -c "SELECT \"lastValue\" FROM crafttrack_sample_number_sequences WHERE year=2031")" "24"

# 2) guarded dispatch quantity: 5 requested, 14 parallel sessions each trying +1 with the app's predicate
q -c "INSERT INTO crafttrack_sample_orders (id,\"sampleNumber\",\"customerId\",workflow,\"currentStage\",\"updatedAt\") VALUES ('oq','TGI-SMP-2032-0001','c2','CUSTOMER_REQUEST','READY_FOR_DISPATCH',now()); INSERT INTO crafttrack_sample_items (id,\"sampleOrderId\",\"sampleType\",\"productName\",\"quantityRequested\",\"updatedAt\") VALUES ('iq','oq','JUTE','Q',5,now())" >/dev/null
cat > "$TMP/qty.sql" <<'SQL'
UPDATE "crafttrack_sample_items" SET "quantityDispatched" = "quantityDispatched" + 1, "updatedAt" = now()
WHERE "id" = 'iq' AND "sampleOrderId" = 'oq' AND "quantityDispatched" + 1 <= "quantityRequested" RETURNING 'won';
SQL
rm -f "$TMP/qty.out"; pids=(); for i in $(seq 1 14); do "${PSQL[@]}" -d t -f "$TMP/qty.sql" >>"$TMP/qty.out" 2>&1 & pids+=($!); done; for p in "${pids[@]}"; do wait "$p"; done
eq "exactly 5 of 14 parallel dispatch attempts succeed" "$(grep -c '^won$' "$TMP/qty.out")" "5"
eq "final dispatched quantity equals requested, never more" "$(q -c "SELECT \"quantityDispatched\" || '/' || \"quantityRequested\" FROM crafttrack_sample_items WHERE id='iq'")" "5/5"
# a multi-line dispatch that fails on its second line rolls the first back
cat > "$TMP/atomic.sql" <<'SQL'
BEGIN;
UPDATE crafttrack_sample_items SET "quantityDispatched" = 1 WHERE id = 'i2';
UPDATE crafttrack_sample_items SET "quantityDispatched" = 99 WHERE id = 'iq';
COMMIT;
SQL
"${PSQL[@]}" -d t -f "$TMP/atomic.sql" >/dev/null 2>&1; rc=$?
eq "a transaction whose 2nd line breaks the CHECK fails as a whole (rc!=0)" "$([ $rc -ne 0 ] && echo yes || echo no)" "yes"
eq "...and its 1st line was rolled back" "$(q -c "SELECT \"quantityDispatched\" FROM crafttrack_sample_items WHERE id='i2'")" "0"

# 3) per-order dispatch counter: 10 parallel increments yield 10 distinct numbers
cat > "$TMP/ctr.sql" <<'SQL'
UPDATE crafttrack_sample_orders SET "lastDispatchNumber" = "lastDispatchNumber" + 1 WHERE id = 'oq' RETURNING "lastDispatchNumber";
SQL
rm -f "$TMP/ctr.out"; pids=(); for i in $(seq 1 10); do "${PSQL[@]}" -d t -f "$TMP/ctr.sql" >>"$TMP/ctr.out" 2>&1 & pids+=($!); done; for p in "${pids[@]}"; do wait "$p"; done
eq "dispatch counter handed out 1..10 with no duplicate" "$(sort -n "$TMP/ctr.out" | tr '\n' ' ')" "1 2 3 4 5 6 7 8 9 10 "

# ── consistency queries from the verify script on healthy data ──────────────
eq "dispatched quantity == sum of dispatch lines where lines exist (healthy data)" "$(q -c "SELECT count(*) FROM crafttrack_sample_items i JOIN (SELECT \"sampleItemId\", sum(quantity) s FROM crafttrack_sample_dispatch_items GROUP BY 1) l ON l.\"sampleItemId\"=i.id WHERE i.\"quantityDispatched\" <> l.s")" "1"
q -c "UPDATE crafttrack_sample_items SET \"quantityDispatched\"=2 WHERE id='i1'" >/dev/null
eq "...after aligning the synthetic counter it reports 0 mismatches" "$(q -c "SELECT count(*) FROM crafttrack_sample_items i JOIN (SELECT \"sampleItemId\", sum(quantity) s FROM crafttrack_sample_dispatch_items GROUP BY 1) l ON l.\"sampleItemId\"=i.id WHERE i.\"quantityDispatched\" <> l.s")" "0"

# ── rollback script ─────────────────────────────────────────────────────────
DOWN="$ROOT/prisma/manual/20261212120000_crafttrack_sample_tracking.down.sql"
"${PSQL[@]}" -d t -f "$DOWN" >/dev/null 2>"$TMP/err"; rc=$?
if [ $rc -ne 0 ] && grep -q "Refusing to drop" "$TMP/err"; then ok "down script REFUSES to drop tables that contain data"; else bad "down script refuses with data" "rc=$rc $(head -c 200 "$TMP/err")"; fi
eq "...and nothing was dropped" "$(q -c "SELECT count(*) FROM pg_tables WHERE tablename LIKE 'crafttrack_sample_%'")" "12"
sed "s/^BEGIN;/BEGIN; SET LOCAL crafttrack.allow_sample_data_loss = 'yes';/" "$DOWN" > "$TMP/down-opt.sql"
"${PSQL[@]}" -d t -f "$TMP/down-opt.sql" >/dev/null 2>"$TMP/err" && ok "down script runs with explicit opt-in" || bad "down script with opt-in" "$(head -c 300 "$TMP/err")"
eq "all sample tables and enums are gone" "$(q -c "SELECT (SELECT count(*) FROM pg_tables WHERE tablename LIKE 'crafttrack_sample_%') || '/' || (SELECT count(*) FROM pg_type WHERE typname LIKE 'Sample%')")" "0/0"
eq "rollback leaves no sample constraint, index or table behind" "$(q -c "SELECT (SELECT count(*) FROM pg_constraint WHERE conname LIKE 'crafttrack_sample_%') || '/' || (SELECT count(*) FROM pg_indexes WHERE indexname LIKE 'crafttrack_sample_%') || '/' || (SELECT count(*) FROM pg_class WHERE relname LIKE 'crafttrack_sample_%')")" "0/0/0"
eq "production tracking data untouched by rollback" "$(q -c "$COUNTS_SQL")" "$BEFORE_COUNTS"
eq "production tracking definitions untouched by rollback" "$(q -c "$SCHEMA_SQL")" "$BEFORE_SCHEMA"
"${PSQL[@]}" -d t -f "$ROOT/prisma/manual/crafttrack-sample-tracking-preflight.sql" >/dev/null 2>&1 && ok "preflight passes again after rollback" || bad "preflight after rollback"
"${PSQL[@]}" -d t -f "$ROOT/prisma/migrations/20261212120000_crafttrack_sample_tracking/migration.sql" >/dev/null 2>"$TMP/err" && ok "migration re-applies cleanly after rollback" || bad "re-apply" "$(head -c 300 "$TMP/err")"
eq "re-applied: 12 tables, RLS 12/12" "$(q -c "SELECT count(*) || '/' || count(*) FILTER (WHERE relrowsecurity) FROM pg_class WHERE relkind='r' AND relname LIKE 'crafttrack_sample_%'")" "12/12"
eq "re-applied: production tracking still unchanged" "$(q -c "$SCHEMA_SQL")" "$BEFORE_SCHEMA"

echo
echo "RESULT: $PASS passed, $FAILN failed"
[ "$FAILN" -eq 0 ]
