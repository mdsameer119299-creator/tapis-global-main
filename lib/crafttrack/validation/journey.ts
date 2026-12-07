import { z } from 'zod'

export const journeyFieldsSchema = z.object({
  productName: z.string().trim().min(1, 'Product name is required').max(200),
  productSlug: z.string().trim().min(1).max(100).nullable().optional(),
  journeyTemplateId: z.string().min(1, 'Select a journey template'),
  category: z.string().trim().max(120).nullable().optional(),
  size: z.string().trim().max(80).nullable().optional(),
  quantity: z.number().int().min(1).max(10000).default(1),
  material: z.string().trim().max(120).nullable().optional(),
  colour: z.string().trim().max(120).nullable().optional(),
  designReference: z.string().trim().max(200).nullable().optional(),
  specificationNotes: z.string().trim().max(2000).nullable().optional(),
})

export const addJourneySchema = journeyFieldsSchema

export const updateJourneySchema = z.object({
  productName: z.string().trim().min(1).max(200),
  productSlug: z.string().trim().min(1).max(100).nullable().optional(),
  category: z.string().trim().max(120).nullable().optional(),
  size: z.string().trim().max(80).nullable().optional(),
  quantity: z.number().int().min(1).max(10000).default(1),
  material: z.string().trim().max(120).nullable().optional(),
  colour: z.string().trim().max(120).nullable().optional(),
  designReference: z.string().trim().max(200).nullable().optional(),
  specificationNotes: z.string().trim().max(2000).nullable().optional(),
})

export const currentStageSchema = z.object({
  stageId: z.string().min(1),
})
