// Sample Tracking: unit tests of the real .ts source (via jiti) against an in-memory fake Prisma.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'module'
import { fileURLToPath } from 'url'
import { dirname, resolve } from 'path'
import { readFileSync, readdirSync, statSync } from 'fs'
import { makeFakeDb } from './crafttrack-samples-fake-db.mjs'

const require = createRequire(import.meta.url)
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const jiti = require('jiti')(fileURLToPath(import.meta.url), { interopDefault: true, alias: { '@': ROOT } })

const C = jiti('../lib/crafttrack/samples/constants.ts')
const N = jiti('../lib/crafttrack/samples/sample-number.ts')
const { createSampleOrder } = jiti('../lib/crafttrack/samples/sample-creation.ts')
const { advanceSampleStage } = jiti('../lib/crafttrack/samples/sample-stage.ts')
const R = jiti('../lib/crafttrack/samples/sample-records.ts')
const { submitSampleEvaluation } = jiti('../lib/crafttrack/samples/sample-evaluation.ts')
const V = jiti('../lib/crafttrack/samples/sample-view.ts')
const NT = jiti('../lib/crafttrack/samples/sample-notifications.ts')
// zod's default export would hide its named `z` export under interopDefault, so load the schemas with a plain jiti.
const jitiPlain = require('jiti')(fileURLToPath(import.meta.url), { interopDefault: false, alias: { '@': ROOT } })
const S = jitiPlain('../lib/crafttrack/validation/sample.ts')
const F = jiti('../lib/crafttrack/samples/feature-flag.ts')

const NEW_CUSTOMER = { mode: 'new', name: 'Test Buyer', email: 'buyer@example.test' }
const spec = { productName: 'Hand Tufted Rug', quantity: 1, actor: 'admin@example.test' }
async function newSample(fake, over = {}, now = new Date('2026-06-15T05:00:00Z')) {
  return createSampleOrder({ customer: NEW_CUSTOMER, ...spec, ...over }, { db: fake.db, now: () => now })
}
async function toStage(fake, id, target) {
  for (const key of C.SAMPLE_STAGE_KEYS.slice(1)) {
    const s = fake.tables.sampleOrders.find((x) => x.id === id)
    if (s.currentStage === target) return
    if (s.currentStage === 'QUALITY_CHECK') await R.recordQualityCheck({ sampleOrderId: id, result: 'PASS', dimensionsOk: true, colourOk: true, finishOk: true, packagingOk: true, actor: 'a' }, { db: fake.db })
    if (s.currentStage === 'READY_FOR_DISPATCH') await R.saveDispatchDetails({ sampleOrderId: id, courierName: 'DHL', trackingNumber: 'T123', dispatchedAt: new Date(), actor: 'a' }, { db: fake.db })
    const r = await advanceSampleStage({ sampleOrderId: id, toStage: C.nextSampleStage(s.currentStage), actor: 'a' }, { db: fake.db })
    assert.ok(r.ok, JSON.stringify(r))
  }
}

// ── numbering ────────────────────────────────────────────────────────────────
test('sample number format is TGI-SMP-YYYY-NNNN', () => {
  assert.equal(C.formatSampleNumber(2026, 1), 'TGI-SMP-2026-0001')
  assert.equal(C.formatSampleNumber(2026, 2), 'TGI-SMP-2026-0002')
  assert.equal(C.formatSampleNumber(2027, 123), 'TGI-SMP-2027-0123')
  assert.equal(C.formatSampleNumber(2026, 12345), 'TGI-SMP-2026-12345')
  assert.ok(C.isValidSampleNumber('TGI-SMP-2026-0001'))
  for (const bad of ['SMP-2026-0001', 'TGI-2026-0001', 'TGI-SMP-26-0001', 'TGI-SMP-2026-001', 'tgi-smp-2026-0001']) assert.ok(!C.isValidSampleNumber(bad), bad)
  assert.throws(() => C.formatSampleNumber(2026, 0))
})

test('the year comes from the creation date in Asia/Kolkata', () => {
  assert.equal(N.sampleNumberYear(new Date('2026-12-31T17:00:00Z')), 2026) // 22:30 IST on 31 Dec
  assert.equal(N.sampleNumberYear(new Date('2026-12-31T19:00:00Z')), 2027) // 00:30 IST on 1 Jan
  assert.equal(N.sampleNumberYear(new Date('2027-01-01T00:00:00Z')), 2027)
})

