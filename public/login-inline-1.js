
const $=id=>document.getElementById(id);
(function(){try{var q=new URLSearchParams(location.search).get('email');if(q){$('email').value=decodeURIComponent(q);setTimeout(function(){checkEmail();},200);}}catch(e){}})();
function getNext(){
  var p=new URLSearchParams(location.search);
  var n=p.get('next')||'index.html';
  try{n=decodeURIComponent(n);}catch(e){}
  n=String(n||'').replace(/^\/+/, '');
  // اسمح بأسماء صفحات بسيطة فقط (منع أي إعادة توجيه خارجية أو javascript:)
  return /^[a-zA-Z0-9_\-]+\.html([?#].*)?$/.test(n) ? n : 'index.html';
}
function showMsg(t,cls){
  const ob=document.getElementById('otpBox');
  const id=(ob&&!ob.classList.contains('hide'))?'msg2':'msg';
  ['msg','msg2'].forEach(function(k){var e=document.getElementById(k);if(e&&k!==id){e.textContent='';e.className='msg';}});
  const m=document.getElementById(id); if(!m)return;
  m.textContent=t;m.className='msg '+(cls||'err');
}
var EMAIL_OK='';
function setFieldErr(fldId,txId,msg){
  var f=$(fldId);if(!f)return;
  if(msg){f.classList.add('bad');f.classList.remove('good');var t=$(txId);if(t)t.textContent=msg;var i=f.querySelector('input');if(i)i.focus();}
  else{f.classList.remove('bad');f.classList.remove('good');}
}
function emailValid(v){return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(v||''));}
function phoneValid(v){return /^\+?[0-9]{8,15}$/.test(String(v||'').replace(/[\s-]/g,''));}
function maskEmail(v){
  v=String(v||'');
  var at=v.indexOf('@');
  if(at<1)return v;
  var n=v.slice(0,at),d=v.slice(at);
  return (n.length<=2?n[0]+'*':n[0]+'*'.repeat(Math.min(4,n.length-1)))+d;
}
function clearEmail(){var e=$('email');if(e){e.value='';}setFieldErr('fldEmail','emailErr','');clearMsgSoft();syncClear();try{e.focus();}catch(x){}}
function syncClear(){var e=$('email'),b=$('emailClear');if(e&&b){b.classList.toggle('show',!!e.value);}}
function togglePass(btn){var i=$('pass');if(!i)return;var show=i.type==='password';i.type=show?'text':'password';var sl=btn&&btn.querySelector('.slash');if(sl)sl.style.display=show?'':'none';}
function closeAuth(){
  // زر الإغلاق: عودة للصفحة السابقة إن كانت داخلية، وإلا للرئيسية
  try{
    var ref=document.referrer?new URL(document.referrer):null;
    if(ref&&ref.origin===location.origin&&ref.pathname!==location.pathname){history.back();return;}
  }catch(e){}
  location.href='index.html';
}
function passkeyLogin(){
  // Passkey = الدخول بالبصمة/الوجه المسجّلة على هذا الجهاز (WebAuthn)
  if(localStorage.getItem('apex_bio')==='1'&&localStorage.getItem('apex_bio_token')){
    doBioLogin();
  } else {
    showMsg('ما في مفتاح Passkey مسجّل على هذا الجهاز. سجّل بالبريد وكلمة المرور، وبعدها فعّل البصمة/الوجه من الإعدادات.','warn');
  }
}
/* المرحلة 1 — نتحقق من وجود البريد في قاعدة البيانات قبل طلب كلمة المرور */
async function checkEmail(){
  var email=($('email').value||'').trim().toLowerCase();
  clearMsgSoft();setFieldErr('fldEmail','emailErr','');
  if(!email||!emailValid(email)){return setFieldErr('fldEmail','emailErr','أدخل بريداً إلكترونياً صحيحاً');}
  var btn=$('nextBtn');
  btn.disabled=true;btn.classList.add('loading');btn.setAttribute('aria-busy','true');
  try{
    var r=await fetch('/api/auth/check-email?email='+encodeURIComponent(email));
    var d=await r.json().catch(function(){return{};});
    if(!r.ok){
      btn.disabled=false;btn.classList.remove('loading');btn.removeAttribute('aria-busy');
      setFieldErr('fldEmail','emailErr', r.status===429
        ? 'محاولات كثيرة — انتظر دقيقة وحاول مجدداً'
        : 'تعذّر التحقق الآن، حاول مجدداً');
      return;
    }
    if(!d || d.exists!==true){
      // بريد غير موجود: نبقى بالشاشة الأولى والحقل يصير أحمر — ما بيفوت لكلمة المرور
      btn.disabled=false;btn.classList.remove('loading');btn.removeAttribute('aria-busy');
      setFieldErr('fldEmail','emailErr','لا يوجد حساب بهذا البريد — أنشئ حساباً جديداً الآن');
      var al=document.getElementById('linksBox'); if(al) al.style.opacity='1';
      try{$('email').focus();$('email').select();}catch(e){}
      return;
    }
    if(d.banned){
      btn.disabled=false;btn.classList.remove('loading');btn.removeAttribute('aria-busy');
      setFieldErr('fldEmail','emailErr','هذا الحساب محظور — تواصل مع الدعم');
      return;
    }
    EMAIL_OK=email;btn.disabled=false;btn.classList.remove('loading');btn.removeAttribute('aria-busy');
    $('fldEmail').classList.remove('bad');$('fldEmail').classList.add('good');
    $('emailShown').textContent=maskEmail(email);
    var s1=$('step1'),s2=$('step2');
    s1.classList.add('leaving');
    setTimeout(function(){
      s1.style.display='none';s1.classList.remove('leaving');
      s2.classList.add('on','anim-r');
      window.scrollTo({top:0,behavior:'smooth'});
    },200);
    var bb=$('backBtn');if(bb)bb.classList.remove('hide');
    setTimeout(function(){try{$('pass').focus();}catch(e){}},80);
  }catch(e){
    btn.disabled=false;btn.classList.remove('loading');btn.removeAttribute('aria-busy');
    setFieldErr('fldEmail','emailErr','تعذّر الاتصال بالخادم، تحقّق من الشبكة وحاول مجدداً');
  }
}
function backToEmail(){
  var s2=$('step2'),s1=$('step1');
  s2.classList.remove('on','anim-r');
  s1.style.display='block';s1.classList.remove('leaving');
  void s1.offsetWidth;s1.classList.add('anim-l');
  if(s2) s2.classList.remove('anim-r');
  var bb=$('backBtn');if(bb)bb.classList.add('hide');
  setFieldErr('fldPass','passErr','');clearMsgSoft();
  try{$('pass').value='';}catch(e){}
  setTimeout(function(){try{$('email').focus();}catch(e){}},60);
}
function goRegister(){
  var em=($('email').value||'').trim();
  location.href='Landing.html'+(em?('?email='+encodeURIComponent(em)):'');
}
/* دخول Google / Apple — يحتاج إعداد المزوّد على السيرفر (راجع رسالة النشر) */
async function socialLogin(provider){
  clearMsgSoft();
  var btn=null;
  try{btn=event&&event.currentTarget;}catch(e){}
  try{
    var r=await fetch('/api/auth/oauth/config');
    var d=await r.json().catch(function(){return{};});
    var ok=(provider==='google')?!!(d&&d.google):!!(d&&d.apple);
    if(!ok){
      showMsg(provider==='google'
        ? 'تسجيل الدخول عبر Google غير مُفعّل بعد — يحتاج إعداد GOOGLE_CLIENT_ID على السيرفر. استخدم البريد وكلمة المرور.'
        : 'تسجيل الدخول عبر Apple غير مُفعّل بعد — يحتاج إعداد بيانات Apple على السيرفر. استخدم البريد وكلمة المرور.','warn');
      return;
    }
    location.href='/api/auth/oauth/'+provider+'/start?next='+encodeURIComponent(getNext());
  }catch(e){showMsg('تعذّر الاتصال بالخادم','err');}
}
window.checkEmail=checkEmail;window.backToEmail=backToEmail;window.goRegister=goRegister;window.socialLogin=socialLogin;window.clearEmail=clearEmail;window.togglePass=togglePass;window.closeAuth=closeAuth;window.passkeyLogin=passkeyLogin;
/* ================== شاشة تأكيد الرمز — 6 خانات ================== */
var OTP_EMAIL='';
var OTP_CODE='';
var OTP_LEFT=0, OTP_TIMER=null;
var OTP_TRIES=3, OTP_CODES=3;        // محاولات الرمز الحالي / الرموز قبل القفل
var OTP_MAX_TRIES=3, OTP_MAX_CODES=3;
var OTP_BUSY=false;
var OTP_LOCK_UNTIL=0, OTP_LOCK_TIMER=null;

function otpInputs(){return Array.prototype.slice.call(document.querySelectorAll('#otpRow input'));}
function otpValue(){return otpInputs().map(function(i){return i.value;}).join('');}
function otpClear(){
  otpInputs().forEach(function(i){i.value='';i.classList.remove('filled','bad');i.disabled=false;});
  syncOtpBtn();
}
function syncOtpBtn(){
  var b=document.getElementById('otpBtn'); if(!b)return;
  var v=otpValue();
  b.disabled = OTP_BUSY || OTP_LOCK_UNTIL>TODAY_NOW() || !/^\d{6}$/.test(v);
}
function TODAY_NOW(){return Date.now();}
function otpSetValue(code){
  code=String(code||'').replace(/\D/g,'').slice(0,6);
  var ins=otpInputs();
  ins.forEach(function(inp,k){
    inp.value=code[k]||'';
    inp.classList.toggle('filled',!!code[k]);
    inp.classList.remove('bad');
  });
  syncOtpBtn();
  if(code.length===6){try{ins[5].blur();}catch(e){}}
}
function otpFocusFirst(){var ins=otpInputs();if(ins.length){try{ins[0].focus();}catch(e){}}}
(function bindOtpRow(){
  var ins=otpInputs();
  ins.forEach(function(inp,k){
    inp.addEventListener('input',function(){
      var v=String(inp.value||'').replace(/\D/g,'');
      inp.value=v? v.slice(-1) : '';
      inp.classList.toggle('filled',!!inp.value);
      otpInputs().forEach(function(x){x.classList.remove('bad');});
      if(inp.value && k<ins.length-1){try{ins[k+1].focus();}catch(e){}}
      syncOtpBtn();
    });
    inp.addEventListener('keydown',function(e){
      if(e.key==='Backspace'){
        if(!inp.value && k>0){e.preventDefault();try{ins[k-1].focus();}catch(x){}ins[k-1].value='';ins[k-1].classList.remove('filled');syncOtpBtn();}
        else{inp.classList.remove('filled');setTimeout(syncOtpBtn,0);}
        return;
      }
      if(e.key==='ArrowLeft' && k>0){e.preventDefault();try{ins[k-1].focus();}catch(x){}return;}
      if(e.key==='ArrowRight' && k<ins.length-1){e.preventDefault();try{ins[k+1].focus();}catch(x){}return;}
      if(e.key==='Enter'){e.preventDefault();doVerify();}
    });
    inp.addEventListener('paste',function(e){
      var t='';
      try{t=(e.clipboardData||window.clipboardData).getData('text')||'';}catch(x){}
      t=String(t).replace(/\D/g,'');
      if(!t)return;
      e.preventDefault();
      otpSetValue(t);
      if(t.length<6){try{otpInputs()[Math.min(t.length,5)].focus();}catch(x){}}
    });
    inp.addEventListener('focus',function(){try{inp.select&&inp.select();}catch(e){}});
  });
})();

/* عدّاد 59 ثانية */
var OTP_DURATION=59;
function otpStartTimer(seconds){
  OTP_DURATION=Math.max(1,Math.min(900,Number(seconds)||59));
  OTP_LEFT=OTP_DURATION;
  if(OTP_TIMER){clearInterval(OTP_TIMER);OTP_TIMER=null;}
  otpPaintTimer();
  OTP_TIMER=setInterval(function(){
    OTP_LEFT--;
    if(OTP_LEFT<0)OTP_LEFT=0;
    otpPaintTimer();
    if(OTP_LEFT<=0){clearInterval(OTP_TIMER);OTP_TIMER=null;}
  },1000);
}
function otpStopTimer(){if(OTP_TIMER){clearInterval(OTP_TIMER);OTP_TIMER=null;}}
function otpPaintTimer(){
  var t=document.getElementById('otpTimer'); if(!t)return;
  var s=Math.max(0,OTP_LEFT);
  t.textContent=(s<10?'0':'')+s+' ث';
  t.classList.toggle('low', s<=20);
  var ring=document.getElementById('otpRing');
  if(ring){
    var pct=(s/OTP_DURATION)*100;
    ring.style.background='conic-gradient('+(s<=20?'#ff5a6a':'#f0b90b')+' '+(pct*3.6).toFixed(2)+'deg, rgba(255,255,255,.07) 0deg)';
    ring.classList.toggle('low', s<=20);
  }
}

/* محاولات / رموز */
function otpPaintTries(){
  var box=document.getElementById('otpTries');
  var bars=document.querySelectorAll('#otpCnt i');
  for(var i=0;i<bars.length;i++){
    bars[i].className = i<OTP_TRIES ? (OTP_TRIES<=1?'hot':'on') : '';
  }
  if(box){
    box.textContent = OTP_TRIES>0 ? ('متبقي '+OTP_TRIES+' من '+OTP_MAX_TRIES+' محاولات لهذا الرمز') : 'خلصت محاولات هذا الرمز — اطلب رمزاً جديداً';
    box.className='otp-tries'+(OTP_TRIES<=0?' zero':(OTP_TRIES===1?' hot':''));
  }
  var cl=document.getElementById('otpCodesLeft');
  if(cl) cl.textContent = OTP_CODES>0 ? ('رموز متبقية قبل الإيقاف: '+OTP_CODES) : '';
}
function otpSetNeedNewCode(){ 
  OTP_TRIES=0; otpPaintTries();
  otpInputs().forEach(function(i){i.value='';i.classList.remove('filled');i.disabled=true;});
  syncOtpBtn();
  var rs=document.getElementById('otpResend'); if(rs){rs.classList.remove('dis');rs.classList.add('pulse');}
}
function otpUnlockInputs(){
  otpInputs().forEach(function(i){i.disabled=false;i.value='';i.classList.remove('filled','bad');});
  var rs=document.getElementById('otpResend'); if(rs)rs.classList.remove('pulse');
  syncOtpBtn();
}

/* قفل 24 ساعة */
function otpLock(sec){
  sec=Number(sec)>0?Number(sec):86400;
  OTP_LOCK_UNTIL=Date.now()+sec*1000;
  otpStopTimer();
  otpInputs().forEach(function(i){i.value='';i.disabled=true;});
  var box=document.getElementById('otpLock');
  if(box){
    box.classList.add('on');
    var hrs=Math.round(sec/3600);
    var d=document.getElementById('otpLockTxt');
    if(d)d.textContent='تم إيقاف المحاولة على هذا الحساب لمدة '+hrs+' ساعة لحمايته. جرّب بعد انتهاء المدة.';
  }
  var rs=document.getElementById('otpResend'); if(rs)rs.classList.add('dis');
  otpPaintLock();
  if(OTP_LOCK_TIMER)clearInterval(OTP_LOCK_TIMER);
  OTP_LOCK_TIMER=setInterval(function(){
    otpPaintLock();
    if(Date.now()>=OTP_LOCK_UNTIL){clearInterval(OTP_LOCK_TIMER);OTP_LOCK_TIMER=null;otpUnlockAll();}
  },1000);
  syncOtpBtn();
}
function otpPaintLock(){
  var el=document.getElementById('otpLockClock'); if(!el)return;
  var s=Math.max(0,Math.ceil((OTP_LOCK_UNTIL-Date.now())/1000));
  var h=Math.floor(s/3600), m=Math.floor((s%3600)/60), r=s%60;
  el.textContent=(h<10?'0':'')+h+':'+(m<10?'0':'')+m+':'+(r<10?'0':'')+r;
}
function otpUnlockAll(){
  OTP_LOCK_UNTIL=0;
  var box=document.getElementById('otpLock'); if(box)box.classList.remove('on');
  var rs=document.getElementById('otpResend'); if(rs){rs.classList.remove('dis','pulse');}
  OTP_TRIES=OTP_MAX_TRIES; OTP_CODES=OTP_MAX_CODES; otpPaintTries();
  otpUnlockInputs(); otpFocusFirst();
}

function otpHideCard(){otpNote('');}
function showOtpDelivery(d){
  var code=String(d.devCode||'');
  var local=['localhost','127.0.0.1','[::1]'].indexOf(location.hostname)!==-1;
  if(local && /^\d{6}$/.test(code)){
    otpNote('وضع التطوير المحلي — رمز الدخول: '+code+' — لا تستخدمه على نسخة الإنتاج');
    showMsg('رمز التحقق ظاهر أسفل الخانات بنفس الصفحة — اكتبه لتأكيد الدخول.','ok');
  }else{otpNote('');showMsg('تم إرسال رمز التحقق إلى بريدك — اكتبه هون بنفس الصفحة.','ok');}
}
function otpNote(txt){
  /* نص فقط: لا يُدرج أي رابط قادم من الخادم (كان يُستخدم لحقن javascript: وتسريب رموز الدخول) */
  var n=document.getElementById('otpDevNote'); if(!n)return;
  n.textContent = txt ? String(txt) : '';
}

function openOtpScreen(email){
  OTP_EMAIL=email||'';
  var em=document.getElementById('otpEmail'); if(em)em.textContent=OTP_EMAIL||'بريدك';
  OTP_TRIES=OTP_MAX_TRIES; OTP_CODES=OTP_MAX_CODES;
  otpUnlockInputs(); otpHideCard(); otpNote(''); clearMsgSoft();
  var lk=document.getElementById('otpLock'); if(lk)lk.classList.remove('on');
  otpPaintTries(); otpPaintTimer();
  var cb=document.getElementById('credBox'); if(cb)cb.style.display='none';
  var ob=document.getElementById('otpBox'); if(ob)ob.classList.remove('hide');
  var bb=document.getElementById('backBtn'); if(bb)bb.classList.add('hide');
  var rs=document.getElementById('otpResend'); if(rs)rs.classList.remove('dis');
  if(window.scrollTo)window.scrollTo({top:0,behavior:'smooth'});
  setTimeout(otpFocusFirst,140);
}
function otpBack(){
  OTP_EMAIL='';OTP_CODE='';otpStopTimer();
  if(OTP_LOCK_TIMER){clearInterval(OTP_LOCK_TIMER);OTP_LOCK_TIMER=null;}
  otpHideCard(); otpNote(''); clearMsgSoft();
  var ob=document.getElementById('otpBox'); if(ob)ob.classList.add('hide');
  var cb=document.getElementById('credBox'); if(cb)cb.style.display='flex';
  var bb=document.getElementById('backBtn'); if(bb&&document.getElementById('step2').classList.contains('on'))bb.classList.remove('hide');
  try{document.getElementById('pass').focus();}catch(e){}
}
/* حُذف جلب الرمز من الخادم: كان يكشف رمز أي حساب لأي زائر (استيلاء حسابات) */
function fetchDevCode(email, cb){ if(cb)cb(''); }

var LOGIN_BUSY=false;
function loginFailureText(status,code){
  var messages={
    invalid_credentials:'البريد أو كلمة المرور غير صحيحة.',
    mail_unavailable:'تعذّر إرسال رمز الدخول بسبب إعداد البريد على السيرفر. لم يتم تسجيل الدخول. بعد إصلاح البريد اضغط إعادة إرسال الرمز؛ سيصلك على بريدك وتكتبه هون.',
    otp_storage_unavailable:'خدمة حفظ رموز الدخول غير متاحة. المشكلة من الخادم، وليست من كلمة المرور.',
    password_required:'أعد إدخال كلمة المرور ثم اطلب رمزاً جديداً.',
    otp_resend_failed:'تعذّر إرسال رمز جديد بسبب عطل بالخادم.',
    banned:'تم حظر هذا الحساب. تواصل مع الدعم.',
    pending:'حسابك قيد المراجعة من الإدارة.',
    rejected:'تم رفض طلب الحساب. تواصل مع الدعم.'
  };
  var text=messages[code] || (status===429?'طلبات كثيرة — انتظر قليلاً ثم حاول مجدداً.':
    (status>=500?'تعذّر تسجيل الدخول بسبب عطل بالخادم. ليست رسالة رفض لكلمة المرور.':
     (status===404?'مسار تسجيل الدخول غير موجود على الخادم المنشور.':
      (status===401?'تعذّر التحقق من بيانات الدخول.':'تعذّر إتمام تسجيل الدخول.'))));
  // Only a short machine code + HTTP status, never a token/password/raw server response.
  var safe=String(code||'unexpected_response').replace(/[^a-zA-Z0-9_]/g,'_').slice(0,48);
  return text+' [HTTP '+status+' / '+safe+']';
}
async function doLogin(){
  if(LOGIN_BUSY)return;
  const email=String(EMAIL_OK||document.getElementById('email').value).trim().toLowerCase();
  const pass=document.getElementById('pass').value;
  if(!email||!pass)return showMsg('الرجاء إدخال البريد وكلمة المرور');
  clearMsgSoft();setFieldErr('fldPass','passErr','');
  const btn=document.getElementById('submitBtn');LOGIN_BUSY=true;
  btn.disabled=true;btn.classList.add('loading');btn.setAttribute('aria-busy','true');
  const controller=new AbortController();const timeout=setTimeout(()=>controller.abort(),30000);
  try{
    const r=await fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,password:pass}),signal:controller.signal});
    const d=await r.json().catch(()=>({error:'non_json_response'}));
    if(!r.ok){
      if(d.error==='locked_24h'){openOtpScreen(email);showMsg(' ','ok');otpLock(d.retryAfterSec||86400);}
      else{
        if(d.error==='mail_unavailable'){openOtpScreen(email);otpStopTimer();OTP_LEFT=0;otpPaintTimer();otpInputs().forEach(function(i){i.disabled=true;});document.getElementById('otpBtn').disabled=true;}
        showMsg(loginFailureText(r.status,d.error),'err');
        if(r.status===401&&d.error==='invalid_credentials')setFieldErr('fldPass','passErr','البريد أو كلمة المرور غير صحيحة');
      }
      return;
    }
    if(d.otpRequired){
      openOtpScreen(d.email||email);otpStartTimer(d.expiresInSec);
      showOtpDelivery(d);
      return;
    }
    if(!d.ok||!d.token||!d.user){showMsg('ردّ الدخول غير مكتمل من الخادم [HTTP '+r.status+' / invalid_login_response]','err');return;}
    finishLogin(d);
  }catch(e){showMsg(e.name==='AbortError'?'انتهت مهلة اتصال الدخول. حاول مجدداً — لم تُرفض كلمة المرور.':'تعذّر الاتصال بالخادم. تحقّق من الشبكة وحاول مجدداً.','err');}
  finally{clearTimeout(timeout);LOGIN_BUSY=false;btn.disabled=false;btn.classList.remove('loading');btn.removeAttribute('aria-busy');}
}

