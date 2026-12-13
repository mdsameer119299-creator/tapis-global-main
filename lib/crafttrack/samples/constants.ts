// Sample Tracking constants and PURE rules. Imports nothing from @prisma/client
// at runtime so everything here is unit-testable without a database.
//
// Two separate customer-facing workflows:
//   CUSTOMER_REQUEST — six stages (samples prepared against a customer request)
//   READY_DISPATCH   — three stages "Ready Sample Dispatch" (already-available
//                      samples sent to a client), then Client Review.

export const SAMPLE_WORKFLOWS = ['CUSTOMER_REQUEST', 'READY_DISPATCH'] as const
export type SampleWorkflowName = (typeof SAMPLE_WORKFLOWS)[number]

export const SAMPLE_WORKFLOW_LABELS: Record<SampleWorkflowName, string> = {
  CUSTOMER_REQUEST: 'Customer Sample Request',
  READY_DISPATCH: 'Ready Sample Dispatch',
}

export type SampleStageName =
  | 'ORDER_RECEIVED'
  | 'PREPARATION'
  | 'QUALITY_CHECK'
  | 'READY_FOR_DISPATCH'
  | 'DISPATCHED'
  | 'CLIENT_EVALUATION'
  | 'SAMPLES_BEING_SENT'
  | 'READY_TO_DISPATCH'

export type SampleStageDef = { key: SampleStageName; sequence: number; label: string; description: string }

export const SAMPLE_STAGES_BY_WORKFLOW: Record<SampleWorkflowName, ReadonlyArray<SampleStageDef>> = {
  CUSTOMER_REQUEST: [
    { key: 'ORDER_RECEIVED', sequence: 1, label: 'Sample Order Received', description: 'Your sample request has been received and confirmed.' },
    { key: 'PREPARATION', sequence: 2, label: 'Sample Preparation', description: 'Your sample is being prepared by our team.' },
    { key: 'QUALITY_CHECK', sequence: 3, label: 'Sample Quality Check', description: 'Your sample is being checked against the agreed specification.' },
    { key: 'READY_FOR_DISPATCH', sequence: 4, label: 'Ready for Dispatch', description: 'Your sample has passed inspection and is being packed for dispatch.' },
    { key: 'DISPATCHED', sequence: 5, label: 'Dispatched', description: 'Your sample is on its way to you.' },
    { key: 'CLIENT_EVALUATION', sequence: 6, label: 'Client Evaluation', description: 'Please review your sample and share your decision.' },
  ],
  READY_DISPATCH: [
    { key: 'SAMPLES_BEING_SENT', sequence: 1, label: 'Samples Being Sent', description: 'We are selecting the samples to send you.' },
    { key: 'READY_TO_DISPATCH', sequence: 2, label: 'Ready to Dispatch', description: 'Your samples are ready and waiting for the courier.' },
    { key: 'DISPATCHED', sequence: 3, label: 'Dispatched', description: 'Your samples are on their way to you.' },
  ],
}

export const stagesFor = (workflow: SampleWorkflowName) => SAMPLE_STAGES_BY_WORKFLOW[workflow]
export const initialSampleStage = (workflow: SampleWorkflowName): SampleStageName => stagesFor(workflow)[0].key

export function sampleStageLabel(workflow: SampleWorkflowName, stage: SampleStageName): string {
  return stagesFor(workflow).find((s) => s.key === stage)?.label ?? stage
}

export function sampleStageSequence(workflow: SampleWorkflowName, stage: SampleStageName): number {
  const found = stagesFor(workflow).find((s) => s.key === stage)
  if (!found) throw new Error(`Stage ${stage} does not belong to workflow ${workflow}`)
  return found.sequence
}

/** The only stage a sample may move to from `stage` within its workflow, or null at that workflow's last stage. */
export function nextSampleStage(workflow: SampleWorkflowName, stage: SampleStageName): SampleStageName | null {
  const next = stagesFor(workflow).find((s) => s.sequence === sampleStageSequence(workflow, stage) + 1)
  return next ? next.key : null
}

/** True once the sample is Dispatched (or beyond): courier details become customer-visible from here. */
export function isDispatchedOrLater(workflow: SampleWorkflowName, stage: SampleStageName): boolean {
  return sampleStageSequence(workflow, stage) >= sampleStageSequence(workflow, 'DISPATCHED')
}

export const SAMPLE_TYPES = ['MACHINE_MADE', 'HAND_TUFTED', 'HAND_KNOTTED', 'JUTE', 'COLOUR_YARN', 'MATERIAL', 'CUSTOM'] as const
export type SampleTypeName = (typeof SAMPLE_TYPES)[number]
export const SAMPLE_TYPE_LABELS: Record<SampleTypeName, string> = {
  MACHINE_MADE: 'Machine-made',
  HAND_TUFTED: 'Hand-tufted',
  HAND_KNOTTED: 'Hand-knotted',
  JUTE: 'Jute',
  COLOUR_YARN: 'Colour / yarn',
  MATERIAL: 'Material',
  CUSTOM: 'Custom',
}

/** Per order: at most this many items (guards against runaway input). */
export const MAX_SAMPLE_ITEMS = 50
export const INITIAL_READY_ITEM_SLOTS = 3

