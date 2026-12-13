import { randomInt } from 'crypto'

const REFERENCE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'
const BUSINESS_TIME_ZONE = 'Asia/Kolkata'

/** Human-facing production reference. Random codes avoid exposing order volume
 * or making a new customer infer that the business is on its first few orders.
 * The database unique constraint and caller retry remain the collision guard. */
export function generateOrderNumber(now: Date = new Date()): string {
  // Use the business timezone consistently with sample references, including
  // orders created around midnight on New Year's Eve in India.
  const year = Number(new Intl.DateTimeFormat('en-CA', {
    timeZone: BUSINESS_TIME_ZONE,
    year: 'numeric',
  }).format(now))
  if (!Number.isInteger(year)) throw new Error('Could not determine the order number year')
  const suffix = Array.from({ length: 6 }, () => REFERENCE_ALPHABET[randomInt(0, REFERENCE_ALPHABET.length)]).join('')
  return `TGI-ORD-${year}-${suffix}`
}
