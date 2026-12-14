import type { PrismaClient } from '@prisma/client'
import { PENDING_LEASE_MS } from '../notification-lease'
import { signCustomerPasswordSetupToken } from '../session'
import { runWithSampleEmailTracking } from '../sample-email-tracking'
import { INTERNAL_SAMPLE_TYPES } from '../email-open'
import { getCraftTrackBaseUrl } from '../base-url'
import { sendWelcomeEmail } from '../notification-email'
import { reviewTitle, sampleStageLabel, type SampleDecision, type SampleStageName, type SampleWorkflowName } from './constants'
import {
  sampleDispatchedSubject,
  sampleEvaluationAdminSubject,
  sampleEvaluationCustomerSubject,
  sampleEvaluationRequestSubject,
  sampleUpdateSubject,
  sendSampleDispatchedEmail,
  sendSampleEvaluationAdminEmail,
  sendSampleEvaluationCustomerEmail,
  sendSampleEvaluationRequestEmail,
  sendSampleUpdateEmail,
} from './sample-emails'

type NotificationDb = Pick<PrismaClient, 'sampleNotification'>
type FullDb = Pick<PrismaClient, 'sampleNotification' | 'sampleOrder' | 'sampleUpdate' | 'sampleDispatch' | 'adminUser'>
export type DeliveryState = 'SENT' | 'FAILED' | 'SKIPPED'

type LoggedInput = {
  sampleOrderId: string
  updateId?: string
  type: 'CUSTOMER_WELCOME' | 'STAGE_CHANGED' | 'UPDATE_PUBLISHED' | 'DISPATCHED' | 'EVALUATION_REQUESTED' | 'EVALUATION_SUBMITTED_ADMIN' | 'EVALUATION_SUBMITTED_CUSTOMER'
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
        OR: [{ status: 'FAILED' }, { status: 'PENDING', attemptedAt: { lt: new Date(lease.getTime() - PENDING_LEASE_MS) } }],
      },
      data: { status: 'PENDING', attemptedAt: lease, errorMessage: null },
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
    // Staff-facing emails carry no tracking image (their open would otherwise be reported back to staff).
    if (INTERNAL_SAMPLE_TYPES.includes(input.type)) await input.send()
    else await runWithSampleEmailTracking(id, input.send)
    await db.sampleNotification.update({ where: { id }, data: { status: 'SENT', errorMessage: null, sentAt: new Date(), attemptedAt: new Date() } })
    return 'SENT'
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown email delivery error'
    await db.sampleNotification
      .update({ where: { id }, data: { status: 'FAILED', errorMessage: message.slice(0, 500), attemptedAt: new Date() } })
      .catch(() => undefined)
    console.error('[crafttrack] sample email delivery failed', { type: input.type, notificationId: id })
    return 'FAILED'
  }
}

async function getDb(db?: FullDb): Promise<FullDb> {
  return db ?? ((await import('@/lib/prisma')).prisma as unknown as FullDb)
}

/** First-time CraftTrack welcome for a newly created sample order. Sent only
 * when the customer has not set a password. The notification is retryable. */
export async function notifySampleWelcome(input: { sampleOrderId: string; resend?: boolean; idempotencyKey?: string }, deps: { db?: FullDb } = {}): Promise<DeliveryState> {
  try {
    const db = await getDb(deps.db)
    const s = await db.sampleOrder.findUnique({
      where: { id: input.sampleOrderId },
      select: { id: true, sampleNumber: true, customer: { select: { id: true, name: true, email: true, passwordHash: true } } },
    })
    if (!s) return 'FAILED'
    if (s.customer.passwordHash) return 'SKIPPED'
    const token = await signCustomerPasswordSetupToken(s.customer.id)
    const setupUrl = `${getCraftTrackBaseUrl()}/crafttrack/set-password?token=${encodeURIComponent(token)}`
    return await sendLoggedSampleEmail({
      sampleOrderId: s.id,
      type: 'CUSTOMER_WELCOME',
      recipientEmail: s.customer.email,
      idempotencyKey: input.idempotencyKey ?? (input.resend ? `sample-welcome:${s.id}:manual:${Date.now()}` : `sample-welcome:${s.id}`),
      subject: input.resend
        ? `Your CraftTrack welcome link has been resent — ${s.sampleNumber}`
        : `Welcome to TAPIS GLOBAL CraftTrack™ — ${s.sampleNumber}`,
      send: () => sendWelcomeEmail({ customerName: s.customer.name, customerEmail: s.customer.email, setupUrl, sampleNumber: s.sampleNumber, resent: !!input.resend }),
    }, { db })
  } catch (err) {
    console.error('[crafttrack] sample welcome notification failed', err)
    return 'FAILED'
  }
}

