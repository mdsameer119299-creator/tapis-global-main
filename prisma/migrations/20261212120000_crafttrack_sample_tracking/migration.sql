-- CraftTrack Sample Tracking.
-- Strictly additive: creates 7 enums and 10 new tables (all prefixed
-- crafttrack_sample_). No existing table, column, enum, index, constraint or
-- row is altered, so Production Tracking (orders, journeys, stages, production
-- updates, notifications) is unaffected and old application code that does not
-- know these tables keeps working.
--
-- There is deliberately NO revision / re-work concept: the customer's final
-- decision is the two-value enum "SampleEvaluationDecision".
--
-- Rollback: prisma/manual/20261212120000_crafttrack_sample_tracking.down.sql
-- Before:   prisma/manual/crafttrack-sample-tracking-preflight.sql  (read-only)
-- After:    prisma/manual/crafttrack-sample-tracking-verify.sql     (read-only)

-- CreateEnum
CREATE TYPE "SampleStageKey" AS ENUM ('ORDER_RECEIVED', 'PREPARATION', 'QUALITY_CHECK', 'READY_FOR_DISPATCH', 'DISPATCHED', 'CLIENT_EVALUATION');
CREATE TYPE "SampleStageStatus" AS ENUM ('PENDING', 'IN_PROGRESS', 'COMPLETE');
CREATE TYPE "SampleQualityResult" AS ENUM ('PASS', 'FAIL');
CREATE TYPE "SampleEvaluationDecision" AS ENUM ('APPROVED', 'NOT_APPROVED');
CREATE TYPE "SampleEventType" AS ENUM ('SAMPLE_CREATED', 'STAGE_ADVANCED', 'UPDATE_PUBLISHED', 'QUALITY_CHECK_RECORDED', 'DISPATCH_RECORDED', 'EVALUATION_SUBMITTED');
CREATE TYPE "SampleNotificationType" AS ENUM ('UPDATE_PUBLISHED', 'DISPATCHED', 'EVALUATION_REQUESTED', 'EVALUATION_SUBMITTED_ADMIN');
CREATE TYPE "SampleNotificationStatus" AS ENUM ('PENDING', 'SENT', 'FAILED');

-- CreateTable
CREATE TABLE "crafttrack_sample_orders" (
  "id" TEXT NOT NULL,
  "sampleNumber" TEXT NOT NULL,
  "customerId" TEXT NOT NULL,
  "productName" TEXT NOT NULL,
  "productSlug" TEXT,
  "category" TEXT,
  "size" TEXT,
  "quantity" INTEGER NOT NULL DEFAULT 1,
  "material" TEXT,
  "colour" TEXT,
  "designReference" TEXT,
  "specificationNotes" TEXT,
  "currentStage" "SampleStageKey" NOT NULL DEFAULT 'ORDER_RECEIVED',
  "closedAt" TIMESTAMP(3),
  "outcome" "SampleEvaluationDecision",
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "crafttrack_sample_orders_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "crafttrack_sample_orders_sampleNumber_format_check"
    CHECK ("sampleNumber" ~ '^TGI-SMP-[0-9]{4}-[0-9]{4,}$'),
  CONSTRAINT "crafttrack_sample_orders_quantity_check" CHECK ("quantity" >= 1)
);

CREATE TABLE "crafttrack_sample_number_sequences" (
  "year" INTEGER NOT NULL,
  "lastValue" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "crafttrack_sample_number_sequences_pkey" PRIMARY KEY ("year"),
  CONSTRAINT "crafttrack_sample_number_sequences_year_check" CHECK ("year" BETWEEN 2000 AND 2999),
  CONSTRAINT "crafttrack_sample_number_sequences_lastValue_check" CHECK ("lastValue" >= 0)
);

CREATE TABLE "crafttrack_sample_stages" (
  "id" TEXT NOT NULL,
  "sampleOrderId" TEXT NOT NULL,
  "stage" "SampleStageKey" NOT NULL,
  "sequence" INTEGER NOT NULL,
  "status" "SampleStageStatus" NOT NULL DEFAULT 'PENDING',
  "startedAt" TIMESTAMP(3),
  "completedAt" TIMESTAMP(3),
  CONSTRAINT "crafttrack_sample_stages_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "crafttrack_sample_stages_sequence_check" CHECK ("sequence" BETWEEN 1 AND 6)
);

