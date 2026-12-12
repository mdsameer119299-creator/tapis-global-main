import { NextResponse } from 'next/server'
import { adminGate, failureResponse, parseJson } from '@/lib/crafttrack/samples/route-helpers'
import { updateSampleItem } from '@/lib/crafttrack/samples/sample-records'
import { updateSampleItemSchema } from '@/lib/crafttrack/validation/sample'

export const runtime = 'nodejs'

export async function PATCH(request: Request, props: { params: Promise<{ sampleId: string; itemId: string }> }) {
  const gate = await adminGate()
  if (!gate.ok) return gate.response
  const { sampleId, itemId } = await props.params
  const parsed = await parseJson(request, updateSampleItemSchema)
  if (!parsed.ok) return parsed.response
  const result = await updateSampleItem({ sampleOrderId: sampleId, itemId, ...parsed.data })
  return result.ok ? NextResponse.json({ ok: true }) : failureResponse(result)
}
