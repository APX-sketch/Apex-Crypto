
const $=id=>document.getElementById(id);
const fmt=(n,d=2)=>Number(n||0).toLocaleString('en-US',{minimumFractionDigits:d,maximumFractionDigits:d});
function toast(m){const t=$('toast');t.textContent=m;t.className='toast show';setTimeout(()=>t.className='toast',2400);}
function pdec(p){p=Math.abs(Number(p));if(!Number.isFinite(p)||p===0)return 2;return Math.max(2,Math.min(10,Math.ceil(-Math.log10(p))+3));}

/* ===== الإعدادات: كل الأسعار تُقرأ من سيرفرك (same-origin) ===== */
const API_BASE='';                 /* فارغ = نفس نطاق السيرفر */
const FEE_RATE=0.0005;             /* عمولة العقود = تيكر مثل بينانس 0.05% من القيمة الاسمية (notional) */
const SYMBOLS=[
  {s:'APXUSDT',b:'APX'},
  {s:'BTCUSDT',b:'BTC'},{s:'ETHUSDT',b:'ETH'},{s:'SOLUSDT',b:'SOL'},
  {s:'BNBUSDT',b:'BNB'},{s:'XRPUSDT',b:'XRP'}
];
const INTERVALS=['1m','5m','15m','1h','4h','1d'];
const LEVS=[1,2,5,10,20,50,100];

/* ===== آخر عملة فتحها المستخدم =====
   تُحفظ عند كل تبديل وتُفتح تلقائياً في المرة القادمة، والافتراضي BTC.
   ورابط ?symbol= القادم من صفحة الأسواق له الأولوية. */
function _lastSym(){try{return String(localStorage.getItem('apex_last_sym')||'').toUpperCase();}catch(e){return '';}}
function _saveSym(s){try{if(s)localStorage.setItem('apex_last_sym',String(s).toUpperCase());}catch(e){}}
function _pickStartSym(){
  var q='';
  try{q=(new URLSearchParams(location.search).get('symbol')||'').toUpperCase();}catch(e){}
  var want=q||_lastSym()||'BTCUSDT';
  var i=-1;
  for(var k=0;k<SYMBOLS.length;k++){if(SYMBOLS[k].s===want){i=k;break;}}
  if(i<0){SYMBOLS.unshift({s:want,b:want.replace(/USDT$/,'')});i=0;}
  _saveSym(SYMBOLS[i].s);
  return SYMBOLS[i];
}
let cur=_pickStartSym(), iv='15m', lev=10, mark=0;
let chartRequest=0;
const HISTORY_BARS=5000;
let chartFit=true;   /* true = اضبط العرض تلقائياً مرة واحدة فقط؛ غير ذلك نحافظ على تكبير المستخدم */

