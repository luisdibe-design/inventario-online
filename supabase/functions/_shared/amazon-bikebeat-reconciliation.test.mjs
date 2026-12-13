import test from "node:test";
import assert from "node:assert/strict";
import {
  classifyBikebeatTransferOutcome,
  canCompensateOdkTransfer,
} from "./amazon-bikebeat-reconciliation.mjs";

const inbound = {
  id: "in-1", type: "entrada", sku: "SKU-A", quantity: 2,
  reference: "INTERBASE-IN-AMZ-701-1234567-1234567-SKU-A",
};
const sale = {
  sku: "SKU-A", quantity: 2, status: "recorded", movementId: "sale-1",
  expectedReference: "AMZ-701-1234567-1234567-ITEM-1",
  movement: {
    id: "sale-1", type: "salida", sku: "SKU-A", quantity: 2,
    reference: "AMZ-701-1234567-1234567-ITEM-1",
  },
};

test("committed requires exact inbound and every eligible sale movement", () => {
  const result = classifyBikebeatTransferOutcome({
    readComplete: true, expectedInbound: inbound,
    inboundMatches: [inbound], eligibleSaleItems: [sale], expectedEligibleSaleItemCount: 1,
  });
  assert.equal(result.outcome, "committed");
  assert.deepEqual(result.verifiedSaleMovementIds, ["sale-1"]);
});

test("no local movements after complete reads proves transaction rollback", () => {
  const result = classifyBikebeatTransferOutcome({
    readComplete: true, expectedInbound: inbound, inboundMatches: [],
    eligibleSaleItems: [{ sku: "SKU-A", quantity: 2, status: "pending",
      movementId: null, movement: null }], expectedEligibleSaleItemCount: 1,
  });
  assert.equal(result.outcome, "definitive_rollback");
});

test("incomplete reads never prove rollback", () => {
  assert.equal(classifyBikebeatTransferOutcome({
    readComplete: false, expectedInbound: inbound,
  }).outcome, "unknown");
});

test("inbound without sale evidence is unknown, not rollback", () => {
  const result = classifyBikebeatTransferOutcome({
    readComplete: true, expectedInbound: inbound, inboundMatches: [inbound],
    eligibleSaleItems: [ { ...sale, movement: null } ], expectedEligibleSaleItemCount: 1,
  });
  assert.equal(result.outcome, "unknown");
});

test("duplicate inbound evidence is unknown", () => {
  const result = classifyBikebeatTransferOutcome({
    readComplete: true, expectedInbound: inbound,
    inboundMatches: [inbound, { ...inbound, id: "in-2" }],
    eligibleSaleItems: [sale], expectedEligibleSaleItemCount: 1,
  });
  assert.equal(result.outcome, "unknown");
});

test("wrong SKU, quantity, or reference never counts as committed", () => {
  const result = classifyBikebeatTransferOutcome({
    readComplete: true, expectedInbound: inbound,
    inboundMatches: [{ ...inbound, quantity: 3 }],
    eligibleSaleItems: [sale], expectedEligibleSaleItemCount: 1,
  });
  assert.equal(result.outcome, "unknown");
});

test("every eligible item must have its exact linked sale movement", () => {
  const result = classifyBikebeatTransferOutcome({
    readComplete: true, expectedInbound: inbound,
    inboundMatches: [inbound],
    eligibleSaleItems: [sale, { ...sale, movementId: null, movement: null }],
    expectedEligibleSaleItemCount: 2,
  });
  assert.equal(result.outcome, "unknown");
});

test("compensation requires proven rollback and debit ownership", () => {
  assert.deepEqual(canCompensateOdkTransfer({
    bikebeatOutcome: "definitive_rollback", debitCreatedThisAttempt: true,
    attemptId: "attempt-1", sourceMovementId: "odkl-out-1",
  }), {
    ok: true, attemptId: "attempt-1", expectedSourceMovementId: "odkl-out-1",
  });
});

test("unknown BIKEBEAT outcome blocks compensation", () => {
  assert.equal(canCompensateOdkTransfer({
    bikebeatOutcome: "unknown", debitCreatedThisAttempt: true,
    attemptId: "attempt-1", sourceMovementId: "odkl-out-1",
  }).ok, false);
});

test("previously existing ODKL debit cannot be compensated by this attempt", () => {
  assert.equal(canCompensateOdkTransfer({
    bikebeatOutcome: "definitive_rollback", debitCreatedThisAttempt: false,
    attemptId: "attempt-1", sourceMovementId: "odkl-out-1",
  }).ok, false);
});


test("incomplete eligible item enumeration never proves rollback", () => {
  const result = classifyBikebeatTransferOutcome({
    readComplete: true, expectedInbound: inbound, inboundMatches: [],
    eligibleSaleItems: [{ sku: "SKU-A", quantity: 2, status: "pending",
      movementId: null, movement: null }],
    expectedEligibleSaleItemCount: 2,
  });
  assert.equal(result.outcome, "unknown");
  assert.equal(result.reason, "eligible_sale_item_set_incomplete");
});

test("product identity mismatch never counts as committed", () => {
  const result = classifyBikebeatTransferOutcome({
    readComplete: true,
    expectedInbound: { ...inbound, productId: "product-A" },
    inboundMatches: [{ ...inbound, productId: "product-B" }],
    eligibleSaleItems: [{ ...sale, productId: "product-A",
      movement: { ...sale.movement, productId: "product-B" } }],
    expectedEligibleSaleItemCount: 1,
  });
  assert.equal(result.outcome, "unknown");
});


test("multiple same-SKU order lines require each distinct item reference and movement", () => {
  const second = {
    ...sale,
    movementId: "sale-2",
    expectedReference: "AMZ-701-1234567-1234567-ITEM-2",
    movement: {
      id: "sale-2", type: "salida", sku: "SKU-A", quantity: 1,
      reference: "AMZ-701-1234567-1234567-ITEM-2",
    },
    quantity: 1,
  };
  const result = classifyBikebeatTransferOutcome({
    readComplete: true,
    expectedInbound: { ...inbound, quantity: 3 },
    inboundMatches: [{ ...inbound, quantity: 3 }],
    eligibleSaleItems: [sale, second],
    expectedEligibleSaleItemCount: 2,
  });
  assert.equal(result.outcome, "committed");
  assert.deepEqual(result.verifiedSaleMovementIds, ["sale-1", "sale-2"]);
});

test("same-SKU order lines with duplicated movement linkage are not complete evidence", () => {
  const duplicateLink = {
    ...sale,
    expectedReference: "AMZ-701-1234567-1234567-ITEM-2",
  };
  const result = classifyBikebeatTransferOutcome({
    readComplete: true,
    expectedInbound: { ...inbound, quantity: 4 },
    inboundMatches: [{ ...inbound, quantity: 4 }],
    eligibleSaleItems: [sale, duplicateLink],
    expectedEligibleSaleItemCount: 2,
  });
  assert.equal(result.outcome, "unknown");
});
