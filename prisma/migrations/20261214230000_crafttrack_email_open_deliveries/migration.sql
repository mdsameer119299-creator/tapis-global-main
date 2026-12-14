-- Per-admin delivery tracking for "Open detected" notices.
-- Additive only: one new enum, one new table. Touches no existing table or row.
-- Requires 20261214200000_crafttrack_email_open_notification (adminOpenNotifiedAt) to be applied first.

CREATE TYPE "EmailOpenDeliveryStatus" AS ENUM ('PENDING', 'SENDING', 'SENT', 'FAILED');

CREATE TABLE "crafttrack_email_open_deliveries" (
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
  CONSTRAINT "crafttrack_email_open_deliveries_kind_check" CHECK ("kind" IN ('sample', 'production'))
);

CREATE UNIQUE INDEX "crafttrack_email_open_deliveries_kind_notificationId_adminUserId_key"
  ON "crafttrack_email_open_deliveries"("kind", "notificationId", "adminUserId");
CREATE INDEX "crafttrack_email_open_deliveries_status_availableAt_idx"
  ON "crafttrack_email_open_deliveries"("status", "availableAt");

ALTER TABLE "crafttrack_email_open_deliveries"
  ADD CONSTRAINT "crafttrack_email_open_deliveries_adminUserId_fkey"
  FOREIGN KEY ("adminUserId") REFERENCES "crafttrack_admin_users"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

-- Same protection as every other CraftTrack table: no Data API access, RLS on.
REVOKE ALL ON TABLE "crafttrack_email_open_deliveries" FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE "crafttrack_email_open_deliveries" FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE "crafttrack_email_open_deliveries" FROM authenticated;
  END IF;
END $$;

ALTER TABLE "crafttrack_email_open_deliveries" ENABLE ROW LEVEL SECURITY;
