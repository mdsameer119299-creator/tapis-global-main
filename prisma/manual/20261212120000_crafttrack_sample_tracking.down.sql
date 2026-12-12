-- ROLLBACK of 20261212120000_crafttrack_sample_tracking. NOT run automatically.
--
-- Drops only the 12 new sample tables (with all their constraints, composite keys and indexes) and 10 new enums. Production tracking is
-- unaffected. Because it DESTROYS sample data, it refuses to run when any
-- sample order exists unless you explicitly opt in for this transaction:
--     SET LOCAL crafttrack.allow_sample_data_loss = 'yes';   (inside the BEGIN)
-- After running it, also delete the row for this migration from _prisma_migrations
-- (only if it was recorded), and run prisma/manual/crafttrack-sample-tracking-preflight.sql
-- to confirm the objects are gone.

BEGIN;

DO $$
BEGIN
  IF to_regclass('crafttrack_sample_orders') IS NOT NULL
     AND EXISTS (SELECT 1 FROM crafttrack_sample_orders)
     AND coalesce(current_setting('crafttrack.allow_sample_data_loss', true), '') <> 'yes' THEN
    RAISE EXCEPTION 'Refusing to drop sample tables: they contain data. Set crafttrack.allow_sample_data_loss = ''yes'' in this transaction to confirm.';
  END IF;
END $$;

DROP TABLE IF EXISTS "crafttrack_sample_notifications";
DROP TABLE IF EXISTS "crafttrack_sample_events";
DROP TABLE IF EXISTS "crafttrack_sample_evaluations";
DROP TABLE IF EXISTS "crafttrack_sample_dispatch_items";
DROP TABLE IF EXISTS "crafttrack_sample_media";
DROP TABLE IF EXISTS "crafttrack_sample_dispatches";
DROP TABLE IF EXISTS "crafttrack_sample_quality_checks";
DROP TABLE IF EXISTS "crafttrack_sample_updates";
DROP TABLE IF EXISTS "crafttrack_sample_stages";
DROP TABLE IF EXISTS "crafttrack_sample_items";
DROP TABLE IF EXISTS "crafttrack_sample_orders";
DROP TABLE IF EXISTS "crafttrack_sample_number_sequences";

DROP TYPE IF EXISTS "SampleNotificationStatus";
DROP TYPE IF EXISTS "SampleNotificationType";
DROP TYPE IF EXISTS "SampleEventType";
DROP TYPE IF EXISTS "SampleEvaluationDecision";
DROP TYPE IF EXISTS "SampleQualityResult";
DROP TYPE IF EXISTS "SampleMediaKind";
DROP TYPE IF EXISTS "SampleType";
DROP TYPE IF EXISTS "SampleStageStatus";
DROP TYPE IF EXISTS "SampleStageKey";
DROP TYPE IF EXISTS "SampleWorkflow";

COMMIT;
