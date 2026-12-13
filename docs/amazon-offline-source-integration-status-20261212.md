# Amazon offline source integration status — 2026-12-12

## Access clarification

The active BIKEBEAT Edge Function sources were retrieved read-only from Supabase:
- amazon-order-event-process v18
- amazon-order-review-recovery v10

The active ODKL Edge Function source was retrieved read-only:
- interbase-transfer v4

The branch did not contain the deployed Amazon Edge Function source files under the expected paths. Therefore exact active source snapshots were added to the existing GitHub feature branch before preparing the offline patch. The snapshots are not deployed and do not replace active functions.

## Source snapshots now in branch

- supabase/functions/amazon-order-event-process/index.ts — snapshot of active v18, with offline fail-closed patch
- supabase/functions/amazon-order-review-recovery/index.ts — snapshot of active v10, unchanged
- supabase/functions/interbase-transfer/index.ts — snapshot of active ODKL v4, unchanged

## Implemented offline guard in event processor

The existing v18 catch path previously compensated every transfer in its completed array after any downstream failure. That array included both newly debited transfers and transfers already debited by a previous invocation. It also attempted compensation without proving the BIKEBEAT transaction had rolled back.

The branch copy now:
- Does not automatically compensate from the catch path.
- Returns a business failure (ok=false) and manual_review.
- Marks BIKEBEAT inventory result as unknown (inventory_modified=null) instead of falsely asserting no inventory change.
- Reports that ODKL inventory may have changed and that read-only reconciliation is required.
- Identifies pre-existing debit versus debit created or outcome-unknown for each planned transfer.
- Explicitly reports compensation_performed=false.

The branch copy imports a pure policy helper:
- supabase/functions/_shared/amazon-event-failure-policy.mjs
- supabase/functions/_shared/amazon-event-failure-policy.test.mjs

Three local Node behavior checks passed for ambiguous failure, pre-existing debit ownership, and no-transfer cases.

## Additional offline work in this stage

- Added `amazon-bikebeat-reconciliation-adapter.mjs`: it coordinates injected read-only inbound-movement and eligible-sale-item readers. Both must explicitly confirm complete enumeration; missing readers, incomplete pages, malformed results, or exceptions remain `unknown`.
- Added five adapter tests. Five local Node tests passed for complete evidence, incomplete reads, reader exceptions, missing readers, and eligible-item count mismatch. The tests were run against local copies of the authored helper logic; this is not an isolated Supabase/PostgreSQL integration test.
- Added ODKL protocol selector and tests. The selector blocks overlapping legacy/attempt evidence, preserves legacy records as read-only, and requires exact attempt identity for new mutations. Nine tests passed in the prior stage.
- Added same-SKU multi-line reconciliation tests to require each Amazon item line to have its own exact sale movement reference.
- Updated the integration plan with the adapter boundary and the required complete-enumeration contract.

## Not yet implemented

- The read-only adapter is not wired to real Supabase REST readers or the Edge Function. Production pagination, exact query filters, independently verified counts, and RLS/service-role behavior still require implementation.
- Automatic attempt-scoped ODKL debit/compensation is not implemented.
- Durable incident/lease/attempt state is not wired.
- Recovery worker v10 remains an unchanged snapshot; its blanket 24-hour recovery_attempted_at cooldown remains a known issue.
- Cancellation path still uses the existing legacy reverse/compensate workflow and requires a separate safety review before changing.
- SQL/Edge integration tests have not been run in isolated PostgreSQL.

## Supabase REST reader work (current stage)

- Inspected BIKEBEAT schema read-only: `amazon_order_items` contains order/item IDs, product_id, quantity_ordered, movement_id, and inventory_action_status; `movements` contains movement identity, product_id, type, quantity, reference, and order_ref. Existing RLS policies allow authenticated app-role SELECT; Edge Function service-role access is used only server-side.
- Confirmed the active movement trigger expands virtual kits using component movement references `KIT-COMPONENTE-{parent movement UUID}`, so a kit component cannot be verified using the direct Amazon item reference. Kit reconciliation is explicitly held out until parent/component linkage is proven.
- Added a paginated, read-only REST reader with exact-count and exact-page Content-Range validation, full order-item enumeration against independently supplied Amazon item IDs, exact inbound-reference lookup (including wrong-product duplicates), stored product/quantity identity checks, and linked movement verification.
- Added 10 reader tests covering missing counts, item-set mismatches, linked movement completeness, 501-row pagination, shifted/repeated pages, wrong-product duplicates, non-eligible order lines, and stored product/quantity mismatch. These tests are authored but have not yet been executed against the exact checked-in files in a Deno/Supabase environment.
- The REST reader is not wired to the event processor. No live query was run against customer order rows; only schema metadata, RLS policies, triggers, and function definitions were inspected.
- A source-level blocker was confirmed for kits: component stock movements use `KIT-COMPONENTE-{parent movement UUID}`, not the direct Amazon item reference. The direct SKU reader must not be applied to virtual kit components.

## Production boundary

No Supabase function was deployed or modified. The active versions remain BIKEBEAT event processor v18, BIKEBEAT review recovery v10, and ODKL interbase-transfer v4 at the time of inspection. No SQL, cron, inventory, order, or movement data was changed. No paid resource or new Supabase project/branch was created.


## Virtual-kit reconciliation follow-up (2026-12-12)

- Added a separate exact-reference reader for `KIT-COMPONENTE-{parent movement UUID}`, returning all component movement rows for the requested parent movement IDs and refusing incomplete pagination.
- Added a fail-closed pure classifier that first verifies the exact Amazon parent kit movement, then checks the complete component movement set against an explicit sale-time composition/consumption snapshot. It distinguishes missing evidence (`unknown`) from contradictory evidence (`mismatch`).
- Same-SKU kit order lines remain isolated by parent movement UUID. `KIT-REPOSICION` virtual kit stock entries are not counted as physical component exits.
- Important blocker: current recipe/product metadata is not reliable historical proof, and no sale-time composition snapshot has yet been confirmed in the schema. Until such snapshot is captured and available, historical kit reconciliation remains `unknown`; the helper intentionally refuses to guess component quantities from today's recipe or sold parent quantity.
- Added 11 pure classifier test cases and 2 REST reader test cases. They are authored but not executed against the exact checked-in files. No live order rows were queried, no processor wiring, SQL, deployments, or production changes occurred.