test('numbers are sequential per year, independent per year, and separate from order numbers', async () => {
  const fake = makeFakeDb()
  const a = await newSample(fake, {}, new Date('2026-03-01T00:00:00Z'))
  const b = await newSample(fake, {}, new Date('2026-04-01T00:00:00Z'))
  const c = await newSample(fake, {}, new Date('2027-01-05T00:00:00Z'))
  assert.deepEqual([a, b, c].map((x) => x.sample.sampleNumber), ['TGI-SMP-2026-0001', 'TGI-SMP-2026-0002', 'TGI-SMP-2027-0001'])
  assert.equal(a.sample.createdAt.toISOString(), '2026-03-01T00:00:00.000Z', 'createdAt is the same instant the year came from')
  assert.ok(!/^TGI-\d{4}-\d{4}$/.test(a.sample.sampleNumber), 'not an order-style number')
})

test('simultaneous creations never produce duplicate numbers', async () => {
  const fake = makeFakeDb()
  const results = await Promise.all(Array.from({ length: 30 }, () => newSample(fake)))
  const numbers = results.map((r) => r.sample.sampleNumber)
  assert.equal(new Set(numbers).size, 30)
  assert.deepEqual([...numbers].sort(), Array.from({ length: 30 }, (_, i) => C.formatSampleNumber(2026, i + 1)))
})

test('the allocation SQL is one atomic upsert on the sequence table only', () => {
  const sql = N.ALLOCATE_SAMPLE_SEQUENCE_SQL
  assert.match(sql, /^INSERT INTO "crafttrack_sample_number_sequences"/)
  assert.match(sql, /ON CONFLICT \("year"\) DO UPDATE SET "lastValue" = "crafttrack_sample_number_sequences"\."lastValue" \+ 1 RETURNING "lastValue"$/)
  assert.ok(!/crafttrack_orders|orderNumber/i.test(sql))
})

// ── creation ─────────────────────────────────────────────────────────────────
test('creation makes the order, six stages and an event together; first stage in progress; no email', async () => {
  const fake = makeFakeDb()
  const { sample } = await newSample(fake)
  assert.equal(sample.currentStage, 'ORDER_RECEIVED')
  const stages = fake.tables.sampleStages.filter((s) => s.sampleOrderId === sample.id)
  assert.deepEqual(stages.map((s) => s.stage), C.SAMPLE_STAGE_KEYS)
  assert.deepEqual(stages.map((s) => s.status), ['IN_PROGRESS', 'PENDING', 'PENDING', 'PENDING', 'PENDING', 'PENDING'])
  assert.equal(fake.tables.sampleEvents.length, 1)
  assert.equal(fake.tables.notifications.length, 0, 'creation sends nothing')
})

test('a failure while creating stages rolls everything back, including the consumed number', async () => {
  const fake = makeFakeDb()
  fake.hooks.failOn = 'sampleStage.createMany'
  await assert.rejects(newSample(fake))
  assert.equal(fake.tables.sampleOrders.length, 0)
  assert.equal(fake.tables.sampleStages.length, 0)
  assert.equal(fake.tables.sequences.length, 0, 'sequence increment rolled back')
  fake.hooks.failOn = null
  const ok = await newSample(fake)
  assert.equal(ok.sample.sampleNumber, 'TGI-SMP-2026-0001', 'no gap after the failed attempt')
})

test('an existing customer is reused and not modified', async () => {
  const fake = makeFakeDb()
  const first = await newSample(fake)
  const before = JSON.stringify(fake.tables.customers)
  await newSample(fake, { customer: { mode: 'existing', customerId: first.customer.id } })
  assert.equal(JSON.stringify(fake.tables.customers), before)
})

