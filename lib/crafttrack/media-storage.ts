import { del, get, put } from '@vercel/blob'

// Private production-update photos. Two interchangeable server-side drivers:
//
//   vercel-blob (default)  CRAFTTRACK_PRIVATE_BLOB_READ_WRITE_TOKEN - the original behaviour.
//   supabase    (staging)  A private Supabase Storage bucket, reached only with a server-side
//                          service key. Selected only when CRAFTTRACK_MEDIA_DRIVER=supabase and
//                          refused outright in the production Vercel environment.
//
// Neither driver ever hands the browser a storage URL: photos are streamed by the existing
// authorization-checked routes, which stay the only way to read them.

export type MediaStorageConfig =
  | { ok: true; driver: 'vercel-blob'; token: string }
  | { ok: true; driver: 'supabase'; baseUrl: string; serviceKey: string; bucket: string }
  | { ok: false; reason: 'not-configured' | 'invalid-driver' | 'invalid-supabase-url' | 'supabase-in-production' }

export type PrivateMediaObject = { stream: ReadableStream<Uint8Array>; contentType: string | null }

const DEFAULT_SUPABASE_BUCKET = 'crafttrack-production-updates'
const SAFE_PATH = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/

function isSafeObjectPath(path: string): boolean {
  return SAFE_PATH.test(path) && !path.split('/').some((segment) => segment === '.' || segment === '..')
}

function parseSupabaseUrl(value: string | undefined): string | null {
  if (!value?.trim()) return null
  try {
    const url = new URL(value.trim())
    const hostOk = url.hostname.endsWith('.supabase.co') && url.hostname.length > '.supabase.co'.length
    if (url.protocol !== 'https:' || !hostOk || url.username || url.password) return null
    return url.origin
  } catch {
    return null
  }
}

export function resolveMediaStorage(env: Record<string, string | undefined> = process.env): MediaStorageConfig {
  const driver = (env.CRAFTTRACK_MEDIA_DRIVER ?? '').trim().toLowerCase() || 'vercel-blob'

  if (driver === 'vercel-blob') {
    const token = env.CRAFTTRACK_PRIVATE_BLOB_READ_WRITE_TOKEN
    return token ? { ok: true, driver, token } : { ok: false, reason: 'not-configured' }
  }

  if (driver === 'supabase') {
    if (env.VERCEL_ENV === 'production') return { ok: false, reason: 'supabase-in-production' }
    const serviceKey = env.CRAFTTRACK_STORAGE_SUPABASE_SERVICE_KEY?.trim()
    if (!env.CRAFTTRACK_STORAGE_SUPABASE_URL?.trim() || !serviceKey) return { ok: false, reason: 'not-configured' }
    const baseUrl = parseSupabaseUrl(env.CRAFTTRACK_STORAGE_SUPABASE_URL)
    if (!baseUrl) return { ok: false, reason: 'invalid-supabase-url' }
    const bucket = env.CRAFTTRACK_STORAGE_SUPABASE_BUCKET?.trim() || DEFAULT_SUPABASE_BUCKET
    return { ok: true, driver, baseUrl, serviceKey, bucket }
  }

  // An unrecognised driver must never silently fall back to another store.
  return { ok: false, reason: 'invalid-driver' }
}

function supabaseHeaders(serviceKey: string, extra: Record<string, string> = {}): Record<string, string> {
  return { Authorization: `Bearer ${serviceKey}`, apikey: serviceKey, ...extra }
}

export async function putPrivateMedia(
  config: Extract<MediaStorageConfig, { ok: true }>,
  pathname: string,
  file: File,
): Promise<{ pathname: string }> {
  if (config.driver === 'vercel-blob') {
    const blob = await put(pathname, file, { access: 'private', token: config.token })
    return { pathname: blob.pathname }
  }

  if (!isSafeObjectPath(pathname)) throw new Error('Unsafe media path.')
  const response = await fetch(`${config.baseUrl}/storage/v1/object/${config.bucket}/${pathname}`, {
    method: 'POST',
    headers: supabaseHeaders(config.serviceKey, { 'Content-Type': file.type, 'x-upsert': 'false' }),
    body: file,
  })
  if (!response.ok) throw new Error(`Supabase Storage upload failed (${response.status}).`)
  return { pathname }
}

export async function getPrivateMedia(
  config: Extract<MediaStorageConfig, { ok: true }>,
  pathname: string,
): Promise<PrivateMediaObject | null> {
  if (config.driver === 'vercel-blob') {
    const result = await get(pathname, { access: 'private', token: config.token })
    if (!result || result.statusCode !== 200) return null
    return { stream: result.stream, contentType: result.blob.contentType || null }
  }

  if (!isSafeObjectPath(pathname)) return null
  const response = await fetch(`${config.baseUrl}/storage/v1/object/authenticated/${config.bucket}/${pathname}`, {
    method: 'GET',
    headers: supabaseHeaders(config.serviceKey),
  })
  // Supabase reports a missing object as 404, or as 400 with a not_found body.
  if (response.status === 404 || response.status === 400) return null
  if (!response.ok) throw new Error(`Supabase Storage read failed (${response.status}).`)
  if (!response.body) return null
  return { stream: response.body, contentType: response.headers.get('content-type') }
}

/** Deletes one private object. Best effort by design: the caller has already removed the database row, which is what
 * makes the file unreachable, so a failure here is reported (false) and never throws. */
export async function deletePrivateMedia(
  config: Extract<MediaStorageConfig, { ok: true }>,
  pathname: string,
): Promise<boolean> {
  try {
    if (config.driver === 'vercel-blob') {
      await del(pathname, { token: config.token })
      return true
    }
    if (!isSafeObjectPath(pathname)) return false
    const response = await fetch(`${config.baseUrl}/storage/v1/object/${config.bucket}/${pathname}`, { method: 'DELETE', headers: supabaseHeaders(config.serviceKey) })
    return response.ok || response.status === 404
  } catch {
    return false
  }
}
