# Amazon order recovery safety patch — draft only

## Scope and safety
- This branch is a preparation artifact. It is not deployed and is not connected to a Supabase project.
- No database rows, inventory, Amazon orders, secrets, cron schedules, or active Edge Functions are changed.
- No new Supabase project, branch, paid feature, or plan upgrade is required or requested.
- Do not merge or deploy until the incident persistence design and the database-side ledger repair have been reviewed and tested.

## Confirmed production defects from read-only inspection
1. `amazon-order-review-recovery` v10 stamps `recovery_attempted_at` after every processor HTTP response, even when the processor returns `needs_review: true` or an inventory failure. This can impose a 24-hour delay on an unresolved order.
2. `amazon-order-event-process` v18 can return HTTP 200 for business failures such as `insufficient_stock`; therefore HTTP success alone cannot mean inventory recovery succeeded.
3. `interbase_transfer_debit` can set ledger status to `compensated` on an insufficient-stock retry without creating a compensation movement. That status is semantically false and can confuse later recovery.
4. The current ledger reopens a compensated row by clearing movement IDs. That transition must be redesigned with a full attempt history or a verified new attempt; never erase evidence of prior movements.

## Read-only schema audit (12 Dec 2026)
### ODKL
- `interbase_transfer_ledger`, `movements`, and `products` exist; RLS is enabled on all three.
- Ledger unique key: `(order_id, sku)`; primary key: `id`.
- Ledger fields currently include quantity, status, source movement ID, compensation movement ID, timestamps, and attempt number.
- The ledger CHECK constraint permits only `debited` and `compensated`; it also enforces quantity > 0.
- Ledger table grants observed: postgres and service_role only. No ordinary authenticated/anon grants or policies were returned.
- `movements` has an AFTER INSERT trigger `movement_stock_trigger` that calls `apply_movement_to_stock()`.
- Product stock updates enqueue inventory-publish and inventory-sync events through existing triggers. Avoid unnecessary test movements and stock writes.

### BIKEBEAT
- `amazon_notification_events`, `amazon_order_items`, and `amazon_orders` exist with RLS enabled.
- Their current policies provide SELECT only to authenticated app roles (admin, almacen, ventas, consulta); service-role worker access is separate.
- Event indexes include received time, processing status + received time, and unique SQS message ID. There is no dedicated indexed incident queue keyed by order/item/retry-due time.
- Order-item indexes include unique order + item ID, movement ID, product ID, and seller SKU.
- No schema change was made. A new incident table would need service-role-only access and a due-time index; do not add broad authenticated access.

## Offline test results
- Executed the Node built-in test suite locally against the pure helper (no network, Supabase, Amazon, or inventory writes).
- Result: 10 tests passed, 0 failed.
- Covered success, already-recorded idempotency, stock shortage classification, manual review, HTTP 429/5xx, unknown HTTP 200, unsafe transfer result, and exponential retry delay/cap.
- These are unit tests of the policy helper only. They do not simulate PostgreSQL transactions, Edge Runtime, Amazon SP-API, or concurrent database workers.

## Proposed behavior
- Success only when the inventory RPC confirms `deducted`, `already_recorded`, or a valid cancellation completion, and no transfer result reports manual review.
- Business blocks (missing ODKL SKU, insufficient stock/reserve, invalid mapping/kit, quantity conflict) remain visible incidents. Do not poll them every 15 minutes; wake them on a relevant stock/mapping change or explicit operator review.
- Transient technical failures (429, 5xx, network/timeouts) use persisted exponential backoff, starting at 15 minutes and capped at 6 hours, respecting Amazon's rate limit.
- Unknown processor responses are not success and must be surfaced for review.
- Keep one incident per order + order item/SKU, oldest first, with attempt count, reason code, next retry, last event, movement IDs, and resolution status.
- Maintain a separate immutable transfer-attempt history. A ledger row must never say `compensated` unless a compensation movement ID exists and the movement is verified.
- A shortage retry must not create a fake compensation state or delete historical movement references.

## Files
- `amazon-recovery-policy.mjs`: pure response classifier and retry-delay helper.
- `amazon-recovery-policy.test.mjs`: offline Node built-in tests.
- This helper is intentionally not wired into v10 yet because the active schema has no verified incident/backoff persistence contract. Wiring it without durable state would either cause repeated business retries or lose retry history.

## Required next validation before production
1. Design a migration for incident persistence and immutable transfer attempts, with service-role-only access and least privilege.
2. Redesign ODKL ledger state transitions. Because the current status CHECK permits only two values, any new status requires an intentional constraint migration; prefer explicit `pending`/attempt state and only set `debited` after a source movement is confirmed, and only set `compensated` after a compensation movement is confirmed.
3. Preserve immutable attempt history and never clear old movement IDs when a later attempt begins.
4. Test transaction rollback, debit/compensation, abrupt worker termination, duplicate notifications, concurrent retries, stock arrival, SKU missing, mapping ambiguity, kit exclusion, cancellation, and already-recorded orders in an isolated test harness.
5. Review Amazon API call volume and current cron cadence before changing any schedule.
6. Deploy only after explicit approval, then verify with read-only reconciliation.

## Non-goals
- No automatic bulk replay of historical orders.
- No changes to FBA, Easy Ship/Flex eligibility, the one-unit safety reserve, or kit consumption rules.
- No new Supabase projects, branches, paid services, or plan upgrades.
