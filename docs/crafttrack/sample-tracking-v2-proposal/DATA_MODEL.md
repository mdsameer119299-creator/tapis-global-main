# Sample Tracking v2 data model (PROPOSAL, for review; nothing applied)

Order -> Items -> (Quality batches | Dispatch lines) ; Order -> Dispatches (D01, D02, ...) ; Order -> one Evaluation Request (fixes scope) -> one Evaluation.

| Table | Purpose |
|---|---|
| sample_orders | The request: TGI-SMP-YYYY-NNNN, customer, six-stage `currentStage`, atomic `lastItemNumber` / `lastDispatchNumber` counters, closedAt/outcome. No product fields any more. |
| sample_items | One per sample line: type (machine-made, hand-tufted, hand-knotted, jute, colour/yarn, material, custom), specs, `sourcing` (NEW_PREPARATION / EXISTING_READY), quantities requested / available / dispatched, status, and ready-sample details (source, location, description, condition). |
| sample_quality_checks | Per ITEM (new-preparation only). A PASS batch adds `quantityPassed` to the item's available quantity. |
| sample_dispatches | Many per order. `reference` TGI-SMP-2026-0001-D01..., courier, AWB, tracking URL, dispatched / expected / actual delivery dates. |
| sample_dispatch_items | Item + quantity in each dispatch. |
| sample_dispatch_media | Optional courier receipt / parcel photo (private, via media-storage abstraction). |
| sample_evaluation_requests (+ _request_dispatches) | Admin requests evaluation; lists the delivered dispatches that are in scope. One per order. |
| sample_evaluations | Customer decision APPROVED / NOT_APPROVED, optional rating and feedback; tied to the request. Once only. |
| sample_updates / media / events / notifications / number_sequences / stages | As before; updates may reference an item, events reference item/dispatch, notifications reference dispatch (idempotency `sample-dispatched:{dispatchId}`). |

## Quantities (per item)
requested >= available >= dispatched >= 0 (DB CHECK). remaining-to-send = available - dispatched; still-to-prepare = requested - available.
Dispatch creation runs in one transaction: compare-and-set `UPDATE item SET quantityDispatched = quantityDispatched + n WHERE quantityDispatched + n <= quantityAvailable`; 0 rows => rejected, rolled back. The CHECK is the last line of defence.

## Workflow (six stages kept; dispatch decoupled from preparation)
1. Order Received: needs >= 1 item to advance.
2. Preparation / 3. Quality Check: only new-preparation items. If EVERY item is EXISTING_READY, stages 2-3 are marked SKIPPED ("not required") and the order moves straight to Ready for Dispatch.
4. Ready for Dispatch: every new-preparation item has >= 1 PASS batch (approved quality gate) and something is dispatchable.
5. Dispatched: >= 1 dispatch recorded. Further dispatches can be added in this stage any time (no stage restart), until evaluation is requested.
6. Client Evaluation: admin "Request evaluation" picks delivered dispatches (actual delivery date set). Customer sees and evaluates exactly those dispatches/items. Decision closes the order; no revision option; follow-up = new sample order.

## Customer visibility
Items (type, specs, quantities, status) and dispatches (reference, courier, AWB, link, dates, lines) are visible; quality checks, ready-source/location/condition, internal events and unpublished media are not.

## Decisions I need from you (defaults used above)
1. Cap `available <= requested` (no over-supply per item). Say if you want spare stock allowed.
2. All-existing-ready orders SKIP stages 2-3 (new SKIPPED status). Alternative: keep the one-stage-at-a-time rule and click through.
3. No new dispatch after evaluation is requested (a later shipment = new sample order).
4. Evaluation is per order, scoped to the delivered dispatches chosen at request time.
5. Courier receipt/photo hidden from customer by default (per-file toggle).
