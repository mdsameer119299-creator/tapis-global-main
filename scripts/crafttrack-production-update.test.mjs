// Production-update notification reservation and retry contract tests.
// Uses an in-memory Notification fake; no database or email provider required.

import { createRequire } from 'module'
import { fileURLToPath } from 'url'
import { dirname, resolve } from 'path'

const require = createRequire(import.meta.url)
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const jiti = require('jiti')(fileURLToPath(import.meta.url), { interopDefault: true, alias: { '@': ROOT } })
const { sendLoggedEmail } = jiti('../lib/crafttrack/send-logged-email.ts')

let pass = 0, fail = 0
const ok = (name, condition) => {
  if (condition) { pass++; console.log(`  ok  ${name}`) }
  else { fail++; console.log(`  FAIL ${name}`) }
}

function fakeDb() {
  const rows = []
  return {
    rows,
    db: {
      notification: {
        async findUnique({ where }) { return rows.find((row) => row.idempotencyKey === where.idempotencyKey) ?? null },
        async create({ data }) {
          if (rows.some((row) => row.idempotencyKey === data.idempotencyKey)) throw new Error('unique constraint')
          const row = { id: `n-${rows.length + 1}`, sentAt: new Date(), ...data }
          rows.push(row)
          return row
        },
        async update({ where, data }) {
          const row = rows.find((item) => item.id === where.id)
          if (!row) throw new Error('not found')
          Object.assign(row, data)
          return row
        },
        // Mirrors the single-statement compare-and-set the real database performs:
        // the filter is evaluated and the write applied with no await in between,
        // so only one caller can claim a row.
        async updateMany({ where, data }) {
          const matches = (row) => row.id === where.id && (where.OR ?? [{}]).some((cond) =>
            (cond.status === undefined || row.status === cond.status) &&
            (cond.sentAt?.lt === undefined || row.sentAt < cond.sentAt.lt))
          const hit = rows.filter(matches)
          for (const row of hit) Object.assign(row, data)
          return { count: hit.length }
        },
      },
    },
  }
}

const base = {
  journeyId: 'journey-1',
  type: 'PRODUCTION_UPDATE',
  recipientEmail: 'customer@example.com',
  idempotencyKey: 'production-update:update-1:1',
  subject: 'Production update',
}

{
  const { db, rows } = fakeDb()
  let sends = 0
  const result = await sendLoggedEmail({ ...base, send: async () => { sends++ } }, { db })
  ok('records a successful notification as SENT', result.ok && rows[0]?.status === 'SENT')
  ok('sends the email once', sends === 1)
  const duplicate = await sendLoggedEmail({ ...base, send: async () => { sends++ } }, { db })
  ok('does not resend an already-SENT idempotency key', duplicate.ok && duplicate.skipped && sends === 1)
}

{
  const { db, rows } = fakeDb()
  let sends = 0
  const failed = await sendLoggedEmail({ ...base, send: async () => { sends++; throw new Error('provider unavailable') } }, { db })
  ok('records provider failure as FAILED', !failed.ok && rows[0]?.status === 'FAILED')
  const retried = await sendLoggedEmail({ ...base, send: async () => { sends++ } }, { db })
  ok('retries a FAILED notification using the same idempotency key', retried.ok && rows.length === 1 && rows[0].status === 'SENT')
  ok('attempt count reflects one failure and one retry', sends === 2)
}

{
  const { db, rows } = fakeDb()
  rows.push({ id: 'pending-1', ...base, status: 'PENDING', sentAt: new Date() })
  let sends = 0
  const result = await sendLoggedEmail({ ...base, send: async () => { sends++ } }, { db })
  ok('does not race a recent PENDING delivery', !result.ok && result.skipped && sends === 0)
}

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail === 0 ? 0 : 1)
