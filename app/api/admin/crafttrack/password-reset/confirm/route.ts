import { NextResponse, type NextRequest } from 'next/server'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { hashPassword } from '@/lib/crafttrack/password'
import { hashAdminPasswordResetToken } from '@/lib/crafttrack/password-reset'

export const runtime = 'nodejs'

const schema = z.object({
  token: z.string().regex(/^[a-f0-9]{64}$/),
  password: z.string().min(12).max(128),
})

export async function POST(request: NextRequest) {
  const parsed = schema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) {
    return NextResponse.json({ ok: false, error: 'Use a valid reset link and a password of at least 12 characters.' }, { status: 400 })
  }

  const tokenHash = hashAdminPasswordResetToken(parsed.data.token)
  const now = new Date()

  try {
    const reset = await prisma.adminPasswordResetToken.findUnique({
      where: { tokenHash },
      select: { id: true, adminId: true, expiresAt: true, usedAt: true },
    })

    if (!reset || reset.usedAt || reset.expiresAt <= now) {
      return NextResponse.json({ ok: false, error: 'This reset link is invalid or has expired. Request a new one.' }, { status: 400 })
    }

    const passwordHash = await hashPassword(parsed.data.password)

    await prisma.$transaction(async (tx) => {
      const claimed = await tx.adminPasswordResetToken.updateMany({
        where: { id: reset.id, usedAt: null, expiresAt: { gt: now } },
        data: { usedAt: now },
      })
      if (claimed.count !== 1) throw new Error('RESET_TOKEN_ALREADY_USED')

      await tx.adminUser.update({
        where: { id: reset.adminId },
        data: { passwordHash },
      })

      await tx.adminPasswordResetToken.deleteMany({
        where: { adminId: reset.adminId, id: { not: reset.id } },
      })
    })

    const response = NextResponse.json({ ok: true, message: 'Password updated. You can now sign in.' })
    response.cookies.set('crafttrack_admin_session', '', {
      httpOnly: true, secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax', path: '/', maxAge: 0,
    })
    return response
  } catch (error) {
    if (error instanceof Error && error.message === 'RESET_TOKEN_ALREADY_USED') {
      return NextResponse.json({ ok: false, error: 'This reset link is invalid or has expired. Request a new one.' }, { status: 400 })
    }
    console.error('[crafttrack] admin password reset confirmation failed', error)
    return NextResponse.json({ ok: false, error: 'Something went wrong. Please request a new reset link.' }, { status: 500 })
  }
}
