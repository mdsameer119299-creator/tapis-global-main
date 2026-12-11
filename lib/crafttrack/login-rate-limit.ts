import { createHash } from 'node:crypto'
import { isIPv4, isIPv6 } from 'node:net'
import { NextResponse } from 'next/server'
import { Redis } from '@upstash/redis'
import { getClientIp } from '@/lib/enquiry-rate-limit'
import {
  createMemoryStore,
  createRedisStore,
  type RateLimitStore,
  type Rule,
} from '@/lib/crafttrack/rate-limit/store'

// Brute-force protection for CraftTrack's authentication endpoints.
//
// Counters live in Upstash Redis so every Vercel instance shares them (the old
// per-process Map meant each lambda had its own counters and a cold start
// wiped them). Each endpoint family owns a separate key namespace, so e.g.
// failed customer logins or order lookups from an IP can never lock an admin
// out of the admin login.
//
// If Redis is not configured, or a call to it fails, we fall back to the
// per-instance in-memory store and log a warning. Rate limiting is never
// switched off.

export { getClientIp }

// ── Policy ───────────────────────────────────────────────────────────────────

export const WINDOW_MS = 15 * 60 * 1000

/** Max attempts per window for the email+IP pair (the "5 per 15 min" rule). */
export const PAIR_MAX_ATTEMPTS = 5
/** Per-IP across all emails — stops one machine spraying many accounts. */
export const IP_MAX_ATTEMPTS = 10
/** Per-email across ALL IPs. A distributed-attack backstop only: deliberately
 * far above the pair limit so a stranger needs ~50 attempts, not 5, to
 * temporarily lock an account out. */
export const EMAIL_MAX_ATTEMPTS = 50

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase()
}

const IP_UNKNOWN = 'unknown'

function expandIpv6(v: string): number[] {
  let s = v
  const lastColon = s.lastIndexOf(':')
  const tail = s.slice(lastColon + 1)
  if (tail.includes('.')) {
    // Embedded IPv4 tail (e.g. 64:ff9b::1.2.3.4) → two hextets.
    const o = tail.split('.').map(Number)
    s = `${s.slice(0, lastColon + 1)}${(((o[0] ?? 0) << 8) | (o[1] ?? 0)).toString(16)}:${(((o[2] ?? 0) << 8) | (o[3] ?? 0)).toString(16)}`
  }
  const [head, rest] = s.split('::')
  const h = head ? head.split(':') : []
  if (rest === undefined) return h.map((x) => parseInt(x, 16))
  const t = rest ? rest.split(':') : []
  const zeros: string[] = Array.from({ length: Math.max(0, 8 - h.length - t.length) }, () => '0')
  return [...h, ...zeros, ...t].map((x) => parseInt(x, 16))
}

/** Canonical client identity for rate limiting. IPv4 stays as-is. IPv6 is
 * bucketed by its /64 — a single subscriber normally owns a whole /64, so
 * without this an attacker could rotate through 2^64 addresses and never hit
 * a per-IP or per-pair limit. IPv4-mapped IPv6 collapses to the IPv4 address.
 * Anything that is not a valid IP becomes 'unknown'. */
export function normalizeIp(raw: string): string {
  let v = raw.trim().toLowerCase()
  if (v.startsWith('[') && v.endsWith(']')) v = v.slice(1, -1)
  const zone = v.indexOf('%')
  if (zone !== -1) v = v.slice(0, zone)
  if (isIPv4(v)) return v
  if (!isIPv6(v)) return IP_UNKNOWN
  const g = expandIpv6(v)
  if (g.length !== 8) return IP_UNKNOWN
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) {
    return `${(g[6] ?? 0) >> 8}.${(g[6] ?? 0) & 255}.${(g[7] ?? 0) >> 8}.${(g[7] ?? 0) & 255}`
  }
  return `${g.slice(0, 4).map((x) => x.toString(16)).join(':')}::/64`
}

/** Short, non-reversible tag for correlating log lines about one email
 * without writing the address itself to the logs. */
