import { NextResponse } from 'next/server'
import { adminGate, failureResponse, parseJson } from '@/lib/crafttrack/samples/route-helpers'
import { updateSampleDispatchDetails } from '@/lib/crafttrack/samples/sample-dispatch'
import { updateDispatchSchema } from '@/lib/crafttrack/validation/sample'

export const runtime = 'nodejs'

export async function PATCH(request: Request, props: { params: Promise<{ sampleId: string; dispatchId: string }> }) {
  const gate = await adminGate()
  if (!gate.ok) return gate.response
  const { sampleId, dispatchId } = await props.params
  const parsed = await parseJson(request, updateDispatchSchema)
  if (!parsed.ok) return parsed.response
  const result = await updateSampleDispatchDetails({ sampleOrderId: sampleId, dispatchId, ...parsed.data })
  return result.ok ? NextResponse.json({ ok: true }) : failureResponse(result)
}
