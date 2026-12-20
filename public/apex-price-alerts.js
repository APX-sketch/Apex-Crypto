/* ================= apex-price-alerts.js =================
   تنبيهات الأسعار اللحظية — واجهة مستقلة لصفحة الأسواق.
   - زر عائم (جرس) + لوحة سفلية لإضافة/إدارة التنبيهات.
   - تُخزَّن التنبيهات في نفس مفتاح markets-page.js  (apex_alerts_<uid>)
     حتى يستخدمها محرّك الفحص الموجود هناك بلا أي تكرار.
   - تُطلق إشعار المتصفح + صوت قصير عبر المحرّك نفسه.
   ========================================================= */
(function () {
  if (window.__apexPriceAlerts) return;
  window.__apexPriceAlerts = 1;

  /* ---------- أدوات ---------- */
  function sess() { try { return JSON.parse(localStorage.getItem('skygo_session') || '{}') || {}; } catch (e) { return {}; } }
  function uid(e) { var h = 0; e = (e || '').toLowerCase(); for (var i = 0; i < e.length; i++) { h = (h * 31 + e.charCodeAt(i)) >>> 0; } return (100000000 + (h % 900000000)); }
  function akey() { return 'apex_alerts_' + uid(sess().email); }
  function load() { try { return JSON.parse(localStorage.getItem(akey()) || '{}') || {}; } catch (e) { return {}; } }
  function save(o) { try { localStorage.setItem(akey(), JSON.stringify(o)); } catch (e) { } try { window.dispatchEvent(new Event('apex-alerts-changed')); } catch (e) { } }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; }); }
  function rows() { try { return (window.ApexMarketRows && window.ApexMarketRows()) || []; } catch (e) { return []; } }
  function fmtP(v) {
    var n = Number(v); if (!isFinite(n)) return '—';
    var d = n >= 1000 ? 2 : n >= 1 ? 2 : n >= 0.1 ? 4 : n >= 0.01 ? 5 : 6;
    return n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  }
  function toastMsg(t) {
    if (typeof window.toast === 'function') { try { window.toast(t); return; } catch (e) { } }
    var d = document.createElement('div');
    d.textContent = t; d.style.cssText = 'position:fixed;left:50%;transform:translateX(-50%);bottom:120px;z-index:1000;background:#f0b90b;color:#151a20;font:800 13px/1.5 system-ui;padding:10px 16px;border-radius:12px;box-shadow:0 10px 30px rgba(0,0,0,.35)';
    document.body.appendChild(d); setTimeout(function () { d.remove(); }, 2600);
  }

  /* ---------- الأنماط ---------- */
  var CSS = '' +
    '#apaFab{position:fixed;left:14px;bottom:84px;z-index:920;width:52px;height:52px;border:0;border-radius:50%;' +
      'background:linear-gradient(135deg,#f0b90b,#e0a615);color:#151a20;display:flex;align-items:center;justify-content:center;' +
      'box-shadow:0 10px 26px rgba(240,185,11,.30),0 2px 10px rgba(0,0,0,.28);cursor:pointer}' +
    '#apaFab svg{width:23px;height:23px;fill:none;stroke:#151a20;stroke-width:1.9;stroke-linecap:round;stroke-linejoin:round}' +
    '#apaFab:active{transform:scale(.96)}' +
    '#apaBadge{position:absolute;top:-3px;right:-3px;min-width:19px;height:19px;border-radius:999px;background:#f6465d;color:#fff;' +
      'font:900 10.5px/19px system-ui;text-align:center;padding:0 4px;box-shadow:0 0 0 2px var(--bg,#0b0e11);display:none}' +
    '#apaBadge.on{display:block}' +
    '#apaFab.live{animation:apaPulse 1.4s ease-out 2}' +
    '@keyframes apaPulse{0%{box-shadow:0 0 0 0 rgba(240,185,11,.55)}100%{box-shadow:0 0 0 16px rgba(240,185,11,0)}}' +
    '.apa-back{position:fixed;inset:0;z-index:930;background:rgba(4,7,11,.62);backdrop-filter:blur(3px);opacity:0;visibility:hidden;transition:opacity .22s}' +
    '.apa-back.on{opacity:1;visibility:visible}' +
    '.apa-sheet{position:fixed;left:0;right:0;bottom:0;z-index:940;max-height:88vh;overflow-y:auto;background:var(--panel,#12161c);' +
      'color:var(--txt,#eaecef);border-radius:20px 20px 0 0;border-top:1px solid var(--border,#232a34);padding:14px 14px calc(14px + env(safe-area-inset-bottom));' +
      'transform:translateY(102%);transition:transform .26s cubic-bezier(.22,.61,.36,1);box-shadow:0 -18px 50px rgba(0,0,0,.45)}' +
    '.apa-sheet.on{transform:none}' +
    '.apa-h{display:flex;align-items:center;justify-content:space-between;margin-bottom:12px}' +
    '.apa-h b{font-size:16px;font-weight:900}' +
    '.apa-h span{display:block;font-size:11px;color:var(--muted,#8a94a3);margin-top:3px;font-weight:700}' +
    '.apa-x{width:34px;height:34px;border:0;border-radius:11px;background:var(--btn,#1b2027);color:var(--txt,#eaecef);font:900 16px/1 system-ui;cursor:pointer}' +
    '.apa-lb{display:block;font-size:11px;font-weight:800;color:var(--muted,#8a94a3);margin:0 2px 6px}' +
    '.apa-sel,.apa-inp{width:100%;border:1px solid var(--border,#232a34);background:var(--card,#171c23);color:var(--txt,#eaecef);' +
      'border-radius:12px;padding:12px;font:800 13.5px/1.2 system-ui;outline:none}' +
    '.apa-sel{appearance:none}' +
    '.apa-grid2{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:10px}' +
    '.apa-cur{margin:8px 2px 0;font-size:11.5px;color:var(--muted,#8a94a3);font-weight:800;direction:ltr;text-align:right}' +
    '.apa-chips{display:flex;gap:6px;flex-wrap:wrap;margin:10px 0 2px;direction:ltr;justify-content:flex-start}' +
    '.apa-chip{border:1px solid var(--border,#232a34);background:transparent;color:var(--muted,#8a94a3);border-radius:999px;' +
      'padding:6px 10px;font:800 11px/1 system-ui;cursor:pointer;direction:ltr}' +
    '.apa-chip.on{border-color:rgba(240,185,11,.6);color:#f0b90b;background:rgba(240,185,11,.10)}' +
    '.apa-save{width:100%;margin-top:12px;border:0;border-radius:13px;padding:13px;background:#f0b90b;color:#151a20;font:900 14px/1 system-ui;cursor:pointer}' +
    '.apa-save:disabled{background:rgba(240,185,11,.16);color:rgba(240,185,11,.85);cursor:default;box-shadow:inset 0 0 0 1px rgba(240,185,11,.30)}' +
    '.apa-note{margin-top:9px;font-size:10.5px;line-height:1.7;color:var(--muted,#8a94a3);text-align:center}' +
    '.apa-list{margin-top:16px;border-top:1px solid var(--border,#232a34);padding-top:12px}' +
    '.apa-item{display:flex;align-items:center;gap:10px;padding:11px;border:1px solid var(--border,#232a34);border-radius:13px;margin-bottom:8px;background:var(--card,#171c23)}' +
    '.apa-item.done{border-color:rgba(14,203,129,.35);background:rgba(14,203,129,.07)}' +
    '.apa-ic{width:34px;height:34px;border-radius:11px;flex:0 0 auto;display:flex;align-items:center;justify-content:center;' +
      'background:rgba(240,185,11,.12);color:#f0b90b;font:900 12px/1 system-ui}' +
    '.apa-m{flex:1;min-width:0}' +
    '.apa-m b{display:block;font-size:12.5px;font-weight:900;direction:ltr;text-align:right}' +
    '.apa-m small{display:block;font-size:10.5px;color:var(--muted,#8a94a3);margin-top:3px;font-weight:700}' +
    '.apa-del{width:30px;height:30px;border:0;border-radius:9px;background:transparent;color:#f6465d;font:900 15px/1 system-ui;cursor:pointer}' +
    '.apa-empty{text-align:center;font-size:11.5px;color:var(--muted,#8a94a3);padding:14px 0 6px;line-height:1.8}' +
    'html[data-theme=light] .apa-sheet{background:#fff;color:#111a24;border-color:#e6e9ef}' +
    'html[data-theme=light] .apa-sel,html[data-theme=light] .apa-inp,html[data-theme=light] .apa-item{background:#f7f8fa;border-color:#e6e9ef;color:#111a24}' +
    'html[data-theme=light] .apa-x{background:#f1f3f6;color:#111a24}' +
    'html[data-theme=light] #apaBadge{box-shadow:0 0 0 2px #fff}' +
    '@media(min-width:720px){.apa-sheet{left:50%;right:auto;width:520px;max-width:92vw;border-radius:20px;' +
      'transform:translate(-50%,102%);bottom:24px}.apa-sheet.on{transform:translate(-50%,0)}}';

  function injectCss() {
    if (document.getElementById('apaCss')) return;
    var s = document.createElement('style'); s.id = 'apaCss'; s.textContent = CSS; document.head.appendChild(s);
  }

  /* ---------- البناء ---------- */
  var fab, badge, back, sheet, coinSel, dirSel, inp, saveBtn, listEl, curEl;

  function build() {
    injectCss();
    fab = document.createElement('button');
    fab.id = 'apaFab'; fab.type = 'button'; fab.setAttribute('aria-label', 'تنبيهات الأسعار');
    fab.innerHTML = '<svg viewBox="0 0 24 24"><path d="M18 8a6 6 0 1 0-12 0c0 7-3 8-3 8h18s-3-1-3-8"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/></svg><span id="apaBadge"></span>';
    document.body.appendChild(fab);
    badge = fab.querySelector('#apaBadge');

    back = document.createElement('div'); back.className = 'apa-back'; document.body.appendChild(back);

    sheet = document.createElement('div'); sheet.className = 'apa-sheet'; sheet.setAttribute('role', 'dialog');
    sheet.innerHTML = '' +
      '<div class="apa-h"><div><b>تنبيهات الأسعار</b><span>يصلك إشعار لحظة وصول السعر — تتحدّث الأسعار كل بضع ثوانٍ.</span></div>' +
        '<button class="apa-x" type="button" aria-label="إغلاق">✕</button></div>' +
      '<label class="apa-lb" for="apaCoin">العملة</label>' +
      '<select class="apa-sel" id="apaCoin"></select>' +
      '<div class="apa-cur" id="apaCur">—</div>' +
      '<div class="apa-grid2">' +
        '<select class="apa-sel" id="apaDir"><option value="up">يرتفع إلى</option><option value="dn">ينخفض إلى</option></select>' +
        '<input class="apa-inp" id="apaVal" type="text" inputmode="decimal" autocomplete="off" placeholder="السعر"/>' +
      '</div>' +
      '<div class="apa-chips" id="apaChips">' +
        '<button type="button" class="apa-chip" data-p="1">+1%</button>' +
        '<button type="button" class="apa-chip" data-p="2">+2%</button>' +
        '<button type="button" class="apa-chip" data-p="5">+5%</button>' +
        '<button type="button" class="apa-chip" data-p="-1">−1%</button>' +
        '<button type="button" class="apa-chip" data-p="-2">−2%</button>' +
      '</div>' +
      '<button class="apa-save" id="apaSave" type="button">إضافة التنبيه</button>' +
      '<div class="apa-note">تنبيه واحد لكل عملة (يُستبدل عند الإضافة من جديد). الإشعارات تعمل والصفحة مفتوحة.</div>' +
      '<div class="apa-list" id="apaList"></div>';
    document.body.appendChild(sheet);

    coinSel = sheet.querySelector('#apaCoin'); dirSel = sheet.querySelector('#apaDir');
    inp = sheet.querySelector('#apaVal'); saveBtn = sheet.querySelector('#apaSave');
    listEl = sheet.querySelector('#apaList'); curEl = sheet.querySelector('#apaCur');

    fab.addEventListener('click', openSheet);
    back.addEventListener('click', closeSheet);
    sheet.querySelector('.apa-x').addEventListener('click', closeSheet);
    coinSel.addEventListener('change', function () { syncCur(); markChips(null); });
    inp.addEventListener('input', function () { markChips(null); syncSave(); });
    sheet.querySelector('#apaChips').addEventListener('click', function (e) {
      var b = e.target.closest('.apa-chip'); if (!b) return;
      var p = Number(b.dataset.p), r = curRow(); if (!r || !r.price) return;
      var t = r.price * (1 + p / 100);
      inp.value = fmtP(t).replace(/,/g, '');
      dirSel.value = p > 0 ? 'up' : 'dn';
      markChips(p); syncSave();
    });
    saveBtn.addEventListener('click', addAlert);
    listEl.addEventListener('click', function (e) {
      var d = e.target.closest('.apa-del'); if (!d) return;
      var o = load(); delete o[d.dataset.sym]; save(o); renderList(); syncBadge();
      toastMsg('حُذف التنبيه');
    });
    /* الزر يخصّ أسواق الكريبتو — يُخفى في تبويبي التمويل التقليدي والتوقّع */
    function syncFab() {
      var act = document.querySelector('.cat.active');
      var c = act ? act.dataset.c : '';
      fab.style.display = (c === 'tradfi' || c === 'predict') ? 'none' : '';
      if (c === 'tradfi' || c === 'predict') closeSheet();
    }
    document.addEventListener('click', function (e) {
      if (e.target.closest && e.target.closest('#cats .cat')) setTimeout(syncFab, 0);
    });
    syncFab();
    syncBadge();
  }

  function curRow() {
    var sym = coinSel.value; return rows().find(function (r) { return r.sym === sym; }) || null;
  }
  function syncCur() {
    var r = curRow();
    curEl.textContent = (r && Number(r.price) > 0) ? ('السعر الحالي ' + fmtP(r.price) + ' ' + (r.quote || 'USDT')) : '—';
    if (r && !inp.value) inp.placeholder = fmtP(r.price);
  }
  function markChips(p) {
    sheet.querySelectorAll('.apa-chip').forEach(function (c) { c.classList.toggle('on', Number(c.dataset.p) === Number(p)); });
  }
  function syncSave() { saveBtn.disabled = !(Number(inp.value) > 0); }

  function fillCoins() {
    var list = rows().filter(function (r) { return Number(r.price) > 0; });
    if (!list.length) return;
    list.sort(function (a, b) { return a.base === 'APX' ? -1 : b.base === 'APX' ? 1 : (Number(b.vol) || 0) - (Number(a.vol) || 0); });
    var keep = coinSel.value;
    coinSel.innerHTML = list.slice(0, 120).map(function (r) {
      return '<option value="' + esc(r.sym) + '">' + esc(r.base) + '/' + esc(r.quote || 'USDT') + (Number(r.price) > 0 ? (' — ' + fmtP(r.price)) : '') + '</option>';
    }).join('');
    if (keep) coinSel.value = keep;
    syncCur();
  }

  function openSheet() {
    back.classList.add('on'); sheet.classList.add('on');
    fillCoins(); renderList(); syncSave();
    setTimeout(function () { try { sheet.scrollTop = 0; } catch (e) { } }, 60);
  }
  function closeSheet() { back.classList.remove('on'); sheet.classList.remove('on'); }

  function addAlert() {
    var r = curRow(); var t = Number(inp.value);
    if (!r) { toastMsg('اختر عملة أولًا'); return; }
    if (!(t > 0)) { toastMsg('أدخل سعرًا صحيحًا'); return; }
    var dir = dirSel.value === 'dn' ? 'dn' : 'up';
    if (dir === 'up' && t <= r.price) { toastMsg('سعر التنبيه يجب أن يكون أعلى من السعر الحالي'); return; }
    if (dir === 'dn' && t >= r.price) { toastMsg('سعر التنبيه يجب أن يكون أقل من السعر الحالي'); return; }
    var o = load();
    o[r.sym] = { dir: dir, target: t, base: r.base, quote: r.quote || 'USDT', triggered: false, at: Date.now(), from: r.price };
    save(o);
    if ('Notification' in window && Notification.permission === 'default') { try { Notification.requestPermission(); } catch (e) { } }
    inp.value = ''; markChips(null); syncSave(); renderList(); syncBadge();
    toastMsg('تم تنبيه ' + r.base + ' عند ' + fmtP(t) + ' ' + (r.quote || 'USDT'));
  }

  function renderList() {
    var o = load(), keys = Object.keys(o);
    if (!keys.length) { listEl.innerHTML = '<div class="apa-empty">لا يوجد تنبيهات بعد.<br>اختر عملة، حدّد السعر، وسيصلك إشعار لحظي.</div>'; return; }
    keys.sort(function (a, b) { return (o[a].triggered ? 1 : 0) - (o[b].triggered ? 1 : 0); });
    listEl.innerHTML = keys.map(function (sym) {
      var a = o[sym];
      var dirTxt = a.dir === 'dn' ? 'ينخفض إلى' : 'يرتفع إلى';
      var cur = rows().find(function (x) { return x.sym === sym; });
      return '<div class="apa-item' + (a.triggered ? ' done' : '') + '">' +
        '<span class="apa-ic">' + esc(String(a.base || sym).slice(0, 4)) + '</span>' +
        '<div class="apa-m"><b>' + esc(a.base || sym) + '/' + esc(a.quote || 'USDT') + ' · ' + fmtP(a.target) + '</b>' +
        '<small>' + dirTxt + ' · ' + (a.triggered ? 'تم التنبيه ✓' : (cur ? 'الحالي ' + fmtP(cur.price) : 'بانتظار التحديث')) + '</small></div>' +
        '<button class="apa-del" type="button" data-sym="' + esc(sym) + '" aria-label="حذف">✕</button></div>';
    }).join('');
  }

  function syncBadge() {
    var o = load(), n = Object.keys(o).filter(function (k) { return !o[k].triggered; }).length;
    badge.textContent = n > 99 ? '99+' : String(n);
    badge.classList.toggle('on', n > 0);
  }

  /* ---------- المزامنة والدورة ---------- */
  function boot() {
    build();
    var tries = 0;
    var t = setInterval(function () {
      tries++;
      if (rows().length || tries > 40) { clearInterval(t); fillCoins(); }
    }, 500);
    setInterval(function () {
      if (sheet.classList.contains('on')) { renderList(); }
      syncBadge();
    }, 4000);
    window.addEventListener('apex-alerts-changed', function () { syncBadge(); if (sheet.classList.contains('on')) renderList(); });
    window.addEventListener('storage', function (e) { if (e.key === akey()) { syncBadge(); if (sheet.classList.contains('on')) renderList(); } });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeSheet(); });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
