import { NextResponse } from 'next/server'
import { requireAdminSession } from '@/lib/crafttrack/require-admin-session'
import { retryNotification } from '@/lib/crafttrack/retry-notification'

export const runtime = 'nodejs'

// Bodyless POST — the notificationId route param is the only input.
// Stage-published retries append a new attempt row; idempotent welcome,
// order-summary and production-update retries reuse their reserved row. In every
// case ownership of the failed notification is claimed atomically first (see
// retryNotification), so simultaneous retries can never send two emails.
export async function POST(_request: Request, props: { params: Promise<{ notificationId: string }> }) {
  const params = await props.params
  const auth = await requireAdminSession()
  if (!auth.ok) return auth.response

  const result = await retryNotification(params.notificationId)
  return NextResponse.json(result.body, { status: result.status })
}
