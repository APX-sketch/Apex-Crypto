/* ============================================================
   Apex Admin — الإحالات والسحب على 100 USDT
   ملف إضافي مستقل: يعرض من شارك رابط الإحالة، والأصدقاء الذين
   سجّلوا عبر رابطه فعلاً، ومن دخل السحب، ويمنح الأدمن الجائزة
   يدوياً (زر «منح الجائزة») — لا يُمنح أي شيء تلقائياً.
   ============================================================ */
(function () {
  'use strict';
  if (window.APEX_ADMIN_REFERRALS) return;
  window.APEX_ADMIN_REFERRALS = true;

  var LIST_URL = '/api/admin/referrals';
  var state = { loading: false, data: null, query: '', filter: 'all', busy: {} };

  function $(id) { return document.getElementById(id); }
  function token() { try { return localStorage.getItem('apex_admin_token') || ''; } catch (e) { return ''; } }
  function say(msg) { try { if (typeof toast === 'function') { toast(msg); return; } } catch (e) {} }
  function nf(n) { var v = Number(n) || 0; return v.toLocaleString('en-US', { maximumFractionDigits: 2 }); }
  function fmtDate(ms) {
    if (!ms) return '—';
    try { return new Intl.DateTimeFormat('ar', { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(Number(ms))); }
    catch (e) { var d = new Date(Number(ms)); return d.getDate() + '/' + (d.getMonth() + 1) + '/' + d.getFullYear(); }
  }
  function mk(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = String(text);
    return n;
  }

  /* ---------- CSS (مرة واحدة) ---------- */
  function injectCss() {
    if ($('apxAdminRefCss')) return;
    var css = '' +
      '.ref-view{display:grid;gap:14px}' +
      '.ref-metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px}' +
      '.ref-stat{background:var(--panel);border:1px solid var(--border);border-radius:14px;padding:14px 16px}' +
      '.ref-stat span{display:block;font-size:11.5px;color:var(--muted);margin-bottom:6px;font-weight:700}' +
      '.ref-stat b{display:block;font-size:22px;font-weight:900;color:var(--gold1);direction:ltr;text-align:right;line-height:1.2}' +
      '.ref-stat small{display:block;font-size:11px;color:var(--muted);margin-top:4px}' +
      '.ref-bar{display:flex;flex-wrap:wrap;gap:8px;align-items:center;padding:12px 16px;border-bottom:1px solid var(--border)}' +
      '.ref-bar input{flex:1 1 220px;min-width:0;height:38px;border-radius:10px;border:1px solid var(--border);background:var(--panel2);color:var(--txt);padding:0 12px;font-family:inherit;font-size:12.5px;outline:none}' +
      '.ref-bar input:focus{border-color:var(--gold2)}' +
      '.ref-seg{display:flex;gap:6px;flex-wrap:wrap}' +
      '.ref-seg button{border:1px solid var(--border);background:var(--panel2);color:var(--txt);border-radius:999px;padding:7px 13px;font-family:inherit;font-size:12px;font-weight:800;cursor:pointer}' +
      '.ref-seg button.on{background:linear-gradient(135deg,var(--gold1),var(--gold2));color:#231a02;border-color:transparent}' +
      '.ref-list{display:grid;gap:10px;padding:14px 16px}' +
      '.ref-g{background:var(--panel2);border:1px solid var(--border);border-radius:13px;overflow:hidden}' +
      '.ref-g summary{list-style:none;cursor:pointer;display:flex;align-items:center;gap:12px;padding:13px 14px}' +
      '.ref-g summary::-webkit-details-marker{display:none}' +
      '.ref-g summary::after{content:"+";color:var(--gold1);font-size:18px;font-weight:900;flex:0 0 auto}' +
      '.ref-g[open] summary::after{content:"−"}' +
      '.ref-av{width:38px;height:38px;border-radius:50%;flex:0 0 auto;display:flex;align-items:center;justify-content:center;font-weight:900;font-size:15px;color:#231a02;background:linear-gradient(135deg,var(--gold1),var(--gold2))}' +
      '.ref-who{flex:1;min-width:0}' +
      '.ref-who b{display:block;font-size:13.5px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
      '.ref-who span{display:block;font-size:11px;color:var(--muted);margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
      '.ref-code{font-family:Consolas,"Segoe UI",monospace;color:var(--gold1);font-weight:800;direction:ltr}' +
      '.ref-cnt{display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end;flex:0 0 auto}' +
      '.ref-badge{font-size:10.5px;font-weight:800;padding:3px 9px;border-radius:999px;white-space:nowrap;border:1px solid var(--border);color:var(--muted)}' +
      '.ref-badge.q{color:#4b8bf4;border-color:rgba(75,139,244,.35);background:rgba(75,139,244,.10)}' +
      '.ref-badge.w{color:var(--green);border-color:rgba(14,203,129,.35);background:rgba(14,203,129,.10)}' +
      '.ref-friends{border-top:1px solid var(--border)}' +
      '.ref-f{display:flex;align-items:center;gap:10px;padding:11px 14px;border-bottom:1px solid var(--border);flex-wrap:wrap}' +
      '.ref-f:last-child{border-bottom:0}' +
      '.ref-f .ref-fi{flex:1 1 180px;min-width:0}' +
      '.ref-f .ref-fi b{display:block;font-size:12.5px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
      '.ref-f .ref-fi span{display:block;font-size:11px;color:var(--muted);margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
      '.ref-chip{font-size:10.5px;font-weight:800;padding:4px 9px;border-radius:999px;white-space:nowrap;flex:0 0 auto}' +
      '.ref-chip.pending{color:var(--gold1);background:rgba(224,166,21,.12);border:1px solid rgba(224,166,21,.32)}' +
      '.ref-chip.qualified{color:#4b8bf4;background:rgba(75,139,244,.12);border:1px solid rgba(75,139,244,.32)}' +
      '.ref-chip.rewarded{color:var(--green);background:rgba(14,203,129,.12);border:1px solid rgba(14,203,129,.32)}' +
      '.ref-award{border:0;border-radius:10px;padding:8px 12px;font-family:inherit;font-size:12px;font-weight:800;cursor:pointer;background:linear-gradient(135deg,var(--gold1),var(--gold2));color:#231a02;white-space:nowrap;flex:0 0 auto}' +
      '.ref-award:disabled{opacity:.55;cursor:default}' +
      '.ref-award.done{background:rgba(14,203,129,.14);color:var(--green);border:1px solid rgba(14,203,129,.35)}' +
      '.ref-empty{padding:26px 14px;text-align:center;color:var(--muted);font-size:12.5px;line-height:1.9}' +
      '.ref-note{font-size:11.5px;line-height:1.9;color:var(--muted);padding:0 16px 14px}' +
      '@media(max-width:560px){.ref-cnt{display:none}.ref-g summary{padding:12px}.ref-f{padding:10px 12px}}';
    var st = document.createElement('style');
    st.id = 'apxAdminRefCss';
    st.textContent = css;
    document.head.appendChild(st);
  }

  /* ---------- الهيكل ---------- */
  function ensureHost() {
    var page = $('pg-referrals');
    if (!page) {
      page = document.createElement('div');
      page.className = 'page';
      page.id = 'pg-referrals';
      var pages = document.querySelectorAll('.page');
      var last = pages.length ? pages[pages.length - 1] : null;
      if (last && last.parentNode) last.parentNode.insertBefore(page, last.nextSibling);
      else (document.querySelector('.main') || document.body).appendChild(page);
    }
    var host = $('adminReferrals');
    if (!host) { host = mk('div'); host.id = 'adminReferrals'; page.appendChild(host); }
    return host;
  }

  function buildSkeleton() {
    var host = ensureHost();
    if ($('refList')) return;
    host.innerHTML = '';
    var view = mk('div', 'ref-view');

    view.appendChild(mk('h2', 'tt', 'الإحالات والسحب على 100 USDT'));
    view.appendChild(mk('div', 'psub', 'من شارك رابط الإحالة، والأصدقاء الذين سجّلوا عبر رابطه فعلاً. الإدارة تختار الفائز وتضيف له الجائزة في رصيده — لا شيء يُمنح تلقائياً.'));

    var metrics = mk('div', 'ref-metrics'); metrics.id = 'refMetrics';
    view.appendChild(metrics);

    var card = mk('div', 'card');
    var head = mk('div', 'card-h');
    head.appendChild(mk('b', '', 'المُحيلون وأصدقاؤهم'));
    head.appendChild(mk('div', 'sp'));
    var btn = mk('button', 'btn ghost sm', 'تحديث ↻');
    btn.type = 'button'; btn.id = 'refRefresh';
    head.appendChild(btn);
    card.appendChild(head);

    var bar = mk('div', 'ref-bar');
    var inp = document.createElement('input');
    inp.id = 'refSearch'; inp.type = 'search'; inp.placeholder = 'ابحث بالاسم أو البريد أو كود الإحالة';
    bar.appendChild(inp);
    var seg = mk('div', 'ref-seg'); seg.id = 'refSeg';
    [['all', 'الكل'], ['waiting', 'بانتظار الجائزة'], ['awarded', 'فازوا']].forEach(function (p) {
      var b = mk('button', p[0] === 'all' ? 'on' : '', p[1]);
      b.type = 'button'; b.dataset.f = p[0];
      seg.appendChild(b);
    });
    bar.appendChild(seg);
    card.appendChild(bar);

    var list = mk('div', 'ref-list'); list.id = 'refList';
    list.appendChild(mk('div', 'ref-empty', 'جارٍ تحميل الإحالات…'));
    card.appendChild(list);

    card.appendChild(mk('div', 'ref-note', 'زر «منح الجائزة» يضيف 100 USDT إلى رصيد صاحب الدعوة مرة واحدة فقط لكل إحالة، ويظهر إشعار له. القرار قرارك: اختر من يستحق الجائزة.'));
    view.appendChild(card);

    host.appendChild(view);

    btn.addEventListener('click', function () { load(true); });
    inp.addEventListener('input', function () { state.query = inp.value.trim().toLowerCase(); render(); });
    seg.addEventListener('click', function (e) {
      var b = e.target.closest('button'); if (!b) return;
      state.filter = b.dataset.f || 'all';
      Array.prototype.forEach.call(seg.children, function (x) { x.classList.toggle('on', x === b); });
      render();
    });
  }

  /* ---------- الشبكة ---------- */
  function api(path, opts) {
    opts = opts || {};
    opts.headers = Object.assign({ 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token() }, opts.headers || {});
    return fetch(path, Object.assign({ cache: 'no-store', credentials: 'same-origin' }, opts)).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (!r.ok || d.ok === false) { var err = new Error(d.error || ('http_' + r.status)); err.status = r.status; err.code = d.error || ''; throw err; }
        return d;
      });
    });
  }

  function load(silent) {
    if (state.loading) return Promise.resolve();
    state.loading = true;
    if (!silent && $('refList') && !state.data) $('refList').innerHTML = '<div class="ref-empty">جارٍ تحميل الإحالات…</div>';
    return api(LIST_URL).then(function (d) {
      state.data = d;
      state.loading = false;
      render();
    }).catch(function (e) {
      state.loading = false;
      var msg = e && e.code === 'unauthorized' ? 'انتهت جلسة الإدارة — أعد تسجيل الدخول.' : 'تعذّر تحميل الإحالات، أعد المحاولة.';
      if ($('refList')) $('refList').innerHTML = '<div class="ref-empty">' + msg + '</div>';
      say(msg);
    });
  }

  function renderMetrics(d) {
    var box = $('refMetrics'); if (!box) return;
    var t = (d && d.totals) || {};
    var prize = (d && d.prize && Number(d.prize.amount)) || 100;
    var items = [
      ['مُحيلون شاركوا الرابط', nf(t.referrers || 0), 'حسابات لديها كود إحالة مستخدم'],
      ['أصدقاء سجّلوا عبر الروابط', nf(t.invited || 0), 'إجمالي الإحالات المسجّلة'],
      ['دخلوا السحب', nf(t.qualified || 0), 'حسابات موثّقة ضمن السحب'],
      ['جوائز ممنوحة', nf(t.awarded || 0), 'بقيمة ' + nf(t.totalAwarded || 0) + ' USDT من أصل ' + nf(prize) + ' لكل فائز'],
    ];
    box.innerHTML = '';
    items.forEach(function (it) {
      var c = mk('div', 'ref-stat');
      c.appendChild(mk('span', '', it[0]));
      c.appendChild(mk('b', '', it[1]));
      c.appendChild(mk('small', '', it[2]));
      box.appendChild(c);
    });
  }

  function matchGroup(g, q) {
    if (!q) return true;
    if ((g.name || '').toLowerCase().indexOf(q) >= 0) return true;
    if ((g.email || '').toLowerCase().indexOf(q) >= 0) return true;
    if ((g.code || '').toLowerCase().indexOf(q) >= 0) return true;
    return (g.friends || []).some(function (f) {
      return (f.name || '').toLowerCase().indexOf(q) >= 0 || (f.email || '').toLowerCase().indexOf(q) >= 0;
    });
  }
  function matchFilter(g) {
    var fr = g.friends || [];
    if (state.filter === 'waiting') return fr.some(function (f) { return f.status !== 'rewarded'; });
    if (state.filter === 'awarded') return fr.some(function (f) { return f.status === 'rewarded'; });
    return true;
  }

  function render() {
    var d = state.data;
    if (!d) return;
    renderMetrics(d);
    var list = $('refList'); if (!list) return;
    var groups = (d.groups || []).filter(function (g) { return matchGroup(g, state.query) && matchFilter(g); });
    list.innerHTML = '';
    if (!groups.length) {
      list.appendChild(mk('div', 'ref-empty', (d.groups || []).length
        ? 'لا نتائج مطابقة للبحث أو الفلتر الحالي.'
        : 'لا توجد إحالات بعد — عندما يشارك أحدهم رابطه ويسجّل صديق عبره ستظهر هنا.'));
      return;
    }
    var prize = (d.prize && d.prize.amount) || 100;
    var cur = (d.prize && d.prize.currency) || 'USDT';
    groups.forEach(function (g) { list.appendChild(renderGroup(g, prize, cur)); });
  }

  function renderGroup(g, prize, cur) {
    var det = document.createElement('details');
    det.className = 'ref-g';
    det.open = true; // الأصدقاء ظاهرون مباشرة (ويمكن طيّ البطاقة بالضغط على العنوان)

    var sum = document.createElement('summary');
    sum.appendChild(mk('div', 'ref-av', (String(g.name || '؟').trim().charAt(0) || '؟')));
    var who = mk('div', 'ref-who');
    who.appendChild(mk('b', '', g.name || ('# ' + g.referrerId)));
    var sub = mk('span');
    sub.appendChild(document.createTextNode((g.email ? g.email + ' · ' : '') + 'الكود: '));
    sub.appendChild(mk('span', 'ref-code', g.code || '—'));
    who.appendChild(sub);
    sum.appendChild(who);

    var cnt = mk('div', 'ref-cnt');
    cnt.appendChild(mk('span', 'ref-badge', 'دعا ' + nf(g.invited)));
    if (g.qualified) cnt.appendChild(mk('span', 'ref-badge q', 'دخل السحب ' + nf(g.qualified)));
    if (g.awarded) cnt.appendChild(mk('span', 'ref-badge w', 'فاز ' + nf(g.awarded) + ' · +' + nf(g.totalAwarded) + ' ' + cur));
    sum.appendChild(cnt);
    det.appendChild(sum);

    var box = mk('div', 'ref-friends');
    (g.friends || []).forEach(function (f) {
      var row = mk('div', 'ref-f');
      var info = mk('div', 'ref-fi');
      info.appendChild(mk('b', '', f.name || '—'));
      info.appendChild(mk('span', '', (f.email ? f.email + ' · ' : '') + 'سجّل: ' + fmtDate(f.createdAt) + (f.qualifiedAt ? ' · توثيق: ' + fmtDate(f.qualifiedAt) : '')));
      row.appendChild(info);

      var chip = mk('span', 'ref-chip ' + (f.status || 'pending'));
      chip.textContent = f.status === 'rewarded' ? ('فاز +' + nf(f.amount) + ' ' + (f.currency || cur))
        : (f.status === 'qualified' ? 'داخل السحب' : 'بانتظار التوثيق');
      row.appendChild(chip);

      if (f.status === 'rewarded') {
        var done = mk('button', 'ref-award done', 'فاز ✓ ' + fmtDate(f.awardedAt));
        done.type = 'button'; done.disabled = true;
        row.appendChild(done);
      } else {
        var btn = mk('button', 'ref-award', 'منح ' + nf(prize) + ' ' + cur);
        btn.type = 'button';
        btn.dataset.refId = String(f.id);
        if (state.busy[f.id]) { btn.disabled = true; btn.textContent = 'جارٍ المنح…'; }
        btn.addEventListener('click', function () { award(f, g, prize, cur, btn); });
        row.appendChild(btn);
      }
      box.appendChild(row);
    });
    det.appendChild(box);
    return det;
  }

  function award(f, g, prize, cur, btn) {
    if (state.busy[f.id]) return;
    var ok = false;
    try {
      ok = window.confirm('منح جائزة السحب ' + prize + ' ' + cur + ' لـ «' + (g.name || '') + '» عن صديقه «' + (f.name || '') + '»؟\n\nتُضاف إلى رصيده مرة واحدة ولا يمكن التراجع.');
    } catch (e) { ok = true; }
    if (!ok) return;
    state.busy[f.id] = true;
    btn.disabled = true; btn.textContent = 'جارٍ المنح…';
    api(LIST_URL + '/' + encodeURIComponent(f.id) + '/award', { method: 'POST', body: '{}' }).then(function (r) {
      delete state.busy[f.id];
      say('تم منح الجائزة ' + nf(r.amount) + ' ' + (r.currency || cur));
      return load(true);
    }).catch(function (e) {
      delete state.busy[f.id];
      btn.disabled = false; btn.textContent = 'منح ' + nf(prize) + ' ' + cur;
      var m = e && e.code === 'already_awarded' ? 'هذه الإحالة مُنحت جائزتها مسبقاً.'
        : (e && e.code === 'unauthorized' ? 'انتهت جلسة الإدارة — أعد تسجيل الدخول.' : 'تعذّر منح الجائزة، أعد المحاولة.');
      say(m);
      if (e && e.code === 'already_awarded') load(true);
    });
  }

  /* ---------- الربط بالتنقّل ---------- */
  function open() {
    injectCss();
    buildSkeleton();
    load(false);
  }

  function init() {
    injectCss();
    buildSkeleton();
    var navItem = $('referralNav');
    if (navItem) {
      var go = function () {
        try { if (typeof nav === 'function') { nav('referrals'); } else { window.location.hash = '#referrals'; } } catch (e) {}
        open();
      };
      navItem.addEventListener('click', go);
      navItem.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
    }
    document.addEventListener('click', function (e) {
      var b = e.target && e.target.closest ? e.target.closest('.navi') : null;
      if (b && b.dataset && b.dataset.pg === 'referrals' && b.id !== 'referralNav') open();
    });
    if (location.hash === '#referrals') { try { if (typeof nav === 'function') nav('referrals'); } catch (e) {} open(); }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  window.APEX_ADMIN_REFERRALS_API = { open: open, load: function () { return load(true); } };
})();
