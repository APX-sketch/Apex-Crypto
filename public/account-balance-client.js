/* رصيد الرئيسية — مصدر واحد فقط: /api/wallet/summary (نفس تقييم المحفظة).
   - يظهر الرصيد المؤكَّد فوراً (آخر قيمة محفوظة) ثم يُحدَّث من الخادم بلا اختفاء.
   - لا يُسمح لأي سكربت آخر (index-ui-main) بكتابة رقم آخر فوق الرصيد. */
(function () {
  'use strict';
  var EL = ['balAmt', 'balUsd'];
  var CACHE_KEY = 'apex_bal_last_v2';
  var value = null, token = '', timer = null, flight = null, asOf = 0, reverting = false;

  function readToken() { try { var s = JSON.parse(localStorage.getItem('skygo_session') || '{}'); return s.token || localStorage.getItem('apex_token') || ''; } catch (e) { return ''; } }
  function hidden() { try { return localStorage.getItem('apex_hidebal') === '1'; } catch (e) { return false; } }
  function guest() { try { return new URLSearchParams(location.search).get('guest') === '1'; } catch (e) { return false; } }
  function keyOf(t) { var h = 0; for (var i = 0; i < t.length; i++) h = (h * 31 + t.charCodeAt(i)) | 0; return 'k' + h; }
  function saveCache() { try { if (value !== null) localStorage.setItem(CACHE_KEY, JSON.stringify({ k: keyOf(token), v: value, at: Date.now() })); } catch (e) {} }
  function loadCache(t) { try { var o = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null'); if (o && o.k === keyOf(t) && isFinite(o.v)) { value = Number(o.v); asOf = Number(o.at) || 0; } } catch (e) {} }
  function fmt(v) { return Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function text() {
    if (guest() || !readToken()) return '—';
    if (hidden()) return '∗∗∗∗∗∗';
    return value === null ? '—' : fmt(value);
  }
  function paint() {
    var t = text();
    for (var i = 0; i < EL.length; i++) {
      var el = document.getElementById(EL[i]);
      if (!el) continue;
      if (el.textContent !== t) { reverting = true; el.textContent = t; reverting = false; }
      if (el.classList.contains('apex-balance-skeleton') || el.classList.contains('sk')) el.classList.remove('apex-balance-skeleton', 'sk');
      if (el.getAttribute('aria-busy') === 'true') el.setAttribute('aria-busy', 'false');
    }
  }
  function refresh() {
    var t = readToken();
    if (t !== token) { token = t; value = null; asOf = 0; if (t) loadCache(t); paint(); }
    if (!t || document.hidden || guest()) { paint(); return Promise.resolve(); }
    if (flight) return flight;
    flight = fetch('/api/wallet/summary', { headers: { Authorization: 'Bearer ' + t, Accept: 'application/json' }, cache: 'no-store', credentials: 'same-origin' })
      .then(function (r) { return r.json().catch(function () { return null; }).then(function (d) { if (!r.ok || !d || d.ok !== true) throw new Error('summary_unavailable'); return d; }); })
      .then(function (d) {
        if (t !== readToken()) return;
        /* إجمالي الأصول الشامل: فوري + عقود + أسهم + توقّعات (نفس رقم المحفظة) */
        var v = (d.grandTotalUsd != null && isFinite(Number(d.grandTotalUsd))) ? Number(d.grandTotalUsd)
              : (Object.prototype.hasOwnProperty.call(d, 'displayTotalUsd') ? d.displayTotalUsd : (d.totalUsd != null ? d.totalUsd : null));
        if (v !== null && isFinite(Number(v)) && !(d.asOf && d.asOf < asOf)) { value = Number(v); asOf = Number(d.asOf) || Date.now(); saveCache(); }
        paint();
      })
      .catch(function () { paint(); })
      .then(function () { flight = null; });
    return flight;
  }
  function boot() {
    token = readToken(); if (token) loadCache(token);
    paint();
    var mo = new MutationObserver(function () { if (!reverting) paint(); });
    for (var i = 0; i < EL.length; i++) {
      var el = document.getElementById(EL[i]);
      if (el) { mo.observe(el, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ['class', 'aria-busy'] }); }
    }
    var eye = document.getElementById('eyeBtn');
    if (eye) {
      eye.style.opacity = hidden() ? '.45' : '';
      eye.addEventListener('click', function () {
        var hide = !hidden();
        try { localStorage.setItem('apex_hidebal', hide ? '1' : '0'); } catch (e) {}
        eye.style.opacity = hide ? '.45' : '';
        paint();
      });
    }
    refresh();
    timer = setInterval(refresh, 5000);
  }
  if (document.readyState === 'loading' && !document.getElementById('balAmt')) document.addEventListener('DOMContentLoaded', boot, { once: true }); else boot();
  window.addEventListener('online', refresh);
  window.addEventListener('pageshow', refresh);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) refresh(); });
  window.addEventListener('storage', function (e) { if (e && (e.key === 'skygo_session' || e.key === 'apex_token' || e.key === 'apex_hidebal')) { paint(); refresh(); } });
  window.addEventListener('apex:account-change', refresh);
  window.addEventListener('pagehide', function () { clearInterval(timer); });
})();
