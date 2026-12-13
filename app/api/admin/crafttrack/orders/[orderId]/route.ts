import { NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireAdminSession } from '@/lib/crafttrack/require-admin-session'

export const runtime = 'nodejs'

export async function GET(_request: Request, props: { params: Promise<{ orderId: string }> }) {
  const params = await props.params;
  const auth = await requireAdminSession()
  if (!auth.ok) return auth.response

  const order = await prisma.order.findUnique({
    where: { id: params.orderId },
    include: {
      customer: true,
      journeys: {
        orderBy: { createdAt: 'asc' },
        include: {
          journeyTemplate: { select: { name: true } },
          currentStage: { select: { id: true, publishedName: true, draftName: true } },
          stages: { select: { id: true, draftStatus: true, publishedStatus: true }, orderBy: { sequence: 'asc' } },
        },
      },
    },
  })

  if (!order) {
    return NextResponse.json({ ok: false, error: 'Order not found.' }, { status: 404 })
  }

  return NextResponse.json({ ok: true, order })
}

/**
 * Delete only an order that has never exposed production history to a customer.
 * Sent emails, published stages/updates, messages and media are protected.
 */
export async function DELETE(_request: Request, props: { params: Promise<{ orderId: string }> }) {
  const auth = await requireAdminSession()
  if (!auth.ok) return auth.response
  const { orderId } = await props.params

  const result = await prisma.$transaction(async (tx) => {
    const order = await tx.order.findUnique({
      where: { id: orderId },
      select: {
        id: true,
        journeys: {
          select: {
            completedAt: true,
            messages: { select: { id: true }, take: 1 },
            notifications: { where: { status: 'SENT' }, select: { id: true }, take: 1 },
            media: { select: { id: true }, take: 1 },
            stages: {
              select: {
                publishedAt: true,
                media: { select: { id: true }, take: 1 },
                productionUpdates: {
                  select: {
                    publishedAt: true,
                    media: { select: { id: true }, take: 1 },
                  },
                },
              },
            },
          },
        },
      },
    })

    if (!order) return { ok: false as const, status: 404, error: 'Production order not found.' }

    const hasCustomerHistory = order.journeys.some((journey) =>
      Boolean(journey.completedAt) ||
      journey.messages.length > 0 ||
      journey.notifications.length > 0 ||
      journey.media.length > 0 ||
      journey.stages.some((stage) =>
        Boolean(stage.publishedAt) ||
        stage.media.length > 0 ||
        stage.productionUpdates.some((update) => Boolean(update.publishedAt) || update.media.length > 0),
      ),
    )

    if (hasCustomerHistory) {
      return {
        ok: false as const,
        status: 409,
        error: 'This production order has customer-visible history, sent notifications, or attached media and cannot be deleted. Keep it as part of the business record.',
      }
    }

    const deleted = await tx.order.deleteMany({ where: { id: order.id } })
    if (deleted.count !== 1) {
      return { ok: false as const, status: 409, error: 'This order changed while you were deleting it. Refresh and try again.' }
    }
    return { ok: true as const }
  }, { isolationLevel: 'Serializable' })

  if (!result.ok) return NextResponse.json({ ok: false, error: result.error }, { status: result.status })
  return NextResponse.json({ ok: true })
}
