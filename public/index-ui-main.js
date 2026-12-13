
const $=id=>document.getElementById(id);
const fmt=(n,d=2)=>Number(n).toLocaleString('en-US',{minimumFractionDigits:d,maximumFractionDigits:d});
function toast(m){const t=$('toast');t.textContent=m;t.className='toast show';setTimeout(()=>t.className='toast',2200);}

/* ================= إحصائيات السيولة اليومية ================= */
var CH_DAYS=7;
function toggleRange(){CH_DAYS=(CH_DAYS===7)?14:7;$('rangeBtn').textContent=CH_DAYS+' أيام';loadCharts();}
function moneyFmt(v){v=Number(v)||0;return '$'+v.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});}
function openStats(){openSheet('shStats');loadCharts();}
function _chUsd(cur,amt){
  var c=String(cur||'').toUpperCase();amt=Number(amt)||0;
  if(c==='USDT'||c==='USDC'||c==='BUSD'||c==='DAI'||c==='FDUSD'||c==='TUSD')return amt;
  var px=priceMap[c+'USDT'];return (px&&isFinite(px))?amt*px:0;
}
function _chKey(ts){var dt=new Date(ts);var m=('0'+(dt.getMonth()+1)).slice(-2),d=('0'+dt.getDate()).slice(-2);return dt.getFullYear()+'-'+m+'-'+d;}
async function loadCharts(){
  var box=$('chChart');if(!box)return;
  ApexLoading.begin(box,{replace:true});
  var rows=[];
  try{
    var r=await fetch('/api/wallet/transactions',{headers:{'Authorization':'Bearer '+(SUP_TOKEN||'')}});
    if(r.ok){var d=await r.json();rows=d.transactions||[];}
  }catch(e){}
  var DAY=86400000,days=CH_DAYS;
  var now=new Date();var startOfToday=new Date(now.getFullYear(),now.getMonth(),now.getDate()).getTime();
  var startMs=startOfToday-(days-1)*DAY;
  var order=[],map={};
  for(var i=0;i<days;i++){var k=_chKey(startMs+i*DAY);map[k]={date:k,inUsd:0,outUsd:0,deposits:0,withdrawals:0};order.push(k);}
  var totIn=0,totOut=0;
  rows.forEach(function(tx){
    var at=Number(tx.at)||0;if(at<startMs)return;
    var b=map[_chKey(at)];if(!b)return;
    var usd=_chUsd(tx.currency,tx.amount);
    if(tx.type==='transfer_out'){b.outUsd+=usd;b.withdrawals++;totOut+=usd;}
    else{b.inUsd+=usd;b.deposits++;totIn+=usd;}
  });
  var s=order.map(function(k){return map[k];});
  var today=s[s.length-1]||{inUsd:0,outUsd:0};
  $('chIn').textContent=moneyFmt(today.inUsd);
  $('chOut').textContent=moneyFmt(today.outUsd);
  var tnet=today.inUsd-today.outUsd;
  $('chNet').textContent=(tnet<0?'-':'')+moneyFmt(Math.abs(tnet));
  $('chNet').style.color=(tnet<0)?'var(--red)':'var(--green)';
  var pnet=totIn-totOut;
  $('chLiq').textContent=(pnet<0?'-':'')+moneyFmt(Math.abs(pnet));
  $('chLiq').style.color=(pnet<0)?'var(--red)':'var(--txt)';
  box.innerHTML=chBars(s);ApexLoading.end(box);
  $('chList').innerHTML=s.slice().reverse().map(function(b){
    var dd=b.date.slice(5);
    return '<div class="ch-row"><span class="d">'+dd+'</span><span class="vin">↑ '+moneyFmt(b.inUsd)+'</span><span class="vout">↓ '+moneyFmt(b.outUsd)+'</span><span class="sp"></span><span style="font-size:11px;color:var(--muted)">'+b.deposits+' / '+b.withdrawals+'</span></div>';
  }).join('');
}
function chBars(series){
  if(!series||!series.length)return '';
  var n=series.length,gap=n>10?6:10;
  var barW=n>10?22:30,pair=barW*2+6;
  var W=Math.max(n*(pair+gap)+20,300),H=170,pad=12,base=H-42;
  var max=1;series.forEach(function(b){max=Math.max(max,b.inUsd,b.outUsd);});
  var grid='';
  for(var g=0;g<=3;g++){var y=base-(base-pad)*(g/3);grid+='<line x1="8" y1="'+y.toFixed(1)+'" x2="'+(W-8)+'" y2="'+y.toFixed(1)+'" stroke="rgba(255,255,255,.06)"/>';}
  var bars='';
  series.forEach(function(b,i){
    var x=10+i*(pair+gap);
    var hi=(base-pad)*(b.inUsd/max), ho=(base-pad)*(b.outUsd/max);
    bars+='<rect x="'+x+'" y="'+(base-hi).toFixed(1)+'" width="'+barW+'" height="'+Math.max(hi,0).toFixed(1)+'" rx="3" fill="var(--green)"><title>إيداع '+b.date+' — '+moneyFmt(b.inUsd)+'</title></rect>';
    bars+='<rect x="'+(x+barW+6)+'" y="'+(base-ho).toFixed(1)+'" width="'+barW+'" height="'+Math.max(ho,0).toFixed(1)+'" rx="3" fill="var(--red)"><title>سحب '+b.date+' — '+moneyFmt(b.outUsd)+'</title></rect>';
    bars+='<text x="'+(x+barW+3)+'" y="'+(H-16)+'" fill="#8b95a3" font-size="10" text-anchor="middle">'+b.date.slice(5)+'</text>';
  });
  return '<svg width="'+W+'" height="'+H+'" viewBox="0 0 '+W+' '+H+'" role="img" aria-label="السيولة اليومية">'+grid+bars+'</svg>';
}

/* ================= تنبيه فوري عند إيداع جديد ================= */
var APX_SEEN_DEP=null, APX_AUDIO=null;
function apxDing(){
  if(localStorage.getItem('apex_set_notif')==='0')return;
  try{
    var AC=window.AudioContext||window.webkitAudioContext;if(!AC)return;
    APX_AUDIO=APX_AUDIO||new AC();
    var ctx=APX_AUDIO;if(ctx.state==='suspended'){try{ctx.resume();}catch(e){}}
    var now=ctx.currentTime;
    [880,1320].forEach(function(f,i){
      var o=ctx.createOscillator(),g=ctx.createGain();
      o.type='sine';o.frequency.value=f;
      var s=now+i*0.16;
      g.gain.setValueAtTime(0.0001,s);
      g.gain.exponentialRampToValueAtTime(0.28,s+0.02);
      g.gain.exponentialRampToValueAtTime(0.0001,s+0.30);
      o.connect(g);g.connect(ctx.destination);o.start(s);o.stop(s+0.34);
    });
  }catch(e){}
}
function showDepBanner(text){
  if(localStorage.getItem('apex_set_notif')==='0')return;
  var b=$('mxBanner');if(!b)return;
  b.innerHTML='★ '+escH(text)+' <span data-ui-action="dismiss-banner" style="margin-inline-start:10px;color:var(--gold1);font-weight:900;cursor:pointer">✕</span>';
  b.style.display='block';
  clearTimeout(b._t);b._t=setTimeout(function(){b.style.display='none';},7000);
}
async function watchDeposits(){
  if(!SUP_TOKEN)return;
  try{
    var r=await fetch('/api/wallet/me',{headers:{'Authorization':'Bearer '+SUP_TOKEN}});
    if(!r.ok)return;
    var d=await r.json();var deps=d.deposits||[];
    var latest=deps[0]?deps[0].id:null;
    if(APX_SEEN_DEP===null){APX_SEEN_DEP=localStorage.getItem('apex_seen_dep')||latest;}
    if(latest&&latest!==APX_SEEN_DEP){
      APX_SEEN_DEP=latest;localStorage.setItem('apex_seen_dep',latest);
      var dd=deps[0]||{};
      if(!document.hidden){apxDing();}
      var txt='إيداع جديد: '+(Number(dd.amount)||0).toLocaleString('en-US',{maximumFractionDigits:6})+' '+String(dd.currency||'').toUpperCase();
      if(dd.fromName)txt+=' — من '+dd.fromName;
      showDepBanner(txt);
      try{if(window.navigator&&navigator.vibrate)navigator.vibrate([90,60,90]);}catch(e){}
      try{if(localStorage.getItem('apex_set_notif')!=='0'&&'Notification' in window&&Notification.permission==='granted'){new Notification('Apex — إيداع جديد',{body:txt});}}catch(e){}
    } else if(latest){APX_SEEN_DEP=latest;localStorage.setItem('apex_seen_dep',latest);}
  }catch(e){}
}
/* كتم صوت التنبيه حتى تتفاعل الصفحة (متطلب المتصفحات لتحويل الصوت) */
document.addEventListener('visibilitychange',function(){if(!document.hidden){try{watchDeposits();}catch(e){}}});

/* ===== الجلسة والمستخدم ===== */
const sess=JSON.parse(localStorage.getItem('skygo_session')||'{}');
function makeUid(email){let h=0;email=(email||'').toLowerCase();for(let i=0;i<email.length;i++){h=(h*31+email.charCodeAt(i))>>>0;}return (100000000+(h%900000000));}
let UID=sess.uid;
if(!UID){UID=makeUid(sess.email);sess.uid=UID;localStorage.setItem('skygo_session',JSON.stringify(sess));}
const uname=sess.name||'مستخدم';
const initial=(uname.trim()[0]||'A').toUpperCase();
$('avatarBtn').textContent=initial;
$('dAv').textContent=initial;
$('dName').textContent=uname;
$('dUid').textContent=UID;

/* ===== وضع الزائر (المنصة تفتح بكل شيء ما عدا المحفظة) ===== */
/* استلام التوكن بعد الدخول عبر Google/Apple: يصل في #oauth_token ثم يُمحى من العنوان */
(function(){
  try{
    var h=String(location.hash||'');
    var m=h.match(/oauth_token=([^&]+)/);
    if(!m)return;
    var tk=decodeURIComponent(m[1]);
    fetch('/api/auth/me',{headers:{'Authorization':'Bearer '+tk}}).then(function(r){return r.json();}).then(function(d){
      var u=(d&&d.user)||{};
      var sess={id:u.id,uid:u.id,username:u.name,user:u.username||u.name,name:u.name,email:u.email,token:tk};
      localStorage.setItem('skygo_session',JSON.stringify(sess));
      localStorage.setItem('apex_user',JSON.stringify(sess));
      localStorage.setItem('apex_token',tk);
      localStorage.setItem('currentUser',JSON.stringify(sess));
      try{history.replaceState(null,'',location.pathname+'?guest=0');}catch(e){}
      location.replace('index.html');
    }).catch(function(){location.replace('login.html?oauth_error=failed');});
  }catch(e){}
})();
var GUEST_MODE=(function(){try{return document.documentElement.classList.contains('guest-mode')||(!sess||!sess.email);}catch(e){return false;}})();
function needLogin(next){
  var n=next||'index.html';
  location.href='login.html?next='+encodeURIComponent(n);
}
function guard(fn,next){
  if(GUEST_MODE){needLogin(next);return false;}
  try{return fn&&fn();}catch(e){}
}
window.guard=guard;window.needLogin=needLogin;
(function(){
  if(!GUEST_MODE)return;
  document.body.classList.add('guest-mode');
  var gb=$('guestBanner');if(gb)gb.style.display='flex';
  // كل إجراء مالي يوجّه الزائر لتسجيل الدخول (الشراء/البيع/الإيداع/السحب/التحويل)
  var acts=document.querySelectorAll('.acts a.act');
  Array.prototype.forEach.call(acts,function(a){
    a.addEventListener('click',function(ev){
      var href=a.getAttribute('href')||'';
      if(!href||href.indexOf('markets.html')===0)return;
      ev.preventDefault();needLogin(href||'index.html');
    },true);
  });
  // المحفظة من الشريط السفلي
  Array.prototype.forEach.call(document.querySelectorAll('a[href="wallet.html"]'),function(a){
    a.addEventListener('click',function(ev){ev.preventDefault();needLogin('wallet.html');},true);
  });
  // تبويب «المحفظة» في الأعلى
  Array.prototype.forEach.call(document.querySelectorAll('.segbar .seg'),function(b){
    if(/wallet/.test(b.getAttribute('onclick')||'')){b.setAttribute('onclick',"needLogin('wallet.html')");}
  });
  // إظهار شريط الزائر في الهيدر: «تسجيل / تسجيل دخول»
  var a=$('avatarBtn');if(a)a.textContent='؟';
  var dn=$('dName');if(dn)dn.textContent='زائر';
  var du=$('dUid');if(du)du.textContent='—';
})();
function _syncOvLock(){try{var open=document.querySelector('.drawer.show, .sheet.show');document.body.classList.toggle('ov-open',!!open);}catch(e){}}
function openDrawer(){
  if(typeof GUEST_MODE!=='undefined'&&GUEST_MODE){needLogin('index.html');return;}$('drawer').classList.add('show');$('scrim').classList.add('show');_syncOvLock();}
function closeDrawer(){$('drawer').classList.remove('show');$('scrim').classList.remove('show');_syncOvLock();}
/* «المزيد»: موقوف الآن — يعطي تنبيهاً لطيفاً فقط. عند التفعيل يذهب إلى data-href */
function moreSoon(){
  var t=document.getElementById('moreTile');
  if(t&&t.getAttribute('data-enabled')==='1'){var h=t.getAttribute('data-href');if(h)location.href=h;return false;}
  if(typeof toast==='function')toast('هذا القسم جاهز ونفعّله قريباً');
  return false;
}
window.moreSoon=moreSoon;
function copyUid(){navigator.clipboard&&navigator.clipboard.writeText(''+UID);toast('تم نسخ رقم المستخدم');}
function doLogout(){
  var _t=(function(){try{return (JSON.parse(localStorage.getItem('skygo_session')||'{}')||{}).token||localStorage.getItem('apex_token')||'';}catch(e){return localStorage.getItem('apex_token')||'';}})();
  // أبلغ الخادم ليُبطل الجلسة ويمسح كوكي apex_token (وإلا بقي حارس الصفحات يسمح بالدخول)
  try{fetch('/api/auth/logout',{method:'POST',headers:_t?{'Authorization':'Bearer '+_t}:{}}).catch(function(){});}catch(e){}
  try{document.cookie='apex_token=; Path=/; Max-Age=0; SameSite=Lax';}catch(e){}
  localStorage.removeItem('skygo_session');localStorage.removeItem('apex_token');localStorage.removeItem('apex_kyc_status');location.replace('login.html');
}
async function deleteAccount(){
  var inp=$('delPass'),btn=$('delBtn');
  var pass=(inp&&inp.value||'').trim();
  if(!pass){toast('أدخل كلمة المرور للتأكيد');if(inp)inp.focus();return;}
  var tok=(sess&&sess.token)||localStorage.getItem('apex_token')||'';
  if(!tok){toast('الرجاء تسجيل الدخول');return;}
  var _old=btn?btn.textContent:'';if(btn){btn.disabled=true;btn.textContent='جارٍ الحذف…';}
  try{
    var r=await fetch('/api/account/delete',{method:'POST',headers:{'Content-Type':'application/json','Authorization':'Bearer '+tok},body:JSON.stringify({password:pass})});
    var d={};try{d=await r.json();}catch(e){}
    if(r.ok&&d&&d.ok){
      try{localStorage.clear();}catch(e){}
      location.replace('login.html');
      return;
    }
    if(r.status===401||r.status===403){toast('كلمة المرور غير صحيحة');}
    else{toast((d&&d.error)||'تعذّر حذف الحساب، حاول مجدداً');}
  }catch(e){toast('تعذّر حذف الحساب، حاول مجدداً');}
  if(btn){btn.disabled=false;btn.textContent=_old;}
  if(inp)inp.value='';
}

