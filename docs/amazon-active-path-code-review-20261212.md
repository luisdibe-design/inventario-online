# Amazon active-path code review — findings and remediation order

Date: 12 Dec 2026
Projects: BIKEBEAT and ODKL
Branch: fix/amazon-recovery-safety-20261212

Read-only review of deployed Edge Function and SQL RPC definitions. No Supabase source was changed. No SQL, inventory, movement, order, cron, or deployment writes were performed.

## Reviewed components

- BIKEBEAT amazon-order-event-process v18
- BIKEBEAT amazon-order-review-recovery v10
- BIKEBEAT process_amazon_order_inventory wrapper
- BIKEBEAT process_amazon_order_inventory_with_interbase_transfers
- BIKEBEAT process_amazon_order_inventory_legacy_20261211
- BIKEBEAT apply_movement_to_stock trigger
- ODKL interbase-transfer v4
- ODKL interbase_transfer_debit
- ODKL interbase_transfer_compensate

## Critical findings

### CRIT-1 — Previously debited transfers can be compensated by a later failure

In BIKEBEAT amazon-order-event-process v18, the transfer loop calls ODKL debit only when alreadyDebited is false, but pushes every transfer into the completed array, including entries already debited before this invocation. If a later step throws, the catch block compensates every entry in completed.

Risk: a transfer that existed before this invocation can be compensated even though this invocation did not create its debit. That can reverse valid ODKL stock and desynchronize BIKEBEAT/ODKL.

Correction:
- Track newlyDebitedThisRun separately from preexistingDebits.
- Only compensate a debit created by this invocation, and only after BIKEBEAT definitively confirms the inbound+sale transaction did not commit.
- If BIKEBEAT response is lost, query deterministic movement references first. Never compensate on uncertainty.
- Ultimately use persisted attempt IDs and saga states; an in-memory list is only an interim guard.

### CRIT-2 — ODKL can mark insufficient stock as compensated without a compensation movement

In ODKL interbase_transfer_debit, when a prior attempt number is greater than 1 and product stock is insufficient, the function updates ledger status to compensated although it creates no compensation entrada and sets no compensation movement ID.

Risk: ledger state falsely claims compensation and can make later retry logic treat the row as safe to reopen.

Correction:
- Never set compensated on insufficient stock.
- Keep shortage distinct from compensation.
- The current ledger CHECK constraint only allows debited and compensated. Store richer in-flight/shortage states in a new attempt table or use a separately reviewed additive schema change. Do not falsify compensation to satisfy the old constraint.
- A new attempt is allowed only after a real compensation movement is confirmed or the previous attempt is conclusively known never to have debited.

### CRIT-3 — ODKL retry overwrites previous attempt movement evidence

When a compensated ledger is reopened, interbase_transfer_debit increments attempt_no and clears source_movement_id and compensation_movement_id on the single current ledger row.

Risk: previous attempt evidence is erased from the current ledger record.

Correction:
- Keep the existing ledger as a compatibility/current-state lookup.
- Add append-only interbase_transfer_attempts with unique (line_key, attempt_no), immutable idempotency key, source movement ID and compensation movement ID.
- Never clear movement references from completed attempt rows.
- Update the current-state ledger only as a projection after attempt and movement evidence are confirmed.

## High-priority findings

### HIGH-1 — Recovery cooldown is recorded even when processing remains unresolved

BIKEBEAT amazon-order-review-recovery v10 patches recovery_attempted_at on matching Unshipped events after each processor HTTP response, without classifying the business result. Candidate selection then applies a 24-hour cooldown.

Risk: needs_review, insufficient_stock, or another business failure can be delayed another 24 hours even after relevant stock or mapping changes.

Correction:
- Replace event-level blanket cooldown with incident-level next_retry_at.
- waiting_stock wakes on a relevant stock increase or explicit operator action.
- waiting_mapping waits for mapping/product correction or operator action.
- Only transient technical errors receive persisted exponential backoff.
- HTTP status alone never resolves an incident.

### HIGH-2 — Recovery scans a bounded recent event window

The recovery worker reads at most 1,000 recent review/error/processed events, then limits processing to five orders per run.

Risk: older unresolved work can be starved by newer events; the event history becomes an increasingly fragile work queue.

Correction:
- Select due persisted incidents by next_retry_at, oldest due first, with a strict cap.
- Keep notification events as evidence, not the durable work queue.
- Add a partial due-incident index after confirming schema and query plan.

