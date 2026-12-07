'use strict';
(function(){
 const $=id=>document.getElementById(id),TTL=30*24*60*60*1000;
 let busy=false,rows=[],filter='all',owner='',offset=0,toastTimer;
 function token(){try{return JSON.parse(localStorage.getItem('skygo_session')||'{}').token||localStorage.getItem('apex_token')||'';}catch(_){return localStorage.getItem('apex_token')||'';}}
 function node(tag,text,cls){const n=document.createElement(tag);if(text!=null)n.textContent=String(text);if(cls)n.className=cls;return n;}
 function stamp(n){const v=n.receivedAt??n.t??n.time??n.createdAt??n.created_at??n.timestamp;const x=Number(v);return Number.isFinite(x)&&x>0?(x<1e11?x*1000:x):Date.parse(String(v));}
 function valid(n){const t=stamp(n);return n?.kind==='admin'&&Number.isFinite(t)&&t+TTL>Date.now()+offset;}
 function status(text,error=false){$('status').textContent=text;$('status').classList.toggle('err',error);$('status').hidden=!text;}
 function toast(text){clearTimeout(toastTimer);$('toast').textContent=text;$('toast').hidden=false;toastTimer=setTimeout(()=>$('toast').hidden=true,3000);}
 function controls(){ $('refresh').disabled=busy;$('readAll').disabled=busy||!rows.some(n=>!n.read);$('notifications').setAttribute('aria-busy',String(busy));document.querySelectorAll('.read-one').forEach(b=>b.disabled=busy);}
 async function api(path,body){const t=token();if(!t)throw Error('login');const ctl=new AbortController(),timer=setTimeout(()=>ctl.abort(),12000);
  try{const r=await fetch(path,{method:body?'POST':'GET',cache:'no-store',signal:ctl.signal,headers:{Authorization:'Bearer '+t,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});if(token()!==t)throw Error('changed');if(r.status===401||r.status===403)throw Error('login');const d=await r.json();if(!r.ok||d.ok!==true)throw Error('server');return d;}finally{clearTimeout(timer);}}
 function icon(){const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');const path=document.createElementNS(svg.namespaceURI,'path');path.setAttribute('d','M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M10 21h4');svg.append(path);return svg;}
 function group(t){const date=new Date(t),now=new Date(Date.now()+offset);if(date.toDateString()===now.toDateString())return 'اليوم';now.setDate(now.getDate()-1);if(date.toDateString()===now.toDateString())return 'أمس';return date.toLocaleDateString('ar',{day:'numeric',month:'long',year:'numeric'});}
 function render(){rows=rows.filter(valid).sort((a,b)=>stamp(b)-stamp(a));const unread=rows.filter(n=>!n.read).length;
  $('cntAll').textContent=rows.length;$('cntUnread').textContent=unread;$('unreadBadge').textContent=unread;$('unreadBadge').hidden=!unread;
  $('summaryTxt').textContent=unread?unread+' إشعار غير مقروء':'رسائل الإدارة فقط';
  const shown=filter==='unread'?rows.filter(n=>!n.read):rows;const box=$('notifications');box.replaceChildren();$('emptyState').hidden=shown.length>0;
  $('emptyTitle').textContent=filter==='unread'?'أنت مطّلع على كل جديد':'لا توجد إشعارات حالياً';$('emptyText').textContent=filter==='unread'?'لا توجد رسائل غير مقروءة من الإدارة.':'ستظهر هنا رسائل الإدارة وتحديثات المنصة عند وصولها.';
  let lastGroup='';for(const n of shown){const label=group(stamp(n));if(label!==lastGroup){box.append(node('h2',label,'group-label'));lastGroup=label;}
   const card=node('article',null,'ncard'+(!n.read?' unread':''));const ico=node('div',null,'nico');ico.append(icon());const body=node('div',null,'nbody'),top=node('div',null,'ntop');top.append(node('span','إدارة المنصة','sender'));if(!n.read)top.append(node('span','جديد','new-dot'));
   body.append(top,node('h3',n.title||'إشعار','ntitle'),node('p',n.body||n.text||n.message||'','nmsg'));const meta=node('div',null,'nmeta');const time=node('time',new Date(stamp(n)).toLocaleTimeString('ar',{hour:'2-digit',minute:'2-digit'}),'ntime');time.dateTime=new Date(stamp(n)).toISOString();time.title='وصل في '+new Date(stamp(n)).toLocaleString('ar')+' · يُحذف في '+new Date(stamp(n)+TTL).toLocaleString('ar');meta.append(time);
   if(!n.read&&n.id!=null){const b=node('button','تحديد كمقروء','read-one');b.type='button';b.addEventListener('click',()=>read(String(n.id)));meta.append(b);}else meta.append(node('span',n.read?'✓ مقروء':'جديد','read-label'));
   body.append(meta);card.append(ico,body);box.append(card);
  }controls();
 }
 async function load(){if(busy)return;const t=token();if(owner!==t){rows=[];owner=t;render();}busy=true;controls();
  try{const d=await api('/api/notifications');if(Number.isFinite(Number(d.serverTime)))offset=Number(d.serverTime)-Date.now();rows=Array.isArray(d.notifications)?d.notifications:[];status('');render();}
  catch(e){if(e.message==='login'||e.message==='changed'){rows=[];render();}status(e.message==='login'?'سجّل الدخول لعرض إشعارات حسابك.':e.message==='changed'?'تغيّرت الجلسة؛ جارٍ تحديث الحساب.':'تعذّر تحديث الإشعارات. اضغط زر التحديث للمحاولة مجدداً.',true);}
  finally{busy=false;controls();}}
 async function read(id){if(busy)return;busy=true;controls();try{await api('/api/notifications/read',{id});rows.forEach(n=>{if(!id||String(n.id)===id)n.read=true;});status('');render();toast(id?'تم تحديد الإشعار كمقروء':'تم تحديد جميع الإشعارات كمقروءة');}catch(e){status(e.message==='login'?'الجلسة انتهت؛ سجّل الدخول.':'تعذّر تحديث حالة القراءة. حاول مجدداً.',true);}finally{busy=false;controls();}}
 document.querySelectorAll('[data-filter]').forEach(b=>b.addEventListener('click',()=>{filter=b.dataset.filter;document.querySelectorAll('[data-filter]').forEach(t=>{const active=t===b;t.classList.toggle('on',active);t.setAttribute('aria-pressed',String(active));});render();}));
 $('refresh').addEventListener('click',load);$('readAll').addEventListener('click',()=>read(''));
 let poll;function startPoll(){if(!poll)poll=setInterval(()=>{if(!document.hidden){render();load();}},30000);}startPoll();
 document.addEventListener('visibilitychange',()=>{if(!document.hidden)load();});window.addEventListener('storage',e=>{if(e.key==='skygo_session'||e.key==='apex_token'){rows=[];render();load();}});window.addEventListener('pagehide',()=>{clearInterval(poll);poll=null;});window.addEventListener('pageshow',()=>{startPoll();load();});load();
})();