function mapOtpErr(e){
  if(e==='otp_invalid'||e==='bad_code'||e==='invalid')return 'رمز التحقق غير صحيح.';
  if(e==='otp_expired'||e==='expired')return 'انتهت مدة الرمز (59 ثانية) — اطلب رمزاً جديداً.';
  if(e==='otp_locked'||e==='too_many')return 'خلصت محاولات هذا الرمز — اطلب رمزاً جديداً.';
  if(e==='otp_required'||e==='no_code')return 'ما في رمز فعّال — اطلب رمزاً جديداً.';
  if(e==='banned')return 'تم حظر هذا الحساب. تواصل مع الدعم.';
  return 'تعذّر التحقق، حاول مجدداً.';
}
function otpMarkBad(){
  otpInputs().forEach(function(i){i.classList.add('bad');});
  setTimeout(function(){otpInputs().forEach(function(i){i.classList.remove('bad','filled');i.value='';});otpFocusFirst();},430);
}

async function doVerify(){
  if(OTP_BUSY)return;
  if(OTP_LOCK_UNTIL>Date.now())return;
  var code=otpValue();
  if(!/^\d{6}$/.test(code))return showMsg('أدخل الرمز المكوّن من 6 أرقام');
  var btn=document.getElementById('otpBtn');
  OTP_BUSY=true; btn.disabled=true; var old=btn.textContent; btn.textContent='جارٍ التحقق...';
  try{
    const r=await fetch('/api/auth/login/verify-otp',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:OTP_EMAIL,code:code})});
    const d=await r.json().catch(function(){return{};});
    if(!r.ok){
      if(d.error==='locked_24h'){
        OTP_BUSY=false;btn.textContent=old;
        otpLock(d.retryAfterSec||86400); showMsg(' ','ok'); return;
      }
      if(typeof d.triesLeft==='number')OTP_TRIES=d.triesLeft;
      if(typeof d.codesLeft==='number')OTP_CODES=d.codesLeft;
      showMsg(mapOtpErr(d.error),'err');
      if(d.needNewCode || OTP_TRIES<=0){
        OTP_BUSY=false;btn.textContent=old; otpSetNeedNewCode(); return;
      }
      otpPaintTries();
      otpMarkBad();
      OTP_BUSY=false;btn.textContent=old;syncOtpBtn();
      return;
    }
    otpStopTimer();
    finishLogin(d);
  }catch(e){
    showMsg('خطأ في الاتصال بالخادم','err');
    OTP_BUSY=false;btn.textContent=old;syncOtpBtn();
  }
}