### HIGH-3 — BIKEBEAT inbound idempotency key is order + SKU, not transfer attempt

The BIKEBEAT transfer RPC uses reference INTERBASE-IN-AMZ-{order_id}-{sku}. It can represent only one transfer for that order/SKU, while ODKL can create numbered retry references.

Risk: attempt history and BIKEBEAT movement evidence are not linked one-to-one.

Correction:
- Use immutable transfer attempt ID in new inbound references and persist movement ID on incident/attempt.
- Retain compatibility lookup for historical references; never rewrite old movements.
- Define aggregation/allocation when multiple order items consume the same physical component SKU.

### HIGH-4 — ODKL compensation is keyed by order + SKU, not exact attempt

interbase_transfer_compensate locks the one current ledger row for order/SKU. It does not accept an attempt ID or expected source movement ID.

Risk: caller cannot explicitly target a specific historical debit attempt.

Correction:
- Add attempt-scoped compensation accepting immutable attempt ID and expected source movement ID.
- Verify attempt is debited, source movement is confirmed, and no compensation movement exists.
- Create exactly one compensation entrada and store its movement ID on that attempt.
- Retain the old RPC for compatibility until callers are migrated and reconciled.

### HIGH-5 — Existing BIKEBEAT kit trigger must remain the single kit expansion path

apply_movement_to_stock expands kit salida movements using active kit_recipes first, then legacy QTY/SKU title parsing. It inserts component salida and virtual kit entrada movements, then applies the original movement stock change. The Amazon event processor skips virtual kit SKUs in interbase preparation and relies on this trigger for component handling.

Risk: a rewrite that manually expands kits or bypasses the movement path could double-debit components or skip virtual-kit replenishment.

Correction:
- Keep the existing kit trigger as the sole kit component movement path.
- Never transfer virtual kit stock from ODKL.
- Test active recipes, legacy QTY/SKU fallback, missing component, insufficient component stock, and nested-kit rejection in disposable PostgreSQL fixtures.

## Safeguards confirmed in reviewed definitions

- BIKEBEAT SQL checks Amazon Mexico marketplace ID A1AM78C64UM0Y8.
- Inventory core permits Unshipped or Shipped; Shipped requires a prior Unshipped ORDER_CHANGE event.
- Inventory core excludes fulfillment programs other than Easy Ship and Seller Flex.
- Active BIKEBEAT mapping and product checks precede sale movements.
- Sale movement references are deterministic per order item: AMZ-{order_id}-{item_id}.
- Wrapper verifies recorded sale movements against product, quantity, type, and reference.
- BIKEBEAT inbound + sale work runs inside one PostgreSQL RPC transaction; an exception rolls back that BIKEBEAT transaction.
- ODKL debit creates a salida movement and stores its movement ID.
- ODKL compensation creates an entrada movement and stores its movement ID when successful.
- ODKL movement trigger applies stock changes on movement insert.

These safeguards do not remove the cross-project crash window between ODKL commit and BIKEBEAT commit.

## Additional design issue: order-item identity vs SKU aggregation

The current processor groups pending Amazon items by BIKEBEAT product ID and aggregates quantities before calculating the ODKL deficit. This avoids repeated transfer for the same SKU within an order. The incident model must preserve each Amazon order-item identity while maintaining a deterministic aggregate transfer identity for the physical SKU. Do not create independent ODKL debits for duplicate same-SKU order items while the current ledger remains unique by order + SKU.

## Remediation sequence

1. Fix CRIT-1 so an invocation never compensates a debit it did not create.
2. Correct CRIT-2 without violating the current ledger CHECK constraint.
3. Add append-only attempt history and attempt-scoped compensation.
4. Add BIKEBEAT incident persistence and due/stock-wakeup selection; remove blanket 24-hour event cooldown.
5. Link BIKEBEAT inbound/sale movements to immutable attempt IDs.
6. Preserve the kit trigger and add PostgreSQL fixture tests.
7. Run read-only reconciliation before enabling any write path.

## Validation boundary

This review inspected deployed source and database function definitions only. It did not execute inventory-changing RPCs, create test movements, alter rows, or run concurrency tests against production. No SQL migration, function deployment, cron modification, or production release has occurred.

These are code-path findings from the current definitions. This report does not claim every defect has already caused a production inventory mismatch.