/** Email the customer after a successful transition to a new sample stage. */
export async function notifySampleStageChanged(input: { sampleOrderId: string; toStage: SampleStageName }, deps: { db?: FullDb } = {}): Promise<DeliveryState> {
  try {
    const db = await getDb(deps.db)
    const s = await db.sampleOrder.findUnique({
      where: { id: input.sampleOrderId },
      select: { id: true, sampleNumber: true, workflow: true, customer: { select: { name: true, email: true } } },
    })
    if (!s) return 'FAILED'
    const label = sampleStageLabel(s.workflow as SampleWorkflowName, input.toStage)
    return await sendLoggedSampleEmail({
      sampleOrderId: s.id,
      type: 'STAGE_CHANGED',
      recipientEmail: s.customer.email,
      idempotencyKey: `sample-stage:${s.id}:${input.toStage}`,
      subject: `Sample stage updated — ${s.sampleNumber}: ${label}`,
      send: () => sendSampleUpdateEmail({
        customerName: s.customer.name, customerEmail: s.customer.email, sampleNumber: s.sampleNumber,
        stageLabel: label, title: `Your sample has moved to ${label}`,
        body: `The status of your sample order has been updated to ${label}. Sign in to CraftTrack to view the latest progress.`,
        photoCount: 0,
      }),
    }, { db })
  } catch (err) {
    console.error('[crafttrack] sample stage notification failed', err)
    return 'FAILED'
  }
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
        sampleOrder: { select: { id: true, sampleNumber: true, workflow: true, customer: { select: { name: true, email: true } } } },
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
            customerName: s.customer.name, customerEmail: s.customer.email, sampleNumber: s.sampleNumber,
            stageLabel: sampleStageLabel(s.workflow as SampleWorkflowName, update.stage as SampleStageName), title: update.title, body: update.body, photoCount: update.media.length,
          }),
      },
      { db },
    )
  } catch (err) {
    console.error('[crafttrack] sample update notification failed', err)
    return 'FAILED'
  }
}

/** Customer email for ONE dispatch, once the dispatch is customer-visible (sample at Dispatched). One email per
 * dispatch: the idempotency key is per dispatch, so later dispatches (D02, D03...) each notify exactly once. */
export async function notifySampleDispatched(input: { sampleOrderId: string; dispatchId: string }, deps: { db?: FullDb } = {}): Promise<DeliveryState> {
  try {
    const db = await getDb(deps.db)
    const d = await db.sampleDispatch.findFirst({
      where: { id: input.dispatchId, sampleOrderId: input.sampleOrderId },
      select: {
        id: true, reference: true, courierName: true, trackingNumber: true, trackingUrl: true, expectedDeliveryAt: true,
        items: { select: { quantity: true, sampleItem: { select: { productName: true } } } },
        sampleOrder: { select: { id: true, sampleNumber: true, currentStage: true, customer: { select: { name: true, email: true } } } },
      },
    })
    if (!d) return 'FAILED'
    const s = d.sampleOrder
    if (s.currentStage !== 'DISPATCHED' && s.currentStage !== 'CLIENT_EVALUATION') return 'SKIPPED' // not customer-visible yet
    return await sendLoggedSampleEmail(
      {
        sampleOrderId: s.id, type: 'DISPATCHED', recipientEmail: s.customer.email,
        idempotencyKey: `sample-dispatched:${d.id}`, subject: sampleDispatchedSubject(d.reference),
        send: () =>
          sendSampleDispatchedEmail({
            customerName: s.customer.name, customerEmail: s.customer.email, sampleNumber: s.sampleNumber, dispatchReference: d.reference,
            courierName: d.courierName, trackingNumber: d.trackingNumber, trackingUrl: d.trackingUrl, expectedDeliveryAt: d.expectedDeliveryAt,
            items: d.items.map((l) => ({ name: l.sampleItem.productName, quantity: l.quantity })),
          }),
      },
      { db },
    )
  } catch (err) {
    console.error('[crafttrack] sample dispatch notification failed', err)
    return 'FAILED'
  }
}

/** When the sample first becomes Dispatched, every dispatch recorded so far becomes visible: notify each once. */
export async function notifyAllSampleDispatches(input: { sampleOrderId: string }, deps: { db?: FullDb } = {}): Promise<DeliveryState[]> {
  const db = await getDb(deps.db)
  const rows = await db.sampleDispatch.findMany({ where: { sampleOrderId: input.sampleOrderId }, select: { id: true }, orderBy: { dispatchNumber: 'asc' } })
  const out: DeliveryState[] = []
  for (const r of rows) out.push(await notifySampleDispatched({ sampleOrderId: input.sampleOrderId, dispatchId: r.id }, { db }))
  return out
}

