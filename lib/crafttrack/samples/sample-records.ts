import { MAX_SAMPLE_ITEMS, type SampleTypeName } from './constants'
import type { SampleItemInput } from './sample-creation'
import { failure, getSampleDb, type Deps, type Failure } from './sample-types'

// ── items ─────────────────────────────────────────────────────────────────────
export type ItemResult = { ok: true; itemId: string } | Failure<'NOT_FOUND' | 'CLOSED' | 'LOCKED' | 'INVALID' | 'LIMIT'>

/** Add another sample item. Allowed while the sample is open and evaluation has not been enabled. */
export async function addSampleItem(input: { sampleOrderId: string; item: SampleItemInput; actor: string }, deps: Deps = {}): Promise<ItemResult> {
  if (!input.item.productName.trim()) return failure('INVALID', 'Give the sample a name.')
  if (!Number.isInteger(input.item.quantityRequested) || input.item.quantityRequested < 1) return failure('INVALID', 'Quantity must be a whole number of at least 1.')
  const db = await getSampleDb(deps.db)
  return db.$transaction(async (tx): Promise<ItemResult> => {
    const sample = await tx.sampleOrder.findUnique({ where: { id: input.sampleOrderId }, select: { id: true, closedAt: true, evaluationRequestedAt: true } })
    if (!sample) return failure('NOT_FOUND', 'Sample order not found.')
    if (sample.closedAt) return failure('CLOSED', 'This sample is closed.')
    if (sample.evaluationRequestedAt) return failure('LOCKED', 'Evaluation is enabled, so items can no longer be added.')
    if ((await tx.sampleItem.count({ where: { sampleOrderId: sample.id } })) >= MAX_SAMPLE_ITEMS) return failure('LIMIT', `A sample order can have at most ${MAX_SAMPLE_ITEMS} items.`)
    const i = input.item
    const created = await tx.sampleItem.create({
      data: { sampleOrderId: sample.id, sampleType: i.sampleType as SampleTypeName, customTypeLabel: i.sampleType === 'CUSTOM' ? i.customTypeLabel ?? null : null, productName: i.productName.trim(), category: i.category ?? null, specifications: i.specifications ?? null, quantityRequested: i.quantityRequested },
    })
    return { ok: true, itemId: created.id }
  })
}

/** Edit an item's name / description / requested quantity. The requested quantity can never go below what was already dispatched. */
export async function updateSampleItem(
  input: { sampleOrderId: string; itemId: string; productName?: string; specifications?: string | null; quantityRequested?: number },
  deps: Deps = {},
): Promise<ItemResult> {
  const db = await getSampleDb(deps.db)
  return db.$transaction(async (tx): Promise<ItemResult> => {
    const sample = await tx.sampleOrder.findUnique({ where: { id: input.sampleOrderId }, select: { id: true, closedAt: true, evaluationRequestedAt: true } })
    if (!sample) return failure('NOT_FOUND', 'Sample order not found.')
    if (sample.closedAt) return failure('CLOSED', 'This sample is closed.')
    if (sample.evaluationRequestedAt) return failure('LOCKED', 'Evaluation is enabled, so items can no longer change.')
    const item = await tx.sampleItem.findFirst({ where: { id: input.itemId, sampleOrderId: sample.id }, select: { id: true, quantityDispatched: true } })
    if (!item) return failure('NOT_FOUND', 'Item not found.')
    const data: Record<string, unknown> = {}
    if (input.productName !== undefined) { if (!input.productName.trim()) return failure('INVALID', 'Give the sample a name.'); data.productName = input.productName.trim() }
    if (input.specifications !== undefined) data.specifications = input.specifications
    if (input.quantityRequested !== undefined) {
      if (!Number.isInteger(input.quantityRequested) || input.quantityRequested < Math.max(1, item.quantityDispatched)) return failure('INVALID', `Quantity cannot be lower than the ${item.quantityDispatched} already dispatched.`)
      data.quantityRequested = input.quantityRequested
    }
    // Guarded: the CHECK constraint (dispatched <= requested) backs this up if a dispatch lands concurrently.
    await tx.sampleItem.updateMany({ where: { id: item.id, sampleOrderId: sample.id }, data })
    return { ok: true, itemId: item.id }
  })
}

// ── quality check (six-stage workflow only) ───────────────────────────────────
export type QualityResult = { ok: true; checkId: string } | Failure<'NOT_FOUND' | 'CLOSED' | 'WRONG_WORKFLOW' | 'WRONG_STAGE' | 'INVALID'>

