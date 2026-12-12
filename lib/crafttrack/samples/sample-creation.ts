import type { Prisma } from '@prisma/client'
import { SAMPLE_STAGES } from './constants'
import { allocateSampleNumber } from './sample-number'

type TxClient = Prisma.TransactionClient

export type CreateSampleInput = {
  customer: { mode: 'existing'; customerId: string } | { mode: 'new'; name: string; email: string }
  productName: string
  productSlug?: string | null
  category?: string | null
  size?: string | null
  quantity?: number
  material?: string | null
  colour?: string | null
  designReference?: string | null
  specificationNotes?: string | null
  actor: string
}

type SampleDb = { $transaction: <T>(fn: (tx: TxClient) => Promise<T>) => Promise<T> }

/** Creates a sample order, its six stage rows and the creation audit event in
 * ONE transaction, together with allocating its TGI-SMP-YYYY-NNNN number:
 * either everything exists afterwards or nothing does (and the number is not
 * consumed). Sends no email. The year comes from the creation timestamp that is
 * also stored as createdAt. */
export async function createSampleOrder(input: CreateSampleInput, deps: { db?: SampleDb; now?: () => Date } = {}) {
  const db = deps.db ?? ((await import('@/lib/prisma')).prisma as unknown as SampleDb)
  const now = (deps.now ?? (() => new Date()))()

  return db.$transaction(async (tx) => {
    let customerId: string
    if (input.customer.mode === 'existing') {
      customerId = input.customer.customerId
    } else {
      // Same upsert-by-email behaviour as bulk order creation; an existing
      // customer row is never modified (update is empty).
      const customer = await tx.customer.upsert({
        where: { email: input.customer.email },
        update: {},
        create: { name: input.customer.name, email: input.customer.email },
      })
      customerId = customer.id
    }
    const customer = await tx.customer.findUniqueOrThrow({ where: { id: customerId }, select: { id: true, name: true, email: true } })

    const sampleNumber = await allocateSampleNumber(tx, now)

    const sample = await tx.sampleOrder.create({
      data: {
        sampleNumber,
        customerId: customer.id,
        productName: input.productName,
        productSlug: input.productSlug ?? null,
        category: input.category ?? null,
        size: input.size ?? null,
        quantity: input.quantity ?? 1,
        material: input.material ?? null,
        colour: input.colour ?? null,
        designReference: input.designReference ?? null,
        specificationNotes: input.specificationNotes ?? null,
        currentStage: 'ORDER_RECEIVED',
        createdAt: now,
      },
    })

    await tx.sampleStage.createMany({
      data: SAMPLE_STAGES.map((stage, index) => ({
        sampleOrderId: sample.id,
        stage: stage.key,
        sequence: stage.sequence,
        status: index === 0 ? ('IN_PROGRESS' as const) : ('PENDING' as const),
        startedAt: index === 0 ? now : null,
      })),
    })

    await tx.sampleEvent.create({
      data: {
        sampleOrderId: sample.id,
        type: 'SAMPLE_CREATED',
        summary: `Sample order ${sampleNumber} created`,
        toStage: 'ORDER_RECEIVED',
        visibleToCustomer: true,
        actor: input.actor,
        occurredAt: now,
      },
    })

    return { sample, customer }
  })
}
