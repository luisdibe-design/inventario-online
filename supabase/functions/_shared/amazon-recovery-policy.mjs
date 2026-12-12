// Pure policy helper for Amazon order recovery. Not wired into production yet.
export const RETRY = Object.freeze({
  SUCCESS: "success",
  BUSINESS_BLOCKED: "business_blocked",
  TECHNICAL_RETRY: "technical_retry",
  UNKNOWN: "unknown",
});

const SUCCESS_ACTIONS = new Set(["deducted", "already_recorded", "cancelled_processed"]);
const BUSINESS_ACTIONS = new Set(["insufficient_stock", "manual_review", "excluded_or_review"]);

export function classifyRecoveryResult({ httpStatus, body }) {
  const payload = body && typeof body === "object" ? body : {};
  const inventory = payload.inventory_result && typeof payload.inventory_result === "object"
    ? payload.inventory_result : {};
  const action = String(inventory.action ?? payload.action ?? "").toLowerCase();

  if (httpStatus === 429 || httpStatus >= 500 || payload.retryable === true) {
    return { kind: RETRY.TECHNICAL_RETRY, reason: "transient_transport_or_server_error" };
  }
  if (httpStatus < 200 || httpStatus >= 300) {
    return { kind: RETRY.TECHNICAL_RETRY, reason: "http_failure" };
  }

  const transferResults = Array.isArray(payload.interbase_results) ? payload.interbase_results : [];
  const unsafeTransfer = transferResults.some((x) =>
    x?.action === "manual_review" || x?.ok === false ||
    (x?.result && (x.result.ok === false || x.result.action === "manual_review"))
  );

  if (SUCCESS_ACTIONS.has(action) && payload.needs_review !== true && !unsafeTransfer) {
    return { kind: RETRY.SUCCESS, reason: action };
  }
  if (BUSINESS_ACTIONS.has(action) || payload.needs_review === true || unsafeTransfer) {
    return { kind: RETRY.BUSINESS_BLOCKED, reason: action || "transfer_requires_review" };
  }
  return { kind: RETRY.UNKNOWN, reason: "unrecognized_processor_response" };
}

export function nextTechnicalRetryAt({ now = Date.now(), attemptCount = 0 }) {
  const attempt = Math.max(0, Number.isFinite(Number(attemptCount)) ? Number(attemptCount) : 0);
  const delayMs = Math.min(6 * 60 * 60 * 1000, 15 * 60 * 1000 * (2 ** Math.min(attempt, 5)));
  return new Date(now + delayMs).toISOString();
}
