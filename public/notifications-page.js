(function(){'use strict';
const $=id=>document.getElementById(id);let renderKey='',marking=false;
function node(tag,text,cls){const el=document.createElement(tag);if(text!=null)el.textContent=text;if(cls)el.className=cls;return el;}
function paint(s){$('inboxStatus').textContent=s.message;$('loginLink').hidden=!['guest','auth'].includes(s.phase);$('refreshInbox').disabled=s.phase==='loading';$('markAll').disabled=marking||!s.unread||s.phase!=='ready';
 const key=JSON.stringify(s.items);if(key===renderKey&&s.phase!=='ready'&&s.items.length)return;renderKey=key;const list=$('inboxList');list.replaceChildren();
 if(!s.items.length){list.append(node('p',s.phase==='ready'?'ما في رسائل حالياً.':s.phase==='retrying'?'التحميل غير متاح مؤقتاً؛ هاد مو دليل إن صندوق الرسائل فارغ.':'', 'inbox-empty'));return;}
 for(const n of s.items){const card=node('article',null,'inbox-card'+(n.read?'':' unread'));card.append(node('h2',String(n.title||'رسالة من الإدارة')),node('p',String(n.body||'')));
 const raw=n.receivedAt||n.createdAt||n.ts||n.time;let date=typeof raw==='number'?new Date(raw<1e11?raw*1000:raw):new Date(raw);if(raw&&!isNaN(date.getTime()))card.append(node('time',date.toLocaleString('ar')));
 if(!n.read){const b=node('button','تحديد كمقروءة','inbox-read');b.type='button';b.addEventListener('click',async()=>{b.disabled=true;try{await APXNotifications.markRead(n.id);}catch(_){$('actionStatus').textContent='ما تأكّد حفظ القراءة. جرّب مرة تانية.';b.disabled=false;}});card.append(b);}list.append(card);}
}
$('refreshInbox').addEventListener('click',()=>APXNotifications.refresh());$('markAll').addEventListener('click',async()=>{if(marking)return;marking=true;$('markAll').disabled=true;$('actionStatus').textContent='';try{await APXNotifications.markRead();}catch(_){$('actionStatus').textContent='ما تأكّد حفظ القراءة. جرّب مرة تانية.';}finally{marking=false;paint(APXNotifications.getState());}});APXNotifications.subscribe(paint);
})();
