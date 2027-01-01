
/* Read-only operations UI. Financial values come from authenticated server records. */
(function(){'use strict';
const el=(t,text,c)=>{const n=document.createElement(t);if(text!==undefined)n.textContent=String(text);if(c)n.className=c;return n;};
const decimal=v=>{const s=typeof v==='number'&&Number.isFinite(v)?v.toFixed(8):String(v??'0');if(!/^-?\d+(\.\d+)?$/.test(s))return '—';const [a,b='']=s.split('.'),frac=b.replace(/0+$/,'');return a.replace(/\B(?=(\d{3})+(?!\d))/g,',')+(frac?'.'+frac:'');};
function total(values){let sum=0n;for(const v of values){const s=String(v||'0');if(!/^\d+(\.\d{1,10})?$/.test(s))continue;const [a,b='']=s.split('.');sum+=BigInt(a)*100000000n+BigInt(b.padEnd(8,'0').slice(0,8));}return (sum/100000000n)+'.'+(sum%100000000n).toString().padStart(8,'0');}
const date=v=>{const n=Number(v);return Number.isFinite(n)&&n>0?new Date(n).toLocaleString('ar',{year:'numeric',month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'}):'—';};
const kind=v=>v==='convert'?'تحويل عملات':'سحب';
const status=r=>r.status==='prepared'?'بانتظار التأكيد':r.result?.status==='pending_external'?'قيد المعالجة':r.status==='committed'?'مكتمل':'غير مؤكد';
function pair(parent,label,value){const n=el('div',undefined,'woh-pair');n.append(el('span',label),el('b',value));parent.append(n);}
function create(container,{admin=false,api,currency='',onResume=null}={}){
 container.replaceChildren();container.classList.add('woh-view');const header=el('div',undefined,'woh-title'),title=el('h2',admin?'رسوم السحوبات والتحويلات':'سجل السحوبات والتحويلات'),reload=el('button','تحديث','woh-button');reload.type='button';header.append(title,reload);container.append(header,el('p',admin?'رسوم محصّلة من العمليات المسجّلة؛ كل عملة تُعرض مستقلة، بدون جمع عملات مختلفة.':'تفاصيل العمليات المسجّلة على حسابك، والمبالغ والرسوم وحالة التنفيذ.','woh-note'));
 const controls=el('form',undefined,'woh-filters');function field(label,input){const box=el('label');box.append(el('span',label),input);controls.append(box);return input;}
 const type=field('نوع العملية',el('select'));for(const [v,label] of [['','الكل'],['convert','تحويل عملات'],['withdraw','سحب']]){const o=el('option',label);o.value=v;type.append(o);}const coin=field(admin?'عملة الرسوم':'العملة',el('input'));coin.value=currency;coin.placeholder='مثلاً USDT';coin.maxLength=12;coin.dir='ltr';const from=field('من تاريخ (UTC)',el('input'));from.type='date';const to=field('إلى تاريخ (UTC)',el('input'));to.type='date';let uid;if(admin){uid=field('UID المستخدم',el('input'));uid.inputMode='numeric';uid.placeholder='كل المستخدمين';}
 const apply=el('button','عرض النتائج','woh-button');apply.type='submit';controls.append(apply);container.append(controls);
 const notice=el('p','','woh-notice');notice.setAttribute('role','status');notice.setAttribute('aria-live','polite');container.append(notice);
 const metrics=el('div',undefined,'woh-metrics');if(admin)container.append(metrics);
 const list=el('div',undefined,'woh-list');container.append(list);const pagination=el('div',undefined,'woh-pagination'),prev=el('button','السابق','woh-button secondary'),next=el('button','التالي','woh-button secondary'),info=el('span');prev.type=next.type='button';pagination.append(prev,info,next);container.append(pagination);
 let offset=0,limit=25,busy=false,loaded=false,generation=0,active=null;
 function filters(){const c=coin.value.trim().toUpperCase();if(c&&!/^[A-Z0-9]{2,12}$/.test(c))throw Error('أدخل رمز عملة صحيحاً.');if(uid&&uid.value.trim()&&!/^\d{1,20}$/.test(uid.value.trim()))throw Error('أدخل UID صحيحاً.');if(from.value&&to.value&&from.value>to.value)throw Error('تاريخ البداية يجب أن يسبق النهاية.');const p=new URLSearchParams();if(type.value)p.set('type',type.value);if(c)p.set('currency',c);if(from.value)p.set('from',from.value);if(to.value)p.set('to',to.value);if(uid?.value.trim())p.set('userId',uid.value.trim());return p;}
 function setBusy(v){busy=v;[...controls.elements,reload,prev,next].forEach(n=>n.disabled=v);}
 function renderMetrics(d){metrics.replaceChildren();const count=el('div',undefined,'woh-stat');count.append(el('span','عدد العمليات في النتائج'),el('b',String(d.total)),el('small','الرسوم: تحويل عملات 0.5% · سحب 2%'));metrics.append(count);
  const groups=new Map();for(const r of d.summary||[]){if(!groups.has(r.currency))groups.set(r.currency,[]);groups.get(r.currency).push(r);}for(const [currency,rows] of groups){const card=el('div',undefined,'woh-stat');card.append(el('span','الرسوم المحصّلة في النتائج'),el('b',decimal(total(rows.map(r=>r.amount)))+' '+currency));for(const r of rows)card.append(el('small',kind(r.kind)+': '+decimal(r.amount)+' '+currency+' · '+r.operations+' عملية'));metrics.append(card);}
  if(!groups.size){const card=el('div',undefined,'woh-stat');card.append(el('span','الرسوم في النتائج'),el('b','لا توجد رسوم محصّلة'));metrics.append(card);}
  const all=el('div',undefined,'woh-alltime');all.append(el('b','إجمالي الرسوم المسجّلة منذ تفعيل النظام (بدون فلاتر)'));for(const r of d.fees||[])pair(all,r.currency,decimal(r.amount)+' '+r.currency);if(!d.fees?.length)all.append(el('p','لا توجد رسوم محصّلة بعد'));metrics.append(all);
  if(d.trading){const t=el('div',undefined,'woh-stat');t.append(el('span','عمولات التداول المحصّلة (سبوت/أسهم)'),el('b',d.trading.totals?.length?d.trading.totals.map(x=>decimal(x.amount)+' '+x.currency).join(' + '):'لا توجد عمولات تداول'),el('small','من صفحة «عمولات المنصة» · عدد الصفقات: '+Number(d.trading.count||0)));metrics.append(t);}
 }
 function renderRows(d){list.replaceChildren();if(!d.operations?.length){list.append(el('p','لا توجد عمليات مطابقة للفلاتر.','woh-empty'));return;}
  for(const r of d.operations){const o=r.operation||{},result=r.result,details=el('details',undefined,'woh-operation'),summary=el('summary'),name=el('div',undefined,'woh-name'),amount=el('div',undefined,'woh-amount');name.append(el('b',kind(r.kind)),el('span',date(r.createdAt)));amount.append(el('b',decimal(o.amount)+' '+(o.currency||'')),el('span',status(r),'woh-state '+(result?.status==='pending_external'||r.status==='prepared'?'pending':'complete')));summary.append(name,amount);details.append(summary);const body=el('div',undefined,'woh-details');if(admin)pair(body,'UID',r.userId);pair(body,'رقم العملية',r.requestKey);pair(body,'المبلغ الإجمالي',decimal(o.amount)+' '+(o.currency||''));pair(body,'الرسوم المحصّلة',result?decimal(result.fee)+' '+(result.feeCurrency||o.currency):'لم تُحصَّل رسوم');pair(body,'بعد الرسوم',result?decimal(result.netAmount)+' '+o.currency:'—');if(r.kind==='convert'){pair(body,'من / إلى',o.currency+' / '+o.to);pair(body,'المبلغ المستلم',result?decimal(result.receive)+' '+o.to:'—');}else{pair(body,'المبلغ للمستلم',result?decimal(result.netAmount)+' '+o.currency:'—');pair(body,'الشبكة',o.network==='internal'?'حساب Apex':o.network||'—');pair(body,'عنوان المستلم',o.address||'—');if(o.memo)pair(body,'Memo',o.memo);if(result?.status==='pending_external')body.append(el('p','طلب مسجّل قيد المعالجة؛ لا يوجد تأكيد إرسال على الشبكة ضمن هذا السجل.','woh-note'));}pair(body,'الحالة',status(r));pair(body,'آخر تحديث',date(r.updatedAt||r.createdAt));if(!admin&&onResume&&r.status==='prepared'&&r.kind==='withdraw'){const resume=el('button','متابعة تأكيد السحب','woh-button');resume.type='button';resume.addEventListener('click',()=>onResume(o));body.append(resume);}details.append(body);list.append(details);}
 }
 async function load({reset=false}={}){if(busy)return;const g=++generation;try{if(reset||!active){active=filters();if(reset)offset=0;}const p=new URLSearchParams(active);p.set('limit',limit);p.set('offset',offset);setBusy(true);notice.textContent='جارٍ تحميل السجل…';const d=await api((admin?'/api/admin/wallet-fee-report':'/api/wallet/transaction-history')+'?'+p.toString());if(g!==generation)return;if(d.ok!==true||!Array.isArray(d.operations))throw Error('تعذّر تحميل سجل العمليات.');loaded=true;if(admin)renderMetrics(d);renderRows(d);const end=Math.min(offset+d.operations.length,Number(d.total));info.textContent=d.total?`${offset+1}–${end} من ${d.total}`:'0 عمليات';notice.textContent='';setBusy(false);prev.disabled=offset===0;next.disabled=end>=Number(d.total);}catch(e){loaded=false;metrics.replaceChildren();list.replaceChildren();info.textContent='—';notice.textContent=e.message==='unauthorized'?'انتهت الجلسة. سجّل الدخول مجدداً.':(e.message?.startsWith('أدخل')||e.message?.startsWith('تاريخ')?e.message:'تعذّر تحميل السجل. تحقق من الاتصال وحاول مجدداً.');notice.classList.add('error');setBusy(false);prev.disabled=next.disabled=true;}finally{busy=false;}}
 controls.addEventListener('submit',e=>{e.preventDefault();notice.classList.remove('error');load({reset:true});});reload.addEventListener('click',()=>{notice.classList.remove('error');load({reset:true});});prev.addEventListener('click',()=>{offset=Math.max(0,offset-limit);load();});next.addEventListener('click',()=>{offset+=limit;load();});return {load,refresh:()=>loaded?load():load({reset:true})};
}
window.WalletOperationView={create,decimal};
})();


;

const $=id=>document.getElementById(id);
let TOKEN=localStorage.getItem('apex_admin_token')||'';
let USERS=[],FILTER='',CHATS=[],CURCHAT=null,POLL=null;
function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
/* literal JS آمن داخل خاصية HTML: JSON + HTML-escape، فما ينكسر الخيط ولا ينفّذ كود */
function jsq(v){return JSON.stringify(String(v==null?'':v)).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function toast(m){const t=$('toast');t.textContent=m;t.className='toast show';setTimeout(()=>t.className='toast',2200);}
function fmtNum(n){n=+n||0;if(n>=1e6)return (n/1e6).toFixed(n>=1e7?0:1).replace(/\.0$/,'')+'M';if(n>=1e3)return (n/1e3).toFixed(n>=1e4?0:1).replace(/\.0$/,'')+'K';return ''+n;}
function fmtTime(ms){const d=new Date(ms);return d.toLocaleString('ar',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'});}
const DOC_LABELS={national_id:'بطاقة هوية وطنية',passport:'جواز سفر',driver_license:'رخصة قيادة'};
function docLabel(t){return DOC_LABELS[t]||t||'—';}
// Renders a table cell: doc type + a "view" button (only if an image exists).
function idCell(u){
  var lbl='<span class="doctype">'+esc(docLabel(u.idDocType))+'</span>';
  if(u.hasIdDoc)return '<td>'+lbl+'<button class="idbtn" data-admin-click="viewId(\''+u.id+'\')">عرض الصورة</button></td>';
  return '<td><span class="doctype">لا توجد وثيقة</span></td>';
}
async function viewId(id){
  try{const d=await api('/api/admin/users/'+encodeURIComponent(id)+'/id-doc');
    $('idModalType').textContent=docLabel(d.type);
    $('idModalImg').src=d.image;
    $('idModal').classList.add('on');
  }catch(e){toast('تعذّر جلب الوثيقة');}
}
function closeIdModal(){$('idModal').classList.remove('on');$('idModalImg').src='';}

var NOTIFY_ID='';
function openNotify(id,name){NOTIFY_ID=id;$('notifyUser').textContent=name||'';$('nTitle').value='';$('nBody').value='';$('cAmt').value='';$('cCur').value='USDT';$('notifyModal').classList.add('on');}
function closeNotify(){$('notifyModal').classList.remove('on');NOTIFY_ID='';}

/* ===== أرصدة وعملات المستخدم (إدارة يدوية) ===== */
var BAL_ID='',BAL_NAME='';
async function openBal(id,name){
  BAL_ID=id;BAL_NAME=name||'';
  $('balUser').textContent=BAL_NAME;
  $('balList').innerHTML='<div class="empty">جارٍ التحميل...</div>';
  $('bAmt').value='';$('bCur').value='USDT';
  $('balModal').classList.add('on');
  await renderBal();
}
function closeBal(){$('balModal').classList.remove('on');BAL_ID='';}
async function renderBal(){
  if(!BAL_ID)return;
  try{
    var d=await api('/api/admin/users/'+BAL_ID+'/balances');
    var spot=d.spot||d.balances||{};
    var fut=d.futures||{};
    var ov=d.overview||{};
    $('balUser').textContent=(d.name||BAL_NAME)+(d.email?(' · '+d.email):'');
    var keys=Object.keys(ov).filter(function(k){return Number(ov[k])>0;}).sort();
    if(!keys.length){$('balList').innerHTML='<div class="empty">لا يملك هذا المستخدم أي عملات بعد (فوري + عقود).</div>';return;}
    var fmt=function(n){return Number(n||0).toLocaleString('en-US',{maximumFractionDigits:8});};
    $('balList').innerHTML='<div class="mt" style="margin:0 0 8px">النظرة العامة = الرصيد الفوري + رصيد العقود</div>'+
      '<table><thead><tr><th>العملة</th><th>فوري</th><th>عقود</th><th>الإجمالي</th><th></th></tr></thead><tbody>'+
      keys.map(function(k){
        return '<tr>'+
          '<td style="font-weight:800;direction:ltr">'+esc(k)+'</td>'+
          '<td style="direction:ltr;text-align:right;color:var(--muted)">'+fmt(spot[k])+'</td>'+
          '<td style="direction:ltr;text-align:right;color:var(--muted)">'+fmt(fut[k])+'</td>'+
          '<td style="direction:ltr;text-align:right;font-weight:800">'+fmt(ov[k])+'</td>'+
          '<td style="text-align:left"><button class="btn ghost sm" data-admin-click="pickCoin('+jsq(k)+')">تعديل</button></td>'+
        '</tr>';
      }).join('')+'</tbody></table>';
  }catch(e){$('balList').innerHTML='<div class="empty">تعذّر تحميل الأرصدة</div>';}
}
function pickCoin(c){$('bCur').value=c;var e=$('bAmt');if(e)e.focus();}
async function adjustBal(mode){
  if(!BAL_ID)return;
  var cur=($('bCur').value||'').trim().toUpperCase();
  var amt=parseFloat($('bAmt').value);
  if(!/^[A-Z0-9]{2,12}$/.test(cur)){toast('رمز عملة غير صالح');return;}
  if(!isFinite(amt)){toast('أدخل كمية صحيحة');return;}
  try{
    var r=await api('/api/admin/users/'+BAL_ID+'/balance',{method:'POST',body:JSON.stringify({currency:cur,amount:Math.abs(amt),mode:mode})});
    toast('تم تحديث '+cur+' → '+Number(r.newBalance).toLocaleString('en-US',{maximumFractionDigits:8}));
    $('bAmt').value='';
    await renderBal();
    if($('pg-liquidity').classList.contains('on')){loadLiquidity();loadAudit();}
    if($('pg-finance').classList.contains('on'))loadFinance();
    if($('pg-logs').classList.contains('on'))loadLogs();
  }catch(e){toast('تعذّر تحديث الرصيد');}
}
async function sendNotify(){
    if(!NOTIFY_ID)return;const id=NOTIFY_ID,name=$('notifyUser').textContent,title=$('nTitle').value,body=$('nBody').value;
    closeNotify();window.APEX_ADMIN_NOTIFICATIONS.open(id,name);$('anTitle').value=title;$('anBody').value=body;$('anTitle').dispatchEvent(new Event('input'));$('anBody').dispatchEvent(new Event('input'));
  }
  async function sendCredit(){
  if(!NOTIFY_ID)return;
  var cur=$('cCur').value.trim().toUpperCase(),amt=parseFloat($('cAmt').value);
  if(!(amt>0)){toast('أدخل مبلغًا صحيحًا');return;}
  try{await api('/api/admin/users/'+NOTIFY_ID+'/credit',{method:'POST',body:JSON.stringify({currency:cur,amount:amt})});toast('تم شحن الرصيد');$('cAmt').value='';loadLiquidity();if($('pg-finance').classList.contains('on'))loadFinance();if($('pg-logs').classList.contains('on'))loadLogs();}catch(e){toast('تعذّر شحن الرصيد');}
}

async function api(path,opts){
  opts=opts||{};opts.headers=Object.assign({'Content-Type':'application/json','Authorization':'Bearer '+TOKEN},opts.headers||{});
  const controller=new AbortController(),external=opts.signal;
  const relay=()=>controller.abort();if(external?.aborted)relay();else external?.addEventListener('abort',relay,{once:true});
  const timeout=setTimeout(relay,25000);
  try{const r=await fetch(path,{...opts,signal:controller.signal,cache:opts.cache||'no-store'});
    if(r.status===401){adminLogout();throw new Error('unauthorized');}
    const d=await r.json().catch(()=>({}));
    if(!r.ok)throw new Error(d.error||'error');return d;
  }finally{clearTimeout(timeout);external?.removeEventListener('abort',relay);}
}
/* ---- استعادة حساب ---- */
var RC_EMAIL_RE=/^[^\s@]+@[^\s@]+\.[^\s@]+$/;
function rcReset(){var f=$('rcFound');if(f){f.style.display='none';f.innerHTML='';}['rcOld','rcNew','rcPass'].forEach(function(id){if($(id))$(id).value='';});if($('rcForce2fa'))$('rcForce2fa').checked=false;}
function rcErr(e){
  if(e==='bad_email'||e==='bad_old_email')return 'البريد القديم غير صالح.';
  if(e==='bad_new_email')return 'البريد الجديد غير صالح.';
  if(e==='not_found')return 'لا يوجد حساب بالبريد القديم.';
  if(e==='email_exists')return 'البريد الجديد مستخدم من حساب آخر.';
  if(e==='weak_password')return 'كلمة المرور قصيرة جداً (6 أحرف على الأقل).';
  if(e==='nothing_to_change')return 'لا يوجد ما يُغيّر: أدخل بريداً جديداً أو كلمة مرور.';
  return 'تعذّرت العملية.';
}
async function rcLookup(){
  var email=($('rcOld').value||'').trim().toLowerCase();
  var f=$('rcFound');
  if(!RC_EMAIL_RE.test(email)){toast('أدخل بريداً صالحاً');return;}
  try{
    var d=await api('/api/admin/account-lookup?email='+encodeURIComponent(email));
    var u=d.user||{};
    var stMap={approved:'موافَق',pending:'قيد المراجعة',rejected:'مرفوض',banned:'محظور'};
    f.innerHTML='<b>✓ تم العثور على الحساب</b><br>الاسم: '+esc(u.name||'—')+'<br>البريد الحالي: <span style="direction:ltr;display:inline-block">'+esc(u.email||'')+'</span><br>الحالة: '+esc(stMap[u.status]||u.status||'—')+'<br>المعرّف: '+esc(u.id||'');
    f.style.display='block';
  }catch(e){
    f.innerHTML='<b style="color:var(--red,#f6465d)">✗ '+rcErr(e.message)+'</b>';
    f.style.display='block';
  }
}
async function rcRecover(){
  var oldEmail=($('rcOld').value||'').trim().toLowerCase();
  var newEmail=($('rcNew').value||'').trim().toLowerCase();
  var newPassword=$('rcPass').value||'';
  var force2fa=!!($('rcForce2fa')&&$('rcForce2fa').checked);
  if(!RC_EMAIL_RE.test(oldEmail)){toast('أدخل البريد القديم الصحيح');return;}
  if(newEmail&&!RC_EMAIL_RE.test(newEmail)){toast('البريد الجديد غير صالح');return;}
  if(newPassword&&newPassword.length<6){toast('كلمة المرور 6 أحرف على الأقل');return;}
  if(!newPassword&&(!newEmail||newEmail===oldEmail)&&!force2fa){toast('أدخل بريداً جديداً أو كلمة مرور جديدة أو فعّل 2FA');return;}
  if(!confirm('تأكيد استعادة الحساب '+oldEmail+(newEmail&&newEmail!==oldEmail?(' ← '+newEmail):'')+(newPassword?' + كلمة مرور جديدة':'')+(force2fa?' + تفعيل 2FA':'')+'؟'))return;
  try{
    var d=await api('/api/admin/recover-account',{method:'POST',body:JSON.stringify({oldEmail:oldEmail,newEmail:newEmail,newPassword:newPassword,force2fa:force2fa})});
    toast('✓ تمت استعادة الحساب → '+(d.newEmail||oldEmail));
    var f=$('rcFound');
    f.innerHTML='<b style="color:var(--green,#0ecb81)">✓ تمت الاستعادة بنجاح</b><br>البريد الجديد: <span style="direction:ltr;display:inline-block">'+esc(d.newEmail||oldEmail)+'</span>'+(d.passwordReset?'<br>تم تعيين كلمة مرور جديدة.':'')+(d.force2fa?'<br>🔐 تم تفعيل التحقّق بخطوتين.':'');
    f.style.display='block';
    $('rcNew').value='';$('rcPass').value='';$('rcOld').value=(d.newEmail||oldEmail);
    if($('rcForce2fa'))$('rcForce2fa').checked=false;
    loadRecoveryAudit();
    if($('pg-logs').classList.contains('on'))loadLogs();
  }catch(e){toast(rcErr(e.message));}
}
function rcAuditAction(e){
  var parts=[];
  if(e.emailChanged)parts.push('تغيير البريد');
  if(e.passwordReset)parts.push('كلمة مرور');
  if(e.force2fa)parts.push('🔐 2FA');
  return parts.length?parts.join(' · '):'—';
}
async function loadRecoveryAudit(){
  var wrap=$('rcAuditWrap');if(!wrap)return;
  try{
    var d=await api('/api/admin/recovery-audit?limit=100');
    var list=(d&&d.entries)||[];
    if(!list.length){wrap.innerHTML='<div class="psub" style="padding:14px">لا توجد عمليات استعادة بعد.</div>';return;}
    wrap.innerHTML='<table style="font-size:12px"><thead><tr><th>الوقت</th><th>المستخدم</th><th>من</th><th>إلى</th><th>الإجراء</th></tr></thead><tbody>'+
      list.map(function(e){return '<tr><td style="white-space:nowrap">'+esc(fmtTime(e.at))+'</td><td>'+esc(e.userName||e.userId||'—')+'</td><td style="direction:ltr">'+esc(e.oldEmail||'—')+'</td><td style="direction:ltr">'+esc(e.newEmail||'—')+'</td><td>'+rcAuditAction(e)+'</td></tr>';}).join('')+
      '</tbody></table>';
  }catch(e){wrap.innerHTML='<div class="psub" style="padding:14px;color:var(--red,#f6465d)">تعذّر تحميل السجل.</div>';}
}

/* ===== QRMini: مولّد رمز QR محلي (مستند إلى Nayuki qrcodegen — public domain) ===== */
var QRMini=(function(){
'use strict';
var ECC_CW=[
[-1,7,10,15,20,26,18,20,24,30,18,20,24,26,30,22,24,28,30,28,28,28,28,30,30,26,28,30,30,30,30,30,30,30,30,30,30,30,30,30,30],
[-1,10,16,26,18,24,16,18,22,22,26,30,22,22,24,24,28,28,26,26,26,26,28,28,28,28,28,28,28,28,28,28,28,28,28,28,28,28,28,28,28],
[-1,13,22,18,26,18,24,18,22,20,24,28,26,24,20,30,24,28,28,26,30,28,30,30,30,30,28,30,30,30,30,30,30,30,30,30,30,30,30,30,30],
[-1,17,28,22,16,22,28,26,26,24,28,24,28,22,24,24,30,28,28,26,28,30,24,30,30,30,30,30,30,30,30,30,30,30,30,30,30,30,30,30,30]];
var ECC_BLK=[
[-1,1,1,1,1,1,2,2,2,2,4,4,4,4,4,6,6,6,6,7,8,8,9,9,10,12,12,12,13,14,15,16,17,18,19,19,20,21,22,24,25],
[-1,1,1,1,2,2,4,4,4,5,5,5,8,9,9,10,10,11,13,14,16,17,17,18,20,21,23,25,26,28,29,31,33,35,37,38,40,43,45,47,49],
[-1,1,1,2,2,4,4,6,6,8,8,8,10,12,16,12,17,16,18,21,20,23,23,25,27,29,34,34,35,38,40,43,45,48,51,53,56,59,62,65,68],
[-1,1,1,2,4,4,4,5,6,8,8,11,11,16,16,18,16,19,21,25,25,25,34,30,32,35,37,40,42,45,48,51,54,57,60,63,66,70,74,77,81]];
function rsMul(x,y){var z=0;for(var i=7;i>=0;i--){z=(z<<1)^((z>>>7)*0x11D);z^=((y>>>i)&1)*x;}return z&0xFF;}
function rsDivisor(deg){var r=[];for(var i=0;i<deg-1;i++)r.push(0);r.push(1);var root=1;for(var i2=0;i2<deg;i2++){for(var j=0;j<r.length;j++){r[j]=rsMul(r[j],root);if(j+1<r.length)r[j]^=r[j+1];}root=rsMul(root,2);}return r;}
function rsRem(data,div){var r=div.map(function(){return 0;});for(var k=0;k<data.length;k++){var factor=data[k]^r.shift();r.push(0);for(var i=0;i<div.length;i++)r[i]^=rsMul(div[i],factor);}return r;}
function numRawDataModules(ver){var result=(16*ver+128)*ver+64;if(ver>=2){var na=Math.floor(ver/7)+2;result-=(25*na-10)*na-55;if(ver>=7)result-=36;}return result;}
function numDataCodewords(ver,ecl){return Math.floor(numRawDataModules(ver)/8)-ECC_CW[ecl][ver]*ECC_BLK[ecl][ver];}
function QrCode(ver,ecl,dataCodewords,msk){
  this.version=ver;this.ecl=ecl;this.size=ver*4+17;
  this.modules=[];this.isFunction=[];
  for(var y=0;y<this.size;y++){var r1=[],r2=[];for(var x=0;x<this.size;x++){r1.push(false);r2.push(false);}this.modules.push(r1);this.isFunction.push(r2);}
  this.drawFunctionPatterns();
  var all=this.addEccAndInterleave(dataCodewords);
  this.drawCodewords(all);
  if(msk<0){var minP=1e9;for(var m=0;m<8;m++){this.applyMask(m);this.drawFormatBits(m);var p=this.getPenaltyScore();if(p<minP){msk=m;minP=p;}this.applyMask(m);}}
  this.mask=msk;this.applyMask(msk);this.drawFormatBits(msk);
}
var P=QrCode.prototype;
P.setFn=function(x,y,v){this.modules[y][x]=v;this.isFunction[y][x]=true;};
P.drawFunctionPatterns=function(){
  for(var i=0;i<this.size;i++){this.setFn(6,i,i%2===0);this.setFn(i,6,i%2===0);}
  this.drawFinder(3,3);this.drawFinder(this.size-4,3);this.drawFinder(3,this.size-4);
  var al=this.alignPos();var n=al.length;
  for(var a=0;a<n;a++)for(var b=0;b<n;b++){if((a===0&&b===0)||(a===0&&b===n-1)||(a===n-1&&b===0))continue;this.drawAlign(al[a],al[b]);}
  this.drawFormatBits(0);this.drawVersion();
};
P.drawFinder=function(x,y){for(var dy=-4;dy<=4;dy++)for(var dx=-4;dx<=4;dx++){var d=Math.max(Math.abs(dx),Math.abs(dy));var xx=x+dx,yy=y+dy;if(0<=xx&&xx<this.size&&0<=yy&&yy<this.size)this.setFn(xx,yy,d!==2&&d!==4);}};
P.drawAlign=function(x,y){for(var dy=-2;dy<=2;dy++)for(var dx=-2;dx<=2;dx++)this.setFn(x+dx,y+dy,Math.max(Math.abs(dx),Math.abs(dy))!==1);};
P.alignPos=function(){if(this.version===1)return [];var n=Math.floor(this.version/7)+2;var step=(this.version===32)?26:Math.ceil((this.version*4+4)/(n*2-2))*2;var res=[6];for(var pos=this.size-7;res.length<n;pos-=step)res.splice(1,0,pos);return res;};
function gb(x,i){return ((x>>>i)&1)!==0;}
P.drawFormatBits=function(mask){
  var ef={0:1,1:0,2:3,3:2}[this.ecl];
  var data=ef<<3|mask;var rem=data;
  for(var i=0;i<10;i++)rem=(rem<<1)^((rem>>>9)*0x537);
  var bits=((data<<10)|rem)^0x5412;
  for(var i=0;i<=5;i++)this.setFn(8,i,gb(bits,i));
  this.setFn(8,7,gb(bits,6));this.setFn(8,8,gb(bits,7));this.setFn(7,8,gb(bits,8));
  for(var i=9;i<15;i++)this.setFn(14-i,8,gb(bits,i));
  for(var i=0;i<8;i++)this.setFn(this.size-1-i,8,gb(bits,i));
  for(var i=8;i<15;i++)this.setFn(8,this.size-15+i,gb(bits,i));
  this.setFn(8,this.size-8,true);
};
P.drawVersion=function(){
  if(this.version<7)return;var rem=this.version;
  for(var i=0;i<12;i++)rem=(rem<<1)^((rem>>>11)*0x1F25);
  var bits=this.version<<12|rem;
  for(var i=0;i<18;i++){var bit=gb(bits,i);var a=this.size-11+i%3,b=Math.floor(i/3);this.setFn(a,b,bit);this.setFn(b,a,bit);}
};
P.addEccAndInterleave=function(data){
  var ver=this.version,ecl=this.ecl;var numBlocks=ECC_BLK[ecl][ver];var blockEccLen=ECC_CW[ecl][ver];
  var rawCodewords=Math.floor(numRawDataModules(ver)/8);
  var numShort=numBlocks-rawCodewords%numBlocks;var shortLen=Math.floor(rawCodewords/numBlocks);
  var blocks=[];var div=rsDivisor(blockEccLen);
  for(var i=0,k=0;i<numBlocks;i++){
    var dat=data.slice(k,k+shortLen-blockEccLen+(i<numShort?0:1));k+=dat.length;
    var ecc=rsRem(dat,div);var blk=dat.slice();if(i<numShort)blk.push(0);blocks.push(blk.concat(ecc));
  }
  var result=[];
  for(var i=0;i<blocks[0].length;i++)for(var j=0;j<blocks.length;j++){if(i!==shortLen-blockEccLen||j>=numShort)result.push(blocks[j][i]);}
  return result;
};
P.drawCodewords=function(data){
  var i=0;
  for(var right=this.size-1;right>=1;right-=2){
    if(right===6)right=5;
    for(var vert=0;vert<this.size;vert++){
      for(var jj=0;jj<2;jj++){
        var x=right-jj;var upward=((right+1)&2)===0;var y=upward?this.size-1-vert:vert;
        if(!this.isFunction[y][x]&&i<data.length*8){this.modules[y][x]=gb(data[i>>>3],7-(i&7));i++;}
      }
    }
  }
};
P.applyMask=function(mask){
  for(var y=0;y<this.size;y++)for(var x=0;x<this.size;x++){
    var inv=false;
    switch(mask){
      case 0:inv=(x+y)%2===0;break;
      case 1:inv=y%2===0;break;
      case 2:inv=x%3===0;break;
      case 3:inv=(x+y)%3===0;break;
      case 4:inv=(Math.floor(x/3)+Math.floor(y/2))%2===0;break;
      case 5:inv=(x*y)%2+(x*y)%3===0;break;
      case 6:inv=((x*y)%2+(x*y)%3)%2===0;break;
      case 7:inv=((x+y)%2+(x*y)%3)%2===0;break;
    }
    if(!this.isFunction[y][x]&&inv)this.modules[y][x]=!this.modules[y][x];
  }
};
P.finderPenaltyCountPatterns=function(rh){
  var n=rh[1];var core=n>0&&rh[2]===n&&rh[3]===n*3&&rh[4]===n&&rh[5]===n;
  return (core&&rh[0]>=n*4&&rh[6]>=n?1:0)+(core&&rh[6]>=n*4&&rh[0]>=n?1:0);
};
P.finderPenaltyAddHistory=function(curLen,rh){
  if(rh[0]===0)curLen+=this.size;rh.pop();rh.unshift(curLen);
};
P.finderPenaltyTerminateAndCount=function(curColor,curLen,rh){
  if(curColor){this.finderPenaltyAddHistory(curLen,rh);curLen=0;}curLen+=this.size;this.finderPenaltyAddHistory(curLen,rh);return this.finderPenaltyCountPatterns(rh);
};
P.getPenaltyScore=function(){
  var result=0,size=this.size,m=this.modules;
  for(var y=0;y<size;y++){var rc=false,rx=0,rh=[0,0,0,0,0,0,0];for(var x=0;x<size;x++){if(m[y][x]===rc){rx++;if(rx===5)result+=3;else if(rx>5)result++;}else{this.finderPenaltyAddHistory(rx,rh);if(!rc)result+=this.finderPenaltyCountPatterns(rh)*40;rc=m[y][x];rx=1;}}result+=this.finderPenaltyTerminateAndCount(rc,rx,rh)*40;}
  for(var x=0;x<size;x++){var rc=false,ry=0,rh=[0,0,0,0,0,0,0];for(var y=0;y<size;y++){if(m[y][x]===rc){ry++;if(ry===5)result+=3;else if(ry>5)result++;}else{this.finderPenaltyAddHistory(ry,rh);if(!rc)result+=this.finderPenaltyCountPatterns(rh)*40;rc=m[y][x];ry=1;}}result+=this.finderPenaltyTerminateAndCount(rc,ry,rh)*40;}
  for(var y=0;y<size-1;y++)for(var x=0;x<size-1;x++){var c=m[y][x];if(c===m[y][x+1]&&c===m[y+1][x]&&c===m[y+1][x+1])result+=3;}
  var dark=0;for(var y=0;y<size;y++)for(var x=0;x<size;x++)if(m[y][x])dark++;
  var total=size*size;var k=Math.ceil(Math.abs(dark*20-total*10)/total)-1;result+=k*10;
  return result;
};
function appendBits(val,len,bb){for(var i=len-1;i>=0;i--)bb.push((val>>>i)&1);}
function toUtf8(str){var e=unescape(encodeURIComponent(str));var o=[];for(var i=0;i<e.length;i++)o.push(e.charCodeAt(i));return o;}
function encode(text,ecl){
  var data=toUtf8(text);var ver;
  for(ver=1;ver<=40;ver++){var cap=numDataCodewords(ver,ecl)*8;var cc=(ver<10)?8:16;if(4+cc+data.length*8<=cap)break;if(ver===40)throw 'too_long';}
  var bb=[];appendBits(4,4,bb);var cc=(ver<10)?8:16;appendBits(data.length,cc,bb);
  for(var i=0;i<data.length;i++)appendBits(data[i],8,bb);
  var cap=numDataCodewords(ver,ecl)*8;
  appendBits(0,Math.min(4,cap-bb.length),bb);appendBits(0,(8-bb.length%8)%8,bb);
  for(var pad=0xEC;bb.length<cap;pad^=0xEC^0x11)appendBits(pad,8,bb);
  var cw=[];for(var i=0;i<bb.length;i+=8){var b=0;for(var j=0;j<8;j++)b=(b<<1)|bb[i+j];cw.push(b);}
  return new QrCode(ver,ecl,cw,-1);
}
function svgDataUri(text){
  var qr=encode(text,1);var size=qr.size,border=2,dim=size+border*2,parts=[];
  for(var y=0;y<size;y++)for(var x=0;x<size;x++)if(qr.modules[y][x])parts.push('M'+(x+border)+','+(y+border)+'h1v1h-1z');
  var svg='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 '+dim+' '+dim+'" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#fff"/><path d="'+parts.join('')+'" fill="#000"/></svg>';
  return 'data:image/svg+xml;base64,'+btoa(svg);
}
return {svgDataUri:svgDataUri};
})();
let CHALLENGE='',SETUP_TOKEN='',SETUP_SECRET='';
function lerr(m){$('lmsg').className='msg err';$('lmsg').textContent=m;}
function lok(m){$('lmsg').className='msg ok';$('lmsg').textContent=m;}
function showStep(id){['stepCreds','stepSetup','stepVerify'].forEach(s=>{var el=$(s);if(el)el.style.display=(s===id)?'block':'none';});}
function resetLoginUI(){CHALLENGE='';SETUP_TOKEN='';SETUP_SECRET='';$('lmsg').textContent='';var sc=$('setupCode'),vc=$('verifyCode');if(sc)sc.value='';if(vc)vc.value='';showStep('stepCreds');}
async function adminLogin(){
  const username=$('auser').value.trim(),password=$('apass').value;
  const btn=$('aloginBtn');btn.disabled=true;btn.textContent='...';
  try{
    const r=await fetch('/api/admin/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username,password})});
    const d=await r.json();
    btn.disabled=false;btn.textContent='دخول';
    if(!r.ok){lerr('بيانات الدخول غير صحيحة');return;}
    if(d.needSetup){startSetup(d);return;}
    if(d.need2fa){CHALLENGE=d.challenge;$('lmsg').textContent='';showStep('stepVerify');setTimeout(()=>{var v=$('verifyCode');if(v)v.focus();},60);return;}
    TOKEN=d.token;localStorage.setItem('apex_admin_token',TOKEN);startApp();
  }catch(e){btn.disabled=false;btn.textContent='دخول';lerr('خطأ في الاتصال');}
}
function startSetup(d){
  SETUP_TOKEN=d.setupToken;SETUP_SECRET=d.secret;
  var pretty=(d.secret||'').replace(/(.{4})/g,'$1 ').trim();
  $('secKey').textContent=pretty;
  var box=$('qrBox');
  if(box){box.innerHTML='<div style="background:#fff;padding:10px;border-radius:10px;display:inline-block"><img alt="QR" width="180" height="180" src="'+qrSrc(d.otpauth)+'" onerror="this.parentNode.style.display=\'none\'"></div>';}
  $('lmsg').textContent='';showStep('stepSetup');
  setTimeout(()=>{var s=$('setupCode');if(s)s.focus();},60);
}
/* يولّد رمز QR محلياً عبر مكتبة مدمجة (بدون اتصال خارجي) */
function qrSrc(text){try{return QRMini.svgDataUri(text);}catch(e){return '';}}
function copySecret(){try{navigator.clipboard.writeText(SETUP_SECRET||'');lok('تم نسخ المفتاح');}catch(e){}}
async function confirmSetup(){
  const code=($('setupCode').value||'').replace(/\D/g,'');
  const btn=$('setupBtn');btn.disabled=true;btn.textContent='...';
  try{
    const r=await fetch('/api/admin/2fa/enable',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({setupToken:SETUP_TOKEN,code})});
    const d=await r.json();btn.disabled=false;btn.textContent='تأكيد وتفعيل';
    if(!r.ok){
      if(d.setupToken){SETUP_TOKEN=d.setupToken;lerr('رمز غير صحيح، حاول مجدداً');}
      else{lerr('انتهت الجلسة، أعد الدخول');resetLoginUI();}
      $('setupCode').value='';return;
    }
    TOKEN=d.token;localStorage.setItem('apex_admin_token',TOKEN);startApp();
  }catch(e){btn.disabled=false;btn.textContent='تأكيد وتفعيل';lerr('خطأ في الاتصال');}
}
async function confirm2fa(){
  const code=($('verifyCode').value||'').replace(/\D/g,'');
  const btn=$('verifyBtn');btn.disabled=true;btn.textContent='...';
  try{
    const r=await fetch('/api/admin/login/verify',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({challenge:CHALLENGE,code})});
    const d=await r.json();btn.disabled=false;btn.textContent='تأكيد';
    if(!r.ok){
      if(d.error==='bad_challenge'){lerr('انتهت الجلسة، أعد الدخول');resetLoginUI();}
      else lerr('رمز التحقق غير صحيح');
      $('verifyCode').value='';return;
    }
    TOKEN=d.token;localStorage.setItem('apex_admin_token',TOKEN);startApp();
  }catch(e){btn.disabled=false;btn.textContent='تأكيد';lerr('خطأ في الاتصال');}
}
function adminLogout(){ADMIN_LIVE.stop();TOKEN='';localStorage.removeItem('apex_admin_token');if(POLL)clearInterval(POLL);$('app').style.display='none';$('loginWrap').style.display='flex';resetLoginUI();}

/* ============ تصدير PDF شامل (مستخدمون + أرصدة + عملات مشتراة + أوامر معلّقة + معاملات) ============ */
async function exportFullPDF(){
  var btn=event&&event.target;if(btn){btn.disabled=true;btn.textContent='… تجهيز';}
  try{
    var usersR={},liqR={},ordersR={},txR={};
    try{usersR=await api('/api/admin/users');}catch(e){}
    try{liqR=await api('/api/admin/liquidity');}catch(e){}
    try{ordersR=await api('/api/admin/orders');}catch(e){}
    try{txR=await api('/api/admin/transactions');}catch(e){}
    var users=(usersR&&usersR.users)||[];
    var liq=(liqR&&liqR.rows)||[];
    var open=(ordersR&&ordersR.open)||[];
    var txs=(txR&&txR.transactions)||[];
    // العملات المشتراة لكل مستخدم (نظرة عامة = فوري + عقود)
    var holdings=await Promise.all(users.map(function(u){
      return api('/api/admin/users/'+u.id+'/balances').then(function(d){return {u:u,d:d};}).catch(function(){return {u:u,d:null};});
    }));
    var esc2=function(s){return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');};
    var num=function(n,dd){return Number(n||0).toLocaleString('en-US',{maximumFractionDigits:(dd==null?8:dd)});};
    var usd=function(n){return '$'+Number(n||0).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});};
    var dt=function(ms){if(!ms)return '—';try{return new Date(ms).toLocaleString('ar-EG');}catch(e){return String(ms);}};
    var stMap={pending:'قيد المراجعة',approved:'موافَق',rejected:'مرفوض',banned:'محظور'};
    var now=new Date().toLocaleString('ar-EG');
    var totalLiq=liq.reduce(function(a,r){return a+(Number(r.balanceUsd)||0);},0);

    var h='<!doctype html><html dir="rtl" lang="ar"><head><meta charset="utf-8"><title>تقرير Apex الشامل</title>';
    h+='<style>*{box-sizing:border-box}body{font-family:"Segoe UI",Tahoma,Arial,sans-serif;color:#111;margin:28px;line-height:1.5}'+
       'h1{font-size:22px;margin:0 0 2px}h2{font-size:16px;margin:26px 0 8px;padding-bottom:6px;border-bottom:2px solid #c9a227;color:#8a6d13}'+
       '.sub{color:#666;font-size:12px;margin-bottom:14px}'+
       '.kpis{display:flex;flex-wrap:wrap;gap:10px;margin:10px 0 4px}'+
       '.kpi{border:1px solid #ddd;border-radius:10px;padding:8px 14px;min-width:150px}'+
       '.kpi b{display:block;font-size:19px}.kpi span{color:#666;font-size:11.5px}'+
       'table{width:100%;border-collapse:collapse;font-size:12px;margin-top:4px}'+
       'th,td{border:1px solid #ddd;padding:6px 8px;text-align:right}'+
       'th{background:#f3f0e6}tbody tr:nth-child(even){background:#fafafa}'+
       '.ltr{direction:ltr}.muted{color:#777}.empty{color:#999;padding:8px}'+
       '@media print{body{margin:10mm}h2{page-break-after:avoid}tr{page-break-inside:avoid}}'+
       '</style></head><body>';
    h+='<h1>Apex — تقرير شامل للمنصّة</h1>';
    h+='<div class="sub">تاريخ التصدير: '+esc2(now)+'</div>';
    h+='<div class="kpis">'+
       '<div class="kpi"><b>'+users.length+'</b><span>إجمالي المستخدمين</span></div>'+
       '<div class="kpi"><b>'+usd(totalLiq)+'</b><span>إجمالي الأرصدة</span></div>'+
       '<div class="kpi"><b>'+open.length+'</b><span>أوامر معلّقة</span></div>'+
       '<div class="kpi"><b>'+txs.length+'</b><span>معاملات مالية</span></div>'+
       '</div>';

    // 1) المستخدمون + الأرصدة
    h+='<h2>1) المستخدمون وأرصدتهم</h2>';
    var liqById={};liq.forEach(function(r){liqById[r.email]=r;});
    if(!users.length)h+='<div class="empty">لا يوجد مستخدمون</div>';
    else{h+='<table><thead><tr><th>الاسم</th><th>البريد</th><th>UID</th><th>الحالة</th><th>الرصيد (USD)</th></tr></thead><tbody>'+
      users.map(function(u){var lr=liqById[u.email]||{};
        return '<tr><td>'+esc2(u.name)+'</td><td class="ltr">'+esc2(u.email)+'</td><td class="ltr">'+esc2(u.uid)+'</td><td>'+(stMap[u.status]||esc2(u.status))+'</td><td class="ltr" style="text-align:right">'+usd(lr.balanceUsd)+'</td></tr>';
      }).join('')+'</tbody></table>';}

    // 2) العملات الرقمية المشتراة
    h+='<h2>2) العملات الرقمية المشتراة (فوري + عقود)</h2>';
    var hRows='';
    holdings.forEach(function(x){
      var d=x.d;if(!d)return;var ov=d.overview||{};
      var spot=d.spot||d.balances||{};var fut=d.futures||{};
      var keys=Object.keys(ov).filter(function(k){return Number(ov[k])>0;}).sort();
      keys.forEach(function(k){
        hRows+='<tr><td>'+esc2(x.u.name)+'</td><td class="ltr">'+esc2(x.u.email)+'</td><td class="ltr" style="font-weight:700">'+esc2(k)+'</td><td class="ltr" style="text-align:right">'+num(spot[k])+'</td><td class="ltr" style="text-align:right">'+num(fut[k])+'</td><td class="ltr" style="text-align:right;font-weight:700">'+num(ov[k])+'</td></tr>';
      });
    });
    if(!hRows)h+='<div class="empty">لا توجد عملات مشتراة بعد</div>';
    else h+='<table><thead><tr><th>المستخدم</th><th>البريد</th><th>العملة</th><th>فوري</th><th>عقود</th><th>الإجمالي</th></tr></thead><tbody>'+hRows+'</tbody></table>';

    // 3) الأوامر المعلّقة
    h+='<h2>3) الأوامر المعلّقة</h2>';
    if(!open.length)h+='<div class="empty">لا توجد أوامر معلّقة</div>';
    else h+='<table><thead><tr><th>الحساب</th><th>الزوج</th><th>النوع</th><th>سعر الأمر</th><th>الكمية</th><th>القيمة (USD)</th><th>الوقت</th></tr></thead><tbody>'+
      open.map(function(o){return '<tr><td>'+esc2(o.userName||o.userEmail||o.uid||'—')+'</td><td class="ltr">'+esc2(o.base||o.sym)+'/'+esc2(o.quote)+'</td><td>'+(o.side==='buy'?'شراء':'بيع')+'</td><td class="ltr" style="text-align:right">'+num(o.price)+'</td><td class="ltr" style="text-align:right">'+num(o.qty)+'</td><td class="ltr" style="text-align:right">'+usd(o.notional)+'</td><td class="muted">'+dt(o.createdAt)+'</td></tr>';}).join('')+'</tbody></table>';

    // 4) المعاملات المالية
    h+='<h2>4) المعاملات المالية</h2>';
    if(!txs.length)h+='<div class="empty">لا توجد عمليات</div>';
    else{var txL={admin_credit:'شحن إدارة',admin_debit:'خصم إدارة',transfer_in:'تحويل وارد',transfer_out:'تحويل صادر'};
      h+='<table><thead><tr><th>المستخدم</th><th>النوع</th><th>المبلغ</th><th>العملة</th><th>التاريخ</th></tr></thead><tbody>'+
      txs.map(function(t){var sign=(t.type==='transfer_out'||t.type==='admin_debit')?'-':'+';return '<tr><td>'+esc2(t.userName||t.userEmail||'—')+'</td><td>'+(txL[t.type]||esc2(t.type))+'</td><td class="ltr" style="text-align:right">'+sign+num(t.amount)+'</td><td class="ltr">'+esc2(t.currency||'USDT')+'</td><td class="muted">'+dt(t.at||t.createdAt)+'</td></tr>';}).join('')+'</tbody></table>';}

    h+='<div class="sub" style="margin-top:28px">تقرير آلي من لوحة إدارة Apex · '+esc2(now)+'</div>';
    h+='</body></html>';

    var w=window.open('','_blank');
    if(!w){toast('الرجاء السماح بالنوافذ المنبثقة لتصدير PDF');}
    else{w.document.open();w.document.write(h);w.document.close();setTimeout(function(){w.print();},400);}
  }catch(e){toast('تعذّر التصدير');}
  finally{if(btn){btn.disabled=false;btn.textContent='⬇ تصدير PDF شامل';}}
}
$('apass').addEventListener('keydown',e=>{if(e.key==='Enter')adminLogin();});
$('setupCode')&&$('setupCode').addEventListener('keydown',e=>{if(e.key==='Enter')confirmSetup();});
$('verifyCode')&&$('verifyCode').addEventListener('keydown',e=>{if(e.key==='Enter')confirm2fa();});

/* Automatic read-only updates: Bearer SSE, batched active-tab refresh and polling fallback. */
const ADMIN_LIVE = (() => {
  let running=false, connected=false, controller=null, retry=null, pulse=null, debounce=null;
  let retryMs=2000, lastMessage=0, lastRun=0, busy=false, needAll=false, generation=0;
  const dirty=new Set();
  const pageGroups={overview:['accounts','money','alerts'], requests:['accounts'],users:['accounts','money'],
    liquidity:['money','orders'],orders:['orders','money'],apx:['apx','orders'],commission:['commission','orders'],
    'wallet-fees':['money'],finance:['money','orders'],moneyflow:['money','orders'],square:['square','accounts'],
    reports:['accounts','money','orders'],logs:['logs','money','accounts'],backup:['backup'],security:['security'],
    support:['support'],recover:['recover'],notifications:['notifications','accounts']};
  function editing() {
    const el=document.activeElement;
    return !!(document.querySelector('.modal.on') || (el && el.matches('input,textarea,select,[contenteditable="true"]')));
  }
  function request(groups=['all']) {
    if (!running) return; for(const g of groups) dirty.add(g);
    if (!debounce) debounce=setTimeout(()=>{debounce=null;flush();},Math.max(450,3000-(Date.now()-lastRun)));
  }
  async function flush() {
    if(!running||document.hidden||!TOKEN||busy||editing())return;
    if(!dirty.size&&!needAll)return;
    const groups=new Set(dirty);dirty.clear();if(needAll){groups.add('all');needAll=false;}
    const all=groups.has('all'), pg=document.querySelector('.page.on')?.id?.replace(/^pg-/,'')||'overview';
    const relevant=all||(pageGroups[pg]||[]).some(g=>groups.has(g));
    const calls=[];const add=f=>{if(typeof f==='function')calls.push(Promise.resolve().then(f));};
    busy=true;lastRun=Date.now();
    if(all||['accounts','orders','support','security','alerts'].some(g=>groups.has(g)))add(refreshStats);
    if(relevant)switch(pg){
      case 'overview': add(refreshHealth);add(loadRecent);add(loadAdminAlerts);break;
      case 'requests':add(loadRequests);break;
      case 'users':add(loadUsers);break;
      case 'liquidity':add(loadLiquidity);add(loadAudit);add(loadDaily);break;
      case 'orders':add(loadOrders);add(loadAlerts);break;
      case 'apx':add(axLoadNotif);add(axLoadHoldings);break;
      case 'commission':add(loadCommission);break;
      case 'wallet-fees':add(loadWalletFeeDashboard);break;
      case 'finance':add(loadFinance);break;
      case 'moneyflow':add(loadMoneyFlow);break;
      case 'square':add(loadSquarePosts);add(loadVerifyUsers);break;
      case 'reports':add(loadReports);break;
      case 'logs':add(loadLogs);break;
      case 'backup':add(loadBackups);break;
      case 'security':add(loadSecurity);break;
      case 'support':add(loadChats);if(CURCHAT)add(renderChat);break;
      case 'recover':add(loadRecoveryAudit);break;
      case 'notifications':add(()=>window.APEX_ADMIN_NOTIFICATIONS?.refresh?.());break;
    }
    try{await Promise.allSettled(calls);}finally{busy=false;if(dirty.size||needAll)request([]);}
  }
  function disconnect(){controller?.abort();controller=null;connected=false;}
  async function connect() {
    if(!running||document.hidden||controller||!TOKEN)return;
    const token=TOKEN, gen=generation, own=new AbortController();controller=own;
    try {
      const res=await fetch('/api/admin/live',{headers:{Authorization:'Bearer '+token,Accept:'text/event-stream'},cache:'no-store',signal:own.signal});
      if(res.status===401||res.status===403){if(running&&gen===generation&&TOKEN===token)adminLogout();return;}
      if(!res.ok||!res.body)throw Error('live_unavailable');
      if(!running||gen!==generation)return;
      connected=true;retryMs=2000;lastMessage=Date.now();needAll=true;request();
      const reader=res.body.getReader(), decoder=new TextDecoder();let buffer='';
      while(running&&gen===generation){
        const {value,done}=await reader.read();if(done)break;lastMessage=Date.now();
        buffer+=decoder.decode(value,{stream:true}).replace(/\r/g,'');
        if(buffer.length>65536)throw Error('invalid_live_frame');
        let end;while((end=buffer.indexOf('\n\n'))>=0){
          const frame=buffer.slice(0,end);buffer=buffer.slice(end+2);
          const lines=frame.split('\n'),data=lines.filter(l=>l.startsWith('data:')).map(l=>l.slice(5).trim()).join('\n');
          if(data){try{const d=JSON.parse(data);request(Array.isArray(d.groups)?d.groups:['all']);}catch(_) {request();}}
        }
      }
    } catch(_) {} finally {
      own.abort();if(controller===own){controller=null;connected=false;}
      if(running&&gen===generation&&!document.hidden){clearTimeout(retry);retry=setTimeout(connect,retryMs+Math.floor(Math.random()*700));retryMs=Math.min(30000,retryMs*2);}
    }
  }
  function stop(){running=false;generation++;disconnect();clearTimeout(retry);clearTimeout(debounce);clearInterval(pulse);retry=debounce=pulse=null;dirty.clear();needAll=false;}
  function start(){stop();running=true;lastRun=0;retryMs=2000;needAll=true;request();connect();
    let lastSafety=Date.now();pulse=setInterval(()=>{
      if(!running||document.hidden)return;
      if(connected&&Date.now()-lastMessage>65000){disconnect();connect();}
      const period=connected?60000:15000;
      if(Date.now()-lastSafety>=period){lastSafety=Date.now();request();}
      if(dirty.size||needAll)request([]);
    },3000);
  }
  document.addEventListener('visibilitychange',()=>{
    if(!running)return;
    if(document.hidden){clearTimeout(retry);retry=null;disconnect();}
    else{needAll=true;request();connect();}
  });
  window.addEventListener('online',()=>{if(running){clearTimeout(retry);connect();request();}});
  window.addEventListener('pagehide',stop);
  window.addEventListener('pageshow',e=>{if(e.persisted&&TOKEN&&$('app')?.style.display==='block')start();});
  window.addEventListener('storage',e=>{if(e.key==='apex_admin_token'&&e.newValue!==TOKEN)adminLogout();});
  document.addEventListener('focusout',()=>{if(running&&(dirty.size||needAll))request([]);});
  return {start,stop,request};
})();

function startApp(){
  $('loginWrap').style.display='none';$('app').style.display='block';
  if(POLL)clearInterval(POLL);POLL=null;ADMIN_LIVE.start();
}
function nav(pg){
  document.querySelectorAll('.navi').forEach(n=>n.classList.toggle('on',n.dataset.pg===pg));
  document.querySelectorAll('.page').forEach(p=>p.classList.remove('on'));
  $('pg-'+pg).classList.add('on');
  closeNav();
  if(pg==='overview')refreshAll();
  if(pg==='requests')loadRequests();
  if(pg==='users')loadUsers();
  if(pg==='liquidity'){loadLiquidity();loadAudit();loadDaily();}
  if(pg==='orders'){loadOrders();loadAlerts();}
  if(pg==='apx')axLoad();
  if(pg==='commission')loadCommission();
  if(pg==='wallet-fees')loadWalletFeeDashboard();
  if(pg==='finance')loadFinance();
  if(pg==='moneyflow')loadMoneyFlow();
  if(pg==='square'){try{bindOfficialUI();}catch(e){}loadSquarePosts();try{loadVerifyUsers();}catch(e){}}
  if(pg==='reports')loadReports();
  if(pg==='logs')loadLogs();
  if(pg==='backup')loadBackups();
  if(pg==='security')loadSecurity();
  if(pg==='support')loadChats();
  if(pg==='recover'){rcReset();loadRecoveryAudit();}
  ADMIN_LIVE.request();
}
async function refreshAll(){await refreshStats();refreshHealth();loadRecent();loadAdminAlerts();}
function toggleNav(){var s=$('sideNav'),sc=$('navScrim');if(!s)return;var open=!s.classList.contains('open');s.classList.toggle('open',open);if(sc)sc.classList.toggle('on',open);}
function closeNav(){var s=$('sideNav'),sc=$('navScrim');if(s)s.classList.remove('open');if(sc)sc.classList.remove('on');}

/* ---- لوحة حالة المصادر والاتصال (تقرأ /api/health) ---- */
function fmtAge(ms){if(ms==null)return'—';if(ms<1000)return'الآن';var s=Math.round(ms/1000);if(s<60)return s+' ث';var m=Math.floor(s/60);return m+' د '+(s%60)+' ث';}
function fmtUp(sec){if(sec==null)return'—';var d=Math.floor(sec/86400),h=Math.floor(sec%86400/3600),m=Math.floor(sec%3600/60);if(d>0)return d+' ي '+h+' س';if(h>0)return h+' س '+m+' د';return m+' د';}
async function refreshHealth(){
  var dot=$('hzDot'),st=$('hzState');if(!dot)return;
  var h=null,online=false;
  try{var r=await fetch('/api/health');h=await r.json().catch(function(){return null;});online=!!(h&&h.ok);}catch(e){online=false;}
  if(!h){dot.style.background='#e5484d';st.textContent='السيرفر غير متصل';
    ['hzSource','hzPriceAge','hzMarketAge','hzCached','hzUptime'].forEach(function(k){if($(k))$(k).textContent='—';});return;}
  var stale=(h.priceAgeMs!=null&&h.priceAgeMs>=60000);
  dot.style.background=online?'#30a46c':(stale?'#f5a623':'#e5484d');
  st.textContent=online?'متصل ويعمل':(stale?'البيانات قديمة':'انقطاع بالمصدر');
  var src=h.source||'—';var srcLabel=(src==='binance')?'Binance مباشر':(src==='cache'?'ذاكرة مؤقتة':src);
  if($('hzSource'))$('hzSource').textContent=srcLabel;
  if($('hzPriceAge'))$('hzPriceAge').textContent=fmtAge(h.priceAgeMs);
  if($('hzMarketAge'))$('hzMarketAge').textContent=fmtAge(h.marketAgeMs);
  if($('hzCached'))$('hzCached').textContent=(h.cachedPrices!=null?h.cachedPrices:'—')+' / '+(h.cachedMarkets!=null?h.cachedMarkets:'—');
  if($('hzUptime'))$('hzUptime').textContent=fmtUp(h.uptimeSec);
}

/* ---- عملة المنصّة APX ---- */
var AX_ENABLED=true, AX_HIST=[], AX_RANGE='24h', AX_PREV_PRICE=null, AX_PREV_CHG=null;
async function axLoad(){
  if(!window.APX)return;
  var cfg=null, hist=null;
  var ramping=false;
  try{ var d=await api('/api/admin/apx'); cfg=d.config; hist=d.history; ramping=!!(d&&d.ramping); }catch(e){}
  if(!cfg){ cfg=APX.cfg(); try{hist=await APX.history(500);}catch(e2){hist=[];} }
  AX_ENABLED=cfg.enabled!==false;
  $('axInPrice').value=cfg.price; $('axInChg').value=cfg.chg; $('axInVol').value=cfg.vol; $('axInSupply').value=cfg.supply;
  AX_PREV_PRICE=Number(cfg.price); AX_PREV_CHG=Number(cfg.chg);
  AX_HIST=Array.isArray(hist)?hist:[];
  axSyncToggle(); axRenderFrom(cfg); axRampNote(cfg,ramping); axDrawChart(); axLoadNotif(); axLoadHoldings();
  if(ramping)axLiveStart(90000);
}
/* ---- أرصدة المستخدمين من APX (مركزية على السيرفر) ---- */
async function axLoadHoldings(){
  var box=$('axHoldTable'); if(!box)return;
  var d=null; try{ d=await api('/api/admin/apx/holdings'); }catch(e){ box.innerHTML='<div style="color:var(--muted);padding:14px">تظهر الأرصدة بعد تركيب مخزن السيرفر.</div>'; if($('axHoldTot'))$('axHoldTot').textContent=''; return; }
  var items=(d&&d.items)||[]; var price=(d&&d.price)||0;
  var totQty=0,totUsd=0; items.forEach(function(it){totQty+=it.qty;totUsd+=it.usdt;});
  if($('axHoldTot'))$('axHoldTot').textContent='السعر $'+Number(price).toFixed(4)+' · الإجمالي '+Number(totQty).toLocaleString('en-US')+' APX ≈ $'+Number(totUsd).toLocaleString('en-US',{maximumFractionDigits:2});
  if(!items.length){ box.innerHTML='<div style="color:var(--muted);padding:14px">لا توجد أرصدة APX بعد.</div>'; return; }
  box.innerHTML='<table><thead><tr><th>البريد</th><th>رصيد APX</th><th>القيمة (USDT)</th><th>إجراء</th></tr></thead><tbody>'+
    items.map(function(it){return '<tr><td>'+esc(it.email)+'</td><td>'+Number(it.qty).toLocaleString('en-US',{maximumFractionDigits:6})+'</td><td>$'+Number(it.usdt).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2})+'</td><td><button class="btn ghost sm" data-admin-click="axPickHold('+jsq(it.email)+','+Number(it.qty)+')">تعديل</button></td></tr>';}).join('')+
    '</tbody></table>';
}
/* اختيار مستخدم من الجدول لتعبئة نموذج الإدارة */
function axPickHold(email, qty){
  if($('axHoldEmail'))$('axHoldEmail').value=email;
  if($('axHoldQty'))$('axHoldQty').value=qty;
  var e=$('axHoldEmail'); if(e&&e.scrollIntoView)e.scrollIntoView({block:'center'});
}
/* إدارة يدوية لرصيد مستخدم من APX: set=ضبط لقيمة محددة، add=إضافة، sub=خصم */
async function axSetHold(mode){
  var email=($('axHoldEmail')&&$('axHoldEmail').value||'').trim().toLowerCase();
  var qty=parseFloat($('axHoldQty')&&$('axHoldQty').value);
  if(!email){toast('أدخل بريد المستخدم');return;}
  if(!isFinite(qty)){toast('أدخل كمية صحيحة');return;}
  var body={email:email};
  if(mode==='add'){body.mode='add';body.qty=Math.abs(qty);}
  else if(mode==='sub'){body.mode='add';body.qty=-Math.abs(qty);}
  else{body.mode='set';body.qty=Math.abs(qty);}
  try{
    var r=await api('/api/admin/apx/holding',{method:'POST',body:JSON.stringify(body)});
    toast('تم تحديث رصيد '+email+' → '+Number(r.qty).toLocaleString('en-US',{maximumFractionDigits:6})+' APX');
    if($('axHoldQty'))$('axHoldQty').value='';
    axLoadHoldings();
  }catch(e){ toast('تعذّر تحديث الرصيد (تأكد من تركيب مخزن السيرفر)'); }
}
function axSyncToggle(){ var b=$('axToggle'); if(!b)return; b.textContent=AX_ENABLED?'مفعّلة ✓':'موقوفة'; b.className='btn sm '+(AX_ENABLED?'green':'red'); }
function axFlip(){ AX_ENABLED=!AX_ENABLED; axSyncToggle(); }
function axRenderFrom(c){ if(!c)return;
  /* أثناء حركة السعر: البطاقات تعرض السعر اللحظي الحقيقي (والهدف يظهر في سطر «يتحرّك الآن») */
  var lp=(c.ramping&&Number(c.livePrice)>0)?Number(c.livePrice):Number(c.price);
  var lc=(c.ramping&&c.liveChg!=null&&isFinite(Number(c.liveChg)))?Number(c.liveChg):Number(c.chg);
  $('axPrice').textContent='$'+lp.toLocaleString('en-US',{minimumFractionDigits:4,maximumFractionDigits:4});
  $('axChg').textContent=(lc>=0?'+':'')+lc.toFixed(2)+'%';
  $('axChg').style.color=lc>=0?'var(--green)':'var(--red)';
  $('axCap').textContent='$'+Math.round(lp*(Number(c.supply)||0)).toLocaleString('en-US');
  $('axState').textContent=c.enabled!==false?'مفعّلة':'موقوفة';
}
function axRender(){ axRenderFrom(window.APX?APX.cfg():null); }
var AX_LIVE=null, AX_SAVING=false;
function axLiveStop(){ if(AX_LIVE){clearInterval(AX_LIVE);AX_LIVE=null;} }
function axRampNote(c,ramping){
  var el=$('axRampNote'); if(!el)return;
  if(ramping&&c){
    var tgt=Number(c.price)||0, lv=Number(c.livePrice)||0, fr=Number(c.rampFrom)||0;
    var pct=(Math.abs(tgt-fr)>1e-9)?Math.max(0,Math.min(100,Math.round(Math.abs(lv-fr)/Math.abs(tgt-fr)*100))):100;
    var left=c.rampEndsAt?Math.max(0,Number(c.rampEndsAt)-Date.now()):0;
    var leftTxt=left>0?(left>=60000?(Math.ceil(left/60000)+' د'):(Math.max(1,Math.round(left/1000))+' ث')):'';
    el.style.display='block';
    el.textContent='\u27F3 يتحرّك بهدوء نحو $'+tgt.toFixed(4)+' — '+pct+'%'+(leftTxt?(' · باقي ~'+leftTxt):'');
  }
  else el.style.display='none';
}
async function axLiveTick(){
  try{
    var d=await api('/api/admin/apx'); var cfg=(d&&d.config)||{};
    if(Array.isArray(d&&d.history)&&d.history.length)AX_HIST=d.history;
    axRenderFrom(cfg); axRampNote(cfg,!!(d&&d.ramping)); axDrawChart();
    if(!(d&&d.ramping)){ axLiveStop(); AX_PREV_PRICE=Number(cfg.price); AX_PREV_CHG=Number(cfg.chg); }
  }catch(e){ axLiveStop(); }
}
function axLiveStart(ms){
  axLiveStop();
  var until=Date.now()+Math.max(4000,Math.min(Number(ms)||60000,75*60000))+3000;
  AX_LIVE=setInterval(function(){
    var pg=document.getElementById('pg-apx');
    if(Date.now()>until||!pg||!pg.classList.contains('on')){axLiveStop();axLoad();return;}
    if(!document.hidden)axLiveTick();
  },2500);
}
async function axSave(){
  if(AX_SAVING)return;
  var price=parseFloat($('axInPrice').value); if(!(price>0)){toast('أدخل سعراً صالحاً');return;}
  var chg=parseFloat($('axInChg').value)||0;
  /* إذا غيّر الأدمن السعر ولم يلمس حقل التغيّر → احسب النسبة تلقائياً من حركة السعر
     حتّى يرتفع السهم مع الصعود وينزل مع الهبوط */
  if(AX_PREV_PRICE>0 && Math.abs(price-AX_PREV_PRICE)>1e-9 && chg===AX_PREV_CHG){
    chg=+(((price/AX_PREV_PRICE)-1)*100).toFixed(2);
    $('axInChg').value=chg;
  }
  var vol=parseFloat($('axInVol').value); if(!(vol>=0))vol=0;
  var supply=parseFloat($('axInSupply').value); if(!(supply>=0))supply=0;
  var rampEl=$('axInRamp');
  var rampMs=(rampEl&&rampEl.value!=='')?parseInt(rampEl.value,10):-1;
  if(!isFinite(rampMs))rampMs=-1; /* -1 = تلقائي حسب حجم التغيير (يحدّده السيرفر) */
  var patch={price:price,chg:chg,vol:vol,supply:supply,enabled:AX_ENABLED,rampMs:rampMs};
  AX_SAVING=true;
  try{
    var d=await api('/api/admin/apx',{method:'POST',body:JSON.stringify(patch)});
    var c=(d&&d.config)||patch;
    AX_PREV_PRICE=Number(price); AX_PREV_CHG=Number(chg);
    axRenderFrom(c); axRampNote(c,!!(d&&d.ramping));
    toast((d&&d.ramping)?('تم الحفظ — السعر يتحرّك الآن نحو $'+Number(price).toFixed(4)+' والاتجاه '+(chg>=0?'صاعد \u25B2':'هابط \u25BC')):'تم الحفظ وتطبيق الإعدادات على كل المستخدمين');
    if(d&&d.ramping)axLiveStart(Math.max(0,(Number(c.rampEndsAt)||0)-Date.now()));
    setTimeout(axLoad,800);
  }catch(e){
    toast(e&&e.message==='unauthorized'?'انتهت جلسة الأدمن — سجّل الدخول من جديد':'تعذّر الحفظ على السيرفر — تأكد أن السيرفر يعمل');
  }finally{ AX_SAVING=false; }
}
function axQuick(){ $('axInPrice').value='1.00'; $('axInChg').value='0'; AX_ENABLED=true; axSyncToggle(); axSave(); }
function axRange(r){ AX_RANGE=r; document.querySelectorAll('.axrg').forEach(function(b){b.classList.toggle('on',b.dataset.r===r);}); axDrawChart(); }
function axChartData(){
  var now=Date.now(), span= AX_RANGE==='24h'?864e5 : AX_RANGE==='7d'?6048e5 : Infinity;
  /* 24س/7أيام: نرسم من نفس شموع المنصة (دقة 15د/1س) حتّى تنبان حركة السعر لحظة بلحظة */
  if(span!==Infinity && window.APX && typeof APX.klines==='function'){
    try{
      var iv=AX_RANGE==='24h'?'15m':'1h';
      var kb=APX.klines(iv,500);
      if(Array.isArray(kb)&&kb.length>4){
        var pts=kb.filter(function(k){var t=Number(k[0]);return now-t<=span;}).map(function(k){return {t:Number(k[0]),price:Number(k[4])};});
        if(pts.length>=4)return pts;
      }
    }catch(e){}
  }
  var data=AX_HIST.slice();
  if(span!==Infinity) data=data.filter(function(p){return now-p.t<=span;});
  return data;
}
function axDrawChart(){
  var el=$('axChart'); if(!el)return;
  var data=axChartData(); if(!data.length){el.innerHTML='<div style="color:var(--muted);text-align:center;padding:40px">لا توجد بيانات تاريخ بعد</div>';return;}
  var span= AX_RANGE==='24h'?864e5 : AX_RANGE==='7d'?6048e5 : Infinity;
  if(data.length<2) data=AX_HIST.slice(-2);
  var W=840,H=250,pL=58,pR=14,pT=14,pB=26;
  var xs=data.map(function(p){return p.t;}), ys=data.map(function(p){return p.price;});
  var minY=Math.min.apply(null,ys), maxY=Math.max.apply(null,ys); if(maxY-minY<1e-9){maxY+=maxY*0.01+0.01;minY-=minY*0.01+0.01;}
  var minX=xs[0], maxX=xs[xs.length-1]; var pad=(maxY-minY)*0.12; minY-=pad; maxY+=pad;
  function X(t){return pL+(maxX===minX?0:(t-minX)/(maxX-minX))*(W-pL-pR);}
  function Y(v){return pT+(1-(v-minY)/(maxY-minY))*(H-pT-pB);}
  var line=''; for(var i=0;i<data.length;i++){var x=X(data[i].t).toFixed(1),y=Y(data[i].price).toFixed(1);line+=(i?'L':'M')+x+' '+y+' ';}
  var area='M'+X(data[0].t).toFixed(1)+' '+Y(minY).toFixed(1)+' '+line.replace(/^M/,'L')+'L'+X(data[data.length-1].t).toFixed(1)+' '+Y(minY).toFixed(1)+' Z';
  var up=ys[ys.length-1]>=ys[0]; var col=up?'#0ecb81':'#f6465d';
  var grid=''; for(var g=0;g<=4;g++){var gy=(pT+(H-pT-pB)*g/4);var val=maxY-(maxY-minY)*g/4;grid+='<line x1="'+pL+'" y1="'+gy.toFixed(1)+'" x2="'+(W-pR)+'" y2="'+gy.toFixed(1)+'" stroke="#252d38"/>';grid+='<text x="'+(pL-6)+'" y="'+(gy+3).toFixed(1)+'" fill="#8a94a3" font-size="10" text-anchor="end">$'+val.toFixed(4)+'</text>';}
  var xlab=''; for(var k=0;k<=4;k++){var tt=minX+(maxX-minX)*k/4;var dt=new Date(tt);var lab=(AX_RANGE==='24h')?(('0'+dt.getHours()).slice(-2)+':'+('0'+dt.getMinutes()).slice(-2)):((dt.getMonth()+1)+'/'+dt.getDate());xlab+='<text x="'+X(tt).toFixed(1)+'" y="'+(H-8)+'" fill="#8a94a3" font-size="10" text-anchor="middle">'+lab+'</text>';}
  el.innerHTML='<svg viewBox="0 0 '+W+' '+H+'" width="100%" height="100%" preserveAspectRatio="none" style="direction:ltr"><defs><linearGradient id="axg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="'+col+'" stop-opacity="0.28"/><stop offset="1" stop-color="'+col+'" stop-opacity="0"/></linearGradient></defs>'+grid+'<path d="'+area+'" fill="url(#axg)"/><path d="'+line+'" fill="none" stroke="'+col+'" stroke-width="2"/>'+xlab+'</svg>';
}
async function axLoadNotif(){
  var box=$('axNotifList'); if(!box)return;
  var items=[], unread=0;
  try{ var d=await api('/api/admin/apx/notifications'); items=d.items||[]; unread=d.unread||0; }catch(e){ box.innerHTML='<div style="color:var(--muted);padding:14px">تظهر الإشعارات بعد تركيب مخزن السيرفر.</div>'; axBadge(0); return; }
  axBadge(unread);
  if(!items.length){ box.innerHTML='<div style="color:var(--muted);padding:14px">لا توجد أوامر شراء كبيرة بعد.</div>'; return; }
  var h=''; items.forEach(function(n){
    var dt=new Date(n.t); var when=('0'+dt.getHours()).slice(-2)+':'+('0'+dt.getMinutes()).slice(-2)+' '+dt.getDate()+'/'+(dt.getMonth()+1);
    h+='<div style="display:flex;align-items:center;gap:10px;padding:10px 12px;border-bottom:1px solid var(--border);'+(n.read?'':'background:rgba(224,166,21,.06)')+'">'
      +'<span style="width:30px;height:30px;border-radius:50%;background:linear-gradient(135deg,var(--gold1),var(--gold2));color:#231a02;display:inline-flex;align-items:center;justify-content:center;font-weight:900">A</span>'
      +'<div style="flex:1"><div style="font-weight:700">شراء كبير: '+Number(n.qty).toLocaleString('en-US')+' APX</div><div style="font-size:12px;color:var(--muted)">'+esc(n.email)+' • @ $'+Number(n.price).toFixed(4)+'</div></div>'
      +'<div style="text-align:left"><div style="font-weight:800;color:var(--gold1)">$'+Number(n.value).toLocaleString('en-US',{maximumFractionDigits:2})+'</div><div style="font-size:11px;color:var(--muted)">'+when+'</div></div></div>';
  });
  box.innerHTML=h;
}
function axBadge(n){
  var c=$('axNotifCount'); if(c){c.textContent=n;c.style.display=n>0?'inline-block':'none';}
  var b=$('badgeApx'); if(b){b.textContent=n;b.classList.toggle('on',n>0);}
}
async function axMarkRead(){ try{ await api('/api/admin/apx/notifications/read',{method:'POST',body:JSON.stringify({})}); }catch(e){} axLoadNotif(); }

/* ======== ⚡ تنبيهات تنفيذ الأوامر الفورية ======== */
var _alPrevUnread=-1;
function alBadge(n){
  var b1=$('alBadge'); if(b1){b1.textContent=n;b1.style.display=n>0?'inline-block':'none';}
  var b2=$('badgeAlerts'); if(b2){b2.textContent=n;b2.classList.toggle('on',n>0);}
}
async function refreshAlertBadge(){
  try{var d=await api('/api/admin/order-alerts');var n=d.unread||0;
    // نغمة + إشعار عند وصول تنبيه جديد
    if(_alPrevUnread>=0 && n>_alPrevUnread){
      var top=(d.items&&d.items[0])||null;
      if(top){toast('⚡ تنفيذ أمر: '+(top.side==='buy'?'شراء':'بيع')+' '+Number(top.qty).toLocaleString('en-US')+' '+esc(top.base));}
      try{alBeep();}catch(e){}
    }
    _alPrevUnread=n; alBadge(n);
  }catch(e){}
}
var _alAC=null;
function alBeep(){
  try{_alAC=_alAC||new (window.AudioContext||window.webkitAudioContext)();var ctx=_alAC;var o=ctx.createOscillator();var g=ctx.createGain();o.connect(g);g.connect(ctx.destination);o.type='sine';o.frequency.value=880;g.gain.setValueAtTime(0.0001,ctx.currentTime);g.gain.exponentialRampToValueAtTime(0.25,ctx.currentTime+0.02);g.gain.exponentialRampToValueAtTime(0.0001,ctx.currentTime+0.35);o.start();o.stop(ctx.currentTime+0.36);}catch(e){}
}
async function loadAlerts(){
  try{var d=await api('/api/admin/order-alerts');var items=d.items||[];alBadge(d.unread||0);_alPrevUnread=d.unread||0;
    if(!items.length){$('alertsTable').innerHTML='<div class="empty">لا توجد تنبيهات بعد — ستظهر هنا فور تنفيذ أي أمر معلّق</div>';return;}
    $('alertsTable').innerHTML='<table><thead><tr><th>الحساب</th><th>الزوج</th><th>النوع</th><th>السعر</th><th>الكمية</th><th>القيمة (USD)</th><th>الحالة</th><th>الوقت</th></tr></thead><tbody>'+
      items.map(function(a){var pill=a.status==='filled'?'<span class="pill approved">منفّذ</span>':'<span class="pill banned">ملغى</span>';
        return '<tr style="'+(a.read?'':'background:rgba(14,203,129,.07)')+'"><td class="u-name">'+esc(a.userName||a.userEmail||'—')+'<div class="u-mail">'+esc(a.userEmail||'')+'</div></td><td style="font-weight:700">'+esc(a.base)+'/'+esc(a.quote)+'</td><td>'+(a.side==='buy'?'<span class="pill approved">شراء</span>':'<span class="pill banned">بيع</span>')+'</td><td style="direction:ltr;text-align:right">'+Number(a.price).toLocaleString('en-US',{maximumFractionDigits:8})+'</td><td style="direction:ltr;text-align:right">'+Number(a.qty).toLocaleString('en-US',{maximumFractionDigits:8})+'</td><td style="direction:ltr;text-align:right;font-weight:800;color:var(--gold1)">'+fmtUsd(a.notional)+'</td><td>'+pill+'</td><td style="color:var(--muted)">'+fmtTime(a.at)+'</td></tr>';}).join('')+'</tbody></table>';
  }catch(e){}
}
async function alMarkRead(){ try{ await api('/api/admin/order-alerts/read',{method:'POST',body:JSON.stringify({})}); }catch(e){} _alPrevUnread=0; loadAlerts(); }

/* ======== النسخ الاحتياطي ======== */
function fmtBytes(n){n=Number(n)||0;if(n<1024)return n+' B';if(n<1048576)return (n/1024).toFixed(1)+' KB';return (n/1048576).toFixed(2)+' MB';}
function backupLabel(l){var m={'auto':'تلقائي','auto-boot':'تلقائي (إقلاع)','manual':'يدوي','pre-restore':'قبل استعادة'};return m[l]||esc(l||'—');}
async function loadBackups(){
  try{var d=await api('/api/admin/backups');var items=d.items||[];
    if(!items.length){$('backupTable').innerHTML='<div class="empty">لا توجد نسخ بعد — اضغط «نسخة احتياطية الآن» لإنشاء نسخة يدوية.</div>';return;}
    $('backupTable').innerHTML='<table><thead><tr><th>#</th><th>النوع</th><th>التاريخ</th><th>الحجم</th><th></th></tr></thead><tbody>'+
      items.map(function(b){return '<tr><td style="direction:ltr">'+b.id+'</td><td>'+backupLabel(b.label)+'</td><td style="color:var(--muted)">'+fmtTime(b.createdAt)+'</td><td style="direction:ltr;color:var(--muted)">'+fmtBytes(b.size)+'</td><td class="acts"><button class="btn ghost sm" data-admin-click="restoreBackup('+b.id+')">استعادة</button></td></tr>';}).join('')+'</tbody></table>';
  }catch(e){$('backupTable').innerHTML='<div class="empty">تعذّر تحميل النسخ</div>';}
}
async function createBackupNow(){
  toast('جارٍ أخذ نسخة…');
  try{await api('/api/admin/backups',{method:'POST',body:JSON.stringify({label:'manual'})});toast('✓ تم حفظ النسخة الاحتياطية');loadBackups();}catch(e){toast('تعذّر أخذ النسخة');}
}
async function restoreBackup(id){
  if(!confirm('استعادة هذه النسخة ستستبدل كل البيانات الحالية ويُعاد تشغيل الخادم. لن تُنشأ نسخة أمان تلقائياً؛ خذ نسخة يدوية أولاً إذا أردت الاحتفاظ بالحالة الحالية. متابعة؟'))return;
  toast('جارٍ الاستعادة… سيُعاد التشغيل');
  try{await api('/api/admin/backups/'+id+'/restore',{method:'POST',body:JSON.stringify({})});}catch(e){}
  // الخادم يُعاد تشغيله بعد الاستجابة؛ ننتظر ثم نعيد التحميل
  setTimeout(function(){toast('✓ تمت الاستعادة — تم إعادة تشغيل الخادم');loadBackups();},9000);
}

/* ---- التقرير الأسبوعي ---- */
function weeklyRows(s){
  var comm=s.commission&&Object.keys(s.commission).length?Object.keys(s.commission).map(function(c){return (Number(s.commission[c])||0).toFixed(2)+' '+esc(c);}).join(' + '):'0';
  return '<table class="tbl"><tbody>'+
    '<tr><td>إجمالي المستخدمين</td><td><b>'+(s.users||0)+'</b></td></tr>'+
    '<tr><td>مستخدمون جدد هذا الأسبوع</td><td><b>'+(s.newUsers||0)+'</b></td></tr>'+
    '<tr><td>بانتظار المراجعة</td><td>'+(s.pending||0)+'</td></tr>'+
    '<tr><td>موثّقون</td><td>'+(s.approved||0)+'</td></tr>'+
    '<tr><td>مرفوضون / محظورون</td><td>'+((s.rejected||0)+(s.banned||0))+'</td></tr>'+
    '<tr><td>عمولة المنصّة التراكمية</td><td><b>'+comm+'</b></td></tr>'+
    '<tr><td>عمليات هذا الأسبوع</td><td>'+(s.opsWeek||0)+'</td></tr>'+
    '<tr><td>أحداث أمنية هذا الأسبوع</td><td>'+(s.securityWeek||0)+'</td></tr>'+
    '<tr><td>النسخ الاحتياطية المخزّنة</td><td>'+(s.backups||0)+'</td></tr>'+
    '</tbody></table>';
}
async function previewWeekly(){
  var box=$('weeklyBox');if(box)box.innerHTML='<div class="empty">جارٍ جلب الأرقام…</div>';
  try{var d=await api('/api/admin/weekly-report/preview');
    box.innerHTML=weeklyRows(d.stats||{})+'<div class="psub" style="margin-top:8px">'+(d.to?('سيُرسل إلى: <b style="direction:ltr;display:inline-block">'+esc(d.to)+'</b>'):'⚠️ لم يُضبط ADMIN_EMAIL بعد — الإرسال لن يعمل حتى تضبطه على Render')+'</div>';
  }catch(e){box.innerHTML='<div class="empty">تعذّر جلب الأرقام</div>';}
}
async function sendWeekly(){
  if(!confirm('إرسال التقرير الأسبوعي الآن إلى بريد الأدمن؟'))return;
  toast('جارٍ الإرسال…');
  try{var d=await api('/api/admin/weekly-report/send',{method:'POST',body:JSON.stringify({})});
    if(d.ok){toast('✓ أُرسل التقرير إلى '+(d.to||''));}
    else if(d.error==='no_admin_email'){toast('⚠️ اضبط ADMIN_EMAIL على Render أولاً');}
    else{toast('تعذّر الإرسال (تحقّق من إعداد البريد)');}
    if(d.stats){$('weeklyBox').innerHTML=weeklyRows(d.stats);}
  }catch(e){toast('تعذّر الإرسال');}
}

/* ---- stats ---- */
async function refreshStats(){
  try{const {stats}=await api('/api/admin/stats');
    $('stTotal').textContent=stats.total;$('stPending').textContent=stats.pending;
    $('stApproved').textContent=stats.approved;$('stBlocked').textContent=stats.rejected+stats.banned;
    $('stChats').textContent=stats.openChats;
    const b=$('badgeReq');b.textContent=stats.pending;b.classList.toggle('on',stats.pending>0);
    const c=$('badgeChat');c.textContent=stats.openChats;c.classList.toggle('on',stats.openChats>0);
  }catch(e){}
  /* تحديث شارة تنبيه الأمان (عدد المحاولات الخطيرة) حتى خارج صفحة الأمان */
  try{const sd=await api('/api/admin/security-logs?severity=critical');const b=$('badgeSec');if(b){const n=(sd.summary&&sd.summary.critical)||0;b.textContent=n;b.classList.toggle('on',n>0);}}catch(e){}
  /* شارة إشعارات أوامر APX الكبيرة غير المقروءة */
  try{const ad=await api('/api/admin/apx/notifications?unread=1');const n=(ad.unread)||0;const b2=$('badgeApx');if(b2){b2.textContent=n;b2.classList.toggle('on',n>0);}}catch(e){}
  /* شارة + نغمة تنبيهات تنفيذ الأوامر */
  refreshAlertBadge();
}

/* ---- overview recent ---- */
async function loadRecent(){
  try{const {users}=await api('/api/admin/users?status=pending');
    const list=users.slice(0,5);
    if(!list.length){$('recentReq').innerHTML='<div class="empty">لا توجد طلبات جديدة</div>';return;}
    $('recentReq').innerHTML='<table><thead><tr><th>الاسم</th><th>البريد</th><th>التاريخ</th><th></th></tr></thead><tbody>'+
      list.map(u=>'<tr><td class="u-name">'+esc(u.name)+'</td><td class="u-mail">'+esc(u.email)+'</td><td style="color:var(--muted)">'+fmtTime(u.createdAt)+'</td><td class="acts"><button class="btn green sm" data-admin-click="approve(\''+u.id+'\')">موافقة</button><button class="btn red sm" data-admin-click="reject(\''+u.id+'\')">رفض</button></td></tr>').join('')+'</tbody></table>';
  }catch(e){}
}

/* ---- requests ---- */
async function loadRequests(){
  try{const {users}=await api('/api/admin/users?status=pending');
    if(!users.length){$('reqTable').innerHTML='<div class="empty">✓ لا توجد طلبات بانتظار المراجعة</div>';return;}
    $('reqTable').innerHTML='<table><thead><tr><th>الاسم</th><th>البريد</th><th>الدولة</th><th>UID</th><th>الهوية</th><th>التاريخ</th><th></th></tr></thead><tbody>'+
      users.map(u=>'<tr><td class="u-name">'+esc(u.name)+'</td><td class="u-mail">'+esc(u.email)+'</td><td>'+esc(u.country||'-')+'</td><td style="direction:ltr">'+u.uid+'</td>'+idCell(u)+'<td style="color:var(--muted)">'+fmtTime(u.createdAt)+'</td><td class="acts"><button class="btn green sm" data-admin-click="approve(\''+u.id+'\')">موافقة</button><button class="btn red sm" data-admin-click="reject(\''+u.id+'\')">رفض</button></td></tr>').join('')+'</tbody></table>';
  }catch(e){}
}
async function approve(id){try{await api('/api/admin/users/'+id+'/approve',{method:'POST'});toast('تمت الموافقة على الحساب');refreshStats();loadRequests();loadRecent();if($('pg-users').classList.contains('on'))loadUsers();}catch(e){toast('تعذّر التنفيذ');}}
async function reject(id){const reason=prompt('سبب الرفض (اختياري):')||'';try{await api('/api/admin/users/'+id+'/reject',{method:'POST',body:JSON.stringify({reason})});toast('تم رفض الطلب');refreshStats();loadRequests();loadRecent();if($('pg-users').classList.contains('on'))loadUsers();}catch(e){toast('تعذّر التنفيذ');}}

/* ---- users ---- */
function setFilter(f){FILTER=f;document.querySelectorAll('#uTabs .tab').forEach(t=>t.classList.toggle('on',t.dataset.f===f));loadUsers();}
async function loadUsers(){
  try{const {users}=await api('/api/admin/users'+(FILTER?('?status='+FILTER):''));USERS=users;
    if(!users.length){$('usersTable').innerHTML='<div class="empty">لا يوجد مستخدمون</div>';return;}
    const st={pending:'قيد المراجعة',approved:'موافَق',rejected:'مرفوض',banned:'محظور'};
    $('usersTable').innerHTML='<table><thead><tr><th>الاسم</th><th>البريد</th><th>UID</th><th>الهوية</th><th>الحالة</th><th></th></tr></thead><tbody>'+
      users.map(u=>{let a='';var nm=String(u.name||'');
        // زر فك التجميد بارز وواضح أولاً عندما يكون الرصيد مجمّداً
        if(u.frozen){a+='<button class="btn green sm" style="background:var(--green);color:#06281b;font-weight:800;border:0;box-shadow:0 0 0 2px rgba(14,203,129,.35)" data-admin-click="unfreeze(\''+u.id+'\')">❄ فك التجميد</button>';}
        if(u.status==='pending')a+='<button class="btn green sm" data-admin-click="approve(\''+u.id+'\')">موافقة</button><button class="btn red sm" data-admin-click="reject(\''+u.id+'\')">رفض</button>';
        else if(u.status==='approved')a+='<button class="btn ghost sm" data-admin-click="ban(\''+u.id+'\')">حظر</button><button class="btn ghost sm" data-admin-click="banTemp(\''+u.id+'\')">⏱ حظر مؤقّت</button>';
        else if(u.status==='banned')a+='<button class="btn green sm" data-admin-click="unban(\''+u.id+'\')">رفع الحظر</button>';
        else if(u.status==='rejected')a+='<button class="btn green sm" data-admin-click="approve(\''+u.id+'\')">موافقة</button>';
        if(u.status!=='rejected'&&!u.frozen){a+='<button class="btn ghost sm" data-admin-click="freeze(\''+u.id+'\')">❄ تجميد الرصيد</button>';}
        if(!u.banPermanent){a+='<button class="btn ghost sm" style="color:var(--red)" data-admin-click="banPermanent('+u.id+','+jsq(nm)+')">🚫 حظر نهائي</button>';}
        a+='<button class="btn ghost sm" data-admin-click="openNotify('+u.id+','+jsq(nm)+')">🔔 إشعار/رصيد</button>';
        a+='<button class="btn ghost sm" data-admin-click="openBal('+u.id+','+jsq(nm)+')">أرصدة وعملات</button>';
        a+='<button class="btn ghost sm" data-admin-click="delUser(\''+u.id+'\')">حذف</button>';
        var badges='<span class="pill '+u.status+'">'+st[u.status]+'</span>';
        if(u.status==='banned'&&u.banUntil&&u.banUntil>Date.now())badges+=' <span class="pill pending" title="حظر مؤقّت">⏱ '+banLeft(u.banUntil)+'</span>';
        if(u.banPermanent)badges+=' <span class="pill banned" title="حظر نهائي">🚫 نهائي</span>';
        if(u.frozen)badges+=' <span class="pill banned" title="الرصيد مجمّد">❄ '+((u.frozenUntil&&u.frozenUntil>Date.now())?('مجمّد · '+banLeft(u.frozenUntil)):'مجمّد')+'</span>';
        return '<tr><td class="u-name">'+esc(u.name)+'</td><td class="u-mail">'+esc(u.email)+'</td><td style="direction:ltr">'+u.uid+'</td>'+idCell(u)+'<td>'+badges+'</td><td class="acts">'+a+'</td></tr>';}).join('')+'</tbody></table>';
  }catch(e){}
}
function banLeft(until){var ms=until-Date.now();if(ms<=0)return 'انتهى';var m=Math.round(ms/60000);if(m<60)return 'متبقٍّ '+m+' د';var h=Math.floor(m/60),mm=m%60;if(h<24)return 'متبقٍّ '+h+'س'+(mm?(' '+mm+'د'):'');var d=Math.floor(h/24);return 'متبقٍّ '+d+' يوم';}
async function banTemp(id){
  var v=prompt('مدة الحظر المؤقّت بالساعات (مثلاً 1 أو 24):','24');
  if(v===null)return;var hours=Number(v);if(!(hours>0)){toast('مدة غير صالحة');return;}
  try{await api('/api/admin/users/'+id+'/ban-temp',{method:'POST',body:JSON.stringify({hours:hours})});toast('تم الحظر المؤقّت '+hours+' ساعة');loadUsers();refreshStats();}catch(e){toast('تعذّر التنفيذ');}
}
var FRZ_ID='';
function freeze(id){
  FRZ_ID=String(id);
  var u=(USERS||[]).find(function(x){return String(x.id)===String(id);});
  var fu=$('freezeUser');if(fu)fu.textContent=u?((u.name||'')+' · '+(u.email||'')):('المستخدم '+id);
  var r=document.querySelector('input[name="frzType"][value="temp"]');if(r)r.checked=true;
  if($('frzDurVal'))$('frzDurVal').value='24';
  if($('frzDurUnit'))$('frzDurUnit').value='60';
  if($('frzReason'))$('frzReason').value='';
  frzToggle();
  $('freezeModal').classList.add('on');
}
function closeFreeze(){$('freezeModal').classList.remove('on');FRZ_ID='';}
function frzToggle(){
  var t=document.querySelector('input[name="frzType"]:checked');
  var perm=t&&t.value==='perm';
  if($('frzDurWrap'))$('frzDurWrap').style.display=perm?'none':'block';
}
async function applyFreeze(){
  if(!FRZ_ID)return;
  var t=document.querySelector('input[name="frzType"]:checked');
  var perm=t&&t.value==='perm';
  var body;
  if(perm){
    if(!confirm('تجميد دائم لرصيد هذا المستخدم؟ لن يُرفع إلا يدوياً.'))return;
    body={permanent:true};
  }else{
    var val=Number(($('frzDurVal')||{}).value);
    var unit=Number(($('frzDurUnit')||{}).value)||60;
    if(!(val>0)){toast('أدخل مدة صالحة');return;}
    body={minutes:Math.round(val*unit)};
  }
  var why=(($('frzReason')||{}).value||'').trim();
  if(why)body.reason=why;
  try{
    await api('/api/admin/users/'+FRZ_ID+'/freeze',{method:'POST',body:JSON.stringify(body)});
    toast(perm?'تم تجميد الرصيد (دائم)':'تم التجميد المؤقّت');
    closeFreeze();loadUsers();
  }catch(e){toast('تعذّر التنفيذ');}
}
async function unfreeze(id){
  var why=window.prompt('سبب فك التجميد (يظهر للمستخدم) — اختياري:','');
  if(why===null)return;
  why=String(why||'').trim();
  try{await api('/api/admin/users/'+id+'/unfreeze',{method:'POST',body:JSON.stringify(why?{reason:why}:{})});toast('تم رفع التجميد');loadUsers();}catch(e){toast('تعذّر التنفيذ');}
}
async function ban(id){if(!confirm('حظر هذا المستخدم؟'))return;try{await api('/api/admin/users/'+id+'/ban',{method:'POST'});toast('تم الحظر');loadUsers();refreshStats();}catch(e){}}
async function unban(id){try{await api('/api/admin/users/'+id+'/unban',{method:'POST'});toast('تم رفع الحظر');loadUsers();refreshStats();}catch(e){}}
async function delUser(id){if(!confirm('حذف المستخدم نهائياً؟'))return;try{await api('/api/admin/users/'+id,{method:'DELETE'});toast('تم الحذف');loadUsers();refreshStats();}catch(e){}}

/* ---- liquidity / live balances ---- */
function fmtUsd(n){n=Number(n)||0;return '$'+n.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});}
function fmtSeen(ms){if(!ms)return '—';const diff=Date.now()-ms;if(diff<60000)return 'الآن';if(diff<3600000)return 'قبل '+Math.floor(diff/60000)+' د';if(diff<86400000)return 'قبل '+Math.floor(diff/3600000)+' س';return fmtTime(ms);}
/* ---- دفتر الأوامر النشط (مراقبة) ---- */
function sideBadge(s){return s==='buy'?'<span class="pill approved">شراء</span>':'<span class="pill banned">بيع</span>';}
function ordStatus(st){var m={open:'<span class="pill pending">معلّق</span>',filled:'<span class="pill approved">منفّذ</span>',canceled:'<span class="pill banned">ملغى</span>'};return m[st]||esc(st);}
function numLtr(n,d){n=Number(n)||0;return '<span style="direction:ltr;display:inline-block">'+n.toLocaleString('en-US',{maximumFractionDigits:(d==null?8:d)})+'</span>';}
async function loadOrders(){
  try{const d=await api('/api/admin/orders');
    const open=d.open||[],recent=d.recent||[];
    $('stOpenOrders').textContent=d.openCount||0;
    $('stOpenNotional').textContent=fmtUsd(d.openNotional);
    const b=$('badgeOrders');if(b){b.textContent=d.openCount||0;b.classList.toggle('on',(d.openCount||0)>0);}
    if(!open.length){$('openOrdersTable').innerHTML='<div class="empty">لا توجد أوامر معلّقة</div>';}
    else{$('openOrdersTable').innerHTML='<table><thead><tr><th>الحساب</th><th>الزوج</th><th>النوع</th><th>سعر الأمر</th><th>السوق الآن</th><th>الكمية</th><th>القيمة (USD)</th><th>الوقت</th></tr></thead><tbody>'+
      open.map(o=>'<tr><td class="u-name">'+esc(o.userName||o.userEmail||o.uid||'—')+'<div class="u-mail">'+esc(o.userEmail||'')+'</div></td><td style="font-weight:700">'+esc(o.base||o.sym)+'/'+esc(o.quote)+'</td><td>'+sideBadge(o.side)+'</td><td>'+numLtr(o.price)+' '+esc(o.quote)+'</td><td style="color:var(--muted)">'+numLtr(o.mark)+'</td><td>'+numLtr(o.qty)+'</td><td style="font-weight:800;color:var(--gold1);direction:ltr;text-align:right">'+fmtUsd(o.notional)+'</td><td style="color:var(--muted)">'+fmtTime(o.createdAt)+'</td></tr>').join('')+'</tbody></table>';}
    if(!recent.length){$('recentOrdersTable').innerHTML='<div class="empty">لا يوجد سجل</div>';}
    else{$('recentOrdersTable').innerHTML='<table><thead><tr><th>الحساب</th><th>الزوج</th><th>النوع</th><th>السعر</th><th>الكمية</th><th>الحالة</th><th>الوقت</th></tr></thead><tbody>'+
      recent.map(o=>'<tr><td class="u-name">'+esc(o.userName||o.userEmail||o.uid||'—')+'</td><td style="font-weight:700">'+esc(o.base||o.sym)+'/'+esc(o.quote)+'</td><td>'+sideBadge(o.side)+'</td><td>'+numLtr(o.execPrice||o.price)+' '+esc(o.quote)+'</td><td>'+numLtr(o.qty)+'</td><td>'+ordStatus(o.status)+(o.cancelReason?'<div class="u-mail">'+esc(o.cancelReason)+'</div>':'')+'</td><td style="color:var(--muted)">'+fmtTime(o.filledAt||o.canceledAt||o.createdAt)+'</td></tr>').join('')+'</tbody></table>';}
  }catch(e){}
}
async function loadLiquidity(){
  try{const d=await api('/api/admin/liquidity');
    $('stLiq').textContent=fmtUsd(d.totalLiquidity);
    $('stLiqCount').textContent=d.count;
    $('stLiqOnline').textContent=d.online;
    const rows=d.rows||[];
    if(!rows.length){$('liqTable').innerHTML='<div class="empty">لا توجد حسابات</div>';return;}
    $('liqTable').innerHTML='<table><thead><tr><th>الاسم</th><th>البريد</th><th>الرصيد (USD)</th><th>العملات</th><th>الحالة</th><th>آخر ظهور</th></tr></thead><tbody>'+
      rows.map(function(r,i){
        var cc=(r.coins||[]).length;
        var main='<tr style="cursor:pointer" data-admin-click="toggleLiq('+i+')"><td class="u-name">'+esc(r.name)+'</td><td class="u-mail">'+esc(r.email)+'</td><td style="font-weight:800;color:var(--gold1);direction:ltr;text-align:right">'+fmtUsd(r.balanceUsd)+'</td><td><span class="pill '+(cc?'approved':'pending')+'">'+cc+' عملة ▾</span></td><td>'+(r.online?'<span class="pill approved">● نشط</span>':'<span class="pill banned">○ غير نشط</span>')+'</td><td style="color:var(--muted)">'+fmtSeen(r.lastSeen)+'</td></tr>';
        var det='<tr id="liqd-'+i+'" style="display:none"><td colspan="6" style="background:var(--panel2);padding:6px 12px">'+liqCoinsHtml(r.coins)+'</td></tr>';
        return main+det;
      }).join('')+'</tbody></table>';
  }catch(e){}
}
function fmtCoin(n){n=Number(n)||0;return n.toLocaleString('en-US',{maximumFractionDigits:8});}
function toggleLiq(i){var el=document.getElementById('liqd-'+i);if(el)el.style.display=(el.style.display==='none'?'':'none');}
function liqCoinsHtml(coins){
  if(!coins||!coins.length)return '<div style="color:var(--muted);padding:6px 2px">لا توجد عملات في هذا الحساب</div>';
  var tbl='<table style="width:100%;margin:2px 0"><thead><tr><th>العملة</th><th style="text-align:right">عدد الحبات</th><th style="text-align:right">القيمة (USDT)</th><th style="text-align:right">النسبة</th></tr></thead><tbody>'+
    coins.map(function(c,k){var tot=coins.reduce(function(s,x){return s+(Number(x.usd)||0);},0)||1;var pct=((Number(c.usd)||0)/tot*100);return '<tr><td style="font-weight:800"><span style="display:inline-block;width:10px;height:10px;border-radius:50%;background:'+donutColor(k)+';margin-inline-end:6px"></span>'+esc(c.currency)+'</td><td style="direction:ltr;text-align:right">'+fmtCoin(c.amount)+'</td><td style="direction:ltr;text-align:right;color:var(--gold1);font-weight:800">'+fmtUsd(c.usd)+'</td><td style="direction:ltr;text-align:right;color:var(--muted)">'+pct.toFixed(1)+'%</td></tr>';}).join('')+
    '</tbody></table>';
  return '<div style="display:flex;gap:16px;align-items:center;flex-wrap:wrap"><div style="flex:0 0 auto">'+donutHtml(coins)+'</div><div style="flex:1 1 260px;min-width:260px">'+tbl+'</div></div>';
}
/* ألوان الرسم الدائري (ثابتة لتتطابق مع الجدول) */
function donutColor(i){var p=['#f0b90b','#3fb68b','#4a90e2','#e2574a','#9b59b6','#e67e22','#1abc9c','#e84393','#7f8c8d','#2ecc71'];return p[i%p.length];}
/* رسم دائري (donut) بـ SVG خالص — بلا أي مكتبة خارجية */
function donutHtml(coins){
  var data=(coins||[]).map(function(c){return {currency:c.currency,usd:Number(c.usd)||0};}).filter(function(c){return c.usd>0;});
  var total=data.reduce(function(s,c){return s+c.usd;},0);
  if(total<=0)return '<div style="color:var(--muted);font-size:12px;padding:12px">لا قيمة لعرضها</div>';
  var cx=70,cy=70,r=52,sw=24,C=2*Math.PI*r,off=0,segs='';
  for(var k=0;k<data.length;k++){
    var frac=data[k].usd/total,len=frac*C;
    segs+='<circle cx="'+cx+'" cy="'+cy+'" r="'+r+'" fill="none" stroke="'+donutColor(k)+'" stroke-width="'+sw+'" stroke-dasharray="'+len.toFixed(3)+' '+(C-len).toFixed(3)+'" stroke-dashoffset="'+(-off).toFixed(3)+'" transform="rotate(-90 '+cx+' '+cy+')"><title>'+esc(data[k].currency)+' — '+(frac*100).toFixed(1)+'%</title></circle>';
    off+=len;
  }
  return '<svg width="140" height="140" viewBox="0 0 140 140" role="img" aria-label="توزيع العملات">'+
    '<circle cx="'+cx+'" cy="'+cy+'" r="'+r+'" fill="none" stroke="var(--border)" stroke-width="'+sw+'"/>'+segs+
    '<text x="'+cx+'" y="'+(cy-4)+'" text-anchor="middle" fill="var(--fg)" font-size="13" font-weight="800">'+data.length+'</text>'+
    '<text x="'+cx+'" y="'+(cy+12)+'" text-anchor="middle" fill="var(--muted)" font-size="9">عملات</text></svg>';
}
/* تصدير تقرير الأرصدة CSV (يحمّل الملف مباشرة) */
async function exportLiquidityCsv(){
  try{
    toast('جارٍ تجهيز التقرير...');
    var res=await fetch('/api/admin/liquidity/export.csv',{headers:{'Authorization':'Bearer '+TOKEN}});
    if(!res.ok)throw new Error('http '+res.status);
    var blob=await res.blob();
    var url=URL.createObjectURL(blob);
    var a=document.createElement('a');
    a.href=url;a.download='apex-balances-'+new Date().toISOString().slice(0,10)+'.csv';
    document.body.appendChild(a);a.click();a.remove();
    setTimeout(function(){URL.revokeObjectURL(url);},2000);
    toast('تم تنزيل التقرير');
  }catch(e){toast('تعذّر تصدير التقرير');}
}
/* ---- سجل تغييرات الأرصدة (Audit Log) ---- */
var AUDIT_ROWS=[];
function auditSrcBadge(s){var m={applyDeltas:'approved',addDeposit:'approved',debitBalance:'banned',setBalances:'pending'};return m[s]||'pending';}
async function loadAudit(){
  try{var d=await api('/api/admin/balance-audit?limit=1000');AUDIT_ROWS=d.entries||[];renderAudit();}catch(e){var el=$('auditTable');if(el)el.innerHTML='<div class="empty">تعذّر جلب السجل</div>';}
}
function renderAudit(){
  var el=$('auditTable');if(!el)return;
  var q=((($('auditSearch')||{}).value)||'').trim().toLowerCase();
  var rows=AUDIT_ROWS;
  if(q)rows=rows.filter(function(e){return (String(e.currency||'').toLowerCase().indexOf(q)>=0)||(String(e.userId||'').toLowerCase().indexOf(q)>=0)||(String(e.userName||'').toLowerCase().indexOf(q)>=0)||(String(e.userEmail||'').toLowerCase().indexOf(q)>=0);});
  if(!rows.length){el.innerHTML='<div class="empty">لا توجد تغييرات مسجّلة</div>';return;}
  el.innerHTML='<table><thead><tr><th>الحساب</th><th>العملة</th><th>قبل</th><th>بعد</th><th>الفرق</th><th>المصدر</th><th>الوقت</th></tr></thead><tbody>'+
    rows.slice(0,500).map(function(e){
      var up=(Number(e.delta)||0)>=0;
      var dc=up?'var(--up,#3fb68b)':'var(--down,#e2574a)';
      var sign=up?'+':'';
      return '<tr><td class="u-name">'+esc(e.userName||e.userId||'—')+'<div class="u-mail">'+esc(e.userEmail||'')+'</div></td>'+
        '<td style="font-weight:800">'+esc(e.currency)+'</td>'+
        '<td style="direction:ltr;text-align:right;color:var(--muted)">'+fmtCoin(e.before)+'</td>'+
        '<td style="direction:ltr;text-align:right">'+fmtCoin(e.after)+'</td>'+
        '<td style="direction:ltr;text-align:right;font-weight:800;color:'+dc+'">'+sign+fmtCoin(e.delta)+'</td>'+
        '<td><span class="pill '+auditSrcBadge(e.source)+'">'+esc(e.sourceLabel||e.source||'')+'</span></td>'+
        '<td style="color:var(--muted)">'+fmtTime(e.at)+'</td></tr>';
    }).join('')+'</tbody></table>';
}
/* ---- تنبيهات الأدمن الفورية (سحب كبير) ---- */
var ADMIN_ALERTS=[],AA_LAST_UNREAD=0;
async function loadAdminAlerts(){
  try{var d=await api('/api/admin/admin-alerts');ADMIN_ALERTS=d.items||[];
    var unread=d.unread||0;
    var bd=$('aaBadge');if(bd){bd.textContent=unread;bd.style.display=unread>0?'':'none';}
    if(unread>AA_LAST_UNREAD&&AA_LAST_UNREAD>=0&&ADMIN_ALERTS[0])toast('⚠ تنبيه سحب كبير: '+(ADMIN_ALERTS[0].body||''));
    AA_LAST_UNREAD=unread;
    renderAdminAlerts();
  }catch(e){}
}
function renderAdminAlerts(){
  var el=$('adminAlertsBox');if(!el)return;
  if(!ADMIN_ALERTS.length){el.innerHTML='<div class="empty">لا توجد تنبيهات</div>';return;}
  el.innerHTML='<table><thead><tr><th>الوقت</th><th>التنبيه</th><th>الحساب</th><th>القيمة (USD)</th><th></th></tr></thead><tbody>'+
    ADMIN_ALERTS.slice(0,60).map(function(a){
      var crit=a.severity==='critical';
      return '<tr'+(a.read?'':' style="background:rgba(226,87,74,.07)"')+'><td style="color:var(--muted);white-space:nowrap">'+fmtTime(a.at)+'</td>'+
        '<td><span class="pill '+(crit?'banned':'pending')+'">'+(crit?'حرج':'تنبيه')+'</span> '+esc(a.body||a.title||'')+'</td>'+
        '<td class="u-name">'+esc(a.userName||a.userId||'—')+'<div class="u-mail">'+esc(a.userEmail||'')+'</div></td>'+
        '<td style="direction:ltr;text-align:right;font-weight:800;color:var(--down,#e2574a)">'+fmtUsd(a.usd)+'</td>'+
        '<td>'+(a.read?'':'<span class="pill banned">جديد</span>')+'</td></tr>';
    }).join('')+'</tbody></table>';
}
async function markAdminAlertsRead(){try{await api('/api/admin/admin-alerts/read',{method:'POST',body:JSON.stringify({})});AA_LAST_UNREAD=0;loadAdminAlerts();}catch(e){}}
/* ---- لوحة السيولة اليومية ---- */
async function loadDaily(){
  try{
    var days=Number((($('dailyRange')||{}).value)||14);
    var d=await api('/api/admin/liquidity/daily?days='+days);
    var t=d.today||{};
    $('dInToday').textContent=fmtUsd(t.inUsd);
    $('dOutToday').textContent=fmtUsd(t.outUsd);
    var net=$('dNetToday');net.textContent=(t.netUsd>=0?'+':'')+fmtUsd(Math.abs(t.netUsd));net.style.color=t.netUsd>=0?'var(--up,#3fb68b)':'var(--down,#e2574a)';
    $('dCntToday').textContent=(Number(t.deposits)||0)+(Number(t.withdrawals)||0);
    renderDailyChart(d.series||[]);
  }catch(e){var el=$('dailyChart');if(el)el.innerHTML='<div class="empty">تعذّر جلب الإحصائيات</div>';}
}
/* رسم أعمدة بـ SVG خالص (داخل/خارج لكل يوم) — بلا أي مكتبة */
function renderDailyChart(series){
  var el=$('dailyChart');if(!el)return;
  if(!series.length){el.innerHTML='<div class="empty">لا توجد بيانات</div>';return;}
  var W=Math.max(series.length*54+60,520),H=240,padT=16,padB=46,padL=52,padR=12;
  var plotH=H-padT-padB,plotW=W-padL-padR;
  var maxV=0;series.forEach(function(b){maxV=Math.max(maxV,b.inUsd,b.outUsd);});
  if(maxV<=0)maxV=1;
  var slot=plotW/series.length,bw=Math.min(slot*0.34,20);
  var g='';
  for(var i=0;i<=4;i++){var gy=padT+plotH*i/4;var val=maxV*(1-i/4);g+='<line x1="'+padL+'" y1="'+gy.toFixed(1)+'" x2="'+(W-padR)+'" y2="'+gy.toFixed(1)+'" stroke="var(--border)" stroke-width="1"/>'+'<text x="'+(padL-6)+'" y="'+(gy+3).toFixed(1)+'" text-anchor="end" fill="var(--muted)" font-size="9">'+shortUsd(val)+'</text>';}
  var bars='';
  series.forEach(function(b,i){
    var cx=padL+slot*i+slot/2;
    var hin=b.inUsd/maxV*plotH,hout=b.outUsd/maxV*plotH;
    var xin=cx-bw-1,xout=cx+1;
    bars+='<rect x="'+xin.toFixed(1)+'" y="'+(padT+plotH-hin).toFixed(1)+'" width="'+bw.toFixed(1)+'" height="'+hin.toFixed(1)+'" rx="2" fill="#3fb68b"><title>'+esc(b.date)+' — داخل '+fmtUsd(b.inUsd)+'</title></rect>';
    bars+='<rect x="'+xout.toFixed(1)+'" y="'+(padT+plotH-hout).toFixed(1)+'" width="'+bw.toFixed(1)+'" height="'+hout.toFixed(1)+'" rx="2" fill="#e2574a"><title>'+esc(b.date)+' — خارج '+fmtUsd(b.outUsd)+'</title></rect>';
    var lbl=b.date.slice(5);
    bars+='<text x="'+cx.toFixed(1)+'" y="'+(H-padB+16)+'" text-anchor="middle" fill="var(--muted)" font-size="9" transform="rotate(0 '+cx.toFixed(1)+' '+(H-padB+16)+')">'+lbl+'</text>';
  });
  el.innerHTML='<svg width="'+W+'" height="'+H+'" viewBox="0 0 '+W+' '+H+'" role="img" aria-label="السيولة اليومية">'+g+bars+'</svg>'+
    '<div style="display:flex;gap:16px;font-size:12px;color:var(--muted);padding:4px 2px"><span><span style="display:inline-block;width:10px;height:10px;border-radius:2px;background:#3fb68b;margin-inline-end:5px"></span>داخل (إيداع/ربح)</span><span><span style="display:inline-block;width:10px;height:10px;border-radius:2px;background:#e2574a;margin-inline-end:5px"></span>خارج (سحب/خسارة)</span></div>';
}
function shortUsd(n){n=Number(n)||0;if(n>=1e6)return '$'+(n/1e6).toFixed(1)+'M';if(n>=1e3)return '$'+(n/1e3).toFixed(1)+'k';return '$'+n.toFixed(0);}
/* Read-only wallet fee dashboard, separate from the existing trading-fee account. */
let walletFeeDashboard;
async function walletReportApi(path){const c=new AbortController(),timer=setTimeout(()=>c.abort(),12000);try{return await api(path,{cache:'no-store',signal:c.signal});}finally{clearTimeout(timer);}}
function loadWalletFeeDashboard(){if(!walletFeeDashboard)walletFeeDashboard=WalletOperationView.create($('walletFeeDashboard'),{admin:true,api:walletReportApi});return walletFeeDashboard.refresh();}
$('walletFeesNav').addEventListener('click',()=>nav('wallet-fees'));
$('walletFeesNav').addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();nav('wallet-fees');}});
// Wallet-fee refresh is managed by ADMIN_LIVE (keeps current filters and page).

