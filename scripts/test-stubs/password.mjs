const t = () => globalThis.__authTest
export async function verifyPasswordOrBurn(plain, hash) { t().log.push('verify'); return !!hash && hash === `hash:${plain}` }
export async function verifyPassword(plain, hash) { t().log.push('verify'); return hash === `hash:${plain}` }
export async function hashPassword(plain) { return `hash:${plain}` }
