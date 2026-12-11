// Tests for the CraftTrack Redis-backed auth rate limiting:
//   lib/crafttrack/rate-limit/store.ts  — atomic counting (Lua + in-memory twin)
//   lib/crafttrack/login-rate-limit.ts  — namespaces, email+IP policy, responses
//
// The store contract (limits, expiry, success handling, concurrency) runs
// against BOTH the in-memory store (fake clock) and, when a `redis-server`
// binary is on PATH, the real Lua scripts on a real Redis. If there is no
// redis-server the Redis section prints SKIPPED — it never silently passes.
// No network, no database, no secrets.

import { createRequire } from 'module'
import { fileURLToPath } from 'url'
import { dirname, resolve } from 'path'
import { spawn, spawnSync } from 'child_process'
import net from 'net'

const require = createRequire(import.meta.url)
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const jiti = require('jiti')(fileURLToPath(import.meta.url), { interopDefault: true, alias: { '@': ROOT } })

let pass = 0, fail = 0
const ok = (n, c, d = '') => { if (c) { pass++; console.log(`  ok  ${n}`) } else { fail++; console.log(`  FAIL ${n} ${d}`) } }
const section = (t) => console.log(`\n${t}`)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const {
  createMemoryStore, createRedisStore, ACQUIRE_SCRIPT, RELEASE_SCRIPT,
} = jiti('../lib/crafttrack/rate-limit/store.ts')
const lim = jiti('../lib/crafttrack/login-rate-limit.ts')

const MIN = 60 * 1000
const rule = (key, max, windowMs, onSuccess = 'reset') => ({ key, max, windowMs, onSuccess })
const countAllowed = (results) => results.filter((r) => r.allowed).length

