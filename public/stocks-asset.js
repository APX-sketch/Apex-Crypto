/* ============================================================================
   Apex — صفحة السهم الكاملة (تداول الأسهم) داخل markets.html
   ----------------------------------------------------------------------------
   تُفتح عند الضغط على أي سهم في تبويب «التمويل التقليدي»، وتحتوي كامل التفاصيل:
   السعر وإحصاءات الجلسة، أفضل عرض/طلب من دفتر أوامر المنصة، نموذج شراء/بيع
   (سوق أو محدد) مربوط بمحفظة المنصة (USDT + حيازات الأسهم)، تبويبات الطلبات
   والصفقات والحيازات، ورسم بياني للشموع قابل للسحب والتكبير مع تحميل الأقدم.

   لا تُنشئ أي رصيد محلي: كل الأرقام من /api/stocks/account المربوط بـ store.
   ============================================================================ */
(function () {
  'use strict';

  var VERSION = 'stx-1';
  if (window.ApexStockAsset && window.ApexStockAsset.__v === VERSION) return;

  var TOKEN_KEYS = ['apex_token', 'token', 'auth_token', 'apex_user_token'];
  var BAR_LIMIT = 500, MAX_BARS = 6000, REFRESH_MS = 30000, SLOW_MS = 30000;
  var INTERVALS = [['1m', '1د'], ['5m', '5د'], ['15m', '15د'], ['1h', '1س'], ['4h', '4س'], ['1d', 'يوم']];

  var S = {
    open: false, item: null, symbol: '', code: '', name: '', market: 'us',
    quote: null, depth: null, account: null, orders: [], history: [], trades: [],
    tab: 'open', side: 'buy', type: 'market',
    price: 0, qty: 0, total: 0,
    guest: false, busy: false, booted: false,
    bars: [], interval: '1h', more: true, loadingBars: false,
    view: { start: 0, end: 0 }, chartOpen: false, drag: null, hover: null, pinch: null,
    last: null, fastTimer: null, slowTimer: null, chartTimer: null, err: '',
  };

  var root, els = {}, cv, ctx, cw = 320, ch = 300, ma7 = [], ma25 = [];

  /* ------------------------------ أدوات ------------------------------ */
  function token() {
    for (var i = 0; i < TOKEN_KEYS.length; i++) {
      try { var v = localStorage.getItem(TOKEN_KEYS[i]); if (v) return v; } catch (e) {}
    }
    try {
      var raw = localStorage.getItem('skygo_session');
      if (raw) { var s = JSON.parse(raw); if (s && s.token) return s.token; }
    } catch (e) {}
    return '';
  }

  function api(path, opts) {
    opts = opts || {};
    var headers = { Accept: 'application/json' };
    if (opts.body) headers['Content-Type'] = 'application/json';
    var t = token();
    if (t) headers.Authorization = 'Bearer ' + t;
    return fetch(path, {
      method: opts.method || 'GET',
      headers: headers,
      credentials: 'same-origin',
      cache: 'no-store',
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (body) {
        if (res.status === 401) { var e1 = new Error('unauthorized'); e1.code = 401; throw e1; }
        if (!res.ok || body.ok === false) {
          var e2 = new Error((body && body.error) || ('http_' + res.status));
          e2.code = res.status;
          throw e2;
        }
        return body;
      });
    });
  }

  function num(v) { var n = Number(v); return Number.isFinite(n) ? n : 0; }
  function nf(n, d) {
    var v = num(n);
    var dec = d == null ? (Math.abs(v) >= 1000 ? 2 : Math.abs(v) >= 1 ? 2 : 4) : d;
    return v.toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec });
  }
  function money(n) { return nf(n, 2) + ' USDT'; }
  function pctTxt(n) { var v = num(n); return (v > 0 ? '+' : '') + v.toFixed(2) + '%'; }
  function dirOf(n) { var v = num(n); return v > 0 ? 'up' : v < 0 ? 'dn' : 'eq'; }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; }); }
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function monogram(code) { var c = String(code || '?').replace(/[^A-Z0-9]/g, ''); return c.slice(0, 2) || '?'; }
  function logoUrl(code, mkt) { return '/api/stocks/logo?code=' + encodeURIComponent(code) + (mkt === 'hk' ? '&market=hk' : ''); }

  function toast(msg, kind) {
    var t = els.toast;
    if (!t) return;
    t.textContent = msg;
    t.className = 'stx-toast on' + (kind ? ' ' + kind : '');
    clearTimeout(t._h);
    t._h = setTimeout(function () { t.className = 'stx-toast' + (kind ? ' ' + kind : ''); }, 2600);
  }

  var ERRORS = {
    insufficient_balance: 'الرصيد غير كافٍ في محفظتك',
    insufficient_position: 'لا تملك أسهمًا كافية للبيع',
    min_notional: 'الحد الأدنى لقيمة الطلب 1 USDT',
    too_large: 'قيمة الطلب تتجاوز الحد المسموح',
    price_unavailable: 'تعذّر جلب السعر الآن، أعد المحاولة',
    too_many_open_orders: 'وصلت للحد الأقصى من الأوامر المفتوحة (100)',
    bad_qty: 'أدخل كمية صحيحة',
    bad_price: 'أدخل سعرًا صحيحًا',
    bad_symbol: 'رمز السهم غير صالح',
    order_failed: 'تعذّر تنفيذ الطلب، حاول ثانية',
    account_unavailable: 'تعذّر تحميل المحفظة الآن',
  };
  function errTxt(code) { return ERRORS[code] || 'تعذّر إتمام العملية، حاول ثانية'; }

  /* ------------------------------ البناء ------------------------------ */
  function build() {
    if (root) return;
    root = document.createElement('div');
    root.className = 'stx';
    root.id = 'stxRoot';
    root.setAttribute('dir', 'rtl');
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-label', 'صفحة السهم');
    root.innerHTML =
      '<div class="stx-top">' +
        '<button class="stx-ic" type="button" data-close aria-label="رجوع">' +
          '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6"/></svg>' +
        '</button>' +
        '<div class="stx-title">' +
          '<span class="stx-mono" data-mono>--</span>' +
          '<div><b data-code>--</b><span data-name>—</span></div>' +
        '</div>' +

      '</div>' +
      '<div class="stx-body">' +
        '<section class="stx-head">' +
          '<div class="stx-prices">' +
            '<b class="stx-px" data-px>—</b>' +
            '<span class="stx-chg eq" data-chg>—</span>' +
          '</div>' +
          '<div class="stx-stats">' +
            '<div><span>أعلى 24س</span><b data-high>—</b></div>' +
            '<div><span>أدنى 24س</span><b data-low>—</b></div>' +
            '<div><span>حجم التداول</span><b data-vol>—</b></div>' +
            '<div><span>قيمة التداول</span><b data-qvol>—</b></div>' +
          '</div>' +
        '</section>' +
        '<section class="stx-block stx-book">' +
          '<div class="stx-book-row">' +
            '<div class="stx-side bid"><span>أفضل عرض</span><b data-bid>—</b><i data-bidq>—</i></div>' +
            '<div class="stx-mid"><b data-last>—</b><span data-spread>—</span></div>' +
            '<div class="stx-side ask"><span>أفضل طلب</span><b data-ask>—</b><i data-askq>—</i></div>' +
          '</div>' +
          '<div class="stx-bar"><i data-ratio style="width:50%"></i></div>' +
          '<div class="stx-book-empty" data-booknote>دفتر أوامر المنصة — لا توجد أوامر معلّقة</div>' +
        '</section>' +
        '<section class="stx-block stx-order">' +
          '<div class="stx-obody">' +
          '<div class="stx-seg">' +
            '<button type="button" data-side="buy" class="on">شراء</button>' +
            '<button type="button" data-side="sell">بيع</button>' +
          '</div>' +
          '<div class="stx-type">' +
            '<button type="button" data-type="market" class="on">طلب السوق</button>' +
            '<button type="button" data-type="limit">أمر محدد</button>' +
          '</div>' +
          '<label class="stx-field" data-pricerow hidden><span>السعر</span>' +
            '<input data-price type="text" inputmode="decimal" autocomplete="off" placeholder="0.00">' +
          '</label>' +
          '<label class="stx-field"><span>الكمية</span>' +
            '<input data-qty type="text" inputmode="decimal" autocomplete="off" placeholder="0">' +
          '</label>' +
          '<div class="stx-pct">' +
            '<button type="button" data-p="0.25">25%</button>' +
            '<button type="button" data-p="0.5">50%</button>' +
            '<button type="button" data-p="0.75">75%</button>' +
            '<button type="button" data-p="1">100%</button>' +
          '</div>' +
          '<label class="stx-field"><span>الإجمالي</span>' +
            '<input data-total type="text" inputmode="decimal" autocomplete="off" placeholder="0.00">' +
          '</label>' +
          '<div class="stx-pay">' +
            '<div class="line"><span>الدفع من</span><b>المحفظة · USDT</b></div>' +
            '<div class="line"><span>المتاح</span><b class="bal" data-avail>—</b><em class="lock" data-lock hidden></em></div>' +
          '</div>' +
          '<button class="stx-cta" type="button" data-submit>شراء</button>' +
          '<p class="stx-note" data-note>العمولة 0.10% تُحسب على السيرفر · التنفيذ داخل محفظة المنصة</p>' +
          '</div>' +
          '<div class="stx-guest" hidden>' +
            '<div class="ic">' +
              '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="10" width="16" height="10" rx="2.5"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg>' +
            '</div>' +
            '<p data-guestmsg>سجّل الدخول لعرض رصيد محفظتك والشراء والبيع</p>' +
            '<button type="button" data-login>تسجيل الدخول</button>' +
            '<span class="hint">نفس حساب المنصّة ومحفظتها — بلا محفظة منفصلة</span>' +
          '</div>' +
        '</section>' +
        '<section class="stx-block stx-tabs">' +
          '<div class="stx-tabbar">' +
            '<button type="button" data-tab="open" class="on">الطلبات المفتوحة <i data-c-open>0</i></button>' +
            '<button type="button" data-tab="trades">الصفقات <i data-c-trades>0</i></button>' +
            '<button type="button" data-tab="hold">حيازاتي <i data-c-hold>0</i></button>' +
          '</div>' +
          '<div class="stx-pane" data-pane></div>' +
        '</section>' +
        '<section class="stx-block stx-chart" data-chart>' +
          '<button class="stx-chart-h" type="button" data-charttoggle>الرسم البياني <b data-chartcode>—</b>' +
            '<i><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg></i></button>' +
          '<div class="stx-chart-body">' +
            '<div class="stx-ints" data-ints></div>' +
            '<div class="stx-cv"><canvas></canvas><div class="ld" data-ld hidden>جارٍ التحميل…</div></div>' +
            '<div class="stx-chart-foot">اسحب للتحريك · قرّب بإصبعين أو بعجلة الفأرة · اسحب يمينًا لتحميل شموع أقدم</div>' +
          '</div>' +
        '</section>' +
      '</div>' +
      '<div class="stx-toast" data-toast></div>';

    document.body.appendChild(root);

    els.code = root.querySelector('[data-code]');
    els.name = root.querySelector('[data-name]');
    els.mono = root.querySelector('[data-mono]');
    els.px = root.querySelector('[data-px]');
    els.chg = root.querySelector('[data-chg]');
    els.high = root.querySelector('[data-high]');
    els.low = root.querySelector('[data-low]');
    els.vol = root.querySelector('[data-vol]');
    els.qvol = root.querySelector('[data-qvol]');
    els.bid = root.querySelector('[data-bid]');
    els.bidq = root.querySelector('[data-bidq]');
    els.ask = root.querySelector('[data-ask]');
    els.askq = root.querySelector('[data-askq]');
    els.last = root.querySelector('[data-last]');
    els.spread = root.querySelector('[data-spread]');
    els.ratio = root.querySelector('[data-ratio]');
    els.booknote = root.querySelector('[data-booknote]');
    els.priceRow = root.querySelector('[data-pricerow]');
    els.price = root.querySelector('[data-price]');
    els.qty = root.querySelector('[data-qty]');
    els.total = root.querySelector('[data-total]');
    els.avail = root.querySelector('[data-avail]');
    els.lock = root.querySelector('[data-lock]');
    els.submit = root.querySelector('[data-submit]');
    els.note = root.querySelector('[data-note]');
    els.pane = root.querySelector('[data-pane]');
    els.chart = root.querySelector('[data-chart]');
    els.chartCode = root.querySelector('[data-chartcode]');
    els.ints = root.querySelector('[data-ints]');
    els.ld = root.querySelector('[data-ld]');
    els.toast = root.querySelector('[data-toast]');
    els.cOpen = root.querySelector('[data-c-open]');
    els.cTrades = root.querySelector('[data-c-trades]');
    els.cHold = root.querySelector('[data-c-hold]');

    cv = root.querySelector('canvas');
    ctx = cv.getContext('2d');

    bindUi();
    buildIntervals();
  }

  function buildIntervals() {
    els.ints.innerHTML = INTERVALS.map(function (it) {
      return '<button type="button" data-i="' + it[0] + '"' + (it[0] === S.interval ? ' class="on"' : '') + '>' + it[1] + '</button>';
    }).join('');
  }

  function bindUi() {
    root.addEventListener('click', function (e) { if (e.target === root) close(); });
    root.querySelector('[data-close]').addEventListener('click', close);

    root.querySelector('.stx-seg').addEventListener('click', function (e) {
      var b = e.target.closest('[data-side]');
      if (!b) return;
      S.side = b.dataset.side === 'sell' ? 'sell' : 'buy';
      Array.prototype.forEach.call(root.querySelectorAll('.stx-seg [data-side]'), function (x) { x.classList.toggle('on', x === b); });
      paintForm();
    });

    root.querySelector('.stx-type').addEventListener('click', function (e) {
      var b = e.target.closest('[data-type]');
      if (!b) return;
      S.type = b.dataset.type === 'limit' ? 'limit' : 'market';
      Array.prototype.forEach.call(root.querySelectorAll('.stx-type [data-type]'), function (x) { x.classList.toggle('on', x === b); });
      if (S.type === 'limit' && !S.price) S.price = num(S.last);
      paintForm();
      syncInputs();
    });

    els.price.addEventListener('input', function () {
      S.price = num(els.price.value);
      S.qty = S.price > 0 ? num((S.total / S.price).toFixed(6)) : 0;
      if (S.qty > 0) els.qty.value = trimNum(S.qty);
      S.total = S.price > 0 ? Number((S.qty * S.price).toFixed(2)) : 0;
      if (S.total > 0) els.total.value = S.total.toFixed(2);
      paintCta();
    });
    els.qty.addEventListener('input', function () {
      S.qty = num(els.qty.value);
      var p = effPrice();
      S.total = p > 0 ? Number((S.qty * p).toFixed(2)) : 0;
      els.total.value = S.total > 0 ? S.total.toFixed(2) : '';
      paintCta();
    });
    els.total.addEventListener('input', function () {
      S.total = num(els.total.value);
      var p = effPrice();
      S.qty = p > 0 ? Number((S.total / p).toFixed(6)) : 0;
      els.qty.value = S.qty > 0 ? trimNum(S.qty) : '';
      paintCta();
    });

    root.querySelector('.stx-pct').addEventListener('click', function (e) {
      var b = e.target.closest('[data-p]');
      if (!b) return;
      applyPercent(num(b.dataset.p));
    });

    els.submit.addEventListener('click', function () {
      if (S.guest) { goLogin(); return; }
      submit();
    });

    root.querySelector('.stx-tabbar').addEventListener('click', function (e) {
      var b = e.target.closest('[data-tab]');
      if (!b) return;
      S.tab = b.dataset.tab;
      Array.prototype.forEach.call(root.querySelectorAll('.stx-tabbar [data-tab]'), function (x) { x.classList.toggle('on', x === b); });
      paintPane();
    });

    els.pane.addEventListener('click', function (e) {
      var c = e.target.closest('[data-cancel]');
      if (c) { cancelOrder(c.dataset.cancel); return; }
      var g = e.target.closest('[data-act]');
      if (!g) return;
      if (g.dataset.act === 'explore') close();
      if (g.dataset.act === 'buynow') { root.querySelector('.stx-order').scrollIntoView({ behavior: 'smooth', block: 'center' }); els.qty.focus(); }
    });

    root.querySelector('[data-charttoggle]').addEventListener('click', function () {
      S.chartOpen = !S.chartOpen;
      els.chart.classList.toggle('open', S.chartOpen);
      if (S.chartOpen) {
        requestAnimationFrame(function () {
          setupCanvas(); draw();
          if (!S.bars.length) loadBars(null);
          setTimeout(function () {
            try {
              var body = root.querySelector('.stx-body');
              var cr = els.chart.getBoundingClientRect();
              var br = body.getBoundingClientRect();
              body.scrollTo({ top: Math.max(0, body.scrollTop + (cr.top - br.top) - 8), behavior: 'smooth' });
            } catch (e) {}
          }, 90);
        });
      }
    });

    els.ints.addEventListener('click', function (e) {
      var b = e.target.closest('[data-i]');
      if (!b) return;
      S.interval = b.dataset.i;
      Array.prototype.forEach.call(els.ints.querySelectorAll('button'), function (x) { x.classList.toggle('on', x === b); });
      S.bars = []; S.more = true; S.view = { start: 0, end: 0 };
      loadBars(null);
    });

    root.querySelector('[data-login]').addEventListener('click', goLogin);
    document.addEventListener('visibilitychange', function () {
      if (!S.open) return;
      if (document.hidden) stopTimers();
      else { loadDepth(); if (!S.guest && !S.authPending) loadAccount(); startTimers(); }
    });
    window.addEventListener('resize', onResize);
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && S.open) close(); });
    bindChart();
  }

  function onResize() {
    clearTimeout(onResize._h);
    onResize._h = setTimeout(function () { if (S.open && S.chartOpen) { setupCanvas(); draw(); } }, 120);
  }

  function trimNum(n) {
    var s = String(Number(n));
    return s.indexOf('e') >= 0 ? Number(n).toFixed(6) : s;
  }
  function effPrice() {
    if (S.type === 'limit' && S.price > 0) return S.price;
    return num(S.last);
  }
  function goLogin() {
    var next = location.pathname.indexOf('markets') >= 0 ? 'markets.html' : location.pathname.replace(/^\//, '');
    location.href = 'login.html?next=' + encodeURIComponent(next || 'markets.html');
  }

  /* ------------------------------ فتح/إغلاق ------------------------------ */
  function open(item, opts) {
    build();
    opts = opts || {};
    if (!item) return;
    S.item = item;
    S.symbol = String(item.symbol || (item.code + 'USDT')).toUpperCase();
    S.code = String(item.code || S.symbol.replace(/USDT$/, '')).toUpperCase();
    S.name = item.name || '';
    S.market = (item.market || 'us').toLowerCase() === 'hk' ? 'hk' : 'us';
    S.orders = []; S.history = []; S.trades = []; S.account = null; S.depth = null;
    S.bars = []; S.more = true; S.view = { start: 0, end: 0 };
    S.side = 'buy'; S.type = 'market'; S.price = 0; S.qty = 0; S.total = 0;
    S.tab = 'open'; S.guest = false; S.authPending = true; S.busy = false; S.err = '';
    S.last = opts.quote ? num(opts.quote.price) : null;

    els.code.textContent = S.code;
    els.name.textContent = S.name + (S.market === 'hk' ? ' · HK' : ' · US');
    els.chartCode.textContent = S.code;
    els.mono.textContent = monogram(S.code);
    var titleWrap = root.querySelector('.stx-title');
    var old = titleWrap.querySelector('img');
    if (old) old.remove();
    var img = document.createElement('img');
    img.alt = S.code;
    img.src = logoUrl(S.code, S.market);
    img.onerror = function () { img.remove(); els.mono.hidden = false; };
    els.mono.hidden = true;
    titleWrap.insertBefore(img, els.mono);

    Array.prototype.forEach.call(root.querySelectorAll('.stx-seg [data-side]'), function (x) { x.classList.toggle('on', x.dataset.side === 'buy'); });
    Array.prototype.forEach.call(root.querySelectorAll('.stx-type [data-type]'), function (x) { x.classList.toggle('on', x.dataset.type === 'market'); });
    Array.prototype.forEach.call(root.querySelectorAll('.stx-tabbar [data-tab]'), function (x) { x.classList.toggle('on', x.dataset.tab === 'open'); });
    els.priceRow.hidden = true;
    els.price.value = ''; els.qty.value = ''; els.total.value = '';

    if (opts.quote) paintQuote(opts.quote);
    paintPane();
    paintForm();
    root.classList.add('on');
    document.body.classList.add('stx-lock');
    S.open = true;
    if (history && history.pushState) { try { history.pushState({ stx: 1 }, ''); } catch (e) {} }

    loadAll();
    startTimers();
    if (S.chartOpen) requestAnimationFrame(function () { setupCanvas(); draw(); });
  }

  function close() {
    if (!root) return;
    root.classList.remove('on');
    document.body.classList.remove('stx-lock');
    S.open = false;
    stopTimers();
    if (history && history.state && history.state.stx) { try { history.back(); } catch (e) {} }
  }

  window.addEventListener('popstate', function () {
    if (S.open) {
      root.classList.remove('on');
      document.body.classList.remove('stx-lock');
      S.open = false;
      stopTimers();
    }
  });

  function startTimers() {
    stopTimers();
    S.fastTimer = setInterval(function () {
      if (!S.open || document.hidden) return;
      loadDepth();
    }, REFRESH_MS);
    S.slowTimer = setInterval(function () {
      if (!S.open || document.hidden) return;
      if (!S.guest) { loadAccount(); loadOrders(); loadTrades(); }
    }, SLOW_MS);
    S.chartTimer = setInterval(function () { if (S.open && S.chartOpen && !document.hidden) loadBars(null, true); }, 60000);
  }
  function stopTimers() {
    [S.fastTimer, S.slowTimer, S.chartTimer].forEach(function (t) { if (t) clearInterval(t); });
    S.fastTimer = S.slowTimer = S.chartTimer = null;
  }

  /* ------------------------------ البيانات ------------------------------ */
  function loadAll() {
    loadDepth();
    loadBars(null);
    paintAuth();
    checkAuth();
  }

  /* التحقق من الجلسة قبل عرض أي شراء/بيع: /api/wallet/me خفيف بلا أسعار. */
  function checkAuth() {
    return api('/api/wallet/me').then(function () {
      S.authPending = false;
      S.guest = false;
      paintAuth();
      loadAccount(); loadOrders(); loadTrades();
    }).catch(function (e) {
      S.authPending = false;
      S.guest = e.code === 401;
      paintAuth();
      if (!S.guest) loadAccount();
    });
  }

  function paintAuth() {
    if (!root) return;
    var sec = root.querySelector('.stx-order');
    var g = root.querySelector('.stx-guest');
    if (!sec || !g) return;
    var pending = !!S.authPending;
    var locked = pending || S.guest;
    sec.classList.toggle('is-guest', locked);
    g.hidden = !locked;
    var msg = g.querySelector('[data-guestmsg]');
    var btn = g.querySelector('[data-login]');
    if (pending) {
      msg.textContent = 'جارٍ التحقق من تسجيل الدخول…';
      btn.hidden = true;
    } else {
      msg.textContent = 'سجّل الدخول لعرض رصيد محفظتك والشراء والبيع';
      btn.hidden = false;
    }
    paintAvail();
  }

  function loadDepth() {
    if (!S.symbol) return;
    return api('/api/stocks/depth?symbol=' + encodeURIComponent(S.symbol)).then(function (body) {
      S.depth = body;
      if (body.last) S.last = num(body.last);
      paintQuote({
        price: body.last, changePct: body.changePct, high: body.high, low: body.low,
        volume: body.volume, quoteVolume: body.quoteVolume,
      });
      paintBook();
      paintCta();
    }).catch(function () {});
  }

  function loadAccount() {
    return api('/api/stocks/account').then(function (body) {
      S.account = body;
      S.guest = false;
      paintAccount();
      paintPane();
      paintCta();
    }).catch(function (e) {
      if (e.code === 401) { S.guest = true; paintGuest(); }
    });
  }

  function loadOrders() {
    return api('/api/stocks/orders?status=open').then(function (body) {
      S.orders = body.orders || [];
      paintPane();
    }).catch(function (e) { if (e.code === 401) { S.guest = true; paintGuest(); } });
  }

  function loadHistory() {
    return api('/api/stocks/orders?status=history').then(function (body) {
      S.history = body.orders || [];
      paintPane();
    }).catch(function () {});
  }

  function loadTrades() {
    return api('/api/stocks/trades').then(function (body) {
      S.trades = body.trades || [];
      paintPane();
    }).catch(function () {});
  }

  /* ------------------------------ الطلاء ------------------------------ */
  function paintQuote(q) {
    if (!q) return;
    var price = q.price != null ? num(q.price) : null;
    var prevPx = S.last;
    if (price != null) S.last = price;
    if (price == null) { els.px.textContent = '—'; return; }
    els.px.textContent = nf(price);
    if (prevPx != null && price !== prevPx) flashPx(els.px, price > prevPx ? 1 : -1);
    if (prevPx != null && price !== prevPx && els.last) flashPx(els.last, price > prevPx ? 1 : -1);
    var pct = q.changePct;
    els.chg.textContent = pct == null ? '—' : pctTxt(pct);
    els.chg.className = 'stx-chg ' + (pct == null ? 'eq' : dirOf(pct));

    els.high.textContent = q.high ? nf(q.high) : '—';
    els.low.textContent = q.low ? nf(q.low) : '—';
    els.vol.textContent = q.volume ? nf(q.volume, 0) : '—';
    els.qvol.textContent = q.quoteVolume ? nf(q.quoteVolume, 0) : '—';
    els.last.textContent = nf(price);
  }

  /* وميض السعر: أخضر عند الصعود وأحمر عند الهبوط ثم يعود أبيض — نفس سلوك المنصّات العالمية */
  function flashPx(el, move) {
    if (!el) return;
    el.classList.remove('fu', 'fd');
    void el.offsetWidth;
    el.classList.add(move > 0 ? 'fu' : 'fd');
  }

  function paintBook() {
    var d = S.depth;
    if (!d) return;
    var b = d.bids && d.bids[0], a = d.asks && d.asks[0];
    els.bid.textContent = b ? nf(b.price) : '—';
    els.bidq.textContent = b ? nf(b.qty, 2) + ' · ' + b.orders + ' أمر' : '—';
    els.ask.textContent = a ? nf(a.price) : '—';
    els.askq.textContent = a ? nf(a.qty, 2) + ' · ' + a.orders + ' أمر' : '—';
    var sp = d.spreadPct;
    var bar = els.ratio.parentNode;
    if (d.empty) {
      if (d.last) {
        els.bid.textContent = nf(d.last);
        els.ask.textContent = nf(d.last);
        els.bidq.textContent = 'سعر السوق';
        els.askq.textContent = 'سعر السوق';
      }
      els.spread.textContent = '—';
      bar.style.display = 'none';
    } else {
      els.spread.textContent = sp == null ? 'دفتر المنصة' : 'فرق ' + num(sp).toFixed(2) + '%';
      var bq = b ? num(b.qty) : 0, aq = a ? num(a.qty) : 0;
      var w = bq + aq > 0 ? (bq / (bq + aq)) * 100 : 50;
      els.ratio.style.width = clamp(w, 3, 97) + '%';
      bar.style.display = '';
    }
    els.booknote.textContent = d.empty
      ? 'دفتر أوامر المنصة — لا توجد أوامر معلّقة، التنفيذ بسعر السوق'
      : 'أفضل عرض/طلب من أوامر مستخدمي المنصة (مُجمّعة بالسعر)';
  }

  function paintAvail() {
    if (S.guest) { els.avail.textContent = '—'; return; }
    if (S.side === 'sell') {
      if (els.lock) els.lock.hidden = true;
      var h = holdingFor(S.code);
      els.avail.textContent = h ? nf(h.available, 6) + ' ' + S.code : '0 ' + S.code;
      return;
    }
    if (els.lock) els.lock.hidden = true;
    var a = S.account;
    if (!a) { els.avail.textContent = '—'; return; }
    els.avail.textContent = nf(a.cash.available, 2);
    if (a.cash.locked > 0 && els.lock) {
      els.lock.innerHTML = 'محجوز <span dir="ltr">' + nf(a.cash.locked, 2) + '</span>';
      els.lock.hidden = false;
    }
  }

  function paintAccount() {
    if (!S.account) return;
    paintAvail();
    paintPane();
  }

  function paintForm() {
    var sell = S.side === 'sell';
    paintAvail();
    els.submit.className = 'stx-cta' + (S.guest ? ' guest' : sell ? ' sell' : '');
    els.note.textContent = S.type === 'limit'
      ? 'الأمر المحدّد يُعلَّق دون خصم، ويُحجز المبلغ حتى التنفيذ أو الإلغاء · عمولة 0.10%'
      : 'التنفيذ الفوري بسعر السوق على السيرفر · عمولة 0.10%';
    paintCta();
  }

  function paintCta() {
    if (!els.submit) return;
    if (S.authPending) { els.submit.textContent = 'جارٍ التحقق…'; els.submit.disabled = true; return; }
    if (S.guest) {
      els.submit.textContent = 'تسجيل الدخول للمتابعة';
      els.submit.disabled = false;
      return;
    }
    if (S.busy) { els.submit.textContent = 'جارٍ التنفيذ…'; els.submit.disabled = true; return; }
    var sell = S.side === 'sell';
    var label = (sell ? 'بيع ' : 'شراء ') + S.code;
    if (S.total > 0) label += ' · ' + nf(S.total, 2) + ' USDT';
    els.submit.textContent = label;
    var okQty = S.qty > 0 && (S.type !== 'limit' || S.price > 0) && S.last != null;
    els.submit.disabled = !okQty;
    els.submit.className = 'stx-cta' + (sell ? ' sell' : '');
  }

  function paintGuest() {
    paintAuth();
    paintPane();
  }

  function syncInputs() {
    els.priceRow.hidden = S.type !== 'limit';
    if (S.type === 'limit' && S.price > 0) els.price.value = nf(S.price, 2).replace(/,/g, '');
    els.qty.value = S.qty > 0 ? trimNum(S.qty) : '';
    els.total.value = S.total > 0 ? S.total.toFixed(2) : '';
  }

  function applyPercent(p) {
    if (S.guest) return;
    var price = effPrice();
    if (!(price > 0)) { toast('انتظر وصول السعر', 'err'); return; }
    if (S.side === 'buy') {
      var cash = S.account ? num(S.account.cash.available) : 0;
      var usable = cash * p;
      var shares = usable / (price * 1.001);
      S.qty = Math.floor(shares * 1e6) / 1e6;
    } else {
      var row = holdingFor(S.code);
      var avail = row ? num(row.available) : 0;
      S.qty = Math.floor(avail * p * 1e6) / 1e6;
    }
    S.total = S.qty > 0 ? Number((S.qty * price).toFixed(2)) : 0;
    syncInputs();
    paintCta();
  }

  function holdingFor(code) {
    if (!S.account) return null;
    for (var i = 0; i < S.account.holdings.length; i++) if (S.account.holdings[i].code === code) return S.account.holdings[i];
    return null;
  }

  /* ------------------------------ التبويبات ------------------------------ */
  function paintPane() {
    if (!els.pane) return;
    var open = S.orders || [];
    var hold = (S.account && S.account.holdings) || [];
    els.cOpen.textContent = open.length;
    els.cTrades.textContent = (S.trades || []).length;
    els.cHold.textContent = hold.length;

    if (S.tab === 'open') {
      if (S.guest) { els.pane.innerHTML = guestPane(); return; }
      if (!open.length) { els.pane.innerHTML = emptyPane('لا توجد طلبات مفتوحة'); return; }
      els.pane.innerHTML = open.map(function (o) {
        var tag = o.side === 'sell' ? 'بيع' : 'شراء';
        return '<div class="stx-row">' +
          '<span class="tag' + (o.side === 'sell' ? ' sell' : '') + '">' + tag + '</span>' +
          '<div><div class="t1">' + esc(o.code) + ' · ' + (o.type === 'limit' ? 'أمر محدد' : 'سوق') + '</div>' +
          '<div class="t2">' + nf(o.price) + ' × ' + nf(o.qty, 6) + '</div></div>' +
          '<div class="t3">' + (o.type === 'limit' ? nf(o.price * o.qty, 2) : nf(o.notional, 2)) + '<small>USDT</small></div>' +
          '<button class="stx-cancel" type="button" data-cancel="' + esc(o.id) + '">إلغاء</button>' +
          '</div>';
      }).join('');
      return;
    }

    if (S.tab === 'trades') {
      if (S.guest) { els.pane.innerHTML = guestPane(); return; }
      var list = (S.trades || []).slice(0, 40);
      if (!list.length) { els.pane.innerHTML = emptyPane('لا توجد صفقات بعد'); return; }
      els.pane.innerHTML = list.map(function (t) {
        return '<div class="stx-row">' +
          '<span class="tag' + (t.side === 'sell' ? ' sell' : '') + '">' + (t.side === 'sell' ? 'بيع' : 'شراء') + '</span>' +
          '<div><div class="t1">' + esc(t.code) + ' · ' + nf(t.price) + '</div>' +
          '<div class="t2">' + timeTxt(t.at) + '</div></div>' +
          '<div class="t3">' + nf(t.qty, 6) + '<small>' + nf(t.value, 2) + ' USDT</small></div>' +
          '</div>';
      }).join('');
      return;
    }

    if (S.guest) { els.pane.innerHTML = guestPane(); return; }
    if (!hold.length) { els.pane.innerHTML = emptyPane('لا تملك أي أسهم بعد'); return; }
    els.pane.innerHTML = hold.map(function (h) {
      var cls = h.pnl == null ? '' : h.pnl >= 0 ? ' up' : ' dn';
      return '<div class="stx-row">' +
        '<span class="tag">' + esc(h.code) + '</span>' +
        '<div><div class="t1">' + nf(h.qty, 6) + ' سهم</div>' +
        '<div class="t2">متوسط ' + nf(h.avg) + (h.locked > 0 ? ' · محجوز ' + nf(h.locked, 4) : '') + '</div></div>' +
        '<div class="t3">' + (h.value == null ? '—' : nf(h.value, 2)) + ' USDT' +
        '<small class="stx-pnl' + cls + '">' + (h.pnl == null ? '—' : (h.pnl > 0 ? '+' : '') + nf(h.pnl, 2)) + '</small></div>' +
        '</div>';
    }).join('');
  }

  function emptyPane(text) {
    return '<div class="stx-empty"><div class="ic">▤</div><p>' + esc(text) + '</p>' +
      '<button type="button" data-act="explore">استكشاف الأسهم</button></div>';
  }
  function guestPane() {
    return '<div class="stx-empty"><div class="ic">⌘</div><p>سجّل الدخول لعرض طلباتك وحيازاتك في محفظتك</p>' +
      '<button type="button" data-act="explore">رجوع</button></div>';
  }

  function timeTxt(ts) {
    if (!ts) return '—';
    var d = new Date(Number(ts));
    function p(n) { return n < 10 ? '0' + n : String(n); }
    return p(d.getDate()) + '/' + p(d.getMonth() + 1) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  /* ------------------------------ تنفيذ ------------------------------ */
  function submit() {
    if (S.busy) return;
    var price = S.type === 'limit' ? S.price : num(S.last);
    if (!(S.qty > 0)) { toast('أدخل الكمية أولًا', 'err'); els.qty.focus(); return; }
    if (S.type === 'limit' && !(price > 0)) { toast('أدخل سعر الأمر', 'err'); els.price.focus(); return; }
    if (!(price > 0)) { toast('تعذّر جلب السعر الآن', 'err'); return; }

    S.busy = true;
    paintCta();
    var key = S.code + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
    api('/api/stocks/orders', {
      method: 'POST',
      body: {
        symbol: S.symbol, code: S.code, market: S.market, name: S.name,
        side: S.side, type: S.type, qty: S.qty,
        price: S.type === 'limit' ? price : undefined,
        requestKey: key,
      },
    }).then(function (body) {
      S.busy = false;
      if (body.order && body.order.status === 'filled') {
        toast((S.side === 'sell' ? 'تم البيع' : 'تم الشراء') + ' · ' + nf(body.order.qty, 6) + ' ' + S.code, 'ok');
      } else {
        toast('تم تعليق الأمر المحدد', 'ok');
      }
      S.qty = 0; S.total = 0;
      els.qty.value = ''; els.total.value = '';
      paintCta();
      loadAccount(); loadOrders(); loadTrades(); loadDepth();
      S.tab = 'open';
      Array.prototype.forEach.call(root.querySelectorAll('.stx-tabbar [data-tab]'), function (x) { x.classList.toggle('on', x.dataset.tab === 'open'); });
      paintPane();
    }).catch(function (e) {
      S.busy = false;
      if (e.code === 401) { S.guest = true; paintGuest(); toast('انتهت الجلسة، سجّل الدخول', 'err'); return; }
      paintCta();
      toast(errTxt(e.message), 'err');
    });
  }

  function cancelOrder(id) {
    api('/api/stocks/orders/' + encodeURIComponent(id) + '/cancel', { method: 'POST', body: {} })
      .then(function () { toast('تم إلغاء الأمر وتحرير المبلغ', 'ok'); loadAccount(); loadOrders(); loadDepth(); })
      .catch(function (e) { toast(errTxt(e.message), 'err'); });
  }

  /* ------------------------------ الشموع ------------------------------ */
  function loadBars(before, silent) {
    if (!S.symbol || S.loadingBars) return;
    if (before == null && S.bars.length && !silent) return;
    S.loadingBars = true;
    if (!silent && els.ld) els.ld.hidden = false;
    var url = '/api/stocks/klines?symbol=' + encodeURIComponent(S.symbol) + '&interval=' + S.interval +
      '&limit=' + BAR_LIMIT + (before != null ? '&endTime=' + before : '');
    api(url).then(function (body) {
      var bars = body.bars || [];
      S.loadingBars = false;
      if (els.ld) els.ld.hidden = true;
      if (before == null) {
        var prevLen = S.bars.length;
        S.bars = bars;
        S.more = !!body.more;
        if (!prevLen || S.view.end >= prevLen || silent) {
          S.view.start = Math.max(0, bars.length - 110);
          S.view.end = bars.length;
        }
      } else {
        var oldest = S.bars.length ? S.bars[0][0] : Infinity;
        var fresh = bars.filter(function (b) { return b[0] < oldest; });
        S.bars = fresh.concat(S.bars);
        if (S.bars.length > MAX_BARS) S.bars = S.bars.slice(S.bars.length - MAX_BARS);
        S.view.start += fresh.length;
        S.view.end += fresh.length;
        S.more = !!body.more;
      }
      computeMA();
      setupCanvas();
      draw();
    }).catch(function () {
      S.loadingBars = false;
      if (els.ld) els.ld.hidden = true;
    });
  }

  function computeMA() {
    ma7 = []; ma25 = [];
    var closes = S.bars.map(function (b) { return num(b[4]); });
    var s7 = 0, s25 = 0;
    for (var i = 0; i < closes.length; i++) {
      s7 += closes[i]; s25 += closes[i];
      if (i >= 7) s7 -= closes[i - 7];
      if (i >= 25) s25 -= closes[i - 25];
      ma7.push(i >= 6 ? s7 / 7 : null);
      ma25.push(i >= 24 ? s25 / 25 : null);
    }
  }

  function setupCanvas() {
    if (!cv) return;
    var box = cv.parentNode;
    var w = Math.max(220, Math.floor(box.clientWidth || 320));
    var h = Math.max(200, Math.floor(box.clientHeight || 300));
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
      cv.width = Math.round(w * dpr);
      cv.height = Math.round(h * dpr);
    }
    cv.style.width = w + 'px';
    cv.style.height = h + 'px';
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.direction = 'ltr';
    cw = w; ch = h;
  }

  var COL = { up: '#0ecb81', dn: '#f6465d', grid: '#1a1f26', axis: '#7c8698', cross: '#5b6473', ma7: '#f0b90b', ma25: '#7aa2f7' };

  function draw() {
    if (!ctx || !cw) return;
    ctx.clearRect(0, 0, cw, ch);
    var n = S.bars.length;
    if (!n) {
      ctx.fillStyle = '#6d7686';
      ctx.font = '12px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('جارٍ تحميل الرسم البياني…', cw / 2, ch / 2);
      return;
    }
    var start = clamp(Math.round(S.view.start), 0, Math.max(0, n - 2));
    var end = clamp(Math.round(S.view.end || n), start + 2, n);
    S.view.start = start; S.view.end = end;

    var padR = 56, padT = 8, padB = 20;
    var volH = Math.round((ch - padT - padB) * 0.2);
    var plotW = cw - padR - 4;
    var plotH = ch - padT - padB - volH - 8;
    var count = end - start;
    var bw = plotW / count;

    var lo = Infinity, hi = -Infinity;
    for (var i = start; i < end; i++) {
      var b = S.bars[i];
      if (!b) continue;
      var l = num(b[3]), h = num(b[2]);
      if (l < lo) lo = l;
      if (h > hi) hi = h;
      if (ma7[i] != null) { if (ma7[i] < lo) lo = ma7[i]; if (ma7[i] > hi) hi = ma7[i]; }
      if (ma25[i] != null) { if (ma25[i] < lo) lo = ma25[i]; if (ma25[i] > hi) hi = ma25[i]; }
    }
    if (!isFinite(lo) || !isFinite(hi) || hi <= lo) { hi = lo + 1; }
    var pad = (hi - lo) * 0.08;
    lo -= pad; hi += pad;
    var y = function (v) { return padT + (hi - v) / (hi - lo) * plotH; };

    var maxVol = 0;
    for (var v = start; v < end; v++) { var vv = num((S.bars[v] || [])[5]); if (vv > maxVol) maxVol = vv; }
    var volTop = padT + plotH + 8;
    var volY = function (val) { return volTop + volH - (maxVol > 0 ? (val / maxVol) * volH : 0); };

    /* شبكة أفقية وأسعار */
    ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    for (var g = 0; g <= 4; g++) {
      var gv = lo + (hi - lo) * (g / 4);
      var gy = y(gv);
      ctx.strokeStyle = COL.grid;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, Math.round(gy) + 0.5);
      ctx.lineTo(plotW, Math.round(gy) + 0.5);
      ctx.stroke();
      ctx.fillStyle = COL.axis;
      ctx.fillText(nf(gv, gv >= 1000 ? 0 : 2), plotW + 6, gy);
    }

    /* الشموع */
    var bodyW = Math.max(1, Math.min(14, bw * 0.62));
    for (var k = start; k < end; k++) {
      var bar = S.bars[k];
      if (!bar) continue;
      var o = num(bar[1]), c = num(bar[4]), hh = num(bar[2]), ll = num(bar[3]);
      var up = c >= o;
      var cx = (k - start) * bw + bw / 2;
      var col = up ? COL.up : COL.dn;
      ctx.strokeStyle = col;
      ctx.fillStyle = col;
      ctx.lineWidth = Math.max(1, Math.min(2, bw / 6));
      ctx.beginPath();
      ctx.moveTo(Math.round(cx) + 0.5, y(hh));
      ctx.lineTo(Math.round(cx) + 0.5, y(ll));
      ctx.stroke();
      var yo = y(o), yc = y(c);
      var top = Math.min(yo, yc), hgt = Math.max(1, Math.abs(yc - yo));
      if (bw > 2.2) ctx.fillRect(cx - bodyW / 2, top, bodyW, hgt);
      else ctx.fillRect(Math.round(cx), top, 1, hgt);

      /* الحجم */
      var vh = volTop + volH - volY(num(bar[5]));
      ctx.globalAlpha = 0.5;
      ctx.fillRect(cx - bodyW / 2, volTop + volH - vh, Math.max(1, bodyW), vh);
      ctx.globalAlpha = 1;
    }

    /* متوسطات */
    function line(arr, color) {
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      var started = false;
      for (var idx = start; idx < end; idx++) {
        var val = arr[idx];
        if (val == null) continue;
        var lx = (idx - start) * bw + bw / 2;
        var ly = y(val);
        if (!started) { ctx.moveTo(lx, ly); started = true; } else ctx.lineTo(lx, ly);
      }
      ctx.stroke();
    }
    line(ma7, COL.ma7);
    line(ma25, COL.ma25);

    /* محور الزمن */
    ctx.fillStyle = COL.axis;
    ctx.textBaseline = 'top';
    var tIdx = [start, Math.floor((start + end) / 2), end - 1];
    for (var t = 0; t < tIdx.length; t++) {
      var ix = tIdx[t];
      var bb = S.bars[ix];
      if (!bb) continue;
      var label = timeLabel(num(bb[0]));
      var lx2 = (ix - start) * bw + bw / 2;
      ctx.textAlign = t === 0 ? 'left' : t === 2 ? 'right' : 'center';
      ctx.fillText(label, clamp(lx2, 2, plotW - 2), ch - padB + 4);
    }

    /* مؤشر التمرير */
    if (S.hover) {
      var hi2 = clamp(Math.floor((S.hover.x) / bw), 0, count - 1);
      var idx2 = start + hi2;
      var b2 = S.bars[idx2];
      if (b2) {
        var cx2 = hi2 * bw + bw / 2;
        var py = clamp(S.hover.y, padT, padT + plotH);
        var pv = hi - (py - padT) / plotH * (hi - lo);
        ctx.strokeStyle = COL.cross;
        ctx.setLineDash([3, 3]);
        ctx.beginPath(); ctx.moveTo(cx2, padT); ctx.lineTo(cx2, padT + plotH); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(0, py); ctx.lineTo(plotW, py); ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = '#1f242b';
        ctx.fillRect(plotW + 2, py - 8, padR - 4, 16);
        ctx.fillStyle = '#eaecef';
        ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
        ctx.fillText(nf(pv, pv >= 1000 ? 0 : 2), plotW + 6, py);

        /* بطاقة OHLC */
        var o2 = num(b2[1]), h3 = num(b2[2]), l3 = num(b2[3]), c3 = num(b2[4]);
        var chg = o2 > 0 ? ((c3 - o2) / o2) * 100 : 0;
        var lines = [
          ['O', nf(o2)], ['H', nf(h3)], ['L', nf(l3)], ['C', nf(c3)],
        ];
        var boxW = 150, boxH = 58;
        ctx.fillStyle = 'rgba(20,24,30,.92)';
        ctx.strokeStyle = '#2a3038';
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(6, padT + 2, boxW, boxH, 6); else ctx.rect(6, padT + 2, boxW, boxH);
        ctx.fill(); ctx.stroke();
        ctx.font = '10px ui-monospace, Menlo, monospace';
        ctx.textAlign = 'left'; ctx.textBaseline = 'top';
        ctx.fillStyle = '#8b95a5';
        for (var q = 0; q < 4; q++) {
          ctx.fillText(lines[q][0], 12 + (q % 2) * 74, padT + 8 + Math.floor(q / 2) * 15);
          ctx.fillStyle = q === 3 ? (chg >= 0 ? COL.up : COL.dn) : '#eaecef';
          ctx.fillText(lines[q][1], 22 + (q % 2) * 74, padT + 8 + Math.floor(q / 2) * 15);
          ctx.fillStyle = '#8b95a5';
        }
        ctx.fillStyle = chg >= 0 ? COL.up : COL.dn;
        ctx.fillText((chg >= 0 ? '+' : '') + chg.toFixed(2) + '%', 12, padT + 8 + 30);
        ctx.fillStyle = '#8b95a5';
        ctx.fillText(timeLabel(num(b2[0])), 78, padT + 8 + 30);
      }
    }

    /* وسوم المؤشرات */
    ctx.font = '10px ui-monospace, Menlo, monospace';
    ctx.textAlign = 'left'; ctx.textBaseline = 'top';
    ctx.fillStyle = COL.ma7;
    ctx.fillText('MA7', 4, padT + plotH - 14);
    ctx.fillStyle = COL.ma25;
    ctx.fillText('MA25', 34, padT + plotH - 14);
  }

  function timeLabel(ts) {
    var d = new Date(Number(ts));
    function p(n) { return n < 10 ? '0' + n : String(n); }
    if (S.interval === '1d') return p(d.getMonth() + 1) + '/' + p(d.getDate());
    if (S.interval === '4h' || S.interval === '1h') return p(d.getDate()) + '/' + p(d.getMonth() + 1) + ' ' + p(d.getHours()) + 'h';
    return p(d.getHours()) + ':' + p(d.getMinutes());
  }

  function bindChart() {
    var down = false, startX = 0, moved = false, startView = null, lastHoverAt = 0;

    cv.addEventListener('pointerdown', function (e) {
      if (!S.bars.length) return;
      down = true; moved = false;
      startX = e.clientX;
      startView = { start: S.view.start, end: S.view.end };
      try { cv.setPointerCapture(e.pointerId); } catch (err) {}
    });
    cv.addEventListener('pointermove', function (e) {
      var rect = cv.getBoundingClientRect();
      var x = e.clientX - rect.left, yy = e.clientY - rect.top;
      if (down && startView) {
        var n = S.view.end - S.view.start;
        var bw = (cw - 60) / Math.max(1, n);
        var k = Math.round((e.clientX - startX) / bw);
        if (Math.abs(e.clientX - startX) > 4) moved = true;
        if (moved) {
          var ns = startView.start - k;
          if (ns < 0) ns = 0;
          if (ns + n > S.bars.length) ns = S.bars.length - n;
          S.view.start = ns; S.view.end = ns + n;
          if (S.view.start <= 1 && S.more) loadBars(S.bars[0][0]);
          draw();
          return;
        }
      }
      var now = Date.now();
      if (now - lastHoverAt > 30) {
        lastHoverAt = now;
        S.hover = { x: x, y: yy };
        draw();
      }
    });
    function end(e) {
      if (!down) return;
      down = false; startView = null;
      try { cv.releasePointerCapture(e.pointerId); } catch (err) {}
    }
    cv.addEventListener('pointerup', end);
    cv.addEventListener('pointercancel', end);
    cv.addEventListener('pointerleave', function () { S.hover = null; if (!down) draw(); });

    cv.addEventListener('wheel', function (e) {
      if (!S.bars.length) return;
      e.preventDefault();
      zoomAt(e.deltaY > 0 ? 1.15 : 0.87, e.clientX, e.clientY);
    }, { passive: false });

    var pinch = null;
    cv.addEventListener('touchstart', function (e) {
      if (e.touches.length === 2) {
        pinch = { d: dist(e.touches), view: { start: S.view.start, end: S.view.end } };
      }
    }, { passive: true });
    cv.addEventListener('touchmove', function (e) {
      if (e.touches.length === 2 && pinch) {
        e.preventDefault();
        var ratio = dist(e.touches) / Math.max(1, pinch.d);
        var n = pinch.view.end - pinch.view.start;
        var target = clamp(Math.round(n / ratio), 20, 400);
        var mid = Math.round((pinch.view.start + pinch.view.end) / 2);
        applyWindow(mid - Math.floor(target / 2), mid + Math.ceil(target / 2));
        draw();
      }
    }, { passive: false });
    cv.addEventListener('touchend', function () { pinch = null; }, { passive: true });
  }

  function dist(touches) {
    var a = touches[0], b = touches[1];
    var dx = a.clientX - b.clientX, dy = a.clientY - b.clientY;
    return Math.sqrt(dx * dx + dy * dy);
  }

  function applyWindow(a, b) {
    var n = S.bars.length;
    if (!n) return;
    var size = clamp(b - a, 20, 400);
    var start = clamp(a, 0, Math.max(0, n - size));
    S.view.start = start;
    S.view.end = Math.min(n, start + size);
  }

  function zoomAt(factor, clientX, clientY) {
    var n = S.view.end - S.view.start;
    var size = clamp(Math.round(n * factor), 20, Math.min(400, S.bars.length));
    var rect = cv.getBoundingClientRect();
    var ratio = clamp((clientX - rect.left) / Math.max(1, cw - 60), 0, 1);
    var anchor = S.view.start + ratio * n;
    var start = Math.round(anchor - ratio * size);
    start = clamp(start, 0, Math.max(0, S.bars.length - size));
    S.view.start = start;
    S.view.end = Math.min(S.bars.length, start + size);
    if (S.view.start <= 1 && S.more) loadBars(S.bars[0][0]);
    draw();
  }

  /* ------------------------------ الواجهة العامة ------------------------------ */
  window.ApexStockAsset = {
    __v: VERSION,
    open: open,
    close: close,
    isOpen: function () { return !!S.open; },
    refresh: function () { if (S.open) { loadDepth(); if (!S.guest) loadAccount(); } },
  };
})();
