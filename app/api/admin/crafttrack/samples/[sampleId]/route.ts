import { NextResponse } from 'next/server'
import { adminGate } from '@/lib/crafttrack/samples/route-helpers'
import { getAdminSampleDetail } from '@/lib/crafttrack/samples/sample-admin'

export const runtime = 'nodejs'

export async function GET(_r: Request, props: { params: Promise<{ sampleId: string }> }) {
  const gate = await adminGate()
  if (!gate.ok) return gate.response
  const { sampleId } = await props.params
  const sample = await getAdminSampleDetail(sampleId)
  if (!sample) return NextResponse.json({ ok: false, error: 'Sample not found.' }, { status: 404 })
  return NextResponse.json({ ok: true, sample })
}
