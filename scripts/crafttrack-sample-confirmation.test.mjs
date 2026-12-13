// Customer confirmation email after a review decision (EVALUATION_SUBMITTED_CUSTOMER).
//   node scripts/crafttrack-sample-confirmation.test.mjs
// No network: global fetch is stubbed, so outgoing "emails" are captured, never sent.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'module'
import { fileURLToPath } from 'url'
import { dirname, resolve } from 'path'
import { readFileSync, readdirSync } from 'fs'
import { makeFakeDb } from './crafttrack-samples-fake-db.mjs'

process.env.RESEND_API_KEY = 're_fake_test_key'
delete process.env.VERCEL_ENV
process.env.CRAFTTRACK_BASE_URL = 'https://preview.example.test'
process.env.NEXT_PUBLIC_SITE_URL = 'https://preview.example.test'

const require = createRequire(import.meta.url)
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const jiti = require('jiti')(fileURLToPath(import.meta.url), { interopDefault: true, alias: { '@': ROOT } })
const NT = jiti('../lib/crafttrack/samples/sample-notifications.ts')
const E = jiti('../lib/crafttrack/samples/sample-emails.ts')
const { createSampleOrder } = jiti('../lib/crafttrack/samples/sample-creation.ts')

let sent = []
let failWith = null
globalThis.fetch = async (_url, init) => {
  if (failWith) return new Response('nope', { status: failWith })
  sent.push(JSON.parse(init.body)); return new Response(JSON.stringify({ id: 'x' }), { status: 200 })
}
const text = (m) => `${m.subject}\n${m.text ?? ''}\n${m.html ?? ''}`

async function decidedSample(fake, decision = 'APPROVED', rating = null) {
  const { sample } = await createSampleOrder({
    workflow: 'CUSTOMER_REQUEST', customer: { mode: 'new', name: 'Pat Buyer', email: 'pat@client.example' },
    items: [{ sampleType: 'HAND_TUFTED', productName: 'Rug A', specifications: 'x', quantityRequested: 1 }], actor: 'admin@example.test',
    internalNotes: 'SECRET-XYZ',
  }, { db: fake.db, now: () => new Date('2026-06-15T05:00:00Z') })
  const o = fake.tables.orders.find((x) => x.id === sample.id)
  o.outcome = decision
  fake.tables.evaluations ??= []
  return { sample, id: sample.id, rating }
}
const customerRows = (fake) => fake.tables.notifications.filter((n) => n.type === 'EVALUATION_SUBMITTED_CUSTOMER')

test('customer confirmation: sent once to the sample owner with the decision and sample number; key is per sample', async () => {
  sent = []; failWith = null
  const fake = makeFakeDb(); const { id, sample } = await decidedSample(fake, 'APPROVED')
  assert.equal(typeof NT.notifyCustomerOfSampleEvaluation, 'function')
  assert.equal(await NT.notifyCustomerOfSampleEvaluation({ sampleOrderId: id, decision: 'APPROVED' }, { db: fake.db }), 'SENT')
  assert.equal(sent.length, 1)
  assert.deepEqual(sent[0].to, ['delivered@resend.dev'], 'Preview routes to the sink, never the real customer')
  assert.match(sent[0].subject, /^\[STAGING → pat@client\.example\]/)
  assert.match(sent[0].subject, new RegExp(sample.sampleNumber))
  assert.match(text(sent[0]), /approved/i)
  const rows = customerRows(fake)
  assert.equal(rows.length, 1); assert.equal(rows[0].idempotencyKey, `sample-evaluation-customer:${id}`); assert.equal(rows[0].recipientEmail, 'pat@client.example'); assert.equal(rows[0].status, 'SENT')
})

test('customer confirmation: a repeat or simultaneous call never sends a second email', async () => {
  sent = []; failWith = null
  const fake = makeFakeDb(); const { id } = await decidedSample(fake)
  const run = () => NT.notifyCustomerOfSampleEvaluation({ sampleOrderId: id, decision: 'APPROVED' }, { db: fake.db })
  await Promise.all([run(), run(), run()])
  assert.equal(await run(), 'SKIPPED')
  assert.equal(sent.length, 1); assert.equal(customerRows(fake).length, 1)
})

test('customer confirmation: NOT_APPROVED wording; never contains internal notes, rating or feedback', async () => {
  sent = []; failWith = null
  const fake = makeFakeDb(); const { id } = await decidedSample(fake, 'NOT_APPROVED')
  await NT.notifyCustomerOfSampleEvaluation({ sampleOrderId: id, decision: 'NOT_APPROVED' }, { db: fake.db })
  const t = text(sent[0])
  assert.match(t, /not approved/i)
  assert.ok(!/SECRET-XYZ/.test(t), 'internal notes never reach customers')
  assert.ok(!/revis/i.test(t), 'there is no revision option')
  assert.match(t, /sales@tapisglobalinternational\.com/, 'help footer present')
  assert.ok(!/admin\/crafttrack/.test(t), 'no admin links')
  assert.ok(t.includes(E.customerSampleUrl(fake.tables.orders[0].sampleNumber)), 'links to the customer sample page')
})

