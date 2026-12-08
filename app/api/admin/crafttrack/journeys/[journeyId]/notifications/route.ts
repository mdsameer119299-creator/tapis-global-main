import { NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireAdminSession } from '@/lib/crafttrack/require-admin-session'

export const runtime = 'nodejs'

export async function GET(_request: Request, props: { params: Promise<{ journeyId: string }> }) {
  const params = await props.params;
  const auth = await requireAdminSession()
  if (!auth.ok) return auth.response

  const notifications = await prisma.notification.findMany({
    where: { journeyId: params.journeyId },
    orderBy: { sentAt: 'desc' },
  })

  return NextResponse.json({ ok: true, notifications })
}
