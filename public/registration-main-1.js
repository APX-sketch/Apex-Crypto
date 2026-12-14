(function(){
  var $=function(id){return document.getElementById(id);};
  var PREFILL=null;
  try{ PREFILL=new URLSearchParams(location.search); }catch(e){ PREFILL=null; }

  function showMsg(box,text,kind){
    var m=$(box); if(!m) return;
    m.className='msg '+(kind||'err'); m.textContent=text;
  }
  function hideMsg(box){ var m=$(box); if(m) m.className='msg'; }
  function bad(fld,tx,text){
    var f=$(fld); if(!f) return;
    f.classList.add('bad'); f.classList.remove('good');
    if(text&&tx){ var t=$(tx); if(t) t.textContent=text; }
    var i=f.querySelector('input,select'); if(i&&i.focus) try{i.focus();}catch(e){}
  }
  function good(fld){ var f=$(fld); if(f){ f.classList.remove('bad'); f.classList.add('good'); } }
  function clearErr(fld){ var f=$(fld); if(f){ f.classList.remove('bad'); } }

  function getNext(){
    if(PREFILL){ var n=PREFILL.get('next'); if(n){ n=String(n).replace(/^\/+/,''); if(/^[a-zA-Z0-9_\-]+\.html([?#].*)?$/.test(n)) return n; } }
    return 'index.html';
  }
  function goLogin(){
    var em=($('regEmail')&&$('regEmail').value||'').trim();
    location.href='login.html'+(em?('?email='+encodeURIComponent(em)):'');
  }
  function clearField(inputId,fldId){
    var i=$(inputId); if(i){ i.value=''; syncClear(); }
    clearErr(fldId); hideMsg('msg');
  }
  function syncClear(){
    var e=$('regEmail'),b=$('emailClear');
    if(e&&b) b.classList.toggle('show',!!e.value);
  }
  /* قوة كلمة المرور: 8+ / حرف كبير / حرف صغير / رقم / رمز */
  function pwChecks(v){
    v=String(v||'');
    var hasArabic=/[\u0621-\u064A]/.test(v), hasLatin=/[A-Za-z]/.test(v);
    var c={
      len: v.length>=8,
      upper: /[A-Z]/.test(v),
      lower: /[a-z]/.test(v),
      digit: /[0-9]/.test(v),
      symbol: /[^A-Za-z0-9\s]/.test(v)
    };
    // كلمة مرور عربية بدون لاتيني: ما في حالة أحرف → نعتبر الحالتين محققتين
    if(hasArabic&&!hasLatin){ c.upper=true; c.lower=true; }
    return c;
  }
  function pwScore(v){
    if(!v) return 0;
    var c=pwChecks(v), n=0, keys=['len','upper','lower','digit','symbol'];
    keys.forEach(function(k){ if(c[k]) n++; });
    return n; // 0..5
  }
  function renderPw(v){
    var c=pwChecks(v), n=0;
    ['len','upper','lower','digit','symbol'].forEach(function(k){ if(c[k]) n++; });
    var bar=$('pwBar'), lab=$('pwLabel'), rules=$('pwRules');
    if(rules) Array.prototype.forEach.call(rules.querySelectorAll('span'),function(el){
      var k=el.getAttribute('data-r');
      var map={len:c.len,upper:c.upper,lower:c.lower,digit:c.digit,symbol:c.symbol};
      el.classList.toggle('ok',!!map[k]);
    });
    var lvl = (!v)?0 : (n>=5?4 : n>=4?3 : n>=3?2 : 1);
    if(bar) bar.className='pwbar'+(lvl?' s'+lvl:'');
    if(lab){
      var txt=['','ضعيفة جداً','ضعيفة','متوسطة','قوية'][lvl]||'';
      lab.className='pwlabel'+(lvl?' show t'+lvl:'');
      lab.textContent=txt;
    }
    return n;
  }
  function togglePass(id,btn){
    var i=$(id); if(!i) return;
    var show=i.type==='password'; i.type=show?'text':'password';
    var sl=btn&&btn.querySelector('.slash'); if(sl) sl.style.display=show?'':'none';
  }

  /* ===== التنقل بين الشاشتين مع حركة انزلاق ===== */
  function swap(fromId,toId){
    var from=$(fromId),to=$(toId);
    if(!from||!to) return;
    from.classList.add('slide-out');
    setTimeout(function(){
      from.classList.add('hidden'); from.classList.remove('slide-out','show');
      to.classList.remove('hidden');
      to.classList.add('slide-in-ready');
      void to.offsetWidth;              // إجبار المتصفح على إعادة الحساب لتعمل الحركة
      to.classList.remove('slide-in-ready');
      to.classList.add('show');
      window.scrollTo({top:0,behavior:'smooth'});
    },240);
  }
  function nextStep(){
    hideMsg('msg');
    var name=($('regName').value||'').trim();
    var email=($('regEmail').value||'').trim().toLowerCase();
    var pass=$('regPass').value||'',pass2=$('regPass2').value||'';
    ['fldName','fldEmail','fldPass','fldPass2'].forEach(clearErr);

    if(name.length<2){ bad('fldName','nameErr','اكتب اسمك الكامل (حرفان على الأقل)'); return; }
    if(!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)){ bad('fldEmail','regEmailErr','صيغة البريد الإلكتروني غير صحيحة'); return; }
    var pc=pwChecks(pass), missing=[];
    if(!pc.len) missing.push('8 أحرف على الأقل');
    if(!pc.upper||!pc.lower) missing.push('حرف كبير وحرف صغير');
    if(!pc.digit) missing.push('رقم');
    if(!pc.symbol) missing.push('رمز');
    if(missing.length){ bad('fldPass','regPassErr','كلمة المرور لازم تحتوي: '+missing.join(' + ')); renderPw(pass); return; }
    if(pass!==pass2){ bad('fldPass2','regPass2Err','كلمتا المرور غير متطابقتين'); return; }
    good('fldName'); good('fldEmail'); good('fldPass'); good('fldPass2');
    swap('scr1','scr2');
  }
  function prevStep(){ hideMsg('msg2'); swap('scr2','scr1'); }

  /* ===== صورة الوثيقة ===== */
  var DOC_DATAURL='',docSeq=0;
  function onPickFile(inp){
    clearErr('fldDoc'); hideMsg('msg2');
    var current=++docSeq;var f=inp.files&&inp.files[0];
    DOC_DATAURL='';
    if(!f){
      $('fileName').textContent='لم يتم اختيار أي ملف';
      $('filebox').classList.remove('filled');
      $('thumb').classList.remove('show');
      return;
    }
    if(!/^image\/(jpeg|jpg|png|webp)$/.test(f.type)){
      inp.value=''; $('fileName').textContent='لم يتم اختيار أي ملف';
      bad('fldDoc','docErr','الملف يجب أن يكون صورة JPG أو PNG'); return;
    }
    if(f.size>2*1024*1024){
      inp.value=''; $('fileName').textContent='لم يتم اختيار أي ملف';
      bad('fldDoc','docErr','حجم الصورة أكبر من 2 ميجابايت — اختر صورة أصغر'); return;
    }
    $('fileName').textContent=f.name+' · '+(Math.round(f.size/1024))+' كيلوبايت';
    $('filebox').classList.add('filled');
    var rd=new FileReader();
    rd.onload=function(){if(current!==docSeq)return;
      DOC_DATAURL=String(rd.result||'');
      $('thumbImg').src=DOC_DATAURL;
      $('thumb').classList.add('show');
    };
    rd.readAsDataURL(f);
  }

  /* ===== إنشاء الحساب ===== */
  async function submitRegister(){
    hideMsg('msg2');
    clearErr('fldDoc');
    if(!window.AuthCaptcha?.getToken()){showMsg('msg2','أكمل التحقق الأمني قبل إنشاء الحساب.','err');return;}
    if(!window.RegistrationFace?.getImage()||!$('faceConsent').checked){showMsg('msg2','التقط صورة الوجه بعد الموافقة على استخدامها.','err');return;}
    if(!DOC_DATAURL){ bad('fldDoc','docErr','ارفع صورة واضحة للوثيقة'); return; }
    var _pc=pwChecks($('regPass').value||'');
    if(!(_pc.len&&_pc.upper&&_pc.lower&&_pc.digit&&_pc.symbol)){
      showMsg('msg2','كلمة المرور ضعيفة — ارجع للبيانات وأضف حرف كبير وصغير ورقم ورمز.','err');
      return;
    }
    var terms=$('regTerms'), risk=$('regRisk');
    if(terms&&!terms.checked){ showMsg('msg2','يجب الموافقة على الشروط والأحكام وسياسة الخصوصية قبل إنشاء الحساب.','err'); openLegal('terms'); return; }
    if(risk&&!risk.checked){ showMsg('msg2','يجب الإقرار بإفصاح المخاطر قبل إنشاء الحساب.','err'); openLegal('risk'); return; }

    var payload={
      name:($('regName').value||'').trim(),
      email:($('regEmail').value||'').trim().toLowerCase(),
      password:$('regPass').value||'',
      country:($('regCountry').value||'').trim(),
      idDocType:($('docType').value||'national_id'),
      idImage:DOC_DATAURL,
      captchaToken:AuthCaptcha.getToken(),faceImage:RegistrationFace.getImage(),faceConsent:$('faceConsent').checked,faceConsentVersion:'face-1',
      legalVersion:'1.2',
      legalAccepted:true,
      riskAccepted:true,
      marketingOptIn:!!($('regMarketing')&&$('regMarketing').checked),
      legalAcceptedAt:new Date().toISOString()
    };

    var btn=$('regBtn'), old=btn.textContent;
    btn.disabled=true; btn.textContent='جارٍ إنشاء الحساب'; btn.classList.add('loading');
    try{
      var r=await fetch('/api/auth/register',{
        method:'POST', credentials:'same-origin', headers:{'Content-Type':'application/json'}, body:JSON.stringify(payload)
      });
      var d=await r.json().catch(function(){return {};});

      if(r.status===413){ showMsg('msg2','الصورة كبيرة جداً على الخادم — اختر صورة أصغر.','err'); return; }
      if(r.status===409||d.error==='email_exists'){
        showMsg('msg2','هذا البريد مسجّل مسبقاً — جارٍ تحويلك لتسجيل الدخول.','err');
        setTimeout(function(){ location.href='login.html?email='+encodeURIComponent(payload.email); },1600);
        return;
      }
      if(!r.ok||!d.token){
        var map={
          captcha_required:'أكمل الكابتشا.',captcha_invalid:'التحقق الأمني غير صالح. أكمله مجدداً.',captcha_replayed:'أكمل تحققاً أمنياً جديداً.',captcha_not_configured:'الكابتشا تحتاج إعداد مفاتيحها على السيرفر.',captcha_service_unavailable:'خدمة الكابتشا غير متاحة مؤقتاً.',auth_rate_limited:'طلبات كثيرة؛ انتظر قبل المحاولة.',registration_storage_unavailable:'تعذّر حفظ الحساب؛ لم يتم تأكيد إنشائه.',auth_storage_unavailable:'خدمة الحماية غير متاحة.',bad_id_image:'صورة الوثيقة غير صالحة.',face_storage_not_configured:'حفظ صور الوجه الآمن يحتاج إعداداً على السيرفر.',face_capture_required:'التقط صورة وجه جديدة.',face_consent_required:'الموافقة على استخدام صورة الوجه مطلوبة.',face_match_failed:'لم يؤكد مزوّد التحقق تطابق الوجه مع الوثيقة.',face_provider_unavailable:'خدمة مطابقة الوجه غير متاحة مؤقتاً.',
          bad_name:'اكتب اسمك الكامل (حرفان على الأقل).',
          bad_email:'صيغة البريد الإلكتروني غير صحيحة.',
          weak_password:'كلمة المرور يجب أن تكون 8 أحرف على الأقل.'
        };
        showMsg('msg2',map[d.error]||'تعذّر إنشاء الحساب، حاول مرة أخرى.','err');
        return;
      }

      saveSession(d.token,d.user||{});
      var pending=(String(d.status||'')!=='approved');
      showMsg('msg2',pending
        ? 'تم إنشاء حسابك ✓ جارٍ الدخول مباشرةً. توثيق الهوية والوجه قيد المراجعة، والسحب يبقى مقيداً.'
        : 'تم إنشاء حسابك بنجاح ✓ جارٍ تحويلك...','ok');
      $('regPass').value='';$('regPass2').value='';DOC_DATAURL='';RegistrationFace.reset();
      setTimeout(function(){ location.replace(getNext()); },700);
    }catch(e){
      showMsg('msg2','تعذّر الاتصال بالخادم، تحقّق من الشبكة وحاول مرة أخرى.','err');
    }finally{
      AuthCaptcha.reset();
      btn.disabled=false; btn.textContent=old; btn.classList.remove('loading');
    }
  }
  function saveSession(token,u){
    var sess={id:u.id,uid:u.id,username:u.username||u.name,name:u.name,email:u.email,token:token};
    try{
      localStorage.setItem('skygo_session',JSON.stringify(sess));
      localStorage.setItem('apex_user',JSON.stringify(sess));
      localStorage.setItem('apex_token',token);
      localStorage.setItem('currentUser',JSON.stringify(sess));
    }catch(e){}
    try{document.cookie='apex_token='+encodeURIComponent(token)+'; Path=/; SameSite=Lax'+(location.protocol==='https:'?'; Secure':'')+'; Max-Age='+(7*24*3600);}catch(e){}
  }

  /* ===== Google / Apple ===== */
  var cfg=null;
  fetch('/api/auth/oauth/config').then(function(r){return r.json();})
    .then(function(c){cfg=c||{};}).catch(function(){cfg={};});
  function socialLogin(p){
    var on=cfg&&(cfg[p]===true||(cfg[p]&&cfg[p].enabled===true));
    if(!on){
      showMsg('msg',(p==='google'?'المتابعة باستخدام Google':'المتابعة باستخدام Apple')+' غير مفعّلة حالياً — سجّل بالبريد وكلمة المرور.','warn');
      return;
    }
    location.href='/api/auth/oauth/'+p+'/start?next='+encodeURIComponent(getNext());
  }

  /* ===== أحداث ===== */
  if(PREFILL){
    var pre=PREFILL.get('email');
    if(pre&&$('regEmail')&&!$('regEmail').value) $('regEmail').value=pre;
  }
  syncClear();
  $('regEmail').addEventListener('input',function(){ syncClear(); clearErr('fldEmail'); hideMsg('msg'); });
  $('regName').addEventListener('input',function(){ clearErr('fldName'); });
  $('regPass').addEventListener('input',function(){ clearErr('fldPass'); renderPw(this.value); });
  $('regPass2').addEventListener('input',function(){ clearErr('fldPass2'); });
  $('regPass2').addEventListener('keydown',function(e){ if(e.key==='Enter'){ e.preventDefault(); nextStep(); } });
  $('regEmail').addEventListener('keydown',function(e){ if(e.key==='Enter'){ e.preventDefault(); nextStep(); } });

  window.goLogin=goLogin; window.clearField=clearField; window.togglePass=togglePass;
  window.nextStep=nextStep; window.prevStep=prevStep; window.onPickFile=onPickFile;
  window.submitRegister=submitRegister; window.socialLogin=socialLogin; window.renderPw=renderPw;
  renderPw('');
})();

document.addEventListener('click',function(e){const el=e.target.closest('[data-auth-action]');if(!el||el.tagName==='INPUT')return;e.preventDefault();switch(el.dataset.authAction){case "a1":goLogin();break;case "a2":goLogin();break;case "a3":clearField('regEmail','fldEmail');break;case "a4":togglePass('regPass',el);break;case "a5":togglePass('regPass2',el);break;case "a6":nextStep();break;case "a7":socialLogin('google');break;case "a8":socialLogin('apple');break;case "a9":document.getElementById('docFile').click();break;case "a11":submitRegister();break;case "a12":prevStep();;break;}});
document.getElementById('docFile')?.addEventListener('change',function(){window.onPickFile?.(this);});
