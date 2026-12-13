import test from "node:test";
import assert from "node:assert/strict";
import { createBikebeatRestReconciliationReaders } from "./amazon-bikebeat-rest-readers.mjs";

function response(rows, total, status = 200) {
  return new Response(JSON.stringify(rows), {
    status,
    headers: { "content-range": rows.length === 0 && total === 0 ? "*/0" : "0-" + (rows.length - 1) + "/" + total },
  });
}
const base = "https://example.supabase.co";
const key = "service-role-test-only";

test("inbound reader fetches all exact-reference matches and verifies exact count", async () => {
  let requested;
  const readers = createBikebeatRestReconciliationReaders({
    baseUrl: base, serviceRoleKey: key,
    fetchImpl: async (url, init) => {
      requested = { url: String(url), init };
      return response([{ id: "in-1", product_id: "p1", type: "entrada", quantity: 2, reference: "IN-1" }], 1);
    },
  });
  const result = await readers.readInbound({ reference: "IN-1", productId: "p1", sku: "SKU1" });
  assert.equal(result.complete, true);
  assert.match(requested.url, /reference=eq\.IN-1/);
  assert.doesNotMatch(requested.url, /product_id=eq\.p1/);
  assert.equal(requested.init.headers.Prefer, "count=exact");
});

test("missing exact Content-Range total is incomplete", async () => {
  const readers = createBikebeatRestReconciliationReaders({
    baseUrl: base, serviceRoleKey: key,
    fetchImpl: async () => new Response("[]", { status: 200 }),
  });
  const result = await readers.readInbound({ reference: "IN-1", productId: "p1", sku: "SKU1" });
  assert.equal(result.complete, false);
  assert.equal(result.reason, "content_range_invalid_or_missing");
});

test("eligible item set mismatch is incomplete", async () => {
  const readers = createBikebeatRestReconciliationReaders({
    baseUrl: base, serviceRoleKey: key,
    fetchImpl: async () => response([], 0),
  });
  const result = await readers.readEligibleSaleItems({
    orderId: "ORDER-1", allOrderItemIds: ["item-1"], eligibleItemIds: ["item-1"],
    eligibleItems: [{ itemId: "item-1", sku: "SKU1", quantity: 1, productId: "p1", expectedReference: "AMZ-1" }],
  });
  assert.equal(result.complete, false);
  assert.equal(result.reason, "amazon_order_item_set_mismatch");
});

test("duplicate linked movement rows fail closed", async () => {
  let call = 0;
  const readers = createBikebeatRestReconciliationReaders({
    baseUrl: base, serviceRoleKey: key,
    fetchImpl: async (url) => {
      call++;
      if (String(url).includes("amazon_order_items")) {
        return response([{ amazon_order_item_id: "item-1", product_id: "p1", quantity_ordered: 1, movement_id: "m1", inventory_action_status: "recorded" }], 1);
      }
      return response([], 0);
    },
  });
  const result = await readers.readEligibleSaleItems({
    orderId: "ORDER-1", allOrderItemIds: ["item-1"], eligibleItemIds: ["item-1"],
    eligibleItems: [{ itemId: "item-1", sku: "SKU1", quantity: 1, productId: "p1", expectedReference: "AMZ-1" }],
  });
  assert.equal(result.complete, false);
  assert.equal(result.reason, "linked_movement_set_mismatch");
  assert.equal(call, 2);
});

test("all linked rows are mapped to exact item references", async () => {
  const readers = createBikebeatRestReconciliationReaders({
    baseUrl: base, serviceRoleKey: key,
    fetchImpl: async (url) => {
      const u = String(url);
      if (u.includes("amazon_order_items")) return response([
        { amazon_order_item_id: "item-1", product_id: "p1", quantity_ordered: 1, movement_id: "m1", inventory_action_status: "recorded" },
      ], 1);
      return response([{ id: "m1", product_id: "p1", type: "salida", quantity: 1, reference: "AMZ-1" }], 1);
    },
  });
  const result = await readers.readEligibleSaleItems({
    orderId: "ORDER-1", allOrderItemIds: ["item-1", "item-2"], eligibleItemIds: ["item-1"],
    eligibleItems: [{ itemId: "item-1", sku: "SKU1", quantity: 1, productId: "p1", expectedReference: "AMZ-1" }],
  });
  assert.equal(result.complete, true);
  assert.equal(result.rows[0].movement.reference, "AMZ-1");
});

test("pagination must finish every page and verify the exact aggregate count", async () => {
  let calls = 0;
  const readers = createBikebeatRestReconciliationReaders({
    baseUrl: base, serviceRoleKey: key,
    fetchImpl: async (_url, init) => {
      calls++;
      const range = init.headers.Range;
      if (range === "0-499") return response(Array.from({ length: 500 }, (_, i) => ({
        id: "m" + i, product_id: "p1", type: "entrada", quantity: 1, reference: "IN-1",
      })), 501);
      return new Response(JSON.stringify([{
        id: "m500", product_id: "p1", type: "entrada", quantity: 1, reference: "IN-1",
      }]), { status: 200, headers: { "content-range": "500-500/501" } });
    },
  });
  const result = await readers.readInbound({ reference: "IN-1", productId: "p1", sku: "SKU1" });
  assert.equal(result.complete, true);
  assert.equal(result.rows.length, 501);
  assert.equal(calls, 2);
});

