/* ============================================================
   Apex Admin — سجل النشاط المباشر (Activity Log)
   ملف مستقل تماماً: يلاحظ نداءات لوحة الإدارة ويستنتج الأحداث
   (طلب تسجيل جديد، أمر منفّذ، حركة أموال، حدث أمني) ويعرضها في
   لوحة عائمة بلا أي تعديل على بقية الملفات.
   لا يرسل أي بيانات إلى الخارج: التخزين محلي في الجلسة فقط.
   ============================================================ */
(function () {
  'use strict';
  if (window.APEX_ACTIVITY) return;

  var CFG = Object.assign({
    max: 400,
    storageKey: 'apex_admin_activity_v1',
    mount: null
  }, window.APEX_ACTIVITY_CONFIG || {});

  var CATS = {
    requests: 'طلبات', orders: 'أوامر', money: 'أموال',
    security: 'أمان', general: 'عام'
  };
  var entries = [];
  var state = { paused: false, open: false, filter: 'all', query: '', unseen: 0, seq: 0 };
  var base = { pending: null, alerts: null, critical: null, openOrders: null, chats: null };
  var shadow = null, host = null, listEl = null, badgeEl = null, footerEl = null, statusEl = null;

  /* ---------- أدوات ---------- */
  function nowTime(ts) {
    var d = new Date(ts);
    function p(n) { return (n < 10 ? '0' : '') + n; }
    return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  }
  function uid() { return 'a' + Date.now().toString(36) + (++state.seq).toString(36); }
  function catOf(path) {
    var p = String(path || '');
    if (/\/users|\/auth\/register|approve|reject|unfreeze|freeze|\/notify/i.test(p)) return 'requests';
    if (/\/orders|order-alerts|\/futures|\/apx\/orders/i.test(p)) return 'orders';
    if (/wallet|transactions|money-flow|credit|debit|backups?|commission|liquidity/i.test(p)) return 'money';
    if (/security|\/logs|passkeys|2fa/i.test(p)) return 'security';
    return 'general';
  }
  function actionLabel(method, path) {
    var p = String(path || '').split('?')[0];
    var rules = [
      [/\/users\/[^/]+\/approve$/, 'موافقة على حساب'],
      [/\/users\/[^/]+\/reject$/, 'رفض طلب تسجيل'],
      [/\/users\/[^/]+\/notify$/, 'إرسال إشعار لمستخدم'],
      [/unfreeze/, 'فك تجميد حساب'],
      [/\/freeze/, 'تجميد حساب'],
      [/\/credit$/, 'شحن رصيد'],
      [/\/debit$/, 'خصم رصيد'],
      [/backups\/\d+\/restore/, 'استعادة نسخة احتياطية'],
      [/\/backups$/, 'نسخة احتياطية يدوية'],
      [/chats\/[^/]+\/reply/, 'رد على محادثة دعم'],
      [/\/api\/admin\/apx/, 'تعديل بيانات APX'],
      [/\/api\/admin\/square/, 'إجراء على منشورات السكوير'],
      [/\/api\/admin\/security/, 'إجراء أمني'],
      [/\/api\/admin\/users/, 'تعديل بيانات مستخدم']
    ];
    for (var i = 0; i < rules.length; i++) if (rules[i][0].test(p)) return rules[i][1];
    var seg = p.replace(/^\/api\/admin\//, '').replace(/\/api\//, '');
    return (method === 'GET' ? 'قراءة ' : 'إجراء ') + (seg || 'لوحة الإدارة');
  }

  function save() {
    try {
      sessionStorage.setItem(CFG.storageKey, JSON.stringify(entries.slice(0, CFG.max)));
    } catch (e) { /* السجل محلي واختياري */ }
  }

  function push(ev) {
    if (!ev || state.paused) return null;
    var stamp = Number(ev.at) || Date.now();
    var head = entries[0];
    if (head && head.cat === (ev.cat || 'general') && head.title === String(ev.title || '') && stamp - head.at < 3000) {
      head.at = stamp;
      if (ev.detail) head.detail = String(ev.detail).slice(0, 260);
      save();
      return head;
    }
    var entry = {
      id: ev.id || uid(),
      at: Number(ev.at) || Date.now(),
      cat: CATS[ev.cat] ? ev.cat : 'general',
      level: ev.level === 'error' ? 'error' : (ev.level === 'warn' ? 'warn' : 'info'),
      title: String(ev.title || 'نشاط').slice(0, 180),
      detail: String(ev.detail || '').slice(0, 260),
      meta: ev.meta && typeof ev.meta === 'object' ? ev.meta : null
    };
    entries.unshift(entry);
    if (entries.length > CFG.max) entries.length = CFG.max;
    save();
    if (!state.open) { state.unseen++; renderBadge(); }
    renderRow(entry, true);
    renderFooter();
    try {
      window.dispatchEvent(new CustomEvent('apex:activity', { detail: entry }));
    } catch (e) { /* متصفح قديم */ }
    return entry;
  }

  /* ---------- استنتاج الأحداث من استجابات لوحة الإدارة ---------- */
  function grew(key, value) {
    var prev = base[key];
    base[key] = value;
    if (prev === null || prev === undefined || !Number.isFinite(value)) return 0;
    return Math.max(0, value - prev);
  }

  function sniff(url, data) {
    if (!data || typeof data !== 'object') return;
    var u = String(url || '');

    if (/\/api\/admin\/stats/.test(u) && data.stats) {
      var dp = grew('pending', Number(data.stats.pending) || 0);
      if (dp > 0) push({ cat: 'requests', title: dp === 1 ? 'طلب تسجيل جديد' : dp + ' طلبات تسجيل جديدة', detail: 'بانتظار المراجعة الآن: ' + data.stats.pending, meta: { kind: 'pending', count: dp } });
      var dc = grew('chats', Number(data.stats.openChats) || 0);
      if (dc > 0) push({ cat: 'general', title: 'رسالة دعم جديدة', detail: 'محادثات مفتوحة الآن: ' + data.stats.openChats, meta: { kind: 'chat' } });
    }

    if (/\/api\/admin\/users/.test(u) && /[?&]status=pending/.test(u) && Array.isArray(data.users)) {
      var dpu = grew('pending', data.users.length);
      if (dpu > 0) {
        var u0 = data.users[0] || {};
        push({ cat: 'requests', title: 'طلب تسجيل جديد', detail: [u0.name, u0.email, u0.country].filter(Boolean).join(' · ') || 'بانتظار المراجعة', meta: { kind: 'pending' } });
      }
    }

    if (/\/api\/admin\/order-alerts/.test(u) && data.unread !== undefined) {
      var da = grew('alerts', Number(data.unread) || 0);
      if (da > 0) {
        var top = (data.items && data.items[0]) || null;
        push({ cat: 'orders', title: 'تنفيذ أمر جديد', detail: top ? ((top.side === 'buy' ? 'شراء ' : 'بيع ') + (top.qty || '') + ' ' + (top.base || '') + ' @ ' + (top.price || '')) : 'تنبيه تنفيذ جديد', meta: { kind: 'order' } });
      }
    }

    if (/\/api\/admin\/orders/.test(u) && data.openCount !== undefined) {
      var dq = grew('openOrders', Number(data.openCount) || 0);
      if (dq > 0) push({ cat: 'orders', title: 'أمر معلّق جديد', detail: 'أوامر معلّقة الآن: ' + data.openCount, meta: { kind: 'open-order' } });
    }

    if (/security-logs/.test(u) && data.summary) {
      var ds = grew('critical', Number(data.summary.critical) || 0);
      if (ds > 0) push({ cat: 'security', level: 'warn', title: 'حدث أمني حرج', detail: 'محاولات خطيرة مسجّلة: ' + data.summary.critical, meta: { kind: 'security' } });
    }
  }

  function recordCall(method, url, status, ms) {
    if (!/\/api\//.test(url)) return;
    if (/\/api\/admin\/live/.test(url)) return;
    if (status === 401 || status === 403) return;   // انتهاء الجلسة يتولاه admin-core
    var failed = status === 0 || status >= 400;
    if (method === 'GET' && !failed) return;   // لا نغرق السجل بقراءات الاستطلاع
    var path = url.replace(/^https?:\/\/[^/]+/i, '');
    var cat = catOf(path);
    push({
      cat: cat,
      level: failed ? 'error' : 'info',
      title: actionLabel(method, path) + (failed ? ' — فشل' : ' — تم'),
      detail: method + ' ' + path.split('?')[0] + ' · ' + (status || 'انقطاع') + ' · ' + ms + 'ms',
      meta: { kind: 'api', method: method, status: status, ms: ms }
    });
  }

  /* ---------- اعتراض fetch و XHR ---------- */
  function installFetch() {
    if (!window.fetch || window.fetch.__apexWrapped) return;
    var native = window.fetch;
    var wrapped = function (input, init) {
      var url = typeof input === 'string' ? input : (input && input.url) || '';
      var method = String((init && init.method) || (input && input.method) || 'GET').toUpperCase();
      var t0 = Date.now();
      var out = native.apply(this, arguments);
      try {
        out.then(function (res) {
          try {
            recordCall(method, url, res.status, Date.now() - t0);
            var ct = (res.headers && res.headers.get('content-type')) || '';
            if (res.ok && /json/i.test(ct) && /(stats|users|order-alerts|\/admin\/orders|security-logs)/.test(url)) {
              res.clone().json().then(function (d) { sniff(url, d); }).catch(function () { });
            }
          } catch (e) { }
        }, function () {
          recordCall(method, url, 0, Date.now() - t0);
        });
      } catch (e) { }
      return out;
    };
    wrapped.__apexWrapped = true;
    window.fetch = wrapped;
  }

  function installXHR() {
    if (!window.XMLHttpRequest || XMLHttpRequest.prototype.__apexWrapped) return;
    var open = XMLHttpRequest.prototype.open, send = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (method, url) {
      this.__apex = { method: String(method || 'GET').toUpperCase(), url: String(url || ''), t0: 0 };
      return open.apply(this, arguments);
    };
    var wrappedSend = function () {
      var xhr = this, info = xhr.__apex;
      if (info) {
        info.t0 = Date.now();
        xhr.addEventListener('loadend', function () {
          try { recordCall(info.method, info.url, xhr.status, Date.now() - info.t0); } catch (e) { }
        });
      }
      return send.apply(this, arguments);
    };
    wrappedSend.__apexWrapped = true;
    XMLHttpRequest.prototype.send = wrappedSend;
  }

  /* ---------- الواجهة ---------- */
  var TEMPLATE = '' +
    '<style>' +
    ':host{all:initial}' +
    '.wrap{position:fixed;inset:auto auto 16px 16px;z-index:2147483000;direction:rtl;font-family:\'Segoe UI\',Tahoma,system-ui,sans-serif;color:#eef2f6}' +
    '.dock{width:52px;height:52px;border-radius:16px;border:1px solid #2b3441;background:linear-gradient(180deg,#1b232d,#121821);display:flex;align-items:center;justify-content:center;cursor:pointer;box-shadow:0 10px 26px rgba(0,0,0,.45);position:relative;padding:0}' +
    '.dock:hover{border-color:#3d4a5c}.dock svg{width:23px;height:23px;stroke:#9fb0c6;fill:none;stroke-width:1.8}' +
    '.badge{position:absolute;top:-6px;right:-6px;min-width:20px;height:20px;border-radius:10px;background:#f6465d;color:#fff;font-size:11px;font-weight:800;display:none;align-items:center;justify-content:center;padding:0 5px}' +
    '.badge.on{display:flex}' +
    '.panel{position:fixed;inset:auto auto 16px 16px;width:min(420px,calc(100vw - 32px));height:min(560px,calc(100vh - 32px));height:min(560px,calc(100dvh - 32px));background:#10161e;border:1px solid #273140;border-radius:18px;display:none;flex-direction:column;overflow:hidden;box-shadow:0 24px 60px rgba(0,0,0,.6)}' +
    '.panel.on{display:flex}' +
    'header{display:flex;align-items:center;gap:8px;padding:12px 12px 10px;border-bottom:1px solid #202935}' +
    'header b{font-size:14px}' +
    '.live{font-size:10.5px;font-weight:800;color:#0ecb81;background:rgba(14,203,129,.12);border:1px solid rgba(14,203,129,.3);border-radius:999px;padding:2px 7px}' +
    '.live.off{color:#f0b429;background:rgba(240,180,41,.1);border-color:rgba(240,180,41,.3)}' +
    '.sp{flex:1}' +
    'button{font-family:inherit;cursor:pointer}' +
    '.ico{width:28px;height:28px;border-radius:9px;border:1px solid #2c3644;background:#18202a;color:#c8d3e0;font-size:12px;display:flex;align-items:center;justify-content:center;padding:0}' +
    '.ico:hover{background:#1f2935}' +
    '.tabs{display:flex;gap:6px;padding:9px 12px;overflow:auto;border-bottom:1px solid #202935;scrollbar-width:none}' +
    '.tabs::-webkit-scrollbar{display:none}' +
    '.tab{white-space:nowrap;border:1px solid #2a3441;background:#151d26;color:#93a0b1;border-radius:999px;padding:5px 10px;font-size:11.5px;font-weight:700}' +
    '.tab.on{background:rgba(75,139,244,.16);border-color:rgba(75,139,244,.5);color:#cfe0ff}' +
    '.find{padding:8px 12px;border-bottom:1px solid #202935}' +
    '.find input{width:100%;box-sizing:border-box;background:#151d26;border:1px solid #2a3441;border-radius:10px;color:#eef2f6;padding:8px 10px;font-size:12px;font-family:inherit;outline:none}' +
    '.find input:focus{border-color:#4b8bf4}' +
    '.list{flex:1;overflow:auto;padding:6px 8px}' +
    '.row{padding:8px 9px;border-radius:10px;border:1px solid transparent}' +
    '.row:hover{background:#151d26}' +
    '.row .top{display:flex;align-items:center;gap:7px;font-size:12.5px}' +
    '.row time{color:#7f8b9b;font-size:11px;font-variant-numeric:tabular-nums}' +
    '.row b{font-weight:700;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
    '.row p{margin:3px 0 0 26px;color:#8b98a8;font-size:11.5px;word-break:break-word}' +
    '.pill{font-size:10px;font-weight:800;border-radius:6px;padding:1px 6px;border:1px solid}' +
    '.pill.requests{color:#8fc0ff;border-color:rgba(75,139,244,.4);background:rgba(75,139,244,.12)}' +
    '.pill.orders{color:#f8d979;border-color:rgba(224,166,21,.4);background:rgba(224,166,21,.12)}' +
    '.pill.money{color:#6ee7b7;border-color:rgba(14,203,129,.4);background:rgba(14,203,129,.12)}' +
    '.pill.security{color:#ffb4a8;border-color:rgba(246,70,93,.45);background:rgba(246,70,93,.12)}' +
    '.pill.general{color:#b7c2d0;border-color:#333e4d;background:#1a232e}' +
    '.row.error{border-color:rgba(246,70,93,.35);background:rgba(246,70,93,.06)}' +
    'footer{display:flex;align-items:center;gap:8px;padding:8px 12px;border-top:1px solid #202935;color:#7f8b9b;font-size:11px}' +
    '.empty{color:#7f8b9b;font-size:12px;text-align:center;padding:34px 18px;line-height:1.9}' +
    '@media (max-width:520px){.panel{inset:auto auto 8px 8px;width:calc(100vw - 16px);height:calc(100dvh - 16px)}}' +
    '</style>' +
    '<div class="wrap">' +
    '<button class="dock" type="button" aria-label="سجل النشاط">' +
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 19V5M4 19h16M8 15l3-4 3 2 4-6"/></svg>' +
    '<span class="badge">0</span></button>' +
    '<section class="panel" role="dialog" aria-label="سجل النشاط المباشر">' +
    '<header><b>سجل النشاط</b><span class="live">مباشر</span><div class="sp"></div>' +
    '<button class="ico" data-act="pause" type="button" title="إيقاف التسجيل">⏸</button>' +
    '<button class="ico" data-act="export" type="button" title="تصدير JSON">⬇</button>' +
    '<button class="ico" data-act="clear" type="button" title="مسح السجل">🗑</button>' +
    '<button class="ico" data-act="close" type="button" title="إغلاق">✕</button></header>' +
    '<div class="tabs"></div>' +
    '<div class="find"><input type="search" placeholder="بحث في النشاط…" aria-label="بحث في النشاط"/></div>' +
    '<div class="list"></div>' +
    '<footer><span class="count">0 عملية</span><div class="sp"></div><span>محلي فقط · لا يُرسل للخادم</span></footer>' +
    '</section></div>';

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = String(text);
    return n;
  }

  function ensureUI() {
    if (host) return;
    host = document.createElement('div');
    host.id = 'apex-activity-host';
    host.style.cssText = 'position:fixed;z-index:2147483000;left:0;bottom:0;width:0;height:0';
    shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = TEMPLATE;
    var mount = CFG.mount ? document.querySelector(CFG.mount) : null;
    (mount || document.body).appendChild(host);

    shadow.querySelector('.dock').addEventListener('click', function () { toggle(); });
    shadow.querySelector('[data-act="close"]').addEventListener('click', function () { close(); });
    shadow.querySelector('[data-act="clear"]').addEventListener('click', function () { clear(); });
    shadow.querySelector('[data-act="pause"]').addEventListener('click', function () { state.paused ? resume() : pause(); });
    shadow.querySelector('[data-act="export"]').addEventListener('click', exportJson);
    shadow.querySelector('.find input').addEventListener('input', function (e) {
      state.query = String(e.target.value || '').trim().toLowerCase();
      renderAll();
    });
    shadow.addEventListener('keydown', function (e) { if (e.key === 'Escape') close(); });

    var tabs = shadow.querySelector('.tabs');
    [['all', 'الكل'], ['requests', 'طلبات'], ['orders', 'أوامر'], ['money', 'أموال'], ['security', 'أمان'], ['error', 'أخطاء']].forEach(function (pair) {
      var b = el('button', 'tab' + (pair[0] === 'all' ? ' on' : ''), pair[1]);
      b.type = 'button';
      b.setAttribute('data-filter', pair[0]);
      b.addEventListener('click', function () {
        state.filter = pair[0];
        tabs.querySelectorAll('.tab').forEach(function (t) { t.classList.toggle('on', t === b); });
        renderAll();
      });
      tabs.appendChild(b);
    });

    listEl = shadow.querySelector('.list');
    badgeEl = shadow.querySelector('.badge');
    footerEl = shadow.querySelector('.count');
    statusEl = shadow.querySelector('.live');
  }

  function renderBadge() {
    if (!badgeEl) return;
    badgeEl.textContent = state.unseen > 99 ? '99+' : String(state.unseen);
    badgeEl.classList.toggle('on', state.unseen > 0);
  }

  function renderFooter() {
    if (!footerEl) return;
    footerEl.textContent = entries.length + ' عملية';
    if (statusEl) { statusEl.textContent = state.paused ? 'موقوف' : 'مباشر'; statusEl.classList.toggle('off', state.paused); }
  }

  function matches(e) {
    if (state.filter === 'error') { if (e.level !== 'error') return false; }
    else if (state.filter !== 'all' && e.cat !== state.filter) return false;
    if (state.query) {
      var hay = (e.title + ' ' + e.detail + ' ' + (CATS[e.cat] || '')).toLowerCase();
      if (hay.indexOf(state.query) < 0) return false;
    }
    return true;
  }

  function renderRow(entry, prepend) {
    if (!listEl) return;
    var empty = listEl.querySelector('.empty');
    if (empty) empty.remove();
    if (!matches(entry)) return;
    var row = el('article', 'row' + (entry.level === 'error' ? ' error' : ''));
    var top = el('div', 'top');
    top.appendChild(el('time', '', nowTime(entry.at)));
    top.appendChild(el('span', 'pill ' + entry.cat, CATS[entry.cat] || 'عام'));
    top.appendChild(el('b', '', entry.title));
    row.appendChild(top);
    if (entry.detail) row.appendChild(el('p', '', entry.detail));
    if (prepend) listEl.insertBefore(row, listEl.firstChild);
    else listEl.appendChild(row);
  }

  function renderAll() {
    if (!listEl) return;
    listEl.textContent = '';
    var shown = 0;
    for (var i = 0; i < entries.length; i++) {
      if (!matches(entries[i])) continue;
      renderRow(entries[i], false);
      shown++;
    }
    if (!shown) listEl.appendChild(el('div', 'empty', entries.length ? 'لا نتائج مطابقة للفلتر أو البحث.' : 'لا نشاط بعد. ستظهر هنا الطلبات والأوامر والعمليات فور وصولها.'));
    renderFooter();
  }

  /* ---------- تحكّم ---------- */
  function open() {
    ensureUI();
    shadow.querySelector('.panel').classList.add('on');
    shadow.querySelector('.dock').style.display = 'none';
    state.open = true; state.unseen = 0; renderBadge(); renderAll();
    try { window.dispatchEvent(new CustomEvent('apex:activity-panel', { detail: { open: true } })); } catch (e) { }
    var input = shadow.querySelector('.find input');
    if (input) setTimeout(function () { input.focus({ preventScroll: true }); }, 30);
  }
  function close() {
    if (!shadow) return;
    shadow.querySelector('.panel').classList.remove('on');
    shadow.querySelector('.dock').style.display = '';
    state.open = false;
    try { window.dispatchEvent(new CustomEvent('apex:activity-panel', { detail: { open: false } })); } catch (e) { }
  }
  function toggle() { state.open ? close() : open(); }
  function pause() { state.paused = true; renderFooter(); }
  function resume() { state.paused = false; renderFooter(); }
  function clear() {
    entries = []; save(); state.unseen = 0; renderBadge(); renderAll();
  }
  function exportJson() {
    try {
      var blob = new Blob([JSON.stringify(entries, null, 2)], { type: 'application/json' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'apex-activity-' + new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-') + '.json';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
    } catch (e) { }
  }

  function restore() {
    try {
      var raw = sessionStorage.getItem(CFG.storageKey);
      if (!raw) return;
      var rows = JSON.parse(raw);
      if (Array.isArray(rows)) entries = rows.filter(function (r) { return r && r.title && r.at; }).slice(0, CFG.max);
    } catch (e) { entries = []; }
  }

  function boot() {
    restore();
    installFetch();
    installXHR();
    ensureUI();
    renderAll();
    renderBadge();
  }

  window.APEX_ACTIVITY = {
    push: push, list: function () { return entries.slice(); },
    clear: clear, pause: pause, resume: resume,
    open: open, close: close, toggle: toggle,
    setFilter: function (f) { state.filter = f; renderAll(); },
    version: '1.0'
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();
})();
