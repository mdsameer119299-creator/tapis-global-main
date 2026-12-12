-- PROPOSAL v2 (NOT applied anywhere, NOT in prisma/migrations yet).
-- Replaces the unapplied v1 migration 20261212120000_crafttrack_sample_tracking.
-- Additive only: new enums/tables prefixed crafttrack_sample_. Touches no existing table.

CREATE TYPE "SampleStageKey" AS ENUM ('ORDER_RECEIVED','PREPARATION','QUALITY_CHECK','READY_FOR_DISPATCH','DISPATCHED','CLIENT_EVALUATION');
-- SKIPPED: PREPARATION / QUALITY_CHECK are not required when every item is an existing ready sample.
CREATE TYPE "SampleStageStatus" AS ENUM ('PENDING','IN_PROGRESS','COMPLETE','SKIPPED');
CREATE TYPE "SampleType" AS ENUM ('MACHINE_MADE','HAND_TUFTED','HAND_KNOTTED','JUTE','COLOUR_YARN','MATERIAL','CUSTOM');
CREATE TYPE "SampleSourcing" AS ENUM ('NEW_PREPARATION','EXISTING_READY');
CREATE TYPE "SampleItemStatus" AS ENUM ('PENDING','IN_PREPARATION','READY','PARTIALLY_DISPATCHED','DISPATCHED');
CREATE TYPE "SampleReadySource" AS ENUM ('WAREHOUSE_STOCK','SHOWROOM','PREVIOUS_ORDER','DEVELOPMENT_LIBRARY','OTHER');
CREATE TYPE "SampleCondition" AS ENUM ('NEW','GOOD','FAIR','DISPLAY_USED');
CREATE TYPE "SampleQualityResult" AS ENUM ('PASS','FAIL');
CREATE TYPE "SampleEvaluationDecision" AS ENUM ('APPROVED','NOT_APPROVED');
CREATE TYPE "SampleEventType" AS ENUM ('SAMPLE_CREATED','ITEM_ADDED','ITEM_UPDATED','STAGE_ADVANCED','UPDATE_PUBLISHED','QUALITY_CHECK_RECORDED','DISPATCH_RECORDED','DISPATCH_DELIVERED','EVALUATION_REQUESTED','EVALUATION_SUBMITTED');
CREATE TYPE "SampleNotificationType" AS ENUM ('UPDATE_PUBLISHED','DISPATCHED','EVALUATION_REQUESTED','EVALUATION_SUBMITTED_ADMIN');
CREATE TYPE "SampleNotificationStatus" AS ENUM ('PENDING','SENT','FAILED');

-- Order = the request as a whole. Product specs now live on items.
CREATE TABLE "crafttrack_sample_orders" (
  "id" TEXT NOT NULL,
  "sampleNumber" TEXT NOT NULL,
  "customerId" TEXT NOT NULL,
  "customerReference" TEXT,
  "notes" TEXT,
  "currentStage" "SampleStageKey" NOT NULL DEFAULT 'ORDER_RECEIVED',
  "lastItemNumber" INTEGER NOT NULL DEFAULT 0,      -- atomic per-order counters (UPDATE ... RETURNING)
  "lastDispatchNumber" INTEGER NOT NULL DEFAULT 0,
  "closedAt" TIMESTAMP(3),
  "outcome" "SampleEvaluationDecision",
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "crafttrack_sample_orders_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "crafttrack_sample_orders_sampleNumber_format_check" CHECK ("sampleNumber" ~ '^TGI-SMP-[0-9]{4}-[0-9]{4,}$'),
  CONSTRAINT "crafttrack_sample_orders_counters_check" CHECK ("lastItemNumber" >= 0 AND "lastDispatchNumber" >= 0),
  CONSTRAINT "crafttrack_sample_orders_closed_check" CHECK (("closedAt" IS NULL) = ("outcome" IS NULL))
);

