-- Amazon PRIME-FBA: lotes de descuento idempotentes y saga entre BIKEBEAT / ODKL.
-- Instalar en AMBOS proyectos Supabase (BIKEBEAT y ODKL).
-- No se ejecuta al instalarse; solo define estructura y RPC.
create table if not exists public.amazon_fba_inbound_deduction_batches (
  shipment_id text primary key,
  payload jsonb not null,
  status text not null default 'completed' check (status in ('completed')),
  movement_ids uuid[] not null default '{}',
  created_by uuid,
  created_at timestamptz not null default now()
);
alter table public.amazon_fba_inbound_deduction_batches enable row level security;
drop policy if exists amazon_fba_inbound_batches_admin_select on public.amazon_fba_inbound_deduction_batches;
create policy amazon_fba_inbound_batches_admin_select on public.amazon_fba_inbound_deduction_batches
 for select to authenticated using (private.current_app_role()='admin');
drop policy if exists amazon_fba_inbound_batches_admin_insert on public.amazon_fba_inbound_deduction_batches;
create policy amazon_fba_inbound_batches_admin_insert on public.amazon_fba_inbound_deduction_batches
 for insert to authenticated with check (private.current_app_role()='admin');
grant select,insert on public.amazon_fba_inbound_deduction_batches to authenticated;

create or replace function public.apply_amazon_fba_inbound_deduction_batch(p_shipment_id text,p_items jsonb)
returns jsonb language plpgsql security invoker set search_path=public,private,pg_temp as $$
declare
 v_existing public.amazon_fba_inbound_deduction_batches%rowtype;
 v_inserted integer:=0; v_item record; v_product public.products%rowtype;
 v_mid uuid; v_ids uuid[]:='{}';
begin
 if private.current_app_role()<>'admin' then raise exception 'Solo un administrador puede confirmar descuentos Amazon FBA.'; end if;
 if coalesce(trim(p_shipment_id),'')='' then raise exception 'Falta el identificador del envío Amazon FBA.'; end if;
 if jsonb_typeof(p_items)<>'array' then raise exception 'Detalle de descuento inválido.'; end if;
 if jsonb_array_length(p_items)=0 then return jsonb_build_object('ok',true,'status','no_items','processed',0); end if;
 insert into public.amazon_fba_inbound_deduction_batches(shipment_id,payload,created_by)
 values(p_shipment_id,p_items,auth.uid()) on conflict(shipment_id) do nothing;
 get diagnostics v_inserted=row_count;
 if v_inserted=0 then
  select * into v_existing from public.amazon_fba_inbound_deduction_batches where shipment_id=p_shipment_id for update;
  if v_existing.payload=p_items then return jsonb_build_object('ok',true,'status','already_applied','processed',cardinality(v_existing.movement_ids)); end if;
  raise exception 'El envío % ya fue procesado con otro detalle en esta base.',p_shipment_id;
 end if;
 for v_item in
  select product_id,max(sku) sku,sum(quantity::numeric) quantity
  from jsonb_to_recordset(p_items) as x(product_id uuid,sku text,quantity numeric)
  group by product_id order by product_id
 loop
  if v_item.quantity<=0 then raise exception 'Cantidad inválida para %.',v_item.sku; end if;
  select * into v_product from public.products where id=v_item.product_id for update;
  if not found then raise exception 'No existe el producto % en esta base.',v_item.sku; end if;
  if coalesce(v_product.stock,0)<v_item.quantity then raise exception 'Stock insuficiente para %: disponible %, requerido %.',v_item.sku,coalesce(v_product.stock,0),v_item.quantity; end if;
  insert into public.movements(product_id,type,quantity,unit_price,reference,notes,movement_date,user_id,channel)
  values(v_product.id,'salida',v_item.quantity,coalesce(v_product.purchase_price,0),'AMAZON-FBA-'||p_shipment_id,
   'Descuento de reposición Amazon Full PRIME-FBA · envío '||p_shipment_id||' · SKU '||coalesce(v_product.sku,v_item.sku),
   now(),auth.uid(),'Amazon Full (PRIME-FBA)') returning id into v_mid;
  v_ids:=array_append(v_ids,v_mid);
 end loop;
 update public.amazon_fba_inbound_deduction_batches set movement_ids=v_ids where shipment_id=p_shipment_id;
 return jsonb_build_object('ok',true,'status','applied','processed',cardinality(v_ids),'movement_ids',to_jsonb(v_ids));
end $$;
revoke all on function public.apply_amazon_fba_inbound_deduction_batch(text,jsonb) from public,anon;
grant execute on function public.apply_amazon_fba_inbound_deduction_batch(text,jsonb) to authenticated;

