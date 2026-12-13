import { randomInt } from 'crypto'
import { formatSampleReference } from './constants'

/** Production and sample references use the same India business-year boundary. */
export const SAMPLE_NUMBER_TIME_ZONE = 'Asia/Kolkata'

export function sampleNumberYear(createdAt: Date): number {
  const year = Number(new Intl.DateTimeFormat('en-CA', { timeZone: SAMPLE_NUMBER_TIME_ZONE, year: 'numeric' }).format(createdAt))
  if (!Number.isInteger(year)) throw new Error('Could not determine the sample number year')
  return year
}

/** One atomic statement advances an internal per-year audit counter. The
 * counter is deliberately not exposed in the customer-facing reference.
 * Every new sample receives an independent random six-character code. */
export const ALLOCATE_SAMPLE_SEQUENCE_SQL =
  'INSERT INTO "crafttrack_sample_number_sequences" ("year", "lastValue") VALUES ($1, 1) ' +
  'ON CONFLICT ("year") DO UPDATE SET "lastValue" = "crafttrack_sample_number_sequences"."lastValue" + 1 ' +
  'RETURNING "lastValue"'

type RawTx = { $queryRawUnsafe: (query: string, ...values: unknown[]) => Promise<unknown> }

const REFERENCE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'

export async function allocateSampleNumber(tx: RawTx, createdAt: Date): Promise<string> {
  const year = sampleNumberYear(createdAt)
  const rows = (await tx.$queryRawUnsafe(ALLOCATE_SAMPLE_SEQUENCE_SQL, year)) as Array<{ lastValue: number | bigint }>
  const value = Number(rows?.[0]?.lastValue)
  if (!Number.isInteger(value) || value < 1) throw new Error('Could not allocate a sample number')
  // Keep the atomic per-year counter for transaction serialization/audit,
  // but never expose it as a customer-facing order volume count.
  void value
  const code = Array.from({ length: 6 }, () => REFERENCE_ALPHABET[randomInt(0, REFERENCE_ALPHABET.length)]).join('')
  return formatSampleReference(year, code)
}
