/* TradFi entry points: links the existing markets/trading surfaces to tradfi.html
   without touching the financial logic of those pages. */
(function () {
  'use strict';
  var TARGET = 'tradfi.html';
  var LABELS = ['التمويل التقليدي', 'الأسهم', 'الأسهم الأمريكية'];

  function go(e) { if (e) { e.preventDefault(); e.stopPropagation(); } location.href = TARGET; }

  function norm(s) { return String(s || '').replace(/\s+/g, ' ').trim(); }

  function linkElement(el) {
    el.setAttribute('role', 'link');
    el.setAttribute('tabindex', '0');
    el.addEventListener('click', go, true);
    el.addEventListener('keydown', function (ev) { if (ev.key === 'Enter' || ev.key === ' ') go(ev); }, true);
  }

  function wire() {
    // 1) Any tab / chip / card labelled with the TradFi section name.
    var nodes = document.querySelectorAll('a,button,div,li,span');
    var wired = 0;
    for (var i = 0; i < nodes.length && wired < 12; i++) {
      var el = nodes[i];
      if (el.children.length > 1) continue;
      var text = norm(el.textContent);
      if (!text || text.length > 40) continue;
      if (LABELS.indexOf(text) === -1) continue;
      if (el.closest('[data-tradfi-wired]')) continue;
      el.setAttribute('data-tradfi-wired', '1');
      linkElement(el);
      wired++;
    }
    // 2) A dedicated entry card on the markets page (only once).
    if (/markets\.html$/i.test(location.pathname) && !document.getElementById('tradfiEntryCard')) {
      var host = document.querySelector('.market-list, #marketList, main, .app') || document.body;
      var card = document.createElement('a');
      card.id = 'tradfiEntryCard';
      card.href = TARGET;
      card.style.cssText = 'display:flex;align-items:center;gap:10px;margin:10px 14px;padding:12px 14px;border-radius:14px;text-decoration:none;' +
        'border:1px solid rgba(240,185,11,.3);background:linear-gradient(120deg,rgba(240,185,11,.13),rgba(255,255,255,.02));color:#eaecef;';
      card.innerHTML = '<span style="width:34px;height:34px;border-radius:50%;background:#f0b90b;color:#05070a;display:flex;align-items:center;' +
        'justify-content:center;font-weight:900;font-size:13px">TR</span><span style="flex:1"><b style="display:block;font-size:13.5px">التمويل التقليدي</b>' +
        '<small style="color:#848e9c;font-size:11px">أسهم وصناديق ETF · الأسعار من Binance والتنفيذ داخل المنصة</small></span>' +
        '<span style="color:#f0b90b;font-weight:900">‹</span>';
      host.insertBefore(card, host.firstChild);
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wire); else wire();
  // markets page renders its list asynchronously
  setTimeout(wire, 600); setTimeout(wire, 1800);
})();
