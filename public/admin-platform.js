/* Apex Admin — إيقاف المنصة + حسابات قاعدة البيانات (حساب أساسي + احتياطي)
   مستقل تماماً: ما يعتمد على أي متغيّر داخلي من admin-core. */
(function(){
  'use strict';
  function el(id){return document.getElementById(id);}
  function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];});}
  function tok(){try{return localStorage.getItem('apex_admin_token')||'';}catch(e){return '';}}
  function fmtTime(t){if(!t)return '—';try{var d=new Date(Number(t));return d.toLocaleDateString('en-GB')+' '+d.toLocaleTimeString('en-GB',{hour12:false});}catch(e){return String(t);}}
  function toastSafe(m){try{var t=el('toast');if(t){t.textContent=m;t.className='toast show';setTimeout(function(){t.className='toast';},2200);}}catch(e){}}
  async function api(path,opts){
    opts=opts||{};
    var headers=Object.assign({'Content-Type':'application/json','Authorization':'Bearer '+tok()},opts.headers||{});
    var r=await fetch(path,{method:opts.method||'GET',headers:headers,body:opts.body,cache:'no-store'});
    var d=await r.json().catch(function(){return {};});
    if(!r.ok)throw new Error(d&&d.error||('http_'+r.status));
    return d;
  }
  function navTo(pg){
    var list=document.querySelectorAll('.navi');
    for(var i=0;i<list.length;i++)list[i].classList.toggle('on',list[i].dataset.pg===pg);
    var pages=document.querySelectorAll('.page');
    for(var j=0;j<pages.length;j++)pages[j].classList.remove('on');
    var pgEl=el('pg-'+pg);if(pgEl)pgEl.classList.add('on');
    var s=el('sideNav'),sc=el('navScrim');
    if(s)s.classList.remove('open');if(sc)sc.classList.remove('on');
    try{window.scrollTo(0,0);}catch(e){}
  }

  var state={frozen:false,reason:'',since:0,updatedAt:0,db:null};
  var copyPoll=null;

  function renderState(){
    var on=!!state.frozen;
    var tag=el('plState');
    if(tag){tag.textContent=on?'المنصة متوقّفة':'المنصة شغّالة';tag.style.background=on?'#b02a2a':'#1f7a45';tag.style.color='#fff';}
    var info=el('plInfo');
    if(info){
      if(on){
        info.innerHTML='متوقّفة منذ <b>'+esc(fmtTime(state.since))+'</b> — '+(state.reason?('السبب الظاهر للمستخدمين: <b>'+esc(state.reason)+'</b>'):'<b>إيقاف صامت</b> (بلا رسالة للمستخدمين)');
      }else{
        info.innerHTML='كل شي شغّال. آخر تحديث: <b>'+esc(fmtTime(state.updatedAt))+'</b>';
      }
    }
    var r=el('plReason');
    if(r&&document.activeElement!==r)r.value=on?(state.reason||''):'';
    var bf=el('plFreeze'),bu=el('plUnfreeze');
    if(bf)bf.style.opacity=on?'0.55':'1';
    if(bu)bu.style.opacity=on?'1':'0.55';
  }

  function renderDb(db){
    var box=el('plDbBox');if(!box||!db)return;
    var accs=db.accounts||[];
    var h='<div class="psub" style="margin:0 0 10px">الحساب الفعّال: <b>'+esc((accs[db.active]||{}).name||'—')+'</b>';
    if(accs.length<2)h+=' — <span style="color:#e0a615">ما في حساب احتياطي مضبوط. أضف متغيّرات البيئة DB2_HOST و DB2_PORT و DB2_USER و DB2_PASSWORD و DB2_NAME على Render.</span>';
    h+='</div>';
    accs.forEach(function(a){
      h+='<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;padding:10px 0;border-top:1px solid var(--border)">'
        +'<b>'+esc(a.name)+'</b>'
        +'<span style="direction:ltr;font-size:12px;opacity:.8">'+esc(a.host)+' / '+esc(a.database||'')+'</span>'
        +(a.active?'<span class="tag" style="background:#1f7a45;color:#fff">فعّال</span>':'')
        +'<span style="flex:1"></span>'
        +(a.active?'':'<button class="btn ghost sm" type="button" data-pl-db="switch" data-idx="'+a.idx+'">تبديل لهذا الحساب</button>'
          +'<button class="btn sm" type="button" data-pl-db="copy" data-idx="'+a.idx+'">نسخ بيانات الحساب الفعّال إليه</button>')
        +'</div>';
    });
    if(db.lastError)h+='<div class="psub" style="margin-top:8px;color:#e0a615">آخر خطأ اتصال: '+esc(db.lastError.code||'')+' — '+esc(db.lastError.message||'')+' ('+esc(fmtTime(db.lastError.at))+')</div>';
    h+='<div id="plCopyBox" class="psub" style="margin-top:8px"></div>';
    box.innerHTML=h;
  }

  async function loadPlatform(){
    try{
      var r=await api('/api/admin/platform-freeze');
      state=Object.assign(state,r);
      renderState();renderDb(r.db||state.db);
    }catch(e){toastSafe('تعذّر تحميل حالة المنصة');}
  }

  async function saveFreeze(frozen){
    var reason=(el('plReason')&&el('plReason').value||'').trim().slice(0,500);
    var msg=frozen?(reason?('إيقاف المنصة الآن؟\nالسبب الظاهر للمستخدمين: '+reason):'إيقاف المنصة الآن (بلا رسالة للمستخدمين)؟'):'تشغيل المنصة ورفع الإيقاف؟';
    if(!window.confirm(msg))return;
    try{
      var r=await api('/api/admin/platform-freeze',{method:'POST',body:JSON.stringify({frozen:!!frozen,reason:reason})});
      state=Object.assign(state,r);
      renderState();renderDb(r.db||state.db);
      toastSafe(frozen?'تم إيقاف المنصة':'تم تشغيل المنصة');
    }catch(e){toastSafe('تعذّر تنفيذ الإجراء');}
  }

  async function switchDb(idx){
    if(!window.confirm('تبديل حساب قاعدة البيانات؟ تأكد أن بيانات الحساب الجديد منسوخة أولاً.'))return;
    try{await api('/api/admin/db/switch',{method:'POST',body:JSON.stringify({idx:Number(idx)})});toastSafe('تم التبديل');loadPlatform();}
    catch(e){toastSafe('تعذّر التبديل — الحساب غير متاح');}
  }

  async function copyDb(to){
    if(!window.confirm('نسخ كل جداول قاعدة البيانات من الحساب الفعّال إلى هذا الحساب؟ (يستبدل بيانات الحساب الهدف)'))return;
    try{
      await api('/api/admin/db/copy',{method:'POST',body:JSON.stringify({from:state.db?state.db.active:0,to:Number(to)})});
      toastSafe('بدأ النسخ…');
      if(copyPoll)clearInterval(copyPoll);
      copyPoll=setInterval(async function(){
        try{
          var s=await api('/api/admin/db/copy/status');
          var box=el('plCopyBox');
          if(box)box.textContent=s.running?('جارٍ النسخ: '+s.done+'/'+s.total+' جدول — '+s.table+' ('+s.rows+' صف)'):(s.ok?('تم النسخ بنجاح: '+s.total+' جدول / '+s.rows+' صف'):('فشل النسخ: '+(s.error||'')));
          if(!s.running){clearInterval(copyPoll);copyPoll=null;toastSafe(s.ok?'تم النسخ بنجاح':'فشل النسخ');}
        }catch(e){}
      },1500);
    }catch(e){toastSafe('تعذّر بدء النسخ');}
  }

  async function exportDb(){
    try{
      var res=await fetch('/api/admin/db/export',{headers:{'Authorization':'Bearer '+tok()},cache:'no-store'});
      if(!res.ok)throw 0;
      var blob=await res.blob();
      var a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='apex-db-'+Date.now()+'.json';
      document.body.appendChild(a);a.click();setTimeout(function(){URL.revokeObjectURL(a.href);a.remove();},1500);
      toastSafe('تم تنزيل نسخة قاعدة البيانات');
    }catch(e){toastSafe('تعذّر تنزيل النسخة');}
  }

  function bind(){
    var navItem=el('platformNav');
    if(navItem&&!navItem.__plBound){
      navItem.__plBound=true;
      navItem.addEventListener('click',function(){ navTo('platform'); loadPlatform(); });
      navItem.addEventListener('keydown',function(e){ if(e.key==='Enter'||e.key===' '){e.preventDefault();navTo('platform');loadPlatform();} });
    }
    var bf=el('plFreeze');if(bf&&!bf.__plBound){bf.__plBound=true;bf.addEventListener('click',function(){saveFreeze(true);});}
    var bu=el('plUnfreeze');if(bu&&!bu.__plBound){bu.__plBound=true;bu.addEventListener('click',function(){saveFreeze(false);});}
    var br=el('plRefresh');if(br&&!br.__plBound){br.__plBound=true;br.addEventListener('click',loadPlatform);}
    var be=el('plExport');if(be&&!be.__plBound){be.__plBound=true;be.addEventListener('click',exportDb);}
    var box=el('plDbBox');
    if(box&&!box.__plBound){
      box.__plBound=true;
      box.addEventListener('click',function(ev){
        var b=ev.target&&ev.target.closest?ev.target.closest('[data-pl-db]'):null;if(!b)return;
        var act=b.getAttribute('data-pl-db'),idx=b.getAttribute('data-idx');
        if(act==='switch')switchDb(idx); else if(act==='copy')copyDb(idx);
      });
    }
  }

  function boot(){ bind(); }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',boot); else boot();
  window.APEX_PLATFORM_ADMIN={load:loadPlatform,refresh:loadPlatform};
})();
