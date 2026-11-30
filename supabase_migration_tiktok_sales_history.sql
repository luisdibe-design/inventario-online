-- TikTok Shop sales history and secure read-only report RPC.
alter table public.tiktok_shop_orders
  add column if not exists delivered_at timestamptz,
  add column if not exists delivered_at_source text;
alter table public.tiktok_shop_order_items
  add column if not exists delivered_at timestamptz,
  add column if not exists delivered_at_source text;

create table if not exists public.tiktok_shop_order_status_history (
  id uuid primary key default gen_random_uuid(),
  order_row_id uuid not null references public.tiktok_shop_orders(id) on delete cascade,
  tiktok_order_id text not null,
  previous_status text,
  new_status text,
  changed_at timestamptz not null default now(),
  source text not null default 'status_transition_observed',
  is_backfill boolean not null default false,
  raw_status_data jsonb not null default '{}'::jsonb
);
create index if not exists idx_tiktok_order_status_history_order_time
  on public.tiktok_shop_order_status_history(tiktok_order_id, changed_at desc);

create table if not exists public.tiktok_shop_order_item_status_history (
  id uuid primary key default gen_random_uuid(),
  order_line_row_id uuid not null references public.tiktok_shop_order_items(id) on delete cascade,
  order_line_id text not null,
  tiktok_order_id text not null,
  seller_sku text,
  previous_status text,
  new_status text,
  changed_at timestamptz not null default now(),
  source text not null default 'status_transition_observed',
  is_backfill boolean not null default false,
  raw_status_data jsonb not null default '{}'::jsonb
);
create index if not exists idx_tiktok_item_status_history_line_time
  on public.tiktok_shop_order_item_status_history(order_line_id, changed_at desc);
create index if not exists idx_tiktok_item_status_history_order_time
  on public.tiktok_shop_order_item_status_history(tiktok_order_id, changed_at desc);

alter table public.tiktok_shop_order_status_history enable row level security;
alter table public.tiktok_shop_order_item_status_history enable row level security;

insert into public.tiktok_shop_order_status_history
  (order_row_id,tiktok_order_id,previous_status,new_status,changed_at,source,is_backfill,raw_status_data)
select o.id,o.tiktok_order_id,null,o.order_status,coalesce(o.last_synced_at,o.updated_at,now()),
       'initial_snapshot',true,jsonb_build_object('create_time',o.create_time,'update_time',o.update_time)
from public.tiktok_shop_orders o
where o.order_status is not null
  and not exists (select 1 from public.tiktok_shop_order_status_history h
                  where h.order_row_id=o.id and h.source='initial_snapshot');

insert into public.tiktok_shop_order_item_status_history
  (order_line_row_id,order_line_id,tiktok_order_id,seller_sku,previous_status,new_status,changed_at,source,is_backfill,raw_status_data)
select i.id,i.order_line_id,i.tiktok_order_id,i.seller_sku,null,i.item_status,
       coalesce(i.last_synced_at,i.updated_at,now()),'initial_snapshot',true,
       jsonb_build_object('quantity',i.quantity,'product_name',i.product_name)
from public.tiktok_shop_order_items i
where i.item_status is not null
  and not exists (select 1 from public.tiktok_shop_order_item_status_history h
                  where h.order_line_row_id=i.id and h.source='initial_snapshot');

update public.tiktok_shop_orders
set delivered_at=coalesce(update_time,last_synced_at,updated_at),
    delivered_at_source='order_update_time_estimate'
where order_status='DELIVERED' and delivered_at is null;
update public.tiktok_shop_order_items
set delivered_at=coalesce(last_synced_at,updated_at),
    delivered_at_source='first_observed_delivered_status'
where item_status='DELIVERED' and delivered_at is null;

create or replace function public.capture_tiktok_order_status_history()
returns trigger language plpgsql security definer set search_path=public as $$
begin
  if tg_op='INSERT' then
    if new.order_status is not null then
      insert into public.tiktok_shop_order_status_history
        (order_row_id,tiktok_order_id,previous_status,new_status,changed_at,source,is_backfill,raw_status_data)
      values(new.id,new.tiktok_order_id,null,new.order_status,now(),'status_first_seen',false,
             jsonb_build_object('create_time',new.create_time,'update_time',new.update_time));
    end if;
    if new.order_status='DELIVERED' and new.delivered_at is null then
      new.delivered_at:=coalesce(new.update_time,now());
      new.delivered_at_source:='status_first_seen_estimate';
    end if;
    return new;
  end if;
  if new.order_status is distinct from old.order_status then
    insert into public.tiktok_shop_order_status_history
      (order_row_id,tiktok_order_id,previous_status,new_status,changed_at,source,is_backfill,raw_status_data)
    values(new.id,new.tiktok_order_id,old.order_status,new.order_status,now(),'status_transition_observed',false,
           jsonb_build_object('create_time',new.create_time,'update_time',new.update_time));
    if new.order_status='DELIVERED' and new.delivered_at is null then
      new.delivered_at:=now();
      new.delivered_at_source:='status_transition_observed';
    end if;
  end if;
  return new;