/* ---- platform commission (trading-fee revenue) ---- */
function comSrc(s){return ({spot:'سبوت',futures:'عقود',trade:'تداول',withdraw:'سحب'})[s]||esc(s||'تداول');}
async function loadCommission(){
  try{const d=await api('/api/admin/commission');
    $('stComUsd').textContent=fmtUsd(d.totalUsd||0);
    $('stComCount').textContent=d.count||0;
    $('stComUsdt').textContent=fmtAmt((d.totals||{}).USDT||0);
    const es=d.entries||[];
    if(!es.length){$('comTable').innerHTML='<div class="empty">لا توجد عمولات محصّلة بعد</div>';return;}
    $('comTable').innerHTML='<table><thead><tr><th>المستخدم</th><th>المصدر</th><th>العمولة</th><th>التاريخ</th></tr></thead><tbody>'+
      es.map(r=>'<tr><td class="u-name">'+esc(r.userName||'-')+'</td><td>'+comSrc(r.source)+'</td><td style="font-weight:800;direction:ltr;text-align:right;color:var(--gold1)">+'+fmtAmt(r.amount)+' '+esc(r.currency||'USDT')+'</td><td style="color:var(--muted)">'+fmtTime(r.at)+'</td></tr>').join('')+'</tbody></table>';
  }catch(e){}
}
async function withdrawCommission(){
  const v=($('comUid').value||'').trim();
  if(!v){toast('أدخل UID أو البريد');return;}
  const body=v.indexOf('@')>=0?{email:v}:{uid:v};
  try{const d=await api('/api/admin/commission/withdraw',{method:'POST',body:JSON.stringify(body)});
    toast('تم سحب العمولات ('+fmtUsd(d.totalUsd||0)+') إلى '+((d.account&&d.account.name)||v));
    $('comUid').value='';loadCommission();
    if($('pg-liquidity').classList.contains('on')){loadLiquidity();loadAudit();}
  }catch(e){toast('تعذّر السحب — تأكد من الحساب ووجود رصيد عمولات');}
}
/* ---- financial transactions ledger ---- */
let FINTX=[];
function fmtAmt(n){n=Number(n)||0;return n.toLocaleString('en-US',{maximumFractionDigits:8});}
function txLabel(t){return ({admin_credit:'شحن إدارة',admin_debit:'خصم إدارة',transfer_in:'تحويل وارد',transfer_out:'تحويل صادر'})[t]||t;}
function txSign(t){return (t==='transfer_out'||t==='admin_debit')?'-':'+';}
function txColor(t){return (t==='transfer_out'||t==='admin_debit')?'var(--red,#f6465d)':'var(--green,#0ecb81)';}
async function loadFinance(){
  try{const d=await api('/api/admin/transactions');FINTX=d.transactions||[];renderFinance();}catch(e){}
}
function renderFinance(){
  const q=($('finSearch').value||'').trim().toLowerCase();
  let rows=FINTX;
  if(q)rows=rows.filter(r=>((r.userName||'')+' '+(r.userEmail||'')).toLowerCase().indexOf(q)>=0);
  if(!rows.length){$('finTable').innerHTML='<div class="empty">لا توجد عمليات</div>';return;}
  $('finTable').innerHTML='<table><thead><tr><th>المستخدم</th><th>البريد</th><th>النوع</th><th>المبلغ</th><th>الطرف الآخر</th><th>التاريخ</th></tr></thead><tbody>'+
    rows.map(r=>'<tr><td class="u-name">'+esc(r.userName||'-')+'</td><td class="u-mail">'+esc(r.userEmail||'-')+'</td><td>'+esc(txLabel(r.type))+'</td><td style="font-weight:800;direction:ltr;text-align:right;color:'+txColor(r.type)+'">'+txSign(r.type)+fmtAmt(r.amount)+' '+esc(r.currency||'USDT')+'</td><td style="color:var(--muted)">'+esc(r.counterparty||'-')+'</td><td style="color:var(--muted)">'+fmtTime(r.at)+'</td></tr>').join('')+'</tbody></table>';
}

