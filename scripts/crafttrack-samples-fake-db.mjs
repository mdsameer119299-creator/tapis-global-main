// In-memory stand-in for the Prisma client, covering only what Sample Tracking uses.
// Transactions are serialised (a mutex stands in for Postgres row locks) and roll
// back on throw by restoring a snapshot. Unique constraints are enforced.
let seq = 1
const nid = () => `id-${seq++}`

const clone = (v) => structuredClone(v)

export function makeFakeDb(opts = {}) {
  const t = {
    customers: [], sampleOrders: [], sampleStages: [], sampleEvents: [], quality: [], dispatches: [], evaluations: [],
    updates: [], media: [], notifications: [], sequences: [], admins: [],
  }
  const hooks = { failOn: null, forceCasMiss: null, afterRead: null }
  let lock = Promise.resolve()
  const dup = (field) => Object.assign(new Error('Unique constraint failed'), { code: 'P2002', meta: { target: [field] } })

  const match = (row, where = {}) =>
    Object.entries(where).every(([k, v]) => {
      if (k === 'OR') return v.some((w) => match(row, w))
      if (v && typeof v === 'object' && !(v instanceof Date)) {
        if ('not' in v) return row[k] !== v.not && !(v.not === null && row[k] == null)
        if ('lt' in v) return row[k] < v.lt
        return true
      }
      return row[k] === v
    })
  const pick = (row, select) => {
    if (!select) return clone(row)
    const out = {}
    for (const [k, v] of Object.entries(select)) if (v === true) out[k] = clone(row[k])
    return out
  }
  const guard = (name) => { if (hooks.failOn === name) throw new Error(`injected failure in ${name}`) }

  const api = {
    customer: {
      async upsert({ where, create }) {
        let c = t.customers.find((x) => x.email === where.email)
        if (!c) { c = { id: nid(), passwordHash: null, ...create }; t.customers.push(c) }
        return clone(c)
      },
      async findUniqueOrThrow({ where }) {
        const c = t.customers.find((x) => x.id === where.id)
        if (!c) throw new Error('No Customer found')
        return clone(c)
      },
    },
    sampleOrder: {
      async create({ data }) {
        guard('sampleOrder.create')
        if (t.sampleOrders.some((s) => s.sampleNumber === data.sampleNumber)) throw dup('sampleNumber')
        const row = { id: nid(), closedAt: null, outcome: null, updatedAt: new Date(), ...data }
        t.sampleOrders.push(row)
        return clone(row)
      },
      async findUnique({ where, select }) {
        const r = t.sampleOrders.find((s) => match(s, where))
        return r ? pick(r, select) : null
      },
      async findFirst({ where, select }) {
        const r = t.sampleOrders.find((s) => match(s, where))
        return r ? withRelations(r, select) : null
      },
      async findMany({ where, select, orderBy }) {
        const rows = t.sampleOrders.filter((s) => match(s, where))
        if (orderBy?.createdAt === 'desc') rows.sort((a, b) => b.createdAt - a.createdAt)
        return rows.map((r) => pick(r, select))
      },
      async updateMany({ where, data }) {
        if (hooks.forceCasMiss === 'sampleOrder.updateMany') return { count: 0 }
        const rows = t.sampleOrders.filter((s) => match(s, where))
        rows.forEach((r) => Object.assign(r, data))
        return { count: rows.length }
      },
    },
    sampleStage: {
      async createMany({ data }) { guard('sampleStage.createMany'); data.forEach((d) => t.sampleStages.push({ id: nid(), startedAt: null, completedAt: null, ...d })); return { count: data.length } },
      async updateMany({ where, data }) { const rows = t.sampleStages.filter((s) => match(s, where)); rows.forEach((r) => Object.assign(r, data)); return { count: rows.length } },
    },
    sampleEvent: { async create({ data }) { guard('sampleEvent.create'); const r = { id: nid(), ...data }; t.sampleEvents.push(r); return clone(r) } },
    sampleQualityCheck: {
      async create({ data }) { const r = { id: nid(), checkedAt: new Date(), ...data }; t.quality.push(r); return clone(r) },
      async findFirst({ where }) {
        const rows = t.quality.filter((q) => match(q, where)).sort((a, b) => b.checkedAt - a.checkedAt || (a.id < b.id ? 1 : -1))
        return rows[0] ? clone(rows[0]) : null
      },
    },
    sampleDispatch: {
      async findUnique({ where }) { const r = t.dispatches.find((d) => d.sampleOrderId === where.sampleOrderId); return r ? clone(r) : null },
      async upsert({ where, create, update }) {
        const r = t.dispatches.find((d) => d.sampleOrderId === where.sampleOrderId)
        if (r) { Object.assign(r, update); return clone(r) }
        const n = { id: nid(), ...create }; t.dispatches.push(n); return clone(n)
      },
    },
    sampleEvaluation: {
      async create({ data }) {
        if (t.evaluations.some((e) => e.sampleOrderId === data.sampleOrderId)) throw dup('sampleOrderId')
        const r = { id: nid(), ...data }; t.evaluations.push(r); return clone(r)
      },
    },
    sampleUpdate: {
      async create({ data }) { const r = { id: nid(), publishedAt: null, publishedBy: null, occurredAt: new Date(), ...data }; t.updates.push(r); return clone(r) },
      async findFirst({ where, select }) {
        const r = t.updates.find((u) => match(u, where))
        if (!r) return null
        return pick(r, select)
      },
      async updateMany({ where, data }) { const rows = t.updates.filter((u) => match(u, where)); rows.forEach((r) => Object.assign(r, data)); return { count: rows.length } },
    },
    sampleMedia: { async updateMany({ where, data }) { const rows = t.media.filter((m) => match(m, where)); rows.forEach((r) => Object.assign(r, data)); return { count: rows.length } } },
    sampleNotification: {
      async findUnique({ where }) {
        const r = t.notifications.find((n) => (where.idempotencyKey ? n.idempotencyKey === where.idempotencyKey : n.id === where.id))
        return r ? clone(r) : null
      },
      async create({ data }) {
        if (t.notifications.some((n) => n.idempotencyKey === data.idempotencyKey)) throw dup('idempotencyKey')
        const r = { id: nid(), errorMessage: null, sentAt: new Date(), ...data }; t.notifications.push(r); return clone(r)
      },
      async update({ where, data }) { const r = t.notifications.find((n) => n.id === where.id); Object.assign(r, data); return clone(r) },
      async updateMany({ where, data }) { const rows = t.notifications.filter((n) => match(n, where)); rows.forEach((r) => Object.assign(r, data)); return { count: rows.length } },
    },
    adminUser: { async findMany() { return clone(t.admins) } },
    async $queryRawUnsafe(sql, year) {
      if (!/crafttrack_sample_number_sequences/.test(sql)) throw new Error('unexpected raw query')
      guard('allocate')
      let row = t.sequences.find((s) => s.year === year)
      if (!row) { row = { year, lastValue: 0 }; t.sequences.push(row) }
      row.lastValue += 1
      return [{ lastValue: row.lastValue }]
    },
  }

  // Minimal relation loading for the customer view's select tree.
  function withRelations(r, select) {
    if (!select) return clone(r)
    const out = {}
    for (const [k, v] of Object.entries(select)) {
      if (v === true) out[k] = clone(r[k])
      else if (k === 'stages') out.stages = t.sampleStages.filter((s) => s.sampleOrderId === r.id).sort((a, b) => a.sequence - b.sequence).map((s) => pick(s, v.select))
      else if (k === 'updates') {
        out.updates = t.updates.filter((u) => u.sampleOrderId === r.id && u.publishedAt != null).map((u) => {
          const o = pick(u, v.select)
          if (v.select.media) o.media = t.media.filter((m) => m.updateId === u.id && m.isPublished).map((m) => pick(m, v.select.media.select))
          return o
        })
      }
      else if (k === 'dispatch') { const d = t.dispatches.find((x) => x.sampleOrderId === r.id); out.dispatch = d ? pick(d, v.select) : null }
      else if (k === 'evaluation') { const e = t.evaluations.find((x) => x.sampleOrderId === r.id); out.evaluation = e ? pick(e, v.select) : null }
    }
    return out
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
