// Real-Postgres concurrency tests for the two CraftTrack email races:
//   A. claiming a FAILED notification (lib/crafttrack/send-logged-email.ts)
//   B. publishing a production update   (lib/crafttrack/publish-production-update.ts)
//
// Why a real database: the bugs are interleavings between statements, which an
// in-memory fake can only imitate. This runs the real Prisma client against a
// THROWAWAY PostgreSQL cluster created in /tmp, listening on 127.0.0.1 on a free
// port, with synthetic data and a fake email sender. It never reads .env, unsets
// every PG*/DATABASE_URL variable, installs and downloads nothing, and deletes
// the cluster on exit. It cannot reach Staging or Production.
//
// Determinism: instead of racing on timing, each concurrent scenario first takes
// a row lock from a separate transaction, starts both requests, waits until
// Postgres reports BOTH are blocked on that lock (pg_stat_activity), and only
// then releases it. Both requests are therefore provably in flight at once.
//
// Usage: node scripts/crafttrack-concurrency-pg.test.mjs
//        PG_BIN=/path/to/postgresql/<major>/bin node scripts/crafttrack-concurrency-pg.test.mjs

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
const { sendLoggedEmail } = jiti('../lib/crafttrack/send-logged-email.ts')
const { publishProductionUpdate } = jiti('../lib/crafttrack/publish-production-update.ts')
const { retryNotification } = jiti('../lib/crafttrack/retry-notification.ts')
const { isLeaseExpired, PENDING_LEASE_MS } = jiti('../lib/crafttrack/notification-lease.ts')
const { sendAndRecordStageNotification } = jiti('../lib/crafttrack/send-stage-notification.ts')

let pass = 0, fail = 0
const ok = (name, cond, detail = '') => { if (cond) { pass++; console.log(`  ok  ${name}`) } else { fail++; console.log(`  FAIL ${name} ${detail}`) } }
const sleep = (ms) => new Promise((res) => setTimeout(res, ms))

// ── helpers ────────────────────────────────────────────────────────────────
let seq = 0
const TEST_REFERENCE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'
function testProductionReferenceCode(value) {
  let n = value
  let code = ''
  for (let i = 0; i < 6; i++) {
    code = TEST_REFERENCE_ALPHABET[n % TEST_REFERENCE_ALPHABET.length] + code
    n = Math.floor(n / TEST_REFERENCE_ALPHABET.length)
  }
  return code
}
async function seedUpdate({ published = false } = {}) {
  seq++
  const template = await prisma.journeyTemplate.create({ data: { name: `T${seq}-${Date.now()}`, description: 'test' } })
  const customer = await prisma.customer.create({ data: { name: 'QA', email: `qa${seq}-${Date.now()}@example.com` } })
  const orderNumber = `TGI-ORD-2026-${testProductionReferenceCode(seq)}`
  const order = await prisma.order.create({ data: { orderNumber, customerId: customer.id } })
  const journey = await prisma.journey.create({ data: { orderId: order.id, journeyTemplateId: template.id, productName: 'Rug' } })
  const stage = await prisma.journeyStage.create({ data: { journeyId: journey.id, sequence: 1, draftName: 'Handcrafting' } })
  const update = await prisma.productionUpdate.create({ data: { stageId: stage.id, draftTitle: 'Week 1', draftBody: 'Weaving started.' } })
  return { template, customer, order, journey, stage, update }
}
const countEmailsFor = (log, updateId) => log.filter((e) => e.title && e.updateId === updateId).length

function emailRecorder() {
  const log = []
  return { log, sendEmail: async (args) => { log.push({ to: args.customerEmail, title: args.title }); await sleep(5) } }
}

