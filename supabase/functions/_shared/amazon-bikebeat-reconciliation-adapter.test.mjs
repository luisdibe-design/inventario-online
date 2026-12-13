import test from "node:test";
import assert from "node:assert/strict";
import { reconcileBikebeatTransferEvidence } from "./amazon-bikebeat-reconciliation-adapter.mjs";

const expectedInbound = { sku: "SKU-A", quantity: 2, reference: "IN-ORDER-1" };
const inbound = { id: "in-1", type: "entrada", sku: "SKU-A", quantity: 2, reference: "IN-ORDER-1" };
const sales = [{
  sku: "SKU-A", quantity: 2, status: "recorded", movementId: "out-1",
  expectedReference: "AMZ-ORDER-1-ITEM-1",
  movement: { id: "out-1", type: "salida", sku: "SKU-A", quantity: 2, reference: "AMZ-ORDER-1-ITEM-1" },
}];

test("adapter returns committed only after both readers confirm complete", async () => {
  const result = await reconcileBikebeatTransferEvidence({
    expectedInbound, expectedEligibleSaleItemCount: 1,
    readInbound: async () => ({ rows: [inbound], complete: true }),
    readEligibleSaleItems: async () => ({ rows: sales, complete: true }),
  });
  assert.equal(result.outcome, "committed");
});

test("one incomplete reader makes result unknown", async () => {
  const result = await reconcileBikebeatTransferEvidence({
    expectedInbound, expectedEligibleSaleItemCount: 1,
    readInbound: async () => ({ rows: [], complete: true }),
    readEligibleSaleItems: async () => ({ rows: [], complete: false }),
  });
  assert.equal(result.outcome, "unknown");
  assert.equal(result.reason, "reconciliation_read_incomplete");
});

test("reader exception never implies rollback", async () => {
  const result = await reconcileBikebeatTransferEvidence({
    expectedInbound, expectedEligibleSaleItemCount: 1,
    readInbound: async () => { throw new Error("timeout"); },
    readEligibleSaleItems: async () => ({ rows: [], complete: true }),
  });
  assert.equal(result.outcome, "unknown");
  assert.equal(result.reason, "reconciliation_reader_failed");
});

test("missing reader cannot authorize any conclusion", async () => {
  const result = await reconcileBikebeatTransferEvidence({
    expectedInbound, expectedEligibleSaleItemCount: 1,
    readInbound: async () => ({ rows: [], complete: true }),
  });
  assert.equal(result.outcome, "unknown");
  assert.equal(result.reason, "reconciliation_reader_missing");
});

test("eligible-item count mismatch stays unknown even with complete pages", async () => {
  const result = await reconcileBikebeatTransferEvidence({
    expectedInbound, expectedEligibleSaleItemCount: 2,
    readInbound: async () => ({ rows: [], complete: true }),
    readEligibleSaleItems: async () => ({ rows: sales, complete: true }),
  });
  assert.equal(result.outcome, "unknown");
  assert.equal(result.reason, "eligible_sale_item_set_incomplete");
});
