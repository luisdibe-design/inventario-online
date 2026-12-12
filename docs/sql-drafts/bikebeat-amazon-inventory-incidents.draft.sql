-- DRAFT ONLY — BIKEBEAT project (iavhoqezxcfdefbyspmq)
-- Not applied. Review exact order/item/movement schema before integration.
-- One incident per physical component line, not merely per virtual kit parent.
-- BIKEBEAT local IDs use UUIDs; ODKL attempt/movement IDs are cross-project evidence
-- and intentionally have no local foreign key.

begin;

create table if not exists public.amazon_inventory_incidents (
  id uuid primary key default gen_random_uuid(),
  amazon_order_id text not null,
  amazon_order_item_id text not null,
  amazon_order_item_row_id uuid not null references public.amazon_order_items(id),
  component_sku text not null,
  seller_sku text,
  product_id uuid references public.products(id),
  quantity integer not null check (quantity > 0),
  marketplace_id text not null default 'A1AM78C64UM0Y8',
  fulfillment_channel text,
  reason_code text not null,
  detail jsonb not null default '{}'::jsonb,
  status text not null check (status in (
    'waiting_stock',
    'waiting_mapping',
    'retry_scheduled',
    'processing',
    'compensation_pending',
    'manual_review',
    'resolved'
  )),
  attempt_count integer not null default 0 check (attempt_count >= 0),
  first_seen_at timestamptz not null default now(),
  last_attempt_at timestamptz,
  next_retry_at timestamptz,
  lease_token uuid,
  lease_expires_at timestamptz,
  last_event_id uuid references public.amazon_notification_events(id),
  transfer_attempt_id uuid, -- ODKL database UUID; no cross-project FK
  odkl_source_movement_id uuid, -- ODKL database UUID; no cross-project FK
  odkl_compensation_movement_id uuid, -- ODKL database UUID; no cross-project FK
  bikebeat_inbound_movement_id uuid references public.movements(id),
  bikebeat_sale_movement_id uuid references public.movements(id),
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint amazon_inventory_incidents_line_uq
    unique (amazon_order_id, amazon_order_item_id, component_sku),
  constraint amazon_inventory_incidents_item_component_uq
    unique (amazon_order_item_row_id, component_sku),
  constraint amazon_inventory_incidents_retry_time_ck
    check (status <> 'retry_scheduled' or next_retry_at is not null),
  constraint amazon_inventory_incidents_resolved_time_ck
    check (status <> 'resolved' or resolved_at is not null)
);

create index if not exists amazon_inventory_incidents_due_idx
  on public.amazon_inventory_incidents (next_retry_at, first_seen_at)
  where status = 'retry_scheduled';

create index if not exists amazon_inventory_incidents_status_age_idx
  on public.amazon_inventory_incidents (status, first_seen_at);

create index if not exists amazon_inventory_incidents_sku_status_idx
  on public.amazon_inventory_incidents (component_sku, status);

create index if not exists amazon_inventory_incidents_expired_lease_idx
  on public.amazon_inventory_incidents (lease_expires_at)
  where status = 'processing';

alter table public.amazon_inventory_incidents enable row level security;

-- No client-facing access. Keep incident mutations in trusted worker RPCs.
revoke all on table public.amazon_inventory_incidents from public, anon, authenticated;
grant select, insert, update on table public.amazon_inventory_incidents to service_role;

comment on table public.amazon_inventory_incidents is
  'Durable Amazon MX inventory recovery incidents, one row per physical component line.';

commit;

-- REQUIRED BEFORE PRODUCTION:
-- 1) Confirm actual amazon_order_id / amazon_order_item_id / event id types.
-- 2) Implement claim RPC with SELECT ... FOR UPDATE SKIP LOCKED, bounded batch,
--    lease token and expiry; process oldest due incidents first.
-- 3) Implement incident upsert idempotently; duplicate notifications must not
--    create duplicate component incidents or increment attempt_count by themselves.
-- 4) waiting_stock is event-driven (relevant SKU stock-entry signal or operator
--    action), not periodic polling. waiting_mapping/manual_review require data
--    correction or explicit operator action.
-- 5) retry_scheduled is only for transient technical failures and must respect
--    persisted exponential backoff and Amazon request budget.
-- 6) Never mark resolved from HTTP 200 alone. Require confirmed BIKEBEAT sale
--    movement and, when applicable, confirmed ODKL transfer evidence.
-- 7) If BIKEBEAT transaction result is unknown, query exact movement references
--    before any ODKL compensation. Cross-project operations are a saga, not ACID.
-- 8) Ensure kit decomposition writes incidents for physical component SKUs;
--    never reserve/debit the virtual kit SKU as physical inventory.
-- 9) Ensure FBA is excluded from stock incidents/debits; only Easy Ship and
--    Seller Flex MX are eligible for stock handling.

-- Rollback (only if table is still empty and no code references it):
-- drop table if exists public.amazon_inventory_incidents;
