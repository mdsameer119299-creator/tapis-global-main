import { NextResponse, type NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { verifyPasswordOrBurn } from '@/lib/crafttrack/password'
import { signCustomerSession } from '@/lib/crafttrack/session'
import { setCustomerSessionCookie } from '@/lib/crafttrack/cookies'
import { customerLoginSchema } from '@/lib/crafttrack/validation/customer-auth'
import { resolveEmailMatch } from '@/lib/crafttrack/email-match'
import {
  guardCustomerLogin,
  getClientIp,
  normalizeEmail,
  emailFingerprint,
  rateLimitedResponse,
} from '@/lib/crafttrack/login-rate-limit'

export const runtime = 'nodejs'

export async function POST(request: NextRequest) {
  const parsed = customerLoginSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) {
    return NextResponse.json({ ok: false, error: 'Enter a valid email and password.' }, { status: 400 })
  }

  const { password } = parsed.data
  const email = normalizeEmail(parsed.data.email)

  // Customer-only counters (separate Redis namespace from admin login).
  const limit = await guardCustomerLogin(email, getClientIp(request))
  if (!limit.allowed) return rateLimitedResponse(limit.retryAfterSeconds)

  let rows
  try {
    // Case-insensitive, up to two rows; ambiguity fails closed (email-match.ts).
    rows = await prisma.customer.findMany({
      where: { email: { equals: email, mode: 'insensitive' } },
      take: 2,
    })
  } catch (err) {
    console.error('[crafttrack] customer login lookup failed', err)
    await limit.abort()
    return NextResponse.json({ ok: false, error: 'Something went wrong. Please try again.' }, { status: 500 })
  }

  const match = resolveEmailMatch(rows)
  if (match.kind === 'ambiguous') {
    console.error(
      `[crafttrack] customer login refused: ${match.count} customers match email fingerprint ${emailFingerprint(email)} ` +
        `case-insensitively. Resolve the duplicate (docs/CRAFTTRACK-SETUP.md → "Duplicate emails").`,
    )
  }
  const customer = match.kind === 'unique' ? match.row : null

  // No distinct branch for "account exists but has no password set" — that
  // would leak account existence and invite an attacker to specifically
  // target that customer's order-lookup path instead. Same generic
  // message for every failure mode: wrong email, wrong password, no
  // password ever set up, or ambiguous email. A full bcrypt comparison always
  // runs (dummy hash when there is nothing to check) so timing doesn't leak either.
  const valid = await verifyPasswordOrBurn(password, customer?.passwordHash)

  if (!customer || !valid) {
    return NextResponse.json({ ok: false, error: 'Incorrect email or password.' }, { status: 401 })
  }

  // Counters are cleared LAST, once the session exists (see admin login).
  let response: NextResponse
  try {
    const token = await signCustomerSession({ type: 'customer', scope: 'account', customerId: customer.id })
    response = NextResponse.json({ ok: true })
    setCustomerSessionCookie(response, token)
  } catch (err) {
    console.error('[crafttrack] customer session creation failed', err)
    await limit.abort()
    return NextResponse.json({ ok: false, error: 'Something went wrong. Please try again.' }, { status: 500 })
  }

  await limit.succeed()
  return response
}
