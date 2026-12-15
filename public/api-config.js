/*
 * api-config.js — إدارة مركزية لعنوان الخادم + تبديل تلقائي (Failover).
 *
 * يلفّ fetch و WebSocket عالمياً، فتُحوّل كل طلبات /api تلقائياً
 * إلى الخادم الاحتياطي عند تعطّل الأساسي (خطأ شبكة أو 502/503/504).
 * يشمل كل الصفحات بمجرّد تضمينه في <head> قبل باقي السكربتات.
 *
 * لا يمسّ الروابط الخارجية (مثل api.binance.com) — تمرّ كما هي.
 */
(function(){
  'use strict';
  if (window.__APEX_FAILOVER__) return;          // لا تُركّب مرتين
  window.__APEX_FAILOVER__ = true;

  // ===== الخادمان =====
  // مهمّ: تمّ توحيد الخادمين على خادم واحد (apex-crypto-1).
  // السبب: وجود خادمين على نفس قاعدة البيانات كان يُسبّب split-brain؛
  // فحص الصحة هنا كان يُوقِظ الخادم الآخر النائم فيطمس البيانات.
  // بتوجيه الاثنين إلى apex-crypto-1 لن تُوقِظ الصفحة الخادم الآخر أبداً.
  var PRIMARY = 'https://apex-crypto-ajs6.onrender.com';     // الخادم الوحيد (الكاتب)
  var BACKUP  = 'https://apex-crypto-ajs6.onrender.com';     // نفسه (لا خادم ثانٍ)
  var LOCAL_DEV = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname) && ['http:', 'https:'].includes(location.protocol);
  var HERE    = location.origin;                          // الخادم الذي قدّم الصفحة
  var KNOWN   = [PRIMARY, BACKUP, HERE];
  var KEY     = 'apex_api_base';
  var HEALTH_TIMEOUT = 4500;                              // فحص صحة سريع ~4.5ث

  var _fetch = window.fetch ? window.fetch.bind(window) : null;

  function store(v){ try{ localStorage.setItem(KEY, v); }catch(e){} }
  function stored(){ try{ return localStorage.getItem(KEY) || ''; }catch(e){ return ''; } }

  // الخادم النشط (دائماً PRIMARY أو BACKUP). نفضّل خادم الصفحة الحاليّ
  // لأنّه أكيد الوصول (هو من قدّم هذه الصفحة)، ثمّ المخزّن، ثمّ الأساسي.
  var base;
  var st = stored();
  if (LOCAL_DEV || HERE === PRIMARY || HERE === BACKUP) base = HERE;
  else if (st === PRIMARY || st === BACKUP) base = st;
  else base = PRIMARY;

  function setBase(v){ base = v; store(v); try{ window.dispatchEvent(new Event('apex:base')); }catch(e){} }
  function other(b){ return b === BACKUP ? PRIMARY : BACKUP; }

  // واجهة بسيطة لبقية الكود إن احتاجت معرفة الخادم الحالي.
  window.APEX = window.APEX || {};
  window.APEX.PRIMARY = PRIMARY;
  window.APEX.BACKUP  = BACKUP;
  window.APEX.base    = function(){ return base; };
  window.APEX.apiBase = function(){ return (base === HERE) ? '' : base; };

  // ===== أدوات الروابط =====
  function urlOf(input){ return (typeof input === 'string') ? input : (input && input.url) || ''; }
  function appURL(u){
    try {
      var parsed = new URL(u, HERE);
      return KNOWN.indexOf(parsed.origin) >= 0 ? parsed : null;
    } catch(e){ return null; }
  }
  function isApp(u){ return !!appURL(u); }
  function rebuild(b, u){
    var parsed = appURL(u);
    if (!parsed) return u;
    return b + parsed.pathname + parsed.search + parsed.hash;
  }
  function retriable(res){ return res && (res.status === 502 || res.status === 503 || res.status === 504); }
  function doFetch(b, input, init){
    var target = rebuild(b, urlOf(input));
    if (typeof input === 'string') return _fetch(target, init);
    return _fetch(new Request(target, input), init);   // دعم Request احتياطياً
  }

  // ===== لفّ fetch =====
  if (_fetch){
    window.fetch = function(input, init){
      var u = urlOf(input);
      if (!isApp(u)) return _fetch(input, init);         // خارجي → مرّره
      var method = String((init && init.method) || (input && input.method) || 'GET').toUpperCase();
      // Network ambiguity is not permission to execute a withdrawal/trade twice.
      if (method !== 'GET' && method !== 'HEAD') return doFetch(base, input, init);
      if (LOCAL_DEV || PRIMARY === BACKUP) return doFetch(base, input, init);
      return doFetch(base, input, init).then(function(res){
        if (!retriable(res)) return res;
        return tryOther(input, init, res);
      }).catch(function(err){
        return tryOther(input, init, null).catch(function(){ throw err; });
      });
    };
  }
  function tryOther(input, init, prevRes){
    var ob = other(base);
    return doFetch(ob, input, init).then(function(res){
      if (!retriable(res)){ setBase(ob); return res; }   // البديل يعمل → ثبّته
      return prevRes || res;
    });
  }

  // ===== لفّ WebSocket (تبديل المضيف إن كان أحد خادمينا) =====
  if (window.WebSocket){
    var WS = window.WebSocket;
    var wsHost = function(h){ return h.replace(/^http/i, 'ws'); };
    var W = function(url, protocols){
      try{
        var s = String(url);
        for (var i=0;i<KNOWN.length;i++){
          var k = wsHost(KNOWN[i]);
          var parsed = new URL(s);
          if (parsed.origin === k){ s = wsHost(base) + parsed.pathname + parsed.search + parsed.hash; break; }
        }
        url = s;
      }catch(e){}
      return protocols === undefined ? new WS(url) : new WS(url, protocols);
    };
    W.prototype = WS.prototype;
    W.CONNECTING = WS.CONNECTING; W.OPEN = WS.OPEN; W.CLOSING = WS.CLOSING; W.CLOSED = WS.CLOSED;
    try{ window.WebSocket = W; }catch(e){}
  }

  // ===== فحص الصحة عند الإقلاع =====
  function health(b){
    if (!_fetch) return Promise.resolve(false);
    return new Promise(function(resolve){
      var ctl = ('AbortController' in window) ? new AbortController() : null;
      var t = setTimeout(function(){ if (ctl) ctl.abort(); resolve(false); }, HEALTH_TIMEOUT);
      _fetch(rebuild(b, '/api/health'), { method:'GET', cache:'no-store', signal: ctl ? ctl.signal : undefined })
        .then(function(r){ clearTimeout(t); resolve(!!(r && r.ok)); })
        .catch(function(){ clearTimeout(t); resolve(false); });
    });
  }
  health(base).then(function(ok){
    if (ok){ store(base); return; }       // الحالي سليم
    if (LOCAL_DEV) return; // Never send local development credentials to a deployed host.
    var ob = other(base);
    health(ob).then(function(ok2){ if (ok2) setBase(ob); });  // انتقل للبديل إن كان سليماً
  });
})();

