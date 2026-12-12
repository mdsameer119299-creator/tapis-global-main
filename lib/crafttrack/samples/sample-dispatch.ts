import { formatDispatchReference, type SampleStageName, type SampleWorkflowName } from './constants'
import { failure, getSampleDb, SampleRollback, type Deps, type Failure } from './sample-types'

/** The ONE statement that moves quantity into "dispatched". The WHERE clause is the quantity rule:
 * it only matches while requested - dispatched >= n, and Postgres re-evaluates it after taking the row lock,
 * so two simultaneous dispatches of the same item cannot both succeed beyond the requested quantity.
 * (The CHECK constraint 0 <= dispatched <= requested is the last line of defence.) */
export const GUARDED_DISPATCH_QUANTITY_SQL =
  'UPDATE "crafttrack_sample_items" SET "quantityDispatched" = "quantityDispatched" + $1, "updatedAt" = now() ' +
  'WHERE "id" = $2 AND "sampleOrderId" = $3 AND "quantityDispatched" + $1 <= "quantityRequested"'

export type DispatchLine = { sampleItemId: string; quantity: number }
export type DispatchInput = {
  sampleOrderId: string
  courierName: string
  trackingNumber: string
  trackingUrl?: string | null
  dispatchedAt: Date
  expectedDeliveryAt?: Date | null
  customerNote?: string | null
  lines: DispatchLine[]
  actor: string
}
export type DispatchFailureCode = 'NOT_FOUND' | 'CLOSED' | 'WRONG_STAGE' | 'EVALUATION_ENABLED' | 'INVALID' | 'ITEM_NOT_FOUND' | 'QUANTITY_EXCEEDED' | 'FUTURE_DATE'
export type CreateDispatchResult =
  | { ok: true; dispatchId: string; reference: string; dispatchNumber: number; visibleToCustomer: boolean }
  | Failure<DispatchFailureCode>

const DISPATCH_STAGES: Record<SampleWorkflowName, SampleStageName[]> = {
  CUSTOMER_REQUEST: ['READY_FOR_DISPATCH', 'DISPATCHED'],
  READY_DISPATCH: ['READY_TO_DISPATCH', 'DISPATCHED'],
}

/** Records one dispatch (D01, D02, ...) with its own courier details and the items + quantities in it, atomically:
 * dispatch row, dispatch lines, guarded quantity updates and the audit event commit together or not at all.
 * Allowed once the sample is ready, and again at any later date while it is Dispatched — later dispatches never
 * restart a stage. Not allowed after evaluation has been enabled or the sample is closed. */
export async function createSampleDispatch(input: DispatchInput, deps: Deps = {}): Promise<CreateDispatchResult> {
  const now = (deps.now ?? (() => new Date()))()
  const courierName = input.courierName.trim()
  const trackingNumber = input.trackingNumber.trim()
  if (!courierName || !trackingNumber) return failure('INVALID', 'Courier company and AWB / tracking number are required.')
  if (input.lines.length < 1) return failure('INVALID', 'Select at least one item and quantity to dispatch.')
  const seen = new Set<string>()
  for (const l of input.lines) {
    if (!Number.isInteger(l.quantity) || l.quantity < 1) return failure('INVALID', 'Each quantity must be a whole number of at least 1.')
    if (seen.has(l.sampleItemId)) return failure('INVALID', 'Each item can appear only once per dispatch.')
    seen.add(l.sampleItemId)
  }
  if (input.dispatchedAt.getTime() > now.getTime() + 24 * 3600 * 1000) return failure('FUTURE_DATE', 'The dispatch date cannot be in the future.')

  const db = await getSampleDb(deps.db)
  try {
    return await db.$transaction(async (tx): Promise<CreateDispatchResult> => {
      const sample = await tx.sampleOrder.findUnique({
        where: { id: input.sampleOrderId },
        select: { id: true, sampleNumber: true, workflow: true, currentStage: true, closedAt: true, evaluationRequestedAt: true },
      })
      if (!sample) return failure('NOT_FOUND', 'Sample order not found.')
      if (sample.closedAt) return failure('CLOSED', 'This sample is closed.')
      if (sample.evaluationRequestedAt) return failure('EVALUATION_ENABLED', 'Evaluation has already been enabled, so no further dispatches can be added.')
      const workflow = sample.workflow as SampleWorkflowName
      if (!DISPATCH_STAGES[workflow].includes(sample.currentStage as SampleStageName)) {
        return failure('WRONG_STAGE', 'Dispatch details can be recorded once the samples are ready for dispatch.')
      }

      // Items must belong to THIS order (friendly error before the guarded updates).
      const items = await tx.sampleItem.findMany({ where: { sampleOrderId: sample.id, id: { in: input.lines.map((l) => l.sampleItemId) } }, select: { id: true } })
      if (items.length !== input.lines.length) return failure('ITEM_NOT_FOUND', 'One of the selected items does not belong to this sample order.')

      // Atomic per-order counter: UPDATE ... SET lastDispatchNumber = lastDispatchNumber + 1 RETURNING.
      const counter = await tx.sampleOrder.update({ where: { id: sample.id }, data: { lastDispatchNumber: { increment: 1 } }, select: { lastDispatchNumber: true } })
      const dispatchNumber = counter.lastDispatchNumber
      const reference = formatDispatchReference(sample.sampleNumber, dispatchNumber)

      const dispatch = await tx.sampleDispatch.create({
        data: {
          sampleOrderId: sample.id,
          dispatchNumber,
          reference,
          courierName,
          trackingNumber,
          trackingUrl: input.trackingUrl ?? null,
          dispatchedAt: input.dispatchedAt,
          expectedDeliveryAt: input.expectedDeliveryAt ?? null,
          customerNote: input.customerNote ?? null,
          recordedBy: input.actor,
        },
      })

      for (const line of input.lines) {
        const changed = await tx.$executeRawUnsafe(GUARDED_DISPATCH_QUANTITY_SQL, line.quantity, line.sampleItemId, sample.id)
        if (changed !== 1) throw new SampleRollback('QUANTITY_EXCEEDED', 'That quantity is more than is still left to dispatch for this item.')
      }
      await tx.sampleDispatchItem.createMany({ data: input.lines.map((l) => ({ sampleOrderId: input.sampleOrderId, dispatchId: dispatch.id, sampleItemId: l.sampleItemId, quantity: l.quantity })) })

      await tx.sampleEvent.create({
        data: {
          sampleOrderId: sample.id,
          type: 'DISPATCH_RECORDED',
          summary: `Dispatch ${reference} recorded (${input.lines.length} item${input.lines.length === 1 ? '' : 's'}, ${courierName})`,
          actor: input.actor,
          occurredAt: now,
        },
      })
      return { ok: true, dispatchId: dispatch.id, reference, dispatchNumber, visibleToCustomer: sample.currentStage === 'DISPATCHED' }
    })
  } catch (error) {
    if (error instanceof SampleRollback) return failure(error.code as DispatchFailureCode, error.message)
    throw error
  }
}

