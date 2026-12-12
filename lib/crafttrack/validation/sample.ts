import { z } from 'zod'
import { customerRefSchema } from './customer'
import { SAMPLE_DECISIONS, SAMPLE_STAGE_KEYS } from '../samples/constants'

const optionalText = (max: number) => z.string().trim().max(max).nullable().optional()

export const sampleSpecFieldsSchema = z.object({
  productName: z.string().trim().min(1, 'Product name is required').max(200),
  productSlug: z.string().trim().min(1).max(100).nullable().optional(),
  category: optionalText(120),
  size: optionalText(80),
  quantity: z.number().int().min(1).max(10000).default(1),
  material: optionalText(120),
  colour: optionalText(120),
  designReference: optionalText(200),
  specificationNotes: optionalText(2000),
})

export const createSampleSchema = z.object({
  customer: customerRefSchema,
  ...sampleSpecFieldsSchema.shape,
})

export const updateSampleSchema = sampleSpecFieldsSchema.partial().extend({
  productName: z.string().trim().min(1).max(200).optional(),
})

export const advanceSampleStageSchema = z.object({
  toStage: z.enum(SAMPLE_STAGE_KEYS),
})

export const qualityCheckSchema = z
  .object({
    result: z.enum(['PASS', 'FAIL']),
    dimensionsOk: z.boolean(),
    colourOk: z.boolean(),
    finishOk: z.boolean(),
    packagingOk: z.boolean(),
    notes: z.string().trim().max(2000).nullable().optional(),
  })
  .refine((v) => v.result !== 'PASS' || (v.dimensionsOk && v.colourOk && v.finishOk && v.packagingOk), {
    message: 'A PASS result requires every individual check to pass.',
    path: ['result'],
  })

const httpsUrl = z
  .string()
  .trim()
  .max(500)
  .url()
  .refine((u) => u.startsWith('https://'), { message: 'Tracking link must start with https://' })

export const dispatchSchema = z.object({
  courierName: z.string().trim().min(1, 'Courier name is required').max(120),
  trackingNumber: z.string().trim().min(1, 'Tracking number is required').max(120),
  trackingUrl: httpsUrl.nullable().optional(),
  dispatchedAt: z.coerce.date(),
  estimatedDelivery: z.coerce.date().nullable().optional(),
  customerNote: z.string().trim().max(1000).nullable().optional(),
})

export const createSampleUpdateSchema = z.object({
  title: z.string().trim().min(1, 'Title is required').max(200),
  body: z.string().trim().min(1, 'Message is required').max(4000),
  stage: z.enum(SAMPLE_STAGE_KEYS).optional(),
  occurredAt: z.coerce.date().optional(),
})

export const editSampleUpdateSchema = createSampleUpdateSchema.partial()

/** The customer's final evaluation. `.strict()`: any field other than these
 * three is rejected, and `decision` accepts only APPROVED / NOT_APPROVED —
 * there is no revision / re-work option. Rating and feedback are optional. */
export const sampleEvaluationSchema = z
  .object({
    decision: z.enum(SAMPLE_DECISIONS),
    rating: z.number().int().min(1).max(5).nullable().optional(),
    feedback: z.string().trim().max(2000).nullable().optional(),
  })
  .strict()
