import type { PrismaClient } from '@prisma/client'
import { PENDING_LEASE_MS } from '../notification-lease'
import type { SampleStageName, SampleDecision } from './constants'
import {
  sampleDispatchedSubject,
  sampleEvaluationAdminSubject,
  sampleEvaluationRequestSubject,
  sampleUpdateSubject,
  sendSampleDispatchedEmail,
  sendSampleEvaluationAdminEmail,
  sendSampleEvaluationRequestEmail,
  sendSampleUpdateEmail,
} from './sample-emails'

type NotificationDb = Pick<PrismaClient, 'sampleNotification'>
type FullDb = Pick<PrismaClient, 'sampleNotification' | 'sampleOrder' | 'sampleUpdate' | 'adminUser'>
export type DeliveryState = 'SENT' | 'FAILED' | 'SKIPPED'

type LoggedInput = {
  sampleOrderId: string
  updateId?: string
  type: 'UPDATE_PUBLISHED' | 'DISPATCHED' | 'EVALUATION_REQUESTED' | 'EVALUATION_SUBMITTED_ADMIN'
  recipientEmail: string
  idempotencyKey: string
  subject: string
  send: () => Promise<void>
}

/** Same reserve -> send -> record discipline as lib/crafttrack/send-logged-email.ts,
 * against the separate sample notification table: the unique idempotencyKey makes a
 * duplicate or simultaneous request unable to send the same email twice, a FAILED row
 * (or a PENDING row whose lease expired) is taken over by a compare-and-set, and a
 * provider failure is recorded and stays retryable. Never throws. */
export async function sendLoggedSampleEmail(input: LoggedInput, deps: { db?: NotificationDb } = {}): Promise<DeliveryState> {
  const db = deps.db ?? ((await import('@/lib/prisma')).prisma as unknown as NotificationDb)
  let id: string

  const claim = async (rowId: string): Promise<boolean> => {
    const lease = new Date()
    const res = await db.sampleNotification.updateMany({
      where: {
        id: rowId,
        OR: [{ status: 'FAILED' }, { status: 'PENDING', sentAt: { lt: new Date(lease.getTime() - PENDING_LEASE_MS) } }],
      },
      data: { status: 'PENDING', sentAt: lease, errorMessage: null },
    })
    return res.count === 1
  }

  try {
    const existing = await db.sampleNotification.findUnique({ where: { idempotencyKey: input.idempotencyKey } })
    if (existing) {
      if (existing.status === 'SENT') return 'SKIPPED'
      if (!(await claim(existing.id))) return 'SKIPPED'
      id = existing.id
    } else {
      try {
        const created = await db.sampleNotification.create({
          data: {
            sampleOrderId: input.sampleOrderId,
            updateId: input.updateId,
            type: input.type,
            recipientEmail: input.recipientEmail,
            subject: input.subject,
            idempotencyKey: input.idempotencyKey,
            status: 'PENDING',
          },
        })
        id = created.id
      } catch {
        return 'SKIPPED' // another request reserved this email first
      }
    }
  } catch {
    console.error('[crafttrack] could not reserve sample email delivery', { type: input.type })
    return 'FAILED'
  }

  try {
    await input.send()
    await db.sampleNotification.update({ where: { id }, data: { status: 'SENT', errorMessage: null, sentAt: new Date() } })
    return 'SENT'
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown email delivery error'
    await db.sampleNotification
      .update({ where: { id }, data: { status: 'FAILED', errorMessage: message.slice(0, 500), sentAt: new Date() } })
      .catch(() => undefined)
    console.error('[crafttrack] sample email delivery failed', { type: input.type, notificationId: id })
    return 'FAILED'
  }
}

async function getDb(db?: FullDb): Promise<FullDb> {
  return db ?? ((await import('@/lib/prisma')).prisma as unknown as FullDb)
}

/** Customer email for a published progress update. Called after the publish
 * transaction commits; never throws. */
