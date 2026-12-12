// Sample Tracking constants. Deliberately imports nothing from @prisma/client at
// runtime so the pure rules here can be unit-tested without a database.

export const SAMPLE_STAGE_KEYS = [
  'ORDER_RECEIVED',
  'PREPARATION',
  'QUALITY_CHECK',
  'READY_FOR_DISPATCH',
  'DISPATCHED',
  'CLIENT_EVALUATION',
] as const

export type SampleStageName = (typeof SAMPLE_STAGE_KEYS)[number]

export const SAMPLE_STAGES: ReadonlyArray<{ key: SampleStageName; sequence: number; label: string; description: string }> = [
  { key: 'ORDER_RECEIVED', sequence: 1, label: 'Sample Order Received', description: 'Your sample request has been received and confirmed.' },
  { key: 'PREPARATION', sequence: 2, label: 'Sample Preparation', description: 'Your sample is being prepared by our team.' },
  { key: 'QUALITY_CHECK', sequence: 3, label: 'Sample Quality Check', description: 'Your sample is being checked against the agreed specification.' },
  { key: 'READY_FOR_DISPATCH', sequence: 4, label: 'Ready for Dispatch', description: 'Your sample has passed inspection and is being packed for dispatch.' },
  { key: 'DISPATCHED', sequence: 5, label: 'Dispatched', description: 'Your sample is on its way to you.' },
  { key: 'CLIENT_EVALUATION', sequence: 6, label: 'Client Evaluation', description: 'Please review your sample and share your decision.' },
]

export const SAMPLE_STAGE_LABELS: Record<SampleStageName, string> = Object.fromEntries(
  SAMPLE_STAGES.map((s) => [s.key, s.label]),
) as Record<SampleStageName, string>

export function sampleStageSequence(stage: SampleStageName): number {
  return SAMPLE_STAGES.find((s) => s.key === stage)!.sequence
}

/** The only stage a sample may move to from `stage`, or null at the final stage. */
export function nextSampleStage(stage: SampleStageName): SampleStageName | null {
  const next = SAMPLE_STAGES.find((s) => s.sequence === sampleStageSequence(stage) + 1)
  return next ? next.key : null
}

/** The customer's decision. Exactly two values. There is no revision / re-work option. */
export const SAMPLE_DECISIONS = ['APPROVED', 'NOT_APPROVED'] as const
export type SampleDecision = (typeof SAMPLE_DECISIONS)[number]

export const SAMPLE_DECISION_LABELS: Record<SampleDecision, string> = {
  APPROVED: 'Approved',
  NOT_APPROVED: 'Not approved',
}

export const SAMPLE_NUMBER_PREFIX = 'TGI-SMP'
export const SAMPLE_NUMBER_PATTERN = /^TGI-SMP-\d{4}-\d{4,}$/

/** The single place a sample number is built: TGI-SMP-YYYY-NNNN (NNNN is
 * zero-padded to 4 digits and simply grows past 9999). Everywhere else
 * (admin, customer dashboard, emails) shows the stored sampleNumber as-is. */
export function formatSampleNumber(year: number, sequence: number): string {
  if (!Number.isInteger(year) || year < 2000 || year > 2999) throw new Error('Invalid sample number year')
  if (!Number.isInteger(sequence) || sequence < 1) throw new Error('Invalid sample number sequence')
  return `${SAMPLE_NUMBER_PREFIX}-${year}-${String(sequence).padStart(4, '0')}`
}

export function isValidSampleNumber(value: string): boolean {
  return SAMPLE_NUMBER_PATTERN.test(value)
}