/* ===== الملف الشخصي (شاشة كاملة) + الإعدادات ===== */
function openProfile(){
  if(typeof GUEST_MODE!=='undefined'&&GUEST_MODE){needLogin('index.html');return;}
  var a=$('pfAv');if(a)a.textContent=initial;
  var n=$('pfName');if(n)n.textContent=uname;
  var u=$('pfUid');if(u)u.textContent=UID;
  try{refreshProfileBadge();}catch(e){}
  openSheet('shProfile');
}
function inviteFriend(){
  var link=location.origin+'/login.html?ref='+UID;
  if(navigator.share){navigator.share({title:'Apex',text:'انضم إليّ على منصة Apex',url:link}).catch(function(){});}
  else if(navigator.clipboard){navigator.clipboard.writeText(link);toast('تم نسخ رابط الدعوة');}
  else toast('رابط الدعوة: '+link);
}
var SETVAL={
  currency:{key:'apex_set_currency',def:'USD',el:'valCurrency',opts:[['USD','USD — دولار أمريكي'],['EUR','EUR — يورو'],['SAR','SAR — ريال سعودي'],['AED','AED — درهم إماراتي'],['EGP','EGP — جنيه مصري'],['TRY','TRY — ليرة تركية'],['MXN','MXN — بيزو مكسيكي']]},
  paycur:{key:'apex_set_paycur',def:'USD',el:'valPaycur',opts:[['USD','USD — دولار أمريكي'],['EUR','EUR — يورو'],['SAR','SAR — ريال سعودي'],['AED','AED — درهم إماراتي'],['EGP','EGP — جنيه مصري'],['TRY','TRY — ليرة تركية']]},
  tab:{key:'apex_set_tab',def:'الرئيسية',el:'valTab',opts:[['الرئيسية','الرئيسية'],['الأسواق','الأسواق'],['التداول','التداول'],['العقود الآجلة','العقود الآجلة'],['المحفظة','المحفظة']]},
  home:{key:'apex_set_home',def:'قياسي',el:'valHome',opts:[['قياسي','قياسي'],['مبسّط','مبسّط'],['احترافي','احترافي']]},
  color:{key:'apex_set_color',def:'normal',el:'valColor',opts:[['normal','أخضر صعود / أحمر هبوط'],['reverse','أحمر صعود / أخضر هبوط']]},
  tz:{key:'apex_set_tz',def:'تلقائي',el:'valTz',opts:[['تلقائي','تلقائي'],['UTC','UTC (غرينتش)'],['UTC+3','UTC+3 (الرياض)'],['UTC+2','UTC+2 (القاهرة)'],['UTC+4','UTC+4 (دبي)'],['UTC+1','UTC+1 (وسط أوروبا)']]}
};
function _optLabel(name,val){var c=SETVAL[name];if(!c)return val;for(var i=0;i<c.opts.length;i++){if(c.opts[i][0]===val)return c.opts[i][1];}return val;}
function _setLabel(name){var c=SETVAL[name];if(!c)return;var el=$(c.el);if(!el)return;var v=localStorage.getItem(c.key);if(v==null)v=c.def;el.textContent=_optLabel(name,v);}
var _PICK_TITLE={currency:'العملة',paycur:'عملة الدفع',tab:'تبويب مخصص',home:'عرض الصفحة الرئيسية',color:'تفضيل اللون',tz:'المنطقة الزمنية'};
function _esc(s){return String(s).replace(/\\/g,'\\\\').replace(/'/g,"\\'");}
function openPick(name){
  if(name==='theme'){_renderThemePick();return _showPicker();}
  var c=SETVAL[name];if(!c)return;
  var cur=localStorage.getItem(c.key)||c.def;
  var html='<div class="pkh"><b>'+(_PICK_TITLE[name]||'اختيار')+'</b><span data-ui-action="closePick">×</span></div>';
  html+=c.opts.map(function(o){return '<div class="pko'+(o[0]===cur?' sel':'')+'" data-ui-action="pickSet" data-ui-name="'+name+'" data-ui-value="'+_esc(o[0])+'"><span>'+o[1]+'</span><span class="tk">✓</span></div>';}).join('');
  $('pickerPk').innerHTML=html;_showPicker();
}
function pickSet(name,val){var c=SETVAL[name];if(!c)return;localStorage.setItem(c.key,val);_setLabel(name);if(name==='currency')window.dispatchEvent(new Event('apex:display-currency'));
  if(name==='color'&&window.APEX_I18N&&APEX_I18N.setColorPref){APEX_I18N.setColorPref(val);}
  var lbl=val;try{var o=c.opts.filter(function(x){return x[0]===val;})[0];if(o)lbl=o[1];}catch(e){}
  closePick();toast('✓ '+(_PICK_TITLE[name]||'الإعداد')+': '+lbl);}
function _renderThemePick(){
  var cur=(window.APEX_I18N&&APEX_I18N.theme)?APEX_I18N.theme():(localStorage.getItem('apex_theme')||'dark');
  var opts=[['dark','داكن'],['light','فاتح']];
  var html='<div class="pkh"><b>التصميم</b><span data-ui-action="closePick">×</span></div>';
  html+=opts.map(function(o){return '<div class="pko'+(o[0]===cur?' sel':'')+'" data-ui-action="pickTheme" data-ui-value="'+o[0]+'"><span>'+o[1]+'</span><span class="tk">✓</span></div>';}).join('');
  $('pickerPk').innerHTML=html;
}
function pickTheme(mode){
  if(window.APEX_I18N&&APEX_I18N.setTheme)APEX_I18N.setTheme(mode);else{try{localStorage.setItem('apex_theme',mode);}catch(e){}document.documentElement.setAttribute('data-theme',mode);}
  var el=$('valTheme');if(el)el.textContent=mode==='light'?'فاتح':'داكن';
  closePick();toast('✓ التصميم: '+(mode==='light'?'فاتح':'داكن'));
}
function _showPicker(){$('pickerOv').classList.add('show');}
function openTools(){
  var tools=[['المتداول (Trade)','trading.html'],['العقود الآجلة (Futures)','futures.html'],['الساحة (Square)','square.html'],['المحفظة','wallet.html']];
  var html='<div class="pkh"><b>الأدوات</b><span data-ui-action="closePick">×</span></div>';
  html+=tools.map(function(o){return '<div class="pko" data-ui-action="navigate" data-ui-value="'+o[1]+'"><span>'+o[0]+'</span><span class="ar" style="margin-inline-start:auto;color:var(--muted)">‹</span></div>';}).join('');
  $('pickerPk').innerHTML=html;_showPicker();
}
function closePick(){$('pickerOv').classList.remove('show');}
function toggleSet(key,el){var on=!el.classList.contains('on');el.classList.toggle('on',on);localStorage.setItem('apex_set_'+key,on?'1':'0');var nm={notif:'الإشعارات',ai:'الذكاء الاصطناعي',bnb:'خصم الرسوم بـBNB'}[key]||'الإعداد';toast('✓ '+nm+' — '+(on?'مُفعّل':'موقوف'));}
function clearCache(){
  try{Object.keys(localStorage).forEach(function(k){if(k.indexOf('apex_mktcache')===0||k.indexOf('apex_cache')===0||k.indexOf('skygo_cache')===0||k.indexOf('mkt_')===0)localStorage.removeItem(k);});
    if('caches' in window){caches.keys().then(function(ks){ks.forEach(function(k){caches.delete(k);});});}}catch(e){}
  var el=$('valCache');if(el)el.textContent='0 ميغابايت';toast('تم مسح ذاكرة التخزين المؤقت');
}
function aboutApp(){toast('Apex · الإصدار 1.0 — منصة تداول العملات الرقمية');}
function checkUpdates(){toast('أنت تستخدم أحدث إصدار (v1.0)');}
function initSettings(){
  try{var _oc=localStorage.getItem('apex_set_color');if(_oc&&_oc!=='normal'&&_oc!=='reverse'){localStorage.setItem('apex_set_color',(_oc.indexOf('أحمر صعود')===0)?'reverse':'normal');}}catch(e){}
  ['currency','paycur','tab','home','color','tz'].forEach(_setLabel);
  if(localStorage.getItem('apex_set_notif')!=='0'){var n=$('swNotif');if(n)n.classList.add('on');}
  if(localStorage.getItem('apex_set_ai')==='1'){var a=$('swAi');if(a)a.classList.add('on');}
  if(localStorage.getItem('apex_set_bnb')==='1'){var b=$('swBnb');if(b)b.classList.add('on');}
  var th=(window.APEX_I18N&&APEX_I18N.theme)?APEX_I18N.theme():(localStorage.getItem('apex_theme')||'dark');
  var vt=$('valTheme');if(vt)vt.textContent=th==='light'?'فاتح':'داكن';
  try{var lg=localStorage.getItem('apex_lang')||'ar';var lm=(typeof LANGS!=='undefined')&&LANGS.find(function(l){return l.c===lg;});var vl=$('valLang');if(vl&&lm)vl.textContent=lm.n;}catch(e){}
  try{var mb=(JSON.stringify(localStorage).length/1024/1024);var vc=$('valCache');if(vc)vc.textContent=(mb<0.1?'<0.1':mb.toFixed(1))+' ميغابايت';}catch(e){}
}
try{initSettings();}catch(e){}

/* ===== الدعم الفني (محادثة مع الإدارة) ===== */
const SUP_TOKEN=sess.token||localStorage.getItem('apex_token')||'';
let supPoll=null;
function escH(s){return String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function supTime(ms){return new Date(ms).toLocaleString('ar',{hour:'2-digit',minute:'2-digit'});}
async function supFetch(){
  if(!SUP_TOKEN)return null;
  try{const r=await fetch('/api/support/messages',{headers:{'Authorization':'Bearer '+SUP_TOKEN}});if(!r.ok)return null;return (await r.json()).messages||[];}catch(e){return null;}
}
function renderSup(msgs){
  const body=$('supBody');
  if(!msgs||!msgs.length){body.innerHTML='<div class="welc">👋 أهلاً بك في الدعم الفني<br>اكتب رسالتك أو شكواك وسيتواصل معك فريقنا قريباً.</div>';return;}
  body.innerHTML=msgs.map(m=>'<div class="sbub '+(m.from==='user'?'me':'op')+'">'+escH(m.text)+'<span class="tm">'+supTime(m.at)+'</span></div>').join('');
  body.scrollTop=body.scrollHeight;
  const lastAdmin=[...msgs].reverse().find(x=>x.from==='admin');
  if(lastAdmin)localStorage.setItem('apex_sup_last',lastAdmin.at);
}
async function openSupport(){
  if(!SUP_TOKEN){toast('الرجاء تسجيل الدخول لاستخدام الدعم');return;}
  closeSheet&&closeSheet('shHelp');closeDrawer();
  $('supPanel').classList.add('show');$('supDot').classList.remove('on');var _st=$('supDotTop');if(_st)_st.classList.remove('on');
  ApexLoading.begin($('supBody'),{replace:true});
  renderSup(await supFetch());ApexLoading.end($('supBody'));
  if(supPoll)clearInterval(supPoll);
  supPoll=setInterval(async()=>{if(document.hidden)return;const m=await supFetch();if(m)renderSup(m);},20000);
}
function closeSupport(){$('supPanel').classList.remove('show');if(supPoll){clearInterval(supPoll);supPoll=null;}localStorage.setItem('apex_sup_seen',Date.now());}
async function sendSupport(){
  const inp=$('supInput'),text=inp.value.trim();if(!text||!SUP_TOKEN)return;inp.value='';
  try{await fetch('/api/support/messages',{method:'POST',headers:{'Content-Type':'application/json','Authorization':'Bearer '+SUP_TOKEN},body:JSON.stringify({text})});renderSup(await supFetch());}catch(e){toast('تعذّر الإرسال');inp.value=text;}
}
if($('supInput'))$('supInput').addEventListener('keydown',e=>{if(e.key==='Enter')sendSupport();});
async function supUnread(){const m=await supFetch();if(!m)return;const la=[...m].reverse().find(x=>x.from==='admin');const seen=+(localStorage.getItem('apex_sup_seen')||0);if(la&&la.at>seen&&!$('supPanel').classList.contains('show')){$('supDot').classList.add('on');var _st=$('supDotTop');if(_st)_st.classList.add('on');}}
if(SUP_TOKEN){supUnread();setInterval(function(){if(!document.hidden)supUnread();},60000);}

/* ===== مزامنة الرصيد الحي مع الإدارة ===== */
/* ===== الرصيد يُقرأ من السيرفر (المصدر الموثوق) ===== */
/* السيرفر يحفظ رصيد كل حساب على حدة؛ شحن الإدارة والتحويلات تُحدّث الرصيد هناك
   مباشرةً، والصفحة تعرض رصيد السيرفر فقط — لا خلط بين الحسابات على نفس المتصفح. */
function walletKey(){return 'skygo_wallet_'+(UID||makeUid(sess.email));}
/* ===== طلب مع إعادة محاولة تلقائية =====
   خطة Render المجانية تُنيم السيرفر بعد خمول، وأول طلب بعد النوم يفشل أو يتأخر
   (502/503/مهلة). لذلك نعيد المحاولة ٣ مرات بفاصل ثانيتين قبل اعتبار الاتصال فاشلاً. */
async function fetchRetry(url,opt,tries,gap){
  tries=tries||3;gap=(gap==null?2000:gap);
  for(let i=0;i<tries;i++){
    try{
      const r=await fetch(url,opt);
      if(r.ok)return r;
      /* ٤٠١/٤٠٣/٤٠٤: الرد نفسه جواب نهائي، لا فائدة من تكراره */
      if(r.status>=400&&r.status<500&&r.status!==408&&r.status!==429)return r;
    }catch(e){}
    if(i<tries-1)await new Promise(function(res){setTimeout(res,gap);});
  }
  return null;
}
/* الرصيد لا يُصفّر بسبب فشل الطلب: نُبقي آخر رقم مؤكَّد معروضاً ونوضّح الحالة. */
async function refreshWallet(manual){
  if(typeof GUEST_MODE!=='undefined'&&GUEST_MODE)return;
  if(!SUP_TOKEN)return;
  const prev=balState;
  balState='loading';
  clearTimeout(_balSlowT);
  if(prev!=='ok'||manual){paintBalState();}
  else{_balSlowT=setTimeout(function(){if(balState==='loading')paintBalState();},900);}
  const r=await fetchRetry('/api/wallet/me',{headers:{'Authorization':'Bearer '+SUP_TOKEN}},3,2000);
  let d=null;
  if(r&&r.ok){try{d=await r.json();}catch(e){d=null;}}
  if(!d||!d.balances||typeof d.balances!=='object'){
    balState='stale';paintBalState();renderBalance();return;
  }
  const bals=d.balances;
  for(const k in wallet){wallet[k]=0;}
  for(const k in bals){wallet[String(k).toUpperCase()]=Number(bals[k])||0;}
  try{localStorage.setItem(walletKey(),JSON.stringify(wallet));}catch(e){}
  walletKnown=true;balState='ok';
  if(prev!=='ok'||manual){paintBalState();}
  else{const _bs=$('balStat');if(_bs){_bs.className='balstat';_bs.innerHTML='';}}
  renderBalance();
}
/* ===== رصيد محفظة العقود الآجلة (لدمجه ضمن نظرة عامة) ===== */
async function refreshFutures(){if(typeof GUEST_MODE!=='undefined'&&GUEST_MODE)return;
  if(!SUP_TOKEN)return;
  /* نفس منطق الإعادة: عند الفشل نُبقي آخر رصيد عقود معروف بدل تصفيره */
  const r=await fetchRetry('/api/wallet/futures',{headers:{'Authorization':'Bearer '+SUP_TOKEN}},3,2000);
  let d=null;
  if(r&&r.ok){try{d=await r.json();}catch(e){d=null;}}
  if(!d||!d.balances||typeof d.balances!=='object')return;
  const b=d.balances;const m={};
  for(const k in b){m[String(k).toUpperCase()]=Number(b[k])||0;}
  futBal=m;renderBalance();
}
/* ===== شارة الإشعارات غير المقروءة ===== */
async function refreshNotifBadge(){
 if(window.ApexInbox){window.ApexInbox.load().catch(()=>{});return;}
}
/* مؤقتات الحساب: تُبطأ وتتوقف عند إخفاء التبويب (كانت 8ث/6ث دائماً) */
if(SUP_TOKEN){
  setTimeout(refreshWallet,0);setTimeout(refreshFutures,0);setTimeout(refreshNotifBadge,0);
  setTimeout(watchDeposits,1200);
  var _acct=[];
  function _startAcct(){
    if(_acct.length)return;
    _acct.push(setInterval(function(){if(!document.hidden)refreshWallet();},30000));
    _acct.push(setInterval(function(){if(!document.hidden)refreshFutures();},30000));
    _acct.push(setInterval(function(){if(!document.hidden)refreshNotifBadge();},45000));
    _acct.push(setInterval(function(){if(!document.hidden)watchDeposits();},20000));
  }
  function _stopAcct(){_acct.forEach(clearInterval);_acct=[];}
  document.addEventListener('visibilitychange',function(){
    if(document.hidden)_stopAcct();
    else{_startAcct();refreshWallet();refreshFutures();}
  });
  /* عودة الشبكة = نحدّث فوراً بدل انتظار المؤقت */
  window.addEventListener('online',function(){try{refreshWallet(1);refreshFutures();}catch(e){}});
  _startAcct();
}

/* ===== الرصيد والمحفظة ===== */
function loadWallet(){const k=walletKey();const w=localStorage.getItem(k);if(w){try{return JSON.parse(w);}catch(e){}}
  const init={USDT:0,ETH:0,BTC:0,BNB:0,SOL:0,XRP:0};localStorage.setItem(k,JSON.stringify(init));return init;}
const wallet=loadWallet();
let balHidden=false, priceMap={}, futBal={};
/* لا نصفّر الرصيد عند التحميل: التصفير كان سبب ظهور 0.00 وهمياً بينما السيرفر
   يستيقظ من السكون. نعرض آخر رصيد مؤكَّد، ونستبدله فقط بردّ 200 من السيرفر —
   ولا يظهر صفر إلا إذا أكّد السيرفر فعلاً أن الرصيد صفر. */
let walletKnown=false;
let balState=(SUP_TOKEN?'loading':'idle');
let _balSlowT=null, _balHideT=null;
try{walletKnown=Object.keys(wallet).some(function(k){return (+wallet[k]||0)>0;});}catch(e){}
function paintBalState(){
  const el=$('balStat');if(!el)return;
  if(!SUP_TOKEN||(typeof GUEST_MODE!=='undefined'&&GUEST_MODE)){el.className='balstat';el.innerHTML='';return;}
  clearTimeout(_balHideT);
  if(balState==='loading'){
    el.className='balstat show ld';
    el.innerHTML='<i class="d"></i><span id="balStatTx">جارٍ تحديث الرصيد…</span>';
    clearTimeout(_balSlowT);
    _balSlowT=setTimeout(function(){
      const tx=$('balStatTx');
      if(tx&&balState==='loading')tx.textContent='السيرفر يستيقظ من السكون… قد يأخذ نصف دقيقة';
    },2600);
  }else if(balState==='stale'){
    clearTimeout(_balSlowT);
    el.className='balstat show err';
    el.innerHTML='<i class="d"></i><span>تعذّر الاتصال — هذا آخر رصيد محفوظ</span><button type="button" data-ui-action="refreshWallet">تحديث</button>';
  }else{
    /* حالة النجاح: لا نُظهر أي شارة خضراء — تُخفى الشارة تماماً */
    clearTimeout(_balSlowT);clearTimeout(_balHideT);
    el.className='balstat';el.innerHTML='';
  }
}
setTimeout(function(){try{paintBalState();}catch(e){}},0);
/* نظرة عامة = الرصيد الفوري + رصيد العقود الآجلة (مثل تبويب "نظرة عامة" في المحفظة) */
/* رصيد العقود كحقوق ملكية: الحر + المحجوز بالصفقات + الربح/الخسارة غير المحقق
   (نفس منطق صفحة المحفظة) حتى لا يظهر الإجمالي منقوصاً عند فتح صفقة عقود. */
function futPosStats(){
  let locked=0,upnl=0;
  try{const ps=JSON.parse(localStorage.getItem('skygo_futures_pos')||'[]');
    if(Array.isArray(ps))ps.forEach(p=>{
      locked+=(+p.margin||0);
      const px=priceMap[p.sym]||(+p.entry||0);
      if(p.entry>0&&p.notional){const diff=(px-p.entry)/p.entry;upnl+=(p.side==='long'?1:-1)*diff*(+p.notional||0);}
    });
  }catch(e){}
  return {locked,upnl};
}
function futEquityUSDT(){const s=futPosStats();return (futBal.USDT||0)+s.locked+s.upnl;}
function renderBalance(){
  let total=wallet.USDT||0;
  for(const k in wallet){if(k==='USDT')continue;const p=priceMap[k+'USDT'];if(p)total+=(wallet[k]||0)*p;}
  total+=futEquityUSDT();
  for(const k in futBal){if(k==='USDT')continue;const p=priceMap[k+'USDT'];if(p)total+=(futBal[k]||0)*p;}
  if(window.APX){const ah=APX.hold();if(ah>0&&priceMap[APX.SYM])total+=ah*priceMap[APX.SYM];}
  /* لا رقم مؤكَّد بعد: نعرض شرطتين بدل 0.00 حتى لا يبدو الرصيد صفراً وهو ليس كذلك */
  const waiting=!!SUP_TOKEN&&!walletKnown&&balState!=='ok';
  $('balAmt').classList.toggle('apex-balance-skeleton',waiting);$('balAmt').classList.toggle('sk',waiting);$('balAmt').setAttribute('aria-busy',String(waiting));
  if(waiting){$('balAmt').textContent='--';$('balUsd').textContent='--';return;}
  if(balHidden){$('balAmt').textContent='••••••';$('balUsd').textContent='••••';}
  else{$('balAmt').textContent=fmt(total,2);$('balUsd').textContent=fmt(total,2);}
}
function toggleBal(){balHidden=!balHidden;renderBalance();}

/* ===== الأسواق الحية ===== */
/* يقرأ الأسعار من سيرفرك (وكيل Binance + كاش) تماماً مثل باقي الصفحات.
   مطابق لـ server.js عندك: GET /api/markets يعيد كل الأزواج بنفس شكل Binance ticker/24hr.
   API_BASE فارغ = نفس نطاق السيرفر (same-origin). */
const API_BASE='';
const MARKETS_PATH='/api/catalog/markets';
let HOME_MARKETS_READY=false,HOME_MARKETS_ERROR=false;
/* عملات جدول الأسواق (بنفس ترتيب Binance) */
/* عملات الأسواق مصنفة بفئات (رائج = أقوى/أشهر العملات، جديدة = المدرجة حديثاً) */
const FAMOUS=['APXUSDT','BTCUSDT','ETHUSDT','BNBUSDT','SOLUSDT','XRPUSDT','DOGEUSDT','ADAUSDT','TRXUSDT','TONUSDT','AVAXUSDT','LINKUSDT','DOTUSDT','MATICUSDT','LTCUSDT','BCHUSDT','SHIBUSDT','UNIUSDT','ATOMUSDT','ETCUSDT','NEARUSDT','APTUSDT','FILUSDT','ARBUSDT','OPUSDT'];
const NEW_LIST=['SUIUSDT','SEIUSDT','TIAUSDT','PEPEUSDT','WIFUSDT','JUPUSDT','PYTHUSDT','ENAUSDT','WLDUSDT','ORDIUSDT','STRKUSDT','ONDOUSDT','NOTUSDT','FETUSDT','RNDRUSDT'];
const mktMap={};
let activeCat='trending';
function pdec(p){return p>=1?2:p>=.01?4:p>=.0001?6:8;}
function icoUrl(b){return 'https://cdn.jsdelivr.net/gh/atomiclabs/cryptocurrency-icons@1a63530be6e374711a8554f31b17e4cb92c25fa5/128/color/'+String(b||'').toLowerCase()+'.png';}
/* ===== أيقونة العملة: دائرة ملوّنة بحرف + صورة فوقها =====
   الخلفية ثابتة (لون مشتق من الرمز) فلا تظهر دائرة رمادية فارغة،
   والصورة إن فشلت تُحذف نهائياً وتُحفظ بالذاكرة فلا تُطلب مرة أخرى. */
var ICO_BAD={};
var ICO_SRC=[icoUrl,function(b){return 'https://assets.coincap.io/assets/icons/'+String(b||'').toLowerCase()+'@2x.png';}];
function icoEl(base){const b=String(base||'').toUpperCase().replace(/[^A-Z0-9]/g,'').slice(0,20);return '<span class="axic"><img class="coin-real-image" data-home-logo="/api/coin-logo/'+encodeURIComponent(b)+'" alt="'+escH(b)+'" width="28" height="28" loading="lazy" decoding="async"></span>';}
function icoErr(img){
  var b=(img&&img.dataset)?img.dataset.sym:'';
  var step=parseInt((img&&img.dataset&&img.dataset.step)||'0',10)||0;
  if(step+1<ICO_SRC.length){img.dataset.step=String(step+1);img.src=ICO_SRC[step+1](b);return;}
  ICO_BAD[b]=1;
  try{if(img&&img.parentNode)img.parentNode.removeChild(img);}catch(e){try{if(img)img.style.display='none';}catch(_){}}
}
/* التقاط فشل صور القائمة (خطأ في التحميل) بدون خصائص onerror داخل الوسوم */
document.addEventListener('error',function(ev){
  var t=ev.target;
  if(t&&t.tagName==='IMG'&&t.classList&&t.classList.contains('cio'))icoErr(t);
},true);
function favArr(){try{var a=JSON.parse(localStorage.getItem('apex_favs_'+UID)||'[]');return Array.isArray(a)?a.filter(function(x){return typeof x==='string'&&x;}):[];}catch(e){return [];}}
function favSave(a){try{localStorage.setItem('apex_favs_'+UID,JSON.stringify(a));}catch(e){}}
/* مزامنة المفضّلة من السيرفر: تضاف من الجوال تظهر على الكمبيوتر والعكس.
   أول مرة: تُرفع مفضّلة هذا المتصفّح وتُدمج بلا تكرار، وبعدها السيرفر هو المرجع. */
function favApiCall(method,body){
  if(!SUP_TOKEN)return Promise.resolve(null);
  try{
    return fetch(API_BASE+'/api/favorites',{method:method,headers:{'Content-Type':'application/json','Accept':'application/json','Authorization':'Bearer '+SUP_TOKEN},body:body?JSON.stringify(body):undefined})
      .then(function(r){return r.ok?r.json():null;}).catch(function(){return null;});
  }catch(e){return Promise.resolve(null);}
}
async function syncFavs(){
  if(!SUP_TOKEN||(typeof GUEST_MODE!=='undefined'&&GUEST_MODE))return;
  var d=await favApiCall('GET');
  if(!d||!Array.isArray(d.favorites))return;
  var srv=d.favorites.map(function(x){return String(x).toUpperCase();});
  var local=favArr();
  var key='apex_favs_synced_'+UID;
  var migrated=false;try{migrated=localStorage.getItem(key)==='1';}catch(e){}
  if(!migrated){
    var uni=[],seen={};
    srv.concat(local).forEach(function(x){if(x&&!seen[x]){seen[x]=1;uni.push(x);}});
    favSave(uni);
    var up=await favApiCall('POST',{list:uni});
    if(up&&Array.isArray(up.favorites))favSave(up.favorites.map(function(x){return String(x).toUpperCase();}));
    try{localStorage.setItem(key,'1');}catch(e){}
    renderMarkets();
    return;
  }
  var same=srv.length===local.length&&srv.every(function(x,i){return x===local[i];});
  if(!same){favSave(srv);renderMarkets();}
}
function catSyms(cat){
  if(cat==='fav')return favArr();
  if(cat==='trending')return FAMOUS;
  if(cat==='new')return NEW_LIST;
  const uni=Array.from(new Set(FAMOUS.concat(NEW_LIST))).filter(s=>mktMap[s]);
  uni.sort((a,b)=>cat==='gain'?(parseFloat(mktMap[b].P)-parseFloat(mktMap[a].P)):(parseFloat(mktMap[a].P)-parseFloat(mktMap[b].P)));
  return uni.slice(0,15);
}
const pxPrev={};   /* آخر سعر لكل عملة (مرجع الحركة اللحظية) */
const HOME_NAMES={BTC:'Bitcoin',ETH:'Ethereum',BNB:'BNB',SOL:'Solana',XRP:'XRP',DOGE:'Dogecoin',ADA:'Cardano',TRX:'TRON',TON:'Toncoin',APX:'Apex Coin',SHIB:'Shiba Inu',PEPE:'Pepe',AVAX:'Avalanche',LINK:'Chainlink',DOT:'Polkadot',LTC:'Litecoin',BCH:'Bitcoin Cash'};
function homeCoinName(d,b){return d.name&&d.name!==b?d.name:(HOME_NAMES[b]||d.name||b);}
function homeMarketEnglish(){return /^en(?:-|$)/i.test(document.documentElement.lang||'');}
function homeMarketLabels(){
 const en=homeMarketEnglish(),labels={name:en?'Name ↕':'الاسم ↕',volume:en?'Volume ↕':'الحجم ↕',price:en?'Price':'السعر',change:en?'24h Change':'التغير 24س'};
 document.querySelectorAll('[data-home-label]').forEach(el=>{const v=labels[el.dataset.homeLabel];if(v&&el.textContent!==v)el.textContent=v;});
 const news=document.getElementById('supFab');if(news){news.title=en?'News':'الأخبار';news.setAttribute('aria-label',en?'News':'الأخبار');}
}
function homeVolume(v,q){const n=Number(v);return (homeMarketEnglish()?'Volume ':'حجم ')+(Number.isFinite(n)&&n>0?n.toLocaleString('en-US',{notation:'compact',maximumFractionDigits:2}):'—')+' '+q;}
function rowHtml(sym){
 const d=mktMap[sym];if(!d)return '';const b=d.base||sym.replace(/USDT$/,''),q=d.quote||'USDT',price=Number(d.c),chg=Number(d.P)||0,up=chg>=0;
 const logo='<span class="axic"><img class="coin-real-image" data-home-logo="/api/coin-logo/'+encodeURIComponent(b)+'" alt="'+escH(b)+'" width="28" height="28" loading="lazy" decoding="async"></span>';
 return '<tr data-sym="'+escH(sym)+'" data-ui-action="navigate" data-ui-value="trading.html?symbol='+encodeURIComponent(sym.toLowerCase())+'" tabindex="0" role="link" aria-label="تداول '+escH(b+'/'+q)+'" style="cursor:pointer">'+
 '<td><div class="coin">'+logo+'<div class="home-name"><b class="pair-title"><span class="pair-base">'+escH(b)+'</span><span class="pair-quote">/'+escH(q)+'</span></b><span class="home-coin-meta"><span class="coin-name" title="'+escH(homeCoinName(d,b))+'">'+escH(homeCoinName(d,b))+'</span><span class="home-volume">'+escH(homeVolume(d.v,q))+'</span></span></div></div></td>'+
 '<td style="text-align:end"><span class="px eq">'+ApexDisplay.price(price,d.precision)+'</span><small class="price-unit" title="قيمة تقريبية بعملة الإعدادات، لا تؤثر على التداول">'+escH(ApexDisplay.fiat(price,q))+'</small></td>'+
 '<td style="text-align:end"><span class="pc '+(up?'up':'dn')+'">'+(up?'+':'')+chg.toFixed(2)+'%</span></td></tr>';
}
/* ===== جدول الأسواق: يُبنى مرة واحدة ثم تُحدَّث الأرقام فقط =====
   السبب: body.innerHTML كانت تُعيد بناء كل الصفوف مع كل تحديث سعر (كل 6ث)
   فتُحذف الصور وتُطلب من جديد → تختفي وترجع. الآن الصف والصورة يبقيان
   في مكانهما، ونتغيّر النص الرقمي وحده. */
function renderMarkets(){
  const body=$('cmpBody'); if(!body)return;
  const syms=catSyms(activeCat).filter(s=>mktMap[s]);
  if(!syms.length){
    if(!HOME_MARKETS_READY&&!HOME_MARKETS_ERROR){ApexLoading.begin(body);return;}
    if(HOME_MARKETS_ERROR&&!HOME_MARKETS_READY){ApexLoading.failure(body,'تعذّر تحميل الأسواق. تحقق من الاتصال.',poll);return;}
    ApexLoading.end(body);
    const msg=activeCat==='fav'?'ما في عملات بالمفضلة بعد — ضيفها من صفحة الأسواق ★':'لا توجد عملات في هذا التبويب حالياً.';
    const key='empty|'+activeCat;
    if(body.dataset.sig!==key){
      body.dataset.sig=key;
      body.innerHTML='<tr><td colspan="3" style="padding:26px;text-align:center;color:var(--muted);font-size:13px">'+msg+'</td></tr>';
    }
    return;
  }
  ApexLoading.end(body);delete body.dataset.stale;
  const sig=activeCat+'|'+syms.join(',');
  if(body.dataset.sig===sig && body.querySelector('tr[data-sym]')){
    updateMarketRows(body,syms);
    homeSchedule();
    return;
  }
  body.dataset.sig=sig;
  body.innerHTML=syms.map(rowHtml).join('');
  homeObserve();
  /* نحافظ على آخر سعر معروف حتى لا يرجع اللون أبيض مع كل إعادة بناء */
  syms.forEach(function(s){var d=mktMap[s];if(d&&pxPrev[s]==null)pxPrev[s]=parseFloat(d.c);});
}

/* تحديث سعر/نسبة صفوف موجودة (بلا لمس الأيقونة إطلاقاً) */
function updateMarketRows(body,syms){
  for(let i=0;i<syms.length;i++){
    const sym=syms[i];
    const d=mktMap[sym]; if(!d)continue;
    const tr=body.querySelector('tr[data-sym="'+sym+'"]');
    if(!tr)continue;
    const price=parseFloat(d.c), chg=parseFloat(d.P), up=chg>=0;
    const pxEl=tr.querySelector('.px');
    if(pxEl){
      const txt=ApexDisplay.price(price,d.precision);
      const changed=(pxEl.textContent!==txt);
      if(changed)pxEl.textContent=txt;
      const prev=pxPrev[sym];
      const moved=(prev!=null&&price!==prev);
      const want=(prev==null||price===prev)?'eq':(price>prev?'up':'dn');
      if(!pxEl.classList.contains(want)||(moved&&want!=='eq')){
        pxEl.classList.remove('up','dn','eq');
        void pxEl.offsetWidth;
        pxEl.classList.add(want);
      }
      pxPrev[sym]=price;
    }
    const b=d.base||sym.replace(/USDT$/,''),q=d.quote||'USDT';
    const volEl=tr.querySelector('.home-volume');if(volEl)volEl.textContent=homeVolume(d.v,q);
    const fiatEl=tr.querySelector('.price-unit');if(fiatEl)fiatEl.textContent=ApexDisplay.fiat(price,q);
    const nameEl=tr.querySelector('.coin-name');if(nameEl){nameEl.textContent=homeCoinName(d,b);nameEl.title=homeCoinName(d,b);}
    const pcEl=tr.querySelector('.pc');
    if(pcEl){
      const txt=(up?'+':'')+chg.toFixed(2)+'%';
      if(pcEl.textContent!==txt)pcEl.textContent=txt;
      pcEl.classList.toggle('up',up);
      pcEl.classList.toggle('dn',!up);
    }
  }
}
function setCat(cat){activeCat=cat;document.querySelectorAll('.mcat').forEach(el=>el.classList.toggle('on',el.dataset.cat===cat));ApexLoading.branch($('cmpBody'),renderMarkets);}
/* ===== Shared 10s visible-only engine; catalog is a slow snapshot, not a live feed. ===== */
var POLL_MS=10000,HOME_LIST_MS=3600000,_pollTimer=null,_homeDue=null,_homeScroll=null,_homeIO=null,
 _homeListBusy=false,_homeListAt=0,_homeBusy=false,_homeWake=false,_homeCtl=null,_homeRetryAt=0,_homeFailures=0;
const homePriceAt={};
function homeVisible(el){
 if(document.hidden||!el.getClientRects().length)return false;
 const r=el.getBoundingClientRect();let bottom=innerHeight;
 const nav=document.querySelector('.bnav');if(nav){const n=nav.getBoundingClientRect();if(n.top>0&&n.top<bottom)bottom=n.top;}
 if(!(r.bottom>0&&r.top<bottom&&r.right>0&&r.left<innerWidth))return false;
 // Do not refresh the obscured home table while a full-page sheet is open.
 if(document.querySelector('.sheet.show,.drawer.show,.mdl.on,.mdl.show,.sup-panel.show'))return false;
 for(let p=el.parentElement;p&&p!==document.body;p=p.parentElement){const c=getComputedStyle(p);if(/auto|scroll|hidden|clip/.test(c.overflowY)){const q=p.getBoundingClientRect();if(r.bottom<=q.top||r.top>=q.bottom)return false;}}
 return true;
}
function homeVisibleSymbols(){const body=$('cmpBody');return body?Array.from(body.querySelectorAll('tr[data-sym]')).filter(homeVisible).map(el=>el.dataset.sym).slice(0,80):[];}
function homeLoadLogos(){const body=$('cmpBody');if(!body||document.hidden)return;body.querySelectorAll('tr[data-sym]').forEach(el=>{if(!homeVisible(el))return;const img=el.querySelector('img[data-home-logo]');if(img){img.src=img.dataset.homeLogo;img.removeAttribute('data-home-logo');}});}
function homeSchedule(){if(document.hidden)return;clearTimeout(_homeScroll);_homeScroll=setTimeout(()=>{homeLoadLogos();homeTick();},180);}
function homeObserve(){
 const body=$('cmpBody');if(!body)return;
 if(!_homeIO&&'IntersectionObserver' in window)_homeIO=new IntersectionObserver(homeSchedule,{rootMargin:'0px',threshold:0});
 if(_homeIO){_homeIO.disconnect();body.querySelectorAll('tr[data-sym]').forEach(el=>_homeIO.observe(el));}
 homeLoadLogos();homeSchedule();
}
function homeApplyData(d){
 const sym=d.symbol||d.s;if(!/^[A-Z0-9]{4,20}$/.test(sym||''))return null;
 const last=Number(d.lastPrice??d.c??d.price??d.p);if(!Number.isFinite(last)||last<=0)return null;
 const previous=mktMap[sym]||{};
 mktMap[sym]={...previous,c:last,P:d.priceChangePercent??d.P??d.changePct24h??previous.P??0,h:d.highPrice??d.h??previous.h,l:d.lowPrice??d.l??previous.l,
 v:d.quoteVolume??d.q??d.volume??d.v??previous.v,base:d.baseAsset||previous.base||sym.replace(/USDT$/,''),quote:d.quoteAsset||previous.quote||'USDT',name:d.name||previous.name,precision:d.pricePrecision??previous.precision,updatedAt:d.updatedAt||previous.updatedAt};
 priceMap[sym]=last;return sym;
}
function homeAPX(){
 if(!window.APX)return;
 if(APX.cfg().enabled){const t=APX.ticker();mktMap[APX.SYM]={name:'Apex Coin',base:APX.BASE,quote:'USDT',c:APX.live(),P:t.priceChangePercent,h:t.highPrice,l:t.lowPrice,v:t.quoteVolume};priceMap[APX.SYM]=APX.live();}
 else delete mktMap[APX.SYM];
}
async function poll(){
 if(document.hidden||_homeListBusy||(_homeListAt&&Date.now()-_homeListAt<HOME_LIST_MS))return;
 _homeListBusy=true;const ctl=new AbortController(),timeout=setTimeout(()=>ctl.abort(),15000);
 if(!HOME_MARKETS_READY)ApexLoading.begin($('cmpBody'));
 try{
  const need=[...new Set(FAMOUS.concat(NEW_LIST,favArr(),Object.keys(wallet).filter(k=>k!=='USDT').map(k=>k+'USDT')))];
  const r=await fetch(API_BASE+MARKETS_PATH+'?compact=1&snapshot=1&symbols='+encodeURIComponent(need.join(',')),{headers:{Accept:'application/json'},signal:ctl.signal});
  if(!r.ok)throw Error('HTTP '+r.status);const raw=await r.json();const list=Array.isArray(raw)?raw:raw.data;if(!Array.isArray(list))throw Error('invalid_catalog');
  list.forEach(homeApplyData);homeAPX();_homeListAt=Date.now();HOME_MARKETS_READY=true;HOME_MARKETS_ERROR=false;
  renderMarkets();renderBalance();homeObserve();
 }catch(e){HOME_MARKETS_ERROR=true;if(!HOME_MARKETS_READY)ApexLoading.failure($('cmpBody'),'تعذّر تحميل الأسواق. تحقق من الاتصال.',poll);}
 finally{clearTimeout(timeout);_homeListBusy=false;}
}
async function homeTick(){
 if(document.hidden)return;
 if(_homeBusy){_homeWake=true;return;}
 homeLoadLogos();let shown=homeVisibleSymbols();if(!shown.length)return;
 if(window.APX&&shown.includes(APX.SYM)){homeAPX();updateMarketRows($('cmpBody'),[APX.SYM]);}
 if(Date.now()<_homeRetryAt)return;
 const syms=shown.filter(s=>!(window.APX&&s===APX.SYM)).filter(s=>!homePriceAt[s]||Date.now()-homePriceAt[s]>=POLL_MS);
 if(!syms.length)return;
 _homeBusy=true;_homeWake=false;const ctl=new AbortController();_homeCtl=ctl;const timeout=setTimeout(()=>ctl.abort(),12000);
 try{
  const r=await fetch(API_BASE+'/api/markets?symbols='+encodeURIComponent(syms.sort().join(',')),{headers:{Accept:'application/json'},cache:'no-cache',signal:ctl.signal});
  if(!r.ok)throw Error('HTTP '+r.status);const arr=await r.json();if(!Array.isArray(arr))throw Error('invalid_prices');
  _homeFailures=0;_homeRetryAt=0;const visible=new Set(homeVisibleSymbols()),paint=[];
  arr.forEach(d=>{const sym=d.s||d.symbol;if(!syms.includes(sym)||!Number.isFinite(Number(d.c??d.lastPrice))||Number(d.c??d.lastPrice)<=0)return;homePriceAt[sym]=Date.now();if(document.hidden||!visible.has(sym))return;const changed=homeApplyData(d);if(changed)paint.push(changed);});
  if(paint.length)updateMarketRows($('cmpBody'),paint);
 }catch(e){if(!document.hidden){_homeFailures++;_homeRetryAt=Date.now()+Math.min(60000,POLL_MS*2**Math.min(_homeFailures-1,3));}}
 finally{clearTimeout(timeout);_homeBusy=false;_homeCtl=null;if(!document.hidden){clearTimeout(_homeDue);_homeDue=setTimeout(homeTick,Math.max(POLL_MS,_homeRetryAt-Date.now()));if(_homeWake)homeSchedule();}}
}
function _startPoll(){if(_pollTimer||document.hidden)return;_pollTimer=setInterval(()=>{if(!HOME_MARKETS_READY||Date.now()-_homeListAt>=HOME_LIST_MS)poll();homeTick();},POLL_MS);homeSchedule();}
function _stopPoll(){clearInterval(_pollTimer);_pollTimer=null;clearTimeout(_homeDue);clearTimeout(_homeScroll);_homeCtl?.abort();}
renderBalance();renderMarkets();poll();_startPoll();
try{syncFavs();document.addEventListener('visibilitychange',function(){if(!document.hidden)syncFavs();});}catch(e){}
document.addEventListener('scroll',homeSchedule,{passive:true,capture:true});window.addEventListener('resize',homeSchedule,{passive:true});
document.addEventListener('visibilitychange',()=>{if(document.hidden)_stopPoll();else{poll();_startPoll();}});
window.addEventListener('pagehide',_stopPoll);window.addEventListener('pageshow',_startPoll);
if(window.APX&&APX.onChange)APX.onChange(()=>{if(!document.hidden&&homeVisibleSymbols().includes(APX.SYM)){homeAPX();updateMarketRows($('cmpBody'),[APX.SYM]);}});

/* ===== البحث المميّز: اقتراحات لحظية + تنقّل بالكيبورد ===== */
(function(){
  const box=$('hsearchBox'),inp=$('searchInp'),drop=$('hsDrop'),clr=$('hsClear'),scrim=$('hsScrim');
  if(!box||!inp||!drop)return;
  function openD(){drop.classList.add('on');if(scrim)scrim.classList.add('on');document.body.classList.add('hs-open');}
  function closeD(){drop.classList.remove('on');if(scrim)scrim.classList.remove('on');document.body.classList.remove('hs-open');}
  let sel=-1,items=[];
  const escq=s=>String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  function pool(){
    const seen=new Set(),out=[];
    [].concat(FAMOUS,NEW_LIST,Object.keys(mktMap)).forEach(s=>{
      if(!s||seen.has(s))return;seen.add(s);out.push(s);
    });
    return out;
  }
  function results(q){
    let list=pool().filter(s=>mktMap[s]);
    if(!list.length)list=pool();
    q=String(q||'').trim().toLowerCase();
    if(!q)return list.slice(0,5);
    return list.filter(s=>s.toLowerCase().indexOf(q)>=0).slice(0,6);
  }
  function logo(b){
    return (window.APX&&APX.BASE===b)?'<span class="ico apxlogo">A</span>':icoEl(b);
  }
  function render(){
    const q=inp.value;
    const has=!!q.trim();
    box.classList.toggle('hasq',has);
    clr.classList.toggle('on',has);
    if(!has){closeD();drop.innerHTML='';items=[];sel=-1;return;}
    items=results(q);
    if(!items.length){
      drop.innerHTML='<div class="hs-hint">لا نتائج لـ «'+escq(q)+'» — جرّب BTC أو ETH</div>';
      openD();return;
    }
    drop.innerHTML=items.map((s,i)=>{
      const d=mktMap[s]||{};const b=s.replace('USDT','');
      const px=(d.c!=null&&d.c!=='')?parseFloat(d.c):null;
      const chg=(d.P!=null&&d.P!=='')?parseFloat(d.P):null;
      const up=chg==null?true:chg>=0;
      return '<div class="hsrow'+(i===sel?' on':'')+'" data-i="'+i+'" data-sym="'+s+'" role="option">'+
        logo(b)+
        '<span class="nm">'+((window.APX&&APX.BASE===b)?'Apex Coin':b)+'<small>'+b+'/USDT</small></span>'+
        '<span class="pr">'+(px!=null?'$'+fmt(px,pdec(px)):'—')+
        (chg!=null?'<small class="'+(up?'up':'dn')+'">'+(up?'+':'')+chg.toFixed(2)+'%</small>':'')+
        '</span></div>';
    }).join('');
    openD();
  }
  function goSym(sym){
    if(!sym)return;
    location.href='trading.html?symbol='+encodeURIComponent(String(sym).toLowerCase());
  }
  inp.addEventListener('input',()=>{sel=-1;render();});
  inp.addEventListener('focus',()=>{if(inp.value.trim())render();});
  inp.addEventListener('keydown',e=>{
    if(e.key==='Escape'){closeD();inp.blur();return;}
    if(e.key==='ArrowDown'||e.key==='ArrowUp'){
      if(!items.length)return;
      e.preventDefault();
      sel=(sel+(e.key==='ArrowDown'?1:-1)+items.length)%items.length;
      render();
      const el=drop.querySelector('.hsrow.on'); if(el&&el.scrollIntoView)el.scrollIntoView({block:'nearest'});
      return;
    }
    if(e.key==='Enter'){
      if(sel>=0&&items[sel]){goSym(items[sel]);return;}
      const q=inp.value.trim();
      location.href='markets.html'+(q?'?q='+encodeURIComponent(q):'');
    }
  });
  clr.addEventListener('click',()=>{inp.value='';items=[];sel=-1;render();inp.focus();});
  drop.addEventListener('click',e=>{
    const row=e.target.closest?e.target.closest('.hsrow'):null;
    if(row)goSym(row.getAttribute('data-sym'));
  });
  document.addEventListener('click',e=>{
    if(!e.target.closest||!e.target.closest('#hsWrap'))closeD();
  });
  if(scrim)scrim.addEventListener('click',()=>{closeD();inp.blur();});
})();

/* ================= الأوراق المنبثقة (Sheets) ================= */
function openSheet(id){$(id).classList.add('show');$('scrim').classList.add('show');_syncOvLock();}
function closeSheet(id){$(id).classList.remove('show');
  const anyOpen=document.querySelector('.sheet.show')||document.querySelector('.drawer.show');
  if(!anyOpen)$('scrim').classList.remove('show');
  _syncOvLock();
}

/* ================= الأمان ================= */
function getUsers(){return JSON.parse(localStorage.getItem('skygo_users')||'[]');}
function saveUsers(u){localStorage.setItem('skygo_users',JSON.stringify(u));}
function curUser(){const us=getUsers();return us.find(u=>(u.email||'').toLowerCase()===(sess.email||'').toLowerCase())||null;}

function toggleSec(key,el){
  const on=!el.classList.contains('on');
  el.classList.toggle('on',on);
  localStorage.setItem('apex_'+key,on?'1':'0');
  toast(on?t(key==='2fa'?'msg2faOn':'msgBioOn'):t(key==='2fa'?'msg2faOff':'msgBioOff'));
}

/* ===== البصمة/الوجه: تسجيل فعلي (WebAuthn) + دخول سريع =====
   عند التفعيل نطلب من النظام تسجيل بصمة/وجه المستخدم (platform authenticator)
   والتحقّق الحيوي يتم محلياً على الجهاز؛ ثم نستصدر bioToken موقّعاً من الخادم ونخزّنه محلياً. */
function _b64uFromBuf(buf){var b=new Uint8Array(buf),s='';for(var i=0;i<b.length;i++)s+=String.fromCharCode(b[i]);return btoa(s).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');}
function _bufFromB64u(str){str=String(str||'').replace(/-/g,'+').replace(/_/g,'/');while(str.length%4)str+='=';var bin=atob(str),b=new Uint8Array(bin.length);for(var i=0;i<bin.length;i++)b[i]=bin.charCodeAt(i);return b.buffer;}
function _randBuf(n){var b=new Uint8Array(n);(window.crypto||{}).getRandomValues&&window.crypto.getRandomValues(b);return b.buffer;}

async function toggleBio(el){if(window.ApexPasskeyToggle)return window.ApexPasskeyToggle(el);toast('تعذّر تحميل مكوّن البصمة. حدّث الصفحة وتأكد من رفع passkeys-client.js.');}
function saveAnti(){
  const v=$('antiInp').value.trim();
  if(!v){toast(t('msgAntiEmpty'));return;}
  localStorage.setItem('apex_anti',v);
  toast(t('msgSaved'));
}
function changePass(){
  const cur=$('pCur').value, nw=$('pNew').value, cf=$('pConf').value;
  const u=curUser();
  if(!u){toast(t('msgNoUser'));return;}
  if(u.pass && cur!==u.pass){toast(t('msgPassWrong'));return;}
  if(nw.length<8){toast(t('msgPassShort'));return;}
  if(nw!==cf){toast(t('msgPassMismatch'));return;}
  const us=getUsers();
  const idx=us.findIndex(x=>(x.email||'').toLowerCase()===(sess.email||'').toLowerCase());
  if(idx>=0){us[idx].pass=nw;saveUsers(us);}
  $('pCur').value=$('pNew').value=$('pConf').value='';
  toast(t('msgPassChanged'));
  setTimeout(()=>closeSheet('shPass'),600);
}
function initSecurity(){
  if(localStorage.getItem('apex_2fa')==='1')$('sw2fa').classList.add('on');
  if(window.ApexPasskeySync)window.ApexPasskeySync();
  const a=localStorage.getItem('apex_anti');if(a)$('antiInp').value=a;
  const at=sess.at||(curUser()&&curUser().at)||Date.now();
  try{$('lastLoginVal').textContent=new Date(at).toLocaleString();}catch(e){$('lastLoginVal').textContent='--';}
}

/* ================= KYC ================= */
function initKyc(){
  const u=curUser();
  const map={id:'kycId',passport:'kycPass',license:'kycLic'};
  const dt=u&&u.doc?u.doc:'id';
  $('kycDoc').setAttribute('data-i18n',map[dt]||'kycId');
  $('kycDoc').textContent=t(map[dt]||'kycId');
}

/* ================= اللغات i18n ================= */
var I18N={};
var LANGS=[
  {c:'ar',n:'العربية',e:'Arabic',f:'🇸🇦',dir:'rtl'},
  {c:'en',n:'English',e:'English',f:'🇬🇧',dir:'ltr'},
  {c:'fr',n:'Français',e:'French',f:'🇫🇷',dir:'ltr'},
  {c:'es',n:'Español',e:'Spanish',f:'🇪🇸',dir:'ltr'},
  {c:'de',n:'Deutsch',e:'German',f:'🇩🇪',dir:'ltr'},
  {c:'tr',n:'Türkçe',e:'Turkish',f:'🇹🇷',dir:'ltr'},
  {c:'ru',n:'Русский',e:'Russian',f:'🇷🇺',dir:'ltr'},
  {c:'zh',n:'中文',e:'Chinese',f:'🇨🇳',dir:'ltr'},
  {c:'hi',n:'हिन्दी',e:'Hindi',f:'🇮🇳',dir:'ltr'},
  {c:'ur',n:'اردو',e:'Urdu',f:'🇵🇰',dir:'rtl'},
  {c:'pt',n:'Português',e:'Portuguese',f:'🇵🇹',dir:'ltr'},
  {c:'id',n:'Indonesia',e:'Indonesian',f:'🇮🇩',dir:'ltr'},
  {c:'ja',n:'日本語',e:'Japanese',f:'🇯🇵',dir:'ltr'},
  {c:'ko',n:'한국어',e:'Korean',f:'🇰🇷',dir:'ltr'}
];
var curLang=localStorage.getItem('apex_lang')||'ar';
function t(k){var d=I18N[curLang]||I18N.ar;return (d&&d[k])||(I18N.ar&&I18N.ar[k])||k;}
function applyLang(code){
  curLang=code;localStorage.setItem('apex_lang',code);
  var meta=LANGS.find(function(l){return l.c===code;})||LANGS[0];
  document.documentElement.lang=code;
  document.documentElement.dir=meta.dir;
  document.querySelectorAll('[data-i18n]').forEach(function(el){
    var k=el.getAttribute('data-i18n');var v=t(k);if(v)el.textContent=v;
  });
  document.querySelectorAll('[data-i18n-ph]').forEach(function(el){
    var k=el.getAttribute('data-i18n-ph');var v=t(k);if(v)el.setAttribute('placeholder',v);
  });
  // Also apply the SHARED dictionary (covers nav labels + keys shared across
  // pages), and persist so every other page picks up the same language.
  if(window.APEX_I18N)window.APEX_I18N.apply(code);
  renderLangList();
  homeMarketLabels();renderMarkets();
}
function renderLangList(){
  var q=(($('langSearch')&&$('langSearch').value)||'').trim().toLowerCase();
  var html=LANGS.filter(function(l){
    return !q||l.n.toLowerCase().indexOf(q)>=0||l.e.toLowerCase().indexOf(q)>=0||l.c.indexOf(q)>=0;
  }).map(function(l){
    var sel=l.c===curLang;
    return '<div class="lrow'+(sel?' sel':'')+'" data-ui-action="pickLang" data-ui-value="'+l.c+'">'+
      '<span class="fl">'+l.f+'</span>'+
      '<div class="ln"><b>'+l.n+'</b><span>'+l.e+'</span></div>'+
      '<span class="tick">✓</span></div>';
  }).join('');
  $('langList').innerHTML=html||'<div style="padding:20px;text-align:center;color:#7a8794">—</div>';
}
function filterLang(){renderLangList();}
function pickLang(code){applyLang(code);toast(t('langChanged'));setTimeout(function(){closeSheet('shLang');},500);}

/* ================= حالة التوثيق KYC (pending / approved / rejected) ================= */
var KYC_TOKEN=(sess&&sess.token)||localStorage.getItem('apex_token')||'';
var KYC_POLL=null, KYC_CUR='';
function kL(k,fb){try{var v=window.APEX_I18N&&window.APEX_I18N.t(k);return (v&&v!==k)?v:fb;}catch(e){return fb;}}
function paintProfileBadge(status){
  var b=document.getElementById('pfKycBadge'), t=document.getElementById('pfKycTxt');
  if(!b||!t) return;
  b.classList.remove('v','n','r');
  var svg=b.querySelector('svg');
  if(status==='approved'){
    b.classList.add('v'); t.textContent=kL('statusVerified','موثّق');
    if(svg) svg.innerHTML='<circle cx="12" cy="12" r="9"/><path d="M9 12l2 2 4-4"/>';
  } else if(status==='rejected'){
    b.classList.add('r'); t.textContent=kL('statusRejected','مرفوض');
    if(svg) svg.innerHTML='<circle cx="12" cy="12" r="9"/><path d="M15 9l-6 6M9 9l6 6"/>';
  } else {
    b.classList.add('n'); t.textContent=kL('statusPending','قيد المراجعة');
    if(svg) svg.innerHTML='<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>';
  }
}
function applyKycStatus(status){
  KYC_CUR=status||'pending';
  paintProfileBadge(KYC_CUR);
  var badge=$('vfBadge'),ban=$('kBanner'),btn=$('kBanBtn'),tx=$('kBanTx'),ico=$('kBanIco');
  var title=$('kycTitle'),desc=$('kycDesc'),shield=document.querySelector('#shKyc .shield'),kst=$('kycStatusVal');
  if(badge){badge.classList.remove('pending','rejected');badge.style.color='';badge.style.background='';
    if(status==='approved'){badge.setAttribute('data-i18n','statusVerified');badge.textContent='✓ '+kL('statusVerified','موثّق');}
    else if(status==='rejected'){badge.classList.add('rejected');badge.setAttribute('data-i18n','statusRejected');badge.textContent=kL('statusRejected','مرفوض');}
    else{badge.classList.add('pending');badge.setAttribute('data-i18n','statusPending');badge.textContent=kL('statusPending','قيد المراجعة');}
  }
  if(ban){ban.classList.remove('show','pending','rejected');
    if(status==='pending'){ban.classList.add('show','pending');if(tx)tx.textContent=kL('pendingBanner','حسابك قيد المراجعة من الإدارة');if(btn)btn.style.display='none';if(ico)ico.innerHTML='<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>';}
    else if(status==='rejected'){ban.classList.add('show','rejected');if(tx)tx.textContent=kL('rejectedBanner','تم رفض توثيقك. أعد رفع وثيقة صحيحة.');if(btn)btn.style.display='';if(ico)ico.innerHTML='<circle cx="12" cy="12" r="9"/><path d="M15 9l-6 6M9 9l6 6"/>';}
  }
  if(title&&desc){
    if(status==='approved'){title.setAttribute('data-i18n','kycVerified');title.textContent=kL('kycVerified','حساب موثّق');desc.setAttribute('data-i18n','kycDesc');desc.textContent=kL('kycDesc','تم التحقق من هويتك بنجاح.');if(shield)shield.style.background='linear-gradient(135deg,var(--green),#0a9d64)';}
    else if(status==='rejected'){title.setAttribute('data-i18n','kycRejectedTitle');title.textContent=kL('kycRejectedTitle','تم رفض التوثيق');desc.setAttribute('data-i18n','kycRejectedDesc');desc.textContent=kL('kycRejectedDesc','لم يتم قبول وثيقتك. يرجى إعادة التحقق.');if(shield)shield.style.background='linear-gradient(135deg,#f6465d,#c62b40)';}
    else{title.setAttribute('data-i18n','kycPendingTitle');title.textContent=kL('kycPendingTitle','الحساب قيد المراجعة');desc.setAttribute('data-i18n','kycPendingDesc');desc.textContent=kL('kycPendingDesc','تم استلام وثيقتك وهي قيد المراجعة.');if(shield)shield.style.background='linear-gradient(135deg,var(--gold1),var(--gold2))';}
  }
  if(kst){kst.classList.remove('ok','warn');kst.style.color='';
    if(status==='approved'){kst.classList.add('ok');kst.textContent='✓ '+kL('statusVerified','موثّق');}
    else if(status==='rejected'){kst.style.color='var(--red)';kst.textContent=kL('statusRejected','مرفوض');}
    else{kst.classList.add('warn');kst.textContent=kL('statusPending','قيد المراجعة');}
  }
}
/* عند فتح الملف الشخصي: اعرض الحالة المعروفة فوراً ثم حدّثها من الخادم */
function refreshProfileBadge(){
  var cached=localStorage.getItem('apex_kyc_status')||'pending';
  paintProfileBadge(cached);
  fetchKyc();
}
function handleKyc(status){
  var prev=localStorage.getItem('apex_kyc_status')||'';
  if(status==='approved'&&prev&&prev!=='approved'){toast(kL('approvedToast','تمت الموافقة على حسابك ✅'));}
  localStorage.setItem('apex_kyc_status',status);
  applyKycStatus(status);
}
async function fetchKyc(){
  if(!KYC_TOKEN)return;
  try{
    var r=await fetch('/api/auth/me',{headers:{'Authorization':'Bearer '+KYC_TOKEN}});
    if(r.status===401||r.status===403){doLogout();return;}
    if(!r.ok)return;
    var d=await r.json();var st=(d&&d.user&&d.user.status)||'pending';
    handleKyc(st);
    var u=(d&&d.user)||{};
    window.APEX_FROZEN=!!u.frozen;window.APEX_FREEZE_UNTIL=u.freezeUntil||null;
    renderFrozenBanner();
  }catch(e){}
}
function fmtFreezeUntil(ts){try{var d=new Date(Number(ts));if(isNaN(d.getTime()))return '';var p=function(n){return(n<10?'0':'')+n;};return d.getFullYear()+'-'+p(d.getMonth()+1)+'-'+p(d.getDate())+' '+p(d.getHours())+':'+p(d.getMinutes());}catch(e){return '';}}
function renderFrozenBanner(){
  var el=document.getElementById('balFrozen');if(!el)return;
  if(window.APEX_FROZEN){el.style.display='block';el.textContent='⛔ الرصيد مجمّد'+(window.APEX_FREEZE_UNTIL?(' حتى '+fmtFreezeUntil(window.APEX_FREEZE_UNTIL)):'');}
  else el.style.display='none';
}
function initKycStatus(){
  var cached=localStorage.getItem('apex_kyc_status')||'pending';
  applyKycStatus(cached);   /* الافتراضي: قيد المراجعة — لا "موثّق" قبل تأكيد الخادم */
  fetchKyc();
  if(KYC_POLL)clearInterval(KYC_POLL);
  KYC_POLL=setInterval(function(){if(!document.hidden)fetchKyc();},60000);
}
window.onApexLang=function(){if(KYC_CUR)applyKycStatus(KYC_CUR);};

/* تهيئة */
function initAll(){initSecurity();initKyc();initKycStatus();applyLang(curLang);}

I18N.ar={security:'الأمان والحماية',kyc:'توثيق الهوية (KYC)',settings:'الإعدادات واللغة',help:'المساعدة والدعم',logout:'تسجيل الخروج',changePass:'تغيير كلمة المرور',changePassSub:'حدّث كلمة المرور بانتظام',twofa:'المصادقة الثنائية 2FA',twofaSub:'حماية إضافية عند الدخول',biometric:'بصمة / وجه',biometricSub:'تسجيل دخول سريع',antiTitle:'رمز مكافحة التصيد',save:'حفظ',lastLogin:'آخر تسجيل دخول',curPass:'كلمة المرور الحالية',newPass:'كلمة المرور الجديدة',confPass:'تأكيد كلمة المرور',saveNewPass:'حفظ كلمة المرور',kycVerified:'حساب موثّق',kycDesc:'تم التحقق من هويتك بنجاح. حسابك يتمتع بكامل الصلاحيات.',docType:'نوع الوثيقة',status:'الحالة',verified2:'✓ موثّق',level:'مستوى التوثيق',language:'اللغة',faq1q:'كيف أودع الأموال؟',faq1a:'اضغط على زر "إيداع" في الصفحة الرئيسية واتبع الخطوات.',faq2q:'كيف أحمي حسابي؟',faq2a:'فعّل المصادقة الثنائية 2FA ورمز مكافحة التصيد من قسم الأمان.',faq3q:'هل المنصة حقيقية؟',faq3a:'هذه منصة تدريبية (تداول تجريبي) بأسعار حية حقيقية من السوق.',liveChat:'الدردشة المباشرة',liveChatSub:'دعم فني 24/7',email:'البريد الإلكتروني',searchPh:'بحث عن عملة (BTC، ETH)...',totalAssets:'إجمالي الأصول (USDT)',deposit:'إيداع',withdraw:'سحب',transfer:'تحويل',more:'المزيد',liveMarkets:'أبرز الأسواق الحية',viewAll:'عرض الكل ‹',copy:'نسخ',supportMsg:'سيتواصل معك فريق الدعم قريباً',kycId:'بطاقة هوية وطنية',kycPass:'جواز سفر',kycLic:'رخصة قيادة',langChanged:'تم تغيير اللغة',msgSaved:'تم الحفظ بنجاح',msg2faOn:'تم تفعيل المصادقة الثنائية',msg2faOff:'تم إيقاف المصادقة الثنائية',msgBioOn:'تم تفعيل البصمة',msgBioOff:'تم إيقاف البصمة',msgAntiEmpty:'الرجاء إدخال رمز',msgNoUser:'تعذر إيجاد المستخدم',msgPassWrong:'كلمة المرور الحالية غير صحيحة',msgPassShort:'كلمة المرور قصيرة (8 أحرف على الأقل)',msgPassMismatch:'كلمتا المرور غير متطابقتين',msgPassChanged:'تم تغيير كلمة المرور بنجاح',msgBioUnsupported:'جهازك لا يدعم البصمة/الوجه',msgBioCancel:'تم إلغاء التسجيل',msgBioFail:'تعذّر تفعيل البصمة، حاول مجدداً'};

I18N.en={security:'Security & Protection',kyc:'Identity Verification (KYC)',settings:'Settings & Language',help:'Help & Support',logout:'Log out',changePass:'Change Password',changePassSub:'Update your password regularly',twofa:'Two-Factor Auth (2FA)',twofaSub:'Extra protection on login',biometric:'Fingerprint / Face',biometricSub:'Fast sign-in',antiTitle:'Anti-Phishing Code',save:'Save',lastLogin:'Last login',curPass:'Current password',newPass:'New password',confPass:'Confirm password',saveNewPass:'Save password',kycVerified:'Verified account',kycDesc:'Your identity has been verified successfully. Your account has full access.',docType:'Document type',status:'Status',verified2:'✓ Verified',level:'Verification level',language:'Language',faq1q:'How do I deposit funds?',faq1a:'Tap the "Deposit" button on the home page and follow the steps.',faq2q:'How do I protect my account?',faq2a:'Enable 2FA and the anti-phishing code from the Security section.',faq3q:'Is the platform real?',faq3a:'This is a training platform (paper trading) with real live market prices.',liveChat:'Live Chat',liveChatSub:'24/7 technical support',email:'Email',searchPh:'Search a coin (BTC, ETH)...',totalAssets:'Total Assets (USDT)',deposit:'Deposit',withdraw:'Withdraw',transfer:'Transfer',more:'More',liveMarkets:'Top Live Markets',viewAll:'View all ›',copy:'Copy',supportMsg:'Our support team will contact you soon',kycId:'National ID Card',kycPass:'Passport',kycLic:'Driver License',langChanged:'Language changed',msgSaved:'Saved successfully',msg2faOn:'Two-factor auth enabled',msg2faOff:'Two-factor auth disabled',msgBioOn:'Biometric enabled',msgBioOff:'Biometric disabled',msgAntiEmpty:'Please enter a code',msgNoUser:'User not found',msgPassWrong:'Current password is incorrect',msgPassShort:'Password too short (min 8 chars)',msgPassMismatch:'Passwords do not match',msgPassChanged:'Password changed successfully',msgBioUnsupported:'Your device does not support biometrics',msgBioCancel:'Enrollment cancelled',msgBioFail:'Could not enable biometrics, try again'};

I18N.fr={security:'Sécurité & Protection',kyc:'Vérification d\'identité (KYC)',settings:'Paramètres & Langue',help:'Aide & Support',logout:'Déconnexion',changePass:'Changer le mot de passe',changePassSub:'Mettez à jour régulièrement',twofa:'Authentification à deux facteurs',twofaSub:'Protection supplémentaire',biometric:'Empreinte / Visage',biometricSub:'Connexion rapide',antiTitle:'Code anti-hameçonnage',save:'Enregistrer',lastLogin:'Dernière connexion',curPass:'Mot de passe actuel',newPass:'Nouveau mot de passe',confPass:'Confirmer le mot de passe',saveNewPass:'Enregistrer',kycVerified:'Compte vérifié',kycDesc:'Votre identité a été vérifiée avec succès. Accès complet.',docType:'Type de document',status:'Statut',verified2:'✓ Vérifié',level:'Niveau de vérification',language:'Langue',faq1q:'Comment déposer des fonds ?',faq1a:'Appuyez sur "Dépôt" sur la page d\'accueil et suivez les étapes.',faq2q:'Comment protéger mon compte ?',faq2a:'Activez la 2FA et le code anti-hameçonnage dans Sécurité.',faq3q:'La plateforme est-elle réelle ?',faq3a:'Ceci est une plateforme d\'entraînement (trading papier) avec de vrais prix.',liveChat:'Chat en direct',liveChatSub:'Support 24/7',email:'E-mail',searchPh:'Rechercher une pièce (BTC, ETH)...',totalAssets:'Actifs totaux (USDT)',deposit:'Dépôt',withdraw:'Retrait',transfer:'Transfert',more:'Plus',liveMarkets:'Meilleurs marchés en direct',viewAll:'Tout voir ›',copy:'Copier',supportMsg:'Notre équipe vous contactera bientôt',kycId:'Carte d\'identité',kycPass:'Passeport',kycLic:'Permis de conduire',langChanged:'Langue modifiée',msgSaved:'Enregistré avec succès',msg2faOn:'2FA activée',msg2faOff:'2FA désactivée',msgBioOn:'Biométrie activée',msgBioOff:'Biométrie désactivée',msgAntiEmpty:'Veuillez saisir un code',msgNoUser:'Utilisateur introuvable',msgPassWrong:'Mot de passe actuel incorrect',msgPassShort:'Mot de passe trop court (min 8)',msgPassMismatch:'Les mots de passe ne correspondent pas',msgPassChanged:'Mot de passe modifié'};
I18N.es={security:'Seguridad y Protección',kyc:'Verificación de identidad (KYC)',settings:'Ajustes e Idioma',help:'Ayuda y Soporte',logout:'Cerrar sesión',changePass:'Cambiar contraseña',changePassSub:'Actualiza tu contraseña con frecuencia',twofa:'Autenticación de dos factores',twofaSub:'Protección adicional al iniciar',biometric:'Huella / Rostro',biometricSub:'Inicio rápido',antiTitle:'Código anti-phishing',save:'Guardar',lastLogin:'Último inicio',curPass:'Contraseña actual',newPass:'Nueva contraseña',confPass:'Confirmar contraseña',saveNewPass:'Guardar',kycVerified:'Cuenta verificada',kycDesc:'Tu identidad se verificó con éxito. Acceso completo.',docType:'Tipo de documento',status:'Estado',verified2:'✓ Verificado',level:'Nivel de verificación',language:'Idioma',faq1q:'¿Cómo deposito fondos?',faq1a:'Toca "Depósito" en la página principal y sigue los pasos.',faq2q:'¿Cómo protejo mi cuenta?',faq2a:'Activa 2FA y el código anti-phishing en Seguridad.',faq3q:'¿La plataforma es real?',faq3a:'Es una plataforma de práctica (trading en papel) con precios reales.',liveChat:'Chat en vivo',liveChatSub:'Soporte 24/7',email:'Correo',searchPh:'Buscar moneda (BTC, ETH)...',totalAssets:'Activos totales (USDT)',deposit:'Depósito',withdraw:'Retirar',transfer:'Transferir',more:'Más',liveMarkets:'Mercados en vivo',viewAll:'Ver todo ›',copy:'Copiar',supportMsg:'Nuestro equipo te contactará pronto',kycId:'DNI / Cédula',kycPass:'Pasaporte',kycLic:'Licencia de conducir',langChanged:'Idioma cambiado',msgSaved:'Guardado con éxito',msg2faOn:'2FA activada',msg2faOff:'2FA desactivada',msgBioOn:'Biometría activada',msgBioOff:'Biometría desactivada',msgAntiEmpty:'Introduce un código',msgNoUser:'Usuario no encontrado',msgPassWrong:'Contraseña actual incorrecta',msgPassShort:'Contraseña muy corta (mín 8)',msgPassMismatch:'Las contraseñas no coinciden',msgPassChanged:'Contraseña cambiada'};

I18N.de={security:'Sicherheit & Schutz',kyc:'Identitätsprüfung (KYC)',settings:'Einstellungen & Sprache',help:'Hilfe & Support',logout:'Abmelden',changePass:'Passwort ändern',changePassSub:'Aktualisiere dein Passwort regelmäßig',twofa:'Zwei-Faktor-Auth (2FA)',twofaSub:'Zusätzlicher Schutz beim Login',biometric:'Fingerabdruck / Gesicht',biometricSub:'Schnelle Anmeldung',antiTitle:'Anti-Phishing-Code',save:'Speichern',lastLogin:'Letzter Login',curPass:'Aktuelles Passwort',newPass:'Neues Passwort',confPass:'Passwort bestätigen',saveNewPass:'Speichern',kycVerified:'Verifiziertes Konto',kycDesc:'Deine Identität wurde erfolgreich verifiziert. Voller Zugriff.',docType:'Dokumenttyp',status:'Status',verified2:'✓ Verifiziert',level:'Verifizierungsstufe',language:'Sprache',faq1q:'Wie zahle ich ein?',faq1a:'Tippe auf "Einzahlung" auf der Startseite und folge den Schritten.',faq2q:'Wie schütze ich mein Konto?',faq2a:'Aktiviere 2FA und den Anti-Phishing-Code im Bereich Sicherheit.',faq3q:'Ist die Plattform echt?',faq3a:'Dies ist eine Übungsplattform (Paper-Trading) mit echten Marktpreisen.',liveChat:'Live-Chat',liveChatSub:'24/7 Support',email:'E-Mail',searchPh:'Münze suchen (BTC, ETH)...',totalAssets:'Gesamtvermögen (USDT)',deposit:'Einzahlen',withdraw:'Auszahlen',transfer:'Übertragen',more:'Mehr',liveMarkets:'Top Live-Märkte',viewAll:'Alle ansehen ›',copy:'Kopieren',supportMsg:'Unser Support meldet sich bald bei dir',kycId:'Personalausweis',kycPass:'Reisepass',kycLic:'Führerschein',langChanged:'Sprache geändert',msgSaved:'Erfolgreich gespeichert',msg2faOn:'2FA aktiviert',msg2faOff:'2FA deaktiviert',msgBioOn:'Biometrie aktiviert',msgBioOff:'Biometrie deaktiviert',msgAntiEmpty:'Bitte Code eingeben',msgNoUser:'Benutzer nicht gefunden',msgPassWrong:'Aktuelles Passwort falsch',msgPassShort:'Passwort zu kurz (min 8)',msgPassMismatch:'Passwörter stimmen nicht überein',msgPassChanged:'Passwort geändert'};
I18N.tr={security:'Güvenlik & Koruma',kyc:'Kimlik Doğrulama (KYC)',settings:'Ayarlar & Dil',help:'Yardım & Destek',logout:'Çıkış yap',changePass:'Şifre değiştir',changePassSub:'Şifreni düzenli güncelle',twofa:'İki Faktörlü Doğrulama',twofaSub:'Girişte ekstra koruma',biometric:'Parmak izi / Yüz',biometricSub:'Hızlı giriş',antiTitle:'Anti-Phishing Kodu',save:'Kaydet',lastLogin:'Son giriş',curPass:'Mevcut şifre',newPass:'Yeni şifre',confPass:'Şifreyi onayla',saveNewPass:'Kaydet',kycVerified:'Doğrulanmış hesap',kycDesc:'Kimliğiniz başarıyla doğrulandı. Tam erişim.',docType:'Belge türü',status:'Durum',verified2:'✓ Doğrulandı',level:'Doğrulama seviyesi',language:'Dil',faq1q:'Nasıl para yatırırım?',faq1a:'Ana sayfada "Yatır" düğmesine dokunun ve adımları izleyin.',faq2q:'Hesabımı nasıl korurum?',faq2a:'Güvenlik bölümünden 2FA ve anti-phishing kodunu etkinleştirin.',faq3q:'Platform gerçek mi?',faq3a:'Bu, gerçek piyasa fiyatlarıyla bir eğitim platformudur (kağıt ticareti).',liveChat:'Canlı sohbet',liveChatSub:'7/24 destek',email:'E-posta',searchPh:'Coin ara (BTC, ETH)...',totalAssets:'Toplam Varlık (USDT)',deposit:'Yatır',withdraw:'Çek',transfer:'Transfer',more:'Daha',liveMarkets:'Popüler Canlı Piyasalar',viewAll:'Tümünü gör ›',copy:'Kopyala',supportMsg:'Destek ekibimiz sizinle yakında iletişime geçecek',kycId:'Kimlik Kartı',kycPass:'Pasaport',kycLic:'Sürücü belgesi',langChanged:'Dil değiştirildi',msgSaved:'Başarıyla kaydedildi',msg2faOn:'2FA etkin',msg2faOff:'2FA devre dışı',msgBioOn:'Biyometri etkin',msgBioOff:'Biyometri devre dışı',msgAntiEmpty:'Lütfen bir kod girin',msgNoUser:'Kullanıcı bulunamadı',msgPassWrong:'Mevcut şifre yanlış',msgPassShort:'Şifre çok kısa (min 8)',msgPassMismatch:'Şifreler eşleşmiyor',msgPassChanged:'Şifre değiştirildi'};

I18N.ru={security:'Безопасность и защита',kyc:'Подтверждение личности (KYC)',settings:'Настройки и язык',help:'Помощь и поддержка',logout:'Выйти',changePass:'Сменить пароль',changePassSub:'Регулярно обновляйте пароль',twofa:'Двухфакторная (2FA)',twofaSub:'Дополнительная защита',biometric:'Отпечаток / Лицо',biometricSub:'Быстрый вход',antiTitle:'Антифишинговый код',save:'Сохранить',lastLogin:'Последний вход',curPass:'Текущий пароль',newPass:'Новый пароль',confPass:'Подтвердите пароль',saveNewPass:'Сохранить',kycVerified:'Аккаунт подтверждён',kycDesc:'Ваша личность успешно подтверждена. Полный доступ.',docType:'Тип документа',status:'Статус',verified2:'✓ Подтверждён',level:'Уровень верификации',language:'Язык',faq1q:'Как пополнить счёт?',faq1a:'Нажмите "Депозит" на главной странице и следуйте шагам.',faq2q:'Как защитить аккаунт?',faq2a:'Включите 2FA и антифишинговый код в разделе Безопасность.',faq3q:'Платформа настоящая?',faq3a:'Это учебная платформа (бумажная торговля) с реальными ценами.',liveChat:'Онлайн-чат',liveChatSub:'Поддержка 24/7',email:'Эл. почта',searchPh:'Поиск монеты (BTC, ETH)...',totalAssets:'Общие активы (USDT)',deposit:'Пополнить',withdraw:'Вывести',transfer:'Перевод',more:'Ещё',liveMarkets:'Топ рынков',viewAll:'Все ›',copy:'Копировать',supportMsg:'Наша поддержка скоро свяжется с вами',kycId:'Удостоверение личности',kycPass:'Паспорт',kycLic:'Водительское удостоверение',langChanged:'Язык изменён',msgSaved:'Успешно сохранено',msg2faOn:'2FA включена',msg2faOff:'2FA выключена',msgBioOn:'Биометрия включена',msgBioOff:'Биометрия выключена',msgAntiEmpty:'Введите код',msgNoUser:'Пользователь не найден',msgPassWrong:'Неверный текущий пароль',msgPassShort:'Пароль слишком короткий (мин 8)',msgPassMismatch:'Пароли не совпадают',msgPassChanged:'Пароль изменён'};
I18N.zh={security:'安全与保护',kyc:'身份验证 (KYC)',settings:'设置与语言',help:'帮助与支持',logout:'退出登录',changePass:'修改密码',changePassSub:'定期更新您的密码',twofa:'双重验证 (2FA)',twofaSub:'登录时额外保护',biometric:'指纹 / 人脸',biometricSub:'快速登录',antiTitle:'反钓鱼验证码',save:'保存',lastLogin:'上次登录',curPass:'当前密码',newPass:'新密码',confPass:'确认密码',saveNewPass:'保存密码',kycVerified:'已验证账户',kycDesc:'您的身份已成功验证，账户拥有完整权限。',docType:'证件类型',status:'状态',verified2:'✓ 已验证',level:'验证级别',language:'语言',faq1q:'如何存入资金？',faq1a:'在首页点击“存款”按钮并按步骤操作。',faq2q:'如何保护我的账户？',faq2a:'在安全部分启用 2FA 和反钓鱼验证码。',faq3q:'这个平台是真的吗？',faq3a:'这是一个培训平台（模拟交易），使用真实市场价格。',liveChat:'在线客服',liveChatSub:'7×24 技术支持',email:'电子邮件',searchPh:'搜索币种 (BTC, ETH)...',totalAssets:'总资产 (USDT)',deposit:'存款',withdraw:'提现',transfer:'转账',more:'更多',liveMarkets:'热门实时行情',viewAll:'查看全部 ›',copy:'复制',supportMsg:'客服团队将尽快与您联系',kycId:'身份证',kycPass:'护照',kycLic:'驾驶证',langChanged:'语言已更改',msgSaved:'保存成功',msg2faOn:'已启用双重验证',msg2faOff:'已关闭双重验证',msgBioOn:'已启用生物识别',msgBioOff:'已关闭生物识别',msgAntiEmpty:'请输入验证码',msgNoUser:'未找到用户',msgPassWrong:'当前密码错误',msgPassShort:'密码太短（至少8位）',msgPassMismatch:'两次密码不一致',msgPassChanged:'密码修改成功'};

I18N.hi={security:'सुरक्षा और संरक्षण',kyc:'पहचान सत्यापन (KYC)',settings:'सेटिंग्स और भाषा',help:'सहायता और समर्थन',logout:'लॉग आउट',changePass:'पासवर्ड बदलें',changePassSub:'नियमित रूप से पासवर्ड अपडेट करें',twofa:'दो-कारक प्रमाणीकरण',twofaSub:'लॉगिन पर अतिरिक्त सुरक्षा',biometric:'फ़िंगरप्रिंट / चेहरा',biometricSub:'तेज़ लॉगिन',antiTitle:'एंटी-फ़िशिंग कोड',save:'सहेजें',lastLogin:'अंतिम लॉगिन',curPass:'वर्तमान पासवर्ड',newPass:'नया पासवर्ड',confPass:'पासवर्ड की पुष्टि',saveNewPass:'पासवर्ड सहेजें',kycVerified:'सत्यापित खाता',kycDesc:'आपकी पहचान सफलतापूर्वक सत्यापित हुई। पूर्ण पहुंच।',docType:'दस्तावेज़ प्रकार',status:'स्थिति',verified2:'✓ सत्यापित',level:'सत्यापन स्तर',language:'भाषा',faq1q:'फ़ंड कैसे जमा करें?',faq1a:'होम पेज पर "जमा" बटन पर टैप करें।',faq2q:'अपना खाता कैसे सुरक्षित करें?',faq2a:'सुरक्षा अनुभाग से 2FA और एंटी-फ़िशिंग कोड सक्षम करें।',faq3q:'क्या प्लेटफ़ॉर्म वास्तविक है?',faq3a:'यह एक प्रशिक्षण प्लेटफ़ॉर्म है (पेपर ट्रेडिंग) वास्तविक कीमतों के साथ।',liveChat:'लाइव चैट',liveChatSub:'24/7 समर्थन',email:'ईमेल',searchPh:'सिक्का खोजें (BTC, ETH)...',totalAssets:'कुल संपत्ति (USDT)',deposit:'जमा',withdraw:'निकासी',transfer:'स्थानांतरण',more:'और',liveMarkets:'शीर्ष लाइव बाज़ार',viewAll:'सभी देखें ›',copy:'कॉपी',supportMsg:'हमारी सपोर्ट टीम जल्द संपर्क करेगी',kycId:'राष्ट्रीय पहचान पत्र',kycPass:'पासपोर्ट',kycLic:'ड्राइविंग लाइसेंस',langChanged:'भाषा बदल गई',msgSaved:'सफलतापूर्वक सहेजा गया',msg2faOn:'2FA सक्षम',msg2faOff:'2FA अक्षम',msgBioOn:'बायोमेट्रिक सक्षम',msgBioOff:'बायोमेट्रिक अक्षम',msgAntiEmpty:'कृपया कोड दर्ज करें',msgNoUser:'उपयोगकर्ता नहीं मिला',msgPassWrong:'वर्तमान पासवर्ड गलत',msgPassShort:'पासवर्ड बहुत छोटा (कम से कम 8)',msgPassMismatch:'पासवर्ड मेल नहीं खाते',msgPassChanged:'पासवर्ड बदल गया'};
I18N.ur={security:'تحفظ و سيکیورٹی',kyc:'شناخت کی توثیق (KYC)',settings:'ترتیبات و زبان',help:'مدد و معاونت',logout:'لاگ آؤٹ',changePass:'پاس ورڈ تبدیل کریں',changePassSub:'اپنا پاس ورڈ باقاعدگی سے اپ ڈیٹ کریں',twofa:'دو عناصر توثیق',twofaSub:'لاگ ان پر اضافی تحفظ',biometric:'فنگر پرنٹ / چہرہ',biometricSub:'تیز لاگ ان',antiTitle:'اینٹی فشنگ کوڈ',save:'محفوظ کریں',lastLogin:'آخری لاگ ان',curPass:'موجودہ پاس ورڈ',newPass:'نیا پاس ورڈ',confPass:'پاس ورڈ کی تصدیق',saveNewPass:'پاس ورڈ محفوظ کریں',kycVerified:'تصدیق شدہ اکاؤنٹ',kycDesc:'آپ کی شناخت کامیابی سے تصدیق ہو گئی۔ مکمل رسائی۔',docType:'دستاویز کی قسم',status:'حیثیت',verified2:'✓ تصدیق شدہ',level:'توثیق کی سطح',language:'زبان',faq1q:'رقم کیسے جمع کروں؟',faq1a:'ہوم پیج پر "ڈپازٹ" بٹن دبائیں۔',faq2q:'اپنے اکاؤنٹ کو کیسے محفوظ کروں؟',faq2a:'سیکیورٹی سیکشن سے 2FA اور اینٹی فشنگ کوڈ آن کریں۔',faq3q:'کیا پلیٹ فارم اصلی ہے؟',faq3a:'یہ ایک تربیتی پلیٹ فارم ہے (پیپر ٹریڈنگ) اصل قیمتوں کے ساتھ۔',liveChat:'لائو چیٹ',liveChatSub:'24/7 معاونت',email:'ای میل',searchPh:'سکہ تلاش کریں (BTC, ETH)...',totalAssets:'کل اثاثہ (USDT)',deposit:'ڈپازٹ',withdraw:'نکالیں',transfer:'منتقلی',more:'مزید',liveMarkets:'سرفہرست لائو مارکیٹ',viewAll:'سب دیکھیں ›',copy:'کاپی',supportMsg:'ہماری ٹیم جلد رابطہ کرے گی',kycId:'قومی شناختی کارڈ',kycPass:'پاسپورٹ',kycLic:'ڈرائیونگ لائسنس',langChanged:'زبان تبدیل ہو گئی',msgSaved:'کامیابی سے محفوظ',msg2faOn:'2FA فعال',msg2faOff:'2FA غیر فعال',msgBioOn:'بائومیٹرک فعال',msgBioOff:'بائومیٹرک غیر فعال',msgAntiEmpty:'براء مہربانی کوڈ درج کریں',msgNoUser:'صارف نہیں ملا',msgPassWrong:'موجودہ پاس ورڈ غلط ہے',msgPassShort:'پاس ورڈ بہت چھوٹا (کم از کم 8)',msgPassMismatch:'پاس ورڈ میل نہیں کھاتے',msgPassChanged:'پاس ورڈ تبدیل ہو گیا'};

I18N.pt={security:'Segurança e Proteção',kyc:'Verificação de identidade (KYC)',settings:'Configurações e Idioma',help:'Ajuda e Suporte',logout:'Sair',changePass:'Alterar senha',changePassSub:'Atualize sua senha regularmente',twofa:'Autenticação de dois fatores',twofaSub:'Proteção extra no login',biometric:'Digital / Rosto',biometricSub:'Login rápido',antiTitle:'Código anti-phishing',save:'Salvar',lastLogin:'Último login',curPass:'Senha atual',newPass:'Nova senha',confPass:'Confirmar senha',saveNewPass:'Salvar senha',kycVerified:'Conta verificada',kycDesc:'Sua identidade foi verificada com sucesso. Acesso completo.',docType:'Tipo de documento',status:'Status',verified2:'✓ Verificado',level:'Nível de verificação',language:'Idioma',faq1q:'Como deposito fundos?',faq1a:'Toque em "Depósito" na página inicial e siga os passos.',faq2q:'Como protejo minha conta?',faq2a:'Ative o 2FA e o código anti-phishing na seção Segurança.',faq3q:'A plataforma é real?',faq3a:'Esta é uma plataforma de treino (paper trading) com preços reais.',liveChat:'Chat ao vivo',liveChatSub:'Suporte 24/7',email:'E-mail',searchPh:'Buscar moeda (BTC, ETH)...',totalAssets:'Ativos totais (USDT)',deposit:'Depositar',withdraw:'Sacar',transfer:'Transferir',more:'Mais',liveMarkets:'Principais mercados ao vivo',viewAll:'Ver tudo ›',copy:'Copiar',supportMsg:'Nossa equipe entrará em contato em breve',kycId:'Documento de identidade',kycPass:'Passaporte',kycLic:'Carteira de motorista',langChanged:'Idioma alterado',msgSaved:'Salvo com sucesso',msg2faOn:'2FA ativado',msg2faOff:'2FA desativado',msgBioOn:'Biometria ativada',msgBioOff:'Biometria desativada',msgAntiEmpty:'Digite um código',msgNoUser:'Usuário não encontrado',msgPassWrong:'Senha atual incorreta',msgPassShort:'Senha muito curta (mín 8)',msgPassMismatch:'As senhas não coincidem',msgPassChanged:'Senha alterada'};
I18N.id={security:'Keamanan & Perlindungan',kyc:'Verifikasi Identitas (KYC)',settings:'Pengaturan & Bahasa',help:'Bantuan & Dukungan',logout:'Keluar',changePass:'Ubah kata sandi',changePassSub:'Perbarui kata sandi secara berkala',twofa:'Autentikasi Dua Faktor',twofaSub:'Perlindungan ekstra saat masuk',biometric:'Sidik jari / Wajah',biometricSub:'Masuk cepat',antiTitle:'Kode anti-phishing',save:'Simpan',lastLogin:'Login terakhir',curPass:'Kata sandi saat ini',newPass:'Kata sandi baru',confPass:'Konfirmasi kata sandi',saveNewPass:'Simpan kata sandi',kycVerified:'Akun terverifikasi',kycDesc:'Identitas Anda berhasil diverifikasi. Akses penuh.',docType:'Jenis dokumen',status:'Status',verified2:'✓ Terverifikasi',level:'Tingkat verifikasi',language:'Bahasa',faq1q:'Bagaimana cara menyetor dana?',faq1a:'Ketuk tombol "Setor" di halaman utama dan ikuti langkahnya.',faq2q:'Bagaimana melindungi akun saya?',faq2a:'Aktifkan 2FA dan kode anti-phishing di bagian Keamanan.',faq3q:'Apakah platform ini nyata?',faq3a:'Ini platform pelatihan (paper trading) dengan harga pasar nyata.',liveChat:'Obrolan langsung',liveChatSub:'Dukungan 24/7',email:'Email',searchPh:'Cari koin (BTC, ETH)...',totalAssets:'Total Aset (USDT)',deposit:'Setor',withdraw:'Tarik',transfer:'Transfer',more:'Lainnya',liveMarkets:'Pasar Langsung Teratas',viewAll:'Lihat semua ›',copy:'Salin',supportMsg:'Tim dukungan kami akan segera menghubungi Anda',kycId:'Kartu Identitas',kycPass:'Paspor',kycLic:'SIM',langChanged:'Bahasa diubah',msgSaved:'Berhasil disimpan',msg2faOn:'2FA aktif',msg2faOff:'2FA nonaktif',msgBioOn:'Biometrik aktif',msgBioOff:'Biometrik nonaktif',msgAntiEmpty:'Masukkan kode',msgNoUser:'Pengguna tidak ditemukan',msgPassWrong:'Kata sandi saat ini salah',msgPassShort:'Kata sandi terlalu pendek (min 8)',msgPassMismatch:'Kata sandi tidak cocok',msgPassChanged:'Kata sandi diubah'};

I18N.ja={security:'セキュリティと保護',kyc:'本人確認 (KYC)',settings:'設定と言語',help:'ヘルプとサポート',logout:'ログアウト',changePass:'パスワード変更',changePassSub:'定期的にパスワードを更新',twofa:'2段階認証 (2FA)',twofaSub:'ログイン時の追加保護',biometric:'指紋 / 顔認証',biometricSub:'素早いログイン',antiTitle:'アンチフィッシングコード',save:'保存',lastLogin:'最終ログイン',curPass:'現在のパスワード',newPass:'新しいパスワード',confPass:'パスワード確認',saveNewPass:'パスワードを保存',kycVerified:'認証済みアカウント',kycDesc:'本人確認が完了しました。フルアクセス可能。',docType:'書類の種類',status:'ステータス',verified2:'✓ 認証済み',level:'認証レベル',language:'言語',faq1q:'入金方法は？',faq1a:'ホーム画面の「入金」をタップし手順に従います。',faq2q:'アカウントを守るには？',faq2a:'セキュリティで 2FA とアンチフィッシングコードを有効化。',faq3q:'このプラットフォームは本物？',faq3a:'これは実際の市場価格を使う練習プラットフォーム（ペーパートレード）です。',liveChat:'ライブチャット',liveChatSub:'24時間サポート',email:'メール',searchPh:'通貨を検索 (BTC, ETH)...',totalAssets:'総資産 (USDT)',deposit:'入金',withdraw:'出金',transfer:'送金',more:'もっと',liveMarkets:'人気マーケット',viewAll:'すべて見る ›',copy:'コピー',supportMsg:'サポートチームがまもなくご連絡します',kycId:'身分証',kycPass:'パスポート',kycLic:'運転免許証',langChanged:'言語を変更しました',msgSaved:'保存しました',msg2faOn:'2FA 有効',msg2faOff:'2FA 無効',msgBioOn:'生体認証 有効',msgBioOff:'生体認証 無効',msgAntiEmpty:'コードを入力してください',msgNoUser:'ユーザーが見つかりません',msgPassWrong:'現在のパスワードが違います',msgPassShort:'パスワードが短すぎます（最少8文字）',msgPassMismatch:'パスワードが一致しません',msgPassChanged:'パスワードを変更しました'};
I18N.ko={security:'보안 및 보호',kyc:'신원 인증 (KYC)',settings:'설정 및 언어',help:'도움말 및 지원',logout:'로그아웃',changePass:'비밀번호 변경',changePassSub:'정기적으로 비밀번호를 업데이트',twofa:'2단계 인증 (2FA)',twofaSub:'로그인 시 추가 보호',biometric:'지문 / 얼굴',biometricSub:'빠른 로그인',antiTitle:'피싱 방지 코드',save:'저장',lastLogin:'마지막 로그인',curPass:'현재 비밀번호',newPass:'새 비밀번호',confPass:'비밀번호 확인',saveNewPass:'비밀번호 저장',kycVerified:'인증된 계정',kycDesc:'신원이 성공적으로 인증되었습니다. 전체 액세스 가능.',docType:'서류 유형',status:'상태',verified2:'✓ 인증됨',level:'인증 단계',language:'언어',faq1q:'자금을 어떻게 입금하나요?',faq1a:'홈 화면에서 "입금" 버튼을 누르고 단계를 따르세요.',faq2q:'계정을 어떻게 보호하나요?',faq2a:'보안 섹션에서 2FA와 피싱 방지 코드를 활성화하세요.',faq3q:'이 플랫폼은 실제인가요?',faq3a:'실제 시장 가격을 사용하는 연습 플랫폼(모의 거래)입니다.',liveChat:'라이브 채팅',liveChatSub:'24/7 지원',email:'이메일',searchPh:'코인 검색 (BTC, ETH)...',totalAssets:'총 자산 (USDT)',deposit:'입금',withdraw:'출금',transfer:'이체',more:'더보기',liveMarkets:'인기 실시간 시장',viewAll:'전체 보기 ›',copy:'복사',supportMsg:'지원팀이 곳 연락드리겠습니다',kycId:'신분증',kycPass:'여권',kycLic:'운전면허증',langChanged:'언어가 변경됨',msgSaved:'저장됨',msg2faOn:'2FA 활성화',msg2faOff:'2FA 비활성화',msgBioOn:'생체인증 활성화',msgBioOff:'생체인증 비활성화',msgAntiEmpty:'코드를 입력하세요',msgNoUser:'사용자를 찾을 수 없음',msgPassWrong:'현재 비밀번호가 틀렸습니다',msgPassShort:'비밀번호가 너무 짧음 (최소 8자)',msgPassMismatch:'비밀번호가 일치하지 않음',msgPassChanged:'비밀번호가 변경됨'};

/* ===== الماسح الضوئي (QR) — ملء الشاشة: بعد المسح يظهر العنوان فوراً ويسمح بإدخال المبلغ والإرسال ===== */
var _scanStream=null,_scanRAF=null,_scanDet=null,_scanDone=false,_scanAddr='';
var SCAN_TOKEN=(sess&&sess.token)||localStorage.getItem('apex_token')||'';
function _showStage(){var s=document.getElementById('scanStage'),r=document.getElementById('scanResult');if(s)s.style.display='';if(r)r.style.display='none';}
function _showResult(){var s=document.getElementById('scanStage'),r=document.getElementById('scanResult');if(s)s.style.display='none';if(r)r.style.display='block';}
function openScan(){var ov=document.getElementById('scanOv');if(!ov)return;ov.classList.remove('ok');_showStage();ov.classList.add('show');startScan();}
function closeScan(){var ov=document.getElementById('scanOv');if(ov){ov.classList.remove('show','ok');}stopScan();_showStage();}
async function startScan(){
  _scanDone=false;var v=document.getElementById('scanVid');
  try{_scanStream=await navigator.mediaDevices.getUserMedia({video:{facingMode:'environment'}});v.srcObject=_scanStream;await v.play();}
  catch(e){try{toast('تعذّر فتح الكاميرا — أدخل العنوان يدوياً');}catch(_){}
    // حتى لو تعذّرت الكاميرا، أظهر لوحة الإدخال اليدوية لإدخال العنوان والمبلغ
    showScanResult('');return;}
  if('BarcodeDetector' in window){try{_scanDet=new window.BarcodeDetector({formats:['qr_code']});}catch(e){_scanDet=null;}}
  loopScan();
}
async function loopScan(){
  if(_scanDone)return;var v=document.getElementById('scanVid');
  if(_scanDet&&v&&v.readyState>=2){try{var codes=await _scanDet.detect(v);if(codes&&codes.length){onScanResult(codes[0].rawValue||'');return;}}catch(e){}}
  _scanRAF=requestAnimationFrame(loopScan);
}
function onScanResult(val){if(_scanDone)return;_scanDone=true;stopScan();
  var ov=document.getElementById('scanOv');if(ov)ov.classList.add('ok');
  var addr=String(val||'').trim();
  try{toast('✓ تمّ مسح الرمز بنجاح');}catch(e){}
  // أظهر العنوان فوراً داخل الشاشة (بدون الانتقال لصفحة أخرى)
  setTimeout(function(){showScanResult(addr);},450);
}
function showScanResult(addr){
  _scanAddr=String(addr||'').trim();
  var a=document.getElementById('srAddr');if(a)a.textContent=_scanAddr||'— (أدخل العنوان يدوياً)';
  if(!_scanAddr){var a2=document.getElementById('srAddr');if(a2){a2.contentEditable='true';a2.style.borderColor='var(--gold2)';}}
  _showResult();
  var amt=document.getElementById('srAmt');if(amt){try{amt.focus();}catch(e){}}
}
function scanRescan(){var ov=document.getElementById('scanOv');if(ov)ov.classList.remove('ok');_scanAddr='';_showStage();startScan();}
async function scanSend(){
  var addrEl=document.getElementById('srAddr');
  var addr=(_scanAddr|| (addrEl?String(addrEl.textContent||'').trim():'') ).replace(/^—.*$/,'').trim();
  var cur=(document.getElementById('srCur').value||'USDT').trim().toUpperCase();
  var amt=parseFloat(document.getElementById('srAmt').value);
  if(!addr){toast('أدخل عنوان السحب');return;}
  if(!/^[A-Z0-9]{2,12}$/.test(cur)){toast('رمز عملة غير صالح');return;}
  if(!(amt>0)){toast('أدخل مبلغاً صحيحاً');return;}
  var btn=document.getElementById('srSend');if(btn){btn.disabled=true;btn.textContent='جارٍ الإرسال…';}
  try{
    var r=await fetch('/api/wallet/withdraw',{method:'POST',headers:{'Content-Type':'application/json','Authorization':'Bearer '+SCAN_TOKEN},body:JSON.stringify({amount:amt,currency:cur,address:addr})});
    var d={};try{d=await r.json();}catch(e){}
    if(r.ok&&d&&d.ok){
      toast('✓ تمّ إرسال '+amt+' '+cur+' بنجاح');
      setTimeout(function(){closeScan();},900);
    }else{
      var er=(d&&d.error)||'';
      var msg=er==='account_not_approved'?'حسابك قيد المراجعة — السحب متاح بعد توثيق الإدارة':
              (er==='insufficient_balance'?'الرصيد غير كافٍ':
              (er==='balance_frozen'?'⛔ الرصيد مجمّد — لا يمكن تنفيذ السحب':
              (er==='banned'?'الحساب محظور':'تعذّر الإرسال')));
      toast(msg);
    }
  }catch(e){toast('تعذّر الاتصال بالسيرفر');}
  if(btn){btn.disabled=false;btn.textContent='إرسال';}
}
function stopScan(){
  if(_scanRAF){cancelAnimationFrame(_scanRAF);_scanRAF=null;}
  if(_scanStream){try{_scanStream.getTracks().forEach(function(t){t.stop();});}catch(e){}_scanStream=null;}
}

initAll();

;

(function(){
  if(window.__tabSwipe)return;window.__tabSwipe=1;
  var ROWS=[{box:'.mcats',item:'.mcat',act:'on',min:40}];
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

;

/* Upward swipe navigation removed. News opens only from the yellow button. */

window.addEventListener('apex:display-currency',()=>{const body=$('cmpBody');if(body)updateMarketRows(body,catSyms(activeCat).filter(s=>mktMap[s]));});
document.addEventListener('error',e=>{if(e.target.matches?.('#cmpBody .coin-real-image'))e.target.style.visibility='hidden';},true);
$('cmpBody').addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){const row=e.target.closest('tr[data-ui-value]');if(row){e.preventDefault();location.href=row.dataset.uiValue;}}});

// Also covers language changes made by the shared settings page, without polling.
new MutationObserver(function(){homeMarketLabels();renderMarkets();}).observe(document.documentElement,{attributes:true,attributeFilter:['lang']});
homeMarketLabels();