/* ---- الإيداعات والسحوبات اللحظية (money flow) ---- */
var MF_ROWS=[],MF_FILTER='';
function mfFilter(f){MF_FILTER=f;document.querySelectorAll('#mfTabs .tab').forEach(function(t){t.classList.toggle('on',t.dataset.f===f);});renderMoneyFlow();}
async function loadMoneyFlow(){
  try{const d=await api('/api/admin/money-flow');MF_ROWS=d.rows||[];var s=d.summary||{};
    $('mfDeposits').textContent=s.deposits||0;
    $('mfWithdrawals').textContent=s.withdrawals||0;
    $('mfDelivered').textContent=s.delivered||0;
    $('mfUndelivered').textContent=s.undelivered||0;
    renderMoneyFlow();
  }catch(e){}
}
function mfTypeBadge(t){
  if(t==='withdraw')return '<span class="pill rejected">↑ سحب</span>';
  if(t==='admin_credit')return '<span class="pill pending">↓ شحن إدارة</span>';
  return '<span class="pill approved">↓ إيداع</span>';
}
function mfStatus(r){
  if(r.type==='withdraw')return r.delivered?'<span class="pill approved">✓ وصلت</span>':'<span class="pill pending">⦿ قيد المعالجة</span>';
  return '<span class="pill approved">✓ تمّت</span>';
}
function renderMoneyFlow(){
  var q=($('mfSearch').value||'').trim().toLowerCase();
  var rows=MF_ROWS;
  if(MF_FILTER==='withdraw')rows=rows.filter(function(r){return r.type==='withdraw';});
  else if(MF_FILTER==='deposit')rows=rows.filter(function(r){return r.type!=='withdraw';});
  if(q)rows=rows.filter(function(r){return ((r.fromName||'')+' '+(r.fromEmail||'')+' '+(r.toName||'')+' '+(r.toEmail||'')+' '+(r.address||'')).toLowerCase().indexOf(q)>=0;});
  if(!rows.length){$('mfTable').innerHTML='<div class="empty">لا توجد عمليات</div>';return;}
  $('mfTable').innerHTML='<table><thead><tr><th>النوع</th><th>المبلغ</th><th>من</th><th>إلى</th><th>الحالة</th><th>التاريخ</th></tr></thead><tbody>'+
    rows.map(function(r){
      var isW=r.type==='withdraw';
      var amtColor=isW?'var(--red)':'var(--green)';
      var sign=isW?'-':'+';
      var from=esc(r.fromName||r.fromEmail||(isW?'—':(r.detail||'—')));
      var to=esc(r.toName||r.toEmail||r.address||'—');
      return '<tr><td>'+mfTypeBadge(r.type)+'</td>'+
        '<td style="font-weight:800;direction:ltr;text-align:right;color:'+amtColor+'">'+sign+fmtAmt(r.amount)+' '+esc(r.currency||'USDT')+'</td>'+
        '<td class="u-name">'+from+(r.fromEmail&&r.fromName?('<div class="u-mail">'+esc(r.fromEmail)+'</div>'):'')+'</td>'+
        '<td class="u-name">'+to+(r.toEmail&&r.toName?('<div class="u-mail">'+esc(r.toEmail)+'</div>'):(r.address?('<div class="u-mail">'+esc(r.address)+'</div>'):''))+'</td>'+
        '<td>'+mfStatus(r)+'</td>'+
        '<td style="color:var(--muted)">'+fmtTime(r.at)+'</td></tr>';
    }).join('')+'</tbody></table>';
}
/* ---- admin activity log ---- */
function logLabel(a){return ({credit:'شحن رصيد',balance_adjust:'تعديل رصيد',notify:'إرسال إشعار',ban:'حظر حساب',unban:'رفع الحظر',ban_temp:'حظر مؤقّت',freeze:'تجميد رصيد',unfreeze:'فك تجميد'})[a]||a;}
/* ===== علامة التوثيق: قائمة الحسابات + منح/سحب ===== */
function vfyChip(t,good){return '<span style="display:inline-block;padding:2px 8px;border-radius:8px;font-size:11.5px;font-weight:800;border:1px solid '+(good?'rgba(14,203,129,.45)':'rgba(246,70,93,.45)')+';color:'+(good?'var(--green)':'var(--red)')+';background:'+(good?'rgba(14,203,129,.08)':'rgba(246,70,93,.08)')+'">'+t+'</span>';}
async function loadVerifyUsers(){
  var box=$('vfyList');if(!box)return;
  var q=($('vfyQ')&&$('vfyQ').value||'').trim();
  box.innerHTML='<div class="empty">…جارٍ التحميل</div>';
  try{
    var d=await api('/api/admin/verify/users?limit=60'+(q?('&q='+encodeURIComponent(q)):''));
    var us=d.users||[];
    if(!us.length){box.innerHTML='<div class="empty">لا نتائج</div>';return;}
    box.innerHTML='<table><thead><tr><th>الحساب</th><th>النشاط</th><th>الشروط</th><th>العلامة</th><th></th></tr></thead><tbody>'+
      us.map(function(u){
        var name=esc(u.name||u.username||(u.email||'').split('@')[0]);
        var isG=u.verified_kind==='gold', isB=u.verified_kind==='blue'&&Number(u.verified)===1;
        var badge=isG?'<span style="color:var(--gold2);font-weight:900">ذهبي ●</span>':(isB?'<span style="color:#1d9bf0;font-weight:900">أزرق ●</span>':'<span class="u-mail">بلا علامة</span>');
        var met=(u.status==='approved'?'KYC ✓':'KYC ✗');
        var cl=(u.checks&&u.checks.blue)||[];
        var fails=cl.filter(function(c){return !c.ok;}).map(function(c){return c.label+': '+c.val+'/'+c.need;});
        return '<tr><td class="u-name">'+name+'<div class="u-mail">'+esc(u.email||'')+' · UID '+u.id+'</div></td>'+
          '<td style="font-size:12px;color:var(--muted);line-height:1.9">'+met+' · '+Number(u.age_days||0)+' يوم<br>📝 '+Number(u.posts||0)+' · 👥 '+Number(u.followers||0)+' · ❤ '+Number(u.likes||0)+' · ⚠ '+Number(u.bad_reports||0)+'</td>'+
          '<td style="max-width:260px">'+(u.eligible_gold?vfyChip('مؤهّل للذهبي',1):(u.eligible_blue?vfyChip('مؤهّل للأزرق',1):vfyChip('ناقص',0)+'<div class="u-mail" style="margin-top:4px">'+esc(fails.slice(0,3).join(' · '))+'</div>'))+'</td>'+
          '<td>'+badge+'</td>'+
          '<td style="text-align:end;white-space:nowrap">'+
            '<button class="btn ghost sm" data-uid="'+u.id+'" data-kind="blue" data-ok="'+(u.eligible_blue?1:0)+'">أزرق</button> '+
            '<button class="btn ghost sm" data-uid="'+u.id+'" data-kind="gold" data-ok="'+(u.eligible_gold?1:0)+'">ذهبي</button> '+
            (Number(u.verified)===1?'<button class="btn ghost sm" style="color:var(--red);border-color:rgba(246,70,93,.4)" data-uid="'+u.id+'" data-kind="none" data-ok="1">سحب</button>':'')+
          '</td></tr>';
      }).join('')+'</tbody></table>';
  }catch(e){box.innerHTML='<div class="empty">تعذّر تحميل الحسابات — تحقّق من الصلاحية</div>';}
}
async function setVerify(uid,kind,btn,ok){
  var force=false;
  if(kind!=='none'&&!ok){
    if(!confirm('هذا الحساب ما استوفى كل الشروط.\nهل تريد منح العلامة كاستثناء يدوي؟')) { if(btn){btn.disabled=false;} return; }
    force=true;
  }
  if(kind==='none'&&!confirm('سحب علامة التوثيق عن هذا الحساب؟'))return;
  if(btn){btn.disabled=true;btn.textContent='…';}
  try{await api('/api/admin/verify/set',{method:'POST',body:JSON.stringify({user_id:uid,kind:kind,force:force})});toast(kind==='none'?'تم سحب العلامة':'تم منح العلامة ✓');loadVerifyUsers();}
  catch(e){toast('تعذّر تنفيذ الطلب');if(btn){btn.disabled=false;btn.textContent=kind==='none'?'سحب':(kind==='gold'?'ذهبي':'أزرق');}}
}
window.loadVerifyUsers=loadVerifyUsers;window.setVerify=setVerify;
document.addEventListener('click',function(e){
  var b=e.target&&e.target.closest?e.target.closest('#vfyList button[data-kind]'):null;if(!b)return;
  setVerify(Number(b.getAttribute('data-uid')),b.getAttribute('data-kind'),b,Number(b.getAttribute('data-ok'))===1);
});
/* ===== إشراف منشورات السكوير ===== */
/* ===== نشر باسم المنصة (Apex Official) ===== */
var OF_IMG='';
function officialPreview(){
  var t=($('ofText')&&$('ofText').value||'').trim();
  var k=$('ofKind')?$('ofKind').value:'news';
  var lbl={news:'خبر',analysis:'تحليل',ads:'إعلان'}[k]||'خبر';
  var box=$('ofPrev');if(!box)return;
  box.innerHTML='<div style="margin-top:4px;padding:12px;border:1px solid var(--border);border-radius:12px;background:var(--panel2)">'+
    '<div style="display:flex;align-items:center;gap:8px"><span style="width:34px;height:34px;border-radius:50%;background:linear-gradient(135deg,var(--gold1),var(--gold2));color:#231a02;display:flex;align-items:center;justify-content:center;font-weight:900">A</span>'+
    '<b style="display:flex;align-items:center;gap:5px">Apex Official <svg viewBox="0 0 24 24" width="14" height="14"><circle cx="12" cy="12" r="10" fill="#1d9bf0"/><path d="M7.1 12.4l3.1 3.2 6.6-6.8" fill="none" stroke="#fff" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/></svg></b></div>'+
    '<div style="margin-top:8px;font-size:13px;line-height:1.75;white-space:pre-wrap">'+(t?esc(t):'<span style="color:var(--muted)">اكتب النص لتراه هنا…</span>')+'</div></div>';
}
function bindOfficialUI(){
  var f=$('ofImg');
  if(f)f.addEventListener('change',function(){
    OF_IMG='';
    var n=$('ofImgName');
    var file=this.files&&this.files[0];
    if(!file){if(n)n.textContent='لا صورة';return;}
    if(file.size>1500000){toast('الصورة كبيرة — اختر صورة أصغر من 1.5MB');this.value='';if(n)n.textContent='لا صورة';return;}
    var rd=new FileReader();
    rd.onload=function(){OF_IMG=String(rd.result||'');if(n)n.textContent=file.name;};
    rd.readAsDataURL(file);
  });
  var t=$('ofText'),k=$('ofKind');
  if(t)t.addEventListener('input',officialPreview);
  if(k)k.addEventListener('change',officialPreview);
  officialPreview();
}
async function publishOfficial(){
  var t=($('ofText')&&$('ofText').value||'').trim();
  if(!t){toast('اكتب نص الخبر أولاً');return;}
  var btn=$('ofPub');if(btn){btn.disabled=true;btn.textContent='…';}
  try{
    var body={content:t,kind:($('ofKind')?$('ofKind').value:'news'),symbol:($('ofSym')?$('ofSym').value.trim():''),image:OF_IMG};
    await api('/api/admin/square/official',{method:'POST',body:JSON.stringify(body)});
    toast('نُشر الخبر باسم المنصة ✓ بعلامة التوثيق الزرقاء');
    if($('ofText'))$('ofText').value='';
    if($('ofSym'))$('ofSym').value='';
    OF_IMG='';if($('ofImg'))$('ofImg').value='';
    if($('ofImgName'))$('ofImgName').textContent='لا صورة';
    officialPreview();loadSquarePosts();
  }catch(e){toast('تعذّر النشر — تحقّق من الصلاحية');}
  if(btn){btn.disabled=false;btn.textContent='نشر الآن';}
}
async function adminRestorePost(id,btn){
  if(btn){btn.disabled=true;btn.textContent='…';}
  try{await api('/api/admin/square/posts/'+id+'/restore',{method:'POST'});toast('استُعيد المنشور ✓');loadSquarePosts();}
  catch(e){toast('تعذّر الاستعادة');if(btn){btn.disabled=false;btn.textContent='استعادة';}}
}
window.publishOfficial=publishOfficial;window.adminRestorePost=adminRestorePost;window.bindOfficialUI=bindOfficialUI;
/* ===== إشراف منشورات السكوير ===== */
async function loadSquarePosts(){
  var box=$('squareTable'); if(!box)return;
  var q=($('sqQ')&&$('sqQ').value||'').trim();
  box.innerHTML='<div class="empty">…جارٍ التحميل</div>';
  try{
    var d=await api('/api/admin/square/posts?limit=100'+(q?('&q='+encodeURIComponent(q)):''));
    var posts=d.posts||[];
    if($('sqTotal'))$('sqTotal').textContent=fmtNum(d.total||0);
    if($('sqToday'))$('sqToday').textContent=fmtNum(d.today||0);
    if(!posts.length){box.innerHTML='<div class="empty">لا منشورات'+(q?' تطابق البحث':'')+'</div>';return;}
    box.innerHTML='<table><thead><tr><th>الكاتب</th><th>المنشور</th><th>التفاعل</th><th>التاريخ</th><th></th></tr></thead><tbody>'+
      posts.map(function(p){
        var txt=String(p.content||'').slice(0,110);
        if(String(p.content||'').length>110)txt+='…';
        var media=(p.has_video?' 🎬':(p.has_image?' 🖼️':''));
        var isOff=Number(p.user_id)===0;
        var del=Number(p.deleted_at||0)>0;
        return '<tr'+(del?' style="opacity:.55"':'')+'><td class="u-name">'+esc(p.author||'-')+(isOff?' <span style="display:inline-flex;align-items:center;gap:3px;color:#1d9bf0"><svg viewBox="0 0 24 24" width="12" height="12"><circle cx="12" cy="12" r="10" fill="#1d9bf0"/><path d="M7.1 12.4l3.1 3.2 6.6-6.8" fill="none" stroke="#fff" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/></svg>رسمي</span>':'')+'<div class="u-mail">UID '+esc(p.user_id)+(del?' · محذوف (محفوظ)':'')+'</div></td>'+
          '<td style="max-width:420px"><div style="line-height:1.6">'+esc(txt)+media+'</div>'+
            (p.tag?'<span class="pill approved" style="margin-top:5px">$'+esc(p.tag)+'</span>':'')+'</td>'+
          '<td style="direction:ltr;text-align:right;color:var(--muted)">❤ '+fmtNum(p.likes||0)+' · 💬 '+fmtNum(p.comments||0)+' · 👁 '+fmtNum(p.views||0)+'</td>'+
          '<td style="color:var(--muted);white-space:nowrap">'+fmtTime(p.created_at)+'</td>'+
          '<td style="text-align:end">'+(del?'<button class="btn ghost sm" data-admin-click="adminRestorePost('+p.id+',this)">استعادة</button>':'<button class="btn ghost sm" style="color:var(--red);border-color:rgba(246,70,93,.4)" data-admin-click="adminDelPost('+p.id+',this)">إخفاء</button>')+'</td></tr>';
      }).join('')+'</tbody></table>';
  }catch(e){
    box.innerHTML='<div class="empty">تعذّر تحميل المنشورات — تحقّق من الصلاحية أو أعد المحاولة</div>';
  }
}
async function adminDelPost(id,btn){
  if(!confirm('إخفاء المنشور #'+id+' من التغذية؟\nلن يُحذف من قاعدة البيانات — التفاعلات محفوظة وتقدر تستعيده.'))return;
  if(btn){btn.disabled=true;btn.textContent='…';}
  try{
    await api('/api/square/posts/'+id,{method:'DELETE'});
    toast('تم إخفاء المنشور — محفوظ في القاعدة');
    loadSquarePosts();
  }catch(e){
    toast('تعذّر الحذف'+(e&&e.message==='not_found'?' — المنشور محذوف مسبقاً':''));
    if(btn){btn.disabled=false;btn.textContent='حذف';}
  }
}
window.adminDelPost=adminDelPost;
/* ===== بلاغات السكوير + الحظر النهائي ===== */
var REP_REASON_AR={spam:'إزعاج/سبام',abuse:'إساءة',scam:'احتيال',nudity:'محتوى غير لائق',misinfo:'مضلّل',other:'آخر'};
async function loadReports(){
  var box=$('reportsTable'); if(!box)return;
  box.innerHTML='<div class="empty">…جارٍ التحميل</div>';
  try{
    var all=($('repAll')&&$('repAll').checked)?'&status=all':'';
    var d=await api('/api/admin/square/reports?limit=100'+all);
    var posts=d.posts||[];
    if($('repOpen'))$('repOpen').textContent=fmtNum(d.openReports||0);
    if($('repPosts'))$('repPosts').textContent=fmtNum(posts.length);
    if($('badgeRep')){var n=Number(d.openReports||0);$('badgeRep').textContent=n?String(n):'';$('badgeRep').style.display=n?'':'none';}
    if(!posts.length){box.innerHTML='<div class="empty">لا بلاغات — كل شيء نظيف ✓</div>';return;}
    box.innerHTML='<table><thead><tr><th>المنشور</th><th>الكاتب</th><th>البلاغات</th><th>الأسباب</th><th>آخر بلاغ</th><th></th></tr></thead><tbody>'+
      posts.map(function(p){
        var txt=String(p.content||'').slice(0,90); if(String(p.content||'').length>90)txt+='…';
        var rs=(p.reasons||[]).map(function(r){return '<span class="pill pending" style="margin:2px">'+esc(REP_REASON_AR[r.reason]||r.reason)+' '+r.n+'</span>';}).join('');
        var open=Number(p.open_reports||0);
        return '<tr><td style="max-width:320px;line-height:1.6">'+esc(txt)+'<div class="u-mail">#'+p.id+' · ❤ '+fmtNum(p.likes||0)+' · 👁 '+fmtNum(p.views||0)+'</div></td>'+
          '<td class="u-name">'+esc(p.author||'-')+'<div class="u-mail">UID '+esc(p.user_id)+'</div></td>'+
          '<td style="font-weight:800;color:'+(open?'var(--red)':'var(--muted)')+'">'+fmtNum(p.reports||0)+(open?('<div class="u-mail">مفتوح '+open+'</div>'):'<div class="u-mail">مُعالَج</div>')+'</td>'+
          '<td>'+rs+'</td>'+
          '<td style="color:var(--muted);white-space:nowrap">'+fmtTime(p.last_report||p.created_at)+'</td>'+
          '<td class="acts">'+
            '<button class="btn ghost sm" style="color:var(--red);border-color:rgba(246,70,93,.4)" data-admin-click="adminDelPost('+p.id+',this);setTimeout(loadReports,600)">حذف المنشور</button>'+
            '<button class="btn ghost sm" data-admin-click="markHandled('+p.id+',this)">✓ تمت المعالجة</button>'+
            '<button class="btn red sm" data-admin-click="banPermanent('+p.user_id+','+jsq(p.author==null?'':p.author)+',this)">🚫 حظر نهائي</button>'+
          '</td></tr>';
      }).join('')+'</tbody></table>';
  }catch(e){box.innerHTML='<div class="empty">تعذّر تحميل البلاغات — تحقّق من الصلاحية</div>';}
}
async function markHandled(id,btn){
  if(btn){btn.disabled=true;btn.textContent='…';}
  try{await api('/api/admin/square/posts/'+id+'/reports-handled',{method:'POST'});toast('عُلِّمت البلاغات كمعالجة ✓');loadReports();}
  catch(e){toast('تعذّر التنفيذ');if(btn){btn.disabled=false;btn.textContent='✓ تمت المعالجة';}}
}
async function banPermanent(uid,name,btn){
  if(!confirm('حظر نهائي للمستخدم «'+(name||uid)+'»؟\nسيُمنع من الدخول والتداول والنشر فوراً، وتُغلق جلساته الحالية، وتُعلَّم بلاغاته كمعالجة.'))return;
  var reason=prompt('سبب الحظر النهائي (يظهر للمستخدم):','مخالفة سياسة المحتوى');
  if(reason===null)return;
  if(btn){btn.disabled=true;btn.textContent='…';}
  try{await api('/api/admin/square/users/'+uid+'/ban-permanent',{method:'POST',body:JSON.stringify({reason:reason||''})});
    toast('تم الحظر النهائي 🚫');loadReports();if($('pg-users').classList.contains('on'))loadUsers();}
  catch(e){toast('تعذّر الحظر');if(btn){btn.disabled=false;btn.textContent='🚫 حظر نهائي';}}
}
window.loadReports=loadReports;window.markHandled=markHandled;window.banPermanent=banPermanent;
async function loadLogs(){
  try{const d=await api('/api/admin/logs');const logs=d.logs||[];
    if(!logs.length){$('logsTable').innerHTML='<div class="empty">لا توجد عمليات مسجّلة</div>';return;}
    $('logsTable').innerHTML='<table><thead><tr><th>الأدمن</th><th>العملية</th><th>الحساب المستهدف</th><th>المبلغ</th><th>ملاحظة</th><th>التاريخ</th></tr></thead><tbody>'+
      logs.map(l=>'<tr><td class="u-name">'+esc(l.admin||'admin')+'</td><td>'+esc(logLabel(l.action))+'</td><td class="u-mail">'+esc(l.targetName||l.targetEmail||'-')+'</td><td style="font-weight:800;direction:ltr;text-align:right;color:var(--gold1)">'+(l.amount!=null?(fmtAmt(l.amount)+' '+esc(l.currency||'')):'-')+'</td><td style="color:var(--muted)">'+esc(l.note||'-')+'</td><td style="color:var(--muted)">'+fmtTime(l.at)+'</td></tr>').join('')+'</tbody></table>';
  }catch(e){}
}

