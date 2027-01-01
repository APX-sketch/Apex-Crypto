/* =====================================================================
   grid-bot-client.js (v2) — واجهة بوت الشبكة الفوري (Spot Grid Bot)
   • نموذج إنشاء احترافي + معاينة مباشرة (ربح كل شبكة بعد الرسوم + حالة الحجز)
   • بطاقات البوتات النشطة مع شارة «يعمل الآن» + المبلغ المحجوز
   • غرفة البوت: شارت شموع مع مستويات الشبكة وعلامات الشراء/البيع + جدول المستويات + الصفقات
   • شريط عائم يبيّن للزبون أن البوت شغّال ويحجز رصيد (يفتح غرفة البوت عند الضغط)
   • بدون أي مكتبة خارجية — Canvas مباشر
   ===================================================================== */
(function () {
  'use strict';
  if (window.GridBotUI) return;

  var CSS = '' +
    '.gb-wrap{display:flex;flex-direction:column;gap:10px;padding:8px 2px 14px}' +
    '.gb-card{background:var(--card2,#161b22);border:1px solid var(--line,#1f2731);border-radius:12px;padding:12px}' +
    '.gb-h{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px}' +
    '.gb-h b{font-size:13.5px;color:var(--txt,#eaecef)}' +
    '.gb-h .gb-mut{font-size:11px;color:var(--mut,#848e9c)}' +
    '.gb-badge{font-size:10.5px;font-weight:800;padding:3px 8px;border-radius:999px;background:rgba(14,203,129,.12);color:var(--green,#0ecb81);border:1px solid rgba(14,203,129,.35)}' +
    '.gb-grid2{display:grid;grid-template-columns:1fr 1fr;gap:8px}' +
    '.gb-fld{display:flex;flex-direction:column;gap:4px;min-width:0}' +
    '.gb-fld label{font-size:11px;color:var(--mut,#848e9c);font-weight:700}' +
    '.gb-fld input,.gb-fld select{width:100%;box-sizing:border-box;background:var(--bg,#0b0e11);border:1px solid var(--line,#1f2731);color:var(--txt,#eaecef);border-radius:9px;padding:9px 10px;font-size:13px;outline:none;direction:ltr;text-align:left}' +
    '.gb-fld input:focus,.gb-fld select:focus{border-color:var(--gold2,#e0a615)}' +
    '.gb-range{display:flex;align-items:center;gap:8px}' +
    '.gb-range input[type=range]{flex:1;accent-color:var(--gold2,#e0a615);padding:0}' +
    '.gb-range output{min-width:28px;text-align:center;font-weight:800;font-size:13px;color:var(--gold1,#f8d979)}' +
    '.gb-quick{display:flex;gap:6px;flex-wrap:wrap;margin-top:2px}' +
    '.gb-quick button,.gb-seg button{background:rgba(248,217,121,.08);border:1px solid rgba(248,217,121,.25);color:var(--gold1,#f8d979);border-radius:8px;font-size:11px;font-weight:700;padding:5px 8px;cursor:pointer}' +
    '.gb-seg{display:flex;gap:0;border:1px solid var(--line,#1f2731);border-radius:9px;overflow:hidden}' +
    '.gb-seg button{flex:1;border:0;border-radius:0;background:transparent;color:var(--mut,#848e9c);padding:9px 6px;font-size:12px}' +
    '.gb-seg button.on{background:linear-gradient(135deg,var(--gold1,#f8d979),var(--gold2,#e0a615));color:#1a1405;font-weight:800}' +
    '.gb-sum{margin-top:10px;background:rgba(248,217,121,.06);border:1px dashed rgba(248,217,121,.3);border-radius:10px;padding:10px;font-size:12px;color:var(--txt,#eaecef);line-height:1.9}' +
    '.gb-sum .row{display:flex;justify-content:space-between;gap:8px}' +
    '.gb-sum .row span{color:var(--mut,#848e9c)}' +
    '.gb-sum b{color:var(--gold1,#f8d979)}' +
    '.gb-ok{color:var(--green,#0ecb81)!important}.gb-bad{color:var(--red,#f6465d)!important}' +
    '.gb-btn{width:100%;margin-top:10px;border:0;border-radius:10px;padding:12px;font-size:14px;font-weight:800;cursor:pointer;background:linear-gradient(135deg,var(--gold1,#f8d979),var(--gold2,#e0a615));color:#1a1405}' +
    '.gb-btn:disabled{opacity:.55;cursor:not-allowed}' +
    '.gb-err{font-size:12px;color:var(--red,#f6465d);margin-top:8px;min-height:16px}' +
    '.gb-act{display:flex;flex-direction:column;gap:8px}' +
    '.gb-bot{background:var(--card2,#161b22);border:1px solid var(--line,#1f2731);border-radius:12px;padding:11px;position:relative;overflow:hidden}' +
    '.gb-bot.on{border-color:rgba(14,203,129,.4)}' +
    '.gb-bot.on:before{content:"";position:absolute;inset:0 auto 0 0;width:3px;background:linear-gradient(180deg,#0ecb81,#0a8f5c)}' +
    '.gb-bot-top{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px}' +
    '.gb-sym{font-weight:800;font-size:13.5px;color:var(--txt,#eaecef);display:flex;align-items:center;gap:6px;flex-wrap:wrap}' +
    '.gb-sym i{font-style:normal;font-size:10.5px;color:var(--mut,#848e9c);font-weight:700}' +
    '.gb-live{display:inline-flex;align-items:center;gap:5px;font-size:10px;font-weight:800;color:var(--green,#0ecb81);background:rgba(14,203,129,.12);border:1px solid rgba(14,203,129,.35);border-radius:999px;padding:2px 7px}' +
    '.gb-dot{width:6px;height:6px;border-radius:50%;background:var(--green,#0ecb81);box-shadow:0 0 0 0 rgba(14,203,129,.6);animation:gbPulse 1.6s infinite}' +
    '@keyframes gbPulse{0%{box-shadow:0 0 0 0 rgba(14,203,129,.55)}70%{box-shadow:0 0 0 7px rgba(14,203,129,0)}100%{box-shadow:0 0 0 0 rgba(14,203,129,0)}}' +
    '.gb-px{font-size:12px;font-weight:800;color:var(--gold1,#f8d979);direction:ltr}' +
    '.gb-r{display:flex;justify-content:space-between;font-size:12px;color:var(--mut,#848e9c);padding:2.5px 0}' +
    '.gb-r b{color:var(--txt,#eaecef);font-weight:700;direction:ltr}' +
    '.gb-r b.up{color:var(--green,#0ecb81)}.gb-r b.dn{color:var(--red,#f6465d)}' +
    '.gb-lock{display:inline-flex;align-items:center;gap:4px;font-size:10px;font-weight:800;color:var(--gold1,#f8d979);background:rgba(248,217,121,.1);border:1px solid rgba(248,217,121,.3);border-radius:7px;padding:1px 6px;direction:ltr}' +
    '.gb-open{margin-top:8px;width:100%;border:1px solid rgba(248,217,121,.4);background:rgba(248,217,121,.08);color:var(--gold1,#f8d979);border-radius:9px;padding:9px;font-size:12.5px;font-weight:800;cursor:pointer}' +
    '.gb-stop{margin-top:6px;width:100%;border:1px solid rgba(246,70,93,.45);background:rgba(246,70,93,.1);color:var(--red,#f6465d);border-radius:9px;padding:9px;font-size:12.5px;font-weight:800;cursor:pointer}' +
    '.gb-stop:disabled{opacity:.5}' +
    '.gb-trades{margin-top:8px;border-top:1px dashed var(--line,#1f2731);padding-top:7px}' +
    '.gb-tr{display:flex;justify-content:space-between;gap:6px;font-size:11.5px;color:var(--mut,#848e9c);padding:2px 0;direction:ltr}' +
    '.gb-tr .b{color:var(--green,#0ecb81);font-weight:800}.gb-tr .s{color:var(--red,#f6465d);font-weight:800}' +
    '.gb-empty{font-size:12px;color:var(--mut,#848e9c);text-align:center;padding:14px 6px}' +
    '.gb-hist{display:flex;flex-direction:column;gap:6px}' +
    '.gb-hrow{display:flex;justify-content:space-between;gap:8px;font-size:12px;background:var(--card,#12161c);border:1px solid var(--line,#1f2731);border-radius:9px;padding:8px 10px;color:var(--mut,#848e9c)}' +
    '.gb-hrow b{color:var(--txt,#eaecef)}' +
    '.gb-link{margin-top:8px;width:100%;background:transparent;border:1px solid var(--line,#1f2731);color:var(--gold1,#f8d979);border-radius:9px;padding:9px;font-size:12.5px;font-weight:700;cursor:pointer}' +
    '.gb-note{font-size:11px;color:var(--mut,#848e9c);line-height:1.7;margin-top:8px}' +
    /* ===== شريط عائم: البوت شغّال ===== */
    '.gb-pill{position:fixed;left:10px;right:10px;bottom:64px;z-index:70;display:none;align-items:center;gap:9px;background:linear-gradient(135deg,rgba(14,203,129,.16),rgba(11,14,17,.96));border:1px solid rgba(14,203,129,.45);box-shadow:0 8px 26px rgba(0,0,0,.45);border-radius:14px;padding:9px 12px;cursor:pointer;backdrop-filter:blur(8px)}' +
    '.gb-pill.on{display:flex}' +
    '.gb-pill .gb-pill-t{flex:1;min-width:0}' +
    '.gb-pill b{display:block;font-size:12.5px;color:#eafff6;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
    '.gb-pill small{display:block;font-size:10.5px;color:var(--mut,#9aa4b2);margin-top:1px}' +
    '.gb-pill .gb-pill-go{font-size:11px;font-weight:800;color:#06170f;background:linear-gradient(135deg,#3ee6a4,#0ecb81);border-radius:9px;padding:6px 10px;white-space:nowrap}' +
    '.gb-tabdot{display:inline-block;width:7px;height:7px;border-radius:50%;background:#0ecb81;margin-inline-start:5px;vertical-align:middle;box-shadow:0 0 0 0 rgba(14,203,129,.6);animation:gbPulse 1.6s infinite}' +
    /* ===== غرفة البوت ===== */
    '.gb-room{position:fixed;inset:0;z-index:9990;background:var(--bg,#0b0e11);color:var(--txt,#eaecef);overflow-y:auto;display:none;-webkit-overflow-scrolling:touch}' +
    '.gb-room.on{display:block}' +
    '.gb-room-hd{position:sticky;top:0;z-index:5;display:flex;align-items:center;gap:10px;padding:12px 14px;background:rgba(11,14,17,.92);border-bottom:1px solid var(--line,#1f2731);backdrop-filter:blur(10px)}' +
    '.gb-room-hd .gb-back{background:var(--card2,#161b22);border:1px solid var(--line,#1f2731);color:var(--txt,#eaecef);border-radius:10px;width:34px;height:34px;font-size:16px;cursor:pointer}' +
    '.gb-room-hd .gb-ttl{flex:1;min-width:0}' +
    '.gb-room-hd .gb-ttl b{display:block;font-size:15px;font-weight:800}' +
    '.gb-room-hd .gb-ttl small{display:block;font-size:11px;color:var(--mut,#848e9c);direction:ltr;text-align:right}' +
    '.gb-room-b{padding:12px 12px 40px;display:flex;flex-direction:column;gap:10px;max-width:900px;margin:0 auto}' +
    '.gb-kpis{display:grid;grid-template-columns:1fr 1fr;gap:8px}' +
    '.gb-kpi{background:var(--card2,#161b22);border:1px solid var(--line,#1f2731);border-radius:12px;padding:10px}' +
    '.gb-kpi span{display:block;font-size:10.5px;color:var(--mut,#848e9c);font-weight:700;margin-bottom:3px}' +
    '.gb-kpi b{font-size:15px;font-weight:800;direction:ltr;display:block}' +
    '.gb-kpi small{display:block;font-size:10px;color:var(--mut,#848e9c);margin-top:2px}' +
    '.gb-chartbox{background:var(--card2,#161b22);border:1px solid var(--line,#1f2731);border-radius:12px;padding:10px}' +
    '.gb-legend{display:flex;gap:10px;flex-wrap:wrap;font-size:10.5px;color:var(--mut,#848e9c);margin-bottom:6px}' +
    '.gb-legend i{display:inline-block;width:9px;height:9px;border-radius:2px;margin-inline-end:4px;vertical-align:middle}' +
    '.gb-cvwrap{position:relative;height:280px}' +
    '.gb-cvwrap canvas{width:100%;height:100%;display:block}' +
    '.gb-tbl{width:100%;border-collapse:collapse;font-size:11.5px}' +
    '.gb-tbl th{color:var(--mut,#848e9c);font-weight:700;text-align:right;padding:6px 6px;border-bottom:1px solid var(--line,#1f2731);font-size:10.5px}' +
    '.gb-tbl td{padding:7px 6px;border-bottom:1px dashed var(--line,#1f2731);direction:ltr;text-align:right}' +
    '.gb-tbl td:first-child{text-align:right;direction:rtl}' +
    '.gb-lvl{display:flex;align-items:center;gap:8px;font-size:11.5px;padding:5px 0;border-bottom:1px dashed var(--line,#1f2731)}' +
    '.gb-lvl:last-child{border-bottom:0}' +
    '.gb-lvl .p{font-weight:800;color:var(--gold1,#f8d979);direction:ltr;min-width:74px}' +
    '.gb-lvl .st{flex:1;color:var(--mut,#848e9c);font-size:10.5px}' +
    '.gb-lvl .st.hold{color:var(--green,#0ecb81)}' +
    '.gb-lvl .st.wait{color:var(--gold1,#f8d979)}' +
    '.gb-room .gb-stop{margin-top:0}' +
    '.gb-sec{background:var(--card2,#161b22);border:1px solid var(--line,#1f2731);border-radius:12px;padding:11px}' +
    '.gb-sec .gb-h{margin-bottom:6px}';

  function injectCss() {
    if (document.getElementById('gbStyle')) return;
    var st = document.createElement('style'); st.id = 'gbStyle'; st.textContent = CSS;
    (document.head || document.documentElement).appendChild(st);
  }

  var S = {
    inited: false, loading: false, busy: '', err: '',
    active: [], history: [], feeRate: 0.002, maxActive: 3, minGrids: 3, maxGrids: 10,
    prev: null, prevErr: '', prevAt: 0, form: null, roots: [],
    room: null, // { id, candles, candleAt, interval, loading }
  };
  var ERR_AR = {
    bad_symbol: 'الزوج غير صالح.', symbol_mismatch: 'بيانات الزوج غير متطابقة.',
    grid_symbol_unsupported: 'بوت الشبكة غير متاح على زوج APX/USDT (له محرّك تسوية خاص).',
    bad_grids: 'عدد الشبكات يجب أن يكون بين 3 و 10.', bad_range: 'النطاق غير صحيح (يجب أن يكون السعر الأدنى أقل من الأعلى).',
    range_too_wide: 'النطاق واسع جداً (الحد الأقصى 20 ضعفاً بين الأعلى والأدنى).',
    bad_total: 'أدخل مبلغاً صحيحاً.', amount_too_small: 'أقل مبلغ مسموح يعادل 1 USDT.',
    amount_too_large: 'المبلغ يتجاوز الحد الأقصى المسموح.', bad_stop_loss: 'وقف الخسارة يجب أن يكون أقل من السعر الحالي.',
    price_out_of_range: 'السعر الحالي يجب أن يكون داخل النطاق (بين الأدنى والأعلى).',
    no_price: 'السعر غير متاح حالياً لهذا الزوج.', insufficient_balance: 'الرصيد المتاح غير كافٍ لحجز مبلغ البوت.',
    max_active_bots: 'وصلت للحد الأقصى (3 بوتات نشطة). أوقف بوتاً لتشغيل آخر.',
    bot_exists_for_symbol: 'يوجد بوت نشط بالفعل على هذا الزوج.', bot_not_found: 'البوت غير موجود.',
    bot_not_active: 'البوت متوقف مسبقاً.', too_many_requests: 'طلبات كثيرة — حاول بعد قليل.',
    unauthorized: 'انتهت الجلسة — سجّل الدخول من جديد.', session_revoked: 'انتهت الجلسة — سجّل الدخول من جديد.',
    grid_bots_failed: 'تعذّر تحميل بيانات البوتات.', grid_create_failed: 'تعذّر إنشاء البوت.', grid_stop_failed: 'تعذّر إيقاف البوت.',
  };
  function errAr(code) { return ERR_AR[code] || 'تعذّر تنفيذ الطلب. حاول مرة أخرى.'; }

  function tok() {
    try {
      if (window.TOK) return window.TOK;
      var s = JSON.parse(localStorage.getItem('skygo_session') || '{}');
      return (s && s.token) || localStorage.getItem('apex_token') || '';
    } catch (e) { return ''; }
  }
  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function num(v) { var n = Number(v); return isFinite(n) ? n : NaN; }
  function fmt(n, d) {
    n = Number(n); if (!isFinite(n)) return '—';
    d = (d == null) ? 2 : d;
    return n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  }
  function pxFmt(n) {
    n = Number(n); if (!isFinite(n) || n <= 0) return '—';
    if (n >= 1000) return fmt(n, 2); if (n >= 1) return fmt(n, 4); if (n >= 0.01) return fmt(n, 6);
    return n.toPrecision(4);
  }
  function hhmm(t) {
    try { var d = new Date(Number(t) || 0); return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2) + ':' + ('0' + d.getSeconds()).slice(-2); }
    catch (e) { return ''; }
  }
  async function api(method, url, body) {
    var h = { 'Accept': 'application/json' };
    if (tok()) h['Authorization'] = 'Bearer ' + tok();
    if (body) h['Content-Type'] = 'application/json';
    var r = await fetch(url, { method: method, headers: h, body: body ? JSON.stringify(body) : undefined, cache: 'no-store' });
    var d = null; try { d = await r.json(); } catch (e) { d = null; }
    if (!d) d = { ok: false, error: 'http_' + r.status };
    if (!r.ok) d.ok = false;
    return d;
  }

  function pairs() {
    var out = [];
    try {
      var arr = (window.SYMBOLS && window.SYMBOLS.length ? window.SYMBOLS : []);
      for (var i = 0; i < arr.length; i++) {
        var x = arr[i]; if (!x || !x.s) continue;
        var b = String(x.b || '').toUpperCase(), q = String(x.q || 'USDT').toUpperCase();
        if (!b || b + q !== String(x.s).toUpperCase()) continue;
        if (String(x.s).toUpperCase() === 'APXUSDT') continue;
        out.push({ s: String(x.s).toUpperCase(), b: b, q: q });
      }
    } catch (e) {}
    if (!out.length) out.push({ s: 'BTCUSDT', b: 'BTC', q: 'USDT' }, { s: 'ETHUSDT', b: 'ETH', q: 'USDT' });
    return out;
  }
  function curSym() {
    try { if (window.cur && cur.s) return String(cur.s).toUpperCase(); } catch (e) {}
    try { var q = new URLSearchParams(location.search).get('symbol'); if (q) return String(q).toUpperCase(); } catch (e) {}
    try { var l = localStorage.getItem('apex_last_sym'); if (l) return String(l).toUpperCase(); } catch (e) {}
    return 'BTCUSDT';
  }
  function pairOf(sym) {
    var arr = pairs();
    for (var i = 0; i < arr.length; i++) if (arr[i].s === sym) return arr[i];
    var m = /^([A-Z0-9]+)USDT$/.exec(sym || '');
    return { s: sym, b: m ? m[1] : sym, q: 'USDT' };
  }
  function defaultForm() {
    var p = pairOf(curSym());
    if (p.s === 'APXUSDT') p = pairs()[0] || { s: 'BTCUSDT', b: 'BTC', q: 'USDT' };
    return { sym: p.s, lower: '', upper: '', grids: 5, total: '', ccy: 'quote', sl: '' };
  }

  // ==================== DOM: main panel ====================
  function skeleton(root, compact) {
    injectCss();
    if (!compact) {
      var ps = pairs();
      var opts = ps.map(function (p) { return '<option value="' + esc(p.s) + '">' + esc(p.b) + '/' + esc(p.q) + '</option>'; }).join('');
      root.innerHTML = '' +
        '<div class="gb-wrap">' +
          '<div class="gb-card">' +
            '<div class="gb-h"><b>بوت الشبكة الفوري · Spot Grid</b><span class="gb-badge">خفيف على السيرفر</span></div>' +
            '<div class="gb-grid2">' +
              '<div class="gb-fld"><label>الزوج</label><select data-gb="sym">' + opts + '</select></div>' +
              '<div class="gb-fld"><label>عدد الشبكات (3–10)</label>' +
                '<div class="gb-range"><input data-gb="gridsRange" type="range" min="3" max="10" step="1"/><output data-gb="gridsOut">5</output></div>' +
              '</div>' +
              '<div class="gb-fld"><label>أدنى سعر (Lower)</label><input data-gb="lower" inputmode="decimal" placeholder="0.0000" type="text"/></div>' +
              '<div class="gb-fld"><label>أعلى سعر (Upper)</label><input data-gb="upper" inputmode="decimal" placeholder="0.0000" type="text"/></div>' +
            '</div>' +
            '<div class="gb-quick" data-gb="quick">' +
              '<button type="button" data-q="5">±5%</button><button type="button" data-q="10">±10%</button>' +
              '<button type="button" data-q="15">±15%</button><button type="button" data-q="25">±25%</button>' +
            '</div>' +
            '<div class="gb-grid2" style="margin-top:8px">' +
              '<div class="gb-fld"><label>إجمالي المبلغ</label><input data-gb="total" inputmode="decimal" placeholder="100" type="text"/></div>' +
              '<div class="gb-fld"><label>عملة المبلغ</label><div class="gb-seg"><button type="button" data-gb="ccy" data-v="quote" class="on">USDT</button><button type="button" data-gb="ccy" data-v="base">العملة</button></div></div>' +
              '<div class="gb-fld"><label>وقف الخسارة (Stop-Loss) — اختياري</label><input data-gb="sl" inputmode="decimal" placeholder="السعر" type="text"/></div>' +
              '<div class="gb-fld"><label>حالة الحجز</label><div data-gb="reserve" class="gb-r"><span>—</span></div></div>' +
            '</div>' +
            '<div class="gb-sum" data-gb="sum">أدخل النطاق والمبلغ لعرض المستويات وربح كل شبكة.</div>' +
            '<button type="button" class="gb-btn" data-gb="create">حجز الرصيد وتشغيل البوت</button>' +
            '<div class="gb-err" data-gb="err"></div>' +
            '<div class="gb-note">البوت يفحص السعر داخل دورة تحديث الأسعار الحالية (كل 10 ثوانٍ) ويقرأ السعر من الذاكرة — لا يرسل أي طلبات خارجية. لا يُكتب في قاعدة البيانات إلا عند إنشاء البوت أو تنفيذ صفقة فعلية أو الإيقاف. المبلغ المحجوز يبقى في رصيدك الفوري ويظهر ضمن «المحجوز» في الأرصدة.</div>' +
          '</div>' +
          '<div class="gb-card">' +
            '<div class="gb-h"><b>البوتات النشطة</b><span class="gb-mut" data-gb="cnt"></span></div>' +
            '<div class="gb-act" data-gb="active"></div>' +
          '</div>' +
          '<div class="gb-card">' +
            '<div class="gb-h"><b>أحدث صفقات البوتات</b><span class="gb-mut">آخر 20 صفقة</span></div>' +
            '<div class="gb-hist" data-gb="trades"></div>' +
          '</div>' +
          '<div class="gb-card">' +
            '<div class="gb-h"><b>سجل البوتات المنتهية</b><span class="gb-mut" data-gb="histCnt"></span></div>' +
            '<div class="gb-hist" data-gb="history"></div>' +
          '</div>' +
        '</div>';
      bindForm(root);
    } else {
      root.innerHTML = '<div class="gb-wrap"><div class="gb-card"><div class="gb-h"><b>بوت الشبكة الفوري</b><span class="gb-mut" data-gb="cnt"></span></div><div class="gb-act" data-gb="active"></div><button type="button" class="gb-link" data-gb="openBots">إنشاء بوت جديد / إدارة البوتات ›</button></div>' +
        '<div class="gb-card"><div class="gb-h"><b>أحدث صفقات البوتات</b></div><div class="gb-hist" data-gb="trades"></div></div></div>';
      var ob = root.querySelector('[data-gb="openBots"]');
      if (ob) ob.addEventListener('click', function () {
        try { if (typeof pickDtab === 'function') pickDtab('bots'); } catch (e) {}
        try { var mk = document.getElementById('mask'); if (mk) mk.click(); } catch (e) {}
        try { document.querySelectorAll('.sheet .x').forEach(function (b) { if (b.offsetParent) b.click(); }); } catch (e) {}
      });
    }
  }
  function q(root, name) { return root.querySelector('[data-gb="' + name + '"]'); }

  function bindForm(root) {
    var f = S.form || (S.form = defaultForm());
    var symSel = q(root, 'sym');
    if (symSel) {
      if (f.sym && !Array.prototype.some.call(symSel.options, function (o) { return o.value === f.sym; })) {
        var p = pairOf(f.sym); var o = document.createElement('option'); o.value = f.sym; o.textContent = p.b + '/' + p.q; symSel.appendChild(o);
      }
      symSel.value = f.sym;
      symSel.addEventListener('change', function () { setForm({ sym: symSel.value }); schedulePreview(root); });
    }
    var rg = q(root, 'gridsRange');
    if (rg) { rg.value = f.grids; rg.addEventListener('input', function () { setForm({ grids: parseInt(rg.value, 10) || 5 }); schedulePreview(root, true); }); }
    ['lower', 'upper', 'total', 'sl'].forEach(function (k) {
      var inp = q(root, k); if (!inp) return;
      inp.value = f[k] == null ? '' : f[k];
      inp.addEventListener('input', function () { var o = {}; o[k] = inp.value; setForm(o); schedulePreview(root); });
    });
    root.querySelectorAll('[data-gb="ccy"]').forEach(function (b) {
      b.addEventListener('click', function () {
        setForm({ ccy: b.getAttribute('data-v') });
        root.querySelectorAll('[data-gb="ccy"]').forEach(function (x) { x.classList.toggle('on', x === b); });
        schedulePreview(root, true);
      });
    });
    root.querySelectorAll('[data-q]').forEach(function (b) {
      b.addEventListener('click', function () {
        var px = (S.prev && S.prev.px) || (window._gbLastPx || 0);
        if (!(px > 0)) { S.prevErr = 'no_price'; paintForm(root); return; }
        var pct = Number(b.getAttribute('data-q')) / 100;
        setForm({ lower: String(+(px * (1 - pct)).toPrecision(6)), upper: String(+(px * (1 + pct)).toPrecision(6)) });
        paintForm(root); schedulePreview(root, true);
      });
    });
    var cb = q(root, 'create');
    if (cb) cb.addEventListener('click', function () { createBot(root); });
    paintForm(root);
  }
  function setForm(patch) {
    var f = S.form || (S.form = defaultForm());
    for (var k in patch) if (patch[k] !== undefined) f[k] = patch[k];
  }
  function refreshInputs(root) {
    var f = S.form; if (!f) return;
    var rg = q(root, 'gridsRange'); if (rg) rg.value = f.grids;
    var go = q(root, 'gridsOut'); if (go) go.textContent = f.grids;
    ['lower', 'upper', 'total', 'sl'].forEach(function (k) { var i = q(root, k); if (i && document.activeElement !== i) i.value = f[k] == null ? '' : f[k]; });
  }
  var _prevTimer = null;
  function schedulePreview(root, force) {
    if (_prevTimer) clearTimeout(_prevTimer);
    _prevTimer = setTimeout(function () { preview(root); }, force ? 60 : 420);
  }

  // ==================== Preview ====================
  async function preview(root) {
    var f = S.form; if (!f) return;
    var p = pairOf(f.sym);
    var lower = num(f.lower), upper = num(f.upper), total = num(f.total), grids = num(f.grids);
    if (!(lower > 0) || !(upper > lower) || !(total > 0)) { S.prev = null; S.prevErr = ''; paintForm(root); return; }
    var usedSym = f.sym, usedCcy = f.ccy;
    var qs = 'sym=' + encodeURIComponent(p.s) + '&quote=' + encodeURIComponent(p.q) + '&base=' + encodeURIComponent(p.b) +
      '&lower=' + encodeURIComponent(lower) + '&upper=' + encodeURIComponent(upper) + '&grids=' + encodeURIComponent(grids) +
      '&total=' + encodeURIComponent(total) + '&ccy=' + encodeURIComponent(f.ccy);
    try {
      var d = await api('GET', '/api/bots/grid/preview?' + qs);
      if (!(S.form && S.form.sym === usedSym && S.form.ccy === usedCcy)) return;
      if (d && d.ok) { S.prev = d; S.prevErr = ''; window._gbLastPx = d.px; }
      else { S.prev = null; S.prevErr = (d && d.error) || 'preview_failed'; }
    } catch (e) { S.prevErr = 'network'; }
    S.prevAt = Date.now();
    paintForm(root);
  }

  // ==================== Paint ====================
  function paintForm(root) {
    if (!root) return;
    var f = S.form; if (!f) return;
    var go = q(root, 'gridsOut'); if (go) go.textContent = f.grids;
    var p = pairOf(f.sym);
    root.querySelectorAll('[data-gb="ccy"]').forEach(function (b) {
      var v = b.getAttribute('data-v');
      b.classList.toggle('on', v === f.ccy);
      b.textContent = v === 'quote' ? p.q : p.b;
    });
    var sum = q(root, 'sum'), res = q(root, 'reserve'), errEl = q(root, 'err'), cb = q(root, 'create');
    if (cb) { cb.disabled = !!S.busy; cb.textContent = S.busy === 'create' ? 'جارٍ حجز الرصيد…' : 'حجز الرصيد وتشغيل البوت'; }
    if (errEl) errEl.textContent = S.err || '';
    var d = S.prev;
    if (!d) {
      if (sum) {
        if (S.prevErr && S.prevErr !== 'bad_total' && S.prevErr !== 'bad_range') sum.innerHTML = '<span class="gb-bad">' + esc(errAr(S.prevErr)) + '</span>';
        else sum.innerHTML = 'أدخل النطاق والمبلغ لعرض المستويات وربح كل شبكة.';
      }
      if (res) res.innerHTML = '<span>—</span>';
      return;
    }
    var buyLevels = 0, sellLevels = 0;
    try { for (var i = 0; i < d.lines.length; i++) { if (d.lines[i] < d.px) buyLevels++; else if (d.lines[i] > d.px) sellLevels++; } } catch (e) {}
    if (sum) {
      sum.innerHTML = '' +
        '<div class="row"><span>السعر الحالي</span><b>' + pxFmt(d.px) + ' ' + esc(p.q) + '</b></div>' +
        '<div class="row"><span>عدد الشبكات / المستويات</span><b>' + esc(f.grids) + ' شبكة · ' + esc(d.lines.length) + ' مستوى</b></div>' +
        '<div class="row"><span>مستويات شراء نشطة / بيع</span><b>' + esc(buyLevels) + ' / ' + esc(sellLevels) + '</b></div>' +
        '<div class="row"><span>الربح التقريبي لكل شبكة (بعد الرسوم)</span><b class="' + (d.profitPerGrid > 0 ? 'gb-ok' : 'gb-bad') + '">' + fmt(d.profitPerGrid, d.profitPerGrid >= 1 ? 4 : 6) + ' ' + esc(d.profitCcy) + ' · ' + fmt(d.profitPct, 2) + '%</b></div>' +
        '<div class="row"><span>المبلغ المحجوز</span><b>' + fmt(d.required, 4) + ' ' + esc(d.ccy) + '</b></div>' +
        '<div class="row"><span>الرصيد المتاح الآن</span><b>' + fmt(d.available, 4) + ' ' + esc(d.ccy) + '</b></div>' +
        '<div class="row"><span>الرسوم</span><b>' + fmt((S.feeRate || 0.002) * 100, 2) + '% لكل تنفيذ</b></div>';
    }
    if (res) {
      var okRes = !!d.canReserve;
      res.innerHTML = '<span>حجز الرصيد</span><b class="' + (okRes ? 'gb-ok' : 'gb-bad') + '">' + (okRes ? 'متاح ✓' : 'الرصيد غير كافٍ') + '</b>';
    }
  }

  function statusLabel(st) {
    if (st === 'active') return 'يعمل الآن';
    if (st === 'sl') return 'وقف خسارة';
    return 'متوقف';
  }
  function botCard(b, compact) {
    var up = Number(b.realized || 0) >= 0;
    var live = b.status === 'active';
    var html = '' +
      '<div class="gb-bot' + (live ? ' on' : '') + '" data-bot="' + esc(b.id) + '">' +
        '<div class="gb-bot-top"><span class="gb-sym">' + esc(b.base) + '/' + esc(b.quote) +
          (live ? '<span class="gb-live"><span class="gb-dot"></span>يعمل الآن</span>' : '<i>' + statusLabel(b.status) + '</i>') +
          '<i>' + esc(b.grids) + ' شبكة</i></span>' +
        '<span class="gb-px">' + (live ? (pxFmt(b.px) + ' ' + esc(b.quote)) : '') + '</span></div>' +
        '<div class="gb-r"><span>المحجوز في الشبكة</span><b>' + '<span class="gb-lock">🔒 ' + fmt(b.heldQuote, 2) + ' ' + esc(b.quote) + (b.heldBase > 0 ? (' + ' + fmt(b.heldBase, 6) + ' ' + esc(b.base)) : '') + '</span></b></div>' +
        '<div class="gb-r"><span>النطاق</span><b>' + pxFmt(b.lower) + ' – ' + pxFmt(b.upper) + '</b></div>' +
        '<div class="gb-r"><span>الصفقات المنفذة</span><b>' + esc(b.trades) + ' (' + esc(b.buys) + ' شراء · ' + esc(b.sells) + ' بيع)</b></div>' +
        '<div class="gb-r"><span>الربح المحقق (PnL)</span><b class="' + (up ? 'up' : 'dn') + '">' + (up ? '+' : '') + fmt(b.realized, 4) + ' ' + esc(b.quote) + ' · ' + (up ? '+' : '') + fmt(b.roiPct, 2) + '%</b></div>' +
        (b.stopLoss > 0 ? '<div class="gb-r"><span>وقف الخسارة</span><b class="dn">' + pxFmt(b.stopLoss) + '</b></div>' : '') +
        (b.issue ? '<div class="gb-r"><span class="gb-bad">تنبيه</span><b class="dn">تعذّر تنفيذ آخر أمر — سيُعاد المحاولة تلقائياً</b></div>' : '');
    html += '<button type="button" class="gb-open" data-open="' + esc(b.id) + '">عرض الشارت والصفقات ›</button>';
    if (live) html += '<button type="button" class="gb-stop" data-stop="' + esc(b.id) + '"' + (S.busy === ('stop:' + b.id) ? ' disabled' : '') + '>' + (S.busy === ('stop:' + b.id) ? 'جارٍ الإيقاف…' : 'إيقاف وإرجاع الرصيد') + '</button>';
    if (!compact) {
      var tl = (b.tradesLog || []).slice(0, 4);
      if (tl.length) {
        html += '<div class="gb-trades">' + tl.map(function (t) {
          var isBuy = t.side === 'buy';
          return '<div class="gb-tr"><span>' + hhmm(t.t) + ' <span class="' + (isBuy ? 'b' : 's') + '">' + (isBuy ? 'شراء' : 'بيع') + '</span> @ ' + pxFmt(t.px) + '</span><span>' + fmt(t.qty, 6) + ' ' + esc(b.base) + (t.side === 'sell' ? (' · ' + (Number(t.profit) >= 0 ? '+' : '') + fmt(t.profit, 4)) : '') + '</span></div>';
        }).join('') + '</div>';
      }
    }
    html += '</div>';
    return html;
  }
  function paintActive(root) {
    if (!root) return;
    var el = q(root, 'active'); if (!el) return;
    var cnt = q(root, 'cnt');
    if (cnt) cnt.textContent = S.active.length + ' / ' + S.maxActive;
    if (!S.active.length) { el.innerHTML = '<div class="gb-empty">لا يوجد بوت نشط — أنشئ بوتاً من النموذج أعلاه.</div>'; return; }
    var compact = root.getAttribute('data-gb-compact') === '1';
    el.innerHTML = S.active.map(function (b) { return botCard(b, compact); }).join('');
    el.querySelectorAll('[data-stop]').forEach(function (btn) { btn.addEventListener('click', function (e) { e.stopPropagation(); stopBot(btn.getAttribute('data-stop')); }); });
    el.querySelectorAll('[data-open]').forEach(function (btn) { btn.addEventListener('click', function (e) { e.stopPropagation(); openRoom(btn.getAttribute('data-open')); }); });
  }
  function paintTrades(root) {
    if (!root) return;
    var el = q(root, 'trades'); if (!el) return;
    var all = [];
    S.active.concat(S.history.slice(0, 5)).forEach(function (b) {
      (b.tradesLog || []).forEach(function (t) { all.push({ t: t.t, side: t.side, px: t.px, qty: t.qty, base: b.base, quote: b.quote, profit: t.profit }); });
    });
    all.sort(function (a, b) { return (b.t || 0) - (a.t || 0); });
    all = all.slice(0, 20);
    if (!all.length) { el.innerHTML = '<div class="gb-empty">لم تُنفّذ أي صفقة بعد — البوت ينتظر عبور السعر لمستوى الشبكة.</div>'; return; }
    el.innerHTML = all.map(function (t) {
      var isBuy = t.side === 'buy';
      return '<div class="gb-hrow"><span>' + hhmm(t.t) + ' · <b>' + esc(t.base) + '/' + esc(t.quote) + '</b></span><span><b style="color:' + (isBuy ? 'var(--green,#0ecb81)' : 'var(--red,#f6465d)') + '">' + (isBuy ? 'شراء' : 'بيع') + '</b> @ ' + pxFmt(t.px) + ' · ' + fmt(t.qty, 6) + ' ' + esc(t.base) + (isBuy ? '' : (' · ' + (Number(t.profit) >= 0 ? '+' : '') + fmt(t.profit, 4))) + '</span></div>';
    }).join('');
  }
  function paintHistory(root) {
    if (!root) return;
    var el = q(root, 'history'); if (!el) return;
    var cnt = q(root, 'histCnt'); if (cnt) cnt.textContent = S.history.length + ' بوت';
    if (!S.history.length) { el.innerHTML = '<div class="gb-empty">لا يوجد سجل بعد.</div>'; return; }
    el.innerHTML = S.history.slice(0, 15).map(function (b) {
      var up = Number(b.realized || 0) >= 0;
      return '<div class="gb-hrow"><span><b>' + esc(b.base) + '/' + esc(b.quote) + '</b> · ' + statusLabel(b.status) + '</span>' +
        '<span>' + esc(b.trades) + ' صفقة · <b class="' + (up ? 'gb-ok' : 'gb-bad') + '">' + (up ? '+' : '') + fmt(b.realized, 4) + ' ' + esc(b.quote) + '</b></span></div>';
    }).join('');
  }

  // ==================== شريط عائم + نقطة على التبويب ====================
  function ensurePill() {
    var p = document.getElementById('gbPill');
    if (p) return p;
    p = document.createElement('div');
    p.id = 'gbPill'; p.className = 'gb-pill';
    p.innerHTML = '<span class="gb-dot"></span><span class="gb-pill-t"><b id="gbPillT"></b><small id="gbPillS"></small></span><span class="gb-pill-go">عرض ›</span>';
    p.addEventListener('click', function () {
      var id = p.getAttribute('data-id');
      if (id) openRoom(id);
    });
    document.body.appendChild(p);
    return p;
  }
  function paintPill() {
    var p = ensurePill();
    if (!S.active.length) { p.classList.remove('on'); p.removeAttribute('data-id'); return; }
    var b = S.active[0];
    var t = document.getElementById('gbPillT'), s = document.getElementById('gbPillS');
    if (t) t.textContent = 'بوت الشبكة يعمل · ' + b.base + '/' + b.quote + (S.active.length > 1 ? (' (+' + (S.active.length - 1) + ')') : '');
    if (s) s.textContent = 'محجوز ' + fmt(b.heldQuote, 2) + ' ' + b.quote + (b.heldBase > 0 ? (' + ' + fmt(b.heldBase, 4) + ' ' + b.base) : '') + ' · PnL ' + (Number(b.realized) >= 0 ? '+' : '') + fmt(b.realized, 4);
    p.setAttribute('data-id', b.id);
    p.classList.add('on');
  }
  function paintTabDot() {
    try {
      var tabs = document.querySelectorAll('.dtab[data-dt="bots"], .otb-tab[data-ob="bots"]');
      for (var i = 0; i < tabs.length; i++) {
        var tab = tabs[i];
        var old = tab.querySelector('.gb-tabdot');
        if (S.active.length) { if (!old) { var d = document.createElement('span'); d.className = 'gb-tabdot'; tab.appendChild(d); } }
        else if (old) old.remove();
      }
    } catch (e) {}
  }
  function paintAll() {
    S.roots.forEach(function (r) {
      paintActive(r); paintTrades(r); paintHistory(r); paintForm(r);
      if (r.getAttribute('data-gb-compact') !== '1') refreshInputs(r);
    });
    paintPill(); paintTabDot();
    try { var c = document.getElementById('dtBotCnt'); if (c) c.textContent = '(' + S.active.length + ')'; } catch (e) {}
    if (S.room) paintRoom();
  }

  // ==================== غرفة البوت (شارت + مستويات + صفقات) ====================
  function ensureRoom() {
    var r = document.getElementById('gbRoom');
    if (r) return r;
    r = document.createElement('div'); r.id = 'gbRoom'; r.className = 'gb-room';
    r.innerHTML = '' +
      '<div class="gb-room-hd">' +
        '<button type="button" class="gb-back" id="gbRoomBack">→</button>' +
        '<div class="gb-ttl"><b id="gbRoomSym">—</b><small id="gbRoomSub"></small></div>' +
        '<span class="gb-live" id="gbRoomLive"><span class="gb-dot"></span>يعمل الآن</span>' +
      '</div>' +
      '<div class="gb-room-b">' +
        '<div class="gb-kpis" id="gbRoomKpis"></div>' +
        '<div class="gb-chartbox">' +
          '<div class="gb-legend"><span><i style="background:#e8b923"></i>مستوى شبكة</span><span><i style="background:#0ecb81"></i>شراء</span><span><i style="background:#f6465d"></i>بيع</span><span><i style="background:#f6465d;opacity:.5"></i>وقف الخسارة</span><span style="margin-inline-start:auto">شموع 15 دقيقة</span></div>' +
          '<div class="gb-cvwrap"><canvas id="gbRoomCv"></canvas></div>' +
        '</div>' +
        '<div class="gb-sec"><div class="gb-h"><b>مستويات الشبكة</b><span class="gb-mut" id="gbRoomLvlCnt"></span></div><div id="gbRoomLvls"></div></div>' +
        '<div class="gb-sec"><div class="gb-h"><b>سجل الصفقات</b><span class="gb-mut" id="gbRoomTrCnt"></span></div><div style="overflow-x:auto"><table class="gb-tbl" id="gbRoomTbl"></table></div></div>' +
        '<button type="button" class="gb-stop" id="gbRoomStop">إيقاف وإرجاع الرصيد</button>' +
      '</div>';
    document.body.appendChild(r);
    r.querySelector('#gbRoomBack').addEventListener('click', closeRoom);
    r.querySelector('#gbRoomStop').addEventListener('click', function () {
      if (S.room && S.room.id) stopBot(S.room.id);
    });
    return r;
  }
  function botById(id) {
    var i;
    for (i = 0; i < S.active.length; i++) if (S.active[i].id === id) return S.active[i];
    for (i = 0; i < S.history.length; i++) if (S.history[i].id === id) return S.history[i];
    return null;
  }
  function openRoom(id) {
    var b = botById(id); if (!b) return;
    injectCss();
    ensureRoom();
    S.room = { id: id, candles: null, candleAt: 0, loading: false };
    var r = document.getElementById('gbRoom');
    r.classList.add('on');
    try { r.scrollTop = 0; } catch (e) {}
    paintRoom();
    loadCandles();
    load(true);
  }
  function closeRoom() {
    S.room = null;
    var r = document.getElementById('gbRoom'); if (r) r.classList.remove('on');
  }
  async function loadCandles() {
    if (!S.room || S.room.loading) return;
    var b = botById(S.room.id); if (!b) return;
    S.room.loading = true;
    try {
      var url = (b.sym === 'APXUSDT' ? '/api/apx/klines' : '/api/klines') + '?symbol=' + encodeURIComponent(b.sym) + '&interval=15m&limit=120';
      var r = await fetch(url, { headers: { 'Accept': 'application/json' }, cache: 'no-store' });
      var raw = await r.json();
      if (Array.isArray(raw)) {
        var arr = raw.filter(function (k) { return Array.isArray(k) && k.length >= 5; }).map(function (k) {
          return { t: Number(k[0]), o: Number(k[1]), h: Number(k[2]), l: Number(k[3]), c: Number(k[4]) };
        }).filter(function (k) { return k.t > 0 && isFinite(k.c); });
        if (arr.length) { S.room.candles = arr; S.room.candleAt = Date.now(); }
      }
    } catch (e) {}
    S.room.loading = false;
    paintRoom();
  }
  function paintRoom() {
    if (!S.room) return;
    var b = botById(S.room.id);
    var r = document.getElementById('gbRoom'); if (!r) return;
    if (!b) { closeRoom(); return; }
    var live = b.status === 'active';
    var sym = document.getElementById('gbRoomSym'); if (sym) sym.textContent = b.base + '/' + b.quote + ' · شبكة ' + b.grids + ' مستويات';
    var sub = document.getElementById('gbRoomSub'); if (sub) sub.textContent = 'السعر ' + pxFmt(b.px) + ' ' + b.quote + ' · النطاق ' + pxFmt(b.lower) + ' – ' + pxFmt(b.upper);
    var lv = document.getElementById('gbRoomLive'); if (lv) lv.style.display = live ? '' : 'none';
    var up = Number(b.realized || 0) >= 0;
    var kp = document.getElementById('gbRoomKpis');
    if (kp) {
      kp.innerHTML = '' +
        '<div class="gb-kpi"><span>الربح المحقق (PnL)</span><b class="' + (up ? 'gb-ok' : 'gb-bad') + '">' + (up ? '+' : '') + fmt(b.realized, 4) + ' ' + esc(b.quote) + '</b><small>' + (up ? '+' : '') + fmt(b.roiPct, 2) + '% على رأس المال</small></div>' +
        '<div class="gb-kpi"><span>المبلغ المحجوز الآن</span><b style="color:var(--gold1,#f8d979)">' + fmt(b.heldQuote, 2) + ' ' + esc(b.quote) + '</b><small>' + (b.heldBase > 0 ? ('+ ' + fmt(b.heldBase, 6) + ' ' + esc(b.base) + ' قيد البيع') : 'جاهز لمستوى الشراء القادم') + '</small></div>' +
        '<div class="gb-kpi"><span>الصفقات المنفذة</span><b>' + esc(b.trades) + '</b><small>' + esc(b.buys) + ' شراء · ' + esc(b.sells) + ' بيع</small></div>' +
        '<div class="gb-kpi"><span>وقف الخسارة</span><b class="' + (b.stopLoss > 0 ? 'gb-bad' : '') + '">' + (b.stopLoss > 0 ? pxFmt(b.stopLoss) : 'بدون') + '</b><small>الرسوم المدفوعة: ' + fmt(b.fees, 4) + ' ' + esc(b.quote) + '</small></div>';
    }
    var lvls = document.getElementById('gbRoomLvls');
    if (lvls) {
      var lines = b.lines || [], lots = b.lots || [];
      var byLine = {};
      lots.forEach(function (l) { byLine[l.line] = l; });
      var rows = [];
      for (var i = lines.length - 1; i >= 0; i--) {
        var price = lines[i], txt = '', cls = '';
        if (i < lines.length - 1) {
          var lot = byLine[i];
          if (lot && lot.st === 'b') { txt = 'تم الشراء — بانتظار البيع عند ' + pxFmt(lines[i + 1]); cls = 'hold'; }
          else if (lot && lot.st === 'q') { txt = (lines[i] < (b.px || 0) ? 'بانتظار الشراء عند هذا المستوى' : 'في الانتظار (فوق السعر)'); cls = 'wait'; }
          else txt = '—';
        } else txt = 'أعلى النطاق (هدف البيع الأخير)';
        rows.push('<div class="gb-lvl"><span class="p">' + pxFmt(price) + '</span><span class="st ' + cls + '">' + esc(txt) + '</span></div>');
      }
      lvls.innerHTML = rows.join('');
      var lc = document.getElementById('gbRoomLvlCnt'); if (lc) lc.textContent = lines.length + ' مستوى';
    }
    var tbl = document.getElementById('gbRoomTbl');
    if (tbl) {
      var tr = (b.tradesLog || []);
      var tc = document.getElementById('gbRoomTrCnt'); if (tc) tc.textContent = tr.length + ' صفقة معروضة';
      if (!tr.length) tbl.innerHTML = '<tr><td class="gb-empty" colspan="5">لا توجد صفقات بعد — البوت يراقب السعر.</td></tr>';
      else tbl.innerHTML = '<tr><th>الوقت</th><th>النوع</th><th>السعر</th><th>الكمية</th><th>الربح</th></tr>' + tr.map(function (t) {
        var isBuy = t.side === 'buy';
        return '<tr><td>' + hhmm(t.t) + '</td><td><b style="color:' + (isBuy ? 'var(--green,#0ecb81)' : 'var(--red,#f6465d)') + '">' + (isBuy ? 'شراء' : 'بيع') + '</b></td><td>' + pxFmt(t.px) + '</td><td>' + fmt(t.qty, 6) + '</td><td>' + (isBuy ? '—' : ('<b class="' + (Number(t.profit) >= 0 ? 'gb-ok' : 'gb-bad') + '">' + (Number(t.profit) >= 0 ? '+' : '') + fmt(t.profit, 4) + '</b>')) + '</td></tr>';
      }).join('');
    }
    var sb = document.getElementById('gbRoomStop');
    if (sb) {
      sb.style.display = live ? '' : 'none';
      sb.disabled = S.busy === ('stop:' + b.id);
      sb.textContent = S.busy === ('stop:' + b.id) ? 'جارٍ الإيقاف…' : 'إيقاف وإرجاع الرصيد';
    }
    drawChart();
    // تحديث الشموع كل 60 ثانية أثناء بقاء الغرفة مفتوحة
    if (!S.room.loading && Date.now() - (S.room.candleAt || 0) > 60000) loadCandles();
  }

  function drawChart() {
    var cv = document.getElementById('gbRoomCv'); if (!cv) return;
    var b = S.room && botById(S.room.id); if (!b) return;
    var box = cv.parentNode;
    var W = Math.max(280, Math.round(box.clientWidth || 320));
    var H = Math.max(180, Math.round(box.clientHeight || 280));
    var dpr = window.devicePixelRatio || 1;
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
    var ctx = cv.getContext('2d'); if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    var cs = (S.room.candles || []);
    var padR = 62, padL = 4, padT = 10, padB = 16;
    var plotW = W - padL - padR, plotH = H - padT - padB;
    var cssVar = function (n, d) { try { var v = getComputedStyle(document.documentElement).getPropertyValue(n); return (v && v.trim()) || d; } catch (e) { return d; } };
    var cTxt = cssVar('--mut', '#848e9c'), cLine = cssVar('--line', '#1f2731');
    if (!cs.length) {
      ctx.fillStyle = cTxt; ctx.font = '12px system-ui,sans-serif'; ctx.textAlign = 'center';
      ctx.fillText('جارٍ تحميل الشموع…', W / 2, H / 2);
      return;
    }
    var minP = Infinity, maxP = -Infinity;
    cs.forEach(function (k) { if (k.l < minP) minP = k.l; if (k.h > maxP) maxP = k.h; });
    (b.lines || []).forEach(function (p) { if (p < minP) minP = p; if (p > maxP) maxP = p; });
    (b.tradesLog || []).forEach(function (t) { var p = Number(t.px); if (p < minP) minP = p; if (p > maxP) maxP = p; });
    if (b.stopLoss > 0) { if (b.stopLoss < minP) minP = b.stopLoss; if (b.stopLoss > maxP) maxP = b.stopLoss; }
    if (!(maxP > minP)) { maxP = minP * 1.02; minP = minP * 0.98; }
    var pad = (maxP - minP) * 0.06; minP -= pad; maxP += pad;
    var n = cs.length;
    var X = function (i) { return padL + (i + 0.5) * (plotW / n); };
    var Y = function (p) { return padT + (maxP - p) / (maxP - minP) * plotH; };
    // شبكة خلفية + محور السعر
    ctx.font = '10px system-ui,sans-serif'; ctx.textBaseline = 'middle';
    for (var g = 0; g <= 4; g++) {
      var gp = maxP - (maxP - minP) * g / 4, gy = Y(gp);
      ctx.strokeStyle = cLine; ctx.globalAlpha = 0.55; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(padL, gy); ctx.lineTo(W - padR, gy); ctx.stroke();
      ctx.globalAlpha = 1; ctx.fillStyle = cTxt; ctx.textAlign = 'left';
      ctx.fillText(pxFmt(gp), W - padR + 5, gy);
    }
    // الشموع
    var bw = Math.max(1.5, Math.min(7, plotW / n * 0.62));
    for (var i = 0; i < n; i++) {
      var k = cs[i], upC = k.c >= k.o;
      var col = upC ? '#0ecb81' : '#f6465d';
      var x = X(i), yo = Y(k.o), yc = Y(k.c), yh = Y(k.h), yl = Y(k.l);
      ctx.strokeStyle = col; ctx.fillStyle = col; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x, yh); ctx.lineTo(x, yl); ctx.stroke();
      var top = Math.min(yo, yc), bh = Math.max(1, Math.abs(yc - yo));
      ctx.fillRect(x - bw / 2, top, bw, bh);
    }
    // خطوط الشبكة
    ctx.save(); ctx.setLineDash([4, 4]); ctx.lineWidth = 1;
    (b.lines || []).forEach(function (p) {
      var y = Y(p); if (y < padT || y > padT + plotH) return;
      ctx.strokeStyle = 'rgba(232,185,35,.55)';
      ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(W - padR, y); ctx.stroke();
    });
    if (b.stopLoss > 0) {
      var ys = Y(b.stopLoss);
      if (ys >= padT && ys <= padT + plotH) {
        ctx.strokeStyle = 'rgba(246,70,93,.65)';
        ctx.beginPath(); ctx.moveTo(padL, ys); ctx.lineTo(W - padR, ys); ctx.stroke();
        ctx.fillStyle = '#f6465d'; ctx.textAlign = 'left'; ctx.font = '9.5px system-ui,sans-serif';
        ctx.fillText('SL ' + pxFmt(b.stopLoss), W - padR + 5, ys);
      }
    }
    ctx.restore();
    // علامات الصفقات (شراء/بيع) على أقرب شمعة
    var times = cs.map(function (k) { return k.t; });
    var stepMs = n > 1 ? (times[n - 1] - times[0]) / (n - 1) : 900000;
    if (!(stepMs > 0)) stepMs = 900000;
    (b.tradesLog || []).slice(0, 40).forEach(function (t) {
      var tt = Number(t.t) || 0; if (!tt) return;
      var idx = Math.round((tt - times[0]) / stepMs);
      if (idx < 0) idx = 0; if (idx > n - 1) idx = n - 1;
      var k2 = cs[idx], x2 = X(idx), isBuy = t.side === 'buy';
      var y2 = isBuy ? Y(k2.l) + 9 : Y(k2.h) - 9;
      ctx.fillStyle = isBuy ? '#0ecb81' : '#f6465d';
      ctx.beginPath();
      if (isBuy) { ctx.moveTo(x2, y2 - 7); ctx.lineTo(x2 - 4.5, y2); ctx.lineTo(x2 + 4.5, y2); }
      else { ctx.moveTo(x2, y2 + 7); ctx.lineTo(x2 - 4.5, y2); ctx.lineTo(x2 + 4.5, y2); }
      ctx.closePath(); ctx.fill();
      ctx.font = 'bold 8.5px system-ui,sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillStyle = '#06170f'; ctx.fillText(isBuy ? 'B' : 'S', x2, y2 + (isBuy ? -3 : 3));
    });
    // خط السعر الحالي
    if (b.px > 0) {
      var yp = Y(b.px);
      ctx.save(); ctx.setLineDash([2, 3]); ctx.strokeStyle = 'rgba(234,236,239,.7)'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(padL, yp); ctx.lineTo(W - padR, yp); ctx.stroke(); ctx.restore();
      ctx.fillStyle = '#eaecef'; ctx.font = 'bold 9.5px system-ui,sans-serif'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.fillText(pxFmt(b.px), W - padR + 5, yp);
    }
  }

  // ==================== Actions ====================
  async function load(force) {
    if (!tok()) { S.active = []; S.history = []; paintAll(); return; }
    if (S.loading) return; S.loading = true;
    try {
      var d = await api('GET', '/api/bots/grid');
      if (d && d.ok) {
        S.active = d.active || []; S.history = d.history || [];
        if (d.feeRate > 0) S.feeRate = d.feeRate;
        if (d.maxActive > 0) S.maxActive = d.maxActive;
        if (d.minGrids > 0) S.minGrids = d.minGrids;
        if (d.maxGrids > 0) S.maxGrids = d.maxGrids;
      }
      S.inited = true;
    } catch (e) {}
    S.loading = false;
    paintAll();
  }
  async function createBot(root) {
    if (S.busy || !tok()) return;
    var f = S.form || defaultForm();
    var p = pairOf(f.sym);
    var lower = num(f.lower), upper = num(f.upper), total = num(f.total), grids = parseInt(f.grids, 10);
    var sl = (f.sl === '' || f.sl == null) ? 0 : num(f.sl);
    S.err = '';
    if (!(lower > 0) || !(upper > lower)) { S.err = errAr('bad_range'); paintForm(root); return; }
    if (!(grids >= 3 && grids <= 10)) { S.err = errAr('bad_grids'); paintForm(root); return; }
    if (!(total > 0)) { S.err = errAr('bad_total'); paintForm(root); return; }
    if (!(sl >= 0)) { S.err = errAr('bad_stop_loss'); paintForm(root); return; }
    S.busy = 'create'; paintAll();
    try {
      var d = await api('POST', '/api/bots/grid', {
        sym: p.s, base: p.b, quote: p.q, lower: lower, upper: upper, grids: grids,
        total: total, ccy: f.ccy, stopLoss: sl,
      });
      if (d && d.ok) {
        S.err = '';
        setForm({ total: '', sl: '' });
        if (typeof toast === 'function') toast('تم تشغيل بوت الشبكة وحجز المبلغ من رصيدك الفوري');
        await load(true);
        if (d.bot && d.bot.id) openRoom(d.bot.id);
      } else {
        S.err = errAr((d && d.error) || 'grid_create_failed');
        if (d && d.error === 'insufficient_balance' && d.available != null) S.err += ' (المتاح: ' + fmt(d.available, 4) + ' ' + (d.currency || '') + ')';
      }
    } catch (e) { S.err = 'تعذّر الاتصال بالسيرفر — حاول مرة أخرى.'; }
    S.busy = '';
    paintAll();
  }
  async function stopBot(id) {
    if (!id || S.busy) return;
    S.busy = 'stop:' + id; S.err = ''; paintAll();
    try {
      var d = await api('POST', '/api/bots/grid/' + encodeURIComponent(id) + '/stop', {});
      if (d && d.ok) {
        if (typeof toast === 'function') toast('تم إيقاف البوت وإرجاع الرصيد إلى محفظتك الفورية');
        await load(true);
        if (S.room && S.room.id === id) closeRoom();
      } else if (typeof toast === 'function') {
        toast(errAr((d && d.error) || 'grid_stop_failed'));
      }
    } catch (e) { if (typeof toast === 'function') toast('تعذّر الاتصال بالسيرفر — حاول مرة أخرى.'); }
    S.busy = '';
    paintAll();
  }

  // ==================== Public API ====================
  window.GridBotUI = {
    render: function (el) {
      if (!el) return;
      if (el.getAttribute('data-gb-built') !== '1') {
        el.setAttribute('data-gb-built', '1');
        el.removeAttribute('data-gb-compact');
        if (S.roots.indexOf(el) < 0) S.roots.push(el);
        skeleton(el, false);
        S.form = S.form || defaultForm();
        load();
      } else {
        if (S.roots.indexOf(el) < 0) S.roots.push(el);
        paintAll();
        load();
      }
    },
    mountCompact: function (el) {
      if (!el) return;
      if (el.getAttribute('data-gb-built') === '1') { paintAll(); return; }
      el.setAttribute('data-gb-built', '1');
      el.setAttribute('data-gb-compact', '1');
      if (S.roots.indexOf(el) < 0) S.roots.push(el);
      skeleton(el, true);
      paintAll();
    },
    openRoom: function (id) { openRoom(id); },
    activeCount: function () { return S.active.length; },
    refresh: function () { return load(true); },
  };

  // ==================== Boot ====================
  function boot() {
    injectCss();
    if (!S.form) S.form = defaultForm();
    var ob = document.getElementById('obBots');
    if (ob) {
      ob.innerHTML = '<div id="gbObMount"></div>';
      window.GridBotUI.render(document.getElementById('gbObMount'));
    }
    load();
    // تحديث دوري خفيف للواجهة فقط (قراءة فقط): يعمل عندما يكون تبويب البوتات أو غرفة البوت مرئياً
    setInterval(function () {
      try {
        if (document.hidden) return;
        if (S.room) { load(); return; }
        var dt = document.getElementById('dtBots');
        if (dt && dt.style.display !== 'none' && dt.offsetParent) { load(); return; }
        var sh = document.getElementById('sheet');
        var obp = document.getElementById('obBots');
        if (sh && sh.classList.contains('on') && obp && obp.style.display !== 'none') load();
      } catch (e) {}
    }, 7000);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) load(); });
    window.addEventListener('resize', function () { if (S.room) drawChart(); });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