export function emailFingerprint(email: string): string {
  return digest(normalizeEmail(email)).slice(0, 12)
}

function environmentName(): string {
  return process.env.VERCEL_ENV || process.env.NODE_ENV || 'development'
}

/** Identifiers are hashed so no email / IP / order number is stored in Redis. */
function digest(...parts: string[]): string {
  return createHash('sha256').update(parts.join('\u0000')).digest('hex').slice(0, 32)
}

// Keys include the deployment environment, so Preview and Production never
// share counters even if they point at the same Redis database.
function key(namespace: string, kind: string, ...parts: string[]): string {
  return `ct:rl:${environmentName()}:${namespace}:${kind}:${digest(...parts)}`
}

export const NAMESPACES = {
  adminLogin: 'admin-login',
  customerLogin: 'customer-login',
  orderLookup: 'order-lookup',
  customerPassword: 'customer-password',
} as const

function loginRules(namespace: string, email: string, ip: string): Rule[] {
  const e = normalizeEmail(email)
  const i = normalizeIp(ip)
  const rules: Rule[] = [
    { key: key(namespace, 'pair', e, i), max: PAIR_MAX_ATTEMPTS, windowMs: WINDOW_MS, onSuccess: 'reset' },
    { key: key(namespace, 'email', e), max: EMAIL_MAX_ATTEMPTS, windowMs: WINDOW_MS, onSuccess: 'reset' },
  ]
  // Without a usable IP every visitor would share one bucket — skip the
  // IP-wide rule rather than lock everyone out together. The pair and email
  // rules still apply.
  if (i !== IP_UNKNOWN) {
    rules.push({ key: key(namespace, 'ip', i), max: IP_MAX_ATTEMPTS, windowMs: WINDOW_MS, onSuccess: 'refund' })
  }
  return rules
}

export function adminLoginRules(email: string, ip: string): Rule[] {
  return loginRules(NAMESPACES.adminLogin, email, ip)
}

export function customerLoginRules(email: string, ip: string): Rule[] {
  return loginRules(NAMESPACES.customerLogin, email, ip)
}

export function orderLookupRules(orderNumber: string, email: string, ip: string): Rule[] {
  const i = normalizeIp(ip)
  const rules: Rule[] = [
    {
      key: key(NAMESPACES.orderLookup, 'pair', orderNumber.trim().toLowerCase(), normalizeEmail(email)),
      max: PAIR_MAX_ATTEMPTS,
      windowMs: WINDOW_MS,
      onSuccess: 'reset',
    },
  ]
  if (i !== IP_UNKNOWN) {
    rules.push({ key: key(NAMESPACES.orderLookup, 'ip', i), max: PAIR_MAX_ATTEMPTS, windowMs: WINDOW_MS, onSuccess: 'refund' })
  }
  return rules
}

export function customerPasswordRules(customerId: string): Rule[] {
  return [
    { key: key(NAMESPACES.customerPassword, 'customer', customerId), max: PAIR_MAX_ATTEMPTS, windowMs: WINDOW_MS, onSuccess: 'reset' },
  ]
}

// ── Store selection (Redis → in-memory fallback) ─────────────────────────────

type Logger = Pick<Console, 'warn' | 'error'>

export type RateLimitStatus = {
  /** redis = shared across instances.  *-memory = PER-INSTANCE only. */
  mode: 'redis' | 'degraded-memory' | 'unconfigured-memory' | 'injected'
  sharedAcrossInstances: boolean
  /** Attempts handled by the per-instance fallback since the current outage began. */
  degradedDecisions: number
}

export interface ResilientStore extends RateLimitStore {
  status(): RateLimitStatus
}

const LOG_TAG = '[crafttrack][rate-limit]'

