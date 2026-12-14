// scripts/crafttrack-data-api-hardening.test.mjs
// Offline checks for migration 20261205000000_harden_crafttrack_data_api:
// RLS on the CraftTrack tables + _prisma_migrations, Data API privileges
// revoked from anon/authenticated, default privileges closed for new tables.
// Reads SQL, schema and source files only: no database or network needed.
//
//   node --test scripts/crafttrack-data-api-hardening.test.mjs

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8')
const sha256 = (rel) => createHash('sha256').update(readFileSync(join(ROOT, rel))).digest('hex')

const MIGRATIONS = 'prisma/migrations'
const NAME = '20261205000000_harden_crafttrack_data_api'
const MIGRATION = `${MIGRATIONS}/${NAME}/migration.sql`
const DOWN = `prisma/manual/${NAME}.down.sql`
const PREFLIGHT = 'prisma/manual/crafttrack-hardening-preflight.sql'
const VERIFY = 'prisma/manual/crafttrack-hardening-verify.sql'

const CRAFTTRACK_TABLES = [
  'crafttrack_admin_users', 'crafttrack_customers', 'crafttrack_journey_media', 'crafttrack_journey_messages',
  'crafttrack_journey_stages', 'crafttrack_journey_templates', 'crafttrack_journeys', 'crafttrack_notifications',
  'crafttrack_orders', 'crafttrack_stage_events', 'crafttrack_template_stages',
]
const ALL_TABLES = [...CRAFTTRACK_TABLES, '_prisma_migrations'].sort()

// Tables added by LATER migrations. Each of those migrations hardens its own tables
// (ENABLE RLS + REVOKE from PUBLIC/anon/authenticated); the "tables added later" test below enforces it.
const SAMPLE_TABLES = [
  'crafttrack_sample_dispatch_items', 'crafttrack_sample_dispatches', 'crafttrack_sample_evaluations', 'crafttrack_sample_events',
  'crafttrack_sample_items', 'crafttrack_sample_media', 'crafttrack_sample_notifications', 'crafttrack_sample_number_sequences',
  'crafttrack_sample_orders', 'crafttrack_sample_quality_checks', 'crafttrack_sample_stages', 'crafttrack_sample_updates',
]
const LATER_MIGRATION_TABLES = {
  '20261207090000_crafttrack_admin_password_reset': ['crafttrack_admin_password_reset_tokens'],
  '20261207110000_crafttrack_production_updates_and_order_specs': ['crafttrack_production_update_media', 'crafttrack_production_updates'],
  '20261212120000_crafttrack_sample_tracking': SAMPLE_TABLES,
  '20261214230000_crafttrack_email_open_deliveries': ['crafttrack_email_open_deliveries'],
}
const LATER_TABLES = Object.values(LATER_MIGRATION_TABLES).flat().sort()

/** Remove -- and block comments, leaving 'string literals' (which may contain "--" or ";") intact. */
function stripComments(sql) {
  let out = ''
  for (let i = 0; i < sql.length; ) {
    if (sql[i] === "'") {
      const end = sql.indexOf("'", i + 1)
      const stop = end === -1 ? sql.length : end + 1
      out += sql.slice(i, stop)
      i = stop
    } else if (sql.startsWith('--', i)) {
      const nl = sql.indexOf('\n', i)
      i = nl === -1 ? sql.length : nl
    } else if (sql.startsWith('/*', i)) {
      const end = sql.indexOf('*/', i + 2)
      i = end === -1 ? sql.length : end + 2
    } else {
      out += sql[i++]
    }
  }
  return out
}
const squash = (s) => s.replace(/\s+/g, ' ').trim()

