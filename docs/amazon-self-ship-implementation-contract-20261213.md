# Amazon MX Self Ship — implementation contract

Date: 13 Dec 2026
Branch: `fix/amazon-recovery-safety-20261212`

## User-approved scope

Amazon Mexico inventory control must support Easy Ship, Seller Flex, and Self Ship. FBA remains reporting-only and must never debit BIKEBEAT or ODKL. No Mercado Libre or TikTok behavior is in scope.

## Classification policy

- `AMAZON_EASY_SHIP` in the Orders API `programs[]`, or an Easy Ship fulfillment-order identifier, classifies as `easy_ship`.
- Seller Flex is classified only by an explicit Seller Flex program or complete, unambiguous Seller Flex mappings for every order line.
- Self Ship requires `fulfilledBy=MERCHANT`, no Easy Ship/Seller Flex/Delivery-by-Amazon signal, and an active BIKEBEAT mapping tagged `self_ship` or `any` for every line.
- A mapping tagged only `easy_ship` is a conflict, not authorization to debit a Self Ship order.
- Missing/ambiguous line mappings, missing fulfillment data, or mixed modalities remain `unknown` and do not debit inventory.

## Order detail fields

The processor should request `PACKAGES` and `FULFILLMENT_ORDERS` in addition to current datasets. The v2026-01-01 API documents package tracking data for merchant-fulfilled orders and fulfillment-order IDs for Easy Ship. Preserve the raw response for audit. Do not fabricate `shipping_type` from `fulfilledBy`.

## Inventory behavior

- Only confirmed `easy_ship`, `seller_flex`, and `self_ship` orders are eligible.
- Preserve the existing Mexico marketplace, `UNSHIPPED` gate, prior-Unshipped-event requirement for `SHIPPED`, idempotent item movement references, kit trigger, ODKL transfer saga, and reserve rules.
- FBA/AMAZON fulfilled orders are reporting-only.
- Do not force a program value merely to bypass SQL eligibility checks.

## Current example: 702-5816325-6013828

Live read-only BIKEBEAT data showed:
- `fulfilled_by=MERCHANT`, `order_status=UNSHIPPED`, `programs=[]`.
- `fulfillment_program=unknown`, `shipping_type=null`, `inventory_action_allowed=false`.
- One item: seller SKU `SANSOLCRCL`, ASIN `B0BZB4GK18`, quantity 1, item ID `178757044040081`.
- Its active BIKEBEAT mapping is tagged `easy_ship`, not `self_ship`.

Therefore this order must remain unknown until its actual package/fulfillment detail and a valid Self Ship mapping are confirmed. Do not debit it based on `MERCHANT` alone.

## Database work still required

The deployed `process_amazon_order_inventory_legacy_20261211` RPC currently accepts only `easy_ship` and `seller_flex`, and its mapping predicate has no `self_ship` case. A reviewed additive SQL draft must update both the allowed-program guard and per-line mapping validation. The wrapper's verified movement checks and the ODKL transfer path must remain unchanged. Do not apply SQL or deploy Edge Functions until the full replacement is reviewed and transaction tests are available.

## Validation boundary

Classification unit tests are authored separately. They do not validate PostgreSQL RPC behavior. No production rows, inventory, movements, SQL functions, cron jobs, or deployments were changed by this work.

## Source and draft validation update

- Orders API v2026-01-01 supports `PACKAGES` for merchant-fulfilled orders and `FULFILLMENT_ORDERS` for Easy Ship. Package records expose carrier, shipping service, tracking number, ship-from address, and package status; Easy Ship fulfillment-order IDs are a separate signal. The processor branch now requests both datasets and retains the complete response in `raw_order`.
- The classifier checks `fulfilledBy=MERCHANT`, Easy Ship program/fulfillment-order identifiers, Seller Flex mapping exclusivity, and explicit per-line `self_ship`/`any` mapping. Mixed mapping modalities fail closed.
- The SQL draft's exact replacement anchors were checked read-only against the live BIKEBEAT function: one allow-list guard and exactly two mapping predicates matched; the proposed replacements remove the old patterns. This is a text/anchor validation only, not PostgreSQL execution or a migration.
- Ten Node unit tests for the classifier passed against a local copy of the checked-in helper and test contents. PostgreSQL transaction tests and Edge Function/Deno integration tests remain unrun.
- No live Amazon `getOrder` call was made for this order. The production row still reflects the earlier response without `PACKAGES`/`FULFILLMENT_ORDERS`; the updated branch will request those datasets on a future authorized deployment/run.

## Current mapping coverage (read-only BIKEBEAT query)

Active Amazon MX BIKEBEAT mappings currently contain: 522 `easy_ship`, 110 `any`, 15 `seller_flex`, and 6 `fba`. There are no active `self_ship` rows in this result. The existing `SANSOLCRCL` row is `easy_ship` only. The 110 `any` rows can qualify for Self Ship only when they resolve uniquely and have no conflicting program mapping for the same seller SKU. Do not mass-convert the 522 Easy Ship rows to Self Ship.

A follow-up read-only check found all 110 `any` seller SKUs have no concurrent `easy_ship` or `seller_flex` mapping rows. Those 110 are candidates for Self Ship classification without changing their mapping records, provided each order line resolves to one active BIKEBEAT product. This does not establish that every Self Ship listing is covered; the remaining 522 Easy Ship-only mappings are intentionally not auto-authorized for Self Ship.
