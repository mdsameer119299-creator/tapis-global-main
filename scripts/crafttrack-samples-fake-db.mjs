// In-memory stand-in for the Prisma client, covering what Sample Tracking uses.
// Transactions are serialised (a mutex stands in for Postgres row locks) and roll back on throw by
// restoring a snapshot. UNIQUE constraints are enforced. Real concurrency of the quantity guard is
// proven separately on a real Postgres (scripts/crafttrack-sample-tracking-pg.test.sh).
import { GUARDED_SQL_PLACEHOLDER } from './crafttrack-samples-fake-db-sql.mjs'

let seq = 1
const nid = () => `id-${seq++}`
const clone = (v) => structuredClone(v)

let customerSeq = 0
// model delegate -> [table, unique keys, defaults]
const MODELS = {
  customer: ['customers', [['email']], () => ({ passwordHash: null, createdAt: new Date(Date.UTC(2026, 0, 1) + (customerSeq += 1) * 1000) })],
  sampleOrder: ['orders', [['sampleNumber']], () => ({ closedAt: null, outcome: null, evaluationRequestedAt: null, evaluationRequestedBy: null, lastDispatchNumber: 0, customerReference: null, notes: null, updatedAt: new Date() })],
  sampleItem: ['items', [], () => ({ quantityDispatched: 0, category: null, specifications: null, customTypeLabel: null, createdAt: new Date() })],
  sampleStage: ['stages', [['sampleOrderId', 'stage']], () => ({ startedAt: null, completedAt: null })],
  sampleUpdate: ['updates', [], () => ({ publishedAt: null, publishedBy: null, occurredAt: new Date(), workflow: 'CUSTOMER_REQUEST' })],
  sampleMedia: ['media', [], () => ({ updateId: null, sampleItemId: null, dispatchId: null, caption: null, sortOrder: 0, isPublished: false, publishedAt: null, publishedBy: null, uploadedAt: new Date() })],
  sampleQualityCheck: ['quality', [], () => ({ checkedAt: new Date(), notes: null, workflow: 'CUSTOMER_REQUEST' })],
  sampleDispatch: ['dispatches', [['reference'], ['sampleOrderId', 'dispatchNumber']], () => ({ trackingUrl: null, expectedDeliveryAt: null, actualDeliveryAt: null, customerNote: null, createdAt: new Date() })],
  sampleDispatchItem: ['dispatchItems', [['dispatchId', 'sampleItemId']], () => ({})],
  sampleEvaluation: ['evaluations', [['sampleOrderId']], () => ({ submittedAt: new Date() })],
  sampleEvent: ['events', [], () => ({})],
  sampleNotification: ['notifications', [['idempotencyKey']], () => ({ errorMessage: null, sentAt: null, attemptedAt: new Date(), updateId: null })],
  sampleNumberSequence: ['sequences', [], () => ({})],
  adminUser: ['admins', [], () => ({})],
}
const TABLE_OF = Object.fromEntries(Object.values(MODELS).map(([t]) => [t, t]))

