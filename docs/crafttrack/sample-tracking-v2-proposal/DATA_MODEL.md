# Sample Tracking v2 data model (PROPOSAL, for review; nothing applied)

Scope: customer-visible tracking and the steps to fulfil and dispatch sample requests. NOT a manufacturing or inventory system.

```
Customer (existing, RESTRICT)
  └─ SampleOrder  TGI-SMP-YYYY-NNNN, six-stage currentStage, lastDispatchNumber, evaluationRequestedAt, closedAt/outcome
       ├─ SampleItem[]        type, product, specs, NEW_PREPARATION | EXISTING_READY, quantityRequested, quantityDispatched
       ├─ SampleStage[6]      PENDING | IN_PROGRESS | COMPLETE | NOT_REQUIRED
       ├─ SampleQualityCheck[] PASS | FAIL + note (latest counts)
       ├─ SampleUpdate[] ─ SampleMedia[]   progress updates + approved photos (draft until published)
       ├─ SampleDispatch[]    TGI-SMP-2026-0001-D01, D02 ... courier, AWB, URL, dates, optional receipt (admin-only)
       │    └─ SampleDispatchItem[]   item + quantity sent
       ├─ SampleEvaluation    APPROVED | NOT_APPROVED, optional 1-5 rating, optional feedback; once
       ├─ SampleEvent[]       audit trail (internal)
       └─ SampleNotification[] email log with idempotency key
```
12 tables (was 10 in v1; the intermediate draft had 15), 9 enums. Cut vs. the previous draft: no QC checklist/batches/passed quantities, no "available" quantity, no item status or item-number counter, no ready-sample enums/location columns, no dispatch media table, no evaluation-request tables, no event/notification item links.

## Quantities
Per item: `quantityRequested`, `quantityDispatched`; remaining = requested - dispatched. DB CHECK: 0 <= dispatched <= requested. Creating a dispatch is one transaction: compare-and-set `quantityDispatched = quantityDispatched + n WHERE quantityDispatched + n <= quantityRequested`; a miss rolls everything back. Dispatch lines and the item counters change together, so they cannot drift.

## Existing ready samples
`sourcing = EXISTING_READY` with a required internal `readyNote` (where it is from, condition). No manufacturing job, no stock tracking. When ALL items are existing-ready, Preparation and Quality Check show **Not Required**; the order goes Order Received -> Ready for Dispatch. A mixed order uses all six stages normally.

## Stage rules (server-enforced, one atomic transaction + audit event per change)
1. Order Received: needs >= 1 item.
2-3. Preparation, Quality Check: new-preparation items only. A basic Pass/Fail is recorded per order.
4. Ready for Dispatch: if any item is NEW_PREPARATION, the latest quality check must be PASS.
5. Dispatched: needs >= 1 dispatch. More dispatches (D02, D03...) can be added in this stage, any date, without restarting anything.
6. Client Evaluation: admin "Request evaluation" requires >= 1 delivered dispatch (actual delivery date set). After that, no new dispatches.

## Evaluation scope
The customer evaluates the sample order, shown as its dispatched items with their dispatch references. They cannot evaluate another order's shipment (ownership check in every query). APPROVED or NOT_APPROVED is mandatory; rating (1-5) and feedback (<= 2000) optional; submitted once; closes the sample; no revision option; no automatic bulk order.

## Customer visibility
Visible: order number, items (type, product, specs, quantities), stages (including Not Required), published updates and photos, dispatches (reference, courier, AWB, link, dates, items and quantities), evaluation form. Never visible: quality checks, readyNote, receipt photo, audit events, unpublished media, other customers' data.

## Security / separation (unchanged)
Feature flag `CRAFTTRACK_SAMPLES_ENABLED` default off; account-scope login only; RLS enabled, no policies, REVOKE from PUBLIC/anon/authenticated on all 12 tables; media only through the existing storage abstraction, streamed through ownership-checked routes; no existing table is altered; customer FK RESTRICT; numbering `TGI-SMP-YYYY-NNNN` from its own sequence with UNIQUE constraint.

## Defaults I used (tell me if you want any changed)
- Dispatch cannot exceed the requested quantity (no spare-stock concept).
- No dispatch after evaluation is requested; a follow-up shipment is a new sample order.
- In a mixed order, ready items ship once the order reaches Ready for Dispatch.
- Courier receipt/photo is admin-only.
