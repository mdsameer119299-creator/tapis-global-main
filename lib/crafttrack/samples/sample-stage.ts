import type { Prisma } from '@prisma/client'
import { nextSampleStage, SAMPLE_STAGE_LABELS, type SampleStageName } from './constants'

type TxClient = Prisma.TransactionClient
type SampleDb = { $transaction: <T>(fn: (tx: TxClient) => Promise<T>) => Promise<T> }

export type AdvanceFailure =
  | 'NOT_FOUND'
  | 'CLOSED'
  | 'AT_FINAL_STAGE'
  | 'INVALID_TARGET'
  | 'QUALITY_CHECK_REQUIRED'
  | 'DISPATCH_DETAILS_REQUIRED'
  | 'CONFLICT'

export type AdvanceResult =
  | { ok: true; from: SampleStageName; to: SampleStageName }
  | { ok: false; code: AdvanceFailure; message: string }

const fail = (code: AdvanceFailure, message: string): AdvanceResult => ({ ok: false, code, message })

/** Moves a sample forward by exactly one stage. Every rule is enforced here,
 * server-side, inside one transaction (stage change + stage rows + audit event
 * commit together or not at all):
 *   - a closed sample cannot move; the final stage cannot be advanced from;
 *   - `toStage` must be exactly the next stage (no skipping, no going back);
 *   - Quality Check -> Ready for Dispatch needs the LATEST quality-check record to be PASS;
 *   - Ready for Dispatch -> Dispatched needs courier name and tracking number on record;
 *   - the change is a compare-and-set on the current stage, so two concurrent
 *     advances cannot both succeed (the loser gets CONFLICT and changes nothing). */
export async function advanceSampleStage(
  input: { sampleOrderId: string; toStage: SampleStageName; actor: string },
  deps: { db?: SampleDb; now?: () => Date } = {},
): Promise<AdvanceResult> {
  const db = deps.db ?? ((await import('@/lib/prisma')).prisma as unknown as SampleDb)
  const now = (deps.now ?? (() => new Date()))()

  return db.$transaction(async (tx): Promise<AdvanceResult> => {
    const sample = await tx.sampleOrder.findUnique({
      where: { id: input.sampleOrderId },
      select: { id: true, currentStage: true, closedAt: true },
    })
    if (!sample) return fail('NOT_FOUND', 'Sample order not found.')
    if (sample.closedAt) return fail('CLOSED', 'This sample is closed and cannot change stage.')

    const from = sample.currentStage as SampleStageName
    const next = nextSampleStage(from)
    if (!next) return fail('AT_FINAL_STAGE', 'Client Evaluation is the final stage. It completes when the customer submits their evaluation.')
    if (input.toStage !== next) {
      return fail('INVALID_TARGET', `From ${SAMPLE_STAGE_LABELS[from]} a sample can only move to ${SAMPLE_STAGE_LABELS[next]}.`)
    }

    if (from === 'QUALITY_CHECK') {
      const latest = await tx.sampleQualityCheck.findFirst({
        where: { sampleOrderId: sample.id },
        orderBy: [{ checkedAt: 'desc' }, { id: 'desc' }],
        select: { result: true },
      })
      if (!latest || latest.result !== 'PASS') {
        return fail('QUALITY_CHECK_REQUIRED', 'Record a passing quality check before moving to Ready for Dispatch.')
      }
    }

    if (from === 'READY_FOR_DISPATCH') {
      const dispatch = await tx.sampleDispatch.findUnique({
        where: { sampleOrderId: sample.id },
        select: { courierName: true, trackingNumber: true },
      })
      if (!dispatch || !dispatch.courierName?.trim() || !dispatch.trackingNumber?.trim()) {
        return fail('DISPATCH_DETAILS_REQUIRED', 'Enter the courier name and tracking number before marking the sample as Dispatched.')
      }
    }

    // Compare-and-set: only succeeds if the sample is still at `from` and open.
    const moved = await tx.sampleOrder.updateMany({
      where: { id: sample.id, currentStage: from, closedAt: null },
      data: { currentStage: next },
    })
    if (moved.count !== 1) return fail('CONFLICT', 'This sample was changed by someone else. Refresh and try again.')

    await tx.sampleStage.updateMany({
      where: { sampleOrderId: sample.id, stage: from },
      data: { status: 'COMPLETE', completedAt: now },
    })
    await tx.sampleStage.updateMany({
      where: { sampleOrderId: sample.id, stage: next },
      data: { status: 'IN_PROGRESS', startedAt: now },
    })
    await tx.sampleEvent.create({
      data: {
        sampleOrderId: sample.id,
        type: 'STAGE_ADVANCED',
        summary: `${SAMPLE_STAGE_LABELS[from]} complete — now ${SAMPLE_STAGE_LABELS[next]}`,
        fromStage: from,
        toStage: next,
        visibleToCustomer: true,
        actor: input.actor,
        occurredAt: now,
      },
    })

    return { ok: true, from, to: next }
  })
}
