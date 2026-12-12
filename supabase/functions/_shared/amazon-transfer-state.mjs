// Pure transfer state-machine guard. No database or network access.
export const TRANSFER = Object.freeze({
  STARTED: "started",
  BLOCKED: "blocked_insufficient_stock",
  DEBITED: "debited",
  COMPENSATION_PENDING: "compensation_pending",
  COMPENSATED: "compensated",
  MANUAL: "manual_review",
});

const allowed = {
  [TRANSFER.STARTED]: new Set([TRANSFER.BLOCKED, TRANSFER.DEBITED, TRANSFER.MANUAL]),
  [TRANSFER.BLOCKED]: new Set(),
  [TRANSFER.DEBITED]: new Set([TRANSFER.COMPENSATION_PENDING]),
  [TRANSFER.COMPENSATION_PENDING]: new Set([TRANSFER.COMPENSATED, TRANSFER.MANUAL]),
  [TRANSFER.COMPENSATED]: new Set(),
  [TRANSFER.MANUAL]: new Set(),
};

export function canTransition(from, to, evidence = {}) {
  if (!allowed[from]?.has(to)) return { ok: false, reason: "transition_not_allowed" };
  if (to === TRANSFER.DEBITED && !evidence.sourceMovementId) {
    return { ok: false, reason: "source_movement_required" };
  }
  if (to === TRANSFER.COMPENSATED && !evidence.compensationMovementId) {
    return { ok: false, reason: "compensation_movement_required" };
  }
  if (to === TRANSFER.COMPENSATED && evidence.compensationMovementType !== "entrada") {
    return { ok: false, reason: "compensation_must_be_confirmed_entrada" };
  }
  if (to === TRANSFER.DEBITED && evidence.sourceMovementType !== "salida") {
    return { ok: false, reason: "source_debit_must_be_confirmed_salida" };
  }
  return { ok: true };
}

export function canStartNewAttempt(previous) {
  if (!previous) return { ok: true };
  if (previous.status === TRANSFER.BLOCKED) {
    return previous.stockChanged === true || previous.operatorApproved === true
      ? { ok: true }
      : { ok: false, reason: "waiting_for_stock_signal_or_operator" };
  }
  if (previous.status === TRANSFER.COMPENSATED) return { ok: true };
  if (previous.status === TRANSFER.DEBITED || previous.status === TRANSFER.COMPENSATION_PENDING) {
    return { ok: false, reason: "previous_attempt_may_have_uncompensated_debit" };
  }
  return { ok: false, reason: "previous_attempt_requires_manual_resolution" };
}
