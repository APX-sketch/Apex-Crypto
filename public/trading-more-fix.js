/* Apex Trading — قائمة «المزيد»: كل زر يفتح وظيفته الحقيقية بدل «قريباً» (more-5) */
(function(){
'use strict';
var doc=document, W=window;

function byId(x){ return doc.getElementById(x); }
function esc(s){ return String(s==null?'':s).replace(/[&<>"']/g,function(c){ return ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]; }); }
function toast(msg){
  if(typeof W.toast==='function'){ try{ W.toast(msg); return; }catch(_){} }
  var t=byId('toast'); if(!t) return;
  t.textContent=msg; t.classList.add('on');
  clearTimeout(t._apxMoreT); t._apxMoreT=setTimeout(function(){ t.classList.remove('on'); },2200);
}
function closeAll(){
  var on=doc.querySelectorAll('.bsheet.on');
  for(var i=0;i<on.length;i++) on[i].classList.remove('on');
  var m=byId('sheetMask'); if(m) m.classList.remove('on');
}
function openSheetEl(el){
  if(!el) return;
  closeAll();
  var m=byId('sheetMask'); if(m) m.classList.add('on');
  requestAnimationFrame(function(){ el.classList.add('on'); });
}
/* شيتات حسابية: تُحترم بوابة الضيف الموجودة في الصفحة (ApexGuest.allow) */
function guestOK(){
  try{
    if(W.ApexGuest && typeof W.ApexGuest.allow==='function' && !W.ApexGuest.allow()) return false;
  }catch(_){}
  return true;
}
function token(){
  try{ if(W.TOK) return W.TOK; }catch(_){}
  try{
    var s=JSON.parse(localStorage.getItem('skygo_session')||'{}')||{};
    return s.token || localStorage.getItem('apex_token') || '';
  }catch(_){ return ''; }
}
function getJSON(url,withAuth){
  var h={Accept:'application/json'};
  if(withAuth){ var tk=token(); if(tk) h.Authorization='Bearer '+tk; }
  return fetch(url,{headers:h,cache:'no-store'}).then(function(r){
    if(!r.ok) throw new Error('http_'+r.status);
    return r.json();
  });
}

/* ===== تنسيق موحّد لشيتات «المزيد» الجديدة ===== */
function ensureCss(){
  if(byId('apxMoreCss')) return;
  var st=doc.createElement('style'); st.id='apxMoreCss';
  st.textContent=[
    '.apx-m-sub{color:var(--mut);font-size:12px;font-weight:600;padding:2px 2px 10px}',
    '.apx-m-head{font-size:12px;font-weight:800;color:var(--mut);padding:12px 2px 6px}',
    '.apx-m-row{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:11px 12px;border:1px solid var(--line);border-radius:12px;background:var(--card2);margin-bottom:6px}',
    '.apx-m-k{min-width:0}',
    '.apx-m-k b{display:block;font-size:13px;font-weight:800;color:var(--txt)}',
    '.apx-m-k small{display:block;color:var(--mut);font-size:11px;font-weight:600;margin-top:2px;line-height:1.5}',
    '.apx-m-v{font-size:13px;font-weight:800;color:var(--txt);white-space:nowrap}',
    '.apx-m-load,.apx-m-err,.apx-m-note{color:var(--mut);font-size:12px;font-weight:600;padding:8px 4px;line-height:1.7}',
    '.apx-m-btn{display:block;width:100%;padding:11px;border:1px solid var(--line);border-radius:12px;background:var(--card2);color:var(--txt);font-size:13px;font-weight:800;cursor:pointer}',
    '.apxhm-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px}',
    '.apxhm-t{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;min-height:54px;border:1px solid rgba(255,255,255,.06);border-radius:10px;background:transparent;color:#fff;cursor:pointer;padding:5px 2px;font-family:inherit}',
    '.apxhm-t:active{transform:scale(.97)}',
    '.apxhm-t b{font-size:12px;font-weight:800;line-height:1}',
    '.apxhm-t i{font-style:normal;font-size:11px;font-weight:800;opacity:.95;direction:ltr}'
  ].join('');
  (doc.head||doc.documentElement).appendChild(st);
}
function ensureSheet(key,title,sub){
  ensureCss();
  var sid='apxMore_'+key+'Sheet', el=byId(sid);
  if(!el){
    el=doc.createElement('div');
    el.className='bsheet apx-more-sheet'; el.id=sid;
    el.innerHTML='<div class="bs-h"><b>'+esc(title)+'</b><button type="button" class="bs-x" data-apx-mx="1" aria-label="إغلاق">✕</button></div>'+
      '<div class="bs-body">'+(sub?('<div class="apx-m-sub">'+esc(sub)+'</div>'):'')+'<div id="'+sid+'_body"></div></div>';
    (doc.body||doc.documentElement).appendChild(el);
  }
  return el;
}
function rowsHtml(rows){
  return rows.map(function(r){
    return '<div class="apx-m-row"><div class="apx-m-k"><b>'+esc(r.k)+'</b>'+(r.s?('<small>'+esc(r.s)+'</small>'):'')+'</div><div class="apx-m-v">'+esc(r.v)+'</div></div>';
  }).join('');
}
function tight(v){
  var n=Number(v); if(!isFinite(n)) return String(v==null?'—':v);
  return String(Number(n.toFixed(10)));
}

/* ===== أساسي: الطلبات المفتوحة / الأرصدة / السجل ===== */
function openOrdersSheet(){
  if(!guestOK()) return;
  var el=byId('ordSheet'); if(!el) return;
  openSheetEl(el);
  try{ if(W.TOK && typeof W.loadServerOrders==='function') W.loadServerOrders(); }catch(_){}
  try{ if(typeof W.renderOrd==='function') W.renderOrd(); }catch(_){}
}
function openBalancesSheet(){
  if(!guestOK()) return;
  var el=byId('balSheet'); if(!el) return;
  openSheetEl(el);
  try{
    if(W.TOK && typeof W.pullWallet==='function'){
      W.pullWallet().then(function(){ try{ if(typeof W.renderBal==='function') W.renderBal(); }catch(_){} }).catch(function(){});
    }
  }catch(_){}
  try{ if(typeof W.renderBal==='function') W.renderBal(); }catch(_){}
}
function openHistorySheet(){
  if(!guestOK()) return;
  if(typeof W.openHist==='function'){ try{ W.openHist(); return; }catch(_){} }
  var el=byId('histSheet'); if(!el) return;
  openSheetEl(el);
  try{ if(typeof W.renderHist==='function') W.renderHist(); }catch(_){}
}

/* ===== تحليل التداول ===== */
function openAnalysis(){
  if(typeof W.openAiChat==='function'){ try{ W.openAiChat(); return; }catch(_){} }
  var b=doc.querySelector('.aibadge');
  if(b){ try{ b.click(); return; }catch(_){} }
  toast('تحليل التداول غير متاح الآن');
}

/* ===== التفضيلات / إعلان / مركز المساعدة ===== */
function openPrefs(){ location.href='settings.html'; }
function openNotify(){ location.href='notifications.html'; }
function openHelp(){ location.href='guide.html'; }

/* ===== التداول التجريبي ===== */
function toggleDemoMode(){
  if(typeof W.toggleDemo==='function'){ try{ W.toggleDemo(!W.DEMO); return; }catch(_){} }
  var c=byId('demoChk');
  if(c){ try{ c.click(); return; }catch(_){} }
  toast('التداول التجريبي غير متاح الآن');
}

/* ===== المفضلة: إضافة/إزالة الزوج الحالي ===== */
function currentSym(){
  try{ var s=new URLSearchParams(location.search).get('symbol'); if(s) return s.toUpperCase(); }catch(_){}
  try{ if(typeof cur!=='undefined' && cur && cur.s) return String(cur.s).toUpperCase(); }catch(_){}
  var p=byId('pairName');
  if(p){ var t=(p.textContent||'').replace(/[^A-Za-z0-9]/g,'').toUpperCase(); if(t) return t; }
  return '';
}
function toggleFav(){
  var sym=currentSym();
  if(!sym){ toast('رمز الأصل غير معروف'); return; }
  var F=W.ApexFavorites;
  if(F && typeof F.toggle==='function'){
    var on=false;
    try{ on = typeof F.has==='function' ? !!F.has(sym) : (typeof F.list==='function' ? F.list().indexOf(sym)>=0 : false); }catch(_){}
    try{ F.toggle(sym); }catch(_){ toast('تعذّر تحديث المفضلة'); return; }
    toast(on ? 'أُزيل '+sym+' من المفضلة' : 'أُضيف '+sym+' إلى المفضلة');
    return;
  }
  location.href='markets.html?cat=fav';
}

/* ===== الخريطة الحرارية ===== */
function tileHtml(t){
  var m=Math.min(1,Math.abs(t.pct)/8), a=0.12+0.6*m;
  var bg=t.pct>0 ? ('rgba(14,203,129,'+a.toFixed(2)+')') : (t.pct<0 ? ('rgba(246,70,93,'+a.toFixed(2)+')') : 'rgba(132,142,156,.28)');
  var sign=t.pct>0?'+':'';
  return '<button type="button" class="apxhm-t" data-apx-sym="'+esc(t.sym)+'" style="background:'+bg+'"><b>'+esc(t.base)+'</b><i>'+sign+t.pct.toFixed(2)+'%</i></button>';
}
var STABLE=['USDC','USDT','FDUSD','TUSD','BUSD','DAI','USD1','USDX','USDE','USDP','USDD','EUR','EURI','XUSD','RLUSD','SUSD','USDY'];
function loadHeat(){
  var body=byId('apxMore_heatSheet_body'); if(!body) return;
  if(!body.getAttribute('data-loaded')) body.innerHTML='<div class="apx-m-load">جارٍ جلب أسعار السوق…</div>';
  getJSON('/api/catalog/markets?compact=1',false).then(function(raw){
    var arr=Array.isArray(raw)?raw:(raw&&Array.isArray(raw.data)?raw.data:[]);
    var list=[];
    for(var i=0;i<arr.length;i++){
      var d=arr[i]||{};
      if(String(d.quoteAsset||'').toUpperCase()!=='USDT') continue;
      var base=String(d.baseAsset||'').toUpperCase();
      if(STABLE.indexOf(base)>=0) continue;
      var p=Number(d.lastPrice), pct=Number(d.priceChangePercent), vol=Number(d.quoteVolume);
      if(!(p>0)||!isFinite(pct)) continue;
      list.push({sym:String(d.symbol||''),base:base,pct:pct,vol:isFinite(vol)?vol:0});
    }
    list.sort(function(a,b){ return b.vol-a.vol; });
    list=list.slice(0,48);
    if(!list.length) throw new Error('empty');
    body.innerHTML='<div class="apxhm-grid">'+list.map(tileHtml).join('')+'</div>'+
      '<div class="apx-m-note">اللون = تغيّر 24 ساعة: أخضر صاعد · أحمر هابط. اضغط أي مربع لفتح الزوج.</div>';
    body.setAttribute('data-loaded','1');
  }).catch(function(){
    if(body.getAttribute('data-loaded')) return;
    body.innerHTML='<div class="apx-m-err">تعذّر جلب بيانات السوق الآن.</div><button type="button" class="apx-m-btn" data-apx-retry="heat">إعادة المحاولة</button>';
  });
}
function openHeatSheet(){
  var el=ensureSheet('heat','الخريطة الحرارية','أكبر 48 زوج USDT حسب حجم التداول خلال 24 ساعة');
  openSheetEl(el);
  loadHeat();
}

/* ===== الرسوم ===== */
function openFeesSheet(){
  var el=ensureSheet('fees','الرسوم','العمولات المطبَّقة فعلياً على الخادم');
  openSheetEl(el);
  var body=byId('apxMore_feesSheet_body'); if(!body) return;
  body.innerHTML=rowsHtml([{k:'تداول فوري (سبوت)',v:'0.20%',s:'من قيمة كل أمر شراء أو بيع'}]);
  var pol=doc.createElement('div'); pol.innerHTML='<div class="apx-m-head">التحويل والسحب</div><div class="apx-m-load">جارٍ التحميل…</div>';
  var net=doc.createElement('div'); net.innerHTML='<div class="apx-m-head">رسوم شبكات USDT</div><div class="apx-m-load">جارٍ التحميل…</div>';
  body.appendChild(pol); body.appendChild(net);
  var note=doc.createElement('div'); note.className='apx-m-note';
  note.textContent='الرسوم تُخصم على الخادم عند تنفيذ العملية وتظهر في سجل العمليات.';
  body.appendChild(note);
  getJSON('/api/wallet/fee-policy',true).then(function(d){
    if(!d||d.ok!==true) throw new Error('bad');
    var rows=[];
    if(isFinite(Number(d.convertPct))) rows.push({k:'تحويل العملات',v:tight(d.convertPct)+'%',s:'من مبلغ التحويل'});
    if(isFinite(Number(d.withdrawPct))) rows.push({k:'السحب',v:tight(d.withdrawPct)+'%',s:'من المبلغ المسحوب'});
    pol.innerHTML='<div class="apx-m-head">التحويل والسحب</div>'+(rows.length?rowsHtml(rows):'<div class="apx-m-note">غير متاح الآن.</div>');
  }).catch(function(){
    pol.innerHTML='<div class="apx-m-head">التحويل والسحب</div><div class="apx-m-note">رسوم التحويل والسحب تظهر بعد تسجيل الدخول.</div>';
  });
  getJSON('/api/coin/networks?coin=USDT',false).then(function(d){
    var rows=(d&&Array.isArray(d.networks)?d.networks:[]).filter(function(n){ return n && n.withdraw===true && Number(n.fee)>=0 && n.fee!==''; });
    rows.sort(function(a,b){ return Number(a.fee)-Number(b.fee); });
    rows=rows.slice(0,8);
    if(!rows.length) throw new Error('empty');
    net.innerHTML='<div class="apx-m-head">رسوم شبكات USDT (سحب)</div>'+rowsHtml(rows.map(function(n){
      return {k:(n.name||n.network||'شبكة'),v:tight(n.fee)+' USDT',s:(n.min?('الحد الأدنى للسحب '+tight(n.min)+' USDT'):'')};
    }));
  }).catch(function(){
    net.innerHTML='<div class="apx-m-head">رسوم شبكات USDT (سحب)</div><div class="apx-m-note">رسوم الشبكات غير متاحة الآن.</div>';
  });
}

/* ===== معلمات التداول ===== */
var OTT={LIMIT:'محدد',MARKET:'سوق',STOP_LOSS:'وقف خسارة',STOP_LOSS_LIMIT:'وقف خسارة محدد',TAKE_PROFIT:'جني أرباح',TAKE_PROFIT_LIMIT:'جني أرباح محدد',LIMIT_MAKER:'محدد (صانع)'};
function openParamsSheet(){
  var sym=currentSym(), el=ensureSheet('params','معلمات التداول',sym?('زوج التداول الحالي: '+sym):'');
  openSheetEl(el);
  var body=byId('apxMore_paramsSheet_body'); if(!body) return;
  if(!sym){ body.innerHTML='<div class="apx-m-err">تعذّر تحديد الزوج الحالي.</div>'; return; }
  body.innerHTML='<div class="apx-m-load">جارٍ جلب معلمات السوق…</div>';
  getJSON('/api/exchangeInfo?symbol='+encodeURIComponent(sym),false).then(function(d){
    var s=(d&&d.symbols&&d.symbols[0])||null; if(!s) throw new Error('no_symbol');
    var f={}, i, fl=s.filters||[];
    for(i=0;i<fl.length;i++){ if(fl[i]&&fl[i].filterType) f[fl[i].filterType]=fl[i]; }
    var rows=[{k:'الزوج',v:String(s.baseAsset||'')+'/'+String(s.quoteAsset||'')}];
    rows.push({k:'حالة السوق',v:(s.status==='TRADING')?'متاح للتداول':String(s.status||'—')});
    if(f.PRICE_FILTER && f.PRICE_FILTER.tickSize) rows.push({k:'دقة السعر',v:tight(f.PRICE_FILTER.tickSize)});
    if(f.LOT_SIZE && f.LOT_SIZE.minQty) rows.push({k:'أدنى كمية',v:tight(f.LOT_SIZE.minQty)+' '+String(s.baseAsset||'')});
    if(f.LOT_SIZE && f.LOT_SIZE.stepSize) rows.push({k:'خطوة الكمية',v:tight(f.LOT_SIZE.stepSize)});
    var nf=f.NOTIONAL||f.MIN_NOTIONAL;
    if(nf && (nf.minNotional||nf.notional)) rows.push({k:'أدنى قيمة للأمر',v:tight(nf.minNotional||nf.notional)+' '+String(s.quoteAsset||'')});
    rows.push({k:'عمولة التداول',v:'0.20%',s:'على كل أمر شراء أو بيع'});
    rows.push({k:'حد الطلبات المفتوحة',v:'100 أمر'});
    var ot=(s.orderTypes||[]).map(function(x){ return OTT[x]||x; }).join(' · ');
    body.innerHTML=rowsHtml(rows)+(ot?('<div class="apx-m-note">أنواع الأوامر: '+esc(ot)+'</div>'):'');
  }).catch(function(){
    body.innerHTML=rowsHtml([
      {k:'الزوج',v:sym},
      {k:'عمولة التداول',v:'0.20%',s:'على كل أمر شراء أو بيع'},
      {k:'حد الطلبات المفتوحة',v:'100 أمر'}
    ])+'<div class="apx-m-note">معلمات السوق التفصيلية غير متاحة لهذا الزوج الآن (سوق Apex الداخلي حسب إعدادات المنصة).</div>';
  });
}

/* ===== توزيع أزرار «المزيد» ===== */
var ACT={
  '418':openOrdersSheet,
  '423':openBalancesSheet,
  '429':openHistorySheet,
  '437':openAnalysis,
  '445':openPrefs,
  '451':toggleDemoMode,
  '457':openHeatSheet,
  '465':openFeesSheet,
  '472':openParamsSheet,
  '478':openNotify,
  '484':openHelp,
  '489':toggleFav
};
function byLabel(tx){
  if(tx.indexOf('الطلبات')>=0) return openOrdersSheet;
  if(tx.indexOf('الأرصدة')>=0) return openBalancesSheet;
  if(tx.indexOf('السجل')>=0) return openHistorySheet;
  if(tx.indexOf('تحليل')>=0) return openAnalysis;
  if(tx.indexOf('التفضيلات')>=0) return openPrefs;
  if(tx.indexOf('التجريبي')>=0) return toggleDemoMode;
  if(tx.indexOf('الحرارية')>=0) return openHeatSheet;
  if(tx.indexOf('الرسوم')>=0) return openFeesSheet;
  if(tx.indexOf('معلمات')>=0) return openParamsSheet;
  if(tx.indexOf('إعلان')>=0) return openNotify;
  if(tx.indexOf('المساعدة')>=0) return openHelp;
  if(tx.indexOf('المفضلة')>=0) return toggleFav;
  return null;
}
function actFor(cell){
  var key=String(cell.getAttribute('data-chart-event')||'').replace(/^event-/,'');
  if(ACT[key]) return ACT[key];
  return byLabel((cell.textContent||'').replace(/\s+/g,' ').trim());
}

doc.addEventListener('click',function(e){
  var t=e.target; if(!t||!t.closest) return;
  /* إغلاق شيتات «المزيد» الجديدة */
  if(t.closest('[data-apx-mx]')){ e.preventDefault(); closeAll(); return; }
  if(t.id==='sheetMask'){ closeAll(); return; }
  var rt=t.closest('[data-apx-retry]');
  if(rt){ e.preventDefault(); loadHeat(); return; }
  var tile=t.closest('.apxhm-t');
  if(tile){
    var s=tile.getAttribute('data-apx-sym');
    if(s) location.href='trading.html?symbol='+encodeURIComponent(s);
    return;
  }
  /* أزرار قائمة «المزيد» */
  var cell=t.closest('#menuSheet .mcell');
  if(!cell) return;
  var fn=actFor(cell);
  if(!fn) return;
  e.preventDefault(); e.stopPropagation();
  closeAll();
  try{ fn(); }catch(_){ toast('تعذّر تنفيذ الإجراء الآن'); }
},true);

/* تحديث الخريطة الحرارية وهي مفتوحة فقط */
setInterval(function(){
  var sh=byId('apxMore_heatSheet');
  if(!sh || !sh.classList.contains('on') || doc.hidden) return;
  loadHeat();
},25000);

})();
