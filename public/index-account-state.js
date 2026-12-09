/* A cached token is not confirmation of account status. */
(function(){
'use strict';
let run=0,timer;
function readToken(){try{const s=JSON.parse(localStorage.getItem('skygo_session')||'{}');return s?.token||localStorage.getItem('apex_token')||'';}catch(_){try{return localStorage.getItem('apex_token')||'';}catch(_){return '';}}}
function conceal(){document.documentElement.removeAttribute('data-apx-account');}
function setText(id,text){const n=document.getElementById(id);if(n)n.textContent=text;}
function bindBell(){const b=document.querySelector('[data-pro-event-click="p3-1"]');if(b)b.addEventListener('click',e=>{e.preventDefault();e.stopImmediatePropagation();location.href=readToken()?'notifications.html':'login.html?next=notifications.html';},true);}
async function confirm(){clearTimeout(timer);const seq=++run;conceal();const tok=readToken(),guest=new URLSearchParams(location.search).get('guest')==='1';
 document.documentElement.classList.toggle('guest-mode',!tok||guest);if(!tok||guest)return;
 const c=new AbortController(),timeout=setTimeout(()=>c.abort(),12000);
 try{const r=await fetch('/api/auth/me',{cache:'no-store',credentials:'same-origin',headers:{Authorization:'Bearer '+tok},signal:c.signal});if(seq!==run||tok!==readToken())return;
 if(r.status===401){document.documentElement.classList.add('guest-mode');return;}if(!r.ok)throw Error('auth_unavailable');const d=await r.json();if(d.ok!==true||!d.user)throw Error('invalid_account');if(seq!==run||tok!==readToken())return;
 const status=String(d.status||d.user.status||'').toLowerCase();
 const pending=['pending','under_review','review'].includes(status),approved=['approved','verified','active'].includes(status),rejected=['rejected'].includes(status);
 if(!pending&&!approved&&!rejected)return;
 const label=pending?'قيد المراجعة':approved?'موثّق':'مرفوض';
 for(const id of ['vfBadge','pfKycTxt','kycStatusVal']){const el=document.getElementById(id);if(el)el.removeAttribute('data-i18n');setText(id,label);}
 setText('kBanTx',pending?'حسابك قيد المراجعة من الإدارة':approved?'تم توثيق حسابك بنجاح':'تم رفض التوثيق. راجع السبب وأعد إرسال الوثائق.');
 const k=document.getElementById('kBanBtn');if(k)k.style.display=rejected?'inline-flex':'none';
 const title=document.getElementById('kycTitle'),desc=document.getElementById('kycDesc');if(title)title.removeAttribute('data-i18n');if(desc)desc.removeAttribute('data-i18n');
 setText('kycTitle',pending?'الحساب قيد المراجعة':approved?'الحساب موثّق':'التوثيق مرفوض');setText('kycDesc',pending?'حالة حسابك مؤكّدة من الخادم وهي قيد المراجعة.':approved?'تم اعتماد توثيق حسابك.':'يرجى مراجعة سبب الرفض وإعادة إرسال الوثائق.');
 document.documentElement.setAttribute('data-apx-account','confirmed');
 }catch(_){if(seq===run)timer=setTimeout(confirm,15000);}finally{clearTimeout(timeout);}
}
conceal();function boot(){bindBell();confirm();}if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',boot,{once:true});else boot();window.addEventListener('storage',e=>{if(['skygo_session','apex_token'].includes(e.key))confirm();});window.addEventListener('online',confirm);document.addEventListener('visibilitychange',()=>{if(!document.hidden)confirm();});
})();
