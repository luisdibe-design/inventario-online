const normalize = (value) => String(value ?? "").trim().toUpperCase();
const finite = (value) => Number.isFinite(Number(value));

export function evaluateAmazonStockWakeup({ event, incident, stockSnapshot, seenEventIds = [] }) {
  const eventId = String(event?.id ?? "").trim();
  const sku = normalize(event?.sku);
  const dbKey = normalize(event?.database_key);
  const incidentSku = normalize(incident?.sku);
  const incidentDbKey = normalize(incident?.waiting_for_database_key);
  const status = normalize(incident?.status);

  if (!eventId || !sku || !["BIKEBEAT", "ODKL"].includes(dbKey)) {
    return { action: "ignore", reason: "invalid_event" };
  }
  if (seenEventIds.includes(eventId)) {
    return { action: "ignore", reason: "duplicate_event" };
  }
  if (status !== "WAITING_STOCK") {
    return { action: "ignore", reason: "incident_not_waiting_stock" };
  }
  if (sku !== incidentSku) {
    return { action: "ignore", reason: "sku_mismatch" };
  }
  if (incidentDbKey && incidentDbKey !== dbKey) {
    return { action: "ignore", reason: "database_key_mismatch" };
  }

  const oldStock = event.old_stock == null ? null : Number(event.old_stock);
  const newStock = Number(event.new_stock);
  const isCreation = event.event_type === "product_created" && oldStock === null;
  if (!finite(newStock) || (!isCreation && (!finite(oldStock) || newStock <= oldStock))) {
    return { action: "ignore", reason: "not_a_stock_increase" };
  }

  const bikebeat = Number(stockSnapshot?.bikebeat);
  const odkl = Number(stockSnapshot?.odkl);
  const required = Number(incident?.required_quantity);
  const reserve = Number(incident?.reserve_quantity ?? 1);
  if (![bikebeat, odkl, required, reserve].every(Number.isFinite) ||
      required <= 0 || reserve < 0) {
    return { action: "manual_review", reason: "invalid_live_stock_snapshot" };
  }

  const availableCombined = bikebeat + odkl;
  if (availableCombined - required < reserve) {
    return {
      action: "remain_waiting_stock",
      reason: "combined_stock_below_required_reserve",
      available_combined: availableCombined,
      required_quantity: required,
      reserve_quantity: reserve
    };
  }

  return {
    action: "wake_for_atomic_claim",
    reason: "live_combined_stock_covers_required_reserve",
    event_id: eventId,
    sku,
    database_key: dbKey,
    available_combined: availableCombined
  };
}
