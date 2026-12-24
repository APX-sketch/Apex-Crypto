/* ============================================================================
   Apex — التمويل التقليدي (أسهم أمريكية + هونغ كونغ)
   صفحة كاملة تُفتح داخل markets.html نفسها عند اختيار تبويب «التمويل التقليدي».

   · تُبنى مرة واحدة عند أول فتح، وتُخفى (لا تُحذف) عند الرجوع — فتح فوري بعدها.
   · القائمة مُصفّحة: ٦٠ سهماً لكل طلب، والأسعار تُطلب للأسماء الظاهرة فقط.
   · الشموع تُجلب عند فتح السهم وحده: ٥٠٠ شمعة، والأقدم تُحمّل عند السحب.
   · لا صندوق محفظة ولا أي كتابة: قراءة أسعار وقوائم فقط.
   · تحتفظ بنفس الواجهة القديمة (mount / unmount / open / isMounted) حتى تعمل
     markets-page.js كما هي بلا أي تعديل.
   ============================================================================ */
(function () {
  'use strict';

  var VERSION = 'tfx-12';
  if (window.ApexTradFi && window.ApexTradFi.__v === VERSION) return;

  var PAGE = 60, BAR_LIMIT = 500, MAX_BARS = 6000, REFRESH_MS = 30000, QUOTE_MAX = 50;
  var qTick = null;
  var TOKEN_KEYS = ['apex_token', 'token', 'auth_token', 'apex_user_token'];
  var INTERVALS = [['1m', '1د'], ['5m', '5د'], ['15m', '15د'], ['1h', '1س'], ['4h', '4س'], ['1d', 'يوم']];

  /* أسماء احتياطية لأسهم أمريكية معروفة (تُستخدم فقط في وضع العرض العام). */
  var NAMES = {
    AAPL: 'Apple Inc.', MSFT: 'Microsoft Corp.', NVDA: 'NVIDIA Corp.', TSLA: 'Tesla Inc.',
    AMZN: 'Amazon.com', GOOGL: 'Alphabet Inc.', META: 'Meta Platforms', NFLX: 'Netflix',
    AMD: 'Advanced Micro Devices', INTC: 'Intel Corp.', JPM: 'JPMorgan Chase', V: 'Visa Inc.',
    MA: 'Mastercard', WMT: 'Walmart', DIS: 'Walt Disney', BA: 'Boeing Co.', KO: 'Coca-Cola',
    PEP: 'PepsiCo', XOM: 'Exxon Mobil', CVX: 'Chevron', COIN: 'Coinbase Global', PLTR: 'Palantir',
    UBER: 'Uber Technologies', SHOP: 'Shopify', ARM: 'Arm Holdings', AVGO: 'Broadcom',
    ORCL: 'Oracle Corp.', CRM: 'Salesforce', MSTR: 'Strategy (MicroStrategy)', HOOD: 'Robinhood',
    COST: 'Costco', NKE: 'Nike', PYPL: 'PayPal', T: 'AT&T', F: 'Ford Motor', GM: 'General Motors',
    BAC: 'Bank of America', PFE: 'Pfizer', MRK: 'Merck & Co.', LLY: 'Eli Lilly', UNH: 'UnitedHealth',
    TSM: 'TSMC', BABA: 'Alibaba', NIO: 'NIO Inc.', RIVN: 'Rivian', LCID: 'Lucid Group',
    SOFI: 'SoFi Technologies', MARA: 'MARA Holdings', RIOT: 'Riot Platforms', SPY: 'SPDR S&P 500 ETF',
    QQQ: 'Invesco QQQ Trust', IWM: 'iShares Russell 2000', DIA: 'SPDR Dow Jones ETF'
  };

  var state = {
    market: 'us', query: '', offset: 0, items: [], counts: { all: 0, us: 0, hk: 0 }, dir: {},
    done: false, loading: false, booted: false, guest: false, error: '',
    quotes: {}, prev: {}, visible: {}, sig: '',
    sym: '', code: '', name: '', mkt: 'us', interval: '1h', bars: [], more: true, loadingBars: false,
    ind: { ma: true, vol: true }, view: { start: 0, end: 0 }, drag: null
  };

  var root, listEl, countEl, liveEl, navEl, srchEl, srchInput, sheetEl, canvas, ctx, cvBox, hintEl, ldEl;
  var statsEl, shCode, shName, shPx, shChg, shAv;
  var mounted = false, pushed = false, lastCat = '', timer = null, io = null, bodyOverflow = '';
  var DEEP = { on: false, at: 0, tries: 0, user: false };

  /* ------------------------------ أدوات ------------------------------ */
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function token() {
    for (var i = 0; i < TOKEN_KEYS.length; i++) {
      try { var v = localStorage.getItem(TOKEN_KEYS[i]); if (v) return v; } catch (e) { }
    }
    return '';
  }
  function px(v) {
    var n = Number(v);
    if (!isFinite(n) || n <= 0) return '—';
    var d = n >= 1000 ? 2 : n >= 1 ? 2 : 4;
    return n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  }
  function pct(v) {
    var n = Number(v);
    if (!isFinite(n)) return '—';
    return (n > 0 ? '+' : '') + n.toFixed(2) + '%';
  }
  function compact(v) {
    var n = Number(v) || 0;
    if (n >= 1e9) return (n / 1e9).toFixed(2) + 'B';
    if (n >= 1e6) return (n / 1e6).toFixed(2) + 'M';
    if (n >= 1e3) return (n / 1e3).toFixed(1) + 'K';
    return n.toFixed(0);
  }
  function dirOf(v) { return v > 0 ? 'up' : v < 0 ? 'dn' : 'eq'; }
  /* لون السعر حسب اليوم: صعود أخضر، هبوط أحمر، ثبات أبيض. */
  function pxColor(v) { var n = Number(v); return n > 0 ? '#0ecb81' : n < 0 ? '#f6465d' : '#eaecef'; }
  /* ---------------- شعارات الشركات ---------------- */
  /* المصدر يحدَّد مرة واحدة: مسار السيرفر المخزَّن (أسرع وأخف)، وإن لم يكن
     مركّباً على السيرفر نرجع لصورة الشركة المباشرة. وأي رمز بلا شعار يبقى
     على الحرفين الأولين — قسم التحميل لا يعلق أبداً. */
  var LOGO_MODE = '', LOGO_PENDING = [], LOGO_STEP_FAILS = 0, LOGO_FAILED = {}, LOGO_QUEUE = [], LOGO_TIMER = null, LOGO_SRC = {};
  function logoUrl(code, mkt, mode) {
    if (mode === 'direct') {
      var c = mkt === 'hk' ? code + '.HK' : code;
      return 'https://financialmodelingprep.com/image-stock/' + encodeURIComponent(c) + '.png';
    }
    return '/api/stocks/logo?code=' + encodeURIComponent(code) + (mkt === 'hk' ? '&market=hk' : '');
  }
  function probeLogo() {
    return fetch('/api/stocks/logo?code=AAPL', { headers: { Accept: 'image/*' }, cache: 'force-cache' })
      .then(function (r) {
        var ct = r.headers.get('content-type') || '';
        LOGO_MODE = (r.ok && ct.indexOf('image/') === 0) ? 'proxy' : 'direct';
      })
      .catch(function () { LOGO_MODE = 'direct'; })
      .then(function () {
        while (LOGO_PENDING.length) { var im = LOGO_PENDING.shift(); im.dataset.done = ''; ensureLogo(im); }
      });
  }
  function logoKey(code, mkt) { return String(code || '') + '|' + (mkt || 'us'); }

  function ensureLogo(img) {
    if (!img || img.dataset.done === '1') return;
    if (LOGO_FAILED[img.dataset.code]) { img.dataset.done = '1'; img.classList.add('bad'); return; }
    img.dataset.done = '1';
    var known = LOGO_SRC[logoKey(img.dataset.code, img.dataset.mkt)];
    if (known) { img.dataset.step = '2'; img.src = known; return; }
    if (!LOGO_MODE) { LOGO_PENDING.push(img); return; }
    img.dataset.step = '1';
    img.src = logoUrl(img.dataset.code, img.dataset.mkt, LOGO_MODE);
  }

  /* متوسط سطوع الشعار: شعار أبيض على مربّع أبيض = غير مرئي، فنقلب المربّع غامقاً. */
  function toneTile(img) {
    var av = img.parentNode;
    if (!av || av.classList.contains('dk')) return;
    try {
      var cv = document.createElement('canvas'); cv.width = cv.height = 16;
      var g = cv.getContext('2d'); g.drawImage(img, 0, 0, 16, 16);
      var d = g.getImageData(0, 0, 16, 16).data, sum = 0, n = 0;
      for (var i = 0; i < d.length; i += 4) {
        if (d[i + 3] > 128) { sum += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]; n++; }
      }
      if (n && sum / n > 198) av.classList.add('dk');
    } catch (e) { /* صورة خارجية بلا CORS: نترك المربّع فاتحاً */ }
  }

  /* تحميل شعارات الصفحة: الظاهر أولاً، وبعده بقية الصفوف بهدوء (بلا ازدحام طلبات). */
  function primeLogos() {
    clearTimeout(LOGO_TIMER);
    LOGO_QUEUE = Array.prototype.slice.call(listEl.querySelectorAll('img.tfx-lg[data-code]'));
    LOGO_QUEUE.splice(0, 9).forEach(ensureLogo);
    (function step() {
      if (!LOGO_QUEUE.length) return;
      ensureLogo(LOGO_QUEUE.shift());
      LOGO_TIMER = setTimeout(step, 80);
    })();
  }
  /* تُربط على أي حاوية فيها شعارات: تُظهر الصورة عند وصولها، وتُخفيها عند
     فشلها (فيظهر الحرفان)، وتجرّب المصدر المباشر مرة واحدة قبل الاستسلام. */
  function bindLogoScope(scope) {
    scope.addEventListener('load', function (e) {
      var t = e.target;
      if (t && t.tagName === 'IMG' && t.className && t.className.indexOf('tfx-lg') >= 0) {
        toneTile(t);
        t.classList.add('on');
        t.dataset.step = '2';
        if (t.dataset.code) LOGO_SRC[logoKey(t.dataset.code, t.dataset.mkt)] = t.src;
      }
    }, true);
    scope.addEventListener('error', function (e) {
      var t = e.target;
      if (!t || t.tagName !== 'IMG' || !t.className || t.className.indexOf('tfx-lg') < 0) return;
      if (t.dataset.step === '1' && LOGO_MODE === 'proxy') {
        LOGO_STEP_FAILS++;
        t.dataset.step = '2';
        t.src = logoUrl(t.dataset.code, t.dataset.mkt, 'direct');
        return;
      }
      t.classList.add('bad');
      if (t.dataset.code) LOGO_FAILED[t.dataset.code] = 1;
    }, true);
  }

  function monogram(code) {
    var c = String(code || '?').replace(/[^A-Z0-9]/g, '');
    return c.slice(0, 2) || '?';
  }
  function api(path) {
    var headers = { Accept: 'application/json' }, t = token();
    if (t) headers.Authorization = 'Bearer ' + t;
    return fetch(path, { headers: headers, credentials: 'same-origin', cache: 'no-store' }).then(function (res) {
      if (res.status === 401) { var e1 = new Error('unauthorized'); e1.code = 401; state.guest = true; throw e1; }
      return res.json().catch(function () { return {}; }).then(function (body) {
        if (!res.ok || body.ok === false) {
          var e2 = new Error(body.error || ('http_' + res.status)); e2.code = res.status; throw e2;
        }
        return body;
      });
    });
  }


  /* ---------------------- رسالة الترحيب (أول فتح فقط) ----------------------
     · تظهر مرة واحدة لكل مستخدم/زائر عند أول فتح لقسم «التمويل التقليدي».
     · تُخصَّص بالاسم إن كان مسجّل الدخول، وتختلف صياغتها للزائر.
     · يمكن تغيير نصوصها من خارج الملف عبر window.APEX_TFX_WELCOME (قبل تحميل الملف).
     · زر «؟» في الأعلى يعيد عرضها في أي وقت بلا التأثير على «أول مرة». */
  var WKEY = 'tfx.welcome.v1', WHO = null, WEL = null;
  var WCUSTOM = (typeof window !== 'undefined' && window.APEX_TFX_WELCOME) || null;

  function wName(v) {
    var t = String(v == null ? '' : v).trim();
    if (!t) return '';
    if (t.indexOf('@') > 0) t = t.split('@')[0];
    t = t.split(/[\s_\-\.]+/)[0];
    t = t.replace(/[<>"'`]/g, '');
    return t.length > 18 ? t.slice(0, 18) : t;
  }
  function who() {
    if (WHO) return Promise.resolve(WHO);
    var t = token();
    if (!t) { WHO = { logged: false, uid: '', name: '' }; return Promise.resolve(WHO); }
    return fetch('/api/auth/me', {
      headers: { Accept: 'application/json', Authorization: 'Bearer ' + t },
      credentials: 'same-origin', cache: 'no-store'
    }).then(function (r) { return r.ok ? r.json() : null; }).then(function (b) {
      var u = (b && b.user) || {};
      WHO = { logged: true, uid: String(u.id || u.uid || ''), name: wName(u.name || u.username || '') };
      return WHO;
    }).catch(function () { WHO = { logged: true, uid: '', name: '' }; return WHO; });
  }
  function wkey(w) { return WKEY + ':' + (w.logged ? 'u' + (w.uid || '') : 'g'); }
  function wseen(w) { try { return !!localStorage.getItem(wkey(w)); } catch (e) { return false; } }
  function wmark(w) { try { localStorage.setItem(wkey(w), String(Date.now())); } catch (e) { } }

  var W_CSS = '' +
    '.tfx-wl{position:absolute;inset:0;z-index:60;display:flex;align-items:center;justify-content:center;' +
      'padding:18px;background:rgba(4,6,9,.62);-webkit-backdrop-filter:blur(3px);backdrop-filter:blur(3px);' +
      'opacity:0;visibility:hidden;transition:opacity .18s ease,visibility .18s ease}' +
    '.tfx-wl.on{opacity:1;visibility:visible}' +
    '.tfx-wl-c{position:relative;width:100%;max-width:404px;max-height:86vh;overflow-y:auto;' +
      'background:#11151b;border:1px solid #262c35;border-radius:18px;padding:20px 18px 16px;' +
      'box-shadow:0 24px 60px rgba(0,0,0,.55);direction:rtl;text-align:right;' +
      'transform:translateY(10px) scale(.985);transition:transform .22s cubic-bezier(.2,.9,.3,1)}' +
    '.tfx-wl.on .tfx-wl-c{transform:none}' +
    '.tfx-wl-x{position:absolute;top:10px;left:10px;width:32px;height:32px;border:0;border-radius:10px;' +
      'background:#1a1f27;color:#9aa4b2;font-size:15px;line-height:1;cursor:pointer}' +
    '.tfx-wl-x:hover{background:#232a34;color:#eaecef}' +
    '.tfx-wl-ic{width:44px;height:44px;border-radius:13px;display:flex;align-items:center;justify-content:center;' +
      'background:rgba(240,185,11,.12);border:1px solid rgba(240,185,11,.28);margin-bottom:12px}' +
    '.tfx-wl-ic svg{width:23px;height:23px;stroke:#f0b90b;fill:none;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round}' +
    '.tfx-wl-b{display:inline-block;font-size:10.5px;font-weight:800;letter-spacing:.2px;color:#f0b90b;' +
      'background:rgba(240,185,11,.1);border:1px solid rgba(240,185,11,.25);border-radius:999px;padding:3px 9px;margin-bottom:9px}' +
    '.tfx-wl-t{margin:0 0 7px;font-size:19px;font-weight:900;color:#eaecef;line-height:1.4}' +
    '.tfx-wl-t em{font-style:normal;color:#f0b90b}' +
    '.tfx-wl-p{margin:0 0 14px;font-size:12.5px;line-height:1.85;color:#9aa4b2}' +
    '.tfx-wl-u{list-style:none;margin:0 0 16px;padding:0;display:grid;gap:8px}' +
    '.tfx-wl-u li{display:flex;gap:9px;align-items:flex-start;font-size:12px;line-height:1.7;color:#cfd5de}' +
    '.tfx-wl-u i{flex:0 0 auto;width:17px;height:17px;border-radius:999px;margin-top:3px;display:flex;' +
      'align-items:center;justify-content:center;background:rgba(14,203,129,.13);color:#0ecb81;font-size:9.5px;font-style:normal;font-weight:900;line-height:1}' +
    '.tfx-wl-a{display:grid;gap:8px;margin-bottom:10px}' +
    '.tfx-wl-b1{width:100%;border:0;border-radius:12px;padding:13px 12px;background:#f0b90b;color:#151a20;' +
      'font-size:14px;font-weight:900;font-family:inherit;cursor:pointer}' +
    '.tfx-wl-b1:hover{background:#f7c948}' +
    '.tfx-wl-b2{width:100%;border:1px solid #2b323c;border-radius:12px;padding:12px;background:transparent;' +
      'color:#cfd5de;font-size:12.5px;font-weight:700;font-family:inherit;cursor:pointer}' +
    '.tfx-wl-b2:hover{background:#171c23;border-color:#39414d}' +
    '.tfx-wl-f{font-size:10.5px;line-height:1.6;color:#6d7684;text-align:center}' +
    '.tfx-wl button:focus,.tfx-wl-c:focus{outline:none}' +
    '.tfx-wl button:focus-visible{outline:2px solid rgba(240,185,11,.8);outline-offset:2px}' +
    '.tfx-help{width:30px;height:30px;flex:0 0 auto;margin-inline-start:auto;border:1px solid #2b323c;' +
      'border-radius:50%;background:transparent;color:#9aa4b2;font-size:14px;font-weight:900;cursor:pointer;font-family:inherit}' +
    '.tfx-help:hover{color:#f0b90b;border-color:rgba(240,185,11,.45)}' +
    '@media (max-width:420px){.tfx-wl{padding:12px}.tfx-wl-c{padding:18px 14px 14px;border-radius:16px}' +
      '.tfx-wl-t{font-size:17.5px}}';


  /* -------- وميض السعر الاحترافي: يلمع أخضر/أحمر عند الحركة ثم يعود أبيض -------- */
  var FX_CSS = '' +
    /* السعر أبيض بالأساس. عند كل حركة: يضيء أخضر (صعود) أو أحمر (هبوط) لمدة ١٠ ثوانٍ
       مع توهّج خلفية وسهم ▲/▼، ثم يعود أبيض. الألوان من هوية المنصّة. */
    '.tfx{--px-up:#0ecb81;--px-dn:#f6465d;--px-flat:#eaecef;--px-up-tint:rgba(14,203,129,.32);' +
      '--px-dn-tint:rgba(246,70,93,.32);--px-flat-tint:rgba(240,185,11,.18);--px-flash:10s}' +
    /* الوضع الفاتح: السعر الداكن + وميض أخضر/أحمر أغمق حتى يُقرأ بوضوح على الأبيض */
    'html[data-theme=light] .tfx,html[data-theme=light] .tfx-sh{--px-flat:#0b1220;--px-up:#0a8a52;' +
      '--px-dn:#c62840;--px-up-tint:rgba(10,138,82,.16);--px-dn-tint:rgba(198,40,64,.16);' +
      '--px-flat-tint:rgba(11,18,32,.10)}' +
    '.tfx-row .tfx-px b[data-f="p"],.tfx-sh-p b[data-px]{color:var(--px-flat);border-radius:6px;padding:0 4px;' +
      'transition:background-color .25s ease,color .25s ease}' +
    '@keyframes tfxGlowUp{0%{color:var(--px-up);background-color:var(--px-up-tint)}' +
      '90%{color:var(--px-up);background-color:var(--px-up-tint)}100%{color:var(--px-flat);background-color:transparent}}' +
    '@keyframes tfxGlowDn{0%{color:var(--px-dn);background-color:var(--px-dn-tint)}' +
      '90%{color:var(--px-dn);background-color:var(--px-dn-tint)}100%{color:var(--px-flat);background-color:transparent}}' +
    '.tfx-row .tfx-px b[data-f="p"].fu,.tfx-sh-p b[data-px].fu{animation:tfxGlowUp var(--px-flash) cubic-bezier(.2,.7,.3,1) both}' +
    '.tfx-row .tfx-px b[data-f="p"].fd,.tfx-sh-p b[data-px].fd{animation:tfxGlowDn var(--px-flash) cubic-bezier(.2,.7,.3,1) both}' +
    '.tfx-row .tfx-px b[data-f="p"].fu::after,.tfx-sh-p b[data-px].fu::after{content:"▲";font-size:.62em;' +
      'margin-inline-start:3px;vertical-align:3px;font-weight:900}' +
    '.tfx-row .tfx-px b[data-f="p"].fd::after,.tfx-sh-p b[data-px].fd::after{content:"▼";font-size:.62em;' +
      'margin-inline-start:3px;vertical-align:1px;font-weight:900}' +
    '.tfx-row .tfx-px b[data-f="p"].fe,.tfx-sh-p b[data-px].fe{animation:tfxBgE 1.2s ease-out both}' +
    '@keyframes tfxBgE{0%{background-color:var(--px-flat-tint)}100%{background-color:transparent}}';

  /* ألوان الوميض قابلة للتخصيص من خارج الملف: window.APEX_TFX_COLORS = {up:'#0ecb81',down:'#f6465d',flat:'#eaecef'} */
  function applyColors() {
    var c = (typeof window !== 'undefined' && window.APEX_TFX_COLORS) || null;
    if (!c || !root) return;
    try {
      if (c.up) root.style.setProperty('--px-up', String(c.up));
      if (c.down) root.style.setProperty('--px-dn', String(c.down));
      if (c.flat) root.style.setProperty('--px-flat', String(c.flat));
      if (c.upTint) root.style.setProperty('--px-up-tint', String(c.upTint));
      if (c.downTint) root.style.setProperty('--px-dn-tint', String(c.downTint));
      if (c.flatTint) root.style.setProperty('--px-flat-tint', String(c.flatTint));
      /* دائمًا: ومضة ١٠ ثوانٍ عند الحركة ثم يرجع السعر للونه الطبيعي (لا تلوين دائم). */
      try { root.classList.remove('persist'); } catch (e) { }
      if (c.flashDur) root.style.setProperty('--px-flash', String(c.flashDur));
    } catch (e) { }
  }

  function injectFxCss() {
    if (document.getElementById('tfxFxCss')) return;
    var st = document.createElement('style');
    st.id = 'tfxFxCss';
    st.textContent = FX_CSS;
    (document.head || document.documentElement).appendChild(st);
  }

  function injectWelcomeCss() {
    if (document.getElementById('tfxWlCss')) return;
    var st = document.createElement('style');
    st.id = 'tfxWlCss';
    st.textContent = W_CSS;
    (document.head || document.documentElement).appendChild(st);
  }

  function welcomeData(w) {
    var c = WCUSTOM || {};
    var name = (c.name != null ? wName(c.name) : w.name);
    var hi = [
      ['✓', 'أسعار لحظية وشارت تفاعلي لكل سهم.'],
      ['✓', 'تنفيذ أوامر السوق والحد من رصيد USDT مباشرة.'],
      ['✓', 'متابعة الصفقات المفتوحة والأرصدة في مكان واحد.']
    ];
    if (Array.isArray(c.highlights)) hi = c.highlights.map(function (x) { return ['✓', String(x)]; });
    if (!w.logged) hi[1] = ['✓', 'سجّل الدخول للتنفيذ من محفظتك الموحّدة.'];
    return {
      badge: c.badge || 'الأسهم',
      title: c.title || (name ? ('أهلًا <em>' + esc(name) + '</em> 👋') : 'أهلًا بك 👋'),
      text: c.text || 'سوق الأسهم بين يديك — تابع الحركة، اقرأ الشارت، ونفّذ صفقتك من محفظتك الموحّدة في خطوة واحدة.',
      items: hi,
      cta: c.cta || (w.logged ? 'ابدأ الآن' : 'تسجيل الدخول'),
      cta2: c.cta2 || (w.logged ? 'محفظتي' : 'تصفّح الأسعار'),
      foot: c.foot || 'يمكنك إعادة عرض هذه الرسالة في أي وقت من زر «؟» بالأعلى.'
    };
  }

  function closeWelcome(mark) {
    if (!WEL) return;
    WEL.classList.remove('on');
    try { WEL.setAttribute('aria-hidden', 'true'); } catch (e) { }
    if (mark) wmark(WEL._who || { logged: false });
    document.removeEventListener('keydown', welKey, true);
  }
  function welKey(e) { if (e.key === 'Escape' || e.keyCode === 27) { e.preventDefault(); closeWelcome(true); } }

  function openWelcome(w, manual) {
    injectWelcomeCss();
    if (!WEL) {
      WEL = document.createElement('div');
      WEL.className = 'tfx-wl';
      WEL.setAttribute('role', 'dialog');
      WEL.setAttribute('aria-modal', 'true');
      WEL.setAttribute('aria-labelledby', 'tfxWlT');
      WEL.innerHTML = '<div class="tfx-wl-c" data-c tabindex="-1">' +
        '<button class="tfx-wl-x" type="button" data-x aria-label="إغلاق">✕</button>' +
        '<div class="tfx-wl-ic"><svg viewBox="0 0 24 24"><path d="M4 19V9m5 10V5m5 14v-7m5 7V8"/></svg></div>' +
        '<div data-body></div>' +
        '<div class="tfx-wl-a">' +
          '<button class="tfx-wl-b1" type="button" data-b1></button>' +
          '<button class="tfx-wl-b2" type="button" data-b2></button>' +
        '</div>' +
        '<div class="tfx-wl-f" data-foot></div>' +
      '</div>';
      root.appendChild(WEL);
      WEL.addEventListener('click', function (e) {
        if (e.target === WEL || e.target.closest('[data-x]')) { closeWelcome(true); }
      });
    }
    var d = welcomeData(w);
    WEL._who = w;
    WEL.querySelector('[data-body]').innerHTML =
      '<span class="tfx-wl-b">' + esc(d.badge) + '</span>' +
      '<h3 class="tfx-wl-t" id="tfxWlT">' + d.title + '</h3>' +
      '<p class="tfx-wl-p">' + esc(d.text) + '</p>' +
      '<ul class="tfx-wl-u">' + d.items.map(function (it) {
        return '<li><i>' + esc(it[0]) + '</i><span>' + esc(it[1]) + '</span></li>';
      }).join('') + '</ul>';
    WEL.querySelector('[data-foot]').textContent = d.foot;
    var b1 = WEL.querySelector('[data-b1]'), b2 = WEL.querySelector('[data-b2]');
    b1.textContent = d.cta; b2.textContent = d.cta2;
    b1.onclick = function () {
      closeWelcome(true);
      if (!w.logged) { try { location.href = (WCUSTOM && WCUSTOM.loginUrl) || 'login.html'; } catch (e) { } }
    };
    b2.onclick = function () {
      closeWelcome(true);
      if (w.logged) { try { location.href = (WCUSTOM && WCUSTOM.walletUrl) || 'wallet.html'; } catch (e) { } }
    };
    WEL.classList.add('on');
    WEL.setAttribute('aria-hidden', 'false');
    document.addEventListener('keydown', welKey, true);
    try { var card = WEL.querySelector('[data-c]'); (card || b1).focus({ preventScroll: true }); } catch (e) { }
    if (manual) { try { WEL.scrollTop = 0; } catch (e) { } }
  }

  function maybeWelcome() {
    if (!root || !mounted) return;
    if (state.sym) return;               /* فتح سهم محدد من رابط: لا نعترض الطريق */
    if (WEL && WEL.classList.contains('on')) return;
    who().then(function (w) {
      if (!mounted) return;
      if (wseen(w)) return;
      openWelcome(w, false);
    }).catch(function () { });
  }

  /* ------------------------------ البناء ------------------------------ */
  function build() {
    if (root) return;

    root = document.createElement('div');
    root.className = 'tfx';
    root.id = 'tfxRoot';
    root.setAttribute('dir', 'rtl');
    root.setAttribute('role', 'region');
    root.setAttribute('aria-label', 'التمويل التقليدي — الأسهم');
    root.innerHTML =
      '<div class="tfx-h">' +
        '<button class="tfx-back" type="button" aria-label="رجوع إلى الأسواق">' +
          '<svg viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg></button>' +
        '<div class="tfx-title"><b>الأسهم</b></div>' +
        '<button class="tfx-help" type="button" aria-label="ما هو التمويل التقليدي؟" title="ما هو التمويل التقليدي؟">؟</button>' +
      '</div>' +
      '<div class="tfx-nav" role="tablist">' +
        '<button type="button" role="tab" data-v="us" class="on">الأسهم الأمريكية</button>' +
        '<button type="button" role="tab" data-v="hk">أسهم هونغ كونغ</button>' +
        '<button type="button" role="tab" data-v="spot">التداول الفوري</button>' +
        '<button type="button" role="tab" data-v="fut">الآجلة</button>' +
      '</div>' +
      '<div class="tfx-srch">' +
        '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>' +
        '<input type="search" inputmode="search" autocomplete="off" placeholder="ابحث عن سهم…" aria-label="بحث في الأسهم">' +
        '<button class="tfx-clear" type="button" aria-label="مسح البحث">✕</button>' +
      '</div>' +
      '<div class="tfx-scroll" role="list"></div>';
    document.body.appendChild(root);

    sheetEl = document.createElement('div');
    sheetEl.className = 'tfx-sh';
    sheetEl.id = 'tfxSheet';
    sheetEl.setAttribute('dir', 'rtl');
    sheetEl.innerHTML =
      '<div class="bd" data-x="1"></div>' +
      '<div class="pane" role="dialog" aria-modal="true" aria-label="شارت السهم">' +
        '<div class="tfx-grab" aria-hidden="true"><i></i></div>' +
        '<div class="tfx-sh-h">' +
          '<span class="tfx-av tfx-av-sh"><span class="tfx-mono" data-mono>—</span>' +
            '<img class="tfx-lg" alt="" decoding="async" referrerpolicy="no-referrer" data-sh-logo></span>' +
          '<div class="tfx-sh-t"><b><span data-code>—</span><em data-mkt>US</em></b><span data-name>—</span></div>' +
          '<button class="tfx-x" type="button" data-x="1" aria-label="إغلاق">' +
            '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button>' +
        '</div>' +
        '<div class="tfx-sh-p"><b data-px>—</b><span data-chg class="eq">—</span></div>' +
        '<div class="tfx-tools" data-tools></div>' +
        '<div class="tfx-cv"><canvas aria-label="رسم الشموع"></canvas>' +
          '<div class="ld" hidden>جارٍ تحميل الشموع…</div></div>' +
        '<dl class="tfx-stats"></dl>' +
        '<div class="tfx-hint" data-hint></div>' +
        '<div class="tfx-note">الأسعار تقديرية للعرض · لا تُنفَّذ أي أوامر من هذه الصفحة</div>' +
      '</div>';
    document.body.appendChild(sheetEl);

    listEl = root.querySelector('.tfx-scroll');
    countEl = root.querySelector('.tfx-cnt');
    liveEl = root.querySelector('.tfx-live');
    navEl = root.querySelector('.tfx-nav');
    srchEl = root.querySelector('.tfx-srch');
    srchInput = srchEl.querySelector('input');
    canvas = sheetEl.querySelector('canvas');
    ctx = canvas.getContext('2d');
    cvBox = sheetEl.querySelector('.tfx-cv');
    hintEl = sheetEl.querySelector('[data-hint]');
    ldEl = sheetEl.querySelector('.ld');
    statsEl = sheetEl.querySelector('.tfx-stats');
    shCode = sheetEl.querySelector('[data-code]');
    shName = sheetEl.querySelector('[data-name]');
    shPx = sheetEl.querySelector('[data-px]');
    shChg = sheetEl.querySelector('[data-chg]');
    var mktEl = sheetEl.querySelector('[data-mkt]');
    shAv = { mkt: mktEl };

    /* شريط أدوات الشارت */
    var tools = sheetEl.querySelector('[data-tools]');
    tools.innerHTML = INTERVALS.map(function (p) {
      return '<button type="button" data-i="' + p[0] + '"' + (p[0] === state.interval ? ' class="on"' : '') + '>' + p[1] + '</button>';
    }).join('') +
      '<span class="sp"></span>' +
      '<button type="button" data-ind="ma" class="on">MA</button>' +
      '<button type="button" data-ind="vol" class="on">VOL</button>';

    bindLogoScope(listEl);
    bindLogoScope(sheetEl);
    injectWelcomeCss();
    injectFxCss();
    applyColors();
    try { window.ApexTfxColorsRefresh = applyColors; } catch (e) { }
    bindEvents();
  }

  /* ------------------------------ الأحداث ------------------------------ */
  function bindEvents() {
    root.querySelector('.tfx-back').addEventListener('click', function () { hide(false); });
    var helpBtn = root.querySelector('.tfx-help');
    if (helpBtn) helpBtn.addEventListener('click', function () { who().then(function (w) { openWelcome(w, true); }); });
    navEl.addEventListener('click', function (e) {
      var b = e.target.closest('button[data-v]'); if (!b || b.disabled) return;
      var v = b.dataset.v;

      /* التداول الفوري: يرجّعك على تبويب العملات الرقمية بنفس الصفحة (بلا تنقّل) */
      if (v === 'spot') { lastCat = 'crypto'; hide(false); return; }
      /* الآجلة: صفحة العقود الحقيقية عندك */
      if (v === 'fut') {
        root.classList.remove('on');
        try { location.href = 'futures.html'; } catch (err) { }
        return;
      }

      if (state.market === v && state.items.length) return;
      state.market = v;
      Array.prototype.forEach.call(navEl.querySelectorAll('button'), function (x) {
        x.classList.toggle('on', x === b); x.setAttribute('aria-selected', x === b ? 'true' : 'false');
      });
      loadList(true);
    });

    var qTimer = null;
    srchInput.addEventListener('input', function () {
      srchEl.classList.toggle('has', !!srchInput.value);
      clearTimeout(qTimer);
      var v = srchInput.value.trim();
      qTimer = setTimeout(function () { state.query = v; loadList(true); }, 260);
    });
    srchEl.querySelector('.tfx-clear').addEventListener('click', function () {
      srchInput.value = ''; srchEl.classList.remove('has'); state.query = ''; loadList(true); srchInput.focus();
    });

    listEl.addEventListener('click', function (e) {
      var row = e.target.closest('.tfx-row[data-sym]');
      if (row) openSymbol(row.dataset.sym);
    });
    listEl.addEventListener('click', function (e) {
      if (e.target.closest('[data-act]')) loadList(true);
    });
    listEl.addEventListener('scroll', function () {
      if (state.done || state.loading || !state.items.length) return;
      if (listEl.scrollTop + listEl.clientHeight >= listEl.scrollHeight - 320) loadList(false);
    }, { passive: true });
    listEl.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      var row = e.target.closest('.tfx-row[data-sym]');
      if (row) { e.preventDefault(); openSymbol(row.dataset.sym); }
    });

    /* الورقة */
    sheetEl.addEventListener('click', function (e) {
      if (e.target.closest('[data-x]')) closeSheet();
    });
    sheetEl.querySelector('[data-tools]').addEventListener('click', function (e) {
      var it = e.target.closest('button[data-i]');
      if (it) {
        state.interval = it.dataset.i;
        Array.prototype.forEach.call(sheetEl.querySelectorAll('[data-i]'), function (b) { b.classList.toggle('on', b === it); });
        state.bars = []; state.more = true; state.view = { start: 0, end: 0 };
        loadBars(null);
        return;
      }
      var ind = e.target.closest('button[data-ind]');
      if (ind) {
        var k = ind.dataset.ind;
        state.ind[k] = !state.ind[k];
        ind.classList.toggle('on', state.ind[k]);
        draw(); paintStats();
      }
    });

    /* سحب الورقة للأسفل للإغلاق */
    var grab = sheetEl.querySelector('.tfx-grab'), gy = null;
    grab.addEventListener('pointerdown', function (e) { gy = e.clientY; grab.setPointerCapture(e.pointerId); });
    grab.addEventListener('pointermove', function (e) {
      if (gy == null) return;
      var dy = Math.max(0, e.clientY - gy);
      sheetEl.querySelector('.pane').style.transform = 'translateY(' + Math.min(dy, 170) + 'px)';
    });
    grab.addEventListener('pointerup', function (e) {
      var dy = gy == null ? 0 : Math.max(0, e.clientY - gy);
      gy = null;
      var pane = sheetEl.querySelector('.pane');
      pane.style.transform = '';
      if (dy > 74) closeSheet();
    });
    grab.addEventListener('pointercancel', function () {
      gy = null; sheetEl.querySelector('.pane').style.transform = '';
    });

    bindChart();

    window.addEventListener('popstate', function () {
      /* صفحة تداول السهم مفتوحة فوق القائمة: الرجوع يغلقها وحدها */
      if (window.ApexStockAsset && typeof window.ApexStockAsset.isOpen === 'function' && window.ApexStockAsset.isOpen()) return;
      if (sheetEl.classList.contains('on')) {
        closeSheet();
        if (pushed) { try { history.pushState({ tfx: 1 }, ''); } catch (e) { } }
        return;
      }
      if (mounted) hide(true);
    });

    window.addEventListener('resize', function () { if (sheetEl.classList.contains('on')) draw(); });
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) stopTimer(); else if (mounted) startTimer();
    });

    /* نعرف آخر تبويب غير التمويل التقليدي لنرجع له عند الإغلاق */
    var cats = document.getElementById('cats');
    if (cats) cats.addEventListener('click', function (e) {
      var b = e.target.closest('.cat');
      if (b && b.dataset.c && b.dataset.c !== 'tradfi') lastCat = b.dataset.c;
    }, true);
  }

  /* ------------------------------ القائمة ------------------------------ */
  function setLive(stateName, text) {
    if (!liveEl) return;
    liveEl.dataset.s = stateName;
    liveEl.lastElementChild.textContent = text;
  }

  function renderCounts() {
    var c = state.counts || {};
    var all = c.all || (c.us || 0) + (c.hk || 0);
    if (!countEl) return;
  }

  function skeleton() {
    var html = '';
    for (var i = 0; i < 8; i++) html += '<div class="tfx-sk"><i class="b"></i><div><i style="width:56%"></i><i style="width:78%;margin-top:7px"></i></div><i></i></div>';
    listEl.innerHTML = html;
  }

  function stateBox(icon, title, text, action) {
    listEl.innerHTML = '<div class="tfx-st"><div class="g">' + icon + '</div><b>' + esc(title) + '</b><p>' + esc(text) + '</p>' +
      (action ? '<button type="button" data-act="' + action + '">إعادة المحاولة</button>' : '') + '</div>';
  }

  function rowHtml(it) {
    var q = state.quotes[it.symbol];
    var cls = q ? dirOf(q.changePct) : 'eq';
    return '<div class="tfx-row" role="button" tabindex="0" data-sym="' + esc(it.symbol) + '">' +
      '<span class="tfx-av ' + (it.market === 'hk' ? 'hk' : '') + '">' +
        '<span class="tfx-mono">' + esc(monogram(it.code)) + '</span>' +
        '<img ' + (LOGO_SRC[logoKey(it.code, it.market)] ? 'class="tfx-lg on" data-done="1" data-step="2" src="' + esc(LOGO_SRC[logoKey(it.code, it.market)]) + '"' : 'class="tfx-lg"') +
          ' alt="" decoding="async" referrerpolicy="no-referrer"' +
          ' data-code="' + esc(it.code) + '" data-mkt="' + (it.market === 'hk' ? 'hk' : 'us') + '">' +
      '</span>' +
      '<span class="tfx-main">' +
        '<span class="tfx-l1"><b>' + esc(it.code) + '<em>' + (it.market === 'hk' ? 'HK' : 'US') + '</em></b>' +
          '<span class="tfx-px"><b data-f="p" class="eq">' + (q ? px(q.price) : '—') + '</b>' +
            '<span data-f="c" class="' + cls + '">' + (q ? pct(q.changePct) : '—') + '</span></span></span>' +
        '<span class="tfx-nm">' + esc(it.name) + '</span>' +
      '</span>' +
    '</div>';
  }
  function rangePos(q) {
    if (!q || !(q.high > q.low)) return 50;
    var p = (q.price - q.low) / (q.high - q.low) * 100;
    return Math.max(2, Math.min(98, p));
  }

  function renderRows() {
    if (!state.items.length) {
      stateBox(state.query ? '🔍' : '🏦', state.query ? 'لا نتائج' : 'لا توجد أسهم',
        state.query ? 'جرّب رمزاً آخر مثل NVDA أو اسم الشركة.' : 'تعذّر جلب قائمة الأسهم حالياً.', state.query ? '' : 'retry');
      return;
    }
    listEl.innerHTML = state.items.map(rowHtml).join('') + '<div class="tfx-more">' + (state.done ? 'عرضت كل الأسهم المتاحة' : 'جارٍ تحميل المزيد…') + '</div>';
    state.sig = state.items.map(function (x) { return x.symbol; }).join(',');
    observeRows();
    renderCounts();
  }

  function loadList(reset) {
    if (state.loading) return;
    if (reset) {
      state.offset = 0; state.items = []; state.done = false; state.quotes = {}; state.prev = {}; state.dir = {}; state.error = '';
      state.sig = '';
      skeleton();
    }
    if (state.done && !reset) return;
    state.loading = true;
    setLive('loading', 'جارٍ التحديث');

    var qs = '?market=' + encodeURIComponent(state.market) + '&offset=' + state.offset + '&limit=' + PAGE +
      (state.query ? '&q=' + encodeURIComponent(state.query) : '');

    api('/api/stocks/catalog' + qs).then(function (body) {
      var items = body.items || [];
      state.counts = body.counts || state.counts;
      state.items = state.items.concat(items);
      state.offset = state.items.length;
      state.done = items.length < PAGE;
      renderRows();
      setLive('live', 'مباشر');
      scheduleQuotes();
    }).catch(function (err) {
      state.loading = false;
      if (err.code === 401 && !state.guestListed) { fallbackList(); return; }
      setLive('error', 'تعذّر التحديث');
      if (!state.items.length) stateBox('⚠️', 'تعذّر تحميل الأسهم', 'تحقّق من الاتصال ثم أعد المحاولة.', 'retry');
      else listEl.insertAdjacentHTML('beforeend', '<div class="tfx-more">تعذّر تحميل المزيد — اضغط تحديث</div>');
    }).finally(function () { state.loading = false; });
  }

  /* وضع احتياطي: إن كانت مسارات الأسهم تتطلب تسجيل دخول بينما الزائر لم يسجّل بعد،
     نعرض قائمة الأسهم الأمريكية من بثّ الأسواق العام (/api/markets) بدل شاشة فارغة. */
  function fallbackList() {
    state.guestListed = true;
    api('/api/markets').then(function (rows) {
      if (!Array.isArray(rows)) throw new Error('bad_payload');
      var seen = {}, items = [];
      rows.forEach(function (r) {
        var s = String(r.s || '');
        if (!/^[A-Z0-9]{2,10}BUSDT$/.test(s)) return;          // رموز الأسهم المرمّزة (bStocks)
        var code = s.slice(0, -4).replace(/B$/, '');
        if (!/^[A-Z.]{1,8}$/.test(code) || seen[code]) return;
        seen[code] = 1;
        var price = Number(r.c), chg = Number(r.P);
        items.push({ symbol: s, code: code, name: NAMES[code] || code, market: 'us' });
        if (isFinite(price)) state.quotes[s] = { price: price, changePct: isFinite(chg) ? chg : 0, high: 0, low: 0, quoteVolume: Number(r.q) || 0 };
      });
      Object.keys(NAMES).forEach(function (code) {
        var s = code + 'USDT';
        var hit = rows.filter(function (r) { return r.s === s; })[0];
        if (!hit || seen[code]) return;
        seen[code] = 1;
        items.push({ symbol: s, code: code, name: NAMES[code], market: 'us' });
        state.quotes[s] = { price: Number(hit.c), changePct: Number(hit.P) || 0, high: 0, low: 0, quoteVolume: Number(hit.q) || 0 };
        state.guestMap = state.guestMap || {}; state.guestMap[s] = code + 'USDT';
      });
      state.items = items;
      state.done = true;
      state.counts = { all: items.length, us: items.length, hk: 0 };
      var hkBtn = navEl.querySelector('button[data-v="hk"]');
      if (hkBtn) { hkBtn.disabled = true; hkBtn.title = 'يتاح بعد تسجيل الدخول'; }
      renderRows();
      setLive('live', 'عرض عام');
      listEl.insertAdjacentHTML('afterbegin',
        '<div class="tfx-st" style="padding:14px 18px"><p style="margin:0;font-size:11px;line-height:1.7">' +
        'أنت تعرض قائمة مبسّطة. <a href="login.html" style="color:#f0b429;font-weight:800;text-decoration:none">سجّل الدخول</a> ' +
        'لتظهر كل الأسهم (١٢٨ سهماً أمريكياً وهونغ كونغ) مع الشارت الكامل.</p></div>');
    }).catch(function () {
      setLive('error', 'غير متاح');
      stateBox('🔒', 'الأسهم تتطلب تسجيل الدخول', 'سجّل الدخول لعرض قائمة الأسهم والشارت.', 'retry');
    });
  }

  /* طلب واحد لكل الصفوف الظاهرة، مؤجّل 140ms حتى لا يتكرر مع كل حدث تمرير. */
  function scheduleQuotes() {
    if (qTick) return;
    qTick = setTimeout(function () {
      qTick = null;
      var syms = Object.keys(state.visible || {});
      if (state.sym) syms.push(state.sym);
      if (syms.length) loadQuotes(syms);
    }, 140);
  }

  function loadQuotes(symbols) {
    var list = Array.from(new Set(symbols.filter(Boolean))).slice(0, QUOTE_MAX);
    if (!list.length) return Promise.resolve();
    if (state.guestListed) return Promise.resolve();
    return api('/api/stocks/quotes?symbols=' + encodeURIComponent(list.join(','))).then(function (body) {
      var q = body.quotes || {};
      Object.keys(q).forEach(function (k) { state.quotes[k] = q[k]; });
      paint(list);
    }).catch(function () { });
  }

  /* وميض السعر: صعود = أخضر، هبوط = أحمر، ثبات بعد حركة = أبيض.
     دالة وحدة تُستعمل بالقائمة وبترويسة الشارت. */
  function flashPrice(el, move) {
    if (!el) return;
    if (el._fxT) { clearTimeout(el._fxT); el._fxT = null; }
    el.classList.remove('fu', 'fd', 'fe');
    void el.offsetWidth;
    el.classList.add(move > 0 ? 'fu' : move < 0 ? 'fd' : 'fe');
    /* إزالة الصنف بعد انتهاء الوميض حتى لا يبقى السهم △/▽ ظاهرًا */
    el._fxT = setTimeout(function () {
      el.classList.remove('fu', 'fd', 'fe'); el._fxT = null;
    }, 10300);
  }

  function paint(symbols) {
    applyColors();
    symbols.forEach(function (sym) {
      var q = state.quotes[sym]; if (!q) return;
      var row = listEl.querySelector('.tfx-row[data-sym="' + sym + '"]'); if (!row) return;
      var pEl = row.querySelector('[data-f="p"]'), cEl = row.querySelector('[data-f="c"]');
      var prev = state.prev[sym];
      if (pEl) {
        var txt = px(q.price);
        var move = prev == null ? 0 : (q.price > prev ? 1 : q.price < prev ? -1 : 0);
        if (pEl.textContent !== txt) pEl.textContent = txt;
        /* لا نلوّن السعر حسب اتجاه اليوم؛ اللون يتغيّر فقط لحظة الحركة (fu/fd) ثم يرجع طبيعي. */
        pEl.classList.remove('up', 'dn');
        pEl.classList.add('eq');
        pEl.classList.toggle('st', !!q.stale);
        if (move) flashPrice(pEl, move);
        state.dir[sym] = move;
      }
      if (cEl) {
        cEl.textContent = pct(q.changePct);
        cEl.className = dirOf(q.changePct);
      }
      state.prev[sym] = q.price;
      if (state.sym === sym) paintSheetHeader(q);
    });
  }

  function observeRows() {
    state.visible = {};
    if (!('IntersectionObserver' in window)) {
      state.items.forEach(function (x) { state.visible[x.symbol] = 1; });
      return;
    }
    if (io) io.disconnect();
    io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        var sym = en.target.dataset.sym;
        if (en.isIntersecting) {
          state.visible[sym] = 1;
          ensureLogo(en.target.querySelector('img.tfx-lg'));
          scheduleQuotes();
        } else delete state.visible[sym];
      });
    }, { root: listEl, rootMargin: '120px' });
    Array.prototype.forEach.call(listEl.querySelectorAll('.tfx-row[data-sym]'), function (el) { io.observe(el); });
  }

  function startTimer() {
    stopTimer();
    timer = setInterval(function () {
      if (document.hidden || !mounted) return;
      var syms = Object.keys(state.visible);
      if (state.sym) syms.push(state.sym);
      if (syms.length) loadQuotes(syms);
    }, REFRESH_MS);
  }
  function stopTimer() { if (timer) { clearInterval(timer); timer = null; } }

  /* ------------------------------ الورقة / الشارت ------------------------------ */
  function openSymbol(sym) {
    var item = state.items.filter(function (x) { return x.symbol === sym; })[0];
    if (!item) return;
    /* صفحة السهم الكاملة (تفاصيل + محفظة + شموع) عند توفرها؛ الورقة القديمة احتياط. */
    if (window.ApexStockAsset && typeof window.ApexStockAsset.open === 'function') {
      state.sym = item.symbol; state.code = item.code;
      window.ApexStockAsset.open(item, { quote: state.quotes[sym] });
      return;
    }
    state.sym = item.symbol; state.code = item.code; state.name = item.name; state.mkt = item.market || 'us';
    shCode.textContent = item.code;
    shName.textContent = item.name + (item.hkCode ? ' · HK ' + item.hkCode : '');
    shAv.mkt.textContent = state.mkt === 'hk' ? 'HK' : 'US';
    var monoEl = sheetEl.querySelector('[data-mono]');
    if (monoEl) monoEl.textContent = monogram(item.code);
    var lg = sheetEl.querySelector('[data-sh-logo]');
    if (lg) {
      lg.classList.remove('on', 'bad');
      lg.dataset.code = item.code; lg.dataset.mkt = state.mkt;
      lg.dataset.step = ''; lg.dataset.done = '';
      lg.removeAttribute('src');
      ensureLogo(lg);
    }
    shPx.textContent = '—'; shChg.textContent = '—'; shChg.className = 'eq';
    statsEl.innerHTML = '';
    state.bars = []; state.more = true; state.view = { start: 0, end: 0 };
    sheetEl.classList.add('on');
    requestAnimationFrame(function () { draw(); });
    var q = state.quotes[sym]; if (q) paintSheetHeader(q);
    loadBars(null);
    loadQuotes([sym]);
  }

  function paintSheetHeader(q) {
    var prev = state.shPrev;
    var move = prev == null ? 0 : (q.price > prev ? 1 : q.price < prev ? -1 : 0);
    shPx.textContent = px(q.price);
    var base2 = dirOf(q.changePct);
    shPx.classList.remove('up', 'dn');
    shPx.classList.add('eq');
    if (prev != null && (move || state.shDir)) flashPrice(shPx, move);
    state.shDir = move; state.shPrev = q.price;
    shChg.textContent = pct(q.changePct);
    shChg.className = dirOf(q.changePct);
    paintStats();
  }

  function closeSheet() {
    sheetEl.classList.remove('on');
    state.sym = '';
  }

  function loadBars(before) {
    if (state.loadingBars || !state.sym) return;
    if (before == null && !state.more) return;
    if (state.guestListed) {
      hintEl.textContent = 'الشارت يتاح بعد تسجيل الدخول';
      statsEl.innerHTML = '';
      return;
    }
    state.loadingBars = true;
    ldEl.hidden = false;
    var url = '/api/stocks/klines?symbol=' + encodeURIComponent(state.sym) + '&interval=' + state.interval +
      '&limit=' + BAR_LIMIT + (before != null ? '&endTime=' + before : '');
    api(url).then(function (body) {
      var bars = body.bars || [];
      state.more = !!body.more;
      if (before == null) {
        state.bars = bars;
        state.view.start = Math.max(0, bars.length - 120);
        state.view.end = bars.length;
      } else if (bars.length) {
        var oldest = state.bars.length ? state.bars[0][0] : Infinity;
        var fresh = bars.filter(function (b) { return b[0] < oldest; });
        state.bars = fresh.concat(state.bars);
        if (state.bars.length > MAX_BARS) state.bars = state.bars.slice(state.bars.length - MAX_BARS);
        state.view.start += fresh.length;
        state.view.end += fresh.length;
      }
      hintEl.textContent = state.more ? 'اسحب يميناً لتحميل شموع أقدم' : 'بداية السجل المتاح';
      computeIndicators();
      draw();
      paintStats();
    }).catch(function (err) {
      hintEl.textContent = err.code === 401 ? 'الشارت يتاح بعد تسجيل الدخول' : 'تعذّر تحميل الشموع — أعد المحاولة';
    }).finally(function () { state.loadingBars = false; ldEl.hidden = true; });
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
  var series = {};
  function computeIndicators() {
    var closes = state.bars.map(function (b) { return b[4]; });
    series.ma7 = sma(closes, 7);
    series.ma25 = sma(closes, 25);
    series.ma99 = sma(closes, 99);
  }

  function draw() {
    if (!ctx) return;
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    var rect = canvas.getBoundingClientRect();
    if (rect.width < 20) return;
    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    var w = rect.width, h = rect.height;
    ctx.clearRect(0, 0, w, h);
    ctx.direction = 'ltr';
    var bars = state.bars;
    if (!bars.length) return;

    var padL = 6, padR = 58, padT = 8, padB = 16;
    var volH = state.ind.vol ? 40 : 0;
    var plotW = Math.max(20, w - padL - padR);
    var priceH = h - padT - padB - volH;

    var start = Math.max(0, Math.min(state.view.start, Math.max(0, bars.length - 5)));
    var end = Math.max(start + 5, Math.min(state.view.end, bars.length));
    var count = end - start;
    var cw = plotW / count;
    var bodyW = Math.max(1, Math.min(13, cw * 0.64));

    var max = -Infinity, min = Infinity;
    for (var i = start; i < end; i++) { if (bars[i][2] > max) max = bars[i][2]; if (bars[i][3] < min) min = bars[i][3]; }
    if (!isFinite(max) || !isFinite(min) || max === min) { max = (max || 1) * 1.01; min = (min || 1) * 0.99; }
    var pad = (max - min) * 0.08; max += pad; min -= pad;
    var Y = function (v) { return padT + (max - v) / (max - min) * priceH; };
    var X = function (idx) { return padL + (idx - start + 0.5) * cw; };

    ctx.font = '10px Segoe UI, Tahoma, sans-serif';
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    for (var g = 0; g <= 4; g++) {
      var pv = min + (max - min) * g / 4, gy = Y(pv);
      ctx.strokeStyle = 'rgba(60,72,88,.42)'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(padL, gy + .5); ctx.lineTo(w - padR, gy + .5); ctx.stroke();
      ctx.fillStyle = '#6f7c8c'; ctx.fillText(px(pv), w - padR + 5, gy);
    }

    for (var c = start; c < end; c++) {
      var b = bars[c], up = b[4] >= b[1], color = up ? '#0ecb81' : '#f6465d';
      var cx = X(c);
      ctx.strokeStyle = color; ctx.fillStyle = color; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(cx, Y(b[2])); ctx.lineTo(cx, Y(b[3])); ctx.stroke();
      var top = Y(Math.max(b[1], b[4])), bot = Y(Math.min(b[1], b[4]));
      var bh = Math.max(1, bot - top);
      if (bodyW <= 1.4) ctx.fillRect(cx - .5, top, 1, bh);
      else ctx.fillRect(cx - bodyW / 2, top, bodyW, bh);
    }

    function line(values, color, width) {
      ctx.strokeStyle = color; ctx.lineWidth = width || 1.1; ctx.beginPath();
      var begun = false;
      for (var i2 = start; i2 < end; i2++) {
        var v = values[i2];
        if (v == null) { begun = false; continue; }
        var px2 = X(i2), py2 = Y(v);
        if (!begun) { ctx.moveTo(px2, py2); begun = true; } else ctx.lineTo(px2, py2);
      }
      ctx.stroke();
    }
    if (state.ind.ma) { line(series.ma7, '#f0b429'); line(series.ma25, '#4b8bf4'); line(series.ma99, '#a78bfa'); }

    if (state.ind.vol) {
      var volTop = padT + priceH + 8, maxVol = 0;
      for (var vv = start; vv < end; vv++) maxVol = Math.max(maxVol, bars[vv][5]);
      maxVol = maxVol || 1;
      for (var v2 = start; v2 < end; v2++) {
        var b2 = bars[v2], hgt = (b2[5] / maxVol) * volH;
        ctx.fillStyle = b2[4] >= b2[1] ? 'rgba(14,203,129,.42)' : 'rgba(246,70,93,.42)';
        ctx.fillRect(X(v2) - Math.max(1, bodyW) / 2, volTop + volH - hgt, Math.max(1, bodyW), hgt);
      }
      ctx.fillStyle = '#6f7c8c'; ctx.textAlign = 'left'; ctx.fillText('VOL', padL + 1, volTop - 1);
    }

    var last = bars[bars.length - 1][4];
    if (last >= min && last <= max) {
      ctx.strokeStyle = 'rgba(240,180,41,.45)'; ctx.setLineDash([4, 4]);
      ctx.beginPath(); ctx.moveTo(padL, Y(last)); ctx.lineTo(w - padR, Y(last)); ctx.stroke(); ctx.setLineDash([]);
    }
  }

  function paintStats() {
    var bars = state.bars, q = state.quotes[state.sym];
    var cells = [];
    if (bars.length) {
      var last = bars[bars.length - 1];
      cells.push(['افتتاح', px(last[1])], ['أعلى', px(last[2])], ['أدنى', px(last[3])],
        ['إغلاق', px(last[4])], ['حجم', compact(last[5])], ['شموع', String(bars.length)]);
    } else if (q) {
      cells.push(['السعر', px(q.price)], ['التغير', pct(q.changePct)], ['حجم 24س', compact(q.quoteVolume)]);
    }
    statsEl.innerHTML = cells.map(function (c) {
      return '<div><dt>' + esc(c[0]) + '</dt><dd>' + esc(c[1]) + '</dd></div>';
    }).join('');
  }

  function bindChart() {
    function idxAt(clientX) {
      var rect = canvas.getBoundingClientRect();
      var plotW = Math.max(20, rect.width - 6 - 58);
      var count = Math.max(1, state.view.end - state.view.start);
      var cw = plotW / count;
      var i = Math.round((clientX - rect.left - 6) / cw - 0.5) + state.view.start;
      return Math.max(0, Math.min(state.bars.length - 1, i));
    }
    canvas.addEventListener('pointerdown', function (e) {
      if (!state.bars.length) return;
      state.drag = { x: e.clientX, start: state.view.start, end: state.view.end, cw: Math.max(1, (canvas.getBoundingClientRect().width - 64) / Math.max(1, state.view.end - state.view.start)) };
      try { canvas.setPointerCapture(e.pointerId); } catch (_) { }
    });
    canvas.addEventListener('pointermove', function (e) {
      if (!state.drag) return;
      var shift = Math.round(-(e.clientX - state.drag.x) / state.drag.cw);
      var span = state.drag.end - state.drag.start;
      var s = Math.max(0, Math.min(state.bars.length - span, state.drag.start + shift));
      state.view.start = s; state.view.end = s + span;
      if (s <= 3 && state.more && !state.loadingBars) loadBars(state.bars[0][0] - 1);
      draw();
    });
    function stop() { state.drag = null; }
    canvas.addEventListener('pointerup', stop);
    canvas.addEventListener('pointercancel', stop);
    canvas.addEventListener('wheel', function (e) {
      if (!state.bars.length) return;
      e.preventDefault();
      var count = state.view.end - state.view.start;
      var next = Math.max(30, Math.min(state.bars.length, Math.round(count * (e.deltaY > 0 ? 1.15 : 0.87))));
      var center = idxAt(e.clientX);
      var ratio = (center - state.view.start) / Math.max(1, count);
      var start = Math.max(0, Math.min(state.bars.length - next, Math.round(center - next * ratio)));
      state.view.start = start; state.view.end = start + next;
      if (start <= 3 && state.more && !state.loadingBars) loadBars(state.bars[0][0] - 1);
      draw();
    }, { passive: false });
  }

  /* ------------------------------ إظهار / إخفاء ------------------------------ */
  function lockBody(on) {
    if (on) {
      bodyOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
    } else {
      document.body.style.overflow = bodyOverflow || '';
    }
  }

  function show() {
    build();
    if (mounted) { if (!state.booted) { state.booted = true; loadList(true); } return; }
    mounted = true;
    if (!LOGO_MODE) probeLogo();
    root.classList.add('on');
    lockBody(true);
    if (!state.booted) { state.booted = true; loadList(true); }
    else {
      renderCounts();
      var syms = Object.keys(state.visible);
      if (syms.length) loadQuotes(syms);
    }
    startTimer();
    if (!pushed) { try { history.pushState({ tfx: 1 }, ''); pushed = true; } catch (e) { } }
    root.scrollTop = 0;
    setTimeout(function () { try { maybeWelcome(); } catch (e) { } }, 320);
  }

  function hide(fromPop) {
    if (!root || !mounted) return;
    mounted = false;
    /* أثناء تثبيت الفتح التلقائي: قد تُغلقنا إعادة رسم من صفحة الأسواق لحظيًا،
       فلا نُغلق رسالة الترحيب ولا نرجّع المتصفح ولا نبدّل التبويب. */
    var racing = !!(DEEP.on && !DEEP.user && (Date.now() - DEEP.at) < 8000);
    if (!racing && WEL && WEL.classList.contains('on')) closeWelcome(true);
    closeSheet();
    root.classList.remove('on');
    lockBody(false);
    stopTimer();
    if (racing) { pushed = false; return; }
    if (pushed) {
      pushed = false;
      if (!fromPop) { try { history.back(); } catch (e) { } }
    }
    var cats = document.getElementById('cats');
    if (cats) {
      var want = lastCat || 'crypto';
      var btn = cats.querySelector('.cat[data-c="' + want + '"]') || cats.querySelector('.cat[data-c="crypto"]');
      var active = cats.querySelector('.cat.active');
      if (btn && active !== btn) btn.click();
      else if (active && active.dataset.c === 'tradfi') {
        var alt = cats.querySelector('.cat[data-c="crypto"]');
        if (alt) alt.click();
      }
    }
  }

  /* ------------------------------ الواجهة العامة ------------------------------ */
  /* فتح سهم مباشرة من رابط مثل markets.html?symbol=NVDA (قادمًا من المحفظة). */
  /* -------- فتح «التمويل التقليدي» مباشرةً (من أيقونة الأسهم أو من رابط) --------
     صفحة markets.html تُشغّل عند الإقلاع تبويب «العملات» افتراضيًا، وقد يُعاد الرسم
     أكثر من مرة بعد وصول بيانات السوق. لذلك لا نكتفي بضغطة واحدة: نراقب التبويب
     لمدة قصيرة حتى يثبت على «التمويل التقليدي»، ونتوقّف فورًا إن اختار المستخدم
     تبويبًا آخر بنفسه. */
  function wantTradfi() {
    var tab = '';
    try {
      var sp = new URLSearchParams(location.search);
      tab = String(sp.get('tab') || sp.get('cat') || (location.hash || '').replace(/^#/, '')).toLowerCase();
    } catch (e) { }
    if (tab === 'tradfi' || tab === 'stocks' || tab === 'stock') return true;
    try {
      if (sessionStorage.getItem('tfx.open') === '1') { sessionStorage.removeItem('tfx.open'); return true; }
    } catch (e) { }
    return false;
  }

  function activateTradfi() {
    if (DEEP.on && !DEEP.user && (Date.now() - DEEP.at) < 8000) return;
    DEEP.on = true; DEEP.at = Date.now(); DEEP.tries = 0; DEEP.user = false;
    try {
      var cats = document.getElementById('cats');
      if (cats && !cats.getAttribute('data-tfx-watch')) {
        cats.setAttribute('data-tfx-watch', '1');
        cats.addEventListener('click', function (e) {
          /* نتجاهل ضغطاتنا البرمجية، وضغطة «العملات» الافتراضية عند إقلاع الصفحة
             (أول 600ms). أي اختيار بعدها — أو أي نقرة حقيقية — يُلغي الفتح التلقائي. */
          if (DEEP.self) return;
          var b = e.target.closest ? e.target.closest('.cat') : null;
          if (!b || b.dataset.c === 'tradfi') return;
          if (e.isTrusted === true || (DEEP.at && (Date.now() - DEEP.at) > 600)) DEEP.user = true;
        });
      }
    } catch (e) { }
    function tick() {
      if (DEEP.user) return;
      DEEP.tries++;
      var btn = document.querySelector('#cats .cat[data-c="tradfi"]');
      var active = document.querySelector('#cats .cat.active');
      var onT = !!(active && active.dataset.c === 'tradfi');
      if (btn && !onT) { DEEP.self = true; try { btn.click(); } catch (e) { } DEEP.self = false; }
      if (!mounted) { try { show(); } catch (e) { } }
      var done = !!(document.querySelector('#cats .cat.active[data-c="tradfi"]')) && mounted;
      var left = 8000 - (Date.now() - DEEP.at);
      if (left <= 0) { DEEP.on = false; return; }
      setTimeout(tick, done ? 480 : (DEEP.tries < 5 ? 170 : 550));
    }
    setTimeout(tick, 30);
  }

  (function autoOpenFromUrl() {
    try {
      var sp = new URLSearchParams(location.search);
      var raw = sp.get('symbol') || sp.get('code');
      if (raw) {
        var key = String(raw).toUpperCase().replace(/BUSDT$/, '').replace(/USDT$/, '');
        activateTradfi();
        setTimeout(function () { try { window.ApexTradFi.open(key); } catch (e) { } }, 260);
        return;
      }
      if (wantTradfi()) activateTradfi();
    } catch (e) { }
  })();

  window.ApexTradFi = {
    __v: VERSION,
    mount: function () { show(); },
    unmount: function () { if (mounted) hide(false); },
    isMounted: function () { return mounted; },
    open: function (sym) {
      show();
      var key = String(sym || '').toUpperCase();
      var hit = state.items.filter(function (x) { return x.code === key || x.symbol === key || x.code + 'USDT' === key; })[0];
      if (hit) { openSymbol(hit.symbol); return; }
      if (state.booted) {
        api('/api/stocks/catalog?market=all&q=' + encodeURIComponent(key)).then(function (body) {
          var it = (body.items || [])[0];
          if (it) { state.items.push(it); openSymbol(it.symbol); }
        }).catch(function () { });
      }
    }
  };
})();
