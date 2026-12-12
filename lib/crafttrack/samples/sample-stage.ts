import { nextSampleStage, sampleStageLabel, type SampleStageName, type SampleWorkflowName } from './constants'
import { failure, getSampleDb, type Deps, type Failure } from './sample-types'

export type AdvanceFailureCode =
  | 'NOT_FOUND' | 'CLOSED' | 'AT_FINAL_STAGE' | 'INVALID_TARGET'
  | 'ITEMS_REQUIRED' | 'PHOTO_REQUIRED' | 'QUALITY_CHECK_REQUIRED'
  | 'DISPATCH_REQUIRED' | 'COURIER_DOCUMENT_REQUIRED' | 'USE_ENABLE_EVALUATION' | 'CONFLICT'

export type AdvanceResult = { ok: true; from: SampleStageName; to: SampleStageName } | Failure<AdvanceFailureCode>

/** Moves a sample forward by exactly one stage of ITS OWN workflow. Every rule is enforced here, server-side,
 * inside one transaction (stage change + stage rows + audit event commit together or not at all):
 *   - a closed sample cannot move; `toStage` must be exactly the next stage (no skipping, no going back);
 *   - CUSTOMER_REQUEST  Order Received -> Preparation        : at least one item;
 *   - CUSTOMER_REQUEST  Quality Check -> Ready for Dispatch : the LATEST quality check is PASS;
 *   - CUSTOMER_REQUEST  Ready for Dispatch -> Dispatched      : at least one dispatch recorded;
 *   - READY_DISPATCH    Samples Being Sent -> Ready to Dispatch : every item has an attached photograph;
 *   - READY_DISPATCH    Ready to Dispatch -> Dispatched         : at least one dispatch, each with a courier receipt attached;
 *   - the last step (Client Evaluation / Client Review) is NOT a stage move: it is "enable evaluation", which has its own gate;
 *   - the change is a compare-and-set on the current stage, so two concurrent advances cannot both succeed. */
export async function advanceSampleStage(
  input: { sampleOrderId: string; toStage: SampleStageName; actor: string },
  deps: Deps = {},
): Promise<AdvanceResult> {
  const db = await getSampleDb(deps.db)
  const now = (deps.now ?? (() => new Date()))()

  return db.$transaction(async (tx): Promise<AdvanceResult> => {
    const sample = await tx.sampleOrder.findUnique({
      where: { id: input.sampleOrderId },
      select: { id: true, workflow: true, currentStage: true, closedAt: true },
    })
    if (!sample) return failure('NOT_FOUND', 'Sample order not found.')
    if (sample.closedAt) return failure('CLOSED', 'This sample is closed and cannot change stage.')

    const workflow = sample.workflow as SampleWorkflowName
    const from = sample.currentStage as SampleStageName
    const next = nextSampleStage(workflow, from)
    if (!next) {
      return failure('AT_FINAL_STAGE', workflow === 'READY_DISPATCH'
        ? 'Dispatched is the last stage. Once everything is delivered, enable Client Review.'
        : 'Client Evaluation is the final stage. It completes when the customer submits their evaluation.')
    }
    if (next === 'CLIENT_EVALUATION') return failure('USE_ENABLE_EVALUATION', 'Use "Enable client evaluation" once all quantities are dispatched and delivered.')
    if (input.toStage !== next) {
      return failure('INVALID_TARGET', `From ${sampleStageLabel(workflow, from)} a sample can only move to ${sampleStageLabel(workflow, next)}.`)
    }

    if (workflow === 'CUSTOMER_REQUEST' && from === 'ORDER_RECEIVED') {
      const count = await tx.sampleItem.count({ where: { sampleOrderId: sample.id } })
      if (count < 1) return failure('ITEMS_REQUIRED', 'Add at least one sample item first.')
    }
    if (workflow === 'CUSTOMER_REQUEST' && from === 'QUALITY_CHECK') {
      const latest = await tx.sampleQualityCheck.findFirst({
        where: { sampleOrderId: sample.id },
        orderBy: [{ checkedAt: 'desc' }, { id: 'desc' }],
        select: { result: true },
      })
      if (!latest || latest.result !== 'PASS') return failure('QUALITY_CHECK_REQUIRED', 'Record a passing quality check before moving to Ready for Dispatch.')
    }
    if (workflow === 'READY_DISPATCH' && from === 'SAMPLES_BEING_SENT') {
      const items = await tx.sampleItem.findMany({ where: { sampleOrderId: sample.id }, select: { id: true } })
      if (items.length < 1) return failure('ITEMS_REQUIRED', 'Add at least one sample item first.')
      const withPhoto = await tx.sampleMedia.findMany({ where: { sampleOrderId: sample.id, kind: 'ITEM_PHOTO' }, select: { sampleItemId: true } })
      const have = new Set(withPhoto.map((m) => m.sampleItemId))
      const missing = items.filter((i) => !have.has(i.id)).length
      if (missing > 0) return failure('PHOTO_REQUIRED', `Attach a photograph of the actual sample to ${missing} item${missing === 1 ? '' : 's'} before marking them Ready to Dispatch.`)
    }
    if (next === 'DISPATCHED') {
      const dispatches = await tx.sampleDispatch.findMany({ where: { sampleOrderId: sample.id }, select: { id: true } })
      if (dispatches.length < 1) return failure('DISPATCH_REQUIRED', 'Record the courier details and quantities for at least one dispatch first.')
      if (workflow === 'READY_DISPATCH') {
        const docs = await tx.sampleMedia.findMany({ where: { sampleOrderId: sample.id, kind: 'COURIER_DOCUMENT' }, select: { dispatchId: true } })
        const have = new Set(docs.map((m) => m.dispatchId))
        if (dispatches.some((d) => !have.has(d.id))) return failure('COURIER_DOCUMENT_REQUIRED', 'Attach the courier receipt / AWB slip to every dispatch before marking the samples Dispatched.')
      }
    }

    const moved = await tx.sampleOrder.updateMany({ where: { id: sample.id, currentStage: from, closedAt: null }, data: { currentStage: next } })
    if (moved.count !== 1) return failure('CONFLICT', 'This sample was changed by someone else. Refresh and try again.')

    await tx.sampleStage.updateMany({ where: { sampleOrderId: sample.id, stage: from }, data: { status: 'COMPLETE', completedAt: now } })
    await tx.sampleStage.updateMany({ where: { sampleOrderId: sample.id, stage: next }, data: { status: 'IN_PROGRESS', startedAt: now } })
    await tx.sampleEvent.create({
      data: {
        sampleOrderId: sample.id,
        type: 'STAGE_ADVANCED',
        summary: `${sampleStageLabel(workflow, from)} complete — now ${sampleStageLabel(workflow, next)}`,
        fromStage: from,
        toStage: next,
        actor: input.actor,
        occurredAt: now,
      },
    })
    return { ok: true, from, to: next }
  })
}