async function doResend(){
  if(!OTP_EMAIL)return;
  if(OTP_LOCK_UNTIL>Date.now())return;
  var rs=document.getElementById('otpResend'); if(rs)rs.classList.add('dis');
  showMsg('جارٍ إرسال رمز جديد...','ok');
  try{
    const r=await fetch('/api/auth/login/resend-otp',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:OTP_EMAIL,password:document.getElementById('pass').value})});
    const d=await r.json().catch(function(){return{};});
    if(!r.ok){
      if(d.error==='locked_24h'){otpLock(d.retryAfterSec||86400);showMsg(' ','ok');return;}
      if(rs)rs.classList.remove('dis');
      showMsg(loginFailureText(r.status,d.error),'err');
      return;
    }
    OTP_TRIES=OTP_MAX_TRIES;
    if(typeof d.codesLeft==='number')OTP_CODES=d.codesLeft;
    otpUnlockInputs(); otpStartTimer(d.expiresInSec); otpPaintTries();
    otpHideCard();showOtpDelivery(d);
    otpFocusFirst();
  }catch(e){if(rs)rs.classList.remove('dis');showMsg('تعذّر إعادة الإرسال، حاول مجدداً.','err');}
}
window.doVerify=doVerify;window.doResend=doResend;window.otpBack=otpBack;