/** A basic Pass / Fail with an optional note. Only for the six-stage workflow, only while it is at Quality Check. */
export async function recordQualityCheck(input: { sampleOrderId: string; result: 'PASS' | 'FAIL'; notes?: string | null; actor: string }, deps: Deps = {}): Promise<QualityResult> {
  if (input.result !== 'PASS' && input.result !== 'FAIL') return failure('INVALID', 'Choose Pass or Fail.')
  const db = await getSampleDb(deps.db)
  const now = (deps.now ?? (() => new Date()))()
  return db.$transaction(async (tx): Promise<QualityResult> => {
    const sample = await tx.sampleOrder.findUnique({ where: { id: input.sampleOrderId }, select: { id: true, workflow: true, currentStage: true, closedAt: true } })
    if (!sample) return failure('NOT_FOUND', 'Sample order not found.')
    if (sample.closedAt) return failure('CLOSED', 'This sample is closed.')
    if (sample.workflow !== 'CUSTOMER_REQUEST') return failure('WRONG_WORKFLOW', 'Ready Sample Dispatch has no quality-check step.')
    if (sample.currentStage !== 'QUALITY_CHECK') return failure('WRONG_STAGE', 'Quality checks are recorded while the sample is at the Quality Check stage.')
    const check = await tx.sampleQualityCheck.create({ data: { sampleOrderId: sample.id, result: input.result, notes: input.notes?.trim() || null, checkedBy: input.actor, checkedAt: now } })
    await tx.sampleEvent.create({ data: { sampleOrderId: sample.id, type: 'QUALITY_CHECK_RECORDED', summary: `Quality check: ${input.result === 'PASS' ? 'Pass' : 'Fail'}`, actor: input.actor, occurredAt: now } })
    return { ok: true, checkId: check.id }
  })
}

// ── progress updates (six-stage workflow only) ────────────────────────────────
export type UpdateResult = { ok: true; updateId: string } | Failure<'NOT_FOUND' | 'CLOSED' | 'WRONG_WORKFLOW' | 'INVALID' | 'ALREADY_PUBLISHED'>

export async function createSampleUpdate(input: { sampleOrderId: string; title: string; body: string }, deps: Deps = {}): Promise<UpdateResult> {
  if (!input.title.trim() || !input.body.trim()) return failure('INVALID', 'A title and a message are required.')
  const db = await getSampleDb(deps.db)
  return db.$transaction(async (tx): Promise<UpdateResult> => {
    const sample = await tx.sampleOrder.findUnique({ where: { id: input.sampleOrderId }, select: { id: true, workflow: true, currentStage: true, closedAt: true } })
    if (!sample) return failure('NOT_FOUND', 'Sample order not found.')
    if (sample.closedAt) return failure('CLOSED', 'This sample is closed.')
    if (sample.workflow !== 'CUSTOMER_REQUEST') return failure('WRONG_WORKFLOW', 'Progress updates belong to the Customer Sample Request workflow.')
    const u = await tx.sampleUpdate.create({ data: { sampleOrderId: sample.id, stage: sample.currentStage, title: input.title.trim(), body: input.body.trim() } })
    return { ok: true, updateId: u.id }
  })
}

/** Publishes a draft update and its uploaded photos (customers see nothing before this). Compare-and-set on publishedAt:null. */
export async function publishSampleUpdate(input: { sampleOrderId: string; updateId: string; actor: string }, deps: Deps = {}): Promise<UpdateResult> {
  const db = await getSampleDb(deps.db)
  const now = (deps.now ?? (() => new Date()))()
  return db.$transaction(async (tx): Promise<UpdateResult> => {
    const update = await tx.sampleUpdate.findFirst({ where: { id: input.updateId, sampleOrderId: input.sampleOrderId }, select: { id: true, publishedAt: true } })
    if (!update) return failure('NOT_FOUND', 'Update not found.')
    if (update.publishedAt) return failure('ALREADY_PUBLISHED', 'This update is already published.')
    const res = await tx.sampleUpdate.updateMany({ where: { id: update.id, publishedAt: null }, data: { publishedAt: now, publishedBy: input.actor } })
    if (res.count !== 1) return failure('ALREADY_PUBLISHED', 'This update is already published.')
    await tx.sampleMedia.updateMany({ where: { updateId: update.id, isPublished: false }, data: { isPublished: true, publishedAt: now, publishedBy: input.actor } })
    await tx.sampleEvent.create({ data: { sampleOrderId: input.sampleOrderId, type: 'UPDATE_PUBLISHED', summary: 'Progress update published', actor: input.actor, occurredAt: now } })
    return { ok: true, updateId: update.id }
  })
}

// ── media (update photos, item photographs, courier receipts) ─────────────────
export type MediaTarget =
  | { kind: 'UPDATE_PHOTO'; updateId: string }
  | { kind: 'ITEM_PHOTO'; sampleItemId: string }
  | { kind: 'COURIER_DOCUMENT'; dispatchId: string }

export type MediaResult = { ok: true; mediaId: string } | Failure<'NOT_FOUND' | 'CLOSED' | 'WRONG_WORKFLOW'>

/** Registers an already-stored private file against a parent that belongs to THIS sample order. Always created
 * UNPUBLISHED (customer-invisible). Stored via the media-storage abstraction; only the opaque blobPath is recorded. */
