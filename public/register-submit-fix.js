/* ============================================================
   Apex — يبقي زر التسجيل ظاهراً عند التكبير وتصغير الشاشة.
   يعمل تلقائياً: يبحث عن نموذج التسجيل، يثبّت زرّه في شريط سفلي
   لاصق، ويضبط ارتفاع النموذج على ارتفاع النافذة الفعلي (dvh).
   لا يعتمد على أسماء أصناف معيّنة في صفحتك.
   ============================================================ */
(function () {
  'use strict';
  if (window.APEX_REGISTER_FIX) return;

  var SELF_SRC = (document.currentScript && document.currentScript.src) || '';
  var SUBMIT_WORDS = /(تسجيل|إنشاء|انشاء|سجّل|سجل|تأكيد|متابعة|إرسال|register|sign\s*-?\s*up|create\s*account|submit|continue)/i;
  var STATE = { form: null, card: null, host: null, dock: null, button: null, observer: null, tight: null };

  function visible(el) {
    if (!el) return false;
    var box = el.getBoundingClientRect();
    if (box.width < 2 || box.height < 2) return false;
    var cs = window.getComputedStyle(el);
    return cs.display !== 'none' && cs.visibility !== 'hidden' && cs.opacity !== '0';
  }

  function buttonScore(btn) {
    if (!btn) return -1;
    var tag = btn.tagName;
    if (tag !== 'BUTTON' && tag !== 'INPUT' && tag !== 'A') return -1;
    if (btn.disabled) return -1;
    if (!visible(btn)) return -1;
    var type = (btn.getAttribute('type') || '').toLowerCase();
    var text = tag === 'INPUT' ? (btn.value || '') : (btn.textContent || '');
    var score = 0;
    if (type === 'submit') score += 6;
    if (btn.hasAttribute('data-apex-register-submit')) score += 20;
    if (SUBMIT_WORDS.test(text)) score += 4;
    if (/(دخول|login|sign\s*in|إلغاء|cancel|رجوع|back)/i.test(text)) score -= 6;
    if (tag === 'A') score -= 2;
    return score;
  }

  function pickButton(root) {
    var list = root.querySelectorAll('button, input[type="submit"], input[type="button"], a[role="button"], a.btn, a[class*="btn"]');
    var best = null, bestScore = -1;
    for (var i = 0; i < list.length; i++) {
      var s = buttonScore(list[i]);
      if (s > bestScore) { bestScore = s; best = list[i]; }
    }
    return bestScore >= 4 ? best : null;
  }

  function formScore(form) {
    var sig = [form.id, form.className, form.getAttribute('action'), form.getAttribute('name'), form.getAttribute('data-page')].join(' ');
    var score = 0;
    if (form.hasAttribute('data-apex-ignore')) return -1;
    if (form.classList.contains('apex-reg-form')) score += 3;
    if (form.hasAttribute('data-apex-register-form')) score += 60;
    if (/(regist|signup|sign-?up|create-?account|new-?account|تسجيل|انشاء|إنشاء)/i.test(sig)) score += 30;
    if (form.querySelector('input[type="password"], input[autocomplete="new-password"]')) score += 18;
    if (form.querySelector('input[type="email"], input[name="email"], input[name="mail"]')) score += 6;
    if (form.querySelector('input[type="tel"], input[name="phone"], input[name="country"]')) score += 4;
    if (form.querySelector('input[type="file"], input[accept*="image"]')) score += 4;
    if (pickButton(form)) score += 8;
    return score;
  }

  function pickForm() {
    var forms = document.querySelectorAll('form');
    var best = null, bestScore = 0;
    for (var i = 0; i < forms.length; i++) {
      var s = formScore(forms[i]);
      if (s > bestScore) { bestScore = s; best = forms[i]; }
    }
    return bestScore >= 18 ? best : null;
  }

  function opaqueBackground(el) {
    var node = el;
    while (node && node !== document.documentElement) {
      var cs = window.getComputedStyle(node);
      var bg = cs.backgroundColor || '';
      if (bg && bg !== 'transparent' && bg !== 'rgba(0, 0, 0, 0)') return bg;
      node = node.parentElement;
    }
    return '#141920';
  }

  function pickCard(form) {
    var node = form.parentElement, fallback = null;
    while (node && node !== document.body) {
      if (/\.(card|panel|box|modal|sheet|dialog|wrapper)|card|panel/i.test(String(node.className || ''))) fallback = fallback || node;
      var cs = window.getComputedStyle(node);
      if (cs.backgroundColor && cs.backgroundColor !== 'rgba(0, 0, 0, 0)' && cs.borderRadius && parseFloat(cs.borderRadius) > 6) return node;
      node = node.parentElement;
    }
    return fallback || form.parentElement;
  }

  function inlineCss() {
    if (document.querySelector('link[data-apex-reg-css], link[href*="register-submit-fix.css"]')) return;
    try {
      var href = SELF_SRC;
      if (href && /^https?:/i.test(href)) {
        var link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = href.replace(/register-submit-fix\.js(\?.*)?$/i, 'register-submit-fix.css');
        link.setAttribute('data-apex-reg-css', '');
        document.head.appendChild(link);
      }
    } catch (e) { /* الشبكة لا تحلّ محل الأنماط المكتوبة في الصفحة */ }
  }

  function syncTight() {
    var vv = window.visualViewport;
    var shortHeight = (vv ? vv.height : window.innerHeight) < 680;
    var zoomed = vv ? vv.scale > 1.08 : false;
    var tight = shortHeight || zoomed;
    if (tight === STATE.tight) return;
    STATE.tight = tight;
    document.documentElement.classList.toggle('apex-reg-tight', tight);
  }

  function layout() {
    var form = STATE.form;
    if (!form || !document.documentElement.contains(form)) return false;
    var button = STATE.button;
    if (!button || !document.documentElement.contains(button)) button = pickButton(form) || (STATE.card && pickButton(STATE.card));
    if (!button) return false;

    if (!STATE.dock || !document.documentElement.contains(STATE.dock)) {
      var dock = document.createElement('div');
      dock.className = 'apex-reg-dock';
      dock.setAttribute('data-apex-reg-dock', '');
      if (button.parentNode) button.parentNode.insertBefore(dock, button);
      else form.appendChild(dock);
      dock.appendChild(button);
      STATE.dock = dock;
    } else if (button.parentNode !== STATE.dock) {
      STATE.dock.appendChild(button);
    }
    STATE.button = button;

    form.classList.add('apex-reg-form');
    if (STATE.card) STATE.card.classList.add('apex-reg-card');
    if (!STATE.host && STATE.card && STATE.card.parentElement && STATE.card.parentElement !== document.body) {
      STATE.host = STATE.card.parentElement;
      STATE.host.classList.add('apex-reg-host');
    }
    document.documentElement.style.setProperty('--apex-reg-bg', opaqueBackground(STATE.card || form));
    syncTight();
    return true;
  }

  function apply() {
    inlineCss();
    var form = pickForm();
    if (!form) return false;
    if (form !== STATE.form) {
      if (STATE.form) STATE.form.classList.remove('apex-reg-form');
      if (STATE.card) STATE.card.classList.remove('apex-reg-card');
      if (STATE.host) STATE.host.classList.remove('apex-reg-host');
      STATE.form = form;
      STATE.card = pickCard(form);
      STATE.dock = form.querySelector('[data-apex-reg-dock]');
      STATE.button = pickButton(form) || (STATE.card && pickButton(STATE.card));
      form.setAttribute('data-apex-reg-applied', '1');
    }
    return layout();
  }

  function reset() {
    var form = STATE.form;
    if (form) {
      form.classList.remove('apex-reg-form');
      form.removeAttribute('data-apex-reg-applied');
    }
    if (STATE.card) STATE.card.classList.remove('apex-reg-card');
    if (STATE.host) STATE.host.classList.remove('apex-reg-host');
    document.documentElement.classList.remove('apex-reg-tight');
    STATE.form = STATE.card = STATE.host = STATE.dock = STATE.button = null;
    STATE.tight = null;
  }

  function schedule(fn) {
    var raf = window.requestAnimationFrame || function (f) { return setTimeout(f, 16); };
    var done = false;
    return function () {
      if (done) return;
      done = true;
      raf(function () { done = false; fn(); });
    };
  }

  var onResize = schedule(function () { layout(); syncTight(); });

  function boot() {
    apply();
    window.addEventListener('resize', onResize, { passive: true });
    window.addEventListener('orientationchange', onResize, { passive: true });
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', onResize, { passive: true });
      window.visualViewport.addEventListener('scroll', onResize, { passive: true });
    }
    if (window.MutationObserver) {
      var pending = false;
      STATE.observer = new MutationObserver(function () {
        if (pending) return;
        pending = true;
        setTimeout(function () {
          pending = false;
          if (!apply() && STATE.form) reset();
        }, 220);
      });
      STATE.observer.observe(document.body, { childList: true, subtree: true });
    }
  }

  window.APEX_REGISTER_FIX = { apply: apply, reset: reset, layout: layout };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();
})();
