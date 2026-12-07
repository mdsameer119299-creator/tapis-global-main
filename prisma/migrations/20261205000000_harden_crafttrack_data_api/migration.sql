-- Security hardening: close Supabase Data API (PostgREST / GraphQL) access to
-- the CraftTrack tables and the Prisma migration history.
--
-- Found by audit (2026-12-07): RLS disabled on all 12 tables, no policies, and
-- the Data API roles `anon` and `authenticated` holding every table privilege
-- (SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER). Anyone with
-- the project's anon key could read or change CraftTrack data.
--
-- What this migration does (and nothing else):
--   1. Enables row-level security on the 11 CraftTrack tables and on
--      _prisma_migrations. No policies are created, so roles other than the
--      table owner see no rows. FORCE ROW LEVEL SECURITY is NOT used: the
--      owner (postgres, the role Prisma connects as) keeps full access.
--   2. Revokes ALL table privileges (incl. TRUNCATE, REFERENCES, TRIGGER)
--      from anon and authenticated on those 12 tables, and ALL privileges on
--      any sequence owned by them (today there are none: every id is text).
--   3. Removes the default privileges that would grant anon/authenticated
--      access to tables and sequences that postgres creates later (the
--      dashboard's "Automatically expose new tables"): both the
--      schema-specific defaults (present today) and any global defaults (none
--      today; a schema-specific REVOKE cannot cancel a global GRANT, so both
--      are revoked). Function defaults are deliberately NOT changed here: see
--      docs/CRAFTTRACK-FUNCTION-PRIVILEGES-DECISION.md.
--
-- Not touched: table structure, data, indexes, foreign keys, enums, ownership,
-- the postgres and service_role roles, PUBLIC, functions and function
-- defaults, default privileges of any role other than postgres, and every
-- Supabase-managed schema (auth, storage, realtime, graphql, extensions, ...).
--
-- Safe to run more than once: ENABLE ROW LEVEL SECURITY, REVOKE and
-- ALTER DEFAULT PRIVILEGES ... REVOKE are all idempotent. Steps that depend on
-- Supabase roles, or on _prisma_migrations, are skipped where those do not
-- exist (e.g. a plain local Postgres used by scripts/enquiry-queue-sql.test.sh).
--
-- Rollback:      prisma/manual/20261205000000_harden_crafttrack_data_api.down.sql
-- Before apply:  prisma/manual/crafttrack-hardening-preflight.sql (read-only)
-- After apply:   prisma/manual/crafttrack-hardening-verify.sql    (read-only)

-- EnableRowLevelSecurity
ALTER TABLE "crafttrack_customers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "crafttrack_orders" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "crafttrack_journey_templates" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "crafttrack_template_stages" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "crafttrack_journeys" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "crafttrack_journey_stages" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "crafttrack_journey_media" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "crafttrack_journey_messages" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "crafttrack_stage_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "crafttrack_notifications" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "crafttrack_admin_users" ENABLE ROW LEVEL SECURITY;

-- RevokeDataApiAccess
DO $$
DECLARE
  target_tables CONSTANT text[] := ARRAY[
    'crafttrack_customers',
    'crafttrack_orders',
    'crafttrack_journey_templates',
    'crafttrack_template_stages',
    'crafttrack_journeys',
    'crafttrack_journey_stages',
    'crafttrack_journey_media',
    'crafttrack_journey_messages',
    'crafttrack_stage_events',
    'crafttrack_notifications',
    'crafttrack_admin_users',
    '_prisma_migrations'
  ];
  api_roles CONSTANT text[] := ARRAY['anon', 'authenticated'];
  api_role text;
  tbl text;
  seq regclass;
BEGIN
  -- _prisma_migrations exists wherever Prisma applied the migrations.
  IF to_regclass(format('%I.%I', current_schema(), '_prisma_migrations')) IS NOT NULL THEN
    EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', current_schema(), '_prisma_migrations');
  END IF;

  FOREACH api_role IN ARRAY api_roles LOOP
    -- Not a Supabase database (no Data API roles): nothing to revoke.
    CONTINUE WHEN NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = api_role);

    FOREACH tbl IN ARRAY target_tables LOOP
      CONTINUE WHEN to_regclass(format('%I.%I', current_schema(), tbl)) IS NULL;
      EXECUTE format('REVOKE ALL PRIVILEGES ON TABLE %I.%I FROM %I', current_schema(), tbl, api_role);
    END LOOP;

    FOR seq IN
      SELECT s.oid::regclass
      FROM pg_class s
      JOIN pg_depend d ON d.classid = 'pg_class'::regclass AND d.objid = s.oid AND d.deptype IN ('a', 'i')
      JOIN pg_class t ON t.oid = d.refobjid
      WHERE s.relkind = 'S'
        AND t.relnamespace = to_regnamespace(current_schema())
        AND t.relname = ANY (target_tables)
    LOOP
      EXECUTE format('REVOKE ALL PRIVILEGES ON SEQUENCE %s FROM %I', seq, api_role);
    END LOOP;

    -- Future tables/sequences created by postgres: schema-specific defaults
    -- for this schema, then global defaults (a schema-specific REVOKE cannot
    -- cancel a global GRANT). Both are no-ops where nothing was granted.
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'postgres')
       AND pg_has_role(current_user, 'postgres', 'MEMBER') THEN
      EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA %I REVOKE ALL PRIVILEGES ON TABLES FROM %I', current_schema(), api_role);
      EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA %I REVOKE ALL PRIVILEGES ON SEQUENCES FROM %I', current_schema(), api_role);
      EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE postgres REVOKE ALL PRIVILEGES ON TABLES FROM %I', api_role);
      EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE postgres REVOKE ALL PRIVILEGES ON SEQUENCES FROM %I', api_role);
    END IF;
  END LOOP;
END
$$;
