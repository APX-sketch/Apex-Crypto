/* Wallet application: original authenticated financial logic retained. */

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
 function renderMetrics(d){metrics.replaceChildren();const count=el('div',undefined,'woh-stat');count.append(el('span','عدد العمليات في النتائج'),el('b',String(d.total)),el('small','الرسوم: 0.5% من المبلغ'));metrics.append(count);
  const groups=new Map();for(const r of d.summary||[]){if(!groups.has(r.currency))groups.set(r.currency,[]);groups.get(r.currency).push(r);}for(const [currency,rows] of groups){const card=el('div',undefined,'woh-stat');card.append(el('span','الرسوم المحصّلة في النتائج'),el('b',decimal(total(rows.map(r=>r.amount)))+' '+currency));for(const r of rows)card.append(el('small',kind(r.kind)+': '+decimal(r.amount)+' '+currency+' · '+r.operations+' عملية'));metrics.append(card);}
  if(!groups.size){const card=el('div',undefined,'woh-stat');card.append(el('span','الرسوم في النتائج'),el('b','لا توجد رسوم محصّلة'));metrics.append(card);}
  const all=el('div',undefined,'woh-alltime');all.append(el('b','إجمالي الرسوم المسجّلة منذ تفعيل النظام (بدون فلاتر)'));for(const r of d.fees||[])pair(all,r.currency,decimal(r.amount)+' '+r.currency);if(!d.fees?.length)all.append(el('p','لا توجد رسوم محصّلة بعد'));metrics.append(all);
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

(function(){
  try{
    var s=JSON.parse(localStorage.getItem('skygo_session')||'null');
    if(!s||!s.email){location.replace('login.html?next=wallet.html');}
  }catch(e){location.replace('login.html');}
})();

/* WALLET_PRO_UI: currency URL, chart, server-backed operations and withdrawal modal. */
(function(){'use strict';
let coin=String(new URLSearchParams(location.search).get('coin')||'').toUpperCase(),valid=x=>/^[A-Z0-9]{2,12}$/.test(x);
let detailTimer=null,canLeave=()=>true;
function closeDetail(){if(!canLeave()){toast('تحقق من العملية الجارية قبل تبديل العملة.');return false;}if(detailTimer)clearInterval(detailTimer);detailTimer=null;document.getElementById('walletCurrencyPage')?.remove();document.body.classList.remove('wp-currency-open');document.body.style.overflow='';return true;}
function navigate(c,push=true){if(!valid(c)||!closeDetail())return;coin=c;if(push)history.pushState({coin:c},'', 'wallet.html?coin='+encodeURIComponent(c));start();}
window.openWalletCurrency=navigate;
document.addEventListener('click',e=>{const row=e.target.closest?.('#ovList .row[data-c],#balList .row[data-c]');if(!row)return;const c=String(row.dataset.c||'').toUpperCase();if(!valid(c))return;e.preventDefault();e.stopPropagation();navigate(c);},true);
document.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){const row=e.target.closest?.('#ovList .row[data-c],#balList .row[data-c]');if(row){e.preventDefault();row.click();}}});
window.addEventListener('popstate',()=>{const c=String(new URLSearchParams(location.search).get('coin')||'').toUpperCase();if(valid(c))navigate(c,false);else closeDetail();});
function start(){startCoin(coin);}
function startCoin(coin){
 if(!valid(coin))return;
 let session={};try{session=JSON.parse(localStorage.getItem('skygo_session')||'{}')||{};}catch(_){}const token=session.token||localStorage.getItem('apex_token')||'';
 const node=(tag,text,cls)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n;};
 const money=(n,d=8)=>Number(n||0).toLocaleString('en-US',{maximumFractionDigits:d});
 const names={BTC:'Bitcoin',ETH:'Ethereum',PEPE:'Pepe',DOT:'Polkadot',SHIB:'Shiba Inu',SOL:'Solana',BNB:'BNB',USDT:'Tether',XRP:'XRP',ADA:'Cardano',DOGE:'Dogecoin',LTC:'Litecoin',TRX:'TRON',APX:'Apex'};
 function icon(path,cls=''){const s=document.createElementNS('http://www.w3.org/2000/svg','svg');s.setAttribute('viewBox','0 0 24 24');s.setAttribute('aria-hidden','true');if(cls)s.setAttribute('class',cls);const p=document.createElementNS(s.namespaceURI,'path');p.setAttribute('d',path);s.append(p);return s;}
 function btn(text,cls='wp-button'){const b=node('button',text,cls);b.type='button';return b;}
 const root=node('main',undefined,'wp-page');root.id='walletCurrencyPage';document.body.classList.add('wp-currency-open');document.body.append(root);
 const header=node('header',undefined,'wp-header'),back=node('a',undefined,'wp-back');back.href='wallet.html';back.addEventListener('click',e=>{e.preventDefault();if(closeDetail())history.pushState({},'','wallet.html');});back.setAttribute('aria-label','العودة للمحفظة');back.append(icon('M15 6l-6 6 6 6'));const heading=node('div',undefined,'wp-heading');heading.append(node('small','APEX / المحفظة'),node('b','تفاصيل العملة'));header.append(back,heading);const refresh=btn('', 'wp-refresh');refresh.setAttribute('aria-label','تحديث');refresh.append(icon('M20 7v5h-5M20 12a8 8 0 1 0-2.4 5.7'));header.append(refresh);const switcher=node('select',undefined,'wp-switch');switcher.setAttribute('aria-label','تبديل العملة');for(const c of [...new Set([coin,...Object.keys(wallet||{}).filter(c=>Number(wallet[c])>0)])]){const o=node('option',c+(coinName(c)?' — '+coinName(c):''));o.value=c;switcher.append(o);}switcher.value=coin;switcher.addEventListener('change',()=>navigate(switcher.value));header.append(switcher);root.append(header);
 const identity=node('div',undefined,'wp-identity'),badge=node('span','','wp-logo');badge.setAttribute('aria-hidden','true');const logo=node('img');logo.src=coin==='APX'?'/icon.svg':'/api/coin-logo/'+encodeURIComponent(coin);logo.alt='';badge.append(logo);const identityText=node('div');identityText.append(node('h1',coinName(coin)),node('span',coin,'wp-symbol'));identity.append(badge,identityText);root.append(identity);
 const market=node('section',undefined,'wp-market'),price=node('b','—','wp-price'),change=node('span','—','wp-change');market.append(price,change);root.append(market);
 const chartWrap=node('div',undefined,'wp-chart-wrap'),chart=node('div',undefined,'wp-chart'),chartNotice=node('span','جارٍ التحميل…','wp-chart-notice');chartWrap.append(chart,chartNotice);root.append(chartWrap);
 const ranges=node('div',undefined,'wp-ranges');const rangeButtons=new Map();for(const [r,label] of [['1d','يوم'],['1w','أسبوع'],['1m','شهر']]){const b=btn(label,'wp-range'+(r==='1d'?' on':''));b.addEventListener('click',()=>loadChart(r));rangeButtons.set(r,b);ranges.append(b);}root.append(ranges);
 const summary=node('section',undefined,'wp-summary'),hold=node('b','—'),usd=node('span','—','wp-muted');const title=node('div',undefined,'wp-summary-title');title.append(node('span','رصيدك'),hold);const val=node('div',undefined,'wp-summary-value');val.append(usd);const details=node('div',undefined,'wp-summary-details'),free=node('b','—'),reserved=node('b','—');const freeBox=node('div'),reservedBox=node('div');freeBox.append(node('span','متاح'),free);reservedBox.append(node('span','محجوز'),reserved);details.append(freeBox,reservedBox);summary.append(title,val,details);root.append(summary);
 const actions=node('div',undefined,'wp-actions');const convert=btn('','wp-action primary'),withdraw=btn('','wp-action secondary');convert.append(icon('M4 7h15l-4-4M20 17H5l4 4'),node('span','تحويل'));withdraw.append(icon('M12 16V3M7 8l5-5 5 5M4 15v6h16v-6'),node('span','سحب'));actions.append(convert,withdraw);root.append(actions);root.append(node('p','رسوم التحويل والسحب 0.5%','wp-fee-note'));
 const modalStatus=node('p','','wp-status');modalStatus.setAttribute('role','status');const status=node('p','','wp-status');status.setAttribute('role','status');status.setAttribute('aria-live','polite');root.append(status);const retry=btn('التحقق من العملية','wp-retry');retry.hidden=true;root.append(retry);
 const form=node('section',undefined,'wp-convert');form.hidden=true;root.append(form);
 /* أُزيل سجل السحوبات والتحويلات من صفحة العملة */
 const modal=node('div',undefined,'wp-modal');modal.hidden=true;const panel=node('section',undefined,'wp-modal-panel');panel.setAttribute('role','dialog');panel.setAttribute('aria-modal','true');panel.setAttribute('aria-labelledby','wpWithdrawalTitle');const modalHeader=node('div',undefined,'wp-modal-head'),modalTitle=node('h2','سحب '+coin);modalTitle.id='wpWithdrawalTitle';const close=btn('×','wp-close');close.setAttribute('aria-label','إغلاق');modalHeader.append(modalTitle,close);const modalBody=node('div');panel.append(modalHeader,modalStatus,modalBody);modal.append(panel);root.append(modal);
 let balances={},locked={},ready=false,policy=null,busy=false,pending=null,range='1d',lastPrice=0,chartVersion=0,quoteVersion=0,quote=null,withdrawBody=null,operations=[];
 canLeave=()=>!busy&&!pending;
 const say=(message,error=false)=>{status.textContent=message;status.classList.toggle('error',error);modalStatus.textContent=message;modalStatus.classList.toggle('error',error);};
 const errors={wallet_storage_unavailable:'الخدمة غير متاحة مؤقتاً. حاول لاحقاً.',withdraw_database_unavailable:'السحب غير متاح مؤقتاً.',insufficient_balance:'الرصيد المتاح غير كافٍ.',unsupported_currency:'هذه العملة غير متاحة للعملية المختارة.',unsupported_network:'اختر شبكة مدعومة.',bad_address:'تحقّق من عنوان المستلم والشبكة.',invalid_recipient:'عنوان المستلم غير صالح للتحويل الداخلي.',recipient_restricted:'التحويل لهذا الحساب غير متاح.',account_restricted:'العملية غير متاحة لحسابك.',account_not_approved:'أكمل توثيق حسابك أولاً.',otp_invalid:'رمز التأكيد غير صحيح.',otp_expired:'انتهت صلاحية الرمز. اطلب رمزاً جديداً.',otp_attempts_exceeded:'تجاوزت محاولات الرمز. اطلب رمزاً جديداً.',otp_cooldown:'انتظر دقيقة قبل طلب رمز جديد.',mail_unavailable:'تعذّر إرسال الرمز. حاول لاحقاً.',price_unavailable:'السعر غير متاح الآن.',amount_too_small:'المبلغ أقل من الحد الأدنى.',invalid_amount:'أدخل مبلغاً صحيحاً حتى 8 منازل عشرية.',idempotency_conflict:'تفاصيل العملية تغيّرت. راجع سجل العمليات.',idempotency_key_required:'حدّث الصفحة قبل المحاولة.',too_many_requests:'انتظر قليلاً قبل المحاولة.',balance_frozen:'الرصيد مجمّد.',session_revoked:'انتهت الجلسة. سجّل الدخول مجدداً.'};
 function currentToken(){try{const s=JSON.parse(localStorage.getItem('skygo_session')||'{}')||{};return s.token||localStorage.getItem('apex_token')||'';}catch(_){return '';}}
 async function api(path,body){if(!token||currentToken()!==token)throw Error('انتهت الجلسة. سجّل الدخول مجدداً.');const ctl=new AbortController(),timer=setTimeout(()=>ctl.abort(),12000);try{const r=await fetch(path,{method:body?'POST':'GET',cache:'no-store',headers:{Accept:'application/json',Authorization:'Bearer '+token,...(body?{'Content-Type':'application/json'}:{})},signal:ctl.signal,...(body?{body:JSON.stringify(body)}:{})});let data;try{data=await r.json();}catch(_){throw Object.assign(Error('تعذّر تأكيد نتيجة العملية.'),{uncertain:true});}if(!r.ok||data.ok!==true){throw Object.assign(Error(errors[data.error]||(data.error==='wallet_operation_in_progress'?'هناك عملية قيد التنفيذ. انتظر قليلاً ثم حدّث الصفحة.':data.error==='unauthorized'?'انتهت الجلسة. سجّل الدخول مجدداً.':'تعذّر إتمام العملية.')),{uncertain:r.status>=500,status:r.status,code:data.error});}return data;}catch(e){if(e.name==='AbortError'||e instanceof TypeError)e.uncertain=true;throw e;}finally{clearTimeout(timer);}}
 const spendable=()=>Math.max(0,Number(balances[coin]||0)-Number(locked[coin]||0));
 function setBusy(value){busy=value;root.querySelectorAll('.wp-convert button,.wp-convert input,.wp-convert select,.wp-modal button,.wp-modal input,.wp-modal select').forEach(e=>e.disabled=value);convert.disabled=value||!!pending;withdraw.disabled=value||!!pending;refresh.disabled=value;retry.disabled=value;retry.hidden=!pending;close.disabled=value;}
 function paintBalance(d){if(!d?.balances)return;balances=d.balances;locked=d.locked||{};ready=true;hold.textContent=mask(money(balances[coin])+' '+coin);free.textContent=mask(money(spendable())+' '+coin);reserved.textContent=mask(money(locked[coin])+' '+coin);const q=d.prices?.[coin],p=q?.price;if(p!==null&&Number.isFinite(Number(p))&&Number(p)>0){lastPrice=Number(p);price.textContent=money(lastPrice,Math.max(2,Math.min(8,lastPrice<1?8:4)))+' USDT';const pc=Number(q.pct)||0;change.textContent=(pc>=0?'+':'')+money(pc,2)+'%';change.classList.toggle('negative',pc<0);usd.textContent='≈ '+mask(money(Number(balances[coin]||0)*lastPrice,2)+' USDT')+(q.status==='reference'?' · تقييم مرجعي':'');}else usd.textContent='السعر غير متاح؛ الرصيد محفوظ';identityText.querySelector('h1').textContent=coinName(coin);}
 async function loadBalance(){if(WALLET_SUMMARY)paintBalance(WALLET_SUMMARY);const d=await refreshWalletSummary();if(d)paintBalance(d);else if(!ready)throw Error('تعذّر تحميل الرصيد من الخادم.');}
 if(WALLET_SUMMARY)paintBalance(WALLET_SUMMARY);
 const CHART_STABLE=['USDT','USDC','FDUSD','DAI','BUSD','TUSD','USDE'];
 const CHART_RANGES={'1d':{iv:'15m',limit:96},'1w':{iv:'1h',limit:168},'1m':{iv:'4h',limit:180}};
 /* تنسيق سعر مختصر حسب حجمه */
 function chartPrice(v){v=Number(v);if(!isFinite(v))return '—';if(v>=1000)return v.toLocaleString('en-US',{maximumFractionDigits:2});if(v>=1)return v.toLocaleString('en-US',{maximumFractionDigits:4});return v.toLocaleString('en-US',{maximumFractionDigits:6});}
 function chartTime(t,r){const d=new Date(Number(t));try{if(r==='1d')return d.toLocaleTimeString('ar-SY',{hour:'2-digit',minute:'2-digit'});return d.toLocaleDateString('ar-SY',{day:'numeric',month:'short'});}catch(_){return '';}}
 function chartSvg(points,range){
  const W=420,H=220,L=6,R=56,T=14,B=26;
  const n=points.length;
  const prices=points.map(p=>p.price);
  let min=Math.min(...prices),max=Math.max(...prices);
  if(max===min){const pad=Math.max(min*0.01,1e-8);min-=pad;max+=pad;}
  const sp=max-min;min-=sp*0.10;max+=sp*0.10;
  const pw=W-L-R,ph=H-T-B;
  const X=i=>L+pw*i/(n-1),Y=v=>T+ph*(1-(v-min)/(max-min));
  const up=points[n-1].price>=points[0].price;
  const col=up?'#0ecb81':'#f6465d';
  let d='';const coords=[];
  for(let i=0;i<n;i++){const px=X(i),py=Y(points[i].price);coords.push([px,py]);d+=(i?'L':'M')+px.toFixed(2)+' '+py.toFixed(2);}
  const area=d+'L'+X(n-1).toFixed(2)+' '+(H-B)+'L'+X(0).toFixed(2)+' '+(H-B)+'Z';
  const gid='wpg'+Math.random().toString(36).slice(2,8);
  let grid='';
  for(let k=0;k<4;k++){const yy=(T+ph*k/3).toFixed(1);const val=max-(max-min)*k/3;grid+='<line class="wpc-grid" x1="'+L+'" y1="'+yy+'" x2="'+(W-R)+'" y2="'+yy+'"/><text class="wpc-ax" x="'+(W-4)+'" y="'+(Number(yy)+3.5)+'" text-anchor="end">'+chartPrice(val)+'</text>';}
  const iMid=Math.floor((n-1)/2);
  const times='<text class="wpc-ax" x="'+L+'" y="'+(H-6)+'" text-anchor="start">'+chartTime(points[0].time,range)+'</text>'+
   '<text class="wpc-ax" x="'+X(iMid).toFixed(1)+'" y="'+(H-6)+'" text-anchor="middle">'+chartTime(points[iMid].time,range)+'</text>'+
   '<text class="wpc-ax" x="'+(W-R)+'" y="'+(H-6)+'" text-anchor="end">'+chartTime(points[n-1].time,range)+'</text>';
  const lastX=coords[n-1][0],lastY=coords[n-1][1];
  return '<svg class="wpc-svg" viewBox="0 0 '+W+' '+H+'" preserveAspectRatio="xMidYMid meet" role="img" aria-label="حركة سعر '+esc(coin)+'">'+
   '<defs><linearGradient id="'+gid+'" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="'+col+'" stop-opacity=".26"/><stop offset="100%" stop-color="'+col+'" stop-opacity="0"/></linearGradient></defs>'+
   grid+
   '<path class="wpc-area" d="'+area+'" fill="url(#'+gid+')"/>'+
   '<path class="wpc-line" d="'+d+'" stroke="'+col+'"/>'+
   '<line class="wpc-guide" x1="'+L+'" y1="'+lastY.toFixed(2)+'" x2="'+(W-R)+'" y2="'+lastY.toFixed(2)+'" stroke="'+col+'"/>'+
   '<circle class="wpc-halo" cx="'+lastX.toFixed(2)+'" cy="'+lastY.toFixed(2)+'" r="7" fill="'+col+'"/>'+
   '<circle class="wpc-dot" cx="'+lastX.toFixed(2)+'" cy="'+lastY.toFixed(2)+'" r="3.4" fill="'+col+'"/>'+
   times+
   '<g class="wpc-cross" visibility="hidden"><line class="wpc-cl"/><circle class="wpc-cd" r="3.6" fill="'+col+'"/><rect class="wpc-tip" rx="6" ry="6" width="92" height="38"/><text class="wpc-ttp"></text><text class="wpc-ttt"></text></g>'+
   '</svg>';
 }
 function paintChart(points,range){
  if(!points||points.length<2){chart.innerHTML='';chartNotice.hidden=false;chartNotice.textContent='الرسم غير متاح حالياً';return;}
  chart.innerHTML=chartSvg(points,range);chartNotice.hidden=true;
  const svg=chart.querySelector('svg');if(!svg)return;
  const W=420,H=220,L=6,R=56,T=14,B=26,ph=H-T-B,pw=W-L-R;
  const prices=points.map(p=>p.price);
  let min=Math.min(...prices),max=Math.max(...prices);
  if(max===min){const pad=Math.max(min*0.01,1e-8);min-=pad;max+=pad;}
  const sp=max-min;min-=sp*0.10;max+=sp*0.10;
  const cross=svg.querySelector('.wpc-cross'),cl=svg.querySelector('.wpc-cl'),cd=svg.querySelector('.wpc-cd'),tip=svg.querySelector('.wpc-tip'),ttp=svg.querySelector('.wpc-ttp'),ttt=svg.querySelector('.wpc-ttt');
  const move=ev=>{
   const r=svg.getBoundingClientRect();if(!r.width)return;
   const cx=(ev.clientX-r.left)/r.width*W;
   let i=Math.round((cx-L)/pw*(points.length-1));i=Math.max(0,Math.min(points.length-1,i));
   const px=L+pw*i/(points.length-1),py=T+ph*(1-(points[i].price-min)/(max-min));
   cl.setAttribute('x1',px.toFixed(2));cl.setAttribute('x2',px.toFixed(2));cl.setAttribute('y1',T);cl.setAttribute('y2',H-B);
   cd.setAttribute('cx',px.toFixed(2));cd.setAttribute('cy',py.toFixed(2));
   const tw=92,th=38;let tx=px+8;if(tx+tw>W-R+4)tx=px-tw-8;if(tx<L)tx=L;
   let ty=py-th-8;if(ty<T)ty=py+10;
   tip.setAttribute('x',tx.toFixed(1));tip.setAttribute('y',ty.toFixed(1));
   ttp.setAttribute('x',(tx+8).toFixed(1));ttp.setAttribute('y',(ty+15).toFixed(1));ttp.textContent=chartPrice(points[i].price)+' USDT';
   ttt.setAttribute('x',(tx+8).toFixed(1));ttt.setAttribute('y',(ty+30).toFixed(1));ttt.textContent=chartTime(points[i].time,range);
   cross.setAttribute('visibility','visible');
  };
  const leave=()=>cross.setAttribute('visibility','hidden');
  svg.addEventListener('pointermove',move);svg.addEventListener('pointerdown',move);svg.addEventListener('pointerleave',leave);svg.addEventListener('pointercancel',leave);
 }
 function chartPointsFromBars(bars){return (bars||[]).map(b=>Array.isArray(b)?{time:Number(b[0]),price:Number(b[4])}:null).filter(p=>p&&p.time>0&&p.price>0);}
 function flatSeries(range,value){const cfg=CHART_RANGES[range]||CHART_RANGES['1d'],now=Date.now();const ms={'15m':900000,'1h':3600000,'4h':14400000}[cfg.iv];const out=[];for(let i=0;i<cfg.limit;i++)out.push({time:now-(cfg.limit-1-i)*ms,price:value});return out;}
 async function loadChart(nextRange=range){
  range=nextRange;for(const [r,b] of rangeButtons)b.classList.toggle('on',r===range);
  const version=++chartVersion;chartNotice.hidden=false;chartNotice.textContent='جارٍ التحميل…';
  let pts=[];
  const norm=list=>list.filter(p=>Number.isFinite(Number(p.price))&&Number(p.price)>0&&Number.isFinite(Number(p.time))).map(p=>({price:Number(p.price),time:Number(p.time)})).sort((a,b)=>a.time-b.time);
  try{const d=await api('/api/wallet/coin-chart?coin='+encodeURIComponent(coin)+'&range='+range);if(version!==chartVersion)return;pts=norm((d&&d.points)||[]);}catch(_){}
  if(pts.length<2){
   const cfg=CHART_RANGES[range]||CHART_RANGES['1d'];
   try{const r=await fetch('/api/klines?symbol='+encodeURIComponent(coin)+'USDT&interval='+cfg.iv+'&limit='+cfg.limit,{cache:'no-store',headers:{Accept:'application/json'}});if(r.ok){const raw=await r.json();const bars=Array.isArray(raw)?raw:(raw&&raw.data)||[];pts=chartPointsFromBars(bars).sort((a,b)=>a.time-b.time);}}catch(_){}
   if(version!==chartVersion)return;
  }
  if(pts.length<2&&CHART_STABLE.includes(coin))pts=flatSeries(range,1);
  if(version!==chartVersion)return;
  paintChart(pts,range);
 }
 function pair(label,value,parent){const row=node('div',undefined,'wp-pair');row.append(node('span',label),node('b',value));parent.append(row);return row.lastChild;}
 function field(label,parent,inputType='text'){const wrap=node('label',undefined,'wp-field');wrap.append(node('span',label));const input=node('input');input.type=inputType;wrap.append(input);parent.append(wrap);return input;}
 function amountField(parent){const input=field('المبلغ',parent);input.inputMode='decimal';input.autocomplete='off';const max=btn('الحد الأقصى','wp-max');input.parentElement.append(max);max.addEventListener('click',()=>{if(ready){input.value=(Math.floor(spendable()*1e8)/1e8).toFixed(8);input.dispatchEvent(new Event('input'));}});return input;}
 function amount(input){const value=input.value.trim();if(!/^\d{1,12}(\.\d{1,8})?$/.test(value)||Number(value)<=0)throw Error(errors.invalid_amount);if(!ready)throw Error('حدّث الرصيد أولاً.');if(Number(value)>spendable())throw Error(errors.insufficient_balance);return value;}
 function requestKey(){if(!window.crypto?.randomUUID)throw Error('افتح المنصة باتصال آمن قبل المتابعة.');return crypto.randomUUID();}
 async function updateHistory(){/* أُزيل */}

 async function resolvePending(){if(!pending||busy)return;const saved=pending;setBusy(true);try{const d=await api('/api/wallet/operation?key='+encodeURIComponent(saved.requestKey));if(d.status==='committed'){pending=null;setBusy(false);closeModal();form.hidden=true;await Promise.allSettled([loadBalance(),updateHistory()]);say(d.result?.status==='pending_external'?'تم تسجيل طلب السحب، وهو قيد المعالجة.':'اكتملت العملية.');return;}if(d.status==='not_found'||d.status==='prepared'){await sendMutation(saved,true);}else say('العملية بانتظار التأكيد.');}catch(e){say(e.message,true);}finally{setBusy(false);}}
 async function sendMutation(body,checking=false){if(busy&&!checking)return;pending=body;setBusy(true);try{const path=body.kind==='convert'?'/api/convert':'/api/wallet/withdraw';const d=await api(path,body);pending=null;form.hidden=true;closeModal();await Promise.allSettled([loadBalance(),updateHistory()]);say(d.status==='pending_external'?'تم تسجيل طلب السحب، وهو قيد المعالجة.':'اكتملت العملية.');}catch(e){if(!e.uncertain)pending=null;say(e.uncertain?'تعذّر تأكيد النتيجة. اضغط «التحقق من العملية» قبل المحاولة مجدداً.':e.message,true);}finally{setBusy(false);}}
 function showConvert(){if(busy||pending)return;say('');form.replaceChildren();form.hidden=false;quote=null;quoteVersion++;try{setTimeout(()=>form.scrollIntoView({behavior:'smooth',block:'start'}),40);}catch(_){}form.append(node('h2','تحويل العملة'));const source=node('div',undefined,'wp-source');source.append(node('span','من'),node('b',coin));form.append(source);const input=amountField(form);setTimeout(()=>{try{input.focus({preventScroll:true});}catch(_){}},80);const wrap=node('label',undefined,'wp-field');wrap.append(node('span','إلى'));const select=node('select');const coins=new Set(['USDT','BTC','ETH','SOL','BNB',...Object.keys(balances)]);coins.delete(coin);for(const c of [...coins].filter(valid).sort()){const o=node('option',c);o.value=c;select.append(o);}select.value=coin==='USDT'?'BTC':'USDT';wrap.append(select);form.append(wrap);
 const preview=node('div',undefined,'wp-breakdown'),feeText=pair('الرسوم (0.5%)','—',preview),netText=pair('بعد الرسوم','—',preview),receiveText=pair('المبلغ المستلم','—',preview);form.append(preview);const review=btn('معاينة التحويل'),confirm=btn('تأكيد التحويل');confirm.hidden=true;form.append(review,confirm);
 const invalidate=()=>{quote=null;quoteVersion++;confirm.hidden=true;feeText.textContent='—';netText.textContent='—';receiveText.textContent='—';};input.addEventListener('input',invalidate);select.addEventListener('change',invalidate);
 review.addEventListener('click',async()=>{if(busy||pending)return;const version=++quoteVersion;try{const value=amount(input),to=select.value;setBusy(true);const d=await api('/api/convert/quote?from='+encodeURIComponent(coin)+'&to='+encodeURIComponent(to)+'&amount='+encodeURIComponent(value));if(version!==quoteVersion)return;quote={amount:value,to,at:Date.now()};feeText.textContent=money(d.fee)+' '+coin;netText.textContent=money(d.netAmount)+' '+coin;receiveText.textContent=money(d.receive)+' '+to;confirm.hidden=false;say('');}catch(e){say(e.message,true);}finally{setBusy(false);}});
 confirm.addEventListener('click',()=>{try{const value=amount(input);if(!quote||quote.amount!==value||quote.to!==select.value||Date.now()-quote.at>30000)throw Error('حدّث المعاينة قبل التأكيد.');sendMutation({kind:'convert',from:coin,to:quote.to,amount:value,requestKey:requestKey()});}catch(e){say(e.message,true);}});
 }
 let lastFocus=null;
 function closeModal(){if(busy&&pending)return;modal.hidden=true;document.body.style.overflow='';lastFocus?.focus();}
 function openWithdrawal(resume=null){if(busy||pending)return;if(!policy){say('شبكات السحب غير متاحة الآن. اضغط تحديث قبل المتابعة.',true);return;}lastFocus=document.activeElement;modalBody.replaceChildren();withdrawBody=null;modal.hidden=false;document.body.style.overflow='hidden';say('');modalTitle.textContent='سحب '+coin;
 const input=amountField(modalBody),address=field('عنوان المستلم',modalBody);address.autocomplete='off';const wrap=node('label',undefined,'wp-field');wrap.append(node('span','الشبكة'));const networks=node('select');const labels={internal:'حساب Apex',bitcoin:'Bitcoin',ethereum:'Ethereum (ERC20)',tron:'TRON (TRC20)',bsc:'BNB Smart Chain',solana:'Solana',polkadot:'Polkadot',cardano:'Cardano',dogecoin:'Dogecoin',litecoin:'Litecoin'};const availableNetworks=['internal',...(policy?.networks?.[coin]||[])];for(const n of availableNetworks){const o=node('option',labels[n]||n);o.value=n;networks.append(o);}wrap.append(networks);modalBody.append(wrap);const memo=field('مذكرة / Memo (اختياري)',modalBody);memo.maxLength=80;
 modalBody.append(node('p','تأكد من تطابق عنوان المستلم مع الشبكة المختارة.','wp-modal-note'));const next=btn('متابعة');modalBody.append(next);
 if(resume){input.value=resume.amount;address.value=resume.address;networks.value=resume.network;memo.value=resume.memo||'';}
 next.addEventListener('click',()=>{try{const value=amount(input),dest=address.value.trim();if(dest.length<6||dest.length>120)throw Error(errors.bad_address);withdrawBody={kind:'withdraw',currency:coin,amount:value,address:dest,network:networks.value,memo:memo.value.trim(),requestKey:resume?.requestKey||requestKey()};showWithdrawalConfirmation();}catch(e){say(e.message,true);}});input.focus();
 }
 function showWithdrawalConfirmation(){modalTitle.textContent='تأكيد السحب';modalBody.replaceChildren();const b=withdrawBody;const gross=BigInt(b.amount.split('.')[0])*100000000n+BigInt((b.amount.split('.')[1]||'').padEnd(8,'0')),fee=(gross+199n)/200n,net=gross-fee;const preview=node('div',undefined,'wp-breakdown');pair('المبلغ',money(Number(gross)/1e8)+' '+coin,preview);pair('الرسوم (0.5%)',money(Number(fee)/1e8)+' '+coin,preview);pair('المبلغ المستلم',money(Number(net)/1e8)+' '+coin,preview);pair('الشبكة',b.network==='internal'?'حساب Apex':b.network,preview);pair('عنوان المستلم',b.address,preview);if(b.memo)pair('Memo',b.memo,preview);modalBody.append(preview);
 const otp=field('رمز التأكيد',modalBody);otp.inputMode='numeric';otp.maxLength=6;otp.autocomplete='one-time-code';const send=btn('إرسال الرمز إلى البريد','wp-button outline'),confirm=btn('تأكيد السحب');confirm.hidden=true;const edit=btn('تعديل التفاصيل','wp-edit');modalBody.append(send,confirm,edit);
 send.addEventListener('click',async()=>{if(busy)return;setBusy(true);try{if((await api('/api/wallet/database-status')).connected!==true)throw Error(errors.withdraw_database_unavailable);const d=await api('/api/wallet/withdraw/request-otp',b);if(d.alreadyCompleted){modal.hidden=true;await Promise.allSettled([loadBalance(),updateHistory()]);say('اكتملت هذه العملية مسبقاً.');return;}confirm.hidden=false;send.textContent='إعادة إرسال الرمز';say('أُرسل رمز التأكيد إلى بريدك.');}catch(e){say(e.message,true);}finally{setBusy(false);}});
 confirm.addEventListener('click',async()=>{if(busy)return;try{if(!/^\d{6}$/.test(otp.value.trim()))throw Error('أدخل رمز التأكيد المكوّن من 6 أرقام.');setBusy(true);if((await api('/api/wallet/database-status')).connected!==true)throw Error(errors.withdraw_database_unavailable);setBusy(false);await sendMutation({...b,otp:otp.value.trim()});}catch(e){say(e.message,true);setBusy(false);}});
 edit.addEventListener('click',()=>openWithdrawal({...b,requestKey:undefined}));send.focus();
 }
 close.addEventListener('click',()=>{if(!busy)closeModal();});modal.addEventListener('click',e=>{if(e.target===modal&&!busy)closeModal();});document.addEventListener('keydown',e=>{if(modal.hidden)return;if(e.key==='Escape'&&!busy){e.preventDefault();closeModal();}if(e.key==='Tab'){const list=[...panel.querySelectorAll('button:not([disabled]),input:not([disabled]),select:not([disabled])')].filter(n=>!n.hidden);const i=list.indexOf(document.activeElement);if(e.shiftKey&&i<=0){e.preventDefault();list.at(-1)?.focus();}else if(!e.shiftKey&&(i===list.length-1||i<0)){e.preventDefault();list[0]?.focus();}}});
 convert.addEventListener('click',showConvert);withdraw.addEventListener('click',()=>openWithdrawal());retry.addEventListener('click',resolvePending);refresh.addEventListener('click',()=>refreshAll());
 async function refreshAll(){if(!pending)say('');await Promise.allSettled([loadChart(),updateHistory(),loadBalance().catch(e=>say(e.message,true)),(async()=>{if(!policy)try{policy=await api('/api/wallet/fee-policy');}catch(_){say('تعذّر تحميل شبكات السحب. يمكنك إعادة التحديث.',true);}})()]);}
 refreshAll();detailTimer=setInterval(()=>{if(root.isConnected&&!document.hidden&&!busy){loadChart();loadBalance().catch(()=>{});}},60000);
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',start,{once:true});else setTimeout(start,0);
})();


