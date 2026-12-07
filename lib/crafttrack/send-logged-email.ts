import { prisma } from '@/lib/prisma'
import type { NotificationType } from '@prisma/client'

type NotificationDb = {
  notification: {
    findUnique(args: { where: { idempotencyKey: string } }): Promise<any>
    create(args: { data: Record<string, unknown> }): Promise<any>
    update(args: { where: { id: string }; data: Record<string, unknown> }): Promise<any>
  }
}

type Input = {
  journeyId: string
  type: NotificationType
  recipientEmail: string
  idempotencyKey: string
  subject: string
  productionUpdateId?: string
  send: () => Promise<void>
}

/** Reserves a delivery row before sending so duplicate requests cannot
 * dispatch the same email concurrently. Provider failures remain retryable. */
export async function sendLoggedEmail(input: Input, deps: { db?: NotificationDb } = {}): Promise<{ ok: boolean; skipped?: boolean }> {
  const db = deps.db ?? prisma
  let notificationId: string
  try {
    const existing = await db.notification.findUnique({ where: { idempotencyKey: input.idempotencyKey } })
    if (existing?.status === 'SENT') return { ok: true, skipped: true }
    const pendingIsRecent = existing?.status === 'PENDING' && Date.now() - existing.sentAt.getTime() < 5 * 60 * 1000
    if (pendingIsRecent) return { ok: false, skipped: true }

    const notification = existing
      ? await db.notification.update({
          where: { id: existing.id },
          data: { status: 'PENDING', errorMessage: null, sentAt: new Date() },
        })
      : await db.notification.create({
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
    notificationId = notification.id
  } catch (error) {
    // A unique-key race means another request reserved this email first.
    const existing = await db.notification.findUnique({ where: { idempotencyKey: input.idempotencyKey } }).catch(() => null)
    if (existing) return { ok: false, skipped: true }
    console.error('[crafttrack] could not reserve email delivery', { type: input.type })
    return { ok: false }
  }

  try {
    await input.send()
    await db.notification.update({
      where: { id: notificationId },
      data: { status: 'SENT', errorMessage: null, sentAt: new Date() },
    })
    return { ok: true }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown email delivery error'
    await db.notification.update({
      where: { id: notificationId },
      data: { status: 'FAILED', errorMessage: message.slice(0, 500), sentAt: new Date() },
    }).catch(() => undefined)
    console.error('[crafttrack] email delivery failed', { type: input.type, notificationId })
    return { ok: false }
  }
}
