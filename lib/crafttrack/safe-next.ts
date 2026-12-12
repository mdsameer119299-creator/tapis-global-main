// "Return to where you were going" after customer login. Only ever an internal customer-dashboard path: anything
// else (another site, protocol-relative URLs, backslashes, dot segments, queries, the admin area) is ignored, so
// the login page can never be used as an open redirect.

const SEGMENT = /^[A-Za-z0-9._~%-]+$/

/** Returns a safe in-app path under /crafttrack/dashboard, or null. */
export function safeCustomerNext(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 200) return null
  if (!raw.startsWith('/crafttrack/dashboard')) return null
  const segments = raw.split('/').slice(1)
  if (segments[0] !== 'crafttrack' || segments[1] !== 'dashboard') return null
  for (const s of segments) {
    if (!SEGMENT.test(s) || /^\.+$/.test(s)) return null
  }
  let decoded: string
  try { decoded = decodeURIComponent(raw) } catch { return null }
  if (decoded.includes('..') || decoded.includes('\\') || decoded.includes('//')) return null
  return raw
}

/** Sample pages need a full account login; this is the path that sends a customer to the right tab. */
export function isSamplePath(path: string | null): boolean {
  return path === '/crafttrack/dashboard/samples' || (path?.startsWith('/crafttrack/dashboard/samples/') ?? false)
}

export function accessUrlWithNext(next: string | null): string {
  const safe = safeCustomerNext(next)
  return safe ? `/crafttrack/access?next=${encodeURIComponent(safe)}` : '/crafttrack/access'
}
