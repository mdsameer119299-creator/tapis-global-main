import { NextResponse } from 'next/server'
import { adminGate, failureResponse, parseJson } from '@/lib/crafttrack/samples/route-helpers'
import { addSampleItem } from '@/lib/crafttrack/samples/sample-records'
import { sampleItemSchema } from '@/lib/crafttrack/validation/sample'

export const runtime = 'nodejs'

export async function POST(request: Request, props: { params: Promise<{ sampleId: string }> }) {
  const gate = await adminGate()
  if (!gate.ok) return gate.response
  const { sampleId } = await props.params
  const parsed = await parseJson(request, sampleItemSchema)
  if (!parsed.ok) return parsed.response
  const result = await addSampleItem({ sampleOrderId: sampleId, item: parsed.data, actor: gate.actor })
  return result.ok ? NextResponse.json({ ok: true, itemId: result.itemId }, { status: 201 }) : failureResponse(result)
}
