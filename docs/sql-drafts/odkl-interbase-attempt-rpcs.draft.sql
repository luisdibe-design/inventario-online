-- DRAFT ONLY — ODKL project (yqoixzjoehxsozrxaktb)
-- RPC proposal for append-only per-attempt transfer evidence.
-- NOT APPLIED. Depends on public.interbase_transfer_attempts draft table.
-- Existing production functions interbase_transfer_debit/compensate are untouched.
--
-- Security: SECURITY DEFINER is required for the trusted worker's narrow write path
-- because table RLS is enabled and client grants are revoked. Functions stay in
-- public for compatibility with current RPC callers, but EXECUTE is revoked from
-- PUBLIC/anon/authenticated and granted only to service_role. search_path is empty;
-- every object is schema-qualified.

begin;

create or replace function public.amazon_interbase_begin_attempt(
  p_order_id text,
  p_sku text,
  p_quantity numeric,
  p_idempotency_key text
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_sku text := upper(trim(coalesce(p_sku,'')));
  v_attempt public.interbase_transfer_attempts%rowtype;
  v_next integer;
begin
  if p_order_id is null or not (p_order_id ~ '^[0-9]{3}-[0-9]{7}-[0-9]{7}$' or p_order_id ~ '^[0-9]{6,25}$')
     or v_sku = '' or p_quantity is null or p_quantity <= 0
     or p_idempotency_key is null or length(trim(p_idempotency_key)) < 12 then
    return jsonb_build_object('ok',false,'action','rejected','reason','invalid_arguments');
  end if;

  -- Serialize attempt-number allocation for this order + physical SKU.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_order_id || '|' || v_sku, 0)
  );

  select * into v_attempt
  from public.interbase_transfer_attempts
  where idempotency_key = p_idempotency_key
  for update;

  if found then
    if v_attempt.order_id <> p_order_id or v_attempt.sku <> v_sku
       or v_attempt.quantity <> p_quantity then
      return jsonb_build_object('ok',false,'action','manual_review','reason','idempotency_key_conflict');
    end if;
    return jsonb_build_object('ok',true,'action','existing_attempt','attempt_id',v_attempt.id,
      'attempt_no',v_attempt.attempt_no,'status',v_attempt.status,
      'source_movement_id',v_attempt.source_movement_id,
      'compensation_movement_id',v_attempt.compensation_movement_id);
  end if;

  if exists (
    select 1 from public.interbase_transfer_attempts a
    where a.order_id=p_order_id and a.sku=v_sku
      and a.status in ('started','debited','compensation_pending','manual_review')
  ) then
    return jsonb_build_object('ok',false,'action','manual_review','reason','prior_attempt_unresolved');
  end if;

  select coalesce(max(a.attempt_no),0)+1 into v_next
  from public.interbase_transfer_attempts a
  where a.order_id=p_order_id and a.sku=v_sku;

  insert into public.interbase_transfer_attempts(
    order_id,sku,attempt_no,idempotency_key,quantity,status
  ) values (
    p_order_id,v_sku,v_next,p_idempotency_key,p_quantity,'started'
  ) returning * into v_attempt;

  return jsonb_build_object('ok',true,'action','attempt_started',
    'attempt_id',v_attempt.id,'attempt_no',v_attempt.attempt_no,'status',v_attempt.status);
end;
$$;

