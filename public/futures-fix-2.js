
const $=id=>document.getElementById(id);
const fmt=(n,d=2)=>n===null||n===undefined||!Number.isFinite(Number(n))?'—':Number(n).toLocaleString('en-US',{minimumFractionDigits:d,maximumFractionDigits:d});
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
var FSESS=readSession(),FTOK=FSESS.token||localStorage.getItem('apex_token')||'';
let wallet={},positions=[],history=[],pending=[],lockedMargin=0,uPnL=0,reservedMargin=0,feeTotal=0;
var orderType='market',walletReady=false;
/* Native account operations. Loaded inside futures-fix-2.js, sharing its market/chart state. */
var NATIVE_STATE=null,NATIVE_BUSY=false,NATIVE_PENDING=null,NATIVE_POLL=false,NATIVE_SESSION=FTOK,_actAccount=null,_actId=null,_levVal=10,_closePct=100;
const nativeMessages={insufficient_balance:window.ApexDisplay.text(window.ApexDisplay.text("المتاح لا يكفي للعملية.","Insufficient available balance."),"Insufficient available balance."),state_conflict:window.ApexDisplay.text(window.ApexDisplay.text("تم تحديث الحساب. أعد المحاولة.","Account updated. Please try again."),"Account updated. Please try again."),market_unavailable:window.ApexDisplay.text(window.ApexDisplay.text("تعذّر تأكيد سعر الصفقة حالياً. حاول مجدداً بعد لحظات.","Unable to confirm the execution price. Please try again shortly."),"Unable to confirm the execution price. Please try again shortly."),spot_reserved:window.ApexDisplay.text(window.ApexDisplay.text("الرصيد الفوري محجوز بأوامر أخرى.","Spot balance is reserved by other orders."),"Spot balance is reserved by other orders."),bad_take_profit:window.ApexDisplay.text(window.ApexDisplay.text("حد الربح لازم يكون بجهة الربح من السعر الحالي.","Take profit must be on the profitable side of the current price."),"Take profit must be on the profitable side of the current price."),bad_stop_loss:window.ApexDisplay.text(window.ApexDisplay.text("حد الخسارة لازم يكون بجهة الخسارة من السعر الحالي.","Stop loss must be on the loss side of the current price."),"Stop loss must be on the loss side of the current price."),unsafe_leverage:window.ApexDisplay.text(window.ApexDisplay.text("الهامش بعد التعديل لا يكفي لمستوى المخاطرة.","Adjusted margin is insufficient for this risk level."),"Adjusted margin is insufficient for this risk level."),account_not_approved:window.ApexDisplay.text(window.ApexDisplay.text("يلزم اعتماد الحساب للتحويل الداخلي.","Account approval is required for internal transfers."),"Account approval is required for internal transfers."),futures_storage_unavailable:window.ApexDisplay.text(window.ApexDisplay.text("الخدمة غير متاحة حالياً.","Service is currently unavailable."),"Service is currently unavailable."),position_already_settled:window.ApexDisplay.text(window.ApexDisplay.text("الصفقة تمت تسويتها على السيرفر؛ راجع السجل.","Position settled on the server. Check history."),"Position settled on the server. Check history."),position_not_found:window.ApexDisplay.text(window.ApexDisplay.text("الصفقة غير موجودة.","Position not found."),"Position not found."),order_not_found:window.ApexDisplay.text(window.ApexDisplay.text("الأمر لم يعد معلقاً؛ راجع الحالة.","Order is no longer pending. Check its status."),"Order is no longer pending. Check its status."),session_revoked:window.ApexDisplay.text(window.ApexDisplay.text("انتهت الجلسة؛ سجّل الدخول مجدداً.","Session expired. Please sign in again."),"Session expired. Please sign in again.")};
function nativeError(text){const s=$('futuresStatus');if(s){s.textContent='';s.hidden=true;}if(!text)return;if(/تحقق|التحقق|غير مؤكدة|نفس الطلب|بانتظار|حفظ العملية/.test(text)){console.warn('[futures-status]',text);return;}toast(text);}
function nativeNode(tag,text,cls){const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n;}
function nativeButton(label,fn){const b=nativeNode('button',label,'pbtn-ic');b.type='button';b.dataset.nativeWrite='1';b.disabled=NATIVE_BUSY||!!NATIVE_PENDING;b.addEventListener('click',fn);return b;}
function nativeLock(){document.querySelectorAll('[data-native-write],.tradebtns button,.lsbtn,#nativeTransfer,#nativeRetry,#otMarket,#otLimit').forEach(b=>{if(b.id==='nativeRetry')b.disabled=NATIVE_BUSY;else b.disabled=!walletReady||NATIVE_BUSY||!!NATIVE_PENDING;});const r=$('nativeRetry');if(r)r.hidden=true;document.querySelectorAll('.lsbtn').forEach(b=>b.setAttribute('aria-busy',String(NATIVE_BUSY||NATIVE_CHECKING||!!NATIVE_PENDING)));}
async function nativeApi(path,body){
 if((readSession().token||localStorage.getItem('apex_token')||'')!==NATIVE_SESSION)throw Object.assign(Error('session_revoked'),{definitive:true});
 const controller=new AbortController(),t=setTimeout(()=>controller.abort(),18000);
 try{const r=await fetch(path,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+NATIVE_SESSION,...(body?{'Content-Type':'application/json'}:{})},cache:'no-store',signal:controller.signal,...(body?{body:JSON.stringify(body)}:{})});
 let d;try{d=await r.json();}catch(_){throw Object.assign(Error('response_unreadable'),{definitive:false});}
 if((readSession().token||localStorage.getItem('apex_token')||'')!==NATIVE_SESSION)throw Object.assign(Error('session_revoked'),{definitive:!body});
 if(!r.ok||d.ok!==true){const e=Error(d.error||'server_error');
 const rejected=new Set(['state_conflict','idempotency_conflict','insufficient_balance','spot_reserved','bad_amount','bad_direction','invalid_number','bad_request','bad_action','position_not_found','position_already_settled','bad_order','position_limit','size_too_small','bad_margin','bad_limit','order_not_found','bad_close_fraction','bad_leverage','unsafe_leverage','bad_take_profit','bad_stop_loss','unsupported_symbol','idempotency_key_required']);
 e.definitive=d.outcome==='rejected'||(!['unknown','committed'].includes(d.outcome)&&((r.status===409&&rejected.has(d.error))||[401,403,429].includes(r.status)||(r.status===503&&d.error==='market_unavailable')));throw e;}return d;
 }finally{clearTimeout(t);}
}
const NATIVE_DISPLAY_QUOTES=new Map(),NATIVE_DISPLAY_BALANCES=new Map();let NATIVE_DISPLAY_SUM=null;
function nativeFinite(v){return v!==null&&v!==undefined&&Number.isFinite(Number(v));}
function nativePositionKey(p){return JSON.stringify([p.id,p.sym,p.side,p.reference||'',p.entry,p.qty,p.margin,p.lev]);}
function nativeBalance(k,d=8){const v=NATIVE_STATE?.[k];if(nativeFinite(v)){NATIVE_DISPLAY_BALANCES.set(k,v);return fmt(v,d);}const old=NATIVE_DISPLAY_BALANCES.get(k);return nativeFinite(old)?fmt(old,d):'--';}
function nativeApply(d){if((readSession().token||localStorage.getItem('apex_token')||'')!==NATIVE_SESSION){walletReady=false;nativeLock();return;}if(!d||d.mode!=='platform'||(d.accountId&&_actAccount&&String(d.accountId)!==_actAccount)||(NATIVE_STATE&&(d.revision<NATIVE_STATE.revision||(d.revision===NATIVE_STATE.revision&&Number(d.asOf)<Number(NATIVE_STATE.asOf)))))return;if(!Array.isArray(d.positions)||!Array.isArray(d.orders)||!Array.isArray(d.history))return;if(d.accountId)_actAccount=String(d.accountId);NATIVE_STATE=d;
 const ids=new Set(d.positions.map(p=>String(p.id)));for(const id of NATIVE_DISPLAY_QUOTES.keys())if(!ids.has(id))NATIVE_DISPLAY_QUOTES.delete(id);
 positions=d.positions.map(p=>{const id=String(p.id),key=nativePositionKey(p),old=NATIVE_DISPLAY_QUOTES.get(id);const valid=nativeFinite(p.mark)&&Number(p.mark)>0&&nativeFinite(p.pnl)&&Number(p.quoteAt)>0;const match=old?.key===key;
 if(valid){NATIVE_DISPLAY_QUOTES.set(id,{key,mark:p.mark,pnl:p.pnl,roi:p.roi,quoteAt:p.quoteAt});return {...p,displayStale:Date.now()-Number(p.quoteAt)>5000};}
 if(match)return {...p,mark:old.mark,pnl:old.pnl,roi:old.roi,quoteAt:old.quoteAt,displayStale:true};NATIVE_DISPLAY_QUOTES.delete(id);return {...p,displayStale:true};});
 const signature=JSON.stringify(d.positions.map(nativePositionKey).sort());if(nativeFinite(d.unrealizedPnl)){NATIVE_DISPLAY_SUM={signature,value:d.unrealizedPnl};uPnL=d.unrealizedPnl;}else uPnL=NATIVE_DISPLAY_SUM?.signature===signature?NATIVE_DISPLAY_SUM.value:null;
 const live=positions.find(p=>p.sym===cur.s&&nativeFinite(p.mark)&&Number(p.mark)>0);if(live){if($('markPx'))$('markPx').textContent=fmt(live.mark,pdec(live.mark));if(!live.displayStale){mark=Number(live.mark);if(live.reference==='platform_reference'||live.reference==='apx_internal_mark'){if($('lastPx'))$('lastPx').textContent=fmt(mark,pdec(mark));tickCandle(mark);}}}
 wallet={USDT:d.cash};walletReady=true;pending=d.orders;history=d.history;feeTotal=d.fees;lockedMargin=d.lockedMargin;reservedMargin=d.reservedMargin;XFERS=Array.isArray(d.transactions)?d.transactions:XFERS;window.dispatchEvent(new Event('apex:account-change'));renderPositions();renderOrders();renderHistory();renderXfers();updateSummary();nativeLock();}
