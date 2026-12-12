#!/usr/bin/env bash
# Applies the repo migrations + this proposal to a THROWAWAY local PostgreSQL (unix socket, temp dir) and probes the constraints.
# Never reads .env, never touches Staging/Production. Usage: bash docs/crafttrack/sample-tracking-v2-proposal/validate-local.sh
set -u
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"; ROOT="$(cd "$HERE/../../.." && pwd)"
PGB="${PG_BIN:-$(ls -d /usr/lib/postgresql/*/bin | sort -V | tail -1)}"
for v in PGHOST PGPORT PGUSER PGPASSWORD PGDATABASE DATABASE_URL; do unset $v; done
T=$(mktemp -d /tmp/v2pg.XXXX); chmod 755 $T; R=""; if [ "$(id -u)" = 0 ]; then R="runuser -u postgres --"; chown postgres $T; fi
mkdir $T/s; [ -n "$R" ] && chown postgres $T/s
trap '$R $PGB/pg_ctl -D $T/d -m immediate stop >/dev/null 2>&1; rm -rf $T' EXIT
$R $PGB/initdb -D $T/d -U postgres --auth=trust >/dev/null 2>&1
$R $PGB/pg_ctl -D $T/d -o "-c listen_addresses='' -c unix_socket_directories='$T/s'" -w -l $T/log start >/dev/null 2>&1
P="$PGB/psql -h $T/s -U postgres -X -q -At -v ON_ERROR_STOP=1"
$P -d postgres -c "CREATE DATABASE t" >/dev/null
$P -d t -c "CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN;" >/dev/null
for d in 20260718182440_init 20261205000000_harden_crafttrack_data_api 20261207090000_crafttrack_admin_password_reset 20261207110000_crafttrack_production_updates_and_order_specs; do $P -d t -f $ROOT/prisma/migrations/$d/migration.sql >/dev/null 2>$T/e || { echo "FAIL existing migration $d"; exit 1; }; done
BEFORE=$($P -d t -c "SELECT md5(string_agg(table_name||column_name||data_type,',' ORDER BY table_name,ordinal_position)) FROM information_schema.columns WHERE table_schema='public'")
$P -d t -f $HERE/migration.sql >/dev/null 2>$T/e && echo "ok   proposal migration applies" || { echo "FAIL proposal: $(cat $T/e)"; exit 1; }
FAILS=0
t() { out=$($P -d t -c "$2" 2>&1); rc=$?
  if [ "$3" = ok ]; then [ $rc = 0 ] && echo "ok   $1" || { echo "FAIL $1 :: ${out:0:140}"; FAILS=$((FAILS+1)); }
  else if [ $rc != 0 ] && echo "$out" | grep -qiE "$3"; then echo "ok   $1"; else echo "FAIL $1 (rc=$rc ${out:0:100})"; FAILS=$((FAILS+1)); fi; fi; }
