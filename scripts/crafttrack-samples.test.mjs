// Sample Tracking: unit tests of the real .ts source (via jiti) against an in-memory fake Prisma.
//   node scripts/crafttrack-samples.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'module'
import { fileURLToPath } from 'url'
import { dirname, resolve } from 'path'
import { readFileSync, readdirSync, statSync, existsSync } from 'fs'
import { makeFakeDb } from './crafttrack-samples-fake-db.mjs'

const require = createRequire(import.meta.url)
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const jiti = require('jiti')(fileURLToPath(import.meta.url), { interopDefault: true, alias: { '@': ROOT } })
// zod's default export would hide its named `z` export under interopDefault, so load the schemas with a plain jiti.
const jitiPlain = require('jiti')(fileURLToPath(import.meta.url), { interopDefault: false, alias: { '@': ROOT } })

const C = jiti('../lib/crafttrack/samples/constants.ts')
const N = jiti('../lib/crafttrack/samples/sample-number.ts')
const { createSampleOrder } = jiti('../lib/crafttrack/samples/sample-creation.ts')
const { advanceSampleStage } = jiti('../lib/crafttrack/samples/sample-stage.ts')
const R = jiti('../lib/crafttrack/samples/sample-records.ts')
const D = jiti('../lib/crafttrack/samples/sample-dispatch.ts')
const E = jiti('../lib/crafttrack/samples/sample-evaluation.ts')
const V = jiti('../lib/crafttrack/samples/sample-view.ts')
const NT = jiti('../lib/crafttrack/samples/sample-notifications.ts')
const F = jiti('../lib/crafttrack/samples/feature-flag.ts')
const S = jitiPlain('../lib/crafttrack/validation/sample.ts')

const NEW_CUSTOMER = { mode: 'new', name: 'Test Buyer', email: 'buyer@example.test' }
const item = (name, qty = 1, type = 'HAND_TUFTED') => ({ sampleType: type, productName: name, specifications: `${name} description`, quantityRequested: qty })
const NOW = new Date('2026-06-15T05:00:00Z')
const later = (days) => new Date(NOW.getTime() + days * 86400000)

async function newSample(fake, over = {}, now = NOW) {
  return createSampleOrder({ workflow: 'CUSTOMER_REQUEST', customer: NEW_CUSTOMER, items: [item('Rug A', 5)], actor: 'admin@example.test', ...over }, { db: fake.db, now: () => now })
}
const row = (fake, id) => fake.tables.orders.find((o) => o.id === id)
const adv = (fake, id, toStage) => advanceSampleStage({ sampleOrderId: id, toStage, actor: 'a' }, { db: fake.db, now: () => NOW })
const photo = (fake, id, itemId) => R.registerSampleMedia({ sampleOrderId: id, target: { kind: 'ITEM_PHOTO', sampleItemId: itemId }, blobPath: `crafttrack/sample-orders/${id}/x-${itemId}.jpg`, actor: 'a' }, { db: fake.db })
const dispatch = (fake, id, lines, over = {}) => D.createSampleDispatch({ sampleOrderId: id, courierName: 'DHL', trackingNumber: 'AWB1', dispatchedAt: NOW, lines, actor: 'a', ...over }, { db: fake.db, now: () => NOW })
const doc = (fake, id, dispatchId) => R.registerSampleMedia({ sampleOrderId: id, target: { kind: 'COURIER_DOCUMENT', dispatchId }, blobPath: `crafttrack/sample-orders/${id}/slip-${dispatchId}.jpg`, actor: 'a' }, { db: fake.db })
const deliver = (fake, id, dispatchId, at = later(3)) => D.markSampleDispatchDelivered({ sampleOrderId: id, dispatchId, actualDeliveryAt: at, actor: 'a' }, { db: fake.db, now: () => later(10) })

/** A Ready Sample Dispatch order at READY_TO_DISPATCH (photos attached). */
async function readyOrder(fake, items = [item('Sample 1', 2, 'JUTE'), item('Sample 2', 3, 'MATERIAL'), item('Sample 3', 1, 'COLOUR_YARN')]) {
  const { sample } = await newSample(fake, { workflow: 'READY_DISPATCH', items })
  const its = fake.tables.items.filter((i) => i.sampleOrderId === sample.id)
  for (const i of its) assert.ok((await photo(fake, sample.id, i.id)).ok)
  assert.ok((await adv(fake, sample.id, 'READY_TO_DISPATCH')).ok)
  return { sample, items: its }
}
/** A six-stage order advanced to READY_FOR_DISPATCH (quality PASS recorded). */
async function requestOrderReady(fake, items = [item('Rug A', 5), item('Rug B', 2)]) {
  const { sample } = await newSample(fake, { items })
  assert.ok((await adv(fake, sample.id, 'PREPARATION')).ok)
  assert.ok((await adv(fake, sample.id, 'QUALITY_CHECK')).ok)
  assert.ok((await R.recordQualityCheck({ sampleOrderId: sample.id, result: 'PASS', actor: 'a' }, { db: fake.db })).ok)
  assert.ok((await adv(fake, sample.id, 'READY_FOR_DISPATCH')).ok)
  return { sample, items: fake.tables.items.filter((i) => i.sampleOrderId === sample.id) }
}

// ── numbering ────────────────────────────────────────────────────────────────
test('sample references use a non-sequential branded code while legacy references remain valid', () => {
  assert.equal(C.formatSampleNumber(2026, 1), 'TGI-SMP-2026-0001', 'legacy formatter remains stable')
  assert.equal(C.formatSampleReference(2026, 'K7P4Q9'), 'TGI-SMP-2026-K7P4Q9')
  assert.ok(C.isValidSampleNumber('TGI-SMP-2026-0001'))
  assert.ok(C.isValidSampleNumber('TGI-SMP-2026-K7P4Q9'))
  for (const bad of ['SMP-2026-0001', 'TGI-2026-0001', 'TGI-SMP-26-0001', 'TGI-SMP-2026-001', 'TGI-SMP-2026-00000O', 'tgi-smp-2026-k7p4q9']) assert.ok(!C.isValidSampleNumber(bad), bad)
  assert.throws(() => C.formatSampleNumber(2026, 0))
  assert.throws(() => C.formatSampleReference(2026, '000001'))
})

test('dispatch references preserve both legacy and new sample reference formats', () => {
  assert.equal(C.formatDispatchReference('TGI-SMP-2026-0001', 1), 'TGI-SMP-2026-0001-D01')
  assert.equal(C.formatDispatchReference('TGI-SMP-2026-K7P4Q9', 12), 'TGI-SMP-2026-K7P4Q9-D12')
  assert.equal(C.formatDispatchReference('TGI-SMP-2026-K7P4Q9', 100), 'TGI-SMP-2026-K7P4Q9-D100')
  assert.ok(C.isValidDispatchReference('TGI-SMP-2026-K7P4Q9-D03'))
  for (const bad of ['TGI-SMP-2026-K7P4Q9', 'TGI-SMP-2026-K7P4Q9-D1', 'SMP-2026-0001-D01', 'TGI-SMP-2026-K7P4Q9-X01']) assert.ok(!C.isValidDispatchReference(bad), bad)
  assert.throws(() => C.formatDispatchReference('bad', 1))
  assert.throws(() => C.formatDispatchReference('TGI-SMP-2026-0001', 0))
})

test('the year comes from the creation date in Asia/Kolkata', () => {
  assert.equal(N.sampleNumberYear(new Date('2026-12-31T17:00:00Z')), 2026)
  assert.equal(N.sampleNumberYear(new Date('2026-12-31T19:00:00Z')), 2027)
})

test('both workflows allocate distinct opaque references; the internal sequence remains independent per year', async () => {
  const fake = makeFakeDb()
  const a = await newSample(fake, {}, new Date('2026-03-01T00:00:00Z'))
  const b = await newSample(fake, { workflow: 'READY_DISPATCH' }, new Date('2026-04-01T00:00:00Z'))
  const c = await newSample(fake, {}, new Date('2027-01-05T00:00:00Z'))
  const refs = [a, b, c].map((x) => x.sample.sampleNumber)
  assert.equal(new Set(refs).size, 3)
  assert.ok(refs[0].startsWith('TGI-SMP-2026-'))
  assert.ok(refs[1].startsWith('TGI-SMP-2026-'))
  assert.ok(refs[2].startsWith('TGI-SMP-2027-'))
  assert.ok(refs.every(C.isValidSampleNumber))
  assert.deepEqual(fake.tables.sequences.map((row) => [row.year, row.lastValue]).sort(), [[2026, 2], [2027, 1]])
})

test('simultaneous creations (both workflows) never produce duplicate numbers', async () => {
  const fake = makeFakeDb()
  const results = await Promise.all(Array.from({ length: 30 }, (_, i) => newSample(fake, { workflow: i % 2 ? 'READY_DISPATCH' : 'CUSTOMER_REQUEST' })))
  const numbers = results.map((r) => r.sample.sampleNumber)
  assert.equal(new Set(numbers).size, 30)
  assert.ok(numbers.every(C.isValidSampleNumber), 'every concurrent sample gets a valid non-sequential reference')
})

test('the allocation SQL is one atomic upsert on the sample sequence table only', () => {
  assert.match(N.ALLOCATE_SAMPLE_SEQUENCE_SQL, /^INSERT INTO "crafttrack_sample_number_sequences"/)
  assert.match(N.ALLOCATE_SAMPLE_SEQUENCE_SQL, /ON CONFLICT \("year"\) DO UPDATE SET "lastValue" = "crafttrack_sample_number_sequences"\."lastValue" \+ 1 RETURNING "lastValue"$/)
  assert.ok(!/crafttrack_orders|orderNumber/i.test(N.ALLOCATE_SAMPLE_SEQUENCE_SQL))
})

// ── workflows are separate ───────────────────────────────────────────────────
test('Customer Sample Request has exactly the six stages; Ready Sample Dispatch exactly three', () => {
  assert.deepEqual(C.stagesFor('CUSTOMER_REQUEST').map((s) => s.label), ['Sample Order Received', 'Sample Preparation', 'Sample Quality Check', 'Ready for Dispatch', 'Dispatched', 'Client Evaluation'])
  assert.deepEqual(C.stagesFor('READY_DISPATCH').map((s) => s.label), ['Samples Being Sent', 'Ready to Dispatch', 'Dispatched'])
  assert.deepEqual(C.stagesFor('READY_DISPATCH').map((s) => s.key), ['SAMPLES_BEING_SENT', 'READY_TO_DISPATCH', 'DISPATCHED'])
  assert.equal(C.reviewTitle('READY_DISPATCH'), 'Client Review')
  assert.equal(C.reviewTitle('CUSTOMER_REQUEST'), 'Client Evaluation')
  assert.equal(C.nextSampleStage('READY_DISPATCH', 'DISPATCHED'), null)
  assert.equal(C.nextSampleStage('CUSTOMER_REQUEST', 'DISPATCHED'), 'CLIENT_EVALUATION')
  assert.throws(() => C.sampleStageSequence('READY_DISPATCH', 'PREPARATION'), /does not belong/)
})

