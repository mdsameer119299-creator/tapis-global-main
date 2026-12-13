'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useState } from 'react'

export default function ProductionOrderRowActions({ orderId, orderNumber }: { orderId: string; orderNumber: string }) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function remove() {
    const confirmed = window.confirm(
      `Delete production order ${orderNumber}? This permanently removes its internal order and journey records. Orders with customer-visible updates, sent notifications, messages, or attached media are protected.`,
    )
    if (!confirmed) return
    setBusy(true)
    setError(null)
    try {
      const response = await fetch(`/api/admin/crafttrack/orders/${orderId}`, { method: 'DELETE' })
      const data = await response.json().catch(() => ({}))
      if (!response.ok || data.ok === false) {
        setError(data.error ?? 'Could not delete this production order.')
        return
      }
      router.refresh()
    } catch {
      setError('Could not delete this production order. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col items-start gap-1">
      <div className="flex items-center gap-3 whitespace-nowrap">
        <Link className="underline underline-offset-4 text-ink-s" href={`/admin/crafttrack/orders/${orderId}`}>Edit</Link>
        <button type="button" onClick={remove} disabled={busy} className="text-red-700 underline underline-offset-4 disabled:opacity-50">
          {busy ? 'Deleting…' : 'Delete'}
        </button>
      </div>
      {error && <p role="alert" className="max-w-56 text-xs text-red-700">{error}</p>}
    </div>
  )
}
