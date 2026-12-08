import type { PrismaClient } from '@prisma/client'
import { sendLoggedEmail, type LoggedEmailResult } from './send-logged-email'
import { sendProductionUpdateEmail } from './notification-email'

type Db = Pick<PrismaClient, '$transaction' | 'notification'>

export type DeliveryState = 'SENT' | 'FAILED' | 'PENDING'

export type PublishOutcome =
  | { kind: 'not-found' }
  /** `published`: this call created the new customer-visible version.
   * `unchanged`: nothing new to publish (the draft equals the published copy and
   * has no unpublished photos), so no version was created and no new email was
   * triggered. A concurrent duplicate request ends up here. */
  | { kind: 'published' | 'unchanged'; updateId: string; version: number; notification: DeliveryState }

type Deps = {
  db?: Db
  sendEmail?: typeof sendProductionUpdateEmail
}

type Snapshot = {
  id: string
  version: number
  publishedTitle: string | null
  publishedBody: string | null
  publishedOccurredAt: Date | null
  publishedNextMilestone: string | null
  publishedEstimatedAt: Date | null
  draftTitle: string
  draftBody: string
  draftOccurredAt: Date
  draftNextMilestone: string | null
  draftEstimatedAt: Date | null
}

type Context = {
  journeyId: string
  stageName: string
  orderNumber: string
  customerName: string
  customerEmail: string
}

const sameTime = (a: Date | null, b: Date | null) => (a === null || b === null ? a === b : a.getTime() === b.getTime())

/** True when publishing would change what the customer sees: the update has never
 * been published, the draft text/dates differ from the published copy, or a photo
 * is attached but not yet published. An unchanged republish is not a legitimate
 * new version. */
export function hasUnpublishedChanges(
  u: Snapshot & { publishedAt: Date | null },
  media: { isPublished: boolean }[],
): boolean {
  if (!u.publishedAt || u.version < 1) return true
  if (media.some((m) => !m.isPublished)) return true
  return (
    u.draftTitle !== u.publishedTitle ||
    u.draftBody !== u.publishedBody ||
    !sameTime(u.draftOccurredAt, u.publishedOccurredAt) ||
    (u.draftNextMilestone ?? null) !== (u.publishedNextMilestone ?? null) ||
    !sameTime(u.draftEstimatedAt, u.publishedEstimatedAt)
  )
}

export const productionUpdateKey = (updateId: string, version: number) => `production-update:${updateId}:${version}`

const toState = (r: LoggedEmailResult): DeliveryState => (r.ok ? 'SENT' : r.skipped ? 'PENDING' : 'FAILED')

/** Publishes a production update.
 *
 * Atomicity: the whole decision runs inside one transaction that first takes a
 * row lock on the update (SELECT ... FOR UPDATE). Every concurrent publish of the
 * same update therefore queues behind the first one and re-reads the committed
 * state afterwards, so "is there anything new to publish?" and the version
 * increment can never be answered from a stale read. The first request publishes
 * and increments the version; the others see the draft already equals the
 * published copy and return `unchanged` without a new version, event or email.
 *
 * The notification key includes the version, so one version produces at most one
 * email, and an intentional edit then publish produces a new version and a new
 * email as before. The email is sent after the transaction commits, so a provider
 * outage never rolls a publication back. */
