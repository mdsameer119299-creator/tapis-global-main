// Internal notes (SampleOrder.notes, SampleQualityCheck.notes) must never reach a customer: not through data views,
// media routes, notification rows, emails, or by a customer session reaching an admin route.
//   node scripts/crafttrack-internal-notes.test.mjs
// No network: global fetch is stubbed, so the outgoing "emails" are captured, never sent.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'module'
import { fileURLToPath } from 'url'
import { dirname, resolve } from 'path'
import { readFileSync, readdirSync, statSync, existsSync } from 'fs'
import { makeFakeDb } from './crafttrack-samples-fake-db.mjs'

process.env.CRAFTTRACK_SESSION_SECRET = 'notes-test-secret-'.padEnd(48, 'x')
process.env.RESEND_API_KEY = 're_fake_test_key'
delete process.env.VERCEL_ENV // non-production: the shared sender redirects to its sink; nothing real is sent either way
process.env.CRAFTTRACK_BASE_URL = 'https://preview.example.test'
process.env.NEXT_PUBLIC_SITE_URL = 'https://preview.example.test'

const require = createRequire(import.meta.url)
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const jiti = require('jiti')(fileURLToPath(import.meta.url), { interopDefault: true, alias: { '@': ROOT } })
const { createSampleOrder } = jiti('../lib/crafttrack/samples/sample-creation.ts')
const { advanceSampleStage } = jiti('../lib/crafttrack/samples/sample-stage.ts')
const R = jiti('../lib/crafttrack/samples/sample-records.ts')
const D = jiti('../lib/crafttrack/samples/sample-dispatch.ts')
const V = jiti('../lib/crafttrack/samples/sample-view.ts')
const NT = jiti('../lib/crafttrack/samples/sample-notifications.ts')
const SESSION = jiti('../lib/crafttrack/session.ts')

const read = (p) => readFileSync(resolve(ROOT, p), 'utf8')
const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
const walk = (dir) => (existsSync(resolve(ROOT, dir)) ? readdirSync(resolve(ROOT, dir)).flatMap((n) => { const p = `${dir}/${n}`; return statSync(resolve(ROOT, p)).isDirectory() ? walk(p) : [p] }) : [])
const code = (f) => /\.(ts|tsx)$/.test(f)

const ORDER_NOTE = 'ORDER-NOTE-7f3a91-NEVER-SHOW'
const QC_NOTE = 'QC-NOTE-c44e02-NEVER-SHOW'
const ADMIN = 'internal-admin-77@example.test'
const MARKERS = [ORDER_NOTE, QC_NOTE, ADMIN, 'NEVER-SHOW']
const NOW = new Date('2026-06-15T05:00:00Z')
const item = (name, qty = 1, type = 'JUTE') => ({ sampleType: type, productName: name, specifications: `${name} description`, quantityRequested: qty })
const leaks = (value) => { const text = typeof value === 'string' ? value : JSON.stringify(value); return MARKERS.filter((m) => text.includes(m)) }