test('creation: six stage rows for a request, three for ready dispatch (never Preparation / Quality Check); first stage in progress; no email', async () => {
  const fake = makeFakeDb()
  const a = await newSample(fake)
  const b = await newSample(fake, { workflow: 'READY_DISPATCH', items: [item('S1'), item('S2'), item('S3')] })
  const stagesOf = (id) => fake.tables.stages.filter((s) => s.sampleOrderId === id)
  assert.deepEqual(stagesOf(a.sample.id).map((s) => s.stage), C.stagesFor('CUSTOMER_REQUEST').map((s) => s.key))
  assert.deepEqual(stagesOf(b.sample.id).map((s) => s.stage), ['SAMPLES_BEING_SENT', 'READY_TO_DISPATCH', 'DISPATCHED'])
  assert.deepEqual(stagesOf(b.sample.id).map((s) => s.status), ['IN_PROGRESS', 'PENDING', 'PENDING'])
  assert.equal(row(fake, b.sample.id).currentStage, 'SAMPLES_BEING_SENT')
  assert.equal(fake.tables.items.filter((i) => i.sampleOrderId === b.sample.id).length, 3)
  assert.equal(fake.tables.notifications.length, 0, 'creation sends nothing')
})

test('a failure while creating stages rolls back order, items, number and sequence', async () => {
  const fake = makeFakeDb()
  fake.hooks.failOn = 'sampleStage.createMany'
  await assert.rejects(newSample(fake))
  assert.equal(fake.tables.orders.length + fake.tables.items.length + fake.tables.stages.length + fake.tables.sequences.length, 0)
  fake.hooks.failOn = null
  assert.ok(C.isValidSampleNumber((await newSample(fake)).sample.sampleNumber), 'a failed transaction does not prevent the next valid reference')
})

test('an existing customer is reused and not modified; an order needs 1..50 items', async () => {
  const fake = makeFakeDb()
  const first = await newSample(fake)
  const before = JSON.stringify(fake.tables.customers)
  await newSample(fake, { customer: { mode: 'existing', customerId: first.customer.id } })
  assert.equal(JSON.stringify(fake.tables.customers), before)
  await assert.rejects(newSample(fake, { items: [] }))
  await assert.rejects(newSample(fake, { items: Array.from({ length: 51 }, (_, i) => item(`x${i}`)) }))
})

test('every sample type is supported, CUSTOM needs a label', () => {
  assert.deepEqual([...C.SAMPLE_TYPES], ['MACHINE_MADE', 'HAND_TUFTED', 'HAND_KNOTTED', 'JUTE', 'COLOUR_YARN', 'MATERIAL', 'CUSTOM'])
  assert.ok(S.sampleItemSchema.safeParse({ sampleType: 'CUSTOM', customTypeLabel: 'Cushion', productName: 'x', quantityRequested: 1 }).success)
  assert.ok(!S.sampleItemSchema.safeParse({ sampleType: 'CUSTOM', productName: 'x', quantityRequested: 1 }).success)
  assert.ok(!S.sampleItemSchema.safeParse({ sampleType: 'JUTE', productName: 'x', quantityRequested: 0 }).success)
})

// ── six-stage workflow rules ─────────────────────────────────────────────────
test('six-stage: one stage at a time; skipping and going back are rejected; audit event is atomic', async () => {
  const fake = makeFakeDb()
  const { sample } = await newSample(fake)
  assert.equal((await adv(fake, sample.id, 'QUALITY_CHECK')).code, 'INVALID_TARGET')
  assert.equal((await adv(fake, sample.id, 'ORDER_RECEIVED')).code, 'INVALID_TARGET')
  assert.equal((await adv(fake, sample.id, 'READY_TO_DISPATCH')).code, 'INVALID_TARGET', 'other workflow stage')
  assert.ok((await adv(fake, sample.id, 'PREPARATION')).ok)
  const before = JSON.stringify(fake.tables)
  fake.hooks.failOn = 'sampleEvent.create'
  await assert.rejects(adv(fake, sample.id, 'QUALITY_CHECK'))
  fake.hooks.failOn = null
  assert.equal(JSON.stringify(fake.tables), before, 'failed audit event rolls the stage change back')
})

test('six-stage: Ready for Dispatch needs the LATEST quality check to be PASS', async () => {
  const fake = makeFakeDb()
  const { sample } = await newSample(fake)
  await adv(fake, sample.id, 'PREPARATION'); await adv(fake, sample.id, 'QUALITY_CHECK')
  assert.equal((await adv(fake, sample.id, 'READY_FOR_DISPATCH')).code, 'QUALITY_CHECK_REQUIRED')
  const rec = (result, at) => R.recordQualityCheck({ sampleOrderId: sample.id, result, actor: 'a' }, { db: fake.db, now: () => at })
  await rec('PASS', later(0)); await rec('FAIL', later(1))
  assert.equal((await adv(fake, sample.id, 'READY_FOR_DISPATCH')).code, 'QUALITY_CHECK_REQUIRED', 'a later FAIL overrides an earlier PASS')
  await rec('PASS', later(2))
  assert.ok((await adv(fake, sample.id, 'READY_FOR_DISPATCH')).ok)
})

test('quality check is a basic Pass / Fail: six-stage only, only at the Quality Check stage', async () => {
  const fake = makeFakeDb()
  const { sample } = await newSample(fake)
  const rec = (id, result = 'PASS') => R.recordQualityCheck({ sampleOrderId: id, result, actor: 'a' }, { db: fake.db })
  assert.equal((await rec(sample.id)).code, 'WRONG_STAGE')
  assert.equal((await rec(sample.id, 'MAYBE')).code, 'INVALID')
  const ready = await newSample(fake, { workflow: 'READY_DISPATCH' })
  assert.equal((await rec(ready.sample.id)).code, 'WRONG_WORKFLOW')
  assert.ok(!S.qualityCheckSchema.safeParse({ result: 'PASS', dimensionsOk: true }).success, 'no checklist fields accepted')
  assert.ok(S.qualityCheckSchema.safeParse({ result: 'FAIL', notes: 'edge fraying' }).success)
})

test('six-stage: Dispatched needs a dispatch; Client Evaluation is reached only by enabling evaluation', async () => {
  const fake = makeFakeDb()
  const { sample } = await requestOrderReady(fake)
  assert.equal((await adv(fake, sample.id, 'DISPATCHED')).code, 'DISPATCH_REQUIRED')
  const its = fake.tables.items.filter((i) => i.sampleOrderId === sample.id)
  assert.ok((await dispatch(fake, sample.id, [{ sampleItemId: its[0].id, quantity: 1 }])).ok)
  assert.ok((await adv(fake, sample.id, 'DISPATCHED')).ok)
  assert.equal((await adv(fake, sample.id, 'CLIENT_EVALUATION')).code, 'USE_ENABLE_EVALUATION')
})

test('a concurrent advance loses the compare-and-set and changes nothing', async () => {
  const fake = makeFakeDb()
  const { sample } = await newSample(fake)
  fake.hooks.forceCasMiss = 'sampleOrder.updateMany'
  const before = JSON.stringify(fake.tables.stages)
  assert.equal((await adv(fake, sample.id, 'PREPARATION')).code, 'CONFLICT')
  assert.equal(JSON.stringify(fake.tables.stages), before)
  assert.equal(fake.tables.events.length, 1)
})

test('progress updates exist only in the six-stage workflow; draft until published; publishing is once-only', async () => {
  const fake = makeFakeDb()
  const { sample } = await newSample(fake)
  const ready = await newSample(fake, { workflow: 'READY_DISPATCH' })
  assert.equal((await R.createSampleUpdate({ sampleOrderId: ready.sample.id, title: 't', body: 'b' }, { db: fake.db })).code, 'WRONG_WORKFLOW')
  const u = await R.createSampleUpdate({ sampleOrderId: sample.id, title: 'Weaving started', body: 'Looms are set.' }, { db: fake.db })
  assert.ok(u.ok)
  const m = await R.registerSampleMedia({ sampleOrderId: sample.id, target: { kind: 'UPDATE_PHOTO', updateId: u.updateId }, blobPath: 'p/a.jpg', actor: 'a' }, { db: fake.db })
  assert.equal(fake.tables.media[0].isPublished, false, 'uploads are private by default')
  assert.equal((await R.registerSampleMedia({ sampleOrderId: ready.sample.id, target: { kind: 'UPDATE_PHOTO', updateId: u.updateId }, blobPath: 'p/b.jpg', actor: 'a' }, { db: fake.db })).code, 'WRONG_WORKFLOW')
  assert.ok((await R.publishSampleUpdate({ sampleOrderId: sample.id, updateId: u.updateId, actor: 'a' }, { db: fake.db })).ok)
  assert.equal(fake.tables.media[0].isPublished, true)
  assert.equal((await R.publishSampleUpdate({ sampleOrderId: sample.id, updateId: u.updateId, actor: 'a' }, { db: fake.db })).code, 'ALREADY_PUBLISHED')
  assert.equal((await R.publishSampleUpdate({ sampleOrderId: 'other', updateId: u.updateId, actor: 'a' }, { db: fake.db })).code, 'NOT_FOUND')
  assert.ok(m.ok)
})

// ── Ready Sample Dispatch rules ──────────────────────────────────────────────
test('ready dispatch: Ready to Dispatch needs at least one item; item photographs are OPTIONAL and never a gate', async () => {
  const fake = makeFakeDb()
  const { sample } = await newSample(fake, { workflow: 'READY_DISPATCH', items: [item('S1'), item('S2'), item('S3')] })
  // No photograph on any item: the order still moves forward.
  assert.equal(fake.tables.media.length, 0)
  const r = await adv(fake, sample.id, 'READY_TO_DISPATCH')
  assert.ok(r.ok, 'must progress without any photograph')
  assert.notEqual(r.code, 'PHOTO_REQUIRED')
})

test('ready dispatch: Dispatched needs a dispatch (a courier receipt is OPTIONAL); no preparation / quality stages exist', async () => {
  const fake = makeFakeDb()
  const { sample, items } = await readyOrder(fake)
  assert.equal((await adv(fake, sample.id, 'PREPARATION')).code, 'INVALID_TARGET')
  assert.equal((await adv(fake, sample.id, 'QUALITY_CHECK')).code, 'INVALID_TARGET')
  assert.equal((await adv(fake, sample.id, 'DISPATCHED')).code, 'DISPATCH_REQUIRED')
  const d1 = await dispatch(fake, sample.id, [{ sampleItemId: items[0].id, quantity: 2 }])
  assert.ok(d1.ok); assert.equal(fake.tables.media.filter((m) => m.kind === 'COURIER_DOCUMENT').length, 0, 'setup: no receipt exists')
  assert.ok((await adv(fake, sample.id, 'DISPATCHED')).ok, 'Dispatched with no receipt')
  assert.equal((await adv(fake, sample.id, 'DISPATCHED')).code, 'AT_FINAL_STAGE')
})