export async function notifySampleUpdatePublished(input: { sampleOrderId: string; updateId: string }, deps: { db?: FullDb } = {}): Promise<DeliveryState> {
  try {
    const db = await getDb(deps.db)
    const update = await db.sampleUpdate.findFirst({
      where: { id: input.updateId, sampleOrderId: input.sampleOrderId, publishedAt: { not: null } },
      select: {
        title: true, body: true, stage: true,
        media: { where: { isPublished: true }, select: { id: true } },
        sampleOrder: { select: { id: true, sampleNumber: true, productName: true, customer: { select: { name: true, email: true } } } },
      },
    })
    if (!update) return 'FAILED'
    const s = update.sampleOrder
    return await sendLoggedSampleEmail(
      {
        sampleOrderId: s.id,
        updateId: input.updateId,
        type: 'UPDATE_PUBLISHED',
        recipientEmail: s.customer.email,
        idempotencyKey: `sample-update:${input.updateId}`,
        subject: sampleUpdateSubject(s.sampleNumber, update.title),
        send: () =>
          sendSampleUpdateEmail({
            customerName: s.customer.name, customerEmail: s.customer.email, sampleNumber: s.sampleNumber, productName: s.productName,
            stage: update.stage as SampleStageName, title: update.title, body: update.body, photoCount: update.media.length,
          }),
      },
      { db },
    )
  } catch (err) {
    console.error('[crafttrack] sample update notification failed', err)
    return 'FAILED'
  }
}

/** Customer email when the sample becomes Dispatched. */
export async function notifySampleDispatched(input: { sampleOrderId: string }, deps: { db?: FullDb } = {}): Promise<DeliveryState> {
  try {
    const db = await getDb(deps.db)
    const s = await db.sampleOrder.findUnique({
      where: { id: input.sampleOrderId },
      select: {
        id: true, sampleNumber: true, productName: true,
        customer: { select: { name: true, email: true } },
        dispatch: { select: { courierName: true, trackingNumber: true, trackingUrl: true, estimatedDelivery: true } },
      },
    })
    if (!s || !s.dispatch) return 'FAILED'
    const d = s.dispatch
    return await sendLoggedSampleEmail(
      {
        sampleOrderId: s.id, type: 'DISPATCHED', recipientEmail: s.customer.email,
        idempotencyKey: `sample-dispatched:${s.id}`, subject: sampleDispatchedSubject(s.sampleNumber),
        send: () =>
          sendSampleDispatchedEmail({
            customerName: s.customer.name, customerEmail: s.customer.email, sampleNumber: s.sampleNumber, productName: s.productName,
            courierName: d.courierName, trackingNumber: d.trackingNumber, trackingUrl: d.trackingUrl, estimatedDelivery: d.estimatedDelivery,
          }),
      },
      { db },
    )
  } catch (err) {
    console.error('[crafttrack] sample dispatch notification failed', err)
    return 'FAILED'
  }
}

/** Customer email when the sample reaches Client Evaluation. */
export async function notifySampleEvaluationRequested(input: { sampleOrderId: string }, deps: { db?: FullDb } = {}): Promise<DeliveryState> {
  try {
    const db = await getDb(deps.db)
    const s = await db.sampleOrder.findUnique({
      where: { id: input.sampleOrderId },
      select: { id: true, sampleNumber: true, productName: true, customer: { select: { name: true, email: true } } },
    })
    if (!s) return 'FAILED'
    return await sendLoggedSampleEmail(
      {
        sampleOrderId: s.id, type: 'EVALUATION_REQUESTED', recipientEmail: s.customer.email,
        idempotencyKey: `sample-evaluation-request:${s.id}`, subject: sampleEvaluationRequestSubject(s.sampleNumber),
        send: () => sendSampleEvaluationRequestEmail({ customerName: s.customer.name, customerEmail: s.customer.email, sampleNumber: s.sampleNumber, productName: s.productName }),
      },
      { db },
    )
  } catch (err) {
    console.error('[crafttrack] sample evaluation request notification failed', err)
    return 'FAILED'
  }
}

