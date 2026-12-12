-- PROPOSAL v2 (NOT applied anywhere, NOT in prisma/migrations yet).
-- Replaces the unapplied v1 migration 20261212120000_crafttrack_sample_tracking.
-- Additive only: new enums/tables prefixed crafttrack_sample_. Touches no existing table.
-- Scope: customer-visible tracking only. TWO separate workflows share one set of tables:
--   CUSTOMER_REQUEST : six stages (new samples prepared for a customer request)
--   READY_DISPATCH   : three stages (already-available samples sent to a client)
-- No manufacturing, inventory, catalogue, inspection booking or CRM.

CREATE TYPE "SampleWorkflow" AS ENUM ('CUSTOMER_REQUEST','READY_DISPATCH');
-- Six-stage workflow: ORDER_RECEIVED, PREPARATION, QUALITY_CHECK, READY_FOR_DISPATCH, DISPATCHED, CLIENT_EVALUATION.
-- Ready Sample Dispatch workflow: SAMPLES_BEING_SENT, READY_TO_DISPATCH, DISPATCHED (DISPATCHED is shared).
CREATE TYPE "SampleStageKey" AS ENUM ('ORDER_RECEIVED','PREPARATION','QUALITY_CHECK','READY_FOR_DISPATCH','DISPATCHED','CLIENT_EVALUATION','SAMPLES_BEING_SENT','READY_TO_DISPATCH');
CREATE TYPE "SampleStageStatus" AS ENUM ('PENDING','IN_PROGRESS','COMPLETE');
CREATE TYPE "SampleType" AS ENUM ('MACHINE_MADE','HAND_TUFTED','HAND_KNOTTED','JUTE','COLOUR_YARN','MATERIAL','CUSTOM');
CREATE TYPE "SampleMediaKind" AS ENUM ('UPDATE_PHOTO','ITEM_PHOTO','COURIER_DOCUMENT');
CREATE TYPE "SampleQualityResult" AS ENUM ('PASS','FAIL');
CREATE TYPE "SampleEvaluationDecision" AS ENUM ('APPROVED','NOT_APPROVED');
CREATE TYPE "SampleEventType" AS ENUM ('SAMPLE_CREATED','STAGE_ADVANCED','UPDATE_PUBLISHED','MEDIA_PUBLISHED','QUALITY_CHECK_RECORDED','DISPATCH_RECORDED','DISPATCH_DELIVERED','EVALUATION_REQUESTED','EVALUATION_SUBMITTED');
CREATE TYPE "SampleNotificationType" AS ENUM ('UPDATE_PUBLISHED','DISPATCHED','EVALUATION_REQUESTED','EVALUATION_SUBMITTED_ADMIN');
CREATE TYPE "SampleNotificationStatus" AS ENUM ('PENDING','SENT','FAILED');

CREATE TABLE "crafttrack_sample_orders" (
  "id" TEXT NOT NULL,
  "sampleNumber" TEXT NOT NULL,
  "customerId" TEXT NOT NULL,
  "workflow" "SampleWorkflow" NOT NULL,
  "customerReference" TEXT,
  "notes" TEXT,
  "currentStage" "SampleStageKey" NOT NULL,   -- set by the server at creation: ORDER_RECEIVED or SAMPLES_BEING_SENT
  "lastDispatchNumber" INTEGER NOT NULL DEFAULT 0,   -- atomic per-order counter for D01, D02, ...
  "evaluationRequestedAt" TIMESTAMP(3),
  "evaluationRequestedBy" TEXT,
  "closedAt" TIMESTAMP(3),
  "outcome" "SampleEvaluationDecision",
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "crafttrack_sample_orders_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "crafttrack_sample_orders_sampleNumber_format_check" CHECK ("sampleNumber" ~ '^TGI-SMP-[0-9]{4}-[0-9]{4,}$'),
  CONSTRAINT "crafttrack_sample_orders_counter_check" CHECK ("lastDispatchNumber" >= 0),
  CONSTRAINT "crafttrack_sample_orders_stage_workflow_check" CHECK (
    ("workflow" = 'CUSTOMER_REQUEST' AND "currentStage" IN ('ORDER_RECEIVED','PREPARATION','QUALITY_CHECK','READY_FOR_DISPATCH','DISPATCHED','CLIENT_EVALUATION'))
 OR ("workflow" = 'READY_DISPATCH'   AND "currentStage" IN ('SAMPLES_BEING_SENT','READY_TO_DISPATCH','DISPATCHED'))),
  CONSTRAINT "crafttrack_sample_orders_eval_request_check" CHECK (("evaluationRequestedAt" IS NULL) = ("evaluationRequestedBy" IS NULL)),
  CONSTRAINT "crafttrack_sample_orders_closed_check" CHECK (("closedAt" IS NULL) = ("outcome" IS NULL) AND ("closedAt" IS NULL OR "evaluationRequestedAt" IS NOT NULL))
);

