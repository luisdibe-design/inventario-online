
let supa=null, user=null, profile=null, loginPassword='';
const BASES={
  bikebeat:{name:'Bikebeat',url:'https://iavhoqezxcfdefbyspmq.supabase.co',key:'sb_publishable_qrChonfNK50DrDCisAOcYw_AXAkfbVU'},
  odkl:{name:'ODKL',url:'https://yqoixzjoehxsozrxaktb.supabase.co',key:'sb_publishable_H2mh22xxHW6xy_YRIDvBLA_qvaK7fGD'}
};
let activeBaseKey=localStorage.getItem('inventarioBase')||'bikebeat';
if(!BASES[activeBaseKey])activeBaseKey='bikebeat';
const CFG=BASES[activeBaseKey];
const dbClients={bikebeat:window.supabase.createClient(BASES.bikebeat.url,BASES.bikebeat.key),odkl:window.supabase.createClient(BASES.odkl.url,BASES.odkl.key)};
supa=dbClients[activeBaseKey];
function selectBaseFromLogin(){const v=document.getElementById('baseSelect')?.value;if(!v||!BASES[v])return;activeBaseKey=v;localStorage.setItem('inventarioBase',v);location.reload()}
async function switchBase(){
  // Conservar la pantalla desde la que se pulsa Cambiar base (especialmente Productos).
  const screenIds=['dashboard','products','move','suppliers','reports','returns','users'];
  const returnToScreen=screenIds.find(id=>{const el=document.getElementById(id);return el&&!el.classList.contains('hidden')})||'dashboard';
  const next=activeBaseKey==='bikebeat'?'odkl':'bikebeat';
  const msg=document.getElementById('baseBadge');
  const oldKey=activeBaseKey;
  const oldSupa=supa;
  if(msg)msg.textContent='Cambiando a '+BASES[next].name+'…';
  try{
    const target=dbClients[next];
    let session=(await target.auth.getSession()).data?.session;
    if(!session?.user){
      const r=await target.auth.signInWithPassword({email:user?.email,password:loginPassword});
      if(r.error||!r.data?.session)throw new Error(r.error?.message||'No se pudo abrir la otra base.');
      session=r.data.session;
    }
    activeBaseKey=next;
    localStorage.setItem('inventarioBase',next);
    // La lista de proveedores pertenece a cada base; nunca reutilizar la caché de la base anterior.
    quickProveedores=[];
    quickProveedoresBaseKey=null;
    supa=target;
    user=session.user;
    let pr=await supa.from('profiles').select('*').eq('id',user.id).single();
    if(pr.error)throw pr.error;
    profile=pr.data;
    if(profile?.active===false)throw new Error('Este usuario está desactivado en '+BASES[next].name+'.');
    applyPermissions();
    if(msg)msg.textContent='Base '+activeBaseName()+' · Cambiar base';
    updateBaseLabels();
    await loadParties();
    await dash();
    // Volver a la misma pantalla tras actualizar la base; tab() recarga sus datos.
    tab(returnToScreen);
  }catch(err){
    console.error('SWITCH_BASE_ERROR',err);
    activeBaseKey=oldKey;supa=oldSupa;localStorage.setItem('inventarioBase',oldKey);
    if(msg)msg.textContent='Base '+activeBaseName()+' · Cambiar base';
    updateBaseLabels();
    alert('No se pudo cambiar a '+BASES[next].name+': '+(err?.message||err));
  }
}
async function ensureOtherBaseSession(){
  const next=otherBaseKey();
  const target=dbClients[next];
  try{
    const current=(await target.auth.getSession()).data?.session;
    if(current?.user)return true;
    if(!user?.email||!loginPassword)return false;
    const r=await target.auth.signInWithPassword({email:user.email,password:loginPassword});
    if(r.error||!r.data?.session){console.warn('OTHER_BASE_SESSION',r.error||'No session');return false}
    return true;
  }catch(e){console.warn('OTHER_BASE_SESSION',e);return false}
}
function activeBaseName(){return BASES[activeBaseKey]?.name||activeBaseKey}
function otherBaseKey(){return activeBaseKey==='bikebeat'?'odkl':'bikebeat'}
function normalizePartyName(v){return String(v||'').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'')}
async function getTransferClient(){
  const targetKey=otherBaseKey(), client=dbClients[targetKey];
  const existing=await client.auth.getSession();
  if(existing.data?.session?.user)return {client,targetKey,session:existing.data.session};
  const email=user?.email||document.getElementById('email')?.value.trim();
  if(email&&loginPassword){
    const r=await client.auth.signInWithPassword({email,password:loginPassword});
    if(!r.error&&r.data?.session)return {client,targetKey,session:r.data.session};
  }
  throw new Error(`La sesión de ${BASES[targetKey].name} no está disponible. Vuelve a iniciar sesión una sola vez en esa base para reactivarla.`);
}
function kitComponentConfig(product){
  if(!product || typeof product!=='object') return null;
  const vals=Object.values(product).filter(v=>v!==null && v!==undefined && ['string','number'].includes(typeof v));
  const fields=[product.name,product.description,product.title,product.product_name,product.product_description,product.sku,product.barcode,...vals].map(v=>String(v??'').trim()).filter(Boolean);
  const text=fields.join(' ');
  const name=String(product.name||product.title||product.product_name||'').trim();
  const sku=String(product.sku||'').trim();
  const qty=text.match(/\bQTY\s*[:：]\s*([0-9]+(?:[.,][0-9]+)?)/i);
  const component=text.match(/\bSKU\s*[:：]\s*([^\s,;]+)/i);
  const kitWord=/\bkit\b/i.test(text) || /kit\s*\d+\s*piezas/i.test(text) || /\bkit[-_ ]*\d/i.test(name) || /\bkit[-_ ]*\d/i.test(sku);
  if(!kitWord || !qty || !component) return null;
  const quantityPerKit=Number(qty[1].replace(',','.'));
  const componentSku=component[1].trim();
  if(!Number.isFinite(quantityPerKit)||quantityPerKit<=0||!componentSku) return null;
  return {quantityPerKit,componentSku};
}
function isConfiguredKit(product){return !!kitComponentConfig(product)}
// Recetas de kits virtuales configuradas en Supabase. La consulta es de solo lectura.
async function getDbKitRecipe(product){
  if(!product?.id)return null;
  const recipeResult=await supa.from('kit_recipes').select('id,active,notes').eq('kit_product_id',product.id).eq('active',true).limit(1);
  if(recipeResult.error)throw new Error('No se pudo consultar la receta del kit: '+recipeResult.error.message);
  const recipe=recipeResult.data?.[0];
  if(!recipe)return null;
  const componentResult=await supa.from('kit_recipe_components').select('component_product_id,quantity').eq('recipe_id',recipe.id);
  if(componentResult.error)throw new Error('No se pudieron consultar los componentes del kit: '+componentResult.error.message);
  if(!componentResult.data?.length)throw new Error('El kit tiene una receta activa, pero no tiene componentes configurados.');
  const ids=componentResult.data.map(c=>c.component_product_id);
  const productsResult=await supa.from('products').select('id,sku,name,stock,sale_price,purchase_price,active').in('id',ids);
  if(productsResult.error)throw new Error('No se pudieron consultar existencias de los componentes: '+productsResult.error.message);
  const byId=new Map((productsResult.data||[]).map(p=>[p.id,p]));
  const components=componentResult.data.map(c=>({product:byId.get(c.component_product_id),quantity:Number(c.quantity||0)}));
  if(components.some(c=>!c.product||c.quantity<=0))throw new Error('La receta del kit tiene un componente inexistente o una cantidad inválida.');
  return {recipe,components};
}
async function getDbKitAvailable(product){
  const recipe=await getDbKitRecipe(product);
  if(!recipe)return null;
  return Math.max(0,Math.min(...recipe.components.map(c=>Math.floor(Number(c.product.stock||0)/c.quantity))));
}

async function prepareInterbaseTransfer(product,qty,movementDate,orderRef,sourceSupplierName){
  // Nunca transferir un Kit configurado entre bases; la base activa consume el componente.
  if(isConfiguredKit(product)) return null;
  // Capturar la base de origen al comenzar para que un cambio de base durante la consulta no altere la contraparte.
  const sourceBaseKey=activeBaseKey;
  const sourceNorm=normalizePartyName(sourceSupplierName), targetKey=sourceBaseKey==='bikebeat'?'odkl':'bikebeat';
  const expectedSource=normalizePartyName(sourceBaseKey==='bikebeat'?'odkl':'bikerbeat');
  if(sourceNorm!==expectedSource)return null;
  const {client,targetKey:tk}=await getTransferClient();
  let targetProduct=null;
  if(product.sku){let r=await client.from('products').select('id,sku,barcode,name,purchase_price,stock').eq('sku',product.sku).eq('active',true).maybeSingle();if(r.data)targetProduct=r.data;}
  if(!targetProduct && product.barcode){let r=await client.from('products').select('id,sku,barcode,name,purchase_price,stock').eq('barcode',product.barcode).eq('active',true).maybeSingle();if(r.data)targetProduct=r.data;}
  if(!targetProduct){let r=await client.from('products').select('id,sku,barcode,name,purchase_price,stock').eq('name',product.name).eq('active',true).maybeSingle();if(r.data)targetProduct=r.data;}
  if(!targetProduct)throw new Error(`El producto "${product.name}" no existe en ${BASES[tk].name}. Regístralo primero en esa base.`);
  const available=Number(targetProduct.stock||0);
  if(available<qty)throw new Error(`Stock insuficiente en ${BASES[tk].name} para transferir ${qty} pieza(s). Disponible: ${available}.`);
  return {client,targetKey:tk,targetProduct,sourceBaseKey};
}
async function getCounterpartCustomer(client,sourceBaseKey=activeBaseKey){
  // En la base destino, el movimiento de salida debe quedar a nombre de la contraparte de origen.
  const destinationName=sourceBaseKey==='bikebeat'?'BikerBeat':'ODKL';
  const expected=normalizePartyName(destinationName);
  const {data,error}=await client.from('customers').select('id,name').limit(500);
  if(error)throw new Error(`No se pudo localizar el cliente/paquetería de transferencia: ${error.message}`);
  return (data||[]).find(x=>normalizePartyName(x.name)===expected)||null;
}
async function applyInterbaseTransfer(transfer,qty,movementDate,orderRef){
  const {client,targetKey,targetProduct}=transfer;
  const sourceBaseKey=transfer.sourceBaseKey||activeBaseKey;
  const {data:{session}}=await client.auth.getSession();
  if(!session?.user)throw new Error(`La sesión de ${BASES[targetKey].name} no está activa.`);
  const counterpartCustomer=await getCounterpartCustomer(client,sourceBaseKey);
  if(!counterpartCustomer)throw new Error(`No se encontró el cliente/paquetería ${sourceBaseKey==='bikebeat'?'BikerBeat':'ODKL'} en ${BASES[targetKey].name}.`);
  const row={product_id:targetProduct.id,type:'salida',quantity:qty,unit_price:Number(targetProduct.purchase_price||0),movement_date:movementDate,order_ref:orderRef,user_id:session.user.id,customer_id:counterpartCustomer.id,notes:`Transferencia de inventario hacia ${BASES[sourceBaseKey].name}`};
  const {error}=await client.from('movements').insert(row);
  if(error)throw new Error(`No se pudo debitar ${BASES[targetKey].name}: ${error.message}`);
  return true;
}

