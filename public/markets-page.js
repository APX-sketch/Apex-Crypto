
const API_BASE='';
const $=id=>document.getElementById(id);
const fmt=(n,d=2)=>Number(n).toLocaleString('en-US',{minimumFractionDigits:d,maximumFractionDigits:d});
function fmtPx(p){p=+p;if(!isFinite(p)||p<=0)return null;if(p>=1)return p.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});if(p>=0.1)return p.toFixed(4);if(p>=0.001)return p.toFixed(6);return p.toFixed(10).replace(/0+$/,'');}
function fmtVol(v){v=+v;if(!isFinite(v)||v<=0)return '-';if(v>=1e9)return (v/1e9).toFixed(2)+'B';if(v>=1e6)return (v/1e6).toFixed(2)+'M';if(v>=1e3)return (v/1e3).toFixed(1)+'K';return v.toFixed(0);}
/* Real image icons only, served through the existing shared cache. */
function icoImg(base){
 const b=String(base||'').toUpperCase().replace(/[^A-Z0-9]/g,'').slice(0,20);
 if(b==='APX'&&window.APXICO&&typeof APXICO.html==='function')return '<span class="axic apex-ico">'+APXICO.html('APX',28)+'</span>';
 return '<span class="axic"><img class="coin-real-image" data-logo-src="/api/coin-logo/'+encodeURIComponent(b)+'" alt="'+esc(b)+'" width="28" height="28" loading="lazy" decoding="async"></span>';
}
const QUOTES=['USDT','USDC','FDUSD','BUSD','TUSD','USD','BTC','ETH','BNB'];
const STABLE=['USDT','USDC','FDUSD','BUSD','TUSD'];
const MAJ=['BTC','ETH','BNB','SOL','XRP','DOGE','ADA','LINK','AVAX','DOT','TRX','BCH'];
const FAVSUG_SKIP=['LTC'];
function splitSym(sym){for(const q of QUOTES){if(sym.endsWith(q)&&sym.length>q.length)return{base:sym.slice(0,-q.length),quote:q};}return{base:sym,quote:''};}
function esc(s){return String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
let MARKETS_READY=false,MARKETS_FAILED=false;let ROWS=[];const pxPrev={};   /* آخر سعر لكل عملة لمقارنة الحركة اللحظية (أخضر/أحمر/أبيض) */
const MSESS=JSON.parse(localStorage.getItem('skygo_session')||'{}');
function _uid(e){var h=0;e=(e||'').toLowerCase();for(var i=0;i<e.length;i++){h=(h*31+e.charCodeAt(i))>>>0;}return(100000000+(h%900000000));}
const FAVKEY='apex_favs_'+_uid(MSESS.email);
const FAVSYNC='apex_favs_synced_'+_uid(MSESS.email);
function loadFavs(){return window.ApexFavorites?ApexFavorites.list():[];}
let FAVS=loadFavs();
async function syncFavs(){if(window.ApexFavorites)await ApexFavorites.sync();}
if(window.ApexFavorites)ApexFavorites.subscribe(function(list){FAVS=list;try{render();}catch(_){}});
/* تنبيهات الأسعار */
const ALKEY='apex_alerts_'+_uid(MSESS.email);
function loadAlerts(){try{return JSON.parse(localStorage.getItem(ALKEY)||'{}')||{};}catch(e){return{};}}
let ALERTS=loadAlerts();
function saveAlerts(){localStorage.setItem(ALKEY,JSON.stringify(ALERTS));}
function beep(){try{const a=new (window.AudioContext||window.webkitAudioContext)();const o=a.createOscillator(),g=a.createGain();o.connect(g);g.connect(a.destination);o.type='sine';o.frequency.value=880;g.gain.setValueAtTime(.001,a.currentTime);g.gain.exponentialRampToValueAtTime(.25,a.currentTime+.02);g.gain.exponentialRampToValueAtTime(.001,a.currentTime+.5);o.start();o.stop(a.currentTime+.5);}catch(e){}}
function notify(t,b){if('Notification' in window&&Notification.permission==='granted'){try{new Notification(t,{body:b});}catch(e){}}beep();}
function checkAlerts(){Object.keys(ALERTS).forEach(sym=>{const al=ALERTS[sym];if(!al||al.triggered)return;const r=ROWS.find(x=>x.sym===sym);if(!r)return;const hit=al.dir==='up'?(r.price>=al.target):(r.price<=al.target);if(hit){al.triggered=true;al.hitPrice=r.price;saveAlerts();
  notify('🔔 تنبيه سعر '+r.base,r.base+'/'+r.quote+' وصل إلى '+fmt(r.price,2)+' '+r.quote);
  try{if(typeof toast==='function')toast('🔔 '+r.base+'/'+r.quote+' وصل إلى '+fmt(r.price,2)+' '+r.quote);}catch(_){}
  try{window.dispatchEvent(new CustomEvent('apex-alert-fired',{detail:{sym:sym,price:r.price}}));}catch(_){}
 }});}
/* متابعة أسعار التنبيهات حتى لو كانت العملة غير ظاهرة في القائمة الحالية */
async function pollAlertPrices(){
  if(document.hidden)return;
  let syms=Object.keys(ALERTS).filter(k=>ALERTS[k]&&!ALERTS[k].triggered);
  if(!syms.length)return;
  const apxOn=!!(window.APX&&APX.cfg&&APX.cfg().enabled);
  if(apxOn&&syms.indexOf(APX.SYM)>=0){try{const p=Number(APX.live());const it=ROWS.find(x=>x.sym===APX.SYM);if(it&&p>0)it.price=p;ALERTS[APX.SYM]._now=p;}catch(_){}}
  syms=syms.filter(s=>!(apxOn&&s===APX.SYM));
  if(syms.length){
    try{
      const r=await fetch(API_BASE+'/api/markets?symbols='+encodeURIComponent(syms.join(',')),{headers:{Accept:'application/json'},cache:'no-cache'});
      if(r.ok){const arr=await r.json();if(Array.isArray(arr))arr.forEach(d=>{const sym=d.s||d.symbol;const p=Number(d.c??d.lastPrice);if(!Number.isFinite(p)||p<=0)return;const it=ROWS.find(x=>x.sym===sym);if(it)it.price=p;});}
    }catch(_){}
  }
  checkAlerts();
}
window.addEventListener('apex-alerts-changed',function(){try{ALERTS=loadAlerts();setTimeout(pollAlertPrices,400);}catch(e){}});
try{window.ApexMarketRows=function(){return ROWS;};}catch(e){}


/* ===== الحالة: الفئة + التبويب الفرعي + الترتيب ===== */
let CAT='fav',SUB='spot',QSTR='';
let SORT={key:'rank',dir:'asc'};
/* يُرجع القائمة المفلترة حسب الفئة/التبويب */
function catList(){
  let out=ROWS.slice();
  if(CAT==='fav'){return out.filter(r=>FAVS.includes(r.sym));}
  if(CAT!=='crypto')return [];
  if(SUB==='spot'){
    const order=['USDT','USDC','FDUSD','USD','BTC','ETH','BNB'],selected=new Map();
    const score=q=>{const i=order.indexOf(q);return i<0?99:i;};
    for(const row of out){const previous=selected.get(row.base);if(!previous||score(row.quote)<score(previous.quote)||(score(row.quote)===score(previous.quote)&&row.sym<previous.sym))selected.set(row.base,row);}
    out=Array.from(selected.values());
  }else if(SUB==='usdt'){out=out.filter(r=>r.quote==='USDT');}
  else if(SUB==='usdm'){out=out.filter(r=>r.quote==='USDT');out.forEach(r=>r.mkt='USDⓈ-M');}
  else if(SUB==='coinm'){out=out.filter(r=>r.quote==='USDT');out.forEach(r=>r.mkt='COIN-M');}
  else if(SUB==='options'){return [];}
  return out;
}
function sortList(list){
  const k=SORT.key,s=SORT.dir==='desc'?-1:1;
  return list.sort((a,b)=>{
    if(k==='rank')return (a.rank||999999)-(b.rank||999999)||a.base.localeCompare(b.base);
    if(k==='name')return s*(a.base.localeCompare(b.base)||a.sym.localeCompare(b.sym));
    if(k==='vol')return s*((a.vol||0)-(b.vol||0));
    if(k==='price')return s*((a.price||0)-(b.price||0));
    return s*((a.pct||0)-(b.pct||0));
  });
}

/* ===== صفحة المفضلة الفارغة: اقتراح أكثر العملات تداولًا (كما في المنصّات العالمية) ===== */
function favPickList(limit){
  limit=limit||8;
  const byBase=new Map();
  ROWS.forEach(r=>{ const cur=byBase.get(r.base); if(!cur||(cur.quote!=='USDT'&&r.quote==='USDT')) byBase.set(r.base,r); });
  const picks=[];
  const cap=Math.max(1,limit-1);   /* آخر بطاقة محجوزة لعملة المنصّة APX */
  const push=r=>{ if(r&&picks.length<cap&&picks.indexOf(r)<0&&FAVSUG_SKIP.indexOf(String(r.base).toUpperCase())<0) picks.push(r); };
  MAJ.forEach(b=>{ const r=byBase.get(b)||ROWS.find(x=>x.base===b&&x.quote==='USDT')||ROWS.find(x=>x.base===b); push(r); });
  ROWS.slice().sort((a,b)=>(Number(b.vol)||0)-(Number(a.vol)||0)).forEach(r=>{ if(r.quote==='USDT') push(r); });
  /* عملة المنصّة APX دائمًا آخر بطاقة */
  const apx=byBase.get('APX')||ROWS.find(x=>x.base==='APX'&&x.quote==='USDT')||ROWS.find(x=>x.base==='APX');
  if(apx&&picks.indexOf(apx)<0){ picks.push(apx); }
  return picks;
}
function favIco(base){
  if(String(base||'').toUpperCase()==='APX') return '<span class="apexlogo" aria-label="APX">A</span>';
  return icoImg(base).replace('data-logo-src=','src=');
}
function favSuggestHtml(){
  const picks=favPickList(8);
  if(!picks.length) return '<div class="empty"><div class="big">⏳</div><b>جارٍ تجهيز الاقتراحات…</b><p>نختار لك أكثر العملات تداولًا، لحظة واحدة.</p></div>';
  const cards=picks.map(r=>{
    const up=r.pct>0, dn=r.pct<0;
    return '<button type="button" class="fs-card" data-sym="'+esc(r.sym)+'" aria-pressed="false">'+
      '<span class="fs-ck" aria-hidden="true"></span>'+
      '<span class="fs-top">'+favIco(r.base)+'<span class="fs-pair" dir="ltr"><b>'+esc(r.base)+'</b>'+(r.quote?'<i class="fs-q">/'+esc(r.quote)+'</i>':'')+'</span></span>'+
      '<small>'+esc(r.name||r.base)+'</small>'+
      '<span class="fs-px">'+(r.price?priceText(r,r.price):'—')+'</span>'+
      '<span class="fs-pc '+(up?'up':dn?'dn':'eq')+'">'+(r.pct?((r.pct>0?'+':'')+fmt(r.pct,2)+'%'):'—')+'</span>'+
    '</button>';
  }).join('');
  return '<div class="favsug">'+
    '<div class="favsug-h"><b>مقترحة لك</b><span>أكثر العملات تداولًا — اختر ما تحب متابعته ليظهر هنا.</span></div>'+
    '<div class="favsug-grid">'+cards+'</div>'+
    '<button type="button" class="favsug-add" id="favSugAdd" disabled>إضافة المحدَّد إلى المفضلة</button>'+
    '<div class="favsug-foot">تُحفظ مفضلتك على حسابك، ويمكنك إزالة أي عملة في أي وقت.</div>'+
  '</div>';
}
function favSugSync(){
  const add=document.getElementById('favSugAdd'); if(!add) return;
  const n=document.querySelectorAll('.favsug .fs-card.on').length;
  add.disabled=!n;
  add.textContent=n?('إضافة '+n+' إلى المفضلة'):'إضافة المحدَّد إلى المفضلة';
}
function favSugToggle(card){
  const on=!card.classList.contains('on');
  card.classList.toggle('on',on);
  card.setAttribute('aria-pressed',on?'true':'false');
  favSugSync();
}
function favSugCommit(){
  const cards=[].slice.call(document.querySelectorAll('.favsug .fs-card.on'));
  if(!cards.length) return;
  cards.forEach(c=>{ const sym=c.dataset.sym; if(window.ApexFavorites){ try{ApexFavorites.set(sym,true);}catch(_){} } });
  if(typeof toast==='function') toast('أُضيفت '+cards.length+' عملة إلى المفضلة');
  setTimeout(function(){ try{ render(); }catch(_){} },120);
}
document.addEventListener('click',function(e){
  const c=e.target&&e.target.closest?e.target.closest('.fs-card'):null;
  if(c){ e.preventDefault(); favSugToggle(c); return; }
  const a=e.target&&e.target.closest?e.target.closest('#favSugAdd'):null;
  if(a&&!a.disabled){ e.preventDefault(); favSugCommit(); }
},true);

/* ===== تبويب المفضلة: شبكة بطاقات بعمودين — صورة العملة + الزوج + التغير 24س + مربع المفضلة ===== */
function fvgLogo(base){
  const b=String(base||'').toUpperCase();
  if(b==='APX'&&window.APXICO&&typeof APXICO.html==='function')return '<span class="fvg-lg">'+APXICO.html('APX',24)+'</span>';
  return '<span class="fvg-lg"><img src="/api/coin-logo/'+encodeURIComponent(b)+'" alt="'+esc(b)+'" width="24" height="24" loading="lazy" decoding="async"/></span>';
}
function fvgPick(){
  const out=[],seen=new Set();
  FAVS.forEach(sym=>{if(out.length>=7||seen.has(sym))return;const r=ROWS.find(x=>x.sym===sym);if(r&&String(r.base).toUpperCase()!=='APX'){seen.add(sym);out.push(r);}});
  favPickList(8).forEach(r=>{if(!r||out.length>=7||seen.has(r.sym)||String(r.base).toUpperCase()==='APX')return;seen.add(r.sym);out.push(r);});
  const apx=ROWS.find(x=>String(x.base).toUpperCase()==='APX')||null;
  if(apx)out.push(apx);
  return out;
}
function fvgPct(r){const up=Number(r.pct||0)>=0;return '<span class="fvg-pc '+(up?'up':'dn')+'"><i>'+(up?'▲':'▼')+'</i> '+(up?'+':'')+Number(r.pct||0).toFixed(2)+'%</span>';}
function fvgCard(r){
  const on=FAVS.includes(r.sym);
  return '<div class="fvg-card" data-sym="'+esc(r.sym)+'" data-base="'+esc(r.base)+'" role="button" tabindex="0" aria-label="تداول '+esc(r.base+'/'+r.quote)+'">'
   +'<div class="fvg-info"><div class="fvg-top">'+fvgLogo(r.base)+'<b class="fvg-pair">'+esc(r.base)+'<span>/'+esc(r.quote)+'</span></b></div>'+fvgPct(r)+'</div>'
   +'<span class="fvg-chk'+(on?' on':'')+'" role="checkbox" aria-checked="'+(on?'true':'false')+'" tabindex="0" data-fav="'+esc(r.sym)+'" aria-label="تحديد '+esc(r.base)+'"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.6l4.2 4.2L19 7.2"/></svg></span></div>';
}
function fvgRender(){
  const body=$('mktBody');if(!body)return;
  let list=fvgPick();
  if(QSTR){const s=QSTR.toUpperCase();list=list.filter(r=>(r.sym+' '+r.base+' '+r.quote+' '+(r.name||'')).toUpperCase().includes(s));}
  if(!list.length){body.dataset.sig='';body.innerHTML=emptyState();return;}
  body.dataset.sig='fvg|'+list.map(r=>r.sym).join(',');
  body.innerHTML='<div class="fvg-wrap"><div class="fvg-grid">'+list.map(fvgCard).join('')+'</div>'
   +'<div class="fvg-acts"><button type="button" class="fvg-add" id="fvgAdd">إضافة إلى المفضلة</button>'
   +'<button type="button" class="fvg-more" id="fvgMore">أضف أزواج أخرى</button></div></div>';
}
function fvgUpdate(){
  const body=$('mktBody');if(!body)return;
  body.querySelectorAll('.fvg-card').forEach(c=>{
    const r=ROWS.find(x=>x.sym===c.dataset.sym);if(!r)return;
    const el=c.querySelector('.fvg-pc');
    if(el){const up=Number(r.pct||0)>=0;el.className='fvg-pc '+(up?'up':'dn');el.innerHTML='<i>'+(up?'▲':'▼')+'</i> '+(up?'+':'')+Number(r.pct||0).toFixed(2)+'%';}
    const chk=c.querySelector('.fvg-chk'),on=FAVS.includes(r.sym);
    if(chk&&chk.classList.contains('on')!==on){chk.classList.toggle('on',on);chk.setAttribute('aria-checked',on?'true':'false');}
  });
}
function fvgToggle(sym){
  if(!window.ApexFavorites||!sym)return;
  const on=FAVS.includes(sym);
  try{ApexFavorites.set(sym,!on);}catch(_){}
}
function fvgGo(){const c=document.querySelector('.cat[data-c="crypto"]');if(c)c.click();}

function emptyState(){
  if(CAT==='fav'){
    if(FAVS.length&&!ROWS.length)return '<div class="empty"><div class="big">⏳</div><b>جارٍ تحميل الأسعار…</b><p>مفضلتك محفوظة على حسابك، لحظة وتظهر.</p></div>';
    if(FAVS.length)return '<div class="empty"><div class="big">⭐</div><b>لا مفضلة بعد</b><p>أضف العملة من نجمة صفحة التداول؛ ستظهر هنا وتبقى محفوظة على حسابك.</p></div>';
    return favSuggestHtml();
  }
  if(CAT==='tradfi')return '<div class="empty"><div class="big">🏦</div><b>التمويل التقليدي</b><p>فوركس، أسهم، سلع ومؤشرات عالمية — تُطرح قريباً على منصّة Apex.</p></div>';
  if(CAT==='predict')return '<div class="empty"><div class="big">🔮</div><b>أسواق التوقّع</b><p>راهن على نتائج الأحداث والأسعار المستقبلية — قريباً.</p></div>';
  if(CAT==='crypto'&&SUB==='options')return '<div class="empty"><div class="big">🧩</div><b>عقود الخيارات</b><p>خيارات Call / Put على BTC وETH — قريباً على Apex.</p></div>';
  return '<div class="empty"><div class="big">🔍</div><b>لا نتائج</b><p>جرّب كلمة بحث أخرى.</p></div>';
}
function priceText(r,p){var n=Number(p);if(!Number.isFinite(n)||n<=0)return '—';var d=Number.isInteger(r.precision)?r.precision:(n>=1?2:n>=.01?4:n>=.0001?6:8);return n.toLocaleString('en-US',{minimumFractionDigits:d,maximumFractionDigits:d});}
/* Fiat is indicative display only; never used for order pricing or settlement. */
const FIAT_KEY='apex_set_currency';
let FIAT_RATES=null,QUOTE_USD=null,FX_AT=0,FIAT_AT=0,FX_FLIGHT=null;
function selectedFiat(){try{const c=String(localStorage.getItem(FIAT_KEY)||'USD').toUpperCase();return /^[A-Z]{3}$/.test(c)?c:'USD';}catch(_){return 'USD';}}
function fiatText(r){
 const c=selectedFiat(),q=r.quote==='USD'?1:QUOTE_USD?.[r.quote],rate=c==='USD'?1:(Date.now()-FIAT_AT<48*3600000?FIAT_RATES?.[c]:null);
 if(Date.now()-FX_AT>15*60*1000||!(q>0)||!(rate>0))return '— '+c;
 const value=r.price*q*rate;
 if(!Number.isFinite(value)||value<=0)return '— '+c;
 return '≈ '+priceText({precision:value>=1?2:value>=.01?4:value>=.0001?6:8},value)+' '+c;
}
function refreshFiatRows(){if(document.hidden)return;document.querySelectorAll('#mktBody .mrow[data-sym]').forEach(el=>{const r=ROWS.find(x=>x.sym===el.dataset.sym);const p=el.querySelector('.price-unit');if(r&&p)p.textContent=fiatText(r);});}
async function refreshFiat(){
 if(document.hidden)return;
 if(FX_FLIGHT)return FX_FLIGHT;
 FX_FLIGHT=(async()=>{
  try{
   const [fxResult,quoteResult]=await Promise.allSettled([
    fetch('https://open.er-api.com/v6/latest/USD',{signal:AbortSignal.timeout(10000),credentials:'omit'}),
    fetch('https://api.coingecko.com/api/v3/simple/price?ids=tether,usd-coin,first-digital-usd,binance-usd,true-usd,bitcoin,ethereum,binancecoin&vs_currencies=usd&include_last_updated_at=true',{signal:AbortSignal.timeout(10000),credentials:'omit'})
   ]);
   if(fxResult.status==='fulfilled'&&fxResult.value.ok){
    const fx=await fxResult.value.json();
    if(fx.result==='success'&&fx.base_code==='USD'&&fx.rates&&fx.rates.USD===1&&fx.time_last_update_unix&&Date.now()-fx.time_last_update_unix*1000<48*3600000){FIAT_RATES=fx.rates;FIAT_AT=fx.time_last_update_unix*1000;}
   }
   if(quoteResult.status==='fulfilled'&&quoteResult.value.ok){
    const quotes=await quoteResult.value.json();
    const ids={USDT:'tether',USDC:'usd-coin',FDUSD:'first-digital-usd',BUSD:'binance-usd',TUSD:'true-usd',BTC:'bitcoin',ETH:'ethereum',BNB:'binancecoin'},valid={};
    Object.entries(ids).forEach(([q,id])=>{const x=quotes[id];if(x&&Number.isFinite(x.usd)&&x.usd>0&&Number.isFinite(x.last_updated_at)&&Date.now()-x.last_updated_at*1000<15*60000)valid[q]=x.usd;});
    if(Object.keys(valid).length){QUOTE_USD=valid;FX_AT=Date.now();}
   }
  }catch(_){/* Missing or stale conversions remain explicitly unavailable. */}
  finally{refreshFiatRows();}
 })().finally(()=>FX_FLIGHT=null);
 return FX_FLIGHT;
}
window.addEventListener('storage',e=>{if(e.key===FIAT_KEY){refreshFiatRows();refreshFiat();}});
window.addEventListener('pageshow',()=>{refreshFiatRows();refreshFiat();});
window.addEventListener('focus',()=>{refreshFiatRows();if(Date.now()-FX_AT>300000)refreshFiat();});
setInterval(()=>{refreshFiatRows();refreshFiat();},300000);
refreshFiat();
const KNOWN_NAMES={BTC:'Bitcoin',ETH:'Ethereum',SOL:'Solana',BNB:'BNB',XRP:'XRP',DOGE:'Dogecoin',ADA:'Cardano',LTC:'Litecoin',LINK:'Chainlink',AVAX:'Avalanche',DOT:'Polkadot',TRX:'TRON',BCH:'Bitcoin Cash',SHIB:'Shiba Inu',PEPE:'Pepe'};
function coinName(r){return r.name&&r.name!==r.base?r.name:(KNOWN_NAMES[r.base]||r.name||r.base);}
function leverageHtml(r){return Number.isFinite(r.leverage)&&r.leverage>1?'<span class="leverage-badge" title="الرافعة المتاحة وفق بيانات المزود">'+esc(r.leverage)+'x</span>':'';}
function rowHtml(r){
 const up=r.pct>=0;
 return '<div class="mrow" data-sym="'+esc(r.sym)+'" tabindex="0" role="button" aria-label="تداول '+esc(r.base+'/'+r.quote)+'">'+icoImg(r.base)+'<div class="nm"><b class="pair-title"><span class="pair-base">'+esc(r.base)+'</span><span class="pair-quote">/'+esc(r.quote)+'</span>'+leverageHtml(r)+'</b><span class="coin-meta"><span class="coin-name" title="'+esc(coinName(r))+'">'+esc(coinName(r))+'</span><span class="coin-volume">حجم <bdi>'+fmtVol(r.vol)+' '+esc(r.quote)+'</bdi></span></span></div><span class="mpx px eq"><span class="price-value">'+priceText(r,r.price)+'</span><small class="price-unit" title="قيمة تقريبية بعملة الإعدادات؛ لا تؤثر على سعر التداول">'+esc(fiatText(r))+'</small></span><span class="mpc pc '+(up?'up':'dn')+'">'+(up?'+':'')+r.pct.toFixed(2)+'%</span></div>';
}
function openMarketRow(el){if(!el)return;var futures=CAT==='crypto'&&(SUB==='usdm'||SUB==='coinm');location.href=(futures?'futures.html':'trading.html')+'?symbol='+encodeURIComponent(el.dataset.sym.toLowerCase());}
$('mktBody').addEventListener('click',function(e){openMarketRow(e.target.closest('.mrow[data-sym]'));});
$('mktBody').addEventListener('keydown',function(e){if(e.key==='Enter'){e.preventDefault();openMarketRow(e.target.closest('.mrow[data-sym]'));}});
/* أحداث شبكة المفضلة: مربع الاختيار يضيف/يزيل، والبطاقة تفتح التداول */
$('mktBody').addEventListener('click',function(e){
  const chk=e.target.closest('.fvg-chk');if(chk){e.preventDefault();e.stopPropagation();fvgToggle(chk.dataset.fav);return;}
  if(e.target.closest('#fvgAdd')||e.target.closest('#fvgMore')){e.preventDefault();fvgGo();}
});
$('mktBody').addEventListener('keydown',function(e){
  if(e.key!=='Enter'&&e.key!==' ')return;
  const chk=e.target.closest&&e.target.closest('.fvg-chk');
  if(chk){e.preventDefault();fvgToggle(chk.dataset.fav);return;}
  const c=e.target.closest&&e.target.closest('.fvg-card');
  if(c){e.preventDefault();openMarketRow(c);}
});
/* ===== بناء القائمة مرة واحدة ثم تحديث الأرقام فقط =====
   السبب: إعادة بناء innerHTML مع كل تحديث سعر (كل 6 ثوانٍ) كانت تحذف صور العملات
   وتُعيد طلبها → تختفي وترجع. هلق الصف والصورة يبقون بمكانهم ويتغيّر النص وحده. */
function listSig(list){
  return CAT+'|'+SUB+'|'+QSTR+'|'+SORT.key+'|'+SORT.dir+'||'+list.map(r=>r.sym).join(',');
}
function updateRows(list){
  const body=$('mktBody');if(!body)return;
  for(let i=0;i<list.length;i++){
    const r=list[i];
    const row=body.children[i];
    if(!row||row.dataset.sym!==r.sym)continue;
    const up=r.pct>=0;
    /* اللون يتبع حركة السعر نفسها (زي المنصّات العالمية):
       صعد عن آخر سعر → أخضر، نزل → أحمر، ما تحرّك → أبيض.
       نضبط الصنف بكل دورة حتى يرجع أبيض لما يوقف السعر. */
    const pxEl=row.querySelector('.mpx');const valueEl=pxEl?.querySelector('.price-value')||pxEl;
    const prev=pxPrev[r.sym];
    let moved=false;
    if(prev!=null&&r.price!==prev)moved=true;
    if(pxEl){
      const txt=priceText(r,r.price);
      const changed=(valueEl.textContent!==txt);
      if(changed)valueEl.textContent=txt;
      const want=(prev==null||r.price===prev)?'eq':(r.price>prev?'up':'dn');
      if(!pxEl.classList.contains(want)||(moved&&want!=='eq')){
        pxEl.classList.remove('up','dn','eq');
        void pxEl.offsetWidth;
        pxEl.classList.add(want);
      }
    }
    pxPrev[r.sym]=r.price;
    const pcEl=row.querySelector('.mpc');
    if(pcEl){
      const t=(up?'+':'')+r.pct.toFixed(2)+'%';
      if(pcEl.textContent!==t)pcEl.textContent=t;
      if(pcEl.classList.contains('up')!==up){pcEl.classList.toggle('up',up);pcEl.classList.toggle('dn',!up);}
    }
    const volume=row.querySelector('.coin-volume bdi');if(volume)volume.textContent=fmtVol(r.vol)+' '+r.quote;
    const fiat=row.querySelector('.price-unit');if(fiat)fiat.textContent=fiatText(r);
    const name=row.querySelector('.coin-name');if(name){name.textContent=coinName(r);name.title=coinName(r);}
    const pair=row.querySelector('.pair-title');if(pair){const old=pair.querySelector('.leverage-badge');if(old)old.remove();pair.insertAdjacentHTML('beforeend',leverageHtml(r));}
    const star=row.querySelector('.fav');
    if(star){const on=FAVS.includes(r.sym);if(star.classList.contains('on')!==on)star.classList.toggle('on',on);}
  }
}
function render(){
  const body=$('mktBody');if(!body)return;
  if(CAT!=='tradfi'&&window.ApexTradFi&&ApexTradFi.isMounted())ApexTradFi.unmount();
  if(CAT==='tradfi'){body.dataset.sig='';body.innerHTML='';try{ApexLoading.end(body);}catch(_){}
    if(window.ApexTradFi){ApexTradFi.mount(body);return;}
    renderTradFi();return;}
  if(CAT==='predict'){body.dataset.sig='';body.innerHTML='';renderPredict();ApexLoading.end(body);return;}
  if(CAT==='crypto'&&SUB==='options'){body.dataset.sig='';body.innerHTML='';renderOptions();ApexLoading.end(body);return;}
  if(!MARKETS_READY&&!MARKETS_FAILED){ApexLoading.begin(body);return;}
  if(MARKETS_FAILED&&!MARKETS_READY){ApexLoading.failure(body,'تعذّر تحميل الأسواق. تحقق من الاتصال.',poll);return;}
  ApexLoading.end(body);delete body.dataset.stale;
  if(CAT==='fav'){fvgRender();return;}
  let list=catList();
  if(QSTR){const s=QSTR.toUpperCase();list=list.filter(r=>(r.sym+' '+r.base+'/'+r.quote+' '+r.name).toUpperCase().includes(s));}
  list=sortList(list);
  if(!list.length){body.dataset.sig='';body.innerHTML=emptyState();return;}
  const sig=listSig(list);
  if(body.dataset.sig===sig&&body.querySelector('.mrow')){updateRows(list);return;}
  body.dataset.sig=sig;
  body.innerHTML=list.map(rowHtml).join('');
  try{VIS.clear();observeRows();}catch(e){}
  /* نحافظ على آخر سعر معروف (لا نصفّره) حتى لا يرجع اللون أبيض مع كل إعادة ترتيب */
  list.forEach(function(r){if(pxPrev[r.sym]==null)pxPrev[r.sym]=r.price;});
}
/* ===== التمويل التقليدي ===== */
const TRADFI=[
  {cat:'forex',sym:'EUR/USD',name:'يورو / دولار',base:1.0850,icon:'€'},
  {cat:'forex',sym:'GBP/USD',name:'جنيه إسترليني / دولار',base:1.2720,icon:'£'},
  {cat:'forex',sym:'USD/JPY',name:'دولار / ين ياباني',base:151.30,icon:'¥'},
  {cat:'forex',sym:'USD/CHF',name:'دولار / فرنك سويسري',base:0.8820,icon:'₣'},
  {cat:'forex',sym:'AUD/USD',name:'دولار أسترالي / دولار',base:0.6580,icon:'🇦'},
  {cat:'commodity',sym:'XAU/USD',name:'الذهب',base:2650.0,icon:'🥇'},
  {cat:'commodity',sym:'XAG/USD',name:'الفضة',base:31.20,icon:'🥈'},
  {cat:'commodity',sym:'WTI/USD',name:'النفط الخام',base:71.50,icon:'🛢️'},
  {cat:'commodity',sym:'NG/USD',name:'الغاز الطبيعي',base:2.85,icon:'🔥'},
  {cat:'index',sym:'US500',name:'S&P 500',base:5800,icon:'📈'},
  {cat:'index',sym:'US100',name:'ناسداك 100',base:20500,icon:'💻'},
  {cat:'index',sym:'US30',name:'داو جونز',base:43000,icon:'🏭'},
  {cat:'index',sym:'DE40',name:'داكس الألماني',base:19200,icon:'🇩🇪'},
  {cat:'stock',sym:'AAPL',name:'Apple Inc.',base:228,icon:'🍎'},
  {cat:'stock',sym:'TSLA',name:'Tesla Inc.',base:250,icon:'🚗'},
  {cat:'stock',sym:'NVDA',name:'NVIDIA Corp.',base:135,icon:'🎮'},
  {cat:'stock',sym:'MSFT',name:'Microsoft Corp.',base:420,icon:'🪟'},
  {cat:'stock',sym:'AMZN',name:'Amazon.com',base:185,icon:'📦'},
  {cat:'stock',sym:'GOOGL',name:'Alphabet Inc.',base:168,icon:'🔍'}
];
let TF={};
function tfTick(){
  TRADFI.forEach(a=>{
    if(!TF[a.sym]){TF[a.sym]={p:a.base,open:a.base*(1+(Math.random()-0.5)*0.015)};}
    const s=TF[a.sym];
    const v=a.cat==='forex'?0.0005:(a.cat==='commodity'?0.0025:(a.cat==='index'?0.002:0.0035));
    s.p=Math.max(0.0001,s.p*(1+(Math.random()-0.5)*v));
  });
}
function renderTradFi(){
  const body=$('mktBody');tfTick();
  let items=TRADFI.slice();
  if(QSTR){const s=QSTR.toUpperCase();items=items.filter(a=>a.sym.toUpperCase().includes(s)||a.name.includes(QSTR));}
  if(!items.length){body.innerHTML=emptyState();return;}
  const groups={forex:'العملات (فوركس)',commodity:'السلع',index:'المؤشرات العالمية',stock:'الأسهم الأمريكية'};
  let html='<div style="padding:10px 4px 2px;font-size:11.5px;color:var(--muted);line-height:1.7">أسعار توضيحية (محاكاة) للعرض فقط — التداول على هذه الأسواق غير مفعّل على المنصّة.</div>';
  ['forex','commodity','index','stock'].forEach(g=>{
    const gi=items.filter(a=>a.cat===g);if(!gi.length)return;
    html+='<div class="tf-grp">'+groups[g]+'</div>';
    html+=gi.map(a=>{
      const st=TF[a.sym];const pct=((st.p-st.open)/st.open*100);const up=pct>=0;
      const dec=a.cat==='forex'?(a.sym.indexOf('JPY')>=0?2:4):2;
      return '<div class="mrow" data-market-action="tf" data-value="'+esc(a.sym)+'">'+
        '<span class="tf-ico">'+a.icon+'</span>'+
        '<div class="nm"><b>'+a.sym+'</b><span>'+esc(a.name)+'</span></div>'+
        '<span class="mpx px eq">'+fmt(st.p,dec)+'</span>'+
        '<span class="mpc pc '+(up?'up':'dn')+'">'+(up?'+':'')+pct.toFixed(2)+'%</span>'+
      '</div>';
    }).join('');
  });
  body.innerHTML=html;
}
function openTf(sym){
  if(window.ApexTradFi){ApexTradFi.open(sym);return;}
  const a=TRADFI.find(x=>x.sym===sym);const st=TF[sym];if(!a||!st)return;
  openTradeModal({title:esc(a.name)+' — '+sym,sub:'تداول تجريبي على '+esc(a.name)+'. السعر الحالي '+fmt(st.p,2)+'. حدّد مبلغ الهامش.',cur:'USDT',kind:'tradfi',ref:sym});
}
/* ===== أسواق التوقع ===== */
const PREDICT=[
  {id:'p1',q:'هل يتجاوز سعر البيتكوين 100,000$ قبل نهاية 2026؟',yes:64,vol:8.4e6,end:'31 ديسمبر 2026'},
  {id:'p2',q:'هل تعتمد هيئة SEC صندوق Solana ETF الفوري خلال 2026؟',yes:52,vol:3.1e6,end:'31 ديسمبر 2026'},
  {id:'p3',q:'هل يبقى إيثيريوم فوق 3,000$ نهاية هذا الربع؟',yes:71,vol:5.6e6,end:'آخر الربع'},
  {id:'p4',q:'هل يخفض الفيدرالي الأمريكي الفائدة في الاجتماع القادم؟',yes:45,vol:12.3e6,end:'الاجتماع القادم'},
  {id:'p5',q:'هل تتجاوز القيمة السوقية للكريبتو 4 تريليون$ في 2026؟',yes:38,vol:2.2e6,end:'2026'},
  {id:'p6',q:'هل يصل الذهب إلى 3,000$ للأونصة هذا العام؟',yes:57,vol:1.9e6,end:'هذا العام'}
];
function renderPredict(){
  const body=$('mktBody');
  let items=PREDICT.slice();
  if(QSTR){items=items.filter(p=>p.q.indexOf(QSTR)>=0);}
  if(!items.length){body.innerHTML=emptyState();return;}
  body.innerHTML='<div style="padding:10px 4px 2px;font-size:11.5px;color:var(--muted);line-height:1.7">أسواق توضيحية بنسب واحجام تقديرية — الرهان غير مفعّل ولا تُقبل أي مبالغ.</div><div class="pm-wrap">'+items.map(p=>{
    const no=100-p.yes;
    return '<div class="pm-card"><div class="pm-q">'+esc(p.q)+'</div>'+
      '<div class="pm-meta"><span>ينتهي: '+esc(p.end)+'</span><span>الحجم: $'+fmtVol(p.vol)+'</span></div>'+
      '<div class="pm-bar"><i style="width:'+p.yes+'%"></i></div>'+
      '<div class="pm-btns"><button class="pm-yes" data-market-action="bet" data-value="'+esc(p.id)+'" data-side="yes">نعم '+p.yes+'¢</button>'+
      '<button class="pm-no" data-market-action="bet" data-value="'+esc(p.id)+'" data-side="no">لا '+no+'¢</button></div></div>';
  }).join('')+'</div>';
}
function openBet(id,side){
  const p=PREDICT.find(x=>x.id===id);if(!p)return;
  const price=side==='yes'?p.yes:(100-p.yes);
  openTradeModal({title:(side==='yes'?'نعم':'لا')+' — توقّع',sub:esc(p.q),cur:'USDT',kind:'predict',side:side,price:price,ref:id});
}
/* ===== الخيارات (Options) ===== */
let OPT={asset:'BTC',expIdx:1};
const OPT_EXPS=[{d:7,l:'بعد 7 أيام'},{d:14,l:'بعد 14 يوم'},{d:30,l:'بعد 30 يوم'},{d:60,l:'بعد 60 يوم'}];
function spotOf(base){const r=ROWS.find(x=>x.base===base&&x.quote==='USDT');return r?r.price:(base==='BTC'?65000:3000);}
function optPremium(spot,strike,days,isCall){
  const t=days/365,vol=0.6;
  const intrinsic=isCall?Math.max(spot-strike,0):Math.max(strike-spot,0);
  const tv=spot*vol*Math.sqrt(t)*0.4*Math.exp(-Math.pow((strike-spot)/spot,2)*3);
  return intrinsic+tv;
}
function renderOptions(){
  const body=$('mktBody');
  const spot=spotOf(OPT.asset),exp=OPT_EXPS[OPT.expIdx];
  const step=OPT.asset==='BTC'?2000:100;
  const atm=Math.round(spot/step)*step;
  let rows='';
  const strikes=[];for(let i=5;i>=-5;i--){strikes.push(atm+i*step);}
  strikes.forEach(k=>{
    if(k<=0)return;
    const call=optPremium(spot,k,exp.d,true),put=optPremium(spot,k,exp.d,false);
    const atmCls=(Math.abs(k-atm)<step/2)?' atm':'';
    rows+='<div class="opt-row">'+
      '<div class="opt-cell call" data-market-action="option" data-side="call" data-strike="'+k+'" data-days="'+exp.d+'">'+fmt(call,2)+'<small>Call</small></div>'+
      '<div class="opt-strike'+atmCls+'">'+fmt(k,0)+'</div>'+
      '<div class="opt-cell put" data-market-action="option" data-side="put" data-strike="'+k+'" data-days="'+exp.d+'">'+fmt(put,2)+'<small>Put</small></div>'+
    '</div>';
  });
  body.innerHTML=
    '<div style="padding:8px 2px 2px;font-size:11.5px;color:var(--muted);line-height:1.7">أسعار عقود توضيحية محسوبة تقديرياً — شراء العقود غير مفعّل.</div>'+
    '<div class="opt-top"><div class="opt-seg">'+
      '<button class="'+(OPT.asset==='BTC'?'on':'')+'" data-market-action="asset" data-value="BTC">BTC</button>'+
      '<button class="'+(OPT.asset==='ETH'?'on':'')+'" data-market-action="asset" data-value="ETH">ETH</button>'+
    '</div><div style="flex:1"></div><div style="align-self:center;font-size:12px;color:var(--muted);font-weight:800">الفوري: $'+fmt(spot,2)+'</div></div>'+
    '<div class="opt-exp">'+OPT_EXPS.map((e,i)=>'<button class="'+(i===OPT.expIdx?'on':'')+'" data-market-action="expiry" data-value="'+i+'">'+e.l+'</button>').join('')+'</div>'+
    '<div class="opt-head"><span class="c">علاوة Call (شراء)</span><span>التنفيذ</span><span class="p">علاوة Put (بيع)</span></div>'+
    rows;
}
function optAsset(a){OPT.asset=a;ApexLoading.branch($('mktBody'),render);}
function optExp(i){OPT.expIdx=i;ApexLoading.branch($('mktBody'),render);}
function openOpt(type,strike,days){
  const spot=spotOf(OPT.asset),prem=optPremium(spot,strike,days,type==='call');
  openTradeModal({title:OPT.asset+' '+(type==='call'?'Call':'Put')+' @ '+fmt(strike,0),sub:'عقد خيار '+(type==='call'?'شراء Call':'بيع Put')+' يستحق بعد '+days+' يوم. العلاوة (Premium) لكل عقد واحد.',cur:'USDT',kind:'option',price:prem,ref:OPT.asset+'-'+strike+'-'+days+'-'+type});
}
/* ===== طبقة التنفيذ الموحدة ===== */
let MDL=null;
function openTradeModal(cfg){
  MDL=cfg;const sheet=$('mdlSheet');
  let goCls='buy',goTxt='تأكيد';
  if(cfg.kind==='predict'){goCls=cfg.side==='yes'?'yes':'no';goTxt=cfg.side==='yes'?'شراء «نعم»':'شراء «لا»';}
  else if(cfg.kind==='option'){goTxt='شراء العقد';}
  else if(cfg.kind==='tradfi'){goTxt='فتح صفقة';}
  const priceLine=cfg.price!=null?'<div class="mdl-row"><span>'+(cfg.kind==='predict'?'سعر السهم':'العلاوة للوحدة')+'</span><b>'+(cfg.kind==='predict'?cfg.price+'¢':'$'+fmt(cfg.price,2))+'</b></div>':'';
  sheet.innerHTML='<div class="mdl-grip"></div>'+
    '<div class="mdl-h">'+esc(cfg.title)+'</div>'+
    '<div class="mdl-sub">'+esc(cfg.sub)+'</div>'+
    '<div class="mdl-amt"><input id="mdlAmt" type="text" inputmode="decimal" placeholder="0.00" oninput="mdlCalc()"><span class="cur">'+cfg.cur+'</span></div>'+
    '<div class="mdl-quick"><button data-market-action="amount" data-value="25">25</button><button data-market-action="amount" data-value="100">100</button><button data-market-action="amount" data-value="500">500</button><button data-market-action="amount" data-value="1000">1000</button></div>'+
    priceLine+
    '<div class="mdl-row"><span>التقدير</span><b id="mdlEst">—</b></div>'+
    (cfg.kind!=='spot'?'<div style="font-size:11.5px;color:#f0b90b;line-height:1.8;margin:2px 0 10px">هذا المنتج للعرض فقط وغير مفعّل — لن يُنفَّذ أي أمر ولن يُخصم أي مبلغ.</div>':'')+
    '<button class="mdl-go '+goCls+'" data-market-action="confirm">'+(cfg.kind!=='spot'?'غير مفعّل بعد':goTxt)+'</button>'+
    '<button class="mdl-x" data-market-action="close">إلغاء</button>';
  $('mdl').classList.add('on');
  setTimeout(()=>{try{$('mdlAmt').focus();}catch(e){}},200);
}
function mdlSet(v){const a=$('mdlAmt');if(a){a.value=v;mdlCalc();}}
function mdlCalc(){
  const a=$('mdlAmt');const v=a?(parseFloat(a.value)||0):0;const est=$('mdlEst');if(!est||!MDL)return;
  if(MDL.kind==='predict'){const sh=MDL.price>0?(v/(MDL.price/100)):0;est.textContent=fmt(sh,2)+' سهم · عائد محتمل $'+fmt(sh,2);}
  else if(MDL.kind==='option'){const c=MDL.price>0?(v/MDL.price):0;est.textContent=fmt(c,4)+' عقد';}
  else{est.textContent='هامش $'+fmt(v,2);}
}
function mdlConfirm(){
  const k=MDL?MDL.kind:'';
  /* المنتجات غير المفعّلة تُرفض أولاً — لا تنفيذ ولا خصم مهما كان المبلغ */
  if(k!=='spot'){closeMdl();toast('هذا المنتج غير مفعّل — لم يُنفَّذ أي أمر ولم يُخصم أي مبلغ');return;}
  const a=$('mdlAmt');const v=a?(parseFloat(a.value)||0):0;
  if(v<=0){toast('أدخل مبلغاً صحيحاً');return;}
  closeMdl();
  /* لا تنفيذ محلي ولا خصم: هذه المنتجات غير مفعّلة على السيرفر بعد */
  toast('هذا المنتج غير مفعّل — لم يُنفَّذ أي أمر ولم يُخصم أي مبلغ');
}
function closeMdl(){$('mdl').classList.remove('on');MDL=null;}
function toast(m){var e=$('toast');if(!e)return;e.textContent=m;e.style.opacity='1';e.style.transform='translate(-50%,0)';clearTimeout(window._tt);window._tt=setTimeout(function(){e.style.opacity='0';e.style.transform='translate(-50%,20px)';},2400);}
window.openTf=openTf;window.openBet=openBet;window.openOpt=openOpt;window.optAsset=optAsset;window.optExp=optExp;window.mdlSet=mdlSet;window.mdlCalc=mdlCalc;window.mdlConfirm=mdlConfirm;window.closeMdl=closeMdl;
/* ===== جلب البيانات من سيرفرك (وكيل Binance + كاش) ===== */
function mkRow(d){
  const sym=d.symbol||d.s;if(!sym)return null;
  const last=d.lastPrice!=null?d.lastPrice:(d.c!=null?d.c:(d.price!=null?d.price:d.p));
  const pct=d.priceChangePercent!=null?d.priceChangePercent:(d.P!=null?d.P:(d.changePct24h!=null?d.changePct24h:0));
  const vol=d.quoteVolume!=null?d.quoteVolume:(d.q!=null?d.q:(d.volume!=null?d.volume:0));
  const q=splitSym(sym);
  return{sym,base:d.baseAsset||q.base,quote:d.quoteAsset||q.quote,name:d.name||d.baseAsset||q.base,leverage:(d.tradable===true&&d.reference!==true&&Number(d.maxLeverage||d.leverage)>1?Number(d.maxLeverage||d.leverage):null),updatedAt:d.updatedAt||null,source:d.source||'',rank:Number(d.popularityRank)||999999,precision:Number.isInteger(d.pricePrecision)?d.pricePrecision:null,price:parseFloat(last),pct:parseFloat(pct)||0,vol:parseFloat(vol)||0};
}
/* Actual active exchange pairs, with each quote currency retained. */
var _sqT=null,_sqSeq=0;
async function searchRemote(){
  var q=QSTR;if(q.length<2)return;
  var seq=++_sqSeq;
  try{
    const r=await fetch(API_BASE+'/api/catalog/markets?compact=1&q='+encodeURIComponent(q),{headers:{'Accept':'application/json'}});
    if(!r.ok)return;const arr=await r.json();if(seq!==_sqSeq)return;
    if(!Array.isArray(arr))return;
    var have={};ROWS.forEach(function(x){have[x.sym]=1;});
    var add=arr.map(mkRow).filter(Boolean).filter(function(x){return isFinite(x.price)&&x.price>0&&!have[x.sym];});
    if(add.length){ROWS=ROWS.concat(add);render();}
  }catch(e){}
}
var _listBusy=false,_listAt=0;
async function poll(){
  if(document.hidden||_listBusy||(_listAt&&Date.now()-_listAt<LIST_MS))return;
  _listBusy=true;
  if(!MARKETS_READY)ApexLoading.begin($('mktBody'));
  try{
    const r=await fetch(API_BASE+'/api/catalog/markets?compact=1',{headers:{'Accept':'application/json'}});
    if(!r.ok)throw new Error('HTTP '+r.status);
    const raw=await r.json();
    const arr=Array.isArray(raw)?raw:(Array.isArray(raw.data)?raw.data:Object.values(raw));
    ROWS=arr.map(mkRow).filter(Boolean).filter(r=>isFinite(r.price)&&r.price>0);
    try{if(window.APX&&typeof APX.cfg==='function'&&typeof APX.ticker==='function'&&APX.cfg().enabled){var _t=APX.ticker();var _existing=ROWS.find(function(x){return x.sym===APX.SYM;})||{};var _row={..._existing,sym:APX.SYM,base:APX.BASE,name:_existing.name||'Apex',quote:'USDT',price:APX.live(),pct:parseFloat(_t.priceChangePercent)||0,vol:parseFloat(_t.quoteVolume)||0};var _i=ROWS.findIndex(function(x){return x.sym===APX.SYM;});if(_i>=0)ROWS[_i]=_row;else ROWS.unshift(_row);}}catch(_){}
    _listAt=Date.now();MARKETS_READY=true;MARKETS_FAILED=false;checkAlerts();
    render();
  }catch(e){MARKETS_FAILED=true;if(!ROWS.length)render();else ApexLoading.failure($('mktBody'),'تعذّر تحديث الأسواق.',poll);}
  finally{_listBusy=false;}
}
/* ===== الأحداث ===== */
function syncBars(){
  $('subs').style.display=(CAT==='crypto')?'flex':'none';
  var showSort=(CAT==='crypto'&&SUB!=='options');
  $('sortbar').style.display=showSort?'grid':'none';
}
$('cats').addEventListener('click',e=>{
  const b=e.target.closest('.cat');if(!b)return;
  if(b.dataset.c==='copy'){location.href='copy.html';return;}
  document.querySelectorAll('.cat').forEach(c=>c.classList.remove('active'));
  b.classList.add('active');CAT=b.dataset.c;
  syncBars();
  ApexLoading.branch($('mktBody'),render);
});
$('subs').addEventListener('click',e=>{
  const b=e.target.closest('.sub');if(!b)return;
  document.querySelectorAll('.sub').forEach(c=>c.classList.remove('active'));
  b.classList.add('active');SUB=b.dataset.s;SORT={key:'rank',dir:'asc'};document.querySelectorAll('.sortopt').forEach(function(x){x.classList.remove('on');x.querySelector('.ar').textContent='↕';});syncBars();ApexLoading.branch($('mktBody'),render);
});
$('sortbar').addEventListener('click',e=>{
  const o=e.target.closest('.sortopt');if(!o)return;
  const k=o.dataset.k;
  if(SORT.key===k){SORT.dir=(SORT.dir==='desc')?'asc':'desc';}
  else{SORT.key=k;SORT.dir=(k==='name')?'asc':'desc';}
  document.querySelectorAll('.sortopt').forEach(x=>{x.classList.remove('on');x.querySelector('.ar').textContent='↕';});
  o.classList.add('on');o.querySelector('.ar').textContent=(SORT.dir==='desc')?'▼':'▲';
  render();
});
$('q').addEventListener('input',e=>{QSTR=e.target.value.trim();render();clearTimeout(_sqT);if(QSTR.length>=2)_sqT=setTimeout(searchRemote,400);});
/* استقبال كلمة البحث من الصفحة الرئيسية: markets.html?q=BTC */
(function(){try{var m=new URLSearchParams(location.search).get('q');if(m){m=m.trim();if(m){var el=$('q');if(el)el.value=m;QSTR=m;render();}}}catch(e){}})();
$('mdl').addEventListener('click',e=>{if(e.target===$('mdl'))closeMdl();});
/* صور العملات: نلتقط فشل التحميل/نجاحه هنا بدل خصائص onerror داخل الوسوم
   (فحص واحد لكل القائمة، والصورة الفاشلة تُحذف نهائياً فلا تظهر مكسورة). */
(function(){
  var body=$('mktBody');if(!body)return;
  body.addEventListener('error',function(ev){
    var t=ev.target;
    if(t&&t.tagName==='IMG'&&t.classList&&t.classList.contains('coin-real-image'))t.style.visibility='hidden';
  },true);
})();
/* بدء افتراضي على العملات الرقمية إن لم توجد مفضلة + جلب المفضّلة من السيرفر */
(function(){
  var wantCat='';try{wantCat=new URLSearchParams(location.search).get('cat')||'';}catch(e){}
  if(wantCat==='fav'){var f=document.querySelector('.cat[data-c="fav"]');if(f)f.click();}
  else if(!FAVS.length){var c=document.querySelector('.cat[data-c="crypto"]');if(c)c.click();}else{$('subs').style.display='none';if(typeof syncBars==='function')syncBars();}
  syncFavs();
  document.addEventListener('visibilitychange',function(){if(!document.hidden)syncFavs();});
  window.addEventListener('focus',function(){syncFavs();});
})();
/* ===== محرّك التحديث الذكي (باندويث أقل، إحساس منصة عالمية) =====
   • قائمة السوق الكاملة (بحث/ترتيب/أزواج جديدة): مرّة كل 90 ثانية.
   • الأسعار الحيّة: فقط الصفوف الظاهرة على الشاشة (IntersectionObserver)،
     وتُحدَّث في مكانها بلا إعادة بناء → لا تختفي الأيقونات ولا تتغيّر الألوان.
   • العملات اللي تطلع من الشاشة تتوقّف أسعارها، واللي تدخل تتحرّك فوراً. */
var VIS=new Set(),_io=null,PRICE_MS=10000,LIST_MS=3600000;
function rowVisible(el){
 if(document.hidden||!el.getClientRects().length)return false;
 const r=el.getBoundingClientRect();let top=0,bottom=innerHeight;
 const nav=document.querySelector('.bnav');if(nav){const n=nav.getBoundingClientRect();if(n.bottom>0&&n.top<bottom)bottom=n.top;}
 if(!(r.bottom>top&&r.top<bottom&&r.right>0&&r.left<innerWidth))return false;
 for(let p=el.parentElement;p&&p!==document.body;p=p.parentElement){const c=getComputedStyle(p);if(/auto|scroll|hidden|clip/.test(c.overflowY)){const q=p.getBoundingClientRect();if(r.bottom<=q.top||r.top>=q.bottom)return false;}}
 return true;
}
function loadVisibleLogos(){
 if(document.hidden)return;
 document.querySelectorAll('#mktBody .mrow').forEach(el=>{if(!rowVisible(el))return;const img=el.querySelector('img[data-logo-src]');if(img){img.src=img.dataset.logoSrc;img.removeAttribute('data-logo-src');}});
}
function observeRows(){
 const body=$('mktBody');if(!body)return;
 if(!_io&&'IntersectionObserver' in window)_io=new IntersectionObserver(es=>{
  es.forEach(e=>{const sym=e.target.dataset.sym;if(e.isIntersecting&&rowVisible(e.target))VIS.add(sym);else VIS.delete(sym);});
  scheduleVisible();
 },{rootMargin:'0px',threshold:0});
 if(_io){_io.disconnect();body.querySelectorAll('.mrow,.fvg-card').forEach(el=>_io.observe(el));}
 VIS.clear();loadVisibleLogos();scheduleVisible();
}
function visibleList(){
 const body=$('mktBody');if(!body)return [];
 return Array.from(body.querySelectorAll('.mrow[data-sym],.fvg-card[data-sym]')).filter(rowVisible).map(el=>el.dataset.sym).slice(0,80);
}
function paintPrice(sym,price,pct){
  var body=$('mktBody');if(!body||!isFinite(price)||price<=0)return;
  var row=body.querySelector('[data-sym="'+sym+'"]');
  if(!row)return;
  var pxEl=row.querySelector('.mpx'),valueEl=pxEl?.querySelector('.price-value')||pxEl,prev=pxPrev[sym];
  if(pxEl){
    var item=ROWS.find(function(x){return x.sym===sym;})||{};var txt=priceText(item,price);if(valueEl.textContent!==txt)valueEl.textContent=txt;
    /* وميض ١٠ ثوانٍ عند الحركة فقط: صعد أخضر، نزل أحمر، ثم يرجع للون النص الطبيعي.
       نعيد تشغيل الومضة حتى لو تكرّر الاتجاه (سعر أعلى من آخر سعر) لنُظهر كل حركة. */
    var moved=prev!=null&&price!==prev;
    var want=(prev==null||price===prev)?'eq':(price>prev?'up':'dn');
    if(!pxEl.classList.contains(want)||(moved&&want!=='eq')){pxEl.classList.remove('up','dn','eq');void pxEl.offsetWidth;pxEl.classList.add(want);}
  }
  pxPrev[sym]=price;
  if(pct!=null&&isFinite(pct)){
    var pcEl=row.querySelector('.mpc');
    if(pcEl){var up=pct>=0;var t=(up?'+':'')+pct.toFixed(2)+'%';
      if(pcEl.textContent!==t)pcEl.textContent=t;
      if(pcEl.classList.contains('up')!==up){pcEl.classList.toggle('up',up);pcEl.classList.toggle('dn',!up);}}
  }
  if(row.classList.contains('fvg-card')&&pct!=null&&isFinite(pct)){var cEl=row.querySelector('.fvg-pc');if(cEl){var cup=pct>=0;cEl.className='fvg-pc '+(cup?'up':'dn');cEl.innerHTML='<i>'+(cup?'▲':'▼')+'</i> '+(cup?'+':'')+pct.toFixed(2)+'%';}}
  for(var j=0;j<ROWS.length;j++){if(ROWS[j].sym===sym){ROWS[j].price=price;if(pct!=null)ROWS[j].pct=pct;break;}}
  var updated=ROWS.find(function(x){return x.sym===sym;});var unit=row.querySelector('.price-unit');if(updated&&unit)unit.textContent=fiatText(updated);
}
var _tickBusy=false,marketPriceAt={},_priceTimer=null,_dueTimer=null,_scrollTimer=null,_priceController=null,_retryAt=0,_failures=0,_wakePending=false;
function scheduleVisible(){if(document.hidden)return;clearTimeout(_scrollTimer);_scrollTimer=setTimeout(()=>{loadVisibleLogos();tickVisible();},180);}
async function tickVisible(){
 if(document.hidden)return;
 if(_tickBusy){_wakePending=true;return;}
 loadVisibleLogos();if(Date.now()<_retryAt)return;
 let syms=visibleList().filter(s=>s.indexOf('/')<0);
 if(window.APX&&APX.cfg&&APX.cfg().enabled){if(syms.includes(APX.SYM)){const t=APX.ticker();paintPrice(APX.SYM,Number(APX.live()),Number(t.priceChangePercent)||0);}syms=syms.filter(s=>s!==APX.SYM);}
 syms=syms.filter(s=>!marketPriceAt[s]||Date.now()-marketPriceAt[s]>=PRICE_MS);
 if(!syms.length)return;
 _tickBusy=true;_wakePending=false;_priceController=new AbortController();const ctl=_priceController;
 const timeout=setTimeout(()=>ctl.abort(),12000);
 try{
  const r=await fetch(API_BASE+'/api/markets?symbols='+encodeURIComponent(syms.sort().join(',')),{headers:{Accept:'application/json'},cache:'no-cache',signal:ctl.signal});
  if(!r.ok)throw Error('HTTP '+r.status);const arr=await r.json();if(!Array.isArray(arr))throw Error('invalid_market_response');
  _failures=0;_retryAt=0;
  const shown=new Set(visibleList());
  arr.forEach(d=>{const sym=d.s||d.symbol;if(!syms.includes(sym))return;
   const p=Number(d.c??d.lastPrice);if(!Number.isFinite(p)||p<=0)return;
   const pct=Number(d.P??d.priceChangePercent);marketPriceAt[sym]=Date.now();
   if(document.hidden||!shown.has(sym))return;
   paintPrice(sym,p,Number.isFinite(pct)?pct:null);
   const item=ROWS.find(x=>x.sym===sym);if(item){if(d.q!=null)item.vol=Number(d.q)||0;item.updatedAt=d.updatedAt||item.updatedAt;}
   const row=Array.from($('mktBody').children).find(x=>x.dataset.sym===sym);const vol=row?.querySelector('.coin-volume bdi');if(vol&&item)vol.textContent=fmtVol(item.vol)+' '+item.quote;
  });
  checkAlerts();
 }catch(e){if(!document.hidden){_failures++;_retryAt=Date.now()+Math.min(60000,PRICE_MS*2**Math.min(_failures-1,3));}}
 finally{clearTimeout(timeout);_tickBusy=false;_priceController=null;if(!document.hidden){clearTimeout(_dueTimer);_dueTimer=setTimeout(tickVisible,Math.max(PRICE_MS,_retryAt-Date.now()));if(_wakePending)scheduleVisible();}}
}
function startPrices(){if(_priceTimer||document.hidden)return;_priceTimer=setInterval(tickVisible,PRICE_MS);scheduleVisible();}
function stopPrices(){clearInterval(_priceTimer);_priceTimer=null;clearTimeout(_dueTimer);clearTimeout(_scrollTimer);_priceController?.abort();}
(function boot(){
 poll();startPrices();
 setTimeout(pollAlertPrices,2500);setInterval(pollAlertPrices,15000);
 document.addEventListener('scroll',scheduleVisible,{passive:true,capture:true});window.addEventListener('resize',scheduleVisible,{passive:true});
 document.addEventListener('visibilitychange',()=>{if(document.hidden)stopPrices();else{poll();startPrices();}});
 window.addEventListener('pagehide',stopPrices);window.addEventListener('pageshow',startPrices);
 // Catalog: initial compact cached snapshot, then at most hourly while visible.
 setInterval(()=>{if(!document.hidden)poll();},LIST_MS);
 setInterval(function(){if(!document.hidden&&CAT==='fav')fvgUpdate();},3000);
})();
/* APX يتحرّك محلياً — نحدّث الظاهر فقط بلا سحب قائمة السوق */
(function(){
  var lastAt=0;
  if(window.APX&&APX.onChange){APX.onChange(function(){var now=Date.now();if(now-lastAt<PRICE_MS)return;lastAt=now;if(document.hidden)return;try{tickVisible();}catch(e){}try{checkAlerts();}catch(e){}});}
})();


(function(){
  if(window.__tabSwipe)return;window.__tabSwipe=1;
  var ROWS=[{box:'#subs',item:'.sub',act:'active',min:38},{box:'#cats',item:'.cat',act:'active',min:130}];
  var st=document.createElement('style');
  st.textContent='.sw-pulse{animation:swPulse .3s cubic-bezier(.22,.61,.36,1)}@keyframes swPulse{0%{transform:scale(.9)}60%{transform:scale(1.06)}100%{transform:scale(1)}}@media (prefers-reduced-motion:reduce){.sw-pulse{animation:none}}';
  document.head.appendChild(st);
  function list(r){
    var box=document.querySelector(r.box);
    if(!box||box.offsetParent===null)return [];
    return Array.prototype.slice.call(box.querySelectorAll(r.item||'*'));
  }
  function current(r){var els=list(r);for(var i=0;i<els.length;i++){if(els[i].classList.contains(r.act))return i;}return 0;}
  function pickRow(dx){
    var a=Math.abs(dx),cand=[];
    for(var i=0;i<ROWS.length;i++){var r=ROWS[i];if(a>=r.min&&list(r).length>1)cand.push(r);}
    cand.sort(function(x,y){return y.min-x.min;});
    return cand[0]||null;
  }
  function inRow(el){
    for(var i=0;i<ROWS.length;i++){try{if(el.closest(ROWS[i].box))return true;}catch(e){}}
    return false;
  }
  function blocked(el){
    if(!el||el.nodeType!==1)return true;
    if(document.querySelector('.sheet.show,.drawer.show,.mdl.on,.mdl.show'))return true;
    if(el.closest('input,textarea,select,canvas,[data-noswipe],[contenteditable="true"]'))return true;
    if(inRow(el))return false;
    for(var n=el;n&&n!==document.body;n=n.parentElement){
      var cs=window.getComputedStyle(n);
      if((cs.overflowX==='auto'||cs.overflowX==='scroll')&&n.scrollWidth>n.clientWidth+6)return true;
    }
    return false;
  }
  function fire(el){
    try{el.scrollIntoView({behavior:'smooth',block:'nearest',inline:'center'});}catch(e){}
    el.click();
    el.classList.remove('sw-pulse');void el.offsetWidth;el.classList.add('sw-pulse');
  }
  var sx=0,sy=0,active=false,locked=0;
  document.addEventListener('touchstart',function(e){
    if(e.touches.length!==1)return;
    if(blocked(e.target))return;
    var t=e.touches[0];sx=t.clientX;sy=t.clientY;active=true;locked=0;
  },{passive:true});
  document.addEventListener('touchmove',function(e){
    if(!active||!e.touches[0])return;
    var dx=e.touches[0].clientX-sx,dy=e.touches[0].clientY-sy;
    if(!locked){
      if(Math.abs(dx)>9&&Math.abs(dx)>Math.abs(dy)*1.15)locked=1;
      else if(Math.abs(dy)>9)locked=-1;
    }
    if(locked===1&&e.cancelable)e.preventDefault();
  },{passive:false});
  document.addEventListener('touchend',function(e){
    if(!active)return;active=false;
    if(locked!==1)return;
    var t=e.changedTouches&&e.changedTouches[0];if(!t)return;
    var dx=t.clientX-sx,dy=t.clientY-sy;
    if(Math.abs(dy)>Math.abs(dx)*0.85)return;
    var r=pickRow(dx);if(!r)return;
    var els=list(r),i=current(r),j=i+(dx>0?1:-1);
    if(j<0||j>=els.length)return;
    fire(els[j]);
    try{if(navigator.vibrate)navigator.vibrate(6);}catch(err){}
  },{passive:true});
})();


/* السحب للأعلى من حافة الأسفل يفتح «الساحة» كصفحة كاملة (مثل بينانس) */
(function(){
  var armed=false,sy=0;
  function open(){
    try{sessionStorage.setItem('sq_from','app');}catch(e){}
    document.documentElement.classList.add('sq-leaving');
    setTimeout(function(){location.href='square.html';},140);
  }
  document.addEventListener('touchstart',function(e){
    armed=false;
    if(e.touches.length!==1)return;
    if(e.touches[0].clientY<window.innerHeight-110)return;
    if(e.target.closest('input,textarea,select,canvas,[contenteditable="true"],[data-noswipe]'))return;
    armed=true;sy=e.touches[0].clientY;
  },{passive:true});
  document.addEventListener('touchmove',function(e){
    if(!armed||e.touches.length!==1)return;
    if(sy-e.touches[0].clientY>64){armed=false;open();}
  },{passive:true});
  document.addEventListener('touchend',function(){armed=false;},{passive:true});
})();

// Keep legacy modal interactions as regular event listeners.
document.addEventListener('click',function(e){var n=e.target.closest('[data-market-action]');if(!n)return;var d=n.dataset;switch(d.marketAction){case 'tf':openTf(d.value);break;case 'bet':openBet(d.value,d.side);break;case 'option':openOpt(d.side,Number(d.strike),Number(d.days));break;case 'asset':optAsset(d.value);break;case 'expiry':optExp(Number(d.value));break;case 'amount':mdlSet(Number(d.value));break;case 'confirm':mdlConfirm();break;case 'close':closeMdl();break;}});
// Space is an accessible alternative to Enter for selecting a pair.
$('mktBody').addEventListener('keydown',function(e){if(e.key===' '){var row=e.target.closest('.mrow[data-sym]');if(row){e.preventDefault();openMarketRow(row);}}});
