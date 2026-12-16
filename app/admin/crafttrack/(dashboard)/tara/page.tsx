import { prisma } from '@/lib/prisma'

export const dynamic = 'force-dynamic'

function countBy<T>(items: T[], getKey: (item: T) => string | null | undefined) {
  const counts = new Map<string, number>()
  for (const item of items) {
    const key = getKey(item)
    if (key) counts.set(key, (counts.get(key) || 0) + 1)
  }
  const result: [string, number][] = []
  counts.forEach((count, key) => result.push([key, count]))
  return result.sort((a, b) => b[1] - a[1]).slice(0, 8)
}

function Metric({ label, value, note }: { label: string; value: number; note: string }) {
  return <div className="rounded-lg border border-ivory-k bg-white p-5"><p className="text-xs uppercase tracking-wider text-ink-m">{label}</p><p className="mt-2 font-display text-3xl text-ink">{value.toLocaleString('en-IN')}</p><p className="mt-1 text-xs text-ink-m">{note}</p></div>
}

export default async function TaraLeadIntelligencePage() {
  const [visitorCount, conversationCount, leadCount, hotLeadCount, quotationRequestCount, sampleRequestCount, leads, visitors, events] = await Promise.all([
    prisma.taraVisitor.count(),
    prisma.taraEvent.count({ where: { type: 'conversation_started' } }),
    prisma.taraLead.count(),
    prisma.taraLead.count({ where: { leadTemperature: 'hot' } }),
    prisma.taraLead.count({ where: { OR: [{ question: { contains: 'price', mode: 'insensitive' } }, { question: { contains: 'pricing', mode: 'insensitive' } }, { question: { contains: 'quote', mode: 'insensitive' } }, { question: { contains: 'moq', mode: 'insensitive' } }, { inquiryType: { contains: 'quote', mode: 'insensitive' } }] } }),
    prisma.taraLead.count({ where: { OR: [{ sampleRequirement: { not: null } }, { question: { contains: 'sample', mode: 'insensitive' } }] } }),
    prisma.taraLead.findMany({ orderBy: { createdAt: 'desc' }, take: 60, include: { visitor: { select: { country: true, city: true, region: true } } } }),
    prisma.taraVisitor.findMany({ orderBy: { lastSeenAt: 'desc' }, take: 500, select: { country: true, city: true, region: true, lastSeenAt: true, _count: { select: { events: true, leads: true } } } }),
    prisma.taraEvent.groupBy({ by: ['type'], _count: { _all: true } }),
  ])

  const countries = countBy(visitors, (v) => v.country)
  const buyerTypes = countBy(leads, (lead) => lead.buyerType)
  const products = countBy(leads, (lead) => lead.product)
  const eventCounts = events.map((event) => [event.type, event._count._all] as [string, number]).sort((a, b) => b[1] - a[1])
  const recentVisitors = visitors.slice(0, 12)
  const completedHandoffCount = leadCount

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs uppercase tracking-[0.2em] text-gold">TAPIS GLOBAL · SALES INTELLIGENCE</p>
          <h1 className="mt-2 font-display text-3xl text-ink">TARA Lead Intelligence</h1>
          <p className="mt-2 max-w-2xl text-sm text-ink-m">See who is engaging with TARA, what they are sourcing and which enquiries need a sales follow-up.</p>
        </div>
        <span className="rounded-full border border-ivory-k bg-white px-3 py-2 text-xs text-ink-m">Live database records · refresh page for latest</span>
      </div>

      <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        <Metric label="Consented visitor sessions" value={visitorCount} note="Not a unique-person count; excludes analytics opt-outs" />
        <Metric label="Conversations started" value={conversationCount} note="First messages from consented sessions" />
        <Metric label="Captured sales leads" value={leadCount} note="Enquiries saved to the database" />
        <Metric label="Hot leads" value={hotLeadCount} note="Server-scored high-intent enquiries" />
        <Metric label="Pricing / MOQ requests" value={quotationRequestCount} note="Buyers asking for commercial details" />
        <Metric label="Sample requests" value={sampleRequestCount} note="Sample interest captured in enquiries" />
        <Metric label="Completed handoffs" value={completedHandoffCount} note="Leads saved successfully for sales follow-up" />
      </section>

      <section className="grid gap-5 lg:grid-cols-3">
        <div className="rounded-lg border border-ivory-k bg-white p-5">
          <h2 className="font-display text-lg text-ink">Visitor countries</h2>
          <p className="mb-4 mt-1 text-xs text-ink-m">Approximate location from hosting network headers · recent sessions.</p>
          {countries.length ? countries.map(([name, count]) => <div key={name} className="mb-3"><div className="mb-1 flex justify-between text-sm"><span>{name}</span><span className="text-ink-m">{count}</span></div><div className="h-1.5 overflow-hidden rounded bg-ivory"><div className="h-full rounded bg-gold" style={{ width: Math.max(4, count / Math.max(1, countries[0][1]) * 100) + '%' }} /></div></div>) : <p className="text-sm text-ink-m">No visitor location data yet.</p>}
        </div>
        <div className="rounded-lg border border-ivory-k bg-white p-5">
          <h2 className="font-display text-lg text-ink">Recent buyer types</h2>
          <p className="mb-4 mt-1 text-xs text-ink-m">Based on submitted enquiries.</p>
          {buyerTypes.length ? buyerTypes.map(([name, count]) => <div key={name} className="flex justify-between border-b border-ivory-k py-2 text-sm"><span>{name}</span><span className="text-ink-m">{count}</span></div>) : <p className="text-sm text-ink-m">Buyer types will appear as leads arrive.</p>}
        </div>
        <div className="rounded-lg border border-ivory-k bg-white p-5">
          <h2 className="font-display text-lg text-ink">Recent product interests</h2>
          <p className="mb-4 mt-1 text-xs text-ink-m">Products recorded on buyer enquiries.</p>
          {products.length ? products.map(([name, count]) => <div key={name} className="flex justify-between border-b border-ivory-k py-2 text-sm"><span>{name}</span><span className="text-ink-m">{count}</span></div>) : <p className="text-sm text-ink-m">Product interests will appear as leads arrive.</p>}
        </div>
      </section>

      <section className="grid gap-5 lg:grid-cols-2">
        <div className="rounded-lg border border-ivory-k bg-white p-5">
          <h2 className="font-display text-lg text-ink">TARA activity funnel</h2>
          <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3">
            {eventCounts.map(([name, count]) => <div key={name} className="rounded bg-ivory p-3"><p className="text-lg font-semibold text-ink">{count}</p><p className="mt-1 break-words text-xs text-ink-m">{name.replaceAll('_', ' ')}</p></div>)}
          </div>
          <p className="mt-4 text-xs text-ink-m">Activity totals include only visitors who accepted analytics consent; counts are not unique people and do not include a transcript of anonymous chats.</p>
        </div>
        <div className="rounded-lg border border-ivory-k bg-white p-5">
          <h2 className="font-display text-lg text-ink">Recent visitors</h2>
          <div className="mt-3 divide-y divide-ivory-k">
            {recentVisitors.length ? recentVisitors.map((visitor, index) => <div key={visitor.lastSeenAt.toISOString() + '-' + index} className="flex items-center justify-between gap-3 py-3 text-sm"><div><p className="text-ink">{[visitor.city, visitor.region, visitor.country].filter(Boolean).join(', ') || 'Location unavailable'}</p><p className="text-xs text-ink-m">{visitor._count.events} activities · {visitor._count.leads} leads</p></div><time className="shrink-0 text-xs text-ink-m">{visitor.lastSeenAt.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}</time></div>) : <p className="text-sm text-ink-m">No visitor sessions recorded yet.</p>}
          </div>
        </div>
      </section>

      <section className="rounded-lg border border-ivory-k bg-white">
        <div className="border-b border-ivory-k p-5">
          <h2 className="font-display text-xl text-ink">Recent TARA enquiries</h2>
          <p className="mt-1 text-xs text-ink-m">Buyer details and recent chat context are stored only after the buyer submits the consent form.</p>
        </div>
        {leads.length ? <div className="overflow-x-auto"><table className="w-full min-w-[900px] text-left text-sm"><thead className="bg-ivory text-xs uppercase tracking-wide text-ink-m"><tr><th className="px-4 py-3">Buyer</th><th className="px-4 py-3">Requirement</th><th className="px-4 py-3">Location</th><th className="px-4 py-3">Intent / score</th><th className="px-4 py-3">Received</th></tr></thead><tbody className="divide-y divide-ivory-k">{leads.map((lead) => <tr key={lead.id} className="align-top"><td className="px-4 py-4"><p className="font-semibold text-ink">{lead.name}</p><a className="text-xs text-ink-m underline" href={'mailto:' + lead.email}>{lead.email}</a><p className="text-xs text-ink-m">{lead.mobile}</p>{lead.company && <p className="mt-1 text-xs text-ink-m">{lead.company}</p>}</td><td className="px-4 py-4"><p className="font-medium text-ink">{lead.product || 'Product not specified'}</p><p className="text-xs text-ink-m">{[lead.dimensions, lead.quantity && 'Qty: ' + lead.quantity].filter(Boolean).join(' · ')}</p><p className="mt-1 max-w-xs text-xs text-ink-m">{lead.question || lead.inquiryType || 'General enquiry'}</p><details className="mt-2 max-w-sm"><summary className="cursor-pointer text-xs text-gold">View chat context</summary><pre className="mt-2 whitespace-pre-wrap rounded bg-ivory p-2 text-xs text-ink">{lead.conversationSummary || 'No chat context saved.'}</pre></details></td><td className="px-4 py-4 text-xs text-ink-m">{[lead.location || lead.visitor?.city, lead.country || lead.visitor?.country, lead.destination && 'Ship to: ' + lead.destination].filter(Boolean).join(', ') || '—'}<p className="mt-1">{lead.buyerType || 'Buyer type not specified'}</p></td><td className="px-4 py-4"><span className="rounded-full bg-ivory px-2 py-1 text-xs font-semibold text-ink">{lead.leadTemperature || 'nurture'}</span><p className="mt-2 text-xs text-ink-m">Score: {lead.leadScore}</p><p className="mt-1 text-xs text-ink-m">Status: {lead.status.toLowerCase()}</p></td><td className="px-4 py-4 text-xs text-ink-m">{lead.createdAt.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}</td></tr>)}</tbody></table></div> : <div className="p-8 text-center text-sm text-ink-m">No TARA leads yet. Submitted enquiries will appear here.</div>}
      </section>
      <p className="text-xs text-ink-m">Visitor city/country is approximate and may be unavailable. This dashboard does not collect IP addresses or anonymous chat transcripts. Email opens are not tracked here.</p>
    </div>
  )
}
