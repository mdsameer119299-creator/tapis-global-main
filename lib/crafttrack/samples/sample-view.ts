import type { PrismaClient } from '@prisma/client'
import { sampleStageSequence, type SampleStageName } from './constants'

type ViewDb = Pick<PrismaClient, 'sampleOrder'>

async function getDb(db?: ViewDb): Promise<ViewDb> {
  return db ?? ((await import('@/lib/prisma')).prisma as unknown as ViewDb)
}

/** Customer-facing reads. Two rules hold for every query in this file:
 *  1. Ownership is part of the WHERE clause (customerId), so another customer's
 *     sample is never loaded, let alone filtered after the fact.
 *  2. Fields are chosen with an explicit allow-list `select`. Internal quality
 *     checks, event/audit history, draft updates, unpublished photos, admin
 *     emails and notifications are never selected. */
export async function listCustomerSamples(customerId: string, deps: { db?: ViewDb } = {}) {
  const db = await getDb(deps.db)
  return db.sampleOrder.findMany({
    where: { customerId },
    orderBy: { createdAt: 'desc' },
    select: { sampleNumber: true, productName: true, currentStage: true, closedAt: true, outcome: true, createdAt: true },
  })
}

export async function getCustomerSampleView(input: { customerId: string; sampleNumber: string }, deps: { db?: ViewDb } = {}) {
  const db = await getDb(deps.db)
  const sample = await db.sampleOrder.findFirst({
    where: { customerId: input.customerId, sampleNumber: input.sampleNumber },
    select: {
      id: true,
      sampleNumber: true,
      productName: true,
      category: true,
      size: true,
      quantity: true,
      material: true,
      colour: true,
      designReference: true,
      specificationNotes: true,
      currentStage: true,
      closedAt: true,
      outcome: true,
      createdAt: true,
      stages: {
        orderBy: { sequence: 'asc' },
        select: { stage: true, sequence: true, status: true, startedAt: true, completedAt: true },
      },
      updates: {
        where: { publishedAt: { not: null } },
        orderBy: { occurredAt: 'desc' },
        select: {
          id: true,
          stage: true,
          title: true,
          body: true,
          occurredAt: true,
          publishedAt: true,
          media: {
            where: { isPublished: true },
            orderBy: { sortOrder: 'asc' },
            select: { id: true, caption: true },
          },
        },
      },
      dispatch: {
        select: { courierName: true, trackingNumber: true, trackingUrl: true, dispatchedAt: true, estimatedDelivery: true, customerNote: true },
      },
      evaluation: { select: { decision: true, rating: true, feedback: true, submittedAt: true } },
    },
  })
  if (!sample) return null

  const { id: _id, dispatch, ...rest } = sample
  const stage = sample.currentStage as SampleStageName
  // Courier details are shown only once the sample has actually been dispatched.
  const dispatchVisible = sampleStageSequence(stage) >= sampleStageSequence('DISPATCHED')
  return {
    ...rest,
    dispatch: dispatchVisible ? dispatch : null,
    canEvaluate: stage === 'CLIENT_EVALUATION' && !sample.closedAt && !sample.evaluation,
  }
}

export type CustomerSampleView = NonNullable<Awaited<ReturnType<typeof getCustomerSampleView>>>