/** Admin email(s) when a customer submits an evaluation: one per admin account. */
export async function notifyAdminsOfSampleEvaluation(
  input: { sampleOrderId: string; decision: SampleDecision; rating?: number | null },
  deps: { db?: FullDb } = {},
): Promise<DeliveryState[]> {
  try {
    const db = await getDb(deps.db)
    const s = await db.sampleOrder.findUnique({
      where: { id: input.sampleOrderId },
      select: { id: true, sampleNumber: true, productName: true, customer: { select: { name: true } } },
    })
    if (!s) return ['FAILED']
    const admins = await db.adminUser.findMany({ select: { id: true, email: true } })
    const results: DeliveryState[] = []
    for (const admin of admins) {
      results.push(
        await sendLoggedSampleEmail(
          {
            sampleOrderId: s.id, type: 'EVALUATION_SUBMITTED_ADMIN', recipientEmail: admin.email,
            idempotencyKey: `sample-evaluation-admin:${s.id}:${admin.id}`, subject: sampleEvaluationAdminSubject(s.sampleNumber),
            send: () =>
              sendSampleEvaluationAdminEmail({
                adminEmail: admin.email, sampleId: s.id, sampleNumber: s.sampleNumber, productName: s.productName,
                customerName: s.customer.name, decision: input.decision, rating: input.rating,
              }),
          },
          { db },
        ),
      )
    }
    return results
  } catch (err) {
    console.error('[crafttrack] sample evaluation admin notification failed', err)
    return ['FAILED']
  }
}

/** Retries one failed sample notification by re-running the matching sender:
 * the idempotency key takes over the existing FAILED row (same id and history)
 * and skips it if it was already sent. */
export async function retrySampleNotification(notificationId: string, deps: { db?: FullDb } = {}): Promise<{ status: number; body: { ok: boolean; error?: string } }> {
  const db = await getDb(deps.db)
  const n = await db.sampleNotification.findUnique({ where: { id: notificationId } })
  if (!n) return { status: 404, body: { ok: false, error: 'Notification not found.' } }
  if (n.status === 'SENT') return { status: 400, body: { ok: false, error: 'Only a failed or interrupted notification can be retried.' } }

  let state: DeliveryState
  if (n.type === 'UPDATE_PUBLISHED' && n.updateId) state = await notifySampleUpdatePublished({ sampleOrderId: n.sampleOrderId, updateId: n.updateId }, { db })
  else if (n.type === 'DISPATCHED') state = await notifySampleDispatched({ sampleOrderId: n.sampleOrderId }, { db })
  else if (n.type === 'EVALUATION_REQUESTED') state = await notifySampleEvaluationRequested({ sampleOrderId: n.sampleOrderId }, { db })
  else if (n.type === 'EVALUATION_SUBMITTED_ADMIN') {
    const ev = await db.sampleOrder.findUnique({ where: { id: n.sampleOrderId }, select: { outcome: true, evaluation: { select: { rating: true } } } })
    if (!ev?.outcome) return { status: 400, body: { ok: false, error: 'No evaluation recorded for this sample.' } }
    const states = await notifyAdminsOfSampleEvaluation({ sampleOrderId: n.sampleOrderId, decision: ev.outcome as SampleDecision, rating: ev.evaluation?.rating }, { db })
    state = states.includes('FAILED') ? 'FAILED' : 'SENT'
  } else return { status: 400, body: { ok: false, error: 'This notification cannot be retried.' } }

  if (state === 'SENT') return { status: 200, body: { ok: true } }
  if (state === 'SKIPPED') return { status: 409, body: { ok: false, error: 'This notification was already sent or is being retried by another request. Refresh to see its status.' } }
  return { status: 502, body: { ok: false, error: 'The email provider could not deliver this notification. Check the notification status and try again.' } }
}