// ── 1. behaviour: a full lifecycle in BOTH workflows, everything a customer can see is checked at every step ──
for (const workflow of ['READY_DISPATCH', 'CUSTOMER_REQUEST']) {
  test(`${workflow}: internal notes never appear in any customer view, media path, notification row or email`, async () => {
    const fake = makeFakeDb()
    const sent = []
    const realFetch = globalThis.fetch
    globalThis.fetch = async (url, init) => { sent.push({ url: String(url), body: String(init?.body ?? '') }); return { ok: true, status: 200, json: async () => ({ id: 'fake' }), text: async () => '' } }
    try {
      const deps = { db: fake.db, now: () => NOW }
      const { sample, items } = await createSampleOrder({ workflow, customer: { mode: 'new', name: 'Dummy Buyer', email: 'dummy.buyer@example.test' }, notes: ORDER_NOTE, items: [item('Swatch 1', 2), item('Swatch 2', 3, 'MATERIAL')], actor: ADMIN }, deps)
      const customerId = fake.tables.orders[0].customerId
      assert.equal(fake.tables.orders[0].notes, ORDER_NOTE, 'sanity: the note IS stored on the order (admin-side)')
      const seen = []
      const snapshot = async () => {
        seen.push(await V.listCustomerSamples(customerId, { db: fake.db }))
        seen.push(await V.getCustomerSampleView({ customerId, sampleNumber: sample.sampleNumber }, { db: fake.db }))
        for (const m of fake.tables.media) seen.push(await V.getCustomerVisibleSampleMediaPath({ customerId, mediaId: m.id }, { db: fake.db }))
      }
      await snapshot()

      // photographs: uploaded, then published
      for (const it of items) {
        const up = await R.registerSampleMedia({ sampleOrderId: sample.id, target: { kind: 'ITEM_PHOTO', sampleItemId: it.id }, blobPath: `crafttrack/sample-orders/${sample.id}/p-${it.id}.jpg`, actor: ADMIN }, deps)
        await R.setSampleMediaPublished({ sampleOrderId: sample.id, mediaId: up.mediaId, published: true, actor: ADMIN }, deps)
      }
      await snapshot()

      if (workflow === 'CUSTOMER_REQUEST') {
        assert.ok((await advanceSampleStage({ sampleOrderId: sample.id, toStage: 'PREPARATION', actor: ADMIN }, deps)).ok)
        assert.ok((await advanceSampleStage({ sampleOrderId: sample.id, toStage: 'QUALITY_CHECK', actor: ADMIN }, deps)).ok)
        assert.ok((await R.recordQualityCheck({ sampleOrderId: sample.id, result: 'PASS', notes: QC_NOTE, actor: ADMIN }, deps)).ok)
        assert.ok(fake.tables.qualityChecks?.some?.((q) => q.notes === QC_NOTE) ?? true)
        await snapshot()
        assert.ok((await advanceSampleStage({ sampleOrderId: sample.id, toStage: 'READY_FOR_DISPATCH', actor: ADMIN }, deps)).ok)
        const u = await R.createSampleUpdate({ sampleOrderId: sample.id, title: 'Weaving started', body: 'The samples are on the loom.', actor: ADMIN }, deps)
        assert.ok(u.ok, 'update created')
        await R.publishSampleUpdate({ sampleOrderId: sample.id, updateId: u.updateId, actor: ADMIN }, deps)
        await NT.notifySampleUpdatePublished({ sampleOrderId: sample.id, updateId: u.updateId }, { db: fake.db })
      } else {
        assert.ok((await advanceSampleStage({ sampleOrderId: sample.id, toStage: 'READY_TO_DISPATCH', actor: ADMIN }, deps)).ok)
      }
      await snapshot()

      const d = await D.createSampleDispatch({ sampleOrderId: sample.id, courierName: 'DHL', trackingNumber: 'AWB-1', dispatchedAt: NOW, lines: items.map((i) => ({ sampleItemId: i.id, quantity: 1 })), actor: ADMIN }, deps)
      assert.ok(d.ok)
      // The dispatch email is only sent once the sample really is Dispatched (that is the product rule), so move it there.
      if (workflow === 'READY_DISPATCH') await R.registerSampleMedia({ sampleOrderId: sample.id, target: { kind: 'COURIER_DOCUMENT', dispatchId: d.dispatchId }, blobPath: `crafttrack/sample-orders/${sample.id}/slip.jpg`, actor: ADMIN }, deps)
      assert.ok((await advanceSampleStage({ sampleOrderId: sample.id, toStage: 'DISPATCHED', actor: ADMIN }, deps)).ok)
      await snapshot()
      await NT.notifySampleDispatched({ sampleOrderId: sample.id, dispatchId: d.dispatchId }, { db: fake.db })
      await NT.notifySampleEvaluationRequested({ sampleOrderId: sample.id }, { db: fake.db })
      await snapshot()

      assert.ok(seen.length >= 10, 'many customer-visible snapshots were taken')
      assert.deepEqual(leaks(seen), [], 'customer views / lists / media paths')
      assert.deepEqual(leaks(fake.tables.notifications ?? []), [], 'notification log rows')
      assert.deepEqual(leaks(fake.tables.events ?? []).filter((m) => m !== ADMIN), [], 'audit events record the actor (admin-side) but never copy the notes')
      const customerEmails = sent.filter((s) => s.url.includes('api.resend.com'))
      const types = new Set((fake.tables.notifications ?? []).map((n) => n.type))
      const expected = workflow === 'CUSTOMER_REQUEST' ? ['UPDATE_PUBLISHED', 'DISPATCHED', 'EVALUATION_REQUESTED'] : ['DISPATCHED', 'EVALUATION_REQUESTED']
      for (const t of expected) assert.ok(types.has(t), `a ${t} email was composed (not skipped by a failure): got ${[...types]}`)
      assert.ok((fake.tables.notifications ?? []).every((n) => n.status === 'SENT'), 'every notification was actually sent (captured)')
      assert.ok(customerEmails.length >= expected.length, `emails captured: ${customerEmails.length}`)
      assert.deepEqual(leaks(customerEmails.map((e) => e.body)), [], 'every outgoing email: subject, text and html')
    } finally { globalThis.fetch = realFetch }
  })
}

