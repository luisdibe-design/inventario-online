-- DRAFT ONLY — BIKEBEAT project (iavhoqezxcfdefbyspmq)
-- Trusted-worker RPCs for bounded incident claiming and event-driven stock wakeup.
-- NOT APPLIED. Depends on public.amazon_inventory_incidents draft table.
-- Does not call Amazon and does not create/delete inventory movements.

begin;

create or replace function public.amazon_claim_inventory_incidents(
  p_limit integer default 5,
  p_lease_seconds integer default 180
) returns setof public.amazon_inventory_incidents
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_limit integer := greatest(1,least(coalesce(p_limit,5),5));
  v_lease integer := greatest(30,least(coalesce(p_lease_seconds,180),600));
  v_token uuid := pg_catalog.gen_random_uuid();
begin
  return query
  with candidates as (
    select i.id
    from public.amazon_inventory_incidents i
    where (
      (i.status='retry_scheduled' and i.next_retry_at <= pg_catalog.now())
      or
      (i.status='processing' and i.lease_expires_at < pg_catalog.now())
    )
    and i.status not in ('waiting_stock','waiting_mapping','manual_review','resolved','compensation_pending')
    order by coalesce(i.next_retry_at,i.first_seen_at),i.first_seen_at
    limit v_limit
    for update skip locked
  )
  update public.amazon_inventory_incidents i
    set status='processing',
        lease_token=v_token,
        lease_expires_at=pg_catalog.now() + pg_catalog.make_interval(secs => v_lease),
        attempt_count=i.attempt_count+1,
        last_attempt_at=pg_catalog.now(),
        updated_at=pg_catalog.now()
  from candidates c
  where i.id=c.id
  returning i.*;
end;
$$;

create or replace function public.amazon_wake_stock_incidents(
  p_component_sku text
) returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
  v_sku text := upper(trim(coalesce(p_component_sku,'')));
begin
  if v_sku='' then
    raise exception 'component SKU is required';
  end if;

  -- Call only after a confirmed positive stock-entry event for this physical SKU.
  update public.amazon_inventory_incidents
    set status='retry_scheduled',
        next_retry_at=pg_catalog.now(),
        detail=detail || jsonb_build_object('wake_reason','confirmed_stock_entry'),
        updated_at=pg_catalog.now()
  where component_sku=v_sku and status='waiting_stock';

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

create or replace function public.amazon_schedule_incident_retry(
  p_incident_id uuid,
  p_lease_token uuid,
  p_failure_code text,
  p_retry_after_seconds integer
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  i public.amazon_inventory_incidents%rowtype;
  v_delay integer := greatest(60,least(coalesce(p_retry_after_seconds,900),21600));
begin
  if p_incident_id is null or p_lease_token is null or
     p_failure_code is null or length(trim(p_failure_code))=0 then
    return jsonb_build_object('ok',false,'action','rejected','reason','invalid_arguments');
  end if;

  select * into i from public.amazon_inventory_incidents
  where id=p_incident_id and status='processing' and lease_token=p_lease_token
  for update;

  if not found then
    return jsonb_build_object('ok',false,'action','lease_lost');
  end if;

  update public.amazon_inventory_incidents
    set status='retry_scheduled',
        next_retry_at=pg_catalog.now() + pg_catalog.make_interval(secs => v_delay),
        lease_token=null,lease_expires_at=null,
        detail=detail || jsonb_build_object('last_transient_failure',left(trim(p_failure_code),120)),
        updated_at=pg_catalog.now()
  where id=i.id;

  return jsonb_build_object('ok',true,'action','retry_scheduled',
    'next_retry_at',pg_catalog.now() + pg_catalog.make_interval(secs => v_delay),
    'delay_seconds',v_delay);
end;
$$;

create or replace function public.amazon_release_incident_for_manual_review(
  p_incident_id uuid,
  p_lease_token uuid,
  p_reason_code text,
  p_detail jsonb default '{}'::jsonb
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  i public.amazon_inventory_incidents%rowtype;
begin
  select * into i from public.amazon_inventory_incidents
  where id=p_incident_id and status='processing' and lease_token=p_lease_token
  for update;

  if not found then
    return jsonb_build_object('ok',false,'action','lease_lost');
  end if;

  update public.amazon_inventory_incidents
    set status='manual_review',
        next_retry_at=null,lease_token=null,lease_expires_at=null,
        reason_code=coalesce(nullif(trim(p_reason_code),''),'manual_review'),
        detail=detail || coalesce(p_detail,'{}'::jsonb),
        updated_at=pg_catalog.now()
  where id=i.id;

  return jsonb_build_object('ok',true,'action','manual_review');
end;
$$;

revoke all on function public.amazon_claim_inventory_incidents(integer,integer) from public, anon, authenticated;
revoke all on function public.amazon_wake_stock_incidents(text) from public, anon, authenticated;
revoke all on function public.amazon_schedule_incident_retry(uuid,uuid,text,integer) from public, anon, authenticated;
revoke all on function public.amazon_release_incident_for_manual_review(uuid,uuid,text,jsonb) from public, anon, authenticated;

grant execute on function public.amazon_claim_inventory_incidents(integer,integer) to service_role;
grant execute on function public.amazon_wake_stock_incidents(text) to service_role;
grant execute on function public.amazon_schedule_incident_retry(uuid,uuid,text,integer) to service_role;
grant execute on function public.amazon_release_incident_for_manual_review(uuid,uuid,text,jsonb) to service_role;

commit;

-- REVIEW GATES:
-- 1) Claim only retry_scheduled incidents. Expired processing leases are reclaimed
--    by the same bounded claim path, but attempt_count is incremented; the worker
--    must first reconcile movement refs before any external side effect.
-- 2) waiting_stock wakes only from a confirmed positive stock entry for that SKU.
--    Do not call this function from a timer or from stock decrease events.
-- 3) waiting_mapping and manual_review are intentionally not claimed.
-- 4) The worker must verify lease_token before every state transition.
-- 5) Retry delay is supplied by the worker's persisted exponential-backoff policy,
--    clamped here to 60 seconds–6 hours. Amazon rate limits remain a worker concern.
-- 6) A compensation_pending incident must be resolved by a separate reconciliation
--    operation, never by the normal retry claim path.
-- 7) Re-check security-definer ownership, EXECUTE ACLs, RLS, and default privileges
--    before applying. service_role must never be used from a public client.
-- 8) These RPCs do not yet create incidents, resolve them, or post stock movements.
