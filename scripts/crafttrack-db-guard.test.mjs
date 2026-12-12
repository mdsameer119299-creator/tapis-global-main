// Database guard tests: pure, no network, no database. A fake client factory stands in for Prisma.
import { createRequire } from 'module'
import { fileURLToPath } from 'url'
import { dirname, resolve } from 'path'

const require = createRequire(import.meta.url)
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const jiti = require('jiti')(fileURLToPath(import.meta.url), { interopDefault: true, alias: { '@': ROOT } })
const G = jiti('../lib/database-guard.ts')

let pass = 0, fail = 0
const ok = (n, c, d = '') => { if (c) { pass++; console.log(`  ok  ${n}`) } else { fail++; console.log(`  FAIL ${n} ${d}`) } }
const STAGING = 'ctzefnrapgupdqhvpzns'
const KASA = 'mrnljghimzgmpskyywgq'
const direct = (ref, pw = 'S3cretPw') => `postgresql://postgres:${pw}@db.${ref}.supabase.co:5432/postgres`
const pooled = (ref, pw = 'S3cretPw') => `postgresql://postgres.${ref}:${pw}@aws-0-ap-south-1.pooler.supabase.com:6543/postgres?pgbouncer=true`
const allowed = (env) => { try { G.assertDatabaseAllowed(env); return true } catch { return false } }
const msg = (env) => { try { G.assertDatabaseAllowed(env); return '' } catch (e) { return e.message } }

console.log('Production is never gated')
ok('production + any URL passes', allowed({ VERCEL_ENV: 'production', DATABASE_URL: direct(KASA) }))
ok('production + missing URL passes (Prisma reports it)', allowed({ VERCEL_ENV: 'production' }))

console.log('Non-production accepts only the approved Staging project')
for (const env of ['preview', 'development', 'staging']) {
  ok(`${env}: Staging direct host accepted`, allowed({ VERCEL_ENV: env, DATABASE_URL: direct(STAGING) }))
  ok(`${env}: Staging pooler user accepted`, allowed({ VERCEL_ENV: env, DATABASE_URL: pooled(STAGING) }))
  ok(`${env}: TAPIS KASA / other project rejected (direct)`, !allowed({ VERCEL_ENV: env, DATABASE_URL: direct(KASA) }))
  ok(`${env}: TAPIS KASA / other project rejected (pooler)`, !allowed({ VERCEL_ENV: env, DATABASE_URL: pooled(KASA) }))
  ok(`${env}: missing DATABASE_URL rejected (fails closed)`, !allowed({ VERCEL_ENV: env }))
}
ok('preview: unparseable URL rejected', !allowed({ VERCEL_ENV: 'preview', DATABASE_URL: 'not a url' }))
ok('preview: non-postgres scheme rejected', !allowed({ VERCEL_ENV: 'preview', DATABASE_URL: 'mysql://u:p@h/db' }))
ok('preview: pooler URL without a project ref rejected', !allowed({ VERCEL_ENV: 'preview', DATABASE_URL: 'postgresql://postgres:pw@aws-0-ap-south-1.pooler.supabase.com:6543/postgres' }))
ok('preview: arbitrary host rejected', !allowed({ VERCEL_ENV: 'preview', DATABASE_URL: 'postgresql://u:p@db.example.com:5432/x' }))
ok('preview: look-alike host suffix rejected', !allowed({ VERCEL_ENV: 'preview', DATABASE_URL: `postgresql://postgres:pw@db.${STAGING}.supabase.co.evil.example:5432/postgres` }))
ok('preview: look-alike host prefix rejected', !allowed({ VERCEL_ENV: 'preview', DATABASE_URL: `postgresql://postgres:pw@xdb.${STAGING}.supabase.co:5432/postgres` }))
ok('preview: mixed refs (host Staging, user other) rejected', !allowed({ VERCEL_ENV: 'preview', DATABASE_URL: `postgresql://postgres.${KASA}:pw@db.${STAGING}.supabase.co:5432/postgres` }))
ok('preview: localhost rejected on Vercel', !allowed({ VERCEL_ENV: 'preview', DATABASE_URL: 'postgresql://u:p@127.0.0.1:5432/x' }))

console.log('Outside Vercel (tests, local development)')
ok('local throwaway database allowed', allowed({ DATABASE_URL: 'postgresql://u:p@127.0.0.1:5432/x' }) && allowed({ DATABASE_URL: 'postgresql://u:p@localhost/x' }) && allowed({ DATABASE_URL: 'postgresql:///x?host=/tmp/sock' }))
ok('Staging allowed from a developer machine', allowed({ DATABASE_URL: direct(STAGING) }))
ok('other Supabase project rejected from a developer machine', !allowed({ DATABASE_URL: direct(KASA) }))
ok('missing URL rejected', !allowed({}))

console.log('Error messages never leak secrets')
for (const url of [direct(KASA, 'TopSecretPw'), pooled(KASA, 'TopSecretPw'), 'postgresql://u:TopSecretPw@db.example.com/x']) {
  const m = msg({ VERCEL_ENV: 'preview', DATABASE_URL: url })
  ok('message omits password and URL', m.length > 0 && !m.includes('TopSecretPw') && !m.includes('://'), m)
}
ok('error is a DatabaseGuardError', (() => { try { G.assertDatabaseAllowed({ VERCEL_ENV: 'preview' }) } catch (e) { return e.name === 'DatabaseGuardError' } return false })())

console.log('Guarded client is lazy and never connects when disallowed')
{
  let made = 0
  const factory = () => { made++; return { customer: { findMany: function () { return this.marker }, marker: 'ok' }, $disconnect() { return 'bye' } } }
  const quiet = console.error; console.error = () => {}
  try {
    const bad = G.createGuardedClient(factory, { VERCEL_ENV: 'preview', DATABASE_URL: direct(KASA) })
    ok('creating the guarded client does not call the factory', made === 0)
    let threw = false; try { void bad.customer } catch { threw = true }
    ok('first use against an unapproved database throws', threw)
    ok('the factory (PrismaClient) was never constructed', made === 0)
    ok('introspection (then / symbols) never triggers the guard', bad.then === undefined && bad[Symbol.toPrimitive] === undefined && made === 0)

    const good = G.createGuardedClient(factory, { VERCEL_ENV: 'preview', DATABASE_URL: direct(STAGING) })
    ok('approved database: client built on first use only', made === 0 && good.customer.marker === 'ok' && made === 1)
    ok('client is built once', (void good.$disconnect, made === 1))
    ok('methods stay bound to the real client', good.$disconnect() === 'bye' && good.customer.findMany() === 'ok')

    const missing = G.createGuardedClient(factory, { VERCEL_ENV: 'preview' })
    let t2 = false; try { void missing.customer } catch { t2 = true }
    ok('missing DATABASE_URL fails closed on first use', t2 && made === 1)
  } finally { console.error = quiet }
}

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
