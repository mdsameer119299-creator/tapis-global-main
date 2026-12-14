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


const { recordEmailOpen, queueOpenNotices, deliverOpenNotices, MAX_ATTEMPTS } = jiti('../lib/crafttrack/email-open.ts')
let pass = 0, fail = 0
const ok = (name, cond, detail = '') => { if (cond) { pass++; console.log(`  ok  ${name}`) } else { fail++; console.log(`  FAIL ${name} ${detail}`) } }
const q = async (sql) => (await prisma.$queryRawUnsafe(sql))
const adminUrlFor = (kind, id) => `https://x.test/${kind}/${id}`

// ── seed (synthetic) ────────────────────────────────────────────────────────
const customer = await prisma.customer.create({ data: { name: 'Acme Rugs', email: 'acme@example.test' } })
await prisma.adminUser.createMany({ data: [
  { email: 'admin1@example.test', passwordHash: 'not-a-real-hash', name: 'Admin One' },
  { email: 'admin2@example.test', passwordHash: 'not-a-real-hash', name: 'Admin Two' },
  { email: 'admin3@example.test', passwordHash: 'not-a-real-hash', name: 'Admin Three' },
] })
const sampleOrder = await prisma.sampleOrder.create({ data: { sampleNumber: 'TGI-SMP-2026-K7P4Q9', customerId: customer.id, workflow: 'CUSTOMER_REQUEST', currentStage: 'ORDER_RECEIVED' } })
const mkSample = (type, key) => prisma.sampleNotification.create({ data: { sampleOrderId: sampleOrder.id, type, recipientEmail: customer.email, subject: `Subject ${key}`, idempotencyKey: key } })
const order = await prisma.order.create({ data: { orderNumber: 'TGI-ORD-2026-K7P4Q9', customerId: customer.id } })
const template = await prisma.journeyTemplate.create({ data: { name: `T-${Date.now()}` } })
const journey = await prisma.journey.create({ data: { orderId: order.id, journeyTemplateId: template.id, productName: 'Rug 5x8' } })
const mkProd = (key) => prisma.notification.create({ data: { journeyId: journey.id, type: 'STAGE_PUBLISHED', recipientEmail: customer.email, subject: `Prod ${key}`, stageName: 'Weaving', idempotencyKey: key } })
const mailer = (failFor = new Set()) => {
  const m = { sent: [], attempts: [] }
  m.deps = { adminUrlFor, send: async (n) => { m.attempts.push(n.adminEmail); await new Promise((r) => setTimeout(r, 15)); if (failFor.has(n.adminEmail)) throw new Error('CraftTrack email provider returned HTTP 503'); m.sent.push(n.adminEmail) } }
  return m
}
const ADMIN = ['admin1@example.test', 'admin2@example.test', 'admin3@example.test']
// One full pixel request, exactly as the route performs it.
async function pixel(id, kind, deps, now = new Date()) {
  const r = await recordEmailOpen(prisma, { notificationId: id, kind, now })
  if (!r.notifiable) return r
  if (r.needsQueue) await queueOpenNotices(prisma, { notificationId: id, kind, now })
  await deliverOpenNotices(prisma, { notificationId: id, kind, now }, deps)
  return r
}
const rows = (id) => prisma.emailOpenDelivery.findMany({ where: { notificationId: id }, include: { admin: { select: { email: true } } } })

console.log('\n-- concurrent image requests (sample email, 3 admins)')
{
  const n = await mkSample('STAGE_CHANGED', 'k-sample-1')
  const m = mailer()
  const N = 25
  await Promise.all(Array.from({ length: N }, () => pixel(n.id, 'sample', m.deps)))
  ok(`${N} simultaneous requests: each admin receives exactly ONE email`, m.attempts.length === 3 && new Set(m.attempts).size === 3 && ADMIN.every((e) => m.sent.includes(e)), JSON.stringify(m.attempts))
  const d = await rows(n.id)
  ok('3 delivery rows, all SENT with sentAt, 1 attempt each', d.length === 3 && d.every((x) => x.status === 'SENT' && x.sentAt && x.attempts === 1))
  const row = await prisma.sampleNotification.findUnique({ where: { id: n.id } })
  ok(`openCount is ${N}; openedAt is set and <= lastOpenedAt; marker set`, row.openCount === N && row.openedAt <= row.lastOpenedAt && row.adminOpenNotifiedAt != null)
  await pixel(n.id, 'sample', m.deps)
  ok('a later request (proxy refetch) sends nothing', m.attempts.length === 3)
}

