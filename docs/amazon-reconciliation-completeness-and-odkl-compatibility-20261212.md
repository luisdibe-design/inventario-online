# Amazon recovery safety: reconciliation and ODKL protocol gate

Date: 2026-12-12  
Branch: `fix/amazon-recovery-safety-20261212`

## Additional fail-closed guard

The BIKEBEAT reconciliation classifier now requires the caller to provide
`expectedEligibleSaleItemCount`. It returns `unknown` unless the number of
enumerated eligible order-item rows exactly matches that count. This prevents
an incomplete item query from being mistaken for proof that the local
transaction rolled back.

The caller must derive the expected count from the complete, independently
verified set of eligible Amazon order items for the order and physical SKU.
A query timeout, pagination gap, duplicate, missing row, or uncertain filter
must set the reconciliation read as incomplete and therefore produce
`unknown`. The helper is intentionally not wired to database reads yet.

The classifier also checks product identity when a product UUID is supplied,
in addition to SKU, quantity, movement type, exact reference, and linked
movement UUID. It will not infer commit or rollback from partial evidence.

## ODKL compatibility gate

Added `amazon-odkl-protocol-compatibility.mjs` as a pure policy module:

- Legacy-only records remain readable using the existing v4 read contract.
- Attempt-only records use the new attempt protocol and require an exact
  attempt UUID for mutations.
- A legacy ledger row and attempt row for the same order/SKU is a hard
  `manual_review`/blocked condition; neither protocol may mutate it.
- A legacy record cannot be silently mutated by the new attempt protocol.
- Compensation requires the exact attempt UUID and exact source movement UUID.
- Unknown operations fail closed.

This is a compatibility policy, not an implementation of the ODKL RPC or a
migration. The active v4 endpoint remains unchanged.

## Verification

A local Node.js behavior harness passed 10 focused assertions covering:
complete vs incomplete item enumeration, exact product identity, movement
evidence, compensation ownership, legacy/attempt overlap, legacy mutation
blocking, missing attempt identity, and exact-source compensation.

The checked-in Node test files were reviewed from GitHub but were not run
directly in the repository runtime. There is no local PostgreSQL/Deno/Supabase
integration environment available, so SQL execution, RLS/ACL, transaction
rollback, concurrency, and Edge Function integration remain unverified.

## Safety boundary

No production SQL, Edge Function, cron, inventory, order, or stock changes were
made. No deployment, merge, new Supabase project/branch, or paid resource was
created. This branch contains draft logic and tests only.
