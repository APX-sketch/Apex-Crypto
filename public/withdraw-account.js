
(function(){try{var s=JSON.parse(localStorage.getItem('skygo_session')||'null');var t=(s&&s.token)||localStorage.getItem('apex_token')||'';if(!t){location.replace('login.html?next=withdraw.html');}}catch(e){location.replace('login.html?next=withdraw.html');}})();


const $=id=>document.getElementById(id);
const fmt=(n,d=2)=>Number(n).toLocaleString('en-US',{minimumFractionDigits:d,maximumFractionDigits:d});
function toast(m,t){var e=$('toast');e.textContent=m;e.className='toast show '+(t||'');clearTimeout(e._t);e._t=setTimeout(function(){e.className='toast '+(t||'');},3200);}

/* === الجلسة === */
const SESS=(function(){try{return JSON.parse(localStorage.getItem('skygo_session')||'null')||{};}catch(e){return {};}})();
const TOKEN=(SESS&&SESS.token)||localStorage.getItem('apex_token')||'';
function authHeaders(extra){var h=extra||{};h['Authorization']='Bearer '+TOKEN;return h;}
function logout(){location.replace('login.html?next=withdraw.html');}

/* === الحالة === */
const CATALOG=['USDT','BTC','ETH','BNB','SOL','XRP','ADA','DOGE','TRX','LTC'];
var wallet={}, locked={}, priceMap={}, sel='USDT';
var pending=null;      // {amount,currency,address} المرتبطة بالرمز الحالي
var cooldownTimer=null;
function priceOf(b){return b==='USDT'?1:(priceMap[b+'USDT']||0);}
function avail(b){return Math.max(0,(Number(wallet[b])||0)-(Number(locked[b])||0));}

function renderCoins(){
  var box=$('coins');box.textContent='';
  CATALOG.forEach(function(b){
    var d=document.createElement('div');
    d.className='chip'+(b===sel?' sel':'');
    d.textContent=b;          /* textContent: لا HTML من أي مصدر */
    d.onclick=function(){pickCoin(b);};
    box.appendChild(d);
  });
}
function syncBal(){$('curBal').textContent=fmt(avail(sel),avail(sel)>=1?4:6);}
function pickCoin(b){sel=b;renderCoins();$('curLbl').textContent=b;syncBal();$('amt').value='';onAmt();}
function setMax(){$('amt').value=avail(sel);onAmt();}
function setPct(p){var bal=avail(sel);var v=bal*p;$('amt').value=p===1?bal:parseFloat(v.toFixed(bal>=1?6:8));onAmt();}
function onAmt(){
  var v=parseFloat($('amt').value)||0;
  var bal=avail(sel);
  $('estVal').textContent='≈ $'+fmt(v*priceOf(sel),2);
  var addr=($('wAddr').value||'').trim();
  var ok=v>0 && v<=bal && addr.length>=6;
  $('submitBtn').className='btn'+(ok?'':' dis');
}
function onOtp(){
  var c=($('otpCode').value||'').replace(/\D/g,'').slice(0,6);
  $('otpCode').value=c;
  $('confirmBtn').className='btn'+(c.length===6?'':' dis');
}

async function refreshWallet(){
  if(!TOKEN){logout();return;}
  try{
    var r=await fetch('/api/wallet/me',{headers:authHeaders()});
    if(r.status===401||r.status===403){logout();return;}
    if(!r.ok)return;
    var d=await r.json();
    wallet={};var b=d.balances||{};for(var k in b){wallet[String(k).toUpperCase()]=Number(b[k])||0;}
    locked={};var l=d.locked||{};for(var k2 in l){locked[String(k2).toUpperCase()]=Number(l[k2])||0;}
    syncBal();onAmt();
  }catch(e){}
}

async function loadPrices(){
  try{
    var r=await fetch('/api/markets',{headers:{'Accept':'application/json'}});
    if(!r.ok)return;
    var arr=await r.json();
    if(Array.isArray(arr)){arr.forEach(function(d){if(d&&d.symbol){var p=parseFloat(d.lastPrice!=null?d.lastPrice:d.price);if(isFinite(p))priceMap[d.symbol]=p;}});}
    onAmt();
  }catch(e){}
}

