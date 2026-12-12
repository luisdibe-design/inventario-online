import test from "node:test";
import assert from "node:assert/strict";
import {
  chooseInterbaseProtocol,
  validateAttemptMutation,
} from "./amazon-odkl-protocol-compatibility.mjs";

test("legacy rows remain readable through the compatibility path", () => {
  assert.deepEqual(chooseInterbaseProtocol({
    operation: "status", legacyLedgerExists: true, attemptExists: false,
  }), { protocol: "legacy_read" });
});

test("legacy and attempt rows for the same order/SKU block all processing", () => {
  assert.equal(chooseInterbaseProtocol({
    operation: "status", legacyLedgerExists: true, attemptExists: true,
    attemptId: "attempt-1",
  }).protocol, "blocked");
});

test("attempt mutations require an attempt UUID", () => {
  assert.deepEqual(chooseInterbaseProtocol({
    operation: "debit", legacyLedgerExists: false, attemptExists: false,
  }), { protocol: "blocked", reason: "attempt_id_required_for_new_mutation" });
});

test("attempt protocol requires exact attempt identity", () => {
  assert.deepEqual(chooseInterbaseProtocol({
    operation: "debit", legacyLedgerExists: false, attemptExists: true,
    attemptId: "attempt-1",
  }), { protocol: "attempt", attemptId: "attempt-1" });
});

test("legacy rows cannot be silently mutated by the new protocol", () => {
  assert.equal(chooseInterbaseProtocol({
    operation: "debit", legacyLedgerExists: true, attemptExists: false,
    attemptId: "attempt-1",
  }).protocol, "blocked");
});

test("compensation requires exact source movement identity", () => {
  assert.deepEqual(validateAttemptMutation({
    operation: "compensate", attemptId: "attempt-1",
  }), { ok: false, reason: "exact_source_movement_id_required_for_compensation" });
  assert.deepEqual(validateAttemptMutation({
    operation: "compensate", attemptId: "attempt-1", sourceMovementId: "out-1",
  }), { ok: true, attemptId: "attempt-1", expectedSourceMovementId: "out-1" });
});

test("unsupported operations fail closed", () => {
  assert.equal(chooseInterbaseProtocol({
    operation: "reset", legacyLedgerExists: false, attemptExists: false,
  }).protocol, "blocked");
});