create or replace function public.amazon_interbase_debit_attempt(
  p_attempt_id uuid
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  a public.interbase_transfer_attempts%rowtype;
  p public.products%rowtype;
  v_move uuid;
  v_ref text;
  v_matches integer;
begin
  if p_attempt_id is null then
    return jsonb_build_object('ok',false,'action','rejected','reason','attempt_id_required');
  end if;

  select * into a from public.interbase_transfer_attempts
  where id=p_attempt_id for update;

  if not found then
    return jsonb_build_object('ok',false,'action','manual_review','reason','attempt_not_found');
  end if;

  if a.status='debited' and a.source_movement_id is not null then
    return jsonb_build_object('ok',true,'action','already_debited',
      'attempt_id',a.id,'movement_id',a.source_movement_id);
  end if;
  if a.status <> 'started' then
    return jsonb_build_object('ok',false,'action','manual_review','reason','attempt_not_debitable','status',a.status);
  end if;

  select count(*) into v_matches from public.products
  where upper(trim(sku))=a.sku and active=true;
  if v_matches <> 1 then
    update public.interbase_transfer_attempts
      set status='manual_review', detail=detail || jsonb_build_object('reason',
        case when v_matches=0 then 'source_product_missing' else 'source_product_sku_ambiguous' end),
        updated_at=pg_catalog.now()
    where id=a.id;
    return jsonb_build_object('ok',false,'action','manual_review',
      'reason',case when v_matches=0 then 'source_product_missing' else 'source_product_sku_ambiguous' end);
  end if;

  select * into p from public.products
  where upper(trim(sku))=a.sku and active=true
  for update;

  if not found then
    update public.interbase_transfer_attempts
      set status='manual_review', detail=detail || jsonb_build_object('reason','source_product_missing'),
          updated_at=pg_catalog.now()
    where id=a.id;
    return jsonb_build_object('ok',false,'action','manual_review','reason','source_product_missing');
  end if;

  if coalesce(p.stock,0) < a.quantity then
    update public.interbase_transfer_attempts
      set status='blocked_insufficient_stock',
          detail=detail || jsonb_build_object('available',coalesce(p.stock,0),'required',a.quantity),
          updated_at=pg_catalog.now(), completed_at=pg_catalog.now()
    where id=a.id;
    return jsonb_build_object('ok',false,'action','blocked_insufficient_stock',
      'available',coalesce(p.stock,0),'required',a.quantity,'attempt_id',a.id);
  end if;

  v_ref := 'INTERBASE-' || a.order_id || '-' || a.sku || '-A' || a.attempt_no;

  -- The AFTER INSERT stock trigger and attempt evidence update are part of this
  -- same Postgres transaction. Any trigger error rolls the movement back too.
  insert into public.movements(
    product_id,type,quantity,unit_price,reference,notes,movement_date,channel,order_ref
  ) values (
    p.id,'salida',a.quantity,coalesce(p.purchase_price,0),v_ref,
    'Transferencia Amazon a BIKEBEAT; intento '||a.attempt_no||'; attempt_id='||a.id::text,
    pg_catalog.now(),'Transferencia interbase',v_ref
  ) returning id into v_move;

  update public.interbase_transfer_attempts
    set status='debited',source_movement_id=v_move,
        updated_at=pg_catalog.now(),completed_at=pg_catalog.now()
  where id=a.id;

  return jsonb_build_object('ok',true,'action','debited','attempt_id',a.id,
    'attempt_no',a.attempt_no,'movement_id',v_move,'sku',a.sku,'quantity',a.quantity);
end;
$$;

create or replace function public.amazon_interbase_compensate_attempt(
  p_attempt_id uuid,
  p_expected_source_movement_id uuid,
  p_reason text
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  a public.interbase_transfer_attempts%rowtype;
  p public.products%rowtype;
  source_movement public.movements%rowtype;
  v_move uuid;
  v_ref text;
begin
  if p_attempt_id is null or p_expected_source_movement_id is null
     or p_reason is null or length(trim(p_reason)) < 8 then
    return jsonb_build_object('ok',false,'action','rejected','reason','invalid_compensation_arguments');
  end if;

  select * into a from public.interbase_transfer_attempts
  where id=p_attempt_id for update;

  if not found then
    return jsonb_build_object('ok',false,'action','manual_review','reason','attempt_not_found');
  end if;

  if a.status='compensated' and a.compensation_movement_id is not null then
    return jsonb_build_object('ok',true,'action','already_compensated',
      'attempt_id',a.id,'movement_id',a.compensation_movement_id);
  end if;

  if a.status <> 'debited' or a.source_movement_id is null
     or a.source_movement_id <> p_expected_source_movement_id then
    return jsonb_build_object('ok',false,'action','manual_review','reason','debit_ownership_mismatch',
      'status',a.status,'recorded_source_movement_id',a.source_movement_id);
  end if;

  select * into source_movement from public.movements
  where id=a.source_movement_id for update;

  if not found or source_movement.type <> 'salida'
     or source_movement.quantity <> a.quantity
     or source_movement.reference <> ('INTERBASE-'||a.order_id||'-'||a.sku||'-A'||a.attempt_no) then
    update public.interbase_transfer_attempts
      set status='manual_review',
          detail=detail || jsonb_build_object('reason','source_movement_evidence_mismatch'),
          updated_at=pg_catalog.now()
    where id=a.id;
    return jsonb_build_object('ok',false,'action','manual_review','reason','source_movement_evidence_mismatch');
  end if;

  select * into p from public.products where id=source_movement.product_id for update;
  if not found or upper(trim(coalesce(p.sku,''))) <> a.sku then
    update public.interbase_transfer_attempts
      set status='manual_review',
          detail=detail || jsonb_build_object('reason','source_product_evidence_mismatch'),
          updated_at=pg_catalog.now()
    where id=a.id;
    return jsonb_build_object('ok',false,'action','manual_review','reason','source_product_evidence_mismatch');
  end if;

  v_ref := 'INTERBASE-REV-'||a.order_id||'-'||a.sku||'-A'||a.attempt_no;
  insert into public.movements(
    product_id,type,quantity,unit_price,reference,notes,movement_date,channel,order_ref
  ) values (
    p.id,'entrada',a.quantity,coalesce(p.purchase_price,0),v_ref,
    'Compensación intento '||a.attempt_no||' ('||a.id::text||'): '||left(trim(p_reason),500),
    pg_catalog.now(),'Compensación interbase',v_ref
  ) returning id into v_move;

  update public.interbase_transfer_attempts
    set status='compensated',compensation_movement_id=v_move,
        detail=detail || jsonb_build_object('compensation_reason',left(trim(p_reason),500)),
        updated_at=pg_catalog.now(),completed_at=pg_catalog.now()
  where id=a.id;

  return jsonb_build_object('ok',true,'action','compensated','attempt_id',a.id,
    'source_movement_id',a.source_movement_id,'compensation_movement_id',v_move);
end;
$$;

revoke all on function public.amazon_interbase_begin_attempt(text,text,numeric,text) from public, anon, authenticated;
revoke all on function public.amazon_interbase_debit_attempt(uuid) from public, anon, authenticated;
revoke all on function public.amazon_interbase_compensate_attempt(uuid,uuid,text) from public, anon, authenticated;

grant execute on function public.amazon_interbase_begin_attempt(text,text,numeric,text) to service_role;
grant execute on function public.amazon_interbase_debit_attempt(uuid) to service_role;
grant execute on function public.amazon_interbase_compensate_attempt(uuid,uuid,text) to service_role;

commit;

-- PRE-DEPLOY REVIEW GATES:
-- A. Verify service_role is the only caller and never exposed in browser code.
-- B. Decide whether ODKL customer_id should be populated with the existing transfer customer.
-- C. Validate uniqueness/collation of products.sku; current products.sku is unique but
--    case-insensitive duplicate semantics still need confirmation.
-- D. Add movement-reference uniqueness only after checking historical references and
--    whether any other workflow uses the same namespace.
-- E. Reconciliation must compare movement UUID, type, product, quantity, reference,
--    and attempt_id; never infer compensation from legacy ledger.status.
-- F. Keep the legacy functions active until worker integration and staged cutover plan
--    are approved. This draft alone does not repair the active worker.
-- G. Test on isolated PostgreSQL: concurrent duplicate begin/debit/compensate,
--    trigger failure rollback, stock shortage, retry with new attempt, and unknown
--    remote BIKEBEAT commit outcome. No production test movements.
