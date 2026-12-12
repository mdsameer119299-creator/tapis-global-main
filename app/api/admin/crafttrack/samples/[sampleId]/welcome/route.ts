import { NextResponse } from 'next/server'
import { adminGate } from '@/lib/crafttrack/samples/route-helpers'
import { notifySampleWelcome } from '@/lib/crafttrack/samples/sample-notifications'

export const runtime = 'nodejs'

/** Admin-only manual send/resend for an existing sample's first-time customer welcome. */
export async function POST(_request: Request, props: { params: Promise<{ sampleId: string }> }) {
  const gate = await adminGate()
  if (!gate.ok) return gate.response
  const { sampleId } = await props.params
  const email = await notifySampleWelcome({ sampleOrderId: sampleId, resend: true })
  if (email === 'SENT') return NextResponse.json({ ok: true, email })
  if (email === 'SKIPPED') return NextResponse.json({ ok: false, email, error: 'The customer may already have a password, or the email was not eligible for setup. Check the customer account status.' }, { status: 409 })
  return NextResponse.json({ ok: false, email, error: 'The welcome email could not be sent. Check the email notification log.' }, { status: 502 })
}
