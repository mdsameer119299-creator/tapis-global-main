// Unit tests for lib/crafttrack/email-open.ts using an in-memory fake database.
// Real-Postgres behaviour (true concurrency, migration, RLS) is covered by crafttrack-email-open-pg.test.mjs.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

const require = createRequire(import.meta.url)
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const jiti = require('jiti')(fileURLToPath(import.meta.url), { interopDefault: true, alias: { '@': ROOT } })
const E = jiti('../lib/crafttrack/email-open.ts')
const { recordEmailOpen, queueOpenNotices, deliverOpenNotices, INTERNAL_SAMPLE_TYPES, MAX_ATTEMPTS, LEASE_MS } = E

// ── fake database ────────────────────────────────────────────────────────────
function cond(value, c) {
  if (c !== null && typeof c === 'object' && !(c instanceof Date)) {
    if ('in' in c && !c.in.includes(value)) return false
    if ('lt' in c && !(value < c.lt)) return false
    if ('lte' in c && !(value <= c.lte)) return false
    return true
  }
  if (c === null) return value == null
  if (c instanceof Date) return value instanceof Date && +value === +c
  return value === c
}
const matches = (row, where) => Object.entries(where).every(([k, c]) => cond(row[k], c))
const apply = (r, data) => { for (const [k, v] of Object.entries(data)) r[k] = v && typeof v === 'object' && !(v instanceof Date) && 'increment' in v ? (r[k] ?? 0) + v.increment : v }
const tick = () => new Promise((res) => setImmediate(res)) // lets concurrent callers interleave between statements

function table(rows) {
  return {
    rows,
    findUnique: async ({ where }) => { await tick(); return rows.find((r) => r.id === where.id) ?? null },
    findMany: async ({ where = {} }) => { await tick(); return rows.filter((r) => matches(r, where)).map((r) => ({ ...r })) },
    updateMany: async ({ where, data }) => { await tick(); let count = 0; for (const r of rows) if (matches(r, where)) { count++; apply(r, data) } return { count } },
  }
}
let seq = 0
function deliveries() {
  const t = table([])
  t.createMany = async ({ data, skipDuplicates }) => {
    await tick()
    let count = 0
    for (const d of data) {
      const dup = t.rows.some((r) => r.kind === d.kind && r.notificationId === d.notificationId && r.adminUserId === d.adminUserId)
      if (dup) { if (skipDuplicates) continue; throw new Error('unique violation') }
      t.rows.push({ id: `d${++seq}`, status: 'PENDING', attempts: 0, availableAt: new Date(0), sentAt: null, lastError: null, ...d }); count++
    }
    return { count }
  }
  return t
}
const ADMINS = [{ id: 'a1', email: 'a1@example.test' }, { id: 'a2', email: 'a2@example.test' }]
function makeDb({ sample = [], production = [], admins = ADMINS } = {}) {
  return {
    sampleNotification: table(sample),
    notification: table(production),
    adminUser: { findMany: async ({ where } = {}) => { await tick(); return where?.id?.in ? admins.filter((a) => where.id.in.includes(a.id)) : admins } },
    emailOpenDelivery: deliveries(),
  }
}
const sampleRow = (over = {}) => ({
  id: 's1', type: 'STAGE_CHANGED', subject: 'Stage changed', recipientEmail: 'c@example.test',
  openedAt: null, lastOpenedAt: null, openCount: 0, adminOpenNotifiedAt: null,
  sampleOrder: { id: 'so1', sampleNumber: 'TGI-SMP-1', customer: { name: 'Acme Rugs', email: 'c@example.test' } },
  ...over,
})
const prodRow = (over = {}) => ({
  id: 'p1', type: 'STAGE_PUBLISHED', subject: 'Weaving started', stageName: 'Weaving', recipientEmail: 'c@example.test',
  openedAt: null, lastOpenedAt: null, openCount: 0, adminOpenNotifiedAt: null,
  journey: { id: 'j1', productName: 'Rug 5x8', order: { orderNumber: 'TGI-ORD-1', customer: { name: 'Acme Rugs', email: 'c@example.test' } } },
  ...over,
})
const adminUrlFor = (kind, id) => `https://x.test/${kind}/${id}`
const T0 = new Date('2026-12-14T10:00:00Z')
const at = (ms) => new Date(T0.getTime() + ms)
const mailer = (failFor = new Set()) => {
  const sent = []
  const attempts = []
  return { sent, attempts, deps: { adminUrlFor, send: async (n) => { attempts.push(n.adminEmail); if (failFor.has(n.adminEmail)) throw new Error('CraftTrack email provider returned HTTP 503'); sent.push(n.adminEmail) } } }
}
async function opened(db, kind = 'sample', id = 's1', now = T0) {
  const r = await recordEmailOpen(db, { notificationId: id, kind, now })
  if (r.needsQueue) await queueOpenNotices(db, { notificationId: id, kind, now })
  return r
}
const status = (db, adminId) => db.emailOpenDelivery.rows.find((r) => r.adminUserId === adminId)

