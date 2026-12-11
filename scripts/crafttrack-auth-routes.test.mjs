// Route-level regression tests for the CraftTrack authentication endpoints.
//
// The REAL route handlers run (zod validation, rate-limit guard, email-match
// policy, response building). Only the edges are replaced with controllable
// test doubles (scripts/test-stubs): Prisma, bcrypt, JWT signing, cookies and
// email. The limiter uses the real in-memory store with a fake clock, wrapped
// in a spy so we can assert the ORDER of limiter calls relative to
// verify → sign → cookie.
//
// Covers: reset-after-session ordering (a failed session never clears
// brute-force state), duplicate-email fail-closed policy, DB-error refunds,
// 429 + Retry-After, namespace isolation at route level, timing equalization.

import { createRequire } from 'module'
import { fileURLToPath } from 'url'
import { dirname, resolve } from 'path'

const require = createRequire(import.meta.url)
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const STUBS = resolve(ROOT, 'scripts/test-stubs')
const jiti = require('jiti')(fileURLToPath(import.meta.url), {
  interopDefault: false,
  alias: {
    '@': ROOT,
    '@/lib/prisma': `${STUBS}/prisma.mjs`,
    '@/lib/crafttrack/password': `${STUBS}/password.mjs`,
    '@/lib/crafttrack/session': `${STUBS}/session.mjs`,
    '@/lib/crafttrack/cookies': `${STUBS}/cookies.mjs`,
    '@/lib/crafttrack/require-customer-session': `${STUBS}/require-customer-session.mjs`,
    '@/lib/crafttrack/password-reset': `${STUBS}/password-reset.mjs`,
    '@/lib/crafttrack/admin-password-reset-email': `${STUBS}/admin-password-reset-email.mjs`,
  },
})

let pass = 0, fail = 0
const ok = (n, c, d = '') => { if (c) { pass++; console.log(`  ok  ${n}`) } else { fail++; console.log(`  FAIL ${n} ${d}`) } }
const section = (t) => console.log(`\n${t}`)

const { NextRequest } = require('next/server')
const lim = jiti('../lib/crafttrack/login-rate-limit.ts')
const { createMemoryStore } = jiti('../lib/crafttrack/rate-limit/store.ts')
const adminLogin = jiti('../app/api/admin/crafttrack/login/route.ts')
const customerLogin = jiti('../app/api/crafttrack/login/route.ts')
const orderLookup = jiti('../app/api/crafttrack/order-lookup/route.ts')
const passwordRoute = jiti('../app/api/crafttrack/account/password/route.ts')
const resetRequest = jiti('../app/api/admin/crafttrack/password-reset/request/route.ts')

const MIN = 60 * 1000
let clock = 1_900_000_000_000

// Fresh world for each scenario.
function world(extra = {}) {
  clock += 24 * 60 * MIN
  const log = []
  globalThis.__authTest = {
    log, admins: [], customers: [], orders: [],
    failSign: false, failCookie: false, dbError: false, updateError: false,
    ...extra,
  }
  const inner = createMemoryStore(() => clock)
  const spy = {
    acquire: async (r) => { log.push('acquire'); return inner.acquire(r) },
    release: async (r) => {
      if (globalThis.__authTest.releaseThrows) throw new Error('redis release exploded')
      log.push(r.some((x) => x.onSuccess === 'reset') ? 'succeed' : 'abort')
      return inner.release(r)
    },
  }
  lim.__setRateLimitStoreForTests(spy)
  return globalThis.__authTest
}

let ipSeq = 0
const freshIp = () => `198.51.100.${(++ipSeq % 250) + 1}`

async function post(route, body, ip = '203.0.113.50') {
  const req = new NextRequest('https://example.test/api', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
    body: JSON.stringify(body),
  })
  const res = await route.POST(req)
  return { status: res.status, body: await res.json(), headers: res.headers, res }
}

