/* Apex — شريط إيقاف المنصة.
   يظهر فقط إذا أوقف الأدمن المنصة وكتب سبباً. لو الإيقاف بلا سبب
   (إيقاف صامت) ما يظهر أي شي للمستخدم. */
(function(){
  if(window.__apexFreezeLoaded)return; window.__apexFreezeLoaded=true;
  var box=null,txt=null;
  function st(el,o){for(var k in o)el.style[k]=o[k];}
  function ensure(){
    if(box)return box;
    box=document.createElement('div');
    box.id='apexFreezeBar'; box.setAttribute('role','status');
    st(box,{position:'fixed',top:'0',left:'0',right:'0',zIndex:'2147483000',display:'none',padding:'10px 14px',
      background:'linear-gradient(135deg,#7a1f1f,#b02a2a)',color:'#fff',fontFamily:'Tahoma,Arial,sans-serif',
      fontSize:'13px',fontWeight:'700',lineHeight:'1.7',textAlign:'center',direction:'rtl',
      boxShadow:'0 6px 18px rgba(0,0,0,.35)'});
    txt=document.createElement('span'); txt.id='apexFreezeTxt';
    box.appendChild(document.createTextNode('⛔ '));
    box.appendChild(txt);
    (document.body||document.documentElement).appendChild(box);
    return box;
  }
  function show(reason){
    reason=String(reason||'').trim();
    if(!reason){hide();return;}
    ensure();
    txt.textContent='المنصة متوقّفة مؤقتاً — '+reason;
    box.style.display='block';
  }
  function hide(){ if(box)box.style.display='none'; }
  function apply(d){ if(!d||!d.frozen){hide();return;} show(d.reason||''); }
  function poll(){
    if(document.hidden)return;
    try{
      fetch('/api/platform-status',{cache:'no-store',headers:{Accept:'application/json'}})
        .then(function(r){return r.ok?r.json():null;})
        .then(apply).catch(function(){});
    }catch(e){}
  }
  /* لو رجع أي طلب 423 (المنصة متوقّفة) وله سبب مكتوب → اعرضه فوراً */
  var _fetch=window.fetch;
  if(typeof _fetch==='function'){
    window.fetch=function(){
      var p=_fetch.apply(this,arguments);
      try{
        p.then(function(r){
          if(r&&r.status===423){
            r.clone().json().then(function(d){ if(d&&d.error==='platform_frozen'&&d.message)show(d.message); }).catch(function(){});
          }
        }).catch(function(){});
      }catch(e){}
      return p;
    };
  }
  function boot(){ poll(); }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',boot); else boot();
  setInterval(poll,45000);
  document.addEventListener('visibilitychange',function(){ if(!document.hidden)poll(); });
})();
