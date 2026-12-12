import type { Prisma } from '@prisma/client'

export type TxClient = Prisma.TransactionClient
export type SampleDb = { $transaction: <T>(fn: (tx: TxClient) => Promise<T>) => Promise<T> }
export type Deps = { db?: SampleDb; now?: () => Date }

export async function getSampleDb(db?: SampleDb): Promise<SampleDb> {
  return db ?? ((await import('@/lib/prisma')).prisma as unknown as SampleDb)
}

/** Thrown inside a transaction to roll everything back and surface a typed failure. */
export class SampleRollback extends Error {
  constructor(public code: string, message: string) {
    super(message)
  }
}

export type Failure<C extends string = string> = { ok: false; code: C; message: string }
export const failure = <C extends string>(code: C, message: string): Failure<C> => ({ ok: false, code, message })
