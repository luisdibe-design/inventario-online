// Deterministic in-memory model for concurrency/failure-window tests only.
// This is NOT a PostgreSQL transaction or production worker implementation.
export class KeyedSerialExecutor {
  #tails = new Map();
  async run(key, operation) {
    const previous = this.#tails.get(key) ?? Promise.resolve();
    let release;
    const current = new Promise((resolve) => { release = resolve; });
    this.#tails.set(key, current);
    await previous;
    try { return await operation(); }
    finally {
      release();
      if (this.#tails.get(key) === current) this.#tails.delete(key);
    }
  }
}

export class TransferSimulation {
  constructor() {
    this.lock = new KeyedSerialExecutor();
    this.ledger = new Map();
    this.movements = [];
    this.amazonApiCalls = 0;
    this.wakeClaims = new Set();
  }
  key(orderId, itemId) { return `${orderId}::${itemId}`; }

  async processDebit({ orderId, itemId, sku, quantity, odklAvailable, crashAfterOdklDebit = false }) {
    const key = this.key(orderId, itemId);
    return this.lock.run(key, async () => {
      const existing = this.ledger.get(key);
      if (existing?.status === "debited" || existing?.status === "compensation_pending" ||
          existing?.status === "compensated") {
        return { result: "already_processed_or_unresolved", status: existing.status };
      }
      if (existing?.status === "blocked_insufficient_stock") {
        if (existing.wakeAuthorized !== true) return { result: "still_blocked", status: existing.status };
        existing.status = "started";
        existing.wakeAuthorized = false;
      }
      if (!Number.isInteger(quantity) || quantity <= 0 || odklAvailable < quantity) {
        this.ledger.set(key, { orderId, itemId, sku, quantity, status: "blocked_insufficient_stock" });
        return { result: "insufficient_stock", status: "blocked_insufficient_stock" };
      }
      const row = { orderId, itemId, sku, quantity, status: "started",
        sourceMovementId: null, compensationMovementId: null };
      this.ledger.set(key, row);
      const sourceMovementId = `odkl-out-${this.movements.length + 1}`;
      this.movements.push({ id: sourceMovementId, base: "ODKL", type: "salida", sku, quantity });
      row.sourceMovementId = sourceMovementId;
      row.status = "debited";
      if (crashAfterOdklDebit) {
        row.status = "compensation_pending";
        return { result: "simulated_crash_window", status: row.status };
      }
      const inboundId = `bb-in-${this.movements.length + 1}`;
      this.movements.push({ id: inboundId, base: "BIKEBEAT", type: "entrada", sku, quantity });
      row.bikebeatInboundMovementId = inboundId;
      return { result: "transferred", status: row.status };
    });
  }

  async compensate({ orderId, itemId }) {
    const key = this.key(orderId, itemId);
    return this.lock.run(key, async () => {
      const row = this.ledger.get(key);
      if (!row || !row.sourceMovementId) return { result: "manual_review", reason: "missing_source_debit" };
      if (row.status === "compensated") return { result: "already_compensated" };
      if (row.status !== "compensation_pending") return { result: "manual_review", reason: "compensation_not_pending" };
      const compensationMovementId = `odkl-in-${this.movements.length + 1}`;
      this.movements.push({ id: compensationMovementId, base: "ODKL", type: "entrada",
        sku: row.sku, quantity: row.quantity });
      row.compensationMovementId = compensationMovementId;
      row.status = "compensated";
      return { result: "compensated", compensationMovementId };
    });
  }

  async wakeIncident({ eventId, orderId, itemId, stockEnough }) {
    const key = this.key(orderId, itemId);
    return this.lock.run(`wake::${key}`, async () => {
      if (this.wakeClaims.has(eventId)) return { result: "duplicate_event_ignored" };
      this.wakeClaims.add(eventId);
      const row = this.ledger.get(key);
      if (row?.status === "debited" || row?.status === "compensation_pending" ||
          row?.status === "compensated") return { result: "not_waiting_for_stock" };
      if (!stockEnough) return { result: "remain_waiting_stock" };
      if (row?.status === "blocked_insufficient_stock") row.wakeAuthorized = true;
      // Wake-up itself does not call Amazon. A separately claimed worker may act next.
      return { result: "ready_for_atomic_worker_claim" };
    });
  }
}
