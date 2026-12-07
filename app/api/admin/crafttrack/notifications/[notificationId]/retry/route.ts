import { NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireAdminSession } from '@/lib/crafttrack/require-admin-session'
import { sendAndRecordStageNotification } from '@/lib/crafttrack/send-stage-notification'
import { sendLoggedEmail } from '@/lib/crafttrack/send-logged-email'
import { sendProductionUpdateEmail } from '@/lib/crafttrack/notification-email'

export const runtime = 'nodejs'

// Bodyless POST — the notificationId route param is the only input. Every
// retry creates its own new Notification row (append, never mutate) so the
// Notifications tab keeps a complete history of every attempt.
export async function POST(_request: Request, props: { params: Promise<{ notificationId: string }> }) {
  const params = await props.params;
  const auth = await requireAdminSession()
  if (!auth.ok) return auth.response

  const original = await prisma.notification.findUnique({ where: { id: params.notificationId } })

  if (!original) {
    return NextResponse.json({ ok: false, error: 'Notification not found.' }, { status: 404 })
  }
  if (original.status !== 'FAILED') {
    return NextResponse.json({ ok: false, error: 'Only a failed notification can be retried.' }, { status: 400 })
  }

  if (original.type === 'PRODUCTION_UPDATE' && original.productionUpdateId && original.idempotencyKey) {
    const update = await prisma.productionUpdate.findUnique({
      where: { id: original.productionUpdateId },
      include: { stage: { include: { journey: { include: { order: { include: { customer: true } } } } } } },
    })
    if (!update || !update.publishedAt) {
      return NextResponse.json({ ok: false, error: 'The published production update is no longer available.' }, { status: 404 })
    }

    const customer = update.stage.journey.order.customer
    const orderNumber = update.stage.journey.order.orderNumber
    const stageName = update.stage.publishedName ?? update.stage.draftName
    const subject = `Production update for ${orderNumber} — ${update.publishedTitle ?? update.draftTitle}`
    const result = await sendLoggedEmail({
      journeyId: update.stage.journey.id,
      productionUpdateId: update.id,
      type: 'PRODUCTION_UPDATE',
      recipientEmail: customer.email,
      idempotencyKey: original.idempotencyKey,
      subject,
      send: () => sendProductionUpdateEmail({
        customerName: customer.name,
        customerEmail: customer.email,
        orderNumber,
        stageName,
        title: update.publishedTitle ?? update.draftTitle,
        body: update.publishedBody ?? update.draftBody,
        occurredAt: update.publishedOccurredAt ?? update.draftOccurredAt,
        nextMilestone: update.publishedNextMilestone,
        estimatedAt: update.publishedEstimatedAt,
      }),
    })
    if (!result.ok) {
      return NextResponse.json({ ok: false, error: 'The retry failed — see the new delivery status in Notifications.' }, { status: 502 })
    }
    return NextResponse.json({ ok: true })
  }

  if (!original.stageId || !original.stageName) {
    return NextResponse.json({ ok: false, error: 'This notification predates retry support and cannot be resent.' }, { status: 400 })
  }

  const journey = await prisma.journey.findUnique({
    where: { id: original.journeyId },
    include: { order: { include: { customer: true } } },
  })

  if (!journey) {
    return NextResponse.json({ ok: false, error: 'Journey not found.' }, { status: 404 })
  }

  const result = await sendAndRecordStageNotification({
    journeyId: original.journeyId,
    stageId: original.stageId,
    stageName: original.stageName,
    orderNumber: journey.order.orderNumber,
    customerEmail: journey.order.customer.email,
    customerName: journey.order.customer.name,
  })

  if (!result.ok) {
    return NextResponse.json({ ok: false, error: 'The retry also failed — see the new entry in Notifications for details.' }, { status: 502 })
  }

  return NextResponse.json({ ok: true })
}
