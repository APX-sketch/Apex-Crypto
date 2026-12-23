
const $=id=>document.getElementById(id);
const API_BASE='';                 /* فارغ = نفس نطاق سيرفرك */
const FEE_RATE=0.001;              /* عمولة التداول 0.10% (نفس عمولة بينانس) على كل شراء/بيع */
const SYMBOLS=[
  {s:'APXUSDT',b:'APX'},
  {s:'BTCUSDT',b:'BTC'},{s:'ETHUSDT',b:'ETH'},{s:'BNBUSDT',b:'BNB'},{s:'SOLUSDT',b:'SOL'},
  {s:'XRPUSDT',b:'XRP'},{s:'ADAUSDT',b:'ADA'},{s:'DOGEUSDT',b:'DOGE'},{s:'TRXUSDT',b:'TRX'},
  {s:'AVAXUSDT',b:'AVAX'},{s:'DOTUSDT',b:'DOT'},{s:'LINKUSDT',b:'LINK'},{s:'MATICUSDT',b:'MATIC'},
  {s:'LTCUSDT',b:'LTC'},{s:'BCHUSDT',b:'BCH'},{s:'NEARUSDT',b:'NEAR'},{s:'UNIUSDT',b:'UNI'},
  {s:'ATOMUSDT',b:'ATOM'},{s:'XLMUSDT',b:'XLM'},{s:'ETCUSDT',b:'ETC'},{s:'FILUSDT',b:'FIL'},
  {s:'APTUSDT',b:'APT'},{s:'ARBUSDT',b:'ARB'},{s:'OPUSDT',b:'OP'},{s:'INJUSDT',b:'INJ'},
  {s:'SUIUSDT',b:'SUI'},{s:'SHIBUSDT',b:'SHIB'},{s:'PEPEUSDT',b:'PEPE'},{s:'WLDUSDT',b:'WLD'},
  {s:'AAVEUSDT',b:'AAVE'},{s:'SANDUSDT',b:'SAND'},{s:'MANAUSDT',b:'MANA'},{s:'AXSUSDT',b:'AXS'},
  {s:'FTMUSDT',b:'FTM'},{s:'GALAUSDT',b:'GALA'},{s:'RUNEUSDT',b:'RUNE'},{s:'ALGOUSDT',b:'ALGO'},
  {s:'EGLDUSDT',b:'EGLD'},{s:'FLOWUSDT',b:'FLOW'},{s:'CHZUSDT',b:'CHZ'},{s:'CRVUSDT',b:'CRV'},
  {s:'SNXUSDT',b:'SNX'},{s:'GRTUSDT',b:'GRT'},{s:'ENSUSDT',b:'ENS'},{s:'DYDXUSDT',b:'DYDX'},
  {s:'LDOUSDT',b:'LDO'},{s:'IMXUSDT',b:'IMX'},{s:'RNDRUSDT',b:'RNDR'},{s:'SEIUSDT',b:'SEI'},
  {s:'TIAUSDT',b:'TIA'},{s:'JUPUSDT',b:'JUP'},{s:'PYTHUSDT',b:'PYTH'},{s:'ORDIUSDT',b:'ORDI'}
];
const INTERVALS=['1m','5m','15m','1h','4h','1d'];
const QUOTES=['USDT','USDC','FDUSD','BUSD','TUSD','BTC','ETH','BNB'];
const COIN_NAMES={APX:'Apex Coin',BTC:'Bitcoin',ETH:'Ethereum',SOL:'Solana',BNB:'BNB',XRP:'XRP',ADA:'Cardano',DOGE:'Dogecoin',TRX:'TRON',AVAX:'Avalanche',DOT:'Polkadot',LINK:'Chainlink',MATIC:'Polygon',LTC:'Litecoin',BCH:'Bitcoin Cash',NEAR:'NEAR Protocol',UNI:'Uniswap',ATOM:'Cosmos',XLM:'Stellar',ETC:'Ethereum Classic',FIL:'Filecoin',APT:'Aptos',ARB:'Arbitrum',OP:'Optimism',INJ:'Injective',SUI:'Sui',SHIB:'Shiba Inu',PEPE:'Pepe',WLD:'Worldcoin',AAVE:'Aave',SAND:'The Sandbox',MANA:'Decentraland',AXS:'Axie Infinity',FTM:'Fantom',GALA:'Gala',RUNE:'THORChain',ALGO:'Algorand',EGLD:'MultiversX',FLOW:'Flow',CHZ:'Chiliz',CRV:'Curve DAO',SNX:'Synthetix',GRT:'The Graph',ENS:'Ethereum Name Service',DYDX:'dYdX',LDO:'Lido DAO',IMX:'Immutable',RNDR:'Render',SEI:'Sei',TIA:'Celestia',JUP:'Jupiter',PYTH:'Pyth Network',ORDI:'ORDI',USDC:'USD Coin',FDUSD:'First Digital USD'};
function coinName(b){return COIN_NAMES[String(b||'').toUpperCase()]||String(b||'');}
function updatePairSub(){var el=$('pairSub');if(el)el.textContent=coinName(cur.b);if(typeof window!=='undefined'&&window.refreshFav)window.refreshFav();}
function splitSym(sym){for(const q of QUOTES){if(sym.endsWith(q)&&sym.length>q.length)return{base:sym.slice(0,-q.length),quote:q};}return{base:sym,quote:'USDT'};}
function quoteCcy(){return cur.q||splitSym(cur.s).quote||'USDT';}
let lastTickPx=null;/* آخر سعر لتلوين التحديث */
let cur=SYMBOLS[0], iv='15m', mark=0, side='buy', otype='limit';
let chartLoadId=0;
const CHART_HISTORY_BARS=500;
const CHART_DEFAULT_SPACING=7;
let chartFit=true;   /* true = اضبط العرض تلقائياً مرة واحدة (أول تحميل/تبديل زوج أو مدة)؛ غير ذلك نحافظ على تكبير المستخدم */

/* ===== المحفظة (السيرفر هو المصدر الموثوق، مع نسخة محلية لكل حساب) ===== */
/* ===== وضع الزائر: التداول يُعرض كاملاً، لكن الشراء/البيع يطلب تسجيل الدخول ===== */
var GUEST_MODE=(function(){try{var x=JSON.parse(localStorage.getItem('skygo_session')||'null');return !(x&&x.token)&&!localStorage.getItem('apex_token');}catch(e){return true;}})();
function guestGo(to){location.href=(to||'login.html')+'?next='+encodeURIComponent('trading.html');}
function needLogin(){guestGo('login.html');}
(function(){
  if(!GUEST_MODE)return;
  document.addEventListener('DOMContentLoaded',function(){
    var row=document.getElementById('buySellRow');if(row)row.style.display='none';
    var g=document.getElementById('guestTradeBtn');if(g)g.style.display='block';
    // أي زر شراء/بيع آخر في الصفحة (الشبكة/الأوامر) يوجّه لتسجيل الدخول
    document.querySelectorAll('[onclick*="openSheet(\'buy\')"],[onclick*="openSheet(\'sell\')"]').forEach(function(b){
      b.setAttribute('onclick','needLogin()');
    });
    var ub=document.getElementById('usdtBal');if(ub)ub.textContent='—';
  });
})();
window.needLogin=needLogin;window.guestGo=guestGo;
var TSESS=JSON.parse(localStorage.getItem('skygo_session')||'{}');
var TOK=TSESS.token||localStorage.getItem('apex_token')||'';
function _uid(e){var h=0;e=(e||'').toLowerCase();for(var i=0;i<e.length;i++){h=(h*31+e.charCodeAt(i))>>>0;}return (100000000+(h%900000000));}
function WKEY(){return 'skygo_wallet_'+_uid(TSESS.email);}
/* ===== المفضلة: مخزَّنة بنفس مفتاح وصيغة صفحة الأسواق (مصفوفة رموز) ===== */
function FAVKEY(){return 'apex_favs_'+_uid(TSESS.email);}
function loadFavArr(){try{return JSON.parse(localStorage.getItem(FAVKEY())||'[]')||[];}catch(e){return [];}}
function isFav(sym){return loadFavArr().indexOf(sym)>=0;}
function setFav(sym,on){var a=loadFavArr();var i=a.indexOf(sym);if(on&&i<0)a.push(sym);else if(!on&&i>=0)a.splice(i,1);try{localStorage.setItem(FAVKEY(),JSON.stringify(a));}catch(e){}}
function loadWallet(){var w=localStorage.getItem(WKEY());if(w){try{return JSON.parse(w);}catch(e){}}
  var init={USDT:0,ETH:0,BTC:0,BNB:0,SOL:0,XRP:0};localStorage.setItem(WKEY(),JSON.stringify(init));return init;}
/* ===== التداول الافتراضي (Demo) — محفظة وهمية معزولة تماماً ===== */
var DEMO=!GUEST_MODE&&localStorage.getItem('apex_demo')==='1';
function DWKEY(){return 'apex_demo_wallet_'+_uid(TSESS.email);}
function loadDemoWallet(){var w=localStorage.getItem(DWKEY());if(w){try{return JSON.parse(w);}catch(e){}}
  var init={USDT:50000,BTC:0,ETH:0,BNB:0,SOL:0,XRP:0};localStorage.setItem(DWKEY(),JSON.stringify(init));return init;}
function useServer(){return TOK && !DEMO;}
let wallet=GUEST_MODE?{USDT:0,BTC:0,ETH:0,BNB:0,SOL:0,XRP:0}:(DEMO?loadDemoWallet():loadWallet());
function saveWallet(){localStorage.setItem(DEMO?DWKEY():WKEY(),JSON.stringify(wallet));}
/* السيرفر هو مصدر الحقيقة للرصيد. نبثّ "نبضة" فقط (دون إرسال الرصيد) حتى تبقى
   حالة "نشط" دقيقة أثناء التصفّح، ونعكس الرصيد المعتمد من السيرفر محلياً. */
function mirrorBalances(b){if(DEMO)return;if(!b)return;for(var k in wallet){wallet[k]=0;}for(var k2 in b){wallet[String(k2).toUpperCase()]=Number(b[k2])||0;}saveWallet();if(typeof updateBalDisplay==='function')updateBalDisplay();}
function heartbeat(){if(!TOK)return;try{fetch('/api/wallet/sync',{method:'POST',headers:{'Content-Type':'application/json','Authorization':'Bearer '+TOK}}).then(function(r){return r.ok?r.json():null;}).then(function(d){if(d&&d.balances)mirrorBalances(d.balances);}).catch(function(){});}catch(e){}}
function pushWallet(){heartbeat();}
function syncSeen(){heartbeat();}
/* يطبّق تغييرات الرصيد (موجب/سالب) على السيرفر جمعياً ثم يعكس الناتج المعتمد.
   التحديث المحلي المتفائل يكون قد طُبّق من المُستدعي قبل النداء. الضيف (بلا توكن)
   يكتفي بالحفظ المحلي. */
async function applyDelta(deltas){if(!ApexGuest.verified())return false;if(DEMO){saveWallet();return true;}try{var r=await fetch('/api/wallet/apply',{method:'POST',headers:{'Content-Type':'application/json','Authorization':'Bearer '+TOK},body:JSON.stringify({deltas:deltas||{}})});if(r.ok){var d=await r.json();if(d&&d.balances)mirrorBalances(d.balances);if(d&&d.locked)mirrorLocked(d.locked);return true;}}catch(e){}saveWallet();return false;}
async function pullWallet(){if(!TOK)return;try{var r=await fetch('/api/wallet/me',{headers:{'Authorization':'Bearer '+TOK}});if(!r.ok)return;var d=await r.json();mirrorBalances(d.balances||{});mirrorLocked(d.locked||{});}catch(e){}}
function bal(c){return +(wallet[c]||0);}
/* الرصيد المحجوز (موجود بالمحفظة لكن غير قابل للتصرّف حتى يُفكّ الأمر) */
var lockedMap={};
function mirrorLocked(l){if(DEMO)return;lockedMap={};for(var k in (l||{})){lockedMap[String(k).toUpperCase()]=Number(l[k])||0;}if(typeof updateBalDisplay==='function')updateBalDisplay();}
function lockedOf(c){return +(lockedMap[c]||0);}
/* الرصيد المتاح للتداول = الإجمالي − المحجوز */
function avail(c){var v=bal(c)-lockedOf(c);return v>0?v:0;}
/* للضيوف: احسب المحجوز محلياً من الأوامر المعلّقة */
function recomputeLocalLocked(){if(useServer())return;var m={};for(var i=0;i<pendingOrders.length;i++){var o=pendingOrders[i];var c,a;if(o.type==='tpsl'||o.side==='sell'){c=o.b;a=o.q;}else{c=o.qc||'USDT';a=o.p*o.q*(1+FEE_RATE);}c=String(c).toUpperCase();m[c]=(m[c]||0)+a;}lockedMap=m;}
let feeTotal=GUEST_MODE?0:parseFloat(localStorage.getItem('apex_fees_collected')||'0');
function addFee(f){feeTotal+=f;localStorage.setItem('apex_fees_collected',feeTotal.toFixed(8));const ft=$('feeTotal');if(ft)ft.textContent=fmt(feeTotal,2)+' USDT';reportFee(f,'spot');}
/* يُبلّغ السيرفر بقيمة العمولة ليُحوّلها إلى حساب عمولات المنصة (منفصل عن أرصدة المستخدمين) */
function reportFee(f,src){if(DEMO||!TOK||!(f>0))return;try{fetch('/api/wallet/fee',{method:'POST',headers:{'Content-Type':'application/json','Authorization':'Bearer '+TOK},body:JSON.stringify({amount:f,currency:'USDT',source:src||'spot'})}).catch(function(){});}catch(e){}}
function loadHist(){return JSON.parse(localStorage.getItem(HKEY())||'[]');}
function HKEY(){return 'skygo_hist_'+_uid(TSESS.email);}
function saveHist(h){localStorage.setItem(HKEY(),JSON.stringify(h.slice(0,60)));}
let history=GUEST_MODE?[]:loadHist();
let statsFromTicker=false;
/* الأوامر المعلّقة (Limit) — مفصولة لكل حساب على حدة (لا تتسرّب بين الحسابات) */
function PKEY(){return 'skygo_pending_'+_uid(TSESS.email);}
function loadPend(){return JSON.parse(localStorage.getItem(PKEY())||'[]');}
function savePend(){localStorage.setItem(PKEY(),JSON.stringify(pendingOrders));}
let pendingOrders=GUEST_MODE?[]:loadPend();

/* ===== أدوات ===== */
function fmt(n,d){n=+n;if(!isFinite(n))return'0';return n.toLocaleString('en-US',{minimumFractionDigits:d,maximumFractionDigits:d});}
function pdec(p){if(window.APX&&typeof cur!=='undefined'&&APX.is(cur.s))return 6;p=Math.abs(+p);if(!isFinite(p)||p===0)return 2;if(p>=1000)return 2;if(p>=1)return 3;if(p>=0.1)return 4;if(p>=0.01)return 5;if(p>=0.001)return 6;if(p>=0.0001)return 7;return 8;}
function qdec(){return cur.s==='BTCUSDT'?5:(cur.s==='ETHUSDT'?4:(mark<1?1:3));}
function toast(m){const t=$('toast');t.textContent=m;t.classList.add('on');clearTimeout(t._t);t._t=setTimeout(()=>t.classList.remove('on'),2200);}
function setConn(live){var _d=$('dot');if(_d)_d.classList.toggle('live',live);var _c=$('connT');if(_c)_c.textContent=live?'متصل':'إعادة اتصال...';}

/* ===== التبويبات ===== */
function buildTabs(){
  var _st=$('symtabs');if(_st)_st.innerHTML=SYMBOLS.map((x,i)=>`<div class="symtab ${x.s===cur.s?'on':''}" data-i="${i}" onclick="pickSym(this)">${x.b}/${x.q||splitSym(x.s).quote}</div>`).join('');
  $('ivtabs').innerHTML=INTERVALS.map(v=>`<div class="ivtab ${v===iv?'on':''}" data-v="${v}" onclick="pickIv(this)">${v}</div>`).join('');
}
function pickSym(el){applySymByIndex(+el.dataset.i);}
function applySymByIndex(i){
  if(i<0||i>=SYMBOLS.length)return;
  cur=SYMBOLS[i];saveLastSym(cur.s);mark=0;lastTickPx=null;tape=[];lastCandle=null;lastKRaw=null;lastKData=null;if($('tape'))$('tape').innerHTML='';
  [].slice.call(document.querySelectorAll('.symtab')).forEach(function(x){x.classList.toggle('on',+x.dataset.i===i);});
  $('pairName').innerHTML=cur.b+'<small>/'+quoteCcy()+'</small>';updatePairSub();$('chartLd').style.display='flex';statsFromTicker=false;$('hi').textContent='--';$('lo').textContent='--';$('vol').textContent='--';
  var on=document.querySelector('.symtab.on');if(on&&on.scrollIntoView)on.scrollIntoView({inline:'center',block:'nearest'});
  mktTr={sym:'',at:0,rows:[]};netState={sym:'',rows:null,err:false,busy:false,internal:false,at:0};if(curMkt==='trades'||curMkt==='grid'){setTimeout(function(){try{renderMkt();}catch(e){}},0);}
  chartFit=true;stopFeed();startFeed();loadKlines();updateBalDisplay();renderPending();if(typeof loadPerf==='function')loadPerf();if(typeof aiReset==='function'){aiReset();if($('aiChat')&&$('aiChat').classList.contains('on'))openAiChat();}
  if(typeof curCView!=='undefined'&&curCView!=='price'){try{switchCView(curCView);}catch(e){}}}
function pickIv(el){[...document.querySelectorAll('.ivtab')].forEach(x=>x.classList.remove('on'));el.classList.add('on');iv=el.dataset.v;$('chartLd').style.display='flex';lastCandle=null;lastKRaw=null;lastKData=null;chartFit=true;loadKlines();}

/* ===== التغذية الحية من سيرفرك ===== */
let timers=[];
const publicFlights=new Map(),publicFresh=new Map(),publicRetry=new Map();
async function publicRead(kind,url,symbol,interval,ttl=10000){
 if(document.hidden||cur.s!==symbol||(interval&&iv!==interval))return null;
 const key=kind+'|'+symbol+'|'+(interval||'');if(publicFlights.has(key))return publicFlights.get(key).promise;
 if(Date.now()<(publicRetry.get(key)||0))return null;const cached=publicFresh.get(key);if(cached&&Date.now()-cached.at<ttl)return cached.data;
 const ctl=new AbortController(),timeout=setTimeout(()=>ctl.abort(),12000);
 const promise=(async()=>{try{const r=await fetch(url,{headers:{Accept:'application/json'},signal:ctl.signal,cache:'no-cache'});if(!r.ok)throw Error('HTTP '+r.status);const data=await r.json();publicFresh.set(key,{at:Date.now(),data});publicRetry.delete(key);if(publicFresh.size>80)publicFresh.delete(publicFresh.keys().next().value);return data;}catch(e){if(e.name!=='AbortError')publicRetry.set(key,Date.now()+30000);return null;}finally{clearTimeout(timeout);publicFlights.delete(key);}})();publicFlights.set(key,{ctl,promise});return promise;
}
function abortPublic(){for(const f of publicFlights.values())f.ctl.abort();}
function chartVisible(){const el=$('chart');if(!el||document.hidden||!el.getClientRects().length)return false;const r=el.getBoundingClientRect();return r.bottom>0&&r.top<innerHeight&&r.right>0&&r.left<innerWidth;}
function bookVisible(){const el=$('sheet');if(el?.classList.contains('on'))return true;const book=$('mkBook'),depth=$('mkDepth');return [book,depth].some(e=>{if(!e||!e.getClientRects().length)return false;const r=e.getBoundingClientRect();return r.bottom>0&&r.top<innerHeight;});}

function stopFeed(){timers.forEach(t=>clearInterval(t));timers=[];abortPublic();if(historyController)historyController.abort();clearTimeout(historyRetryTimer);}
function startFeed(){if(document.hidden||timers.length)return;pollTicker();if(bookVisible())pollDepth();
  /* توفير باندويث (حد Render 5GB): فترات أطول + توقّف عند إخفاء التبويب.
     كان: عمق 2.5ث، تايمر 5ث، شموع 5ث — صار: 5ث / 10ث / 15ث */
  timers.push(setInterval(function(){if(!document.hidden)pollTicker();},10000));
  timers.push(setInterval(function(){if(!document.hidden&&bookVisible())pollDepth();},10000));
  timers.push(setInterval(function(){if(chartVisible())syncLastCandles();},15000));
  /* عملة APX: تحديث السعر والشمعة كل 3 ثوانٍ (حركة هادئة) */
  timers.push(setInterval(function(){if(!document.hidden&&window.APX&&APX.is(cur.s)){updateTicker(APX.ticker());}},1000));
  /* سجل عمليات APX المباشر (Order History) — تحديث دوري من السيرفر */
  timers.push(setInterval(function(){if(document.hidden)return;if(window.APX&&APX.is(cur.s)&&typeof loadApxOrders==='function')loadApxOrders();},10000));
  /* مراقبة أوامر APX المعلّقة دائماً (حتى وأنت على زوج آخر) */
  timers.push(setInterval(checkApxPending,2000));
  timers.push(setInterval(function(){if(!document.hidden&&bookVisible()&&window.APX&&APX.is(cur.s))pollDepth();},1000));
  timers.push(setInterval(function(){if(!document.hidden&&curMkt==='trades'&&!(window.APX&&APX.is(cur.s)))loadMktTrades();},6000));
  timers.push(setInterval(function(){if(!document.hidden&&curMkt==='grid')loadNetworks();},120000));}
async function pollTicker(){
  if(document.hidden)return;const requestedSymbol=cur.s;
  if(window.APX&&APX.is(cur.s)){updateTicker(APX.ticker());setConn(!!APX.cfg().asOf&&Date.now()-APX.cfg().asOf<=30000);return;}
  try{const d=await publicRead('ticker',API_BASE+'/api/ticker?symbol='+requestedSymbol,requestedSymbol,null);if(!d||document.hidden||cur.s!==requestedSymbol)return;updateTicker(d);setConn(true);}catch(e){setConn(false);}
}
function updateTicker(d){
  const last=parseFloat(d.lastPrice!=null?d.lastPrice:d.c);
  const chg=parseFloat(d.priceChangePercent!=null?d.priceChangePercent:(d.P||0));
  if(!isFinite(last))return;mark=last;lastUp=chg>=0;applyPriceFormat(last);tickCandle(last);
  const dd=pdec(last),up=chg>=0;
  /* وميض السعر حسب اتجاه التحديث: أخضر إن ارتفع/أحمر إن نزل/أبيض إن ثبت */
  const dir=lastTickPx==null?'eq':(last>lastTickPx?'up':(last<lastTickPx?'dn':'eq'));lastTickPx=last;
  const pe=$('price');pe.textContent=fmt(last,dd);
  pe.classList.remove('fl-up','fl-dn','fl-eq');void pe.offsetWidth;pe.classList.add('fl-'+dir);
  $('chg').textContent=(up?'+':'')+chg.toFixed(2)+'%';$('chg').className='chg '+(up?'up':'down');
  if(d.highPrice!=null||d.h!=null){const hi=parseFloat(d.highPrice!=null?d.highPrice:d.h);if(isFinite(hi)){$('hi').textContent=fmt(hi,dd);statsFromTicker=true;}}
  if(d.lowPrice!=null||d.l!=null){const lo=parseFloat(d.lowPrice!=null?d.lowPrice:d.l);if(isFinite(lo))$('lo').textContent=fmt(lo,dd);}
  const qv=parseFloat(d.quoteVolume!=null?d.quoteVolume:(d.q!=null?d.q:NaN));
  if(isFinite(qv)&&qv>0){$('vol').textContent=(qv>=1e9?(qv/1e9).toFixed(2)+'B':qv>=1e6?(qv/1e6).toFixed(2)+'M':qv>=1e3?(qv/1e3).toFixed(2)+'K':qv.toFixed(0))+' '+quoteCcy();statsFromTicker=true;}
  else{const bv=parseFloat(d.volume!=null?d.volume:(d.v!=null?d.v:NaN));if(isFinite(bv)&&bv>0)$('vol').textContent=fmt(bv,0)+' '+cur.b;}
  checkPending(last);
  if(typeof checkAlerts==='function')checkAlerts(cur.s,last);
}
let tape=[],lastBook=null,lastUp=true;
let lwChart=null,candleSeries=null,lastCandle=null;
let ma7=null,ma25=null,ma99=null,volChart=null,volSeries=null;
let rsiChart=null,rsiSeries=null,rsiHi=null,rsiLo=null;
let lastKData=null,lastKRaw=null,ovSeries=[],subSeries=[];
let curOverlay='MA',curSub='RSI',curMkt='book';
var symTick={};

