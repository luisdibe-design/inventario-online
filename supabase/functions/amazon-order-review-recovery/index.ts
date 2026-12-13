import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const MARKETPLACE_ID = "A1AM78C64UM0Y8";
const json = (status:number, body:Record<string,unknown>) =>
  new Response(JSON.stringify(body), {status,headers:{"Content-Type":"application/json","Cache-Control":"no-store"}});

Deno.serve(async(req:Request)=>{
  if(req.method!=="POST") return json(405,{ok:false,error:"method_not_allowed"});
  const base=Deno.env.get("SUPABASE_URL");
  const service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")??Deno.env.get("SERVICE_ROLE_KEY");
  if(!base||!service) return json(500,{ok:false,error:"supabase_service_credentials_missing"});
  // Require the dedicated worker secret in addition to Supabase JWT verification.
  const workerSecret=Deno.env.get("AMAZON_INVENTORY_WORKER_SECRET");
  if(!workerSecret || req.headers.get("x-worker-secret")!==workerSecret)
    return json(403,{ok:false,error:"worker_secret_invalid"});
  try{
    const eventUrl=new URL(base+"/rest/v1/amazon_notification_events");
    eventUrl.searchParams.set("select","id,received_at,payload,recovery_attempted_at");
    eventUrl.searchParams.set("event_type","eq.ORDER_CHANGE");
    eventUrl.searchParams.set("processing_status","in.(review,error,processed)");
    eventUrl.searchParams.set("order","received_at.desc");
    eventUrl.searchParams.set("limit","1000");
    const er=await fetch(eventUrl,{headers:{apikey:service,Authorization:"Bearer "+service}});
    if(!er.ok) throw new Error("event_lookup_"+er.status+": "+(await er.text()).slice(0,500));
    const events=await er.json();
    const byOrder=new Map<string,{receivedAt:string,eventIds:string[]}>();
    const retryAfterMs=24*60*60*1000;
    for(const e of events){
      const root=e.payload?.Payload??e.payload??{};
      const change=root?.OrderChangeNotification??{};
      const orderId=change?.AmazonOrderId??change?.amazonOrderId;
      const status=String(change?.Summary?.OrderStatus??change?.Summary?.orderStatus??"").toUpperCase();
      const attemptedAt=e.recovery_attempted_at?Date.parse(e.recovery_attempted_at):NaN;
      const coolingDown=Number.isFinite(attemptedAt) && Date.now()-attemptedAt<retryAfterMs;
      if(typeof orderId==="string" && status==="UNSHIPPED" && !coolingDown){
        const entry=byOrder.get(orderId)??{receivedAt:e.received_at??"",eventIds:[]};
        entry.eventIds.push(e.id);
        byOrder.set(orderId,entry);
      }
    }
    if(!byOrder.size) return json(200,{ok:true,mode:"amazon_review_recovery",candidates:0,processed:0,results:[]});
    const ids=[...byOrder.keys()];
    const inList="in.("+ids.map(x=>'"'+x+'"').join(",")+")";
    const ordersUrl=new URL(base+"/rest/v1/amazon_orders");
    ordersUrl.searchParams.set("select","amazon_order_id,order_status,marketplace_id");
    ordersUrl.searchParams.set("amazon_order_id",inList);
    ordersUrl.searchParams.set("marketplace_id","eq."+MARKETPLACE_ID);
    ordersUrl.searchParams.set("order_status","in.(Unshipped,UNSHIPPED,Shipped,SHIPPED)");
    const or=await fetch(ordersUrl,{headers:{apikey:service,Authorization:"Bearer "+service}});
    if(!or.ok) throw new Error("order_lookup_"+or.status+": "+(await or.text()).slice(0,500));
    const orders=await or.json();
    const eligibleIds=orders.map((o:any)=>o.amazon_order_id).filter((x:string)=>byOrder.has(x));
    if(!eligibleIds.length) return json(200,{ok:true,mode:"amazon_review_recovery",candidates:0,processed:0,results:[]});
    const itemUrl=new URL(base+"/rest/v1/amazon_order_items");
    itemUrl.searchParams.set("select","amazon_order_id");
    itemUrl.searchParams.set("amazon_order_id","in.("+eligibleIds.map((x:string)=>'"'+x+'"').join(",")+")");
    itemUrl.searchParams.set("inventory_action_status","eq.review");
    itemUrl.searchParams.set("limit","500");
    const ir=await fetch(itemUrl,{headers:{apikey:service,Authorization:"Bearer "+service}});
    if(!ir.ok) throw new Error("review_item_lookup_"+ir.status+": "+(await ir.text()).slice(0,500));
    const itemRows=await ir.json();
    const retryIds=[...new Set(itemRows.map((x:any)=>x.amazon_order_id))].slice(0,5);
    const results=[];
    for(const orderId of retryIds){
      const response=await fetch(base+"/functions/v1/amazon-order-event-process",{
        method:"POST",
        headers:{apikey:service,Authorization:"Bearer "+service,"Content-Type":"application/json"},
        body:JSON.stringify({order_id:orderId})
      });
      const body=await response.json().catch(()=>({}));
      const eventIds=byOrder.get(orderId)?.eventIds??[];
      if(eventIds.length){
        const patchUrl=new URL(base+"/rest/v1/amazon_notification_events");
        patchUrl.searchParams.set("id","in.("+eventIds.join(",")+")");
        const patch=await fetch(patchUrl,{method:"PATCH",headers:{apikey:service,Authorization:"Bearer "+service,
          "Content-Type":"application/json",Prefer:"return=minimal"},
          body:JSON.stringify({recovery_attempted_at:new Date().toISOString()})});
        if(!patch.ok) throw new Error("recovery_attempt_timestamp_"+patch.status+": "+(await patch.text()).slice(0,500));
      }
      results.push({order_id:orderId,http_status:response.status,result:body});
    }
    console.info(JSON.stringify({event:"amazon_order_review_recovery_run",candidates:retryIds.length,processed:results.length,failed:results.filter((x:any)=>x.http_status!==200).length}));
    return json(200,{ok:results.every((x:any)=>x.http_status===200),mode:"amazon_review_recovery",
      candidates:retryIds.length,processed:results.length,max_per_run:5,retry_cooldown_hours:24,results,
      policy:"Only orders with a recorded prior Unshipped ORDER_CHANGE event are retried; the inventory RPC independently enforces the same evidence for Shipped orders. FBA and unverified fulfillment remain excluded."});
  }catch(e){
    const detail=String(e).slice(0,1200);console.error(JSON.stringify({event:"amazon_order_review_recovery_error",stage:"amazon_review_recovery",error:detail}));
    return json(500,{ok:false,stage:"amazon_review_recovery",error:detail});
  }
});