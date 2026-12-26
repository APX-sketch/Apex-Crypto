/* Apex wallet — تحويل محفظة إلى محفظة (حساب ← حساب) عبر كود APX أو رمز QR.
   يستخدم مسارات الخادم المعتمدة: /api/wallet/me + /api/wallet/withdraw (شبكة internal)
   مع تأكيد الهوية ببصمة الإصبع (مفتاح دخول WebAuthn) أو بكلمة سر المنصة — بدون رمز بريد. */
(function () {
  'use strict';
  if (window.__apexWalletTransfer) return;
  window.__apexWalletTransfer = true;

  var SCALE = 100000000n;
  var CODE_RE = /^APX[a-f0-9]{32}$/i;
  var S = { open: false, tab: 'send', step: 'send', to: '', coin: 'USDT', amount: '', busy: false, me: null, meErr: '', meLoading: false,
    requestKey: '', password: '', showPass: false, proofMethod: 'password', error: '', info: '', result: null, uncertain: false,
    tokenSwapped: false, scanning: false, scanError: '', scanStream: null, scanTimer: null,
    fpAuto: false, fpAutoRun: false, fpEnrollBusy: false };

  var ERR = {
    otp_cooldown: 'انتظر دقيقة قبل طلب رمز جديد.', otp_invalid: 'رمز التأكيد غير صحيح.', otp_expired: 'انتهت صلاحية الرمز — اطلب رمزاً جديداً.',
    otp_attempts_exceeded: 'تجاوزت عدد المحاولات — اطلب رمزاً جديداً.', mail_unavailable: 'تعذّر إرسال الرمز إلى بريدك. حاول لاحقاً.',
    second_factor_invalid: 'لم يكتمل التحقق: كلمة سر المنصة أو بصمة الإصبع غير صحيحة. حاول مجدداً.', second_factor_locked: 'محاولات تأكيد خاطئة كثيرة — انتظر 5 دقائق ثم حاول.',
    passkey_not_found: 'بصمة الإصبع غير مفعّلة على هذا الجهاز بعد.', passkey_challenge_expired: 'انتهت مهلة التحقق — أعد المحاولة.', passkey_verification_failed: 'لم يتحقق السيرفر من بصمة الإصبع — أعد المحاولة.',
    passkey_not_supported: 'المتصفح أو الجهاز لا يدعم بصمة الإصبع.', passkey_limit: 'وصل حسابك إلى الحد الأقصى من مفاتيح الدخول.',
    passkey_origin_invalid: 'إعدادات البصمة على السيرفر تحتاج ضبط النطاق.', passkey_dependency_missing: 'خدمة البصمة غير مفعّلة على السيرفر حالياً.',
    passkey_storage_unavailable: 'تعذّر حفظ مفتاح البصمة على السيرفر.', passkey_config_invalid: 'إعداد نطاق البصمة على السيرفر غير صحيح.',
    passkey_timeout: 'انتهت مهلة الاتصال بالسيرفر — أعد المحاولة.', passkey_bad_response: 'رد غير صالح من السيرفر.', passkey_https_required: 'البصمة تحتاج اتصالاً آمناً HTTPS.',
    otp_login_required: 'هذا الحساب يتطلب تسجيل دخول بالبريد.',
    insufficient_balance: 'الرصيد المتاح غير كافٍ.', invalid_recipient: 'الكود غير صحيح أو أنه كود حسابك أنت.',
    recipient_restricted: 'لا يمكن التحويل إلى هذا الحساب حالياً.', account_restricted: 'العملية غير متاحة لحسابك.',
    account_not_approved: 'أكمل توثيق حسابك أولاً.', bad_address: 'كود المستلم غير صحيح.', invalid_amount: 'أدخل مبلغاً صحيحاً (حتى 8 منازل عشرية).',
    amount_too_small: 'المبلغ أقل من الحد الأدنى.', unsupported_currency: 'هذه العملة غير متاحة للتحويل.',
    idempotency_conflict: 'تفاصيل العملية تغيّرت — أعد المحاولة.', too_many_requests: 'طلبات كثيرة — انتظر قليلاً ثم حاول مجدداً.',
    wallet_storage_unavailable: 'الخدمة غير متاحة مؤقتاً. حاول بعد قليل.', withdraw_storage_read_only: 'التحويل غير متاح مؤقتاً.',
    withdraw_database_unavailable: 'التحويل غير متاح مؤقتاً.', balance_frozen: 'الحساب مجمّد.', unauthorized: 'انتهت الجلسة. سجّل الدخول من جديد.',
    price_unavailable: 'السعر غير متاح الآن.', wallet_operation_in_progress: 'هناك عملية قيد التنفيذ — انتظر قليلاً ثم حدّث الصفحة.',
    session_revoked: 'انتهت الجلسة. سجّل الدخول من جديد.', session_changed: 'تغيّرت الجلسة — أعد تحميل الصفحة.', unsupported_network: 'شبكة غير مدعومة.'
  };
  function msg(e) { return (e && (ERR[e.code] || ERR[e.message])) || (e && e.message) || 'تعذّر إتمام العملية.'; }

  function tok() { try { var s = JSON.parse(localStorage.getItem('skygo_session') || '{}') || {}; return s.token || localStorage.getItem('apex_token') || ''; } catch (_) { return localStorage.getItem('apex_token') || ''; } }
  function japi(path, body) {
    var t = tok(); if (!t) return Promise.reject({ code: 'unauthorized' });
    var ctl = new AbortController(), timer = setTimeout(function () { ctl.abort(); }, 20000);
    return fetch(path, { method: body ? 'POST' : 'GET', cache: 'no-store', signal: ctl.signal,
      headers: Object.assign({ Accept: 'application/json', Authorization: 'Bearer ' + t }, body ? { 'Content-Type': 'application/json' } : {}),
      body: body ? JSON.stringify(body) : undefined })
      .then(function (r) { return r.json().catch(function () { throw { uncertain: true, message: 'تعذّر تأكيد نتيجة العملية.' }; }).then(function (d) {
        if (!r.ok || d.ok !== true) { var er = { code: d.error || ('http_' + r.status), uncertain: r.status >= 500 }; throw er; }
        return d;
      }); })
      .catch(function (e) { if (e && e.code) throw e; if (e && e.name === 'AbortError') throw { uncertain: true, message: 'انتهت مهلة الاتصال.' }; if (e && e.uncertain) throw e; throw { uncertain: true, message: 'تعذّر الاتصال بالخادم.' }; })
      .finally(function () { clearTimeout(timer); });
  }

  function sum() { return window.WALLET_SUMMARY || null; }
  function balOf(c) { var s = sum(); if (!s || !s.balances) return 0; return Math.max(0, Number(s.balances[c] || 0) - Number((s.locked || {})[c] || 0)); }
  function pxOf(c) { var s = sum(); var p = s && s.prices && s.prices[c] ? Number(s.prices[c].price) : NaN; return Number.isFinite(p) && p > 0 ? p : null; }
  function availUnits(c) { var b = balOf(c); if (!(b > 0)) return 0n; return BigInt(Math.floor(b * 1e8 + 1e-6)); }
  function heldCoins() {
    var s = sum(); if (!s || !s.balances) return ['USDT'];
    var list = Object.keys(s.balances).filter(function (c) { return Number(s.balances[c]) > 0 && /^[A-Z0-9]{2,12}$/.test(c); });
    list.sort(function (a, b) { return (balOf(b) * (pxOf(b) || 0)) - (balOf(a) * (pxOf(a) || 0)); });
    return list.length ? list : ['USDT'];
  }

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; }); }
  function nf(n, d) { var x = Number(n); if (!isFinite(x)) return '0'; return x.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: d == null ? 8 : d }); }
  function units(v) { /* "12.5" -> BigInt(1e8) */ var s = String(v).trim(); if (!/^\d{1,13}(\.\d{1,8})?$/.test(s)) return null; var p = s.split('.'); return BigInt(p[0]) * SCALE + BigInt(((p[1] || '') + '00000000').slice(0, 8)); }
  function decOf(u) { var s = u.toString().padStart(9, '0'); var i = s.slice(0, s.length - 8), f = s.slice(-8).replace(/0+$/, ''); return f ? i + '.' + f : i; }
  function feeOf(u) { return (u + 199n) / 200n; }
  function shortCode(c) { c = String(c || ''); return c.length > 18 ? c.slice(0, 9) + '…' + c.slice(-6) : c; }
  function nowTime(t) { try { return new Date(t || Date.now()).toLocaleString('ar', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }); } catch (_) { return ''; } }
  function uuid() { if (window.crypto && crypto.randomUUID) return crypto.randomUUID(); var b = new Uint8Array(16); (crypto.getRandomValues ? crypto.getRandomValues(b) : 0); return 'w2w-' + Array.prototype.map.call(b, function (x) { return ('0' + x.toString(16)).slice(-2); }).join(''); }

  /* ---------- تأكيد الهوية: بصمة الإصبع (WebAuthn) أو كلمة سر المنصة ---------- */
  function b64uBuf(s) { s = String(s).replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; var bin = atob(s), u = new Uint8Array(bin.length); for (var i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u.buffer; }
  function bufB64u(buf) { var u = new Uint8Array(buf), s = ''; for (var i = 0; i < u.length; i++) s += String.fromCharCode(u[i]); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
  function pkDevice() { try { var d = JSON.parse(localStorage.getItem('apex_passkey_device') || 'null'); return d && d.id ? d : null; } catch (_) { return null; } }
  function pkSupported() { return !!(window.isSecureContext && window.PublicKeyCredential && navigator.credentials && typeof navigator.credentials.get === 'function'); }
  function pkReady() { return pkSupported() && !!pkDevice(); }
  function pkOptions(raw) {
    if (!raw || typeof raw.challenge !== 'string') throw { code: 'passkey_bad_response' };
    var o = Object.assign({}, raw); o.challenge = b64uBuf(raw.challenge); o.timeout = raw.timeout || 60000;
    if (o.allowCredentials) o.allowCredentials = o.allowCredentials.map(function (c) { return Object.assign({}, c, { id: b64uBuf(c.id) }); });
    return o;
  }
  function pkSerialize(c) {
    var r = c.response;
    return { id: c.id, rawId: bufB64u(c.rawId), type: c.type, clientExtensionResults: (c.getClientExtensionResults ? c.getClientExtensionResults() : {}),
      response: { clientDataJSON: bufB64u(r.clientDataJSON), authenticatorData: bufB64u(r.authenticatorData), signature: bufB64u(r.signature), userHandle: r.userHandle ? bufB64u(r.userHandle) : null } };
  }
  function pkApi(path, body) {
    var ctl = new AbortController(), timer = setTimeout(function () { ctl.abort(); }, 15000);
    return fetch('/api/auth/passkeys/' + path, { method: 'POST', cache: 'no-store', credentials: 'same-origin', signal: ctl.signal,
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body || {}) })
      .then(function (r) { return r.json().catch(function () { return null; }).then(function (d) { if (!r.ok || !d || d.ok !== true) throw { code: (d && d.error) || ('passkey_http_' + r.status) }; return d; }); })
      .catch(function (e) { if (e && e.code) throw e; if (e && e.name === 'AbortError') throw { code: 'passkey_timeout' }; throw e; })
      .finally(function () { clearTimeout(timer); });
  }
  function saveNewToken(d) {
    var t = d && (d.token || (d.session && d.session.token)); if (!t) throw { code: 'passkey_bad_response' };
    try {
      var s = {}; try { s = JSON.parse(localStorage.getItem('skygo_session') || '{}') || {}; } catch (_) {}
      s.token = t;
      if (d.user) ['id', 'email', 'name', 'username', 'status'].forEach(function (k) { if (d.user[k] != null) s[k] = d.user[k]; });
      localStorage.setItem('skygo_session', JSON.stringify(s)); localStorage.setItem('apex_token', t);
    } catch (_) {}
    S.tokenSwapped = true;
    /* تثبيت كوكي الصفحات على التوكن الجديد: تأكيد البصمة يُصدر جلسة جديدة،
       وبدون تحديث الكوكي تطلع الصفحة «تسجيل دخول» بعد التحويل. */
    try {
      fetch('/api/auth/session/cookie', { method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: { Accept: 'application/json', Authorization: 'Bearer ' + t } }).catch(function () {});
    } catch (_) {}
    return t;
  }
  // تحقق فعلي بمفتاح الدخول على الجهاز (بصمة/وجه/قفل) — يعطي جلسة جديدة موقّعة يتحقق منها السيرفر وقت التحويل
  function pkAssert() {
    var dev = pkDevice(); if (!dev || !dev.id) return Promise.reject({ code: 'passkey_not_found' });
    if (!pkSupported()) return Promise.reject({ code: window.isSecureContext ? 'passkey_not_found' : 'passkey_https_required' });
    return pkApi('login/options', { credentialId: dev.id }).then(function (d) {
      var opts = pkOptions(d.options);
      return navigator.credentials.get({ publicKey: opts }).then(function (cred) {
        if (!cred) throw { name: 'NotAllowedError' };
        return pkApi('login/verify', { ticket: d.ticket, credential: pkSerialize(cred) });
      });
    }).then(saveNewToken);
  }
  function pkPossible() { return !!(window.isSecureContext && window.PublicKeyCredential && navigator.credentials && typeof navigator.credentials.create === 'function'); }
  function pkAuthApi(path, body) {
    var t = tok(); if (!t) return Promise.reject({ code: 'unauthorized' });
    var ctl = new AbortController(), timer = setTimeout(function () { ctl.abort(); }, 15000);
    return fetch('/api/auth/passkeys/' + path, { method: 'POST', cache: 'no-store', credentials: 'same-origin', signal: ctl.signal,
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: 'Bearer ' + t }, body: JSON.stringify(body || {}) })
      .then(function (r) { return r.json().catch(function () { return null; }).then(function (d) { if (!r.ok || !d || d.ok !== true) throw { code: (d && d.error) || ('passkey_http_' + r.status) }; return d; }); })
      .catch(function (e) { if (e && e.code) throw e; if (e && e.name === 'AbortError') throw { code: 'passkey_timeout' }; throw e; })
      .finally(function () { clearTimeout(timer); });
  }
  function pkRegOptions(raw) {
    if (!raw || typeof raw.challenge !== 'string') throw { code: 'passkey_bad_response' };
    var o = Object.assign({}, raw); o.challenge = b64uBuf(raw.challenge); o.timeout = raw.timeout || 60000;
    if (o.user) o.user = Object.assign({}, o.user, { id: b64uBuf(o.user.id) });
    ['allowCredentials', 'excludeCredentials'].forEach(function (k) { if (o[k]) o[k] = o[k].map(function (c) { return Object.assign({}, c, { id: b64uBuf(c.id) }); }); });
    return o;
  }
  function pkSerializeReg(c) {
    var r = c.response, out = { id: c.id, rawId: bufB64u(c.rawId), type: c.type, clientExtensionResults: (c.getClientExtensionResults ? c.getClientExtensionResults() : {}),
      response: { clientDataJSON: bufB64u(r.clientDataJSON), attestationObject: bufB64u(r.attestationObject) } };
    try { if (r.getTransports) out.response.transports = r.getTransports(); } catch (_) {}
    if (c.authenticatorAttachment) out.authenticatorAttachment = c.authenticatorAttachment;
    return out;
  }
  /* تفعيل بصمة الإصبع على هذا الجهاز من داخل شاشة التحويل: تسجيل مفتاح دخول حقيقي يُعتمد من السيرفر */
  function pkEnroll() {
    if (!pkPossible()) return Promise.reject({ code: window.isSecureContext ? 'passkey_not_supported' : 'passkey_https_required' });
    return pkAuthApi('register/options', {}).then(function (d) {
      return navigator.credentials.create({ publicKey: pkRegOptions(d.options) }).then(function (cred) {
        if (!cred) throw { name: 'NotAllowedError' };
        return pkAuthApi('register/verify', { ticket: d.ticket, credential: pkSerializeReg(cred) });
      });
    }).then(function (res) {
      if (!res || typeof res.credentialId !== 'string' || !res.credentialId) throw { code: 'passkey_bad_response' };
      var em = ''; try { var s = JSON.parse(localStorage.getItem('skygo_session') || '{}') || {}; em = String(s.email || '').toLowerCase(); } catch (_) {}
      try { localStorage.setItem('apex_passkey_device', JSON.stringify({ id: res.credentialId, email: em })); localStorage.setItem('apex_bio', '1'); } catch (_) {}
      return res.credentialId;
    });
  }
  function pkErrMsg(e) {
    if (e && e.name === 'NotAllowedError') return 'لم يكتمل التحقق ببصمة الإصبع — أعد المحاولة أو استخدم كلمة سر المنصة.';
    if (e && e.name === 'AbortError') return 'انتهت مهلة التحقق ببصمة الإصبع — أعد المحاولة.';
    if (e && e.name === 'InvalidStateError') return 'هذا الجهاز مسجّل مسبقاً — أعد المحاولة أو استخدم كلمة سر المنصة.';
    if (e && (e.name === 'NotSupportedError' || e.name === 'SecurityError')) return 'بصمة الإصبع غير متاحة على هذا المتصفح — استخدم كلمة سر المنصة.';
    return msg(e);
  }
  function toastOk(t) { try { if (typeof window.toast === 'function') window.toast(t); } catch (_) {} }

  /* ---------- markup ---------- */
  var root = null;
  var ICON_BACK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 6l-6 6 6 6"></path></svg>';
  var ICON_X = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"></path></svg>';
  var ICON_SCAN = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9V5.5A1.5 1.5 0 015.5 4H9M15 4h3.5A1.5 1.5 0 0120 5.5V9M20 15v3.5a1.5 1.5 0 01-1.5 1.5H15M9 20H5.5A1.5 1.5 0 014 18.5V15M4 12h16"></path></svg>';
  var ICON_FP = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 10a2 2 0 0 0-2 2c0 1.02-.1 2.51-.26 4"></path><path d="M14 13.12c0 2.38 0 6.38-1 8.88"></path><path d="M17.29 21.02c.12-.6.43-2.3.5-3.02"></path><path d="M2 12a10 10 0 0 1 18-6"></path><path d="M2 16h.01"></path><path d="M21.8 16c.2-2 .131-5.354 0-6"></path><path d="M5 19.5C5.5 18 6 15 6 12a6 6 0 0 1 .34-2"></path><path d="M8.65 22c.21-.66.45-1.32.57-2"></path><path d="M9 6.8a6 6 0 0 1 9 5.2v2"></path></svg>';
  var ICON_FP_SHIELD = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l7 3v5.5c0 4.3-2.9 7.7-7 9.5-4.1-1.8-7-5.2-7-9.5V6l7-3z"></path><path d="M9 12.2l2.1 2.1L15.2 10"></path></svg>';

  function mount() {
    if (root) return root;
    root = document.createElement('div');
    root.id = 'w2wSheet'; root.hidden = true;
    root.innerHTML =
      '<div class="w2w-wrap" role="dialog" aria-modal="true" aria-labelledby="w2wTitle">' +
        '<div class="w2w-head"><button type="button" class="w2w-ico" data-w2w-act="back" aria-label="رجوع" hidden>' + ICON_BACK + '</button>' +
          '<b id="w2wTitle">تحويل إلى حساب Apex</b>' +
          '<button type="button" class="w2w-ico" data-w2w-act="close" aria-label="إغلاق">' + ICON_X + '</button></div>' +
        '<div class="w2w-tabs" role="tablist"><button type="button" role="tab" data-w2w-tab="send">إرسال</button><button type="button" role="tab" data-w2w-tab="receive">استلام QR</button></div>' +
        '<div class="w2w-body" id="w2wBody"></div>' +
      '</div>';
    document.body.appendChild(root);
    root.addEventListener('click', onClick);
    root.addEventListener('input', onInput);
    root.addEventListener('change', onChange);
    root.addEventListener('keydown', function (e) { if (e.key === 'Escape') { e.preventDefault(); close(); } else if (e.key === 'Enter' && e.target && e.target.id === 'w2wPass') { e.preventDefault(); confirmPassword(); } });
    return root;
  }

  function open(tab) {
    mount();
    S.open = true; S.error = ''; S.info = ''; S.uncertain = false;
    if (tab === 'receive') { S.tab = 'receive'; } else { S.tab = 'send'; if (S.step === 'success') reset(); }
    root.hidden = false; document.documentElement.classList.add('w2w-open');
    try { document.body.style.overflow = 'hidden'; } catch (_) {}
    loadMe();
    render();
  }
  function reset() { S.step = 'send'; S.to = ''; S.amount = ''; S.password = ''; S.showPass = false; S.requestKey = ''; S.result = null; S.error = ''; S.uncertain = false; S.info = ''; S.fpAuto = false; S.fpAutoRun = false; S.fpEnrollBusy = false; }
  function close() {
    if (!root) return;
    stopScan();
    if (S.tokenSwapped) { try { location.reload(); } catch (_) {} return; }
    S.open = false; root.hidden = true;
    document.documentElement.classList.remove('w2w-open');
    try { document.body.style.overflow = ''; } catch (_) {}
    reset();
  }
  function setTab(t) {
    if (S.busy) return;
    S.tab = t; S.error = ''; S.info = '';
    if (t === 'receive') loadMe(); else { if (S.step === 'success') reset(); }
    render();
  }

  /* ---------- my receive code ---------- */
  function loadMe() {
    if (S.me || S.meLoading) { render(); return; }
    S.meLoading = true; S.meErr = '';
    japi('/api/wallet/me').then(function (d) { S.me = d; }).catch(function (e) { S.meErr = msg(e); }).finally(function () { S.meLoading = false; if (S.open && S.tab === 'receive') render(); });
  }
  function myCode() { return S.me && S.me.depositAddress ? String(S.me.depositAddress) : ''; }

  /* ---------- render ---------- */
  function render() {
    if (!root) return;
    var body = document.getElementById('w2wBody'); if (!body) return;
    var scroller = root.querySelector('.w2w-wrap');
    root.querySelectorAll('[data-w2w-tab]').forEach(function (b) { var on = b.getAttribute('data-w2w-tab') === S.tab; b.classList.toggle('on', on); b.setAttribute('aria-selected', on ? 'true' : 'false'); });
    root.querySelector('.w2w-tabs').style.display = S.step === 'success' ? 'none' : '';
    var back = root.querySelector('[data-w2w-act="back"]');
    back.hidden = S.step === 'send' || S.step === 'receive' || (S.step === 'success');
    var title = document.getElementById('w2wTitle');
    title.textContent = S.step === 'success' ? 'تم التحويل' : (S.tab === 'receive' ? 'استلام عبر QR' : 'تحويل إلى حساب Apex');
    body.innerHTML = S.tab === 'receive' ? viewReceive() : viewSend();
    try { scroller.scrollTop = 0; } catch (_) {}
    if (S.tab === 'send' && S.step === 'review' && pkReady() && !S.busy && !S.fpAuto) {
      S.fpAuto = true;
      setTimeout(function () {
        if (S.open && S.step === 'review' && !S.busy && pkReady()) { S.fpAutoRun = true; confirmPasskey(); }
      }, 420);
    }
    var focusId = null;
    if (S.step === 'send') focusId = 'w2wTo'; else if (S.step === 'amount') focusId = 'w2wAmt'; else if (S.step === 'review' && S.proofMethod === 'password') focusId = 'w2wPass';
    if (focusId && !S.busy) { var f = document.getElementById(focusId); if (f && document.activeElement !== f) { try { f.focus({ preventScroll: true }); } catch (_) { f.focus(); } } }
  }

  function viewReceive() {
    if (S.meLoading || (!S.me && !S.meErr)) return '<div class="w2w-center"><div class="w2w-spin"></div><p class="w2w-sub">جارٍ تحميل كود الاستلام…</p></div>';
    if (S.meErr && !S.me) return '<div class="w2w-card w2w-errbox"><p>' + esc(S.meErr) + '</p></div><button type="button" class="w2w-primary" data-w2w-act="reloadme">إعادة المحاولة</button>';
    var code = myCode();
    if (!code) return '<div class="w2w-card"><p class="w2w-note">كود الاستلام غير متاح لحسابك حالياً. تواصل مع الدعم لتفعيله.</p></div>';
    var qr = '';
    try { if (window.ApexQR) qr = window.ApexQR.svg(code, { quiet: 4, dark: '#111827', light: '#ffffff' }); } catch (_) {}
    return '<div class="w2w-qrbox"><div class="w2w-qr">' + qr + '</div>' +
        '<p class="w2w-qrcap">امسح الرمز أو شارك الكود للتحويل إلى حسابك داخل Apex</p>' +
        '<div class="w2w-code" dir="ltr" id="w2wMyCode">' + esc(code) + '</div>' +
        '<div class="w2w-row2"><button type="button" class="w2w-ghost" data-w2w-act="copycode">نسخ الكود</button>' +
        (navigator.share ? '<button type="button" class="w2w-ghost" data-w2w-act="sharecode">مشاركة</button>' : '') + '</div>' +
      '</div>' +
      '<p class="w2w-note">التحويل بين حسابات Apex فوري وبلا رسوم شبكة. المستلم يستلم المبلغ ناقص رسوم التحويل 0.5%.</p>' +
      '<button type="button" class="w2w-primary" data-w2w-act="gotosend">إرسال تحويل</button>';
  }

  function viewSend() {
    if (S.step === 'send') return viewRecipient();
    if (S.step === 'amount') return viewAmount();
    if (S.step === 'review') return viewReview();
    if (S.step === 'success') return viewSuccess();
    return '';
  }

  function viewRecipient() {
    var v = S.to || '';
    var st = v ? (CODE_RE.test(v) ? 'ok' : 'bad') : 'idle';
    if (st === 'ok' && myCode() && v.toLowerCase() === myCode().toLowerCase()) st = 'self';
    var hint = st === 'ok' ? '<span class="w2w-good">✓ كود صالح</span>' : st === 'bad' ? 'تأكد من الكود: يبدأ بـ APX ويليه 32 خانة.' : st === 'self' ? 'هذا كودك أنت — اختر كود حساب آخر.' : 'الصق كود حساب Apex الخاص بالمستلم (يبدأ بـ APX).';
    return '<div class="w2w-card">' +
        '<label class="w2w-label" for="w2wTo">كود المستلم</label>' +
        '<div class="w2w-inrow"><input class="w2w-input" id="w2wTo" dir="ltr" inputmode="text" autocomplete="off" autocapitalize="off" spellcheck="false" maxlength="40" placeholder="APX00000000000000000000000000000000" value="' + esc(v) + '">' +
          '<button type="button" class="w2w-mini" data-w2w-act="paste">لصق</button></div>' +
        '<div class="w2w-hint" id="w2wToHint">' + hint + '</div>' +
      '</div>' +
      '<button type="button" class="w2w-scanbtn" data-w2w-act="scan">' + ICON_SCAN + '<span>مسح رمز QR</span></button>' +
      (S.scanError ? '<p class="w2w-err">' + esc(S.scanError) + '</p>' : '') +
      (S.error ? '<p class="w2w-err">' + esc(S.error) + '</p>' : '') +
      '<button type="button" class="w2w-primary" data-w2w-act="next"' + (st === 'ok' ? '' : ' disabled') + '>متابعة</button>' +
      '<p class="w2w-note">الكود هو عنوان محفظتك داخل Apex (يبدأ بـ APX) وتجده في تبويب «استلام QR».</p>';
  }

  function amountInfo() {
    var u = units(S.amount); if (u === null || u <= 0n) return null;
    var fee = feeOf(u), net = u - fee; if (net <= 0n) return null;
    return { u: u, fee: fee, net: net, feeTxt: decOf(fee), netTxt: decOf(net), amtTxt: decOf(u) };
  }

  function viewAmount() {
    var coins = heldCoins();
    if (coins.indexOf(S.coin) < 0) S.coin = coins[0];
    var s = sum(), bal = balOf(S.coin), px = pxOf(S.coin), info = amountInfo();
    var opts = coins.map(function (c) { return '<option value="' + esc(c) + '"' + (c === S.coin ? ' selected' : '') + '>' + esc(c) + ' — متاح ' + nf(balOf(c), 8) + '</option>'; }).join('');
    var over = !!info && info.u > availUnits(S.coin);
    var usd = (info && px) ? ('≈ $' + nf(Number(decOf(info.u)) * px, 2)) : '';
    return '<div class="w2w-to"><span>إلى</span><b dir="ltr">' + esc(shortCode(S.to)) + '</b></div>' +
      '<div class="w2w-card">' +
        '<label class="w2w-label" for="w2wCoin">العملة</label>' +
        '<select class="w2w-select" id="w2wCoin">' + opts + '</select>' +
        '<label class="w2w-label" for="w2wAmt" style="margin-top:14px">المبلغ</label>' +
        '<div class="w2w-inrow"><input class="w2w-input" id="w2wAmt" inputmode="decimal" autocomplete="off" placeholder="0.00" value="' + esc(S.amount) + '">' +
          '<button type="button" class="w2w-mini" data-w2w-act="max">الحد الأقصى</button></div>' +
        '<div class="w2w-hint">المتاح للتحويل: <b dir="ltr">' + nf(bal, 8) + ' ' + esc(S.coin) + '</b>' + (usd ? ' <span class="w2w-dim">' + esc(usd) + '</span>' : '') + '</div>' +
      '</div>' +
      '<div class="w2w-card w2w-sum">' +
        '<div class="w2w-line"><span>رسوم التحويل (0.5%)</span><b dir="ltr">' + (info ? nf(Number(info.feeTxt), 8) + ' ' + esc(S.coin) : '—') + '</b></div>' +
        '<div class="w2w-line"><span>يستلم المستلم</span><b dir="ltr" class="w2w-net">' + (info ? nf(Number(info.netTxt), 8) + ' ' + esc(S.coin) : '—') + '</b></div>' +
      '</div>' +
      (S.error ? '<p class="w2w-err">' + esc(S.error) + '</p>' : '') +
      '<button type="button" class="w2w-primary" data-w2w-act="review"' + (info && !over ? '' : ' disabled') + '>مراجعة التحويل</button>';
  }

  function viewReview() {
    var info = amountInfo(); if (!info) return viewAmount();
    var pk = pkReady();
    var head = '<div class="w2w-card w2w-sum">' +
        '<div class="w2w-line"><span>المستلم</span><b dir="ltr">' + esc(shortCode(S.to)) + '</b></div>' +
        '<div class="w2w-line"><span>العملة</span><b dir="ltr">' + esc(S.coin) + '</b></div>' +
        '<div class="w2w-line"><span>المبلغ</span><b dir="ltr">' + nf(Number(info.amtTxt), 8) + ' ' + esc(S.coin) + '</b></div>' +
        '<div class="w2w-line"><span>رسوم التحويل (0.5%)</span><b dir="ltr">' + nf(Number(info.feeTxt), 8) + ' ' + esc(S.coin) + '</b></div>' +
        '<div class="w2w-line"><span>يستلم المستلم</span><b dir="ltr" class="w2w-net">' + nf(Number(info.netTxt), 8) + ' ' + esc(S.coin) + '</b></div>' +
        '<div class="w2w-line"><span>الشبكة</span><b>تحويل فوري داخل Apex</b></div>' +
      '</div>' +
      '<p class="w2w-note">تحويل داخلي بين حسابات Apex — يصل فوراً ولا يوجد عنوان شبكة خارجية. أكّد الهوية لإتمام التحويل.</p>';
    var fp;
    if (pk) {
      fp = '<button type="button" class="w2w-fp" data-w2w-act="pkconfirm"' + (S.busy ? ' disabled' : '') + '>' +
          '<span class="w2w-fpico">' + ICON_FP + '</span>' +
          '<span class="w2w-fptxt"><b>' + (S.busy && S.proofMethod === 'passkey' ? 'جارٍ التحقق من بصمة الإصبع…' : 'التأكيد ببصمة الإصبع') + '</b>' +
          '<small>بصمة الإصبع أو التعرّف على الوجه أو قفل الجهاز — تحقّق فوري وآمن بدون كلمة سر</small></span>' +
          '<span class="w2w-fparr" aria-hidden="true">‹</span></button>';
    } else if (pkPossible()) {
      fp = '<button type="button" class="w2w-fp w2w-fpen" data-w2w-act="fpenroll"' + (S.fpEnrollBusy || S.busy ? ' disabled' : '') + '>' +
          '<span class="w2w-fpico">' + ICON_FP + '</span>' +
          '<span class="w2w-fptxt"><b>' + (S.fpEnrollBusy ? 'جارٍ تفعيل بصمة الإصبع…' : 'تفعيل بصمة الإصبع') + '</b>' +
          '<small>أضف بصمة إصبعك أو وجهك لهذا الجهاز لتأكيد تحويلاتك بضغطة واحدة</small></span>' +
          '<span class="w2w-fparr" aria-hidden="true">‹</span></button>';
    } else {
      fp = '<p class="w2w-authnote w2w-authmiss">بصمة الإصبع غير متاحة على هذا المتصفح — أكّد التحويل بكلمة سر المنصة.</p>';
    }
    var pass = '<div class="w2w-card">' +
        '<label class="w2w-label" for="w2wPass">كلمة سر المنصة</label>' +
        '<div class="w2w-inrow"><input class="w2w-input" id="w2wPass" type="' + (S.showPass ? 'text' : 'password') + '" dir="ltr" autocomplete="current-password" maxlength="128" placeholder="••••••••••" value="' + esc(S.password) + '">' +
          '<button type="button" class="w2w-mini" data-w2w-act="eyepass" aria-label="إظهار أو إخفاء كلمة السر">' + (S.showPass ? 'إخفاء' : 'إظهار') + '</button></div>' +
        '<div class="w2w-hint">نفس كلمة سر الدخول إلى Apex — تُستخدم لمرة واحدة لهذا التحويل ولا تُحفظ.</div>' +
      '</div>';
    return head + fp +
      (S.info ? '<p class="w2w-info">' + ICON_FP_SHIELD.replace('<svg ', '<svg class="w2w-infoco" ') + '<span>' + esc(S.info) + '</span></p>' : '') +
      (pk ? '<div class="w2w-or"><span>أو</span></div>' : '') + pass +
      (S.error ? '<p class="w2w-err">' + esc(S.error) + '</p>' : '') +
      (S.uncertain ? '<button type="button" class="w2w-ghost" data-w2w-act="checkop">التحقق من العملية</button>' : '') +
      '<button type="button" class="w2w-primary" data-w2w-act="passconfirm"' + (S.busy || !S.password ? ' disabled' : '') + '>' + (S.busy && S.proofMethod === 'password' ? 'جارٍ التأكيد…' : 'تأكيد التحويل بكلمة السر') + '</button>' +
      '<button type="button" class="w2w-link" data-w2w-act="back"' + (S.busy ? ' disabled' : '') + '>تعديل التفاصيل</button>';
  }

  function viewSuccess() {
    var r = S.result || {};
    var amt = Number(r.amount || 0), fee = Number(r.fee || 0), net = Number(r.netAmount != null ? r.netAmount : r.receive || 0);
    return '<div class="w2w-success">' +
        '<div class="w2w-check"><svg viewBox="0 0 52 52" aria-hidden="true"><circle class="w2w-check-ring" cx="26" cy="26" r="24"></circle><path class="w2w-check-mark" d="M14 27l8 8 16-17"></path></svg></div>' +
        '<h2>تم التحويل بنجاح</h2>' +
        '<p class="w2w-sub" dir="ltr">' + nf(net, 8) + ' ' + esc(r.currency || S.coin) + '</p>' +
        '<p class="w2w-sub2">أُرسل إلى <b dir="ltr">' + esc(shortCode(r.address || S.to)) + '</b></p>' +
      '</div>' +
      '<div class="w2w-card w2w-sum">' +
        '<div class="w2w-line"><span>المبلغ المحوَّل</span><b dir="ltr">' + nf(amt, 8) + ' ' + esc(r.currency || S.coin) + '</b></div>' +
        '<div class="w2w-line"><span>رسوم التحويل</span><b dir="ltr">' + nf(fee, 8) + ' ' + esc(r.feeCurrency || r.currency || S.coin) + '</b></div>' +
        '<div class="w2w-line"><span>وصل إلى المستلم</span><b dir="ltr" class="w2w-net">' + nf(net, 8) + ' ' + esc(r.currency || S.coin) + '</b></div>' +
        (r.confirmedWith ? '<div class="w2w-line"><span>تم التأكيد بـ</span><b>' + esc(r.confirmedWith === 'passkey' ? 'بصمة الإصبع' : r.confirmedWith === 'password' ? 'كلمة سر المنصة' : r.confirmedWith === 'otp' ? 'رمز البريد' : r.confirmedWith) + '</b></div>' : '') +
        '<div class="w2w-line"><span>رقم العملية</span><b dir="ltr">' + esc(String(r.requestKey || S.requestKey || '').slice(0, 8)) + '</b></div>' +
        '<div class="w2w-line"><span>التاريخ</span><b>' + esc(nowTime()) + '</b></div>' +
      '</div>' +
      '<button type="button" class="w2w-primary" data-w2w-act="done">تم</button>' +
      '<button type="button" class="w2w-link" data-w2w-act="records">عرض سجل العمليات</button>';
  }

  /* ---------- interactions ---------- */
  function onClick(e) {
    var tab = e.target.closest ? e.target.closest('[data-w2w-tab]') : null;
    if (tab) { setTab(tab.getAttribute('data-w2w-tab')); return; }
    var b = e.target.closest ? e.target.closest('[data-w2w-act]') : null; if (!b) return;
    var act = b.getAttribute('data-w2w-act');
    if (act === 'close') return close();
    if (act === 'back') {
      if (S.busy) return;
      if (S.step === 'review') { S.step = 'amount'; S.error = ''; S.password = ''; S.uncertain = false; render(); return; }
      if (S.step === 'amount') { S.step = 'send'; S.error = ''; render(); return; }
      return close();
    }
    if (act === 'gotosend') { S.tab = 'send'; S.step = 'send'; S.error = ''; render(); return; }
    if (act === 'reloadme') { S.me = null; S.meErr = ''; loadMe(); return; }
    if (act === 'copycode') return copyCode();
    if (act === 'sharecode') return shareCode();
    if (act === 'paste') return doPaste();
    if (act === 'scan') return startScan();
    if (act === 'next') { if (!validRecipient()) return; S.error = ''; S.step = 'amount'; render(); return; }
    if (act === 'max') return setMax();
    if (act === 'review') return toReview();
    if (act === 'pkconfirm') return confirmPasskey();
    if (act === 'fpenroll') return enrollFingerprint();
    if (act === 'passconfirm') return confirmPassword();
    if (act === 'eyepass') { if (S.busy) return; S.showPass = !S.showPass; render(); var pf = document.getElementById('w2wPass'); if (pf) { try { pf.focus({ preventScroll: true }); } catch (_) {} } return; }
    if (act === 'checkop') return checkOperation();
    if (act === 'done') { if (S.tokenSwapped) { try { location.reload(); } catch (_) {} return; } close(); reset(); return; }
    if (act === 'records') { if (S.tokenSwapped) { try { location.reload(); } catch (_) {} return; } close(); reset(); try { if (typeof window.openRecords === 'function') window.openRecords(); } catch (_) {} return; }
  }

  function onInput(e) {
    if (!e.target) return;
    if (e.target.id === 'w2wTo') {
      var v = String(e.target.value || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 40);
      if (v !== e.target.value) e.target.value = v;
      S.to = v; S.error = ''; S.scanError = '';
      var hint = document.getElementById('w2wToHint'), btn = root.querySelector('[data-w2w-act="next"]');
      var st = !v ? 'idle' : (CODE_RE.test(v) ? 'ok' : 'bad');
      if (st === 'ok' && myCode() && v.toLowerCase() === myCode().toLowerCase()) st = 'self';
      if (hint) hint.innerHTML = st === 'ok' ? '<span class="w2w-good">✓ كود صالح</span>' : st === 'bad' ? 'تأكد من الكود: يبدأ بـ APX ويليه 32 خانة.' : st === 'self' ? 'هذا كودك أنت — اختر كود حساب آخر.' : 'الصق كود حساب Apex الخاص بالمستلم (يبدأ بـ APX).';
      if (btn) btn.disabled = st !== 'ok';
      return;
    }
    if (e.target.id === 'w2wAmt') {
      var a = String(e.target.value || '').replace(/[^0-9.]/g, '');
      if (a !== e.target.value) e.target.value = a;
      S.amount = a; S.error = '';
      var info = amountInfo();
      var ok = !!info && info.u <= availUnits(S.coin);
      var btn2 = root.querySelector('[data-w2w-act="review"]'); if (btn2) btn2.disabled = !ok;
      // تحديث ملخص الرسوم فوراً
      var lines = root.querySelectorAll('.w2w-sum .w2w-line b');
      if (lines.length >= 2) { lines[0].textContent = info ? nf(Number(info.feeTxt), 8) + ' ' + S.coin : '—'; lines[1].textContent = info ? nf(Number(info.netTxt), 8) + ' ' + S.coin : '—'; }
      return;
    }
    if (e.target.id === 'w2wPass') {
      S.password = String(e.target.value || ''); S.error = '';
      var btn3 = root.querySelector('[data-w2w-act="passconfirm"]'); if (btn3) btn3.disabled = S.busy || !S.password;
      return;
    }
  }

  function onChange(e) {
    if (e.target && e.target.id === 'w2wCoin') {
      S.coin = e.target.value; S.error = ''; S.requestKey = '';
      render();
    }
  }

  function validRecipient() {
    if (!CODE_RE.test(S.to)) { S.error = 'كود المستلم غير صحيح.'; render(); return false; }
    if (myCode() && S.to.toLowerCase() === myCode().toLowerCase()) { S.error = 'لا يمكن التحويل إلى حسابك نفسه.'; render(); return false; }
    return true;
  }

  function doPaste() {
    if (!navigator.clipboard || !navigator.clipboard.readText) { toastOk('الصق الكود يدوياً في الحقل'); return; }
    navigator.clipboard.readText().then(function (t) {
      var m = String(t || '').toUpperCase().replace(/[^A-Z0-9]/g, '').match(/APX[0-9A-F]{32}/);
      S.to = m ? m[0] : String(t || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 40);
      S.error = ''; render();
    }).catch(function () { toastOk('لا يمكن القراءة من الحافظة — الصق يدوياً'); });
  }

  function copyCode() {
    var code = myCode(); if (!code) return;
    function ok() { toastOk('تم نسخ الكود'); S.info = 'تم نسخ الكود'; }
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(code).then(ok).catch(function () { fallbackCopy(code) ? ok() : toastOk('تعذّر النسخ'); });
    else if (fallbackCopy(code)) ok(); else toastOk('تعذّر النسخ');
  }
  function fallbackCopy(t) { try { var ta = document.createElement('textarea'); ta.value = t; ta.style.position = 'fixed'; ta.style.opacity = '0'; document.body.appendChild(ta); ta.select(); var r = document.execCommand('copy'); ta.remove(); return r; } catch (_) { return false; } }
  function shareCode() {
    var code = myCode(); if (!code || !navigator.share) return;
    navigator.share({ title: 'كود حسابي في Apex', text: code }).catch(function () {});
  }

  function setMax() {
    var b = balOf(S.coin); if (!(b > 0)) { S.error = 'الرصيد المتاح صفر.'; render(); return; }
    S.amount = decOf(availUnits(S.coin)); S.error = ''; render();
  }

  function toReview() {
    var info = amountInfo();
    if (!info) { S.error = 'أدخل مبلغاً صحيحاً.'; render(); return; }
    if (info.u > availUnits(S.coin)) { S.error = ERR.insufficient_balance; render(); return; }
    S.requestKey = uuid(); S.password = ''; S.showPass = false; S.error = ''; S.uncertain = false;
    S.proofMethod = pkReady() ? 'passkey' : 'password';
    S.fpAuto = false; S.fpAutoRun = false; S.info = '';
    S.step = 'review'; render();
  }

  function baseBody() { return { currency: S.coin, amount: S.amount, address: S.to, network: 'internal', requestKey: S.requestKey }; }

  function onTransferSuccess(d) {
    S.result = d; S.step = 'success'; S.busy = false; S.error = ''; S.uncertain = false; S.password = ''; S.info = ''; S.fpAuto = false; S.fpAutoRun = false;
    render();
    toastOk('تم التحويل بنجاح');
    if (!S.tokenSwapped) { try { if (typeof window.refreshWalletSummary === 'function') Promise.resolve(window.refreshWalletSummary()).catch(function () {}); } catch (_) {} }
    if (window.Notification && Notification.permission === 'granted') { try { new Notification('Apex — تحويل ناجح', { body: 'تم تحويل ' + S.amount + ' ' + S.coin + ' بنجاح' }); } catch (_) {} }
  }
  function onTransferError(e) {
    S.busy = false;
    if (e && e.uncertain) { S.uncertain = true; S.error = 'تعذّر تأكيد النتيجة — اضغط «التحقق من العملية» قبل إعادة المحاولة.'; }
    else { S.error = msg(e); if (e && e.code === 'second_factor_invalid') S.password = ''; }
    render();
  }

  function confirmPassword() {
    if (S.busy) return;
    if (!S.password) { S.error = 'أدخل كلمة سر المنصة.'; render(); return; }
    S.proofMethod = 'password'; S.busy = true; S.error = ''; S.uncertain = false; render();
    var body = baseBody(); body.proof = { type: 'password', password: S.password };
    japi('/api/wallet/withdraw', body).then(onTransferSuccess).catch(onTransferError);
  }

  function confirmPasskey() {
    if (S.busy) return;
    S.proofMethod = 'passkey'; S.busy = true; S.error = ''; S.uncertain = false; render();
    pkAssert().then(function (token) {
      var body = baseBody(); body.proof = { type: 'passkey', token: token };
      return japi('/api/wallet/withdraw', body).then(onTransferSuccess).catch(onTransferError);
    }).catch(function (e) {
      S.busy = false;
      var auto = S.fpAutoRun; S.fpAutoRun = false;
      if (auto && e && e.name === 'NotAllowedError') { S.error = ''; S.info = 'لم تُقرأ بصمة الإصبع. اضغط زر التأكيد ببصمة الإصبع لإعادة المحاولة، أو أدخل كلمة سر المنصة.'; }
      else { S.info = ''; S.error = pkErrMsg(e); }
      render();
    });
  }

  function enrollFingerprint() {
    if (S.fpEnrollBusy || S.busy) return;
    S.fpEnrollBusy = true; S.error = ''; S.info = ''; render();
    pkEnroll().then(function () {
      S.fpEnrollBusy = false; S.error = ''; S.proofMethod = 'passkey';
      S.info = 'تم تفعيل بصمة الإصبع على هذا الجهاز — جارٍ تأكيد التحويل الآن…';
      S.fpAuto = true; render();
      setTimeout(function () {
        if (S.open && S.step === 'review' && pkReady() && !S.busy) { S.fpAutoRun = true; confirmPasskey(); }
      }, 380);
    }).catch(function (e) {
      S.fpEnrollBusy = false;
      if (e && e.name === 'NotAllowedError') S.error = 'أُلغي تفعيل بصمة الإصبع — يمكنك المحاولة مجدداً أو التأكيد بكلمة سر المنصة.';
      else if (e && e.name === 'InvalidStateError') S.error = 'هذا الجهاز مسجّل بصمة مسبقاً — أعد المحاولة أو استخدم كلمة سر المنصة.';
      else S.error = pkErrMsg(e);
      render();
    });
  }

  function checkOperation() {
    if (S.busy) return;
    S.busy = true; S.error = ''; render();
    japi('/api/wallet/operation?key=' + encodeURIComponent(S.requestKey))
      .then(function (d) {
        S.busy = false;
        if (d && d.status === 'committed' && d.result) {
          onTransferSuccess(d.result);
        } else { S.uncertain = false; S.error = 'لم تُنفَّذ العملية بعد — يمكنك إعادة المحاولة بأمان.'; render(); }
      })
      .catch(function (e) { S.busy = false; S.error = msg(e); render(); });
  }

  /* ---------- QR scanner (camera) ---------- */
  function stopScan() {
    if (S.scanTimer) { clearInterval(S.scanTimer); S.scanTimer = null; }
    if (S.scanStream) { try { S.scanStream.getTracks().forEach(function (t) { t.stop(); }); } catch (_) {} S.scanStream = null; }
    var ov = document.getElementById('w2wScan'); if (ov) ov.remove();
    S.scanning = false;
  }

  function startScan() {
    S.scanError = '';
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !('BarcodeDetector' in window)) {
      S.scanError = 'مسح QR غير مدعوم على هذا المتصفح — الصق الكود يدوياً.';
      render(); return;
    }
    var ov = document.createElement('div'); ov.id = 'w2wScan'; ov.className = 'w2w-scan';
    ov.innerHTML = '<div class="w2w-scanbox"><div class="w2w-scanhead"><b>امسح رمز QR الخاص بالمستلم</b><button type="button" class="w2w-ico" data-w2w-act="stopscan" aria-label="إغلاق">' + ICON_X + '</button></div>' +
      '<div class="w2w-cam"><video id="w2wVideo" playsinline muted></video><i></i></div>' +
      '<p class="w2w-sub">وجّه الكاميرا نحو رمز QR الظاهر في تبويب «استلام QR» عند المستلم.</p>' +
      '<label class="w2w-ghost w2w-file">اختيار صورة QR<input type="file" accept="image/*" id="w2wQrFile" hidden></label></div>';
    document.body.appendChild(ov);
    ov.addEventListener('click', function (e) {
      if (e.target.closest && e.target.closest('[data-w2w-act="stopscan"]')) stopScan();
      else if (e.target === ov) stopScan();
    });
    var file = ov.querySelector('#w2wQrFile');
    if (file) file.addEventListener('change', function () { decodeFile(file.files && file.files[0]); });
    var video = ov.querySelector('#w2wVideo');
    var det = new window.BarcodeDetector({ formats: ['qr_code'] });
    S.scanning = true;
    navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false }).then(function (stream) {
      S.scanStream = stream; video.srcObject = stream; try { video.play(); } catch (_) {}
      S.scanTimer = setInterval(function () {
        if (!video.videoWidth) return;
        det.detect(video).then(function (codes) {
          if (codes && codes.length) onScanned(codes[0].rawValue);
        }).catch(function () {});
      }, 350);
    }).catch(function () { stopScan(); S.scanError = 'تعذّر فتح الكاميرا — اسمح بالوصول أو الصق الكود يدوياً.'; render(); });
  }
  function decodeFile(f) {
    if (!f || !('BarcodeDetector' in window)) return;
    var img = new Image(); img.onload = function () {
      var det = new window.BarcodeDetector({ formats: ['qr_code'] });
      det.detect(img).then(function (codes) { if (codes && codes.length) onScanned(codes[0].rawValue); else { S.scanError = 'لم نجد رمز QR في الصورة.'; stopScan(); render(); } }).catch(function () {});
    }; img.src = URL.createObjectURL(f);
  }
  function onScanned(raw) {
    var m = String(raw || '').toUpperCase().match(/APX[0-9A-F]{32}/);
    stopScan();
    if (!m) { S.scanError = 'رمز QR لا يحتوي على كود Apex صالح.'; render(); return; }
    S.to = m[0]; S.scanError = ''; S.error = ''; S.step = 'send'; S.tab = 'send'; render();
  }

  /* ---------- trigger buttons ---------- */
  document.addEventListener('click', function (e) {
    var t = e.target && e.target.closest ? e.target.closest('[data-w2w]') : null;
    if (!t) return;
    e.preventDefault();
    open(t.getAttribute('data-w2w') === 'receive' ? 'receive' : 'send');
  });

  window.ApexWalletTransfer = { open: open, close: close };
})();
