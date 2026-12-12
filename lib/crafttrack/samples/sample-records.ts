import type { Prisma } from '@prisma/client'
import { sampleStageSequence, type SampleStageName } from './constants'

type TxClient = Prisma.TransactionClient
type SampleDb = { $transaction: <T>(fn: (tx: TxClient) => Promise<T>) => Promise<T> }

export type RecordFailure = 'NOT_FOUND' | 'CLOSED' | 'WRONG_STAGE' | 'ALREADY_PUBLISHED' | 'INVALID'
export type RecordResult<T = object> = ({ ok: true } & T) | { ok: false; code: RecordFailure; message: string }
const fail = (code: RecordFailure, message: string): { ok: false; code: RecordFailure; message: string } => ({ ok: false, code, message })

async function getDb(db?: SampleDb): Promise<SampleDb> {
  return db ?? ((await import('@/lib/prisma')).prisma as unknown as SampleDb)
}

/** Internal quality check — append-only, never shown to customers. Allowed only
 * while the sample is AT the Quality Check stage. A PASS needs all four
 * individual checks to pass (also enforced by a database CHECK constraint). */
export async function recordQualityCheck(
  input: {
    sampleOrderId: string
    result: 'PASS' | 'FAIL'
    dimensionsOk: boolean
    colourOk: boolean
    finishOk: boolean
    packagingOk: boolean
    notes?: string | null
    actor: string
  },
  deps: { db?: SampleDb; now?: () => Date } = {},
): Promise<RecordResult<{ qualityCheckId: string }>> {
  const db = await getDb(deps.db)
  const now = (deps.now ?? (() => new Date()))()
  if (input.result === 'PASS' && !(input.dimensionsOk && input.colourOk && input.finishOk && input.packagingOk)) {
    return fail('INVALID', 'A PASS result requires every individual check to pass.')
  }

  return db.$transaction(async (tx) => {
    const sample = await tx.sampleOrder.findUnique({ where: { id: input.sampleOrderId }, select: { id: true, currentStage: true, closedAt: true } })
    if (!sample) return fail('NOT_FOUND', 'Sample order not found.')
    if (sample.closedAt) return fail('CLOSED', 'This sample is closed.')
    if (sample.currentStage !== 'QUALITY_CHECK') return fail('WRONG_STAGE', 'Quality checks can be recorded only while the sample is at the Quality Check stage.')

    const check = await tx.sampleQualityCheck.create({
      data: {
        sampleOrderId: sample.id,
        result: input.result,
        dimensionsOk: input.dimensionsOk,
        colourOk: input.colourOk,
        finishOk: input.finishOk,
        packagingOk: input.packagingOk,
        notes: input.notes ?? null,
        checkedBy: input.actor,
        checkedAt: now,
      },
    })
    await tx.sampleEvent.create({
      data: {
        sampleOrderId: sample.id,
        type: 'QUALITY_CHECK_RECORDED',
        summary: `Internal quality check recorded: ${input.result}`,
        visibleToCustomer: false,
        actor: input.actor,
        occurredAt: now,
      },
    })
    return { ok: true as const, qualityCheckId: check.id }
  })
}

/** Courier / dispatch details. Allowed from Ready for Dispatch onward (so details
 * can be entered before, and corrected after, the Dispatched move) while open. */