// ── stage machine ────────────────────────────────────────────────────────────
test('stages advance one at a time only; skipping and going back are rejected', async () => {
  const fake = makeFakeDb()
  const { sample } = await newSample(fake)
  const adv = (toStage) => advanceSampleStage({ sampleOrderId: sample.id, toStage, actor: 'a' }, { db: fake.db })
  assert.equal((await adv('QUALITY_CHECK')).code, 'INVALID_TARGET')
  assert.equal((await adv('ORDER_RECEIVED')).code, 'INVALID_TARGET')
  assert.ok((await adv('PREPARATION')).ok)
  assert.equal((await adv('PREPARATION')).code, 'INVALID_TARGET')
  assert.equal(fake.tables.sampleOrders[0].currentStage, 'PREPARATION')
})

test('advancing updates stage rows and writes the audit event atomically', async () => {
  const fake = makeFakeDb()
  const { sample } = await newSample(fake)
  await advanceSampleStage({ sampleOrderId: sample.id, toStage: 'PREPARATION', actor: 'admin@x' }, { db: fake.db })
  const rows = Object.fromEntries(fake.tables.sampleStages.map((s) => [s.stage, s.status]))
  assert.equal(rows.ORDER_RECEIVED, 'COMPLETE'); assert.equal(rows.PREPARATION, 'IN_PROGRESS'); assert.equal(rows.QUALITY_CHECK, 'PENDING')
  const ev = fake.tables.sampleEvents.at(-1)
  assert.deepEqual([ev.type, ev.fromStage, ev.toStage, ev.actor], ['STAGE_ADVANCED', 'ORDER_RECEIVED', 'PREPARATION', 'admin@x'])

  const before = JSON.stringify(fake.tables)
  fake.hooks.failOn = 'sampleEvent.create'
  await assert.rejects(advanceSampleStage({ sampleOrderId: sample.id, toStage: 'QUALITY_CHECK', actor: 'a' }, { db: fake.db }))
  fake.hooks.failOn = null
  assert.equal(JSON.stringify(fake.tables), before, 'failed audit event rolls the stage change back')
})

test('Ready for Dispatch requires the LATEST quality check to be PASS', async () => {
  const fake = makeFakeDb()
  const { sample } = await newSample(fake)
  await toStage(fake, sample.id, 'QUALITY_CHECK')
  const adv = () => advanceSampleStage({ sampleOrderId: sample.id, toStage: 'READY_FOR_DISPATCH', actor: 'a' }, { db: fake.db })
  assert.equal((await adv()).code, 'QUALITY_CHECK_REQUIRED', 'no record at all')
  const t = new Date('2026-06-15T10:00:00Z')
  await R.recordQualityCheck({ sampleOrderId: sample.id, result: 'PASS', dimensionsOk: true, colourOk: true, finishOk: true, packagingOk: true, actor: 'a' }, { db: fake.db, now: () => t })
  await R.recordQualityCheck({ sampleOrderId: sample.id, result: 'FAIL', dimensionsOk: true, colourOk: false, finishOk: true, packagingOk: true, actor: 'a' }, { db: fake.db, now: () => new Date(t.getTime() + 1000) })
  assert.equal((await adv()).code, 'QUALITY_CHECK_REQUIRED', 'a later FAIL overrides an earlier PASS')
  await R.recordQualityCheck({ sampleOrderId: sample.id, result: 'PASS', dimensionsOk: true, colourOk: true, finishOk: true, packagingOk: true, actor: 'a' }, { db: fake.db, now: () => new Date(t.getTime() + 2000) })
  assert.ok((await adv()).ok)
})

test('a PASS record needs all four individual checks; checks only at the Quality Check stage', async () => {
  const fake = makeFakeDb()
  const { sample } = await newSample(fake)
  const rec = (over) => R.recordQualityCheck({ sampleOrderId: sample.id, result: 'PASS', dimensionsOk: true, colourOk: true, finishOk: true, packagingOk: true, actor: 'a', ...over }, { db: fake.db })
  assert.equal((await rec({})).code, 'WRONG_STAGE')
  await toStage(fake, sample.id, 'QUALITY_CHECK')
  assert.equal((await rec({ finishOk: false })).code, 'INVALID')
  assert.ok((await rec({})).ok)
  assert.ok(S.qualityCheckSchema.safeParse({ result: 'PASS', dimensionsOk: true, colourOk: false, finishOk: true, packagingOk: true }).success === false)
})

