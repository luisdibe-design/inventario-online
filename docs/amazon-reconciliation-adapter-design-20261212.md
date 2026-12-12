# Amazon reconciliation and compatibility adapter design — draft

Scope: Amazon MX Easy Ship and Seller Flex only. FBA remains reporting-only. This is an offline design; it is not wired to active Edge Functions.

## 1. Compatibility adapter contract

Active ODKL `interbase-transfer` v4 actions remain stable during a staged transition:

| Action | Existing contract | Transitional behavior |
|---|---|---|
| `check` | Active SKU lookup and available stock | Preserve exact response shape; reject ambiguous case-insensitive matches |
| `status` | Legacy ledger state | Return legacy fields plus attempt evidence when present; never synthesize state |
| `debit` | Legacy debit RPC | For legacy caller, preserve v4 path until cutover. New caller must supply idempotency key and receive attempt UUID + exact salida movement UUID |
| `compensate` | Legacy order/SKU compensation | Keep legacy only for rows created by legacy path. New attempt requires attempt UUID + expected source movement UUID |

Do not let legacy and attempt-scoped paths write the same order/SKU concurrently. The adapter must determine one mode per transfer before beginning any debit and persist that choice. Do not infer attempt ownership from a matching order/SKU alone.

### Critical legacy RPC defect retained for compatibility planning

The current `interbase_transfer_debit` reopens a compensated ledger row by clearing the previous source and compensation movement IDs. On a later stock shortage it may set status to `compensated` despite inserting no compensation entrada. The new adapter must not rely on this status as evidence. Do not modify the live legacy RPC until a reconciliation and cutover plan is approved.

## 2. BIKEBEAT read-only reconciliation contract

The local transaction in `process_amazon_order_inventory_with_interbase_transfers` is the authoritative BIKEBEAT operation for now:
- It locks the Amazon order row.
- It inserts transfer-in movements with reference `INTERBASE-IN-AMZ-{order}-{SKU}`.
- It invokes `process_amazon_order_inventory`, which verifies each eligible sale movement using `AMZ-{order}-{itemId}` and the linked `movement_id`.
- The movement trigger handles virtual kit component consumption within the same local database transaction.

A read-only reconciliation operation should accept order ID and the exact expected transfer list. For each transfer, it must fetch:
1. Exact BIKEBEAT transfer-in movement by reference, product, type, and quantity.
2. Every eligible Amazon item row for the order/SKU and its linked movement; verify movement UUID, product, `salida`, quantity, and exact `AMZ-{order}-{itemId}` reference.
3. Query completeness/error status.

Strict outcomes:
- `committed`: exactly one matching transfer-in movement and all eligible item sale movements verified.
- `definitive_rollback`: all reads completed, no transfer-in movement exists, and no eligible sale movement exists. The BIKEBEAT operation is transactional, so this is evidence that local transaction did not commit.
- `unknown`: any partial/mismatched/duplicate evidence, missing rows that should exist, failed/incomplete read, or unrecognized state.

Never infer `definitive_rollback` from an HTTP error, timeout, empty partial response, or a single missing movement query. Never compensate ODKL when outcome is `committed` or `unknown`.

## 3. Compensation ownership

Compensation is permitted only when all are true:
- BIKEBEAT outcome is `definitive_rollback`.
- The ODKL debit was created by this exact attempt, not merely found as already debited.
- Attempt UUID and exact source movement UUID are known.
- ODKL compensation validates the source movement and records a separate compensation movement atomically.

An already-debited transfer from an earlier invocation is preserved for reconciliation; it is not owned by the current invocation.

## 4. Implementation boundary

The new pure helper `amazon-bikebeat-reconciliation.mjs` and tests encode these classifications only. It does not query a database, call Amazon, or change production behavior. A future Edge Function integration must build exact evidence inputs from read-only database queries, then invoke this pure policy. If any query fails, set `readComplete=false`.

## 5. Required tests before wiring

- One exact inbound + every exact sale movement => committed.
- No inbound and no eligible sale movement after complete reads => definitive rollback.
- Inbound only, sale only, duplicate inbound, wrong product/SKU/quantity/reference, or incomplete reads => unknown.
- Compensation blocked for committed/unknown outcomes.
- Compensation blocked for already-debited transfers not created by the current attempt.
- Existing kit trigger side effects and multi-line SKU orders included in integration fixture.
- Concurrent duplicate attempts and trigger-failure rollback tested in isolated PostgreSQL.

## Current status

Design and pure policy only. No SQL applied, no production function changed, no cron changed, no inventory or order data changed.
