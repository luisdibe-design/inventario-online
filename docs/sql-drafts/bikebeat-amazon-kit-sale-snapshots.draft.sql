-- DESIGN DRAFT ONLY — DO NOT APPLY.
-- BIKEBEAT immutable Amazon virtual-kit sale-time evidence.
-- The trigger integration is intentionally not included: it must be implemented
-- together with the reviewed apply_movement_to_stock() replacement.

begin;

create table if not exists public.amazon_kit_sale_snapshots (
  parent_movement_id uuid primary key references public.movements(id) on delete restrict,
  amazon_order_item_row_id uuid not null unique references public.amazon_order_items(id) on delete restrict,
  amazon_order_id text not null,
  amazon_order_item_id text not null,
  kit_product_id uuid not null references public.products(id) on delete restrict,
  kit_sku_snapshot text not null,
  sold_quantity numeric not null check (sold_quantity > 0),
  kit_stock_before numeric not null,
  shortage_quantity numeric not null check (shortage_quantity >= 0),
  composition_source text not null check (composition_source in ('recipe','legacy_qty_sku')),
  recipe_id uuid null,
  snapshot_created_at timestamptz not null default now(),
  constraint amazon_kit_sale_snapshots_order_item_unique
    unique (amazon_order_id, amazon_order_item_id),
  constraint amazon_kit_sale_snapshots_shortage_lte_sold
    check (shortage_quantity <= sold_quantity)
);

create table if not exists public.amazon_kit_sale_snapshot_components (
  id uuid primary key default gen_random_uuid(),
  parent_movement_id uuid not null references public.amazon_kit_sale_snapshots(parent_movement_id) on delete restrict,
  component_product_id uuid not null references public.products(id) on delete restrict,
  component_sku_snapshot text not null,
  quantity_per_kit numeric not null check (quantity_per_kit > 0),
  required_quantity numeric not null check (required_quantity >= 0),
  consumed_quantity numeric not null check (consumed_quantity >= 0),
  component_movement_id uuid null references public.movements(id) on delete restrict,
  created_at timestamptz not null default now(),
  constraint amazon_kit_sale_snapshot_components_unique
    unique (parent_movement_id, component_product_id),
  constraint amazon_kit_sale_snapshot_components_required_matches
    check (required_quantity >= consumed_quantity)
);

alter table public.amazon_kit_sale_snapshots enable row level security;
alter table public.amazon_kit_sale_snapshot_components enable row level security;

revoke all on table public.amazon_kit_sale_snapshots from public, anon, authenticated;
revoke all on table public.amazon_kit_sale_snapshot_components from public, anon, authenticated;
grant select on table public.amazon_kit_sale_snapshots to service_role;
grant select on table public.amazon_kit_sale_snapshot_components to service_role;

commit;

-- IMPORTANT DESIGN GATES:
-- 1. This DDL is not ready to apply independently.
-- 2. Add CHECK/constraint-trigger validation that required_quantity =
--    shortage_quantity * quantity_per_kit. A normal CHECK cannot reference the
--    parent header row, so enforce it in the trusted snapshot writer function.
-- 3. For consumed_quantity > 0, the writer must capture component_movement_id
--    using INSERT ... RETURNING id. For zero consumption it must remain NULL.
-- 4. Snapshot rows/components must be immutable after the parent transaction
--    commits. No UPDATE/DELETE API should be granted to app roles.
-- 5. The trigger must exact-match NEW.reference to one amazon_order_items row
--    and verify product_id + quantity before writing the header.
-- 6. The trigger writes snapshot + component movements + virtual replenishment
--    atomically. A failure rolls the entire parent sale transaction back.
-- 7. RLS enabled with no browser policies intentionally denies anon/authenticated.
--    Confirm trusted trigger owner and service_role read privileges separately.
-- 8. Do not use this as a migration until complete trigger replacement, RPC
--    contract, ACL review, and isolated PostgreSQL tests are complete.
