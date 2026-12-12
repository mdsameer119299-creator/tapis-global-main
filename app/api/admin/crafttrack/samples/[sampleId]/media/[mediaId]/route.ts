import { NextResponse } from 'next/server'
import { adminGate, failureResponse, parseJson } from '@/lib/crafttrack/samples/route-helpers'
import { removeSampleItemPhoto, setSampleMediaPublished } from '@/lib/crafttrack/samples/sample-records'
import { publishMediaSchema } from '@/lib/crafttrack/validation/sample'
import { getCraftTrackPrivateMediaResponse } from '@/lib/crafttrack/private-media'
import { deletePrivateMedia, resolveMediaStorage } from '@/lib/crafttrack/media-storage'

export const runtime = 'nodejs'

/** Admin preview of any file of this sample (published or not). */
export async function GET(_r: Request, props: { params: Promise<{ sampleId: string; mediaId: string }> }) {
  const gate = await adminGate()
  if (!gate.ok) return gate.response
  const { sampleId, mediaId } = await props.params
  const { prisma } = await import('@/lib/prisma')
  const media = await prisma.sampleMedia.findFirst({ where: { id: mediaId, sampleOrderId: sampleId }, select: { blobPath: true } })
  if (!media) return NextResponse.json({ ok: false, error: 'File not found.' }, { status: 404 })
  return getCraftTrackPrivateMediaResponse(media.blobPath)
}

/** The explicit action that makes a photograph / courier receipt customer-visible (or hides it again). */
export async function PATCH(request: Request, props: { params: Promise<{ sampleId: string; mediaId: string }> }) {
  const gate = await adminGate()
  if (!gate.ok) return gate.response
  const { sampleId, mediaId } = await props.params
  const parsed = await parseJson(request, publishMediaSchema)
  if (!parsed.ok) return parsed.response
  const result = await setSampleMediaPublished({ sampleOrderId: sampleId, mediaId, published: parsed.data.published, actor: gate.actor })
  return result.ok ? NextResponse.json({ ok: true }) : failureResponse(result)
}

/** Removes an item photograph (optional by design: the order never depends on one). The database row goes first, which is
 * what makes the photograph invisible to everyone; deleting the private file afterwards is best effort. */
export async function DELETE(_r: Request, props: { params: Promise<{ sampleId: string; mediaId: string }> }) {
  const gate = await adminGate()
  if (!gate.ok) return gate.response
  const { sampleId, mediaId } = await props.params
  const result = await removeSampleItemPhoto({ sampleOrderId: sampleId, mediaId, actor: gate.actor })
  if (!result.ok) return failureResponse(result)
  const storage = resolveMediaStorage()
  const fileDeleted = storage.ok ? await deletePrivateMedia(storage, result.blobPath) : false
  if (!fileDeleted) console.error('[crafttrack] removed sample photograph row but could not delete the private file')
  return NextResponse.json({ ok: true })
}
