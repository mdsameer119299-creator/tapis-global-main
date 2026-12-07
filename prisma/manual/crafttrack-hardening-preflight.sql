-- READ-ONLY snapshot. Run BEFORE applying 20261205000000_harden_crafttrack_data_api
-- and SAVE ALL OUTPUT (e.g. psql -X -tA -f this-file > preflight-<date>.txt).
-- Changes nothing. Section 7 prints the exact restore (rollback) SQL for
-- everything the migration can change; save those lines as their own .sql file.

-- 1. Server, role and schema the snapshot was taken with
SELECT 'server_version_num' AS item, current_setting('server_version_num') AS value
UNION ALL SELECT 'current_user', current_user::text
UNION ALL SELECT 'current_schema', current_schema();

-- 2. RLS state, owner and policy count of the 12 tables
SELECT c.relname AS table_name, pg_get_userbyid(c.relowner) AS owner,
       c.relrowsecurity AS rls_enabled, c.relforcerowsecurity AS rls_forced,
       (SELECT count(*) FROM pg_policies p WHERE p.schemaname = current_schema() AND p.tablename = c.relname) AS policies
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = current_schema() AND c.relkind = 'r' AND c.relname = ANY (ARRAY['crafttrack_customers','crafttrack_orders','crafttrack_journey_templates','crafttrack_template_stages','crafttrack_journeys','crafttrack_journey_stages','crafttrack_journey_media','crafttrack_journey_messages','crafttrack_stage_events','crafttrack_notifications','crafttrack_admin_users','_prisma_migrations'])
ORDER BY 1;

-- 3. Raw ACLs (relacl) of the 12 tables and of any sequence they own
SELECT c.relname AS object_name, c.relkind::text AS kind, coalesce(c.relacl::text, 'NULL (built-in owner-only default)') AS relacl
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = current_schema() AND c.relkind IN ('r', 'S') AND (c.relname = ANY (ARRAY['crafttrack_customers','crafttrack_orders','crafttrack_journey_templates','crafttrack_template_stages','crafttrack_journeys','crafttrack_journey_stages','crafttrack_journey_media','crafttrack_journey_messages','crafttrack_stage_events','crafttrack_notifications','crafttrack_admin_users','_prisma_migrations'])
       OR (c.relkind = 'S' AND EXISTS (SELECT 1 FROM pg_depend d JOIN pg_class t ON t.oid = d.refobjid
                                       WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype IN ('a', 'i')
                                         AND t.relname = ANY (ARRAY['crafttrack_customers','crafttrack_orders','crafttrack_journey_templates','crafttrack_template_stages','crafttrack_journeys','crafttrack_journey_stages','crafttrack_journey_media','crafttrack_journey_messages','crafttrack_stage_events','crafttrack_notifications','crafttrack_admin_users','_prisma_migrations']))))
ORDER BY 1;

-- 4. The same privileges, one row each: grantee, grantor, privilege (incl. PostgreSQL 17 MAINTAIN), grant option
SELECT c.relname AS object_name,
       CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END AS grantee,
       pg_get_userbyid(a.grantor) AS grantor, a.privilege_type, a.is_grantable
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
CROSS JOIN LATERAL aclexplode(c.relacl) a
WHERE n.nspname = current_schema() AND c.relkind IN ('r', 'S') AND (c.relname = ANY (ARRAY['crafttrack_customers','crafttrack_orders','crafttrack_journey_templates','crafttrack_template_stages','crafttrack_journeys','crafttrack_journey_stages','crafttrack_journey_media','crafttrack_journey_messages','crafttrack_stage_events','crafttrack_notifications','crafttrack_admin_users','_prisma_migrations'])
       OR (c.relkind = 'S' AND EXISTS (SELECT 1 FROM pg_depend d JOIN pg_class t ON t.oid = d.refobjid
                                       WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype IN ('a', 'i')
                                         AND t.relname = ANY (ARRAY['crafttrack_customers','crafttrack_orders','crafttrack_journey_templates','crafttrack_template_stages','crafttrack_journeys','crafttrack_journey_stages','crafttrack_journey_media','crafttrack_journey_messages','crafttrack_stage_events','crafttrack_notifications','crafttrack_admin_users','_prisma_migrations']))))
ORDER BY 1, 2, 4;

-- 5. ALL default privileges, GLOBAL and per schema, raw
SELECT pg_get_userbyid(d.defaclrole) AS for_role,
       CASE WHEN d.defaclnamespace = 0 THEN 'GLOBAL' ELSE (SELECT nspname FROM pg_namespace WHERE oid = d.defaclnamespace) END AS scope,
       d.defaclobjtype::text AS object_type, d.defaclacl::text AS acl
FROM pg_default_acl d
ORDER BY 1, 2, 3;