/** Customer email when the admin enables client evaluation / review. */
export async function notifySampleEvaluationRequested(input: { sampleOrderId: string }, deps: { db?: FullDb } = {}): Promise<DeliveryState> {
  try {
    const db = await getDb(deps.db)
    const s = await db.sampleOrder.findUnique({
      where: { id: input.sampleOrderId },
      select: { id: true, sampleNumber: true, workflow: true, customer: { select: { name: true, email: true } } },
    })
    if (!s) return 'FAILED'
    return await sendLoggedSampleEmail(
      {
        sampleOrderId: s.id, type: 'EVALUATION_REQUESTED', recipientEmail: s.customer.email,
        idempotencyKey: `sample-evaluation-request:${s.id}`, subject: sampleEvaluationRequestSubject(s.sampleNumber),
        send: () => sendSampleEvaluationRequestEmail({ customerName: s.customer.name, customerEmail: s.customer.email, sampleNumber: s.sampleNumber, reviewTitle: reviewTitle(s.workflow as SampleWorkflowName) }),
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
      select: { id: true, sampleNumber: true, customer: { select: { name: true } } },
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
                adminEmail: admin.email, sampleId: s.id, sampleNumber: s.sampleNumber,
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

/** Confirmation email to the customer after their decision is stored. One per sample (the decision is final),
 * so the key is per sample and a repeat or retry can never send a second copy. Never throws. */
export async function notifyCustomerOfSampleEvaluation(
  input: { sampleOrderId: string; decision: SampleDecision },
  deps: { db?: FullDb } = {},
): Promise<DeliveryState> {
  try {
    const db = await getDb(deps.db)
    const s = await db.sampleOrder.findUnique({
      where: { id: input.sampleOrderId },
      select: { id: true, sampleNumber: true, customer: { select: { name: true, email: true } } },
    })
    if (!s) return 'FAILED'
    return await sendLoggedSampleEmail(
      {
        sampleOrderId: s.id, type: 'EVALUATION_SUBMITTED_CUSTOMER', recipientEmail: s.customer.email,
        idempotencyKey: `sample-evaluation-customer:${s.id}`, subject: sampleEvaluationCustomerSubject(s.sampleNumber, input.decision),
        send: () => sendSampleEvaluationCustomerEmail({ customerName: s.customer.name, customerEmail: s.customer.email, sampleNumber: s.sampleNumber, decision: input.decision }),
      },
      { db },
    )
  } catch (err) {
    console.error('[crafttrack] sample evaluation customer notification failed', err)
    return 'FAILED'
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
  if (n.type === 'CUSTOMER_WELCOME') state = await notifySampleWelcome({ sampleOrderId: n.sampleOrderId, idempotencyKey: n.idempotencyKey }, { db })
  else if (n.type === 'STAGE_CHANGED') {
    const keyParts = n.idempotencyKey.split(':')
    const toStage = keyParts[keyParts.length - 1] as SampleStageName
    state = await notifySampleStageChanged({ sampleOrderId: n.sampleOrderId, toStage }, { db })
  }
  else if (n.type === 'UPDATE_PUBLISHED' && n.updateId) state = await notifySampleUpdatePublished({ sampleOrderId: n.sampleOrderId, updateId: n.updateId }, { db })
  else if (n.type === 'DISPATCHED') state = await notifySampleDispatched({ sampleOrderId: n.sampleOrderId, dispatchId: n.idempotencyKey.replace(/^sample-dispatched:/, '') }, { db })
  else if (n.type === 'EVALUATION_REQUESTED') state = await notifySampleEvaluationRequested({ sampleOrderId: n.sampleOrderId }, { db })
  else if (n.type === 'EVALUATION_SUBMITTED_ADMIN') {
    const ev = await db.sampleOrder.findUnique({ where: { id: n.sampleOrderId }, select: { outcome: true, evaluation: { select: { rating: true } } } })
    if (!ev?.outcome) return { status: 400, body: { ok: false, error: 'No evaluation recorded for this sample.' } }
    const states = await notifyAdminsOfSampleEvaluation({ sampleOrderId: n.sampleOrderId, decision: ev.outcome as SampleDecision, rating: ev.evaluation?.rating }, { db })
    state = states.includes('FAILED') ? 'FAILED' : 'SENT'
  }
  else if (n.type === 'EVALUATION_SUBMITTED_CUSTOMER') {
    const ev = await db.sampleOrder.findUnique({ where: { id: n.sampleOrderId }, select: { outcome: true } })
    if (!ev?.outcome) return { status: 400, body: { ok: false, error: 'No evaluation recorded for this sample.' } }
    state = await notifyCustomerOfSampleEvaluation({ sampleOrderId: n.sampleOrderId, decision: ev.outcome as SampleDecision }, { db })
  } else return { status: 400, body: { ok: false, error: 'This notification cannot be retried.' } }

  if (state === 'SENT') return { status: 200, body: { ok: true } }
  if (state === 'SKIPPED') return { status: 409, body: { ok: false, error: 'This notification was already sent or is being retried by another request. Refresh to see its status.' } }
  return { status: 502, body: { ok: false, error: 'The email provider could not deliver this notification. Check the notification status and try again.' } }
}
