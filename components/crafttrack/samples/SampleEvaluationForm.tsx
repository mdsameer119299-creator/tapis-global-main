'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'

/** The customer's one-time decision. Exactly two choices; rating and feedback are optional. There is deliberately no revision option. */
export default function SampleEvaluationForm({ sampleNumber, title, items }: { sampleNumber: string; title: string; items: string[] }) {
  const router = useRouter()
  const [decision, setDecision] = useState<'APPROVED' | 'NOT_APPROVED' | ''>('')
  const [rating, setRating] = useState<number | null>(null)
  const [feedback, setFeedback] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setError(null)
    if (!decision) return setError('Please choose Approved or Not approved.')
    setBusy(true)
    try {
      const res = await fetch(`/api/crafttrack/samples/${encodeURIComponent(sampleNumber)}/evaluation`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision, rating, feedback: feedback.trim() || null }),
      })
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string }
      if (!res.ok || !data.ok) { setError(data.error ?? 'Could not submit your decision.'); setBusy(false); return }
      router.refresh()
    } catch { setError('Could not submit your decision.'); setBusy(false) }
  }

  return (
    <form onSubmit={submit} className="bg-white border border-ivory-k rounded-sm p-5 grid gap-4" aria-labelledby="eval-title" noValidate>
      <div>
        <h2 id="eval-title" className="font-display text-lg text-ink">{title}</h2>
        <p className="text-sm text-ink-s mt-1">You are reviewing sample order <strong>{sampleNumber}</strong>: {items.join(', ')}. You can submit your decision once.</p>
      </div>
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
      <fieldset className="grid gap-2"><legend className="text-2xs uppercase tracking-wide text-ink-m mb-1">Your decision (required)</legend>
        {([['APPROVED', 'Approved'], ['NOT_APPROVED', 'Not approved']] as const).map(([v, label]) => (
          <label key={v} className="flex items-center gap-2 text-sm"><input type="radio" name="decision" value={v} checked={decision === v} onChange={() => setDecision(v)} /> {label}</label>
        ))}
      </fieldset>
      <fieldset><legend className="text-2xs uppercase tracking-wide text-ink-m mb-1">Rating (optional)</legend>
        <div className="flex gap-1">{[1, 2, 3, 4, 5].map((n) => (
          <button key={n} type="button" aria-pressed={rating === n} aria-label={`${n} star${n === 1 ? '' : 's'}`} onClick={() => setRating(rating === n ? null : n)} className={`h-11 w-11 rounded-sm border text-sm ${rating !== null && n <= rating ? 'bg-gold border-gold text-ink' : 'border-ivory-k text-ink-m'}`}>{n}</button>
        ))}</div>
      </fieldset>
      <label className="grid gap-1 text-sm"><span className="text-2xs uppercase tracking-wide text-ink-m">Feedback (optional)</span>
        <textarea rows={4} maxLength={2000} value={feedback} onChange={(e) => setFeedback(e.target.value)} className="border border-ivory-k rounded-sm px-3 py-2 text-sm" />
      </label>
      <button type="submit" disabled={busy} className="self-start bg-ink text-gold-p rounded-sm px-5 py-2.5 text-sm disabled:opacity-60">{busy ? 'Submitting…' : 'Submit my decision'}</button>
    </form>
  )
}