function localDate(){const d=new Date();return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`}
function dateFolioPrefix(dateStr){const parts=String(dateStr||localDate()).split('-');if(parts.length===3)return `${parts[2]}${parts[1]}${parts[0].slice(-2)}`;const d=new Date(dateStr||Date.now());return `${String(d.getDate()).padStart(2,'0')}${String(d.getMonth()+1).padStart(2,'0')}${String(d.getFullYear()).slice(-2)}`}
function canTab(id){const r=profile?.role||'consulta';if(id==='dashboard')return true;if(id==='mlListings')return r==='admin';if(id==='users')return r==='admin';if(id==='suppliers')return r==='admin'||r==='almacen';if(id==='move')return r==='admin'||r==='almacen'||r==='ventas';if(id==='returns')return r==='admin'||r==='almacen';if(id==='products')return true;if(id==='reports')return true;if(id==='cancellations')return r==='admin'||r==='consulta'||r==='ventas';return false}
function isAdminSession(){return profile?.role==='admin'}
function moneyMX(v){return '$'+Number(v||0).toLocaleString('es-MX',{minimumFractionDigits:2,maximumFractionDigits:2})}
async function calculateInventorySaleValue(){
  let offset=0,total=0,chunk=1000;
  while(true){
    const {data,error}=await supa.from('products').select('stock,sale_price').range(offset,offset+chunk-1);
    if(error)throw error;
    const rows=data||[];
    total+=rows.reduce((sum,p)=>sum+Number(p.stock||0)*Number(p.sale_price||0),0);
    if(rows.length<chunk)break;
    offset+=chunk;
  }
  return total;
}
function updateBaseLabels(){const name=activeBaseName();document.querySelectorAll('[data-base-label]').forEach(el=>{el.textContent='Base '+name});const bb=document.getElementById('baseBadge');if(bb)bb.textContent='Base '+name+' · Cambiar base'}
function applyPermissions(){const r=profile?.role||'consulta';document.querySelectorAll('[data-role-tab]').forEach(b=>b.classList.toggle('hidden',!canTab(b.dataset.roleTab)));document.querySelectorAll('.admin-only').forEach(el=>el.classList.toggle('hidden',r!=='admin'));document.querySelectorAll('.admin-only-section').forEach(el=>el.classList.toggle('hidden',r!=='admin'));document.querySelectorAll('.warehouse-edit').forEach(el=>el.classList.toggle('hidden',!(r==='admin'||r==='almacen')));document.getElementById('who').textContent=(user?.email||'')+' · '+({admin:'Administrador',almacen:'Almacén',ventas:'Ventas',consulta:'Consulta'}[r]||r);updateBaseLabels()}
function escapeMLHtml(value){return String(value??'').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]))}
document.addEventListener('DOMContentLoaded',()=>{const to=document.getElementById('mlHistTo'),from=document.getElementById('mlHistFrom');const today=mlHistLocalDate(new Date());if(to)to.value=today;if(from)from.value=today});
function mlHistLocalDate(date){const y=date.getFullYear(),m=String(date.getMonth()+1).padStart(2,'0'),d=String(date.getDate()).padStart(2,'0');return `${y}-${m}-${d}`}
function mlHistItemSummary(value){
  const items=Array.isArray(value)?value:(value&&typeof value==='object'?(Array.isArray(value.items)?value.items:[value]):[]);
  if(!items.length)return 'Sin detalle de artículos guardado';
  return items.map(it=>{
    if(!it||typeof it!=='object')return String(it);
    const sku=it.inventory_sku||it.sku||it.ml_sku||it.seller_sku||it.SKU||'SKU sin dato';
    const title=it.product_title||it.ml_title||it.title||it.name||it.description||'';
    const qty=it.quantity??it.qty??it.units??it.available_quantity??'';
    const map=it.match_method||it.mapping_status||'';
    return `${sku}${title?' · '+title:''}${qty!==''?' · Cant.: '+qty:''}${map?' · '+map:''}`;
  }).join('\n');
}
function mlHistPill(text){return `<span class="ml-status-pill">${escapeMLHtml(text||'—')}</span>`}
async function syncMercadoLibreDropoffHistory(){
  const btn=document.getElementById('mlHistSyncBtn');
  const status=document.getElementById('mlHistStatusMsg');
  const out=document.getElementById('mlHistResults');
  if(!isAdminSession()){status.textContent='Solo un administrador puede sincronizar pedidos.';return}
  if(activeBaseKey!=='bikebeat'){status.textContent='Cambia a la base Bikebeat para sincronizar pedidos Drop Off.';return}
  if(!confirm('Se consultarán pedidos recientes de Mercado Libre y se actualizará la revisión. Esta versión del procesador está en modo de simulación y no garantiza descuentos de inventario. ¿Continuar?'))return;
  btn.disabled=true;
  const oldText=btn.textContent; btn.textContent='Sincronizando…';
  status.textContent='Consultando pedidos recientes y procesando notificaciones pendientes…';
  out.innerHTML='';
  try{
    const {data,error}=await supa.functions.invoke('mercadolibre-notification-processor',{body:{}});
    if(error)throw error;
    if(!data||data.ok!==true)throw new Error(data?.error||'El procesador no devolvió una confirmación válida.');
    const diag=data.sync_diagnostic||{};
    const apiErr=Array.isArray(diag.api_errors)&&diag.api_errors.length?(' Errores API: '+diag.api_errors.join(' | ')):'';
    status.textContent=`Sincronización terminada. API: ${diag.api_orders_found??0} pedidos recientes consultados; ${diag.queued_new_or_updated??0} nuevos/actualizados en cola; ${data.processed??0} notificaciones procesadas. Modo: ${data.mode||'sin dato'}. El procesador actual no confirma descuentos reales.${apiErr}`;
    await loadMercadoLibreDropoffHistory();
  }catch(e){
    console.error('Drop Off history sync failed',e);
    status.textContent='No se pudo sincronizar: '+(e?.message||String(e));
    out.innerHTML=`<div class="card" style="padding:10px"><strong>Falló la sincronización</strong><p>${escapeMLHtml(e?.message||String(e))}</p><p class="muted">No se debe asumir que se guardaron los pedidos ni que se descontó inventario.</p></div>`;
  }finally{btn.disabled=false;btn.textContent=oldText}
}
async function loadMercadoLibreDropoffHistory(){
  const btn=document.getElementById('mlHistLoadBtn'),status=document.getElementById('mlHistStatusMsg'),out=document.getElementById('mlHistResults'),metrics=document.getElementById('mlHistMetrics');
  if(!isAdminSession()){status.textContent='Solo un administrador puede consultar este historial.';return}
  if(activeBaseKey!=='bikebeat'){status.textContent='Cambia a la base Bikebeat para consultar los pedidos Drop Off.';return}
  const from=document.getElementById('mlHistFrom')?.value||'',to=document.getElementById('mlHistTo')?.value||'',filter=document.getElementById('mlHistStatus')?.value||'';
  if(from&&to&&from>to){status.textContent='La fecha inicial no puede ser posterior a la fecha final.';return}
  btn.disabled=true;status.textContent='Consultando historial guardado en Supabase…';out.innerHTML='';metrics.innerHTML='';
  try{
    let q=supa.from('mercadolibre_bikebeat_dropoff_history').select('base_key,seller_id,order_id,order_status,shipment_id,pack_id,logistic_type,shipment_status,stock_action,outbound_movement_id,reversal_movement_id,cancellation_confirmed_at,warehouse_return_confirmed_at,notes,raw_status,last_checked_at,created_at,updated_at,inventory_result,error_reason,order_date,items_detail').order('updated_at',{ascending:false}).limit(1000);
    const {data,error}=await q;if(error)throw error;
    const normalizeMLResult=value=>String(value||'').normalize('NFD').replace(/[\\u0300-\\u036f]/g,'').toLowerCase().replace(/\\s+/g,' ').trim();
    const resultAliases={
      'Descuento registrado':['descuento registrado','outbound_recorded','stock descontado','salida registrada'],
      'Pendiente de descuento':['pendiente de descuento','outbound_pending','pending','pendiente'],
      'Requiere revisión manual':['requiere revision manual','manual_review','review','revision manual'],
      'Cancelado sin descuento':['cancelado sin descuento','cancelled_no_stock_change','canceled_no_stock_change'],
      'Cancelado: revisar devolución de stock':['cancelado: revisar devolucion de stock','cancelled_review_return','canceled_review_return'],
      'Sin cambio de inventario':['sin cambio de inventario','no_stock_change','sin cambio'],
      'Full excluido':['full excluido','full_excluded','excluded_full']
    };
    const rows=(data||[]).filter(r=>{
      const rawDate=r.order_date||r.created_at||r.updated_at||'';const date=String(rawDate).slice(0,10);
      const normalized=normalizeMLResult(r.inventory_result);
      const allowed=filter?(resultAliases[filter]||[filter]).map(normalizeMLResult):[];
      return (!from||(date&&date>=from))&&(!to||(date&&date<=to))&&(!filter||allowed.includes(normalized));
    });
    const all=data||[];
    const counts=[['Pedidos encontrados',rows.length],['Descuento registrado',rows.filter(r=>r.inventory_result==='Descuento registrado').length],['Pendientes',rows.filter(r=>r.inventory_result==='Pendiente de descuento').length],['Revisión manual',rows.filter(r=>r.inventory_result==='Requiere revisión manual').length],['Cancelados sin descuento',rows.filter(r=>r.inventory_result==='Cancelado sin descuento').length],['Revisar devolución',rows.filter(r=>r.inventory_result==='Cancelado: revisar devolución de stock').length]];
    metrics.innerHTML=counts.map(([label,n])=>`<div class="card" style="margin:0;padding:10px"><div class="muted">${escapeMLHtml(label)}</div><div class="metric" style="font-size:22px">${Number(n).toLocaleString('es-MX')}</div></div>`).join('');
    if(!rows.length){out.innerHTML='<p class="muted">No hay pedidos que coincidan con las fechas y el resultado seleccionados.</p>';status.textContent=`Consulta terminada. ${all.length} registro(s) leídos.`;return}
    const tableRows=rows.map((r,i)=>{
      const rawDate=r.order_date||r.created_at||r.updated_at||'';
      const items=mlHistItemSummary(r.items_detail);
      const raw=r.raw_status||{};
      const identifiers=raw.order_identifier_diagnostics||{};
      const related=Array.isArray(raw.related_orders)?raw.related_orders:[];
      const relatedPack=related.find(x=>x?.pack_id && String(x.order_id||'')===String(r.order_id||''))?.pack_id || related.find(x=>x?.pack_id)?.pack_id || '';
      const displayedPack=r.pack_id||raw.pack_id||identifiers.pack_id||relatedPack||'—';
      const err=r.error_reason||((r.stock_action==='manual_review'||r.stock_action==='review'||r.stock_action==='outbound_pending'||r.stock_action==='mapping_pending')?r.notes:'')||'—';
      const detail={order_id:r.order_id,pack_id:displayedPack,shipment_id:r.shipment_id,order_status:r.order_status,logistic_type:r.logistic_type,shipment_status:r.shipment_status,stock_action:r.stock_action,inventory_result:r.inventory_result,outbound_movement_id:r.outbound_movement_id,reversal_movement_id:r.reversal_movement_id,cancellation_confirmed_at:r.cancellation_confirmed_at,warehouse_return_confirmed_at:r.warehouse_return_confirmed_at,items_detail:r.items_detail,raw_status:r.raw_status,notes:r.notes};
      const detailHtml=`<details><summary>Ver detalle</summary><pre class="ml-hist-detail">${escapeMLHtml(JSON.stringify(detail,null,2))}</pre></details>`;
      return `<tr><td>${escapeMLHtml(String(rawDate).replace('T',' ').slice(0,19)||'—')}</td><td><strong>${escapeMLHtml(r.order_id||'—')}</strong></td><td>${escapeMLHtml(displayedPack)}</td><td>${mlHistPill(r.order_status)}</td><td>${mlHistPill([r.shipment_status||'—',r.raw_status?.shipment_substatus||r.raw_status?.substatus||''].filter(Boolean).join(' · '))}</td><td><div class="ml-hist-detail">${escapeMLHtml(items)}</div></td><td>${mlHistPill(r.inventory_result)}</td><td>${escapeMLHtml(err)}</td><td>${detailHtml}</td></tr>`;
    }).join('');
    out.innerHTML=`<div class="ml-history-scroll"><table><thead><tr><th>Fecha</th><th>Pedido</th><th>Paquete</th><th>Envío</th><th>Estado del pedido</th><th>Estado / subestado del envío</th><th>Producto / SKU / cantidad</th><th>Resultado de inventario</th><th>Error / observación</th><th>Acción</th></tr></thead><tbody>${tableRows}</tbody></table></div><p class="muted">Mostrando ${rows.length} pedido(s). La acción disponible permite revisar el detalle; no reintenta descuentos ni devuelve existencias.</p>`;
    status.textContent=`Consulta terminada: ${rows.length} pedido(s) mostrados de ${all.length} registro(s) cargados.`;
  }catch(e){console.error('ML DROPOFF HISTORY',e);status.textContent='No se pudo consultar la vista del historial: '+(e?.message||String(e));out.innerHTML='<p class="muted">Verifica que la vista esté publicada y que el usuario tenga permisos de lectura en Supabase.</p>'}
  finally{btn.disabled=false}
}

async function lookupMercadoLibreDirect(){
  const btn=document.getElementById('mlLookupBtn'),status=document.getElementById('mlLookupStatus'),out=document.getElementById('mlLookupResults');
  const lookupType=document.getElementById('mlLookupType')?.value||'pack';
  const lookupId=(document.getElementById('mlLookupId')?.value||'').trim();
  if(!isAdminSession()){status.textContent='Solo un administrador puede consultar la API.';return}
  if(activeBaseKey!=='bikebeat'){status.textContent='Cambia a la base Bikebeat para consultar Mercado Libre.';return}
  if(!/^\d{6,25}$/.test(lookupId)){status.textContent='Escribe un identificador numérico válido.';return}
  btn.disabled=true;status.textContent='Consultando la API de Mercado Libre en modo de solo lectura…';out.innerHTML='';
  try{
    const {data,error}=await supa.functions.invoke('mercadolibre-orders-test',{body:{direct_lookup:true,lookup_type:lookupType,lookup_id:lookupId}});
    if(error)throw error;
    if(!data||!data.ok)throw new Error(data?.detail||data?.error||'No se pudo consultar el identificador');
    const orderSummary=Array.isArray(data.order)?data.order:(data.order?[data.order]:[]);
    const orderHtml=orderSummary.length?orderSummary.map(o=>`<div class="card" style="padding:10px;margin:8px 0"><strong>Pedido API: ${escapeMLHtml(o.id||'—')}</strong><br>Paquete: ${escapeMLHtml(o.pack_id||'—')} · Estado: ${escapeMLHtml(o.status||'—')}<br>Envío: ${escapeMLHtml(o.shipping_id||'—')}<br><small>Creado: ${escapeMLHtml(o.date_created||'—')} · Actualizado: ${escapeMLHtml(o.last_updated||'—')}</small>${(o.items||[]).map(it=>`<hr><strong>${escapeMLHtml(it.title||'Artículo')}</strong><br><small>SKU: ${escapeMLHtml(it.seller_sku||'—')} · Item: ${escapeMLHtml(it.item_id||'—')} · Cantidad: ${escapeMLHtml(it.quantity??'—')} · Precio unitario: ${escapeMLHtml(it.unit_price??'—')}</small>`).join('')}</div>`).join(''):'<p class="muted">La API no devolvió un pedido identificable para esta consulta.</p>';
    const sh=data.shipment;
    const shipmentHtml=sh?`<div class="card" style="padding:10px;margin:8px 0"><strong>Detalle del envío ${escapeMLHtml(sh.id||'—')}</strong><br>Estado: <strong>${escapeMLHtml(sh.status||'—')}</strong> · Subestado: <strong>${escapeMLHtml(sh.substatus||'—')}</strong><br>Logística: ${escapeMLHtml(sh.logistic_type||'—')}<br>Última actualización: ${escapeMLHtml(sh.last_updated||'—')}<br>Tracking: ${escapeMLHtml(sh.tracking_number||'—')}</div>`:'';
    const packHtml=data.pack?`<div class="card" style="padding:10px;margin:8px 0"><strong>Detalle del paquete</strong><pre style="white-space:pre-wrap;overflow-wrap:anywhere">${escapeMLHtml(JSON.stringify(data.pack,null,2))}</pre></div>`:'';
    const callsHtml=(data.calls||[]).map(c=>`<tr><td>${escapeMLHtml(c.kind)}</td><td>${escapeMLHtml(c.http_status??'—')}</td><td>${c.ok?'Correcto':'Error'}</td><td>${escapeMLHtml(c.error||'—')}</td></tr>`).join('');
    out.innerHTML=`<h4>Resultado de consulta directa</h4><p class="muted">Tipo: ${escapeMLHtml(data.lookup_type)} · Identificador: ${escapeMLHtml(data.lookup_id)} · Vendedor: ${escapeMLHtml(data.seller_id)}</p>${shipmentHtml}${orderHtml}${packHtml}<h4>Consultas HTTP</h4><table><thead><tr><th>Consulta</th><th>HTTP</th><th>Resultado</th><th>Detalle</th></tr></thead><tbody>${callsHtml}</tbody></table><details style="margin-top:10px"><summary>Ver respuesta JSON resumida</summary><pre style="white-space:pre-wrap;overflow-wrap:anywhere;max-height:420px;overflow:auto">${escapeMLHtml(JSON.stringify(data,null,2))}</pre></details>`;
    status.textContent='Consulta terminada. Solo lectura; no se modificó inventario.';
  }catch(e){status.textContent='Error: '+(e?.message||String(e));out.innerHTML=''}
  finally{btn.disabled=false}
}
async function testMercadoLibreOrders(){
  const btn=document.getElementById('mlTestBtn'),status=document.getElementById('mlTestStatus'),results=document.getElementById('mlTestResults');
  if(!isAdminSession()){status.textContent='Solo un administrador puede ejecutar esta prueba.';return}
  if(activeBaseKey!=='bikebeat'){status.textContent='Cambia a la base Bikebeat para probar esta conexión.';return}
  btn.disabled=true;status.textContent='Consultando pedidos…';results.innerHTML='';
  try{
    const {data,error}=await supa.functions.invoke('mercadolibre-orders-test',{body:{}});
    if(error)throw error;
    if(!data||!data.ok)throw new Error(data?.detail||data?.error||'No se pudo consultar Mercado Libre');
    status.textContent=`Consulta correcta: ${data.returned} pedido(s) · solo lectura`;
    const classLabel=o=>({full:'FULL · No descontar de nuevo',warehouse_candidate:'No Full · revisar salida de almacén',cancelled:'Cancelado · no descontar',needs_review:'Pendiente de identificar · no mover'})[o.classification]||'Pendiente de identificar · no mover';
    const rows=(data.orders||[]).map(o=>`<tr><td>${escapeMLHtml(o.id)}</td><td>${escapeMLHtml(o.status)}</td><td>${escapeMLHtml(o.date_created?new Date(o.date_created).toLocaleString('es-MX'):'—')}</td><td>${escapeMLHtml(o.total_amount??'—')} ${escapeMLHtml(o.currency_id||'')}</td><td>${escapeMLHtml(classLabel(o))}<br><small>Logística: ${escapeMLHtml(o.logistic_type||'No identificada')} · Envío: ${escapeMLHtml(o.shipment_id||'—')}</small><br><small>Estado del envío: ${escapeMLHtml(o.shipment_status||'—')} · Subestado: ${escapeMLHtml(o.shipment_substatus||o.shipment_sub_status||'—')}</small><br><small>Pedidos relacionados por envío: ${Array.isArray(o.related_orders)&&o.related_orders.length?o.related_orders.map(ro=>`${escapeMLHtml(ro.order_id||ro.id||'Pedido sin ID')}${ro.pack_id?` · Paquete: ${escapeMLHtml(ro.pack_id)}`:''}`).join(' | '):escapeMLHtml(o.related_orders_error||'Sin relación devuelta por la API')}</small>${o.related_orders_http_status!=null?`<br><small>HTTP envío→pedidos: ${escapeMLHtml(o.related_orders_http_status)}</small>`:''}${o.order_shipments_http_status!=null?`<br><small>HTTP pedido→envíos: ${escapeMLHtml(o.order_shipments_http_status)}</small>`:''}${o.relation_diagnostic?`<br><small>${escapeMLHtml(o.relation_diagnostic)}</small>`:''}${o.related_orders_error?`<br><small>Error de relación: ${escapeMLHtml(o.related_orders_error)}</small>`:''}<br><small>${escapeMLHtml(o.classification_reason||'No generar movimiento hasta validar.')}</small></td><td>${(o.items||[]).map(it=>`${escapeMLHtml(it.title||it.item_id)}<br><small>SKU: ${escapeMLHtml(it.seller_sku||'No informado')} · Cant.: ${escapeMLHtml(it.quantity??'—')}</small>`).join('<hr>')||'—'}</td></tr>`).join('');
    const sum=data.summary||{};
    results.innerHTML=`<p class="muted">Vendedor: ${escapeMLHtml(data.seller_id??'—')}. Modo de solo lectura: ninguna categoría genera movimientos automáticos.</p><p><strong>Clasificación de prueba:</strong> Full: ${escapeMLHtml(sum.full??0)} · No Full candidato: ${escapeMLHtml(sum.warehouse_candidate??0)} · Cancelados: ${escapeMLHtml(sum.cancelled??0)} · Pendientes de revisar: ${escapeMLHtml(sum.needs_review??0)}</p>${rows?`<table style="width:100%;border-collapse:collapse"><thead><tr><th style="text-align:left;padding:8px">Pedido</th><th style="text-align:left;padding:8px">Estado</th><th style="text-align:left;padding:8px">Fecha</th><th style="text-align:left;padding:8px">Total</th><th style="text-align:left;padding:8px">Clasificación</th><th style="text-align:left;padding:8px">Productos / SKU</th></tr></thead><tbody>${rows}</tbody></table>`:'<p>No se devolvieron pedidos recientes.</p>'}<details style="margin-top:12px"><summary>Diagnóstico técnico de la consulta directa</summary><p class="muted">Respuesta completa recibida de mercadolibre-orders-test. No incluye credenciales de sesión del navegador.</p><pre style="white-space:pre-wrap;overflow-wrap:anywhere;max-height:420px;overflow:auto">${escapeMLHtml(JSON.stringify(data,null,2))}</pre></details>`;
  }catch(e){console.error('Mercado Libre test failed',e);const detail={message:e?.message||String(e),name:e?.name||'Error',context:e?.context||null};status.textContent='Falló la consulta de pedidos. Abre el diagnóstico técnico para ver el detalle.';results.innerHTML=`<div class="card" style="padding:10px"><strong>No se pudo completar la consulta</strong><p>${escapeMLHtml(detail.message)}</p><details open><summary>Detalle técnico del error</summary><pre style="white-space:pre-wrap;overflow-wrap:anywhere">${escapeMLHtml(JSON.stringify(detail,null,2))}</pre></details></div>`}
  finally{btn.disabled=false}
}
async function processMercadoLibreNotifications(){
  const btn=document.getElementById('mlProcessBtn'),status=document.getElementById('mlTestStatus'),out=document.getElementById('mlProcessResults');
  if(!isAdminSession()){status.textContent='Solo un administrador puede procesar la simulación.';return}
  if(activeBaseKey!=='bikebeat'){status.textContent='Cambia a la base Bikebeat para ejecutar esta prueba.';return}
  btn.disabled=true;status.textContent='Analizando notificaciones pendientes en modo simulación…';out.innerHTML='';
  try{
    const {data,error}=await supa.functions.invoke('mercadolibre-notification-processor',{body:{}});
    if(error)throw error;
    if(!data||!data.ok)throw new Error(data?.error||'No se pudo procesar la simulación');
    status.textContent=`Simulación terminada: ${data.processed} notificación(es) analizada(s). Inventario sin cambios.`;
    // A notification is an event, not a sale. Group repeated notifications by order ID for display.
    const byOrder=new Map();
    (data.results||[]).forEach(r=>{
      const key=String(r.order_id||('notification-'+r.notification_id));
      const prev=byOrder.get(key);
      if(!prev || (r.item_matches||[]).length>(prev.item_matches||[]).length) byOrder.set(key,{...r,notification_count:(prev?.notification_count||0)+1});
      else prev.notification_count=(prev.notification_count||1)+1;
    });
    const grouped=[...byOrder.values()];
    const rows=grouped.map(r=>{
      const matches=(r.item_matches||[]).map(it=>`<div><strong>${escapeMLHtml(it.ml_title||it.ml_item_id||'Artículo')}</strong><br><small>SKU ML: ${escapeMLHtml(it.ml_sku||'No informado')} → SKU Inventario: ${escapeMLHtml(it.inventory_sku||'Sin coincidencia')} · ${escapeMLHtml(it.inventory_product_name||'')} · Cantidad: ${escapeMLHtml(it.quantity??'—')} · Método: ${escapeMLHtml(it.match_method||'—')}</small><br><button type="button" class="ghost" style="margin-top:5px" data-seller="${escapeMLHtml(r.seller_id||'155121724')}" data-item="${escapeMLHtml(it.ml_item_id||'')}" data-sku="${escapeMLHtml(it.ml_sku||'')}" data-title="${escapeMLHtml(it.ml_title||'')}" onclick="openSkuMapping(this)">${it.match_method==='verified_mapping'?'Cambiar equivalencia':'Confirmar producto'}</button></div>`).join('<hr>');
      const eventCount=r.notification_count||1;
      const related=Array.isArray(r.related_orders)?r.related_orders:[];
      const diag=r.order_identifier_diagnostics||{};
      const relatedLabel=related.length?related.map(ro=>`Pedido relacionado: ${escapeMLHtml(ro.order_id||'—')}${ro.pack_id?` · Paquete: ${escapeMLHtml(ro.pack_id)}`:''}`).join('<br>'):(diag.pack_id?`Paquete detectado en pedido: ${escapeMLHtml(diag.pack_id)}`:'No se obtuvo relación de paquete/pedidos');
      const diagnosticLines=[
        r.pack_id?`Paquete API: ${r.pack_id}`:'',
        r.shipment_substatus?`Subestado API: ${r.shipment_substatus}`:'',
        r.history_refresh_at?`Última consulta: ${r.history_refresh_at}`:'',
        r.history_refresh_diagnostic?`Diagnóstico de actualización: ${r.history_refresh_diagnostic}`:'',
        r.relation_source?`Origen relación: ${r.relation_source}`:'',
        r.related_orders_http_status!=null?`HTTP envío→pedidos: ${r.related_orders_http_status}`:'',
        r.order_shipments_http_status!=null?`HTTP pedido→envíos: ${r.order_shipments_http_status}`:'',
        r.relation_diagnostic||'',
        r.relation_api_error?`Error envío→pedidos: ${r.relation_api_error}`:'',
        r.order_shipments_api_error?`Error pedido→envíos: ${r.order_shipments_api_error}`:'',
        r.shipment_detail_error?`Error detalle envío: ${r.shipment_detail_error}`:'',
        diag.order_id?`ID pedido API: ${diag.order_id}`:'',
        diag.pack_id?`Pack ID del pedido: ${diag.pack_id}`:'',
        diag.item_pack_ids?.length?`Pack ID de artículos: ${diag.item_pack_ids.join(', ')}`:'',
        diag.shipping_id?`Shipping ID del pedido: ${diag.shipping_id}`:''
      ].filter(Boolean).map(x=>`<small>${escapeMLHtml(x)}</small>`).join('<br>');
      return `<tr><td><div class="ml-order-id">${escapeMLHtml(r.order_id||r.notification_id||'—')}</div><small>${eventCount} notificación(es)</small><small class="ml-diagnostic">Envío: ${escapeMLHtml(r.shipment_id||'—')}</small><small class="ml-diagnostic">Paquete: ${escapeMLHtml(r.pack_id||diag.pack_id||'—')}</small><small class="ml-diagnostic">${relatedLabel}</small>${diagnosticLines?`<div class="ml-diagnostic">${diagnosticLines}</div>`:''}</td><td>${escapeMLHtml(r.order_status||r.result||'—')}</td><td><strong>${escapeMLHtml(r.logistic_type||'No identificada')}</strong><small class="ml-diagnostic">Estado: ${escapeMLHtml(r.shipment_status||'—')}</small><small class="ml-diagnostic">Subestado: ${escapeMLHtml(r.shipment_substatus||'—')}</small></td><td><strong>${escapeMLHtml(r.stock_action||'—')}</strong><small class="ml-diagnostic">${escapeMLHtml(r.notes||'')}</small></td><td>${matches||'Sin detalle de artículos'}</td></tr>`;
    }).join('');
    out.innerHTML=`<h4>${data.history?'Historial de pedidos y SKU':'Resultado de simulación SKU'}</h4><p class="muted">${data.history?`No había notificaciones nuevas. Se muestran ${escapeMLHtml(grouped.length)} pedido(s) guardados en el historial.`:`Se analizaron ${escapeMLHtml(data.processed||0)} notificación(es), agrupadas en ${escapeMLHtml(grouped.length)} pedido(s) únicos. Las notificaciones repetidas se muestran juntas; no equivalen a ventas adicionales.`} No se registraron movimientos ni se modificó stock. Las coincidencias exactas son candidatas y deben verificarse antes de autorizar movimientos.</p>${data.sync_diagnostic?`<div class="card" style="padding:12px;margin:10px 0"><h4>Diagnóstico de sincronización reciente</h4><p>Conexiones: <strong>${escapeMLHtml(data.sync_diagnostic.connections_found??'—')}</strong> · Consultas a API: <strong>${escapeMLHtml(data.sync_diagnostic.api_requests??'—')}</strong> · HTTP: <strong>${escapeMLHtml((data.sync_diagnostic.api_http_statuses||[]).join(', ')||'Sin consulta')}</strong></p><p>Pedidos encontrados por consulta reciente: <strong>${escapeMLHtml(data.sync_diagnostic.api_orders_found??'—')}</strong> · Ya en cola: <strong>${escapeMLHtml(data.sync_diagnostic.already_queued??'—')}</strong> · Nuevos/en cola: <strong>${escapeMLHtml(data.sync_diagnostic.queued_new_or_updated??'—')}</strong></p>${data.sync_diagnostic.connection_query_error?`<p><strong>Error consultando conexiones:</strong> ${escapeMLHtml(data.sync_diagnostic.connection_query_error)}</p>`:''}${(data.sync_diagnostic.api_errors||[]).length?`<p><strong>Errores API:</strong> ${escapeMLHtml(data.sync_diagnostic.api_errors.join(' | '))}</p>`:''}${(data.sync_diagnostic.insert_errors||[]).length?`<p><strong>Errores al poner en cola:</strong> ${escapeMLHtml(data.sync_diagnostic.insert_errors.join(' | '))}</p>`:''}<details><summary>Ver JSON de sincronización</summary><pre style="white-space:pre-wrap;overflow-wrap:anywhere">${escapeMLHtml(JSON.stringify(data.sync_diagnostic,null,2))}</pre></details></div>`:`<p class="muted">El servidor no devolvió el bloque sync_diagnostic; revisa la versión de la función desplegada.</p>`}${rows?`<div class="ml-history-scroll"><table class="ml-history-table"><thead><tr><th>Pedido / envío / paquete</th><th>Estado pedido</th><th>Logística y estado del envío</th><th>Acción propuesta</th><th>Relación SKU</th></tr></thead><tbody>${rows}</tbody></table></div>`:'<p>No hay notificaciones nuevas ni pedidos guardados en el historial todavía.</p>'}<details style="margin-top:12px"><summary>Diagnóstico técnico de notificaciones</summary><p class="muted">Respuesta completa de mercadolibre-notification-processor. Esta operación sigue siendo simulación y no reintenta ni modifica inventario.</p><pre style="white-space:pre-wrap;overflow-wrap:anywhere;max-height:420px;overflow:auto">${escapeMLHtml(JSON.stringify(data,null,2))}</pre></details>`;
  }catch(e){console.error('Mercado Libre notification dry-run failed',e);const detail={message:e?.message||String(e),name:e?.name||'Error',context:e?.context||null};status.textContent='No se pudo completar la simulación. Abre el detalle técnico para revisar el error.';out.innerHTML=`<div class="card" style="padding:10px"><strong>Falló el análisis de notificaciones</strong><p>${escapeMLHtml(detail.message)}</p><details open><summary>Detalle técnico del error</summary><pre style="white-space:pre-wrap;overflow-wrap:anywhere">${escapeMLHtml(JSON.stringify(detail,null,2))}</pre></details></div>`}
  finally{btn.disabled=false}
}
let cancellationRowsCache=[];
function cancellationLocalDate(value){if(!value)return '';const d=new Date(value);if(Number.isNaN(d.getTime()))return String(value).slice(0,10);return new Intl.DateTimeFormat('en-CA',{timeZone:'America/Mexico_City',year:'numeric',month:'2-digit',day:'2-digit'}).format(d)}
function cancellationTimestamp(r){return r.cancellation_confirmed_at||r.raw_status?.order_updated_at||r.raw_status?.shipment_updated_at||r.updated_at||r.created_at||''}
function cancellationIsDropoff(r){return String(r.logistic_type||r.raw_status?.logistic_type||'').toLowerCase()==='xd_drop_off'}
function cancellationIsCancelled(r){return String(r.order_status||'').toLowerCase()==='cancelled'||String(r.shipment_status||'').toLowerCase()==='cancelled'||!!r.cancellation_confirmed_at}
async function getTodayMercadoLibreCancellations(){const client=dbClients.bikebeat||supa;const {data,error}=await client.from('mercadolibre_bikebeat_dropoff_history').select('base_key,seller_id,order_id,order_status,shipment_id,pack_id,logistic_type,shipment_status,cancellation_confirmed_at,created_at,updated_at,order_date,items_detail,raw_status,inventory_result,error_reason').eq('base_key','bikebeat').eq('seller_id','155121724').order('updated_at',{ascending:false}).limit(2000);if(error)throw error;return (data||[]).filter(r=>cancellationIsCancelled(r)&&cancellationIsDropoff(r)&&cancellationLocalDate(cancellationTimestamp(r))===localDate())}
async function refreshDashboardCancellationCount(){const set=(id,v)=>{const el=document.getElementById(id);if(el)el.textContent=v};try{const rows=await getTodayMercadoLibreCancellations();set('nCancelled',rows.length);set('nCancelledBreakdown',`ML Drop Off: ${rows.length} · Amazon/TikTok/Shein: pendiente de conexión`)}catch(e){console.warn('DASH_CANCELLATIONS',e);set('nCancelled','—');set('nCancelledBreakdown','No se pudo consultar cancelaciones')}}
async function loadCancellations(){const status=document.getElementById('cancelStatus'),out=document.getElementById('cancelRows'),metrics=document.getElementById('cancelMetrics');if(!status||!out)return;const from=document.getElementById('cancelFrom'),to=document.getElementById('cancelTo');const today=localDate();if(from&&!from.value)from.value=today;if(to&&!to.value)to.value=today;status.textContent='Consultando cancelaciones…';out.innerHTML='';try{const client=dbClients.bikebeat||supa;const {data,error}=await client.from('mercadolibre_bikebeat_dropoff_history').select('base_key,seller_id,order_id,order_status,shipment_id,pack_id,logistic_type,shipment_status,cancellation_confirmed_at,created_at,updated_at,order_date,items_detail,raw_status,inventory_result,error_reason').eq('base_key','bikebeat').eq('seller_id','155121724').order('updated_at',{ascending:false}).limit(2000);if(error)throw error;const all=(data||[]).filter(r=>cancellationIsCancelled(r)&&cancellationIsDropoff(r));const platform=document.getElementById('cancelPlatform')?.value||'all';const f=from?.value||'',t=to?.value||'';cancellationRowsCache=all.filter(r=>{const d=cancellationLocalDate(cancellationTimestamp(r));return (!f||d>=f)&&(!t||d<=t)&&(platform==='all'||platform==='mercadolibre')});renderCancellations();const todayRows=all.filter(r=>cancellationLocalDate(cancellationTimestamp(r))===today);if(metrics)metrics.innerHTML=[['Cancelaciones filtradas',cancellationRowsCache.length],['Mercado Libre Drop Off',cancellationRowsCache.length],['Amazon','Sin conexión'],['TikTok','Sin conexión'],['Shein','Sin conexión']].map(([a,b])=>`<div class="card" style="margin:0;padding:10px"><div class="muted">${a}</div><div class="metric" style="font-size:21px">${b}</div></div>`).join('');status.textContent=`Consulta terminada. ${cancellationRowsCache.length} cancelación(es) de Mercado Libre Drop Off. Hoy: ${todayRows.length}. Las otras plataformas aún no envían datos a este módulo.`}catch(e){console.error('CANCELLATIONS_LOAD',e);status.textContent='No se pudieron consultar las cancelaciones: '+(e?.message||String(e));out.innerHTML='<p class="muted">Verifica permisos de lectura en el historial de Mercado Libre.</p>'}}
function renderCancellations(){const out=document.getElementById('cancelRows');if(!out)return;const q=(document.getElementById('cancelSearch')?.value||'').trim().toLowerCase();const rows=cancellationRowsCache.filter(r=>{const items=Array.isArray(r.items_detail)?r.items_detail:[];const text=[r.order_id,r.shipment_id,r.pack_id,...items.flatMap(x=>[x.ml_sku,x.inventory_sku,x.ml_title,x.inventory_product_name])].join(' ').toLowerCase();return !q||text.includes(q)});if(!rows.length){out.innerHTML='<p class="muted">No hay cancelaciones que coincidan con los filtros.</p>';return}out.innerHTML=`<div class="ml-history-scroll"><table class="table"><thead><tr><th>Fecha cancelación/detección</th><th>Plataforma</th><th>Pedido</th><th>Envío</th><th>Paquete</th><th>SKU / producto</th><th>Cantidad</th><th>Estado</th></tr></thead><tbody>${rows.map(r=>{const items=Array.isArray(r.items_detail)?r.items_detail:[];const products=items.map(x=>`${x.inventory_sku||x.ml_sku||'—'} · ${x.inventory_product_name||x.ml_title||'Producto'}`).join('<br>')||'Sin detalle';const qty=items.reduce((n,x)=>n+Number(x.quantity||0),0);return `<tr><td>${escapeMLHtml(String(cancellationTimestamp(r)).replace('T',' ').slice(0,19))}</td><td>Mercado Libre · Drop Off</td><td>${escapeMLHtml(r.order_id||'—')}</td><td>${escapeMLHtml(r.shipment_id||'—')}</td><td>${escapeMLHtml(r.pack_id||'—')}</td><td>${products}</td><td>${qty}</td><td>Cancelado</td></tr>`}).join('')}</tbody></table></div><p class="muted">${rows.length} registro(s). Este módulo es de consulta y exportación; no modifica existencias ni movimientos.</p>`}
function exportCancellationsExcel(){if(!cancellationRowsCache.length){alert('No hay cancelaciones para exportar.');return}if(!window.XLSX){alert('No está disponible el componente de Excel.');return}const rows=cancellationRowsCache.map(r=>{const items=Array.isArray(r.items_detail)?r.items_detail:[];return {'Fecha cancelación/detección':cancellationTimestamp(r),'Plataforma':'Mercado Libre','Logística':'Drop Off','Pedido':r.order_id||'','Envío':r.shipment_id||'','Paquete':r.pack_id||'','SKU':items.map(x=>x.inventory_sku||x.ml_sku||'').join(', '),'Producto':items.map(x=>x.inventory_product_name||x.ml_title||'').join(', '),'Cantidad':items.reduce((n,x)=>n+Number(x.quantity||0),0),'Estado':'Cancelado','Resultado inventario':r.inventory_result||'','Observación':r.error_reason||''}});const ws=XLSX.utils.json_to_sheet(rows);const wb=XLSX.utils.book_new();XLSX.utils.book_append_sheet(wb,ws,'Cancelaciones');XLSX.writeFile(wb,`Cancelaciones_${localDate()}.xlsx`)}
document.addEventListener('DOMContentLoaded',()=>{const d=localDate();['cancelFrom','cancelTo'].forEach(id=>{const el=document.getElementById(id);if(el&&!el.value)el.value=d})});

let tiktokControlledPreview = null;
async function callTikTokControlledTest(action){
  if(!isAdminSession()) throw new Error('Solo un administrador puede ejecutar esta prueba.');
  if(activeBaseKey!=='bikebeat') throw new Error('Cambia a la base Bikebeat antes de continuar.');
  const {data:{session},error:sessionError}=await supa.auth.getSession();
  if(sessionError||!session?.access_token) throw new Error('La sesión no está vigente. Cierra sesión e inicia nuevamente.');
  const response=await fetch(CFG.url+'/functions/v1/tiktok-inventory-admin-control',{
    method:'POST',mode:'cors',cache:'no-store',
    headers:{'Content-Type':'application/json','Authorization':'Bearer '+session.access_token,'apikey':CFG.key},
    body:JSON.stringify({action,sku:'BCBLGUDPG',...(action==='apply_one'?{confirm:'APLICAR BCBLGUDPG'}:{})})
  });
  const data=await response.json().catch(()=>({ok:false,error:'Respuesta no válida del servidor'}));
  if(!response.ok||data?.ok!==true) throw new Error(data?.detail||data?.message||data?.error||('Error HTTP '+response.status));
  return data;
}
function renderTikTokControlledResult(data){
  const out=document.getElementById('tiktokControlledResults');
  if(!out)return;
  const rows=Array.isArray(data.preview)?data.preview:[];
  const warehouse=data.warehouse||{};
  const htmlRows=rows.map(x=>'<tr><td>'+escapeMLHtml(x.sku||'BCBLGUDPG')+'</td><td>'+escapeMLHtml(x.parts?.map(p=>p.sku+': BIKEBEAT '+p.bikebeat+', ODKL '+p.odkl).join(' · ')||'—')+'</td><td><b>'+escapeMLHtml(x.current??'—')+'</b></td><td><b>'+escapeMLHtml(x.target??'—')+'</b></td><td>'+((x.changed===true)?'Sí':'No')+'</td></tr>').join('');
  out.innerHTML='<div class="status">Almacén validado: '+escapeMLHtml(warehouse.name||'BIKERBEAT')+' · '+escapeMLHtml(warehouse.type||'SALES_WAREHOUSE')+'</div>'+
    (rows.length?'<div class="ml-history-scroll"><table class="table"><thead><tr><th>SKU</th><th>Origen del cálculo</th><th>Stock actual TikTok</th><th>Stock calculado</th><th>Requiere cambio</th></tr></thead><tbody>'+htmlRows+'</tbody></table></div>':'<p class="muted">No hay una diferencia que actualizar para BCBLGUDPG, o la API no devolvió una fila de vista previa.</p>')+
    (data.updates?.length?'<pre style="white-space:pre-wrap;overflow-wrap:anywhere">'+escapeMLHtml(JSON.stringify(data.updates,null,2))+'</pre>':'');
}
async function previewTikTokControlledSku(){
  const btn=document.getElementById('tiktokControlledPreviewBtn'),apply=document.getElementById('tiktokControlledApplyBtn'),status=document.getElementById('tiktokControlledStatus'),out=document.getElementById('tiktokControlledResults');
  if(!btn||!status)return;
  btn.disabled=true;apply.disabled=true;tiktokControlledPreview=null;status.textContent='Consultando inventario BIKEBEAT + ODKL y disponibilidad actual en TikTok…';out.innerHTML='';
  try{
    const data=await callTikTokControlledTest('preview');
    tiktokControlledPreview=data;
    renderTikTokControlledResult(data);
    const row=(data.preview||[]).find(x=>String(x.sku||'').toUpperCase()==='BCBLGUDPG');
    apply.disabled=!(row&&row.changed===true);
    status.textContent=row?(row.changed?'Cálculo listo. Revisa las cantidades antes de aplicar.':'TikTok ya muestra la cantidad calculada; no hace falta actualizar.'):'Consulta terminada. No se encontró una diferencia aplicable.';
  }catch(e){status.textContent='No se pudo consultar: '+(e?.message||String(e));}
  finally{btn.disabled=false;}
}
async function applyTikTokControlledSku(){
  const btn=document.getElementById('tiktokControlledApplyBtn'),preview=document.getElementById('tiktokControlledPreviewBtn'),status=document.getElementById('tiktokControlledStatus');
  if(!tiktokControlledPreview||!(tiktokControlledPreview.preview||[]).some(x=>String(x.sku||'').toUpperCase()==='BCBLGUDPG'&&x.changed===true)){status.textContent='Primero ejecuta la consulta y verifica que exista una diferencia.';return;}
  if(!window.confirm('Se actualizará únicamente la variante BCBLGUDPG en el almacén BIKEBEAT de TikTok. No se modificará el inventario físico. ¿Deseas continuar?'))return;
  btn.disabled=true;preview.disabled=true;status.textContent='Aplicando actualización controlada y verificando lectura en TikTok…';
  try{
    const data=await callTikTokControlledTest('apply_one');
    renderTikTokControlledResult(data);
    const rb=(data.updates||[]).find(x=>x.readback_http_status!==undefined);
    status.textContent=rb?.readback_ok===true?'TikTok confirmó por lectura posterior la cantidad actualizada para BCBLGUDPG.':'La solicitud terminó, pero la lectura posterior no confirmó completamente el resultado. Revisa el detalle.';
    btn.disabled=!(rb?.readback_ok===true);
  }catch(e){status.textContent='No se pudo completar la actualización: '+(e?.message||String(e));btn.disabled=false;}
  finally{preview.disabled=false;}
}

function tab(id){if(!canTab(id))return;['dashboard','products','move','suppliers','reports','returns','users','mlListings','cancellations'].forEach(x=>document.getElementById(x)?.classList.toggle('hidden',x!==id));if(window.dashboardTimer){clearInterval(window.dashboardTimer);window.dashboardTimer=null;}if(id==='dashboard'){dash();window.dashboardTimer=setInterval(()=>dash(),30000);}if(id==='products')loadProducts();if(id==='move'){loadParties();loadMovementPartyMenu();}if(id==='suppliers'){setPartyMode(partyMode);loadSuppliers();loadCustomers();}if(id==='returns'){setReturnType(returnType);}if(id==='users')loadUsers();if(id==='mlListings')loadMLListings();if(id==='cancellations')loadCancellations();if(id==='amazonMappings')loadAmazonMappings();}
document.addEventListener('DOMContentLoaded',()=>{['email','password'].forEach(id=>{const el=document.getElementById(id);el?.addEventListener('keydown',event=>{if(event.key==='Enter'){event.preventDefault();login()}})});});
async function login(){const emailEl=document.getElementById('email'),passwordEl=document.getElementById('password'),msg=document.getElementById('loginMsg');if(!supa)return msg.textContent='Configura primero Supabase.';const e=emailEl.value.trim(),pw=passwordEl.value;loginPassword=pw;if(!e||!pw){msg.textContent='Escribe tu correo y contraseña.';return}msg.textContent='Conectando con Supabase…';try{const result=await Promise.race([supa.auth.signInWithPassword({email:e,password:pw}),new Promise((_,rej)=>setTimeout(()=>rej(new Error('TIMEOUT')),15000))]);const {data,error}=result;if(error){msg.textContent=(error.code?error.code+': ':'')+error.message;return}if(!data?.user){msg.textContent='No se recibió un usuario válido.';return}msg.textContent='Acceso correcto. Cargando…';await start(data.user)}catch(err){console.error('LOGIN_ERROR',err);if(err?.message==='TIMEOUT'){msg.textContent='No responde el servidor de acceso. Verificando conexión…'}else{msg.textContent='Error de conexión. Verificando Supabase…'}try{const r=await fetch(CFG.url+'/auth/v1/settings',{headers:{apikey:CFG.key}});if(r.ok){msg.textContent='Supabase responde correctamente. El problema está en el inicio de sesión; revisa correo/contraseña.'}else{msg.textContent='Supabase respondió HTTP '+r.status+'. Abre la app de nuevo e inténtalo.'}}catch(testErr){console.error('SUPABASE_NETWORK_TEST',testErr);msg.textContent='No se puede conectar con Supabase desde este navegador. Prueba con datos móviles u otro navegador y desactiva VPN/bloqueadores.'}}}
async function signup(){const emailEl=document.getElementById('email'),passwordEl=document.getElementById('password'),msg=document.getElementById('loginMsg');const e=emailEl.value.trim(),pw=passwordEl.value;loginPassword=pw;if(!e||!pw){msg.textContent='Para crear la cuenta escribe correo y contraseña.';return}if(pw.length<6){msg.textContent='La contraseña debe tener al menos 6 caracteres.';return}msg.textContent='Creando cuenta…';const {data,error}=await supa.auth.signUp({email:e,password:pw,options:{data:{full_name:e.split('@')[0]},emailRedirectTo:location.origin+'/'}});if(error){msg.textContent=error.message;return}if(data.session&&data.user){msg.textContent='Cuenta creada. Entrando…';await start(data.user)}else{msg.textContent='Cuenta creada. Revisa tu correo para confirmar la cuenta y después entra.'}}
function showResetScreen(){const login=document.getElementById('login'),screen=document.getElementById('resetScreen'),source=document.getElementById('email'),target=document.getElementById('resetEmail'),msg=document.getElementById('resetMsg');if(source?.value.trim())target.value=source.value.trim();if(msg)msg.textContent='';login.classList.add('hidden');screen.classList.remove('hidden');setTimeout(()=>target?.focus({preventScroll:true}),50)}
function backToLogin(){document.getElementById('resetScreen')?.classList.add('hidden');document.getElementById('login')?.classList.remove('hidden');const msg=document.getElementById('loginMsg');if(msg)msg.textContent='';}
async function resetPassword(){const emailEl=document.getElementById('resetEmail'),msg=document.getElementById('resetMsg');const e=emailEl.value.trim();if(!supa){msg.textContent='No se pudo conectar con la base de datos. Intenta de nuevo.';return}if(!e){msg.textContent='Escribe el correo registrado para enviarte el enlace de recuperación.';emailEl.focus();return}if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)){msg.textContent='Escribe un correo electrónico válido.';emailEl.focus();return}msg.textContent='Enviando enlace de recuperación…';try{const {error}=await supa.auth.resetPasswordForEmail(e,{redirectTo:location.origin+location.pathname});if(error){msg.textContent='No se pudo enviar el enlace: '+error.message;return}msg.textContent='Si el correo está registrado en esta base, recibirás un enlace para restablecer tu contraseña. Revisa también la carpeta de correo no deseado.'}catch(err){console.error('PASSWORD_RESET_ERROR',err);msg.textContent='No se pudo conectar con el servicio de recuperación. Intenta de nuevo.'}}
async function start(u){user=u;try{let r=await Promise.race([supa.from('profiles').select('*').eq('id',u.id).single(),new Promise((_,rej)=>setTimeout(()=>rej(new Error('La sesión inició, pero la carga del perfil tardó demasiado.')),10000))]);if(r.error){console.warn('PROFILE_ERROR',r.error);profile=null}else profile=r.data;if(profile?.active===false){await supa.auth.signOut();msgLogin('Este usuario está desactivado. Contacta al administrador.');return}document.getElementById('login').classList.add('hidden');document.getElementById('app').classList.remove('hidden');applyPermissions();document.getElementById('from').value=new Date().toISOString().slice(0,8)+'01';document.getElementById('to').value=new Date().toISOString().slice(0,10);document.getElementById('moveDate').value=localDate();document.getElementById('returnDate').value=localDate();reportTypeChanged();await loadParties();await dash();if(window.dashboardTimer)clearInterval(window.dashboardTimer);window.dashboardTimer=null;tab('dashboard');ensureOtherBaseSession().catch(()=>{})}catch(err){console.error('START_ERROR',err);msgLogin('Sesión iniciada, pero no se pudo cargar la aplicación: '+(err?.message||err))}}
function msgLogin(t){const el=document.getElementById('loginMsg');if(el)el.textContent=t}
async function logout(){
  try{await Promise.all(Object.values(dbClients).map(c=>c.auth.signOut().catch(()=>{})))}finally{loginPassword='';location.reload()}
}
async function dash(){
  const set=(id,v)=>{const el=document.getElementById(id);if(el)el.textContent=Number(v||0).toLocaleString('es-MX')};
  const ids=['nProducts','nStock','nIn','nOut'];
  ids.forEach(id=>set(id,0));
  try{
    const {data,error}=await supa.rpc('dashboard_summary',{p_date:localDate()});
    if(error) throw error;
    const d=data||{};
    set('nProducts',d.products);
    set('nStock',d.pieces);
    set('nIn',d.entradas_hoy);
    set('nOut',d.salidas_hoy);
  }catch(e){
    console.warn('DASH_RPC_ERROR',e);
    // Respaldo: consultas independientes, sin dejar todos los indicadores en cero si una falla.
    try{
      const {count,error}=await supa.from('products').select('id',{count:'exact',head:true});
      if(!error)set('nProducts',count);
    }catch(e2){console.warn('DASH_PRODUCTS_COUNT',e2)}
    try{
      const {data,error}=await supa.from('products').select('stock');
      if(!error)set('nStock',(data||[]).reduce((a,x)=>a+Number(x.stock||0),0));
    }catch(e2){console.warn('DASH_STOCK',e2)}
    try{
      const d=localDate();
      const {data,error}=await supa.from('movements').select('type,quantity').eq('movement_date',d);
      if(!error){
        set('nIn',(data||[]).filter(x=>x.type==='entrada').reduce((a,x)=>a+Number(x.quantity||0),0));
        set('nOut',(data||[]).filter(x=>x.type==='salida').reduce((a,x)=>a+Number(x.quantity||0),0));
      }
    }catch(e2){console.warn('DASH_MOVEMENTS',e2)}
  }
  await refreshDashboardCancellationCount();
  // El monto de inventario se calcula independientemente del RPC del dashboard.
  if(isAdminSession()){
    try{const val=await calculateInventorySaleValue();const el=document.getElementById('nStockValue');if(el)el.textContent='Monto del stock: '+moneyMX(val)}
    catch(e){console.warn('DASH_STOCK_VALUE',e);const el=document.getElementById('nStockValue');if(el)el.textContent='Monto del stock: no disponible'}
  }
}
let scanStream=null,scanTimer=null,scanPausedUntil=0,scanRunId=0,scanFocusPulse=null;
let quickPaqueterias=[];
let quickProveedores=[];
let moveSearchDebounce=null;
let moveSearchRequestId=0;
let moveKeyboardHideTimer=null;
let returnSearchDebounce=null;
let quickProveedoresBaseKey=null;
let productScanStream=null,productScanTimer=null,productScanTarget=null,productScanRunId=0,productScanPausedUntil=0,productScanFocusPulse=null;
let productScannerHostRow=null,productScannerHostFlexWrap="",productScannerHostTarget=null;
function positionProductScanner(targetId){
  const panel=document.getElementById("productScanner"),home=document.getElementById("productScannerHome"),target=document.getElementById(targetId);
  if(!panel||!target)return;
  const row=target.parentElement?.classList.contains("row")?target.parentElement:null;
  if(!row){if(home)home.after(panel);return;}
  productScannerHostRow=row;productScannerHostFlexWrap=row.style.flexWrap;productScannerHostTarget=target;
  row.style.flexWrap="wrap";panel.classList.add("scanner-inline");
  target.insertAdjacentElement("afterend",panel);
}
function restoreProductScannerPosition(){
  const panel=document.getElementById("productScanner"),home=document.getElementById("productScannerHome");
  if(panel){panel.classList.remove("scanner-inline");if(home)home.after(panel);}
  if(productScannerHostRow)productScannerHostRow.style.flexWrap=productScannerHostFlexWrap;
  productScannerHostRow=null;productScannerHostTarget=null;productScannerHostFlexWrap="";
}
function releaseCameraStream(stream){
  if(!stream)return;
  try{stream.getTracks?.().forEach(track=>track.stop())}catch(e){}
  if(window.__inventarioCameraStream===stream)window.__inventarioCameraStream=null;
}
async function applyBestCameraSettings(stream,video){
  try{
    const track=stream?.getVideoTracks?.()[0];
    if(!track)return;
    const caps=track.getCapabilities?.()||{};
    const advanced=[];
    if(Array.isArray(caps.focusMode)&&caps.focusMode.includes('continuous'))advanced.push({focusMode:'continuous'});
    if(Array.isArray(caps.exposureMode)&&caps.exposureMode.includes('continuous'))advanced.push({exposureMode:'continuous'});
    if(Array.isArray(caps.whiteBalanceMode)&&caps.whiteBalanceMode.includes('continuous'))advanced.push({whiteBalanceMode:'continuous'});
    if(Array.isArray(caps.torch)&&caps.torch.includes(false))advanced.push({torch:false});
    const z=caps.zoom;
    if(z){
      const min=Number(z.min??1),max=Number(z.max??min),cur=Number(z.current??z.value??min);
      if(max>min)advanced.push({zoom:Math.min(max,Math.max(min,cur,Math.min(max,min+1.5))) });
    }
    if(advanced.length)await track.applyConstraints({advanced});
  }catch(e){console.warn('CAMERA_SETTINGS',e)}
}
async function startProductScan(targetId){
  if(productScanStream||productScanTimer||!document.getElementById('productScanner')?.classList.contains('hidden'))stopProductScan();
  const runId=++productScanRunId;
  try{
    productScanTarget=targetId;
    const panel=document.getElementById('productScanner'),video=document.getElementById('productVideo'),msg=document.getElementById('productScanMsg');
    positionProductScanner(targetId);
    panel.classList.remove('hidden');
    if(msg)msg.textContent='Solicitando acceso a la cámara…';
    if(!productScanStream)productScanStream=await getCameraStream();
    if(runId!==productScanRunId){releaseCameraStream(productScanStream);productScanStream=null;return;}
    video.srcObject=productScanStream;video.setAttribute('playsinline','');video.muted=true;
    await video.play().catch(()=>{});
    await applyBestCameraSettings(productScanStream,video);
    await resetScannerZoom(productScanStream);
    await applyBestCameraSettings(productScanStream,video);
    await applyHighQualityAutoFocus(productScanStream);
    productScanFocusPulse=setInterval(()=>applyHighQualityAutoFocus(productScanStream),1200);
    const detector=await makeBarcodeDetector();
    const enhanceCanvas=document.createElement('canvas');
    const enhanceCtx=enhanceCanvas.getContext('2d',{willReadFrequently:true});
    if(!detector){clearInterval(productScanFocusPulse);productScanFocusPulse=null;if(msg)msg.textContent='Cámara activa. Este navegador no tiene lector automático; escribe el código.';return}
    if(productScanTimer)clearInterval(productScanTimer);
    if(msg)msg.textContent='Cámara activa. Acerca el código al centro…';
    productScanTimer=setInterval(async()=>{
      try{
        if(runId!==productScanRunId||Date.now()<productScanPausedUntil)return;
        if(video.readyState<2||video.videoWidth<1)return;
        const codes=await detectBarcodeEnhanced(detector,video,enhanceCanvas,enhanceCtx);
        if(!codes||!codes.length){ await nudgeScannerZoom(productScanStream,video); }
        if(codes&&codes.length){
          await autoZoomForBarcode(productScanStream,video,codes[0]);
          const code=String(codes[0].rawValue||'').trim();if(!code)return;
          productScanPausedUntil=Date.now()+900;
          const target=document.getElementById(productScanTarget);if(target)target.value=code;
          if(productScanTarget==='q'){await loadProducts();}
          else {const el=document.getElementById(productScanTarget);if(el)el.dispatchEvent(new Event('input',{bubbles:true}));}
          if(msg)msg.textContent='Código leído. Puedes escanear otro sin mover la cámara.';
        }
      }catch(e){}
    },140);
  }catch(e){
    document.getElementById('productScanner').classList.remove('hidden');
    document.getElementById('productScanMsg').textContent='No se pudo abrir la cámara: '+(e&&e.message?e.message:String(e));
  }
}
function stopProductScan(){
  productScanRunId++;productScanPausedUntil=0;
  if(productScanFocusPulse){clearInterval(productScanFocusPulse);productScanFocusPulse=null;}
  if(productScanTimer)clearInterval(productScanTimer);productScanTimer=null;
  const video=document.getElementById('productVideo'),stream=productScanStream;
  if(video){try{video.pause()}catch(e){}video.srcObject=null}
  productScanStream=null;releaseCameraStream(stream);
  document.getElementById('productScanner')?.classList.add('hidden');
  restoreProductScannerPosition();
}
let productListPage=0;
let productInitialFilter='';
let productStockSort='name'; // name, stock_desc, stock_asc
const PRODUCT_LIST_PAGE_SIZE=100;
function setProductStockSort(mode){productStockSort=mode||'name';productListPage=0;productInitialFilter='';document.getElementById('q').value='';loadProducts();}
function productOrder(query){if(productStockSort==='stock_desc')return query.order('stock',{ascending:false,nullsFirst:false}).order('name',{ascending:true});if(productStockSort==='stock_asc')return query.order('stock',{ascending:true,nullsFirst:false}).order('name',{ascending:true});return query.order('name',{ascending:true});}
function scheduleProductSearch(){
  clearTimeout(window.productSearchDebounce);
  productListPage=0;
  if(document.getElementById('q').value.trim()) productInitialFilter='';
  window.productSearchDebounce=setTimeout(()=>loadProducts(),300);
}
function setProductInitial(letter){
  document.getElementById('q').value='';
  productInitialFilter=letter||'';
  productListPage=0;
  loadProducts();
}
function changeProductPage(delta){productListPage=Math.max(0,productListPage+delta);loadProducts();}
function renderProductListControls(total){
  const letters='ABCDEFGHIJKLMNOPQRSTUVWXYZÑ'.split('');
  const activeStyle='background:var(--accent,#2563eb);color:white;border-color:var(--accent,#2563eb)';
  const letterButtons=letters.map(letter=>`<button type="button" class="ghost" style="min-width:34px;padding:7px 9px;${productInitialFilter===letter?activeStyle:''}" onclick="setProductInitial('${letter}')">${letter}</button>`).join('');
  const allButton=`<button type="button" class="ghost" style="padding:7px 11px;${!productInitialFilter?activeStyle:''}" onclick="setProductInitial('')">Todos</button>`;
  const noPriceButton=`<button type="button" class="ghost" style="padding:7px 11px;${productInitialFilter==='S/Precio'?activeStyle:''}" onclick="setProductInitial('S/Precio')">S/Precio</button>`;
  const pageCount=Math.max(1,Math.ceil((total||0)/PRODUCT_LIST_PAGE_SIZE));
  const start=total?productListPage*PRODUCT_LIST_PAGE_SIZE+1:0;
  const end=Math.min((productListPage+1)*PRODUCT_LIST_PAGE_SIZE,total||0);
  const sortButtons=`<div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:8px 0"><b style="margin-right:4px">Ordenar listado:</b><button type="button" class="ghost" style="${productStockSort==='name'?'background:var(--accent,#2563eb);color:white;border-color:var(--accent,#2563eb)':''}" onclick="setProductStockSort('name')">Alfabético</button><button type="button" class="ghost" style="${productStockSort==='stock_desc'?'background:var(--accent,#2563eb);color:white;border-color:var(--accent,#2563eb)':''}" onclick="setProductStockSort('stock_desc')">Stock: mayor a menor ↓</button><button type="button" class="ghost" style="${productStockSort==='stock_asc'?'background:var(--accent,#2563eb);color:white;border-color:var(--accent,#2563eb)':''}" onclick="setProductStockSort('stock_asc')">Stock: menor a mayor ↑</button></div>`;
  document.getElementById('productListControls').innerHTML=`<div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-bottom:10px"><b style="width:100%;margin-bottom:2px">Buscar por letra inicial</b>${allButton}${letterButtons}${noPriceButton}</div>${sortButtons}<div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between;margin:8px 0 12px"><span class="muted">Mostrando ${start}–${end} de ${total||0} productos${productInitialFilter?` · Inicial: ${productInitialFilter}`:''}${productStockSort==='stock_desc'?' · Stock de mayor a menor':productStockSort==='stock_asc'?' · Stock de menor a mayor':''}</span><div class="row" style="gap:6px;margin:0"><button type="button" class="ghost" onclick="changeProductPage(-1)" ${productListPage<=0?'disabled':''}>← Anterior</button><span class="muted" style="align-self:center">Página ${Math.min(productListPage+1,pageCount)} de ${pageCount}</span><button type="button" class="ghost" onclick="changeProductPage(1)" ${productListPage+1>=pageCount?'disabled':''}>Siguiente →</button></div></div>`;
}
async function loadProducts(){
  const term=document.getElementById('q').value.trim();
  const out=document.getElementById('productsOut');
  let data=null,error=null,total=0;
  // Prioriza coincidencias exactas de SKU/código, pero la lista completa siempre usa paginación.
  if(term){
    const exact=await supa.from('products').select('*').or(`sku.eq.${term},barcode.eq.${term}`).limit(20);
    if(!exact.error&&exact.data?.length){data=exact.data;total=data.length;productListPage=0;}
    else {
      let query=supa.from('products').select('*',{count:'exact'}).or(`sku.ilike.%${term}%,barcode.ilike.%${term}%,name.ilike.%${term}%`);
      query=productOrder(query);
      const r=await query.range(productListPage*PRODUCT_LIST_PAGE_SIZE,(productListPage+1)*PRODUCT_LIST_PAGE_SIZE-1);
      data=r.data;error=r.error;total=r.count||0;
    }
  }else{
    let query=supa.from('products').select('*',{count:'exact'});
    query=productOrder(query);
    if(productInitialFilter==='S/Precio') query=query.or('purchase_price.is.null,purchase_price.eq.0,sale_price.is.null,sale_price.eq.0');
    else if(productInitialFilter) query=query.ilike('name',`${productInitialFilter}%`);
    const r=await query.range(productListPage*PRODUCT_LIST_PAGE_SIZE,(productListPage+1)*PRODUCT_LIST_PAGE_SIZE-1);
    data=r.data;error=r.error;total=r.count||0;
  }
  if(error){document.getElementById('productListControls').innerHTML='';return out.textContent=error.message;}
  if(!term && total>0 && productListPage*PRODUCT_LIST_PAGE_SIZE>=total){productListPage=Math.max(0,Math.ceil(total/PRODUCT_LIST_PAGE_SIZE)-1);return loadProducts();}
  renderProductListControls(total);
  if(!data?.length){out.innerHTML='<div class="status">No se encontraron productos con esos criterios.</div>';return;}
  const rows=data.map(p=>`<tr class="${p.active===false?'product-inactive-row':''}" title="${p.active===false?'Producto inactivo':(p.exclude_from_trello_alerts===true?'Producto excluido de alertas de Trello':'Producto activo para alertas de Trello')}"><td>${esc(p.sku)}</td><td>${esc(p.name)}${p.active===false?' <span style="display:inline-block;margin-left:6px;padding:2px 6px;border-radius:5px;background:#7f303b;color:#fff;font-size:10px;font-weight:700">INACTIVO</span>':''}<span style="display:inline-block;margin:4px 0 0 6px;padding:2px 6px;border-radius:5px;background:${p.exclude_from_trello_alerts===true?'#5b4a2a':'#174d36'};color:${p.exclude_from_trello_alerts===true?'#ffe1a6':'#baf7d4'};font-size:10px;font-weight:700">${p.exclude_from_trello_alerts===true?'':'<span style="display:inline-block;margin:4px 0 0 6px;padding:2px 6px;border-radius:5px;background:#174d36;color:#baf7d4;font-size:10px;font-weight:700">TRELLO</span>'}</span></td><td>${esc(p.barcode||'—')}</td><td>${Number(p.stock||0)}</td><td>$${Number(p.sale_price||0).toFixed(2)}</td>${isAdminSession()?`<td>${moneyMX(Number(p.stock||0)*Number(p.sale_price||0))}</td>`:''}<td><button class="ghost" onclick="editProduct('${p.id}')">Editar</button></td></tr><tr id="edit-${p.id}" class="hidden"><td colspan="6"><div class="editbox"><div style="font-size:16px;font-weight:800;margin-bottom:10px">Editar producto</div><div class="editgrid"><label>SKU<input id="sku-${p.id}" value="${attr(p.sku||'')}" placeholder="SKU"></label><label>Nombre<input id="name-${p.id}" value="${attr(p.name)}" placeholder="Nombre del producto"></label><label>Código de barras<div class="row"><input id="barcode-${p.id}" value="${attr(p.barcode||'')}" placeholder="Código de barras"><button type="button" class="ghost" onclick="startProductScan('barcode-${p.id}')">📷 Escanear</button></div></label><label>Unidad<select id="unit-${p.id}">${['pieza','caja','paquete','bolsa','bulto','par','docena','kilogramo','gramo','litro','mililitro','metro','centimetro','rollo','tarima'].map(u=>`<option value="${u}" ${String(p.unit||'pieza').toLowerCase()===u?'selected':''}>${({'pieza':'Pieza','caja':'Caja','paquete':'Paquete','bolsa':'Bolsa','bulto':'Bulto','par':'Par','docena':'Docena','kilogramo':'Kilogramo (kg)','gramo':'Gramo (g)','litro':'Litro (L)','mililitro':'Mililitro (ml)','metro':'Metro (m)','centimetro':'Centímetro (cm)','rollo':'Rollo','tarima':'Tarima'})[u]}</option>`).join('')}${p.unit && !['pieza','caja','paquete','bolsa','bulto','par','docena','kilogramo','gramo','litro','mililitro','metro','centimetro','rollo','tarima'].includes(String(p.unit).toLowerCase())?`<option value="${attr(p.unit)}" selected>${esc(p.unit)}</option>`:''}</select></label><label>Precio de compra<input id="purchase-${p.id}" type="number" step="0.01" value="${Number(p.purchase_price||0)}" placeholder="0.00" oninput="syncSaleFromPurchase('purchase-${p.id}','sale-${p.id}')"></label><label>Precio de venta<input id="sale-${p.id}" type="number" step="0.01" value="${Number(p.sale_price||0)}" placeholder="0.00"></label><label>Stock<input id="stock-${p.id}" type="number" step="0.01" value="${Number(p.stock||0)}" placeholder="0"></label><label>Stock mínimo<input id="min-${p.id}" type="number" step="0.01" value="${Number(p.min_stock||0)}" placeholder="0"></label><label>Estado<select id="active-${p.id}"><option value="true" ${p.active!==false?'selected':''}>Activo</option><option value="false" ${p.active===false?'selected':''}>Inactivo</option></select></label><label style="display:flex;align-items:center;gap:8px"><input id="exclude-trello-${p.id}" type="checkbox" style="width:auto" ${p.exclude_from_trello_alerts===true?'checked':''}> Excluir de alertas de Trello</label><label>Descripción<input id="desc-${p.id}" value="${attr(p.description||'')}" placeholder="Descripción del producto"></label></div><div class="row" style="margin-top:10px"><button onclick="saveProduct('${p.id}')">Guardar cambios</button><button class="ghost" onclick="loadProducts()">Cancelar</button>${isAdminSession()?`<button type="button" class="danger" onclick="deleteProduct('${attr(p.id)}','${attr(p.sku||p.name)}')">Eliminar producto</button>`:''}</div><div id="save-${p.id}" class="status"></div></div></td></tr>`).join('');
  out.innerHTML='<div style="overflow-x:auto"><table class="table"><tr><th>SKU</th><th>Producto</th><th>Código</th><th>Stock</th><th>Precio venta</th>'+(isAdminSession()?'<th>Valor del stock</th>':'')+'<th></th></tr>'+rows+'</table></div>';
}

