// Pure, fail-closed reconciliation for virtual-kit component movements.
// A current recipe is not historical proof: callers must supply a sale-time
// composition snapshot and the exact component quantities expected to be consumed.
export function classifyAmazonKitReconciliation({
  readComplete,
  parentMovement,
  expectedParent,
  compositionSnapshot,
  componentMovements = [],
}) {
  if (readComplete !== true) return { outcome: "unknown", reason: "kit_component_read_incomplete" };
  if (!parentMovement || !expectedParent || !parentMovement.id ||
      parentMovement.id !== expectedParent.movementId ||
      parentMovement.type !== "salida" ||
      parentMovement.reference !== expectedParent.reference ||
      parentMovement.productId !== expectedParent.productId ||
      Number(parentMovement.quantity) !== Number(expectedParent.quantity)) {
    return { outcome: "mismatch", reason: "kit_parent_movement_identity_mismatch" };
  }
  if (!compositionSnapshot || compositionSnapshot.source !== "sale_time_snapshot" ||
      !Array.isArray(compositionSnapshot.components) || !compositionSnapshot.snapshotId) {
    return { outcome: "unknown", reason: "kit_sale_time_composition_snapshot_missing" };
  }
  const expected = compositionSnapshot.components;
  if (expected.some((item) => !item?.productId ||
      !Number.isFinite(Number(item.consumedQuantity)) || Number(item.consumedQuantity) < 0 ||
      (Number(item.consumedQuantity) > 0 && !item.componentMovementId) ||
      (Number(item.consumedQuantity) === 0 && item.componentMovementId != null))) {
    return { outcome: "unknown", reason: "kit_composition_snapshot_invalid" };
  }
  const expectedIds = expected.map((item) => item.productId);
  if (new Set(expectedIds).size !== expectedIds.length) {
    return { outcome: "mismatch", reason: "duplicate_component_in_snapshot" };
  }
  if (!Array.isArray(componentMovements)) {
    return { outcome: "unknown", reason: "kit_component_movement_payload_invalid" };
  }
  const actual = componentMovements;
  if (actual.some((movement) => movement?.reference !== "KIT-COMPONENTE-" + parentMovement.id)) {
    return { outcome: "mismatch", reason: "kit_component_parent_reference_mismatch" };
  }
  const positiveExpected = expected.filter((item) => Number(item.consumedQuantity) > 0);
  if (actual.length !== positiveExpected.length) {
    return { outcome: "mismatch", reason: "kit_component_count_mismatch",
      expectedComponentCount: positiveExpected.length, observedComponentCount: actual.length };
  }
  for (const item of positiveExpected) {
    const matches = actual.filter((movement) => movement.productId === item.productId);
    if (matches.length !== 1) {
      return { outcome: "mismatch", reason: "kit_component_product_missing_or_duplicated" };
    }
    const movement = matches[0];
    if (movement.type !== "salida" ||
        movement.id !== item.componentMovementId ||
        Number(movement.quantity) !== Number(item.consumedQuantity) || !movement.id) {
      return { outcome: "mismatch", reason: "kit_component_movement_identity_mismatch" };
    }
  }
  if (actual.some((movement) => !positiveExpected.some((item) => item.productId === movement.productId))) {
    return { outcome: "mismatch", reason: "unexpected_kit_component_movement" };
  }
  return { outcome: "verified", reason: "kit_parent_and_all_sale_time_components_verified",
    parentMovementId: parentMovement.id, componentMovementIds: actual.map((movement) => movement.id),
    snapshotId: compositionSnapshot.snapshotId };
}