// ── dispatches and quantities ────────────────────────────────────────────────
test('dispatch quantity can never exceed requested, across one or many dispatches; boundary is exact', async () => {
  const fake = makeFakeDb()
  const { sample, items } = await requestOrderReady(fake)
  const [a, b] = items
  assert.equal((await dispatch(fake, sample.id, [{ sampleItemId: a.id, quantity: 6 }])).code, 'QUANTITY_EXCEEDED')
  assert.equal(fake.tables.dispatches.length, 0, 'nothing was recorded')
  assert.equal(row(fake, sample.id).lastDispatchNumber, 0, 'the reference counter rolled back too')
  assert.ok((await dispatch(fake, sample.id, [{ sampleItemId: a.id, quantity: 3 }])).ok)
  assert.equal((await dispatch(fake, sample.id, [{ sampleItemId: a.id, quantity: 3 }])).code, 'QUANTITY_EXCEEDED', '3 + 3 > 5')
  assert.ok((await dispatch(fake, sample.id, [{ sampleItemId: a.id, quantity: 2 }, { sampleItemId: b.id, quantity: 1 }])).ok, '3 + 2 = 5 is allowed')
  assert.equal((await dispatch(fake, sample.id, [{ sampleItemId: a.id, quantity: 1 }])).code, 'QUANTITY_EXCEEDED')
  assert.deepEqual(fake.tables.items.map((i) => [i.quantityRequested, i.quantityDispatched]), [[5, 5], [2, 1]])
})

test('a dispatch that fails on its second line restores the first line and the counter (atomic)', async () => {
  const fake = makeFakeDb()
  const { sample, items } = await requestOrderReady(fake)
  const before = JSON.stringify(fake.tables.items)
  const r = await dispatch(fake, sample.id, [{ sampleItemId: items[0].id, quantity: 2 }, { sampleItemId: items[1].id, quantity: 9 }])
  assert.equal(r.code, 'QUANTITY_EXCEEDED')
  assert.equal(JSON.stringify(fake.tables.items), before)
  assert.equal(fake.tables.dispatchItems.length, 0)
})

test('multiple dispatches get unique sequential references D01, D02, D03 on different dates, each with its own courier details', async () => {
  const fake = makeFakeDb()
  const { sample, items } = await requestOrderReady(fake)
  const d1 = await dispatch(fake, sample.id, [{ sampleItemId: items[0].id, quantity: 2 }], { courierName: 'DHL', trackingNumber: 'AWB-1', dispatchedAt: later(-9) })
  assert.ok(d1.ok); assert.equal(d1.reference, `${sample.sampleNumber}-D01`); assert.equal(d1.visibleToCustomer, false)
  await adv(fake, sample.id, 'DISPATCHED')
  const d2 = await dispatch(fake, sample.id, [{ sampleItemId: items[0].id, quantity: 1 }, { sampleItemId: items[1].id, quantity: 2 }], { courierName: 'FedEx', trackingNumber: 'AWB-2', trackingUrl: 'https://track.example/2', dispatchedAt: later(-5) })
  assert.equal(d2.reference, `${sample.sampleNumber}-D02`); assert.equal(d2.visibleToCustomer, true, 'later dispatch is visible at once')
  const d3 = await dispatch(fake, sample.id, [{ sampleItemId: items[0].id, quantity: 2 }], { courierName: 'UPS', trackingNumber: 'AWB-3', dispatchedAt: later(0) })
  assert.equal(d3.reference, `${sample.sampleNumber}-D03`)
  assert.deepEqual(fake.tables.dispatches.map((d) => [d.courierName, d.trackingNumber]), [['DHL', 'AWB-1'], ['FedEx', 'AWB-2'], ['UPS', 'AWB-3']])
  assert.equal(new Set(fake.tables.dispatches.map((d) => d.reference)).size, 3)
  assert.equal(row(fake, sample.id).currentStage, 'DISPATCHED', 'later dispatches never restart or move a stage')
})

test('simultaneous dispatches of the same item cannot exceed the requested quantity', async () => {
  const fake = makeFakeDb()
  const { sample, items } = await requestOrderReady(fake, [item('Rug A', 5)])
  const results = await Promise.all(Array.from({ length: 12 }, () => dispatch(fake, sample.id, [{ sampleItemId: items[0].id, quantity: 1 }])))
  assert.equal(results.filter((r) => r.ok).length, 5)
  assert.equal(results.filter((r) => r.code === 'QUANTITY_EXCEEDED').length, 7)
  assert.equal(fake.tables.items[0].quantityDispatched, 5)
  const refs = fake.tables.dispatches.map((d) => d.reference).sort()
  assert.deepEqual(refs, [1, 2, 3, 4, 5].map((n) => `${sample.sampleNumber}-D0${n}`), 'no duplicate or skipped references')
})

test('dispatch input rules: items of the same order only, no duplicate lines, positive whole quantities, courier + AWB required', async () => {
  const fake = makeFakeDb()
  const { sample, items } = await requestOrderReady(fake)
  const other = await newSample(fake)
  const otherItem = fake.tables.items.find((i) => i.sampleOrderId === other.sample.id)
  assert.equal((await dispatch(fake, sample.id, [{ sampleItemId: otherItem.id, quantity: 1 }])).code, 'ITEM_NOT_FOUND')
  assert.equal((await dispatch(fake, sample.id, [{ sampleItemId: items[0].id, quantity: 1 }, { sampleItemId: items[0].id, quantity: 1 }])).code, 'INVALID')
  assert.equal((await dispatch(fake, sample.id, [{ sampleItemId: items[0].id, quantity: 0 }])).code, 'INVALID')
  assert.equal((await dispatch(fake, sample.id, [{ sampleItemId: items[0].id, quantity: 1.5 }])).code, 'INVALID')
  assert.equal((await dispatch(fake, sample.id, [])).code, 'INVALID')
  assert.equal((await dispatch(fake, sample.id, [{ sampleItemId: items[0].id, quantity: 1 }], { courierName: '  ' })).code, 'INVALID')
  assert.equal((await dispatch(fake, sample.id, [{ sampleItemId: items[0].id, quantity: 1 }], { trackingNumber: '' })).code, 'INVALID')
  assert.equal((await dispatch(fake, sample.id, [{ sampleItemId: items[0].id, quantity: 1 }], { dispatchedAt: later(30) })).code, 'FUTURE_DATE')
  assert.ok(!S.dispatchSchema.safeParse({ courierName: 'DHL', trackingNumber: 'x', dispatchedAt: '2026-06-15', trackingUrl: 'http://insecure.example', lines: [{ sampleItemId: 'a', quantity: 1 }] }).success, 'tracking link must be https')
  assert.equal(fake.tables.dispatches.length, 0)
})

test('dispatch is refused before the sample is ready and after evaluation is enabled; delivery is set once with sane dates', async () => {
  const fake = makeFakeDb()
  const { sample } = await newSample(fake)
  const it = fake.tables.items[0]
  assert.equal((await dispatch(fake, sample.id, [{ sampleItemId: it.id, quantity: 1 }])).code, 'WRONG_STAGE')
  const { sample: s2, items } = await requestOrderReady(fake, [item('Rug', 1)])
  const d = await dispatch(fake, s2.id, [{ sampleItemId: items[0].id, quantity: 1 }])
  await adv(fake, s2.id, 'DISPATCHED')
  assert.equal((await deliver(fake, s2.id, d.dispatchId, new Date(NOW.getTime() - 86400000))).code, 'INVALID', 'before dispatch date')
  assert.equal((await deliver(fake, s2.id, d.dispatchId, later(60))).code, 'INVALID', 'in the future')
  assert.ok((await deliver(fake, s2.id, d.dispatchId)).ok)
  assert.equal((await deliver(fake, s2.id, d.dispatchId)).code, 'ALREADY_DELIVERED')
  assert.ok((await E.enableSampleEvaluation({ sampleOrderId: s2.id, actor: 'a' }, { db: fake.db })).ok)
  assert.equal((await dispatch(fake, s2.id, [{ sampleItemId: items[0].id, quantity: 1 }])).code, 'EVALUATION_ENABLED')
})

// ── evaluation gate and submission ───────────────────────────────────────────
test('evaluation can be enabled ONLY when every quantity is dispatched, every dispatch is delivered, and the sample is Dispatched', async () => {
  const fake = makeFakeDb()
  const { sample, items } = await requestOrderReady(fake, [item('Rug A', 3), item('Rug B', 2)])
  const enable = () => E.enableSampleEvaluation({ sampleOrderId: sample.id, actor: 'admin' }, { db: fake.db, now: () => NOW })
  assert.equal((await enable()).code, 'WRONG_STAGE')
  const d1 = await dispatch(fake, sample.id, [{ sampleItemId: items[0].id, quantity: 3 }])
  await adv(fake, sample.id, 'DISPATCHED')
  let r = await enable(); assert.equal(r.code, 'NOT_READY'); assert.ok(r.reasons.some((x) => /quantity still to be dispatched/.test(x)), 'partial quantities block it')
  const d2 = await dispatch(fake, sample.id, [{ sampleItemId: items[1].id, quantity: 2 }])
  r = await enable(); assert.equal(r.code, 'NOT_READY'); assert.ok(r.reasons.some((x) => /not marked delivered/.test(x)), 'undelivered dispatches block it')
  await deliver(fake, sample.id, d1.dispatchId)
  assert.equal((await enable()).code, 'NOT_READY', 'one delivered, one not')
  await deliver(fake, sample.id, d2.dispatchId)
  assert.ok((await enable()).ok)
  assert.equal(row(fake, sample.id).currentStage, 'CLIENT_EVALUATION')
  assert.equal((await enable()).code, 'ALREADY_ENABLED')
})

test('pure readiness rule', () => {
  const r = C.evaluationReadiness
  assert.equal(r([], []).ready, false)
  assert.equal(r([{ quantityRequested: 2, quantityDispatched: 2 }], []).ready, false)
  assert.equal(r([{ quantityRequested: 2, quantityDispatched: 1 }], [{ actualDeliveryAt: new Date() }]).ready, false)
  assert.equal(r([{ quantityRequested: 2, quantityDispatched: 2 }], [{ actualDeliveryAt: null }]).ready, false)
  assert.equal(r([{ quantityRequested: 2, quantityDispatched: 2 }], [{ actualDeliveryAt: new Date() }, { actualDeliveryAt: new Date() }]).ready, true)
})

test('ready dispatch: enabling Client Review keeps the three stages; the review closes the order', async () => {
  const fake = makeFakeDb()
  const { sample, items } = await readyOrder(fake, [item('S1', 2)])
  const d = await dispatch(fake, sample.id, [{ sampleItemId: items[0].id, quantity: 2 }]); await doc(fake, sample.id, d.dispatchId)
  await adv(fake, sample.id, 'DISPATCHED'); await deliver(fake, sample.id, d.dispatchId)
  assert.ok((await E.enableSampleEvaluation({ sampleOrderId: sample.id, actor: 'a' }, { db: fake.db })).ok)
  assert.equal(row(fake, sample.id).currentStage, 'DISPATCHED', 'no fourth stage')
  assert.ok(fake.tables.stages.filter((s) => s.sampleOrderId === sample.id).length === 3)
  const sub = await E.submitSampleEvaluation({ sampleOrderId: sample.id, customerId: row(fake, sample.id).customerId, decision: 'APPROVED' }, { db: fake.db, now: () => later(12) })
  assert.ok(sub.ok); assert.equal(row(fake, sample.id).outcome, 'APPROVED'); assert.ok(row(fake, sample.id).closedAt)
})