/** Split the migration into its DO block body and the top-level statements. */
function parseMigration() {
  const code = stripComments(read(MIGRATION))
  const blocks = [...code.matchAll(/DO \$\$([\s\S]*?)\$\$;/g)]
  const outside = code.replace(/DO \$\$[\s\S]*?\$\$;/g, '')
  const statements = outside.split(';').map(squash).filter(Boolean)
  return { code, blocks: blocks.map((m) => m[1]), statements }
}
const arrayLiteral = (body, name) => {
  const m = new RegExp(`${name} CONSTANT text\\[\\] := ARRAY\\[([\\s\\S]*?)\\];`).exec(body)
  assert.ok(m, `${name} array present`)
  return [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1])
}
const executeTemplates = (body) => [...body.matchAll(/EXECUTE format\('([^']+)'/g)].map((m) => m[1])

// ── Table coverage ───────────────────────────────────────────────────────────
test('covers exactly the 11 original CraftTrack tables (init), plus _prisma_migrations; later tables are covered by their own migrations', () => {
  const fromSchema = [...read('prisma/schema.prisma').matchAll(/@@map\("(crafttrack_[a-z_]+)"\)/g)].map((m) => m[1]).sort()
  const fromInit = [...read(`${MIGRATIONS}/20260718182440_init/migration.sql`).matchAll(/CREATE TABLE "(crafttrack_[a-z_]+)"/g)].map((m) => m[1]).sort()
  assert.deepEqual(fromSchema, [...CRAFTTRACK_TABLES, ...LATER_TABLES].sort(), 'schema = 11 original tables + tables of later migrations (update LATER_MIGRATION_TABLES when adding one)')
  assert.deepEqual(fromInit, CRAFTTRACK_TABLES)

  const { blocks, statements } = parseMigration()
  assert.equal(blocks.length, 1, 'one DO block')
  const enabled = statements.map((s) => /^ALTER TABLE "([a-z_]+)" ENABLE ROW LEVEL SECURITY$/.exec(s)?.[1])
  assert.ok(enabled.every(Boolean), `top-level statements are only ENABLE ROW LEVEL SECURITY: ${statements.join(' | ')}`)
  assert.deepEqual([...enabled].sort(), CRAFTTRACK_TABLES, 'each CraftTrack table enabled exactly once')
  assert.deepEqual([...arrayLiteral(blocks[0], 'target_tables')].sort(), ALL_TABLES, 'privileges revoked on all 12 tables')
})

test('every table added by a later migration enables RLS and revokes PUBLIC, anon and authenticated in that same migration', () => {
  for (const [dir, tables] of Object.entries(LATER_MIGRATION_TABLES)) {
    const sql = stripComments(read(`${MIGRATIONS}/${dir}/migration.sql`))
    const created = [...sql.matchAll(/CREATE TABLE "(crafttrack_[a-z_]+)"/g)].map((m) => m[1]).sort()
    assert.deepEqual(created, [...tables].sort(), `${dir}: creates exactly its tables`)
    for (const t of tables) {
      assert.ok(sql.includes(`ALTER TABLE "${t}" ENABLE ROW LEVEL SECURITY`), `${dir}: RLS on ${t}`)
      for (const role of ['PUBLIC', 'anon', 'authenticated']) {
        const revoked = [...sql.matchAll(/REVOKE ALL ON TABLE\s+([^;]*?)\s+FROM\s+([A-Za-z_]+)\s*;/g)].some((m) => m[2] === role && m[1].includes(`"${t}"`))
        assert.ok(revoked, `${dir}: REVOKE ALL on ${t} from ${role}`)
      }
    }
    assert.doesNotMatch(sql, /\bCREATE POLICY\b|\bFORCE ROW LEVEL SECURITY\b|\bGRANT\b/i, `${dir}: no policies, FORCE or GRANT`)
  }
})

test('RLS is enabled on all 12 tables (11 directly, _prisma_migrations where it exists)', () => {
  const { blocks, statements } = parseMigration()
  for (const t of CRAFTTRACK_TABLES) assert.ok(statements.includes(`ALTER TABLE "${t}" ENABLE ROW LEVEL SECURITY`), t)
  const body = squash(blocks[0])
  assert.match(body, /IF to_regclass\(format\('%I\.%I', current_schema\(\), '_prisma_migrations'\)\) IS NOT NULL THEN EXECUTE format\('ALTER TABLE %I\.%I ENABLE ROW LEVEL SECURITY', current_schema\(\), '_prisma_migrations'\);/)
})

// ── What may and may not happen ──────────────────────────────────────────────
test('the DO block performs exactly seven kinds of action, all of them RLS-enable or REVOKE', () => {
  const body = parseMigration().blocks[0]
  assert.deepEqual(executeTemplates(body), [
    'ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY',
    'REVOKE ALL PRIVILEGES ON TABLE %I.%I FROM %I',
    'REVOKE ALL PRIVILEGES ON SEQUENCE %s FROM %I',
    'ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA %I REVOKE ALL PRIVILEGES ON TABLES FROM %I',
    'ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA %I REVOKE ALL PRIVILEGES ON SEQUENCES FROM %I',
    'ALTER DEFAULT PRIVILEGES FOR ROLE postgres REVOKE ALL PRIVILEGES ON TABLES FROM %I',
    'ALTER DEFAULT PRIVILEGES FOR ROLE postgres REVOKE ALL PRIVILEGES ON SEQUENCES FROM %I',
  ])
  assert.deepEqual(arrayLiteral(body, 'api_roles'), ['anon', 'authenticated'], 'only the two Data API roles lose access')
})

test('no policies, no FORCE, no grants, no ownership or role changes', () => {
  const { code } = parseMigration()
  for (const [label, re] of Object.entries({
    'policies (public or otherwise)': /\bPOLICY\b/i,
    'FORCE ROW LEVEL SECURITY': /\bFORCE\b/i,
    'GRANT (only REVOKE is allowed)': /\bGRANT\b/i,
    'DISABLE ROW LEVEL SECURITY': /\bDISABLE\b/i,
    'ownership change': /\bOWNER\b/i,
    'role switching / creation': /\b(SET\s+ROLE|CREATE\s+ROLE|ALTER\s+ROLE|CREATE\s+USER)\b/i,
    'privileges taken from postgres': /FROM\s+"?postgres"?\b/i,
    'service_role touched': /service_role/i,
    'PUBLIC pseudo-role touched': /\bPUBLIC\b/,
  })) assert.doesNotMatch(code, re, label)
})

test('no structure, data, index, foreign key or enum changes', () => {
  const { code } = parseMigration()
  for (const [label, re] of Object.entries({
    'DROP': /\bDROP\b/i,
    'TRUNCATE statement': /\bTRUNCATE\b/i,
    'data changes': /\b(INSERT\s+INTO|UPDATE\s+"|DELETE\s+FROM)\b/i,
    'CREATE anything': /\bCREATE\b/i,
    'column / constraint changes': /\b(ADD|COLUMN|CONSTRAINT|RENAME)\b/i,
    'index changes': /\bINDEX\b/i,
    'type / enum changes': /\b(ALTER\s+TYPE|ENUM)\b/i,
  })) assert.doesNotMatch(code, re, label)
  // the only ALTER TABLE action anywhere is ENABLE ROW LEVEL SECURITY
  for (const m of code.matchAll(/ALTER TABLE ([^\n]+)/g)) assert.match(m[1], /ENABLE ROW LEVEL SECURITY/, m[0])
})

test('Supabase-managed schemas and other roles are never referenced', () => {
  const { code } = parseMigration()
  assert.doesNotMatch(code, /\b(auth|storage|realtime|graphql|graphql_public|extensions|vault|pgsodium|supabase_\w+|net|cron)\./i)
  assert.doesNotMatch(code, /\b(supabase_admin|supabase_auth_admin|supabase_storage_admin|authenticator|dashboard_user)\b/i)
  // every schema reference is current_schema() (the schema Prisma migrates)
  assert.doesNotMatch(code, /IN SCHEMA (?!%I)/)
})

// ── anon / authenticated lose everything; postgres keeps everything ────────
test('anon and authenticated lose ALL table privileges (incl. TRUNCATE, REFERENCES, TRIGGER), all sequence privileges and future defaults', () => {
  const body = squash(parseMigration().blocks[0])
  // ALL PRIVILEGES — not a list that could leave TRUNCATE/REFERENCES/TRIGGER behind
  assert.match(body, /REVOKE ALL PRIVILEGES ON TABLE %I\.%I FROM %I/)
  assert.doesNotMatch(body, /REVOKE (SELECT|INSERT|UPDATE|DELETE)\b/)
  // sequences owned by (serial / identity columns of) the 12 tables
  assert.match(body, /s\.relkind = 'S'/)
  assert.match(body, /d\.deptype IN \('a', 'i'\)/)
  assert.match(body, /t\.relname = ANY \(target_tables\)/)
  assert.match(body, /REVOKE ALL PRIVILEGES ON SEQUENCE %s FROM %I/)
  // future tables and sequences created by postgres: schema-specific AND global
  // defaults (a schema-specific REVOKE cannot cancel a global GRANT)
  assert.match(body, /FOR ROLE postgres IN SCHEMA %I REVOKE ALL PRIVILEGES ON TABLES FROM %I/)
  assert.match(body, /FOR ROLE postgres IN SCHEMA %I REVOKE ALL PRIVILEGES ON SEQUENCES FROM %I/)
  assert.match(body, /FOR ROLE postgres REVOKE ALL PRIVILEGES ON TABLES FROM %I/)
  assert.match(body, /FOR ROLE postgres REVOKE ALL PRIVILEGES ON SEQUENCES FROM %I/)
  // function defaults are a separate, documented decision
  assert.doesNotMatch(body, /FUNCTIONS|ROUTINES|EXECUTE ON/)
  assert.ok(existsSync(join(ROOT, 'docs/CRAFTTRACK-FUNCTION-PRIVILEGES-DECISION.md')), 'function-privilege decision is documented')
})

test('postgres (owner, Prisma role) keeps full access: owner stays, no FORCE, nothing revoked from it', () => {
  const { code } = parseMigration()
  assert.doesNotMatch(code, /\bFORCE\b/i, 'owners are exempt from RLS only without FORCE')
  assert.doesNotMatch(code, /\bOWNER\b/i, 'ownership is unchanged')
  const revokeTargets = [...squash(code).matchAll(/REVOKE ALL PRIVILEGES ON [^']*? FROM ([^'\s]+)'/g)].map((m) => m[1])
  assert.ok(revokeTargets.length >= 4 && revokeTargets.every((t) => t === '%I'), 'revokes only target the api_roles loop variable')
  // init created the tables as the migrating role; nothing here changes that
  assert.doesNotMatch(read(`${MIGRATIONS}/20260718182440_init/migration.sql`), /OWNER TO|GRANT|REVOKE/i)
})

test('the application never uses the Data API, so revoking it changes no CraftTrack functionality', () => {
  const pkg = JSON.parse(read('package.json'))
  const deps = { ...pkg.dependencies, ...pkg.devDependencies }
  assert.ok(!Object.keys(deps).some((d) => d.startsWith('@supabase/')), 'no Supabase client library')
  const walk = (dir) =>
    readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((e) =>
      e.name === 'node_modules' || e.name.startsWith('.') ? []
        : e.isDirectory() ? walk(join(dir, e.name))
        : /\.(ts|tsx|mjs|js)$/.test(e.name) ? [join(dir, e.name)] : [])
  for (const file of [...walk('app'), ...walk('lib'), ...walk('components')]) {
    assert.doesNotMatch(read(file), /supabase\.co\/rest|\/rest\/v1\/|\/graphql\/v1|SUPABASE_ANON_KEY|NEXT_PUBLIC_SUPABASE/i, file)
  }
  assert.match(read('prisma/schema.prisma'), /url\s*=\s*env\("DATABASE_URL"\)/, 'Prisma (direct Postgres) is the only data path')
})

// ── Re-runnable and portable ─────────────────────────────────────────────────
test('safe to run more than once, and on databases without Supabase roles or _prisma_migrations', () => {
  const { code, blocks } = parseMigration()
  const body = squash(blocks[0])
  // only idempotent statement kinds
  assert.doesNotMatch(code, /\bCREATE\b|\bGRANT\b|\bINSERT\b/i)
  for (const t of executeTemplates(blocks[0])) assert.match(t, /^(ALTER TABLE .* ENABLE ROW LEVEL SECURITY|REVOKE |ALTER DEFAULT PRIVILEGES .* REVOKE )/, t)
  // guards
  assert.match(body, /CONTINUE WHEN NOT EXISTS \(SELECT 1 FROM pg_roles WHERE rolname = api_role\);/, 'skips missing anon/authenticated')
  assert.match(body, /CONTINUE WHEN to_regclass\(format\('%I\.%I', current_schema\(\), tbl\)\) IS NULL;/, 'skips missing tables')
  assert.match(body, /IF to_regclass\(format\('%I\.%I', current_schema\(\), '_prisma_migrations'\)\) IS NOT NULL THEN/)
  assert.match(body, /IF EXISTS \(SELECT 1 FROM pg_roles WHERE rolname = 'postgres'\) AND pg_has_role\(current_user, 'postgres', 'MEMBER'\) THEN/, 'default privileges only when allowed')
  // identifiers are always quoted through format(%I)
  assert.doesNotMatch(blocks[0], /EXECUTE '[^']*'\s*\|\|/, 'no string concatenation into EXECUTE')
})

// ── Ordering and history ─────────────────────────────────────────────────────
// The enquiry migrations may or may not be present (the hardening can ship on
// its own branch); every check involving them only runs where they exist.
const ENQUIRY_MIGRATIONS = {
  '20261206000000_add_enquiry_notification_queue': '6a925729a6ed805cf6f8a456801b2f3772f001f43227af00e278bbbebc489974',
  '20261206120000_add_enquiry_content_digest': '03fd35d5e2ae862d0ebf235f4fc790d4bc849da35699d7bce140a1fa2ed058f6',
  '20261206180000_enable_enquiry_rls': '9d448131c441f003c4f9592d524419da30691d2a5f5f64564975c3f0e4640aef',
}
const present = (dir) => existsSync(join(ROOT, MIGRATIONS, dir, 'migration.sql'))

test('runs after init and before any enquiry migration, so it can be deployed on its own first', () => {
  const dirs = readdirSync(join(ROOT, MIGRATIONS), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort()
  const i = dirs.indexOf(NAME)
  assert.ok(i > dirs.indexOf('20260718182440_init') && dirs.indexOf('20260718182440_init') !== -1)
  for (const dir of Object.keys(ENQUIRY_MIGRATIONS).filter(present)) assert.ok(i < dirs.indexOf(dir), `before ${dir}`)
  assert.deepEqual(readdirSync(join(ROOT, MIGRATIONS, NAME)), ['migration.sql'])
})

test('no existing migration was modified', () => {
  assert.equal(sha256(`${MIGRATIONS}/20260718182440_init/migration.sql`), '9d04ad585bbff5e37cb60217a1fb03efea574499e8d58ebdb922cd7d48031374')
  for (const [dir, hash] of Object.entries(ENQUIRY_MIGRATIONS)) {
    if (present(dir)) assert.equal(sha256(`${MIGRATIONS}/${dir}/migration.sql`), hash, dir)
  }
})

// ── Rollback and verification helpers ────────────────────────────────────────
test('the manual rollback restores exactly the audited state of the same 12 tables', () => {
  assert.ok(existsSync(join(ROOT, DOWN)) && !DOWN.startsWith(MIGRATIONS), 'outside prisma/migrations')
  const stmts = stripComments(read(DOWN)).split(';').map(squash).filter(Boolean)
  const disabled = stmts.map((s) => /^ALTER TABLE "([a-z_]+)" DISABLE ROW LEVEL SECURITY$/.exec(s)?.[1]).filter(Boolean).sort()
  assert.deepEqual(disabled, ALL_TABLES)
  const grant = stmts.find((s) => s.startsWith('GRANT ALL PRIVILEGES ON TABLE'))
  assert.ok(grant && /TO anon, authenticated$/.test(grant))
  assert.deepEqual([...grant.matchAll(/"([a-z_]+)"/g)].map((m) => m[1]).sort(), ALL_TABLES)
  assert.equal(stmts.filter((s) => /^ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL PRIVILEGES ON (TABLES|SEQUENCES) TO anon, authenticated$/.test(s)).length, 2)
  assert.equal(stmts.length, ALL_TABLES.length + 1 + 2, 'nothing else')
  assert.doesNotMatch(stripComments(read(DOWN)), /\b(DROP|DELETE|TRUNCATE|POLICY|OWNER|service_role)\b/i)
})

test('the preflight and verification SQL are read-only and cover RLS, policies, grants, sequences, defaults and postgres access', () => {
  for (const file of [PREFLIGHT, VERIFY]) {
    // split on statement-ending semicolons only (string literals blanked first:
    // the preflight's restore generator contains ';' inside its literals)
    const stmts = stripComments(read(file)).replace(/'[^']*'/g, "''").split(';').map(squash).filter(Boolean)
    assert.ok(stmts.length >= 4, file)
    for (const s of stmts) assert.match(s, /^SELECT\b/i, `${file}: ${s.slice(0, 60)}`)
    // keywords outside string literals ('INSERT,UPDATE,…' privilege names are arguments, not statements)
    assert.doesNotMatch(stripComments(read(file)).replace(/'[^']*'/g, "''"), /\b(INSERT|UPDATE|DELETE|ALTER|DROP|CREATE|GRANT|REVOKE|TRUNCATE|SET)\b/i, file)
  }
  const v = stripComments(read(VERIFY))
  for (const needle of ['relrowsecurity', 'relforcerowsecurity', 'pg_policies', 'aclexplode', 'is_grantable', 'has_sequence_privilege', 'pg_default_acl',
    'defaclnamespace = 0', "'MAINTAIN'", "has_table_privilege('anon'", "has_table_privilege('authenticated'", "has_table_privilege('postgres'", 'TRUNCATE']) {
    assert.ok(v.includes(needle), `verify covers ${needle}`)
  }
  for (const t of ALL_TABLES) assert.ok(v.includes(`'${t}'`), `verify lists ${t}`)
  const p = stripComments(read(PREFLIGHT))
  for (const needle of ['relacl::text', 'aclexplode', 'is_grantable', 'pg_get_userbyid(a.grantor)', 'defaclnamespace = 0', "'GLOBAL'",
    'DISABLE ROW LEVEL SECURITY', "' WITH GRANT OPTION'", 'ALTER DEFAULT PRIVILEGES FOR ROLE %I%s GRANT %s ON %s TO %I%s;']) {
    assert.ok(p.includes(needle), `preflight captures ${needle}`)
  }
  for (const t of ALL_TABLES) assert.ok(p.includes(`'${t}'`), `preflight lists ${t}`)
})
