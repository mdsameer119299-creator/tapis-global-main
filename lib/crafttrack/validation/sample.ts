import { z } from 'zod'
import { customerRefSchema } from './customer'
import { MAX_SAMPLE_ITEMS, SAMPLE_TYPES, SAMPLE_WORKFLOWS } from '../samples/constants'

const optionalText = (max: number) => z.string().trim().max(max).nullable().optional()
const optionalDate = z.preprocess((v) => (v === '' || v == null ? null : new Date(String(v))), z.date().nullable())
const requiredDate = z.preprocess((v) => (v === '' || v == null ? undefined : new Date(String(v))), z.date({ message: 'A valid date is required' }))
const httpsUrl = z.string().trim().max(500).url().refine((u) => u.startsWith('https://'), 'The tracking link must start with https://')

export const sampleItemSchema = z.object({
  sampleType: z.enum(SAMPLE_TYPES),
  customTypeLabel: optionalText(80),
  productName: z.string().trim().min(1, 'Give the sample a name').max(200),
  category: optionalText(120),
  specifications: optionalText(1000),
  quantityRequested: z.number().int().min(1).max(10000),
}).refine((i) => i.sampleType !== 'CUSTOM' || Boolean(i.customTypeLabel?.trim()), { message: 'Describe the custom sample type', path: ['customTypeLabel'] })

export const createSampleSchema = z.object({
  workflow: z.enum(SAMPLE_WORKFLOWS),
  customer: customerRefSchema,
  customerReference: optionalText(200),
  notes: optionalText(2000),
  items: z.array(sampleItemSchema).min(1).max(MAX_SAMPLE_ITEMS),
}).strict()

export const updateSampleOrderSchema = z.object({
  customerReference: optionalText(200),
  notes: optionalText(2000),
  workflow: z.enum(SAMPLE_WORKFLOWS).optional(),
}).strict()

export const updateSampleItemSchema = z.object({
  productName: z.string().trim().min(1).max(200).optional(),
  specifications: optionalText(1000),
  quantityRequested: z.number().int().min(1).max(10000).optional(),
}).strict()

export const advanceSampleStageSchema = z.object({
  toStage: z.enum(['ORDER_RECEIVED', 'PREPARATION', 'QUALITY_CHECK', 'READY_FOR_DISPATCH', 'DISPATCHED', 'CLIENT_EVALUATION', 'SAMPLES_BEING_SENT', 'READY_TO_DISPATCH']),
}).strict()

/** A basic Pass / Fail. No checklist. */
export const qualityCheckSchema = z.object({
  result: z.enum(['PASS', 'FAIL']),
  notes: optionalText(2000),
}).strict()

export const createSampleUpdateSchema = z.object({
  title: z.string().trim().min(1).max(200),
  body: z.string().trim().min(1).max(4000),
}).strict()

export const dispatchSchema = z.object({
  courierName: z.string().trim().min(1, 'Courier company is required').max(120),
  trackingNumber: z.string().trim().min(1, 'AWB / tracking number is required').max(120),
  trackingUrl: z.preprocess((v) => (v === '' ? null : v), httpsUrl.nullable().optional()),
  dispatchedAt: requiredDate,
  expectedDeliveryAt: optionalDate.optional(),
  customerNote: optionalText(1000),
  lines: z.array(z.object({ sampleItemId: z.string().min(1), quantity: z.number().int().min(1).max(10000) })).min(1).max(MAX_SAMPLE_ITEMS),
}).strict()

export const updateDispatchSchema = dispatchSchema.omit({ lines: true, dispatchedAt: true })

export const markDeliveredSchema = z.object({ actualDeliveryAt: requiredDate }).strict()

export const publishMediaSchema = z.object({ published: z.boolean() }).strict()

/** The customer's decision. `.strict()`: unknown fields (e.g. anything revision-like) are rejected. */
export const sampleEvaluationSchema = z.object({
  decision: z.enum(['APPROVED', 'NOT_APPROVED']),
  rating: z.number().int().min(1).max(5).nullable().optional(),
  feedback: z.string().trim().max(2000).nullable().optional(),
}).strict()