test("inbound reader exposes wrong-product duplicate for classifier rejection", async () => {
  const readers = createBikebeatRestReconciliationReaders({
    baseUrl: base, serviceRoleKey: key,
    fetchImpl: async () => response([
      { id: "in-wrong", product_id: "other-product", type: "entrada", quantity: 2, reference: "IN-1" },
    ], 1),
  });
  const result = await readers.readInbound({
    reference: "IN-1", productId: "p1", sku: "SKU1",
  });
  assert.equal(result.complete, true);
  assert.equal(result.rows[0].productId, "other-product");
});

test("all Amazon order item IDs are enumerated, including non-eligible lines", async () => {
  const readers = createBikebeatRestReconciliationReaders({
    baseUrl: base, serviceRoleKey: key,
    fetchImpl: async (url) => {
      if (String(url).includes("amazon_order_items")) return response([
        { amazon_order_item_id: "item-1", product_id: "p1", quantity_ordered: 1, movement_id: "m1", inventory_action_status: "recorded" },
        { amazon_order_item_id: "item-2", product_id: null, quantity_ordered: 1, movement_id: null, inventory_action_status: "not_applicable" },
      ], 2);
      return response([{ id: "m1", product_id: "p1", type: "salida", quantity: 1, reference: "AMZ-1" }], 1);
    },
  });
  const result = await readers.readEligibleSaleItems({
    orderId: "ORDER-1", allOrderItemIds: ["item-1", "item-2"], eligibleItemIds: ["item-1"],
    eligibleItems: [{ itemId: "item-1", sku: "SKU1", quantity: 1, productId: "p1", expectedReference: "AMZ-1" }],
  });
  assert.equal(result.complete, true);
  assert.equal(result.rows.length, 1);
});

test("stored Amazon item product or quantity mismatch is incomplete", async () => {
  const readers = createBikebeatRestReconciliationReaders({
    baseUrl: base, serviceRoleKey: key,
    fetchImpl: async () => response([
      { amazon_order_item_id: "item-1", product_id: "wrong-product", quantity_ordered: 2, movement_id: null, inventory_action_status: "pending" },
    ], 1),
  });
  const result = await readers.readEligibleSaleItems({
    orderId: "ORDER-1", allOrderItemIds: ["item-1"], eligibleItemIds: ["item-1"],
    eligibleItems: [{ itemId: "item-1", sku: "SKU1", quantity: 1, productId: "p1", expectedReference: "AMZ-1" }],
  });
  assert.equal(result.complete, false);
  assert.equal(result.reason, "amazon_item_product_or_quantity_mismatch");
});

test("repeated or shifted Content-Range page is rejected", async () => {
  let calls = 0;
  const readers = createBikebeatRestReconciliationReaders({
    baseUrl: base, serviceRoleKey: key,
    fetchImpl: async () => {
      calls++;
      return new Response(JSON.stringify(Array.from({ length: 500 }, (_, i) => ({
        id: "m" + i, product_id: "p1", type: "entrada", quantity: 1, reference: "IN-1",
      }))), { status: 200, headers: { "content-range": "0-499/501" } });
    },
  });
  const result = await readers.readInbound({ reference: "IN-1", productId: "p1", sku: "SKU1" });
  assert.equal(result.complete, false);
  assert.equal(result.reason, "content_range_page_mismatch");
  assert.equal(calls, 2);
});


test("kit component reader fetches exact parent movement references as a complete set", async () => {
  let requested;
  const readers = createBikebeatRestReconciliationReaders({
    baseUrl: base, serviceRoleKey: key,
    fetchImpl: async (url, init) => {
      requested = { url: String(url), init };
      return response([
        { id: "c1", product_id: "component-1", type: "salida", quantity: 4, reference: "KIT-COMPONENTE-parent-1" },
        { id: "c2", product_id: "component-2", type: "salida", quantity: 2, reference: "KIT-COMPONENTE-parent-2" },
      ], 2);
    },
  });
  const result = await readers.readKitComponentMovements(["parent-1", "parent-2"]);
  assert.equal(result.complete, true);
  assert.equal(result.rows.length, 2);
  assert.match(requested.url, /KIT-COMPONENTE-parent-1/);
  assert.match(requested.url, /KIT-COMPONENTE-parent-2/);
});

test("kit component reader rejects invalid parent movement identity set", async () => {
  const readers = createBikebeatRestReconciliationReaders({
    baseUrl: base, serviceRoleKey: key,
    fetchImpl: async () => { throw new Error("must_not_query"); },
  });
  const result = await readers.readKitComponentMovements(["parent-1", "parent-1"]);
  assert.equal(result.complete, false);
  assert.equal(result.reason, "kit_parent_movement_id_set_invalid");
});
