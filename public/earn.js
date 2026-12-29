/* Apex Earn — واجهة الادخار المرن والتجميد بعوائد */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var SCALE = BigInt(100000000);
  var S = { plans: [], balances: {}, locked: {}, positions: [], cur: 'USDT', planId: null, amount: '', busy: false, requestKey: '', step: 'form', redeem: null, histOpen: false };
  var ERR = {
    insufficient_balance: 'الرصيد المتاح غير كافٍ.',
    amount_too_small: 'المبلغ أقل من الحد الأدنى لهذه الخطة.',
    invalid_amount: 'أدخل مبلغاً صحيحاً (حتى 8 منازل عشرية).',
    bad_plan: 'الخطة غير متاحة.',
    already_redeemed: 'تم تحرير هذا المركز مسبقاً.',
    position_not_found: 'المركز غير موجود.',
    request_key_required: 'أعد المحاولة.',
    account_not_approved: 'أكمل توثيق حسابك أولاً.',
    balance_frozen: 'الحساب مجمّد حالياً.',
    wallet_reconciliation_required: 'الخدمة غير متاحة مؤقتاً. حاول بعد قليل.',
    wallet_storage_unavailable: 'الخدمة غير متاحة مؤقتاً. حاول بعد قليل.',
    operation_uncertain: 'انتهت مهلة الاتصال — راجع مراكزك قبل الإعادة.',
    earn_unavailable: 'الخدمة غير متاحة مؤقتاً. حاول بعد قليل.',
    unauthorized: 'انتهت الجلسة — سجّل الدخول من جديد.',
    session_revoked: 'انتهت الجلسة — سجّل الدخول من جديد.'
  };
  function msgOf(e) { return (e && (ERR[e.code] || ERR[e.message])) || (e && e.message) || 'تعذّر إتمام العملية.'; }
  function tok() { try { var s = JSON.parse(localStorage.getItem('skygo_session') || '{}') || {}; return s.token || localStorage.getItem('apex_token') || ''; } catch (e) { return localStorage.getItem('apex_token') || ''; } }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; }); }
  function nf(n, d) { var x = Number(n); if (!isFinite(x)) return '0'; return x.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: d == null ? 6 : d }); }
  function units(v) { var s = String(v == null ? '' : v).trim(); if (!/^\d{1,13}(\.\d{1,8})?$/.test(s)) return null; var p = s.split('.'); return BigInt(p[0]) * SCALE + BigInt(((p[1] || '') + '00000000').slice(0, 8)); }
  function dec(u) { var s = u.toString().padStart(9, '0'); var i = s.slice(0, s.length - 8), f = s.slice(-8).replace(/0+$/, ''); return f ? i + '.' + f : i; }
  function uuid() { try { if (window.crypto && crypto.randomUUID) return crypto.randomUUID(); } catch (e) {} var b = new Uint8Array(16); try { crypto.getRandomValues(b); } catch (e) {} return 'earn-' + Array.prototype.map.call(b, function (x) { return ('0' + x.toString(16)).slice(-2); }).join('') + '-' + Date.now(); }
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

  function currencies() {
    var out = [];
    S.plans.forEach(function (p) { if (out.indexOf(p.currency) < 0) out.push(p.currency); });
    return out;
  }
  function plansFor(c) { return S.plans.filter(function (p) { return p.currency === c; }); }
  function planById(id) { for (var i = 0; i < S.plans.length; i++) if (S.plans[i].id === id) return S.plans[i]; return null; }
  function availUnits(c) {
    var b = Math.max(0, Number(S.balances[c] || 0) - Number(S.locked[c] || 0));
    var u = units(b.toFixed(8));
    return u == null ? 0n : u;
  }
  function availNum(c) { return Number(dec(availUnits(c))); }

  /* ---------- خطط الكسب ---------- */
  function renderCoins() {
    var cs = currencies();
    if (cs.indexOf(S.cur) < 0) S.cur = cs[0] || 'USDT';
    $('coinTabs').innerHTML = cs.map(function (c) {
      return '<button type="button" class="ctab' + (c === S.cur ? ' on' : '') + '" data-cur="' + esc(c) + '">' + esc(c) + '<small>' + nf(availNum(c), 4) + '</small></button>';
    }).join('');
  }
  function renderPlans() {
    var list = plansFor(S.cur);
    if (!S.planId || !list.some(function (p) { return p.id === S.planId; })) S.planId = list.length ? list[0].id : null;
    $('planGrid').innerHTML = list.map(function (p) {
      var badge = p.kind === 'flex' ? '' : (p.termDays === 90 ? '<span class="tag">الأعلى</span>' : '');
      var sub = p.kind === 'flex' ? '<em>عائد يومي · سحب في أي وقت</em>' : '<em>يُقفل ' + p.termDays + ' يوم ثم يتحرر كاملاً</em>';
      return '<button type="button" class="plan' + (p.id === S.planId ? ' on' : '') + '" data-plan="' + esc(p.id) + '">' + badge +
        '<b>' + nf(p.apyPct, 2) + '<small>% APY</small></b><span>' + esc(p.label) + '</span>' + sub + '</button>';
    }).join('');
  }
  function amtState() {
    var p = planById(S.planId);
    if (!p) return { ok: false };
    var u = units(S.amount);
    if (u == null || u <= 0n) return { ok: false, plan: p };
    var minU = units(String(p.minAmount));
    if (u < minU) return { ok: false, plan: p, err: 'المبلغ أقل من الحد الأدنى (' + p.minAmount + ' ' + S.cur + ').' };
    var av = availUnits(S.cur);
    if (u > av) return { ok: false, plan: p, err: 'المبلغ أكبر من الرصيد المتاح.' };
    return { ok: true, plan: p, u: u };
  }
  function preview(p, amt) {
    var a = Number(amt), r = p.apyPct / 100;
    var day = a * r / 365;
    var days = p.kind === 'flex' ? 30 : p.termDays;
    var gain = a * r * days / 365;
    return { day: day, days: days, gain: gain, total: a + gain };
  }
  function renderForm() {
    var st = amtState();
    var p = st.plan || planById(S.planId);
    $('availVal').textContent = nf(availNum(S.cur), 8) + ' ' + S.cur;
    $('minHint').textContent = p ? ('الحد الأدنى ' + p.minAmount + ' ' + S.cur) : '—';
    if (st.ok) {
      var pv = preview(p, dec(st.u));
      $('dayGain').textContent = nf(pv.day, 8) + ' ' + S.cur;
      $('termLbl').textContent = p.kind === 'flex' ? 'أرباح 30 يوم تقديرية' : ('أرباح عند الاستحقاق (' + p.termDays + ' يوم)');
      $('termGain').textContent = nf(pv.gain, 8) + ' ' + S.cur;
      $('totalLbl').textContent = p.kind === 'flex' ? 'المجموع بعد 30 يوم' : 'المجموع عند الاستحقاق';
      $('termTotal').textContent = nf(pv.total, 8) + ' ' + S.cur;
    } else {
      $('dayGain').textContent = '—'; $('termGain').textContent = '—'; $('termTotal').textContent = '—';
    }
    showErr('earnErr', st.err || '');
    $('startBtn').disabled = !(st.ok && !S.busy);
    $('startBtn').textContent = p && p.kind === 'lock' ? 'جمّد المبلغ' : 'ابدأ الكسب';
    $('maxBtn').disabled = S.busy;
  }

  /* ---------- الخطوات ---------- */
  function setStep(step) {
    S.step = step;
    $('planCard').hidden = step !== 'form';
    $('reviewCard').hidden = step !== 'review';
    $('doneCard').hidden = step !== 'done';
    try { window.scrollTo(0, 0); } catch (e) {}
  }
  function toReview() {
    var st = amtState(); if (!st.ok) return;
    var p = st.plan, pv = preview(p, dec(st.u));
    S.requestKey = uuid();
    $('rvPlan').textContent = p.label;
    $('rvCoin').textContent = S.cur;
    $('rvApy').textContent = nf(p.apyPct, 2) + '%';
    $('rvAmt').textContent = dec(st.u) + ' ' + S.cur;
    $('rvProfit').textContent = nf(pv.gain, 8) + ' ' + S.cur + (p.kind === 'flex' ? ' (30 يوم)' : '');
    $('rvTotal').textContent = nf(pv.total, 8) + ' ' + S.cur;
    showErr('rvErr', '');
    setStep('review');
  }
  function confirm() {
    if (S.busy || S.step !== 'review') return;
    var st = amtState(); if (!st.ok) { setStep('form'); return; }
    S.busy = true; showErr('rvErr', '');
    $('confirmBtn').disabled = true; $('confirmBtn').textContent = 'جارٍ الإيداع...';
    api('/api/earn/subscribe', { method: 'POST', body: JSON.stringify({ planId: st.plan.id, amount: dec(st.u), requestKey: S.requestKey }) })
      .then(function (d) {
        var pos = (d && d.position) || {};
        $('dnAmt').textContent = nf(pos.principal != null ? pos.principal : dec(st.u), 8) + ' ' + (pos.currency || S.cur);
        $('dnTxt').textContent = pos.plan === 'lock'
          ? ('في خطة ' + st.plan.label + ' بعائد ' + nf(st.plan.apyPct, 2) + '% — تتحرر الأرباح في ' + new Date((pos.endsAt || Date.now())).toLocaleDateString('ar', { day: 'numeric', month: 'short', year: 'numeric' }))
          : ('في ' + st.plan.label + ' بعائد ' + nf(st.plan.apyPct, 2) + '% — تحرير الأرباح بأي وقت');
        toast('تم تفعيل الخطة', true);
        setStep('done');
        refreshMe();
      })
      .catch(function (e) {
        showErr('rvErr', msgOf(e));
      })
      .then(function () { S.busy = false; $('confirmBtn').textContent = 'تأكيد الإيداع'; $('confirmBtn').disabled = false; });
  }
  function again() {
    S.amount = ''; S.requestKey = ''; $('amtInp').value = ''; showErr('earnErr', '');
    renderForm(); setStep('form');
  }

  /* ---------- المراكز ---------- */
  function coinIcon(c) { return esc(String(c || '').slice(0, 2).toUpperCase()); }
  function timeLeft(ms) {
    if (ms <= 0) return 'جاهز للتحرير';
    var d = Math.floor(ms / 86400000), h = Math.floor((ms % 86400000) / 3600000);
    if (d > 0) return 'متبقي ' + d + ' يوم و' + h + ' ساعة';
    if (h > 0) return 'متبقي ' + h + ' ساعة';
    return 'متبقي أقل من ساعة';
  }
  function renderPositions() {
    var active = S.positions.filter(function (p) { return p.status === 'active'; });
    var done = S.positions.filter(function (p) { return p.status === 'redeemed'; });
    $('posEmpty').hidden = active.length > 0;
    $('posList').innerHTML = active.map(function (p) {
      var name = p.plan === 'flex' ? 'ادخار مرن' : ('تجميد ' + p.termDays + ' يوم');
      var bar = '';
      var foot;
      if (p.plan === 'lock') {
        var total = Math.max(1, (p.endsAt - p.startedAt));
        var pct = Math.max(0, Math.min(100, Math.round((Date.now() - p.startedAt) / total * 100)));
        bar = '<div class="bar"><i style="width:' + pct + '%"></i></div>';
        foot = '<span>' + esc(timeLeft(p.endsAt - Date.now())) + (p.early ? ' · تحرير مبكر بدون أرباح' : ' · مستحق') + '</span>';
      } else {
        foot = '<span>سحب في أي وقت</span>';
      }
      return '<div class="pos" data-pos="' + esc(p.id) + '">' +
        '<div class="posTop"><div class="cico">' + coinIcon(p.currency) + '</div>' +
        '<div class="posTx"><b>' + esc(name) + '</b><span>' + nf(p.principal, 8) + ' ' + esc(p.currency) + '</span></div>' +
        '<span class="apyTag">' + nf(p.apyPct, 2) + '% APY</span></div>' +
        '<div class="posGrid">' +
        '<div><small>رأس المال</small><b>' + nf(p.principal, 8) + '</b></div>' +
        '<div><small>الأرباح المحتسبة</small><b class="g">' + nf(p.accrued, 8) + '</b></div>' +
        '<div><small>قيمة التحرير</small><b>' + nf(p.redeemTotal, 8) + '</b></div>' +
        '</div>' + bar +
        '<div class="posFoot">' + foot + '<button type="button" class="posBtn" data-redeem="' + esc(p.id) + '">' + (p.plan === 'flex' ? 'سحب' : (p.matured ? 'تحرير' : 'تحرير مبكر')) + '</button></div>' +
        '</div>';
    }).join('');

    $('histHead').hidden = done.length === 0;
    $('histToggle').textContent = S.histOpen ? 'إخفاء' : 'عرض';
    $('histList').hidden = !(S.histOpen && done.length);
    $('histList').innerHTML = done.slice(0, 10).map(function (p) {
      var profit = Math.max(0, Number(p.redeemTotal || 0) - Number(p.principal || 0));
      var d = new Date(p.redeemedAt || p.startedAt);
      return '<div class="hist"><span>' + (p.plan === 'flex' ? 'ادخار مرن' : 'تجميد ' + p.termDays + ' يوم') + ' · ' + esc(p.currency) + ' · ' + d.toLocaleDateString('ar', { day: 'numeric', month: 'short' }) + '</span><b>' + (profit > 0 ? '+' : '') + nf(profit, 8) + '</b></div>';
    }).join('');
  }

  /* ---------- التحرير ---------- */
  function openRedeem(pos) {
    var p = S.positions.filter(function (x) { return x.id === pos; })[0];
    if (!p || p.status !== 'active') return;
    S.redeem = { position: p, key: uuid(), busy: false };
    $('rdPlan').textContent = (p.plan === 'flex' ? 'ادخار مرن' : 'تجميد ' + p.termDays + ' يوم') + ' · ' + p.currency;
    $('rdPrincipal').textContent = nf(p.principal, 8) + ' ' + p.currency;
    $('rdProfit').textContent = nf(p.redeemAccrued, 8) + ' ' + p.currency;
    $('rdTotal').textContent = nf(p.redeemTotal, 8) + ' ' + p.currency;
    $('rdWarn').hidden = !(p.plan === 'lock' && !p.matured);
    showErr('rdErr', '');
    $('rdConfirm').disabled = false; $('rdConfirm').textContent = 'تأكيد التحرير';
    $('rdOv').hidden = false; document.body.classList.add('lock');
  }
  function closeRedeem() { S.redeem = null; $('rdOv').hidden = true; document.body.classList.remove('lock'); }
  function doRedeem() {
    if (!S.redeem || S.redeem.busy) return;
    S.redeem.busy = true; showErr('rdErr', '');
    $('rdConfirm').disabled = true; $('rdConfirm').textContent = 'جارٍ التحرير...';
    api('/api/earn/redeem', { method: 'POST', body: JSON.stringify({ positionId: S.redeem.position.id, requestKey: S.redeem.key }) })
      .then(function (d) {
        var cur = S.redeem && S.redeem.position ? S.redeem.position.currency : '';
        var pay = d && d.payout != null ? d.payout : 0;
        closeRedeem();
        toast('تم إرجاع ' + nf(pay, 8) + ' ' + cur + ' إلى رصيدك', true);
        refreshMe();
      })
      .catch(function (e) {
        showErr('rdErr', msgOf(e));
        $('rdConfirm').disabled = false; $('rdConfirm').textContent = 'تأكيد التحرير';
        S.redeem.busy = false;
      });
  }

  /* ---------- تحميل البيانات ---------- */
  function applyMe(d) {
    if (!d || d.ok !== true) return;
    S.plans = d.plans || S.plans;
    S.balances = d.balances || {};
    S.locked = d.locked || {};
    S.positions = d.positions || [];
    renderCoins(); renderPlans(); renderForm(); renderPositions();
  }
  function refreshMe() {
    return api('/api/earn/me').then(applyMe).catch(function (e) { toast(msgOf(e), false); });
  }

  function init() {
    renderForm(); setStep('form');
    refreshMe();

    $('coinTabs').addEventListener('click', function (ev) {
      var b = ev.target && ev.target.closest ? ev.target.closest('[data-cur]') : null;
      if (!b) return;
      S.cur = b.getAttribute('data-cur'); S.planId = null; showErr('earnErr', '');
      renderCoins(); renderPlans(); renderForm();
    });
    $('planGrid').addEventListener('click', function (ev) {
      var b = ev.target && ev.target.closest ? ev.target.closest('[data-plan]') : null;
      if (!b) return;
      S.planId = b.getAttribute('data-plan'); showErr('earnErr', '');
      renderPlans(); renderForm();
    });
    $('amtInp').addEventListener('input', function () { S.amount = $('amtInp').value; renderForm(); });
    $('maxBtn').addEventListener('click', function () {
      S.amount = dec(availUnits(S.cur)); $('amtInp').value = S.amount; renderForm();
    });
    $('startBtn').addEventListener('click', toReview);
    $('backEdit').addEventListener('click', function () { setStep('form'); });
    $('confirmBtn').addEventListener('click', confirm);
    $('dnAgainBtn').addEventListener('click', again);
    $('posList').addEventListener('click', function (ev) {
      var b = ev.target && ev.target.closest ? ev.target.closest('[data-redeem]') : null;
      if (!b) return;
      openRedeem(b.getAttribute('data-redeem'));
    });
    $('rdCancel').addEventListener('click', closeRedeem);
    $('rdConfirm').addEventListener('click', doRedeem);
    $('rdOv').addEventListener('click', function (ev) { if (ev.target === $('rdOv')) closeRedeem(); });
    $('histHead').addEventListener('click', function () { S.histOpen = !S.histOpen; renderPositions(); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !$('rdOv').hidden) closeRedeem(); });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true }); else init();
  window.APEX_EARN = { state: S, version: 'earn-1' };
})();
