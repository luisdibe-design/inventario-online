// Pure, fail-closed classifier for read-only BIKEBEAT movement reconciliation.
// It does not call Supabase/Amazon and must run before any retry or compensation.

export function classifyBikebeatTransferOutcome({
  readComplete,
  expectedInbound,
  inboundMatches = [],
  eligibleSaleItems = [],
  expectedEligibleSaleItemCount,
}) {
  if (readComplete !== true) {
    return { outcome: "unknown", reason: "reconciliation_read_incomplete" };
  }
  if (!expectedInbound || !expectedInbound.sku ||
      !Number.isFinite(Number(expectedInbound.quantity)) ||
      Number(expectedInbound.quantity) <= 0) {
    return { outcome: "unknown", reason: "expected_inbound_identity_invalid" };
  }

  const inboundCount = inboundMatches.length;
  const exactInbound = inboundMatches.filter((m) =>
    m?.type === "entrada" &&
    m?.sku === expectedInbound.sku &&
    Number(m?.quantity) === Number(expectedInbound.quantity) &&
    (!expectedInbound.productId || m?.productId === expectedInbound.productId) &&
    m?.reference === expectedInbound.reference
  );

  const saleCount = eligibleSaleItems.length;
  if (!Number.isInteger(expectedEligibleSaleItemCount) ||
      expectedEligibleSaleItemCount < 1 ||
      saleCount !== expectedEligibleSaleItemCount) {
    return {
      outcome: "unknown",
      reason: "eligible_sale_item_set_incomplete",
      expectedEligibleSaleItemCount,
      observedEligibleSaleItemCount: saleCount,
    };
  }
  const verifiedSales = eligibleSaleItems.filter((item) =>
    item?.status === "recorded" &&
    item?.movementId &&
    item?.movement?.id === item.movementId &&
    item?.movement?.type === "salida" &&
    item?.movement?.sku === item.sku &&
    (!item.productId || item?.movement?.productId === item.productId) &&
    Number(item?.movement?.quantity) === Number(item.quantity) &&
    item?.movement?.reference === item.expectedReference
  );

  if (inboundCount === 1 && exactInbound.length === 1 &&
      saleCount > 0 && verifiedSales.length === saleCount) {
    return {
      outcome: "committed",
      reason: "inbound_and_all_eligible_sales_verified",
      inboundMovementId: exactInbound[0].id,
      verifiedSaleMovementIds: verifiedSales.map((x) => x.movementId),
    };
  }

  // The local BIKEBEAT operation is one transaction. A definitive rollback
  // is only inferred when every exact-reference read completed and no local
  // transfer-in or eligible sale movement exists at all.
  if (inboundCount === 0 && saleCount > 0 &&
      eligibleSaleItems.every((item) => !item.movementId && !item.movement)) {
    return {
      outcome: "definitive_rollback",
      reason: "no_transfer_in_or_eligible_sale_movements_exist",
    };
  }

  return {
    outcome: "unknown",
    reason: inboundCount > 1
      ? "duplicate_transfer_in_movements"
      : inboundCount === 1 && exactInbound.length === 0
        ? "transfer_in_evidence_mismatch"
        : verifiedSales.length !== saleCount
          ? "eligible_sale_evidence_incomplete_or_mismatched"
          : "mixed_or_unexpected_movement_evidence",
    inboundCount,
    exactInboundCount: exactInbound.length,
    eligibleSaleCount: saleCount,
    verifiedSaleCount: verifiedSales.length,
  };
}

export function canCompensateOdkTransfer({
  bikebeatOutcome,
  debitCreatedThisAttempt,
  attemptId,
  sourceMovementId,
}) {
  if (bikebeatOutcome !== "definitive_rollback") {
    return { ok: false, reason: "bikebeat_rollback_not_proven" };
  }
  if (debitCreatedThisAttempt !== true) {
    return { ok: false, reason: "odkl_debit_not_owned_by_this_attempt" };
  }
  if (!attemptId || !sourceMovementId) {
    return { ok: false, reason: "attempt_or_source_movement_evidence_missing" };
  }
  return { ok: true, attemptId, expectedSourceMovementId: sourceMovementId };
}
