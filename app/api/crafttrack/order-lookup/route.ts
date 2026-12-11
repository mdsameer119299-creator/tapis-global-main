import { NextResponse, type NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { signCustomerSession } from '@/lib/crafttrack/session'
import { setCustomerSessionCookie } from '@/lib/crafttrack/cookies'
import { orderLookupSchema } from '@/lib/crafttrack/validation/customer-auth'
import {
  guardOrderLookup,
  getClientIp,
  rateLimitedResponse,
} from '@/lib/crafttrack/login-rate-limit'

export const runtime = 'nodejs'

export async function POST(request: NextRequest) {
  const parsed = orderLookupSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) {
    return NextResponse.json({ ok: false, error: 'Enter your order number and the email address on the order.' }, { status: 400 })
  }

  const { orderNumber, email } = parsed.data

  // Keyed by the pair, not email alone — rate-limiting by email alone
  // would let an attacker freely enumerate order numbers against one
  // known email. Also keyed by IP as a second, independent gate.
  // Own Redis namespace — never shares counters with admin or customer login.
  const limit = await guardOrderLookup(orderNumber, email, getClientIp(request))
  if (!limit.allowed) return rateLimitedResponse(limit.retryAfterSeconds)

  let order
  try {
    order = await prisma.order.findUnique({
      where: { orderNumber },
      include: { customer: true },
    })
  } catch (err) {
    console.error('[crafttrack] order lookup failed', err)
    await limit.abort()
    return NextResponse.json({ ok: false, error: 'Something went wrong. Please try again.' }, { status: 500 })
  }

  if (!order || order.customer.email.toLowerCase() !== email.toLowerCase()) {
    // Deliberately identical whether the order doesn't exist or the email
    // doesn't match it — never reveal which.
    return NextResponse.json({ ok: false, error: 'We couldn’t find an order matching those details.' }, { status: 401 })
  }

  // Counters are cleared LAST, once the session exists: a failure to sign the
  // token or set the cookie must never wipe brute-force state.
  let response: NextResponse
  try {
    const token = await signCustomerSession({ type: 'customer', scope: 'order', customerId: order.customerId, orderId: order.id })
    response = NextResponse.json({ ok: true, orderNumber: order.orderNumber })
    setCustomerSessionCookie(response, token)
  } catch (err) {
    console.error('[crafttrack] order session creation failed', err)
    await limit.abort()
    return NextResponse.json({ ok: false, error: 'Something went wrong. Please try again.' }, { status: 500 })
  }

  await limit.succeed()
  return response
}
