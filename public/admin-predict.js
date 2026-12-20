/* توقّع — لوحة الأدمن: أرباح/خسائر/عمولات/سيولة، لكل مباراة ولكل مستخدم.
   • كل البيانات من تجميعات SQL على السيرفر (كاش ٢٠ ثانية) → لا حساب ثقيل بالمتصفح.
   • التوكن يُرسل بترويسة Authorization ولا يُخزَّن إلا على جهازك. */
(function () {
  'use strict';
  var API = '/api/predict/admin/summary';
  var KEY = 'pd_admin_token';
  var state = { token: '', data: null, tab: 'matches', q: '', err: '', busy: false, timer: null };

  var $ = function (id) { return document.getElementById(id); };
  var money = function (n) {
    var v = Number(n) || 0;
    var s = Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return (v < 0 ? '-' : '') + '$' + s;
  };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; }); };
  var dt = function (ts) {
    if (!ts) return '—';
    var d = new Date(Number(ts));
    var p = function (x) { return String(x).padStart(2, '0'); };
    return p(d.getDate()) + '/' + p(d.getMonth() + 1) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  };
  var statusChip = function (s) {
    var m = { live: ['live', 'مباشر'], ft: ['ft', 'انتهت'], pre: ['pre', 'قادمة'] }[s] || ['', '—'];
    return '<span class="st ' + m[0] + '">' + m[1] + '</span>';
  };

  function readToken() {
    try {
      var t = localStorage.getItem(KEY) || '';
      if (!t) {
        ['apex_admin_token', 'admin_token', 'adminToken', 'apexAdminToken'].some(function (k) {
          var v = localStorage.getItem(k); if (v) { t = v; return true; } return false;
        });
      }
      return t || '';
    } catch (e) { return ''; }
  }

  function chip(txt, cls) { $('apState').textContent = txt; $('apState').className = 'ap-chip ' + (cls || ''); }

  function login(on) {
    $('apLogin').hidden = !on;
    $('apMain').hidden = on;
    if (on) { $('apToken').focus(); chip('غير متصل', 'bad'); }
  }

  function load(showSpin) {
    if (state.busy) return;
    state.busy = true;
    if (showSpin) chip('جارٍ التحديث…', '');
    fetch(API, { headers: { Authorization: 'Bearer ' + state.token }, credentials: 'same-origin' })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (b) { return { ok: r.ok, status: r.status, b: b }; }); })
      .then(function (res) {
        state.busy = false;
        if (!res.ok) {
          state.err = res.status === 401 ? 'التوكن غير صحيح أو منتهي.' : 'تعذّر تحميل البيانات.';
          login(true); $('apErr').textContent = state.err;
          try { localStorage.removeItem(KEY); } catch (e) { }
          state.token = '';
          return;
        }
        state.data = res.b;
        login(false);
        chip('متصل · ' + new Date().toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' }), 'ok');
        render();
      })
      .catch(function () {
        state.busy = false;
        chip('انقطع الاتصال', 'bad');
      });
  }

  function kpis() {
    var t = (state.data && state.data.totals) || {};
    var net = Number(t.net) || 0;
    var cards = [
      ['إجمالي الرصيد (صافي المنصة)', money(net), net >= 0 ? 'up' : 'dn', 'محصّل − مدفوع', true],
      ['المحصّل النقدي (شامل المعلّق)', money(t.cash), 'gold', 'بعد التسويات = ' + money(t.cash - (t.openHeld || 0))],
      ['الرصيد المعلّق (قبل الإجمالي)', money(t.openHeld), 'gold', (t.open || 0) + ' مركز مفتوح'],
      ['خسائر المستخدمين', money(t.loss), 'up', 'أموال مراكز خسرت'],
      ['أرباح مدفوعة للمستخدمين', money(t.profit), 'dn', 'ربح فوق رأس المال'],
      ['العمولات (فرق السعر)', money(t.fees), 'gold', 'داخلة ضمن الصافي'],
      ['السيولة الكلية', money(t.liquidity), '', (t.positions || 0) + ' مركز · ' + (t.users || 0) + ' مستخدم'],
    ];
    $('apKpis').innerHTML = cards.map(function (c) {
      return '<div class="kpi ' + c[2] + (c[4] ? ' wide' : '') + '"><span>' + c[0] + '</span><b>' + c[1] + '</b><small>' + c[3] + '</small></div>';
    }).join('');
  }

  function table() {
    var d = state.data || {};
    var q = state.q.trim().toLowerCase();
    var head = '', body = '', foot = '';

    if (state.tab === 'matches') {
      head = '<tr><th>المباراة</th><th>الدوري</th><th>الحالة</th><th>السيولة</th><th>خسارة المستخدمين</th><th>أرباح مدفوعة</th><th>مدفوع (تسويات)</th><th>صافي المنصة</th><th>عمولات</th><th>مراكز</th><th>الوقت</th></tr>';
      var rows = (d.matches || []).filter(function (m) { return !q || (m.title + ' ' + m.league).toLowerCase().indexOf(q) >= 0; });
      body = rows.map(function (m) {
        return '<tr><td class="t" title="' + esc(m.title) + '">' + esc(m.title || m.id) + '</td>' +
          '<td>' + esc(m.league || '—') + '</td>' +
          '<td>' + statusChip(m.status) + '</td>' +
          '<td class="n">' + money(m.liquidity) + '</td>' +
          '<td class="up">' + money(m.loss) + '</td>' +
          '<td class="dn">' + money(m.profit) + '</td>' +
          '<td class="n">' + money(m.payout) + '</td>' +
          '<td class="' + (m.settled ? (m.net >= 0 ? 'up' : 'dn') : 'n') + '">' + (m.settled ? money(m.net) : '—') + '</td>' +
          '<td class="n">' + money(m.fees) + '</td>' +
          '<td>' + (m.positions || 0) + (m.open ? ' <span class="st pre">' + m.open + ' مفتوح</span>' : '') + '</td>' +
          '<td>' + dt(m.kickoff) + '</td></tr>';
      }).join('');
      var t = d.totals || {};
      foot = '<tr class="total"><td class="t">الإجمالي</td><td>—</td><td>—</td><td class="n">' + money(t.liquidity) +
        '</td><td class="up">' + money(t.loss) + '</td><td class="dn">' + money(t.profit) + '</td>' +
        '<td class="n">' + money(t.payout) + '</td><td class="' + (t.net >= 0 ? 'up' : 'dn') + '">' + money(t.net) +
        '</td><td class="n">' + money(t.fees) + '</td><td>' + (t.positions || 0) + '</td><td>—</td></tr>';
    } else if (state.tab === 'users') {
      head = '<tr><th>المستخدم</th><th>مراكز</th><th>رصيد معلّق</th><th>ربح مدفوع له</th><th>خسارة</th><th>صافي المنصة منه</th></tr>';
      var us = (d.users || []).filter(function (u) { return !q || String(u.user).toLowerCase().indexOf(q) >= 0; });
      body = us.map(function (u) {
        return '<tr><td class="t">' + esc(u.user) + '</td><td>' + u.positions + '</td>' +
          '<td class="n">' + money(u.open) + '</td><td class="dn">' + money(u.profit) + '</td>' +
          '<td class="up">' + money(u.loss) + '</td><td class="' + (u.net >= 0 ? 'up' : 'dn') + '">' + money(u.net) + '</td></tr>';
      }).join('');
    } else {
      head = '<tr><th>التاريخ</th><th>محصّل</th><th>مبيعات مبكرة</th><th>عمولات</th><th>صافي اليوم (قبل التسويات)</th></tr>';
      var ds = (d.days || []).filter(function (x) { return !q || String(x.day).indexOf(q) >= 0; });
      body = ds.map(function (x) {
        return '<tr><td class="t">' + esc(x.day) + '</td><td class="n">' + money(x.buys) + '</td>' +
          '<td class="n">' + money(x.sells) + '</td><td class="n">' + money(x.fees) + '</td>' +
          '<td class="n">' + money((x.buys || 0) - (x.sells || 0)) + '</td></tr>';
      }).join('');
    }

    $('apTbl').innerHTML = '<thead>' + head + '</thead><tbody>' + (body || '<tr><td colspan="11" class="ap-empty">ما في بيانات بعد.</td></tr>') + '</tbody>' + (foot ? '<tfoot>' + foot + '</tfoot>' : '');
    $('apMeta').textContent = state.tab === 'matches' ? 'آخر ' + (d.matches || []).length + ' مباراة' : state.tab === 'users' ? (d.users || []).length + ' مستخدم' : (d.days || []).length + ' يوم';
  }

  function render() { kpis(); table(); }

  function csv() {
    var d = state.data || {};
    var rows = [];
    if (state.tab === 'matches') {
      rows.push(['المباراة', 'الدوري', 'الحالة', 'السيولة', 'خسارة المستخدمين', 'أرباح مدفوعة', 'مدفوع', 'صافي المنصة', 'عمولات', 'مراكز', 'مفتوح']);
      (d.matches || []).forEach(function (m) { rows.push([m.title || m.id, m.league || '', m.status, m.liquidity, m.loss, m.profit, m.payout, m.net, m.fees, m.positions, m.open]); });
    } else if (state.tab === 'users') {
      rows.push(['المستخدم', 'مراكز', 'معلّق', 'ربح مدفوع', 'خسارة', 'صافي المنصة']);
      (d.users || []).forEach(function (u) { rows.push([u.user, u.positions, u.open, u.profit, u.loss, u.net]); });
    } else {
      rows.push(['التاريخ', 'محصّل', 'مبيعات', 'عمولات']);
      (d.days || []).forEach(function (x) { rows.push([x.day, x.buys, x.sells, x.fees]); });
    }
    var text = '\uFEFF' + rows.map(function (r) { return r.map(function (c) { return '"' + String(c == null ? '' : c).replace(/"/g, '""') + '"'; }).join(','); }).join('\r\n');
    var blob = new Blob([text], { type: 'text/csv;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'predict-admin-' + state.tab + '-' + new Date().toISOString().slice(0, 10) + '.csv';
    document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1200);
  }

  function connect() {
    var t = $('apToken').value.trim();
    if (!t) { $('apErr').textContent = 'أدخل التوكن.'; return; }
    $('apErr').textContent = '';
    state.token = t;
    try { localStorage.setItem(KEY, t); } catch (e) { }
    load(true);
  }

  document.addEventListener('DOMContentLoaded', function () {
    $('apConnect').addEventListener('click', connect);
    $('apToken').addEventListener('keydown', function (e) { if (e.key === 'Enter') connect(); });
    $('apRefresh').addEventListener('click', function () { load(true); });
    $('apLogout').addEventListener('click', function () {
      state.token = ''; state.data = null;
      try { localStorage.removeItem(KEY); } catch (e) { }
      login(true);
    });
    $('apCsv').addEventListener('click', csv);
    $('apSearch').addEventListener('input', function (e) { state.q = e.target.value; if (state.data) render(); });
    Array.prototype.forEach.call(document.querySelectorAll('.ap-tabs button'), function (b) {
      b.addEventListener('click', function () {
        state.tab = b.dataset.tab;
        Array.prototype.forEach.call(document.querySelectorAll('.ap-tabs button'), function (x) { x.classList.toggle('on', x === b); });
        state.q = ''; $('apSearch').value = '';
        if (state.data) render();
      });
    });

    state.token = readToken();
    if (state.token) load(true); else login(true);

    state.timer = setInterval(function () {
      if (document.hidden || !state.token) return;
      load(false);
    }, 60000);
  });
})();
