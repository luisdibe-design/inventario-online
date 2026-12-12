# Amazon interbase saga — implementation contract

Date: 12 Dec 2026
Branch: fix/amazon-recovery-safety-20261212

> Design only. Not an executable migration. Not applied to either Supabase project.

## Scope and invariants

This contract applies only to Amazon Seller Central Mexico Easy Ship and Seller Flex inventory processing across BIKEBEAT and ODKL.

- FBA remains reporting-only and never enters the inventory saga.
- BIKEBEAT is the destination inventory and Amazon inventory master.
- Query ODKL only when BIKEBEAT cannot cover the order while preserving the one-piece safety reserve.
- Expand virtual kits into physical component SKUs. Never transfer or debit the virtual kit SKU as physical stock.
- Require the authoritative Amazon event/order-state eligibility gate. A local Shipped label alone is insufficient.
- Every operation must be idempotent and recoverable after process termination.
- There is no cross-project ACID transaction. Coordination is a persisted saga.
- No automatic bulk replay of historical orders.

## Stable identity

Use a physical component line identity composed of Amazon order ID, Amazon order-item ID, and normalized component SKU. Persist a deterministic line_key for this identity.

Do not use only (order_id, sku) for incident identity: one order can contain multiple order items with the same SKU. The existing ODKL current-state ledger remains keyed by (order_id, sku) for compatibility, but new incident and attempt records must preserve order_item_id and line_key.

## Persistence responsibilities

### BIKEBEAT: amazon_inventory_incidents

One row per physical component line; line_key is unique. This is the recovery queue and explanation record.

Required fields:
- Identity: id, order_id, order_item_id, line_key, seller_sku, component_sku, product_id, quantity, fulfillment channel.
- Diagnosis: reason_code, detail JSON, first_event_id, last_event_id.
- State: status, attempt_count, next_retry_at, last_attempt_at, resolved_at.
- Transfer references: ODKL attempt ID, ODKL source movement ID, BIKEBEAT inbound movement ID, BIKEBEAT sale movement ID, and compensation movement IDs where relevant.
- Operator audit: resolution_note, resolved_by, resolved_at, created_at, updated_at.

Statuses:
- waiting_stock: valid order, insufficient physical stock; waits for matching stock increase or explicit operator retry.
- waiting_mapping: missing/inactive mapping or product association; waits for data correction.
- retry_scheduled: transient technical failure with due time.
- processing: claimed by one worker under a lease.
- compensation_pending: ODKL debit exists but BIKEBEAT transfer/sale did not definitively complete.
- manual_review: evidence ambiguous or compensation cannot be confirmed.
- resolved: all required movement and inventory evidence is confirmed.

### ODKL: interbase_transfer_attempts

Append one row per attempt; never overwrite previous evidence.

Unique key: (line_key, attempt_no). Store:
- id, line_key, order_id, order_item_id, sku, attempt_no, quantity.
- status and immutable idempotency_key.
- source_movement_id (ODKL salida), compensation_movement_id (ODKL entrada).
- available_qty_at_check, reserve_qty, checked_at, started_at, updated_at, completed_at, detail JSON.

Statuses:
- started
- blocked_insufficient_stock
- debited
- compensation_pending
- compensated
- manual_review

The existing interbase_transfer_ledger remains a compatibility/current-state index, not attempt history. A later attempt must not clear or replace movement IDs belonging to an earlier attempt. Its existing CHECK constraint only permits debited and compensated; do not broaden it casually. Keep richer in-flight states in the new attempt table and update the compatibility ledger only when its existing semantics are genuinely satisfied.

## Saga protocol

### Phase 0 — qualify and normalize in BIKEBEAT

1. Confirm Amazon MX and Easy Ship or Seller Flex.
2. Confirm authoritative event/order-state eligibility. FBA, Pending-only, cancelled, and unsupported fulfillment paths exit without inventory writes.
3. Resolve active seller-SKU mapping and BIKEBEAT product.
4. Expand kit recipes into physical component lines. Validate integer quantities and aggregate duplicate component SKUs deterministically.
5. Upsert the incident by line_key. Duplicate notifications update event evidence but do not create another active attempt.

### Phase 1 — claim in BIKEBEAT

Atomically claim an incident with a lease token and expiry. Only one worker may own a line. A duplicate notification observes the active claim and exits idempotently. An expired lease is not proof that the previous worker did nothing: inspect persisted ODKL attempt state before reclaiming.

