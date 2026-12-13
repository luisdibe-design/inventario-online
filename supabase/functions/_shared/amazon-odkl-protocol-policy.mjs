// Fail-closed selector for the ODKL legacy-v4 vs attempt-scoped protocol.
// This is a pure policy helper; it performs no database or network operations.

export function selectOdkTransferProtocol({ legacyLedger, attempt }) {
  if (legacyLedger && attempt) {
    return { protocol: "blocked", reason: "legacy_and_attempt_evidence_overlap" };
  }
  if (legacyLedger) {
    return {
      protocol: "legacy_read_only",
      reason: "existing_legacy_ledger_preserved",
      legacyStatus: legacyLedger.status ?? null,
    };
  }
  if (attempt) {
    if (!attempt.id || !Number.isInteger(attempt.attempt_no) || attempt.attempt_no < 1) {
      return { protocol: "blocked", reason: "attempt_identity_invalid" };
    }
    return { protocol: "attempt_scoped", attemptId: attempt.id, attemptNo: attempt.attempt_no };
  }
  return { protocol: "attempt_scoped_new", reason: "no_prior_transfer_evidence" };
}

export function authorizeOdkAttemptMutation({
  selectedProtocol,
  requestedProtocol,
  requestedAttemptId,
  storedAttemptId,
  operation,
}) {
  if (!["debit", "compensate"].includes(operation)) {
    return { ok: false, reason: "unsupported_attempt_operation" };
  }
  if (!["attempt_scoped", "attempt_scoped_new"].includes(selectedProtocol) ||
      requestedProtocol !== "attempt_scoped") {
    return { ok: false, reason: "attempt_protocol_not_selected" };
  }
  if (!requestedAttemptId || !storedAttemptId || requestedAttemptId !== storedAttemptId) {
    return { ok: false, reason: "attempt_identity_mismatch" };
  }
  return { ok: true, operation, attemptId: storedAttemptId };
}