/* Read-only account evidence. No browser-authored settlement or local record deletion. */
function readSession(){try{return JSON.parse(localStorage.getItem('skygo_session')||'{}')||{};}catch(_){return {};}}
var FSESS=readSession(),FTOK=FSESS.token||'';
let wallet={},positions=[],history=[],pending=[],lockedMargin=0,uPnL=0,reservedMargin=0;
let feeTotal=0;var orderType='market',walletReady=false,_stSync=false;
function unavailable(){toast('لم تُنفّذ العملية: تسوية العقود على السيرفر موقوفة للمطابقة');}
function saveWallet(){}function pushWallet(){}function syncSeen(){}function savePos(){}function saveHist(){}function saveOrd(){}function addFee(){}function reportFee(){}
async function applyDelta(){unavailable();return false;}
function pushStateNow(){}function pushStateDebounced(){}
async function pullWallet(){return pullState();}
async function pullState(){
 if(!FTOK||_stSync)return;_stSync=true;
 try{var r=await fetch('/api/futures/reconciliation',{headers:{Authorization:'Bearer '+FTOK}});
  if(!r.ok)throw new Error(r.status===401?'انتهت الجلسة — سجّل الدخول مجدداً':'تعذّر قراءة السجل من السيرفر');
  var d=await r.json();if(!d.ok||String(d.accountId)!==String(FSESS.id||FSESS.uid))throw new Error('تعذّر مطابقة بيانات الحساب');
  wallet={};Object.entries(d.recordedFuturesBalances||{}).forEach(([k,v])=>{if(Number.isFinite(Number(v)))wallet[k]=Number(v);});walletReady=true;
  var old=d.legacyState||{};positions=Array.isArray(old.positions)?old.positions:[];pending=Array.isArray(old.pending)?old.pending:[];history=Array.isArray(old.history)?old.history:[];
  XFERS=Array.isArray(d.transactions)?d.transactions:[];
  $('futuresStatus').textContent='عرض السوق والسجلات فقط — التداول والتحويلات موقوفة لحين مطابقة الأرصدة. السجلات القديمة غير معتمدة للتسوية.';
  renderPositions();renderOrders();renderHistory();renderXfers();updateSummary();
 }catch(e){$('futuresStatus').textContent=e.message+' — لم تُعدّل أي صفقة أو رصيد.';}
 finally{_stSync=false;}
}
window.pullState=pullState;
/* ===== بناء التبويبات ===== */
$('symtabs').innerHTML=SYMBOLS.map((c,i)=>'<div class="symtab'+(c.s===cur.s?' on':'')+'" data-i="'+i+'">'+c.b+'<span style="opacity:.6;font-weight:600">/USDT</span></div>').join('');
$('symtabs').querySelectorAll('.symtab').forEach(el=>el.addEventListener('click',()=>{
  $('symtabs').querySelectorAll('.symtab').forEach(x=>x.classList.remove('on'));
  el.classList.add('on');cur=SYMBOLS[+el.dataset.i];_saveSym(cur.s);lastCandle=null;chartFit=true;$('chartLd').style.display='flex';refreshAll();updateSummary();
}));
$('ivbar').innerHTML=INTERVALS.map((v,i)=>'<div class="iv'+(v===iv?' on':'')+'" data-v="'+v+'">'+v+'</div>').join('');
$('ivbar').querySelectorAll('.iv').forEach(el=>el.addEventListener('click',()=>{
  $('ivbar').querySelectorAll('.iv').forEach(x=>x.classList.remove('on'));
  el.classList.add('on');iv=el.dataset.v;lastCandle=null;chartFit=true;$('chartLd').style.display='flex';loadKlines();
}));
$('levs').innerHTML=LEVS.map(v=>'<div class="lev'+(v===lev?' on':'')+'" data-v="'+v+'">'+v+'x</div>').join('');
$('levs').querySelectorAll('.lev').forEach(el=>el.addEventListener('click',()=>{
  $('levs').querySelectorAll('.lev').forEach(x=>x.classList.remove('on'));
  el.classList.add('on');lev=+el.dataset.v;$('levLbl').textContent=lev+'x';updateSummary();
}));
$('marginInp').addEventListener('input',updateSummary);