let partyMode='supplier';
function setPartyMode(mode){
  partyMode=mode==='customer'?'customer':'supplier';
  document.getElementById('partySupplierBox')?.classList.toggle('hidden',partyMode!=='supplier');
  document.getElementById('partyCustomerBox')?.classList.toggle('hidden',partyMode!=='customer');
  document.getElementById('partyModeSupplier')?.classList.toggle('ghost',partyMode!=='supplier');
  document.getElementById('partyModeCustomer')?.classList.toggle('ghost',partyMode!=='customer');
  if(partyMode==='supplier') loadSuppliers(); else loadCustomers();
}
function partyMsg(kind,text){const id=kind==='supplier'?'supMsg':'cusMsg';const el=document.getElementById(id);if(el)el.textContent=text||'';}
function clearPartyForm(kind){
  const ids=kind==='supplier'?['supName','supPhone','supEmail','supNotes']:['cusName','cusPhone','cusEmail','cusNotes'];
  ids.forEach(id=>{const el=document.getElementById(id);if(el)el.value='';});
}
async function saveSupplier(){
  if(!canTab('suppliers'))return;
  const name=document.getElementById('supName')?.value.trim()||'';
  if(!name){partyMsg('supplier','El nombre del proveedor es obligatorio.');document.getElementById('supName')?.focus();return;}
  partyMsg('supplier','Guardando proveedor…');
  const payload={name,phone:document.getElementById('supPhone')?.value.trim()||null,email:document.getElementById('supEmail')?.value.trim()||null,notes:document.getElementById('supNotes')?.value.trim()||null};
  const {error}=await supa.from('suppliers').insert(payload);
  if(error){partyMsg('supplier','No se pudo agregar el proveedor: '+error.message);return;}
  clearPartyForm('supplier');partyMsg('supplier','Proveedor agregado correctamente.');await loadSuppliers();await loadParties();
}
async function saveCustomer(){
  if(!canTab('suppliers'))return;
  const name=document.getElementById('cusName')?.value.trim()||'';
  if(!name){partyMsg('customer','El nombre de la paqueteria es obligatorio.');document.getElementById('cusName')?.focus();return;}
  partyMsg('customer','Guardando paqueteria…');
  const payload={name,phone:document.getElementById('cusPhone')?.value.trim()||null,email:document.getElementById('cusEmail')?.value.trim()||null,notes:document.getElementById('cusNotes')?.value.trim()||null};
  const {error}=await supa.from('customers').insert(payload);
  if(error){partyMsg('customer','No se pudo agregar la paqueteria: '+error.message);return;}
  clearPartyForm('customer');quickPaqueterias=[];partyMsg('customer','Paqueteria agregada correctamente.');await loadCustomers();await loadParties();
}
function partyRowInput(id,value,placeholder){return `<input id="party-${id}" value="${attr(value||'')}" placeholder="${placeholder||''}">`}
async function loadSuppliers(){
  const out=document.getElementById('suppliersOut');if(!out)return;
  out.innerHTML='<div class="status">Cargando proveedores…</div>';
  const {data,error}=await supa.from('suppliers').select('id,name,phone,email,notes,created_at').order('name');
  if(error){out.innerHTML='<div class="status" style="color:#ff9aa7">No se pudo cargar la lista de proveedores: '+esc(error.message)+'</div>';return;}
  if(!data?.length){out.innerHTML='<div class="status">No hay proveedores registrados todavía.</div>';return;}
  out.innerHTML='<div class="movement-section-label" style="margin-top:12px">Lista de proveedores · '+data.length+'</div><div class="party-list">'+data.map(x=>`<div class="editbox party-card" id="party-card-${escJs(x.id)}"><div class="party-view"><div><b>${esc(x.name)}</b><div class="muted">${esc(x.phone||'Sin teléfono')} · ${esc(x.email||'Sin correo')}</div>${x.notes?`<div class="muted">${esc(x.notes)}</div>`:''}</div><button type="button" class="ghost" onclick="editParty('supplier','${escJs(x.id)}')">Editar</button></div><div id="party-edit-${escJs(x.id)}" class="hidden"><div class="editgrid"><label>Nombre<input id="party-name-${escJs(x.id)}" value="${attr(x.name)}"></label><label>Teléfono<input id="party-phone-${escJs(x.id)}" value="${attr(x.phone||'')}"></label><label>Correo<input id="party-email-${escJs(x.id)}" type="email" value="${attr(x.email||'')}"></label><label>Notas<input id="party-notes-${escJs(x.id)}" value="${attr(x.notes||'')}"></label></div><div class="row" style="margin-top:10px"><button type="button" onclick="updateParty('supplier','${escJs(x.id)}')">Guardar cambios</button><button type="button" class="ghost" onclick="cancelPartyEdit('${escJs(x.id)}')">Cancelar</button><button type="button" class="danger" onclick="deleteParty('supplier','${escJs(x.id)}','${escJs(x.name)}')">Eliminar</button></div><div id="party-msg-${escJs(x.id)}" class="status"></div></div></div>`).join('')+'</div>';
}
async function loadCustomers(){
  const out=document.getElementById('customersOut');if(!out)return;
  out.innerHTML='<div class="status">Cargando paqueterias…</div>';
  const {data,error}=await supa.from('customers').select('id,name,phone,email,notes,created_at').order('name');
  if(error){out.innerHTML='<div class="status" style="color:#ff9aa7">No se pudo cargar la lista de paqueterias: '+esc(error.message)+'</div>';return;}
  if(!data?.length){out.innerHTML='<div class="status">No hay paqueterias registradas todavía.</div>';return;}
  out.innerHTML='<div class="movement-section-label" style="margin-top:12px">Lista de paqueterias · '+data.length+'</div><div class="party-list">'+data.map(x=>`<div class="editbox party-card" id="party-card-${escJs(x.id)}"><div class="party-view"><div><b>${esc(x.name)}</b><div class="muted">${esc(x.phone||'Sin teléfono')} · ${esc(x.email||'Sin correo')}</div>${x.notes?`<div class="muted">${esc(x.notes)}</div>`:''}</div><button type="button" class="ghost" onclick="editParty('customer','${escJs(x.id)}')">Editar</button></div><div id="party-edit-${escJs(x.id)}" class="hidden"><div class="editgrid"><label>Nombre<input id="party-name-${escJs(x.id)}" value="${attr(x.name)}"></label><label>Teléfono<input id="party-phone-${escJs(x.id)}" value="${attr(x.phone||'')}"></label><label>Correo<input id="party-email-${escJs(x.id)}" type="email" value="${attr(x.email||'')}"></label><label>Notas<input id="party-notes-${escJs(x.id)}" value="${attr(x.notes||'')}"></label></div><div class="row" style="margin-top:10px"><button type="button" onclick="updateParty('customer','${escJs(x.id)}')">Guardar cambios</button><button type="button" class="ghost" onclick="cancelPartyEdit('${escJs(x.id)}')">Cancelar</button><button type="button" class="danger" onclick="deleteParty('customer','${escJs(x.id)}','${escJs(x.name)}')">Eliminar</button></div><div id="party-msg-${escJs(x.id)}" class="status"></div></div></div>`).join('')+'</div>';
}
function editParty(kind,id){document.getElementById('party-edit-'+id)?.classList.remove('hidden');document.querySelector('#party-card-'+id+' .party-view')?.classList.add('hidden');}
function cancelPartyEdit(id){document.getElementById('party-edit-'+id)?.classList.add('hidden');document.querySelector('#party-card-'+id+' .party-view')?.classList.remove('hidden');}
async function updateParty(kind,id){
  const table=kind==='supplier'?'suppliers':'customers',msg=document.getElementById('party-msg-'+id);
  const name=document.getElementById('party-name-'+id)?.value.trim()||'';
  if(!name){if(msg)msg.textContent='El nombre es obligatorio.';return;}
  if(msg)msg.textContent='Guardando…';
  const payload={name,phone:document.getElementById('party-phone-'+id)?.value.trim()||null,email:document.getElementById('party-email-'+id)?.value.trim()||null,notes:document.getElementById('party-notes-'+id)?.value.trim()||null};
  const {error}=await supa.from(table).update(payload).eq('id',id);
  if(error){if(msg)msg.textContent='No se pudo guardar: '+error.message;return;}
  if(kind==='supplier')await loadSuppliers();else await loadCustomers();await loadParties();
}
async function deleteParty(kind,id,name){
  if(!confirm(`¿Eliminar ${kind==='supplier'?'al proveedor':'la paqueteria'} "${name}"?`))return;
  const table=kind==='supplier'?'suppliers':'customers';
  const {error}=await supa.from(table).delete().eq('id',id);
  if(error){alert('No se pudo eliminar: '+error.message);return;}
  if(kind==='supplier')await loadSuppliers();else await loadCustomers();await loadParties();
}
function esc(v){return String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}
function attr(v){return esc(v).replace(/\n/g,' ')}
async function deleteProduct(id,label){
  if(!isAdminSession())return alert('Solo un administrador puede eliminar productos.');
  const productLabel=String(label||'este producto');
  if(!confirm(`¿Eliminar definitivamente el producto ${productLabel}? Se comprobarán movimientos, devoluciones, kits y asociaciones. Si existe historial o alguna referencia, se cancelará el borrado.`))return;
  try{
    const checks=await Promise.all([
      supa.from('movements').select('id').eq('product_id',id).limit(1),
      supa.from('returns').select('id').eq('product_id',id).limit(1),
      supa.from('kit_recipes').select('id').eq('kit_product_id',id).limit(1),
      supa.from('kit_recipe_components').select('recipe_id').eq('component_product_id',id).limit(1),
      supa.from('amazon_sku_mappings').select('id').eq('product_id',id).limit(1),
      supa.from('amazon_order_items').select('amazon_order_item_id').eq('product_id',id).limit(1)
    ]);
    const failed=checks.find(r=>r.error);
    if(failed)throw new Error('No fue posible verificar todas las referencias. Por seguridad no se eliminó: '+failed.error.message);
    const referenceLabels=['movimientos','devoluciones o mermas','recetas de kits','componentes de kits','asociaciones Amazon','partidas de pedidos Amazon'];
    const found=checks.map((r,i)=>r.data?.length?referenceLabels[i]:null).filter(Boolean);
    if(found.length){
      alert(`No se puede eliminar ${productLabel} porque tiene referencias en: ${found.join(', ')}. Para conservar el historial, cambia su Estado a Inactivo en Editar producto.`);
      return;
    }
    const {error}=await supa.from('products').delete().eq('id',id);
    if(error)throw error;
    alert(`Producto ${productLabel} eliminado.`);
    await loadProducts();
  }catch(e){
    alert('No se pudo eliminar el producto: '+(e?.message||String(e)));
  }
}
function editProduct(id){const q=document.getElementById('q');if(q)q.value='';document.getElementById('edit-'+id).classList.toggle('hidden')}
function toggleNewProduct(show){const box=document.getElementById('newProductBox');if(show===undefined)show=box.classList.contains('hidden');box.classList.toggle('hidden',!show);if(show){document.getElementById('newProductMsg').textContent='';document.getElementById('new-sku').focus();}}
function generateAutoSku(){const d=new Date();const stamp=d.getFullYear().toString().slice(-2)+String(d.getMonth()+1).padStart(2,'0')+String(d.getDate()).padStart(2,'0');return `SKU-${stamp}-${Date.now().toString().slice(-6)}`}
function syncSaleFromPurchase(purchaseId,saleId){const purchase=document.getElementById(purchaseId),sale=document.getElementById(saleId);if(purchase&&sale)sale.value=purchase.value;}
async function createProduct(){const msg=document.getElementById('newProductMsg');let sku=document.getElementById('new-sku').value.trim(),name=document.getElementById('new-name').value.trim(),barcode=document.getElementById('new-barcode').value.trim();if(!name)return msg.textContent='El producto es obligatorio.';if(!sku&&!barcode)return msg.textContent='Debes capturar el SKU o el código de barras.';if(barcode){const {data:dupBarcode}=await supa.from('products').select('id').eq('barcode',barcode).limit(1).maybeSingle();if(dupBarcode)return msg.textContent='Código de barras ya existe.';}if(!sku){sku=generateAutoSku();document.getElementById('new-sku').value=sku;msg.textContent=`No capturaste SKU. Se generó automáticamente: ${sku}`;}const payload={sku,name,barcode:barcode||null,unit:document.getElementById('new-unit').value.trim()||'pieza',purchase_price:Number(document.getElementById('new-purchase').value||0),sale_price:Number(document.getElementById('new-sale').value||0),stock:Number(document.getElementById('new-stock').value||0),min_stock:Number(document.getElementById('new-min').value||0),description:document.getElementById('new-desc').value.trim()||null,active:document.getElementById('new-active').value==='true',exclude_from_trello_alerts:document.getElementById('new-exclude-trello').checked};if(payload.purchase_price<0||payload.sale_price<0||payload.stock<0||payload.min_stock<0)return msg.textContent='Los valores no pueden ser negativos.';msg.textContent='Guardando…';let {error}=await supa.from('products').insert(payload);if(error&&error.code==='23505'&&!document.getElementById('new-sku').value.trim()){payload.sku=generateAutoSku();error=(await supa.from('products').insert(payload)).error;}if(error){msg.textContent=error.code==='23505'&&payload.barcode?'Código de barras ya existe.':'No se pudo crear el producto: '+error.message;return}msg.textContent=`Producto creado correctamente. SKU: ${payload.sku}`;['new-sku','new-name','new-barcode','new-unit','new-desc'].forEach(id=>document.getElementById(id).value='');['new-purchase','new-sale','new-stock','new-min'].forEach(id=>document.getElementById(id).value='0');document.getElementById('new-unit').value='pieza';document.getElementById('new-active').value='true';await loadProducts();if(!document.getElementById('dashboard')?.classList.contains('hidden'))await dash();setTimeout(()=>toggleNewProduct(false),700);}
async function saveProduct(id){
  const msg=document.getElementById('save-'+id);
  const skuInput=document.getElementById('sku-'+id);
  const payload={sku:skuInput.value.trim(),name:document.getElementById('name-'+id).value.trim(),barcode:document.getElementById('barcode-'+id).value.trim()||null,unit:document.getElementById('unit-'+id).value.trim()||null,purchase_price:Number(document.getElementById('purchase-'+id).value||0),sale_price:Number(document.getElementById('sale-'+id).value||0),stock:Number(document.getElementById('stock-'+id).value||0),min_stock:Number(document.getElementById('min-'+id).value||0),description:document.getElementById('desc-'+id).value.trim()||null,active:document.getElementById('active-'+id).value==='true',exclude_from_trello_alerts:document.getElementById('exclude-trello-'+id).checked};
  if(!payload.sku)return msg.textContent='El SKU es obligatorio.';
  if(!payload.name)return msg.textContent='El nombre es obligatorio.';
  if(payload.purchase_price<0||payload.sale_price<0||payload.stock<0||payload.min_stock<0)return msg.textContent='Los valores no pueden ser negativos.';
  const {data:current,error:currentErr}=await supa.from('products').select('id,sku,barcode').eq('id',id).single();
  if(currentErr||!current)return msg.textContent='No se pudo verificar el producto actual: '+(currentErr?.message||'producto no encontrado');
  const oldSku=String(current.sku||'').trim(), oldBarcode=String(current.barcode||'').trim();
  if(payload.barcode){const {data:dupBarcode,error:barcodeErr}=await supa.from('products').select('id').eq('barcode',payload.barcode).neq('id',id).limit(1).maybeSingle();if(barcodeErr)return msg.textContent='No se pudo validar el código de barras: '+barcodeErr.message;if(dupBarcode)return msg.textContent='Código de barras ya existe.';}
  const skuChanged=payload.sku!==oldSku;
  // Regla explícita: solo Bikebeat valida y sincroniza el SKU equivalente en ODKL.
  // En ODKL, el SKU se guarda exclusivamente en ODKL; jamás se consulta Bikebeat.
  const editingBaseKey=String(activeBaseKey||localStorage.getItem('inventarioBase')||'bikebeat').toLowerCase();
  const syncSkuAcrossBases=skuChanged && editingBaseKey==='bikebeat';
  let counterpart=null,targetClient=null,targetKey=null,counterpartOldSku='';
  if(syncSkuAcrossBases){
    msg.textContent='Validando SKU equivalente en ODKL…';
    try{
      const other=await getTransferClient();targetClient=other.client;targetKey=other.targetKey;
      if(oldBarcode){
        const r=await targetClient.from('products').select('id,sku,barcode,name').eq('barcode',oldBarcode).limit(2);
        if(r.error)throw new Error('No se pudo consultar ODKL: '+r.error.message);
        if((r.data||[]).length>1)throw new Error('Hay más de un producto con ese código de barras en ODKL. No se cambió ningún SKU.');
        counterpart=(r.data||[])[0]||null;
      }
      if(!counterpart&&oldSku){
        const r=await targetClient.from('products').select('id,sku,barcode,name').eq('sku',oldSku).limit(2);
        if(r.error)throw new Error('No se pudo consultar ODKL: '+r.error.message);
        if((r.data||[]).length>1)throw new Error('El SKU anterior no identifica un único producto en ODKL. No se cambió ningún SKU.');
        counterpart=(r.data||[])[0]||null;
      }
      if(!counterpart)throw new Error('No encontré el producto equivalente en ODKL por código de barras o SKU anterior ('+(oldSku||'vacío')+'). No se cambió el SKU en Bikebeat.');
      counterpartOldSku=String(counterpart.sku||'');
      const {data:localDup,error:localDupErr}=await supa.from('products').select('id').eq('sku',payload.sku).neq('id',id).limit(1).maybeSingle();
      if(localDupErr)throw new Error('No se pudo validar el SKU en Bikebeat: '+localDupErr.message);
      if(localDup)throw new Error('Ese SKU ya existe en Bikebeat para otro producto. No se realizó ningún cambio.');
      const {data:targetDup,error:targetDupErr}=await targetClient.from('products').select('id').eq('sku',payload.sku).neq('id',counterpart.id).limit(1).maybeSingle();
      if(targetDupErr)throw new Error('No se pudo validar el SKU en ODKL: '+targetDupErr.message);
      if(targetDup)throw new Error('Ese SKU ya existe en ODKL para otro producto. No se realizó ningún cambio.');
    }catch(e){msg.textContent=e?.message||String(e);return;}
  }else if(skuChanged && editingBaseKey==='odkl'){
    // ODKL: comprobar duplicado únicamente dentro de ODKL, sin ninguna llamada a Bikebeat.
    const {data:localDup,error:localDupErr}=await supa.from('products').select('id').eq('sku',payload.sku).neq('id',id).limit(1).maybeSingle();
    if(localDupErr)return msg.textContent='No se pudo validar el SKU en ODKL: '+localDupErr.message;
    if(localDup)return msg.textContent='Ese SKU ya existe en ODKL para otro producto.';
  }
  msg.textContent='Guardando en '+(editingBaseKey==='odkl'?'ODKL':'Bikebeat')+'…';
  if(syncSkuAcrossBases){
    const {error:targetErr}=await targetClient.from('products').update({sku:payload.sku}).eq('id',counterpart.id);
    if(targetErr){msg.textContent=targetErr.code==='23505'?'Ese SKU ya existe en ODKL. No se cambió ningún SKU.':'No se pudo actualizar el SKU equivalente en ODKL: '+targetErr.message;return;}
  }
  const {error}=await supa.from('products').update(payload).eq('id',id);
  if(error){
    if(syncSkuAcrossBases){const {error:rollbackErr}=await targetClient.from('products').update({sku:counterpartOldSku}).eq('id',counterpart.id);if(rollbackErr){msg.textContent='Falló el guardado en Bikebeat y también la reversión del SKU en ODKL. Revisa ambos productos. Error: '+error.message+' · Reversión: '+rollbackErr.message;return;}}
    msg.textContent=error.code==='23505'?'Ese SKU o código ya existe en esta base.':'No se pudo guardar: '+error.message;return;
  }
  skuInput.dataset.originalSku=payload.sku;skuInput.dataset.originalBarcode=payload.barcode||'';
  msg.textContent=syncSkuAcrossBases?'SKU actualizado en Bikebeat y ODKL. Los demás cambios se guardaron correctamente.':(skuChanged&&editingBaseKey==='odkl'?'SKU actualizado únicamente en ODKL. No se consultó ni modificó Bikebeat.':'Guardado correctamente.');
  await new Promise(resolve=>setTimeout(resolve,1500));
  await loadProducts();if(!document.getElementById('dashboard')?.classList.contains('hidden'))await dash();
}
function escJs(v){return String(v??'').replace(/\\/g,'\\\\').replace(/'/g,"\\'")}
async function loadParties(){
  let [s,c]=await Promise.all([supa.from('suppliers').select('id,name').order('name'),supa.from('customers').select('id,name').order('name')]);
  let ss=document.getElementById('supplierSelect'),cs=document.getElementById('customerSelect');
  if(ss)ss.innerHTML='<option value="">Selecciona proveedor</option>'+(s.data||[]).map(x=>`<option value="${x.id}">${esc(x.name)}</option>`).join('');
  if(cs)cs.innerHTML='<option value="">Selecciona cliente / paqueteria</option>'+(c.data||[]).map(x=>`<option value="${x.id}">${esc(x.name)}</option>`).join('');
  await loadMovementPartyMenu();
}
function toggleAddParty(show=true){
  const sel=document.getElementById('movementPartySelect');
  const actions=document.getElementById('selectedPartyActions');
  const processed=document.getElementById('movementProcessedOut');
  const hint=document.getElementById('movementSelectedHint');
  const typeSwitch=document.getElementById('movementTypeSwitch');
  if(!sel)return;
  // El botón + no crea un segundo desplegable: limpia la selección y reutiliza
  // el único selector superior para elegir otro cliente/proveedor.
  sel.value='';
  localStorage.removeItem('movementPartySelection');
  moveContext={type:document.getElementById('type')?.value||'salida',partyId:null,partyName:'',date:document.getElementById('moveDate')?.value||localDate()};
  actions?.classList.add('hidden');
  processed?.classList.add('hidden');
  if(hint)hint.textContent='';
  typeSwitch?.classList.remove('hidden');
  sel.focus();
  window.scrollTo({top:0,behavior:'smooth'});
}

async function setMovementType(type){
  const t=type==='entrada'?'entrada':'salida';
  const el=document.getElementById('type'); if(el)el.value=t;
  document.getElementById('moveTypeSalida')?.classList.toggle('active',t==='salida');
  document.getElementById('moveTypeEntrada')?.classList.toggle('active',t==='entrada');
  const label=document.getElementById('movementPartySelectLabel');
  const sel=document.getElementById('movementPartySelect');
  if(label)label.textContent=t==='entrada'?'Proveedor':'Cliente / Paqueteria';
  if(sel)sel.innerHTML='<option value="">Selecciona '+(t==='entrada'?'proveedor':'cliente / paqueteria')+'</option>';
  localStorage.removeItem('movementPartySelection');
  document.getElementById('movementTypeSwitch')?.classList.remove('hidden');
  document.getElementById('movementSelectedHint').textContent='';
  document.getElementById('movementProcessedOut')?.classList.add('hidden');
  await loadMovementPartyMenu();
}
function movementDateChanged(){
  const date=document.getElementById('moveDate').value||localDate();
  const sel=document.getElementById('movementPartySelect');
  if(sel?.value){
    const name=sel.options[sel.selectedIndex]?.text||'';
    moveContext={type:document.getElementById('type').value,partyId:sel.value,partyName:name,date};
    localStorage.setItem('movementPartySelection',JSON.stringify({type:moveContext.type,partyId:moveContext.partyId,date}));
    loadSelectedMovementProcessed();
  }else loadMovementPartyMenu();
}
async function selectMovementPartyFromSelect(){
  const sel=document.getElementById('movementPartySelect');
  if(!sel)return;
  if(!sel?.value){
    document.getElementById('movementProcessedOut')?.classList.add('hidden');
    document.getElementById('movementSelectedHint').textContent='';
    document.getElementById('movementTypeSwitch')?.classList.remove('hidden');
    document.getElementById('selectedPartyActions')?.classList.add('hidden');
    return;
  }
  await selectMovementParty(sel.value,sel.options[sel.selectedIndex].text);
}
async function loadMovementPartyMenu(){
  if(!document.getElementById('moveSetup'))return;
  const type=document.getElementById('type')?.value||'salida';
  const date=document.getElementById('moveDate').value||localDate();
  const sel=document.getElementById('movementPartySelect');
  const table=type==='entrada'?'suppliers':'customers';
  const label=type==='entrada'?'proveedor':'cliente / paqueteria';
  const [{data:parties,error:pe}]=await Promise.all([supa.from(table).select('id,name').order('name')]);
  if(pe){if(sel)sel.innerHTML='<option value="">No se pudo cargar la lista</option>';return}
  const saved=(()=>{try{return JSON.parse(localStorage.getItem('movementPartySelection')||'null')}catch(e){return null}})();
  const keep=saved&&saved.type===type&&saved.date===date?saved.partyId:'';
  if(sel){
    sel.innerHTML='<option value="">Selecciona '+label+'</option>'+(parties||[]).map(x=>`<option value="${escJs(x.id)}">${esc(x.name)}</option>`).join('');
    if(keep && (parties||[]).some(x=>x.id===keep))sel.value=keep;
  }
  document.getElementById('movementPartySelectLabel').textContent=type==='entrada'?'Proveedor':'Cliente / Paqueteria';
  const hasSelected=!!sel?.value;
  document.getElementById('movementTypeSwitch')?.classList.toggle('hidden',hasSelected);
  document.getElementById('selectedPartyActions')?.classList.toggle('hidden',!hasSelected);
  if(hasSelected){
    const name=sel.options[sel.selectedIndex]?.text||'';
    moveContext={type,partyId:sel.value,partyName:name,date};
    document.getElementById('movementSelectedHint').textContent='Seleccionado: '+name+' · '+date;
    await loadSelectedMovementProcessed();
  }else{
    document.getElementById('movementSelectedHint').textContent='';
    document.getElementById('movementProcessedOut')?.classList.add('hidden');
  }
}
async function queryMovementsForSelectedDay(date,type,field,partyId,select='id,product_id,quantity,unit_price,order_ref,created_at,movement_date'){
  const day=String(date||localDate()).slice(0,10);
  const bounds=movementDateBounds(day);
  const base=()=>supa.from('movements').select(select).eq('type',type).eq(field,partyId);
  const first=await base().gte('movement_date',bounds.start).lt('movement_date',bounds.end).order('created_at',{ascending:false}).limit(1000);
  if(first.error)return first;
  const rows=[...(first.data||[])];
  // Compatibilidad solo con registros antiguos cuyo movement_date es exactamente medianoche UTC.
  // No incorporar salidas con hora real del día local anterior.
  const nextDay=new Date(day+'T00:00:00Z'); nextDay.setUTCDate(nextDay.getUTCDate()+1);
  const utcStart=day+'T00:00:00.000Z', utcEnd=nextDay.toISOString();
  const fallback=await base().gte('movement_date',utcStart).lt('movement_date',utcEnd).order('created_at',{ascending:false}).limit(1000);
  if(fallback.error)return fallback;
  const seen=new Set(rows.map(r=>r.id));
  for(const row of (fallback.data||[])){
    const stamp=Date.parse(row.movement_date||'');
    const legacyMidnight=Number.isFinite(stamp)&&stamp%86400000===0;
    if(legacyMidnight&&!seen.has(row.id)){rows.push(row);seen.add(row.id)}
  }
  return {data:rows,error:null};
}

function movementDateBounds(date){
  // Día calendario de Ciudad de México (UTC-06:00), independiente de la zona del navegador.
  const day=String(date||localDate()).slice(0,10);
  const start=new Date(day+'T00:00:00-06:00');
  const next=new Date(day+'T00:00:00Z'); next.setUTCDate(next.getUTCDate()+1);
  const nextDay=next.toISOString().slice(0,10);
  const end=new Date(nextDay+'T00:00:00-06:00');
  return {start:start.toISOString(),end:end.toISOString()};
}


async function loadSelectedMovementProcessed(){
  const out=document.getElementById('movementProcessedOut');
  if(!out)return;
  if(!moveContext?.partyId){await renderSystemMovementBlock('movementProcessedOut',document.getElementById('moveDate')?.value||localDate(),document.getElementById('type')?.value||'salida');out.classList.remove('hidden');return;}
  const requestSeq=window.__movementProcessedRequestSeq=(window.__movementProcessedRequestSeq||0)+1;
  const requestContext={type:moveContext.type,partyId:moveContext.partyId,date:moveContext.date||localDate()};
  out.classList.remove('hidden');
  out.innerHTML='<div class="status"><b>Cargando movimientos registrados…</b></div>';
  const field=requestContext.type==='entrada'?'supplier_id':'customer_id';
  const date=requestContext.date;
  const bounds=movementDateBounds(date);
  const {data,error}=await queryMovementsForSelectedDay(date,requestContext.type,field,requestContext.partyId,'id,product_id,quantity,unit_price,order_ref,created_at,movement_date');
  if(requestSeq!==window.__movementProcessedRequestSeq)return;
  if(error){out.innerHTML='<div class="status" style="color:#ff9aa7">No se pudo cargar la lista registrada: '+esc(error.message)+'</div>';return}
  const ids=[...new Set((data||[]).map(x=>x.product_id).filter(Boolean))];
  let products=[];
  if(ids.length){const r=await supa.from('products').select('id,name,sku,barcode').in('id',ids);if(requestSeq!==window.__movementProcessedRequestSeq)return;if(r.error){out.innerHTML='<div class="status" style="color:#ff9aa7">No se pudieron cargar los productos: '+esc(r.error.message)+'</div>';return}products=r.data||[]}
  const pmap={};products.forEach(p=>pmap[p.id]=p);
  const groups={};
  for(const m of(data||[])){const g=groups[m.product_id]||(groups[m.product_id]={qty:0,total:0});g.qty+=Number(m.quantity||0);g.total+=Number(m.quantity||0)*Number(m.unit_price||0)}
  const arr=Object.entries(groups).map(([id,g])=>({id,p:pmap[id]||{},...g})).sort((a,b)=>String(a.p.name||'').localeCompare(String(b.p.name||''),'es'));
  if(requestSeq!==window.__movementProcessedRequestSeq)return;
  const title=requestContext.type==='entrada'?'proveedor':'cliente / paqueteria';
  if(!arr.length){out.innerHTML='<details open><summary><b>Movimientos registrados</b></summary><div class="muted" style="margin-top:8px">No hay productos registrados para esta '+title+' en la fecha seleccionada.</div></details>';await renderSystemMovementBlock('movementProcessedOut',date,requestContext.type);return}
  const pieces=arr.reduce((a,x)=>a+x.qty,0);
  const totalAmount=arr.reduce((sum,x)=>sum+Number(x.total||0),0);
  out.innerHTML='<details open><summary><b>Movimientos registrados</b> · '+arr.length+' producto(s) · '+pieces+' pieza(s)'+(isAdminSession()?' · Monto total: '+moneyMX(totalAmount):'')+'</summary><div class="movement-processed-list">'+arr.map(x=>{const pid=escJs(x.id);return `<div class="card saved-move-item" style="margin:8px 0;padding:10px"><div class="saved-move-main"><div style="min-width:0"><div style="font-weight:700">${esc(x.p.name||'Producto')}</div><div class="muted" style="margin-top:2px">SKU: ${esc(x.p.sku||'—')} · Código: ${esc(x.p.barcode||'—')}</div>${isAdminSession()?`<div class="muted" style="margin-top:5px">Valor unitario: ${moneyMX(x.qty?x.total/x.qty:0)} · Total por ${x.qty} pieza(s): <b>${moneyMX(x.total)}</b></div>`:''}</div><div class="saved-move-qty"><span class="muted">Piezas</span><b>${x.qty}</b><button type="button" class="ghost saved-adjust-btn" onclick="toggleSavedAdjust('${pid}',${x.qty},'setup-')">⚙️ Ajustar</button></div></div><div id="setup-adjust-${pid}" class="hidden editbox" style="margin-top:8px"><div class="muted">Cantidad actualmente grabada: <b>${x.qty}</b></div><div class="row" style="align-items:center;margin-top:8px"><button type="button" class="ghost" onclick="changeSavedAdjust('${pid}',-1,'setup-')">−</button><input id="setup-adjustQty-${pid}" type="number" min="0" step="1" value="${x.qty}" style="text-align:center;font-size:18px;font-weight:700"><button type="button" class="ghost" onclick="changeSavedAdjust('${pid}',1,'setup-')">+</button></div><div class="row" style="margin-top:8px"><button type="button" onclick="saveSavedAdjust('${pid}',${x.qty},'setup-')">💾 Guardar</button><button type="button" class="ghost" onclick="toggleSavedAdjust('${pid}',${x.qty},'setup-')">Cancelar</button></div><div id="setup-adjustMsg-${pid}" class="muted" style="margin-top:5px"></div></div></div>`}).join('')+'</div></details>';
  await renderSystemMovementBlock('movementProcessedOut',date,requestContext.type);
}

async function selectMovementParty(id,name){
  const type=document.getElementById('type')?.value||'salida';
  const date=document.getElementById('moveDate').value||localDate();
  if(!id)return;
  moveContext={type,partyId:id,partyName:name,date};
  localStorage.setItem('movementPartySelection',JSON.stringify({type,partyId:id,date}));
  const sel=document.getElementById('movementPartySelect');if(sel)sel.value=id;
  document.getElementById('movementTypeSwitch')?.classList.add('hidden');
  document.getElementById('movementSelectedHint').textContent='Seleccionado: '+name+' · '+date;
  document.getElementById('selectedPartyActions')?.classList.remove('hidden');
  // Permanecer en la pantalla principal para que el usuario vea inmediatamente
  // el historial del día antes de iniciar una nueva captura.
  await loadSelectedMovementProcessed();
}
function continueMoveFromNewParty(){
  const type=document.getElementById('type')?.value||'salida';
  const sel=document.getElementById(type==='entrada'?'supplierSelect':'customerSelect');
  if(!sel?.value){toggleAddParty(true);return}
  selectMovementParty(sel.value,sel.options[sel.selectedIndex].text);
}
function restoreMovementParty(){loadMovementPartyMenu()}
function previewSelectedParty(){loadMovementPartyMenu()}
function togglePartyFields(){loadMovementPartyMenu()}
function continueMove(){
  const type=document.getElementById('type')?.value||'salida';
  const sel=document.getElementById(type==='entrada'?'supplierSelect':'customerSelect');
  if(!sel?.value){toggleAddParty(true);return}
  selectMovementParty(sel.value,sel.options[sel.selectedIndex].text);
}
function openMoveCapture(){
  pendingLines=[];pendingConfirmProduct=null;
  document.getElementById('moveSetup').classList.add('hidden');
  document.getElementById('moveCapture').classList.remove('hidden');
  document.getElementById('moveTypeLabel').textContent=moveContext.type==='entrada'?'ENTRADA':'SALIDA';
  document.getElementById('movePartyLabel').textContent=moveContext.partyName;
  document.getElementById('moveDateLabel').textContent=moveContext.date;
  document.getElementById('productSearch').value='';
  document.getElementById('moveResults').classList.add('hidden');
  document.getElementById('qtyConfirm').classList.add('hidden');
  renderPendingLines();
  loadSavedMoves();
  // Colocar el cursor en el buscador sin desplegar el teclado móvil.
  focusProductSearchWithoutKeyboard();
}
function focusProductSearchWithoutKeyboard(){
  const input=document.getElementById('productSearch');
  if(!input)return;
  clearTimeout(moveKeyboardHideTimer);
  input.readOnly=true;
  input.focus({preventScroll:true});
  try{input.setSelectionRange(input.value.length,input.value.length)}catch(e){}
}
function enableProductSearchKeyboard(event){
  const input=document.getElementById('productSearch');
  if(!input)return;
  // El teclado solo se permite tras una acción explícita del usuario sobre el campo.
  if(input.readOnly){
    input.readOnly=false;
    input.focus();
    try{input.setSelectionRange(input.value.length,input.value.length)}catch(e){}
  }
}
async function backToMoveSetup(){
  if(pendingLines.length && !confirm('Tienes productos pendientes de guardar. ¿Quieres descartarlos?')) return;
  try{stopScan();}catch(e){}
  pendingLines=[];pendingConfirmProduct=null;
  const capture=document.getElementById('moveCapture'),setup=document.getElementById('moveSetup');
  if(capture)capture.classList.add('hidden');
  if(setup)setup.classList.remove('hidden');
  const ps=document.getElementById('productSearch');if(ps)ps.value='';
  document.getElementById('moveResults')?.classList.add('hidden');
  document.getElementById('qtyConfirm')?.classList.add('hidden');
  document.getElementById('selectedProduct')?.classList.add('hidden');
  renderPendingLines();
  // Regresar a la pantalla principal de Movimientos: Entrada / Salida.
  // Se limpia la selección de proveedor/paquetería para que el usuario vuelva
  // a elegir el tipo de movimiento desde cero.
  document.getElementById('move')?.classList.remove('hidden');
  moveContext=null;
  localStorage.removeItem('movementPartySelection');
  const typeSwitch=document.getElementById('movementTypeSwitch');
  if(typeSwitch)typeSwitch.classList.remove('hidden');
  document.getElementById('selectedPartyActions')?.classList.add('hidden');
  document.getElementById('movementSelectedHint')&&(document.getElementById('movementSelectedHint').textContent='');
  document.getElementById('movementProcessedOut')?.classList.add('hidden');
  const partySel=document.getElementById('movementPartySelect');
  if(partySel)partySel.value='';
  await loadMovementPartyMenu();
  window.scrollTo({top:0,behavior:'smooth'});
}
async function loadQuickProveedores(force=false){
  if(!force && quickProveedoresBaseKey===activeBaseKey && quickProveedores.length)return quickProveedores;
  const baseAtRequest=activeBaseKey;
  const {data,error}=await supa.from('suppliers').select('id,name').order('name');
  if(error){quickProveedores=[];quickProveedoresBaseKey=baseAtRequest;return []}
  // Evita que una respuesta atrasada de otra base contamine la base actual.
  if(baseAtRequest!==activeBaseKey)return [];
  quickProveedores=data||[];
  quickProveedoresBaseKey=activeBaseKey;
  return quickProveedores;
}
function counterpartSupplierName(){
  // El nombre real del proveedor en ODKL es BikerBeat (con 'r').
  // En Bikebeat el proveedor contraparte es ODKL.
  return activeBaseKey==='bikebeat'?'ODKL':'BikerBeat';
}
async function getCounterpartSupplier(){
  const expected=normalizePartyName(counterpartSupplierName());
  // Consultar directamente la base activa evita reutilizar una lista de proveedores
  // que se haya cargado cuando estábamos en la otra base.
  const expectedNames=activeBaseKey==='bikebeat'?['ODKL']:['BikerBeat','Bikebeat'];
  const {data,error}=await supa.from('suppliers').select('id,name').in('name',expectedNames).order('name').limit(10);
  if(!error){
    const found=(data||[]).find(x=>normalizePartyName(x.name)===expected);
    if(found){
      if(quickProveedoresBaseKey===activeBaseKey){
        const i=quickProveedores.findIndex(x=>x.id===found.id);
        if(i>=0)quickProveedores[i]=found;else quickProveedores.push(found);
      }
      return found;
    }
  }
  // Fallback a la caché actual por si la consulta ilike fue restringida por RLS.
  await loadQuickProveedores();
  return (quickProveedores||[]).find(x=>normalizePartyName(x.name)===expected)||null;
}
function renderQuickProveedorOptions(counterpart){
  if(!counterpart)return '<option value="">Proveedor '+esc(counterpartSupplierName())+' no encontrado</option>';
  return `<option value="${escJs(counterpart.id)}">${esc(counterpart.name)}</option>`;
}
function scheduleMoveSearch(){
  clearTimeout(moveSearchDebounce);
  clearTimeout(moveKeyboardHideTimer);
  // Consultar inmediatamente, sin retrasar la búsqueda en la base.
  searchMoveProducts();
  // Si el usuario deja de escribir, ocultar el teclado móvil sin perder los resultados.
  moveKeyboardHideTimer=setTimeout(()=>{
    const input=document.getElementById('productSearch');
    if(input && document.activeElement===input){input.blur();input.readOnly=true;}
  },850);
}
async function searchMoveProducts(){
  const requestId=++moveSearchRequestId;
  if(document.getElementById('moveCapture').classList.contains('hidden')) return [];
  let term=document.getElementById('productSearch').value.trim(),out=document.getElementById('moveResults');
  if(!term){out.classList.add('hidden');out.innerHTML='';return []}
  const currentMoveType=document.getElementById('type')?.value||'salida';
  let data=null,error=null;
  const exact=await supa.from('products').select('id,sku,barcode,name,unit,stock,purchase_price,sale_price,description,active').or(`sku.eq.${term},barcode.eq.${term}`).eq('active',true).limit(8);
  if(requestId!==moveSearchRequestId)return;
  if(!exact.error && exact.data?.length){data=exact.data;}else{
    const r=await supa.from('products').select('id,sku,barcode,name,unit,stock,purchase_price,sale_price,description,active').or(`sku.ilike.%${term}%,barcode.ilike.%${term}%,name.ilike.%${term}%`).eq('active',true).order('name').limit(8);
    data=r.data; error=r.error;
  }
  if(requestId!==moveSearchRequestId)return;
  if(currentMoveType==='salida')await loadQuickProveedores();
  const counterpartSupplier=currentMoveType==='salida'?await getCounterpartSupplier():null;
  if(requestId!==moveSearchRequestId)return;
  if(error){out.classList.remove('hidden');out.textContent=error.message;return null}
  if(!data?.length){out.classList.remove('hidden');out.innerHTML='<div class="status">No se encontraron productos.</div>';return []}
  out.classList.remove('hidden');
  out.innerHTML='<div class="muted" style="margin-bottom:6px"><b>Producto</b> · resultados que coinciden con tu búsqueda</div>'+data.map(p=>{
    return `<div class="resultItem movement-product-result">
      <button type="button" class="movement-product-result-main" onclick="selectMoveProduct('${escJs(p.id)}')">
        <span><b>Descripción:</b> ${esc(p.description||p.name||'—')}</span>
        <span><b>SKU:</b> ${esc(p.sku||'—')}</span>
        <span><b>Stock actual:</b> <b>${Number(p.stock||0)}</b></span>
        <span><b>Precio de compra:</b> $${Number(p.purchase_price||0).toFixed(2)}</span>
      </button>
      <details class="quick-entry-box" onclick="event.stopPropagation()">
        <summary onclick="closeScanForQuickEntry(event)">＋ Entrada por proveedor</summary>
        <div class="quick-entry-form" onclick="event.stopPropagation()">
          <label><span>Proveedor</span><select id="quick-party-${escJs(p.id)}" ${currentMoveType==='salida'?'disabled':''}>${currentMoveType==='salida'?renderQuickProveedorOptions(counterpartSupplier):renderQuickProveedorOptions()}</select></label>
          <label class="quick-qty"><span>Piezas</span><input id="quick-qty-${escJs(p.id)}" type="number" min="1" step="1" value="1" inputmode="numeric"></label>
          <button type="button" onclick="quickRegisterSupplierEntry(event,'${escJs(p.id)}')">Registrar entrada</button>
        </div>
        <div id="quick-msg-${escJs(p.id)}" class="quick-entry-msg"></div>
      </details>
    </div>`;
  }).join('');
  return data;
}
function closeScanForQuickEntry(event){
  // Al abrir la entrada rápida desde los resultados, apagar la cámara y
  // liberar inmediatamente la transmisión compartida y los temporizadores.
  try{stopScan()}catch(e){}
  if(event)event.stopPropagation();
}

async function quickRegisterSupplierEntry(event,productId){
  event?.stopPropagation();
  const party=document.getElementById('quick-party-'+productId),qtyEl=document.getElementById('quick-qty-'+productId),msg=document.getElementById('quick-msg-'+productId);
  const supplierId=party?.value||'',q=Math.floor(Number(qtyEl?.value||0));
  if(!supplierId){if(msg)msg.textContent=`No se encontró el proveedor ${counterpartSupplierName()} en esta base.`;return}
  const expectedSupplier=await getCounterpartSupplier();
  if(!expectedSupplier || supplierId!==expectedSupplier.id){if(msg)msg.textContent=`Esta entrada por proveedor solo puede registrarse desde ${counterpartSupplierName()}.`;return}
  if(q<1){if(msg)msg.textContent='Captura una cantidad válida de piezas.';return}
  if(!user){if(msg)msg.textContent='La sesión ya no está activa.';return}
  if(msg)msg.textContent='Registrando entrada…';
  const {data:p,error:pe}=await supa.from('products').select('id,sku,name,purchase_price,stock').eq('id',productId).single();
  if(pe||!p){if(msg)msg.textContent='No se pudo cargar el producto.';return}
  const date=moveContext?.date||document.getElementById('moveDate')?.value||localDate();
  let orderRef;
  try{orderRef=await nextOrderRef(p,date)}catch(e){if(msg)msg.textContent='No se pudo preparar el registro: '+e.message;return}
  const supplierName=expectedSupplier.name||counterpartSupplierName();
  let transfer=null;
  try{transfer=await prepareInterbaseTransfer(p,q,date,orderRef,supplierName);if(transfer)await applyInterbaseTransfer(transfer,q,date,orderRef)}
  catch(e){if(msg)msg.textContent=e.message;return}
  const entryUnitPrice=transfer?Number(transfer.targetProduct.purchase_price||0):Number(p.purchase_price||0); const {error}=await supa.from('movements').insert({product_id:p.id,type:'entrada',quantity:q,unit_price:entryUnitPrice,movement_date:date,order_ref:orderRef,user_id:user.id,supplier_id:supplierId,notes:transfer?`Entrada desde ${supplierName} · transferencia interbase`:'Entrada a stock registrada desde proveedor'});
  if(error){
    if(transfer){try{const {data:{session}}=await transfer.client.auth.getSession();await transfer.client.from('movements').insert({product_id:transfer.targetProduct.id,type:'entrada',quantity:q,unit_price:Number(transfer.targetProduct.purchase_price||0),movement_date:date,order_ref:orderRef,user_id:session?.user?.id,notes:`Reversión de transferencia fallida hacia ${activeBaseName()}`})}catch(comp){console.error('TRANSFER_COMPENSATION',comp)}}
    if(msg)msg.textContent='No se pudo registrar la entrada: '+error.message;return
  }
  if(msg)msg.textContent=`Entrada registrada: +${q} pieza(s) · ${supplierName}.`;
  if(qtyEl)qtyEl.value='1';
  await dash();
  await searchMoveProducts();
  await loadSavedMoves();
  await loadSelectedMovementProcessed();
}

async function selectMoveProduct(id){
  // Liberar cámara y temporizadores en cuanto se elige un resultado.
  try{stopScan();}catch(e){}
  let {data:p,error}=await supa.from('products').select('id,sku,barcode,name,unit,stock,purchase_price,sale_price,description,active').eq('id',id).single();
  if(error||!p)return;
  pendingConfirmProduct=p;
  // Una vez seleccionado el producto, limpiamos inmediatamente el buscador
  // para poder capturar o escanear otro producto sin borrar manualmente.
  const searchInput=document.getElementById('productSearch');
  if(searchInput){searchInput.value='';searchInput.blur();searchInput.readOnly=true;}
  clearTimeout(moveKeyboardHideTimer);
  document.getElementById('moveResults').classList.add('hidden');
  document.getElementById('selectedProduct').classList.remove('hidden');
  document.getElementById('selectedProduct').innerHTML=`<div class="editbox"><div><b>Producto</b></div><div style="font-size:18px;margin-top:4px"><b>${esc(p.name)}</b></div><div class="muted" style="margin-top:6px">SKU: ${esc(p.sku||'—')} · Código de barras: ${esc(p.barcode||'—')} · Unidad: ${esc(p.unit||'—')}</div><div style="margin-top:6px">Stock actual: <b>${Number(p.stock||0)}</b> · Precio compra: <b>$${Number(p.purchase_price||0).toFixed(2)}</b> · Precio venta: <b>$${Number(p.sale_price||0).toFixed(2)}</b></div></div>`;
  openQuantityConfirm(p);
}
function openQuantityConfirm(p){
  document.getElementById('qtyConfirm').classList.remove('hidden');
  document.getElementById('confirmQty').value=1;
  document.getElementById('qtyProductInfo').innerHTML=`<b>${esc(p.name)}</b> · SKU ${esc(p.sku||'—')} · código ${esc(p.barcode||'—')}`;
  updateQtyHelp();
  // No enfocar automáticamente: el teclado móvil debe abrirse solo cuando el usuario toque la cantidad.
  const qtyInput=document.getElementById('confirmQty');
  if(qtyInput){qtyInput.blur();}

}
function changePendingQty(delta){const el=document.getElementById('confirmQty');el.value=Math.max(1,Number(el.value||1)+delta);updateQtyHelp()}
function temporaryAvailable(p){const already=pendingLines.find(x=>x.product.id===p.id)?.quantity||0;return moveContext.type==='salida'?Math.max(0,Number(p.stock||0)-already):Number(p.stock||0)+already}
function updateQtyHelp(){
  if(!pendingConfirmProduct)return;
  const p=pendingConfirmProduct;
  const already=pendingLines.find(x=>x.product.id===p.id)?.quantity||0;
  const available=Number(p.stock||0)-already;
  document.getElementById('qtyHelp').textContent=moveContext.type==='salida'?`Disponible temporalmente para esta captura: ${available} pieza(s).`:`Stock actual: ${Number(p.stock||0)} pieza(s). Al guardar se actualizará con las cantidades capturadas.`;
  if(moveContext.type==='salida'){
    getDbKitAvailable(p).then(n=>{if(n!==null&&pendingConfirmProduct?.id===p.id){document.getElementById('qtyHelp').textContent=`Kit virtual · disponibilidad calculada por componentes: ${n} kit(s). Se descontarán los SKU componentes, no el SKU del kit.`}}).catch(e=>{if(pendingConfirmProduct?.id===p.id)document.getElementById('qtyHelp').textContent=e.message});
  }
}
document.addEventListener('input',e=>{if(e.target.id==='confirmQty')updateQtyHelp()});
function cancelQuantity(){
  try{stopScan()}catch(e){}
  pendingConfirmProduct=null;
  document.getElementById('qtyConfirm').classList.add('hidden');
  document.getElementById('selectedProduct').classList.add('hidden');
  document.getElementById('moveResults').classList.add('hidden');
  document.getElementById('productSearch').value='';
  // Cancelar la selección vuelve al resumen sin borrar el cliente/proveedor elegido.
  document.getElementById('moveCapture').classList.add('hidden');
  document.getElementById('moveSetup').classList.remove('hidden');
  document.getElementById('selectedPartyActions').classList.remove('hidden');
  window.scrollTo({top:0,behavior:'smooth'});
}
async function confirmQuantity(){
  if(!pendingConfirmProduct)return;
  const p=pendingConfirmProduct,q=Math.floor(Number(document.getElementById('confirmQty').value||0));
  if(q<1)return;
  const existing=pendingLines.find(x=>x.product.id===p.id),already=existing?.quantity||0;
  // Los kits con receta de varios SKU son virtuales: validar y convertir la venta en salidas
  // de componentes; nunca modificar el stock del SKU del kit.
  if(moveContext.type==='salida'){
    let kitRecipe;
    try{kitRecipe=await getDbKitRecipe(p)}catch(e){document.getElementById('qtyHelp').textContent=e.message;return}
    if(kitRecipe){
      const available=Math.max(0,Math.min(...kitRecipe.components.map(c=>Math.floor(Number(c.product.stock||0)/c.quantity))));
      if(q>available){document.getElementById('qtyHelp').textContent=`Stock insuficiente para ${q} kit(s). Disponibles por componentes: ${available}. No se guardó la salida.`;return}
      const totalWeight=kitRecipe.components.reduce((s,c)=>s+Math.max(0,Number(c.product.sale_price||0))*c.quantity,0);
      for(const c of kitRecipe.components){
        const componentQty=q*c.quantity;
        const alloc=totalWeight>0?(Number(c.product.sale_price||0)*c.quantity/totalWeight)*Number(p.sale_price||0):Number(p.sale_price||0)/kitRecipe.components.length;
        pendingLines.push({product:c.product,quantity:componentQty,_kitSaleName:p.name,_kitSaleSku:p.sku||'',_kitUnitPrice:alloc/Math.max(1,c.quantity)});
      }
      pendingConfirmProduct=null;
      await saveMoveBatch();
      document.getElementById('qtyConfirm').classList.add('hidden');
      document.getElementById('selectedProduct').classList.add('hidden');
      document.getElementById('productSearch').value='';
      renderPendingLines();
      const searchInput=document.getElementById('productSearch');
      if(searchInput){searchInput.blur();searchInput.readOnly=true;}
      clearTimeout(moveKeyboardHideTimer);focusProductSearchWithoutKeyboard();
      return;
    }
  }
  // Permitir capturar la cantidad solicitada aunque falte stock local; saveMoveBatch
  // transferirá primero el faltante desde la otra base o mostrará el motivo si no es posible.
  if(moveContext.type==='salida' && !isConfiguredKit(p) && Number(p.stock||0)<already+q && activeBaseKey==='bikebeat'){document.getElementById('qtyHelp').textContent='Stock de Bikebeat insuficiente; se verificará ODKL para transferir únicamente las piezas faltantes.';}
  if(existing)existing.quantity+=q;else pendingLines.push({product:p,quantity:q});
  // El botón Agregar también guarda inmediatamente.
  // Así ya no existe un segundo botón de Guardar movimiento.
  await saveMoveBatch();
  pendingConfirmProduct=null;
  document.getElementById('qtyConfirm').classList.add('hidden');
  document.getElementById('selectedProduct').classList.add('hidden');
  document.getElementById('productSearch').value='';
  renderPendingLines();
  const searchInput=document.getElementById('productSearch');
  if(searchInput){searchInput.blur();searchInput.readOnly=true;}
  clearTimeout(moveKeyboardHideTimer);
  // Tras guardar, dejar el cursor listo para el siguiente producto sin abrir teclado.
  focusProductSearchWithoutKeyboard();
}
function adjustLine(id,delta){const line=pendingLines.find(x=>x.product.id===id);if(!line)return;line.quantity=Math.max(0,line.quantity+delta);if(line.quantity===0)pendingLines=pendingLines.filter(x=>x.product.id!==id);renderPendingLines()}
function removeLine(id){pendingLines=pendingLines.filter(x=>x.product.id!==id);renderPendingLines()}
function renderPendingLines(){
  const out=document.getElementById('pendingLinesOut'),count=document.getElementById('pendingLinesCount'),pieces=document.getElementById('pendingPiecesCount'),btn=document.getElementById('saveBatchBtn');
  if(count) count.textContent=pendingLines.length;
  if(pieces) pieces.textContent=pendingLines.reduce((a,x)=>a+x.quantity,0);
  if(btn) btn.disabled=!pendingLines.length;
  if(!pendingLines.length){out.className='status';out.textContent='Aún no has agregado productos.';return}
  const movementTotal=pendingLines.reduce((sum,x)=>sum+(moveContext.type==='entrada'?Number(x.product.purchase_price||0):Number(x.product.sale_price||0))*x.quantity,0);
  out.className='';out.innerHTML='<table class="table"><tr><th>Producto</th><th>SKU</th><th>Stock disponible temporal</th><th>Piezas</th><th>Precio</th><th>Importe</th><th></th></tr>'+pendingLines.map(x=>{const price=moveContext.type==='entrada'?Number(x.product.purchase_price||0):Number(x.product.sale_price||0);const tempStock=moveContext.type==='salida'?Math.max(0,Number(x.product.stock||0)-x.quantity):Number(x.product.stock||0)+x.quantity;return `<tr><td>${x._kitSaleName?`<small>Venta kit: ${esc(x._kitSaleName)}</small><br>`:''}${esc(x.product.name)}</td><td>${esc(x.product.sku||'—')}</td><td><b>${tempStock}</b></td><td><button class="ghost" onclick="adjustLine('${escJs(x.product.id)}',-1)">−</button> <b>${x.quantity}</b> <button class="ghost" onclick="adjustLine('${escJs(x.product.id)}',1)">+</button></td><td>$${price.toFixed(2)}</td><td>$${(price*x.quantity).toFixed(2)}</td><td><button class="ghost" onclick="removeLine('${escJs(x.product.id)}')">Quitar</button></td></tr>`}).join('')+'</table>'+(isAdminSession()?'<div class="card" style="margin-top:10px"><b>Monto total del movimiento: '+moneyMX(movementTotal)+'</b></div>':'');
}
async function nextOrderRef(p,dateStr){
  const dayPrefix=dateFolioPrefix(dateStr)+'_';
  const {data,error}=await supa.from('movements').select('order_ref').like('order_ref',dayPrefix+'%');
  if(error)throw error;let max=0;
  for(const row of(data||[])){const m=String(row.order_ref||'').match(/^\d{6}_.+_(\d+)$/);if(m)max=Math.max(max,Number(m[1])||0)}
  return `${dayPrefix}${p.sku}_${max+1}`;
}
async function saveMoveBatch(){
  if(!pendingLines.length)return;
  if(!moveContext.partyId)return document.getElementById('moveMsg').textContent='Selecciona primero el proveedor/paqueteria.';
  const btn=document.getElementById('saveBatchBtn');if(btn)btn.disabled=true;document.getElementById('moveMsg').textContent='Guardando movimiento…';
  // El folio se genera una sola vez al guardar el conjunto completo, nunca por escaneo.
  let orderRef;try{orderRef=await nextOrderRef(pendingLines[0].product,moveContext.date)}catch(e){btn.disabled=false;return document.getElementById('moveMsg').textContent='No se pudo preparar el movimiento: '+e.message}
  const movementDate=moveContext.date||localDate();
  const marketplaceOrderRef=moveContext.type==='salida' && /mercado libre|^ml\b/i.test(String(moveContext.partyName||'')) ? (document.getElementById('mlManualOrderRef')?.value||'').trim() : '';
  if(marketplaceOrderRef){
    const {data:duplicateRows,error:duplicateError}=await supa.from('movements').select('id').eq('type','salida').eq('reference',marketplaceOrderRef).limit(1);
    if(duplicateError){if(btn)btn.disabled=false;return document.getElementById('moveMsg').textContent='No se pudo verificar si el pedido ya tiene salida: '+duplicateError.message;}
    if(duplicateRows?.length){if(btn)btn.disabled=false;return document.getElementById('moveMsg').textContent='Este número de pedido ya aparece en una salida. Revisa los movimientos para evitar descontarlo dos veces.';}
  }
  // Si Bikebeat no alcanza para completar una salida, transferir únicamente la diferencia desde ODKL.
  // Primero se registran ambos movimientos de transferencia; después se guarda la salida normal.
  const shortageTransfers=[];
  if(moveContext.type==='salida' && activeBaseKey==='bikebeat'){
    try{
      const counterpartSupplier=await getCounterpartSupplier();
      for(const line of pendingLines){
        // Kits QTY/SKU se completan con su componente en la base activa; no transferir el Kit.
        if(isConfiguredKit(line.product)) continue;
        const localStock=Number(line.product.stock||0);
        const shortage=Math.max(0,Number(line.quantity||0)-localStock);
        if(!shortage)continue;
        if(!counterpartSupplier)throw new Error('No se encontró el proveedor ODKL en Bikebeat. No se puede transferir inventario automáticamente.');
        const transfer=await prepareInterbaseTransfer(line.product,shortage,movementDate,orderRef,'ODKL');
        if(!transfer)throw new Error('No se pudo preparar la transferencia desde ODKL.');
        await applyInterbaseTransfer(transfer,shortage,movementDate,orderRef);
        const {error:entryError}=await supa.from('movements').insert({
          product_id:line.product.id,type:'entrada',quantity:shortage,
          unit_price:Number(transfer.targetProduct.purchase_price||line.product.purchase_price||0),
          movement_date:movementDate,order_ref:orderRef,user_id:user.id,
          supplier_id:counterpartSupplier.id,
          notes:`Transferencia automática desde ODKL para completar salida · ${orderRef}`
        });
        if(entryError){
          try{
            const {data:{session}}=await transfer.client.auth.getSession();
            await transfer.client.from('movements').insert({
              product_id:transfer.targetProduct.id,type:'entrada',quantity:shortage,
              unit_price:Number(transfer.targetProduct.purchase_price||0),movement_date:movementDate,
              order_ref:orderRef,user_id:session?.user?.id,
              notes:`Reversión: falló entrada de transferencia a Bikebeat · ${orderRef}`
            });
          }catch(comp){console.error('SHORTAGE_TRANSFER_COMPENSATION',comp)}
          throw new Error('ODKL ya registró la salida, pero falló la entrada en Bikebeat. Se intentó compensar automáticamente: '+entryError.message);
        }
        line.product.stock=localStock+shortage;
        shortageTransfers.push({transfer,quantity:shortage,product:line.product});
      }
    }catch(e){
      for(const t of shortageTransfers){
        try{
          await supa.from('movements').insert({
            product_id:t.product.id,type:'salida',quantity:t.quantity,
            unit_price:Number(t.product.purchase_price||0),movement_date:movementDate,
            order_ref:orderRef,user_id:user.id,
            notes:`Reversión de entrada por transferencia incompleta desde ODKL · ${orderRef}`
          });
          const {data:{session}}=await t.transfer.client.auth.getSession();
          await t.transfer.client.from('movements').insert({
            product_id:t.transfer.targetProduct.id,type:'entrada',quantity:t.quantity,
            unit_price:Number(t.transfer.targetProduct.purchase_price||0),movement_date:movementDate,
            order_ref:orderRef,user_id:session?.user?.id,
            notes:`Reversión de salida por transferencia incompleta hacia Bikebeat · ${orderRef}`
          });
        }catch(comp){console.error('SHORTAGE_TRANSFER_ROLLBACK',comp)}
      }
      if(btn)btn.disabled=false;
      document.getElementById('moveMsg').textContent=e.message;
      return;
    }
  }
  // Comportamiento simétrico: si la salida se captura en ODKL, completar el faltante desde Bikebeat.
  if(moveContext.type==='salida' && activeBaseKey==='odkl'){
    try{
      const counterpartSupplier=await getCounterpartSupplier();
      for(const line of pendingLines){
        // Kits QTY/SKU se completan con su componente en la base activa; no transferir el Kit.
        if(isConfiguredKit(line.product)) continue;
        const localStock=Number(line.product.stock||0);
        const shortage=Math.max(0,Number(line.quantity||0)-localStock);
        if(!shortage)continue;
        if(!counterpartSupplier)throw new Error('No se encontró el proveedor BikerBeat en ODKL. No se puede transferir inventario automáticamente.');
        const transfer=await prepareInterbaseTransfer(line.product,shortage,movementDate,orderRef,'BikerBeat');
        if(!transfer)throw new Error('No se pudo preparar la transferencia desde Bikebeat.');
        // Registra la salida en Bikebeat con cliente ODKL.
        await applyInterbaseTransfer(transfer,shortage,movementDate,orderRef);
        // Registra la entrada correspondiente en ODKL con proveedor BikerBeat.
        const {error:entryError}=await supa.from('movements').insert({
          product_id:line.product.id,type:'entrada',quantity:shortage,
          unit_price:Number(transfer.targetProduct.purchase_price||line.product.purchase_price||0),
          movement_date:movementDate,order_ref:orderRef,user_id:user.id,
          supplier_id:counterpartSupplier.id,
          notes:`Transferencia automática desde Bikebeat para completar salida · ${orderRef}`
        });
        if(entryError){
          try{
            const {data:{session}}=await transfer.client.auth.getSession();
            await transfer.client.from('movements').insert({
              product_id:transfer.targetProduct.id,type:'entrada',quantity:shortage,
              unit_price:Number(transfer.targetProduct.purchase_price||0),movement_date:movementDate,
              order_ref:orderRef,user_id:session?.user?.id,
              notes:`Reversión: falló entrada de transferencia a ODKL · ${orderRef}`
            });
          }catch(comp){console.error('SHORTAGE_TRANSFER_COMPENSATION',comp)}
          throw new Error('Bikebeat ya registró la salida, pero falló la entrada en ODKL. Se intentó compensar automáticamente: '+entryError.message);
        }
        line.product.stock=localStock+shortage;
        shortageTransfers.push({transfer,quantity:shortage,product:line.product});
      }
    }catch(e){
      for(const t of shortageTransfers){
        try{
          await supa.from('movements').insert({product_id:t.product.id,type:'salida',quantity:t.quantity,unit_price:Number(t.product.purchase_price||0),movement_date:movementDate,order_ref:orderRef,user_id:user.id,notes:`Reversión de entrada por transferencia incompleta desde Bikebeat · ${orderRef}`});
          const {data:{session}}=await t.transfer.client.auth.getSession();
          await t.transfer.client.from('movements').insert({product_id:t.transfer.targetProduct.id,type:'entrada',quantity:t.quantity,unit_price:Number(t.transfer.targetProduct.purchase_price||0),movement_date:movementDate,order_ref:orderRef,user_id:session?.user?.id,notes:`Reversión de salida por transferencia incompleta hacia ODKL · ${orderRef}`});
        }catch(comp){console.error('SHORTAGE_TRANSFER_ROLLBACK',comp)}
      }
      if(btn)btn.disabled=false;
      document.getElementById('moveMsg').textContent=e.message;
      return;
    }
  }
  if(moveContext.type==='salida'){
    for(const line of pendingLines){
      if(isConfiguredKit(line.product)) continue;
      if(Number(line.product.stock||0)<line.quantity){
        for(const t of shortageTransfers){
          try{
            await supa.from('movements').insert({product_id:t.product.id,type:'salida',quantity:t.quantity,unit_price:Number(t.product.purchase_price||0),movement_date:movementDate,order_ref:orderRef,user_id:user.id,notes:`Reversión de transferencia fallida · ${orderRef}`});
            const {data:{session}}=await t.transfer.client.auth.getSession();
            await t.transfer.client.from('movements').insert({product_id:t.transfer.targetProduct.id,type:'entrada',quantity:t.quantity,unit_price:Number(t.transfer.targetProduct.purchase_price||0),movement_date:movementDate,order_ref:orderRef,user_id:session?.user?.id,notes:`Reversión de transferencia fallida hacia Bikebeat · ${orderRef}`});
          }catch(comp){console.error('SHORTAGE_TRANSFER_ROLLBACK',comp)}
        }
        if(btn)btn.disabled=false;
        return document.getElementById('moveMsg').textContent=`Stock insuficiente para ${line.product.name}; no se registró la venta.`;
      }
    }
  }
  let rows=pendingLines.map(x=>({product_id:x.product.id,type:moveContext.type,quantity:x.quantity,unit_price:moveContext.type==='entrada'?Number(x.product.purchase_price||0):(Number.isFinite(Number(x._kitUnitPrice))?Number(x._kitUnitPrice):Number(x.product.sale_price||0)),movement_date:movementDate,order_ref:orderRef,reference:marketplaceOrderRef||null,notes:x._kitSaleName?`Venta kit virtual ${x._kitSaleName} (${x._kitSaleSku||'sin SKU kit'}) · componente ${x.product.sku||x.product.name}${marketplaceOrderRef?' · pedido '+marketplaceOrderRef:''}`:(marketplaceOrderRef?'Salida manual Mercado Libre · pedido '+marketplaceOrderRef:null),user_id:user.id,supplier_id:moveContext.type==='entrada'?moveContext.partyId:null,customer_id:moveContext.type==='salida'?moveContext.partyId:null}));
  let interbaseTransfers=[];
  if(moveContext.type==='entrada'){
    const supplierName=moveContext.partyName||'';
    try{
      for(const x of pendingLines){
        const transfer=await prepareInterbaseTransfer(x.product,x.quantity,movementDate,orderRef,supplierName);
        if(transfer){await applyInterbaseTransfer(transfer,x.quantity,movementDate,orderRef);x._transferUnitPrice=Number(transfer.targetProduct.purchase_price||0);interbaseTransfers.push({transfer,quantity:x.quantity})}
      }
    }catch(e){
      for(const t of interbaseTransfers){try{const {data:{session}}=await t.transfer.client.auth.getSession();await t.transfer.client.from('movements').insert({product_id:t.transfer.targetProduct.id,type:'entrada',quantity:t.quantity,unit_price:Number(t.transfer.targetProduct.purchase_price||0),movement_date:movementDate,order_ref:orderRef,user_id:session?.user?.id,notes:`Reversión de transferencia fallida hacia ${activeBaseName()}`})}catch(comp){console.error('TRANSFER_COMPENSATION',comp)}}
      if(btn)btn.disabled=false;document.getElementById('moveMsg').textContent=e.message;return
    }
  }
  const {error}=await supa.from('movements').insert(rows);
  if(error){
    for(const t of interbaseTransfers){try{const {data:{session}}=await t.transfer.client.auth.getSession();await t.transfer.client.from('movements').insert({product_id:t.transfer.targetProduct.id,type:'entrada',quantity:t.quantity,unit_price:Number(t.transfer.targetProduct.purchase_price||0),movement_date:movementDate,order_ref:orderRef,user_id:session?.user?.id,notes:`Reversión de transferencia fallida hacia ${activeBaseName()}`})}catch(comp){console.error('TRANSFER_COMPENSATION',comp)}}
    for(const t of shortageTransfers){
      try{
        await supa.from('movements').insert({product_id:t.product.id,type:'salida',quantity:t.quantity,unit_price:Number(t.product.purchase_price||0),movement_date:movementDate,order_ref:orderRef,user_id:user.id,notes:`Reversión de entrada por fallo de salida · ${orderRef}`});
        const {data:{session}}=await t.transfer.client.auth.getSession();
        await t.transfer.client.from('movements').insert({product_id:t.transfer.targetProduct.id,type:'entrada',quantity:t.quantity,unit_price:Number(t.transfer.targetProduct.purchase_price||0),movement_date:movementDate,order_ref:orderRef,user_id:session?.user?.id,notes:`Reversión de salida por fallo de venta en Bikebeat · ${orderRef}`});
      }catch(comp){console.error('SHORTAGE_TRANSFER_ROLLBACK',comp)}
    }
    if(btn)btn.disabled=false;document.getElementById('moveMsg').textContent='No se pudo guardar: '+error.message;return
  }
  document.getElementById('moveMsg').textContent=`Movimiento guardado correctamente · ${pendingLines.length} producto(s) · ${pendingLines.reduce((a,x)=>a+x.quantity,0)} pieza(s)`;if(document.getElementById('mlManualOrderRef'))document.getElementById('mlManualOrderRef').value='';pendingLines=[];pendingConfirmProduct=null;renderPendingLines();await dash();await loadSavedMoves();await loadSelectedMovementProcessed();
}
function clearPendingMove(){if(!pendingLines.length)return; if(!confirm('¿Limpiar todos los productos pendientes?'))return;pendingLines=[];pendingConfirmProduct=null;document.getElementById('qtyConfirm').classList.add('hidden');document.getElementById('selectedProduct').classList.add('hidden');renderPendingLines();document.getElementById('moveMsg').textContent='Captura limpiada.'}

async function renderSystemMovementBlock(containerId,date,type){
  const out=document.getElementById(containerId);if(!out)return;
  const day=String(date||localDate()).slice(0,10),bounds=movementDateBounds(day);
  const {data,error}=await supa.from('movements')
    .select('id,product_id,type,quantity,unit_price,movement_date,reference,channel,notes')
    .eq('type',type).gte('movement_date',bounds.start).lt('movement_date',bounds.end)
    .or('reference.like.FULL-%,channel.eq.Entrada de ODKL,channel.eq.Salida a BIKERBEAT')
    .order('movement_date',{ascending:false}).limit(3000);
  if(error){out.innerHTML += '<div class="status">No se pudieron cargar los movimientos Full/transferencia: '+esc(error.message)+'</div>';return}
  if(!data?.length)return;
  const ids=[...new Set(data.map(x=>x.product_id).filter(Boolean))];
  let products=[];
  if(ids.length){const p=await supa.from('products').select('id,name,sku,barcode').in('id',ids);if(p.error){out.innerHTML+='<div class="status">No se pudieron cargar los productos Full/transferencia: '+esc(p.error.message)+'</div>';return}products=p.data||[]}
  const pm={};products.forEach(p=>pm[p.id]=p);
  const groups={};
  for(const m of data){
    const label=m.channel||'Mercado Libre Full';
    const key=label+'|'+m.product_id;
    const g=groups[key]||(groups[key]={label,product:pm[m.product_id]||{},qty:0,total:0});
    g.qty+=Number(m.quantity||0);g.total+=Number(m.quantity||0)*Number(m.unit_price||0);
  }
  const arr=Object.values(groups);
  const pieces=arr.reduce((a,x)=>a+x.qty,0),amount=arr.reduce((a,x)=>a+x.total,0);
  out.innerHTML += '<details open style="margin-top:12px"><summary><b>Mercado Libre Full y transferencias entre bases</b> · '+esc(day)+' · '+arr.length+' registro(s) · '+pieces+' pieza(s)'+(isAdminSession()?' · '+moneyMX(amount):'')+'</summary><div style="margin-top:8px">'+arr.map(g=>'<div class="card" style="margin:7px 0;padding:10px"><b>'+esc(g.label)+'</b><div style="font-weight:700;margin-top:3px">'+esc(g.product.name||'Producto')+'</div><div class="muted">SKU: '+esc(g.product.sku||'—')+' · '+g.qty+' pieza(s)'+(isAdminSession()?' · Unitario: '+moneyMX(g.qty?g.total/g.qty:0)+' · Total: '+moneyMX(g.total):'')+'</div></div>').join('')+'</div></details>';
}

async function loadSavedMoves(){
  if(!moveContext?.partyId){await renderSystemMovementBlock('savedMovesOut',localDate(),document.getElementById('type')?.value||'salida');return;}
  const selectedDate=moveContext.date||localDate();
  const field=moveContext.type==='entrada'?'supplier_id':'customer_id';
  const bounds=movementDateBounds(selectedDate);
  const {data,error}=await queryMovementsForSelectedDay(selectedDate,moveContext.type,field,moveContext.partyId,'id,movement_date,quantity,unit_price,product_id');
  if(error){document.getElementById('savedMovesOut').innerHTML='<div class="status">No se pudo cargar lo ya procesado: '+esc(error.message)+'</div>';return}
  const ids=[...new Set((data||[]).map(m=>m.product_id).filter(Boolean))];
  let products=[];
  if(ids.length){const r=await supa.from('products').select('id,name,sku,barcode,stock').in('id',ids);if(r.error){document.getElementById('savedMovesOut').innerHTML='<div class="status">No se pudieron cargar los productos procesados: '+esc(r.error.message)+'</div>';return}products=r.data||[]}
  const pinfo={};products.forEach(p=>pinfo[p.id]=p);
  const groups={};
  for(const m of(data||[])){const id=m.product_id;if(!groups[id])groups[id]={productId:id,date:m.movement_date,name:pinfo[id]?.name||'Producto',sku:pinfo[id]?.sku||'—',barcode:pinfo[id]?.barcode||'—',pieces:0,total:0,stock:Number(pinfo[id]?.stock||0)};groups[id].pieces+=Number(m.quantity||0);groups[id].total+=Number(m.quantity||0)*Number(m.unit_price||0)}
  const arr=Object.values(groups).sort((a,b)=>a.name.localeCompare(b.name,'es'));
  const title=moveContext.type==='entrada'?'proveedor':'cliente / paqueteria';
  if(!arr.length){document.getElementById('savedMovesOut').innerHTML=`<div class="muted">No hay productos registrados para esta ${title} en la fecha seleccionada.</div>`;await renderSystemMovementBlock('savedMovesOut',selectedDate,moveContext.type);return}
  document.getElementById('savedMovesOut').innerHTML='<details open><summary><b>Movimientos registrados</b> · '+esc(selectedDate)+' · '+esc(moveContext.partyName||'')+' · '+arr.reduce((a,x)=>a+x.pieces,0)+' pieza(s)'+(isAdminSession()?' · Monto total: '+moneyMX(arr.reduce((sum,x)=>sum+Number(x.total||0),0)):'')+'</summary><div style="margin-top:8px">'+arr.map(g=>{
    const pid=escJs(g.productId);
    return `<div class="card saved-move-item" style="margin:8px 0;padding:10px"><div class="saved-move-main"><div style="min-width:0"><div style="font-weight:700">${esc(g.name)}</div><div class="muted" style="margin-top:2px">SKU: ${esc(g.sku)} · Código: ${esc(g.barcode)}</div>${isAdminSession()?`<div class="muted" style="margin-top:5px">Valor por producto: ${moneyMX(g.pieces?g.total/g.pieces:0)} c/u · Total: <b>${moneyMX(g.total)}</b></div>`:''}</div><div class="saved-move-qty"><span class="muted">Piezas</span><b>${g.pieces}</b><button type="button" class="ghost saved-adjust-btn" onclick="toggleSavedAdjust('${pid}',${g.pieces})">⚙️ Ajustar</button></div></div><div id="adjust-${pid}" class="hidden editbox" style="margin-top:8px"><div class="muted">Cantidad actualmente grabada: <b>${g.pieces}</b></div><div class="row" style="align-items:center;margin-top:8px"><button type="button" class="ghost" onclick="changeSavedAdjust('${pid}',-1)">−</button><input id="adjustQty-${pid}" type="number" min="0" step="1" value="${g.pieces}" style="text-align:center;font-size:18px;font-weight:700"><button type="button" class="ghost" onclick="changeSavedAdjust('${pid}',1)">+</button></div><div class="row" style="margin-top:8px"><button type="button" onclick="saveSavedAdjust('${pid}',${g.pieces})">💾 Guardar</button><button type="button" class="ghost" onclick="toggleSavedAdjust('${pid}',${g.pieces})">Cancelar</button></div><div id="adjustMsg-${pid}" class="muted" style="margin-top:5px"></div></div></div>`;
  }).join('')+'</div></details>';
  await renderSystemMovementBlock('savedMovesOut',selectedDate,moveContext.type);
}

function toggleSavedAdjust(productId,currentQty,prefix=''){
  const el=document.getElementById(prefix+'adjust-'+productId);
  if(!el)return;
  const willOpen=el.classList.contains('hidden');
  el.classList.toggle('hidden',!willOpen);
  if(willOpen){const q=document.getElementById(prefix+'adjustQty-'+productId);if(q){q.value=Number(currentQty)||0;}}
}
function changeSavedAdjust(productId,delta,prefix=''){
  const q=document.getElementById(prefix+'adjustQty-'+productId);if(!q)return;
  const current=Math.floor(Number(q.value||0));q.value=Math.max(0,current+delta);
}
async function saveSavedAdjust(productId,currentQty,prefix=''){
  const qEl=document.getElementById(prefix+'adjustQty-'+productId),msg=document.getElementById(prefix+'adjustMsg-'+productId);
  const target=Math.floor(Number(qEl?.value));
  const current=Math.floor(Number(currentQty)||0);
  const say=(text)=>{if(msg)msg.textContent=text;const globalMsg=document.getElementById('moveMsg');if(globalMsg)globalMsg.textContent=text;};
  if(!Number.isFinite(target)||target<0){say('Captura una cantidad válida (0 o mayor).');return}
  if(target===current){say('La cantidad no cambió.');return}
  if(!moveContext?.partyId){say('Selecciona primero proveedor/paquetería.');return}
  const delta=target-current;
  const movementDate=moveContext.date||localDate();
  const saveBtn=document.querySelector(`button[onclick*="saveSavedAdjust('${productId}'"]`);
  if(saveBtn){saveBtn.disabled=true;saveBtn.textContent='Guardando…'}
  say('Procesando ajuste…');
  try {
    if(delta>0){
      const {data:prod,error:prodErr}=await supa.from('products').select('id,name,stock,purchase_price,sale_price,sku').eq('id',productId).single();
      if(prodErr)throw new Error('No se pudo consultar el producto: '+prodErr.message);
      if(!prod)throw new Error('No se encontró el producto.');
      if(moveContext.type==='salida' && Number(prod.stock||0)<delta)throw new Error(`Stock insuficiente. Disponible: ${Number(prod.stock||0)}.`);
      const row={product_id:productId,type:moveContext.type,quantity:delta,unit_price:moveContext.type==='entrada'?Number(prod.purchase_price||0):Number(prod.sale_price||0),movement_date:movementDate,user_id:user.id,supplier_id:moveContext.type==='entrada'?moveContext.partyId:null,customer_id:moveContext.type==='salida'?moveContext.partyId:null};
      try{row.order_ref=await nextOrderRef(prod,movementDate)}catch(e){throw new Error('No se pudo preparar el folio: '+(e?.message||e))}
      const {error}=await supa.from('movements').insert(row);
      if(error)throw new Error('No se pudo aumentar la cantidad: '+error.message);
    } else {
      if(!confirm(`¿Cambiar la cantidad total de ${current} a ${target} pieza(s)?`)){say('Ajuste cancelado.');return}
      const okRemove=await removeSavedProduct(productId,current,true,-delta,msg);
      if(!okRemove){if(msg&&!msg.textContent)msg.textContent='No se pudo completar el ajuste. Revisa el mensaje de error.';return}
    }
    say(`Cantidad actualizada: ${target} pieza(s).`);
    if(!document.getElementById('dashboard')?.classList.contains('hidden'))await dash();
    await loadSavedMoves();
    await loadSelectedMovementProcessed();
    if(document.getElementById('productSearch')?.value.trim())await searchMoveProducts();
  } catch(e) {
    say('No se pudo completar el ajuste: '+(e?.message||String(e)));
  } finally {
    if(saveBtn){saveBtn.disabled=false;saveBtn.textContent='💾 Guardar'}
  }
}

async function removeSavedProduct(productId,maxQty,silent=false,requestedQty=null,feedbackEl=null){
  const qtyRaw=silent?String(requestedQty??maxQty):prompt(`¿Cuántas piezas de este producto deseas quitar?\nRegistradas en la fecha seleccionada: ${maxQty}`,String(maxQty));
  if(qtyRaw===null)return false;
  const qty=Math.floor(Number(qtyRaw));
  if(!Number.isFinite(qty)||qty<1||qty>maxQty){if(!silent)alert(`La cantidad debe ser un número entero entre 1 y ${maxQty}.`);return false}
  if(!silent && !confirm(`Confirma que deseas quitar ${qty} pieza(s) de este producto de los registros de la fecha seleccionada.`))return false;
  const partyField=moveContext.type==='entrada'?'supplier_id':'customer_id';
  const bounds=movementDateBounds(moveContext.date||localDate());
  const {data,error}=await queryMovementsForSelectedDay(moveContext.date||localDate(),moveContext.type,partyField,moveContext.partyId,'id,product_id,quantity,unit_price,movement_date').then(r=>r.error?r:({...r,data:(r.data||[]).filter(row=>row.product_id===productId)}));
  if(error){const text='No se pudo consultar el movimiento: '+error.message; if(feedbackEl)feedbackEl.textContent=text; const globalMsg=document.getElementById('moveMsg');if(globalMsg)globalMsg.textContent=text;return false}
  let remaining=qty;
  for(const row of (data||[])){
    if(remaining<=0)break;
    const rowQty=Number(row.quantity||0);
    if(rowQty<=remaining){
      const {error:delErr}=await supa.from('movements').delete().eq('id',row.id);
      if(delErr){const text='No se pudo quitar el movimiento: '+delErr.message;if(feedbackEl)feedbackEl.textContent=text;const globalMsg=document.getElementById('moveMsg');if(globalMsg)globalMsg.textContent=text;return false}
      remaining-=rowQty;
    }else{
      const newQty=rowQty-remaining;
      const {error:upErr}=await supa.from('movements').update({quantity:newQty}).eq('id',row.id);
      if(upErr){const text='No se pudo ajustar la cantidad: '+upErr.message;if(feedbackEl)feedbackEl.textContent=text;const globalMsg=document.getElementById('moveMsg');if(globalMsg)globalMsg.textContent=text;return false}
      remaining=0;
    }
  }
  if(remaining>0){document.getElementById('moveMsg').textContent='No se pudo quitar toda la cantidad solicitada.';return false}
  const delta=moveContext.type==='salida'?qty:-qty;
  const {data:prod,error:prodErr}=await supa.from('products').select('stock').eq('id',productId).single();
  if(prodErr){const text='Movimiento modificado, pero no se pudo actualizar el stock: '+prodErr.message;if(feedbackEl)feedbackEl.textContent=text;const globalMsg=document.getElementById('moveMsg');if(globalMsg)globalMsg.textContent=text;return false}
  const newStock=Math.max(0,Number(prod.stock||0)+delta);
  const {error:stockErr}=await supa.from('products').update({stock:newStock}).eq('id',productId);
  if(stockErr){const text='Movimiento modificado, pero no se pudo actualizar el stock: '+stockErr.message;if(feedbackEl)feedbackEl.textContent=text;const globalMsg=document.getElementById('moveMsg');if(globalMsg)globalMsg.textContent=text;return false}
  return true;
}

async function getCameraStream(){
  // Reutilizamos UNA sola transmisión de cámara durante toda la sesión.
  // Así, al abrir el scanner en otra pantalla no se vuelve a solicitar
  // getUserMedia ni se dispara otra petición de permiso del navegador.
  const shared=window.__inventarioCameraStream;
  if(shared){
    const tracks=shared.getVideoTracks?.()||[];
    if(tracks.some(t=>t.readyState==='live')) return shared;
    try{shared.getTracks?.().forEach(t=>t.stop())}catch(e){}
    window.__inventarioCameraStream=null;
  }
  const constraints={video:{facingMode:{ideal:'environment'},width:{ideal:2560,min:1280},height:{ideal:1440,min:720},aspectRatio:{ideal:16/9},frameRate:{ideal:30,max:60},resizeMode:{ideal:'none'}},audio:false};
  let stream=null;
  if(navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia==='function'){
    try{stream=await navigator.mediaDevices.getUserMedia(constraints)}catch(e1){
      try{stream=await navigator.mediaDevices.getUserMedia({video:true,audio:false})}catch(e2){throw e2}
    }
  }else{
    const legacy=navigator.getUserMedia||navigator.webkitGetUserMedia||navigator.mozGetUserMedia||navigator.msGetUserMedia;
    if(legacy) stream=await new Promise((resolve,reject)=>legacy.call(navigator,constraints,resolve,reject));
    else throw new Error('Este navegador no expone la función de cámara. Abre la aplicación en Chrome/Edge actualizado y usa HTTPS.');
  }
  window.__inventarioCameraStream=stream;
  return stream;
}
function hasBarcodeDetector(){return typeof window.BarcodeDetector==='function'}
window.addEventListener('pagehide',()=>{
  try{window.__inventarioCameraStream?.getTracks?.().forEach(t=>t.stop())}catch(e){}
  window.__inventarioCameraStream=null;
});
async function applyHighQualityAutoFocus(stream){
  try{
    const track=stream?.getVideoTracks?.()[0];
    if(!track)return false;
    const caps=track.getCapabilities?.()||{};
    const advanced=[];
    if(Array.isArray(caps.focusMode)){
      if(caps.focusMode.includes('continuous')) advanced.push({focusMode:'continuous'});
      else if(caps.focusMode.includes('single-shot')) advanced.push({focusMode:'single-shot'});
    }
    if(advanced.length) await track.applyConstraints({advanced}).catch(()=>{});
    return true;
  }catch(e){console.warn('AUTOFOCUS',e);return false}
}

async function autoZoomForBarcode(stream, video, code){
  try{
    const track=stream?.getVideoTracks?.()[0];
    if(!track)return false;
    const caps=track.getCapabilities?.()||{};
    const z=caps.zoom;
    if(!z)return false;
    const min=Number(z.min??1), max=Number(z.max??1), cur=Number(z.current??z.value??min);
    if(max<=min)return false;
    const b=code?.boundingBox;
    const frameW=Number(video?.videoWidth||0), frameH=Number(video?.videoHeight||0);
    const bw=Number(b?.width||0), bh=Number(b?.height||0);
    const ratio=Math.max(frameW?bw/frameW:0, frameH?bh/frameH:0);
    // Small barcode -> stronger zoom. Cap it so the whole code can still fit.
    let target=cur;
    if(ratio>0 && ratio<0.08) target=Math.max(target,min+3.2);
    else if(ratio>0 && ratio<0.14) target=Math.max(target,min+2.5);
    else if(ratio>0 && ratio<0.22) target=Math.max(target,min+1.8);
    else target=Math.max(target,min+1.2);
    target=Math.min(max,target);
    if(target>cur+0.08){
      await track.applyConstraints({advanced:[{zoom:target}]}).catch(()=>{});
      return true;
    }
  }catch(e){console.warn('AUTO_ZOOM',e)}
  return false;
}
async function resetScannerZoom(stream){
  try{
    const track=stream?.getVideoTracks?.()[0]; const caps=track?.getCapabilities?.()||{}; const z=caps.zoom;
    if(!track||!z)return;
    const min=Number(z.min??1), max=Number(z.max??1);
    if(max>min)await track.applyConstraints({advanced:[{zoom:Math.min(max,Math.max(min,min+1.2))}]}).catch(()=>{});
  }catch(e){}
}
async function detectBarcodeEnhanced(detector,video,canvas,ctx){
  // 1) Intento nativo: conserva toda la calidad de la cámara.
  let codes=await detector.detect(video).catch(()=>[]);
  if(codes?.length)return codes;
  const w=video.videoWidth,h=video.videoHeight;
  if(!w||!h)return [];

  // 2) Código muy pequeño: recorte amplio + ampliación fuerte.
  const regions=[
    {x:.10,y:.18,w:.80,h:.64,scale:2.8},
    {x:.02,y:.30,w:.96,h:.40,scale:3.2},
    {x:.18,y:.08,w:.64,h:.84,scale:2.8}
  ];
  for(const r of regions){
    const cw=Math.floor(w*r.w),ch=Math.floor(h*r.h),sx=Math.floor(w*r.x),sy=Math.floor(h*r.y);
    canvas.width=Math.min(2600,Math.max(900,Math.floor(cw*r.scale)));
    canvas.height=Math.min(1800,Math.max(600,Math.floor(ch*r.scale)));
    ctx.filter='none';
    ctx.drawImage(video,sx,sy,cw,ch,0,0,canvas.width,canvas.height);
    codes=await detector.detect(canvas).catch(()=>[]);
    if(codes?.length)return codes;

    // 3) Segunda pasada: escala de grises + contraste + nitidez ligera.
    try{
      const img=ctx.getImageData(0,0,canvas.width,canvas.height),d=img.data;
      for(let i=0;i<d.length;i+=4){
        const y=0.299*d[i]+0.587*d[i+1]+0.114*d[i+2];
        const v=Math.max(0,Math.min(255,(y-127.5)*1.45+127.5));
        d[i]=d[i+1]=d[i+2]=v;
      }
      ctx.putImageData(img,0,0);
    }catch(e){}
    codes=await detector.detect(canvas).catch(()=>[]);
    if(codes?.length)return codes;

    // 4) Binarización adaptada para barras diminutas y poco contraste.
    try{
      const img=ctx.getImageData(0,0,canvas.width,canvas.height),d=img.data;
      for(let i=0;i<d.length;i+=4){
        const y=d[i];
        const v=y>150?255:(y<105?0:y>127?255:0);
        d[i]=d[i+1]=d[i+2]=v;
      }
      ctx.putImageData(img,0,0);
    }catch(e){}
    codes=await detector.detect(canvas).catch(()=>[]);
    if(codes?.length)return codes;
  }
  return [];
}

let scannerZoomNudgeAt=0;
async function nudgeScannerZoom(stream,video){
  try{
    const now=Date.now();
    if(now-scannerZoomNudgeAt<900)return;
    scannerZoomNudgeAt=now;
    const track=stream?.getVideoTracks?.()[0];
    const caps=track?.getCapabilities?.()||{};
    const z=caps.zoom;
    if(!track||!z)return;
    const min=Number(z.min??1),max=Number(z.max??min),cur=Number(z.current??z.value??min);
    if(max<=min)return;
    // Si el código es demasiado pequeño para ser detectado, acercamos progresivamente.
    // Nunca saltamos de golpe al máximo para no perder el enfoque.
    const step=Math.max(.8,(max-min)*.16);
    const target=Math.min(max,cur+step);
    if(target>cur+.05)await track.applyConstraints({advanced:[{zoom:target}]}).catch(()=>{});
  }catch(e){console.warn('ZOOM_NUDGE',e)}
}

async function makeBarcodeDetector(){
  if(!hasBarcodeDetector())return null;
  try{
    const supported=typeof BarcodeDetector.getSupportedFormats==='function'?await BarcodeDetector.getSupportedFormats():null;
    const wanted=['ean_13','ean_8','code_128','upc_a','upc_e'];
    const formats=supported?wanted.filter(x=>supported.includes(x)):wanted;
    return formats.length?new BarcodeDetector({formats}):new BarcodeDetector();
  }catch(e){try{return new BarcodeDetector()}catch(_){return null}}
}
async function startScan(){
  const panel=document.getElementById('scanner'),video=document.getElementById('video'),msg=document.getElementById('scanMsg'),moveMsg=document.getElementById('moveMsg');
  const runId=++scanRunId;
  try{
    if(!window.isSecureContext && location.protocol!=='https:')throw new Error('La cámara requiere HTTPS.');
    panel.classList.remove('hidden');
    if(msg)msg.textContent='Solicitando acceso a la cámara…';
    if(!scanStream)scanStream=await getCameraStream();
    if(runId!==scanRunId){releaseCameraStream(scanStream);scanStream=null;return;}
    video.srcObject=scanStream; video.setAttribute('playsinline',''); video.muted=true;
    try{await video.play()}catch(e){setTimeout(()=>video.play().catch(()=>{}),150)}
    await applyBestCameraSettings(scanStream,video);
    await resetScannerZoom(scanStream);
    await applyBestCameraSettings(scanStream,video);
    await applyHighQualityAutoFocus(scanStream);
    if(msg)msg.textContent='Cámara activa. Acerca el código al recuadro…';
    if(scanTimer)clearInterval(scanTimer);
    scanFocusPulse=setInterval(()=>applyHighQualityAutoFocus(scanStream),1200);
    const detector=await makeBarcodeDetector();
    const enhanceCanvas=document.createElement('canvas');
    const enhanceCtx=enhanceCanvas.getContext('2d',{willReadFrequently:true});
    if(!detector){clearInterval(scanFocusPulse);scanFocusPulse=null;if(msg)msg.textContent='Cámara activa. Este navegador no tiene lector automático. Puedes escribir el SKU o código de barras.';return;}
    scanTimer=setInterval(async()=>{
      try{
        if(runId!==scanRunId||Date.now()<scanPausedUntil)return;
        if(video.readyState<2||video.videoWidth<1)return;
        const codes=await detectBarcodeEnhanced(detector,video,enhanceCanvas,enhanceCtx);
        if(!codes||!codes.length){ await nudgeScannerZoom(scanStream,video); }
        if(codes&&codes.length){
          await autoZoomForBarcode(scanStream,video,codes[0]);
          const code=String(codes[0].rawValue||'').trim();
          if(!code)return;
          scanPausedUntil=Date.now()+1200;
          const input=document.getElementById('productSearch');if(input)input.value=code;
          // No cerramos la cámara después de cada lectura. Así se puede escanear,
          // teclear otro producto y volver a escanear sin pedir la cámara otra vez.
          await findCode();
          if(msg)msg.textContent='Código leído. Puedes teclear otro producto o escanear nuevamente.';
        }
      }catch(e){if(msg)msg.textContent='Cámara activa. Mantén el código dentro del recuadro…'}
    },140);
  }catch(e){
    panel.classList.remove('hidden');
    if(msg)msg.textContent='No se pudo abrir la cámara: '+(e&&e.message?e.message:String(e));
    if(moveMsg)moveMsg.textContent='Autoriza la cámara en el navegador. Si ya la autorizaste, pulsa Cerrar cámara y vuelve a abrirla.';
  }
}
function stopScan(){
  scanRunId++;scanPausedUntil=0;
  if(scanFocusPulse){clearInterval(scanFocusPulse);scanFocusPulse=null;}
  if(scanTimer)clearInterval(scanTimer);scanTimer=null;
  const v=document.getElementById('video'),stream=scanStream;
  if(v){try{v.pause()}catch(e){}v.srcObject=null;}
  scanStream=null;releaseCameraStream(stream);
  document.getElementById('scanner')?.classList.add('hidden');
}
function closeScanCamera(){stopScan();}
function codeEl(){return document.getElementById('productSearch')}
async function findCode(){
  const input=codeEl(),c=input?.value.trim(),out=document.getElementById('moveResults');
  if(!c)return;
  const matches=await searchMoveProducts();
  const exactMatch=Array.isArray(matches)&&matches.some(p=>String(p.barcode||'').trim()===c||String(p.sku||'').trim()===c);
  if(exactMatch){
    stopScan();
    const msg=document.getElementById('scanMsg');if(msg)msg.textContent='Código encontrado. Cámara cerrada y recursos liberados.';
  }
  if(out&&!out.innerHTML.trim())out.innerHTML='<div class="status">Producto no encontrado.</div>';
  document.getElementById('moveMsg').textContent='';
}

let returnType='merma',returnProduct=null,returnScanStream=null,returnScanTimer=null,returnScanRunId=0,returnScanPausedUntil=0,returnScanFocusPulse=null;
function setReturnType(type){returnType=type==='devolucion_buen_estado'?'devolucion_buen_estado':'merma';const a=document.getElementById('returnTypeMerma'),b=document.getElementById('returnTypeGood');a.classList.toggle('ghost',returnType!=='merma');b.classList.toggle('ghost',returnType!=='devolucion_buen_estado');document.getElementById('returnTypeLabel').textContent='Tipo seleccionado: '+(returnType==='merma'?'Merma':'Devolución en buen estado');document.getElementById('returnQtyHelp').textContent=returnProduct?(returnType==='merma'?'Se guardará únicamente el registro de merma.':'Al registrar, las piezas se sumarán al inventario.'):'';loadReturnsToday();}
function scheduleReturnSearch(){clearTimeout(returnSearchDebounce);returnSearchDebounce=setTimeout(()=>searchReturnProducts(),300)}
async function searchReturnProducts(){const term=document.getElementById('returnSearch').value.trim(),out=document.getElementById('returnResults');if(!term){out.classList.add('hidden');out.innerHTML='';return}let {data,error}=await supa.from('products').select('id,sku,barcode,name,description,stock,purchase_price,active').or(`sku.ilike.%${term}%,barcode.ilike.%${term}%,name.ilike.%${term}%,description.ilike.%${term}%`).eq('active',true).order('name').limit(8);if(error){out.classList.remove('hidden');out.textContent=error.message;return}out.classList.remove('hidden');if(!data?.length){out.innerHTML='<div class="status">No se encontraron productos.</div>';return}out.innerHTML='<div class="muted" style="margin-bottom:6px"><b>Producto</b> · resultados que coinciden con tu búsqueda</div>'+data.map(p=>`<button type="button" class="resultItem" onclick="selectReturnProduct('${escJs(p.id)}')"><span><b>Descripción:</b> ${esc(p.description||p.name||'—')}</span><span><b>SKU:</b> ${esc(p.sku||'—')}</span><span><b>Stock actual:</b> ${Number(p.stock||0)}</span><span><b>Precio de compra:</b> $${Number(p.purchase_price||0).toFixed(2)}</span></button>`).join('')}
async function selectReturnProduct(id){const {data:p,error}=await supa.from('products').select('id,sku,barcode,name,description,stock,purchase_price,active').eq('id',id).single();if(error||!p)return;returnProduct=p;document.getElementById('returnSearch').value=p.name;document.getElementById('returnResults').classList.add('hidden');document.getElementById('returnSelected').classList.remove('hidden');document.getElementById('returnSelected').innerHTML=`<div class="editbox"><div><b>Producto</b></div><div style="font-size:18px;margin-top:4px"><b>${esc(p.name)}</b></div><div class="muted" style="margin-top:6px">SKU: ${esc(p.sku||'—')} · Código de barras: ${esc(p.barcode||'—')}</div><div style="margin-top:6px">Stock actual: <b>${Number(p.stock||0)}</b> · Precio compra: <b>$${Number(p.purchase_price||0).toFixed(2)}</b></div></div>`;document.getElementById('returnQtyBox').classList.remove('hidden');document.getElementById('returnQty').value=1;setReturnType(returnType);document.getElementById('returnQty').focus();document.getElementById('returnQty').select();}
function changeReturnQty(delta){const el=document.getElementById('returnQty');el.value=Math.max(1,Math.floor(Number(el.value||1))+delta)}
function cancelReturnQty(){returnProduct=null;document.getElementById('returnQtyBox').classList.add('hidden');document.getElementById('returnSelected').classList.add('hidden');document.getElementById('returnSearch').value='';}
async function saveReturn(){if(!returnProduct)return;const q=Math.floor(Number(document.getElementById('returnQty').value||0));if(q<1){document.getElementById('returnMsg').textContent='La cantidad debe ser mayor que cero.';return}const label=returnType==='merma'?'merma':'devolución en buen estado';if(!confirm(`¿Registrar ${q} pieza(s) como ${label} de "${returnProduct.name}"?`))return;const {error}=await supa.rpc('register_return',{p_product_id:returnProduct.id,p_return_type:returnType,p_quantity:q,p_unit_price:Number(returnProduct.purchase_price||0),p_notes:null,p_return_date:document.getElementById('returnDate').value||localDate()});if(error){document.getElementById('returnMsg').textContent='No se pudo registrar: '+error.message;return}document.getElementById('returnMsg').textContent=returnType==='merma'?`Merma registrada: ${q} pieza(s). El inventario no fue modificado.`:`Devolución registrada: ${q} pieza(s). Se sumaron al inventario.`;cancelReturnQty();await loadReturnsToday();await dash()}
async function loadReturnsToday(){
  const out=document.getElementById('returnsTodayOut');
  if(!out)return;
  const typeLabel=returnType==='merma'?'Merma':'Devolución en buen estado';
  const {data,error}=await supa.from('returns').select('id,return_date,return_type,quantity,unit_price,products(name,sku,barcode)').eq('return_date',document.getElementById('returnDate').value||localDate()).eq('return_type',returnType).order('created_at',{ascending:false}).limit(200);
  if(error){out.textContent=error.message;return}
  if(!data?.length){out.innerHTML='<div class="status">No hay registros en la fecha seleccionada de <b>'+typeLabel+'</b>.</div>';return}
  out.className='';
  out.innerHTML='<div class="status" style="margin-bottom:10px"><b>Tipo: '+typeLabel+'</b></div><table class="table"><tr><th>Producto</th><th>SKU</th><th>Código</th><th>Piezas</th><th>Monto unitario</th><th>Monto total</th><th>Acción</th></tr>'+data.map(r=>'<tr><td>'+esc(r.products?.name||'')+'</td><td>'+esc(r.products?.sku||'')+'</td><td>'+esc(r.products?.barcode||'')+'</td><td>'+Number(r.quantity||0)+'</td><td>$'+Number(r.unit_price||0).toFixed(2)+'</td><td>$'+(Number(r.quantity||0)*Number(r.unit_price||0)).toFixed(2)+'</td><td><button class="danger" onclick="removeReturn(\''+escJs(r.id)+'\','+Number(r.quantity||0)+',\''+escJs(r.products?.name||'')+'\',\''+r.return_type+'\')">Quitar</button></td></tr>').join('')+'</table>';
}
async function removeReturn(id,qty,name,type){const label=type==='merma'?'merma':'devolución en buen estado';if(!confirm(`¿Quitar el registro de ${qty} pieza(s) como ${label} de "${name}"?`))return;const {error}=await supa.rpc('remove_return',{p_return_id:id});if(error){document.getElementById('returnMsg').textContent='No se pudo quitar: '+error.message;return}document.getElementById('returnMsg').textContent=type==='merma'?`Se quitó la merma de ${qty} pieza(s). El inventario no se modificó.`:`Se quitó la devolución de ${qty} pieza(s) y se descontaron del inventario.`;await loadReturnsToday();await dash();
  // Refrescar inmediatamente los resultados que coinciden con la búsqueda actual.
  if(document.getElementById('returnSearch').value.trim()) await searchReturnProducts()}

async function startReturnScan(){
  const runId=++returnScanRunId;
  try{
    const panel=document.getElementById('returnScanner'),video=document.getElementById('returnVideo'),msg=document.getElementById('returnScanMsg');
    panel.classList.remove('hidden');
    if(msg)msg.textContent=returnScanStream?'Cámara activa. Centra el código en el recuadro…':'Solicitando acceso a la cámara…';
    if(!returnScanStream)returnScanStream=await getCameraStream();
    if(runId!==returnScanRunId)return;
    video.srcObject=returnScanStream;video.setAttribute('playsinline','');video.muted=true;await video.play().catch(()=>{});
    await applyBestCameraSettings(returnScanStream,video);
    await resetScannerZoom(returnScanStream);
    await applyBestCameraSettings(returnScanStream,video);
    await applyHighQualityAutoFocus(returnScanStream);
    returnScanFocusPulse=setInterval(()=>applyHighQualityAutoFocus(returnScanStream),1200);
    const detector=await makeBarcodeDetector();
    if(!detector){clearInterval(returnScanFocusPulse);returnScanFocusPulse=null;if(msg)msg.textContent='Cámara activa. Este navegador no tiene lector automático; escribe el código.';return}
    if(returnScanTimer)clearInterval(returnScanTimer);
    if(msg)msg.textContent='Cámara activa. Centra el código en el recuadro…';
    returnScanTimer=setInterval(async()=>{try{
      if(runId!==returnScanRunId||Date.now()<returnScanPausedUntil)return;
      if(video.readyState<2||video.videoWidth<1)return;
      const codes=await detectBarcodeEnhanced(detector,video,enhanceCanvas,enhanceCtx);
      if(!codes||!codes.length){ await nudgeScannerZoom(returnScanStream,video); }
      if(codes&&codes.length){
        await autoZoomForBarcode(returnScanStream,video,codes[0]);
        const code=String(codes[0].rawValue||'').trim();if(!code)return;
        returnScanPausedUntil=Date.now()+1000;
        document.getElementById('returnSearch').value=code;
        await findReturnCode();
        if(msg)msg.textContent='Código leído. Puedes escanear otro sin abrir la cámara otra vez.';
      }
    }catch(e){}},180);
  }catch(e){document.getElementById('returnScanner').classList.remove('hidden');document.getElementById('returnScanMsg').textContent='No se pudo abrir la cámara: '+(e&&e.message?e.message:String(e))}
}
function stopReturnScan(){
  returnScanRunId++;returnScanPausedUntil=0;
  if(returnScanFocusPulse){clearInterval(returnScanFocusPulse);returnScanFocusPulse=null;}
  if(returnScanTimer)clearInterval(returnScanTimer);returnScanTimer=null;
  const video=document.getElementById('returnVideo');
  if(video){try{video.pause()}catch(e){}video.srcObject=null}
  returnScanStream=null;
  document.getElementById('returnScanner')?.classList.add('hidden');
}
async function findReturnCode(){const c=document.getElementById('returnSearch').value.trim();if(!c)return;const {data:p}=await supa.from('products').select('id').or(`sku.eq.${c},barcode.eq.${c}`).limit(1).maybeSingle();if(p)await selectReturnProduct(p.id);else document.getElementById('returnMsg').textContent='Producto no encontrado';}

async function callAdminUsers(payload){const {data:{session}}=await supa.auth.getSession();if(!session?.access_token)throw new Error('Sesión no válida');const res=await fetch(CFG.url+'/functions/v1/admin-users',{method:'POST',headers:{'Content-Type':'application/json','Authorization':'Bearer '+session.access_token,'apikey':CFG.key},body:JSON.stringify(payload)});const out=await res.json().catch(()=>({error:'Respuesta inválida'}));if(!res.ok)throw new Error(out.error||'No se pudo completar la operación');return out}
function roleLabel(r){return ({admin:'Administrador',almacen:'Almacén',ventas:'Ventas',consulta:'Consulta'}[r]||r)}
function clearUserForm(){['userName','userEmail','userPassword'].forEach(id=>document.getElementById(id).value='');document.getElementById('userRole').value='almacen';document.getElementById('userMsg').textContent=''}
async function loadUsers(){if(profile?.role!=='admin')return;const out=document.getElementById('usersOut');out.innerHTML='<div class="status">Cargando usuarios…</div>';try{const {users}=await callAdminUsers({action:'list'});if(!users?.length){out.innerHTML='<div class="status">No hay usuarios.</div>';return}out.innerHTML='<p class="muted">Para cambiar una clave, escríbela en “Nueva clave” y pulsa Guardar. Si la dejas vacía, se conserva la actual. La clave debe tener al menos 6 caracteres.</p><table class="table"><tr><th>Nombre</th><th>Correo</th><th>Nueva clave</th><th>Rol</th><th>Estado</th><th>Último acceso</th><th>Acciones</th></tr>'+users.map(u=>`<tr><td><input id="name-${escJs(u.id)}" value="${esc(u.full_name||'')}" aria-label="Nombre" style="min-width:130px;width:100%"></td><td>${esc(u.email)}</td><td><input id="password-${escJs(u.id)}" type="password" autocomplete="new-password" minlength="6" placeholder="Dejar vacía para conservar" aria-label="Nueva clave" style="min-width:155px;width:100%"></td><td><select id="role-${escJs(u.id)}"><option value="admin" ${u.role==='admin'?'selected':''}>Administrador</option><option value="almacen" ${u.role==='almacen'?'selected':''}>Almacén</option><option value="ventas" ${u.role==='ventas'?'selected':''}>Ventas</option><option value="consulta" ${u.role==='consulta'?'selected':''}>Consulta</option></select></td><td><select id="active-${escJs(u.id)}"><option value="true" ${u.active?'selected':''}>Activo</option><option value="false" ${!u.active?'selected':''}>Inactivo</option></select></td><td>${u.last_sign_in_at?new Date(u.last_sign_in_at).toLocaleString('es-MX'):'Nunca'}</td><td><button onclick="updateManagedUser('${escJs(u.id)}')">Guardar</button> <button class="danger" onclick="deleteManagedUser('${escJs(u.id)}','${escJs(u.email)}')">Eliminar</button></td></tr>`).join('')+'</table>';}catch(e){out.innerHTML='<div class="status">'+esc(e.message)+'</div>'}}
async function createManagedUser(){if(profile?.role!=='admin')return;const msg=document.getElementById('userMsg');const full_name=document.getElementById('userName').value.trim(),email=document.getElementById('userEmail').value.trim(),password=document.getElementById('userPassword').value,role=document.getElementById('userRole').value;if(!full_name||!email||!password){msg.textContent='Nombre, correo y contraseña son obligatorios.';return}msg.textContent='Creando usuario…';try{await callAdminUsers({action:'create',full_name,email,password,role});msg.textContent='Usuario creado correctamente.';clearUserForm();msg.textContent='Usuario creado correctamente.';await loadUsers()}catch(e){msg.textContent=e.message}}
async function updateManagedUser(id){if(profile?.role!=='admin')return;const role=document.getElementById('role-'+id).value,active=document.getElementById('active-'+id).value==='true',name=document.getElementById('name-'+id).value.trim(),password=document.getElementById('password-'+id).value;const msg=document.getElementById('userMsg');if(!name){msg.textContent='El nombre no puede quedar vacío.';return}if(password&&password.length<6){msg.textContent='La nueva clave debe tener al menos 6 caracteres.';return}if(password&&!confirm('¿Cambiar la contraseña de este usuario?'))return;msg.textContent='Guardando cambios…';try{await callAdminUsers({action:'update',id,full_name:name,role,active,password:password||undefined});msg.textContent=password?'Usuario actualizado y contraseña cambiada correctamente.':'Usuario actualizado correctamente.';await loadUsers()}catch(e){msg.textContent='No se pudieron guardar los cambios: '+e.message}}
async function deleteManagedUser(id,email){if(profile?.role!=='admin')return;if(!confirm('¿Eliminar definitivamente al usuario '+email+'? Esta acción no se puede deshacer.'))return;try{await callAdminUsers({action:'delete',id});document.getElementById('userMsg').textContent='Usuario eliminado.';await loadUsers()}catch(e){document.getElementById('userMsg').textContent=e.message}}

let currentReportRows=[];
let currentReportTitle='Reporte';
let currentReportHeaders=[];
function reportTypeChanged(){
  const type=document.getElementById('reportType').value;
  const isInventory=type==='inventory';
  const isMlDelivered=type==='ml_delivered';
  const isAmazonSales=type==='amazon_sales';
  document.getElementById('from').disabled=isInventory;
  document.getElementById('to').disabled=isInventory;
  document.getElementById('mlReportLogisticsWrap').classList.toggle('hidden',!isMlDelivered);
  document.getElementById('mlReportNotice').classList.toggle('hidden',!isMlDelivered);
  document.getElementById('amazonReportNotice').classList.toggle('hidden',!isAmazonSales);
  document.getElementById('mlReconcileBtn').classList.toggle('hidden',!isMlDelivered);
  document.getElementById('reportMsg').textContent=isInventory?'Este reporte muestra el inventario actual; el periodo no aplica.':(isMlDelivered?'Reporte de ventas entregadas de Mercado Libre en Bikebeat.':(isAmazonSales?'Histórico de pedidos Amazon de Bikebeat.':''));
  currentReportRows=[];
  currentReportHeaders=[];
  document.getElementById('reportOut').innerHTML='';
  document.getElementById('exportExcelBtn').disabled=true;
  document.getElementById('exportPdfBtn').disabled=true;
}
function reportLabel(type){return ({inventory:'Inventario por producto',out:'Reporte de movimientos — salidas',in:'Reporte de movimientos — entradas',merma:'Reporte de mermas',good_return:'Reporte de devoluciones en buen estado',amazon_sales:'Amazon — ventas históricas (Bikebeat)',ml_delivered:'Mercado Libre — ventas entregadas (Bikebeat)'})[type]||'Reporte'}
function reportDateRange(){return {from:document.getElementById('from').value,to:document.getElementById('to').value}}
function formatReportDate(v){const s=String(v||'');if(!s)return '';const m=s.match(/^(\d{4})-(\d{2})-(\d{2})/);return m?`${m[3]}/${m[2]}/${m[1].slice(-2)}`:s}
function setReportReady(rows,headers,title){currentReportRows=rows;currentReportHeaders=headers;currentReportTitle=title;document.getElementById('exportExcelBtn').disabled=!rows.length;document.getElementById('exportPdfBtn').disabled=!rows.length}
let reportSortColumn=-1;
let reportSortAscending=true;
function reportSortValue(value){
  if(typeof value==='number') return {kind:'number',value};
  const s=String(value??'').trim();
  const date=s.match(/^(\d{2})\/(\d{2})\/(\d{2,4})$/);
  if(date) return {kind:'date',value:`${date[3].length===2?'20'+date[3]:date[3]}-${date[2]}-${date[1]}`};
  const n=s!==''?Number(s):NaN;
  if(Number.isFinite(n)) return {kind:'number',value:n};
  return {kind:'text',value:s.toLocaleLowerCase('es-MX')};
}
function renderReportTable(){
  const out=document.getElementById('reportOut');
  if(!currentReportRows.length){out.innerHTML='<div class="status">No hay registros para los filtros seleccionados.</div>';return}
  const headers=currentReportHeaders, rows=currentReportRows;
  out.innerHTML='<table class="table"><thead><tr>'+headers.map((h,i)=>'<th><button type="button" class="report-sort-header" onclick="sortReportBy('+i+')" title="Ordenar por '+esc(h)+'" style="all:unset;cursor:pointer;display:inline-flex;align-items:center;gap:4px;font:inherit;font-weight:700;color:inherit">'+esc(h)+(reportSortColumn===i?(reportSortAscending?' ↑':' ↓'):' ↕')+'</button></th>').join('')+'</tr></thead><tbody>'+rows.map(r=>'<tr>'+r.map(v=>'<td>'+esc(typeof v==='number'?Number(v).toLocaleString('es-MX',{minimumFractionDigits:v%1?2:0,maximumFractionDigits:2}):v)+'</td>').join('')+'</tr>').join('')+'</tbody></table>';
}
function sortReportBy(column){
  if(reportSortColumn===column) reportSortAscending=!reportSortAscending;
  else {reportSortColumn=column;reportSortAscending=true;}
  currentReportRows.sort((a,b)=>{
    const av=reportSortValue(a[column]), bv=reportSortValue(b[column]);
    let cmp=0;
    if(av.kind==='number'&&bv.kind==='number') cmp=av.value-bv.value;
    else cmp=String(av.value).localeCompare(String(bv.value),'es-MX',{numeric:true,sensitivity:'base'});
    return reportSortAscending?cmp:-cmp;
  });
  renderReportTable();
}
async function reconcileMlDeliveredReport(){
  if(!isAdminSession()){alert('Solo un administrador puede recuperar el historial de ventas.');return}
  if(activeBaseKey!=='bikebeat'){alert('Cambia a la base Bikebeat antes de continuar.');return}
  const from=document.getElementById('from').value||'2026-11-01';
  const to=document.getElementById('to').value||new Date().toISOString().slice(0,10);
  if(from>'2026-11-01'){
    if(!confirm('El rango comienza después del 1 de noviembre de 2026. ¿Deseas continuar?'))return;
  }
  if(!confirm(`Se consultarán pedidos pagados de Mercado Libre del ${from} al ${to} para reconstruir únicamente el reporte de ventas entregadas. No se descontará inventario ni se crearán movimientos. ¿Continuar?`))return;
  const btn=document.getElementById('mlReconcileBtn'),msg=document.getElementById('reportMsg'),out=document.getElementById('reportOut');
  btn.disabled=true;msg.textContent='Recuperando historial de ventas entregadas…';out.innerHTML='';
  try{
    const {data:{session},error:sessionError}=await supa.auth.getSession();
    if(sessionError||!session?.access_token)throw new Error('La sesión no está vigente. Cierra sesión e inicia nuevamente.');
    const response=await fetch(BASES.bikebeat.url+'/functions/v1/mercadolibre-report-reconcile',{
      method:'POST',headers:{'Content-Type':'application/json','Authorization':'Bearer '+session.access_token,'apikey':BASES.bikebeat.key},
      body:JSON.stringify({base_key:'bikebeat',from_date:from+'T00:00:00.000-06:00',to_date:to+'T23:59:59.999-06:00'})
    });
    const result=await response.json().catch(()=>({error:'Respuesta inválida de la función'}));
    if(!response.ok||!result?.ok)throw new Error(result?.message||result?.detail||result?.error||`Error HTTP ${response.status}`);
    const summary=result.diagnostic||result.summary||result;
    const errorCount=Array.isArray(summary.errors)?summary.errors.length:Number(summary.errors||0);
    msg.textContent=`Conciliación terminada. Pedidos consultados: ${summary.orders_found??'—'} · Entregados elegibles: ${summary.eligible_delivered??'—'} · Nuevos: ${summary.inserted??'—'} · Actualizados: ${summary.updated??'—'} · Errores: ${errorCount}. No se modificó inventario ni se crearon movimientos.`;
    out.innerHTML='<details><summary>Ver diagnóstico técnico</summary><pre style="white-space:pre-wrap;overflow-wrap:anywhere">'+escapeMLHtml(JSON.stringify(result,null,2))+'</pre></details>';
    if(document.getElementById('reportType').value==='ml_delivered')await report();
  }catch(e){console.error('ML REPORT RECONCILE',e);msg.textContent='No se pudo completar la recuperación: '+(e?.message||String(e));}
  finally{btn.disabled=false;}
}

window.reconcileMlDeliveredReport = async function(){
  const btn=document.getElementById('mlReconcileBtn');
  const msg=document.getElementById('reportMsg');
  const out=document.getElementById('reportOut');
  const say=(t)=>{if(msg)msg.textContent=t;};
  try{
    if(!isAdminSession()){alert('Solo un administrador puede recuperar el historial de ventas.');return;}
    if(activeBaseKey!=='bikebeat'){alert('Cambia a la base Bikebeat antes de continuar.');return;}
    const from=document.getElementById('from')?.value||'2026-11-01';
    const to=document.getElementById('to')?.value||new Date().toISOString().slice(0,10);
    if(from>to){alert('La fecha Desde no puede ser posterior a Hasta.');return;}
    if(!confirm(`Se consultarán pedidos pagados de Mercado Libre del ${from} al ${to}. Esta operación solo reconstruye el reporte: no descuenta inventario ni crea movimientos. ¿Continuar?`))return;
    if(btn){btn.disabled=true;btn.textContent='Consultando Mercado Libre…';}
    say('Iniciando conciliación de ventas entregadas…');
    if(out)out.innerHTML='';
    if(!supa)throw new Error('La conexión con Supabase no está inicializada. Recarga la página e inicia sesión.');
    const {data,error}=await supa.auth.getSession();
    if(error)throw new Error('No se pudo validar la sesión: '+error.message);
    const session=data?.session;
    if(!session?.access_token)throw new Error('La sesión expiró. Cierra sesión e inicia nuevamente.');
    const base=BASES.bikebeat;
    const endpoint=base.url.replace(/\/$/,'')+'/functions/v1/mercadolibre-report-reconcile';
    let response;
    try{
      response=await fetch(endpoint,{method:'POST',mode:'cors',cache:'no-store',headers:{'Content-Type':'application/json','Authorization':'Bearer '+session.access_token,'apikey':base.key},body:JSON.stringify({base_key:'bikebeat',from_date:from+'T00:00:00.000-06:00',to_date:to+'T23:59:59.999-06:00'})});
    }catch(net){throw new Error('No se pudo conectar con la función de Supabase (red/CORS). '+(net?.message||String(net)));}
    const raw=await response.text();
    let result={};try{result=raw?JSON.parse(raw):{};}catch{result={detail:raw.slice(0,500)};}
    if(!response.ok||result?.ok!==true){const detail=result?.detail||result?.message||result?.error||raw||('HTTP '+response.status);throw new Error('Supabase respondió HTTP '+response.status+': '+detail);}
    const d=result.diagnostic||{};
    const errs=Array.isArray(d.errors)?d.errors.length:0;
    say(`Conciliación terminada. Pedidos consultados: ${d.orders_found??0}. Entregados elegibles: ${d.eligible_delivered??0}. Nuevos: ${d.inserted??0}. Actualizados: ${d.updated??0}. Errores: ${errs}. Inventario y movimientos sin cambios.`);
    if(out){const pre=document.createElement('pre');pre.style.cssText='white-space:pre-wrap;overflow-wrap:anywhere;max-height:360px;overflow:auto';pre.textContent=JSON.stringify(result,null,2);const details=document.createElement('details');const summary=document.createElement('summary');summary.textContent='Ver diagnóstico técnico';details.append(summary,pre);out.append(details);}
    if(document.getElementById('reportType')?.value==='ml_delivered')await report();
  }catch(e){console.error('ML REPORT RECONCILE',e);say('No se pudo completar la recuperación: '+(e?.message||String(e)));}
  finally{if(btn){btn.disabled=false;btn.textContent='↻ Recuperar ventas ML faltantes';}}
};

async function report(){
  const type=document.getElementById('reportType').value, range=reportDateRange(), out=document.getElementById('reportOut'), msg=document.getElementById('reportMsg');
  out.innerHTML='';msg.textContent='Consultando…';setReportReady([],[],reportLabel(type));
  let rows=[],headers=[],title=reportLabel(type);
  if(type==='inventory'){
    const {data,error}=await supa.from('products').select('sku,barcode,name,description,unit,stock,min_stock,purchase_price,sale_price,active').order('name').limit(5000);
    if(error){msg.textContent='Error: '+error.message;return}
    headers=['SKU','Código de barras','Producto','Descripción','Unidad','Stock','Stock mínimo','Precio compra','Precio venta','Estado'];
    rows=(data||[]).map(p=>[p.sku||'',p.barcode||'',p.name||'',p.description||'',p.unit||'',Number(p.stock||0),Number(p.min_stock||0),Number(p.purchase_price||0),Number(p.sale_price||0),p.active?'Activo':'Inactivo']);
  }else if(type==='ml_delivered'){
    if(activeBaseKey!=='bikebeat'){msg.textContent='Este reporte está disponible en la base Bikebeat. Cambia a Bikebeat y vuelve a consultar.';return}
    if(!range.from||!range.to){msg.textContent='Selecciona las fechas Desde y Hasta.';return}
    const endExclusive=new Date(range.to+'T00:00:00');
    endExclusive.setDate(endExclusive.getDate()+1);
    const endExclusiveISODate=`${endExclusive.getFullYear()}-${String(endExclusive.getMonth()+1).padStart(2,'0')}-${String(endExclusive.getDate()).padStart(2,'0')}`;
    let q=supa.from('mercadolibre_bikebeat_delivered_sales').select('order_id,shipment_id,logistic_type,shipment_status,order_date,ml_item_id,sku,barcode,description,quantity,unit_sale_price,line_total,currency_id,stock_action,outbound_movement_id');
    q=q.gte('order_date',range.from+'T00:00:00').lt('order_date',endExclusiveISODate+'T00:00:00');
    const logistics=document.getElementById('mlReportLogistics').value;
    if(logistics)q=q.eq('logistic_type',logistics);
    const {data,error}=await q.order('order_date',{ascending:false}).limit(10000);
    if(error){msg.textContent='No se pudo consultar la vista de ventas de Mercado Libre: '+error.message;return}
    headers=['Fecha de pedido','Pedido ML','Envío','Logística','Estado de envío','SKU','Código de barras','Descripción del producto','Cantidad','Precio unitario de venta','Importe de línea','Moneda','Registro de inventario','ID movimiento de salida'];
    rows=(data||[]).map(r=>[formatReportDate(r.order_date),r.order_id||'',r.shipment_id||'',r.logistic_type||'',r.shipment_status||'',r.sku||'',r.barcode||'',r.description||'',Number(r.quantity||0),r.unit_sale_price==null?'':Number(r.unit_sale_price),r.line_total==null?'':Number(r.line_total),r.currency_id||'',r.stock_action||'',r.outbound_movement_id||'']);
  }else if(type==='amazon_sales'){
    if(activeBaseKey!=='bikebeat'){msg.textContent='Este reporte está disponible en la base Bikebeat. Cambia a Bikebeat y vuelve a consultar.';return}
    if(!range.from||!range.to){msg.textContent='Selecciona las fechas Desde y Hasta.';return}
    const endExclusive=new Date(range.to+'T00:00:00');endExclusive.setDate(endExclusive.getDate()+1);
    const endExclusiveISODate=`${endExclusive.getFullYear()}-${String(endExclusive.getMonth()+1).padStart(2,'0')}-${String(endExclusive.getDate()).padStart(2,'0')}`;
    let orders=[],ordersError=null;
    for(let offset=0;offset<50000;offset+=1000){
      const page=await supa.from('amazon_orders').select('amazon_order_id,purchase_date,order_status,fulfillment_program,channel_name,shipping_type,currency_code,inventory_base').eq('inventory_base','BIKEBEAT').gte('purchase_date',range.from+'T00:00:00').lt('purchase_date',endExclusiveISODate+'T00:00:00').order('purchase_date',{ascending:false}).range(offset,offset+999);
      if(page.error){ordersError=page.error;break}
      orders.push(...(page.data||[]));if((page.data||[]).length<1000)break;
    }
    if(ordersError){msg.textContent='No se pudieron consultar los pedidos de Amazon: '+ordersError.message;return}
    const orderIds=(orders||[]).map(o=>o.amazon_order_id).filter(Boolean);
    if(!orderIds.length){msg.textContent='No hay pedidos de Amazon para las fechas seleccionadas.';return}
    let items=[];
    for(let i=0;i<orderIds.length;i+=100){
      const batch=orderIds.slice(i,i+100);
      const {data,error}=await supa.from('amazon_order_items').select('amazon_order_id,seller_sku,asin,product_id,product_description,quantity_ordered,quantity_shipped,unit_price,total_amount,currency_code,item_proceeds_total,inventory_action_status').in('amazon_order_id',batch).limit(10000);
      if(error){msg.textContent='No se pudieron consultar los artículos de Amazon: '+error.message;return}
      items.push(...(data||[]));
    }
    const productIds=[...new Set(items.map(x=>x.product_id).filter(Boolean))];
    const productMap={};
    for(let i=0;i<productIds.length;i+=200){const batch=productIds.slice(i,i+200);const {data,error}=await supa.from('products').select('id,sku,name,description').in('id',batch);if(error){msg.textContent='No se pudieron consultar los productos vinculados: '+error.message;return}(data||[]).forEach(p=>productMap[p.id]=p)}
    const orderMap={};(orders||[]).forEach(o=>orderMap[o.amazon_order_id]=o);
    headers=['Fecha del pedido','Pedido Amazon','Estado','Programa logístico','Canal','Tipo de envío','SKU Amazon','ASIN','SKU BIKEBEAT','Descripción BIKEBEAT / Amazon','Cantidad pedida','Cantidad enviada','Precio unitario','Importe de línea','Moneda','Estado de inventario'];
    rows=items.map(it=>{const o=orderMap[it.amazon_order_id]||{},p=productMap[it.product_id]||{};return [formatReportDate(o.purchase_date),it.amazon_order_id||'',o.order_status||'',o.fulfillment_program||'',o.channel_name||'',o.shipping_type||'',it.seller_sku||'',it.asin||'',p.sku||'',p.name||p.description||it.product_description||'',Number(it.quantity_ordered||0),Number(it.quantity_shipped||0),it.unit_price==null?'':Number(it.unit_price),it.total_amount==null?'':Number(it.total_amount),it.currency_code||o.currency_code||'',it.inventory_action_status||''];}).sort((a,b)=>String(b[0]).localeCompare(String(a[0])));
  }else if(type==='out'||type==='in'){
    if(!range.from||!range.to){msg.textContent='Selecciona las fechas Desde y Hasta.';return}
    const dbType=type==='out'?'salida':'entrada';
    // Usar un rango semiabierto: incluye todo el día final, aunque movement_date tenga hora.
    const endExclusive=new Date(range.to+'T00:00:00');
    endExclusive.setDate(endExclusive.getDate()+1);
    const endExclusiveISODate=`${endExclusive.getFullYear()}-${String(endExclusive.getMonth()+1).padStart(2,'0')}-${String(endExclusive.getDate()).padStart(2,'0')}`;
    const {data,error}=await supa.from('movements').select('movement_date,type,quantity,unit_price,order_ref,reference,channel,notes,products(name,sku,barcode),suppliers(name),customers(name)').eq('type',dbType).gte('movement_date',range.from+'T00:00:00').lt('movement_date',endExclusiveISODate+'T00:00:00').order('movement_date',{ascending:false}).limit(5000);
    if(error){msg.textContent='Error: '+error.message;return}
    const partyHeader=dbType==='entrada'?'Proveedor':'Cliente / Paquetería';
    headers=['Fecha','Canal','SKU','Código de barras','Producto',partyHeader,'Cantidad','Monto unitario','Monto total','Pedido / factura'];
    rows=(data||[]).map(m=>{const transferNote=String(m.notes||'');let partyName=dbType==='entrada'?(m.suppliers?.name||''):(m.customers?.name||'');if(dbType==='salida'&&/transferencia de inventario hacia ODKL/i.test(transferNote))partyName='ODKL';else if(dbType==='salida'&&/transferencia de inventario hacia Bikebeat/i.test(transferNote))partyName=activeBaseKey==='odkl'?'BikerBeat':'Bikebeat';const channel=m.channel||(/mercado libre|pedido ML:/i.test(transferNote)?'Mercado Libre':'');if(!partyName&&channel==='Entrada de ODKL')partyName='ODKL';else if(!partyName&&channel==='Salida a BIKERBEAT')partyName='BIKEBEAT';else if(!partyName&&channel==='Mercado Libre Full')partyName='Mercado Libre Full';return [formatReportDate(m.movement_date),channel,m.products?.sku||'',m.products?.barcode||'',m.products?.name||'',partyName,Number(m.quantity||0),Number(m.unit_price||0),Number(m.quantity||0)*Number(m.unit_price||0),m.order_ref||m.reference||''];});
  }else{
    if(!range.from||!range.to){msg.textContent='Selecciona las fechas Desde y Hasta.';return}
    const returnType=type==='merma'?'merma':'devolucion_buen_estado';
    const {data,error}=await supa.from('returns').select('return_date,quantity,unit_price,products(name,sku,barcode)').eq('return_type',returnType).gte('return_date',range.from).lte('return_date',range.to).order('return_date',{ascending:false}).limit(5000);
    if(error){msg.textContent='Error: '+error.message;return}
    headers=['Fecha','SKU','Código de barras','Producto','Piezas','Monto unitario','Monto total'];
    rows=(data||[]).map(r=>[formatReportDate(r.return_date),r.products?.sku||'',r.products?.barcode||'',r.products?.name||'',Number(r.quantity||0),Number(r.unit_price||0),Number(r.quantity||0)*Number(r.unit_price||0)]);
  }
  reportSortColumn=-1;reportSortAscending=true;setReportReady(rows,headers,title);msg.textContent=rows.length?`${rows.length} registro(s) encontrado(s).`:'No hay registros para los filtros seleccionados.';
  renderReportTable();
}
function exportReportExcel(){
  if(!currentReportRows.length)return;
  if(typeof XLSX==='undefined'){document.getElementById('reportMsg').textContent='No se pudo cargar el exportador de Excel. Revisa tu conexión a internet.';return}
  const data=[currentReportHeaders,...currentReportRows];
  const ws=XLSX.utils.aoa_to_sheet(data);ws['!cols']=currentReportHeaders.map((h,i)=>({wch:Math.min(28,Math.max(12,Math.max(h.length,...currentReportRows.slice(0,100).map(r=>String(r[i]??'').length))+2))}));
  const wb=XLSX.utils.book_new();XLSX.utils.book_append_sheet(wb,ws,'Reporte');
  XLSX.writeFile(wb,`${slugify(currentReportTitle)}_${localDate()}.xlsx`);
}
function exportReportPdf(){
  if(!currentReportRows.length)return;
  if(!window.jspdf){document.getElementById('reportMsg').textContent='No se pudo cargar el exportador PDF. Revisa tu conexión a internet.';return}
  const {jsPDF}=window.jspdf;const doc=new jsPDF({orientation:currentReportHeaders.length>7?'landscape':'portrait',unit:'mm',format:'a4'});
  doc.setFontSize(15);doc.text(currentReportTitle,14,15);doc.setFontSize(9);
  const range=reportDateRange();if(document.getElementById('reportType').value!=='inventory')doc.text(`Periodo: ${formatReportDate(range.from)} a ${formatReportDate(range.to)}`,14,21);
  const body=currentReportRows.map(r=>r.map(v=>typeof v==='number'?Number(v).toLocaleString('es-MX',{minimumFractionDigits:v%1?2:0,maximumFractionDigits:2}):String(v??'')));
  doc.autoTable({head:[currentReportHeaders],body,startY:26,styles:{fontSize:7,cellPadding:2},headStyles:{fillColor:[35,40,48],textColor:[255,255,255]},margin:{left:10,right:10}});
  doc.save(`${slugify(currentReportTitle)}_${localDate()}.pdf`);
}
function slugify(v){return String(v).normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-zA-Z0-9]+/g,'_').replace(/^_|_$/g,'').toLowerCase()}

