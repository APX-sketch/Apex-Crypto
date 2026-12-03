/* Shared authentication lifecycle. UI checks never replace server authorization. */
(function (root) {
  'use strict';
  if (root.ApexSession) return;
  var rawFetch = root.fetch.bind(root), generation = 0, state = 'guest', user = null;
  var controllers = new Set(), cleanups = new Set(), navigation = false;
  var intervals=new Set(),nativeInterval=root.setInterval.bind(root),nativeClear=root.clearInterval.bind(root);
  root.setInterval=function(){var id=nativeInterval.apply(root,arguments);intervals.add(id);return id;};
  root.clearInterval=function(id){intervals.delete(id);nativeClear(id);};
  var page = location.pathname.split('/').pop() || 'index.html';
  var publicPage = /^(index|markets|trading|futures)\.html$/i.test(page);
  function token() { try { var s = JSON.parse(localStorage.getItem('skygo_session') || '{}'); return (s && s.token) || localStorage.getItem('apex_token') || ''; } catch (_) { return ''; } }
  var owner = token();
  function aborted() { return new DOMException('Response belongs to an inactive session', 'AbortError'); }
  function classes() {
    var c = document.documentElement.classList;
    c.remove('auth-verified', 'auth-pending', 'auth-unavailable', 'guest-mode');
    c.add(state === 'verified' ? 'auth-verified' : state === 'pending' ? 'auth-pending' : state === 'unavailable' ? 'auth-unavailable' : 'guest-mode');
  }
  function emit(name, detail) { root.dispatchEvent(new CustomEvent(name, { detail: detail || {} })); }
  function apiURL(path) { var base = root.APEX && typeof root.APEX.apiBase === 'function' ? root.APEX.apiBase() : ''; return base + path; }
  function appURL(input) {
    var u = new URL(typeof input === 'string' || input instanceof URL ? input : input.url, location.href);
    var known = [location.origin];
    if (root.APEX) { if (root.APEX.PRIMARY) known.push(root.APEX.PRIMARY); if (root.APEX.BACKUP) known.push(root.APEX.BACKUP); }
    return known.indexOf(u.origin) >= 0 && /^\/api\//.test(u.pathname) ? u : null;
  }
  function isPrivate(path) { return /^\/api\/(wallet|futures|orders|notifications|user|support|copy)(\/|$)/.test(path) || /^\/api\/(auth\/me|apx\/(orders|trade|notify))(\/|$)/.test(path); }
  function clearDOM() {
    ['balAmt','balUsd','balStat','dName','dUid','pfUid','fbal','availBal','lockBal','usdtBal','availTxt'].forEach(function(id){var e=document.getElementById(id);if(e)e.textContent='—';});
    ['dtOrders','dtBal','dtBots','pendList','posList','posSummary','ordList','histList','xferList'].forEach(function(id){var e=document.getElementById(id);if(e)e.replaceChildren();});
    var banner=document.getElementById('kBanner');if(banner)banner.classList.remove('show');
    document.querySelectorAll('.account-only,.drawer,.sheet,.bsheet').forEach(function(e){e.classList.remove('on','show');});
  }
  function reset(reason) {
    generation++; state = 'guest'; user = null; classes();
    controllers.forEach(function(c){c.abort();}); controllers.clear();
    intervals.forEach(function(id){nativeClear(id);});intervals.clear();
    cleanups.forEach(function(fn){try{fn();}catch(_){}});
    clearDOM(); emit('apex:session-reset', { reason: reason, generation: generation });
  }
  function clearStorage(keepLogin) {
    var keep = {};
    if (keepLogin) ['skygo_session','apex_token','apex_user','currentUser'].forEach(function(k){var v=localStorage.getItem(k);if(v!==null)keep[k]=v;});
    try { localStorage.clear(); Object.keys(keep).forEach(function(k){localStorage.setItem(k,keep[k]);}); } catch (_) {}
    try { sessionStorage.clear(); } catch (_) {}
    ['apex_token','apex_session'].forEach(function(k){try{document.cookie=k+'=; Path=/; Max-Age=0; SameSite=Lax';}catch(_){}});
  }
  async function clearPersistent() {
    var work=[];
    if(root.indexedDB&&!indexedDB.databases)work.push(Promise.resolve(false));
    if(root.caches)work.push(caches.keys().then(function(keys){return Promise.all(keys.map(function(k){return caches.delete(k);}));}));
    if(root.indexedDB && indexedDB.databases)work.push(indexedDB.databases().then(function(dbs){return Promise.all(dbs.filter(function(d){return d.name;}).map(function(d){return new Promise(function(resolve){var r=indexedDB.deleteDatabase(d.name);r.onsuccess=function(){resolve(true);};r.onerror=r.onblocked=function(){resolve(false);};});}));}));
    var results=await Promise.allSettled(work);return results.every(function(r){return r.status==='fulfilled' && r.value!==false && (!Array.isArray(r.value)||r.value.every(Boolean));});
  }
  function navigate(to) { if(navigation)return;navigation=true;location.replace(to); }
  function accountChanged() {
    if(token()===owner)return;
    reset('account_changed'); clearStorage(true); owner=token(); clearPersistent().catch(function(){});
    // A reload disposes lexical variables, old intervals, WebSockets and page callbacks.
    navigate(location.pathname + location.search);
  }
  function fresh(g,tk) { if(g!==generation || tk!==owner || token()!==tk) { if(token()!==owner)accountChanged(); throw aborted(); } }
  function protectedResponse(res,g,tk,release) {
    return new Proxy(res,{get:function(target,key){
      if(key==='clone')return function(){fresh(g,tk);return protectedResponse(target.clone(),g,tk,release);};
      if(key==='body'&&target.body){fresh(g,tk);var reader=target.body.getReader();return new ReadableStream({pull:async function(stream){try{fresh(g,tk);var chunk=await reader.read();fresh(g,tk);if(chunk.done){release();stream.close();}else stream.enqueue(chunk.value);}catch(e){release();reader.cancel().catch(function(){});stream.error(e);}},cancel:function(){release();return reader.cancel();}});}
      if(['json','text','blob','arrayBuffer','formData','bytes'].indexOf(key)>=0 && typeof target[key]==='function')return async function(){try{fresh(g,tk);var v=await target[key]();fresh(g,tk);return v;}finally{release();}};
      var v=Reflect.get(target,key,target);return typeof v==='function'?v.bind(target):v;
    }});
  }
  root.fetch=async function(input,options){
    var u=appURL(input); var headers=new Headers((options&&options.headers)||(typeof input!=='string'&&input.headers)||{});
    var auth=headers.get('Authorization')||'', sensitive=u&&(isPrivate(u.pathname)||/^Bearer /i.test(auth));
    if(!sensitive)return rawFetch(input,options);
    if(token()!==owner)accountChanged();
    var tk=owner,g=generation;
    if(navigation || !tk || state!=='verified')throw aborted();
    if(auth && auth!=='Bearer '+tk)throw aborted();
    var c=new AbortController();controllers.add(c);var handed=false;
    var source=(options&&options.signal)||(typeof input!=='string'&&input.signal);
    var cancel=function(){c.abort();};if(source){if(source.aborted)c.abort();else source.addEventListener('abort',cancel,{once:true});}
    try{
      var res=await rawFetch(input,Object.assign({},options||{},{signal:c.signal,cache:'no-store'}));fresh(g,tk);
      if(res.status===401){await invalidate('unauthorized');throw aborted();}
      if(res.status===403){var d=await res.clone().json().catch(function(){return {};});fresh(g,tk);if(d.error==='banned'||d.error==='session_revoked'||d.error==='unauthorized'){await invalidate(d.error);throw aborted();}}
      handed=true;return protectedResponse(res,g,tk,function(){controllers.delete(c);if(source)source.removeEventListener('abort',cancel);});
    }finally{if(!handed){controllers.delete(c);if(source)source.removeEventListener('abort',cancel);}}
  };
  async function invalidate(reason){reset(reason);owner='';clearStorage(false);clearPersistent().catch(function(){});navigate(publicPage?location.pathname+'?guest=1':'login.html?reason=session');}
  async function logout(){
    var old=owner||token();reset('logout');owner='';clearStorage(false);
    var controller=new AbortController(),timeout=setTimeout(function(){controller.abort();},8000);var serverOK=false;
    try{var r=await rawFetch(apiURL('/api/auth/logout'),{method:'POST',headers:old?{Authorization:'Bearer '+old}:{},credentials:'same-origin',cache:'no-store',signal:controller.signal});serverOK=r.ok;}catch(_){}finally{clearTimeout(timeout);}
    var cleared=await Promise.race([clearPersistent().catch(function(){return false;}),new Promise(function(r){setTimeout(function(){r(false);},2000);})]);
    if(!serverOK)emit('apex:logout-warning',{message:'Local logout completed; server revocation could not be confirmed.'});
    navigate('login.html?reason='+(serverOK?'logout':'logout_unconfirmed')+(cleared?'':'&cleanup=partial'));return {serverRevoked:serverOK,persistentCleared:cleared};
  }
  function commit(session){reset('login');clearStorage(false);localStorage.setItem('skygo_session',JSON.stringify(session));localStorage.setItem('apex_token',session.token);localStorage.setItem('apex_user',JSON.stringify(session));localStorage.setItem('currentUser',JSON.stringify(session));owner=session.token;}
  async function verify(){
    if(!owner || new URLSearchParams(location.search).get('guest')==='1'){state='guest';classes();return;}
    var g=generation,tk=owner,c=new AbortController();controllers.add(c);state='pending';classes();var timer=setTimeout(function(){c.abort();},12000);
    try{var r=await rawFetch(apiURL('/api/auth/me'),{headers:{Authorization:'Bearer '+tk},cache:'no-store',signal:c.signal});fresh(g,tk);if(r.status===401||r.status===403){await invalidate('session_rejected');return;}if(!r.ok)throw new Error('unavailable');var d=await r.json();fresh(g,tk);if(!d.ok||!d.user||!d.user.id)throw new Error('invalid_session');state='verified';user=d.user;classes();emit('apex:session-verified',{user:user,generation:g});}
    catch(e){if(g===generation && !navigation){state='unavailable';classes();}}
    finally{clearTimeout(timer);controllers.delete(c);}
  }
  root.ApexSession={token:token,generation:function(){return generation;},verified:function(){return state==='verified'&&owner===token()&&!navigation;},onReset:function(fn){cleanups.add(fn);return function(){cleanups.delete(fn);};},logout:logout,commit:commit,check:verify};
  root.addEventListener('storage',function(e){if(e.key===null||['skygo_session','apex_token'].indexOf(e.key)>=0){if(token()!==owner){reset('storage_changed');setTimeout(accountChanged,0);}}});
  root.addEventListener('pageshow',function(e){if(e.persisted){reset('page_restore');navigate(location.pathname+location.search);}});
  root.addEventListener('focus',function(){if(token()!==owner)accountChanged();});
  classes();document.addEventListener('DOMContentLoaded',function(){if(page!=='login.html')verify();});
})(window);
