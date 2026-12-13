import { classifyAmbiguousSagaFailure } from "../_shared/amazon-event-failure-policy.mjs";
import { classifyAmazonFulfillment } from "../_shared/amazon-fulfillment-classification.mjs";
import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const MARKETPLACE_ID = "A1AM78C64UM0Y8";
const API_BASE = "https://sellingpartnerapi-na.amazon.com";
const json = (status:number, body:Record<string,unknown>) =>
  new Response(JSON.stringify(body), {status, headers:{"Content-Type":"application/json","Cache-Control":"no-store"}});
const num = (v:unknown):number|null => {
  if(v===null||v===undefined||v==="") return null;
  const n=Number(v); return Number.isFinite(n)?n:null;
};
async function rest(base:string,key:string,path:string,init:RequestInit={}) {
  const r=await fetch(base+"/rest/v1/"+path,{...init,headers:{
    apikey:key,Authorization:"Bearer "+key,"Content-Type":"application/json",...(init.headers??{})
  }});
  if(!r.ok) throw new Error("supabase_"+r.status+": "+(await r.text()).slice(0,700));
  const t=await r.text(); return t?JSON.parse(t):null;
}
async function upsert(base:string,key:string,table:string,rows:unknown[],conflict:string) {
  if(!rows.length)return;
  const r=await fetch(base+"/rest/v1/"+table+"?on_conflict="+encodeURIComponent(conflict),{
    method:"POST",headers:{apikey:key,Authorization:"Bearer "+key,"Content-Type":"application/json",
      Prefer:"resolution=merge-duplicates,return=minimal"},body:JSON.stringify(rows)
  });
  if(!r.ok)throw new Error("upsert_"+table+"_"+r.status+": "+(await r.text()).slice(0,700));
}

