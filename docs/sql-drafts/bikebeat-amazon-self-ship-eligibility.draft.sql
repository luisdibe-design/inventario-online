-- DRAFT ONLY — do not apply until reviewed and validated in a disposable PostgreSQL fixture.
-- Adds Self Ship eligibility without weakening Easy Ship / Seller Flex / FBA boundaries.
-- Uses the exact live function body as a base and refuses to run if it has drifted.

BEGIN;

DO $migration$
DECLARE
  v_definition text;
  v_old_guard text := 'if o.fulfillment_program not in (''easy_ship'',''seller_flex'') then';
  v_new_guard text := 'if o.fulfillment_program not in (''easy_ship'',''seller_flex'',''self_ship'') then';
  v_old_mapping text := 'or (o.fulfillment_program=''seller_flex'' and sm.fulfillment_program=''seller_flex''))';
  v_new_mapping text := 'or (o.fulfillment_program=''seller_flex'' and sm.fulfillment_program=''seller_flex'')' ||
    ' or (o.fulfillment_program=''self_ship'' and sm.fulfillment_program in (''self_ship'',''any'')))';
  v_guard_count integer;
  v_mapping_count integer;
BEGIN
  v_definition := pg_get_functiondef(
    'public.process_amazon_order_inventory_legacy_20261211(text)'::regprocedure
  );

  v_guard_count := length(v_definition) - length(replace(v_definition, v_old_guard, ''));
  v_mapping_count := length(v_definition) - length(replace(v_definition, v_old_mapping, ''));

  IF v_guard_count <> length(v_old_guard) THEN
    RAISE EXCEPTION 'Self Ship draft stopped: live fulfillment-program guard differs from reviewed source';
  END IF;
  IF v_mapping_count <> 2 * length(v_old_mapping) THEN
    RAISE EXCEPTION 'Self Ship draft stopped: expected exactly two live mapping predicates, found %',
      v_mapping_count / length(v_old_mapping);
  END IF;

  v_definition := replace(v_definition, v_old_guard, v_new_guard);
  v_definition := replace(v_definition, v_old_mapping, v_new_mapping);

  IF position(v_new_guard in v_definition) = 0
     OR position(v_new_mapping in v_definition) = 0
     OR position(v_old_guard in v_definition) > 0
     OR position(v_old_mapping in v_definition) > 0 THEN
    RAISE EXCEPTION 'Self Ship draft stopped: post-replacement assertions failed';
  END IF;

  EXECUTE v_definition;
END
$migration$;

-- Post-apply verification required in a disposable DB:
-- 1. pg_get_functiondef() contains the self_ship allow-list and both mapping predicates.
-- 2. Function owner, SECURITY DEFINER, search_path, and ACL are unchanged.
-- 3. Easy Ship and Seller Flex mapping paths still pass.
-- 4. Self Ship passes only with active self_ship/any mapping on every item.
-- 5. FBA / AMAZON fulfilled orders remain excluded.
-- 6. Unknown, mixed, unmapped, or Easy Ship-conflicting mappings remain excluded.
-- 7. Duplicate invocations produce no duplicate AMZ-{order}-{item} movements.
-- 8. ODKL transfer + BIKEBEAT inbound + sale remains atomic on BIKEBEAT and fail-closed cross-project.
-- 9. Kit recipe and legacy QTY/SKU triggers still consume only components.
-- This is not an applied migration and is not a production-ready approval.

ROLLBACK;