</script><script>
async function bootAuth(){if(!supa)return;const bs=document.getElementById('baseSelect');if(bs)bs.value=activeBaseKey;try{const {data:{session}}=await supa.auth.getSession();if(session?.user){await start(session.user)}else{document.getElementById('login').classList.remove('hidden');document.getElementById('resetScreen').classList.add('hidden');document.getElementById('app').classList.add('hidden')}}catch(e){console.warn('AUTH_BOOT',e)}}
if(supa){supa.auth.onAuthStateChange((event,session)=>{if(event==='SIGNED_OUT'){document.getElementById('app').classList.add('hidden');document.getElementById('login').classList.remove('hidden');return}if(event==='SIGNED_IN' && session?.user && !user)start(session.user);});window.addEventListener('load',bootAuth)}
if("serviceWorker" in navigator){window.addEventListener("load",()=>navigator.serviceWorker.register("sw.js").catch(()=>{}));}</script>
<div id="skuMappingModal" class="hidden" style="position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,.75);padding:18px;overflow:auto"><div class="card" style="max-width:760px;margin:5vh auto"><div style="display:flex;justify-content:space-between;gap:12px;align-items:center"><h3 style="margin:0">Confirmar equivalencia SKU</h3><button type="button" class="ghost" onclick="closeSkuMapping()">Cerrar</button></div><p id="skuMappingInfo" class="muted"></p><label for="skuProductSearch">Buscar producto de Inventario Online por SKU, código de barras o nombre</label><input id="skuProductSearch" placeholder="Escribe SKU, código de barras o descripción" style="width:100%;margin-top:8px" oninput="searchSkuProducts()"><div id="skuProductResults" style="margin-top:10px;max-height:45vh;overflow:auto"></div><p id="skuMappingStatus" class="muted"></p></div></div>
<script>
let pendingSkuMapping=null, skuSearchTimer=null;
function openSkuMapping(btn){
 if(!isAdminSession()){alert('Solo un administrador puede confirmar equivalencias.');return}
 pendingSkuMapping={seller_id:btn.dataset.seller,ml_item_id:btn.dataset.item,ml_sku:btn.dataset.sku,ml_title:btn.dataset.title};
 document.getElementById('skuMappingInfo').textContent=`Mercado Libre: ${pendingSkuMapping.ml_title||'Artículo'} · SKU: ${pendingSkuMapping.ml_sku||'No informado'} · ID artículo: ${pendingSkuMapping.ml_item_id}`;
 document.getElementById('skuProductSearch').value='';document.getElementById('skuProductResults').innerHTML='';document.getElementById('skuMappingStatus').textContent='Selecciona el producto correcto. No se modificarán existencias.';document.getElementById('skuMappingModal').classList.remove('hidden');
}
function closeSkuMapping(){document.getElementById('skuMappingModal').classList.add('hidden');pendingSkuMapping=null}
function searchSkuProducts(){clearTimeout(skuSearchTimer);skuSearchTimer=setTimeout(runSkuProductSearch,250)}
async function runSkuProductSearch(){
 const q=document.getElementById('skuProductSearch').value.trim(),out=document.getElementById('skuProductResults');
 if(q.length<2){out.innerHTML='<p class="muted">Escribe al menos 2 caracteres para buscar.</p>';return}
 out.innerHTML='<p class="muted">Buscando productos…</p>';
 try{
  const pattern='%'+q.replace(/[%_]/g,'')+'%';
  const {data,error}=await supa.from('products').select('id,sku,barcode,name,stock').eq('active',true).or(`sku.ilike.${pattern},barcode.ilike.${pattern},name.ilike.${pattern},description.ilike.${pattern}`).order('name').limit(30);
  if(error)throw error;
  if(!data?.length){out.innerHTML='<p class="muted">No se encontraron productos.</p>';return}
  out.innerHTML=data.map(p=>`<div class="editbox"><strong>${escapeMLHtml(p.name)}</strong><br><small>SKU: ${escapeMLHtml(p.sku||'—')} · Código: ${escapeMLHtml(p.barcode||'—')} · Existencia actual: ${escapeMLHtml(p.stock??0)}</small><br><button type="button" style="margin-top:7px" onclick="confirmSkuMapping('${p.id}')">Confirmar este producto</button></div>`).join('');
 }catch(e){out.innerHTML='<p class="muted">No se pudo buscar. '+escapeMLHtml(e.message||'Revisa permisos.')+'</p>'}
}
async function confirmSkuMapping(productId){
 if(!pendingSkuMapping||!isAdminSession())return;
 const status=document.getElementById('skuMappingStatus');status.textContent='Guardando equivalencia…';
 try{
  const {data,error}=await supa.rpc('admin_confirm_mercadolibre_sku_mapping',{p_seller_id:pendingSkuMapping.seller_id,p_ml_item_id:pendingSkuMapping.ml_item_id,p_ml_sku:pendingSkuMapping.ml_sku,p_ml_title:pendingSkuMapping.ml_title,p_product_id:productId,p_notes:'Confirmado manualmente desde Inventario Online · modo de prueba'});
  if(error)throw error;
  status.textContent=`Equivalencia confirmada: ${data.inventory_sku||'sin SKU'} · ${data.product_name}. No se modificó inventario.`;
  document.getElementById('skuProductResults').innerHTML='';
 }catch(e){status.textContent='No se pudo guardar la equivalencia: '+(e.message||'Revisa permisos y vuelve a intentar.');}
}