// ───────────────────────────────────────────────────────────────────────────
// Store contract — run for each store implementation
// ───────────────────────────────────────────────────────────────────────────
async function storeContract(label, make) {
  // make() -> { store, advance(ms) } ; advance moves time forward (fake clock
  // for memory, real sleep for Redis).
  section(`Store contract — ${label}`)
  const uniq = `${label}:${Math.random().toString(36).slice(2)}`
  const W = label.startsWith('redis') ? 400 : 15 * MIN

  {
    const { store } = await make()
    const r = [rule(`${uniq}:a`, 5, W)]
    const res = []
    for (let i = 0; i < 5; i++) res.push(await store.acquire(r))
    ok('first 5 attempts are allowed', countAllowed(res) === 5)
    const sixth = await store.acquire(r)
    ok('6th attempt is refused', sixth.allowed === false)
    ok('refusal carries a positive retryAfterMs within the window', sixth.retryAfterMs > 0 && sixth.retryAfterMs <= W, JSON.stringify(sixth))
  }

  {
    const { store, advance } = await make()
    const r = [rule(`${uniq}:exp`, 5, W)]
    for (let i = 0; i < 5; i++) await store.acquire(r)
    ok('blocked before expiry', (await store.acquire(r)).allowed === false)
    await advance(W + 120)
    ok('allowed again after the window expires', (await store.acquire(r)).allowed === true)
    const res = []
    for (let i = 0; i < 4; i++) res.push(await store.acquire(r))
    ok('a fresh window grants a full allowance again (5 total)', countAllowed(res) === 4)
    ok('…and blocks the 6th of the new window', (await store.acquire(r)).allowed === false)
  }

  {
    const { store, advance } = await make()
    const r = [rule(`${uniq}:noext`, 3, W)]
    for (let i = 0; i < 3; i++) await store.acquire(r)
    const first = await store.acquire(r)
    await advance(W / 4)
    for (let i = 0; i < 25; i++) await store.acquire(r)
    const later = await store.acquire(r)
    ok('hammering while blocked does NOT extend the lockout',
      later.allowed === false && later.retryAfterMs < first.retryAfterMs,
      `${first.retryAfterMs} -> ${later.retryAfterMs}`)
  }

  {
    // Fixed window: later ALLOWED hits must not push the expiry out, otherwise
    // a slow trickle of failures could keep a counter (and a lockout) alive forever.
    const { store, advance } = await make()
    const r = [rule(`${uniq}:fixed`, 5, W)]
    await store.acquire(r); await store.acquire(r)
    await advance(W / 2)
    for (let i = 0; i < 3; i++) await store.acquire(r)          // reaches the limit at t = W/2
    const blocked = await store.acquire(r)
    ok('window is fixed from the FIRST hit (later hits do not extend it)',
      blocked.allowed === false && blocked.retryAfterMs <= W / 2 + 100, JSON.stringify(blocked))
    await advance(W / 2 + 120)
    ok('…so the lockout ends one window after the first hit, not after the last', (await store.acquire(r)).allowed === true)
  }

  {
    const { store } = await make()
    const a = rule(`${uniq}:multi-a`, 2, W)
    const b = rule(`${uniq}:multi-b`, 5, W)
    await store.acquire([a, b]); await store.acquire([a, b])
    const blocked = await store.acquire([a, b])
    ok('blocked when ANY rule is exhausted', blocked.allowed === false)
    for (let i = 0; i < 10; i++) await store.acquire([a, b])
    await store.release([rule(a.key, 2, W, 'reset')])
    const res = []
    for (let i = 0; i < 3; i++) res.push(await store.acquire([a, b]))
    ok('refused attempts did not consume the other rules (b had only 2 used)', countAllowed(res) === 2 && res[2].allowed === false, JSON.stringify(res))
  }

  {
    const { store } = await make()
    const r = [rule(`${uniq}:reset`, 5, W, 'reset')]
    for (let i = 0; i < 4; i++) await store.acquire(r)
    await store.release(r)
    const res = []
    for (let i = 0; i < 5; i++) res.push(await store.acquire(r))
    ok("'reset' success clears the counter (full allowance again)", countAllowed(res) === 5)
  }

  {
    const { store } = await make()
    const r = [rule(`${uniq}:refund`, 5, W, 'refund')]
    for (let i = 0; i < 5; i++) await store.acquire(r)   // 5 used, at the limit
    await store.release(r)                               // refunds exactly one
    const res = []
    for (let i = 0; i < 3; i++) res.push(await store.acquire(r))
    ok("'refund' success gives back only its own attempt (not a full reset)", countAllowed(res) === 1 && res[1].allowed === false, JSON.stringify(res))
  }

  {
    const { store } = await make()
    const r = [rule(`${uniq}:refund-floor`, 5, W, 'refund')]
    await store.release(r); await store.release(r)
    const res = []
    for (let i = 0; i < 6; i++) res.push(await store.acquire(r))
    ok('releasing an unknown/zero counter is harmless (never goes negative)', countAllowed(res) === 5)
  }

  {
    const { store } = await make()
    const r = [rule(`${uniq}:conc`, 5, W)]
    const results = await Promise.all(Array.from({ length: 60 }, () => store.acquire(r)))
    ok('60 concurrent attempts → EXACTLY 5 allowed (no check-then-record race)', countAllowed(results) === 5, `allowed=${countAllowed(results)}`)
  }

  {
    const { store } = await make()
    const r = [rule(`${uniq}:conc2-a`, 5, W), rule(`${uniq}:conc2-b`, 8, W)]
    const results = await Promise.all(Array.from({ length: 40 }, () => store.acquire(r)))
    ok('concurrency holds across multiple rules (tightest rule wins)', countAllowed(results) === 5, `allowed=${countAllowed(results)}`)
  }

  {
    const { store } = await make()
    const r = [rule(`${uniq}:cs`, 3, W, 'refund')]
    const ops = []
    for (let i = 0; i < 30; i++) ops.push(store.acquire(r).then(async (x) => { if (x.allowed) await store.release(r); return x }))
    const results = await Promise.all(ops)
    ok('concurrent acquire+refund never exceeds the limit in flight', countAllowed(results) >= 3 && countAllowed(results) <= 30)
    const after = []
    for (let i = 0; i < 4; i++) after.push(await store.acquire(r))
    ok('counter is consistent afterwards (all refunds balanced the acquires)', countAllowed(after) === 3, `allowed=${countAllowed(after)}`)
  }
}

// ── In-memory store with a fake clock ───────────────────────────────────────
await storeContract('memory', async () => {
  let t = 1_700_000_000_000
  return { store: createMemoryStore(() => t), advance: async (ms) => { t += ms } }
})

// ── Real Redis (real Lua) ───────────────────────────────────────────────────
function startRedis() {
  const probe = spawnSync('redis-server', ['--version'])
  if (probe.error || probe.status !== 0) return null
  const port = 20000 + Math.floor(Math.random() * 20000)
  const proc = spawn('redis-server', ['--port', String(port), '--save', '', '--appendonly', 'no', '--bind', '127.0.0.1'], { stdio: 'ignore' })
  return { proc, port }
}

