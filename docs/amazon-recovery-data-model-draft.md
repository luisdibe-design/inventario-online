# Amazon recovery persistence — schema draft (not applied)

Date: 12 Dec 2026
Branch: fix/amazon-recovery-safety-20261212

## Purpose
Persist each unresolved Amazon inventory action so recovery is driven by a known cause and due time, rather than scanning recent notification JSON and applying a blanket 24-hour cooldown.

This is a design draft only. It has NOT been applied to either Supabase project.

## BIKEBEAT: amazon_inventory_incidents
One row per Amazon order item. Proposed unique key: (amazon_order_id, amazon_order_item_id).

Proposed fields:
- id uuid primary key
- amazon_order_id text not null
- amazon_order_item_id text not null
- seller_sku text
- product_id uuid
- quantity integer not null check > 0
- reason_code text not null
- detail jsonb not null default {}
- status text not null: open | waiting_stock | waiting_mapping | retry_scheduled | manual_review | resolved
- attempt_count integer not null default 0
- first_seen_at, last_attempt_at, next_retry_at, resolved_at timestamptz
- last_event_id uuid references amazon_notification_events(id)
- movement_id uuid references movements(id)
- transfer_order_id text
- transfer_sku text
- created_at, updated_at timestamptz

Indexes:
- unique (amazon_order_id, amazon_order_item_id)
- partial index (next_retry_at, first_seen_at) where status='retry_scheduled'
- index (status, first_seen_at)
- index (seller_sku, status)

Access:
- RLS enabled.
- No anon/authenticated policies or grants.
- Only postgres/service_role may access it; workers use service_role.
- Keep it in public only if the current project exposes public schema; otherwise consider a private schema after checking REST access needs.

## ODKL: interbase_transfer_attempts
One row per transfer attempt, preserving previous attempt evidence. Proposed unique key: (order_id, sku, attempt_no).

Proposed fields:
- id uuid primary key
- order_id text not null
- sku text not null
- attempt_no integer not null check > 0
- quantity numeric not null check > 0
- status text not null: started | blocked_insufficient_stock | debited | compensation_pending | compensated | manual_review
- source_movement_id uuid references movements(id)
- compensation_movement_id uuid references movements(id)
- started_at, updated_at, completed_at timestamptz
- detail jsonb not null default {}

Indexes:
- unique (order_id, sku, attempt_no)
- index (order_id, sku, started_at desc)
- index (status, updated_at)

The existing interbase_transfer_ledger remains the compatibility/current-state lookup keyed by (order_id,sku). It must never erase old movement IDs when a new attempt begins. The new attempt table provides durable per-attempt history. A separate append-only event table can be added if audit requirements demand every transition, but should not be introduced until write volume and retention are assessed.

## State transition invariants
1. started -> blocked_insufficient_stock | debited | manual_review
2. debited -> compensation_pending | (final successful transfer)
3. compensation_pending -> compensated | manual_review
4. blocked_insufficient_stock -> new attempt row only after a stock-change signal or explicit review; never relabel as compensated.
5. compensated is valid only when compensation_movement_id is non-null AND points to a confirmed entrada movement.
6. debited is valid only when source_movement_id is non-null AND points to a confirmed salida movement.
7. A retry creates a new attempt_no; it does not clear IDs or rewrite prior attempts.
8. A new attempt cannot begin while a previous attempt has unresolved compensation or ambiguous movement evidence.
9. Every transfer remains idempotent by (order_id, sku, attempt_no), and the current ledger remains unique by (order_id,sku).

## Recovery scheduling policy
- resolved: no further work.
- waiting_stock: no periodic retry; re-evaluate after a relevant stock-entry event for the SKU/base or an explicit manual action.
- waiting_mapping/manual_review: no automatic retry until mapping/product data changes or an operator clears the incident.
- retry_scheduled: retry only when next_retry_at <= now(), oldest due first, with a strict per-run cap and sequential SP-API calls.
- Unknown result: manual_review; never treat HTTP 200 alone as success.
- Technical failures: persisted exponential backoff, initially 15 minutes, then 30m, 60m, 120m, capped at 6h. Respect Amazon rate limits and current cron budget.

## Important unresolved design question
The exact event that wakes waiting_stock must be chosen after reviewing existing inventory sync queues/triggers in BIKEBEAT and ODKL. Do not add another high-frequency polling job. Prefer a lightweight SKU-level signal piggybacked on existing stock-change processing, or an operator-triggered recheck.

## Offline validation
- Node built-in test run: 19 tests passed, 0 failed.
- 10 tests cover response classification and technical backoff.
- 9 tests cover transfer-state transitions, movement evidence, stock-block wake-up, and prevention of a new attempt while a debit/compensation is unresolved.
- Tests are pure unit tests. They do not prove PostgreSQL locking, transaction rollback, Edge Runtime behavior, Amazon SP-API behavior, or concurrent database execution.

## Rollout gates
- Review exact existing triggers, stock queue semantics, and current cron schedules.
- Write separate BIKEBEAT and ODKL migrations with explicit rollback plans.
- Test on an isolated PostgreSQL instance using schema/trigger fixtures, not production inventory.
- Test concurrent same-order/SKU calls, worker crash after debit, compensation failure, stock arrival, duplicate notifications, cancellations, and retry after confirmed compensation.
- Verify RLS, grants, indexes, and SQL function owners/search_path.
- Deploy Edge Functions only after migrations and tests are approved.
- Reconcile read-only before enabling recovery workers.

## Explicitly not done
No SQL has been executed to create/alter tables or constraints. No production data or inventory was changed. No cron was changed. No function was deployed.
