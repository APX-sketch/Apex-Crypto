/* ============================================================
   توقّع — توقعات مباريات كرة القدم (ApexPredict)

   • طبقة كاملة فوق صفحة الأسواق: تُفتح من تبويب «توقع» بلا تنقّل ولا تغيير رابط.
   • القائمة: شرائح البطولات + شريط أيام + مباريات اليوم بأسعار ١X٢.
   • المباراة: لوحة أسعار، شارت للسعر، أسواق (النتيجة/الأهداف/النتيجة الدقيقة)،
     شراء نعم/لا، مراكزي، وآخر العمليات — كل العمليات على منصّتك.
   ============================================================ */
(function () {
  'use strict';
  var VERSION = 'prd-12';
  var API = '/api/predict';
  var POOL = '/api/predict-pool';
  var MAX_DAYS = 7;

  var state = {
    day: todayKey(), league: 'all', data: null, loading: false, err: '',
    m: null, market: 'money', pick: 'home', side: 'yes', amount: 5,
    me: null, tab: 'pos', busy: false, booted: false,
    tbl: null, tblOpen: false, rep: null, repBusy: false, range: '1d',
    alerts: (function () { try { return localStorage.getItem('pd_alerts') !== '0'; } catch (e) { return true; } })(),
    prev: {}, extra: {}, pending: {},
    /* توقعات المجمّع (Pool) فوق نفس البطاقات */
    pool: null, poolSig: '', poolBusy: false,
    pm: null, pPick: 'home', pAmt: 5, pBusy: false, pMode: false, pKey: '', pBal: null
  };

  var root, scrollEl, chipsEl, daysEl, listEl, sheetEl, bodyEl, meEl, repEl;
  var pushed = false, mounted = false;

  /* ------------------------------ أدوات ------------------------------ */
  function todayKey(d) {
    d = d || new Date();
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }
  function pad(n) { return String(n).padStart(2, '0'); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; });
  }
  function cents(p) { return Math.round(Number(p) * 100); }
  function money(n) {
    var v = Number(n) || 0;
    return v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  function hhmm(ts) {
    var d = new Date(ts);
    return pad(d.getHours()) + ':' + pad(d.getMinutes());
  }
  function dayLabel(key, i) {
    if (i === 0) return 'اليوم';
    if (i === 1) return 'غداً';
    var d = new Date(key + 'T12:00:00');
    try { return d.toLocaleDateString('ar-EG', { weekday: 'short' }); } catch (e) { return key.slice(5); }
  }
  function http(url, opts) {
    return fetch(url, Object.assign({ credentials: 'same-origin', headers: { 'Content-Type': 'application/json' } }, opts || {})).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (b) {
        if (!r.ok) { var e = new Error(b && b.error || 'http_' + r.status); e.code = r.status; e.body = b; throw e; }
        return b;
      });
    });
  }
  var toastEl, toastT;
  function toast(msg, kind) {
    if (!toastEl) { toastEl = document.createElement('div'); toastEl.className = 'pd-toast'; document.body.appendChild(toastEl); }
    toastEl.textContent = msg;
    toastEl.className = 'pd-toast on ' + (kind || '');
    clearTimeout(toastT);
    toastT = setTimeout(function () { toastEl.className = 'pd-toast ' + (kind || ''); }, 2600);
  }

  /* صور الفرق: ٣٦٥ سكورز ما عندها شعار لكل نادي صغير → 404.
     نحلّها بمذكّرة محلية: أول مرة بس يطلب، وبعدها نعرض الأحرف بلا أي طلب. */
  var noImgSet = {};
  (function () {
    try { (JSON.parse(localStorage.getItem('pd_noimg') || '[]') || []).forEach(function (k) { noImgSet[k] = 1; }); } catch (e) { }
  })();
  window.__pdNoImg = function (el) {
    var id = el.getAttribute('data-t') || '';
    if (id) {
      noImgSet[id] = 1;
      try {
        var keys = Object.keys(noImgSet);
        if (keys.length > 400) keys = keys.slice(-400);
        localStorage.setItem('pd_noimg', JSON.stringify(keys));
      } catch (e) { }
    }
    var sp = document.createElement('span');
    sp.className = 'pd-init';
    sp.textContent = el.getAttribute('data-s') || '?';
    if (el.parentNode) el.parentNode.replaceChild(sp, el);
  };
  function initials(t) {
    var code = String(t.short || '').replace(/[^A-Za-z0-9\u0600-\u06FF]/g, '');
    if (code.length >= 2 && code.length <= 4) return code.slice(0, 3).toUpperCase();
    var raw = String(t.name || '').replace(/[^A-Za-z\u0600-\u06FF\s]/g, ' ').trim();
    var w = raw.split(/\s+/).filter(Boolean);
    if (!w.length) return '?';
    return ((w[0] || '?')[0] + (w[1] ? w[1][0] : '') + (w[2] ? w[2][0] : '')).toUpperCase();
  }
  function logoHtml(t, cls) {
    var id = String((t && t.id) || '');
    var ini = initials(t || {});
    if (!t || !t.logo || noImgSet[id]) return '<span class="pd-init ' + (cls || '') + '">' + esc(ini) + '</span>';
    return '<img class="' + (cls || '') + '" src="' + esc(t.logo) + '" alt="" loading="lazy" decoding="async" data-t="' + esc(id) + '" data-s="' + esc(ini) + '" onerror="window.__pdNoImg&&window.__pdNoImg(this)">';
  }

  var ICON = {
    back: '<svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg>',
    refresh: '<svg viewBox="0 0 24 24"><path d="M20 12a8 8 0 1 1-2.3-5.6M20 4v5h-5"/></svg>',
    x: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>',
    bell: '<svg viewBox="0 0 24 24"><path d="M18 8a6 6 0 1 0-12 0c0 5-2 6-2 6h16s-2-1-2-6"/><path d="M10.3 20a2 2 0 0 0 3.4 0"/></svg>',
    chart: '<svg viewBox="0 0 24 24"><path d="M4 19V5M4 19h16"/><path d="M8 15l3-4 3 2 4-6"/></svg>',
    star: '<svg viewBox="0 0 24 24"><path d="M12 4.5l2.4 4.9 5.4.8-3.9 3.8.9 5.4-4.8-2.5-4.8 2.5.9-5.4L4.2 10.2l5.4-.8z"/></svg>',
    share: '<svg viewBox="0 0 24 24"><path d="M14 4h6v6"/><path d="M20 4l-8.5 8.5"/><path d="M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4"/></svg>'
  };

  /* ------------------------------ البناء ------------------------------ */
  function build() {
    root = document.createElement('div');
    root.id = 'pdRoot';
    root.setAttribute('dir', 'rtl');
    root.innerHTML =
      '<div class="pd-app">' +
        '<div class="pd-hd">' +
          '<button class="pd-ico" type="button" data-a="close" aria-label="إغلاق">' + ICON.x + '</button>' +
          '<div class="pd-ttl"><b>توقّع</b><span>توقعات مباريات كرة القدم · أسعار لحظية</span></div>' +
          '<button class="pd-ico pd-bell' + (state.alerts ? ' on' : '') + '" type="button" data-a="alerts" aria-label="تنبيهات الاحتمالات" title="تنبيهات تغيّر الاحتمالات">' + ICON.bell + '</button>' +
          '<button class="pd-ico" type="button" data-a="refresh" aria-label="تحديث">' + ICON.refresh + '</button>' +
        '</div>' +
        '<div class="pd-chips" role="tablist"></div>' +
        '<div class="pd-scroll" role="list">' +
          '<div class="pd-banner"><span class="pd-badge">جديد</span>' +
            '<b>توقّع نتيجة المباراة</b>' +
            '<p>اختر النتيجة (١ / تعادل / ٢) وحدّد مبلغك. المبالغ تتجمّع في مجمّع لكل نتيجة، وبعد نهاية المباراة يُوزّع المجمّع ناقص العمولة على أصحاب النتيجة الصحيحة بنسبة مبلغ كل واحد. إذا ما في ولا واحد اختار النتيجة الصحيحة، المجمّع كامل بيروح للمنصة. تُقفل التوقعات بعد ١٠ دقائق من بداية المباراة.</p>' +
          '</div>' +
          '<div class="pd-days"></div>' +
          '<div data-list></div>' +
        '</div>' +
        '<div class="pd-sh" data-sheet></div>' +
        '<div class="pd-rep" data-rep></div>' +
      '</div>';
    document.body.appendChild(root);
    poolCss();

    scrollEl = root.querySelector('.pd-scroll');
    chipsEl = root.querySelector('.pd-chips');
    daysEl = root.querySelector('.pd-days');
    listEl = root.querySelector('[data-list]');
    sheetEl = root.querySelector('[data-sheet]');
    repEl = root.querySelector('[data-rep]');
    ensureObserver();
    bodyEl = root.querySelector('.pd-app');

    root.addEventListener('click', function (e) {
      var b = e.target.closest('[data-a]');
      if (!b) return;
      var a = b.dataset.a;
      if (a === 'close') hide(false);
      else if (a === 'refresh') refresh();
      else if (a === 'day') { state.day = b.dataset.day; state.data = null; state.pool = null; state.poolSig = ''; renderDays(); load(); }
      else if (a === 'chip') { state.league = b.dataset.id; renderChips(); renderList(); }
      else if (a === 'match') openPool(b.dataset.id, 'home');
      else if (a === 'pool') openPool(b.dataset.id, b.dataset.p);
      else if (a === 'p-close') closePool();
      else if (a === 'p-pick') { if (state.pPick !== b.dataset.p) { state.pPick = b.dataset.p; state.pKey = ''; renderPoolSheet(); } }
      else if (a === 'p-amt') { state.pAmt = Number(b.dataset.v) || state.pAmt; state.pKey = ''; renderPoolSheet(); }
      else if (a === 'p-go') poolGo();
      else if (a === 'sheet-close') closeSheet();
      else if (a === 'fav') toggleFav();
      else if (a === 'share') shareMatch();
      else if (a === 'range') { state.range = b.dataset.r; renderSheet(); }
      else if (a === 'market') { state.market = b.dataset.m; state.pick = firstPick(); renderSheet(); }
      else if (a === 'pick') { state.pick = b.dataset.p; renderSheet(); }
      else if (a === 'side') { state.side = b.dataset.s; renderSheet(); }
      else if (a === 'amt') { state.amount = Number(b.dataset.v) || state.amount; renderSheet(); }
      else if (a === 'tab') { state.tab = b.dataset.t; renderMe(); }
      else if (a === 'alerts') toggleAlerts();
      else if (a === 'table') toggleTable();
      else if (a === 'report') openReport();
      else if (a === 'rep-close') closeReport();
      else if (a === 'rep-csv') downloadCsv();
      else if (a === 'rep-print') { try { window.print(); } catch (e) { } }
      else if (a === 'more') loadMore(b.dataset.id);
      else if (a === 'trade') trade();
      else if (a === 'sell') sell(b.dataset.id);
    });
    root.addEventListener('input', function (e) {
      if (e.target && e.target.dataset && e.target.dataset.amtInput != null) {
        var v = Number(String(e.target.value).replace(/[^0-9.]/g, '')) || 0;
        if (state.pMode) { state.pAmt = v; state.pKey = ''; updatePoolEstimate(); return; }
        state.amount = v;
        updateEstimate();
      }
    });
  }

  /* ------------------------------ القائمة ------------------------------ */
  function renderDays() {
    var out = '';
    for (var i = 0; i < MAX_DAYS; i++) {
      var d = new Date(); d.setDate(d.getDate() + i);
      var key = todayKey(d);
      out += '<button class="pd-day' + (key === state.day ? ' on' : '') + '" type="button" data-a="day" data-day="' + key + '">' +
        '<b>' + dayLabel(key, i) + '</b><span>' + pad(d.getDate()) + '/' + pad(d.getMonth() + 1) + '</span></button>';
    }
    daysEl.innerHTML = out;
  }

  function renderChips() {
    var leagues = (state.data && state.data.leagues) || [];
    if (!leagues.length && state.loading) {
      chipsEl.innerHTML = '<span class="pd-chip pd-sk-chip"></span><span class="pd-chip pd-sk-chip" style="width:96px"></span><span class="pd-chip pd-sk-chip" style="width:74px"></span>';
      return;
    }
    var out = '<button class="pd-chip' + (state.league === 'all' ? ' on' : '') + '" type="button" data-a="chip" data-id="all">كل المباريات</button>';
    leagues.forEach(function (l) {
      out += '<button class="pd-chip' + (state.league === l.id ? ' on' : '') + '" type="button" data-a="chip" data-id="' + esc(l.id) + '">' + esc(l.name) + '</button>';
    });
    chipsEl.innerHTML = out;
  }

  function allMatches() {
    var out = [], seen = {};
    var ls = (state.data && state.data.leagues) || [];
    ls.forEach(function (l) {
      (l.matches || []).forEach(function (m) { if (!seen[m.id]) { seen[m.id] = 1; out.push(m); } });
      (state.extra[l.id] || []).forEach(function (m) { if (!seen[m.id]) { seen[m.id] = 1; out.push(m); } });
    });
    return out;
  }
  function visibleMatches() {
    var ms = allMatches();
    if (state.league === 'all') return ms;
    return ms.filter(function (m) { return m.leagueId === state.league; });
  }

  function pctText(p) { return Math.round(p * 100) + '%'; }
  function phaseAr(raw, minuteNum) {
    var t = String(raw || '').toLowerCase();
    if (t.indexOf('half time') >= 0 || t.indexOf('halftime') >= 0) return 'بين الشوطين';
    if (t.indexOf('1st') >= 0 || t.indexOf('first') >= 0) return 'الشوط الأول';
    if (t.indexOf('2nd') >= 0 || t.indexOf('second') >= 0) return 'الشوط الثاني';
    if (t.indexOf('extra') >= 0) return 'وقت إضافي';
    if (t.indexOf('penalt') >= 0) return 'ركلات الترجيح';
    if (t.indexOf('postpon') >= 0) return 'مؤجلة';
    return Number.isFinite(minuteNum) && minuteNum > 45 ? 'الشوط الثاني' : 'الشوط الأول';
  }
  function minuteText(m) {
    if (m.status !== 'live') return '';
    var s = String(m.minute || '').replace("'", '').trim();
    if (!s && Number.isFinite(m.minuteNum)) s = String(m.minuteNum);
    return s ? s + "'" : 'مباشر';
  }
  function volText(v) {
    var n = Number(v) || 0;
    if (n >= 1e6) return '$' + (n / 1e6).toFixed(2) + 'M';
    if (n >= 1e3) return '$' + (n / 1e3).toFixed(2) + 'K';
    return '$' + n.toFixed(n >= 100 ? 0 : 2);
  }

  /* اسم لاتيني: نخليه LTR حتى تنقطع نهاية الكلمة لا أولها */
  function nmHtml(n) {
    var latin = /[\u0600-\u06FF]/.test(String(n || '')) ? '' : ' dir="ltr"';
    return '<b' + latin + '>' + esc(n) + '</b>';
  }

  /* نتيجة المباراة: رقم كل فريق جنب فريقه (صاحب الأرض يمين) — span منفصل لكل رقم
     حتى ما يعكس الـ bidi ترتيب الأرقام متل ما كان يصير بالنص الواحد "2 - 0". */
  /* شبكة أمان للوضع الفاتح: نفس قواعد البطاقة موجودة بـ predict.css،
     بس إذا المتصفّح لسا ماسك نسخة قديمة من الـCSS هدول بيضمنوا البطاقات تفتح فاتحة. */
  (function pdThemeGuard() {
    try {
      if (document.getElementById('pdThemeGuard')) return;
      var st = document.createElement('style'); st.id = 'pdThemeGuard';
      st.textContent =
        'html[data-theme=light] .pd-c{background:linear-gradient(180deg,#fff,#fbfcfe);border-color:rgba(13,20,33,.10);box-shadow:0 3px 14px -10px rgba(13,20,33,.28)}' +
        'html[data-theme=light] .pd-c-tm b,html[data-theme=light] .pd-c-sc b,html[data-theme=light] .pd-c-sc b.sc i{color:#0d1421}' +
        'html[data-theme=light] .pd-c-vol{color:#5d6a7d}html[data-theme=light] .pd-c-vol svg{stroke:#8b95a5}' +
        'html[data-theme=light] .pd-c-outs .o b{color:#5d6a7d}html[data-theme=light] .pd-c-outs .o span{color:#16233a}' +
        'html[data-theme=light] .pd-c-outs .o.md{background:rgba(13,20,33,.04);border-color:rgba(13,20,33,.06)}' +
        'html[data-theme=light] .pd-c-outs .o.hi{background:rgba(14,203,129,.10);border-color:rgba(14,203,129,.28)}' +
        'html[data-theme=light] .pd-c-outs .o.hi span{color:#0a9c64}' +
        'html[data-theme=light] .pd-c-outs .o.lo{background:rgba(246,70,93,.09);border-color:rgba(246,70,93,.26)}' +
        'html[data-theme=light] .pd-c-outs .o.lo span{color:#d8324a}' +
        'html[data-theme=light] .pd-c-live{background:linear-gradient(90deg,rgba(14,203,129,.14),rgba(14,203,129,.02));border-bottom-color:rgba(14,203,129,.20)}' +
        'html[data-theme=light] .pd-c-live b{color:#0a9c64}html[data-theme=light] .pd-c-live i{color:#0d8a5c}' +
        'html[data-theme=light] .pd-banner{background:radial-gradient(120% 140% at 100% 0%,rgba(224,166,21,.20),transparent 62%),linear-gradient(135deg,#fff,#f5f7fb);border-color:rgba(224,166,21,.38)}' +
        'html[data-theme=light] .pd-banner b{color:#0d1421}html[data-theme=light] .pd-banner p{color:#4a5666}' +
        'html[data-theme=light] .pd-sk{background:linear-gradient(180deg,#fff,#fafbfd);border-color:rgba(13,20,33,.10)}' +
        'html[data-theme=light] .pd-sk .a,html[data-theme=light] .pd-sk .b i{background:#e8edf5}html[data-theme=light] .pd-sk .c u{background:#eef2f8}' +
        'html[data-theme=light] .pd-tbl-t th,html[data-theme=light] .pd-rt th{background:#f1f4f9;color:#5d6a7d}' +
        'html[data-theme=light] .pd-vs .mid b,html[data-theme=light] .pd-vs .mid b.sc i,html[data-theme=light] .pd-vs .t b{color:#0d1421}';
      (document.head || document.documentElement).appendChild(st);
    } catch (e) { }
  })();

  function scoreHtml(a, b) {
    if (a == null || b == null || a === '' || b === '') return '';
    return '<b class="sc"><i dir="ltr">' + esc(String(a)) + '</i><u>:</u><i dir="ltr">' + esc(String(b)) + '</i></b>';
  }

  function rowHtml(m) {
    var sc = m.score;
    var live = m.status === 'live';
    var ft = m.status === 'ft';
    var ph = [m.probs.home, m.probs.draw, m.probs.away];
    var max = Math.max(ph[0], ph[1], ph[2]);
    var cls = function (p) { return p === max ? 'hi' : (p === Math.min(ph[0], ph[1], ph[2]) ? 'lo' : 'md'); };
    var dlabel = state.day === todayKey() ? 'اليوم' : state.day === todayKey(new Date(Date.now() + 864e5)) ? 'غداً' : state.day.slice(5).split('-').reverse().join('/');
    var center = sc ? scoreHtml(sc[0], sc[1]) : '<b>' + hhmm(m.kickoff) + '</b>';
    var sub = live ? (minuteText(m) || 'مباشر') : ft ? 'انتهت' : dlabel;

    return '<article class="pd-c' + (live ? ' live' : '') + '" role="button" tabindex="0" data-a="match" data-id="' + esc(m.id) + '">' +
      (live ? '<div class="pd-c-live"><span class="dot"></span><b>مباشر الآن</b><i>' + esc(phaseAr(m.phase, m.minuteNum)) + (minuteText(m) ? ' · ' + esc(minuteText(m)) : '') + '</i></div>' : '') +
      '<div class="pd-c-top">' +
        '<span class="pd-c-lge">' + esc(m.league) + '</span>' +
        '<span class="pd-c-vol"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 19V5M4 19h16"/><path d="M8 15l3-4 3 2 4-6"/></svg>' + esc(volText(m.vol)) + '</span>' +
      '</div>' +
      '<div class="pd-c-mid">' +
        '<div class="pd-c-tm">' + nmHtml(m.home.name) + logoHtml(m.home) + '</div>' +
        '<div class="pd-c-sc">' + center + '<span class="' + (live ? 'live' : '') + '">' + esc(sub) + '</span></div>' +
        '<div class="pd-c-tm">' + logoHtml(m.away) + nmHtml(m.away.name) + '</div>' +
      '</div>' +
      '<div class="pd-c-outs">' +
        (poolOf(m.id) ? poolBtns(m, poolOf(m.id)) :
          '<div class="o ' + cls(ph[0]) + '"><b>' + esc(m.home.short || 'الأول') + '</b><span>' + pctText(ph[0]) + '</span></div>' +
          '<div class="o ' + cls(ph[1]) + '"><b>تعادل</b><span>' + pctText(ph[1]) + '</span></div>' +
          '<div class="o ' + cls(ph[2]) + '"><b>' + esc(m.away.short || 'الثاني') + '</b><span>' + pctText(ph[2]) + '</span></div>') +
      '</div>' +
      (poolOf(m.id) ? poolFoot(m, poolOf(m.id)) : '') +
    '</article>';
  }

  var io = null;
  function ensureObserver() {
    if (io || !('IntersectionObserver' in window)) return;
    io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        if (en.isIntersecting) { io.unobserve(en.target); loadMore(en.target.getAttribute('data-sent')); }
      });
    }, { root: scrollEl, rootMargin: '160px 0px' });
  }
  function loadMore(id) {
    if (!id || state.pending[id] || !state.data) return;
    var lg = null;
    (state.data.leagues || []).forEach(function (l) { if (l.id === id) lg = l; });
    if (!lg) return;
    var shown = (lg.matches || []).length + ((state.extra[id] || []).length);
    if (shown >= (lg.count || 0)) return;
    state.pending[id] = 1;
    http(API + '/league?day=' + encodeURIComponent(state.day) + '&id=' + encodeURIComponent(id) + '&offset=' + shown + '&limit=3')
      .then(function (b) {
        state.pending[id] = 0;
        state.extra[id] = (state.extra[id] || []).concat(b.matches || []);
        if (b.count) lg.count = b.count;
        renderList();
      }).catch(function () { state.pending[id] = 0; });
  }

  /* هيكل عظمي بنفس شكل صفوف المباريات: بيمسك المكان بلا نص ولا قفزة في التصميم */
  function skeletonRow() {
    return '<div class="pd-match pd-sk-row">' +
      '<div class="pd-tm">' +
        '<div class="pd-sk-line"><i class="pd-sk-c"></i><i class="pd-sk-b" style="width:44%"></i><i class="pd-sk-p"></i></div>' +
        '<div class="pd-sk-line"><i class="pd-sk-c"></i><i class="pd-sk-b" style="width:58%"></i><i class="pd-sk-p"></i></div>' +
      '</div>' +
      '<div class="pd-side"><i class="pd-sk-t"></i><div class="pd-sk-odds"><i></i><i></i><i></i></div></div>' +
    '</div>';
  }
  function skeletonList() {
    var sec = '<div class="pd-sec"><div class="pd-lg pd-sk-lg">' +
      '<i class="pd-sk-c" style="width:16px;height:16px"></i>' +
      '<i class="pd-sk-b" style="width:96px;height:9px"></i>' +
      '<i class="pd-sk-grow"></i>' +
      '<i class="pd-sk-b" style="width:12px;height:9px"></i>' +
    '</div></div>';
    return (sec + '<div class="pd-sec">' + skeletonRow() + skeletonRow() + skeletonRow() + '</div>') +
      (sec + '<div class="pd-sec" style="opacity:.72">' + skeletonRow() + skeletonRow() + '</div>');
  }


  function renderList() {
    if (state.loading && !state.data) {
      listEl.innerHTML = skeletonList();
      return;
    }
    if (state.err) {
      listEl.innerHTML = '<div class="pd-empty"><div class="e">⚠️</div>' + esc(state.err) +
        '<div style="margin-top:12px"><button class="pd-more" type="button" data-a="refresh">إعادة المحاولة</button></div></div>';
      return;
    }
    var leagues = (state.data && state.data.leagues) || [];
    var out = '', n = 0;
    leagues.forEach(function (l) {
      if (state.league !== 'all' && l.id !== state.league) return;
      var list = (l.matches || []).concat(state.extra[l.id] || []);
      if (!list.length) return;
      n += list.length;
      out += '<div class="pd-sec">' + list.map(rowHtml).join('') + '</div>';
      if (list.length < (l.count || 0)) {
        out += '<button class="pd-more-l" type="button" data-a="more" data-id="' + esc(l.id) + '">' +
          (state.pending[l.id] ? 'جارٍ التحميل…' : 'باقي ' + ((l.count || 0) - list.length) + ' مباريات') + '</button>' +
          '<div class="pd-sent" data-sent="' + esc(l.id) + '"></div>';
      }
    });
    if (!n) {
      listEl.innerHTML = '<div class="pd-empty"><div class="e">⚽</div>لا مباريات في هذا اليوم ضمن البطولات المغطّاة.<br>جرّب يوماً آخر أو «كل المباريات».</div>';
      return;
    }
    listEl.innerHTML = out;
    if (io) {
      listEl.querySelectorAll('[data-sent]').forEach(function (el) { io.observe(el); });
    }
  }

  function refresh() {
    state.data = null; state.err = '';
    renderList(); load(); loadMe(); loadPool();
  }

  function load() {
    state.loading = true; state.err = '';
    state.extra = {}; state.pending = {};
    if (!state.data) { renderChips(); renderList(); }
    http(API + '/matches?day=' + encodeURIComponent(state.day))
      .then(function (b) {
        state.data = b; state.loading = false;
        seedPrev(b.matches);
        renderChips(); renderList();
        loadPool();
      })
      .catch(function (e) {
        state.loading = false;
        state.err = e.code === 503 ? 'تعذّر جلب مباريات اليوم — تحقّق من الاتصال وأعد المحاولة.' : 'تعذّر تحميل البيانات.';
        renderList();
      });
  }

  function loadMe() {
    http(API + '/me').then(function (b) { state.me = b; if (state.m) renderMe(); state.me && (state.me.err = false); })
      .catch(function (e) {
        state.me = { guest: e.code === 401, balance: 0, positions: [], trades: [] };
        if (state.m) renderMe();
      });
  }

  /* ------------------------------ الورقة ------------------------------ */
  function pickList(m) {
    if (state.market === 'money') {
      return [
        { pick: 'home', label: m.home.name, p: m.probs.home },
        { pick: 'draw', label: 'تعادل', p: m.probs.draw },
        { pick: 'away', label: m.away.name, p: m.probs.away }
      ];
    }
    if (state.market === 'totals') {
      var arr = [];
      m.totals.forEach(function (t) {
        arr.push({ pick: 'over:' + t.line, label: 'أكثر من ' + t.line + ' هدف', p: t.p });
        arr.push({ pick: 'under:' + t.line, label: 'أقل من ' + t.line + ' هدف', p: 1 - t.p });
      });
      return arr;
    }
    return m.scores.map(function (s) { return { pick: 'score:' + s.s, label: 'النتيجة ' + s.s, p: s.p }; });
  }
  function firstPick() {
    if (!state.m) return 'home';
    var l = pickList(state.m);
    return l.length ? l[0].pick : 'home';
  }
  function currentPick() {
    if (!state.m) return null;
    var l = pickList(state.m);
    for (var i = 0; i < l.length; i++) if (l[i].pick === state.pick) return l[i];
    return l[0] || null;
  }

  function openMatch(id) {
    var m = null;
    visibleMatches().forEach(function (x) { if (x.id === id) m = x; });
    if (!m) allMatches().forEach(function (x) { if (x.id === id) m = x; });
    if (!m) return;
    state.m = m; state.pMode = false; state.pm = null; state.market = 'money'; state.pick = 'home'; state.side = 'yes'; state.tblOpen = false; state.tbl = null;
    sheetEl.innerHTML = '<div class="pd-empty" style="padding-top:60px"><div class="e">⏳</div>جارٍ فتح السوق…</div>';
    sheetEl.classList.add('on');
    http(API + '/match/' + encodeURIComponent(id)).then(function (b) {
      state.m = b.match; state.board = b.board; state.history = b.history || [];
      renderSheet();
      startLive(id);
    }).catch(function () { renderSheet(); });
  }

  /* الشارت بيكبر وهو مفتوح: طلب واحد كل دقيقة للمباراة اللي قدامك بس،
     وبيوقف كلياً لمّا تسكّر الشيت أو تطلع من الصفحة. */
  var liveT = null;
  function stopLive() { if (liveT) { clearInterval(liveT); liveT = null; } }
  function startLive(id) {
    stopLive();
    liveT = setInterval(function () {
      if (document.hidden || !state.m || state.m.id !== id || !sheetEl.classList.contains('on')) return;
      http(API + '/match/' + encodeURIComponent(id)).then(function (b) {
        if (!state.m || state.m.id !== id || !b || !b.match) return;
        state.m = b.match; state.board = b.board; state.history = b.history || state.history;
        var box = sheetEl.querySelector('.pd-chart');
        if (box) box.outerHTML = oddsChart(state.m);
        var w = sheetEl.querySelector('.pd-3way');
        if (w && b.match.probs) {
          w.innerHTML =
            '<div class="w"><b style="color:#0ecb81">' + pctText(b.match.probs.home) + '</b><span>فوز ' + esc(b.match.home.short || 'الأول') + '</span></div>' +
            '<div class="w"><b>' + pctText(b.match.probs.draw) + '</b><span>تعادل</span></div>' +
            '<div class="w"><b style="color:#f6465d">' + pctText(b.match.probs.away) + '</b><span>فوز ' + esc(b.match.away.short || 'الثاني') + '</span></div>';
        }
      }).catch(function () { });
    }, 60000);
  }
  function closeSheet() { stopLive(); sheetEl.classList.remove('on'); state.m = null; state.pm = null; state.pMode = false; sheetEl.innerHTML = ''; }

  /* -------------------- شارت النسب ١X٢ (٣ خطوط) --------------------
     نفس فكرة المرجع: خط لكل نتيجة (فريق أول/تعادل/فريق ثاني)، محور نسب،
     محور وقت، ومدى زمني تختاره. البيانات نقاط حقيقية مخزّنة على السيرفر
     (history) — ما في ولا نقطة مُختلقة. */
  var RANGES = [
    ['1h', 'ساعة', 36e5],
    ['6h', '٦ ساعات', 216e5],
    ['1d', 'يوم', 864e5],
    ['7d', '٧ أيام', 6048e5],
    ['30d', 'شهر', 2592e6],
    ['all', 'الكل', 0]
  ];
  function clockOf(t) { var d = new Date(t); return pad(d.getHours()) + ':' + pad(d.getMinutes()); }
  function dayOf(t) { var d = new Date(t); return pad(d.getDate()) + '/' + pad(d.getMonth() + 1); }
  function codeOf(t) { return (t && (t.short || t.code)) || (t && t.name ? String(t.name).slice(0, 3).toUpperCase() : '—'); }

  function chartSeries(live) {
    var hist = (state.history || []).slice().sort(function (a, b) { return a.t - b.t; });
    var rng = RANGES.filter(function (r) { return r[0] === state.range; })[0] || RANGES[0];
    var cut = rng[2] ? Date.now() - rng[2] : 0;
    var pts = hist.filter(function (h) { return h.t >= cut; });
    var limited = false;
    if (pts.length < 2 && hist.length > 1) { pts = hist.slice(-80); limited = true; }
    /* آخر نقطة = سعر السوق الحالي (نفس رقم اللوحة فوق) حتى ما يختلف الرقمان */
    if (pts.length && live && live.home != null) {
      var tail = pts[pts.length - 1];
      if (Date.now() - tail.t > 45000 || Math.abs(Number(tail.home) - Number(live.home)) > 0.01) {
        pts = pts.concat([{ t: Date.now(), home: live.home, draw: live.draw, away: live.away }]);
      }
    }
    if (pts.length > 100) {
      var keep = [], stepN = (pts.length - 1) / 99, i;
      for (i = 0; i < 100; i++) keep.push(pts[Math.round(i * stepN)]);
      pts = keep;
    }
    return { pts: pts, limited: limited };
  }

  function oddsChart(m) {
    var S = chartSeries(m.probs), pts = S.pts;
    var host = sheetEl ? sheetEl.clientWidth : 390;
    var W = Math.max(250, Math.round((host || 390) - 30));
    var H = 130, L = 40, T = 12, B = H - 22, R = W - 48;

    var series = [
      { k: 'home', c: '#0ecb81', t: codeOf(m.home) },
      { k: 'draw', c: '#9aa4b2', t: 'تعادل' },
      { k: 'away', c: '#f6465d', t: codeOf(m.away) }
    ];
    var now = pts.length ? pts[pts.length - 1] : null;
    var t0 = pts.length ? pts[0].t : Date.now(), t1 = pts.length ? pts[pts.length - 1].t : Date.now();
    var span = Math.max(1, t1 - t0);

    var legend = series.map(function (s) {
      var v = now ? Number(now[s.k]) : Number((m.probs || {})[s.k] || 0);
      return '<span class="lg"><i style="background:' + s.c + '"></i>' + esc(s.t) +
        '<b style="color:' + s.c + '">' + pctText(v) + '</b></span>';
    }).join('');

    var grid = '', gv, gy;
    for (gv = 0; gv <= 4; gv++) {
      gy = B - (gv / 4) * (B - T);
      grid += '<line x1="' + L + '" y1="' + gy.toFixed(1) + '" x2="' + R + '" y2="' + gy.toFixed(1) +
        '" style="stroke:var(--pd-grid);stroke-width:1;stroke-dasharray:' + (gv === 0 ? '0' : '3 4') + '"/>' +
        '<rect x="' + (L - 32) + '" y="' + (gy - 7).toFixed(1) + '" width="30" height="13" rx="3" style="fill:var(--pd-knock)"/>' +
        '<text x="' + (L - 7) + '" y="' + (gy + 3).toFixed(1) + '" text-anchor="end" ' +
        'style="font:700 8.5px system-ui;fill:var(--pd-axis)">' + (gv * 25) + '%</text>';
    }

    var paths = '', dots = '', chips = [], yOf = function (v) {
      v = Math.max(0, Math.min(1, Number(v) || 0));
      return B - v * (B - T);
    };
    series.forEach(function (s, si) {
      if (!pts.length) return;
      var d = '', lastY = 0, prevX = L;
      pts.forEach(function (p, i) {
        var x = L + (pts.length === 1 ? (R - L) : ((p.t - t0) / span) * (R - L));
        var y = yOf(p[s.k]);
        lastY = y;
        if (!i) d += 'M' + x.toFixed(1) + ',' + y.toFixed(1) + ' ';
        else d += 'L' + prevX.toFixed(1) + ',' + y.toFixed(1) + ' L' + x.toFixed(1) + ',' + y.toFixed(1) + ' ';
        prevX = x;
      });
      if (pts.length === 1) d += 'L' + R + ',' + lastY.toFixed(1);
      paths += '<path d="' + d + '" fill="none" stroke="' + s.c + '" stroke-width="1.9" stroke-linejoin="round" stroke-linecap="round" opacity=".95"/>';
      dots += '<circle cx="' + R + '" cy="' + lastY.toFixed(1) + '" r="2.8" fill="' + s.c + '" stroke-width="1.5" style="stroke:var(--pd-knock)"/>';
      chips.push({ y: lastY, ry: lastY, s: s });
    });
    /* توزيع لصقات الأسماء على الطرف الأيمن حتى ما تتراكم فوق بعض */
    chips.sort(function (a, b) { return a.y - b.y; });
    for (var ci = 1; ci < chips.length; ci++) {
      if (chips[ci].y - chips[ci - 1].y < 19) chips[ci].y = chips[ci - 1].y + 19;
    }
    var over = chips.length ? chips[chips.length - 1].y - (B - 7) : 0;
    if (over > 0) chips.forEach(function (c) { c.y -= over; });
    var chipSvg = chips.map(function (c) {
      var cw = c.s.k === 'draw' ? 44 : 40;
      var lead = '<path d="M' + R + ',' + c.ry.toFixed(1) + ' L' + (R + 4) + ',' + c.y.toFixed(1) + '" fill="none" stroke="' + c.s.c + '" stroke-opacity=".45" stroke-width="1"/>';
      return lead + '<rect x="' + (R + 4) + '" y="' + (c.y - 7.5).toFixed(1) + '" width="' + cw + '" height="15" rx="7.5" stroke="' + c.s.c + '" stroke-opacity=".55" style="fill:var(--pd-chipbg)"/>' +
        '<text x="' + (R + 4 + cw / 2) + '" y="' + (c.y + 3.2).toFixed(1) + '" text-anchor="middle" style="font:800 8px system-ui;fill:' + c.s.c + '">' + esc(c.s.t.slice(0, 5)) + '</text>';
    }).join('');

    var xl = '';
    if (pts.length) {
      var marks = [0, 0.5, 1], fmtT = span > 36e5 * 20 ? dayOf : clockOf;
      xl = marks.map(function (f, i) {
        var x = L + f * (R - L), anchor = i === 0 ? 'start' : i === 1 ? 'middle' : 'end';
        return '<text x="' + x.toFixed(1) + '" y="' + (H - 7) + '" text-anchor="' + anchor + '" style="font:700 8.5px system-ui;fill:#6b7686">' +
          fmtT(t0 + f * span) + '</text>';
      }).join('');
    }

    var rng = RANGES.map(function (r) {
      return '<button type="button" class="pd-rng' + (state.range === r[0] ? ' on' : '') + '" data-a="range" data-r="' + r[0] + '">' + r[1] + '</button>';
    }).join('');

    var capR = !pts.length ? 'بينرسم مع أول تحديثين للسوق'
      : (pts.length === 1 ? 'نقطة وحدة · بينرسم مع التالي'
        : pts.length + ' نقطة · ' + (S.limited ? 'أقرب نقاط متاحة' : 'منذ ' + clockOf(t0)));

    return '<div class="pd-chart pd-och">' +
      '<div class="pd-och-lg">' + legend + '</div>' +
      '<svg class="pd-och-svg" viewBox="0 0 ' + W + ' ' + H + '" dir="ltr" role="img" aria-label="شارت النسب">' +
        '<g>' + grid + paths + dots + chipSvg + xl + '</g>' +
      '</svg>' +
      '<div class="pd-och-rng">' + rng + '</div>' +
      '<div class="cap" title="محسوب من جدول الدوري + صافي طلب اللاعبين"><span>سعر السوق</span><span>' + esc(capR) + '</span></div>' +
    '</div>';
  }

  function isLatin(v) { return !/[\u0600-\u06FF]/.test(String(v || '')); }

  /* المفضلة: محلية على الجهاز — ما تكلّف ولا طلب للسيرفر */
  var favSet = {};
  try { (JSON.parse(localStorage.getItem('pd_favs') || '[]') || []).forEach(function (k) { favSet[k] = 1; }); } catch (e) { }
  function isFav(id) { return !!favSet[id]; }
  function toggleFav() {
    var m = state.m; if (!m) return;
    if (favSet[m.id]) { delete favSet[m.id]; toast('انشالت من المفضلة'); }
    else { favSet[m.id] = 1; toast('انضافت للمفضلة ⭐', 'ok'); }
    try { localStorage.setItem('pd_favs', JSON.stringify(Object.keys(favSet).slice(-200))); } catch (e) { }
    var btn = sheetEl.querySelector('[data-a="fav"]');
    if (btn) btn.classList.toggle('on', isFav(m.id));
  }
  function shareMatch() {
    var m = state.m; if (!m) return;
    var url = location.origin + location.pathname + '#pd=' + encodeURIComponent(m.id);
    var title = codeOf(m.home) + ' vs ' + codeOf(m.away) + ' — توقّع';
    var text = m.home.name + ' × ' + m.away.name + ' · ' + m.league;
    if (navigator.share) {
      navigator.share({ title: title, text: text, url: url }).catch(function () { });
      return;
    }
    var done = function () { toast('تم نسخ رابط المباراة', 'ok'); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(url).then(done, done);
    else { try { var t = document.createElement('textarea'); t.value = url; document.body.appendChild(t); t.select(); document.execCommand('copy'); t.remove(); done(); } catch (e) { toast('انسخ الرابط من شريط العنوان'); } }
  }

  function renderSheet() {
    var m = state.m;
    if (!m) return;
    var cur = currentPick() || { pick: 'home', label: '—', p: 0 };
    var yesC = askCents(cur.p);
    var noC = askCents(1 - cur.p);
    var price = state.side === 'yes' ? yesC / 100 : noC / 100;
    var shares = state.amount > 0 ? state.amount / Math.max(0.01, price) : 0;
    var dlabel = state.day === todayKey() ? 'اليوم' : state.day === todayKey(new Date(Date.now() + 864e5)) ? 'غداً' : state.day.slice(5).split('-').reverse().join('/');
    var status = m.status === 'live' ? (m.minute || 'مباشر') : m.status === 'ft' ? 'انتهت' : hhmm(m.kickoff) + ' · ' + dlabel;

    var markets = [['money', 'النتيجة النهائية'], ['totals', 'الأهداف'], ['score', 'النتيجة الدقيقة']];
    var opts = pickList(m).map(function (o) {
      return '<button class="pd-opt' + (o.pick === state.pick ? ' on' : '') + '" type="button" data-a="pick" data-p="' + esc(o.pick) + '">' +
        '<span class="n">' + esc(o.label) + '</span><span class="p">' + cents(o.p) + '¢</span></button>';
    }).join('');

    sheetEl.innerHTML =
      '<div class="pd-sh-h">' +
        '<button class="pd-ico" type="button" data-a="sheet-close" aria-label="رجوع">' + ICON.back + '</button>' +
        '<div class="pd-sh-ttl"><b' + (isLatin(codeOf(m.home) + codeOf(m.away)) ? ' dir="ltr"' : '') + '>' +
          esc(codeOf(m.home)) + ' <i>vs</i> ' + esc(codeOf(m.away)) + '</b>' +
          '<span>' + esc(m.league) + '</span></div>' +
        '<button class="pd-ico pd-fav' + (isFav(m.id) ? ' on' : '') + '" type="button" data-a="fav" aria-label="أضف للمفضلة">' + ICON.star + '</button>' +
        '<button class="pd-ico" type="button" data-a="share" aria-label="مشاركة المباراة">' + ICON.share + '</button>' +
      '</div>' +
      '<div class="pd-board">' +
        '<div class="pd-vs">' +
          '<div class="t">' + logoHtml(m.home, 'lg') + '<b>' + esc(m.home.name) + '</b></div>' +
          '<div class="mid">' + (m.score ? scoreHtml(m.score[0], m.score[1]) : '<b>VS</b>') +
            '<span class="' + (m.status === 'live' ? 'live' : '') + '">' + esc(status) + '</span></div>' +
          '<div class="t">' + logoHtml(m.away, 'lg') + '<b>' + esc(m.away.name) + '</b></div>' +
        '</div>' +
        '<div class="pd-3way">' +
          '<div class="w"><b style="color:#0ecb81">' + pctText(m.probs.home) + '</b><span>فوز ' + esc(m.home.short || 'الأول') + '</span></div>' +
          '<div class="w"><b>' + pctText(m.probs.draw) + '</b><span>تعادل</span></div>' +
          '<div class="w"><b style="color:#f6465d">' + pctText(m.probs.away) + '</b><span>فوز ' + esc(m.away.short || 'الثاني') + '</span></div>' +
        '</div>' +
      '</div>' +
      '<button class="pd-tbl-h' + (state.tblOpen ? ' on' : '') + '" type="button" data-a="table">' +
        '<span>ترتيب ' + esc(m.league) + '</span><i>' + (state.tblOpen ? '▲' : '▼') + '</i></button>' +
      (state.tblOpen ? '<div class="pd-tbl" data-tbl>' + tableHtml() + '</div>' : '') +
      '<div class="pd-mtabs">' + markets.map(function (x) {
        return '<button class="pd-mtab' + (state.market === x[0] ? ' on' : '') + '" type="button" data-a="market" data-m="' + x[0] + '">' + x[1] + '</button>';
      }).join('') + '</div>' +
      '<div class="pd-sh-body">' +
        oddsChart(m) +
        opts +
        '<div class="pd-lbl">اختر الاتجاه</div>' +
        '<div class="pd-buy">' +
          '<button class="y' + (state.side === 'yes' ? ' on' : '') + '" type="button" data-a="side" data-s="yes"><b>' + yesC + '¢</b><span>نعم' + (state.side === 'yes' ? ' · مختار' : '') + '</span></button>' +
          '<button class="n' + (state.side === 'no' ? ' on' : '') + '" type="button" data-a="side" data-s="no"><b>' + noC + '¢</b><span>لا' + (state.side === 'no' ? ' · مختار' : '') + '</span></button>' +
        '</div>' +
        '<div class="pd-amt"><span>المبلغ</span><input type="text" inputmode="decimal" value="' + (state.amount || '') + '" data-amt-input placeholder="0.00"><span>USDT</span></div>' +
        '<div class="pd-presets">' + [1, 5, 20, 100].map(function (v) {
          return '<button type="button" class="' + (state.amount === v ? 'on' : '') + '" data-a="amt" data-v="' + v + '">' + v + '</button>';
        }).join('') + '</div>' +
        '<button class="pd-cta' + (state.side === 'no' ? ' no' : '') + '" type="button" data-a="trade"' + (state.busy ? ' disabled' : '') + '>' +
          (state.side === 'yes' ? 'شراء نعم بسعر ' + yesC + '¢' : 'شراء لا بسعر ' + noC + '¢') + '</button>' +
        '<div class="pd-est"><span>الأسهم التقديرية</span><b data-est-shares>' + (shares ? shares.toFixed(2) : '—') + '</b></div>' +
        '<div class="pd-est"><span>الربح الصافي عند الفوز</span><b data-est-payout>' + (shares ? '$' + money(Math.max(0, shares - state.amount)) : '—') + '</b></div>' +
        '<div class="pd-hint">السعر يمثّل احتمال النتيجة، والسهم يدفع ١.٠٠ دولار إذا تحقّقت. الأسهم تُنفَّذ على منصّة Apex ويُخصم المبلغ من رصيد USDT.</div>' +
        '<div data-me></div>' +
      '</div>';
    meEl = sheetEl.querySelector('[data-me]');
    renderMe();
  }

  function askCents(p) {
    var v = Math.max(0.01, Math.min(0.985, Number(p) || 0.01));
    return Math.max(2, Math.min(98, Math.round((v * 1.025 + 0.004) * 100)));
  }

  function updateEstimate() {
    var cur = currentPick(); if (!cur) return;
    var price = (state.side === 'yes' ? askCents(cur.p) : askCents(1 - cur.p)) / 100;
    var shares = price > 0 ? state.amount / price : 0;
    var s = sheetEl.querySelector('[data-est-shares]');
    var p = sheetEl.querySelector('[data-est-payout]');
    if (s) s.textContent = shares ? shares.toFixed(2) : '—';
    if (p) p.textContent = shares ? '$' + money(Math.max(0, shares - state.amount)) : '—';
  }

  function renderMe() {
    if (!meEl) return;
    var me = state.me;
    var pos = (me && me.positions) || [];
    var tre = (me && me.trades) || [];
    var mine = pos.filter(function (p) { return p.matchId === (state.m && state.m.id); });
    var head = '<div class="pd-tabs2">' +
      '<button type="button" class="' + (state.tab === 'pos' ? 'on' : '') + '" data-a="tab" data-t="pos">مراكزي' + (mine.length ? ' (' + mine.length + ')' : '') + '</button>' +
      '<button type="button" class="' + (state.tab === 'trd' ? 'on' : '') + '" data-a="tab" data-t="trd">آخر العمليات</button>' +
      (me && !me.guest ? '<span style="margin-inline-start:auto;font-size:10.5px;color:#8b95a5;font-weight:800;padding-bottom:8px">الرصيد ' + money(me.balance) + ' USDT</span>' : '') +
      '</div>' +
      (me && !me.guest ? '<button class="pd-rep-btn" type="button" data-a="report">' + ICON.chart + '<span>تقرير الأرباح والخسائر</span><i>‹</i></button>' : '');
    var body = '';
    if (me && me.guest) {
      body = '<div class="pd-hint">سجّل الدخول لتداول التوقعات. القائمة والأسعار متاحة للعرض بدون حساب.</div>';
    } else if (state.tab === 'pos') {
      var list = pos.filter(function (p) { return p.matchId === (state.m && state.m.id); });
      body = list.length ? list.map(function (p) {
        return '<div class="pd-item"><div class="x"><b><span class="pd-pill ' + (p.side === 'yes' ? 'y' : 'n') + '">' + (p.side === 'yes' ? 'نعم' : 'لا') + '</span>' + esc(p.pickLabel) + '</b>' +
          '<small>' + p.shares.toFixed(2) + ' سهم · متوسط ' + cents(p.avg) + '¢</small></div>' +
          '<div class="v"><b>$' + money(p.shares) + '</b><small>عند الفوز</small></div>' +
          '<button class="pd-sell" type="button" data-a="sell" data-id="' + p.id + '">بيع</button></div>';
      }).join('') : '<div class="pd-hint">ما عندك مراكز على هالمباراة بعد.</div>';
    } else {
      body = tre.length ? tre.slice(0, 12).map(function (t) {
        return '<div class="pd-item"><div class="x"><b>' + esc(t.title) + '</b><small>' + esc(t.pickLabel) + ' · ' + (t.side === 'yes' ? 'نعم' : 'لا') + '</small></div>' +
          '<div class="v"><b>' + (t.kind === 'buy' ? '-' : '+') + '$' + money(t.amount) + '</b><small>' + cents(t.price) + '¢ × ' + t.shares.toFixed(2) + '</small></div></div>';
      }).join('') : '<div class="pd-hint">ما في عمليات بعد.</div>';
    }
    meEl.innerHTML = head + '<div class="pd-list">' + body + '</div>';
  }

  function trade() {
    var cur = currentPick(); if (!cur || !state.m) return;
    if (state.busy) return;
    var amount = Math.round(Number(state.amount) * 100) / 100;
    if (!(amount >= 1)) { toast('أدخل مبلغاً من ١ USDT وأكثر', 'err'); return; }
    state.busy = true;
    var btn = sheetEl.querySelector('[data-a=trade]'); if (btn) btn.disabled = true;
    http(API + '/order', {
      method: 'POST',
      body: JSON.stringify({ id: state.m.id, pick: cur.pick, side: state.side, amount: amount })
    }).then(function (b) {
      state.busy = false;
      toast('تم الشراء: ' + Number(b.shares).toFixed(2) + ' سهم بسعر ' + cents(b.price) + '¢', 'ok');
      loadMe();
      renderSheet();
    }).catch(function (e) {
      state.busy = false;
      var msg = e.code === 401 ? 'سجّل الدخول أولاً للتداول'
        : e.body && e.body.error === 'insufficient' ? 'الرصيد غير كافٍ — اشحن USDT وحاول مرة تانية'
        : e.body && e.body.error === 'no_wallet' ? 'ما في محفظة USDT لهذا الحساب'
        : 'تعذّر تنفيذ الأمر — حاول مرة تانية';
      toast(msg, 'err');
      renderSheet();
    });
  }

  function sell(posId) {
    var pos = (state.me && state.me.positions || []).filter(function (p) { return String(p.id) === String(posId); })[0];
    if (!pos) return;
    http(API + '/sell', { method: 'POST', body: JSON.stringify({ positionId: pos.id, shares: pos.shares }) })
      .then(function (b) { toast('تم البيع بمبلغ $' + money(b.amount), 'ok'); loadMe(); renderSheet(); })
      .catch(function () { toast('تعذّر البيع — حاول مرة تانية', 'err'); });
  }

  /* ============================================================
     جدول ترتيب الدوري داخل صفحة المباراة
     • لا يطلب شيئاً قبل أن يفتحه المستخدم (صفر طلبات عند التصفح العادي).
     • نفس بيانات السيرفر المخزَّنة أصلاً للنموذج → لا استهلاك إضافي من المصدر.
     • كاش بالمتصفّح ١٠ دقائق (sessionStorage) فلا يتكرر الطلب لمباراة أخرى بنفس الدوري.
     ============================================================ */
  var tblCache = {};
  function tblGet(id) {
    var c = tblCache[id];
    if (c && Date.now() - c.at < 6e5) return c;
    try {
      var raw = sessionStorage.getItem('pd_tbl_' + id);
      if (raw) { var o = JSON.parse(raw); if (o && Date.now() - o.at < 6e5) { tblCache[id] = o; return o; } }
    } catch (e) { }
    return null;
  }
  function toggleTable() {
    if (!state.m) return;
    state.tblOpen = !state.tblOpen;
    if (!state.tblOpen) { state.tbl = null; renderSheet(); return; }
    var c = tblGet(state.m.leagueId);
    state.tbl = c || null;
    renderSheet();
    if (!c) loadTable(state.m.leagueId);
  }
  function loadTable(id) {
    state.tblLoading = true;
    http(API + '/table/' + encodeURIComponent(id)).then(function (b) {
      state.tblLoading = false;
      var o = { at: Date.now(), rows: b.rows || [] };
      tblCache[id] = o;
      try { sessionStorage.setItem('pd_tbl_' + id, JSON.stringify(o)); } catch (e) { }
      if (state.m && state.m.leagueId === id && state.tblOpen) {
        state.tbl = o;
        var box = sheetEl.querySelector('[data-tbl]');
        if (box) box.innerHTML = tableHtml();
      }
    }).catch(function () {
      state.tblLoading = false;
      var box = sheetEl.querySelector('[data-tbl]');
      if (box) box.innerHTML = '<div class="pd-tbl-empty">ما قدرنا نجيب الترتيب هلق — جرّب لاحقاً.</div>';
    });
  }
  function tableHtml() {
    var t = state.tbl;
    if (!t) return '<div class="pd-tbl-empty">' + (state.tblLoading ? 'جارٍ تحميل الترتيب…' : 'اضغط للتحميل') + '</div>';
    var rows = t.rows || [];
    if (!rows.length) return '<div class="pd-tbl-empty">الترتيب غير متاح لهذه البطولة.</div>';
    var home = String(state.m.home.id), away = String(state.m.away.id);
    var body = rows.map(function (r) {
      var me = String(r.id) === home ? ' home' : String(r.id) === away ? ' away' : '';
      var form = (r.form || '').split('').map(function (c) {
        return '<i class="pd-fm ' + (c === 'W' ? 'w' : c === 'D' ? 'd' : c === 'L' ? 'l' : '') + '">' + (c === 'W' ? 'ف' : c === 'D' ? 'ت' : c === 'L' ? 'خ' : '') + '</i>';
      }).join('');
      return '<tr class="' + me.trim() + '">' +
        '<td class="r">' + (r.rank || '') + '</td>' +
        '<td class="tm">' + logoHtml(r) + '<b>' + esc(r.name) + '</b>' + form + '</td>' +
        '<td>' + r.p + '</td><td>' + r.w + '</td><td>' + r.d + '</td><td>' + r.l + '</td>' +
        '<td class="ltr">' + (r.gf - r.ga > 0 ? '+' : '') + (r.gf - r.ga) + '</td>' +
        '<td class="pt">' + r.pts + '</td></tr>';
    }).join('');
    return '<div class="pd-tbl-scroll"><table class="pd-tbl-t">' +
      '<thead><tr><th>#</th><th class="tm">الفريق</th><th>ل</th><th>ف</th><th>ت</th><th>خ</th><th>+/-</th><th>ن</th></tr></thead>' +
      '<tbody>' + body + '</tbody></table></div>' +
      '<div class="pd-tbl-f">ل: لعب · ف: فوز · ت: تعادل · خ: خسارة · ن: نقاط</div>';
  }

  /* ============================================================
     تنبيهات لحظية عند تغيّر الاحتمالات
     • طلب واحد صغير لكل الصفحة (`/moves`) وكل ٣٠ ثانية فقط.
     • يتوقف كلياً عند إخفاء التطبيق أو إغلاق الشاشة أو إيقاف الجرس.
     • يحدّث الأرقام في مكانها بلا إعادة رسم، والتنبيه عند تحرّك ≥ ٣ نقاط.
     ============================================================ */
  var alertTimer = null, polling = false, lastToast = 0, movesAt = 0;
  function toggleAlerts() {
    state.alerts = !state.alerts;
    try { localStorage.setItem('pd_alerts', state.alerts ? '1' : '0'); } catch (e) { }
    var b = root.querySelector('[data-a=alerts]');
    if (b) b.classList.toggle('on', state.alerts);
    toast(state.alerts ? 'تنبيهات الاحتمالات مفعّلة' : 'تنبيهات الاحتمالات موقوفة', state.alerts ? 'ok' : '');
    if (state.alerts) { ensureAlerts(); pollMoves(); } else stopAlerts();
  }
  function ensureAlerts() {
    if (alertTimer || !mounted) return;
    alertTimer = setInterval(function () {
      if (document.hidden) return;
      pollMoves();
    }, 30000);
  }
  function stopAlerts() { clearInterval(alertTimer); alertTimer = null; }
  function seedPrev(ms) {
    (ms || []).forEach(function (m) {
      if (!state.prev[m.id] && m.probs) state.prev[m.id] = { h: m.probs.home, d: m.probs.draw, a: m.probs.away };
    });
  }
  function pollMoves() {
    if (!mounted || polling) return;
    if (Date.now() - movesAt < 12000) return;
    var ms = visibleMatches().slice(0, 12);
    if (!ms.length) return;
    movesAt = Date.now();
    polling = true;
    http(API + '/moves?ids=' + encodeURIComponent(ms.map(function (m) { return m.id; }).join(',')))
      .then(function (b) { polling = false; applyMoves(b.moves || {}); })
      .catch(function () { polling = false; });
  }
  function applyMoves(moves) {
    var changedScore = false, best = null;
    Object.keys(moves).forEach(function (id) {
      var mv = moves[id], m = null;
      allMatches().forEach(function (x) { if (x.id === id) m = x; });
      if (!m) return;
      var prev = state.prev[id];
      if (mv.sc && m.score && (mv.sc[0] !== m.score[0] || mv.sc[1] !== m.score[1])) {
        changedScore = true; m.score = mv.sc; m.status = mv.st === 'ft' ? 'ft' : 'live'; m.minute = mv.mi || m.minute;
      }
      m.probs = { home: mv.h, draw: mv.d, away: mv.a };
      if (!prev) { state.prev[id] = { h: mv.h, d: mv.d, a: mv.a }; return; }
      var dh = mv.h - prev.h, dd = mv.d - prev.d, da = mv.a - prev.a;
      var pickKey = Math.abs(dh) >= Math.abs(dd) && Math.abs(dh) >= Math.abs(da) ? 'h' : Math.abs(dd) >= Math.abs(da) ? 'd' : 'a';
      var delta = mv[pickKey] - prev[pickKey];
      var name = pickKey === 'h' ? m.home.name : pickKey === 'a' ? m.away.name : 'التعادل';
      if (Math.abs(delta) >= 0.03) {
        paintRow(id, mv, delta);
        if (!best || Math.abs(delta) > Math.abs(best[1])) best = [String(name).slice(0, 22), delta, prev[pickKey], mv[pickKey]];
      }
      state.prev[id] = { h: mv.h, d: mv.d, a: mv.a };
    });
    if (changedScore) renderList();
    if (best && Date.now() - lastToast > 9000) {
      lastToast = Date.now();
      var up = best[1] > 0;
      toast((up ? 'ارتفعت فرصة ' : 'انخفضت فرصة ') + best[0] + ' من ' +
        Math.round(best[2] * 100) + '% إلى ' + Math.round(best[3] * 100) + '%', up ? 'ok' : 'err');
    }
  }
  function paintRow(id, mv, delta) {
    var row = listEl.querySelector('[data-id="' + id + '"]');
    if (!row) return;
    var odds = row.querySelectorAll('.pd-odd');
    if (odds.length === 3) {
      [mv.h, mv.d, mv.a].forEach(function (p, i) {
        if (odds[i].textContent !== pctText(p)) { odds[i].textContent = pctText(p); odds[i].classList.add('jump'); }
      });
    }
    var t = row.querySelector('.pd-time');
    if (t) {
      var old = t.querySelector('.pd-mv');
      if (old) old.remove();
      var b = document.createElement('span');
      b.className = 'pd-mv ' + (delta > 0 ? 'up' : 'dn');
      b.textContent = (delta > 0 ? '▲' : '▼') + Math.abs(Math.round(delta * 100));
      t.appendChild(b);
    }
  }

  /* ============================================================
     تقرير الأرباح والخسائر
     • طلب واحد عند الفتح فقط (بلا تحديث دوري) + كاش دقيقة.
     • التصدير CSV داخل المتصفح (Blob) → صفر استهلاك من السيرفر.
     ============================================================ */
  function openReport() {
    repEl.classList.add('on');
    document.body.classList.add('pd-rep-open');
    if (state.rep && Date.now() - state.rep.at < 60000) { renderReport(); return; }
    state.repErr = ''; state.repBusy = true; renderReport();
    http(POOL + '/report').then(function (b) {
      b.at = Date.now(); state.rep = b; state.repBusy = false; renderReport();
    }).catch(function (e) {
      state.repBusy = false;
      state.repErr = e.code === 401 ? 'سجّل الدخول لعرض تقريرك.' : 'تعذّر تحميل التقرير — حاول مرة تانية.';
      renderReport();
    });
  }
  function closeReport() { repEl.classList.remove('on'); document.body.classList.remove('pd-rep-open'); }
  function renderReport() {
    var r = state.rep, t = (r && r.totals) || {};
    var won = (t.won || 0), lost = (t.lost || 0);
    var wr = won + lost ? Math.round((won / (won + lost)) * 100) : 0;
    var net = Number(t.net) || 0;
    var cards =
      '<div class="pd-rc big ' + (net >= 0 ? 'up' : 'dn') + '"><span>صافي الربح / الخسارة</span><b>' + (net >= 0 ? '+' : '-') + '$' + money(Math.abs(net)) + '</b><small>أرباح + استرجاع − إجمالي الرهانات</small></div>' +
      '<div class="pd-rc"><span>إجمالي الرهانات</span><b>$' + money(t.buys) + '</b></div>' +
      '<div class="pd-rc"><span>أرباح مستلمة</span><b>$' + money(t.settlements) + '</b></div>' +
      '<div class="pd-rc"><span>مبالغ مستردة</span><b>$' + money(t.sells) + '</b></div>' +
      '<div class="pd-rc"><span>رهانات مفتوحة</span><b>' + (t.open || 0) + '</b><small>مبلغ $' + money(t.openCost) + '</small></div>' +
      '<div class="pd-rc"><span>رهانات مُسوّاة</span><b>' + (t.settled || 0) + '</b><small>من ' + (t.positions || 0) + ' رهان</small></div>' +
      '<div class="pd-rc"><span>نسبة الفوز</span><b>' + (won + lost ? wr + '%' : '—') + '</b><small>' + won + ' ربح · ' + lost + ' خسارة</small></div>';

    var rows = (r && r.rows) || [];
    var tbl = rows.length ? '<div class="pd-rlist">' +
      rows.map(function (x) {
        var stMap = { won: '<span class="pd-st w">ربح</span>', lost: '<span class="pd-st l">خسارة</span>', refunded: '<span class="pd-st o">استرجاع</span>', pending: '<span class="pd-st o">مفتوح</span>' };
        var st = stMap[x.status] || (x.settled ? (x.payout > 0 ? '<span class="pd-st w">ربح</span>' : '<span class="pd-st l">خسارة</span>') : '<span class="pd-st o">مفتوح</span>');
        var pnl = x.settled ? ((x.pnl >= 0 ? '+' : '-') + '$' + money(Math.abs(x.pnl))) : '—';
        return '<div class="pd-rrow"><div class="x"><b>' + esc(x.title) + '</b>' +
          '<small>' + esc(x.pickLabel) + ' · رهان $' + money(x.cost) + (x.payout > 0 ? ' → استلمت $' + money(x.payout) : '') + '</small></div>' +
          '<div class="v"><b class="' + (x.settled ? (x.pnl >= 0 ? 'up' : 'dn') : '') + '">' + pnl + '</b><small>' + st + '</small></div></div>';
      }).join('') + '</div>'
      : '<div class="pd-tbl-empty">ما في توقعات مسجّلة بعد — أول توقع بيظهر هون.</div>';

    repEl.innerHTML =
      '<div class="pd-rep-body">' +
        '<div class="pd-hd">' +
          '<button class="pd-ico" type="button" data-a="rep-close" aria-label="إغلاق">' + ICON.x + '</button>' +
          '<div class="pd-ttl"><b>تقرير الأرباح والخسائر</b><span>توقعات · ' + new Date().toLocaleDateString('ar-EG') + '</span></div>' +
          '<button class="pd-ico" type="button" data-a="rep-print" aria-label="طباعة">🖨</button>' +
        '</div>' +
        '<div class="pd-rep-scroll">' +
          (state.repBusy ? '<div class="pd-empty"><div class="e">⏳</div>جارٍ تجهيز التقرير…</div>' :
           state.repErr ? '<div class="pd-empty"><div class="e">⚠️</div>' + esc(state.repErr) + '</div>' :
           '<div class="pd-rcs">' + cards + '</div>' +
           '<div class="pd-lbl">تفاصيل التوقعات (آخر ' + rows.length + ')</div>' + tbl +
           '<div class="pd-hint">التقرير يعتمد على توقعاتك المسجّلة: كل توقع يخصم من رصيد USDT، وعند التسوية يُوزّع المجمّع ناقص العمولة على أصحاب النتيجة الصحيحة بنسبة المبلغ، وإذا ما في ولا واحد اختار النتيجة الصحيحة، المجمّع كامل بيروح للمنصة. وإذا أُلغيت المباراة يرجع المبلغ كامل. الأرقام لا تشمل توقعات مفتوحة لم تُسوَّ بعد.</div>') +
        '</div>' +
        '<div class="pd-rep-f">' +
          '<button class="pd-more" type="button" data-a="rep-csv">تنزيل CSV</button>' +
          '<button class="pd-cta" type="button" data-a="rep-print">طباعة / PDF</button>' +
        '</div>' +
      '</div>';
  }
  function downloadCsv() {
    var r = state.rep;
    if (!r) return;
    var t = r.totals || {};
    var lines = [['المباراة', 'التوقع', 'الاتجاه', 'الأسهم', 'التكلفة', 'الحالة', 'الدفعة', 'ربح/خسارة']];
    (r.rows || []).forEach(function (x) {
      var stL = ({ won: 'ربح', lost: 'خسارة', refunded: 'استرجاع', pending: 'مفتوح' })[x.status] || (x.settled ? 'مُسوّى' : 'مفتوح');
      lines.push([x.title, x.pickLabel, 'رهان مجمّع', '1', Number(x.cost || 0).toFixed(2), stL, Number(x.payout || 0).toFixed(2), x.settled ? Number(x.pnl || 0).toFixed(2) : '']);
    });
    lines.push([]);
    lines.push(['إجمالي الرهانات', Number(t.buys || 0).toFixed(2)]);
    lines.push(['المبالغ المستردة', Number(t.sells || 0).toFixed(2)]);
    lines.push(['الأرباح', Number(t.settlements || 0).toFixed(2)]);
    lines.push(['الصافي', Number(t.net || 0).toFixed(2)]);
    var csv = '\uFEFF' + lines.map(function (row) {
      return row.map(function (c) { return '"' + String(c == null ? '' : c).replace(/"/g, '""') + '"'; }).join(',');
    }).join('\r\n');
    try {
      var blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'predict-pnl-' + todayKey() + '.csv';
      document.body.appendChild(a); a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
      toast('تم تجهيز ملف CSV', 'ok');
    } catch (e) { toast('تعذّر إنشاء الملف', 'err'); }
  }

  function clamp01(v) { return Math.max(0.01, Math.min(0.99, Number(v) || 0.01)); }


  /* ============================================================
     توقعات المجمّع (Pool 1X2) فوق بطاقات «توقّع» نفسها
     • الخيارات: فوز الأول (home) / تعادل (draw) / فوز الثاني (away).
     • العمولة تُخصم من المجمّع عند التسوية (افتراضي 5% — من PREDICTION_FEE_RATE أو لوحة الأدمن).
     • الربح المتوقع = (مبلغك / (مجمّع خيارك + مبلغك)) × (إجمالي المجمّع + مبلغك) × (1 − العمولة).
     • التوقعات تُقفل بعد 10 دقائق من بداية المباراة (القفل من السيرفر).
     ============================================================ */
  var poolTimer = null;

  function poolCss() {
    try {
      if (document.getElementById('pdPoolCss')) return;
      var st = document.createElement('style'); st.id = 'pdPoolCss';
      st.textContent =
        '.pd-c-outs .o.pd-po{font-family:inherit;cursor:pointer;-webkit-appearance:none;appearance:none;color:inherit}' +
        '.pd-c-outs .o.pd-po em{display:block;font-style:normal;font-size:12.5px;font-weight:900;color:#dfe7f1;margin-top:2px;direction:ltr}' +
        '.pd-c-outs .o.pd-po span{display:block;font-size:9px;font-weight:800;color:#8b95a5;margin-top:1px;direction:ltr}' +
        '.pd-c-outs .o.pd-po:disabled{opacity:.55;cursor:not-allowed}' +
        '.pd-c-outs .o.pd-po:active{transform:scale(.98)}' +
        '.pd-po-f{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:6px 10px 7px;font-size:9.5px;font-weight:800;color:#8b95a5}' +
        '.pd-po-lock{color:#f6465d;border:1px solid rgba(246,70,93,.35);background:rgba(246,70,93,.10);border-radius:7px;padding:2px 6px;font-size:9px;font-weight:900;white-space:nowrap}' +
        '.pd-po-open{color:#f8d979;white-space:nowrap}' +
        '.pd-pb-picks{display:flex;gap:7px;margin:4px 0 2px}' +
        '.pd-pb-pick{flex:1 1 0;min-width:0;border:1px solid var(--pd-line);background:var(--pd-panel);border-radius:13px;padding:10px 5px;text-align:center;font-family:inherit;color:var(--pd-txt);cursor:pointer}' +
        '.pd-pb-pick b{display:block;font-size:11.5px;font-weight:900;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
        '.pd-pb-pick em{display:block;font-style:normal;font-size:15px;font-weight:900;color:var(--pd-gold2);margin-top:5px;direction:ltr}' +
        '.pd-pb-pick small{display:block;font-size:9px;color:var(--pd-mut);font-weight:800;margin-top:3px;direction:ltr}' +
        '.pd-pb-pick.on{border-color:rgba(224,166,21,.6);background:rgba(224,166,21,.09);box-shadow:0 0 0 1px rgba(224,166,21,.35) inset}' +
        '.pd-pb-pick:disabled{opacity:.5;cursor:not-allowed}' +
        '.pd-pb-pick:active{transform:scale(.985)}' +
        '.pd-pb-sum{display:flex;justify-content:space-between;align-items:center;margin-top:10px;border:1px solid var(--pd-line);border-radius:12px;background:var(--pd-panel);padding:9px 12px;font-size:11px;font-weight:800;color:var(--pd-mut)}' +
        '.pd-pb-sum b{color:var(--pd-txt);direction:ltr;font-size:13.5px;font-weight:900}' +
        '.pd-pb-win{margin-top:10px;border:1px solid rgba(14,203,129,.28);background:rgba(14,203,129,.08);border-radius:13px;padding:10px 12px}' +
        '.pd-pb-win > span{display:block;font-size:10.5px;font-weight:800;color:var(--pd-mut)}' +
        '.pd-pb-win > b{display:block;font-size:19px;font-weight:900;direction:ltr;color:var(--pd-up);margin-top:3px}' +
        '.pd-pb-win > small{display:block;font-size:10px;font-weight:800;color:var(--pd-mut);margin-top:3px;direction:ltr}' +
        '.pd-pb-rows{display:flex;justify-content:space-between;font-size:10.5px;color:var(--pd-mut);font-weight:800;padding:8px 2px 0}' +
        '.pd-pb-rows b{color:var(--pd-txt);direction:ltr}' +
        '.pd-pb-my{margin-top:6px}' +
        'html[data-theme=light] .pd-c-outs .o.pd-po em{color:#16233a}' +
        'html[data-theme=light] .pd-c-outs .o.pd-po span{color:#5d6a7d}' +
        'html[data-theme=light] .pd-po-f{color:#5d6a7d}' +
        'html[data-theme=light] .pd-po-open{color:#a5770a}' +
        'html[data-theme=light] .pd-pb-win > b{color:#0a9c64}';
      (document.head || document.documentElement).appendChild(st);
    } catch (e) { }
  }

  function poolFee() {
    var r = state.pool && state.pool.feeRate;
    return (typeof r === 'number' && r >= 0 && r <= 1) ? r : 0.05;
  }
  function feePct() { return Math.round(poolFee() * 10000) / 100; }
  function poolOf(id) { return (state.pool && state.pool.byId && state.pool.byId[id]) || null; }
  function poolLabel(m, p) {
    if (p === 'home') return (m && m.home && (m.home.short || m.home.name)) || 'الأول';
    if (p === 'away') return (m && m.away && (m.away.short || m.away.name)) || 'الثاني';
    return 'تعادل';
  }
  function poolMult(pp, p) {
    var tot = Number(pp.totalPool) || 0, sel = Number((pp.pools || {})[p]) || 0;
    if (!(sel > 0) || !(tot > 0)) return 0;
    return (tot * (1 - poolFee())) / sel;
  }

  function poolBtns(m, pp) {
    var lock = !pp.open;
    return ['home', 'draw', 'away'].map(function (p) {
      var sel = Number((pp.pools || {})[p]) || 0;
      var mult = poolMult(pp, p);
      var share = pp.totalPool > 0 ? Math.round(sel / pp.totalPool * 100) : 0;
      return '<button class="o pd-po ' + (sel > 0 ? 'hi' : 'md') + '" type="button" data-a="pool" data-id="' + esc(m.id) + '" data-p="' + p + '"' + (lock ? ' disabled' : '') + '>' +
        '<b>' + esc(poolLabel(m, p)) + '</b>' +
        '<em>' + (mult > 0 ? '×' + mult.toFixed(2) : '—') + '</em>' +
        '<span>' + (sel > 0 ? '$' + money(sel) + ' · ' + share + '%' : 'ابدأ المجمّع') + '</span></button>';
    }).join('');
  }
  function poolFoot(m, pp) {
    if (pp.settled) {
      var res = (pp.winner === 'void' || pp.winner === 'none') ? 'استرجاع كامل' : ('النتيجة: ' + poolLabel(m, pp.winner));
      return '<div class="pd-po-f"><span>المجمّع $' + money(pp.totalPool) + '</span><span class="pd-po-lock">مغلقة · ' + esc(res) + '</span></div>';
    }
    if (!pp.open) {
      return '<div class="pd-po-f"><span>المجمّع $' + money(pp.totalPool) + ' · عمولة ' + feePct() + '%</span>' +
        '<span class="pd-po-lock">مغلق بعد 10 دقائق</span></div>';
    }
    return '<div class="pd-po-f"><span>المجمّع $' + money(pp.totalPool) + ' · عمولة ' + feePct() + '%</span>' +
      '<span class="pd-po-open">' + (pp.closeAt ? ('يُقفل ' + hhmm(pp.closeAt)) : '') + '</span></div>';
  }

  function loadPool() {
    if (state.poolBusy || !mounted) return;
    state.poolBusy = true;
    var day = state.day;
    http(POOL + '/matches?day=' + encodeURIComponent(day)).then(function (b) {
      state.poolBusy = false;
      if (!b || b.day !== day || state.day !== day) return;
      var byId = {};
      (b.matches || []).forEach(function (x) { byId[x.id] = x; });
      var sig = JSON.stringify([Number(b.feeRate) || 0, (b.matches || []).map(function (x) {
        return [x.id, x.status, x.totalPool, (x.pools || {}).home, (x.pools || {}).draw, (x.pools || {}).away, x.settled, x.winner, x.closeAt];
      })]);
      var changed = sig !== state.poolSig;
      state.pool = { feeRate: Number(b.feeRate) || 0, byId: byId };
      state.poolSig = sig;
      if (changed) {
        if (state.data) renderList();
        if (state.pm) {
          var fresh = byId[state.pm.m.id];
          if (fresh) { state.pm.pp = fresh; renderPoolSheet(); }
        }
      }
    }).catch(function () { state.poolBusy = false; });
  }

  function loadPoolBal() {
    http(POOL + '/me').then(function (b) {
      state.pBal = { guest: false, balance: Number(b.balance) || 0, totals: b.totals || {} };
      if (state.pm) renderPoolSheet();
    }).catch(function (e) {
      state.pBal = { guest: e.code === 401, balance: 0 };
      if (state.pm) renderPoolSheet();
    });
  }

  function findMatch(id) {
    var m = null;
    visibleMatches().forEach(function (x) { if (x.id === id) m = x; });
    if (!m) allMatches().forEach(function (x) { if (x.id === id) m = x; });
    return m;
  }

  /* ورقة توقّع المجمّع */
  function openPool(id, pick) {
    var m = findMatch(id), pp = poolOf(id);
    if (!m && pp) m = { id: id, home: { name: (pp.home && pp.home.name) || '' }, away: { name: (pp.away && pp.away.name) || '' }, league: pp.league || '', kickoff: pp.kickoff || 0 };
    if (!m) return;
    stopLive();
    state.m = null;
    state.pm = { m: m, pp: pp, my: [] };
    state.pMode = true; state.pKey = ''; state.pBusy = false;
    state.pPick = (pick === 'draw' || pick === 'away') ? pick : 'home';
    if (!(state.pAmt > 0)) state.pAmt = 5;
    sheetEl.innerHTML = '<div class="pd-sh-body"><div class="pd-empty" style="padding-top:60px"><div class="e">⏳</div>جارٍ فتح المجمّع…</div></div>';
    sheetEl.classList.add('on');
    renderPoolSheet();
    loadPoolBal();
    http(POOL + '/match/' + encodeURIComponent(id)).then(function (b) {
      if (!state.pm || !state.pm.m || state.pm.m.id !== id || !b || !b.match) return;
      state.pm.pp = b.match; state.pm.my = b.my || [];
      if (state.pool && state.pool.byId) state.pool.byId[id] = b.match;
      if (typeof b.feeRate === 'number' && state.pool) state.pool.feeRate = b.feeRate;
      renderPoolSheet();
    }).catch(function () { });
  }

  function closePool() {
    state.pm = null; state.pMode = false; state.pKey = ''; state.pBusy = false;
    sheetEl.classList.remove('on'); sheetEl.innerHTML = '';
  }

  function poolSheetHtml() {
    var pm = state.pm, m = pm.m;
    var pp = pm.pp || { id: m.id, pools: { home: 0, draw: 0, away: 0 }, totalPool: 0, open: true, locked: false, closeAt: 0, settled: false, status: 'open', winner: null };
    var lock = !pp.open;
    var bal = state.pBal;
    var balTxt = bal ? (bal.guest ? 'سجّل الدخول' : '$' + money(bal.balance)) : '…';
    var statusTxt = pp.settled ? 'انتهت المباراة' : (lock ? 'التوقعات مقفلة' : 'تُقفل بعد 10 دقائق من البداية');
    var picks = ['home', 'draw', 'away'].map(function (p) {
      var sel = Number((pp.pools || {})[p]) || 0;
      var mult = poolMult(pp, p);
      var share = pp.totalPool > 0 ? Math.round(sel / pp.totalPool * 100) : 0;
      return '<button class="pd-pb-pick' + (state.pPick === p ? ' on' : '') + '" type="button" data-a="p-pick" data-p="' + p + '"' + ((lock || state.pBusy) ? ' disabled' : '') + '>' +
        '<b>' + esc(poolLabel(m, p)) + '</b>' +
        '<em>' + (mult > 0 ? '×' + mult.toFixed(2) : '—') + '</em>' +
        '<small>$' + money(sel) + ' · ' + share + '%</small></button>';
    }).join('');
    var my = pm.my || [];
    var myHtml = my.length ? '<div class="pd-lbl">توقعاتك على هالمباراة</div><div class="pd-list">' + my.slice(0, 8).map(function (b) {
      var st = b.status === 'won' ? '<span class="pd-st w">ربح</span>' : b.status === 'lost' ? '<span class="pd-st l">خسارة</span>'
        : b.status === 'refunded' ? '<span class="pd-st o">استرجاع</span>' : '<span class="pd-st o">مفتوح</span>';
      return '<div class="pd-item"><div class="x"><b>' + esc(b.pickLabel || b.pick) + '</b>' +
        '<small>$' + money(b.amount) + (b.payout > 0 ? ' → $' + money(b.payout) : '') + ' · ' + esc(hhmm(b.createdAt)) + '</small></div>' +
        '<div class="v">' + st + '</div></div>';
    }).join('') + '</div>' : '';
    return '<div class="pd-sh-h">' +
        '<button class="pd-ico" type="button" data-a="p-close" aria-label="رجوع">' + ICON.back + '</button>' +
        '<div class="pd-sh-ttl"><b' + (isLatin(codeOf(m.home) + codeOf(m.away)) ? ' dir="ltr"' : '') + '>' +
          esc(codeOf(m.home)) + ' <i>vs</i> ' + esc(codeOf(m.away)) + '</b>' +
          '<span>' + esc(m.league || '') + ' · ' + esc(statusTxt) + '</span></div>' +
        (lock ? '<span class="pd-po-lock">مغلق بعد 10 دقائق</span>' : '') +
      '</div>' +
      '<div class="pd-sh-body">' +
        '<div class="pd-lbl" style="margin-top:2px">اختر النتيجة</div>' +
        '<div class="pd-pb-picks">' + picks + '</div>' +
        '<div class="pd-lbl">المبلغ (USDT)</div>' +
        '<div class="pd-amt"><span>المبلغ</span><input type="text" inputmode="decimal" value="' + (state.pAmt || '') + '" data-amt-input placeholder="0.00"' + (lock ? ' disabled' : '') + '><span>USDT</span></div>' +
        '<div class="pd-presets">' + [5, 10, 25, 100].map(function (v) {
          return '<button type="button" class="' + (state.pAmt === v ? 'on' : '') + '" data-a="p-amt" data-v="' + v + '"' + (lock ? ' disabled' : '') + '>' + v + '</button>';
        }).join('') + '</div>' +
        '<div class="pd-pb-sum"><span>الرصيد المتاح</span><b data-pb-bal>' + esc(balTxt) + '</b></div>' +
        '<div class="pd-pb-win"><span>الربح المتوقع بعد العمولة (' + feePct() + '%)</span><b data-pb-profit>—</b><small data-pb-payout></small></div>' +
        '<div class="pd-pb-rows"><span>مجمّع خيارك</span><b data-pb-pool>—</b></div>' +
        '<div class="pd-pb-rows"><span>إجمالي المجمّع بعد توقعك</span><b data-pb-total>—</b></div>' +
        '<div class="pd-pb-rows"><span>عمولة المنصّة على المجمّع</span><b data-pb-fee>—</b></div>' +
        '<div style="height:10px"></div>' +
        '<button class="pd-cta" type="button" data-a="p-go"' + ((lock || state.pBusy) ? ' disabled' : '') + '>' +
          (lock ? 'مغلق بعد 10 دقائق' : (state.pBusy ? 'جارٍ تثبيت التوقع…' : 'أكّد التوقع')) + '</button>' +
        '<div class="pd-hint">كيف بيشتغل: مبلغك يدخل مجمّع النتيجة اللي اخترتها. بعد نهاية المباراة يُخصم من إجمالي المجمّع عمولة ' + feePct() + '%، والباقي يوزّع على أصحاب النتيجة الصحيحة بنسبة مبلغ كل واحد. إذا ما في ولا واحد اختار النتيجة الصحيحة، المجمّع كامل بيروح للمنصة (بلا استرجاع). وإذا أُلغيت المباراة، يرجع المبلغ كامل بلا عمولة. التوقعات تُقفل بعد 10 دقائق من بداية المباراة.</div>' +
        myHtml +
      '</div>';
  }

  function renderPoolSheet() {
    if (!state.pm) return;
    var ae = document.activeElement;
    var wasInput = !!(ae && ae.dataset && ae.dataset.amtInput != null && sheetEl.contains(ae));
    var ss = wasInput ? ae.selectionStart : 0, se = wasInput ? ae.selectionEnd : 0;
    sheetEl.innerHTML = poolSheetHtml();
    if (wasInput) {
      var inp = sheetEl.querySelector('[data-amt-input]');
      if (inp && !inp.disabled) { inp.focus(); try { inp.setSelectionRange(ss, se); } catch (e) { } }
    }
    updatePoolEstimate();
  }

  function updatePoolEstimate() {
    if (!state.pm) return;
    var pp = state.pm.pp;
    if (!pp) return;
    var amt = Math.round((Number(state.pAmt) || 0) * 100) / 100;
    var p = state.pPick;
    var total = Number(pp.totalPool) || 0;
    var sel = Number((pp.pools || {})[p]) || 0;
    var fee = Number(poolFee()) || 0;
    var q = function (k, v) { var el = sheetEl.querySelector(k); if (el) el.textContent = v; };
    var btn = sheetEl.querySelector('[data-a="p-go"]');
    if (!(amt > 0)) {
      q('[data-pb-profit]', '—'); q('[data-pb-payout]', ''); q('[data-pb-pool]', '—'); q('[data-pb-total]', '—'); q('[data-pb-fee]', '—');
    } else {
      var after = total + amt, selAfter = sel + amt;
      var feeAmt = Math.round(after * fee * 1e8) / 1e8;
      var payoutPool = after - feeAmt;
      var payout = selAfter > 0 ? (amt / selAfter) * payoutPool : amt;
      var profit = Math.max(0, payout - amt);
      q('[data-pb-profit]', '$' + money(profit));
      q('[data-pb-payout]', 'إجمالي الاستلام المتوقع $' + money(payout) + ' · ×' + (amt > 0 ? (payout / amt).toFixed(2) : '—'));
      q('[data-pb-pool]', '$' + money(selAfter));
      q('[data-pb-total]', '$' + money(after));
      q('[data-pb-fee]', '$' + money(feeAmt));
    }
    if (btn) {
      var locked = !pp.open;
      var ok = amt >= 1 && !locked && !state.pBusy;
      btn.disabled = !ok;
      btn.textContent = locked ? 'مغلق بعد 10 دقائق' : (state.pBusy ? 'جارٍ تثبيت التوقع…' : (amt >= 1 ? 'أكّد التوقع · $' + money(amt) : 'أكّد التوقع'));
    }
  }

  function poolGo() {
    if (!state.pm || state.pBusy) return;
    var pp = state.pm.pp;
    if (!pp || !pp.open) { toast('التوقعات مقفلة بعد 10 دقائق من بداية المباراة', 'err'); return; }
    var amt = Math.round((Number(state.pAmt) || 0) * 100) / 100;
    if (!(amt >= 1)) { toast('أدخل مبلغاً من ١ USDT وأكثر', 'err'); return; }
    if (state.pBal && state.pBal.guest) { toast('سجّل الدخول أولاً للتوقع', 'err'); return; }
    if (state.pBal && typeof state.pBal.balance === 'number' && amt > state.pBal.balance + 1e-8) { toast('الرصيد المتاح غير كافٍ', 'err'); return; }
    if (!state.pKey) state.pKey = 'pp' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
    state.pBusy = true;
    renderPoolSheet();
    var id = state.pm.m.id;
    http(POOL + '/bet', { method: 'POST', body: JSON.stringify({ matchId: id, pick: state.pPick, amount: amt, requestKey: state.pKey }) })
      .then(function (b) {
        state.pBusy = false; state.pKey = '';
        toast('تم تثبيت توقعك: $' + money(b.bet.amount) + ' على ' + (b.bet.pickLabel || ''), 'ok');
        if (state.pBal) state.pBal.balance = Number(b.balance);
        if (state.pm && state.pm.m.id === id) state.pm.my = [b.bet].concat(state.pm.my || []);
        renderPoolSheet();
        loadPool(); loadPoolBal();
      }).catch(function (e) {
        state.pBusy = false;
        var er = e.body && e.body.error;
        if (er === 'predictions_locked') toast('التوقعات مقفلة بعد 10 دقائق من بداية المباراة', 'err');
        else if (er === 'insufficient_balance') toast('الرصيد المتاح غير كافٍ — اشحن USDT وحاول مرة تانية', 'err');
        else if (er === 'account_not_approved') toast('حسابك لسا بانتظار الموافقة', 'err');
        else if (er === 'amount_too_small') toast('أدخل مبلغاً من ١ USDT وأكثر', 'err');
        else if (er === 'banned' || e.code === 401) toast('سجّل الدخول أولاً للتوقع', 'err');
        else toast('تعذّر تثبيت التوقع — حاول مرة تانية', 'err');
        renderPoolSheet();
        if (state.pm) loadPool();
      });
  }

  /* ------------------------------ الإظهار ------------------------------ */
  function show() {
    if (!root) build();
    if (mounted) return;
    if (!mounted) {
      mounted = true;
      renderDays(); renderChips();
      root.classList.add('on');
      document.documentElement.style.overflow = 'hidden';
      try { history.pushState({ pd: 1 }, ''); pushed = true; } catch (e) { }
      if (state.data && Date.now() - (state.data.asOf || 0) < 60000) { renderChips(); renderList(); loadMe(); loadPool(); }
      else refresh();
      if (state.alerts) { ensureAlerts(); setTimeout(pollMoves, 4000); }
      if (!poolTimer) poolTimer = setInterval(function () { if (!document.hidden && mounted) loadPool(); }, 20000);
    }
  }
  function hide(fromPop) {
    if (!mounted) return;
    mounted = false;
    stopAlerts(); closeSheet(); stopLive(); closeReport();
    if (poolTimer) { clearInterval(poolTimer); poolTimer = null; }
    root.classList.remove('on');
    document.documentElement.style.overflow = '';
    if (pushed && !fromPop) { pushed = false; try { history.back(); } catch (e) { } }
    var cats = document.getElementById('cats');
    if (cats) {
      var btn = cats.querySelector('.cat[data-c="crypto"]');
      var active = cats.querySelector('.cat.active');
      if (btn && active && active.dataset.c === 'predict') btn.click();
    }
  }

  document.addEventListener('visibilitychange', function () {
    if (!mounted) return;
    if (document.hidden) stopAlerts();
    else if (state.alerts) { ensureAlerts(); pollMoves(); }
  });
  window.addEventListener('popstate', function () { if (mounted) { pushed = false; hide(true); } });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && mounted) hide(false); });

  /* ------------------------------ الربط ------------------------------ */
  /* ١) صفحة الأسواق: نستبدل شاشة «قريباً» بطبقة التوقعات */
  function hookMarkets() {
    if (typeof window.renderPredict === 'function' && !window.renderPredict.__pd) {
      window.renderPredict = function () { window.ApexPredict.mount(); };
      window.renderPredict.__pd = true;
    }
  }
  /* ٢) صفحة التداول: زر «توقّع» بالشريط العلوي */
  function hookTrading() {
    var btn = document.querySelector('.tnav-i[data-chart-event="event-19"]');
    if (!btn || btn.__pd) return;
    btn.__pd = true;
    btn.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); window.ApexPredict.mount(); }, true);
  }

  window.ApexPredict = {
    __v: VERSION,
    mount: function () { show(); },
    unmount: function () { if (mounted) hide(false); },
    isMounted: function () { return mounted; },
    open: function () { show(); }
  };

  function boot() {
    hookMarkets();
    hookTrading();
    /* رابط مشاركة: markets.html#pd=<id> بيفتح المباراة نفسها */
    var h = location.hash || '';
    if (h.indexOf('#pd=') === 0 && !state.booted) {
      state.booted = true;
      var id = decodeURIComponent(h.slice(4));
      show();
      if (id) setTimeout(function () { openPool(id, 'home'); }, 260);
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
  setTimeout(boot, 1200);        // احتياط لو تحمّلت الصفحة بعدنا
})();
