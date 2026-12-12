import test from "node:test";
import assert from "node:assert/strict";
import { TransferSimulation } from "./amazon-transfer-concurrency-simulation.mjs";

test("two concurrent duplicate notifications create only one ODKL debit and BIKEBEAT inbound", async () => {
  const sim = new TransferSimulation();
  const args = { orderId: "order-1", itemId: "item-1", sku: "SKU1", quantity: 1, odklAvailable: 5 };
  const results = await Promise.all([sim.processDebit(args), sim.processDebit(args)]);
  assert.equal(sim.movements.filter(x => x.base === "ODKL" && x.type === "salida").length, 1);
  assert.equal(sim.movements.filter(x => x.base === "BIKEBEAT" && x.type === "entrada").length, 1);
  assert.equal(results.filter(x => x.result === "transferred").length, 1);
});

test("crash after ODKL debit leaves unresolved state and blocks another debit", async () => {
  const sim = new TransferSimulation();
  const args = { orderId: "order-2", itemId: "item-2", sku: "SKU2", quantity: 1, odklAvailable: 5 };
  const first = await sim.processDebit({ ...args, crashAfterOdklDebit: true });
  const second = await sim.processDebit(args);
  assert.equal(first.status, "compensation_pending");
  assert.equal(second.result, "already_processed_or_unresolved");
  assert.equal(sim.movements.filter(x => x.base === "ODKL" && x.type === "salida").length, 1);
  assert.equal(sim.movements.filter(x => x.base === "BIKEBEAT" && x.type === "entrada").length, 0);
});

test("compensation is idempotent and requires a real ODKL entrada", async () => {
  const sim = new TransferSimulation();
  await sim.processDebit({ orderId: "order-3", itemId: "item-3", sku: "SKU3", quantity: 1, odklAvailable: 2, crashAfterOdklDebit: true });
  const first = await sim.compensate({ orderId: "order-3", itemId: "item-3" });
  const second = await sim.compensate({ orderId: "order-3", itemId: "item-3" });
  assert.equal(first.result, "compensated");
  assert.equal(second.result, "already_compensated");
  assert.equal(sim.movements.filter(x => x.base === "ODKL" && x.type === "entrada").length, 1);
});

test("stock shortage is blocked, not mislabeled as compensation", async () => {
  const sim = new TransferSimulation();
  const result = await sim.processDebit({ orderId: "order-4", itemId: "item-4", sku: "SKU4", quantity: 2, odklAvailable: 1 });
  assert.equal(result.status, "blocked_insufficient_stock");
  assert.equal(sim.movements.length, 0);
  assert.equal((await sim.compensate({ orderId: "order-4", itemId: "item-4" })).result, "manual_review");
});

test("stock arrival wakes a waiting incident once; repeated event does not duplicate the wake", async () => {
  const sim = new TransferSimulation();
  const first = await sim.wakeIncident({ eventId: "stock-event-1", orderId: "order-5", itemId: "item-5", stockEnough: false });
  const repeated = await sim.wakeIncident({ eventId: "stock-event-1", orderId: "order-5", itemId: "item-5", stockEnough: true });
  const nextStockEvent = await sim.wakeIncident({ eventId: "stock-event-2", orderId: "order-5", itemId: "item-5", stockEnough: true });
  assert.equal(first.result, "remain_waiting_stock");
  assert.equal(repeated.result, "duplicate_event_ignored");
  assert.equal(nextStockEvent.result, "ready_for_atomic_worker_claim");
  assert.equal(sim.amazonApiCalls, 0);
});

test("two different order items sharing an order have independent transfer identities", async () => {
  const sim = new TransferSimulation();
  await Promise.all([
    sim.processDebit({ orderId: "order-6", itemId: "line-A", sku: "SKU-A", quantity: 1, odklAvailable: 3 }),
    sim.processDebit({ orderId: "order-6", itemId: "line-B", sku: "SKU-B", quantity: 1, odklAvailable: 3 })
  ]);
  assert.equal(sim.ledger.size, 2);
  assert.equal(sim.movements.length, 4);
});

test("a blocked shortage cannot retry until a stock wake-up", async () => {
  const sim = new TransferSimulation();
  const args = { orderId: "order-7", itemId: "line-7", sku: "SKU7", quantity: 1, odklAvailable: 0 };
  await sim.processDebit(args);
  const retry = await sim.processDebit({ ...args, odklAvailable: 10 });
  assert.equal(retry.result, "still_blocked");
  assert.equal(sim.movements.length, 0);
});

test("a new sufficient-stock event explicitly unlocks one blocked retry", async () => {
  const sim = new TransferSimulation();
  const args = { orderId: "order-8", itemId: "line-8", sku: "SKU8", quantity: 1, odklAvailable: 0 };
  await sim.processDebit(args);
  const wake = await sim.wakeIncident({ eventId: "stock-event-8", orderId: "order-8", itemId: "line-8", stockEnough: true });
  assert.equal(wake.result, "ready_for_atomic_worker_claim");
  const retry = await sim.processDebit({ ...args, odklAvailable: 3 });
  assert.equal(retry.result, "transferred");
  assert.equal(sim.movements.filter(x => x.base === "ODKL" && x.type === "salida").length, 1);
});