// Mercado Libre Drop Off listing manager. Separate from stock sync and sales processing.
let mlListingsRows=[];
let mlListingsSelected=new Set();
function mlListingStatusLabel(status){const s=String(status||'').toLowerCase();return s==='active'?'Activa':s==='paused'?'Pausada':(s||'Desconocido')}
function renderMLListings(){
 const out=document.getElementById('mlListingsOut');if(!out)return;
 const q=String(document.getElementById('mlListingsSearch')?.value||'').trim().toLocaleLowerCase('es-MX');
 const sf=String(document.getElementById('mlListingsStatusFilter')?.value||'');
 const rows=mlListingsRows.filter(r=>{const hay=[r.title,r.sku,r.ml_item_id].join(' ').toLocaleLowerCase('es-MX');const st=String(r.status||'').toLowerCase();return (!q||hay.includes(q))&&(!sf||(sf==='other'?!['active','paused'].includes(st):st===sf));}).sort((a,b)=>String(a.title||'').localeCompare(String(b.title||''),'es',{sensitivity:'base'}));
 const summary=document.getElementById('mlListingsSummary');if(summary){const active=mlListingsRows.filter(r=>r.status==='active').length,paused=mlListingsRows.filter(r=>r.status==='paused').length;summary.innerHTML=[['Drop Off consultadas',mlListingsRows.length],['Activas',active],['Pausadas',paused],['Seleccionadas',mlListingsSelected.size]].map(([k,v])=>`<div class="card" style="margin:0;padding:10px"><div class="muted">${escapeMLHtml(k)}</div><div class="metric">${Number(v)||0}</div></div>`).join('')}
 if(!rows.length){out.innerHTML='<div class="status">No hay publicaciones que coincidan con los filtros. Actualiza la consulta o cambia los filtros.</div>';return}
 out.innerHTML=`<table class="table"><thead><tr><th><input type="checkbox" aria-label="Seleccionar todas las filas visibles" onchange="selectAllVisibleMLListings(this.checked)"></th><th>Producto / publicación</th><th>SKU</th><th>ID ML</th><th>Logística</th><th>Estado</th><th>Subestado</th></tr></thead><tbody>${rows.map(r=>`<tr><td><input type="checkbox" aria-label="Seleccionar publicación" ${mlListingsSelected.has(String(r.ml_item_id))?'checked':''} onchange="toggleMLListingSelection('${escapeMLHtml(String(r.ml_item_id))}',this.checked)"></td><td><strong>${escapeMLHtml(r.title||'—')}</strong></td><td>${escapeMLHtml(r.sku||'—')}</td><td>${escapeMLHtml(r.ml_item_id||'—')}</td><td>${escapeMLHtml(r.logistics||'—')}</td><td>${escapeMLHtml(mlListingStatusLabel(r.status))}</td><td>${escapeMLHtml((r.sub_status||[]).join(', ')||'—')}</td></tr>`).join('')}</tbody></table>`;
}
function toggleMLListingSelection(id,checked){if(checked)mlListingsSelected.add(String(id));else mlListingsSelected.delete(String(id));renderMLListings()}
function selectAllVisibleMLListings(checked){const q=String(document.getElementById('mlListingsSearch')?.value||'').trim().toLocaleLowerCase('es-MX');const sf=String(document.getElementById('mlListingsStatusFilter')?.value||'');mlListingsRows.filter(r=>{const hay=[r.title,r.sku,r.ml_item_id].join(' ').toLocaleLowerCase('es-MX');const st=String(r.status||'').toLowerCase();return (!q||hay.includes(q))&&(!sf||(sf==='other'?!['active','paused'].includes(st):st===sf));}).forEach(r=>{if(checked)mlListingsSelected.add(String(r.ml_item_id));else mlListingsSelected.delete(String(r.ml_item_id))});renderMLListings()}
async function loadMLListings(){
 const status=document.getElementById('mlListingsStatus'),btn=document.getElementById('mlListingsRefreshBtn'),out=document.getElementById('mlListingsOut');if(!status||!out)return;
 if(!isAdminSession()){status.textContent='Solo un administrador puede administrar publicaciones.';return}
 if(activeBaseKey!=='bikebeat'){status.textContent='Este módulo solo está disponible para Bikebeat. Cambia a esa base para continuar.';return}
 if(btn)btn.disabled=true;status.textContent='Consultando publicaciones Drop Off en Mercado Libre…';out.innerHTML='';
 try{const {data,error}=await supa.functions.invoke('mercadolibre-listing-manager',{body:{base_key:'bikebeat',mode:'list'}});if(error)throw error;if(!data||data.ok!==true)throw new Error(data?.message||data?.detail||data?.error||'No se recibió una lista válida');mlListingsRows=(data.results||[]).filter(r=>String(r.logistics||'').toLowerCase()==='xd_drop_off'||String(r.logistics||'').toLowerCase()==='drop_off');const validIds=new Set(mlListingsRows.map(r=>String(r.ml_item_id)));mlListingsSelected=new Set([...mlListingsSelected].filter(id=>validIds.has(id)));renderMLListings();status.textContent=`Consulta terminada: ${mlListingsRows.length} publicaciones Drop Off. No se modificó ninguna publicación ni el inventario.`;if(data.errors)status.textContent+=` Errores: ${data.errors}. Revisa las filas y vuelve a consultar si es necesario.`}catch(e){console.error('ML listing manager list error',e);status.textContent='No se pudieron consultar las publicaciones: '+(e?.message||String(e));out.innerHTML='<details class="card" open><summary>Detalle técnico</summary><pre style="white-space:pre-wrap;overflow-wrap:anywhere">'+escapeMLHtml(JSON.stringify({message:e?.message||String(e),context:e?.context||null},null,2))+'</pre></details>'}finally{if(btn)btn.disabled=false}
}
async function changeMLListingsStatus(mode){
 const status=document.getElementById('mlListingsStatus');if(!status)return;
 if(!isAdminSession())return status.textContent='Solo un administrador puede ejecutar esta acción.';
 if(activeBaseKey!=='bikebeat')return status.textContent='Cambia a la base Bikebeat.';
 const ids=[...mlListingsSelected];if(!ids.length)return status.textContent='Selecciona al menos una publicación.';
 const verb=mode==='pause'?'PAUSAR':'REACTIVAR';
 if(!confirm(`Vas a ${verb} ${ids.length} publicación(es) Drop Off de Mercado Libre en Bikebeat. Se procesarán en grupos de hasta 50 para evitar el límite de la función. No se modificará el inventario ni se crearán movimientos. ¿Deseas continuar?`))return;
 const batchSize=50,totalBatches=Math.ceil(ids.length/batchSize),allRows=[],batchErrors=[];
 const output=document.getElementById('mlListingsOut');
 status.textContent=`Preparando ${ids.length} publicaciones en ${totalBatches} grupos…`;
 try{
  for(let offset=0;offset<ids.length;offset+=batchSize){
   const batch=ids.slice(offset,offset+batchSize),batchNo=Math.floor(offset/batchSize)+1;
   status.textContent=`${verb==='PAUSAR'?'Pausando':'Reactivando'} grupo ${batchNo} de ${totalBatches} (${batch.length} publicaciones)…`;
   try{
    const {data,error}=await supa.functions.invoke('mercadolibre-listing-manager',{body:{base_key:'bikebeat',mode,item_ids:batch}});
    if(error)throw error;
    if(!data||data.ok!==true)throw new Error(data?.message||data?.detail||data?.error||'No se recibió confirmación válida');
    const rows=Array.isArray(data.results)?data.results:[];allRows.push(...rows);
    if(rows.length!==batch.length)batchErrors.push(`Grupo ${batchNo}: se enviaron ${batch.length} IDs y la función devolvió ${rows.length} resultados; revisar.`);
   }catch(e){
    console.error(`ML listing manager batch ${batchNo} error`,e);
    batchErrors.push(`Grupo ${batchNo} (${batch.length} publicaciones): ${e?.message||String(e)}. Estado no confirmado; verifica esas publicaciones en Mercado Libre antes de volver a intentarlo.`);
   }
  }
  const succeeded=allRows.filter(r=>['paused','activated','already_paused','already_active'].includes(r.action)).length;
  const failed=allRows.filter(r=>r.action==='error').length;
  const skipped=allRows.filter(r=>r.action==='skipped').length;
  const details=allRows.map(r=>`${r.title||r.ml_item_id}: ${r.action}${r.message?' — '+r.message:''}`).concat(batchErrors).join('\n');
  status.textContent=`Proceso finalizado. Correctas/sin cambio: ${succeeded}; errores de publicación: ${failed}; omitidas: ${skipped}; grupos con respuesta no confirmada: ${batchErrors.length}. Inventario modificado: no.`;
  if(output)output.insertAdjacentHTML('afterbegin',`<details class="card" open><summary>Resultado detallado (${allRows.length} publicaciones respondidas)</summary><pre style="white-space:pre-wrap;overflow-wrap:anywhere">${escapeMLHtml(details||'No se recibieron resultados.')}</pre></details>`);
  if(batchErrors.length){status.textContent+=' No repitas toda la operación: primero revisa los grupos sin confirmación.';}
  else {mlListingsSelected.clear();await loadMLListings();}
 }catch(e){console.error('ML listing manager action error',e);status.textContent='La operación se interrumpió: '+(e?.message||String(e))+'. Revisa el estado en Mercado Libre antes de reintentar.';}
}

