import { NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireAdminSession } from '@/lib/crafttrack/require-admin-session'
import { sendAndRecordStageNotification } from '@/lib/crafttrack/send-stage-notification'
import { sendLoggedEmail } from '@/lib/crafttrack/send-logged-email'
import { sendProductionUpdateEmail, sendWelcomeEmail, sendOrderSummaryEmail } from '@/lib/crafttrack/notification-email'

export const runtime = 'nodejs'

// Bodyless POST — the notificationId route param is the only input.
// Stage-published retries append a new attempt row; idempotent welcome,
// order-summary and production-update retries reuse their reserved row.
export async function POST(_request: Request, props: { params: Promise<{ notificationId: string }> }) {
  const params = await props.params
  const auth = await requireAdminSession()
  if (!auth.ok) return auth.response

  const original = await prisma.notification.findUnique({ where: { id: params.notificationId } })

  if (!original) {
    return NextResponse.json({ ok: false, error: 'Notification not found.' }, { status: 404 })
  }
  if (original.status !== 'FAILED') {
    return NextResponse.json({ ok: false, error: 'Only a failed notification can be retried.' }, { status: 400 })
  }

  if ((original.type === 'CUSTOMER_WELCOME' || original.type === 'ORDER_SUMMARY') && original.idempotencyKey) {
    const journey = await prisma.journey.findUnique({
      where: { id: original.journeyId },
      include: { order: { include: { customer: true } } },
    })
    if (!journey) return NextResponse.json({ ok: false, error: 'Order journey not found.' }, { status: 404 })

    if (original.type === 'CUSTOMER_WELCOME') {
      if (journey.order.customer.passwordHash) {
        return NextResponse.json({ ok: false, error: 'This customer has already activated their account.' }, { status: 409 })
      }
      const { signCustomerPasswordSetupToken } = await import('@/lib/crafttrack/session')
      const { getCraftTrackBaseUrl } = await import('@/lib/crafttrack/base-url')
      const token = await signCustomerPasswordSetupToken(journey.order.customer.id)
      const setupUrl = `${getCraftTrackBaseUrl()}/crafttrack/set-password?token=${encodeURIComponent(token)}`
      const result = await sendLoggedEmail({
        journeyId: journey.id,
        type: 'CUSTOMER_WELCOME',
        recipientEmail: journey.order.customer.email,
        idempotencyKey: original.idempotencyKey,
        subject: 'Welcome to TAPIS GLOBAL CraftTrack',
        send: () => sendWelcomeEmail({
          customerName: journey.order.customer.name,
          customerEmail: journey.order.customer.email,
          setupUrl,
        }),
      })
      return result.ok
        ? NextResponse.json({ ok: true })
        : NextResponse.json({ ok: false, error: 'The welcome email could not be resent.' }, { status: 502 })
    }

    const subject = `Your TAPIS GLOBAL order details — ${journey.order.orderNumber}`
    const result = await sendLoggedEmail({
      journeyId: journey.id,
      type: 'ORDER_SUMMARY',
      recipientEmail: journey.order.customer.email,
      idempotencyKey: original.idempotencyKey,
      subject,
      send: () => sendOrderSummaryEmail({
        customerName: journey.order.customer.name,
        customerEmail: journey.order.customer.email,
        orderNumber: journey.order.orderNumber,
        productName: journey.productName,
        category: journey.category,
        size: journey.size,
        quantity: journey.quantity,
        material: journey.material,
        colour: journey.colour,
        designReference: journey.designReference,
        specificationNotes: journey.specificationNotes,
      }),
    })
    return result.ok
      ? NextResponse.json({ ok: true })
      : NextResponse.json({ ok: false, error: 'The order-summary email could not be resent.' }, { status: 502 })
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
