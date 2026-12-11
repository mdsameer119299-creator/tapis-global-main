import { NextResponse, type NextRequest } from 'next/server'
import { randomUUID } from 'node:crypto'
import { prisma } from '@/lib/prisma'
import { createAdminPasswordResetToken, ADMIN_PASSWORD_RESET_TTL_MS } from '@/lib/crafttrack/password-reset'
import { sendAdminPasswordResetEmail } from '@/lib/crafttrack/admin-password-reset-email'
import { getClientIp, emailFingerprint } from '@/lib/crafttrack/login-rate-limit'
import { resolveEmailMatch } from '@/lib/crafttrack/email-match'

export const runtime = 'nodejs'

const WINDOW_MS = 15 * 60 * 1000
const MAX_REQUESTS = 3
const attempts = new Map<string, number[]>()

function allowed(key: string): boolean {
  const now = Date.now()
  const recent = (attempts.get(key) ?? []).filter((time) => now - time < WINDOW_MS)
  if (recent.length >= MAX_REQUESTS) {
    attempts.set(key, recent)
    return false
  }
  recent.push(now)
  attempts.set(key, recent)
  return true
}

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => null) as { email?: unknown } | null
  const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : ''
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    return NextResponse.json({ ok: false, error: 'Enter a valid email address.' }, { status: 400 })
  }

  const generic = NextResponse.json({
    ok: true,
    message: 'If an admin account exists for that email, a password reset link will be sent shortly.',
  })

  const ip = getClientIp(request)
  if (!allowed(`ip:${ip}`) || !allowed(`email:${email}`)) return generic

  try {
    // Case-insensitive (the address was lowercased above, but may be stored
    // with different casing). Several matches → never pick one: send nothing,
    // same generic reply, loud log (see email-match.ts).
    const rows = await prisma.adminUser.findMany({ where: { email: { equals: email, mode: 'insensitive' } }, take: 2 })
    const match = resolveEmailMatch(rows)
    if (match.kind === 'ambiguous') {
      console.error(
        `[crafttrack] admin password reset refused: ${match.count} admin accounts match email fingerprint ${emailFingerprint(email)} ` +
          `case-insensitively. Resolve the duplicate (docs/CRAFTTRACK-SETUP.md → "Duplicate emails").`,
      )
    }
    if (match.kind !== 'unique') return generic
    const admin = match.row

    const { token, tokenHash } = createAdminPasswordResetToken()
    const expiresAt = new Date(Date.now() + ADMIN_PASSWORD_RESET_TTL_MS)

    await prisma.$transaction([
      prisma.adminPasswordResetToken.deleteMany({ where: { adminId: admin.id, usedAt: null } }),
      prisma.adminPasswordResetToken.create({
        data: { id: randomUUID(), adminId: admin.id, tokenHash, expiresAt },
      }),
    ])

    const baseUrl = (process.env.VERCEL_ENV === 'production' ? (process.env.NEXT_PUBLIC_SITE_URL || request.nextUrl.origin) : request.nextUrl.origin).replace(/\/$/, '')
    const resetUrl = `${baseUrl}/admin/crafttrack/reset-password?token=${encodeURIComponent(token)}`

    try {
      await sendAdminPasswordResetEmail({ to: admin.email, resetUrl })
    } catch (error) {
      await prisma.adminPasswordResetToken.deleteMany({ where: { tokenHash } })
      console.error('[crafttrack] admin password reset email failed', error)
    }
    return generic
  } catch (error) {
    console.error('[crafttrack] admin password reset request failed', error)
    return generic
  }
}
