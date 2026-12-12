import test from "node:test";
import assert from "node:assert/strict";
import { classifyDebitResult, canReopenLegacyLedger } from "./amazon-odkl-debit-policy.mjs";

test("insufficient stock is blocked, never compensated, and does not project legacy status", () => {
  assert.deepEqual(classifyDebitResult({ rpcOk: true, action: "insufficient_source_stock" }), {
    status: "blocked_insufficient_stock",
    retryable: false,
    writeLegacyLedgerStatus: false,
    reason: "insufficient_source_stock",
  });
});

test("debit requires persisted salida movement evidence", () => {
  assert.equal(classifyDebitResult({ rpcOk: true, action: "debited" }).status, "manual_review");
  assert.equal(classifyDebitResult({
    rpcOk: true, action: "debited", sourceMovementId: "m1", sourceMovementType: "salida",
  }).status, "debited");
});

test("RPC uncertainty is manual review, not a fresh debit", () => {
  assert.equal(classifyDebitResult({ rpcOk: false, action: "timeout" }).status, "manual_review");
});

test("unexpected compensation result cannot be treated as debit success", () => {
  assert.equal(classifyDebitResult({ rpcOk: true, action: "compensated" }).status, "manual_review");
});

test("unknown actions fail closed", () => {
  assert.equal(classifyDebitResult({ rpcOk: true, action: "some_new_action" }).status, "manual_review");
});

test("legacy ledger reopens only with both prior movement references", () => {
  assert.equal(canReopenLegacyLedger({ status: "compensated", sourceMovementId: "s" }).ok, false);
  assert.equal(canReopenLegacyLedger({
    status: "compensated", sourceMovementId: "s", compensationMovementId: "c",
  }).ok, true);
});
