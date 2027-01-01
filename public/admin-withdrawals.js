/* لوحة الإدارة — طلبات السحب الخارجي (قيد الانتظار / موافقة / رفض) */
(function(){
'use strict';
if(window.__APX_ADMIN_WD__) return; window.__APX_ADMIN_WD__=true;
function tok(){ try{ return (typeof TOKEN!=='undefined'&&TOKEN)||localStorage.getItem('apex_admin_token')||''; }catch(e){ return ''; } }
function esc(s){ return String(s==null?'':s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];}); }
function fmt(n){ var x=Number(n); if(!isFinite(x)) return '0.00'; var s=x.toFixed(8).replace(/0+$/,'').replace(/\.$/,''); var p=s.split('.'); if(!p[1]) return p[0]+'.00'; if(p[1].length<2) p[1]=p[1].padEnd(2,'0'); return p[0]+'.'+p[1]; }
function dt(ts){ try{ var d=new Date(Number(ts)); if(isNaN(d)) return '—'; var p=function(x){return String(x).padStart(2,'0');}; return d.getFullYear()+'/'+p(d.getMonth()+1)+'/'+p(d.getDate())+' '+p(d.getHours())+':'+p(d.getMinutes()); }catch(e){ return '—'; } }
function japi(path,body){ var t=tok(); return fetch(path,{method:body?'POST':'GET',cache:'no-store',headers:{Accept:'application/json','Content-Type':'application/json',Authorization:'Bearer '+t},body:body?JSON.stringify(body):undefined}).then(function(r){ return r.json().catch(function(){return {};}).then(function(d){ if(!r.ok||!d||d.ok!==true){ var e=new Error((d&&d.error)||'error'); e.code=(d&&d.error)||'error'; e.data=d; throw e; } return d; }); }); }
var NET={ethereum:'Ethereum (ERC20)',tron:'Tron (TRC20)',bsc:'BNB Chain (BEP20)',bitcoin:'Bitcoin',solana:'Solana',polkadot:'Polkadot',cardano:'Cardano',dogecoin:'Dogecoin',litecoin:'Litecoin'};
var FILTER='pending', DATA={requests:[],pending:0}, BUSY=false, TIMER=null;
var ERR={insufficient_balance:'رصيد المستخدم لا يكفي لتنفيذ الخصم',already_reviewed:'تمت مراجعة الطلب مسبقاً',not_found:'الطلب غير موجود',unauthorized:'انتهت جلسة الإدارة'};
function css(){ if(document.getElementById('wdqCss')) return; var st=document.createElement('style'); st.id='wdqCss'; st.textContent=
'.wdq-top{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:6px 0 12px}'+
'.wdq-chip{padding:8px 13px;border-radius:11px;background:#1c232c;border:1px solid #252d38;color:#8a94a3;font-weight:800;font-size:12.5px;cursor:pointer}'+
'.wdq-chip.on{border-color:#e0a615;color:#f8d979;background:rgba(224,166,21,.13)}'+
'.wdq-btn{border:0;border-radius:10px;padding:9px 16px;font-weight:900;font-size:13px;cursor:pointer;font-family:inherit}'+
'.wdq-btn.ok{background:#0ecb81;color:#05231a}.wdq-btn.bad{background:rgba(246,70,93,.16);color:#ff9aa8;border:1px solid rgba(246,70,93,.45)}'+
'.wdq-btn.g{background:#1c232c;color:#eef2f6;border:1px solid #252d38}'+
'.wdq-card{background:#141920;border:1px solid #252d38;border-radius:15px;padding:13px 14px;margin-bottom:10px}'+
'.wdq-row{display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:space-between}'+
'.wdq-amt{font-size:17px;font-weight:900;color:#f8d979;direction:ltr;unicode-bidi:isolate}'+
'.wdq-pill{display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border-radius:999px;font-size:11px;font-weight:900}'+
'.wdq-pill.pend{background:rgba(240,185,11,.13);color:#f7d774;border:1px solid rgba(240,185,11,.35)}'+
'.wdq-pill.ok{background:rgba(14,203,129,.13);color:#7ff0c2;border:1px solid rgba(14,203,129,.4)}'+
'.wdq-pill.bad{background:rgba(246,70,93,.12);color:#ff9aa8;border:1px solid rgba(246,70,93,.35)}'+
'.wdq-meta{font-size:12px;color:#8a94a3;line-height:1.9;margin-top:8px;word-break:break-all}'+
'.wdq-meta b{color:#dbe3ec;font-weight:800}.wdq-meta .l{direction:ltr;unicode-bidi:isolate;display:inline-block}'+
'.wdq-act{display:flex;gap:8px;margin-top:11px}'+
'.wdq-empty{text-align:center;color:#8a94a3;padding:26px 0;font-size:13px}'+
'.wdq-qrbox{display:flex;gap:12px;align-items:center;flex-wrap:wrap;margin-top:11px;padding:10px;border-radius:12px;background:#0f141a;border:1px solid #252d38}'+
'.wdq-qr{width:104px;height:104px;background:#fff;border-radius:10px;padding:6px;cursor:zoom-in;display:block;flex:0 0 auto}'+
'.wdq-qrinfo{flex:1;min-width:170px}'+
'.wdq-qrlabel{font-size:12px;color:#8a94a3;line-height:1.7;margin-bottom:8px}'+
'.wdq-qrbtn{display:flex;gap:8px;flex-wrap:wrap}'+
'#wdqQrModal{display:none;position:fixed;inset:0;z-index:99999}'+
'#wdqQrModal.on{display:block}'+
'.wdq-qrmask{position:absolute;inset:0;background:rgba(0,0,0,.72)}'+
'.wdq-qrdlg{position:relative;z-index:1;max-width:340px;margin:8vh auto 0;background:#141920;border:1px solid #252d38;border-radius:18px;padding:16px;text-align:center}'+
'.wdq-qrhead{display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;font-size:14px;font-weight:900}'+
'.wdq-qrbig{background:#fff;border-radius:14px;padding:12px;display:inline-block;margin:0 auto 12px}'+
'.wdq-qrbig img{display:block;width:min(72vw,260px);height:min(72vw,260px)}'+
'.wdq-qraddr2{font-size:12px;color:#dbe3ec;direction:ltr;word-break:break-all;margin-bottom:12px;line-height:1.7}';
document.head.appendChild(st); }
function naviHtml(){ return '<div class="navi" id="wdQueueNav" data-pg="wd-queue" role="button" tabindex="0"><svg viewBox="0 0 24 24"><path d="M12 3v12M7 10l5-5 5 5M4 21h16"></path></svg><span>سحب الأرصدة</span><span class="badge" id="wdQueueBadge"></span></div>'; }
function pageHtml(){ return '<div class="page" id="pg-wd-queue">'+
 '<div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:6px">'+
 '<div><h2 style="font-size:18px;font-weight:900">سحب الأرصدة</h2><div style="font-size:12px;color:#8a94a3;margin-top:4px">طلبات سحب المستخدمين إلى محافظ خارجية. الطلب يُخصم من رصيد المستخدم فقط عند الضغط على «قبول».</div></div>'+
 '<button class="wdq-btn g" id="wdqRefresh" type="button">تحديث</button></div>'+
 '<div class="wdq-top" id="wdqChips"></div><div id="wdqList"><div class="wdq-empty">جارٍ التحميل…</div></div></div>'; }
