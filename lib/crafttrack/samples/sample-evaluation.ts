import type { Prisma } from '@prisma/client'
import { SAMPLE_DECISIONS, type SampleDecision } from './constants'

type TxClient = Prisma.TransactionClient
type SampleDb = { $transaction: <T>(fn: (tx: TxClient) => Promise<T>) => Promise<T> }

export type EvaluationFailure = 'NOT_FOUND' | 'NOT_OPEN' | 'ALREADY_SUBMITTED' | 'INVALID'
export type EvaluationResult =
  | { ok: true; decision: SampleDecision; sampleOrderId: string; sampleNumber: string }
  | { ok: false; code: EvaluationFailure; message: string }

const fail = (code: EvaluationFailure, message: string): EvaluationResult => ({ ok: false, code, message })

class Abort extends Error {
  constructor(readonly result: EvaluationResult) {
    super(result.ok ? 'abort' : result.message)
  }
}

/** The customer's one and only final evaluation. Ownership is part of the
 * lookup (the sample is found by id AND customerId), so another customer's
 * sample is indistinguishable from a missing one. Allowed only while the sample
 * is at Client Evaluation and open. The decision is APPROVED or NOT_APPROVED —
 * anything else (including any "revision" value) is rejected. Either decision
 * closes the sample; an approval never creates a bulk order. Everything happens
 * in one transaction, and the unique index on the evaluation's sampleOrderId is
 * a second line of defence against double submission. */
export async function submitSampleEvaluation(
  input: { sampleOrderId: string; customerId: string; customerEmail: string; decision: string; rating?: number | null; feedback?: string | null },
  deps: { db?: SampleDb; now?: () => Date } = {},
): Promise<EvaluationResult> {
  const db = deps.db ?? ((await import('@/lib/prisma')).prisma as unknown as SampleDb)
  const now = (deps.now ?? (() => new Date()))()

  if (!(SAMPLE_DECISIONS as readonly string[]).includes(input.decision)) {
    return fail('INVALID', 'Choose Approved or Not approved.')
  }
  if (input.rating != null && (!Number.isInteger(input.rating) || input.rating < 1 || input.rating > 5)) {
    return fail('INVALID', 'The rating must be between 1 and 5 stars.')
  }
  const feedback = input.feedback?.trim() ? input.feedback.trim() : null
  if (feedback && feedback.length > 2000) return fail('INVALID', 'Feedback must be 2000 characters or fewer.')
  const decision = input.decision as SampleDecision

  try {
    return await db.$transaction(async (tx): Promise<EvaluationResult> => {
      const sample = await tx.sampleOrder.findFirst({
        where: { id: input.sampleOrderId, customerId: input.customerId },
        select: { id: true, sampleNumber: true, currentStage: true, closedAt: true },
      })
      if (!sample) return fail('NOT_FOUND', 'Sample not found.')
      if (sample.closedAt) return fail('ALREADY_SUBMITTED', 'An evaluation has already been submitted for this sample.')
      if (sample.currentStage !== 'CLIENT_EVALUATION') return fail('NOT_OPEN', 'This sample is not ready for evaluation yet.')

      await tx.sampleEvaluation.create({
        data: {
          sampleOrderId: sample.id,
          decision,
          rating: input.rating ?? null,
          feedback,
          submittedByCustomerId: input.customerId,
          submittedAt: now,
        },
      })

      const closed = await tx.sampleOrder.updateMany({
        where: { id: sample.id, closedAt: null, currentStage: 'CLIENT_EVALUATION' },
        data: { closedAt: now, outcome: decision },
      })
      if (closed.count !== 1) throw new Abort(fail('ALREADY_SUBMITTED', 'An evaluation has already been submitted for this sample.'))

      await tx.sampleStage.updateMany({
        where: { sampleOrderId: sample.id, stage: 'CLIENT_EVALUATION' },
        data: { status: 'COMPLETE', completedAt: now },
      })
      await tx.sampleEvent.create({
        data: {
          sampleOrderId: sample.id,
          type: 'EVALUATION_SUBMITTED',
          summary: decision === 'APPROVED' ? 'Customer approved the sample' : 'Customer did not approve the sample',
          fromStage: 'CLIENT_EVALUATION',
          visibleToCustomer: true,
          actor: input.customerEmail,
          occurredAt: now,
        },
      })
      return { ok: true, decision, sampleOrderId: sample.id, sampleNumber: sample.sampleNumber }
    })
  } catch (err) {
    if (err instanceof Abort) return err.result
    // Unique violation on sampleOrderId: a concurrent submission won.
    if (typeof err === 'object' && err !== null && (err as { code?: string }).code === 'P2002') {
      return fail('ALREADY_SUBMITTED', 'An evaluation has already been submitted for this sample.')
    }
    throw err
  }
}