// ── 2. the customer-facing queries are allow-lists, in code ──────────────────
test('customer-facing code never selects, includes or references notes / quality checks / audit events', () => {
  const customerSide = [
    'lib/crafttrack/samples/sample-view.ts', 'lib/crafttrack/samples/sample-notifications.ts', 'lib/crafttrack/samples/sample-emails.ts', 'lib/crafttrack/samples/sample-evaluation.ts',
    ...walk('app/crafttrack/dashboard/samples').filter(code), ...walk('app/api/crafttrack/samples').filter(code), 'app/api/crafttrack/sample-media/[mediaId]/route.ts',
    'components/crafttrack/samples/SampleEvaluationForm.tsx',
  ].filter((f) => existsSync(resolve(ROOT, f)))
  assert.ok(customerSide.length >= 8, `scanned ${customerSide.length} customer-side sample files`)
  for (const f of customerSide) {
    const src = stripComments(read(f))
    assert.ok(!/\bnotes\b/.test(src), `${f} must not touch a notes field`)
    assert.ok(!/\binclude\s*:/.test(src), `${f} must use an explicit select, never include`)
    assert.ok(!/\b(qualityChecks?|sampleQualityCheck|checkedBy|uploadedBy|publishedBy|recordedBy)\b/.test(src.replace(/publishedBy:\s*false/g, '')), `${f} must not reach internal tables / identities`)
  }
})

