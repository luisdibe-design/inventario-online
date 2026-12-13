# BIKEBEAT virtual-kit sale-time snapshot — implementation draft

Date: 2026-12-12
Project: BIKEBEAT (iavhoqezxcfdefbyspmq)
Status: DESIGN ONLY — NOT APPLIED

## Why this is required

The live public.apply_movement_to_stock() function expands a kit sale in the same transaction as the parent salida movement:
- It locks the kit product row and reads the active recipe (kit_recipes + kit_recipe_components).
- It computes shortage = greatest(0, sold_quantity - kit_stock_before_sale).
- For a recipe kit, it validates all active components, inserts one KIT-COMPONENTE-{parent movement UUID} salida per component for shortage * recipe_component.quantity, then inserts a virtual KIT-REPOSICION-{parent UUID} entrada.
- If there is no active recipe, it parses legacy QTY: and SKU: from current product text and consumes the matched physical component.
- If shortage is zero, no component movement is inserted. The parent kit sale can still be valid because virtual kit stock covered it.

The current schema has no immutable sale-time recipe snapshot. kit_recipes and product text are mutable, so current values cannot prove what an older sale consumed.

## Proposed immutable data model

Two tables, written by the same BIKEBEAT transaction that processes the parent kit movement.

### amazon_kit_sale_snapshots — one row per Amazon parent kit movement
- parent_movement_id uuid primary key references public.movements(id)
- amazon_order_id text not null
- amazon_order_item_id text not null
- kit_product_id uuid not null references public.products(id)
- kit_sku_snapshot text not null
- sold_quantity numeric not null check (sold_quantity > 0)
- kit_stock_before numeric not null
- shortage_quantity numeric not null check (shortage_quantity >= 0)
- composition_source text not null, constrained to recipe or legacy_qty_sku
- recipe_id uuid null; informational identity only, not used as later historical proof
- snapshot_created_at timestamptz not null default now()
- unique (amazon_order_id, amazon_order_item_id)

### amazon_kit_sale_snapshot_components — one row per physical component in that sale-time composition
- id uuid primary key default gen_random_uuid()
- parent_movement_id uuid not null references amazon_kit_sale_snapshots(parent_movement_id)
- component_product_id uuid not null references public.products(id)
- component_sku_snapshot text not null
- quantity_per_kit numeric not null check (quantity_per_kit > 0)
- required_quantity numeric not null check (required_quantity >= 0)
- consumed_quantity numeric not null check (consumed_quantity >= 0)
- component_movement_id uuid null references public.movements(id)
- unique (parent_movement_id, component_product_id)
- consumed_quantity = shortage_quantity * quantity_per_kit
- If consumed_quantity > 0, component_movement_id must identify exactly one salida with matching component_product_id, quantity, and reference KIT-COMPONENTE-{parent_movement_id}.
- If consumed_quantity = 0, component_movement_id must be null and no component movement is expected.

These tables are audit evidence, not a new stock ledger. Existing movements and trigger remain the only source of stock changes.

## Trigger integration — required transaction order

Do not add an asynchronous job or infer composition later. Modify apply_movement_to_stock() in a reviewed migration so this happens inside the existing parent movement transaction:

