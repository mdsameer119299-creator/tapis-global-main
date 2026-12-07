'use client'

import { useState } from 'react'
import Link from 'next/link'
import AdminTextField from '@/components/crafttrack/admin/AdminTextField'

export default function CraftTrackResetPasswordPage() {
  const [token, setToken] = useState('')
  useState(() => {
    if (typeof window !== 'undefined') setToken(new URLSearchParams(window.location.search).get('token') || '')
  })
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    setError(null); setMessage(null)
    if (password !== confirm) { setError('Passwords do not match.'); return }
    if (password.length <  12) { setError('Use at least 12 characters.'); return }
    setBusy(true)
    try {
      const response = await fetch('/api/admin/crafttrack/password-reset/confirm', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, password }),
      })
      const data = await response.json()
      if (!response.ok || !data.ok) setError(data.error || 'Unable to reset password.')
      else setMessage(data.message)
    } catch {
      setError('Unable to reset password. Please try again.')
    } finally { setBusy(false) }
  }

  return <main className="min-h-screen bg-ivory font-body flex items-center justify-center px-6">
    <section className="w-full max-w-sm">
      <h1 className="font-display text-3xl text-ink text-center mb-3">Set new password</h1>
      <p className="text-sm text-ink/70 text-center mb-8">Choose a password with at least 12 characters.</p>
      {!token && <p role="alert" className="text-sm text-red-600 text-center">Reset token is missing. Request a new link.</p>}
      <form onSubmit={submit} className="flex flex-col gap-5">
        {message && <p role="status" className="text-sm text-green-700">{message}</p>}
        {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
        <AdminTextField label="New password" name="password" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        <AdminTextField label="Confirm password" name="confirm-password" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} required />
        <button type="submit" disabled={busy || !token || !!message} className="w-full bg-ink text-gold-p rounded-sm py-3 text-sm disabled:opacity-60">{busy ? 'Updating…' : 'Update password'}</button>
      </form>
      <p className="text-center text-sm mt-6"><Link className="text-ink underline" href="/admin/crafttrack/login">Back to sign in</Link></p>
    </section>
  </main>
}
