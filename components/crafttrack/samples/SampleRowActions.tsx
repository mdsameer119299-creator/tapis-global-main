'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useState } from 'react'

export default function SampleRowActions({ sampleId, sampleNumber }: { sampleId: string; sampleNumber: string }) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function remove() {
    const confirmed = window.confirm(
      `Delete sample ${sampleNumber}? This permanently removes this sample record and its internal history. Samples with dispatches, a submitted customer decision, or customer-published updates cannot be deleted.`,
    )
    if (!confirmed) return
    setBusy(true)
    setError(null)
    try {
      const response = await fetch(`/api/admin/crafttrack/samples/${sampleId}`, { method: 'DELETE' })
      const data = await response.json().catch(() => ({}))
      if (!response.ok || data.ok === false) {
        setError(data.error ?? 'Could not delete this sample.')
        return
      }
      router.refresh()
    } catch {
      setError('Could not delete this sample. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col items-start gap-1">
      <div className="flex items-center gap-3 whitespace-nowrap">
        <Link className="underline underline-offset-4 text-ink-s" href={`/admin/crafttrack/samples/${sampleId}`}>Edit</Link>
        <button type="button" onClick={remove} disabled={busy} className="text-red-700 underline underline-offset-4 disabled:opacity-50">
          {busy ? 'Deleting…' : 'Delete'}
        </button>
      </div>
      {error && <p role="alert" className="max-w-48 text-xs text-red-700">{error}</p>}
    </div>
  )
}
