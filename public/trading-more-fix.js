/* Apex Trading — تشغيل أيقونات «المزيد» + زر X + إزالة شارة المصدر «مباشر» وملاحظة الشبكات */
(function(){
'use strict';
var doc=document;
function $(s,r){return (r||doc).querySelector(s);}
function $$(s,r){return Array.prototype.slice.call((r||doc).querySelectorAll(s));}
function mask(){return doc.getElementById('sheetMask');}
function closeAll(){
  $$('.bsheet.on').forEach(function(s){s.classList.remove('on');});
  var m=mask();if(m)m.classList.remove('on');
}
function openSheet(id){
  var s=doc.getElementById(id);if(!s)return false;
  closeAll();s.classList.add('on');var m=mask();if(m)m.classList.add('on');
  return true;
}
function toast(msg){
  var t=doc.getElementById('toast');if(!t)return;
  t.textContent=msg;t.classList.add('on');clearTimeout(t._tm);
  t._tm=setTimeout(function(){t.classList.remove('on');},2200);
}
function click(sel){var el=$(sel);if(el){try{el.click();}catch(_){}return true;}return false;}
function scrollToEl(el){if(el&&el.scrollIntoView)try{el.scrollIntoView({behavior:'smooth',block:'start'});}catch(_){el.scrollIntoView();}}
function currentSym(){
  try{var s=new URLSearchParams(location.search).get('symbol');if(s)return s.toUpperCase();}catch(_){}
  var p=doc.getElementById('pairName');var b=p?p.textContent.replace(/[^A-Za-z0-9]/g,'').toUpperCase():'';
  return b||'BTCUSDT';
}
function toggleFavorite(){
  var sym=currentSym(),F=window.ApexFavorites;
  if(!F){toast('المفضلة غير متاحة الآن');return;}
  var on=false;try{on=(F.list?F.list():[]).indexOf(sym)>=0;}catch(_){}
  try{
    if(typeof F.toggle==='function')F.toggle(sym);
    else if(on&&typeof F.remove==='function')F.remove(sym);
    else if(!on&&typeof F.add==='function')F.add(sym);
  }catch(_){}
  toast(on?'أُزيلت من المفضلة':'أُضيفت إلى المفضلة');
}
var ACT={
  '414':function(){closeAll();},
  '410':function(){closeAll();},
  '217':function(){setTimeout(function(){var s=doc.getElementById('menuSheet');if(s&&!s.classList.contains('on'))openSheet('menuSheet');},40);},
  '418':function(){closeAll();click('.dtab[data-dt="orders"]');scrollToEl($('.dtabs-wrap'));},
  '423':function(){closeAll();click('.dtab[data-dt="bal"]');scrollToEl($('.dtabs-wrap'));},
  '429':function(){closeAll();click('[data-chart-event="event-223"]');setTimeout(function(){var h=doc.getElementById('histSheet');if(h&&!h.classList.contains('on'))openSheet('histSheet');},120);},
  '437':function(){closeAll();if(!click('.aibadge')){var ai=doc.getElementById('aiChat');if(ai)scrollToEl(ai);}},
  '445':function(){closeAll();location.href='settings.html';},
  '451':function(){closeAll();var c=doc.getElementById('demoChk');if(c){c.click();toast(c.checked?'وضع التداول التجريبي: مفعّل':'وضع التداول التجريبي: متوقف');}else toast('التداول التجريبي غير متاح الآن');},
  '457':function(){closeAll();location.href='markets.html';},
  '465':function(){closeAll();toast('الرسوم تُحسب تلقائياً عند تنفيذ الأمر وتظهر في تفاصيل العملية.');},
  '472':function(){closeAll();click('.ctab[data-cv="data"]');scrollToEl($('.ctabs'));},
  '478':function(){closeAll();location.href='notifications.html';},
  '484':function(){closeAll();location.href='guide.html';},
  '489':function(){closeAll();toggleFavorite();}
};
doc.addEventListener('click',function(e){
  var t=e.target;if(!t||!t.closest)return;
  var x=t.closest('.bs-x');
  if(x){e.preventDefault();e.stopPropagation();closeAll();return;}
  if(t.closest('#sheetMask')){closeAll();return;}
  var btn=t.closest('[data-chart-event]');
  if(!btn)return;
  var id=String(btn.getAttribute('data-chart-event')||'').replace('event-','');
  var fn=ACT[id];
  if(!fn)return;
  if(id==='217'){fn();return;}
  e.preventDefault();e.stopPropagation();
  try{fn();}catch(_){}
},true);

/* ===== إزالة أي شارة مصدر «مباشر» وأي ذكر للمنصة/المصدر وملاحظة الشبكات ===== */
function labelOnly(el){
  var t=(el.textContent||'').replace(/مباشر/g,'').replace(/Apex|Binance|بينانس|بيانسس/gi,'').replace(/[·•\-\s()\u200f\u200e]/g,'');
  return t.length===0;
}
function killLabels(){
  var w=doc.createTreeWalker(doc.body,NodeFilter.SHOW_TEXT,null),n,hits=[];
  while(n=w.nextNode()){
    var v=n.nodeValue||'';if(!v)continue;
    if(/مباشر/.test(v))hits.push({n:n,k:'live'});
    else if(/الشبكات/.test(v)&&(/تُجلب|مباشرة|تلقائياً|تلقائيًا/.test(v)))hits.push({n:n,k:'note'});
    else if(/Binance|بينانس|بيانسس/i.test(v))hits.push({n:n,k:'bin'});
  }
  hits.forEach(function(h){
    var node=h.n,el=node.parentElement;if(!el||!el.parentElement)return;
    if(h.k==='bin'){
      var nv=(node.nodeValue||'').replace(/Binance|بينانس|بيانسس/gi,'').replace(/\s*·\s*$/,'').trim();
      node.nodeValue=nv;if(!nv)el.remove();return;
    }
    if(h.k==='live'){
      var root=el;
      while(root.parentElement&&root.parentElement!==doc.body&&labelOnly(root.parentElement))root=root.parentElement;
      if(labelOnly(root))root.remove();else{node.nodeValue='';if(!(el.textContent||'').trim())el.remove();}
      return;
    }
    /* note: «تُجلب الشبكات مباشرة وتُحدَّث تلقائياً» */
    var r2=el;
    for(var i=0;i<4&&r2.parentElement&&r2.parentElement!==doc.body;i++){
      var t=(r2.parentElement.textContent||'').replace(/\s+/g,' ').trim();
      if(t.length<=160&&/تُجلب|مباشرة|تلقائياً|تلقائيًا/.test(t))r2=r2.parentElement;else break;
    }
    r2.remove();
  });
  /* شارة اسم المصدر «Apex» أو «Binance» داخل لوحة الشبكات */
  ['mkGrid','netWrap'].forEach(function(id){
    var box=doc.getElementById(id);if(!box)return;
    $$('span,div,b,small,em,strong,p',box).forEach(function(e){
      if(e.children.length>1)return;
      var tx=(e.textContent||'').trim();
      if(tx.length<=12&&/^(Apex|Binance|بينانس)$/i.test(tx))e.remove();
    });
  });
}
var tl=null;
function schedule(){if(tl)return;tl=setTimeout(function(){tl=null;try{killLabels();}catch(_){}},80);}
if(doc.readyState==='loading')doc.addEventListener('DOMContentLoaded',schedule,{once:true});else schedule();
try{new MutationObserver(schedule).observe(doc.documentElement,{childList:true,subtree:true,characterData:true});}catch(_){}
setInterval(schedule,2500);
})();
