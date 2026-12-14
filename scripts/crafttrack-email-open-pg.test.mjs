// Real-Postgres tests for email-open detection (lib/crafttrack/email-open.ts) and its migration.
// Runs against a THROWAWAY local PostgreSQL cluster in /tmp (127.0.0.1, free port, synthetic data, fake mailer).
// Never reads .env, unsets PG*/DATABASE_URL, installs nothing, cannot reach Staging or Production.
//   Usage: node scripts/crafttrack-email-open-pg.test.mjs   (PG_BIN=... to pick a server; CRAFTTRACK_TEST_RUST_FREE_CLIENT=... if engines cannot be downloaded)
import { createRequire } from 'module'
import { fileURLToPath } from 'url'
import { dirname, resolve, join } from 'path'
import { spawnSync } from 'child_process'
import { mkdtempSync, rmSync, readdirSync, existsSync, chmodSync } from 'fs'
import { createServer } from 'net'

const require = createRequire(import.meta.url)
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

for (const v of ['PGHOST', 'PGHOSTADDR', 'PGPORT', 'PGUSER', 'PGPASSWORD', 'PGPASSFILE', 'PGDATABASE', 'PGSERVICE', 'PGSERVICEFILE', 'PGOPTIONS', 'PGSSLMODE', 'PGAPPNAME', 'DATABASE_URL', 'DIRECT_URL']) delete process.env[v]

// ── locate PostgreSQL server binaries (nothing is installed) ───────────────
function findPgBin() {
  if (process.env.PG_BIN) return process.env.PG_BIN
  const base = '/usr/lib/postgresql'
  if (existsSync(base)) {
    const majors = readdirSync(base).filter((d) => /^\d+$/.test(d)).sort((a, b) => Number(b) - Number(a))
    for (const m of majors) if (existsSync(join(base, m, 'bin', 'postgres'))) return join(base, m, 'bin')
  }
  for (const c of ['/opt/homebrew/opt/postgresql@17/bin', '/usr/local/opt/postgresql@17/bin']) if (existsSync(join(c, 'postgres'))) return c
  return null
}
const PG_BIN = findPgBin()
if (!PG_BIN || !existsSync(join(PG_BIN, 'postgres'))) {
  if (process.env.SKIP_PG_TESTS === '1') { console.log('SKIP: no PostgreSQL server binaries (SKIP_PG_TESTS=1)'); process.exit(0) }
  console.error('No PostgreSQL server binaries found. Set PG_BIN=/path/to/bin (nothing is installed by this test).')
  process.exit(2)
}

// PostgreSQL refuses to run as root; fall back to the "postgres" OS user then.
const asRoot = typeof process.getuid === 'function' && process.getuid() === 0
function pg(cmd, args, opts = {}) {
  const bin = join(PG_BIN, cmd)
  const r = asRoot
    ? spawnSync('runuser', ['-u', 'postgres', '--', bin, ...args], { encoding: 'utf8', ...opts })
    : spawnSync(bin, args, { encoding: 'utf8', ...opts })
  return r
}

const WORK = mkdtempSync('/tmp/ct-concurrency.')
if (asRoot) { chmodSync(WORK, 0o777) }
const DATA = join(WORK, 'data')
let prisma = null
let started = false
function cleanup() {
  try { if (prisma) prisma.$disconnect() } catch {}
  if (started) pg('pg_ctl', ['-D', DATA, '-m', 'immediate', '-w', 'stop'])
  rmSync(WORK, { recursive: true, force: true })
}
process.on('exit', cleanup)
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(130))

function freePort() {
  return new Promise((res, rej) => {
    const s = createServer()
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)) })
    s.on('error', rej)
  })
}

const PORT = await freePort()
const major = (pg('postgres', ['--version']).stdout.match(/(\d+)(\.\d+)?/) ?? [])[1]
console.log(`== PostgreSQL ${major} at ${PG_BIN} (throwaway cluster in ${WORK}, 127.0.0.1:${PORT})`)