async function waitForLockWaiters(n, timeoutMs = 15000) {
  const start = Date.now()
  for (;;) {
    const rows = await prisma.$queryRaw`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`
    if (rows[0].n >= n) return rows[0].n
    if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for ${n} blocked backends (saw ${rows[0].n})`)
    await sleep(20)
  }
}

/** Holds FOR UPDATE on one row from a separate transaction, runs `start()` (which
 * must launch the concurrent requests and return their promises), waits until
 * `waiters` backends are blocked on the lock, then releases it. */
async function withHeldRow(table, id, waiters, start) {
  let release
  const gate = new Promise((res) => { release = res })
  let locked
  const lockedP = new Promise((res) => { locked = res })
  const holder = prisma.$transaction(async (tx) => {
    await tx.$queryRawUnsafe(`SELECT "id" FROM "${table}" WHERE "id" = $1 FOR UPDATE`, id)
    locked()
    await gate
  }, { maxWait: 20000, timeout: 60000 })
  await lockedP
  let promises = []
  try {
    promises = start()
    await waitForLockWaiters(waiters)
  } finally {
    release()
    await holder
  }
  return Promise.allSettled(promises)
}

// ═══════════════════════════════════════════════════════════════════════════
// A. Notification claim (sendLoggedEmail)
// ═══════════════════════════════════════════════════════════════════════════
console.log('\nA. notification claim: two simultaneous retries of one FAILED row')
async function failedRow() {
  const { journey, customer } = await seedUpdate()
  const key = `customer-welcome:${customer.id}`
  const row = await prisma.notification.create({
    data: { journeyId: journey.id, type: 'CUSTOMER_WELCOME', recipientEmail: customer.email, idempotencyKey: key, subject: 'Welcome', status: 'FAILED', errorMessage: 'provider returned HTTP 401' },
  })
  return { journey, customer, key, row }
}
const attempt = (ctx, counter) => sendLoggedEmail({
  journeyId: ctx.journey.id, type: 'CUSTOMER_WELCOME', recipientEmail: ctx.customer.email, idempotencyKey: ctx.key, subject: 'Welcome',
  send: async () => { counter.n++; await sleep(5) },
}, { db: prisma })

{
  const ctx = await failedRow()
  const counter = { n: 0 }
  const results = await withHeldRow('crafttrack_notifications', ctx.row.id, 2, () => [attempt(ctx, counter), attempt(ctx, counter)])
  const values = results.map((x) => x.status === 'fulfilled' ? x.value : { ok: false, threw: true })
  const rows = await prisma.notification.findMany({ where: { idempotencyKey: ctx.key } })
  ok('both requests were in flight at once (2 blocked on the row)', results.length === 2)
  ok('exactly ONE email is sent', counter.n === 1, `(sent ${counter.n})`)
  ok('exactly one request reports a send, the other is skipped', values.filter((v) => v.ok && !v.skipped).length === 1 && values.filter((v) => v.skipped).length === 1, JSON.stringify(values))
  ok('the existing notification id is preserved (one row, same id)', rows.length === 1 && rows[0].id === ctx.row.id)
  ok('the row ends SENT with the earlier error cleared', rows[0].status === 'SENT' && rows[0].errorMessage === null)
  const third = await attempt(ctx, counter)
  ok('a retry AFTER successful sending is rejected without another email', counter.n === 1 && third.skipped === true && third.ok === true, JSON.stringify(third))
}

console.log('\nA. ordinary failed retry and failed-again retry')
{
  const ctx = await failedRow()
  const failing = { n: 0 }
  const f = await sendLoggedEmail({ journeyId: ctx.journey.id, type: 'CUSTOMER_WELCOME', recipientEmail: ctx.customer.email, idempotencyKey: ctx.key, subject: 'Welcome', send: async () => { failing.n++; throw new Error('provider returned HTTP 502') } }, { db: prisma })
  let row = await prisma.notification.findUnique({ where: { id: ctx.row.id } })
  ok('a retry whose send fails leaves the SAME row FAILED with the new error', f.ok === false && !f.skipped && row.status === 'FAILED' && /502/.test(row.errorMessage ?? '') && failing.n === 1)
  const counter = { n: 0 }
  const g = await attempt(ctx, counter)
  row = await prisma.notification.findUnique({ where: { id: ctx.row.id } })
  ok('a later retry can still claim the FAILED row and succeed', g.ok === true && !g.skipped && counter.n === 1 && row.status === 'SENT')
  ok('still exactly one row for the key', (await prisma.notification.count({ where: { idempotencyKey: ctx.key } })) === 1)
}

console.log('\nA. first send (no row yet): eight simultaneous requests')
{
  const { journey, customer } = await seedUpdate()
  const key = `order-summary:${customer.id}`
  const counter = { n: 0 }
  const results = await Promise.all(Array.from({ length: 8 }, () => sendLoggedEmail({ journeyId: journey.id, type: 'ORDER_SUMMARY', recipientEmail: customer.email, idempotencyKey: key, subject: 'S', send: async () => { counter.n++; await sleep(20) } }, { db: prisma })))
  ok('exactly ONE email is sent for eight simultaneous first sends', counter.n === 1, `(sent ${counter.n})`)
  ok('one request sent, seven skipped', results.filter((v) => v.ok && !v.skipped).length === 1 && results.filter((v) => v.skipped).length === 7, JSON.stringify(results))
  ok('exactly one notification row', (await prisma.notification.count({ where: { idempotencyKey: key } })) === 1)
}

console.log('\nA. PENDING leases')
{
  const ctx = await failedRow()
  await prisma.notification.update({ where: { id: ctx.row.id }, data: { status: 'PENDING', sentAt: new Date() } })
  const counter = { n: 0 }
  const fresh = await attempt(ctx, counter)
  ok('a fresh PENDING row (another request is sending) is NOT claimable', counter.n === 0 && fresh.skipped === true && fresh.ok === false)

  await prisma.notification.update({ where: { id: ctx.row.id }, data: { sentAt: new Date(Date.now() - 10 * 60 * 1000) } })
  const results = await withHeldRow('crafttrack_notifications', ctx.row.id, 2, () => [attempt(ctx, counter), attempt(ctx, counter)])
  ok('a stale PENDING lease (10 min old) is claimed by exactly ONE of two simultaneous requests', counter.n === 1 && results.length === 2, `(sent ${counter.n})`)
}

// ═══════════════════════════════════════════════════════════════════════════
// B. Production update publish
// ═══════════════════════════════════════════════════════════════════════════
const publish = (ctx, rec, actor = 'admin@example.com') => publishProductionUpdate({ updateId: ctx.update.id, actor }, { db: prisma, sendEmail: rec.sendEmail })
const keyRows = (updateId) => prisma.notification.findMany({ where: { productionUpdateId: updateId }, orderBy: { idempotencyKey: 'asc' } })

console.log('\nB. publishing the same unchanged update twice in a row (the staging failure)')
{
  const ctx = await seedUpdate()
  const rec = emailRecorder()
  const first = await publish(ctx, rec)
  const second = await publish(ctx, rec)
  const u = await prisma.productionUpdate.findUnique({ where: { id: ctx.update.id } })
  ok('first publish creates version 1 and sends one email', first.kind === 'published' && first.version === 1 && rec.log.length === 1)
  ok('second publish of unchanged content is a no-op (no new version)', second.kind === 'unchanged' && u.version === 1, JSON.stringify(second))
  ok('no second email', rec.log.length === 1, `(emails ${rec.log.length})`)
  ok('exactly one publish event and one notification row', (await prisma.stageEvent.count({ where: { stageId: ctx.stage.id, type: 'PRODUCTION_UPDATE_PUBLISHED' } })) === 1 && (await keyRows(ctx.update.id)).length === 1)
}

console.log('\nB. two simultaneous publishes (both provably in flight)')
{
  const ctx = await seedUpdate()
  const rec = emailRecorder()
  const results = await withHeldRow('crafttrack_production_updates', ctx.update.id, 2, () => [publish(ctx, rec), publish(ctx, rec)])
  const u = await prisma.productionUpdate.findUnique({ where: { id: ctx.update.id } })
  const values = results.map((x) => x.status === 'fulfilled' ? x.value : { kind: 'error', reason: String(x.reason?.message ?? x.reason) })
  ok('both requests complete without an error', values.every((v) => v.kind === 'published' || v.kind === 'unchanged'), JSON.stringify(values))
  ok('exactly one request published, the other reported unchanged', values.filter((v) => v.kind === 'published').length === 1 && values.filter((v) => v.kind === 'unchanged').length === 1, JSON.stringify(values))
  ok('exactly ONE version is created', u.version === 1, `(version ${u.version})`)
  ok('exactly ONE email is sent', rec.log.length === 1, `(emails ${rec.log.length})`)
  const rows = await keyRows(ctx.update.id)
  ok('one notification row, keyed to version 1, SENT', rows.length === 1 && rows[0].idempotencyKey === `production-update:${ctx.update.id}:1` && rows[0].status === 'SENT')
}

console.log('\nB. eight simultaneous publishes (unblocked burst)')
{
  const ctx = await seedUpdate()
  const rec = emailRecorder()
  const results = await Promise.allSettled(Array.from({ length: 8 }, () => publish(ctx, rec)))
  const u = await prisma.productionUpdate.findUnique({ where: { id: ctx.update.id } })
  ok('no request errors', results.every((x) => x.status === 'fulfilled'), JSON.stringify(results.filter((x) => x.status === 'rejected').map((x) => String(x.reason?.message))))
  ok('exactly ONE version', u.version === 1, `(version ${u.version})`)
  ok('exactly ONE email', rec.log.length === 1, `(emails ${rec.log.length})`)
  ok('exactly one publish event', (await prisma.stageEvent.count({ where: { stageId: ctx.stage.id, type: 'PRODUCTION_UPDATE_PUBLISHED' } })) === 1)
}

console.log('\nB. legitimate republishing still works')
{
  const ctx = await seedUpdate()
  const rec = emailRecorder()
  await publish(ctx, rec)
  await prisma.productionUpdate.update({ where: { id: ctx.update.id }, data: { draftTitle: 'Week 1 (corrected)', draftBody: 'Weaving started on the 3rd loom.' } })
  const second = await publish(ctx, rec)
  const u = await prisma.productionUpdate.findUnique({ where: { id: ctx.update.id } })
  ok('an intentional edit then publish creates version 2', second.kind === 'published' && second.version === 2 && u.version === 2)
  ok('the customer-visible copy is the edited draft', u.publishedTitle === 'Week 1 (corrected)' && u.publishedBody === 'Weaving started on the 3rd loom.')
  ok('a second email is sent for the second version', rec.log.length === 2 && rec.log[1].title === 'Week 1 (corrected)')
  const rows = await keyRows(ctx.update.id)
  ok('two notification rows, one per version', rows.length === 2 && rows[0].idempotencyKey.endsWith(':1') && rows[1].idempotencyKey.endsWith(':2'))
  const third = await publish(ctx, rec)
  ok('publishing again without a further change is a no-op', third.kind === 'unchanged' && rec.log.length === 2)
}

console.log('\nB. republish after adding a photo (text unchanged)')
{
  const ctx = await seedUpdate()
  const rec = emailRecorder()
  await publish(ctx, rec)
  const media = await prisma.productionUpdateMedia.create({ data: { updateId: ctx.update.id, blobPath: 'crafttrack/test/photo.png', sortOrder: 0 } })
  const second = await publish(ctx, rec)
  const m = await prisma.productionUpdateMedia.findUnique({ where: { id: media.id } })
  ok('a newly attached photo counts as a change and creates version 2', second.kind === 'published' && second.version === 2)
  ok('the photo becomes published', m.isPublished === true)
  ok('and the customer is emailed about version 2', rec.log.length === 2)
}

console.log('\nB. two simultaneous publishes after an intentional edit')
{
  const ctx = await seedUpdate()
  const rec = emailRecorder()
  await publish(ctx, rec)
  await prisma.productionUpdate.update({ where: { id: ctx.update.id }, data: { draftBody: 'Edited body.' } })
  const results = await withHeldRow('crafttrack_production_updates', ctx.update.id, 2, () => [publish(ctx, rec), publish(ctx, rec)])
  const u = await prisma.productionUpdate.findUnique({ where: { id: ctx.update.id } })
  ok('exactly one new version (2), not 2 and 3', u.version === 2, `(version ${u.version})`)
  ok('exactly two emails in total (v1 and v2)', rec.log.length === 2, `(emails ${rec.log.length})`)
  ok('neither request errored', results.every((x) => x.status === 'fulfilled'))
}

console.log('\nB. delivery states on an unchanged publish')
{
  // first send FAILED: an unchanged publish must not silently re-send; retry is the admin\'s explicit action
  const ctx = await seedUpdate()
  const failing = { log: [], sendEmail: async () => { throw new Error('provider returned HTTP 401') } }
  const first = await publish(ctx, failing)
  const again = await publish(ctx, emailRecorder())
  const rows = await keyRows(ctx.update.id)
  ok('a failed first send is recorded FAILED and reported', first.kind === 'published' && first.notification === 'FAILED' && rows[0].status === 'FAILED')
  ok('publishing again unchanged does not re-send; the row stays FAILED for the explicit Retry', again.kind === 'unchanged' && rows.length === 1)

  // crash recovery: published but the process died before any notification row existed
  const ctx2 = await seedUpdate()
  await prisma.productionUpdate.update({ where: { id: ctx2.update.id }, data: { publishedTitle: 'Week 1', publishedBody: 'Weaving started.', publishedOccurredAt: ctx2.update.draftOccurredAt, publishedAt: new Date(), publishedBy: 'admin', version: 1 } })
  const rec2 = emailRecorder()
  const results = await Promise.all([publish(ctx2, rec2), publish(ctx2, rec2), publish(ctx2, rec2)])
  ok('published-but-never-emailed update: three simultaneous publishes send the missing email exactly once', rec2.log.length === 1 && results.every((v) => v.kind === 'unchanged'), `(emails ${rec2.log.length}) ${JSON.stringify(results)}`)
  ok('and it is recorded as one SENT notification for version 1', (await keyRows(ctx2.update.id)).length === 1)
}

console.log('\nB. missing update')
{
  const none = await publishProductionUpdate({ updateId: 'does-not-exist', actor: 'a' }, { db: prisma, sendEmail: async () => {} })
  ok('an unknown update id reports not-found', none.kind === 'not-found')
}

// ═══════════════════════════════════════════════════════════════════════════
// C. The retry operation behind POST /api/admin/crafttrack/notifications/:id/retry
// ═══════════════════════════════════════════════════════════════════════════
const retryDeps = (counters) => ({
  db: prisma,
  buildSetupUrl: async () => 'https://example.test/crafttrack/set-password?token=test',
  sendWelcome: async () => { counters.welcome++; await sleep(5) },
  sendOrderSummary: async () => { counters.summary++; await sleep(5) },
  sendProductionUpdate: async () => { counters.update++; await sleep(5) },
  sendStage: (input, d) => sendAndRecordStageNotification(input, { ...d, sendEmail: async () => { counters.stage++; await sleep(5) } }),
})
const newCounters = () => ({ welcome: 0, summary: 0, update: 0, stage: 0 })

console.log('\nC. retry route: simultaneous retries of one failed production-update notification')
{
  const ctx = await seedUpdate()
  const rec = emailRecorder()
  await publish(ctx, { sendEmail: async () => { throw new Error('provider returned HTTP 401') } })
  const row = (await keyRows(ctx.update.id))[0]
  const counters = newCounters()
  const results = await withHeldRow('crafttrack_notifications', row.id, 2, () => [retryNotification(row.id, retryDeps(counters)), retryNotification(row.id, retryDeps(counters))])
  const statuses = results.map((x) => x.status === 'fulfilled' ? x.value.status : 500).sort()
  ok('exactly ONE email is sent', counters.update === 1, `(sent ${counters.update})`)
  ok('one request returns 200 and the loser returns 409 (not a second send)', statuses[0] === 200 && statuses[1] === 409, JSON.stringify(statuses))
  const after = await keyRows(ctx.update.id)
  ok('same notification id, still one row, now SENT', after.length === 1 && after[0].id === row.id && after[0].status === 'SENT')
  const late = await retryNotification(row.id, retryDeps(counters))
  ok('a retry after success is rejected (400) without another email', late.status === 400 && counters.update === 1, JSON.stringify(late))
}

console.log('\nC. retry route: ordinary retry, failed retry, then successful retry (welcome)')
{
  const ctx = await failedRow()
  const counters = newCounters()
  const failing = { ...retryDeps(counters), sendWelcome: async () => { counters.welcome++; throw new Error('provider returned HTTP 502') } }
  const bad = await retryNotification(ctx.row.id, failing)
  let row = await prisma.notification.findUnique({ where: { id: ctx.row.id } })
  ok('a retry whose provider call fails returns 502 and leaves the row FAILED', bad.status === 502 && row.status === 'FAILED' && counters.welcome === 1)
  const good = await retryNotification(ctx.row.id, retryDeps(counters))
  row = await prisma.notification.findUnique({ where: { id: ctx.row.id } })
  ok('the next retry succeeds (200) and marks the same row SENT', good.status === 200 && row.status === 'SENT' && counters.welcome === 2)
  ok('unknown id returns 404', (await retryNotification('nope', retryDeps(counters))).status === 404)
}

console.log('\nC. retry route: simultaneous retries of one failed order-summary')
{
  const { journey, customer } = await seedUpdate()
  const row = await prisma.notification.create({ data: { journeyId: journey.id, type: 'ORDER_SUMMARY', recipientEmail: customer.email, idempotencyKey: `order-summary:${customer.id}`, subject: 'S', status: 'FAILED', errorMessage: 'HTTP 401' } })
  const counters = newCounters()
  const results = await withHeldRow('crafttrack_notifications', row.id, 2, () => [retryNotification(row.id, retryDeps(counters)), retryNotification(row.id, retryDeps(counters))])
  ok('exactly ONE order-summary email is sent', counters.summary === 1, `(sent ${counters.summary})`)
  ok('one 200 and one 409', results.map((x) => x.value.status).sort().join() === '200,409')
}

console.log('\nC. retry route: stage-published (every attempt appends a row)')
{
  const { journey, customer, stage } = await seedUpdate()
  const failedAt = new Date(Date.now() - 60 * 60 * 1000)
  const original = await prisma.notification.create({ data: { journeyId: journey.id, stageId: stage.id, stageName: 'Handcrafting', type: 'STAGE_PUBLISHED', recipientEmail: customer.email, status: 'FAILED', errorMessage: 'provider returned HTTP 401', sentAt: failedAt } })
  const counters = newCounters()
  const results = await withHeldRow('crafttrack_notifications', original.id, 2, () => [retryNotification(original.id, retryDeps(counters)), retryNotification(original.id, retryDeps(counters))])
  ok('exactly ONE stage email is sent for two simultaneous retries', counters.stage === 1, `(sent ${counters.stage})`)
  ok('one 200 and one 409', results.map((x) => x.value.status).sort().join() === '200,409', JSON.stringify(results.map((x) => x.value?.status)))
  const rows = await prisma.notification.findMany({ where: { journeyId: journey.id, type: 'STAGE_PUBLISHED' }, orderBy: { sentAt: 'asc' } })
  const orig = rows.find((r) => r.id === original.id)
  ok('the original row keeps its id, FAILED status, error and original timestamp', orig.status === 'FAILED' && orig.errorMessage === 'provider returned HTTP 401' && orig.sentAt.getTime() === failedAt.getTime())
  ok('exactly one new SENT attempt row was appended (history preserved)', rows.length === 2 && rows.filter((r) => r.status === 'SENT').length === 1)
  const again = await retryNotification(original.id, retryDeps(counters))
  ok('retrying the old failure after a later success is rejected (409), no email', again.status === 409 && counters.stage === 1, JSON.stringify(again))
}

console.log('\nC. retry route: stage-published retry that fails again can be retried')
{
  const { journey, customer, stage } = await seedUpdate()
  const original = await prisma.notification.create({ data: { journeyId: journey.id, stageId: stage.id, stageName: 'Handcrafting', type: 'STAGE_PUBLISHED', recipientEmail: customer.email, status: 'FAILED', errorMessage: 'HTTP 401', sentAt: new Date(Date.now() - 3600000) } })
  const counters = newCounters()
  const failing = { ...retryDeps(counters), sendStage: (input, d) => sendAndRecordStageNotification(input, { ...d, sendEmail: async () => { counters.stage++; throw new Error('provider returned HTTP 502') } }) }
  const bad = await retryNotification(original.id, failing)
  const orig = await prisma.notification.findUnique({ where: { id: original.id } })
  const rows = await prisma.notification.findMany({ where: { journeyId: journey.id } })
  ok('a failed stage retry returns 502, appends a FAILED attempt row, and releases the original', bad.status === 502 && rows.length === 2 && orig.status === 'FAILED')
  const good = await retryNotification(original.id, retryDeps(counters))
  ok('the original can be retried again and then succeeds (200)', good.status === 200 && counters.stage === 2)
}

// ═══════════════════════════════════════════════════════════════════════════
// D. PENDING recovery: a sender that died leaves a PENDING row. Retry may claim
//    it only once its 5-minute lease has expired.
// ═══════════════════════════════════════════════════════════════════════════
const MIN = 60 * 1000
// Builds the state a crashed sender leaves behind: a real published update whose
// notification row is PENDING with a lease that started `ageMs` ago.
async function pendingUpdateRow(ageMs) {
  const ctx = await seedUpdate()
  await publish(ctx, { sendEmail: async () => { throw new Error('provider returned HTTP 401') } })
  const row = (await keyRows(ctx.update.id))[0]
  const leaseStart = new Date(Date.now() - ageMs)
  await prisma.notification.update({ where: { id: row.id }, data: { status: 'PENDING', sentAt: leaseStart, errorMessage: null } })
  return { ctx, row, leaseStart }
}

console.log('\nD. lease rule (deterministic clock)')
{
  const now = new Date('2026-01-01T12:00:00.000Z')
  ok('the lease is 5 minutes', PENDING_LEASE_MS === 5 * MIN)
  ok('a lease started 1 minute ago is active', isLeaseExpired(new Date(now.getTime() - MIN), now) === false)
  ok('a lease one second short of 5 minutes is still active', isLeaseExpired(new Date(now.getTime() - 5 * MIN + 1000), now) === false)
  ok('a lease exactly 5 minutes old is still active (strictly older expires)', isLeaseExpired(new Date(now.getTime() - 5 * MIN), now) === false)
  ok('a lease one millisecond past 5 minutes is expired', isLeaseExpired(new Date(now.getTime() - 5 * MIN - 1), now) === true)
  ok('accepts an ISO string as sent by the API', isLeaseExpired('2026-01-01T11:50:00.000Z', now) === true)
}

console.log('\nD. retry route: an EXPIRED pending notification can be claimed')
{
  const { row } = await pendingUpdateRow(10 * MIN)
  const counters = newCounters()
  const res = await retryNotification(row.id, retryDeps(counters))
  const after = await prisma.notification.findUnique({ where: { id: row.id } })
  ok('retry succeeds (200) and sends exactly one email', res.status === 200 && counters.update === 1, JSON.stringify(res))
  ok('the same row (same id) ends SENT', after.status === 'SENT' && after.id === row.id)
  ok('still exactly one notification row for the update', (await prisma.notification.count({ where: { productionUpdateId: row.productionUpdateId } })) === 1)
  const again = await retryNotification(row.id, retryDeps(counters))
  ok('and a further retry is rejected (400) without another email', again.status === 400 && counters.update === 1, JSON.stringify(again))
}

console.log('\nD. retry route: an ACTIVE pending notification is rejected')
{
  const { row, leaseStart } = await pendingUpdateRow(1 * MIN)
  const counters = newCounters()
  const res = await retryNotification(row.id, retryDeps(counters))
  const after = await prisma.notification.findUnique({ where: { id: row.id } })
  ok('rejected with HTTP 409', res.status === 409, JSON.stringify(res))
  ok('no email is sent', counters.update === 0)
  ok('the row is untouched (still PENDING, same lease timestamp)', after.status === 'PENDING' && after.sentAt.getTime() === leaseStart.getTime())
}

console.log('\nD. retry route: SENT and FAILED behave as before')
{
  const ctx = await seedUpdate(); const rec = emailRecorder(); await publish(ctx, rec)
  const sent = (await keyRows(ctx.update.id))[0]
  const counters = newCounters()
  const r1 = await retryNotification(sent.id, retryDeps(counters))
  ok('a SENT notification is still rejected with 400 and no email', r1.status === 400 && counters.update === 0, JSON.stringify(r1))
  const f = await pendingUpdateRow(10 * MIN)
  await prisma.notification.update({ where: { id: f.row.id }, data: { status: 'FAILED', errorMessage: 'HTTP 401' } })
  const r2 = await retryNotification(f.row.id, retryDeps(counters))
  ok('a FAILED notification is still retried (200, one email)', r2.status === 200 && counters.update === 1, JSON.stringify(r2))
}

console.log('\nD. retry route: two simultaneous retries of an EXPIRED pending notification')
{
  const { row } = await pendingUpdateRow(10 * MIN)
  const counters = newCounters()
  const results = await withHeldRow('crafttrack_notifications', row.id, 2, () => [retryNotification(row.id, retryDeps(counters)), retryNotification(row.id, retryDeps(counters))])
  const codes = results.map((x) => x.status === 'fulfilled' ? x.value.status : 500).sort().join()
  ok('exactly ONE email is sent', counters.update === 1, `(sent ${counters.update})`)
  ok('one request wins (200) and the other is refused (409)', codes === '200,409', codes)
  const after = await prisma.notification.findMany({ where: { productionUpdateId: row.productionUpdateId } })
  ok('one row, same id, SENT', after.length === 1 && after[0].id === row.id && after[0].status === 'SENT')
}

console.log('\nD. retry route: eight simultaneous retries of an EXPIRED pending notification')
{
  const { row } = await pendingUpdateRow(10 * MIN)
  const counters = newCounters()
  const results = await Promise.allSettled(Array.from({ length: 8 }, () => retryNotification(row.id, retryDeps(counters))))
  const codes = results.map((x) => x.status === 'fulfilled' ? x.value.status : 500)
  ok('exactly ONE email is sent', counters.update === 1, `(sent ${counters.update})`)
  ok('exactly one 200; every other request is 409 or 400 (never a second send)', codes.filter((c) => c === 200).length === 1 && codes.every((c) => [200, 400, 409].includes(c)), codes.join())
}

console.log('\nD. retry route: stage-published row abandoned in PENDING (claimer died mid-send)')
{
  const { journey, customer, stage } = await seedUpdate()
  const mk = (ageMs, errorMessage) => prisma.notification.create({ data: { journeyId: journey.id, stageId: stage.id, stageName: 'Handcrafting', type: 'STAGE_PUBLISHED', recipientEmail: customer.email, status: 'PENDING', errorMessage, sentAt: new Date(Date.now() - ageMs) } })

  const active = await mk(1 * MIN, 'HTTP 401')
  const c0 = newCounters()
  const r0 = await retryNotification(active.id, retryDeps(c0))
  ok('an active stage-notification lease is rejected (409), nothing sent', r0.status === 409 && c0.stage === 0, JSON.stringify(r0))

  const expired = await mk(10 * MIN, 'HTTP 401')
  const counters = newCounters()
  const results = await withHeldRow('crafttrack_notifications', expired.id, 2, () => [retryNotification(expired.id, retryDeps(counters)), retryNotification(expired.id, retryDeps(counters))])
  const codes = results.map((x) => x.status === 'fulfilled' ? x.value.status : 500).sort().join()
  ok('two simultaneous retries of the expired row send ONE email', counters.stage === 1, `(sent ${counters.stage})`)
  ok('one 200 and one 409', codes === '200,409', codes)
  const orig = await prisma.notification.findUnique({ where: { id: expired.id } })
  ok('the abandoned row is handed back FAILED with its original error and timestamp', orig.status === 'FAILED' && orig.errorMessage === 'HTTP 401' && orig.sentAt.getTime() === expired.sentAt.getTime())
  const sentRows = await prisma.notification.count({ where: { journeyId: journey.id, type: 'STAGE_PUBLISHED', status: 'SENT' } })
  ok('exactly one new SENT attempt row was appended', sentRows === 1)

  const bare = await mk(10 * MIN, null)
  const c2 = newCounters()
  const r2 = await retryNotification(bare.id, retryDeps(c2))
  const bareAfter = await prisma.notification.findUnique({ where: { id: bare.id } })
  ok('an abandoned row with no recorded error is explained as interrupted, and (a newer send already exists) is not re-sent', r2.status === 409 && c2.stage === 0 && bareAfter.status === 'FAILED' && /interrupted/i.test(bareAfter.errorMessage ?? ''), JSON.stringify([r2, bareAfter.status, bareAfter.errorMessage]))
}

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail === 0 ? 0 : 1)
