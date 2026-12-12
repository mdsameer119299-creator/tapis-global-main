import { evaluationReadiness, SAMPLE_DECISIONS, sampleStageLabel, type SampleDecision, type SampleWorkflowName } from './constants'
import { failure, getSampleDb, type Deps, type Failure } from './sample-types'

export type EnableEvaluationResult = { ok: true } | (Failure<'NOT_FOUND' | 'CLOSED' | 'ALREADY_ENABLED' | 'WRONG_STAGE' | 'NOT_READY' | 'CONFLICT'> & { reasons?: string[] })

/** Admin enables Client Evaluation (six-stage) / Client Review (Ready Sample Dispatch).
 * Allowed ONLY when (a) the sample is Dispatched, (b) every requested quantity of every item has been
 * dispatched, and (c) every related dispatch is marked delivered. Compare-and-set: two concurrent
 * requests cannot both succeed. In the six-stage workflow this also moves the sample to Client Evaluation. */
export async function enableSampleEvaluation(input: { sampleOrderId: string; actor: string }, deps: Deps = {}): Promise<EnableEvaluationResult> {
  const db = await getSampleDb(deps.db)
  const now = (deps.now ?? (() => new Date()))()
  return db.$transaction(async (tx): Promise<EnableEvaluationResult> => {
    const sample = await tx.sampleOrder.findUnique({ where: { id: input.sampleOrderId }, select: { id: true, workflow: true, currentStage: true, closedAt: true, evaluationRequestedAt: true } })
    if (!sample) return failure('NOT_FOUND', 'Sample order not found.')
    if (sample.closedAt) return failure('CLOSED', 'This sample is closed.')
    if (sample.evaluationRequestedAt) return failure('ALREADY_ENABLED', 'Evaluation is already enabled for this sample.')
    if (sample.currentStage !== 'DISPATCHED') return failure('WRONG_STAGE', 'The sample must be at the Dispatched stage first.')

    const items = await tx.sampleItem.findMany({ where: { sampleOrderId: sample.id }, select: { quantityRequested: true, quantityDispatched: true } })
    const dispatches = await tx.sampleDispatch.findMany({ where: { sampleOrderId: sample.id }, select: { actualDeliveryAt: true } })
    const readiness = evaluationReadiness(items, dispatches)
    if (!readiness.ready) return { ...failure('NOT_READY', readiness.reasons.join(' ')), reasons: readiness.reasons }

    const workflow = sample.workflow as SampleWorkflowName
    const sixStage = workflow === 'CUSTOMER_REQUEST'
    const moved = await tx.sampleOrder.updateMany({
      where: { id: sample.id, currentStage: 'DISPATCHED', closedAt: null, evaluationRequestedAt: null },
      data: { evaluationRequestedAt: now, evaluationRequestedBy: input.actor, ...(sixStage ? { currentStage: 'CLIENT_EVALUATION' as const } : {}) },
    })
    if (moved.count !== 1) return failure('CONFLICT', 'This sample was changed by someone else. Refresh and try again.')
    if (sixStage) {
      await tx.sampleStage.updateMany({ where: { sampleOrderId: sample.id, stage: 'DISPATCHED' }, data: { status: 'COMPLETE', completedAt: now } })
      await tx.sampleStage.updateMany({ where: { sampleOrderId: sample.id, stage: 'CLIENT_EVALUATION' }, data: { status: 'IN_PROGRESS', startedAt: now } })
    }
    await tx.sampleEvent.create({
      data: { sampleOrderId: sample.id, type: 'EVALUATION_REQUESTED', summary: `${sixStage ? 'Client evaluation' : 'Client review'} enabled`, fromStage: sixStage ? 'DISPATCHED' : null, toStage: sixStage ? 'CLIENT_EVALUATION' : null, actor: input.actor, occurredAt: now },
    })
    return { ok: true }
  })
}

export type EvaluationFailureCode = 'NOT_FOUND' | 'NOT_OPEN' | 'ALREADY_SUBMITTED' | 'INVALID'
export type EvaluationResult = { ok: true; decision: SampleDecision; rating: number | null } | Failure<EvaluationFailureCode>

