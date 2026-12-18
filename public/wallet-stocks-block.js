/* ============================================================
   Apex — بطاقة «الأسهم» داخل صفحة المحفظة
   · تقرأ فقط: /api/stocks/account (نفس محفظة المنصة) — بلا أي كتابة.
   · تُظهر: النقد، قيمة الأسهم، الإجمالي، وكل حيازة بالكمية والمتوسط
     والسعر (أخضر عند الصعود وأحمر عند الهبوط) ونسبة اليوم والربح/الخسارة.
   · النقر على أي سهم يفتح صفحة السهم في markets.html?symbol=CODE.
   · احتياط: إن لم يكن مسار /api/stocks/account مركّبًا بعد، تقرأ الأرصدة
     القديمة من /api/wallet/me بصيغة CODE أو CODEBUSDT.
   ============================================================ */
(function () {
  'use strict';
  if (window.__apexWalletStocks) return;
  window.__apexWalletStocks = true;

  var TOKEN_KEYS = ['apex_token', 'token', 'auth_token', 'apex_user_token'];
  var STYLE_ID = 'walletStocksBlockStyle';
  var REFRESH_MS = 20000;
  var UP = '#0ecb81', DN = '#f6465d';
  var timer = null, root = null;
  var state = { cash: 0, locked: 0, positions: 0, holdings: [], busy: false, error: null, asOf: 0, legacy: false };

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

  function fmt(v, digits) {
    var n = Number(v);
    if (!isFinite(n)) return '—';
    return n.toLocaleString('en-US', { minimumFractionDigits: digits == null ? 2 : digits, maximumFractionDigits: digits == null ? 2 : digits });
  }
  function qty(v) {
    var n = Number(v);
    if (!isFinite(n) || n <= 0) return '—';
    return n.toLocaleString('en-US', { maximumFractionDigits: 6 });
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function dirOf(v) { var n = Number(v); return !isFinite(n) ? '' : n > 0 ? 'up' : n < 0 ? 'dn' : ''; }
  function sign(v) { return Number(v) > 0 ? '+' : ''; }

  function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    var css = document.createElement('style');
    css.id = STYLE_ID;
    css.textContent = [
      '.wsb{background:#121821;border:1px solid #222c38;border-radius:16px;padding:16px 18px;color:#eef2f6;font-family:\'Segoe UI\',Tahoma,system-ui,sans-serif;direction:rtl}',
      '.wsb-head{display:flex;align-items:center;gap:10px;margin-bottom:12px;flex-wrap:wrap}',
      '.wsb-head b{font-size:15px;letter-spacing:.2px}',
      '.wsb-tag{font-size:10.5px;font-weight:800;color:#8a94a3;border:1px solid #2b3644;border-radius:999px;padding:2px 8px}',
      '.wsb-actions{margin-inline-start:auto;display:flex;align-items:center;gap:8px}',
      '.wsb-actions a,.wsb-actions button{font:inherit;font-size:12px;font-weight:700;text-decoration:none;color:#cfe0ff;background:#161e28;border:1px solid #222c38;border-radius:9px;padding:6px 10px;cursor:pointer}',
      '.wsb-actions button:hover,.wsb-actions a:hover{background:#1c2632}',
      '.wsb-totals{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:10px;margin-bottom:12px}',
      '.wsb-total{background:#161e28;border:1px solid #222c38;border-radius:12px;padding:10px 12px}',
      '.wsb-total span{display:block;font-size:11px;color:#8a94a3;font-weight:700;margin-bottom:4px}',
      '.wsb-total b{font-size:16px;font-variant-numeric:tabular-nums;direction:ltr;display:block;text-align:right}',
      '.wsb-total b.up{color:#0ecb81}.wsb-total b.dn{color:#f6465d}',
      '.wsb-list{margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:6px}',
      '.wsb-row{display:grid;grid-template-columns:1fr auto auto auto auto;gap:10px;align-items:center;background:#0f151d;border:1px solid #1f2934;border-radius:10px;padding:9px 12px;cursor:pointer}',
      '.wsb-row:hover{border-color:#33465d}',
      '.wsb-row .c{font-weight:800;letter-spacing:.3px}',
      '.wsb-row .q,.wsb-row .p,.wsb-row .ch,.wsb-row .v{font-variant-numeric:tabular-nums;direction:ltr;text-align:right;font-size:12.5px;color:#c8d3e0}',
      '.wsb-row .p,.wsb-row .ch{font-weight:700}',
      '.wsb-row .p.up,.wsb-row .ch.up,.wsb-row .v.up{color:#0ecb81}',
      '.wsb-row .p.dn,.wsb-row .ch.dn,.wsb-row .v.dn{color:#f6465d}',
      '.wsb-row .ch{font-size:11.5px}',
      '.wsb-row .v{font-weight:800;color:#eef2f6}',
      '.wsb-note{margin:10px 0 0;font-size:11.5px;color:#8a94a3;line-height:1.7}',
      '.wsb-empty{margin:0;font-size:12.5px;color:#8a94a3;padding:10px 0}',
      '.wsb-err{color:#ffb4a8}',
      '@media (max-width:560px){.wsb-row{grid-template-columns:1fr auto;row-gap:4px}.wsb-row .p{display:none}}'
    ].join('\n');
    document.head.appendChild(css);
  }

  function mount() {
    root = document.getElementById('walletStocksBlock');
    if (!root) {
      root = document.createElement('div');
      root.id = 'walletStocksBlock';
      var main = document.querySelector('main') || document.body;
      var anchor = document.querySelector('.wallet-balances, [data-wallet-balances], .balances, #balances');
      if (anchor && anchor.parentElement) anchor.parentElement.insertBefore(root, anchor.nextSibling);
      else main.appendChild(root);
    }
    root.classList.add('wsb');
    ensureStyle();
    root.addEventListener('click', function (e) {
      var row = e.target.closest('.wsb-row');
      if (row && row.dataset.code) {
        location.href = 'markets.html?symbol=' + encodeURIComponent(row.dataset.code);
        return;
      }
      if (e.target.closest('[data-refresh]')) load();
    });
  }

  function fromAccount(acc) {
    var list = (acc && acc.holdings) || [];
    var out = list.map(function (h) {
      var price = h.price == null ? null : Number(h.price);
      return {
        code: String(h.code || '').toUpperCase(),
        amount: Number(h.qty) || 0,
        locked: Number(h.locked) || 0,
        avg: Number(h.avg) || 0,
        price: isFinite(price) ? price : null,
        value: h.value == null ? null : Number(h.value),
        pct: h.changePct == null ? null : Number(h.changePct),
        pnl: h.pnl == null ? null : Number(h.pnl),
      };
    }).filter(function (h) { return h.code && h.amount > 0; });
    return out.sort(function (a, b) { return (b.value || 0) - (a.value || 0); });
  }

  /* احتياط قديم: أرصدة بصيغة CODE أو CODEBUSDT + أسعار /api/stocks/quotes */
  function legacyLoad() {
    return getJson('/api/wallet/me').then(function (body) {
      var balances = body.balances || {}, locked = body.locked || {};
      state.cash = (Number(balances.USDT) || 0) + (Number(locked.USDT) || 0);
      state.locked = Number(locked.USDT) || 0;
      var list = [];
      Object.keys(balances).forEach(function (key) {
        if (!/^[A-Z0-9]{1,14}(B?USDT)$/.test(key)) return;
        var code = key.replace(/B?USDT$/, '');
        if (!code || ['USDT', 'USDC', 'BUSD', 'FDUSD', 'TUSD', 'DAI'].indexOf(code) >= 0) return;
        var amount = Number(balances[key]);
        if (!isFinite(amount) || amount <= 0) return;
        list.push({ code: code, symbol: code + 'USDT', amount: amount, locked: 0, price: null, value: null, pct: null, pnl: null });
      });
      if (!list.length) { state.holdings = []; return; }
      var symbols = list.map(function (h) { return h.symbol; }).slice(0, 50);
      return getJson('/api/stocks/quotes?symbols=' + encodeURIComponent(symbols.join(','))).then(function (q) {
        var quotes = q.quotes || {};
        list.forEach(function (h) {
          var row = quotes[h.symbol];
          if (row && row.price > 0) {
            h.price = Number(row.price);
            h.pct = Number(row.changePct) || 0;
            h.value = h.price * h.amount;
          }
        });
        state.holdings = list.sort(function (a, b) { return (b.value || 0) - (a.value || 0); });
      });
    });
  }

  function render() {
    if (!root) return;
    var holdings = state.holdings || [];
    var totalValue = 0, priced = 0;
    holdings.forEach(function (h) {
      if (h.value != null && isFinite(h.value)) { totalValue += h.value; priced++; }
    });
    state.positions = totalValue;
    var cash = Number(state.cash) || 0;
    var equity = cash + totalValue;

    var rows = holdings.map(function (h) {
      var cls = dirOf(h.pct);
      return '<li class="wsb-row" data-code="' + esc(h.code) + '" title="افتح صفحة السهم">' +
        '<span class="c">' + esc(h.code) + '</span>' +
        '<span class="q">' + qty(h.amount) + '</span>' +
        '<span class="p ' + cls + '">' + (h.price == null ? '—' : fmt(h.price, h.price >= 1 ? 3 : 5)) + '</span>' +
        '<span class="ch ' + cls + '">' + (h.pct == null || !isFinite(h.pct) ? '—' : sign(h.pct) + Number(h.pct).toFixed(2) + '%') + '</span>' +
        '<span class="v ' + dirOf(h.pnl) + '">' + (h.value == null ? '—' : fmt(h.value)) + '</span>' +
        '</li>';
    }).join('');

    var partial = holdings.length > priced;
    var stamp = state.asOf ? new Date(state.asOf).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit', hour12: false }) : '—';

    root.innerHTML =
      '<div class="wsb-head"><b>الأسهم</b><span class="wsb-tag">' + holdings.length + ' حيازة</span>' +
      '<div class="wsb-actions"><span class="wsb-tag">آخر تقييم ' + esc(stamp) + '</span>' +
      '<button type="button" data-refresh>تحديث</button><a href="markets.html">سوق الأسهم</a></div></div>' +
      '<div class="wsb-totals">' +
      '<div class="wsb-total"><span>نقد USDT</span><b>' + fmt(cash) + '</b></div>' +
      '<div class="wsb-total"><span>قيمة الأسهم</span><b>' + fmt(totalValue) + '</b></div>' +
      '<div class="wsb-total"><span>إجمالي الأسهم والنقد</span><b>' + fmt(equity) + '</b></div>' +
      '</div>' +
      (holdings.length ? '<ul class="wsb-list">' + rows + '</ul>' : '<p class="wsb-empty">ما عندك حيازات أسهم بعد. تقدر تشتري من صفحة سوق الأسهم وتظهر هنا مباشرة.</p>') +
      '<p class="wsb-note' + (state.error ? ' wsb-err' : '') + '">' +
      (state.error ? 'تعذّر تحديث بعض الأرقام — المعروض آخر قيمة معروفة.' :
        'بطاقة قراءة فقط: لا تنفّذ أوامر ولا تعدّل الأرصدة.' + (partial ? ' بعض الحيازات بلا سعر حالي فقيمتها غير محسوبة.' : '')) +
      '</p>';
  }

  function load() {
    if (state.busy) return Promise.resolve();
    state.busy = true;
    state.error = null;
    return getJson('/api/stocks/account').then(function (acc) {
      state.legacy = false;
      state.cash = Number(acc.cash && acc.cash.balance) || 0;
      state.locked = Number(acc.cash && acc.cash.locked) || 0;
      state.holdings = fromAccount(acc);
      state.asOf = Date.now();
    }).catch(function (e) {
      if (e.status === 401) { state.error = 'session'; return; }
      /* المسار غير مركّب بعد؟ نقرأ الطريقة القديمة بلا أي كتابة. */
      state.legacy = true;
      return legacyLoad().catch(function (e2) { state.error = e2.message || 'fetch_failed'; });
    }).then(function () {
      state.busy = false;
      render();
    });
  }

  function boot() {
    mount();
    render();
    load();
    clearInterval(timer);
    timer = setInterval(function () { if (!document.hidden) load(); }, REFRESH_MS);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) load(); });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();

  window.ApexWalletStocks = { reload: load, state: state };
})();
