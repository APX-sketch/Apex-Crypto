/* tradfi-embed.js — تبويب «التمويل التقليدي» داخل صفحة الأسواق.
   محفظة موحّدة: النقد هو رصيد USDT في محفظة المنصّة، والأسهم أرصدة بنفس
   رموزها — لا محفظة منفصلة ولا أرقام مكرّرة. */
(function () {
  'use strict';
  if (window.ApexTradFi) return;

  const TOKEN = (() => {
    try { const s = JSON.parse(localStorage.getItem('skygo_session') || 'null'); return (s && s.token) || localStorage.getItem('apex_token') || ''; }
    catch (e) { return localStorage.getItem('apex_token') || ''; }
  })();
  const ERR = {
    unauthorized: 'سجّل الدخول لعرض محفظتك وتنفيذ الأوامر.', session_revoked: 'انتهت الجلسة. سجّل الدخول مجدداً.',
    insufficient_cash: 'الرصيد المتاح غير كافٍ.', insufficient_units: 'لا تملك كمية كافية.',
    size_too_small: 'أصغر قيمة للطلب 1 USDT.', bad_amount: 'أدخل مبلغاً صحيحاً.', bad_qty: 'أدخل كمية صحيحة.',
    bad_limit: 'أدخل سعراً صحيحاً.', state_conflict: 'تغيّر الحساب، أعد المحاولة.', idempotency_conflict: 'أُرسل الطلب سابقاً بقيمة مختلفة.',
    market_unavailable: 'تعذّر جلب السعر الآن.', order_not_found: 'الطلب غير موجود.', order_not_open: 'الطلب منفّذ بالفعل.',
    too_many_orders: 'عدد الأوامر المفتوحة وصل الحدّ.', account_not_found: 'تعذّر تحميل الحساب.', asset_unavailable: 'الأصل غير متاح.'
  };
  const msg = (e) => (e && (ERR[e.code] || ERR[e.error])) || 'تعذّر إتمام العملية، حاول مجدداً.';

  async function api(path, body) {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 20000);
    try {
      const r = await fetch(path, {
        method: body ? 'POST' : 'GET', cache: 'no-store', signal: ctl.signal,
        headers: Object.assign({ Accept: 'application/json' }, TOKEN ? { Authorization: 'Bearer ' + TOKEN } : {}, body ? { 'Content-Type': 'application/json' } : {}),
        body: body ? JSON.stringify(body) : undefined,
      });
      let d = null; try { d = await r.json(); } catch (_) { throw Object.assign(Error('uncertain'), { uncertain: true }); }
      if (r.status === 401) throw Object.assign(Error('unauthorized'), { code: 'unauthorized' });
      if (!r.ok || d.ok !== true) throw Object.assign(Error(d.error || 'error'), { code: d.error, need: d.need });
      return d;
    } finally { clearTimeout(t); }
  }

  const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : 'k' + Date.now() + Math.random().toString(36).slice(2, 10));
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const nf = (v, p) => { const n = Number(v); if (!Number.isFinite(n)) return '—'; return n.toLocaleString('en-US', { minimumFractionDigits: p, maximumFractionDigits: p }); };
  const qf = (v) => { const n = Number(v); if (!Number.isFinite(n)) return '—'; return n.toLocaleString('en-US', { maximumFractionDigits: 8 }); };
  const usd = (v, p) => (Number.isFinite(Number(v)) ? nf(v, p == null ? 2 : p) : '—');
  const compact = (v) => { const n = Number(v) || 0; if (n >= 1e9) return (n / 1e9).toFixed(2) + 'B'; if (n >= 1e6) return (n / 1e6).toFixed(2) + 'M'; if (n >= 1e3) return (n / 1e3).toFixed(1) + 'K'; return n.toFixed(0); };
  const pctTxt = (v) => (Number.isFinite(Number(v)) ? (Number(v) > 0 ? '+' : '') + Number(v).toFixed(2) + '%' : '—');
  const tone = (v) => (Number(v) > 0 ? 'up' : Number(v) < 0 ? 'dn' : 'eq');

  const S = {
    mounted: false, root: null, catalog: [], quotes: {}, cat: 'all', q: '',
    asset: null, interval: '1h', candles: [], hasMore: true, loading: false, loadToken: 0,
    account: null, authErr: false, side: 'buy', type: 'market', pane: 'trade', histFilter: 'all',
    busy: false, chart: null, timers: [], maOn: true, lastPrice: null,
  };

  /* ====================== shell ====================== */
  const I = {
    back: '<svg viewBox="0 0 24 24"><path d="M15 18l-6-6 6-6"/></svg>',
    refresh: '<svg viewBox="0 0 24 24"><path d="M21 12a9 9 0 1 1-2.6-6.4M21 4v5h-5"/></svg>',
    search: '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>',
    buy: '<svg viewBox="0 0 24 24"><path d="M12 19V5M6 11l6-6 6 6"/></svg>',
    sell: '<svg viewBox="0 0 24 24"><path d="M12 5v14M6 13l6 6 6-6"/></svg>',
    swap: '<svg viewBox="0 0 24 24"><path d="M4 8h13l-3-3M20 16H7l3 3"/></svg>',
    x: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>',
    clock: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
    check: '<svg viewBox="0 0 24 24"><path d="M20 6L9 17l-5-5"/></svg>',
  };

  function shell() {
    return `
    <div class="tf-view" id="tfViewList">
      <div class="tf-wallet">
        <div class="tf-w-top">
          <span class="tf-w-lbl">قيمة المحفظة الإجمالية</span>
          <button class="tf-ico" data-act="refresh" aria-label="تحديث">${I.refresh}</button>
        </div>
        <div class="tf-w-val" id="tfEquity" dir="ltr">—</div>
        <div class="tf-w-grid">
          <div><small>الرصيد المتاح</small><b id="tfCash" dir="ltr">—</b></div>
          <div><small>قيمة الأسهم</small><b id="tfHold" dir="ltr">—</b></div>
          <div><small>ربح غير محقق</small><b id="tfUpl" dir="ltr">—</b></div>
        </div>
      </div>
      <div class="tf-chips" id="tfChips"></div>
      <div class="tf-head"><b>الأسواق</b><span id="tfCount">—</span></div>
      <div class="tf-list" id="tfList"></div>
    </div>

    <div class="tf-view" id="tfViewDetail" hidden>
      <div class="tf-dhead">
        <button class="tf-ico" data-act="back" aria-label="رجوع">${I.back}</button>
        <div class="tf-dt"><b id="tfTicker">—</b><span id="tfName">—</span></div>
        <button class="tf-ico" data-act="refresh" aria-label="تحديث">${I.refresh}</button>
      </div>
      <div class="tf-quote">
        <div class="tf-q-main">
          <b id="tfPrice" dir="ltr">—</b>
          <span class="tf-chg" id="tfChange" dir="ltr">—</span>
        </div>
        <div class="tf-q-stats">
          <div><small>أعلى 24س</small><b id="tfHigh" dir="ltr">—</b></div>
          <div><small>أدنى 24س</small><b id="tfLow" dir="ltr">—</b></div>
          <div><small>حجم التداول</small><b id="tfVol" dir="ltr">—</b></div>
        </div>
      </div>
      <div class="tf-ivs" id="tfIvs"></div>
      <div class="tf-chart">
        <canvas id="tfChart"></canvas>
        <div class="tf-loading" id="tfChartLoad"><i></i> جارٍ تحميل الشموع…</div>
      </div>
      <div class="tf-seg" id="tfSeg"></div>
      <div class="tf-pane" id="tfPaneTrade"></div>
      <div class="tf-pane" id="tfPaneOrders" hidden></div>
      <div class="tf-pane" id="tfPaneHistory" hidden></div>
    </div>
    <div class="tf-toast" id="tfToast"></div>`;
  }

  const q = (sel) => (S.root ? S.root.querySelector(sel) : null);
  let toastT = null;
  function toast(text, bad) {
    const el = q('#tfToast'); if (!el) return;
    el.textContent = text; el.classList.toggle('bad', !!bad); el.classList.add('on');
    clearTimeout(toastT); toastT = setTimeout(() => el.classList.remove('on'), 3200);
  }

  /* ====================== list ====================== */
  const CATS = [{ k: 'all', n: 'الكل' }, { k: 'stock', n: 'أسهم' }, { k: 'etf', n: 'صناديق' }, { k: 'index', n: 'مؤشرات' }, { k: 'commodity', n: 'سلع' }, { k: 'forex', n: 'عملات' }];
  function renderChips() {
    const box = q('#tfChips'); if (!box) return;
    box.innerHTML = CATS.map((c) => '<button class="tf-chip' + (S.cat === c.k ? ' on' : '') + '" data-act="chip" data-cat="' + c.k + '">' + c.n + '</button>').join('');
  }
  function rowsOf() {
    const term = String(S.q || '').trim().toUpperCase();
    return S.catalog.filter((a) => (S.cat === 'all' || a.category === S.cat) &&
      (!term || a.ticker.indexOf(term) >= 0 || String(a.name || '').toUpperCase().indexOf(term) >= 0 || String(a.nameAr || '').indexOf(term) >= 0));
  }
  function renderList() {
    const list = q('#tfList'); if (!list) return;
    if (!S.catalog.length) {
      list.innerHTML = Array.from({ length: 6 }).map(() => '<div class="tf-row sk"><span class="tf-av"></span><div class="tf-nm"><i></i><i></i></div><div class="tf-px"><i></i></div></div>').join('');
      return;
    }
    const rows = rowsOf();
    const c = q('#tfCount'); if (c) c.textContent = rows.length + ' أصل';
    if (!rows.length) { list.innerHTML = '<div class="tf-empty">لا نتائج مطابقة.</div>'; return; }
    list.innerHTML = rows.map((a) => {
      const d = S.quotes[a.ticker] || a;
      const ch = Number(d.changePct) || 0;
      const held = holdingOf(a.ticker);
      return '<div class="tf-row" role="button" tabindex="0" data-act="row" data-ticker="' + esc(a.ticker) + '">' +
        '<span class="tf-av" style="background:' + (a.color || '#2b3442') + '1f;color:' + (a.color || '#8e9aae') + '">' + esc(a.icon || a.ticker.slice(0, 2)) + '</span>' +
        '<div class="tf-nm"><b>' + esc(a.ticker) + (held ? '<i class="tf-dot" title="لديك مركز"></i>' : '') + '</b><span>' + esc(a.nameAr || a.name || '') + '</span></div>' +
        '<div class="tf-px"><b dir="ltr">' + usd(d.price, a.precision) + '<small>$</small></b><em class="' + tone(ch) + '" dir="ltr">' + pctTxt(ch) + '</em></div>' +
        '</div>';
    }).join('');
  }
  function holdingOf(ticker) { return S.account && (S.account.holdings || []).find((h) => h.ticker === ticker); }

  function paintWallet() {
    const a = S.account;
    q('#tfEquity').innerHTML = a ? usd(a.equity) + ' <small>USD</small>' : '— <small>USD</small>';
    q('#tfCash').textContent = a ? usd(a.cash.available) : '—';
    q('#tfHold').textContent = a ? usd(a.holdingsValue) : '—';
    const u = q('#tfUpl');
    if (a) { u.textContent = (a.unrealized > 0 ? '+' : '') + usd(a.unrealized); u.className = tone(a.unrealized); }
    else { u.textContent = '—'; u.className = ''; }
  }

  async function loadCatalog() {
    try {
      const d = await api('/api/tradfi/catalog');
      S.catalog = Array.isArray(d.assets) ? d.assets : [];
      for (const a of S.catalog) S.quotes[a.ticker] = a;
      renderList();
      pollQuotes();
    } catch (e) { renderList(); }
  }
  let polling = false;
  async function pollQuotes() {
    if (!S.catalog.length || polling || document.hidden) return;
    polling = true;
    try {
      const all = S.catalog.map((a) => a.ticker);
      const res = await api('/api/tradfi/quotes?tickers=' + encodeURIComponent(all.join(',')));
      for (const x of res.quotes || []) S.quotes[x.ticker] = x;
      if (!S.asset) renderList();
    } catch (e) { } finally { polling = false; }
  }
  async function loadAccount(silent) {
    try {
      S.account = await api('/api/tradfi/account');
      S.authErr = false;
      paintWallet();
      if (!S.asset) { renderList(); return; }
      renderSeg();
      if (S.pane === 'trade') renderTradePane();
      if (S.pane === 'orders') { renderOrders(); renderPositions(); }
      if (S.pane === 'history') renderHistory();
    } catch (e) {
      if (e.code === 'unauthorized') { S.authErr = true; S.account = null; paintWallet(); renderSeg(); renderTradePane(); }
      else if (!silent) toast(msg(e), true);
    }
  }

  /* ====================== detail ====================== */
  const IVS = [['5m', '5د'], ['15m', '15د'], ['1h', '1س'], ['4h', '4س'], ['1d', 'يوم']];
  function open(ticker) {
    if (!S.mounted) return;
    const a = S.catalog.find((x) => x.ticker === String(ticker || '').toUpperCase());
    if (!a) { toast('الأصل غير متاح.', true); return; }
    S.asset = a; S.hasMore = true; S.candles = []; S.pane = 'trade';
    q('#tfViewList').hidden = true; q('#tfViewDetail').hidden = false;
    q('#tfTicker').textContent = a.ticker;
    q('#tfName').textContent = a.nameAr || a.name || '';
    renderIvs(); renderSeg(); paintQuote(); renderTradePane();
    q('#tfPaneOrders').hidden = true; q('#tfPaneHistory').hidden = true; q('#tfPaneTrade').hidden = false;
    window.scrollTo({ top: 0, behavior: 'smooth' });
    requestAnimationFrame(() => { initChart(); loadCandles(true); });
    loadAccount();
    clearInterval(S.timers[1]);
    S.timers[1] = setInterval(() => { if (!document.hidden && S.asset) liveTick(); }, 4000);
  }
  function back() {
    S.asset = null; S.candles = [];
    clearInterval(S.timers[1]); S.timers[1] = null;
    q('#tfViewDetail').hidden = true; q('#tfViewList').hidden = false;
    if (S.chart) { S.chart.destroy(); S.chart = null; }
    renderList();
  }
  function renderIvs() {
    q('#tfIvs').innerHTML = IVS.map(([k, n]) => '<button class="tf-iv' + (S.interval === k ? ' on' : '') + '" data-act="iv" data-iv="' + k + '">' + n + '</button>').join('') +
      '<button class="tf-iv ma' + (S.maOn ? ' on' : '') + '" data-act="ma" title="المتوسطات">MA</button>';
  }
  function renderSeg() {
    const n = S.account ? (S.account.orders || []).length : 0;
    q('#tfSeg').innerHTML =
      '<button data-act="pane" data-pane="trade"' + (S.pane === 'trade' ? ' class="on"' : '') + '>تنفيذ</button>' +
      '<button data-act="pane" data-pane="orders"' + (S.pane === 'orders' ? ' class="on"' : '') + '>الأوامر والمراكز' + (n ? ' <em>' + n + '</em>' : '') + '</button>' +
      '<button data-act="pane" data-pane="history"' + (S.pane === 'history' ? ' class="on"' : '') + '>السجل</button>';
  }
  function paintQuote() {
    const a = S.asset; if (!a) return;
    const d = S.quotes[a.ticker] || {};
    const p = d.price != null ? d.price : a.price;
    S.lastPrice = p;
    q('#tfPrice').textContent = usd(p, a.precision) + ' $';
    const ch = Number(d.changePct != null ? d.changePct : a.changePct) || 0;
    const e = q('#tfChange');
    e.textContent = pctTxt(ch);
    e.className = 'tf-chg ' + tone(ch);
    q('#tfHigh').textContent = usd(d.high != null ? d.high : a.high, a.precision);
    q('#tfLow').textContent = usd(d.low != null ? d.low : a.low, a.precision);
    q('#tfVol').textContent = compact(d.quoteVolume != null ? d.quoteVolume : a.quoteVolume) + ' $';
    if (S.pane === 'trade') renderTradePane();
  }

  /* ====================== candles + chart ====================== */
  function initChart() {
    const cv = q('#tfChart'); if (!cv) return;
    if (S.chart) { S.chart.destroy(); S.chart = null; }
    const rect = cv.parentElement.getBoundingClientRect();
    cv.style.height = (rect.width < 520 ? 300 : 360) + 'px';
    S.chart = new window.TradFiChart(cv, {
      onNeedMore: () => { if (S.hasMore && !S.loading) loadCandles(false); },
    });
    S.chart.precision = S.asset ? S.asset.precision : 2;
    S.chart.ticker = S.asset ? S.asset.ticker : '';
    S.chart.interval = S.interval;
    S.chart.maOn = S.maOn;
  }
  async function loadCandles(reset) {
    if (!S.asset || S.loading) return;
    S.loading = true; const my = ++S.loadToken;
    const ld = q('#tfChartLoad'); if (ld) ld.classList.toggle('on', !reset);
    try {
      const first = S.candles.length ? S.candles[0].time : 0;
      const end = reset ? '' : '&endTime=' + first;
      const d = await api('/api/tradfi/candles?asset=' + encodeURIComponent(S.asset.ticker) + '&interval=' + S.interval + '&limit=500' + end);
      if (my !== S.loadToken) return;
      const fresh = Array.isArray(d.candles) ? d.candles : [];
      if (reset) S.candles = fresh;
      else {
        const older = fresh.filter((c) => !first || c.time < first);
        S.candles = older.concat(S.candles);
        if (!older.length) S.hasMore = false;
        if (S.chart && older.length) S.chart.offset += older.length;
      }
      S.hasMore = !!d.hasMore && S.candles.length < 4600;
      if (S.chart) {
        S.chart.precision = S.asset.precision;
        if (reset) S.chart.setData(S.candles, { ticker: S.asset.ticker, interval: S.interval, precision: S.asset.precision });
        else S.chart.draw();
      }
    } catch (e) {
      if (my === S.loadToken) { toast(e.code === 'asset_unavailable' ? 'الأصل غير متاح.' : 'تعذّر تحميل الشموع.', true); S.hasMore = false; }
    } finally {
      if (my === S.loadToken) { S.loading = false; if (ld) ld.classList.remove('on'); }
    }
  }
  async function liveTick() {
    if (!S.asset) return;
    try {
      const d = await api('/api/tradfi/candles?asset=' + encodeURIComponent(S.asset.ticker) + '&interval=' + S.interval + '&limit=2');
      const arr = d.candles || [];
      const last = arr[arr.length - 1];
      if (!last || !S.chart) return;
      S.chart.setLive(last);
      if (arr.length > 1) {
        const prev = arr[0].close;
        const ch = prev ? ((last.close - prev) / prev) * 100 : 0;
        q('#tfPrice').textContent = usd(last.close, S.asset.precision) + ' $';
        const e = q('#tfChange'); e.textContent = pctTxt(ch); e.className = 'tf-chg ' + tone(ch);
      }
      if (S.candles.length) S.candles[S.candles.length - 1] = last;
      S.lastPrice = last.close;
    } catch (e) { }
  }

  /* ====================== trade pane ====================== */
  function renderTradePane() {
    const box = q('#tfPaneTrade'); const a = S.asset; if (!box || !a) return;
    if (S.authErr) { box.innerHTML = '<div class="tf-empty"><b>سجّل الدخول</b><p>تحتاج إلى حساب لعرض محفظتك وتنفيذ الأوامر.</p><a class="tf-login" href="login.html?next=markets.html">تسجيل الدخول</a></div>'; return; }
    const sell = S.side === 'sell';
    const h = holdingOf(a.ticker);
    const cash = S.account ? S.account.cash.available : 0;
    const avail = sell ? (h ? h.qty : 0) : cash;
    box.innerHTML = `
      <div class="tf-sides">
        <button class="buy" data-act="side" data-side="buy">شراء</button>
        <button class="sell" data-act="side" data-side="sell">بيع</button>
      </div>
      <div class="tf-types">
        <button data-act="type" data-type="market">أمر سوق</button>
        <button data-act="type" data-type="limit">أمر محدّد</button>
      </div>
      <label class="tf-fld">
        <span id="tfAmtLabel">${sell ? 'الكمية' : 'المبلغ'} — ${sell ? esc(a.ticker) : 'USDT'}</span>
        <div class="tf-inp"><input id="tfAmount" inputmode="decimal" placeholder="0" dir="ltr" autocomplete="off"><em>${sell ? esc(a.ticker) : 'USDT'}</em></div>
      </label>
      <div class="tf-pcts">${[25, 50, 75, 100].map((p) => '<button data-act="pct" data-p="' + p + '">' + p + '%</button>').join('')}</div>
      <label class="tf-fld" id="tfLimitWrap" style="display:${S.type === 'limit' ? '' : 'none'}">
        <span>سعر التنفيذ — USD للحصة</span>
        <div class="tf-inp"><input id="tfLimit" inputmode="decimal" placeholder="0" dir="ltr" autocomplete="off"><em>USD</em></div>
      </label>
      <div class="tf-sum">
        <div><small>المتاح</small><b dir="ltr">${sell ? qf(avail) + ' ' + esc(a.ticker) : usd(avail) + ' USDT'}</b></div>
        <div><small>الرسوم 0.10%</small><b id="tfFee" dir="ltr">0.00</b></div>
        <div><small>${sell ? 'الصافي' : 'الكمية'}</small><b id="tfEst" dir="ltr">—</b></div>
      </div>
      <button class="tf-go ${sell ? 'sell' : 'buy'}" id="tfGo" data-act="submit" disabled>${sell ? 'بيع' : 'شراء'} ${esc(a.ticker)}</button>`;
    box.querySelectorAll('[data-act="side"]').forEach((b) => b.classList.toggle('on', b.dataset.side === S.side));
    box.querySelectorAll('[data-act="type"]').forEach((b) => b.classList.toggle('on', b.dataset.type === S.type));
    if (S.type === 'limit' && !q('#tfLimit').value) q('#tfLimit').value = S.lastPrice ? Number(S.lastPrice).toFixed(a.precision) : '';
    estimate();
  }
  function estimate() {
    const a = S.asset; if (!a) return;
    const price = Number(S.lastPrice) || 0;
    const raw = parseFloat(String((q('#tfAmount') || {}).value || '').replace(/,/g, ''));
    const lim = parseFloat(String((q('#tfLimit') || {}).value || '').replace(/,/g, ''));
    const px = S.type === 'limit' && Number.isFinite(lim) && lim > 0 ? lim : price;
    const fee = 0.001;
    const est = q('#tfEst'), feeEl = q('#tfFee');
    let ok = Number.isFinite(raw) && raw > 0 && px > 0;
    if (est && feeEl) {
      if (!ok) { est.textContent = '—'; feeEl.textContent = '0.00'; }
      else if (S.side === 'buy') {
        const qty = (raw * (1 - fee)) / px;
        est.textContent = qf(qty) + ' ' + a.ticker;
        feeEl.textContent = usd(raw * fee);
      } else {
        const gross = raw * px; const net = gross * (1 - fee);
        est.textContent = usd(net) + ' USDT';
        feeEl.textContent = usd(gross - net);
      }
    }
    const go = q('#tfGo');
    if (go) go.disabled = !(ok && !S.busy);
  }
  async function submit() {
    if (S.busy || !S.asset) return;
    if (!S.account) { toast('سجّل الدخول أولاً.', true); return; }
    const a = S.asset;
    const sell = S.side === 'sell';
    const raw = parseFloat(String(q('#tfAmount').value || '').replace(/,/g, ''));
    if (!Number.isFinite(raw) || raw <= 0) return toast(sell ? 'أدخل كمية صحيحة.' : 'أدخل مبلغاً صحيحاً.', true);
    const body = { key: uuid(), revision: S.account.revision, ticker: a.ticker, side: S.side, type: S.type };
    if (sell) body.qty = raw; else body.amount = raw;
    if (S.type === 'limit') body.limit = parseFloat(q('#tfLimit').value);
    S.busy = true; const go = q('#tfGo'); const txt = go.textContent; go.disabled = true; go.textContent = 'جارٍ الإرسال…';
    try {
      const d = await api('/api/tradfi/order', body);
      S.account = d; paintWallet(); renderSeg(); renderTradePane();
      if (S.pane === 'orders') { renderOrders(); renderPositions(); }
      if (S.pane === 'history') renderHistory();
      q('#tfAmount').value = ''; estimate();
      toast(d.replayed ? 'الطلب مسجَّل مسبقاً.' : (S.type === 'market' ? 'تم التنفيذ.' : 'تم تسجيل الأمر المحدّد.'));
      loadAccount(true);
    } catch (e) {
      toast(msg(e), true);
      if (e.code === 'state_conflict' || e.uncertain) loadAccount(true);
    } finally { S.busy = false; if (go) { go.textContent = txt; } estimate(); }
  }

  /* ====================== orders + positions ====================== */
  function renderOrders() {
    const box = q('#tfPaneOrders'); if (!box) return;
    if (S.authErr) { box.innerHTML = '<div class="tf-empty">سجّل الدخول لعرض أوامرك.</div>'; return; }
    if (!S.account) { box.innerHTML = '<div class="tf-empty">جارٍ التحميل…</div>'; return; }
    const orders = (S.account.orders || []).filter((o) => !S.asset || o.ticker === S.asset.ticker);
    let html = '<div class="tf-tbl-h"><b>الأوامر المفتوحة</b><span>' + orders.length + '</span>' +
      (orders.length ? '<button class="tf-mini" data-act="cancelAll">إلغاء الكل</button>' : '') + '</div>';
    if (!orders.length) html += '<div class="tf-empty sm">لا أوامر مفتوحة.</div>';
    else {
      html += '<div class="tf-orders">' + orders.map((o) => {
        const mkt = S.quotes[o.ticker] ? S.quotes[o.ticker].price : null;
        const a = S.catalog.find((x) => x.ticker === o.ticker);
        const pr = a ? a.precision : 2;
        const dist = mkt && o.limit ? Math.abs((mkt - o.limit) / o.limit) * 100 : null;
        const prog = o.limit && mkt ? Math.max(4, Math.min(100, 100 - Math.min(96, dist * 6))) : 4;
        return '<div class="tf-ord">' +
          '<div class="tf-ord-top"><span class="tf-side ' + o.side + '">' + (o.side === 'buy' ? 'شراء' : 'بيع') + '</span>' +
          '<b>' + esc(o.ticker) + '</b><span class="tf-type">محدّد</span>' +
          '<button class="tf-mini danger" data-act="cancel" data-id="' + esc(o.id) + '">إلغاء</button></div>' +
          '<div class="tf-ord-grid">' +
          '<div><small>سعر الأمر</small><b dir="ltr">' + usd(o.limit, pr) + '</b></div>' +
          '<div><small>الكمية</small><b dir="ltr">' + qf(o.qty) + '</b></div>' +
          '<div><small>المحجوز</small><b dir="ltr">' + (o.side === 'buy' ? usd(o.reserved) + ' $' : qf(o.reserved) + ' ' + esc(o.ticker)) + '</b></div>' +
          '</div>' +
          '<div class="tf-near"><span>السوق ' + (mkt ? usd(mkt, pr) + '$ · ' + (dist != null ? dist.toFixed(2) + '%' : '—') : '—') + '</span><i><b style="width:' + prog + '%"></b></i></div>' +
          '</div>';
      }).join('') + '</div>';
    }
    box.innerHTML = html;
  }
  function renderPositions() {
    const box = q('#tfPaneOrders'); if (!box || !S.account) return;
    const hs = (S.account.holdings || []);
    const list = S.asset ? hs.filter((h) => h.ticker === S.asset.ticker) : hs;
    let html = '<div class="tf-tbl-h"><b>مراكزك</b><span>' + list.length + '</span></div>';
    if (!list.length) { html += '<div class="tf-empty sm">لا تملك أسهمًا بعد.</div>'; box.insertAdjacentHTML('beforeend', html); return; }
    html += '<div class="tf-pos">' + list.map((h) => {
      const a = S.catalog.find((x) => x.ticker === h.ticker);
      const pr = a ? a.precision : 2;
      return '<div class="tf-card">' +
        '<div class="top"><b>' + esc(h.ticker) + '</b><span class="' + tone(h.pl) + '" dir="ltr">' + (h.pl == null ? '—' : (h.pl > 0 ? '+' : '') + usd(h.pl)) + '</span></div>' +
        '<div class="q" dir="ltr">' + qf(h.qty) + '</div>' +
        '<div class="v"><small>القيمة</small><b dir="ltr">' + (h.value == null ? '—' : usd(h.value) + ' $') + '</b></div>' +
        '<div class="v"><small>المتوسط</small><b dir="ltr">' + usd(h.avgCost, pr) + '</b></div>' +
        '<button data-act="sellAsset" data-ticker="' + esc(h.ticker) + '">بيع</button></div>';
    }).join('') + '</div>';
    box.insertAdjacentHTML('beforeend', html);
  }
  async function cancel(id) {
    try {
      const d = await api('/api/tradfi/order/' + encodeURIComponent(id) + '/cancel', { key: uuid() });
      S.account = d; paintWallet(); renderSeg(); renderOrders(); renderPositions(); toast('أُلغي الأمر.');
      loadAccount(true);
    } catch (e) { toast(msg(e), true); }
  }
  async function cancelAll() {
    try {
      const d = await api('/api/tradfi/orders/cancel-all', { key: uuid() });
      S.account = d; paintWallet(); renderSeg(); renderOrders(); renderPositions(); toast('أُلغيت كل الأوامر.');
      loadAccount(true);
    } catch (e) { toast(msg(e), true); }
  }

  /* ====================== history ====================== */
  const EV = {
    buy: { t: 'شراء', c: 'buy', i: I.buy }, sell: { t: 'بيع', c: 'sell', i: I.sell },
    order: { t: 'أمر محدّد', c: 'order', i: I.clock }, cancel: { t: 'إلغاء أمر', c: 'cancel', i: I.x },
  };
  const FILTERS = [{ k: 'all', n: 'الكل' }, { k: 'buy', n: 'شراء' }, { k: 'sell', n: 'بيع' }, { k: 'order', n: 'أوامر' }, { k: 'cancel', n: 'إلغاءات' }];
  const dayKey = (ts) => { const d = new Date(ts); return d.getFullYear() + '-' + d.getMonth() + '-' + d.getDate(); };
  function dayLabel(ts) {
    const d = new Date(ts), now = new Date(), y = new Date(Date.now() - 864e5);
    const same = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
    if (same(d, now)) return 'اليوم';
    if (same(d, y)) return 'أمس';
    return d.toLocaleDateString('ar', { day: 'numeric', month: 'long', year: 'numeric' });
  }
  const hm = (ts) => { const d = new Date(ts); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
  function renderHistory() {
    const box = q('#tfPaneHistory'); if (!box) return;
    if (S.authErr) { box.innerHTML = '<div class="tf-empty">سجّل الدخول لعرض سجلك.</div>'; return; }
    const all = (S.account && S.account.events ? S.account.events : []).slice();
    let bought = 0, sold = 0, fees = 0;
    for (const e of all) { if (e.type === 'buy') bought += Number(e.total) || 0; if (e.type === 'sell') sold += Number(e.total) || 0; fees += Number(e.fee) || 0; }
    const rows = all.filter((e) => S.histFilter === 'all' ? true : e.type === S.histFilter);
    let html = '<div class="tf-stats3">' +
      '<div><small>إجمالي الشراء</small><b dir="ltr">' + usd(bought) + '</b></div>' +
      '<div><small>إجمالي البيع</small><b dir="ltr">' + usd(sold) + '</b></div>' +
      '<div><small>الرسوم</small><b dir="ltr">' + usd(fees) + '</b></div></div>';
    html += '<div class="tf-filters">' + FILTERS.map((f) => '<button class="' + (S.histFilter === f.k ? 'on' : '') + '" data-act="filter" data-f="' + f.k + '">' + f.n + '</button>').join('') + '</div>';
    if (!rows.length) { html += '<div class="tf-empty sm">لا عمليات.</div>'; box.innerHTML = html; return; }
    html += '<div class="tf-tl">';
    let last = '';
    for (const e of rows) {
      const meta = EV[e.type] || EV.order;
      const k = dayKey(e.at);
      if (k !== last) { last = k; html += '<div class="tf-day"><span>' + dayLabel(e.at) + '</span></div>'; }
      let amt = '';
      if (e.type === 'buy') amt = '<span class="amt neg" dir="ltr">-' + usd(e.total) + '</span>';
      else if (e.type === 'sell') amt = '<span class="amt pos" dir="ltr">+' + usd(e.total) + '</span>';
      const chips = [];
      if (e.qty) chips.push(qf(e.qty));
      if (e.price) { const a = S.catalog.find((x) => x.ticker === e.ticker); chips.push('@ ' + usd(e.price, a ? a.precision : 2)); }
      if (e.fee) chips.push('رسوم ' + usd(e.fee));
      html += '<div class="tf-ev ' + meta.c + '"><span class="dot">' + meta.i + '</span>' +
        '<div class="card"><div class="l1"><b>' + meta.t + (e.ticker ? ' ' + esc(e.ticker) : '') + '</b>' + amt + '</div>' +
        (chips.length ? '<div class="l2" dir="ltr">' + chips.map((c) => '<i>' + c + '</i>').join('') + '</div>' : '') +
        '<div class="l3"><span>' + hm(e.at) + '</span><span class="st">' + (e.type === 'cancel' ? 'ملغى' : e.type === 'order' ? 'محجوز' : 'منفّذ') + '</span></div></div></div>';
    }
    html += '</div>';
    box.innerHTML = html;
  }

  /* ====================== events ====================== */
  function onClick(e) {
    const n = e.target.closest('[data-act]'); if (!n || !S.root || !S.root.contains(n)) return;
    const act = n.dataset.act;
    if (act === 'chip') { S.cat = n.dataset.cat; renderChips(); renderList(); }
    else if (act === 'row') open(n.dataset.ticker);
    else if (act === 'back') back();
    else if (act === 'iv') { if (S.interval === n.dataset.iv) return; S.interval = n.dataset.iv; S.candles = []; S.hasMore = true; renderIvs(); if (S.chart) S.chart.interval = S.interval; loadCandles(true); }
    else if (act === 'ma') { S.maOn = !S.maOn; if (S.chart) { S.chart.maOn = S.maOn; S.chart.draw(); } renderIvs(); }
    else if (act === 'pane') {
      S.pane = n.dataset.pane; renderSeg();
      q('#tfPaneTrade').hidden = S.pane !== 'trade';
      q('#tfPaneOrders').hidden = S.pane !== 'orders';
      q('#tfPaneHistory').hidden = S.pane !== 'history';
      if (S.pane === 'trade') renderTradePane();
      if (S.pane === 'orders') { renderOrders(); renderPositions(); }
      if (S.pane === 'history') renderHistory();
    }
    else if (act === 'side') { S.side = n.dataset.side; renderTradePane(); }
    else if (act === 'type') { S.type = n.dataset.type; renderTradePane(); }
    else if (act === 'pct') {
      const p = Number(n.dataset.p);
      const sell = S.side === 'sell';
      const h = S.asset ? holdingOf(S.asset.ticker) : null;
      const avail = S.account ? (sell ? Number(h ? h.qty : 0) : Number(S.account.cash.available || 0)) : 0;
      const v = avail * p / 100;
      q('#tfAmount').value = sell ? String(Math.floor(v * 1e8) / 1e8) : v.toFixed(2);
      estimate();
    }
    else if (act === 'submit') submit();
    else if (act === 'cancel') cancel(n.dataset.id);
    else if (act === 'cancelAll') cancelAll();
    else if (act === 'filter') { S.histFilter = n.dataset.f; renderHistory(); }
    else if (act === 'sellAsset') { open(n.dataset.ticker); S.side = 'sell'; renderTradePane(); }
    else if (act === 'refresh') {
      loadAccount(true); pollQuotes();
      if (S.asset) { liveTick(); }
      toast('تم التحديث.');
    }
  }
  function onInput(e) {
    if (e.target && (e.target.id === 'tfAmount' || e.target.id === 'tfLimit')) estimate();
  }

  /* ====================== mount ====================== */
  function mount(container) {
    if (!container) return;
    if (S.mounted && S.root && S.root.parentElement === container) { syncSearch(); return; }
    if (S.mounted) unmount();
    container.innerHTML = '<div class="tf" id="tfRoot">' + shell() + '</div>';
    S.root = container.querySelector('#tfRoot');
    S.mounted = true;
    S.root.addEventListener('click', onClick);
    S.root.addEventListener('input', onInput);
    S.root.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const row = e.target.closest('[data-act="row"]');
      if (row) { e.preventDefault(); row.click(); }
    });
    const qEl = document.getElementById('q');
    if (qEl) { S._ph = qEl.placeholder; qEl.placeholder = 'ابحث عن سهم أو مؤشّر…'; S._search = () => { S.q = qEl.value.trim(); if (!S.asset) renderList(); }; qEl.addEventListener('input', S._search); }
    syncSearch();
    renderChips(); renderList(); paintWallet();
    loadCatalog(); loadAccount(true);
    S.timers[0] = setInterval(() => { if (!document.hidden && !S.asset) { pollQuotes(); } }, 15000);
  }
  function syncSearch() { const el = document.getElementById('q'); if (el) { S.q = el.value.trim(); if (!S.asset) renderList(); } }
  function unmount() {
    if (!S.mounted) return;
    S.timers.forEach((t) => clearInterval(t)); S.timers = [];
    if (S.chart) { S.chart.destroy(); S.chart = null; }
    const qEl = document.getElementById('q');
    if (qEl) { if (S._search) qEl.removeEventListener('input', S._search); if (S._ph) qEl.placeholder = S._ph; }
    if (S.root) S.root.remove();
    S.root = null; S.mounted = false; S.asset = null; S.candles = []; S.account = null;
  }

  window.ApexTradFi = { mount, unmount, open, isMounted: () => S.mounted, isDetail: () => !!S.asset, state: S };
})();