let r = pg('initdb', ['-D', DATA, '-U', 'postgres', '-A', 'trust', '-E', 'UTF8'])
if (r.status !== 0) { console.error(r.stdout, r.stderr); process.exit(1) }
r = pg('pg_ctl', ['-D', DATA, '-o', `-p ${PORT} -c listen_addresses=127.0.0.1 -c unix_socket_directories=${WORK} -c max_connections=100`, '-l', join(WORK, 'log'), '-w', 'start'])
if (r.status !== 0) { console.error(r.stdout, r.stderr); process.exit(1) }
started = true

const psql = (args) => spawnSync(join(PG_BIN, 'psql'), ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', String(PORT), '-U', 'postgres', '-d', 'postgres', ...args], { encoding: 'utf8' })
const MIG = join(ROOT, 'prisma', 'migrations')
const migrations = readdirSync(MIG).filter((d) => existsSync(join(MIG, d, 'migration.sql'))).sort()
for (const m of migrations) {
  const res = psql(['-f', join(MIG, m, 'migration.sql')])
  if (res.status !== 0) { console.error(`migration ${m} failed:\n${res.stderr}`); process.exit(1) }
}
console.log(`== applied ${migrations.length} migrations from prisma/migrations`)

const DB_URL = `postgresql://postgres@127.0.0.1:${PORT}/postgres?connection_limit=25&pool_timeout=30`
if (process.env.CRAFTTRACK_TEST_RUST_FREE_CLIENT) {
  // Only for machines that cannot download Prisma's engine binaries: a Rust-free
  // client generated outside the repo (engineType = "client") plus @prisma/adapter-pg.
  // CI and normal dev machines use the standard client below.
  const base = process.env.CRAFTTRACK_TEST_RUST_FREE_CLIENT
  const req = createRequire(join(base, 'x.js'))
  const { PrismaClient } = req(join(base, 'client'))
  const { PrismaPg } = req('@prisma/adapter-pg')
  prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: `postgresql://postgres@127.0.0.1:${PORT}/postgres`, max: 25 }) })
} else {
  const { PrismaClient } = require('@prisma/client')
  prisma = new PrismaClient({ datasources: { db: { url: DB_URL } } })
}

const jiti = require('jiti')(fileURLToPath(import.meta.url), { interopDefault: true, alias: { '@': ROOT } })


const { recordEmailOpen, notifyAdminsOfOpen } = jiti('../lib/crafttrack/email-open.ts')
let pass = 0, fail = 0
const ok = (name, cond, detail = '') => { if (cond) { pass++; console.log(`  ok  ${name}`) } else { fail++; console.log(`  FAIL ${name} ${detail}`) } }
const q = async (sql) => (await prisma.$queryRawUnsafe(sql))
const adminUrlFor = (kind, id) => `https://x.test/${kind}/${id}`

// ── seed (synthetic) ────────────────────────────────────────────────────────
const customer = await prisma.customer.create({ data: { name: 'Acme Rugs', email: 'acme@example.test' } })
await prisma.adminUser.createMany({ data: [
  { email: 'admin1@example.test', passwordHash: 'not-a-real-hash', name: 'Admin One' },
  { email: 'admin2@example.test', passwordHash: 'not-a-real-hash', name: 'Admin Two' },
] })
const sampleOrder = await prisma.sampleOrder.create({ data: { sampleNumber: 'TGI-SMP-2026-K7P4Q9', customerId: customer.id, workflow: 'CUSTOMER_REQUEST', currentStage: 'ORDER_RECEIVED' } })
const mkSample = (type, key) => prisma.sampleNotification.create({ data: { sampleOrderId: sampleOrder.id, type, recipientEmail: customer.email, subject: `Subject ${key}`, idempotencyKey: key } })
const order = await prisma.order.create({ data: { orderNumber: 'TGI-ORD-2026-K7P4Q9', customerId: customer.id } })
const template = await prisma.journeyTemplate.create({ data: { name: `T-${Date.now()}` } })
const journey = await prisma.journey.create({ data: { orderId: order.id, journeyTemplateId: template.id, productName: 'Rug 5x8' } })
const mkProd = (key) => prisma.notification.create({ data: { journeyId: journey.id, type: 'STAGE_PUBLISHED', recipientEmail: customer.email, subject: `Prod ${key}`, stageName: 'Weaving', idempotencyKey: key } })

