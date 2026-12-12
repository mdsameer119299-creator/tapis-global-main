import { NextResponse } from 'next/server'
import { adminGate, failureResponse, parseJson } from '@/lib/crafttrack/samples/route-helpers'
import { setSampleMediaPublished } from '@/lib/crafttrack/samples/sample-records'
import { publishMediaSchema } from '@/lib/crafttrack/validation/sample'
import { getCraftTrackPrivateMediaResponse } from '@/lib/crafttrack/private-media'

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
