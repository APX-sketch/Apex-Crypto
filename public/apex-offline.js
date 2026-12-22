/* ============================================================
   apex-offline — طبقة «ما في إنترنت» بشكل احترافي (زي المنصّات الكبيرة)
   · بتحفظ آخر نسخة ناجحة من كل رد JSON (localStorage) وبتعرضها لو النت راح.
   · شريط علوي هادئ: «لا يوجد اتصال — عم نعرض آخر نسخة محفوظة» + «إعادة الاتصال تلقائياً».
   · بتشيل رسائل TypeError: Failed to fetch وبتستبدلها برسالة عربية أنيقة.
   · لما يرجع النت: بتخفي الشريط وبـتضغط زر «إعادة المحاولة» إذا موجود، أو بتطلق حدث apex:online.
   ملف واحد مستقل — بيشتغل على أي صفحة بتنضاف إلها سطر <script> واحد.
   ============================================================ */
(function () {
  'use strict';
  if (window.__apexOffline) return; window.__apexOffline = 1;

  var CK = 'apex_off_cache_v1', MAX = 50;
  var mem = null;
  function store() { if (mem) return mem; try { mem = JSON.parse(localStorage.getItem(CK) || '{}') || {}; } catch (e) { mem = {}; } return mem; }
  function save() {
    try {
      var m = store(), ks = Object.keys(m);
      if (ks.length > MAX) {
        ks.sort(function (a, b) { return (m[a].t || 0) - (m[b].t || 0); });
        for (var i = 0; i < ks.length - MAX; i++) delete m[ks[i]];
      }
      localStorage.setItem(CK, JSON.stringify(m));
    } catch (e) { }
  }
  function put(url, txt) { try { var m = store(); m[url] = { t: Date.now(), b: txt }; save(); } catch (e) { } }
  function get(url) { var m = store(); return m[url] && m[url].b != null ? m[url] : null; }

  /* ---------- الشريط ---------- */
  var bar = null, barTxt = null;
  function ensureBar() {
    if (bar) return bar;
    var css = document.createElement('style');
    css.textContent =
      '.axoff{position:fixed;top:0;right:0;left:0;z-index:99999;display:none;align-items:center;justify-content:center;gap:8px;' +
      'padding:calc(6px + env(safe-area-inset-top)) 12px 6px;background:#3a2c07;color:#f6d67a;font:700 12px/1.5 Tahoma,system-ui;' +
      'text-align:center;border-bottom:1px solid rgba(224,166,21,.35);transform:translateY(-100%);transition:transform .2s}' +
      '.axoff.on{display:flex;transform:none}' +
      '.axoff i{width:7px;height:7px;border-radius:50%;background:#f0b429;animation:axoffP 1.2s infinite}' +
      '@keyframes axoffP{0%,100%{opacity:1}50%{opacity:.25}}' +
      'html[data-theme=light] .axoff{background:#fff8e6;color:#7a5600;border-bottom-color:rgba(224,166,21,.4)}' +
      '.axoff-cached{outline:0}';
    (document.head || document.documentElement).appendChild(css);
    bar = document.createElement('div');
    bar.className = 'axoff';
    bar.setAttribute('role', 'status');
    barTxt = document.createElement('span');
    bar.appendChild(document.createElement('i')); bar.appendChild(barTxt);
    (document.body || document.documentElement).appendChild(bar);
    return bar;
  }
  function showBar(txt) {
    ensureBar(); barTxt.textContent = txt; bar.classList.add('on');
    try { document.documentElement.style.setProperty('--axoff-pad', (bar.offsetHeight || 30) + 'px'); } catch (e) { }
  }
  function hideBar() { if (bar) bar.classList.remove('on'); }

  /* ---------- حالة الاتصال ---------- */
  var wasOff = false, pendingCacheNote = false;
  function setOffline() {
    if (wasOff) return;
    wasOff = true;
    showBar(pendingCacheNote ? 'لا يوجد اتصال — عم نعرض آخر نسخة محفوظة · إعادة المحاولة تلقائياً' : 'لا يوجد اتصال بالإنترنت — عم نعيد المحاولة تلقائياً');
  }
  function setOnline() {
    if (!wasOff) return;
    wasOff = false; pendingCacheNote = false;
    hideBar();
    try { window.dispatchEvent(new CustomEvent('apex:online')); } catch (e) { }
    retrySoon(true);
  }

  /* ---------- تغليف fetch ---------- */
  var origFetch = window.fetch ? window.fetch.bind(window) : null;
  if (origFetch) {
    window.fetch = function (input, init) {
      var url = '', method = 'GET';
      try {
        url = typeof input === 'string' ? input : (input && input.url) || '';
        method = String((init && init.method) || (input && input.method) || 'GET').toUpperCase();
      } catch (e) { }
      return origFetch(input, init).then(function (res) {
        try {
          if (method === 'GET' && res && res.ok) {
            var ct = (res.headers && res.headers.get && res.headers.get('content-type')) || '';
            if (ct.indexOf('json') >= 0) res.clone().text().then(function (t) { put(url, t); }, function () { });
          }
        } catch (e) { }
        setOnline();
        return res;
      }, function (err) {
        try {
          if (method === 'GET' && url) {
            var c = get(url);
            if (c) {
              pendingCacheNote = true; setOffline();
              var body = c.b;
              if (String(body).charAt(0) === '{' ) {
                try { var o = JSON.parse(body); if (o && typeof o === 'object') o.__apexCached = true; body = JSON.stringify(o); } catch (e) { }
              }
              return new Response(body, { status: 200, statusText: 'OK', headers: { 'content-type': 'application/json; charset=utf-8', 'x-apex-offline': '1' } });
            }
          }
        } catch (e) { }
        pendingCacheNote = false; setOffline();
        throw err;
      });
    };
  }

  /* ---------- رسائل الخطأ الخام → رسالة عربية ---------- */
  var BAD = /Failed to fetch|NetworkError|Load failed|ERR_INTERNET_DISCONNECTED|ERR_NETWORK|fetch failed/i;
  function polish(root) {
    try {
      var w = document.createTreeWalker(root || document.body, NodeFilter.SHOW_TEXT, null), n, any = false;
      while ((n = w.nextNode())) {
        if (n.nodeValue && BAD.test(n.nodeValue)) { n.nodeValue = 'ما في اتصال بالإنترنت. عم نعيد المحاولة تلقائياً…'; any = true; }
      }
      return any;
    } catch (e) { return false; }
  }
  function retrySoon(soft) {
    /* إذا في زر إعادة محاولة ظاهر، نضغطه لما يرجع النت / كل كم ثانية */
    try {
      var cands = document.querySelectorAll('button,a,[role=button]');
      for (var i = 0; i < cands.length; i++) {
        var t = (cands[i].textContent || '').trim();
        if (/إعادة المحاولة|أعد المحاولة|إعادة الاتصال|retry/i.test(t) && cands[i].offsetParent !== null) {
          if (soft) { cands[i].click(); return true; }
        }
      }
    } catch (e) { }
    return false;
  }
  /* أوفلاين: نحاول كل ٥ ثواني (خفيف) ونحدّث الرسالة */
  setInterval(function () {
    if (navigator.onLine === false) { pendingCacheNote = false; setOffline(); return; }
    if (wasOff) { retrySoon(true); }
  }, 5000);
  window.addEventListener('online', function () { setOnline(); });
  window.addEventListener('offline', function () { pendingCacheNote = false; setOffline(); });
  if (navigator.onLine === false) setTimeout(function () { setOffline(); }, 400);

  /* مراقبة النصوص الخام اللي بتطلع من أكواد الصفحة */
  try {
    var mo = new MutationObserver(function (muts) { for (var i = 0; i < muts.length; i++) polish(muts[i].target); });
    var start = function () { try { mo.observe(document.body, { childList: true, subtree: true, characterData: true }); polish(document.body); } catch (e) { } };
    if (document.body) start(); else document.addEventListener('DOMContentLoaded', start);
  } catch (e) { }
})();
