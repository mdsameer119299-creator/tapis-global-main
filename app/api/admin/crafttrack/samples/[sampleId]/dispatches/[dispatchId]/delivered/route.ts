import { NextResponse } from 'next/server'
import { adminGate, failureResponse, parseJson } from '@/lib/crafttrack/samples/route-helpers'
import { markSampleDispatchDelivered } from '@/lib/crafttrack/samples/sample-dispatch'
import { markDeliveredSchema } from '@/lib/crafttrack/validation/sample'

export const runtime = 'nodejs'

export async function POST(request: Request, props: { params: Promise<{ sampleId: string; dispatchId: string }> }) {
  const gate = await adminGate()
  if (!gate.ok) return gate.response
  const { sampleId, dispatchId } = await props.params
  const parsed = await parseJson(request, markDeliveredSchema)
  if (!parsed.ok) return parsed.response
  const result = await markSampleDispatchDelivered({ sampleOrderId: sampleId, dispatchId, actualDeliveryAt: parsed.data.actualDeliveryAt, actor: gate.actor })
  return result.ok ? NextResponse.json({ ok: true }) : failureResponse(result)
}