CREATE TABLE "crafttrack_sample_number_sequences" (
  "year" INTEGER NOT NULL,
  "lastValue" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "crafttrack_sample_number_sequences_pkey" PRIMARY KEY ("year"),
  CONSTRAINT "crafttrack_sample_number_sequences_year_check" CHECK ("year" BETWEEN 2000 AND 2999),
  CONSTRAINT "crafttrack_sample_number_sequences_lastValue_check" CHECK ("lastValue" >= 0)
);

-- One row per sample line (both workflows). Quantities: requested, and sent so far. Remaining = requested - dispatched.
-- Ready Sample Dispatch items: name/type + short description + a photograph (kind ITEM_PHOTO in crafttrack_sample_media).
CREATE TABLE "crafttrack_sample_items" (
  "id" TEXT NOT NULL,
  "sampleOrderId" TEXT NOT NULL,
  "sampleType" "SampleType" NOT NULL,
  "customTypeLabel" TEXT,
  "productName" TEXT NOT NULL,           -- sample name
  "category" TEXT,
  "specifications" TEXT,                 -- short description / specs shown to the customer
  "quantityRequested" INTEGER NOT NULL,
  "quantityDispatched" INTEGER NOT NULL DEFAULT 0,  -- maintained in the same transaction as dispatch lines
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "crafttrack_sample_items_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "crafttrack_sample_items_quantities_check" CHECK ("quantityRequested" >= 1 AND "quantityDispatched" >= 0 AND "quantityDispatched" <= "quantityRequested"),
  CONSTRAINT "crafttrack_sample_items_custom_label_check" CHECK ("sampleType" <> 'CUSTOM' OR length(btrim(coalesce("customTypeLabel",''))) > 0),
  CONSTRAINT "crafttrack_sample_items_name_check" CHECK (length(btrim("productName")) > 0)
);

CREATE TABLE "crafttrack_sample_stages" (
  "id" TEXT NOT NULL,
  "sampleOrderId" TEXT NOT NULL,
  "workflow" "SampleWorkflow" NOT NULL,   -- locked to the order's workflow by a composite FK
  "stage" "SampleStageKey" NOT NULL,
  "sequence" INTEGER NOT NULL,
  "status" "SampleStageStatus" NOT NULL DEFAULT 'PENDING',
  "startedAt" TIMESTAMP(3),
  "completedAt" TIMESTAMP(3),
  CONSTRAINT "crafttrack_sample_stages_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "crafttrack_sample_stages_sequence_check" CHECK ("sequence" BETWEEN 1 AND 6),
  -- a stage row may only exist for its own workflow, at its own fixed position
  CONSTRAINT "crafttrack_sample_stages_workflow_stage_check" CHECK (
    ("workflow" = 'CUSTOMER_REQUEST' AND ("stage","sequence") IN (('ORDER_RECEIVED',1),('PREPARATION',2),('QUALITY_CHECK',3),('READY_FOR_DISPATCH',4),('DISPATCHED',5),('CLIENT_EVALUATION',6)))
 OR ("workflow" = 'READY_DISPATCH'   AND ("stage","sequence") IN (('SAMPLES_BEING_SENT',1),('READY_TO_DISPATCH',2),('DISPATCHED',3))))
);

-- Progress updates: six-stage workflow only (the database enforces it via the composite FK to orders).
CREATE TABLE "crafttrack_sample_updates" (
  "id" TEXT NOT NULL,
  "sampleOrderId" TEXT NOT NULL,
  "workflow" "SampleWorkflow" NOT NULL DEFAULT 'CUSTOMER_REQUEST',
  "stage" "SampleStageKey" NOT NULL,
  "title" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "publishedAt" TIMESTAMP(3),
  "publishedBy" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "crafttrack_sample_updates_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "crafttrack_sample_updates_workflow_check" CHECK ("workflow" = 'CUSTOMER_REQUEST'),
  -- progress updates belong to the six-stage workflow only: never a Ready Sample Dispatch stage
  CONSTRAINT "crafttrack_sample_updates_stage_check" CHECK ("stage" IN ('ORDER_RECEIVED','PREPARATION','QUALITY_CHECK','READY_FOR_DISPATCH','DISPATCHED','CLIENT_EVALUATION'))
);