-- En BIKEBEAT: registra pareja documental entrada/salida para cantidades surtidas desde ODKL.
-- No modifica el stock neto BIKEBEAT; ambos movimientos se insertan en la misma transacción.
create table if not exists public.amazon_fba_inbound_odkl_transfer_batches (
 shipment_id text primary key,payload jsonb not null,movement_ids uuid[] not null default '{}',
 created_by uuid,created_at timestamptz not null default now()
);
alter table public.amazon_fba_inbound_odkl_transfer_batches enable row level security;
drop policy if exists amazon_fba_odkl_batches_admin_select on public.amazon_fba_inbound_odkl_transfer_batches;
create policy amazon_fba_odkl_batches_admin_select on public.amazon_fba_inbound_odkl_transfer_batches
 for select to authenticated using(private.current_app_role()='admin');
drop policy if exists amazon_fba_odkl_batches_admin_insert on public.amazon_fba_inbound_odkl_transfer_batches;
create policy amazon_fba_odkl_batches_admin_insert on public.amazon_fba_inbound_odkl_transfer_batches
 for insert to authenticated with check(private.current_app_role()='admin');
grant select,insert on public.amazon_fba_inbound_odkl_transfer_batches to authenticated;

create or replace function public.record_amazon_fba_odkl_transfer(p_shipment_id text,p_items jsonb)
returns jsonb language plpgsql security invoker set search_path=public,private,pg_temp as $$
declare
 v_existing public.amazon_fba_inbound_odkl_transfer_batches%rowtype;
 v_inserted integer:=0; v_item record; v_product public.products%rowtype;
 v_entry uuid; v_exit uuid; v_ids uuid[]:='{}';
begin
 if private.current_app_role()<>'admin' then raise exception 'Solo un administrador puede registrar transferencias Amazon FBA.'; end if;
 if coalesce(trim(p_shipment_id),'')='' or jsonb_typeof(p_items)<>'array' then raise exception 'Envío o detalle inválido.'; end if;
 insert into public.amazon_fba_inbound_odkl_transfer_batches(shipment_id,payload,created_by)
 values(p_shipment_id,p_items,auth.uid()) on conflict(shipment_id) do nothing;
 get diagnostics v_inserted=row_count;
 if v_inserted=0 then
  select * into v_existing from public.amazon_fba_inbound_odkl_transfer_batches where shipment_id=p_shipment_id for update;
  if v_existing.payload=p_items then return jsonb_build_object('ok',true,'status','already_recorded','processed',cardinality(v_existing.movement_ids)); end if;
  raise exception 'El envío % ya tiene otra transferencia registrada.',p_shipment_id;
 end if;
 for v_item in select upper(trim(sku)) sku,sum(quantity::numeric) quantity
  from jsonb_to_recordset(p_items) as x(sku text,quantity numeric) group by upper(trim(sku)) order by upper(trim(sku))
 loop
  if coalesce(v_item.sku,'')='' or v_item.quantity<=0 then raise exception 'SKU/cantidad inválidos en transferencia.'; end if;
  select * into v_product from public.products where upper(trim(sku))=v_item.sku and active=true order by id limit 1 for update;
  if not found then raise exception 'No existe en BIKEBEAT el componente físico %.',v_item.sku; end if;
  insert into public.movements(product_id,type,quantity,unit_price,reference,notes,movement_date,user_id,channel)
  values(v_product.id,'entrada',v_item.quantity,coalesce(v_product.purchase_price,0),'AMAZON-FBA-'||p_shipment_id,
   'Entrada documental desde ODKL para reposición Amazon FBA · '||p_shipment_id||' · SKU '||v_product.sku,
   now(),auth.uid(),'Entrada de ODKL') returning id into v_entry;
  v_ids:=array_append(v_ids,v_entry);
  insert into public.movements(product_id,type,quantity,unit_price,reference,notes,movement_date,user_id,channel)
  values(v_product.id,'salida',v_item.quantity,coalesce(v_product.purchase_price,0),'AMAZON-FBA-'||p_shipment_id,
   'Salida documental hacia Amazon FBA surtida desde ODKL · '||p_shipment_id||' · SKU '||v_product.sku,
   now(),auth.uid(),'Amazon Full (PRIME-FBA)') returning id into v_exit;
  v_ids:=array_append(v_ids,v_exit);
 end loop;
 update public.amazon_fba_inbound_odkl_transfer_batches set movement_ids=v_ids where shipment_id=p_shipment_id;
 return jsonb_build_object('ok',true,'status','recorded','processed',cardinality(v_ids),'movement_ids',to_jsonb(v_ids));
end $$;
revoke all on function public.record_amazon_fba_odkl_transfer(text,jsonb) from public,anon;
grant execute on function public.record_amazon_fba_odkl_transfer(text,jsonb) to authenticated;
notify pgrst,'reload schema';