test('Dispatched requires courier name and tracking number on record', async () => {
  const fake = makeFakeDb()
  const { sample } = await newSample(fake)
  await toStage(fake, sample.id, 'READY_FOR_DISPATCH')
  const adv = () => advanceSampleStage({ sampleOrderId: sample.id, toStage: 'DISPATCHED', actor: 'a' }, { db: fake.db })
  assert.equal((await adv()).code, 'DISPATCH_DETAILS_REQUIRED')
  assert.equal((await R.saveDispatchDetails({ sampleOrderId: sample.id, courierName: ' ', trackingNumber: 'X', dispatchedAt: new Date(), actor: 'a' }, { db: fake.db })).code, 'INVALID')
  assert.equal((await adv()).code, 'DISPATCH_DETAILS_REQUIRED')
  assert.ok((await R.saveDispatchDetails({ sampleOrderId: sample.id, courierName: 'DHL', trackingNumber: 'AB123', dispatchedAt: new Date(), actor: 'a' }, { db: fake.db })).ok)
  assert.ok((await adv()).ok)
})

test('dispatch details cannot be entered before Ready for Dispatch', async () => {
  const fake = makeFakeDb()
  const { sample } = await newSample(fake)
  const r = await R.saveDispatchDetails({ sampleOrderId: sample.id, courierName: 'DHL', trackingNumber: '1', dispatchedAt: new Date(), actor: 'a' }, { db: fake.db })
  assert.equal(r.code, 'WRONG_STAGE')
})

test('a concurrent advance loses the compare-and-set and changes nothing', async () => {
  const fake = makeFakeDb()
  const { sample } = await newSample(fake)
  fake.hooks.forceCasMiss = 'sampleOrder.updateMany'
  const before = JSON.stringify(fake.tables.sampleStages)
  const r = await advanceSampleStage({ sampleOrderId: sample.id, toStage: 'PREPARATION', actor: 'a' }, { db: fake.db })
  assert.equal(r.code, 'CONFLICT')
  assert.equal(JSON.stringify(fake.tables.sampleStages), before)
  assert.equal(fake.tables.sampleEvents.length, 1)
})

test('Client Evaluation cannot be advanced past; closed samples cannot move; unknown sample is NOT_FOUND', async () => {
  const fake = makeFakeDb()
  const { sample } = await newSample(fake)
  await toStage(fake, sample.id, 'CLIENT_EVALUATION')
  assert.equal((await advanceSampleStage({ sampleOrderId: sample.id, toStage: 'CLIENT_EVALUATION', actor: 'a' }, { db: fake.db })).code, 'AT_FINAL_STAGE')
  assert.equal((await advanceSampleStage({ sampleOrderId: 'nope', toStage: 'PREPARATION', actor: 'a' }, { db: fake.db })).code, 'NOT_FOUND')
  fake.tables.sampleOrders[0].closedAt = new Date()
  assert.equal((await advanceSampleStage({ sampleOrderId: sample.id, toStage: 'PREPARATION', actor: 'a' }, { db: fake.db })).code, 'CLOSED')
})

// ── evaluation ───────────────────────────────────────────────────────────────
const evalInput = (sample, customerId, over = {}) => ({ sampleOrderId: sample.id, customerId, customerEmail: 'buyer@example.test', decision: 'APPROVED', ...over })

test('evaluation: only the owner, only at Client Evaluation, only once; closes the sample', async () => {
  const fake = makeFakeDb()
  const { sample, customer } = await newSample(fake)
  const submit = (over) => submitSampleEvaluation(evalInput(sample, customer.id, over), { db: fake.db })
  assert.equal((await submit({})).code, 'NOT_OPEN')
  await toStage(fake, sample.id, 'CLIENT_EVALUATION')
  assert.equal((await submit({ customerId: 'someone-else' })).code, 'NOT_FOUND', 'another customer cannot tell the sample exists')
  const ok = await submit({ decision: 'NOT_APPROVED', rating: 3, feedback: ' Colour is off ' })
  assert.ok(ok.ok)
  const row = fake.tables.sampleOrders[0]
  assert.ok(row.closedAt); assert.equal(row.outcome, 'NOT_APPROVED')
  assert.equal(fake.tables.evaluations[0].feedback, 'Colour is off')
  assert.equal(fake.tables.sampleStages.find((s) => s.stage === 'CLIENT_EVALUATION').status, 'COMPLETE')
  assert.equal((await submit({})).code, 'ALREADY_SUBMITTED')
  assert.equal(fake.tables.evaluations.length, 1)
})