-- ONE private media table for: update photos, item photographs, courier receipts / AWB slips.
-- Files live behind the existing media-storage abstraction (blobPath is an opaque path, never a public URL) and are
-- streamed only through ownership-checked routes. Nothing is customer-visible until isPublished = true (admin action).
CREATE TABLE "crafttrack_sample_media" (
  "id" TEXT NOT NULL,
  "sampleOrderId" TEXT NOT NULL,
  "kind" "SampleMediaKind" NOT NULL,
  "updateId" TEXT,
  "sampleItemId" TEXT,
  "dispatchId" TEXT,
  "blobPath" TEXT NOT NULL,
  "caption" TEXT,
  "sortOrder" INTEGER NOT NULL DEFAULT 0,
  "isPublished" BOOLEAN NOT NULL DEFAULT false,
  "publishedAt" TIMESTAMP(3),
  "publishedBy" TEXT,
  "uploadedBy" TEXT,
  "uploadedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "crafttrack_sample_media_pkey" PRIMARY KEY ("id"),
  -- exactly one parent, matching the kind
  CONSTRAINT "crafttrack_sample_media_parent_check" CHECK (
    ("kind" = 'UPDATE_PHOTO'     AND "updateId" IS NOT NULL AND "sampleItemId" IS NULL AND "dispatchId" IS NULL)
 OR ("kind" = 'ITEM_PHOTO'       AND "sampleItemId" IS NOT NULL AND "updateId" IS NULL AND "dispatchId" IS NULL)
 OR ("kind" = 'COURIER_DOCUMENT' AND "dispatchId" IS NOT NULL AND "updateId" IS NULL AND "sampleItemId" IS NULL)),
  CONSTRAINT "crafttrack_sample_media_published_check" CHECK ("isPublished" = ("publishedAt" IS NOT NULL))
);

-- Basic Pass / Fail per order (six-stage workflow only). No checklist, no quantities. Latest record counts.
CREATE TABLE "crafttrack_sample_quality_checks" (
  "id" TEXT NOT NULL,
  "sampleOrderId" TEXT NOT NULL,
  "workflow" "SampleWorkflow" NOT NULL DEFAULT 'CUSTOMER_REQUEST',   -- Ready Sample Dispatch orders can never have quality checks
  "result" "SampleQualityResult" NOT NULL,
  "notes" TEXT,
  "checkedBy" TEXT NOT NULL,
  "checkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "crafttrack_sample_quality_checks_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "crafttrack_sample_quality_checks_workflow_check" CHECK ("workflow" = 'CUSTOMER_REQUEST')
);

-- MANY dispatches per order (both workflows), each with its own courier/tracking details.
-- Courier receipt / AWB slip = media rows of kind COURIER_DOCUMENT (private until published).
CREATE TABLE "crafttrack_sample_dispatches" (
  "id" TEXT NOT NULL,
  "sampleOrderId" TEXT NOT NULL,
  "dispatchNumber" INTEGER NOT NULL,
  "reference" TEXT NOT NULL,             -- e.g. TGI-SMP-2026-0001-D01
  "courierName" TEXT NOT NULL,
  "trackingNumber" TEXT NOT NULL,        -- AWB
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

CREATE TABLE "crafttrack_sample_dispatch_items" (
  "id" TEXT NOT NULL,
  "sampleOrderId" TEXT NOT NULL,         -- the dispatch AND the item must both belong to this order (composite FKs)
  "dispatchId" TEXT NOT NULL,
  "sampleItemId" TEXT NOT NULL,
  "quantity" INTEGER NOT NULL,
  CONSTRAINT "crafttrack_sample_dispatch_items_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "crafttrack_sample_dispatch_items_quantity_check" CHECK ("quantity" >= 1)
);

-- Client review (Ready Sample Dispatch) / Client Evaluation (six-stage): same table. Scope = this order's dispatched items; one decision, once.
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
  "idempotencyKey" TEXT NOT NULL,        -- e.g. sample-dispatched:{dispatchId}
  "status" "SampleNotificationStatus" NOT NULL DEFAULT 'PENDING',
  "errorMessage" TEXT,
  "attemptedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,   -- last reserve / attempt; also the PENDING lease clock
  "sentAt" TIMESTAMP(3),                 -- set ONLY when delivery succeeded
  CONSTRAINT "crafttrack_sample_notifications_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "crafttrack_sample_notifications_sent_check" CHECK (("status" = 'SENT') = ("sentAt" IS NOT NULL))
);

