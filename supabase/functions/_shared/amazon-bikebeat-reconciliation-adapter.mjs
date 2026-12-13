import { classifyBikebeatTransferOutcome } from "./amazon-bikebeat-reconciliation.mjs";

// Adapter boundary for read-only repository functions. Each reader must return
// { rows, complete }; complete is true only after every page was fetched and
// the server-side result count was independently checked.
export async function reconcileBikebeatTransferEvidence({
  expectedInbound,
  expectedEligibleSaleItemCount,
  readInbound,
  readEligibleSaleItems,
}) {
  if (typeof readInbound !== "function" || typeof readEligibleSaleItems !== "function") {
    return { outcome: "unknown", reason: "reconciliation_reader_missing" };
  }
  try {
    const [inboundRead, saleRead] = await Promise.all([
      readInbound(expectedInbound),
      readEligibleSaleItems(expectedInbound),
    ]);
    if (!inboundRead || !saleRead ||
        inboundRead.complete !== true || saleRead.complete !== true ||
        !Array.isArray(inboundRead.rows) || !Array.isArray(saleRead.rows)) {
      return { outcome: "unknown", reason: "reconciliation_read_incomplete" };
    }
    return classifyBikebeatTransferOutcome({
      readComplete: true,
      expectedInbound,
      inboundMatches: inboundRead.rows,
      eligibleSaleItems: saleRead.rows,
      expectedEligibleSaleItemCount,
    });
  } catch (error) {
    return {
      outcome: "unknown",
      reason: "reconciliation_reader_failed",
      detail: String(error).slice(0, 300),
    };
  }
}
