/* ============================================================
   لوحة الأدمن — توقعات المباريات (Pool 1X2)
   • تعرض إجمالي الرهانات، المجمّعات، والعمولة المحصّلة (prediction_pool_admin_fees).
   • تعديل نسبة العمولة (افتراضي 5%)، تسوية/إلغاء/قفل أي مباراة، وإعادة فحص التسوية.
   • مستقلة تماماً: تعمل داخل <div id="predictPoolAdmin"> ولا تلمس أي سكربت ثاني.
   ============================================================ */
(function () {
  'use strict';
  var BASE = '/api/admin/predict-pool';
  var root = null, pageEl = null, timer = null, loading = false;
  var S = { sum: null, matches: [], fees: [], dist: [], distTotals: null, feePct: 5, busy: '', msg: '', err: '', feeMsg: '' };

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; });
  }
  function money(n) {
    var v = Number(n) || 0;
    return v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  function when(ts) {
    if (!ts) return '—';
    try { return new Date(Number(ts)).toLocaleString('ar-EG', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }); }
    catch (e) { return new Date(Number(ts)).toISOString().slice(0, 16).replace('T', ' '); }
  }

  /* رمز الأدمن: نفس اللي خزّنته صفحة الأدمن (نبحث عنه بأسماء المفاتيح المتوقعة ثم أي مفتاح يشبهه) */
  function token() {
    try {
      var names = ['apex_admin_token', 'admin_token', 'adminToken', 'apexAdminToken', 'admin_session', 'apex_admin_session', 'adm_token', 'admin_auth'];
      var i, v;
      for (i = 0; i < names.length; i++) { v = localStorage.getItem(names[i]); if (v) return String(v).replace(/^"|"$/g, ''); }
      for (i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i) || '';
        if (!/admin/i.test(k)) continue;
        v = localStorage.getItem(k);
        if (v && v.length >= 10 && v.length < 600 && !/^[\{\[]/.test(v)) return String(v).replace(/^"|"$/g, '');
        if (v && /^[\{\[]/.test(v)) {
          try { var o = JSON.parse(v); if (o && (o.token || o.adminToken || o.session)) return String(o.token || o.adminToken || o.session); } catch (e) { }
        }
      }
    } catch (e) { }
    return '';
  }

  function api(path, body) {
    var h = { 'Content-Type': 'application/json', Accept: 'application/json' };
    var tk = token();
    if (tk) h.Authorization = 'Bearer ' + tk;
    var opt = { method: body ? 'POST' : 'GET', headers: h, credentials: 'same-origin' };
    if (body) opt.body = JSON.stringify(body);
    return fetch(BASE + path, opt).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (b) {
        if (!r.ok) { var e = new Error((b && b.error) || ('http_' + r.status)); e.code = r.status; e.body = b; throw e; }
        return b;
      });
    });
  }

  function css() {
    if (document.getElementById('ppaCss')) return;
    var st = document.createElement('style'); st.id = 'ppaCss';
    st.textContent =
      '.ppa-wrap .ppa-stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px;margin-bottom:16px}' +
      '.ppa-wrap .ppa-msg{font-size:12.5px;font-weight:700;margin:0 0 12px;padding:9px 12px;border-radius:10px;display:none}' +
      '.ppa-wrap .ppa-msg.on{display:block}' +
      '.ppa-wrap .ppa-msg.ok{background:rgba(14,203,129,.12);color:#5ee0ab;border:1px solid rgba(14,203,129,.3)}' +
      '.ppa-wrap .ppa-msg.err{background:rgba(246,70,93,.12);color:#ff8a97;border:1px solid rgba(246,70,93,.3)}' +
      '.ppa-wrap .ppa-card{margin-bottom:16px}' +
      '.ppa-wrap .ppa-set{display:flex;align-items:center;gap:10px;padding:14px 16px;flex-wrap:wrap}' +
      '.ppa-wrap .ppa-set input{width:110px;padding:9px 12px;border-radius:10px;background:var(--panel2);border:1px solid var(--border);color:var(--txt);font-family:inherit;font-size:14px;font-weight:800;text-align:center;outline:none}' +
      '.ppa-wrap .ppa-set input:focus{border-color:var(--gold2)}' +
      '.ppa-wrap .ppa-set small{color:var(--muted);font-size:12px}' +
      '.ppa-wrap .ppa-tbl{width:100%;overflow-x:auto}' +
      '.ppa-wrap .ppa-tbl table{min-width:1080px}' +
      '.ppa-wrap th,.ppa-wrap td{padding:10px 12px;font-size:12.5px;text-align:right;border-bottom:1px solid var(--border);white-space:nowrap}' +
      '.ppa-wrap th{color:var(--muted);font-weight:700;background:var(--panel2)}' +
      '.ppa-wrap td b{font-weight:800}' +
      '.ppa-wrap .ppa-sub{color:var(--muted);font-size:11px;font-weight:700;display:block;margin-top:2px}' +
      '.ppa-wrap .ppa-num{direction:ltr;display:inline-block}' +
      '.ppa-wrap .ppa-pill{display:inline-block;padding:2px 8px;border-radius:20px;font-size:11px;font-weight:800;border:1px solid var(--border);color:var(--muted)}' +
      '.ppa-wrap .ppa-pill.ok{color:var(--green);border-color:rgba(14,203,129,.35);background:rgba(14,203,129,.10)}' +
      '.ppa-wrap .ppa-pill.warn{color:var(--gold1);border-color:rgba(224,166,21,.35);background:rgba(224,166,21,.10)}' +
      '.ppa-wrap .ppa-pill.bad{color:#ff8a97;border-color:rgba(246,70,93,.35);background:rgba(246,70,93,.10)}' +
      '.ppa-wrap .ppa-acts{display:flex;gap:6px;flex-wrap:wrap}' +
      '.ppa-wrap .ppa-empty{padding:22px;text-align:center;color:var(--muted);font-size:13px}';
    (document.head || document.documentElement).appendChild(st);
  }

  var STATUS_AR = { open: 'مفتوحة', live: 'مباشر', ended: 'انتهت (بانتظار التسوية)', locked: 'مقفلة', finished: 'مُسوّاة', void: 'ملغاة (استرجاع)' };
  function statusPill(m) {
    if (m.settled) return '<span class="ppa-pill ' + (m.status === 'void' ? 'bad' : 'ok') + '">' + (m.status === 'void' ? 'ملغاة · استرجاع' : 'مُسوّاة') + '</span>';
    var st = m.status || 'open';
    var cls = st === 'live' ? 'warn' : (st === 'ended' || st === 'locked' ? 'bad' : '');
    return '<span class="ppa-pill ' + cls + '">' + esc(STATUS_AR[st] || st) + '</span>';
  }
  function winLabel(w) { return w === 'home' ? 'فوز الأول' : w === 'draw' ? 'تعادل' : w === 'away' ? 'فوز الثاني' : w === 'void' ? 'إلغاء' : '—'; }
  function distHtml() {
    var rows = S.dist || [];
    if (!rows.length) return '<div class="ppa-empty">ما في مباريات مُسوّاة بعد — أول تسوية لمباراة فيها مجمّع بيظهر توزيعها هون.</div>';
    var body = rows.map(function (r) {
      var pk = r.picks || {};
      var line = function (label, k) {
        var p = pk[k] || { amount: 0, payout: 0, bets: 0 };
        return '<span class="ppa-sub">' + label + ' <span class="ppa-num">$' + money(p.amount) + '</span> · ' + (p.bets || 0) + ' رهان' +
          (p.payout > 0 ? ' → <span class="ppa-num">$' + money(p.payout) + '</span>' : '') + '</span>';
      };
      var res = r.noWinner
        ? '<span class="ppa-pill bad">بلا فائز · المجمّع للمنصة</span>'
        : (r.winner === 'void' ? '<span class="ppa-pill bad">ملغاة · استرجاع</span>' : '<span class="ppa-pill ok">' + winLabel(r.winner) + '</span>');
      return '<tr>' +
        '<td><b>' + esc(r.title) + '</b><span class="ppa-sub">' + esc(r.league) + (r.score ? (' · ' + r.score[0] + '-' + r.score[1]) : '') + '</span></td>' +
        '<td class="ppa-num">$' + money(r.totalPool) + '<span class="ppa-sub">' + (r.betCount || 0) + ' رهان · ' + (r.users || 0) + ' مشارك</span></td>' +
        '<td class="ppa-num"><b style="color:var(--gold1)">$' + money(r.feeAmount) + '</b>' + (r.noWinner ? '<span class="ppa-sub">100% من المجمّع</span>' : '<span class="ppa-sub">' + (Math.round((Number(r.feeRate) || 0) * 10000) / 100) + '%</span>') + '</td>' +
        '<td class="ppa-num">$' + money(r.payoutPool) + '</td>' +
        '<td class="ppa-num">$' + money(r.paid) + '</td>' +
        '<td>' + (r.winners || 0) + '<span class="ppa-sub">خاسرون: ' + (r.losers || 0) + (r.refundedBets ? (' · مسترجعون: ' + r.refundedBets) : '') + '</span></td>' +
        '<td>' + res + '</td>' +
        '<td>' + line('١', 'home') + line('X', 'draw') + line('٢', 'away') + '</td>' +
        '<td>' + when(r.settledAt) + '</td></tr>';
    }).join('');
    var t = S.distTotals || {};
    var foot = '<tr style="background:var(--panel2);font-weight:900">' +
      '<td>الإجمالي (' + (t.matches || rows.length) + ' مباراة)</td>' +
      '<td class="ppa-num">$' + money(t.totalPool) + '</td>' +
      '<td class="ppa-num">$' + money(t.feeAmount) + '</td>' +
      '<td class="ppa-num">$' + money(t.payoutPool) + '</td>' +
      '<td class="ppa-num">$' + money(t.paid) + '</td>' +
      '<td>رابحون: ' + (t.winners || 0) + '</td>' +
      '<td>' + (t.noWinnerMatches ? (t.noWinnerMatches + ' بلا فائز') : '—') + '</td>' +
      '<td class="ppa-num">' + (t.bets || 0) + ' رهان</td>' +
      '<td>—</td></tr>';
    return '<table><thead><tr>' +
      '<th>المباراة</th><th>المجمّع</th><th>عمولة المنصة (صافيها)</th><th>مجموع التوزيع للفائزين</th><th>المدفوع فعلياً</th>' +
      '<th>رابحون / خاسرون</th><th>النتيجة</th><th>توزيع الخيارات (مجمّع ← مدفوع)</th><th>تاريخ التسوية</th>' +
      '</tr></thead><tbody>' + body + foot + '</tbody></table>';
  }
  function distCsv() {
    var rows = S.dist || [];
    var t = S.distTotals || {};
    var lines = [['المباراة', 'الدوري', 'النتيجة', 'إجمالي المجمّع', 'نسبة العمولة %', 'عمولة المنصة', 'مجموع التوزيع للفائزين', 'المدفوع فعلياً', 'عدد الرهانات', 'عدد المشاركين', 'رابحون', 'خاسرون', 'مسترجعون', 'مجمّع الأول', 'مجمّع التعادل', 'مجمّع الثاني', 'الفائز / الحالة', 'تاريخ التسوية']];
    rows.forEach(function (r) {
      var pk = r.picks || {};
      lines.push([
        r.title, r.league, r.score ? (r.score[0] + '-' + r.score[1]) : '',
        Number(r.totalPool || 0).toFixed(2),
        (Math.round((Number(r.feeRate) || 0) * 10000) / 100),
        Number(r.feeAmount || 0).toFixed(2), Number(r.payoutPool || 0).toFixed(2), Number(r.paid || 0).toFixed(2),
        r.betCount || 0, r.users || 0, r.winners || 0, r.losers || 0, r.refundedBets || 0,
        Number((pk.home || {}).amount || 0).toFixed(2), Number((pk.draw || {}).amount || 0).toFixed(2), Number((pk.away || {}).amount || 0).toFixed(2),
        r.noWinner ? 'بلا فائز — المجمّع للمنصة' : (r.winner === 'void' ? 'ملغاة — استرجاع' : winLabel(r.winner)),
        r.settledAt ? new Date(Number(r.settledAt)).toISOString().replace('T', ' ').slice(0, 16) : ''
      ]);
    });
    lines.push([]);
    lines.push(['الإجمالي', '', '', Number(t.totalPool || 0).toFixed(2), '', Number(t.feeAmount || 0).toFixed(2), Number(t.payoutPool || 0).toFixed(2), Number(t.paid || 0).toFixed(2), t.bets || 0, '', t.winners || 0, t.losers || 0, '', '', '', '', '', '']);
    var csv = '\uFEFF' + lines.map(function (row) { return row.map(function (c) { return '"' + String(c == null ? '' : c).replace(/"/g, '""') + '"'; }).join(','); }).join('\r\n');
    try {
      var blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'predict-pool-distribution-' + new Date().toISOString().slice(0, 10) + '.csv';
      document.body.appendChild(a); a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
    } catch (e) { S.err = 'تعذّر إنشاء الملف'; render(); }
  }
  function winnerAr(m) {
    if (!m.settled) return '';
    if (m.winner === 'home') return 'الأول';
    if (m.winner === 'draw') return 'تعادل';
    if (m.winner === 'away') return 'الثاني';
    return 'استرجاع كامل';
  }

  function render() {
    if (!root) return;
    var s = S.sum || {};
    var stats =
      '<div class="stat y"><div class="k">إجمالي العمولة المحصّلة</div><div class="v" dir="ltr">$' + money(s.fees) + '</div></div>' +
      '<div class="stat"><div class="k">مباريات مُسوّاة (عمولة مسجّلة)</div><div class="v">' + (s.feeMatches || 0) + '</div></div>' +
      '<div class="stat"><div class="k">إجمالي المجمّعات المُسوّاة</div><div class="v" dir="ltr">$' + money(s.totalPoolSettled) + '</div></div>' +
      '<div class="stat b"><div class="k">إجمالي الرهانات</div><div class="v" dir="ltr">$' + money(s.staked) + '</div></div>' +
      '<div class="stat"><div class="k">رهانات معلّقة</div><div class="v">' + (s.pendingBets || 0) + ' <small style="font-size:12px;color:var(--muted)">· $' + money(s.pendingStaked) + '</small></div></div>' +
      '<div class="stat g"><div class="k">مباريات مفتوحة</div><div class="v">' + (s.openMatches || 0) + ' <small style="font-size:12px;color:var(--muted)">من ' + (s.matches || 0) + '</small></div></div>';

    var mrows = (S.matches || []).map(function (m) {
      var acts = m.settled ? '<span class="ppa-sub">' + esc(winnerAr(m)) + '</span>' : (
        '<div class="ppa-acts">' +
          '<button class="btn green sm" type="button" data-ppa="settle" data-id="' + esc(m.id) + '"' + (S.busy ? ' disabled' : '') + '>تسوية</button>' +
          (m.locked
            ? '<button class="btn ghost sm" type="button" data-ppa="unlock" data-id="' + esc(m.id) + '"' + (S.busy ? ' disabled' : '') + '>فتح التوقعات</button>'
            : '<button class="btn ghost sm" type="button" data-ppa="lock" data-id="' + esc(m.id) + '"' + (S.busy ? ' disabled' : '') + '>قفل فوري</button>') +
          '<button class="btn red sm" type="button" data-ppa="void" data-id="' + esc(m.id) + '"' + (S.busy ? ' disabled' : '') + '>إلغاء واسترجاع</button>' +
        '</div>');
      return '<tr>' +
        '<td><b>' + esc((m.home && m.home.name) || '') + ' × ' + esc((m.away && m.away.name) || '') + '</b><span class="ppa-sub">' + esc(m.league || '') + ' · ' + when(m.kickoff) + '</span></td>' +
        '<td>' + statusPill(m) + '</td>' +
        '<td class="ppa-num">$' + money(m.totalPool) + '</td>' +
        '<td>' + (m.bets || 0) + '<span class="ppa-sub ppa-num">$' + money(m.pendingAmount) + ' معلّق</span></td>' +
        '<td class="ppa-num">' + (m.feeAmount != null ? '$' + money(m.feeAmount) : '—') + '</td>' +
        '<td>' + acts + '</td></tr>';
    }).join('');

    var frows = (S.fees || []).map(function (f) {
      return '<tr>' +
        '<td><b>' + esc(f.title || f.matchId) + '</b><span class="ppa-sub">' + esc(f.league || '') + '</span></td>' +
        '<td class="ppa-num">$' + money(f.totalPool) + '</td>' +
        '<td class="ppa-num">' + (Math.round(Number(f.feeRate) * 10000) / 100) + '%</td>' +
        '<td class="ppa-num"><b style="color:var(--gold1)">$' + money(f.feeAmount) + '</b></td>' +
        '<td class="ppa-num">$' + money(f.payoutPool) + '</td>' +
        '<td>' + when(f.createdAt) + '</td></tr>';
    }).join('');

    root.innerHTML =
      '<div class="ppa-wrap">' +
        '<h2 class="tt">توقعات المباريات — المجمّع (Pool)</h2>' +
        '<div class="psub">مجاميع الرهانات على نتائج المباريات (١ / تعادل / ٢)، العمولة المحصّلة، وتسوية المباريات. القفل تلقائي بعد ١٠ دقائق من بداية المباراة، والتسوية التلقائية تشتغل كل دقيقة. إذا ما في ولا مراهن اختار النتيجة الصحيحة، كامل مجمّع المباراة يُسجّل عمولة للمنصة. إلغاء المباراة يدوياً = إرجاع كامل للمبالغ.</div>' +
        (S.msg ? '<div class="ppa-msg on ok">' + esc(S.msg) + '</div>' : '') +
        (S.err ? '<div class="ppa-msg on err">' + esc(S.err) + '</div>' : '') +
        '<div class="ppa-stats">' + stats + '</div>' +
        '<div class="card ppa-card">' +
          '<div class="card-h"><b>نسبة العمولة</b><div class="sp"></div><button class="btn ghost sm" type="button" data-ppa="refresh">تحديث ↻</button></div>' +
          '<div class="ppa-set">' +
            '<input id="ppaFee" type="number" min="0" max="50" step="0.1" value="' + esc(S.feePct) + '" data-ppa-input="fee">' +
            '<span>%</span>' +
            '<button class="btn sm" type="button" data-ppa="save-fee"' + (S.busy ? ' disabled' : '') + '>حفظ النسبة</button>' +
            '<small>تُطبّق على التسويات الجديدة فقط (الافتراضي 5%). أقصى قيمة 50%.</small>' +
            (S.feeMsg ? '<small style="color:var(--green);font-weight:800">' + esc(S.feeMsg) + '</small>' : '') +
          '</div>' +
        '</div>' +
        '<div class="card ppa-card">' +
          '<div class="card-h"><b>المباريات والمجاميع</b><div class="sp"></div>' +
            '<button class="btn ghost sm" type="button" data-ppa="rescan"' + (S.busy ? ' disabled' : '') + '>إعادة فحص التسوية</button></div>' +
          '<div class="ppa-tbl">' + (mrows
            ? '<table><thead><tr><th>المباراة</th><th>الحالة</th><th>المجمّع</th><th>الرهانات</th><th>العمولة</th><th>إجراءات</th></tr></thead><tbody>' + mrows + '</tbody></table>'
            : '<div class="ppa-empty">ما في مباريات مسجّلة بعد — أول ما يفتح مستخدم صفحة «توقّع» بيظهر جدول المباريات هون.</div>') + '</div>' +
        '</div>' +
        '<div class="card ppa-card">' +
          '<div class="card-h"><b>جدول توزيع الأرباح والعمولات لكل مباراة</b><div class="sp"></div>' +
            '<button class="btn ghost sm" type="button" data-ppa="dl-dist">تنزيل Excel/CSV</button></div>' +
          '<div class="ppa-tbl">' + distHtml() + '</div>' +
        '</div>' +
        '<div class="card ppa-card">' +
          '<div class="card-h"><b>سجل العمولات (prediction_pool_admin_fees)</b><div class="sp"></div><span class="ppa-sub">آخر ' + (S.fees || []).length + ' تسوية</span></div>' +
          '<div class="ppa-tbl">' + (frows
            ? '<table><thead><tr><th>المباراة</th><th>إجمالي المجمّع</th><th>النسبة</th><th>العمولة</th><th>مجموع التوزيع</th><th>التاريخ</th></tr></thead><tbody>' + frows + '</tbody></table>'
            : '<div class="ppa-empty">ما في عمولات مسجّلة بعد — أول تسوية لمباراة فيها مجمّع بتظهر هون.</div>') + '</div>' +
        '</div>' +
      '</div>';
    var inp = root.querySelector('#ppaFee');
    if (inp) S.feePct = Number(inp.value) || S.feePct;
  }

  function errText(e) {
    var m = (e && e.body && e.body.error) || (e && e.message) || '';
    var map = {
      unauthorized: 'الجلسة منتهية — سجّل الدخول للأدمن من جديد',
      match_not_found: 'المباراة غير موجودة',
      not_finished: 'المباراة لسا ما خلصت — ما في نتيجة بعد للتسوية',
      not_changeable: 'ما في إمكانية تغيير حالة هالمباراة',
      bad_fee_rate: 'نسبة العمولة غير صحيحة (من 0 إلى 50%)',
      predict_pool_unavailable: 'قاعدة البيانات غير متاحة حالياً',
      not_found: 'المسار غير موجود — تأكد أن السيرفر محدّث'
    };
    if (e && e.code === 401) return map.unauthorized;
    if (e && e.code === 404 && !m) return map.not_found;
    return map[m] || ('تعذّر تنفيذ العملية' + (m ? ' (' + m + ')' : ''));
  }

  function load(quiet) {
    if (loading) return;
    loading = true;
    if (!quiet) { S.err = ''; }
    Promise.all([api('/summary'), api('/matches'), api('/fees?limit=80'), api('/settings'), api('/distribution?limit=60')]).then(function (a) {
      loading = false;
      S.sum = a[0]; S.matches = a[1].matches || []; S.fees = a[2].fees || [];
      S.dist = (a[4] && a[4].rows) || []; S.distTotals = (a[4] && a[4].totals) || null;
      S.feePct = Math.round(Number(a[3].feePct) * 100) / 100;
      render();
    }).catch(function (e) {
      loading = false; S.err = errText(e); render();
    });
  }

  function act(btn) {
    var a = btn.getAttribute('data-ppa');
    if (S.busy) return;
    if (a === 'refresh') { S.msg = ''; S.err = ''; load(); return; }
    if (a === 'save-fee') {
      var inp = root.querySelector('#ppaFee');
      var pct = Number(String(inp && inp.value || '').replace(',', '.'));
      if (!isFinite(pct) || pct < 0 || pct > 50) { S.err = errText({ body: { error: 'bad_fee_rate' } }); render(); return; }
      S.busy = 'fee'; S.err = ''; render();
      api('/settings', { feePct: pct }).then(function (b) {
        S.busy = ''; S.feePct = Math.round(Number(b.feePct) * 100) / 100; S.feeMsg = 'تم حفظ النسبة: ' + S.feePct + '%'; S.msg = '';
        load();
      }).catch(function (e) { S.busy = ''; S.err = errText(e); render(); });
      return;
    }
    if (a === 'dl-dist') { distCsv(); return; }
    if (a === 'rescan') {
      S.busy = 'rescan'; S.err = ''; S.msg = ''; render();
      api('/settle', {}).then(function () {
        S.busy = ''; S.msg = 'تم فحص المباريات المنتهية وتسويتها إن وُجدت.'; load(true);
      }).catch(function (e) { S.busy = ''; S.err = errText(e); render(); });
      return;
    }
    var id = btn.getAttribute('data-id');
    if (!id) return;
    if (a === 'void') { if (!window.confirm('إلغاء المباراة وإرجاع كل المبالغ لأصحابها بدون عمولة؟')) return; }
    if (a === 'settle') { if (!window.confirm('تسوية هالمباراة الآن حسب نتيجتها النهائية؟')) return; }
    S.busy = a; S.err = ''; S.msg = ''; render();
    var req;
    if (a === 'settle') req = api('/settle', { matchId: id });
    else if (a === 'void') req = api('/void', { matchId: id });
    else if (a === 'lock') req = api('/lock', { matchId: id, locked: true });
    else if (a === 'unlock') req = api('/lock', { matchId: id, locked: false });
    else { S.busy = ''; return; }
    req.then(function (b) {
      S.busy = '';
      if (a === 'settle') S.msg = b.already ? 'المباراة مُسوّاة من قبل.' : ('تمت التسوية — الفائز: ' + (b.winner === 'home' ? 'الأول' : b.winner === 'draw' ? 'تعادل' : b.winner === 'away' ? 'الثاني' : 'استرجاع كامل') + (b.noWinner ? ' · ما في ولا فائز: كامل المجمّع للمنصة' : '') + ' · عمولة $' + money(b.feeAmount) + ' · مجموع التوزيع $' + money(b.payoutPool));
      else if (a === 'void') S.msg = 'تم إلغاء المباراة وإرجاع كل المبالغ.';
      else if (a === 'lock') S.msg = 'تم قفل التوقعات على المباراة.';
      else S.msg = 'تم فتح التوقعات على المباراة.';
      load(true);
    }).catch(function (e) { S.busy = ''; S.err = errText(e); render(); });
  }

  function shown() {
    return pageEl && pageEl.classList.contains('on');
  }
  function ensureShown() {
    if (shown()) return;
    try {
      var pages = document.querySelectorAll('.page');
      for (var i = 0; i < pages.length; i++) pages[i].classList.remove('on');
      pageEl.classList.add('on');
      var navs = document.querySelectorAll('.navi');
      for (var j = 0; j < navs.length; j++) navs[j].classList.remove('on');
      var my = document.getElementById('predictPoolNav');
      if (my) my.classList.add('on');
    } catch (e) { }
  }

  function bind() {
    var nav = document.getElementById('predictPoolNav');
    if (nav && !nav.__ppa) {
      nav.__ppa = 1;
      nav.addEventListener('click', function () {
        setTimeout(function () { ensureShown(); if (root && !root.innerHTML.trim()) load(); else load(true); }, 30);
      });
    }
    if (root && !root.__ppa) {
      root.__ppa = 1;
      root.addEventListener('click', function (e) {
        var b = e.target.closest('[data-ppa]');
        if (!b) return;
        act(b);
      });
    }
  }

  function boot() {
    root = document.getElementById('predictPoolAdmin');
    pageEl = root ? root.closest('.page') : null;
    if (!root || !pageEl) return;
    css(); bind();
    render();
    if (shown()) load();
    if (!timer) timer = setInterval(function () {
      if (document.hidden) return;
      if (shown()) { if (!S.busy && root.innerHTML.trim()) load(true); }
    }, 20000);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
  setTimeout(boot, 1200);
})();