async function pullState(){if(!FTOK||NATIVE_POLL||NATIVE_BUSY)return;NATIVE_POLL=true;try{nativeApply(await nativeApi('/api/futures-v2/state'));if(!NATIVE_PENDING)nativeError('');}catch(e){console.warn('[futures-state]',e.message);nativeExpirePrices();}finally{NATIVE_POLL=false;}}
function nativeRemember(b){NATIVE_PENDING=b;try{if(b)sessionStorage.setItem('apex_futures_pending',JSON.stringify({token:NATIVE_SESSION,body:b}));else sessionStorage.removeItem('apex_futures_pending');}catch(_){}nativeLock();}
var NATIVE_RETRY_TIMER=null,NATIVE_RETRY_COUNT=0,NATIVE_CHECKING=false;
function nativeSchedule(){clearTimeout(NATIVE_RETRY_TIMER);if(!NATIVE_PENDING)return;const delay=[1200,2500,5000,10000,30000][Math.min(NATIVE_RETRY_COUNT,4)];NATIVE_RETRY_COUNT=Math.min(NATIVE_RETRY_COUNT+1,4);NATIVE_RETRY_TIMER=setTimeout(nativeResolve,delay);}
async function nativeResolve(){if(!NATIVE_PENDING||NATIVE_BUSY||NATIVE_CHECKING||document.hidden)return;NATIVE_CHECKING=true;const body=NATIVE_PENDING;
 try{const check=await nativeApi('/api/futures-v2/request/'+encodeURIComponent(body.key));
 if(NATIVE_PENDING!==body)return;
 if(check.status==='committed'){const d=await nativeApi('/api/futures-v2/state');nativeApply(d);nativeRemember(null);NATIVE_RETRY_COUNT=0;nativeError('');return;}
 if(check.status!=='not_found'){nativeSchedule();return;}
 }catch(e){if(e.message==='session_revoked'){nativeError(window.ApexDisplay.text(window.ApexDisplay.text("انتهت الجلسة.","Session expired."),"Session expired."));return;}nativeSchedule();return;}
 finally{NATIVE_CHECKING=false;}
 if(NATIVE_PENDING===body)await nativeSend(body);
}
async function nativeSend(b,rebased=false){if(NATIVE_BUSY||b!==NATIVE_PENDING)return;NATIVE_BUSY=true;nativeLock();let rebase=null;
 try{const d=await nativeApi('/api/futures-v2/operation',b);nativeApply(d);if(HISTORY_LOADED&&$('histPane')?.style.display!=='none')setTimeout(()=>loadFuturesHistory(true),0);nativeRemember(null);NATIVE_RETRY_COUNT=0;clearTimeout(NATIVE_RETRY_TIMER);nativeError('');document.querySelectorAll('.modal.show').forEach(m=>m.classList.remove('show'));}
 catch(e){console.warn('[futures-operation]',e.message);if(e.definitive){nativeRemember(null);NATIVE_RETRY_COUNT=0;if(e.message==='state_conflict'&&!rebased){try{nativeApply(await nativeApi('/api/futures-v2/state'));rebase={...b,key:nativeKey(),revision:NATIVE_STATE.revision};nativeRemember(rebase);}catch(_){nativeError(window.ApexDisplay.text(window.ApexDisplay.text("تعذّر تحديث الحساب حالياً.","Unable to update the account right now."),"Unable to update the account right now."));}}else nativeError(e.message==='market_unavailable'?window.ApexDisplay.text(window.ApexDisplay.text("السوق غير متاح مؤقتاً.","Market temporarily unavailable."),"Market temporarily unavailable."):nativeMessages[e.message]||window.ApexDisplay.text(window.ApexDisplay.text("لم تُنفّذ العملية.","Operation was not executed."),"Operation was not executed."));}else{nativeSchedule();}}
 finally{NATIVE_BUSY=false;nativeLock();}if(rebase)await nativeSend(rebase,true);
}
function nativeKey(){if(globalThis.crypto?.randomUUID)return crypto.randomUUID();if(!globalThis.crypto?.getRandomValues)throw Error('secure_random_unavailable');const a=crypto.getRandomValues(new Uint8Array(16));a[6]=(a[6]&15)|64;a[8]=(a[8]&63)|128;return [...a].map((v,i)=>([4,6,8,10].includes(i)?'-':'')+v.toString(16).padStart(2,'0')).join('');}
async function nativeWrite(b){if(NATIVE_BUSY||NATIVE_PENDING)return;NATIVE_BUSY=true;nativeLock();let body;
 try{if(!walletReady||!NATIVE_STATE)nativeApply(await nativeApi('/api/futures-v2/state'));if(!walletReady)throw Error('futures_storage_unavailable');NATIVE_RETRY_COUNT=0;body={...b,key:nativeKey(),revision:NATIVE_STATE.revision};nativeRemember(body);}
 catch(e){nativeError(nativeMessages[e.message]||window.ApexDisplay.text(window.ApexDisplay.text("تعذّر تحميل الحساب حالياً.","Unable to load the account right now."),"Unable to load the account right now."));}
 finally{NATIVE_BUSY=false;nativeLock();}if(body)await nativeSend(body);}