// Routes log expected errors (failed session, ambiguity…). Keep test output
// readable: swallow them by default; captureErrors() records them for asserts.
console.error = () => {}

// Capture console.error output of a block.
async function captureErrors(fn) {
  const orig = console.error
  const lines = []
  console.error = (...a) => lines.push(a.map(String).join(' '))
  try { return { result: await fn(), lines } } finally { console.error = orig }
}

const ADMIN = 'admin@tapis.com'
const adminRow = (email = ADMIN, pw = 'correct-horse') => ({ id: `adm_${email}`, email, passwordHash: `hash:${pw}` })
const loginBody = (password, email = ADMIN) => ({ email, password })

// ───────────────────────────────────────────────────────────────────────────
section('Admin login: limiter reset happens only AFTER the session exists')
{
  const w = world({ admins: [adminRow()] })
  const r = await post(adminLogin, loginBody('correct-horse'))
  ok('valid login → 200 with session cookie', r.status === 200 && r.body.ok === true && r.res.cookies.get('s')?.value === 'admin-token')
  ok('order is acquire → verify → sign → cookie → succeed (reset is LAST)',
    JSON.stringify(w.log) === JSON.stringify(['acquire', 'verify', 'sign', 'cookie', 'succeed']), JSON.stringify(w.log))
}
{
  const w = world({ admins: [adminRow()] })
  const ip = freshIp()
  await post(adminLogin, loginBody('wrong'), ip)
  ok('wrong password → 401 and the limiter is never "succeeded"', !w.log.includes('succeed') && !w.log.includes('sign'), JSON.stringify(w.log))
}

section('Admin login: failed session creation can NOT reset brute-force protection')
for (const [label, flag] of [['token signing fails', 'failSign'], ['cookie setting fails', 'failCookie']]) {
  const w = world({ admins: [adminRow()] })
  const ip = freshIp()
  const statuses = []
  for (let i = 0; i < 4; i++) statuses.push((await post(adminLogin, loginBody('wrong'), ip)).status)   // 4 failures banked
  w[flag] = true
  const broken = await post(adminLogin, loginBody('correct-horse'), ip)                                   // right password, no session
  w[flag] = false
  statuses.push(broken.status)
  statuses.push((await post(adminLogin, loginBody('wrong'), ip)).status)                                  // 5th failure still allowed…
  const after = await post(adminLogin, loginBody('wrong'), ip)                                            // …then locked
  statuses.push(after.status)
  ok(`${label}: responds 500 (not a success)`, broken.status === 500 && broken.body.ok === false)
  ok(`${label}: the attempt is refunded, not "succeeded" (no reset)`, w.log.includes('abort') && !w.log.includes('succeed'), JSON.stringify(w.log.slice(-6)))
  ok(`${label}: earlier failures still count → locked after the 5th (statuses ${statuses.join(',')})`,
    JSON.stringify(statuses) === JSON.stringify([401, 401, 401, 401, 500, 401, 429]), JSON.stringify(statuses))
  ok(`${label}: 429 carries Retry-After`, Number(after.headers.get('Retry-After')) > 0)
}
{
  // The reset is unconditional on success — but ONLY for real successes.
  const w = world({ admins: [adminRow()] })
  const ip = freshIp()
  for (let i = 0; i < 4; i++) await post(adminLogin, loginBody('wrong'), ip)
  await post(adminLogin, loginBody('correct-horse'), ip)
  const s = []
  for (let i = 0; i < 6; i++) s.push((await post(adminLogin, loginBody('wrong'), ip)).status)
  ok('a real success still clears the pair counter (5 fresh attempts, then locked)', JSON.stringify(s) === JSON.stringify([401, 401, 401, 401, 401, 429]), JSON.stringify(s))
  void w
}

