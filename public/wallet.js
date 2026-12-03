/* Read-only snapshot with a token + generation check after every async boundary. */
(function(root){
'use strict';
var listeners=[],timer=null,busy=null,last=null,lastAt=0,lastError=null,controller=null,revision=0;
function token(){return root.ApexSession?ApexSession.token():'';}
var ownerToken=token();
function emit(){listeners.forEach(function(fn){try{fn(last,lastError);}catch(e){console.error('wallet display',e);}});}
function valid(d){return d&&d.ok===true&&d.balances&&d.futures&&d.prices&&typeof d.balances==='object'&&typeof d.futures==='object'&&['ok','stale','incomplete'].indexOf(d.status)>=0&&['totalUsd','spotUsd','futuresUsd'].every(function(k){return d[k]===null||Number.isFinite(d[k]);});}
function stop(){if(timer){clearInterval(timer);timer=null;}}
function reset(){revision++;if(controller)controller.abort();controller=null;busy=null;last=null;lastAt=0;lastError='login_required';ownerToken=token();stop();emit();}
function refresh(force){
 var tk=token();if(tk!==ownerToken)reset();
 if(!root.ApexSession||!ApexSession.verified()){if(last)reset();return Promise.resolve(null);}
 if(document.hidden||!listeners.length)return Promise.resolve(last);
 if(busy)return busy;
 if(!force&&lastAt&&Date.now()-lastAt<10000)return Promise.resolve(last);
 var rev=revision,gen=ApexSession.generation(),mine=new AbortController();controller=mine;
 function fresh(){return rev===revision&&tk===token()&&gen===ApexSession.generation()&&ApexSession.verified()&&!mine.signal.aborted;}
 lastAt=Date.now();
 var job=(async function(){var timeout=setTimeout(function(){mine.abort();},20000);
  try{
   var r=await fetch('/api/wallet/summary',{headers:{Accept:'application/json',Authorization:'Bearer '+tk},cache:'no-store',signal:mine.signal});
   if(!fresh())return null;
   if(r.status===401||r.status===403){if(fresh())reset();return null;}
   if(!r.ok)throw new Error('HTTP '+r.status);
   var d=await r.json();if(!fresh())return null;
   if(!valid(d))throw new Error('invalid_summary');
   if(!fresh())return null;last=d;lastError=null;emit();return last;
  }catch(e){if(fresh()&&e.name!=='AbortError'){lastError='unavailable';emit();}return fresh()?last:null;}
  finally{clearTimeout(timeout);if(rev===revision&&controller===mine){controller=null;busy=null;}}
 })();busy=job;return job;
}
function start(){if(timer||document.hidden||!listeners.length||!root.ApexSession||!ApexSession.verified())return;timer=setInterval(function(){refresh(false);},10000);}
root.APEX_WALLET_VIEW={subscribe:function(fn){listeners.push(fn);if(last||lastError)fn(last,lastError);start();setTimeout(function(){refresh(false);},0);return function(){listeners=listeners.filter(function(x){return x!==fn;});if(!listeners.length)stop();};},refresh:refresh,current:function(){return root.ApexSession&&ApexSession.verified()?last:null;},clear:reset};
if(root.ApexSession)ApexSession.onReset(reset);
root.addEventListener('apex:session-verified',function(){ownerToken=token();start();refresh(true);});
document.addEventListener('visibilitychange',function(){if(document.hidden)stop();else{start();refresh(false);}});
root.addEventListener('pagehide',function(){reset();});
root.addEventListener('online',function(){refresh(false);});
})(window);
