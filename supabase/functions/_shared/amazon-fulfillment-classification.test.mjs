import test from "node:test";
import assert from "node:assert/strict";
import { classifyAmazonFulfillment } from "./amazon-fulfillment-classification.mjs";

const line = (program = "self_ship") => ({
  productId: "product-1",
  rows: [{ product_id: "product-1", fulfillment_program: program }],
});
const merchant = { fulfillment: { fulfilledBy: "MERCHANT" }, programs: [] };

test("classifies explicit Easy Ship program before merchant fulfillment", () => {
  assert.equal(classifyAmazonFulfillment({
    order: { ...merchant, programs: ["AMAZON_EASY_SHIP"] },
    lineMappings: [line("easy_ship")],
  }).program, "easy_ship");
});

test("classifies Easy Ship by fulfillment order identifier", () => {
  assert.equal(classifyAmazonFulfillment({
    order: { ...merchant, fulfillmentOrders: [{ fulfillmentOrderId: "FO-1" }] },
    lineMappings: [line("easy_ship")],
  }).program, "easy_ship");
});

test("classifies Seller Flex only with explicit program or complete line mappings", () => {
  assert.equal(classifyAmazonFulfillment({
    order: merchant, lineMappings: [line("seller_flex")],
  }).program, "seller_flex");
  assert.equal(classifyAmazonFulfillment({
    order: { ...merchant, programs: ["SELLER_FLEX"] }, lineMappings: [line("self_ship")],
  }).program, "seller_flex");
});

test("classifies Self Ship only with MERCHANT and explicit self_ship mapping on every line", () => {
  const result = classifyAmazonFulfillment({ order: merchant, lineMappings: [line(), line("any")] });
  assert.deepEqual(result, {
    program: "self_ship",
    eligible: true,
    reason: "merchant_fulfilled_with_explicit_self_ship_mapping",
  });
});

test("does not infer Self Ship from MERCHANT without explicit mapping", () => {
  assert.equal(classifyAmazonFulfillment({
    order: merchant, lineMappings: [line("easy_ship")],
  }).reason, "self_ship_mapping_not_confirmed_for_every_line");
});

test("keeps current SANSOLCRCL order unknown due Easy Ship mapping conflict", () => {
  const result = classifyAmazonFulfillment({
    order: merchant,
    lineMappings: [line("easy_ship")],
  });
  assert.equal(result.program, "unknown");
  assert.equal(result.eligible, false);
  assert.equal(result.reason, "self_ship_mapping_not_confirmed_for_every_line");
});

test("does not allow an unmapped line in a multi-item Self Ship order", () => {
  assert.equal(classifyAmazonFulfillment({
    order: merchant, lineMappings: [line(), { productId: null, rows: [] }],
  }).eligible, false);
});

test("does not classify DELIVERY_BY_AMAZON as Self Ship", () => {
  assert.equal(classifyAmazonFulfillment({
    order: { ...merchant, programs: ["DELIVERY_BY_AMAZON"] },
    lineMappings: [line()],
  }).reason, "delivery_by_amazon_not_in_enabled_scope");
});

test("does not classify Amazon-fulfilled orders as Self Ship", () => {
  assert.equal(classifyAmazonFulfillment({
    order: { fulfillment: { fulfilledBy: "AMAZON" }, programs: [] },
    lineMappings: [line("seller_flex")],
  }).reason, "fulfilled_by_not_merchant");
});

test("rejects mixed fulfillment mappings instead of guessing Seller Flex", () => {
  const mixed = { productId: "product-1", rows: [
    { fulfillment_program: "seller_flex" },
    { fulfillment_program: "easy_ship" },
  ] };
  const result = classifyAmazonFulfillment({ order: merchant, lineMappings: [mixed] });
  assert.equal(result.program, "unknown");
  assert.equal(result.eligible, false);
});
