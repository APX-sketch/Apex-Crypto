'use strict';
(function(){
 if(window.ApexInbox)return;
 let owner='',flight=null,data=null,retryAt=0,failures=0,timer=null,seen=null,queue=[],card=null,hideTimer;
 function token(){try{return JSON.parse(localStorage.getItem('skygo_session')||'{}').token||localStorage.getItem('apex_token')||'';}catch(_){return '';}}
 function node(tag,text,cls){const n=document.createElement(tag);if(text!=null)n.textContent=String(text);if(cls)n.className=cls;return n;}
 function clear(){queue=[];clearTimeout(hideTimer);if(card)card.hidden=true;}
 function identity(){const t=token();if(t!==owner){owner=t;data=null;retryAt=0;failures=0;seen=null;clear();window.dispatchEvent(new CustomEvent('apex:notification-reset'));}return t;}
 function enabled(){try{return localStorage.getItem('apex_set_notif')!=='0';}catch(_){return true;}}
 function display(){if(!enabled()){clear();return;}if(!queue.length||document.hidden)return;const n=queue.shift();if(!card){card=node('aside',null,'apex-arrival-toast');card.id='apexArrivalToast';card.setAttribute('role','status');card.setAttribute('dir','rtl');document.body.append(card);}card.replaceChildren();card.hidden=false;
  const badge=node('span','●','apex-arrival-mark'),content=node('a',null,'apex-arrival-content');content.href='notifications.html';content.append(node('small','إشعار جديد'),node('strong',n.title||'إشعار'),node('span',String(n.body||n.text||n.message||'').slice(0,180)));
  const close=node('button','×','apex-arrival-close');close.type='button';close.setAttribute('aria-label','إغلاق الإشعار');close.addEventListener('click',()=>{clearTimeout(hideTimer);card.hidden=true;display();});card.append(badge,content,close);hideTimer=setTimeout(()=>{card.hidden=true;display();},6500);
 }
 function publish(d,t){if(t!==identity())throw Error('changed');const now=Number(d.serverTime)||Date.now();const rows=d.notifications.filter(n=>n?.kind==='admin'&&n.id!=null&&(!n.expiresAt||Number(n.expiresAt)>now));
  // First successful load shows unread messages once, not a fake success.
  const hadSnapshot=!!seen;const fresh=rows.filter(n=>seen?!seen.has(String(n.id)):!n.read);seen=seen||new Set();for(const n of rows)seen.add(String(n.id));if(seen.size>1500)seen=new Set(rows.map(n=>String(n.id)));
  if(hadSnapshot&&enabled()&&'Notification' in window&&Notification.permission==='granted'){for(const n of fresh.slice(0,3)){try{new Notification(n.title||'Apex — إشعار جديد',{body:String(n.body||n.text||n.message||'').slice(0,180)});}catch(_){}}}
  if(fresh.length>5)queue.push({title:'لديك '+fresh.length+' إشعارات جديدة',body:'اضغط للاطّلاع على رسائل المنصة.'});else queue.push(...fresh.reverse());
  data={...d,notifications:rows,unread:rows.filter(n=>!n.read).length};if(queue.length&&(!card||card.hidden))display();
  window.dispatchEvent(new CustomEvent('apex:notification-inbox',{detail:data}));const b=document.getElementById('bellBadge');if(b){b.textContent=data.unread>99?'99+':String(data.unread);b.style.display=data.unread?'flex':'none';}return data;
 }
 async function request(path,body){const t=identity();if(!t)throw Error('login');const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),12000);
  try{const r=await fetch(path,{method:body?'POST':'GET',headers:{Accept:'application/json',Authorization:'Bearer '+t,...(body?{'Content-Type':'application/json'}:{})},cache:'no-store',signal:controller.signal,...(body?{body:JSON.stringify(body)}:{})});if(identity()!==t)throw Error('changed');if(r.status===401||r.status===403){data=null;clear();window.dispatchEvent(new CustomEvent('apex:notification-reset'));throw Error('login');}const d=await r.json();if(!r.ok||d.ok!==true)throw Error('server');return {d,t};}finally{clearTimeout(timeout);}
 }
 function load(force=false){identity();if(flight)return flight;if(!force&&Date.now()<retryAt)return Promise.reject(Error('waiting'));
  flight=(async()=>{try{const {d,t}=await request('/api/notifications');if(!Array.isArray(d.notifications))throw Error('server');failures=0;retryAt=Date.now()+7000;return publish(d,t);}catch(e){failures++;retryAt=Date.now()+Math.min(60000,4000*2**Math.min(failures,4));window.dispatchEvent(new CustomEvent('apex:notification-waiting',{detail:{login:e.message==='login',hasData:!!data}}));throw e;}finally{flight=null;}})();return flight;
 }
 async function read(id){const {t}=await request('/api/notifications/read',{id:id||''});if(data&&identity()===t){const d={...data,notifications:data.notifications.map(n=>!id||String(n.id)===String(id)?{...n,read:true}:n)};publish(d,t);}return {ok:true};}
 window.ApexInbox={load,read,snapshot:()=>{identity();return data;}};
 function poll(){if(document.hidden)return;load().catch(()=>{});}function start(){if(!timer)timer=setInterval(poll,4000);poll();}
 window.addEventListener('apex:notification-preference',()=>{if(!enabled())clear();});
 window.addEventListener('storage',e=>{if(e.key==='apex_set_notif'&&!enabled())clear();if(e.key==='skygo_session'||e.key==='apex_token'){identity();poll();}});window.addEventListener('online',()=>{retryAt=0;poll();});document.addEventListener('visibilitychange',()=>{if(!document.hidden){poll();display();}});window.addEventListener('pagehide',()=>{clearInterval(timer);timer=null;clear();});window.addEventListener('pageshow',start);start();
})();