/* ---- سجل الأمان: محاولات التلاعب بالرصيد ---- */
var SEC_FILTER='';
/* ترجمة نوع الحدث إلى وصف عربي مختصر */
function secKind(k){return ({below_zero_apply:'خصم يتجاوز الرصيد (محفظة)',below_zero_market:'أمر سوق يتجاوز الرصيد',below_zero_transfer:'تحويل يتجاوز الرصيد',order_fill_below_zero:'فشل تنفيذ أمر معلّق (رصيد)',invalid_delta:'قيم تعديل غير صالحة',symbol_mismatch:'زوج غير متطابق',oversize_order:'أمر بقيمة ضخمة',bad_fee:'رسوم مزيفة'})[k]||esc(k||'-');}
function secSevPill(s){if(s==='critical')return '<span class="pill banned">خطيرة</span>';if(s==='info')return '<span class="pill approved">معلومة</span>';return '<span class="pill pending">تحذير</span>';}
function secMeta(m){if(!m||typeof m!=='object')return '-';try{var s=JSON.stringify(m);if(s.length>160)s=s.slice(0,160)+'…';return '<span style="direction:ltr;display:inline-block;color:var(--muted);font-size:12px">'+esc(s)+'</span>';}catch(e){return '-';}}
function secFilter(f){SEC_FILTER=f;document.querySelectorAll('#secTabs .tab').forEach(function(t){t.classList.toggle('on',t.dataset.f===f);});loadSecurity();}
async function loadSecurity(){
  try{const q=SEC_FILTER?('?severity='+encodeURIComponent(SEC_FILTER)):'';const d=await api('/api/admin/security-logs'+q);
    const sm=d.summary||{};const logs=d.logs||[];
    $('stSecCrit').textContent=sm.critical||0;
    $('stSecWarn').textContent=sm.warning||0;
    $('stSec24').textContent=sm.last24h||0;
    $('stSecTotal').textContent=sm.total||0;
    const b=$('badgeSec');if(b){b.textContent=sm.critical||0;b.classList.toggle('on',(sm.critical||0)>0);}
    if(!logs.length){$('secTable').innerHTML='<div class="empty">لا توجد محاولات مسجّلة — الأرصدة سليمة كلها</div>';return;}
    $('secTable').innerHTML='<table><thead><tr><th>الخطورة</th><th>الحدث</th><th>الحساب</th><th>IP</th><th>التفاصيل</th><th>التاريخ</th></tr></thead><tbody>'+
      logs.map(l=>'<tr><td>'+secSevPill(l.severity)+'</td><td style="font-weight:700">'+secKind(l.kind)+'<div class="u-mail">'+esc(l.detail||'')+'</div></td><td class="u-name">'+esc(l.userName||l.userEmail||l.uid||l.userId||'—')+(l.userEmail?('<div class="u-mail">'+esc(l.userEmail)+'</div>'):'')+'</td><td style="direction:ltr;color:var(--muted)">'+esc(l.ip||'-')+'</td><td>'+secMeta(l.meta)+'</td><td style="color:var(--muted)">'+fmtTime(l.at)+'</td></tr>').join('')+'</tbody></table>';
  }catch(e){}
}
/* ---- support chat ---- */
async function loadChats(){
  try{const {chats}=await api('/api/admin/chats');CHATS=chats;
    if(!chats.length){$('chatList').innerHTML='<div class="empty">لا توجد محادثات</div>';return;}
    $('chatList').innerHTML=chats.map(c=>'<div class="ci'+(CURCHAT===c.userId?' on':'')+'" data-admin-click="openChat('+jsq(c.userId)+')"><div class="top"><span class="nm">'+esc(c.name)+'</span>'+(c.unread>0?'<span class="un">'+c.unread+'</span>':'')+'</div><div class="pv">'+(c.last.from==='admin'?'أنت: ':'')+esc(c.last.text)+'</div></div>').join('');
  }catch(e){}
}
async function openChat(userId){
  CURCHAT=userId;
  const c=CHATS.find(x=>x.userId===userId);
  $('chatHead').innerHTML=c?esc(c.name)+' <span>('+esc(c.email)+' · UID '+esc(c.uid)+')</span>':'محادثة';
  $('chatInputWrap').style.display='flex';
  document.querySelectorAll('.ci').forEach(el=>el.classList.remove('on'));
  await renderChat();refreshStats();
}
async function renderChat(){
  if(!CURCHAT)return;
  try{const {messages}=await api('/api/admin/chats/'+CURCHAT);
    if(!messages.length){$('chatBody').innerHTML='<div class="chat-empty">لا رسائل بعد</div>';return;}
    $('chatBody').innerHTML=messages.map(m=>'<div class="bub '+(m.from==='admin'?'admin':'user')+'">'+esc(m.text)+'<span class="tm">'+fmtTime(m.at)+'</span></div>').join('');
    $('chatBody').scrollTop=$('chatBody').scrollHeight;
  }catch(e){}
}
async function sendReply(){
  const inp=$('chatInput'),text=inp.value.trim();
  if(!text||!CURCHAT)return;
  inp.value='';
  try{await api('/api/admin/chats/'+CURCHAT+'/reply',{method:'POST',body:JSON.stringify({text})});await renderChat();loadChats();}catch(e){toast('تعذّر الإرسال');inp.value=text;}
}
$('chatInput').addEventListener('keydown',e=>{if(e.key==='Enter')sendReply();});

/* ---- boot ---- */
if(TOKEN){startApp();}else{$('loginWrap').style.display='flex';}