;

/* عزل الحسابات: عند تبديل الحساب على نفس المتصفح نمسح أي حالة محلية قديمة (صفقات/سجل/أوامر/عمولات/توثيق) حتى يبدأ كل حساب من الصفر ولا تتسرّب بيانات بين الحسابات */
(function(){try{var s=JSON.parse(localStorage.getItem('skygo_session')||'null')||{};var tok=(s&&s.token)||localStorage.getItem('apex_token')||'';var owner=(((s&&s.email)||'')+'').toLowerCase()||tok||'';if(!owner)return;var prev=localStorage.getItem('apex_acct_owner')||'';if(prev!==owner){var KEEP={'apex_lang':1,'apex_acct_owner':1,'apex_admin_token':1,'skygo_session':1,'apex_token':1,'apex_2fa':1,'apex_bio':1,'apex_hidebal':1,'apex_anti':1};var PFX=['skygo_wallet_','skygo_futures_','apex_apx','apex_fees_collected','apex_kyc_status','apex_favs_','apex_alerts_','apex_scan_addr','apex_sup_'];var kill=[];for(var i=0;i<localStorage.length;i++){var k=localStorage.key(i);if(!k||KEEP[k])continue;for(var j=0;j<PFX.length;j++){if(k.indexOf(PFX[j])===0){kill.push(k);break;}}}kill.forEach(function(k){try{localStorage.removeItem(k);}catch(e){}});localStorage.setItem('apex_acct_owner',owner);}}catch(e){}})();

;

