// Read-only Supabase REST readers for Amazon BIKEBEAT reconciliation.
// No writes, retries, compensation, or stock operations are performed here.
// Callers must provide the independently enumerated eligible Amazon item IDs.
const PAGE_SIZE = 500;

function parseContentRange(value) {
  if (!value) return null;
  const match = /^(?:(\\d+)-(\\d+)|\\*)\\/(\\d+|\\*)$/.exec(value.trim());
  if (!match || match[3] === "*") return null;
  const total = Number(match[3]);
  if (!Number.isSafeInteger(total) || total < 0) return null;
  if (match[1] === undefined) return total === 0 ? { start: null, end: null, total } : null;
  const start = Number(match[1]);
  const end = Number(match[2]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start) return null;
  return { start, end, total };
}
function quoteIn(values) {
  return values.map((value) => '"' + String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"').join(",");
}

export function createBikebeatRestReconciliationReaders({ baseUrl, serviceRoleKey, fetchImpl = fetch }) {
  if (!baseUrl || !serviceRoleKey || typeof fetchImpl !== "function") {
    throw new Error("reconciliation_rest_reader_configuration_invalid");
  }
  const root = baseUrl.replace(/\/$/, "") + "/rest/v1/";
  async function getAll(path, select) {
    const all = [];
    let offset = 0;
    let expectedTotal = null;
    for (let page = 0; page < 100; page++) {
      const url = new URL(root + path);
      url.searchParams.set("select", select);
      const response = await fetchImpl(url, {
        method: "GET",
        headers: {
          apikey: serviceRoleKey,
          Authorization: "Bearer " + serviceRoleKey,
          Prefer: "count=exact",
          Range: offset + "-" + (offset + PAGE_SIZE - 1),
          "Range-Unit": "items",
        },
      });
      if (!response.ok) throw new Error("reconciliation_rest_" + response.status);
      const range = parseContentRange(response.headers.get("content-range"));
      if (range === null) return { rows: all, complete: false, reason: "content_range_invalid_or_missing" };
      if (expectedTotal !== null && range.total !== expectedTotal) {
        return { rows: all, complete: false, reason: "content_range_total_changed" };
      }
      expectedTotal = range.total;
      const rows = await response.json();
      if (!Array.isArray(rows)) return { rows: all, complete: false, reason: "rest_payload_not_array" };
      if (rows.length === 0) {
        if (offset === 0 && expectedTotal === 0 && range.start === null) {
          return { rows: [], complete: true, total: 0 };
        }
        return { rows: all, complete: false, reason: "unexpected_empty_page", total: expectedTotal };
      }
      if (range.start !== offset || range.end - range.start + 1 !== rows.length) {
        return { rows: all, complete: false, reason: "content_range_page_mismatch", total: expectedTotal };
      }
      all.push(...rows);
      if (all.length >= expectedTotal) {
        return {
          rows: all,
          complete: all.length === expectedTotal,
          reason: all.length === expectedTotal ? undefined : "row_count_exceeds_exact_total",
          total: expectedTotal,
        };
      }
      if (rows.length === 0) return { rows: all, complete: false, reason: "unexpected_empty_page", total: expectedTotal };
      offset += rows.length;
    }
    return { rows: all, complete: false, reason: "pagination_page_limit", total: expectedTotal };
  }

  async function readInbound(expected) {
    if (!expected?.reference || !expected?.productId) {
      return { rows: [], complete: false, reason: "inbound_reference_or_product_missing" };
    }
    // Fetch every movement sharing the exact reference, including wrong-product
    // duplicates, so identity mismatches cannot be hidden by an over-tight filter.
    const filter = "reference=eq." + encodeURIComponent(expected.reference);
    const result = await getAll("movements?" + filter, "id,product_id,type,quantity,reference");
    return {
      rows: result.rows.map((row) => ({
        id: row.id, productId: row.product_id, type: row.type,
        quantity: row.quantity, reference: row.reference, sku: expected.sku,
      })),
      complete: result.complete,
      reason: result.reason,
      total: result.total,
    };
  }

  async function readEligibleSaleItems(expected) {
    const eligibleIds = expected?.eligibleItemIds;
    const allOrderIds = expected?.allOrderItemIds;
    const expectedItems = expected?.eligibleItems;
    if (typeof expected?.orderId !== "string" || !expected.orderId ||
        !Array.isArray(eligibleIds) || eligibleIds.length === 0 ||
        eligibleIds.some((id) => typeof id !== "string" || !id) ||
        !Array.isArray(allOrderIds) || allOrderIds.length === 0 ||
        allOrderIds.some((id) => typeof id !== "string" || !id) ||
        !Array.isArray(expectedItems)) {
      return { rows: [], complete: false, reason: "independent_order_item_enumeration_missing" };
    }
    const uniqueAllIds = [...new Set(allOrderIds)];
    const uniqueEligibleIds = [...new Set(eligibleIds)];
    if (uniqueAllIds.length !== allOrderIds.length ||
        uniqueEligibleIds.length !== eligibleIds.length ||
        uniqueEligibleIds.some((id) => !uniqueAllIds.includes(id))) {
      return { rows: [], complete: false, reason: "expected_order_item_id_set_invalid" };
    }
    const filter = "amazon_order_id=eq." + encodeURIComponent(expected.orderId);
    const itemRead = await getAll("amazon_order_items?" + filter,
      "amazon_order_item_id,product_id,quantity_ordered,movement_id,inventory_action_status");
    if (!itemRead.complete) return { rows: [], complete: false, reason: itemRead.reason };
    const actualIds = itemRead.rows.map((row) => row.amazon_order_item_id);
    if (actualIds.length !== uniqueAllIds.length ||
        uniqueAllIds.some((id) => !actualIds.includes(id)) ||
        actualIds.some((id) => !uniqueAllIds.includes(id))) {
      return { rows: [], complete: false, reason: "amazon_order_item_set_mismatch", total: itemRead.total };
    }
    const eligibleRows = itemRead.rows.filter((row) => uniqueEligibleIds.includes(row.amazon_order_item_id));
    if (eligibleRows.length !== uniqueEligibleIds.length) {
      return { rows: [], complete: false, reason: "eligible_amazon_item_set_mismatch" };
    }
    const expectedById = new Map(expectedItems.map((item) => [item.itemId, item]));
    if (expectedById.size !== uniqueEligibleIds.length ||
        uniqueEligibleIds.some((id) => !expectedById.has(id) ||
          !expectedById.get(id)?.productId ||
          !expectedById.get(id)?.sku ||
          !expectedById.get(id)?.expectedReference ||
          !Number.isFinite(Number(expectedById.get(id)?.quantity)) ||
          Number(expectedById.get(id)?.quantity) <= 0)) {
      return { rows: [], complete: false, reason: "expected_item_identity_set_mismatch" };
    }
    if (eligibleRows.some((row) => {
      const expectedItem = expectedById.get(row.amazon_order_item_id);
      return row.product_id !== expectedItem.productId ||
        Number(row.quantity_ordered) !== Number(expectedItem.quantity);
    })) {
      return { rows: [], complete: false, reason: "amazon_item_product_or_quantity_mismatch" };
    }
    const linkedMovementIds = [...new Set(eligibleRows.map((row) => row.movement_id).filter(Boolean))];
    let movementRows = [];
    if (linkedMovementIds.length) {
      const movementFilter = "id=in.(" + encodeURIComponent(quoteIn(linkedMovementIds)) + ")";
      const movementRead = await getAll("movements?" + movementFilter,
        "id,product_id,type,quantity,reference");
      if (!movementRead.complete) return { rows: [], complete: false, reason: movementRead.reason };
      movementRows = movementRead.rows;
      if (movementRows.length !== linkedMovementIds.length) {
        return { rows: [], complete: false, reason: "linked_movement_set_mismatch" };
      }
    }
    const movementById = new Map(movementRows.map((row) => [row.id, row]));
    return {
      rows: eligibleRows.map((row) => {
        const expectedItem = expectedById.get(row.amazon_order_item_id);
        const movement = row.movement_id ? movementById.get(row.movement_id) : null;
        return {
          sku: expectedItem.sku,
          quantity: expectedItem.quantity,
          status: row.inventory_action_status,
          movementId: row.movement_id,
          expectedReference: expectedItem.expectedReference,
          productId: expectedItem.productId,
          movement: movement ? {
            id: movement.id, productId: movement.product_id, type: movement.type,
            quantity: movement.quantity, reference: movement.reference, sku: expectedItem.sku,
          } : null,
        };
      }),
      complete: true,
      total: itemRead.total,
    };
  }


  async function readKitComponentMovements(parentMovementIds) {
    if (!Array.isArray(parentMovementIds) || parentMovementIds.length === 0 ||
        parentMovementIds.some((id) => typeof id !== "string" || !id) ||
        new Set(parentMovementIds).size !== parentMovementIds.length) {
      return { rows: [], complete: false, reason: "kit_parent_movement_id_set_invalid" };
    }
    const references = parentMovementIds.map((id) => "KIT-COMPONENTE-" + id);
    const filter = "reference=in.(" + encodeURIComponent(quoteIn(references)) + ")";
    const result = await getAll("movements?" + filter, "id,product_id,type,quantity,reference");
    if (!result.complete) return { rows: result.rows, complete: false, reason: result.reason };
    const allowed = new Set(references);
    if (result.rows.some((row) => !allowed.has(row.reference))) {
      return { rows: result.rows, complete: false, reason: "kit_component_reference_outside_requested_set" };
    }
    return {
      rows: result.rows.map((row) => ({
        id: row.id, productId: row.product_id, type: row.type,
        quantity: row.quantity, reference: row.reference,
      })),
      complete: true,
      total: result.total,
    };
  }

  return { readInbound, readEligibleSaleItems, readKitComponentMovements };
}
