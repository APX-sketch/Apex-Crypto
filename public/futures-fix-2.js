
const $=id=>document.getElementById(id);
const fmt=(n,d=2)=>Number(n||0).toLocaleString('en-US',{minimumFractionDigits:d,maximumFractionDigits:d});
function toast(m){const t=$('toast');t.textContent=m;t.className='toast show';setTimeout(()=>t.className='toast',2400);}
function pdec(p){p=Math.abs(Number(p));if(!Number.isFinite(p)||p===0)return 2;return Math.max(2,Math.min(10,Math.ceil(-Math.log10(p))+3));}

/* ===== الإعدادات: كل الأسعار تُقرأ من سيرفرك (same-origin) ===== */
const API_BASE='';                 /* فارغ = نفس نطاق السيرفر */
const FEE_RATE=0.0005;             /* عمولة المنصة المضبوطة: 0.05% من القيمة الاسمية */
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
  var want=q||_lastSym()||'BTCUSDT';if(!/^[A-Z0-9]{2,16}USDT$/.test(want))want='BTCUSDT';
  var i=-1;
  for(var k=0;k<SYMBOLS.length;k++){if(SYMBOLS[k].s===want){i=k;break;}}
  if(i<0){SYMBOLS.unshift({s:want,b:want.replace(/USDT$/,'')});i=0;}
  _saveSym(SYMBOLS[i].s);
  return SYMBOLS[i];
}
let cur=_pickStartSym(), iv='15m', lev=10, mark=0;
let chartRequest=0;
const HISTORY_BARS=5000;
let MARKET_DISPLAY_ONLY=false;
let chartFit=true;   /* true = اضبط العرض تلقائياً مرة واحدة فقط؛ غير ذلك نحافظ على تكبير المستخدم */

