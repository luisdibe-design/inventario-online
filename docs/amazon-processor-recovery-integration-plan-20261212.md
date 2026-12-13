# Amazon processor integration plan — offline implementation draft

Date: 2026-12-12
Branch: fix/amazon-recovery-safety-20261212
Scope: Amazon MX Easy Ship and Seller Flex. FBA remains report-only.

## Goal
Integrate the existing pure safety policies into the Amazon event processor and recovery worker without changing active production functions yet. This document defines call order, persisted evidence, and fail-closed behavior.

## Non-negotiable invariants
1. Never compensate an ODKL debit unless BIKEBEAT read-only reconciliation proves the local transaction definitively rolled back.
2. Compensate only a debit created by the same immutable attempt. A pre-existing debit is never owned by the current invocation.
3. Never treat HTTP 200 as business success. Parse and validate the structured business result.
4. Never interpret a timeout, incomplete query, missing pagination page, or mismatched movement as rollback.
5. Never write a BIKEBEAT transfer-in twice for the same attempt. Preserve the existing RPC transaction that inserts inbound movements and records sale movements together.
6. Keep kit expansion exclusively in the BIKEBEAT movement trigger. Do not transfer virtual kit parent SKUs from ODKL.
7. Keep active ODKL v4 contract intact until legacy rows and callers are inventoried and reconciled.
8. A single order + physical SKU must use exactly one protocol (legacy or attempt-scoped); overlap blocks automatic mutation.
9. Do not retry shortage or mapping failures on a timer. Wake shortage only from a confirmed relevant stock increase; wake mapping only from mapping/product change or operator action.
10. Preserve Easy Ship / Seller Flex eligibility, Mexico marketplace guard, Unshipped gating, FBA report-only behavior, and current reserve/kit calculations.

## Proposed event-processor sequence

### A. Normalize and classify order
- Verify marketplace is Amazon Mexico.
- Fetch and validate order state and event history.
- Allow inventory processing only for eligible Easy Ship or Seller Flex orders at the existing Unshipped transition; Shipped is acceptable only when existing Unshipped ORDER_CHANGE evidence is present.
- Save FBA sales for reporting only and exit before inventory writes.
- Resolve each order item to its BIKEBEAT mapping/product.
- Group physical demand by BIKEBEAT product/SKU while retaining every Amazon order-item ID and exact sale reference.
- Skip virtual kit parent SKUs from interbase transfer preparation. Existing BIKEBEAT movement trigger remains responsible for component consumption.

### B. Create or claim durable incident and attempt
- Upsert one durable incident per order + physical SKU, retaining constituent order-item IDs.
- Claim with a lease token and expiry; only the lease holder may advance the attempt.
- Create an append-only attempt row with immutable attempt UUID, idempotency key, order ID, SKU, required transfer quantity, attempt number, and initial state.
- Enforce a unique active attempt per order + SKU and a unique idempotency key.
- On expired lease, perform read-only reconciliation first. Never start another debit merely because a lease expired.

### C. Select ODKL protocol before any debit
- Read both legacy ledger and append-only attempt evidence for order + SKU.
- If both exist, stop with manual review.
- If a legacy row exists, preserve v4 read compatibility. Do not use new attempt mutation RPCs on that line.
- If an attempt exists, require its exact attempt UUID for all mutations.
- If no row exists, only attempt-scoped debit may create a new attempt.
- check remains read-only and must preserve current response compatibility; ambiguous SKU matches fail closed.

### D. Debit ODKL
- New debit call includes attempt UUID/idempotency key.
- Response must include exact ODKL salida movement UUID and explicit business action.
- Independently verify the movement exists with expected product, SKU, quantity, type salida, order/attempt reference, and matching attempt UUID.
- Only after verification mark attempt debited and store source movement UUID.
- insufficient_source_stock becomes waiting_stock; it is not compensated and creates no fake compensation evidence.
- If response is ambiguous, keep state unknown/manual review and reconcile read-only. Never issue another debit until its result is known.

