'use strict';
(function(){
 if(window.APEX_NOTIFICATION_TOAST)return;window.APEX_NOTIFICATION_TOAST=true;
 let timer=null,busy=false,owner='',seen=null,queue=[],hideTimer;
 const token=()=>{try{return JSON.parse(localStorage.getItem('skygo_session')||'{}').token||localStorage.getItem('apex_token')||'';}catch(_){return '';}};
 function key(t){let h=2166136261;for(const c of t){h^=c.charCodeAt(0);h=Math.imul(h,16777619);}return 'apex_notification_seen_'+(h>>>0).toString(16);}
 function stored(t){try{const s=JSON.parse(localStorage.getItem(key(t))||'null');return Array.isArray(s)?new Set(s.map(String)):null;}catch(_){return seen;}}
 function remember(t,ids){seen=new Set(ids);try{localStorage.setItem(key(t),JSON.stringify([...seen].slice(-1500)));}catch(_){}}
 function node(tag,text,cls){const n=document.createElement(tag);if(text!=null)n.textContent=String(text);if(cls)n.className=cls;return n;}
 let card;
 function clear(){queue=[];clearTimeout(hideTimer);if(card)card.hidden=true;}
 function display(){if(!queue.length||document.hidden)return;const n=queue.shift();if(!card){card=node('aside',null,'apex-arrival-toast');card.id='apexArrivalToast';card.setAttribute('role','status');card.setAttribute('dir','rtl');document.body.append(card);}card.replaceChildren();card.hidden=false;
  const badge=node('span','●','apex-arrival-mark'),content=node('a',null,'apex-arrival-content');content.href='notifications.html';content.append(node('small','إشعار جديد'),node('strong',n.title||'إشعار'),node('span',String(n.body||n.text||n.message||'').slice(0,180)));
  const close=node('button','×','apex-arrival-close');close.type='button';close.setAttribute('aria-label','إغلاق الإشعار');close.addEventListener('click',()=>{clearTimeout(hideTimer);card.hidden=true;display();});card.append(badge,content,close);clearTimeout(hideTimer);hideTimer=setTimeout(()=>{card.hidden=true;display();},6500);
 }
 async function poll(){if(busy||document.hidden)return;const t=token();if(!t){owner='';seen=null;clear();return;}if(owner!==t){owner=t;seen=stored(t);clear();}busy=true;
  const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),12000);
  try{const r=await fetch('/api/notifications',{headers:{Accept:'application/json',Authorization:'Bearer '+t},cache:'no-store',signal:controller.signal});if(!r.ok||t!==token())return;const d=await r.json();if(d.ok!==true)return;
   const now=Number(d.serverTime)||Date.now();const rows=(d.notifications||[]).filter(n=>n&&n.kind==='admin'&&n.id!=null&&(!n.expiresAt||Number(n.expiresAt)>now));const current=stored(t)||seen;
   if(current){const fresh=rows.filter(n=>!current.has(String(n.id)));for(const n of fresh)current.add(String(n.id));remember(t,current);if(fresh.length>5){queue.push({title:'لديك '+fresh.length+' إشعارات جديدة',body:'اضغط للاطّلاع على الإشعارات.'});}else queue.push(...fresh.reverse());if(fresh.length&&(!card||card.hidden))display();}
   else remember(t,new Set(rows.map(n=>String(n.id))));
   window.dispatchEvent(new CustomEvent('apex:notification-inbox',{detail:{notifications:rows,unread:d.unread}}));
  }catch(_){}finally{clearTimeout(timeout);busy=false;}
 }
 function start(){if(!timer)timer=setInterval(poll,8000);poll();}
 window.addEventListener('storage',e=>{if(e.key==='skygo_session'||e.key==='apex_token'){clear();seen=null;owner='';poll();}});
 document.addEventListener('visibilitychange',()=>{if(!document.hidden){poll();display();}});window.addEventListener('online',poll);window.addEventListener('pagehide',()=>{clearInterval(timer);timer=null;clear();});window.addEventListener('pageshow',start);start();
})();
