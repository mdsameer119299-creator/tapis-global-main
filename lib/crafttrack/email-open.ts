import type { TrackingKind } from './sample-email-tracking'

/**
 * "Open detected" for CraftTrack customer emails.
 *
 * A detected open means the tracking image in the email was requested. It is NOT proof that anyone read the
 * email: Apple Mail Privacy Protection, Gmail's image proxy and corporate security scanners can load the image
 * automatically, and some clients block images. Everything here (database fields, admin screens, the admin
 * email) therefore says "Open detected", never "read".
 *
 * Flow for one image request (all steps are safe to repeat and safe to run concurrently):
 *  1. recordEmailOpen   - openedAt = FIRST detected open (compare-and-set), lastOpenedAt / openCount follow every request.
 *  2. queueOpenNotices  - the first time only: one PENDING row per admin in crafttrack_email_open_deliveries
 *                         (unique per email + admin, so concurrent or repeated calls cannot create a second one).
 *  3. deliverOpenNotices- sends each due row to its own admin. A row is claimed with a conditional UPDATE, so exactly one
 *                         request sends it; SENT rows are never touched again; FAILED rows are retried with back-off by any
 *                         later image request for the same email, up to MAX_ATTEMPTS.
 * Remaining limit: if the process dies after the provider accepted a message but before the row is marked SENT, the lease
 * expires and that one admin may receive the notice a second time.
 */

// Sample emails meant for staff: their open is never reported back to staff.
export const INTERNAL_SAMPLE_TYPES: readonly string[] = ['EVALUATION_SUBMITTED_ADMIN']

export const MAX_ATTEMPTS = 5
export const LEASE_MS = 2 * 60_000
const BACKOFF_MS = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000]
const OPEN_STATES = ['PENDING', 'FAILED', 'SENDING']

type Delegate = {
  findUnique: (args: any) => Promise<any>
  updateMany: (args: any) => Promise<{ count: number }>
}
type DeliveryDelegate = {
  findMany: (args: any) => Promise<any[]>
  createMany: (args: any) => Promise<{ count: number }>
  updateMany: (args: any) => Promise<{ count: number }>
}
export type OpenDb = {
  sampleNotification: Delegate
  notification: Delegate
  adminUser: { findMany: (args: any) => Promise<Array<{ id: string; email: string }>> }
  emailOpenDelivery: DeliveryDelegate
}

export type OpenNotice = {
  adminEmail: string
  customerName: string
  customerEmail: string
  emailSubject: string
  emailKind: string
  reference: string
  detectedAt: Date
  adminUrl: string
}

export type RecordOpenResult = {
  /** The signed token pointed at a real notification row. */
  recorded: boolean
  /** This request was the first detected open of that email. */
  firstOpen: boolean
  /** This email is one whose opens are reported to admins (false for staff-only emails). */
  notifiable: boolean
  /** No notice has been queued for this email yet. */
  needsQueue: boolean
}

const delegate = (db: OpenDb, kind: TrackingKind): Delegate => (kind === 'production' ? db.notification : db.sampleNotification)
const none: RecordOpenResult = { recorded: false, firstOpen: false, notifiable: false, needsQueue: false }

/** Records one image request against the notification named in the signed token. Never throws. */
export async function recordEmailOpen(db: OpenDb, input: { notificationId: string; kind: TrackingKind; now?: Date }): Promise<RecordOpenResult> {
  try {
    const now = input.now ?? new Date()
    const model = delegate(db, input.kind)
    const row = await model.findUnique({ where: { id: input.notificationId }, select: { id: true, type: true, adminOpenNotifiedAt: true } })
    if (!row) return none
    // First open: only the request that finds openedAt still empty can set it.
    const first = await model.updateMany({ where: { id: row.id, openedAt: null }, data: { openedAt: now } })
    await model.updateMany({ where: { id: row.id }, data: { openCount: { increment: 1 }, lastOpenedAt: now } })
    const notifiable = !(input.kind === 'sample' && INTERNAL_SAMPLE_TYPES.includes(row.type))
    return { recorded: true, firstOpen: first.count === 1, notifiable, needsQueue: notifiable && row.adminOpenNotifiedAt == null }
  } catch {
    return none
  }
}

/**
 * Creates one PENDING delivery per admin for this email, then marks the email as queued. Idempotent: the unique key
 * (kind, notificationId, adminUserId) means repeated or simultaneous calls never create a second row for an admin, and a crash
 * between the two writes is repaired by the next request. With no admin at all nothing is marked, so a later open tries again.
 * Never throws; returns the number of admins the notice is addressed to.
 */
export async function queueOpenNotices(db: OpenDb, input: { notificationId: string; kind: TrackingKind; now?: Date }): Promise<number> {
  try {
    const now = input.now ?? new Date()
    const admins = await db.adminUser.findMany({ select: { id: true, email: true } })
    if (admins.length === 0) return 0
    await db.emailOpenDelivery.createMany({
      data: admins.map((a) => ({ kind: input.kind, notificationId: input.notificationId, adminUserId: a.id, availableAt: now })),
      skipDuplicates: true,
    })
    await delegate(db, input.kind).updateMany({ where: { id: input.notificationId, adminOpenNotifiedAt: null }, data: { adminOpenNotifiedAt: now } })
    return admins.length
  } catch {
    return 0
  }
}

function typeLabel(type: string): string {
  const t = type.replaceAll('_', ' ').toLowerCase()
  return t.charAt(0).toUpperCase() + t.slice(1)
}

type NoticeContext = Omit<OpenNotice, 'adminEmail'>