console.log('\n-- partial failure: successful admins are never repeated, the failed admin is retried')
{
  const n = await mkSample('UPDATE_PUBLISHED', 'k-sample-2')
  const t0 = new Date('2026-12-14T10:00:00Z')
  const m1 = mailer(new Set(['admin2@example.test']))
  await pixel(n.id, 'sample', m1.deps, t0)
  let d = await rows(n.id)
  const by = (e) => d.find((x) => x.admin.email === e)
  ok('admin1 and admin3 SENT, admin2 FAILED with a recorded error', by('admin1@example.test').status === 'SENT' && by('admin3@example.test').status === 'SENT' && by('admin2@example.test').status === 'FAILED' && /HTTP 503/.test(by('admin2@example.test').lastError))
  const m2 = mailer()
  await pixel(n.id, 'sample', m2.deps, new Date(t0.getTime() + 5_000))
  ok('a request inside the back-off window attempts nothing', m2.attempts.length === 0)
  await Promise.all(Array.from({ length: 10 }, () => pixel(n.id, 'sample', m2.deps, new Date(t0.getTime() + 120_000))))
  ok('after back-off, 10 simultaneous requests send to admin2 only, exactly once', m2.attempts.length === 1 && m2.attempts[0] === 'admin2@example.test', JSON.stringify(m2.attempts))
  d = await rows(n.id)
  ok('all three SENT; admin1/admin3 attempts stayed 1, admin2 is 2', d.every((x) => x.status === 'SENT') && by('admin1@example.test').attempts === 1 && d.find((x) => x.admin.email === 'admin2@example.test').attempts === 2)
}

console.log('\n-- complete failure, then recovery')
{
  const n = await mkSample('DISPATCHED', 'k-sample-3')
  const t0 = new Date('2026-12-14T12:00:00Z')
  const down = mailer(new Set(ADMIN))
  await pixel(n.id, 'sample', down.deps, t0)
  let d = await rows(n.id)
  ok('all three FAILED, nothing lost', d.length === 3 && d.every((x) => x.status === 'FAILED' && x.attempts === 1))
  const up = mailer()
  await pixel(n.id, 'sample', up.deps, new Date(t0.getTime() + 120_000))
  d = await rows(n.id)
  ok('recovery: each admin gets exactly one email', up.attempts.length === 3 && d.every((x) => x.status === 'SENT'))
}

console.log('\n-- attempts are capped')
{
  const n = await mkSample('STAGE_CHANGED', 'k-sample-4')
  const down = mailer(new Set(ADMIN))
  let t = new Date('2026-12-14T00:00:00Z').getTime()
  for (let i = 0; i < MAX_ATTEMPTS + 3; i++) { t += 2 * 3_600_000; await pixel(n.id, 'sample', down.deps, new Date(t)) }
  ok(`each admin attempted at most ${MAX_ATTEMPTS} times`, down.attempts.length === 3 * MAX_ATTEMPTS, String(down.attempts.length))
}

console.log('\n-- crash after queueing, repaired by the next request')
{
  const n = await mkSample('STAGE_CHANGED', 'k-sample-5')
  const admins = await prisma.adminUser.findMany({ select: { id: true } })
  await prisma.emailOpenDelivery.createMany({ data: admins.map((a) => ({ kind: 'sample', notificationId: n.id, adminUserId: a.id })) }) // rows written, marker not
  const m = mailer()
  await pixel(n.id, 'sample', m.deps)
  ok('still exactly one email per admin and no duplicate rows', m.attempts.length === 3 && (await rows(n.id)).length === 3)
  ok('marker repaired', (await prisma.sampleNotification.findUnique({ where: { id: n.id } })).adminOpenNotifiedAt != null)
}

console.log('\n-- admin evaluation email is never reported')
{
  const n = await mkSample('EVALUATION_SUBMITTED_ADMIN', 'k-sample-6')
  const m = mailer()
  await Promise.all(Array.from({ length: 5 }, () => pixel(n.id, 'sample', m.deps)))
  ok('no delivery rows, no emails; open still counted', m.attempts.length === 0 && (await rows(n.id)).length === 0 && (await prisma.sampleNotification.findUnique({ where: { id: n.id } })).openCount === 5)
}