/** Customer submits the final evaluation / review, once.
 *  - ownership is part of the lookup (`id` AND `customerId`), so another customer's sample is simply NOT_FOUND;
 *  - only after the admin enabled evaluation and only while the sample is open;
 *  - decision is mandatory and exactly APPROVED or NOT_APPROVED (anything else, including "revision", is INVALID);
 *  - rating is optional 1-5, feedback optional (max 2000);
 *  - the evaluation row (UNIQUE per sample) and the closing compare-and-set commit together: a second or simultaneous
 *    submission cannot create a second evaluation. */
export async function submitSampleEvaluation(
  input: { sampleOrderId: string; customerId: string; decision: unknown; rating?: unknown; feedback?: unknown },
  deps: Deps = {},
): Promise<EvaluationResult> {
  if (typeof input.decision !== 'string' || !(SAMPLE_DECISIONS as readonly string[]).includes(input.decision)) return failure('INVALID', 'Choose Approved or Not approved.')
  const decision = input.decision as SampleDecision
  let rating: number | null = null
  if (input.rating !== undefined && input.rating !== null && input.rating !== '') {
    if (typeof input.rating !== 'number' || !Number.isInteger(input.rating) || input.rating < 1 || input.rating > 5) return failure('INVALID', 'The rating must be a whole number from 1 to 5.')
    rating = input.rating
  }
  let feedback: string | null = null
  if (input.feedback !== undefined && input.feedback !== null) {
    if (typeof input.feedback !== 'string') return failure('INVALID', 'Feedback must be text.')
    const trimmed = input.feedback.trim()
    if (trimmed.length > 2000) return failure('INVALID', 'Feedback can be at most 2000 characters.')
    feedback = trimmed || null
  }

  const db = await getSampleDb(deps.db)
  const now = (deps.now ?? (() => new Date()))()
  try {
    return await db.$transaction(async (tx): Promise<EvaluationResult> => {
      const sample = await tx.sampleOrder.findFirst({ where: { id: input.sampleOrderId, customerId: input.customerId }, select: { id: true, workflow: true, currentStage: true, closedAt: true, evaluationRequestedAt: true } })
      if (!sample) return failure('NOT_FOUND', 'Sample not found.')
      if (sample.closedAt) return failure('ALREADY_SUBMITTED', 'You have already submitted your decision for this sample.')
      if (!sample.evaluationRequestedAt) return failure('NOT_OPEN', 'This sample is not ready for evaluation yet.')

      await tx.sampleEvaluation.create({ data: { sampleOrderId: sample.id, decision, rating, feedback, submittedByCustomerId: input.customerId, submittedAt: now } })
      const closed = await tx.sampleOrder.updateMany({ where: { id: sample.id, closedAt: null, evaluationRequestedAt: { not: null } }, data: { closedAt: now, outcome: decision } })
      if (closed.count !== 1) return failure('ALREADY_SUBMITTED', 'You have already submitted your decision for this sample.')
      const workflow = sample.workflow as SampleWorkflowName
      const lastStage = workflow === 'CUSTOMER_REQUEST' ? 'CLIENT_EVALUATION' : 'DISPATCHED'
      await tx.sampleStage.updateMany({ where: { sampleOrderId: sample.id, stage: lastStage }, data: { status: 'COMPLETE', completedAt: now } })
      await tx.sampleEvent.create({ data: { sampleOrderId: sample.id, type: 'EVALUATION_SUBMITTED', summary: `Customer decision: ${decision === 'APPROVED' ? 'Approved' : 'Not approved'} (${sampleStageLabel(workflow, lastStage)})`, actor: `customer:${input.customerId}`, occurredAt: now } })
      return { ok: true, decision, rating }
    })
  } catch (error) {
    if ((error as { code?: string })?.code === 'P2002') return failure('ALREADY_SUBMITTED', 'You have already submitted your decision for this sample.')
    throw error
  }
}