// ── recording ────────────────────────────────────────────────────────────────
test('first open sets openedAt once; later requests only advance lastOpenedAt and openCount', async () => {
  const db = makeDb({ sample: [sampleRow()] })
  const t1 = new Date('2026-12-14T10:00:00Z'), t2 = new Date('2026-12-14T11:00:00Z')
  const r1 = await recordEmailOpen(db, { notificationId: 's1', kind: 'sample', now: t1 })
  const r2 = await recordEmailOpen(db, { notificationId: 's1', kind: 'sample', now: t2 })
  assert.equal(r1.firstOpen, true)
  assert.equal(r2.firstOpen, false)
  const row = db.sampleNotification.rows[0]
  assert.equal(row.openedAt, t1)
  assert.equal(row.lastOpenedAt, t2)
  assert.equal(row.openCount, 2)
})

test('unknown notification id is a no-op; a database error never throws', async () => {
  const db = makeDb({ sample: [sampleRow()] })
  assert.equal((await recordEmailOpen(db, { notificationId: 'nope', kind: 'sample' })).recorded, false)
  assert.equal(db.sampleNotification.rows[0].openCount, 0)
  db.sampleNotification.findUnique = async () => { throw new Error('db down') }
  assert.equal((await recordEmailOpen(db, { notificationId: 's1', kind: 'sample' })).recorded, false)
})

test('opens of the admin evaluation email are recorded but never notifiable (no loop)', async () => {
  assert.ok(INTERNAL_SAMPLE_TYPES.includes('EVALUATION_SUBMITTED_ADMIN'))
  const db = makeDb({ sample: [sampleRow({ type: 'EVALUATION_SUBMITTED_ADMIN' })] })
  const r = await recordEmailOpen(db, { notificationId: 's1', kind: 'sample' })
  assert.deepEqual([r.recorded, r.notifiable, r.needsQueue], [true, false, false])
  assert.equal(db.sampleNotification.rows[0].openCount, 1)
})

test('an email already marked as queued (including legacy opened rows) is not queued again', async () => {
  const db = makeDb({ sample: [sampleRow({ openedAt: T0, adminOpenNotifiedAt: T0 })] })
  const r = await recordEmailOpen(db, { notificationId: 's1', kind: 'sample' })
  assert.equal(r.needsQueue, false)
})

// ── queueing ─────────────────────────────────────────────────────────────────
test('queueing creates exactly one delivery per admin, however often or concurrently it runs', async () => {
  const db = makeDb({ sample: [sampleRow()] })
  await Promise.all(Array.from({ length: 8 }, () => queueOpenNotices(db, { notificationId: 's1', kind: 'sample', now: T0 })))
  assert.equal(db.emailOpenDelivery.rows.length, 2)
  assert.deepEqual(db.emailOpenDelivery.rows.map((r) => r.adminUserId).sort(), ['a1', 'a2'])
  assert.notEqual(db.sampleNotification.rows[0].adminOpenNotifiedAt, null)
})

test('with no admin nothing is marked, so a later open tries again', async () => {
  const db = makeDb({ sample: [sampleRow()], admins: [] })
  assert.equal(await queueOpenNotices(db, { notificationId: 's1', kind: 'sample' }), 0)
  assert.equal(db.sampleNotification.rows[0].adminOpenNotifiedAt, null)
})

test('a crash after the delivery rows were written but before the marker is repaired by the next open', async () => {
  const db = makeDb({ sample: [sampleRow()] })
  await db.emailOpenDelivery.createMany({ data: ADMINS.map((a) => ({ kind: 'sample', notificationId: 's1', adminUserId: a.id })), skipDuplicates: true })
  const r = await recordEmailOpen(db, { notificationId: 's1', kind: 'sample' })
  assert.equal(r.needsQueue, true)
  await queueOpenNotices(db, { notificationId: 's1', kind: 'sample' })
  assert.equal(db.emailOpenDelivery.rows.length, 2, 'no duplicate rows')
  assert.notEqual(db.sampleNotification.rows[0].adminOpenNotifiedAt, null)
})

