-- READ-ONLY verification AFTER applying 20261212120000_crafttrack_sample_tracking.
-- Changes nothing. Every query states its expected result.

-- 1. Expect 12 rows: owner = postgres, rls_enabled = true, rls_forced = false, policies = 0
SELECT c.relname AS table_name, pg_get_userbyid(c.relowner) AS owner,
       c.relrowsecurity AS rls_enabled, c.relforcerowsecurity AS rls_forced,
       (SELECT count(*) FROM pg_policies p WHERE p.schemaname = current_schema() AND p.tablename = c.relname) AS policies
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = current_schema() AND c.relkind = 'r' AND c.relname IN ('crafttrack_sample_orders','crafttrack_sample_number_sequences','crafttrack_sample_items','crafttrack_sample_stages','crafttrack_sample_updates','crafttrack_sample_media','crafttrack_sample_quality_checks','crafttrack_sample_dispatches','crafttrack_sample_dispatch_items','crafttrack_sample_evaluations','crafttrack_sample_events','crafttrack_sample_notifications')
ORDER BY 1;

-- 2. Expect ZERO rows: no privilege of any kind left for anon / authenticated / PUBLIC on the 12 tables
SELECT c.relname AS table_name, CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END AS grantee, a.privilege_type
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
CROSS JOIN LATERAL aclexplode(c.relacl) a
WHERE n.nspname = current_schema() AND c.relkind = 'r' AND c.relname IN ('crafttrack_sample_orders','crafttrack_sample_number_sequences','crafttrack_sample_items','crafttrack_sample_stages','crafttrack_sample_updates','crafttrack_sample_media','crafttrack_sample_quality_checks','crafttrack_sample_dispatches','crafttrack_sample_dispatch_items','crafttrack_sample_evaluations','crafttrack_sample_events','crafttrack_sample_notifications')
  AND (a.grantee = 0 OR pg_get_userbyid(a.grantee) IN ('anon', 'authenticated'));

