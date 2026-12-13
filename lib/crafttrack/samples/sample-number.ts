import { randomInt } from 'crypto'
import { formatSampleReference } from './constants'

/** The year in a sample number comes from the sample's creation date, read in
 * the business time zone (so a sample created on the evening of 31 Dec IST is
 * not numbered with the next year's UTC date). */
export const SAMPLE_NUMBER_TIME_ZONE = 'Asia/Kolkata'

export function sampleNumberYear(createdAt: Date): number {
  const year = Number(new Intl.DateTimeFormat('en-CA', { timeZone: SAMPLE_NUMBER_TIME_ZONE, year: 'numeric' }).format(createdAt))
  if (!Number.isInteger(year)) throw new Error('Could not determine the sample number year')
  return year
}

/** One atomic statement: creates the year's counter row at 1 or increments it,
 * and returns the new value. Run inside the sample-creation transaction, the
 * row lock it takes is held until that transaction commits or rolls back, so
 * simultaneous creations are serialised per year: no duplicates, and a failed
 * creation rolls its number back (no gaps). Independent of bulk order numbers. */
export const ALLOCATE_SAMPLE_SEQUENCE_SQL =
  'INSERT INTO "crafttrack_sample_number_sequences" ("year", "lastValue") VALUES ($1, 1) ' +
  'ON CONFLICT ("year") DO UPDATE SET "lastValue" = "crafttrack_sample_number_sequences"."lastValue" + 1 ' +
  'RETURNING "lastValue"'

type RawTx = { $queryRawUnsafe: (query: string, ...values: unknown[]) => Promise<unknown> }

export async function allocateSampleNumber(tx: RawTx, createdAt: Date): Promise<string> {
  const year = sampleNumberYear(createdAt)
  const rows = (await tx.$queryRawUnsafe(ALLOCATE_SAMPLE_SEQUENCE_SQL, year)) as Array<{ lastValue: number | bigint }>
  const value = Number(rows?.[0]?.lastValue)
  if (!Number.isInteger(value) || value < 1) throw new Error('Could not allocate a sample number')
  // Keep the atomic per-year counter for transaction serialization/audit, but never expose it as a customer-facing volume count.
  void value
  const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'
  const code = Array.from({ length: 6 }, () => alphabet[randomInt(0, alphabet.length)]).join('')
  return formatSampleReference(year, code)
}
