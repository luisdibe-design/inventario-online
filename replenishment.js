(function(){
  const PANEL_ID='replenishmentPanel';
  let rowsCache=[];
  const $=id=>document.getElementById(id);
  const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const dateISO=d=>d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');
  async function allRows(query){
    const out=[];let start=0;
    while(true){const {data,error}=await query.range(start,start+999);if(error)throw error;const batch=data||[];out.push(...batch);if(batch.length<1000)break;start+=1000;}
    return out;
  }
  async function readReservations(client,baseKey,products){
    const skus=[...new Set(products.map(p=>String(p.sku||'').trim()).filter(Boolean))], map=new Map();
    for(let i=0;i<skus.length;i+=500){
      const {data,error}=await client.rpc('get_active_inventory_reservations',{p_base_key:baseKey,p_skus:skus.slice(i,i+500)});
      if(error)throw new Error('No se pudieron consultar las reservas de '+baseKey.toUpperCase()+': '+error.message);
      for(const r of(data||[])){const k=String(r.sku||'').trim().toUpperCase();map.set(k,(map.get(k)||0)+Number(r.quantity||0));}
    }
    return map;
  }
  async function loadBase(client,baseKey,reservationClient=client){
    const products=await allRows(client.from('products').select('id,sku,name,stock,active,description').eq('active',true).order('name',{ascending:true}));
    // Las reservas de ambas bases se centralizan en BIKEBEAT; ODKL no expone esta RPC.
    const reservations=await readReservations(reservationClient,baseKey,products);
    const {data:recipes,error:recipeError}=await client.from('kit_recipes').select('kit_product_id').eq('base_key',baseKey).eq('active',true);
    if(recipeError)throw new Error('No se pudieron consultar los kits de '+baseKey.toUpperCase()+': '+recipeError.message);
    const kitIds=new Set((recipes||[]).map(r=>String(r.kit_product_id)));
    return {products,reservations,kitIds};
  }
  async function loadSales(client){
    const today=new Date();today.setHours(0,0,0,0);
    const start=new Date(today);start.setDate(start.getDate()-27);
    const end=new Date(today);end.setDate(end.getDate()+1);
    const moves=await allRows(client.from('movements').select('product_id,quantity,movement_date,notes,reference,channel,order_ref').eq('type','salida').gte('movement_date',dateISO(start)+'T00:00:00').lt('movement_date',dateISO(end)+'T00:00:00').order('movement_date',{ascending:true}));
    const sales=new Map();
    for(const m of moves){
      const note=String(m.notes||'').toLowerCase(),channel=String(m.channel||'').toLowerCase();
      if(note.includes('transferencia de inventario')||note.includes('reversión')||note.includes('reversion')||channel.includes('transferencia'))continue;
      const id=String(m.product_id||'');if(!id)continue;
      const q=Math.max(0,Number(m.quantity||0));if(!q)continue;
      let a=sales.get(id);if(!a){a={total28:0,total14:0,last7:0,previous7:0,previous21:0};sales.set(id,a);}
      a.total28+=q;
      const d=new Date(m.movement_date);if(!Number.isNaN(d.getTime())){const days=(today-d)/(86400000);if(days>=0&&days<7)a.last7+=q;else if(days>=7&&days<14)a.previous7+=q;if(days>=7&&days<28)a.previous21+=q;if(days>=0&&days<14)a.total14+=q;}
    }
    return sales;
  }
  function statusFor(r){
    if(r.isKit)return ['Kit virtual','kit'];
    if(r.available<=0&&r.sales28>0)return ['Agotado','red'];
    if(r.suggested28>0)return ['Reponer','yellow'];
    if(r.sales28===0)return ['Sin ventas','gray'];
    return ['Cubierto','green'];
  }
  let activeFilter='all';
  function setReplenishmentFilter(value){
    activeFilter=value||'all';
    const select=$('replenishmentFilter');
    if(select)select.value=activeFilter;
    render();
  }
  function render(){
    const host=$('replenishmentResults');if(!host)return;
    const select=$('replenishmentFilter');
    const filter=activeFilter,search=($('replenishmentSearch')?.value||'').trim().toLowerCase();
    if(select&&select.value!==filter)select.value=filter;
    let rows=rowsCache.filter(r=>(filter==='all'||(filter==='reorder'&&r.suggested28>0)||(filter==='rising'&&r.rising)||(filter==='zero'&&r.available<=0&&r.sales28>0))&&(!search||[r.sku,r.name].some(x=>String(x||'').toLowerCase().includes(search))));
    rows.sort((a,b)=>b.suggested28-a.suggested28||b.sales28-a.sales28||a.name.localeCompare(b.name,'es'));
    const count=rowsCache.filter(r=>r.suggested28>0).length,rising=rowsCache.filter(r=>r.rising).length,zero=rowsCache.filter(r=>r.available<=0&&r.sales28>0).length;
    const metrics=[['reorder','Reponer',count],['rising','Demanda creciente',rising],['zero','Agotados con venta',zero],['all','Analizados',rowsCache.length]];
    $('replenishmentMetrics').innerHTML=metrics.map(x=>'<button type="button" data-replenishment-card="'+x[0]+'" aria-pressed="'+(filter===x[0]?'true':'false')+'" class="card" style="margin:0;padding:10px;text-align:left;cursor:pointer;border:1px solid '+(filter===x[0]?'var(--accent,#4b8)':'var(--line)')+';background:'+(filter===x[0]?'var(--panel2)':'var(--panel)')+'"><div class="muted">'+x[1]+'</div><div style="font-size:23px;font-weight:800">'+x[2]+'</div></button>').join('');
    $('replenishmentMetrics').querySelectorAll('[data-replenishment-card]').forEach(el=>el.addEventListener('click',()=>setReplenishmentFilter(el.getAttribute('data-replenishment-card'))));
    if(!rows.length){host.innerHTML='<div class="status">No hay productos para este filtro.</div>';return;}
    host.innerHTML='<div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse;min-width:850px"><thead><tr><th style="text-align:left;padding:9px">SKU</th><th style="text-align:left;padding:9px">Producto</th><th style="text-align:right;padding:9px">Stock BIKEBEAT</th><th style="text-align:right;padding:9px">Stock ODKL</th><th style="text-align:right;padding:9px">Reservas</th><th style="text-align:right;padding:9px">Disponible*</th><th style="text-align:right;padding:9px">Ventas 14 días</th><th style="text-align:right;padding:9px">Reposición 14 días</th><th style="text-align:right;padding:9px">Ventas 28 días</th><th style="text-align:right;padding:9px">Reposición 28 días</th><th style="text-align:left;padding:9px">Estado</th></tr></thead><tbody>'+rows.map(r=>{const st=statusFor(r);return '<tr style="border-top:1px solid var(--line)"><td style="padding:9px;white-space:nowrap">'+esc(r.sku)+'</td><td style="padding:9px">'+esc(r.name)+(r.rising?' <span style="color:#f4c15d;font-size:11px;font-weight:700">↑ CRECIENTE</span>':'')+'</td><td style="padding:9px;text-align:right">'+r.stockBB+'</td><td style="padding:9px;text-align:right">'+r.stockOD+'</td><td style="padding:9px;text-align:right">'+r.reserved+'</td><td style="padding:9px;text-align:right;font-weight:700">'+(r.isKit?'—':r.available)+'</td><td style="padding:9px;text-align:right">'+r.sales14+'</td><td style="padding:9px;text-align:right;font-weight:700">'+(r.isKit?'—':r.suggested14)+'</td><td style="padding:9px;text-align:right">'+r.sales28+'</td><td style="padding:9px;text-align:right;font-weight:800">'+(r.isKit?'—':r.suggested28)+'</td><td style="padding:9px"><span style="display:inline-block;padding:4px 8px;border-radius:7px;background:'+(st[1]==='red'?'#7f2631':st[1]==='yellow'?'#6b5121':st[1]==='green'?'#174d36':st[1]==='kit'?'#343b52':'#303640')+';color:#fff;font-size:11px;font-weight:700">'+st[0]+'</span></td></tr>';}).join('')+'</tbody></table></div><p class="muted" style="font-size:11px;margin-top:8px">* Disponible = stock físico BIKEBEAT + ODKL − reservas activas de ambas bases − 1 pieza de seguridad. Los kits virtuales se muestran sin sugerencia automática para evitar duplicar componentes.</p>';
  }
  async function analyze(){
    const btn=$('replenishmentRun'),msg=$('replenishmentStatus');if(!btn||btn.disabled)return;
    btn.disabled=true;btn.textContent='Analizando…';msg.textContent='Consultando existencias, reservas y salidas registradas…';$('replenishmentResults').innerHTML='';
    try{
      if(typeof dbClients==='undefined'||!dbClients.bikebeat||!dbClients.odkl)throw new Error('No están disponibles las conexiones a BIKEBEAT y ODKL.');
      if(typeof ensureOtherBaseSession==='function'){const ok=await ensureOtherBaseSession();if(!ok)throw new Error('No se pudo abrir la sesión de la otra base. Cambia a esa base e inicia sesión para habilitar la consulta combinada.');}
      const [bb,od,sales]=await Promise.all([loadBase(dbClients.bikebeat,'bikebeat',dbClients.bikebeat),loadBase(dbClients.odkl,'odkl',dbClients.bikebeat),loadSales(dbClients.bikebeat)]);
      const odBySku=new Map();for(const p of od.products){const k=String(p.sku||'').trim().toUpperCase();if(k)odBySku.set(k,p);}
      const odRes=od.reservations,bbRes=bb.reservations;
      rowsCache=bb.products.filter(p=>String(p.sku||'').trim()).map(p=>{
        const sku=String(p.sku).trim(),key=sku.toUpperCase(),other=odBySku.get(key),stockBB=Number(p.stock||0),stockOD=Number(other?.stock||0),reservedBB=bbRes.get(key)||0,reservedOD=odRes.get(key)||0,reserved=reservedBB+reservedOD;
        const available=Math.max(0,stockBB+stockOD-reserved-1),s=sales.get(String(p.id))||{total28:0,total14:0,last7:0,previous7:0,previous21:0},sales14=Math.round(s.total14*100)/100,sales28=Math.round(s.total28*100)/100;
        const prevDaily=s.previous21/21,recentDaily=s.last7/7,avg28Daily=s.total28/28,rising=s.previous21>0&&recentDaily>prevDaily*1.25&&s.last7>=3;
        // Proyección conservadora: un pico de 7 días no puede elevar el ritmo de 28 días más de 50%.
        const daily=rising?Math.min(recentDaily,avg28Daily*1.5):avg28Daily,target14=Math.ceil(daily*14),target28=Math.ceil(daily*28),suggested14=Math.max(0,target14-available),suggested28=Math.max(0,target28-available);
        const isKit=bb.kitIds.has(String(p.id))||!!(other&&od.kitIds.has(String(other.id)))||(typeof kitComponentConfig==='function'&&!!kitComponentConfig(p));
        return {sku,name:p.name||'',stockBB,stockOD,reserved,sales14,sales28,last7:s.last7,rising,avg28Daily,recentDaily,forecastDaily:daily,available,target14,target28,suggested14,suggested28,isKit,active:p.active!==false};
      }).filter(r=>!r.isKit&&r.active);
      render();msg.textContent='Análisis actualizado: '+rowsCache.length+' productos activos no-kit de BIKEBEAT. Se excluyen kits virtuales e inactivos. Datos de existencias y reservas de ambas bases; demanda calculada con salidas BIKEBEAT de los últimos 14 y 28 días.';
    }catch(e){msg.textContent='No se pudo completar el análisis: '+(e?.message||String(e));}
    finally{btn.disabled=false;btn.textContent='Actualizar análisis';}
  }
  function exportExcel(){
    if(!rowsCache.length){alert('Primero ejecuta el análisis.');return;}
    const data=rowsCache.map(r=>({SKU:r.sku,Producto:r.name,'Stock BIKEBEAT':r.stockBB,'Stock ODKL':r.stockOD,Reservas:r.reserved,'Disponible neto':r.isKit?'Revisar kit':r.available,'Ventas últimos 14 días':r.sales14,'Reposición sugerida 14 días':r.isKit?'Revisar kit':r.suggested14,'Ventas últimos 28 días':r.sales28,'Reposición sugerida 28 días':r.isKit?'Revisar kit':r.suggested28,'Ventas últimos 7 días':r.last7,'Demanda creciente':r.rising?'Sí':'No','Promedio diario 28d':Number(r.avg28Daily||0).toFixed(2),'Promedio diario 7d':Number(r.recentDaily||0).toFixed(2),'Ritmo proyectado diario':Number(r.forecastDaily||0).toFixed(2),Estado:statusFor(r)[0]}));
    const ws=XLSX.utils.json_to_sheet(data),wb=XLSX.utils.book_new();XLSX.utils.book_append_sheet(wb,ws,'Reposición');XLSX.writeFile(wb,'analisis_reposicion_'+(typeof localDate==='function'?localDate():dateISO(new Date()))+'.xlsx');
  }
  // Delegación para filtros dinámicos del panel: funciona aunque se actualice su contenido.
  if(!window.__replenishmentFiltersDelegated){
    window.__replenishmentFiltersDelegated=true;
    document.addEventListener('input',event=>{
      if(event.target?.matches?.('[data-replenishment-search]'))render();
    });
    document.addEventListener('change',event=>{
      if(event.target?.matches?.('[data-replenishment-filter]'))render();
    });
  }
  const searchInput=$('replenishmentSearch'),filterSelect=$('replenishmentFilter');
  if(filterSelect)filterSelect.addEventListener('change',()=>setReplenishmentFilter(filterSelect.value));

  if(searchInput) searchInput.addEventListener('input',render);
  if(filterSelect) filterSelect.addEventListener('change',render);
  window.runReplenishmentAnalysis=analyze;
  window.filterReplenishment=render;
  window.exportReplenishmentExcel=exportExcel;
})();