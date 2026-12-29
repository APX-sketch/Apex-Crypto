/* اختبار الأكاديمية الإلزامي — يظهر بعد توثيق الحساب على صفحات المنصة */
(function () {
  'use strict';
  if (window.__APEX_ACADEMY_EXAM__) return;
  window.__APEX_ACADEMY_EXAM__ = true;
  try { if (/academy\.html$/i.test(location.pathname)) return; } catch (e) {}
  try { if (/[?&]guest=1/.test(location.search)) return; } catch (e) {}
  function tok() { try { var s = JSON.parse(localStorage.getItem('skygo_session') || '{}'); return s.token || localStorage.getItem('apex_token') || ''; } catch (e) { return ''; } }
  var T = tok();
  if (!T) return;
  var GO = 'academy.html?exam=1';
  var modalShown = false, barShown = false;

  function css() {
    if (document.getElementById('apxExamCss')) return;
    var st = document.createElement('style');
    st.id = 'apxExamCss';
    st.textContent = ''
      + '#apxExamMask{position:fixed;inset:0;z-index:9998;background:rgba(5,7,10,.78);backdrop-filter:blur(4px);display:flex;align-items:center;justify-content:center;padding:18px}'
      + '#apxExamMask .bx{width:100%;max-width:400px;background:#141920;border:1px solid #2b3440;border-radius:20px;padding:22px 18px 18px;text-align:center;box-shadow:0 24px 60px rgba(0,0,0,.55)}'
      + '#apxExamMask .ic{width:62px;height:62px;margin:0 auto 12px;border-radius:50%;display:grid;place-items:center;font-size:28px;background:rgba(224,166,21,.14);border:1px solid rgba(224,166,21,.4)}'
      + '#apxExamMask h3{margin:0 0 8px;font-size:17px;font-weight:900;color:#eef2f6}'
      + '#apxExamMask p{margin:0 0 16px;font-size:13px;line-height:1.85;color:#8a94a3}'
      + '#apxExamMask .go{display:block;width:100%;padding:13px;border-radius:13px;border:0;font-family:inherit;font-weight:900;font-size:14px;cursor:pointer;background:linear-gradient(135deg,#f8d979,#e0a615);color:#231a02;text-decoration:none;margin-bottom:9px}'
      + '#apxExamMask .sk{display:block;width:100%;padding:11px;border-radius:13px;border:1px solid #252d38;background:transparent;color:#8a94a3;font-family:inherit;font-weight:800;font-size:12.5px;cursor:pointer}'
      + '#apxExamBar{position:fixed;left:0;right:0;bottom:0;z-index:9997;display:flex;align-items:center;gap:10px;padding:11px 14px calc(11px + env(safe-area-inset-bottom));background:#1a1114;border-top:1px solid rgba(246,70,93,.5);color:#ff9aa6;font-family:\'Segoe UI\',Tahoma,system-ui,sans-serif;font-size:12.5px;font-weight:800}'
      + '#apxExamBar a{margin-inline-start:auto;flex:0 0 auto;padding:9px 14px;border-radius:10px;background:linear-gradient(135deg,#f8d979,#e0a615);color:#231a02;font-weight:900;text-decoration:none;font-size:12px;white-space:nowrap}';
    document.head.appendChild(st);
  }

  function showModal() {
    if (modalShown) return; modalShown = true;
    css();
    var m = document.createElement('div');
    m.id = 'apxExamMask';
    m.innerHTML = '<div class="bx" role="dialog" aria-modal="true" aria-label="اختبار الأكاديمية">'
      + '<div class="ic">🎓</div>'
      + '<h3>اختبار الأكاديمية الإلزامي</h3>'
      + '<p>حسابك موثّق. لازم تحل اختبار الأكاديمية (6 أسئلة اختيار من متعدد) مرة واحدة. تقدر تخطيه الآن، بس رح يظل يذكّرك لحين ما تحلّه.</p>'
      + '<a class="go" href="' + GO + '">ابدأ الاختبار الآن</a>'
      + '<button type="button" class="sk" id="apxExamSkip">تخطي الآن</button>'
      + '</div>';
    document.body.appendChild(m);
    document.getElementById('apxExamSkip').addEventListener('click', function () {
      try { fetch('/api/academy/exam/skip', { method: 'POST', headers: { 'Authorization': 'Bearer ' + T, 'Content-Type': 'application/json' }, credentials: 'same-origin', body: '{}' }).catch(function () {}); } catch (e) {}
      m.parentNode && m.parentNode.removeChild(m); modalShown = false;
      showBar();
      setTimeout(showModal, 10 * 60 * 1000);
    });
  }

  function showBar() {
    if (barShown) return; barShown = true;
    css();
    if (document.getElementById('apxExamBar')) return;
    var b = document.createElement('div');
    b.id = 'apxExamBar';
    b.innerHTML = '<span>⚠️ لازم تحل اختبار الأكاديمية</span><a href="' + GO + '">ابدأ الاختبار</a>';
    document.body.appendChild(b);
    try { document.body.style.paddingBottom = '64px'; } catch (e) {}
  }

  fetch('/api/academy/exam/status', { headers: { 'Authorization': 'Bearer ' + T }, credentials: 'same-origin', cache: 'no-store' })
    .then(function (r) { return r.json(); })
    .then(function (d) {
      if (!d || d.ok !== true) return;
      if (d.passed || !d.required) return;
      showModal();
    })
    .catch(function () {});
})();