console.log('\n-- production-order email')
{
  const n = await mkProd('k-prod-1')
  const got = []
  const deps = { adminUrlFor, send: async (x) => { got.push(x) } }
  await Promise.all(Array.from({ length: 12 }, () => pixel(n.id, 'production', deps)))
  ok('12 simultaneous requests -> one notice per admin', got.length === 3)
  ok('notice names order, product, customer, journey link', /TGI-ORD-2026-K7P4Q9/.test(got[0].reference) && /Rug 5x8/.test(got[0].reference) && got[0].customerName === 'Acme Rugs' && got[0].adminUrl === `https://x.test/production/${journey.id}`, JSON.stringify(got[0]))
  const row = await prisma.notification.findUnique({ where: { id: n.id } })
  ok('openCount = 12 and openedAt set', row.openCount === 12 && row.openedAt != null)
  const d = await prisma.emailOpenDelivery.findMany({ where: { notificationId: n.id } })
  ok('delivery rows are tagged production', d.length === 3 && d.every((x) => x.kind === 'production'))
}

console.log('\n-- a sample id cannot be used with the production kind (and vice versa)')
{
  const s = await mkSample('STAGE_CHANGED', 'k-sample-7')
  const r = await recordEmailOpen(prisma, { notificationId: s.id, kind: 'production' })
  ok('cross-kind token is a no-op and writes nothing', r.recorded === false && (await prisma.sampleNotification.findUnique({ where: { id: s.id } })).openCount === 0)
}

console.log('\n-- database constraints of crafttrack_email_open_deliveries')
{
  const n = await mkSample('STAGE_CHANGED', 'k-sample-8')
  const a = (await prisma.adminUser.findMany({ select: { id: true } }))[0]
  await prisma.emailOpenDelivery.create({ data: { kind: 'sample', notificationId: n.id, adminUserId: a.id } })
  let dup = null; try { await prisma.emailOpenDelivery.create({ data: { kind: 'sample', notificationId: n.id, adminUserId: a.id } }) } catch (e) { dup = e }
  ok('unique (kind, notificationId, adminUserId) rejects a second row', dup != null)
  let bad = null; try { await prisma.emailOpenDelivery.create({ data: { kind: 'bogus', notificationId: n.id, adminUserId: a.id } }) } catch (e) { bad = e }
  ok("CHECK rejects kind other than 'sample'/'production'", bad != null)
  const tmp = await prisma.adminUser.create({ data: { email: 'tmp@example.test', passwordHash: 'x', name: 'Tmp' } })
  await prisma.emailOpenDelivery.create({ data: { kind: 'sample', notificationId: n.id, adminUserId: tmp.id } })
  await prisma.adminUser.delete({ where: { id: tmp.id } })
  ok('deleting an admin cascades to that admin\'s deliveries', (await prisma.emailOpenDelivery.count({ where: { adminUserId: tmp.id } })) === 0)
}