### Phase 2 — calculate stock

1. Read BIKEBEAT physical component stock.
2. If BIKEBEAT alone covers the quantity and preserves the one-piece reserve, do not query ODKL.
3. Otherwise request an ODKL stock check for only the deficit.
4. Missing ODKL product is waiting_mapping or manual_review, not generic insufficient stock.
5. If combined stock cannot cover quantity and reserve, persist waiting_stock. Do not create a debit or compensation record.
6. A stock check is advisory. ODKL debit must re-check and lock stock atomically because stock can change between check and debit.

### Phase 3 — ODKL debit transaction

Call ODKL with a stable idempotency key for this attempt. Inside one ODKL transaction:
1. Lock the relevant product/stock row using the same serialization mechanism as the movement stock trigger.
2. Re-check available quantity and reserve.
3. If insufficient, persist blocked_insufficient_stock without creating a movement. Never label this compensated.
4. If sufficient, create exactly one ODKL salida movement with a deterministic reference containing attempt identity.
5. Verify the movement trigger applied the stock change and record the movement ID.
6. Mark debited only after the salida movement is confirmed.
7. Return a structured result: debited, blocked_insufficient_stock, or manual_review, with attempt and movement IDs.

A timeout after sending the request is an unknown outcome, not proof of failure. Query by idempotency key/reference before attempting anything else.

### Phase 4 — BIKEBEAT inbound + sale transaction

When ODKL confirms debited:
1. Call one BIKEBEAT RPC with transfer attempt ID and source movement ID.
2. Lock the BIKEBEAT incident/order line.
3. Verify no BIKEBEAT inbound or sale movement already exists for this attempt.
4. Insert the BIKEBEAT interbase entrada with deterministic reference.
5. Confirm its movement trigger applied stock.
6. In the same transaction, execute the eligible Amazon sale debit using the existing validated order inventory procedure.
7. Confirm the sale movement and resulting stock.
8. Persist BIKEBEAT inbound and sale movement IDs and mark incident resolved.

Inbound and sale must commit or roll back together. A partial BIKEBEAT transaction must not leave an inbound without its sale debit, or vice versa. Preserve existing kit, reserve, mapping, cancellation, and Amazon event checks.

If BIKEBEAT alone has sufficient stock, skip ODKL and run only the eligible sale transaction with its own stable idempotency key.

### Phase 5 — compensate after definitive BIKEBEAT rollback

If ODKL debit is confirmed but BIKEBEAT definitively confirms its transaction rolled back:
1. Mark incident and ODKL attempt compensation_pending.
2. Request ODKL compensation using the exact attempt ID and source movement ID.
3. In one ODKL transaction, lock the attempt, ensure no compensation movement exists, create exactly one ODKL entrada, verify the stock trigger, record the compensation movement ID, and mark compensated.
4. Allow a new attempt only after compensation is confirmed.
5. A retry after confirmed compensation creates a new attempt_no and preserves all previous IDs.

If the BIKEBEAT response is lost, first query BIKEBEAT by deterministic movement references. It may have committed despite the missing response. Do not compensate until BIKEBEAT definitively confirms non-commit. If either database cannot establish the outcome, set manual_review and block new attempts.

## Recovery matrix

| Persisted evidence | Required action |
|---|---|
| No ODKL attempt | Re-check order eligibility and stock before first attempt |
| blocked_insufficient_stock | Wait for matching ODKL stock increase or explicit operator retry |
| debited + BIKEBEAT inbound and sale confirmed | Resolve; never debit again |
| debited + BIKEBEAT transaction definitively rolled back | Compensate ODKL; then allow a new attempt |
| debited + BIKEBEAT outcome unknown | Query deterministic references; if still ambiguous, manual review |
| compensation_pending | Retry only the idempotent compensation step |
| compensated | New attempt only after fresh eligibility and stock checks |
| Missing movement ID for claimed debit/compensation | Manual review; never infer success from HTTP 200 |
| Duplicate notification | Reuse incident and existing attempt; no duplicate movements |

## Retry and stock wake-up

- waiting_stock: no timer polling. Wake only from a relevant stock-increase event for the affected SKU/base or explicit operator action.
- waiting_mapping: no retry until mapping/product correction or operator recheck.
- Technical transient errors (429, 5xx, network timeout): persisted exponential backoff of 15m, 30m, 60m, 120m, capped at 6h, with strict worker cap and sequential Amazon API calls.
- Unknown outcomes: manual review; never blind retry.
- Existing stock-change outbox may be an input only after its semantics are verified. Do not consume, complete, or mutate unrelated inventory-sync messages. Add a separate idempotent wake path only after that audit.
- No new high-frequency cron. Keep the existing Amazon notification flow primary and do not change backup cadence in this phase.