/* Login UI correction. Uses the existing page functions; never fetches an OTP by email. */
(function(root){
 'use strict';
 if (!/\/login\.html$/i.test(location.pathname)) return;
 function init(){
  if(root.__APEX_LOGIN_POPUP_FIX__)return;root.__APEX_LOGIN_POPUP_FIX__=true;
  function el(id){return document.getElementById(id);}
  var local=['localhost','127.0.0.1','[::1]'].indexOf(location.hostname)>=0;
  var popup=null,popupTimer=null,expiresAt=0;
  function hidePopup(){if(popupTimer)clearTimeout(popupTimer);popupTimer=null;if(popup){if(typeof popup.close==='function')popup.close();popup.remove();popup=null;}}
  function report(error,status){
   if(error==='invalid_credentials'&&(status===400||status===401))return 'البريد أو كلمة المرور غير صحيحة. أدخل كلمة المرور، وليس البريد، في خانة كلمة المرور.';
   var messages={mail_unavailable:'بيانات الدخول لم تُرفض بسبب كلمة المرور: إرسال البريد غير مهيّأ على الخادم. فعّل البريد، أو استخدم وضع التطوير المحلي.',otp_storage_unavailable:'تخزين رمز التحقق غير متاح على الخادم. يلزم إصلاح الاتصال بقاعدة البيانات، وليس تغيير كلمة المرور.',password_required:'أعد إدخال كلمة المرور لإرسال رمز جديد.',banned:'الحساب محظور — تواصل مع الدعم.',pending:'الحساب قيد المراجعة.',rejected:'تم رفض الحساب — تواصل مع الدعم.',locked_24h:'محاولات التحقق مقفلة مؤقتاً.',auth_failed:'تعذّر التحقق من الجلسة على الخادم.'};
   return messages[error]||(status===429?'محاولات كثيرة — انتظر وحاول لاحقاً.':status>=500?'تعذّر إكمال الدخول على الخادم. لا يمكن الجزم بأن كلمة المرور خطأ.':'تعذّر الدخول. رمز الاستجابة: '+status+(error?' ('+error+')':''));
  }
  function showError(d,status){
   var invalid=d.error==='invalid_credentials'&&(status===400||status===401);
   if(el('fldPass'))el('fldPass').classList.toggle('bad',invalid);
   if(el('passErr'))el('passErr').textContent=invalid?'البريد أو كلمة المرور غير صحيحة':'';
   root.showMsg(report(d.error,status),'err');
  }
  function showPopup(d){
   hidePopup();
   var code=typeof d.devCode==='string'?d.devCode:'';
   if(!local||!/^\d{6}$/.test(code))return false;
   expiresAt=Date.now()+Math.max(1,Number(d.expiresInSec)||59)*1000;
   popup=document.createElement('dialog');popup.setAttribute('aria-label','رمز التحقق في وضع التطوير المحلي');popup.dir='rtl';
   popup.style.cssText='background:#141920;color:#eef2f6;border:1px solid #f8d979;border-radius:18px;padding:24px;width:calc(100% - 32px);max-width:380px;text-align:center;font:16px Tahoma,Arial,sans-serif;box-sizing:border-box;';
   var title=document.createElement('h2');title.textContent='رمز التطوير المحلي';title.style.fontSize='21px';
   var note=document.createElement('p');note.textContent='هذا ليس رمز بريد للإنتاج. أدخله لتجربة الدخول محلياً؛ لا تستخدم هذا الوضع مع بيانات حقيقية.';
   var value=document.createElement('div');value.textContent=code;value.dir='ltr';value.style.cssText='font:36px monospace;letter-spacing:6px;color:#f8d979;padding:18px;';
   var fill=document.createElement('button');fill.type='button';fill.textContent='تعبئة الرمز';fill.style.cssText='padding:12px;margin:6px;border:0;border-radius:10px;background:#f8d979;color:#111;font:inherit;';
   fill.addEventListener('click',function(){if(Date.now()>=expiresAt){hidePopup();root.showMsg('انتهت صلاحية الرمز — اطلب رمزاً جديداً.','warn');return;}root.otpShowCard(code);root.fillOtpCode();hidePopup();});
   var close=document.createElement('button');close.type='button';close.textContent='إغلاق';close.style.cssText=fill.style.cssText;close.addEventListener('click',hidePopup);
   popup.append(title,note,value,fill,close);document.body.appendChild(popup);
   if(typeof popup.showModal==='function')popup.showModal();else popup.setAttribute('open','');
   popupTimer=setTimeout(function(){hidePopup();root.otpHideCard();root.showMsg('انتهت صلاحية الرمز — اطلب رمزاً جديداً.','warn');},Math.max(1,expiresAt-Date.now()));
   return true;
  }
  function handleOtp(d,email){
   root.openOtpScreen(d.email||email);root.otpStartTimer();
   if(showPopup(d)){root.showMsg('تم قبول كلمة المرور. رمز التطوير ظاهر في النافذة.','ok');}
   else root.showMsg('تم إرسال رمز التحقق إلى بريدك.','ok');
  }
  root.doLogin=async function(){
   var email=String(root.EMAIL_OK||el('email').value||'').trim().toLowerCase();
   var password=el('pass').value; // Passwords are never trimmed or changed.
   if(!email||!password)return root.showMsg('أدخل البريد وكلمة المرور.','err');
   hidePopup();root.otpHideCard();
   var btn=el('submitBtn');if(btn.disabled)return;btn.disabled=true;btn.classList.add('loading');btn.setAttribute('aria-busy','true');
   if(el('fldPass'))el('fldPass').classList.remove('bad');if(el('passErr'))el('passErr').textContent='';
   try{
    var r=await root.fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:email,password:password})});
    var d=await r.json().catch(function(){return {};});
    if(!r.ok){if(d.error==='locked_24h'){root.openOtpScreen(email);root.otpLock(d.retryAfterSec||86400);}else showError(d,r.status);return;}
    if(d.otpRequired){handleOtp(d,email);return;}
    if(d.ok===true&&d.token&&d.user){hidePopup();root.finishLogin(d);return;}
    root.showMsg('رد الدخول غير مكتمل — لم تُفتح جلسة.','err');
   }catch(e){root.showMsg('تعذّر الاتصال بالخادم — لم يتم التحقق من كلمة المرور.','err');}
   finally{btn.disabled=false;btn.classList.remove('loading');btn.removeAttribute('aria-busy');}
  };
  var resendBusy=false;
  root.doResend=async function(){
   if(!root.OTP_EMAIL||resendBusy||root.OTP_LOCK_UNTIL>Date.now())return;
   var password=el('pass').value;if(!password)return root.showMsg('أعد إدخال كلمة المرور أولاً لإرسال رمز جديد.','warn');
   resendBusy=true;hidePopup();root.otpHideCard();var rs=el('otpResend');if(rs)rs.classList.add('dis');
   try{
    var r=await root.fetch('/api/auth/login/resend-otp',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:root.OTP_EMAIL,password:password})});
    var d=await r.json().catch(function(){return {};});
    if(!r.ok){if(d.error==='locked_24h')root.otpLock(d.retryAfterSec||86400);else showError(d,r.status);return;}
    root.OTP_TRIES=root.OTP_MAX_TRIES;if(typeof d.codesLeft==='number')root.OTP_CODES=d.codesLeft;
    root.otpUnlockInputs();root.otpStartTimer();root.otpPaintTries();
    if(showPopup(d))root.showMsg('رمز التطوير الجديد ظاهر في النافذة.','ok');else root.showMsg('تم إرسال رمز جديد إلى بريدك.','ok');
    root.otpFocusFirst();
   }catch(e){root.showMsg('تعذّر إعادة الإرسال بسبب الاتصال بالخادم.','err');}
   finally{resendBusy=false;if(rs&&!(root.OTP_LOCK_UNTIL>Date.now()))rs.classList.remove('dis');}
  };
  var back=root.otpBack;root.otpBack=function(){hidePopup();return back.apply(root,arguments);};
  var finish=root.finishLogin;root.finishLogin=function(d){hidePopup();return finish.apply(root,arguments);};
  root.addEventListener('pagehide',hidePopup);
 }
 if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init);else init();
})(window);