export async function registerSampleMedia(input: { sampleOrderId: string; target: MediaTarget; blobPath: string; caption?: string | null; actor: string }, deps: Deps = {}): Promise<MediaResult> {
  const db = await getSampleDb(deps.db)
  return db.$transaction(async (tx): Promise<MediaResult> => {
    const sample = await tx.sampleOrder.findUnique({ where: { id: input.sampleOrderId }, select: { id: true, workflow: true, closedAt: true } })
    if (!sample) return failure('NOT_FOUND', 'Sample order not found.')
    if (sample.closedAt) return failure('CLOSED', 'This sample is closed.')
    const t = input.target
    const data: Record<string, unknown> = { sampleOrderId: sample.id, kind: t.kind, blobPath: input.blobPath, caption: input.caption?.trim().slice(0, 300) || null, uploadedBy: input.actor }
    if (t.kind === 'UPDATE_PHOTO') {
      if (sample.workflow !== 'CUSTOMER_REQUEST') return failure('WRONG_WORKFLOW', 'Progress updates belong to the Customer Sample Request workflow.')
      if (!(await tx.sampleUpdate.findFirst({ where: { id: t.updateId, sampleOrderId: sample.id }, select: { id: true } }))) return failure('NOT_FOUND', 'Update not found.')
      data.updateId = t.updateId
    } else if (t.kind === 'ITEM_PHOTO') {
      if (!(await tx.sampleItem.findFirst({ where: { id: t.sampleItemId, sampleOrderId: sample.id }, select: { id: true } }))) return failure('NOT_FOUND', 'Item not found.')
      data.sampleItemId = t.sampleItemId
    } else {
      if (!(await tx.sampleDispatch.findFirst({ where: { id: t.dispatchId, sampleOrderId: sample.id }, select: { id: true } }))) return failure('NOT_FOUND', 'Dispatch not found.')
      data.dispatchId = t.dispatchId
    }
    const media = await tx.sampleMedia.create({ data: data as never })
    return { ok: true, mediaId: media.id }
  })
}

/** The explicit admin action that makes a photograph or courier receipt customer-visible (or hides it again). */
export async function setSampleMediaPublished(input: { sampleOrderId: string; mediaId: string; published: boolean; actor: string }, deps: Deps = {}): Promise<MediaResult> {
  const db = await getSampleDb(deps.db)
  const now = (deps.now ?? (() => new Date()))()
  return db.$transaction(async (tx): Promise<MediaResult> => {
    const media = await tx.sampleMedia.findFirst({ where: { id: input.mediaId, sampleOrderId: input.sampleOrderId }, select: { id: true } })
    if (!media) return failure('NOT_FOUND', 'File not found.')
    await tx.sampleMedia.updateMany({
      where: { id: media.id, sampleOrderId: input.sampleOrderId },
      data: input.published ? { isPublished: true, publishedAt: now, publishedBy: input.actor } : { isPublished: false, publishedAt: null, publishedBy: null },
    })
    if (input.published) await tx.sampleEvent.create({ data: { sampleOrderId: input.sampleOrderId, type: 'MEDIA_PUBLISHED', summary: 'A photo or document was made visible to the customer', actor: input.actor, occurredAt: now } })
    return { ok: true, mediaId: media.id }
  })
}

export type RemoveMediaResult = { ok: true; blobPath: string } | Failure<'NOT_FOUND' | 'CLOSED'>

/** Removes an ITEM photograph (never a progress-update photo or a courier receipt: those have their own rules).
 * Allowed whether or not it was published; a removed photograph is no longer visible to anyone. Returns the stored
 * path so the caller can delete the underlying private file (best effort: the row is gone either way, and every
 * read goes through the row). The sample must belong to this order and must not be closed. */
export async function removeSampleItemPhoto(input: { sampleOrderId: string; mediaId: string; actor: string }, deps: Deps = {}): Promise<RemoveMediaResult> {
  const db = await getSampleDb(deps.db)
  return db.$transaction(async (tx): Promise<RemoveMediaResult> => {
    const sample = await tx.sampleOrder.findUnique({ where: { id: input.sampleOrderId }, select: { id: true, closedAt: true } })
    if (!sample) return failure('NOT_FOUND', 'Sample order not found.')
    if (sample.closedAt) return failure('CLOSED', 'This sample is closed.')
    const media = await tx.sampleMedia.findFirst({ where: { id: input.mediaId, sampleOrderId: sample.id, kind: 'ITEM_PHOTO' }, select: { id: true, blobPath: true } })
    if (!media) return failure('NOT_FOUND', 'Photograph not found.')
    const gone = await tx.sampleMedia.deleteMany({ where: { id: media.id, sampleOrderId: sample.id, kind: 'ITEM_PHOTO' } })
    if (gone.count !== 1) return failure('NOT_FOUND', 'Photograph not found.')
    return { ok: true, blobPath: media.blobPath as string }
  })
}
