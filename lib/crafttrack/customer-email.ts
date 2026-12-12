// One definition of "the same customer email" for every CraftTrack entry point.
//
// An email address identifies a mailbox, not a spelling: "Buyer@Example.com" and "buyer@example.com" are the same
// person. Customer.email is a case-SENSITIVE unique column, so without this a differently-cased spelling silently
// created a second account (and a second set of samples) for the same client, and login only worked on an exact-case
// match. New rows are always written in lowercase; lookups also find older rows that were stored with capitals.
// No schema change is involved: the unique index stays as it is.

type CustomerRow = { id: string; email: string }
type CustomerFindDb = {
  customer: {
    findMany: (args: unknown) => Promise<any[]>
  }
}
type CustomerUpsertDb = CustomerFindDb & {
  customer: CustomerFindDb['customer'] & { upsert: (args: unknown) => Promise<any> }
}

export function normalizeCustomerEmail(email: string): string {
  return email.trim().toLowerCase()
}

/** Every customer row whose email matches ignoring case, oldest first (normally 0 or 1; more only for legacy
 * case-variant duplicates, which this never merges or alters). */
export async function findCustomersByEmail<T extends CustomerRow = any>(db: CustomerFindDb, email: string, select?: Record<string, boolean>): Promise<T[]> {
  const normalized = normalizeCustomerEmail(email)
  const rows = await db.customer.findMany({
    where: { email: { equals: normalized, mode: 'insensitive' } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    ...(select ? { select: { id: true, email: true, ...select } } : {}),
  })
  return rows as T[]
}

/** The customer for a new order / sample: an existing row for this mailbox (any spelling) is reused UNCHANGED,
 * otherwise one is created with the lowercase address. A concurrent creation of the same address is absorbed by
 * the unique index through upsert. Prefers an exact-lowercase row, then the oldest row. */
export async function resolveCustomerByEmail(db: CustomerUpsertDb, input: { name: string; email: string }): Promise<{ id: string }> {
  const normalized = normalizeCustomerEmail(input.email)
  const existing = await findCustomersByEmail(db, normalized)
  if (existing.length > 0) {
    const exact = existing.find((c) => c.email === normalized)
    return { id: (exact ?? existing[0]).id }
  }
  const created = await db.customer.upsert({ where: { email: normalized }, update: {}, create: { name: input.name, email: normalized } })
  return { id: created.id }
}