async function evaluable(fake) {
  const { sample, items } = await requestOrderReady(fake, [item('Rug A', 1)])
  const d = await dispatch(fake, sample.id, [{ sampleItemId: items[0].id, quantity: 1 }])
  await adv(fake, sample.id, 'DISPATCHED'); await deliver(fake, sample.id, d.dispatchId)
  return sample
}
const submit = (fake, sample, over = {}) => E.submitSampleEvaluation({ sampleOrderId: sample.id, customerId: row(fake, sample.id).customerId, decision: 'APPROVED', ...over }, { db: fake.db, now: () => later(12) })

test('evaluation: only after the admin enabled it; only the owner; once; closes the sample', async () => {
  const fake = makeFakeDb()
  const sample = await evaluable(fake)
  assert.equal((await submit(fake, sample)).code, 'NOT_OPEN', 'delivered but not enabled')
  await E.enableSampleEvaluation({ sampleOrderId: sample.id, actor: 'a' }, { db: fake.db })
  assert.equal((await submit(fake, sample, { customerId: 'someone-else' })).code, 'NOT_FOUND', 'another customer cannot tell the sample exists')
  const ok = await submit(fake, sample, { decision: 'NOT_APPROVED', rating: 3, feedback: ' Colour is off ' })
  assert.ok(ok.ok)
  assert.equal(fake.tables.evaluations[0].feedback, 'Colour is off')
  assert.equal(row(fake, sample.id).outcome, 'NOT_APPROVED'); assert.ok(row(fake, sample.id).closedAt)
  assert.equal(fake.tables.stages.find((s) => s.sampleOrderId === sample.id && s.stage === 'CLIENT_EVALUATION').status, 'COMPLETE')
  assert.equal((await submit(fake, sample)).code, 'ALREADY_SUBMITTED')
  assert.equal(fake.tables.evaluations.length, 1)
  assert.equal(fake.tables.orders.length, 1, 'approval/rejection never creates any other order')
})

