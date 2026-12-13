-- Customer sample tracking page views are recorded in the existing sample event timeline.
ALTER TYPE "SampleEventType" ADD VALUE IF NOT EXISTS 'CUSTOMER_TRACKING_VIEWED';
ALTER TYPE "SampleEventType" ADD VALUE IF NOT EXISTS 'WORKFLOW_CHANGED';

-- Per-notification email engagement (no customer identity or IP data is stored).
ALTER TABLE "crafttrack_sample_notifications"
  ADD COLUMN "openedAt" TIMESTAMP(3),
  ADD COLUMN "openCount" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "clickedAt" TIMESTAMP(3),
  ADD COLUMN "clickCount" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "lastClickedAt" TIMESTAMP(3);

-- A nullable unique key makes first-view recording race-safe without constraining
-- ordinary sample events (which keep trackingViewKey NULL).
ALTER TABLE "crafttrack_sample_events" ADD COLUMN "trackingViewKey" TEXT;
CREATE UNIQUE INDEX "crafttrack_sample_events_trackingViewKey_key"
  ON "crafttrack_sample_events"("trackingViewKey");
