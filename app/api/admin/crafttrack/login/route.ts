import { NextResponse, type NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { verifyPassword } from '@/lib/crafttrack/password'
import { signAdminSession } from '@/lib/crafttrack/session'
import { setAdminSessionCookie } from '@/lib/crafttrack/cookies'
import { loginSchema } from '@/lib/crafttrack/validation/auth'
import {
  guardAdminLogin,
  getClientIp,
  normalizeEmail,
  rateLimitedResponse,
} from '@/lib/crafttrack/login-rate-limit'

export const runtime = 'nodejs'

export async function POST(request: NextRequest) {
  const parsed = loginSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) {
    return NextResponse.json({ ok: false, error: 'Enter a valid email and password.' }, { status: 400 })
  }

  const { password } = parsed.data
  const email = normalizeEmail(parsed.data.email)

  // Admin-only counters (own Redis namespace — customer logins and order
  // lookups can never affect them), shared across all serverless instances:
  //   * email + IP pair  — the 5-per-15-min brute-force limit; one person
  //     mistyping cannot lock the admin out for everybody else
  //   * per-IP           — one machine spraying many accounts
  //   * per-email        — high backstop for a distributed attack
  // Any one of them being exhausted blocks the attempt with a generic
  // message — never revealing which.
  const limit = await guardAdminLogin(email, getClientIp(request))
  if (!limit.allowed) return rateLimitedResponse(limit.retryAfterSeconds)

  let admin
  try {
    // Case-insensitive so "Admin@Example.com" matches however the address
    // was originally stored; oldest row wins if two differ only by case.
    admin = await prisma.adminUser.findFirst({
      where: { email: { equals: email, mode: 'insensitive' } },
      orderBy: { createdAt: 'asc' },
    })
  } catch (err) {
    // A database outage must never surface as a raw 500/HTML error page on
    // the one endpoint that gates the entire admin panel — same generic
    // JSON shape as every other failure here. It is not the user's fault,
    // so give the attempt back.
    console.error('[crafttrack] login lookup failed', err)
    await limit.abort().catch(() => {})
    return NextResponse.json({ ok: false, error: 'Something went wrong. Please try again.' }, { status: 500 })
  }

  const valid = admin ? await verifyPassword(password, admin.passwordHash) : false

  if (!admin || !valid) {
    // The attempt was already counted by guardAdminLogin. Deliberately
    // identical whether the email doesn't exist or the password is wrong —
    // never reveal which.
    return NextResponse.json({ ok: false, error: 'Incorrect email or password.' }, { status: 401 })
  }

  await limit.succeed()

  const token = await signAdminSession({ type: 'admin', adminId: admin.id, email: admin.email })

  const response = NextResponse.json({ ok: true })
  setAdminSessionCookie(response, token)
  return response
}