/** Loads what the notice needs for one notification row. Returns null when the row (or its customer) is gone. */
async function loadNoticeContext(db: OpenDb, kind: TrackingKind, id: string, adminUrlFor: (kind: TrackingKind, ownerId: string) => string): Promise<NoticeContext | null> {
  if (kind === 'production') {
    const n = await db.notification.findUnique({
      where: { id },
      select: {
        type: true, subject: true, stageName: true, recipientEmail: true, openedAt: true, lastOpenedAt: true,
        journey: { select: { id: true, productName: true, order: { select: { orderNumber: true, customer: { select: { name: true, email: true } } } } } },
      },
    })
    if (!n?.journey) return null
    return {
      customerName: n.journey.order.customer.name,
      customerEmail: n.recipientEmail || n.journey.order.customer.email,
      emailSubject: n.subject || n.stageName || typeLabel(n.type),
      emailKind: `Production order — ${typeLabel(n.type)}`,
      reference: `Order ${n.journey.order.orderNumber} · ${n.journey.productName}`,
      detectedAt: n.openedAt ?? n.lastOpenedAt ?? new Date(),
      adminUrl: adminUrlFor('production', n.journey.id),
    }
  }
  const n = await db.sampleNotification.findUnique({
    where: { id },
    select: {
      type: true, subject: true, recipientEmail: true, openedAt: true, lastOpenedAt: true,
      sampleOrder: { select: { id: true, sampleNumber: true, customer: { select: { name: true, email: true } } } },
    },
  })
  if (!n?.sampleOrder) return null
  return {
    customerName: n.sampleOrder.customer.name,
    customerEmail: n.recipientEmail || n.sampleOrder.customer.email,
    emailSubject: n.subject,
    emailKind: `Sample — ${typeLabel(n.type)}`,
    reference: `Sample ${n.sampleOrder.sampleNumber}`,
    detectedAt: n.openedAt ?? n.lastOpenedAt ?? new Date(),
    adminUrl: adminUrlFor('sample', n.sampleOrder.id),
  }
}

const safeError = (e: unknown) => String((e as { message?: unknown })?.message ?? 'send failed').replace(/\s+/g, ' ').slice(0, 200)

export type DeliverResult = { due: number; claimed: number; sent: number; failed: number }

/**
 * Sends every DUE delivery of this email, each to its own admin. SENT rows are never sent again; a failed admin does not stop
 * or repeat the others and is retried later (back-off, MAX_ATTEMPTS). Never throws.
 */
export async function deliverOpenNotices(
  db: OpenDb,
  input: { notificationId: string; kind: TrackingKind; now?: Date },
  deps: { send: (notice: OpenNotice) => Promise<void>; adminUrlFor: (kind: TrackingKind, ownerId: string) => string },
): Promise<DeliverResult> {
  const out: DeliverResult = { due: 0, claimed: 0, sent: 0, failed: 0 }
  try {
    const now = input.now ?? new Date()
    const base = { kind: input.kind, notificationId: input.notificationId }
    const due = await db.emailOpenDelivery.findMany({
      where: { ...base, status: { in: OPEN_STATES }, attempts: { lt: MAX_ATTEMPTS }, availableAt: { lte: now } },
      select: { id: true, adminUserId: true, attempts: true },
    })
    out.due = due.length
    if (due.length === 0) return out

    // Claim: only one request can move a row from the state it read to SENDING (attempts is the version).
    const claimed: Array<{ id: string; adminUserId: string; attempt: number }> = []
    for (const d of due) {
      const c = await db.emailOpenDelivery.updateMany({
        where: { id: d.id, status: { in: OPEN_STATES }, attempts: d.attempts, availableAt: { lte: now } },
        data: { status: 'SENDING', attempts: { increment: 1 }, availableAt: new Date(now.getTime() + LEASE_MS) },
      })
      if (c.count === 1) claimed.push({ id: d.id, adminUserId: d.adminUserId, attempt: d.attempts + 1 })
    }
    out.claimed = claimed.length
    if (claimed.length === 0) return out

    const finish = (c: { id: string; attempt: number }, data: Record<string, unknown>) =>
      // Only the holder of this attempt may record its outcome.
      db.emailOpenDelivery.updateMany({ where: { id: c.id, status: 'SENDING', attempts: c.attempt }, data })
    const fail = async (c: { id: string; attempt: number }, message: string, final = false) => {
      out.failed++
      const wait = BACKOFF_MS[Math.min(c.attempt - 1, BACKOFF_MS.length - 1)]
      await finish(c, { status: 'FAILED', lastError: message, availableAt: new Date(now.getTime() + wait), ...(final ? { attempts: MAX_ATTEMPTS } : {}) })
    }

    const ctx = await loadNoticeContext(db, input.kind, input.notificationId, deps.adminUrlFor)
    const admins = await db.adminUser.findMany({ where: { id: { in: claimed.map((c) => c.adminUserId) } }, select: { id: true, email: true } })
    const emailOf = new Map(admins.map((a) => [a.id, a.email]))
    for (const c of claimed) {
      const adminEmail = emailOf.get(c.adminUserId)
      if (!ctx) { await fail(c, 'notification no longer exists', true); continue }
      if (!adminEmail) { await fail(c, 'admin no longer exists', true); continue }
      try {
        await deps.send({ ...ctx, adminEmail })
      } catch (e) {
        await fail(c, safeError(e))
        continue
      }
      out.sent++
      await finish(c, { status: 'SENT', sentAt: new Date(), lastError: null })
    }
    return out
  } catch {
    return out
  }
}