/** Wraps a primary store so that an outage degrades to the fallback instead of
 * either failing open or taking the login page down.
 *
 * Degraded mode is deliberately LOUD, because per-instance counters are much
 * weaker than shared ones (an attacker spread across N instances effectively
 * gets N× the attempts): the first failure logs at error level immediately
 * with the explicit words "PER-INSTANCE" and "NOT shared", then at most once
 * per `logIntervalMs` with how many attempts were handled that way, and a
 * RECOVERED line is logged when Redis answers again. Alert on "DEGRADED". */
export function createResilientStore(
  primary: RateLimitStore,
  fallback: RateLimitStore,
  opts: { timeoutMs?: number; log?: Logger; now?: () => number; logIntervalMs?: number } = {},
): ResilientStore {
  const timeoutMs = opts.timeoutMs ?? 2000
  const log = opts.log ?? console
  const now = opts.now ?? Date.now
  const logIntervalMs = opts.logIntervalMs ?? 60_000

  let degraded = false
  let degradedSince = 0
  let decisionsThisOutage = 0
  let decisionsSinceLastLog = 0
  let lastLogAt = Number.NEGATIVE_INFINITY

  function withTimeout<T>(p: Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`rate-limit store timed out after ${timeoutMs}ms`)), timeoutMs)
      p.then(
        (v) => {
          clearTimeout(t)
          resolve(v)
        },
        (e) => {
          clearTimeout(t)
          reject(e)
        },
      )
    })
  }

  function markDegraded(err: unknown, countsAsDecision: boolean) {
    if (!degraded) {
      degraded = true
      degradedSince = now()
      decisionsThisOutage = 0
    }
    if (countsAsDecision) {
      decisionsThisOutage += 1
      decisionsSinceLastLog += 1
    }
    if (now() - lastLogAt >= logIntervalMs) {
      lastLogAt = now()
      log.error(
        `${LOG_TAG} DEGRADED: Redis unavailable (${errorSummary(err)}). Login rate limits are PER-INSTANCE in-memory only ` +
          `and NOT shared across serverless instances; effective limits are multiplied by the number of running instances. ` +
          `${decisionsSinceLastLog} attempt(s) handled in degraded mode since the last report; degraded since ${new Date(degradedSince).toISOString()}.`,
      )
      decisionsSinceLastLog = 0
    }
  }

  function markHealthy() {
    if (!degraded) return
    log.warn(
      `${LOG_TAG} RECOVERED: Redis reachable again after ${Math.round((now() - degradedSince) / 1000)}s; ` +
        `${decisionsThisOutage} attempt(s) were handled per-instance during the outage (those counters are not carried over). ` +
        `Rate limits are shared across instances again.`,
    )
    degraded = false
    decisionsThisOutage = 0
    decisionsSinceLastLog = 0
    lastLogAt = Number.NEGATIVE_INFINITY
  }

  return {
    status: () => ({
      mode: degraded ? 'degraded-memory' : 'redis',
      sharedAcrossInstances: !degraded,
      degradedDecisions: decisionsThisOutage,
    }),
    async acquire(rules) {
      try {
        const result = await withTimeout(primary.acquire(rules))
        markHealthy()
        return result
      } catch (err) {
        markDegraded(err, true)
        return fallback.acquire(rules)
      }
    },
    async release(rules) {
      // The attempt may have been counted in either store; undo in both.
      await Promise.all([
        withTimeout(primary.release(rules)).catch((err) => markDegraded(err, false)),
        fallback.release(rules),
      ])
    },
  }
}

// Never log the raw error object: it could include request details. Name and
// message only — Upstash errors do not echo the token.
function errorSummary(err: unknown): string {
  return err instanceof Error ? `${err.name}: ${err.message}` : String(err)
}

function redisCredentials(): { url: string; token: string } | null {
  const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL
  const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN
  return url && token ? { url, token } : null
}

let cachedStore: RateLimitStore | null = null
let storeMode: RateLimitStatus['mode'] = 'unconfigured-memory'

