import test from "node:test";
import assert from "node:assert/strict";
import { classifyAmazonKitReconciliation } from "./amazon-kit-reconciliation.mjs";

const parent = { id: "parent-1", type: "salida", productId: "kit-product", quantity: 3, reference: "AMZ-order-ITEM-1" };
const expectedParent = { movementId: "parent-1", productId: "kit-product", quantity: 3, reference: "AMZ-order-ITEM-1" };
const snapshot = { source: "sale_time_snapshot", snapshotId: "snap-1", components: [
  { productId: "component-A", consumedQuantity: 4, componentMovementId: "c-a" }, { productId: "component-B", consumedQuantity: 2, componentMovementId: "c-b" },
] };
const movements = [
  { id: "c-a", type: "salida", productId: "component-A", quantity: 4, reference: "KIT-COMPONENTE-parent-1" },
  { id: "c-b", type: "salida", productId: "component-B", quantity: 2, reference: "KIT-COMPONENTE-parent-1" },
];
function classify(overrides = {}) {
  return classifyAmazonKitReconciliation({ readComplete: true, parentMovement: parent,
    expectedParent, compositionSnapshot: snapshot, componentMovements: movements, ...overrides });
}

test("verifies parent and all sale-time components", () => {
  assert.equal(classify().outcome, "verified");
  assert.deepEqual(classify().componentMovementIds, ["c-a", "c-b"]);
});
test("incomplete REST enumeration is unknown", () => assert.equal(classify({ readComplete: false }).outcome, "unknown"));
test("current recipe is not historical proof", () => assert.equal(classify({ compositionSnapshot: {
  source: "current_recipe", snapshotId: "now", components: snapshot.components } }).outcome, "unknown"));
test("missing snapshot is unknown", () => assert.equal(classify({ compositionSnapshot: null }).reason, "kit_sale_time_composition_snapshot_missing"));
test("parent identity must match exact Amazon line", () => assert.equal(classify({
  parentMovement: { ...parent, reference: "other" } }).outcome, "mismatch"));
test("missing component is mismatch", () => assert.equal(classify({ componentMovements: [movements[0]] }).outcome, "mismatch"));
test("duplicate component movement is mismatch", () => assert.equal(classify({
  componentMovements: [...movements, { ...movements[0], id: "duplicate" }] }).outcome, "mismatch"));
test("wrong component product or quantity is mismatch", () => {
  assert.equal(classify({ componentMovements: [{ ...movements[0], productId: "wrong" }, movements[1]] }).outcome, "mismatch");
  assert.equal(classify({ componentMovements: [{ ...movements[0], quantity: 5 }, movements[1]] }).outcome, "mismatch");
});
test("same-SKU kit lines remain isolated by parent movement UUID", () => {
  const p = { ...parent, id: "parent-2", reference: "AMZ-order-ITEM-2" };
  const e = { ...expectedParent, movementId: "parent-2", reference: "AMZ-order-ITEM-2" };
  const m = movements.map((x) => ({ ...x, id: x.id + "-2", reference: "KIT-COMPONENTE-parent-2" }));
  const result = classifyAmazonKitReconciliation({ readComplete: true, parentMovement: p,
    expectedParent: e, compositionSnapshot: { ...snapshot, snapshotId: "snap-2" }, componentMovements: m });
  assert.equal(result.outcome, "verified");
  assert.equal(result.parentMovementId, "parent-2");
});
test("zero consumption requires explicit sale-time snapshot", () => assert.equal(classify({
  compositionSnapshot: { source: "sale_time_snapshot", snapshotId: "zero-1",
    components: [{ productId: "component-A", consumedQuantity: 0, componentMovementId: null }] }, componentMovements: [],
}).outcome, "verified"));
test("invalid and duplicate snapshot components fail closed", () => {
  assert.equal(classify({ compositionSnapshot: { ...snapshot, components: [
    { productId: "x", consumedQuantity: -1 }] } }).outcome, "unknown");
  assert.equal(classify({ compositionSnapshot: { ...snapshot, components: [
    { productId: "x", consumedQuantity: 1 }, { productId: "x", consumedQuantity: 2 }] } }).outcome, "mismatch");
});

test("component movement UUID must match the immutable snapshot", () => {
  assert.equal(classify({ compositionSnapshot: { ...snapshot, components: [
    { productId: "component-A", consumedQuantity: 4, componentMovementId: "other-id" },
    { productId: "component-B", consumedQuantity: 2, componentMovementId: "c-b" },
  ] } }).outcome, "mismatch");
});
test("positive component consumption without a captured movement UUID is unknown", () => {
  assert.equal(classify({ compositionSnapshot: { ...snapshot, components: [
    { productId: "component-A", consumedQuantity: 4, componentMovementId: null },
    { productId: "component-B", consumedQuantity: 2, componentMovementId: "c-b" },
  ] } }).outcome, "unknown");
});
