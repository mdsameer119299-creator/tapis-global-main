import type { PrismaClient } from '@prisma/client'
import { claimNotification, sendLoggedEmail } from './send-logged-email'
import { isLeaseExpired } from './notification-lease'
import { sendAndRecordStageNotification } from './send-stage-notification'
import { sendOrderSummaryEmail, sendProductionUpdateEmail, sendWelcomeEmail } from './notification-email'

type Db = Pick<PrismaClient, 'notification' | 'journey' | 'productionUpdate'>

export type RetryResult = { status: number; body: { ok: boolean; error?: string } }

type Deps = {
  db?: Db
  sendWelcome?: typeof sendWelcomeEmail
  sendOrderSummary?: typeof sendOrderSummaryEmail
  sendProductionUpdate?: typeof sendProductionUpdateEmail
  sendStage?: typeof sendAndRecordStageNotification
  /** Builds the customer password-setup link for the welcome email. */
  buildSetupUrl?: (customerId: string) => Promise<string>
}

const NOT_RETRYABLE: RetryResult = { status: 400, body: { ok: false, error: 'Only a failed or interrupted notification can be retried.' } }
/** A PENDING notification whose 5-minute lease is still running: another request
 * is sending it right now, so this one must not. */
const IN_PROGRESS: RetryResult = {
  status: 409,
  body: { ok: false, error: 'This notification is being sent right now. If it does not complete, you can retry in a few minutes.' },
}
/** Recorded on a row whose sender died before a result was written. */
const INTERRUPTED_MESSAGE = 'Delivery did not complete (the sending request was interrupted before a result was recorded).'
/** Returned when another request already sent, or is sending, this notification. */
const ALREADY_HANDLED: RetryResult = {
  status: 409,
  body: { ok: false, error: 'This notification was already sent or is being retried by another request. Refresh to see its status.' },
}
const OK: RetryResult = { status: 200, body: { ok: true } }

async function defaultSetupUrl(customerId: string): Promise<string> {
  const { signCustomerPasswordSetupToken } = await import('@/lib/crafttrack/session')
  const { getCraftTrackBaseUrl } = await import('@/lib/crafttrack/base-url')
  const token = await signCustomerPasswordSetupToken(customerId)
  return `${getCraftTrackBaseUrl()}/crafttrack/set-password?token=${encodeURIComponent(token)}`
}

/** Retries one FAILED notification.
 *
 * Race safety: ownership of the failed notification is taken with an atomic
 * compare-and-set (claimNotification) before anything is sent, so two requests
 * retrying the same row can never both send. The loser gets HTTP 409 and sends
 * nothing; a retry after success is rejected the same way (400 once the row is
 * SENT, 409 if it raced). The notification id and its history are preserved. */