/* === الخطوة 1: طلب رمز مرتبط بالعملية === */
async function startWithdraw(){
  var v=parseFloat($('amt').value)||0;
  var bal=avail(sel);
  var addr=($('wAddr').value||'').trim();
  if(v<=0){toast('أدخل مبلغاً صحيحاً','err');return;}
  if(v>bal){toast('الرصيد المتاح غير كافٍ — المتاح '+fmt(bal,4)+' '+sel,'err');return;}
  if(addr.length<6){toast('أدخل عنوان محفظة صحيح','err');return;}
  if(addr===lastMyAddr){toast('لا يمكن السحب إلى عنوان حسابك نفسه','err');return;}
  if(!TOKEN){logout();return;}
  var btn=$('submitBtn');btn.className='btn dis';btn.textContent='جارٍ إرسال الرمز...';
  try{
    var r=await fetch('/api/wallet/withdraw/request-otp',{method:'POST',headers:authHeaders({'Content-Type':'application/json'}),body:JSON.stringify({amount:v,currency:sel,address:addr})});
    var d=await r.json().catch(function(){return {};});
    btn.textContent='متابعة';
    if(r.status===401){logout();return;}
    if(r.status===503||d.error==='mail_unavailable'){
      toast('إرسال رمز التحقق بالبريد غير متاح حالياً — ما بنقدر ننفّذ السحب. تواصل مع الدعم.','err');
      onAmt();return;
    }
    if(r.status===403){
      toast(d.error==='account_not_approved'?'حسابك قيد المراجعة — السحب بعد التوثيق':(d.error==='balance_frozen'?'رصيدك مجمّد مؤقتاً':'الحساب محظور'),'err');
      onAmt();return;
    }
    if(!r.ok){toast(msgFor(d.error),'err');onAmt();return;}
    pending={amount:v,currency:sel,address:addr};
    $('otpEmail').textContent=d.email||'بريدك الإلكتروني';
    $('otpSum').textContent=fmt(v,v>=1?4:6)+' '+sel;
    $('otpCode').value='';onOtp();
    $('stage1').style.display='none';$('stage2').classList.add('on');
    $('otpCode').focus();
    startCooldown(Number(d.expiresInSec)||300);
    toast('أرسلنا رمز التحقق إلى بريدك','ok');
  }catch(e){btn.textContent='متابعة';toast('تعذّر الاتصال بالسيرفر','err');onAmt();}
}

function startCooldown(sec){
  var left=Math.min(60,sec||60);
  var b=$('resendBtn');b.disabled=true;
  clearInterval(cooldownTimer);
  function tick(){b.textContent='إعادة الإرسال ('+left+')';if(left<=0){b.disabled=false;b.textContent='إعادة الإرسال';clearInterval(cooldownTimer);return;}left--;}
  tick();cooldownTimer=setInterval(tick,1000);
}

/* === إعادة إرسال (تفاصيل نفس العملية) === */
async function resendOtp(){
  if(!pending){backToEdit();return;}
  $('resendBtn').disabled=true;
  try{
    var r=await fetch('/api/wallet/withdraw/request-otp',{method:'POST',headers:authHeaders({'Content-Type':'application/json'}),body:JSON.stringify(pending)});
    var d=await r.json().catch(function(){return {};});
    if(r.ok){toast('تم إرسال رمز جديد','ok');startCooldown(Number(d.expiresInSec)||300);}
    else if(d.error==='mail_unavailable'){toast('البريد غير متاح حالياً — جرّب لاحقاً','err');$('resendBtn').disabled=false;}
    else{toast(msgFor(d.error),'err');$('resendBtn').disabled=false;}
  }catch(e){toast('تعذّر الاتصال','err');$('resendBtn').disabled=false;}
}

function backToEdit(){
  pending=null;clearInterval(cooldownTimer);
  $('stage2').classList.remove('on');$('stage1').style.display='block';
  $('otpCode').value='';$('confirmBtn').className='btn dis';
  refreshWallet();
}

/* === الخطوة 2: تأكيد السحب بالرمز === */
async function submitWithdraw(){
  var code=($('otpCode').value||'').replace(/\D/g,'');
  if(!pending){backToEdit();return;}
  if(code.length!==6){toast('أدخل الرمز المكوّن من 6 أرقام','err');return;}
  var btn=$('confirmBtn');btn.className='btn dis';btn.textContent='جارٍ التنفيذ...';
  try{
    var r=await fetch('/api/wallet/withdraw',{method:'POST',headers:authHeaders({'Content-Type':'application/json'}),body:JSON.stringify({amount:pending.amount,currency:pending.currency,address:pending.address,otp:code})});
    var d=await r.json().catch(function(){return {};});
    if(r.status===401){logout();return;}
    if(!r.ok){
      btn.textContent='تأكيد السحب';btn.className='btn';
      if(d.error==='otp_transaction_mismatch'){
        toast('تغيّرت تفاصيل العملية — أعد طلب رمز جديد','err');backToEdit();return;
      }
      if(d.error==='insufficient_balance'){
        var m='الرصيد المتاح غير كافٍ';
        if(typeof d.available==='number'){m+=' — المتاح '+fmt(d.available,4)+' '+pending.currency;if(typeof d.locked==='number'&&d.locked>0)m+=' (المحجوز '+fmt(d.locked,4)+')';}
        toast(m,'err');refreshWallet();return;
      }
      toast(msgFor(d.error),'err');
      return;
    }
    if(d.balances){wallet={};for(var k in d.balances){wallet[String(k).toUpperCase()]=Number(d.balances[k])||0;}}
    toast('تم تنفيذ السحب '+fmt(pending.amount,pending.amount>=1?4:6)+' '+pending.currency,'ok');
    setTimeout(function(){location.href='wallet.html';},1100);
  }catch(e){btn.textContent='تأكيد السحب';btn.className='btn';toast('تعذّر الاتصال بالسيرفر','err');}
}

