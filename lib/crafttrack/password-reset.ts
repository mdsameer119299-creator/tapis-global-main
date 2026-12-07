import { createHash, randomBytes } from 'node:crypto'

export const ADMIN_PASSWORD_RESET_TTL_MS = 30 * 60 * 1000

export function createAdminPasswordResetToken(): { token: string; tokenHash: string } {
  const token = randomBytes(32).toString('hex')
  return { token, tokenHash: createHash('sha256').update(token).digest('hex') }
}

export function hashAdminPasswordResetToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}
