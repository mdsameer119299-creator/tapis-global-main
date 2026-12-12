import { NextResponse } from 'next/server'
import { adminGate, failureResponse, parseJson } from '@/lib/crafttrack/samples/route-helpers'
import { advanceSampleStage } from '@/lib/crafttrack/samples/sample-stage'
import { notifyAllSampleDispatches, notifySampleStageChanged } from '@/lib/crafttrack/samples/sample-notifications'
import { advanceSampleStageSchema } from '@/lib/crafttrack/validation/sample'

export const runtime = 'nodejs'

/** Moves the sample forward by one stage and notifies the customer. Dispatched uses one detailed email per dispatch. */
export async function POST(request: Request, props: { params: Promise<{ sampleId: string }> }) {
  const gate = await adminGate()
  if (!gate.ok) return gate.response
  const { sampleId } = await props.params
  const parsed = await parseJson(request, advanceSampleStageSchema)
  if (!parsed.ok) return parsed.response
  const result = await advanceSampleStage({ sampleOrderId: sampleId, toStage: parsed.data.toStage, actor: gate.actor })
  if (!result.ok) return failureResponse(result)
  let email: unknown
  if (result.to === 'DISPATCHED') email = await notifyAllSampleDispatches({ sampleOrderId: sampleId })
  else email = await notifySampleStageChanged({ sampleOrderId: sampleId, toStage: result.to })
  return NextResponse.json({ ok: true, from: result.from, to: result.to, email })
}