function readSession(){try{return JSON.parse(localStorage.getItem('skygo_session')||'{}')||{};}catch(_){return {};}}
var FSESS=readSession(),FTOK=FSESS.token||'';
let wallet={},positions=[],history=[],pending=[],lockedMargin=0,uPnL=0,reservedMargin=0,feeTotal=0;
var orderType='market',walletReady=false;
/* Native account operations. Loaded inside futures-fix-2.js, sharing its market/chart state. */
var NATIVE_STATE=null,NATIVE_BUSY=false,NATIVE_PENDING=null,NATIVE_POLL=false,NATIVE_SESSION=FTOK,_actId=null,_levVal=10,_closePct=100;
const nativeMessages={insufficient_balance:'المتاح لا يكفي للعملية.',state_conflict:'الحساب تغيّر؛ تم تحديثه، راجع الأرقام وأعد الطلب.',market_unavailable:'تعذّر التحقق من سعر المارك الحالي؛ لم يتم تنفيذ بسعر قديم.',spot_reserved:'الرصيد الفوري محجوز بأوامر أخرى.',bad_take_profit:'حد الربح لازم يكون بجهة الربح من السعر الحالي.',bad_stop_loss:'حد الخسارة لازم يكون بجهة الخسارة من السعر الحالي.',unsafe_leverage:'الهامش بعد التعديل لا يكفي لمستوى المخاطرة.',account_not_approved:'يلزم اعتماد الحساب للتحويل الداخلي.',futures_storage_unavailable:'تعذّر تأكيد حفظ العملية؛ تحقق من نفس الطلب.',position_already_settled:'الصفقة تمت تسويتها على السيرفر؛ راجع السجل.',position_not_found:'الصفقة غير موجودة.',order_not_found:'الأمر لم يعد معلقاً؛ راجع الحالة.',session_revoked:'انتهت الجلسة؛ سجّل الدخول مجدداً.'};
function nativeError(text){const s=$('futuresStatus');if(s){s.textContent=text;s.hidden=!text;}}
function nativeNode(tag,text,cls){const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n;}
function nativeButton(label,fn){const b=nativeNode('button',label,'pbtn-ic');b.type='button';b.dataset.nativeWrite='1';b.disabled=NATIVE_BUSY||!!NATIVE_PENDING;b.addEventListener('click',fn);return b;}
function nativeLock(){document.querySelectorAll('[data-native-write],.tradebtns button,.lsbtn,#nativeTransfer,#nativeRetry,#otMarket,#otLimit').forEach(b=>{if(b.id==='nativeRetry')b.disabled=NATIVE_BUSY;else b.disabled=!walletReady||NATIVE_BUSY||!!NATIVE_PENDING;});document.querySelectorAll('.lsbtn').forEach(b=>b.disabled=!walletReady||NATIVE_BUSY||!!NATIVE_PENDING||MARKET_DISPLAY_ONLY||mark<=0);const r=$('nativeRetry');if(r)r.hidden=!NATIVE_PENDING;}
async function nativeApi(path,body){if(readSession().token!==NATIVE_SESSION)throw Object.assign(Error('session_revoked'),{definitive:true});const controller=new AbortController(),t=setTimeout(()=>controller.abort(),18000);try{const r=await fetch(path,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+NATIVE_SESSION,...(body?{'Content-Type':'application/json'}:{})},cache:'no-store',signal:controller.signal,...(body?{body:JSON.stringify(body)}:{})});const d=await r.json();if(!r.ok||d.ok!==true){const e=Error(d.error||'server_error');e.definitive=(r.status>=400&&r.status<500)||d.error==='market_unavailable';throw e;}return d;}finally{clearTimeout(t);}}
function nativeApply(d){if(!d||d.mode!=='platform'||(NATIVE_STATE&&d.revision<NATIVE_STATE.revision))return;NATIVE_STATE=d.walletBalance===undefined?{...d,walletBalance:Number(d.cash)+Number(d.lockedMargin)+Number(d.reservedMargin)}:d;wallet={USDT:d.cash};walletReady=true;positions=d.positions||[];syncEntryPriceLines();pending=d.orders||[];history=d.history||[];feeTotal=d.fees;lockedMargin=d.lockedMargin;reservedMargin=d.reservedMargin;uPnL=d.unrealizedPnl;XFERS=Array.isArray(d.transactions)?d.transactions:XFERS;renderPositions();renderOrders();renderHistory();renderXfers();updateSummary();nativeLock();}
async function pullState(){if(!FTOK||NATIVE_POLL||NATIVE_BUSY)return;NATIVE_POLL=true;try{nativeApply(await nativeApi('/api/futures-v2/state'));if(!NATIVE_PENDING)nativeError('');}catch(e){nativeError(nativeMessages[e.message]||'تعذّر تحديث بيانات الحساب؛ لا نعتمد رصيداً محلياً.');}finally{NATIVE_POLL=false;}}
function nativeRemember(b){NATIVE_PENDING=b;try{if(b)sessionStorage.setItem('apex_futures_pending',JSON.stringify({token:NATIVE_SESSION,body:b}));else sessionStorage.removeItem('apex_futures_pending');}catch(_){}nativeLock();}
async function nativeSend(b){if(NATIVE_BUSY)return;NATIVE_BUSY=true;nativeLock();try{const d=await nativeApi('/api/futures-v2/operation',b);nativeApply(d);nativeRemember(null);nativeError('');document.querySelectorAll('.modal.show').forEach(m=>m.classList.remove('show'));}catch(e){if(e.definitive){nativeRemember(null);nativeError(nativeMessages[e.message]||'الطلب مرفوض: '+e.message);}else nativeError('نتيجة الطلب غير مؤكدة. اضغط «تحقق من الطلب»؛ لا ترسل عملية جديدة.');}finally{NATIVE_BUSY=false;nativeLock();if(!NATIVE_PENDING)await pullState();}}
function nativeWrite(b){if(!walletReady||NATIVE_BUSY||NATIVE_PENDING)return;const body={...b,key:crypto.randomUUID(),revision:NATIVE_STATE.revision};nativeRemember(body);nativeSend(body);}
function updateSummary(){const m=Number($('marginInp').value)||0;$('notional').textContent=fmt(m*lev,2)+' USDT';const feeEl=$('estimatedOpenFee');if(feeEl)feeEl.textContent=fmt(m*lev*FEE_RATE,8)+' USDT';if($('liqPx')){$('liqPx').textContent=mark>0?'Long '+fmt(mark*(1-1/lev)/(1-0.0055),pdec(mark))+' / Short '+fmt(mark*(1+1/lev)/(1+0.0055),pdec(mark)):'--';}updateBalanceDisplay();}
function updateBalanceDisplay(){if($('futuresEquity'))$('futuresEquity').textContent=walletReady&&NATIVE_STATE.equity!==null?fmt(NATIVE_STATE.equity,8):'--';if($('futuresUPnl')){$('futuresUPnl').textContent=walletReady&&NATIVE_STATE.unrealizedPnl!==null?fmt(NATIVE_STATE.unrealizedPnl,8):'--';$('futuresUPnl').className='v '+(NATIVE_STATE?.unrealizedPnl>=0?'up':'dn');}if($('walletTotal'))$('walletTotal').textContent=walletReady?fmt(NATIVE_STATE.walletBalance,8):'--';if($('fbal'))$('fbal').textContent=walletReady?fmt(NATIVE_STATE.walletBalance,2):'--';if($('availBal'))$('availBal').textContent=walletReady?fmt(NATIVE_STATE.cash,8):'--';if($('lockBal'))$('lockBal').textContent=walletReady?fmt(NATIVE_STATE.lockedMargin,8):'--';if($('reservedBal'))$('reservedBal').textContent=walletReady?fmt(NATIVE_STATE.reservedMargin,8):'--';if($('feeTotal'))$('feeTotal').textContent=walletReady?fmt(NATIVE_STATE.fees,8)+' USDT':'--';if($('nativeSpotBal'))$('nativeSpotBal').textContent=walletReady?fmt(NATIVE_STATE.spot,8)+' USDT':'--';}
function setPct(p){if(!walletReady)return;const margin=NATIVE_STATE.cash*p/(1+lev*FEE_RATE);$('marginInp').value=(Math.floor(margin*1e8)/1e8).toFixed(8);updateSummary();}
function openPos(side){if(!walletReady)return;if(MARKET_DISPLAY_ONLY||mark<=0)return nativeError('سعر المارك الموثوق غير متاح حالياً؛ لم تُفتح صفقة ولم يُحجز أي مبلغ.');const margin=$('marginInp').value;if(!Number.isFinite(Number(margin))||Number(margin)<=0)return nativeError('أدخل هامشاً صالحاً.');nativeWrite({action:'open',sym:cur.s,side,lev,margin,type:orderType,...(orderType==='limit'?{limit:$('limitInp').value}:{})});}
function closePos(id){nativeWrite({action:'close',id,bps:10000});}
function partialClose(id,frac){nativeWrite({action:'close',id,bps:Math.round(frac*10000)});}
function closeAll(){if(positions.length)nativeWrite({action:'close_all'});}
function cancelOrder(id){nativeWrite({action:'cancel',id});}
function openModal(id){$(id)?.classList.add('show');}function closeModal(id){$(id)?.classList.remove('show');}
function openTpSlSheet(id){const p=positions.find(p=>p.id===id);if(!p)return;_actId=id;$('tpslInfo').textContent=p.sym+' · '+p.side+' · المارك '+fmt(p.mark,pdec(p.entry));$('tpInp').value=p.tp??'';$('slInp').value=p.sl??'';openModal('mTpsl');}
function confirmTpSl(){nativeWrite({action:'tpsl',id:_actId,tp:$('tpInp').value.trim()||null,sl:$('slInp').value.trim()||null});}function clearTpSl(){nativeWrite({action:'tpsl',id:_actId,tp:null,sl:null});}
function openLevSheet(id){const p=positions.find(p=>p.id===id);if(!p)return;_actId=id;setLevUI(p.lev);openModal('mLev');}
function setLevUI(v){_levVal=Math.max(1,Math.min(100,Math.round(Number(v))));$('levBig').textContent=_levVal+'x';$('levRange').value=_levVal;const p=positions.find(p=>p.id===_actId);$('levMax').textContent='الهامش المطلوب: '+fmt(p?p.notional/_levVal:0,8)+' USDT';}function stepLev(n){setLevUI(_levVal+n);}function onLevRange(v){setLevUI(v);}function confirmLev(){nativeWrite({action:'leverage',id:_actId,lev:_levVal});}
function openCloseSheet(id){if(!positions.some(p=>p.id===id))return;_actId=id;setClosePct(100);openModal('mClose');}
function setClosePct(v){_closePct=Math.max(1,Math.min(100,Math.round(Number(v))));$('closeBig').textContent=_closePct+'%';$('closeRange').value=_closePct;const p=positions.find(p=>p.id===_actId);$('closeInfo').textContent=p?p.sym+' · '+p.side:'';$('closeEst').textContent=p?'كمية الإغلاق '+fmt(p.qty*_closePct/100,8)+' · PnL تقديري '+(p.pnl===null?'--':fmt(p.pnl*_closePct/100,8))+' USDT':'';}function stepClosePct(v){setClosePct(_closePct+v);}function onCloseRange(v){setClosePct(v);}function confirmClose(){nativeWrite({action:'close',id:_actId,bps:_closePct*100});}
function setOrderType(t){orderType=t;$('otMarket').classList.toggle('on',t==='market');$('otLimit').classList.toggle('on',t==='limit');$('limitFld').style.display=t==='limit'?'':'none';}
function switchPane(id,b){document.querySelectorAll('.ppane').forEach(p=>p.style.display='none');$(id).style.display='';document.querySelectorAll('.ptabs .ptab,.ptabs .ptab-ic').forEach(p=>p.classList.remove('on'));b?.classList.add('on');}
function nativeCell(label,value){const c=nativeNode('div',undefined,'c');c.append(nativeNode('div',label,'k'),nativeNode('div',value,'val'));return c;}
async function renderPositions(){const box=$('posList');if(!box)return;box.replaceChildren();$('posCount').textContent=positions.length;const summary=$('posSummary');summary?.replaceChildren();if(summary&&positions.length){const wrap=nativeNode('div',undefined,'possum');wrap.append(nativeNode('b','PnL غير المحقق '+(uPnL===null?'--':fmt(uPnL,8))+' USDT',uPnL>=0?'up':'dn'),nativeButton('إغلاق الكل',closeAll));summary.append(wrap);}if(!positions.length){box.append(nativeNode('div',walletReady?'لا توجد صفقات مفتوحة':'جارٍ تحميل الحساب…','empty'));updateBalanceDisplay();return;}
 for(const p of positions){const card=nativeNode('div',undefined,'pos');const top=nativeNode('div',undefined,'top');top.append(nativeNode('b',p.sym+' · '+(p.side==='long'?'Long':'Short')+' · '+p.lev+'x'),nativeNode('b',(p.pnl===null?'--':fmt(p.pnl,8))+' USDT',p.pnl>=0?'up':'dn'));const grid=nativeNode('div',undefined,'grid');for(const [k,v] of [['الدخول',fmt(p.entry,pdec(p.entry))],['سعر المارك',p.mark===null?'--':fmt(p.mark,pdec(p.mark))],['التصفية التقديرية',fmt(p.liq,pdec(p.entry))],['الهامش',fmt(p.margin,8)],['الكمية',fmt(p.qty,8)],['القيمة الاسمية',fmt(p.notional,8)],['حد الربح',p.tp===null?'--':fmt(p.tp,pdec(p.entry))],['حد الخسارة',p.sl===null?'--':fmt(p.sl,pdec(p.entry))]])grid.append(nativeCell(k,v));const actions=nativeNode('div',undefined,'pactions');actions.append(nativeButton('الرافعة',()=>openLevSheet(p.id)),nativeButton('ربح/خسارة',()=>openTpSlSheet(p.id)),nativeButton('إغلاق',()=>openCloseSheet(p.id)));card.append(top,grid,actions);box.append(card);}updateBalanceDisplay();nativeLock();}
