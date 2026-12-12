import { requireSamplesEnabledOrNotFound } from '@/lib/crafttrack/samples/feature-flag'
import NewSampleForm from '@/components/crafttrack/samples/NewSampleForm'

export const dynamic = 'force-dynamic'

export default function NewSamplePage() {
  requireSamplesEnabledOrNotFound()
  return (
    <div className="max-w-2xl">
      <h1 className="font-display text-2xl text-ink mb-6">New sample order</h1>
      <NewSampleForm />
    </div>
  )
}