function updateSummary(){const m=Number($('marginInp').value)||0;$('notional').textContent=fmt(m*lev,2)+' USDT';const feeEl=$('estimatedOpenFee');if(feeEl)feeEl.textContent=fmt(m*lev*FEE_RATE,8)+' USDT';if($('liqPx')){$('liqPx').textContent=mark>0?'Long '+fmt(mark*(1-1/lev)/(1-0.0055),pdec(mark))+' / Short '+fmt(mark*(1+1/lev)/(1+0.0055),pdec(mark)):'--';}updateBalanceDisplay();}
function updateBalanceDisplay(){const fields={fbal:['walletBalance',2],availBal:['cash',8],lockBal:['lockedMargin',8],reservedBal:['reservedMargin',8],feeTotal:['fees',8],nativeSpotBal:['spot',8]};for(const [id,[key,d]]of Object.entries(fields)){const el=$(id);if(el)el.textContent=walletReady?nativeBalance(key,d)+(id==='feeTotal'||id==='nativeSpotBal'?' USDT':''):'--';}}
function setPct(p){if(!walletReady)return;const margin=NATIVE_STATE.cash*p/(1+lev*FEE_RATE);$('marginInp').value=(Math.floor(margin*1e8)/1e8).toFixed(8);updateSummary();}
function openPos(side){const margin=$('marginInp').value.trim();if(!/^\d{1,12}(\.\d{1,8})?$/.test(margin)||Number(margin)<=0)return nativeError(window.ApexDisplay.text(window.ApexDisplay.text("أدخل مبلغاً صالحاً حتى 8 منازل عشرية.","Enter a valid amount with up to 8 decimal places."),"Enter a valid amount with up to 8 decimal places."));nativeWrite({action:'open',sym:cur.s,side,lev,margin,type:orderType,...(orderType==='limit'?{limit:$('limitInp').value}:{})});}
function closePos(id){nativeWrite({action:'close',id,bps:10000});}
function partialClose(id,frac){nativeWrite({action:'close',id,bps:Math.round(frac*10000)});}
function closeAll(){if(positions.length)nativeWrite({action:'close_all'});}
function cancelOrder(id){nativeWrite({action:'cancel',id});}
function openModal(id){$(id)?.classList.add('show');}function closeModal(id){$(id)?.classList.remove('show');}
function openTpSlSheet(id){const p=positions.find(p=>p.id===id);if(!p)return;_actId=id;$('tpslInfo').textContent=p.sym+' · '+p.side+window.ApexDisplay.text(window.ApexDisplay.text(" · المارك "," · Mark price ")," · Mark price ")+fmt(p.mark,pdec(p.entry));$('tpInp').value=p.tp??'';$('slInp').value=p.sl??'';openModal('mTpsl');}
function confirmTpSl(){nativeWrite({action:'tpsl',id:_actId,tp:$('tpInp').value.trim()||null,sl:$('slInp').value.trim()||null});}function clearTpSl(){nativeWrite({action:'tpsl',id:_actId,tp:null,sl:null});}
function openLevSheet(id){const p=positions.find(p=>p.id===id);if(!p)return;_actId=id;setLevUI(p.lev);openModal('mLev');}
function setLevUI(v){_levVal=Math.max(1,Math.min(100,Math.round(Number(v))));$('levBig').textContent=_levVal+'x';$('levRange').value=_levVal;const p=positions.find(p=>p.id===_actId);$('levMax').textContent=window.ApexDisplay.text(window.ApexDisplay.text("الهامش المطلوب: ","Required margin: "),"Required margin: ")+fmt(p?p.notional/_levVal:0,8)+' USDT';}function stepLev(n){setLevUI(_levVal+n);}function onLevRange(v){setLevUI(v);}function confirmLev(){nativeWrite({action:'leverage',id:_actId,lev:_levVal});}
function openCloseSheet(id){if(!positions.some(p=>p.id===id))return;_actId=id;setClosePct(100);openModal('mClose');}
function setClosePct(v){_closePct=Math.max(1,Math.min(100,Math.round(Number(v))));$('closeBig').textContent=_closePct+'%';$('closeRange').value=_closePct;const p=positions.find(p=>p.id===_actId);$('closeInfo').textContent=p?p.sym+' · '+p.side:'';$('closeEst').textContent=p?window.ApexDisplay.text(window.ApexDisplay.text("كمية الإغلاق ","Close quantity "),"Close quantity ")+fmt(p.qty*_closePct/100,8)+window.ApexDisplay.text(window.ApexDisplay.text(" · PnL تقديري "," · Estimated PnL ")," · Estimated PnL ")+(p.pnl===null?'--':fmt(p.pnl*_closePct/100,8))+' USDT':'';}function stepClosePct(v){setClosePct(_closePct+v);}function onCloseRange(v){setClosePct(v);}function confirmClose(){nativeWrite({action:'close',id:_actId,bps:_closePct*100});}
function setOrderType(t){orderType=t;$('otMarket').classList.toggle('on',t==='market');$('otLimit').classList.toggle('on',t==='limit');$('limitFld').style.display=t==='limit'?'':'none';}
function switchPane(id,b){if(id==='histPane')loadFuturesHistory(true);document.querySelectorAll('.ppane').forEach(p=>p.style.display='none');$(id).style.display='';document.querySelectorAll('.ptabs .ptab,.ptabs .ptab-ic').forEach(p=>p.classList.remove('on'));b?.classList.add('on');}
function nativeCell(label,value){const c=nativeNode('div',undefined,'c');c.append(nativeNode('div',label,'k'),nativeNode('div',value,'val'));return c;}
async function renderPositions(){syncEntryLines();const box=$('posList');if(!box)return;box.replaceChildren();$('posCount').textContent=positions.length;const summary=$('posSummary');summary?.replaceChildren();if(summary&&positions.length){const wrap=nativeNode('div',undefined,'possum');wrap.append(nativeNode('b',window.ApexDisplay.text(window.ApexDisplay.text("PnL غير المحقق ","Unrealized PnL "),"Unrealized PnL ")+(uPnL===null?'--':fmt(uPnL,8))+' USDT',uPnL===null?'':uPnL>=0?'up':'dn'),nativeButton(window.ApexDisplay.text(window.ApexDisplay.text("إغلاق الكل","Close all"),"Close all"),closeAll));summary.append(wrap);}if(!positions.length){box.append(nativeNode('div',walletReady?window.ApexDisplay.text(window.ApexDisplay.text("لا توجد صفقات مفتوحة","No open positions"),"No open positions"):window.ApexDisplay.text(window.ApexDisplay.text("جارٍ تحميل الحساب…","Loading account…"),"Loading account…"),'empty'));updateBalanceDisplay();return;}
 for(const p of positions){const card=nativeNode('div',undefined,'pos');const top=nativeNode('div',undefined,'top');top.append(nativeNode('b',p.sym+' · '+(p.side==='long'?'Long':'Short')+' · '+p.lev+'x'),nativeNode('b',(p.pnl===null?'--':fmt(p.pnl,8))+' USDT',p.pnl===null?'':p.pnl>=0?'up':'dn'));const grid=nativeNode('div',undefined,'grid');for(const [k,v] of [[window.ApexDisplay.text(window.ApexDisplay.text("الدخول","Entry price"),"Entry price"),fmt(p.entry,pdec(p.entry))],[window.ApexDisplay.text(window.ApexDisplay.text("السعر المرجعي","Reference price"),"Reference price"),p.mark===null?'--':fmt(p.mark,pdec(p.mark))],[window.ApexDisplay.text(window.ApexDisplay.text("التصفية التقديرية","Estimated liquidation"),"Estimated liquidation"),fmt(p.liq,pdec(p.entry))],[window.ApexDisplay.text(window.ApexDisplay.text("الهامش","Margin"),"Margin"),fmt(p.margin,8)],[window.ApexDisplay.text(window.ApexDisplay.text("الكمية","Quantity"),"Quantity"),fmt(p.qty,8)],[window.ApexDisplay.text(window.ApexDisplay.text("القيمة الاسمية","Notional"),"Notional"),fmt(p.notional,8)],[window.ApexDisplay.text(window.ApexDisplay.text("حد الربح","Take profit"),"Take profit"),p.tp===null?'--':fmt(p.tp,pdec(p.entry))],[window.ApexDisplay.text(window.ApexDisplay.text("حد الخسارة","Stop loss"),"Stop loss"),p.sl===null?'--':fmt(p.sl,pdec(p.entry))]])grid.append(nativeCell(k,v));const actions=nativeNode('div',undefined,'pactions');actions.append(nativeButton(window.ApexDisplay.text(window.ApexDisplay.text("الرافعة","Leverage"),"Leverage"),()=>openLevSheet(p.id)),nativeButton(window.ApexDisplay.text(window.ApexDisplay.text("ربح/خسارة","PnL"),"PnL"),()=>openTpSlSheet(p.id)),nativeButton(window.ApexDisplay.text(window.ApexDisplay.text("إغلاق","Close"),"Close"),()=>openCloseSheet(p.id)));card.append(top,grid,actions);box.append(card);}updateBalanceDisplay();nativeLock();}
