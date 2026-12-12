import { NextResponse } from 'next/server'
import { adminGate, failureResponse, storeSampleImage } from '@/lib/crafttrack/samples/route-helpers'
import { registerSampleMedia, type MediaTarget } from '@/lib/crafttrack/samples/sample-records'

export const runtime = 'nodejs'

/** multipart: file, kind (UPDATE_PHOTO | ITEM_PHOTO | COURIER_DOCUMENT), targetId (update / item / dispatch id), caption?.
 * Stored privately via the media-storage abstraction and registered UNPUBLISHED. */
export async function POST(request: Request, props: { params: Promise<{ sampleId: string }> }) {
  const gate = await adminGate()
  if (!gate.ok) return gate.response
  const { sampleId } = await props.params
  const form = await request.formData().catch(() => null)
  const kind = form?.get('kind')
  const targetId = form?.get('targetId')
  if (typeof targetId !== 'string' || !targetId || (kind !== 'UPDATE_PHOTO' && kind !== 'ITEM_PHOTO' && kind !== 'COURIER_DOCUMENT')) {
    return NextResponse.json({ ok: false, error: 'Choose what this file belongs to.' }, { status: 400 })
  }
  const target: MediaTarget = kind === 'UPDATE_PHOTO' ? { kind, updateId: targetId } : kind === 'ITEM_PHOTO' ? { kind, sampleItemId: targetId } : { kind, dispatchId: targetId }

  // Authorise the target BEFORE storing anything, so a bad id cannot leave an orphan file.
  const { prisma } = await import('@/lib/prisma')
  const exists =
    target.kind === 'UPDATE_PHOTO' ? await prisma.sampleUpdate.findFirst({ where: { id: target.updateId, sampleOrderId: sampleId }, select: { id: true } })
    : target.kind === 'ITEM_PHOTO' ? await prisma.sampleItem.findFirst({ where: { id: target.sampleItemId, sampleOrderId: sampleId }, select: { id: true } })
    : await prisma.sampleDispatch.findFirst({ where: { id: target.dispatchId, sampleOrderId: sampleId }, select: { id: true } })
  if (!exists) return NextResponse.json({ ok: false, error: 'Not found.' }, { status: 404 })

  const stored = await storeSampleImage(sampleId, form?.get('file'))
  if (!stored.ok) return stored.response
  const caption = form?.get('caption')
  const result = await registerSampleMedia({ sampleOrderId: sampleId, target, blobPath: stored.blobPath, caption: typeof caption === 'string' ? caption : null, actor: gate.actor })
  return result.ok ? NextResponse.json({ ok: true, mediaId: result.mediaId }, { status: 201 }) : failureResponse(result)
}
