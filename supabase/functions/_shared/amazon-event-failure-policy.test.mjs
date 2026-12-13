import test from "node:test";
import assert from "node:assert/strict";
import { classifyAmbiguousSagaFailure } from "./amazon-event-failure-policy.mjs";

test("ambiguous failure never permits compensation", () => {
  const result = classifyAmbiguousSagaFailure({
    transfers: [{ sku: "SKU-A", quantity: 2, alreadyDebited: false }],
    detail: "BIKEBEAT response timeout",
  });
  assert.equal(result.action, "manual_review");
  assert.equal(result.reconciliationRequired, true);
  assert.equal(result.compensationPermitted, false);
  assert.equal(result.odklInventoryMayBeModified, true);
  assert.equal(result.possibleOdklEffects[0].debitState, "created_or_outcome_unknown");
});

test("preexisting debit is identified but never claimed by current invocation", () => {
  const result = classifyAmbiguousSagaFailure({
    transfers: [{ sku: "SKU-B", quantity: 1, alreadyDebited: true }],
  });
  assert.equal(result.possibleOdklEffects[0].debitState, "preexisting_debit");
  assert.equal(result.compensationPermitted, false);
});

test("no transfer means no possible ODKL effect", () => {
  const result = classifyAmbiguousSagaFailure({ transfers: [] });
  assert.equal(result.odklInventoryMayBeModified, false);
  assert.deepEqual(result.possibleOdklEffects, []);
});
