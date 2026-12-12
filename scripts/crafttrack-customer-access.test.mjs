// Customer identity and access for Sample Tracking: one account per mailbox regardless of letter case, login that
// finds the right account, "return to the sample after login", and customers staying isolated from each other.
//   node scripts/crafttrack-customer-access.test.mjs
// No network and no database: an in-memory fake stands in for Prisma.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'module'
import { fileURLToPath } from 'url'
import { dirname, resolve } from 'path'
import { readFileSync } from 'fs'
import { makeFakeDb } from './crafttrack-samples-fake-db.mjs'

process.env.CRAFTTRACK_SESSION_SECRET = 'access-test-secret-'.padEnd(48, 'x')
process.env.RESEND_API_KEY = 're_fake_test_key'
delete process.env.VERCEL_ENV
process.env.CRAFTTRACK_BASE_URL = 'https://preview.example.test'
process.env.NEXT_PUBLIC_SITE_URL = 'https://preview.example.test'

const require = createRequire(import.meta.url)
const HERE = fileURLToPath(import.meta.url)
const ROOT = resolve(dirname(HERE), '..')
const STUB = resolve(ROOT, 'scripts/crafttrack-prisma-stub.cjs')
const jiti = require('jiti')(HERE, { interopDefault: true, alias: { '@/lib/prisma': STUB, '@': ROOT } })
const jitiPlain = require('jiti')(HERE, { interopDefault: false, alias: { '@/lib/prisma': STUB, '@': ROOT } })

const E = jiti('../lib/crafttrack/customer-email.ts')
const NEXT = jiti('../lib/crafttrack/safe-next.ts')
const { createSampleOrder } = jiti('../lib/crafttrack/samples/sample-creation.ts')
const { advanceSampleStage } = jiti('../lib/crafttrack/samples/sample-stage.ts')
const D = jiti('../lib/crafttrack/samples/sample-dispatch.ts')
const EV = jiti('../lib/crafttrack/samples/sample-evaluation.ts')
const V = jiti('../lib/crafttrack/samples/sample-view.ts')
const SESSION = jiti('../lib/crafttrack/session.ts')
const PW = jiti('../lib/crafttrack/password.ts')
const AUTH = jitiPlain('../lib/crafttrack/validation/customer-auth.ts')
const CUST = jitiPlain('../lib/crafttrack/validation/customer.ts')
const SAMPLE_SCHEMA = jitiPlain('../lib/crafttrack/validation/sample.ts')
const loginRoute = jiti('../app/api/crafttrack/login/route.ts')
const middlewareModule = jiti('../middleware.ts')
const { NextRequest } = jiti('next/server')

const read = (p) => readFileSync(resolve(ROOT, p), 'utf8')
const item = (name, qty = 1) => ({ sampleType: 'JUTE', productName: name, specifications: `${name} description`, quantityRequested: qty })
const NOW = new Date('2026-06-15T05:00:00Z')
const sample = (fake, email, name = 'Buyer', extra = {}) =>
  createSampleOrder({ workflow: 'READY_DISPATCH', customer: { mode: 'new', name, email }, items: [item('S1', 2)], actor: 'admin@example.test', ...extra }, { db: fake.db, now: () => NOW })

// ── one account per mailbox ─────────────────────────────────────────────────
test('normalizeCustomerEmail trims and lowercases', () => {
  assert.equal(E.normalizeCustomerEmail('  Buyer@Example.COM '), 'buyer@example.com')
})

test('a new customer is stored in lowercase; the same mailbox in any case reuses it (no duplicate account)', async () => {
  const fake = makeFakeDb()
  const a = await sample(fake, 'Buyer@Example.com')
  const b = await sample(fake, 'buyer@example.com')
  const c = await sample(fake, ' BUYER@EXAMPLE.COM ')
  assert.equal(fake.tables.customers.length, 1, 'exactly one customer')
  assert.equal(fake.tables.customers[0].email, 'buyer@example.com')
  assert.deepEqual([a, b, c].map((r) => r.customer.id), [fake.tables.customers[0].id, fake.tables.customers[0].id, fake.tables.customers[0].id])
  assert.equal(fake.tables.orders.length, 3, 'three samples, all on the one account')
})

