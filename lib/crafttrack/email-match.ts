// Resolution policy for looking an account up by email, case-insensitively.
//
// Postgres `@unique` on `email` is CASE-SENSITIVE, so "Admin@x.com" and
// "admin@x.com" can both exist (e.g. the seed script stores ADMIN_SEED_EMAIL
// exactly as given, and customers are upserted by exact email). Silently
// picking one of several candidates ("oldest wins") would let the wrong
// account — and its password — be authenticated or emailed.
//
// POLICY (fail closed):
//   * 0 matches        → none
//   * exactly 1 match  → that account
//   * 2+ matches       → AMBIGUOUS: nobody is authenticated and nothing is
//                        sent. Callers must give the same generic response
//                        as "wrong password", log the condition loudly, and
//                        leave the fix to an operator (see
//                        docs/CRAFTTRACK-SETUP.md → "Duplicate emails").
//
// Callers fetch with `findMany({ ..., take: 2 })` — two rows is enough to
// know the match is ambiguous.

export type EmailMatch<T> =
  | { kind: 'none' }
  | { kind: 'unique'; row: T }
  | { kind: 'ambiguous'; count: number }

export function resolveEmailMatch<T>(rows: readonly T[]): EmailMatch<T> {
  if (rows.length === 0) return { kind: 'none' }
  if (rows.length === 1) return { kind: 'unique', row: rows[0] as T }
  return { kind: 'ambiguous', count: rows.length }
}