// relations: model -> name -> { table, local, foreign, many }
const REL = {
  sampleOrder: {
    customer: { table: 'customers', local: 'customerId', foreign: 'id', many: false },
    items: { table: 'items', local: 'id', foreign: 'sampleOrderId', many: true },
    stages: { table: 'stages', local: 'id', foreign: 'sampleOrderId', many: true },
    updates: { table: 'updates', local: 'id', foreign: 'sampleOrderId', many: true },
    media: { table: 'media', local: 'id', foreign: 'sampleOrderId', many: true },
    qualityChecks: { table: 'quality', local: 'id', foreign: 'sampleOrderId', many: true },
    dispatches: { table: 'dispatches', local: 'id', foreign: 'sampleOrderId', many: true },
    evaluation: { table: 'evaluations', local: 'id', foreign: 'sampleOrderId', many: false },
    events: { table: 'events', local: 'id', foreign: 'sampleOrderId', many: true },
    notifications: { table: 'notifications', local: 'id', foreign: 'sampleOrderId', many: true },
  },
  sampleItem: { media: { table: 'media', local: 'id', foreign: 'sampleItemId', many: true }, sampleOrder: { table: 'orders', local: 'sampleOrderId', foreign: 'id', many: false } },
  sampleUpdate: { media: { table: 'media', local: 'id', foreign: 'updateId', many: true }, sampleOrder: { table: 'orders', local: 'sampleOrderId', foreign: 'id', many: false } },
  sampleMedia: { update: { table: 'updates', local: 'updateId', foreign: 'id', many: false }, sampleOrder: { table: 'orders', local: 'sampleOrderId', foreign: 'id', many: false } },
  sampleDispatch: {
    items: { table: 'dispatchItems', local: 'id', foreign: 'dispatchId', many: true },
    media: { table: 'media', local: 'id', foreign: 'dispatchId', many: true },
    sampleOrder: { table: 'orders', local: 'sampleOrderId', foreign: 'id', many: false },
  },
  sampleDispatchItem: { sampleItem: { table: 'items', local: 'sampleItemId', foreign: 'id', many: false } },
  sampleNotification: { update: { table: 'updates', local: 'updateId', foreign: 'id', many: false } },
}
const MODEL_OF_TABLE = Object.fromEntries(Object.entries(MODELS).map(([m, [t]]) => [t, m]))

