// Unit tests for lib/crafttrack/email-open.ts using an in-memory fake database.
// Real-Postgres behaviour (true concurrency, migration) is covered by crafttrack-email-open-pg.test.mjs.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

const require = createRequire(import.meta.url)
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const jiti = require('jiti')(fileURLToPath(import.meta.url), { interopDefault: true, alias: { '@': ROOT } })
const { recordEmailOpen, notifyAdminsOfOpen, INTERNAL_SAMPLE_TYPES } = jiti('../lib/crafttrack/email-open.ts')

function matches(row, where) {
  return Object.entries(where).every(([k, v]) => (v === null ? row[k] == null : row[k] === v))
}
function table(rows) {
  return {
    rows,
    findUnique: async ({ where }) => rows.find((r) => r.id === where.id) ?? null,
    updateMany: async ({ where, data }) => {
      let count = 0
      for (const r of rows) {
        if (!matches(r, where)) continue
        count++
        for (const [k, v] of Object.entries(data)) r[k] = v && typeof v === 'object' && 'increment' in v ? (r[k] ?? 0) + v.increment : v
      }
      return { count }
    },
  }
}
function makeDb({ sample = [], production = [], admins = [{ id: 'a1', email: 'a1@example.test' }] } = {}) {
  return {
    sampleNotification: table(sample),
    notification: table(production),
    adminUser: { findMany: async () => admins },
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

test('first open sets openedAt once; later requests only advance lastOpenedAt and openCount', async () => {
  const db = makeDb({ sample: [sampleRow()] })
  const t1 = new Date('2026-12-14T10:00:00Z'), t2 = new Date('2026-12-14T11:00:00Z')
  const r1 = await recordEmailOpen(db, { notificationId: 's1', kind: 'sample', now: t1 })
  const r2 = await recordEmailOpen(db, { notificationId: 's1', kind: 'sample', now: t2 })
  assert.deepEqual(r1, { recorded: true, firstOpen: true, claimedNotice: true })
  assert.deepEqual(r2, { recorded: true, firstOpen: false, claimedNotice: false })
  const row = db.sampleNotification.rows[0]
  assert.equal(row.openedAt, t1)
  assert.equal(row.lastOpenedAt, t2)
  assert.equal(row.openCount, 2)
})

test('many repeated or proxy requests produce exactly one notice claim', async () => {
  const db = makeDb({ sample: [sampleRow()] })
  const results = []
  for (let i = 0; i < 6; i++) results.push(await recordEmailOpen(db, { notificationId: 's1', kind: 'sample' }))
  assert.equal(results.filter((r) => r.claimedNotice).length, 1)
  assert.equal(db.sampleNotification.rows[0].openCount, 6)
})

test('unknown notification id is a no-op', async () => {
  const db = makeDb({ sample: [sampleRow()] })
  assert.deepEqual(await recordEmailOpen(db, { notificationId: 'nope', kind: 'sample' }), { recorded: false, firstOpen: false, claimedNotice: false })
  assert.equal(db.sampleNotification.rows[0].openCount, 0)
})

test('a database error never throws out of recordEmailOpen', async () => {
  const db = makeDb({ sample: [sampleRow()] })
  db.sampleNotification.findUnique = async () => { throw new Error('db down') }
  assert.equal((await recordEmailOpen(db, { notificationId: 's1', kind: 'sample' })).recorded, false)
})

test('opens of the admin evaluation email are recorded but never notified (no loop)', async () => {
  assert.ok(INTERNAL_SAMPLE_TYPES.includes('EVALUATION_SUBMITTED_ADMIN'))
  const db = makeDb({ sample: [sampleRow({ type: 'EVALUATION_SUBMITTED_ADMIN' })] })
  const r = await recordEmailOpen(db, { notificationId: 's1', kind: 'sample' })
  assert.equal(r.claimedNotice, false)
  assert.equal(db.sampleNotification.rows[0].adminOpenNotifiedAt, null)
})

test('production-order emails use the notification table and notify once', async () => {
  const db = makeDb({ production: [prodRow()] })
  const a = await recordEmailOpen(db, { notificationId: 'p1', kind: 'production' })
  const b = await recordEmailOpen(db, { notificationId: 'p1', kind: 'production' })
  assert.equal(a.claimedNotice, true)
  assert.equal(b.claimedNotice, false)
  assert.equal(db.notification.rows[0].openCount, 2)
  assert.equal(db.sampleNotification.rows.length, 0)
})

test('notice carries the correct customer, email, reference and link; sent to every admin', async () => {
  const db = makeDb({ production: [prodRow()], admins: [{ id: 'a1', email: 'a1@example.test' }, { id: 'a2', email: 'a2@example.test' }] })
  await recordEmailOpen(db, { notificationId: 'p1', kind: 'production', now: new Date('2026-12-14T10:00:00Z') })
  const sent = []
  const res = await notifyAdminsOfOpen(db, { notificationId: 'p1', kind: 'production' }, { send: async (n) => { sent.push(n) }, adminUrlFor })
  assert.equal(res.sent, 2)
  assert.deepEqual(sent.map((n) => n.adminEmail), ['a1@example.test', 'a2@example.test'])
  assert.equal(sent[0].customerName, 'Acme Rugs')
  assert.equal(sent[0].emailSubject, 'Weaving started')
  assert.match(sent[0].reference, /TGI-ORD-1/)
  assert.equal(sent[0].adminUrl, 'https://x.test/production/j1')
  assert.ok(sent[0].detectedAt instanceof Date)
  assert.notEqual(db.notification.rows[0].adminOpenNotifiedAt, null, 'claim stays final after a successful send')
})

test('sample notice resolves the sample order and customer', async () => {
  const db = makeDb({ sample: [sampleRow()] })
  await recordEmailOpen(db, { notificationId: 's1', kind: 'sample' })
  const sent = []
  await notifyAdminsOfOpen(db, { notificationId: 's1', kind: 'sample' }, { send: async (n) => { sent.push(n) }, adminUrlFor })
  assert.equal(sent.length, 1)
  assert.match(sent[0].reference, /TGI-SMP-1/)
  assert.equal(sent[0].adminUrl, 'https://x.test/sample/so1')
})

test('if every admin email fails the claim is released so a later open retries; one failing admin does not stop others', async () => {
  const db = makeDb({ sample: [sampleRow()], admins: [{ id: 'a1', email: 'bad@example.test' }, { id: 'a2', email: 'ok@example.test' }] })
  await recordEmailOpen(db, { notificationId: 's1', kind: 'sample' })
  const allFail = await notifyAdminsOfOpen(db, { notificationId: 's1', kind: 'sample' }, { send: async () => { throw new Error('resend down') }, adminUrlFor })
  assert.deepEqual(allFail, { sent: 0, released: true })
  assert.equal(db.sampleNotification.rows[0].adminOpenNotifiedAt, null)

  const retry = await recordEmailOpen(db, { notificationId: 's1', kind: 'sample' })
  assert.equal(retry.claimedNotice, true, 'next request re-claims')
  const delivered = []
  const partial = await notifyAdminsOfOpen(db, { notificationId: 's1', kind: 'sample' }, {
    send: async (n) => { if (n.adminEmail.startsWith('bad')) throw new Error('rejected'); delivered.push(n.adminEmail) }, adminUrlFor,
  })
  assert.equal(partial.sent, 1)
  assert.deepEqual(delivered, ['ok@example.test'])
  assert.notEqual(db.sampleNotification.rows[0].adminOpenNotifiedAt, null)
})

test('no admins configured releases the claim instead of silently losing the notice', async () => {
  const db = makeDb({ sample: [sampleRow()], admins: [] })
  await recordEmailOpen(db, { notificationId: 's1', kind: 'sample' })
  const res = await notifyAdminsOfOpen(db, { notificationId: 's1', kind: 'sample' }, { send: async () => {}, adminUrlFor })
  assert.equal(res.released, true)
  assert.equal(db.sampleNotification.rows[0].adminOpenNotifiedAt, null)
})