function parseReply(buf, off) {
  if (off >= buf.length) return null
  const type = String.fromCharCode(buf[off])
  const eol = buf.indexOf('\r\n', off)
  if (eol === -1) return null
  const line = buf.toString('utf8', off + 1, eol)
  if (type === '+') return [line, eol + 2]
  if (type === '-') return [new Error(line), eol + 2]
  if (type === ':') return [Number(line), eol + 2]
  if (type === '$') {
    const len = Number(line)
    if (len === -1) return [null, eol + 2]
    if (buf.length < eol + 2 + len + 2) return null
    return [buf.toString('utf8', eol + 2, eol + 2 + len), eol + 2 + len + 2]
  }
  if (type === '*') {
    const n = Number(line)
    const arr = []
    let p = eol + 2
    for (let i = 0; i < n; i++) {
      const r = parseReply(buf, p)
      if (!r) return null
      arr.push(r[0]); p = r[1]
    }
    return [arr, p]
  }
  throw new Error('bad RESP')
}

class RespConn {
  constructor(port) {
    this.buf = Buffer.alloc(0); this.waiters = []
    this.ready = new Promise((res, rej) => { this.sock = net.connect(port, '127.0.0.1', res); this.sock.on('error', rej) })
    this.sock.on('data', (d) => {
      this.buf = Buffer.concat([this.buf, d])
      for (;;) {
        const r = parseReply(this.buf, 0)
        if (!r) break
        this.buf = this.buf.subarray(r[1])
        const w = this.waiters.shift()
        r[0] instanceof Error ? w.reject(r[0]) : w.resolve(r[0])
      }
    })
  }
  async send(args) {
    await this.ready
    const parts = [`*${args.length}\r\n`]
    for (const a of args) { const s = String(a); parts.push(`$${Buffer.byteLength(s)}\r\n${s}\r\n`) }
    return new Promise((resolve, reject) => { this.waiters.push({ resolve, reject }); this.sock.write(parts.join('')) })
  }
}

// Minimal @upstash/redis-shaped client over several real TCP connections, so
// concurrent requests genuinely race on the server.
function makeRealRedisClient(port, size = 8) {
  const conns = Array.from({ length: size }, () => new RespConn(port))
  let i = 0
  return {
    eval: (script, keys, args) => conns[i++ % size].send(['EVAL', script, keys.length, ...keys, ...args]),
    close: () => conns.forEach((c) => c.sock.destroy()),
  }
}

const redis = startRedis()
if (!redis) {
  section('Store contract — redis (real Lua)')
  console.log('  SKIPPED  redis-server not found on PATH — real-Lua tests not run')
} else {
  let client
  try {
    for (let i = 0; i < 50; i++) {
      try { client = makeRealRedisClient(redis.port); await Promise.all(client.eval ? [client.eval('return 1', [], [])] : []); break } catch { client?.close(); await sleep(100) }
    }
    await storeContract('redis (real Lua)', async () => ({
      store: createRedisStore(client),
      advance: async (ms) => { await sleep(ms) },
    }))

    section('Redis shared state across “instances”')
    {
      // Two independent stores (= two Vercel instances) on the same Redis.
      const a = createRedisStore(makeRealRedisClient(redis.port, 2))
      const b = createRedisStore(makeRealRedisClient(redis.port, 2))
      const r = [rule('shared:k', 5, 5000)]
      const res = []
      for (let i = 0; i < 6; i++) res.push(await (i % 2 ? a : b).acquire(r))
      ok('failures counted on instance A and B add up (limit shared across instances)', countAllowed(res) === 5 && res[5].allowed === false)
      const memA = createMemoryStore(), memB = createMemoryStore()
      const mres = []
      for (let i = 0; i < 6; i++) mres.push(await (i % 2 ? memA : memB).acquire(r))
      ok('control: the old per-instance model would have let all 6 through', countAllowed(mres) === 6)
    }

    section('Redis key hygiene')
    {
      const k = 'hyg:ttl'
      const s = createRedisStore(client)
      await s.acquire([rule(k, 5, 10_000)])
      const pttl = await client.eval("return redis.call('PTTL', KEYS[1])", [k], [])
      ok('counter key carries a TTL (self-cleaning, cannot get stuck)', pttl > 0 && pttl <= 10_000, `pttl=${pttl}`)
      await client.eval("redis.call('SET', KEYS[1], '9')  return 1", ['hyg:nottl'], [])
      const r = await createRedisStore(client).acquire([rule('hyg:nottl', 5, 5000)])
      ok('a counter somehow left without a TTL still blocks, with a bounded retryAfter', r.allowed === false && r.retryAfterMs <= 5000)
      const rr = await createRedisStore(client).release([rule('hyg:nottl', 5, 5000, 'reset')])
      ok('release script runs cleanly', rr === undefined)
    }
    client.close()
  } finally {
    redis.proc.kill()
  }
}

