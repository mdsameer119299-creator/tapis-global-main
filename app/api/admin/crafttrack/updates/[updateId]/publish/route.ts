import { NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireAdminSession, actorEmail } from '@/lib/crafttrack/require-admin-session'
import { sendLoggedEmail } from '@/lib/crafttrack/send-logged-email'
import { sendProductionUpdateEmail } from '@/lib/crafttrack/notification-email'

export const runtime = 'nodejs'

export async function POST(_request: Request, props: { params: Promise<{ updateId: string }> }) {
  const params = await props.params
  const auth = await requireAdminSession()
  if (!auth.ok) return auth.response

  try {
    const published = await prisma.$transaction(async (tx) => {
      const current = await tx.productionUpdate.findUnique({
        where: { id: params.updateId },
        include: { stage: { include: { journey: { include: { order: { include: { customer: true } } } } } } },
      })
      if (!current) return null

      // Optimistic version check prevents two concurrent publish clicks from
      // generating the same version or racing the customer-visible snapshot.
      const changed = await tx.productionUpdate.updateMany({
        where: { id: current.id, version: current.version },
        data: {
          publishedTitle: current.draftTitle,
          publishedBody: current.draftBody,
          publishedOccurredAt: current.draftOccurredAt,
          publishedNextMilestone: current.draftNextMilestone,
          publishedEstimatedAt: current.draftEstimatedAt,
          publishedAt: new Date(),
          publishedBy: actorEmail(auth.session),
          version: { increment: 1 },
        },
      })
      if (changed.count !== 1) throw new Error('This update was published elsewhere. Refresh and try again.')

      await tx.productionUpdateMedia.updateMany({
        where: { updateId: current.id },
        data: { isPublished: true },
      })
      await tx.stageEvent.create({
        data: {
          stageId: current.stageId,
          type: 'PRODUCTION_UPDATE_PUBLISHED',
          summary: `${current.draftTitle} published`,
          visibleToCustomer: true,
          actor: actorEmail(auth.session),
        },
      })

      const update = await tx.productionUpdate.findUniqueOrThrow({ where: { id: current.id } })
      return {
        update,
        stageName: current.stage.publishedName ?? current.stage.draftName,
        journeyId: current.stage.journey.id,
        orderNumber: current.stage.journey.order.orderNumber,
        customerName: current.stage.journey.order.customer.name,
        customerEmail: current.stage.journey.order.customer.email,
      }
    })

    if (!published) return NextResponse.json({ ok: false, error: 'Production update not found.' }, { status: 404 })

    const subject = `Production update for ${published.orderNumber} — ${published.update.publishedTitle}`
    const delivery = await sendLoggedEmail({
      journeyId: published.journeyId,
      productionUpdateId: published.update.id,
      type: 'PRODUCTION_UPDATE',
      recipientEmail: published.customerEmail,
      idempotencyKey: `production-update:${published.update.id}:${published.update.version}`,
      subject,
      send: () => sendProductionUpdateEmail({
        customerName: published.customerName,
        customerEmail: published.customerEmail,
        orderNumber: published.orderNumber,
        stageName: published.stageName,
        title: published.update.publishedTitle ?? published.update.draftTitle,
        body: published.update.publishedBody ?? published.update.draftBody,
        occurredAt: published.update.publishedOccurredAt ?? published.update.draftOccurredAt,
        nextMilestone: published.update.publishedNextMilestone,
        estimatedAt: published.update.publishedEstimatedAt,
      }),
    })

    return NextResponse.json({ ok: true, update: published.update, notification: delivery.ok ? 'SENT' : 'FAILED' })
  } catch (error) {
    console.error('[crafttrack] production update publish failed', error)
    return NextResponse.json({ ok: false, error: 'Could not publish this update. Refresh and try again.' }, { status: 409 })
  }
}