console.log('\n-- concurrent open requests (sample email)')
{
  const n = await mkSample('STAGE_CHANGED', 'k-sample-1')
  const N = 20
  const results = await Promise.all(Array.from({ length: N }, () => recordEmailOpen(prisma, { notificationId: n.id, kind: 'sample' })))
  ok(`${N} simultaneous image requests produce exactly ONE notice claim`, results.filter((r) => r.claimedNotice).length === 1, JSON.stringify(results.filter((r) => r.claimedNotice).length))
  ok('exactly one request is the first open', results.filter((r) => r.firstOpen).length === 1)
  const row = await prisma.sampleNotification.findUnique({ where: { id: n.id } })
  ok(`openCount is ${N}`, row.openCount === N, String(row.openCount))
  ok('openedAt (first open) is set and not later than lastOpenedAt', row.openedAt && row.lastOpenedAt && row.openedAt <= row.lastOpenedAt)
  ok('adminOpenNotifiedAt is set', row.adminOpenNotifiedAt != null)
  const sent = []
  const winner = results.findIndex((r) => r.claimedNotice)
  ok('winner exists', winner >= 0)
  const res = await notifyAdminsOfOpen(prisma, { notificationId: n.id, kind: 'sample' }, { send: async (x) => { sent.push(x) }, adminUrlFor })
  ok('notice goes to both admins with real customer + sample data', res.sent === 2 && sent.every((x) => x.customerName === 'Acme Rugs' && /TGI-SMP-2026-K7P4Q9/.test(x.reference) && x.adminUrl === `https://x.test/sample/${sampleOrder.id}`), JSON.stringify(sent[0]))
  const later = await recordEmailOpen(prisma, { notificationId: n.id, kind: 'sample' })
  ok('a later open after a successful notice never re-claims', later.claimedNotice === false)
}

console.log('\n-- first open timestamp is preserved')
{
  const n = await mkSample('UPDATE_PUBLISHED', 'k-sample-2')
  const t1 = new Date('2026-12-01T10:00:00Z'), t2 = new Date('2026-12-02T10:00:00Z')
  await recordEmailOpen(prisma, { notificationId: n.id, kind: 'sample', now: t1 })
  await recordEmailOpen(prisma, { notificationId: n.id, kind: 'sample', now: t2 })
  const row = await prisma.sampleNotification.findUnique({ where: { id: n.id } })
  ok('openedAt stays the first open', row.openedAt.getTime() === t1.getTime())
  ok('lastOpenedAt is the latest open', row.lastOpenedAt.getTime() === t2.getTime())
}

console.log('\n-- failed delivery releases the claim; recovery notifies once')
{
  const n = await mkSample('DISPATCHED', 'k-sample-3')
  const c1 = await recordEmailOpen(prisma, { notificationId: n.id, kind: 'sample' })
  const f = await notifyAdminsOfOpen(prisma, { notificationId: n.id, kind: 'sample' }, { send: async () => { throw new Error('provider down') }, adminUrlFor })
  ok('all sends failed -> claim released', c1.claimedNotice && f.released && (await prisma.sampleNotification.findUnique({ where: { id: n.id } })).adminOpenNotifiedAt === null)
  const burst = await Promise.all(Array.from({ length: 10 }, () => recordEmailOpen(prisma, { notificationId: n.id, kind: 'sample' })))
  ok('after release, among 10 simultaneous retries exactly one re-claims', burst.filter((r) => r.claimedNotice).length === 1)
}

console.log('\n-- admin evaluation email is never reported')
{
  const n = await mkSample('EVALUATION_SUBMITTED_ADMIN', 'k-sample-4')
  const r = await Promise.all(Array.from({ length: 5 }, () => recordEmailOpen(prisma, { notificationId: n.id, kind: 'sample' })))
  ok('no claim for internal admin email', r.every((x) => x.claimedNotice === false))
}

