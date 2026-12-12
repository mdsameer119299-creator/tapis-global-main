import { NextResponse } from 'next/server'
import { customerGate, failureResponse, parseJson } from '@/lib/crafttrack/samples/route-helpers'
import { submitSampleEvaluation } from '@/lib/crafttrack/samples/sample-evaluation'
import { notifyAdminsOfSampleEvaluation, notifyCustomerOfSampleEvaluation } from '@/lib/crafttrack/samples/sample-notifications'
import { sampleEvaluationSchema } from '@/lib/crafttrack/validation/sample'
import { checkLoginRateLimit, recordFailedLoginAttempt } from '@/lib/crafttrack/login-rate-limit'

export const runtime = 'nodejs'

/** The customer's one-time decision. Account-scope session only; ownership is checked in the query itself. */
export async function POST(request: Request, props: { params: Promise<{ sampleNumber: string }> }) {
  const gate = await customerGate()
  if (!gate.ok) return gate.response
  const { sampleNumber } = await props.params

  const limitKey = `sample-eval:${gate.customerId}`
  const limit = checkLoginRateLimit(limitKey)
  if (!limit.allowed) return NextResponse.json({ ok: false, error: 'Too many attempts. Please try again later.' }, { status: 429 })

  const parsed = await parseJson(request, sampleEvaluationSchema)
  if (!parsed.ok) { recordFailedLoginAttempt(limitKey); return parsed.response }

  const { prisma } = await import('@/lib/prisma')
  const sample = await prisma.sampleOrder.findFirst({ where: { sampleNumber, customerId: gate.customerId }, select: { id: true } })
  if (!sample) { recordFailedLoginAttempt(limitKey); return NextResponse.json({ ok: false, error: 'Sample not found.' }, { status: 404 }) }

  const result = await submitSampleEvaluation({ sampleOrderId: sample.id, customerId: gate.customerId, ...parsed.data })
  if (!result.ok) { recordFailedLoginAttempt(limitKey); return failureResponse(result) }
  // Both senders never throw and log failures for retry; the stored decision is already final.
  await notifyAdminsOfSampleEvaluation({ sampleOrderId: sample.id, decision: result.decision, rating: result.rating })
  await notifyCustomerOfSampleEvaluation({ sampleOrderId: sample.id, decision: result.decision })
  return NextResponse.json({ ok: true })
}
