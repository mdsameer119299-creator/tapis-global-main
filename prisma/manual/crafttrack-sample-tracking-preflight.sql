-- READ-ONLY pre-flight BEFORE applying 20261212120000_crafttrack_sample_tracking.
-- Changes nothing. Run on STAGING first (project ctzefnrapgupdqhvpzns). Every
-- query states its expected result; stop and investigate if any differs.

-- 1. Expect 0 rows: none of the new tables/types may already exist.
SELECT c.relname AS already_exists
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = current_schema() AND c.relname IN ('crafttrack_sample_orders','crafttrack_sample_number_sequences','crafttrack_sample_items','crafttrack_sample_stages','crafttrack_sample_updates','crafttrack_sample_media','crafttrack_sample_quality_checks','crafttrack_sample_dispatches','crafttrack_sample_dispatch_items','crafttrack_sample_evaluations','crafttrack_sample_events','crafttrack_sample_notifications');

SELECT t.typname AS type_already_exists
FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
WHERE n.nspname = current_schema()
  AND t.typname IN ('SampleWorkflow','SampleStageKey','SampleStageStatus','SampleType','SampleMediaKind','SampleQualityResult','SampleEvaluationDecision','SampleEventType','SampleNotificationType','SampleNotificationStatus');

-- 2. Expect exactly the 4 earlier migrations applied (init, harden, admin_password_reset, production_updates) and NO row for this one:
SELECT migration_name, finished_at IS NOT NULL AS applied, rolled_back_at IS NULL AS not_rolled_back
FROM _prisma_migrations ORDER BY migration_name;
-- expect the 4 earlier migrations and no row for 20261212120000_crafttrack_sample_tracking.

-- 3. Expect the table the new foreign key points to: 1 row (crafttrack_customers, primary key id)
SELECT conrelid::regclass AS table_name, conname FROM pg_constraint
WHERE conrelid = 'crafttrack_customers'::regclass AND contype = 'p';

-- 4. Existing production-tracking row counts (record these; they must be IDENTICAL after the migration)
SELECT 'crafttrack_customers' AS t, count(*) FROM crafttrack_customers
UNION ALL SELECT 'crafttrack_orders', count(*) FROM crafttrack_orders
UNION ALL SELECT 'crafttrack_journeys', count(*) FROM crafttrack_journeys
UNION ALL SELECT 'crafttrack_journey_stages', count(*) FROM crafttrack_journey_stages
UNION ALL SELECT 'crafttrack_production_updates', count(*) FROM crafttrack_production_updates
UNION ALL SELECT 'crafttrack_notifications', count(*) FROM crafttrack_notifications
UNION ALL SELECT 'crafttrack_admin_users', count(*) FROM crafttrack_admin_users;

-- 5. Confirm you are on the intended project: current_database() and the server
--    address must match staging, never production.
SELECT current_database() AS db, inet_server_addr() AS server_addr, now() AS checked_at;

-- 6. Expect 0 rows: none of the new constraints / indexes (incl. crafttrack_sample_updates_stage_check) may already exist (they are created together with the tables).
SELECT conname AS constraint_already_exists FROM pg_constraint WHERE conname LIKE 'crafttrack_sample_%';
SELECT indexname AS index_already_exists FROM pg_indexes WHERE indexname LIKE 'crafttrack_sample_%';