/* Native, server-settled wallet operations. No browser balance writes. */
var WALLET_READY=false,WALLET_ERROR=false,WALLET_META={},WALLET_SUMMARY=null,walletSummaryFlight=null,walletNativeBusy=false,walletNativePoll=null,walletPendingTransfer=null;
function nativeWalletSession(){try{var s=JSON.parse(localStorage.getItem('skygo_session')||'{}');return s.token||localStorage.getItem('apex_token')||'';}catch(_){return '';}}
function walletTransferStatus(text){var el=document.getElementById('walletTransferStatus');if(!el){el=document.createElement('p');el.id='walletTransferStatus';el.setAttribute('role','status');document.getElementById('xGo').after(el);}el.textContent=text;}
function rememberWalletTransfer(body){walletPendingTransfer=body;if(body)sessionStorage.setItem('apex_wallet_pending_transfer',JSON.stringify({token:TOK,body:body}));else{sessionStorage.removeItem('apex_wallet_pending_transfer');sessionStorage.removeItem('apex_wallet_transfer_pending');}}
async function walletNativeApi(path,body){if(nativeWalletSession()!==TOK)throw Object.assign(Error('session_changed'),{definitive:true});var ctrl=new AbortController(),timer=setTimeout(function(){ctrl.abort();},18000);try{var r=await fetch(path,{method:body?'POST':'GET',cache:'no-store',signal:ctrl.signal,headers:Object.assign({Authorization:'Bearer '+TOK},body?{'Content-Type':'application/json'}:{}),body:body?JSON.stringify(body):undefined});var d=await r.json();if(nativeWalletSession()!==TOK)throw Error('session_changed');if(!r.ok||d.ok!==true){var e=Error(d.error||'server_error');e.definitive=r.status===409&&new Set(['state_conflict','idempotency_conflict','insufficient_balance','spot_reserved','bad_amount','bad_direction','invalid_number','bad_request','bad_action','position_not_found','position_already_settled','bad_order','position_limit','size_too_small','bad_margin','bad_limit','order_not_found','bad_close_fraction','bad_leverage','unsafe_leverage','bad_take_profit','bad_stop_loss','unsupported_symbol']).has(d.error);throw e;}return d;}finally{clearTimeout(timer);}}
function applyNativeWallet(d){if(!d||d.mode!=='platform'||!Number.isFinite(Number(d.revision))||!Number.isFinite(Number(d.cash)))throw Error('invalid_state');if(FUT.state&&Number(d.revision)<Number(FUT.state.revision))return;FUT.state=d;FUT.equity=d.equity===null?null:Number(d.equity);FUT.bal={USDT:Number(d.cash)};renderOverview();renderFutures();updateXferAvail();}
async function refreshNativeWallet(){if(!TOK||walletNativeBusy)return;return refreshWalletSummary();}
function walletSkeleton(id){var n=$(id);if(!n||n.dataset.walletLoading==='1')return;n.dataset.walletLoading='1';n.setAttribute('aria-busy','true');n.innerHTML='<div class="wallet-skeleton" aria-label="جارٍ تحميل الأرصدة">'+Array.from({length:4},()=>'<div class="wallet-skeleton-row" aria-hidden="true"><i></i><div><span></span><span></span></div><b></b></div>').join('')+'</div>';}
function coinName(c){for(const value of [WALLET_META[c]?.name,WALLET_SUMMARY?.prices?.[c]?.name,WALLET_NAMES[c]]){const name=String(value||'').trim();if(name&&!/^(الاسم الكامل غير متاح|Full name (?:is )?(?:not available|unavailable))$/i.test(name))return name;}return '';}
function coinHeading(c){const name=coinName(c);return '<b class="wallet-symbol">'+esc(c)+'</b>'+(name?'<span class="wallet-name">'+esc(name)+'</span>':'');}
function walletReadStatus(error){var n=$('walletReadStatus');if(!n){n=document.createElement('div');n.id='walletReadStatus';n.setAttribute('role','status');document.querySelector('.accnav').after(n);}n.replaceChildren();if(error){var t=document.createElement('span');t.textContent=WALLET_READY?'تعذّر التحديث؛ المعروض هو آخر رصيد وصل من الخادم.':'تعذّر تحميل المحفظة. لم تُعرض أرصدة افتراضية.';var retry=document.createElement('button');retry.type='button';retry.textContent='إعادة المحاولة';retry.addEventListener('click',()=>refreshWalletSummary());n.append(t,retry);}}
async function refreshWalletSummary(){if(!TOK){walletReadStatus(true);return;}if(walletSummaryFlight)return walletSummaryFlight;if(!WALLET_READY){walletSkeleton('balList');walletSkeleton('ovList');walletSkeleton('futList');}walletSummaryFlight=(async function(){try{var d=await walletNativeApi('/api/wallet/summary');if(!d.balances||!d.prices||!Array.isArray(d.missingPrices))throw Error('invalid_summary');if(WALLET_SUMMARY&&d.asOf<WALLET_SUMMARY.asOf)return;WALLET_SUMMARY=d;WALLET_META=d.coinMetadata||{};wallet={...d.balances};WALLET_READY=true;WALLET_ERROR=false;walletReadStatus(false);for(var id of ['balList','ovList','futList']){var n=$(id);if(n){if(n.dataset.walletLoading==='1')n.dataset.sig='';delete n.dataset.walletLoading;n.removeAttribute('aria-busy');}}for(var c of Object.keys(d.prices)){var q=d.prices[c];PRICES[c+'USDT']={price:q.price,pct:q.pct};}if(d.futuresState)applyNativeWallet(d.futuresState);else{FUT.state=null;FUT.bal={};}renderBalances();renderOverview();renderFutures();window.dispatchEvent(new CustomEvent('apex:wallet-summary',{detail:d}));return d;}catch(e){WALLET_ERROR=true;walletReadStatus(true);if(!WALLET_READY)for(var id of ['balList','ovList','futList']){var n=$(id);if(n){delete n.dataset.walletLoading;n.setAttribute('aria-busy','false');n.textContent='الأرصدة غير متاحة حالياً';}}return null;}finally{walletSummaryFlight=null;}})();return walletSummaryFlight;}
async function refreshHeldPrices(){var coins=Object.keys(wallet).filter(function(c){return Number(wallet[c])>0&&!['USDT','USDC','BUSD','FDUSD','TUSD','DAI','APX'].includes(c);});for(var i=0;i<coins.length;i+=50){var symbols=coins.slice(i,i+50).map(function(c){return c+'USDT';});try{var r=await fetch(API_BASE+'/api/markets?symbols='+encodeURIComponent(symbols.join(',')),{cache:'no-store',headers:{Accept:'application/json'}});if(!r.ok)continue;var raw=await r.json();var rows=Array.isArray(raw)?raw:raw.data||[];rows.forEach(function(d){var sym=d.symbol||d.s,p=Number(d.lastPrice!==undefined?d.lastPrice:d.c!==undefined?d.c:d.price);if(Number.isFinite(p)&&p>0)PRICES[sym]={price:p,pct:Number(d.priceChangePercent!==undefined?d.priceChangePercent:d.P)||0};});}catch(_){}}}
var walletTransferMessages={futures_reconciliation_required:'حساب العقود يحتاج مراجعة مالية على الخادم. لم يتم التحويل.',futures_state_unavailable:'تعذّر قراءة حساب العقود؛ لم يُرسل التحويل.',futures_storage_unavailable:'تعذّر تأكيد التخزين المالي. لم يُنشأ تحويل جديد.',wallet_operation_in_progress:'توجد عملية مالية قيد التنفيذ. انتظر ثم حاول مجدداً.',unsupported_currency:'التحويل إلى العقود يدعم USDT فقط.',bad_amount:'أدخل مبلغاً صالحاً حتى 8 منازل عشرية.',secure_connection_required:'افتح المنصة باتصال آمن قبل التحويل.',unauthorized:'انتهت الجلسة؛ سجّل الدخول مجدداً.',state_conflict:'الحساب تغيّر. راجع المتاح ثم أعد الطلب.',insufficient_balance:'الرصيد المتاح لا يكفي.',spot_reserved:'جزء من الرصيد الفوري محجوز بأوامر تداول.',account_frozen:'الحساب مجمّد.',balance_frozen:'الحساب مجمّد.',account_not_approved:'الحساب يحتاج اعتماداً قبل التحويل.',session_changed:'الجلسة تغيّرت؛ أعد تحميل الصفحة.',too_many_operations:'طلبات كثيرة؛ انتظر قليلاً.'};
async function sendNativeTransfer(){if(walletNativeBusy)return;if(frozenGuard())return;if(!TOK)return toast('يرجى تسجيل الدخول');var go=$('xGo'),submitted=false,confirmed=false;walletNativeBusy=true;go.disabled=true;document.querySelectorAll('#view-funding input,#view-funding select,#view-funding .swap,#view-funding .mx').forEach(n=>n.disabled=true);try{var body=walletPendingTransfer;if(!body){walletTransferStatus('جارٍ التحقق من الرصيد المتاح…');var d=await walletNativeApi('/api/futures-v2/state');applyNativeWallet(d);if($('xCur').value!=='USDT')throw Object.assign(Error('unsupported_currency'),{definitive:true});var text=$('xAmt').value.trim(),amount=Number(text);if(!/^\d{1,12}(\.\d{1,8})?$/.test(text)||!Number.isFinite(amount)||amount<=0)throw Object.assign(Error('bad_amount'),{definitive:true});var avail=FUT.dir==='spot2fut'?futSpotAvailOf(d):(d.cash==null||d.cash===''?null:Number(d.cash));if(avail!==null&&Number.isFinite(avail)&&amount>avail+1e-9)throw Object.assign(Error('insufficient_balance'),{definitive:true,avail:avail});if(!crypto.randomUUID)throw Object.assign(Error('secure_connection_required'),{definitive:true});body={action:'transfer',direction:FUT.dir==='spot2fut'?'to_futures':'to_spot',amount:text,key:crypto.randomUUID(),revision:d.revision};rememberWalletTransfer(body);}walletTransferStatus('جارٍ تأكيد التحويل على الخادم…');submitted=true;var state=await walletNativeApi('/api/futures-v2/operation',body);applyNativeWallet(state);confirmed=true;rememberWalletTransfer(null);$('xAmt').value='';walletTransferStatus('تم تأكيد التحويل وحفظه على الخادم.');toast('تم التحويل بنجاح');if(walletSummaryFlight)await walletSummaryFlight;await refreshWalletSummary();openXfer();if(typeof loadRecords==='function')void loadRecords();}catch(e){if(confirmed){walletTransferStatus('تم التحويل؛ تعذّر تحديث العرض. اضغط تحديث دون إعادة التحويل.');}else if(!submitted||e.definitive){if(submitted&&e.definitive)rememberWalletTransfer(null);walletTransferStatus(e.message==='insufficient_balance'?walletTransferMessages.insufficient_balance+(e.avail!=null?' المتاح للتحويل: '+fmt(e.avail,2)+' USDT.':''):(walletTransferMessages[e.message]||'تعذّر التحقق من الحساب. لم يُرسل تحويل جديد؛ حدّث الصفحة وحاول لاحقاً.'));}else{walletTransferStatus('النتيجة غير مؤكدة. اضغط «تحقق من نفس الطلب»؛ سيُرسل نفس المفتاح دون إنشاء خصم جديد.');}}finally{walletNativeBusy=false;go.disabled=false;go.textContent=walletPendingTransfer?'تحقق من نفس الطلب':'تأكيد التحويل';document.querySelectorAll('#view-funding input,#view-funding select,#view-funding .swap,#view-funding .mx').forEach(n=>n.disabled=!!walletPendingTransfer);}}
setTimeout(function(){try{var saved=JSON.parse(sessionStorage.getItem('apex_wallet_pending_transfer')||sessionStorage.getItem('apex_wallet_transfer_pending')||'null');if(saved&&saved.token===TOK&&saved.body?.action==='transfer'&&typeof saved.body.key==='string'){walletPendingTransfer=saved.body;$('xGo').textContent='تحقق من نفس الطلب';walletTransferStatus('يوجد تحويل بانتظار التأكيد؛ سيعاد نفس الطلب دون خصم جديد.');document.querySelectorAll('#view-funding input,#view-funding select,#view-funding .swap,#view-funding .mx').forEach(n=>n.disabled=true);}}catch(_){}},0);
// Run after all legacy definitions exist; no guessed or local futures equity.
setTimeout(function(){refreshNativeWallet();},0);

