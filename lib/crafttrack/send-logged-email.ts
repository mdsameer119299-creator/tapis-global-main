import { prisma } from '@/lib/prisma'
import type { NotificationType } from '@prisma/client'

type Input = {
  journeyId: string
  type: NotificationType
  recipientEmail: string
  idempotencyKey: string
  subject: string
  productionUpdateId?: string
  send: () => Promise<void>
}

export async function sendLoggedEmail(input: Input): Promise<{ ok: boolean; skipped?: boolean }> {
  const existing = await prisma.notification.findUnique({ where: { idempotencyKey: input.idempotencyKey } })
  if (existing?.status === 'SENT') return { ok: true, skipped: true }
  // A PENDING row may mean another request is currently delivering the same
  // message. Do not race it and send duplicates.
  if (existing?.status === 'PENDING') return { ok: false, skipped: true }

  const notification = existing
    ? await prisma.notification.update({
        where: { id: existing.id },
        data: { status: 'PENDING', errorMessage: null, sentAt: new Date() },
      })
    : await prisma.notification.create({
        data: {
          journeyId: input.journeyId,
          productionUpdateId: input.productionUpdateId,
          type: input.type,
          channel: 'EMAIL',
          recipientEmail: input.recipientEmail,
          subject: input.subject,
          idempotencyKey: input.idempotencyKey,
          status: 'PENDING',
        },
      })

  try {
    await input.send()
    await prisma.notification.update({
      where: { id: notification.id },
      data: { status: 'SENT', errorMessage: null, sentAt: new Date() },
    })
    return { ok: true }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown email delivery error'
    await prisma.notification.update({
      where: { id: notification.id },
      data: { status: 'FAILED', errorMessage: message.slice(0, 500), sentAt: new Date() },
    })
    console.error('[crafttrack] email delivery failed', { type: input.type, notificationId: notification.id })
    return { ok: false }
  }
}
