# Amazon live-schema review — 12 Dec 2026

Branch: fix/amazon-recovery-safety-20261212
Scope: read-only inspection of BIKEBEAT and ODKL schemas/functions/triggers.
No SQL writes, DDL, inventory mutations, order changes, cron changes, or deploys were performed.

## Confirmed BIKEBEAT schema
Project: iavhoqezxcfdefbyspmq

- public.amazon_orders.amazon_order_id: text primary/business key; marketplace_id text defaults to MX marketplace A1AM78C64UM0Y8.
- public.amazon_order_items.id: uuid; amazon_order_id text; amazon_order_item_id text; seller_sku text; product_id uuid; quantity_ordered integer; movement_id uuid; inventory_action_status text.
- public.amazon_notification_events.id: uuid; sqs_message_id text; event_type text; payload jsonb; processing_status text; received_at timestamptz; recovery_attempted_at timestamptz.
- public.movements.id: uuid; product_id uuid; type text constrained to entrada/salida/ajuste; quantity numeric; reference text; movement_date timestamptz; channel text; order_ref text.
- public.products.id: uuid; sku text; stock numeric; active boolean.
- Existing movement trigger AFTER INSERT invokes apply_movement_to_stock().
- Existing BEFORE INSERT marketplace_negative_stock_guard invokes prevent_marketplace_negative_stock().
- Product stock changes enqueue existing inventory sync and Amazon publication events. Therefore production movement inserts used as tests would have real downstream effects.
- Existing Amazon RPC process_amazon_order_inventory_with_interbase_transfers locks amazon_orders row, writes BIKEBEAT inbound movement(s), then calls process_amazon_order_inventory in the same BIKEBEAT transaction. Failure raises an exception, rolling back that local transaction.
- Existing Amazon wrapper verifies each eligible line has a recorded salida movement with exact AMZ-{order}-{item} reference, matching product and quantity.

## Confirmed ODKL schema and defect
Project: yqoixzjoehxsozrxaktb

- public.interbase_transfer_ledger has unique business key (order_id, sku) from prior audit; fields include quantity numeric, status text, source_movement_id uuid, compensation_movement_id uuid, attempt_no integer.
- Existing status CHECK allows only debited and compensated.
- public.movements.id is uuid and type is constrained to entrada/salida/ajuste.
- Existing movement trigger AFTER INSERT invokes apply_movement_to_stock().

### Critical debit behavior observed in live function definition
interbase_transfer_debit currently:
1. Inserts a legacy ledger row with status debited before source movement creation (within the same SQL transaction).
2. On a compensated row, increments attempt_no and clears source_movement_id and compensation_movement_id, erasing the previous attempt's evidence from the current ledger row.
3. If stock is insufficient on attempt_no > 1, updates status='compensated' without creating a compensation entrada movement.
4. Returns action insufficient_source_stock even though the ledger may now claim compensated.
5. On first-attempt shortage it deletes the newly inserted ledger row.

This confirms the false-compensated-state defect. The new attempt-history table must be authoritative evidence; legacy ledger must not be used to infer that a debit was compensated unless an actual compensation movement exists.

### Existing compensation behavior
interbase_transfer_compensate:
- Locks the legacy ledger row.
- Returns already_compensated based on status alone.
- Refuses compensation when source_movement_id is null.
- Otherwise inserts entrada and updates compensation_movement_id/status in one ODKL transaction.
- The new RPC must be attempt-scoped and verify exact source movement ID and movement type/quantity/SKU/reference.

## BIKEBEAT kit and transaction behavior
BIKEBEAT apply_movement_to_stock is more advanced than ODKL:
- Supports active kit_recipes + kit_recipe_components.
- Falls back to QTY:/SKU: text parsing for legacy kits.
- For a kit sale, consumes components and inserts virtual kit replenishment movements.
- It validates component stock before writing component movements.
- It also updates stock for the inserted movement.
The recovery incident model must be one row per physical component SKU after kit expansion, or retain a parent/item relation plus explicit component identity. It must never treat the virtual kit SKU as a transferable physical product.

## Draft corrections made from live schema
- ODKL attempt movement evidence columns now reference public.movements(id) UUIDs.
- BIKEBEAT incident draft now includes amazon_order_item_row_id UUID referencing public.amazon_order_items(id).
- BIKEBEAT product_id references public.products(id).
- BIKEBEAT last_event_id references public.amazon_notification_events(id).
- BIKEBEAT local inbound/sale movement IDs reference public.movements(id).
- ODKL attempt and movement IDs stored in BIKEBEAT remain plain UUID evidence fields because they belong to a different Supabase project; cross-project foreign keys are impossible.

## Security finding — separate from Amazon
BIKEBEAT table public.counter_invoice_folio_counters currently has RLS disabled. Supabase schema inspection returned a critical RLS advisory. This table is outside Amazon scope and was not changed. It needs a separate review of its intended access path before enabling RLS, because enabling RLS without the correct policies could break invoice folio operations.

## Remaining gates
1. Confirm exact RLS grants and RPC EXECUTE ACLs for the new schema and current worker roles.
2. Add the new ODKL attempt RPCs; do not alter the existing legacy ledger semantics until migration/reconciliation is designed.
3. Add BIKEBEAT incident claim/upsert RPCs and transaction-local movement recording with existing triggers preserved.
4. Verify event wake-up can piggyback on existing product stock event queues without extra polling or API spend.
5. Create isolated PostgreSQL fixtures to test triggers, row locks, transaction rollback, and concurrency. No isolated PostgreSQL target is available in this workflow, so no integration test is claimed.
6. Reconcile current legacy rows read-only before any controlled migration. No automatic historical replay.

## Validation limits
This document is based on read-only schema introspection and function/trigger definitions returned by the connected Supabase projects. It is not a proof of deployed Edge Function behavior or Amazon API behavior. No production changes were made.