test('evaluation: approval closes the sample and does NOT create any order', async () => {
  const fake = makeFakeDb()
  const { sample, customer } = await newSample(fake)
  await toStage(fake, sample.id, 'CLIENT_EVALUATION')
  assert.ok((await submitSampleEvaluation(evalInput(sample, customer.id), { db: fake.db })).ok)
  assert.equal(fake.tables.sampleOrders[0].outcome, 'APPROVED')
  assert.ok(!('orders' in fake.tables), 'the fake has no bulk-order table and nothing was written elsewhere')
})

test('evaluation: rating and feedback are optional; decision is mandatory and only APPROVED / NOT_APPROVED', async () => {
  const fake = makeFakeDb()
  const { sample, customer } = await newSample(fake)
  await toStage(fake, sample.id, 'CLIENT_EVALUATION')
  const submit = (over) => submitSampleEvaluation(evalInput(sample, customer.id, over), { db: fake.db })
  for (const bad of ['REVISION', 'REVISION_REQUESTED', 'REQUEST_REVISION', '', undefined, 'approved']) {
    assert.equal((await submit({ decision: bad })).code, 'INVALID', String(bad))
  }
  assert.equal((await submit({ rating: 0 })).code, 'INVALID')
  assert.equal((await submit({ rating: 6 })).code, 'INVALID')
  assert.equal((await submit({ rating: 2.5 })).code, 'INVALID')
  assert.equal((await submit({ feedback: 'x'.repeat(2001) })).code, 'INVALID')
  assert.equal(fake.tables.evaluations.length, 0)
  assert.ok((await submit({ rating: undefined, feedback: undefined })).ok)
  assert.equal(fake.tables.evaluations[0].rating, null); assert.equal(fake.tables.evaluations[0].feedback, null)
})

test('evaluation request validation is strict: unknown fields (e.g. revision) are rejected', () => {
  assert.ok(S.sampleEvaluationSchema.safeParse({ decision: 'APPROVED' }).success)
  assert.ok(S.sampleEvaluationSchema.safeParse({ decision: 'NOT_APPROVED', rating: 1, feedback: 'ok' }).success)
  assert.ok(!S.sampleEvaluationSchema.safeParse({ decision: 'APPROVED', requestRevision: true }).success)
  assert.ok(!S.sampleEvaluationSchema.safeParse({ decision: 'REVISION' }).success)
  assert.ok(!S.sampleEvaluationSchema.safeParse({ rating: 5 }).success)
  assert.deepEqual([...C.SAMPLE_DECISIONS], ['APPROVED', 'NOT_APPROVED'])
})

test('a concurrent second submission cannot create a second evaluation', async () => {
  const fake = makeFakeDb()
  const { sample, customer } = await newSample(fake)
  await toStage(fake, sample.id, 'CLIENT_EVALUATION')
  const results = await Promise.all([1, 2, 3, 4].map(() => submitSampleEvaluation(evalInput(sample, customer.id), { db: fake.db })))
  assert.equal(results.filter((r) => r.ok).length, 1)
  assert.equal(fake.tables.evaluations.length, 1)
})

// ── updates ──────────────────────────────────────────────────────────────────
test('updates are drafts until published; publishing is once-only and publishes the photos', async () => {
  const fake = makeFakeDb()
  const { sample } = await newSample(fake)
  const u = await R.createSampleUpdate({ sampleOrderId: sample.id, title: 'Weaving started', body: 'Looms are set.' }, { db: fake.db })
  assert.ok(u.ok)
  fake.tables.media.push({ id: 'm1', updateId: u.updateId, isPublished: false, blobPath: 'crafttrack/sample-orders/x/y/z.jpg' })
  assert.equal((await R.createSampleUpdate({ sampleOrderId: sample.id, title: 't', body: 'b', stage: 'DISPATCHED' }, { db: fake.db })).code, 'INVALID', 'cannot attach to a stage not yet reached')
  const p1 = await R.publishSampleUpdate({ sampleOrderId: sample.id, updateId: u.updateId, actor: 'a' }, { db: fake.db })
  assert.ok(p1.ok); assert.equal(fake.tables.media[0].isPublished, true)
  assert.equal((await R.publishSampleUpdate({ sampleOrderId: sample.id, updateId: u.updateId, actor: 'a' }, { db: fake.db })).code, 'ALREADY_PUBLISHED')
  assert.equal((await R.publishSampleUpdate({ sampleOrderId: 'other', updateId: u.updateId, actor: 'a' }, { db: fake.db })).code, 'NOT_FOUND')
})

