-- Repair notification engagement columns omitted from the original tracking migration.
-- Safe to run in environments where either column already exists.
ALTER TABLE "crafttrack_sample_notifications"
  ADD COLUMN IF NOT EXISTS "lastOpenedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "adminOpenNotifiedAt" TIMESTAMP(3);
