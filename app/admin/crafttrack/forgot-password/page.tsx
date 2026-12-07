'use client'

import { useState } from 'react'
import Link from 'next/link'
import AdminTextField from '@/components/crafttrack/admin/AdminTextField'

export default function CraftTrackForgotPasswordPage() {
  const [email, setEmail] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    setBusy(true); setMessage(null); setError(null)
    try {
      const response = await fetch('/api/admin/crafttrack/password-reset/request', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      })
      const data = await response.json()
      if (!response.ok || !data.ok) setError(data.error || 'Please try again.')
      else setMessage(data.message)
    } catch {
      setError('Unable to submit the request. Please try again.')
    } finally { setBusy(false) }
  }

  return <main className="min-h-screen bg-ivory font-body flex items-center justify-center px-6">
    <section className="w-full max-w-sm">
      <h1 className="font-display text-3xl text-ink text-center mb-3">Forgot password</h1>
      <p className="text-sm text-ink/70 text-center mb-8">Enter your admin email and we’ll send a reset link if an account exists.</p>
      <form onSubmit={submit} className="flex flex-col gap-5">
        {message && <p role="status" className="text-sm text-green-700">{message}</p>}
        {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
        <AdminTextField label="Admin email" name="email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
        <button type="submit" disabled={busy} className="w-full bg-ink text-gold-p rounded-sm py-3 text-sm disabled:opacity-60">{busy ? 'Sending…' : 'Send reset link'}</button>
      </form>
      <p className="text-center text-sm mt-6"><Link className="text-ink underline" href="/admin/crafttrack/login">Back to sign in</Link></p>
    </section>
  </main>
}
