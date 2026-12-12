# Sample Tracking: final data model (two workflows, one set of tables)

Status: implemented locally, **not applied to any database**. Migration: `prisma/migrations/20261212120000_crafttrack_sample_tracking/migration.sql` (12 tables, 10 enums, additive only). Feature flag `CRAFTTRACK_SAMPLES_ENABLED` (default OFF: every sample route/page returns 404).

## Workflows (`SampleWorkflow`)
| Workflow | Customer-facing name | Stages | For |
|---|---|---|---|
| `CUSTOMER_REQUEST` | Customer Sample Request | Sample Order Received → Sample Preparation → Sample Quality Check → Ready for Dispatch → Dispatched → Client Evaluation | new-preparation samples |
| `READY_DISPATCH` | Ready Sample Dispatch | Samples Being Sent → Ready to Dispatch → Dispatched (then Client Review) | samples that already exist |

Ready Sample Dispatch has **no** preparation or quality-check stage, progress updates or quality checks, enforced in the database (composite FK `(sampleOrderId, workflow) → orders(id, workflow)` plus `CHECK (workflow = 'CUSTOMER_REQUEST')` on updates and quality checks; a CHECK on orders restricts `currentStage` to the workflow's own stages).

## Tables
| Table | Purpose / key rules |
|---|---|
| `crafttrack_sample_orders` | One sample order. `sampleNumber` `TGI-SMP-YYYY-NNNN` (CHECK + UNIQUE), `workflow`, `currentStage`, `lastDispatchNumber` (atomic per-order counter), `evaluationRequestedAt/By` (admin enabled evaluation), `closedAt` + `outcome` (APPROVED / NOT_APPROVED; both or neither; closing requires evaluation requested). FK customer = RESTRICT. |
| `crafttrack_sample_number_sequences` | One counter row per year (Asia/Kolkata year), advanced by a single atomic upsert. Separate from Production Tracking order numbers. |
| `crafttrack_sample_items` | Item(s) of an order: type (7 incl. CUSTOM + label), name, short description, `quantityRequested ≥ 1`, `quantityDispatched` with `CHECK 0 ≤ dispatched ≤ requested`. |
| `crafttrack_sample_stages` | One row per stage of the order's workflow (6 or 3), UNIQUE (order, stage). Carries `workflow`, locked to the order's by composite FK `(sampleOrderId, workflow) → orders(id, workflow)`; CHECK `workflow_stage_check` allows only that workflow's own stages at their fixed positions, so a READY_DISPATCH order can never hold ORDER_RECEIVED / PREPARATION / QUALITY_CHECK / READY_FOR_DISPATCH / CLIENT_EVALUATION rows and a CUSTOMER_REQUEST order can never hold SAMPLES_BEING_SENT / READY_TO_DISPATCH. |
| `crafttrack_sample_updates` | Progress updates (Customer Request only). Draft until published. CHECK `workflow = 'CUSTOMER_REQUEST'` and CHECK `updates_stage_check`: `stage` must be one of the six Customer Request stages (never SAMPLES_BEING_SENT / READY_TO_DISPATCH). |
| `crafttrack_sample_media` | Images only. `kind` = UPDATE_PHOTO / ITEM_PHOTO / COURIER_DOCUMENT with exactly one matching parent (CHECK). **Order isolation:** the parent keys are composite, `(updateId, sampleOrderId) → updates(id, sampleOrderId)`, `(sampleItemId, sampleOrderId) → items(id, sampleOrderId)`, `(dispatchId, sampleOrderId) → dispatches(id, sampleOrderId)`, so media can only attach to a parent of its own order. Private until `isPublished` (CHECK `isPublished ⇔ publishedAt`). |
| `crafttrack_sample_quality_checks` | Basic PASS / FAIL + note (Customer Request only). No checklist. |
| `crafttrack_sample_dispatches` | One shipment: `reference` `TGI-SMP-YYYY-NNNN-D01…` (CHECK + UNIQUE), courier, AWB, optional tracking URL, dispatched / expected / actual delivery dates. UNIQUE (order, dispatchNumber). |
| `crafttrack_sample_dispatch_items` | Lines: which item and how many in each dispatch. Carries `sampleOrderId`; composite FKs `(dispatchId, sampleOrderId) → dispatches(id, sampleOrderId)` (CASCADE) and `(sampleItemId, sampleOrderId) → items(id, sampleOrderId)` (RESTRICT) make it impossible to link a dispatch and an item of different orders. UNIQUE (dispatch, item). |
| `crafttrack_sample_evaluations` | The customer's decision: APPROVED / NOT_APPROVED only, optional 1–5 rating, optional feedback ≤ 2000. One per order (UNIQUE). **No revision option exists anywhere.** |
| `crafttrack_sample_events` | Internal audit trail (never shown to customers). |
| `crafttrack_sample_notifications` | Email log with UNIQUE `idempotencyKey` (e.g. `sample-dispatched:{dispatchId}`). `sentAt` is nullable and set **only** on successful delivery (CHECK `status = 'SENT' ⇔ sentAt IS NOT NULL`); `attemptedAt` records the last reserve/attempt and is the PENDING lease clock. |

All 12 tables: RLS enabled, no policies, all privileges revoked from PUBLIC / anon / authenticated (same hardening as the existing CraftTrack tables).

## Composite unique keys (targets of the isolation foreign keys)
`orders(id, workflow)`, `items(id, sampleOrderId)`, `updates(id, sampleOrderId)`, `dispatches(id, sampleOrderId)`. Each is a superset of the primary key, so adds no new restriction on data; it only lets child tables reference the pair.

## Quantity safety
`quantityDispatched` only changes through `UPDATE … SET q = q + $1 WHERE id=$2 AND sampleOrderId=$3 AND q + $1 <= quantityRequested`. Zero rows updated aborts and rolls back the whole dispatch transaction. The row-level lock serialises concurrent dispatches; the DB CHECK is the backstop. Proven with 14 parallel real connections (exactly 5 of 14 succeed for 5 requested).

## Customer evaluation / review
Available only when **all** hold: every item fully dispatched, every dispatch marked delivered, and an admin enabled it. After that: no new dispatches, items locked. Not Approved closes the sample; nothing is created automatically.

## What customers can see
Own samples only (account-scope password login; order-scope sessions get 404). Only published photos/updates; dispatch and courier details only once the sample is at Dispatched; courier receipt only once published. Internal notes, quality checks, events, notifications, admin identities and storage paths are never selected.
