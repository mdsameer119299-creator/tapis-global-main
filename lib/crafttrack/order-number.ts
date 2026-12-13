import { randomInt } from 'crypto'

const REFERENCE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'

/** Human-facing production reference. Random codes avoid exposing order volume
 * or making a new customer infer that the business is on its first few orders.
 * The database unique constraint and caller retry remain the collision guard. */
export function generateOrderNumber(now: Date = new Date()): string {
  const year = now.getFullYear()
  const suffix = Array.from({ length: 6 }, () => REFERENCE_ALPHABET[randomInt(0, REFERENCE_ALPHABET.length)]).join('')
  return `TGI-ORD-${year}-${suffix}`
}
