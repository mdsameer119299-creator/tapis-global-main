-- READ-ONLY verification AFTER applying 20261205000000_harden_crafttrack_data_api.
-- Changes nothing. Every query states its expected result.

-- 1. Expect 12 rows: owner = postgres, rls_enabled = true, rls_forced = false, policies = 0
SELECT c.relname AS table_name, pg_get_userbyid(c.relowner) AS owner,
       c.relrowsecurity AS rls_enabled, c.relforcerowsecurity AS rls_forced,
       (SELECT count(*) FROM pg_policies p WHERE p.schemaname = current_schema() AND p.tablename = c.relname) AS policies
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = current_schema() AND c.relkind = 'r' AND c.relname = ANY (ARRAY['crafttrack_customers','crafttrack_orders','crafttrack_journey_templates','crafttrack_template_stages','crafttrack_journeys','crafttrack_journey_stages','crafttrack_journey_media','crafttrack_journey_messages','crafttrack_stage_events','crafttrack_notifications','crafttrack_admin_users','_prisma_migrations'])
ORDER BY 1;

-- 2. Expect ZERO rows: no privilege of any kind (incl. MAINTAIN, incl. grant options)
--    left for anon / authenticated on the 12 tables or their sequences
SELECT c.relname AS object_name, pg_get_userbyid(a.grantee) AS grantee, a.privilege_type, a.is_grantable
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
CROSS JOIN LATERAL aclexplode(c.relacl) a
WHERE n.nspname = current_schema() AND c.relkind IN ('r', 'S') AND (c.relname = ANY (ARRAY['crafttrack_customers','crafttrack_orders','crafttrack_journey_templates','crafttrack_template_stages','crafttrack_journeys','crafttrack_journey_stages','crafttrack_journey_media','crafttrack_journey_messages','crafttrack_stage_events','crafttrack_notifications','crafttrack_admin_users','_prisma_migrations'])
       OR (c.relkind = 'S' AND EXISTS (SELECT 1 FROM pg_depend d JOIN pg_class t ON t.oid = d.refobjid
                                       WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype IN ('a', 'i')
                                         AND t.relname = ANY (ARRAY['crafttrack_customers','crafttrack_orders','crafttrack_journey_templates','crafttrack_template_stages','crafttrack_journeys','crafttrack_journey_stages','crafttrack_journey_media','crafttrack_journey_messages','crafttrack_stage_events','crafttrack_notifications','crafttrack_admin_users','_prisma_migrations']))))
  AND a.grantee <> 0 AND pg_get_userbyid(a.grantee) IN ('anon', 'authenticated');

-- 3. Expect every anon_* / authenticated_* column false and every postgres_* column true
--    (maintain columns are NULL on PostgreSQL < 17, where MAINTAIN does not exist)
SELECT c.relname AS table_name,
       has_table_privilege('anon', c.oid, 'SELECT') AS anon_select,
       has_table_privilege('anon', c.oid, 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') AS anon_other,
       CASE WHEN current_setting('server_version_num')::int >= 170000 THEN has_table_privilege('anon', c.oid, 'MAINTAIN') END AS anon_maintain,
       has_table_privilege('authenticated', c.oid, 'SELECT') AS authenticated_select,
       has_table_privilege('authenticated', c.oid, 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') AS authenticated_other,
       CASE WHEN current_setting('server_version_num')::int >= 170000 THEN has_table_privilege('authenticated', c.oid, 'MAINTAIN') END AS authenticated_maintain,
       has_table_privilege('postgres', c.oid, 'SELECT') AND has_table_privilege('postgres', c.oid, 'INSERT')
         AND has_table_privilege('postgres', c.oid, 'UPDATE') AND has_table_privilege('postgres', c.oid, 'DELETE') AS postgres_crud,
       pg_get_userbyid(c.relowner) = 'postgres' AS postgres_owns
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = current_schema() AND c.relkind = 'r' AND c.relname = ANY (ARRAY['crafttrack_customers','crafttrack_orders','crafttrack_journey_templates','crafttrack_template_stages','crafttrack_journeys','crafttrack_journey_stages','crafttrack_journey_media','crafttrack_journey_messages','crafttrack_stage_events','crafttrack_notifications','crafttrack_admin_users','_prisma_migrations'])
ORDER BY 1;

-- 4. Expect ZERO rows: postgres's default privileges (GLOBAL or this schema) no longer
--    give anon / authenticated anything on new tables or sequences
SELECT CASE WHEN d.defaclnamespace = 0 THEN 'GLOBAL' ELSE (SELECT nspname FROM pg_namespace WHERE oid = d.defaclnamespace) END AS scope,
       d.defaclobjtype::text AS object_type, pg_get_userbyid(a.grantee) AS grantee, a.privilege_type
FROM pg_default_acl d CROSS JOIN LATERAL aclexplode(d.defaclacl) a
WHERE pg_get_userbyid(d.defaclrole) = 'postgres' AND d.defaclobjtype IN ('r', 'S')
  AND (d.defaclnamespace = 0 OR d.defaclnamespace = to_regnamespace(current_schema()))
  AND a.grantee <> 0 AND pg_get_userbyid(a.grantee) IN ('anon', 'authenticated');

-- 5. Expect ZERO rows: no sequence in this schema usable by anon / authenticated
SELECT c.relname AS sequence_name
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = current_schema() AND c.relkind = 'S'
  AND (has_sequence_privilege('anon', c.oid, 'USAGE,SELECT,UPDATE') OR has_sequence_privilege('authenticated', c.oid, 'USAGE,SELECT,UPDATE'));

-- 6. Expect ZERO rows: no policies on these tables
SELECT tablename, policyname, roles FROM pg_policies
WHERE schemaname = current_schema() AND tablename = ANY (ARRAY['crafttrack_customers','crafttrack_orders','crafttrack_journey_templates','crafttrack_template_stages','crafttrack_journeys','crafttrack_journey_stages','crafttrack_journey_media','crafttrack_journey_messages','crafttrack_stage_events','crafttrack_notifications','crafttrack_admin_users','_prisma_migrations']);

-- 7. Informational: every remaining default-privilege row (compare with preflight section 5;
--    only postgres's TABLES/SEQUENCES rows for anon/authenticated may have changed)
SELECT pg_get_userbyid(d.defaclrole) AS for_role,
       CASE WHEN d.defaclnamespace = 0 THEN 'GLOBAL' ELSE (SELECT nspname FROM pg_namespace WHERE oid = d.defaclnamespace) END AS scope,
       d.defaclobjtype::text AS object_type, d.defaclacl::text AS acl
FROM pg_default_acl d
ORDER BY 1, 2, 3;