function renderOrders(){const box=$('ordList');if(!box)return;box.replaceChildren();$('ordCount').textContent=pending.length;for(const o of pending){const card=nativeNode('div',undefined,'pos');card.append(nativeNode('b',o.sym+' · '+o.side+' · '+o.lev+'x'),nativeNode('p','Limit '+fmt(o.limit,pdec(o.limit))+' · المحجوز '+fmt(o.reserve,8)+' USDT'),nativeButton('إلغاء الأمر',()=>cancelOrder(o.id)));box.append(card);}if(!pending.length)box.append(nativeNode('div','لا توجد أوامر معلقة','empty'));nativeLock();}
function renderHistory(){const box=$('histList');if(!box)return;box.replaceChildren();const labels={open:'فتح',close:'إغلاق',liquidation:'تصفية',take_profit:'تحقق حد الربح',stop_loss:'تحقق حد الخسارة',leverage:'تعديل الرافعة',tpsl:'تعديل الحدود',limit:'أمر Limit',cancel:'إلغاء',transfer:'تحويل داخلي'};for(const h of history.slice(0,100)){const row=nativeNode('div',undefined,'hitem');row.append(nativeNode('div',(labels[h.type]||h.type)+' · '+(h.sym||'')+' · '+new Date(h.t).toLocaleString()),nativeNode('div',h.pnl!==undefined?'PnL '+fmt(h.pnl,8)+' · رسم '+fmt(h.fee,8):h.price!==undefined?'السعر '+fmt(h.price,pdec(h.price)):'',h.pnl>=0?'up':'dn'));box.append(row);}if(!history.length)box.append(nativeNode('div','لا يوجد سجل بعد','empty'));}
var XFERS=[];function renderXfers(){const box=$('xferList');if(!box)return;box.replaceChildren();const rows=history.filter(h=>h.type==='transfer');if($('xferCount'))$('xferCount').textContent=rows.length;for(const h of rows){const c=nativeNode('div',undefined,'xitem');c.append(nativeNode('b',h.direction==='to_futures'?'إلى العقود':'إلى الفوري'),nativeNode('div',fmt(h.credit,8)+' USDT'),nativeNode('small',new Date(h.t).toLocaleString()));box.append(c);}if(!rows.length)box.append(nativeNode('div','لا توجد تحويلات بعد','empty'));}
async function pullXfers(){return pullState();}
function nativeSetup(){try{const record=JSON.parse(sessionStorage.getItem('apex_futures_pending')||'null');if(record?.token===NATIVE_SESSION)NATIVE_PENDING=record.body;}catch(_){}$('nativeRetry')?.addEventListener('click',()=>{if(NATIVE_PENDING)nativeSend(NATIVE_PENDING);});if(NATIVE_PENDING?.action==='transfer'){try{sessionStorage.setItem('apex_wallet_transfer_pending',JSON.stringify({token:NATIVE_SESSION,body:NATIVE_PENDING}));}catch(_){return nativeError('تعذّر حفظ طلب التحويل السابق؛ لا تعِد إرساله.');}nativeRemember(null);nativeError('لديك طلب تحويل سابق؛ تحقّق منه من صفحة المحفظة بنفس مفتاح الطلب.');}else if(NATIVE_PENDING)nativeError('يوجد طلب سابق بانتظار التحقق.');nativeLock();window.addEventListener('storage',e=>{if(e.key==='skygo_session'||e.key==='apex_token'){walletReady=false;syncEntryPriceLines();nativeLock();nativeError('الجلسة تغيّرت؛ أعد تحميل الصفحة.');}});}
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
  try{const r=await fetch(API_BASE+'/api/futures-symbols');if(!r.ok)throw 0;const d=await r.json();
    const arr=(d.symbols||[]).filter(s=>s.quoteAsset==='USDT'&&(!s.status||s.status==='TRADING'));
    allSyms=arr.map(s=>({s:s.symbol,b:s.baseAsset}));
  }catch(e){}
  if(!allSyms.length){allSyms=['BTC','ETH','SOL','BNB','XRP','DOGE','ADA','LINK','AVAX','MATIC','DOT','LTC','TRX','SHIB','ATOM','UNI','APT','ARB','OP','FIL','NEAR','INJ','SUI','PEPE','TON','ICP','ETC','XLM','HBAR','RNDR','FTM','SAND','AAVE','GALA','WLD'].map(b=>({s:b+'USDT',b:b}));}
  /* دائماً أضف عملة المنصّة APX في مقدّمة البحث */
  if(window.APX&&typeof APX.cfg==='function'&&APX.cfg().enabled&&!allSyms.some(x=>x.s===APX.SYM)){allSyms.unshift({s:APX.SYM,b:APX.BASE});}
}
function renderSearch(q){
 const box=$('sresults');q=(q||'').trim().toUpperCase();box.replaceChildren();if(!q){box.classList.remove('on');return;}
 const list=allSyms.filter(x=>/^[A-Z0-9]{2,16}USDT$/.test(x.s)&&/^[A-Z0-9]{1,20}$/.test(x.b)&&(x.b.includes(q)||x.s.includes(q))).sort((a,b)=>a.b.indexOf(q)-b.b.indexOf(q)).slice(0,40);
 if(!list.length)box.append(nativeNode('div','لا توجد نتائج','sres-empty'));
 for(const x of list){const row=nativeNode('div',undefined,'sres-item');row.dataset.s=x.s;row.dataset.b=x.b;const name=nativeNode('b',x.b);name.append(nativeNode('span','/USDT','q'));row.append(name,nativeNode('span','›','px'));row.addEventListener('click',()=>pickSearch(x.s,x.b));box.append(row);}box.classList.add('on');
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


/* ===== قراءة التيكر من السيرفر ===== */
function nativeVolume(v){return v>=1e9?(v/1e9).toFixed(2)+'B':v>=1e6?(v/1e6).toFixed(2)+'M':v>=1e3?(v/1e3).toFixed(2)+'K':fmt(v,2);}
async function loadTicker(){const tickerSymbol=cur.s;
  if(window.APX&&APX.is(cur.s)){
    MARKET_DISPLAY_ONLY=false;const hint=$('marketSourceNote');if(hint)hint.textContent='سعر APX الداخلي — التنفيذ يتحقق منه السيرفر';var d=APX.ticker();
    var last=parseFloat(d.lastPrice),chg=parseFloat(d.priceChangePercent);
    var hi=parseFloat(d.highPrice),lo=parseFloat(d.lowPrice),vol=parseFloat(d.quoteVolume);
    if($('markPx'))$('markPx').textContent=fmt(last,pdec(last));mark=last;var up0=chg>=0,dd0=pdec(last);
    pxCache[cur.s]=last;tickCandle(last);
    var el0=$('lastPx');el0.textContent=fmt(last,dd0);el0.className='px '+(up0?'up':'dn');
    var c0=$('chg24');c0.textContent=(up0?'+':'')+chg.toFixed(2)+'%';c0.className='chg '+(up0?'up':'dn');
    var H0=(isFinite(hi)&&hi>0)?hi:dayHi,L0=(isFinite(lo)&&lo>0)?lo:dayLo;
    $('hi24').textContent=H0>0?fmt(H0,dd0):'--';$('lo24').textContent=L0>0?fmt(L0,dd0):'--';
    $('vol24').textContent=vol>0?nativeVolume(vol):'--';
    updateSummary();renderPositions();return;
  }
  try{
    const r=await fetch(API_BASE+'/api/futures-market/ticker?symbol='+cur.s,{headers:{'Accept':'application/json'}});
    if(!r.ok)throw 0;const d=await r.json();if(tickerSymbol!==cur.s)return;
    const last=parseFloat(d.lastPrice!=null?d.lastPrice:d.c);
    if(!Number.isFinite(last)||last<=0)throw Error('bad_price');
    const markValue=Number(d.markPrice);if($('markPx'))$('markPx').textContent=Number.isFinite(markValue)&&markValue>0?fmt(markValue,pdec(markValue)):'--';
    const chg=d.priceChangePercent==null&&d.P==null?NaN:parseFloat(d.priceChangePercent!=null?d.priceChangePercent:d.P);
    const hi=parseFloat(d.highPrice!=null?d.highPrice:d.h);
    const lo=parseFloat(d.lowPrice!=null?d.lowPrice:d.l);
    const vol=parseFloat(d.quoteVolume!=null?d.quoteVolume:d.q);
    MARKET_DISPLAY_ONLY=d.executionPriceAvailable===false||d.marketSource==='spot_display_fallback';
    const hint=$('marketSourceNote');if(hint)hint.textContent=MARKET_DISPLAY_ONLY?'بيانات العقود غير متاحة؛ التداول متوقف لحماية الرصيد':'عقود USDT · '+({binance_usdm:'Binance',binance_usdm_mark:'Binance',bybit:'Bybit',okx:'OKX'}[d.marketSource]||d.marketSource);
    mark=!MARKET_DISPLAY_ONLY&&Number.isFinite(markValue)&&markValue>0?markValue:0;const up=chg>=0,dd=pdec(last);
    pxCache[cur.s]=last;
    if(chartSource===d.marketSource)tickCandle(last);nativeLock();
    const el=$('lastPx');el.textContent=fmt(last,dd);el.className='px '+(up?'up':'dn');
    const c=$('chg24');c.textContent=Number.isFinite(chg)?(up?'+':'')+chg.toFixed(2)+'%':'--';c.className='chg '+(up?'up':'dn');
    let H=(isFinite(hi)&&hi>0)?hi:dayHi,L=(isFinite(lo)&&lo>0)?lo:dayLo;
    $('hi24').textContent=H>0?fmt(H,dd):'--';$('lo24').textContent=L>0?fmt(L,dd):'--';
    $('vol24').textContent=vol>0?nativeVolume(vol):'--';
    updateSummary();renderPositions();
  }catch(e){if(tickerSymbol===cur.s){MARKET_DISPLAY_ONLY=true;if($('marketSourceNote'))$('marketSourceNote').textContent='تعذّر تحديث سعر المارك؛ التداول متوقف لحماية الرصيد';$('lastPx').textContent='--';$('chg24').textContent='--';$('hi24').textContent='--';$('lo24').textContent='--';$('vol24').textContent='--';mark=0;nativeLock();updateSummary();if($('markPx'))$('markPx').textContent='--';}}
}

/* ===== شارت TradingView (lightweight-charts) — بيانات حية من سيرفرك ===== */
let lwChart=null,candleSeries=null,lastCandle=null;
let dayHi=0,dayLo=0,pxCache={};
let ma7=null,ma25=null,ma99=null,volChart=null,volSeries=null;
function initChart(){
  const el=$('chart');el.replaceChildren();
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
  if(vp){vp.replaceChildren();vp.style.height='90px';
    volChart=LightweightCharts.createChart(vp,{width:vp.clientWidth,height:90,
      layout:{background:{type:'solid',color:'#0e1621'},textColor:'#a7b2c2',fontFamily:'Segoe UI'},
      grid:{vertLines:{color:'transparent'},horzLines:{color:'#1b2735'}},
      rightPriceScale:{borderColor:'#1b2735'},timeScale:{visible:false,borderColor:'#1b2735'},crosshair:{mode:0}});
    volSeries=volChart.addHistogramSeries({priceFormat:{type:'volume'},priceScaleId:''});
    volSeries.priceScale().applyOptions({scaleMargins:{top:0.2,bottom:0}});
    lwChart.timeScale().subscribeVisibleLogicalRangeChange(r=>{if(r&&volChart)volChart.timeScale().setVisibleLogicalRange(r);});
  }
  /* Shared resize observer is installed by chartDisplaySetup. */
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
window.addEventListener('resize',()=>{if(lwChart)lwChart.applyOptions({width:$('chart').clientWidth});});
/* ===== دفتر الأوامر من السيرفر ===== */
async function loadDepth(){const depthSymbol=cur.s;
  try{
    let d;
    if(window.APX&&APX.is(cur.s)){d=APX.depth(8);}
    else{const r=await fetch(API_BASE+'/api/futures-market/depth?symbol='+cur.s+'&limit=8',{headers:{'Accept':'application/json'}});
    if(!r.ok)throw 0;d=await r.json();}
    if(depthSymbol!==cur.s)return;
    const dd=pdec(mark||1);
    const asks=(d.asks||[]).slice(0,7),bids=(d.bids||[]).slice(0,7);
    const amax=Math.max(...asks.map(a=>+a[1]),1),bmax=Math.max(...bids.map(b=>+b[1]),1);
    $('asks').innerHTML=asks.map(a=>'<div class="row ask"><span class="bar" style="width:'+(+a[1]/amax*100)+'%"></span><span class="p">'+fmt(+a[0],dd)+'</span><span>'+(+a[1]).toFixed(3)+'</span></div>').join('');
    $('bids').innerHTML=bids.map(b=>'<div class="row bid"><span class="bar" style="width:'+(+b[1]/bmax*100)+'%"></span><span class="p">'+fmt(+b[0],dd)+'</span><span>'+(+b[1]).toFixed(3)+'</span></div>').join('');
  }catch(e){}
}

/* Chart display only: full-screen layout, verified position entry lines, paged OHLCV. */
const CHART_HISTORY_MAX=20000,CHART_PAGE_SIZE=1000;
let chartBars=[],chartSeriesSymbol='',chartSeriesInterval='',chartPageBusy=false,chartHasOlder=true,chartBackfillTimer=null,chartLoaderAbort=null,chartResizeObserver=null;
const entryPriceLines=new Map();let chartMaxPreviousOverflow='',chartMaxButton=null,chartExitPending=false;
const protectionPriceLines=new Map();
function syncEntryPriceLines(){
 if(!candleSeries)return;const wanted=new Map();
 if(walletReady)for(const p of positions){if(p.sym!==cur.s||!['long','short'].includes(p.side)||!(Number(p.entry)>0)||!(Number(p.qty)>0))continue;wanted.set(String(p.id),{price:Number(p.entry),color:p.side==='long'?'#0ecb81':'#f6465d',title:(p.side==='long'?'شراء':'بيع')+' · PnL '+(p.pnl===null?'--':(p.pnl>=0?'+':'')+fmt(p.pnl,2))+' USDT',lineWidth:2,lineStyle:2,axisLabelVisible:true});}
 for(const [id,record] of entryPriceLines){if(!wanted.has(id)){try{candleSeries.removePriceLine(record.line);}catch(_){}entryPriceLines.delete(id);}}
 const limits=new Map();if(walletReady)for(const p of positions){if(p.sym!==cur.s)continue;for(const [key,label,color] of [['tp','TP','#0ecb81'],['sl','SL','#f6465d']])if(Number(p[key])>0)limits.set(String(p.id)+':'+key,{price:Number(p[key]),title:label,lineWidth:1,lineStyle:3,color,axisLabelVisible:true});}
 for(const [id,line] of protectionPriceLines)if(!limits.has(id)){candleSeries.removePriceLine(line);protectionPriceLines.delete(id);}for(const [id,options] of limits){const line=protectionPriceLines.get(id);if(line)line.applyOptions(options);else protectionPriceLines.set(id,candleSeries.createPriceLine(options));}
 for(const [id,options] of wanted){const record=entryPriceLines.get(id);if(record){record.line.applyOptions(options);record.price=options.price;record.color=options.color;}else entryPriceLines.set(id,{line:candleSeries.createPriceLine(options),price:options.price,color:options.color});}
}
function resizeFuturesChart(){const e=$('chart'),v=$('volpane');if(lwChart&&e&&e.clientWidth&&e.clientHeight)lwChart.resize(e.clientWidth,e.clientHeight);if(volChart&&v&&v.clientWidth&&v.clientHeight)volChart.resize(v.clientWidth,v.clientHeight);}
function updateChartToolbar(){const title=$('chartFullTitle');if(title)title.textContent=cur.s.replace(/USDT$/,' / USDT');const info=$('chartHistoryInfo');const badge=$('chartSourceBadge');if(badge&&chartSource)badge.hidden=false;if(info)info.textContent=chartBars.length.toLocaleString('en-US')+' شمعة'+(chartPageBusy?' · تحميل الأقدم…':!chartHasOlder?' · نهاية البيانات المتاحة':'');document.querySelectorAll('.chart-full-interval').forEach(b=>b.classList.toggle('on',b.dataset.interval===iv));}
function installChartToolbar(){const w=document.querySelector('.chartwrap');if(!w||$('chartFullToolbar'))return;const toolbar=document.createElement('div');toolbar.id='chartFullToolbar';toolbar.className='chart-full-toolbar';const head=document.createElement('div');head.className='chart-full-head';const title=document.createElement('b');title.id='chartFullTitle';const latest=document.createElement('button');latest.type='button';latest.textContent='آخر الشموع';latest.addEventListener('click',()=>{if(lwChart&&chartBars.length){const count=Math.max(35,Math.floor(($('chart').clientWidth-75)/8));lwChart.timeScale().setVisibleLogicalRange({from:chartBars.length-count,to:chartBars.length+3});}});const close=document.createElement('button');close.type='button';close.textContent='✕';close.className='chart-full-close';close.setAttribute('aria-label','الخروج من تكبير الشارت');close.addEventListener('click',()=>exitChartMax());head.append(title,latest,close);const row=document.createElement('div');row.className='chart-full-controls';for(const interval of INTERVALS){const b=document.createElement('button');b.type='button';b.textContent=interval;b.dataset.interval=interval;b.className='chart-full-interval';b.addEventListener('click',()=>{if(iv===interval)return;iv=interval;document.querySelectorAll('#ivbar .iv').forEach(e=>e.classList.toggle('on',e.dataset.v===iv));chartFit=true;lastCandle=null;$('chartLd').style.display='flex';loadKlines();updateChartToolbar();});row.append(b);}const badge=document.createElement('span');badge.id='chartSourceBadge';badge.className='chart-source-badge';badge.hidden=true;const count=document.createElement('span');count.id='chartHistoryInfo';row.append(badge,count);if(chartSource)setChartSource(chartSource);toolbar.append(head,row);w.insertBefore(toolbar,w.firstChild);updateChartToolbar();}
function exitChartMax(){const w=document.querySelector('.chartwrap.max');if(!w||chartExitPending)return;chartExitPending=true;w.classList.remove('max');document.body.style.overflow=chartMaxPreviousOverflow;document.documentElement.classList.remove('futures-chart-full');if(chartMaxButton){chartMaxButton.setAttribute('aria-label','تكبير الشارت');chartMaxButton.setAttribute('aria-expanded','false');chartMaxButton.focus();}if(document.fullscreenElement===w&&document.exitFullscreen)document.exitFullscreen().catch(()=>{});requestAnimationFrame(()=>{resizeFuturesChart();chartExitPending=false;});}
function toggleChartMax(btn){const w=btn?.closest('.chartwrap')||document.querySelector('.chartwrap');if(!w)return;if(w.classList.contains('max')){exitChartMax();return;}installChartToolbar();chartMaxPreviousOverflow=document.body.style.overflow;chartMaxButton=btn;w.classList.add('max');document.documentElement.classList.add('futures-chart-full');document.body.style.overflow='hidden';btn?.setAttribute('aria-label','تصغير الشارت');btn?.setAttribute('aria-expanded','true');updateChartToolbar();requestAnimationFrame(resizeFuturesChart);if(w.requestFullscreen){try{const result=w.requestFullscreen({navigationUI:'hide'});result?.catch(()=>requestAnimationFrame(resizeFuturesChart));}catch(_){}}}
window.toggleChartMax=toggleChartMax;
document.addEventListener('fullscreenchange',()=>{const w=document.querySelector('.chartwrap');if(!document.fullscreenElement&&w?.classList.contains('max'))exitChartMax();else requestAnimationFrame(resizeFuturesChart);});document.addEventListener('keydown',e=>{if(e.key==='Escape'&&document.querySelector('.chartwrap.max')){e.preventDefault();exitChartMax();}});window.visualViewport?.addEventListener('resize',resizeFuturesChart);
function cleanChartBars(raw){const map=new Map();for(const k of raw||[]){if(!Array.isArray(k)||k.length<6)continue;const a=k.slice(0,6).map(Number),[time,open,high,low,close,volume]=a;if(k.slice(0,6).some(v=>v===null||v==='')||!a.every(Number.isFinite)||!Number.isSafeInteger(time)||time<=0||Math.min(open,high,low,close)<=0||volume<0||high<Math.max(open,close,low)||low>Math.min(open,close,high))continue;map.set(Math.floor(time/1000),[Math.floor(time/1000)*1000,open,high,low,close,volume]);}return [...map.values()].sort((a,b)=>a[0]-b[0]);}
function sma(arr,p){let sum=0;const out=[];for(let i=0;i<arr.length;i++){sum+=arr[i].close;if(i>=p)sum-=arr[i-p].close;if(i>=p-1)out.push({time:arr[i].time,value:sum/p});}return out;}
function drawChartBars({prepend=0,initial=false}={}){if(!chartBars.length||!candleSeries)return;dayHi=Math.max(...chartBars.slice(-1000).map(k=>k[2]));dayLo=Math.min(...chartBars.slice(-1000).map(k=>k[3]));const data=chartBars.map(k=>({time:k[0]/1000,open:k[1],high:k[2],low:k[3],close:k[4]}));const saved=lwChart.timeScale().getVisibleLogicalRange();const precision=pdec(data.at(-1).close),format={type:'price',precision,minMove:10**-precision};candleSeries.applyOptions({priceFormat:format});for(const ma of [ma7,ma25,ma99])ma?.applyOptions({priceFormat:format});candleSeries.setData(data);lastCandle=data.at(-1);for(const [ma,p] of [[ma7,7],[ma25,25],[ma99,99]])ma?.setData(sma(data,p));window.lastKRaw=chartBars;if(volSeries)volSeries.setData(chartBars.map(k=>({time:k[0]/1000,value:k[5],color:apxVol(k[4]>=k[1])})));if(initial&&chartFit){const count=Math.max(35,Math.min(180,Math.floor(($('chart').clientWidth-65)/7)));lwChart.timeScale().setVisibleLogicalRange({from:data.length-count,to:data.length+3});chartFit=false;}else if(saved)lwChart.timeScale().setVisibleLogicalRange({from:saved.from+prepend,to:saved.to+prepend});syncEntryPriceLines();updateChartToolbar();}
let chartSource='',chartSourcePinned='auto';
function setChartSource(source){if(!source)return;chartSource=source;chartSourcePinned=source;const badge=$('chartSourceBadge');if(badge){badge.hidden=false;badge.textContent='عقود · '+({binance_usdm:'Binance',bybit:'Bybit',okx:'OKX'}[source]||source);badge.className='chart-source-badge futures';}updateChartToolbar();}
async function getChartPage(symbol,interval,endTime,signal,pageLimit=CHART_PAGE_SIZE){let raw;if(window.APX&&APX.is(symbol)){const r=await fetch(API_BASE+'/api/apx/klines?interval='+encodeURIComponent(interval)+'&limit='+CHART_HISTORY_MAX,{signal});if(!r.ok)throw Error('history_unavailable');raw=await r.json();if(endTime!==undefined)raw=raw.filter(k=>Number(k[0])<=endTime);raw=raw.slice(-pageLimit);}else{const params=new URLSearchParams({symbol,interval,limit:String(pageLimit),source:chartSourcePinned});if(endTime!==undefined)params.set('endTime',endTime);const r=await fetch(API_BASE+'/api/futures-chart/history?'+params,{signal});if(!r.ok)throw Error('history_unavailable');const d=await r.json();if(!d.ok||!['binance_usdm','bybit','okx'].includes(d.source)||!Array.isArray(d.bars))throw Error('history_unavailable');if(chartBars.length&&chartSource!==d.source)throw Error('mixed_history');setChartSource(d.source);raw=d.bars;}return cleanChartBars(raw);}
async function loadKlines(){if(!candleSeries)return;const generation=++chartRequest,symbol=cur.s,interval=iv;clearTimeout(chartBackfillTimer);chartLoaderAbort?.abort();const controller=new AbortController();chartLoaderAbort=controller;chartPageBusy=true;chartHasOlder=true;chartBars=[];chartSeriesSymbol=symbol;chartSeriesInterval=interval;candleSeries.setData([]);for(const ma of [ma7,ma25,ma99])ma?.setData([]);volSeries?.setData([]);chartSource='';chartSourcePinned='auto';syncEntryPriceLines();updateChartToolbar();const timeout=setTimeout(()=>controller.abort(),15000);try{const bars=await getChartPage(symbol,interval,undefined,controller.signal);if(generation!==chartRequest||symbol!==cur.s||interval!==iv)return;if(!bars.length)throw Error('empty_history');chartBars=bars;chartHasOlder=bars.length>=CHART_PAGE_SIZE;drawChartBars({initial:true});$('chartLd').style.display='none';chartPageBusy=false;updateChartToolbar();chartBackfillTimer=setTimeout(()=>backfillChart(generation,4),300);}catch(e){if(generation!==chartRequest)return;chartPageBusy=false;$('chartLd').style.display='flex';$('chartLd').textContent='تعذّر جلب الشموع. اضغط هنا لإعادة المحاولة.';}finally{clearTimeout(timeout);if(generation===chartRequest){chartPageBusy=false;updateChartToolbar();}}}
async function loadOlderChartBars(){if(chartPageBusy||!chartHasOlder||!chartBars.length||chartBars.length>=CHART_HISTORY_MAX)return false;const generation=chartRequest,symbol=chartSeriesSymbol,interval=chartSeriesInterval,oldest=chartBars[0][0];chartPageBusy=true;updateChartToolbar();const controller=new AbortController();chartLoaderAbort=controller;const timeout=setTimeout(()=>controller.abort(),15000);try{const older=await getChartPage(symbol,interval,oldest-1,controller.signal);if(generation!==chartRequest||symbol!==cur.s||interval!==iv)return false;const fresh=older.filter(k=>k[0]<oldest).slice(-(CHART_HISTORY_MAX-chartBars.length));if(!fresh.length){chartHasOlder=false;return false;}chartBars=cleanChartBars(fresh.concat(chartBars));chartHasOlder=older.length>=CHART_PAGE_SIZE&&chartBars.length<CHART_HISTORY_MAX;drawChartBars({prepend:fresh.length});return true;}catch(e){if(generation===chartRequest){const info=$('chartHistoryInfo');if(info)info.textContent=chartBars.length.toLocaleString('en-US')+' شمعة · تعذّر تحميل الأقدم، جرّب السحب مجدداً';}return false;}finally{clearTimeout(timeout);if(generation===chartRequest){chartPageBusy=false;updateChartToolbar();}}}
async function backfillChart(generation,pages){for(let i=0;i<pages;i++){if(generation!==chartRequest||!chartHasOlder||chartPageBusy)return;if(!await loadOlderChartBars())return;await new Promise(r=>setTimeout(r,300));}}
function tickCandle(price){if(!candleSeries||!lastCandle||!Number.isFinite(price)||price<=0||chartSource==='binance_spot')return;lastCandle={...lastCandle,close:price,high:Math.max(lastCandle.high,price),low:Math.min(lastCandle.low,price)};candleSeries.update(lastCandle);const row=chartBars.at(-1);if(row&&row[0]/1000===lastCandle.time){row[2]=lastCandle.high;row[3]=lastCandle.low;row[4]=price;}}
async function syncLastCandles(){if(!lastCandle||chartPageBusy)return;const generation=chartRequest,symbol=cur.s,interval=iv;const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),15000);try{const bars=await getChartPage(symbol,interval,undefined,controller.signal,2);if(generation!==chartRequest||symbol!==cur.s||interval!==iv)return;const fresh=bars.filter(k=>k[0]>=lastCandle.time*1000);if(!fresh.length)return;const combined=cleanChartBars(chartBars.concat(fresh)),removed=Math.max(0,combined.length-CHART_HISTORY_MAX);chartBars=combined.slice(-CHART_HISTORY_MAX);drawChartBars({prepend:-removed});}catch(_){}finally{clearTimeout(timeout);}}
function chartDisplaySetup(){installChartToolbar();candleSeries?.applyOptions({autoscaleInfoProvider:original=>{const info=original();if(!info)return info;for(const record of entryPriceLines.values()){info.priceRange.minValue=Math.min(info.priceRange.minValue,record.price);info.priceRange.maxValue=Math.max(info.priceRange.maxValue,record.price);}return info;}});const el=$('chart');chartResizeObserver?.disconnect();chartResizeObserver=new ResizeObserver(resizeFuturesChart);chartResizeObserver.observe(el);if($('volpane'))chartResizeObserver.observe($('volpane'));lwChart?.timeScale().subscribeVisibleLogicalRangeChange(r=>{if(r&&r.from<60&&!chartPageBusy&&chartHasOlder)loadOlderChartBars();});$('chartLd')?.addEventListener('click',()=>{if(!chartPageBusy)loadKlines();});syncEntryPriceLines();}