/* ===== دفتر الأوامر ===== */
async function pollDepth(){
  if(document.hidden||!bookVisible())return;const requestedSymbol=cur.s;
  if(window.APX&&APX.is(cur.s)){const sym=cur.s;const book=await publicRead('depth',API_BASE+'/api/apx/depth?limit=20',sym,null);if(!book||document.hidden||cur.s!==sym)return;lastBook=book;if($('sheet').classList.contains('on'))renderBook();if(typeof renderMkt==='function'&&(curMkt==='book'||curMkt==='depth'))renderMkt();return;}
  try{const d=await publicRead('depth',API_BASE+'/api/depth?symbol='+requestedSymbol+'&limit=12',requestedSymbol,null);if(!d||document.hidden||cur.s!==requestedSymbol)return;lastBook=d;if($('sheet').classList.contains('on'))renderBook();if(typeof renderMkt==='function'&&(curMkt==='book'||curMkt==='depth'))renderMkt();}catch(e){}
}
function renderBook(){
  const notice=$('apxSheetSimNotice');if(notice){var ntxt=apxDepthNotice();notice.hidden=!(window.APX&&APX.is(cur.s))||!ntxt;notice.textContent=ntxt;}
  if(!lastBook||!lastBook.asks)return;const dd=pdec(mark);
  const asks=lastBook.asks.slice(0,5).reverse(),bids=lastBook.bids.slice(0,5);
  const maxQ=Math.max(...asks.concat(bids).map(x=>+x[1]))||1;
  const row=(x,cls)=>`<div class="brow ${cls}" data-book-price="${(+x[0])}"><span class="bg" style="width:${(+x[1]/maxQ*100).toFixed(0)}%"></span><span class="bp">${fmt(+x[0],dd)}</span><span class="bq">${fmt(+x[1],4)}</span></div>`;
  $('book').innerHTML=asks.map(a=>row(a,'ask')).join('')+`<div class="bmid ${lastUp?'up':''}">${fmt(mark,dd)}</div>`+bids.map(b=>row(b,'bid')).join('');
  renderRatio();
}
/* نسبة المشترين (طلبات الشراء) مقابل البائعين (طلبات البيع) من عمق السوق */
function renderRatio(){
  if(!lastBook||!lastBook.bids||!lastBook.asks)return;
  var tb=0,ta=0;lastBook.bids.forEach(function(x){tb+=+x[1];});lastBook.asks.forEach(function(x){ta+=+x[1];});
  var tot=tb+ta;var bp=tot>0?(tb/tot*100):50;var sp=100-bp;
  if($('buyPct')){$('buyPct').textContent=bp.toFixed(2)+'%';$('sellPct').textContent=sp.toFixed(2)+'%';
    $('rbuyFill').style.width=bp+'%';$('rsellFill').style.width=sp+'%';}
}
function fillPrice(p){if(otype==='limit'){$('inPrice').value=p;recalc('price');}}

/* ===== السجل العام (شريط التداولات الحي) ===== */
function pushTape(){
  /* أُوقف توليد "تداولات" عشوائية: أي رقم يُعرض هنا يجب أن يكون تنفيذاً حقيقياً مسجّلاً على السيرفر. */
  return;
}
function addTape(x){
  tape.unshift(x);if(tape.length>40)tape.pop();renderTape();
}
function timeStr(ts){const d=new Date(ts);const p=n=>(n<10?'0':'')+n;return p(d.getHours())+':'+p(d.getMinutes())+':'+p(d.getSeconds());}
function renderTape(){
  const dd=pdec(mark);
  var _tp=$('tape');if(_tp){_tp.innerHTML=tape.map(x=>`<div class="taperow ${x.mine?'mine':''}"><span class="p ${x.buy?'up':'down'}">${fmt(x.p,dd)}</span><span>${fmt(x.q,qdec())}${x.mine?' <span class=\"mtag\">أنت</span>':''}</span><span>${fmt(x.p*x.q,2)}</span><span class="t">${timeStr(x.t)}</span></div>`).join('');}
  if(typeof renderMkt==='function'&&curMkt==='trades')renderMkt();
}

