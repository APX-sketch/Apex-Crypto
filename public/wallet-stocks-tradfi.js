/* ===== تبويب «الأسهم» في المحفظة: ربط مباشر بمحفظة التمويل التقليدي =====
   المصدر: /api/stocks/trade/portfolio — نفس بيانات صفحة الأسواق (التمويل التقليدي).
   يعرض لكل سهم: الكمية، المبلغ المودع (متوسط التكلفة)، القيمة الحالية، والربح/الخسارة. */
(function () {
  'use strict';
  var API = '/api/stocks/trade/portfolio';
  var root = document.getElementById('view-stocks');
  if (!root) return;

  var S = { data: null, at: 0, busy: false, connErr: false, authErr: false, guardTimer: null, loadedOnce: false };
  var REFRESH_MS = 15000;

  function byId(id) { return document.getElementById(id); }
  function n(v) { var x = Number(v); return isFinite(x) ? x : 0; }
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function token() {
    try {
      var s = JSON.parse(localStorage.getItem('skygo_session') || '{}') || {};
      return s.token || localStorage.getItem('apex_token') || '';
    } catch (e) { return ''; }
  }
  function num(v, d) {
    try { return n(v).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }); }
    catch (e) { return String(n(v)); }
  }
  function dollars(v) {
    var x = n(v), d = (Math.abs(x) > 0 && Math.abs(x) < 0.01) ? 4 : 2;
    return '$' + num(x, d);
  }
  function signed(v, d) {
    var x = n(v);
    return (x > 0 ? '+' : (x < 0 ? '\u2212' : '')) + num(Math.abs(x), d == null ? 2 : d);
  }
  function sgnPct(v) {
    var x = n(v);
    return (x > 0 ? '+' : (x < 0 ? '\u2212' : '')) + num(Math.abs(x), 2) + '%';
  }
  function qtyTxt(q) {
    try { return n(q).toLocaleString('en-US', { maximumFractionDigits: 6 }); }
    catch (e) { return String(n(q)); }
  }
  function clock() {
    var d = new Date();
    var p = function (x) { return (x < 10 ? '0' : '') + x; };
    return p(d.getHours()) + ':' + p(d.getMinutes());
  }
  function initials(h) {
    var code = String((h && h.code) || '').toUpperCase();
    var name = String((h && h.name) || '').trim();
    if (/^[A-Z]/.test(code)) return code.slice(0, 2);
    var words = name.split(/\s+/).filter(Boolean);
    if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
    if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
    return code.slice(0, 2) || 'ST';
  }
  /* شعار السهم الحقيقي من وسيط الخادم (/api/stock-logo) — ولو تعذّر نرجع للحروف */
  function logo(h) {
    var box = el('div', 'stk-logo');
    var ini = initials(h);
    var raw = String((h && h.code) || '').toUpperCase().replace(/^HK\s*/, '').replace(/\.HK$/, '').trim();
    var src = '';
    if (/^\d{3,5}$/.test(raw) || /^[A-Z][A-Z0-9.\-]{0,9}$/.test(raw)) src = '/api/stock-logo/' + encodeURIComponent(raw);
    if (!src) { box.textContent = ini; return box; }
    box.appendChild(el('span', 'stk-ini', ini));
    var img = new Image();
    img.alt = '';
    img.loading = 'lazy';
    img.decoding = 'async';
    img.referrerPolicy = 'no-referrer';
    img.addEventListener('error', function () { if (img.parentNode) img.parentNode.removeChild(img); });
    img.src = src;
    box.appendChild(img);
    return box;
  }

  function go(code) {
    if (!code) return;
    location.href = 'markets.html?symbol=' + encodeURIComponent(String(code));
  }

  var ICON = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M3 17l6-6 4 4 8-8M21 7v5h-5"></path></svg>';

  function setCard(id, text, unit) {
    var e = byId(id);
    if (!e) return;
    e.textContent = text;
    if (unit) {
      var u = document.createElement('span');
      u.className = 'stk-cu';
      u.textContent = unit;
      e.appendChild(u);
    }
  }

  /* «نقد الأسهم» في هذه المنصة هو نفسه رصيد USDT الفوري — نخفيه من تبويب الأسهم
     حتى يبقى التبويب لرصيد الأسهم فقط ولا يبدو الفوري مدمجاً معه. */
  function hideCashCard() {
    var c = byId('stkCash');
    if (!c) return;
    var card = (c.closest ? c.closest('.stk-card') : null) || c.parentElement;
    if (card) { card.hidden = true; if (card.style.display !== 'none') card.style.display = 'none'; }
    var grid = card && card.parentElement;
    if (grid && grid.style.gridTemplateColumns !== 'repeat(2,1fr)') grid.style.gridTemplateColumns = 'repeat(2,1fr)';
  }

  function emptyBox(title, text, btnText, onBtn) {
    var box = el('div', 'stk-empty');
    var ic = el('span', 'stk-eico');
    ic.innerHTML = ICON;
    box.appendChild(ic);
    box.appendChild(el('b', '', title));
    box.appendChild(el('p', '', text));
    if (btnText) {
      var b = el('button', 'stk-btn', btnText);
      b.type = 'button';
      b.addEventListener('click', function (e) { e.preventDefault(); if (onBtn) onBtn(); });
      box.appendChild(b);
    }
    return box;
  }

  function loadingRows() {
    var list = byId('stkList');
    if (!list) return;
    list.setAttribute('aria-busy', 'true');
    list.replaceChildren();
    for (var i = 0; i < 3; i++) {
      var r = el('div', 'stk-sk');
      var a = el('i'); a.style.width = '38px'; a.style.height = '38px'; a.style.borderRadius = '12px';
      var m = el('div'); m.style.flex = '1';
      var b1 = el('i'); b1.style.width = '45%'; b1.style.marginBottom = '8px';
      var b2 = el('i'); b2.style.width = '72%'; b2.style.height = '10px';
      m.append(b1, b2);
      r.append(a, m);
      list.appendChild(r);
    }
  }

  function row(h) {
    var code = String(h.code || '');
    var r = el('div', 'stk-row');
    r.setAttribute('role', 'button');
    r.tabIndex = 0;
    r.dataset.code = code;

    r.appendChild(logo(h));

    var mid = el('div', 'stk-mid');
    var l1 = el('div', 'stk-l1');
    l1.appendChild(el('b', '', code));
    l1.appendChild(el('span', 'stk-mkt', String(h.market || '').toLowerCase() === 'hk' ? 'HK' : 'US'));
    mid.appendChild(l1);
    if (h.name) mid.appendChild(el('div', 'stk-l2', h.name));

    var l3 = el('div', 'stk-l2 stk-meta');
    var mCost = el('span', 'stk-meta-i'); mCost.appendChild(el('span', '', 'المودع ')); mCost.appendChild(el('b', '', dollars(h.costUsd)));
    var mAvg = el('span', 'stk-meta-i'); mAvg.appendChild(el('span', '', 'متوسط التكلفة ')); mAvg.appendChild(el('b', '', dollars(h.avgCostUsd)));
    var mQty = el('span', 'stk-meta-i'); mQty.appendChild(el('span', '', 'الكمية ')); mQty.appendChild(el('b', '', qtyTxt(h.qty)));
    l3.append(mCost, mAvg, mQty);
    mid.appendChild(l3);
    r.appendChild(mid);

    var rt = el('div', 'stk-rt');
    rt.appendChild(el('div', 'stk-val', dollars(h.valueUsd)));
    var p = n(h.pnlPct), u = p > 0, dn = p < 0;
    rt.appendChild(el('div', 'stk-pct ' + (u ? 'up' : dn ? 'dn' : 'flat'), sgnPct(p)));
    rt.appendChild(el('div', 'stk-pnl ' + (u ? 'up' : dn ? 'dn' : 'flat'), signed(h.pnlUsd) + ' USDT'));
    r.appendChild(rt);

    r.addEventListener('click', function () { go(code); });
    r.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(code); }
    });
    return r;
  }

  var painted = null;
  S.sig = '';

  function dataSig(d) {
    var hs = (d.holdings || []).map(function (h) {
      return [h.code, h.market, h.qty, h.avgCostUsd, h.price, h.priceUsd, h.valueUsd, h.costUsd, h.pnlUsd, h.pnlPct, h.name].join('|');
    }).sort().join('~');
    var sm = d.summary || {}, u = d.usdt || {};
    return hs + '#' + [sm.holdingsValueUsd, sm.holdingsCostUsd, sm.pnlUsd, u.available, u.locked].join(',');
  }

  function paint() {
    var d = S.data;
    if (!d) return;
    var sig = dataSig(d);
    if (sig === S.sig && painted && intact()) {
      var a0 = byId('stkAsOf');
      if (a0) { a0.textContent = 'آخر تحديث ' + clock(); painted.asof = a0.textContent; }
      return;
    }
    S.sig = sig;
    var hs = (d.holdings || []).slice().sort(function (a, b) { return n(b.valueUsd) - n(a.valueUsd); });
    var sum = d.summary || {};
    var val = n(sum.holdingsValueUsd), cost = n(sum.holdingsCostUsd), pnl = n(sum.pnlUsd);
    var usdt = d.usdt || {};
    var cash = n(usdt.available), locked = n(usdt.locked);
    var pct = cost > 0 ? (pnl / cost) * 100 : 0;
    var cls = pnl > 0 ? 'up' : (pnl < 0 ? 'dn' : 'flat');

    /* البطاقة العلوية */
    var big = byId('stkBig');
    if (big) {
      big.textContent = num(val, 2); /* إجمالي قيمة الأسهم فقط (بدون النقد) */
      var sm = document.createElement('small');
      sm.textContent = 'USDT';
      big.appendChild(sm);
    }
    var day = byId('stkDay'), dv = byId('stkDayVal');
    if (day) {
      day.className = 'pnl ' + cls;
      var lb = day.querySelector('.cur');
      if (lb) lb.textContent = 'الربح/الخسارة غير المحققة';
    }
    if (dv) {
      dv.replaceChildren();
      if (!hs.length) dv.textContent = '\u2014';
      else {
        dv.appendChild(document.createTextNode(signed(pnl) + ' USDT'));
        dv.appendChild(el('span', 'stk-u', sgnPct(pct)));
      }
    }

    /* البطاقات الصغيرة — رصيد الأسهم فقط (بدون نقد الفوري) */
    hideCashCard();
    setCard('stkVal', num(val, 2), 'USDT');
    var cnt = byId('stkCnt');
    if (cnt) {
      cnt.textContent = String(hs.length);
      var cu = document.createElement('span');
      cu.className = 'stk-cu';
      cu.textContent = hs.length === 1 ? 'سهم' : 'أسهم';
      cnt.appendChild(cu);
    }
    var asof = byId('stkAsOf');
    if (asof) asof.textContent = 'آخر تحديث ' + clock();

    /* القائمة */
    var list = byId('stkList');
    if (list) {
      list.removeAttribute('aria-busy');
      list.replaceChildren();
      if (!hs.length) {
        list.appendChild(emptyBox('ما عندك أسهم بعد', 'اشترِ أسهمك الأولى من صفحة التمويل التقليدي وستظهر هنا مع المبلغ المودع ونسبة الربح أو الخسارة.', 'تداول الأسهم', function () { location.href = 'markets.html?tab=tradfi'; }));
      } else {
        hs.forEach(function (h) { list.appendChild(row(h)); });
        var mk = el('span'); mk.setAttribute('data-stk-own', '1'); mk.hidden = true; list.appendChild(mk);
      }
    }

    painted = {
      big: big ? big.textContent : '',
      val: byId('stkVal') ? byId('stkVal').textContent : '',
      cash: null,
      cnt: cnt ? cnt.textContent : '',
      day: dv ? dv.textContent : '',
      rows: hs.length
    };
  }

  function showError(kind) {
    var list = byId('stkList');
    if (!list) return;
    list.removeAttribute('aria-busy');
    list.replaceChildren();
    var auth = kind === 'auth';
    list.appendChild(emptyBox(
      auth ? 'انتهت الجلسة' : 'تعذّر تحميل محفظة الأسهم',
      auth ? 'سجّل الدخول من جديد لعرض أسهمك.' : 'تحقّق من الاتصال ثم أعد المحاولة.',
      auth ? 'تسجيل الدخول' : 'إعادة المحاولة',
      auth ? function () { location.href = 'login.html?next=wallet.html'; } : function () { load(true); }
    ));
    var note = byId('stkNote');
    if (note) { note.textContent = ''; note.classList.remove('warn'); }
    var asof = byId('stkAsOf');
    if (asof) asof.textContent = '\u2014';
  }

  async function load(force) {
    if (S.busy) return;
    if (!force && S.data && Date.now() - S.at < 4000) { paint(); return; }
    var t = token();
    if (!t) { showError('auth'); return; }
    S.busy = true;
    if (!S.loadedOnce) { loadingRows(); S.loadedOnce = true; }
    try {
      var ctl = new AbortController();
      var tm = setTimeout(function () { ctl.abort(); }, 12000);
      var r;
      try {
        r = await fetch(API, { cache: 'no-store', headers: { Accept: 'application/json', Authorization: 'Bearer ' + t }, signal: ctl.signal });
      } finally { clearTimeout(tm); }
      var d = null;
      try { d = await r.json(); } catch (e) {}
      if (!r.ok || !d || d.ok !== true) {
        var err = new Error((d && d.error) || ('http_' + r.status));
        err.auth = r.status === 401 || r.status === 403;
        throw err;
      }
      S.data = d;
      S.at = Date.now();
      S.connErr = false;
      S.authErr = false;
      paint();
    } catch (e) {
      if (!S.data) {
        S.loadedOnce = false;
        S.connErr = true;
        S.authErr = !!(e && e.auth);
        showError(e && e.auth ? 'auth' : 'net');
      }
    } finally { S.busy = false; }
  }

  /* حارس: إن أعاد سكربت قديم رسم التبويب فارغاً نعيد رسم بياناتنا */
  function intact() {
    if (!painted) return true;
    var big = byId('stkBig'), val = byId('stkVal'), cnt = byId('stkCnt'), dv = byId('stkDayVal'), asof = byId('stkAsOf');
    if (!big || big.textContent !== painted.big) return false;
    if (val && val.textContent !== painted.val) return false;
    if (cnt && cnt.textContent !== painted.cnt) return false;
    if (dv && dv.textContent !== painted.day) return false;
    var list = byId('stkList');
    if (list) {
      if (painted.rows > 0 && !list.querySelector('[data-stk-own]')) return false;
      if (painted.rows === 0 && !list.querySelector('.stk-empty')) return false;
    }
    return true;
  }

  var guardBusy = false;
  var guard = new MutationObserver(function () {
    if (guardBusy || !painted) return;
    if (!root.classList.contains('on') || !S.data) return;
    if (intact()) return;
    /* إصلاح فوري داخل نفس الدورة قبل أن يرسم المتصفح أي إطار فارغ */
    guardBusy = true;
    try { paint(); } finally { guardBusy = false; }
  });
  guard.observe(root, { childList: true, subtree: true, characterData: true });

  new MutationObserver(function () {
    if (!root.classList.contains('on')) return;
    if (Date.now() - S.at > 5000) load(true);
    else if (S.data) paint();
  }).observe(root, { attributes: true, attributeFilter: ['class'] });

  var tab = document.getElementById('stkTab');
  if (tab) {
    tab.addEventListener('click', function () {
      try { if (typeof window.switchAccView === 'function') window.switchAccView('stocks'); else root.classList.add('on'); } catch (e) { root.classList.add('on'); }
      setTimeout(function () { if (root.classList.contains('on')) load(); }, 30);
    });
  }

  setInterval(function () {
    if (!document.hidden && root.classList.contains('on')) load();
  }, REFRESH_MS);
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && root.classList.contains('on')) load();
  });

  hideCashCard();
  if (root.classList.contains('on')) load(true);
  window.WalletStocksTradfi = { refresh: function () { return load(true); } };
})();
