/* ============================================================
   Apex — بطاقة «الأسهم» داخل صفحة المحفظة
   · تقرأ فقط: /api/wallet/me ثم /api/stocks/quotes لتقييم الحيازات.
   · لا تكتب أي رصيد، ولا تنشئ أوامر، ولا تلمس أي endpoint غير GET.
   · التركيب: ضع <div id="walletStocksBlock"></div> أينما تريد البطاقة،
     ثم أضف <script src="wallet-stocks-block.js" defer></script>.
     وإن لم يوجد العنصر، تُضاف البطاقة تلقائياً أسفل أول بطاقة أرصدة.
   ============================================================ */
(function () {
  'use strict';
  if (window.__apexWalletStocks) return;
  window.__apexWalletStocks = true;

  var TOKEN_KEYS = ['apex_token', 'token', 'auth_token', 'apex_user_token'];
  var STYLE_ID = 'walletStocksBlockStyle';
  var REFRESH_MS = 20000;
  var timer = null;
  var root = null;
  var state = { cash: 0, locked: 0, holdings: [], quotes: {}, busy: false, error: null, asOf: 0 };

  function token() {
    for (var i = 0; i < TOKEN_KEYS.length; i++) {
      try { var v = localStorage.getItem(TOKEN_KEYS[i]); if (v) return v; } catch (e) { }
    }
    return '';
  }

  function getJson(path) {
    var t = token();
    var headers = { Accept: 'application/json' };
    if (t) headers.Authorization = 'Bearer ' + t;
    return fetch(path, { headers: headers, credentials: 'same-origin', cache: 'no-store' }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (body) {
        if (!res.ok || body.ok === false) {
          var err = new Error(body.error || ('http_' + res.status));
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

  function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    var css = document.createElement('style');
    css.id = STYLE_ID;
    css.textContent = [
      '.wsb{background:#121821;border:1px solid #222c38;border-radius:16px;padding:16px 18px;color:#eef2f6;font-family:\'Segoe UI\',Tahoma,system-ui,sans-serif;direction:rtl}',
      '.wsb-head{display:flex;align-items:center;gap:10px;margin-bottom:12px}',
      '.wsb-head b{font-size:15px;letter-spacing:.2px}',
      '.wsb-tag{font-size:10.5px;font-weight:800;color:#8a94a3;border:1px solid #2b3644;border-radius:999px;padding:2px 8px}',
      '.wsb-actions{margin-inline-start:auto;display:flex;align-items:center;gap:8px}',
      '.wsb-actions a,.wsb-actions button{font:inherit;font-size:12px;font-weight:700;text-decoration:none;color:#cfe0ff;background:#161e28;border:1px solid #222c38;border-radius:9px;padding:6px 10px;cursor:pointer}',
      '.wsb-actions button:hover,.wsb-actions a:hover{background:#1c2632}',
      '.wsb-totals{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:10px;margin-bottom:12px}',
      '.wsb-total{background:#161e28;border:1px solid #222c38;border-radius:12px;padding:10px 12px}',
      '.wsb-total span{display:block;font-size:11px;color:#8a94a3;font-weight:700;margin-bottom:4px}',
      '.wsb-total b{font-size:16px;font-variant-numeric:tabular-nums;direction:ltr;display:block;text-align:right}',
      '.wsb-list{margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:6px}',
      '.wsb-row{display:grid;grid-template-columns:1fr auto auto auto;gap:10px;align-items:center;background:#0f151d;border:1px solid #1f2934;border-radius:10px;padding:9px 12px;cursor:pointer}',
      '.wsb-row:hover{border-color:#33465d}',
      '.wsb-row .c{font-weight:800;letter-spacing:.3px}',
      '.wsb-row .q,.wsb-row .p,.wsb-row .v{font-variant-numeric:tabular-nums;direction:ltr;text-align:right;font-size:12.5px;color:#c8d3e0}',
      '.wsb-row .v{font-weight:800;color:#eef2f6}',
      '.wsb-note{margin:10px 0 0;font-size:11.5px;color:#8a94a3;line-height:1.7}',
      '.wsb-empty{margin:0;font-size:12.5px;color:#8a94a3;padding:10px 0}',
      '.wsb-err{color:#ffb4a8}',
      '@media (max-width:520px){.wsb-row{grid-template-columns:1fr auto;row-gap:4px}.wsb-row .p{display:none}}'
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
      if (row && row.dataset.symbol) {
        location.href = 'stocks.html?symbol=' + encodeURIComponent(row.dataset.code || '');
        return;
      }
      if (e.target.closest('[data-refresh]')) load();
    });
  }

  function holdingsFrom(balances) {
    var out = [];
    Object.keys(balances || {}).forEach(function (key) {
      if (!/^[A-Z0-9]{2,14}BUSDT$/.test(key)) return;
      var amount = Number(balances[key]);
      if (!isFinite(amount) || amount <= 0) return;
      out.push({ symbol: key, code: key.replace(/B?USDT$/, ''), amount: amount });
    });
    return out.sort(function (a, b) { return b.amount - a.amount; });
  }

  function render() {
    if (!root) return;
    var holdings = state.holdings;
    var totalValue = 0, priced = 0;
    holdings.forEach(function (h) {
      var q = state.quotes[h.symbol];
      if (q && q.price > 0) { h.value = q.price * h.amount; h.price = q.price; totalValue += h.value; priced++; }
      else { h.value = null; h.price = null; }
    });
    var equity = state.cash + totalValue;

    var rows = holdings.map(function (h) {
      return '<li class="wsb-row" data-symbol="' + esc(h.symbol) + '" data-code="' + esc(h.code) + '" title="افتح الشارت">' +
        '<span class="c">' + esc(h.code) + '</span>' +
        '<span class="q">' + qty(h.amount) + '</span>' +
        '<span class="p">' + (h.price == null ? '—' : fmt(h.price, h.price >= 1 ? 3 : 5)) + '</span>' +
        '<span class="v">' + (h.value == null ? '—' : fmt(h.value)) + '</span>' +
        '</li>';
    }).join('');

    var partial = holdings.length > priced;
    var stamp = state.asOf ? new Date(state.asOf).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit', hour12: false }) : '—';

    root.innerHTML =
      '<div class="wsb-head"><b>الأسهم</b><span class="wsb-tag">' + holdings.length + ' حيازة</span>' +
      '<div class="wsb-actions"><span class="wsb-tag">آخر تقييم ' + esc(stamp) + '</span>' +
      '<button type="button" data-refresh>تحديث</button><a href="stocks.html">سوق الأسهم</a></div></div>' +
      '<div class="wsb-totals">' +
      '<div class="wsb-total"><span>نقد USDT</span><b>' + fmt(state.cash) + '</b></div>' +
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
    return getJson('/api/wallet/me').then(function (body) {
      var balances = body.balances || {};
      state.cash = Number(balances.USDT) || 0;
      var locked = body.locked || {};
      state.locked = Number(locked.USDT) || 0;
      if (state.locked > 0) state.cash += state.locked;   // المتاح + المحجوز
      state.holdings = holdingsFrom(balances);
      state.asOf = Date.now();
      if (!state.holdings.length) { render(); return; }
      var symbols = state.holdings.map(function (h) { return h.symbol; }).slice(0, 50);
      return getJson('/api/stocks/quotes?symbols=' + encodeURIComponent(symbols.join(','))).then(function (q) {
        state.quotes = q.quotes || {};
      });
    }).catch(function (e) {
      state.error = e.message || 'fetch_failed';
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
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) load();
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();

  window.ApexWalletStocks = { reload: load, state: state };
})();