CREATE TABLE "crafttrack_sample_updates" (
  "id" TEXT NOT NULL,
  "sampleOrderId" TEXT NOT NULL,
  "stage" "SampleStageKey" NOT NULL,
  "title" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "publishedAt" TIMESTAMP(3),
  "publishedBy" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "crafttrack_sample_updates_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "crafttrack_sample_media" (
  "id" TEXT NOT NULL,
  "updateId" TEXT NOT NULL,
  "blobPath" TEXT NOT NULL,
  "caption" TEXT,
  "sortOrder" INTEGER NOT NULL DEFAULT 0,
  "isPublished" BOOLEAN NOT NULL DEFAULT false,
  "uploadedBy" TEXT,
  "uploadedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "crafttrack_sample_media_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "crafttrack_sample_quality_checks" (
  "id" TEXT NOT NULL,
  "sampleOrderId" TEXT NOT NULL,
  "result" "SampleQualityResult" NOT NULL,
  "dimensionsOk" BOOLEAN NOT NULL,
  "colourOk" BOOLEAN NOT NULL,
  "finishOk" BOOLEAN NOT NULL,
  "packagingOk" BOOLEAN NOT NULL,
  "notes" TEXT,
  "checkedBy" TEXT NOT NULL,
  "checkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "crafttrack_sample_quality_checks_pkey" PRIMARY KEY ("id"),
  -- A PASS record can only exist when every individual check passed.
  CONSTRAINT "crafttrack_sample_quality_checks_pass_requires_all_check"
    CHECK ("result" <> 'PASS' OR ("dimensionsOk" AND "colourOk" AND "finishOk" AND "packagingOk"))
);

CREATE TABLE "crafttrack_sample_dispatches" (
  "id" TEXT NOT NULL,
  "sampleOrderId" TEXT NOT NULL,
  "courierName" TEXT NOT NULL,
  "trackingNumber" TEXT NOT NULL,
  "trackingUrl" TEXT,
  "dispatchedAt" TIMESTAMP(3) NOT NULL,
  "estimatedDelivery" TIMESTAMP(3),
  "customerNote" TEXT,
  "recordedBy" TEXT NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "crafttrack_sample_dispatches_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "crafttrack_sample_dispatches_courier_check" CHECK (length(btrim("courierName")) > 0 AND length(btrim("trackingNumber")) > 0)
);

CREATE TABLE "crafttrack_sample_evaluations" (
  "id" TEXT NOT NULL,
  "sampleOrderId" TEXT NOT NULL,
  "decision" "SampleEvaluationDecision" NOT NULL,
  "rating" INTEGER,
  "feedback" TEXT,
  "submittedByCustomerId" TEXT NOT NULL,
  "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "crafttrack_sample_evaluations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "crafttrack_sample_evaluations_rating_check" CHECK ("rating" IS NULL OR "rating" BETWEEN 1 AND 5),
  CONSTRAINT "crafttrack_sample_evaluations_feedback_check" CHECK ("feedback" IS NULL OR char_length("feedback") <= 2000)
);

CREATE TABLE "crafttrack_sample_events" (
  "id" TEXT NOT NULL,
  "sampleOrderId" TEXT NOT NULL,
  "type" "SampleEventType" NOT NULL,
  "summary" TEXT,
  "fromStage" "SampleStageKey",
  "toStage" "SampleStageKey",
  "visibleToCustomer" BOOLEAN NOT NULL DEFAULT false,
  "actor" TEXT NOT NULL,
  "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "crafttrack_sample_events_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "crafttrack_sample_notifications" (
  "id" TEXT NOT NULL,
  "sampleOrderId" TEXT NOT NULL,
  "updateId" TEXT,
  "type" "SampleNotificationType" NOT NULL,
  "recipientEmail" TEXT NOT NULL,
  "subject" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "status" "SampleNotificationStatus" NOT NULL DEFAULT 'PENDING',
  "errorMessage" TEXT,
  "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "crafttrack_sample_notifications_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "crafttrack_sample_orders_sampleNumber_key" ON "crafttrack_sample_orders"("sampleNumber");
CREATE INDEX "crafttrack_sample_orders_customerId_idx" ON "crafttrack_sample_orders"("customerId");
CREATE INDEX "crafttrack_sample_orders_currentStage_idx" ON "crafttrack_sample_orders"("currentStage");
CREATE UNIQUE INDEX "crafttrack_sample_stages_sampleOrderId_stage_key" ON "crafttrack_sample_stages"("sampleOrderId", "stage");
CREATE INDEX "crafttrack_sample_stages_sampleOrderId_idx" ON "crafttrack_sample_stages"("sampleOrderId");
CREATE INDEX "crafttrack_sample_updates_sampleOrderId_publishedAt_idx" ON "crafttrack_sample_updates"("sampleOrderId", "publishedAt");
CREATE INDEX "crafttrack_sample_media_updateId_idx" ON "crafttrack_sample_media"("updateId");
CREATE INDEX "crafttrack_sample_quality_checks_sampleOrderId_checkedAt_idx" ON "crafttrack_sample_quality_checks"("sampleOrderId", "checkedAt");
CREATE UNIQUE INDEX "crafttrack_sample_dispatches_sampleOrderId_key" ON "crafttrack_sample_dispatches"("sampleOrderId");
CREATE UNIQUE INDEX "crafttrack_sample_evaluations_sampleOrderId_key" ON "crafttrack_sample_evaluations"("sampleOrderId");
CREATE INDEX "crafttrack_sample_events_sampleOrderId_occurredAt_idx" ON "crafttrack_sample_events"("sampleOrderId", "occurredAt");
CREATE UNIQUE INDEX "crafttrack_sample_notifications_idempotencyKey_key" ON "crafttrack_sample_notifications"("idempotencyKey");
CREATE INDEX "crafttrack_sample_notifications_sampleOrderId_idx" ON "crafttrack_sample_notifications"("sampleOrderId");
CREATE INDEX "crafttrack_sample_notifications_updateId_idx" ON "crafttrack_sample_notifications"("updateId");

-- AddForeignKey
-- The customer link is RESTRICT: a customer that has sample history cannot be deleted.
ALTER TABLE "crafttrack_sample_orders" ADD CONSTRAINT "crafttrack_sample_orders_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "crafttrack_customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "crafttrack_sample_stages" ADD CONSTRAINT "crafttrack_sample_stages_sampleOrderId_fkey" FOREIGN KEY ("sampleOrderId") REFERENCES "crafttrack_sample_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "crafttrack_sample_updates" ADD CONSTRAINT "crafttrack_sample_updates_sampleOrderId_fkey" FOREIGN KEY ("sampleOrderId") REFERENCES "crafttrack_sample_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "crafttrack_sample_media" ADD CONSTRAINT "crafttrack_sample_media_updateId_fkey" FOREIGN KEY ("updateId") REFERENCES "crafttrack_sample_updates"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "crafttrack_sample_quality_checks" ADD CONSTRAINT "crafttrack_sample_quality_checks_sampleOrderId_fkey" FOREIGN KEY ("sampleOrderId") REFERENCES "crafttrack_sample_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "crafttrack_sample_dispatches" ADD CONSTRAINT "crafttrack_sample_dispatches_sampleOrderId_fkey" FOREIGN KEY ("sampleOrderId") REFERENCES "crafttrack_sample_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "crafttrack_sample_evaluations" ADD CONSTRAINT "crafttrack_sample_evaluations_sampleOrderId_fkey" FOREIGN KEY ("sampleOrderId") REFERENCES "crafttrack_sample_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "crafttrack_sample_events" ADD CONSTRAINT "crafttrack_sample_events_sampleOrderId_fkey" FOREIGN KEY ("sampleOrderId") REFERENCES "crafttrack_sample_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "crafttrack_sample_notifications" ADD CONSTRAINT "crafttrack_sample_notifications_sampleOrderId_fkey" FOREIGN KEY ("sampleOrderId") REFERENCES "crafttrack_sample_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "crafttrack_sample_notifications" ADD CONSTRAINT "crafttrack_sample_notifications_updateId_fkey" FOREIGN KEY ("updateId") REFERENCES "crafttrack_sample_updates"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Data API hardening (same pattern as 20261205000000 and 20261207110000):
-- the new tables are reachable only through the server-side Prisma connection.
-- RLS is enabled with no policies, and nothing is granted to PUBLIC, anon or
-- authenticated. Customer/admin access rules (own samples only, published
-- only) are enforced in the server routes, never by direct browser access.
REVOKE ALL ON TABLE
  "crafttrack_sample_orders", "crafttrack_sample_number_sequences", "crafttrack_sample_stages",
  "crafttrack_sample_updates", "crafttrack_sample_media", "crafttrack_sample_quality_checks",
  "crafttrack_sample_dispatches", "crafttrack_sample_evaluations", "crafttrack_sample_events",
  "crafttrack_sample_notifications"
FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE
      "crafttrack_sample_orders", "crafttrack_sample_number_sequences", "crafttrack_sample_stages",
      "crafttrack_sample_updates", "crafttrack_sample_media", "crafttrack_sample_quality_checks",
      "crafttrack_sample_dispatches", "crafttrack_sample_evaluations", "crafttrack_sample_events",
      "crafttrack_sample_notifications"
    FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE
      "crafttrack_sample_orders", "crafttrack_sample_number_sequences", "crafttrack_sample_stages",
      "crafttrack_sample_updates", "crafttrack_sample_media", "crafttrack_sample_quality_checks",
      "crafttrack_sample_dispatches", "crafttrack_sample_evaluations", "crafttrack_sample_events",
      "crafttrack_sample_notifications"
    FROM authenticated;
  END IF;
END $$;

ALTER TABLE "crafttrack_sample_orders" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "crafttrack_sample_number_sequences" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "crafttrack_sample_stages" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "crafttrack_sample_updates" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "crafttrack_sample_media" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "crafttrack_sample_quality_checks" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "crafttrack_sample_dispatches" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "crafttrack_sample_evaluations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "crafttrack_sample_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "crafttrack_sample_notifications" ENABLE ROW LEVEL SECURITY;
