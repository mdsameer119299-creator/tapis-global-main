import { NextResponse } from 'next/server'
import { cookies } from 'next/headers'
import { prisma } from '@/lib/prisma'
import { CUSTOMER_SESSION_COOKIE, verifyCustomerSession } from '@/lib/crafttrack/session'
import { getCraftTrackPrivateMediaResponse } from '@/lib/crafttrack/private-media'

export const runtime = 'nodejs'

export async function GET(_request: Request, props: { params: Promise<{ mediaId: string }> }) {
  const params = await props.params
  const token = (await cookies()).get(CUSTOMER_SESSION_COOKIE)?.value
  const session = token ? await verifyCustomerSession(token) : null
  if (!session) return NextResponse.json({ ok: false, error: 'Unauthorized' }, { status: 401 })

  const media = await prisma.productionUpdateMedia.findUnique({
    where: { id: params.mediaId },
    include: {
      update: {
        include: {
          stage: {
            include: {
              journey: { include: { order: { select: { id: true, customerId: true } } } },
            },
          },
        },
      },
    },
  })
  if (!media || !media.isPublished || !media.update.publishedAt) {
    return NextResponse.json({ ok: false, error: 'Media not found.' }, { status: 404 })
  }

  const order = media.update.stage.journey.order
  const ownsOrder = session.scope === 'order'
    ? session.orderId === order.id
    : session.customerId === order.customerId
  if (!ownsOrder) return NextResponse.json({ ok: false, error: 'Media not found.' }, { status: 404 })

  return getCraftTrackPrivateMediaResponse(media.blobPath)
}