async function interbase(secret:string, payload:Record<string,unknown>) {
  const r=await fetch("https://yqoixzjoehxsozrxaktb.supabase.co/functions/v1/interbase-transfer",{
    method:"POST",headers:{"Content-Type":"application/json","x-interbase-transfer-secret":secret},
    body:JSON.stringify(payload)
  });
  const data=await r.json().catch(()=>({}));
  if(!r.ok || data.ok===false) throw new Error("odkl_"+r.status+":"+JSON.stringify(data).slice(0,700));
  return data;
}
async function prepareAmazonInterbase(base:string,key:string,secret:string,orderId:string) {
  const rows:any[]=await rest(base,key,"amazon_order_items?select=amazon_order_item_id,seller_sku,product_id,quantity_ordered,unit_price,inventory_action_status&amazon_order_id=eq."+encodeURIComponent(orderId)+"&order=amazon_order_item_id.asc");
  if(!Array.isArray(rows)) throw new Error("amazon_items_lookup_invalid");
  if(rows.some(x=>x.inventory_action_status==="reversed"))
    return {ok:false,action:"manual_review",reason:"order_contains_previously_reversed_item"};
  const pending=rows.filter(x=>x.inventory_action_status!=="recorded" && x.inventory_action_status!=="not_applicable");
  if(!pending.length) return {ok:true,transfers:[]};
  if(pending.some(x=>!x.product_id || Number(x.quantity_ordered)<=0 || x.unit_price===null))
    return {ok:false,action:"manual_review",reason:"incomplete_amazon_order_item"};
  const ids=[...new Set(pending.map(x=>x.product_id))];
  const prods:any[]=await rest(base,key,"products?select=id,sku,stock,name,description,purchase_price,active&id=in.("+ids.join(",")+")");
  const byId=new Map(prods.map((p:any)=>[p.id,p]));
  const kitRows:any[]=await rest(base,key,"kit_recipes?select=kit_product_id&base_key=eq.bikebeat&active=eq.true&kit_product_id=in.("+ids.join(",")+")");
  const kitIds=new Set((kitRows??[]).map((x:any)=>x.kit_product_id));
  const groups=new Map<string,{product:any,qty:number}>();
  for(const line of pending){
    const p=byId.get(line.product_id);
    if(!p || p.active!==true) return {ok:false,action:"manual_review",reason:"active_bikebeat_product_missing",seller_sku:line.seller_sku};
    const g=groups.get(p.id)??{product:p,qty:0};
    g.qty+=Number(line.quantity_ordered)||0;
    groups.set(p.id,g);
  }
  const transfers:any[]=[];
  for(const {product:p,qty} of groups.values()){
    const title=String(p.name??"")+" "+String(p.description??"");
    const isKit=kitIds.has(p.id) || String(p.name??"").trim().toLowerCase().startsWith("kit") ||
      String(p.sku??"").trim().toLowerCase().startsWith("kit") ||
      /QTY\s*:\s*\d+(?:[.,]\d+)?[\s\S]*SKU\s*:\s*[^\s,;]+/i.test(title);
    if(isKit) continue; // virtual kits are always handled by BIKEBEAT recipe triggers
    const bikeStock=Number(p.stock??0);
    if(!Number.isFinite(bikeStock) || bikeStock<0) return {ok:false,action:"manual_review",reason:"invalid_bikebeat_stock",sku:p.sku};
    const deficit=Math.max(0,qty-bikeStock);
    if(deficit<=0) continue;
    const sku=String(p.sku??"").trim().toUpperCase();
    if(!sku) return {ok:false,action:"manual_review",reason:"bikebeat_sku_missing",product_id:p.id};
    const [stockCheck,ledgerStatus]=await Promise.all([
      interbase(secret,{action:"check",order_id:orderId,sku}),
      interbase(secret,{action:"status",order_id:orderId,sku})
    ]);
    if(!stockCheck.found) return {ok:false,action:"insufficient_stock",reason:"odkl_product_not_found",sku,required:deficit};
    const odklStock=Number(stockCheck.stock??0);
    const prior=ledgerStatus.found?ledgerStatus.ledger:null;
    const priorQty=prior && prior.status==="debited" && prior.source_movement_id ? Number(prior.quantity) : 0;
    // A compensated transfer may be retried safely; the ODKL ledger creates a new numbered attempt.
    if(priorQty>0 && priorQty!==deficit) return {ok:false,action:"manual_review",reason:"existing_transfer_quantity_mismatch",sku,existing:priorQty,needed:deficit};
    const effectiveOdkl=odklStock+priorQty;
    if(bikeStock+effectiveOdkl-qty<1)
      return {ok:false,action:"insufficient_stock",reason:"combined_stock_below_safety_reserve",sku,bikebeat_stock:bikeStock,odkl_stock:effectiveOdkl,required:qty,reserve:1};
    if(odklStock+priorQty<deficit)
      return {ok:false,action:"insufficient_stock",reason:"odkl_stock_insufficient",sku,available:odklStock+priorQty,required:deficit};
    transfers.push({sku,quantity:deficit,alreadyDebited:priorQty>0});
  }
  return {ok:true,transfers};
}
async function reverseAmazonInterbase(base:string,key:string,secret:string,orderId:string) {
  const prefix="INTERBASE-IN-AMZ-"+orderId+"-";
  const movements:any[]=await rest(base,key,"movements?select=reference&reference=like."+encodeURIComponent(prefix+"*")+"&type=eq.entrada");
  const results:any[]=[];
  for(const m of movements??[]){
    const ref=String(m.reference??"");
    if(!ref.startsWith(prefix)) continue;
    const sku=ref.slice(prefix.length);
    const reversed=await rest(base,key,"rpc/reverse_amazon_interbase_transfer",{method:"POST",body:JSON.stringify({p_order_id:orderId,p_sku:sku})});
    results.push({sku,result:reversed});
    if(reversed?.action==="reversed" || reversed?.action==="already_reversed"){
      const comp=await interbase(secret,{action:"compensate",order_id:orderId,sku});
      results[results.length-1].odkl_compensation=comp;
    }
  }
  return results;
}