/* ===== شارت TradingView (lightweight-charts) — بيانات حية من سيرفرك ===== */
function initChart(){
  const el=$('chart');el.innerHTML='';
  if(typeof LightweightCharts==='undefined'){$('chartLd').textContent='تعذّر تحميل مكتبة الرسم (/lib/lightweight-charts.js)';return;}
  lwChart=LightweightCharts.createChart(el,{
    width:el.clientWidth,height:(el.clientHeight||300),
    layout:{background:{type:'solid',color:'#12161c'},textColor:'#a7b2c2',fontFamily:'Segoe UI'},
    grid:{vertLines:{color:'#1f2731'},horzLines:{color:'#1f2731'}},
    rightPriceScale:{borderColor:'#1f2731'},
    timeScale:{borderColor:'#1f2731',timeVisible:true,secondsVisible:false,barSpacing:CHART_DEFAULT_SPACING,minBarSpacing:1,rightOffset:3},
    handleScale:{mouseWheel:true,pinch:true,axisPressedMouseMove:true},
    handleScroll:{mouseWheel:true,pressedMouseMove:true,horzTouchDrag:true,vertTouchDrag:false},
    crosshair:{mode:1},localization:{locale:'en-US'}
  });
  candleSeries=lwChart.addCandlestickSeries({upColor:'#0ecb81',downColor:'#f6465d',borderUpColor:'#0ecb81',borderDownColor:'#f6465d',wickUpColor:'#0ecb81',wickDownColor:'#f6465d'});
  applyPriceFormat(mark);
  ma7=lwChart.addLineSeries({color:'#e0a615',lineWidth:1,priceLineVisible:false,crosshairMarkerVisible:false,lastValueVisible:false});
  ma25=lwChart.addLineSeries({color:'#2f83fb',lineWidth:1,priceLineVisible:false,crosshairMarkerVisible:false,lastValueVisible:false});
  ma99=lwChart.addLineSeries({color:'#e256c9',lineWidth:1,priceLineVisible:false,crosshairMarkerVisible:false,lastValueVisible:false});
  const vp=$('volpane');
  if(vp){vp.innerHTML='';vp.style.height='70px';
    volChart=LightweightCharts.createChart(vp,{width:vp.clientWidth,height:70,
      layout:{background:{type:'solid',color:'#12161c'},textColor:'#a7b2c2',fontFamily:'Segoe UI'},
      grid:{vertLines:{color:'transparent'},horzLines:{color:'#1f2731'}},
      rightPriceScale:{borderColor:'#1f2731'},timeScale:{visible:false,borderColor:'#1f2731'},crosshair:{mode:0}});
    volSeries=volChart.addHistogramSeries({priceFormat:{type:'volume'},priceScaleId:''});
    volSeries.priceScale().applyOptions({scaleMargins:{top:0.2,bottom:0}});
    lwChart.timeScale().subscribeVisibleLogicalRangeChange(rr=>{if(rr&&volChart)volChart.timeScale().setVisibleLogicalRange(rr);if(rr&&rsiChart)rsiChart.timeScale().setVisibleLogicalRange(rr);});
  }
  const rp=$('rsipane');
  if(rp){rp.innerHTML='';
    rsiChart=LightweightCharts.createChart(rp,{width:rp.clientWidth,height:72,
      layout:{background:{type:'solid',color:'#12161c'},textColor:'#a7b2c2',fontFamily:'Segoe UI'},
      grid:{vertLines:{color:'transparent'},horzLines:{color:'transparent'}},
      rightPriceScale:{borderColor:'#1f2731'},timeScale:{visible:false,borderColor:'#1f2731'},crosshair:{mode:1}});
    rsiSeries=rsiChart.addLineSeries({color:'#c99bff',lineWidth:1,priceLineVisible:false,lastValueVisible:true});
    rsiSeries.applyOptions({autoscaleInfoProvider:()=>({priceRange:{minValue:0,maxValue:100}})});
    rsiHi=rsiChart.addLineSeries({color:'rgba(246,70,93,.4)',lineWidth:1,lineStyle:2,priceLineVisible:false,lastValueVisible:false,crosshairMarkerVisible:false});
    rsiLo=rsiChart.addLineSeries({color:'rgba(14,203,129,.4)',lineWidth:1,lineStyle:2,priceLineVisible:false,lastValueVisible:false,crosshairMarkerVisible:false});
  }
  new ResizeObserver(()=>{if(lwChart)lwChart.applyOptions({width:el.clientWidth,height:(el.clientHeight||300)});if(volChart&&vp)volChart.applyOptions({width:vp.clientWidth});if(rsiChart&&rp)rsiChart.applyOptions({width:rp.clientWidth});}).observe(el);
  initDraw();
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
function apxChartTheme(mode){
  try{ mode = mode || (window.APEX_I18N && APEX_I18N.theme ? APEX_I18N.theme() : (document.documentElement.getAttribute('data-theme')||'dark')); }catch(e){ mode='dark'; }
  var light = mode==='light';
  var bg   = light ? '#ffffff' : '#12161c';
  var txt  = light ? '#5c6675' : '#a7b2c2';
  var grid = light ? '#eceff4' : '#1f2731';
  var bord = light ? '#dde3ec' : '#1f2731';
  try{ if(lwChart) lwChart.applyOptions({layout:{background:{type:'solid',color:bg},textColor:txt},grid:{vertLines:{color:grid},horzLines:{color:grid}},rightPriceScale:{borderColor:bord},timeScale:{borderColor:bord},crosshair:{vertLine:{color:light?'#9aa4b2':'#4a5563',labelBackgroundColor:light?'#5c6675':'#2b3139'},horzLine:{color:light?'#9aa4b2':'#4a5563',labelBackgroundColor:light?'#5c6675':'#2b3139'}}}); }catch(e){}
  try{ if(volChart) volChart.applyOptions({layout:{background:{type:'solid',color:bg},textColor:txt},grid:{vertLines:{color:'transparent'},horzLines:{color:grid}},rightPriceScale:{borderColor:bord},timeScale:{borderColor:bord}}); }catch(e){}
  try{ if(rsiChart) rsiChart.applyOptions({layout:{background:{type:'solid',color:bg},textColor:txt},grid:{vertLines:{color:'transparent'},horzLines:{color:'transparent'}},rightPriceScale:{borderColor:bord},timeScale:{borderColor:bord}}); }catch(e){}
  try{ if(rsiSeries) rsiSeries.applyOptions({color:apxC('purple')}); }catch(e){}
  try{ if(ma7) ma7.applyOptions({color:apxC('gold')}); if(ma25) ma25.applyOptions({color:apxC('blue')}); if(ma99) ma99.applyOptions({color:apxC('pink')}); }catch(e){}
  try{ if(volSeries&&typeof lastKRaw!=='undefined'&&lastKRaw){ volSeries.setData(lastKRaw.map(function(k){return {time:Math.floor(k[0]/1000),value:+k[5],color:apxVol(+k[4]>=+k[1])};})); } }catch(e){}
  try{ if(typeof applyOverlay==='function') applyOverlay(); }catch(e){}
  try{ if(typeof applySub==='function') applySub(); }catch(e){}
}
window.addEventListener('apextheme',function(ev){ try{ apxChartTheme(ev&&ev.detail&&ev.detail.mode); }catch(e){} });
function toggleChartMax(btn){
  var w=btn.closest('.chartwrap');var on=w.classList.toggle('max');
  document.body.style.overflow=on?'hidden':'';
  if(on){
    try{var rq=w.requestFullscreen||w.webkitRequestFullscreen||w.msRequestFullscreen;if(rq)rq.call(w).catch(function(){});}catch(e){}
    try{if(screen.orientation&&screen.orientation.lock)screen.orientation.lock('landscape').catch(function(){});}catch(e){}
  }else{
    try{if(document.fullscreenElement&&document.exitFullscreen)document.exitFullscreen().catch(function(){});}catch(e){}
    try{if(screen.orientation&&screen.orientation.unlock)screen.orientation.unlock();}catch(e){}
  }
  resizeCharts();setTimeout(resizeCharts,260);setTimeout(resizeCharts,650);
}
function resizeCharts(){
  var el=$('chart');if(lwChart&&el)lwChart.applyOptions({width:el.clientWidth,height:(el.clientHeight||300)});
  var vp=$('volpane');if(volChart&&vp)volChart.applyOptions({width:vp.clientWidth});
  var rp=$('rsipane');if(rsiChart&&rp)rsiChart.applyOptions({width:rp.clientWidth});
}
window.addEventListener('orientationchange',function(){setTimeout(resizeCharts,300);});
window.addEventListener('resize',function(){if(document.querySelector('.chartwrap.max'))resizeCharts();});
document.addEventListener('fullscreenchange',function(){var w=document.querySelector('.chartwrap.max');if(!document.fullscreenElement&&w){w.classList.remove('max');document.body.style.overflow='';}setTimeout(resizeCharts,200);});
/* ===== أدوات الرسم على الشارت ===== */
var _drawMode=null,_drawPend=null,_drawPrice=[],_drawLines=[];
function setDraw(m,btn){
  var tb=$('chartTools');if(!tb)return;
  var btns=tb.querySelectorAll('button[data-dm]');
  if(_drawMode===m){_drawMode=null;_drawPend=null;btns.forEach(function(b){b.classList.remove('on');});return;}
  _drawMode=m;_drawPend=null;
  btns.forEach(function(b){b.classList.toggle('on',b.getAttribute('data-dm')===m);});
  try{if(lwChart)lwChart.applyOptions({handleScroll:false,handleScale:false});}catch(e){}
}
function endDraw(){_drawMode=null;_drawPend=null;var tb=$('chartTools');if(tb)tb.querySelectorAll('button[data-dm]').forEach(function(b){b.classList.remove('on');});try{if(lwChart)lwChart.applyOptions({handleScroll:true,handleScale:true});}catch(e){}}
function clearDraw(){
  _drawPrice.forEach(function(pl){try{candleSeries.removePriceLine(pl);}catch(e){}});_drawPrice=[];
  _drawLines.forEach(function(s){try{lwChart.removeSeries(s);}catch(e){}});_drawLines=[];
  endDraw();
}
function initDraw(){
  if(!lwChart||!candleSeries)return;
  lwChart.subscribeClick(function(param){
    if(!_drawMode||_drawMode==='clear')return;
    if(!param.point||param.time==null)return;
    var price=candleSeries.coordinateToPrice(param.point.y);
    if(price==null||!isFinite(price))return;
    if(_drawMode==='hline'){
      var pl=candleSeries.createPriceLine({price:price,color:'#e0a615',lineWidth:1,lineStyle:0,axisLabelVisible:true,title:''});
      _drawPrice.push(pl);endDraw();
    }else if(_drawMode==='trend'){
      if(!_drawPend){_drawPend={time:param.time,value:price};}
      else{
        var a=_drawPend,b={time:param.time,value:price};if(a.time===b.time){return;}
        var pts=(a.time<b.time)?[a,b]:[b,a];
        var s=lwChart.addLineSeries({color:'#2f83fb',lineWidth:2,priceLineVisible:false,lastValueVisible:false,crosshairMarkerVisible:false});
        s.setData(pts);_drawLines.push(s);endDraw();
      }
    }else if(_drawMode==='fib'){
      if(!_drawPend){_drawPend={time:param.time,value:price};}
      else{
        var hi=Math.max(_drawPend.value,price),lo=Math.min(_drawPend.value,price),df=hi-lo;
        [0,0.236,0.382,0.5,0.618,0.786,1].forEach(function(r){
          var pr=hi-df*r;var pl=candleSeries.createPriceLine({price:pr,color:'rgba(224,166,21,.6)',lineWidth:1,lineStyle:2,axisLabelVisible:true,title:(r*100).toFixed(1)+'%'});_drawPrice.push(pl);
        });endDraw();
      }
    }
  });
}
window.setDraw=setDraw;window.clearDraw=clearDraw;
window.toggleChartMax=toggleChartMax;
/* ضبط دقة محور السعر حسب حجم السعر حتى لا يظهر 0.00 للعملات الصغيرة */
function applyPriceFormat(p){
  if(!candleSeries)return;var d=pdec(p||mark||lastTickPx||1);
  try{candleSeries.applyOptions({priceFormat:{type:'price',precision:d,minMove:Math.pow(10,-d)}});}catch(e){}
}
function sma(arr,p){const o=[];for(let i=0;i<arr.length;i++){if(i<p-1)continue;let s=0;for(let j=i-p+1;j<=i;j++)s+=arr[j].close;o.push({time:arr[i].time,value:s/p});}return o;}
/* RSI(14) بطريقة Wilder */
function rsi(arr,p){const o=[];if(arr.length<=p)return o;let g=0,l=0;
  for(let i=1;i<=p;i++){const d=arr[i].close-arr[i-1].close;if(d>=0)g+=d;else l-=d;}
  let ag=g/p,al=l/p;o.push({time:arr[p].time,value:al===0?100:100-100/(1+ag/al)});
  for(let i=p+1;i<arr.length;i++){const d=arr[i].close-arr[i-1].close;const gg=d>0?d:0,ll=d<0?-d:0;
    ag=(ag*(p-1)+gg)/p;al=(al*(p-1)+ll)/p;o.push({time:arr[i].time,value:al===0?100:100-100/(1+ag/al)});}
  return o;}
let historyLoading=false,historyController=null,historyRetryTimer=null,historyFailures=0,historyEnded=false,historyChart=null,historyGesture=0,historyConsumed=0,historyPageKey='',historySeriesKey='';
function bindHistory(){if(!lwChart||historyChart===lwChart)return;historyChart=lwChart;
 const wrap=$('chart');['wheel','touchstart','pointerdown'].forEach(type=>wrap?.addEventListener(type,()=>{historyGesture++;},{passive:true}));
 lwChart.timeScale().subscribeVisibleLogicalRangeChange(range=>{if(!range||range.from>25||historyGesture===historyConsumed||historyLoading||!chartVisible()||!lastKRaw?.length||historyEnded)return;historyConsumed=historyGesture;loadKlines(true);});
}
async function loadKlines(older=false){
  if(document.hidden||!chartVisible())return;
  const seriesKey=cur.s+'|'+iv;if(historySeriesKey!==seriesKey){historyController?.abort();historyLoading=false;historyEnded=false;historyPageKey='';historySeriesKey=seriesKey;}
  if(historyLoading||(older&&(!lastKRaw?.length||historyEnded)))return;
  const endTime=older?Number(lastKRaw[0][0])-1:null,pageKey=seriesKey+'|'+(endTime??'latest');
  if(older&&historyPageKey===pageKey)return;historyLoading=true;historyController=new AbortController();const requestController=historyController;const historyTimeout=setTimeout(()=>requestController.abort(),15000);

  if(!candleSeries){historyLoading=false;clearTimeout(historyTimeout);return;}
  const requestId=++chartLoadId,requestedSymbol=cur.s,requestedInterval=iv;
  if(!older)statsFromTicker=false;
  try{let raw;
    {const route=window.APX&&APX.is(requestedSymbol)?'/api/apx/klines':'/api/klines';const r=await fetch(API_BASE+route+'?symbol='+requestedSymbol+'&interval='+requestedInterval+'&limit='+CHART_HISTORY_BARS+(older?'&endTime='+endTime:''),{headers:{'Accept':'application/json'},signal:requestController.signal});
    if(!r.ok)throw 0;raw=await r.json();}
    if(requestId!==chartLoadId||cur.s!==requestedSymbol||iv!==requestedInterval)return;
    if(!Array.isArray(raw))throw Error('invalid_history');
    if(older){raw=raw.filter(k=>Number(k[0])<=endTime);const seen=new Set(lastKRaw.map(k=>Number(k[0]))),added=raw.filter(k=>!seen.has(Number(k[0])));historyConsumed=historyGesture;historyPageKey=pageKey;if(!added.length){historyEnded=true;return;}raw=added.concat(lastKRaw);}
    if(!raw.length)throw Error('empty_history');
    raw=Array.from(new Map(raw.filter(k=>Array.isArray(k)&&k.length>=6&&k.slice(0,6).every(v=>Number.isFinite(Number(v)))).map(k=>[Number(k[0]),k])).values()).sort((a,b)=>Number(a[0])-Number(b[0]));
    if(!raw.length)throw new Error('empty_history');
    /* احفظ تكبير المستخدم الحالي قبل إعادة ضبط البيانات حتى لا يرجع الشارت لحجمه */
    var _savedRange=null;
    try{if(!chartFit&&lwChart)_savedRange=lwChart.timeScale().getVisibleLogicalRange();}catch(e){}
    const addedCount=older?raw.length-lastKRaw.length:0;
    const data=raw.map(k=>({time:Math.floor(k[0]/1000),open:+k[1],high:+k[2],low:+k[3],close:+k[4]}));
    lastKData=data;lastKRaw=raw;
    candleSeries.setData(data);renderApxEntryMarkers();lastCandle=data[data.length-1];applyPriceFormat(lastCandle&&lastCandle.close);
    if(ma7)ma7.setData(sma(data,7));if(ma25)ma25.setData(sma(data,25));if(ma99)ma99.setData(sma(data,99));
    if(volSeries)volSeries.setData(raw.map(k=>({time:Math.floor(k[0]/1000),value:+k[5],color:apxVol(+k[4]>=+k[1])})));
    /* RSI(14) أسفل الشارت */
    if(rsiSeries){const rv=rsi(data,14);rsiSeries.setData(rv);
      if(rv.length){const t0=rv[0].time,t1=rv[rv.length-1].time;rsiHi.setData([{time:t0,value:70},{time:t1,value:70}]);rsiLo.setData([{time:t0,value:30},{time:t1,value:30}]);$('rsiVal').textContent=rv[rv.length-1].value.toFixed(1);}}
    if(typeof applyOverlay==='function')applyOverlay();
    if(typeof applySub==='function')applySub();
    if(typeof updateLegend==='function')updateLegend();
    /* تعبئة إحصاءات 24س من الشموع (احتياطي إن لم يوفّرها التيكر) */
    if(!older)fillStatsFromKlines(raw);
    /* ثبّت التكبير: اضبط العرض تلقائياً مرة واحدة فقط، وبعدها حافظ على تكبير المستخدم */
    if(chartFit){
      const width=$('chart').clientWidth||390,visibleBars=Math.max(25,Math.min(100,Math.floor((width-65)/CHART_DEFAULT_SPACING)));
      lwChart.timeScale().applyOptions({barSpacing:CHART_DEFAULT_SPACING,rightOffset:3});
      lwChart.timeScale().setVisibleLogicalRange({from:data.length-visibleBars,to:data.length+2});
      chartFit=false;
    }
    else if(_savedRange){try{lwChart.timeScale().setVisibleLogicalRange(older?{from:_savedRange.from+addedCount,to:_savedRange.to+addedCount}:_savedRange);}catch(e){}}
    $('chartLd').style.display='none';historyFailures=0;bindHistory();loadPerf();
    /* عند أول فتح لـAPX: شموع السيرفر توصل غير متزامنة — أعد التحميل لحين وصولها حتى لا يحتاج المستخدم يضغط زر الفريم */
  }catch(e){if(requestId!==chartLoadId||cur.s!==requestedSymbol||iv!==requestedInterval)return;
    $('chartLd').textContent=(window.APX&&APX.is(cur.s))?'جارٍ تحميل شموع APX المحفوظة من السيرفر…':'تعذّر جلب الشموع من Binance — جارٍ إعادة المحاولة';
    if(!older){historyFailures++;clearTimeout(historyRetryTimer);historyRetryTimer=setTimeout(()=>{if(requestId===chartLoadId&&cur.s===requestedSymbol&&iv===requestedInterval&&!document.hidden)loadKlines();},Math.min(60000,10000*2**Math.min(historyFailures-1,3)));}
  }finally{clearTimeout(historyTimeout);if(requestId===chartLoadId){historyLoading=false;historyController=null;}}
}
/* حساب أعلى/أدنى/حجم آخر 24 ساعة من الشموع */
function fillStatsFromKlines(raw){
  try{const now=Date.now(),cut=now-24*3600*1000;let hi=-Infinity,lo=Infinity,qv=0,bv=0,n=0;
    for(let i=raw.length-1;i>=0;i--){const ot=+raw[i][0];if(ot<cut&&n>0)break;
      const h=+raw[i][2],l=+raw[i][3];if(h>hi)hi=h;if(l<lo)lo=l;
      bv+=+raw[i][5];qv+=raw[i][7]!=null?+raw[i][7]:(+raw[i][5]*+raw[i][4]);n++;}
    if(n===0)return;const dd=pdec(mark||+raw[raw.length-1][4]);
    if(!statsFromTicker){$('hi').textContent=fmt(hi,dd);$('lo').textContent=fmt(lo,dd);$('vol').textContent=fmtVol(qv)+' '+quoteCcy();}
    else{if($('hi').textContent==='--')$('hi').textContent=fmt(hi,dd);if($('lo').textContent==='--')$('lo').textContent=fmt(lo,dd);if($('vol').textContent==='--')$('vol').textContent=fmtVol(qv)+' '+quoteCcy();}
  }catch(e){}
}
function fmtVol(v){v=+v;if(!isFinite(v)||v<=0)return '0';return v>=1e9?(v/1e9).toFixed(2)+'B':v>=1e6?(v/1e6).toFixed(2)+'M':v>=1e3?(v/1e3).toFixed(2)+'K':v.toFixed(0);}
/* تحديث حي: حرّك الشمعة الأخيرة مع كل سعر جديد من سيرفرك */
function tickCandle(price){
  if(!candleSeries||!lastCandle||!isFinite(price))return;
  if(lastKRaw?.length){const k=lastKRaw[lastKRaw.length-1];if(Math.floor(Number(k[0])/1000)===lastCandle.time){k[4]=String(price);k[2]=String(Math.max(Number(k[2]),price));k[3]=String(Math.min(Number(k[3]),price));}}
  lastCandle.close=price;
  if(price>lastCandle.high)lastCandle.high=price;
  if(price<lastCandle.low)lastCandle.low=price;
  candleSeries.update(lastCandle);
}
/* كل فترة نعيد قراءة آخر شمعتين من سيرفرك لالتقاط شمعة جديدة */
async function syncLastCandles(){
  if(!chartVisible()||!candleSeries||!lastCandle||historyLoading)return;
  const tailSymbol=cur.s,tailInterval=iv;
  try{let raw;
    {const route=window.APX&&APX.is(tailSymbol)?'/api/apx/klines':'/api/klines';raw=await publicRead('tail',API_BASE+route+'?symbol='+tailSymbol+'&interval='+tailInterval+'&limit=2',tailSymbol,tailInterval);if(!raw)return;}
    if(cur.s!==tailSymbol||iv!==tailInterval||!lastCandle||!Array.isArray(raw))return;
    lastKRaw=Array.from(new Map((lastKRaw||[]).concat(raw).map(k=>[Number(k[0]),k])).values()).sort((a,b)=>Number(a[0])-Number(b[0]));lastKData=lastKRaw.map(k=>({time:Math.floor(k[0]/1000),open:+k[1],high:+k[2],low:+k[3],close:+k[4]}));
    raw.forEach(k=>{const c={time:Math.floor(k[0]/1000),open:+k[1],high:+k[2],low:+k[3],close:+k[4]};if(c.time>=lastCandle.time){candleSeries.update(c);lastCandle=c;if(volSeries)volSeries.update({time:c.time,value:+k[5],color:apxVol(c.close>=c.open)});}});
  }catch(e){}
}
/* ===== شيت إدخال الأمر ===== */
function openSheet(s){if(!ApexGuest.allow())return;otype='limit';
  $('shTitle').textContent=cur.b+'/'+quoteCcy();
  if($('shChg')&&$('chg')){$('shChg').textContent=$('chg').textContent;$('shChg').className='chg '+($('chg').className.indexOf('down')>=0?'down':'up');}
  if($('priceUnit'))$('priceUnit').textContent=quoteCcy();
  if($('totalUnit'))$('totalUnit').textContent=quoteCcy();
  document.querySelectorAll('.otab').forEach(t=>t.classList.toggle('on',t.dataset.ot==='limit'));
  $('priceFld').style.display='flex';$('priceFld').style.opacity='1';$('inPrice').disabled=false;
  $('inPrice').value=mark?(+mark).toFixed(pdec(mark)):'';
  $('inQty').value='';$('inTotal').value='';$('err').textContent='';
  $('qtyUnit').textContent=cur.b;
  setSide(s);
  if(window.APX&&APX.is(cur.s))loadApxOrders();
  renderBook();renderSheetLists();
  $('mask').classList.add('on');$('sheet').classList.add('on');}
function setSide(s){side=s;
  document.querySelectorAll('.bstab').forEach(t=>t.classList.toggle('on',t.dataset.side===s));
  const cb=$('confirmBtn');cb.className='confirm '+(s==='buy'?'buy':'sell');cb.textContent=(s==='buy'?'شراء ':'بيع ')+cur.b;
  $('err').textContent='';updateBalDisplay();recalc('qty');}
/* إظهار/إخفاء حقول جني الأرباح/إيقاف الخسارة */
function toggleTpsl(){var f=$('tpslFields');if(f)f.style.display=$('tpslChk').checked?'block':'none';}
/* تبويب الطلبات المفتوحة/الأرصدة/الصفقات داخل شاشة الأمر */
function obTab(t){document.querySelectorAll('.otb-tab').forEach(x=>x.classList.toggle('on',x.dataset.ob===t));
  if($('obPend'))$('obPend').style.display=(t==='pend')?'block':'none';
  if($('obBal'))$('obBal').style.display=(t==='bal')?'block':'none';
  if($('obTrades'))$('obTrades').style.display=(t==='trades')?'block':'none';
  if($('obBots'))$('obBots').style.display=(t==='bots')?'block':'none';
  if(t==='bal')renderSheetBal();}
/* الأرصدة داخل شاشة الأمر (نمط بينانس) */

/* Verified logos: no price timers or wallet/order logic changed. */
var tradingLogoSources = {"AAVE":["https://coin-images.coingecko.com/coins/images/12645/large/aave-token-round.png?1720472354","https://cdn.jsdelivr.net/gh/atomiclabs/cryptocurrency-icons@0.18.1/128/color/aave.png"],"ADA":["https://coin-images.coingecko.com/coins/images/975/large/cardano.png?1696502090","https://cdn.jsdelivr.net/gh/atomiclabs/cryptocurrency-icons@0.18.1/128/color/ada.png"],"ALGO":["https://coin-images.coingecko.com/coins/images/4380/large/download.png?1696504978","https://cdn.jsdelivr.net/gh/atomiclabs/cryptocurrency-icons@0.18.1/128/color/algo.png"],"APT":["https://coin-images.coingecko.com/coins/images/26455/large/Aptos-Network-Profile-Picture_%281%29.png?1788259511","https://assets.coincap.io/assets/icons/apt@2x.png"],"ARB":["https://coin-images.coingecko.com/coins/images/16547/large/arb.jpg?1721358242","https://assets.coincap.io/assets/icons/arb@2x.png"],"ATOM":["https://coin-images.coingecko.com/coins/images/1481/large/cosmos_hub.png?1696502525","https://cdn.jsdelivr.net/gh/atomiclabs/cryptocurrency-icons@0.18.1/128/color/atom.png"],"AVAX":["https://coin-images.coingecko.com/coins/images/12559/large/Avalanche_Circle_RedWhite_Trans.png?1696512369","https://cdn.jsdelivr.net/gh/atomiclabs/cryptocurrency-icons@0.18.1/128/color/avax.png"],"AXS":["https://coin-images.coingecko.com/coins/images/13029/large/axie_infinity_logo.png?1696512817","https://assets.coincap.io/assets/icons/axs@2x.png"],"BCH":["https://coin-images.coingecko.com/coins/images/780/large/bitcoin-cash-circle.png?1696501932","https://cdn.jsdelivr.net/gh/atomiclabs/cryptocurrency-icons@0.18.1/128/color/bch.png"],"BNB":["https://coin-images.coingecko.com/coins/images/825/large/bnb-icon2_2x.png?1696501970","https://cdn.jsdelivr.net/gh/atomiclabs/cryptocurrency-icons@0.18.1/128/color/bnb.png"],"BTC":["https://coin-images.coingecko.com/coins/images/1/large/bitcoin.png?1696501400","https://cdn.jsdelivr.net/gh/atomiclabs/cryptocurrency-icons@0.18.1/128/color/btc.png"],"BUSD":["https://assets.coincap.io/assets/icons/busd@2x.png"],"CHZ":["https://cdn.jsdelivr.net/gh/atomiclabs/cryptocurrency-icons@0.18.1/128/color/chz.png","https://assets.coincap.io/assets/icons/chz@2x.png"],"CRV":["https://coin-images.coingecko.com/coins/images/12124/large/Curve.png?1696511967","https://cdn.jsdelivr.net/gh/atomiclabs/cryptocurrency-icons@0.18.1/128/color/crv.png"],"DOGE":["https://coin-images.coingecko.com/coins/images/5/large/dogecoin.png?1696501409","https://cdn.jsdelivr.net/gh/atomiclabs/cryptocurrency-icons@0.18.1/128/color/doge.png"],"DOT":["https://coin-images.coingecko.com/coins/images/12171/large/polkadot.jpg?1766533446","https://cdn.jsdelivr.net/gh/atomiclabs/cryptocurrency-icons@0.18.1/128/color/dot.png"],"DYDX":["https://assets.coincap.io/assets/icons/dydx@2x.png"],"EGLD":["https://assets.coincap.io/assets/icons/egld@2x.png"],"ENS":["https://coin-images.coingecko.com/coins/images/19785/large/ENS.jpg?1727872989","https://assets.coincap.io/assets/icons/ens@2x.png"],"ETC":["https://coin-images.coingecko.com/coins/images/453/large/ethereum-classic-logo.png?1696501717","https://cdn.jsdelivr.net/gh/atomiclabs/cryptocurrency-icons@0.18.1/128/color/etc.png"],"ETH":["https://coin-images.coingecko.com/coins/images/279/large/ethereum.png?1696501628","https://cdn.jsdelivr.net/gh/atomiclabs/cryptocurrency-icons@0.18.1/128/color/eth.png"],"FDUSD":["https://coin-images.coingecko.com/coins/images/31079/large/FDUSD_icon_black.png?1731097953","https://assets.coincap.io/assets/icons/fdusd@2x.png"],"FIL":["https://coin-images.coingecko.com/coins/images/12817/large/filecoin.png?1696512609","https://cdn.jsdelivr.net/gh/atomiclabs/cryptocurrency-icons@0.18.1/128/color/fil.png"],"FLOW":["https://assets.coincap.io/assets/icons/flow@2x.png"],"FTM":["https://assets.coincap.io/assets/icons/ftm@2x.png"],"GALA":["https://assets.coincap.io/assets/icons/gala@2x.png"],"GRT":["https://coin-images.coingecko.com/coins/images/13397/large/Graph_Token.png?1696513159","https://cdn.jsdelivr.net/gh/atomiclabs/cryptocurrency-icons@0.18.1/128/color/grt.png"],"IMX":["https://assets.coincap.io/assets/icons/imx@2x.png"],"INJ":["https://coin-images.coingecko.com/coins/images/12882/large/Other_200x200.png?1738782212","https://assets.coincap.io/assets/icons/inj@2x.png"],"JUP":["https://coin-images.coingecko.com/coins/images/34188/large/jup.png?1704266489","https://assets.coincap.io/assets/icons/jup@2x.png"],"LDO":["https://coin-images.coingecko.com/coins/images/13573/large/Lido_DAO.png?1696513326","https://assets.coincap.io/assets/icons/ldo@2x.png"],"LINK":["https://coin-images.coingecko.com/coins/images/877/large/Chainlink_Logo_500.png?1760023405","https://cdn.jsdelivr.net/gh/atomiclabs/cryptocurrency-icons@0.18.1/128/color/link.png"],"LTC":["https://coin-images.coingecko.com/coins/images/2/large/litecoin.png?1696501400","https://cdn.jsdelivr.net/gh/atomiclabs/cryptocurrency-icons@0.18.1/128/color/ltc.png"],"MANA":["https://coin-images.coingecko.com/coins/images/878/large/decentraland-mana.png?1696502010","https://cdn.jsdelivr.net/gh/atomiclabs/cryptocurrency-icons@0.18.1/128/color/mana.png"],"MATIC":["https://cdn.jsdelivr.net/gh/atomiclabs/cryptocurrency-icons@0.18.1/128/color/matic.png","https://assets.coincap.io/assets/icons/matic@2x.png"],"NEAR":["https://coin-images.coingecko.com/coins/images/10365/large/near.jpg?1696510367","https://assets.coincap.io/assets/icons/near@2x.png"],"OP":["https://coin-images.coingecko.com/coins/images/25244/large/Token.png?1774456081","https://assets.coincap.io/assets/icons/op@2x.png"],"ORDI":["https://coin-images.coingecko.com/coins/images/30162/small/ordi.png?1696529082"],"PEPE":["https://coin-images.coingecko.com/coins/images/29850/large/pepe-token.jpeg?1696528776","https://assets.coincap.io/assets/icons/pepe@2x.png"],"POL":["https://coin-images.coingecko.com/coins/images/32440/large/pol.png?1759114181","https://assets.coincap.io/assets/icons/pol@2x.png"],"PYTH":["https://coin-images.coingecko.com/coins/images/31924/large/pyth.png?1701245725","https://assets.coincap.io/assets/icons/pyth@2x.png"],"RENDER":["https://coin-images.coingecko.com/coins/images/11636/large/rndr.png?1696511529","https://assets.coincap.io/assets/icons/render@2x.png"],"RNDR":["https://assets.coincap.io/assets/icons/rndr@2x.png"],"RUNE":["https://coin-images.coingecko.com/coins/images/6595/large/THORChain_RUNE_Token.png?1782452363","https://assets.coincap.io/assets/icons/rune@2x.png"],"SAND":["https://coin-images.coingecko.com/coins/images/12129/large/sandbox_logo.jpg?1696511971","https://cdn.jsdelivr.net/gh/atomiclabs/cryptocurrency-icons@0.18.1/128/color/sand.png"],"SEI":["https://coin-images.coingecko.com/coins/images/28205/large/SEI_2x.png?1794394439","https://assets.coincap.io/assets/icons/sei@2x.png"],"SHIB":["https://coin-images.coingecko.com/coins/images/11939/large/shiba.png?1696511800","https://assets.coincap.io/assets/icons/shib@2x.png"],"SNX":["https://cdn.jsdelivr.net/gh/atomiclabs/cryptocurrency-icons@0.18.1/128/color/snx.png","https://assets.coincap.io/assets/icons/snx@2x.png"],"SOL":["https://coin-images.coingecko.com/coins/images/4128/large/solana.png?1718769756","https://cdn.jsdelivr.net/gh/atomiclabs/cryptocurrency-icons@0.18.1/128/color/sol.png"],"SUI":["https://coin-images.coingecko.com/coins/images/26375/large/sui-ocean-square.png?1727791290","https://assets.coincap.io/assets/icons/sui@2x.png"],"TIA":["https://coin-images.coingecko.com/coins/images/31967/large/tia.jpg?1696530772","https://assets.coincap.io/assets/icons/tia@2x.png"],"TRX":["https://coin-images.coingecko.com/coins/images/1094/large/photo_2026-04-13_09-59-16.png?1776048311","https://cdn.jsdelivr.net/gh/atomiclabs/cryptocurrency-icons@0.18.1/128/color/trx.png"],"TUSD":["https://coin-images.coingecko.com/coins/images/3449/large/tusd.png?1696504140","https://cdn.jsdelivr.net/gh/atomiclabs/cryptocurrency-icons@0.18.1/128/color/tusd.png"],"UNI":["https://coin-images.coingecko.com/coins/images/12504/large/uniswap-logo.png?1720676669","https://cdn.jsdelivr.net/gh/atomiclabs/cryptocurrency-icons@0.18.1/128/color/uni.png"],"USDC":["https://coin-images.coingecko.com/coins/images/6319/large/USDC.png?1769615602","https://cdn.jsdelivr.net/gh/atomiclabs/cryptocurrency-icons@0.18.1/128/color/usdc.png"],"USDT":["https://coin-images.coingecko.com/coins/images/325/large/Tether.png?1696501661","https://cdn.jsdelivr.net/gh/atomiclabs/cryptocurrency-icons@0.18.1/128/color/usdt.png"],"WLD":["https://coin-images.coingecko.com/coins/images/31069/large/worldcoin.jpeg?1696529903","https://assets.coincap.io/assets/icons/wld@2x.png"],"XLM":["https://coin-images.coingecko.com/coins/images/100/large/fmpFRHHQ_400x400.jpg?1735231350","https://cdn.jsdelivr.net/gh/atomiclabs/cryptocurrency-icons@0.18.1/128/color/xlm.png"],"XRP":["https://coin-images.coingecko.com/coins/images/44/large/xrp-symbol-white-128.png?1696501442","https://cdn.jsdelivr.net/gh/atomiclabs/cryptocurrency-icons@0.18.1/128/color/xrp.png"],"APX":["icon.svg"]};
var tradingLogoGood = Object.create(null);
var tradingLogoBad = Object.create(null);
function tradingCoinIcon(raw) {
  var base=String(raw||'').toUpperCase().replace(/[^A-Z0-9]/g,'').slice(0,20);
  var node=document.createElement('span'); node.className='trade-coin-icon';
  
  var sources=tradingLogoSources[base] || [];
  if (!sources.length || tradingLogoBad[base]) return node.outerHTML;
  var img=document.createElement('img'); img.loading='lazy'; img.decoding='async'; img.alt=base;
  img.referrerPolicy='no-referrer'; img.dataset.coin=base;
  img.src=tradingLogoGood[base] || sources[0];
  node.appendChild(img); return node.outerHTML;
}
document.addEventListener('load',function(e){
  var t=e.target;
  if(t.tagName!=='IMG'||!t.parentNode||!t.parentNode.classList.contains('trade-coin-icon'))return;
  t.classList.add('loaded'); tradingLogoGood[t.dataset.coin]=t.getAttribute('src');
},true);
document.addEventListener('error',function(e){
  var t=e.target;
  if(t.tagName!=='IMG'||!t.parentNode||!t.parentNode.classList.contains('trade-coin-icon'))return;
  var base=t.dataset.coin, sources=tradingLogoSources[base] || [];
  var next=sources.indexOf(t.getAttribute('src'))+1;
  if(next>0 && next<sources.length){t.classList.remove('loaded');t.src=sources[next];return;}
  delete tradingLogoGood[base];tradingLogoBad[base]=true;t.remove();
},true);

function renderSheetBal(){
  var el=$('obBal');if(el){
    var items=[];
    for(var c in wallet){var v=Number(wallet[c]||0);if(v>0||c==='USDT')items.push({c:String(c).toUpperCase(),v:v});}
    if(window.APX){var av=APX.hold?APX.hold():0;if(av>0&&!items.some(function(x){return x.c===APX.BASE;}))items.push({c:APX.BASE,v:av});}
    items.sort(function(a,b){return b.v-a.v;});
    var cnt=$('obBalCnt');if(cnt)cnt.textContent=items.length;
    if(!items.length){el.innerHTML='<div class="xempty">لا يوجد رصيد بعد</div>';}
    else{el.innerHTML=items.map(function(it){
      var dc=it.c==='USDT'?2:6;var lk=lockedOf(it.c);var avail2=it.v-lk;if(avail2<0)avail2=0;
      return '<div class="obbal">'+tradingCoinIcon(it.c)+''+
        '<div class="bn"><b>'+it.c+'</b><small>'+coinName(it.c)+'</small></div>'+
        '<div class="ba"><b>'+fmt(it.v,dc)+'</b><small>متاح '+fmt(avail2,dc)+(lk>0?(' · محجوز '+fmt(lk,dc)):'')+'</small></div></div>';
    }).join('');}
  }
  var fa=$('obFundAmt');if(fa){var u=bal('USDT');fa.textContent=fmt(u,2)+' USDT';}
}
function renderSheetPending(){var el=$('obPend');if(!el)return;
  var cnt=$('obPendCnt');if(cnt)cnt.textContent=pendingOrders.length;
  if(!pendingOrders.length){el.innerHTML='<div class="xempty">لا توجد أوامر معلّقة</div>';return;}
  el.innerHTML=pendingOrders.map(function(o){
    if(o.type==='tpsl'){
      var tb=(o.tp?('جني '+fmt(o.tp,pdec(o.tp))):'')+(o.sl?((o.tp?' · ':'')+'إيقاف '+fmt(o.sl,pdec(o.sl))):'');
      return '<div class="pend" style="margin:0 0 7px"><span class="pside sell">TP/SL</span>'
      +'<span class="pinfo"><b>'+o.b+'/'+(o.qc||'USDT')+'</b> · بيع '+fmt(o.q,6)+'<br><small>'+tb+' · بيع مشروط (رصيد محجوز)</small></span>'
      +'<button class="pcancel" onclick="cancelPending(\''+o.id+'\')">إلغاء</button></div>';
    }
    var dd=pdec(o.p);
    return '<div class="pend" style="margin:0 0 7px"><span class="pside '+o.side+'">'+(o.side==='buy'?'شراء':'بيع')+'</span>'
    +'<span class="pinfo"><b>'+o.b+'/'+(o.qc||'USDT')+'</b> · '+fmt(o.q,6)+' @ '+fmt(o.p,dd)+'<br><small>الإجمالي '+fmt(o.p*o.q,2)+' '+(o.qc||'USDT')+' · رصيد محجوز</small></span>'
    +'<button class="pcancel" onclick="cancelPending(\''+o.id+'\')">إلغاء</button></div>';
  }).join('');
}
/* ===== سجل عمليات APX للمستخدم (Order History) — مركزي على السيرفر فيظهر على أي جهاز ===== */
var apxOrders=[];
async function loadApxOrders(){if(!(window.APX&&APX.orders))return;try{const a=await APX.orders(200);apxOrders=Array.isArray(a)?a:[];renderApxEntryMarkers();if(APX.is(cur.s)&&typeof renderSheetLists==='function')renderSheetLists();}catch(_){}}
function renderSheetTrades(){var el=$('obTrades');if(!el)return;
  if(window.APX&&APX.is(cur.s)){
    if(!apxOrders.length){el.innerHTML='<div class="xempty">لا توجد عمليات بعد</div>';return;}
    el.innerHTML=apxOrders.slice(0,50).map(function(o){
      return '<div class="pend" style="margin:0 0 7px"><span class="pside '+(o.side==='buy'?'buy':'sell')+'">'+(o.side==='buy'?'شراء':'بيع')+'</span>'
      +'<span class="pinfo"><b>APX/USDT</b> · '+fmt(o.qty,6)+' @ '+fmt(o.price,pdec(o.price))+'<br><small>الإجمالي '+fmt(o.value||o.price*o.qty,2)+' USDT · '+fmtTime(o.t)+'</small></span></div>';
    }).join('');
    return;
  }
  if(!history.length){el.innerHTML='<div class="xempty">لا توجد صفقات بعد</div>';return;}
  el.innerHTML=history.slice(0,25).map(function(h){var dd=pdec(h.p);var qc=splitSym(h.sym||'').quote||'USDT';
    return '<div class="pend" style="margin:0 0 7px"><span class="pside '+(h.side==='buy'?'buy':'sell')+'">'+(h.side==='buy'?'شراء':'بيع')+'</span>'
    +'<span class="pinfo"><b>'+(h.b||'')+'/'+qc+'</b> · '+fmt(h.q,6)+' @ '+fmt(h.p,dd)+'<br><small>الإجمالي '+fmt(h.val||h.p*h.q,2)+' '+qc+' · '+fmtTime(h.t)+'</small></span></div>';
  }).join('');
}
function renderSheetLists(){renderSheetPending();renderSheetTrades();renderSheetBal();}
function closeSheet(){$('mask').classList.remove('on');$('sheet').classList.remove('on');}
function setOType(t){otype=t;document.querySelectorAll('.otab').forEach(x=>x.classList.toggle('on',x.dataset.ot===t));
  if(t==='market'){$('priceFld').style.opacity='.5';$('inPrice').disabled=true;$('inPrice').value=mark?(+mark).toFixed(pdec(mark)):'';}
  else{$('priceFld').style.opacity='1';$('inPrice').disabled=false;}recalc('qty');}
function curPrice(){return otype==='market'?mark:parseFloat($('inPrice').value)||0;}
function stepPrice(dir){if(otype!=='limit')return;const dd=pdec(mark);const step=Math.pow(10,-dd);
  let p=(parseFloat($('inPrice').value)||mark)+dir*step;if(p<0)p=0;$('inPrice').value=p.toFixed(dd);recalc('price');}
function recalc(src){const p=curPrice();
  if(src==='total'){const tot=parseFloat($('inTotal').value)||0;if(p>0)$('inQty').value=(tot/p).toFixed(qdec());}
  else{const q=parseFloat($('inQty').value)||0;$('inTotal').value=(q*p).toFixed(2);}}
function setPct(pct){const p=curPrice();if(p<=0){$('err').textContent='أدخل السعر أولاً';return;}
  if(side==='buy'){const usable=avail(quoteCcy())/(1+FEE_RATE)*pct/100;const q=usable/p;$('inQty').value=q.toFixed(qdec());}
  else{const q=avail(cur.b)*pct/100;$('inQty').value=q.toFixed(qdec());}recalc('qty');}
function placeOrder(){if(!ApexGuest.allow())return;
  if(window.APX&&APX.is(cur.s)){return placeApxOrder();}
  /* أمر جني الأرباح/إيقاف الخسارة: أمر بيع مشروط يُراقَب على السيرفر */
  if($('tpslChk')&&$('tpslChk').checked){ return placeTpslOrder(); }
  const p=curPrice(),q=parseFloat($('inQty').value)||0;const e=$('err');e.textContent='';
  if(p<=0){e.textContent='السعر غير صالح';return;}
  if(q<=0){e.textContent='أدخل الكمية';return;}
  const val=p*q,fee=val*FEE_RATE;const QC=quoteCcy();
  /* أمر حدّي غير قابل للتنفيذ فوراً => أمر معلّق ينتظر وصول السعر */
  const crossable=(otype==='market')||(mark>0&&(side==='buy'?p>=mark:p<=mark));
  if(otype==='limit'&&!crossable){
    /* أمر معلّق: يُحجز الرصيد الآن على السيرفر (مثل بينانس)، ويُفَكّ الحجز عند الإلغاء */
    if(useServer()){ placeServerOrder(side,p,q,QC); return; }
    /* ضيف (بلا تسجيل): أمر محلي مؤقت مع حجز افتراضي (دون خصم) */
    var _lc=side==='buy'?QC:cur.b, _la=side==='buy'?(p*q*(1+FEE_RATE)):q;
    if(avail(_lc)+1e-9<_la){e.textContent='الرصيد المتاح '+_lc+' غير كافٍ';return;}
    pendingOrders.unshift({id:Date.now()+'_'+Math.random().toString(36).slice(2,7),sym:cur.s,b:cur.b,qc:QC,side:side,p:p,q:q,t:Date.now()});
    savePend();renderPending();renderSheetLists();updateBalDisplay();clearEntry();
    toast('تم وضع أمر معلّق • '+(side==='buy'?'شراء':'بيع')+' '+fmt(q,qdec())+' '+cur.b+' @ '+fmt(p,pdec(p)));
    return;
  }
  const px=(otype==='market')?mark:p,v2=px*q,f2=v2*FEE_RATE;
  /* المسجّلون: التنفيذ الفوري (سوق أو حدّي قابل للتنفيذ) يتم بالكامل على السيرفر */
  if(useServer()){ placeMarketServer(side,q,QC); return; }
  var _d2={};
  if(side==='buy'){if(avail(QC)<v2+f2){e.textContent='رصيد '+QC+' المتاح غير كافٍ';return;}
    wallet[QC]=+(bal(QC)-v2-f2).toFixed(8);wallet[cur.b]=+(bal(cur.b)+q).toFixed(8);_d2[QC]=-(v2+f2);_d2[cur.b]=q;}
  else{if(avail(cur.b)<q){e.textContent='رصيد '+cur.b+' المتاح غير كافٍ';return;}
    wallet[cur.b]=+(bal(cur.b)-q).toFixed(8);wallet[QC]=+(bal(QC)+v2-f2).toFixed(8);_d2[cur.b]=-q;_d2[QC]=(v2-f2);}
  saveWallet();addFee(f2);applyDelta(_d2);
  history.unshift({sym:cur.s,b:cur.b,side:side,p:px,q:q,val:v2,t:Date.now()});saveHist(history);
  addTape({p:px,q:q,buy:side==='buy',t:Date.now(),mine:true});
  renderSheetLists();updateBalDisplay();clearEntry();
  toast((side==='buy'?'تم تنفيذ أمر الشراء':'تم تنفيذ أمر البيع')+' • '+fmt(q,qdec())+' '+cur.b);
}
/* APX uses the same authenticated order engine as other spot pairs. Never debit locally. */
var apxExecuting=false,apxRetryIntent=null;
function apxRetrySave(){try{if(apxRetryIntent)sessionStorage.setItem('apx_retry_'+TSESS.email,JSON.stringify(apxRetryIntent));else sessionStorage.removeItem('apx_retry_'+TSESS.email);}catch(_){}}
try{apxRetryIntent=JSON.parse(sessionStorage.getItem('apx_retry_'+TSESS.email)||'null');}catch(_){}
async function placeApxOrder(){
 if(!ApexGuest.allow())return;
 const e=$('err');if(e)e.textContent='';
 if(DEMO||!useServer()){if(e)e.textContent='سجّل الدخول بحساب معتمد لتداول APX';return;}
 if(apxExecuting)return;
 if($('tpslChk')?.checked)return placeTpslOrder();
 const q=Number($('inQty').value),p=curPrice(),requestedSide=side;
 if(!Number.isFinite(q)||q<=0){if(e)e.textContent='أدخل كمية صحيحة';return;}
 if(otype==='limit'){
  if(!Number.isFinite(p)||p<=0){if(e)e.textContent='أدخل سعراً صحيحاً';return;}
  apxExecuting=true;$('confirmBtn').disabled=true;
  try{await placeServerOrder(requestedSide,p,q,'USDT');}finally{apxExecuting=false;$('confirmBtn').disabled=false;}return;
 }
 const signature=JSON.stringify([requestedSide,q]);
 if(apxRetryIntent&&apxRetryIntent.signature!==signature){if(e)e.textContent='تحقّق من نتيجة الأمر السابق قبل تغيير الكمية أو الاتجاه';return;}
 if(!apxRetryIntent)apxRetryIntent={signature,key:'apx-'+crypto.randomUUID()};apxRetrySave();
 apxExecuting=true;$('confirmBtn').disabled=true;
 try{
  const r=await fetch('/api/orders/market',{method:'POST',headers:{'Content-Type':'application/json','Authorization':'Bearer '+TOK},body:JSON.stringify({sym:'APXUSDT',base:'APX',quote:'USDT',side:requestedSide,qty:q,requestKey:apxRetryIntent.key})});
  const d=await r.json();
  if(!r.ok){if(!['operation_uncertain','wallet_storage_unavailable','wallet_operation_in_progress'].includes(d.error))apxRetryIntent=null;apxRetrySave();throw Error(trErr(d.error));}
  apxRetryIntent=null;apxRetrySave();if(d.balances)mirrorBalances(d.balances);if(d.locked)mirrorLocked(d.locked);
  await loadApxOrders();renderSheetLists();updateBalDisplay();clearEntry();
  toast((requestedSide==='buy'?'تم شراء':'تم بيع')+' APX @ '+fmt(d.exec.price,6)+' USDT');
 }catch(error){if(e)e.textContent=error.message||'تعذّر الاتصال؛ أعد المحاولة بنفس الأمر دون تكرار الخصم';}
 finally{apxExecuting=false;$('confirmBtn').disabled=false;}
}
function clearEntry(){if($('inQty'))$('inQty').value='';if($('inTotal'))$('inTotal').value='';}
function checkApxPending(){/* Legacy browser-only pending APX orders are never executed. */}
/* Existing server TP/SL handling remains in place. */
function placeTpslOrder(){if(!ApexGuest.allow())return;
  const e=$('err');e.textContent='';
  const q=parseFloat($('inQty').value)||0;
  const tp=parseFloat($('inTP').value)||0, sl=parseFloat($('inSL').value)||0;
  const QC=quoteCcy();
  if(q<=0){e.textContent='أدخل الكمية';return;}
  if(tp<=0&&sl<=0){e.textContent='أدخل سعر جني الأرباح أو إيقاف الخسارة';return;}
  if(useServer()){ placeTpslServer(q,QC,tp,sl); return; }
  /* ضيف: مراقبة محلية مبسّطة مع حجز افتراضي للرصيد */
  if(avail(cur.b)+1e-9<q){e.textContent='الرصيد المتاح '+cur.b+' غير كافٍ';return;}
  pendingOrders.unshift({id:Date.now()+'_'+Math.random().toString(36).slice(2,7),sym:cur.s,b:cur.b,qc:QC,side:'sell',p:(tp||sl),q:q,t:Date.now(),type:'tpsl',tp:tp,sl:sl});
  savePend();renderPending();renderSheetLists();updateBalDisplay();clearEntry();
  toast('تم وضع أمر TP/SL • بيع '+fmt(q,qdec())+' '+cur.b);
}
/* فحص الأوامر المعلّقة محلياً — للضيوف فقط. المسجّلون تُطابَق أوامرهم على السيرفر */
function checkPending(price){if(!ApexGuest.verified())return;
  if(useServer())return;
  if(!isFinite(price)||!pendingOrders.length)return;let changed=false;
  for(let i=pendingOrders.length-1;i>=0;i--){const o=pendingOrders[i];if(o.sym!==cur.s)continue;
    let hit;
    if(o.type==='tpsl'){hit=(o.tp>0&&price>=o.tp)||(o.sl>0&&price<=o.sl);if(hit)o._ex=price;}
    else{hit=o.side==='buy'?price<=o.p:price>=o.p;}
    if(hit){settleFill(o);pendingOrders.splice(i,1);changed=true;}}
  if(changed){savePend();renderPending();updateBalDisplay();}
}
/* التنفيذ: هنا فقط يتم الخصم وتحويل العملة من عملة لأخرى. إن لم يكفِ الرصيد لحظة التنفيذ يُلغى الأمر. */
function settleFill(o){if(!ApexGuest.verified())return;
  const px=(o.type==='tpsl')?(o._ex||mark||o.p):o.p;
  const val=px*o.q, fee=val*FEE_RATE;
  var _d3={};
  if(o.side==='buy'){
    if(bal(o.qc)<val+fee){toast('أُلغي أمر معلّق: رصيد '+o.qc+' غير كافٍ لحظة التنفيذ');return false;}
    wallet[o.qc]=+(bal(o.qc)-val-fee).toFixed(8);wallet[o.b]=+(bal(o.b)+o.q).toFixed(8);
    _d3[o.qc]=-(val+fee);_d3[o.b]=o.q;
  }else{
    if(bal(o.b)<o.q){toast('أُلغي أمر معلّق: رصيد '+o.b+' غير كافٍ لحظة التنفيذ');return false;}
    wallet[o.b]=+(bal(o.b)-o.q).toFixed(8);wallet[o.qc]=+(bal(o.qc)+val-fee).toFixed(8);
    _d3[o.b]=-o.q;_d3[o.qc]=(val-fee);
  }
  saveWallet();addFee(fee);applyDelta(_d3);
  history.unshift({sym:o.sym,b:o.b,side:o.side,p:px,q:o.q,val:val,t:Date.now()});saveHist(history);
  addTape({p:px,q:o.q,buy:o.side==='buy',t:Date.now(),mine:true});
  toast((o.type==='tpsl'?'تم تنفيذ أمر TP/SL • ':'تم تنفيذ أمر معلّق • ')+(o.side==='buy'?'شراء':'بيع')+' '+fmt(o.q,qdec())+' '+o.b+' @ '+fmt(px,pdec(px)));
  return true;
}
function cancelPending(id){if(!ApexGuest.allow())return;
  if(useServer()){
    fetch('/api/orders/'+encodeURIComponent(id)+'/cancel',{method:'POST',headers:{'Authorization':'Bearer '+TOK}})
      .then(function(r){return r.json();}).then(function(d){if(d&&d.balances)mirrorBalances(d.balances);if(d&&d.locked)mirrorLocked(d.locked);loadServerOrders();updateBalDisplay();toast('تم إلغاء الأمر وفُكّ الرصيد المحجوز');})
      .catch(function(){toast('تعذّر الإلغاء');});
    return;
  }
  const i=pendingOrders.findIndex(o=>o.id===id);if(i<0)return;
  /* لا يوجد أي رصيد محجوز لأن الأمر المعلّق لا يخصم شيئاً — الإلغاء لا يعيد أي مبلغ */
  pendingOrders.splice(i,1);savePend();renderPending();updateBalDisplay();
  toast('تم إلغاء الأمر المعلّق');
}
/* ---- دفتر الأوامر على السيرفر (للمستخدمين المسجّلين) ---- */
/* ترجمة أكواد أخطاء السيرفر لرسائل عربية مختصرة */
function trErr(c){return ({insufficient_balance:'الرصيد غير كافٍ',no_price:'السعر غير متاح الآن',bad_qty:'كمية غير صالحة',bad_price:'سعر غير صالح',bad_trigger:'حدّد سعر التفعيل (TP/SL)',too_large:'المبلغ كبير جداً',bad_symbol:'زوج غير صالح',price_unavailable:'السعر الحي غير متاح',operation_uncertain:'لم تُحسم نتيجة الأمر؛ أعد المحاولة بنفس الأمر',wallet_storage_unavailable:'تعذّر التحقق من الحفظ؛ أعد المحاولة بنفس الأمر',account_not_approved:'الحساب غير معتمد',account_restricted:'الحساب مقيّد',bad_currency:'عملة غير صالحة',symbol_mismatch:'زوج غير متطابق',too_many_open_orders:'عدد كبير من الأوامر المفتوحة'})[c]||c;}
/* تنفيذ أمر سوق/فوري على السيرفر: السعر والرسوم والخصم كلها سيرفر-side */
async function placeMarketServer(side,q,QC){if(!ApexGuest.allow())return;
  try{
    const r=await fetch('/api/orders/market',{method:'POST',headers:{'Content-Type':'application/json','Authorization':'Bearer '+TOK},
      body:JSON.stringify({sym:cur.s,base:cur.b,quote:QC,side:side,qty:q})});
    const d=await r.json().catch(function(){return{};});
    if(!r.ok){toast('تعذّر التنفيذ'+(d&&d.error?(': '+trErr(d.error)):''));return;}
    const ex=d.exec||{};const px=ex.price||mark;
    if(d.balances)mirrorBalances(d.balances);
    history.unshift({sym:cur.s,b:cur.b,side:side,p:px,q:q,val:(ex.val||px*q),t:Date.now()});saveHist(history);
    addTape({p:px,q:q,buy:side==='buy',t:Date.now(),mine:true});
    if(d.locked)mirrorLocked(d.locked);else pullWallet();
    renderSheetLists();updateBalDisplay();clearEntry();
    toast((side==='buy'?'تم تنفيذ أمر الشراء':'تم تنفيذ أمر البيع')+' • '+fmt(q,qdec())+' '+cur.b+' @ '+fmt(px,pdec(px)));
  }catch(e){toast('تعذّر الاتصال بالسيرفر');}
}
async function placeServerOrder(side,p,q,QC){if(!ApexGuest.allow())return;
  try{
    const r=await fetch('/api/orders',{method:'POST',headers:{'Content-Type':'application/json','Authorization':'Bearer '+TOK},
      body:JSON.stringify({sym:cur.s,base:cur.b,quote:QC,side:side,price:p,qty:q})});
    const d=await r.json().catch(function(){return{};});
    if(!r.ok){toast('تعذّر وضع الأمر'+(d&&d.error?(': '+trErr(d.error)):''));return;}
    if(d.balances)mirrorBalances(d.balances);
    if(d.locked)mirrorLocked(d.locked);
    await loadServerOrders();renderSheetLists();updateBalDisplay();clearEntry();
    toast('تم وضع أمر معلّق • '+(side==='buy'?'شراء':'بيع')+' '+fmt(q,qdec())+' '+cur.b+' @ '+fmt(p,pdec(p))+' (تم حجز الرصيد دون خصمه)');
  }catch(e){toast('تعذّر الاتصال بالسيرفر');}
}
/* أمر TP/SL على السيرفر: بيع مشروط، يُحجز base الآن ويُراقَب بحلقة المطابقة */
async function placeTpslServer(q,QC,tp,sl){if(!ApexGuest.allow())return;
  try{
    const r=await fetch('/api/orders',{method:'POST',headers:{'Content-Type':'application/json','Authorization':'Bearer '+TOK},
      body:JSON.stringify({sym:cur.s,base:cur.b,quote:QC,side:'sell',type:'tpsl',qty:q,tp:tp,sl:sl})});
    const d=await r.json().catch(function(){return{};});
    if(!r.ok){toast('تعذّر وضع أمر TP/SL'+(d&&d.error?(': '+trErr(d.error)):''));return;}
    if(d.balances)mirrorBalances(d.balances);
    if(d.locked)mirrorLocked(d.locked);
    await loadServerOrders();renderSheetLists();updateBalDisplay();clearEntry();
    toast('تم وضع أمر TP/SL • بيع '+fmt(q,qdec())+' '+cur.b+(tp?(' · جني '+fmt(tp,pdec(tp))):'')+(sl?(' · إيقاف '+fmt(sl,pdec(sl))):''));
  }catch(e){toast('تعذّر الاتصال بالسيرفر');}
}
async function loadServerOrders(){
  if(!useServer())return;
  try{
    const r=await fetch('/api/orders',{headers:{'Authorization':'Bearer '+TOK}});
    if(!r.ok)return;const d=await r.json();
    const prevIds=pendingOrders.map(o=>o.id);
    pendingOrders=(d.orders||[]);
    renderPending();
    const nowIds=pendingOrders.map(o=>o.id);
    /* إن اختفى أمر (نُفّذ أو أُلغي) نسحب الرصيد المعتمد من السيرفر */
    if(prevIds.some(id=>nowIds.indexOf(id)<0))pullWallet();
  }catch(e){}
}
/* ---- التنبيهات الفورية (تنفيذ الأوامر والإشعارات من السيرفر) ---- */
var _seenNotif=null;
async function pollNotifs(){
  if(!TOK)return;
  try{
    const r=await fetch('/api/notifications',{headers:{'Authorization':'Bearer '+TOK}});
    if(!r.ok)return;const d=await r.json();const list=d.notifications||[];
    /* أول تحميل: نضع علامة على الإشعارات السابقة دون إظهارها */
    if(_seenNotif===null){_seenNotif={};list.forEach(function(n){_seenNotif[n.id]=1;});return;}
    /* نظهر الجديد منها فوراً كـ toast (الأقدم أولاً) */
    for(var i=list.length-1;i>=0;i--){var n=list[i];if(n&&n.id&&!_seenNotif[n.id]){_seenNotif[n.id]=1;toast((n.title?n.title+' • ':'')+(n.body||''));}}
  }catch(e){}
}
function renderPending(){
  if(typeof updateDtCounts==='function')updateDtCounts();
  if(typeof renderDtOrders==='function'&&curDtab==='orders')renderDtOrders();
  const box=$('pendBox'),list=$('pendList');if(!box)return;
  if(!pendingOrders.length){box.style.display='none';list.innerHTML='';return;}
  box.style.display='block';$('pendCnt').textContent=pendingOrders.length;
  list.innerHTML=pendingOrders.map(o=>{
    if(o.type==='tpsl'){const tb=(o.tp?('جني '+fmt(o.tp,pdec(o.tp))):'')+(o.sl?((o.tp?' · ':'')+'إيقاف '+fmt(o.sl,pdec(o.sl))):'');
      return '<div class="pend"><span class="pside sell">TP/SL</span>'
        +'<span class="pinfo"><b>'+o.b+'/'+(o.qc||'USDT')+'</b> · بيع '+fmt(o.q,6)+'<br><small>'+tb+' · بيع مشروط (رصيد محجوز)</small></span>'
        +'<button class="pcancel" onclick="cancelPending(\''+o.id+'\')">إلغاء</button></div>';}
    const dd=pdec(o.p);
    return '<div class="pend"><span class="pside '+o.side+'">'+(o.side==='buy'?'شراء':'بيع')+'</span>'
      +'<span class="pinfo"><b>'+o.b+'/'+(o.qc||'USDT')+'</b> · '+fmt(o.q,6)+' @ '+fmt(o.p,dd)+'<br><small>الإجمالي '+fmt(o.p*o.q,2)+' '+(o.qc||'USDT')+' · رصيد محجوز حتى التنفيذ</small></span>'
      +'<button class="pcancel" onclick="cancelPending(\''+o.id+'\')">إلغاء</button></div>';
  }).join('');
  if(typeof renderSheetLists==='function')renderSheetLists();
}
function updateBalDisplay(){if(!ApexGuest.verified()){if($('usdtBal'))$('usdtBal').textContent='—';return;}
  if(!useServer())recomputeLocalLocked();
  const QC=quoteCcy();
  if($('qccy'))$('qccy').textContent=QC;
  $('usdtBal').textContent=fmt(bal(QC),2);
  const ft=$('feeTotal');if(ft)ft.textContent=fmt(feeTotal,2)+' USDT';
  if($('availTxt')){var c=side==='buy'?QC:cur.b,dd=side==='buy'?2:qdec();
    var txt=fmt(avail(c),dd)+' '+c;
    if(lockedOf(c)>1e-8)txt+=' · محجوز '+fmt(lockedOf(c),dd);
    $('availTxt').textContent=txt;}
  if(typeof updateDtCounts==='function')updateDtCounts();
  if(curDtab==='bal'&&typeof renderDtBal==='function')renderDtBal();
}

/* ===== التشغيل ===== */
/* ===== سجل التحويلات (Transaction History) + تنبيه عند نجاح تحويل جديد ===== */
var XFERS=[];var _xferSeen=null;var _xferInit=false;
function fmtTime(t){var d=new Date(t);return d.toLocaleString('en-GB',{hour:'2-digit',minute:'2-digit',day:'2-digit',month:'2-digit'});}
function renderXfers(){
  var body=$('xferList');if(!body)return;
  var list=XFERS.filter(function(t){return t&&t.type==='transfer_internal';});
  var cnt=$('xferCount');if(cnt)cnt.textContent=list.length;
  if(!list.length){body.innerHTML='<div class="xempty">لا توجد عمليات تحويل بعد</div>';return;}
  body.innerHTML=list.slice(0,20).map(function(t){
    var toSpot=(t.to==='spot')||(t.direction==='futures_to_spot');
    var cls=toSpot?'in':'out';var arrow=toSpot?'↓':'↑';
    var title=toSpot?'تحويل إلى الفوري':'تحويل إلى العقود';
    var curc=String(t.currency||'USDT');var amt=Number(t.amount||0);
    return '<div class="xitem"><div class="l"><span class="ar '+cls+'">'+arrow+'</span>'+
      '<div class="tx"><b>'+title+'</b><span>'+fmtTime(t.t||t.time||t.ts||Date.now())+'</span></div></div>'+
      '<div class="r '+cls+'">'+(toSpot?'+':'-')+fmt(amt,curc==='USDT'?2:6)+' '+curc+'</div></div>';
  }).join('');
}
async function pullXfers(){
  if(!TOK)return;
  try{
    var r=await fetch('/api/wallet/transactions',{headers:{'Authorization':'Bearer '+TOK}});
    if(!r.ok)return;var d=await r.json();var rows=(d&&d.transactions)||[];
    XFERS=rows;
    var internal=rows.filter(function(t){return t&&t.type==='transfer_internal';});
    var sig=internal.length+'|'+(internal[0]?((internal[0].t||internal[0].time||'')+''+(internal[0].amount||'')):'');
    if(_xferInit&&sig!==_xferSeen&&internal.length){
      var t0=internal[0];var toSpot=(t0.to==='spot')||(t0.direction==='futures_to_spot');
      toast('✔ تم '+(toSpot?'استلام':'إرسال')+' تحويل '+fmt(Number(t0.amount||0),2)+' '+String(t0.currency||'USDT')+' بنجاح');
      pullWallet();
    }
    _xferSeen=sig;_xferInit=true;
    renderXfers();
  }catch(e){}
}
/* ===== وضع التداول الافتراضي (ديمو) + شريط التنقل + تبويبات البيانات ===== */
function toggleDemo(on){if(!ApexGuest.allow())return;
  DEMO=!!on;
  try{localStorage.setItem('apex_demo',DEMO?'1':'0');}catch(e){}
  wallet=DEMO?loadDemoWallet():loadWallet();
  lockedMap={};
  pendingOrders=loadPend();
  var db=$('demoBar');if(db)db.classList.toggle('on',DEMO);
  var bn=$('demoBanner');if(bn)bn.classList.toggle('on',DEMO);
  var ck=$('demoChk');if(ck)ck.checked=DEMO;
  recomputeLocalLocked();
  if(useServer()){try{pullWallet();}catch(e){}try{loadServerOrders();}catch(e){}}
  renderPending();if(typeof renderSheetLists==='function')renderSheetLists();updateBalDisplay();
  if(typeof APX!=='undefined'&&APX&&APX.is&&APX.is(cur.s))updatePairSub();
  toast(DEMO?'تم تفعيل الوضع التجريبي — تتداول برصيد افتراضي':'تم إيقاف الوضع التجريبي — عدت إلى رصيدك الحقيقي');
}
function goConvert(){try{location.href='convert.html';}catch(e){soon('تحويل العملة');}}
function goFutures(){try{location.href='futures.html';}catch(e){soon('العقود الآجلة');}}

var curDtab='orders';
function pickDtab(name){
  curDtab=name;
  var tabs=document.querySelectorAll('.dtab');[].slice.call(tabs).forEach(function(e){e.classList.toggle('on',e.dataset.dt===name);});
  var o=$('dtOrders'),b=$('dtBal'),bo=$('dtBots');
  if(o)o.style.display=name==='orders'?'':'none';
  if(b)b.style.display=name==='bal'?'':'none';
  if(bo)bo.style.display=name==='bots'?'':'none';
  if(name==='orders')renderDtOrders();else if(name==='bal')renderDtBal();else renderDtBots();
}
function renderDtOrders(){
  var el=$('dtOrders');if(!el)return;
  if(!pendingOrders.length){el.innerHTML='<div class="hempty">لا توجد طلبات مفتوحة</div>';return;}
  el.innerHTML=pendingOrders.map(function(o){
    if(o.type==='tpsl'){
      var tb=(o.tp?('جني '+fmt(o.tp,pdec(o.tp))):'')+(o.sl?((o.tp?' · ':'')+'إيقاف '+fmt(o.sl,pdec(o.sl))):'');
      return '<div class="hrow"><div class="hx"><b class="pill-sell">TP/SL · '+(o.b||'')+'/'+(o.qc||'USDT')+'</b><small>بيع '+fmt(o.q,6)+' · '+tb+'</small></div>'+
        '<button class="pcancel" onclick="cancelPending(\''+o.id+'\');renderDtOrders();">إلغاء</button></div>';
    }
    var isBuy=o.side==='buy';
    return '<div class="hrow"><div class="hx"><b class="'+(isBuy?'pill-buy':'pill-sell')+'">'+(isBuy?'شراء':'بيع')+' '+(o.b||'')+'/'+(o.qc||'USDT')+'</b>'+
      '<small>'+fmt(o.q,6)+' @ '+fmt(o.p,pdec(o.p))+' · الإجمالي '+fmt(o.p*o.q,2)+' '+(o.qc||'USDT')+'</small></div>'+
      '<button class="pcancel" onclick="cancelPending(\''+o.id+'\');renderDtOrders();">إلغاء</button></div>';
  }).join('');
}
function renderDtBal(){
  var el=$('dtBal');if(!el)return;
  var items=[];
  for(var c in wallet){var v=Number(wallet[c]||0);if(v>0||c==='USDT')items.push({c:c,v:v,lk:(typeof lockedOf==='function'?lockedOf(c):0)});}
  
  items.sort(function(a,b){return b.v-a.v;});
  if(!items.length){el.innerHTML='<div class="hempty">لا يوجد رصيد بعد</div>';return;}
  el.innerHTML=items.map(function(it){
    var dc=it.c==='USDT'?2:6;var avail2=it.v-(it.lk||0);if(avail2<0)avail2=0;
    return '<div class="brow">'+tradingCoinIcon(it.c)+''+
      '<div class="bnm"><b>'+it.c+'</b><small>'+coinName(it.c)+'</small></div>'+
      '<div class="bamt"><b>'+fmt(it.v,dc)+'</b><small>متاح '+fmt(avail2,dc)+(it.lk>0?(' · محجوز '+fmt(it.lk,dc)):'')+'</small></div></div>';
  }).join('');
}
function renderDtBots(){
  var el=$('dtBots');if(!el)return;
  var arr=(typeof gridLoad==='function')?gridLoad():[];
  if(!arr.length){el.innerHTML='<div class="hempty">لا توجد بوتات (شبكات) بعد — أنشئ شبكة من تبويب «الشبكة»</div>';return;}
  el.innerHTML=arr.map(function(x){
    var step=(x.up-x.lo)/x.n;
    return '<div class="gactive-card"><div class="gactive-top"><span class="gsym">'+x.sym+' · شبكة</span><button class="gdel" onclick="gridDel('+x.id+');renderDtBots();updateDtCounts();">إيقاف ×</button></div>'+
      '<div class="gactive-row"><span>النطاق</span><b>'+fmt(x.lo,pdec(x.lo))+' – '+fmt(x.up,pdec(x.up))+'</b></div>'+
      '<div class="gactive-row"><span>عدد الشبكات</span><b>'+x.n+' · '+fmt(step,pdec(step))+'/شبكة</b></div>'+
      '<div class="gactive-row"><span>الاستثمار</span><b>'+fmt(x.inv,2)+' '+(x.q||'USDT')+'</b></div></div>';
  }).join('');
}
function updateDtCounts(){
  var oc=$('dtOrdCnt');if(oc)oc.textContent='('+pendingOrders.length+')';
  var bc=$('dtBalCnt');if(bc){var n=0;for(var c in wallet){if(Number(wallet[c]||0)>0)n++;}bc.textContent='('+n+')';}
  var bt=$('dtBotCnt');if(bt){var g=(typeof gridLoad==='function')?gridLoad().length:0;bt.textContent='('+g+')';}
}

/* ===== آخر عملة فتحها المستخدم (تُفتح تلقائياً في الزيارة القادمة) ===== */
function lastSymSaved(){try{return String(localStorage.getItem('apex_last_sym')||'').toUpperCase();}catch(e){return '';}}
function saveLastSym(s){try{if(s)localStorage.setItem('apex_last_sym',String(s).toUpperCase());}catch(e){}}
function init(){
  /* أولوية العملة: رابط ?symbol= ثم آخر عملة فتحها المستخدم ثم BTC */
  var qsym='';
  try{qsym=(new URLSearchParams(location.search).get('symbol')||'').toUpperCase();}catch(e){}
  var _want=qsym||lastSymSaved()||'BTCUSDT';
  if(_want){
    let idx=SYMBOLS.findIndex(x=>x.s===_want);
    if(idx<0){SYMBOLS.unshift({s:_want,b:splitSym(_want).base,q:splitSym(_want).quote});idx=0;}
    cur=SYMBOLS[idx];
    saveLastSym(cur.s);
  }
  buildTabs();$('pairName').innerHTML=cur.b+'<small>/'+quoteCcy()+'</small>';updatePairSub();
  const on=document.querySelector('.symtab.on');if(on&&on.scrollIntoView)on.scrollIntoView({inline:'center',block:'nearest'});
  updateBalDisplay();initChart();loadKlines();startFeed();
  var _db=$('demoBar');if(_db)_db.classList.toggle('on',DEMO);
  var _bn=$('demoBanner');if(_bn)_bn.classList.toggle('on',DEMO);
  var _ck=$('demoChk');if(_ck)_ck.checked=DEMO;
  renderPending();
  if(useServer())loadServerOrders();
  pickDtab('orders');
  renderXfers();
  $('mask').addEventListener('click',closeSheet);
}
init();

/* ===================== أقسام التداول + القائمة + السجل/الأرصدة/الطلبات ===================== */
function soon(name){toast((name||'هذه الميزة')+' — قريباً');}

function _openSheet(id){
  closeSheets(true);
  var m=$('sheetMask'),s=$(id);
  if(m)m.classList.add('on');
  if(s)requestAnimationFrame(function(){s.classList.add('on');});
}
function closeSheets(skipMask){
  ['menuSheet','histSheet','balSheet','ordSheet','modeSheet'].forEach(function(id){var s=$(id);if(s)s.classList.remove('on');});
  if(!skipMask){var m=$('sheetMask');if(m)m.classList.remove('on');}
}
function openMenu(){_openSheet('menuSheet');}
function tradeMode(){_openSheet('modeSheet');}

/* ---- السجل: بيع/شراء + كافة العمليات ---- */
var _histTab='all';
function openHist(){if(!ApexGuest.allow())return;_histTab='all';_syncHistTabs();_openSheet('histSheet');if(TOK&&typeof pullXfers==='function')pullXfers().then(renderHist).catch(function(){});renderHist();}
function histTab(t){_histTab=t;_syncHistTabs();renderHist();}
function _syncHistTabs(){document.querySelectorAll('#histSheet .hstab').forEach(function(x){x.classList.toggle('on',x.dataset.h===_histTab);});}
function _opLabel(t){
  var ty=String(t.type||'');
  if(ty==='transfer_internal'){var toSpot=(t.to==='spot')||(t.direction==='futures_to_spot');return {title:toSpot?'تحويل → الفوري':'تحويل → العقود',sign:toSpot?'+':'-',cls:toSpot?'pill-buy':'pill-sell'};}
  if(ty.indexOf('deposit')>=0)return {title:'إيداع',sign:'+',cls:'pill-buy'};
  if(ty.indexOf('withdraw')>=0)return {title:'سحب',sign:'-',cls:'pill-sell'};
  if(ty.indexOf('fee')>=0)return {title:'عمولة',sign:'-',cls:'pill-sell'};
  return {title:(t.title||ty||'عملية'),sign:'',cls:''};
}
function renderHist(){
  var el=$('histBody');if(!el)return;
  var rows=[];
  if(_histTab==='all'||_histTab==='trades'){
    (history||[]).forEach(function(h){rows.push({t:h.t||0,kind:'trade',d:h});});
  }
  if(_histTab==='all'||_histTab==='ops'){
    (XFERS||[]).forEach(function(x){rows.push({t:(x.t||x.time||x.ts||0),kind:'op',d:x});});
  }
  rows.sort(function(a,b){return (b.t||0)-(a.t||0);});
  if(!rows.length){el.innerHTML='<div class="hempty">لا توجد عمليات بعد</div>';return;}
  el.innerHTML=rows.slice(0,80).map(function(r){
    if(r.kind==='trade'){
      var h=r.d;var isBuy=h.side==='buy';var qc=(splitSym(h.sym||'').quote)||'USDT';
      return '<div class="hrow"><div class="hx"><b class="'+(isBuy?'pill-buy':'pill-sell')+'">'+(isBuy?'شراء':'بيع')+' '+ (h.b||splitSym(h.sym||'').base) +'</b>'+
        '<small>'+fmt(h.q,6)+' @ '+fmt(h.p,pdec(h.p))+' · '+fmtTime(h.t||Date.now())+'</small></div>'+
        '<div class="hv '+(isBuy?'pill-buy':'pill-sell')+'">'+(isBuy?'-':'+')+fmt(h.val||(h.p*h.q),2)+' '+qc+'</div></div>';
    }
    var x=r.d;var lb=_opLabel(x);var curc=String(x.currency||'USDT');var amt=Number(x.amount||0);
    return '<div class="hrow"><div class="hx"><b>'+lb.title+'</b><small>'+fmtTime(r.t||Date.now())+'</small></div>'+
      '<div class="hv '+lb.cls+'">'+lb.sign+fmt(amt,curc==='USDT'?2:6)+' '+curc+'</div></div>';
  }).join('');
}

/* ---- الأرصدة ---- */
function openBal(){if(!ApexGuest.allow())return;_openSheet('balSheet');if(TOK&&typeof pullWallet==='function')pullWallet().then(renderBal).catch(function(){});renderBal();}
function renderBal(){
  var el=$('balBody');if(!el)return;
  var items=[];
  for(var c in wallet){var v=Number(wallet[c]||0);if(v>0||c==='USDT')items.push({c:c,v:v,lk:(typeof lockedOf==='function'?lockedOf(c):0)});}
  
  items.sort(function(a,b){return b.v-a.v;});
  if(!items.length){el.innerHTML='<div class="hempty">لا يوجد رصيد بعد</div>';return;}
  el.innerHTML=items.map(function(it){
    var dc=it.c==='USDT'?2:6;var avail2=it.v-(it.lk||0);if(avail2<0)avail2=0;
    return '<div class="brow">'+tradingCoinIcon(it.c)+''+
      '<div class="bnm"><b>'+it.c+'</b><small>'+coinName(it.c)+'</small></div>'+
      '<div class="bamt"><b>'+fmt(it.v,dc)+'</b><small>متاح '+fmt(avail2,dc)+(it.lk>0?(' · محجوز '+fmt(it.lk,dc)):'')+'</small></div></div>';
  }).join('');
}

/* ---- الطلبات المفتوحة (نفس الأوامر المعلّقة) ---- */
function openOrders(){if(!ApexGuest.allow())return;_openSheet('ordSheet');if(TOK&&typeof loadServerOrders==='function'){try{loadServerOrders();}catch(e){}}renderOrd();}
function renderOrd(){
  var el=$('ordBody');if(!el)return;
  if(!pendingOrders.length){el.innerHTML='<div class="hempty">لا توجد طلبات مفتوحة</div>';return;}
  el.innerHTML=pendingOrders.map(function(o){
    if(o.type==='tpsl'){
      var tb=(o.tp?('جني '+fmt(o.tp,pdec(o.tp))):'')+(o.sl?((o.tp?' · ':'')+'إيقاف '+fmt(o.sl,pdec(o.sl))):'');
      return '<div class="hrow"><div class="hx"><b class="pill-sell">TP/SL · '+(o.b||'')+'/'+(o.qc||'USDT')+'</b><small>بيع '+fmt(o.q,6)+' · '+tb+'</small></div>'+
        '<button class="pcancel" onclick="cancelPending(\''+o.id+'\');renderOrd();">إلغاء</button></div>';
    }
    var isBuy=o.side==='buy';
    return '<div class="hrow"><div class="hx"><b class="'+(isBuy?'pill-buy':'pill-sell')+'">'+(isBuy?'شراء':'بيع')+' '+(o.b||'')+'/'+(o.qc||'USDT')+'</b>'+
      '<small>'+fmt(o.q,6)+' @ '+fmt(o.p,pdec(o.p))+' · الإجمالي '+fmt(o.p*o.q,2)+' '+(o.qc||'USDT')+'</small></div>'+
      '<button class="pcancel" onclick="cancelPending(\''+o.id+'\');renderOrd();">إلغاء</button></div>';
  }).join('');
}
/* تحديث فوري لصفحة التداول عند تغيّر سعر APX من لوحة الأدمن */
if(window.APX&&APX.onChange){APX.onChange(function(){try{if(APX.is(cur.s)){pollTicker();if(typeof pollDepth==='function')pollDepth();}if(typeof refreshSymTicks==='function')refreshSymTicks();}catch(e){}});}

/* زر المفضلة (النجمة) + تأثيرات تفاعلية */
(function(){
  var fb=$('favBtn');
  if(fb){
    var sv=fb.querySelector('svg');
    function curSym(){return (cur&&cur.s)?cur.s:'BTCUSDT';}
    function refreshFav(){try{fb.classList.toggle('star-off',!isFav(curSym()));}catch(e){}}
    fb.addEventListener('click',function(){
      var sym=curSym();var on=isFav(sym);setFav(sym,!on);
      refreshFav();
      if(sv){sv.parentNode.classList.remove('star-pop');void sv.offsetWidth;fb.classList.add('star-pop');setTimeout(function(){fb.classList.remove('star-pop');},460);}
      if(typeof toast==='function')toast(on?'أُزيل من المفضلة ☆':'★ أُضيف إلى المفضلة');
    });
    window.refreshFav=refreshFav;refreshFav();
  }
  var bb=$('bellBtn');
  if(bb){
    bb.addEventListener('click',function(){
      bb.classList.remove('bell-ring');void bb.offsetWidth;bb.classList.add('bell-ring');setTimeout(function(){bb.classList.remove('bell-ring');},660);
      openAlert();
    });
  }
})();

/* ===== تنبيهات السعر (داخل وخارج التطبيق) ===== */
var AL_DIR='up';
function ALKEY(){return 'apex_alerts_'+_uid(TSESS.email);}
function loadAlerts(){try{var a=JSON.parse(localStorage.getItem(ALKEY())||'[]');return Array.isArray(a)?a:[];}catch(e){return [];}}
function saveAlerts(a){try{localStorage.setItem(ALKEY(),JSON.stringify(a));}catch(e){}}
function beep(){try{var a=new (window.AudioContext||window.webkitAudioContext)();var o=a.createOscillator(),g=a.createGain();o.connect(g);g.connect(a.destination);o.type='sine';o.frequency.value=880;g.gain.setValueAtTime(.001,a.currentTime);g.gain.exponentialRampToValueAtTime(.25,a.currentTime+.02);g.gain.exponentialRampToValueAtTime(.001,a.currentTime+.5);o.start();o.stop(a.currentTime+.5);}catch(e){}}
function notifyAlert(title,body){if('Notification' in window&&Notification.permission==='granted'){try{new Notification(title,{body:body});}catch(e){}}beep();if(typeof toast==='function')toast(title+' · '+body);}
function ensureNotifPerm(){try{if('Notification' in window&&Notification.permission==='default'){Notification.requestPermission();}}catch(e){}}
function dirOp(d){return d==='up'?'≥':d==='down'?'≤':'=';}
function pickAlDir(el){AL_DIR=el.dataset.d;[].forEach.call(document.querySelectorAll('#alDlg .al-dir'),function(x){x.classList.toggle('on',x===el);});}
function openAlert(){
  var sym=(cur&&cur.s)?cur.s:'BTCUSDT';
  $('alSym').textContent=(cur&&cur.b?cur.b:sym);
  $('alCur').textContent=mark?fmt(mark,pdec(mark))+' '+quoteCcy():'--';
  $('alPrice').value=mark?(+mark).toFixed(pdec(mark)):'';
  AL_DIR='up';[].forEach.call(document.querySelectorAll('#alDlg .al-dir'),function(x){x.classList.toggle('on',x.dataset.d==='up');});
  $('alNote').textContent=('Notification' in window)?(Notification.permission==='granted'?'التنبيهات خارج التطبيق مفعّلة ✓':'سيُطلب إذن الإشعارات عند التفعيل (لتصلك خارج التطبيق)'):'';
  renderAlertList();
  $('alMask').classList.add('on');$('alDlg').classList.add('on');
  ensureNotifPerm();
  setTimeout(function(){var p=$('alPrice');if(p)p.focus();},60);
}
function closeAlert(){$('alMask').classList.remove('on');$('alDlg').classList.remove('on');}
function saveAlert(){
  var sym=(cur&&cur.s)?cur.s:'BTCUSDT';var base=(cur&&cur.b)?cur.b:sym;var quote=quoteCcy();
  var target=parseFloat(($('alPrice').value||'').replace(/[^0-9.]/g,''));
  if(!isFinite(target)||target<=0){$('alNote').textContent='أدخِل سعراً صحيحاً';return;}
  ensureNotifPerm();
  var list=loadAlerts();
  list.unshift({id:Date.now()+'_'+Math.random().toString(36).slice(2,6),sym:sym,base:base,quote:quote,dir:AL_DIR,target:target,triggered:false,created:Date.now()});
  saveAlerts(list);
  if(typeof toast==='function')toast('✓ تم تفعيل تنبيه: '+base+' '+dirOp(AL_DIR)+' '+fmt(target,pdec(target))+' '+quote);
  refreshBellState();renderAlertList();
}
function delAlert(id){var list=loadAlerts().filter(function(a){return a.id!==id;});saveAlerts(list);refreshBellState();renderAlertList();}
window.delAlert=delAlert;window.pickAlDir=pickAlDir;window.openAlert=openAlert;window.closeAlert=closeAlert;window.saveAlert=saveAlert;
function renderAlertList(){
  var el=$('alList');if(!el)return;var sym=(cur&&cur.s)?cur.s:'BTCUSDT';
  var list=loadAlerts().filter(function(a){return a.sym===sym;});
  if(!list.length){el.innerHTML='<div class="al-empty">لا توجد تنبيهات لهذه العملة</div>';return;}
  el.innerHTML=list.map(function(a){return '<div class="al-item'+(a.triggered?' done':'')+'"><span class="al-txt">'+esc2(a.base)+' '+dirOp(a.dir)+' '+fmt(a.target,pdec(a.target))+' '+esc2(a.quote)+(a.triggered?' ✔':'')+'</span><button class="al-del" onclick="delAlert(\''+a.id+'\')" aria-label="حذف">✕</button></div>';}).join('');
}
function esc2(s){return String(s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];});}
function refreshBellState(){var bb=$('bellBtn');if(!bb)return;var sym=(cur&&cur.s)?cur.s:'BTCUSDT';var has=loadAlerts().some(function(a){return a.sym===sym&&!a.triggered;});bb.classList.toggle('bell-on',has);}
function checkAlerts(sym,price){
  if(!isFinite(price))return;var list=loadAlerts();var dirty=false;
  list.forEach(function(a){if(!a||a.triggered||a.sym!==sym)return;
    var hit=a.dir==='up'?(price>=a.target):a.dir==='down'?(price<=a.target):(Math.abs(price-a.target)<=a.target*0.0005);
    if(hit){a.triggered=true;a.hitPrice=price;dirty=true;notifyAlert('🔔 تنبيه سعر '+a.base,a.base+'/'+a.quote+' '+dirOp(a.dir)+' '+fmt(a.target,pdec(a.target))+' ← الآن '+fmt(price,pdec(price))+' '+a.quote);}
  });
  if(dirty){saveAlerts(list);refreshBellState();if($('alDlg').classList.contains('on'))renderAlertList();}
}
window.checkAlerts=checkAlerts;
(function(){var m=$('alMask');if(m)m.addEventListener('click',closeAlert);try{refreshBellState();}catch(e){}})();