CREATE TABLE "crafttrack_sample_number_sequences" (
  "year" INTEGER NOT NULL,
  "lastValue" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "crafttrack_sample_number_sequences_pkey" PRIMARY KEY ("year"),
  CONSTRAINT "crafttrack_sample_number_sequences_year_check" CHECK ("year" BETWEEN 2000 AND 2999),
  CONSTRAINT "crafttrack_sample_number_sequences_lastValue_check" CHECK ("lastValue" >= 0)
);

CREATE TABLE "crafttrack_sample_items" (
  "id" TEXT NOT NULL,
  "sampleOrderId" TEXT NOT NULL,
  "itemNumber" INTEGER NOT NULL,
  "sampleType" "SampleType" NOT NULL,
  "customTypeLabel" TEXT,
  "productName" TEXT NOT NULL,
  "productSlug" TEXT,
  "category" TEXT,
  "size" TEXT,
  "material" TEXT,
  "colour" TEXT,
  "designReference" TEXT,
  "specificationNotes" TEXT,
  "sourcing" "SampleSourcing" NOT NULL,
  "status" "SampleItemStatus" NOT NULL DEFAULT 'PENDING',
  "quantityRequested" INTEGER NOT NULL,
  "quantityAvailable" INTEGER NOT NULL DEFAULT 0,   -- prepared (NEW_PREPARATION, from PASS batches) or on hand (EXISTING_READY)
  "quantityDispatched" INTEGER NOT NULL DEFAULT 0,  -- maintained in the same transaction as dispatch lines
  -- Existing / ready sample details (internal; never shown to customers)
  "readySource" "SampleReadySource",
  "readySourceNote" TEXT,
  "readyLocation" TEXT,
  "readyDescription" TEXT,
  "readyCondition" "SampleCondition",
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "crafttrack_sample_items_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "crafttrack_sample_items_itemNumber_check" CHECK ("itemNumber" >= 1),
  -- requested >= available >= dispatched >= 0 ; dispatch can never exceed what is available
  CONSTRAINT "crafttrack_sample_items_quantities_check"
    CHECK ("quantityRequested" >= 1 AND "quantityAvailable" >= 0 AND "quantityDispatched" >= 0
           AND "quantityDispatched" <= "quantityAvailable" AND "quantityAvailable" <= "quantityRequested"),
  CONSTRAINT "crafttrack_sample_items_custom_label_check" CHECK ("sampleType" <> 'CUSTOM' OR length(btrim(coalesce("customTypeLabel",''))) > 0),
  -- An existing ready sample must say where it is from, what it is, and its condition; it has stock from the start.
  CONSTRAINT "crafttrack_sample_items_ready_check"
    CHECK ("sourcing" <> 'EXISTING_READY'
           OR ("readySource" IS NOT NULL AND "readyCondition" IS NOT NULL
               AND length(btrim(coalesce("readyDescription",''))) > 0 AND "quantityAvailable" >= 1)),
  -- New-preparation items carry no ready-sample source fields.
  CONSTRAINT "crafttrack_sample_items_new_check"
    CHECK ("sourcing" <> 'NEW_PREPARATION' OR ("readySource" IS NULL AND "readyCondition" IS NULL AND "readyLocation" IS NULL AND "readyDescription" IS NULL AND "readySourceNote" IS NULL))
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
  "sampleItemId" TEXT,                 -- optional: update about one item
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
  "blobPath" TEXT NOT NULL,            -- opaque path in the media-storage abstraction, never a public URL
  "caption" TEXT,
  "sortOrder" INTEGER NOT NULL DEFAULT 0,
  "isPublished" BOOLEAN NOT NULL DEFAULT false,
  "uploadedBy" TEXT,
  "uploadedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "crafttrack_sample_media_pkey" PRIMARY KEY ("id")
);

