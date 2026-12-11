// Shared-state attempt counters for CraftTrack's authentication endpoints.
//
// Counting model (identical in every store):
//   * An attempt is counted atomically BEFORE credentials are verified.
//   * If ANY rule is already at its limit the attempt is refused and nothing
//     is incremented, so blocked requests never extend a lockout.
//   * Each counter expires `windowMs` after its first hit (fixed window), so a
//     lockout lasts at most one window.
//   * A successful attempt calls `release`: 'reset' rules are deleted, 'refund'
//     rules give back only the attempt that was just spent. Refunding (rather
//     than resetting) the IP-wide counter means a valid account cannot be used
//     to wipe the failures an attacker has accumulated on that IP.
//
// Because the check and the increment are one atomic step, a burst of parallel
// requests can never get more than `max` attempts through per window — the
// classic check-then-record race of the old in-memory limiter is gone.

export type OnSuccess = 'reset' | 'refund'

export type Rule = {
  /** Fully-qualified counter key (already namespaced + hashed). */
  key: string
  /** Attempts allowed per window before further attempts are refused. */
  max: number
  windowMs: number
  onSuccess: OnSuccess
}

export type AcquireResult = { allowed: true } | { allowed: false; retryAfterMs: number }

export interface RateLimitStore {
  acquire(rules: Rule[]): Promise<AcquireResult>
  release(rules: Rule[]): Promise<void>
}

// ── Lua (executed atomically by Redis) ───────────────────────────────────────
// KEYS[i] = counter key; ARGV[2i-1] = max, ARGV[2i] = windowMs.
export const ACQUIRE_SCRIPT = `
local retry = 0
local blocked = 0
for i = 1, #KEYS do
  local count = tonumber(redis.call('GET', KEYS[i]) or '0')
  if count >= tonumber(ARGV[2 * i - 1]) then
    blocked = 1
    local ttl = redis.call('PTTL', KEYS[i])
    if ttl < 0 then ttl = tonumber(ARGV[2 * i]) end
    if ttl > retry then retry = ttl end
  end
end
if blocked == 1 then return {1, retry} end
for i = 1, #KEYS do
  local count = redis.call('INCR', KEYS[i])
  if count == 1 or redis.call('PTTL', KEYS[i]) < 0 then
    redis.call('PEXPIRE', KEYS[i], tonumber(ARGV[2 * i]))
  end
end
return {0, 0}
`

// ARGV[i] = 'reset' | 'refund' for KEYS[i].
export const RELEASE_SCRIPT = `
for i = 1, #KEYS do
  if ARGV[i] == 'reset' then
    redis.call('DEL', KEYS[i])
  else
    local count = tonumber(redis.call('GET', KEYS[i]) or '0')
    if count <= 1 then
      redis.call('DEL', KEYS[i])
    else
      redis.call('DECR', KEYS[i])
    end
  end
end
return 1
`

// ── Redis-backed store ───────────────────────────────────────────────────────

/** The one method of @upstash/redis we depend on (also trivially fakeable). */
export interface RedisEvalClient {
  eval(script: string, keys: string[], args: Array<string | number>): Promise<unknown>
}

export function createRedisStore(redis: RedisEvalClient): RateLimitStore {
  return {
    async acquire(rules) {
      const keys = rules.map((r) => r.key)
      const args: Array<string | number> = []
      for (const r of rules) args.push(r.max, r.windowMs)
      const res = (await redis.eval(ACQUIRE_SCRIPT, keys, args)) as [number, number]
      if (Number(res[0]) === 1) return { allowed: false, retryAfterMs: Math.max(1, Number(res[1])) }
      return { allowed: true }
    },
    async release(rules) {
      await redis.eval(
        RELEASE_SCRIPT,
        rules.map((r) => r.key),
        rules.map((r) => r.onSuccess),
      )
    },
  }
}

// ── In-memory store ──────────────────────────────────────────────────────────
// Same semantics, per-process only. Used (a) as the degraded fallback when
// Redis is not configured or unreachable — rate limiting is never switched
// off — and (b) as the test double. JS is single-threaded and acquire() has
// no await, so it is atomic just like the Lua script.

export function createMemoryStore(now: () => number = Date.now): RateLimitStore {
  const counters = new Map<string, { count: number; expiresAt: number }>()

  function live(key: string) {
    const entry = counters.get(key)
    if (!entry) return undefined
    if (entry.expiresAt <= now()) {
      counters.delete(key)
      return undefined
    }
    return entry
  }

  return {
    async acquire(rules) {
      let retryAfterMs = 0
      let blocked = false
      for (const r of rules) {
        const entry = live(r.key)
        if (entry && entry.count >= r.max) {
          blocked = true
          retryAfterMs = Math.max(retryAfterMs, entry.expiresAt - now())
        }
      }
      if (blocked) return { allowed: false, retryAfterMs: Math.max(1, retryAfterMs) }

      for (const r of rules) {
        const entry = live(r.key)
        if (entry) entry.count += 1
        else counters.set(r.key, { count: 1, expiresAt: now() + r.windowMs })
      }
      return { allowed: true }
    },
    async release(rules) {
      for (const r of rules) {
        const entry = live(r.key)
        if (!entry) continue
        if (r.onSuccess === 'reset' || entry.count <= 1) counters.delete(r.key)
        else entry.count -= 1
      }
    },
  }
}