/* ===== بحث العملات ===== */
let allSyms=[];
async function loadSymbols(){
  try{const r=await fetch(API_BASE+'/api/exchangeInfo');if(!r.ok)throw 0;const d=await r.json();
    const arr=(d.symbols||[]).filter(s=>s.quoteAsset==='USDT'&&(!s.status||s.status==='TRADING'));
    allSyms=arr.map(s=>({s:s.symbol,b:s.baseAsset}));
  }catch(e){}
  if(!allSyms.length){allSyms=['BTC','ETH','SOL','BNB','XRP','DOGE','ADA','LINK','AVAX','MATIC','DOT','LTC','TRX','SHIB','ATOM','UNI','APT','ARB','OP','FIL','NEAR','INJ','SUI','PEPE','TON','ICP','ETC','XLM','HBAR','RNDR','FTM','SAND','AAVE','GALA','WLD'].map(b=>({s:b+'USDT',b:b}));}
  /* دائماً أضف عملة المنصّة APX في مقدّمة البحث */
  if(window.APX&&typeof APX.cfg==='function'&&APX.cfg().enabled&&!allSyms.some(x=>x.s===APX.SYM)){allSyms.unshift({s:APX.SYM,b:APX.BASE});}
}
function renderSearch(q){
  const box=$('sresults');q=(q||'').trim().toUpperCase();
  if(!q){box.classList.remove('on');box.innerHTML='';return;}
  const list=allSyms.filter(x=>x.b.indexOf(q)>=0||x.s.indexOf(q)>=0)
    .sort((a,b)=>(a.b.indexOf(q))-(b.b.indexOf(q))).slice(0,40);
  if(!list.length){box.innerHTML='<div class="sres-empty">لا توجد نتائج</div>';box.classList.add('on');return;}
  box.innerHTML=list.map(x=>'<div class="sres-item" data-s="'+x.s+'" data-b="'+x.b+'"><b>'+x.b+'<span class="q">/USDT</span></b><span class="px">›</span></div>').join('');
  box.classList.add('on');
  box.querySelectorAll('.sres-item').forEach(el=>el.addEventListener('click',()=>pickSearch(el.dataset.s,el.dataset.b)));
}
function pickSearch(s,b){
  cur={s:s,b:b};_saveSym(s);lastCandle=null;chartFit=true;
  $('coinSearch').value='';$('sresults').classList.remove('on');$('sresults').innerHTML='';
  $('symtabs').querySelectorAll('.symtab').forEach(x=>x.classList.remove('on'));
  /* إبراز التبويب المطابق إن وُجد */
  var _ti=-1;for(var _k=0;_k<SYMBOLS.length;_k++){if(SYMBOLS[_k].s===s){_ti=_k;break;}}
  if(_ti>=0){var _tb=$('symtabs').querySelector('.symtab[data-i="'+_ti+'"]');if(_tb){_tb.classList.add('on');try{_tb.scrollIntoView({inline:'center',block:'nearest'});}catch(e){}}}
  $('chartLd').style.display='flex';
  refreshAll();updateSummary();
}
function setupSearch(){
  loadSymbols();
  const inp=$('coinSearch');
  inp.addEventListener('input',()=>renderSearch(inp.value));
  inp.addEventListener('focus',()=>{if(inp.value)renderSearch(inp.value);});
  document.addEventListener('click',e=>{if(!$('searchWrap').contains(e.target))$('sresults').classList.remove('on');});
}
function setPct(p){const bal=wallet.USDT||0;$('marginInp').value=(bal*p).toFixed(2);updateSummary();}

/* ===== قراءة التيكر من السيرفر ===== */
async function loadTicker(){const tickerSymbol=cur.s;
  if(window.APX&&APX.is(cur.s)){
    var d=APX.ticker();
    var last=parseFloat(d.lastPrice),chg=parseFloat(d.priceChangePercent);
    var hi=parseFloat(d.highPrice),lo=parseFloat(d.lowPrice),vol=parseFloat(d.quoteVolume);
    mark=last;var up0=chg>=0,dd0=pdec(last);
    pxCache[cur.s]=last;tickCandle(last);
    var el0=$('lastPx');el0.textContent=fmt(last,dd0);el0.className='px '+(up0?'up':'dn');
    var c0=$('chg24');c0.textContent=(up0?'+':'')+chg.toFixed(2)+'%';c0.className='chg '+(up0?'up':'dn');
    var H0=(isFinite(hi)&&hi>0)?hi:dayHi,L0=(isFinite(lo)&&lo>0)?lo:dayLo;
    $('hi24').textContent=H0>0?fmt(H0,dd0):'--';$('lo24').textContent=L0>0?fmt(L0,dd0):'--';
    $('vol24').textContent=vol>0?(vol/1e6).toFixed(1)+'M':'--';
    updateSummary();renderPositions();checkOrders();return;
  }
  try{
    const r=await fetch(API_BASE+'/api/ticker?symbol='+cur.s,{headers:{'Accept':'application/json'}});
    if(!r.ok)throw 0;const d=await r.json();if(tickerSymbol!==cur.s)return;
    const last=parseFloat(d.lastPrice!=null?d.lastPrice:d.c);
    const chg=parseFloat(d.priceChangePercent!=null?d.priceChangePercent:d.P);
    const hi=parseFloat(d.highPrice!=null?d.highPrice:d.h);
    const lo=parseFloat(d.lowPrice!=null?d.lowPrice:d.l);
    const vol=parseFloat(d.quoteVolume!=null?d.quoteVolume:d.q);
    mark=last;const up=chg>=0,dd=pdec(last);
    pxCache[cur.s]=last;
    tickCandle(last);
    const el=$('lastPx');el.textContent=fmt(last,dd);el.className='px '+(up?'up':'dn');
    const c=$('chg24');c.textContent=(up?'+':'')+chg.toFixed(2)+'%';c.className='chg '+(up?'up':'dn');
    let H=(isFinite(hi)&&hi>0)?hi:dayHi,L=(isFinite(lo)&&lo>0)?lo:dayLo;
    $('hi24').textContent=H>0?fmt(H,dd):'--';$('lo24').textContent=L>0?fmt(L,dd):'--';
    $('vol24').textContent=vol>0?(vol/1e6).toFixed(1)+'M':'--';
    updateSummary();renderPositions();checkOrders();
  }catch(e){}
}