-- 6. The same default privileges, one row each (incl. grant options)
SELECT pg_get_userbyid(d.defaclrole) AS for_role,
       CASE WHEN d.defaclnamespace = 0 THEN 'GLOBAL' ELSE (SELECT nspname FROM pg_namespace WHERE oid = d.defaclnamespace) END AS scope,
       CASE d.defaclobjtype WHEN 'r' THEN 'TABLES' WHEN 'S' THEN 'SEQUENCES' WHEN 'f' THEN 'FUNCTIONS' WHEN 'T' THEN 'TYPES' WHEN 'n' THEN 'SCHEMAS' ELSE d.defaclobjtype::text END AS object_type,
       CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END AS grantee,
       pg_get_userbyid(a.grantor) AS grantor, a.privilege_type, a.is_grantable
FROM pg_default_acl d CROSS JOIN LATERAL aclexplode(d.defaclacl) a
ORDER BY 1, 2, 3, 4, 6;

-- 7. RESTORE SQL: the exact statements that undo the migration on THIS database.
--    Only what the migration can remove is regenerated (RLS that was off;
--    anon/authenticated privileges on the 12 tables and their sequences, with
--    grant options; postgres's TABLES/SEQUENCES default privileges for
--    anon/authenticated, global and for this schema). Nothing else is granted.
--    Run as postgres. A line ending in "-- CHECK grantor" had a different grantor.
SELECT stmt FROM (
  SELECT 1 AS ord, c.relname AS k,
         format('ALTER TABLE %I.%I DISABLE ROW LEVEL SECURITY;', n.nspname, c.relname) AS stmt
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = current_schema() AND c.relkind = 'r' AND c.relname = ANY (ARRAY['crafttrack_customers','crafttrack_orders','crafttrack_journey_templates','crafttrack_template_stages','crafttrack_journeys','crafttrack_journey_stages','crafttrack_journey_media','crafttrack_journey_messages','crafttrack_stage_events','crafttrack_notifications','crafttrack_admin_users','_prisma_migrations']) AND NOT c.relrowsecurity
  UNION ALL
  SELECT 2, c.relname,
         format('GRANT %s ON %s %I.%I TO %I%s;%s',
                string_agg(a.privilege_type, ', ' ORDER BY a.privilege_type),
                CASE c.relkind WHEN 'S' THEN 'SEQUENCE' ELSE 'TABLE' END,
                n.nspname, c.relname, pg_get_userbyid(a.grantee),
                CASE WHEN a.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END,
                CASE WHEN bool_or(pg_get_userbyid(a.grantor) <> 'postgres') THEN ' -- CHECK grantor' ELSE '' END)
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  CROSS JOIN LATERAL aclexplode(c.relacl) a
  WHERE n.nspname = current_schema() AND c.relkind IN ('r', 'S') AND (c.relname = ANY (ARRAY['crafttrack_customers','crafttrack_orders','crafttrack_journey_templates','crafttrack_template_stages','crafttrack_journeys','crafttrack_journey_stages','crafttrack_journey_media','crafttrack_journey_messages','crafttrack_stage_events','crafttrack_notifications','crafttrack_admin_users','_prisma_migrations'])
       OR (c.relkind = 'S' AND EXISTS (SELECT 1 FROM pg_depend d JOIN pg_class t ON t.oid = d.refobjid
                                       WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype IN ('a', 'i')
                                         AND t.relname = ANY (ARRAY['crafttrack_customers','crafttrack_orders','crafttrack_journey_templates','crafttrack_template_stages','crafttrack_journeys','crafttrack_journey_stages','crafttrack_journey_media','crafttrack_journey_messages','crafttrack_stage_events','crafttrack_notifications','crafttrack_admin_users','_prisma_migrations']))))
    AND a.grantee <> 0 AND pg_get_userbyid(a.grantee) IN ('anon', 'authenticated')
  GROUP BY c.relname, c.relkind, n.nspname, a.grantee, a.is_grantable
  UNION ALL
  SELECT 3, coalesce(ns.nspname, ''),
         format('ALTER DEFAULT PRIVILEGES FOR ROLE %I%s GRANT %s ON %s TO %I%s;',
                pg_get_userbyid(d.defaclrole),
                CASE WHEN d.defaclnamespace = 0 THEN '' ELSE format(' IN SCHEMA %I', ns.nspname) END,
                string_agg(a.privilege_type, ', ' ORDER BY a.privilege_type),
                CASE d.defaclobjtype WHEN 'r' THEN 'TABLES' ELSE 'SEQUENCES' END,
                pg_get_userbyid(a.grantee),
                CASE WHEN a.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END)
  FROM pg_default_acl d
  LEFT JOIN pg_namespace ns ON ns.oid = d.defaclnamespace
  CROSS JOIN LATERAL aclexplode(d.defaclacl) a
  WHERE pg_get_userbyid(d.defaclrole) = 'postgres' AND d.defaclobjtype IN ('r', 'S')
    AND (d.defaclnamespace = 0 OR ns.nspname = current_schema())
    AND a.grantee <> 0 AND pg_get_userbyid(a.grantee) IN ('anon', 'authenticated')
  GROUP BY d.defaclrole, d.defaclnamespace, ns.nspname, d.defaclobjtype, a.grantee, a.is_grantable
) restore
ORDER BY ord, k, stmt;