// ── customer isolation ───────────────────────────────────────────────────────
test('customer view: ownership in the query, allow-listed fields, no internal data', async () => {
  const fake = makeFakeDb()
  const a = await newSample(fake)
  const b = await newSample(fake, { customer: { mode: 'new', name: 'Other', email: 'other@example.test' } })
  await toStage(fake, a.sample.id, 'QUALITY_CHECK')
  await R.recordQualityCheck({ sampleOrderId: a.sample.id, result: 'PASS', dimensionsOk: true, colourOk: true, finishOk: true, packagingOk: true, notes: 'INTERNAL NOTE', actor: 'secret-admin@x' }, { db: fake.db })
  const draft = await R.createSampleUpdate({ sampleOrderId: a.sample.id, title: 'DRAFT-ONLY', body: 'draft' }, { db: fake.db })
  const pub = await R.createSampleUpdate({ sampleOrderId: a.sample.id, title: 'Published one', body: 'hello' }, { db: fake.db })
  await R.publishSampleUpdate({ sampleOrderId: a.sample.id, updateId: pub.updateId, actor: 'secret-admin@x' }, { db: fake.db })
  fake.tables.media.push({ id: 'pm', updateId: pub.updateId, isPublished: true, caption: 'c', sortOrder: 0 }, { id: 'um', updateId: draft.updateId, isPublished: false, caption: 'hidden', sortOrder: 0 })

  const own = await V.getCustomerSampleView({ customerId: a.customer.id, sampleNumber: a.sample.sampleNumber }, { db: fake.db })
  assert.ok(own)
  assert.equal(await V.getCustomerSampleView({ customerId: b.customer.id, sampleNumber: a.sample.sampleNumber }, { db: fake.db }), null, 'other customer gets nothing')
  assert.deepEqual((await V.listCustomerSamples(b.customer.id, { db: fake.db })).map((s) => s.sampleNumber), [b.sample.sampleNumber])
  const json = JSON.stringify(own)
  for (const secret of ['INTERNAL NOTE', 'secret-admin', 'DRAFT-ONLY', 'hidden', 'qualityChecks', 'recordedBy', 'checkedBy', 'notifications', 'events']) assert.ok(!json.includes(secret), secret)
  assert.deepEqual(own.updates.map((u) => u.title), ['Published one'])
  assert.deepEqual(own.updates[0].media.map((m) => m.id), ['pm'])
  assert.ok(!('id' in own))
})

test('courier details are hidden from the customer until the sample is Dispatched', async () => {
  const fake = makeFakeDb()
  const { sample, customer } = await newSample(fake)
  await toStage(fake, sample.id, 'READY_FOR_DISPATCH')
  await R.saveDispatchDetails({ sampleOrderId: sample.id, courierName: 'DHL', trackingNumber: 'TRK999', dispatchedAt: new Date(), actor: 'a' }, { db: fake.db })
  const before = await V.getCustomerSampleView({ customerId: customer.id, sampleNumber: sample.sampleNumber }, { db: fake.db })
  assert.equal(before.dispatch, null)
  await advanceSampleStage({ sampleOrderId: sample.id, toStage: 'DISPATCHED', actor: 'a' }, { db: fake.db })
  const after = await V.getCustomerSampleView({ customerId: customer.id, sampleNumber: sample.sampleNumber }, { db: fake.db })
  assert.equal(after.dispatch.trackingNumber, 'TRK999')
  assert.equal(after.canEvaluate, false)
  await advanceSampleStage({ sampleOrderId: sample.id, toStage: 'CLIENT_EVALUATION', actor: 'a' }, { db: fake.db })
  assert.equal((await V.getCustomerSampleView({ customerId: customer.id, sampleNumber: sample.sampleNumber }, { db: fake.db })).canEvaluate, true)
})

