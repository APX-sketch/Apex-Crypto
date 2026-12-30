/* Apex Pay للمتاجر — إنشاء روابط دفع/فواتير QR + صورة طلب دفع احترافية جاهزة للمشاركة */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var S = { balances: {}, locked: {}, code: '', user: null, coin: 'USDT', amount: '', note: '', lastLink: '', lastBlob: null, prevUrl: '' };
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
  function merchantName() {
    var u = S.user || {};
    return String(u.name || u.username || u.email || '').trim() || 'متجر Apex Pay';
  }

  function buildLink() {
    if (!validAmt() || !S.code) return '';
    var url = location.origin + '/pay.html?to=' + encodeURIComponent(S.code) + '&amount=' + encodeURIComponent(String(S.amount).trim()) + '&currency=' + encodeURIComponent(S.coin);
    if (String(S.note || '').trim()) url += '&note=' + encodeURIComponent(String(S.note).trim().slice(0, 80));
    return url;
  }

  /* ===== صورة طلب الدفع (بطاقة جاهزة للمشاركة) ===== */
  function rr(ctx, x, y, w, h, r) {
    if (ctx.roundRect) { ctx.beginPath(); ctx.roundRect(x, y, w, h, r); return; }
    ctx.beginPath();
    ctx.moveTo(x + r, y); ctx.lineTo(x + w - r, y); ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r); ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h); ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r); ctx.quadraticCurveTo(x, y, x + r, y); ctx.closePath();
  }
  function fitFont(ctx, txt, maxW, px, weight) {
    var mk = function (s) { ctx.font = (weight || '700') + ' ' + s + 'px "Segoe UI",Tahoma,Arial,sans-serif'; };
    mk(px);
    while (px > 18 && ctx.measureText(txt).width > maxW) { px -= 2; mk(px); }
    return px;
  }
  function wrapLines(ctx, txt, maxW, maxLines) {
    var words = String(txt || '').trim().split(/\s+/).filter(Boolean);
    var lines = [], cur = '';
    for (var i = 0; i < words.length; i++) {
      var t = cur ? cur + ' ' + words[i] : words[i];
      if (ctx.measureText(t).width > maxW && cur) { lines.push(cur); cur = words[i]; if (maxLines && lines.length === maxLines - 1) break; }
      else cur = t;
    }
    if (cur) lines.push(cur);
    if (maxLines && lines.length > maxLines) { lines = lines.slice(0, maxLines); lines[maxLines - 1] = lines[maxLines - 1].replace(/.{0,2}$/, '…'); }
    return lines;
  }
  function drawQR(ctx, text, x, y, box) {
    var q = 3, cell, n, m, dim;
    ctx.fillStyle = '#ffffff'; rr(ctx, x, y, box, box, 30); ctx.fill();
    try {
      if (window.ApexQR && window.ApexQR.matrix) {
        m = window.ApexQR.matrix(text); n = m.size;
        cell = Math.floor((box - 44) / (n + q * 2)); dim = cell * (n + q * 2);
        var ox = x + (box - dim) / 2, oy = y + (box - dim) / 2;
        ctx.fillStyle = '#0b0e11';
        for (var r = 0; r < n; r++) for (var c = 0; c < n; c++) if (m.modules[r][c]) ctx.fillRect(ox + (q + c) * cell, oy + (q + r) * cell, cell + 0.4, cell + 0.4);
      }
    } catch (e) {}
    return { x: x, y: y, s: box };
  }
  function drawShareCard(canvas) {
    var W = 720, H = 1230;
    canvas.width = W; canvas.height = H;
    var ctx = canvas.getContext('2d');
    var g = ctx.createLinearGradient(0, 0, 0, H); g.addColorStop(0, '#141922'); g.addColorStop(0.55, '#0d1016'); g.addColorStop(1, '#0b0e11');
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    var rg = ctx.createRadialGradient(W - 90, -140, 20, W - 90, -140, 620); rg.addColorStop(0, 'rgba(224,166,21,.38)'); rg.addColorStop(0.55, 'rgba(224,166,21,.08)'); rg.addColorStop(1, 'rgba(224,166,21,0)');
    ctx.fillStyle = rg; ctx.fillRect(0, 0, W, 640);
    ctx.strokeStyle = 'rgba(224,166,21,.35)'; ctx.lineWidth = 2; rr(ctx, 18, 18, W - 36, H - 36, 40); ctx.stroke();

    ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic'; ctx.direction = 'ltr';
    ctx.fillStyle = '#e0a615'; ctx.font = '800 30px "Segoe UI",Tahoma,Arial,sans-serif';
    ctx.fillText('A P E X   P A Y', W / 2, 96);

    // شارة "طلب دفع"
    ctx.fillStyle = 'rgba(224,166,21,.14)'; rr(ctx, W / 2 - 120, 122, 240, 58, 29); ctx.fill();
    ctx.strokeStyle = 'rgba(224,166,21,.55)'; ctx.lineWidth = 2; rr(ctx, W / 2 - 120, 122, 240, 58, 29); ctx.stroke();
    ctx.fillStyle = '#e0a615'; ctx.font = '700 28px "Segoe UI",Tahoma,Arial,sans-serif';
    ctx.fillText('طلب دفع', W / 2, 161);

    // اسم المتجر
    ctx.fillStyle = '#f3f5f8';
    fitFont(ctx, merchantName(), W - 120, 42, '700');
    ctx.fillText(merchantName(), W / 2, 262);
    ctx.fillStyle = '#8b95a7'; ctx.font = '400 22px "Segoe UI",Tahoma,Arial,sans-serif';
    ctx.fillText('كود التاجر', W / 2, 300);
    var codeRaw = String(S.code || '—');
    var codeTxt = codeRaw.length > 18 ? ('# ' + codeRaw.slice(0, 6) + '…' + codeRaw.slice(-6)) : ('# ' + codeRaw);
    ctx.fillStyle = '#c9d1dd';
    fitFont(ctx, codeTxt, W - 140, 24, '600');
    ctx.fillText(codeTxt, W / 2, 334);

    // المبلغ
    var amtTxt = nf(S.amount, 8) + ' ' + S.coin;
    ctx.fillStyle = '#e0a615';
    fitFont(ctx, amtTxt, W - 100, 96, '800');
    ctx.fillText(amtTxt, W / 2, 448);
    ctx.fillStyle = '#8b95a7'; ctx.font = '400 24px "Segoe UI",Tahoma,Arial,sans-serif';
    ctx.fillText('المبلغ المطلوب', W / 2, 486);

    // ملاحظة
    var note = String(S.note || '').trim();
    var qrTop = 560;
    if (note) {
      ctx.fillStyle = '#c9d1dd'; ctx.font = '400 26px "Segoe UI",Tahoma,Arial,sans-serif';
      var lines = wrapLines(ctx, note, W - 150, 2);
      for (var i = 0; i < lines.length; i++) ctx.fillText(lines[i], W / 2, 532 + i * 34);
      qrTop = 560 + lines.length * 34;
    }

    // QR
    var qr = drawQR(ctx, S.lastLink, (W - 420) / 2, qrTop, 420);

    ctx.fillStyle = '#f3f5f8'; ctx.font = '600 30px "Segoe UI",Tahoma,Arial,sans-serif';
    ctx.fillText('امسح الرمز بكاميرا الهاتف', W / 2, qrTop + 420 + 58);
    ctx.fillStyle = '#8b95a7'; ctx.font = '400 24px "Segoe UI",Tahoma,Arial,sans-serif';
    ctx.fillText('أو افتح الرابط — الدفع فوري ومباشر', W / 2, qrTop + 420 + 96);
    ctx.fillStyle = '#e0a615'; ctx.font = '600 24px "Segoe UI",Tahoma,Arial,sans-serif';
    ctx.fillText('Apex Pay • بدون رسوم شبكة', W / 2, H - 52);
    return canvas;
  }
  function canvasBlob(canvas) {
    return new Promise(function (resolve) {
      if (canvas.toBlob) canvas.toBlob(function (b) { resolve(b || null); }, 'image/png');
      else {
        try {
          var s = canvas.toDataURL('image/png'), bin = atob(s.split(',')[1]), arr = new Uint8Array(bin.length);
          for (var i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
          resolve(new Blob([arr], { type: 'image/png' }));
        } catch (e) { resolve(null); }
      }
    });
  }
  function buildShareBlob() {
    var url = S.lastLink || ''; if (!url) return Promise.resolve(null);
    try {
      var cv = document.createElement('canvas');
      drawShareCard(cv);
      return canvasBlob(cv);
    } catch (e) { return Promise.resolve(null); }
  }
  function showPrev(blob) {
    var img = $('sharePrev'); if (!img) return;
    try {
      if (S.prevUrl) { try { URL.revokeObjectURL(S.prevUrl); } catch (e) {} S.prevUrl = ''; }
      var u = URL.createObjectURL(blob); S.prevUrl = u; img.src = u;
      img.hidden = false;
    } catch (e) { /* لا يؤثّر على المشاركة */ }
  }
  function refreshCard() {
    var link = S.lastLink; if (!link) return Promise.resolve(null);
    return buildShareBlob().then(function (blob) {
      if (!blob || S.lastLink !== link) return blob;
      S.lastBlob = blob; showPrev(blob);
      return blob;
    }).catch(function () { return null; });
  }
  function downloadBlob(blob, name) {
    try {
      var u = URL.createObjectURL(blob);
      var a = document.createElement('a'); a.href = u; a.download = name || 'apex-pay-request.png';
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
      setTimeout(function () { try { URL.revokeObjectURL(u); } catch (e) {} }, 4000);
      return true;
    } catch (e) { return false; }
  }
  function shareText() {
    return 'طلب دفع ' + nf(S.amount, 8) + ' ' + S.coin + ' عبر Apex Pay' + (String(S.note || '').trim() ? ' — ' + String(S.note).trim() : '') + '\n' + S.lastLink;
  }
  function shareWithFallback(url, blob) {
    copy(url, 'تم نسخ رابط الدفع');
  }
  function shareCard() {
    var url = S.lastLink; if (!url) return;
    var start = function (blob) {
      S.lastBlob = blob;
      if (blob) showPrev(blob);
      var file = null;
      try { if (blob && window.File) file = new File([blob], 'apex-pay-' + (S.code || 'merchant') + '.png', { type: 'image/png' }); } catch (e) { file = null; }
      var canFiles = false;
      try { canFiles = !!(file && navigator.share && navigator.canShare && navigator.canShare({ files: [file] })); } catch (e) { canFiles = false; }
      if (canFiles) {
        navigator.share({ files: [file], title: 'طلب دفع Apex Pay', text: shareText() }).catch(function (e) {
          if (e && e.name === 'AbortError') return;
          if (blob) downloadBlob(blob, 'apex-pay-' + (S.code || 'merchant') + '.png');
          copy(url, 'تم تنزيل الصورة ونسخ الرابط');
        });
        return;
      }
      if (blob) downloadBlob(blob, 'apex-pay-' + (S.code || 'merchant') + '.png');
      if (navigator.share) { navigator.share({ title: 'طلب دفع Apex Pay', text: shareText(), url: url }).catch(function () {}); }
      copy(url, blob ? 'تم تنزيل الصورة ونسخ الرابط' : 'تم نسخ رابط الدفع');
    };
    if (S.lastBlob) { start(S.lastBlob); return; }
    refreshCard().then(function (blob) { start(blob); }).catch(function () { shareWithFallback(url, null); });
  }

  function make(silent) {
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
    refreshCard();
    try { $('linkBox').scrollIntoView({ behavior: 'smooth', block: 'nearest' }); } catch (e) {}
    if (!silent) toast('جاهز — الزبون يمسح الكود ويدفع', true);
  }

  function renderMe() {
    var u = S.user || {};
    var nm = merchantName();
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
    if (S.lastLink) refreshCard();
  }

  function init() {
    renderCoins(); renderForm();
    api('/api/auth/me').then(function (d) { if (d && (d.user || d.id)) { S.user = d.user || d; renderMe(); if (S.lastLink) refreshCard(); } }).catch(function () {});
    api('/api/wallet/me').then(applyMe).catch(function () {});
    $('coinSel').addEventListener('change', function () { S.coin = $('coinSel').value; if (S.lastLink) make(true); });
    $('amtInp').addEventListener('input', function () { S.amount = $('amtInp').value; renderForm(); });
    $('noteInp').addEventListener('input', function () { S.note = $('noteInp').value; });
    $('makeBtn').addEventListener('click', function () { make(false); });
    $('copyCode').addEventListener('click', function () { if (S.code) copy(S.code, 'تم نسخ كود المتجر'); });
    $('copyLink').addEventListener('click', function () { if (S.lastLink) copy(S.lastLink, 'تم نسخ رابط الدفع'); });
    $('shareLink').addEventListener('click', shareCard);
    var save = $('saveImg');
    if (save) save.addEventListener('click', function () {
      if (!S.lastLink) return;
      var doDl = function (blob) { if (blob && downloadBlob(blob, 'apex-pay-' + (S.code || 'merchant') + '.png')) toast('تم تنزيل صورة طلب الدفع', true); else toast('تعذّر التنزيل', false); };
      if (S.lastBlob) doDl(S.lastBlob); else refreshCard().then(doDl).catch(function () { toast('تعذّر التنزيل', false); });
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true }); else init();
  window.APEX_MERCHANT = { state: S, version: 'merchant-2', drawShareCard: drawShareCard, buildShareBlob: buildShareBlob };
})();
