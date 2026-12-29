/* أكاديمية Apex — المحتوى ثابت داخل الملف (لا يُقرأ من قاعدة البيانات) */
var ACADEMY_LESSONS = [{"id": "crypto-basics", "cat": "basics", "mins": 3, "reward": 5, "title": "ما هي العملات الرقمية وكيف يعمل البلوكتشين؟", "desc": "فكرة مبسّطة عن العملات الرقمية والبلوكتشين وكيف تُحفظ المعاملات بلا وسيط.", "sections": [{"h": "ما هي العملة الرقمية؟", "p": "العملة الرقمية أصل مالي ينتقل عبر الإنترنت بدل البنوك مثل Bitcoin و Ethereum. لا يملكها شخص واحد، بل تُدار بسجل مشترك يحفظه آلاف المشاركين في الشبكة.", "ul": ["لا تحتاج بنكاً ولا وسيطاً لتحويلها من شخص لآخر.", "مِلكيتك تُثبت بالمفتاح الخاص (Private Key) الذي لا يعرفه إلا صاحب الحساب.", "سعرها متغيّر لأن العرض والطلب هما من يحدّدان القيمة."]}, {"h": "ما هو البلوكتشين؟", "p": "البلوكتشين دفتر أستاذ مفتوح: كل معاملة تُسجَّل في «كتلة» تُربط بالكتلة التي قبلها فتتكوّن سلسلة، وتغيير سجل قديم يحتاج تغيير كل ما بعده وموافقة الشبكة.", "ul": ["شفافية: أي شخص يستطيع التحقق من المعاملات.", "لامركزية: لا يوجد خادم واحد يتحكّم بالشبكة.", "أمان: أي تلاعب بسجل يُرفض من بقية العُقد."]}, {"h": "مثال عملي", "p": "أحمد يرسل 0.01 BTC لسارة: تُوقَّع المعاملة بمفتاح أحمد الخاص، تُنشر للشبكة، فتتحقق منها العُقد وتضيفها ككتلة جديدة. بعد بضع دقائق تصبح المعاملة نهائية بلا حاجة لموافقة أي بنك.", "ul": []}], "quiz": [{"q": "ما الذي يُثبت ملكيتك لعملة رقمية؟", "opts": ["اسم المستخدم في المنصة", "المفتاح الخاص (Private Key)", "البنك المركزي", "عنوان البريد الإلكتروني"]}, {"q": "لماذا يصعب تغيير معاملة قديمة في البلوكتشين؟", "opts": ["لأنها تُحفظ على ورق", "لأن الشركة المالكة تمنع ذلك", "لأن كل كتلة مرتبطة بما قبلها وتحتاج موافقة الشبكة", "لأن المعاملات تُمحى كل يوم"]}]}, {"id": "spot-vs-futures", "cat": "trading", "mins": 4, "reward": 5, "title": "الفرق بين التداول الفوري (Spot) والعقود الآجلة (Futures)", "desc": "متى تملك الأصل فعلياً؟ ومتى تتداول بالرفع المالي؟ مقارنة مبسّطة وأمثلة بالأرقام.", "sections": [{"h": "التداول الفوري (Spot)", "p": "تشتري العملة فتصبح مالكاً لها فعلياً، والربح يأتي من ارتفاع السعر فقط، وأقصى خسارة هي ما دفعت.", "ul": ["تملك الأصل وتستطيع تحويله لمحفظتك متى شئت.", "بلا رفع مالي وبلا سعر تصفية.", "مناسب للمبتدئ والاحتفاظ متوسط وطويل المدى."]}, {"h": "العقود الآجلة (Futures)", "p": "تفتح مركزاً (شراء أو بيع) على سعر الأصل دون امتلاكه، مع رفع مالي يضاعف الربح والخسارة معاً.", "ul": ["الرفع المالي (مثلاً 10x) يعني مركزاً أكبر من رأس المال المستخدم.", "يوجد سعر تصفية (Liquidation): إذا تحرّك السوق ضدّك تُغلق المنصة المركز ويُخصم الهامش.", "مناسب لمن يفهم إدارة المخاطر ويضع وقف خسارة دائماً."]}, {"h": "مثال سريع بالأرقام", "p": "اشتريت بقيمة 100 USDT في السوق الفوري وارتفع السعر 5% → ربحك ≈ 5 USDT. وبنفس 100 USDT في العقود برفع 10x: ربحك ≈ 50 USDT عند +5%، وخسارتك ≈ 50 USDT عند -5%، وتُصفّى عند هبوط ≈ 10%.", "ul": []}], "quiz": [{"q": "أي مما يلي يخصّ التداول الفوري فقط؟", "opts": ["تملّك الأصل فعلياً", "الرفع المالي", "سعر التصفية", "هامش الصيانة"]}, {"q": "ماذا يعني الرفع المالي 10x؟", "opts": ["ربحك مضمون ×10", "حجم المركز يصبح 10 أضعاف رأس المال المستخدم", "رسوم التداول ×10", "لا يمكن أن تخسر"]}, {"q": "ما الخطر الأكبر في العقود الآجلة؟", "opts": ["بطء التنفيذ", "رسوم شهرية", "التصفية عند تحرّك السوق ضدّك", "تجميد الأصل"]}]}, {"id": "security-scams", "cat": "security", "mins": 3, "reward": 8, "title": "كيف تحمي حسابك ومحفظتك من الاحتيال والتصيد؟", "desc": "قواعد عملية تحمي أموالك من التصيّد والاحتيال الهندسي وسرقة الحساب.", "sections": [{"h": "التصيّد (Phishing)", "p": "رسالة أو رابط مزوّر يطلب منك تسجيل الدخول أو كود التحقق. القاعدة الذهبية: لا تُدخل كلمة مرورك إلا من عنوان الموقع الرسمي الذي تكتبه بنفسك.", "ul": ["تحقّق من النطاق حرفياً: النطاق الرسمي واحد ولا يشبهه أي نطاق مشابه.", "لا ترسل كود التحقق (2FA/OTP) لأي شخص ولا لأي موقع.", "عند الشك: أغلق الرابط واكتب عنوان المنصة يدوياً."]}, {"h": "الاحتيال الهندسي", "p": "شخص يدّعي أنه الدعم الفني أو الإدارة أو أنك «فزت بجائزة»، ثم يطلب إيداعاً أو مفتاحاً خاصاً أو كوداً.", "ul": ["لا يوجد دعم رسمي يطلب كلمة مرورك أو كود التحقق.", "لا تشارك لقطة شاشة فيها رموز أو أكواد.", "أي «فرصة» تضمن ربحاً ثابتاً = احتيال."]}, {"h": "أمان الحساب الأساسي", "p": "", "ul": ["كلمة مرور طويلة وفريدة لكل موقع + مدير كلمات مرور.", "فعّل التحقق بخطوتين (2FA) على كل حساباتك.", "تجنّب شبكات Wi-Fi العامة عند إجراء عمليات مالية."]}], "quiz": [{"q": "راسلك شخص يقول إنه الدعم الفني ويطلب كود التحقق — ماذا تفعل؟", "opts": ["أرسله ليتحقق من حسابي", "أرسل نصفه فقط", "أرفض وأبلّغ الإدارة فوراً", "أشاركه إذا كان يتحدّث العربية"]}, {"q": "كيف تعرف أن رابط تسجيل الدخول مزوّر؟", "opts": ["لأن الصفحة أسرع", "لأن في النطاق حرفاً مختلفاً أو امتداداً غريباً", "لأن الصفحة بالعربية", "لا يمكن معرفة ذلك"]}]}, {"id": "apex-guide", "cat": "apex", "mins": 4, "reward": 5, "title": "دليل استخدام منصة Apex Crypto (الإيداع، السحب، التحويل)", "desc": "جولة سريعة خطوة بخطوة: كيف تودع، تسحب، وتحوّل بين حسابات المنصة بأمان.", "sections": [{"h": "الإيداع", "p": "من المحفظة اختر «إيداع» ثم العملة والشبكة.", "ul": ["انسخ عنوان الإيداع أو امسح رمز QR.", "أرسل من محفظة خارجية على نفس الشبكة المذكورة في الصفحة.", "انتظر تأكيدات الشبكة ليظهر الرصيد في المحفظة."]}, {"h": "السحب", "p": "من المحفظة اختر «سحب» ثم العملة وأدخل العنوان.", "ul": ["تأكّد من الشبكة والعنوان حرفياً — المعاملة لا تُلغى بعد الإرسال.", "الحد الأدنى والعمولة يظهران قبل تأكيد الطلب.", "قد تطلب المنصة كود تحقق إضافي لحماية الطلب."]}, {"h": "التحويل الداخلي", "p": "التحويل بين حساب التداول الفوري وحساب العقود الآجلة (أو العكس) فوري ومجاني وبلا رسوم شبكة.", "ul": ["المحفظة ← تحويل ← اختر الوجهة والمبلغ.", "لا يحتاج عنواناً خارجياً ولا يخرج من المنصة."]}], "quiz": [{"q": "ماذا يحدث لو أرسلت USDT عبر شبكة مختلفة عن التي تعرضها صفحة الإيداع؟", "opts": ["يصل الرصيد أسرع", "قد لا يصل المبلغ وقد يضيع", "المنصة تحوّله تلقائياً", "لا فرق بين الشبكات"]}, {"q": "ما خصائص التحويل الداخلي بين حساب التداول والعقود؟", "opts": ["فوري وبدون رسوم شبكة", "يستغرق 24 ساعة", "يحتاج عنواناً خارجياً", "له رسوم شبكة"]}]}, {"id": "apx-coin", "cat": "apex", "mins": 3, "reward": 5, "title": "كل ما تحتاج معرفته عن عملة Apex (APX)", "desc": "ما هي APX، كيف تُحسب قيمتها، ومن أين تحصل عليها داخل المنصة.", "sections": [{"h": "ما هي APX؟", "p": "APX هي عملة منصة Apex الداخلية: وحدة القيمة المستخدمة داخل المنصة، وسعرها يُحدَّث من محرّك الأسعار الخاص بالمنصة.", "ul": []}, {"h": "كيف تُحسب قيمة رصيدك؟", "p": "قيمة رصيدك بالدولار = عدد APX × سعر APX الحالي.", "ul": ["سعرها داخلي من محرّك المنصة وليس من بورصة خارجية.", "تظهر في المحفظة مثل بقية العملات."]}, {"h": "من أين تحصل على APX؟", "p": "", "ul": ["إكمال دروس الأكاديمية واجتياز اختباراتها (مكافأة فورية).", "التداول والتحويل الداخلي داخل المنصة.", "عروض المنصة والفعاليات."]}], "quiz": [{"q": "أين يظهر رصيدك من APX؟", "opts": ["في محفظة المنصة", "في البريد الإلكتروني", "في ملف PDF", "لا يظهر"]}, {"q": "كيف تُحسب قيمة رصيد APX بالدولار؟", "opts": ["بعدد الدروس المكتملة", "الكمية × سعر APX الحالي", "بعدد مرات تسجيل الدخول", "لا تُحسب"]}]}, {"id": "risk-mgmt", "cat": "trading", "mins": 4, "reward": 8, "title": "أساسيات إدارة المخاطر قبل فتح أي صفقة", "desc": "قواعد بسيطة تحمي رأس مالك: نسبة المخاطرة، وقف الخسارة، وحجم المركز.", "sections": [{"h": "قاعدة 1–2%", "p": "لا تخاطر بأكثر من 1–2% من رأس مالك في صفقة واحدة، حتى لو كنت واثقاً منها جداً.", "ul": []}, {"h": "وقف الخسارة (Stop Loss)", "p": "أمر يُغلق الصفقة تلقائياً عند سعر تحدّده أنت مسبقاً.", "ul": ["حدّده قبل الدخول لا بعد الخسارة.", "لا تُبعد وقف الخسارة عن السعر «حتى يرجع».", "في العقود راقب سعر التصفية ولا تترك مركزاً بلا وقف."]}, {"h": "حجم المركز الصحيح", "p": "حجم الصفقة = (رأس المال × نسبة المخاطرة) ÷ مسافة وقف الخسارة. مثال: رأس مال 1000 USDT ومخاطرة 2% = خسارة قصوى 20 USDT. لو كان الوقف 5% من السعر فحجم الصفقة المناسب 400 USDT (20 ÷ 0.05).", "ul": []}, {"h": "نفسية التداول", "p": "", "ul": ["لا تُضاعف صفقة خاسرة بلا خطة.", "سجّل صفقاتك ولا تنتقم من السوق.", "ابتعد عن التداول وأنت غاضب أو متعب."]}], "quiz": [{"q": "كم يجب أن تكون نسبة المخاطرة في صفقة واحدة للمبتدئ؟", "opts": ["25% من رأس المال", "50%", "1–2% فقط", "كل رأس المال"]}, {"q": "متى تحدّد وقف الخسارة؟", "opts": ["قبل الدخول في الصفقة", "بعد أن تبدأ الخسارة", "عندما تقترب التصفية", "لا تحتاجه"]}, {"q": "رأس مال 1000، مخاطرة 2%، ووقف الخسارة 5% من السعر — ما حجم الصفقة المناسب؟", "opts": ["20 USDT", "400 USDT", "1000 USDT", "200 USDT"]}]}];

