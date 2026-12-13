import test from "node:test";
import assert from "node:assert/strict";
import {
  selectOdkTransferProtocol,
  authorizeOdkAttemptMutation,
} from "./amazon-odkl-protocol-policy.mjs";

test("legacy evidence selects read-only legacy protocol", () => {
  assert.deepEqual(selectOdkTransferProtocol({
    legacyLedger: { status: "debited" }, attempt: null,
  }), { protocol: "legacy_read_only", reason: "existing_legacy_ledger_preserved", legacyStatus: "debited" });
});

test("overlapping legacy and attempt evidence blocks all automatic mutation", () => {
  assert.equal(selectOdkTransferProtocol({
    legacyLedger: { status: "debited" }, attempt: { id: "a-1", attempt_no: 1 },
  }).protocol, "blocked");
});

test("attempt evidence selects only its immutable identity", () => {
  assert.deepEqual(selectOdkTransferProtocol({
    legacyLedger: null, attempt: { id: "a-2", attempt_no: 2 },
  }), { protocol: "attempt_scoped", attemptId: "a-2", attemptNo: 2 });
});

test("new line selects attempt-scoped protocol, never legacy mutation", () => {
  assert.equal(selectOdkTransferProtocol({ legacyLedger: null, attempt: null }).protocol, "attempt_scoped_new");
});

test("attempt mutation requires the exact stored attempt id", () => {
  assert.deepEqual(authorizeOdkAttemptMutation({
    selectedProtocol: "attempt_scoped", requestedProtocol: "attempt_scoped",
    requestedAttemptId: "a-2", storedAttemptId: "a-2", operation: "compensate",
  }), { ok: true, operation: "compensate", attemptId: "a-2" });
});

test("attempt mutation rejects a different attempt id", () => {
  assert.equal(authorizeOdkAttemptMutation({
    selectedProtocol: "attempt_scoped", requestedProtocol: "attempt_scoped",
    requestedAttemptId: "a-old", storedAttemptId: "a-new", operation: "debit",
  }).ok, false);
});

test("legacy-selected line cannot call attempt-scoped mutations", () => {
  assert.equal(authorizeOdkAttemptMutation({
    selectedProtocol: "legacy_read_only", requestedProtocol: "attempt_scoped",
    requestedAttemptId: "a-1", storedAttemptId: "a-1", operation: "debit",
  }).ok, false);
});

test("attempt protocol cannot call legacy mutation", () => {
  assert.equal(authorizeOdkAttemptMutation({
    selectedProtocol: "attempt_scoped", requestedProtocol: "legacy_v4",
    requestedAttemptId: "a-1", storedAttemptId: "a-1", operation: "debit",
  }).ok, false);
});

test("unsupported operations are rejected", () => {
  assert.equal(authorizeOdkAttemptMutation({
    selectedProtocol: "attempt_scoped", requestedProtocol: "attempt_scoped",
    requestedAttemptId: "a-1", storedAttemptId: "a-1", operation: "status",
  }).ok, false);
});