function clearMsgSoft(){['msg','msg2'].forEach(function(k){var m=document.getElementById(k);if(m){m.textContent='';m.className='msg';}});}
function finishLogin(d){
  if(!d||!d.ok||!d.token||!d.user){showMsg('لم يكتمل تأكيد الدخول من السيرفر؛ لم يتم فتح الحساب.','err');OTP_BUSY=false;syncOtpBtn();return;}
  const sess = {
      id: d.user.id,
      uid: d.user.id,
      username: d.user.username,
      name: d.user.name || d.user.username || '',
      email: d.user.email,
      token: d.token
    };

    localStorage.setItem('skygo_session', JSON.stringify(sess));
    localStorage.setItem('apex_user', JSON.stringify(sess));
    localStorage.setItem('apex_token', d.token);
    localStorage.setItem('currentUser', JSON.stringify(sess));

    // احتياط: إن لم يُضبط كوكي الجلسة من الخادم نضبطه هنا حتى يفتح حارس
    // الصفحات الصفحات المحمية مباشرةً بعد الدخول.
    try{document.cookie='apex_token='+encodeURIComponent(d.token)+'; Path=/; SameSite=Lax'+(location.protocol==='https:'?'; Secure':'')+'; Max-Age='+(7*24*3600);}catch(e){}

    location.replace(getNext());
}
$('pass').addEventListener('keydown',e=>{if(e.key==='Enter')doLogin();});
$('email').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();checkEmail();}});
$('email').addEventListener('input',function(){setFieldErr('fldEmail','emailErr','');clearMsgSoft();syncClear();});
(function(){syncClear();})();
$('email').setAttribute('placeholder','name@email.com');