-- 3. Expect all anon_* / authenticated_* false and postgres_crud true
SELECT c.relname AS table_name,
       has_table_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') AS anon_any,
       has_table_privilege('authenticated', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') AS authenticated_any,
       has_table_privilege('postgres', c.oid, 'SELECT') AND has_table_privilege('postgres', c.oid, 'INSERT')
         AND has_table_privilege('postgres', c.oid, 'UPDATE') AND has_table_privilege('postgres', c.oid, 'DELETE') AS postgres_crud
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = current_schema() AND c.relkind = 'r' AND c.relname IN ('crafttrack_sample_orders','crafttrack_sample_number_sequences','crafttrack_sample_items','crafttrack_sample_stages','crafttrack_sample_updates','crafttrack_sample_media','crafttrack_sample_quality_checks','crafttrack_sample_dispatches','crafttrack_sample_dispatch_items','crafttrack_sample_evaluations','crafttrack_sample_events','crafttrack_sample_notifications')
ORDER BY 1;

-- 4. Expect 12 tables, 10 enums
SELECT count(*) AS new_tables FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = current_schema() AND c.relkind = 'r' AND c.relname IN ('crafttrack_sample_orders','crafttrack_sample_number_sequences','crafttrack_sample_items','crafttrack_sample_stages','crafttrack_sample_updates','crafttrack_sample_media','crafttrack_sample_quality_checks','crafttrack_sample_dispatches','crafttrack_sample_dispatch_items','crafttrack_sample_evaluations','crafttrack_sample_events','crafttrack_sample_notifications');
SELECT t.typname, array_agg(e.enumlabel ORDER BY e.enumsortorder) AS labels
FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace JOIN pg_enum e ON e.enumtypid = t.oid
WHERE n.nspname = current_schema() AND t.typname LIKE 'Sample%' GROUP BY 1 ORDER BY 1;
-- expect SampleEvaluationDecision = {APPROVED,NOT_APPROVED} exactly (no revision value anywhere),
-- SampleWorkflow = {CUSTOMER_REQUEST,READY_DISPATCH}, SampleStageKey has 8 values.

-- 5. Foreign keys. Expect: customer = RESTRICT (r); dispatch_items -> items = RESTRICT (r); notifications.updateId = SET NULL (n); all others CASCADE (c)
SELECT conrelid::regclass AS table_name, conname, confdeltype AS on_delete, convalidated
FROM pg_constraint WHERE contype = 'f' AND conrelid::regclass::text LIKE 'crafttrack_sample_%' ORDER BY 1, 2;

-- 6. Expect the UNIQUE index on sampleNumber plus the format CHECK
SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'crafttrack_sample_orders' AND indexname = 'crafttrack_sample_orders_sampleNumber_key';
SELECT conname, pg_get_constraintdef(oid) FROM pg_constraint
WHERE conrelid = 'crafttrack_sample_orders'::regclass AND contype = 'c' ORDER BY 1;

-- 7. Expect 0 rows in every new table right after the migration
SELECT 'crafttrack_sample_orders' AS t, count(*) FROM crafttrack_sample_orders
UNION ALL SELECT 'crafttrack_sample_number_sequences', count(*) FROM crafttrack_sample_number_sequences
UNION ALL SELECT 'crafttrack_sample_items', count(*) FROM crafttrack_sample_items
UNION ALL SELECT 'crafttrack_sample_dispatches', count(*) FROM crafttrack_sample_dispatches
UNION ALL SELECT 'crafttrack_sample_evaluations', count(*) FROM crafttrack_sample_evaluations;

-- 8. Re-run pre-flight query 4: every existing production-tracking count must equal the value recorded BEFORE.
SELECT 'crafttrack_customers' AS t, count(*) FROM crafttrack_customers
UNION ALL SELECT 'crafttrack_orders', count(*) FROM crafttrack_orders
UNION ALL SELECT 'crafttrack_journeys', count(*) FROM crafttrack_journeys
UNION ALL SELECT 'crafttrack_journey_stages', count(*) FROM crafttrack_journey_stages
UNION ALL SELECT 'crafttrack_production_updates', count(*) FROM crafttrack_production_updates
UNION ALL SELECT 'crafttrack_notifications', count(*) FROM crafttrack_notifications
UNION ALL SELECT 'crafttrack_admin_users', count(*) FROM crafttrack_admin_users;

-- 9. Expect ZERO rows (data consistency, useful once the feature is in use):
--    a) an item's quantityDispatched must equal the sum of its dispatch lines
SELECT i.id, i."quantityDispatched", coalesce(sum(d.quantity),0) AS lines
FROM crafttrack_sample_items i LEFT JOIN crafttrack_sample_dispatch_items d ON d."sampleItemId" = i.id
GROUP BY i.id HAVING i."quantityDispatched" <> coalesce(sum(d.quantity),0);
--    b) media must belong to the same sample order as its parent update / item / dispatch
SELECT m.id FROM crafttrack_sample_media m
LEFT JOIN crafttrack_sample_updates u ON u.id = m."updateId"
LEFT JOIN crafttrack_sample_items i ON i.id = m."sampleItemId"
LEFT JOIN crafttrack_sample_dispatches d ON d.id = m."dispatchId"
WHERE coalesce(u."sampleOrderId", i."sampleOrderId", d."sampleOrderId") <> m."sampleOrderId";
--    c) dispatch lines must reference an item of the same order as the dispatch
SELECT l.id FROM crafttrack_sample_dispatch_items l
JOIN crafttrack_sample_dispatches d ON d.id = l."dispatchId" JOIN crafttrack_sample_items i ON i.id = l."sampleItemId"
WHERE d."sampleOrderId" <> i."sampleOrderId";
--    d) dispatch lines must carry the same sampleOrderId as BOTH their dispatch and their item (the composite FKs make this impossible to violate)
SELECT l.id FROM crafttrack_sample_dispatch_items l
JOIN crafttrack_sample_dispatches d ON d.id = l."dispatchId" JOIN crafttrack_sample_items i ON i.id = l."sampleItemId"
WHERE l."sampleOrderId" <> d."sampleOrderId" OR l."sampleOrderId" <> i."sampleOrderId";
--    e) every stage row must carry its order's workflow and one of that workflow's own stages
SELECT s.id FROM crafttrack_sample_stages s JOIN crafttrack_sample_orders o ON o.id = s."sampleOrderId"
WHERE s.workflow <> o.workflow
   OR (o.workflow = 'READY_DISPATCH'   AND s.stage NOT IN ('SAMPLES_BEING_SENT','READY_TO_DISPATCH','DISPATCHED'))
   OR (o.workflow = 'CUSTOMER_REQUEST' AND s.stage NOT IN ('ORDER_RECEIVED','PREPARATION','QUALITY_CHECK','READY_FOR_DISPATCH','DISPATCHED','CLIENT_EVALUATION'));
--    f) sentAt must be set exactly when status = SENT (never for PENDING or FAILED)
SELECT id, status, "sentAt" FROM crafttrack_sample_notifications WHERE (status = 'SENT') <> ("sentAt" IS NOT NULL);

-- 10. Order-isolation foreign keys. Expect 5 rows, each definition listing ("...Id","sampleOrderId") -> (id, sampleOrderId),
--     plus the stages -> orders (sampleOrderId, workflow) key and the notification CHECK:
SELECT conname, pg_get_constraintdef(oid) AS definition FROM pg_constraint
WHERE conname IN ('crafttrack_sample_dispatch_items_dispatchId_fkey','crafttrack_sample_dispatch_items_sampleItemId_fkey',
                  'crafttrack_sample_media_updateId_fkey','crafttrack_sample_media_sampleItemId_fkey','crafttrack_sample_media_dispatchId_fkey',
                  'crafttrack_sample_stages_sampleOrderId_fkey','crafttrack_sample_stages_workflow_stage_check','crafttrack_sample_notifications_sent_check','crafttrack_sample_updates_stage_check')
ORDER BY 1;
-- expect 9 rows. The three composite unique indexes they depend on (expect 3 rows):
SELECT indexname FROM pg_indexes WHERE indexname IN ('crafttrack_sample_items_id_sampleOrderId_key','crafttrack_sample_updates_id_sampleOrderId_key','crafttrack_sample_dispatches_id_sampleOrderId_key') ORDER BY 1;

-- 11. Expect ZERO rows: no progress update may use a Ready Sample Dispatch stage
SELECT id, stage FROM crafttrack_sample_updates WHERE stage NOT IN ('ORDER_RECEIVED','PREPARATION','QUALITY_CHECK','READY_FOR_DISPATCH','DISPATCHED','CLIENT_EVALUATION');
