# Amazon offline source integration status — 2026-12-12

## Access clarification

The active BIKEBEAT Edge Function sources were retrieved read-only from Supabase:
- amazon-order-event-process v18
- amazon-order-review-recovery v10

The active ODKL Edge Function source was retrieved read-only:
- interbase-transfer v4

The branch did not contain the deployed Amazon Edge Function source files under the expected paths. Therefore exact active source snapshots were added to the existing GitHub feature branch before preparing the offline patch. The snapshots are not deployed and do not replace active functions.

## Source snapshots now in branch

- supabase/functions/amazon-order-event-process/index.ts — snapshot of active v18, with offline fail-closed patch
- supabase/functions/amazon-order-review-recovery/index.ts — snapshot of active v10, unchanged
- supabase/functions/interbase-transfer/index.ts — snapshot of active ODKL v4, unchanged

## Implemented offline guard in event processor

The existing v18 catch path previously compensated every transfer in its completed array after any downstream failure. That array included both newly debited transfers and transfers already debited by a previous invocation. It also attempted compensation without proving the BIKEBEAT transaction had rolled back.

The branch copy now:
- Does not automatically compensate from the catch path.
- Returns a business failure (ok=false) and manual_review.
- Marks BIKEBEAT inventory result as unknown (inventory_modified=null) instead of falsely asserting no inventory change.
- Reports that ODKL inventory may have changed and that read-only reconciliation is required.
- Identifies pre-existing debit versus debit created or outcome-unknown for each planned transfer.
- Explicitly reports compensation_performed=false.

The branch copy imports a pure policy helper:
- supabase/functions/_shared/amazon-event-failure-policy.mjs
- supabase/functions/_shared/amazon-event-failure-policy.test.mjs

Three local Node behavior checks passed for ambiguous failure, pre-existing debit ownership, and no-transfer cases.

## Not yet implemented

- The read-only reconciliation adapter is not yet wired into the Edge Function.
- Automatic attempt-scoped ODKL debit/compensation is not implemented.
- Durable incident/lease/attempt state is not wired.
- Recovery worker v10 remains an unchanged snapshot; its blanket 24-hour recovery_attempted_at cooldown remains a known issue.
- Cancellation path still uses the existing legacy reverse/compensate workflow and requires a separate safety review before changing.
- SQL/Edge integration tests have not been run in isolated PostgreSQL.

## Production boundary

No Supabase function was deployed or modified. The active versions remain BIKEBEAT event processor v18, BIKEBEAT review recovery v10, and ODKL interbase-transfer v4 at the time of inspection. No SQL, cron, inventory, order, or movement data was changed. No paid resource or new Supabase project/branch was created.
