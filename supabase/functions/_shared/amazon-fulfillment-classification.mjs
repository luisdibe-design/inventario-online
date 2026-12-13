// Fail-closed Amazon MX fulfillment classification.
// Seller-fulfilled (MERCHANT) is not enough by itself: Easy Ship is also merchant-fulfilled.
// Self Ship requires an explicit BIKEBEAT mapping tagged self_ship (or shared "any") for every line.
const norm = (value) => String(value ?? "").trim().toUpperCase();
const values = (value) => Array.isArray(value) ? value.map(norm) : [];

export function classifyAmazonFulfillment({ order = {}, lineMappings = [] } = {}) {
  const programs = [
    ...values(order.programs),
    ...values(order.shippingPrograms),
  ];
  const fulfilledBy = norm(order.fulfillment?.fulfilledBy);
  const fulfillmentOrders = Array.isArray(order.fulfillmentOrders)
    ? order.fulfillmentOrders
    : Array.isArray(order.fulfillment?.fulfillmentOrders)
      ? order.fulfillment.fulfillmentOrders
      : [];

  if (programs.includes("AMAZON_EASY_SHIP") || fulfillmentOrders.some((x) => x?.fulfillmentOrderId)) {
    return { program: "easy_ship", eligible: true, reason: "amazon_easy_ship_identifier" };
  }

  if (fulfilledBy !== "MERCHANT") {
    return { program: "unknown", eligible: false, reason: "fulfilled_by_not_merchant" };
  }

  const explicitFlex = programs.some((x) => x === "SELLER_FLEX" || x === "SELLERFLEX");
  const allFlex = lineMappings.length > 0 && lineMappings.every((line) =>
    line?.productId && Array.isArray(line.rows) && line.rows.length > 0 &&
    line.rows.every((row) => norm(row.fulfillment_program) === "SELLER_FLEX")
  );
  if (explicitFlex || allFlex) {
    return { program: "seller_flex", eligible: true, reason: explicitFlex ? "seller_flex_program" : "seller_flex_sku_mapping" };
  }

  if (programs.includes("DELIVERY_BY_AMAZON")) {
    return { program: "unknown", eligible: false, reason: "delivery_by_amazon_not_in_enabled_scope" };
  }
  // A conflicting Easy Ship mapping means the same seller SKU has not yet been
  // explicitly authorized for Self Ship. Do not infer a channel from MERCHANT alone.
  if (lineMappings.some((line) => line.rows.some((row) =>
    norm(row.fulfillment_program) === "EASY_SHIP"
  ))) {
    return { program: "unknown", eligible: false, reason: "self_ship_conflicts_with_easy_ship_mapping" };
  }
  if (!lineMappings.length || !lineMappings.every((line) =>
    line?.productId && Array.isArray(line.rows) && line.rows.length > 0 &&
    line.rows.every((row) => ["SELF_SHIP", "ANY"].includes(norm(row.fulfillment_program)))
  )) {
    return { program: "unknown", eligible: false, reason: "self_ship_mapping_not_confirmed_for_every_line" };
  }


  return { program: "self_ship", eligible: true, reason: "merchant_fulfilled_with_explicit_self_ship_mapping" };
}