-- Quality checks are per ITEM and only for NEW_PREPARATION items (enforced in the server).
-- A PASS batch adds quantityPassed to the item's available quantity.
CREATE TABLE "crafttrack_sample_quality_checks" (
  "id" TEXT NOT NULL,
  "sampleOrderId" TEXT NOT NULL,
  "sampleItemId" TEXT NOT NULL,
  "result" "SampleQualityResult" NOT NULL,
  "quantityPassed" INTEGER NOT NULL DEFAULT 0,
  "dimensionsOk" BOOLEAN NOT NULL,
  "colourOk" BOOLEAN NOT NULL,
  "finishOk" BOOLEAN NOT NULL,
  "packagingOk" BOOLEAN NOT NULL,
  "notes" TEXT,
  "checkedBy" TEXT NOT NULL,
  "checkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "crafttrack_sample_quality_checks_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "crafttrack_sample_quality_checks_pass_requires_all_check"
    CHECK ("result" <> 'PASS' OR ("dimensionsOk" AND "colourOk" AND "finishOk" AND "packagingOk")),
  CONSTRAINT "crafttrack_sample_quality_checks_quantity_check"
    CHECK (("result" = 'PASS' AND "quantityPassed" >= 1) OR ("result" = 'FAIL' AND "quantityPassed" = 0))
);

-- MANY dispatches per sample order.
CREATE TABLE "crafttrack_sample_dispatches" (
  "id" TEXT NOT NULL,
  "sampleOrderId" TEXT NOT NULL,
  "dispatchNumber" INTEGER NOT NULL,
  "reference" TEXT NOT NULL,           -- e.g. TGI-SMP-2026-0001-D01
  "courierName" TEXT NOT NULL,
  "trackingNumber" TEXT NOT NULL,      -- AWB
  "trackingUrl" TEXT,
  "dispatchedAt" TIMESTAMP(3) NOT NULL,
  "expectedDeliveryAt" TIMESTAMP(3),
  "actualDeliveryAt" TIMESTAMP(3),
  "customerNote" TEXT,
  "recordedBy" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "crafttrack_sample_dispatches_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "crafttrack_sample_dispatches_number_check" CHECK ("dispatchNumber" >= 1),
  CONSTRAINT "crafttrack_sample_dispatches_reference_check" CHECK ("reference" ~ '^TGI-SMP-[0-9]{4}-[0-9]{4,}-D[0-9]{2,}$'),
  CONSTRAINT "crafttrack_sample_dispatches_courier_check" CHECK (length(btrim("courierName")) > 0 AND length(btrim("trackingNumber")) > 0),
  CONSTRAINT "crafttrack_sample_dispatches_delivery_check" CHECK ("actualDeliveryAt" IS NULL OR "actualDeliveryAt" >= "dispatchedAt")
);

-- Which items, and how many of each, went in a dispatch.
CREATE TABLE "crafttrack_sample_dispatch_items" (
  "id" TEXT NOT NULL,
  "dispatchId" TEXT NOT NULL,
  "sampleItemId" TEXT NOT NULL,
  "quantity" INTEGER NOT NULL,
  CONSTRAINT "crafttrack_sample_dispatch_items_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "crafttrack_sample_dispatch_items_quantity_check" CHECK ("quantity" >= 1)
);

-- Optional courier receipt / parcel photo (private, via the media-storage abstraction).
CREATE TABLE "crafttrack_sample_dispatch_media" (
  "id" TEXT NOT NULL,
  "dispatchId" TEXT NOT NULL,
  "blobPath" TEXT NOT NULL,
  "caption" TEXT,
  "visibleToCustomer" BOOLEAN NOT NULL DEFAULT false,
  "uploadedBy" TEXT,
  "uploadedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "crafttrack_sample_dispatch_media_pkey" PRIMARY KEY ("id")
);