function mount(){ css();
 if(!document.getElementById('wdQueueNav')){ var anchor=document.querySelector('.navi[data-pg="moneyflow"]')||document.querySelector('.navi[data-pg="requests"]')||document.querySelector('.navi'); if(anchor&&anchor.parentNode) anchor.parentNode.insertBefore((function(){var d=document.createElement('div');d.innerHTML=naviHtml();return d.firstChild;})(), anchor.nextSibling); }
 if(!document.getElementById('pg-wd-queue')){ var pages=document.querySelectorAll('.page'); var host=pages.length?pages[0].parentNode:null; if(host){ var d2=document.createElement('div'); d2.innerHTML=pageHtml(); host.appendChild(d2.firstChild); } }
 var nv=document.getElementById('wdQueueNav'); if(nv){ nv.addEventListener('click',function(){ setTimeout(function(){ show(); load(); },0); }); nv.addEventListener('keydown',function(e){ if(e.key==='Enter'||e.key===' '){ e.preventDefault(); nv.click(); } }); }
 var rf=document.getElementById('wdqRefresh'); if(rf) rf.addEventListener('click',load);
 var ch=document.getElementById('wdqChips'); if(ch) ch.addEventListener('click',function(e){ var b=e.target.closest('[data-f]'); if(!b) return; FILTER=b.getAttribute('data-f'); render(); load(); });
 if(!TIMER) TIMER=setInterval(function(){ try{ if(document.visibilityState==='visible'&&document.getElementById('pg-wd-queue')?.classList.contains('on')) load(true); else if(document.visibilityState==='visible') load(true); }catch(e){} },25000);
}
function show(){ var p=document.getElementById('pg-wd-queue'); if(p) p.classList.add('on'); }
function chips(){ var f=[['pending','قيد الانتظار'],['all','الكل'],['approved','تم السحب'],['rejected','مرفوض']]; var h=''; f.forEach(function(x){ h+='<button type="button" class="wdq-chip'+(FILTER===x[0]?' on':'')+'" data-f="'+x[0]+'">'+x[1]+'</button>'; }); var el=document.getElementById('wdqChips'); if(el) el.innerHTML=h; }
function badge(){ var b=document.getElementById('wdQueueBadge'); if(!b) return; if(DATA.pending>0){ b.textContent=String(DATA.pending); b.classList.add('on'); } else { b.classList.remove('on'); } }
function qrFor(text){ try{ if(window.QRMini&&typeof QRMini.svgDataUri==='function') return QRMini.svgDataUri(String(text)); }catch(e){} try{ if(typeof qrSrc==='function') return qrSrc(String(text)); }catch(e){} return ''; }
function qrBox(r){ if(r.status!=='pending'||!r.address) return ''; var q=qrFor(r.address); if(!q) return ''; var a=esc(r.address);
 return '<div class="wdq-qrbox"><img class="wdq-qr" alt="QR" src="'+q+'" data-bigqr="'+a+'" title="اضغط لتكبير الرمز"><div class="wdq-qrinfo"><div class="wdq-qrlabel">رمز QR لعنوان المستلم — امسحه من محفظتك لإرسال المبلغ بسرعة</div><div class="wdq-qrbtn"><button type="button" class="wdq-btn g" data-bigqr="'+a+'">تكبير الرمز</button><button type="button" class="wdq-btn g" data-copy="'+a+'">نسخ العنوان</button></div></div></div>'; }
