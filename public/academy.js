/* أكاديمية Apex — محتوى تعليمي ثابت داخل الملف (بلا قاعدة بيانات) */
var ACADEMY_LESSONS = [{"id": "crypto-basics", "cat": "basics", "mins": 3, "title": "ما هي العملات الرقمية وكيف يعمل البلوكتشين؟", "desc": "فكرة مبسّطة عن العملات الرقمية والبلوكتشين وكيف تُحفظ المعاملات بلا وسيط.", "sections": [{"h": "ما هي العملة الرقمية؟", "p": "العملة الرقمية أصل مالي ينتقل عبر الإنترنت بدل البنوك مثل Bitcoin و Ethereum. لا يملكها شخص واحد، بل تُدار بسجل مشترك يحفظه آلاف المشاركين في الشبكة.", "ul": ["لا تحتاج بنكاً ولا وسيطاً لتحويلها من شخص لآخر.", "مِلكيتك تُثبت بالمفتاح الخاص (Private Key) الذي لا يعرفه إلا صاحب الحساب.", "سعرها متغيّر لأن العرض والطلب هما من يحدّدان القيمة."]}, {"h": "ما هو البلوكتشين؟", "p": "البلوكتشين دفتر أستاذ مفتوح: كل معاملة تُسجَّل في «كتلة» تُربط بالكتلة التي قبلها فتتكوّن سلسلة، وتغيير سجل قديم يحتاج تغيير كل ما بعده وموافقة الشبكة.", "ul": ["شفافية: أي شخص يستطيع التحقق من المعاملات.", "لامركزية: لا يوجد خادم واحد يتحكّم بالشبكة.", "أمان: أي تلاعب بسجل يُرفض من بقية العُقد."]}, {"h": "مثال عملي", "p": "أحمد يرسل 0.01 BTC لسارة: تُوقَّع المعاملة بمفتاح أحمد الخاص، تُنشر للشبكة، فتتحقق منها العُقد وتضيفها ككتلة جديدة. بعد بضع دقائق تصبح المعاملة نهائية بلا حاجة لموافقة أي بنك.", "ul": []}], "quiz": [{"q": "ما الذي يُثبت ملكيتك لعملة رقمية؟", "opts": ["اسم المستخدم في المنصة", "المفتاح الخاص (Private Key)", "البنك المركزي", "عنوان البريد الإلكتروني"]}, {"q": "لماذا يصعب تغيير معاملة قديمة في البلوكتشين؟", "opts": ["لأنها تُحفظ على ورق", "لأن الشركة المالكة تمنع ذلك", "لأن كل كتلة مرتبطة بما قبلها وتحتاج موافقة الشبكة", "لأن المعاملات تُمحى كل يوم"]}]}, {"id": "spot-vs-futures", "cat": "trading", "mins": 4, "title": "الفرق بين التداول الفوري (Spot) والعقود الآجلة (Futures)", "desc": "متى تملك الأصل فعلياً؟ ومتى تتداول بالرفع المالي؟ مقارنة مبسّطة وأمثلة بالأرقام.", "sections": [{"h": "التداول الفوري (Spot)", "p": "تشتري العملة فتصبح مالكاً لها فعلياً، والربح يأتي من ارتفاع السعر فقط، وأقصى خسارة هي ما دفعت.", "ul": ["تملك الأصل وتستطيع تحويله لمحفظتك متى شئت.", "بلا رفع مالي وبلا سعر تصفية.", "مناسب للمبتدئ والاحتفاظ متوسط وطويل المدى."]}, {"h": "العقود الآجلة (Futures)", "p": "تفتح مركزاً (شراء أو بيع) على سعر الأصل دون امتلاكه، مع رفع مالي يضاعف الربح والخسارة معاً.", "ul": ["الرفع المالي (مثلاً 10x) يعني مركزاً أكبر من رأس المال المستخدم.", "يوجد سعر تصفية (Liquidation): إذا تحرّك السوق ضدّك تُغلق المنصة المركز ويُخصم الهامش.", "مناسب لمن يفهم إدارة المخاطر ويضع وقف خسارة دائماً."]}, {"h": "مثال سريع بالأرقام", "p": "اشتريت بقيمة 100 USDT في السوق الفوري وارتفع السعر 5% → ربحك ≈ 5 USDT. وبنفس 100 USDT في العقود برفع 10x: ربحك ≈ 50 USDT عند +5%، وخسارتك ≈ 50 USDT عند -5%، وتُصفّى عند هبوط ≈ 10%.", "ul": []}], "quiz": [{"q": "أي مما يلي يخصّ التداول الفوري فقط؟", "opts": ["تملّك الأصل فعلياً", "الرفع المالي", "سعر التصفية", "هامش الصيانة"]}, {"q": "ماذا يعني الرفع المالي 10x؟", "opts": ["ربحك مضمون ×10", "حجم المركز يصبح 10 أضعاف رأس المال المستخدم", "رسوم التداول ×10", "لا يمكن أن تخسر"]}, {"q": "ما الخطر الأكبر في العقود الآجلة؟", "opts": ["بطء التنفيذ", "رسوم شهرية", "التصفية عند تحرّك السوق ضدّك", "تجميد الأصل"]}]}, {"id": "security-scams", "cat": "security", "mins": 3, "title": "كيف تحمي حسابك ومحفظتك من الاحتيال والتصيد؟", "desc": "قواعد عملية تحمي أموالك من التصيّد والاحتيال الهندسي وسرقة الحساب.", "sections": [{"h": "التصيّد (Phishing)", "p": "رسالة أو رابط مزوّر يطلب منك تسجيل الدخول أو كود التحقق. القاعدة الذهبية: لا تُدخل كلمة مرورك إلا من عنوان الموقع الرسمي الذي تكتبه بنفسك.", "ul": ["تحقّق من النطاق حرفياً: النطاق الرسمي واحد ولا يشبهه أي نطاق مشابه.", "لا ترسل كود التحقق (2FA/OTP) لأي شخص ولا لأي موقع.", "عند الشك: أغلق الرابط واكتب عنوان المنصة يدوياً."]}, {"h": "الاحتيال الهندسي", "p": "شخص يدّعي أنه الدعم الفني أو الإدارة أو أنك «فزت بجائزة»، ثم يطلب إيداعاً أو مفتاحاً خاصاً أو كوداً.", "ul": ["لا يوجد دعم رسمي يطلب كلمة مرورك أو كود التحقق.", "لا تشارك لقطة شاشة فيها رموز أو أكواد.", "أي «فرصة» تضمن ربحاً ثابتاً = احتيال."]}, {"h": "أمان الحساب الأساسي", "p": "", "ul": ["كلمة مرور طويلة وفريدة لكل موقع + مدير كلمات مرور.", "فعّل التحقق بخطوتين (2FA) على كل حساباتك.", "تجنّب شبكات Wi-Fi العامة عند إجراء عمليات مالية."]}], "quiz": [{"q": "راسلك شخص يقول إنه الدعم الفني ويطلب كود التحقق — ماذا تفعل؟", "opts": ["أرسله ليتحقق من حسابي", "أرسل نصفه فقط", "أرفض وأبلّغ الإدارة فوراً", "أشاركه إذا كان يتحدّث العربية"]}, {"q": "كيف تعرف أن رابط تسجيل الدخول مزوّر؟", "opts": ["لأن الصفحة أسرع", "لأن في النطاق حرفاً مختلفاً أو امتداداً غريباً", "لأن الصفحة بالعربية", "لا يمكن معرفة ذلك"]}]}, {"id": "apex-guide", "cat": "apex", "mins": 5, "title": "دليل استخدام منصة Apex Crypto (الإيداع، السحب، التحويل)", "desc": "جولة عملية: الإيداع من منصة خارجية، السحب، والتحويل الداخلي عبر Apex Pay بمسح رمز QR — يصل خلال ثوانٍ وبأقل عمولة.", "sections": [{"h": "الإيداع", "p": "من المحفظة اختر «إيداع» ثم العملة والشبكة.", "ul": ["انسخ عنوان الإيداع أو امسح رمز QR.", "أرسل من محفظة خارجية على نفس الشبكة المذكورة في الصفحة.", "انتظر تأكيدات الشبكة ليظهر الرصيد في المحفظة."]}, {"h": "السحب", "p": "من المحفظة اختر «سحب» ثم العملة وأدخل العنوان.", "ul": ["تأكّد من الشبكة والعنوان حرفياً — المعاملة لا تُلغى بعد الإرسال.", "الحد الأدنى والعمولة يظهران قبل تأكيد الطلب.", "قد تطلب المنصة كود تحقق إضافي لحماية الطلب."]}, {"h": "التحويل الداخلي", "p": "التحويل بين حساب التداول الفوري وحساب العقود الآجلة (أو العكس) فوري ومجاني وبلا رسوم شبكة.", "ul": ["المحفظة ← تحويل ← اختر الوجهة والمبلغ.", "لا يحتاج عنواناً خارجياً ولا يخرج من المنصة."]}, {"h": "التحويل بين أعضاء المنصة عبر Apex Pay — رمز QR خلال ثوانٍ", "p": "إذا كان المستلم عضواً في Apex Crypto فما تحتاج عنوان محفظة خارجي ولا انتظار تأكيدات الشبكة — التحويل الداخلي يتم عبر Apex Pay مباشرةً: أعطِ المستلم كوده (APX) أو بريده أو رقم حسابه أو امسح رمز QR الخاص به، فيصل المبلغ خلال ثوانٍ معدودة بعمولة أقل (0.5% فقط) وبدون أي رسوم شبكة.", "ul": ["أسرع طريقة: امسح رمز QR من بطاقة المستلم داخل صفحة Pay — يتعبّى الكود تلقائياً ويظهر اسم المستلم فوراً بلا أخطاء كتابة.", "تتحقق المنصة من حساب المستلم وتعرض اسمه وكوده قبل التأكيد — تأكّد أن الاسم مطابق لمن تريد.", "العمولة الوحيدة هي عمولة المنصة (0.5%) وتُعرض لك بوضوح قبل التأكيد — لا رسوم شبكة ولا رسوم غاز.", "بعد التأكيد تظهر العملية فوراً في سجل محفظتك ومحفظة المستلم، وتستطيع مراجعتها في أي وقت.", "التحويل بين حساب التداول الفوري وحساب العقود الآجلة (أو العكس) فوري ومجاني بالكامل ولا يُعد تحويلاً خارجياً.", "إذا كنت تاجراً، أنشئ «طلب دفع» برابط وQR فيه المبلغ والعملة ليدفع الزبون مباشرةً من هاتفه."]}], "quiz": [{"q": "ماذا يحدث لو أرسلت USDT عبر شبكة مختلفة عن التي تعرضها صفحة الإيداع؟", "opts": ["يصل الرصيد أسرع", "قد لا يصل المبلغ وقد يضيع", "المنصة تحوّله تلقائياً", "لا فرق بين الشبكات"]}, {"q": "ما أسرع وأقلّ تكلفة لتحويل مبلغ لعضو آخر داخل منصة Apex؟", "opts": ["تحويل داخلي عبر Apex Pay بمسح رمز QR — يصل خلال ثوانٍ بعمولة 0.5% فقط", "سحب خارجي ثم إرسال على الشبكة", "إرسال المفتاح الخاص للمستلم", "التحويل الداخلي يحتاج 24 ساعة"]}]}, {"id": "risk-mgmt", "cat": "trading", "mins": 4, "title": "أساسيات إدارة المخاطر قبل فتح أي صفقة", "desc": "قواعد بسيطة تحمي رأس مالك: نسبة المخاطرة، وقف الخسارة، وحجم المركز.", "sections": [{"h": "قاعدة 1–2%", "p": "لا تخاطر بأكثر من 1–2% من رأس مالك في صفقة واحدة، حتى لو كنت واثقاً منها جداً.", "ul": []}, {"h": "وقف الخسارة (Stop Loss)", "p": "أمر يُغلق الصفقة تلقائياً عند سعر تحدّده أنت مسبقاً.", "ul": ["حدّده قبل الدخول لا بعد الخسارة.", "لا تُبعد وقف الخسارة عن السعر «حتى يرجع».", "في العقود راقب سعر التصفية ولا تترك مركزاً بلا وقف."]}, {"h": "حجم المركز الصحيح", "p": "حجم الصفقة = (رأس المال × نسبة المخاطرة) ÷ مسافة وقف الخسارة. مثال: رأس مال 1000 USDT ومخاطرة 2% = خسارة قصوى 20 USDT. لو كان الوقف 5% من السعر فحجم الصفقة المناسب 400 USDT (20 ÷ 0.05).", "ul": []}, {"h": "نفسية التداول", "p": "", "ul": ["لا تُضاعف صفقة خاسرة بلا خطة.", "سجّل صفقاتك ولا تنتقم من السوق.", "ابتعد عن التداول وأنت غاضب أو متعب."]}], "quiz": [{"q": "كم يجب أن تكون نسبة المخاطرة في صفقة واحدة للمبتدئ؟", "opts": ["25% من رأس المال", "50%", "1–2% فقط", "كل رأس المال"]}, {"q": "متى تحدّد وقف الخسارة؟", "opts": ["قبل الدخول في الصفقة", "بعد أن تبدأ الخسارة", "عندما تقترب التصفية", "لا تحتاجه"]}, {"q": "رأس مال 1000، مخاطرة 2%، ووقف الخسارة 5% من السعر — ما حجم الصفقة المناسب؟", "opts": ["20 USDT", "400 USDT", "1000 USDT", "200 USDT"]}]}];
var ACADEMY_EXAM = {"passScore": 4, "questions": [{"q": "ما الذي يُثبت ملكيتك لعملة رقمية؟", "opts": ["اسم المستخدم في المنصة", "المفتاح الخاص (Private Key)", "البنك المركزي", "عنوان البريد الإلكتروني"]}, {"q": "ماذا يعني الرفع المالي 10x في العقود الآجلة؟", "opts": ["ربحك مضمون ×10", "حجم المركز يصبح 10 أضعاف رأس المال المستخدم", "رسوم التداول ×10", "لا يمكن أن تخسر"]}, {"q": "راسلك شخص يقول إنه الدعم الفني ويطلب كود التحقق — ماذا تفعل؟", "opts": ["أرسله ليتحقق من حسابي", "أرسل نصفه فقط", "أرفض وأبلّغ الإدارة فوراً", "أشاركه إذا كان يتحدّث العربية"]}, {"q": "أرسلت USDT عبر شبكة مختلفة عن التي تعرضها صفحة الإيداع. ماذا يحدث؟", "opts": ["يصل الرصيد أسرع", "قد لا يصل المبلغ وقد يضيع", "المنصة تحوّله تلقائياً", "لا فرق بين الشبكات"]}, {"q": "لماذا يُنصح بتوزيع رأس المال على أكثر من صفقة؟", "opts": ["لزيادة عدد الصفقات فقط", "لتقليل أثر خسارة صفقة واحدة على الحساب", "لتجنّب دفع الرسوم", "لا فرق بين التوزيع والمركز الواحد"]}, {"q": "رأس مال 1000، مخاطرة 2%، ووقف الخسارة 5% من السعر — ما حجم الصفقة المناسب؟", "opts": ["20 USDT", "400 USDT", "1000 USDT", "200 USDT"]}]};