end;
$$;

create or replace function public.capture_tiktok_item_status_history()
returns trigger language plpgsql security definer set search_path=public as $$
begin
  if tg_op='INSERT' then
    if new.item_status is not null then
      insert into public.tiktok_shop_order_item_status_history
        (order_line_row_id,order_line_id,tiktok_order_id,seller_sku,previous_status,new_status,changed_at,source,is_backfill,raw_status_data)
      values(new.id,new.order_line_id,new.tiktok_order_id,new.seller_sku,null,new.item_status,now(),'status_first_seen',false,
             jsonb_build_object('quantity',new.quantity,'product_name',new.product_name));
    end if;
    if new.item_status='DELIVERED' and new.delivered_at is null then
      new.delivered_at:=now();
      new.delivered_at_source:='status_first_seen_observed';
    end if;
    return new;
  end if;
  if new.item_status is distinct from old.item_status then
    insert into public.tiktok_shop_order_item_status_history
      (order_line_row_id,order_line_id,tiktok_order_id,seller_sku,previous_status,new_status,changed_at,source,is_backfill,raw_status_data)
    values(new.id,new.order_line_id,new.tiktok_order_id,new.seller_sku,old.item_status,new.item_status,now(),'status_transition_observed',false,
           jsonb_build_object('quantity',new.quantity,'product_name',new.product_name));
    if new.item_status='DELIVERED' and new.delivered_at is null then
      new.delivered_at:=now();
      new.delivered_at_source:='status_transition_observed';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_tiktok_order_status_history on public.tiktok_shop_orders;
create trigger trg_tiktok_order_status_history
before insert or update of order_status on public.tiktok_shop_orders
for each row execute function public.capture_tiktok_order_status_history();
drop trigger if exists trg_tiktok_item_status_history on public.tiktok_shop_order_items;
create trigger trg_tiktok_item_status_history
before insert or update of item_status on public.tiktok_shop_order_items
for each row execute function public.capture_tiktok_item_status_history();

create or replace function public.get_tiktok_sales_history(p_from timestamptz,p_to timestamptz,p_status text default null)
returns table (
  tiktok_order_id text,order_created_at timestamptz,order_status text,order_delivered_at timestamptz,
  order_delivered_at_source text,shipping_type text,delivery_option_id text,order_line_id text,
  seller_sku text,product_name text,quantity numeric,item_status text,item_delivered_at timestamptz,
  item_delivered_at_source text,unit_sale_price numeric,currency text,line_total numeric,
  inventory_state text,debit_movement_id uuid,reversal_movement_id uuid,
  order_status_history jsonb,item_status_history jsonb
)
language plpgsql security definer set search_path=public as $$
begin
  if auth.uid() is null then raise exception 'Authentication required' using errcode='42501'; end if;
  if p_from is null or p_to is null or p_to<=p_from then
    raise exception 'Invalid date range' using errcode='22023';
  end if;
  return query
  select o.tiktok_order_id,o.create_time,o.order_status,o.delivered_at,o.delivered_at_source,
    o.shipping_type,o.delivery_option_id,i.order_line_id,i.seller_sku,i.product_name,i.quantity,
    i.item_status,i.delivered_at,i.delivered_at_source,
    nullif(i.raw_line_item->>'sale_price','')::numeric,coalesce(i.raw_line_item->>'currency',''),
    case when nullif(i.raw_line_item->>'sale_price','') is null then null
         else nullif(i.raw_line_item->>'sale_price','')::numeric*i.quantity end,
    l.inventory_state,l.debit_movement_id,l.reversal_movement_id,
    coalesce((select jsonb_agg(jsonb_build_object('previous_status',h.previous_status,'new_status',h.new_status,
      'changed_at',h.changed_at,'source',h.source,'is_backfill',h.is_backfill) order by h.changed_at)
      from public.tiktok_shop_order_status_history h where h.tiktok_order_id=o.tiktok_order_id),'[]'::jsonb),
    coalesce((select jsonb_agg(jsonb_build_object('previous_status',ih.previous_status,'new_status',ih.new_status,
      'changed_at',ih.changed_at,'source',ih.source,'is_backfill',ih.is_backfill) order by ih.changed_at)
      from public.tiktok_shop_order_item_status_history ih where ih.order_line_id=i.order_line_id),'[]'::jsonb)
  from public.tiktok_shop_orders o
  join public.tiktok_shop_order_items i on i.tiktok_order_id=o.tiktok_order_id
  left join public.tiktok_shop_inventory_ledger l on l.order_line_id=i.order_line_id
  where o.create_time>=p_from and o.create_time<p_to
    and (p_status is null or p_status='' or upper(o.order_status)=upper(p_status))
  order by o.create_time desc,o.tiktok_order_id,i.order_line_id;
end;
$$;
revoke all on function public.get_tiktok_sales_history(timestamptz,timestamptz,text) from public,anon;
grant execute on function public.get_tiktok_sales_history(timestamptz,timestamptz,text) to authenticated;
