import { NextResponse } from 'next/server'
import { adminGate, parseJson } from '@/lib/crafttrack/samples/route-helpers'
import { createSampleOrder } from '@/lib/crafttrack/samples/sample-creation'
import { listAdminSamples } from '@/lib/crafttrack/samples/sample-admin'
import { createSampleSchema } from '@/lib/crafttrack/validation/sample'

export const runtime = 'nodejs'

export async function GET() {
  const gate = await adminGate()
  if (!gate.ok) return gate.response
  return NextResponse.json({ ok: true, samples: await listAdminSamples() })
}

/** Creates the sample order, its items and stage rows in one transaction. Sends NO email. */
export async function POST(request: Request) {
  const gate = await adminGate()
  if (!gate.ok) return gate.response
  const parsed = await parseJson(request, createSampleSchema)
  if (!parsed.ok) return parsed.response
  const { sample, items } = await createSampleOrder({ ...parsed.data, actor: gate.actor })
  // `items` are the new item ids in the order they were submitted (used to attach optional photographs).
  return NextResponse.json({ ok: true, sample: { id: sample.id, sampleNumber: sample.sampleNumber }, items }, { status: 201 })
}
