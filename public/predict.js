/* ============================================================
   توقّع — توقعات مباريات كرة القدم (ApexPredict)

   • طبقة كاملة فوق صفحة الأسواق: تُفتح من تبويب «توقع» بلا تنقّل ولا تغيير رابط.
   • القائمة: شرائح البطولات + شريط أيام + مباريات اليوم بأسعار ١X٢.
   • المباراة: لوحة أسعار، شارت للسعر، أسواق (النتيجة/الأهداف/النتيجة الدقيقة)،
     شراء نعم/لا، مراكزي، وآخر العمليات — كل العمليات على منصّتك.
   ============================================================ */
(function () {
  'use strict';
  var VERSION = 'prd-2';
  var API = '/api/predict';
  var MAX_DAYS = 7;

  var state = {
    day: todayKey(), league: 'all', data: null, loading: false, err: '',
    m: null, market: 'money', pick: 'home', side: 'yes', amount: 5,
    me: null, tab: 'pos', busy: false, booted: false,
    tbl: null, tblOpen: false, rep: null, repBusy: false,
    alerts: (function () { try { return localStorage.getItem('pd_alerts') !== '0'; } catch (e) { return true; } })(),
    prev: {}, extra: {}, pending: {}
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
    chart: '<svg viewBox="0 0 24 24"><path d="M4 19V5M4 19h16"/><path d="M8 15l3-4 3 2 4-6"/></svg>'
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
            '<p>اختر النتيجة وتداول أسهمها بأسعار تتغيّر مع قوة الفريقين. التسوية تلقائية بعد نهاية المباراة.</p>' +
          '</div>' +
          '<div class="pd-days"></div>' +
          '<div data-list></div>' +
        '</div>' +
        '<div class="pd-sh" data-sheet></div>' +
        '<div class="pd-rep" data-rep></div>' +
      '</div>';
    document.body.appendChild(root);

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
      else if (a === 'day') { state.day = b.dataset.day; state.data = null; renderDays(); load(); }
      else if (a === 'chip') { state.league = b.dataset.id; renderChips(); renderList(); }
      else if (a === 'match') openMatch(b.dataset.id);
      else if (a === 'sheet-close') closeSheet();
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
        state.amount = Number(String(e.target.value).replace(/[^0-9.]/g, '')) || 0;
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

  function rowHtml(m) {
    var sc = m.score;
    var live = m.status === 'live';
    var ft = m.status === 'ft';
    var ph = [m.probs.home, m.probs.draw, m.probs.away];
    var max = Math.max(ph[0], ph[1], ph[2]);
    var cls = function (p) { return p === max ? 'hi' : (p === Math.min(ph[0], ph[1], ph[2]) ? 'lo' : 'md'); };
    var dlabel = state.day === todayKey() ? 'اليوم' : state.day === todayKey(new Date(Date.now() + 864e5)) ? 'غداً' : state.day.slice(5).split('-').reverse().join('/');
    var center = sc ? '<b>' + sc[0] + ' - ' + sc[1] + '</b>' : '<b>' + hhmm(m.kickoff) + '</b>';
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
        '<div class="o ' + cls(ph[0]) + '"><b>' + esc(m.home.short || 'الأول') + '</b><span>' + pctText(ph[0]) + '</span></div>' +
        '<div class="o ' + cls(ph[1]) + '"><b>تعادل</b><span>' + pctText(ph[1]) + '</span></div>' +
        '<div class="o ' + cls(ph[2]) + '"><b>' + esc(m.away.short || 'الثاني') + '</b><span>' + pctText(ph[2]) + '</span></div>' +
      '</div>' +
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
    renderList(); load(); loadMe();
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
    state.m = m; state.market = 'money'; state.pick = 'home'; state.side = 'yes'; state.tblOpen = false; state.tbl = null;
    sheetEl.innerHTML = '<div class="pd-empty" style="padding-top:60px"><div class="e">⏳</div>جارٍ فتح السوق…</div>';
    sheetEl.classList.add('on');
    http(API + '/match/' + encodeURIComponent(id)).then(function (b) {
      state.m = b.match; state.board = b.board; state.history = b.history || [];
      renderSheet();
    }).catch(function () { renderSheet(); });
  }
  function closeSheet() { sheetEl.classList.remove('on'); state.m = null; }

  function chartSvg(hist, pick) {
    var key = pick === 'away' ? 'away' : pick === 'draw' ? 'draw' : 'home';
    var pts = (hist || []).map(function (h) { return h[key]; });
    if (!pts.length) return '';
    if (pts.length === 1) pts = [pts[0], pts[0]];
    var w = 300, h = 96, min = Math.min.apply(null, pts), max = Math.max.apply(null, pts);
    if (max - min < 0.02) { max += 0.01; min -= 0.01; }
    var up = pts[pts.length - 1] >= pts[0];
    var col = up ? '#0ecb81' : '#f6465d';
    var step = w / (pts.length - 1);
    var d = '', area = 'M0,' + h + ' ';
    pts.forEach(function (v, i) {
      var x = i * step;
      var y = h - ((v - min) / (max - min)) * (h - 16) - 8;
      d += (i ? 'L' : 'M') + x.toFixed(1) + ',' + y.toFixed(1) + ' ';
      area += 'L' + x.toFixed(1) + ',' + y.toFixed(1) + ' ';
    });
    area += 'L' + w + ',' + h + ' Z';
    return '<svg viewBox="0 0 ' + w + ' ' + h + '" preserveAspectRatio="none">' +
      '<defs><linearGradient id="pdg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="' + col + '" stop-opacity=".28"/><stop offset="1" stop-color="' + col + '" stop-opacity="0"/></linearGradient></defs>' +
      '<path d="' + area + '" fill="url(#pdg)"/>' +
      '<path d="' + d + '" fill="none" stroke="' + col + '" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/></svg>';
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
        '<div class="pd-ttl"><b>' + esc(m.league) + '</b><span>' + esc(m.home.name) + ' × ' + esc(m.away.name) + '</span></div>' +
      '</div>' +
      '<div class="pd-board">' +
        '<div class="pd-vs">' +
          '<div class="t">' + logoHtml(m.home, 'lg') + '<b>' + esc(m.home.name) + '</b></div>' +
          '<div class="mid"><b>' + (m.score ? m.score[0] + ' - ' + m.score[1] : 'VS') + '</b>' +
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
        '<div class="pd-chart">' +
          (chartSvg(state.history || [], state.pick) || '<div style="height:96px;display:flex;align-items:center;justify-content:center;color:#8b95a5;font-size:11px">يبدأ رسم السعر بعد أول تحديث للسوق</div>') +
          '<div class="cap"><span>سعر السوق</span><span>' + cents(cur.p) + '¢ · ' + esc(m.known ? 'محسوب من جدول الدوري' : 'تقديري') + '</span></div>' +
        '</div>' +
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
    http(API + '/report').then(function (b) {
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
      '<div class="pd-rc big ' + (net >= 0 ? 'up' : 'dn') + '"><span>صافي الربح / الخسارة</span><b>' + (net >= 0 ? '+' : '-') + '$' + money(Math.abs(net)) + '</b><small>تسويات + مبيعات − مشتريات</small></div>' +
      '<div class="pd-rc"><span>إجمالي المشتريات</span><b>$' + money(t.buys) + '</b></div>' +
      '<div class="pd-rc"><span>تسويات مُستلمة</span><b>$' + money(t.settlements) + '</b></div>' +
      '<div class="pd-rc"><span>مبيعات مبكرة</span><b>$' + money(t.sells) + '</b></div>' +
      '<div class="pd-rc"><span>مراكز مفتوحة</span><b>' + (t.open || 0) + '</b><small>تكلفة $' + money(t.openCost) + '</small></div>' +
      '<div class="pd-rc"><span>مراكز مُسوّاة</span><b>' + (t.settled || 0) + '</b><small>من ' + (t.positions || 0) + ' مركز</small></div>' +
      '<div class="pd-rc"><span>نسبة الفوز</span><b>' + (won + lost ? wr + '%' : '—') + '</b><small>' + won + ' ربح · ' + lost + ' خسارة</small></div>';

    var rows = (r && r.rows) || [];
    var tbl = rows.length ? '<div class="pd-rlist">' +
      rows.map(function (x) {
        var st = x.settled ? (x.payout > 0 ? '<span class="pd-st w">ربح</span>' : '<span class="pd-st l">خسارة</span>') : '<span class="pd-st o">مفتوح</span>';
        var pnl = x.settled ? ((x.pnl >= 0 ? '+' : '-') + '$' + money(Math.abs(x.pnl))) : '—';
        return '<div class="pd-rrow"><div class="x"><b>' + esc(x.title) + '</b>' +
          '<small>' + esc(x.pickLabel) + ' · ' + (x.side === 'yes' ? 'نعم' : 'لا') + ' · ' + Number(x.shares || 0).toFixed(1) + ' سهم · $' + money(x.cost) + '</small></div>' +
          '<div class="v"><b class="' + (x.settled ? (x.pnl >= 0 ? 'up' : 'dn') : '') + '">' + pnl + '</b><small>' + st + '</small></div></div>';
      }).join('') + '</div>'
      : '<div class="pd-tbl-empty">ما في مراكز مسجّلة بعد — أول شراء بيظهر هون.</div>';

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
           '<div class="pd-lbl">تفاصيل المراكز (آخر ' + rows.length + ')</div>' + tbl +
           '<div class="pd-hint">التقرير يعتمد على عملياتك المسجّلة على المنصّة: كل شراء يخصم من USDT، وكل تسوية تدفع $١ لكل سهم صحيح. الأرقام لا تشمل مراكز مفتوحة لم تُسوَّ بعد.</div>') +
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
      lines.push([x.title, x.pickLabel, x.side === 'yes' ? 'نعم' : 'لا', Number(x.shares || 0).toFixed(2), Number(x.cost || 0).toFixed(2), x.settled ? 'مُسوّى' : 'مفتوح', Number(x.payout || 0).toFixed(2), x.settled ? Number(x.pnl || 0).toFixed(2) : '']);
    });
    lines.push([]);
    lines.push(['إجمالي المشتريات', Number(t.buys || 0).toFixed(2)]);
    lines.push(['المبيعات', Number(t.sells || 0).toFixed(2)]);
    lines.push(['التسويات', Number(t.settlements || 0).toFixed(2)]);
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
      if (state.data && Date.now() - (state.data.asOf || 0) < 60000) { renderChips(); renderList(); loadMe(); }
      else refresh();
      if (state.alerts) { ensureAlerts(); setTimeout(pollMoves, 4000); }
    }
  }
  function hide(fromPop) {
    if (!mounted) return;
    mounted = false;
    stopAlerts(); closeSheet(); closeReport();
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
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
  setTimeout(boot, 1200);        // احتياط لو تحمّلت الصفحة بعدنا
})();