export async function publishProductionUpdate(
  input: { updateId: string; actor: string },
  deps: Deps = {},
): Promise<PublishOutcome> {
  const db = deps.db ?? ((await import('@/lib/prisma')).prisma as unknown as Db)
  const sendEmail = deps.sendEmail ?? sendProductionUpdateEmail

  const decision = await db.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "crafttrack_production_updates" WHERE "id" = ${input.updateId} FOR UPDATE`

      const current = await tx.productionUpdate.findUnique({
        where: { id: input.updateId },
        include: {
          media: { select: { id: true, isPublished: true } },
          stage: { include: { journey: { include: { order: { include: { customer: true } } } } } },
        },
      })
      if (!current) return null

      const ctx: Context = {
        journeyId: current.stage.journey.id,
        stageName: current.stage.publishedName ?? current.stage.draftName,
        orderNumber: current.stage.journey.order.orderNumber,
        customerName: current.stage.journey.order.customer.name,
        customerEmail: current.stage.journey.order.customer.email,
      }

      if (!hasUnpublishedChanges(current, current.media)) {
        return { mode: 'unchanged' as const, ctx, update: current }
      }

      // Belt and braces: the row lock already serialises publishers, so this
      // version check can only fail if something else wrote the row meanwhile.
      const changed = await tx.productionUpdate.updateMany({
        where: { id: current.id, version: current.version },
        data: {
          publishedTitle: current.draftTitle,
          publishedBody: current.draftBody,
          publishedOccurredAt: current.draftOccurredAt,
          publishedNextMilestone: current.draftNextMilestone,
          publishedEstimatedAt: current.draftEstimatedAt,
          publishedAt: new Date(),
          publishedBy: input.actor,
          version: { increment: 1 },
        },
      })
      if (changed.count !== 1) throw new Error('This update was published elsewhere. Refresh and try again.')

      // Publish exactly the photos that were evaluated under the lock.
      const pendingMediaIds = current.media.filter((m) => !m.isPublished).map((m) => m.id)
      if (pendingMediaIds.length > 0) {
        await tx.productionUpdateMedia.updateMany({ where: { id: { in: pendingMediaIds } }, data: { isPublished: true } })
      }
      await tx.stageEvent.create({
        data: {
          stageId: current.stageId,
          type: 'PRODUCTION_UPDATE_PUBLISHED',
          summary: `${current.draftTitle} published`,
          visibleToCustomer: true,
          actor: input.actor,
        },
      })

      const update = await tx.productionUpdate.findUniqueOrThrow({ where: { id: current.id } })
      return { mode: 'published' as const, ctx, update }
    },
    { maxWait: 10_000, timeout: 20_000 },
  )

  if (!decision) return { kind: 'not-found' }
  const { ctx, update } = decision
  const key = productionUpdateKey(update.id, update.version)

  const deliver = (): Promise<LoggedEmailResult> => sendLoggedEmail({
    journeyId: ctx.journeyId,
    productionUpdateId: update.id,
    type: 'PRODUCTION_UPDATE',
    recipientEmail: ctx.customerEmail,
    idempotencyKey: key,
    subject: `Production update for ${ctx.orderNumber} — ${update.publishedTitle ?? update.draftTitle}`,
    send: () => sendEmail({
      customerName: ctx.customerName,
      customerEmail: ctx.customerEmail,
      orderNumber: ctx.orderNumber,
      stageName: ctx.stageName,
      title: update.publishedTitle ?? update.draftTitle,
      body: update.publishedBody ?? update.draftBody,
      occurredAt: update.publishedOccurredAt ?? update.draftOccurredAt,
      nextMilestone: update.publishedNextMilestone,
      estimatedAt: update.publishedEstimatedAt,
    }),
  }, { db: db as never })

  if (decision.mode === 'published') {
    return { kind: 'published', updateId: update.id, version: update.version, notification: toState(await deliver()) }
  }

  // Unchanged: no new version and no new email. The one exception is recovery
  // for a version that was published but whose notification row was never
  // created (the process died between commit and send): deliver it, once. The
  // unique idempotency key makes simultaneous recoveries send a single email.
  const existing = await db.notification.findUnique({ where: { idempotencyKey: key } })
  if (existing) {
    return { kind: 'unchanged', updateId: update.id, version: update.version, notification: existing.status === 'SENT' ? 'SENT' : existing.status === 'PENDING' ? 'PENDING' : 'FAILED' }
  }
  return { kind: 'unchanged', updateId: update.id, version: update.version, notification: toState(await deliver()) }
}