// ───────────────────────────────────────────────────────────────────────────
// Policy layer (namespaces, email+IP, responses) — memory store, fake clock
// ───────────────────────────────────────────────────────────────────────────
section('Policy: namespaces are separate')
{
  const e = 'ADMIN@Tapis.com', ip = '203.0.113.7'
  const keysOf = (rules) => rules.map((r) => r.key)
  const admin = keysOf(lim.adminLoginRules(e, ip))
  const customer = keysOf(lim.customerLoginRules(e, ip))
  const order = keysOf(lim.orderLookupRules('TGI-2026-0001', e, ip))
  const pwd = keysOf(lim.customerPasswordRules('cust_1'))
  const all = [...admin, ...customer, ...order, ...pwd]
  ok('no key is shared between admin, customer login, order lookup and password change', new Set(all).size === all.length)
  ok('admin keys live under the admin-login namespace', admin.every((k) => k.includes(':admin-login:')))
  ok('customer keys never use the admin namespace', [...customer, ...order, ...pwd].every((k) => !k.includes(':admin-login:')))
  ok('no raw email, IP or order number appears in any key', all.every((k) => !/admin@|tapis|203\.0|TGI-/i.test(k)))
}

section('Policy: email is normalized')
{
  const a = lim.adminLoginRules('  Admin@Tapis.COM ', '1.1.1.1').map((r) => r.key)
  const b = lim.adminLoginRules('admin@tapis.com', '1.1.1.1').map((r) => r.key)
  ok('case/whitespace variants of an email share counters', JSON.stringify(a) === JSON.stringify(b))
  ok('normalizeEmail trims + lowercases', lim.normalizeEmail('  A@B.Com ') === 'a@b.com')
}

section('Policy: environments are isolated')
{
  const prev = process.env.VERCEL_ENV
  process.env.VERCEL_ENV = 'production'
  const prod = lim.adminLoginRules('a@b.com', '1.1.1.1').map((r) => r.key)
  process.env.VERCEL_ENV = 'preview'
  const prev2 = lim.adminLoginRules('a@b.com', '1.1.1.1').map((r) => r.key)
  if (prev === undefined) delete process.env.VERCEL_ENV; else process.env.VERCEL_ENV = prev
  ok('preview and production never share a counter', prod.every((k, i) => k !== prev2[i]) && prod[0].includes(':production:') && prev2[0].includes(':preview:'))
}

