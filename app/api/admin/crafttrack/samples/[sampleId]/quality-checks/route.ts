import { NextResponse } from 'next/server'
import { adminGate, failureResponse, parseJson } from '@/lib/crafttrack/samples/route-helpers'
import { recordQualityCheck } from '@/lib/crafttrack/samples/sample-records'
import { qualityCheckSchema } from '@/lib/crafttrack/validation/sample'

export const runtime = 'nodejs'

export async function POST(request: Request, props: { params: Promise<{ sampleId: string }> }) {
  const gate = await adminGate()
  if (!gate.ok) return gate.response
  const { sampleId } = await props.params
  const parsed = await parseJson(request, qualityCheckSchema)
  if (!parsed.ok) return parsed.response
  const result = await recordQualityCheck({ sampleOrderId: sampleId, ...parsed.data, actor: gate.actor })
  return result.ok ? NextResponse.json({ ok: true }, { status: 201 }) : failureResponse(result)
}
