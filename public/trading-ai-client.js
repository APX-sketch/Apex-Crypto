/* ===== مساعد APX الذكي: server-backed, read-only conversation ===== */
var AI_STARTED=false,AI_CONTEXT='',AI_HISTORY=[],AI_BUSY=false,AI_REQUEST=null,AI_VERSION=0;

var COIN_PROFILES={
 BTC:'أهلاً بك في BTC (Bitcoin) — العملة الرقمية الأولى والأكثر سيولة وثقة في الأسواق العالمية.',
 ETH:'أهلاً بك في ETH (Ethereum) — الرائدة في العقود الذكية والتطبيقات اللامركزية.',
 BNB:'أهلاً بك في BNB — العملة المحورية لمنظومة التداول والخدمات الشبكية عالية السرعة.',
 SOL:'أهلاً بك في SOL (Solana) — شبكة عالية الأداء معروفة بسرعة التنفيذ وانخفاض التكلفة.',
 XRP:'أهلاً بك في XRP — عملة مصممة للتحويلات المالية والسيولة العابرة للحدود.',
 DOGE:'أهلاً بك في DOGE (Dogecoin) — من أشهر العملات المجتمعية وأكثرها تداولاً ونشاطاً.',
 ADA:'أهلاً بك في ADA (Cardano) — منصة بلوكتشين مبنية على أسس بحثية لتطوير العقود الذكية.',
 TRX:'أهلاً بك في TRX (TRON) — شبكة سريعة واسعة الاستخدام في المدفوعات وتحويلات العملات المستقرة.',
 TON:'أهلاً بك في TON (Toncoin) — عملة رقمية سريعة مصممة للتطبيقات والمدفوعات الرقمية.',
 AVAX:'أهلاً بك في AVAX (Avalanche) — منصة عقود ذكية عالية السرعة وقابلة للتوسع.',
 DOT:'أهلاً بك في DOT (Polkadot) — شبكة تربط سلاسل البلوكتشين المختلفة وتدعم التشغيل البيني.',
 LINK:'أهلاً بك في LINK (Chainlink) — الشبكة اللامركزية الأبرز لربط البيانات الخارجية بالعقود الذكية.',
 LTC:'أهلاً بك في LTC (Litecoin) — من أقدم العملات الرقمية المصممة للمدفوعات السريعة ومنخفضة الرسوم.',
 APX:'أهلاً بك في APX (Apex) — العملة الخاصة بمنصة Apex Crypto للتداول والخدمات.'
};

function aiWelcomeText(){
 var base=String((typeof cur!=='undefined'&&cur&&cur.b)||'').toUpperCase().trim();
 var pair=String((typeof cur!=='undefined'&&cur&&cur.s)||base||'العملة').toUpperCase().trim();
 var intro=COIN_PROFILES[base]||('أهلاً بك في '+pair+' — استعرض حركة السعر والمؤشرات الفنية بدقة واحترافية.');
 return intro+'\nأقدّم قراءة منظّمة من شموع مكتملة: الاتجاه وتوافق الأطر، RSI وMACD، الحجم والتذبذب، الدعم والمقاومة، سيناريوهات الإبطال وإدارة المخاطر.\nأنا مساعدك الفني للشارت، المؤشرات، وإدارة المخاطر لعملة '+(base||pair)+' (تحليل فني للبيانات فقط، بدون أخبار أو تدخل في رصيدك أو صفقاتك).';
}

