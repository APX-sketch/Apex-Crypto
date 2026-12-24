/* ضبط أزرار النِسب (25/50/75/100%) على عمولة التداول 0.20% في السوق الفوري،
   حتى لا تتجاوز الكمية المشتراة الرصيد المتاح فتُرفض بـ «الرصيد غير كافٍ». */
(function () {
  'use strict';
  var FEE = 0.002;

  function byId(id) { return document.getElementById(id); }

  function parseNum(v) {
    var s = String(v == null ? '' : v).replace(/,/g, '').replace(/[^0-9.\-]/g, '');
    if (!s || s === '-' || s === '.') return NaN;
    var n = Number(s);
    return isFinite(n) ? n : NaN;
  }

  function avail() {
    var el = byId('availTxt');
    if (!el) return NaN;
    var m = String(el.textContent || '').replace(/,/g, '').match(/\d+(\.\d+)?/);
    return m ? Number(m[0]) : NaN;
  }

  function isBuy() {
    var b = byId('confirmBtn');
    if (b) {
      if (b.classList.contains('sell')) return false;
      if (b.classList.contains('buy')) return true;
    }
    var s = document.querySelector('.bstab.on[data-side]');
    return !s || s.getAttribute('data-side') !== 'sell';
  }

  function decimalsOf(s) {
    var t = String(s || '').trim();
    var i = t.indexOf('.');
    return i < 0 ? 0 : Math.min(12, t.length - i - 1);
  }

  function setQty(q, txt) {
    if (!q || q.value === txt) return false;
    q.value = txt;
    q.dispatchEvent(new Event('input', { bubbles: true }));
    q.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }

  /* يصحّح الكمية بحيث تتحمّل قيمتها + عمولتها الرصيد المتاح */
  function fix() {
    if (!isBuy()) return false;
    var a = avail();
    var pEl = byId('inPrice'), qEl = byId('inQty');
    var p = parseNum(pEl && pEl.value), q = parseNum(qEl && qEl.value);
    if (!(a > 0) || !(p > 0) || !(q > 0)) return false;
    if (q * p * (1 + FEE) <= a + 1e-9) return false;
    var d = decimalsOf(qEl.value);
    var step = Math.pow(10, -d);
    var max = a * (1 - 1e-7) / (p * (1 + FEE));
    max = Math.floor(max / step + 1e-9) * step;
    if (!(max > 0)) return setQty(qEl, '0');
    return setQty(qEl, max.toFixed(d));
  }

  document.addEventListener('click', function (e) {
    var t = e.target && e.target.closest ? e.target : null;
    if (!t) return;
    if (t.closest('.pct')) {
      /* بعد أن يحسب السكربت الأصلي الكمية */
      setTimeout(fix, 0);
      setTimeout(fix, 80);
      return;
    }
    var btn = t.closest('#confirmBtn');
    if (btn && btn.classList.contains('buy')) fix();
  }, true);

  /* أي تعديل يدوي على الكمية/السعر يمرّ أيضاً على التصحيح */
  document.addEventListener('change', function (e) {
    var id = e.target && e.target.id;
    if (id === 'inQty' || id === 'inPrice') setTimeout(fix, 0);
  }, true);

  window.TradingFeeFix = { fix: fix };
})();
