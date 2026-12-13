import { NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { verifySampleEmailTrackingToken } from '@/lib/crafttrack/sample-email-tracking'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  const token = new URL(request.url).searchParams.get('token') ?? ''
  const payload = verifySampleEmailTrackingToken(token)
  if (!payload || payload.action !== 'click' || !payload.target) {
    return NextResponse.json({ ok: false, error: 'This email link is invalid or has expired.' }, { status: 400 })
  }

  await prisma.sampleNotification.updateMany({
    where: { id: payload.notificationId },
    data: { clickedAt: new Date(), lastClickedAt: new Date(), clickCount: { increment: 1 } },
  }).catch(() => undefined)

  return NextResponse.redirect(payload.target, 302)
}
