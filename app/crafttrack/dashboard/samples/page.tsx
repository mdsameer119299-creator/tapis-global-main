import Link from 'next/link'
import { accessUrlWithNext } from '@/lib/crafttrack/safe-next'
import { redirect } from 'next/navigation'
import { requireCustomerSessionOrRedirect } from '@/lib/crafttrack/require-customer-session'
import { requireSamplesEnabledOrNotFound } from '@/lib/crafttrack/samples/feature-flag'
import { listCustomerSamples } from '@/lib/crafttrack/samples/sample-view'

export const dynamic = 'force-dynamic'

export default async function CustomerSamplesPage() {
  requireSamplesEnabledOrNotFound()
  const session = await requireCustomerSessionOrRedirect()
  // Order-lookup sessions are scoped to one bulk order: samples need a full (password) login.
  if (session.scope !== 'account') redirect(accessUrlWithNext('/crafttrack/dashboard/samples'))
  const samples = await listCustomerSamples(session.customerId)
  return (
    <div className="px-6 py-14">
      <div className="max-w-3xl mx-auto">
        <h1 className="font-display text-2xl text-ink mb-8">Your samples</h1>
        {samples.length === 0 ? (
          <p className="text-sm text-ink-m">No samples yet.</p>
        ) : (
          <ul className="grid gap-4">
            {samples.map((s) => (
              <li key={s.sampleNumber}>
                <Link href={`/crafttrack/dashboard/samples/${s.sampleNumber}`} aria-label={`View progress for sample ${s.sampleNumber}`} className="group block bg-white border border-ivory-k rounded-sm p-5 transition-colors hover:border-gold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold/50">
                  <p className="text-ink">{s.sampleNumber}</p>
                  <p className="text-2xs text-ink-m">{s.workflowLabel} · {s.itemCount} item{s.itemCount === 1 ? '' : 's'} · {s.stageLabel}</p>
                  {s.awaitingYourReview && <p className="text-2xs text-gold-d mt-1">Waiting for your review</p>}
                  {s.closed && <p className="text-2xs text-ink-m mt-1">{s.outcome === 'APPROVED' ? 'You approved this sample' : 'You did not approve this sample'}</p>}
                  <span className="mt-3 inline-flex min-h-10 items-center gap-2 rounded-sm bg-ink px-4 text-xs font-medium text-gold-p group-hover:bg-gold group-hover:text-ink">View sample progress <span aria-hidden="true">→</span></span>
                  <p className="mt-2 text-2xs text-ink-m">Select this sample to see its stages, photos and dispatch updates.</p>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