// ── notifications ────────────────────────────────────────────────────────────
test('logged sample email: duplicates are suppressed; failures are recorded and retryable', async () => {
  const fake = makeFakeDb()
  const { sample } = await newSample(fake)
  let sends = 0, failNext = true
  const input = () => ({ sampleOrderId: sample.id, type: 'DISPATCHED', recipientEmail: 'c@x', idempotencyKey: 'k1', subject: 's', send: async () => { sends++; if (failNext) throw new Error('CraftTrack email provider returned HTTP 401') } })
  assert.equal(await NT.sendLoggedSampleEmail(input(), { db: fake.db }), 'FAILED')
  assert.equal(fake.tables.notifications[0].status, 'FAILED')
  assert.match(fake.tables.notifications[0].errorMessage, /401/)
  failNext = false
  assert.equal(await NT.sendLoggedSampleEmail(input(), { db: fake.db }), 'SENT')
  assert.equal(fake.tables.notifications.length, 1, 'same row reused')
  assert.equal(await NT.sendLoggedSampleEmail(input(), { db: fake.db }), 'SKIPPED')
  assert.equal(sends, 2)
})

test('simultaneous identical sends deliver exactly once', async () => {
  const fake = makeFakeDb()
  const { sample } = await newSample(fake)
  let sends = 0
  const run = () => NT.sendLoggedSampleEmail({ sampleOrderId: sample.id, type: 'EVALUATION_REQUESTED', recipientEmail: 'c@x', idempotencyKey: 'dup', subject: 's', send: async () => { sends++ } }, { db: fake.db })
  await Promise.all([run(), run(), run()])
  assert.equal(sends, 1)
})

// ── flag, wording and separation guards ─────────────────────────────────────
test('the feature flag is off unless exactly "true"', () => {
  for (const v of [undefined, '', 'false', '1', 'TRUE', 'yes']) assert.equal(F.isSamplesEnabled({ CRAFTTRACK_SAMPLES_ENABLED: v }), false, String(v))
  assert.equal(F.isSamplesEnabled({ CRAFTTRACK_SAMPLES_ENABLED: 'true' }), true)
  assert.equal(F.isSamplesEnabled({}), false)
})

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.next') continue
    const p = resolve(dir, name)
    statSync(p).isDirectory() ? walk(p, out) : out.push(p)
  }
  return out
}
const sampleFiles = () => [
  ...walk(resolve(ROOT, 'lib/crafttrack/samples')), resolve(ROOT, 'lib/crafttrack/validation/sample.ts'),
  ...['app/api/admin/crafttrack/samples', 'app/api/admin/crafttrack/sample-media', 'app/api/crafttrack/samples', 'app/api/crafttrack/sample-media', 'app/admin/crafttrack/(dashboard)/samples', 'app/crafttrack/dashboard/samples', 'components/crafttrack/samples']
    .map((d) => { try { return walk(resolve(ROOT, d)) } catch { return [] } }).flat(),
]