function renderOrders(){const box=$('ordList');if(!box)return;box.replaceChildren();$('ordCount').textContent=pending.length;for(const o of pending){const card=nativeNode('div',undefined,'pos');card.append(nativeNode('b',o.sym+' · '+o.side+' · '+o.lev+'x'),nativeNode('p','Limit '+fmt(o.limit,pdec(o.limit))+window.ApexDisplay.text(window.ApexDisplay.text(" · المحجوز "," · Reserved ")," · Reserved ")+fmt(o.reserve,8)+' USDT'),nativeButton(window.ApexDisplay.text(window.ApexDisplay.text("إلغاء الأمر","Cancel order"),"Cancel order"),()=>cancelOrder(o.id)));box.append(card);}if(!pending.length)box.append(nativeNode('div',window.ApexDisplay.text(window.ApexDisplay.text("لا توجد أوامر معلقة","No open orders"),"No open orders"),'empty'));nativeLock();}
var HISTORY_PAGE=[],HISTORY_NEXT=null,HISTORY_LOADING=false,HISTORY_LOADED=false,HISTORY_REFRESH=false;
async function loadFuturesHistory(reset=false){if(HISTORY_LOADING){if(reset)HISTORY_REFRESH=true;return;}HISTORY_LOADING=true;try{const params=new URLSearchParams({limit:'50'});if(!reset&&HISTORY_NEXT){params.set('beforeAt',String(HISTORY_NEXT.beforeAt));params.set('beforeId',HISTORY_NEXT.beforeId);}const data=await nativeApi('/api/futures-v2/history?'+params);const list=reset?[]:HISTORY_PAGE;HISTORY_PAGE=[...new Map([...list,...(data.items||[])].map(h=>[h.id,h])).values()];HISTORY_NEXT=data.next||null;HISTORY_LOADED=true;}catch(e){nativeError(window.ApexDisplay.text(window.ApexDisplay.text("تعذّر تحميل السجل حالياً.","Unable to load history right now."),"Unable to load history right now."));}finally{HISTORY_LOADING=false;renderHistory();if(HISTORY_REFRESH){HISTORY_REFRESH=false;loadFuturesHistory(true);}}}
function renderHistory(){const box=$('histList');if(!box)return;box.replaceChildren();const labels={open:window.ApexDisplay.text(window.ApexDisplay.text("فتح صفقة","Open position"),"Open position"),close:window.ApexDisplay.text(window.ApexDisplay.text("إغلاق صفقة","Close position"),"Close position"),liquidation:window.ApexDisplay.text(window.ApexDisplay.text("تصفية","Liquidation"),"Liquidation"),take_profit:window.ApexDisplay.text(window.ApexDisplay.text("جني الربح","Take profit"),"Take profit"),stop_loss:window.ApexDisplay.text(window.ApexDisplay.text("وقف الخسارة","Stop loss"),"Stop loss"),leverage:window.ApexDisplay.text(window.ApexDisplay.text("تعديل الرافعة","Adjust leverage"),"Adjust leverage"),tpsl:window.ApexDisplay.text(window.ApexDisplay.text("تعديل حدود الربح والخسارة","Adjust TP/SL"),"Adjust TP/SL"),limit:window.ApexDisplay.text(window.ApexDisplay.text("إنشاء أمر Limit","Create limit order"),"Create limit order"),cancel:window.ApexDisplay.text(window.ApexDisplay.text("إلغاء أمر","Cancel order"),"Cancel order"),transfer:window.ApexDisplay.text(window.ApexDisplay.text("تحويل داخلي","Internal transfer"),"Internal transfer")};const rows=[...new Map([...history,...HISTORY_PAGE].map(h=>[h.id,h])).values()].sort((a,b)=>Number(b.t)-Number(a.t)||String(b.id).localeCompare(String(a.id)));for(const h of rows){const row=nativeNode('div',undefined,'hitem');const parts=[labels[h.type]||h.type,h.sym||'',h.side==='long'?window.ApexDisplay.text(window.ApexDisplay.text("شراء","Buy"),"Buy"):h.side==='short'?window.ApexDisplay.text(window.ApexDisplay.text("بيع","Sell"),"Sell"):'',new Date(h.t).toLocaleString(/^en/.test(document.documentElement.lang)?'en-US':'ar')].filter(Boolean);row.append(nativeNode('div',parts.join(' · ')));const details=[];if(h.price!==undefined)details.push(window.ApexDisplay.text(window.ApexDisplay.text("السعر ","Price "),"Price ")+fmt(h.price,pdec(h.price)));if(h.pnl!==undefined)details.push(window.ApexDisplay.text(window.ApexDisplay.text("ربح/خسارة ","PnL "),"PnL ")+fmt(h.pnl,8)+' USDT');if(h.fee!==undefined)details.push(window.ApexDisplay.text(window.ApexDisplay.text("الرسم ","Fee "),"Fee ")+fmt(h.fee,8)+' USDT');if(h.credit!==undefined)details.push((h.type==='transfer'?(h.direction==='to_futures'?window.ApexDisplay.text(window.ApexDisplay.text("إلى العقود ","To futures "),"To futures "):window.ApexDisplay.text(window.ApexDisplay.text("إلى الفوري ","To spot "),"To spot ")):window.ApexDisplay.text(window.ApexDisplay.text("المبلغ المعاد ","Returned amount "),"Returned amount "))+fmt(h.credit,8)+' USDT');if(h.lev!==undefined)details.push(window.ApexDisplay.text(window.ApexDisplay.text("الرافعة ","Leverage "),"Leverage ")+h.lev+'x');if(h.tp!==undefined)details.push(window.ApexDisplay.text(window.ApexDisplay.text("حد الربح ","Take profit "),"Take profit ")+(h.tp===null?'--':fmt(h.tp,pdec(h.tp))));if(h.sl!==undefined)details.push(window.ApexDisplay.text(window.ApexDisplay.text("حد الخسارة ","Stop loss "),"Stop loss ")+(h.sl===null?'--':fmt(h.sl,pdec(h.sl))));row.append(nativeNode('div',details.join(' · '),h.pnl===undefined?'':h.pnl>=0?'up':'dn'));box.append(row);}if(!rows.length)box.append(nativeNode('div',HISTORY_LOADING?window.ApexDisplay.text(window.ApexDisplay.text("جارٍ تحميل السجل…","Loading history…"),"Loading history…"):window.ApexDisplay.text(window.ApexDisplay.text("لا يوجد سجل بعد","No history yet"),"No history yet"),'empty'));if(HISTORY_NEXT){const more=nativeNode('button',HISTORY_LOADING?window.ApexDisplay.text(window.ApexDisplay.text("جارٍ التحميل…","Loading…"),"Loading…"):window.ApexDisplay.text(window.ApexDisplay.text("تحميل المزيد","Load more"),"Load more"),'pbtn-ic');more.type='button';more.disabled=HISTORY_LOADING;more.addEventListener('click',()=>loadFuturesHistory(false));box.append(more);}}
var XFERS=[];function renderXfers(){}
function nativeExpirePrices(){if(!NATIVE_STATE)return;let changed=false;for(const p of positions){const stale=!p.quoteAt||Date.now()-Number(p.quoteAt)>5000;if(stale&&!p.displayStale){p.displayStale=true;changed=true;}}if(changed)renderPositions();}
async function pullXfers(){return pullState();}
function nativeSetup(){try{const record=JSON.parse(sessionStorage.getItem('apex_futures_pending')||'null');if(record?.token===NATIVE_SESSION)NATIVE_PENDING=record.body;}catch(_){}if(NATIVE_PENDING?.action==='transfer'){try{sessionStorage.setItem('apex_wallet_pending_transfer',JSON.stringify({token:NATIVE_SESSION,body:NATIVE_PENDING}));}catch(_){return nativeError(window.ApexDisplay.text(window.ApexDisplay.text("التحويل السابق قيد المعالجة.","The previous transfer is being processed."),"The previous transfer is being processed."));}nativeRemember(null);nativeError(window.ApexDisplay.text(window.ApexDisplay.text("هناك تحويل سابق قيد المعالجة.","A previous transfer is still being processed."),"A previous transfer is still being processed."));}else if(NATIVE_PENDING)setTimeout(nativeResolve,0);nativeLock();window.addEventListener('storage',e=>{if(e.key==='skygo_session'||e.key==='apex_token'){walletReady=false;nativeLock();nativeError(window.ApexDisplay.text(window.ApexDisplay.text("الجلسة تغيّرت؛ أعد تحميل الصفحة.","Session changed. Reload the page."),"Session changed. Reload the page."));}});}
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
 if(!list.length)box.append(nativeNode('div',window.ApexDisplay.text(window.ApexDisplay.text("لا توجد نتائج","No results"),"No results"),'sres-empty'));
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
    MARKET_DISPLAY_ONLY=false;const hint=$('marketSourceNote');if(hint)hint.remove();var d=APX.ticker();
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
    const markValue=Number(d.markPrice);if($('markPx')&&Number.isFinite(markValue)&&markValue>0)$('markPx').textContent=fmt(markValue,pdec(markValue));
    const chg=parseFloat(d.priceChangePercent!=null?d.priceChangePercent:d.P)||0;
    const hi=parseFloat(d.highPrice!=null?d.highPrice:d.h);
    const lo=parseFloat(d.lowPrice!=null?d.lowPrice:d.l);
    const vol=parseFloat(d.quoteVolume!=null?d.quoteVolume:d.q);
    MARKET_DISPLAY_ONLY=d.executionPriceAvailable===false||d.marketSource==='spot_display_fallback';
    const hint=$('marketSourceNote');if(hint)hint.remove();
    mark=!MARKET_DISPLAY_ONLY&&Number.isFinite(markValue)&&markValue>0?markValue:0;const up=chg>=0,dd=pdec(last);
    pxCache[cur.s]=last;
    tickCandle(last);
    const el=$('lastPx');el.textContent=fmt(last,dd);el.className='px '+(up?'up':'dn');
    const c=$('chg24');c.textContent=(up?'+':'')+chg.toFixed(2)+'%';c.className='chg '+(up?'up':'dn');
    let H=(isFinite(hi)&&hi>0)?hi:dayHi,L=(isFinite(lo)&&lo>0)?lo:dayLo;
    $('hi24').textContent=H>0?fmt(H,dd):'--';$('lo24').textContent=L>0?fmt(L,dd):'--';
    $('vol24').textContent=vol>0?nativeVolume(vol):'--';
    updateSummary();renderPositions();
  }catch(e){if(tickerSymbol===cur.s){console.warn('[futures-ticker]',e.message||'unavailable');nativeExpirePrices();}}
}

