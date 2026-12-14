-- Repair production-order notification engagement fields and admin open-delivery queue.
-- Idempotent: safe when the columns/type/table already exist.
DO $$ BEGIN
  CREATE TYPE "EmailOpenDeliveryStatus" AS ENUM ('PENDING', 'SENDING', 'SENT', 'FAILED');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE public.crafttrack_notifications
  ADD COLUMN IF NOT EXISTS "openedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "lastOpenedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "openCount" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "adminOpenNotifiedAt" TIMESTAMP(3);

CREATE TABLE IF NOT EXISTS public.crafttrack_email_open_deliveries (
  "id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "notificationId" TEXT NOT NULL,
  "adminUserId" TEXT NOT NULL,
  "status" "EmailOpenDeliveryStatus" NOT NULL DEFAULT 'PENDING',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "availableAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "sentAt" TIMESTAMP(3),
  "lastError" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "crafttrack_email_open_deliveries_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "crafttrack_email_open_deliveries_adminUserId_fkey"
    FOREIGN KEY ("adminUserId") REFERENCES public.crafttrack_admin_users("id")
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "crafttrack_email_open_deliveries_kind_notificationId_adminUserId_key"
  ON public.crafttrack_email_open_deliveries ("kind", "notificationId", "adminUserId");
CREATE INDEX IF NOT EXISTS "crafttrack_email_open_deliveries_status_availableAt_idx"
  ON public.crafttrack_email_open_deliveries ("status", "availableAt");