### E. Commit BIKEBEAT local transaction
- Call existing BIKEBEAT process_amazon_order_inventory_with_interbase_transfers transaction for the exact aggregate transfer list.
- Retain current deterministic historical transfer reference for legacy rows. For new attempts, do not change the live RPC reference format until a versioned BIKEBEAT RPC accepts attempt UUID and persists exact inbound movement UUID.
- BIKEBEAT transaction must insert transfer-in movements and process order-item sale movements atomically, preserving existing movement triggers, reserve logic, and kit behavior.
- Successful HTTP response is not enough; validate business result and reconcile movement evidence.

### F0.1. Supabase REST reader contract and kit boundary
- The branch now contains a read-only REST reader using the BIKEBEAT service-role credential only inside the Edge Function. It requests `Prefer: count=exact`, uses bounded `Range` pages, and refuses completeness when `Content-Range` is absent, totals change, a page is empty early, or the page cap is reached.
- Inbound lookup fetches every row with the exact reference, deliberately without filtering product_id, so duplicate references attached to a different product remain visible and can be rejected by the classifier.
- Sale lookup enumerates the entire persisted order-item set and compares it to all order-item IDs independently supplied from the Amazon API response. It then verifies the eligible item subset and fetches every linked movement by ID. It never trusts a partial page or a DB-only item count.
- This direct-item reader is valid only when the transferred physical SKU is also the mapped Amazon line product. Virtual kit components are a different evidence shape: the current stock trigger creates component exits with `KIT-COMPONENTE-{kit movement UUID}`, not the Amazon `AMZ-{order}-{itemId}` reference. Therefore kit-component reconciliation needs its own explicit parent-movement-to-component-movement join and must remain `unknown` until that relationship is proven. Never infer a kit component debit from a parent line alone.

- Added a separate read-only kit-component reader that queries exact references `KIT-COMPONENTE-{parent movement UUID}` for a complete set of parent movement IDs, with the same strict pagination/Content-Range validation. It returns raw component movement identity (UUID, product, type, quantity, reference); it does not treat `KIT-REPOSICION-{parent UUID}` as physical component consumption.
- Added a pure kit classifier. It verifies the Amazon parent sale movement against the exact order-item reference, then compares every component movement against an explicit sale-time composition snapshot (component product IDs and consumed quantities). Multiple kit lines are isolated by their own parent movement UUID.
- Critical limitation: no verified historical sale-time kit composition/consumption snapshot has been established in the current schema review. A current `kit_recipes` row or editable product title is not proof of what the trigger used at the time of a historical sale. Therefore, without a persisted sale-time snapshot, the classifier deliberately returns `unknown`; it cannot infer expected quantities from current recipes or parent kit quantity. The zero-component case is accepted only when the sale-time snapshot explicitly records zero consumed quantity (e.g. all virtual kit stock already existed).

### F0. Read-only reconciliation adapter boundary
- The pure adapter `amazon-bikebeat-reconciliation-adapter.mjs` now coordinates two injected read-only readers: exact inbound movement evidence and the complete eligible sale-item set.
- Each reader must return `{ rows, complete: true }`; `complete` is valid only after every page is read and the total is independently verified. A missing reader, timeout, malformed result, or incomplete page returns `unknown`.
- The adapter never writes, retries, or compensates. It only passes fully enumerated evidence to the pure classifier.
- The adapter is not wired to Supabase REST queries or the event processor yet. Production query pagination, count verification, exact filters, and authorization still require implementation and review.

### F. Reconcile before compensation or retry
For every attempted physical SKU:
- Query exact BIKEBEAT inbound reference(s), product ID, type, quantity, and movement UUID.
- Query the complete set of eligible Amazon order items for order/SKU; verify row count equals independently established expected count.
- For every item verify linked movement UUID, product, type salida, quantity, and exact AMZ-{order}-{itemId} reference.
- Exactly one inbound and every eligible sale item match: mark BIKEBEAT committed and complete saga.
- All reads completed, no inbound exists, and no eligible sale movement exists: definitive rollback. Only then may a debit created by this exact attempt be compensated.
- Otherwise mark unknown/manual review. Never compensate and never automatically retry.