function aiPush(role,text){var box=$('aiBody');if(!box)return null;var d=document.createElement('div');d.className='ac-msg '+(role==='me'?'me':'ai');d.textContent=String(text);d.style.whiteSpace='pre-wrap';box.appendChild(d);while(box.children.length>60)box.removeChild(box.firstChild);box.scrollTop=box.scrollHeight;return d;}
function aiContext(){return cur.s+'|'+iv;}
function aiReset(){AI_VERSION++;if(AI_REQUEST)AI_REQUEST.abort();AI_REQUEST=null;AI_BUSY=false;AI_STARTED=false;AI_HISTORY=[];AI_CONTEXT=aiContext();var b=$('aiBody');if(b)b.replaceChildren();var i=$('aiInput');if(i)i.disabled=false;}
function aiSuggChips(){var box=$('aiSugg');if(!box)return;box.replaceChildren();['حلّل الاتجاه والسيناريوهات','اشرح RSI وMACD','الدعم والمقاومة','حجم الصفقة وإدارة المخاطر','شو حدود هالتحليل؟'].forEach(function(text){var b=document.createElement('button');b.type='button';b.textContent=text;b.addEventListener('click',function(){aiQuick(b);});box.appendChild(b);});}
function aiQuick(b){var i=$('aiInput');if(i&&!AI_BUSY){i.value=b.textContent;aiSend();}}
function openAiChat(){var m=$('aiMask'),c=$('aiChat');if(!m||!c)return;if(AI_CONTEXT!==aiContext())aiReset();$('aiTitle').textContent='مساعد '+cur.b+' التحليلي';$('aiSub').textContent=cur.s+' · '+iv+' · تحليل الشارت والمؤشرات';m.classList.add('on');c.classList.add('on');aiSuggChips();if(!AI_STARTED){AI_STARTED=true;aiPush('ai',aiWelcomeText());}}
function closeAiChat(){var m=$('aiMask'),c=$('aiChat');if(m)m.classList.remove('on');if(c)c.classList.remove('on');}
async function aiSend(){
 var inp=$('aiInput');if(!inp||AI_BUSY)return;var q=String(inp.value||'').trim();if(!q)return;if(q.length>1500){aiPush('ai','اختصر الرسالة إلى 1500 حرف.');return;}
 if(AI_CONTEXT!==aiContext()){aiReset();AI_STARTED=true;}
 var symbol=cur.s,interval=iv,context=aiContext(),token=TOK||'',version=AI_VERSION;
 aiPush('me',q);inp.value='';AI_BUSY=true;inp.disabled=true;var pending=aiPush('ai','جارٍ قراءة الشموع المكتملة وحساب الاتجاه والزخم والمستويات…');var ctl=new AbortController();AI_REQUEST=ctl;var timeout=setTimeout(function(){ctl.abort();},25000);
 try{
  var headers={'Content-Type':'application/json'};if(token)headers.Authorization='Bearer '+token;
  var r=await fetch(API_BASE+'/api/assistant/chat',{method:'POST',headers:headers,cache:'no-store',signal:ctl.signal,body:JSON.stringify({symbol:symbol,interval:interval,message:q,history:AI_HISTORY.slice(-10)})});
  var d=await r.json().catch(function(){return {};});
  if(version!==AI_VERSION||context!==aiContext()||token!==(TOK||''))return;
  if(!r.ok){var msgs={assistant_market_unavailable:'مصدر السوق غير متاح — لن أخترع تحليلاً.',assistant_rate_limited:'محاولات كثيرة؛ انتظر دقيقة ثم تابع.',assistant_busy:'يوجد طلب قيد المعالجة؛ حاول بعد قليل.',unauthorized:'سجّل الدخول لاستخدام المساعد.',session_revoked:'الجلسة انتهت؛ سجّل الدخول مجدداً.'};throw new Error(msgs[d.error]||(r.status===401?'سجّل الدخول لاستخدام المساعد.':'تعذّر التحليل الآن ('+r.status+').'));}
  if(d.ok!==true||typeof d.answer!=='string'||d.symbol!==symbol||d.interval!==interval)throw new Error('رد التحليل غير مكتمل.');
  var mode=d.mode==='model'?'تحليل ذكي':d.mode==='educational'?'شرح تعليمي':'تحليل فني منظّم من الشموع المكتملة';
  if(pending){pending.textContent=d.answer+'\n\n['+mode+']';}
  AI_HISTORY.push({role:'user',content:q.slice(0,800)},{role:'assistant',content:d.answer.slice(0,800)});AI_HISTORY=AI_HISTORY.slice(-10);
 }catch(e){if(version===AI_VERSION&&context===aiContext()&&token===(TOK||'')){if(pending)pending.textContent=e.name==='AbortError'?'انتهت مهلة الطلب؛ حاول مجدداً. لم تُنفذ أي صفقة.':e.message;}}
 finally{clearTimeout(timeout);if(version===AI_VERSION&&AI_REQUEST===ctl){AI_BUSY=false;AI_REQUEST=null;inp.disabled=false;}}
}
(function(){var i=$('aiInput');if(i){i.maxLength=1500;i.addEventListener('keydown',function(e){if(e.key==='Enter'&&!e.isComposing){e.preventDefault();aiSend();}});}window.addEventListener('apex:session-reset',aiReset);window.addEventListener('pagehide',function(){if(AI_REQUEST)AI_REQUEST.abort();});})();

(function(){var old=pickIv;pickIv=function(el){var previous=iv;old(el);if(iv!==previous){aiReset();if($('aiChat')&&$('aiChat').classList.contains('on'))openAiChat();}};window.addEventListener('storage',function(e){if(e.key==='apex_token'||e.key==='skygo_session')aiReset();});})();