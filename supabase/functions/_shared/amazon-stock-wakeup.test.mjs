import test from "node:test";
import assert from "node:assert/strict";
import { evaluateAmazonStockWakeup } from "./amazon-stock-wakeup.mjs";

const incident = {
  sku: "BCBRUNB",
  status: "waiting_stock",
  required_quantity: 1,
  reserve_quantity: 1,
  waiting_for_database_key: null
};
const event = {
  id: "evt-1",
  sku: "BCBRUNB",
  database_key: "ODKL",
  event_type: "stock_changed",
  old_stock: 0,
  new_stock: 2
};

test("wakes only when live combined stock covers quantity plus reserve", () => {
  const result = evaluateAmazonStockWakeup({
    event, incident, stockSnapshot: { bikebeat: 0, odkl: 2 }
  });
  assert.equal(result.action, "wake_for_atomic_claim");
});

test("keeps waiting when stock is still below quantity plus reserve", () => {
  const result = evaluateAmazonStockWakeup({
    event, incident, stockSnapshot: { bikebeat: 0, odkl: 1 }
  });
  assert.equal(result.action, "remain_waiting_stock");
});

test("uses live stock, not the event new_stock as proof of availability", () => {
  const result = evaluateAmazonStockWakeup({
    event, incident, stockSnapshot: { bikebeat: 0, odkl: 0 }
  });
  assert.equal(result.action, "remain_waiting_stock");
});

test("accepts a positive product-created event with null old stock", () => {
  const result = evaluateAmazonStockWakeup({
    event: { ...event, event_type: "product_created", old_stock: null },
    incident, stockSnapshot: { bikebeat: 1, odkl: 1 }
  });
  assert.equal(result.action, "wake_for_atomic_claim");
});

test("ignores duplicate event ids", () => {
  const result = evaluateAmazonStockWakeup({
    event, incident, stockSnapshot: { bikebeat: 1, odkl: 1 }, seenEventIds: ["evt-1"]
  });
  assert.deepEqual(result, { action: "ignore", reason: "duplicate_event" });
});

test("ignores stock decreases and unchanged stock", () => {
  for (const newStock of [0, 2]) {
    const result = evaluateAmazonStockWakeup({
      event: { ...event, old_stock: 2, new_stock: newStock },
      incident, stockSnapshot: { bikebeat: 2, odkl: 2 }
    });
    assert.equal(result.action, "ignore");
    assert.equal(result.reason, "not_a_stock_increase");
  }
});

test("ignores events for a different SKU or database when the incident is scoped", () => {
  assert.equal(evaluateAmazonStockWakeup({
    event: { ...event, sku: "OTHER" }, incident,
    stockSnapshot: { bikebeat: 2, odkl: 2 }
  }).reason, "sku_mismatch");

  assert.equal(evaluateAmazonStockWakeup({
    event, incident: { ...incident, waiting_for_database_key: "BIKEBEAT" },
    stockSnapshot: { bikebeat: 2, odkl: 2 }
  }).reason, "database_key_mismatch");
});

test("routes invalid live stock or quantities to manual review", () => {
  const result = evaluateAmazonStockWakeup({
    event, incident: { ...incident, required_quantity: 0 },
    stockSnapshot: { bikebeat: 2, odkl: 2 }
  });
  assert.equal(result.action, "manual_review");
});

test("does not wake incidents that are no longer waiting for stock", () => {
  const result = evaluateAmazonStockWakeup({
    event, incident: { ...incident, status: "debited" },
    stockSnapshot: { bikebeat: 2, odkl: 2 }
  });
  assert.equal(result.reason, "incident_not_waiting_stock");
});