function ensureModal(){ if(document.getElementById('wdqQrModal')) return; var m=document.createElement('div'); m.id='wdqQrModal';
 m.innerHTML='<div class="wdq-qrmask" data-qrclose="1"></div><div class="wdq-qrdlg" role="dialog" aria-modal="true"><div class="wdq-qrhead"><b>رمز QR لعنوان السحب</b><button type="button" class="wdq-btn g" data-qrclose="1">إغلاق</button></div><div id="wdqQrBig"></div><div class="wdq-qraddr2" id="wdqQrAddr"></div><button type="button" class="wdq-btn ok" id="wdqQrCopy">نسخ العنوان</button></div>';
 document.body.appendChild(m); }
function openQr(addr){ ensureModal(); var q=qrFor(addr); var m=document.getElementById('wdqQrModal'); var big=document.getElementById('wdqQrBig'); var ad=document.getElementById('wdqQrAddr'); var cp=document.getElementById('wdqQrCopy');
 if(big) big.innerHTML = q?('<div class="wdq-qrbig"><img alt="QR" src="'+q+'"></div>'):'';
 if(ad) ad.textContent = String(addr||'');
 if(cp) cp.setAttribute('data-copy', String(addr||''));
 if(m) m.classList.add('on'); }
function closeQr(){ var m=document.getElementById('wdqQrModal'); if(m) m.classList.remove('on'); }
function copyText(t){ t=String(t||''); var ok=false; try{ if(navigator.clipboard&&navigator.clipboard.writeText){ navigator.clipboard.writeText(t); ok=true; } }catch(e){} if(!ok){ try{ var ta=document.createElement('textarea'); ta.value=t; ta.setAttribute('readonly',''); ta.style.position='fixed'; ta.style.opacity='0'; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove(); ok=true; }catch(e){} } return ok; }
function copied(btn){ if(!btn) return; var old=btn.getAttribute('data-old')||btn.textContent; btn.setAttribute('data-old',old); btn.textContent='تم النسخ ✓'; setTimeout(function(){ btn.textContent=old; },1500); }
function render(){ chips(); badge(); var box=document.getElementById('wdqList'); if(!box) return; var rows=(DATA.requests||[]).filter(function(r){ return FILTER==='all'?true:r.status===FILTER; }); if(!rows.length){ box.innerHTML='<div class="wdq-empty">'+(FILTER==='pending'?'ما في طلبات سحب قيد الانتظار حالياً.':'لا توجد طلبات في هذا القسم.')+'</div>'; return; }
 var h=''; rows.forEach(function(r){ var cls=r.status==='pending'?'pend':(r.status==='approved'?'ok':'bad'); var txt=r.status==='pending'?'قيد الانتظار':(r.status==='approved'?'تم السحب':'مرفوض');
  h+='<div class="wdq-card" data-id="'+esc(r.id)+'"><div class="wdq-row"><div class="wdq-amt">'+fmt(r.amount)+' '+esc(r.currency)+'</div><span class="wdq-pill '+cls+'">'+txt+'</span></div>'+
  '<div class="wdq-meta">المستخدم: <b>'+esc(r.userName||'—')+'</b> · <b class="l">'+esc(r.userEmail||'')+'</b> · رصيده: <b class="l">'+fmt(r.balance)+' '+esc(r.currency)+'</b><br>'+
  'العمولة: <b class="l">'+fmt(r.fee)+'</b> · الصافي الذي يصل: <b class="l">'+fmt(r.net)+' '+esc(r.currency)+'</b><br>'+
  'الشبكة: <b>'+esc(NET[r.network]||r.network)+'</b> · التأكيد: <b>'+(r.proof==='passkey'?'بصمة الإصبع':'كلمة السر')+'</b><br>'+
  'العنوان: <b class="l">'+esc(r.address)+'</b>'+(r.memo?' · المذكرة: <b class="l">'+esc(r.memo)+'</b>':'')+'<br>'+
  'أُنشئ: '+dt(r.createdAt)+(r.reviewedAt?' · رُوجع: '+dt(r.reviewedAt):'')+' · رقم الطلب: <b class="l">'+esc(r.id)+'</b>'+
  (r.status==='rejected'&&r.rejectReason?'<br>سبب الرفض: <b style="color:#ff9aa8">'+esc(r.rejectReason)+'</b>':'')+'</div>';
  h+=qrBox(r);
  if(r.status==='pending'){ h+='<div class="wdq-act"><button type="button" class="wdq-btn ok" data-do="approve">قبول وخصم الرصيد</button><button type="button" class="wdq-btn bad" data-do="reject">رفض</button></div>'; }
  h+='</div>'; });
 box.innerHTML=h;
}
function load(silent){ japi('/api/admin/wd/list'+(FILTER==='all'?'':'?status='+encodeURIComponent(FILTER))).then(function(d){ DATA.requests=d.requests||[]; DATA.pending=Number(d.pending)||0; render(); }).catch(function(e){ if(!silent){ var box=document.getElementById('wdqList'); if(box) box.innerHTML='<div class="wdq-empty">تعذّر تحميل طلبات السحب: '+esc(ERR[e.code]||e.message||'خطأ')+'</div>'; } }); }
function act(id,kind,card){ if(BUSY) return; var reason=''; if(kind==='reject'){ reason=window.prompt('سبب الرفض (يظهر للمستخدم):','العنوان غير صحيح'); if(reason===null) return; reason=String(reason||'').trim().slice(0,200); }
 if(kind==='approve'&&!window.confirm('قبول السحب سيخصم المبلغ من رصيد المستخدم. متابعة؟')) return;
 BUSY=true; var btns=card?card.querySelectorAll('button'):[]; btns.forEach(function(b){ b.disabled=true; });
 var url='/api/admin/wd/'+encodeURIComponent(id)+'/'+kind;
 japi(url, kind==='reject'?{reason:reason}:{}).then(function(){ if(typeof toast==='function') toast(kind==='approve'?'تم قبول السحب وخصم الرصيد':'تم رفض الطلب'); load(); }).catch(function(e){ alert(ERR[e.code]||e.message||'تعذّر تنفيذ العملية'); load(); }).finally(function(){ BUSY=false; btns.forEach(function(b){ b.disabled=false; }); });
}
function wire(){ var box=document.getElementById('pg-wd-queue'); if(!box||box.__wired) return; box.__wired=true; box.addEventListener('click',function(e){ var b=e.target.closest('[data-do]'); if(!b) return; var card=b.closest('.wdq-card'); if(!card) return; var id=card.getAttribute('data-id'); act(id,b.getAttribute('data-do'),card); }); }
function wireQr(){ if(window.__wdqQrWired) return; window.__wdqQrWired=true;
 document.addEventListener('click', function(e){ var b=(e.target&&e.target.closest)?e.target.closest('[data-bigqr],[data-copy],[data-qrclose]'):null; if(!b) return;
  if(b.hasAttribute('data-qrclose')){ closeQr(); return; }
  if(b.hasAttribute('data-copy')){ if(copyText(b.getAttribute('data-copy'))) copied(b); return; }
  if(b.hasAttribute('data-bigqr')){ openQr(b.getAttribute('data-bigqr')); } });
 document.addEventListener('keydown', function(e){ if(e.key==='Escape') closeQr(); }); }
function boot(){ try{ mount(); wire(); wireQr(); }catch(e){} }
if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',boot,{once:true}); else boot();
window.addEventListener('load',function(){ try{ mount(); wire(); load(true); }catch(e){} });
})();