/* ===== شارت TradingView (lightweight-charts) — بيانات حية من سيرفرك ===== */
let lwChart=null,candleSeries=null,lastCandle=null;
let dayHi=0,dayLo=0,pxCache={};
let ma7=null,ma25=null,ma99=null,volChart=null,volSeries=null;
function initChart(){
  const el=$('chart');el.innerHTML='';
  if(typeof LightweightCharts==='undefined'){$('chartLd').textContent='تعذّر تحميل مكتبة الرسم (/lib/lightweight-charts.js)';return;}
  lwChart=LightweightCharts.createChart(el,{
    width:el.clientWidth,height:(el.clientHeight||300),
    layout:{background:{type:'solid',color:'#0e1621'},textColor:'#a7b2c2',fontFamily:'Segoe UI'},
    grid:{vertLines:{color:'#1b2735'},horzLines:{color:'#1b2735'}},
    rightPriceScale:{borderColor:'#1b2735'},
    timeScale:{borderColor:'#1b2735',timeVisible:true,secondsVisible:false,barSpacing:7,minBarSpacing:1,rightOffset:3},
    handleScale:{mouseWheel:true,pinch:true},handleScroll:{mouseWheel:true,pressedMouseMove:true,horzTouchDrag:true,vertTouchDrag:false},
    crosshair:{mode:1},localization:{locale:'en-US'}
  });
  candleSeries=lwChart.addCandlestickSeries({upColor:'#0ecb81',downColor:'#f6465d',borderUpColor:'#0ecb81',borderDownColor:'#f6465d',wickUpColor:'#0ecb81',wickDownColor:'#f6465d'});
  ma7=lwChart.addLineSeries({color:'#e0a615',lineWidth:1,priceLineVisible:false,crosshairMarkerVisible:false,lastValueVisible:false});
  ma25=lwChart.addLineSeries({color:'#2f83fb',lineWidth:1,priceLineVisible:false,crosshairMarkerVisible:false,lastValueVisible:false});
  ma99=lwChart.addLineSeries({color:'#e256c9',lineWidth:1,priceLineVisible:false,crosshairMarkerVisible:false,lastValueVisible:false});
  const vp=$('volpane');
  if(vp){vp.innerHTML='';vp.style.height='90px';
    volChart=LightweightCharts.createChart(vp,{width:vp.clientWidth,height:90,
      layout:{background:{type:'solid',color:'#0e1621'},textColor:'#a7b2c2',fontFamily:'Segoe UI'},
      grid:{vertLines:{color:'transparent'},horzLines:{color:'#1b2735'}},
      rightPriceScale:{borderColor:'#1b2735'},timeScale:{visible:false,borderColor:'#1b2735'},crosshair:{mode:0}});
    volSeries=volChart.addHistogramSeries({priceFormat:{type:'volume'},priceScaleId:''});
    volSeries.priceScale().applyOptions({scaleMargins:{top:0.2,bottom:0}});
    lwChart.timeScale().subscribeVisibleLogicalRangeChange(r=>{if(r&&volChart)volChart.timeScale().setVisibleLogicalRange(r);});
  }
  new ResizeObserver(()=>{if(lwChart&&el)lwChart.applyOptions({width:el.clientWidth||300,height:el.clientHeight||300});if(volChart&&vp)volChart.applyOptions({width:vp.clientWidth});}).observe(el);
  try{apxChartTheme();}catch(e){}
}
function apxIsLight(){try{return (window.APEX_I18N&&APEX_I18N.theme?APEX_I18N.theme():(document.documentElement.getAttribute('data-theme')||'dark'))==='light';}catch(e){return false;}}
function apxC(n){var l=apxIsLight();
  var D={gold:'#e0a615',blue:'#2f83fb',pink:'#e256c9',purple:'#c99bff',green:'#0ecb81',red:'#f6465d'};
  var L={gold:'#b57e00',blue:'#1769e0',pink:'#b81fa0',purple:'#7c3aed',green:'#0a9d63',red:'#d22f46'};
  return (l?L:D)[n]||D[n];}
