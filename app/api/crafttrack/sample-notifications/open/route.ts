import { prisma } from '@/lib/prisma'
import { verifySampleEmailTrackingToken } from '@/lib/crafttrack/sample-email-tracking'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const PIXEL = Buffer.from('R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=', 'base64')

export async function GET(request: Request) {
  const token = new URL(request.url).searchParams.get('token') ?? ''
  const payload = verifySampleEmailTrackingToken(token)
  if (payload?.action === 'open') {
    await prisma.sampleNotification.updateMany({
      where: { id: payload.notificationId },
      data: { openedAt: new Date(), openCount: { increment: 1 } },
    }).catch(() => undefined)
  }
  return new Response(PIXEL, {
    status: 200,
    headers: {
      'Content-Type': 'image/gif',
      'Content-Length': String(PIXEL.length),
      'Cache-Control': 'no-store, no-cache, must-revalidate, private',
      Pragma: 'no-cache',
    },
  })
}