/* ===== شارت TradingView (lightweight-charts) — بيانات حية من سيرفرك ===== */
let lwChart=null,candleSeries=null,lastCandle=null;
let dayHi=0,dayLo=0,pxCache={};
let ma7=null,ma25=null,ma99=null,volChart=null,volSeries=null;
const ENTRY_LINES=new Map();
function syncEntryLines(){if(!candleSeries)return;const active=new Set();for(const p of positions){if(p.sym!==cur.s||!(Number(p.entry)>0))continue;const id=String(p.id);active.add(id);const color=p.side==='long'?'#0ecb81':'#f6465d';const opts={price:Number(p.entry),color,lineWidth:2,lineStyle:0,axisLabelVisible:true,title:p.side==='long'?window.ApexDisplay.text(window.ApexDisplay.text("شراء","Buy"),"Buy"):window.ApexDisplay.text(window.ApexDisplay.text("بيع","Sell"),"Sell")};const old=ENTRY_LINES.get(id);if(old&&old.series===candleSeries)old.line.applyOptions(opts);else{if(old)try{old.series.removePriceLine(old.line);}catch(_){}ENTRY_LINES.set(id,{series:candleSeries,line:candleSeries.createPriceLine(opts)});}}for(const [id,v]of ENTRY_LINES){if(!active.has(id)){try{v.series.removePriceLine(v.line);}catch(_){}ENTRY_LINES.delete(id);}}}

