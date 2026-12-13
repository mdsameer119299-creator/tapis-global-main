import { resolveCustomerByEmail } from '../customer-email'
import { initialSampleStage, MAX_SAMPLE_ITEMS, stagesFor, sampleStageLabel, type SampleTypeName, type SampleWorkflowName } from './constants'
import { allocateSampleNumber } from './sample-number'
import { getSampleDb, type Deps } from './sample-types'

export type SampleItemInput = {
  sampleType: SampleTypeName
  customTypeLabel?: string | null
  productName: string
  category?: string | null
  specifications?: string | null
  quantityRequested: number
}

export type CreateSampleInput = {
  workflow: SampleWorkflowName
  customer: { mode: 'existing'; customerId: string } | { mode: 'new'; name: string; email: string }
  customerReference?: string | null
  notes?: string | null
  items: SampleItemInput[]
  actor: string
}

/** Creates a sample order, its items, its stage rows (6 or 3 depending on the workflow) and the creation
 * audit event in ONE transaction, together with allocating its TGI-SMP-YYYY-XXXXXX reference: either everything
 * exists afterwards or nothing does (and the number is not consumed). Sends no email. The year comes from
 * the creation timestamp that is also stored as createdAt. */
export async function createSampleOrder(input: CreateSampleInput, deps: Deps = {}) {
  if (input.items.length < 1 || input.items.length > MAX_SAMPLE_ITEMS) throw new Error(`A sample order needs 1 to ${MAX_SAMPLE_ITEMS} items`)
  const db = await getSampleDb(deps.db)
  const now = (deps.now ?? (() => new Date()))()

  return db.$transaction(async (tx) => {
    let customerId: string
    if (input.customer.mode === 'existing') {
      customerId = input.customer.customerId
    } else {
      // Same upsert-by-email behaviour as bulk order creation; an existing customer row is never modified.
      const c = await resolveCustomerByEmail(tx as never, { name: input.customer.name, email: input.customer.email })
      customerId = c.id
    }
    const customer = await tx.customer.findUniqueOrThrow({ where: { id: customerId }, select: { id: true, name: true, email: true, passwordHash: true } })

    const sampleNumber = await allocateSampleNumber(tx, now)
    const firstStage = initialSampleStage(input.workflow)

    const sample = await tx.sampleOrder.create({
      data: {
        sampleNumber,
        customerId: customer.id,
        workflow: input.workflow,
        customerReference: input.customerReference ?? null,
        notes: input.notes ?? null,
        currentStage: firstStage,
        createdAt: now,
      },
    })

    // One create per item (not createMany) so the new item ids come back in the SAME order as the input:
    // the admin form uses them to attach the optional per-item photographs right after creation.
    const items: Array<{ id: string }> = []
    for (const i of input.items) {
      const created = await tx.sampleItem.create({
        data: {
          sampleOrderId: sample.id,
          sampleType: i.sampleType,
          customTypeLabel: i.sampleType === 'CUSTOM' ? i.customTypeLabel ?? null : null,
          productName: i.productName,
          category: i.category ?? null,
          specifications: i.specifications ?? null,
          quantityRequested: i.quantityRequested,
        },
        select: { id: true },
      })
      items.push({ id: created.id })
    }

    await tx.sampleStage.createMany({
      data: stagesFor(input.workflow).map((stage) => ({
        sampleOrderId: sample.id,
        workflow: input.workflow,
        stage: stage.key,
        sequence: stage.sequence,
        status: stage.key === firstStage ? ('IN_PROGRESS' as const) : ('PENDING' as const),
        startedAt: stage.key === firstStage ? now : null,
      })),
    })

    await tx.sampleEvent.create({
      data: {
        sampleOrderId: sample.id,
        type: 'SAMPLE_CREATED',
        summary: `Sample order ${sampleNumber} created (${input.items.length} item${input.items.length === 1 ? '' : 's'}) — ${sampleStageLabel(input.workflow, firstStage)}`,
        toStage: firstStage,
        actor: input.actor,
        occurredAt: now,
      },
    })

    return { sample, customer, items }
  })
}
