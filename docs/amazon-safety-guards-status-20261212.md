# Amazon safety guards — implementation status

Date: 12 Dec 2026
Branch: fix/amazon-recovery-safety-20261212

## Added

- amazon-transfer-compensation.mjs: pure policy that permits compensation only for a debit explicitly created by the current invocation and only after BIKEBEAT definitively confirms rollback. Unknown/committed outcomes fail closed and preserve prior debits.
- amazon-transfer-compensation.test.mjs: ownership, ambiguous outcome, committed outcome, and invalid identity tests.
- amazon-odkl-debit-policy.mjs: pure policy that classifies ODKL insufficient stock as blocked_insufficient_stock, never compensated; requires a confirmed salida movement before treating a debit as successful; requires both source and compensation movement references before reopening a compensated legacy ledger.
- amazon-odkl-debit-policy.test.mjs: tests for shortage, missing movement evidence, unknown RPC outcomes, unexpected compensation result, unknown action, and legacy-ledger reopen evidence.

## Local test result

Node built-in test runner: 12 tests passed, 0 failed across the two new policy test files.

These are unit tests of pure policy helpers. They do not execute the deployed Edge Functions, PostgreSQL functions, triggers, or cross-project transactions.

## Important integration boundary

The helpers are intentionally not wired into the active Edge Function or SQL RPC yet. A helper that is not called by production code cannot change production behavior. The active processor still contains the reviewed compensation catch path, and ODKL still contains the reviewed legacy ledger behavior until a separately reviewed migration/function patch is implemented and explicitly deployed.

This separation is deliberate: the currently deployed code does not persist an attempt ID or definitive BIKEBEAT commit/rollback result across the two projects. Simply inserting the helper call without first adding durable attempt state would create a false impression of crash safety.

## Next engineering steps

1. Draft additive ODKL attempt-history schema and attempt-scoped debit/compensation RPCs. Preserve the existing ledger and all historical movement IDs.
2. Draft BIKEBEAT incident table and a transaction RPC that links one transfer attempt to inbound + sale movement evidence.
3. Add a read-only reconciliation query for existing ledger rows, movement references, and open review orders.
4. Add PostgreSQL integration fixtures for movement triggers, row locks, duplicate calls, and crash/timeout recovery. Production movements must not be used as test fixtures.
5. Only after those pieces are validated, wire the event processor to the persisted saga and remove unsafe in-memory compensation behavior.
6. Deploy only after separate explicit approval.

## Not performed

No production function or RPC was modified or deployed. No SQL migration was applied. No orders, movements, inventory, cron, or Supabase project/branch was changed. No additional cost was incurred.
