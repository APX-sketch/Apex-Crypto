(function(){
  var $=function(id){return document.getElementById(id);};
  var OV=$('lgOv'), BODY=$('lgBody'), CLOSE=$('lgClose'), lastFocus=null, cur='risk';
  if(!OV||!BODY) return;
  var tabs=OV.querySelectorAll('.lg-tab'), panels=OV.querySelectorAll('.lg-panel');
  function showTab(key){
    var ok=false;
    for(var i=0;i<panels.length;i++){
      var on=panels[i].getAttribute('data-panel')===key;
      panels[i].hidden=!on; if(on) ok=true;
    }
    if(!ok){ key='risk'; for(var j=0;j<panels.length;j++){ panels[j].hidden=panels[j].getAttribute('data-panel')!=='risk'; } }
    for(var k=0;k<tabs.length;k++){
      var sel=tabs[k].getAttribute('data-tab')===key;
      tabs[k].classList.toggle('on',sel);
      tabs[k].setAttribute('aria-selected',sel?'true':'false');
      tabs[k].tabIndex=sel?0:-1;
    }
    cur=key;
    BODY.scrollTop=0;
  }
  function openLegal(key){
    lastFocus=document.activeElement;
    OV.hidden=false; OV.classList.add('on');
    document.body.classList.add('lg-lock');
    showTab(key||'risk');
    setTimeout(function(){ CLOSE.focus(); },0);
  }
  function closeLegal(){
    OV.classList.remove('on'); OV.hidden=true;
    document.body.classList.remove('lg-lock');
    if(lastFocus&&lastFocus.focus){ try{ lastFocus.focus(); }catch(e){} }
  }
  window.openLegal=openLegal; window.closeLegal=closeLegal;
  CLOSE.addEventListener('click',closeLegal);
  OV.addEventListener('click',function(e){ if(e.target===OV) closeLegal(); });
  document.addEventListener('keydown',function(e){
    if(OV.hidden) return;
    if(e.key==='Escape'){ e.preventDefault(); closeLegal(); return; }
    if(e.key==='Tab'){
      var f=OV.querySelectorAll('button:not([tabindex="-1"]),[href],input,select,textarea');
      if(!f.length) return;
      var first=f[0], last=f[f.length-1];
      if(e.shiftKey&&document.activeElement===first){ e.preventDefault(); last.focus(); }
      else if(!e.shiftKey&&document.activeElement===last){ e.preventDefault(); first.focus(); }
    }
  });
  OV.addEventListener('click',function(e){
    var t=e.target.closest?e.target.closest('.lg-tab'):null;
    if(t) showTab(t.getAttribute('data-tab'));
  });
  var PR=$('lgPrint'); if(PR) PR.addEventListener('click',function(){ window.print(); });
  var AG=$('lgAgree');
  if(AG) AG.addEventListener('click',function(){
    var c=$('regTerms');
    if(c){ c.checked=true; try{ c.dispatchEvent(new Event('change',{bubbles:true})); }catch(e){} }
    closeLegal();
  });
  document.addEventListener('click',function(e){
    var a=e.target.closest?e.target.closest('a[data-legal]'):null;
    if(!a) return;
    e.preventDefault();
    openLegal(a.getAttribute('data-legal'));
  });
})();