console.log('\n-- production-order email')
{
  const n = await mkProd('k-prod-1')
  const results = await Promise.all(Array.from({ length: 12 }, () => recordEmailOpen(prisma, { notificationId: n.id, kind: 'production' })))
  ok('12 simultaneous requests -> exactly one claim', results.filter((r) => r.claimedNotice).length === 1)
  const sent = []
  await notifyAdminsOfOpen(prisma, { notificationId: n.id, kind: 'production' }, { send: async (x) => { sent.push(x) }, adminUrlFor })
  ok('notice names order, product, customer, journey link', sent.length === 2 && /TGI-ORD-2026-K7P4Q9/.test(sent[0].reference) && /Rug 5x8/.test(sent[0].reference) && sent[0].customerName === 'Acme Rugs' && sent[0].adminUrl === `https://x.test/production/${journey.id}`, JSON.stringify(sent[0]))
  const row = await prisma.notification.findUnique({ where: { id: n.id } })
  ok('openCount = 12 and openedAt set', row.openCount === 12 && row.openedAt != null)
}

console.log('\n-- a sample id cannot be used with the production kind (and vice versa)')
{
  const s = await mkSample('STAGE_CHANGED', 'k-sample-5')
  const r = await recordEmailOpen(prisma, { notificationId: s.id, kind: 'production' })
  ok('cross-kind token is a no-op', r.recorded === false)
  ok('nothing was written', (await prisma.sampleNotification.findUnique({ where: { id: s.id } })).openCount === 0)
}

console.log('\n-- migration 20261214200000: additive, backfills legacy opens, no RLS/grant change')
{
  const tables = ['crafttrack_sample_notifications', 'crafttrack_notifications']
  const policy = async () => JSON.stringify(await q(`SELECT c.relname::text AS relname, c.relrowsecurity, c.relforcerowsecurity, (SELECT count(*) FROM pg_policy p WHERE p.polrelid=c.oid)::int AS policies, c.relacl::text AS acl FROM pg_class c WHERE c.relname IN ('${tables.join("','")}') ORDER BY 1`))
  // Recreate the pre-migration shape for a row that was opened before this change, then run the migration SQL.
  const legacy = await mkSample('STAGE_CHANGED', 'k-legacy-1')
  const unopened = await mkSample('STAGE_CHANGED', 'k-legacy-2')
  const oldOpen = new Date('2026-11-20T08:30:00Z')
  await prisma.sampleNotification.update({ where: { id: legacy.id }, data: { openedAt: oldOpen, openCount: 3 } })
  const before = await policy()
  await prisma.$executeRawUnsafe(`ALTER TABLE crafttrack_sample_notifications DROP COLUMN "lastOpenedAt", DROP COLUMN "adminOpenNotifiedAt"`)
  await prisma.$executeRawUnsafe(`ALTER TABLE crafttrack_notifications DROP COLUMN "openedAt", DROP COLUMN "lastOpenedAt", DROP COLUMN "openCount", DROP COLUMN "adminOpenNotifiedAt"`)
  const m = psql(['-f', join(MIG, '20261214200000_crafttrack_email_open_notification', 'migration.sql')])
  ok('migration SQL applies cleanly to a populated database', m.status === 0, m.stderr)
  const rows = await q(`SELECT id, "openedAt", "lastOpenedAt", "adminOpenNotifiedAt", "openCount" FROM crafttrack_sample_notifications WHERE id IN ('${legacy.id}','${unopened.id}')`)
  const L = rows.find((x) => x.id === legacy.id), U = rows.find((x) => x.id === unopened.id)
  ok('legacy opened row: lastOpenedAt backfilled from openedAt', L.lastOpenedAt && +L.lastOpenedAt === +oldOpen)
  ok('legacy opened row: marked as already notified (no retroactive notices)', L.adminOpenNotifiedAt && +L.adminOpenNotifiedAt === +oldOpen)
  ok('existing openCount preserved', Number(L.openCount) === 3)
  ok('unopened row untouched', U.lastOpenedAt === null && U.adminOpenNotifiedAt === null)
  const prodCols = await q(`SELECT column_name::text AS column_name, is_nullable::text AS is_nullable FROM information_schema.columns WHERE table_name='crafttrack_notifications' AND column_name IN ('openedAt','lastOpenedAt','openCount','adminOpenNotifiedAt') ORDER BY 1`)
  ok('production table has 4 new columns; only openCount is NOT NULL (default 0)', prodCols.length === 4 && prodCols.filter((c) => c.is_nullable === 'NO').map((c) => c.column_name).join() === 'openCount')
  ok('RLS flags, policies and grants unchanged', (await policy()) === before)
}

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail === 0 ? 0 : 1)