function apxVol(up){var l=apxIsLight();
  if(l)return up?'rgba(10,157,99,.62)':'rgba(210,47,70,.62)';
  return up?'rgba(14,203,129,.5)':'rgba(246,70,93,.5)';}
function apxRecolorLegend(){try{var ml=document.querySelector('.malegend');if(!ml)return;var sp=ml.querySelectorAll('span');var cc=[apxC('gold'),apxC('blue'),apxC('pink')];for(var i=0;i<sp.length&&i<3;i++){sp[i].style.color=cc[i];var ic=sp[i].querySelector('i');if(ic)ic.style.background=cc[i];}}catch(e){}}
function apxChartTheme(mode){
  try{ mode = mode || (window.APEX_I18N && APEX_I18N.theme ? APEX_I18N.theme() : (document.documentElement.getAttribute('data-theme')||'dark')); }catch(e){ mode='dark'; }
  var light = mode==='light';
  var bg   = light ? '#ffffff' : '#0e1621';
  var txt  = light ? '#5c6675' : '#a7b2c2';
  var grid = light ? '#eceff4' : '#1b2735';
  var bord = light ? '#dde3ec' : '#1b2735';
  try{ if(lwChart) lwChart.applyOptions({layout:{background:{type:'solid',color:bg},textColor:txt},grid:{vertLines:{color:grid},horzLines:{color:grid}},rightPriceScale:{borderColor:bord},timeScale:{borderColor:bord},crosshair:{vertLine:{color:light?'#9aa4b2':'#4a5563',labelBackgroundColor:light?'#5c6675':'#2b3139'},horzLine:{color:light?'#9aa4b2':'#4a5563',labelBackgroundColor:light?'#5c6675':'#2b3139'}}}); }catch(e){}
  try{ if(volChart) volChart.applyOptions({layout:{background:{type:'solid',color:bg},textColor:txt},grid:{vertLines:{color:'transparent'},horzLines:{color:grid}},rightPriceScale:{borderColor:bord},timeScale:{borderColor:bord}}); }catch(e){}
  try{ if(ma7) ma7.applyOptions({color:apxC('gold')}); }catch(e){}
  try{ if(ma25) ma25.applyOptions({color:apxC('blue')}); }catch(e){}
  try{ if(ma99) ma99.applyOptions({color:apxC('pink')}); }catch(e){}
  try{ if(volSeries&&window.lastKRaw&&lastKRaw.length) volSeries.setData(lastKRaw.map(function(k){return {time:Math.floor(k[0]/1000),value:+k[5],color:apxVol(+k[4]>=+k[1])};})); }catch(e){}
  apxRecolorLegend();
}
window.addEventListener('apextheme',function(ev){ try{ apxChartTheme(ev&&ev.detail&&ev.detail.mode); }catch(e){} });
function toggleChartMax(btn){
  var w=btn.closest('.chartwrap');var on=w.classList.toggle('max');
  document.body.style.overflow=on?'hidden':'';
  setTimeout(function(){
    var el=$('chart');if(lwChart&&el)lwChart.applyOptions({width:el.clientWidth,height:(el.clientHeight||300)});
    var vp=$('volpane');if(volChart&&vp)volChart.applyOptions({width:vp.clientWidth});
    /* Fullscreen keeps the user's zoom instead of fitting all history. */
  },260);
}
window.toggleChartMax=toggleChartMax;
function sma(arr,p){const o=[];for(let i=0;i<arr.length;i++){if(i<p-1)continue;let s=0;for(let j=i-p+1;j<=i;j++)s+=arr[j].close;o.push({time:arr[i].time,value:s/p});}return o;}
async function loadKlines(){
  if(!candleSeries){setTimeout(loadKlines,600);return;}
  const request=++chartRequest,symbol=cur.s,interval=iv;
  var _apxPending=!!(window.APX&&APX.is(cur.s)&&typeof APX.klinesReady==='function'&&!APX.klinesReady(iv));
  try{
    let raw;
    if(window.APX&&APX.is(cur.s)){raw=APX.klines(interval,HISTORY_BARS);}
    else{const r=await fetch(API_BASE+'/api/klines?symbol='+symbol+'&interval='+interval+'&limit='+HISTORY_BARS,{headers:{'Accept':'application/json'}});
    if(!r.ok)throw 0;raw=await r.json();}
    if(request!==chartRequest||cur.s!==symbol||iv!==interval)return;
    if(!Array.isArray(raw)||!raw.length)throw new Error('empty_history');
    raw=Array.from(new Map(raw.filter(k=>Array.isArray(k)&&k.length>=6&&k.slice(0,6).every(v=>v!==null&&v!==''&&Number.isFinite(Number(v)))).map(k=>[Number(k[0]),k])).values()).sort((a,b)=>Number(a[0])-Number(b[0]));
    if(!raw.length)throw new Error('empty_history');
    const data=raw.map(k=>({time:Math.floor(k[0]/1000),open:+k[1],high:+k[2],low:+k[3],close:+k[4]}));
    try{dayHi=Math.max.apply(null,data.map(c=>c.high));dayLo=Math.min.apply(null,data.map(c=>c.low));}catch(e){}
    /* احفظ تكبير المستخدم الحالي قبل إعادة ضبط البيانات حتى لا يرجع الشارت لحجمه */
    var _savedRange=null;
    try{if(!chartFit&&lwChart)_savedRange=lwChart.timeScale().getVisibleLogicalRange();}catch(e){}
    candleSeries.setData(data);lastCandle=data[data.length-1];
    ma7.setData(sma(data,7));ma25.setData(sma(data,25));ma99.setData(sma(data,99));
    window.lastKRaw=raw;
    if(volSeries)volSeries.setData(raw.map(k=>({time:Math.floor(k[0]/1000),value:+k[5],color:apxVol(+k[4]>=+k[1])})));
    /* ثبّت التكبير: اضبط العرض مرة واحدة فقط، وبعدها حافظ على تكبير المستخدم */
    if(chartFit){const count=Math.max(25,Math.min(100,Math.floor((($('chart').clientWidth||390)-65)/7)));lwChart.timeScale().setVisibleLogicalRange({from:data.length-count,to:data.length+2});chartFit=false;}
    else if(_savedRange){try{lwChart.timeScale().setVisibleLogicalRange(_savedRange);}catch(e){}}
    $('chartLd').style.display='none';
    /* أول فتح لـAPX: شموع السيرفر تصل غير متزامنة — أعد التحميل لحين وصولها */
    if(_apxPending){setTimeout(()=>{if(request===chartRequest&&symbol===cur.s&&interval===iv)loadKlines();},700);}
  }catch(e){if(request!==chartRequest||symbol!==cur.s||interval!==iv)return;$('chartLd').textContent='تعذّر جلب الشموع — جارٍ إعادة المحاولة';setTimeout(()=>{if(request===chartRequest&&symbol===cur.s&&interval===iv)loadKlines();},4000);}
}
/* تحديث حي: حرّك الشمعة الأخيرة مع كل سعر جديد من سيرفرك */
function tickCandle(price){
  if(!candleSeries||!lastCandle||!isFinite(price))return;
  lastCandle.close=price;
  if(price>lastCandle.high)lastCandle.high=price;
  if(price<lastCandle.low)lastCandle.low=price;
  if(price>dayHi)dayHi=price;if(!dayLo||price<dayLo)dayLo=price;
  candleSeries.update(lastCandle);
}
/* كل فترة نعيد قراءة آخر شمعتين من سيرفرك لالتقاط شمعة جديدة */
async function syncLastCandles(){
  if(!candleSeries||!lastCandle)return;
  const tailSymbol=cur.s,tailInterval=iv;
  try{let raw;
    if(window.APX&&APX.is(cur.s)){raw=APX.klines(iv,2);}
    else{const r=await fetch(API_BASE+'/api/klines?symbol='+cur.s+'&interval='+iv+'&limit=2',{headers:{'Accept':'application/json'}});
    if(!r.ok)return;raw=await r.json();}
    if(tailSymbol!==cur.s||tailInterval!==iv||!lastCandle||!Array.isArray(raw))return;
    raw.forEach(k=>{const c={time:Math.floor(k[0]/1000),open:+k[1],high:+k[2],low:+k[3],close:+k[4]};if(c.time>=lastCandle.time){candleSeries.update(c);lastCandle=c;if(volSeries)volSeries.update({time:c.time,value:+k[5],color:apxVol(c.close>=c.open)});}});
  }catch(e){}
}
window.addEventListener('resize',()=>{if(lwChart)lwChart.applyOptions({width:$('chart').clientWidth});});
/* ===== دفتر الأوامر من السيرفر ===== */
async function loadDepth(){const depthSymbol=cur.s;
  try{
    let d;
    if(window.APX&&APX.is(cur.s)){d=APX.depth(8);}
    else{const r=await fetch(API_BASE+'/api/depth?symbol='+cur.s+'&limit=8',{headers:{'Accept':'application/json'}});
    if(!r.ok)throw 0;d=await r.json();}
    if(depthSymbol!==cur.s)return;
    const dd=pdec(mark||1);
    const asks=(d.asks||[]).slice(0,7),bids=(d.bids||[]).slice(0,7);
    const amax=Math.max(...asks.map(a=>+a[1]),1),bmax=Math.max(...bids.map(b=>+b[1]),1);
    $('asks').innerHTML=asks.map(a=>'<div class="row ask"><span class="bar" style="width:'+(+a[1]/amax*100)+'%"></span><span class="p">'+fmt(+a[0],dd)+'</span><span>'+(+a[1]).toFixed(3)+'</span></div>').join('');
    $('bids').innerHTML=bids.map(b=>'<div class="row bid"><span class="bar" style="width:'+(+b[1]/bmax*100)+'%"></span><span class="p">'+fmt(+b[0],dd)+'</span><span>'+(+b[1]).toFixed(3)+'</span></div>').join('');
  }catch(e){}
}