export type UpdateDispatchResult = { ok: true } | Failure<'NOT_FOUND' | 'CLOSED' | 'INVALID'>

/** Edit courier details of an existing dispatch (never its quantities or reference). */
export async function updateSampleDispatchDetails(
  input: { sampleOrderId: string; dispatchId: string; courierName: string; trackingNumber: string; trackingUrl?: string | null; expectedDeliveryAt?: Date | null; customerNote?: string | null },
  deps: Deps = {},
): Promise<UpdateDispatchResult> {
  const courierName = input.courierName.trim()
  const trackingNumber = input.trackingNumber.trim()
  if (!courierName || !trackingNumber) return failure('INVALID', 'Courier company and AWB / tracking number are required.')
  const db = await getSampleDb(deps.db)
  return db.$transaction(async (tx): Promise<UpdateDispatchResult> => {
    const sample = await tx.sampleOrder.findUnique({ where: { id: input.sampleOrderId }, select: { id: true, closedAt: true } })
    if (!sample) return failure('NOT_FOUND', 'Sample order not found.')
    if (sample.closedAt) return failure('CLOSED', 'This sample is closed.')
    const res = await tx.sampleDispatch.updateMany({
      where: { id: input.dispatchId, sampleOrderId: sample.id },
      data: { courierName, trackingNumber, trackingUrl: input.trackingUrl ?? null, expectedDeliveryAt: input.expectedDeliveryAt ?? null, customerNote: input.customerNote ?? null },
    })
    return res.count === 1 ? { ok: true } : failure('NOT_FOUND', 'Dispatch not found.')
  })
}

export type DeliveredResult = { ok: true } | Failure<'NOT_FOUND' | 'CLOSED' | 'INVALID' | 'ALREADY_DELIVERED' | 'WRONG_STAGE'>

/** Marks a dispatch delivered (set once). Only after the sample is Dispatched; the date cannot precede the dispatch date or be in the future. */
export async function markSampleDispatchDelivered(
  input: { sampleOrderId: string; dispatchId: string; actualDeliveryAt: Date; actor: string },
  deps: Deps = {},
): Promise<DeliveredResult> {
  const db = await getSampleDb(deps.db)
  const now = (deps.now ?? (() => new Date()))()
  return db.$transaction(async (tx): Promise<DeliveredResult> => {
    const sample = await tx.sampleOrder.findUnique({ where: { id: input.sampleOrderId }, select: { id: true, currentStage: true, closedAt: true } })
    if (!sample) return failure('NOT_FOUND', 'Sample order not found.')
    if (sample.closedAt) return failure('CLOSED', 'This sample is closed.')
    if (sample.currentStage !== 'DISPATCHED' && sample.currentStage !== 'CLIENT_EVALUATION') return failure('WRONG_STAGE', 'The sample has not been marked Dispatched yet.')
    const dispatch = await tx.sampleDispatch.findFirst({ where: { id: input.dispatchId, sampleOrderId: sample.id }, select: { id: true, reference: true, dispatchedAt: true, actualDeliveryAt: true } })
    if (!dispatch) return failure('NOT_FOUND', 'Dispatch not found.')
    if (dispatch.actualDeliveryAt) return failure('ALREADY_DELIVERED', 'This dispatch is already marked delivered.')
    if (input.actualDeliveryAt.getTime() < dispatch.dispatchedAt.getTime()) return failure('INVALID', 'The delivery date cannot be before the dispatch date.')
    if (input.actualDeliveryAt.getTime() > now.getTime() + 24 * 3600 * 1000) return failure('INVALID', 'The delivery date cannot be in the future.')
    const res = await tx.sampleDispatch.updateMany({ where: { id: dispatch.id, actualDeliveryAt: null }, data: { actualDeliveryAt: input.actualDeliveryAt } })
    if (res.count !== 1) return failure('ALREADY_DELIVERED', 'This dispatch is already marked delivered.')
    await tx.sampleEvent.create({ data: { sampleOrderId: sample.id, type: 'DISPATCH_DELIVERED', summary: `Dispatch ${dispatch.reference} delivered`, actor: input.actor, occurredAt: now } })
    return { ok: true }
  })
}