test('no revision / re-work option exists anywhere in sample code, schema or migration', () => {
  const model = readFileSync(resolve(ROOT, 'prisma/schema.prisma'), 'utf8').split('// Sample Tracking')[1] ?? ''
  const files = [...sampleFiles(), resolve(ROOT, 'prisma/migrations/20261212120000_crafttrack_sample_tracking/migration.sql')]
  const re = /revis|re-?work|resubmi|request[-_ ]?change|send[-_ ]?back/i
  for (const f of files) {
    const text = readFileSync(f, 'utf8').split('\n').filter((l) => !/\bno revision\b|no "request revision"|NO revision|never.*revision|there is no revision|rejected.*revision|revision.*rejected|\(including any "revision"|REVISION['"]/i.test(l) && !/^\s*(\/\/|--|\*|\/\*)/.test(l)).join('\n')
    assert.ok(!re.test(text), `${f} mentions revision/re-work`)
  }
  assert.ok(!re.test(model.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n')), 'schema models')
})

test('sample numbers are built in exactly one place; nothing else hand-builds TGI-SMP', () => {
  for (const f of sampleFiles()) {
    if (f.endsWith('constants.ts') || f.endsWith('sample-number.ts')) continue
    const text = readFileSync(f, 'utf8').replace(/^\s*(\/\/|\*).*$/gm, '')
    assert.ok(!/TGI-SMP|\bSMP-/.test(text), `${f} hand-builds a sample number`)
  }
})

test('sample code never touches production-tracking tables', () => {
  const forbidden = /\.(order|journey|journeyStage|journeyMedia|stageEvent|productionUpdate|productionUpdateMedia|notification|journeyTemplate|templateStage)\.(create|update|updateMany|upsert|delete|deleteMany|createMany)\b/
  for (const f of sampleFiles()) assert.ok(!forbidden.test(readFileSync(f, 'utf8')), `${f} writes a production-tracking table`)
})

test('the migration is additive: only CREATE TYPE / TABLE / INDEX, ADD CONSTRAINT on new tables, REVOKE and RLS', () => {
  const sql = readFileSync(resolve(ROOT, 'prisma/migrations/20261212120000_crafttrack_sample_tracking/migration.sql'), 'utf8').replace(/--.*$/gm, '')
  assert.ok(!/\b(DROP|TRUNCATE|DELETE\s+FROM|INSERT\s+INTO|UPDATE\s+"|ALTER\s+TYPE|ADD\s+COLUMN|DROP\s+COLUMN|GRANT)\b/i.test(sql))
  for (const m of sql.matchAll(/ALTER TABLE "([a-z_]+)"/g)) assert.match(m[1], /^crafttrack_sample_/, `ALTER on a non-sample table: ${m[1]}`)
  for (const m of sql.matchAll(/CREATE TABLE "([a-z_]+)"/g)) assert.match(m[1], /^crafttrack_sample_/)
  assert.equal([...sql.matchAll(/CREATE TABLE/g)].length, 10)
  assert.equal([...sql.matchAll(/CREATE TYPE/g)].length, 7)
  assert.ok(/customerId" TEXT NOT NULL/.test(sql) && /crafttrack_sample_orders_customerId_fkey" FOREIGN KEY \("customerId"\) REFERENCES "crafttrack_customers"\("id"\) ON DELETE RESTRICT/.test(sql), 'customer FK is RESTRICT')
  assert.match(sql, /CREATE UNIQUE INDEX "crafttrack_sample_orders_sampleNumber_key"/)
  assert.match(sql, /'\^TGI-SMP-\[0-9\]\{4\}-\[0-9\]\{4,\}\$'/)
})

test('every sample table in schema.prisma is in the migration with RLS enabled and privileges revoked', () => {
  const schemaTables = [...readFileSync(resolve(ROOT, 'prisma/schema.prisma'), 'utf8').matchAll(/@@map\("(crafttrack_sample_[a-z_]+)"\)/g)].map((m) => m[1]).sort()
  const sql = readFileSync(resolve(ROOT, 'prisma/migrations/20261212120000_crafttrack_sample_tracking/migration.sql'), 'utf8')
  const created = [...sql.matchAll(/CREATE TABLE "(crafttrack_sample_[a-z_]+)"/g)].map((m) => m[1]).sort()
  const rls = [...sql.matchAll(/ALTER TABLE "(crafttrack_sample_[a-z_]+)" ENABLE ROW LEVEL SECURITY/g)].map((m) => m[1]).sort()
  assert.equal(schemaTables.length, 10)
  assert.deepEqual(created, schemaTables); assert.deepEqual(rls, schemaTables)
  const revokeBlocks = sql.match(/REVOKE ALL ON TABLE[\s\S]*?FROM (PUBLIC|anon|authenticated);/g) ?? []
  assert.equal(revokeBlocks.length, 3)
  for (const block of revokeBlocks) for (const tname of schemaTables) assert.ok(block.includes(`"${tname}"`), `${tname} revoked in ${block.slice(-20)}`)
  assert.ok(!/FORCE ROW LEVEL SECURITY|CREATE POLICY/i.test(sql))
  const verify = readFileSync(resolve(ROOT, 'prisma/manual/crafttrack-sample-tracking-verify.sql'), 'utf8')
  for (const tname of schemaTables) assert.ok(verify.includes(`'${tname}'`), `${tname} in verify script`)
})
