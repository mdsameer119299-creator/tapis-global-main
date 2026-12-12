import {
  isDispatchedOrLater, itemProgress, reviewTitle, SAMPLE_TYPE_LABELS, SAMPLE_WORKFLOW_LABELS, sampleStageLabel, stagesFor,
  type SampleStageName, type SampleTypeName, type SampleWorkflowName,
} from './constants'

type Photo = { id: string; caption: string | null }
export type CustomerItemView = {
  id: string; name: string; typeLabel: string; description: string | null
  quantityRequested: number; quantityDispatched: number; quantityDelivered: number; quantityRemaining: number
  progressLabel: string; progressText: string; photos: Photo[]
}
export type CustomerUpdateView = { id: string; title: string; body: string; publishedAt: Date; stageLabel: string; photos: Photo[] }
export type CustomerDispatchView = {
  reference: string; courierName: string; trackingNumber: string; trackingUrl: string | null
  dispatchedAt: Date; expectedDeliveryAt: Date | null; deliveredAt: Date | null; note: string | null
  items: Array<{ name: string; quantity: number }>; documents: Photo[]
}

type ViewDb = { sampleOrder: { findMany: (args: never) => Promise<any[]>; findFirst: (args: never) => Promise<any | null> }; sampleMedia: { findFirst: (args: never) => Promise<any | null> } }
async function getDb(db?: ViewDb): Promise<ViewDb> {
  return db ?? ((await import('@/lib/prisma')).prisma as unknown as ViewDb)
}

/** Customer-facing queries. Rules that make these safe:
 *  - ownership is in the WHERE clause (`customerId`), so another customer's sample is simply "not found";
 *  - every field is allow-listed in `select`: internal notes, quality checks, audit events, notification log,
 *    uploader / publisher / recorder identities, storage paths and unpublished media are never selected;
 *  - courier details and courier receipts are shown only once the sample is Dispatched; item photographs and
 *    receipts only when the admin explicitly published them;
 *  - item-level progress is computed only from dispatches the customer can see. */

export async function listCustomerSamples(customerId: string, deps: { db?: ViewDb } = {}) {
  const db = await getDb(deps.db)
  const rows = await db.sampleOrder.findMany({
    where: { customerId },
    orderBy: { createdAt: 'desc' },
    select: { sampleNumber: true, workflow: true, currentStage: true, createdAt: true, closedAt: true, outcome: true, evaluationRequestedAt: true, items: { select: { id: true } } },
  } as never)
  return rows.map((r) => ({
    sampleNumber: r.sampleNumber as string,
    workflow: r.workflow as SampleWorkflowName,
    workflowLabel: SAMPLE_WORKFLOW_LABELS[r.workflow as SampleWorkflowName],
    stageLabel: sampleStageLabel(r.workflow, r.currentStage),
    itemCount: r.items.length as number,
    createdAt: r.createdAt as Date,
    closed: Boolean(r.closedAt),
    outcome: (r.outcome ?? null) as 'APPROVED' | 'NOT_APPROVED' | null,
    awaitingYourReview: Boolean(r.evaluationRequestedAt) && !r.closedAt,
  }))
}

