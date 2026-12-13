/* Guest browsing is public; account operations require a verified server session. */
(function () {
  'use strict';
  var page = location.pathname.split('/').pop() || 'index.html';
  var state = 'guest', token = '', session = {};
  try { session = JSON.parse(localStorage.getItem('skygo_session') || '{}') || {}; token = session.token || localStorage.getItem('apex_token') || ''; } catch (_) {}
  var forced = new URLSearchParams(location.search).get('guest') === '1';
  if (token && !forced) state = 'pending';
  document.documentElement.classList.add(state === 'guest' ? 'guest-mode' : 'auth-pending');
  function login(next) { location.href = 'login.html?next=' + encodeURIComponent(next || page); }
  function allow() {
    if (state === 'verified') return true;
    if (state === 'guest') login();
    else if (typeof window.toast === 'function') window.toast('عم نتحقّق من الجلسة؛ انتظر شوي وأعد المحاولة');
    return false;
  }
  window.ApexGuest = { verified: function () { return state === 'verified'; }, allow: allow, login: login };
  var original = window.fetch && window.fetch.bind(window);
  if (original) {
    window.fetch = function (input, options) {
      var url = new URL(typeof input === 'string' ? input : input.url, location.href);
      var method = String((options && options.method) || (input && input.method) || 'GET').toUpperCase();
      if (url.origin === location.origin && /^\/api\/(?:wallet|futures|orders|apx\/trade|apx\/notify|trade)(?:\/|$)/.test(url.pathname) && !/^(GET|HEAD|OPTIONS)$/.test(method) && state !== 'verified') {
        return Promise.resolve(new Response(JSON.stringify({ error: 'authentication_required' }), { status: 401, headers: { 'Content-Type': 'application/json' } }));
      }
      return original(input, options);
    };
  }
  function paint() {
    if (state !== 'guest') return;
    var row = document.getElementById('buySellRow'); if (row) row.style.display = 'none';
    var btn = document.getElementById('guestTradeBtn'); if (btn) btn.style.display = 'block';
    var longs = document.querySelector('.lsbtns');
    if (longs && !document.getElementById('guestFuturesLogin')) {
      longs.style.display = 'none';
      var b = document.createElement('button'); b.id = 'guestFuturesLogin'; b.className = 'guest-login-button'; b.textContent = 'تسجيل الدخول'; b.addEventListener('click', function () { login(); }); longs.parentNode.insertBefore(b, longs);
    }
    var banner = document.getElementById('guestBanner'); if (banner) banner.style.display = 'flex';
    ['availBal', 'fbal', 'lockBal', 'usdtBal'].forEach(function (id) { var el = document.getElementById(id); if (el) el.textContent = '—'; });
  }
  document.addEventListener('DOMContentLoaded', paint);
  document.addEventListener('click', function (ev) {
    var a = ev.target.closest && ev.target.closest('a[href]');
    if (!a) return;
    var dest = new URL(a.getAttribute('href'), location.href);
    if (dest.origin !== location.origin) return;
    if (/(?:wallet|deposit|withdraw|transfer|assets|settings|profile)\.html$/i.test(dest.pathname) && state !== 'verified') {
      ev.preventDefault(); ev.stopImmediatePropagation(); login(dest.pathname.split('/').pop());
    }
  }, true);
  function invalidate() {
    try { localStorage.removeItem('skygo_session'); localStorage.removeItem('apex_token'); } catch (_) {}
    state = 'guest'; location.replace(location.pathname + '?guest=1');
  }
  if (state === 'pending' && original) {
    var controller = new AbortController(); var timer = setTimeout(function () { controller.abort(); }, 1200000);
    original('/api/auth/me', { headers: { Authorization: 'Bearer ' + token }, cache: 'no-store', signal: controller.signal })
      .then(function (res) {
        if (res.status === 401 || res.status === 403) { invalidate(); return null; }
        if (!res.ok) throw new Error('session_check_unavailable');
        return res.json();
      }).then(function (data) {
        if (!data) return;
        if (!data.ok || !data.user) throw new Error('invalid_session_response');
        state = 'verified'; document.documentElement.classList.remove('auth-pending', 'guest-mode'); document.documentElement.classList.add('auth-verified');
        window.dispatchEvent(new CustomEvent('apex:session-verified', { detail: { user: data.user } }));
      }).catch(function () { state = 'unavailable'; document.documentElement.classList.remove('auth-pending'); document.documentElement.classList.add('auth-unavailable'); })
      .finally(function () { clearTimeout(timer); });
  }
})();
