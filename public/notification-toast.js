/* Shared authenticated inbox: one request, no fabricated success, bounded retries. */
(function(){
'use strict';
if(window.APXNotifications)return;
let owner='',items=[],known=new Set(),initialized=false,busy=false,stopped=false,failures=0,timer,controller,generation=0;
const listeners=new Set();
let state={phase:'loading',message:'عم نحمّل الرسائل…',items:[],unread:0};
function token(){try{const s=JSON.parse(localStorage.getItem('skygo_session')||'{}');return s?.token||localStorage.getItem('apex_token')||'';}catch(_){try{return localStorage.getItem('apex_token')||'';}catch(_){return '';}}}
function guest(){return new URLSearchParams(location.search).get('guest')==='1';}
function emit(phase,message){state={phase,message,items:items.slice(),unread:items.filter(n=>!n.read).length};for(const f of listeners){try{f(state);}catch(_){}}paintBadge();}
function paintBadge(){const b=document.getElementById('bellBadge');if(b){b.textContent=state.unread>99?'99+':String(state.unread);b.style.display=state.unread?'flex':'none';b.setAttribute('aria-label',state.unread+' رسائل غير مقروءة');}}
async function request(path,options={}){
 const tok=token();if(!tok||guest())throw Object.assign(Error('login_required'),{status:401});
 const c=new AbortController();const timeout=setTimeout(()=>c.abort(),12000);
 if(options.poll)controller=c;
 try{const r=await fetch(path,{method:options.method||'GET',cache:'no-store',credentials:'same-origin',headers:{Authorization:'Bearer '+tok,...(options.body?{'Content-Type':'application/json'}:{})},body:options.body?JSON.stringify(options.body):undefined,signal:c.signal});
 if(!r.ok){const e=Object.assign(Error('http_'+r.status),{status:r.status,retryAfter:Number(r.headers.get('Retry-After'))||0});throw e;}
 const d=await r.json();if(d.ok!==true)throw Error('invalid_response');return d;
 }finally{clearTimeout(timeout);if(controller===c)controller=null;}
}
function later(ms){clearTimeout(timer);if(!stopped)timer=setTimeout(refresh,ms);}
function arrival(n){if(location.pathname.endsWith('notifications.html'))return;const box=document.createElement('a');box.className='apx-arrival';box.href='notifications.html';box.setAttribute('role','status');const title=document.createElement('b'),body=document.createElement('span');title.textContent=String(n.title||'رسالة جديدة');body.textContent=String(n.body||'').slice(0,220);box.append(title,body);document.body.append(box);setTimeout(()=>box.remove(),6500);}
async function refresh(){
 clearTimeout(timer);const tok=token();
 if(tok!==owner){owner=tok;generation++;controller?.abort();items=[];known.clear();initialized=false;failures=0;stopped=false;emit('loading','عم نحمّل الرسائل…');}
 if(!tok||guest()){stopped=true;items=[];emit('guest','سجّل دخولك لعرض الرسائل.');return;}
 if(busy||stopped)return;if(document.hidden){later(20000);return;}
 const run=generation;busy=true;
 try{const d=await request('/api/notifications',{poll:true});if(run!==generation||token()!==owner)return;
 if(!Array.isArray(d.notifications))throw Error('invalid_notifications');
 const next=d.notifications.filter(n=>n&&typeof n==='object'&&n.id!=null);
 if(initialized)next.filter(n=>!n.read&&!known.has(String(n.id))).slice(0,3).forEach(arrival);
 items=next;known=new Set(next.map(n=>String(n.id)));initialized=true;failures=0;emit('ready','');later(20000);
 }catch(e){if(run!==generation||token()!==owner)return;
 if(e.status===401||e.status===403){stopped=true;items=[];known.clear();emit(e.status===401?'auth':'blocked',e.status===401?'انتهت الجلسة. سجّل دخولك من جديد.':'الحساب غير مسموح له بالوصول للرسائل.');}
 else{failures++;emit('retrying',items.length?'الاتصال متقطّع. عم نعرض آخر رسائل محمّلة ونحاول من جديد.':'ما قدرنا نحمّل الرسائل حالياً. رح نعيد المحاولة تلقائياً.');later(Math.min(60000,Math.max(3000*Math.pow(2,Math.min(failures-1,5)),(e.retryAfter||0)*1000)));}
 }finally{busy=false;if(run!==generation)later(0);}
}
async function markRead(id){const run=generation;await request('/api/notifications/read',{method:'POST',body:id==null?{}:{id:String(id)}});if(run!==generation||token()!==owner)return;items=items.map(n=>id==null||String(n.id)===String(id)?{...n,read:true}:n);emit('ready','');later(1000);}
window.APXNotifications={subscribe(f){listeners.add(f);f(state);return()=>listeners.delete(f);},refresh,markRead,getState:()=>({...state,items:items.slice()})};
window.addEventListener('online',refresh);window.addEventListener('storage',e=>{if(['skygo_session','apex_token'].includes(e.key))refresh();});document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh();});
function boot(){paintBadge();refresh();}if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',boot,{once:true});else boot();
})();