section('Admin login: limiter hiccups never break a valid login')
{
  const w = world({ admins: [adminRow()], releaseThrows: true })
  const { result, lines } = await captureErrors(() => post(adminLogin, loginBody('correct-horse')))
  ok('valid login still succeeds when the limiter release throws', result.status === 200 && result.body.ok === true)
  ok('…and the failure is logged (non-fatal)', lines.some((l) => /release after success failed \(non-fatal\)/.test(l)), lines.join('|'))
  void w
}

section('Admin login: database errors are refunded, never counted')
{
  const w = world({ admins: [adminRow()], dbError: true })
  const ip = freshIp()
  const out = []
  const { lines } = await captureErrors(async () => { for (let i = 0; i < 7; i++) out.push((await post(adminLogin, loginBody('whatever'), ip)).status) })
  ok('7 DB-outage attempts all return 500 (never 429)', out.every((s) => s === 500), out.join(','))
  w.dbError = false
  const first = await post(adminLogin, loginBody('correct-horse'), ip)
  ok('after recovery the user still has a full allowance', first.status === 200)
  void lines
}

section('Admin login: duplicate emails differing only by case — fail closed, never guess')
{
  const w = world({ admins: [adminRow('Admin@Tapis.com', 'old-password'), adminRow('admin@tapis.com', 'new-password')] })
  const { result: a, lines } = await captureErrors(() => post(adminLogin, loginBody('old-password', 'ADMIN@tapis.com'), freshIp()))
  const b = await post(adminLogin, loginBody('new-password', 'admin@tapis.com'), freshIp())
  ok('neither duplicate can log in (the oldest/first is NOT silently chosen)', a.status === 401 && b.status === 401 && !w.log.includes('sign'))
  ok('response is the same generic message as a wrong password', a.body.error === 'Incorrect email or password.')
  ok('the condition is logged loudly with a fingerprint, never the address',
    lines.some((l) => /2 admin accounts match email fingerprint [0-9a-f]{12}/.test(l)) && lines.every((l) => !/tapis\.com/i.test(l)), lines.join('|'))
  ok('the refused attempt is still counted toward the limit', !w.log.includes('succeed'))
}
{
  const w = world({ admins: [adminRow('Admin@Tapis.com')] })
  const r = await post(adminLogin, loginBody('correct-horse', '  admin@TAPIS.com '))
  ok('a single admin stored with different casing still logs in (case-insensitive, trimmed)', r.status === 200)
  void w
}

section('Admin login: no account-existence oracle')
{
  const w = world({ admins: [adminRow()] })
  const known = await post(adminLogin, loginBody('wrong'), freshIp())
  const before = w.log.filter((x) => x === 'verify').length
  const unknown = await post(adminLogin, loginBody('wrong', 'nobody@tapis.com'), freshIp())
  ok('unknown email gets the identical 401 body', unknown.status === 401 && JSON.stringify(unknown.body) === JSON.stringify(known.body))
  ok('a full password check (bcrypt/dummy) still runs for an unknown email (constant work)', w.log.filter((x) => x === 'verify').length === before + 1)
}

section('Admin login: 429 + Retry-After + clear message')
{
  world({ admins: [adminRow()] })
  const ip = freshIp()
  for (let i = 0; i < 5; i++) await post(adminLogin, loginBody('wrong'), ip)
  const blocked = await post(adminLogin, loginBody('correct-horse'), ip)
  ok('6th attempt (even with the RIGHT password) is refused with 429', blocked.status === 429)
  ok('Retry-After is present and ≤ 900s', Number(blocked.headers.get('Retry-After')) > 0 && Number(blocked.headers.get('Retry-After')) <= 900)
  ok('message says how long to wait', /try again in about \d+ minutes?\./.test(blocked.body.error), blocked.body.error)
  const otherIp = await post(adminLogin, loginBody('correct-horse'), freshIp())
  ok('the same admin from another IP is NOT locked out', otherIp.status === 200)
}

