import Link from 'next/link'
import { notFound } from 'next/navigation'
import { requireSamplesEnabledOrNotFound } from '@/lib/crafttrack/samples/feature-flag'
import { getAdminSampleDetail } from '@/lib/crafttrack/samples/sample-admin'
import AdminSampleWorkspace from '@/components/crafttrack/samples/AdminSampleWorkspace'

export const dynamic = 'force-dynamic'

export default async function AdminSamplePage(props: { params: Promise<{ sampleId: string }> }) {
  requireSamplesEnabledOrNotFound()
  const { sampleId } = await props.params
  const sample = await getAdminSampleDetail(sampleId)
  if (!sample) notFound()
  return (
    <div>
      <p className="mb-4 text-sm"><Link href="/admin/crafttrack/samples" className="underline underline-offset-4 text-ink-s">← All samples</Link></p>
      {/* Dates become strings across the server/client boundary. */}
      <AdminSampleWorkspace sample={JSON.parse(JSON.stringify(sample))} />
    </div>
  )
}
