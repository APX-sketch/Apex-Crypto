
const API_BASE='';const MARKETS_PATH='/api/markets';
const $=id=>document.getElementById(id);
const fmt=(n,d=2)=>{n=+n;if(!isFinite(n))return'0';return n.toLocaleString('en-US',{minimumFractionDigits:d,maximumFractionDigits:d});};
function pdec(p){p=Math.abs(+p);if(!isFinite(p)||p===0)return 2;if(p>=1)return 2;if(p>=0.1)return 4;if(p>=0.01)return 5;if(p>=0.001)return 6;if(p>=0.0001)return 7;return 8;}
function icoUrl(b){return 'https://cdn.jsdelivr.net/gh/atomiclabs/cryptocurrency-icons@1a63530be6e374711a8554f31b17e4cb92c25fa5/128/color/'+String(b).toLowerCase()+'.png';}
function esc(s){return String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
const QUOTES=['USDT','USDC','FDUSD','BUSD','TUSD','BTC','ETH','BNB'];
function splitSym(sym){for(const q of QUOTES){if(sym.endsWith(q)&&sym.length>q.length)return{base:sym.slice(0,-q.length),quote:q};}return{base:sym,quote:'USDT'};}
function toast(m){const t=$('toast');t.textContent=m;t.classList.add('show');clearTimeout(t._t);t._t=setTimeout(()=>t.classList.remove('show'),3200);}
function T(k){return (window.APEX_I18N&&APEX_I18N.t)?APEX_I18N.t(k):k;}
/* ===== الهوية والتخزين لكل مستخدم ===== */
const SESS=JSON.parse(localStorage.getItem('skygo_session')||'{}');
function _uid(e){var h=0;e=(e||'').toLowerCase();for(var i=0;i<e.length;i++){h=(h*31+e.charCodeAt(i))>>>0;}return(100000000+(h%900000000));}
const UID=_uid(SESS.email);
const WKEY='skygo_wallet_'+UID,FAVKEY='apex_favs_'+UID,ALKEY='apex_alerts_'+UID;
function loadWallet(){try{return JSON.parse(localStorage.getItem(WKEY)||'{}')||{};}catch(e){return{};}}
function loadFavs(){try{return JSON.parse(localStorage.getItem(FAVKEY)||'[]');}catch(e){return[];}}
function loadAlerts(){try{return JSON.parse(localStorage.getItem(ALKEY)||'{}')||{};}catch(e){return{};}}
let wallet=loadWallet(),FAVS=loadFavs(),ALERTS=loadAlerts();
function saveFavs(){localStorage.setItem(FAVKEY,JSON.stringify(FAVS));}
function saveAlerts(){localStorage.setItem(ALKEY,JSON.stringify(ALERTS));}
let PRICES={};const pxPrev={};let HIDE=localStorage.getItem('apex_hidebal')==='1';
const STAR='<svg viewBox="0 0 24 24"><path d="M12 3l2.9 6 6.1.9-4.5 4.4 1.1 6.3L12 18.6 6.4 20.6l1.1-6.3L3 9.9 9.1 9z"/></svg>';
/* ===== أصوات + إشعارات المتصفح ===== */
function beep(){try{const a=new (window.AudioContext||window.webkitAudioContext)();const o=a.createOscillator(),g=a.createGain();o.connect(g);g.connect(a.destination);o.type='sine';o.frequency.value=880;g.gain.setValueAtTime(.001,a.currentTime);g.gain.exponentialRampToValueAtTime(.25,a.currentTime+.02);g.gain.exponentialRampToValueAtTime(.001,a.currentTime+.5);o.start();o.stop(a.currentTime+.5);}catch(e){}}
function askPerm(){if('Notification' in window){Notification.requestPermission().then(()=>{$('permbar').style.display=(Notification.permission==='default')?'flex':'none';});}}
function notify(title,body){if('Notification' in window&&Notification.permission==='granted'){try{new Notification(title,{body:body});}catch(e){}}toast(title+' — '+body);beep();}
function actMsg(k){toast(T(k)+' — '+(APEX_I18N.current()==='en'?'coming soon':APEX_I18N.current()==='ar'?'قريباً':'...'));}
function toggleEye(){HIDE=!HIDE;localStorage.setItem('apex_hidebal',HIDE?'1':'0');renderBalances();}
function pickTab(btn){document.querySelectorAll('.tabs button').forEach(b=>b.classList.remove('on'));btn.classList.add('on');
  const t=btn.dataset.tab;document.querySelectorAll('.pane').forEach(p=>p.classList.remove('on'));$('pane-'+t).classList.add('on');}
window.actMsg=actMsg;window.toggleEye=toggleEye;window.pickTab=pickTab;window.askPerm=askPerm;

;

function priceOf(coin){if(coin==='USDT'||coin==='USDC'||coin==='BUSD'||coin==='FDUSD')return 1;if(window.APX&&coin===APX.BASE)return APX.live();const p=PRICES[coin+'USDT'];return p?p.price:0;}
/* أيقونة العملة: شعار A الذهبي لـAPX */
/* أيقونة العملة: الحلّ المشترك الثابت — دائرة ملونة بالحرف وتحتها الصورة،
   فلا يوجد أي لحظة فراغ حتى لو فشل تحميل الصورة أو انقطع الإنترنت. */
function coinIcon(c,size){return (window.APX&&c===APX.BASE)?'<span class="apxlogo">A</span>':((window.APXICO)?APXICO.html(c,size||30):'<span style="width:30px;height:30px;border-radius:50%;display:flex;align-items:center;justify-content:center;background:#2a3441;color:#fff;font-weight:900">'+String(c||'?').slice(0,1)+'</span>');}
/* حقن عملة APX ضمن المحفظة (الرصيد محفوظ لكل حساب) + سعرها الحيّ */
function injectApx(){
  if(!window.APX)return;
  var c=APX.cfg();
  if(c.enabled!==false){var tk=APX.ticker();PRICES[APX.SYM]={price:APX.live(),pct:parseFloat(tk.priceChangePercent)||0};}
  var h=APX.hold();
  if(h>0)wallet[APX.BASE]=h; else if(wallet[APX.BASE]!=null)delete wallet[APX.BASE];
}
function mask(s){return HIDE?'∗∗∗∗∗∗':s;}
function renderBalances(){
  const hideSmall=$('hideSmall')&&$('hideSmall').checked;
  let rows=Object.keys(wallet).map(c=>({c:c,amt:+wallet[c]||0})).filter(r=>r.amt>0);
  rows.forEach(r=>{r.val=r.amt*priceOf(r.c);});
  if(hideSmall)rows=rows.filter(r=>r.val>=1);
  rows.sort((a,b)=>b.val-a.val);
  let total=0,pnlUsd=0;
  Object.keys(wallet).forEach(c=>{const amt=+wallet[c]||0;if(amt<=0)return;const v=amt*priceOf(c);total+=v;const pm=PRICES[c+'USDT'];const pct=pm?pm.pct:0;if(pct)pnlUsd+=v-(v/(1+pct/100));});
  const base=total-pnlUsd;const pnlPct=base>0?(pnlUsd/base*100):0;const up=pnlUsd>=0;
  $('heroBig').textContent=mask('$'+fmt(total,2));
  const hp=$('heroPnl');hp.className='pnl '+(up?'up':'dn');
  $('pnlVal').textContent=(up?'+':'')+fmt(pnlUsd,2)+' ('+(up?'+':'')+pnlPct.toFixed(2)+'%)';
  // إن وصلت أرقام «أرباح اليوم» الحقيقية من السيرفر فهي المرجع (تستثني الإيداع/السحب)
  if(window.TODAY_PNL&&typeof window.paintTodayPnl==='function')window.paintTodayPnl();
  const body=$('balList');
  if(!rows.length){
    if(body.dataset.sig!=='empty'){body.dataset.sig='empty';body.innerHTML='<div class="empty">'+T('wNoAssets')+'</div>';}
    return;
  }
  /* بناء مرة واحدة ثم تحديث الأرقام فقط — كان إعادة البناء كل ثانية
     تحذف أيقونة العملة فتُطلب من جديد وتختفي لحظياً (الوميض). */
  const sig=rows.map(r=>r.c).join(',');
  if(body.dataset.sig===sig && body.querySelector('.row[data-c]')){
    updateBalanceRows(body,rows);
    return;
  }
  body.dataset.sig=sig;
  body.innerHTML=rows.map(r=>{
    const pm=PRICES[r.c+'USDT'];const price=pm?pm.price:(r.c==='USDT'?1:null);const pct=pm?pm.pct:null;const u=pct>=0;
    const pxLine='$'+(price!=null?fmt(price,pdec(price)):'--')+(pct!=null?'<span class="pc '+(u?'up':'dn')+'">'+(u?'+':'')+pct.toFixed(2)+'%</span>':'');
    return '<div class="row" data-c="'+esc(r.c)+'">'+
     coinIcon(r.c)+
     '<div class="nm"><b>'+esc(r.c)+'</b><span class="px">'+pxLine+'</span></div>'+
     '<div class="rt"><div class="qty">'+mask(fmt(r.amt,r.c==='USDT'?2:6))+'</div><div class="val">≈ '+mask(fmt(r.val,2)+' USDT')+'</div></div>'+
    '</div>';
  }).join('');
}

/* تحديث أرقام صفوف المحفظة الموجودة (الأيقونة لا تُلمس) */
function updateBalanceRows(body,rows){
  for(let i=0;i<rows.length;i++){
    const r=rows[i];
    const el=body.querySelector('.row[data-c="'+r.c+'"]');
    if(!el)continue;
    const pm=PRICES[r.c+'USDT'], price=pm?pm.price:(r.c==='USDT'?1:null), pct=pm?pm.pct:null;
    const pxEl=el.querySelector('.px');
    if(pxEl){
      const html='$'+(price!=null?fmt(price,pdec(price)):'--')+(pct!=null?'<span class="pc '+((pct>=0)?'up':'dn')+'">'+((pct>=0)?'+':'')+pct.toFixed(2)+'%</span>':'');
      if(pxEl.innerHTML!==html)pxEl.innerHTML=html;
    }
    const qEl=el.querySelector('.qty');
    if(qEl){const t=mask(fmt(r.amt,r.c==='USDT'?2:6));if(qEl.textContent!==t)qEl.textContent=t;}
    const vEl=el.querySelector('.val');
    if(vEl){const t='≈ '+mask(fmt(r.val,2)+' USDT');if(vEl.textContent!==t)vEl.textContent=t;}
  }
}
function renderFavs(){
  const body=$('favList');
  if(!FAVS.length){
    if(body.dataset.sig!=='empty'){body.dataset.sig='empty';body.innerHTML='<div class="empty">'+T('wNoAssets')+' — ⭐ '+T('mFav')+'</div>';}
    return;
  }
  const _fsig=FAVS.join(',');
  if(body.dataset.sig===_fsig && body.querySelector('.favrow[data-sym]')){updateFavRows(body);return;}
  body.dataset.sig=_fsig;
  body.innerHTML=FAVS.map(sym=>{
    const sp=splitSym(sym);const pm=PRICES[sym];const price=pm?pm.price:null;const pct=pm?pm.pct:null;
    const prev=pxPrev[sym];let dir='eq';if(price!=null&&prev!=null){if(price>prev)dir='up';else if(price<prev)dir='dn';}if(price!=null)pxPrev[sym]=price;
    const up=pct>=0;const al=ALERTS[sym];let alertHtml;
    if(al&&al.triggered){alertHtml='<span class="alerttag done">✓ تحقق '+(al.dir==='up'?'≥':'≤')+' '+fmt(al.target,pdec(al.target))+'</span>'+'<button class="setbtn" onclick="rearm(\''+sym+'\')">إعادة تفعيل</button>'+'<button class="clrbtn" onclick="clearAlert(\''+sym+'\')">حذف</button>';}
    else if(al){alertHtml='<span class="alerttag">🔔 عند '+(al.dir==='up'?'≥':'≤')+' '+fmt(al.target,pdec(al.target))+' '+esc(sp.quote)+'</span>'+'<button class="clrbtn" onclick="clearAlert(\''+sym+'\')">إلغاء</button>';}
    else{alertHtml='<div class="seg"><button class="on" data-d="up" onclick="segPick(this)">≥</button><button data-d="down" onclick="segPick(this)">≤</button></div>'+'<input id="al_'+sym+'" type="number" step="any" inputmode="decimal" placeholder="السعر المستهدف">'+'<button class="setbtn" onclick="setAlert(\''+sym+'\')">تفعيل التنبيه</button>';}
    return '<div class="favrow" data-sym="'+sym+'">'+
      '<div class="favtop">'+
        '<span class="star" onclick="toggleFav(\''+sym+'\')">'+STAR+'</span>'+
        coinIcon(sp.base,30)+
        '<div class="nm" style="cursor:pointer" onclick="location.href=\'trading.html?symbol='+sym.toLowerCase()+'\'"><b>'+esc(sp.base)+'</b><span>'+esc(sp.base)+'/'+esc(sp.quote)+'</span></div>'+
        '<div class="rt"><div class="fpx '+dir+'">'+(price!=null?fmt(price,pdec(price)):'--')+'</div>'+(pct!=null?'<span class="tagpc '+(up?'up':'dn')+'">'+(up?'+':'')+pct.toFixed(2)+'%</span>':'')+'</div>'+
      '</div>'+
      '<div class="alertbox" data-sym="'+sym+'">'+alertHtml+'</div>'+
    '</div>';
  }).join('');
}
/* تحديث أرقام صفوف المفضلة فقط (الأيقونة والتنبيهات لا تُلمس) */
function updateFavRows(body){
  for(let i=0;i<FAVS.length;i++){
    const sym=FAVS[i];
    const el=body.querySelector('.favrow[data-sym="'+sym+'"]');
    if(!el)continue;
    const pm=PRICES[sym]; if(!pm)continue;
    const price=pm.price, pct=pm.pct;
    const pxEl=el.querySelector('.fpx');
    if(pxEl){
      const prev=pxPrev[sym];
      if(price!=null&&prev!==price){
        pxEl.textContent=price!=null?fmt(price,pdec(price)):'--';
        pxEl.classList.remove('up','dn','eq');
        if(prev!=null){void pxEl.offsetWidth;pxEl.classList.add(price>prev?'up':'dn');}
        pxPrev[sym]=price;
      }
    }
    const pcEl=el.querySelector('.tagpc');
    if(pcEl&&pct!=null){
      const up=pct>=0;
      const t=(up?'+':'')+pct.toFixed(2)+'%';
      if(pcEl.textContent!==t)pcEl.textContent=t;
      pcEl.classList.toggle('up',up);
      pcEl.classList.toggle('dn',!up);
    }
  }
}
function segPick(btn){const seg=btn.parentElement;[...seg.children].forEach(b=>b.classList.remove('on'));btn.classList.add('on');}
function setAlert(sym){const inp=$('al_'+sym);const v=parseFloat(inp.value);if(!isFinite(v)||v<=0){toast('أدخل سعراً صالحاً');return;}
  const box=inp.closest('.alertbox');const on=box.querySelector('.seg button.on');const dir=on?on.dataset.d:'up';
  ALERTS[sym]={target:v,dir:dir,triggered:false,createdAt:Date.now()};saveAlerts();renderFavs();
  const sp=splitSym(sym);toast('تم ضبط تنبيه '+sp.base+' عند '+(dir==='up'?'≥':'≤')+' '+fmt(v,pdec(v))+' '+sp.quote);
  if('Notification' in window&&Notification.permission==='default')askPerm();}
function clearAlert(sym){delete ALERTS[sym];saveAlerts();renderFavs();}
function rearm(sym){if(ALERTS[sym]){ALERTS[sym].triggered=false;delete ALERTS[sym].hitPrice;saveAlerts();renderFavs();}}
function toggleFav(sym){const i=FAVS.indexOf(sym);if(i>=0)FAVS.splice(i,1);saveFavs();renderFavs();}
window.segPick=segPick;window.setAlert=setAlert;window.clearAlert=clearAlert;window.rearm=rearm;window.toggleFav=toggleFav;
function checkAlerts(){
  Object.keys(ALERTS).forEach(sym=>{const al=ALERTS[sym];if(!al||al.triggered)return;const pm=PRICES[sym];if(!pm||pm.price==null)return;
    const hit=al.dir==='up'?(pm.price>=al.target):(pm.price<=al.target);
    if(hit){al.triggered=true;al.hitPrice=pm.price;saveAlerts();const sp=splitSym(sym);
      notify('🔔 تنبيه سعر '+sp.base,sp.base+'/'+sp.quote+' وصل إلى '+fmt(pm.price,pdec(pm.price))+' '+sp.quote);}
  });
}
async function poll(){try{const r=await fetch(API_BASE+MARKETS_PATH,{headers:{'Accept':'application/json'}});if(!r.ok)throw 0;const raw=await r.json();const arr=Array.isArray(raw)?raw:(Array.isArray(raw.data)?raw.data:Object.values(raw));
  const map={};arr.forEach(d=>{const sym=d.symbol||d.s;if(!sym)return;const last=d.lastPrice!=null?d.lastPrice:(d.c!=null?d.c:(d.price!=null?d.price:d.p));const pct=d.priceChangePercent!=null?d.priceChangePercent:(d.P!=null?d.P:0);map[sym]={price:parseFloat(last),pct:parseFloat(pct)||0};});PRICES=map;injectApx();
  checkAlerts();renderBalances();renderFavs();
}catch(e){}}
if('Notification' in window&&Notification.permission==='default')$('permbar').style.display='flex';
/* ===== الرصيد يُقرأ من السيرفر (المصدر الموثوق) =====
   شحن الإدارة والتحويلات تُحدّث الرصيد على السيرفر، وهذه الصفحة تسحبه دورياً
   وتعكسه محلياً، كما ترسل نبضة نشاط لإظهار حالة "نشط" أثناء التصفّح. */
var TOK=SESS.token||localStorage.getItem('apex_token')||'';
/* ===== حالة التجميد (مفروضة خادميّاً — هذه مجرد واجهة تعكسها) ===== */
var FROZEN=false, FREEZE_UNTIL=null;
function freezeMsg(){return FREEZE_UNTIL?('⛔ الرصيد مجمّد حتى '+fmtFreezeUntil(FREEZE_UNTIL)):'⛔ الرصيد مجمّد';}
function fmtFreezeUntil(ts){try{var d=new Date(Number(ts));if(isNaN(d.getTime()))return '';var p=function(n){return(n<10?'0':'')+n;};return d.getFullYear()+'-'+p(d.getMonth()+1)+'-'+p(d.getDate())+' '+p(d.getHours())+':'+p(d.getMinutes());}catch(e){return '';}}
function applyFrozen(fu){FROZEN=!!fu;FREEZE_UNTIL=(fu&&fu.freezeUntil)?fu.freezeUntil:null;renderFrozen();}
async function loadFrozen(){if(!TOK)return;try{var r=await fetch('/api/auth/me',{headers:{'Authorization':'Bearer '+TOK}});if(!r.ok)return;var d=await r.json();var u=d.user||{};applyFrozen(!!u.frozen);if(u.frozen){FREEZE_UNTIL=u.freezeUntil||null;renderFrozen();}}catch(e){}}
function renderFrozen(){
  var msg=freezeMsg();
  var a=$('ovFrozen'),b=$('heroFrozen');
  if(a){a.style.display=FROZEN?'block':'none';a.textContent=msg;}
  if(b){b.style.display=FROZEN?'block':'none';b.textContent=msg+' — لا يمكن تنفيذ عمليات الإيداع أو السحب أو التحويل أو التداول';}
  document.querySelectorAll('.acts .act').forEach(function(el){el.style.opacity=FROZEN?'0.45':'';el.style.pointerEvents=FROZEN?'none':'';});
}
function frozenGuard(msg){if(FROZEN){toast(msg||(freezeMsg()+' — لا يمكن تنفيذ العملية'));return true;}return false;}
function saveWallet(){try{localStorage.setItem(WKEY,JSON.stringify(wallet));}catch(e){}}
function mirrorBalances(b){if(!b)return;for(var k in wallet){wallet[k]=0;}for(var k2 in b){wallet[String(k2).toUpperCase()]=Number(b[k2])||0;}injectApx();saveWallet();renderBalances();}
async function pullWallet(){if(!TOK)return;try{var r=await fetch('/api/wallet/me',{headers:{'Authorization':'Bearer '+TOK}});if(!r.ok)return;var d=await r.json();mirrorBalances(d.balances||{});}catch(e){}}
function syncSeen(){if(!TOK)return;try{fetch('/api/wallet/sync',{method:'POST',headers:{'Content-Type':'application/json','Authorization':'Bearer '+TOK}}).then(function(r){return r.ok?r.json():null;}).then(function(d){if(d&&d.balances)mirrorBalances(d.balances);}).catch(function(){});}catch(e){}}
/* ===== إشعارات المحفظة (الإيداعات/السحوبات/التحويلات) ===== */
var NOTIFS=[], _notifLastAt=0, _notifFirst=true, NOTIF_FILTER='all';
function notifTime(ts){try{return new Date(ts).toLocaleString('en-GB',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'});}catch(e){return '';}}
function notifDay(ts){try{var d=new Date(ts);var now=new Date();var y=new Date(now);y.setDate(now.getDate()-1);
  if(d.toDateString()===now.toDateString())return 'اليوم';
  if(d.toDateString()===y.toDateString())return 'أمس';
  return d.toLocaleDateString('en-GB',{year:'numeric',month:'2-digit',day:'2-digit'});}catch(e){return '';}}
function notifFilter(f){NOTIF_FILTER=f;try{document.querySelectorAll('#notifSheet .recfilters button').forEach(function(b){b.classList.toggle('on',b.dataset.nf===f);});}catch(e){}renderNotif();}
window.notifFilter=notifFilter;
async function pullNotif(){
  if(!TOK)return;
  try{var r=await fetch('/api/notifications',{headers:{'Authorization':'Bearer '+TOK}});if(!r.ok)return;
    var d=await r.json();NOTIFS=d.notifications||[];var unread=d.unread||0;
    var b=document.getElementById('notifBadge');
    if(b){if(unread>0){b.textContent=unread>99?'99+':String(unread);b.style.display='flex';}else{b.style.display='none';}}
    /* تنبيه صوتي + toast عند وصول إشعار جديد (لا يعمل عند أول تحميل) */
    var newest=NOTIFS.length?Math.max.apply(null,NOTIFS.map(function(n){return +n.at||0;})):0;
    if(!_notifFirst && newest>_notifLastAt){
      var fresh=NOTIFS.filter(function(n){return (+n.at||0)>_notifLastAt;});
      if(fresh[0]){try{beep();}catch(e){}toast('🔔 '+(fresh[0].title||'إشعار جديد'));}
    }
    if(newest>_notifLastAt)_notifLastAt=newest;
    _notifFirst=false;
    if(document.getElementById('notifSheet').style.display==='flex')renderNotif();
  }catch(e){}
}
function renderNotif(){
  var el=document.getElementById('notifBody');if(!el)return;
  var arr=NOTIFS.slice().sort(function(a,b){return (+b.at||0)-(+a.at||0);});
  if(NOTIF_FILTER==='unread')arr=arr.filter(function(n){return !n.read;});
  else if(NOTIF_FILTER!=='all')arr=arr.filter(function(n){return (n.kind||'admin')===NOTIF_FILTER;});
  if(!arr.length){el.innerHTML='<div style="text-align:center;color:var(--muted);padding:40px 0">لا توجد إشعارات '+(NOTIF_FILTER==='all'?'بعد':'في هذا القسم')+'</div>';return;}
  var html='',lastDay='';
  arr.forEach(function(n){
    var day=notifDay(n.at);
    if(day!==lastDay){html+='<div style="color:var(--muted);font-size:11.5px;font-weight:800;margin:10px 4px 7px">'+day+'</div>';lastDay=day;}
    var unread=!n.read;
    var isMoney=(n.kind||'admin')==='money';
    var tagTxt=isMoney?'مالي':'نظام';
    html+='<div style="display:flex;gap:10px;background:'+(unread?'var(--panel2)':'var(--panel)')+';border:1px solid var(--border);border-radius:12px;padding:12px 13px;margin-bottom:9px">'+
      '<div style="width:34px;height:34px;flex:0 0 auto;border-radius:10px;background:'+(unread?'#f0b90b22':'var(--panel2)')+';display:flex;align-items:center;justify-content:center"><svg viewBox="0 0 24 24" style="width:17px;height:17px;stroke:'+(unread?'#f0b90b':'var(--muted)')+';fill:none;stroke-width:2"><path d="M18 8a6 6 0 10-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 01-3.4 0"/></svg></div>'+
      '<div style="flex:1;min-width:0"><div style="font-weight:800;font-size:13.5px;display:flex;align-items:center;gap:6px">'+esc(n.title||'إشعار')+(unread?'<span style="width:7px;height:7px;border-radius:50%;background:var(--red,#f6465d);display:inline-block"></span>':'')+'<span style="margin-inline-start:auto;font-size:10px;font-weight:800;color:'+(isMoney?'var(--gold2)':'var(--muted)')+';background:'+(isMoney?'rgba(224,166,21,.12)':'var(--panel2)')+';border-radius:6px;padding:2px 7px">'+tagTxt+'</span></div>'+
      '<div style="color:var(--muted);font-size:12.5px;margin-top:3px;line-height:1.6">'+esc(n.body||'')+'</div>'+
      '<div style="color:var(--muted);font-size:11px;margin-top:5px">'+notifTime(n.at)+'</div></div></div>';
  });
  el.innerHTML=html;
}
async function markAllNotif(){
  if(!TOK)return;
  var unreadIds=NOTIFS.filter(function(n){return !n.read;}).map(function(n){return n.id;});
  for(var i=0;i<unreadIds.length;i++){try{await fetch('/api/notifications/read',{method:'POST',headers:{'Content-Type':'application/json','Authorization':'Bearer '+TOK},body:JSON.stringify({id:unreadIds[i]})});}catch(e){}}
  NOTIFS.forEach(function(n){n.read=true;});
  var b=document.getElementById('notifBadge');if(b)b.style.display='none';
  renderNotif();
}
function openNotif(){var s=document.getElementById('notifSheet');if(!s)return;s.style.display='flex';renderNotif();pullNotif();}
function closeNotif(){var s=document.getElementById('notifSheet');if(s)s.style.display='none';}
/* للمستخدم المُسجّل: السيرفر هو المصدر الوحيد للرصيد، لذا لا نعرض أي رصيد مخزّن
   محلياً قديم (لتجنّب ظهوره ثم اختفائه)؛ ننتظر ردّ السيرفر. */
if(TOK){for(var _k in wallet)wallet[_k]=0;}
injectApx();renderBalances();renderFavs();poll();
/* ===== توفير باندويث (خطة Render المجانية) =====
   كانت الصفحة تطلب 12 مرة/دقيقة لكل زائر مفتوح.
   الآن 15 ثانية أثناء العرض، وتوقف تام عند إخفاء التبويب. */
var POLL_MS=15000,_pollTimer=null;
function _startPoll(){if(_pollTimer)return;_pollTimer=setInterval(function(){if(!document.hidden)poll();},POLL_MS);}
function _stopPoll(){if(_pollTimer){clearInterval(_pollTimer);_pollTimer=null;}}
document.addEventListener('visibilitychange',function(){
  if(document.hidden){_stopPoll();}else{_startPoll();try{poll();}catch(e){}}
});
window.addEventListener('pagehide',_stopPoll);
_startPoll();
/* تحديث APX لحظياً مع حركة الشارت + أي تغيير من الإدارة */
/* تحديث حيّ للسعر كل 3 ثوان (بدل ثانية) — renderBalances أصبحت تحدّث
   الأرقام فقط لا تبني الصفوف، فالأيقونات ثابتة ولا ترمش. */
/* APX محلي بالكامل (بلا شبكة) — تحديث العرض فقط عند حركته فعلياً */
if(window.APX){APX.onChange&&APX.onChange(function(){injectApx();renderBalances();});setInterval(function(){if(!document.hidden){injectApx();renderBalances();}},10000);}
/* مزامنة الحساب: أبطأ + تتوقف عند إخفاء التبويب (كانت 8ث/12ث دائماً) */
if(TOK){
  pullWallet();syncSeen();pullNotif();
  var _wt=[];
  function _startWt(){
    if(_wt.length)return;
    _wt.push(setInterval(function(){if(!document.hidden)pullWallet();},30000));
    _wt.push(setInterval(function(){if(!document.hidden)syncSeen();},60000));
    _wt.push(setInterval(function(){if(!document.hidden)pullNotif();},45000));
  }
  function _stopWt(){_wt.forEach(clearInterval);_wt=[];}
  document.addEventListener('visibilitychange',function(){
    if(document.hidden)_stopWt();else{_startWt();pullWallet();}
  });
  _startWt();
}

;

/* ===== محفظة العقود الآجلة (منفصلة عن الفوري) + التحويل الداخلي ===== */
var FUT={bal:{},dir:'spot2fut'};
/* هامش الصفقات المفتوحة + الربح/الخسارة غير المحقق (نفس مفتاح صفحة العقود)
   حتى لا يظهر رصيد العقود منقوصاً: المحجوز يُضاف للرصيد، والربح/الخسارة يتحرك. */
var FUT_NATIVE=null;
function futPosStats(){return {locked:FUT_NATIVE?Number(FUT_NATIVE.lockedMargin)||0:0,upnl:FUT_NATIVE?Number(FUT_NATIVE.unrealizedPnl)||0:0};}
function futEquityUSDT(){return FUT_NATIVE&&FUT_NATIVE.equity!==null?Number(FUT_NATIVE.equity)||0:0;}
function usdValue(cur,amt){amt=+amt||0;return amt*priceOf(cur);}
function switchAccView(v){
  document.querySelectorAll('.accnav button').forEach(function(b){b.classList.toggle('on',b.dataset.v===v);});
  document.querySelectorAll('.accview').forEach(function(el){el.classList.toggle('on',el.id==='view-'+v);});
  if(v==='overview')renderOverview();
  if(v==='futures')renderFutures();
  if(v==='funding')openXfer();
}
window.switchAccView=switchAccView;
/* ===== السحب بالإصبع بين تبويبات الحساب =====
   سحب لليمين ينتقل للتبويب التالي (نظرة عامة ← فورية ← العقود الآجلة ← التمويل)
   وسحب لليسار يرجع للتبويب السابق. الضغط على التابات يبقى شغّالاً كما هو. */
var ACC_ORDER=['overview','spot','futures','funding'];
function curAccView(){
  var b=document.querySelector('.accnav button.on');
  return (b&&b.dataset.v)||'overview';
}
function accStep(dir){
  var i=ACC_ORDER.indexOf(curAccView());if(i<0)i=0;
  var j=i+dir;if(j<0)j=0;if(j>ACC_ORDER.length-1)j=ACC_ORDER.length-1;
  if(j===i)return false;
  switchAccView(ACC_ORDER[j]);return true;
}
function swipeBlocked(t){
  try{
    if(!t||!t.closest)return true;
    if(t.closest('input,textarea,select,button,a,canvas,.recfilters,.recbody,.list,.recdetail.show,.recsheet.show'))return true;
    var ns=document.getElementById('notifSheet');
    if(ns&&ns.style.display&&ns.style.display!=='none')return true;
  }catch(e){return true;}
  return false;
}
(function(){
  var sx=0,sy=0,st=0,act=false,lock=false;
  document.addEventListener('touchstart',function(e){
    if(e.touches.length!==1){act=false;return;}
    var t=e.target;
    lock=swipeBlocked(t);
    if(lock){act=false;return;}
    act=true;sx=e.touches[0].clientX;sy=e.touches[0].clientY;st=Date.now();
  },{passive:true});
  document.addEventListener('touchend',function(e){
    if(!act)return;act=false;
    var t=e.changedTouches&&e.changedTouches[0];if(!t)return;
    var dx=t.clientX-sx,dy=t.clientY-sy;
    if(Date.now()-st>900)return;
    if(Math.abs(dx)<60)return;
    if(Math.abs(dy)>Math.abs(dx)*0.8)return;
    if(accStep(dx>0?1:-1)){try{navigator.vibrate&&navigator.vibrate(6);}catch(err){}}
  },{passive:true});
  document.addEventListener('touchcancel',function(){act=false;},{passive:true});
})();
async function fetchFutures(){if(!TOK)return;try{var r=await fetch('/api/futures-v2/state',{headers:{Authorization:'Bearer '+TOK},cache:'no-store'});if(!r.ok)return;var d=await r.json();if(d.ok!==true)return;FUT_NATIVE=d;FUT.bal={USDT:Number(d.cash)||0};renderOverview();renderFutures();if($('view-funding').classList.contains('on'))updateXferAvail();}catch(e){}}
function spotTotal(){var t=0;for(var c in wallet){var a=+wallet[c]||0;if(a>0)t+=usdValue(c,a);}return t;}
function futTotal(){var t=0;for(var c in FUT.bal){if(c==='USDT')continue;var a=+FUT.bal[c]||0;if(a>0)t+=usdValue(c,a);}var eq=futEquityUSDT();if(eq>0)t+=eq;return t;}
/* ألوان مخطط التوزيع + تاريخ القيمة للرسم المصغّر */
var DIST_COLORS=['#f0b90b','#2f80ed','#0ecb81','#f6465d','#9b59b6','#1abc9c','#e67e22','#8a94a3'];
var OV_HIST=[];
function combinedHoldings(){
  var m={};
  for(var c in wallet){var a=+wallet[c]||0;if(a>0)m[c]=(m[c]||0)+a;}
  for(var f in FUT.bal){if(f==='USDT')continue;var b=+FUT.bal[f]||0;if(b>0)m[f]=(m[f]||0)+b;}
  var _feq=futEquityUSDT();if(_feq>0)m['USDT']=(m['USDT']||0)+_feq;
  var rows=Object.keys(m).map(function(c){return{c:c,amt:m[c],val:usdValue(c,m[c])};});
  rows.sort(function(a,b){return b.val-a.val;});return rows;
}
function renderSpark(){
  var el=$('ovSpark');if(!el)return;var p=el.querySelector('path');if(!p)return;
  var h=OV_HIST.slice(-40);
  if(h.length<2){p.setAttribute('d','');return;}
  var mn=Math.min.apply(null,h),mx=Math.max.apply(null,h),rng=(mx-mn)||1;
  var W=92,H=40,pad=3;
  var d=h.map(function(v,i){var x=pad+i*(W-2*pad)/(h.length-1);var y=H-pad-((v-mn)/rng)*(H-2*pad);return (i?'L':'M')+x.toFixed(1)+' '+y.toFixed(1);}).join(' ');
  var up=h[h.length-1]>=h[0];
  p.setAttribute('d',d);p.setAttribute('stroke',up?'#0ecb81':'#f6465d');
}
function renderOverview(){
  if(typeof renderFrozen==='function')renderFrozen();
  var s=spotTotal(),f=futTotal(),total=s+f;
  if($('ovBig'))$('ovBig').innerHTML=mask('$'+fmt(total,2))+' <small>USDT</small>';
  if($('ovLoc'))$('ovLoc').textContent=mask('≈ '+fmt(total,2)+' USDT');
  if($('ovSpot'))$('ovSpot').textContent=mask('$'+fmt(s,2));
  if($('ovFut'))$('ovFut').textContent=mask('$'+fmt(f,2));
  // أرباح وخسائر اليوم: من تغيّر قيمة المحفظة فعلياً (سيرفر) مع استثناء
  // الإيداع/السحب. لو تعذّر الاتصال نرجع لحساب تغيّر 24 ساعة كتقدير مؤقت.
  var rows=combinedHoldings();
  if(window.TODAY_PNL&&typeof window.paintTodayPnl==='function'){window.paintTodayPnl();}
  else{
    var pnlUsd=0;
    rows.forEach(function(r){var pm=PRICES[r.c+'USDT'];var pct=pm?pm.pct:0;if(pct)pnlUsd+=r.val-(r.val/(1+pct/100));});
    var base=total-pnlUsd,pnlPct=base>0?(pnlUsd/base*100):0,up=pnlUsd>=0;
    var box=$('ovPnlBox');if(box)box.className='tl '+(up?'up':'dn');
    if($('ovPnlAmt'))$('ovPnlAmt').textContent=mask((up?'+':'')+fmt(pnlUsd,2)+' USDT');
    if($('ovPnlPct'))$('ovPnlPct').textContent=(up?'+':'')+pnlPct.toFixed(2)+'%';
  }
  // mini chart history (session rolling, builds up as the page runs)
  if(total>0||OV_HIST.length){OV_HIST.push(total);if(OV_HIST.length>60)OV_HIST.shift();}
  renderSpark();
  // distribution bar + legend (top assets by value)
  var bar=$('ovDist'),leg=$('ovLegend');
  if(bar&&leg){
    if(!rows.length||total<=0){bar.innerHTML='<span style="width:100%;background:var(--panel2)"></span>';leg.innerHTML='';}
    else{
      var top=rows.slice(0,7),others=rows.slice(7).reduce(function(a,r){return a+r.val;},0);
      var segs=top.map(function(r,i){return{c:r.c,val:r.val,col:DIST_COLORS[i%DIST_COLORS.length]};});
      if(others>0)segs.push({c:'أخرى',val:others,col:DIST_COLORS[7]});
      bar.innerHTML=segs.map(function(x){var w=(x.val/total*100);return '<span style="width:'+w.toFixed(2)+'%;background:'+x.col+'"></span>';}).join('');
      leg.innerHTML=segs.map(function(x){return '<span class="lg"><i style="background:'+x.col+'"></i>'+esc(x.c)+' '+(x.val/total*100).toFixed(1)+'%</span>';}).join('');
    }
  }
  // combined asset list — يُبنى مرة ثم تُحدَّث أرقامه فقط (بلا وميض أيقونات)
  var body=$('ovList');
  if(body){
    var _osig=rows.map(function(r){return r.c;}).join(',');
    if(!rows.length){
      if(body.dataset.sig!=='empty'){body.dataset.sig='empty';body.innerHTML='<div class="empty">لا توجد أصول بعد</div>';}
    }
    else if(body.dataset.sig===_osig && body.querySelector('.row[data-c]')){
      updateBalanceRows(body,rows);
    }
    else{body.dataset.sig=_osig;
    body.innerHTML=rows.map(function(r){
      var pm=PRICES[r.c+'USDT'];var price=pm?pm.price:(r.c==='USDT'?1:null);var pct=pm?pm.pct:null;var u=pct>=0;
      var pxLine='$'+(price!=null?fmt(price,pdec(price)):'--')+(pct!=null?'<span class="pc '+(u?'up':'dn')+'">'+(u?'+':'')+pct.toFixed(2)+'%</span>':'');
      return '<div class="row" data-c="'+esc(r.c)+'">'+coinIcon(r.c)+
       '<div class="nm"><b>'+esc(r.c)+'</b><span class="px">'+pxLine+'</span></div>'+
       '<div class="rt"><div class="qty">'+mask(fmt(r.amt,r.c==='USDT'?2:6))+'</div><div class="val">≈ '+mask(fmt(r.val,2)+' USDT')+'</div></div>'+'</div>';
    }).join('');}
  }
}
function renderFutures(){
  if($('futBig'))$('futBig').textContent=mask('$'+fmt(futTotal(),2));
  var _st=futPosStats();var _feq=futEquityUSDT();var _av=+FUT.bal.USDT||0;
  var brk=$('futBrk');
  if(brk){if(_st.locked>0||_st.upnl){var _up=_st.upnl>=0;
    brk.innerHTML='المتاح للتحويل: '+mask(fmt(_av,2)+' USDT')+' · المحجوز بالصفقات: '+mask(fmt(_st.locked,2)+' USDT')+' · غير محقق: <b style="color:'+(_up?'var(--green)':'var(--red)')+'">'+(_up?'+':'')+fmt(_st.upnl,2)+' USDT</b>';}
    else{brk.innerHTML='';}}
  var body=$('futList');if(!body)return;
  var _rfeq=futEquityUSDT();
  var rows=Object.keys(FUT.bal).map(function(c){return{c:c,amt:+FUT.bal[c]||0};}).filter(function(r){return r.c!=='USDT'&&r.amt>0;});
  if(_rfeq>1e-6)rows.unshift({c:'USDT',amt:_rfeq});
  rows.forEach(function(r){r.val=usdValue(r.c,r.amt);});rows.sort(function(a,b){return b.val-a.val;});
  if(!rows.length){body.innerHTML='<div class="empty">لا يوجد رصيد في محفظة العقود — حوّل من الفوري</div>';return;}
  body.innerHTML=rows.map(function(r){
    var pm=PRICES[r.c+'USDT'];var price=pm?pm.price:(r.c==='USDT'?1:null);var pct=pm?pm.pct:null;var u=pct>=0;
    var pxLine='$'+(price!=null?fmt(price,pdec(price)):'--')+(pct!=null?'<span class="pc '+(u?'up':'dn')+'">'+(u?'+':'')+pct.toFixed(2)+'%</span>':'');
    return '<div class="row">'+coinIcon(r.c)+
     '<div class="nm"><b>'+esc(r.c)+'</b><span class="px">'+pxLine+'</span></div>'+
     '<div class="rt"><div class="qty">'+mask(fmt(r.amt,r.c==='USDT'?2:6))+'</div><div class="val">≈ '+mask(fmt(r.val,2)+' USDT')+'</div></div>'+'</div>';
  }).join('');
}
/* ===== التحويل الداخلي ===== */
function srcBal(){return FUT.dir==='spot2fut'?wallet:FUT.bal;}
function openXfer(){
  $('xFromLbl').textContent=FUT.dir==='spot2fut'?'المحفظة الفورية':'العقود الآجلة';
  $('xToLbl').textContent=FUT.dir==='spot2fut'?'العقود الآجلة':'المحفظة الفورية';
  var src=srcBal();var curs=['USDT'];
  if(curs.indexOf('USDT')<0)curs.unshift('USDT');
  var sel=$('xCur');var prev=sel.value;sel.innerHTML=curs.map(function(c){return '<option value="'+esc(c)+'">'+esc(c)+'</option>';}).join('');
  if(prev&&curs.indexOf(prev)>=0)sel.value=prev;
  updateXferAvail();
}
function updateXferAvail(){var sel=$('xCur');var c=sel.value||'USDT';var a=+srcBal()[c]||0;$('xAvail').textContent='المتاح: '+fmt(a,c==='USDT'?2:8)+' '+esc(c);}
window.updateXferAvail=updateXferAvail;
function xferSwap(){FUT.dir=FUT.dir==='spot2fut'?'fut2spot':'spot2fut';$('xAmt').value='';openXfer();}
window.xferSwap=xferSwap;
function xferMax(){var c=$('xCur').value||'USDT';$('xAmt').value=(+srcBal()[c]||0);}
window.xferMax=xferMax;
var XFER_PENDING=null,XFER_BUSY=false,XFER_PREPARING=false;
try{var saved=JSON.parse(sessionStorage.getItem('apex_wallet_transfer_pending')||'null');if(saved&&saved.token===TOK)XFER_PENDING=saved.body;
 var oldTransfer=JSON.parse(sessionStorage.getItem('apex_futures_pending')||'null');if(!XFER_PENDING&&oldTransfer?.token===TOK&&oldTransfer.body?.action==='transfer'){XFER_PENDING=oldTransfer.body;sessionStorage.setItem('apex_wallet_transfer_pending',JSON.stringify({token:TOK,body:XFER_PENDING}));}}
catch(_){}
function rememberTransfer(body){XFER_PENDING=body;try{if(body)sessionStorage.setItem('apex_wallet_transfer_pending',JSON.stringify({token:TOK,body}));else{sessionStorage.removeItem('apex_wallet_transfer_pending');var previous=JSON.parse(sessionStorage.getItem('apex_futures_pending')||'null');if(previous?.token===TOK&&previous.body?.action==='transfer')sessionStorage.removeItem('apex_futures_pending');}}catch(_){}var b=$('walletTransferRetry');if(b)b.hidden=!body;}
async function doTransfer(){
 if(XFER_BUSY||XFER_PREPARING)return;if(frozenGuard())return;if(!TOK)return toast('يرجى تسجيل الدخول أولاً');
 if(XFER_PENDING)return toast('تحقق من الطلب السابق قبل إرسال تحويل جديد');
 if($('xCur').value!=='USDT')return toast('التحويل لمحفظة العقود يدعم USDT فقط');
 var amount=$('xAmt').value;if(!Number.isFinite(Number(amount))||Number(amount)<=0)return toast('أدخل مبلغاً صالحاً');
 XFER_PREPARING=true;try{await fetchFutures();if(!FUT_NATIVE)return toast('تعذّر قراءة الرصيد من السيرفر');
  var key=crypto.randomUUID();rememberTransfer({action:'transfer',direction:FUT.dir==='spot2fut'?'to_futures':'to_spot',amount,key,revision:FUT_NATIVE.revision});await sendWalletTransfer();
 }catch(e){toast('تعذّر تجهيز الطلب؛ لم يُرسل تحويل');}finally{XFER_PREPARING=false;}
}
async function sendWalletTransfer(){
 if(!XFER_PENDING||XFER_BUSY)return;if((JSON.parse(localStorage.getItem('skygo_session')||'{}').token||localStorage.getItem('apex_token')||'')!==TOK)return toast('الجلسة تغيّرت؛ أعد تحميل الصفحة');XFER_BUSY=true;$('xGo').disabled=true;
 try{var controller=new AbortController(),timer=setTimeout(()=>controller.abort(),18000);
  var r=await fetch('/api/futures-v2/operation',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+TOK},body:JSON.stringify(XFER_PENDING),signal:controller.signal});
  var d=await r.json();if(!r.ok||d.ok!==true){if(r.status>=400&&r.status<500){rememberTransfer(null);await fetchFutures();throw Error(d.error||'transfer_rejected');}throw Error('uncertain');}
  FUT_NATIVE=d;FUT.bal={USDT:Number(d.cash)||0};rememberTransfer(null);$('xAmt').value='';
  if(typeof pullWallet==='function')await pullWallet();await fetchFutures();renderOverview();renderFutures();openXfer();toast('تم تأكيد التحويل وحفظه على السيرفر');
 }catch(e){toast(XFER_PENDING?'نتيجة التحويل غير مؤكدة — اضغط تحقق من الطلب، ولا ترسل تحويل جديد':'التحويل لم يُنفّذ: '+e.message);}
 finally{clearTimeout(timer);XFER_BUSY=false;$('xGo').disabled=false;}
}
window.doTransfer=doTransfer;document.getElementById('walletTransferRetry').addEventListener('click',sendWalletTransfer);rememberTransfer(XFER_PENDING);
/* دمج إخفاء الرصيد مع العروض الجديدة */
var _origToggleEye=toggleEye;
window.toggleEye=toggleEye=function(){_origToggleEye();renderOverview();renderFutures();};
if(TOK){fetchFutures();setInterval(function(){if(!document.hidden)fetchFutures();},30000);}
if(TOK){loadFrozen();setInterval(function(){if(!document.hidden)loadFrozen();},45000);}
/* رسم الواجهة محلي 100% (بلا شبكة) — أبطأ قليلاً لتوفير المعالج */
setInterval(function(){if(document.hidden)return;renderOverview();if($('view-futures').classList.contains('on'))renderFutures();},15000);
try{var _av=new URLSearchParams(location.search).get('acc')||(location.hash||'').replace('#','');
  if(_av==='futures'||_av==='spot'||_av==='funding'||_av==='overview')switchAccView(_av);}catch(e){}
renderOverview();

;

/* ===== سجلات المعاملات: إيداع / سحب / تحويل =====
   تقرأ من السيرفر (عدّة مسارات محتملة) وتدمج مع سجل محلي للتحويلات الداخلية. */
var REC_FILTER='all',REC_DATA=[],REC_TIMER=null;
var LEDGER_KEY='apex_ledger_'+UID;
function loadLedger(){try{return JSON.parse(localStorage.getItem(LEDGER_KEY)||'[]')||[];}catch(e){return[];}}
function saveLedger(a){try{localStorage.setItem(LEDGER_KEY,JSON.stringify(a.slice(-200)));}catch(e){}}
function addLedger(rec){var a=loadLedger();rec.id=rec.id||('L'+Date.now()+Math.random().toString(36).slice(2,7));a.push(rec);saveLedger(a);}
window.addLedger=addLedger;
/* تصنيف الحركة إلى نوع واحد موحّد — يغطّي أسماء السيرفر الجديدة
   (deposit/withdraw/convert/transfer/trade/futures/fee/copy/admin/adjust)
   والأسماء القديمة (order_buy/transfer_out/admin_debit...). */
var TYPE_SHORT={wd:'withdraw',dep:'deposit',xf:'transfer',xfer:'transfer',conv:'convert',trade:'trade',fut:'futures',fee:'fee',copy:'copy',adm_c:'admin',adm_d:'admin',adj:'adjust',setbalances:'admin',applydeltas:'admin'};
function normType(t){t=String(t||'').toLowerCase().trim();
  if(TYPE_SHORT[t])return TYPE_SHORT[t];
  if(/futures|future|perp|contract|عقود/.test(t))return 'futures';
  if(/convert|swap|تحويل عملات/.test(t))return 'convert';
  if(/transfer|تحويل|xfer/.test(t))return 'transfer';
  if(/fee|commission|عمولة/.test(t))return 'fee';
  if(/copy|نسخ/.test(t))return 'copy';
  if(/admin|adjust|settle|correct|تصحيح|تسوية|إداري/.test(t))return 'admin';
  if(/withdraw|سحب|debit|payout/.test(t))return 'withdraw';
  if(/dep|إيداع|شحن|credit|recharge/.test(t))return 'deposit';
  if(/trade|order|spot|تداول|buy|sell/.test(t))return 'trade';
  return t||'other';}
/* المبلغ موقّع دائماً: ما خرج من المحفظة سالب، وما دخل موجب */
function recSign(type,amt){
  var a=Math.abs(Number(amt)||0);
  if(Number(amt)<0)return -a;
  var t=String(type||'').toLowerCase();
  if(/withdraw|debit|sell|loss|fee|_out$/.test(t))return -a;
  return a;
}
function openRecords(){$('recSheet').classList.add('show');loadRecords();startRecPoll();}
function closeRecords(){$('recSheet').classList.remove('show');stopRecPoll();}
window.openRecords=openRecords;window.closeRecords=closeRecords;
function startRecPoll(){stopRecPoll();REC_TIMER=setInterval(function(){if(!document.hidden&&$('recSheet').classList.contains('show'))loadRecords();},20000);}
function stopRecPoll(){if(REC_TIMER){clearInterval(REC_TIMER);REC_TIMER=null;}}
function recFilter(f){REC_FILTER=f;document.querySelectorAll('#recSheet .recfilters button').forEach(function(b){b.classList.toggle('on',b.dataset.f===f);});renderRecords();}
window.recFilter=recFilter;
/* /api/wallet/activity هو المصدر الكامل: يبني السجل من دفتر الأستاذ الدائم
   (كل حركة رصيد) ويدمجه مع سجل المعاملات الغنيّ. البقية احتياطية فقط. */
var REC_ENDPOINTS=['/api/wallet/activity','/api/wallet/transactions','/api/wallet/history','/api/wallet/ledger','/api/transactions','/api/history'];
async function fetchServerRecords(){
  if(!TOK)return [];
  for(var i=0;i<REC_ENDPOINTS.length;i++){
    try{var r=await fetch(REC_ENDPOINTS[i],{headers:{'Authorization':'Bearer '+TOK}});
      if(!r.ok)continue;var d=await r.json();
      var arr=Array.isArray(d)?d:(Array.isArray(d.activity)?d.activity:(Array.isArray(d.transactions)?d.transactions:(Array.isArray(d.records)?d.records:(Array.isArray(d.history)?d.history:(Array.isArray(d.data)?d.data:null)))));
      if(arr)return arr;
    }catch(e){}
  }
  return [];
}
function normRecord(x){
  var type=normType(x.type||x.kind||x.category||x.action);
  var cur=String(x.currency||x.coin||x.asset||x.symbol||'USDT').toUpperCase();
  var raw=Number(x.amount!=null?x.amount:(x.value!=null?x.value:x.qty))||0;
  var amt=recSign(type,raw);
  var ts=x.time||x.timestamp||x.createdAt||x.date||x.ts||Date.now();
  if(typeof ts==='string'&&/^\d+$/.test(ts))ts=+ts;
  var tnum=(typeof ts==='number')?(ts<1e12?ts*1000:ts):(Date.parse(ts)||Date.now());
  var status=String(x.status||x.state||'').toLowerCase();
  var note=x.note||x.memo||x.remark||((x.from&&x.to)?((x.from||'')+' ← '+(x.to||'')):'');
  var counterparty=x.counterparty||x.fromName||x.toName||x.from||x.to||'';
  var dir=x.direction||'';
  var txid=(x.txid||x.hash||x.txHash||x.reference||x.ref||'');
  if(/^\//.test(String(txid)))txid='';
  var addr=x.address||x.toAddress||x.to||x.depositAddress||'';
  return {id:String(x.id||x._id||('S'+tnum+'_'+amt)),type:type,cur:cur,amt:amt,ts:tnum,status:status,note:note,counterparty:counterparty,direction:dir,txid:txid,addr:addr,rawType:String(x.type||x.kind||x.category||x.action||'')};
}
async function loadRecords(){
  var body=$('recBody');if(body&&!body.querySelector('.recrow'))body.innerHTML='<div class="recempty">… جارِ التحميل</div>';
  var srv=await fetchServerRecords();
  var rows=srv.map(normRecord);
  /* سجل محلي للتحويلات الداخلية — لا نكرّره إذا وصل نفسها من السيرفر */
  var locals=loadLedger().map(normRecord).filter(function(l){
    return !rows.some(function(r){
      return r.type===l.type&&r.cur===l.cur&&Math.abs(Math.abs(r.amt)-Math.abs(l.amt))<1e-8&&Math.abs(r.ts-l.ts)<120000;
    });
  });
  var merged=rows.concat(locals);
  var seen={};merged=merged.filter(function(r){if(seen[r.id])return false;seen[r.id]=1;return true;});
  merged.sort(function(a,b){return b.ts-a.ts;});
  REC_DATA=merged;renderRecords();
}
window.loadRecords=loadRecords;
var REC_META={
  deposit:{label:'إيداع',svg:'<path d="M12 3v13M7 11l5 5 5-5M5 21h14"/>'},
  withdraw:{label:'سحب',svg:'<path d="M12 21V8M7 13l5-5 5 5M5 3h14"/>'},
  transfer:{label:'تحويل',svg:'<path d="M4 7h13l-3-3M20 17H7l3 3"/>'},
  convert:{label:'تحويل عملات',svg:'<path d="M4 7h13l-3-3M20 17H7l3 3"/>'},
  trade:{label:'تداول',svg:'<path d="M3 17l6-6 4 4 8-8M21 7v5h-5"/>'},
  futures:{label:'عقود آجلة',svg:'<path d="M3 3v18h18M8 14l3-3 3 3 4-5"/>'},
  fee:{label:'عمولة',svg:'<path d="M6 18L18 6M8.5 8.5h.01M15.5 15.5h.01"/>'},
  copy:{label:'نسخ التداول',svg:'<path d="M8 8h11v11H8zM5 16V5h11"/>'},
  admin:{label:'تعديل إداري',svg:'<path d="M12 3l8 4v6c0 5-4 7-8 8-4-1-8-3-8-8V7z"/>'},
  adjust:{label:'تسوية رصيد',svg:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'}
};
function recMeta(type){
  var m=REC_META[type]||REC_META.adjust;
  return {label:m.label,svg:m.svg};
}
/* الفلتر يجمع الأنواع المتقاربة في قسم واحد */
function recMatch(r){
  if(REC_FILTER==='all')return true;
  if(REC_FILTER==='transfer')return r.type==='transfer'||r.type==='convert';
  if(REC_FILTER==='admin')return r.type==='admin'||r.type==='adjust';
  if(REC_FILTER==='trade')return r.type==='trade'||r.type==='copy';
  return r.type===REC_FILTER;
}
function recCls(r){if(Math.abs(r.amt)<1e-12)return 'xf';return r.amt>0?'dep':'wd';}
function recAmtStr(r,dp){
  var neg=r.amt<0;
  return (neg?'-':'+')+fmt(Math.abs(r.amt),dp)+' '+esc(r.cur);
}
function fmtTime(ts){try{return new Date(ts).toLocaleString('en-GB',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'});}catch(e){return '';}}
function statusTxt(s){if(/done|success|complete|ok|approved|confirm/.test(s))return {t:'مكتمل',c:'ok'};if(/pend|wait|review|process/.test(s))return {t:'قيد المعالجة',c:'pend'};if(/reject|fail|cancel|decline/.test(s))return {t:'مرفوض',c:''};return {t:'',c:''};}
function renderRecords(){
  var body=$('recBody');if(!body)return;
  var rows=REC_DATA.filter(recMatch);
  if(!rows.length){body.innerHTML='<div class="recempty">لا توجد سجلات '+(REC_FILTER==='all'?'بعد':'في هذا القسم')+'</div>';return;}
  body.innerHTML=rows.map(function(r){
    var m=recMeta(r.type),st=statusTxt(r.status);
    var amtStr=recAmtStr(r,r.cur==='USDT'?2:6);
    return '<div class="recrow '+recCls(r)+'" onclick="showRecDetail(\''+esc(String(r.id).replace(/'/g,''))+'\')"><span class="ri"><svg viewBox="0 0 24 24" stroke="currentColor">'+m.svg+'</svg></span>'+
      '<div class="rt"><b>'+m.label+'</b><span>'+(r.note?esc(r.note)+' · ':'')+fmtTime(r.ts)+'</span></div>'+
      '<div class="rv"><div class="amt">'+mask(amtStr)+'</div>'+(st.t?'<div class="st '+st.c+'">'+st.t+'</div>':'')+'</div></div>';
  }).join('');
}
/* ===== تفاصيل العملية ===== */
function showRecDetail(id){
  var r=null;for(var i=0;i<REC_DATA.length;i++){if(String(REC_DATA[i].id).replace(/'/g,'')===id){r=REC_DATA[i];break;}}
  if(!r)return;var m=recMeta(r.type),st=statusTxt(r.status);
  var cls=r.amt>0?'pos':(r.amt<0?'neg':'');
  var amtStr=recAmtStr(r,r.cur==='USDT'?2:8);
  var rows=[['النوع',esc(m.label),''],['المبلغ',mask(amtStr),cls],['العملة',esc(r.cur),''],['الحالة',st.t||'—',st.c==='ok'?'pos':''],['التاريخ والوقت',fmtTime(r.ts),'']];
  if(r.counterparty)rows.push(['الطرف الآخر',esc(r.counterparty),'']);
  if(r.addr)rows.push(['العنوان',esc(r.addr),'']);
  if(r.note)rows.push(['ملاحظة',esc(r.note),'']);
  if(r.txid)rows.push(['رقم العملية',esc(r.txid),'']);
  rows.push(['المعرّف',esc(String(r.id)),'']);
  $('rdTitle').textContent='تفاصيل '+m.label;
  $('rdBody').innerHTML=rows.map(function(p){return '<div class="rdrow"><span class="k">'+p[0]+'</span><span class="v '+(p[2]||'')+'">'+p[1]+'</span></div>';}).join('');
  $('recDetail').classList.add('show');
}
function closeRecDetail(){$('recDetail').classList.remove('show');}
window.showRecDetail=showRecDetail;window.closeRecDetail=closeRecDetail;
/* ===== تصدير السجل (CSV) ===== */
function csvCell(v){
  v=String(v==null?'':v);
  /* حماية من حقن الصيغ: أي خلية تبدأ بـ = + - @ أو tab/CR تُفتح كصيغة في Excel
     (ملاحظة/اسم طرف آخر يكتبه مستخدم → ينفّذ أمراً على جهاز من يفتح الملف). */
  if(/^[=+\-@\t\r]/.test(v))v="'"+v;
  if(/[",\n]/.test(v))v='"'+v.replace(/"/g,'""')+'"';
  return v;
}
function exportRecords(){
  var rows=REC_DATA.filter(recMatch);
  if(!rows.length){toast('لا توجد سجلات للتصدير');return;}
  var head=['التاريخ','النوع','المبلغ','العملة','الحالة','الطرف الآخر','العنوان','ملاحظة','المعرّف'];
  var lines=[head.map(csvCell).join(',')];
  rows.forEach(function(r){var m=recMeta(r.type),st=statusTxt(r.status);
    lines.push([fmtTime(r.ts),m.label,(r.amt<0?'-':'+')+fmt(Math.abs(r.amt),r.cur==='USDT'?2:8),r.cur,st.t||'',r.counterparty||'',r.addr||'',r.note||'',r.id].map(csvCell).join(','));});
  var csv='\ufeff'+lines.join('\r\n');
  var blob=new Blob([csv],{type:'text/csv;charset=utf-8;'});
  var url=URL.createObjectURL(blob);var a=document.createElement('a');
  var d=new Date();var stamp=d.getFullYear()+('0'+(d.getMonth()+1)).slice(-2)+('0'+d.getDate()).slice(-2)+'-'+('0'+d.getHours()).slice(-2)+('0'+d.getMinutes()).slice(-2);
  a.href=url;a.download='apex-transactions-'+stamp+'.csv';document.body.appendChild(a);a.click();
  setTimeout(function(){document.body.removeChild(a);URL.revokeObjectURL(url);},100);
  toast('تم تصدير '+rows.length+' عملية');
}
window.exportRecords=exportRecords;

;

/* ===== أرباح وخسائر اليوم (اليوم الحقيقي) =====
   السيرفر يحسب: قيمة المحفظة الآن − قيمة بداية اليوم − صافي الإيداع/السحب.
   فيظهر الإيداع كإيداع (لا كربح) والسحب كسحب (لا كخسارة)، وهو المطلوب
   في بطاقة «أرباح وخسائر اليوم» أعلى المحفظة. */
window.TODAY_PNL=null;
window.paintTodayPnl=function(){
  var d=window.TODAY_PNL;if(!d)return;
  var pnl=Number(d.pnl)||0,pct=Number(d.pnlPct)||0,up=pnl>=0;
  var hp=document.getElementById('heroPnl');
  if(hp){hp.className='pnl '+(up?'up':'dn');}
  var pv=document.getElementById('pnlVal');
  if(pv)pv.textContent=(up?'+':'')+fmt(pnl,2)+' ('+(up?'+':'')+pct.toFixed(2)+'%)';
  var box=document.getElementById('ovPnlBox');
  if(box)box.className='tl '+(up?'up':'dn');
  var amt=document.getElementById('ovPnlAmt');
  if(amt)amt.textContent=mask((up?'+':'')+fmt(pnl,2)+' USDT');
  var pc=document.getElementById('ovPnlPct');
  if(pc)pc.textContent=(up?'+':'')+pct.toFixed(2)+'%';
  // ميني-شارت من لقطات اليوم الفعلية (إن توفّرت) بدل تقدير اللحظة
  try{
    if(Array.isArray(d.spark)&&d.spark.length>1){OV_HIST=d.spark.slice(-60);renderSpark();}
  }catch(e){}
  var t=document.getElementById('ovPnlBox');
  if(t){
    t.title='قيمة البداية: '+fmt(d.startValue,2)+' USDT · صافي التدفقات اليوم: '+(d.netFlow>=0?'+':'')+fmt(d.netFlow,2)+' USDT'+(d.baseline==='new'?' · يُحسب من الآن (أول فتح اليوم)':'');
  }
};
(window.refreshTodayPnl=function(){
  if(!TOK)return;
  fetch('/api/pnl/today',{headers:{'Accept':'application/json','Authorization':'Bearer '+TOK}})
    .then(function(r){return r.ok?r.json():null;})
    .then(function(d){
      if(!d||!d.ok)return;
      window.TODAY_PNL=d;
      window.paintTodayPnl();
    })
    .catch(function(){});
})();
setTimeout(function(){window.refreshTodayPnl();},600);
setInterval(function(){if(!document.hidden)window.refreshTodayPnl();},60000);

;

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
