// Compatibility gate for migrating from the legacy ODKL ledger to append-only attempts.
// A single order/SKU must never be mutated by both protocols.

export function chooseInterbaseProtocol({
  operation,
  legacyLedgerExists,
  attemptExists,
  attemptId,
}) {
  if (!["check", "status", "debit", "compensate"].includes(operation)) {
    return { protocol: "blocked", reason: "unsupported_operation" };
  }

  if (legacyLedgerExists === true && attemptExists === true) {
    return { protocol: "blocked", reason: "legacy_and_attempt_records_overlap" };
  }

  if (attemptExists === true) {
    if (!attemptId) {
      return { protocol: "blocked", reason: "attempt_id_required_for_attempt_protocol" };
    }
    if (operation === "debit" || operation === "compensate") {
      return { protocol: "attempt", attemptId };
    }
    return { protocol: "attempt_read", attemptId };
  }

  if (legacyLedgerExists === true) {
    if (operation === "debit" || operation === "compensate") {
      return {
        protocol: "blocked",
        reason: "legacy_mutation_requires_explicit_legacy_compatibility_path",
      };
    }
    return { protocol: "legacy_read" };
  }

  if (operation === "debit" || operation === "compensate") {
    if (!attemptId) {
      return { protocol: "blocked", reason: "attempt_id_required_for_new_mutation" };
    }
    return { protocol: "attempt", attemptId };
  }

  return { protocol: "no_record" };
}

export function validateAttemptMutation({ operation, attemptId, sourceMovementId }) {
  if (!["debit", "compensate"].includes(operation)) {
    return { ok: false, reason: "not_an_attempt_mutation" };
  }
  if (!attemptId) return { ok: false, reason: "attempt_id_required" };
  if (operation === "compensate" && !sourceMovementId) {
    return { ok: false, reason: "exact_source_movement_id_required_for_compensation" };
  }
  return { ok: true, attemptId, ...(operation === "compensate" ? { expectedSourceMovementId: sourceMovementId } : {}) };
}
