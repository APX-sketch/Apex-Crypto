/* Apex pages fix — إزالة الإيموجي من شرائح الأسواق، توست البصمة، تبديل الثيم واللغة */
(function(){
'use strict';
var doc=document,html=doc.documentElement;
function ready(fn){if(doc.readyState==='loading')doc.addEventListener('DOMContentLoaded',fn,{once:true});else fn();}

/* ===== 1) إزالة الرموز/الإيموجي من شرائح السوق وأسهم الترتيب ===== */
var EMO=/[\u2190-\u21FF\u2300-\u27BF\u2B00-\u2BFF\uFE0F\u200D]|[\uD800-\uDBFF][\uDC00-\uDFFF]/g;
function cleanChip(el){
  if(!el||el.nodeType!==1)return;
  var w=doc.createTreeWalker(el,NodeFilter.SHOW_TEXT,null),n,changed=false;
  while(n=w.nextNode()){
    var v=n.nodeValue, c=v.replace(EMO,'').replace(/\s{2,}/g,' ').trim();
    if(c!==v.trim()){n.nodeValue=c;changed=true;}
  }
  if(changed&&!el.textContent.trim()&&el.dataset.i18n){var t=window.APEX_I18N&&APEX_I18N.t?APEX_I18N.t(el.dataset.i18n):'';if(t)el.textContent=t;}
}
function cleanAll(){
  doc.querySelectorAll('.mcat,.market-sort').forEach(function(el){
    if(el.classList.contains('market-sort')){var s=el.textContent.replace(/\u2195/g,'').replace(/\s+/g,' ').trim();if(s!==el.textContent)el.textContent=s;}
    else cleanChip(el);
  });
}

/* ===== 2) حذف نص «مفتاح هذا الجهاز مسجل ومؤكد على السيرفر» ===== */
var FP=/(مسجل\s*ومؤكد|مفتاح\s*هذا\s*الجهاز)/;
function killFingerprint(root){
  var scope=root&&root.nodeType===1?root:doc;
  var w=doc.createTreeWalker(scope,NodeFilter.SHOW_TEXT,null),n,hit=[];
  while(n=w.nextNode()){if(FP.test(n.nodeValue||''))hit.push(n);}
  hit.forEach(function(node){
    var el=node.parentElement;if(!el)return;
    /* إذا كان العنصر يحتوي نصاً آخر غير الرسالة نحذف النص فقط */
    var rest=el.textContent.replace(FP,'').trim();
    if(el.children.length===0&&rest.length<3){el.remove();}
    else if(el.children.length<=1&&rest.length<3){el.remove();}
    else{node.nodeValue='';}
  });
}

/* ===== 3) توست ===== */
function toast(msg){
  var t=doc.getElementById('toast');
  if(t){t.textContent=msg;t.classList.add('show');clearTimeout(t._tm);t._tm=setTimeout(function(){t.classList.remove('show');},2200);return;}
  t=doc.getElementById('apxFixToast');
  if(!t){t=doc.createElement('div');t.id='apxFixToast';doc.body.appendChild(t);}
  t.textContent=msg;t.classList.add('show');clearTimeout(t._tm);t._tm=setTimeout(function(){t.classList.remove('show');},2200);
}

/* ===== 4) تفعيل/إيقاف البصمة: سويتش + توست بسيط ===== */
function bioState(el){return el.classList.contains('on')||el.classList.contains('active')||el.classList.contains('checked')||el.getAttribute('aria-checked')==='true';}
doc.addEventListener('click',function(e){
  var sw=e.target&&e.target.closest?e.target.closest('#swBio'):null;
  if(!sw)return;
  var before=bioState(sw);
  setTimeout(function(){
    var now=bioState(sw);
    if(now!==before)toast(now?'تم تفعيل البصمة':'تم إيقاف البصمة');
    killFingerprint(doc.body);
  },120);
  setTimeout(function(){killFingerprint(doc.body);},600);
},true);

/* ===== 5) الثيم واللغة ===== */
function curTheme(){return html.getAttribute('data-theme')==='light'?'light':'dark';}
function curLang(){return localStorage.getItem('apex_lang')||(window.APEX_I18N&&APEX_I18N.current?APEX_I18N.current():'ar')||'ar';}
function langName(c){var L=(window.APEX_I18N&&APEX_I18N.langs)||[];for(var i=0;i<L.length;i++)if(L[i].c===c)return L[i].n;return c;}
function syncLabels(){
  var vt=doc.getElementById('valTheme');if(vt)vt.textContent=curTheme()==='light'?'فاتح':'داكن';
  var vl=doc.getElementById('valLang');if(vl)vl.textContent=langName(curLang());
  var tb=doc.getElementById('apxThemeBtn');if(tb)tb.setAttribute('aria-label',curTheme()==='light'?'الوضع الداكن':'الوضع الفاتح');
}
function setTheme(mode){
  if(window.APEX_I18N&&APEX_I18N.setTheme)APEX_I18N.setTheme(mode);
  else{html.setAttribute('data-theme',mode);try{localStorage.setItem('apex_theme',mode);}catch(_){}}
  syncLabels();
}
function toggleTheme(){setTheme(curTheme()==='light'?'dark':'light');}
function setLang(code){
  try{localStorage.setItem('apex_lang',code);}catch(_){}
  if(window.APEX_I18N&&APEX_I18N.apply)APEX_I18N.apply(code);
  html.setAttribute('lang',code);html.setAttribute('dir',code==='ar'?'rtl':'ltr');
  syncLabels();
}
function closeLang(){var s=doc.getElementById('shLang');if(s)s.classList.remove('show');}
function buildLangList(){
  var list=doc.getElementById('langList');if(!list)return;
  var L=(window.APEX_I18N&&APEX_I18N.langs)||[{c:'ar',n:'العربية',e:'Arabic'},{c:'en',n:'English',e:'English'}];
  list.innerHTML='';
  L.forEach(function(x){
    var row=doc.createElement('div');row.className='row';row.setAttribute('data-fix-lang',x.c);
    var tx=doc.createElement('div');tx.className='tx2';tx.textContent=x.n+(x.e&&x.e!==x.n?' · '+x.e:'');
    var val=doc.createElement('span');val.className='val';val.textContent=x.c===curLang()?'✓':'';
    row.appendChild(tx);row.appendChild(val);
    row.addEventListener('click',function(){setLang(x.c);buildLangList();closeLang();toast(x.c==='ar'?'تم تغيير اللغة':'Language changed');});
    list.appendChild(row);
  });
}
window.addEventListener('click',function(e){
  var row=e.target&&e.target.closest?e.target.closest('[data-pro-event-click]'):null;
  if(row){
    var id=row.getAttribute('data-pro-event-click');
    if(id==='p3-52'){e.preventDefault();e.stopPropagation();toggleTheme();return;}
    if(id==='p3-48'){e.preventDefault();e.stopPropagation();buildLangList();var s=doc.getElementById('shLang');if(s)s.classList.add('show');return;}
    if(id==='p3-76'){e.preventDefault();e.stopPropagation();closeLang();return;}
  }
  var lr=e.target&&e.target.closest?e.target.closest('[data-fix-lang]'):null;
  if(lr){e.preventDefault();e.stopPropagation();setLang(lr.getAttribute('data-fix-lang'));buildLangList();closeLang();return;}
},true);
doc.addEventListener('input',function(e){
  var s=e.target;if(!s||s.id!=='langSearch')return;
  var q=(s.value||'').toLowerCase(),list=doc.getElementById('langList');if(!list)return;
  Array.prototype.forEach.call(list.children,function(r){r.style.display=!q||r.textContent.toLowerCase().indexOf(q)>=0?'':'none';});
},true);

/* ===== 6) زر عائم للثيم واللغة في الصفحات اللي ما فيها إعدادات ===== */
function floating(){
  if(doc.getElementById('shLang'))return; /* index.html فيه إعدادات الثيم واللغة */
  var st=doc.createElement('style');
  st.textContent='.apx-ctl{position:fixed;left:10px;bottom:calc(80px + env(safe-area-inset-bottom) + var(--apx-bn,0px));z-index:200;display:flex;gap:8px}'
   +'.apx-ctl button{width:40px;height:40px;border-radius:50%;display:grid;place-items:center;background:var(--panel2,#1c232c);border:1px solid var(--border,#252d38);color:var(--txt,#eef2f6);font-family:inherit;font-weight:900;font-size:11px;cursor:pointer;box-shadow:0 6px 18px rgba(0,0,0,.25)}'
   +'.apx-ctl svg{width:19px;height:19px;fill:none;stroke:currentColor;stroke-width:1.9;stroke-linecap:round;stroke-linejoin:round}'
   +'.apx-langpop{position:fixed;left:10px;bottom:calc(128px + env(safe-area-inset-bottom) + var(--apx-bn,0px));z-index:201;background:var(--panel,#141920);border:1px solid var(--border,#252d38);border-radius:14px;padding:6px;display:none;min-width:170px;box-shadow:0 14px 34px rgba(0,0,0,.4)}'
   +'.apx-langpop.show{display:block}'
   +'.apx-langpop button{display:flex;justify-content:space-between;width:100%;gap:12px;background:none;border:0;color:var(--txt,#eef2f6);font-family:inherit;font-size:12.5px;font-weight:800;padding:10px 12px;border-radius:10px;cursor:pointer}'
   +'.apx-langpop button.on{background:var(--panel2,#1c232c);color:var(--gold2,#e0a615)}'
   +'#apxFixToast{position:fixed;left:50%;bottom:96px;transform:translate(-50%,14px);background:#0d1421;color:#fff;border:1px solid var(--border,#252d38);padding:10px 16px;border-radius:14px;font-size:12.5px;font-weight:800;z-index:400;opacity:0;pointer-events:none;transition:.2s}'
   +'#apxFixToast.show{opacity:1;transform:translate(-50%,0)}'
   +'html[data-theme=light] #apxFixToast{background:#0d1421;color:#fff}';
  doc.head.appendChild(st);
  var wrap=doc.createElement('div');wrap.className='apx-ctl';
  var tb=doc.createElement('button');tb.type='button';tb.id='apxThemeBtn';tb.setAttribute('aria-label','تبديل الثيم');
  var SUN='<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
  var MOON='<svg viewBox="0 0 24 24"><path d="M21 12.8A8.5 8.5 0 1 1 11.2 3a6.6 6.6 0 0 0 9.8 9.8z"/></svg>';
  function paintBtn(){tb.innerHTML=curTheme()==='light'?MOON:SUN;}
  tb.addEventListener('click',function(){toggleTheme();paintBtn();});
  var lb=doc.createElement('button');lb.type='button';lb.setAttribute('aria-label','اللغة');lb.textContent=curLang().toUpperCase();
  var pop=doc.createElement('div');pop.className='apx-langpop';pop.id='apxLangPop';
  function fillPop(){
    pop.innerHTML='';
    ((window.APEX_I18N&&APEX_I18N.langs)||[{c:'ar',n:'العربية'},{c:'en',n:'English'}]).forEach(function(x){
      var b=doc.createElement('button');b.type='button';b.textContent=x.n;if(x.c===curLang())b.className='on';
      b.addEventListener('click',function(){setLang(x.c);lb.textContent=x.c.toUpperCase();pop.classList.remove('show');});
      pop.appendChild(b);
    });
  }
  lb.addEventListener('click',function(){fillPop();pop.classList.toggle('show');});
  wrap.appendChild(tb);wrap.appendChild(lb);doc.body.appendChild(wrap);doc.body.appendChild(pop);
  paintBtn();syncLabels();
  new MutationObserver(paintBtn).observe(html,{attributes:true,attributeFilter:['data-theme']});
}

/* ===== تشغيل + مراقبة ===== */
ready(function(){
  cleanAll();killFingerprint(doc.body);syncLabels();floating();
  var mo=new MutationObserver(function(muts){
    var needClean=false,needKill=false;
    for(var i=0;i<muts.length;i++){
      var t=muts[i].target;
      if(t&&t.nodeType===1&&(t.closest&&(t.closest('.mcat')||t.closest('.market-sort')||t.closest('.mcats'))))needClean=true;
      needKill=true;
    }
    if(needClean)cleanAll();
    if(needKill)killFingerprint(doc.body);
  });
  mo.observe(doc.body,{childList:true,subtree:true,characterData:true});
  new MutationObserver(function(){
    var s=doc.getElementById('shLang');
    if(s&&s.classList.contains('show')&&!doc.getElementById('langList').children.length)buildLangList();
  }).observe(doc.body,{subtree:true,attributes:true,attributeFilter:['class']});
  window.addEventListener('storage',function(e){
    if(e.key==='apex_theme'){html.setAttribute('data-theme',localStorage.getItem('apex_theme')||'dark');syncLabels();}
    if(e.key==='apex_lang'){var l=localStorage.getItem('apex_lang')||'ar';if(window.APEX_I18N&&APEX_I18N.apply)APEX_I18N.apply(l);syncLabels();}
  });
});

/* ===== 7) شارة الإشعارات بالصفحة الرئيسية: إشعارات الإدارة فقط (بدون أوامر شراء/بيع) ===== */
function bellAdminOnly(){
  var badge=doc.getElementById('bellBadge');if(!badge)return;
  var adminCount=null;
  function paint(){
    if(adminCount==null)return;
    if(adminCount>0){
      var txt=adminCount>99?'99+':String(adminCount);
      if(badge.textContent!==txt)badge.textContent=txt;
      if(badge.style.display!=='flex')badge.style.display='flex';
    }else{
      if(badge.textContent!=='0')badge.textContent='0';
      if(badge.style.display!=='none')badge.style.display='none';
    }
  }
  function readTok(){try{var x=JSON.parse(localStorage.getItem('skygo_session')||'{}')||{};return x.token||localStorage.getItem('apex_token')||'';}catch(_){return '';}}
  function refresh(){
    var tk=readTok();if(!tk)return;
    fetch('/api/notifications',{headers:{Accept:'application/json',Authorization:'Bearer '+tk},cache:'no-store'})
     .then(function(r){return r.ok?r.json():null;})
     .then(function(d){if(!d||d.ok===false)return;
       var list=d.notifications||[];
       adminCount=list.filter(function(n){return !n.read&&!n.isRead&&String(n.kind||'')==='admin';}).length;
       paint();})
     .catch(function(){});
  }
  refresh();setInterval(function(){if(!doc.hidden)refresh();},30000);
  doc.addEventListener('visibilitychange',function(){if(!doc.hidden)refresh();});
  new MutationObserver(paint).observe(badge,{childList:true,characterData:true,subtree:true,attributes:true,attributeFilter:['style','class']});
}
ready(bellAdminOnly);
})();
