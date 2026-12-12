// Database safety guard for every non-Production deployment.
//
// Problem it closes: a Vercel `DATABASE_URL` that is shared by Preview and Production
// would let ANY Preview branch (or a local run) open the Production database.
//
// Rules (VERCEL_ENV is set by Vercel itself: "production", "preview", "development"
// or the slug of a custom environment; it is unset outside Vercel):
//   - VERCEL_ENV === "production"  -> this guard does nothing. Production behaviour is unchanged.
//   - anything else                -> DATABASE_URL must exist and must point at an APPROVED Supabase
//                                     project (the CraftTrack Staging project below). A local
//                                     throwaway database (localhost / unix socket) is allowed only
//                                     when NOT running on Vercel (tests, local development).
//   - anything else (missing URL, Production, TAPIS KASA, unknown host) -> the first database
//     access throws. The module can still be imported (so `next build` and unrelated pages work);
//     nothing ever connects.
// The error names the project ref that was found, never the connection string or password.

/** Supabase project refs a non-Production deployment may use. Staging only. Changing this is a code change. */
export const APPROVED_NON_PRODUCTION_DB_REFS: readonly string[] = ['ctzefnrapgupdqhvpzns']

export class DatabaseGuardError extends Error {
  constructor(message: string) {
    super(`CraftTrack database guard: ${message}`)
    this.name = 'DatabaseGuardError'
  }
}

export type DatabaseTarget = { isLocal: boolean; refs: string[] }

const DIRECT_HOST = /^db\.([a-z0-9]{20})\.supabase\.co$/
const POOLER_USER = /^postgres\.([a-z0-9]{20})$/

/** What a connection URL points at, without exposing it. null = missing or not parseable. */
export function describeDatabaseTarget(databaseUrl: string | undefined): DatabaseTarget | null {
  if (!databaseUrl || !databaseUrl.trim()) return null
  let url: URL
  try {
    url = new URL(databaseUrl.trim())
  } catch {
    return null
  }
  if (url.protocol !== 'postgresql:' && url.protocol !== 'postgres:') return null
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  const socketDir = url.searchParams.get('host') ?? ''
  const isLocal = host === 'localhost' || host === '127.0.0.1' || host === '::1' || (host === '' && socketDir.startsWith('/'))

  const refs: string[] = []
  const direct = DIRECT_HOST.exec(host)
  if (direct) refs.push(direct[1])
  let user = ''
  try { user = decodeURIComponent(url.username) } catch { user = '' }
  const pooled = POOLER_USER.exec(user)
  if (pooled) refs.push(pooled[1])
  return { isLocal, refs }
}

export function assertDatabaseAllowed(env: Record<string, string | undefined> = process.env): void {
  const vercelEnv = env.VERCEL_ENV
  if (vercelEnv === 'production') return

  const where = vercelEnv ? `the "${vercelEnv}" environment` : 'a non-Production run'
  const target = describeDatabaseTarget(env.DATABASE_URL)
  if (!target) {
    throw new DatabaseGuardError(`DATABASE_URL is missing or is not a postgres connection URL for ${where}. Refusing to start without an approved database.`)
  }
  if (target.isLocal) {
    if (vercelEnv) throw new DatabaseGuardError(`a local database is not valid for ${where}.`)
    return
  }
  const unique = Array.from(new Set(target.refs))
  if (unique.length === 0) {
    throw new DatabaseGuardError(`DATABASE_URL for ${where} does not identify an approved Supabase project (expected the Staging project). Refusing to connect.`)
  }
  if (unique.length > 1 || unique.some((ref) => !APPROVED_NON_PRODUCTION_DB_REFS.includes(ref))) {
    throw new DatabaseGuardError(`DATABASE_URL for ${where} points at project "${unique.join('", "')}", which is not approved outside Production. Refusing to connect.`)
  }
}

/** Wraps a client factory so the guard runs on FIRST USE (not at import time): a misconfigured
 * Preview still builds and serves non-database pages, but can never open a connection. */
export function createGuardedClient<T extends object>(factory: () => T, env: Record<string, string | undefined> = process.env): T {
  let client: T | undefined
  const resolve = (): T => {
    if (client) return client
    try {
      assertDatabaseAllowed(env)
    } catch (error) {
      console.error(String((error as Error).message))
      throw error
    }
    client = factory()
    return client
  }
  return new Proxy({} as T, {
    get(_target, prop) {
      // Introspection (await, JSON, React, bundlers) must not trigger a connection or the guard.
      if (typeof prop === 'symbol' || prop === 'then' || prop === 'toJSON') return undefined
      const real = resolve() as Record<string | symbol, unknown>
      const value = real[prop]
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(real) : value
    },
    has(_target, prop) {
      return prop in (resolve() as object)
    },
  })
}
