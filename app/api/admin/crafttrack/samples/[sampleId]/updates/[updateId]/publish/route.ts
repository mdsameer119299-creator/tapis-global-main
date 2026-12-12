import { NextResponse } from 'next/server'
import { adminGate, failureResponse } from '@/lib/crafttrack/samples/route-helpers'
import { publishSampleUpdate } from '@/lib/crafttrack/samples/sample-records'
import { notifySampleUpdatePublished } from '@/lib/crafttrack/samples/sample-notifications'

export const runtime = 'nodejs'

/** Publishes the update and its photos, then emails the customer once (idempotent). */
export async function POST(_r: Request, props: { params: Promise<{ sampleId: string; updateId: string }> }) {
  const gate = await adminGate()
  if (!gate.ok) return gate.response
  const { sampleId, updateId } = await props.params
  const result = await publishSampleUpdate({ sampleOrderId: sampleId, updateId, actor: gate.actor })
  if (!result.ok) return failureResponse(result)
  const email = await notifySampleUpdatePublished({ sampleOrderId: sampleId, updateId })
  return NextResponse.json({ ok: true, email })
}