test('an older capitalised customer row is reused UNCHANGED, never edited or duplicated', async () => {
  const fake = makeFakeDb()
  await fake.db.customer.create({ data: { name: 'Legacy Name', email: 'Mixed@Example.com' } })
  const r = await sample(fake, 'mixed@example.com', 'Different Name')
  assert.equal(fake.tables.customers.length, 1)
  assert.equal(fake.tables.customers[0].email, 'Mixed@Example.com', 'email untouched')
  assert.equal(fake.tables.customers[0].name, 'Legacy Name', 'name untouched')
  assert.equal(r.customer.id, fake.tables.customers[0].id)
})

test('with legacy case-variant duplicates, an exact-lowercase row wins, otherwise the oldest; nothing is merged', async () => {
  const fake = makeFakeDb()
  const old = await fake.db.customer.create({ data: { name: 'Old', email: 'Twin@Example.com' } })
  const lower = await fake.db.customer.create({ data: { name: 'Lower', email: 'twin@example.com' } })
  assert.equal((await E.resolveCustomerByEmail(fake.db, { name: 'x', email: 'TWIN@example.com' })).id, lower.id, 'exact lowercase preferred')
  const fake2 = makeFakeDb()
  const a = await fake2.db.customer.create({ data: { name: 'First', email: 'Dup@Example.com' } })
  await fake2.db.customer.create({ data: { name: 'Second', email: 'DUP@example.com' } })
  assert.equal((await E.resolveCustomerByEmail(fake2.db, { name: 'x', email: 'dup@example.com' })).id, a.id, 'oldest when none is lowercase')
  assert.equal(fake2.tables.customers.length, 2, 'no merge, no deletion, no new row')
  assert.ok(old.id)
})

test('request schemas lowercase email (login, order lookup, create customer, order/sample customer ref)', () => {
  assert.equal(AUTH.customerLoginSchema.parse({ email: ' A@B.Com ', password: 'x' }).email, 'a@b.com')
  assert.equal(AUTH.orderLookupSchema.parse({ orderNumber: 'TGI-1', email: 'A@B.Com' }).email, 'a@b.com')
  assert.equal(CUST.createCustomerSchema.parse({ name: 'N', email: 'A@B.Com' }).email, 'a@b.com')
  assert.equal(CUST.customerRefSchema.parse({ mode: 'new', name: 'N', email: 'A@B.Com' }).email, 'a@b.com')
  assert.equal(CUST.customerRefSchema.parse({ mode: 'existing', customerId: 'abc' }).customerId, 'abc')
})