/* تزامن الرصيد مع السيرفر (شحن الإدارة والتحويلات) */
(function(){
  if(!TOK)return;
  pullWallet();
  setInterval(function(){if(!document.hidden)pullWallet();},20000);
  pullXfers();
  setInterval(function(){if(!document.hidden)pullXfers();},15000);
  loadServerOrders();
  setInterval(function(){if(!document.hidden)loadServerOrders();},10000);
  pollNotifs();
  setInterval(function(){if(!document.hidden)pollNotifs();},15000);
  syncSeen();
  setInterval(syncSeen,20000);
})();
/* ===== (1) القائمة المنسدلة للعملات ===== */
function toggleSymDrop(){var d=$('symDrop');if(!d)return;var open=!d.classList.contains('on');d.classList.toggle('on',open);var ct=document.querySelector('#pairTop .caret');if(ct)ct.textContent=open?'▴':'▾';if(open){buildSymDrop();var s=$('sdSearch');if(s){s.value='';setTimeout(function(){s.focus();},40);}}}
var symTickBusy=false;
function tradingVisible(el) {
  if(!el||document.hidden||!el.getClientRects().length)return false;
  var r=el.getBoundingClientRect();
  if(r.bottom<=0||r.top>=innerHeight||r.right<=0||r.left>=innerWidth)return false;
  var p=el.parentElement;
  while(p){var st=getComputedStyle(p);if(/auto|scroll|hidden/.test(st.overflowY)){var pr=p.getBoundingClientRect();if(r.bottom<=pr.top||r.top>=pr.bottom)return false;}p=p.parentElement;}
  return true;
}
async function refreshSymTicks(){
  if(document.hidden||symTickBusy)return;
  var drop=$('symDrop');if(!drop||!drop.classList.contains('on'))return;
  var visible=[].filter.call(drop.querySelectorAll('.sd-item[data-symbol]'),tradingVisible);
  var need=visible.map(el=>el.dataset.symbol).filter(s=>!(window.APX&&APX.is(s))&&(!symTick[s]||Date.now()-symTick[s].t>=10000));
  if(!need.length)return;
  symTickBusy=true;
  try {
    var r=await fetch(API_BASE+'/api/markets?symbols='+encodeURIComponent(need.join(',')));
    if(!r.ok)return;var arr=await r.json();if(!Array.isArray(arr))return;
    arr.forEach(function(d){symTick[d.s]={p:Number(d.c),c:Number(d.P)||0,t:Date.now()};});
    // Update numbers in place; never rebuild the list on each response.
    visible.forEach(function(el){var t=symTick[el.dataset.symbol];if(!t)return;el.querySelector('.sd-px').textContent=fmt(t.p,pdec(t.p));var cg=el.querySelector('.sd-cg');cg.textContent=(t.c>=0?'+':'')+t.c.toFixed(2)+'%';cg.classList.toggle('up',t.c>=0);cg.classList.toggle('down',t.c<0);});
  }catch(_){}finally{symTickBusy=false;}
}
setInterval(function(){if(!document.hidden)refreshSymTicks();},10000);
var symScrollTimer;
document.addEventListener('scroll',function(e){if(e.target&&e.target.closest&&e.target.closest('#symDrop')){clearTimeout(symScrollTimer);symScrollTimer=setTimeout(refreshSymTicks,180);}},true);
document.addEventListener('visibilitychange',function(){if(!document.hidden)refreshSymTicks();});
function buildSymDrop(flt){flt=(flt||'').trim().toUpperCase();
  // ترتيب البحث: العملات التي تبدأ بالحرف/النص أولاً (أول حرف) ثم المطابقات الجزئية
  var all=SYMBOLS.map(function(x,i){return {x:x,i:i};});
  var rows;
  if(!flt){rows=all;}
  else{
    var starts=[],contains=[];
    all.forEach(function(o){var b=o.x.b.toUpperCase(),nm=coinName(o.x.b).toUpperCase();
      if(b.indexOf(flt)===0||nm.indexOf(flt)===0){starts.push(o);}
      else if(b.indexOf(flt)>=0||nm.indexOf(flt)>=0||o.x.s.indexOf(flt)>=0){contains.push(o);}});
    rows=starts.concat(contains);
  }
  setTimeout(refreshSymTicks,0);
  var html=rows.map(function(o){var x=o.x,i=o.i;var t=symTick[x.s];var px=t?fmt(t.p,pdec(t.p)):'--';var cg=t?((t.c>=0?'+':'')+t.c.toFixed(2)+'%'):'--';var cls=t?(t.c>=0?'up':'down'):'';var fav='';try{fav=isFav(x.s)?'★':'☆';}catch(e){fav='☆';}
    return '<div class="sd-item'+(x.s===cur.s?' on':'')+'" data-symbol="'+x.s+'" onclick="chooseSym('+i+')">'+tradingCoinIcon(x.b)+'<span class="sd-fav">'+fav+'</span><span class="sd-nm"><b>'+x.b+'</b><small>/'+(x.q||splitSym(x.s).quote)+'</small><em>'+coinName(x.b)+'</em></span><span class="sd-px">'+px+'</span><span class="sd-cg '+cls+'">'+cg+'</span></div>';}).join('');
  var lst=$('sdList');if(lst)lst.innerHTML=html||'<div class="sd-empty">لا توجد نتائج</div>';}