// ── delivery ─────────────────────────────────────────────────────────────────
test('success: each admin receives exactly one notice with the right customer, email, reference and link; nothing is re-sent', async () => {
  const db = makeDb({ sample: [sampleRow()] })
  await opened(db)
  const m = mailer()
  const res = await deliverOpenNotices(db, { notificationId: 's1', kind: 'sample', now: T0 }, m.deps)
  assert.deepEqual(m.sent.sort(), ['a1@example.test', 'a2@example.test'])
  assert.equal(res.sent, 2)
  assert.ok(db.emailOpenDelivery.rows.every((r) => r.status === 'SENT' && r.sentAt && r.attempts === 1))
  const again = await deliverOpenNotices(db, { notificationId: 's1', kind: 'sample', now: at(3_600_000) }, m.deps)
  assert.equal(again.due, 0)
  assert.equal(m.attempts.length, 2, 'a later image request sends nothing more')
})

test('notice content for a sample and for a production order', async () => {
  const db = makeDb({ sample: [sampleRow()], production: [prodRow()], admins: [ADMINS[0]] })
  await opened(db, 'sample', 's1')
  await opened(db, 'production', 'p1')
  const got = []
  const deps = { adminUrlFor, send: async (n) => { got.push(n) } }
  await deliverOpenNotices(db, { notificationId: 's1', kind: 'sample', now: T0 }, deps)
  await deliverOpenNotices(db, { notificationId: 'p1', kind: 'production', now: T0 }, deps)
  assert.match(got[0].reference, /TGI-SMP-1/); assert.equal(got[0].adminUrl, 'https://x.test/sample/so1'); assert.equal(got[0].customerName, 'Acme Rugs')
  assert.match(got[1].reference, /TGI-ORD-1 · Rug 5x8/); assert.equal(got[1].adminUrl, 'https://x.test/production/j1'); assert.equal(got[1].emailSubject, 'Weaving started')
  assert.equal(+got[0].detectedAt, +T0, 'detectedAt is the stable first-open time')
})

test('PARTIAL failure: the successful admin is never repeated; only the failed admin is retried, after back-off', async () => {
  const db = makeDb({ sample: [sampleRow()] })
  await opened(db)
  const m1 = mailer(new Set(['a2@example.test']))
  const r1 = await deliverOpenNotices(db, { notificationId: 's1', kind: 'sample', now: T0 }, m1.deps)
  assert.deepEqual([r1.sent, r1.failed], [1, 1])
  assert.equal(status(db, 'a1').status, 'SENT')
  assert.equal(status(db, 'a2').status, 'FAILED')
  assert.match(status(db, 'a2').lastError, /HTTP 503/)

  // another image request right away: still inside the back-off window -> nothing is attempted
  const m2 = mailer()
  const early = await deliverOpenNotices(db, { notificationId: 's1', kind: 'sample', now: at(10_000) }, m2.deps)
  assert.equal(early.due, 0)
  assert.equal(m2.attempts.length, 0)

  // after the back-off: only the failed admin is sent to
  const late = await deliverOpenNotices(db, { notificationId: 's1', kind: 'sample', now: at(120_000) }, m2.deps)
  assert.deepEqual(m2.sent, ['a2@example.test'])
  assert.equal(late.sent, 1)
  assert.equal(status(db, 'a1').attempts, 1, 'a1 was never attempted again')
  assert.equal(status(db, 'a2').status, 'SENT')
  assert.equal(status(db, 'a2').attempts, 2)
})

test('COMPLETE failure: both rows FAILED, none lost; recovery sends each admin exactly once', async () => {
  const db = makeDb({ sample: [sampleRow()] })
  await opened(db)
  const down = mailer(new Set(ADMINS.map((a) => a.email)))
  const r = await deliverOpenNotices(db, { notificationId: 's1', kind: 'sample', now: T0 }, down.deps)
  assert.deepEqual([r.sent, r.failed], [0, 2])
  assert.ok(db.emailOpenDelivery.rows.every((x) => x.status === 'FAILED' && x.attempts === 1))
  const up = mailer()
  await deliverOpenNotices(db, { notificationId: 's1', kind: 'sample', now: at(120_000) }, up.deps)
  await deliverOpenNotices(db, { notificationId: 's1', kind: 'sample', now: at(240_000) }, up.deps)
  assert.deepEqual(up.sent.sort(), ['a1@example.test', 'a2@example.test'])
})