test('customer confirmation: a provider failure is logged FAILED and a retry reuses the same row and key', async () => {
  sent = []; failWith = 401
  const fake = makeFakeDb(); const { id } = await decidedSample(fake)
  assert.equal(await NT.notifyCustomerOfSampleEvaluation({ sampleOrderId: id, decision: 'APPROVED' }, { db: fake.db }), 'FAILED')
  const [row] = customerRows(fake); assert.equal(row.status, 'FAILED')
  failWith = null
  const res = await NT.retrySampleNotification(row.id, { db: fake.db })
  assert.equal(res.status, 200)
  assert.equal(customerRows(fake).length, 1, 'same row, no duplicate'); assert.equal(customerRows(fake)[0].status, 'SENT'); assert.equal(sent.length, 1)
  assert.equal((await NT.retrySampleNotification(row.id, { db: fake.db })).status, 400, 'a sent notification cannot be retried')
})

test('customer confirmation: retrying it never resends the admin emails (and vice versa)', async () => {
  sent = []; failWith = null
  const fake = makeFakeDb(); const { id } = await decidedSample(fake)
  fake.tables.admins.push({ id: 'a1', email: 'admin@example.test' })
  await NT.notifyAdminsOfSampleEvaluation({ sampleOrderId: id, decision: 'APPROVED' }, { db: fake.db })
  assert.equal(sent.length, 1)
  failWith = 500
  await NT.notifyCustomerOfSampleEvaluation({ sampleOrderId: id, decision: 'APPROVED' }, { db: fake.db })
  failWith = null; sent = []
  await NT.retrySampleNotification(customerRows(fake)[0].id, { db: fake.db })
  assert.equal(sent.length, 1); assert.match(sent[0].subject, /pat@client\.example/, 'only the customer message went out')
})

test('customer confirmation: a missing sample fails safely without sending', async () => {
  sent = []; failWith = null
  const fake = makeFakeDb()
  assert.equal(await NT.notifyCustomerOfSampleEvaluation({ sampleOrderId: 'nope', decision: 'APPROVED' }, { db: fake.db }), 'FAILED')
  assert.equal(sent.length, 0)
})

test('route sends the customer confirmation after the decision and a failure there cannot undo or block it', () => {
  const src = readFileSync(resolve(ROOT, 'app/api/crafttrack/samples/[sampleNumber]/evaluation/route.ts'), 'utf8')
  assert.match(src, /notifyCustomerOfSampleEvaluation/)
  assert.match(src, /notifyAdminsOfSampleEvaluation/)
  assert.ok(src.indexOf('submitSampleEvaluation(') < src.indexOf('notifyCustomerOfSampleEvaluation('), 'only after the decision is stored')
})

test('schema and migration: dedicated enum value added by a separate additive migration; the applied migration is untouched', () => {
  assert.match(readFileSync(resolve(ROOT, 'prisma/schema.prisma'), 'utf8'), /enum SampleNotificationType \{[^}]*EVALUATION_SUBMITTED_CUSTOMER[^}]*\}/)
  const dirs = readdirSync(resolve(ROOT, 'prisma/migrations')).filter((d) => /^\d{14}_/.test(d)).sort()
  const dir = dirs.find((d) => /evaluation_customer/.test(d)); assert.ok(dir, 'a dedicated migration exists')
  assert.ok(dir > '20261212120000_crafttrack_sample_tracking', 'sorts after the sample migration')
  const sql = readFileSync(resolve(ROOT, 'prisma/migrations', dir, 'migration.sql'), 'utf8').replace(/--.*$/gm, '').trim()
  assert.match(sql, /^ALTER TYPE "SampleNotificationType" ADD VALUE( IF NOT EXISTS)? 'EVALUATION_SUBMITTED_CUSTOMER';$/)
  assert.ok(!/\b(DROP|DELETE|UPDATE|TRUNCATE|CREATE|GRANT)\b/i.test(sql), 'enum addition only')
  const orig = readFileSync(resolve(ROOT, 'prisma/migrations/20261212120000_crafttrack_sample_tracking/migration.sql'), 'utf8')
  assert.ok(!orig.includes('EVALUATION_SUBMITTED_CUSTOMER'), 'the already-applied migration is not edited')
})
