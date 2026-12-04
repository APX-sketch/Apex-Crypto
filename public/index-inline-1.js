
(function(){
  // وضع الزائر: الزائر يفتح المنصة ويشاهد الأسعار والتداول، لكن بلا أرصدة،
  // وأي إجراء مالي (إيداع/سحب/تحويل/شراء/بيع/محفظة) يوجّهه لتسجيل الدخول.
  try{
    var s=JSON.parse(localStorage.getItem('skygo_session')||'null');
    var p0=new URLSearchParams(location.search);
    var GUEST=(p0.get('guest')==='1')||(!(s&&s.token)&&!localStorage.getItem('apex_token'));
    if(GUEST){
      if(p0.get('guest')!=='1'){try{history.replaceState(null,'',location.pathname+'?guest=1');}catch(e){}}
      document.documentElement.classList.add('guest-mode');
    }
  }catch(e){}
})();
