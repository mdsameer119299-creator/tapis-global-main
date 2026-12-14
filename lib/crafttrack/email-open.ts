import type { TrackingKind } from './sample-email-tracking'

/**
 * "Open detected" for CraftTrack customer emails.
 *
 * A detected open means the tracking image in the email was requested. It is NOT proof that anyone read the
 * email: Apple Mail Privacy Protection, Gmail's image proxy and corporate security scanners can load the image
 * automatically, and some clients block images. Everything here (database fields, admin screens, the admin
 * email) therefore says "Open detected", never "read".
 *
 * Two guarantees:
 *  - openedAt is the FIRST detected open (set once, compare-and-set); lastOpenedAt and openCount follow every request.
 *  - the admin is told ONCE per customer email, however many times, and however concurrently, the image is
 *    requested: adminOpenNotifiedAt is claimed with a conditional UPDATE, so exactly one request wins. If no
 *    admin email could be sent, the claim is released so a later request of the same email retries.
 */

// Sample emails meant for staff: their open is never reported back to staff.
export const INTERNAL_SAMPLE_TYPES: readonly string[] = ['EVALUATION_SUBMITTED_ADMIN']

type Delegate = {
  findUnique: (args: any) => Promise<any>
  updateMany: (args: any) => Promise<{ count: number }>
}
export type OpenDb = {
  sampleNotification: Delegate
  notification: Delegate
  adminUser: { findMany: (args: any) => Promise<Array<{ id: string; email: string }>> }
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
  /** This request won the one-time right to notify the admin. */
  claimedNotice: boolean
}

const delegate = (db: OpenDb, kind: TrackingKind): Delegate => (kind === 'production' ? db.notification : db.sampleNotification)

/** Records one image request against the notification named in the signed token. Never throws. */
export async function recordEmailOpen(db: OpenDb, input: { notificationId: string; kind: TrackingKind; now?: Date }): Promise<RecordOpenResult> {
  const none: RecordOpenResult = { recorded: false, firstOpen: false, claimedNotice: false }
  try {
    const now = input.now ?? new Date()
    const model = delegate(db, input.kind)
    const row = await model.findUnique({ where: { id: input.notificationId }, select: { id: true, type: true } })
    if (!row) return none
    // First open: only the request that finds openedAt still empty can set it.
    const first = await model.updateMany({ where: { id: row.id, openedAt: null }, data: { openedAt: now } })
    await model.updateMany({ where: { id: row.id }, data: { openCount: { increment: 1 }, lastOpenedAt: now } })
    if (input.kind === 'sample' && INTERNAL_SAMPLE_TYPES.includes(row.type)) return { recorded: true, firstOpen: first.count === 1, claimedNotice: false }
    // One notice per email: a conditional UPDATE decides the single winner.
    const claim = await model.updateMany({ where: { id: row.id, adminOpenNotifiedAt: null }, data: { adminOpenNotifiedAt: now } })
    return { recorded: true, firstOpen: first.count === 1, claimedNotice: claim.count === 1 }
  } catch {
    return none
  }
}

function typeLabel(type: string): string {
  const t = type.replaceAll('_', ' ').toLowerCase()
  return t.charAt(0).toUpperCase() + t.slice(1)
}

/** Loads what the notice needs for one notification row. Returns null when the row (or its customer) is gone. */
async function loadNoticeContext(db: OpenDb, kind: TrackingKind, id: string, adminUrlFor: (kind: TrackingKind, ownerId: string) => string): Promise<Omit<OpenNotice, 'adminEmail'> | null> {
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
      detectedAt: n.lastOpenedAt ?? n.openedAt ?? new Date(),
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
    detectedAt: n.lastOpenedAt ?? n.openedAt ?? new Date(),
    adminUrl: adminUrlFor('sample', n.sampleOrder.id),
  }
}

/**
 * Sends the "Open detected" notice to every admin. Call ONLY after recordEmailOpen returned claimedNotice = true.
 * Never throws. If not a single admin email was accepted by the provider the claim is released, so the next
 * request for the same email tries again; otherwise the notice is final and is never repeated.
 */
export async function notifyAdminsOfOpen(
  db: OpenDb,
  input: { notificationId: string; kind: TrackingKind },
  deps: { send: (notice: OpenNotice) => Promise<void>; adminUrlFor: (kind: TrackingKind, ownerId: string) => string },
): Promise<{ sent: number; released: boolean }> {
  const model = delegate(db, input.kind)
  const release = async () => { await model.updateMany({ where: { id: input.notificationId }, data: { adminOpenNotifiedAt: null } }).catch(() => undefined) }
  try {
    const ctx = await loadNoticeContext(db, input.kind, input.notificationId, deps.adminUrlFor)
    const admins = await db.adminUser.findMany({ select: { id: true, email: true } })
    if (!ctx || admins.length === 0) { await release(); return { sent: 0, released: true } }
    let sent = 0
    for (const admin of admins) {
      try { await deps.send({ ...ctx, adminEmail: admin.email }); sent++ } catch { /* one failing admin address must not stop the others */ }
    }
    if (sent === 0) { await release(); return { sent: 0, released: true } }
    return { sent, released: false }
  } catch {
    await release()
    return { sent: 0, released: true }
  }
}
