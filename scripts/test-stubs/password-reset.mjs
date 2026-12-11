export const ADMIN_PASSWORD_RESET_TTL_MS = 60_000
export function createAdminPasswordResetToken() { return { token: 'a'.repeat(64), tokenHash: 'h' } }
