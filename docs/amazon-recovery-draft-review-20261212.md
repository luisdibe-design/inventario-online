# Amazon recovery draft review — 12 Dec 2026

Scope: offline review only for Amazon MX Easy Ship / Seller Flex recovery work. FBA remains reporting-only. Mercado Libre and TikTok are out of scope.

## Review performed

Re-fetched the four SQL drafts and validation matrix from branch `fix/amazon-recovery-safety-20261212`. Read-only schema snapshots were taken from the existing ODKL and BIKEBEAT Supabase projects. The active BIKEBEAT `amazon-order-event-process` Edge Function v18 was also inspected. No database writes, migrations, function deployments, cron changes, or inventory changes were performed.

## Confirmed schema alignment

The ODKL live schema contains:
- `products.sku`, `products.stock`, `products.active`, and `products.purchase_price`.
- `movements.id` UUID; `product_id`, `type`, `quantity`, `unit_price`, `reference`, `notes`, `movement_date`, `channel`, and `order_ref`.
- Movement types are constrained to `entrada`, `salida`, and `ajuste`.
- `interbase_transfer_ledger` still has its legacy status constraint: only `debited` and `compensated`.

The BIKEBEAT live schema contains the expected `products`, `movements`, `amazon_order_items`, and Amazon event/order structures referenced by the incident draft. Both projects have stock-changing movement triggers; do not use production movements as test fixtures.

## Blocking findings before any integration

1. **Legacy compatibility is not implemented.** The active BIKEBEAT v18 worker calls the ODKL `interbase-transfer` HTTP function with actions `check`, `status`, `debit`, and `compensate`. The new ODKL attempt RPCs write only `interbase_transfer_attempts` and movements; they do not maintain the legacy `interbase_transfer_ledger`. Replacing the current ODKL endpoint with these RPCs now would break the current worker's status/debit/compensation contract. A compatibility adapter and a deliberate cutover are mandatory.

2. **The BIKEBEAT worker still has an unsafe compensation boundary.** In v18, the catch block compensates every item in `completed` after any error from the BIKEBEAT inventory RPC. A timeout or lost response can mean BIKEBEAT actually committed even though the worker did not receive confirmation. Compensation must first query exact BIKEBEAT inbound and sale movement references and classify the result as committed, definitive rollback, or unknown. Unknown must never be compensated automatically.

3. **No atomic local BIKEBEAT RPC exists in the draft set.** The incident RPC file claims/retries incidents but does not create them, resolve them, or atomically post BIKEBEAT transfer-in plus sale movements. Existing `process_amazon_order_inventory_with_interbase_transfers` must remain the authoritative local transaction unless a replacement preserves all of its order locking, item idempotency, kit triggers, reserve logic, cancellation checks, and movement links.

4. **Public-schema SECURITY DEFINER review is incomplete.** The draft functions revoke EXECUTE from PUBLIC/anon/authenticated and grant service_role only, and use an empty search_path with qualified names. Still verify the actual function owner, owner privileges on the RLS-protected tables, effective EXECUTE ACLs/default privileges, and that service_role is never used in a browser. Prefer moving internal RPCs to a non-exposed schema if the current worker can call them safely; do not assume the public schema is harmless merely because grants were written.

5. **Claiming expired leases needs reconciliation-first worker behavior.** `amazon_claim_inventory_incidents` reclaims expired `processing` rows and increments attempt_count. This is acceptable only if the worker's first action is read-only reconciliation of all recorded ODKL/BIKEBEAT movement IDs and references, before any debit, compensation, or repeat side effect.

6. **No PostgreSQL execution tests have run.** SQL grammar, transaction rollback through live triggers, concurrent calls, locking, owner/grant behavior, and the exact `FOR UPDATE SKIP LOCKED` claim query remain unverified. The schema snapshot confirms movement columns including `purchase_price` on products, so the draft's named movement/product fields are present; it does not prove the functions compile or execute correctly.

## Important current v18 behavior confirmed

- It retrieves current Amazon order state and persists order/item records.
- It uses the Mexico marketplace ID.
- It only attempts the interbase path for Easy Ship / Seller Flex and for eligible Unshipped orders or Shipped orders with a prior Unshipped notification.
- It calls ODKL check/status before adding a transfer to the plan.
- It skips virtual kit parent transfers, leaving BIKEBEAT kit triggers to consume recipe components.
- Its rollback loop currently treats any BIKEBEAT RPC error as grounds to compensate previously completed ODKL transfers. This is the principal correctness risk to fix before wiring the new attempt model.
- A returned HTTP 200 with `needs_review:true` is a business outcome, not a successful inventory deduction.

## Recommended next implementation sequence

1. Design the ODKL compatibility adapter so the current `check/status/debit/compensate` contract remains intact while attempt-scoped evidence is added. Do not replace the active endpoint yet.
2. Design a BIKEBEAT read-only reconciliation RPC/query keyed by exact order + physical component SKU + attempt/reference, returning a strict `committed` / `definitive_rollback` / `unknown` classification.
3. Change the worker's compensation policy so only a debit created by the current attempt is eligible, and only after a definitive BIKEBEAT rollback. Never compensate on unknown outcome or an already-existing debit.
4. Add incident upsert/resolve operations and ensure kit sales produce incident rows per physical component SKU, not for virtual kit parents.
5. Run SQL in an isolated disposable PostgreSQL fixture, including concurrent duplicate debit/compensation and trigger-failure rollback tests. No such isolated PostgreSQL environment is currently available in this workflow.
6. Only after those gates pass, prepare a staged deployment and rollback plan for explicit review. No production rollout is authorized by this offline work.

## Current state

All SQL remains draft-only. No SQL was applied; no production Edge Function was deployed; no cron or inventory data was changed; no new Supabase project/branch or paid resource was created.


## ODKL v4 endpoint contract inspected

The active ODKL `interbase-transfer` v4 endpoint was fetched read-only. It authenticates with `x-interbase-transfer-secret`, then:
- `status`: reads `interbase_transfer_ledger` by exact order_id + SKU.
- `check`: queries active products with `ilike(sku)`, limit 2; returns `found:false` when absent and manual_review on ambiguity.
- `debit`: calls legacy RPC `interbase_transfer_debit(p_order_id,p_sku,p_quantity)`.
- `compensate`: calls legacy RPC `interbase_transfer_compensate(p_order_id,p_sku)`.

This confirms the compatibility finding: the attempt-scoped RPCs cannot be wired directly into v4 without preserving these action names and the legacy response shapes. It also confirms that the new compensation API's requirement for exact attempt UUID + exact source movement UUID is a deliberate safety improvement that needs a caller-side contract change, not an invisible substitution.

Recommended adapter behavior:
- Keep `check` and `status` backward-compatible during transition.
- For new debit, require a durable attempt idempotency key and return legacy fields plus `attempt_id` and exact movement UUID.
- For compensation, require the exact attempt UUID and expected source movement UUID; reject legacy order/SKU-only compensation for new attempts.
- Do not mark a legacy ledger row compensated merely because a debit was blocked for insufficient stock.
- During cutover, never mix legacy and attempt-scoped writes for the same order/SKU without a reconciliation rule.