/* ===== ملخص الصفقة (الحجم + العمولة + التصفية) ===== */
function updateSummary(){
  const m=parseFloat($('marginInp').value)||0;
  const notional=m*lev;
  $('notional').textContent=fmt(notional,2)+' USDT';
  if(mark&&lev){
    const dd=pdec(mark);
    $('liqPx').textContent='غير متاح — التسوية موقوفة';
  }else{$('liqPx').textContent='--';}
  $('fbal').textContent=walletReady?fmt(wallet.USDT||0,2):'--';
}
/* الرصيد الظاهر = حقوق الملكية = (المتاح) + (الهامش المحجوز) + (الربح/الخسارة غير المحقق).
   هيك فتح الصفقة لا يُنقِص الرصيد الظاهر، بل يتحرك مع ربح/خسارة الصفقة.
   المتاح (availBal) = رصيد العقود الحر الذي يمكن تحويله للفوري أو فتح صفقات جديدة به. */
function updateBalanceDisplay(){
 $('fbal').textContent=walletReady?fmt(wallet.USDT||0,2):'--';
 if($('availBal'))$('availBal').textContent='غير معتمد';if($('lockBal'))$('lockBal').textContent='غير معتمد';
}
function openPos(){unavailable();}function closePos(){unavailable();}function partialClose(){unavailable();}
function openTpSlSheet(){unavailable();}function clearTpSl(){unavailable();}function saveTpSl(){unavailable();}function confirmTpSl(){unavailable();}
function openLevSheet(){unavailable();}function confirmLev(){unavailable();}function setLevUI(){}function stepLev(){}function onLevRange(){}
function cancelOrder(){unavailable();}async function checkOrders(){}
function openCloseSheet(){unavailable();}function setClosePct(){}function stepClosePct(){}function onCloseRange(){}function confirmClose(){unavailable();}function closeAll(){unavailable();}
function openModal(id){var e=$(id);if(e)e.classList.add('show');}function closeModal(id){var e=$(id);if(e)e.classList.remove('show');}
function setOrderType(t){orderType=t;$('otMarket').classList.toggle('on',t==='market');$('otLimit').classList.toggle('on',t==='limit');$('limitFld').style.display=t==='limit'?'':'none';}
function switchPane(id,btn){document.querySelectorAll('.ppane').forEach(e=>e.style.display='none');var p=$(id);if(p)p.style.display='';document.querySelectorAll('.ptabs .ptab,.ptabs .ptab-ic').forEach(e=>e.classList.remove('on'));if(btn)btn.classList.add('on');}
function evidenceList(id,rows,kind){
 var body=$(id);if(!body)return;body.replaceChildren();
 if(!rows.length){var empty=document.createElement('div');empty.className='empty';empty.textContent=walletReady?'لا توجد سجلات محفوظة':'جارٍ قراءة السجل من السيرفر…';body.append(empty);return;}
 rows.slice(0,100).forEach(p=>{if(!p||typeof p!=='object')return;
  var card=document.createElement('div');card.className='pos';var title=document.createElement('b');title.textContent=String(p.sym||p.b||'سجل قديم')+' · '+kind;card.append(title);
  var note=document.createElement('div');note.className='empty';note.textContent='سجل قديم غير معتمد للتسوية — لا يمثل صفقة فعالة مؤكدة';card.append(note);
  var grid=document.createElement('div');grid.className='grid';
  [['الاتجاه',p.side],['الرافعة',p.lev],['الهامش المسجل',p.margin],['سعر الدخول/التنفيذ',p.entry??p.limit??p.px],['القيمة المسجلة',p.notional],['الوقت',p.t?new Date(Number(p.t)).toLocaleString('ar'):'--']].forEach(([k,v])=>{var cell=document.createElement('div');cell.className='c';var key=document.createElement('div');key.className='k';key.textContent=k;var value=document.createElement('div');value.className='val';value.textContent=v==null?'--':String(v);cell.append(key,value);grid.append(cell);});card.append(grid);body.append(card);
 });
}
async function renderPositions(){$('posCount').textContent=positions.length;lockedMargin=0;uPnL=0;if($('posSummary'))$('posSummary').replaceChildren();evidenceList('posList',positions,'سجل صفقات');updateBalanceDisplay();}
function renderOrders(){if($('ordCount'))$('ordCount').textContent=pending.length;evidenceList('ordList',pending,'سجل أوامر');}
function renderHistory(){evidenceList('histList',history,'سجل تاريخي');}