export function makeFakeDb() {
  const t = Object.fromEntries(Object.values(MODELS).map(([tbl]) => [tbl, []]))
  const hooks = { failOn: null, forceCasMiss: null }
  let lock = Promise.resolve()
  const dup = (field) => Object.assign(new Error('Unique constraint failed'), { code: 'P2002', meta: { target: [field] } })
  const guard = (name) => { if (hooks.failOn === name) throw new Error(`injected failure in ${name}`) }

  function related(model, row, name) {
    const rel = REL[model]?.[name]
    if (!rel) throw new Error(`fake db: no relation ${model}.${name}`)
    const rows = t[rel.table].filter((r) => r[rel.foreign] === row[rel.local])
    return { rel, rows, model: MODEL_OF_TABLE[rel.table] }
  }
  function match(model, row, where = {}) {
    return Object.entries(where).every(([k, v]) => {
      if (k === 'OR') return v.some((w) => match(model, row, w))
      if (k === 'AND') return v.every((w) => match(model, row, w))
      if (REL[model]?.[k]) {
        const { rows, model: m2, rel } = related(model, row, k)
        return rel.many ? rows.some((r) => match(m2, r, v)) : rows[0] ? match(m2, rows[0], v) : false
      }
      if (v && typeof v === 'object' && !(v instanceof Date)) {
        if ('not' in v) return v.not === null ? row[k] != null : row[k] !== v.not
        if ('in' in v) return v.in.includes(row[k])
        if ('lt' in v) return row[k] < v.lt
        if ('equals' in v) return v.mode === 'insensitive' ? String(row[k]).toLowerCase() === String(v.equals).toLowerCase() : row[k] === v.equals
        return true
      }
      return row[k] === v
    })
  }
  function sortRows(rows, orderBy) {
    if (!orderBy) return rows
    const specs = (Array.isArray(orderBy) ? orderBy : [orderBy]).map((o) => Object.entries(o)[0])
    return [...rows].sort((a, b) => { for (const [f, d] of specs) { if (a[f] < b[f]) return d === 'asc' ? -1 : 1; if (a[f] > b[f]) return d === 'asc' ? 1 : -1 } return 0 })
  }
  function project(model, row, select) {
    if (!select) return clone(row)
    const out = {}
    for (const [k, v] of Object.entries(select)) {
      if (v === true) out[k] = clone(row[k])
      else if (REL[model]?.[k]) {
        const { rel, rows, model: m2 } = related(model, row, k)
        let list = rows.filter((r) => match(m2, r, v.where))
        list = sortRows(list, v.orderBy)
        if (v.take) list = list.slice(0, v.take)
        const shaped = list.map((r) => project(m2, r, v.select ?? undefined))
        out[k] = rel.many ? shaped : shaped[0] ?? null
      }
    }
    return out
  }
  function includeAll(model, row, include) { // only used for admin detail (not exercised in unit tests)
    const out = clone(row)
    for (const [k, v] of Object.entries(include)) if (REL[model]?.[k]) out[k] = project(model, row, { [k]: v === true ? { select: undefined } : { select: undefined, ...v } })[k]
    return out
  }
  function applyData(row, data) {
    for (const [k, v] of Object.entries(data)) {
      if (v && typeof v === 'object' && !(v instanceof Date) && 'increment' in v) row[k] = (row[k] ?? 0) + v.increment
      else row[k] = v
    }
  }

  function delegate(model) {
    const [table, uniques, defaults] = MODELS[model]
    const rows = () => t[table]
    const checkUnique = (data) => { for (const keys of uniques) if (keys.every((k) => data[k] != null) && rows().some((r) => keys.every((k) => r[k] === data[k]))) throw dup(keys.join(',')) }
    const create = ({ data }) => { guard(`${model}.create`); const row = { id: nid(), ...defaults(), ...clone(data) }; checkUnique(row); rows().push(row); return row }
    return {
      async create(args) { return clone(create(args)) },
      async createMany({ data }) { guard(`${model}.createMany`); data.forEach((d) => create({ data: d })); return { count: data.length } },
      async findUnique({ where, select, include }) { const r = rows().find((x) => match(model, x, where)); return r ? (include ? includeAll(model, r, include) : project(model, r, select)) : null },
      async findFirst({ where, select, orderBy, include }) { const r = sortRows(rows().filter((x) => match(model, x, where)), orderBy)[0]; return r ? (include ? includeAll(model, r, include) : project(model, r, select)) : null },
      async findMany({ where, select, orderBy, take } = {}) { let list = sortRows(rows().filter((x) => match(model, x, where)), orderBy); if (take) list = list.slice(0, take); return list.map((r) => project(model, r, select)) },
      async count({ where } = {}) { return rows().filter((x) => match(model, x, where)).length },
      async update({ where, data, select }) { const r = rows().find((x) => match(model, x, where)); if (!r) throw new Error('Record to update not found'); applyData(r, data); return project(model, r, select) },
      async updateMany({ where, data }) {
        if (hooks.forceCasMiss === `${model}.updateMany`) return { count: 0 }
        const list = rows().filter((x) => match(model, x, where)); list.forEach((r) => applyData(r, data)); return { count: list.length }
      },
      async deleteMany({ where } = {}) { guard(`${model}.deleteMany`); const doomed = rows().filter((x) => match(model, x, where)); for (const d of doomed) rows().splice(rows().indexOf(d), 1); return { count: doomed.length } },
      async upsert({ where, create: c, update: u }) { const r = rows().find((x) => match(model, x, where)); if (r) { applyData(r, u); return clone(r) } return clone(create({ data: c })) },
      async findUniqueOrThrow(args) { const r = await this.findUnique(args); if (!r) throw new Error(`No ${model} found`); return r },
    }
  }

  const api = Object.fromEntries(Object.keys(MODELS).map((m) => [m, delegate(m)]))
  api.$queryRawUnsafe = async (sql, year) => {
    if (!/crafttrack_sample_number_sequences/.test(sql)) throw new Error('unexpected raw query')
    guard('allocate')
    let row = t.sequences.find((s) => s.year === year)
    if (!row) { row = { id: nid(), year, lastValue: 0 }; t.sequences.push(row) }
    row.lastValue += 1
    return [{ lastValue: row.lastValue }]
  }
  // The guarded quantity statement: same predicate as the real SQL (dispatched + n <= requested, scoped to the order).
  api.$executeRawUnsafe = async (sql, n, itemId, orderId) => {
    if (sql !== GUARDED_SQL_PLACEHOLDER.sql) throw new Error('unexpected raw statement')
    const item = t.items.find((i) => i.id === itemId && i.sampleOrderId === orderId)
    if (!item || item.quantityDispatched + n > item.quantityRequested) return 0
    item.quantityDispatched += n
    return 1
  }
  async function $transaction(fn) {
    const run = lock.then(async () => {
      const snapshot = clone(t)
      try { return await fn(api) } catch (err) { for (const k of Object.keys(t)) t[k] = snapshot[k]; throw err }
    })
    lock = run.catch(() => {})
    return run
  }
  return { db: { ...api, $transaction }, tables: t, hooks }
}