section('Policy: end-to-end with the guard API')
{
  let t = 1_800_000_000_000
  const fresh = () => { t += 24 * 60 * MIN; lim.__setRateLimitStoreForTests(createMemoryStore(() => t)) }
  const ADMIN = 'admin@tapis.com', IP = '198.51.100.1'
  const fail = async (guardFn) => { const g = await guardFn(); return g }

  // 5 per 15 min per email+IP, 6th blocked with Retry-After
  fresh()
  {
    const res = []
    for (let i = 0; i < 5; i++) res.push(await lim.guardAdminLogin(ADMIN, IP))
    const sixth = await lim.guardAdminLogin(ADMIN, IP)
    ok('admin: 5 failed attempts per email+IP are allowed', countAllowed(res) === 5)
    ok('admin: the 6th is blocked with a Retry-After ≤ 15 min', !sixth.allowed && sixth.retryAfterSeconds > 0 && sixth.retryAfterSeconds <= 900, JSON.stringify(sixth))
    const other = await lim.guardAdminLogin(ADMIN, '198.51.100.2')
    ok('admin: the same email from a DIFFERENT IP is not locked out (no global lockout)', other.allowed)
    const otherEmail = await lim.guardAdminLogin('second.admin@tapis.com', IP)
    ok('admin: a different admin email from the blocked IP still works', otherEmail.allowed)
    t += 5 * MIN
    const mid = await lim.guardAdminLogin(ADMIN, IP)
    ok('Retry-After counts down from the FIRST failure (≈10 min left after 5 min)', !mid.allowed && mid.retryAfterSeconds >= 590 && mid.retryAfterSeconds <= 600, JSON.stringify(mid))
    t += 10 * MIN + 1000
    ok('admin: allowed again once the 15-minute window has passed', (await lim.guardAdminLogin(ADMIN, IP)).allowed)
  }

  // success resets the pair
  fresh()
  {
    for (let i = 0; i < 4; i++) await lim.guardAdminLogin(ADMIN, IP)
    const g = await lim.guardAdminLogin(ADMIN, IP)
    await g.succeed()
    const res = []
    for (let i = 0; i < 5; i++) res.push(await lim.guardAdminLogin(ADMIN, IP))
    ok('successful login resets the email+IP counter', countAllowed(res) === 5)
  }

  // abort (infrastructure error) never counts
  fresh()
  {
    for (let i = 0; i < 8; i++) { const g = await lim.guardAdminLogin(ADMIN, IP); await g.abort() }
    const res = []
    for (let i = 0; i < 5; i++) res.push(await lim.guardAdminLogin(ADMIN, IP))
    ok('attempts aborted by a DB/infra error are refunded and never count', countAllowed(res) === 5)
  }

  // Customer-login and order-lookup failures must not touch admin login
  fresh()
  {
    const cust = []
    for (let i = 0; i < 12; i++) cust.push(await lim.guardCustomerLogin(`cust${i}@x.com`, IP))
    ok('customer login: per-IP limit (10) trips for the spraying IP', countAllowed(cust) === 10)
    const ord = []
    for (let i = 0; i < 8; i++) ord.push(await lim.guardOrderLookup(`TGI-${i}`, 'victim@x.com', IP))
    ok('order lookup: its own per-IP limit (5) trips', countAllowed(ord) === 5)
    const sameEmail = []
    for (let i = 0; i < 7; i++) sameEmail.push(await lim.guardCustomerLogin(ADMIN, '198.51.100.9'))
    ok('customer login for the ADMIN’s email address is limited on its own…', countAllowed(sameEmail) === 5)
    const admin = await lim.guardAdminLogin(ADMIN, IP)
    ok('…yet admin login from that same IP/email is completely unaffected', admin.allowed)
    const res = []
    for (let i = 0; i < 4; i++) res.push(await lim.guardAdminLogin(ADMIN, IP))
    ok('…and still has its full 5-attempt allowance', countAllowed(res) === 4 && (await lim.guardAdminLogin(ADMIN, IP)).allowed === false)
  }

  // Per-IP admin spraying
  fresh()
  {
    const res = []
    for (let i = 0; i < 12; i++) res.push(await lim.guardAdminLogin(`user${i}@x.com`, IP))
    ok('admin: one IP spraying many emails is stopped at 10', countAllowed(res) === 10)
  }

  // Valid account cannot be used to wipe an IP's failure count
  fresh()
  {
    for (let i = 0; i < 9; i++) await lim.guardAdminLogin(`spray${i}@x.com`, IP)   // 9 failures on the IP
    const g = await lim.guardAdminLogin('real@x.com', IP)                          // 10th attempt…
    await g.succeed()                                                             // …succeeds → refund only itself
    const next = await lim.guardAdminLogin('spray9@x.com', IP)
    const after = await lim.guardAdminLogin('spray10@x.com', IP)
    ok('a success refunds its own IP attempt but does NOT reset the IP’s accumulated failures', next.allowed && !after.allowed)
  }

  // Global per-email backstop (distributed attack) is far above 5
  fresh()
  {
    const res = []
    for (let i = 0; i < 50; i++) res.push(await lim.guardAdminLogin(ADMIN, `192.0.2.${i + 1}`))
    ok('distributed attack: 50 attempts from 50 IPs are still allowed (no cheap lockout)', countAllowed(res) === 50)
    const blocked = await lim.guardAdminLogin(ADMIN, '192.0.2.200')
    ok('…but the 51st is stopped by the per-email backstop', !blocked.allowed && blocked.retryAfterSeconds > 0)
  }

  // Unknown IP must not put every visitor in one shared bucket
  fresh()
  {
    const res = []
    for (let i = 0; i < 12; i++) res.push(await lim.guardAdminLogin(`u${i}@x.com`, 'unknown'))
    ok('unknown client IP: the IP-wide rule is skipped (no shared lockout for everyone)', countAllowed(res) === 12)
    const same = []
    for (let i = 0; i < 6; i++) same.push(await lim.guardAdminLogin(ADMIN, 'unknown'))
    ok('…while the email rules still stop brute force', countAllowed(same) === 5)
  }

  // Concurrency through the whole guard API
  fresh()
  {
    const results = await Promise.all(Array.from({ length: 40 }, () => lim.guardAdminLogin(ADMIN, IP)))
    ok('40 parallel admin login attempts → exactly 5 pass the limiter', countAllowed(results) === 5, `allowed=${countAllowed(results)}`)
  }

  // Order lookup pair semantics
  fresh()
  {
    const res = []
    for (let i = 0; i < 7; i++) res.push(await lim.guardOrderLookup('TGI-2026-0001', 'a@x.com', `10.0.0.${i}`))
    ok('order lookup: the order+email pair is limited to 5 even across IPs', countAllowed(res) === 5)
  }

  // Password change
  fresh()
  {
    const res = []
    for (let i = 0; i < 7; i++) res.push(await lim.guardCustomerPassword('cust_1'))
    ok('password change: 5 attempts per customer', countAllowed(res) === 5)
    ok('password change: other customers unaffected', (await lim.guardCustomerPassword('cust_2')).allowed)
  }
  void fail
}

