
(function(){
  try{
    var s=JSON.parse(localStorage.getItem('skygo_session')||'null');
    if(!s||!s.token){location.replace('login.html?next=futures.html');}
  }catch(e){location.replace('login.html');}
})();
