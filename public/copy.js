/* ===== نسخ التداول — صفحة عامة + بروفايل متداول + صفحتي ===== */
(function () {
  'use strict';
  var view = document.getElementById('cpView');
  var sub = document.getElementById('cpSub');
  var sheet = document.getElementById('cpSheet');
  var sheetB = document.getElementById('cpSheetB');
  var sheetT = document.getElementById('cpSheetT');

  var S = { board: null, prof: null, days: 30, tab: 'all', me: false, err: null };
  var TABS = [{ k: 'all', t: 'عام' }, { k: 'private', t: 'خاص' }, { k: 'signal', t: 'إشارة' }];
  var RISK = { low: 'مخاطرة منخفضة', mid: 'مخاطرة متوسطة', high: 'مخاطرة عالية' };
  var PAL = ['#e0a615', '#3fa9f5', '#0ecb81', '#b57cff', '#f6465d', '#5ad1c8'];

  /* ---------- أدوات ---------- */
  function $(s, r) { return (r || document).querySelector(s); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; }); }
  function num(v) { return v == null || v === '' || isNaN(v) ? null : Number(v); }
  function money(v, d) {
    var n = num(v); if (n == null) return '—';
    var a = Math.abs(n);
    if (a >= 1e6) return (n / 1e6).toFixed(a >= 1e7 ? 0 : 1) + 'M';
    if (a >= 1e3) return (n / 1e3).toFixed(a >= 1e4 ? 0 : 1) + 'K';
    return n.toFixed(d == null ? 2 : d);
  }
  function pct(v, d) { var n = num(v); return n == null ? '—' : (n > 0 ? '+' : '') + n.toFixed(d == null ? 1 : d) + '%'; }
  function sgn(v) { var n = num(v); return n == null ? 'zero' : n > 0 ? 'up' : n < 0 ? 'dn' : 'zero'; }
  function full(v){var n=num(v);return n==null?'—':n.toLocaleString('en-US',{maximumFractionDigits:0});}
  function dAr(d){return d===365?'خلال سنة':(d===30?'٣٠ يوم':d===90?'٩٠ يوم':d===7?'٧ أيام':d+' يوم');}
  function dt(t) { if (!t) return '—'; var d = new Date(Number(t)); return ('0' + d.getDate()).slice(-2) + '/' + ('0' + (d.getMonth() + 1)).slice(-2); }
  function initials(n) {
    var p = String(n || '?').trim().split(/\s+/); return ((p[0] || '?')[0] + (p[1] ? p[1][0] : '')).toUpperCase();
  }
  function avClass(id) { return 'cp-av' + (Number(id) % 4 ? ' g' + (Number(id) % 4) : ''); }
  function toast(m) {
    var el = document.querySelector('.cp-toast');
    if (!el) { el = document.createElement('div'); el.className = 'cp-toast'; document.body.appendChild(el); }
    el.textContent = m; el.classList.add('on');
    clearTimeout(el._t); el._t = setTimeout(function () { el.classList.remove('on'); }, 2200);
  }
  function api(path) {
    return fetch(path, { credentials: 'include', headers: { accept: 'application/json' } }).then(function (r) {
      if (r.status === 401) { var e = new Error('auth'); e.code = 401; throw e; }
      return r.json().then(function (j) { if (!r.ok || j.ok === false) { var e2 = new Error(j.error || 'http_' + r.status); e2.code = r.status; throw e2; } return j; });
    });
  }

  /* ---------- الهيدر ---------- */
  var back = document.getElementById('cpBack');
  back.addEventListener('click', function () {
    if (location.hash && location.hash !== '#/') location.hash = '#/';
    else if (history.length > 1) history.back();
    else location.href = '/';
  });
  document.getElementById('cpMe').addEventListener('click', function () { location.hash = '#/me'; });

  /* ---------- توجيه ---------- */
  function route() {
    var h = location.hash || '#/';
    var m = /^#\/t\/(\d+)/.exec(h);
    if (m) return openProfile(Number(m[1]));
    if (h === '#/me') return openMe();
    return openBoard();
  }
  window.addEventListener('hashchange', route);

  /* ---------- الرئيسية / المتداولون ---------- */
  function openBoard() {
    S.me = false;
    sub.textContent = 'كوّن صفحتك وخلي غيرك ينسخ صفقاتك';
    if (S.board) { renderBoard(); return; }
    view.innerHTML = '<div class="cp-skel"><i></i><i></i><i></i><i></i></div>';
    api('/api/copy/board').then(function (j) { S.board = j; renderBoard(); })
      .catch(function (e) { authOrError(e, openBoard); });
  }

  function renderBoard() {
    var b = S.board || { traders: [], stats: {}, isTrader: false };
    var all = b.traders || [];
    var list = all.filter(function (t) {
      if (S.tab === 'private') return t.wallet === 'private';
      if (S.tab === 'signal') return /إشار/.test(t.strategy || '') || /إشار/.test(t.bio || '');
      return true;
    });

    var h = '';
    h += '<div class="cp-hero">' +
      '<div><b dir="ltr">' + money(b.stats && b.stats.traders, 0) + '</b><span>متداول منشور</span></div>' +
      '<div><b dir="ltr">' + money(b.stats && b.stats.aum, 0) + '</b><span>رأس مال منسوخ USDT</span></div>' +
      '<div><b dir="ltr">' + money(b.stats && b.stats.copies, 0) + '</b><span>علاقة نسخ</span></div>' +
      '</div>';

    h += '<div class="cp-tabs" role="tablist">' + TABS.map(function (t) {
      return '<button class="cp-tab" role="tab" type="button" data-tab="' + t.k + '" aria-selected="' + (S.tab === t.k) + '">' + t.t + '</button>';
    }).join('') + '</div>';

    if (!list.length) {
      h += '<div class="cp-panel"><div class="cp-empty">' +
        (all.length ? 'ما في متداولين بهذا التصنيف بعد.' : 'ما في صفحات منشورة بعد — كن أول واحد ينشر صفحته.') +
        '</div><button class="cp-btn wide" type="button" data-act="me">افتح صفحتي</button></div>';
    } else {
      h += '<div class="cp-list">' + list.map(card).join('') + '</div>';
    }

    view.innerHTML = h;
    [].forEach.call(view.querySelectorAll('.cp-tab'), function (btn) {
      btn.addEventListener('click', function () { S.tab = btn.getAttribute('data-tab'); renderBoard(); });
    });
    [].forEach.call(view.querySelectorAll('[data-act="me"]'), function (b2) {
      b2.addEventListener('click', function () { location.hash = '#/me'; });
    });
    bindCards();
  }

  function card(t) {
    return '<article class="cp-card" data-go="' + t.id + '">' +
      '<div class="cp-c-h">' +
        '<div class="' + avClass(t.id) + '">' + esc(initials(t.name)) + '</div>' +
        '<div class="cp-c-id"><b>' + esc(t.name) + (t.rating ? ' <i class="cp-mini">★ ' + Number(t.rating).toFixed(1) + '</i>' : '') + '</b><span>' +
          esc(t.strategy || (t.kind === 'spot' ? 'تداول سبوت' : 'عقود آجلة')) + '</span></div>' +
        '<div class="cp-roi"><b class="' + sgn(t.roi30) + '" dir="ltr">' + pct(t.roi30) + '</b><span>آخر ٣٠ يوم</span></div>' +
      '</div>' +
      '<div class="cp-m3">' +
        '<div><b dir="ltr" class="' + sgn(t.pnl30) + '">' + money(t.pnl30) + '</b><span>صافي الربح USDT</span></div>' +
        '<div><b dir="ltr">' + money(t.aum) + '</b><span>رأس مال منسوخ</span></div>' +
        '<div><b dir="ltr">' + money(t.copiers, 0) + '</b><span>نسّاخ</span></div>' +
      '</div>' +
      '<div class="cp-c-f">' +
        '<span class="chip">' + esc(RISK[t.risk] || RISK.mid) + '</span>' +
        '<span class="chip gold">عمولة ' + (Number(t.fee) || 0) + '%</span>' +

        '<button class="cp-btn' + (t.mine ? ' alt' : '') + '" type="button" data-go="' + t.id + '">' + (t.mine ? 'صفحته' : 'نسخ الآن') + '</button>' +
      '</div>' +
    '</article>';
  }

  function bindCards() {
    [].forEach.call(view.querySelectorAll('[data-go]'), function (el) {
      el.addEventListener('click', function () { location.hash = '#/t/' + el.getAttribute('data-go'); });
    });
  }

  /* ---------- بروفايل ---------- */
  function openProfile(id) {
    S.me = false;
    sub.textContent = 'صفحة المتداول';
    view.innerHTML = '<div class="cp-skel"><i></i><i></i><i></i></div>';
    loadProfile(id);
  }

  function loadProfile(id) {
    api('/api/copy/profile/' + id + '?days=' + S.days).then(function (j) {
      S.prof = j; renderProfile(j);
    }).catch(function (e) {
      if (e.code === 404) { view.innerHTML = '<div class="cp-panel"><div class="cp-empty">هاي الصفحة ما موجودة أو انشالت.</div></div>'; return; }
      authOrError(e, function () { loadProfile(id); });
    });
  }

  function renderProfile(j) {
    var t = j.trader, s = j.stats;
    var h = '';
    h += '<section class="cp-pf">' +
      '<div class="cp-pf-h">' +
        '<div class="' + avClass(t.id) + ' lg">' + esc(initials(t.name)) + '</div>' +
        '<div class="cp-pf-id">' +
          '<h1>' + esc(t.name) +
            '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l2.5 5.4 5.9.8-4.3 4.2 1 5.9L12 16.6 6.9 19.3l1-5.9L3.6 9.2l5.9-.8z" fill="currentColor" stroke="none"/></svg>' +
          '</h1>' +
          '<p>' + esc(t.strategy || (t.kind === 'spot' ? 'تداول سبوت' : 'عقود آجلة')) + ' · ' + esc(RISK[t.risk] || RISK.mid) + '</p>' +
          '<div class="cp-stars">' + stars(s.rating) + '<span style="margin-inline-start:4px">' + (s.rating ? Number(s.rating).toFixed(1) : '—') + ' (' + (s.reviews || 0) + ')</span></div>' +
        '</div>' +
      '</div>' +
      (t.bio ? '<p class="cp-pf-bio">' + esc(t.bio) + '</p>' : '') +
      '<div class="cp-pf-f">' +
        '<button class="cp-btn" type="button" data-act="copy">نسخ هذا المتداول</button>' +
        '<button class="cp-btn alt" type="button" data-act="share">مشاركة الصفحة</button>' +
      '</div>' +
    '</section>';

    h += '<div class="cp-grid">' +
      kpi('نسبة الربح ' + dAr(j.days), pct(s.roi30), sgn(s.roi30)) +
      kpi('صافي الربح ' + dAr(j.days), money(s.pnl30) + ' <small>USDT</small>', sgn(s.pnl30)) +
      kpi('نسبة الصفقات الرابحة', s.winRate == null ? '—' : s.winRate.toFixed(1) + '%') +
      kpi('عدد الصفقات المغلقة', money(s.trades, 0)) +
      kpi('رأس مال منسوخ', money(s.aum) + ' <small>USDT</small>') +
      kpi('نسّاخ', money(s.copiers, 0)) +
    '</div>';

    /* منحنى الأرباح */
    h += '<section class="cp-panel">' +
      '<div class="cp-panel-h"><div><b>منحنى الأرباح</b><div style="font-size:11px;color:var(--mut)">تراكمي على الصفقات المغلقة' + (s.vault ? ' (من رأس مال ' + full(s.vault) + ' USDT)' : '') + '</div></div>' +
        '<div class="cp-ranges" role="tablist">' + [7, 30, 90, 365].map(function (d) {
          return '<button type="button" role="tab" data-days="' + d + '" aria-selected="' + (j.days === d) + '">' + (d === 365 ? 'سنة' : d + 'ي') + '</button>';
        }).join('') + '</div></div>' +
      '<div id="cpChart" class="cp-chart"></div>' +
      '</section>';

    /* التوزيع */
    h += '<section class="cp-panel">' +
      '<div class="cp-panel-h"><b>توزيع الأصول</b><span>' + (j.allocMode === 'open' ? 'المراكز المفتوحة حالياً' : j.allocMode === 'trades' ? 'حسب الصفقات المغلقة' : '') + '</span></div>' +
      (j.alloc.length ? '<div class="cp-donut">' + donut(j.alloc) + legend(j.alloc) + '</div>' +
        '<p class="cp-note">' + (j.allocMode === 'open' ? 'النسبة محسوبة من هامش المراكز المفتوحة فعلياً بهذا الحساب.' : 'ما في مراكز مفتوحة هلق، فالنسبة محسوبة من عدد الصفقات المغلقة لكل أصل.') + '</p>'
        : '<div class="cp-empty">ما في بيانات توزيع بعد.</div>') +
      '</section>';

    /* آخر الصفقات */
    h += '<section class="cp-panel">' +
      '<div class="cp-panel-h"><b>آخر الصفقات المغلقة</b><span>' + (j.recent.length || 0) + ' صفقة</span></div>' +
      (j.recent.length ? '<div class="cp-tr h"><span>الزوج</span><span>التاريخ</span><span>ROI</span><span style="text-align:left">PnL</span></div>' +
        j.recent.map(function (r) {
          return '<div class="cp-tr"><span class="sym" dir="ltr">' + esc(r.symbol) + '</span><span class="tm">' + dt(r.t) + '</span>' +
            '<span class="' + sgn(r.roi) + '" dir="ltr">' + pct(r.roi, 2) + '</span>' +
            '<span class="val ' + sgn(r.pnl) + '" dir="ltr">' + money(r.pnl) + '</span></div>';
        }).join('') : '<div class="cp-empty">ما في صفقات مغلقة بعد.</div>') +
      '</section>';

    view.innerHTML = h;

    drawChart(j);

    [].forEach.call(view.querySelectorAll('[data-days]'), function (b) {
      b.addEventListener('click', function () {
        S.days = Number(b.getAttribute('data-days'));
        [].forEach.call(view.querySelectorAll('[data-days]'), function (x) { x.setAttribute('aria-selected', String(x === b)); });
        loadProfile(t.id);
      });
    });
    var cbtn = view.querySelector('[data-act="copy"]');
    if (cbtn) cbtn.addEventListener('click', function () { confirmCopy(t, s); });
    var sbtn = view.querySelector('[data-act="share"]');
    if (sbtn) sbtn.addEventListener('click', function () { share(location.origin + '/copy.html#/t/' + t.id, t.name); });
  }

  function kpi(label, val, cls) {
    return '<div class="cp-kpi"><span>' + esc(label) + '</span><b class="' + (cls || '') + '" dir="ltr">' + val + '</b></div>';
  }
  function stars(r) {
    var n = Math.round(Number(r) || 0), o = '';
    for (var i = 1; i <= 5; i++) o += '<i class="' + (i <= n ? 'on' : '') + '"></i>';
    return o;
  }

  /* ---------- رسم المنحنى ---------- */
  function drawChart(j) {
    var box = document.getElementById('cpChart');
    if (!box) return;
    var pts = j.series || [];
    if (!pts.length) { box.innerHTML = '<div class="cp-empty">ما في صفقات مغلقة بهالمدة — المنحنى بيظهر أول ما تتسجّل صفقة.</div>'; return; }
    var W = 620, H = 196, padL = 6, padR = 6, padT = 12, padB = 20;
    var ys = pts.map(function (p) { return p.pnl; });
    var mn = Math.min(0, Math.min.apply(null, ys)), mx = Math.max(0, Math.max.apply(null, ys));
    if (mx === mn) { mx += 1; mn -= 1; }
    var span = mx - mn;
    var x = function (i) { return padL + (pts.length === 1 ? (W - padL - padR) : (i / (pts.length - 1)) * (W - padL - padR)); };
    var y = function (v) { return padT + (1 - (v - mn) / span) * (H - padT - padB); };

    var d = '', last = pts[pts.length - 1].pnl, up = last >= 0;
    var col = up ? 'var(--up)' : 'var(--dn)';
    pts.forEach(function (p, i) { d += (i ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(p.pnl).toFixed(1) + ' '; });
    var area = d + 'L' + x(pts.length - 1).toFixed(1) + ' ' + y(0).toFixed(1) + ' L' + x(0).toFixed(1) + ' ' + y(0).toFixed(1) + ' Z';

    var g = '';
    for (var i = 0; i <= 3; i++) {
      var gy = padT + (i / 3) * (H - padT - padB);
      g += '<line class="grid" x1="' + padL + '" y1="' + gy.toFixed(1) + '" x2="' + (W - padR) + '" y2="' + gy.toFixed(1) + '"/>';
    }
    var zy = y(0).toFixed(1);

    box.innerHTML = '<svg viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none" role="img" aria-label="منحنى الأرباح">' +
      '<defs><linearGradient id="cpG" x1="0" y1="0" x2="0" y2="1">' +
        '<stop offset="0" stop-color="' + (up ? '#0ecb81' : '#f6465d') + '" stop-opacity=".34"/>' +
        '<stop offset="1" stop-color="' + (up ? '#0ecb81' : '#f6465d') + '" stop-opacity="0"/>' +
      '</linearGradient></defs>' +
      g +
      '<line x1="' + padL + '" y1="' + zy + '" x2="' + (W - padR) + '" y2="' + zy + '" stroke="var(--line)" stroke-dasharray="3 4"/>' +
      '<path class="area" d="' + area + '" fill="url(#cpG)"/>' +
      '<path class="line" d="' + d + '" stroke="' + col + '"/>' +
      '<circle class="last" cx="' + x(pts.length - 1).toFixed(1) + '" cy="' + y(last).toFixed(1) + '" r="4" fill="' + col + '"/>' +
    '</svg>';
  }

  /* ---------- دونات ---------- */
  function donut(alloc) {
    var C = 2 * Math.PI * 54, off = 0, segs = '';
    alloc.forEach(function (a, i) {
      var len = Math.max(0, (a.pct / 100) * C);
      segs += '<circle cx="66" cy="66" r="54" stroke="' + PAL[i % PAL.length] + '" stroke-dasharray="' + len.toFixed(2) + ' ' + (C - len).toFixed(2) + '" stroke-dashoffset="' + (-off).toFixed(2) + '"/>';
      off += len;
    });
    return '<svg viewBox="0 0 132 132" aria-hidden="true">' + segs +
      '<text class="mid" x="66" y="70">' + (alloc.length > 1 ? alloc.length + ' أصول' : 'أصل') + '</text></svg>';
  }
  function legend(alloc) {
    return '<div class="cp-legend">' + alloc.map(function (a, i) {
      return '<div><em style="background:' + PAL[i % PAL.length] + '"></em><span dir="ltr">' + esc(a.symbol) + '</span><b dir="ltr">' + a.pct.toFixed(1) + '%</b></div>';
    }).join('') + '</div>';
  }

  /* ---------- نسخ / مشاركة ---------- */
  function confirmCopy(t, s) {
    sheetT.textContent = 'نسخ ' + t.name;
    sheetB.innerHTML = '<div class="cp-rows">' +
      '<div class="cp-row"><span>نسبة الربح آخر ٣٠ يوم</span><b class="' + sgn(s.roi30) + '" dir="ltr">' + pct(s.roi30) + '</b></div>' +
      '<div class="cp-row"><span>عمولة الأرباح</span><b dir="ltr">' + (Number(t.fee) || 0) + '%</b></div>' +
      '<div class="cp-row"><span>المخاطرة</span><b>' + esc(RISK[t.risk] || RISK.mid) + '</b></div>' +
      '<div class="cp-row"><span>نوع الحساب</span><b>' + (t.wallet === 'private' ? 'خاص (بدعوة)' : 'عام') + '</b></div>' +
      '</div>' +
      '<div class="cp-fld" style="margin-top:12px"><label for="cpAmt">رأس المال المخصّص للنسخ (USDT)</label>' +
      '<input id="cpAmt" type="number" inputmode="decimal" min="0" step="1" placeholder="0.00"></div>' +
      '<p class="cp-hint">المبلغ بينخصم من محفظة النسخ عندك، وما بينفّذ أي أمر قبل ما تتأكد.</p>' +
      '<div class="cp-msg" id="cpM"></div>' +
      '<button class="cp-btn wide" type="button" id="cpGo" style="margin-top:10px">تأكيد النسخ</button>';
    openSheet();
    document.getElementById('cpGo').addEventListener('click', function () {
      var amt = Number(document.getElementById('cpAmt').value) || 0;
      var msg = document.getElementById('cpM');
      if (!(amt > 0)) { msg.className = 'cp-msg err'; msg.textContent = 'اكتب مبلغ أكبر من صفر.'; return; }
      var b = this; b.disabled = true; b.textContent = 'عمّال...';
      fetch('/api/copy/start', {
        method: 'POST', credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ trader_id: t.id, amount: amt })
      }).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
        .then(function (o) {
          if (o.ok && o.j.ok !== false) {
            msg.className = 'cp-msg ok'; msg.textContent = 'تم النسخ ✔ صار بإمكانك متابعة الصفقات.';
            b.textContent = 'تم'; S.board = null;
            setTimeout(function () { closeSheet(); }, 900);
          } else {
            b.disabled = false; b.textContent = 'تأكيد النسخ';
            msg.className = 'cp-msg err';
            var em = o.j.error; msg.textContent = em === 'insufficient_copy_balance' ? 'الرصيد بمحفظة النسخ ما بيكفي — عبّيها من صفحة المحفظة.' : em === 'cannot_copy_self' ? 'ما بتقدر تنسخ حالك.' : em === 'trader_not_found' ? 'هادا المتداول ما عاد متاح.' : 'ما زبطت، جرّب بعد شوي.';
          }
        }).catch(function () {
          b.disabled = false; b.textContent = 'تأكيد النسخ';
          msg.className = 'cp-msg err'; msg.textContent = 'مشكلة اتصال، جرّب كمان مرة.';
        });
    });
  }

  function share(url, name) {
    if (navigator.share) { navigator.share({ title: name, url: url }).catch(function () { }); return; }
    var done = function () { toast('انسخ الرابط من الحقل'); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(url).then(function () { toast('انسخ الرابط ✔'); }, done);
    else done();
  }

  /* ---------- صفحتي ---------- */
  function openMe() {
    S.me = true;
    sub.textContent = 'صفحتك العامة — بتظهر لكل المستخدمين';
    view.innerHTML = '<div class="cp-skel"><i></i><i></i></div>';
    api('/api/copy/board').then(function (j) {
      S.board = j;
      var mine = (j.traders || []).filter(function (t) { return t.mine; })[0];
      if (mine) { S.days = 30; return api('/api/copy/profile/' + mine.id).then(function (p) { renderMeForm(p); }); }
      renderMeForm(null);
    }).catch(function (e) { authOrError(e, openMe); });
  }

  function renderMeForm(p) {
    var t = p ? p.trader : null;
    var s = p ? p.stats : null;
    var h = '';
    if (t) {
      h += '<section class="cp-panel">' +
        '<div class="cp-panel-h"><b>صفحتك منشورة</b><span class="chip up">ظاهرة للكل</span></div>' +
        '<div class="cp-pf-h" style="margin-bottom:10px">' +
          '<div class="' + avClass(t.id) + ' lg">' + esc(initials(t.name)) + '</div>' +
          '<div class="cp-pf-id"><h1>' + esc(t.name) + '</h1><p>' + esc(t.strategy || '—') + ' · ' + esc(RISK[t.risk] || '') + '</p></div>' +
        '</div>' +
        '<div class="cp-grid" style="margin:0 0 10px">' +
          kpi('نسبة الربح ٣٠ يوم', pct(s.roi30), sgn(s.roi30)) +
          kpi('صافي الربح ٣٠ يوم', money(s.pnl30), sgn(s.pnl30)) +
          kpi('نسّاخ', money(s.copiers, 0)) +
        '</div>' +
        '<button class="cp-btn wide" type="button" data-act="mine">افتح صفحتي العامة</button>' +
      '</section>';
    }

    h += '<section class="cp-panel">' +
      '<div class="cp-panel-h"><b>' + (t ? 'تعديل بيانات الصفحة' : 'أنشئ صفحتك') + '</b><span>' + (t ? '' : 'دقيقة وحدة') + '</span></div>' +
      '<form class="cp-form" id="cpF" novalidate>' +
        '<div class="cp-fld"><label for="fName">الاسم اللي بيظهر للناس</label>' +
          '<input id="fName" name="display_name" maxlength="60" required value="' + esc(t ? t.name : '') + '" placeholder="مثال: أبو محمد — سوينغ"></div>' +
        '<div class="cp-fld"><label for="fBio">نبذة قصيرة</label>' +
          '<textarea id="fBio" name="bio" maxlength="300" placeholder="شو بتتداول، بأي أسلوب، وشو بيقدر يتوقع المنسّخ">' + esc(t ? t.bio : '') + '</textarea></div>' +
        '<div class="cp-2">' +
          '<div class="cp-fld"><label for="fStrat">نوع الصفحة</label><select id="fStrat" name="ptype">' +
            '<option value="copy"' + (t && !/إشار/.test(t.strategy || '') ? ' selected' : '') + '>نسخ تلقائي</option>' +
            '<option value="signal"' + (t && /إشار/.test(t.strategy || '') ? ' selected' : '') + '>إشارات فقط</option>' +
          '</select></div>' +
          '<div class="cp-fld"><label for="fKind">السوق</label><select id="fKind" name="kind">' +
            '<option value="futures"' + (t && t.kind === 'futures' ? ' selected' : '') + '>عقود آجلة</option>' +
            '<option value="spot"' + (t && t.kind === 'spot' ? ' selected' : '') + '>سبوت</option>' +
          '</select></div>' +
        '</div>' +
        '<div class="cp-fld"><label for="fTag">عنوان الاستراتيجية</label>' +
          '<input id="fTag" name="tag" maxlength="60" value="' + esc(t ? String(t.strategy || '').replace(/^إشارات ·\s*/, '') : '') + '" placeholder="مثال: سوينغ على العملات الكبيرة"></div>' +
        '<div class="cp-2">' +
          '<div class="cp-fld"><label for="fRisk">المخاطرة</label><select id="fRisk" name="risk">' +
            '<option value="low"' + (t && t.risk === 'low' ? ' selected' : '') + '>منخفضة</option>' +
            '<option value="mid"' + (!t || t.risk === 'mid' ? ' selected' : '') + '>متوسطة</option>' +
            '<option value="high"' + (t && t.risk === 'high' ? ' selected' : '') + '>عالية</option>' +
          '</select></div>' +
          '<div class="cp-fld"><label for="fFee">عمولة الأرباح %</label>' +
            '<input id="fFee" name="profit_share" type="number" min="0" max="50" step="1" value="' + (t ? Number(t.fee) || 0 : 10) + '"></div>' +
        '</div>' +
        '<div class="cp-fld"><label for="fVis">الظهور</label><select id="fVis" name="wallet">' +
          '<option value="public"' + (!t || t.wallet !== 'private' ? ' selected' : '') + '>عام — أي حد بيشوفها</option>' +
          '<option value="private"' + (t && t.wallet === 'private' ? ' selected' : '') + '>خاص — تظهر بتبويب «خاص»</option>' +
        '</select></div>' +
        '<p class="cp-hint">نِسَب الربح والصفقات بتنحسب من صفقاتك المسجّلة على المنصّة، ما بتنكتب بالإيد — لهيك صفحتك بتطلع مصداقية.</p>' +
        '<div class="cp-msg" id="cpFM"></div>' +
        '<button class="cp-btn wide" type="submit">' + (t ? 'حفظ التعديلات' : 'انشر صفحتي') + '</button>' +
      '</form>' +
    '</section>';

    view.innerHTML = h;
    var mineBtn = view.querySelector('[data-act="mine"]');
    if (mineBtn) mineBtn.addEventListener('click', function () { location.hash = '#/t/' + t.id; });
    var f = document.getElementById('cpF');
    f.addEventListener('submit', function (e) { e.preventDefault(); submitForm(f, !!t); });
  }

  function submitForm(f, editing) {
    var get = function (n) { var el = f.elements[n]; return el ? el.value : ''; };
    var msg = document.getElementById('cpFM');
    var name = String(get('display_name') || '').trim();
    if (name.length < 2) { msg.className = 'cp-msg err'; msg.textContent = 'اكتب اسم بيظهر للناس.'; return; }
    var tag = String(get('tag') || '').trim();
    var strategy = (get('ptype') === 'signal' ? 'إشارات · ' : '') + (tag || (get('ptype') === 'signal' ? 'إشارات تداول' : 'نسخ تلقائي'));
    var btn = f.querySelector('button[type="submit"]');
    btn.disabled = true; var old = btn.textContent; btn.textContent = 'عمّال...';
    fetch('/api/copy/apply', {
      method: 'POST', credentials: 'include',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        display_name: name, bio: get('bio'), strategy: strategy,
        kind: get('kind'), risk: get('risk'), wallet: get('wallet'),
        profit_share: Number(get('profit_share')) || 0
      })
    }).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
      .then(function (o) {
        btn.disabled = false; btn.textContent = old;
        if (o.ok && o.j.ok !== false) {
          msg.className = 'cp-msg ok'; msg.textContent = editing ? 'تم حفظ التعديلات ✔' : 'صفحتك صارت منشورة ✔';
          S.board = null;
          setTimeout(function () { openMe(); }, 700);
        } else {
          msg.className = 'cp-msg err';
          msg.textContent = o.j.error === 'name_required' ? 'الاسم مطلوب.' : 'ما زبطت، جرّب كمان مرة.';
        }
      }).catch(function () {
        btn.disabled = false; btn.textContent = old;
        msg.className = 'cp-msg err'; msg.textContent = 'مشكلة اتصال، جرّب كمان مرة.';
      });
  }

  /* ---------- مساعدات ---------- */
  function openSheet() { sheet.hidden = false; document.body.style.overflow = 'hidden'; }
  function closeSheet() { sheet.hidden = true; document.body.style.overflow = ''; }
  [].forEach.call(sheet.querySelectorAll('[data-close]'), function (el) { el.addEventListener('click', closeSheet); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !sheet.hidden) closeSheet(); });

  function authOrError(e, retry) {
    if (e && e.code === 401) {
      view.innerHTML = '<section class="cp-panel"><div class="cp-empty">لازم تسجّل دخول حتى تشوف المتداولين وتنسخ صفقاتهم.</div>' +
        '<button class="cp-btn wide" type="button" id="cpLogin">تسجيل الدخول</button></section>';
      var b = document.getElementById('cpLogin');
      if (b) b.addEventListener('click', function () { location.href = '/login.html?next=' + encodeURIComponent('/copy.html'); });
      return;
    }
    view.innerHTML = '<section class="cp-panel"><div class="cp-empty">صار خطأ بالتحميل.</div>' +
      '<button class="cp-btn wide" type="button" id="cpRetry">جرّب كمان مرة</button></section>';
    var r = document.getElementById('cpRetry');
    if (r) r.addEventListener('click', retry);
  }

  route();
})();
