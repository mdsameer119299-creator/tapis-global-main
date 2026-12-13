import Link from 'next/link'
import { accessUrlWithNext } from '@/lib/crafttrack/safe-next'
import { notFound, redirect } from 'next/navigation'
import { requireCustomerSessionOrRedirect } from '@/lib/crafttrack/require-customer-session'
import { requireSamplesEnabledOrNotFound } from '@/lib/crafttrack/samples/feature-flag'
import { getCustomerSampleView } from '@/lib/crafttrack/samples/sample-view'
import SampleEvaluationForm from '@/components/crafttrack/samples/SampleEvaluationForm'
import { prisma } from '@/lib/prisma'

export const dynamic = 'force-dynamic'

const fmt = (d: Date | null) => (d ? new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : null)

export default async function CustomerSamplePage(props: { params: Promise<{ sampleNumber: string }> }) {
  requireSamplesEnabledOrNotFound()
  const session = await requireCustomerSessionOrRedirect()
  const { sampleNumber } = await props.params
  // Order-number sessions never see samples; send them to the account login, which brings them back here.
  if (session.scope !== 'account') redirect(accessUrlWithNext(`/crafttrack/dashboard/samples/${encodeURIComponent(sampleNumber)}`))
  const sample = await getCustomerSampleView({ customerId: session.customerId, sampleNumber })
  if (!sample) notFound()

  // Record the first authenticated visit only. Repeated refreshes/navigation must not
  // flood the activity timeline with duplicate page-view events.
  const sampleRecord = await prisma.sampleOrder.findUniqueOrThrow({
    where: { sampleNumber },
    select: { id: true },
  })
  const actor = `customer:${session.customerId}`
  const priorView = await prisma.sampleEvent.findFirst({
    where: { sampleOrderId: sampleRecord.id, type: 'CUSTOMER_TRACKING_VIEWED', actor },
    select: { id: true },
  })
  if (!priorView) {
    await prisma.sampleEvent.create({
      data: {
        sampleOrderId: sampleRecord.id,
        type: 'CUSTOMER_TRACKING_VIEWED',
        summary: `Customer first viewed sample progress at stage ${sample.currentStageLabel}.`,
        actor,
      },
    })
  }

  return (
    <div className="px-6 py-14">
      <div className="max-w-3xl mx-auto">
        <p className="mb-2 text-sm"><Link href="/crafttrack/dashboard/samples" className="underline underline-offset-4 text-ink-s inline-flex min-h-[44px] items-center">← Your samples</Link></p>
        <h1 className="font-display text-2xl text-ink">{sample.sampleNumber}</h1>
        <p className="text-sm text-ink-m mb-3">{sample.workflowLabel}{sample.customerReference ? ` · Ref ${sample.customerReference}` : ''}</p>
        <p className="mb-6 rounded-sm border border-ivory-k bg-white p-4 text-sm text-ink-s">Your sample progress is shown below. You do not need to click individual stages — this page updates when our team records progress. Check here for the latest photos, updates and dispatch details.</p>

        <ol className="grid gap-3 mb-10" aria-label="Sample progress">
          {sample.stages.map((s, i) => (
            <li key={s.key} className={`flex gap-3 items-start ${s.status === 'PENDING' ? 'opacity-60' : ''}`}>
              <span className={`mt-0.5 h-6 w-6 shrink-0 rounded-full text-2xs flex items-center justify-center ${s.status === 'COMPLETE' ? 'bg-ink text-gold-p' : s.status === 'IN_PROGRESS' ? 'bg-gold text-ink' : 'bg-ivory-d text-ink-m'}`}>{i + 1}</span>
              <span className="min-w-0 flex-1"><span className="text-sm text-ink">{s.label}</span><span className="ml-2 text-2xs font-medium text-ink-m">{s.status === 'COMPLETE' ? 'Completed' : s.status === 'IN_PROGRESS' ? 'In progress' : 'Upcoming'}</span><br /><span className="text-2xs text-ink-m">{s.description}{s.completedAt ? ` · ${fmt(s.completedAt)}` : ''}</span></span>
            </li>
          ))}
        </ol>

        <h2 className="font-display text-lg text-ink mb-3">Your samples</h2>
        <ul className="grid gap-4 mb-10">
          {sample.items.map((it) => (
            <li key={it.id} className="bg-white border border-ivory-k rounded-sm p-4">
              <div className="flex justify-between gap-3"><p className="text-sm text-ink">{it.name} <span className="text-2xs text-ink-m">· {it.typeLabel}</span></p><p className="text-2xs text-ink-m">{it.progressText}</p></div>
              {it.description && <p className="text-xs text-ink-s mt-1">{it.description}</p>}
              <p className="text-2xs text-ink-m mt-1">Requested {it.quantityRequested} · Dispatched {it.quantityDispatched} · Delivered {it.quantityDelivered} · Still to send {it.quantityRemaining}</p>
              {it.photos.length > 0 && (
                <div className="flex flex-wrap gap-3 mt-3">
                  {it.photos.map((p) => (
                    // eslint-disable-next-line @next/next/no-img-element -- private image streamed by an ownership-checked route
                    <img key={p.id} src={`/api/crafttrack/sample-media/${p.id}`} alt={p.caption ?? `Photograph of ${it.name}`} className="h-28 w-40 object-cover rounded-sm bg-ivory-d" />
                  ))}
                </div>
              )}
            </li>
          ))}
        </ul>

        {sample.updates.length > 0 && (
          <>
            <h2 className="font-display text-lg text-ink mb-3">Updates</h2>
            <ul className="grid gap-4 mb-10">
              {sample.updates.map((u) => (
                <li key={u.id} className="border-l-2 border-gold pl-4">
                  <p className="text-sm text-ink">{u.title}</p><p className="text-2xs text-ink-m">{u.stageLabel} · {fmt(u.publishedAt)}</p>
                  <p className="text-sm text-ink-s mt-1 whitespace-pre-wrap">{u.body}</p>
                  <div className="flex flex-wrap gap-3 mt-2">{u.photos.map((p) => (
                    // eslint-disable-next-line @next/next/no-img-element -- private image streamed by an ownership-checked route
                    <img key={p.id} src={`/api/crafttrack/sample-media/${p.id}`} alt={p.caption ?? ''} className="h-28 w-40 object-cover rounded-sm bg-ivory-d" />
                  ))}</div>
                </li>
              ))}
            </ul>
          </>
        )}

        {sample.dispatches.length > 0 && (
          <>
            <h2 className="font-display text-lg text-ink mb-3">Dispatches</h2>
            <ul className="grid gap-4 mb-10">
              {sample.dispatches.map((d) => (
                <li key={d.reference} className="bg-white border border-ivory-k rounded-sm p-4 text-sm">
                  <div className="flex justify-between gap-3"><p className="text-ink">{d.reference}</p><p className="text-2xs text-ink-m">{d.deliveredAt ? `Delivered ${fmt(d.deliveredAt)}` : 'On its way'}</p></div>
                  <p className="text-ink-s mt-1">{d.items.map((l) => `${l.quantity} × ${l.name}`).join(', ')}</p>
                  <p className="text-ink-s mt-1">{d.courierName} · AWB {d.trackingNumber}</p>
                  <p className="text-2xs text-ink-m">Dispatched {fmt(d.dispatchedAt)}{d.expectedDeliveryAt ? ` · expected ${fmt(d.expectedDeliveryAt)}` : ''}</p>
                  {d.trackingUrl && <p className="mt-1"><a href={d.trackingUrl} target="_blank" rel="noopener noreferrer" className="underline underline-offset-4 inline-flex min-h-[44px] items-center">Track this parcel</a></p>}
                  {d.note && <p className="text-xs text-ink-s mt-1">{d.note}</p>}
                  {d.documents.length > 0 && <div className="flex flex-wrap gap-3 mt-3">{d.documents.map((doc) => (
                    <a key={doc.id} href={`/api/crafttrack/sample-media/${doc.id}`} target="_blank" rel="noopener noreferrer" className="text-xs underline underline-offset-4 inline-flex min-h-[44px] items-center">{doc.caption ?? 'Courier receipt'}</a>
                  ))}</div>}
                </li>
              ))}
            </ul>
          </>
        )}

        {sample.evaluation ? (
          <section className="bg-white border border-ivory-k rounded-sm p-5" aria-labelledby="done-h">
            <h2 id="done-h" className="font-display text-lg text-ink mb-2">Your {sample.reviewTitle.toLowerCase()}</h2>
            <p className="text-sm">You chose <strong>{sample.evaluation.decision === 'APPROVED' ? 'Approved' : 'Not approved'}</strong>{sample.evaluation.rating ? ` · ${sample.evaluation.rating}/5` : ''}. Thank you — this decision is final.</p>
            {sample.evaluation.feedback && <p className="text-sm text-ink-s mt-2 whitespace-pre-wrap">{sample.evaluation.feedback}</p>}
          </section>
        ) : sample.canReview ? (
          <SampleEvaluationForm sampleNumber={sample.sampleNumber} title={sample.reviewTitle} items={sample.items.map((i) => `${i.quantityRequested} × ${i.name}`)} />
        ) : null}
      </div>
    </div>
  )
}
