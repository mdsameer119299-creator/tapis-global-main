import type { NotificationType, PrismaClient } from '@prisma/client'
import { PENDING_LEASE_MS } from './notification-lease'
import { runWithSampleEmailTracking } from './sample-email-tracking'

type NotificationDb = Pick<PrismaClient, 'notification'>

type Input = {
  journeyId: string
  type: NotificationType
  recipientEmail: string
  idempotencyKey: string
  subject: string
  productionUpdateId?: string
  send: () => Promise<void>
}

export { PENDING_LEASE_MS }

export type LoggedEmailResult = {
  ok: boolean
  /** True when this call did NOT send because another request owns, or already
   * completed, the delivery. `ok` is true for "already sent", false for "in progress". */
  skipped?: boolean
  reason?: 'already-sent' | 'in-progress'
}

/** Atomically takes ownership of a notification row that is FAILED, or PENDING
 * with an expired lease, by moving it to PENDING with a fresh lease timestamp.
 *
 * This is a compare-and-set: the status test and the write happen in ONE SQL
 * statement. When two requests race, PostgreSQL makes the second wait for the
 * first row lock and then re-evaluates the WHERE clause against the row the first
 * request just wrote; it no longer matches (status is PENDING with a fresh lease),
 * so the second updates zero rows and loses. Only one caller can ever win.
 * Never replace this with a read followed by a write.
 *
 * Returns the lease timestamp when claimed, or null when someone else holds or
 * has completed the row. The row id, recipient, subject and history are preserved. */
export async function claimNotification(
  db: NotificationDb,
  id: string,
  opts: { clearError?: boolean } = {},
): Promise<Date | null> {
  const lease = new Date()
  const claimed = await db.notification.updateMany({
    where: {
      id,
      OR: [
        { status: 'FAILED' },
        { status: 'PENDING', sentAt: { lt: new Date(lease.getTime() - PENDING_LEASE_MS) } },
      ],
    },
    data: { status: 'PENDING', sentAt: lease, ...(opts.clearError === false ? {} : { errorMessage: null }) },
  })
  return claimed.count === 1 ? lease : null
}

/** Reserves a delivery row before sending so duplicate or simultaneous requests
 * cannot dispatch the same email. Ownership is taken atomically (see
 * claimNotification): a brand-new key is reserved by the unique index on
 * idempotencyKey, an existing FAILED or expired-PENDING row by compare-and-set.
 * Provider failures remain retryable. */
export async function sendLoggedEmail(input: Input, deps: { db?: NotificationDb } = {}): Promise<LoggedEmailResult> {
  const db = deps.db ?? (await import('@/lib/prisma')).prisma
  let notificationId: string

  try {
    const existing = await db.notification.findUnique({ where: { idempotencyKey: input.idempotencyKey } })

    if (existing) {
      if (existing.status === 'SENT') return { ok: true, skipped: true, reason: 'already-sent' }
      if (!(await claimNotification(db, existing.id))) return await lostClaim(db, input.idempotencyKey)
      notificationId = existing.id
    } else {
      try {
        const notification = await db.notification.create({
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
        // The unique index on idempotencyKey is the lock: another request
        // reserved this email first, so this one must not send.
        const raced = await db.notification.findUnique({ where: { idempotencyKey: input.idempotencyKey } }).catch(() => null)
        if (raced) return await lostClaim(db, input.idempotencyKey)
        throw error
      }
    }
  } catch {
    console.error('[crafttrack] could not reserve email delivery', { type: input.type })
    return { ok: false }
  }

  try {
    // Production-order emails get the open pixel only (no link rewriting); tracking never changes delivery.
    await runWithSampleEmailTracking(notificationId, input.send, 'production')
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

/** This call lost the claim: report whether the email was already delivered or
 * is being sent by another request. Never sends. */
async function lostClaim(db: NotificationDb, idempotencyKey: string): Promise<LoggedEmailResult> {
  const current = await db.notification.findUnique({ where: { idempotencyKey } }).catch(() => null)
  return current?.status === 'SENT'
    ? { ok: true, skipped: true, reason: 'already-sent' }
    : { ok: false, skipped: true, reason: 'in-progress' }
}
