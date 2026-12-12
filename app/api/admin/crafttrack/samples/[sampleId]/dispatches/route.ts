import { NextResponse } from 'next/server'
import { adminGate, failureResponse, parseJson } from '@/lib/crafttrack/samples/route-helpers'
import { createSampleDispatch } from '@/lib/crafttrack/samples/sample-dispatch'
import { notifySampleDispatched } from '@/lib/crafttrack/samples/sample-notifications'
import { dispatchSchema } from '@/lib/crafttrack/validation/sample'

export const runtime = 'nodejs'

/** Records one dispatch (D01, D02, ...) with its own courier details and item quantities. The customer is emailed only
 * if the sample is already Dispatched (the dispatch is customer-visible); otherwise the email goes when it becomes Dispatched. */
export async function POST(request: Request, props: { params: Promise<{ sampleId: string }> }) {
  const gate = await adminGate()
  if (!gate.ok) return gate.response
  const { sampleId } = await props.params
  const parsed = await parseJson(request, dispatchSchema)
  if (!parsed.ok) return parsed.response
  const result = await createSampleDispatch({ sampleOrderId: sampleId, ...parsed.data, actor: gate.actor })
  if (!result.ok) return failureResponse(result)
  if (result.visibleToCustomer) await notifySampleDispatched({ sampleOrderId: sampleId, dispatchId: result.dispatchId })
  return NextResponse.json({ ok: true, dispatchId: result.dispatchId, reference: result.reference }, { status: 201 })
}