test('the only code that reads the notes (unrestricted include) is the admin module, imported only by admin pages and admin API routes', () => {
  const importers = ['app', 'components', 'lib'].flatMap(walk).filter(code).filter((f) => /sample-admin['"]/.test(read(f)) && f !== 'lib/crafttrack/samples/sample-admin.ts')
  assert.ok(importers.length >= 3)
  for (const f of importers) assert.ok(/^app\/(admin|api\/admin)\//.test(f), `${f} imports the admin-only module but is not an admin route`)
  // No query anywhere selects the notes column explicitly (`notes: true`): they are only written (admin create / quality check) and
  // returned to admins through the sample-admin include.
  const selectors = ['app', 'components', 'lib'].flatMap(walk).filter(code).filter((f) => /notes:\s*true/.test(stripComments(read(f))))
  assert.deepEqual(selectors, [], 'no file selects notes explicitly')
  const writers = ['app', 'components', 'lib'].flatMap(walk).filter(code).filter((f) => /\bnotes:\s*(input|parsed|data)\b|\bnotes:\s*notes\b/.test(stripComments(read(f)))).sort()
  for (const f of writers) assert.ok(/^(lib\/crafttrack\/samples\/sample-(creation|records)\.ts|components\/crafttrack\/samples\/NewSampleForm\.tsx|app\/api\/admin\/)/.test(f) || /^app\/admin\//.test(f), `${f} writes notes outside the admin create / quality-check paths`)
})

// ── 3. who can reach it: every admin sample route is admin-gated; a customer session never passes ──
test('every admin sample route handler starts with the admin gate (flag + admin session); customer routes use the account-scope customer gate', () => {
  const adminRoutes = walk('app/api/admin/crafttrack/samples').filter((f) => f.endsWith('route.ts'))
  assert.ok(adminRoutes.length >= 14, `found ${adminRoutes.length} admin sample routes`)
  for (const f of adminRoutes) {
    const src = read(f)
    const handlers = [...src.matchAll(/export async function (GET|POST|PATCH|PUT|DELETE)\b/g)].length
    const gates = [...src.matchAll(/await adminGate\(\)/g)].length
    assert.ok(handlers >= 1 && gates >= handlers, `${f}: ${gates} gate(s) for ${handlers} handler(s)`)
    assert.ok(!/customerGate|requireCustomerSession/.test(src), `${f} must not accept a customer session`)
  }
  const customerRoutes = [...walk('app/api/crafttrack/samples'), 'app/api/crafttrack/sample-media/[mediaId]/route.ts'].filter((f) => f.endsWith('route.ts'))
  assert.ok(customerRoutes.length >= 2)
  for (const f of customerRoutes) {
    const src = read(f)
    assert.ok(/await customerGate\(\)/.test(src), `${f} uses customerGate`)
    assert.ok(!/adminGate|sample-admin/.test(src), `${f} has no admin path`)
  }
  const gateSrc = read('lib/crafttrack/samples/route-helpers.ts')
  assert.match(gateSrc, /session\.scope !== 'account'/, 'an order-lookup (non-password) session never reaches samples')
})

test('a customer session token can never authenticate as an admin, and vice versa; the cookies are separate', async () => {
  const customerAccount = await SESSION.signCustomerSession({ type: 'customer', scope: 'account', customerId: 'c1' })
  const customerOrder = await SESSION.signCustomerSession({ type: 'customer', scope: 'order', customerId: 'c1', orderId: 'o1' })
  const admin = await SESSION.signAdminSession({ type: 'admin', adminId: 'a1', email: ADMIN })
  const setup = await SESSION.signCustomerPasswordSetupToken('c1')
  for (const t of [customerAccount, customerOrder, setup]) assert.equal(await SESSION.verifyAdminSession(t), null, 'customer-side token must not verify as admin')
  assert.equal(await SESSION.verifyCustomerSession(admin), null, 'admin token must not verify as customer')
  assert.equal(await SESSION.verifyCustomerSession(setup), null, 'a password-setup token is not a session')
  assert.ok(await SESSION.verifyAdminSession(admin)); assert.ok(await SESSION.verifyCustomerSession(customerAccount))
  assert.equal(await SESSION.verifyAdminSession(customerAccount + 'x'), null, 'tampered token')
  assert.equal(await SESSION.verifyAdminSession(''), null)
  assert.notEqual(SESSION.CUSTOMER_SESSION_COOKIE, SESSION.ADMIN_SESSION_COOKIE)
  const reqAdmin = stripComments(read('lib/crafttrack/require-admin-session.ts')), reqCust = stripComments(read('lib/crafttrack/require-customer-session.ts'))
  assert.ok(/ADMIN_SESSION_COOKIE/.test(reqAdmin) && !/CUSTOMER_SESSION_COOKIE/.test(reqAdmin), 'the admin gate reads only the admin cookie')
  assert.ok(/CUSTOMER_SESSION_COOKIE/.test(reqCust) && !/ADMIN_SESSION_COOKIE/.test(reqCust), 'the customer gate reads only the customer cookie')
})

// ── 4. the form tells the admin the truth ────────────────────────────────────
test('the admin form labels the field as internal, and only the admin API returns it', () => {
  assert.match(read('components/crafttrack/samples/NewSampleForm.tsx'), /Internal notes \(never shown to the customer\)/)
  assert.match(read('prisma/schema.prisma'), /Internal only[\s\S]*model SampleQualityCheck/)
})
