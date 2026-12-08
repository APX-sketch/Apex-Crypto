
(function(){
  // وضع الزائر: الزائر يفتح المنصة ويشاهد الأسعار والتداول، لكن بلا أرصدة،
  // وأي إجراء مالي (إيداع/سحب/تحويل/شراء/بيع/محفظة) يوجّهه لتسجيل الدخول.
  try{
    var s=JSON.parse(localStorage.getItem('skygo_session')||'null');
    var p0=new URLSearchParams(location.search);
    var GUEST=(p0.get('guest')==='1')||(!s||!s.email);
    if(GUEST){
      if(p0.get('guest')!=='1'){try{history.replaceState(null,'',location.pathname+'?guest=1');}catch(e){}}
      document.documentElement.classList.add('guest-mode');
    }
  }catch(e){}
})();

;

/* عزل الحسابات: عند تبديل الحساب على نفس المتصفح نمسح أي حالة محلية قديمة (صفقات/سجل/أوامر/عمولات/توثيق) حتى يبدأ كل حساب من الصفر ولا تتسرّب بيانات بين الحسابات */
(function(){try{var s=JSON.parse(localStorage.getItem('skygo_session')||'null')||{};var tok=(s&&s.token)||localStorage.getItem('apex_token')||'';var owner=(((s&&s.email)||'')+'').toLowerCase()||tok||'';if(!owner)return;var prev=localStorage.getItem('apex_acct_owner')||'';if(prev!==owner){/* تبدّل الحساب: امسح كل ما يخص الحساب السابق (رصيد/حيازة/صفقات) حتى لا يرى حساب جديد أي رصيد متبقٍّ */var KEEP={'apex_lang':1,'apex_acct_owner':1,'apex_admin_token':1,'skygo_session':1,'apex_token':1,'apex_2fa':1,'apex_bio':1,'apex_hidebal':1,'apex_anti':1};var PFX=['skygo_wallet_','skygo_futures_','apex_apx','apex_fees_collected','apex_kyc_status','apex_favs_','apex_alerts_','apex_scan_addr','apex_sup_'];var kill=[];for(var i=0;i<localStorage.length;i++){var k=localStorage.key(i);if(!k||KEEP[k])continue;for(var j=0;j<PFX.length;j++){if(k.indexOf(PFX[j])===0){kill.push(k);break;}}}kill.forEach(function(k){try{localStorage.removeItem(k);}catch(e){}});localStorage.setItem('apex_acct_owner',owner);}}catch(e){}})();