export async function saveDispatchDetails(
  input: {
    sampleOrderId: string
    courierName: string
    trackingNumber: string
    trackingUrl?: string | null
    dispatchedAt: Date
    estimatedDelivery?: Date | null
    customerNote?: string | null
    actor: string
  },
  deps: { db?: SampleDb; now?: () => Date } = {},
): Promise<RecordResult> {
  const db = await getDb(deps.db)
  const now = (deps.now ?? (() => new Date()))()
  if (!input.courierName.trim() || !input.trackingNumber.trim()) {
    return fail('INVALID', 'Courier name and tracking number are required.')
  }

  return db.$transaction(async (tx) => {
    const sample = await tx.sampleOrder.findUnique({ where: { id: input.sampleOrderId }, select: { id: true, currentStage: true, closedAt: true } })
    if (!sample) return fail('NOT_FOUND', 'Sample order not found.')
    if (sample.closedAt) return fail('CLOSED', 'This sample is closed.')
    if (sampleStageSequence(sample.currentStage as SampleStageName) < sampleStageSequence('READY_FOR_DISPATCH')) {
      return fail('WRONG_STAGE', 'Dispatch details can be entered once the sample is Ready for Dispatch.')
    }

    const data = {
      courierName: input.courierName.trim(),
      trackingNumber: input.trackingNumber.trim(),
      trackingUrl: input.trackingUrl ?? null,
      dispatchedAt: input.dispatchedAt,
      estimatedDelivery: input.estimatedDelivery ?? null,
      customerNote: input.customerNote ?? null,
      recordedBy: input.actor,
    }
    await tx.sampleDispatch.upsert({
      where: { sampleOrderId: sample.id },
      create: { sampleOrderId: sample.id, ...data },
      update: data,
    })
    await tx.sampleEvent.create({
      data: {
        sampleOrderId: sample.id,
        type: 'DISPATCH_RECORDED',
        summary: 'Courier and tracking details saved',
        visibleToCustomer: false,
        actor: input.actor,
        occurredAt: now,
      },
    })
    return { ok: true as const }
  })
}

/** Draft progress update (admin only until published). */
export async function createSampleUpdate(
  input: { sampleOrderId: string; title: string; body: string; stage?: SampleStageName; occurredAt?: Date },
  deps: { db?: SampleDb } = {},
): Promise<RecordResult<{ updateId: string }>> {
  const db = await getDb(deps.db)
  return db.$transaction(async (tx) => {
    const sample = await tx.sampleOrder.findUnique({ where: { id: input.sampleOrderId }, select: { id: true, currentStage: true, closedAt: true } })
    if (!sample) return fail('NOT_FOUND', 'Sample order not found.')
    if (sample.closedAt) return fail('CLOSED', 'This sample is closed.')
    const stage = (input.stage ?? sample.currentStage) as SampleStageName
    if (sampleStageSequence(stage) > sampleStageSequence(sample.currentStage as SampleStageName)) {
      return fail('INVALID', 'An update cannot be attached to a stage the sample has not reached.')
    }
    const update = await tx.sampleUpdate.create({
      data: { sampleOrderId: sample.id, stage, title: input.title, body: input.body, ...(input.occurredAt ? { occurredAt: input.occurredAt } : {}) },
    })
    return { ok: true as const, updateId: update.id }
  })
}

/** Publishes a draft update (and its photos) to the customer in one transaction.
 * Compare-and-set on publishedAt = null, so a double-click or two admins cannot
 * publish — or later email — the same update twice. */
export async function publishSampleUpdate(
  input: { sampleOrderId: string; updateId: string; actor: string },
  deps: { db?: SampleDb; now?: () => Date } = {},
): Promise<RecordResult<{ stage: SampleStageName }>> {
  const db = await getDb(deps.db)
  const now = (deps.now ?? (() => new Date()))()
  return db.$transaction(async (tx) => {
    const update = await tx.sampleUpdate.findFirst({
      where: { id: input.updateId, sampleOrderId: input.sampleOrderId },
      select: { id: true, stage: true, title: true, publishedAt: true },
    })
    if (!update) return fail('NOT_FOUND', 'Update not found.')
    if (update.publishedAt) return fail('ALREADY_PUBLISHED', 'This update is already published.')

    const claimed = await tx.sampleUpdate.updateMany({
      where: { id: update.id, publishedAt: null },
      data: { publishedAt: now, publishedBy: input.actor },
    })
    if (claimed.count !== 1) return fail('ALREADY_PUBLISHED', 'This update is already published.')

    await tx.sampleMedia.updateMany({ where: { updateId: update.id }, data: { isPublished: true } })
    await tx.sampleEvent.create({
      data: {
        sampleOrderId: input.sampleOrderId,
        type: 'UPDATE_PUBLISHED',
        summary: `Update published: ${update.title}`,
        visibleToCustomer: true,
        actor: input.actor,
        occurredAt: now,
      },
    })
    return { ok: true as const, stage: update.stage as SampleStageName }
  })
}