function msgFor(code){
  var m={invalid_amount:'مبلغ غير صالح',bad_currency:'العملة غير مدعومة',address_required:'أدخل عنوان المحفظة',
    insufficient_balance:'الرصيد غير كافٍ',self_transfer:'لا يمكن السحب إلى عنوان حسابك',
    recipient_banned:'حساب المستلم محظور',otp_invalid:'الرمز غير صحيح',otp_expired:'انتهت صلاحية الرمز — اطلب رمزاً جديداً',
    otp_attempts:'محاولات كثيرة — اطلب رمزاً جديداً',otp_transaction_mismatch:'تغيّرت تفاصيل العملية — ابدأ من جديد',
    mail_unavailable:'إرسال البريد غير متاح حالياً',account_not_approved:'الحساب قيد المراجعة',balance_frozen:'الرصيد مجمّد مؤقتاً'};
  return m[code]||('تعذّر تنفيذ السحب'+(code?' ('+code+')':''));
}

/* === عنوان إيداعك (لمنع السحب لنفسك) === */
var lastMyAddr='';
(async function(){
  if(!TOKEN)return;
  try{var r=await fetch('/api/wallet/me',{headers:authHeaders()});if(!r.ok)return;var d=await r.json();lastMyAddr=String(d.depositAddress||'');}catch(e){}
})();

/* === تعبئة العنوان: من ماسح QR فقط (لا من رابط خارجي) ===
   كان الكود يقرأ ?addr= من الرابط — أي رابط يفتحه المستخدم كان يقدر يجهّز
   عنوان مهاجم جاهز للسحب. أُلغي، وبقي مسح QR مع تحذير ظاهر. === */
(function initAddr(){
  try{
    var a=localStorage.getItem('apex_scan_addr');
    if(a){$('wAddr').value=String(a).slice(0,120);localStorage.removeItem('apex_scan_addr');$('addrWarn').style.display='flex';}
  }catch(e){}
})();

renderCoins(); pickCoin('USDT'); refreshWallet(); loadPrices();
setInterval(function(){if(!document.hidden)refreshWallet();},8000);
setInterval(function(){if(!document.hidden)loadPrices();},10000);

document.querySelector('[data-account-event-click="withdraw-0"]')?.addEventListener("click",function(){location.href='wallet.html';});
document.querySelector('[data-account-event-input="withdraw-1"]')?.addEventListener("input",function(){onAmt();});
document.querySelector('[data-account-event-click="withdraw-2"]')?.addEventListener("click",function(){setMax();});
document.querySelector('[data-account-event-click="withdraw-3"]')?.addEventListener("click",function(){setPct(.25);});
document.querySelector('[data-account-event-click="withdraw-4"]')?.addEventListener("click",function(){setPct(.5);});
document.querySelector('[data-account-event-click="withdraw-5"]')?.addEventListener("click",function(){setPct(.75);});
document.querySelector('[data-account-event-click="withdraw-6"]')?.addEventListener("click",function(){setPct(1);});
document.querySelector('[data-account-event-input="withdraw-7"]')?.addEventListener("input",function(){onAmt();});
document.querySelector('[data-account-event-click="withdraw-8"]')?.addEventListener("click",function(){startWithdraw();});
document.querySelector('[data-account-event-input="withdraw-9"]')?.addEventListener("input",function(){onOtp();});
document.querySelector('[data-account-event-click="withdraw-10"]')?.addEventListener("click",function(){resendOtp();});
document.querySelector('[data-account-event-click="withdraw-11"]')?.addEventListener("click",function(){submitWithdraw();});
document.querySelector('[data-account-event-click="withdraw-12"]')?.addEventListener("click",function(){backToEdit();});