;
const WALLET_NAMES={APX:'Apex',BTC:'Bitcoin',ETH:'Ethereum',USDT:'Tether',USDC:'USD Coin',BNB:'BNB',SOL:'Solana',XRP:'XRP',ADA:'Cardano',DOGE:'Dogecoin',TRX:'TRON',TON:'Toncoin',LTC:'Litecoin',BCH:'Bitcoin Cash',DOT:'Polkadot',AVAX:'Avalanche',LINK:'Chainlink',SHIB:'Shiba Inu',TWT:'Trust Wallet Token',JST:'JUST',WBTC:'Wrapped Bitcoin',BONK:'Bonk',PEPE:'Pepe',UNI:'Uniswap',ATOM:'Cosmos',ETC:'Ethereum Classic',FIL:'Filecoin',NEAR:'NEAR Protocol',APT:'Aptos',ARB:'Arbitrum',OP:'Optimism',SUI:'Sui',DAI:'Dai',FDUSD:'First Digital USD',BUSD:'Binance USD',TUSD:'TrueUSD',XLM:'Stellar',ALGO:'Algorand',VET:'VeChain',AAVE:'Aave',ICP:'Internet Computer',INJ:'Injective',MKR:'Maker',WIF:'dogwifhat',FLOKI:'Floki',GALA:'Gala',SAND:'The Sandbox',MANA:'Decentraland',AXS:'Axie Infinity',EOS:'EOS',XTZ:'Tezos',USDE:'Ethena USDe',POL:'Polygon',MATIC:'Polygon',FET:'Artificial Superintelligence Alliance',RUNE:'THORChain',CRV:'Curve DAO Token',KAS:'Kaspa',HBAR:'Hedera',TAO:'Bittensor',RENDER:'Render',RNDR:'Render',FTM:'Fantom',LDO:'Lido DAO',QNT:'Quant',EGLD:'MultiversX'};
const API_BASE='';const MARKETS_PATH='/api/markets';
const $=id=>document.getElementById(id);
const fmt=(n,d=2)=>{n=+n;if(!isFinite(n))return'0';return n.toLocaleString('en-US',{minimumFractionDigits:d,maximumFractionDigits:d});};
function pdec(p){p=Math.abs(+p);if(!isFinite(p)||p===0)return 2;if(p>=1)return 2;if(p>=0.1)return 4;if(p>=0.01)return 5;if(p>=0.001)return 6;if(p>=0.0001)return 7;return 8;}
function icoUrl(b){return '/api/coin-logo/'+encodeURIComponent(String(b).toUpperCase());}
function esc(s){return String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
const QUOTES=['USDT','USDC','FDUSD','BUSD','TUSD','BTC','ETH','BNB'];
function splitSym(sym){for(const q of QUOTES){if(sym.endsWith(q)&&sym.length>q.length)return{base:sym.slice(0,-q.length),quote:q};}return{base:sym,quote:'USDT'};}
function toast(m){const t=$('toast');t.textContent=m;t.classList.add('show');clearTimeout(t._t);t.setAttribute('role','status');t._t=setTimeout(()=>{t.classList.remove('show');setTimeout(()=>{if(!t.classList.contains('show'))t.textContent='';},350);},2600);}
function T(k){return (window.APEX_I18N&&APEX_I18N.t)?APEX_I18N.t(k):k;}
/* ===== الهوية والتخزين لكل مستخدم ===== */
const SESS=(()=>{try{return JSON.parse(localStorage.getItem('skygo_session')||'{}')||{};}catch(_){return {};}})();
function _uid(e){var h=0;e=(e||'').toLowerCase();for(var i=0;i<e.length;i++){h=(h*31+e.charCodeAt(i))>>>0;}return(100000000+(h%900000000));}
const UID=_uid(SESS.email);
const WKEY='skygo_wallet_'+UID,FAVKEY='apex_favs_'+UID,ALKEY='apex_alerts_'+UID;
function loadWallet(){return {};}
function loadFavs(){try{const a=JSON.parse(localStorage.getItem(FAVKEY)||'[]');return Array.isArray(a)?a.filter(x=>typeof x==='string'&&/^[A-Z0-9]{4,24}$/.test(x)):[];}catch(e){return[];}}
function loadAlerts(){try{return JSON.parse(localStorage.getItem(ALKEY)||'{}')||{};}catch(e){return{};}}
let wallet={},FAVS=loadFavs(),ALERTS=loadAlerts();
function saveFavs(){localStorage.setItem(FAVKEY,JSON.stringify(FAVS));}
function saveAlerts(){localStorage.setItem(ALKEY,JSON.stringify(ALERTS));}
let PRICES={};const pxPrev={};let HIDE=localStorage.getItem('apex_hidebal')==='1';
const STAR='<svg viewBox="0 0 24 24"><path d="M12 3l2.9 6 6.1.9-4.5 4.4 1.1 6.3L12 18.6 6.4 20.6l1.1-6.3L3 9.9 9.1 9z"/></svg>';
/* ===== أصوات + إشعارات المتصفح ===== */
function beep(){try{const a=new (window.AudioContext||window.webkitAudioContext)();const o=a.createOscillator(),g=a.createGain();o.connect(g);g.connect(a.destination);o.type='sine';o.frequency.value=880;g.gain.setValueAtTime(.001,a.currentTime);g.gain.exponentialRampToValueAtTime(.25,a.currentTime+.02);g.gain.exponentialRampToValueAtTime(.001,a.currentTime+.5);o.start();o.stop(a.currentTime+.5);}catch(e){}}
function askPerm(){if('Notification' in window){Notification.requestPermission().then(()=>{$('permbar').style.display=(Notification.permission==='default')?'flex':'none';});}}
function notify(title,body){if('Notification' in window&&Notification.permission==='granted'){try{new Notification(title,{body:body});}catch(e){}}toast(title+' — '+body);beep();}
function actMsg(k){toast(T(k)+' — '+(APEX_I18N.current()==='en'?'coming soon':APEX_I18N.current()==='ar'?'قريباً':'...'));}
function toggleEye(){HIDE=!HIDE;localStorage.setItem('apex_hidebal',HIDE?'1':'0');renderBalances();renderOverview();renderFutures();}
function pickTab(btn){document.querySelectorAll('.tabs button').forEach(b=>b.classList.remove('on'));btn.classList.add('on');
  const t=btn.dataset.tab;document.querySelectorAll('.pane').forEach(p=>p.classList.remove('on'));$('pane-'+t).classList.add('on');}
window.actMsg=actMsg;window.toggleEye=toggleEye;window.pickTab=pickTab;window.askPerm=askPerm;

;

function priceOf(coin){if(WALLET_SUMMARY&&WALLET_SUMMARY.prices&&WALLET_SUMMARY.prices[coin]){var q=WALLET_SUMMARY.prices[coin].price;return q===null||!Number.isFinite(Number(q))||Number(q)<=0?null:Number(q);}if(['USDT','USDC','BUSD','FDUSD','TUSD','DAI'].includes(coin))return 1;if(window.APX&&coin===APX.BASE){var ap=Number(APX.live());return Number.isFinite(ap)&&ap>0?ap:null;}const p=PRICES[coin+'USDT'];return p&&Number.isFinite(p.price)&&p.price>0?p.price:null;}
/* أيقونة العملة: شعار A الذهبي لـAPX */
/* أيقونة العملة: الحلّ المشترك الثابت — دائرة ملونة بالحرف وتحتها الصورة،
   فلا يوجد أي لحظة فراغ حتى لو فشل تحميل الصورة أو انقطع الإنترنت. */
function coinIcon(c,size){return '<img class="wallet-coin-image" src="'+(c==='APX'?'/icon.svg':'/api/coin-logo/'+encodeURIComponent(String(c)))+'" alt="'+esc(c)+'" width="'+(size||30)+'" height="'+(size||30)+'" loading="lazy" decoding="async">';}
/* حقن عملة APX ضمن المحفظة (الرصيد محفوظ لكل حساب) + سعرها الحيّ */
function injectApx(){
  if(!window.APX)return;
  if(typeof APX.cfg!=='function')return;
  var c=APX.cfg();
  if(c.enabled!==false){var tk=APX.ticker();PRICES[APX.SYM]={price:APX.live(),pct:parseFloat(tk.priceChangePercent)||0};}
  /* Keep balances received from /api/wallet/me; APX prices only, not local holdings. */
}
function mask(s){return HIDE?'∗∗∗∗∗∗':s;}
function walletValue(coin,amount){var p=priceOf(coin);return p===null?null:amount*p;}
function valuationText(v){return v===null||!Number.isFinite(v)?'السعر غير متاح':fmt(v,2)+' USDT';}
function renderBalances(){
  if(!WALLET_READY){if(!WALLET_ERROR)walletSkeleton("balList");return;}
  const hideSmall=$('hideSmall')&&$('hideSmall').checked;
  let rows=Object.keys(wallet).map(c=>({c:c,amt:+wallet[c]||0})).filter(r=>r.amt>0);
  rows.forEach(r=>{r.val=walletValue(r.c,r.amt);});
  if(hideSmall)rows=rows.filter(r=>r.val===null||r.val>=1);
  rows.sort((a,b)=>b.val-a.val);
  let total=0,pnlUsd=0;
  Object.keys(wallet).forEach(c=>{const amt=+wallet[c]||0;if(amt<=0)return;const v=walletValue(c,amt);if(v===null){return;}total+=v;const pm=PRICES[c+'USDT'];const pct=pm?pm.pct:0;if(pct)pnlUsd+=v-(v/(1+pct/100));});
  const base=total-pnlUsd;const pnlPct=base>0?(pnlUsd/base*100):0;const up=pnlUsd>=0;
  var missing=rows.filter(r=>r.val===null).length;
  $('heroBig').textContent=mask('$'+fmt(total,2)+(missing?' · تقييم جزئي':''));
  const hp=$('heroPnl');hp.className='pnl '+(up?'up':'dn');
  $('pnlVal').textContent='—';
  // إن وصلت أرقام «أرباح اليوم» الحقيقية من السيرفر فهي المرجع (تستثني الإيداع/السحب)
  if(window.TODAY_PNL&&typeof window.paintTodayPnl==='function')window.paintTodayPnl();
  const body=$('balList');
  if(!rows.length){
    if(body.dataset.sig!=='empty'){body.dataset.sig='empty';body.innerHTML='<div class="empty">'+T('wNoAssets')+'</div>';}
    return;
  }
  /* بناء مرة واحدة ثم تحديث الأرقام فقط — كان إعادة البناء كل ثانية
     تحذف أيقونة العملة فتُطلب من جديد وتختفي لحظياً (الوميض). */
  const sig=rows.map(r=>r.c).join(',');
  if(body.dataset.sig===sig && body.querySelector('.row[data-c]')){
    updateBalanceRows(body,rows);
    return;
  }
  body.dataset.sig=sig;
  body.innerHTML=rows.map(r=>{
    const pm=PRICES[r.c+'USDT'];const price=priceOf(r.c);const pct=pm?pm.pct:null;const u=pct>=0;
    const pxLine='$'+(price!=null?fmt(price,pdec(price)):'--')+(pct!=null?'<span class="pc '+(u?'up':'dn')+'">'+(u?'+':'')+pct.toFixed(2)+'%</span>':'');
    return '<div class="row" role="button" tabindex="0" title="فتح خيارات العملة" data-c="'+esc(r.c)+'">'+
     coinIcon(r.c)+
     '<div class="nm">'+coinHeading(r.c)+'<span class="px">'+pxLine+'</span></div>'+
     '<div class="rt"><div class="qty">'+mask(fmt(r.amt,r.c==='USDT'?2:6))+'</div><div class="val">≈ '+mask(valuationText(r.val))+'</div></div>'+
    '</div>';
  }).join('');
}

/* تحديث أرقام صفوف المحفظة الموجودة (الأيقونة لا تُلمس) */
function updateBalanceRows(body,rows){
  for(let i=0;i<rows.length;i++){
    const r=rows[i];
    const el=body.querySelector('.row[data-c="'+r.c+'"]');
    if(!el)continue;
    const pm=PRICES[r.c+'USDT'], price=priceOf(r.c), pct=pm?pm.pct:null;
    const name=el.querySelector('.wallet-name');if(name)name.textContent=coinName(r.c);
    const pxEl=el.querySelector('.px');
    if(pxEl){
      const html='$'+(price!=null?fmt(price,pdec(price)):'--')+(pct!=null?'<span class="pc '+((pct>=0)?'up':'dn')+'">'+((pct>=0)?'+':'')+pct.toFixed(2)+'%</span>':'');
      if(pxEl.innerHTML!==html)pxEl.innerHTML=html;
    }
    const qEl=el.querySelector('.qty');
    if(qEl){const t=mask(fmt(r.amt,r.c==='USDT'?2:6));if(qEl.textContent!==t)qEl.textContent=t;}
    const vEl=el.querySelector('.val');
    if(vEl){const t='≈ '+mask(valuationText(r.val));if(vEl.textContent!==t)vEl.textContent=t;}
  }
}
function renderFavs(){
  const body=$('favList');
  if(!FAVS.length){
    if(body.dataset.sig!=='empty'){body.dataset.sig='empty';body.innerHTML='<div class="empty">'+T('wNoAssets')+' — ⭐ '+T('mFav')+'</div>';}
    return;
  }
  const _fsig=FAVS.join(',');
  if(body.dataset.sig===_fsig && body.querySelector('.favrow[data-sym]')){updateFavRows(body);return;}
  body.dataset.sig=_fsig;
  body.innerHTML=FAVS.map(sym=>{
    const sp=splitSym(sym);const pm=PRICES[sym];const price=pm?pm.price:null;const pct=pm?pm.pct:null;
    const prev=pxPrev[sym];let dir='eq';if(price!=null&&prev!=null){if(price>prev)dir='up';else if(price<prev)dir='dn';}if(price!=null)pxPrev[sym]=price;
    const up=pct>=0;const al=ALERTS[sym];let alertHtml;
    if(al&&al.triggered){alertHtml='<span class="alerttag done">✓ تحقق '+(al.dir==='up'?'≥':'≤')+' '+fmt(al.target,pdec(al.target))+'</span>'+'<button class="setbtn" data-w-dynamic="rearm" data-w-value="'+sym+'">إعادة تفعيل</button>'+'<button class="clrbtn" data-w-dynamic="clearAlert" data-w-value="'+sym+'">حذف</button>';}
    else if(al){alertHtml='<span class="alerttag">🔔 عند '+(al.dir==='up'?'≥':'≤')+' '+fmt(al.target,pdec(al.target))+' '+esc(sp.quote)+'</span>'+'<button class="clrbtn" data-w-dynamic="clearAlert" data-w-value="'+sym+'">إلغاء</button>';}
    else{alertHtml='<div class="seg"><button class="on" data-d="up" data-w-dynamic="segPick">≥</button><button data-d="down" data-w-dynamic="segPick">≤</button></div>'+'<input id="al_'+sym+'" type="number" step="any" inputmode="decimal" placeholder="السعر المستهدف">'+'<button class="setbtn" data-w-dynamic="setAlert" data-w-value="'+sym+'">تفعيل التنبيه</button>';}
    return '<div class="favrow" data-sym="'+sym+'">'+
      '<div class="favtop">'+
        '<span class="star" data-w-dynamic="toggleFav" data-w-value="'+sym+'">'+STAR+'</span>'+
        coinIcon(sp.base,30)+
        '<div class="nm" style="cursor:pointer" data-w-dynamic="trade" data-w-value="'+esc(sym.toLowerCase())+'"><b>'+esc(sp.base)+'</b><span>'+esc(sp.base)+'/'+esc(sp.quote)+'</span></div>'+
        '<div class="rt"><div class="fpx '+dir+'">'+(price!=null?fmt(price,pdec(price)):'--')+'</div>'+(pct!=null?'<span class="tagpc '+(up?'up':'dn')+'">'+(up?'+':'')+pct.toFixed(2)+'%</span>':'')+'</div>'+
      '</div>'+
      '<div class="alertbox" data-sym="'+sym+'">'+alertHtml+'</div>'+
    '</div>';
  }).join('');
}
/* تحديث أرقام صفوف المفضلة فقط (الأيقونة والتنبيهات لا تُلمس) */
function updateFavRows(body){
  for(let i=0;i<FAVS.length;i++){
    const sym=FAVS[i];
    const el=body.querySelector('.favrow[data-sym="'+sym+'"]');
    if(!el)continue;
    const pm=PRICES[sym]; if(!pm)continue;
    const price=pm.price, pct=pm.pct;
    const pxEl=el.querySelector('.fpx');
    if(pxEl){
      const prev=pxPrev[sym];
      if(price!=null&&prev!==price){
        pxEl.textContent=price!=null?fmt(price,pdec(price)):'--';
        pxEl.classList.remove('up','dn','eq');
        if(prev!=null){void pxEl.offsetWidth;pxEl.classList.add(price>prev?'up':'dn');}
        pxPrev[sym]=price;
      }
    }
    const pcEl=el.querySelector('.tagpc');
    if(pcEl&&pct!=null){
      const up=pct>=0;
      const t=(up?'+':'')+pct.toFixed(2)+'%';
      if(pcEl.textContent!==t)pcEl.textContent=t;
      pcEl.classList.toggle('up',up);
      pcEl.classList.toggle('dn',!up);
    }
  }
}
function segPick(btn){const seg=btn.parentElement;[...seg.children].forEach(b=>b.classList.remove('on'));btn.classList.add('on');}
function setAlert(sym){const inp=$('al_'+sym);const v=parseFloat(inp.value);if(!isFinite(v)||v<=0){toast('أدخل سعراً صالحاً');return;}
  const box=inp.closest('.alertbox');const on=box.querySelector('.seg button.on');const dir=on?on.dataset.d:'up';
  ALERTS[sym]={target:v,dir:dir,triggered:false,createdAt:Date.now()};saveAlerts();renderFavs();
  const sp=splitSym(sym);toast('تم ضبط تنبيه '+sp.base+' عند '+(dir==='up'?'≥':'≤')+' '+fmt(v,pdec(v))+' '+sp.quote);
  if('Notification' in window&&Notification.permission==='default')askPerm();}
function clearAlert(sym){delete ALERTS[sym];saveAlerts();renderFavs();}
function rearm(sym){if(ALERTS[sym]){ALERTS[sym].triggered=false;delete ALERTS[sym].hitPrice;saveAlerts();renderFavs();}}
function toggleFav(sym){const i=FAVS.indexOf(sym);if(i>=0)FAVS.splice(i,1);saveFavs();renderFavs();}
window.segPick=segPick;window.setAlert=setAlert;window.clearAlert=clearAlert;window.rearm=rearm;window.toggleFav=toggleFav;
function checkAlerts(){
  Object.keys(ALERTS).forEach(sym=>{const al=ALERTS[sym];if(!al||al.triggered)return;const pm=PRICES[sym];if(!pm||pm.price==null)return;
    const hit=al.dir==='up'?(pm.price>=al.target):(pm.price<=al.target);
    if(hit){al.triggered=true;al.hitPrice=pm.price;saveAlerts();const sp=splitSym(sym);
      notify('🔔 تنبيه سعر '+sp.base,sp.base+'/'+sp.quote+' وصل إلى '+fmt(pm.price,pdec(pm.price))+' '+sp.quote);}
  });
}
async function poll(){try{const r=await fetch(API_BASE+MARKETS_PATH,{headers:{'Accept':'application/json'}});if(!r.ok)throw 0;const raw=await r.json();const arr=Array.isArray(raw)?raw:(Array.isArray(raw.data)?raw.data:Object.values(raw));
  const map=Object.assign({},PRICES);arr.forEach(d=>{const sym=d.symbol||d.s;if(!sym)return;const last=d.lastPrice!=null?d.lastPrice:(d.c!=null?d.c:(d.price!=null?d.price:d.p));const pct=d.priceChangePercent!=null?d.priceChangePercent:(d.P!=null?d.P:0);map[sym]={price:parseFloat(last),pct:parseFloat(pct)||0};});PRICES=map;injectApx();
  checkAlerts();renderBalances();renderFavs();
}catch(e){}}
if('Notification' in window&&Notification.permission==='default')$('permbar').style.display='flex';
/* ===== الرصيد يُقرأ من السيرفر (المصدر الموثوق) =====
   شحن الإدارة والتحويلات تُحدّث الرصيد على السيرفر، وهذه الصفحة تسحبه دورياً
   وتعكسه محلياً، كما ترسل نبضة نشاط لإظهار حالة "نشط" أثناء التصفّح. */
var TOK=SESS.token||localStorage.getItem('apex_token')||'';
/* ===== حالة التجميد (مفروضة خادميّاً — هذه مجرد واجهة تعكسها) ===== */
var FROZEN=false, FREEZE_UNTIL=null;
function freezeMsg(){return FREEZE_UNTIL?('⛔ الرصيد مجمّد حتى '+fmtFreezeUntil(FREEZE_UNTIL)):'⛔ الرصيد مجمّد';}
function fmtFreezeUntil(ts){try{var d=new Date(Number(ts));if(isNaN(d.getTime()))return '';var p=function(n){return(n<10?'0':'')+n;};return d.getFullYear()+'-'+p(d.getMonth()+1)+'-'+p(d.getDate())+' '+p(d.getHours())+':'+p(d.getMinutes());}catch(e){return '';}}
function applyFrozen(fu){FROZEN=!!fu;FREEZE_UNTIL=(fu&&fu.freezeUntil)?fu.freezeUntil:null;renderFrozen();}
async function loadFrozen(){if(!TOK)return;try{var r=await fetch('/api/auth/me',{headers:{'Authorization':'Bearer '+TOK}});if(!r.ok)return;var d=await r.json();var u=d.user||{};applyFrozen(!!u.frozen);if(u.frozen){FREEZE_UNTIL=u.freezeUntil||null;renderFrozen();}}catch(e){}}
function renderFrozen(){
  var msg=freezeMsg();
  var a=$('ovFrozen'),b=$('heroFrozen');
  if(a){a.style.display=FROZEN?'block':'none';a.textContent=msg;}
  if(b){b.style.display=FROZEN?'block':'none';b.textContent=msg+' — لا يمكن تنفيذ عمليات الإيداع أو السحب أو التحويل أو التداول';}
  document.querySelectorAll('.acts .act').forEach(function(el){el.style.opacity=FROZEN?'0.45':'';el.style.pointerEvents=FROZEN?'none':'';});
}
function frozenGuard(msg){if(FROZEN){toast(msg||(freezeMsg()+' — لا يمكن تنفيذ العملية'));return true;}return false;}
function saveWallet(){/* Server is the only balance source; no local wallet persistence. */}
function mirrorBalances(b){if(!b)return;for(var k in wallet){wallet[k]=0;}for(var k2 in b){wallet[String(k2).toUpperCase()]=Number(b[k2])||0;}injectApx();saveWallet();renderBalances();refreshHeldPrices().then(function(){renderBalances();renderOverview();});}
async function pullWallet(){if(!TOK)return;return refreshWalletSummary();}
function syncSeen(){if(!TOK)return;fetch('/api/wallet/presence',{method:'GET',cache:'no-store',headers:{'Authorization':'Bearer '+TOK}}).catch(function(){});}
/* ===== إشعارات المحفظة (الإيداعات/السحوبات/التحويلات) ===== */
var NOTIFS=[], _notifLastAt=0, _notifFirst=true, NOTIF_FILTER='all';
function notifTime(ts){try{return new Date(ts).toLocaleString('en-GB',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'});}catch(e){return '';}}
function notifDay(ts){try{var d=new Date(ts);var now=new Date();var y=new Date(now);y.setDate(now.getDate()-1);
  if(d.toDateString()===now.toDateString())return 'اليوم';
  if(d.toDateString()===y.toDateString())return 'أمس';
  return d.toLocaleDateString('en-GB',{year:'numeric',month:'2-digit',day:'2-digit'});}catch(e){return '';}}
function notifFilter(f){NOTIF_FILTER=f;try{document.querySelectorAll('#notifSheet .recfilters button').forEach(function(b){b.classList.toggle('on',b.dataset.nf===f);});}catch(e){}renderNotif();}
window.notifFilter=notifFilter;
async function pullNotif(){
  if(!TOK)return;
  try{var r=await fetch('/api/notifications',{headers:{'Authorization':'Bearer '+TOK}});if(!r.ok)return;
    var d=await r.json();NOTIFS=(d.notifications||[]).filter(n=>n.userVisible!==false&&!/^admin(?:_|$)/i.test(String(n.type||'')));var unread=NOTIFS.filter(n=>!n.read).length;
    var b=document.getElementById('notifBadge');
    if(b){if(unread>0){b.textContent=unread>99?'99+':String(unread);b.style.display='flex';}else{b.style.display='none';}}
    /* تنبيه صوتي + toast عند وصول إشعار جديد (لا يعمل عند أول تحميل) */
    var newest=NOTIFS.length?Math.max.apply(null,NOTIFS.map(function(n){return +n.at||0;})):0;
    if(!_notifFirst && newest>_notifLastAt){
      var fresh=NOTIFS.filter(function(n){return (+n.at||0)>_notifLastAt;});
      if(fresh[0]){try{beep();}catch(e){}toast('🔔 '+(fresh[0].title||'إشعار جديد'));}
    }
    if(newest>_notifLastAt)_notifLastAt=newest;
    _notifFirst=false;
    if(document.getElementById('notifSheet').style.display==='flex')renderNotif();
  }catch(e){}
}
function renderNotif(){
  var el=document.getElementById('notifBody');if(!el)return;
  var arr=NOTIFS.slice().sort(function(a,b){return (+b.at||0)-(+a.at||0);});
  if(NOTIF_FILTER==='unread')arr=arr.filter(function(n){return !n.read;});
  else if(NOTIF_FILTER!=='all')arr=arr.filter(function(n){return (n.kind||'admin')===NOTIF_FILTER;});
  if(!arr.length){el.innerHTML='<div style="text-align:center;color:var(--muted);padding:40px 0">لا توجد إشعارات '+(NOTIF_FILTER==='all'?'بعد':'في هذا القسم')+'</div>';return;}
  var html='',lastDay='';
  arr.forEach(function(n){
    var day=notifDay(n.at);
    if(day!==lastDay){html+='<div style="color:var(--muted);font-size:11.5px;font-weight:800;margin:10px 4px 7px">'+day+'</div>';lastDay=day;}
    var unread=!n.read;
    var isMoney=(n.kind||'')==='money';
    var isAdmin=(n.kind||'')==='admin'&&!n.system;
    var isHi=isMoney||isAdmin;
    var tagTxt=isMoney?'مالي':(isAdmin?'إدارة':'نظام');
    html+='<div style="display:flex;gap:10px;background:'+(unread?'var(--panel2)':'var(--panel)')+';border:1px solid var(--border);border-radius:12px;padding:12px 13px;margin-bottom:9px">'+
      '<div style="width:34px;height:34px;flex:0 0 auto;border-radius:10px;background:'+(unread?'#f0b90b22':'var(--panel2)')+';display:flex;align-items:center;justify-content:center"><svg viewBox="0 0 24 24" style="width:17px;height:17px;stroke:'+(unread?'#f0b90b':'var(--muted)')+';fill:none;stroke-width:2"><path d="M18 8a6 6 0 10-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 01-3.4 0"/></svg></div>'+
      '<div style="flex:1;min-width:0"><div style="font-weight:800;font-size:13.5px;display:flex;align-items:center;gap:6px">'+esc(n.title||'إشعار')+(unread?'<span style="width:7px;height:7px;border-radius:50%;background:var(--red,#f6465d);display:inline-block"></span>':'')+'<span style="margin-inline-start:auto;font-size:10px;font-weight:800;color:'+(isHi?'var(--gold2)':'var(--muted)')+';background:'+(isHi?'rgba(224,166,21,.12)':'var(--panel2)')+';border-radius:6px;padding:2px 7px">'+tagTxt+'</span></div>'+
      '<div style="color:var(--muted);font-size:12.5px;margin-top:3px;line-height:1.6">'+esc(n.body||'')+'</div>'+
      '<div style="color:var(--muted);font-size:11px;margin-top:5px">'+notifTime(n.at)+'</div></div></div>';
  });
  el.innerHTML=html;
}
async function markAllNotif(){
  if(!TOK)return;
  var unreadIds=NOTIFS.filter(function(n){return !n.read;}).map(function(n){return n.id;});
  for(var i=0;i<unreadIds.length;i++){try{await fetch('/api/notifications/read',{method:'POST',headers:{'Content-Type':'application/json','Authorization':'Bearer '+TOK},body:JSON.stringify({id:unreadIds[i]})});}catch(e){}}
  NOTIFS.forEach(function(n){n.read=true;});
  var b=document.getElementById('notifBadge');if(b)b.style.display='none';
  renderNotif();
}
function openNotif(){var s=document.getElementById('notifSheet');if(!s)return;s.style.display='flex';renderNotif();pullNotif();}
function closeNotif(){var s=document.getElementById('notifSheet');if(s)s.style.display='none';}
/* للمستخدم المُسجّل: السيرفر هو المصدر الوحيد للرصيد، لذا لا نعرض أي رصيد مخزّن
   محلياً قديم (لتجنّب ظهوره ثم اختفائه)؛ ننتظر ردّ السيرفر. */
if(TOK){for(var _k in wallet)wallet[_k]=0;}
injectApx();renderBalances();renderFavs();poll();
/* ===== توفير باندويث (خطة Render المجانية) =====
   كانت الصفحة تطلب 12 مرة/دقيقة لكل زائر مفتوح.
   الآن 15 ثانية أثناء العرض، وتوقف تام عند إخفاء التبويب. */
var POLL_MS=15000,_pollTimer=null;
function _startPoll(){if(_pollTimer)return;_pollTimer=setInterval(function(){if(!document.hidden)poll();},POLL_MS);}
function _stopPoll(){if(_pollTimer){clearInterval(_pollTimer);_pollTimer=null;}}
document.addEventListener('visibilitychange',function(){
  if(document.hidden){_stopPoll();}else{_startPoll();try{poll();}catch(e){}}
});
window.addEventListener('pagehide',_stopPoll);
_startPoll();
/* تحديث APX لحظياً مع حركة الشارت + أي تغيير من الإدارة */
/* تحديث حيّ للسعر كل 3 ثوان (بدل ثانية) — renderBalances أصبحت تحدّث
   الأرقام فقط لا تبني الصفوف، فالأيقونات ثابتة ولا ترمش. */
/* APX محلي بالكامل (بلا شبكة) — تحديث العرض فقط عند حركته فعلياً */
if(window.APX){APX.onChange&&APX.onChange(function(){injectApx();renderBalances();});setInterval(function(){if(!document.hidden){injectApx();renderBalances();}},10000);}
/* مزامنة الحساب: أبطأ + تتوقف عند إخفاء التبويب (كانت 8ث/12ث دائماً) */
if(TOK){
  pullWallet();syncSeen();pullNotif();
  var _wt=[];
  function _startWt(){
    if(_wt.length)return;
    _wt.push(setInterval(function(){if(!document.hidden)pullWallet();},30000));
    _wt.push(setInterval(function(){if(!document.hidden)syncSeen();},60000));
    _wt.push(setInterval(function(){if(!document.hidden)pullNotif();},45000));
  }
  function _stopWt(){_wt.forEach(clearInterval);_wt=[];}
  document.addEventListener('visibilitychange',function(){
    if(document.hidden)_stopWt();else{_startWt();pullWallet();}
  });
  _startWt();
}

;

/* ===== محفظة العقود الآجلة (منفصلة عن الفوري) + التحويل الداخلي ===== */
var FUT={bal:{},dir:'spot2fut'};
/* هامش الصفقات المفتوحة + الربح/الخسارة غير المحقق (نفس مفتاح صفحة العقود)
   حتى لا يظهر رصيد العقود منقوصاً: المحجوز يُضاف للرصيد، والربح/الخسارة يتحرك. */
function futPosStats(){return {locked:FUT.state?Number(FUT.state.lockedMargin)+Number(FUT.state.reservedMargin):0,upnl:FUT.state?FUT.state.unrealizedPnl:null};}
function futEquityUSDT(){var d=FUT.state;return d&&d.equity!==null&&Number.isFinite(Number(d.equity))?Number(d.equity):NaN;}
function usdValue(cur,amt){return walletValue(cur,+amt||0);}
function switchAccView(v){
  document.querySelectorAll('.accnav button').forEach(function(b){b.classList.toggle('on',b.dataset.v===v);});
  document.querySelectorAll('.accview').forEach(function(el){el.classList.toggle('on',el.id==='view-'+v);});
  if(v==='overview'){renderOverview();try{loadStocksUsd();}catch(e){}}
  if(v==='futures')renderFutures();
  if(v==='funding')openXfer();
}
window.switchAccView=switchAccView;
/* ===== السحب بالإصبع بين تبويبات الحساب =====
   سحب لليمين ينتقل للتبويب التالي (نظرة عامة ← فورية ← العقود الآجلة ← التمويل)
   وسحب لليسار يرجع للتبويب السابق. الضغط على التابات يبقى شغّالاً كما هو. */
var ACC_ORDER=['overview','spot','futures','stocks','funding'];
function curAccView(){
  var b=document.querySelector('.accnav button.on');
  return (b&&b.dataset.v)||'overview';
}
function accStep(dir){
  var i=ACC_ORDER.indexOf(curAccView());if(i<0)i=0;
  var j=i+dir;if(j<0)j=0;if(j>ACC_ORDER.length-1)j=ACC_ORDER.length-1;
  if(j===i)return false;
  switchAccView(ACC_ORDER[j]);return true;
}
function swipeBlocked(t){
  try{
    if(!t||!t.closest)return true;
    if(t.closest('input,textarea,select,button,a,canvas,.recfilters,.recbody,.list,.recdetail.show,.recsheet.show'))return true;
    var ns=document.getElementById('notifSheet');
    if(ns&&ns.style.display&&ns.style.display!=='none')return true;
  }catch(e){return true;}
  return false;
}
(function(){
  var sx=0,sy=0,st=0,act=false,lock=false;
  document.addEventListener('touchstart',function(e){
    if(e.touches.length!==1){act=false;return;}
    var t=e.target;
    lock=swipeBlocked(t);
    if(lock){act=false;return;}
    act=true;sx=e.touches[0].clientX;sy=e.touches[0].clientY;st=Date.now();
  },{passive:true});
  document.addEventListener('touchend',function(e){
    if(!act)return;act=false;
    var t=e.changedTouches&&e.changedTouches[0];if(!t)return;
    var dx=t.clientX-sx,dy=t.clientY-sy;
    if(Date.now()-st>900)return;
    if(Math.abs(dx)<60)return;
    if(Math.abs(dy)>Math.abs(dx)*0.8)return;
    if(accStep(dx>0?1:-1)){try{navigator.vibrate&&navigator.vibrate(6);}catch(err){}}
  },{passive:true});
  document.addEventListener('touchcancel',function(){act=false;},{passive:true});
})();
async function fetchFutures(){return refreshNativeWallet();}
var MISSING_VALUATION=[];
function spotTotal(){var t=0;MISSING_VALUATION=[];for(var c in wallet){var a=+wallet[c]||0;if(a>0){var v=usdValue(c,a);if(v===null){MISSING_VALUATION.push(c);continue;}t+=v;}}return t;}
function futTotal(){return futEquityUSDT();}
/* ألوان مخطط التوزيع + تاريخ القيمة للرسم المصغّر */
var DIST_COLORS=['#f0b90b','#2f80ed','#0ecb81','#f6465d','#9b59b6','#1abc9c','#e67e22','#8a94a3'];
var OV_HIST=[];
function combinedHoldings(){
  var m={};
  for(var c in wallet){var a=+wallet[c]||0;if(a>0)m[c]=(m[c]||0)+a;}
  for(var f in FUT.bal){if(f==='USDT')continue;var b=+FUT.bal[f]||0;if(b>0)m[f]=(m[f]||0)+b;}
  var _feq=futEquityUSDT();if(_feq>0)m['USDT']=(m['USDT']||0)+_feq;
  var rows=Object.keys(m).map(function(c){return{c:c,amt:m[c],val:usdValue(c,m[c])};});
  rows.sort(function(a,b){return b.val-a.val;});return rows;
}
function renderSpark(){
  var el=$('ovSpark');if(!el)return;var p=el.querySelector('path');if(!p)return;
  var h=OV_HIST.slice(-40);
  if(h.length<2){p.setAttribute('d','');return;}
  var mn=Math.min.apply(null,h),mx=Math.max.apply(null,h),rng=(mx-mn)||1;
  var W=92,H=40,pad=3;
  var d=h.map(function(v,i){var x=pad+i*(W-2*pad)/(h.length-1);var y=H-pad-((v-mn)/rng)*(H-2*pad);return (i?'L':'M')+x.toFixed(1)+' '+y.toFixed(1);}).join(' ');
  var up=h[h.length-1]>=h[0];
  p.setAttribute('d',d);p.setAttribute('stroke',up?'#0ecb81':'#f6465d');
}
/* ===== عملة عرض الرصيد (USDT / BTC / BNB / ...) كما في المنصات الكبرى ===== */
var DISPLAY_CURS=['USDT','BTC','ETH','BNB','SOL','XRP','ADA','DOGE','USDC','TRX','TON','LTC'];
var DISPLAY_CUR=(function(){try{var c=String(localStorage.getItem('apex_display_cur')||'USDT').toUpperCase();return DISPLAY_CURS.indexOf(c)>=0?c:'USDT';}catch(e){return 'USDT';}})();
function displayCur(){return DISPLAY_CUR;}
function displayRate(c){c=c||DISPLAY_CUR;if(c==='USDT')return 1;var p=priceOf(c);return (p>0)?p:null;}
function fmtDisplayAmt(v,c){if(v===null||!isFinite(v))return '—';c=c||DISPLAY_CUR;if(c==='USDT')return fmt(v,2);var a=Math.abs(v);if(a>=1000)return fmt(v,2);if(a>=1)return fmt(v,4);if(a>=0.01)return fmt(v,6);return fmt(v,8);}
function closeDisplayCurMenu(){var m=$('ovCurMenu'),b=$('ovCurBtn');if(m)m.hidden=true;if(b)b.setAttribute('aria-expanded','false');}
function paintDisplayCur(){
  if($('ovCurCode'))$('ovCurCode').textContent=DISPLAY_CUR;
  var menu=$('ovCurMenu');if(!menu)return;
  Array.prototype.forEach.call(menu.querySelectorAll('.ovcur-it'),function(it){
    var c=it.getAttribute('data-cur'),on=c===DISPLAY_CUR;
    it.classList.toggle('on',on);it.setAttribute('aria-selected',on?'true':'false');
    var sm=it.querySelector('small');if(sm){var p=displayRate(c);sm.textContent=c==='USDT'?'$1.00':(p?('$'+fmt(p,pdec(p))):'—');}
  });
}
function renderDisplayCurMenu(){
  var menu=$('ovCurMenu');if(!menu)return;
  menu.innerHTML='';
  DISPLAY_CURS.forEach(function(c){
    var hasPx=c==='USDT'||displayRate(c)!==null;
    var b=document.createElement('button');b.type='button';b.className='ovcur-it'+(c===DISPLAY_CUR?' on':'')+(hasPx?'':' na');b.setAttribute('role','option');b.setAttribute('data-cur',c);b.setAttribute('aria-selected',c===DISPLAY_CUR?'true':'false');if(!hasPx)b.setAttribute('aria-disabled','true');
    var nm=document.createElement('b');nm.textContent=c;b.appendChild(nm);
    var sm=document.createElement('small');var p=displayRate(c);sm.textContent=c==='USDT'?'$1.00':(p?('$'+fmt(p,pdec(p))):'—');b.appendChild(sm);
    var ok=document.createElement('span');ok.className='ovcur-ok';ok.textContent='✓';b.appendChild(ok);
    b.addEventListener('click',function(){setDisplayCur(c);});
    menu.appendChild(b);
  });
}
function openDisplayCurMenu(){var m=$('ovCurMenu'),b=$('ovCurBtn');if(!m||!b)return;renderDisplayCurMenu();m.hidden=false;b.setAttribute('aria-expanded','true');}
function setDisplayCur(c){
  c=String(c||'').toUpperCase();if(DISPLAY_CURS.indexOf(c)<0)return;
  if(c!=='USDT'&&displayRate(c)===null){toast('سعر '+c+' غير متاح حالياً');return;}
  DISPLAY_CUR=c;try{localStorage.setItem('apex_display_cur',c);}catch(e){}
  closeDisplayCurMenu();paintDisplayCur();renderOverview();
}
function initDisplayCur(){
  /* زر العملة صار جوّا الرقم جنب USDT — الربط عبر التفويض حتى يبقى شغال بعد أي إعادة رسم */
  document.addEventListener('click',function(e){
    var t=e.target;
    var b=t&&t.closest?t.closest('#ovCurBtn'):null;
    if(b){e.stopPropagation();var m=$('ovCurMenu');if(!m)return;if(m.hidden)openDisplayCurMenu();else closeDisplayCurMenu();return;}
    var mm=$('ovCurMenu');if(mm&&!mm.hidden&&!(t&&t.closest&&t.closest('#ovCurMenu')))closeDisplayCurMenu();
  });
  document.addEventListener('keydown',function(e){if(e.key==='Escape')closeDisplayCurMenu();});
  paintDisplayCur();
}
/* الرقم الكبير + زر عملة العرض جنبه (USDT ⌄) مثل المنصات الكبرى */
function ensureBigCur(){
  var big=$('ovBig');if(!big)return;
  if(big.querySelector('#ovCurBtn'))return;
  big.innerHTML='<span id="ovBigAmt">—</span> <button type="button" class="ovcur-unit" id="ovCurBtn" aria-haspopup="listbox" aria-expanded="false" aria-label="تغيير عملة عرض الرصيد"><span id="ovCurCode">'+esc(DISPLAY_CUR)+'</span><svg aria-hidden="true" class="ovcur-chev" viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"></path></svg></button>';
}
/* ===== قيمة الأسهم (محفظة التمويل التقليدي) — تُضاف إلى «إجمالي الأصول» بالنظرة العامة فقط =====
   تُقرأ من نفس مسار تبويب «الأسهم» /api/stocks/trade/portfolio (قراءة فقط).
   نقد الأسهم هو نفسه USDT الفوري فلا نضيفه مرتين — نضيف قيمة الحيازات فقط. */
var STK_USD=null,STK_ERR=false,STK_AT=0,_stkFlight=null,STK_READY=false,STK_BOOT=Date.now();
function loadStocksUsd(){
  if(!TOK||_stkFlight)return _stkFlight||Promise.resolve();
  if(Date.now()-STK_AT<12000)return Promise.resolve();
  _stkFlight=fetch('/api/stocks/trade/portfolio',{headers:{Authorization:'Bearer '+TOK},cache:'no-store'})
    .then(function(r){if(!r.ok)throw Error('http_'+r.status);return r.json();})
    .then(function(d){var v=d&&d.summary?Number(d.summary.holdingsValueUsd):NaN;if(!isFinite(v))throw Error('bad_summary');STK_USD=v;STK_ERR=false;})
    .catch(function(){STK_ERR=true;})
    .then(function(){STK_AT=Date.now();_stkFlight=null;STK_READY=true;try{renderOverview();}catch(e){}});
  return _stkFlight;
}
window.loadStocksUsd=loadStocksUsd;
/* إزالة صناديق (الفوري/العقود/الأسهم) من النظرة العامة — يبقى الرقم وتحته القيمة بالدولار بخط صغير باهت */
function stripOverviewExtras(){
  try{var c=document.querySelector('#view-overview .ovchips');if(c&&c.parentNode)c.parentNode.removeChild(c);}catch(e){}
}
window.stripOverviewExtras=stripOverviewExtras;
try{stripOverviewExtras();}catch(e){}
if(TOK){
  setTimeout(function(){loadStocksUsd();},0);
  setInterval(function(){var v=document.getElementById('view-overview');if(!document.hidden&&v&&v.classList.contains('on'))loadStocksUsd();},20000);
}
function renderOverview(){
  if(!WALLET_READY){if(!WALLET_ERROR)walletSkeleton('ovList');return;}
  /* ننتظر قيمة الأسهم (نجاحاً أو فشلاً) قبل أول عرض حتى يظهر الرصيد كاملاً من أول مرة — بحد أقصى 6 ثوانٍ */
  if(TOK&&!STK_READY&&(Date.now()-STK_BOOT)<6000)return;
  if(typeof renderFrozen==='function')renderFrozen();
  var s=spotTotal(),f=futTotal(),futOk=Number.isFinite(f);var total=s+(futOk?f:0);var _miss=MISSING_VALUATION.slice();if(!futOk)_miss.push('العقود');var _note=$('valNote');if(!_note){_note=document.createElement('p');_note.id='valNote';_note.setAttribute('role','status');$('ovBig').closest('.hero').after(_note);}
  if(WALLET_SUMMARY){s=WALLET_SUMMARY.spotUsd;f=WALLET_SUMMARY.futuresUsd;total=WALLET_SUMMARY.displayTotalUsd??WALLET_SUMMARY.totalUsd;_miss=WALLET_SUMMARY.missingPrices.slice();if(f===null)_miss.push('العقود');var ref=Object.keys(WALLET_SUMMARY.prices).filter(c=>WALLET_SUMMARY.prices[c].status==='reference');_note.textContent=(WALLET_SUMMARY.displayBasis==='priced_assets_only'?'تقييم جزئي للأصول المسعّرة فقط. ':'')+(_miss.length?'لم يكتمل تقييم: '+_miss.join('، ')+'. ':'')+(ref.length?'تقييم مرجعي بالدولار: '+ref.join('، ')+'؛ ليس سعراً لتنفيذ التداول. ':'')+(WALLET_SUMMARY.status==='stale'?'بعض الأسعار من آخر تحديث متاح.':'');_note.hidden=!_note.textContent;}else total=null;
  /* إجمالي الأصول الشامل = الفوري + العقود + الأسهم + التوقّعات المفتوحة (نفس رقم الصفحة الرئيسية).
     السيرفر يرسل grandTotalUsd جاهزاً؛ ولو ما وصل (نسخة قديمة) نرجع لجمع الأسهم محلياً كما كان. */
  var _grand=(WALLET_SUMMARY&&WALLET_SUMMARY.grandTotalUsd!=null&&Number.isFinite(Number(WALLET_SUMMARY.grandTotalUsd)))?Number(WALLET_SUMMARY.grandTotalUsd):null;
  var stkUsd=(WALLET_SUMMARY&&WALLET_SUMMARY.stocksUsd!=null&&Number.isFinite(Number(WALLET_SUMMARY.stocksUsd)))?Number(WALLET_SUMMARY.stocksUsd):((STK_USD!==null&&Number.isFinite(STK_USD))?STK_USD:0);
  var predUsd=(WALLET_SUMMARY&&WALLET_SUMMARY.predictUsd!=null&&Number.isFinite(Number(WALLET_SUMMARY.predictUsd)))?Number(WALLET_SUMMARY.predictUsd):0;
  if(_grand!==null)total=_grand;
  else if(total!==null&&Number.isFinite(total)&&stkUsd>0)total+=stkUsd;
  if(STK_ERR&&total!==null&&Number.isFinite(total)){_note.textContent=(_note.textContent?_note.textContent+' ':'')+'تعذّر تقييم الأسهم.';_note.hidden=false;}
  paintDisplayCur();
  var _cur=DISPLAY_CUR,_rate=displayRate(_cur),_amt=(total!==null&&Number.isFinite(total)&&_rate)?total/_rate:null;
  ensureBigCur();
  if($('ovBigAmt'))$('ovBigAmt').textContent=mask(_amt===null?'—':fmtDisplayAmt(_amt,_cur));
  if($('ovCurCode'))$('ovCurCode').textContent=_cur;
  if($('ovLoc'))$('ovLoc').textContent=mask((total!==null&&Number.isFinite(total))?'≈ $'+fmt(total,2):'—');
  stripOverviewExtras();
  // أرباح وخسائر اليوم: من تغيّر قيمة المحفظة فعلياً (سيرفر) مع استثناء
  // الإيداع/السحب. لو تعذّر الاتصال نرجع لحساب تغيّر 24 ساعة كتقدير مؤقت.
  var rows=combinedHoldings();
  if(window.TODAY_PNL&&typeof window.paintTodayPnl==='function'){window.paintTodayPnl();}
  else{if($('ovPnlAmt'))$('ovPnlAmt').textContent='—';if($('ovPnlPct'))$('ovPnlPct').textContent='—';}
  // mini chart history (session rolling, builds up as the page runs)
  if(Number.isFinite(total)&&(total>0||OV_HIST.length)&&!(window.TODAY_PNL&&Array.isArray(window.TODAY_PNL.sparkPnl)&&window.TODAY_PNL.sparkPnl.length>1)){OV_HIST.push(total);if(OV_HIST.length>60)OV_HIST.shift();}
  renderSpark();
  // distribution bar + legend (top assets by value)
  var bar=$('ovDist'),leg=$('ovLegend');
  if(bar&&leg){
    if((!rows.length&&!(stkUsd>0))||!Number.isFinite(total)||total<=0){bar.innerHTML='<span style="width:100%;background:var(--panel2)"></span>';leg.innerHTML='';}
    else{
      var priced=rows.filter(r=>r.val!==null&&Number.isFinite(r.val)&&r.val>0);
      if(predUsd>0)priced=priced.concat([{c:'التوقعات',val:predUsd}]);
      if(stkUsd>0)priced=priced.concat([{c:'الأسهم',val:stkUsd}]);
      priced=priced.sort(function(a,b){return b.val-a.val;});
      var distTotal=priced.reduce((a,r)=>a+r.val,0);
      var top=priced.slice(0,7),others=priced.slice(7).reduce(function(a,r){return a+r.val;},0);
      var segs=top.map(function(r,i){return{c:r.c,val:r.val,col:DIST_COLORS[i%DIST_COLORS.length]};});
      if(others>0)segs.push({c:'أخرى',val:others,col:DIST_COLORS[7]});
      bar.innerHTML=segs.map(function(x){var w=(x.val/distTotal*100);return '<span style="width:'+w.toFixed(2)+'%;background:'+x.col+'"></span>';}).join('');
      leg.innerHTML=segs.map(function(x){return '<span class="lg"><i style="background:'+x.col+'"></i>'+esc(x.c)+' '+(x.val/distTotal*100).toFixed(1)+'%</span>';}).join('');
    }
  }
  // combined asset list — يُبنى مرة ثم تُحدَّث أرقامه فقط (بلا وميض أيقونات)
  var body=$('ovList');
  if(body){
    var _osig=rows.map(function(r){return r.c;}).join(',');
    if(!rows.length){
      if(body.dataset.sig!=='empty'){body.dataset.sig='empty';body.innerHTML='<div class="empty">لا توجد أصول بعد</div>';}
    }
    else if(body.dataset.sig===_osig && body.querySelector('.row[data-c]')){
      updateBalanceRows(body,rows);
    }
    else{body.dataset.sig=_osig;
    body.innerHTML=rows.map(function(r){
      var pm=PRICES[r.c+'USDT'];var price=priceOf(r.c);var pct=pm?pm.pct:null;var u=pct>=0;
      var pxLine='$'+(price!=null?fmt(price,pdec(price)):'--')+(pct!=null?'<span class="pc '+(u?'up':'dn')+'">'+(u?'+':'')+pct.toFixed(2)+'%</span>':'');
      return '<div class="row" role="button" tabindex="0" title="فتح خيارات العملة" data-c="'+esc(r.c)+'">'+coinIcon(r.c)+
       '<div class="nm">'+coinHeading(r.c)+'<span class="px">'+pxLine+'</span></div>'+
       '<div class="rt"><div class="qty">'+mask(fmt(r.amt,r.c==='USDT'?2:6))+'</div><div class="val">≈ '+mask(valuationText(r.val))+'</div></div>'+'</div>';
    }).join('');}
  }
}
function renderFutures(){
 if(!WALLET_READY){if(!WALLET_ERROR)walletSkeleton("futList");return;}
 var d=FUT.state;if($('futBig'))$('futBig').textContent=mask(d?'$'+fmt(d.walletBalance,2):'—');
 var brk=$('futBrk');if(brk)brk.textContent=d?'المتاح للتحويل: '+mask(fmt(d.cash,2)+' USDT')+' · المحجوز بالصفقات: '+mask(fmt(d.lockedMargin,2)+' USDT')+' · محجوز بالأوامر: '+mask(fmt(d.reservedMargin,2)+' USDT')+' · غير محقق: '+mask(d.unrealizedPnl===null?'سعر المارك غير متاح':fmt(d.unrealizedPnl,2)+' USDT')+' · صافي الحساب: '+mask(d.equity===null?'التقييم غير مكتمل':fmt(d.equity,2)+' USDT'):'جارٍ تحديث الحساب…';
 var body=$('futList');if(!body)return;
 if(!d){body.textContent='تعذّر تأكيد حساب العقود. التحويل متوقف حتى يؤكد الخادم حالته.';return;}
 if(d.walletBalance===0){body.textContent='لا يوجد رصيد في محفظة العقود — حوّل من الفوري';return;}
 var row=document.createElement('div');row.className='row';var icon=document.createElement('span');icon.innerHTML=coinIcon('USDT');var nm=document.createElement('div');nm.className='nm';var name=document.createElement('b');name.textContent='USDT';var note=document.createElement('span');note.className='px';note.textContent='رصيد المحفظة النقدي + الهامش المحجوز';nm.append(name,note);var rt=document.createElement('div');rt.className='rt';var qty=document.createElement('div');qty.className='qty';qty.textContent=mask(fmt(d.walletBalance,2));var val=document.createElement('div');val.className='val';val.textContent=d.equity===null?'قيمة السوق بانتظار سعر المارك':'صافي الحساب ≈ '+mask(fmt(d.equity,2)+' USDT');rt.append(qty,val);row.append(icon,nm,rt);body.replaceChildren(row);
}
/* ===== التحويل الداخلي ===== */
function futSpotAvailOf(st){if(!st)return null;var ks=['spotAvailable','spot','spotAvailableUsdt','spotUsdt','spotAvailableUSD','spotBalance','availableSpot'];for(var i=0;i<ks.length;i++){var x=st[ks[i]];if(x==null||x==='')continue;var n=Number(x);if(Number.isFinite(n))return n>0?n:0;}return null;}function spotAvailUSDT(){if(!FUT.state)return 0;var v=futSpotAvailOf(FUT.state);if(v!==null)return v;var t=Number(wallet&&wallet.USDT);if(!Number.isFinite(t)||t<=0)return 0;var lk=Number((WALLET_SUMMARY&&WALLET_SUMMARY.locked&&WALLET_SUMMARY.locked.USDT)||0);if(Number.isFinite(lk)&&lk>0)t-=lk;return t>0?t:0;}function futAvailUSDT(){if(!FUT.state)return 0;var v=Number(FUT.state.cash);return Number.isFinite(v)&&v>0?v:0;}function srcBal(){return {USDT:FUT.dir==='spot2fut'?spotAvailUSDT():futAvailUSDT()};}function dstBal(){return {USDT:FUT.dir==='spot2fut'?futAvailUSDT():spotAvailUSDT()};}
function openXfer(keepDir){
  if(!keepDir&&FUT.state){try{if((+srcBal().USDT||0)<=0&&(+dstBal().USDT||0)>0)FUT.dir=FUT.dir==='spot2fut'?'fut2spot':'spot2fut';}catch(e){}}
  $('xFromLbl').textContent=FUT.dir==='spot2fut'?'المحفظة الفورية':'العقود الآجلة';
  $('xToLbl').textContent=FUT.dir==='spot2fut'?'العقود الآجلة':'المحفظة الفورية';
  var src=srcBal();var curs=['USDT'];
  if(curs.indexOf('USDT')<0)curs.unshift('USDT');
  var sel=$('xCur');var prev=sel.value;sel.innerHTML=curs.map(function(c){return '<option value="'+esc(c)+'">'+esc(c)+'</option>';}).join('');
  if(prev&&curs.indexOf(prev)>=0)sel.value=prev;
  updateXferAvail();
}
function updateXferAvail(){var el=$('xAvail');if(!el)return;if(!FUT.state){el.textContent='المتاح: — (بانتظار تأكيد الخادم)';return;}var sel=$('xCur');var c=(sel&&sel.value)||'USDT';var a=+srcBal()[c]||0;var o=+dstBal()[c]||0;var txt='المتاح: '+fmt(a,c==='USDT'?2:8)+' '+c;if(a<=0&&o>0){txt+=' — رصيدك في '+(FUT.dir==='spot2fut'?'العقود الآجلة':'المحفظة الفورية')+': '+fmt(o,c==='USDT'?2:8)+' '+c+' (بدّل الاتجاه)';}else if(c==='USDT'&&FUT.dir==='spot2fut'){var lb=Number((WALLET_SUMMARY&&WALLET_SUMMARY.locked&&WALLET_SUMMARY.locked.USDT)||0);if(lb>0)txt+=' — محجوز بأوامر مفتوحة: '+fmt(lb,2)+' USDT';}el.textContent=txt;}
window.updateXferAvail=updateXferAvail;
function xferSwap(){FUT.dir=FUT.dir==='spot2fut'?'fut2spot':'spot2fut';$('xAmt').value='';openXfer(true);}
window.xferSwap=xferSwap;
function xferMax(){if(!FUT.state)return toast('حدّث الحساب لتأكيد الرصيد المتاح');var c=$('xCur').value||'USDT';$('xAmt').value=(+srcBal()[c]||0);}
window.xferMax=xferMax;
async function doTransfer(){return sendNativeTransfer();}
window.doTransfer=doTransfer;
/* دمج إخفاء الرصيد مع العروض الجديدة */
var _origToggleEye=toggleEye;
window.toggleEye=toggleEye=function(){_origToggleEye();renderOverview();renderFutures();};
if(TOK){setTimeout(fetchFutures,0);setInterval(function(){if(!document.hidden)fetchFutures();},15000);}
if(TOK){loadFrozen();setInterval(function(){if(!document.hidden)loadFrozen();},45000);}
/* رسم الواجهة محلي 100% (بلا شبكة) — أبطأ قليلاً لتوفير المعالج */
setInterval(function(){if(document.hidden)return;renderOverview();if($('view-futures').classList.contains('on'))renderFutures();},15000);
try{var _av=new URLSearchParams(location.search).get('acc')||(location.hash||'').replace('#','');
  if(_av==='futures'||_av==='spot'||_av==='funding'||_av==='overview')switchAccView(_av);}catch(e){}
renderOverview();
try{initDisplayCur();}catch(e){}

;

/* ===== سجلات المعاملات: إيداع / سحب / تحويل =====
   تقرأ من السيرفر (عدّة مسارات محتملة) وتدمج مع سجل محلي للتحويلات الداخلية. */
var REC_FILTER='all',REC_DATA=[],REC_TIMER=null;
var LEDGER_KEY='apex_ledger_'+UID;
function loadLedger(){try{return JSON.parse(localStorage.getItem(LEDGER_KEY)||'[]')||[];}catch(e){return[];}}
function saveLedger(a){try{localStorage.setItem(LEDGER_KEY,JSON.stringify(a.slice(-200)));}catch(e){}}
function addLedger(rec){var a=loadLedger();rec.id=rec.id||('L'+Date.now()+Math.random().toString(36).slice(2,7));a.push(rec);saveLedger(a);}
window.addLedger=addLedger;
/* تصنيف الحركة إلى نوع واحد موحّد — يغطّي أسماء السيرفر الجديدة
   (deposit/withdraw/convert/transfer/trade/futures/fee/copy/admin/adjust)
   والأسماء القديمة (order_buy/transfer_out/admin_debit...). */
var TYPE_SHORT={wd:'withdraw',dep:'deposit',xf:'transfer',xfer:'transfer',conv:'convert',trade:'trade',fut:'futures',fee:'fee',copy:'copy',adm_c:'admin',adm_d:'admin',adj:'adjust',setbalances:'admin',applydeltas:'admin'};
function normType(t){t=String(t||'').toLowerCase().trim();
  if(TYPE_SHORT[t])return TYPE_SHORT[t];
  if(/futures|future|perp|contract|عقود/.test(t))return 'futures';
  if(/convert|swap|تحويل عملات/.test(t))return 'convert';
  if(/transfer|تحويل|xfer/.test(t))return 'transfer';
  if(/fee|commission|عمولة/.test(t))return 'fee';
  if(/copy|نسخ/.test(t))return 'copy';
  if(/admin|adjust|settle|correct|تصحيح|تسوية|إداري/.test(t))return 'admin';
  if(/withdraw|سحب|debit|payout/.test(t))return 'withdraw';
  if(/dep|إيداع|شحن|credit|recharge/.test(t))return 'deposit';
  if(/predict|توقّع|توقع/.test(t))return 'predict';
  if(/trade|order|spot|تداول|buy|sell/.test(t))return 'trade';
  return t||'other';}
/* المبلغ موقّع دائماً: ما خرج من المحفظة سالب، وما دخل موجب */
function recSign(type,amt){
  var a=Math.abs(Number(amt)||0);
  if(Number(amt)<0)return -a;
  var t=String(type||'').toLowerCase();
  if(/withdraw|debit|sell|loss|fee|_out$/.test(t))return -a;
  return a;
}
function openRecords(){$('recSheet').classList.add('show');loadRecords();startRecPoll();}
function closeRecords(){$('recSheet').classList.remove('show');stopRecPoll();}
window.openRecords=openRecords;window.closeRecords=closeRecords;
function startRecPoll(){stopRecPoll();REC_TIMER=setInterval(function(){if(!document.hidden&&$('recSheet').classList.contains('show'))loadRecords();},20000);}
function stopRecPoll(){if(REC_TIMER){clearInterval(REC_TIMER);REC_TIMER=null;}}
function recFilter(f){REC_FILTER=f;document.querySelectorAll('#recSheet .recfilters button').forEach(function(b){b.classList.toggle('on',b.dataset.f===f);});renderRecords();}
window.recFilter=recFilter;
/* /api/wallet/activity هو المصدر الكامل: يبني السجل من دفتر الأستاذ الدائم
   (كل حركة رصيد) ويدمجه مع سجل المعاملات الغنيّ. البقية احتياطية فقط. */
var REC_ENDPOINTS=['/api/wallet/activity','/api/wallet/transactions','/api/wallet/history','/api/wallet/ledger','/api/transactions','/api/history'];
async function fetchServerRecords(){
  if(!TOK)return [];
  for(var i=0;i<REC_ENDPOINTS.length;i++){
    try{var r=await fetch(REC_ENDPOINTS[i],{headers:{'Authorization':'Bearer '+TOK}});
      if(!r.ok)continue;var d=await r.json();
      var arr=Array.isArray(d)?d:(Array.isArray(d.activity)?d.activity:(Array.isArray(d.transactions)?d.transactions:(Array.isArray(d.records)?d.records:(Array.isArray(d.history)?d.history:(Array.isArray(d.data)?d.data:null)))));
      if(arr)return arr;
    }catch(e){}
  }
  return [];
}
function walletIsAdmin(r){
 if(!r||r.userVisible===false||r.visibility==='internal')return true;
 const types=[r.type,r.kind,r.category,r.action,r.rawKind,r.rawType].filter(Boolean).join(' ').toLowerCase();
 if(/(^|[\s_])admin([\s_]|$)|^adm_[cd]$|balance_adjust|wallet_correct|setbalances|applydeltas|manual_adjust|^adjust$|^adj$|^seal$|^other$/.test(types))return true;
 const origin=[r.counterparty,r.fromName,r.from,r.source,r.note,r.memo].filter(Boolean).join(' ');
 return /الإدارة|من الإدارة|تعديل رصيد يدوي|تصحيح محفظة من الإدارة|شحن رصيد من الإدارة|\bADMIN\b|\bCOMMISSION\b/i.test(origin);
}

function normRecord(x){
  var type=normType(x.type||x.kind||x.category||x.action);
  var cur=String(x.currency||x.coin||x.asset||x.symbol||'USDT').toUpperCase();
  var raw=Number(x.amount!=null?x.amount:(x.value!=null?x.value:x.qty))||0;
  var amt=recSign(x.type||type,raw);
  var ts=x.time||x.at||x.timestamp||x.createdAt||x.date||x.ts||Date.now();
  if(typeof ts==='string'&&/^\d+$/.test(ts))ts=+ts;
  var tnum=(typeof ts==='number')?(ts<1e12?ts*1000:ts):(Date.parse(ts)||Date.now());
  var status=String(x.status||x.state||'').toLowerCase();
  var note=x.note||x.memo||x.remark||((x.from&&x.to)?((x.from||'')+' ← '+(x.to||'')):'');
  var counterparty=x.counterparty||x.fromName||x.toName||x.from||x.to||'';
  var dir=x.direction||'';
  var txid=(x.txid||x.hash||x.txHash||x.reference||x.ref||'');
  if(/^\//.test(String(txid)))txid='';
  var addr=x.address||x.toAddress||x.to||x.depositAddress||'';
  return {id:String(x.id||x._id||('S'+tnum+'_'+amt)),type:type,cur:cur,amt:amt,ts:tnum,status:status,note:note,counterparty:counterparty,direction:dir,txid:txid,addr:addr,rawType:String(x.type||x.kind||x.category||x.action||'')};
}
/* حالة السحب في السجل تُضبط من طلبات السحب الرسمية (قيد الانتظار/مكتمل/مرفوض)
   حتى لو كان سجل الحركة العام لا يعكس الحالة الحقيقية بعد. */
async function fixWithdrawStatus(rows){
  try{
    var hasWd=false; for(var i=0;i<rows.length;i++){ if(rows[i].type==='withdraw'){ hasWd=true; break; } }
    if(!hasWd||!TOK) return;
    var r=await fetch('/api/wd/my',{headers:{'Authorization':'Bearer '+TOK},cache:'no-store'});
    if(!r.ok) return;
    var d=await r.json(); var list=(d&&d.requests)||[]; if(!list.length) return;
    var used={};
    for(var k=0;k<rows.length;k++){
      var x=rows[k]; if(x.type!=='withdraw') continue;
      var req=null, key=String(x.id||'').replace(/^T/,'');
      for(var a=0;a<list.length;a++){ if(String(list[a].id)===key){ req=list[a]; break; } }
      if(!req){ for(var b=0;b<list.length;b++){ if(used[b]) continue; var w=list[b]; if(String(w.currency||'').toUpperCase()!==x.cur) continue; if(Math.abs(Number(w.amount)-Math.abs(x.amt))>1e-6) continue; var wt=Number(w.createdAt)||0; if(wt&&wt<1e11) wt*=1000; if(Math.abs(wt-Number(x.ts))>180000) continue; req=w; used[b]=1; break; } }
      if(req){ var st=String(req.status||''); x.status=st==='approved'?'approved':(st==='rejected'?'canceled':'pending'); }
      if(/بانتظار الموافقة|لم يُخصم/.test(String(x.note||''))){ x.note=''; if(!req) x.status='pending'; }
    }
  }catch(e){}
}
async function loadRecords(){
  var body=$('recBody');if(body&&!body.querySelector('.recrow'))body.innerHTML='<div class="recempty">… جارِ التحميل</div>';
  var srv=await fetchServerRecords();
  /* سجلات الإدارة (إضافة/خصم/تعديل/تسوية) لا تظهر للمستخدم نهائياً */
  var rows=srv.map(normRecord).filter(function(r){return !walletIsAdmin(r);});
  await fixWithdrawStatus(rows);
  var merged=rows;
  var seen={};merged=merged.filter(function(r){if(seen[r.id])return false;seen[r.id]=1;return true;});
  merged.sort(function(a,b){return b.ts-a.ts;});
  REC_DATA=merged;renderRecords();
}
window.loadRecords=loadRecords;
var REC_META={
  deposit:{label:'إيداع',svg:'<path d="M12 3v13M7 11l5 5 5-5M5 21h14"/>'},
  withdraw:{label:'سحب',svg:'<path d="M12 21V8M7 13l5-5 5 5M5 3h14"/>'},
  transfer:{label:'تحويل',svg:'<path d="M4 7h13l-3-3M20 17H7l3 3"/>'},
  convert:{label:'تحويل عملات',svg:'<path d="M4 7h13l-3-3M20 17H7l3 3"/>'},
  trade:{label:'تداول',svg:'<path d="M3 17l6-6 4 4 8-8M21 7v5h-5"/>'},
  futures:{label:'عقود آجلة',svg:'<path d="M3 3v18h18M8 14l3-3 3 3 4-5"/>'},
  fee:{label:'عمولة',svg:'<path d="M6 18L18 6M8.5 8.5h.01M15.5 15.5h.01"/>'},
  copy:{label:'نسخ التداول',svg:'<path d="M8 8h11v11H8zM5 16V5h11"/>'},
  predict:{label:'توقّع',svg:'<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="3.2"/>'},
  admin:{label:'تعديل إداري',svg:'<path d="M12 3l8 4v6c0 5-4 7-8 8-4-1-8-3-8-8V7z"/>'},
  adjust:{label:'تسوية رصيد',svg:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'},
  freeze:{label:'تجميد الرصيد',svg:'<path d="M12 2v20M4 6l16 12M20 6L4 18"/>'},
  unfreeze:{label:'فك التجميد',svg:'<path d="M12 2v20M4 6l16 12M20 6L4 18"/>'}
};
function recMeta(type){
  var m=REC_META[type]||REC_META.adjust;
  return {label:m.label,svg:m.svg};
}
/* الفلتر يجمع الأنواع المتقاربة في قسم واحد */
function recMatch(r){
  if(REC_FILTER==='all')return true;
  if(REC_FILTER==='transfer')return r.type==='transfer'||r.type==='convert';
  if(REC_FILTER==='admin')return r.type==='admin'||r.type==='adjust';
  if(REC_FILTER==='trade')return r.type==='trade'||r.type==='copy'||r.type==='predict';
  return r.type===REC_FILTER;
}
function recNoAdmin(r){return !!r&&r.type!=='admin'&&r.type!=='adjust'&&r.type!=='other'&&!walletIsAdmin(r);}
function recCls(r){if(Math.abs(r.amt)<1e-12)return 'xf';return r.amt>0?'dep':'wd';}
function recAmtStr(r,dp){
  var value=Math.abs(r.amt);var precision=value>0&&value<Math.pow(10,-dp)?8:dp;var rounded=Number(value.toFixed(precision));
  return (rounded===0?'':r.amt<0?'-':'+')+fmt(value,precision)+' '+esc(r.cur);
}
function fmtTime(ts){try{return new Date(ts).toLocaleString('en-GB',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'});}catch(e){return '';}}
function statusTxt(s,type){var w=type==='withdraw';if(/done|success|complete|ok|approved|confirm/.test(s))return {t:'مكتمل',c:'ok'};if(/pend|wait|review|process/.test(s))return {t:w?'قيد الانتظار':'قيد المعالجة',c:'pend'};if(/reject|fail|cancel|decline/.test(s))return {t:'مرفوض',c:''};return {t:'',c:''};}
function renderRecords(){
  var body=$('recBody');if(!body)return;
  var rows=REC_DATA.filter(recMatch).filter(recNoAdmin);
  if(!rows.length){body.innerHTML='<div class="recempty">لا توجد سجلات '+(REC_FILTER==='all'?'بعد':'في هذا القسم')+'</div>';return;}
  body.innerHTML=rows.map(function(r){
    var m=recMeta(r.type),st=(r.type==='freeze'||r.type==='unfreeze')?{t:'',c:''}:statusTxt(r.status,r.type);
    var amtStr=recAmtStr(r,r.cur==='USDT'?2:6);
    return '<div class="recrow '+recCls(r)+'" data-w-dynamic="showRecDetail" data-w-value="'+esc(String(r.id).replace(/'/g,''))+'"><span class="ri"><svg viewBox="0 0 24 24" stroke="currentColor">'+m.svg+'</svg></span>'+
      '<div class="rt"><b>'+m.label+'</b><span>'+(r.note?esc(r.note)+' · ':'')+fmtTime(r.ts)+'</span></div>'+
      '<div class="rv"><div class="amt">'+mask(amtStr)+'</div>'+(st.t?'<div class="st '+st.c+'">'+st.t+'</div>':'')+'</div></div>';
  }).join('');
}
/* ===== تفاصيل العملية ===== */
function showRecDetail(id){
  var r=null;for(var i=0;i<REC_DATA.length;i++){if(String(REC_DATA[i].id).replace(/'/g,'')===id){r=REC_DATA[i];break;}}
  if(!r)return;var m=recMeta(r.type),st=(r.type==='freeze'||r.type==='unfreeze')?{t:'',c:''}:statusTxt(r.status,r.type);
  var cls=r.amt>0?'pos':(r.amt<0?'neg':'');
  var amtStr=recAmtStr(r,r.cur==='USDT'?2:8);
  var rows=[['النوع',esc(m.label),''],['المبلغ',mask(amtStr),cls],['العملة',esc(r.cur),''],['الحالة',st.t||'—',st.c==='ok'?'pos':''],['التاريخ والوقت',fmtTime(r.ts),'']];
  if(r.counterparty)rows.push(['الطرف الآخر',esc(r.counterparty),'']);
  if(r.addr)rows.push(['العنوان',esc(r.addr),'']);
  if(r.note)rows.push(['ملاحظة',esc(r.note),'']);
  if(r.txid)rows.push(['رقم العملية',esc(r.txid),'']);
  rows.push(['المعرّف',esc(String(r.id)),'']);
  $('rdTitle').textContent='تفاصيل '+m.label;
  $('rdBody').innerHTML=rows.map(function(p){return '<div class="rdrow"><span class="k">'+p[0]+'</span><span class="v '+(p[2]||'')+'">'+p[1]+'</span></div>';}).join('');
  $('recDetail').classList.add('show');
}
function closeRecDetail(){$('recDetail').classList.remove('show');}
window.showRecDetail=showRecDetail;window.closeRecDetail=closeRecDetail;
/* ===== تصدير السجل (CSV) ===== */
function csvCell(v){
  v=String(v==null?'':v);
  /* حماية من حقن الصيغ: أي خلية تبدأ بـ = + - @ أو tab/CR تُفتح كصيغة في Excel
     (ملاحظة/اسم طرف آخر يكتبه مستخدم → ينفّذ أمراً على جهاز من يفتح الملف). */
  if(/^[=+\-@\t\r]/.test(v))v="'"+v;
  if(/[",\n]/.test(v))v='"'+v.replace(/"/g,'""')+'"';
  return v;
}
function exportRecords(){
  var rows=REC_DATA.filter(recMatch).filter(recNoAdmin);
  if(!rows.length){toast('لا توجد سجلات للتصدير');return;}
  var head=['التاريخ','النوع','المبلغ','العملة','الحالة','الطرف الآخر','العنوان','ملاحظة','المعرّف'];
  var lines=[head.map(csvCell).join(',')];
  rows.forEach(function(r){var m=recMeta(r.type),st=statusTxt(r.status,r.type);
    lines.push([fmtTime(r.ts),m.label,(r.amt<0?'-':'+')+fmt(Math.abs(r.amt),r.cur==='USDT'?2:8),r.cur,st.t||'',r.counterparty||'',r.addr||'',r.note||'',r.id].map(csvCell).join(','));});
  var csv='\ufeff'+lines.join('\r\n');
  var blob=new Blob([csv],{type:'text/csv;charset=utf-8;'});
  var url=URL.createObjectURL(blob);var a=document.createElement('a');
  var d=new Date();var stamp=d.getFullYear()+('0'+(d.getMonth()+1)).slice(-2)+('0'+d.getDate()).slice(-2)+'-'+('0'+d.getHours()).slice(-2)+('0'+d.getMinutes()).slice(-2);
  a.href=url;a.download='apex-transactions-'+stamp+'.csv';document.body.appendChild(a);a.click();
  setTimeout(function(){document.body.removeChild(a);URL.revokeObjectURL(url);},100);
  toast('تم تصدير '+rows.length+' عملية');
}
window.exportRecords=exportRecords;

;

/* ===== أرباح وخسائر اليوم (اليوم الحقيقي) =====
   السيرفر يحسب: قيمة المحفظة الآن − قيمة بداية اليوم − صافي الإيداع/السحب.
   فيظهر الإيداع كإيداع (لا كربح) والسحب كسحب (لا كخسارة)، وهو المطلوب
   في بطاقة «أرباح وخسائر اليوم» أعلى المحفظة. */
window.TODAY_PNL=null;
window.paintTodayPnl=function(){
  var d=window.TODAY_PNL;if(!d)return;
  var pnl=Number(d.pnl)||0,pct=Number(d.pnlPct)||0,up=pnl>=0;
  var hp=document.getElementById('heroPnl');
  if(hp){hp.className='pnl '+(up?'up':'dn');}
  var pv=document.getElementById('pnlVal');
  if(pv)pv.textContent=(up?'+':'')+fmt(pnl,2)+' ('+(up?'+':'')+pct.toFixed(2)+'%)';
  var box=document.getElementById('ovPnlBox');
  if(box)box.className='tl '+(up?'up':'dn');
  var LRI='⁦',PDI='⁩';
  var amt=document.getElementById('ovPnlAmt');
  if(amt)amt.textContent=LRI+mask((up?'+':'')+fmt(pnl,2)+' USDT')+PDI;
  var pc=document.getElementById('ovPnlPct');
  if(pc)pc.textContent=LRI+(up?'+':'')+pct.toFixed(2)+'%'+PDI;
  // ميني-شارت من لقطات اليوم الفعلية (إن توفّرت) بدل تقدير اللحظة
  try{
    if(Array.isArray(d.sparkPnl)&&d.sparkPnl.length>1){OV_HIST=d.sparkPnl.slice(-60);renderSpark();}
    else if(Array.isArray(d.spark)&&d.spark.length>1){OV_HIST=d.spark.slice(-60);renderSpark();}
  }catch(e){}
  try{ if(document.getElementById('pnlPage')&&document.getElementById('pnlPage').classList.contains('show'))pnlPaint(); }catch(e){}
  var t=document.getElementById('ovPnlBox');
  if(t){
    t.title='قيمة البداية: '+fmt(d.startValue,2)+' USDT · صافي التدفقات اليوم: '+(d.netFlow>=0?'+':'')+fmt(d.netFlow,2)+' USDT'+(d.baseline==='new'?' · يُحسب من الآن (أول فتح اليوم)':'');
  }
};
(window.refreshTodayPnl=function(){
  if(!TOK)return;
  fetch('/api/pnl/today',{headers:{'Accept':'application/json','Authorization':'Bearer '+TOK}})
    .then(function(r){return r.ok?r.json():null;})
    .then(function(d){
      if(!d||!d.ok)return;
      window.TODAY_PNL=d;
      window.paintTodayPnl();
    })
    .catch(function(){});
})();
setTimeout(function(){window.refreshTodayPnl();},600);
setInterval(function(){if(!document.hidden)window.refreshTodayPnl();},60000);

;

/* أُلغي فتح «الساحة» بالسحب للأعلى من صفحة المحفظة (بناءً على الطلب). */

;(function(){"use strict";const actions={"a1":function(n){location.href='index.html';},"a2":function(n){openRecords();},"a3":function(n){askPerm();},"a4":function(n){switchAccView('overview');},"a5":function(n){switchAccView('spot');},"a6":function(n){switchAccView('futures');},"a7":function(n){switchAccView('funding');},"a8":function(n){toggleEye();},"a9":function(n){location.href='deposit.html';},"a10":function(n){location.href='withdraw.html';},"a11":function(n){location.href='earn.html';},"a12":function(n){location.href='convert.html';},"a13":function(n){actMsg('aMore');},"a14":function(n){pickTab(n);},"a15":function(n){renderBalances();},"a16":function(n){location.href='futures.html';},"a17":function(n){xferSwap();},"a18":function(n){updateXferAvail();},"a19":function(n){xferMax();},"a20":function(n){doTransfer();},"a21":function(n){closeRecords();},"a22":function(n){exportRecords();},"a23":function(n){loadRecords();},"a24":function(n){recFilter('all');},"a25":function(n){recFilter('deposit');},"a26":function(n){recFilter('withdraw');},"a27":function(n){recFilter('transfer');},"a28":function(n){recFilter('trade');},"a29":function(n){recFilter('futures');},"a30":function(n){recFilter('fee');},"a31":function(n){recFilter('admin');},"a32":function(n){closeRecDetail();},"a33":function(n){closeNotif();},"a34":function(n){markAllNotif();},"a35":function(n){notifFilter('all');},"a36":function(n){notifFilter('money');},"a37":function(n){notifFilter('admin');},"a38":function(n){notifFilter('unread');},"a39":function(n){pnlOpen();},"a40":function(n){pnlClose();},"a41":function(n){pnlSetRange(n.getAttribute("data-pr"));},"a42":function(n){pnlShare();},"a43":function(n){location.href='withdraw.html';}};
const dynamic={segPick:n=>segPick(n),rearm:n=>rearm(n.dataset.wValue),clearAlert:n=>clearAlert(n.dataset.wValue),setAlert:n=>setAlert(n.dataset.wValue),toggleFav:n=>toggleFav(n.dataset.wValue),showRecDetail:n=>showRecDetail(n.dataset.wValue),trade:n=>{if(/^[a-z0-9]{4,24}$/.test(n.dataset.wValue||''))location.assign('trading.html?symbol='+encodeURIComponent(n.dataset.wValue));}};
for(const type of ['click','change'])document.addEventListener(type,e=>{const n=e.target.closest('[data-w-'+type+']'+(type==='click'?', [data-w-dynamic]':''));if(!n||n.disabled)return;if(type==='click'&&n.dataset.wDynamic){dynamic[n.dataset.wDynamic]?.(n);return;}actions[n.getAttribute('data-w-'+type)]?.(n);});
document.addEventListener('keydown',e=>{if((e.key==='Enter'||e.key===' ')&&e.target.matches('[role="button"][data-w-click]')){e.preventDefault();e.target.click();}});
function syncTheme(){}
function boot(){document.getElementById('walletHistory')?.addEventListener('click',()=>openRecords());}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',boot,{once:true});else boot();
const nav=document.querySelector('.accnav');new MutationObserver(()=>nav.querySelectorAll('button').forEach(b=>b.setAttribute('aria-pressed',String(b.classList.contains('on'))))).observe(nav,{subtree:true,attributes:true,attributeFilter:['class']});
})();

/* ===== صفحة الأرباح والخسائر: الفترات + الرسم + مشاركة الأرباح ===== */
var PNL_PAGE={range:7,cache:{},reqId:0};
function pnlDateLabel(d){
  if(!d)return '';
  var m=/^(\d{4})-(\d{2})-(\d{2})$/.exec(String(d)); if(!m)return String(d);
  return m[3]+'/'+m[2];
}
function pnlTimeLabel(ts){var x=new Date(Number(ts));return ('0'+x.getHours()).slice(-2)+':'+('0'+x.getMinutes()).slice(-2);}
function pnlPointsFor(range){
  if(range===1){
    var d=window.TODAY_PNL||{};
    var vals=(Array.isArray(d.sparkPnl)&&d.sparkPnl.length>1)?d.sparkPnl:null;
    var tss=Array.isArray(d.sparkTs)?d.sparkTs:null;
    if(!vals){var p0=Number(d.pnl)||0;return [{v:0,l:'البداية'},{v:p0,l:'الآن'}];}
    return vals.map(function(v,i){var t=(tss&&tss[i])?Number(tss[i]):0;return {v:Number(v),l:t?pnlTimeLabel(t):''};});
  }
  var c=PNL_PAGE.cache[range];
  if(!c||!Array.isArray(c.series))return [];
  return c.series.map(function(x){return {v:(x.pnl===null||x.pnl===undefined)?null:Number(x.pnl),l:pnlDateLabel(x.d)};});
}
function pnlSummary(range){
  if(range===1){
    var d=window.TODAY_PNL||{},pnl=Number(d.pnl)||0,nf=Number(d.netFlow)||0;
    return {label:'أرباح اليوم',total:pnl,pct:Number(d.pnlPct)||0,
      sub:'قيمة البداية: '+fmt(Number(d.startValue)||0,2)+' USDT · صافي التدفقات اليوم: '+(nf>=0?'+':'')+fmt(nf,2)+' USDT'};
  }
  var c=PNL_PAGE.cache[range]||{};
  return {label:'أرباح آخر '+range+' يوم',total:Number(c.total)||0,pct:Number(c.totalPct)||0,
    sub:'أيام رابحة: '+(c.upDays||0)+' · خاسرة: '+(c.downDays||0)+' · أيام ببيانات: '+(c.daysWithData||0)};
}
function pnlPaint(){
  if(!$('pnlPage'))return;
  var range=PNL_PAGE.range,s=pnlSummary(range),up=s.total>=0;
  var hero=$('ppHero'); if(hero)hero.className='pphero '+(up?'up':'dn');
  var hasData=(range===1)?!!window.TODAY_PNL:!!(PNL_PAGE.cache[range]&&(PNL_PAGE.cache[range].daysWithData||0)>0);
  if(!hasData&&hero)hero.className='pphero';
  var lbl=$('ppLbl'); if(lbl)lbl.textContent=s.label;
  var LRI='⁦',PDI='⁩';
  var val=$('ppVal'); if(val)val.textContent=hasData?(LRI+(up?'+':'')+fmt(s.total,2)+' USDT'+PDI):'—';
  var pct=$('ppPct'); if(pct)pct.textContent=hasData?(LRI+(s.pct>=0?'+':'')+s.pct.toFixed(2)+'%'+PDI):'—';
  var sub=$('ppSub'); if(sub)sub.textContent=s.sub;
  var st=$('ppStats');
  if(st){
    var cells=[];
    if(range===1){
      var d=window.TODAY_PNL||{};
      var vs=pnlPointsFor(1).filter(function(p){return p.v!==null&&isFinite(p.v);}).map(function(p){return p.v;});
      var hi=vs.length?Math.max.apply(null,vs):null,lo=vs.length?Math.min.apply(null,vs):null;
      cells=[
        {t:'قيمة البداية',v:(d.startValue!=null?fmt(Number(d.startValue),2):'—'),u:''},
        {t:'أعلى نقطة',v:(hi===null?'—':fmt(hi,2)),u:(hi===null?'':(hi>0?'up':(hi<0?'dn':'')))},
        {t:'أدنى نقطة',v:(lo===null?'—':fmt(lo,2)),u:(lo===null?'':(lo>0?'up':(lo<0?'dn':'')))}
      ];
    }else{
      var c=PNL_PAGE.cache[range]||{};
      var _bd=(c.bestDay&&Number(c.bestDay.pnl)>0)?c.bestDay:null;
      var _wd=(c.worstDay&&Number(c.worstDay.pnl)<0)?c.worstDay:null;
      cells=[
        {t:'أفضل يوم',v:(_bd?fmt(_bd.pnl,2):'—'),u:(_bd?'up':''),s:(_bd?pnlDateLabel(_bd.d):'')},
        {t:'أسوأ يوم',v:(_wd?fmt(_wd.pnl,2):'—'),u:(_wd?'dn':''),s:(_wd?pnlDateLabel(_wd.d):'')},
        {t:'أيام رابحة',v:((c.upDays||0)+' / '+((c.upDays||0)+(c.downDays||0))),u:'',s:''}
      ];
    }
    st.innerHTML=cells.map(function(x){return '<div class="st '+x.u+'"><small>'+esc(x.t)+'</small><b>'+esc(x.v)+'</b>'+(x.s?'<span>'+esc(x.s)+'</span>':'')+'</div>';}).join('');
  }
  pnlChart();
}
function pnlChart(){
  var svg=$('ppSvg'),em=$('ppEmpty'); if(!svg)return;
  var all=pnlPointsFor(PNL_PAGE.range);
  var vals=all.filter(function(p){return p.v!==null&&p.v!==undefined&&isFinite(p.v);}).map(function(p){return p.v;});
  if(em)em.hidden=vals.length>0;
  if(!vals.length){svg.innerHTML='';return;}
  var W=320,H=168,pl=48,pr=12,pt=12,pb=22,iw=W-pl-pr,ih=H-pt-pb;
  var mn=Math.min.apply(null,vals.concat([0])),mx=Math.max.apply(null,vals.concat([0]));
  if(mx-mn<1e-9){mx+=1;mn-=1;}
  var yOf=function(v){return pt+(mx-v)/(mx-mn)*ih;};
  var n=all.length;
  var xOf=function(i){return n<2?pl+iw/2:pl+i*iw/(n-1);};
  var segs=[],cur=[];
  all.forEach(function(p,i){
    if(p.v===null||p.v===undefined||!isFinite(p.v)){ if(cur.length)segs.push(cur); cur=[]; return; }
    cur.push({x:xOf(i),y:yOf(p.v),v:p.v});
  });
  if(cur.length)segs.push(cur);
  var zy=yOf(0),zero=Math.max(pt,Math.min(pt+ih,zy));
  var out=[];
  out.push('<defs><linearGradient id="ppGu" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#0ecb81" stop-opacity=".30"/><stop offset="1" stop-color="#0ecb81" stop-opacity="0"/></linearGradient><linearGradient id="ppGd" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f6465d" stop-opacity=".30"/><stop offset="1" stop-color="#f6465d" stop-opacity="0"/></linearGradient></defs>');
  [mx,0,mn].forEach(function(v){
    var y=yOf(v); if(y<pt-2||y>pt+ih+2)return;
    out.push('<line x1="'+pl+'" x2="'+(W-pr)+'" y1="'+y.toFixed(1)+'" y2="'+y.toFixed(1)+'" style="stroke:'+(v===0?'var(--muted);stroke-opacity:.45':'var(--border)')+'" stroke-width="1"'+(v===0?' stroke-dasharray="4 4"':'')+'/>');
    var t=Math.abs(v)>=1000?(v/1000).toFixed(1)+'k':(Math.round(v*10)/10).toString();
    out.push('<text x="'+(pl-6)+'" y="'+(y+3).toFixed(1)+'" text-anchor="end" font-size="9.5" style="fill:var(--muted)" direction="ltr">'+esc(t)+'</text>');
  });
  segs.forEach(function(seg){
    if(!seg.length)return;
    var upS=seg[seg.length-1].v>=0, stc=upS?'#0ecb81':'#f6465d', g=upS?'ppGu':'ppGd';
    var dPath=seg.map(function(p,i){return (i?'L':'M')+p.x.toFixed(1)+' '+p.y.toFixed(1);}).join(' ');
    if(seg.length>1){
      var aPath=dPath+' L'+seg[seg.length-1].x.toFixed(1)+' '+zero.toFixed(1)+' L'+seg[0].x.toFixed(1)+' '+zero.toFixed(1)+' Z';
      out.push('<path d="'+aPath+'" fill="url(#'+g+')" stroke="none"/>');
    }
    out.push('<path d="'+dPath+'" fill="none" stroke="'+stc+'" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>');
  });
  var seen={};
  [0,Math.floor((n-1)/2),n-1].forEach(function(i){
    if(seen[i])return; seen[i]=1;
    var p=all[i]; if(!p||!p.l)return;
    var anchor=i===0?'start':(i===n-1?'end':'middle');
    var x=xOf(i)+(i===0?2:(i===n-1?-2:0));
    out.push('<text x="'+x.toFixed(1)+'" y="'+(H-5)+'" text-anchor="'+anchor+'" font-size="9.5" style="fill:var(--muted)" direction="ltr">'+esc(p.l)+'</text>');
  });
  var last=null;
  for(var k=all.length-1;k>=0;k--){ if(all[k].v!==null&&all[k].v!==undefined&&isFinite(all[k].v)){last={x:xOf(k),y:yOf(all[k].v),v:all[k].v};break;} }
  if(last){
    var cc=last.v>=0?'#0ecb81':'#f6465d';
    out.push('<circle cx="'+last.x.toFixed(1)+'" cy="'+last.y.toFixed(1)+'" r="5" fill="'+cc+'" fill-opacity=".18"/>');
    out.push('<circle cx="'+last.x.toFixed(1)+'" cy="'+last.y.toFixed(1)+'" r="2.6" fill="'+cc+'"/>');
  }
  svg.innerHTML=out.join('');
}
function pnlOpen(){
  var page=$('pnlPage'); if(!page)return;
  page.classList.add('show'); page.setAttribute('aria-hidden','false');
  try{document.body.style.overflow='hidden';}catch(e){}
  try{ if(typeof window.refreshTodayPnl==='function')window.refreshTodayPnl(); }catch(e){}
  pnlSetRange(PNL_PAGE.range);
}
function pnlClose(){
  var page=$('pnlPage'); if(!page)return;
  page.classList.remove('show'); page.setAttribute('aria-hidden','true');
  try{document.body.style.overflow='';}catch(e){}
}
function pnlSetRange(r){
  r=Number(r)||7;
  PNL_PAGE.range=(r===1||r===7||r===30||r===90)?r:7;
  Array.prototype.forEach.call(document.querySelectorAll('#ppRanges button'),function(b){b.classList.toggle('on',Number(b.getAttribute('data-pr'))===PNL_PAGE.range);});
  pnlPaint();
  if(PNL_PAGE.range>1)pnlLoad(PNL_PAGE.range);
}
function pnlLoad(days){
  if(!TOK)return;
  var rid=++PNL_PAGE.reqId;
  fetch('/api/pnl/range?days='+days,{headers:{'Accept':'application/json','Authorization':'Bearer '+TOK}})
    .then(function(r){return r.ok?r.json():null;})
    .then(function(d){ if(rid!==PNL_PAGE.reqId)return; if(d&&d.ok){PNL_PAGE.cache[days]=d; if(PNL_PAGE.range===days)pnlPaint();} })
    .catch(function(){});
}
function pnlShareInfo(){
  var s=pnlSummary(PNL_PAGE.range),d=new Date();
  var fd=d.getFullYear()+'-'+('0'+(d.getMonth()+1)).slice(-2)+'-'+('0'+d.getDate()).slice(-2);
  return {label:s.label,total:s.total,pct:s.pct,fileDate:fd};
}
function pnlShareText(info){
  return info.label+': '+(info.total>=0?'+':'')+fmt(info.total,2)+' USDT ('+(info.pct>=0?'+':'')+info.pct.toFixed(2)+'%) — Apex';
}
function pnlShareCanvas(){
  var info=pnlShareInfo(),pts=pnlPointsFor(PNL_PAGE.range),up=info.total>=0;
  var c=document.createElement('canvas'); c.width=1080; c.height=1200;
  var g=c.getContext('2d'); if(!g)return null;
  var grd=g.createLinearGradient(0,0,1080,1200); grd.addColorStop(0,'#121821'); grd.addColorStop(1,'#0b0e11');
  g.fillStyle=grd; g.fillRect(0,0,1080,1200);
  var rg=g.createRadialGradient(860,120,10,860,120,640);
  rg.addColorStop(0,up?'rgba(14,203,129,.22)':'rgba(246,70,93,.22)'); rg.addColorStop(1,'rgba(0,0,0,0)');
  g.fillStyle=rg; g.fillRect(0,0,1080,760);
  var F='"Segoe UI",Tahoma,system-ui,sans-serif';
  g.textBaseline='alphabetic';
  g.direction='rtl'; g.textAlign='right';
  g.fillStyle='#e0a615'; g.font='900 52px '+F; g.fillText('APEX',1004,108);
  g.direction='ltr'; g.textAlign='left';
  g.fillStyle='rgba(238,242,246,.5)'; g.font='700 28px '+F; g.fillText(info.fileDate,76,104);
  g.direction='rtl'; g.textAlign='right';
  g.fillStyle='#8a94a3'; g.font='700 40px '+F; g.fillText(info.label,1004,268);
  g.direction='ltr'; g.textAlign='left';
  var amountStr=(info.total>=0?'+':'')+fmt(info.total,2);
  var numSize=104; g.font='900 '+numSize+'px '+F;
  while(numSize>52&&g.measureText(amountStr).width>620){numSize-=8;g.font='900 '+numSize+'px '+F;}
  g.fillStyle=up?'#0ecb81':'#f6465d';
  g.fillText(amountStr,76,412);
  var ax=76+g.measureText(amountStr).width+20;
  g.font='800 40px '+F; g.fillStyle='rgba(238,242,246,.62)';
  g.fillText('USDT',ax,412);
  var ax2=ax+g.measureText('USDT').width+22;
  g.fillStyle=up?'rgba(14,203,129,.95)':'rgba(246,70,93,.95)';
  g.fillText((info.pct>=0?'+':'')+info.pct.toFixed(2)+'%',ax2,412);
  // chart
  var vals=pts.filter(function(p){return p.v!==null&&p.v!==undefined&&isFinite(p.v);}).map(function(p){return p.v;});
  if(vals.length){
    var mn=Math.min.apply(null,vals.concat([0])),mx=Math.max.apply(null,vals.concat([0]));
    if(mx-mn<1e-9){mx+=1;mn-=1;}
    var X=function(i){var n=pts.length;return n<2?540:80+i*920/(n-1);};
    var Y=function(v){return 520+(mx-v)/(mx-mn)*360;};
    g.strokeStyle='rgba(138,148,163,.35)'; g.lineWidth=3; g.setLineDash([10,10]);
    g.beginPath(); g.moveTo(80,Y(0)); g.lineTo(1000,Y(0)); g.stroke(); g.setLineDash([]);
    g.strokeStyle=up?'#0ecb81':'#f6465d'; g.lineWidth=8; g.lineJoin='round'; g.lineCap='round';
    g.beginPath(); var started=false;
    pts.forEach(function(p,i){
      if(p.v===null||p.v===undefined||!isFinite(p.v)){started=false;return;}
      var x=X(i),y=Y(p.v);
      if(started)g.lineTo(x,y); else {g.moveTo(x,y);started=true;}
    });
    g.stroke();
  }
  g.strokeStyle='rgba(138,148,163,.22)'; g.lineWidth=2;
  g.beginPath(); g.moveTo(76,960); g.lineTo(1004,960); g.stroke();
  g.direction='rtl'; g.textAlign='right';
  g.fillStyle='rgba(238,242,246,.72)'; g.font='600 30px '+F;
  g.fillText('ملخّص أداء المحفظة',1004,1024);
  g.fillStyle='rgba(138,148,163,.85)'; g.font='700 26px '+F;
  g.fillText('Apex · المحفظة',1004,1146);
  return c;
}
function pnlShare(){
  try{
    var info=pnlShareInfo(),text=pnlShareText(info),cvs=pnlShareCanvas();
    if(!cvs){toastMsg('تعذّر تجهيز بطاقة المشاركة');return;}
    var copyText=function(){
      try{
        if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(text).then(function(){toastMsg('تم نسخ ملخص الأرباح');},function(){});return true;}
      }catch(e){}
      return false;
    };
    var saveFile=function(){
      try{
        var a=document.createElement('a');
        a.download='apex-pnl-'+info.fileDate+'.png';
        a.href=cvs.toDataURL('image/png');
        document.body.appendChild(a); a.click(); a.remove();
        if(!copyText())toastMsg('تم تجهيز بطاقة الأرباح — احفظ الصورة من التنزيلات');
      }catch(e){
        if(!copyText()&&navigator.share){try{navigator.share({title:'Apex',text:text}).catch(function(){});}catch(e2){}}
      }
    };
    if(cvs.toBlob&&navigator.canShare&&window.File){
      cvs.toBlob(function(b){
        try{
          var f=new File([b],'apex-pnl.png',{type:'image/png'});
          if(navigator.canShare({files:[f]})){navigator.share({files:[f],title:'Apex',text:text}).catch(function(){});}
          else saveFile();
        }catch(e){saveFile();}
      },'image/png');
    }else if(navigator.share){navigator.share({title:'Apex',text:text}).catch(function(){});}
    else saveFile();
  }catch(e){toastMsg('تعذّر تجهيز بطاقة المشاركة');}
}
function toastMsg(m){try{ if(typeof toast==='function'&&$('toast'))toast(m); }catch(e){}}