function getStore(): RateLimitStore {
  if (cachedStore) return cachedStore

  const memory = createMemoryStore()
  const creds = redisCredentials()
  if (!creds) {
    // Loud in production: protection exists but is per-instance only.
    const emit = process.env.VERCEL_ENV === 'production' ? console.error : console.warn
    emit(
      `${LOG_TAG} NOT_CONFIGURED: Redis rate limiting is not configured (set UPSTASH_REDIS_REST_URL/TOKEN or KV_REST_API_URL/TOKEN). ` +
        `Using the PER-INSTANCE in-memory limiter: limits are NOT shared across serverless instances and reset on cold start.`,
    )
    storeMode = 'unconfigured-memory'
    cachedStore = memory
    return cachedStore
  }

  const redis = new Redis({ url: creds.url, token: creds.token, retry: { retries: 1, backoff: () => 50 } })
  storeMode = 'redis'
  cachedStore = createResilientStore(createRedisStore(redis), memory)
  return cachedStore
}

/** What protection is actually in force right now (for logs, health checks, tests). */
export function getRateLimitStatus(): RateLimitStatus {
  const store = cachedStore as Partial<ResilientStore> | null
  if (store?.status) return store.status()
  return { mode: storeMode, sharedAcrossInstances: false, degradedDecisions: 0 }
}

/** Test seam: inject a store, or pass null to re-read the environment. */
export function __setRateLimitStoreForTests(store: RateLimitStore | null): void {
  cachedStore = store
  storeMode = store ? 'injected' : 'unconfigured-memory'
}

// ── Guard API used by the route handlers ─────────────────────────────────────

export type AllowedGuard = {
  allowed: true
  /** Call ONLY after the login has fully succeeded — credentials verified AND
   * the session token signed AND the cookie set on the response — as the very
   * last step before returning. Clears/refunds the counters per each rule.
   * Never throws: a limiter hiccup must not turn a valid login into an error. */
  succeed(): Promise<void>
  /** The attempt ended for a reason that is not the caller's fault (DB outage,
   * session-signing failure). Gives back only this attempt's own count on every
   * counter — it does NOT clear failures already accumulated. Never throws. */
  abort(): Promise<void>
}

export type RateLimitGuard = AllowedGuard | { allowed: false; retryAfterSeconds: number }

async function guard(rules: Rule[]): Promise<RateLimitGuard> {
  const store = getStore()
  const result = await store.acquire(rules)
  if (!result.allowed) {
    return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(result.retryAfterMs / 1000)) }
  }
  const safely = (what: string, p: Promise<void>) =>
    p.catch((err) => console.error(`${LOG_TAG} ${what} failed (non-fatal): ${errorSummary(err)}`))
  return {
    allowed: true,
    succeed: () => safely('release after success', store.release(rules)),
    abort: () =>
      safely('refund after aborted attempt', store.release(rules.map((r) => ({ ...r, onSuccess: 'refund' as const })))),
  }
}

export const guardAdminLogin = (email: string, ip: string) => guard(adminLoginRules(email, ip))
export const guardCustomerLogin = (email: string, ip: string) => guard(customerLoginRules(email, ip))
export const guardOrderLookup = (orderNumber: string, email: string, ip: string) =>
  guard(orderLookupRules(orderNumber, email, ip))
export const guardCustomerPassword = (customerId: string) => guard(customerPasswordRules(customerId))

// ── 429 response ─────────────────────────────────────────────────────────────

export function retryMessage(retryAfterSeconds: number): string {
  if (retryAfterSeconds < 60) {
    return `Too many attempts. Please try again in ${retryAfterSeconds} second${retryAfterSeconds === 1 ? '' : 's'}.`
  }
  const minutes = Math.ceil(retryAfterSeconds / 60)
  return `Too many attempts. Please try again in about ${minutes} minute${minutes === 1 ? '' : 's'}.`
}

export function rateLimitedResponse(retryAfterSeconds: number): NextResponse {
  return NextResponse.json(
    { ok: false, error: retryMessage(retryAfterSeconds), retryAfterSeconds },
    { status: 429, headers: { 'Retry-After': String(retryAfterSeconds), 'Cache-Control': 'no-store' } },
  )
}
