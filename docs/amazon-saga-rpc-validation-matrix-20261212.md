# Amazon saga RPC validation matrix — draft, 12 Dec 2026

Scope: ODKL attempt-scoped debit/compensation RPCs and BIKEBEAT incident claim/retry RPCs.
All SQL files remain drafts. No SQL has been applied to either hosted project.

## Required PostgreSQL integration tests

### ODKL attempt lifecycle

| Scenario | Expected result | Must remain unchanged |
|---|---|---|
| Begin same idempotency key twice | Same attempt UUID returned | No second attempt row |
| Reuse idempotency key with different order/SKU/qty | manual_review / idempotency conflict | Original attempt evidence |
| Begin while prior attempt is started/debited/compensation_pending/manual_review | prior_attempt_unresolved | No new attempt |
| Begin after blocked_insufficient_stock | New incremented attempt number allowed | Old blocked attempt retained |
| Debit attempt with sufficient stock | One salida movement; attempt becomes debited with exact movement UUID | No second movement on duplicate call |
| Debit attempt with insufficient stock | blocked_insufficient_stock | No salida, no false compensated state |
| SKU missing or case-insensitive duplicate | manual_review | No movement |
| Trigger raises during movement insert | Entire transaction rolls back | No movement and no debited status |
| Compensate exact debit | One entrada movement; attempt becomes compensated | Source movement ID retained |
| Compensate same attempt again | already_compensated and same compensation UUID | No second entrada |
| Compensate with wrong attempt/source movement UUID | manual_review / ownership mismatch | No entrada |
| Source movement wrong type/qty/reference | manual_review | No entrada |
| Concurrent debit calls for same attempt | One movement only | Stable attempt/movement identity |
| Concurrent compensation calls | One entrada only | Stable compensation identity |
| Retry after compensation | New attempt row/number | Previous attempt and both movement UUIDs retained |

### BIKEBEAT incident lifecycle

| Scenario | Expected result |
|---|---|
| Claim 5 due incidents | At most 5 claimed; each has same generated lease token and bounded expiry |
| Two workers claim concurrently | No incident claimed twice due to SKIP LOCKED |
| waiting_stock / waiting_mapping / manual_review / compensation_pending | Never claimed by normal retry RPC |
| Expired processing lease | Reclaimed only after worker reconciles movement evidence |
| Wrong or expired lease token updates state | lease_lost; no state mutation |
| Stock-entry wake for exact physical component SKU | waiting_stock -> retry_scheduled, due immediately |
| Stock decrease or unrelated SKU event | No wake |
| Transient failure | Retry time persisted; bounded 60 seconds–6 hours |
| Duplicate notification | Does not increment attempt_count or create a duplicate incident |

## Required saga/worker integration tests

1. BIKEBEAT local transaction commits inbound transfer movement and sale movement together or neither.
2. Simulate timeout after BIKEBEAT commit: worker queries exact movement references before any ODKL compensation.
3. Simulate BIKEBEAT definitive rollback: compensate only the ODKL debit created by this exact attempt.
4. Simulate worker termination between ODKL debit and BIKEBEAT processing: reconcile by attempt UUID and movement reference; do not issue a second debit.
5. Easy Ship and Seller Flex MX are eligible; FBA, other marketplaces, Pending, and unsupported states never enter the stock-debit saga.
6. Kits expand to physical component SKUs; virtual kit SKU is never transferred or debited as physical stock.
7. Preserve safety reserve of one unit where applicable; kit exceptions remain aligned with current business rules.
8. Amazon API requests remain sequential and within the current request budget; no new polling schedule.

## Static checks completed in this branch

- Both RPC draft files fetched back from GitHub after commit.
- Both use SECURITY DEFINER with empty search_path and schema-qualified object references.
- Both revoke EXECUTE from PUBLIC, anon, authenticated and grant only to service_role.
- BIKEBEAT claim RPC uses a bounded limit (maximum 5) and FOR UPDATE SKIP LOCKED.
- ODKL RPC draft distinguishes blocked_insufficient_stock from compensated and requires exact attempt/source movement identity for compensation.
- ODKL debit draft fails closed if case-insensitive SKU lookup is missing or ambiguous.

## Not yet verified

- SQL parser / PostgreSQL execution.
- Actual transaction rollback behavior under the live movement triggers.
- Concurrent session behavior and lock ordering.
- Function owner/role grants and service_role EXECUTE ACL in hosted projects.
- End-to-end Edge Function integration.
- Amazon SP-API behavior.

No isolated PostgreSQL environment is available in this workflow. These tests must run in a disposable local PostgreSQL fixture before any hosted migration. Do not test by inserting synthetic movements into production because existing triggers enqueue inventory sync/publication side effects.

## Release gate

Do not apply migrations, deploy functions, alter cron, or replay historical orders until:
- all PostgreSQL integration tests pass;
- a reviewed compatibility bridge exists for current legacy ledger consumers;
- read-only reconciliation proves no unresolved debit/compensation ambiguity;
- a staged cutover and rollback plan is approved.