test('evaluation: rating and feedback optional; decision mandatory and only APPROVED / NOT_APPROVED', async () => {
  const fake = makeFakeDb()
  const sample = await evaluable(fake)
  await E.enableSampleEvaluation({ sampleOrderId: sample.id, actor: 'a' }, { db: fake.db })
  for (const bad of ['REVISION', 'REVISION_REQUESTED', 'REQUEST_REVISION', '', undefined, 'approved', null]) assert.equal((await submit(fake, sample, { decision: bad })).code, 'INVALID', String(bad))
  for (const rating of [0, 6, 2.5, '3']) assert.equal((await submit(fake, sample, { rating })).code, 'INVALID', String(rating))
  assert.equal((await submit(fake, sample, { feedback: 'x'.repeat(2001) })).code, 'INVALID')
  assert.equal(fake.tables.evaluations.length, 0)
  assert.ok((await submit(fake, sample, { rating: null, feedback: null })).ok)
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

test('simultaneous submissions create exactly one evaluation', async () => {
  const fake = makeFakeDb()
  const sample = await evaluable(fake)
  await E.enableSampleEvaluation({ sampleOrderId: sample.id, actor: 'a' }, { db: fake.db })
  const results = await Promise.all([1, 2, 3, 4].map(() => submit(fake, sample)))
  assert.equal(results.filter((r) => r.ok).length, 1)
  assert.equal(fake.tables.evaluations.length, 1)
})

test('items cannot change once evaluation is enabled; requested quantity cannot drop below what was dispatched', async () => {
  const fake = makeFakeDb()
  const { sample, items } = await requestOrderReady(fake, [item('Rug A', 4)])
  await dispatch(fake, sample.id, [{ sampleItemId: items[0].id, quantity: 3 }])
  assert.equal((await R.updateSampleItem({ sampleOrderId: sample.id, itemId: items[0].id, quantityRequested: 2 }, { db: fake.db })).code, 'INVALID')
  assert.ok((await R.updateSampleItem({ sampleOrderId: sample.id, itemId: items[0].id, quantityRequested: 3 }, { db: fake.db })).ok)
  assert.ok((await R.addSampleItem({ sampleOrderId: sample.id, item: item('Extra', 1), actor: 'a' }, { db: fake.db })).ok)
  fake.tables.orders[0].evaluationRequestedAt = NOW
  assert.equal((await R.addSampleItem({ sampleOrderId: sample.id, item: item('Late', 1), actor: 'a' }, { db: fake.db })).code, 'LOCKED')
})

// ── item-level progress and customer isolation ───────────────────────────────
test('item-level progress text', () => {
  const p = (requested, dispatched, delivered) => C.itemProgress({ requested, dispatched, delivered })
  assert.deepEqual([p(5, 0, 0).label, p(5, 0, 0).remaining], ['AWAITING_DISPATCH', 5])
  assert.deepEqual([p(5, 2, 0).label, p(5, 2, 0).text, p(5, 2, 0).remaining], ['PARTLY_DISPATCHED', '2 of 5 dispatched', 3])
  assert.equal(p(5, 5, 2).label, 'DISPATCHED'); assert.equal(p(5, 5, 2).text, 'All dispatched · 2 of 5 delivered')
  assert.equal(p(5, 5, 5).label, 'DELIVERED')
  assert.equal(p(2, 9, 9).remaining, 0, 'clamped')
})

test('customer view: owner only, three stages for ready dispatch, item-level progress, nothing internal, nothing unpublished', async () => {
  const fake = makeFakeDb()
  const { sample, items } = await readyOrder(fake, [item('Jute swatch', 4, 'JUTE'), item('Yarn card', 2, 'COLOUR_YARN')])
  fake.tables.orders[0].notes = 'INTERNAL-NOTE-XYZ'
  const media = fake.tables.media
  const customerId = row(fake, sample.id).customerId
  const view = () => V.getCustomerSampleView({ customerId, sampleNumber: sample.sampleNumber }, { db: fake.db })

  let v = await view()
  assert.deepEqual(v.stages.map((s) => s.label), ['Samples Being Sent', 'Ready to Dispatch', 'Dispatched'])
  assert.equal(v.reviewTitle, 'Client Review'); assert.equal(v.canReview, false)
  assert.ok(v.items.every((i) => i.photos.length === 0), 'photographs are private until the admin publishes them')
  assert.deepEqual(v.dispatches, [])
  assert.equal(await V.getCustomerSampleView({ customerId: 'other-customer', sampleNumber: sample.sampleNumber }, { db: fake.db }), null)

  await R.setSampleMediaPublished({ sampleOrderId: sample.id, mediaId: media[0].id, published: true, actor: 'a' }, { db: fake.db })
  v = await view(); assert.equal(v.items[0].photos.length, 1); assert.equal(v.items[1].photos.length, 0)

  const d1 = await dispatch(fake, sample.id, [{ sampleItemId: items[0].id, quantity: 3 }])
  const slip = await doc(fake, sample.id, d1.dispatchId)
  await dispatch(fake, sample.id, [{ sampleItemId: items[1].id, quantity: 2 }]).catch(() => {})
  v = await view(); assert.deepEqual(v.dispatches, [], 'courier details are hidden until the sample is Dispatched')
  assert.equal(v.items[0].progressLabel, 'AWAITING_DISPATCH', 'unannounced dispatches do not count yet')
  const d2 = fake.tables.dispatches[1]; if (d2) await doc(fake, sample.id, d2.id)
  await adv(fake, sample.id, 'DISPATCHED')
  v = await view()
  assert.equal(v.dispatches[0].reference, `${sample.sampleNumber}-D01`); assert.equal(v.dispatches[0].courierName, 'DHL')
  assert.deepEqual(v.dispatches[0].documents, [], 'the courier receipt is private until published')
  await R.setSampleMediaPublished({ sampleOrderId: sample.id, mediaId: slip.mediaId, published: true, actor: 'a' }, { db: fake.db })
  v = await view(); assert.equal(v.dispatches[0].documents.length, 1)
  assert.equal(v.items[0].quantityDispatched, 3); assert.equal(v.items[0].quantityRemaining, 1); assert.equal(v.items[0].progressLabel, 'PARTLY_DISPATCHED')

  const json = JSON.stringify(v)
  for (const secret of ['INTERNAL-NOTE-XYZ', 'blobPath', 'crafttrack/sample-orders', 'recordedBy', 'uploadedBy', 'publishedBy', 'lastDispatchNumber', 'checkedBy', 'qualityChecks', 'events', 'notifications', 'a@', 'admin@']) assert.ok(!json.includes(secret), secret)
  assert.ok(!('id' in v) && !('notes' in v), 'no internal ids or notes at the top level')
})

test('customer view for a six-stage order: published updates only, no quality-check data, six stages', async () => {
  const fake = makeFakeDb()
  const { sample } = await requestOrderReady(fake)
  await R.recordQualityCheck({ sampleOrderId: sample.id, result: 'PASS', notes: 'QC-SECRET', actor: 'qc-admin@x' }, { db: fake.db }).catch(() => {})
  const draft = await R.createSampleUpdate({ sampleOrderId: sample.id, title: 'DRAFT-ONLY', body: 'draft' }, { db: fake.db })
  const pub = await R.createSampleUpdate({ sampleOrderId: sample.id, title: 'Published one', body: 'hello' }, { db: fake.db })
  await R.registerSampleMedia({ sampleOrderId: sample.id, target: { kind: 'UPDATE_PHOTO', updateId: pub.updateId }, blobPath: 'p/1.jpg', actor: 'a' }, { db: fake.db })
  await R.publishSampleUpdate({ sampleOrderId: sample.id, updateId: pub.updateId, actor: 'a' }, { db: fake.db })
  const v = await V.getCustomerSampleView({ customerId: row(fake, sample.id).customerId, sampleNumber: sample.sampleNumber }, { db: fake.db })
  assert.equal(v.stages.length, 6); assert.deepEqual(v.updates.map((u) => u.title), ['Published one']); assert.equal(v.updates[0].photos.length, 1)
  for (const secret of ['DRAFT-ONLY', 'QC-SECRET', 'qc-admin']) assert.ok(!JSON.stringify(v).includes(secret), secret)
  assert.ok(draft.ok)
})

test('customer media access: only published files of your own samples, courier receipts only once Dispatched', async () => {
  const fake = makeFakeDb()
  const { sample, items } = await readyOrder(fake, [item('S1', 1)])
  const customerId = row(fake, sample.id).customerId
  const access = (mediaId, cid = customerId) => V.getCustomerVisibleSampleMediaPath({ customerId: cid, mediaId }, { db: fake.db })
  const photoRow = fake.tables.media[0]
  assert.equal(await access(photoRow.id), null, 'unpublished')
  await R.setSampleMediaPublished({ sampleOrderId: sample.id, mediaId: photoRow.id, published: true, actor: 'a' }, { db: fake.db })
  assert.equal(await access(photoRow.id), photoRow.blobPath)
  assert.equal(await access(photoRow.id, 'another-customer'), null, 'someone else')
  const d = await dispatch(fake, sample.id, [{ sampleItemId: items[0].id, quantity: 1 }])
  const slip = await doc(fake, sample.id, d.dispatchId)
  await R.setSampleMediaPublished({ sampleOrderId: sample.id, mediaId: slip.mediaId, published: true, actor: 'a' }, { db: fake.db })
  assert.notEqual((await access(slip.mediaId)), undefined)
  assert.equal(await access(slip.mediaId), null, 'published receipt stays hidden until the sample is Dispatched')
  await adv(fake, sample.id, 'DISPATCHED')
  assert.ok(await access(slip.mediaId))
  await R.setSampleMediaPublished({ sampleOrderId: sample.id, mediaId: slip.mediaId, published: false, actor: 'a' }, { db: fake.db })
  assert.equal(await access(slip.mediaId), null, 'unpublishing hides it again')
})

test('media can only be attached to a parent of the SAME sample order', async () => {
  const fake = makeFakeDb()
  const a = await newSample(fake, { workflow: 'READY_DISPATCH' }); const b = await newSample(fake, { workflow: 'READY_DISPATCH' })
  const bItem = fake.tables.items.find((i) => i.sampleOrderId === b.sample.id)
  assert.equal((await photo(fake, a.sample.id, bItem.id)).code, 'NOT_FOUND')
  assert.equal((await doc(fake, a.sample.id, 'nope')).code, 'NOT_FOUND')
  assert.equal(fake.tables.media.length, 0)
})

// ── notifications ────────────────────────────────────────────────────────────
test('logged sample email: duplicates are suppressed; failures are recorded and retryable; per-dispatch keys deliver once each', async () => {
  const fake = makeFakeDb()
  const { sample } = await newSample(fake)
  let sends = 0, failNext = true
  const input = (key = 'sample-dispatched:d1') => ({ sampleOrderId: sample.id, type: 'DISPATCHED', recipientEmail: 'c@x', idempotencyKey: key, subject: 's', send: async () => { sends++; if (failNext) throw new Error('CraftTrack email provider returned HTTP 401') } })
  assert.equal(await NT.sendLoggedSampleEmail(input(), { db: fake.db }), 'FAILED')
  assert.match(fake.tables.notifications[0].errorMessage, /401/)
  failNext = false
  assert.equal(await NT.sendLoggedSampleEmail(input(), { db: fake.db }), 'SENT')
  assert.equal(await NT.sendLoggedSampleEmail(input(), { db: fake.db }), 'SKIPPED')
  assert.equal(await NT.sendLoggedSampleEmail(input('sample-dispatched:d2'), { db: fake.db }), 'SENT', 'a second dispatch is its own email')
  assert.equal(fake.tables.notifications.length, 2); assert.equal(sends, 3)
})

test('manual welcome resend endpoint is admin-gated and reuses the existing sample welcome sender', () => {
  const route = readFileSync(resolve(ROOT, 'app/api/admin/crafttrack/samples/[sampleId]/welcome/route.ts'), 'utf8')
  assert.match(route, /await adminGate\(\)/)
  assert.match(route, /notifySampleWelcome\(\{ sampleOrderId: sampleId, resend: true \}\)/)
})

test('stage-change email type is represented in Prisma and has an additive enum migration', () => {
  const schema = readFileSync(resolve(ROOT, 'prisma/schema.prisma'), 'utf8')
  const migration = readFileSync(resolve(ROOT, 'prisma/migrations/20261213100000_crafttrack_sample_stage_changed_notification/migration.sql'), 'utf8')
  const enumBlock = /enum SampleNotificationType \{([\s\S]*?)\}/.exec(schema)
  assert.ok(enumBlock, 'SampleNotificationType exists')
  assert.match(enumBlock[1], /STAGE_CHANGED/)
  assert.match(migration, /ALTER TYPE "SampleNotificationType" ADD VALUE IF NOT EXISTS 'STAGE_CHANGED'/)
})

test('simultaneous identical sends deliver exactly once', async () => {
  const fake = makeFakeDb(); const { sample } = await newSample(fake); let sends = 0
  const run = () => NT.sendLoggedSampleEmail({ sampleOrderId: sample.id, type: 'EVALUATION_REQUESTED', recipientEmail: 'c@x', idempotencyKey: 'dup', subject: 's', send: async () => { sends++ } }, { db: fake.db })
  await Promise.all([run(), run(), run()])
  assert.equal(sends, 1)
})

test('customer receives one logged email for each successful sample stage transition', async () => {
  const fake = makeFakeDb()
  const { sample } = await newSample(fake)
  const previousFetch = globalThis.fetch
  const previousKey = process.env.RESEND_API_KEY
  const previousBase = process.env.CRAFTTRACK_BASE_URL
  const requests = []
  process.env.RESEND_API_KEY = 're_fake_test_key'
  process.env.CRAFTTRACK_BASE_URL = 'https://preview.example.test'
  globalThis.fetch = async (_url, init) => {
    requests.push(JSON.parse(init.body))
    return new Response(JSON.stringify({ id: 'email-test' }), { status: 200 })
  }
  try {
    assert.equal(await NT.notifySampleStageChanged({ sampleOrderId: sample.id, toStage: 'PREPARATION' }, { db: fake.db }), 'SENT')
    assert.equal(await NT.notifySampleStageChanged({ sampleOrderId: sample.id, toStage: 'PREPARATION' }, { db: fake.db }), 'SKIPPED')
    assert.equal(fake.tables.notifications.length, 1)
    assert.equal(fake.tables.notifications[0].type, 'STAGE_CHANGED')
    assert.equal(fake.tables.notifications[0].status, 'SENT')
    assert.match(requests[0].subject, /PREPARATION|Preparation/i)
  } finally {
    globalThis.fetch = previousFetch
    if (previousKey === undefined) delete process.env.RESEND_API_KEY; else process.env.RESEND_API_KEY = previousKey
    if (previousBase === undefined) delete process.env.CRAFTTRACK_BASE_URL; else process.env.CRAFTTRACK_BASE_URL = previousBase
  }
})

// ── flag, wording, separation and security source guards ─────────────────────
test('the feature flag is off unless exactly "true"', () => {
  for (const v of [undefined, '', 'false', '1', 'TRUE', 'yes']) assert.equal(F.isSamplesEnabled({ CRAFTTRACK_SAMPLES_ENABLED: v }), false, String(v))
  assert.equal(F.isSamplesEnabled({ CRAFTTRACK_SAMPLES_ENABLED: 'true' }), true)
  assert.equal(F.isSamplesEnabled({}), false)
})

function walk(dir, out = []) {
  if (!existsSync(dir)) return out
  for (const name of readdirSync(dir)) { const p = resolve(dir, name); statSync(p).isDirectory() ? walk(p, out) : out.push(p) }
  return out
}
const ROUTE_DIRS = ['app/api/admin/crafttrack/samples', 'app/api/crafttrack/samples', 'app/api/crafttrack/sample-media']
const PAGE_DIRS = ['app/admin/crafttrack/(dashboard)/samples', 'app/crafttrack/dashboard/samples']
const sampleFiles = () => [...walk(resolve(ROOT, 'lib/crafttrack/samples')), resolve(ROOT, 'lib/crafttrack/validation/sample.ts'), ...walk(resolve(ROOT, 'components/crafttrack/samples')), ...[...ROUTE_DIRS, ...PAGE_DIRS].flatMap((d) => walk(resolve(ROOT, d)))]
const MIGRATION = resolve(ROOT, 'prisma/migrations/20261212120000_crafttrack_sample_tracking/migration.sql')

test('no revision / re-work option exists anywhere in sample code, UI, schema or migration', () => {
  const schema = readFileSync(resolve(ROOT, 'prisma/schema.prisma'), 'utf8')
  const block = schema.slice(schema.indexOf('// Sample Tracking'))
  const re = /revis|re-?work|resubmi|request[-_ ]?change|send[-_ ]?back/i
  const strip = (t) => t.split('\n').filter((l) => !/^\s*(\/\/|\/\*|\*|--)/.test(l) && !/no revision|NO revision|never.*revision|there is no revision|"revision"|'revision'/i.test(l)).join('\n')
  for (const f of [...sampleFiles(), MIGRATION]) assert.ok(!re.test(strip(readFileSync(f, 'utf8'))), `${f} mentions revision / re-work`)
  assert.ok(!re.test(strip(block)), 'schema models')
})

test('no manufacturing / inventory / batch / production-planning concepts in the sample module', () => {
  const re = /manufactur|inventory|\bbatch(es)?\b|stock level|bill of materials|production plan|work order|\bSKU\b/i
  const strip = (t) => t.split('\n').filter((l) => !/^\s*(\/\/|\/\*|\*|--)/.test(l)).join('\n')
  for (const f of [...sampleFiles(), MIGRATION]) assert.ok(!re.test(strip(readFileSync(f, 'utf8'))), `${f}`)
})

test('sample and dispatch numbers are built in exactly one place', () => {
  for (const f of sampleFiles()) {
    if (f.endsWith('constants.ts') || f.endsWith('sample-number.ts')) continue
    assert.ok(!/TGI-SMP|\bSMP-|-D\$\{|'-D'/.test(readFileSync(f, 'utf8').replace(/^\s*(\/\/|\*|\/\*).*$/gm, '')), `${f} hand-builds a number`)
  }
})

test('sample code never writes production-tracking tables', () => {
  const forbidden = /\.(order|journey|journeyStage|journeyMedia|stageEvent|productionUpdate|productionUpdateMedia|notification|journeyTemplate|templateStage)\.(create|update|updateMany|upsert|delete|deleteMany|createMany)\b/
  for (const f of sampleFiles()) assert.ok(!forbidden.test(readFileSync(f, 'utf8')), `${f}`)
})

test('every sample API route is gated: flag first, then admin / account-scope customer session', () => {
  const routes = ROUTE_DIRS.flatMap((d) => walk(resolve(ROOT, d))).filter((f) => f.endsWith('route.ts'))
  assert.ok(routes.length >= 16, `found ${routes.length} routes`)
  for (const f of routes) {
    const src = readFileSync(f, 'utf8')
    const handlers = [...src.matchAll(/export async function (GET|POST|PATCH|PUT|DELETE)\b/g)].length
    const gates = [...src.matchAll(/await (adminGate|customerGate)\(\)/g)].length
    assert.equal(gates, handlers, `${f}: every handler must start with a gate`)
  }
  const helpers = readFileSync(resolve(ROOT, 'lib/crafttrack/samples/route-helpers.ts'), 'utf8')
  assert.match(helpers, /isSamplesEnabled\(\)\) return \{ ok: false, response: samplesDisabledResponse\(\) \}[\s\S]*requireAdminSession/)
  assert.match(helpers, /scope !== 'account'/, 'order-scope customer sessions never reach samples')
})

test('every sample page is flag-gated and customer pages require an account-scope session', () => {
  for (const f of PAGE_DIRS.flatMap((d) => walk(resolve(ROOT, d))).filter((p) => p.endsWith('page.tsx'))) {
    const src = readFileSync(f, 'utf8')
    assert.match(src, /requireSamplesEnabledOrNotFound\(\)/, f)
    if (f.includes('crafttrack/dashboard/samples')) assert.match(src, /session\.scope !== 'account'\) redirect\(accessUrlWithNext\(/, `${f}: an order-number session is sent to the account login (with the way back), never shown samples`)
  }
})

test('customer-facing queries never select internal tables or fields', () => {
  const src = readFileSync(resolve(ROOT, 'lib/crafttrack/samples/sample-view.ts'), 'utf8').replace(/^\s*(\/\/|\*|\/\*).*$/gm, '')
  for (const forbidden of ['qualityChecks', 'events:', 'notifications', 'recordedBy', 'uploadedBy', 'publishedBy: true', 'notes: true', 'lastDispatchNumber', 'checkedBy']) assert.ok(!src.includes(forbidden), forbidden)
  assert.match(src, /customerId/)
})

test('the migration is additive and hardened: 12 tables, 10 enums, only new sample objects, RLS on, no public grants', () => {
  const sql = readFileSync(MIGRATION, 'utf8').replace(/--.*$/gm, '')
  assert.ok(!/\b(DROP|TRUNCATE|DELETE\s+FROM|INSERT\s+INTO|UPDATE\s+"|ALTER\s+TYPE|ADD\s+COLUMN|GRANT)\b/i.test(sql))
  for (const m of sql.matchAll(/ALTER TABLE "([a-z_]+)"/g)) assert.match(m[1], /^crafttrack_sample_/, `ALTER on a non-sample table: ${m[1]}`)
  const created = [...sql.matchAll(/CREATE TABLE "(crafttrack_sample_[a-z_]+)"/g)].map((m) => m[1]).sort()
  assert.equal(created.length, 12)
  assert.equal([...sql.matchAll(/CREATE TYPE/g)].length, 10)
  const rls = [...sql.matchAll(/ALTER TABLE "(crafttrack_sample_[a-z_]+)" ENABLE ROW LEVEL SECURITY/g)].map((m) => m[1]).sort()
  assert.deepEqual(rls, created)
  const schemaTables = [...readFileSync(resolve(ROOT, 'prisma/schema.prisma'), 'utf8').matchAll(/@@map\("(crafttrack_sample_[a-z_]+)"\)/g)].map((m) => m[1]).sort()
  assert.deepEqual(schemaTables, created)
  const revokes = sql.match(/REVOKE ALL ON TABLE[\s\S]*?FROM (PUBLIC|anon|authenticated);/g) ?? []
  assert.equal(revokes.length, 3)
  for (const block of revokes) for (const t of created) assert.ok(block.includes(`"${t}"`), t)
  assert.ok(!/FORCE ROW LEVEL SECURITY|CREATE POLICY/i.test(sql))
  assert.match(sql, /ON DELETE RESTRICT/); assert.match(sql, /"crafttrack_sample_orders_customerId_fkey" FOREIGN KEY \("customerId"\) REFERENCES "crafttrack_customers"\("id"\) ON DELETE RESTRICT/)
  assert.match(sql, /CREATE UNIQUE INDEX "crafttrack_sample_orders_sampleNumber_key"/); assert.match(sql, /CREATE UNIQUE INDEX "crafttrack_sample_dispatches_reference_key"/)
  assert.match(sql, /"quantityDispatched" <= "quantityRequested"/)
  const verify = readFileSync(resolve(ROOT, 'prisma/manual/crafttrack-sample-tracking-verify.sql'), 'utf8')
  for (const t of created) assert.ok(verify.includes(`'${t}'`), `${t} in verify script`)
})

test('the guarded dispatch statement enforces requested - dispatched >= n in its WHERE clause', () => {
  assert.match(D.GUARDED_DISPATCH_QUANTITY_SQL, /^UPDATE "crafttrack_sample_items" SET "quantityDispatched" = "quantityDispatched" \+ \$1/)
  assert.match(D.GUARDED_DISPATCH_QUANTITY_SQL, /WHERE "id" = \$2 AND "sampleOrderId" = \$3 AND "quantityDispatched" \+ \$1 <= "quantityRequested"$/)
})

// ── database-integrity revision (order isolation, stage workflow, notification timestamp) ──
test('notification sentAt is recorded only on success: null while PENDING and after FAILED', async () => {
  const fake = makeFakeDb(); const { sample } = await newSample(fake)
  let seenWhilePending, failNext = true
  const input = () => ({ sampleOrderId: sample.id, type: 'DISPATCHED', recipientEmail: 'c@x', idempotencyKey: 'k1', subject: 's', send: async () => {
    seenWhilePending = { ...fake.tables.notifications[0] }
    if (failNext) throw new Error('provider 401')
  } })
  assert.equal(await NT.sendLoggedSampleEmail(input(), { db: fake.db }), 'FAILED')
  assert.equal(seenWhilePending.status, 'PENDING'); assert.equal(seenWhilePending.sentAt, null, 'no success timestamp while sending')
  assert.equal(fake.tables.notifications[0].status, 'FAILED'); assert.equal(fake.tables.notifications[0].sentAt, null, 'no success timestamp after failure')
  assert.ok(fake.tables.notifications[0].attemptedAt instanceof Date, 'the attempt is still timestamped')
  failNext = false
  assert.equal(await NT.sendLoggedSampleEmail(input(), { db: fake.db }), 'SENT')
  assert.equal(fake.tables.notifications[0].status, 'SENT'); assert.ok(fake.tables.notifications[0].sentAt instanceof Date)
})

test('a PENDING notification is taken over by lease on attemptedAt (not sentAt)', async () => {
  const fake = makeFakeDb(); const { sample } = await newSample(fake); let sends = 0
  const input = { sampleOrderId: sample.id, type: 'DISPATCHED', recipientEmail: 'c@x', idempotencyKey: 'lease', subject: 's', send: async () => { sends++ } }
  fake.tables.notifications.push({ id: 'n', sampleOrderId: sample.id, updateId: null, type: 'DISPATCHED', recipientEmail: 'c@x', subject: 's', idempotencyKey: 'lease', status: 'PENDING', errorMessage: null, sentAt: null, attemptedAt: new Date() })
  assert.equal(await NT.sendLoggedSampleEmail(input, { db: fake.db }), 'SKIPPED', 'fresh lease is respected')
  fake.tables.notifications[0].attemptedAt = new Date(Date.now() - 3600_000)
  assert.equal(await NT.sendLoggedSampleEmail(input, { db: fake.db }), 'SENT', 'expired lease is taken over')
  assert.equal(sends, 1)
})

test('stage rows carry the order workflow; dispatch lines carry the order id', async () => {
  const fake = makeFakeDb()
  const a = await newSample(fake); const b = await newSample(fake, { workflow: 'READY_DISPATCH' })
  for (const [o, wf] of [[a, 'CUSTOMER_REQUEST'], [b, 'READY_DISPATCH']]) {
    const rows = fake.tables.stages.filter((s) => s.sampleOrderId === o.sample.id)
    assert.ok(rows.length > 0 && rows.every((s) => s.workflow === wf), wf)
  }
  const { sample, items } = await requestOrderReady(fake)
  await dispatch(fake, sample.id, [{ sampleItemId: items[0].id, quantity: 1 }, { sampleItemId: items[1].id, quantity: 1 }])
  assert.ok(fake.tables.dispatchItems.length === 2 && fake.tables.dispatchItems.every((l) => l.sampleOrderId === sample.id))
})

test('migration encodes order isolation, stage-workflow integrity and the notification rule', () => {
  const sql = readFileSync(MIGRATION, 'utf8').replace(/--.*$/gm, '')
  const fk = (name) => { const m = new RegExp(`ADD CONSTRAINT "${name}" (FOREIGN KEY[^;]+);`).exec(sql); assert.ok(m, name); return m[1].replace(/\s+/g, ' ') }
  assert.match(fk('crafttrack_sample_dispatch_items_dispatchId_fkey'), /^FOREIGN KEY \("dispatchId","sampleOrderId"\) REFERENCES "crafttrack_sample_dispatches"\("id","sampleOrderId"\)/)
  assert.match(fk('crafttrack_sample_dispatch_items_sampleItemId_fkey'), /^FOREIGN KEY \("sampleItemId","sampleOrderId"\) REFERENCES "crafttrack_sample_items"\("id","sampleOrderId"\) ON DELETE RESTRICT/)
  assert.match(fk('crafttrack_sample_media_updateId_fkey'), /^FOREIGN KEY \("updateId","sampleOrderId"\) REFERENCES "crafttrack_sample_updates"\("id","sampleOrderId"\)/)
  assert.match(fk('crafttrack_sample_media_sampleItemId_fkey'), /^FOREIGN KEY \("sampleItemId","sampleOrderId"\) REFERENCES "crafttrack_sample_items"\("id","sampleOrderId"\)/)
  assert.match(fk('crafttrack_sample_media_dispatchId_fkey'), /^FOREIGN KEY \("dispatchId","sampleOrderId"\) REFERENCES "crafttrack_sample_dispatches"\("id","sampleOrderId"\)/)
  assert.match(fk('crafttrack_sample_stages_sampleOrderId_fkey'), /^FOREIGN KEY \("sampleOrderId","workflow"\) REFERENCES "crafttrack_sample_orders"\("id","workflow"\)/)
  for (const t of ['items', 'updates', 'dispatches']) assert.match(sql, new RegExp(`CREATE UNIQUE INDEX "crafttrack_sample_${t}_id_sampleOrderId_key" ON "crafttrack_sample_${t}"\\("id","sampleOrderId"\\)`))
  assert.match(sql, /"crafttrack_sample_stages_workflow_stage_check"/)
  const us = /"crafttrack_sample_updates_stage_check" CHECK \("stage" IN \(([^)]*)\)\)/.exec(sql); assert.ok(us, 'updates stage check')
  assert.deepEqual(us[1].split(',').map((x) => x.trim().replace(/'/g, '')), ['ORDER_RECEIVED', 'PREPARATION', 'QUALITY_CHECK', 'READY_FOR_DISPATCH', 'DISPATCHED', 'CLIENT_EVALUATION'])
  assert.match(sql, /"sentAt" TIMESTAMP\(3\),/); assert.ok(!/"sentAt" TIMESTAMP\(3\) NOT NULL/.test(sql))
  assert.match(sql, /CHECK \(\("status" = 'SENT'\) = \("sentAt" IS NOT NULL\)\)/)
  // still additive and still touches only new sample objects
  assert.ok(!/\b(DROP|TRUNCATE|DELETE\s+FROM|INSERT\s+INTO|ADD\s+COLUMN|GRANT)\b/i.test(sql))
  for (const m of sql.matchAll(/ALTER TABLE "([a-z_]+)"/g)) assert.match(m[1], /^crafttrack_sample_/)
})

// ── full-lifecycle regressions: both workflows persist ONLY stage values their database CHECKs accept ──────────
// Mirrors the migration's constraints: orders_stage_workflow_check, stages_workflow_stage_check, updates_stage_check.
const SIX = ['ORDER_RECEIVED', 'PREPARATION', 'QUALITY_CHECK', 'READY_FOR_DISPATCH', 'DISPATCHED', 'CLIENT_EVALUATION']
const THREE = ['SAMPLES_BEING_SENT', 'READY_TO_DISPATCH', 'DISPATCHED']
const allowedFor = (wf) => (wf === 'READY_DISPATCH' ? THREE : SIX)
function assertPersistedStagesValid(fake, sampleId, where) {
  const o = row(fake, sampleId)
  assert.ok(allowedFor(o.workflow).includes(o.currentStage), `${where}: order stage ${o.currentStage} not allowed for ${o.workflow}`)
  for (const s of fake.tables.stages.filter((x) => x.sampleOrderId === sampleId)) {
    assert.equal(s.workflow, o.workflow, `${where}: stage row workflow`)
    assert.ok(allowedFor(o.workflow).includes(s.stage), `${where}: stage row ${s.stage}`)
  }
  for (const u of fake.tables.updates.filter((x) => x.sampleOrderId === sampleId)) assert.ok(SIX.includes(u.stage), `${where}: update stage ${u.stage} violates updates_stage_check`)
  if (o.workflow === 'READY_DISPATCH') assert.equal(fake.tables.updates.filter((x) => x.sampleOrderId === sampleId).length, 0, `${where}: Ready Sample Dispatch must never write progress updates`)
}
const viewOf = (fake, sample) => V.getCustomerSampleView({ customerId: row(fake, sample.id).customerId, sampleNumber: sample.sampleNumber }, { db: fake.db })

test('REGRESSION Ready Sample Dispatch: all three stages are saved and displayed, review is a separate non-stage action, nothing violates the DB CHECKs', async () => {
  const fake = makeFakeDb()
  const { sample } = await newSample(fake, { workflow: 'READY_DISPATCH', items: [item('Jute swatch', 4, 'JUTE'), item('Yarn card', 3, 'COLOUR_YARN'), item('Material', 1, 'MATERIAL')] })
  const its = fake.tables.items.filter((i) => i.sampleOrderId === sample.id)
  assertPersistedStagesValid(fake, sample.id, 'created')
  let v = await viewOf(fake, sample)
  assert.deepEqual(v.stages.map((s) => s.key), THREE); assert.equal(v.currentStage, 'SAMPLES_BEING_SENT')

  for (const i of its) await photo(fake, sample.id, i.id)
  assert.ok((await adv(fake, sample.id, 'READY_TO_DISPATCH')).ok); assertPersistedStagesValid(fake, sample.id, 'ready-to-dispatch')
  v = await viewOf(fake, sample); assert.equal(v.currentStage, 'READY_TO_DISPATCH'); assert.equal(v.currentStageLabel, 'Ready to Dispatch')
  assert.deepEqual(v.stages.map((s) => s.status), ['COMPLETE', 'IN_PROGRESS', 'PENDING'])

  // review / progress updates are not available as formal stages of this workflow
  assert.equal((await adv(fake, sample.id, 'CLIENT_EVALUATION')).code, 'INVALID_TARGET')
  assert.equal((await E.enableSampleEvaluation({ sampleOrderId: sample.id, actor: 'a' }, { db: fake.db })).code, 'WRONG_STAGE')
  assert.equal((await R.createSampleUpdate({ sampleOrderId: sample.id, title: 't', body: 'b' }, { db: fake.db })).code, 'WRONG_WORKFLOW')

  // two partial dispatches, each with a courier receipt
  const d1 = await dispatch(fake, sample.id, [{ sampleItemId: its[0].id, quantity: 4 }, { sampleItemId: its[1].id, quantity: 1 }])
  const d2 = await dispatch(fake, sample.id, [{ sampleItemId: its[1].id, quantity: 2 }, { sampleItemId: its[2].id, quantity: 1 }], { trackingNumber: 'AWB2' })
  assert.ok(d1.ok && d2.ok)
  await doc(fake, sample.id, d1.dispatchId); await doc(fake, sample.id, d2.dispatchId)
  assert.ok((await adv(fake, sample.id, 'DISPATCHED')).ok); assertPersistedStagesValid(fake, sample.id, 'dispatched')
  v = await viewOf(fake, sample)
  assert.equal(v.currentStage, 'DISPATCHED'); assert.deepEqual(v.stages.map((s) => s.status), ['COMPLETE', 'COMPLETE', 'IN_PROGRESS'])
  assert.deepEqual(v.dispatches.map((d) => d.reference), [`${sample.sampleNumber}-D01`, `${sample.sampleNumber}-D02`])
  assert.equal(v.canReview, false)

  // review needs ALL dispatches delivered AND the admin to enable it
  assert.equal((await E.enableSampleEvaluation({ sampleOrderId: sample.id, actor: 'a' }, { db: fake.db })).code, 'NOT_READY')
  assert.ok((await deliver(fake, sample.id, d1.dispatchId)).ok)
  assert.equal((await E.enableSampleEvaluation({ sampleOrderId: sample.id, actor: 'a' }, { db: fake.db })).code, 'NOT_READY', 'one dispatch still undelivered')
  assert.equal((await submit(fake, sample)).code, 'NOT_OPEN', 'customer cannot review before the admin enables it')
  assert.ok((await deliver(fake, sample.id, d2.dispatchId)).ok)
  assert.ok((await E.enableSampleEvaluation({ sampleOrderId: sample.id, actor: 'a' }, { db: fake.db })).ok)
  assertPersistedStagesValid(fake, sample.id, 'review-enabled')
  assert.equal(row(fake, sample.id).currentStage, 'DISPATCHED', 'Client Review does not move the order to another stage')
  v = await viewOf(fake, sample); assert.equal(v.canReview, true); assert.equal(v.stages.length, 3); assert.equal(v.reviewTitle, 'Client Review')

  assert.ok((await submit(fake, sample, { decision: 'NOT_APPROVED', rating: 2, feedback: 'Colour is off' })).ok)
  assertPersistedStagesValid(fake, sample.id, 'review-submitted')
  assert.equal((await submit(fake, sample)).code, 'ALREADY_SUBMITTED')
  v = await viewOf(fake, sample); assert.equal(v.closed, true); assert.equal(v.evaluation.decision, 'NOT_APPROVED')
  assert.deepEqual(v.stages.map((s) => s.status), ['COMPLETE', 'COMPLETE', 'COMPLETE'])
})

test('REGRESSION Customer Sample Request: six stages, progress updates carry only the six allowed stages, Client Evaluation follows a separate enable action', async () => {
  const fake = makeFakeDb()
  const { sample, items } = await requestOrderReady(fake, [item('Rug A', 5), item('Rug B', 2)])
  const stageSeen = new Set()
  const checkpoint = async (label) => {
    assertPersistedStagesValid(fake, sample.id, label)
    const u = await R.createSampleUpdate({ sampleOrderId: sample.id, title: `Update at ${label}`, body: 'progress' }, { db: fake.db }); assert.ok(u.ok)
    await R.publishSampleUpdate({ sampleOrderId: sample.id, updateId: u.updateId, actor: 'a' }, { db: fake.db })
    stageSeen.add(row(fake, sample.id).currentStage)
  }
  await checkpoint('ready-for-dispatch')
  const d1 = await dispatch(fake, sample.id, [{ sampleItemId: items[0].id, quantity: 3 }])
  assert.ok((await adv(fake, sample.id, 'DISPATCHED')).ok); await checkpoint('dispatched')
  const d2 = await dispatch(fake, sample.id, [{ sampleItemId: items[0].id, quantity: 2 }, { sampleItemId: items[1].id, quantity: 2 }])
  assert.equal((await dispatch(fake, sample.id, [{ sampleItemId: items[0].id, quantity: 1 }])).code, 'QUANTITY_EXCEEDED', 'never more than requested')
  assert.equal((await E.enableSampleEvaluation({ sampleOrderId: sample.id, actor: 'a' }, { db: fake.db })).code, 'NOT_READY')
  await deliver(fake, sample.id, d1.dispatchId); await deliver(fake, sample.id, d2.dispatchId)
  assert.ok((await E.enableSampleEvaluation({ sampleOrderId: sample.id, actor: 'a' }, { db: fake.db })).ok)
  assert.equal(row(fake, sample.id).currentStage, 'CLIENT_EVALUATION'); await checkpoint('client-evaluation')
  assert.ok(stageSeen.has('DISPATCHED') && stageSeen.has('CLIENT_EVALUATION'))
  const v = await viewOf(fake, sample)
  assert.deepEqual(v.stages.map((s) => s.key), SIX); assert.equal(v.updates.length, 3); assert.ok(v.canReview)
  assert.ok((await submit(fake, sample, { decision: 'APPROVED' })).ok)
  assertPersistedStagesValid(fake, sample.id, 'submitted')
  assert.ok(!SIX.concat(THREE).some((k) => /REVIS|REWORK|REDO/i.test(k)) && JSON.stringify(C.SAMPLE_DECISIONS) === '["APPROVED","NOT_APPROVED"]', 'no revision option')
})

// ── courier receipt / AWB slip is OPTIONAL in BOTH workflows ───────────────────
for (const workflow of ['CUSTOMER_REQUEST', 'READY_DISPATCH']) {
  const setup = async (fake, qty = 2) => {
    if (workflow === 'READY_DISPATCH') { const r = await readyOrder(fake, [item('S1', qty)]); return r }
    return requestOrderReady(fake, [item('Rug', qty)])
  }
  const receipts = (fake) => fake.tables.media.filter((m) => m.kind === 'COURIER_DOCUMENT')

  test(`${workflow}: Dispatched with NO receipt; the dispatch keeps courier, AWB, dates unchanged`, async () => {
    const fake = makeFakeDb()
    const { sample, items } = await setup(fake)
    const d = await dispatch(fake, sample.id, [{ sampleItemId: items[0].id, quantity: 2 }], { courierName: 'FedEx', trackingNumber: 'AWB-77', trackingUrl: 'https://t.example/77' })
    assert.ok(d.ok); assert.equal(receipts(fake).length, 0)
    const r = await adv(fake, sample.id, 'DISPATCHED')
    assert.ok(r.ok, 'no receipt, no block'); assert.notEqual(r.code, 'COURIER_DOCUMENT_REQUIRED')
    assert.equal(row(fake, sample.id).currentStage, 'DISPATCHED')
    const dr = fake.tables.dispatches[0]
    assert.equal(dr.courierName, 'FedEx'); assert.equal(dr.trackingNumber, 'AWB-77'); assert.equal(dr.trackingUrl, 'https://t.example/77'); assert.equal(+dr.dispatchedAt, +NOW)
    assert.equal(receipts(fake).length, 0, 'nothing was created behind the scenes')
  })

  test(`${workflow}: Dispatched WITH a receipt still works, and the receipt is private until published`, async () => {
    const fake = makeFakeDb()
    const { sample, items } = await setup(fake)
    const d = await dispatch(fake, sample.id, [{ sampleItemId: items[0].id, quantity: 2 }])
    const slip = await doc(fake, sample.id, d.dispatchId); assert.ok(slip.ok)
    assert.ok((await adv(fake, sample.id, 'DISPATCHED')).ok)
    assert.equal(receipts(fake)[0].isPublished, false, 'private by default')
  })

  test(`${workflow}: receipt uploaded AFTER Dispatched; private, then published and hidden separately; customer sees it only when published`, async () => {
    const fake = makeFakeDb()
    const { sample, items } = await setup(fake)
    const customerId = row(fake, sample.id).customerId
    const view = () => V.getCustomerSampleView({ customerId, sampleNumber: sample.sampleNumber }, { db: fake.db })
    const access = (mediaId) => V.getCustomerVisibleSampleMediaPath({ customerId, mediaId }, { db: fake.db })
    const d = await dispatch(fake, sample.id, [{ sampleItemId: items[0].id, quantity: 2 }])
    assert.ok((await adv(fake, sample.id, 'DISPATCHED')).ok)
    let v = await view(); assert.equal(v.dispatches.length, 1); assert.deepEqual(v.dispatches[0].documents, [], 'no receipt, nothing shown, no placeholder')
    const slip = await doc(fake, sample.id, d.dispatchId)
    assert.ok(slip.ok, 'upload after Dispatched is accepted')
    assert.equal(row(fake, sample.id).currentStage, 'DISPATCHED', 'uploading does not move the stage')
    v = await view(); assert.deepEqual(v.dispatches[0].documents, [], 'uploaded but still private')
    assert.equal(await access(slip.mediaId), null)
    assert.ok((await R.setSampleMediaPublished({ sampleOrderId: sample.id, mediaId: slip.mediaId, published: true, actor: 'a' }, { db: fake.db })).ok)
    v = await view(); assert.equal(v.dispatches[0].documents.length, 1); assert.ok(await access(slip.mediaId))
    assert.ok((await R.setSampleMediaPublished({ sampleOrderId: sample.id, mediaId: slip.mediaId, published: false, actor: 'a' }, { db: fake.db })).ok)
    v = await view(); assert.deepEqual(v.dispatches[0].documents, [], 'hidden again'); assert.equal(await access(slip.mediaId), null)
    assert.ok(!JSON.stringify(v).includes('blobPath'))
  })

  test(`${workflow}: a receipt can be added to a second dispatch later; other dispatches are unaffected; other customers never see it`, async () => {
    const fake = makeFakeDb()
    const { sample, items } = await setup(fake, 4)
    const d1 = await dispatch(fake, sample.id, [{ sampleItemId: items[0].id, quantity: 2 }])
    const d2 = await dispatch(fake, sample.id, [{ sampleItemId: items[0].id, quantity: 2 }], { trackingNumber: 'AWB2' })
    await doc(fake, sample.id, d1.dispatchId)
    assert.ok((await adv(fake, sample.id, 'DISPATCHED')).ok, 'one dispatch has a receipt and the other does not')
    const late = await doc(fake, sample.id, d2.dispatchId); assert.ok(late.ok)
    assert.equal(receipts(fake).length, 2)
    await R.setSampleMediaPublished({ sampleOrderId: sample.id, mediaId: late.mediaId, published: true, actor: 'a' }, { db: fake.db })
    assert.equal(await V.getCustomerVisibleSampleMediaPath({ customerId: 'someone-else', mediaId: late.mediaId }, { db: fake.db }), null)
    assert.equal(await V.getCustomerVisibleSampleMediaPath({ customerId: row(fake, sample.id).customerId, mediaId: receipts(fake)[0].id }, { db: fake.db }), null, 'the first receipt is still private')
  })

  test(`${workflow}: delivery confirmation and Client Review restrictions are unchanged without a receipt`, async () => {
    const fake = makeFakeDb()
    const { sample, items } = await setup(fake)
    const enable = () => E.enableSampleEvaluation({ sampleOrderId: sample.id, actor: 'a' }, { db: fake.db, now: () => NOW })
    assert.equal((await enable()).code, 'WRONG_STAGE', 'not before Dispatched')
    const d = await dispatch(fake, sample.id, [{ sampleItemId: items[0].id, quantity: 1 }])
    assert.ok((await adv(fake, sample.id, 'DISPATCHED')).ok)
    assert.equal((await enable()).code, 'NOT_READY', 'quantity still to dispatch')
    const d2 = await dispatch(fake, sample.id, [{ sampleItemId: items[0].id, quantity: 1 }])
    assert.equal((await enable()).code, 'NOT_READY', 'undelivered dispatches')
    assert.equal((await deliver(fake, sample.id, d.dispatchId, new Date(NOW.getTime() - 86400000))).code, 'INVALID', 'delivery date rule unchanged')
    assert.ok((await deliver(fake, sample.id, d.dispatchId)).ok); assert.equal((await deliver(fake, sample.id, d.dispatchId)).code, 'ALREADY_DELIVERED')
    assert.equal((await enable()).code, 'NOT_READY', 'one dispatch still undelivered')
    assert.ok((await deliver(fake, sample.id, d2.dispatchId)).ok)
    assert.ok((await enable()).ok); assert.equal(receipts(fake).length, 0, 'review enabled with no receipt anywhere')
    const sub = await E.submitSampleEvaluation({ sampleOrderId: sample.id, customerId: row(fake, sample.id).customerId, decision: 'NOT_APPROVED' }, { db: fake.db, now: () => later(12) })
    assert.ok(sub.ok); assert.ok(row(fake, sample.id).closedAt)
    assert.equal((await doc(fake, sample.id, d.dispatchId)).code, 'CLOSED', 'a closed sample takes no more files')
  })
}

test('the stage rule no longer mentions a courier receipt anywhere (server, UI)', () => {
  const stage = readFileSync(resolve(ROOT, 'lib/crafttrack/samples/sample-stage.ts'), 'utf8')
  assert.ok(!/COURIER_DOCUMENT|courier receipt \/ AWB slip to every/.test(stage.replace(/OPTIONAL, never a gate/, '')), 'no receipt rule left in the stage logic')
  const ui = readFileSync(resolve(ROOT, 'components/crafttrack/samples/AdminSampleWorkspace.tsx'), 'utf8')
  assert.ok(!/before marking the samples? Dispatched/i.test(ui)); assert.ok(/Attach courier receipt \/ AWB slip \(optional\)/.test(ui))
})

test('admin sample list offers Edit/Delete and deletion protects real customer history', () => {
  const list = readFileSync(resolve(ROOT, 'app/admin/crafttrack/(dashboard)/samples/page.tsx'), 'utf8')
  const actions = readFileSync(resolve(ROOT, 'components/crafttrack/samples/SampleRowActions.tsx'), 'utf8')
  const route = readFileSync(resolve(ROOT, 'app/api/admin/crafttrack/samples/[sampleId]/route.ts'), 'utf8')
  const workspace = readFileSync(resolve(ROOT, 'components/crafttrack/samples/AdminSampleWorkspace.tsx'), 'utf8')
  assert.match(list, /<th className="p-3">Actions<\/th>/)
  assert.match(list, /<SampleRowActions sampleId=/)
  assert.match(actions, />Edit<\//)
  assert.match(actions, /Delete/)
  assert.match(route, /dispatches: \{ select: \{ id: true \}, take: 1 \}/)
  assert.match(route, /evaluationRequestedAt \|\| sample\.evaluation \|\| sample\.dispatches\.length \|\| sample\.updates\.length/)
  assert.match(route, /sample\.media\.some\(\(media\) => media\.isPublished\)/)
  assert.match(route, /isolationLevel: 'Serializable'/)
  assert.match(route, /deletePrivateMedia/)
  assert.match(workspace, /customerReference/)
  assert.match(workspace, /internalNotes/)
  assert.match(workspace, /items\/\$\{i\.id\}.*PATCH/s)
  assert.match(workspace, /quantityRequested: Number\.parseInt\(itemDraft\.quantityRequested, 10\)/)
})

test('sample order edit schema accepts internal reference, notes and a valid workflow correction only', () => {
  assert.deepEqual(S.updateSampleOrderSchema.parse({ customerReference: 'PO-77', notes: 'Internal test note' }), { customerReference: 'PO-77', notes: 'Internal test note' })
  assert.deepEqual(S.updateSampleOrderSchema.parse({ workflow: 'READY_DISPATCH' }), { workflow: 'READY_DISPATCH' })
  assert.deepEqual(S.updateSampleOrderSchema.parse({ workflow: 'CUSTOMER_REQUEST' }), { workflow: 'CUSTOMER_REQUEST' })
  assert.equal(S.updateSampleOrderSchema.safeParse({ customerName: 'Changed customer' }).success, false)
  assert.equal(S.updateSampleOrderSchema.safeParse({ workflow: 'UNKNOWN' }).success, false)
  assert.equal(S.updateSampleOrderSchema.safeParse({ workflow: 'READY_DISPATCH', customerName: 'Changed customer' }).success, false)
})


test('workflow correction is guarded transactionally and records an audit event', () => {
  const route = readFileSync(resolve(ROOT, 'app/api/admin/crafttrack/samples/[sampleId]/route.ts'), 'utf8')
  assert.match(route, /prisma\.\$transaction\(async \(tx\)/)
  assert.match(route, /isolationLevel: 'Serializable'/)
  assert.match(route, /current\.stages\.every/)
  assert.match(route, /current\.updates\.length \|\| current\.qualityChecks\.length \|\| current\.dispatches\.length/)
  assert.match(route, /type: 'WORKFLOW_CHANGED'/)
  assert.match(route, /tx\.sampleStage\.deleteMany/)
  assert.match(route, /tx\.sampleStage\.createMany/)
})

test('customer sample first-view activity uses a database unique key and conflict-safe insert', () => {
  const page = readFileSync(resolve(ROOT, 'app/crafttrack/dashboard/samples/[sampleNumber]/page.tsx'), 'utf8')
  const schema = readFileSync(resolve(ROOT, 'prisma/schema.prisma'), 'utf8')
  const migration = readFileSync(resolve(ROOT, 'prisma/migrations/20261214100000_crafttrack_sample_engagement_tracking/migration.sql'), 'utf8')
  assert.match(page, /sampleEvent\.createMany\([\s\S]*skipDuplicates: true/)
  assert.match(page, /trackingViewKey: `customer-sample-view:/)
  assert.match(schema, /trackingViewKey\s+String\?\s+@unique/)
  assert.match(migration, /crafttrack_sample_events_trackingViewKey_key/)
})