test('every customer-creating entry point goes through the shared case-insensitive helper', () => {
  assert.ok(/resolveCustomerByEmail/.test(read('lib/crafttrack/samples/sample-creation.ts')))
  assert.ok(/resolveCustomerByEmail/.test(read('app/api/admin/crafttrack/orders/route.ts')))
  assert.ok(/findCustomersByEmail/.test(read('app/api/admin/crafttrack/customers/route.ts')), 'admin "new customer" duplicate check ignores case')
  for (const f of ['lib/crafttrack/samples/sample-creation.ts', 'app/api/admin/crafttrack/orders/route.ts', 'app/api/admin/crafttrack/customers/route.ts']) {
    assert.ok(!/customer\.upsert\(\{\s*where:\s*\{\s*email:\s*input\.customer\.email/.test(read(f)), `${f} no longer upserts on the raw email`)
  }
})

// ── login ───────────────────────────────────────────────────────────────────
async function setupLogin() {
  const fake = makeFakeDb()
  globalThis.__ctFakePrisma = fake.db
  const h1 = await PW.hashPassword('first-pass-1'); const h2 = await PW.hashPassword('second-pass-2'); const h3 = await PW.hashPassword('other-pass-3')
  const c1 = await fake.db.customer.create({ data: { name: 'Lower', email: 'buyer@example.com', passwordHash: h1 } })
  const c2 = await fake.db.customer.create({ data: { name: 'Capital', email: 'Buyer@Example.com', passwordHash: h2 } })
  const other = await fake.db.customer.create({ data: { name: 'Other', email: 'other@example.com', passwordHash: h3 } })
  const noPw = await fake.db.customer.create({ data: { name: 'NoPw', email: 'nopw@example.com' } })
  return { fake, c1, c2, other, noPw }
}
let ipN = 0
const login = async (email, password) => {
  const res = await loginRoute.POST(new Request('https://preview.example.test/api/crafttrack/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': `10.0.0.${(ipN += 1)}` }, body: JSON.stringify({ email, password }) }))
  const cookie = res.headers.get('set-cookie')?.match(/crafttrack_session=([^;]+)/)?.[1]
  const session = cookie ? await SESSION.verifyCustomerSession(cookie) : null
  return { status: res.status, session }
}

test('login works in any letter case; the password decides which account opens', async () => {
  const { c1, c2 } = await setupLogin()
  for (const email of ['buyer@example.com', 'BUYER@EXAMPLE.COM', 'Buyer@Example.com', ' buyer@example.com ']) {
    const r = await login(email, 'first-pass-1'); assert.equal(r.status, 200, email); assert.equal(r.session.customerId, c1.id); assert.equal(r.session.scope, 'account')
  }
  const r2 = await login('BUYER@example.com', 'second-pass-2')
  assert.equal(r2.status, 200); assert.equal(r2.session.customerId, c2.id, 'the capitalised legacy account still opens with its own password')
})

test('login refuses wrong passwords, other customers\' passwords, unknown and passwordless accounts, all with the same generic answer', async () => {
  const { other } = await setupLogin()
  assert.equal((await login('buyer@example.com', 'wrong')).status, 401)
  assert.equal((await login('buyer@example.com', 'other-pass-3')).status, 401, 'another customer\'s password never opens this mailbox')
  assert.equal((await login('other@example.com', 'first-pass-1')).status, 401)
  assert.equal((await login('nobody@example.com', 'first-pass-1')).status, 401)
  assert.equal((await login('nopw@example.com', 'anything')).status, 401)
  const ok = await login('Other@Example.com', 'other-pass-3'); assert.equal(ok.status, 200); assert.equal(ok.session.customerId, other.id)
})

// ── return to the page the customer wanted ──────────────────────────────────
test('safeCustomerNext accepts customer-dashboard paths and nothing else', () => {
  for (const ok of ['/crafttrack/dashboard', '/crafttrack/dashboard/samples', '/crafttrack/dashboard/samples/TGI-SMP-2026-0001', '/crafttrack/dashboard/TGI-2026-0001']) assert.equal(NEXT.safeCustomerNext(ok), ok, ok)
  for (const bad of [
    '//evil.example/x', 'https://evil.example', 'http://localhost', 'javascript:alert(1)', '/admin/crafttrack', '/admin/crafttrack/samples', '/crafttrack/access', '/crafttrack/dashboardx',
    '/crafttrack/dashboard/../../admin', '/crafttrack/dashboard/%2e%2e/admin', '/crafttrack/dashboard/..%2f..', '/crafttrack/dashboard\\evil', '/crafttrack/dashboard//evil.example',
    '/crafttrack/dashboard?x=1', '/crafttrack/dashboard#x', '/crafttrack/dashboard/a b', '', 'crafttrack/dashboard', '/crafttrack/dashboard/' + 'a'.repeat(300), null, undefined, 42, {}, ['/crafttrack/dashboard'],
  ]) assert.equal(NEXT.safeCustomerNext(bad), null, String(bad).slice(0, 50))
})

test('sample paths are recognised exactly; order paths are not', () => {
  assert.ok(NEXT.isSamplePath('/crafttrack/dashboard/samples')); assert.ok(NEXT.isSamplePath('/crafttrack/dashboard/samples/TGI-SMP-2026-0001'))
  assert.ok(!NEXT.isSamplePath('/crafttrack/dashboard')); assert.ok(!NEXT.isSamplePath('/crafttrack/dashboard/TGI-2026-0001')); assert.ok(!NEXT.isSamplePath('/crafttrack/dashboard/samplesX')); assert.ok(!NEXT.isSamplePath(null))
  assert.equal(NEXT.accessUrlWithNext('/crafttrack/dashboard/samples/TGI-SMP-2026-0001'), '/crafttrack/access?next=%2Fcrafttrack%2Fdashboard%2Fsamples%2FTGI-SMP-2026-0001')
  assert.equal(NEXT.accessUrlWithNext('https://evil.example'), '/crafttrack/access', 'an unsafe target is dropped, not followed')
})

const mw = (path, cookies = {}) => middlewareModule.middleware(new NextRequest(`https://preview.example.test${path}`, { headers: { cookie: Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ') } }))

test('middleware: an email link to a sample sends a signed-out customer to login WITH the way back; orders and admin behave as before', async () => {
  let r = await mw('/crafttrack/dashboard/samples/TGI-SMP-2026-0001')
  assert.equal(r.status, 307); assert.equal(new URL(r.headers.get('location')).pathname + new URL(r.headers.get('location')).search, '/crafttrack/access?next=%2Fcrafttrack%2Fdashboard%2Fsamples%2FTGI-SMP-2026-0001')
  r = await mw('/crafttrack/dashboard/TGI-2026-0001')
  assert.equal(new URL(r.headers.get('location')).pathname, '/crafttrack/access', 'ordinary orders still land on the same access page')
  r = await mw('/admin/crafttrack/samples')
  assert.equal(new URL(r.headers.get('location')).pathname, '/admin/crafttrack/login'); assert.equal(new URL(r.headers.get('location')).search, '', 'admin redirect carries no customer return path')
  const token = await SESSION.signCustomerSession({ type: 'customer', scope: 'account', customerId: 'c1' })
  r = await mw('/crafttrack/dashboard/samples/TGI-SMP-2026-0001', { crafttrack_session: token })
  assert.equal(r.headers.get('location'), null, 'a signed-in customer passes straight through')
  const adminToken = await SESSION.signAdminSession({ type: 'admin', adminId: 'a1', email: 'admin@example.test' })
  r = await mw('/crafttrack/dashboard/samples', { crafttrack_admin_session: adminToken })
  assert.equal(new URL(r.headers.get('location')).pathname, '/crafttrack/access', 'an admin session is not a customer session')
})

test('the login screen: sample links open "I have an account"; plain access keeps the order-number tab; login returns to the sample', () => {
  const form = read('app/crafttrack/access/AccessForm.tsx'); const page = read('app/crafttrack/access/page.tsx')
  assert.ok(/useState<Mode>\(startWithAccount \? 'login' : 'lookup'\)/.test(form), 'default tab is order-number unless the journey is about samples')
  assert.ok(/startWithAccount=\{isSamplePath\(next\)\}/.test(page))
  assert.ok(/mode === 'login' && next \? next : '\/crafttrack\/dashboard'/.test(form), 'only a password login follows "next"; the order-number lookup still goes to the dashboard')
  assert.ok(/safeCustomerNext\(/.test(page), 'the target is validated on the server too')
  assert.ok(/session\.scope !== 'account'/.test(page), 'an order-number session cannot be used to open a sample; it is shown the login instead')
})

test('sample pages still refuse order-number sessions (now by sending them to the account login) and sample APIs still answer 404', () => {
  for (const f of ['app/crafttrack/dashboard/samples/page.tsx', 'app/crafttrack/dashboard/samples/[sampleNumber]/page.tsx']) {
    const s = read(f); assert.ok(/session\.scope !== 'account'\) redirect\(accessUrlWithNext/.test(s), f); assert.ok(/getCustomerSampleView|listCustomerSamples/.test(s)); assert.ok(s.indexOf("scope !== 'account'") < s.search(/getCustomerSampleView\(|listCustomerSamples\(/), `${f}: the scope check comes before any data is read`)
  }
  const rh = read('lib/crafttrack/samples/route-helpers.ts'); assert.ok(/auth\.session\.scope !== 'account'\) return \{ ok: false, response: NextResponse\.json\(\{ ok: false, error: 'Not found\.' \}, \{ status: 404 \}\)/.test(rh))
})

// ── ownership and isolation ─────────────────────────────────────────────────
test('customer isolation: a customer (and a legacy case-variant twin account) sees only their own samples, media and review', async () => {
  const fake = makeFakeDb()
  const a = await sample(fake, 'a@example.com', 'A')
  const twin = await fake.db.customer.create({ data: { name: 'A twin', email: 'A@Example.com' } })
  const b = await sample(fake, 'b@example.com', 'B')
  const view = (customerId, sampleNumber) => V.getCustomerSampleView({ customerId, sampleNumber }, { db: fake.db })
  assert.ok(await view(a.customer.id, a.sample.sampleNumber))
  assert.equal(await view(b.customer.id, a.sample.sampleNumber), null, 'another customer')
  assert.equal(await view(twin.id, a.sample.sampleNumber), null, 'a same-mailbox twin account is a different account: no automatic access')
  assert.deepEqual(await V.listCustomerSamples(twin.id, { db: fake.db }), [])
  assert.equal((await V.listCustomerSamples(a.customer.id, { db: fake.db })).length, 1)
  // the review: only the owner, only APPROVED / NOT_APPROVED
  const items = fake.tables.items.filter((i) => i.sampleOrderId === a.sample.id)
  assert.ok((await advanceSampleStage({ sampleOrderId: a.sample.id, toStage: 'READY_TO_DISPATCH', actor: 'a' }, { db: fake.db, now: () => NOW })).ok)
  const d = await D.createSampleDispatch({ sampleOrderId: a.sample.id, courierName: 'DHL', trackingNumber: 'AWB1', dispatchedAt: NOW, lines: [{ sampleItemId: items[0].id, quantity: 2 }], actor: 'a' }, { db: fake.db, now: () => NOW })
  assert.ok((await advanceSampleStage({ sampleOrderId: a.sample.id, toStage: 'DISPATCHED', actor: 'a' }, { db: fake.db, now: () => NOW })).ok)
  assert.ok((await D.markSampleDispatchDelivered({ sampleOrderId: a.sample.id, dispatchId: d.dispatchId, actualDeliveryAt: new Date(NOW.getTime() + 86400000), actor: 'a' }, { db: fake.db, now: () => new Date(NOW.getTime() + 3 * 86400000) })).ok)
  assert.ok((await EV.enableSampleEvaluation({ sampleOrderId: a.sample.id, actor: 'a' }, { db: fake.db, now: () => NOW })).ok)
  const later = () => new Date(NOW.getTime() + 5 * 86400000)
  assert.ok(!(await EV.submitSampleEvaluation({ sampleOrderId: a.sample.id, customerId: b.customer.id, decision: 'APPROVED' }, { db: fake.db, now: later })).ok, 'another customer cannot decide')
  assert.ok(!(await EV.submitSampleEvaluation({ sampleOrderId: a.sample.id, customerId: twin.id, decision: 'APPROVED' }, { db: fake.db, now: later })).ok, 'a twin account cannot decide')
  assert.equal(fake.tables.orders.find((o) => o.id === a.sample.id).closedAt, null, 'the refused attempts changed nothing')
  assert.ok((await EV.submitSampleEvaluation({ sampleOrderId: a.sample.id, customerId: a.customer.id, decision: 'NOT_APPROVED' }, { db: fake.db, now: later })).ok)
})

test('the review stays APPROVED / NOT_APPROVED only: no revision option anywhere', () => {
  for (const bad of ['REVISE', 'REVISION_REQUESTED', 'NEEDS_CHANGES', 'approved', '']) assert.ok(!SAMPLE_SCHEMA.sampleEvaluationSchema.safeParse({ decision: bad }).success, bad)
  for (const good of ['APPROVED', 'NOT_APPROVED']) assert.ok(SAMPLE_SCHEMA.sampleEvaluationSchema.safeParse({ decision: good }).success, good)
  assert.ok(!/revis/i.test(read('components/crafttrack/samples/SampleEvaluationForm.tsx').replace(/There is deliberately no revision option\./, '')))
})

test('the existing production-order flow is untouched apart from case-insensitive customer matching', () => {
  const orderLookup = read('app/api/crafttrack/order-lookup/route.ts')
  assert.ok(/order\.customer\.email\.toLowerCase\(\) !== email\.toLowerCase\(\)/.test(orderLookup), 'order-number lookup compares case-insensitively as before')
  const o = read('app/api/admin/crafttrack/orders/route.ts')
  assert.ok(/ORDER_NUMBER_MAX_ATTEMPTS/.test(o) && /resolveCustomerByEmail\(tx/.test(o))
})