Deno.serve(async(req:Request)=>{
  if(req.method!=="POST")return json(405,{ok:false,error:"method_not_allowed"});
  const clientId=Deno.env.get("AMAZON_LWA_CLIENT_ID");
  const clientSecret=Deno.env.get("AMAZON_LWA_CLIENT_SECRET");
  const refreshToken=Deno.env.get("AMAZON_REFRESH_TOKEN");
  const base=Deno.env.get("SUPABASE_URL");
  const key=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")??Deno.env.get("SERVICE_ROLE_KEY");
  if(!clientId||!clientSecret||!refreshToken||!base||!key)
    return json(500,{ok:false,error:"required_secrets_missing"});
  let input:any={};try{input=await req.json();}catch{}
  const orderId=typeof input.order_id==="string"?input.order_id.trim():"";
  if(!/^(?:\d{3}|S01)-\d{7}-\d{7}$/.test(orderId))return json(400,{ok:false,error:"invalid_amazon_order_id"});
  try{
    const tr=await fetch("https://api.amazon.com/auth/o2/token",{
      method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded;charset=UTF-8"},
      body:new URLSearchParams({grant_type:"refresh_token",refresh_token:refreshToken,client_id:clientId,client_secret:clientSecret})
    });
    const token=await tr.json().catch(()=>({}));
    if(!tr.ok||!token.access_token)return json(502,{ok:false,stage:"lwa",http_status:tr.status,error:token.error??"token_exchange_failed",retryable:true});
    const url=new URL(API_BASE+"/orders/2026-01-01/orders/"+encodeURIComponent(orderId));
    url.searchParams.set("includedData","FULFILLMENT,PROCEEDS,CANCELLATION,PACKAGES,FULFILLMENT_ORDERS");
    const ar=await fetch(url,{headers:{"x-amz-access-token":token.access_token,"user-agent":"Inventario Online/1.0 (Language=TypeScript)",accept:"application/json"}});
    const rateLimit=ar.headers.get("x-amzn-RateLimit-Limit");
    const requestId=ar.headers.get("x-amzn-RequestId");
    const data=await ar.json().catch(()=>({}));
    if(!ar.ok){ if(orderId.startsWith("S01-") && ar.status===400) return json(200,{ok:true,order_id:orderId,skipped:true,stage:"get_order",reason:"amazon_api_rejected_s01_order_id",http_status:400,retryable:false,inventory_modified:false,needs_review:true,amazon_request_id:requestId}); return json(ar.status===429?429:502,{ok:false,stage:"get_order",http_status:ar.status,rate_limit,amazon_request_id:requestId,amazon_errors:data.errors??data,retryable:ar.status===429||ar.status>=500}); }
    const order=data.order??data.payload?.order??data;
    if(!order||order.orderId!==orderId)return json(502,{ok:false,stage:"get_order",error:"order_not_found_in_amazon_response",retryable:true});
    const items=Array.isArray(order.orderItems)?order.orderItems:[];
    const programs=[...(Array.isArray(order.programs)?order.programs:[]),...(Array.isArray(order.shippingPrograms)?order.shippingPrograms:[])].map((x:any)=>String(x).toUpperCase());
    const skus=[...new Set(items.map((it:any)=>it.product?.sellerSku).filter((x:any)=>typeof x==="string"&&x.length>0))];
    let maps:any[]=[];
    if(skus.length){
      const mu=new URL(base+"/rest/v1/amazon_sku_mappings");
      mu.searchParams.set("select","seller_sku,product_id,fulfillment_program,inventory_base");
      mu.searchParams.set("marketplace_id","eq."+MARKETPLACE_ID);
      mu.searchParams.set("active","eq.true");
      mu.searchParams.set("inventory_base","eq.BIKEBEAT");
      mu.searchParams.set("seller_sku","in.("+skus.map((s:string)=>'"'+s.replace(/["\\]/g,"")+'"').join(",")+")");
      mu.searchParams.set("limit","2000");
      const mr=await fetch(mu,{headers:{apikey:key,Authorization:"Bearer "+key}});
      if(!mr.ok)throw new Error("mapping_lookup_"+mr.status+": "+(await mr.text()).slice(0,500));
      maps=await mr.json();
    }
    const bySku=new Map<string,any[]>();
    for(const m of maps){const a=bySku.get(m.seller_sku)??[];a.push(m);bySku.set(m.seller_sku,a);}
    const lineMaps=items.map((it:any)=>{
      const sku=it.product?.sellerSku??null, rows=sku?(bySku.get(sku)??[]):[];
      const ids=[...new Set(rows.map((m:any)=>m.product_id).filter(Boolean))];
      return {sku,rows,productId:ids.length===1?ids[0]:null};
    });
    const fulfillmentClassification=classifyAmazonFulfillment({order,lineMappings:lineMaps});
    const fulfillmentProgram=fulfillmentClassification.program;
    const status=String(order.orderStatus??order.fulfillment?.fulfillmentStatus??"").toUpperCase();
    const orderRow={
      amazon_order_id:order.orderId,marketplace_id:MARKETPLACE_ID,order_number:order.orderId,
      purchase_date:order.createdTime??null,last_update_date:order.lastUpdatedTime??null,
      order_status:order.orderStatus??order.fulfillment?.fulfillmentStatus??null,
      fulfillment_program:fulfillmentProgram,channel_name:order.salesChannel?.channelName??null,
      shipping_type:null,currency_code:order.proceeds?.grandTotal?.currencyCode??items[0]?.product?.price?.unitPrice?.currencyCode??"MXN",
      inventory_base:"BIKEBEAT",fulfilled_by:order.fulfillment?.fulfilledBy??null,
      fulfillment_status:order.fulfillment?.fulfillmentStatus??null,
      fulfillment_service_level:order.fulfillment?.fulfillmentServiceLevel??null,programs,
      grand_total:num(order.proceeds?.grandTotal?.amount),proceeds_breakdowns:order.proceeds?.breakdowns??[],
      cancellation_data:order.cancellation??null,raw_order:order,last_synced_at:new Date().toISOString(),updated_at:new Date().toISOString()
    };
    await upsert(base,key,"amazon_orders",[orderRow],"amazon_order_id");
    const itemRows=items.map((it:any,idx:number)=>{
      const m=lineMaps[idx],unit=num(it.product?.price?.unitPrice?.amount),qty=Math.max(0,Number(it.quantityOrdered)||0);
      return {amazon_order_id:order.orderId,amazon_order_item_id:it.orderItemId,seller_sku:m.sku,
        asin:it.product?.asin??null,product_id:m.productId,product_description:it.product?.title??null,
        quantity_ordered:qty,quantity_shipped:Math.max(0,Number(it.fulfillment?.quantityFulfilled)||0),
        unit_price:unit,total_amount:unit===null?null:Math.round(unit*qty*100)/100,
        currency_code:it.product?.price?.unitPrice?.currencyCode??orderRow.currency_code,
        item_proceeds_total:num(it.proceeds?.proceedsTotal?.amount),
        item_tax:num(it.proceeds?.breakdowns?.find((x:any)=>x?.type==="TAX")?.subtotal?.amount),
        item_shipping:num(it.proceeds?.breakdowns?.find((x:any)=>x?.type==="SHIPPING")?.subtotal?.amount),
        fulfillment_data:it.fulfillment??null,proceeds_data:it.proceeds??null,raw_item:it,updated_at:new Date().toISOString()};
    });
    await upsert(base,key,"amazon_order_items",itemRows,"amazon_order_id,amazon_order_item_id");
    let inventoryResult:any={action:"not_eligible",reason:"Order status is not Unshipped or Cancelled."};
    let interbaseResults:any[]=[];
    if(status==="CANCELED"||status==="CANCELLED"){
      inventoryResult=await rest(base,key,"rpc/process_amazon_order_inventory",{method:"POST",body:JSON.stringify({p_order_id:orderId})});
      if(inventoryResult?.action==="cancelled_processed"){
        try { interbaseResults=await reverseAmazonInterbase(base,key,Deno.env.get("INTERBASE_TRANSFER_SECRET")??"",orderId); }
        catch(e){ interbaseResults=[{action:"manual_review",error:String(e).slice(0,500)}]; }
      }
    } else if(status==="UNSHIPPED"||status==="SHIPPED"){
      const priorUnshippedEvent = status==="UNSHIPPED" ? true : await rest(base,key,
        "amazon_notification_events?select=id&event_type=eq.ORDER_CHANGE&payload->Payload->OrderChangeNotification->>AmazonOrderId=eq."+encodeURIComponent(orderId)+"&payload->Payload->OrderChangeNotification->Summary->>OrderStatus=ilike.UNSHIPPED&limit=1");
      if((fulfillmentProgram==="easy_ship"||fulfillmentProgram==="seller_flex"||fulfillmentProgram==="self_ship") && (status==="UNSHIPPED" || (Array.isArray(priorUnshippedEvent)&&priorUnshippedEvent.length>0))){
        const interbaseSecret=Deno.env.get("INTERBASE_TRANSFER_SECRET");
        if(!interbaseSecret) return json(500,{ok:false,error:"interbase_secret_missing",needs_review:true});
        const plan=await prepareAmazonInterbase(base,key,interbaseSecret,orderId);
        if(!plan.ok) {
          inventoryResult={ok:false,action:plan.action??"manual_review",...plan};
        } else {
          const completed:any[]=[];
          try {
            for(const t of plan.transfers){
              if(!t.alreadyDebited){
                const debit=await interbase(interbaseSecret,{action:"debit",order_id:orderId,sku:t.sku,quantity:t.quantity});
                if(!["debited","already_debited"].includes(String(debit.action))) throw new Error("odkl_debit_unconfirmed:"+JSON.stringify(debit));
              }
              completed.push(t);
            }
            inventoryResult=await rest(base,key,"rpc/process_amazon_order_inventory_with_interbase_transfers",{
              method:"POST",body:JSON.stringify({p_order_id:orderId,p_transfers:plan.transfers.map((t:any)=>({sku:t.sku,quantity:t.quantity}))})
            });
            if(!inventoryResult?.ok || !["deducted","already_recorded"].includes(String(inventoryResult?.action??"")))
              throw new Error("bikebeat_inventory_not_confirmed:"+JSON.stringify(inventoryResult));
            interbaseResults=plan.transfers.map((t:any)=>({sku:t.sku,quantity:t.quantity,action:t.alreadyDebited?"already_debited":"debited"}));
          } catch(e) {
            // Fail closed: an HTTP/RPC error does not prove the BIKEBEAT transaction rolled back.
            // ODKL debit may already be committed even if its response or BIKEBEAT response was lost.
            // Preserve every debit and require read-only reconciliation before any compensation.
            const failure=classifyAmbiguousSagaFailure({transfers:plan.transfers,detail:e});
            return json(200,{ok:false,order_id:orderId,order_status:status,fulfillment_program:fulfillmentProgram,fulfillment_classification_reason:fulfillmentClassification.reason,
              items_saved:itemRows.length,
              inventory_result:{ok:false,action:failure.action,reason:failure.reason,detail:failure.detail},
              interbase_results:failure.possibleOdklEffects,needs_review:true,
              inventory_modified:null,odkl_inventory_may_be_modified:failure.odklInventoryMayBeModified,
              compensation_performed:false,reconciliation_required:failure.reconciliationRequired,
              rate_limit:rateLimit,amazon_request_id:requestId});
          }
        }
      } else {
        inventoryResult=await rest(base,key,"rpc/process_amazon_order_inventory",{method:"POST",body:JSON.stringify({p_order_id:orderId})});
      }
    }
    const action=String(inventoryResult?.action??"");
    const needsReview=["manual_review","insufficient_stock","excluded_or_review"].includes(action);
    console.info(JSON.stringify({event:"amazon_order_event_processed",order_id:orderId,order_status:status,fulfillment_program:fulfillmentProgram,fulfillment_classification_reason:fulfillmentClassification.reason,item_count:itemRows.length,inventory_action:action,needs_review:needsReview||interbaseResults.some((x:any)=>x?.action==="manual_review")}));
    return json(200,{ok:true,order_id:orderId,order_status:status,fulfillment_program:fulfillmentProgram,
      fulfillment_classification_reason:fulfillmentClassification.reason,items_saved:itemRows.length,inventory_result:inventoryResult,interbase_results:interbaseResults,needs_review:needsReview || (Array.isArray(interbaseResults)&&interbaseResults.some((x:any)=>x?.action==="manual_review")),
      inventory_modified:action==="deducted"||action==="cancelled_processed",
      rate_limit:rateLimit,amazon_request_id:requestId});
  }catch(e){const detail=String(e).slice(0,1200);console.error(JSON.stringify({event:"amazon_order_event_process_error",stage:"event_order_processing",error:detail,retryable:true}));return json(500,{ok:false,stage:"event_order_processing",error:detail,retryable:true});}
});