1. Preserve current guards, kit row lock, recipe-first / legacy fallback behavior, shortage calculation, component validation, component movement inserts, virtual replenishment, and final parent stock update.
2. For an Amazon kit parent movement, use NEW.reference as the exact deterministic key: AMZ-{amazon_order_id}-{amazon_order_item_id}. The active legacy inventory RPC inserts the parent movement with this reference while the amazon_order_items row already exists and has product_id, quantity_ordered, amazon_order_id, and amazon_order_item_id. It assigns amazon_order_items.movement_id only after the INSERT trigger returns, so the trigger must not depend on movement_id at this point. Instead, it must perform an exact lookup of one eligible amazon_order_items row by the complete NEW.reference, then verify row.product_id = NEW.product_id and row.quantity_ordered = NEW.quantity. If zero or multiple rows match, abort the transaction for Amazon kit rows; do not parse notes.
3. Insert the snapshot header after kit stock is locked and shortage is computed, but before any component movement is inserted.
4. For recipe kits, snapshot every active recipe component, including zero-consumption rows when shortage=0, using the exact component set and values the trigger validates and consumes.
5. For legacy kits, snapshot the exact resolved component product UUID, SKU, and parsed QTY value used by the trigger. Do not re-parse product text later.
6. When inserting each physical KIT-COMPONENT-{NEW.id} movement, capture its returned movement UUID in the matching snapshot component row.
7. For shortage=0, persist the composition with consumed_quantity=0 and no component movement ID. This distinguishes a valid kit sold from virtual stock from a missing component movement.
8. If any snapshot write fails, abort the same transaction. Once enforcement is enabled, never allow an Amazon kit sale to commit without evidence.
9. Do not backfill old rows using today's recipe. Historical rows without a snapshot remain unknown unless independently supported by reliable contemporaneous evidence.

## Identity / sequencing blocker to resolve before SQL implementation

The trigger fires after a movement insert. The parent movement row exists before apply_movement_to_stock() runs, but amazon_order_items.movement_id may be assigned by the wrapper only after the trigger returns. Therefore the trigger must not assume it can discover the Amazon item by movement_id at trigger time.

Preferred safe design:
- Add a trusted transaction-local association or change the existing BIKEBEAT RPC contract so it passes exact amazon_order_item_id and parent movement ID into a snapshot-capture function within the same transaction; OR
- Have the wrapper call a snapshot-finalization function after assigning amazon_order_items.movement_id, still within the same SQL transaction, and pass exact Amazon order/item IDs. This requires a versioned wrapper because an Edge Function call after commit is not atomic.

The final choice depends on inspection of process_amazon_order_inventory_with_interbase_transfers and process_amazon_order_inventory function bodies. Do not implement based on assumptions.

## Security requirements

- Enable RLS on both tables.
- Do not grant anon or authenticated access.
- Grant only minimum SELECT required to service_role for the read-only Edge Function; trigger writes occur under trusted database function owner.
- Verify table owner, function owner, SECURITY DEFINER, fixed search_path, default privileges, and explicit EXECUTE ACLs.
- Never expose service-role key to the browser.
- Review current Supabase Database Functions and RLS documentation before implementation.

## Acceptance tests (isolated PostgreSQL only)

1. Recipe kit with shortage > 0: exact sale-time recipe snapshot and every component movement UUID recorded.
2. Recipe kit with shortage = 0: snapshot records all recipe components with zero consumption and no component movements.
3. Legacy QTY/SKU kit: exact parsed component product and quantity captured.
4. Product title, description, recipe, or component SKU changes after sale: snapshot remains unchanged.
5. Duplicate Amazon notification / repeated processor call: no duplicate parent sale, snapshot, or component movements.
6. Two same-SKU kit lines in one order: distinct parent movement UUIDs and separate snapshots.
7. Trigger failure after partial component inserts: parent sale, component movements, virtual replenishment, and snapshot all roll back.
8. Snapshot insert/update failure: complete parent transaction rolls back.
9. Non-Amazon/manual kit movements preserve current behavior and do not create Amazon snapshot rows.
10. Zero-consumption snapshots reconcile as verified only when all component rows are present and every consumed quantity is exactly zero.
11. RLS and grants: browser roles cannot read or write snapshots; trusted service role can read.
12. Concurrent recipe edit vs kit sale: locking behavior is deterministic and snapshot matches the exact recipe values used for consumption.

## Deployment gates

This is a design document, not a migration, and must not be applied as-is. Before implementation:
- Inspect full active SQL wrapper and inventory RPC to confirm exact parent movement/item linkage and transaction boundary.
- Design the versioned transaction RPC and trigger integration together.
- Produce complete executable SQL, then validate in isolated PostgreSQL with the tests above.
- Only after review and explicit approval may a production migration be considered.
