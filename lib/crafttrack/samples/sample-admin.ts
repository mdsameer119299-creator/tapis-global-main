import { evaluationReadiness } from './constants'

type AdminDb = { sampleOrder: { findMany: (a: never) => Promise<any[]>; findUnique: (a: never) => Promise<any | null> } }
async function getDb(db?: AdminDb): Promise<AdminDb> {
  return db ?? ((await import('@/lib/prisma')).prisma as unknown as AdminDb)
}

export async function listAdminSamples(deps: { db?: AdminDb } = {}) {
  const db = await getDb(deps.db)
  return db.sampleOrder.findMany({
    orderBy: { createdAt: 'desc' },
    select: {
      id: true, sampleNumber: true, workflow: true, currentStage: true, createdAt: true, closedAt: true, outcome: true, evaluationRequestedAt: true,
      customer: { select: { name: true, email: true } },
      items: { select: { quantityRequested: true, quantityDispatched: true } },
    },
  } as never)
}

/** Everything the admin workspace shows, including internal data (quality checks, events, notification log). Admin-only. */
export async function getAdminSampleDetail(id: string, deps: { db?: AdminDb } = {}) {
  const db = await getDb(deps.db)
  const s = await db.sampleOrder.findUnique({
    where: { id },
    include: {
      customer: { select: { id: true, name: true, email: true } },
      items: { orderBy: { createdAt: 'asc' }, include: { media: { where: { kind: 'ITEM_PHOTO' }, orderBy: { sortOrder: 'asc' } } } },
      stages: { orderBy: { sequence: 'asc' } },
      qualityChecks: { orderBy: [{ checkedAt: 'desc' }, { id: 'desc' }] },
      updates: { orderBy: { occurredAt: 'desc' }, include: { media: { orderBy: { sortOrder: 'asc' } } } },
      dispatches: { orderBy: { dispatchNumber: 'asc' }, include: { items: { include: { sampleItem: { select: { productName: true } } } }, media: { orderBy: { sortOrder: 'asc' } } } },
      evaluation: true,
      events: { orderBy: { occurredAt: 'desc' }, take: 50 },
      notifications: { orderBy: { attemptedAt: 'desc' }, take: 50 },
    },
  } as never)
  if (!s) return null
  return { ...s, readiness: evaluationReadiness(s.items, s.dispatches) }
}