CREATE UNIQUE INDEX "crafttrack_sample_orders_sampleNumber_key" ON "crafttrack_sample_orders"("sampleNumber");
CREATE UNIQUE INDEX "crafttrack_sample_orders_id_workflow_key" ON "crafttrack_sample_orders"("id","workflow");
CREATE INDEX "crafttrack_sample_orders_customerId_idx" ON "crafttrack_sample_orders"("customerId");
CREATE INDEX "crafttrack_sample_orders_currentStage_idx" ON "crafttrack_sample_orders"("currentStage");
CREATE INDEX "crafttrack_sample_items_sampleOrderId_idx" ON "crafttrack_sample_items"("sampleOrderId");
CREATE UNIQUE INDEX "crafttrack_sample_stages_sampleOrderId_stage_key" ON "crafttrack_sample_stages"("sampleOrderId","stage");
CREATE INDEX "crafttrack_sample_updates_sampleOrderId_publishedAt_idx" ON "crafttrack_sample_updates"("sampleOrderId","publishedAt");
CREATE INDEX "crafttrack_sample_media_sampleOrderId_idx" ON "crafttrack_sample_media"("sampleOrderId");
CREATE INDEX "crafttrack_sample_media_updateId_idx" ON "crafttrack_sample_media"("updateId");
CREATE INDEX "crafttrack_sample_media_sampleItemId_idx" ON "crafttrack_sample_media"("sampleItemId");
CREATE INDEX "crafttrack_sample_media_dispatchId_idx" ON "crafttrack_sample_media"("dispatchId");
CREATE INDEX "crafttrack_sample_quality_checks_sampleOrderId_checkedAt_idx" ON "crafttrack_sample_quality_checks"("sampleOrderId","checkedAt");
CREATE UNIQUE INDEX "crafttrack_sample_dispatches_reference_key" ON "crafttrack_sample_dispatches"("reference");
CREATE UNIQUE INDEX "crafttrack_sample_dispatches_sampleOrderId_dispatchNumber_key" ON "crafttrack_sample_dispatches"("sampleOrderId","dispatchNumber");
-- composite targets for the order-isolation foreign keys
CREATE UNIQUE INDEX "crafttrack_sample_items_id_sampleOrderId_key" ON "crafttrack_sample_items"("id","sampleOrderId");
CREATE UNIQUE INDEX "crafttrack_sample_updates_id_sampleOrderId_key" ON "crafttrack_sample_updates"("id","sampleOrderId");
CREATE UNIQUE INDEX "crafttrack_sample_dispatches_id_sampleOrderId_key" ON "crafttrack_sample_dispatches"("id","sampleOrderId");
CREATE UNIQUE INDEX "crafttrack_sample_dispatch_items_dispatchId_sampleItemId_key" ON "crafttrack_sample_dispatch_items"("dispatchId","sampleItemId");
CREATE INDEX "crafttrack_sample_dispatch_items_sampleItemId_idx" ON "crafttrack_sample_dispatch_items"("sampleItemId");
CREATE INDEX "crafttrack_sample_dispatch_items_sampleOrderId_idx" ON "crafttrack_sample_dispatch_items"("sampleOrderId");
CREATE UNIQUE INDEX "crafttrack_sample_evaluations_sampleOrderId_key" ON "crafttrack_sample_evaluations"("sampleOrderId");
CREATE INDEX "crafttrack_sample_events_sampleOrderId_occurredAt_idx" ON "crafttrack_sample_events"("sampleOrderId","occurredAt");
CREATE UNIQUE INDEX "crafttrack_sample_notifications_idempotencyKey_key" ON "crafttrack_sample_notifications"("idempotencyKey");
CREATE INDEX "crafttrack_sample_notifications_sampleOrderId_idx" ON "crafttrack_sample_notifications"("sampleOrderId");