(function () {
  'use strict';
  var CATS = [{ id: 'all', name: 'الكل' }, { id: 'basics', name: 'أساسيات الكريبتو' }, { id: 'trading', name: 'التداول' }, { id: 'security', name: 'الأمان' }, { id: 'apex', name: 'شروحات Apex Crypto' }];
  var ICON = { basics: '🪙', trading: '📈', security: '🛡️', apex: '⚡' };
  var LESSONS = window.ACADEMY_LESSONS;
  var EXAM = window.ACADEMY_EXAM;

  var FAKE = { style: {}, classList: { add: function () {}, remove: function () {}, toggle: function () {}, contains: function () { return false; } }, setAttribute: function () {}, getAttribute: function () { return null; }, addEventListener: function () {}, appendChild: function () {}, querySelectorAll: function () { return []; }, set innerHTML(v) {}, get innerHTML() { return ''; }, set textContent(v) {}, get textContent() { return ''; } };
  var $ = function (id) { return document.getElementById(id) || FAKE; };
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

  var S = {
    cat: 'all', done: {}, busy: false, authed: true,
    exam: { verified: false, required: false, passed: false, attempts: 0, bestScore: 0, skipped: false, passScore: EXAM.passScore, total: EXAM.questions.length },
    lesson: null, quiz: null
  };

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
        '<div class="cardFoot"><span class="meta">⏱ ' + l.mins + ' دقائق</span><span class="quiztag">اختبار قصير</span></div>';
      c.addEventListener('click', function () { openLesson(l.id); });
      g.appendChild(c);
    });
  }

  function examText() {
    var ex = S.exam;
    if (ex.passed) return 'ناجح ✓';
    if (ex.required) return 'مطلوب';
    if (!ex.verified) return 'بعد التوثيق';
    return 'متاح';
  }

  function renderSummary() {
    var n = Object.keys(S.done).length, total = LESSONS.length, ex = S.exam;
    $('doneN').textContent = n; $('totalN').textContent = total;
    $('barFill').style.width = (total ? Math.round(n * 100 / total) : 0) + '%';
    var chip = $('examChip');
    chip.textContent = examText();
    chip.className = 'exchip' + (ex.passed ? ' ok' : (ex.required ? ' need' : ''));
    $('examState').textContent = examText();
    $('examState').className = 'hnum small ' + (ex.passed ? 'ok' : (ex.required ? 'need' : ''));
    $('heroMsg').textContent = ex.required
      ? 'اختبار الأكاديمية مطلوب: ' + EXAM.questions.length + ' أسئلة · النجاح ' + EXAM.passScore + ' إجابات صحيحة.'
      : (ex.passed ? 'اجتزت اختبار الأكاديمية.' : (n >= total && total ? 'أكملت جميع الدروس.' : 'أكمل الدروس ثم اجتز اختبار الأكاديمية.'));

    var card = $('examCard');
    if (!ex.verified && !ex.passed) { card.style.display = 'none'; }
    else {
      card.style.display = '';
      card.className = 'exam' + (ex.passed ? ' ok' : (ex.required ? ' need' : ''));
      $('examSub').textContent = ex.passed
        ? ('اجتزت الاختبار' + (ex.bestScore ? ' — أفضل نتيجة ' + ex.bestScore + '/' + ex.total : ''))
        : (EXAM.questions.length + ' أسئلة · النجاح ' + EXAM.passScore + ' إجابات صحيحة' + (ex.attempts ? ' · المحاولات: ' + ex.attempts : ''));
      $('examBtn').textContent = ex.passed ? 'إعادة الاختبار' : (ex.attempts ? 'أعد المحاولة' : 'ابدأ الاختبار');
    }
    $('examNote').style.display = (ex.required && !ex.passed && ex.skipped) ? '' : 'none';
  }

  function openLesson(id) {
    var l = lessonById(id); if (!l) return;
    S.lesson = l;
    var done = !!S.done[id];
    $('rdTitle').textContent = l.title;
    $('rdMeta').textContent = catName(l.cat) + ' · ⏱ ' + l.mins + ' دقائق';
    var body = '';
    if (done) body += '<div class="doneNote">✓ أكملت هذا الدرس.</div>';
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

  function renderQuestions(qs) {
    var box = $('qzBody'); box.innerHTML = '';
    qs.forEach(function (q, qi) {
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
  }

  function openSheetBase() {
    $('qzBody').style.display = ''; $('qzFoot').style.display = ''; $('qzResult').style.display = 'none'; $('qzResult').innerHTML = '';
    $('quiz').classList.add('open'); $('quiz').setAttribute('aria-hidden', 'false');
    document.body.classList.add('lock');
  }

  function openQuiz(l) {
    S.quiz = { kind: 'lesson', lesson: l, sel: l.quiz.map(function () { return -1; }) };
    $('qzTitle').textContent = 'اختبار سريع — ' + l.title;
    $('qzSub').textContent = l.quiz.length + ' أسئلة · أجب على الكل لإكمال الدرس';
    renderQuestions(l.quiz);
    $('qzSkip').style.display = 'none';
    var btn = $('qzCheck'); btn.disabled = false; btn.textContent = 'تحقق من الإجابات';
    openSheetBase();
  }

  function openExam() {
    S.quiz = { kind: 'exam', sel: EXAM.questions.map(function () { return -1; }) };
    $('qzTitle').textContent = 'اختبار الأكاديمية';
    $('qzSub').textContent = EXAM.questions.length + ' أسئلة · النجاح ' + EXAM.passScore + ' إجابات صحيحة' + (S.exam.attempts ? ' · المحاولات: ' + S.exam.attempts : '');
    renderQuestions(EXAM.questions);
    $('qzSkip').style.display = S.exam.passed ? 'none' : '';
    var btn = $('qzCheck'); btn.disabled = false; btn.textContent = 'تسليم الاختبار';
    openSheetBase();
  }

  function closeQuiz() { $('quiz').classList.remove('open'); $('quiz').setAttribute('aria-hidden', 'true'); if (!$('reader').classList.contains('open')) document.body.classList.remove('lock'); }

  function showResult(html, cls) { $('qzBody').style.display = 'none'; $('qzFoot').style.display = 'none'; var r = $('qzResult'); r.style.display = ''; r.className = 'qzres ' + cls; r.innerHTML = html; }
  function bindRetry(fn) { var b = $('qzRetry'); if (b) b.onclick = fn; }
  function bindDone() { var b = $('qzDone'); if (b) b.onclick = function () { closeQuiz(); closeReader(); }; }

  function failBox(msg) { return '<div class="rz">' + msg + '</div><div class="rzbtns"><button type="button" class="rzbtn2" id="qzRetry">إعادة المحاولة</button></div>'; }

  function checkQuiz() {
    if (!S.quiz || S.busy) return;
    if (S.quiz.sel.some(function (x) { return x < 0; })) { toast('أجب على جميع الأسئلة أولاً', false); return; }
    var btn = $('qzCheck'); S.busy = true; btn.disabled = true; btn.textContent = 'جارٍ التحقق...';
    if (S.quiz.kind === 'exam') return submitExam(btn);
    var l = S.quiz.lesson;
    api('/api/academy/complete', { method: 'POST', body: JSON.stringify({ lessonId: l.id, answers: S.quiz.sel }) })
      .then(function (r) {
        S.busy = false; btn.disabled = false; btn.textContent = 'تحقق من الإجابات';
        if (r.status === 401) { S.authed = false; showResult('<div class="rz">سجّل الدخول أولاً.</div><a class="rzbtn" href="login.html?next=academy.html">تسجيل الدخول</a>', 'err'); return; }
        if (!r.ok || !r.d || r.d.ok !== true) {
          if (r.d && r.d.error === 'wrong_answers') { showResult('<div class="rz">إجابة غير صحيحة. راجع الدرس وحاول مرة أخرى.</div><div class="rzbtns"><button type="button" class="rzbtn2" id="qzRetry">إعادة المحاولة</button></div>', 'err'); bindRetry(function () { openQuiz(l); }); return; }
          if (r.d && r.d.error === 'bad_lesson') { showResult('<div class="rz">هذا الدرس غير متاح حالياً.</div>', 'err'); return; }
          showResult(failBox('تعذّر التحقق. حاول مرة أخرى.'), 'err'); bindRetry(function () { openQuiz(l); }); return;
        }
        var d = r.d;
        if (d.completed) S.done = toDone(d.completed); else S.done[l.id] = true;
        renderSummary(); renderGrid();
        showResult('<div class="rzbig">✓ أحسنت</div><div class="rz">أكملت الدرس.</div><div class="rzbtns"><button type="button" class="rzbtn2" id="qzDone">العودة للدروس</button></div>', 'ok');
        bindDone();
        toast('تم إكمال الدرس', true);
      })
      .catch(function () { S.busy = false; btn.disabled = false; btn.textContent = 'تحقق من الإجابات'; toast('تعذّر الاتصال بالخادم', false); });
  }

  function submitExam(btn) {
    api('/api/academy/exam/submit', { method: 'POST', body: JSON.stringify({ answers: S.quiz.sel }) })
      .then(function (r) {
        S.busy = false; btn.disabled = false; btn.textContent = 'تسليم الاختبار';
        if (r.status === 401) { S.authed = false; showResult('<div class="rz">سجّل الدخول أولاً.</div><a class="rzbtn" href="login.html?next=academy.html">تسجيل الدخول</a>', 'err'); return; }
        if (!r.ok || !r.d || r.d.ok !== true) {
          showResult(failBox('تعذّر التحقق. حاول مرة أخرى.'), 'err'); bindRetry(openExam); return;
        }
        var d = r.d;
        S.exam.passed = !!d.passed; S.exam.attempts = Number(d.attempts) || S.exam.attempts; S.exam.bestScore = Number(d.bestScore) || S.exam.bestScore;
        if (d.required != null) S.exam.required = !!d.required;
        renderSummary();
        if (d.passed) {
          showResult('<div class="rzbig">🎉 نجحت</div><div class="rz">النتيجة <b>' + d.score + '/' + d.total + '</b> — اجتزت اختبار الأكاديمية.</div><div class="rzbtns"><button type="button" class="rzbtn2" id="qzDone">العودة للأكاديمية</button></div>', 'ok');
          bindDone();
          toast('تم اجتياز اختبار الأكاديمية', true);
        } else {
          showResult('<div class="rz">النتيجة <b>' + d.score + '/' + d.total + '</b> · النجاح يتطلب ' + d.passScore + ' إجابات صحيحة.</div><div class="rzbtns"><button type="button" class="rzbtn2" id="qzRetry">إعادة المحاولة</button></div>', 'err');
          bindRetry(openExam);
        }
      })
      .catch(function () { S.busy = false; btn.disabled = false; btn.textContent = 'تسليم الاختبار'; toast('تعذّر الاتصال بالخادم', false); });
  }

  function skipExam() {
    api('/api/academy/exam/skip', { method: 'POST', body: '{}' }).then(function (r) {
      if (r.ok && r.d && r.d.ok) { S.exam.skipped = true; }
    }).catch(function () {});
    closeQuiz();
    S.exam.skipped = true;
    renderSummary();
    toast('تم التخطي مؤقتاً — الاختبار يبقى مطلوباً', false);
  }

  function toDone(arr) { var o = {}; (arr || []).forEach(function (x) { o[x.id || x] = true; }); return o; }

  function applyProgress(d) {
    S.done = toDone(d.completed);
    if (d.exam) {
      var e = d.exam;
      S.exam.verified = !!e.verified; S.exam.required = !!e.required; S.exam.passed = !!e.passed;
      S.exam.attempts = Number(e.attempts) || 0; S.exam.bestScore = Number(e.bestScore) || 0;
      S.exam.skipped = !!e.skipped;
      if (Number(e.passScore) > 0) { EXAM.passScore = Number(e.passScore); S.exam.passScore = EXAM.passScore; }
      if (Number(e.total) > 0) { S.exam.total = Number(e.total); }
    }
    renderSummary(); renderGrid();
  }

  function loadProgress() {
    if (!tok()) S.authed = false;
    return api('/api/academy/progress').then(function (r) {
      if (r.status === 401) { S.authed = false; $('loginNote').style.display = ''; return; }
      if (!r.ok || !r.d || r.d.ok !== true) return;
      S.authed = true;
      applyProgress(r.d);
      var q = '';
      try { q = new URLSearchParams(location.search).get('exam') || ''; } catch (e) {}
      if ((q === '1' || q === 'true') && !S.exam.passed) { openExam(); }
    }).catch(function () {});
  }

  function init() {
    // ربط الأزرار أولاً: أي خطأ بالرسم ما يعطّلش الإغلاق والتحقق
    try {
      $('readerClose').addEventListener('click', closeReader);
      $('quizClose').addEventListener('click', closeQuiz);
      $('qzCheck').addEventListener('click', checkQuiz);
      $('qzSkip').addEventListener('click', skipExam);
      $('examBtn').addEventListener('click', function () { openExam(); });
      $('examNoteBtn').addEventListener('click', function () { openExam(); });
      document.addEventListener('keydown', function (e) { if (e.key === 'Escape') { if ($('quiz').classList.contains('open')) closeQuiz(); else closeReader(); } });
    } catch (e) {}
    try { renderChips(); renderGrid(); renderSummary(); } catch (e) {}
    try { loadProgress(); } catch (e) {}
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
  window.APEX_ACADEMY = { version: 'acad-5', lessons: LESSONS, exam: EXAM, state: S, reload: loadProgress };
})();