export async function getCustomerSampleView(input: { customerId: string; sampleNumber: string }, deps: { db?: ViewDb } = {}) {
  const db = await getDb(deps.db)
  const s = await db.sampleOrder.findFirst({
    where: { sampleNumber: input.sampleNumber, customerId: input.customerId },
    select: {
      sampleNumber: true, workflow: true, currentStage: true, customerReference: true, createdAt: true,
      evaluationRequestedAt: true, closedAt: true, outcome: true,
      stages: { select: { stage: true, sequence: true, status: true, completedAt: true }, orderBy: { sequence: 'asc' } },
      items: {
        orderBy: { createdAt: 'asc' },
        select: {
          id: true, sampleType: true, customTypeLabel: true, productName: true, specifications: true, quantityRequested: true,
          media: { where: { kind: 'ITEM_PHOTO', isPublished: true }, orderBy: { sortOrder: 'asc' }, select: { id: true, caption: true } },
        },
      },
      updates: {
        where: { publishedAt: { not: null } }, orderBy: { occurredAt: 'desc' },
        select: { id: true, stage: true, title: true, body: true, publishedAt: true, media: { where: { isPublished: true }, orderBy: { sortOrder: 'asc' }, select: { id: true, caption: true } } },
      },
      dispatches: {
        orderBy: { dispatchNumber: 'asc' },
        select: {
          id: true, reference: true, courierName: true, trackingNumber: true, trackingUrl: true, dispatchedAt: true, expectedDeliveryAt: true, actualDeliveryAt: true, customerNote: true,
          items: { select: { sampleItemId: true, quantity: true } },
          media: { where: { kind: 'COURIER_DOCUMENT', isPublished: true }, orderBy: { sortOrder: 'asc' }, select: { id: true, caption: true } },
        },
      },
      evaluation: { select: { decision: true, rating: true, feedback: true, submittedAt: true } },
    },
  } as never)
  if (!s) return null

  const workflow = s.workflow as SampleWorkflowName
  const stage = s.currentStage as SampleStageName
  const dispatchVisible = isDispatchedOrLater(workflow, stage)
  const dispatches: any[] = dispatchVisible ? s.dispatches : []

  const sentByItem = new Map<string, { dispatched: number; delivered: number }>()
  for (const d of dispatches) for (const l of d.items) {
    const cur = sentByItem.get(l.sampleItemId) ?? { dispatched: 0, delivered: 0 }
    cur.dispatched += l.quantity
    if (d.actualDeliveryAt) cur.delivered += l.quantity
    sentByItem.set(l.sampleItemId, cur)
  }
  const nameByItem = new Map<string, string>(s.items.map((i: any) => [i.id, i.productName]))

  const items: CustomerItemView[] = s.items.map((i: any) => {
    const sent = sentByItem.get(i.id) ?? { dispatched: 0, delivered: 0 }
    const progress = itemProgress({ requested: i.quantityRequested, dispatched: sent.dispatched, delivered: sent.delivered })
    return {
      id: i.id as string,
      name: i.productName as string,
      typeLabel: i.sampleType === 'CUSTOM' && i.customTypeLabel ? (i.customTypeLabel as string) : SAMPLE_TYPE_LABELS[i.sampleType as SampleTypeName],
      description: (i.specifications ?? null) as string | null,
      quantityRequested: i.quantityRequested as number,
      quantityDispatched: sent.dispatched,
      quantityDelivered: sent.delivered,
      quantityRemaining: progress.remaining,
      progressLabel: progress.label,
      progressText: progress.text,
      photos: i.media.map((m: any) => ({ id: m.id as string, caption: (m.caption ?? null) as string | null })),
    }
  })

  const canReview = Boolean(s.evaluationRequestedAt) && !s.closedAt
  return {
    sampleNumber: s.sampleNumber as string,
    workflow,
    workflowLabel: SAMPLE_WORKFLOW_LABELS[workflow],
    reviewTitle: reviewTitle(workflow),
    customerReference: (s.customerReference ?? null) as string | null,
    createdAt: s.createdAt as Date,
    currentStage: stage,
    currentStageLabel: sampleStageLabel(workflow, stage),
    // Only the stages of THIS workflow are ever returned (three for Ready Sample Dispatch).
    stages: stagesFor(workflow).map((def) => {
      const row = s.stages.find((x: any) => x.stage === def.key)
      return { key: def.key, label: def.label, description: def.description, status: (row?.status ?? 'PENDING') as 'PENDING' | 'IN_PROGRESS' | 'COMPLETE', completedAt: (row?.completedAt ?? null) as Date | null }
    }),
    items,
    updates: (s.updates as any[]).map((u): CustomerUpdateView => ({ id: u.id as string, title: u.title as string, body: u.body as string, publishedAt: u.publishedAt as Date, stageLabel: sampleStageLabel(workflow, u.stage), photos: u.media.map((m: any): Photo => ({ id: m.id as string, caption: (m.caption ?? null) as string | null })) })),
    dispatches: dispatches.map((d): CustomerDispatchView => ({
      reference: d.reference as string, courierName: d.courierName as string, trackingNumber: d.trackingNumber as string, trackingUrl: (d.trackingUrl ?? null) as string | null,
      dispatchedAt: d.dispatchedAt as Date, expectedDeliveryAt: (d.expectedDeliveryAt ?? null) as Date | null, deliveredAt: (d.actualDeliveryAt ?? null) as Date | null, note: (d.customerNote ?? null) as string | null,
      items: d.items.map((l: any) => ({ name: nameByItem.get(l.sampleItemId) ?? 'Sample', quantity: l.quantity as number })),
      documents: d.media.map((m: any) => ({ id: m.id as string, caption: (m.caption ?? null) as string | null })),
    })),
    canReview,
    closed: Boolean(s.closedAt),
    evaluation: s.evaluation ? { decision: s.evaluation.decision as 'APPROVED' | 'NOT_APPROVED', rating: (s.evaluation.rating ?? null) as number | null, feedback: (s.evaluation.feedback ?? null) as string | null, submittedAt: s.evaluation.submittedAt as Date } : null,
  }
}

/** Resolves a media id to its private storage path ONLY if this customer may see it right now; otherwise null (the route answers 404). */
export async function getCustomerVisibleSampleMediaPath(input: { customerId: string; mediaId: string }, deps: { db?: ViewDb } = {}): Promise<string | null> {
  const db = await getDb(deps.db)
  const m = await db.sampleMedia.findFirst({
    where: { id: input.mediaId, isPublished: true, sampleOrder: { customerId: input.customerId } },
    select: { blobPath: true, kind: true, update: { select: { publishedAt: true } }, sampleOrder: { select: { workflow: true, currentStage: true } } },
  } as never)
  if (!m) return null
  if (m.kind === 'UPDATE_PHOTO' && !m.update?.publishedAt) return null
  if (m.kind === 'COURIER_DOCUMENT' && !isDispatchedOrLater(m.sampleOrder.workflow, m.sampleOrder.currentStage)) return null
  return m.blobPath as string
}