export async function retryNotification(notificationId: string, deps: Deps = {}): Promise<RetryResult> {
  const db = deps.db ?? ((await import('@/lib/prisma')).prisma as unknown as Db)
  const sendWelcome = deps.sendWelcome ?? sendWelcomeEmail
  const sendOrderSummary = deps.sendOrderSummary ?? sendOrderSummaryEmail
  const sendProductionUpdate = deps.sendProductionUpdate ?? sendProductionUpdateEmail
  const sendStage = deps.sendStage ?? sendAndRecordStageNotification
  const buildSetupUrl = deps.buildSetupUrl ?? defaultSetupUrl

  const original = await db.notification.findUnique({ where: { id: notificationId } })
  if (!original) return { status: 404, body: { ok: false, error: 'Notification not found.' } }
  // Retryable: FAILED, or PENDING whose lease has expired (the sender died).
  // SENT is never retryable; a PENDING row with a live lease belongs to another
  // request. This early check only avoids pointless work: the atomic claim taken
  // before any send is what actually guarantees a single sender.
  if (original.status === 'PENDING') {
    if (!isLeaseExpired(original.sentAt)) return IN_PROGRESS
  } else if (original.status !== 'FAILED') {
    return NOT_RETRYABLE
  }

  const outcome = (r: { ok: boolean; skipped?: boolean }, failure: string): RetryResult =>
    r.skipped ? ALREADY_HANDLED : r.ok ? OK : { status: 502, body: { ok: false, error: failure } }

  // ── Welcome and order-summary: idempotent, claimed inside sendLoggedEmail ──
  if ((original.type === 'CUSTOMER_WELCOME' || original.type === 'ORDER_SUMMARY') && original.idempotencyKey) {
    const journey = await db.journey.findUnique({
      where: { id: original.journeyId },
      include: { order: { include: { customer: true } } },
    })
    if (!journey) return { status: 404, body: { ok: false, error: 'Order journey not found.' } }
    const customer = journey.order.customer

    if (original.type === 'CUSTOMER_WELCOME') {
      if (customer.passwordHash) {
        return { status: 409, body: { ok: false, error: 'This customer has already activated their account.' } }
      }
      const setupUrl = await buildSetupUrl(customer.id)
      const result = await sendLoggedEmail({
        journeyId: journey.id,
        type: 'CUSTOMER_WELCOME',
        recipientEmail: customer.email,
        idempotencyKey: original.idempotencyKey,
        subject: 'Welcome to TAPIS GLOBAL CraftTrack',
        send: () => sendWelcome({ customerName: customer.name, customerEmail: customer.email, setupUrl }),
      }, { db })
      return outcome(result, 'The welcome email could not be resent.')
    }

    const result = await sendLoggedEmail({
      journeyId: journey.id,
      type: 'ORDER_SUMMARY',
      recipientEmail: customer.email,
      idempotencyKey: original.idempotencyKey,
      subject: `Your TAPIS GLOBAL order details — ${journey.order.orderNumber}`,
      send: () => sendOrderSummary({
        customerName: customer.name,
        customerEmail: customer.email,
        orderNumber: journey.order.orderNumber,
        productName: journey.productName,
        category: journey.category,
        size: journey.size,
        quantity: journey.quantity,
        material: journey.material,
        colour: journey.colour,
        designReference: journey.designReference,
        specificationNotes: journey.specificationNotes,
      }),
    }, { db })
    return outcome(result, 'The order-summary email could not be resent.')
  }

  // ── Production update: idempotent, claimed inside sendLoggedEmail ──────────
  if (original.type === 'PRODUCTION_UPDATE' && original.productionUpdateId && original.idempotencyKey) {
    const update = await db.productionUpdate.findUnique({
      where: { id: original.productionUpdateId },
      include: { stage: { include: { journey: { include: { order: { include: { customer: true } } } } } } },
    })
    if (!update || !update.publishedAt) {
      return { status: 404, body: { ok: false, error: 'The published production update is no longer available.' } }
    }

    const customer = update.stage.journey.order.customer
    const orderNumber = update.stage.journey.order.orderNumber
    const stageName = update.stage.publishedName ?? update.stage.draftName
    const result = await sendLoggedEmail({
      journeyId: update.stage.journey.id,
      productionUpdateId: update.id,
      type: 'PRODUCTION_UPDATE',
      recipientEmail: customer.email,
      idempotencyKey: original.idempotencyKey,
      subject: `Production update for ${orderNumber} — ${update.publishedTitle ?? update.draftTitle}`,
      send: () => sendProductionUpdate({
        customerName: customer.name,
        customerEmail: customer.email,
        orderNumber,
        stageName,
        title: update.publishedTitle ?? update.draftTitle,
        body: update.publishedBody ?? update.draftBody,
        occurredAt: update.publishedOccurredAt ?? update.draftOccurredAt,
        nextMilestone: update.publishedNextMilestone,
        estimatedAt: update.publishedEstimatedAt,
      }),
    }, { db })
    return outcome(result, 'The retry failed — see the new delivery status in Notifications.')
  }

  // ── Stage-published: every attempt appends its own row (history), so the claim
  // is taken on the ORIGINAL failed/interrupted row and released afterwards. ──
  if (!original.stageId || !original.stageName) {
    return { status: 400, body: { ok: false, error: 'This notification predates retry support and cannot be resent.' } }
  }

  const journey = await db.journey.findUnique({
    where: { id: original.journeyId },
    include: { order: { include: { customer: true } } },
  })
  if (!journey) return { status: 404, body: { ok: false, error: 'Journey not found.' } }

  const lease = await claimNotification(db, original.id, { clearError: false })
  if (!lease) return ALREADY_HANDLED

  try {
    // A later successful delivery for this stage means the customer was already
    // told; retrying this older failure would send a duplicate.
    const later = await db.notification.findFirst({
      where: { journeyId: original.journeyId, stageId: original.stageId, type: 'STAGE_PUBLISHED', status: 'SENT', sentAt: { gt: original.sentAt } },
      select: { id: true },
    })
    if (later) return ALREADY_HANDLED

    const result = await sendStage({
      journeyId: original.journeyId,
      stageId: original.stageId,
      stageName: original.stageName,
      orderNumber: journey.order.orderNumber,
      customerEmail: journey.order.customer.email,
      customerName: journey.order.customer.name,
    }, { db: db as never })

    return result.ok
      ? OK
      : { status: 502, body: { ok: false, error: 'The retry also failed — see the new entry in Notifications for details.' } }
  } finally {
    // Hand the original row back as FAILED with its original timestamp and error
    // (a row that was an abandoned PENDING gets the interrupted message so the
    // history says why); only release if this request still holds the lease.
    await db.notification.updateMany({
      where: { id: original.id, status: 'PENDING', sentAt: lease },
      data: { status: 'FAILED', sentAt: original.sentAt, errorMessage: original.errorMessage ?? INTERRUPTED_MESSAGE },
    }).catch(() => undefined)
  }
}