// Mercado Libre inventory sync — preview only. Never sends real marketplace updates.
async function previewMercadoLibreInventorySync(){
  const btn=document.getElementById('mlInventorySyncPreviewBtn');
  const status=document.getElementById('mlInventorySyncPreviewStatus');
  const summary=document.getElementById('mlInventorySyncPreviewSummary');
  const out=document.getElementById('mlInventorySyncPreviewResults');
  if(!btn||!status||!out)return;
  if(typeof isAdminSession!=='function'||!isAdminSession()){status.textContent='Solo un administrador puede consultar esta vista previa.';return}
  if(typeof activeBaseKey!=='undefined'&&activeBaseKey!=='bikebeat'){status.textContent='Cambia a la base Bikebeat para consultar la sincronización.';return}
  btn.disabled=true;status.textContent='Consultando en modo de prueba…';summary.innerHTML='';out.innerHTML='';
  try{
    const {data,error}=await supa.functions.invoke('mercadolibre-inventory-sync',{body:{base_key:'bikebeat',mode:'preview'}});
    if(error)throw error;
    if(!data||data.ok!==true)throw new Error(data?.message||data?.detail||data?.error||'La función no devolvió una vista previa válida.');
    const rows=Array.isArray(data.results)?data.results:(Array.isArray(data.items)?data.items:[]);
    const counts={propuestas:rows.filter(r=>r.action==='update'||r.action==='would_update'||r.action==='preview').length,omitidos:rows.filter(r=>r.action==='skipped').length,errores:rows.filter(r=>r.action==='error'||r.reason==='item_fetch_failed').length};
    const dropActive=rows.filter(r=>['xd_drop_off','drop_off'].includes(String(r.logistics||'').toLowerCase())&&String(r.ml_status||'').toLowerCase()==='active').length;
    const dropPaused=rows.filter(r=>['xd_drop_off','drop_off'].includes(String(r.logistics||'').toLowerCase())&&String(r.ml_status||'').toLowerCase()==='paused').length;
    summary.innerHTML=[['Publicaciones analizadas',rows.length],['Propuestas de cambio',counts.propuestas],['Drop Off activas',dropActive],['Drop Off pausadas',dropPaused],['Omitidas / excluidas',counts.omitidos],['Errores',counts.errores]].map(([k,v])=>`<div class="card" style="margin:0;padding:12px"><div class="muted">${escapeMLHtml(k)}</div><div class="metric">${Number(v)||0}</div></div>`).join('');
    if(!rows.length){out.innerHTML='<div class="status">La función respondió correctamente, pero no devolvió filas de resultados. Revisa el detalle técnico de la respuesta.</div><details class="card"><summary>Respuesta técnica</summary><pre style="white-space:pre-wrap;overflow-wrap:anywhere">'+escapeMLHtml(JSON.stringify(data,null,2))+'</pre></details>';status.textContent='Vista previa recibida; sin filas.';return}
    const fmt=v=>v===null||v===undefined?'—':escapeMLHtml(v);
    const kitDetail=r=>Array.isArray(r.kit_components)&&r.kit_components.length?`<details style="margin-top:5px"><summary>Ver componentes (${r.kit_components.length})</summary><small>${r.kit_components.map(c=>`${escapeMLHtml(c.sku)}: BB ${fmt(c.bikebeat_stock)} + ODKL ${fmt(c.odkl_stock)} = ${fmt(c.combined_stock)} / kit ${fmt(c.quantity_per_kit)}`).join('<br>')}</small></details>`:'';
    const stateLabel=r=>{const st=String(r.ml_status||'').toLowerCase();if(st==='active')return 'Activa';if(st==='paused')return 'Pausada';if(st)return escapeMLHtml(st);return '—'};
    out.innerHTML=`<div style="overflow-x:auto;width:100%"><table class="table" style="min-width:1120px"><thead><tr><th>Producto / publicación</th><th>SKU origen</th><th>Stock BIKEBEAT</th><th>Stock ODKL</th><th>Stock combinado</th><th>Logística</th><th>Estado ML</th><th>Disponible ML</th><th>Propuesta</th><th>Resultado</th><th>Motivo</th></tr></thead><tbody>${rows.map(r=>`<tr><td><strong>${escapeMLHtml(r.product_name||r.title||'—')}</strong><br><small>${escapeMLHtml(r.ml_item_id||'')}</small>${kitDetail(r)}</td><td>${escapeMLHtml(r.stock_source_sku||r.kit_origin_sku||r.sku||'—')}${r.pieces_per_kit?`<br><small>QTY: ${escapeMLHtml(r.pieces_per_kit)}</small>`:''}</td><td>${fmt(r.bikebeat_stock)}</td><td>${fmt(r.odkl_stock)}</td><td>${fmt(r.combined_stock??r.stock_source_stock)}</td><td>${escapeMLHtml(r.logistics||'—')}</td><td>${stateLabel(r)}</td><td>${fmt(r.current_ml_quantity)}</td><td>${fmt(r.target_quantity)}</td><td>${escapeMLHtml(r.action||'—')}</td><td>${escapeMLHtml((r.reason||'—')+(r.http_status?' (HTTP '+r.http_status+')':''))}</td></tr>`).join('')}</tbody></table></div><details class="card"><summary>Respuesta técnica completa</summary><pre style="white-space:pre-wrap;overflow-wrap:anywhere">${escapeMLHtml(JSON.stringify(data,null,2))}</pre></details>`;
    status.textContent='Vista previa terminada. No se realizaron cambios reales en Mercado Libre ni en el inventario.';
  }catch(e){status.textContent='No se pudo obtener la vista previa: '+(e?.message||String(e));out.innerHTML='<div class="status">No se modificaron publicaciones ni inventario. Si el mensaje indica sesión/token vencido, hay que renovar la conexión correspondiente.</div>'}
  finally{btn.disabled=false}
}
}