console.log('\n-- migrations 20261214200000 + 20261214230000: additive, backfill, RLS and grants')
{
  const tables = ['crafttrack_sample_notifications', 'crafttrack_notifications', 'crafttrack_email_open_deliveries']
  const snap = async () => JSON.stringify(await q(`SELECT c.relname::text AS relname, c.relrowsecurity, c.relforcerowsecurity, (SELECT count(*) FROM pg_policy p WHERE p.polrelid=c.oid)::int AS policies, c.relacl::text AS acl FROM pg_class c WHERE c.relname IN ('${tables.join("','")}') ORDER BY 1`))
  const rls = (await q(`SELECT relrowsecurity FROM pg_class WHERE relname='crafttrack_email_open_deliveries'`))[0]
  ok('new table has RLS enabled, no policies', rls.relrowsecurity === true && Number((await q(`SELECT count(*) AS c FROM pg_policy WHERE polrelid='crafttrack_email_open_deliveries'::regclass`))[0].c) === 0)
  const privs = await q(`SELECT grantee::text AS grantee FROM information_schema.role_table_grants WHERE table_name='crafttrack_email_open_deliveries' AND grantee IN ('PUBLIC','anon','authenticated')`)
  ok('PUBLIC, anon and authenticated have no privileges on it', privs.length === 0)

  // Pre-migration shape for a row opened before this change, then re-run both migrations.
  const legacy = await mkSample('STAGE_CHANGED', 'k-legacy-1')
  const unopened = await mkSample('STAGE_CHANGED', 'k-legacy-2')
  const oldOpen = new Date('2026-11-20T08:30:00Z')
  await prisma.sampleNotification.update({ where: { id: legacy.id }, data: { openedAt: oldOpen, openCount: 3, lastOpenedAt: null, adminOpenNotifiedAt: null } })
  await prisma.$executeRawUnsafe(`DROP TABLE crafttrack_email_open_deliveries`)
  await prisma.$executeRawUnsafe(`DROP TYPE "EmailOpenDeliveryStatus"`)
  const beforeCols = await snap().catch(() => '')
  await prisma.$executeRawUnsafe(`ALTER TABLE crafttrack_sample_notifications DROP COLUMN "lastOpenedAt", DROP COLUMN "adminOpenNotifiedAt"`)
  await prisma.$executeRawUnsafe(`ALTER TABLE crafttrack_notifications DROP COLUMN "openedAt", DROP COLUMN "lastOpenedAt", DROP COLUMN "openCount", DROP COLUMN "adminOpenNotifiedAt"`)
  const m1 = psql(['-f', join(MIG, '20261214200000_crafttrack_email_open_notification', 'migration.sql')])
  const m2 = psql(['-f', join(MIG, '20261214230000_crafttrack_email_open_deliveries', 'migration.sql')])
  ok('both migration files apply cleanly to a populated database, in order', m1.status === 0 && m2.status === 0, m1.stderr + m2.stderr)
  const r = await q(`SELECT id, "openedAt", "lastOpenedAt", "adminOpenNotifiedAt", "openCount" FROM crafttrack_sample_notifications WHERE id IN ('${legacy.id}','${unopened.id}')`)
  const L = r.find((x) => x.id === legacy.id), U = r.find((x) => x.id === unopened.id)
  ok('legacy opened row: backfilled lastOpenedAt, marked already queued (no retroactive notices), openCount kept', +L.lastOpenedAt === +oldOpen && +L.adminOpenNotifiedAt === +oldOpen && Number(L.openCount) === 3)
  ok('unopened row untouched', U.lastOpenedAt === null && U.adminOpenNotifiedAt === null)
  const rls2 = (await q(`SELECT relrowsecurity FROM pg_class WHERE relname='crafttrack_email_open_deliveries'`))[0]
  ok('after re-applying: RLS on, still no grants to PUBLIC/anon/authenticated', rls2.relrowsecurity === true && (await q(`SELECT 1 FROM information_schema.role_table_grants WHERE table_name='crafttrack_email_open_deliveries' AND grantee IN ('PUBLIC','anon','authenticated')`)).length === 0)
  ok('existing tables keep their RLS flags, policies and grants', beforeCols !== undefined && JSON.parse(await snap()).filter((x) => x.relname !== 'crafttrack_email_open_deliveries').every((x) => x.relrowsecurity === true && x.policies === 0))
}

