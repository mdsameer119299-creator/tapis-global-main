import { NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireCustomerSession } from '@/lib/crafttrack/require-customer-session'
import { hashPassword, verifyPassword } from '@/lib/crafttrack/password'
import { setPasswordSchema } from '@/lib/crafttrack/validation/customer-password'
import { guardCustomerPassword, rateLimitedResponse, type AllowedGuard } from '@/lib/crafttrack/login-rate-limit'

export const runtime = 'nodejs'

// Reachable only from inside an authenticated session — proving order+email
// ownership (order scope) or already being logged in (account scope) is
// the entire authorization model. Cannot be used to create arbitrary
// accounts or brute-force passwordHash for a customer who's never proven
// ownership of anything.
export async function POST(request: Request) {
  const auth = await requireCustomerSession()
  if (!auth.ok) return auth.response

  const parsed = setPasswordSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) {
    return NextResponse.json({ ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid request.' }, { status: 400 })
  }

  const { customerId } = auth.session

  let customer
  try {
    customer = await prisma.customer.findUniqueOrThrow({ where: { id: customerId } })
  } catch (err) {
    console.error('[crafttrack] password-set lookup failed', err)
    return NextResponse.json({ ok: false, error: 'Something went wrong. Please try again.' }, { status: 500 })
  }

  // A password is already set — this is a change, not first-time setup.
  // Require and verify the current password so a stolen/left-open session
  // can't silently take over the login credential permanently.
  let limit: AllowedGuard | null = null
  if (customer.passwordHash) {
    const guard = await guardCustomerPassword(customerId)
    if (!guard.allowed) return rateLimitedResponse(guard.retryAfterSeconds)
    limit = guard

    const currentValid = parsed.data.currentPassword
      ? await verifyPassword(parsed.data.currentPassword, customer.passwordHash)
      : false

    if (!currentValid) {
      return NextResponse.json({ ok: false, error: 'Current password is incorrect.' }, { status: 401 })
    }

  }

  // The change only counts as a success once it is actually stored: counters
  // are cleared AFTER the update, and an infrastructure failure refunds the
  // attempt instead of resetting anything.
  try {
    const passwordHash = await hashPassword(parsed.data.password)
    await prisma.customer.update({ where: { id: customerId }, data: { passwordHash } })
  } catch (err) {
    console.error('[crafttrack] password update failed', err)
    await limit?.abort()
    return NextResponse.json({ ok: false, error: 'Something went wrong. Please try again.' }, { status: 500 })
  }

  await limit?.succeed()
  return NextResponse.json({ ok: true })
}