(function () {
  'use strict';
  var CATS = [{ id: 'all', name: 'الكل' }, { id: 'basics', name: 'أساسيات الكريبتو' }, { id: 'trading', name: 'التداول' }, { id: 'security', name: 'الأمان' }, { id: 'apex', name: 'شروحات Apex Crypto' }];
  var ICON = { basics: '🪙', trading: '📈', security: '🛡️', apex: '⚡' };
  var LESSONS = window.ACADEMY_LESSONS;

  var $ = function (id) { return document.getElementById(id); };
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function tok() { try { var s = JSON.parse(localStorage.getItem('skygo_session') || '{}'); return s.token || localStorage.getItem('apex_token') || ''; } catch (e) { return ''; } }
  function api(path, opts) {
    opts = opts || {};
    var h = {};
    var t = tok();
    if (t) h['Authorization'] = 'Bearer ' + t;
    if (opts.body) h['Content-Type'] = 'application/json';
    return fetch(path, { method: opts.method || 'GET', headers: h, credentials: 'same-origin', cache: 'no-store', body: opts.body })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { return { status: r.status, ok: r.ok, d: d || {} }; }); });
  }

  var S = { cat: 'all', done: {}, reward: 0, apx: null, lesson: null, quiz: null, busy: false, authed: true };

  function catName(id) { for (var i = 0; i < CATS.length; i++) if (CATS[i].id === id) return CATS[i].name; return ''; }
  function lessonById(id) { for (var i = 0; i < LESSONS.length; i++) if (LESSONS[i].id === id) return LESSONS[i]; return null; }

  function toast(msg, ok) {
    var t = $('toast');
    t.textContent = msg; t.className = 'toast show ' + (ok ? 'ok' : 'err');
    clearTimeout(toast._t); toast._t = setTimeout(function () { t.className = 'toast'; }, 3200);
  }

  function renderChips() {
    var box = $('chips'); box.innerHTML = '';
    CATS.forEach(function (c) {
      var b = document.createElement('button');
      b.type = 'button'; b.className = 'chip' + (S.cat === c.id ? ' on' : ''); b.textContent = c.name;
      b.addEventListener('click', function () { S.cat = c.id; renderChips(); renderGrid(); });
      box.appendChild(b);
    });
  }

  function renderGrid() {
    var g = $('grid'); g.innerHTML = '';
    var list = LESSONS.filter(function (l) { return S.cat === 'all' || l.cat === S.cat; });
    if (!list.length) { g.innerHTML = '<div class="empty">لا توجد دروس في هذا التصنيف بعد.</div>'; return; }
    list.forEach(function (l) {
      var done = !!S.done[l.id];
      var c = document.createElement('button');
      c.type = 'button'; c.className = 'card' + (done ? ' done' : '');
      c.setAttribute('data-lesson', l.id);
      c.innerHTML =
        '<div class="cardTop"><span class="cico">' + ICON[l.cat] + '</span>' +
        '<span class="pill ' + (done ? 'ok' : 'new') + '">' + (done ? 'مكتمل ✓' : 'جديد') + '</span></div>' +
        '<h3 class="ctit">' + esc(l.title) + '</h3>' +
        '<p class="cdesc">' + esc(l.desc) + '</p>' +
        '<div class="cardFoot"><span class="meta">⏱ ' + l.mins + ' دقائق</span><span class="rew">+' + l.reward + ' APX</span></div>';
      c.addEventListener('click', function () { openLesson(l.id); });
      g.appendChild(c);
    });
  }

  function renderSummary() {
    var n = Object.keys(S.done).length, total = LESSONS.length;
    $('doneN').textContent = n; $('totalN').textContent = total;
    $('rewN').textContent = (Math.round(S.reward * 100) / 100);
    $('barFill').style.width = (total ? Math.round(n * 100 / total) : 0) + '%';
    $('apxBal').textContent = (S.apx == null ? '—' : (Math.round(Number(S.apx) * 100) / 100));
    $('heroMsg').textContent = n >= total && total
      ? '🎉 أكملت كل الدروس! استمر بمراجعة المحتوى قبل كل صفقة.'
      : (n ? 'جميل! أكمل درساً جديداً واجتز اختباره لتكسب المزيد من APX.' : 'أكمل درساً واجتز اختباره لتكسب مكافأة APX فوراً.');
  }

  function openLesson(id) {
    var l = lessonById(id); if (!l) return;
    S.lesson = l;
    var done = !!S.done[id];
    $('rdTitle').textContent = l.title;
    $('rdMeta').textContent = catName(l.cat) + ' · ⏱ ' + l.mins + ' دقائق · +' + l.reward + ' APX';
    var body = '';
    if (done) body += '<div class="doneNote">✓ أكملت هذا الدرس وحصلت على مكافأته (' + l.reward + ' APX).</div>';
    body += '<p class="lead">' + esc(l.desc) + '</p>';
    l.sections.forEach(function (s) {
      body += '<h3>' + esc(s.h) + '</h3>';
      if (s.p) body += '<p>' + esc(s.p) + '</p>';
      if (s.ul && s.ul.length) {
        body += '<ul>';
        s.ul.forEach(function (x) { body += '<li>' + esc(x) + '</li>'; });
        body += '</ul>';
      }
    });
    $('rdBody').innerHTML = body;
    $('rdBody').scrollTop = 0;
    var btn = $('startQuiz');
    btn.disabled = done; btn.textContent = done ? 'الدرس مكتمل ✓' : 'ابدأ الاختبار السريع (Quiz)';
    btn.onclick = function () { if (!done) openQuiz(l); };
    $('reader').classList.add('open');
    $('reader').setAttribute('aria-hidden', 'false');
    document.body.classList.add('lock');
  }
  function closeReader() { $('reader').classList.remove('open'); $('reader').setAttribute('aria-hidden', 'true'); if (!$('quiz').classList.contains('open')) document.body.classList.remove('lock'); }

  function openQuiz(l) {
    S.quiz = { lesson: l, sel: l.quiz.map(function () { return -1; }) };
    $('qzTitle').textContent = 'اختبار سريع — ' + l.title;
    $('qzSub').textContent = l.quiz.length + ' أسئلة · أجب على الكل لتحصل على +' + l.reward + ' APX';
    var box = $('qzBody'); box.innerHTML = '';
    l.quiz.forEach(function (q, qi) {
      var wrap = document.createElement('div');
      wrap.className = 'qq'; wrap.setAttribute('data-q', qi);
      wrap.innerHTML = '<div class="qh"><b>سؤال ' + (qi + 1) + '</b> ' + esc(q.q) + '</div>';
      q.opts.forEach(function (o, oi) {
        var b = document.createElement('button');
        b.type = 'button'; b.className = 'opt'; b.textContent = o;
        b.addEventListener('click', function () {
          S.quiz.sel[qi] = oi;
          Array.prototype.forEach.call(wrap.querySelectorAll('.opt'), function (x) { x.classList.remove('on'); });
          b.classList.add('on');
        });
        wrap.appendChild(b);
      });
      box.appendChild(wrap);
    });
    box.scrollTop = 0;
    var btn = $('qzCheck');
    btn.disabled = false; btn.textContent = 'تحقق من الإجابات';
    $('qzBody').style.display = ''; $('qzFoot').style.display = ''; $('qzResult').style.display = 'none'; $('qzResult').innerHTML = '';
    $('quiz').classList.add('open'); $('quiz').setAttribute('aria-hidden', 'false');
    document.body.classList.add('lock');
  }
  function closeQuiz() { $('quiz').classList.remove('open'); $('quiz').setAttribute('aria-hidden', 'true'); if (!$('reader').classList.contains('open')) document.body.classList.remove('lock'); }

  function showResult(html, cls) { $('qzBody').style.display = 'none'; $('qzFoot').style.display = 'none'; var r = $('qzResult'); r.style.display = ''; r.className = 'qzres ' + cls; r.innerHTML = html; }

  function checkQuiz() {
    if (!S.quiz || S.busy) return;
    var l = S.quiz.lesson;
    if (S.quiz.sel.some(function (x) { return x < 0; })) { toast('جاوب على كل الأسئلة أولاً', false); return; }
    var btn = $('qzCheck'); S.busy = true; btn.disabled = true; btn.textContent = 'جارٍ التحقق...';
    api('/api/academy/complete', { method: 'POST', body: JSON.stringify({ lessonId: l.id, answers: S.quiz.sel }) })
      .then(function (r) {
        S.busy = false; btn.disabled = false; btn.textContent = 'تحقق من الإجابات';
        if (r.status === 401) { S.authed = false; showResult('<div class="rz">سجّل الدخول أولاً لتكسب المكافأة.</div><a class="rzbtn" href="login.html?next=academy.html">تسجيل الدخول</a>', 'err'); return; }
        if (!r.ok || !r.d || r.d.ok !== true) {
          if (r.d && r.d.error === 'wrong_answers') { showResult('<div class="rz">❌ إجابة غير صحيحة. راجع الدرس بتمعّن وأعد المحاولة.</div><div class="rzbtns"><button type="button" class="rzbtn2" id="qzRetry">إعادة المحاولة</button></div>', 'err'); bindRetry(); return; }
          if (r.d && r.d.error === 'bad_lesson') { showResult('<div class="rz">هذا الدرس غير متاح حالياً.</div>', 'err'); return; }
          showResult('<div class="rz">تعذّر التحقق الآن، حاول بعد قليل.</div><div class="rzbtns"><button type="button" class="rzbtn2" id="qzRetry">إعادة المحاولة</button></div>', 'err'); bindRetry(); return;
        }
        var d = r.d;
        if (d.completed) S.done = toDone(d.completed);
        else S.done[l.id] = true;
        if (typeof d.totalReward === 'number') S.reward = d.totalReward;
        else S.reward = Math.round((S.reward + (d.alreadyCompleted ? 0 : l.reward)) * 100) / 100;
        if (typeof d.apxBalance === 'number') S.apx = d.apxBalance;
        renderSummary(); renderGrid();
        var got = Number(d.reward) || 0;
        if (d.alreadyCompleted || got <= 0) {
          showResult('<div class="rz">✓ هذا الدرس مكتمل مسبقاً وتم احتساب مكافأته.</div><div class="rzbtns"><button type="button" class="rzbtn2" id="qzDone">العودة للدروس</button></div>', 'ok');
        } else {
          showResult('<div class="rzbig">🎉 أحسنت!</div><div class="rz">ربحت <b>+' + got + ' APX</b> وأضيفت فوراً إلى محفظتك.</div><div class="rzbtns"><button type="button" class="rzbtn2" id="qzDone">العودة للدروس</button></div>', 'ok');
        }
        bindDone();
        toast('تم إكمال الدرس ومكافأتك أضيفت', true);
        try {
          document.dispatchEvent(new CustomEvent('apex-balance-changed'));
        } catch (e) {}
      })
      .catch(function () { S.busy = false; btn.disabled = false; btn.textContent = 'تحقق من الإجابات'; toast('تعذّر الاتصال بالخادم', false); });
  }
  function bindRetry() { var b = $('qzRetry'); if (b) b.onclick = function () { openQuiz(S.quiz.lesson); }; }
  function bindDone() { var b = $('qzDone'); if (b) b.onclick = function () { closeQuiz(); closeReader(); }; }

  function toDone(arr) { var o = {}; (arr || []).forEach(function (x) { o[x.id || x] = true; }); return o; }

  function loadProgress() {
    if (!tok()) { S.authed = false; }
    return api('/api/academy/progress').then(function (r) {
      if (r.status === 401) { S.authed = false; $('loginNote').style.display = ''; return; }
      if (!r.ok || !r.d || r.d.ok !== true) return;
      S.authed = true;
      S.done = toDone(r.d.completed);
      S.reward = Number(r.d.totalReward) || 0;
      S.apx = Number(r.d.apxBalance) || 0;
      if (Array.isArray(r.d.lessons)) {
        r.d.lessons.forEach(function (x) { var l = lessonById(x.id); if (l && Number(x.reward) > 0) l.reward = Number(x.reward); });
      }
      renderSummary(); renderGrid();
    }).catch(function () {});
  }

  function init() {
    renderChips(); renderGrid(); renderSummary();
    $('readerClose').addEventListener('click', closeReader);
    $('quizClose').addEventListener('click', closeQuiz);
    $('qzCheck').addEventListener('click', checkQuiz);
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') { if ($('quiz').classList.contains('open')) closeQuiz(); else closeReader(); } });
    loadProgress();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
  window.APEX_ACADEMY = { lessons: LESSONS, state: S, reload: loadProgress };
})();
