/* ============================================================
   futures-fix-4 — تحسينات صفحة العقود + شارت الاحترافي
   ١) مساحة أمان أسفل الصفحة على قد الشريط السفلي الفعلي.
   ٢) شكل شريط السحب (الرافعة / نسبة الإغلاق).
   ٣) خطوط الدخول على الشارت: أخضر للشراء (Long)، أحمر للبيع (Short)،
      مع خطوط متقطّعة لحد الربح/حد الخسارة — زي منصّات التداول الكبيرة.
   ملف مستقل: بينضاف بسطر <script> واحد بعد futures-fix-3.js.
   ============================================================ */
(function () {
  'use strict';
  if (window.__fx4) return; window.__fx4 = 1;

  /* ---------- ١+٢) أنماط ---------- */
  var ST = document.createElement('style');
  ST.id = 'fx4Style';
  ST.textContent = [
    'body{padding-bottom:calc(var(--bnav-safe, 104px) + env(safe-area-inset-bottom)) !important}',
    '.levrange{-webkit-appearance:none;appearance:none;direction:ltr;width:100%;height:24px;background:transparent;margin:6px 0 8px;--levtrack:rgba(255,255,255,.15)}',
    '.levrange::-webkit-slider-runnable-track{height:6px;border-radius:99px;background:linear-gradient(90deg,var(--gold2,#e0a615) 0 var(--p,10%),var(--levtrack) var(--p,10%) 100%)}',
    '.levrange::-webkit-slider-thumb{-webkit-appearance:none;width:20px;height:20px;margin-top:-7px;border-radius:50%;background:#fff;border:3px solid var(--gold2,#e0a615);box-shadow:0 2px 8px rgba(0,0,0,.4)}',
    '.levrange::-moz-range-track{height:6px;border-radius:99px;background:var(--levtrack)}',
    '.levrange::-moz-range-progress{height:6px;border-radius:99px;background:var(--gold2,#e0a615)}',
    '.levrange::-moz-range-thumb{width:20px;height:20px;border-radius:50%;background:#fff;border:3px solid var(--gold2,#e0a615)}',
    'html[data-theme=light] .levrange{--levtrack:rgba(13,20,33,.14)}',
    'html,body{overscroll-behavior-y:none}'
  ].join('\n');
  (document.head || document.documentElement).appendChild(ST);

  function fitNav() {
    var nav = document.querySelector('.bnav');
    var h = nav ? Math.ceil(nav.getBoundingClientRect().height) : 72;
    if (!h || h < 30) h = 72;
    h = Math.ceil(document.querySelector('.bnav') ? document.querySelector('.bnav').getBoundingClientRect().height : h) || h;
    document.documentElement.style.setProperty('--bnav-safe', (h + 26) + 'px');
    /* مهم: html,body عندهم height:100% فالبادينغ تحت ما بيزيد طول السكرول.
       الحل الصح: عنصر مسافة حقيقي بآخر الصفحة بعد كل المحتوى. */
    var sp = document.getElementById('fx4Spacer');
    if (!sp) { sp = document.createElement('div'); sp.id = 'fx4Spacer'; sp.setAttribute('aria-hidden', 'true'); document.body.appendChild(sp); }
    sp.style.cssText = 'display:block;height:' + (h + 26) + 'px;width:100%;pointer-events:none;flex:0 0 auto';
  }
  function paintRange(el) {
    var mn = Number(el.min || 0), mx = Number(el.max || 100), v = Number(el.value || mn);
    var p = mx > mn ? ((v - mn) / (mx - mn)) * 100 : 0;
    el.style.setProperty('--p', Math.max(0, Math.min(100, p)).toFixed(1) + '%');
  }
  function paintAll() {
    var l = document.querySelectorAll('.levrange');
    for (var i = 0; i < l.length; i++) paintRange(l[i]);
  }
  document.addEventListener('input', function (e) {
    if (e.target && e.target.classList && e.target.classList.contains('levrange')) paintRange(e.target);
  }, true);

  /* ---------- ٣) خطوط الدخول على الشارت ---------- */
  var LINES = [], LKEY = '';
  function axLabel(el, price) { return el && isFinite(price) ? price : 0; }
  function drawPosLines() {
    try {
      if (typeof candleSeries === 'undefined' || !candleSeries) return;
      var LW = window.LightweightCharts || {};
      var LS = LW.LineStyle || { Solid: 0, Dashed: 2, Dotted: 1 };
      var list = (typeof positions !== 'undefined' && Array.isArray(positions)) ? positions : [];
      var sym = (typeof cur !== 'undefined' && cur && cur.s) ? cur.s : '';
      var key = sym + '|' + list.map(function (p) {
        return [p.id, p.entry, p.side, p.lev, p.tp == null ? '' : p.tp, p.sl == null ? '' : p.sl].join(',');
      }).join(';');
      if (key === LKEY) return;
      LKEY = key;
      for (var i = 0; i < LINES.length; i++) { try { candleSeries.removePriceLine(LINES[i]); } catch (e) { } }
      LINES = [];

      for (var j = 0; j < list.length; j++) {
        var p = list[j];
        if (!p || p.sym !== sym) continue;
        var e = Number(p.entry);
        if (!isFinite(e) || e <= 0) continue;
        var long = p.side === 'long';
        /* خط الدخول: أخضر شراء / أحمر بيع + لصقة سعر على المحور */
        LINES.push(candleSeries.createPriceLine({
          price: e,
          color: long ? '#0ecb81' : '#f6465d',
          lineWidth: 1,
          lineStyle: LS.Dashed,
          axisLabelVisible: true,
          axisLabelColor: long ? '#0ecb81' : '#f6465d',
          axisLabelTextColor: '#04110b',
          title: (long ? 'شراء ' : 'بيع ') + (p.lev || 1) + 'x'
        }));
        /* حد الربح / حد الخسارة (متقطّع خفيف) */
        var tp = Number(p.tp), sl = Number(p.sl);
        if (isFinite(tp) && tp > 0) LINES.push(candleSeries.createPriceLine({
          price: tp, color: 'rgba(14,203,129,.75)', lineWidth: 1, lineStyle: LS.Dotted,
          axisLabelVisible: false, title: 'حد الربح'
        }));
        if (isFinite(sl) && sl > 0) LINES.push(candleSeries.createPriceLine({
          price: sl, color: 'rgba(246,70,93,.75)', lineWidth: 1, lineStyle: LS.Dotted,
          axisLabelVisible: false, title: 'حد الخسارة'
        }));
      }
    } catch (e) { }
  }

  /* نمسك تحديث الصفقات أول بأول + شبكة أمان كل ٧٠٠ms (تبديل الرمز / أول تحميل) */
  function hook() {
    try {
      if (typeof renderPositions === 'function' && !renderPositions.__fx4) {
        var orig = renderPositions;
        var wrapped = function () {
          var r = orig.apply(this, arguments);
          drawPosLines();
          return r;
        };
        wrapped.__fx4 = 1;
        renderPositions = wrapped;
      }
    } catch (e) { }
  }
  var tries = 0;
  var ht = setInterval(function () { hook(); if (++tries > 40) clearInterval(ht); }, 250);
  setInterval(drawPosLines, 700);

  /* ---------- تشغيل ---------- */
  function boot() { fitNav(); paintAll(); hook(); drawPosLines(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
  window.addEventListener('resize', fitNav);
  window.addEventListener('orientationchange', function () { setTimeout(fitNav, 250); });
  try {
    var mo = new MutationObserver(function () { paintAll(); });
    mo.observe(document.body, { childList: true, subtree: true });
    setTimeout(function () { try { mo.disconnect(); } catch (x) { } }, 15000);
  } catch (x) { }
  setTimeout(fitNav, 600);
  setTimeout(boot, 1500);
})();
