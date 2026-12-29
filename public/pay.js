/* Apex Pay للمتاجر — إنشاء روابط دفع/فواتير QR يستلم مبلغها التاجر فوراً على كوده */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var S = { balances: {}, locked: {}, code: '', user: null, coin: 'USDT', amount: '', note: '', lastLink: '' };
  function tok() { try { var s = JSON.parse(localStorage.getItem('skygo_session') || '{}') || {}; return s.token || localStorage.getItem('apex_token') || ''; } catch (e) { return localStorage.getItem('apex_token') || ''; } }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; }); }
  function nf(n, d) { var x = Number(n); if (!isFinite(x)) return '0'; return x.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: d == null ? 6 : d }); }
  function toast(m, ok) { var t = $('toast'); if (!t) return; t.textContent = m; t.className = 'toast show ' + (ok ? 'ok' : 'err'); clearTimeout(toast._t); toast._t = setTimeout(function () { t.className = 'toast'; }, 3000); }
  function showErr(m) { var el = $('invErr'); if (!el) return; if (!m) { el.hidden = true; el.textContent = ''; return; } el.textContent = m; el.hidden = false; }
  function api(path) {
    var h = { Accept: 'application/json' }; var t = tok(); if (t) h.Authorization = 'Bearer ' + t;
    return fetch(path, { headers: h, credentials: 'same-origin', cache: 'no-store' })
      .then(function (r) { return r.json().catch(function () { return null; }).then(function (d) { if (!r.ok) throw { code: (d && d.error) || ('http_' + r.status) }; return d || {}; }); });
  }
  function copy(text, okMsg) {
    var done = function () { toast(okMsg || 'تم النسخ', true); };
    if (navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(text).then(done).catch(function () { fallbackCopy(text, done); }); }
    else fallbackCopy(text, done);
  }
  function fallbackCopy(text, done) {
    try { var ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); document.body.removeChild(ta); done(); } catch (e) { toast('تعذّر النسخ', false); }
  }

  function coinList() {
    var out = ['USDT', 'APX'];
    Object.keys(S.balances || {}).forEach(function (c) { if (/^[A-Z0-9]{2,12}$/.test(c) && Number(S.balances[c]) > 0 && out.indexOf(c) < 0) out.push(c); });
    return out;
  }
  function renderCoins() {
    var sel = $('coinSel'); var list = coinList();
    if (list.indexOf(S.coin) < 0) S.coin = list[0];
    sel.innerHTML = list.map(function (c) { return '<option value="' + esc(c) + '"' + (c === S.coin ? ' selected' : '') + '>' + esc(c) + '</option>'; }).join('');
  }
  function validAmt() {
    var s = String(S.amount || '').trim();
    if (!/^\d{1,13}(\.\d{1,8})?$/.test(s)) return false;
    var n = Number(s);
    return isFinite(n) && n > 0;
  }
  function renderForm() {
    $('makeBtn').disabled = !validAmt();
    showErr(validAmt() || !S.amount ? '' : 'أدخل مبلغاً صحيحاً (حتى 8 منازل عشرية).');
  }

  function buildLink() {
    if (!validAmt() || !S.code) return '';
    var url = location.origin + '/pay.html?to=' + encodeURIComponent(S.code) + '&amount=' + encodeURIComponent(String(S.amount).trim()) + '&currency=' + encodeURIComponent(S.coin);
    if (String(S.note || '').trim()) url += '&note=' + encodeURIComponent(String(S.note).trim().slice(0, 80));
    return url;
  }
  function make() {
    if (!validAmt()) return;
    var url = buildLink(); if (!url) return;
    S.lastLink = url;
    $('linkBox').hidden = false;
    $('linkTxt').textContent = url;
    $('openLink').href = url;
    var qr = $('invQr'); qr.innerHTML = '';
    if (window.ApexQR && window.ApexQR.svg) {
      try { qr.innerHTML = window.ApexQR.svg(url, { size: 190, dark: '#0b0e11', light: '#ffffff' }); } catch (e) {}
    }
    try { $('linkBox').scrollIntoView({ behavior: 'smooth', block: 'nearest' }); } catch (e) {}
    toast('جاهز — الزبون يمسح الكود ويدفع', true);
  }

  function renderMe() {
    var u = S.user || {};
    var nm = String(u.name || u.username || u.email || '').trim() || 'متجري';
    $('meName').textContent = nm;
    $('meAv').textContent = (nm.charAt(0) || 'A').toUpperCase();
    $('meId').textContent = 'ID ' + (u.id || '—');
    $('meCode').textContent = S.code || '—';
    var box = $('qrBox'); box.innerHTML = '';
    if (S.code && window.ApexQR && window.ApexQR.svg) {
      try { box.innerHTML = window.ApexQR.svg(location.origin + '/pay.html?to=' + encodeURIComponent(S.code), { size: 170, dark: '#0b0e11', light: '#ffffff' }); } catch (e) {}
    }
  }

  function renderPays(deposits) {
    var list = (deposits || []).filter(function (d) { return Number(d && d.amount) > 0; }).slice(0, 8);
    $('payEmpty').hidden = list.length > 0;
    $('payList').innerHTML = list.map(function (d) {
      var ts = d.at || d.time || d.ts || d.createdAt || d.created_at || 0;
      var when = ts ? new Date(Number(ts) < 1e12 ? Number(ts) * 1000 : Number(ts)).toLocaleString('ar', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
      var cur = String(d.currency || 'USDT').toUpperCase();
      var nm = d.fromName || d.from || d.note || 'دفعة واردة';
      return '<div class="li"><div class="liTx"><b>' + esc(nm) + '</b><span>' + esc(when) + '</span></div><div class="liAmt">+' + nf(Math.abs(Number(d.amount)), 8) + ' ' + esc(cur) + '</div></div>';
    }).join('');
  }

  function applyMe(d) {
    if (!d || d.ok !== true) return;
    S.balances = d.balances || {}; S.locked = d.locked || {};
    if (d.depositAddress) S.code = String(d.depositAddress);
    renderMe(); renderCoins(); renderForm(); renderPays(d.deposits || []);
  }

  function init() {
    renderCoins(); renderForm();
    api('/api/auth/me').then(function (d) { if (d && (d.user || d.id)) { S.user = d.user || d; renderMe(); } }).catch(function () {});
    api('/api/wallet/me').then(applyMe).catch(function () {});
    $('coinSel').addEventListener('change', function () { S.coin = $('coinSel').value; if (S.lastLink) make(); });
    $('amtInp').addEventListener('input', function () { S.amount = $('amtInp').value; renderForm(); });
    $('noteInp').addEventListener('input', function () { S.note = $('noteInp').value; });
    $('makeBtn').addEventListener('click', make);
    $('copyCode').addEventListener('click', function () { if (S.code) copy(S.code, 'تم نسخ كود المتجر'); });
    $('copyLink').addEventListener('click', function () { if (S.lastLink) copy(S.lastLink, 'تم نسخ رابط الدفع'); });
    $('shareLink').addEventListener('click', function () {
      var url = S.lastLink; if (!url) return;
      if (navigator.share) { navigator.share({ title: 'Apex Pay', text: 'طلب دفع عبر Apex Pay', url: url }).catch(function () {}); }
      else copy(url, 'تم نسخ رابط الدفع');
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true }); else init();
  window.APEX_MERCHANT = { state: S, version: 'merchant-1' };
})();