/* Scoped compression before upload; unrelated requests and financial actions pass through. */
(function(){
 'use strict';if(window.__APEX_UPLOAD_COMPRESSION__||!window.fetch)return;window.__APEX_UPLOAD_COMPRESSION__=true;
 const send=window.fetch.bind(window);
 const profiles={document:{edge:2000,qualities:[.84,.80,.76,.72],target:450*1024},news:{edge:1200,qualities:[.68,.60,.52,.46],target:180*1024}};
 async function compress(value,kind){
  if(!/^data:image\/(?:jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(value)||value.length>16000000)throw Error('unsupported_upload_image');
  const comma=value.indexOf(','),binary=atob(value.slice(comma+1)),bytes=new Uint8Array(binary.length);for(let i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);
  const blob=new Blob([bytes],{type:value.slice(5,value.indexOf(';'))});let image,objectURL;
  try{
   if(window.createImageBitmap)image=await createImageBitmap(blob,{imageOrientation:'from-image'});
   else{objectURL=URL.createObjectURL(blob);image=await new Promise((resolve,reject)=>{const el=new Image();el.onload=()=>resolve(el);el.onerror=()=>reject(Error('invalid_upload_image'));el.src=objectURL;});}
   const width=image.width||image.naturalWidth,height=image.height||image.naturalHeight;if(!width||!height||width*height>24000000)throw Error('upload_image_dimensions');
   const p=profiles[kind],edges=kind==='document'?[p.edge]:[p.edge,960,800];
   for(const edge of edges){const scale=Math.min(1,edge/Math.max(width,height)),canvas=document.createElement('canvas');canvas.width=Math.max(1,Math.round(width*scale));canvas.height=Math.max(1,Math.round(height*scale));const ctx=canvas.getContext('2d');if(!ctx)throw Error('image_compression_unavailable');ctx.fillStyle='#ffffff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(image,0,0,canvas.width,canvas.height);
    for(const quality of p.qualities){const encoded=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',quality));if(encoded&&encoded.size<=p.target){const buffer=new Uint8Array(await encoded.arrayBuffer());let text='';for(let i=0;i<buffer.length;i+=32768)text+=String.fromCharCode(...buffer.subarray(i,i+32768));return 'data:image/jpeg;base64,'+btoa(text);}}
    canvas.width=canvas.height=1;
   }
   throw Error('upload_image_too_detailed');
  }finally{image?.close?.();if(objectURL)URL.revokeObjectURL(objectURL);}
 }
 window.fetch=async function(input,init){
  let url;try{url=new URL(typeof input==='string'?input:input.url,location.href);}catch(_){return send(input,init);}
  const origins=[location.origin,window.APEX?.PRIMARY,window.APEX?.BACKUP].filter(Boolean);
  if(!origins.includes(url.origin)||String(init?.method||input?.method||'GET').toUpperCase()!=='POST')return send(input,init);
  const identity=['/api/auth/register','/api/auth/reverify'].includes(url.pathname),news=['/api/square/posts','/api/admin/square/official'].includes(url.pathname);
  if(!identity&&!news)return send(input,init);
  let text=init?.body;if(typeof text!=='string'&&typeof Request!=='undefined'&&input instanceof Request){const type=input.headers.get('Content-Type')||'';if(!/application\/json/i.test(type))return send(input,init);text=await input.clone().text();}
  if(typeof text!=='string')return send(input,init);let body;try{body=JSON.parse(text);}catch(_){return send(input,init);}
  const key=identity?'idImage':'image',value=body?.[key];if(typeof value!=='string'||!value.startsWith('data:image/'))return send(input,init);
  if(init?.signal?.aborted)throw new DOMException('Aborted','AbortError');
  body[key]=await compress(value,identity?'document':'news');
  if(init?.signal?.aborted)throw new DOMException('Aborted','AbortError');
  return send(input,{...init,body:JSON.stringify(body)});
 };
})();