/* ===== سجل التحويلات (Transaction History) + تنبيه عند نجاح تحويل جديد) ===== */
var XFERS=[];var _xferSeen=null;var _xferInit=false;
function fmtTime(t){var d=new Date(t);return d.toLocaleString('en-GB',{hour:'2-digit',minute:'2-digit',day:'2-digit',month:'2-digit'});}
function renderXfers(){
  var body=$('xferList');if(!body)return;
  var list=XFERS.filter(function(t){return t&&t.type==='transfer_internal';});
  var cnt=$('xferCount');if(cnt)cnt.textContent=list.length;
  if(!list.length){body.innerHTML='<div class="empty">لا توجد عمليات تحويل بعد</div>';return;}
  body.innerHTML=list.slice(0,20).map(function(t){
    var toFut=(t.to==='futures')||(t.direction==='spot_to_futures');
    var cls=toFut?'in':'out';var arrow=toFut?'↓':'↑';
    var title=toFut?'تحويل إلى العقود':'تحويل إلى الفوري';
    var cur=String(t.currency||'USDT');var amt=Number(t.amount||0);
    return '<div class="xitem"><div class="l"><span class="ar '+cls+'">'+arrow+'</span>'+
      '<div class="tx"><b>'+title+'</b><span>'+fmtTime(t.t||t.time||t.ts||Date.now())+'</span></div></div>'+
      '<div class="r '+cls+'">'+(toFut?'+':'-')+fmt(amt,cur==='USDT'?2:6)+' '+cur+'</div></div>';
  }).join('');
}
async function pullXfers(){return pullState();}
/* ===== التحديث الدوري ===== */
function refreshAll(){loadTicker();loadKlines();loadDepth();}
function init(){
  $('levLbl').textContent=lev+'x';
  updateSummary();renderPositions();renderHistory();renderOrders();renderXfers();initChart();setupSearch();refreshAll();
  /* توفير باندويث: كان السعر كل 1.5ث والعمق كل 2.5ث — صار 6ث/6ث + توقّف عند الإخفاء */
  setInterval(function(){if(!document.hidden)loadTicker();},6000);
  setInterval(function(){if(!document.hidden)loadDepth();},6000);
  setInterval(function(){if(!document.hidden)loadKlines();},60000);
  setInterval(function(){if(!document.hidden)syncLastCandles();},15000);
}
init();
/* تحديث فوري للعقود عند تغيّر سعر APX من لوحة الأدمن */
if(window.APX&&APX.onChange){APX.onChange(function(){try{if(APX.is(cur.s))refreshAll();}catch(e){}});}

/* Read-only account refresh */
if(FTOK){pullState();setInterval(()=>{if(!document.hidden)pullState();},20000);document.addEventListener('visibilitychange',()=>{if(!document.hidden)pullState();});}
