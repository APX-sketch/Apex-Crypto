/* ============================================================================
   Apex — صفحة تداول السهم (شراء/بيع من رصيد USDT في المحفظة)
   · تُفتح من قائمة «التمويل التقليدي» عبر window.ApexStockAsset.open(item, {quote}).
   · شراء بالـ USDT من الرصيد الرسمي، بيع من الحيازات، عمولة المنصّة 0.20%.
   · أوامر سوق (تنفيذ فوري) وأوامر محدّدة (تبقى مفتوحة حتى بلوغ السعر + إلغاء).
   · تبويبات: مراكزي / الطلبات المفتوحة / السجل.
   ============================================================================ */
(function () {
  'use strict';
  var V = 'trade-1';
  if (window.ApexStockAsset && window.ApexStockAsset.__v === V) return;

  var TOKEN_KEYS = ['apex_token', 'token', 'auth_token', 'apex_user_token'];
  var INTS = [['1m', '1د'], ['5m', '5د'], ['15m', '15د'], ['1h', '1س'], ['4h', '4س'], ['1d', 'يوم']];
  var QUOTE_MS = 12000;

  var S = {
    vis: false, pushed: false, item: null, quote: null,
    symbol: '', code: '', name: '', mkt: 'us',
    interval: '1h', ctype: 'line', bars: [], more: false, loadingBars: false,
    side: 'buy', otype: 'market', limit: '', qty: '',
    pf: null, pfAt: 0, pfErr: false, guest: false, fee: 0.002, fx: 0,
    tab: 'positions', busy: false, reqKey: ''
  };

  var root, panel, scrollEl, codeEl, mkEl, nameEl, pxEl, chgEl, monoEl, logoImg, cv, ctx;
  var intsEl, ctypeEl, cvld, statsEl, sideEl, typeEl, limRow, limInp, limCc, qtyInp, pctsEl, sumEl, availEl;
  var submitEl, formEl, guestEl, tabsEl, listEl, toastEl;
  var built = false, bodyOv = '', timer = null, toastT = null;

  /* ------------------------------ أدوات ------------------------------ */
  function token() {
    for (var i = 0; i < TOKEN_KEYS.length; i++) {
      try { var v = localStorage.getItem(TOKEN_KEYS[i]); if (v) return v; } catch (e) { }
    }
    return '';
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function apiJson(path, opts) {
    opts = opts || {};
    var headers = { Accept: 'application/json' }, t = token();
    if (t) headers.Authorization = 'Bearer ' + t;
    var init = { method: opts.method || 'GET', headers: headers, credentials: 'same-origin', cache: 'no-store' };
    if (opts.body) { headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(opts.body); }
    return fetch(path, init).then(function (res) {
      if (res.status === 401) { var e1 = new Error('unauthorized'); e1.code = 401; throw e1; }
      return res.json().catch(function () { return {}; }).then(function (body) {
        if (!res.ok || body.ok === false) {
          var e2 = new Error(body.error || ('http_' + res.status)); e2.code = body.error || res.status; throw e2;
        }
        return body;
      });
    });
  }
  function fmtPx(v) {
    var n = Number(v);
    if (!isFinite(n) || n <= 0) return '—';
    var d = n >= 1 ? 2 : 4;
    return n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  }
  function fmtQty(v) {
    var n = Number(v);
    if (!isFinite(n)) return '0';
    var t = n.toFixed(4).replace(/\.?0+$/, '');
    return Number(t).toLocaleString('en-US', { maximumFractionDigits: 4 });
  }
  function fmtUsdShort(v) {
    var n = Number(v);
    if (!isFinite(n)) return '0.00';
    return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  function fmtUsd(v) { return fmtUsdShort(v) + ' USDT'; }
  function fmtPct(v) {
    var n = Number(v);
    if (!isFinite(n)) return '—';
    return (n > 0 ? '+' : '') + n.toFixed(2) + '%';
  }
  function fmtDate(ms) {
    var n = Number(ms) || 0; if (!n) return '';
    var d = new Date(n), p = function (x) { return (x < 10 ? '0' : '') + x; };
    return d.getDate() + '/' + (d.getMonth() + 1) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  function curCode() { return S.mkt === 'hk' ? 'HKD' : 'USD'; }
  function mktLabel(m) { return String(m || '').toLowerCase() === 'hk' ? 'HK' : 'US'; }
  function ltr(s) { return '<span dir="ltr">' + esc(s) + '</span>'; }
  function errMsg(code) {
    switch (String(code)) {
      case 'insufficient_balance': return 'الرصيد المتاح من USDT غير كافٍ لتنفيذ العملية';
      case 'insufficient_qty': return 'لا تملك كمية كافية من هذا السهم للبيع';
      case 'quote_unavailable': return 'تعذّر الحصول على سعر السهم الآن — أعد المحاولة بعد قليل';
      case 'bad_qty': return 'أدخل كمية صحيحة أكبر من صفر';
      case 'bad_price': return 'أدخل سعراً صحيحاً للأمر المحدّد';
      case 'bad_code': return 'تعذّر التعرّف على السهم';
      case 'too_large': return 'حجم العملية أكبر من الحد المسموح';
      case 'bad_order': case 'not_found': return 'الأمر لم يعد متاحاً';
      case 'already_done': return 'تمّ تنفيذ الأمر أو إلغاؤه مسبقاً';
      case '401': case 'unauthorized': return 'سجّل الدخول لإتمام التداول';
      default: return 'تعذّر إتمام العملية الآن — أعد المحاولة';
    }
  }
  function showToast(msg) {
    if (!toastEl) return;
    toastEl.textContent = msg || '';
    toastEl.classList.add('on');
    clearTimeout(toastT);
    toastT = setTimeout(function () { toastEl.classList.remove('on'); }, 3200);
  }

  /* ------------------------------ الأنماط ------------------------------ */
  var CSS = '' +
    '.stx{position:fixed;inset:0;z-index:1200;display:none;justify-content:center;background:rgba(4,6,9,.62);direction:rtl;' +
    '  --sb:#0b0e11;--sp:#141920;--sp2:#1c232c;--sbd:#252d38;--st:#eef2f6;--sm:#8a94a3;--sg1:#f8d979;--sg2:#e0a615;--sgn:#0ecb81;--srd:#f6465d}' +
    'html[data-theme=light] .stx{--sb:#f6f8fb;--sp:#ffffff;--sp2:#eef1f6;--sbd:#e2e7ef;--st:#0d1421;--sm:#6b7686}' +
    '.stx.on{display:flex}' +
    '.stx *{box-sizing:border-box;-webkit-tap-highlight-color:transparent}' +
    '.stx [hidden]{display:none!important}' +
    '.stx-panel{width:100%;max-width:480px;height:100%;background:var(--sb);color:var(--st);display:flex;flex-direction:column;overflow:hidden;' +
    '  font-family:"Segoe UI",Tahoma,system-ui,sans-serif;position:relative}' +
    '.stx-hd{display:flex;align-items:center;gap:10px;padding:calc(10px + env(safe-area-inset-top)) 12px 10px;flex:0 0 auto;' +
    '  background:linear-gradient(135deg,#1b1f24,#0f1216);border-bottom:1px solid var(--sbd)}' +
    'html[data-theme=light] .stx-hd{background:linear-gradient(135deg,#ffffff,#eef1f6)}' +
    '.stx-back{width:36px;height:36px;flex:0 0 auto;border-radius:11px;border:1px solid var(--sbd);background:var(--sp2);color:var(--st);' +
    '  display:grid;place-items:center;cursor:pointer}' +
    '.stx-back svg{width:19px;height:19px;stroke:currentColor;fill:none;stroke-width:2.2;stroke-linecap:round;stroke-linejoin:round}' +
    '.stx-logo{width:40px;height:40px;flex:0 0 auto;border-radius:12px;overflow:hidden;display:grid;place-items:center;position:relative;' +
    '  background:linear-gradient(135deg,var(--sg1),var(--sg2));color:#231a02;font-weight:900;font-size:15px}' +
    '.stx-logo img{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;background:#fff}' +
    '.stx-id{flex:1;min-width:0}' +
    '.stx-cdline{display:flex;align-items:center;gap:6px;direction:ltr;justify-content:flex-end}' +
    '.stx-cd{font-size:15px;font-weight:900;letter-spacing:-.2px;color:var(--st)}' +
    '.stx-cd i{font-style:normal;font-size:9.5px;font-weight:800;color:var(--sm);border:1px solid var(--sbd);border-radius:5px;padding:1px 4px;margin-left:4px}' +
    '.stx-nm{font-size:11px;color:var(--sm);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:2px;direction:ltr;text-align:right}' +
    '.stx-q{flex:0 0 auto;text-align:left;direction:ltr}' +
    '.stx-px{font-size:19px;font-weight:900;font-variant-numeric:tabular-nums;line-height:1.1;white-space:nowrap}' +
    '.stx-px i{font-style:normal;font-size:10px;font-weight:800;color:var(--sm);margin-left:4px}' +
    '.stx-chg{font-size:12px;font-weight:800;margin-top:2px;direction:ltr}' +
    '.stx-chg.up{color:var(--sgn)}.stx-chg.dn{color:var(--srd)}.stx-chg.eq{color:var(--sm)}' +
    '.stx-scroll{flex:1;overflow-y:auto;-webkit-overflow-scrolling:touch;padding:10px 10px calc(28px + env(safe-area-inset-bottom));display:flex;flex-direction:column;gap:10px}' +
    '.stx-card{background:var(--sp);border:1px solid var(--sbd);border-radius:16px;padding:12px}' +
    '.stx-chips{display:flex;gap:6px;overflow-x:auto;margin-bottom:8px;scrollbar-width:none}' +
    '.stx-chips::-webkit-scrollbar{display:none}' +
    '.stx-cvhead{display:flex;align-items:center;gap:8px;margin-bottom:8px}' +
    '.stx-cvhead .stx-chips{margin-bottom:0;flex:1;min-width:0}' +
    '.stx-ctype{flex:0 0 auto;display:inline-flex;gap:3px;background:var(--sp2);border:1px solid var(--sbd);border-radius:10px;padding:3px}' +
    '.stx-ctype button{height:28px;padding:0 11px;border:0;border-radius:8px;background:transparent;color:var(--sm);font-family:inherit;font-size:11.5px;font-weight:800;cursor:pointer}' +
    '.stx-ctype button.on{background:var(--sp);color:var(--st);box-shadow:0 1px 5px rgba(0,0,0,.18)}' +
    '.stx-chip{flex:0 0 auto;padding:6px 12px;border-radius:999px;border:1px solid var(--sbd);background:var(--sp2);color:var(--sm);' +
    '  font-family:inherit;font-size:12px;font-weight:800;cursor:pointer}' +
    '.stx-chip.on{background:linear-gradient(135deg,var(--sg1),var(--sg2));color:#231a02;border-color:transparent}' +
    '.stx-cvwrap{position:relative;height:210px}' +
    '.stx-cvwrap canvas{width:100%;height:100%;display:block}' +
    '.stx-cvld{position:absolute;inset:0;display:grid;place-items:center;font-size:12.5px;font-weight:700;color:var(--sm);background:var(--sp);text-align:center}' +
    '.stx-cvld[hidden]{display:none}' +
    '.stx-stats{display:grid;grid-template-columns:repeat(5,1fr);gap:6px;margin-top:8px;border-top:1px dashed var(--sbd);padding-top:9px}' +
    '.stx-stats div{display:flex;flex-direction:column;align-items:center;gap:2px}' +
    '.stx-stats span{font-size:10px;color:var(--sm);font-weight:700}' +
    '.stx-stats b{font-size:11.5px;font-weight:800;direction:ltr;font-variant-numeric:tabular-nums}' +
    '.stx-seg{display:grid;grid-template-columns:1fr 1fr;gap:6px;background:var(--sp2);padding:4px;border-radius:12px;margin-bottom:8px}' +
    '.stx-seg2{border-radius:10px;padding:3px}' +
    '.stx-seg button{height:38px;border:0;border-radius:9px;background:transparent;color:var(--sm);font-family:inherit;font-size:14px;font-weight:900;cursor:pointer}' +
    '.stx-seg2 button{height:32px;font-size:12.5px}' +
    '.stx-seg button.on[data-side=buy]{background:linear-gradient(135deg,#14d98f,#0eb673);color:#04231a}' +
    '.stx-seg button.on[data-side=sell]{background:linear-gradient(135deg,#ff5d70,#e1384b);color:#ffffff}' +
    '.stx-seg2 button.on{background:var(--sp);color:var(--st);box-shadow:0 1px 6px rgba(0,0,0,.18)}' +
    '.stx-row{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:8px}' +
    '.stx-row label{font-size:12.5px;color:var(--sm);font-weight:700}' +
    '.stx-inp{display:flex;align-items:center;gap:6px;background:var(--sp2);border:1px solid var(--sbd);border-radius:11px;padding:0 10px;height:42px;width:200px;max-width:62%}' +
    '.stx-inp:focus-within{border-color:var(--sg2)}' +
    '.stx-inp input{flex:1;min-width:0;background:none;border:0;outline:none;color:var(--st);font-family:inherit;font-size:15px;font-weight:800;text-align:left}' +
    '.stx-inp span{font-size:10.5px;font-weight:800;color:var(--sm);flex:0 0 auto}' +
    '.stx-pcts{display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin-top:8px}' +
    '.stx-pcts button{height:32px;border-radius:9px;border:1px solid var(--sbd);background:var(--sp2);color:var(--sm);font-family:inherit;font-size:11.5px;font-weight:800;cursor:pointer}' +
    '.stx-pcts button:active{border-color:var(--sg2);color:var(--sg1)}' +
    '.stx-sum{margin-top:10px;border-top:1px dashed var(--sbd);padding-top:10px;display:flex;flex-direction:column;gap:7px}' +
    '.stx-sr{display:flex;justify-content:space-between;align-items:center;gap:8px;font-size:12.5px}' +
    '.stx-sr span{color:var(--sm)}' +
    '.stx-sr b{font-weight:800;direction:ltr;font-variant-numeric:tabular-nums;white-space:nowrap}' +
    '.stx-sr.big b{font-size:15px;color:var(--sg1)}' +
    'html[data-theme=light] .stx-sr.big b{color:#8a6a00}' +
    '.stx-avail{margin-top:9px;font-size:12px;color:var(--sm);font-weight:700}' +
    '.stx-avail b{color:var(--st);direction:ltr;unicode-bidi:isolate;display:inline-block;font-variant-numeric:tabular-nums}' +
    '.stx-submit{width:100%;height:48px;margin-top:12px;border:0;border-radius:14px;font-family:inherit;font-size:15px;font-weight:900;cursor:pointer;' +
    '  background:linear-gradient(135deg,var(--sg1),var(--sg2));color:#231a02}' +
    '.stx-submit.sell{background:linear-gradient(135deg,#ff5d70,#e1384b);color:#ffffff}' +
    '.stx-submit:disabled{opacity:.55}' +
    '.stx-guest{margin-top:4px;text-align:center;padding:6px 4px 2px}' +
    '.stx-guest-t{font-size:14px;font-weight:900;margin-bottom:4px}' +
    '.stx-guest-s{font-size:12px;color:var(--sm);line-height:1.7;margin-bottom:10px}' +
    '.stx-login{display:inline-block;padding:11px 26px;border-radius:12px;background:linear-gradient(135deg,var(--sg1),var(--sg2));color:#231a02;' +
    '  font-size:13.5px;font-weight:900;text-decoration:none}' +
    '.stx-ptabs{display:flex;gap:6px;margin-bottom:9px}' +
    '.stx-ptabs button{flex:1;height:36px;border-radius:10px;border:1px solid var(--sbd);background:var(--sp2);color:var(--sm);font-family:inherit;font-size:12px;font-weight:800;cursor:pointer;padding:0 4px}' +
    '.stx-ptabs button.on{background:rgba(248,217,121,.14);border-color:var(--sg2);color:var(--sg1)}' +
    'html[data-theme=light] .stx-ptabs button.on{color:#8a6a00}' +
    '.stx-suma{display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin-bottom:9px}' +
    '.stx-suma div{background:var(--sp2);border:1px solid var(--sbd);border-radius:11px;padding:8px 6px;display:flex;flex-direction:column;align-items:center;gap:3px;text-align:center}' +
    '.stx-suma span{font-size:10px;color:var(--sm);font-weight:700}' +
    '.stx-suma b{font-size:12px;font-weight:900;direction:ltr;font-variant-numeric:tabular-nums}' +
    '.stx-suma b.stx-up{color:var(--sgn)}.stx-suma b.stx-dn{color:var(--srd)}' +
    '.stx-h{border:1px solid var(--sbd);border-radius:13px;padding:10px;margin-bottom:8px;cursor:pointer;background:var(--sp2)}' +
    '.stx-h:last-child{margin-bottom:0}' +
    '.stx-oh{display:flex;align-items:center;gap:7px;margin-bottom:6px}' +
    '.stx-hn{font-size:11.5px;color:var(--sm);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;direction:ltr}' +
    '.stx-hg{display:grid;grid-template-columns:repeat(4,1fr);gap:5px}' +
    '.stx-hg div{display:flex;flex-direction:column;align-items:center;gap:2px;text-align:center}' +
    '.stx-hg span{font-size:9.5px;color:var(--sm);font-weight:700}' +
    '.stx-hg b{font-size:11.5px;font-weight:800;direction:ltr;font-variant-numeric:tabular-nums}' +
    '.stx-hg b.up{color:var(--sgn)}.stx-hg b.dn{color:var(--srd)}' +
    '.stx-o{border:1px solid var(--sbd);border-radius:13px;padding:10px;margin-bottom:8px;background:var(--sp2)}' +
    '.stx-o:last-child{margin-bottom:0}' +
    '.stx-bg{font-size:10.5px;font-weight:900;padding:2px 8px;border-radius:999px}' +
    '.stx-bg.buy{background:rgba(14,203,129,.16);color:var(--sgn)}' +
    '.stx-bg.sell{background:rgba(246,70,93,.16);color:var(--srd)}' +
    '.stx-od{margin-right:auto;font-size:10.5px;color:var(--sm);font-weight:700;direction:ltr}' +
    '.stx-ol{font-size:12px;color:var(--sm);font-weight:700;margin-bottom:7px;text-align:right}' +
    '.stx-of{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;font-weight:800}' +
    '.stx-cx{height:30px;padding:0 14px;border-radius:9px;border:1px solid var(--srd);background:transparent;color:var(--srd);font-family:inherit;font-size:11.5px;font-weight:900;cursor:pointer}' +
    '.stx-st{font-size:10.5px;font-weight:900;padding:2px 8px;border-radius:999px}' +
    '.stx-st.filled{background:rgba(14,203,129,.16);color:var(--sgn)}' +
    '.stx-st.canceled{background:rgba(138,148,163,.16);color:var(--sm)}' +
    '.stx-empty{padding:16px 8px;text-align:center;font-size:12.5px;color:var(--sm);line-height:1.8}' +
    '.stx-retry{margin-top:8px;height:32px;padding:0 16px;border-radius:9px;border:1px solid var(--sbd);background:var(--sp2);color:var(--st);font-family:inherit;font-size:12px;font-weight:800;cursor:pointer}' +
    '.stx-toast{position:absolute;left:50%;top:calc(70px + env(safe-area-inset-top));transform:translate(-50%,-14px);background:#20272f;color:#fff;' +
    '  border:1px solid var(--sbd);padding:10px 16px;border-radius:12px;font-size:13px;font-weight:800;opacity:0;transition:.25s;pointer-events:none;' +
    '  max-width:88%;text-align:center;z-index:6}' +
    '.stx-toast.on{opacity:1;transform:translate(-50%,0)}';

  /* ------------------------------ البناء ------------------------------ */
  function build() {
    if (built) return;
    built = true;
    if (!document.getElementById('stxStyle')) {
      var st = document.createElement('style'); st.id = 'stxStyle'; st.textContent = CSS;
      (document.head || document.documentElement).appendChild(st);
    }
    var d = document.createElement('div');
    d.className = 'stx'; d.id = 'stxRoot';
    d.innerHTML = '' +
      '<div class="stx-panel">' +
      '  <div class="stx-hd">' +
      '    <button class="stx-back" id="stxBack" type="button" aria-label="رجوع"><svg viewBox="0 0 24 24"><path d="M9 5l7 7-7 7"/></svg></button>' +
      '    <div class="stx-logo"><img id="stxLogo" alt="" hidden/><span id="stxMono">AP</span></div>' +
      '    <div class="stx-id">' +
      '      <div class="stx-cdline"><b class="stx-cd" id="stxCode">—<i id="stxMkt">US</i></b></div>' +
      '      <div class="stx-nm" id="stxName">—</div>' +
      '    </div>' +
      '    <div class="stx-q"><div class="stx-px" id="stxPx">—</div><div class="stx-chg eq" id="stxChg">—</div></div>' +
      '  </div>' +
      '  <div class="stx-scroll" id="stxScroll">' +
      '    <section class="stx-card">' +
      '      <div class="stx-cvhead">' +
      '        <div class="stx-ctype" id="stxCtype"><button type="button" data-c="line" class="on">خطي</button><button type="button" data-c="candle">شموع</button></div>' +
      '        <div class="stx-chips" id="stxInts"></div>' +
      '      </div>' +
      '      <div class="stx-cvwrap"><canvas id="stxCv"></canvas><div class="stx-cvld" id="stxCvld">جارٍ تحميل الرسم…</div></div>' +
      '      <div class="stx-stats" id="stxStats"></div>' +
      '    </section>' +
      '    <section class="stx-card" id="stxForm">' +
      '      <div class="stx-seg" id="stxSide"><button type="button" data-side="buy" class="on">شراء</button><button type="button" data-side="sell">بيع</button></div>' +
      '      <div class="stx-seg stx-seg2" id="stxType"><button type="button" data-type="market" class="on">سوق</button><button type="button" data-type="limit">محدّد</button></div>' +
      '      <div class="stx-row" id="stxLimRow" hidden><label>سعر الحدّ</label><div class="stx-inp"><input id="stxLim" inputmode="decimal" autocomplete="off" placeholder="0.00" dir="ltr"/><span id="stxLimCc">USD</span></div></div>' +
      '      <div class="stx-row"><label>الكمية</label><div class="stx-inp"><input id="stxQty" inputmode="decimal" autocomplete="off" placeholder="0" dir="ltr"/><span>سهم</span></div></div>' +
      '      <div class="stx-pcts" id="stxPcts"><button type="button" data-p="25">25%</button><button type="button" data-p="50">50%</button><button type="button" data-p="75">75%</button><button type="button" data-p="100">100%</button></div>' +
      '      <div class="stx-sum" id="stxSum"></div>' +
      '      <div class="stx-avail" id="stxAvail"></div>' +
      '      <button class="stx-submit" id="stxSubmit" type="button">شراء</button>' +
      '    </section>' +
      '    <section class="stx-card" id="stxGuest" hidden>' +
      '      <div class="stx-guest">' +
      '        <div class="stx-guest-t">سجّل الدخول للتداول</div>' +
      '        <div class="stx-guest-s">اشترِ وتبِع الأسهم مباشرةً من رصيد USDT في محفظتك، وتابع مراكزك وطلباتك من هنا.</div>' +
      '        <a class="stx-login" id="stxLogin" href="login.html">تسجيل الدخول</a>' +
      '      </div>' +
      '    </section>' +
      '    <section class="stx-card" id="stxPf">' +
      '      <div class="stx-ptabs" id="stxTabs">' +
      '        <button type="button" data-t="positions" class="on">مراكزي</button>' +
      '        <button type="button" data-t="orders">الطلبات المفتوحة</button>' +
      '        <button type="button" data-t="history">السجل</button>' +
      '      </div>' +
      '      <div id="stxList"></div>' +
      '    </section>' +
      '  </div>' +
      '  <div class="stx-toast" id="stxToast"></div>' +
      '</div>';
    document.body.appendChild(d);

    root = d;
    codeEl = document.getElementById('stxCode'); mkEl = document.getElementById('stxMkt');
    nameEl = document.getElementById('stxName'); pxEl = document.getElementById('stxPx'); chgEl = document.getElementById('stxChg');
    monoEl = document.getElementById('stxMono'); logoImg = document.getElementById('stxLogo');
    scrollEl = document.getElementById('stxScroll');
    cv = document.getElementById('stxCv'); cvld = document.getElementById('stxCvld'); statsEl = document.getElementById('stxStats');
    intsEl = document.getElementById('stxInts'); ctypeEl = document.getElementById('stxCtype');
    sideEl = document.getElementById('stxSide'); typeEl = document.getElementById('stxType');
    limRow = document.getElementById('stxLimRow'); limInp = document.getElementById('stxLim'); limCc = document.getElementById('stxLimCc');
    qtyInp = document.getElementById('stxQty'); pctsEl = document.getElementById('stxPcts');
    sumEl = document.getElementById('stxSum'); availEl = document.getElementById('stxAvail');
    submitEl = document.getElementById('stxSubmit'); formEl = document.getElementById('stxForm'); guestEl = document.getElementById('stxGuest');
    tabsEl = document.getElementById('stxTabs'); listEl = document.getElementById('stxList'); toastEl = document.getElementById('stxToast');

    logoImg.addEventListener('load', function () { logoImg.hidden = false; monoEl.hidden = true; });
    logoImg.addEventListener('error', function () { logoImg.hidden = true; monoEl.hidden = false; });

    document.getElementById('stxBack').addEventListener('click', function () { close(); });

    intsEl.innerHTML = INTS.map(function (x) {
      return '<button type="button" class="stx-chip" data-i="' + x[0] + '">' + x[1] + '</button>';
    }).join('');
    intsEl.addEventListener('click', function (e) {
      var b = e.target.closest('.stx-chip'); if (!b) return;
      var iv = b.getAttribute('data-i');
      if (iv === S.interval) return;
      S.interval = iv; paintInts(); loadKlines();
    });
    ctypeEl.addEventListener('click', function (e) {
      var b = e.target.closest('button[data-c]'); if (!b) return;
      var c = b.getAttribute('data-c') === 'candle' ? 'candle' : 'line';
      if (c === S.ctype) return;
      S.ctype = c; paintCtype(); drawChart();
    });

    sideEl.addEventListener('click', function (e) {
      var b = e.target.closest('button[data-side]'); if (!b) return;
      S.side = b.getAttribute('data-side') === 'sell' ? 'sell' : 'buy'; S.reqKey = ''; paintOrder();
    });
    typeEl.addEventListener('click', function (e) {
      var b = e.target.closest('button[data-type]'); if (!b) return;
      S.otype = b.getAttribute('data-type') === 'limit' ? 'limit' : 'market'; S.reqKey = ''; paintOrder();
    });
    limInp.addEventListener('input', function () {
      var v = String(limInp.value || '').replace(/[^0-9.]/g, '');
      if (v !== limInp.value) limInp.value = v;
      S.limit = v; S.reqKey = ''; paintSummary();
    });
    qtyInp.addEventListener('input', function () {
      var v = String(qtyInp.value || '').replace(/[^0-9.]/g, '');
      if (v !== qtyInp.value) qtyInp.value = v;
      S.qty = v; S.reqKey = ''; paintSummary();
    });
    pctsEl.addEventListener('click', function (e) {
      var b = e.target.closest('button[data-p]'); if (!b) return;
      applyPct(Number(b.getAttribute('data-p')) || 0);
    });
    submitEl.addEventListener('click', function () { submit(); });

    tabsEl.addEventListener('click', function (e) {
      var b = e.target.closest('button[data-t]'); if (!b) return;
      S.tab = b.getAttribute('data-t') || 'positions'; paintTabs(); renderList();
    });
    listEl.addEventListener('click', function (e) {
      var cx = e.target.closest('[data-cancel]');
      if (cx) { e.preventDefault(); cancelOrder(cx.getAttribute('data-cancel')); return; }
      var rt = e.target.closest('[data-retry]');
      if (rt) { e.preventDefault(); fetchPortfolio(); return; }
      var h = e.target.closest('[data-hold]');
      if (h) {
        var qty = Number(h.getAttribute('data-hold')) || 0;
        S.side = 'sell'; S.qty = qty > 0 ? String(Number(qty.toFixed(4))) : ''; S.reqKey = '';
        paintOrder();
        try { formEl.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (er) { }
      }
    });

    window.addEventListener('resize', function () { if (S.vis) drawChart(); });
  }

  /* ------------------------------ فتح/إغلاق ------------------------------ */
  function lockBody(on) {
    try {
      if (on) { bodyOv = document.body.style.overflow; document.body.style.overflow = 'hidden'; }
      else { document.body.style.overflow = bodyOv || ''; }
    } catch (e) { }
  }
  function open(item, opts) {
    if (!item) return;
    build();
    opts = opts || {};
    S.item = item;
    S.code = String(item.code || item.symbol || '').toUpperCase();
    S.symbol = String(item.symbol || item.code || '').toUpperCase();
    S.mkt = String(item.market || '').toLowerCase() === 'hk' ? 'hk' : 'us';
    S.name = item.name || S.code;
    S.quote = opts.quote || S.quote || null;
    if (!S.quote || !(Number(S.quote.price) > 0)) S.quote = null;
    S.side = 'buy'; S.otype = 'market'; S.limit = ''; S.qty = ''; S.reqKey = '';
    S.tab = 'positions'; S.ctype = 'line'; S.bars = []; S.more = false; S.loadingBars = false;
    S.busy = false; S.pfErr = false;
    if (S.interval === '1h' || INTS.filter(function (x) { return x[0] === S.interval; }).length === 0) S.interval = '1h';
    S.vis = true;
    root.classList.add('on');
    lockBody(true);
    if (!S.pushed) { try { history.pushState({ stx: 1 }, ''); S.pushed = true; } catch (e) { } }
    limInp.value = ''; qtyInp.value = '';
    intsEl.querySelectorAll('.stx-chip').forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-i') === S.interval); });
    paintHeader(); paintInts(); paintCtype(); paintTabs();
    cvld.hidden = false; cvld.textContent = 'جارٍ تحميل الرسم…';
    statsEl.innerHTML = '';
    renderList();
    paintOrder();
    paintGuest();
    try { scrollEl.scrollTop = 0; } catch (e) { }
    requestAnimationFrame(function () { drawChart(); });
    loadKlines();
    refreshQuote();
    fetchPortfolio();
    startTimer();
  }
  function finishClose() {
    if (!S.vis) return;
    S.vis = false;
    if (root) root.classList.remove('on');
    lockBody(false);
    stopTimer();
    S.pushed = false;
  }
  function close() {
    if (!S.vis) return;
    if (S.pushed) {
      S.pushed = false;
      try { history.back(); } catch (e) { finishClose(); return; }
      setTimeout(function () { if (S.vis) finishClose(); }, 350);
    } else finishClose();
  }
  window.addEventListener('popstate', function () {
    if (!S.vis) return;
    /* نؤجّل الإغلاق قليلاً حتى لا تراه قائمة الأسواق كرجوع للخلف */
    setTimeout(finishClose, 0);
  });

  /* ------------------------------ الترويسة ------------------------------ */
  function paintHeader() {
    codeEl.firstChild.nodeValue = S.code || '—';
    mkEl.textContent = mktLabel(S.mkt);
    nameEl.textContent = S.name || S.code;
    monoEl.textContent = (String(S.code || '').replace(/[^A-Z0-9]/gi, '').slice(0, 2) || 'AP').toUpperCase();
    monoEl.hidden = false; logoImg.hidden = true;
    logoImg.removeAttribute('src');
    logoImg.src = '/api/stocks/logo?code=' + encodeURIComponent(S.code) + (S.mkt === 'hk' ? '&market=hk' : '');
    paintQuote();
  }
  function paintQuote() {
    var q = S.quote, p = q ? Number(q.price) : 0;
    if (p > 0) {
      pxEl.innerHTML = esc(fmtPx(p)) + '<i>' + esc(curCode()) + '</i>';
      var ch = q ? Number(q.changePct) : NaN;
      chgEl.textContent = isFinite(ch) ? fmtPct(ch) : '—';
      chgEl.className = 'stx-chg ' + (ch > 0 ? 'up' : ch < 0 ? 'dn' : 'eq');
    } else {
      pxEl.textContent = '—';
      chgEl.textContent = '—'; chgEl.className = 'stx-chg eq';
    }
  }
  function refreshQuote() {
    if (!S.symbol) return;
    apiJson('/api/stocks/quotes?symbols=' + encodeURIComponent(S.symbol)).then(function (b) {
      var q = (b.quotes || {})[S.symbol];
      if (q && Number(q.price) > 0) {
        S.quote = q;
        paintQuote();
        paintSummary();
      }
    }).catch(function () { });
  }
  function startTimer() {
    stopTimer();
    timer = setInterval(function () {
      if (!S.vis || document.hidden) return;
      refreshQuote();
    }, QUOTE_MS);
  }
  function stopTimer() { if (timer) { clearInterval(timer); timer = null; } }

  /* ------------------------------ الرسم البياني ------------------------------ */
  function paintInts() {
    intsEl.querySelectorAll('.stx-chip').forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-i') === S.interval); });
  }
  function paintCtype() {
    if (!ctypeEl) return;
    ctypeEl.querySelectorAll('button[data-c]').forEach(function (b) {
      b.classList.toggle('on', b.getAttribute('data-c') === S.ctype);
    });
  }
  function loadKlines() {
    if (!S.symbol) return;
    S.loadingBars = true;
    cvld.hidden = false; cvld.textContent = 'جارٍ تحميل الرسم…';
    var sig = S.symbol + '|' + S.interval;
    apiJson('/api/stocks/klines?symbol=' + encodeURIComponent(S.symbol) + '&interval=' + encodeURIComponent(S.interval) + '&limit=200')
      .then(function (b) {
        if (sig !== (S.symbol + '|' + S.interval)) return;
        S.bars = b.bars || []; S.more = !!b.more;
        drawChart(); paintStats();
        if (S.bars.length) cvld.hidden = true;
        else { cvld.hidden = false; cvld.textContent = 'لا توجد بيانات لهذه الفترة'; }
      })
      .catch(function (e) {
        if (sig !== (S.symbol + '|' + S.interval)) return;
        cvld.hidden = false;
        cvld.textContent = e && e.code === 401 ? 'سجّل الدخول لعرض الرسم' : 'تعذّر تحميل الرسم — أعد المحاولة';
      })
      .finally(function () { S.loadingBars = false; });
  }
  function sma(values, period) {
    var out = new Array(values.length).fill(null), sum = 0;
    for (var i = 0; i < values.length; i++) {
      sum += values[i];
      if (i >= period) sum -= values[i - period];
      if (i >= period - 1) out[i] = sum / period;
    }
    return out;
  }
  function drawChart() {
    if (!cv) return;
    var r = cv.getBoundingClientRect();
    if (r.width < 20 || r.height < 20) return;
    if (!ctx) ctx = cv.getContext('2d');
    if (!ctx) return;
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    cv.width = Math.round(r.width * dpr); cv.height = Math.round(r.height * dpr);
    var g = ctx;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    var w = r.width, h = r.height;
    g.clearRect(0, 0, w, h);
    g.direction = 'ltr';
    var bars = S.bars || [];
    if (!bars.length) return;
    var light = document.documentElement.getAttribute('data-theme') === 'light';
    var gridC = light ? 'rgba(20,30,45,.10)' : 'rgba(120,132,148,.20)';
    var txtC = light ? '#6b7686' : '#7b8797';
    var padL = 6, padR = 56, padT = 8, padB = 18;
    var plotW = Math.max(20, w - padL - padR), priceH = Math.max(20, h - padT - padB);
    var max = -Infinity, min = Infinity, i;
    for (i = 0; i < bars.length; i++) { if (bars[i][2] > max) max = bars[i][2]; if (bars[i][3] < min) min = bars[i][3]; }
    if (!isFinite(max) || !isFinite(min)) return;
    if (max === min) { max = max * 1.01; min = min * 0.99; }
    var pad = (max - min) * 0.08; max += pad; min -= pad;
    var Y = function (v) { return padT + (max - v) / (max - min) * priceH; };
    var cw = plotW / bars.length;
    var X = function (ix) { return padL + (ix + 0.5) * cw; };
    var bodyW = Math.max(1, Math.min(11, cw * 0.62));

    g.font = '10px Segoe UI, Tahoma, sans-serif';
    g.textAlign = 'left'; g.textBaseline = 'middle';
    for (var k = 0; k <= 4; k++) {
      var pv = min + (max - min) * k / 4, gy = Y(pv);
      g.strokeStyle = gridC; g.lineWidth = 1;
      g.beginPath(); g.moveTo(padL, gy + 0.5); g.lineTo(w - padR, gy + 0.5); g.stroke();
      g.fillStyle = txtC; g.fillText(fmtPx(pv), w - padR + 5, gy);
    }
    var closes = bars.map(function (x) { return x[4]; });
    function line(vals, color, width) {
      g.strokeStyle = color; g.lineWidth = width || 1.2; g.beginPath();
      var begun = false;
      for (var i2 = 0; i2 < vals.length; i2++) {
        if (vals[i2] == null) { begun = false; continue; }
        if (!begun) { g.moveTo(X(i2), Y(vals[i2])); begun = true; }
        else g.lineTo(X(i2), Y(vals[i2]));
      }
      g.stroke();
    }
    if (S.ctype === 'candle') {
      for (var c = 0; c < bars.length; c++) {
        var b = bars[c], up = b[4] >= b[1], col = up ? '#0ecb81' : '#f6465d';
        var cx = X(c);
        g.strokeStyle = col; g.fillStyle = col; g.lineWidth = 1;
        g.beginPath(); g.moveTo(cx, Y(b[2])); g.lineTo(cx, Y(b[3])); g.stroke();
        var top = Y(Math.max(b[1], b[4])), bot = Y(Math.min(b[1], b[4])), bh = Math.max(1, bot - top);
        if (bodyW <= 1.4) g.fillRect(cx - 0.5, top, 1, bh);
        else g.fillRect(cx - bodyW / 2, top, bodyW, bh);
      }
      line(sma(closes, 7), light ? '#d99a00' : '#f0b429');
      line(sma(closes, 25), light ? '#2f6fe0' : '#4b8bf4');
    } else {
      /* الوضع الخطي (الافتراضي): خط الإغلاق + تعبئة متدرّجة بلون الاتجاه */
      var trendUp = closes[closes.length - 1] >= closes[0];
      var lc = trendUp ? '#0ecb81' : '#f6465d';
      var baseY = padT + priceH;
      g.beginPath();
      for (var i3 = 0; i3 < closes.length; i3++) {
        var px3 = X(i3), py3 = Y(closes[i3]);
        if (i3 === 0) g.moveTo(px3, py3); else g.lineTo(px3, py3);
      }
      g.lineTo(X(closes.length - 1), baseY);
      g.lineTo(X(0), baseY);
      g.closePath();
      var grad = g.createLinearGradient(0, padT, 0, baseY);
      grad.addColorStop(0, trendUp ? 'rgba(14,203,129,.26)' : 'rgba(246,70,93,.26)');
      grad.addColorStop(1, trendUp ? 'rgba(14,203,129,0)' : 'rgba(246,70,93,0)');
      g.fillStyle = grad; g.fill();
      line(closes, lc, 2);
      g.beginPath(); g.arc(X(closes.length - 1), Y(closes[closes.length - 1]), 3, 0, Math.PI * 2);
      g.fillStyle = lc; g.fill();
    }
    var last = bars[bars.length - 1][4];
    if (last >= min && last <= max) {
      var ly = Y(last);
      g.strokeStyle = 'rgba(240,180,41,.55)'; g.setLineDash([4, 4]);
      g.beginPath(); g.moveTo(padL, ly); g.lineTo(w - padR, ly); g.stroke(); g.setLineDash([]);
    }
  }
  function paintStats() {
    var bars = S.bars || [];
    if (!bars.length) { statsEl.innerHTML = ''; return; }
    var b = bars[bars.length - 1];
    var cells = [['افتتاح', fmtPx(b[1])], ['أعلى', fmtPx(b[2])], ['أدنى', fmtPx(b[3])], ['إغلاق', fmtPx(b[4])], ['حجم', compact(b[5])]];
    statsEl.innerHTML = cells.map(function (c) {
      return '<div><span>' + esc(c[0]) + '</span><b>' + esc(c[1]) + '</b></div>';
    }).join('');
  }
  function compact(v) {
    var n = Number(v) || 0;
    if (n >= 1e9) return (n / 1e9).toFixed(2) + 'B';
    if (n >= 1e6) return (n / 1e6).toFixed(2) + 'M';
    if (n >= 1e3) return (n / 1e3).toFixed(1) + 'K';
    return n.toFixed(0);
  }

  /* ------------------------------ المحفظة والحسابات ------------------------------ */
  function fxRate() {
    var f = Number(S.fx) || (S.pf && S.pf.fx ? Number(S.pf.fx.HKDUSD) : 0) || 0.128;
    return f > 0 ? f : 0.128;
  }
  function toUsd(native) { return S.mkt === 'hk' ? native * fxRate() : native; }
  function feeRate() { return S.fee > 0 ? S.fee : 0.002; }
  function holdingOf() {
    if (!S.pf || !S.pf.holdings) return null;
    var list = S.pf.holdings;
    for (var i = 0; i < list.length; i++) {
      if (list[i].code === S.code && list[i].market === S.mkt) return list[i];
    }
    return null;
  }
  function reservedSell() {
    if (!S.pf || !S.pf.orders) return 0;
    var sum = 0;
    S.pf.orders.forEach(function (o) {
      if (o.side === 'sell' && o.code === S.code && o.market === S.mkt) sum += Number(o.qty) || 0;
    });
    return sum;
  }
  function availShares() {
    var h = holdingOf();
    if (!h) return 0;
    return Math.max(0, (Number(h.qty) || 0) - reservedSell());
  }
  function availUsdt() {
    return S.pf && S.pf.usdt ? Math.max(0, Number(S.pf.usdt.available) || 0) : 0;
  }
  function calc() {
    var qty = Number(S.qty);
    if (!isFinite(qty) || qty < 0) qty = 0;
    var native = S.otype === 'limit' ? Number(S.limit) : (S.quote ? Number(S.quote.price) : 0);
    if (!isFinite(native) || native < 0) native = 0;
    var usd = toUsd(native);
    var gross = usd * qty, fee = gross * feeRate();
    return {
      qty: qty, native: native, usd: usd, gross: gross, fee: fee,
      total: S.side === 'buy' ? gross + fee : gross - fee,
      cur: curCode()
    };
  }
  function paintSummary() {
    if (!sumEl) return;
    var c = calc();
    var pxTxt = c.native > 0 ? (fmtPx(c.native) + ' ' + c.cur) : '—';
    sumEl.innerHTML = '' +
      '<div class="stx-sr"><span>سعر التنفيذ</span><b>' + esc(pxTxt) + '</b></div>' +
      '<div class="stx-sr"><span>الكمية</span><b>' + esc(c.qty > 0 ? fmtQty(c.qty) : '0') + '</b></div>' +
      '<div class="stx-sr"><span>قيمة الصفقة</span><b>' + esc(fmtUsd(c.gross)) + '</b></div>' +
      '<div class="stx-sr"><span>العمولة (<span dir="ltr">' + (feeRate() * 100).toFixed(2) + '%</span>)</span><b>' + esc(fmtUsd(c.fee)) + '</b></div>' +
      '<div class="stx-sr big"><span>' + (S.side === 'buy' ? 'الإجمالي المطلوب' : 'صافي المبلغ المستلم') + '</span><b>' + esc(fmtUsd(c.total > 0 ? c.total : 0)) + '</b></div>';
  }
  function paintOrder() {
    if (!sideEl) return;
    sideEl.querySelectorAll('button').forEach(function (b) {
      b.classList.toggle('on', b.getAttribute('data-side') === S.side);
    });
    typeEl.querySelectorAll('button').forEach(function (b) {
      b.classList.toggle('on', b.getAttribute('data-type') === S.otype);
    });
    limRow.hidden = S.otype !== 'limit';
    limCc.textContent = curCode();
    if (S.otype === 'limit' && S.limit === '' && S.quote && Number(S.quote.price) > 0) {
      S.limit = String(Number(Number(S.quote.price).toFixed(S.quote.price >= 1 ? 2 : 4)));
      limInp.value = S.limit;
    }
    submitEl.textContent = S.busy ? 'جارٍ التنفيذ…' : ((S.side === 'buy' ? 'شراء ' : 'بيع ') + S.code);
    submitEl.className = 'stx-submit' + (S.side === 'sell' ? ' sell' : '');
    submitEl.disabled = !!S.busy || S.guest;
    paintSummary();
    if (S.side === 'buy') {
      availEl.innerHTML = S.pf
        ? 'الرصيد المتاح: <b>' + esc(fmtUsd(availUsdt())) + '</b>'
        : 'الرصيد المتاح: <b>—</b>';
    } else {
      availEl.innerHTML = S.pf
        ? 'الكمية المتاحة للبيع: <b>' + esc(fmtQty(availShares())) + ' سهم</b>'
        : 'الكمية المتاحة للبيع: <b>—</b>';
    }
  }
  function applyPct(p) {
    var pctv = Math.max(0, Math.min(100, p)) / 100;
    if (!S.pf) { showToast('جارٍ تحميل المحفظة…'); return; }
    if (S.side === 'buy') {
      var c = calc();
      var unitUsd = c.usd * (1 + feeRate());
      if (!(unitUsd > 0)) { showToast('جارٍ تحميل السعر…'); return; }
      var maxQ = Math.floor((availUsdt() / unitUsd) * pctv * 10000) / 10000;
      S.qty = maxQ > 0 ? String(maxQ) : '';
    } else {
      var maxS = Math.floor(availShares() * pctv * 100) / 100;
      S.qty = maxS > 0 ? String(maxS) : '';
    }
    S.reqKey = '';
    qtyInp.value = S.qty;
    paintOrder();
  }
  function paintGuest() {
    if (!formEl || !guestEl) return;
    var g = !!S.guest;
    formEl.hidden = g;
    guestEl.hidden = !g;
    try { document.getElementById('stxLogin').href = 'login.html?next=' + encodeURIComponent('markets.html'); } catch (e) { }
  }

  /* ------------------------------ المحفظة (API) ------------------------------ */
  function fetchPortfolio() {
    if (!token()) {
      S.guest = true; S.pf = null;
      paintGuest(); paintOrder(); renderList();
      return;
    }
    apiJson('/api/stocks/trade/portfolio').then(function (b) {
      S.pf = b; S.guest = false; S.pfErr = false; S.pfAt = Date.now();
      S.fee = Number(b.feeRate) > 0 ? Number(b.feeRate) : 0.002;
      if (b.fx && Number(b.fx.HKDUSD) > 0) S.fx = Number(b.fx.HKDUSD);
      paintGuest(); paintOrder(); paintTabs(); renderList();
    }).catch(function (e) {
      if (e && e.code === 401) { S.guest = true; S.pf = null; paintGuest(); }
      else { S.pfErr = true; }
      paintOrder(); paintTabs(); renderList();
    });
  }
  function paintTabs() {
    if (!tabsEl) return;
    var n = S.pf && S.pf.orders ? S.pf.orders.length : 0;
    tabsEl.querySelectorAll('button').forEach(function (b) {
      var t = b.getAttribute('data-t');
      b.classList.toggle('on', t === S.tab);
      if (t === 'orders') b.textContent = 'الطلبات المفتوحة' + (n > 0 ? ' (' + n + ')' : '');
    });
  }
  function renderList() {
    if (!listEl) return;
    if (S.guest) {
      listEl.innerHTML = '<div class="stx-empty">سجّل الدخول لعرض مراكزك من الأسهم وطلباتك وسجلك.</div>';
      return;
    }
    if (S.pfErr && !S.pf) {
      listEl.innerHTML = '<div class="stx-empty">تعذّر تحميل بيانات المحفظة.<br/><button type="button" class="stx-retry" data-retry="1">إعادة المحاولة</button></div>';
      return;
    }
    if (!S.pf) {
      listEl.innerHTML = '<div class="stx-empty">جارٍ تحميل المحفظة…</div>';
      return;
    }
    if (S.tab === 'positions') renderPositions();
    else if (S.tab === 'orders') renderOrders();
    else renderHistory();
  }
  function renderPositions() {
    var pf = S.pf, hs = pf.holdings || [];
    var sum = pf.summary || {};
    var pnl = Number(sum.pnlUsd) || 0;
    var top = '<div class="stx-suma">' +
      '<div><span>قيمة الأسهم</span><b>' + esc(fmtUsd(sum.holdingsValueUsd || 0)) + '</b></div>' +
      '<div><span>ربح / خسارة</span><b class="' + (pnl >= 0 ? 'stx-up' : 'stx-dn') + '">' + esc((pnl > 0 ? '+' : '') + fmtUsd(pnl)) + '</b></div>' +
      '<div><span>USDT المتاح</span><b>' + esc(fmtUsd(pf.usdt ? pf.usdt.available : 0)) + '</b></div>' +
      '</div>';
    if (!hs.length) {
      listEl.innerHTML = top + '<div class="stx-empty">لا توجد لديك مراكز من الأسهم بعد.<br/>اشترِ سهماً من النموذج أعلاه ليظهر هنا.</div>';
      return;
    }
    listEl.innerHTML = top + hs.map(function (h) {
      var up = (Number(h.pnlUsd) || 0) >= 0;
      return '<div class="stx-h" data-hold="' + esc(h.qty) + '">' +
        '<div class="stx-oh"><b class="stx-cd">' + esc(h.code) + '<i>' + esc(mktLabel(h.market)) + '</i></b>' +
        '<span class="stx-hn">' + esc(h.name || '') + '</span></div>' +
        '<div class="stx-hg">' +
        '<div><span>الكمية</span><b>' + esc(fmtQty(h.qty)) + '</b></div>' +
        '<div><span>متوسط التكلفة</span><b>' + esc(fmtUsdShort(h.avgCostUsd)) + '</b></div>' +
        '<div><span>القيمة (USDT)</span><b>' + esc(fmtUsdShort(h.valueUsd)) + '</b></div>' +
        '<div><span>ربح / خسارة</span><b class="' + (up ? 'up' : 'dn') + '">' + esc(fmtPct(h.pnlPct)) + '</b></div>' +
        '</div></div>';
    }).join('');
  }
  function renderOrders() {
    var os = (S.pf.orders || []);
    if (!os.length) {
      listEl.innerHTML = '<div class="stx-empty">لا توجد طلبات مفتوحة حالياً.<br/>الأوامر المحدّدة تبقى هنا حتى بلوغ السعر أو إلغائها.</div>';
      return;
    }
    listEl.innerHTML = os.map(function (o) {
      var cc = o.market === 'hk' ? 'HKD' : 'USD';
      var foot = o.side === 'buy'
        ? 'المبلغ المحجوز: ' + ltr(fmtUsd(o.reserveUsd))
        : 'الكمية محجوزة للأمر';
      return '<div class="stx-o">' +
        '<div class="stx-oh"><span class="stx-bg ' + esc(o.side) + '">' + (o.side === 'buy' ? 'شراء' : 'بيع') + '</span>' +
        '<b class="stx-cd">' + esc(o.code) + '<i>' + esc(mktLabel(o.market)) + '</i></b>' +
        '<span class="stx-od">' + esc(fmtDate(o.createdAt)) + '</span></div>' +
        '<div class="stx-ol">الكمية ' + esc(fmtQty(o.qty)) + ' · سعر الحدّ ' + ltr(fmtPx(o.limitPrice) + ' ' + cc) + '</div>' +
        '<div class="stx-of"><span>' + foot + '</span><button type="button" class="stx-cx" data-cancel="' + esc(o.id) + '">إلغاء</button></div>' +
        '</div>';
    }).join('');
  }
  function renderHistory() {
    var ts = (S.pf.trades || []);
    if (!ts.length) {
      listEl.innerHTML = '<div class="stx-empty">لا يوجد سجل تداول بعد.</div>';
      return;
    }
    listEl.innerHTML = ts.map(function (o) {
      var cc = o.market === 'hk' ? 'HKD' : 'USD';
      var done = o.status === 'filled';
      var line = done
        ? ('الكمية ' + esc(fmtQty(o.qty)) + ' · سعر التنفيذ ' + ltr(fmtPx(o.fillPrice) + ' ' + cc))
        : ('الكمية ' + esc(fmtQty(o.qty)) + (o.limitPrice ? ' · سعر الحدّ ' + ltr(fmtPx(o.limitPrice) + ' ' + cc) : ''));
      var foot = done
        ? (o.side === 'buy' ? 'المبلغ المدفوع ' : 'صافي المستلم ') + ltr(fmtUsd(o.totalUsd))
        : (o.orderType === 'limit' ? 'أمر محدّد لم يُنفَّذ' : 'لم يُنفَّذ');
      return '<div class="stx-o">' +
        '<div class="stx-oh"><span class="stx-bg ' + esc(o.side) + '">' + (o.side === 'buy' ? 'شراء' : 'بيع') + '</span>' +
        '<b class="stx-cd">' + esc(o.code) + '<i>' + esc(mktLabel(o.market)) + '</i></b>' +
        '<span class="stx-od">' + esc(fmtDate(o.filledAt || o.createdAt)) + '</span></div>' +
        '<div class="stx-ol">' + line + '</div>' +
        '<div class="stx-of"><span>' + foot + '</span><span class="stx-st ' + (done ? 'filled' : 'canceled') + '">' + (done ? 'منفّذ' : 'ملغى') + '</span></div>' +
        '</div>';
    }).join('');
  }

  /* ------------------------------ تنفيذ الأمر ------------------------------ */
  function submit() {
    if (S.busy) return;
    if (S.guest) { showToast('سجّل الدخول لإتمام التداول'); return; }
    if (!S.pf) { showToast('جارٍ تحميل المحفظة…'); return; }
    var c = calc();
    if (!(c.qty > 0)) { showToast('أدخل كمية صحيحة أكبر من صفر'); return; }
    if (S.otype === 'limit' && !(Number(S.limit) > 0)) { showToast('أدخل سعر الحدّ'); return; }
    if (S.side === 'buy' && c.total > availUsdt() + 1e-6) { showToast('الرصيد المتاح من USDT غير كافٍ لتنفيذ العملية'); return; }
    if (S.side === 'sell' && c.qty > availShares() + 1e-9) { showToast('لا تملك كمية كافية من هذا السهم للبيع'); return; }
    if (!S.reqKey) S.reqKey = 'stx-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10);
    S.busy = true; paintOrder();
    var body = {
      code: S.code, market: S.mkt, symbol: S.symbol, name: S.name,
      side: S.side, orderType: S.otype, qty: c.qty, requestKey: S.reqKey
    };
    if (S.otype === 'limit') body.limitPrice = Number(S.limit);
    apiJson('/api/stocks/trade/order', { method: 'POST', body: body }).then(function (b) {
      S.busy = false; S.reqKey = '';
      S.qty = ''; qtyInp.value = '';
      showToast(b.message || (S.side === 'buy' ? 'تم تنفيذ أمر الشراء' : 'تم تنفيذ أمر البيع'));
      if (b.order && b.order.status === 'open') S.tab = 'orders';
      paintTabs(); paintOrder(); renderList();
      fetchPortfolio();
      refreshQuote();
    }).catch(function (e) {
      S.busy = false;
      if (e && e.code === 401) { S.guest = true; paintGuest(); }
      showToast(errMsg(e && e.code));
      paintOrder();
    });
  }
  function cancelOrder(id) {
    if (!id) return;
    apiJson('/api/stocks/trade/cancel', { method: 'POST', body: { id: Number(id) } }).then(function () {
      showToast('تم إلغاء الأمر');
      fetchPortfolio();
    }).catch(function (e) {
      showToast(errMsg(e && e.code));
      fetchPortfolio();
    });
  }

  /* ------------------------------ الواجهة العامة ------------------------------ */
  window.ApexStockAsset = {
    __v: V,
    open: open,
    close: close,
    isOpen: function () { return !!S.vis; }
  };
})();
