/* Shared, read-only account snapshot. Identity comes only from the login token. */
(function(root){
'use strict';
var listeners=[],timer=null,busy=null,last=null,lastAt=0,lastError=null;
function token(){try{var s=JSON.parse(localStorage.getItem('skygo_session')||'{}');return s.token||localStorage.getItem('apex_token')||'';}catch(e){return '';}}
var ownerToken=token();
function emit(){listeners.forEach(function(fn){try{fn(last,lastError);}catch(e){console.error('wallet display',e);}});}
function valid(d){return d&&d.ok===true&&d.balances&&d.futures&&d.prices&&typeof d.balances==='object'&&typeof d.futures==='object'&&['ok','stale','incomplete'].indexOf(d.status)>=0&&(d.totalUsd===null||Number.isFinite(d.totalUsd));}
function refresh(force){
 if(document.hidden||!listeners.length)return Promise.resolve(last);
 var tk=token();
 if(tk!==ownerToken){ownerToken=tk;last=null;lastAt=0;lastError='account_changed';emit();}
 if(!tk){last=null;lastError='login_required';emit();return Promise.resolve(null);}
 if(busy)return busy;
 if(!force&&lastAt&&Date.now()-lastAt<10000)return Promise.resolve(last);
 lastAt=Date.now();
 busy=(async function(){
  var controller=new AbortController();
  var timeout=setTimeout(function(){controller.abort();},20000);
  try{
   var r=await fetch('/api/wallet/summary',{headers:{'Accept':'application/json','Authorization':'Bearer '+tk},cache:'no-store',signal:controller.signal});
   if(tk!==token())return null;
   if(r.status===401||r.status===403){last=null;lastError='login_required';emit();return null;}
   if(!r.ok)throw new Error('HTTP '+r.status);
   var d=await r.json();if(!valid(d))throw new Error('invalid_summary');
   last=d;lastError=null;emit();return last;
  }catch(e){if(tk===token()){lastError='unavailable';emit();}return last;}
  finally{clearTimeout(timeout);busy=null;}
 })();return busy;
}
function start(){if(timer||document.hidden||!listeners.length)return;timer=setInterval(function(){refresh(false);},10000);}
function stop(){if(timer){clearInterval(timer);timer=null;}}
root.APEX_WALLET_VIEW={
 subscribe:function(fn){listeners.push(fn);if(last||lastError)fn(last,lastError);start();setTimeout(function(){refresh(false);},0);return function(){listeners=listeners.filter(function(x){return x!==fn;});if(!listeners.length)stop();};},
 refresh:refresh,
 current:function(){return last;}
};
document.addEventListener('visibilitychange',function(){if(document.hidden)stop();else{start();refresh(false);}});
root.addEventListener('pagehide',stop);
root.addEventListener('pageshow',function(){start();refresh(false);});
root.addEventListener('online',function(){refresh(false);});
root.addEventListener('storage',function(e){if(e.key==='skygo_session'||e.key==='apex_token'){refresh(false);}});
})(window);
