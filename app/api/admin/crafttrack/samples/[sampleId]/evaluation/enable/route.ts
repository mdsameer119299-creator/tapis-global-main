import { NextResponse } from 'next/server'
import { adminGate, failureResponse } from '@/lib/crafttrack/samples/route-helpers'
import { enableSampleEvaluation } from '@/lib/crafttrack/samples/sample-evaluation'
import { notifySampleEvaluationRequested } from '@/lib/crafttrack/samples/sample-notifications'

export const runtime = 'nodejs'

/** Enables client evaluation / review. Refused (422 NOT_READY, with reasons) unless every requested quantity is dispatched
 * and every dispatch is marked delivered. Emails the customer once. */
export async function POST(_r: Request, props: { params: Promise<{ sampleId: string }> }) {
  const gate = await adminGate()
  if (!gate.ok) return gate.response
  const { sampleId } = await props.params
  const result = await enableSampleEvaluation({ sampleOrderId: sampleId, actor: gate.actor })
  if (!result.ok) return failureResponse(result)
  const email = await notifySampleEvaluationRequested({ sampleOrderId: sampleId })
  return NextResponse.json({ ok: true, email })
}
