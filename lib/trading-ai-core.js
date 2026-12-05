// Pure read-only analytics. No balances, orders, fills or guessed market data.
export const PERIODS = {'1m':60000,'5m':300000,'15m':900000,'1h':3600000,'4h':14400000,'1d':86400000};
const mean=a=>a.reduce((x,y)=>x+y,0)/a.length;
const last=a=>a.length?a[a.length-1]:null;
export function ema(values,n){if(values.length<n)return [];let p=mean(values.slice(0,n)),out=[p];for(let i=n;i<values.length;i++){p+=(values[i]-p)*2/(n+1);out.push(p);}return out;}
export function analyse(rows,symbol,interval,now=Date.now()){
 if(!PERIODS[interval])throw new Error('bad_interval');
 const seen=new Set();const candles=(Array.isArray(rows)?rows:[]).filter(r=>Array.isArray(r)&&r.length>=7).map(r=>({t:Number(r[0]),o:Number(r[1]),h:Number(r[2]),l:Number(r[3]),c:Number(r[4]),v:Number(r[5]),end:Number(r[6])})).filter(r=>Number.isSafeInteger(r.t)&&Number.isSafeInteger(r.end)&&r.end>=r.t&&r.end<now&&r.t>=0&&[r.o,r.h,r.l,r.c,r.v].every(Number.isFinite)&&r.o>0&&r.l>0&&r.v>=0&&r.h>=Math.max(r.o,r.c)&&r.l<=Math.min(r.o,r.c)&&r.c>0).sort((a,b)=>a.t-b.t).filter(r=>{if(seen.has(r.t))return false;seen.add(r.t);return true;});
 const c=candles.map(x=>x.c),latest=last(candles),n=c.length;
 const result={symbol,interval,asOf:now,lastClosedAt:latest?.end||null,sampleSize:n,basis:'closed_candles_only',price:last(c),status:'insufficient',synthetic:symbol==='APXUSDT',sma7:null,sma25:null,sma99:null,rsi14:null,macd:null,atr14:null,bollinger:null,levels:[],range20:null,volumeRatio:null,trend:'غير كافٍ'};
 if(n<35)return result;
 const gap=candles.slice(1).some((x,i)=>Math.abs(x.t-candles[i].t-PERIODS[interval])>1000);
 result.status=now-latest.end>PERIODS[interval]*2||gap?'stale':'ok';
 result.sma7=mean(c.slice(-7));result.sma25=mean(c.slice(-25));if(n>=99)result.sma99=mean(c.slice(-99));
 let g=0,l=0;for(let i=1;i<=14;i++){const d=c[i]-c[i-1];g+=Math.max(0,d);l+=Math.max(0,-d);}g/=14;l/=14;
 for(let i=15;i<n;i++){const d=c[i]-c[i-1];g=(g*13+Math.max(0,d))/14;l=(l*13+Math.max(0,-d))/14;}
 result.rsi14=g===0&&l===0?50:l===0?100:100-100/(1+g/l);
 const e12=ema(c,12),e26=ema(c,26),dif=e26.map((v,i)=>e12[i+14]-v),sig=ema(dif,9);result.macd={dif:last(dif),signal:last(sig),hist:last(dif)-last(sig)};
 const tr=candles.slice(1).map((x,i)=>Math.max(x.h-x.l,Math.abs(x.h-c[i]),Math.abs(x.l-c[i])));let atr=mean(tr.slice(0,14));for(let i=14;i<tr.length;i++)atr=(atr*13+tr[i])/14;result.atr14=atr;
 const window=c.slice(-20),mid=mean(window),sd=Math.sqrt(mean(window.map(x=>(x-mid)**2)));result.bollinger={mid,upper:mid+2*sd,lower:mid-2*sd};
 result.range20={low:Math.min(...candles.slice(-20).map(x=>x.l)),high:Math.max(...candles.slice(-20).map(x=>x.h))};
 const avgVol=mean(candles.slice(-21,-1).map(x=>x.v));result.volumeRatio=avgVol>0?latest.v/avgVol:null;
 const pivots=[];for(let i=Math.max(2,n-80);i<n-2;i++){const x=candles[i],neighbours=[candles[i-2],candles[i-1],candles[i+1],candles[i+2]];if(neighbours.every(y=>x.h>y.h))pivots.push({kind:'swing_high',price:x.h,t:x.t});if(neighbours.every(y=>x.l<y.l))pivots.push({kind:'swing_low',price:x.l,t:x.t});}
 result.levels=pivots.slice(-12);result.trend=result.sma7>result.sma25&&latest.c>result.sma25?'ميل صاعد':result.sma7<result.sma25&&latest.c<result.sma25?'ميل هابط':'متباين';return result;
}
const fmt=x=>Number.isFinite(x)?Number(x).toLocaleString('en-US',{maximumFractionDigits:8}):'غير متاح';
export function fallbackAnswer(question,s,history=[]){
 let t=String(question||'').toLowerCase().replace(/[أإآ]/g,'ا').replace(/ى/g,'ي');
 const follow=/^(وضح|اشرح اكثر|ليش|لماذا|كمل|كيف يعني|what do you mean)[ ؟?!.]*$/.test(t);
 if(follow){const prev=[...history].reverse().find(x=>x.role==='user');if(prev)t+=' '+String(prev.content).toLowerCase().replace(/[أإآ]/g,'ا');}
 const stamp=s.lastClosedAt?new Date(s.lastClosedAt).toISOString():'غير متاح';
 const header=`${s.symbol} · إطار ${s.interval} · آخر شمعة مغلقة: ${stamp}\n`;
 const warning=s.synthetic?'تنبيه: APX شموع داخلية/تركيبية تديرها المنصة، وليست إثباتاً لسيولة أو سعر قابل للتنفيذ في سوق مستقل.\n':'';
 const caution='\nهذا تفسير تعليمي لبيانات الشموع، وليس أمراً بتنفيذ صفقة أو ضماناً للربح. سعر التنفيذ الحالي والرسوم والانزلاق قد تختلف.';
 const explain=text=>warning+text;
 if(/مرحبا|السلام|هلا|hello|اهلا/.test(t))return explain('أهلاً! فيك تسأل عن تحليل الشارت، RSI وMACD، التقلب، المخاطر، حجم الصفقة، أنواع الأوامر أو إدارة الخسارة. أنا لا أنفذ صفقات ولا أقرأ رصيدك.');
 if(/حدود|مصدر|بيانات|بتعرف/.test(t))return explain('المصدر كاش السوق على السيرفر، والتحليل يقتصر على شموع مغلقة في إطار واحد. لا أخبار حية أو دفتر أوامر أو محفظة أو تنفيذ صفقات. بدون إعداد نموذج محادثة، الفهم محدود بقواعد تعليمية؛ حتى مع النموذج قد يخطئ.');
 if(/خبر|اخبار|news|تنظيم|فيدرالي|فائدة|ايلون/.test(t))return explain('لا توجد خدمة أخبار أو بحث مباشر متصلة بهذا المساعد. لا أستطيع تأكيد خبر أو سببه أو توقيته. أرسل نص الخبر ومصدره لتحليل أثره المحتمل، وتحقق من المصدر الرسمي.');
 if(/مضمون|اكيد|100%|اضمن|ضمان|مليون/.test(t))return explain('لا أقدر أضمن اتجاه السعر أو الربح. المؤشرات وصف للبيانات الماضية، وقد تفشل الإشارة. خلينا نحدد سيناريوهات وشروط إبطالها بدلاً من وعود.');
 if(/خسرت|انتقم|تعويض|اعوض|مضاعف/.test(t))return explain('لا تضاعف الحجم لمجرد تعويض خسارة. أوقف الاندفاع، راجع سبب الخسارة، وحدّد سقف خسارة إجمالي وفترة راحة. إن كانت الأموال ضرورية لمعيشتك، لا تخاطر بها في تداول مضاربي.');
 if(/رافعة|leverage|تصفية|liquidat|فيوتشر|هامش/.test(t))return explain('الرافعة تضخّم التعرض ولا تضيف مالاً للمحفظة. الربح والخسارة يحسبان من حركة السعر × الكمية. التصفية تتأثر بسعر المارك وهامش الصيانة والتمويل والرسوم ونمط الهامش؛ لا أعطي سعر تصفية دقيقاً بلا قواعد المحرك. هذا المساعد لا يصلح أو يعيد تشغيل تسوية الفيوتشرز.');
 if(/حجم الصفقة|كمية الصفقة|مخاطر|مخاطرة|risk|راس المال|وقف|stop/.test(t))return explain('لحساب حجم تعليمي: مبلغ المخاطرة = رأس المال × نسبة المخاطرة ÷ 100. الكمية = مبلغ المخاطرة ÷ |الدخول − الوقف|. مثال افتراضي: رأس مال 1000، مخاطرة 1%، دخول 100 ووقف 98 → مخاطرة 10 وكمية 5، وقيمة اسمية 500 قبل الرسوم. الوقف ليس ضمان تنفيذ بالسعر نفسه. لحساب حالتك أرسل رأس المال ونسبة المخاطرة وسعر الدخول والوقف والاتجاه، بدون بيانات الدخول.');
 if(/نسبة|عائد|reward|rr|rrr/.test(t))return explain('العائد إلى المخاطرة = |الهدف − الدخول| ÷ |الدخول − الوقف|. مثال افتراضي: دخول 100، وقف 98، هدف 104 → 2:1 قبل التكاليف. النسبة وحدها لا تثبت أن الخطة مربحة؛ تحتاج معدل نجاح واقعي وتكاليف التنفيذ.');
 if(/رسوم|انزلاق|spread|عمولة|slippage/.test(t))return explain('تكلفة التداول تشمل رسوم الفتح والإغلاق، فرق العرض والطلب والانزلاق، وربما التمويل. الرسوم تختلف حسب السوق ونوع الأمر؛ لا أعتمد نسبة ثابتة دون إعدادات موثوقة. دفتر الأوامر اللحظي غير مضمّن في هذا التحليل.');
 if(/limit|market|امر|اوامر|معلق/.test(t))return explain('أمر السوق يعطي أولوية للتنفيذ لا لسعر محدد. الأمر المحدد يضع حداً للسعر لكنه قد لا ينفذ. أمر الوقف قد يتحول لأمر سوق/محدد حسب المنصة. لا تخلط بين إرسال الطلب وقبول السيرفر أو تنفيذ الصفقة.');
 if(/dca|متوسط التكلفة|تجميع/.test(t))return explain('متوسط الدخول المرجح = مجموع (السعر × الكمية) ÷ مجموع الكميات. DCA يوزع التوقيت لكنه لا يلغي خطر هبوط الأصل أو انعدام سيولته. أرسل الأسعار والكميات إذا أردت شرح الحساب؛ لا يعني انخفاض المتوسط أن الخسارة اختفت.');
 if(/شمعة|candl|دوجي|ابتلاع/.test(t))return explain('قراءة الشموع تعتمد على الجسم والظلال والموقع وحجم التداول. شمعة واحدة أو نمط دوجي/ابتلاع لا يؤكد انعكاساً. التحليل هنا يستبعد الشمعة المفتوحة لتجنب اعتبار حركة غير مكتملة إشارة مؤكدة.');
 if(/اطار|فريم|timeframe/.test(t))return explain(`الإطار الحالي ${s.interval}. الإطار الأصغر أكثر ضجيجاً؛ الأكبر يوضح سياقاً أوسع. لا توجد هنا مقارنة متعددة الأطر بشكل آلي؛ غيّر إطار الشارت لتحليل آخر، ولا أنسب اتجاهاً يومياً لتحليل 15 دقيقة.`);
 if(s.status!=='ok')return header+warning+(s.status==='stale'?'الشموع قديمة أو متقطعة؛ لا أقدّم إشارة دخول من هذه اللقطة.':'عدد الشموع المغلقة غير كافٍ للتحليل؛ أحتاج 35 شمعة صالحة على الأقل.')+' حاول تحديث البيانات. لا أعوّض السعر أو المؤشرات بأرقام صفرية.';
 const facts=`سعر إغلاق آخر شمعة: ${fmt(s.price)}\nالاتجاه: ${s.trend}\nSMA7: ${fmt(s.sma7)} · SMA25: ${fmt(s.sma25)} · SMA99: ${fmt(s.sma99)}\nRSI14: ${fmt(s.rsi14)}\nMACD: ${fmt(s.macd.dif)} · إشارة: ${fmt(s.macd.signal)} · هستوغرام: ${fmt(s.macd.hist)}\nATR14: ${fmt(s.atr14)}\nحجم آخر شمعة / متوسط 20 سابقة: ${fmt(s.volumeRatio)}`;
 if(/rsi/.test(t)&&/macd|ماكد/.test(t))return header+warning+facts+'\nRSI يصف قوة الحركة وMACD يصف فرق متوسطات متأخرة؛ توافقهما ليس ضماناً.'+caution;
 if(/rsi|تشبع/.test(t))return header+warning+`RSI14 = ${fmt(s.rsi14)}. فوق 70 يُوصف عادة بتشبع شرائي وتحت 30 بتشبع بيعي، لكن الاتجاه القوي قد يبقى متشبعاً. لا يعني ذلك بيعاً أو شراءً تلقائياً.`+caution;
 if(/macd|ماكد/.test(t))return header+warning+`MACD(12,26,9): خط ${fmt(s.macd.dif)}، إشارة ${fmt(s.macd.signal)}، هستوغرام ${fmt(s.macd.hist)}. الإشارة مؤخرّة عن السعر؛ موجب الهستوغرام يعني الخط فوق الإشارة، وليس ضمان صعود.`+caution;
 if(/بولنجر|bollinger|atr|تقلب/.test(t))return header+warning+`ATR14 = ${fmt(s.atr14)}، وهو مقدار تقلب لا اتجاه. بولنجر20 ±2 انحراف معياري: سفلي ${fmt(s.bollinger.lower)}، وسط ${fmt(s.bollinger.mid)}، علوي ${fmt(s.bollinger.upper)}. لمس الحد لا يفرض انعكاساً.`+caution;
 if(/دعم|مقاومة|مستوي|هدف/.test(t))return header+warning+`نطاق آخر 20 شمعة: ${fmt(s.range20.low)}–${fmt(s.range20.high)}؛ هو نطاق تاريخي لا دعم/مقاومة مؤكدان. القمم والقيعان المحلية المؤكدة بشمعتين على كل جانب:\n`+(s.levels.length?s.levels.map(x=>`${x.kind==='swing_high'?'قمة':'قاع'}: ${fmt(x.price)}`).join('\n'):'لا توجد نقاط محلية مؤكدة في العينة.')+caution;
 if(/حجم التداول|سيولة|volume/.test(t))return header+warning+`نسبة الحجم لآخر شمعة إلى متوسط 20 سابقة: ${fmt(s.volumeRatio)}. هذه مقارنة نشاط ضمن المصدر نفسه، وليست قياساً لعمق السيولة أو ضماناً للتنفيذ.`+caution;
 if(/سعر|price/.test(t))return header+warning+`إغلاق آخر شمعة مغلقة ${fmt(s.price)}، وليس سعراً لحظياً أو سعر تنفيذ مضمون.`+caution;
 if(/تحليل|رايك|شراء|بيع|اشتري|اتجاه|تنصح|خطة|سيناريو|توقع|summary|trend/.test(t))return header+warning+facts+`\nسيناريو صعود مشروط: إغلاق فوق قمة نطاق 20 شمعة ${fmt(s.range20.high)} مع متابعة الحجم، لا مجرد لمسها. سيناريو هبوط: إغلاق تحت قاع النطاق ${fmt(s.range20.low)}. داخل النطاق قد تكون الإشارات متعارضة. لا أقدّم احتمال نجاح أو هدفاً سعرياً مختلقاً.`+caution;
 return header+warning+'أنا في وضع التحليل المحدود، وليس نموذج محادثة عاماً. ما فهمت طلبك بشكل كافٍ؛ حدّد إن كنت تقصد مؤشراً أو سيناريو أو إدارة مخاطر. يمكن تفعيل نموذج المحادثة من إعدادات السيرفر لتوسيع الفهم، بدون ضمان دقة كل جواب.';
}