### G. Exact ODKL compensation
- Call new attempt-scoped compensation with attempt UUID and expected source movement UUID.
- RPC must lock attempt, verify state debited, verify source movement identity, reject existing compensation movement, insert one ODKL entrada, and persist its UUID atomically.
- compensated is valid only if compensation entrada exists and matches exact product, quantity, reference, and attempt.
- Legacy v4 compensation is never used for new attempt rows.

## Recovery worker
- Query due durable incidents ordered by next_retry_at, oldest first, with strict cap of five sequential orders per invocation.
- Do not scan notification history as the durable work queue.
- waiting_stock: no timer retries. Wake only on confirmed positive stock entry for exact ODKL SKU, then re-check stock and reserve.
- waiting_mapping: wake only on mapping/product correction or explicit operator action.
- Technical transient failure (429, 5xx, network failure) receives persisted exponential backoff: 15m, 30m, 60m, 120m, capped at 6h.
- Before every retry after timeout/lease expiry, perform read-only reconciliation and inspect ODKL attempt evidence.
- Do not use current blanket 24-hour recovery_attempted_at cooldown as incident retry policy.
- HTTP 200 with ok:false, needs_review, shortage, or unresolved business state is not success and must not clear incident.

## Cancellation and duplicate event handling
- Cancellation must not blindly reverse an attempt. First read Amazon current authoritative state and reconcile both databases.
- If BIKEBEAT sale committed, use existing approved cancellation/restock workflow; do not compensate ODKL as if BIKEBEAT rolled back.
- Duplicate notifications resolve to same incident and attempt idempotency key.
- Same order/SKU multiple Amazon item lines are preserved individually for sale verification but aggregated once for physical transfer calculation.

## Required tests before wiring

### Pure policy
- All existing classifier and compensation tests.
- Complete eligible-item count mismatch => unknown.
- Multiple same-SKU order lines: every item reference and movement verified.
- Wrong product UUID on inbound or sale movement => unknown.
- Existing legacy row + attempt row => blocked.
- Already-debited ODKL transfer cannot be compensated by later invocation.
- Shortage never creates a compensation status.

### Isolated PostgreSQL integration (not production)
- ODKL debit idempotency under concurrent duplicate calls.
- Exact attempt-scoped compensation and duplicate compensation rejection.
- BIKEBEAT inbound + sale transaction commit/rollback.
- Trigger failure rolls back all local BIKEBEAT movements.
- Active kit recipe and legacy QTY/SKU fallback remain correct.
- Insufficient component stock and nested kit fail safely.
- RLS, SECURITY DEFINER owner, search_path, grants, and service-role-only execution.
- Lock ordering and deadlock behavior across retries.
- Crash windows after ODKL debit, after BIKEBEAT commit, and after response loss.

## Deployment gates
Do not deploy until all of the following exist:
1. Versioned ODKL attempt RPC contract with migration and exact movement evidence.
2. Versioned BIKEBEAT RPC contract that stores attempt identity without changing legacy movement references.
3. Incident and attempt schemas plus least-privilege grants.
4. Read-only reconciliation adapter with verified complete enumeration.
5. Isolated PostgreSQL tests and CI passing.
6. Dry-run report against production data proving legacy/attempt separation and identifying existing unresolved rows.
7. Reviewed rollback plan and explicit user approval for each production write/deployment.

## Current implementation status (updated 2026-12-12)
Offline branch work only; production remains unchanged.

