-- CraftTrack production updates, structured product specifications and email delivery records.
-- Additive only: existing customer/order/journey rows remain unchanged.

ALTER TABLE "crafttrack_journeys"
  ADD COLUMN "category" TEXT,
  ADD COLUMN "size" TEXT,
  ADD COLUMN "quantity" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "material" TEXT,
  ADD COLUMN "colour" TEXT,
  ADD COLUMN "designReference" TEXT,
  ADD COLUMN "specificationNotes" TEXT;

ALTER TYPE "NotificationType" ADD VALUE 'CUSTOMER_WELCOME';
ALTER TYPE "NotificationType" ADD VALUE 'ORDER_SUMMARY';
ALTER TYPE "NotificationType" ADD VALUE 'PRODUCTION_UPDATE';
ALTER TYPE "StageEventType" ADD VALUE 'PRODUCTION_UPDATE_PUBLISHED';
ALTER TYPE "NotificationStatus" ADD VALUE 'PENDING';

CREATE TABLE "crafttrack_production_updates" (
  "id" TEXT NOT NULL,
  "stageId" TEXT NOT NULL,
  "draftTitle" TEXT NOT NULL,
  "draftBody" TEXT NOT NULL,
  "draftOccurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "draftNextMilestone" TEXT,
  "draftEstimatedAt" TIMESTAMP(3),
  "publishedTitle" TEXT,
  "publishedBody" TEXT,
  "publishedOccurredAt" TIMESTAMP(3),
  "publishedNextMilestone" TEXT,
  "publishedEstimatedAt" TIMESTAMP(3),
  "publishedAt" TIMESTAMP(3),
  "publishedBy" TEXT,
  "version" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "crafttrack_production_updates_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "crafttrack_production_update_media" (
  "id" TEXT NOT NULL,
  "updateId" TEXT NOT NULL,
  "blobPath" TEXT NOT NULL,
  "caption" TEXT,
  "sortOrder" INTEGER NOT NULL DEFAULT 0,
  "isPublished" BOOLEAN NOT NULL DEFAULT false,
  "uploadedBy" TEXT,
  "uploadedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "crafttrack_production_update_media_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "crafttrack_notifications"
  ADD COLUMN "productionUpdateId" TEXT,
  ADD COLUMN "subject" TEXT,
  ADD COLUMN "idempotencyKey" TEXT;

CREATE UNIQUE INDEX "crafttrack_notifications_idempotencyKey_key"
  ON "crafttrack_notifications"("idempotencyKey");
CREATE INDEX "crafttrack_notifications_productionUpdateId_idx"
  ON "crafttrack_notifications"("productionUpdateId");
CREATE INDEX "crafttrack_production_updates_stageId_idx"
  ON "crafttrack_production_updates"("stageId");
CREATE INDEX "crafttrack_production_updates_stageId_publishedAt_draftOccurredAt_idx"
  ON "crafttrack_production_updates"("stageId", "publishedAt", "draftOccurredAt");
CREATE INDEX "crafttrack_production_update_media_updateId_idx"
  ON "crafttrack_production_update_media"("updateId");

ALTER TABLE "crafttrack_production_updates"
  ADD CONSTRAINT "crafttrack_production_updates_stageId_fkey"
  FOREIGN KEY ("stageId") REFERENCES "crafttrack_journey_stages"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "crafttrack_production_update_media"
  ADD CONSTRAINT "crafttrack_production_update_media_updateId_fkey"
  FOREIGN KEY ("updateId") REFERENCES "crafttrack_production_updates"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "crafttrack_notifications"
  ADD CONSTRAINT "crafttrack_notifications_productionUpdateId_fkey"
  FOREIGN KEY ("productionUpdateId") REFERENCES "crafttrack_production_updates"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