test('retries stop after MAX_ATTEMPTS and the failure stays visible', async () => {
  const db = makeDb({ sample: [sampleRow()], admins: [ADMINS[0]] })
  await opened(db)
  const down = mailer(new Set(['a1@example.test']))
  let clock = 0
  for (let i = 0; i < MAX_ATTEMPTS + 3; i++) { clock += 2 * 3_600_000; await deliverOpenNotices(db, { notificationId: 's1', kind: 'sample', now: at(clock) }, down.deps) }
  assert.equal(down.attempts.length, MAX_ATTEMPTS)
  assert.equal(status(db, 'a1').status, 'FAILED')
  assert.equal(status(db, 'a1').attempts, MAX_ATTEMPTS)
})

test('CONCURRENCY: 12 simultaneous requests send each admin exactly one email', async () => {
  const db = makeDb({ sample: [sampleRow()] })
  await opened(db)
  const m = mailer()
  const results = await Promise.all(Array.from({ length: 12 }, () => deliverOpenNotices(db, { notificationId: 's1', kind: 'sample', now: T0 }, m.deps)))
  assert.deepEqual(m.attempts.sort(), ['a1@example.test', 'a2@example.test'])
  assert.equal(results.reduce((n, r) => n + r.sent, 0), 2)
})

test('CONCURRENCY with a failing admin: still one attempt per admin per window', async () => {
  const db = makeDb({ sample: [sampleRow()] })
  await opened(db)
  const m = mailer(new Set(['a2@example.test']))
  await Promise.all(Array.from({ length: 12 }, () => deliverOpenNotices(db, { notificationId: 's1', kind: 'sample', now: T0 }, m.deps)))
  assert.equal(m.attempts.filter((e) => e === 'a1@example.test').length, 1)
  assert.equal(m.attempts.filter((e) => e === 'a2@example.test').length, 1)
})

test('a live lease blocks other requests; an expired lease (crashed sender) is reclaimed', async () => {
  const db = makeDb({ sample: [sampleRow()], admins: [ADMINS[0]] })
  await opened(db)
  // simulate a sender that claimed the row and died
  const row = db.emailOpenDelivery.rows[0]
  Object.assign(row, { status: 'SENDING', attempts: 1, availableAt: at(LEASE_MS) })
  const m = mailer()
  await deliverOpenNotices(db, { notificationId: 's1', kind: 'sample', now: at(LEASE_MS - 1000) }, m.deps)
  assert.equal(m.attempts.length, 0, 'lease still held')
  await deliverOpenNotices(db, { notificationId: 's1', kind: 'sample', now: at(LEASE_MS + 1000) }, m.deps)
  assert.deepEqual(m.sent, ['a1@example.test'])
  assert.equal(row.status, 'SENT')
})

test('a stale holder cannot overwrite the outcome of a newer attempt', async () => {
  const db = makeDb({ sample: [sampleRow()], admins: [ADMINS[0]] })
  await opened(db)
  const m = { attempts: [], deps: { adminUrlFor, send: async () => { db.emailOpenDelivery.rows[0].attempts = 2 /* another attempt took over */ } } }
  await deliverOpenNotices(db, { notificationId: 's1', kind: 'sample', now: T0 }, m.deps)
  assert.equal(db.emailOpenDelivery.rows[0].status, 'SENDING', 'our late SENT write was rejected')
})

test('deleted notification or admin ends that delivery for good without sending', async () => {
  const db = makeDb({ sample: [], admins: [ADMINS[0]] })
  await db.emailOpenDelivery.createMany({ data: [{ kind: 'sample', notificationId: 'gone', adminUserId: 'a1' }] })
  const m = mailer()
  await deliverOpenNotices(db, { notificationId: 'gone', kind: 'sample', now: T0 }, m.deps)
  assert.equal(m.attempts.length, 0)
  assert.equal(db.emailOpenDelivery.rows[0].attempts, MAX_ATTEMPTS)
  assert.match(db.emailOpenDelivery.rows[0].lastError, /no longer exists/)
})

test('a database failure inside delivery never throws', async () => {
  const db = makeDb({ sample: [sampleRow()] })
  await opened(db)
  db.emailOpenDelivery.findMany = async () => { throw new Error('db down') }
  const res = await deliverOpenNotices(db, { notificationId: 's1', kind: 'sample', now: T0 }, mailer().deps)
  assert.equal(res.sent, 0)
})
