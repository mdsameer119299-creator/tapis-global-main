import { NextResponse, type NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { verifyPasswordOrBurn } from '@/lib/crafttrack/password'
import { signAdminSession } from '@/lib/crafttrack/session'
import { setAdminSessionCookie } from '@/lib/crafttrack/cookies'
import { loginSchema } from '@/lib/crafttrack/validation/auth'
import { resolveEmailMatch } from '@/lib/crafttrack/email-match'
import {
  guardAdminLogin,
  getClientIp,
  normalizeEmail,
  emailFingerprint,
  rateLimitedResponse,
} from '@/lib/crafttrack/login-rate-limit'

export const runtime = 'nodejs'

const GENERIC_FAILURE = { ok: false, error: 'Incorrect email or password.' }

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

  let rows
  try {
    // Case-insensitive: "Admin@Example.com" matches however the address was
    // stored. The column is only case-SENSITIVE-unique, so look for up to two
    // rows and refuse to guess if there are several (see email-match.ts).
    rows = await prisma.adminUser.findMany({
      where: { email: { equals: email, mode: 'insensitive' } },
      take: 2,
    })
  } catch (err) {
    // A database outage must never surface as a raw 500/HTML error page on
    // the one endpoint that gates the entire admin panel — same generic
    // JSON shape as every other failure here. It is not the user's fault,
    // so give the attempt back.
    console.error('[crafttrack] login lookup failed', err)
    await limit.abort()
    return NextResponse.json({ ok: false, error: 'Something went wrong. Please try again.' }, { status: 500 })
  }

  const match = resolveEmailMatch(rows)
  if (match.kind === 'ambiguous') {
    // Fail closed: never authenticate "one of" several accounts whose emails
    // differ only by case. Same response as a wrong password; the attempt
    // stays counted. An operator must resolve the duplicates.
    console.error(
      `[crafttrack] admin login refused: ${match.count} admin accounts match email fingerprint ${emailFingerprint(email)} ` +
        `case-insensitively. Resolve the duplicate (docs/CRAFTTRACK-SETUP.md → "Duplicate emails").`,
    )
  }
  const admin = match.kind === 'unique' ? match.row : null

  // Always does a full bcrypt comparison (against a dummy hash when there is
  // no account), so response time does not reveal whether the email exists.
  const valid = await verifyPasswordOrBurn(password, admin?.passwordHash)

  if (!admin || !valid) {
    // The attempt was already counted by guardAdminLogin. Deliberately
    // identical whether the email doesn't exist or the password is wrong —
    // never reveal which.
    return NextResponse.json(GENERIC_FAILURE, { status: 401 })
  }

  // The password is right, but the login is only a success once a session
  // actually exists. Counters are cleared LAST — after the token is signed and
  // the cookie is on the response — so a failure to create the session can
  // never wipe brute-force state (it just refunds this one attempt).
  let response: NextResponse
  try {
    const token = await signAdminSession({ type: 'admin', adminId: admin.id, email: admin.email })
    response = NextResponse.json({ ok: true })
    setAdminSessionCookie(response, token)
  } catch (err) {
    console.error('[crafttrack] admin session creation failed', err)
    await limit.abort()
    return NextResponse.json({ ok: false, error: 'Something went wrong. Please try again.' }, { status: 500 })
  }

  await limit.succeed()
  return response
}
