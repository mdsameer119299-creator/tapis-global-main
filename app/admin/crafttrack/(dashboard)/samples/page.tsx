import Link from 'next/link'
import SampleRowActions from '@/components/crafttrack/samples/SampleRowActions'
import { requireSamplesEnabledOrNotFound } from '@/lib/crafttrack/samples/feature-flag'
import { listAdminSamples } from '@/lib/crafttrack/samples/sample-admin'
import { SAMPLE_WORKFLOW_LABELS, sampleStageLabel, type SampleStageName, type SampleWorkflowName } from '@/lib/crafttrack/samples/constants'

export const dynamic = 'force-dynamic'

export default async function AdminSamplesPage() {
  requireSamplesEnabledOrNotFound()
  const samples = await listAdminSamples()
  return (
    <div>
      <div className="flex items-center justify-between mb-6">
        <h1 className="font-display text-2xl text-ink">Samples</h1>
        <Link href="/admin/crafttrack/samples/new" className="bg-ink text-gold-p rounded-sm px-4 py-2 text-sm focus-visible:ring-2 focus-visible:ring-gold/50">+ New sample order</Link>
      </div>
      {samples.length === 0 ? (
        <p className="text-sm text-ink-m">No sample orders yet.</p>
      ) : (
        <div className="overflow-x-auto bg-white border border-ivory-k rounded-sm">
          <table className="w-full text-sm">
            <thead className="text-left text-2xs uppercase tracking-wide text-ink-m">
              <tr><th className="p-3">Sample no.</th><th className="p-3">Customer</th><th className="p-3">Workflow</th><th className="p-3">Stage</th><th className="p-3">Sent</th><th className="p-3">Outcome</th><th className="p-3">Actions</th></tr>
            </thead>
            <tbody>
              {samples.map((s) => {
                const requested = s.items.reduce((n: number, i: { quantityRequested: number }) => n + i.quantityRequested, 0)
                const sent = s.items.reduce((n: number, i: { quantityDispatched: number }) => n + i.quantityDispatched, 0)
                return (
                  <tr key={s.id} className="border-t border-ivory-k">
                    <td className="p-3"><Link className="underline underline-offset-4" href={`/admin/crafttrack/samples/${s.id}`}>{s.sampleNumber}</Link></td>
                    <td className="p-3">{s.customer.name}</td>
                    <td className="p-3">{SAMPLE_WORKFLOW_LABELS[s.workflow as SampleWorkflowName]}</td>
                    <td className="p-3">{sampleStageLabel(s.workflow, s.currentStage as SampleStageName)}</td>
                    <td className="p-3">{sent} / {requested}</td>
                    <td className="p-3">{s.outcome === 'APPROVED' ? 'Approved' : s.outcome === 'NOT_APPROVED' ? 'Not approved' : s.evaluationRequestedAt ? 'Awaiting customer' : '—'}</td>
                    <td className="p-3"><SampleRowActions sampleId={s.id} sampleNumber={s.sampleNumber} /></td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