## Error taxonomy

Business conditions: insufficient_stock, odkl_product_not_found, mapping_inactive, unsupported_fulfillment, order_not_eligible, cancelled_or_reversed.

Technical/recoverable: amazon_429, amazon_5xx, network_timeout, odkl_rpc_unavailable, bikebeat_rpc_unavailable.

Ambiguous/high-risk: unknown_commit_outcome, movement_evidence_mismatch, duplicate_reference_conflict, compensation_unconfirmed.

HTTP 200 is transport success only. Business success requires an explicit result code and matching persisted movement evidence.

## Security and database requirements

- Enable RLS on new internal tables. No anon/authenticated access unless a documented UI read path is approved. Workers use service_role.
- Never expose service_role or the interbase transfer secret to browser code.
- Internal RPCs need narrow EXECUTE grants to service_role/postgres only, explicit SECURITY DEFINER review, fixed search_path, schema-qualified references, and no PUBLIC execute.
- Define and test lock ordering across order line, incident, product, and attempt to avoid deadlocks.
- Use positive-quantity and valid-status constraints. Use foreign keys to movement rows where table ownership permits.
- BIKEBEAT and ODKL migrations are separate. No foreign key can cross projects.
- Add only necessary indexes for due incidents, line identity, attempt identity, status, and movement references after reviewing existing indexes.

## Required tests before production

1. BIKEBEAT-only stock covers sale: ODKL is not queried.
2. BIKEBEAT shortage + ODKL sufficient: exactly one ODKL salida, one BIKEBEAT entrada, one sale salida.
3. Concurrent duplicate notifications: one claim and one movement set.
4. ODKL stock changes between check and debit: atomic debit refuses if no longer sufficient.
5. Worker crash before ODKL call: safe reclaim.
6. Worker crash after ODKL debit: recovery discovers debit and does not debit twice.
7. BIKEBEAT commits but response is lost: recovery discovers inbound + sale and does not compensate.
8. BIKEBEAT rolls back: exactly one ODKL compensation.
9. Compensation response is lost: recovery discovers compensation and does not create another entrada.
10. Compensation fails: incident remains blocked; no new attempt.
11. ODKL SKU missing: visible mapping/product incident; no movement.
12. Stock shortage: no compensation movement; matching stock event wakes exactly once.
13. Two order items share a SKU: separate incident identity and deterministic component aggregation.
14. Kit order: only physical components move; virtual kit SKU untouched.
15. FBA, Pending-only, cancelled, unsupported channel: no inventory mutation.
16. Repeated Shipped event without eligible prior Unshipped evidence: no debit.
17. Amazon 429/5xx: persisted backoff and rate limits respected.
18. Mapping disabled between qualification and commit: transaction rejects safely.
19. Reserve boundary exactly one piece: allowed; below one: blocked.
20. Reversal/refund after confirmed sale: existing reversal path reconciles once and does not reuse transfer attempt IDs.

Tests must include PostgreSQL integration with real trigger/function fixtures and concurrent sessions. Node unit simulations alone are insufficient. Never use production inventory movements as test fixtures because movement triggers enqueue real publication/synchronization side effects.

## Rollout gates

1. Review this contract and active Edge Function/RPC bodies.
2. Produce separate BIKEBEAT and ODKL SQL migrations with rollback scripts; do not apply them during design review.
3. Run migrations on disposable local PostgreSQL fixtures with actual movement triggers and RPCs.
4. Run concurrency, crash, timeout, compensation, and retry tests.
5. Verify RLS, grants, function owners/search_path, indexes, and database advisors.
6. Add read-only reconciliation for open incidents, unmatched ODKL debits, unmatched BIKEBEAT inbounds, and duplicate references.
7. Deploy behind a disabled feature flag; compare read-only classifications before enabling writes.
8. Enable only after explicit approval; monitor and retain immediate rollback.
9. Never bulk replay historical orders automatically.

## Not performed

No SQL executed. No tables, constraints, triggers, RPCs, Edge Functions, cron schedules, order rows, movements, or inventory values changed. No Supabase branch/project created and no additional cost incurred.