function chooseSym(i){applySymByIndex(i);toggleSymDrop();}

/* ===== مساعد APX الذكي: محادثة تحليلية عن العملة المفتوحة (تحليل حيّ من بيانات الشارت) ===== */
function aiEsc(s){return String(s==null?'':s).replace(/[&<>"]/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c];});}
function aiPush(role,text){var b=$('aiBody');if(!b)return;var d=document.createElement('div');d.className='ac-msg '+(role==='me'?'me':'ai');d.innerHTML=aiEsc(text);b.appendChild(d);b.scrollTop=b.scrollHeight;}
function aiNum(x,d){return (isFinite(x)?Number(x):0).toLocaleString('en-US',{maximumFractionDigits:(d==null?2:d)});}
function aiStats(){
  var d=(lastKData&&lastKData.length)?lastKData:null;
  var price=parseFloat(($('price').textContent||'').replace(/[^\d.\-]/g,''))||(d?d[d.length-1].close:0);
  var chgRaw=($('chg').textContent||'');var chg=parseFloat(chgRaw.replace(/[^\d.\-]/g,''))||0;if(/-/.test(chgRaw))chg=-Math.abs(chg);
  var hi=parseFloat(($('hi').textContent||'').replace(/[^\d.\-]/g,''))||0;
  var lo=parseFloat(($('lo').textContent||'').replace(/[^\d.\-]/g,''))||0;
  var vol=($('vol').textContent||'').trim();
  var rsiv=null;
  var macdDif=null,macdDea=null,macdHist=null,histPrev=null;
  var trend='محايد',mom=0,m7=null,m25=null,m99=null;
  if(d&&d.length>=30){
    var s7=sma(d,7),s25=sma(d,25),s99=d.length>=99?sma(d,99):[];
    m7=s7.length?s7[s7.length-1].value:null;m25=s25.length?s25[s25.length-1].value:null;m99=s99.length?s99[s99.length-1].value:null;
    if(m7&&m25)trend=(m7>m25)?'صاعد':'هابط';
    var n=Math.min(14,d.length-1);mom=((d[d.length-1].close/d[d.length-1-n].close)-1)*100;
    try{var rr=rsi(d,14);if(rr.length)rsiv=rr[rr.length-1].value;}catch(e){}
    if(d.length>=35&&typeof macd==='function'){try{var mc=macd(d);if(mc.dif.length){macdDif=mc.dif[mc.dif.length-1].value;macdDea=mc.dea[mc.dea.length-1].value;macdHist=mc.hist[mc.hist.length-1].value;if(mc.hist.length>=2)histPrev=mc.hist[mc.hist.length-2].value;}}catch(e){}}
  }
  if(rsiv==null){var rd=parseFloat(($('rsiVal')?$('rsiVal').textContent:''));if(isFinite(rd))rsiv=rd;}
  return {price:price,chg:chg,hi:hi,lo:lo,vol:vol,rsi:rsiv,trend:trend,mom:mom,m7:m7,m25:m25,m99:m99,macdDif:macdDif,macdDea:macdDea,macdHist:macdHist,histPrev:histPrev,dec:(typeof pdec==='function'?pdec(price):2)};
}
function aiOverview(st){
  var c=cur.b,q=quoteCcy();var dir=st.chg>=0?'مرتفعة':'منخفضة';var L=[];
  L.push('📊 تحليل '+c+'/'+q+' (لحظي):');
  L.push('• السعر الحالي: '+aiNum(st.price,st.dec)+' '+q+' — '+dir+' '+(st.chg>=0?'+':'')+aiNum(st.chg,2)+'% خلال 24س.');
  if(st.hi&&st.lo)L.push('• نطاق 24س: '+aiNum(st.lo,st.dec)+' ↔ '+aiNum(st.hi,st.dec)+' '+q+'.');
  if(st.vol)L.push('• حجم التداول 24س: '+st.vol+'.');
  L.push('• الاتجاه العام: '+st.trend+(st.m7&&st.m25?(' (MA7 '+(st.m7>st.m25?'فوق':'تحت')+' MA25)'):'')+'.');
  if(isFinite(st.mom)&&st.mom)L.push('• الزخم (14 شمعة): '+(st.mom>=0?'+':'')+aiNum(st.mom,2)+'%.');
  if(st.rsi!=null){var r=st.rsi>70?'تشبّع شرائي (احتمال تصحيح)':(st.rsi<30?'تشبّع بيعي (احتمال ارتداد)':'منطقة متوازنة');L.push('• RSI(14): '+aiNum(st.rsi,1)+' — '+r+'.');}
  return L.join('\n');
}
function aiSignal(st){
  var score=0;if(st.trend==='صاعد')score++;else if(st.trend==='هابط')score--;
  if(st.chg>0)score++;else if(st.chg<0)score--;if(isFinite(st.mom)){if(st.mom>1)score++;else if(st.mom<-1)score--;}
  if(st.rsi!=null){if(st.rsi<30)score++;else if(st.rsi>70)score--;}
  var v=score>=2?'ميول شرائي (Bullish)':(score<=-2?'ميول بيعي (Bearish)':'محايد/تراوح');
  return '⚖️ الإشارة الفنية: '+v+'.\nالمؤشرات تدمج الاتجاه والزخم والـRSI. ليست توصية مالية — القرار وإدارة المخاطر عليك.';
}
function aiLevels(st){var q=quoteCcy();var L=['🎯 المستويات:'];
  if(st.hi)L.push('• مقاومة قريبة: '+aiNum(st.hi,st.dec)+' '+q+' (قمة 24س).');
  if(st.lo)L.push('• دعم قريب: '+aiNum(st.lo,st.dec)+' '+q+' (قاع 24س).');
  if(st.m25)L.push('• متوسط MA25: '+aiNum(st.m25,st.dec)+' '+q+' (محور الاتجاه).');
  return L.join('\n');
}
function aiMacd(st){
  if(st.macdDif==null)return 'MACD مو جاهز لسّا — محتاج شموع أكتر. جرّب ترجع بالشارت للخلف شوي.';
  var cross=(st.macdDif>st.macdDea)?'DIF فوق DEA → تقاطع إيجابي (زخم صاعد)':'DIF تحت DEA → تقاطع سلبي (زخم هابط)';
  var hd=(st.histPrev!=null)?((st.macdHist>=st.histPrev)?'الهستوجرام بيتوسع (زخم بيقوى)':'الهستوجرام بيضيق (زخم بيضعف)'):'';
  var L=['📈 MACD (12,26,9) لـ '+cur.b+':'];
  L.push('• DIF: '+aiNum(st.macdDif,st.dec>2?st.dec:4)+' · DEA: '+aiNum(st.macdDea,st.dec>2?st.dec:4));
  L.push('• الهستوجرام: '+(st.macdHist>=0?'+':'')+aiNum(st.macdHist,st.dec>2?st.dec:4)+' ('+(st.macdHist>=0?'موجب':'سالب')+')');
  L.push('• '+cross+'.');if(hd)L.push('• '+hd+'.');
  return L.join('\n');
}
function aiMomentum(st){
  var L=['⚡ الزخم والـRSI لـ '+cur.b+':'];
  if(st.rsi!=null){var r=st.rsi>70?'تشبّع شرائي — احتمال تصحيح/هبوط':(st.rsi<30?'تشبّع بيعي — احتمال ارتداد':(st.rsi>=50?'فوق 50 — ميول إيجابي':'تحت 50 — ميول ضعيف'));L.push('• RSI(14): '+aiNum(st.rsi,1)+' — '+r+'.');}
  if(isFinite(st.mom))L.push('• زخم آخر 14 شمعة: '+(st.mom>=0?'+':'')+aiNum(st.mom,2)+'%.');
  if(st.m7&&st.m25)L.push('• MA7 '+(st.m7>st.m25?'فوق':'تحت')+' MA25 → الزخم القصير '+(st.m7>st.m25?'لصالح الصاعدين':'لصالح الهابطين')+'.');
  return L.join('\n');
}
function aiScore(st){var s=0;
  if(st.trend==='صاعد')s++;else if(st.trend==='هابط')s--;
  if(st.chg>0)s++;else if(st.chg<0)s--;
  if(isFinite(st.mom)){if(st.mom>1)s++;else if(st.mom<-1)s--;}
  if(st.rsi!=null){if(st.rsi<30)s++;else if(st.rsi>70)s--;else if(st.rsi>55)s+=0.5;else if(st.rsi<45)s-=0.5;}
  if(st.macdDif!=null){if(st.macdDif>st.macdDea)s++;else s--;if(st.histPrev!=null){if(st.macdHist>st.histPrev)s+=0.5;else s-=0.5;}}
  return s;
}
function aiOpinion(st){
  var s=aiScore(st);var q=quoteCcy();
  var verdict,emo;
  if(s>=2.5){verdict='إيجابي / ميول صاعد واضح';emo='🟢';}
  else if(s>=1){verdict='إيجابي حذر (ميول صاعد خفيف)';emo='🟢';}
  else if(s<=-2.5){verdict='سلبي / ميول هابط واضح';emo='🔴';}
  else if(s<=-1){verdict='سلبي حذر (ميول هابط خفيف)';emo='🔴';}
  else{verdict='محايد / تراوح — ما في إشارة قوية';emo='⚪';}
  var L=[emo+' رأيي الفني بـ '+cur.b+'/'+q+' هلّق: '+verdict+'.'];
  L.push('');
  L.push('ليش هيك — قراءة مباشرة للمؤشرات:');
  L.push('• الاتجاه: '+st.trend+(st.m7&&st.m25?(' (MA7 '+(st.m7>st.m25?'فوق':'تحت')+' MA25)'):'')+'.');
  L.push('• التغير 24س: '+(st.chg>=0?'+':'')+aiNum(st.chg,2)+'% · زخم: '+(st.mom>=0?'+':'')+aiNum(st.mom,2)+'%.');
  if(st.rsi!=null)L.push('• RSI(14): '+aiNum(st.rsi,1)+' ('+(st.rsi>70?'متشبّع شرائيًا':st.rsi<30?'متشبّع بيعيًا':'متوازن')+').');
  if(st.macdDif!=null)L.push('• MACD: '+((st.macdDif>st.macdDea)?'تقاطع إيجابي':'تقاطع سلبي')+' · هستوجرام '+(st.macdHist>=0?'موجب':'سالب')+'.');
  if(st.hi&&st.lo)L.push('• المدى: دعم '+aiNum(st.lo,st.dec)+' · مقاومة '+aiNum(st.hi,st.dec)+'.');
  L.push('');
  if(s>=1)L.push('الخلاصة: الصورة الفنية مائلة للشراء طالما سعر فوق الدعم '+aiNum(st.lo||st.m25||st.price,st.dec)+'. اكسر الدعم بيلغي الميول.');
  else if(s<=-1)L.push('الخلاصة: الصورة الفنية ضاغطة للأسفل — الأفضل انتظار تثبّت فوق '+aiNum(st.m25||st.price,st.dec)+' قبل أي دخول.');
  else L.push('الخلاصة: السوق متردد — الأفضل تنتظر كسر واضح لـ '+aiNum(st.hi||st.price,st.dec)+' (صعود) أو '+aiNum(st.lo||st.price,st.dec)+' (هبوط).');
  L.push('');
  L.push('ℹ️ هاد تحليل فني آلي مبني على الشارت اللحظي — مو توصية مالية، وإدارة المخاطر عليك.');
  return L.join('\n');
}
function coinWelcome(){
  var c=cur.b,nm=(typeof coinName==='function'?coinName(c):c),st=aiStats();
  var dir=st.chg>=0?('طالع '+(st.chg>=0?'+':'')+aiNum(st.chg,2)+'% اليوم 🟢'):('نازل '+aiNum(st.chg,2)+'% اليوم 🔴');
  var intros={
    'BTC':'أهلين! جاي ععملة الملك بيتكوين — أقدم وأكبر عملة رقمية ومرجع السوق كلّو.',
    'ETH':'أهلين! هادي إثيريوم — منصّة العقود الذكية الأولى وثاني أكبر عملة.',
    'APX':'أهلين! هادي عملة APX (Apex) — عملة المنصة الأساسية. بحلللك حركتها بالشارت لحظة بلحظة.'
  };
  var intro=intros[c]||('أهلين! جاي ععملة '+nm+' ('+c+').');
  return intro+'\nالسعر هلّق: '+aiNum(st.price,st.dec)+' '+quoteCcy()+' · '+dir+'.\nاسألني أي شي: «إيش رأيك بـ '+c+'؟»، «شراء ولّا بيع؟»، «RSI»، «MACD»، «الدعم والمقاومة».';
}
function aiAnswer(qs){
  var st=aiStats();var t=(qs||'').toLowerCase();
  if(!qs)return aiOverview(st)+'\n\n'+aiSignal(st);
  if(/رايك|رأيك|رايك|شو راي|ايش راي|إيش رأي|opinion|منيحة|منيح|حلوة|واحدة منيحة|تنصح|نصيح/.test(t))return aiOpinion(st);
  if(/macd|ماكد/.test(t))return aiMacd(st);
  if(/rsi|زخم|momentum|تشب|مومنت/.test(t))return aiMomentum(st);
  if(/شراء|بيع|اشتري|ابيع|signal|إشار|اشار|طلع|نزل|ادخل/.test(t))return aiSignal(st)+'\n\n'+aiOverview(st);
  if(/دعم|مقاوم|level|مستو|target|هدف/.test(t))return aiLevels(st);
  if(/سعر|price|كم|قديش/.test(t))return 'سعر '+cur.b+' الحالي: '+aiNum(st.price,st.dec)+' '+quoteCcy()+' ('+(st.chg>=0?'+':'')+aiNum(st.chg,2)+'% / 24س).';
  if(/اتجاه|trend|ترند|وين رايح/.test(t))return 'الاتجاه العام لـ '+cur.b+': '+st.trend+(st.m7&&st.m25?(' — MA7 '+(st.m7>st.m25?'فوق':'تحت')+' MA25.'):'.')+'\n\n'+aiMomentum(st);
  if(/حجم|volume|سيول/.test(t))return 'حجم تداول '+cur.b+' خلال 24س: '+(st.vol||'غير متوفر')+'.';
  if(/توقع|مستقبل|فوركاست|predict|رح يصير|شو بيصير/.test(t))return aiOpinion(st);
  if(/مرحب|هاي|سلام|hi|hello|كيفك|شلونك|مين انت|من انت/.test(t))return coinWelcome();
  if(/شكر|thanks|تسلم/.test(t))return 'العفو! أي وقت بتحتاج تحليل لـ '+cur.b+' أنا جاهز 👍';
  /* افتراضي ذكي: جاوب برأي حقيقي مبني على المؤشرات بدل رد معلّب */
  return aiOpinion(st);
}
/* مستمع البحث */
(function(){var s=$('sdSearch');if(s)s.addEventListener('input',function(){buildSymDrop(s.value);});})();

var AI_STARTED=false;
function aiSuggChips(){var box=$('aiSugg');if(!box)return;var items=['إيش رأيك بـ '+cur.b+'؟','شراء ولّا بيع؟','RSI و MACD','الدعم والمقاومة'];
  box.innerHTML=items.map(function(x){return '<button onclick="aiQuick(this)">'+aiEsc(x)+'</button>';}).join('');}
function aiQuick(el){var q=el.textContent;$('aiInput').value=q;aiSend();}
function aiReset(){AI_STARTED=false;var b=$('aiBody');if(b)b.innerHTML='';}
function openAiChat(){
  var m=$('aiMask'),c=$('aiChat');if(!m||!c)return;
  $('aiTitle').textContent='مساعد '+cur.b+' الذكي';
  $('aiSub').textContent=coinName(cur.b)+' · تحليل لحظي';
  m.classList.add('on');c.classList.add('on');aiSuggChips();
  if(!AI_STARTED){AI_STARTED=true;
    aiPush('ai',coinWelcome());
    setTimeout(function(){aiPush('ai',aiOpinion(aiStats()));},400);}
}
function closeAiChat(){var m=$('aiMask'),c=$('aiChat');if(m)m.classList.remove('on');if(c)c.classList.remove('on');}
function aiSend(){var inp=$('aiInput');if(!inp)return;var q=(inp.value||'').trim();if(!q)return;
  aiPush('me',q);inp.value='';
  setTimeout(function(){aiPush('ai',aiAnswer(q));},300);}
(function(){var i=$('aiInput');if(i)i.addEventListener('keydown',function(e){if(e.key==='Enter')aiSend();});})();

/* ===== (2) شريط المؤشرات ===== */
var IND_SUB=['RSI','MACD','KDJ'];
var IND_OV=['MA','EMA','BOLL','SAR','SUPER','AVL'];
var IND_LIST=['KDJ','RSI','MACD','VOL','SUPER','AVL','SAR','BOLL','EMA','MA'];
function buildIndTabs(){var w=$('indtabs');if(!w)return;
  w.innerHTML=IND_LIST.map(function(n){var on=(n===curOverlay||n===curSub||(n==='VOL'&&volOn));return '<div class="indtab'+(on?' on':'')+'" data-ind="'+n+'" onclick="pickInd(\''+n+'\')">'+n+'</div>';}).join('');}
function markInd(){var w=$('indtabs');if(!w)return;[].slice.call(w.querySelectorAll('.indtab')).forEach(function(e){var n=e.dataset.ind;var on=(n===curOverlay||n===curSub||(n==='VOL'&&volOn));e.classList.toggle('on',on);});}
var volOn=true;
function pickInd(n){
  if(n==='VOL'){volOn=!volOn;var vp=$('volpane');if(vp)vp.style.display=volOn?'':'none';var ml=document.querySelector('.rsilbl');markInd();return;}
  if(IND_OV.indexOf(n)>=0){curOverlay=(curOverlay===n?'':n);applyOverlay();updateLegend();markInd();return;}
  if(IND_SUB.indexOf(n)>=0){curSub=(curSub===n?'':n);applySub();markInd();return;}
}
/* ===== (2b) حسابات المؤشرات ===== */
function emaArr(d,p){var o=[],k=2/(p+1),e=null;for(var i=0;i<d.length;i++){e=(e==null)?d[i].close:(d[i].close*k+e*(1-k));if(i>=p-1)o.push({time:d[i].time,value:e});}return o;}
function boll(d,p,m){p=p||20;m=m||2;var up=[],mid=[],lo=[];for(var i=0;i<d.length;i++){if(i<p-1)continue;var s=0;for(var j=i-p+1;j<=i;j++)s+=d[j].close;var ma=s/p;var v=0;for(var j2=i-p+1;j2<=i;j2++)v+=Math.pow(d[j2].close-ma,2);var sd=Math.sqrt(v/p);up.push({time:d[i].time,value:ma+m*sd});mid.push({time:d[i].time,value:ma});lo.push({time:d[i].time,value:ma-m*sd});}return{up:up,mid:mid,lo:lo};}
function sarArr(d,step,maxs){step=step||0.02;maxs=maxs||0.2;var o=[];if(d.length<2)return o;var up=d[1].close>=d[0].close;var af=step;var ep=up?d[0].high:d[0].low;var sar=up?d[0].low:d[0].high;for(var i=1;i<d.length;i++){sar=sar+af*(ep-sar);if(up){if(d[i].low<sar){up=false;sar=ep;ep=d[i].low;af=step;}else{if(d[i].high>ep){ep=d[i].high;af=Math.min(af+step,maxs);}}}else{if(d[i].high>sar){up=true;sar=ep;ep=d[i].high;af=step;}else{if(d[i].low<ep){ep=d[i].low;af=Math.min(af+step,maxs);}}}o.push({time:d[i].time,value:sar});}return o;}
function supertrend(d,p,mult){p=p||10;mult=mult||3;var o=[];if(d.length<p+1)return o;var atr=0;for(var i=1;i<=p;i++){var tr=Math.max(d[i].high-d[i].low,Math.abs(d[i].high-d[i-1].close),Math.abs(d[i].low-d[i-1].close));atr+=tr;}atr/=p;var prevUp=true,prevST=null;for(var k=p;k<d.length;k++){if(k>p){var tr2=Math.max(d[k].high-d[k].low,Math.abs(d[k].high-d[k-1].close),Math.abs(d[k].low-d[k-1].close));atr=(atr*(p-1)+tr2)/p;}var hl2=(d[k].high+d[k].low)/2;var ub=hl2+mult*atr,lb=hl2-mult*atr;var up=prevST==null?true:(d[k].close>prevST?true:(d[k].close<prevST?false:prevUp));var st=up?lb:ub;prevUp=up;prevST=st;o.push({time:d[k].time,value:st,up:up});}return o;}
function macd(d,f,s,sig){f=f||12;s=s||26;sig=sig||9;var ef=emaFull(d,f),es=emaFull(d,s);var dif=[];for(var i=0;i<d.length;i++){if(ef[i]==null||es[i]==null)continue;dif.push({time:d[i].time,value:ef[i]-es[i]});}var de=[],k=2/(sig+1),e=null;for(var j=0;j<dif.length;j++){e=(e==null)?dif[j].value:(dif[j].value*k+e*(1-k));de.push({time:dif[j].time,value:e});}var hist=[];for(var m=0;m<de.length;m++){var dv=dif[dif.length-de.length+m].value;hist.push({time:de[m].time,value:(dv-de[m].value)*2});}return{dif:dif,dea:de,hist:hist};}
function emaFull(d,p){var o=[],k=2/(p+1),e=null;for(var i=0;i<d.length;i++){e=(e==null)?d[i].close:(d[i].close*k+e*(1-k));o.push(i>=p-1?e:null);}return o;}
function kdj(d,p){p=p||9;var K=50,D=50,kk=[],dd=[],jj=[];for(var i=0;i<d.length;i++){if(i<p-1)continue;var hh=-Infinity,ll=Infinity;for(var j=i-p+1;j<=i;j++){if(d[j].high>hh)hh=d[j].high;if(d[j].low<ll)ll=d[j].low;}var rsv=hh===ll?50:(d[i].close-ll)/(hh-ll)*100;K=(2/3)*K+(1/3)*rsv;D=(2/3)*D+(1/3)*K;kk.push({time:d[i].time,value:K});dd.push({time:d[i].time,value:D});jj.push({time:d[i].time,value:3*K-2*D});}return{k:kk,d:dd,j:jj};}
/* ===== (2c) تطبيق المؤشرات على الشارت ===== */
function clearOv(){if(ovSeries&&ovSeries.length){ovSeries.forEach(function(s){try{lwChart.removeSeries(s);}catch(e){}});}ovSeries=[];}
function mkLine(c,w,st){var s=lwChart.addLineSeries({color:c,lineWidth:w||1,lineStyle:st||0,priceLineVisible:false,lastValueVisible:false,crosshairMarkerVisible:false});ovSeries.push(s);return s;}
function setMaVis(v){if(ma7)ma7.applyOptions({visible:v});if(ma25)ma25.applyOptions({visible:v});if(ma99)ma99.applyOptions({visible:v});}
function applyOverlay(){if(!lwChart||!lastKData)return;clearOv();
  var ov=curOverlay;setMaVis(ov==='MA');
  if(ov==='EMA'){mkLine(apxC('gold'),1).setData(emaArr(lastKData,7));mkLine(apxC('blue'),1).setData(emaArr(lastKData,25));mkLine(apxC('pink'),1).setData(emaArr(lastKData,99));}
  else if(ov==='BOLL'){var b=boll(lastKData,20,2);mkLine(apxC('gold'),1).setData(b.up);mkLine(apxC('blue'),1).setData(b.mid);mkLine(apxC('pink'),1).setData(b.lo);}
  else if(ov==='SAR'){var sr=sarArr(lastKData);var pts=sr.map(function(x){return {time:x.time,value:x.value};});var s=lwChart.addLineSeries({color:apxC('purple'),lineWidth:2,lineStyle:0,pointMarkersVisible:true,lineVisible:false,priceLineVisible:false,lastValueVisible:false,crosshairMarkerVisible:false});ovSeries.push(s);s.setData(pts);}
  else if(ov==='SUPER'){var stv=supertrend(lastKData,10,3);var upln=[],dnln=[];stv.forEach(function(x){upln.push({time:x.time,value:x.up?x.value:undefined});dnln.push({time:x.time,value:x.up?undefined:x.value});});mkLine(apxC('green'),2).setData(stv.map(function(x){return {time:x.time,value:x.value};}));}
  else if(ov==='AVL'){var av=[],cum=0,cv=0;for(var i=0;i<lastKData.length;i++){var vv=lastKRaw&&lastKRaw[i]?+lastKRaw[i][5]:1;var tp=(lastKData[i].high+lastKData[i].low+lastKData[i].close)/3;cum+=tp*vv;cv+=vv;av.push({time:lastKData[i].time,value:cv?cum/cv:tp});}mkLine(apxC('gold'),2).setData(av);}
  updateLegend();}
function clearSub(){if(subSeries&&subSeries.length){subSeries.forEach(function(s){try{rsiChart.removeSeries(s);}catch(e){}});}subSeries=[];}
function mkSub(c,w,st,hist){var s=hist?rsiChart.addHistogramSeries({priceLineVisible:false,lastValueVisible:false}):rsiChart.addLineSeries({color:c,lineWidth:w||1,lineStyle:st||0,priceLineVisible:false,lastValueVisible:false,crosshairMarkerVisible:false});subSeries.push(s);return s;}
function setRsiVis(v){if(rsiSeries)rsiSeries.applyOptions({visible:v});if(rsiHi)rsiHi.applyOptions({visible:v});if(rsiLo)rsiLo.applyOptions({visible:v});}
function applySub(){if(!rsiChart||!lastKData)return;clearSub();var sb=curSub;setRsiVis(sb==='RSI');
  var lbl=$('rsiLbl');
  if(sb==='RSI'){if(rsiSeries){var rv=rsi(lastKData,14);rsiSeries.setData(rv);if(rv.length){var t0=rv[0].time,t1=rv[rv.length-1].time;rsiHi.setData([{time:t0,value:70},{time:t1,value:70}]);rsiLo.setData([{time:t0,value:30},{time:t1,value:30}]);$('rsiVal').textContent=rv[rv.length-1].value.toFixed(1);}}if(lbl)lbl.textContent='RSI (14)';}
  else if(sb==='MACD'){var m=macd(lastKData);var h=mkSub(null,1,0,true);h.setData(m.hist.map(function(x){return {time:x.time,value:x.value,color:x.value>=0?(apxIsLight()?'rgba(10,157,99,.75)':'rgba(14,203,129,.7)'):(apxIsLight()?'rgba(210,47,70,.75)':'rgba(246,70,93,.7)')};}));mkSub(apxC('gold'),1).setData(m.dif);mkSub(apxC('blue'),1).setData(m.dea);$('rsiVal').textContent=m.dif.length?m.dif[m.dif.length-1].value.toFixed(2):'--';if(lbl)lbl.textContent='MACD (12,26,9)';}
  else if(sb==='KDJ'){var kd=kdj(lastKData,9);mkSub(apxC('gold'),1).setData(kd.k);mkSub(apxC('blue'),1).setData(kd.d);mkSub(apxC('pink'),1).setData(kd.j);$('rsiVal').textContent=kd.k.length?kd.k[kd.k.length-1].value.toFixed(1):'--';if(lbl)lbl.textContent='KDJ (9,3,3)';}
  else{if(lbl)lbl.textContent='المؤشر الفرعي معطّل';$('rsiVal').textContent='--';}}
function updateLegend(){var el=$('maLegend');if(!el)return;var ov=curOverlay;var txt='';
  var g=apxC('gold'),b=apxC('blue'),p=apxC('pink'),pu=apxC('purple'),gr=apxC('green');
  if(ov==='MA')txt='<span style="color:'+g+'"><i style="background:'+g+'"></i>MA7</span><span style="color:'+b+'"><i style="background:'+b+'"></i>MA25</span><span style="color:'+p+'"><i style="background:'+p+'"></i>MA99</span>';
  else if(ov==='EMA')txt='<span style="color:'+g+'"><i style="background:'+g+'"></i>EMA7</span><span style="color:'+b+'"><i style="background:'+b+'"></i>EMA25</span><span style="color:'+p+'"><i style="background:'+p+'"></i>EMA99</span>';
  else if(ov==='BOLL')txt='<span><i style="background:'+g+'"></i>UP</span><span><i style="background:'+b+'"></i>MB</span><span><i style="background:'+p+'"></i>DN</span>';
  else if(ov==='SAR')txt='<span><i style="background:'+pu+'"></i>SAR (0.02,0.2)</span>';
  else if(ov==='SUPER')txt='<span><i style="background:'+gr+'"></i>SuperTrend (10,3)</span>';
  else if(ov==='AVL')txt='<span><i style="background:'+g+'"></i>VWAP</span>';
  else txt='<span style="color:var(--mut)">بلا مؤشر سعري</span>';
  el.innerHTML=txt;}
/* ===== (3) صف أداء السعر (اليوم/7/30/90/180/سنة) ===== */
async function loadPerf(){const w=$('perfRow');if(!w)return;const periods=[['اليوم',1],['7ي',7],['30ي',30],['90ي',90],['180ي',180],['سنة',365]];
 const raw=iv==='1d'?lastKRaw:null;
 w.innerHTML=periods.map(([label,days])=>{let value='--',cls='';if(raw&&raw.length>days){const last=Number(raw.at(-1)[4]),base=Number(days===1?raw.at(-1)[1]:raw[raw.length-1-days][4]);if(base>0){const pct=(last/base-1)*100;value=(pct>=0?'+':'')+pct.toFixed(2)+'%';cls=pct>=0?'up':'down';}}return '<div class="perf-cell"><span class="perf-lbl">'+label+'</span><span class="perf-val '+cls+'">'+value+'</span></div>';}).join('');}
/* ===== (4) تبويبات السوق (قائمة الطلب/المخطط/التداولات/الشبكة) ===== */
function pickMkt(k){curMkt=k;var tabs=document.querySelectorAll('.mkt-tab');[].slice.call(tabs).forEach(function(e){e.classList.toggle('on',e.dataset.mk===k);});
  var map={book:'mkBook',depth:'mkDepth',trades:'mkTrades',grid:'mkGrid'};for(var key in map){var el=$(map[key]);if(el)el.style.display=(key===k)?'':'none';}
  renderMkt();}
function renderMkt(){if(curMkt==='book')renderMkBook();else if(curMkt==='depth')renderMkDepth();else if(curMkt==='trades')renderMkTrades();else if(curMkt==='grid')renderMkNetworks();}
function renderMkBook(){var el=$('mkBook');if(!el)return;if(!lastBook||!lastBook.asks){el.innerHTML='<div class="mk-empty">جارٍ تحميل دفتر الأوامر...</div>';return;}
  var dd=pdec(mark);var N=10;
  var asks=lastBook.asks.slice(0,N),bids=lastBook.bids.slice(0,N);
  var ca=0,cb=0,aCum=[],bCum=[];
  asks.forEach(function(x){ca+=+x[1];aCum.push(ca);});
  bids.forEach(function(x){cb+=+x[1];bCum.push(cb);});
  var maxCum=Math.max(ca,cb)||1;
  function cmp(v){v=+v;if(v>=1e6)return (v/1e6).toFixed(2)+'M';if(v>=1e3)return (v/1e3).toFixed(2)+'K';return v.toFixed(3);}
  function row(x,cum,cls){var w=(cum/maxCum*100).toFixed(1);return '<div class="ob-row '+cls+'" data-book-price="'+(+x[0])+'"><span class="ob-bg" style="width:'+w+'%"></span><span class="ob-p">'+fmt(+x[0],dd)+'</span><span class="ob-q">'+fmt(+x[1],4)+'</span><span class="ob-t">'+cmp(cum)+'</span></div>';}
  var asksHtml='';for(var i=asks.length-1;i>=0;i--){asksHtml+=row(asks[i],aCum[i],'ask');}
  var bidsHtml='';for(var j=0;j<bids.length;j++){bidsHtml+=row(bids[j],bCum[j],'bid');}
  var bestAsk=asks.length?+asks[0][0]:mark,bestBid=bids.length?+bids[0][0]:mark;
  var spread=bestAsk-bestBid,spPct=bestBid>0?(spread/bestBid*100):0;
  el.innerHTML=apxDepthBadge()+'<div class="ob-head"><span>السعر('+quoteCcy()+')</span><span>الكمية('+cur.b+')</span><span>الإجمالي</span></div>'+asksHtml+'<div class="ob-mid '+(lastUp?'up':'down')+'"><span class="obm-px">'+(lastUp?'▲':'▼')+' '+fmt(mark,dd)+'</span><span class="obm-sp">السبريد '+fmt(spread,dd)+' ('+spPct.toFixed(2)+'٪)</span></div>'+bidsHtml;}
function renderMkDepth(){var el=$('mkDepth');if(!el)return;if(!lastBook||!lastBook.asks||!lastBook.bids){el.innerHTML='<div class="mk-empty">جارٍ التحميل...</div>';return;}
  var dd=pdec(mark);var bidsR=lastBook.bids.slice(0,30),asksR=lastBook.asks.slice(0,30);
  var cb=0,ca=0,bb=[],aa=[];bidsR.forEach(function(x){cb+=+x[1];bb.push({p:+x[0],c:cb});});asksR.forEach(function(x){ca+=+x[1];aa.push({p:+x[0],c:ca});});
  if(!bb.length||!aa.length){el.innerHTML=apxDepthBadge()+'<div class="mk-empty">لا توجد مستويات متاحة الآن</div>';return;}
  var mx=Math.max(cb,ca)||1,W=320,H=160,pad=16;
  var loP=bb[bb.length-1].p,hiP=aa[aa.length-1].p,span=(hiP-loP)||1;
  function X(p){return (pad+((p-loP)/span)*(W-2*pad)).toFixed(1);}
  function Y(c){return (H-pad-(c/mx)*(H-2*pad)).toFixed(1);}
  var bAsc=bb.slice().reverse();
  var bPts=bAsc.map(function(o){return X(o.p)+','+Y(o.c);});
  var bPoly=X(bAsc[0].p)+','+(H-pad)+' '+bPts.join(' ')+' '+X(bAsc[bAsc.length-1].p)+','+(H-pad);
  var aPts=aa.map(function(o){return X(o.p)+','+Y(o.c);});
  var aPoly=X(aa[0].p)+','+(H-pad)+' '+aPts.join(' ')+' '+X(aa[aa.length-1].p)+','+(H-pad);
  var midX=X(mark);
  el.innerHTML=apxDepthBadge()+'<div class="dpchart"><svg viewBox="0 0 '+W+' '+H+'" preserveAspectRatio="none"><defs><linearGradient id="gBid" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#0ecb81" stop-opacity=".45"/><stop offset="1" stop-color="#0ecb81" stop-opacity="0"/></linearGradient><linearGradient id="gAsk" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f6465d" stop-opacity=".45"/><stop offset="1" stop-color="#f6465d" stop-opacity="0"/></linearGradient></defs><polygon points="'+bPoly+'" fill="url(#gBid)" stroke="#0ecb81" stroke-width="1.6"/><polygon points="'+aPoly+'" fill="url(#gAsk)" stroke="#f6465d" stroke-width="1.6"/><line x1="'+midX+'" y1="'+pad+'" x2="'+midX+'" y2="'+(H-pad)+'" stroke="#8a94a3" stroke-width="1" stroke-dasharray="3 3"/></svg><div class="dp-axis"><span class="up">'+fmt(loP,dd)+'</span><span class="mid">'+fmt(mark,dd)+'</span><span class="down">'+fmt(hiP,dd)+'</span></div></div>';}
/* ===== (4-أ) التداولات — أحدث صفقات السوق من Binance (نمط قائمة Binance: الوقت | السعر | المبلغ) ===== */
var mktTr={sym:'',at:0,rows:[]};
function loadMktTrades(){
  var sym=cur.s;
  if(window.APX&&APX.is(sym)){mktTr={sym:sym,at:Date.now(),rows:[]};renderMkTrades();return;}
  publicRead('mktr',API_BASE+'/api/trades?symbol='+encodeURIComponent(sym)+'&limit=60',sym,null,4000).then(function(d){
    if(!d||cur.s!==sym)return;
    mktTr={sym:sym,at:Date.now(),rows:Array.isArray(d.trades)?d.trades:[]};
    if(curMkt==='trades'&&cur.s===sym)renderMkTrades();
  });
}
function renderMkTrades(){
  var el=$('mkTrades');if(!el)return;
  if(window.APX&&APX.is(cur.s)){el.innerHTML='<div class="mk-empty">APX هي عملة المنصة الداخلية — التداولات متاحة في دفتر الأوامر.</div>';return;}
  if(mktTr.sym!==cur.s||(!mktTr.rows.length&&!mktTr.at)){el.innerHTML='<div class="mk-empty">جارٍ تحميل التداولات…</div>';loadMktTrades();return;}
  if(!mktTr.rows.length){el.innerHTML='<div class="mk-empty">لا توجد تداولات حديثة على Binance لهذا الزوج حالياً.</div>';return;}
  var dd=pdec(mark);
  var rows=mktTr.rows.slice(0,50).map(function(x){
    var buy=!!x.buy,p=+x.p,amt=+x.q;
    return '<div class="tr-row"><span class="tr-t">'+timeStr(x.t)+'</span><span class="tr-p '+(buy?'up':'down')+'">'+fmt(p,dd)+'</span><span class="tr-a">'+fmt(amt,amt>=1?2:4)+'</span></div>';
  }).join('');
  el.innerHTML='<div class="tr-chain"><span class="tr-ttl">أحدث التداولات</span><span class="tr-live"><i></i> مباشر · Binance</span></div>'
   +'<div class="tr-head"><span>الوقت</span><span>السعر('+quoteCcy()+')</span><span>المبلغ('+esc2(cur.b)+')</span></div>'+rows;
}
/* ===== (4-ب) الشبكة — شبكات الإيداع والسحب لكل عملة من Binance ===== */
var netState={sym:'',rows:null,err:false,busy:false,internal:false,at:0};
function loadNetworks(){
  var sym=cur.s,coin=cur.b;
  if(window.APX&&APX.is(sym)){netState={sym:sym,rows:[],err:false,busy:false,internal:true,at:Date.now()};renderMkNetworks();return;}
  if(netState.busy)return;
  var keep=(netState.sym===sym&&netState.rows!==null)?netState.rows:null;
  netState={sym:sym,rows:keep,err:false,busy:true,internal:false,at:netState.at||0};
  fetch(API_BASE+'/api/coin/networks?coin='+encodeURIComponent(coin)+'&symbol='+encodeURIComponent(sym),{headers:{Accept:'application/json'},cache:'no-cache'})
   .then(function(r){if(!r.ok)throw Error('HTTP '+r.status);return r.json();})
   .then(function(d){if(cur.s!==sym)return;netState={sym:sym,rows:Array.isArray(d.networks)?d.networks:[],err:false,busy:false,internal:false,at:Date.now()};if(curMkt==='grid'&&cur.s===sym)renderMkNetworks();})
   .catch(function(){if(cur.s!==sym)return;netState={sym:sym,rows:[],err:true,busy:false,internal:false,at:Date.now()};if(curMkt==='grid'&&cur.s===sym)renderMkNetworks();});
  if(curMkt==='grid')renderMkNetworks();
}
function renderMkNetworks(){
  var el=$('netWrap');if(!el)return;
  if(window.APX&&APX.is(cur.s)){el.innerHTML='<div class="mk-empty">APX هي عملة المنصة الداخلية — لا تستخدم شبكات إيداع/سحب خارجية.</div>';return;}
  if(netState.sym!==cur.s||netState.rows===null){
    el.innerHTML='<div class="mk-empty">جارٍ جلب الشبكات من Binance…</div>';
    if(netState.sym!==cur.s||!netState.busy)loadNetworks();
    return;
  }
  if(netState.err){el.innerHTML='<div class="mk-empty">تعذّر جلب الشبكات من Binance حالياً.<br><button type="button" class="net-retry" onclick="loadNetworks()">إعادة المحاولة</button></div>';return;}
  var rows=netState.rows||[];
  if(!rows.length){el.innerHTML='<div class="mk-empty">لا توجد شبكات إيداع/سحب لهذه العملة على Binance.</div>';return;}
  var html='<div class="net-top"><span class="net-coin">'+esc2(cur.b)+' <em>('+rows.length+' '+(rows.length===1?'شبكة':'شبكات')+')</em></span><span class="net-src">Binance</span></div>'
   +'<div class="net-head"><span>السلسلة</span><span>إيداع</span><span>سحب</span></div>';
  html+=rows.map(function(n){
    var dOK=n.deposit===true,wOK=n.withdraw===true;
    return '<div class="net-row"><span class="net-nm"><b>'+esc2(n.network||'')+'</b>'+(n.name&&n.name!==n.network?'<small>'+esc2(n.name)+'</small>':'')+'</span>'
      +'<span class="net-st '+(dOK?'ok':'no')+'">'+(dOK?'✓ عادي':'✗ موقوف')+'</span>'
      +'<span class="net-st '+(wOK?'ok':'no')+'">'+(wOK?'✓ عادي':'✗ موقوف')+'</span></div>';
  }).join('');
  html+='<div class="net-foot">تُجلب الشبكات مباشرة من Binance وتُحدَّث تلقائياً.</div>';
  el.innerHTML=html;
}
/* ===== (5) التداول بالشبكة (Grid) — محلي عبر localStorage ===== */
function gridKey(){return 'apex_grids_'+_uid(TSESS.email);}
function gridLoad(){try{return JSON.parse(localStorage.getItem(gridKey())||'[]')||[];}catch(e){return [];}}
function gridSave(a){try{localStorage.setItem(gridKey(),JSON.stringify(a));}catch(e){}}
function gridAutoRange(){if(!(mark>0)){toast('لا يوجد سعر بعد');return;}var up=mark*1.10,lo=mark*0.90;var u=$('gUpper'),l=$('gLower'),c=$('gCount');if(u)u.value=fmt(up,pdec(up));if(l)l.value=fmt(lo,pdec(lo));if(c&&!c.value)c.value='10';gridCalcUpdate();}
function gridNums(){var up=parseFloat(($('gUpper')||{}).value),lo=parseFloat(($('gLower')||{}).value),n=parseInt(($('gCount')||{}).value,10),inv=parseFloat(($('gInvest')||{}).value);return {up:up,lo:lo,n:n,inv:inv};}
function gridCalcUpdate(){var el=$('gridCalc');if(!el)return;var g=gridNums();if(!(g.up>0)||!(g.lo>0)||!(g.n>=2)){el.innerHTML='';return;}
  if(g.up<=g.lo){el.innerHTML='<span style="color:var(--red,#f6465d)">السعر الأعلى يجب أن يكون أكبر من الأدنى</span>';return;}
  var step=(g.up-g.lo)/g.n;var pctPer=(step/g.lo*100);var perGrid=(g.inv>0)?(g.inv/g.n):0;
  el.innerHTML='عدد الشبكات: <b>'+g.n+'</b> · المسافة/شبكة: <b>'+fmt(step,pdec(step))+'</b> ('+pctPer.toFixed(2)+'٪)'+(perGrid>0?(' · لكل شبكة: <b>'+fmt(perGrid,2)+' '+quoteCcy()+'</b>'):'');}
['gUpper','gLower','gCount','gInvest'].forEach(function(id){var e=$(id);if(e)e.addEventListener('input',gridCalcUpdate);});
function createGrid(){if(!ApexGuest.allow())return;var g=gridNums();
  if(!(g.up>0)||!(g.lo>0)){toast('أدخل النطاق الأعلى والأدنى');return;}
  if(g.up<=g.lo){toast('السعر الأعلى يجب أن يكون أكبر من الأدنى');return;}
  if(!(g.n>=2)){toast('عدد الشبكات 2 على الأقل');return;}
  if(!(g.inv>0)){toast('أدخل مبلغ الاستثمار');return;}
  var arr=gridLoad();arr.unshift({id:Date.now(),sym:cur.s,b:cur.b,q:quoteCcy(),up:g.up,lo:g.lo,n:g.n,inv:g.inv,at:Date.now()});gridSave(arr);
  var u=$('gUpper'),l=$('gLower'),iv=$('gInvest');if(u)u.value='';if(l)l.value='';if(iv)iv.value='';gridCalcUpdate();
  toast('تم إنشاء شبكة '+cur.s);renderGridActive();if(typeof updateDtCounts==='function')updateDtCounts();if(curDtab==='bots'&&typeof renderDtBots==='function')renderDtBots();}
function gridDel(id){if(!ApexGuest.allow())return;var arr=gridLoad().filter(function(x){return x.id!==id;});gridSave(arr);toast('تم حذف الشبكة');renderGridActive();if(typeof updateDtCounts==='function')updateDtCounts();}
function renderGridActive(){if(!ApexGuest.verified())return;var el=$('gridActive');if(!el)return;var arr=gridLoad().filter(function(x){return x.sym===cur.s;});
  if(!arr.length){el.innerHTML='';return;}
  el.innerHTML='<div class="seclbl" style="margin:4px 0">الشبكات النشطة ('+arr.length+')</div>'+arr.map(function(x){
    var step=(x.up-x.lo)/x.n;
    return '<div class="gactive-card"><div class="gactive-top"><span class="gsym">'+x.sym+'</span><button class="gdel" onclick="gridDel('+x.id+')">إيقاف ×</button></div>'+
      '<div class="gactive-row"><span>النطاق</span><b>'+fmt(x.lo,pdec(x.lo))+' – '+fmt(x.up,pdec(x.up))+'</b></div>'+
      '<div class="gactive-row"><span>عدد الشبكات</span><b>'+x.n+' · '+fmt(step,pdec(step))+'/شبكة</b></div>'+
      '<div class="gactive-row"><span>الاستثمار</span><b>'+fmt(x.inv,2)+' '+x.q+'</b></div></div>';
  }).join('');}
function renderGrid(){var c=$('gQc1'),c2=$('gQc2'),c3=$('gQc3');var q=quoteCcy();if(c)c.textContent=q;if(c2)c2.textContent=q;if(c3)c3.textContent=q;gridCalcUpdate();renderGridActive();}
/* ===== (6) تبويبات المحتوى: السعر/المعلومات/البيانات/Square/Trade-X ===== */
var curCView='price';
function switchCView(name){curCView=name;
  var tabs=document.querySelectorAll('.ctab');[].slice.call(tabs).forEach(function(e){e.classList.toggle('on',e.dataset.cv===name);});
  var isPrice=(name==='price');
  var pc=$('priceChart');if(pc)pc.style.display=isPrice?'':'none';
  var mkt=document.querySelector('.mkt');if(mkt)mkt.style.display=isPrice?'':'none';
  var pb=$('pendBox');if(pb&&isPrice){/* تتحكم به دواله الخاصة */}else if(pb){pb.style.display='none';}
  ['infoView','dataView','squareView','tradexView'].forEach(function(id){var el=$(id);if(el)el.style.display='none';});
  if(name==='info'){var iv=$('infoView');if(iv)iv.style.display='';loadCoinInfo();}
  else if(name==='data'){var dv=$('dataView');if(dv)dv.style.display='';loadDataView();}
  else if(name==='square'){var sv=$('squareView');if(sv)sv.style.display='';if(typeof sqOpen==='function'){try{sqOpen();}catch(e){}}}
  else if(name==='tradex'){var tv=$('tradexView');if(tv)tv.style.display='';if(typeof txOpen==='function'){try{txOpen();}catch(e){}}}
  else if(isPrice&&pb){try{renderPending&&renderPending();}catch(e){}}}
function fmtBig(n){n=+n;if(!isFinite(n)||n===0)return '--';var a=Math.abs(n);if(a>=1e12)return (n/1e12).toFixed(2)+'T';if(a>=1e9)return (n/1e9).toFixed(2)+'B';if(a>=1e6)return (n/1e6).toFixed(2)+'M';if(a>=1e3)return (n/1e3).toFixed(2)+'K';return n.toLocaleString('en-US',{maximumFractionDigits:2});}
function fmtUsd(n){n=+n;if(!isFinite(n)||n===0)return '--';if(n>=1)return '$'+n.toLocaleString('en-US',{maximumFractionDigits:2});return '$'+n.toLocaleString('en-US',{maximumFractionDigits:8});}
function fmtDate(s){if(!s)return '--';try{var d=new Date(s);if(isNaN(d))return '--';return d.toLocaleDateString('ar',{year:'numeric',month:'short',day:'numeric'});}catch(e){return '--';}}
function fmtAmt(n){n=+n;if(!isFinite(n)||n===0)return '--';return fmtBig(n);}
var _infoCache={};
async function loadCoinInfo(){var sym=cur.s;var ld=$('infoLoad'),body=$('infoBody');if(!body)return;
  if(_infoCache[sym]&&Date.now()-(_infoCache[sym]._cachedAt||0)<60000){if(ld)ld.style.display='none';renderInfo(_infoCache[sym]);return;}
  if(ld){ld.style.display='';ld.textContent='جارٍ تحميل معلومات العملة…';}body.innerHTML='';
  try{var r=await fetch(API_BASE+'/api/coininfo?symbol='+encodeURIComponent(sym),{headers:{'Accept':'application/json'}});
    if(!r.ok){var j={};try{j=await r.json();}catch(_){}throw (j&&j.error)||('http '+r.status);}
    var d=await r.json();if(cur.s!==sym)return;d._cachedAt=Date.now();_infoCache[sym]=d;if(ld)ld.style.display='none';renderInfo(d);
  }catch(e){if(cur.s!==sym)return;if(ld){ld.style.display='';ld.textContent=(e==='unsupported_symbol')?'معلومات هذه العملة غير متوفرة حالياً.':'تعذّر جلب المعلومات، حاول لاحقاً.';}}}
function renderInfo(d){
  var body=$('infoBody');if(!body)return;body.replaceChildren();
  function node(tag,cls,value){var el=document.createElement(tag);if(cls)el.className=cls;if(value!==undefined)el.textContent=String(value);return el;}
  function available(v){return v!==null&&v!==undefined&&v!==''&&Number.isFinite(Number(v));}
  function value(v,format){return available(v)?format(Number(v)):'غير متاح';}
  function amount(v){return value(v,x=>x.toLocaleString('en-US',{maximumFractionDigits:2}));}
  function money(v){return value(v,x=>'$'+x.toLocaleString('en-US',{maximumFractionDigits:x>=1?2:8}));}
  var symbol=d.symbol||cur.b;
  var style=node('style');style.textContent='.bi-tabs{display:flex;gap:22px;border-bottom:1px solid var(--border,#252d38);margin-bottom:16px}.bi-tab{padding:12px 2px;background:none;border:0;font:700 14px inherit;color:var(--mut,#8993a3);cursor:pointer}.bi-tab.active{color:var(--gold2,#e0a615);border-bottom:2px solid var(--gold2,#e0a615)}.bi-row{display:flex;align-items:flex-start;justify-content:space-between;gap:18px;margin:0;padding:13px 0;border-bottom:1px solid rgba(255,255,255,.035);font-size:13px}.bi-key{color:var(--mut,#8993a3);line-height:1.7;max-width:49%}.bi-val{font-weight:700;text-align:end;overflow-wrap:anywhere;line-height:1.7;max-width:51%;unicode-bidi:plaintext}.bi-tags{display:flex;flex-wrap:wrap;gap:7px;padding:14px 0}.bi-tag{color:var(--gold2,#e0a615);border:1px solid #39404b;border-radius:7px;padding:5px 9px;font-size:12px}.bi-progress{height:5px;background:#29313c;border-radius:5px;overflow:hidden;margin:8px 0 0}.bi-progress-fill{height:100%;background:var(--gold2,#e0a615)}.bi-source{font-size:11px;line-height:1.8;color:var(--mut,#8993a3);padding:14px 0}.bi-heading{font-size:15px;font-weight:700;margin:16px 0 8px}';body.append(style);
  var tabs=node('div','bi-tabs'),overview=node('button','bi-tab active','نظرة عامة'),token=node('button','bi-tab','معلومات الرمز');overview.type=token.type='button';overview.setAttribute('role','tab');token.setAttribute('role','tab');tabs.setAttribute('role','tablist');tabs.append(overview,token);body.append(tabs);
  var summary=node('section',''),detail=node('section','');detail.hidden=true;body.append(summary,detail);
  function select(showToken){summary.hidden=showToken;detail.hidden=!showToken;overview.classList.toggle('active',!showToken);token.classList.toggle('active',showToken);overview.setAttribute('aria-selected',String(!showToken));token.setAttribute('aria-selected',String(showToken));}
  overview.addEventListener('click',()=>select(false));token.addEventListener('click',()=>select(true));select(false);
  var tags=node('div','bi-tags');(d.tags||[]).forEach(t=>tags.append(node('span','bi-tag',t)));summary.append(tags);
  function row(parent,key,val){var r=node('div','bi-row');r.append(node('span','bi-key',key),node('span','bi-val',val));parent.append(r);return r;}
  row(summary,'الترتيب السوقي',available(d.rank)?'#'+d.rank:'غير متاح');
  row(summary,'القيمة السوقية',money(d.marketCap));row(summary,'القيمة السوقية المخففة بالكامل (FDV)',money(d.fdv));
  row(summary,'هيمنة القيمة السوقية',value(d.marketCapDominance,x=>x.toFixed(2)+'%'));
  row(summary,'حجم التداول العالمي (24 ساعة)',money(d.volume24h));
  row(summary,'حجم هذا الزوج على Binance (24 ساعة)',amount(d.pairVolume24h)+' '+quoteCcy());
  row(summary,'العرض المتداول',amount(d.circulating)+' '+symbol);
  if(available(d.supplyRatio)){var progress=node('div','bi-progress'),fill=node('div','bi-progress-fill');fill.style.width=Math.max(0,Math.min(100,Number(d.supplyRatio)))+'%';progress.setAttribute('role','progressbar');progress.setAttribute('aria-valuemin','0');progress.setAttribute('aria-valuemax','100');progress.setAttribute('aria-valuenow',String(Math.max(0,Math.min(100,Number(d.supplyRatio)))));progress.append(fill);summary.append(progress);row(summary,'نسبة المتداول من الحد الأقصى',Number(d.supplyRatio).toFixed(2)+'%');}
  row(summary,'إجمالي العرض',amount(d.totalSupply)+' '+symbol);row(summary,'الحد الأقصى للعرض',d.infiniteSupply?'غير محدود':amount(d.maxSupply)+(available(d.maxSupply)?' '+symbol:''));
  row(summary,'تاريخ الإصدار',d.genesisDate?fmtDate(d.genesisDate):'غير متاح');
  row(summary,'أعلى سعر تاريخي (ATH)',money(d.ath)+(d.athDate?' · '+fmtDate(d.athDate):''));row(summary,'أدنى سعر تاريخي (ATL)',money(d.atl)+(d.atlDate?' · '+fmtDate(d.atlDate):''));
  detail.append(node('div','bi-heading',d.name||coinName(cur.b)));row(detail,'الرمز',symbol);row(detail,'زوج التداول',cur.s);row(detail,'تاريخ الإصدار',d.genesisDate?fmtDate(d.genesisDate):'غير متاح');
  var linkBox=node('div','info-links');Object.entries(d.links||{}).forEach(([key,url])=>{try{var u=new URL(url);if(u.protocol!=='https:'||u.username||u.password)return;var a=node('a','',({homepage:'الموقع الرسمي',explorer:'المستكشف',twitter:'إكس',reddit:'ريديت',github:'جيتهاب'})[key]||key);a.href=u.href;a.target='_blank';a.rel='noopener noreferrer';linkBox.append(a);}catch(_){}});
  detail.append(linkBox);if(!linkBox.children.length)detail.append(node('p','bi-source','روابط المشروع غير متاحة في رد Binance الحالي.'));
  var footer=node('div','bi-source','المصدر: Binance · '+(d.stale?'آخر بيانات محفوظة؛ تعذّر التحديث':'تحديث دوري')+(d.updatedAt?' · '+new Date(d.updatedAt).toLocaleString('ar'):''));body.append(footer);
  body.append(node('div','bi-source','غياب بيانات حقل لا يعني أن قيمته صفر. الحد الأقصى غير المتاح لا يعني عرضاً غير محدود. ATH وATL لا يُستنتجان من شموع آخر فترة.'));
}
setInterval(function(){if(!document.hidden&&curCView==='info')loadCoinInfo();},60000);
function loadDataView(){var body=$('dataBody');if(!body)return;var q=quoteCcy();
  var dd=pdec(mark);
  var hi=$('hi')?$('hi').textContent:'--',lo=$('lo')?$('lo').textContent:'--',vol=$('vol')?$('vol').textContent:'--';
  var chg=$('chg')?$('chg').textContent:'--';
  var info=_infoCache[cur.s];
  var g1=[['السعر الحالي',(mark?fmt(mark,dd):'--')+' '+q],['التغير 24س',chg],['أعلى 24س',hi],['أدنى 24س',lo],['حجم 24س',vol],['الزوج',cur.b+'/'+q]];
  var cards1=g1.map(function(r){return '<div class="dv-card"><div class="k">'+r[0]+'</div><div class="v">'+r[1]+'</div></div>';}).join('');
  var html='<div class="dv-sec"><div class="seclbl">إحصاءات السوق (24س)</div><div class="dv-grid">'+cards1+'</div></div>';
  if(info){var g2=[['القيمة السوقية',info.marketCap?('$'+fmtBig(info.marketCap)):'--'],['الترتيب',info.rank?('#'+info.rank):'--'],['العرض المتداول',info.circulating?fmtAmt(info.circulating):'--'],['الحد الأقصى',info.maxSupply?fmtAmt(info.maxSupply):'غير متاح']];
    var cards2=g2.map(function(r){return '<div class="dv-card"><div class="k">'+r[0]+'</div><div class="v">'+r[1]+'</div></div>';}).join('');
    html+='<div class="dv-sec"><div class="seclbl">بيانات أساسية</div><div class="dv-grid">'+cards2+'</div></div>';}
  else{html+='<div class="dv-sec"><div class="cv-load" style="padding:20px">افتح تبويب «المعلومات» لجلب البيانات الأساسية.</div></div>';}
  body.innerHTML=html;}
/* تهيئة الميزات الجديدة */
(function(){try{buildIndTabs();}catch(e){}try{pickMkt('book');}catch(e){}try{loadPerf();}catch(e){}})();

// Markers are account-private real fills read from the server, not browser history.
function renderApxEntryMarkers(){
 if(!candleSeries)return;
 if(!(window.APX&&APX.is(cur.s))){candleSeries.setMarkers([]);return;}
 const step={'1m':60,'3m':180,'5m':300,'15m':900,'30m':1800,'1h':3600,'2h':7200,'4h':14400,'6h':21600,'8h':28800,'12h':43200,'1d':86400}[iv]||900;
 const start=lastKData?.[0]?.time||0,markers=[];
 for(const o of (apxOrders||[])){const t=Math.floor(Number(o.t)/1000/step)*step;if(!Number.isFinite(t)||t<start||!(o.price>0))continue;
  markers.push({time:t,position:o.side==='buy'?'belowBar':'aboveBar',shape:o.side==='buy'?'arrowUp':'arrowDown',color:o.side==='buy'?'#0ecb81':'#f6465d',text:(o.side==='buy'?'شراء ':'بيع ')+Number(o.price).toFixed(6),id:String(o.id)});
 }candleSeries.setMarkers(markers.sort((a,b)=>a.time-b.time));
}

// A conspicuous label stays alongside every APX simulated order-book view.
function apxDepthNotice(){return '';} /* أُزيل نص تنبيه المحاكاة بناءً على طلب الإدارة */
function apxDepthBadge(){if(!(window.APX&&APX.is(cur.s)))return '';var t=apxDepthNotice();return t?'<div class="apx-sim-notice" role="note">'+t+'</div>':'';}
document.addEventListener('click',function(event){const row=event.target.closest('[data-book-price]');if(!row)return;const price=Number(row.dataset.bookPrice);if(price>0&&Number.isFinite(price))fillPrice(price);});

// Pause public feeds while hidden; account/order semantics are not changed.
document.addEventListener('visibilitychange',()=>{if(document.hidden)stopFeed();else{startFeed();if(!lastKRaw?.length)loadKlines();}});
window.addEventListener('pagehide',stopFeed);window.addEventListener('pageshow',()=>{if(!document.hidden)startFeed();});
let chartWakeTimer;document.addEventListener('scroll',()=>{clearTimeout(chartWakeTimer);chartWakeTimer=setTimeout(()=>{if(chartVisible()&&!lastKRaw?.length)loadKlines();if(bookVisible())pollDepth();},180);},{passive:true,capture:true});

/* إزالة أي نص تنبيه محاكاة قديم إن وُجد في نسخة محفوظة بالمتصفح */
(function(){try{document.querySelectorAll('.apx-sim-notice').forEach(function(n){n.parentNode&&n.parentNode.removeChild(n);});}catch(e){}})();
