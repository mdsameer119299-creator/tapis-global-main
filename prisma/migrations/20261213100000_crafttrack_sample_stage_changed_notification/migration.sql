-- Add a dedicated notification type for successful sample stage transitions.
-- Existing rows and enum values remain unchanged.
ALTER TYPE "SampleNotificationType" ADD VALUE IF NOT EXISTS 'STAGE_CHANGED';
