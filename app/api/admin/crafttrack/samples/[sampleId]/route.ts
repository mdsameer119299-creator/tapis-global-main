import { NextResponse } from 'next/server'
import { adminGate, parseJson } from '@/lib/crafttrack/samples/route-helpers'
import { getAdminSampleDetail } from '@/lib/crafttrack/samples/sample-admin'
import { updateSampleOrderSchema } from '@/lib/crafttrack/validation/sample'
import { prisma } from '@/lib/prisma'
import { deletePrivateMedia, resolveMediaStorage } from '@/lib/crafttrack/media-storage'

export const runtime = 'nodejs'

export async function GET(_r: Request, props: { params: Promise<{ sampleId: string }> }) {
  const gate = await adminGate()
  if (!gate.ok) return gate.response
  const { sampleId } = await props.params
  const sample = await getAdminSampleDetail(sampleId)
  if (!sample) return NextResponse.json({ ok: false, error: 'Sample not found.' }, { status: 404 })
  return NextResponse.json({ ok: true, sample })
}

/** Correct internal sample references/notes while the customer evaluation is still open. */
export async function PATCH(request: Request, props: { params: Promise<{ sampleId: string }> }) {
  const gate = await adminGate()
  if (!gate.ok) return gate.response
  const { sampleId } = await props.params
  const parsed = await parseJson(request, updateSampleOrderSchema)
  if (!parsed.ok) return parsed.response
  const result = await prisma.sampleOrder.updateMany({
    where: { id: sampleId, closedAt: null, evaluationRequestedAt: null },
    data: parsed.data,
  })
  if (result.count !== 1) {
    const exists = await prisma.sampleOrder.findUnique({ where: { id: sampleId }, select: { id: true } })
    return NextResponse.json({ ok: false, error: exists ? 'This sample is locked after customer evaluation has been enabled or submitted.' : 'Sample not found.' }, { status: exists ? 409 : 404 })
  }
  return NextResponse.json({ ok: true })
}

/** Delete only an unshipped, unreviewed record. All customer-published updates are protected. */
export async function DELETE(_request: Request, props: { params: Promise<{ sampleId: string }> }) {
  const gate = await adminGate()
  if (!gate.ok) return gate.response
  const { sampleId } = await props.params

  const result = await prisma.$transaction(async (tx) => {
    const sample = await tx.sampleOrder.findUnique({
      where: { id: sampleId },
      select: {
        id: true, closedAt: true, evaluationRequestedAt: true,
        dispatches: { select: { id: true }, take: 1 },
        evaluation: { select: { id: true } },
        updates: { where: { publishedAt: { not: null } }, select: { id: true }, take: 1 },
        media: { select: { blobPath: true, isPublished: true } },
      },
    })
    if (!sample) return { ok: false as const, status: 404, error: 'Sample not found.' }
    if (sample.closedAt || sample.evaluationRequestedAt || sample.evaluation || sample.dispatches.length || sample.updates.length || sample.media.some((media) => media.isPublished)) {
      return { ok: false as const, status: 409, error: 'This sample has dispatch, evaluation, or customer-visible history and cannot be deleted. Keep it as part of the business record.' }
    }
    const deleted = await tx.sampleOrder.deleteMany({
      where: {
        id: sample.id, closedAt: null, evaluationRequestedAt: null,
        dispatches: { none: {} }, evaluation: { is: null },
        updates: { none: { publishedAt: { not: null } } },
      },
    })
    if (deleted.count !== 1) return { ok: false as const, status: 409, error: 'This sample changed while you were deleting it. Refresh and try again.' }
    return { ok: true as const, blobPaths: sample.media.map((m) => m.blobPath) }
  }, { isolationLevel: 'Serializable' })

  if (!result.ok) return NextResponse.json({ ok: false, error: result.error }, { status: result.status })

  const storage = resolveMediaStorage()
  if (storage.ok) {
    const failures = await Promise.all(result.blobPaths.map((path) => deletePrivateMedia(storage, path)))
    if (failures.some((deleted) => !deleted)) console.error('[crafttrack] a deleted sample left private media for storage cleanup')
  } else if (result.blobPaths.length) {
    console.error('[crafttrack] a deleted sample had media but storage is not configured for cleanup')
  }
  return NextResponse.json({ ok: true })
}