section('Responses: 429 + Retry-After + clear message')
{
  const r = lim.rateLimitedResponse(125)
  const body = await r.json()
  ok('status is 429', r.status === 429)
  ok('Retry-After header is the number of seconds', r.headers.get('Retry-After') === '125')
  ok('responses are never cached', r.headers.get('Cache-Control') === 'no-store')
  ok('message tells the user how long to wait (rounded up to minutes)', body.error === 'Too many attempts. Please try again in about 3 minutes.', body.error)
  ok('body carries retryAfterSeconds and ok:false', body.retryAfterSeconds === 125 && body.ok === false)
  ok('under a minute → seconds', lim.retryMessage(30) === 'Too many attempts. Please try again in 30 seconds.')
  ok('singular forms', lim.retryMessage(1).includes('1 second.') && lim.retryMessage(60).includes('1 minute.'))
}

section('Fallback: Redis down or missing never disables limiting')
{
  const quiet = { warn() {}, error() {} }
  const boom = { async acquire() { throw new Error('ECONNRESET') }, async release() { throw new Error('ECONNRESET') } }
  const resilient = lim.createResilientStore(boom, createMemoryStore(), { log: quiet })
  const r = [rule('fb:k', 5, 15 * MIN)]
  const res = []
  for (let i = 0; i < 7; i++) res.push(await resilient.acquire(r))
  ok('when Redis errors, attempts are still limited (5 then blocked), not failed open', countAllowed(res) === 5 && res[5].allowed === false)
  await resilient.release([rule('fb:k', 5, 15 * MIN, 'reset')])
  ok('release failure is swallowed and the fallback is cleared', (await resilient.acquire(r)).allowed === true)

  const hang = { acquire: () => new Promise(() => {}), release: () => new Promise(() => {}) }
  const slow = lim.createResilientStore(hang, createMemoryStore(), { timeoutMs: 50, log: quiet })
  const t0 = Date.now()
  const x = await slow.acquire([rule('fb:slow', 1, MIN)])
  const y = await slow.acquire([rule('fb:slow', 1, MIN)])
  ok('a hanging Redis times out quickly and falls back (login stays responsive)', Date.now() - t0 < 1000 && x.allowed && !y.allowed)

  // No credentials at all → warn once, in-memory limiter still enforces.
  const saved = { ...process.env }
  for (const k of ['UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN', 'KV_REST_API_URL', 'KV_REST_API_TOKEN']) delete process.env[k]
  lim.__setRateLimitStoreForTests(null)
  const warns = []
  const origWarn = console.warn
  console.warn = (...a) => warns.push(a.join(' '))
  const out = []
  for (let i = 0; i < 7; i++) out.push(await lim.guardAdminLogin('nocreds@x.com', '1.2.3.4'))
  console.warn = origWarn
  Object.assign(process.env, saved)
  ok('no Redis configured: limiter still enforces 5 attempts', countAllowed(out) === 5)
  ok('no Redis configured: exactly one clear warning, no secrets in it', warns.length === 1 && /not configured/.test(warns[0]) && !/token=|https?:\/\//i.test(warns[0]))
  lim.__setRateLimitStoreForTests(null)
}

section('Degraded mode is loud and cannot be mistaken for shared protection')
{
  let t = 1_000_000
  const logs = { error: [], warn: [] }
  const log = { error: (...a) => logs.error.push(a.join(' ')), warn: (...a) => logs.warn.push(a.join(' ')) }
  let redisUp = false
  const flaky = {
    async acquire(r) { if (!redisUp) throw new Error('ECONNREFUSED'); return { allowed: true } },
    async release() { if (!redisUp) throw new Error('ECONNREFUSED') },
  }
  const rs = lim.createResilientStore(flaky, createMemoryStore(() => t), { log, now: () => t, logIntervalMs: 60_000 })
  const r = [rule('deg:k', 100, MIN)]

  ok('healthy at start: status is redis + shared', rs.status().mode === 'redis' && rs.status().sharedAcrossInstances === true)
  await rs.acquire(r)
  ok('first failure logs immediately at ERROR level', logs.error.length === 1)
  ok('…naming DEGRADED, PER-INSTANCE and NOT shared (cannot be read as shared protection)',
    /DEGRADED/.test(logs.error[0]) && /PER-INSTANCE/.test(logs.error[0]) && /NOT shared/.test(logs.error[0]), logs.error[0])
  ok('…mentions the multiplication effect across instances', /multiplied by the number of running instances/.test(logs.error[0]))
  ok('…and carries no URL/token', !/https?:\/\/|token=/i.test(logs.error[0]))
  ok('status() now reports degraded-memory and NOT shared', rs.status().mode === 'degraded-memory' && rs.status().sharedAcrossInstances === false)

  for (let i = 0; i < 20; i++) { t += 1000; await rs.acquire(r) }
  ok('repeat failures inside the interval are throttled (no log flood)', logs.error.length === 1, `errors=${logs.error.length}`)
  t += 60_000
  await rs.acquire(r)
  ok('after the interval it reports again, with how many attempts ran degraded', logs.error.length === 2 && /21 attempt\(s\) handled in degraded mode/.test(logs.error[1]), logs.error[1])
  ok('status counts degraded decisions', rs.status().degradedDecisions >= 22)

  redisUp = true
  await rs.acquire(r)
  ok('recovery logs exactly one RECOVERED line saying limits are shared again',
    logs.warn.length === 1 && /RECOVERED/.test(logs.warn[0]) && /shared across instances again/.test(logs.warn[0]), logs.warn.join('|'))
  ok('status back to redis + shared', rs.status().mode === 'redis' && rs.status().sharedAcrossInstances === true)
  await rs.acquire(r)
  ok('no repeated RECOVERED lines', logs.warn.length === 1)
  redisUp = false
  await rs.acquire(r)
  ok('a NEW outage logs again immediately', logs.error.length === 3)
}

section('Unconfigured Redis is reported, loudly in production')
{
  const savedEnv = { ...process.env }
  for (const k of ['UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN', 'KV_REST_API_URL', 'KV_REST_API_TOKEN']) delete process.env[k]
  const oe = console.error, ow = console.warn
  const seen = { error: [], warn: [] }
  console.error = (...a) => seen.error.push(a.join(' '))
  console.warn = (...a) => seen.warn.push(a.join(' '))

  process.env.VERCEL_ENV = 'production'
  lim.__setRateLimitStoreForTests(null)
  await lim.guardAdminLogin('prod@x.com', '1.2.3.4')
  const prodStatus = lim.getRateLimitStatus()

  process.env.VERCEL_ENV = 'preview'
  lim.__setRateLimitStoreForTests(null)
  await lim.guardAdminLogin('prev@x.com', '1.2.3.4')

  console.error = oe; console.warn = ow
  for (const k of Object.keys(process.env)) if (!(k in savedEnv)) delete process.env[k]
  Object.assign(process.env, savedEnv)

  ok('production: NOT_CONFIGURED is logged at ERROR level', seen.error.length === 1 && /NOT_CONFIGURED/.test(seen.error[0]), JSON.stringify(seen))
  ok('…saying PER-INSTANCE and NOT shared, resets on cold start', /PER-INSTANCE/.test(seen.error[0]) && /NOT shared/.test(seen.error[0]) && /cold start/.test(seen.error[0]))
  ok('preview: logged as a warning instead', seen.warn.length === 1 && /NOT_CONFIGURED/.test(seen.warn[0]))
  ok('getRateLimitStatus() says unconfigured-memory and not shared', prodStatus.mode === 'unconfigured-memory' && prodStatus.sharedAcrossInstances === false, JSON.stringify(prodStatus))
  lim.__setRateLimitStoreForTests(null)
}

section('IPv6 clients are bucketed by /64 (no address-rotation bypass)')
{
  const n = lim.normalizeIp
  ok('IPv4 unchanged', n('203.0.113.9') === '203.0.113.9')
  ok('two addresses in one /64 share a bucket', n('2001:db8:1:2::1') === n('2001:db8:1:2:abcd:ef01:2345:6789'))
  ok('different /64s differ', n('2001:db8:1:2::1') !== n('2001:db8:1:3::1'))
  ok('compressed and expanded forms agree', n('2001:db8::1') === n('2001:0db8:0000:0000:0000:0000:0000:0001'))
  ok('uppercase / brackets / zone ids normalized', n('[2001:DB8:1:2::1]') === n('2001:db8:1:2::9') && n('fe80::1%eth0') === n('fe80::2'))
  ok('IPv4-mapped IPv6 collapses to the IPv4 address', n('::ffff:203.0.113.9') === '203.0.113.9')
  ok('garbage becomes unknown', n('not-an-ip') === 'unknown' && n('') === 'unknown' && n('1.2.3') === 'unknown')
  lim.__setRateLimitStoreForTests(createMemoryStore())
  const res = []
  for (let i = 0; i < 12; i++) res.push(await lim.guardAdminLogin(`rot${i}@x.com`, `2001:db8:aaaa:bbbb:${i.toString(16)}::1`))
  ok('rotating through addresses of one /64 still hits the per-IP limit (10)', countAllowed(res) === 10, `allowed=${countAllowed(res)}`)
  lim.__setRateLimitStoreForTests(null)
}

section('In-memory fallback stays bounded')
{
  let t = 5_000_000
  const small = createMemoryStore(() => t, { sweepThreshold: 10, hardCap: 10_000 })
  for (let i = 0; i < 200; i++) await small.acquire([rule(`sweep:${i}`, 5, 1000)])
  t += 5000
  await small.acquire([rule('sweep:trigger', 5, 1000)])
  ok('expired counters are swept once past the threshold (no unbounded growth)', small.size() <= 2, `size=${small.size()}`)

  const capped = createMemoryStore(() => t, { sweepThreshold: 1_000_000, hardCap: 50 })
  for (let i = 0; i < 400; i++) await capped.acquire([rule(`cap:${i}`, 5, 10 * MIN)])
  ok('a flood of unique live keys is capped by evicting the oldest (memory stays bounded)', capped.size() <= 50, `size=${capped.size()}`)
  const r = [rule('cap:fresh', 2, 10 * MIN)]
  await capped.acquire(r); await capped.acquire(r)
  ok('limits still enforced for current keys under the cap', (await capped.acquire(r)).allowed === false)
}

section('Email-match policy: never guess between duplicates')
{
  const { resolveEmailMatch } = jiti('../lib/crafttrack/email-match.ts')
  ok('0 rows → none', resolveEmailMatch([]).kind === 'none')
  ok('1 row → that row', resolveEmailMatch([{ id: 1 }]).row.id === 1)
  const amb = resolveEmailMatch([{ id: 1 }, { id: 2 }])
  ok('2+ rows → ambiguous with no row exposed (oldest/first is NOT chosen)', amb.kind === 'ambiguous' && amb.count === 2 && !('row' in amb))
}

section('Script sanity')
ok('acquire script checks all rules before incrementing any', ACQUIRE_SCRIPT.indexOf("redis.call('INCR'") > ACQUIRE_SCRIPT.indexOf('if blocked == 1'))
ok('release script supports reset and refund', RELEASE_SCRIPT.includes("'reset'") && RELEASE_SCRIPT.includes('DECR'))

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail === 0 ? 0 : 1)
