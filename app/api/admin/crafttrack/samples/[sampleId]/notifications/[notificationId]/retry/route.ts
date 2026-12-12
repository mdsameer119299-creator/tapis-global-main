import { NextResponse } from 'next/server'
import { adminGate } from '@/lib/crafttrack/samples/route-helpers'
import { retrySampleNotification } from '@/lib/crafttrack/samples/sample-notifications'

export const runtime = 'nodejs'

export async function POST(_r: Request, props: { params: Promise<{ sampleId: string; notificationId: string }> }) {
  const gate = await adminGate()
  if (!gate.ok) return gate.response
  const { sampleId, notificationId } = await props.params
  const { prisma } = await import('@/lib/prisma')
  const owns = await prisma.sampleNotification.findFirst({ where: { id: notificationId, sampleOrderId: sampleId }, select: { id: true } })
  if (!owns) return NextResponse.json({ ok: false, error: 'Notification not found.' }, { status: 404 })
  const result = await retrySampleNotification(notificationId)
  return NextResponse.json(result.body, { status: result.status })
}