// Amazon SKU mappings: configuration only; never changes inventory or movements.
let amazonMappingRows=[], amazonMappingSelectedProduct=null, amazonMappingEditingId=null;
function amazonEscape(v){return String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function resetAmazonMappingForm(){amazonMappingSelectedProduct=null;amazonMappingEditingId=null;['amSellerSku','amAsin','amProductSearch','amNotes'].forEach(id=>{const e=document.getElementById(id);if(e)e.value=''});const p=document.getElementById('amProgram');if(p)p.value='easy_ship';const s=document.getElementById('amSelectedProduct');if(s)s.textContent='Ningún producto BIKEBEAT seleccionado.';const m=document.getElementById('amProductMatches');if(m)m.innerHTML='';const b=document.querySelector('#amazonMappings button[onclick="saveAmazonMapping()"]');if(b)b.textContent='Guardar asociación';}
async function searchAmazonMappingProducts(){const out=document.getElementById('amProductMatches'),q=(document.getElementById('amProductSearch')?.value||'').trim();if(!out)return;if(q.length<2){out.innerHTML='<span class="muted">Escribe al menos 2 caracteres para buscar.</span>';return;}try{let query=supa.from('products').select('id,sku,name,stock,active').or(`sku.ilike.%${q.replace(/[%_,]/g,'')}%,name.ilike.%${q.replace(/[%_,]/g,'')}%`).limit(20);const {data,error}=await query;if(error)throw error;out.innerHTML=(data||[]).map(p=>`<button type="button" class="ghost" style="display:block;width:100%;text-align:left;margin:4px 0" onclick="selectAmazonMappingProduct('${p.id}')">${amazonEscape(p.sku||'Sin SKU')} · ${amazonEscape(p.name||'Sin descripción')} · Stock: ${Number(p.stock||0)}</button>`).join('')||'<span class="muted">No se encontraron productos.</span>';window.amazonMappingProductCandidates=data||[];}catch(e){out.textContent='Error al buscar productos: '+(e.message||e);}}
function selectAmazonMappingProduct(id){const p=(window.amazonMappingProductCandidates||[]).find(x=>x.id===id);if(!p)return;amazonMappingSelectedProduct=p;const s=document.getElementById('amSelectedProduct');if(s)s.textContent=`Seleccionado: ${p.sku||'Sin SKU'} · ${p.name||'Sin descripción'} (stock ${Number(p.stock||0)})`;}
async function loadAmazonMappings(){const status=document.getElementById('amMappingStatus'),out=document.getElementById('amMappingRows'),warning=document.getElementById('amazonMappingBaseWarning');if(activeBaseKey!=='bikebeat'){if(warning)warning.textContent='Este catálogo de asociaciones se administra únicamente desde la base BIKEBEAT. Cambia a BIKEBEAT para consultar o editar asociaciones.';if(out)out.innerHTML='';return;}if(warning)warning.textContent='Base activa: BIKEBEAT. Las asociaciones no descuentan ni transfieren inventario.';if(status)status.textContent='Consultando…';try{let q=supa.from('amazon_sku_mappings').select('id,marketplace_id,seller_sku,asin,product_id,inventory_base,mapping_source,notes,active,fulfillment_program,created_at').order('seller_sku');const f=document.getElementById('amMappingProgramFilter')?.value||'all';if(f!=='all')q=q.eq('fulfillment_program',f);const {data,error}=await q.limit(2000);if(error)throw error;amazonMappingRows=data||[];const ids=[...new Set(amazonMappingRows.map(r=>r.product_id).filter(Boolean))];let products=[];if(ids.length){const pr=await supa.from('products').select('id,sku,name').in('id',ids);if(pr.error)throw pr.error;products=pr.data||[];}const map=new Map(products.map(p=>[p.id,p]));amazonMappingRows=amazonMappingRows.map(r=>({...r,product:map.get(r.product_id)||null}));renderAmazonMappings();if(status)status.textContent=`${amazonMappingRows.length} asociación(es) cargadas.`;}catch(e){if(status)status.textContent='No se pudieron cargar asociaciones: '+(e.message||e);if(out)out.innerHTML='<p class="muted">Verifica que exista la tabla amazon_sku_mappings y que tu usuario tenga permiso de lectura.</p>';}}
function renderAmazonMappings(){const out=document.getElementById('amMappingRows');if(!out)return;const q=(document.getElementById('amMappingFilter')?.value||'').toLowerCase();const rows=amazonMappingRows.filter(r=>[r.seller_sku,r.asin,r.product?.sku,r.product?.name].some(v=>String(v||'').toLowerCase().includes(q)));if(!rows.length){out.innerHTML='<p class="muted">No hay asociaciones para mostrar con estos filtros.</p>';return;}out.innerHTML=`<table style="width:100%;border-collapse:collapse"><thead><tr><th>SKU Amazon</th><th>ASIN</th><th>Modalidad</th><th>Producto BIKEBEAT</th><th>Estado</th><th>Acciones</th></tr></thead><tbody>${rows.map(r=>`<tr style="border-top:1px solid var(--line)"><td>${amazonEscape(r.seller_sku)}</td><td>${amazonEscape(r.asin||'—')}</td><td>${amazonEscape(({easy_ship:'Easy Ship',fba:'FBA',seller_flex:'Flex',self_ship:'Envío vendedor',any:'General'})[r.fulfillment_program]||r.fulfillment_program)}</td><td>${amazonEscape(r.product?.sku||'—')} · ${amazonEscape(r.product?.name||'Producto no vinculado')}</td><td>${r.active?'Activa':'Inactiva'}</td><td><button type="button" class="ghost" onclick="editAmazonMapping('${r.id}')">Editar</button> <button type="button" class="ghost" onclick="toggleAmazonMapping('${r.id}',${!r.active})">${r.active?'Desactivar':'Activar'}</button></td></tr>`).join('')}</tbody></table>`;}
function editAmazonMapping(id){const r=amazonMappingRows.find(x=>x.id===id);if(!r)return;amazonMappingEditingId=id;amazonMappingSelectedProduct=r.product||null;document.getElementById('amSellerSku').value=r.seller_sku||'';document.getElementById('amAsin').value=r.asin||'';document.getElementById('amProgram').value=r.fulfillment_program||'any';document.getElementById('amNotes').value=r.notes||'';document.getElementById('amProductSearch').value='';document.getElementById('amSelectedProduct').textContent=r.product?`Seleccionado: ${r.product.sku||''} · ${r.product.name||''}`:'Producto vinculado no disponible; selecciona uno nuevo.';document.querySelector('#amazonMappings button[onclick="saveAmazonMapping()"]').textContent='Guardar cambios';document.getElementById('amMappingStatus').textContent='Editando asociación existente.';}
async function saveAmazonMapping(){const status=document.getElementById('amMappingStatus');if(activeBaseKey!=='bikebeat'){if(status)status.textContent='Cambia a la base BIKEBEAT para guardar asociaciones.';return;}const sku=document.getElementById('amSellerSku')?.value.trim(),program=document.getElementById('amProgram')?.value||'any';if(!sku){if(status)status.textContent='Captura el SKU de Amazon.';return;}if(!amazonMappingSelectedProduct?.id){if(status)status.textContent='Selecciona un producto de BIKEBEAT.';return;}if(status)status.textContent='Guardando…';try{const payload={marketplace_id:'A1AM78C64UM0Y8',seller_sku:sku,asin:document.getElementById('amAsin')?.value.trim()||null,product_id:amazonMappingSelectedProduct.id,inventory_base:'BIKEBEAT',mapping_source:'manual',notes:document.getElementById('amNotes')?.value.trim()||null,fulfillment_program:program,active:true,updated_at:new Date().toISOString()};let existing=amazonMappingRows.find(r=>r.id===amazonMappingEditingId);if(!existing){const chk=await supa.from('amazon_sku_mappings').select('id').eq('marketplace_id',payload.marketplace_id).ilike('seller_sku',sku).eq('fulfillment_program',program).eq('inventory_base','BIKEBEAT').limit(1);if(chk.error)throw chk.error;if(chk.data?.length)existing={id:chk.data[0].id};}let result;if(existing)result=await supa.from('amazon_sku_mappings').update(payload).eq('id',existing.id);else result=await supa.from('amazon_sku_mappings').insert(payload);if(result.error)throw result.error;if(status)status.textContent='Asociación guardada. No se modificó inventario.';resetAmazonMappingForm();await loadAmazonMappings();}catch(e){if(status)status.textContent='No se pudo guardar: '+(e.message||e);}}
async function toggleAmazonMapping(id,active){const status=document.getElementById('amMappingStatus');try{const {error}=await supa.from('amazon_sku_mappings').update({active,updated_at:new Date().toISOString()}).eq('id',id);if(error)throw error;if(status)status.textContent=active?'Asociación activada.':'Asociación desactivada.';await loadAmazonMappings();}catch(e){if(status)status.textContent='No se pudo cambiar el estado: '+(e.message||e);}}

// V117 module is embedded at the end of index.html to preserve the current single-file deployment.

// V117 · Alertas Amazon: lectura de eventos, confirmación manual de SKU y reintento protegido.
let amazonAlertRowsCache=[], amazonAlertProductsCache=[], amazonAlertMappingContext=null, amazonAlertSelectedProduct=null, amazonAlertBusy=false;
function canTab(id){const r=profile?.role||'consulta';if(id==='dashboard')return true;if(id==='mlListings'||id==='users'||id==='amazonMappings')return r==='admin';if(id==='amazonAlerts')return ['admin','almacen','ventas','consulta'].includes(r);if(id==='suppliers')return r==='admin'||r==='almacen';if(id==='move')return ['admin','almacen','ventas'].includes(r);if(id==='returns')return r==='admin'||r==='almacen';if(id==='products'||id==='reports')return true;if(id==='cancellations')return ['admin','consulta','ventas','almacen'].includes(r);if(id==='kits'||id==='fullInbound')return r==='admin';return false;}
function tab(id){if(!canTab(id))return;['dashboard','products','move','suppliers','reports','returns','users','mlListings','cancellations','amazonMappings','amazonAlerts','kits','fullInbound'].forEach(x=>document.getElementById(x)?.classList.toggle('hidden',x!==id));if(window.dashboardTimer){clearInterval(window.dashboardTimer);window.dashboardTimer=null;}if(id==='dashboard'){dash();window.dashboardTimer=setInterval(()=>dash(),30000);}if(id==='products')loadProducts();if(id==='move'){loadParties();loadMovementPartyMenu();}if(id==='suppliers'){setPartyMode(partyMode);loadSuppliers();loadCustomers();}if(id==='returns')setReturnType(returnType);if(id==='users')loadUsers();if(id==='mlListings')loadMLListings();if(id==='cancellations')loadCancellations();if(id==='amazonMappings')loadAmazonMappings();if(id==='amazonAlerts')loadAmazonAlerts();}
function amazonAlertOrderId(ev){return ev?.payload?.Payload?.OrderChangeNotification?.AmazonOrderId||ev?.payload?.Payload?.OrderChangeNotification?.amazonOrderId||ev?.payload?.OrderChangeNotification?.AmazonOrderId||null;}
function amazonAlertSummary(ev){return ev?.payload?.Payload?.OrderChangeNotification?.Summary||ev?.payload?.OrderChangeNotification?.Summary||{};}
function amazonAlertParseNote(note){try{const i=String(note||'').indexOf('{');if(i>=0)return JSON.parse(String(note).slice(i));}catch{}return null;}
function amazonAlertReason(ev,items){const note=String(ev.processing_note||'');const parsed=amazonAlertParseNote(note);const inv=parsed?.inventory_result||parsed;const action=inv?.action,reason=inv?.reason||inv?.error||'';if(action==='insufficient_stock')return `Existencia insuficiente para SKU ${inv.seller_sku||items[0]?.seller_sku||'—'}: disponible ${inv.available??'—'}, requerido ${inv.required??'—'}.`;if(reason==='active_verified_mapping_not_found')return `No existe una asociación activa y confirmada para el SKU Amazon ${inv.seller_sku||items[0]?.seller_sku||'—'}.`;if(reason==='missing_product_quantity_or_unit_price')return 'Amazon devolvió información incompleta de producto, cantidad o precio. Se puede volver a consultar el pedido.';if(reason==='fulfillment_program_not_confirmed')return 'La modalidad logística no está confirmada. No se permitirá descontar hasta verificar que sea Easy Ship.';if(note.includes('invalid_amazon_order_id'))return 'El identificador recibido no corresponde al formato de pedido compatible con el procesador de Easy Ship.';return note||'El evento requiere revisión.';}
async function refreshAmazonAlertCount(){const value=document.getElementById('nAmazonAlerts'),label=document.getElementById('nAmazonAlertsBreakdown');if(!value||!label)return;if(activeBaseKey!=='bikebeat'){value.textContent='—';label.textContent='Disponible en BIKEBEAT';return;}try{const {data:events,error}=await supa.from('amazon_notification_events').select('id,payload').eq('event_type','ORDER_CHANGE').in('processing_status',['review','error']).order('received_at',{ascending:false}).limit(300);if(error)throw error;const eligible=(events||[]).filter(ev=>{const sm=amazonAlertSummary(ev);return String(sm.FulfillmentType||'').toUpperCase()!=='AFN';});const ids=[...new Set(eligible.map(amazonAlertOrderId).filter(x=>/^\d{3}-\d{7}-\d{7}$/.test(String(x||''))))];let items=[];if(ids.length){const q=await supa.from('amazon_order_items').select('amazon_order_id,inventory_action_status').in('amazon_order_id',ids);if(q.error)throw q.error;items=q.data||[];}const byOrder=new Map();for(const it of items){const a=byOrder.get(it.amazon_order_id)||[];a.push(it);byOrder.set(it.amazon_order_id,a);}const pending=new Set();for(const ev of eligible){const id=amazonAlertOrderId(ev);const its=id?(byOrder.get(id)||[]):[];const done=its.length>0&&its.every(x=>['recorded','reversed','not_applicable'].includes(x.inventory_action_status));if(!done)pending.add(id||ev.id);}value.textContent=String(pending.size);label.textContent=pending.size?'Requieren atención · Abrir alertas':'Sin pedidos pendientes';}catch(e){console.warn('AMAZON_ALERT_COUNT',e);value.textContent='—';label.textContent='No se pudo consultar';}}
async function loadAmazonAlerts(){const status=document.getElementById('amazonAlertStatus'),out=document.getElementById('amazonAlertRows'),metrics=document.getElementById('amazonAlertMetrics');if(!status||!out)return;if(activeBaseKey!=='bikebeat'){status.textContent='Cambia a la base BIKEBEAT para consultar alertas Amazon.';out.innerHTML='';if(metrics)metrics.innerHTML='';return;}status.textContent='Consultando eventos Amazon…';out.innerHTML='';try{const {data:events,error}=await supa.from('amazon_notification_events').select('id,event_type,processing_status,processing_note,received_at,payload').eq('event_type','ORDER_CHANGE').in('processing_status',['review','error']).order('received_at',{ascending:false}).limit(300);if(error)throw error;const validIds=[...new Set((events||[]).map(amazonAlertOrderId).filter(x=>/^\d{3}-\d{7}-\d{7}$/.test(String(x||''))))];let orders=[],items=[];if(validIds.length){const a=await supa.from('amazon_orders').select('amazon_order_id,order_status,fulfillment_program,fulfilled_by,purchase_date,updated_at').in('amazon_order_id',validIds);if(a.error)throw a.error;orders=a.data||[];const b=await supa.from('amazon_order_items').select('amazon_order_id,amazon_order_item_id,seller_sku,asin,product_id,product_description,quantity_ordered,unit_price,inventory_action_status').in('amazon_order_id',validIds);if(b.error)throw b.error;items=b.data||[];}const orderMap=new Map(orders.map(o=>[o.amazon_order_id,o]));const itemMap=new Map();for(const it of items){const a=itemMap.get(it.amazon_order_id)||[];a.push(it);itemMap.set(it.amazon_order_id,a);}amazonAlertRowsCache=(events||[]).map(ev=>{const id=amazonAlertOrderId(ev),o=id?orderMap.get(id):null,its=id?(itemMap.get(id)||[]):[],sum=amazonAlertSummary(ev);const afn=String(sum.FulfillmentType||'').toUpperCase()==='AFN'||String(o?.fulfilled_by||'').toUpperCase()==='AMAZON';const allRecorded=its.length>0&&its.every(x=>['recorded','reversed','not_applicable'].includes(x.inventory_action_status));return {...ev,order_id:id,order:o,items:its,summary:sum,afn,allRecorded,reason:amazonAlertReason(ev,its)};}).filter(x=>!x.afn&&!x.allRecorded);const pending=amazonAlertRowsCache.length,review=amazonAlertRowsCache.filter(x=>x.processing_status==='review').length,errors=amazonAlertRowsCache.filter(x=>x.processing_status==='error').length;metrics.innerHTML=[['Pedidos por revisar',pending],['Requieren revisión',review],['Errores técnicos',errors]].map(([k,v])=>`<div class="card" style="margin:0;padding:10px"><div class="muted">${k}</div><div class="metric" style="font-size:22px">${v}</div></div>`).join('');renderAmazonAlerts();status.textContent=`Consulta terminada. ${pending} pedido(s) requieren atención. Los pedidos FBA/AFN y los ya procesados no aparecen como pendientes de descuento.`;}catch(e){console.error('AMAZON_ALERTS_LOAD',e);status.textContent='No se pudieron consultar las alertas: '+(e?.message||String(e));out.innerHTML='<p class="muted">Verifica la conexión y los permisos de lectura de eventos Amazon.</p>';}}
function renderAmazonAlerts(){const out=document.getElementById('amazonAlertRows');if(!out)return;const canEdit=['admin','almacen'].includes(profile?.role);if(!amazonAlertRowsCache.length){out.innerHTML='<div class="card"><b>Sin pedidos pendientes de revisión.</b><p class="muted">Cuando Amazon notifique una orden que no pueda procesarse, aparecerá aquí.</p></div>';return;}out.innerHTML=amazonAlertRowsCache.map(ev=>{const order=ev.order||{},id=ev.order_id||'',isValid=/^\d{3}-\d{7}-\d{7}$/.test(id),program=order.fulfillment_program||'unknown',easy=program==='easy_ship',merchant=String(order.fulfilled_by||'').toUpperCase()==='MERCHANT',canRetry=isValid&&(easy||(program==='unknown'&&merchant))&&String(order.order_status||'').toUpperCase()==='UNSHIPPED';const itemRows=ev.items.length?ev.items.map(it=>{const needsMap=easy&&!!it.seller_sku&&(!it.product_id||ev.processing_note?.includes('active_verified_mapping_not_found'));return `<div class="card" style="margin:7px 0;padding:10px"><b>SKU Amazon: ${escapeMLHtml(it.seller_sku||'Sin SKU')}</b><div class="muted">${escapeMLHtml(it.product_description||'')} · ASIN: ${escapeMLHtml(it.asin||'—')}</div><div>Cantidad: <b>${Number(it.quantity_ordered||0)}</b> · Estado: ${escapeMLHtml(it.inventory_action_status||'—')}</div>${needsMap&&canEdit?`<button type="button" class="ghost" style="margin-top:7px" onclick="openAmazonAlertMapping('${escapeMLHtml(ev.id)}','${escapeMLHtml(it.seller_sku)}','${escapeMLHtml(it.asin||'')}')">Confirmar SKU BIKEBEAT</button>`:''}</div>`}).join(''):'<div class="muted">No se encontró el detalle de partidas en la base. Usa reconsulta si el pedido es compatible.</div>';const safeId=escapeMLHtml(id||'Pedido sin ID');const retry=canRetry&&canEdit?`<button type="button" onclick="retryAmazonAlert('${escapeMLHtml(ev.id)}')">Reintentar descuento</button>`:'';const blocked=!canRetry?`<p class="muted">Reintento bloqueado: ${!isValid?'ID no compatible':(!easy&&!merchant?'modalidad no confirmada o no es envío por vendedor':String(order.order_status||'').toUpperCase()!=='UNSHIPPED'?'el pedido no está en estado Unshipped':'solo Easy Ship puede descontar en este flujo')}.</p>`:'';return `<article class="card" style="margin:10px 0;padding:12px;border:1px solid var(--line)"><div class="row" style="justify-content:space-between;align-items:flex-start;gap:8px"><div><b>Pedido ${safeId}</b><div class="muted">${escapeMLHtml(ev.received_at?new Date(ev.received_at).toLocaleString('es-MX'):'Fecha no disponible')} · ${escapeMLHtml(order.order_status||'Estado no consultado')} · ${escapeMLHtml(program==='easy_ship'?'Easy Ship':program==='seller_flex'?'Seller Flex':'Modalidad no confirmada')}</div></div><span class="ml-status-pill">${ev.processing_status==='error'?'Error técnico':'Requiere revisión'}</span></div><p style="margin:8px 0"><b>Motivo:</b> ${escapeMLHtml(ev.reason)}</p>${itemRows}${blocked}${canRetry&&canEdit?`<div class="row" style="margin-top:8px">${retry}</div>`:''}${!canEdit?'<p class="muted">Perfil de consulta: puedes revisar, pero no corregir asociaciones ni reintentar.</p>':''}</article>`}).join('');}
function openAmazonAlertMapping(eventId,sku,asin){if(!['admin','almacen'].includes(profile?.role))return;const ev=amazonAlertRowsCache.find(x=>x.id===eventId);if(!ev||ev.order?.fulfillment_program!=='easy_ship')return;amazonAlertMappingContext={eventId,orderId:ev.order_id,sku,asin};amazonAlertSelectedProduct=null;document.getElementById('amazonAlertMappingInfo').textContent=`Pedido ${ev.order_id} · SKU Amazon ${sku}. Confirma el producto BIKEBEAT correspondiente. Esta asociación será exclusiva de Easy Ship.`;document.getElementById('amazonAlertProductSearch').value='';document.getElementById('amazonAlertProductMatches').innerHTML='';document.getElementById('amazonAlertSelectedProduct').textContent='Ningún producto seleccionado.';document.getElementById('amazonAlertMappingStatus').textContent='';document.getElementById('amazonAlertMappingBox').classList.remove('hidden');}
function closeAmazonAlertMapping(){document.getElementById('amazonAlertMappingBox')?.classList.add('hidden');amazonAlertMappingContext=null;amazonAlertSelectedProduct=null;}
async function searchAmazonAlertProducts(){const q=document.getElementById('amazonAlertProductSearch')?.value.trim()||'',out=document.getElementById('amazonAlertProductMatches');if(q.length<2){out.innerHTML='<span class="muted">Escribe al menos 2 caracteres.</span>';return;}try{const clean=q.replace(/[%_,]/g,'');const {data,error}=await supa.from('products').select('id,sku,name,stock,active').eq('active',true).or(`sku.ilike.%${clean}%,name.ilike.%${clean}%`).order('name').limit(25);if(error)throw error;amazonAlertProductsCache=data||[];out.innerHTML=amazonAlertProductsCache.map(p=>`<button type="button" class="ghost" style="display:block;width:100%;text-align:left;margin:4px 0" onclick="selectAmazonAlertProduct('${p.id}')">${escapeMLHtml(p.sku||'Sin SKU')} · ${escapeMLHtml(p.name||'')} · Stock ${Number(p.stock||0)}</button>`).join('')||'<span class="muted">No se encontraron productos activos.</span>';}catch(e){out.textContent='No se pudieron buscar productos: '+(e?.message||String(e));}}
function selectAmazonAlertProduct(id){amazonAlertSelectedProduct=amazonAlertProductsCache.find(p=>p.id===id)||null;const el=document.getElementById('amazonAlertSelectedProduct');if(el)el.textContent=amazonAlertSelectedProduct?`Seleccionado: ${amazonAlertSelectedProduct.sku||'Sin SKU'} · ${amazonAlertSelectedProduct.name} · Existencia ${Number(amazonAlertSelectedProduct.stock||0)}`:'Ningún producto seleccionado.';}
async function saveAmazonAlertMappingAndRetry(){const btn=document.getElementById('amazonAlertSaveRetryBtn'),msg=document.getElementById('amazonAlertMappingStatus'),ctx=amazonAlertMappingContext,p=amazonAlertSelectedProduct;if(!ctx||!p){msg.textContent='Selecciona un producto BIKEBEAT antes de continuar.';return;}if(!confirm(`Confirmas que el SKU Amazon ${ctx.sku} corresponde a ${p.sku} · ${p.name}? Después se volverá a consultar el pedido ${ctx.orderId} y, si es Easy Ship y hay existencia suficiente, se intentará registrar la salida.`))return;btn.disabled=true;msg.textContent='Validando asociación…';try{const {data:existing,error:findError}=await supa.from('amazon_sku_mappings').select('id,product_id,fulfillment_program,active').eq('marketplace_id','A1AM78C64UM0Y8').ilike('seller_sku',ctx.sku).eq('inventory_base','BIKEBEAT').in('fulfillment_program',['easy_ship','any']);if(findError)throw findError;const conflictingAny=(existing||[]).find(x=>x.active&&x.fulfillment_program==='any'&&x.product_id!==p.id);if(conflictingAny)throw new Error('Existe una asociación General activa para otro producto. Primero desactívala o corrígela en Asociaciones Amazon para evitar una coincidencia ambigua.');const exact=(existing||[]).find(x=>x.fulfillment_program==='easy_ship');const payload={marketplace_id:'A1AM78C64UM0Y8',seller_sku:ctx.sku,asin:ctx.asin||null,product_id:p.id,inventory_base:'BIKEBEAT',mapping_source:'manual',notes:'Confirmado desde Alertas de pedidos Amazon',fulfillment_program:'easy_ship',active:true,updated_at:new Date().toISOString()};let save;if(exact)save=await supa.from('amazon_sku_mappings').update(payload).eq('id',exact.id);else save=await supa.from('amazon_sku_mappings').insert(payload);if(save.error)throw save.error;msg.textContent='Asociación guardada. Reintentando con Amazon…';closeAmazonAlertMapping();await retryAmazonAlert(ctx.eventId,true);}catch(e){msg.textContent='No se pudo completar: '+(e?.message||String(e));}finally{btn.disabled=false;}}
async function retryAmazonAlert(eventId,confirmedMapping=false){if(!['admin','almacen'].includes(profile?.role)||activeBaseKey!=='bikebeat')return;const ev=amazonAlertRowsCache.find(x=>x.id===eventId);if(!ev||!ev.order_id||!/^\d{3}-\d{7}-\d{7}$/.test(ev.order_id)){alert('Este identificador no puede procesarse con el flujo de pedidos Easy Ship.');return;}if(!confirmedMapping&&!confirm(`Se volverá a consultar el pedido ${ev.order_id} directamente con Amazon. Si está confirmado como Easy Ship y las existencias son suficientes, se registrará la salida. ¿Deseas continuar?`))return;if(amazonAlertBusy)return;amazonAlertBusy=true;const status=document.getElementById('amazonAlertStatus');status.textContent=`Reintentando pedido ${ev.order_id}…`;try{const {data,error}=await supa.functions.invoke('amazon-order-review-retry',{body:{order_id:ev.order_id}});if(error)throw error;const result=data?.inventory_result||{};if(!data?.ok)throw new Error(data?.error||result?.reason||'Amazon no confirmó el procesamiento.');if(['deducted','already_recorded'].includes(result.action)){status.textContent=`Pedido ${ev.order_id}: ${result.action==='deducted'?'descuento registrado correctamente':'la salida ya estaba registrada; no se duplicó'}.`;alert(status.textContent);}else if(result.action==='insufficient_stock'){status.textContent=`Pedido ${ev.order_id}: sigue pendiente por existencia insuficiente. No se descontó inventario.`;alert(status.textContent);}else{status.textContent=`Pedido ${ev.order_id}: sigue en revisión (${result.reason||result.action||'sin resultado'}). No se realizó descuento.`;alert(status.textContent);}await loadAmazonAlerts();}catch(e){console.error('AMAZON_ALERT_RETRY',e);status.textContent='No se pudo reintentar: '+(e?.message||String(e));alert(status.textContent);}finally{amazonAlertBusy=false;}}