/* ===== التحديث الدوري ===== */
function refreshAll(){mark=0;dayHi=0;dayLo=0;for(const id of ['lastPx','markPx','hi24','lo24','vol24','chg24'])if($(id))$(id).textContent='--';loadTicker();loadKlines();loadDepth();}
function init(){
  $('levLbl').textContent=lev+'x';
  updateSummary();renderPositions();renderHistory();renderOrders();renderXfers();initChart();chartDisplaySetup();setupSearch();refreshAll();
  /* توفير باندويث: كان السعر كل 1.5ث والعمق كل 2.5ث — صار 6ث/6ث + توقّف عند الإخفاء */
  setInterval(function(){if(!document.hidden)loadTicker();},6000);
  setInterval(function(){if(!document.hidden)loadDepth();},6000);
  /* History is retained; only fetch the live tail, never reset the viewport. */
  setInterval(function(){if(!document.hidden)syncLastCandles();},15000);
}
nativeSetup();init();
/* تحديث فوري للعقود عند تغيّر سعر APX من لوحة الأدمن */
if(window.APX&&APX.onChange){APX.onChange(function(){try{if(APX.is(cur.s))refreshAll();}catch(e){}});}

/* Read-only account refresh */
if(FTOK){pullState();setInterval(()=>{if(!document.hidden)pullState();},5000);document.addEventListener('visibilitychange',()=>{if(!document.hidden)pullState();});}