/** The customer's decision. Exactly two values. There is no revision / re-work option. */
export const SAMPLE_DECISIONS = ['APPROVED', 'NOT_APPROVED'] as const
export type SampleDecision = (typeof SAMPLE_DECISIONS)[number]
export const SAMPLE_DECISION_LABELS: Record<SampleDecision, string> = { APPROVED: 'Approved', NOT_APPROVED: 'Not approved' }

/** "Client Evaluation" (six-stage) / "Client Review" (Ready Sample Dispatch). */
export const reviewTitle = (workflow: SampleWorkflowName) => (workflow === 'READY_DISPATCH' ? 'Client Review' : 'Client Evaluation')

// ── numbering ────────────────────────────────────────────────────────────────
export const SAMPLE_NUMBER_PREFIX = 'TGI-SMP'
const REFERENCE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'

/** New references use the agreed random code. Legacy parsing remains for old
 * exports and historical references; the live database now rejects legacy writes. */
export const SAMPLE_NUMBER_PATTERN = /^TGI-SMP-\d{4}-(?:\d{4,}|[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{6})$/
export const DISPATCH_REFERENCE_PATTERN = /^TGI-SMP-\d{4}-(?:\d{4,}|[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{6})-D\d{2,}$/

/** Legacy formatter retained only for reading/export compatibility. */
export function formatSampleNumber(year: number, sequence: number): string {
  if (!Number.isInteger(year) || year < 2000 || year > 2999) throw new Error('Invalid sample number year')
  if (!Number.isInteger(sequence) || sequence < 1) throw new Error('Invalid sample number sequence')
  return `${SAMPLE_NUMBER_PREFIX}-${year}-${String(sequence).padStart(4, '0')}`
}

/** New customer-facing sample reference: India business year plus a random code. */
export function formatSampleReference(year: number, code: string): string {
  if (!Number.isInteger(year) || year < 2000 || year > 2999) throw new Error('Invalid sample number year')
  if (!new RegExp(`^[${REFERENCE_ALPHABET}]{6}$`).test(code)) throw new Error('Invalid sample reference code')
  return `${SAMPLE_NUMBER_PREFIX}-${year}-${code}`
}
export const isValidSampleNumber = (value: string) => SAMPLE_NUMBER_PATTERN.test(value)

/** Dispatches keep the sample reference and append D01, D02 ... (2 digits minimum). */
export function formatDispatchReference(sampleNumber: string, dispatchNumber: number): string {
  if (!isValidSampleNumber(sampleNumber)) throw new Error('Invalid sample number')
  if (!Number.isInteger(dispatchNumber) || dispatchNumber < 1) throw new Error('Invalid dispatch number')
  return `${sampleNumber}-D${String(dispatchNumber).padStart(2, '0')}`
}
export const isValidDispatchReference = (value: string) => DISPATCH_REFERENCE_PATTERN.test(value)

// ── quantities and readiness ─────────────────────────────────────────────────
export type ItemProgressLabel = 'AWAITING_DISPATCH' | 'PARTLY_DISPATCHED' | 'DISPATCHED' | 'DELIVERED'

/** Customer-visible, item-level progress, from quantities in dispatches the customer can see. */
export function itemProgress(input: { requested: number; dispatched: number; delivered: number }): {
  remaining: number
  inTransit: number
  label: ItemProgressLabel
  text: string
} {
  const requested = Math.max(0, input.requested)
  const dispatched = Math.min(Math.max(0, input.dispatched), requested)
  const delivered = Math.min(Math.max(0, input.delivered), dispatched)
  const remaining = requested - dispatched
  const inTransit = dispatched - delivered
  let label: ItemProgressLabel
  let text: string
  if (dispatched === 0) { label = 'AWAITING_DISPATCH'; text = 'Awaiting dispatch' }
  else if (remaining > 0) { label = 'PARTLY_DISPATCHED'; text = `${dispatched} of ${requested} dispatched` }
  else if (delivered < requested) { label = 'DISPATCHED'; text = delivered > 0 ? `All dispatched · ${delivered} of ${requested} delivered` : 'All dispatched' }
  else { label = 'DELIVERED'; text = 'Delivered' }
  return { remaining, inTransit, label, text }
}

export type EvaluationReadiness = { ready: boolean; reasons: string[] }

/** Client evaluation / review can be enabled by the admin ONLY when every requested quantity has been
 * dispatched AND every related dispatch is marked delivered. */
export function evaluationReadiness(
  items: ReadonlyArray<{ quantityRequested: number; quantityDispatched: number }>,
  dispatches: ReadonlyArray<{ actualDeliveryAt: Date | null }>,
): EvaluationReadiness {
  const reasons: string[] = []
  if (items.length === 0) reasons.push('Add at least one sample item.')
  const short = items.filter((i) => i.quantityDispatched < i.quantityRequested).length
  if (short > 0) reasons.push(`${short} item${short === 1 ? ' has' : 's have'} quantity still to be dispatched.`)
  if (dispatches.length === 0) reasons.push('Record at least one dispatch.')
  const undelivered = dispatches.filter((d) => !d.actualDeliveryAt).length
  if (undelivered > 0) reasons.push(`${undelivered} dispatch${undelivered === 1 ? ' is' : 'es are'} not marked delivered yet.`)
  return { ready: reasons.length === 0, reasons }
}
