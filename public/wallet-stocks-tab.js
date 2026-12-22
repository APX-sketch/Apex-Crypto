/* ============================================================
   Apex — تبويب «الأسهم» داخل صفحة المحفظة
   · يعرض فقط: نقد الأسهم + الأسهم التي يملكها المستخدم.
   · المصدر الأول: GET /api/stocks/account (إن كان مركّباً بالسيرفر).
   · الاحتياط: /api/wallet/me + /api/stocks/quotes (مفاتيح CODE / CODEBUSDT).
   · لا ينفّذ أوامر ولا يكتب أي رصيد.
   ============================================================ */
(function () {
  'use strict';

  var VIEW_ID = 'view-stocks';
  var TOKEN_KEYS = ['apex_token', 'token', 'auth_token', 'apex_user_token'];
  var STABLES = { USDT: 1, USDC: 1, BUSD: 1, FDUSD: 1, TUSD: 1, DAI: 1 };
  var REFRESH_MS = 20000;
  var $ = function (id) { return document.getElementById(id); };

  var state = {
    cash: 0, locked: 0, holdings: [], stockVal: 0, asOf: 0,
    dayPnl: null, dayPct: null, mode: '', partial: false,
    loading: true, error: null
  };
  var accountMissing = false, busy = false, timer = null, lastActive = false, started = false;

  function view() { return document.getElementById(VIEW_ID); }
  function active() { var v = view(); return !!(v && v.classList.contains('on')); }

  /* ---------- helpers ---------- */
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

  function getJson(path) {
    var headers = { Accept: 'application/json' }, t = token();
    if (t) headers.Authorization = 'Bearer ' + t;
    return fetch(path, { headers: headers, credentials: 'same-origin', cache: 'no-store' }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (body) {
        if (!res.ok || body.ok === false) {
          var err = new Error((body && body.error) || ('http_' + res.status));
          err.status = res.status;
          throw err;
        }
        return body;
      });
    });
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function num(v) { var n = Number(v); return isFinite(n) ? n : null; }
  function fmt(v, d) {
    var n = num(v); if (n === null) return '—';
    return n.toLocaleString('en-US', { minimumFractionDigits: d == null ? 2 : d, maximumFractionDigits: d == null ? 2 : d });
  }
  function qtyStr(v) {
    var n = num(v); if (n === null || n <= 0) return '—';
    return n.toLocaleString('en-US', { maximumFractionDigits: n >= 100 ? 2 : 6 });
  }
  function priceStr(v) {
    var n = num(v); if (n === null) return '—';
    return fmt(n, n >= 100 ? 2 : n >= 1 ? 3 : 5);
  }
  function pctStr(v) {
    var n = num(v); if (n === null) return '—';
    return (n > 0 ? '+' : n < 0 ? '−' : '') + Math.abs(n).toFixed(2) + '%';
  }
  function signed(v) {
    var n = num(v); if (n === null) return '—';
    return (n > 0 ? '+' : n < 0 ? '−' : '') + fmt(Math.abs(n));
  }
  function dirOf(v) { var n = num(v); return n === null ? 'flat' : n > 0.0001 ? 'up' : n < -0.0001 ? 'dn' : 'flat'; }
  function hideBal() { try { return localStorage.getItem('apex_hidebal') === '1'; } catch (e) { return false; } }
  var MASK = '∗∗∗∗∗∗';
  function stamp(ts) {
    if (!ts) return '—';
    return new Date(ts).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit', hour12: false });
  }

  /* ---------- data ---------- */
  function loadData() {
    if (accountMissing) return loadLegacy();
    return getJson('/api/stocks/account').then(function (acc) { applyAccount(acc); }).catch(function (e) {
      if (e && (e.status === 401 || e.status === 403)) throw e;
      accountMissing = true;
      return loadLegacy();
    });
  }

  function applyAccount(acc) {
    var cash = (acc && acc.cash) || {};
    var list = (acc && acc.holdings) || [];
    var out = [];
    list.forEach(function (h) {
      var q = num(h.qty) || 0; if (q <= 0) return;
      var code = String(h.code || '').toUpperCase(); if (!code) return;
      var price = num(h.price);
      var value = num(h.value); if (value === null && price !== null) value = price * q;
      out.push({
        code: code,
        symbol: String(h.symbol || (code + 'USDT')).toUpperCase(),
        market: h.market === 'HK' || /^[0-9]{2,5}$/.test(code) ? 'HK' : 'US',
        qty: q, avg: num(h.avg), price: price, value: value,
        changePct: num(h.changePct != null ? h.changePct : h.dayPct),
        pnl: num(h.pnl), pnlPct: num(h.pnlPct)
      });
    });
    state.mode = 'account';
    state.cash = num(cash.balance) || 0;
    state.locked = num(cash.locked) || 0;
    state.holdings = out;
    state.asOf = Date.now();
    state.partial = out.some(function (h) { return h.value === null; });
  }

  function loadLegacy() {
    return getJson('/api/wallet/me').then(function (body) {
      var balances = body.balances || {}, locked = body.locked || {};
      var cash = num(balances.USDT) || 0;
      state.locked = num(locked.USDT) || 0;
      state.cash = cash + state.locked;
      state.mode = 'legacy';
      var rows = [];
      Object.keys(balances).forEach(function (key) {
        var k = String(key).toUpperCase();
        if (!/^[A-Z0-9]{2,14}USDT$/.test(k)) return;
        var code = k.replace(/USDT$/, '');
        if (STABLES[code]) return;
        var q = num(balances[key]);
        if (q === null || q <= 0) return;
        var bare = code.replace(/B$/, '');
        rows.push({ code: code, bare: bare || code, key: k, qty: q });
      });
      if (!rows.length) { state.holdings = []; state.asOf = Date.now(); state.partial = false; return; }
      var syms = [];
      rows.forEach(function (r) {
        syms.push(r.key);
        if (r.bare !== r.code) syms.push(r.bare + 'USDT');
      });
      return getJson('/api/stocks/quotes?symbols=' + encodeURIComponent(syms.slice(0, 100).join(',')))
        .catch(function () { return { quotes: {} }; }).then(function (q) {
          var quotes = (q && q.quotes) || {};
          var out = rows.map(function (r) {
            var hit = quotes[r.key] ? r.key : (r.bare !== r.code && quotes[r.bare + 'USDT'] ? r.bare + 'USDT' : '');
            var qt = hit ? quotes[hit] : null;
            var price = qt ? num(qt.price) : null;
            return {
              code: r.bare, symbol: hit || r.key,
              market: /^[0-9]{2,5}$/.test(r.bare) ? 'HK' : 'US',
              qty: r.qty, avg: null, price: price,
              value: price !== null ? price * r.qty : null,
              changePct: qt ? num(qt.changePct) : null,
              pnl: null, pnlPct: null
            };
          });
          state.holdings = out;
          state.partial = out.some(function (h) { return h.value === null; });
          state.asOf = Date.now();
        });
    });
  }

  function compute() {
    var sv = 0, day = 0, dayKnown = false, priced = 0;
    state.holdings.forEach(function (h) {
      if (h.value !== null && isFinite(h.value)) { sv += h.value; priced++; }
      if (h.value !== null && h.changePct !== null && isFinite(h.changePct) && (100 + h.changePct) > 0) {
        day += h.value * h.changePct / (100 + h.changePct);
        dayKnown = true;
      }
    });
    state.stockVal = sv;
    var base = sv - day;
    state.dayPnl = dayKnown && priced ? day : null;
    state.dayPct = dayKnown && priced && base > 0 ? (day / base) * 100 : null;
  }

  /* ---------- render ---------- */
  function render() {
    var list = $('stkList'); if (!list) return;
    if (state.error === 'session') return renderSession(list);
    if (state.loading && !state.asOf) return renderSkeleton(list);

    var big = $('stkBig'), day = $('stkDay'), dayVal = $('stkDayVal');
    var hid = hideBal();
    if (big) big.innerHTML = esc(hid ? MASK : fmt(state.stockVal + state.cash)) + ' <small>USDT</small>';
    if (day && dayVal) {
      if (state.dayPnl === null) {
        day.classList.remove('up', 'dn');
        dayVal.textContent = '—';
      } else {
        var d = dirOf(state.dayPnl);
        day.classList.remove('up', 'dn'); if (d !== 'flat') day.classList.add(d);
        dayVal.innerHTML = esc((state.dayPnl > 0 ? '▲ ' : state.dayPnl < 0 ? '▼ ' : '') + signed(state.dayPnl)) + ' <span class="stk-u">USDT</span>' + (state.dayPct === null ? '' : ' <span class="stk-pct-txt">(' + esc(pctStr(state.dayPct)) + ')</span>');
      }
    }
    if ($('stkVal')) $('stkVal').innerHTML = esc(hid ? MASK : fmt(state.stockVal)) + '<i class="stk-cu">USDT</i>';
    if ($('stkCash')) $('stkCash').innerHTML = esc(hid ? MASK : fmt(state.cash)) + '<i class="stk-cu">USDT</i>';
    if ($('stkCnt')) $('stkCnt').textContent = String(state.holdings.length);
    if ($('stkAsOf')) $('stkAsOf').textContent = state.asOf ? 'تحديث ' + stamp(state.asOf) : '—';
    list.setAttribute('aria-busy', 'false');

    if (!state.holdings.length) {
      list.innerHTML = '<div class="stk-empty"><span class="stk-eico"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 17l6-6 4 4 8-8M21 7v5h-5"></path></svg></span>' +
        '<b>ما عندك أسهم بعد</b>' +
        '<p>لما تشتري أسهم من سوق الأسهم، تظهر هون مع قيمتها ونسبة آخر 24 ساعة.</p>' +
        '<a class="stk-btn" href="markets.html">تصفّح سوق الأسهم</a></div>';
    } else {
      list.innerHTML = state.holdings.slice().sort(function (a, b) { return (b.value || 0) - (a.value || 0); }).map(function (h) {
        var d = dirOf(h.changePct);
        var extra = h.avg !== null ? ' · متوسط ' + priceStr(h.avg) : (h.price !== null ? ' · سعر ' + priceStr(h.price) : '');
        var sym = encodeURIComponent(h.symbol || h.code);
        return '<div class="stk-row" role="button" tabindex="0" data-sym="' + esc(sym) + '">' +
          '<span class="stk-logo">' + esc(h.code.slice(0, 4)) + '</span>' +
          '<span class="stk-mid">' +
            '<span class="stk-l1"><b>' + esc(h.code) + '</b><span class="stk-mkt">' + (h.market === 'HK' ? 'HK' : 'US') + '</span></span>' +
            '<span class="stk-l2">' + esc(qtyStr(h.qty)) + ' سهم' + esc(extra) + '</span>' +
          '</span>' +
          '<span class="stk-rt">' +
            '<span class="stk-val">' + (h.value === null ? '—' : esc(hid ? MASK : fmt(h.value))) + '</span>' +
            '<span class="stk-pct ' + d + '">' + (h.changePct === null ? '—' : pctStr(h.changePct)) + '</span>' +
          '</span>' +
          '</div>';
      }).join('');
    }

    var notes = [];
    if (state.mode === 'legacy') notes.push('حساب الأسهم الكامل غير متاح بالسيرفر حالياً — النقد المعروض هو رصيد USDT بالمحفظة الفورية، والأسهم تُقرأ من أرصدتك وبأسعار السوق.');
    if (state.partial) notes.push('بعض الأسهم بلا سعر حالي فقيمتها غير محسوبة.');
    if (state.error) notes.push('تعذّر التحديث — المعروض آخر أرقام معروفة.');
    var noteEl = $('stkNote');
    if (noteEl) {
      noteEl.className = 'stk-note' + (state.error ? ' warn' : '');
      noteEl.textContent = notes.length ? notes.join(' ') : 'الأرقام محدّثة من محفظة المنصة.';
    }
  }

  function renderSkeleton(list) {
    list.innerHTML = '<div class="stk-sk"><i style="width:36px;height:36px;border-radius:11px"></i><i style="flex:1;height:14px"></i><i style="width:64px"></i></div>' +
      '<div class="stk-sk"><i style="width:36px;height:36px;border-radius:11px"></i><i style="flex:1;height:14px"></i><i style="width:64px"></i></div>' +
      '<div class="stk-sk"><i style="width:36px;height:36px;border-radius:11px"></i><i style="flex:1;height:14px"></i><i style="width:64px"></i></div>';
    var noteEl = $('stkNote'); if (noteEl) noteEl.textContent = '';
  }

  function renderSession(list) {
    list.innerHTML = '<div class="stk-empty"><b>انتهت الجلسة</b>' +
      'سجّل دخولك من جديد لعرض أسهمك.<br><a class="stk-btn" href="login.html?next=wallet.html">تسجيل الدخول</a></div>';
    var noteEl = $('stkNote'); if (noteEl) noteEl.textContent = '';
    if ($('stkBig')) $('stkBig').textContent = '—';
    if ($('stkDayVal')) $('stkDayVal').textContent = '—';
    if ($('stkVal')) $('stkVal').textContent = '—';
    if ($('stkCash')) $('stkCash').textContent = '—';
    if ($('stkCnt')) $('stkCnt').textContent = '—';
    if ($('stkAsOf')) $('stkAsOf').textContent = '—';
  }

  /* ---------- flow ---------- */
  function load() {
    if (busy) return Promise.resolve();
    if (!view()) return Promise.resolve();
    busy = true;
    return loadData().then(function () {
      state.error = null;
      compute();
      state.loading = false;
    }).catch(function (e) {
      state.loading = false;
      if (e && (e.status === 401 || e.status === 403)) state.error = 'session';
      else { state.error = (e && e.message) || 'fetch_failed'; if (state.asOf) compute(); }
    }).then(function () {
      busy = false;
      render();
    });
  }

  function activate() {
    lastActive = true;
    if (!started) { started = true; renderSkeleton($('stkList')); }
    load();
  }

  /* ---------- wiring ---------- */
  function bind() {
    var v = view(); if (!v) return false;

    var tab = document.getElementById('stkTab');
    if (tab) {
      tab.addEventListener('click', function () {
        if (typeof window.switchAccView === 'function') window.switchAccView('stocks');
        else {
          document.querySelectorAll('.accnav button').forEach(function (b) { b.classList.toggle('on', b === tab); });
          document.querySelectorAll('.accview').forEach(function (el) { el.classList.toggle('on', el === v); });
        }
        activate();
      });
    }

    /* تفعيل/إيقاف حسب ظهور التبويب (يشمل السحب بالإصبع) */
    try {
      new MutationObserver(function () {
        var on = active();
        if (on && !lastActive) activate();
        if (!on) lastActive = false;
      }).observe(v, { attributes: true, attributeFilter: ['class'] });
    } catch (e) {}

    /* الضغط على سهم → صفحة السوق */
    v.addEventListener('click', function (e) {
      var row = e.target.closest('.stk-row');
      if (row && row.dataset.sym) {
        location.href = 'markets.html?symbol=' + row.dataset.sym;
      }
    });
    v.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      var row = e.target.closest('.stk-row');
      if (row && row.dataset.sym) { e.preventDefault(); location.href = 'markets.html?symbol=' + row.dataset.sym; }
    });

    /* إخفاء/إظهار الأرصدة من زر العين في المحفظة */
    document.addEventListener('click', function (e) {
      try {
        if (e.target.closest && e.target.closest('[data-w-click="a8"], #eye')) setTimeout(render, 40);
      } catch (_) {}
    });

    document.addEventListener('visibilitychange', function () {
      if (!document.hidden && active()) load();
    });

    /* فتح مباشر عبر ?acc=stocks أو #stocks */
    try {
      var q = new URLSearchParams(location.search).get('acc');
      var h = (location.hash || '').replace('#', '');
      if (q === 'stocks' || h === 'stocks') {
        if (typeof window.switchAccView === 'function') window.switchAccView('stocks');
        activate();
      }
    } catch (e) {}

    clearInterval(timer);
    timer = setInterval(function () {
      if (!document.hidden && active()) load();
    }, REFRESH_MS);

    return true;
  }

  function boot() {
    if (window.__apexStocksTab) return;
    if (!bind()) return;
    window.__apexStocksTab = { reload: load, state: state };
    /* إن كان التبويب مفعّلاً وكالة (تبديل تلقائي) عند البدء */
    if (active()) activate();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();
})();