- Read-only snapshots of active BIKEBEAT v18 event processor, BIKEBEAT v10 recovery worker, and ODKL v4 transfer endpoint are present in the branch.
- The BIKEBEAT event processor snapshot has a fail-closed catch path: it no longer blindly compensates ODKL transfers after an ambiguous BIKEBEAT error/timeout. It returns `ok:false`, `needs_review:true`, unknown inventory-modification state, and requires reconciliation.
- Pure ambiguity policy and ODKL protocol-selection helpers are present. The ODKL selector blocks overlap between legacy ledger and attempt evidence, keeps legacy rows read-only, and requires exact attempt identity for attempt-scoped mutations.
- The ODKL protocol selector's checked-in Node test file was executed: 9 tests passed.
- BIKEBEAT reconciliation classifier and tests exist, including complete eligible-item count, exact movement identity, and fail-closed outcomes. Its adapter is not wired into the live processor.
- Durable incidents/leases/attempt RPCs, exact attempt-scoped ODKL mutations, and recovery-worker integration are not complete. Recovery worker v10 snapshot remains unchanged; cancellation path still needs separate review.
- SQL/Edge integration tests in isolated PostgreSQL/Deno are unavailable and have not been run. No SQL was applied.
- No Edge Function was deployed or modified in Supabase. Active production versions remain unchanged. No order, inventory, movement, cron, or production data was changed.
- No new Supabase project/branch or paid resource was created.

The event processor snapshot is a proposed offline patch, not a deployable production release. Continue to hold deployment until every gate above is satisfied.


## Kit reconciliation implementation boundary (2026-12-12)

The offline branch now includes `amazon-kit-reconciliation.mjs` and its Node test source, plus `readKitComponentMovements(parentMovementIds)` in the read-only REST reader. The classifier returns:
- `verified` only when parent identity, full component set, component product IDs, movement types, quantities, and sale-time snapshot all agree;
- `mismatch` for contradictory or duplicate evidence;
- `unknown` for incomplete reads or missing/invalid historical snapshot.

This is intentionally not wired to the event processor. No sale-time composition snapshot table/column or trigger capture has been implemented. The helper and reader test files are authored but not executed against the exact checked-in files; no isolated PostgreSQL/Deno environment is available.

## Sale-time kit composition snapshot (read-only schema/source review, 2026-12-12)

- Inspected the live BIKEBEAT definitions of apply_movement_to_stock(), process_amazon_order_inventory(), and process_amazon_order_inventory_legacy_20261211().
- Confirmed the parent Amazon sale movement is inserted with the deterministic exact reference AMZ-{order_id}-{amazon_order_item_id}. The matching amazon_order_items row already exists with order ID, item ID, product UUID, and quantity before the movement AFTER INSERT trigger runs.
- Confirmed movement_id on amazon_order_items is assigned only after the parent movement INSERT returns. Therefore the kit trigger must not depend on movement_id to identify the item; it can exact-match the complete NEW.reference to exactly one order-item row and verify product_id and quantity.
- Added a design for immutable snapshot header + component rows. It records kit stock before sale, shortage, recipe-vs-legacy source, each component UUID/SKU/per-kit quantity, required/consumed quantity, and exact component movement UUID. Zero-consumption components are recorded explicitly with null movement IDs.
- Added a SQL schema draft only. It has NOT been applied and is not a migration ready for execution. Trigger integration must write snapshot and movements atomically, preserving all existing trigger logic.
- Strengthened the pure kit classifier to require each positive component's exact movement UUID from the snapshot, and require zero-consumption rows to have no movement UUID.
- Key implementation detail resolved: exact parent/item identity can be derived from the existing AMZ reference before movement_id is assigned. This removes the earlier sequencing uncertainty, but complete transaction-level trigger rewrite and isolated PostgreSQL validation are still required.
- Tests for the latest helper/reader changes remain authored but unexecuted against the exact checked-in files. No isolated PostgreSQL/Deno test environment is available.

Files added/updated:
- docs/amazon-kit-sale-time-snapshot-design-20261212.md
- docs/sql-drafts/bikebeat-amazon-kit-sale-snapshots.draft.sql (DDL design only; do not apply)
- supabase/functions/_shared/amazon-kit-reconciliation.mjs
- supabase/functions/_shared/amazon-kit-reconciliation.test.mjs
- supabase/functions/_shared/amazon-bikebeat-rest-readers.mjs
- supabase/functions/_shared/amazon-bikebeat-rest-readers.test.mjs
