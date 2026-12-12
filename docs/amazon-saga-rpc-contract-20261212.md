# Amazon MX saga persistence — RPC contract and rollout gates

Date: 12 Dec 2026
Branch: fix/amazon-recovery-safety-20261212
Status: DESIGN ONLY — no SQL applied, no functions wired, no deployment.

## Scope
This design applies only to Amazon Seller Central Mexico:
- Easy Ship and Seller Flex: eligible for stock synchronization/debit.
- FBA: reporting only; never create inventory incidents or stock movements.
- Mercado Libre and TikTok are out of scope.

## ODKL RPC contract (transaction-local)
The ODKL database owns the source debit and its movement evidence.

### begin_transfer_attempt
Inputs: order_id, physical component SKU, quantity, idempotency_key.
- Serialize by order_id + SKU using a database lock/advisory lock or a locked ledger row.
- Return the existing attempt for a repeated idempotency_key.
- Allocate attempt_no monotonically for that order/SKU.
- Refuse a new attempt if any prior attempt is started, debited with unresolved BIKEBEAT outcome, compensation_pending, or manual_review.
- Do not alter or delete historical attempt rows or legacy ledger movement IDs.

### debit_transfer_attempt
Inputs: attempt_id.
- Lock the attempt row and source product row.
- If already debited, return the same source movement ID (idempotent).
- If source stock is insufficient, set blocked_insufficient_stock and return a business outcome; do not insert a movement and do not touch legacy status='compensated'.
- Otherwise insert exactly one ODKL salida movement with a deterministic reference containing attempt_id, allow existing stock trigger to execute, and update attempt to debited with the confirmed movement ID in the same PostgreSQL transaction.
- Any trigger or SQL error must roll back both movement and attempt update.

### compensate_transfer_attempt
Inputs: attempt_id and expected_source_movement_id.
- Lock attempt row.
- Only permit compensation when status is debited and stored source_movement_id exactly matches expected_source_movement_id.
- If already compensated, return the exact existing compensation movement ID.
- Insert exactly one ODKL entrada movement with deterministic reference containing attempt_id, then store compensation_movement_id and status compensated in the same transaction.
- Never compensate an attempt without proof that this attempt created its debit.
- A compensation failure remains compensation_pending/manual_review; never claim compensated without an entrada movement.

## BIKEBEAT RPC contract (single local transaction)
### record_amazon_transfer_and_sale
Inputs include Amazon order/item identity, component SKU/product, quantity, ODKL attempt ID, ODKL source movement ID, and stable idempotency key.
- Lock the incident/order-item claim.
- Verify MX marketplace and Easy Ship/Seller Flex eligibility.
- Verify the ODKL evidence is present for cross-base transfer.
- Insert BIKEBEAT inbound movement using stable attempt-based reference if transfer is required.
- Run the existing sale processing path and preserve current order status, cancellation, active mapping, kit recipe, reserve, and duplicate-sale checks.
- Confirm the BIKEBEAT outbound sale movement exists and link both movement IDs to the incident.
- All BIKEBEAT inbound + sale writes must commit or roll back together. Existing movement triggers must remain in the transaction.
- If RPC response is lost, caller must read exact deterministic references and incident state before deciding whether to compensate ODKL.

This cannot make two Supabase projects ACID. It makes the cross-project saga recoverable through durable attempt identity, idempotent steps, and reconciliation.

## Recovery worker contract
- Claim only due retry_scheduled incidents with next_retry_at <= now(), oldest first, using SKIP LOCKED and a lease.
- A bounded batch size and sequential SP-API requests are mandatory.
- waiting_stock wakes only from a relevant stock-change signal or operator action; no polling loop.
- waiting_mapping/manual_review wakes only after mapping/product correction or operator action.
- Technical transient failures use persisted backoff: 15m, 30m, 60m, 120m, capped at 6h; respect Retry-After and Amazon quota.
- Unknown commit outcome is not success and not proof of rollback. Reconcile movement references first.
- HTTP 200 is not a business-success condition.
- Never replay historical orders in bulk. Reconcile and release one incident at a time.

## Read-only reconciliation required before activation
1. For each ODKL attempt, compare status with source/compensation movement IDs and confirm movement type, SKU, quantity, and deterministic reference.
2. For each BIKEBEAT incident, compare transfer attempt ID, BIKEBEAT inbound reference, and final sale movement reference.
3. Flag any debit without BIKEBEAT inbound/sale, inbound without sale, compensation without source debit, movement with no attempt, duplicate references, and status/evidence mismatch.
4. Reconcile existing legacy ledger rows before migrating any active order to the new attempt model. Do not auto-repair historical rows.
5. Report counts and exact order/SKU identifiers; never mutate during reconciliation.

## Security and migration gates
- Keep both tables RLS-enabled and without anon/authenticated policies or grants.
- Do not expose these tables to browser clients. Prefer narrowly scoped internal RPCs; revoke direct service_role table writes once RPCs are tested.
- SECURITY DEFINER is not a shortcut. If genuinely required, set a fixed search_path, restrict EXECUTE to service_role/postgres, revoke PUBLIC/anon/authenticated, and verify function owner.
- Verify Data API exposure settings and existing role grants before rollout.
- Confirm actual column types, movement type values, trigger behavior, and product locking strategy from each live project before adding FKs or writing RPC bodies.
- Add explicit rollback scripts. Do not drop tables containing evidence.
- Required integration tests: duplicate notification, duplicate RPC call, concurrent same order/SKU, source shortage, trigger exception rollback, worker crash after ODKL debit, BIKEBEAT timeout with committed transaction, BIKEBEAT definitive rollback, compensation timeout, retry after confirmed compensation, cancellation, kit decomposition, FBA exclusion.
- Run SQL on isolated PostgreSQL with schema/trigger fixtures. No isolated database is currently available in this workflow, so these tests are not claimed as passed.

## Current validation status
- Both SQL draft files were committed to the feature branch and fetched back from GitHub to verify their exact content and presence of RLS/rollback sections.
- This is a source-file existence/static-content check only. PostgreSQL parsing, migrations, RLS execution, trigger behavior, concurrency and integration tests have NOT been run.
- No Supabase SQL was executed. No Edge Function was deployed. No production data, inventory, orders, cron or settings were changed.