-- Foreign keys: customer RESTRICT; a shipped item cannot be deleted (dispatch line -> item RESTRICT);
-- notification -> update SET NULL; everything else CASCADE from the sample order.
ALTER TABLE "crafttrack_sample_orders" ADD CONSTRAINT "crafttrack_sample_orders_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "crafttrack_customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "crafttrack_sample_items" ADD CONSTRAINT "crafttrack_sample_items_sampleOrderId_fkey" FOREIGN KEY ("sampleOrderId") REFERENCES "crafttrack_sample_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "crafttrack_sample_stages" ADD CONSTRAINT "crafttrack_sample_stages_sampleOrderId_fkey" FOREIGN KEY ("sampleOrderId","workflow") REFERENCES "crafttrack_sample_orders"("id","workflow") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "crafttrack_sample_updates" ADD CONSTRAINT "crafttrack_sample_updates_sampleOrderId_fkey" FOREIGN KEY ("sampleOrderId","workflow") REFERENCES "crafttrack_sample_orders"("id","workflow") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "crafttrack_sample_media" ADD CONSTRAINT "crafttrack_sample_media_sampleOrderId_fkey" FOREIGN KEY ("sampleOrderId") REFERENCES "crafttrack_sample_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "crafttrack_sample_media" ADD CONSTRAINT "crafttrack_sample_media_updateId_fkey" FOREIGN KEY ("updateId","sampleOrderId") REFERENCES "crafttrack_sample_updates"("id","sampleOrderId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "crafttrack_sample_media" ADD CONSTRAINT "crafttrack_sample_media_sampleItemId_fkey" FOREIGN KEY ("sampleItemId","sampleOrderId") REFERENCES "crafttrack_sample_items"("id","sampleOrderId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "crafttrack_sample_media" ADD CONSTRAINT "crafttrack_sample_media_dispatchId_fkey" FOREIGN KEY ("dispatchId","sampleOrderId") REFERENCES "crafttrack_sample_dispatches"("id","sampleOrderId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "crafttrack_sample_quality_checks" ADD CONSTRAINT "crafttrack_sample_quality_checks_sampleOrderId_fkey" FOREIGN KEY ("sampleOrderId","workflow") REFERENCES "crafttrack_sample_orders"("id","workflow") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "crafttrack_sample_dispatches" ADD CONSTRAINT "crafttrack_sample_dispatches_sampleOrderId_fkey" FOREIGN KEY ("sampleOrderId") REFERENCES "crafttrack_sample_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "crafttrack_sample_dispatch_items" ADD CONSTRAINT "crafttrack_sample_dispatch_items_dispatchId_fkey" FOREIGN KEY ("dispatchId","sampleOrderId") REFERENCES "crafttrack_sample_dispatches"("id","sampleOrderId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "crafttrack_sample_dispatch_items" ADD CONSTRAINT "crafttrack_sample_dispatch_items_sampleItemId_fkey" FOREIGN KEY ("sampleItemId","sampleOrderId") REFERENCES "crafttrack_sample_items"("id","sampleOrderId") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "crafttrack_sample_evaluations" ADD CONSTRAINT "crafttrack_sample_evaluations_sampleOrderId_fkey" FOREIGN KEY ("sampleOrderId") REFERENCES "crafttrack_sample_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "crafttrack_sample_events" ADD CONSTRAINT "crafttrack_sample_events_sampleOrderId_fkey" FOREIGN KEY ("sampleOrderId") REFERENCES "crafttrack_sample_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "crafttrack_sample_notifications" ADD CONSTRAINT "crafttrack_sample_notifications_sampleOrderId_fkey" FOREIGN KEY ("sampleOrderId") REFERENCES "crafttrack_sample_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "crafttrack_sample_notifications" ADD CONSTRAINT "crafttrack_sample_notifications_updateId_fkey" FOREIGN KEY ("updateId") REFERENCES "crafttrack_sample_updates"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Data API hardening (same pattern as the earlier CraftTrack migrations): RLS on, no policies,
-- nothing granted to PUBLIC / anon / authenticated. Access rules live in the server routes.
REVOKE ALL ON TABLE
  "crafttrack_sample_orders","crafttrack_sample_number_sequences","crafttrack_sample_items","crafttrack_sample_stages",
  "crafttrack_sample_updates","crafttrack_sample_media","crafttrack_sample_quality_checks","crafttrack_sample_dispatches",
  "crafttrack_sample_dispatch_items","crafttrack_sample_evaluations","crafttrack_sample_events","crafttrack_sample_notifications"
FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE
      "crafttrack_sample_orders","crafttrack_sample_number_sequences","crafttrack_sample_items","crafttrack_sample_stages",
      "crafttrack_sample_updates","crafttrack_sample_media","crafttrack_sample_quality_checks","crafttrack_sample_dispatches",
      "crafttrack_sample_dispatch_items","crafttrack_sample_evaluations","crafttrack_sample_events","crafttrack_sample_notifications"
    FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE
      "crafttrack_sample_orders","crafttrack_sample_number_sequences","crafttrack_sample_items","crafttrack_sample_stages",
      "crafttrack_sample_updates","crafttrack_sample_media","crafttrack_sample_quality_checks","crafttrack_sample_dispatches",
      "crafttrack_sample_dispatch_items","crafttrack_sample_evaluations","crafttrack_sample_events","crafttrack_sample_notifications"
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
ALTER TABLE "crafttrack_sample_evaluations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "crafttrack_sample_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "crafttrack_sample_notifications" ENABLE ROW LEVEL SECURITY;
