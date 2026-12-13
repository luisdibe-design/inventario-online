import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }
});
const validOrderId = (value: string) =>
  /^[0-9]{6,25}$/.test(value) || /^[0-9]{3}-[0-9]{7}-[0-9]{7}$/.test(value);

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return json({ ok: false, error: "method_not_allowed" }, 405);
  const expected = Deno.env.get("INTERBASE_TRANSFER_SECRET");
  const supplied = req.headers.get("x-interbase-transfer-secret") || "";
  if (!expected || !supplied || supplied !== expected) return json({ ok: false, error: "unauthorized" }, 401);
  const url = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || (() => {
    try { return JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}").default; } catch { return null; }
  })();
  if (!url || !serviceKey) return json({ ok: false, error: "server_configuration_error" }, 500);
  const admin = createClient(url, serviceKey);
  const body = await req.json().catch(() => ({}));
  const orderId = String(body?.order_id ?? "").trim();
  const sku = String(body?.sku ?? "").trim().toUpperCase();
  const action = String(body?.action ?? "");
  if (!sku || sku.length > 100) return json({ ok: false, error: "invalid_arguments" }, 400);

  if (action === "status") {
    if (!validOrderId(orderId)) return json({ ok: false, error: "invalid_order_id" }, 400);
    const { data, error } = await admin.from("interbase_transfer_ledger")
      .select("order_id,sku,quantity,status,source_movement_id,compensation_movement_id")
      .eq("order_id", orderId).eq("sku", sku).maybeSingle();
    if (error) return json({ ok: false, error: "ledger_status_failed", detail: error.message }, 500);
    return json({ ok: true, found: !!data, ledger: data ?? null });
  }

  if (action === "check") {
    const { data, error } = await admin.from("products")
      .select("id,sku,stock,active")
      .ilike("sku", sku)
      .eq("active", true)
      .limit(2);
    if (error) return json({ ok: false, error: "stock_check_failed", detail: error.message }, 500);
    if (!data || data.length === 0) return json({ ok: true, found: false, sku });
    if (data.length !== 1) return json({ ok: false, action: "manual_review", reason: "ambiguous_source_sku", sku });
    return json({ ok: true, found: true, sku: data[0].sku, stock: Number(data[0].stock ?? 0), active: data[0].active });
  }

  if (!validOrderId(orderId)) return json({ ok: false, error: "invalid_order_id" }, 400);
  if (action === "debit") {
    const quantity = Number(body?.quantity);
    if (!Number.isFinite(quantity) || quantity <= 0) return json({ ok: false, error: "invalid_quantity" }, 400);
    const { data, error } = await admin.rpc("interbase_transfer_debit", {
      p_order_id: orderId, p_sku: sku, p_quantity: quantity
    });
    if (error) return json({ ok: false, error: "debit_rpc_failed", detail: error.message }, 500);
    return json(data ?? { ok: false, action: "empty_rpc_result" });
  }
  if (action === "compensate") {
    const { data, error } = await admin.rpc("interbase_transfer_compensate", {
      p_order_id: orderId, p_sku: sku
    });
    if (error) return json({ ok: false, error: "compensation_rpc_failed", detail: error.message }, 500);
    return json(data ?? { ok: false, action: "empty_rpc_result" });
  }
  return json({ ok: false, error: "unsupported_action" }, 400);
});