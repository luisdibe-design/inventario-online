# Amazon Self Ship acceptance and rollout checklist

## Classification test cases

| Case | Expected result | Inventory |
|---|---|---|
| MX + AMAZON_EASY_SHIP program | easy_ship | Eligible |
| MX + Easy Ship fulfillmentOrderId | easy_ship | Eligible |
| MX + complete Seller Flex mappings | seller_flex | Eligible |
| MX + fulfilledBy MERCHANT + every line mapped self_ship | self_ship | Eligible |
| MX + fulfilledBy MERCHANT + every line mapped any | self_ship | Eligible |
| MX + fulfilledBy MERCHANT + Easy Ship-only mapping | unknown | No debit |
| MX + fulfilledBy MERCHANT + one missing item mapping | unknown | No debit |
| MX + fulfilledBy AMAZON | unknown/FBA | Reporting only |
| MX + DELIVERY_BY_AMAZON | unknown | No debit |
| Mixed Self Ship / Seller Flex lines | unknown | No debit |
| Missing fulfillment detail | unknown | No debit |

## Processing test cases

- UNSHIPPED confirmed Self Ship order: one sale movement per Amazon order item.
- Repeated notification / duplicate processor invocation: no duplicate movement.
- SHIPPED without a prior ORDER_CHANGE to UNSHIPPED: no debit.
- SHIPPED with prior UNShipped event: existing controlled behavior preserved.
- Cancel before debit: no stock movement.
- Cancel after debit: reverse exact parent and kit component movements once.
- Self Ship with sufficient BIKEBEAT stock: no ODKL lookup.
- Self Ship with deficit: same reserve-1 and ODKL saga as existing Easy Ship/Flex.
- ODKL SKU absent: business review; no product creation.
- Virtual kit: never transfer parent kit; trigger consumes physical components.
- Multiple lines same SKU: aggregate ODKL transfer once while retaining per-item sale movement references.

## Current order 702-5816325-6013828

Must remain `unknown` until the user confirms the Amazon detail and the SKU is explicitly authorized for Self Ship. Its current active mapping is `easy_ship`, so the classifier intentionally rejects it as a Self Ship line. Do not retroactively debit this order during rollout.

## Deployment gates

1. Confirm actual Amazon response for `PACKAGES` and `FULFILLMENT_ORDERS` on the order.
2. Create/confirm explicit Self Ship SKU mappings; do not repurpose an Easy Ship-only mapping silently.
3. Review and test the additive SQL draft.
4. Verify function owner, ACL, RLS assumptions, and SECURITY DEFINER behavior.
5. Run disposable PostgreSQL transaction, rollback, duplicate, concurrency, cancellation, kit, and ODKL saga tests.
6. Review Edge Function diff and unit test results.
7. Only after explicit release approval, deploy SQL first and then the processor function.
8. Monitor a small controlled set of new Self Ship orders; do not bulk replay historical orders.

No production changes are authorized by this checklist.
