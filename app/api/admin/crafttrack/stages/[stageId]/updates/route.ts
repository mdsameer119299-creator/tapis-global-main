import { NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireAdminSession } from '@/lib/crafttrack/require-admin-session'
import { createProductionUpdateSchema } from '@/lib/crafttrack/validation/production-update'

export const runtime = 'nodejs'

export async function GET(_request: Request, props: { params: Promise<{ stageId: string }> }) {
  const params = await props.params
  const auth = await requireAdminSession()
  if (!auth.ok) return auth.response

  const stage = await prisma.journeyStage.findUnique({ where: { id: params.stageId }, select: { id: true } })
  if (!stage) return NextResponse.json({ ok: false, error: 'Stage not found.' }, { status: 404 })

  const updates = await prisma.productionUpdate.findMany({
    where: { stageId: params.stageId },
    include: { media: { orderBy: { sortOrder: 'asc' } } },
    orderBy: [{ draftOccurredAt: 'desc' }, { createdAt: 'desc' }],
  })
  return NextResponse.json({ ok: true, updates })
}

export async function POST(request: Request, props: { params: Promise<{ stageId: string }> }) {
  const params = await props.params
  const auth = await requireAdminSession()
  if (!auth.ok) return auth.response

  const parsed = createProductionUpdateSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) {
    return NextResponse.json({ ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid update.' }, { status: 400 })
  }

  const stage = await prisma.journeyStage.findUnique({ where: { id: params.stageId }, select: { id: true } })
  if (!stage) return NextResponse.json({ ok: false, error: 'Stage not found.' }, { status: 404 })

  const update = await prisma.productionUpdate.create({
    data: {
      stageId: stage.id,
      draftTitle: parsed.data.title,
      draftBody: parsed.data.body,
      draftOccurredAt: parsed.data.occurredAt ?? new Date(),
      draftNextMilestone: parsed.data.nextMilestone ?? null,
      draftEstimatedAt: parsed.data.estimatedAt ?? null,
    },
    include: { media: true },
  })
  return NextResponse.json({ ok: true, update }, { status: 201 })
}
