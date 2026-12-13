// Conservative policy for ambiguous cross-project Amazon saga failures.
// No compensation is permitted here: a caller must first prove BIKEBEAT rollback
// with the read-only reconciliation adapter and prove debit ownership.
export function classifyAmbiguousSagaFailure({ transfers = [], detail }) {
  return {
    action: "manual_review",
    reason: "interbase_saga_outcome_unknown",
    retryable: false,
    reconciliationRequired: true,
    compensationPermitted: false,
    odklInventoryMayBeModified: transfers.length > 0,
    possibleOdklEffects: transfers.map((transfer) => ({
      sku: transfer.sku,
      quantity: transfer.quantity,
      debitState: transfer.alreadyDebited === true
        ? "preexisting_debit"
        : "created_or_outcome_unknown",
      compensation: "not_attempted_pending_bikebeat_reconciliation",
    })),
    detail: String(detail ?? "unknown_error").slice(0, 700),
  };
}
