import { NextResponse } from 'next/server'
import { customerGate } from '@/lib/crafttrack/samples/route-helpers'
import { getCustomerVisibleSampleMediaPath } from '@/lib/crafttrack/samples/sample-view'
import { getCraftTrackPrivateMediaResponse } from '@/lib/crafttrack/private-media'

export const runtime = 'nodejs'

/** Streams a PUBLISHED sample photo / courier receipt to its owner only. Anything else (not yours, unpublished, not yet visible,
 * wrong session scope) answers 404 — the storage path is never exposed. */
export async function GET(_r: Request, props: { params: Promise<{ mediaId: string }> }) {
  const gate = await customerGate()
  if (!gate.ok) return gate.response
  const { mediaId } = await props.params
  const path = await getCustomerVisibleSampleMediaPath({ customerId: gate.customerId, mediaId })
  if (!path) return NextResponse.json({ ok: false, error: 'Media not found.' }, { status: 404 })
  return getCraftTrackPrivateMediaResponse(path)
}