$P -d t -c "INSERT INTO crafttrack_customers(id,name,email,\"createdAt\") VALUES('c1','n','e@x.test',now());
INSERT INTO crafttrack_sample_orders(id,\"sampleNumber\",\"customerId\",\"updatedAt\") VALUES('o1','TGI-SMP-2026-0001','c1',now());" >/dev/null
IT='INSERT INTO crafttrack_sample_items(id,"sampleOrderId","sampleType","productName",sourcing,"quantityRequested",'
t "new-preparation item" "$IT\"updatedAt\") VALUES('i1','o1','HAND_TUFTED','Rug','NEW_PREPARATION',5,now());" ok
t "existing ready item with note" "$IT\"readyNote\",\"updatedAt\") VALUES('i2','o1','JUTE','Mat','EXISTING_READY',2,'Showroom, good condition',now());" ok
t "existing ready without note rejected" "$IT\"updatedAt\") VALUES('i3','o1','JUTE','Mat','EXISTING_READY',2,now());" "check constraint"
t "new item with a ready note rejected" "$IT\"readyNote\",\"updatedAt\") VALUES('i4','o1','JUTE','Mat','NEW_PREPARATION',2,'x',now());" "check constraint"
t "CUSTOM needs a label" "$IT\"updatedAt\") VALUES('i5','o1','CUSTOM','Mat','NEW_PREPARATION',1,now());" "check constraint"
t "CUSTOM with label ok" "$IT\"customTypeLabel\",\"updatedAt\") VALUES('i6','o1','CUSTOM','Mat','NEW_PREPARATION',1,'Cushion',now());" ok
t "all seven sample types accepted" "INSERT INTO crafttrack_sample_items(id,\"sampleOrderId\",\"sampleType\",\"productName\",sourcing,\"quantityRequested\",\"updatedAt\") SELECT 'ty'||x,'o1',x::\"SampleType\",'p','NEW_PREPARATION',1,now() FROM unnest(ARRAY['MACHINE_MADE','HAND_TUFTED','HAND_KNOTTED','JUTE','COLOUR_YARN','MATERIAL']) x;" ok
t "quantity 0 rejected" "$IT\"updatedAt\") VALUES('i7','o1','JUTE','Mat','NEW_PREPARATION',0,now());" "check constraint"
t "dispatched cannot exceed requested" "UPDATE crafttrack_sample_items SET \"quantityDispatched\"=6 WHERE id='i1';" "check constraint"
DS='INSERT INTO crafttrack_sample_dispatches(id,"sampleOrderId","dispatchNumber",reference,"courierName","trackingNumber","dispatchedAt","recordedBy","updatedAt")'
t "dispatch D01" "$DS VALUES('d1','o1',1,'TGI-SMP-2026-0001-D01','DHL','AWB1',now(),'a',now());" ok
t "dispatch D02 on the same order" "$DS VALUES('d2','o1',2,'TGI-SMP-2026-0001-D02','FedEx','AWB2',now(),'a',now());" ok
t "duplicate reference rejected" "$DS VALUES('d3','o1',3,'TGI-SMP-2026-0001-D01','UPS','A3',now(),'a',now());" "duplicate key"
t "duplicate dispatch number rejected" "$DS VALUES('d4','o1',1,'TGI-SMP-2026-0001-D09','UPS','A3',now(),'a',now());" "duplicate key"
t "bad reference format rejected" "$DS VALUES('d5','o1',5,'TGI-SMP-2026-0001-X1','UPS','A3',now(),'a',now());" "check constraint"
t "blank AWB rejected" "$DS VALUES('d6','o1',6,'TGI-SMP-2026-0001-D06','UPS',' ',now(),'a',now());" "check constraint"
t "delivery before dispatch rejected" "UPDATE crafttrack_sample_dispatches SET \"actualDeliveryAt\"=now()-interval '2 days' WHERE id='d1';" "check constraint"
t "delivery after dispatch ok" "UPDATE crafttrack_sample_dispatches SET \"actualDeliveryAt\"=now()+interval '1 day' WHERE id='d1';" ok
t "dispatch line" "INSERT INTO crafttrack_sample_dispatch_items(id,\"dispatchId\",\"sampleItemId\",quantity) VALUES('l1','d1','i1',2);" ok
t "same item twice in one dispatch rejected" "INSERT INTO crafttrack_sample_dispatch_items(id,\"dispatchId\",\"sampleItemId\",quantity) VALUES('l2','d1','i1',1);" "duplicate key"
t "same item in a later dispatch ok" "INSERT INTO crafttrack_sample_dispatch_items(id,\"dispatchId\",\"sampleItemId\",quantity) VALUES('l3','d2','i1',2);" ok
t "zero-quantity line rejected" "INSERT INTO crafttrack_sample_dispatch_items(id,\"dispatchId\",\"sampleItemId\",quantity) VALUES('l4','d2','i2',0);" "check constraint"
t "shipped item cannot be deleted" "DELETE FROM crafttrack_sample_items WHERE id='i1';" "foreign key|violates"
t "quality check PASS" "INSERT INTO crafttrack_sample_quality_checks(id,\"sampleOrderId\",result,\"checkedBy\") VALUES('q1','o1','PASS','a');" ok
t "quality result only PASS/FAIL" "INSERT INTO crafttrack_sample_quality_checks(id,\"sampleOrderId\",result,\"checkedBy\") VALUES('q2','o1','MAYBE','a');" "invalid input value"
t "closing needs evaluation request + outcome" "UPDATE crafttrack_sample_orders SET \"closedAt\"=now(),outcome='APPROVED' WHERE id='o1';" "check constraint"
t "request evaluation" "UPDATE crafttrack_sample_orders SET \"evaluationRequestedAt\"=now(),\"evaluationRequestedBy\"='a' WHERE id='o1';" ok
t "REVISION is not an enum value" "INSERT INTO crafttrack_sample_evaluations(id,\"sampleOrderId\",decision,\"submittedByCustomerId\") VALUES('e1','o1','REVISION','c1');" "invalid input value"
t "rating 6 rejected" "INSERT INTO crafttrack_sample_evaluations(id,\"sampleOrderId\",decision,rating,\"submittedByCustomerId\") VALUES('e1','o1','APPROVED',6,'c1');" "check constraint"
t "evaluation, rating/feedback optional" "INSERT INTO crafttrack_sample_evaluations(id,\"sampleOrderId\",decision,\"submittedByCustomerId\") VALUES('e1','o1','NOT_APPROVED','c1');" ok
t "second evaluation rejected" "INSERT INTO crafttrack_sample_evaluations(id,\"sampleOrderId\",decision,\"submittedByCustomerId\") VALUES('e2','o1','APPROVED','c1');" "duplicate key"
t "customer with samples cannot be deleted" "DELETE FROM crafttrack_customers WHERE id='c1';" "foreign key|violates"
t "anon denied" "SET ROLE anon; SELECT * FROM crafttrack_sample_items;" "permission denied"
t "authenticated denied" "SET ROLE authenticated; SELECT * FROM crafttrack_sample_dispatches;" "permission denied"
TBL=$($P -d t -c "SELECT count(*) FROM pg_tables WHERE tablename LIKE 'crafttrack_sample_%'"); RLS=$($P -d t -c "SELECT count(*) FROM pg_class WHERE relname LIKE 'crafttrack_sample_%' AND relkind='r' AND relrowsecurity AND NOT relforcerowsecurity")
POL=$($P -d t -c "SELECT count(*) FROM pg_policies WHERE tablename LIKE 'crafttrack_sample_%'"); ACL=$($P -d t -c "SELECT count(*) FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a WHERE c.relname LIKE 'crafttrack_sample_%' AND (a.grantee=0 OR pg_get_userbyid(a.grantee) IN ('anon','authenticated'))")
[ "$TBL/$RLS/$POL/$ACL" = "12/12/0/0" ] && echo "ok   12 tables, RLS on all, 0 policies, 0 public grants" || { echo "FAIL hardening $TBL/$RLS/$POL/$ACL"; FAILS=$((FAILS+1)); }
$P -d t -c "SELECT 1" >/dev/null
echo "failures: $FAILS"; [ $FAILS = 0 ]
