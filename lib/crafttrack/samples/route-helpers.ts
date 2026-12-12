import { NextResponse } from 'next/server'
import { randomUUID } from 'node:crypto'
import type { ZodType } from 'zod'
import { actorEmail, requireAdminSession } from '../require-admin-session'
import { requireCustomerSession } from '../require-customer-session'
import { putPrivateMedia, resolveMediaStorage } from '../media-storage'
import { isSamplesEnabled, samplesDisabledResponse } from './feature-flag'

const STATUS: Record<string, number> = {
  NOT_FOUND: 404, ITEM_NOT_FOUND: 404, CONFLICT: 409, CLOSED: 409, ALREADY_SUBMITTED: 409, ALREADY_PUBLISHED: 409, ALREADY_DELIVERED: 409,
  ALREADY_ENABLED: 409, EVALUATION_ENABLED: 409, LOCKED: 409, QUANTITY_EXCEEDED: 409, INVALID: 400, FUTURE_DATE: 400,
}
/** Maps a typed library failure to an HTTP response. Business-rule failures are 422 unless listed above. */
export function failureResponse(f: { code: string; message: string; reasons?: string[] }): NextResponse {
  return NextResponse.json({ ok: false, code: f.code, error: f.message, ...(f.reasons ? { reasons: f.reasons } : {}) }, { status: STATUS[f.code] ?? 422 })
}

/** Every admin sample route starts with this: flag OFF => 404 (nothing else runs); then admin session. */
export async function adminGate(): Promise<{ ok: true; actor: string } | { ok: false; response: NextResponse }> {
  if (!isSamplesEnabled()) return { ok: false, response: samplesDisabledResponse() }
  const auth = await requireAdminSession()
  if (!auth.ok) return { ok: false, response: auth.response }
  return { ok: true, actor: actorEmail(auth.session) }
}

/** Customer sample routes: flag OFF => 404; a customer session is required AND it must be the ACCOUNT scope
 * (password login). An order-scope session (order number + email lookup) gets 404: it never reaches samples. */
export async function customerGate(): Promise<{ ok: true; customerId: string } | { ok: false; response: NextResponse }> {
  if (!isSamplesEnabled()) return { ok: false, response: samplesDisabledResponse() }
  const auth = await requireCustomerSession()
  if (!auth.ok) return { ok: false, response: auth.response }
  if (auth.session.scope !== 'account') return { ok: false, response: NextResponse.json({ ok: false, error: 'Not found.' }, { status: 404 }) }
  return { ok: true, customerId: auth.session.customerId }
}

export async function parseJson<T>(request: Request, schema: ZodType<T>): Promise<{ ok: true; data: T } | { ok: false; response: NextResponse }> {
  const body = await request.json().catch(() => null)
  const parsed = schema.safeParse(body)
  if (!parsed.success) {
    return { ok: false, response: NextResponse.json({ ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid request.', code: 'INVALID' }, { status: 400 }) }
  }
  return { ok: true, data: parsed.data }
}

const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/gif'])
const MAX_FILE_BYTES = 8 * 1024 * 1024

/** Validates and stores an uploaded image through the shared media-storage abstraction (same limits as production photos). */
export async function storeSampleImage(sampleOrderId: string, file: unknown): Promise<{ ok: true; blobPath: string } | { ok: false; response: NextResponse }> {
  const storage = resolveMediaStorage()
  if (!storage.ok) {
    console.error('[crafttrack] private media storage unavailable:', storage.reason)
    return { ok: false, response: NextResponse.json({ ok: false, error: 'Private CraftTrack photo storage is not configured on this environment.' }, { status: 503 }) }
  }
  if (!file || !(file instanceof File)) return { ok: false, response: NextResponse.json({ ok: false, error: 'Choose an image to upload.' }, { status: 400 }) }
  if (!IMAGE_TYPES.has(file.type)) return { ok: false, response: NextResponse.json({ ok: false, error: 'Use a JPG, PNG, WebP, AVIF or GIF image.' }, { status: 400 }) }
  if (file.size > MAX_FILE_BYTES) return { ok: false, response: NextResponse.json({ ok: false, error: 'Each image must be 8MB or smaller.' }, { status: 400 }) }
  try {
    const blob = await putPrivateMedia(storage, `crafttrack/sample-orders/${sampleOrderId}/${randomUUID()}-${file.name.replace(/[^a-zA-Z0-9._-]/g, '-')}`, file)
    return { ok: true, blobPath: blob.pathname }
  } catch (error) {
    console.error('[crafttrack] private sample upload failed', error)
    return { ok: false, response: NextResponse.json({ ok: false, error: 'Could not upload this image.' }, { status: 502 }) }
  }
}