/* ===== الدخول السريع بالبصمة/الوجه (WebAuthn) =====
   إن وجد رمز بيومتري محفوظ على هذا الجهاز نعرض زر الدخول السريع.
   التحقّق الحيوي (بصمة/وجه) يتم محلياً، ثم نرسل bioToken للخادم لإصدار الجلسة. */
function _bufFromB64u(str){str=String(str||'').replace(/-/g,'+').replace(/_/g,'/');while(str.length%4)str+='=';var bin=atob(str),b=new Uint8Array(bin.length);for(var i=0;i<bin.length;i++)b[i]=bin.charCodeAt(i);return b.buffer;}
function _randBuf(n){var b=new Uint8Array(n);(window.crypto||{}).getRandomValues&&window.crypto.getRandomValues(b);return b.buffer;}
(function(){
  try{
    if(localStorage.getItem('apex_bio')==='1'&&localStorage.getItem('apex_bio_token')&&window.PublicKeyCredential&&navigator.credentials&&navigator.credentials.get){
      $('bioBtn').style.display='block';
    }
  }catch(e){}
})();
async function doBioLogin(){
  const bioToken=localStorage.getItem('apex_bio_token')||'';
  const credId=localStorage.getItem('apex_bio_cred')||'';
  if(!bioToken){showMsg('لا توجد بصمة مسجّلة على هذا الجهاز','err');return;}
  const btn=$('bioBtn');btn.disabled=true;var old=btn.textContent;btn.textContent='جارٍ التحقّق...';
  try{
    // التحقّق الحيوي محلياً على الجهاز
    const opts={publicKey:{challenge:_randBuf(32),timeout:60000,userVerification:'required',rpId:location.hostname}};
    if(credId)opts.publicKey.allowCredentials=[{type:'public-key',id:_bufFromB64u(credId),transports:['internal']}];
    const assertion=await navigator.credentials.get(opts);
    if(!assertion){showMsg('تم إلغاء التحقّق','err');btn.disabled=false;btn.textContent=old;return;}
    // نجاح التحقّق → أصدر الجلسة من الخادم
    const r=await fetch('/api/auth/biometric/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({bioToken})});
    const d=await r.json().catch(()=>({}));
    if(!r.ok){
      if(d.error==='banned')showMsg('تم حظر هذا الحساب. تواصل مع الدعم.','err');
      else{showMsg('انتهت صلاحية البصمة، سجّل بالبريد وكلمة المرور.','err');
        try{localStorage.removeItem('apex_bio_token');}catch(e){}
        btn.style.display='none';}
      btn.disabled=false;btn.textContent=old;return;
    }
    finishLogin(d);
  }catch(e){
    if(e&&(e.name==='NotAllowedError'||e.name==='AbortError'))showMsg('تم إلغاء التحقّق','err');
    else showMsg('تعذّر الدخول بالبصمة، حاول مجدداً.','err');
    btn.disabled=false;btn.textContent=old;
  }
}
/* رسالة فشل الدخول عبر Google/Apple */
(function(){
  try{
    var p=new URLSearchParams(location.search);
    var e=p.get('oauth_error');if(!e)return;
    var m={denied:'تم إلغاء الدخول عبر المزوّد.',state:'انتهت صلاحية الجلسة، حاول مجدداً.',failed:'تعذّر الدخول عبر المزوّد، حاول مجدداً أو استخدم البريد وكلمة المرور.',banned:'تم حظر هذا الحساب. تواصل مع الدعم.',bad_email:'لم يرسل المزوّد بريداً إلكترونياً موثّقاً — استخدم البريد وكلمة المرور.'};
    showMsg(m[e]||('تعذّر الدخول ('+e+')'),'err');
  }catch(err){}
})();
/* رسالة الجلسة الواحدة: إن تمّ فصل الجهاز لأنّ الحساب فُتح على جهاز آخر */
(function(){
  try{
    var p=new URLSearchParams(location.search);
    var reason=p.get('reason')||localStorage.getItem('apex_logout_reason')||'';
    try{localStorage.removeItem('apex_logout_reason');}catch(e){}
    if(reason==='device'){
      showMsg('تمّ تسجيل الدخول على جهاز آخر، فتمّ فصل هذا الجهاز. سجّل الدخول مجدداً للمتابعة.','warn');
    }
  }catch(e){}
})();
