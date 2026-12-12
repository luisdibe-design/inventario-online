-- DRAFT ONLY — ODKL project (yqoixzjoehxsozrxaktb)
-- Not applied. Review against live schema and test on isolated PostgreSQL first.
-- Purpose: retain immutable identity/evidence for every transfer attempt.
-- Existing public.interbase_transfer_ledger remains the compatibility/current-state table.

begin;

create table if not exists public.interbase_transfer_attempts (
  id uuid primary key default gen_random_uuid(),
  order_id text not null,
  sku text not null,
  attempt_no integer not null check (attempt_no > 0),
  idempotency_key text not null,
  quantity numeric(14,3) not null check (quantity > 0),
  status text not null check (status in (
    'started',
    'blocked_insufficient_stock',
    'debited',
    'compensation_pending',
    'compensated',
    'manual_review'
  )),
  source_movement_id uuid references public.movements(id),
  compensation_movement_id uuid references public.movements(id),
  started_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz,
  detail jsonb not null default '{}'::jsonb,
  constraint interbase_transfer_attempts_order_sku_attempt_uq
    unique (order_id, sku, attempt_no),
  constraint interbase_transfer_attempts_idempotency_uq
    unique (idempotency_key),
  constraint interbase_transfer_attempts_debit_evidence_ck
    check (status <> 'debited' or source_movement_id is not null),
  constraint interbase_transfer_attempts_compensation_evidence_ck
    check (status <> 'compensated' or (
      source_movement_id is not null and compensation_movement_id is not null
    ))
);

create index if not exists interbase_transfer_attempts_order_sku_started_idx
  on public.interbase_transfer_attempts (order_id, sku, started_at desc);

create index if not exists interbase_transfer_attempts_status_updated_idx
  on public.interbase_transfer_attempts (status, updated_at);

alter table public.interbase_transfer_attempts enable row level security;

-- No client-facing policies or grants. Internal worker/RPC access only.
revoke all on table public.interbase_transfer_attempts from public, anon, authenticated;
grant select, insert, update on table public.interbase_transfer_attempts to service_role;

comment on table public.interbase_transfer_attempts is
  'Per-attempt saga evidence for Amazon ODKL-to-BIKEBEAT transfers; draft rollout requires reviewed RPC-only writes.';

commit;

-- REQUIRED BEFORE PRODUCTION:
-- 1) Move direct service_role writes behind narrowly scoped RPCs; ideally revoke table
--    INSERT/UPDATE from service_role after those RPCs are installed and validated.
-- 2) Verify public.movements.id type and movement type vocabulary; add validated
--    foreign keys to movements(id) only after checking historical retention/deletion rules.
-- 3) RPC debit: lock the source product row, validate available stock, insert salida
--    movement and update this attempt to debited in ONE ODKL transaction.
-- 4) RPC compensate: require exact attempt id + exact source_movement_id; insert
--    entrada and mark compensated in ONE ODKL transaction. Never compensate a debit
--    not created by that attempt.
-- 5) A shortage is blocked_insufficient_stock, never compensated. A retry creates
--    a new attempt_no and never clears old movement references.
-- 6) Do not create a new attempt while an older attempt has uncertain debit or
--    compensation evidence.
-- 7) Confirm movement trigger apply_movement_to_stock is transactionally coupled
--    to INSERT and test trigger failures/rollback before deployment.

-- Rollback (only if table is still empty and no code references it):
-- drop table if exists public.interbase_transfer_attempts;
