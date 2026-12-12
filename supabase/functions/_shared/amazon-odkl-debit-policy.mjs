// Pure policy for ODKL debit RPC outcomes.
// The legacy ledger has only debited/compensated states. This helper deliberately
// does not mutate that ledger; shortage belongs in the append-only attempt record.

export function classifyDebitResult({ rpcOk, action, sourceMovementId, sourceMovementType }) {
  if (!rpcOk) return { status: "manual_review", retryable: true, reason: "odkl_rpc_outcome_unknown" };
  if (action === "insufficient_source_stock") {
    return {
      status: "blocked_insufficient_stock",
      retryable: false,
      writeLegacyLedgerStatus: false,
      reason: "insufficient_source_stock",
    };
  }
  if (action === "debited" || action === "already_debited") {
    if (!sourceMovementId || sourceMovementType !== "salida") {
      return { status: "manual_review", retryable: false, reason: "debit_movement_not_confirmed" };
    }
    return { status: "debited", retryable: false, sourceMovementId };
  }
  if (action === "compensated" || action === "already_compensated") {
    return { status: "manual_review", retryable: false, reason: "unexpected_compensation_in_debit_response" };
  }
  return { status: "manual_review", retryable: false, reason: "unrecognized_odkl_debit_result" };
}

export function canReopenLegacyLedger({ status, sourceMovementId, compensationMovementId }) {
  if (status !== "compensated") return { ok: false, reason: "legacy_ledger_not_compensated" };
  if (!sourceMovementId) return { ok: false, reason: "prior_source_movement_evidence_missing" };
  if (!compensationMovementId) return { ok: false, reason: "prior_compensation_movement_evidence_missing" };
  return { ok: true };
}
