import { NextResponse } from 'next/server'
import { adminGate, failureResponse, parseJson } from '@/lib/crafttrack/samples/route-helpers'
import { createSampleUpdate } from '@/lib/crafttrack/samples/sample-records'
import { createSampleUpdateSchema } from '@/lib/crafttrack/validation/sample'

export const runtime = 'nodejs'

/** Creates a DRAFT progress update (customers see nothing until it is published). */
export async function POST(request: Request, props: { params: Promise<{ sampleId: string }> }) {
  const gate = await adminGate()
  if (!gate.ok) return gate.response
  const { sampleId } = await props.params
  const parsed = await parseJson(request, createSampleUpdateSchema)
  if (!parsed.ok) return parsed.response
  const result = await createSampleUpdate({ sampleOrderId: sampleId, ...parsed.data })
  return result.ok ? NextResponse.json({ ok: true, updateId: result.updateId }, { status: 201 }) : failureResponse(result)
}