section('Namespaces at route level: customer & order-lookup failures never touch admin login')
{
  const w = world({
    admins: [adminRow()],
    customers: [{ id: 'c1', email: 'buyer@x.com', passwordHash: 'hash:pw' }],
    orders: [{ orderNumber: 'TGI-1', customerId: 'c1', id: 'o1' }],
  })
  const ip = freshIp()
  for (let i = 0; i < 12; i++) await post(customerLogin, loginBody('wrong', `buyer${i}@x.com`), ip)
  for (let i = 0; i < 8; i++) await post(orderLookup, { orderNumber: `TGI-${i + 50}`, email: 'buyer@x.com' }, ip)
  for (let i = 0; i < 7; i++) await post(customerLogin, loginBody('wrong', ADMIN), ip)
  const adminOk = await post(adminLogin, loginBody('correct-horse'), ip)
  ok('admin login from the same IP and for the same email still works', adminOk.status === 200)
  void w
}

// ───────────────────────────────────────────────────────────────────────────
section('Customer login: same ordering and duplicate policy')
{
  const w = world({ customers: [{ id: 'c1', email: 'buyer@x.com', passwordHash: 'hash:pw' }] })
  const r = await post(customerLogin, loginBody('pw', 'Buyer@X.com'))
  ok('valid customer login order is acquire → verify → sign → cookie → succeed',
    r.status === 200 && JSON.stringify(w.log) === JSON.stringify(['acquire', 'verify', 'sign', 'cookie', 'succeed']), JSON.stringify(w.log))
}
{
  const w = world({ customers: [{ id: 'c1', email: 'buyer@x.com', passwordHash: 'hash:pw' }] })
  const ip = freshIp()
  const s = []
  for (let i = 0; i < 4; i++) s.push((await post(customerLogin, loginBody('wrong', 'buyer@x.com'), ip)).status)
  w.failSign = true
  s.push((await post(customerLogin, loginBody('pw', 'buyer@x.com'), ip)).status)
  w.failSign = false
  s.push((await post(customerLogin, loginBody('wrong', 'buyer@x.com'), ip)).status)
  s.push((await post(customerLogin, loginBody('wrong', 'buyer@x.com'), ip)).status)
  ok('customer: failed session creation does not reset the counter', JSON.stringify(s) === JSON.stringify([401, 401, 401, 401, 500, 401, 429]), JSON.stringify(s))
}
{
  const w = world({ customers: [{ id: 'c1', email: 'Buyer@x.com', passwordHash: 'hash:a' }, { id: 'c2', email: 'buyer@x.com', passwordHash: 'hash:b' }] })
  const { result, lines } = await captureErrors(() => post(customerLogin, loginBody('a', 'buyer@x.com'), freshIp()))
  ok('customer: duplicate emails fail closed', result.status === 401 && !w.log.includes('sign'))
  ok('customer: ambiguity logged without the address', lines.some((l) => /2 customers match email fingerprint/.test(l)) && lines.every((l) => !/x\.com/i.test(l)))
}

section('Order lookup: same ordering rules')
{
  const w = world({ customers: [{ id: 'c1', email: 'buyer@x.com' }], orders: [{ orderNumber: 'TGI-1', customerId: 'c1', id: 'o1' }] })
  const r = await post(orderLookup, { orderNumber: 'TGI-1', email: 'BUYER@x.com' })
  ok('valid lookup order is acquire → sign → cookie → succeed', r.status === 200 && JSON.stringify(w.log) === JSON.stringify(['acquire', 'sign', 'cookie', 'succeed']), JSON.stringify(w.log))
}
for (const [label, flag] of [['token signing fails', 'failSign'], ['cookie setting fails', 'failCookie']]) {
  const w = world({ customers: [{ id: 'c1', email: 'buyer@x.com' }], orders: [{ orderNumber: 'TGI-1', customerId: 'c1', id: 'o1' }] })
  const ip = freshIp()
  const s = []
  for (let i = 0; i < 4; i++) s.push((await post(orderLookup, { orderNumber: 'TGI-1', email: 'wrong@x.com' }, ip)).status)
  w[flag] = true
  s.push((await post(orderLookup, { orderNumber: 'TGI-1', email: 'buyer@x.com' }, ip)).status)
  w[flag] = false
  s.push((await post(orderLookup, { orderNumber: 'TGI-1', email: 'wrong@x.com' }, ip)).status)
  s.push((await post(orderLookup, { orderNumber: 'TGI-1', email: 'wrong@x.com' }, ip)).status)
  ok(`order lookup: ${label} does not reset the counter`, JSON.stringify(s) === JSON.stringify([401, 401, 401, 401, 500, 401, 429]), JSON.stringify(s))
}

