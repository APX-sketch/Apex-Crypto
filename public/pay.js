/* Apex Pay — تحويل فوري بين أعضاء المنصة (بدون رسوم شبكة)
   يستخدم مسار المحفظة المعتمد: /api/wallet/withdraw (network = internal)
   والبحث عن المستلم عبر /api/pay/resolve (بريد / رقم حساب / كود APX). */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var SCALE = BigInt(100000000);
  var S = { balances: {}, locked: {}, code: '', user: null, to: null, toBusy: false, coin: 'USDT', amount: '', busy: false, requestKey: '', result: null, step: 'form', scanStream: null, scanTimer: null, invoice: false, invoiceCur: '' };

  var ERR = {
    invalid_query: 'أدخل بريداً إلكترونياً أو رقم حساب أو كود APX صحيحاً.',
    not_found: 'لا يوجد حساب بهذا المعرف.',
    self_recipient: 'لا يمكنك التحويل إلى حسابك.',
    recipient_not_verified: 'حساب المستلم غير موثّق بعد.',
    recipient_unavailable: 'حساب المستلم غير متاح حالياً.',
    invalid_recipient: 'المستلم غير صالح أو حسابه غير موثّق.',
    insufficient_balance: 'الرصيد المتاح غير كافٍ.',
    invalid_amount: 'أدخل مبلغاً صحيحاً (حتى 8 منازل عشرية).',
    amount_too_small: 'المبلغ صغير جداً بعد الرسوم.',
    account_not_approved: 'أكمل توثيق حسابك أولاً.',
    second_factor_invalid: 'كلمة السر غير صحيحة.',
    second_factor_locked: 'محاولات خاطئة كثيرة — حاول بعد 5 دقائق.',
    account_restricted: 'الحساب مقيّد حالياً.',
    balance_frozen: 'الحساب مجمّد.',
    unauthorized: 'انتهت الجلسة — سجّل الدخول من جديد.',
    session_revoked: 'انتهت الجلسة — سجّل الدخول من جديد.',
    idempotency_conflict: 'أعد المحاولة بمبلغ جديد.',
    wallet_reconciliation_required: 'الخدمة غير متاحة مؤقتاً. حاول بعد قليل.',
    wallet_storage_unavailable: 'الخدمة غير متاحة مؤقتاً. حاول بعد قليل.',
    withdraw_storage_read_only: 'التحويل غير متاح مؤقتاً.',
    withdraw_database_unavailable: 'التحويل غير متاح مؤقتاً.',
    pay_unavailable: 'الخدمة غير متاحة مؤقتاً. حاول بعد قليل.'
  };
  function msgOf(e) { return (e && (ERR[e.code] || ERR[e.message])) || (e && e.message) || 'تعذّر إتمام العملية.'; }
  function tok() { try { var s = JSON.parse(localStorage.getItem('skygo_session') || '{}') || {}; return s.token || localStorage.getItem('apex_token') || ''; } catch (e) { return localStorage.getItem('apex_token') || ''; } }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; }); }
  function nf(n, d) { var x = Number(n); if (!isFinite(x)) return '0'; return x.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: d == null ? 8 : d }); }
  function units(v) { var s = String(v).trim(); if (!/^\d{1,13}(\.\d{1,8})?$/.test(s)) return null; var p = s.split('.'); return BigInt(p[0]) * SCALE + BigInt(((p[1] || '') + '00000000').slice(0, 8)); }
  function dec(u) { var s = u.toString().padStart(9, '0'); var i = s.slice(0, s.length - 8), f = s.slice(-8).replace(/0+$/, ''); return f ? i + '.' + f : i; }
  function feeOf(u) { return (u + 199n) / 200n; }
  function shortCode(c) { c = String(c || ''); return c.length > 18 ? c.slice(0, 9) + '…' + c.slice(-6) : c; }
  function uuid() { try { if (window.crypto && crypto.randomUUID) return crypto.randomUUID(); } catch (e) {} var b = new Uint8Array(16); try { crypto.getRandomValues(b); } catch (e) {} return 'pay-' + Array.prototype.map.call(b, function (x) { return ('0' + x.toString(16)).slice(-2); }).join('') + '-' + Date.now(); }

  function toast(m, ok) { var t = $('toast'); if (!t) return; t.textContent = m; t.className = 'toast show ' + (ok ? 'ok' : 'err'); clearTimeout(toast._t); toast._t = setTimeout(function () { t.className = 'toast'; }, 3200); }
  function showErr(id, m) { var el = $(id); if (!el) return; if (!m) { el.hidden = true; el.textContent = ''; return; } el.textContent = m; el.hidden = false; }

  function api(path, opts) {
    opts = opts || {};
    var h = { Accept: 'application/json' };
    var t = tok(); if (t) h.Authorization = 'Bearer ' + t;
    if (opts.body) h['Content-Type'] = 'application/json';
    var ctl = new AbortController(), timer = setTimeout(function () { ctl.abort(); }, 20000);
    return fetch(path, { method: opts.method || 'GET', headers: h, credentials: 'same-origin', cache: 'no-store', body: opts.body, signal: ctl.signal })
      .then(function (r) { return r.json().catch(function () { return null; }).then(function (d) { return { status: r.status, ok: r.ok, d: d || {} }; }); })
      .then(function (res) {
        clearTimeout(timer);
        if (!res.ok) { var e = { code: res.d.error || ('http_' + res.status) }; if (res.status >= 500) e.uncertain = true; throw e; }
        return res.d;
      })
      .catch(function (e) {
        clearTimeout(timer);
        if (e && (e.code || e.uncertain)) throw e;
        if (e && e.name === 'AbortError') throw { uncertain: true, message: 'انتهت مهلة الاتصال.' };
        throw { uncertain: true, message: 'تعذّر الاتصال بالخادم.' };
      });
  }

  function balOf(c) { return Math.max(0, Number(S.balances[c] || 0) - Number(S.locked[c] || 0)); }

  /* ---------- بطاقتي ---------- */
  function renderMe() {
    var u = S.user || {};
    var nm = String(u.name || u.username || u.email || '').trim() || 'حسابي';
    $('meName').textContent = nm;
    $('meAv').textContent = (nm.charAt(0) || 'A').toUpperCase();
    $('meId').textContent = 'ID ' + (u.id || '—');
    $('meCode').textContent = S.code || '—';
    var box = $('qrBox'); box.innerHTML = '';
    if (S.code && window.ApexQR && window.ApexQR.svg) {
      try {
        var payload = location.origin + '/pay.html?to=' + encodeURIComponent(S.code);
        box.innerHTML = window.ApexQR.svg(payload, { size: 180, dark: '#0b0e11', light: '#ffffff' });
      } catch (e) {}
    }
  }

  /* ---------- العملات والمبالغ ---------- */
  function coinList() {
    var out = ['USDT', 'APX'];
    if (S.invoiceCur && out.indexOf(S.invoiceCur) < 0) out.push(S.invoiceCur);
    Object.keys(S.balances || {}).forEach(function (c) {
      if (/^[A-Z0-9]{2,12}$/.test(c) && Number(S.balances[c]) > 0 && out.indexOf(c) < 0) out.push(c);
    });
    return out;
  }
  function renderCoins() {
    var sel = $('coinSel'); var list = coinList();
    if (list.indexOf(S.coin) < 0) S.coin = list[0];
    sel.innerHTML = list.map(function (c) {
      return '<option value="' + esc(c) + '"' + (c === S.coin ? ' selected' : '') + '>' + esc(c) + ' — المتاح ' + nf(balOf(c), 8) + '</option>';
    }).join('');
    sel.disabled = !!S.invoiceCur;
  }
  function amtInfo() {
    var u = units(S.amount); if (u === null || u <= 0n) return null;
    var fee = feeOf(u); var net = u - fee; if (net <= 0n) return null;
    var balUnits = units(dec(BigInt(Math.floor(balOf(S.coin) * 1e8 + 1e-6))));
    return { u: u, fee: fee, net: net, over: balUnits !== null && u > balUnits };
  }
  function renderForm() {
    var info = amtInfo();
    $('availVal').textContent = nf(balOf(S.coin), 8) + ' ' + S.coin;
    $('feeVal').textContent = info ? (dec(info.fee) + ' ' + S.coin) : '—';
    $('netVal').textContent = info ? (dec(info.net) + ' ' + S.coin) : '—';
    $('nextBtn').disabled = !(S.to && info && !info.over);
    $('maxBtn').disabled = !!S.invoice;
    if (info && info.over) showErr('sendErr', S.invoice ? 'رصيدك لا يكفي لهذا المبلغ — اشترِ ' + S.coin + ' من المحفظة ثم ارجع لهذه الصفحة.' : 'المبلغ أكبر من الرصيد المتاح.'); else showErr('sendErr', '');
    maybeAutoReview();
  }

  /* ---------- المستلم ---------- */
  function renderRcp() {
    var box = $('rcp');
    if (!S.to) { box.hidden = true; return; }
    box.hidden = false;
    $('rcpAv').textContent = (String(S.to.name || '?').charAt(0) || '?').toUpperCase();
    $('rcpName').textContent = S.to.name || 'مستخدم';
    $('rcpMeta').textContent = 'ID ' + S.to.id + ' · ' + shortCode(S.to.code);
  }
  function resolveTo(q) {
    q = String(q || '').trim();
    if (!q) { showErr('toErr', ''); return; }
    if (S.toBusy) return;
    S.toBusy = true; showErr('toErr', '');
    api('/api/pay/resolve?q=' + encodeURIComponent(q))
      .then(function (d) {
        if (!d || d.ok !== true || !d.user) throw { code: 'not_found' };
        S.to = d.user; renderRcp(); renderForm();
        if (S.invoice) $('invName').textContent = 'الدفع إلى: ' + (S.to.name || 'تاجر');
        maybeAutoReview();
      })
      .catch(function (e) {
        S.to = null; renderRcp(); renderForm();
        if (S.invoice) $('invName').textContent = 'تاجر غير معروف';
        showErr('toErr', msgOf(e));
      })
      .then(function () { S.toBusy = false; });
  }

  /* ---------- الخطوات ---------- */
  function confirmLabel() { return S.invoice ? 'ادفع الآن' : 'تأكيد التحويل'; }
  function maybeAutoReview() {
    if (!S.invoice || S.step !== 'form' || S.autoBusy) return;
    var info = amtInfo();
    if (!S.to || !info || info.over) return;
    S.autoBusy = true;
    try { toReview(); } finally { S.autoBusy = false; }
  }
  function setStep(step) {
    S.step = step;
    $('meCard').hidden = step === 'done' || !!S.invoice;
    $('sendCard').hidden = step !== 'form';
    $('reviewCard').hidden = step !== 'review';
    $('doneCard').hidden = step !== 'done';
    try { window.scrollTo(0, 0); } catch (e) {}
  }
  function toReview() {
    var info = amtInfo(); if (!S.to || !info || info.over) return;
    S.requestKey = uuid();
    $('rvName').textContent = S.to.name || '';
    $('rvCode').textContent = S.to.code || '';
    $('rvCoin').textContent = S.coin;
    $('rvAmt').textContent = dec(info.u) + ' ' + S.coin;
    $('rvFee').textContent = dec(info.fee) + ' ' + S.coin;
    $('rvNet').textContent = dec(info.net) + ' ' + S.coin;
    var rt = $('rvTitle'); if (rt) rt.textContent = S.invoice ? 'الدفع للتاجر — جاهز' : 'تأكيد التحويل';
    var nr = $('rvNoteRow'), nv = String(S.invoiceNote || '').trim();
    if (nr) { if (S.invoice && nv) { $('rvNoteVal').textContent = nv; nr.hidden = false; } else nr.hidden = true; }
    var pl = $('passLbl'); if (pl) pl.textContent = S.invoice ? 'اكتب كلمة سر المنصة واضغط «ادفع الآن»' : 'كلمة سر المنصة';
    var bb = $('backBtn'); if (bb) bb.hidden = !!S.invoice;
    $('confirmBtn').textContent = confirmLabel();
    $('passInp').value = ''; showErr('rvErr', '');
    $('confirmBtn').disabled = true;
    setStep('review');
    try { var lb = document.querySelector('label[for="passInp"]'); if (lb && S.invoice && !lb._focused) { lb._focused = true; try { $('passInp').focus({ preventScroll: true }); } catch (e) {} } } catch (e) {}
  }
  function confirm() {
    if (S.busy || S.step !== 'review') return;
    var pass = $('passInp').value;
    if (!pass) return;
    S.busy = true; showErr('rvErr', '');
    $('confirmBtn').disabled = true; $('confirmBtn').textContent = S.invoice ? 'جارٍ الدفع...' : 'جارٍ التحويل...';
    api('/api/wallet/withdraw', {
      method: 'POST',
      body: JSON.stringify({ currency: S.coin, amount: S.amount, address: S.to.code, network: 'internal', requestKey: S.requestKey, proof: { type: 'password', password: pass } })
    })
      .then(function (d) {
        S.result = d || {};
        showDone();
        toast('تم التحويل بنجاح', true);
      })
      .catch(function (e) {
        showErr('rvErr', msgOf(e));
        if (e && e.uncertain) { try { checkOp(); } catch (_) {} }
      })
      .then(function () { S.busy = false; $('confirmBtn').textContent = confirmLabel(); $('confirmBtn').disabled = !$('passInp').value; });
  }
  function checkOp() {
    api('/api/wallet/operation?requestKey=' + encodeURIComponent(S.requestKey))
      .then(function (d) {
        var op = d && (d.operation || d);
        if (op && op.status === 'committed') { S.result = op.result || op; showDone(); }
      }).catch(function () {});
  }
  function showDone() {
    var r = S.result || {};
    var cur = r.currency || S.coin;
    var net = Number(r.netAmount != null ? r.netAmount : r.receive || 0);
    $('dnAmt').textContent = nf(net, 8) + ' ' + cur;
    $('dnTo').textContent = 'أُرسل إلى ' + (S.to && S.to.name ? S.to.name : shortCode(r.address || (S.to && S.to.code) || ''));
    $('dnGross').textContent = nf(r.amount != null ? r.amount : S.amount, 8) + ' ' + cur;
    $('dnFee').textContent = nf(r.fee != null ? r.fee : 0, 8) + ' ' + (r.feeCurrency || cur);
    $('dnNet').textContent = nf(net, 8) + ' ' + cur;
    $('dnRef').textContent = String(r.requestKey || S.requestKey || '').slice(0, 12);
    $('dnTime').textContent = new Date().toLocaleString('ar', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    setStep('done');
    refreshMe();
  }
  function again() {
    if (S.invoice) { location.reload(); return; }
    S.to = null; S.amount = ''; S.requestKey = ''; S.result = null;
    $('toInp').value = ''; $('amtInp').value = ''; $('rcp').hidden = true; showErr('toErr', ''); showErr('sendErr', '');
    renderForm(); setStep('form');
  }

  /* ---------- QR ---------- */
  function parseQr(text) {
    var t = String(text || '').trim();
    if (!t) return '';
    try {
      var i = t.indexOf('?');
      if (i >= 0) { var u = new URLSearchParams(t.slice(i + 1)); var v = u.get('to'); if (v) return v.trim(); }
    } catch (e) {}
    return t;
  }
  function stopScan() {
    try { if (S.scanTimer) clearInterval(S.scanTimer); } catch (e) {}
    S.scanTimer = null;
    try { if (S.scanStream) S.scanStream.getTracks().forEach(function (tr) { tr.stop(); }); } catch (e) {}
    S.scanStream = null;
    $('scanOv').hidden = true;
    document.body.classList.remove('lock');
  }
  function startScan() {
    if (!('BarcodeDetector' in window) || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      toast('مسح QR غير مدعوم في هذا المتصفح — أدخل الكود يدوياً', false);
      return;
    }
    $('scanOv').hidden = false; document.body.classList.add('lock');
    $('scanNote').textContent = 'وجّه الكاميرا نحو كود QR الخاص بالمستلم.';
    navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false })
      .then(function (stream) {
        S.scanStream = stream;
        var v = $('scanVideo'); v.srcObject = stream;
        try { v.setAttribute('playsinline', ''); } catch (e) {}
        v.play().catch(function () {});
        var det = new window.BarcodeDetector({ formats: ['qr_code'] });
        S.scanTimer = setInterval(function () {
          det.detect(v).then(function (codes) {
            if (!codes || !codes.length) return;
            var val = parseQr(codes[0].rawValue);
            if (!val) return;
            stopScan();
            $('toInp').value = val;
            resolveTo(val);
          }).catch(function () {});
        }, 350);
      })
      .catch(function () { stopScan(); toast('تعذّر فتح الكاميرا', false); });
  }

  /* ---------- طلب دفع لتاجر: pay.html?to=CODE&amount=25&currency=USDT&note=... ---------- */
  function setupInvoice() {
    var q;
    try { q = new URLSearchParams(location.search); } catch (e) { return; }
    var to = (q.get('to') || '').trim();
    if (!to) return;
    var amt = (q.get('amount') || '').trim();
    var cur = (q.get('currency') || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    var note = (q.get('note') || '').trim().slice(0, 80);
    $('toInp').value = to;
    if (cur && /^[A-Z0-9]{2,12}$/.test(cur)) { S.invoiceCur = cur; S.coin = cur; }
    if (amt && /^\d{1,13}(\.\d{1,8})?$/.test(amt)) { S.amount = amt; $('amtInp').value = amt; $('amtInp').readOnly = true; }
    S.invoiceNote = note;
    if (amt || note) {
      S.invoice = true;
      var qb = $('invQrBox');
      if (qb && window.ApexQR && window.ApexQR.svg) {
        try { qb.innerHTML = window.ApexQR.svg(location.href, { size: 112, dark: '#0b0e11', light: '#ffffff', quiet: 2 }); qb.hidden = false; } catch (e) {}
      }
      $('invCard').hidden = false;
      $('invAmt').textContent = amt ? (amt + (cur ? ' ' + cur : '')) : '—';
      $('invName').textContent = 'جارٍ التحقق من التاجر...';
      if (note) { $('invNote').textContent = note; $('invNote').hidden = false; }
      var sub = document.querySelector('.ttl span'); if (sub) sub.textContent = 'دفع مباشر لتاجر عبر Apex Pay';
      $('nextBtn').textContent = 'متابعة الدفع';
      $('meCard').hidden = true;
      var ml = $('mreqLink'); if (ml) ml.hidden = true;
      var mt = $('mreqTop'); if (mt) mt.hidden = true;
    }
    renderCoins(); renderForm();
    resolveTo(to);
  }

  /* ---------- تحميل البيانات ---------- */
  function applyMe(d) {
    if (!d || d.ok !== true) return;
    S.balances = d.balances || {}; S.locked = d.locked || {};
    if (d.depositAddress) S.code = String(d.depositAddress);
    renderMe(); renderCoins(); renderForm(); maybeAutoReview();
  }
  function refreshMe() {
    return api('/api/wallet/me').then(applyMe).catch(function () {});
  }

  function init() {
    renderCoins(); renderForm(); setStep('form');
    api('/api/auth/me').then(function (d) { if (d && d.ok !== false && (d.user || d.id)) { S.user = d.user || d; renderMe(); } }).catch(function () {});
    refreshMe();

    var tmr = null;
    $('toInp').addEventListener('input', function () {
      clearTimeout(tmr);
      var v = $('toInp').value.trim();
      if (S.to) { S.to = null; renderRcp(); renderForm(); }
      showErr('toErr', '');
      if (!v) return;
      tmr = setTimeout(function () { resolveTo(v); }, 600);
    });
    $('toInp').addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); resolveTo($('toInp').value); } });
    $('toInp').addEventListener('blur', function () { if (!S.to && $('toInp').value.trim()) resolveTo($('toInp').value); });
    $('rcpClear').addEventListener('click', function () { S.to = null; $('toInp').value = ''; renderRcp(); renderForm(); });
    $('coinSel').addEventListener('change', function () { S.coin = $('coinSel').value; renderForm(); maybeAutoReview(); });
    $('amtInp').addEventListener('input', function () { S.amount = $('amtInp').value; renderForm(); });
    $('maxBtn').addEventListener('click', function () { S.amount = dec(BigInt(Math.floor(balOf(S.coin) * 1e8 + 1e-6))); $('amtInp').value = S.amount; renderForm(); });
    $('nextBtn').addEventListener('click', toReview);
    $('backBtn').addEventListener('click', function () { setStep('form'); });
    $('passInp').addEventListener('input', function () { $('confirmBtn').disabled = !$('passInp').value || S.busy; });
    $('passInp').addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); confirm(); } });
    $('eyePass').addEventListener('click', function () { var p = $('passInp'); var show = p.type === 'password'; p.type = show ? 'text' : 'password'; $('eyePass').textContent = show ? 'إخفاء' : 'إظهار'; });
    $('confirmBtn').addEventListener('click', confirm);
    $('againBtn').addEventListener('click', again);
    $('scanBtn').addEventListener('click', startScan);
    $('scanClose').addEventListener('click', stopScan);
    $('copyBtn').addEventListener('click', function () {
      var c = S.code || ''; if (!c) return;
      var ok = function () { toast('تم نسخ كود الدفع', true); };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(c).then(ok).catch(function () { toast('تعذّر النسخ', false); });
      else { try { var ta = document.createElement('textarea'); ta.value = c; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); document.body.removeChild(ta); ok(); } catch (e) { toast('تعذّر النسخ', false); } }
    });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !$('scanOv').hidden) stopScan(); });

    setupInvoice();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true }); else init();
  window.APEX_PAY = { state: S, version: 'pay-4', maybeAutoReview: maybeAutoReview };
})();
