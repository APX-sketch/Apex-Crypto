/* ============================================================
   Apex Admin — تنبيه صوتي عند وصول طلبات/أحداث جديدة
   ملف مستقل. إن كان admin-activity-log.js محمّلاً يستمع إلى أحداثه
   بلا أي طلب شبكة إضافي؛ وإلا يعمل وحده باستطلاع خفيف.
   الصوت لا يعمل قبل أول تفاعل من المستخدم (سياسة المتصفح).
   ============================================================ */
(function () {
  'use strict';
  if (window.APEX_SOUND) return;

  var CFG = Object.assign({
    statsUrl: '/api/admin/stats',
    alertsUrl: '/api/admin/order-alerts',
    fallbackMs: 20000,
    muted: false
  }, window.APEX_SOUND_CONFIG || {});

  var MUTE_KEY = 'apex_admin_sound_muted';
  var muted = (localStorage.getItem(MUTE_KEY) === '1') || CFG.muted === true;
  var ac = null, unlocked = false, standalone = false, timer = null;
  var last = { pending: null, alerts: null };
  var host = null, shadow = null, baseTitle = document.title;

  /* ---------- الصوت ---------- */
  function audio() {
    var Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    if (!ac) { try { ac = new Ctx(); } catch (e) { return null; } }
    if (ac.state === 'suspended') { ac.resume().catch(function () { }); }
    return ac;
  }

  function unlock() {
    if (unlocked) return;
    var ctx = audio();
    if (!ctx) return;
    unlocked = true;
    try {
      var g = ctx.createGain();
      g.gain.value = 0.0001;
      var o = ctx.createOscillator();
      o.frequency.value = 440;
      o.connect(g); g.connect(ctx.destination);
      o.start(); o.stop(ctx.currentTime + 0.02);
    } catch (e) { }
  }

  function tone(freq, offset, dur, vol, type) {
    var ctx = audio();
    if (!ctx) return;
    var t0 = ctx.currentTime + offset;
    var osc = ctx.createOscillator(), gain = ctx.createGain();
    osc.type = type || 'triangle';
    osc.frequency.setValueAtTime(freq, t0);
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(vol, t0 + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(gain); gain.connect(ctx.destination);
    osc.start(t0); osc.stop(t0 + dur + 0.04);
  }

  function chime(kind) {
    if (muted) return;
    if (!unlocked) { audio(); if (!unlocked) return; }
    if (kind === 'order') { tone(660, 0, 0.16, 0.2); tone(988, 0.15, 0.22, 0.18); }
    else if (kind === 'security') { tone(520, 0, 0.18, 0.22, 'sawtooth'); tone(392, 0.18, 0.26, 0.18, 'sawtooth'); }
    else { tone(880, 0, 0.15, 0.22); tone(1174, 0.14, 0.22, 0.2); }
    if (kind === 'request' || !kind) vibrate([70, 40, 70]);
  }

  function vibrate(pattern) {
    try { if (!muted && navigator.vibrate) navigator.vibrate(pattern); } catch (e) { }
  }

  function testAll() {
    unlock();
    chime('request');
  }

  /* ---------- إشعار مرئي ---------- */
  function toast(text, kind) {
    var box = document.getElementById('apex-sound-toast');
    if (!box) {
      box = document.createElement('div');
      box.id = 'apex-sound-toast';
      box.setAttribute('role', 'status');
      box.setAttribute('aria-live', 'polite');
      box.style.cssText = 'position:fixed;top:14px;right:14px;z-index:2147483600;display:flex;flex-direction:column;gap:8px;max-width:min(360px,calc(100vw - 28px));direction:rtl;font-family:\'Segoe UI\',Tahoma,system-ui,sans-serif';
      document.body.appendChild(box);
    }
    var item = document.createElement('button');
    item.type = 'button';
    item.style.cssText = 'all:unset;cursor:pointer;display:block;background:#161e28;border:1px solid ' + (kind === 'security' ? '#5b2b33' : (kind === 'order' ? '#4a3d1c' : '#25405e')) + ';border-radius:12px;padding:10px 12px;color:#eef2f6;font-size:12.5px;line-height:1.6;box-shadow:0 12px 28px rgba(0,0,0,.45);border-inline-start:3px solid ' + (kind === 'security' ? '#f6465d' : (kind === 'order' ? '#e0a615' : '#4b8bf4'));
    item.textContent = text;
    item.addEventListener('click', function () { item.remove(); });
    box.appendChild(item);
    while (box.children.length > 3) box.removeChild(box.firstChild);
    setTimeout(function () { if (item.parentNode) item.remove(); }, 6000);
  }

  var unseenTitle = 0, blinkTimer = null, blinkOn = false;

  function flashTitle(n) {
    unseenTitle = Math.max(1, n || 1);
    if (blinkTimer) return;
    blinkTimer = setInterval(function () {
      blinkOn = !blinkOn;
      document.title = blinkOn ? '\uD83D\uDD14 (' + unseenTitle + ') ' + baseTitle : '(' + unseenTitle + ') ' + baseTitle;
    }, 1200);
  }

  function stopFlash() {
    if (blinkTimer) { clearInterval(blinkTimer); blinkTimer = null; }
    blinkOn = false; unseenTitle = 0;
    if (document.title !== baseTitle) document.title = baseTitle;
  }

  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) stopFlash();
  });
  window.addEventListener('focus', stopFlash);

  /* ---------- الاستماع إلى سجل النشاط ---------- */
  function kindOf(entry) {
    if (!entry) return 'request';
    if (entry.cat === 'orders') return 'order';
    if (entry.cat === 'security') return 'security';
    return 'request';
  }

  function onActivity(ev) {
    var e = ev && ev.detail;
    if (!e || e.level === 'error') return;
    if (e.meta && e.meta.kind === 'api') return;      // لا صوت لكل نداء إداري
    chime(kindOf(e));
    toast(e.title + (e.detail ? ' — ' + e.detail : ''), e.cat === 'security' ? 'security' : (e.cat === 'orders' ? 'order' : 'request'));
    if (document.hidden) flashTitle(1);
  }

  /* ---------- وضع مستقل (بلا سجل النشاط) ---------- */
  function token() {
    var keys = ['apex_admin_token', 'apex_admin', 'admin_token'];
    for (var i = 0; i < keys.length; i++) {
      try { var v = localStorage.getItem(keys[i]); if (v) return v; } catch (e) { }
    }
    return '';
  }

  function get(url) {
    var t = token();
    if (!t) return Promise.reject(new Error('no_token'));
    return fetch(url, { headers: { Authorization: 'Bearer ' + t }, cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw new Error('http_' + r.status);
      return r.json();
    });
  }

  function check() {
    if (document.hidden) return;
    var app = document.getElementById('app');
    if (app && app.style.display === 'none') return;
    get(CFG.statsUrl).then(function (d) {
      var p = Number((d && d.stats && d.stats.pending) || 0);
      if (last.pending !== null && p > last.pending) {
        chime('request');
        toast('طلب تسجيل جديد — بانتظار المراجعة: ' + p, 'request');
        if (document.hidden) flashTitle(1);
      }
      last.pending = p;
    }).catch(function () { });
    get(CFG.alertsUrl).then(function (d) {
      var n = Number((d && d.unread) || 0);
      if (last.alerts !== null && n > last.alerts) {
        var top = (d.items && d.items[0]) || null;
        chime('order');
        toast(top ? 'تنفيذ أمر: ' + (top.side === 'buy' ? 'شراء ' : 'بيع ') + (top.qty || '') + ' ' + (top.base || '') : 'تنبيه تنفيذ جديد', 'order');
      }
      last.alerts = n;
    }).catch(function () { });
  }

  function startStandalone() {
    if (standalone) return;
    standalone = true;
    check();
    timer = setInterval(check, Math.max(10000, Number(CFG.fallbackMs) || 20000));
    document.addEventListener('visibilitychange', function () { if (!document.hidden) check(); });
  }

  /* ---------- زر الكتم ---------- */
  function paint() {
    if (!shadow) return;
    var btn = shadow.querySelector('button');
    if (!btn) return;
    btn.setAttribute('aria-pressed', muted ? 'true' : 'false');
    btn.setAttribute('aria-label', muted ? 'تشغيل التنبيه الصوتي' : 'كتم التنبيه الصوتي');
    btn.title = muted ? 'التنبيه الصوتي: مكتوم' : 'التنبيه الصوتي: مفعّل';
    btn.classList.toggle('off', muted);
    shadow.querySelector('.on').style.display = muted ? 'none' : 'block';
    shadow.querySelector('.off').style.display = muted ? 'block' : 'none';
  }

  function buildToggle() {
    host = document.createElement('div');
    host.id = 'apex-sound-toggle';
    host.style.cssText = 'position:fixed;z-index:2147483001;left:16px;bottom:78px;width:0;height:0';
    shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = '' +
      '<style>' +
      ':host{all:initial}' +
      'button{all:unset;position:fixed;left:16px;bottom:78px;width:44px;height:44px;border-radius:14px;border:1px solid #2b3441;background:#141b24;display:flex;align-items:center;justify-content:center;cursor:pointer;box-shadow:0 8px 20px rgba(0,0,0,.4)}' +
      'button:hover{border-color:#3d4a5c}' +
      'button:focus-visible{outline:3px solid #4b8bf4;outline-offset:2px}' +
      'svg{width:21px;height:21px;stroke:#9fb0c6;fill:none;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}' +
      'button.off svg{stroke:#5f6b7a}' +
      'button.off::after{content:"";position:absolute;left:9px;right:9px;top:50%;height:2px;background:#f6465d;transform:rotate(-45deg);border-radius:2px}' +
      '</style>' +
      '<button type="button">' +
      '<svg class="on" viewBox="0 0 24 24"><path d="M11 5 6 9H3v6h3l5 4V5z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M18.5 5.5a9 9 0 0 1 0 13"/></svg>' +
      '<svg class="off" viewBox="0 0 24 24"><path d="M11 5 6 9H3v6h3l5 4V5z"/><path d="m16 9 5 6M21 9l-5 6"/></svg>' +
      '</button>';
    shadow.querySelector('button').addEventListener('click', function () {
      muted = !muted;
      try { localStorage.setItem(MUTE_KEY, muted ? '1' : '0'); } catch (e) { }
      if (!muted) { unlock(); chime('request'); }
      paint();
    });
    (document.body || document.documentElement).appendChild(host);
    paint();
  }

  /* ---------- التشغيل ---------- */
  function boot() {
    baseTitle = document.title;
    ['pointerdown', 'keydown', 'touchstart'].forEach(function (evt) {
      window.addEventListener(evt, unlock, { once: true, passive: true });
    });
    buildToggle();
    window.addEventListener('apex:activity-panel', function (e) {
      if (!host) return;
      host.style.display = (e && e.detail && e.detail.open) ? 'none' : '';
    });
    if (window.APEX_ACTIVITY) {
      window.addEventListener('apex:activity', onActivity);
    } else {
      setTimeout(function () {
        if (window.APEX_ACTIVITY) window.addEventListener('apex:activity', onActivity);
        else startStandalone();
      }, 1500);
    }
  }

  window.APEX_SOUND = {
    check: check,
    test: testAll,
    chime: chime,
    isMuted: function () { return muted; },
    setMuted: function (v) { muted = !!v; try { localStorage.setItem(MUTE_KEY, muted ? '1' : '0'); } catch (e) { } paint(); },
    version: '1.0'
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();
})();
