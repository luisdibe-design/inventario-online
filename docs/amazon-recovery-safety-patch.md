# Amazon order recovery safety patch — draft only

## Scope and safety
- This branch is a preparation artifact. It is not deployed and is not connected to a Supabase project.
- No database rows, inventory, Amazon orders, secrets, cron schedules, or active Edge Functions are changed.
- Do not merge or deploy until the incident persistence design and the database-side ledger repair have been reviewed and tested.

## Confirmed production defects from read-only inspection
1. `amazon-order-review-recovery` v10 stamps `recovery_attempted_at` after every processor HTTP response, even when the processor returns `needs_review: true` or an inventory failure. This can impose a 24-hour delay on an unresolved order.
2. `amazon-order-event-process` v18 can return HTTP 200 for business failures such as `insufficient_stock`; therefore HTTP success alone cannot mean inventory recovery succeeded.
3. `interbase_transfer_debit` can set ledger status to `compensated` on an insufficient-stock retry without creating a compensation movement. That status is semantically false and can confuse later recovery.
4. The current ledger reopens a compensated row by clearing movement IDs. That transition must be redesigned with a full attempt history or a verified new attempt; never erase evidence of prior movements.

## Proposed behavior
- Success only when the inventory RPC confirms `deducted`, `already_recorded`, or a valid cancellation completion, and no transfer result reports manual review.
- Business blocks (missing ODKL SKU, insufficient stock/reserve, invalid mapping/kit, quantity conflict) remain visible incidents. Do not poll them every 15 minutes; wake them on a relevant stock/mapping change or explicit operator review.
- Transient technical failures (429, 5xx, network/timeouts) use persisted exponential backoff, starting at 15 minutes and capped at 6 hours, respecting Amazon's rate limit.
- Unknown processor responses are not success and must be surfaced for review.
- Keep one incident per order + order item/SKU, oldest first, with attempt count, reason code, next retry, last event, movement IDs, and resolution status.
- Maintain a separate immutable transfer-attempt history. A ledger row must never say `compensated` unless a compensation movement ID exists and the movement is verified.

## Files
- `amazon-recovery-policy.mjs`: pure response classifier and retry-delay helper.
- `amazon-recovery-policy.test.mjs`: offline Node built-in tests.
- This helper is intentionally not wired into v10 yet because the active schema has no verified incident/backoff persistence contract. Wiring it without durable state would either cause repeated business retries or lose retry history.

## Required next validation before production
1. Inspect table definitions, indexes, RLS, grants, and triggers for the incident/event/item/ledger/movement tables.
2. Design a migration for incident persistence and immutable transfer attempts, with service-role-only access and least privilege.
3. Repair ODKL debit state transitions so insufficient stock never masquerades as compensation; preserve all movement IDs and attempt history.
4. Test transaction rollback, debit/compensation, abrupt worker termination, duplicate notifications, concurrent retries, stock arrival, SKU missing, mapping ambiguity, kit exclusion, cancellation, and already-recorded orders in an isolated test harness.
5. Review Amazon API call volume and current cron cadence before changing any schedule.
6. Deploy only after explicit approval, then verify with read-only reconciliation.

## Non-goals
- No automatic bulk replay of historical orders.
- No changes to FBA, Easy Ship/Flex eligibility, the one-unit safety reserve, or kit consumption rules.
- No new Supabase projects, branches, paid services, or plan upgrades.