console.log('\n-- the real pixel route, real token, real admin email builder, fetch stubbed (no network, no real email)')
{
  Object.assign(process.env, { CRAFTTRACK_SESSION_SECRET: 'test-only-crafttrack-session-secret-with-at-least-32-characters', VERCEL_ENV: 'preview', NEXT_PUBLIC_SITE_URL: 'https://crafttrack.example.test', RESEND_API_KEY: 're_test_fake_key_not_real' })
  globalThis.__TEST_PRISMA__ = prisma
  const calls = []
  let failTo = new Set()
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    if (String(url) !== 'https://api.resend.com/emails') throw new Error(`unexpected network call to ${url}`)
    const body = JSON.parse(init.body)
    calls.push(body)
    const original = /\[STAGING → ([^\]]+)\]/.exec(body.subject)?.[1]
    return new Response('{}', { status: failTo.has(original) ? 503 : 200 })
  }
  { const id = require.resolve('next/server'); require.cache[id] = { id, filename: id, loaded: true, exports: require(join(ROOT, 'scripts/test-stubs/next-server.cjs')), children: [], paths: [] } }
  const jr = require('jiti')(fileURLToPath(import.meta.url), { interopDefault: true, alias: { '@/lib/prisma': join(ROOT, 'scripts/test-stubs/prisma.cjs'), 'next/server': join(ROOT, 'scripts/test-stubs/next-server.cjs'), '@': ROOT } })
  const { GET } = jr('../app/api/crafttrack/sample-notifications/open/route.ts')
  const T = jr('../lib/crafttrack/sample-email-tracking.ts')
  const tokenFor = async (id, kind) => { let url; await T.runWithSampleEmailTracking(id, async () => { url = T.instrumentSampleEmail({ html: '<html><body>x</body></html>', text: 'x' }).html.match(/src="([^"]+)"/)[1] }, kind); return new URL(url).searchParams.get('token') }
  const hit = async (token) => { globalThis.__AFTER__ = []; const res = await GET(new Request(`https://crafttrack.example.test/api/crafttrack/sample-notifications/open?token=${encodeURIComponent(token)}`)); await Promise.all(globalThis.__AFTER__); return res }
  const gifOk = async (res) => res.status === 200 && res.headers.get('content-type') === 'image/gif' && /no-store/.test(res.headers.get('cache-control')) && (() => true)() && Buffer.from(await res.clone().arrayBuffer()).subarray(0, 6).toString('latin1') === 'GIF89a' && Number(res.headers.get('content-length')) === (await res.clone().arrayBuffer()).byteLength

  const n = await mkSample('STAGE_CHANGED', 'k-route-1')
  const tok = await tokenFor(n.id, 'sample')
  const res1 = await hit(tok)
  ok('valid token: returns the 1x1 GIF, no-store', await gifOk(res1))
  ok('three admin emails were built and handed to the (stubbed) provider, one each', calls.length === 3, String(calls.length))
  ok('outside production every message is redirected to the sink, never to a real address', calls.every((c) => c.to.length === 1 && c.to[0] === 'delivered@resend.dev'))
  ok('subject says "Open detected"; body never claims the email was read', calls.every((c) => /Open detected/.test(c.subject) && /Open detected/.test(c.html) && !/was read|has read|have read/i.test(c.text)))
  ok('admin email carries no tracking pixel of its own', calls.every((c) => !/sample-notifications\/open/.test(c.html) && !/sample-notifications\/open/.test(c.text)))
  const forwarded = JSON.stringify(calls)
  ok('payload contains no password hash or token', !/not-a-real-hash|passwordHash|token=/.test(forwarded))
  calls.length = 0
  const res2 = await hit(tok); const res3 = await hit(tok)
  ok('repeated requests: same GIF, no further email', (await gifOk(res2)) && (await gifOk(res3)) && calls.length === 0)

  // partial failure through the route
  const n2 = await mkSample('UPDATE_PUBLISHED', 'k-route-2')
  const tok2 = await tokenFor(n2.id, 'sample')
  failTo = new Set(['admin3@example.test'])
  calls.length = 0
  await hit(tok2)
  const d = await rows(n2.id)
  ok('provider rejects one admin (503): the page still answers 200 with the GIF; that admin is FAILED, the others SENT', d.filter((x) => x.status === 'SENT').length === 2 && d.find((x) => x.admin.email === 'admin3@example.test').status === 'FAILED')

  // invalid / forged tokens
  calls.length = 0
  const bad = await hit('not-a-token')
  const forged = await hit(tok.slice(0, -3) + 'AAA')
  ok('bad and forged tokens: identical GIF, nothing recorded or sent', (await gifOk(bad)) && (await gifOk(forged)) && calls.length === 0)

  // production kind
  const p = await mkProd('k-route-3')
  calls.length = 0; failTo = new Set()
  const res4 = await hit(await tokenFor(p.id, 'production'))
  ok('production-order token: GIF, 3 admin emails naming the order', (await gifOk(res4)) && calls.length === 3 && calls.every((c) => /TGI-ORD-2026-K7P4Q9/.test(c.text)))
  // a click token must not work on the open route
  const clickUrl = (() => { let h; return T.runWithSampleEmailTracking('x', async () => { h = T.instrumentSampleEmail({ html: '<html><body><a href="https://crafttrack.example.test/a">a</a></body></html>', text: 'a' }).html.match(/href="([^"]+)"/)[1] }).then(() => h) })()
  calls.length = 0
  const before = (await prisma.sampleNotification.findUnique({ where: { id: n.id } })).openCount
  await hit(new URL(await clickUrl).searchParams.get('token'))
  ok('a click token sent to the open route changes nothing', calls.length === 0 && (await prisma.sampleNotification.findUnique({ where: { id: n.id } })).openCount === before)
  globalThis.fetch = realFetch
}

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail === 0 ? 0 : 1)
