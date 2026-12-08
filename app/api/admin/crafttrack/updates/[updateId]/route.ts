import { NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireAdminSession } from '@/lib/crafttrack/require-admin-session'
import { updateProductionUpdateSchema } from '@/lib/crafttrack/validation/production-update'

export const runtime = 'nodejs'

export async function PATCH(request: Request, props: { params: Promise<{ updateId: string }> }) {
  const params = await props.params
  const auth = await requireAdminSession()
  if (!auth.ok) return auth.response

  const parsed = updateProductionUpdateSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) {
    return NextResponse.json({ ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid update.' }, { status: 400 })
  }

  const existing = await prisma.productionUpdate.findUnique({ where: { id: params.updateId }, select: { id: true } })
  if (!existing) return NextResponse.json({ ok: false, error: 'Production update not found.' }, { status: 404 })

  // Only the Draft copy is changed. The customer sees no edits until Publish.
  const update = await prisma.productionUpdate.update({
    where: { id: params.updateId },
    data: {
      draftTitle: parsed.data.title,
      draftBody: parsed.data.body,
      draftOccurredAt: parsed.data.occurredAt ?? new Date(),
      draftNextMilestone: parsed.data.nextMilestone ?? null,
      draftEstimatedAt: parsed.data.estimatedAt ?? null,
    },
    include: { media: { orderBy: { sortOrder: 'asc' } } },
  })
  return NextResponse.json({ ok: true, update })
}