-- Admin asks the customer to evaluate. FIXES the scope: the delivered dispatches listed below.
CREATE TABLE "crafttrack_sample_evaluation_requests" (
  "id" TEXT NOT NULL,
  "sampleOrderId" TEXT NOT NULL,
  "message" TEXT,
  "requestedBy" TEXT NOT NULL,
  "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "crafttrack_sample_evaluation_requests_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "crafttrack_sample_evaluation_request_dispatches" (
  "requestId" TEXT NOT NULL,
  "dispatchId" TEXT NOT NULL,
  CONSTRAINT "crafttrack_sample_evaluation_request_dispatches_pkey" PRIMARY KEY ("requestId","dispatchId")
);

CREATE TABLE "crafttrack_sample_evaluations" (
  "id" TEXT NOT NULL,
  "sampleOrderId" TEXT NOT NULL,
  "requestId" TEXT NOT NULL,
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
  "sampleItemId" TEXT,
  "dispatchId" TEXT,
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
  "dispatchId" TEXT,
  "type" "SampleNotificationType" NOT NULL,
  "recipientEmail" TEXT NOT NULL,
  "subject" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "status" "SampleNotificationStatus" NOT NULL DEFAULT 'PENDING',
  "errorMessage" TEXT,
  "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "crafttrack_sample_notifications_pkey" PRIMARY KEY ("id")
);

-- Indexes / uniqueness
CREATE UNIQUE INDEX "crafttrack_sample_orders_sampleNumber_key" ON "crafttrack_sample_orders"("sampleNumber");
CREATE INDEX "crafttrack_sample_orders_customerId_idx" ON "crafttrack_sample_orders"("customerId");
CREATE INDEX "crafttrack_sample_orders_currentStage_idx" ON "crafttrack_sample_orders"("currentStage");
CREATE UNIQUE INDEX "crafttrack_sample_items_sampleOrderId_itemNumber_key" ON "crafttrack_sample_items"("sampleOrderId","itemNumber");
CREATE INDEX "crafttrack_sample_items_sampleOrderId_idx" ON "crafttrack_sample_items"("sampleOrderId");
CREATE UNIQUE INDEX "crafttrack_sample_stages_sampleOrderId_stage_key" ON "crafttrack_sample_stages"("sampleOrderId","stage");
CREATE INDEX "crafttrack_sample_updates_sampleOrderId_publishedAt_idx" ON "crafttrack_sample_updates"("sampleOrderId","publishedAt");
CREATE INDEX "crafttrack_sample_media_updateId_idx" ON "crafttrack_sample_media"("updateId");
CREATE INDEX "crafttrack_sample_quality_checks_sampleItemId_checkedAt_idx" ON "crafttrack_sample_quality_checks"("sampleItemId","checkedAt");
CREATE UNIQUE INDEX "crafttrack_sample_dispatches_reference_key" ON "crafttrack_sample_dispatches"("reference");
CREATE UNIQUE INDEX "crafttrack_sample_dispatches_sampleOrderId_dispatchNumber_key" ON "crafttrack_sample_dispatches"("sampleOrderId","dispatchNumber");
CREATE INDEX "crafttrack_sample_dispatches_sampleOrderId_idx" ON "crafttrack_sample_dispatches"("sampleOrderId");
CREATE UNIQUE INDEX "crafttrack_sample_dispatch_items_dispatchId_sampleItemId_key" ON "crafttrack_sample_dispatch_items"("dispatchId","sampleItemId");
CREATE INDEX "crafttrack_sample_dispatch_items_sampleItemId_idx" ON "crafttrack_sample_dispatch_items"("sampleItemId");
CREATE INDEX "crafttrack_sample_dispatch_media_dispatchId_idx" ON "crafttrack_sample_dispatch_media"("dispatchId");
CREATE UNIQUE INDEX "crafttrack_sample_evaluation_requests_sampleOrderId_key" ON "crafttrack_sample_evaluation_requests"("sampleOrderId");
CREATE UNIQUE INDEX "crafttrack_sample_evaluations_sampleOrderId_key" ON "crafttrack_sample_evaluations"("sampleOrderId");
CREATE UNIQUE INDEX "crafttrack_sample_evaluations_requestId_key" ON "crafttrack_sample_evaluations"("requestId");
CREATE INDEX "crafttrack_sample_events_sampleOrderId_occurredAt_idx" ON "crafttrack_sample_events"("sampleOrderId","occurredAt");
CREATE UNIQUE INDEX "crafttrack_sample_notifications_idempotencyKey_key" ON "crafttrack_sample_notifications"("idempotencyKey");
CREATE INDEX "crafttrack_sample_notifications_sampleOrderId_idx" ON "crafttrack_sample_notifications"("sampleOrderId");

-- Foreign keys: customer RESTRICT; dispatch-item -> item RESTRICT (an item that was shipped cannot vanish);
-- notification/event soft links SET NULL; everything else CASCADE from the sample order.
ALTER TABLE "crafttrack_sample_orders" ADD CONSTRAINT "crafttrack_sample_orders_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "crafttrack_customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "crafttrack_sample_items" ADD CONSTRAINT "crafttrack_sample_items_sampleOrderId_fkey" FOREIGN KEY ("sampleOrderId") REFERENCES "crafttrack_sample_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "crafttrack_sample_stages" ADD CONSTRAINT "crafttrack_sample_stages_sampleOrderId_fkey" FOREIGN KEY ("sampleOrderId") REFERENCES "crafttrack_sample_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "crafttrack_sample_updates" ADD CONSTRAINT "crafttrack_sample_updates_sampleOrderId_fkey" FOREIGN KEY ("sampleOrderId") REFERENCES "crafttrack_sample_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "crafttrack_sample_updates" ADD CONSTRAINT "crafttrack_sample_updates_sampleItemId_fkey" FOREIGN KEY ("sampleItemId") REFERENCES "crafttrack_sample_items"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "crafttrack_sample_media" ADD CONSTRAINT "crafttrack_sample_media_updateId_fkey" FOREIGN KEY ("updateId") REFERENCES "crafttrack_sample_updates"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "crafttrack_sample_quality_checks" ADD CONSTRAINT "crafttrack_sample_quality_checks_sampleOrderId_fkey" FOREIGN KEY ("sampleOrderId") REFERENCES "crafttrack_sample_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "crafttrack_sample_quality_checks" ADD CONSTRAINT "crafttrack_sample_quality_checks_sampleItemId_fkey" FOREIGN KEY ("sampleItemId") REFERENCES "crafttrack_sample_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "crafttrack_sample_dispatches" ADD CONSTRAINT "crafttrack_sample_dispatches_sampleOrderId_fkey" FOREIGN KEY ("sampleOrderId") REFERENCES "crafttrack_sample_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "crafttrack_sample_dispatch_items" ADD CONSTRAINT "crafttrack_sample_dispatch_items_dispatchId_fkey" FOREIGN KEY ("dispatchId") REFERENCES "crafttrack_sample_dispatches"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "crafttrack_sample_dispatch_items" ADD CONSTRAINT "crafttrack_sample_dispatch_items_sampleItemId_fkey" FOREIGN KEY ("sampleItemId") REFERENCES "crafttrack_sample_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "crafttrack_sample_dispatch_media" ADD CONSTRAINT "crafttrack_sample_dispatch_media_dispatchId_fkey" FOREIGN KEY ("dispatchId") REFERENCES "crafttrack_sample_dispatches"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "crafttrack_sample_evaluation_requests" ADD CONSTRAINT "crafttrack_sample_evaluation_requests_sampleOrderId_fkey" FOREIGN KEY ("sampleOrderId") REFERENCES "crafttrack_sample_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "crafttrack_sample_evaluation_request_dispatches" ADD CONSTRAINT "crafttrack_sample_evaluation_request_dispatches_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "crafttrack_sample_evaluation_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "crafttrack_sample_evaluation_request_dispatches" ADD CONSTRAINT "crafttrack_sample_evaluation_request_dispatches_dispatchId_fkey" FOREIGN KEY ("dispatchId") REFERENCES "crafttrack_sample_dispatches"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "crafttrack_sample_evaluations" ADD CONSTRAINT "crafttrack_sample_evaluations_sampleOrderId_fkey" FOREIGN KEY ("sampleOrderId") REFERENCES "crafttrack_sample_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "crafttrack_sample_evaluations" ADD CONSTRAINT "crafttrack_sample_evaluations_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "crafttrack_sample_evaluation_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "crafttrack_sample_events" ADD CONSTRAINT "crafttrack_sample_events_sampleOrderId_fkey" FOREIGN KEY ("sampleOrderId") REFERENCES "crafttrack_sample_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "crafttrack_sample_events" ADD CONSTRAINT "crafttrack_sample_events_sampleItemId_fkey" FOREIGN KEY ("sampleItemId") REFERENCES "crafttrack_sample_items"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "crafttrack_sample_events" ADD CONSTRAINT "crafttrack_sample_events_dispatchId_fkey" FOREIGN KEY ("dispatchId") REFERENCES "crafttrack_sample_dispatches"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "crafttrack_sample_notifications" ADD CONSTRAINT "crafttrack_sample_notifications_sampleOrderId_fkey" FOREIGN KEY ("sampleOrderId") REFERENCES "crafttrack_sample_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "crafttrack_sample_notifications" ADD CONSTRAINT "crafttrack_sample_notifications_updateId_fkey" FOREIGN KEY ("updateId") REFERENCES "crafttrack_sample_updates"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "crafttrack_sample_notifications" ADD CONSTRAINT "crafttrack_sample_notifications_dispatchId_fkey" FOREIGN KEY ("dispatchId") REFERENCES "crafttrack_sample_dispatches"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Data API hardening (same pattern as the earlier CraftTrack migrations): RLS on, no policies, nothing for PUBLIC/anon/authenticated.
REVOKE ALL ON TABLE
  "crafttrack_sample_orders","crafttrack_sample_number_sequences","crafttrack_sample_items","crafttrack_sample_stages",
  "crafttrack_sample_updates","crafttrack_sample_media","crafttrack_sample_quality_checks","crafttrack_sample_dispatches",
  "crafttrack_sample_dispatch_items","crafttrack_sample_dispatch_media","crafttrack_sample_evaluation_requests",
  "crafttrack_sample_evaluation_request_dispatches","crafttrack_sample_evaluations","crafttrack_sample_events","crafttrack_sample_notifications"
FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE
      "crafttrack_sample_orders","crafttrack_sample_number_sequences","crafttrack_sample_items","crafttrack_sample_stages",
      "crafttrack_sample_updates","crafttrack_sample_media","crafttrack_sample_quality_checks","crafttrack_sample_dispatches",
      "crafttrack_sample_dispatch_items","crafttrack_sample_dispatch_media","crafttrack_sample_evaluation_requests",
      "crafttrack_sample_evaluation_request_dispatches","crafttrack_sample_evaluations","crafttrack_sample_events","crafttrack_sample_notifications"
    FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE
      "crafttrack_sample_orders","crafttrack_sample_number_sequences","crafttrack_sample_items","crafttrack_sample_stages",
      "crafttrack_sample_updates","crafttrack_sample_media","crafttrack_sample_quality_checks","crafttrack_sample_dispatches",
      "crafttrack_sample_dispatch_items","crafttrack_sample_dispatch_media","crafttrack_sample_evaluation_requests",
      "crafttrack_sample_evaluation_request_dispatches","crafttrack_sample_evaluations","crafttrack_sample_events","crafttrack_sample_notifications"
    FROM authenticated;
  END IF;
END $$;

ALTER TABLE "crafttrack_sample_orders" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "crafttrack_sample_number_sequences" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "crafttrack_sample_items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "crafttrack_sample_stages" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "crafttrack_sample_updates" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "crafttrack_sample_media" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "crafttrack_sample_quality_checks" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "crafttrack_sample_dispatches" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "crafttrack_sample_dispatch_items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "crafttrack_sample_dispatch_media" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "crafttrack_sample_evaluation_requests" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "crafttrack_sample_evaluation_request_dispatches" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "crafttrack_sample_evaluations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "crafttrack_sample_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "crafttrack_sample_notifications" ENABLE ROW LEVEL SECURITY;
