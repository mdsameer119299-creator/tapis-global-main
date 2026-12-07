-- MANUAL ROLLBACK for prisma/migrations/20261205000000_harden_crafttrack_data_api.
-- Not run by Prisma (this folder is outside prisma/migrations).
--
-- WARNING: rolling back RE-OPENS public Data API access to all CraftTrack data.
-- Only use it if the hardening itself breaks something, and only after a backup.
--
-- PREFERRED ROLLBACK: the restore SQL printed by section 7 of
-- crafttrack-hardening-preflight.sql, captured on the target database BEFORE
-- the migration. It reproduces exactly what existed (privileges, grant
-- options, MAINTAIN, global and schema default privileges) and nothing more.
--
-- This file is the FALLBACK for the state confirmed by the 16 Nov 2026 backup
-- and the 2026-12-07 audit of qgltrhszzqtgmaaglbfz: RLS off on all 12 tables,
-- GRANT ALL on them to anon and authenticated, postgres's per-schema (public)
-- TABLES/SEQUENCES defaults granting ALL to anon and authenticated, and NO
-- global default privileges. Use it only if the preflight output matches that.
-- Then record the rollback:
--   npx prisma migrate resolve --rolled-back 20261205000000_harden_crafttrack_data_api

ALTER TABLE "crafttrack_customers" DISABLE ROW LEVEL SECURITY;
ALTER TABLE "crafttrack_orders" DISABLE ROW LEVEL SECURITY;
ALTER TABLE "crafttrack_journey_templates" DISABLE ROW LEVEL SECURITY;
ALTER TABLE "crafttrack_template_stages" DISABLE ROW LEVEL SECURITY;
ALTER TABLE "crafttrack_journeys" DISABLE ROW LEVEL SECURITY;
ALTER TABLE "crafttrack_journey_stages" DISABLE ROW LEVEL SECURITY;
ALTER TABLE "crafttrack_journey_media" DISABLE ROW LEVEL SECURITY;
ALTER TABLE "crafttrack_journey_messages" DISABLE ROW LEVEL SECURITY;
ALTER TABLE "crafttrack_stage_events" DISABLE ROW LEVEL SECURITY;
ALTER TABLE "crafttrack_notifications" DISABLE ROW LEVEL SECURITY;
ALTER TABLE "crafttrack_admin_users" DISABLE ROW LEVEL SECURITY;
ALTER TABLE "_prisma_migrations" DISABLE ROW LEVEL SECURITY;

GRANT ALL PRIVILEGES ON TABLE
  "crafttrack_customers", "crafttrack_orders", "crafttrack_journey_templates", "crafttrack_template_stages",
  "crafttrack_journeys", "crafttrack_journey_stages", "crafttrack_journey_media", "crafttrack_journey_messages",
  "crafttrack_stage_events", "crafttrack_notifications", "crafttrack_admin_users", "_prisma_migrations"
TO anon, authenticated;

-- Only if the preflight snapshot (query 4) showed these default privileges:
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL PRIVILEGES ON TABLES TO anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL PRIVILEGES ON SEQUENCES TO anon, authenticated;
