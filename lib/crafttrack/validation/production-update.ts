import { z } from 'zod'

const fields = {
  title: z.string().trim().min(1, 'Update title is required').max(160),
  body: z.string().trim().min(1, 'Update description is required').max(4000),
  occurredAt: z.coerce.date().optional(),
  nextMilestone: z.string().trim().max(180).nullable().optional(),
  estimatedAt: z.coerce.date().nullable().optional(),
}

export const createProductionUpdateSchema = z.object(fields)
export const updateProductionUpdateSchema = z.object(fields)
