import test from "node:test";
import assert from "node:assert/strict";
import { planInterbaseRollback, assertDebitOwnership } from "./amazon-transfer-compensation.mjs";

test("rollback compensates only a debit created by this invocation", () => {
  const plan = planInterbaseRollback({
    bikebeatOutcome: "definitive_rollback",
    completedTransfers: [
      { sku: "SKU-NEW", debitCreatedThisRun: true },
      { sku: "SKU-OLD", alreadyDebited: true, debitCreatedThisRun: false },
    ],
  });
  assert.deepEqual(plan.compensate.map((x) => x.sku), ["SKU-NEW"]);
  assert.deepEqual(plan.preserve, ["SKU-OLD"]);
});

test("ambiguous BIKEBEAT outcome never triggers compensation", () => {
  const plan = planInterbaseRollback({
    bikebeatOutcome: "unknown",
    completedTransfers: [{ sku: "SKU-1", debitCreatedThisRun: true }],
  });
  assert.equal(plan.action, "manual_review");
  assert.deepEqual(plan.compensate, []);
});

test("successful BIKEBEAT commit never triggers rollback compensation", () => {
  const plan = planInterbaseRollback({
    bikebeatOutcome: "committed",
    completedTransfers: [{ sku: "SKU-1", debitCreatedThisRun: true }],
  });
  assert.deepEqual(plan.compensate, []);
});

test("debit ownership must be explicit", () => {
  assert.equal(assertDebitOwnership({ sku: "SKU-1" }).ok, false);
  assert.equal(assertDebitOwnership({ sku: "SKU-1", debitCreatedThisRun: true }).ok, true);
  assert.equal(assertDebitOwnership({ sku: "SKU-1", alreadyDebited: true, debitCreatedThisRun: false }).ok, true);
});

test("conflicting ownership flags are rejected", () => {
  assert.deepEqual(
    assertDebitOwnership({ sku: "SKU-1", alreadyDebited: true, debitCreatedThisRun: true }),
    { ok: false, reason: "conflicting_debit_ownership" },
  );
});

test("invalid transfer identity is rejected", () => {
  assert.deepEqual(assertDebitOwnership({ sku: " " }), {
    ok: false,
    reason: "transfer_identity_missing",
  });
});
