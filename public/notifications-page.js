(function(){'use strict';
/* ===== مزوّد احتياطي: إن لم يكن APXNotifications معرّفاً في الصفحة نبنيه من /api/notifications ===== */
(function(){
 if(window.APXNotifications)return;
 var TTL=30*24*60*60*1000,state={phase:'loading',message:'...عم نحمل الرسائل',unread:0,items:[]},subs=[],busy=false;
 function token(){try{return JSON.parse(localStorage.getItem('skygo_session')||'{}').token||localStorage.getItem('apex_token')||'';}catch(_){return localStorage.getItem('apex_token')||'';}}
 function emit(){for(var i=0;i<subs.length;i++){try{subs[i](state);}catch(e){}}}
 function set(p){state=Object.assign({},state,p);emit();}
 function stamp(n){var v=n.receivedAt!=null?n.receivedAt:(n.at!=null?n.at:(n.t!=null?n.t:(n.createdAt!=null?n.createdAt:n.created_at)));var x=Number(v);return isFinite(x)&&x>0?(x<1e11?x*1000:x):Date.parse(String(v));}
 function refresh(){
  var t=token();if(!t){set({phase:'guest',message:'سجّل الدخول لعرض إشعارات حسابك.',items:[],unread:0});return Promise.resolve(state);}
  set({phase:'loading',message:'...عم نحمل الرسائل'});
  return fetch('/api/notifications',{cache:'no-store',headers:{Authorization:'Bearer '+t}}).then(function(r){return r.json().catch(function(){return{};}).then(function(d){if(!r.ok||!d||d.ok!==true)throw Error('server');return d;});}).then(function(d){
   var now=Number(d.serverTime)||Date.now();
   var items=(Array.isArray(d.notifications)?d.notifications:[]).filter(function(n){var ts=stamp(n);return n&&n.kind==='admin'&&isFinite(ts)&&ts+TTL>now&&!(n.expiresAt&&Number(n.expiresAt)<=now);}).sort(function(a,b){return stamp(b)-stamp(a);});
   set({phase:'ready',message:'',items:items,unread:items.filter(function(n){return !n.read;}).length});
  }).catch(function(){set({phase:'retrying',message:'تعذّر تحميل الرسائل مؤقتاً. اضغط زر التحديث للمحاولة مجدداً.'});});
 }
 function markRead(id){
  var t=token();
  return fetch('/api/notifications/read',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+t},body:JSON.stringify({id:id||''})}).then(function(r){if(!r.ok)throw Error('server');state.items.forEach(function(n){if(!id||String(n.id)===String(id))n.read=true;});set({unread:state.items.filter(function(n){return !n.read;}).length});return {ok:true};});
 }
 window.APXNotifications={subscribe:function(fn){subs.push(fn);try{fn(state);}catch(e){}return function(){subs=subs.filter(function(f){return f!==fn;});};},getState:function(){return state;},refresh:refresh,markRead:markRead};
 refresh();
})();

const $=id=>document.getElementById(id);let renderKey='',marking=false;
function node(tag,text,cls){const el=document.createElement(tag);if(text!=null)el.textContent=text;if(cls)el.className=cls;return el;}
function paint(s){var _st=$('inboxStatus');if(!_st||!$('inboxList'))return;var _ll=$('loginLink'),_rf=$('refreshInbox'),_ma=$('markAll');_st.textContent=s.message;if(_ll)_ll.hidden=!['guest','auth'].includes(s.phase);if(_rf)_rf.disabled=s.phase==='loading';if(_ma)_ma.disabled=marking||!s.unread||s.phase!=='ready';
 const key=JSON.stringify(s.items);if(key===renderKey&&s.phase!=='ready'&&s.items.length)return;renderKey=key;const list=$('inboxList');if(!list)return;list.replaceChildren();
 if(!s.items.length){list.append(node('p',s.phase==='ready'?'ما في رسائل حالياً.':s.phase==='retrying'?'التحميل غير متاح مؤقتاً؛ هاد مو دليل إن صندوق الرسائل فارغ.':'', 'inbox-empty'));return;}
 for(const n of s.items){const card=node('article',null,'inbox-card'+(n.read?'':' unread'));card.append(node('h2',String(n.title||'رسالة من الإدارة')),node('p',String(n.body||'')));
 const raw=n.receivedAt||n.createdAt||n.ts||n.time;let date=typeof raw==='number'?new Date(raw<1e11?raw*1000:raw):new Date(raw);if(raw&&!isNaN(date.getTime()))card.append(node('time',date.toLocaleString('ar')));
 if(!n.read){const b=node('button','تحديد كمقروءة','inbox-read');b.type='button';b.addEventListener('click',async()=>{b.disabled=true;try{await APXNotifications.markRead(n.id);}catch(_){var _as=$('actionStatus');if(_as)_as.textContent='ما تأكّد حفظ القراءة. جرّب مرة تانية.';b.disabled=false;}});card.append(b);}list.append(card);}
}
var _rf=$('refreshInbox'),_ma=$('markAll');if(_rf)_rf.addEventListener('click',()=>APXNotifications.refresh());if(_ma)_ma.addEventListener('click',async()=>{if(marking)return;marking=true;$('markAll').disabled=true;var _as=$('actionStatus');if(_as)_as.textContent='';try{await APXNotifications.markRead();}catch(_){var _as=$('actionStatus');if(_as)_as.textContent='ما تأكّد حفظ القراءة. جرّب مرة تانية.';}finally{marking=false;paint(APXNotifications.getState());}});APXNotifications.subscribe(paint);
})();