function initChart(){
  for(const v of ENTRY_LINES.values())try{v.series.removePriceLine(v.line);}catch(_){}ENTRY_LINES.clear();if(lwChart)lwChart.remove();if(volChart)volChart.remove();
  const el=$('chart');el.replaceChildren();
  if(typeof LightweightCharts==='undefined'){$('chartLd').textContent=window.ApexDisplay.text(window.ApexDisplay.text("تعذّر تحميل مكتبة الرسم (/lib/lightweight-charts.js)","Unable to load the chart library."),"Unable to load the chart library.");return;}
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
  new ResizeObserver(()=>{if(lwChart&&el)lwChart.applyOptions({width:el.clientWidth||300,height:el.clientHeight||300});if(volChart&&vp)volChart.applyOptions({width:vp.clientWidth});}).observe(el);
  syncEntryLines();try{apxChartTheme();}catch(e){}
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
let CHART_PORTAL=null,CHART_PREV_OVERFLOW='';
function resizeNativeCharts(){const el=$('chart'),vp=$('volpane');if(lwChart&&el)lwChart.resize(el.clientWidth,el.clientHeight);if(volChart&&vp)volChart.resize(vp.clientWidth,vp.clientHeight||90);}
function toggleChartMax(btn){const w=btn?.closest('.chartwrap')||document.querySelector('.chartwrap.max');if(!w)return;const on=!w.classList.contains('max');
 if(on){CHART_PORTAL=document.createComment('chart-position');w.before(CHART_PORTAL);CHART_PREV_OVERFLOW=document.body.style.overflow;document.body.append(w);w.classList.add('max');document.body.style.overflow='hidden';}
 else{w.classList.remove('max');if(CHART_PORTAL?.parentNode){CHART_PORTAL.replaceWith(w);CHART_PORTAL=null;}document.body.style.overflow=CHART_PREV_OVERFLOW;}
 const control=w.querySelector('.chartmax');control?.setAttribute('aria-expanded',String(on));control?.setAttribute('aria-label',on?window.ApexDisplay.text(window.ApexDisplay.text("تصغير الشارت","Collapse chart"),"Collapse chart"):window.ApexDisplay.text(window.ApexDisplay.text("تكبير الشارت","Expand chart"),"Expand chart"));requestAnimationFrame(()=>{resizeNativeCharts();syncEntryLines();});}
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&document.querySelector('.chartwrap.max'))toggleChartMax();});
window.addEventListener('resize',resizeNativeCharts);
window.visualViewport?.addEventListener('resize',resizeNativeCharts);
window.toggleChartMax=toggleChartMax;
function sma(arr,p){const o=[];for(let i=0;i<arr.length;i++){if(i<p-1)continue;let s=0;for(let j=i-p+1;j<=i;j++)s+=arr[j].close;o.push({time:arr[i].time,value:s/p});}return o;}
async function loadKlines(){
  if(!candleSeries){setTimeout(loadKlines,600);return;}
  const request=++chartRequest,symbol=cur.s,interval=iv;
  var _apxPending=!!(window.APX&&APX.is(cur.s)&&typeof APX.klinesReady==='function'&&!APX.klinesReady(iv));
  try{
    let raw;
    if(window.APX&&APX.is(cur.s)){raw=APX.klines(interval,HISTORY_BARS);}
    else{const r=await fetch(API_BASE+'/api/futures-market/klines?symbol='+symbol+'&interval='+interval+'&limit='+HISTORY_BARS,{headers:{'Accept':'application/json'}});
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
    const precision=pdec(data[data.length-1].close);candleSeries.applyOptions({priceFormat:{type:'price',precision,minMove:Math.pow(10,-precision)}});
    for(const ma of [ma7,ma25,ma99])ma.applyOptions({priceFormat:{type:'price',precision,minMove:Math.pow(10,-precision)}});
    candleSeries.setData(data);syncEntryLines();lastCandle=data[data.length-1];
    ma7.setData(sma(data,7));ma25.setData(sma(data,25));ma99.setData(sma(data,99));
    window.lastKRaw=raw;
    if(volSeries)volSeries.setData(raw.map(k=>({time:Math.floor(k[0]/1000),value:+k[5],color:apxVol(+k[4]>=+k[1])})));
    /* ثبّت التكبير: اضبط العرض مرة واحدة فقط، وبعدها حافظ على تكبير المستخدم */
    if(chartFit){const count=Math.max(25,Math.min(100,Math.floor((($('chart').clientWidth||390)-65)/7)));lwChart.timeScale().setVisibleLogicalRange({from:data.length-count,to:data.length+2});chartFit=false;}
    else if(_savedRange){try{lwChart.timeScale().setVisibleLogicalRange(_savedRange);}catch(e){}}
    $('chartLd').style.display='none';
    /* أول فتح لـAPX: شموع السيرفر تصل غير متزامنة — أعد التحميل لحين وصولها */
    if(_apxPending){setTimeout(()=>{if(request===chartRequest&&symbol===cur.s&&interval===iv)loadKlines();},700);}
  }catch(e){if(request!==chartRequest||symbol!==cur.s||interval!==iv)return;$('chartLd').textContent=window.ApexDisplay.text(window.ApexDisplay.text("تعذّر جلب الشموع — جارٍ إعادة المحاولة","Unable to load candles. Retrying…"),"Unable to load candles. Retrying…");setTimeout(()=>{if(request===chartRequest&&symbol===cur.s&&interval===iv)loadKlines();},4000);}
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
    else{const r=await fetch(API_BASE+'/api/futures-market/klines?symbol='+cur.s+'&interval='+iv+'&limit=2',{headers:{'Accept':'application/json'}});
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

/* ===== التحديث الدوري ===== */
function refreshAll(){mark=0;dayHi=0;dayLo=0;for(const id of ['lastPx','markPx','hi24','lo24','vol24','chg24'])if($(id))$(id).textContent='--';loadTicker();loadKlines();loadDepth();}
function init(){
  $('levLbl').textContent=lev+'x';
  updateSummary();renderPositions();renderHistory();renderOrders();renderXfers();initChart();setupSearch();refreshAll();
  /* توفير باندويث: كان السعر كل 1.5ث والعمق كل 2.5ث — صار 6ث/6ث + توقّف عند الإخفاء */
  setInterval(function(){if(!document.hidden)loadTicker();},6000);
  setInterval(function(){if(!document.hidden)loadDepth();},6000);
  setInterval(function(){if(!document.hidden)loadKlines();},60000);
  setInterval(function(){if(!document.hidden)syncLastCandles();},15000);
}
nativeSetup();init();
/* تحديث فوري للعقود عند تغيّر سعر APX من لوحة الأدمن */
if(window.APX&&APX.onChange){APX.onChange(function(){try{if(APX.is(cur.s))refreshAll();}catch(e){}});}

/* Read-only account refresh */
if(FTOK){pullState();setInterval(()=>{if(!document.hidden)pullState();},1000);setInterval(nativeExpirePrices,1000);document.addEventListener('visibilitychange',()=>{if(!document.hidden)pullState();});}

window.addEventListener('online',()=>{NATIVE_RETRY_COUNT=0;nativeResolve();});document.addEventListener('visibilitychange',()=>{if(!document.hidden&&NATIVE_PENDING){NATIVE_RETRY_COUNT=0;nativeResolve();}});
