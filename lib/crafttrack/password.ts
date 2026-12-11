import bcrypt from 'bcryptjs'

// bcryptjs (pure JS, no native build step) — safe in Vercel serverless
// functions. Node.js runtime only; never imported from middleware.ts.
const SALT_ROUNDS = 12

export async function hashPassword(plain: string): Promise<string> {
  return bcrypt.hash(plain, SALT_ROUNDS)
}

export async function verifyPassword(plain: string, hash: string): Promise<boolean> {
  return bcrypt.compare(plain, hash)
}

// A valid cost-12 bcrypt hash of a random throwaway string — not a secret and
// matches no real password. Verifying against it burns the same CPU as a real
// check, so response time does not reveal whether an email has an account.
const DUMMY_PASSWORD_HASH = '$2b$12$VpeYo3PB7lLgblue4Y1y2uEfZ3xa1wlLTtEP685JARMo6mF0j2W/a'

/** Like verifyPassword, but when there is no hash to check (unknown email,
 * ambiguous email, account without a password) it still performs a full bcrypt
 * comparison against a dummy hash and returns false — constant work either way. */
export async function verifyPasswordOrBurn(plain: string, hash: string | null | undefined): Promise<boolean> {
  const matches = await bcrypt.compare(plain, hash || DUMMY_PASSWORD_HASH)
  return hash ? matches : false
}
