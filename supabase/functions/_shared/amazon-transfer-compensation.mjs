// Pure guard for the current Amazon event processor catch path.
// This is a testable interim policy, not a replacement for persisted saga state.

export function planInterbaseRollback({ completedTransfers = [], bikebeatOutcome }) {
  if (bikebeatOutcome !== "definitive_rollback") {
    return {
      action: "manual_review",
      reason: "bikebeat_commit_outcome_not_proven_rollback",
      compensate: [],
      preserve: completedTransfers.map((x) => x.sku),
    };
  }

  const compensate = [];
  const preserve = [];
  for (const transfer of completedTransfers) {
    if (transfer.debitCreatedThisRun === true) {
      compensate.push(transfer);
    } else {
      preserve.push(transfer.sku);
    }
  }

  return {
    action: "compensate_new_debits_only",
    compensate,
    preserve,
  };
}

export function assertDebitOwnership(transfer) {
  if (!transfer || typeof transfer.sku !== "string" || !transfer.sku.trim()) {
    return { ok: false, reason: "transfer_identity_missing" };
  }
  if (transfer.debitCreatedThisRun !== true && transfer.alreadyDebited !== true) {
    return { ok: false, reason: "debit_ownership_unknown" };
  }
  if (transfer.debitCreatedThisRun === true && transfer.alreadyDebited === true) {
    return { ok: false, reason: "conflicting_debit_ownership" };
  }
  return { ok: true };
}