section('Password change: counters cleared only after the new password is STORED')
{
  const w = world({ customers: [{ id: 'cust_pw', email: 'b@x.com', passwordHash: 'hash:oldpassword' }] })
  const body = { currentPassword: 'oldpassword', password: 'brand-new-pass', confirmPassword: 'brand-new-pass' }
  const r = await post(passwordRoute, body)
  ok('success order is acquire → verify → update → succeed', r.status === 200 && JSON.stringify(w.log) === JSON.stringify(['acquire', 'verify', 'update', 'succeed']), JSON.stringify(w.log))
}
{
  const w = world({ customers: [{ id: 'cust_pw', email: 'b@x.com', passwordHash: 'hash:oldpassword' }] })
  const bad = { currentPassword: 'nope-nope', password: 'brand-new-pass', confirmPassword: 'brand-new-pass' }
  const good = { currentPassword: 'oldpassword', password: 'brand-new-pass', confirmPassword: 'brand-new-pass' }
  const s = []
  for (let i = 0; i < 4; i++) s.push((await post(passwordRoute, bad)).status)
  w.updateError = true
  s.push((await captureErrors(() => post(passwordRoute, good))).result.status)
  w.updateError = false
  s.push((await post(passwordRoute, bad)).status)
  const last = await post(passwordRoute, bad)
  s.push(last.status)
  ok('storage failure → 500, attempt refunded, earlier failures NOT cleared', JSON.stringify(s) === JSON.stringify([401, 401, 401, 401, 500, 401, 429]), JSON.stringify(s))
  ok('429 includes Retry-After', Number(last.headers.get('Retry-After')) > 0)
}
{
  const w = world({ customers: [{ id: 'cust_pw', email: 'b@x.com', passwordHash: null }] })
  const r = await post(passwordRoute, { password: 'brand-new-pass', confirmPassword: 'brand-new-pass' })
  ok('first-time password setup is not rate limited (nothing to guess)', r.status === 200 && !w.log.includes('acquire'))
}

section('Admin password-reset request: same duplicate policy')
{
  const w = world({ admins: [adminRow('Admin@Tapis.com')] })
  const r = await post(resetRequest, { email: 'admin@tapis.com' }, freshIp())
  ok('mixed-case stored admin: reset email goes to the stored address', JSON.stringify(w.log.filter((x) => x.startsWith('email:'))) === JSON.stringify(['email:Admin@Tapis.com']), JSON.stringify(w.log))
  ok('reply is the generic message', r.status === 200 && /If an admin account exists/.test(r.body.message))
}
{
  const w = world({ admins: [adminRow('Admin@Tapis.com'), adminRow('admin@tapis.com')] })
  const { result, lines } = await captureErrors(() => post(resetRequest, { email: 'admin@tapis.com' }, freshIp()))
  ok('duplicates: NO reset token is created and NO email is sent', !w.log.some((x) => x.startsWith('email:') || x === 'reset-token-created'), JSON.stringify(w.log))
  ok('duplicates: the reply is indistinguishable (generic) and the problem is logged', result.status === 200 && /If an admin account exists/.test(result.body.message) && lines.some((l) => /password reset refused: 2 admin accounts/.test(l)))
}

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail === 0 ? 0 : 1)
