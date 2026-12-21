-- Amazon PRIME-FBA: asociaciones independientes del mapeo Amazon general.
-- Ejecutar en Supabase BIKEBEAT únicamente. Esta migración no toca inventario ni movimientos.
create table if not exists public.amazon_fba_inbound_sku_mappings (
  id uuid primary key default gen_random_uuid(),
  marketplace_id text not null,
  seller_sku text not null,
  asin text,
  fnsku text,
  product_base_key text not null check (product_base_key in ('bikebeat','odkl')),
  product_sku text not null,
  source_title text,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint amazon_fba_inbound_sku_mappings_market_sku_uq unique (marketplace_id,seller_sku)
);
create index if not exists amazon_fba_inbound_sku_mappings_product_idx
  on public.amazon_fba_inbound_sku_mappings(product_base_key,product_sku);
alter table public.amazon_fba_inbound_sku_mappings enable row level security;
drop policy if exists amazon_fba_inbound_sku_mappings_select on public.amazon_fba_inbound_sku_mappings;
create policy amazon_fba_inbound_sku_mappings_select on public.amazon_fba_inbound_sku_mappings
  for select to authenticated using (true);
drop policy if exists amazon_fba_inbound_sku_mappings_admin_write on public.amazon_fba_inbound_sku_mappings;
create policy amazon_fba_inbound_sku_mappings_admin_write on public.amazon_fba_inbound_sku_mappings
  for all to authenticated using (private.current_app_role() = 'admin')
  with check (private.current_app_role() = 'admin');
grant select,insert,update,delete on public.amazon_fba_inbound_sku_mappings to authenticated;
notify pgrst,'reload schema';
