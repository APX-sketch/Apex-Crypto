/* QR camera reader: local jsQR fallback, no network or automatic navigation. */
var _scanStream=null,_scanRAF=null,_scanDet=null,_scanDone=true,_scanAddr='';
var _scanGeneration=0,_scanTimer=null,_scanCanvas=null,_scanBusy=false;
function _showStage(){var s=document.getElementById('scanStage'),r=document.getElementById('scanResult');if(s)s.style.display='';if(r)r.style.display='none';}
function _showResult(){var s=document.getElementById('scanStage'),r=document.getElementById('scanResult');if(s)s.style.display='none';if(r)r.style.display='block';}
function scanHint(text){var h=document.querySelector('.scan-hint');if(h)h.textContent=text;}
function openScan(){var ov=document.getElementById('scanOv');if(!ov)return;ov.classList.remove('ok');_showStage();ov.classList.add('show');startScan();}
function closeScan(){var ov=document.getElementById('scanOv');if(ov)ov.classList.remove('show','ok');stopScan();_showStage();}
async function startScan(){
  stopScan();_scanDone=false;_scanAddr='';_scanDet=null;
  var gen=_scanGeneration,v=document.getElementById('scanVid');
  scanHint('جارٍ فتح الكاميرا — اسمح بالوصول إليها');
  try{
    if(!window.isSecureContext)throw new Error('secure_context_required');
    if(!navigator.mediaDevices||!navigator.mediaDevices.getUserMedia)throw new Error('camera_unsupported');
    var stream=await navigator.mediaDevices.getUserMedia({audio:false,video:{facingMode:{ideal:'environment'},width:{ideal:1280},height:{ideal:720}}});
    if(gen!==_scanGeneration||_scanDone){stream.getTracks().forEach(function(t){t.stop();});return;}
    _scanStream=stream;v.srcObject=stream;await v.play();
    if(gen!==_scanGeneration||_scanDone)return;
    if(typeof window.BarcodeDetector==='function'){
      try{_scanDet=new window.BarcodeDetector({formats:['qr_code']});}catch(e){_scanDet=null;}
    }
    if(!_scanDet&&typeof window.jsQR!=='function')throw new Error('decoder_missing');
    scanHint('وجّه الكاميرا نحو رمز QR — النتيجة ستظهر هون بنفس الصفحة');
    loopScan(gen);
  }catch(e){
    if(gen!==_scanGeneration)return;
    stopScan();
    var msg=e.message==='secure_context_required'?'الكاميرا تحتاج HTTPS أو localhost':
      e.name==='NotAllowedError'?'اسمح للمنصة باستخدام الكاميرا من إعدادات المتصفح':
      e.name==='NotFoundError'?'ما في كاميرا متاحة على هذا الجهاز':
      e.name==='NotReadableError'?'الكاميرا مشغولة بتطبيق آخر':
      e.message==='decoder_missing'?'ملف قارئ QR غير محمّل — تأكد من رفع jsQR.js':'تعذّر فتح الكاميرا';
    try{toast(msg+' — يمكنك إدخال العنوان يدوياً');}catch(_){}
    showScanResult('',msg+' — أدخل العنوان يدوياً أو جرّب إعادة المسح');
  }
}
async function loopScan(gen){
  if(_scanDone||gen!==_scanGeneration)return;
  var v=document.getElementById('scanVid'),val='';
  if(v&&v.readyState>=2&&v.videoWidth&&v.videoHeight){
    if(_scanDet){try{var codes=await _scanDet.detect(v);if(codes&&codes.length)val=codes[0].rawValue||'';}catch(e){_scanDet=null;}}
    if(!val&&typeof window.jsQR==='function'){
      try{
        if(!_scanCanvas)_scanCanvas=document.createElement('canvas');
        var scale=Math.min(1,800/v.videoWidth);
        var w=Math.round(v.videoWidth*scale),h=Math.round(v.videoHeight*scale);
        if(_scanCanvas.width!==w)_scanCanvas.width=w;if(_scanCanvas.height!==h)_scanCanvas.height=h;
        var ctx=_scanCanvas.getContext('2d',{willReadFrequently:true});ctx.drawImage(v,0,0,w,h);
        var frame=ctx.getImageData(0,0,w,h),qr=window.jsQR(frame.data,w,h,{inversionAttempts:'attemptBoth'});
        if(qr)val=qr.data;
      }catch(e){}
    }
  }
  if(_scanDone||gen!==_scanGeneration)return;
  if(val){onScanResult(val);return;}
  _scanTimer=setTimeout(function(){_scanTimer=null;loopScan(gen);},140);
}
function onScanResult(val){
  if(_scanDone)return;var addr=String(val||'').trim();if(!addr)return;
  stopScan();var ov=document.getElementById('scanOv');if(ov)ov.classList.add('ok');
  try{toast('✓ تمّ مسح الرمز بنجاح');}catch(e){}showScanResult(addr);
}
function showScanResult(addr,note){
  _scanAddr=String(addr||'').trim();var a=document.getElementById('srAddr');
  if(a){a.textContent=_scanAddr;a.contentEditable='true';a.setAttribute('role','textbox');a.setAttribute('aria-label','عنوان السحب');a.style.borderColor='var(--gold2)';}
  var status=document.querySelector('.sr-ok');if(status)status.textContent=note||(_scanAddr?'✓ تمّ مسح الرمز بنجاح — تأكد من العنوان والشبكة قبل الإرسال':'أدخل العنوان يدوياً');
  _showResult();var input=document.getElementById(_scanAddr?'srAmt':'srAddr');if(input)try{input.focus();}catch(e){}
}
function scanRescan(){var ov=document.getElementById('scanOv');if(ov)ov.classList.remove('ok');_showStage();startScan();}
async function scanSend(){
  if(_scanBusy)return;
  var addrEl=document.getElementById('srAddr'),addr=addrEl?String(addrEl.textContent||'').trim():'';
  var cur=(document.getElementById('srCur').value||'USDT').trim().toUpperCase(),amt=Number(document.getElementById('srAmt').value);
  if(!addr){toast('أدخل عنوان السحب');return;}
  if(!/^[A-Z0-9]{2,12}$/.test(cur)){toast('رمز عملة غير صالح');return;}
  if(!Number.isFinite(amt)||amt<=0){toast('أدخل مبلغاً صحيحاً');return;}
  if(/^[a-z][a-z0-9+.-]*:/i.test(addr)){toast('الرمز يحتوي رابطاً أو طلب دفع، وليس عنواناً خاماً — أدخل عنوان السحب فقط');return;}
  var token=(typeof sess!=='undefined'&&sess&&sess.token)||'';
  if(!token){toast('سجّل الدخول أولاً قبل السحب');return;}
  var btn=document.getElementById('srSend');_scanBusy=true;if(btn){btn.disabled=true;btn.textContent='جارٍ الإرسال…';}
  try{
    var r=await fetch('/api/wallet/withdraw',{method:'POST',headers:{'Content-Type':'application/json','Authorization':'Bearer '+token},body:JSON.stringify({amount:amt,currency:cur,address:addr})});
    var d=await r.json().catch(function(){return {};});
    if(r.ok&&d.ok){toast('✓ تم تسجيل طلب السحب — راجع حالة الطلب في المحفظة');closeScan();}
    else{var messages={account_not_approved:'حسابك قيد المراجعة',insufficient_balance:'الرصيد غير كافٍ',balance_frozen:'الرصيد مجمّد',banned:'الحساب محظور',otp_required:'يلزم رمز تحقق — أكمل السحب من صفحة المحفظة',otp_invalid:'رمز التحقق غير صحيح',unauthorized:'سجّل الدخول مجدداً'};toast(messages[d.error]||'لم يُنفّذ السحب — أكمله من صفحة المحفظة');}
  }catch(e){toast('تعذّر الاتصال بالسيرفر — تحقق من سجل السحب قبل إعادة المحاولة');}
  finally{_scanBusy=false;if(btn){btn.disabled=false;btn.textContent='إرسال';}}
}
function stopScan(){
  _scanDone=true;_scanGeneration++;
  if(_scanRAF){cancelAnimationFrame(_scanRAF);_scanRAF=null;}
  if(_scanTimer){clearTimeout(_scanTimer);_scanTimer=null;}
  if(_scanStream){_scanStream.getTracks().forEach(function(t){t.stop();});_scanStream=null;}
  var v=document.getElementById('scanVid');if(v){try{v.pause();}catch(e){}v.srcObject=null;}
}
window.addEventListener('pagehide',stopScan);
document.addEventListener('visibilitychange',function(){if(document.hidden){var ov=document.getElementById('scanOv');if(ov&&ov.classList.contains('show'))closeScan();}});
