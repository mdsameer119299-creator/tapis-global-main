import { createHash } from 'node:crypto'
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

function normalizeIp(ip: string): string {
  const v = ip.trim().toLowerCase()
  return v === '' ? IP_UNKNOWN : v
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

/** Wraps a primary store so that an outage degrades to the fallback instead of
 * either failing open or taking the login page down. */
export function createResilientStore(
  primary: RateLimitStore,
  fallback: RateLimitStore,
  opts: { timeoutMs?: number; log?: Logger } = {},
): RateLimitStore {
  const timeoutMs = opts.timeoutMs ?? 2000
  const log = opts.log ?? console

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

  return {
    async acquire(rules) {
      try {
        return await withTimeout(primary.acquire(rules))
      } catch (err) {
        log.error('[crafttrack] rate-limit store unavailable; using per-instance fallback', errorSummary(err))
        return fallback.acquire(rules)
      }
    },
    async release(rules) {
      // The attempt may have been counted in either store; undo in both.
      await Promise.all([
        withTimeout(primary.release(rules)).catch((err) =>
          log.error('[crafttrack] rate-limit release failed', errorSummary(err)),
        ),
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

function getStore(): RateLimitStore {
  if (cachedStore) return cachedStore

  const memory = createMemoryStore()
  const creds = redisCredentials()
  if (!creds) {
    console.warn(
      '[crafttrack] Redis rate limiting is not configured (UPSTASH_REDIS_REST_URL/TOKEN or KV_REST_API_URL/TOKEN missing); ' +
        'using the per-instance in-memory limiter. Limits are NOT shared across serverless instances.',
    )
    cachedStore = memory
    return cachedStore
  }

  const redis = new Redis({ url: creds.url, token: creds.token, retry: { retries: 1, backoff: () => 50 } })
  cachedStore = createResilientStore(createRedisStore(redis), memory)
  return cachedStore
}

/** Test seam: inject a store, or pass null to re-read the environment. */
export function __setRateLimitStoreForTests(store: RateLimitStore | null): void {
  cachedStore = store
}

// ── Guard API used by the route handlers ─────────────────────────────────────

export type RateLimitGuard =
  | {
      allowed: true
      /** Credentials were valid: clear/refund the counters per each rule. */
      succeed(): Promise<void>
      /** Attempt failed for a reason that is not the caller's fault (e.g. DB
       * outage): give every counter back so infrastructure errors never count. */
      abort(): Promise<void>
    }
  | { allowed: false; retryAfterSeconds: number }

async function guard(rules: Rule[]): Promise<RateLimitGuard> {
  const store = getStore()
  const result = await store.acquire(rules)
  if (!result.allowed) {
    return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(result.retryAfterMs / 1000)) }
  }
  return {
    allowed: true,
    succeed: () => store.release(rules),
    abort: () => store.release(rules.map((r) => ({ ...r, onSuccess: 'refund' as const }))),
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
