/* TradFi (US stocks / bStocks) embedded inside markets.html — prices from the
   platform market cache (Binance Spot), execution inside the platform. */
(function () {
  'use strict';
  if (window.ApexTradFi) return;

  const TOKEN = (() => {
    try { const s = JSON.parse(localStorage.getItem('skygo_session') || 'null'); return (s && s.token) || localStorage.getItem('apex_token') || ''; }
    catch (e) { return localStorage.getItem('apex_token') || ''; }
  })();
  const ERR = {
    unauthorized: 'انتهت الجلسة. سجّل الدخول مجدداً.', session_revoked: 'انتهت الجلسة. سجّل الدخول مجدداً.',
    insufficient_cash: 'رصيد التداول غير كافٍ. حوّل من محفظتك أولاً.', insufficient_units: 'لا تملك كمية كافية من هذا السهم.',
    size_too_small: 'أصغر حجم للطلب 1 USDT.', bad_amount: 'أدخل مبلغاً صحيحاً.', bad_qty: 'أدخل كمية صحيحة.',
    bad_limit: 'أدخل سعراً صحيحاً للطلب المحدّد.', state_conflict: 'تغيّر حسابك. حدّث وأعد المحاولة.',
    idempotency_conflict: 'أُرسل هذا الطلب سابقاً بقيمة مختلفة. أعد المحاولة.', market_unavailable: 'تعذّر الحصول على سعر السوق الآن.',
    order_not_found: 'الطلب غير موجود أو نُفّذ بالفعل.', spot_reserved: 'الرصيد المتاح في المحفظة غير كافٍ.',
    too_many_operations: 'محاولات كثيرة. انتظر دقيقة.', account_not_found: 'تعذّر العثور على حساب المحفظة.',
    tradfi_storage_unavailable: 'خدمة التمويل التقليدي غير متاحة الآن.', tradfi_state_unavailable: 'تعذّر تحميل حسابك.'
  };
  const msg = e => (e && (ERR[e.code] || ERR[e.error] || ERR[e.message])) || 'تعذّر إتمام العملية. حاول مجدداً.';

  async function api(path, body) {
    const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), 20000);
    try {
      const r = await fetch(path, {
        method: body ? 'POST' : 'GET', cache: 'no-store', signal: ctl.signal,
        headers: Object.assign({ Accept: 'application/json' }, TOKEN ? { Authorization: 'Bearer ' + TOKEN } : {}, body ? { 'Content-Type': 'application/json' } : {}),
        body: body ? JSON.stringify(body) : undefined,
      });
      let d = null; try { d = await r.json(); } catch (_) { throw Object.assign(Error('uncertain'), { uncertain: true }); }
      if (r.status === 401) { location.href = 'login.html?next=' + encodeURIComponent('markets.html'); throw Object.assign(Error('unauthorized'), { code: 'unauthorized' }); }
      if (!r.ok || d.ok !== true) throw Object.assign(Error(d.error || 'error'), { code: d.error });
      return d;
    } catch (e) {
      if (e.name === 'AbortError' || e instanceof TypeError) e.uncertain = true;
      throw e;
    } finally { clearTimeout(timer); }
  }
  const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : 'k-' + Date.now() + '-' + Math.random().toString(36).slice(2, 12));
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const dec = v => { const n = Math.abs(Number(v) || 0); return n >= 1 ? 2 : n >= 0.01 ? 4 : 6; };
  const fmt = (v, d) => { const n = Number(v); if (!Number.isFinite(n)) return '—'; return n.toLocaleString('en-US', { minimumFractionDigits: d === undefined ? dec(n) : d, maximumFractionDigits: d === undefined ? dec(n) : d }); };
  const qtyFmt = v => { const n = Number(v); if (!Number.isFinite(n)) return '—'; return n.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 8 }); };
  const compact = v => { const n = Number(v); if (!Number.isFinite(n) || n <= 0) return '—'; if (n >= 1e9) return (n / 1e9).toFixed(2) + 'B'; if (n >= 1e6) return (n / 1e6).toFixed(2) + 'M'; if (n >= 1e3) return (n / 1e3).toFixed(1) + 'K'; return n.toFixed(2); };

  const S = {
    mounted: false, root: null, catalog: [], quotes: {}, cat: 'all', q: '',
    asset: null, interval: '1h', candles: [], offset: 0, bars: 90, hasMore: true, loading: false, loadToken: 0,
    account: null, side: 'buy', type: 'market', pane: 'trade', histFilter: 'all', sheetDir: 'to_tradfi',
    busy: false, quoteTimer: null, detailTimer: null, rebuiltAt: 0
  };

  /* ================= shell ================= */
  const ICON = {
    up: '<svg viewBox="0 0 24 24"><path d="M12 19V5M5 12l7-7 7 7"/></svg>',
    down: '<svg viewBox="0 0 24 24"><path d="M12 5v14M19 12l-7 7-7-7"/></svg>',
    swap: '<svg viewBox="0 0 24 24"><path d="M4 9h13l-3-3M20 15H7l3 3"/></svg>',
    x: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>',
    refresh: '<svg viewBox="0 0 24 24"><path d="M21 12a9 9 0 1 1-3-6.7M21 4v5h-5"/></svg>'
  };
  function shell() {
    return `
      <div class="tf-main">
        <div class="tf-hero">
          <button class="tf-ic" data-act="refresh" aria-label="تحديث">${ICON.refresh}</button>
          <div class="tf-lbl"><i></i> رصيد التداول المتاح</div>
          <div class="tf-amt" id="tfCash">— <small>USDT</small></div>
          <div class="tf-sub" id="tfSub">—</div>
          <div class="tf-acts">
            <button data-act="transfer" data-dir="to_tradfi">إيداع من المحفظة</button>
            <button class="gh" data-act="transfer" data-dir="to_spot">سحب إلى المحفظة</button>
          </div>
        </div>
        <div class="tf-note" id="tfNote"><span>i</span><div>الأسعار من Binance Spot، والتنفيذ داخل المنصة. توفّر الرموز يختلف حسب المنطقة ويظهر «غير متاح» عند غياب السعر.</div></div>
        <div class="tf-chips" id="tfChips"></div>
        <div class="tf-head"><b>الأصول المتاحة</b><span id="tfCount">—</span></div>
        <div class="tf-list" id="tfList"></div>
      </div>
      <div class="tf-detail" id="tfDetail">
        <div class="tf-dhead">
          <button class="tf-back" data-act="back" aria-label="رجوع">‹</button>
          <div class="t"><b id="tfTicker">—</b><span id="tfName">—</span></div>
          <button class="tf-back" data-act="refresh" aria-label="تحديث">${ICON.refresh}</button>
        </div>
        <div class="tf-dpx"><b id="tfPrice" dir="ltr">—</b><span id="tfChange" dir="ltr">—</span></div>
        <div class="tf-dstats">
          <div><small>أعلى 24س</small><b id="tfHigh">—</b></div>
          <div><small>أدنى 24س</small><b id="tfLow">—</b></div>
          <div><small>حجم التداول</small><b id="tfVol">—</b></div>
        </div>
        <div class="tf-ivs" id="tfIvs"></div>
        <div class="tf-chart">
          <canvas id="tfChart" height="250"></canvas>
          <div class="tf-cl" id="tfChartLoad">جارٍ تحميل شموع أقدم…</div>
          <div class="tf-tip" id="tfTip"></div>
        </div>
        <div class="tf-hint" id="tfHint">اسحب للتمرير · عجلة الفأرة للتكبير · 500 شمعة لكل صفحة</div>
        <div class="tf-seg" id="tfSeg">
          <button data-act="pane" data-pane="trade" class="on">تنفيذ</button>
          <button data-act="pane" data-pane="orders">الأوامر <em id="tfOrdCount"></em></button>
          <button data-act="pane" data-pane="history">السجل</button>
        </div>
        <div class="tf-pane" id="tfPaneTrade">
          <div class="tf-side">
            <button class="buy on" data-act="side" data-side="buy">شراء</button>
            <button class="sell" data-act="side" data-side="sell">بيع</button>
          </div>
          <div class="tf-side" style="margin-bottom:8px">
            <button class="on" data-act="type" data-type="market">سوق</button>
            <button data-act="type" data-type="limit">محدّد</button>
          </div>
          <div class="tf-fld"><label id="tfAmtLabel">المبلغ — USDT</label>
            <div class="line"><input id="tfAmount" inputmode="decimal" placeholder="0.00" dir="ltr"><span class="u" id="tfAmtUnit">USDT</span></div></div>
          <div class="tf-fld" id="tfLimitWrap" style="display:none"><label>سعر التنفيذ — USDT</label>
            <div class="line"><input id="tfLimit" inputmode="decimal" placeholder="0.00" dir="ltr"><span class="u">USDT</span></div></div>
          <div class="tf-pcts" id="tfPcts"></div>
          <div class="tf-mini">
            <div><small>المتاح</small><b id="tfAvail" dir="ltr">—</b></div>
            <div><small>الرسوم</small><b id="tfFee" dir="ltr">0.00</b></div>
            <div><small>التقدير</small><b id="tfEst" dir="ltr">0.00</b></div>
          </div>
          <div class="tf-sum" style="padding:0 2px 7px;justify-content:flex-end"><span id="tfEstNote"></span></div>
          <button class="tf-go buy" id="tfGo" data-act="submit" disabled>شراء</button>
          <div style="height:12px"></div>
        </div>
        <div class="tf-pane" id="tfPaneOrders" hidden></div>
        <div class="tf-pane" id="tfPaneHistory" hidden></div>
      </div>
      <div class="tf-mask" id="tfMask" data-act="sheetClose"></div>
      <div class="tf-sheet" id="tfSheet">
        <button class="x" data-act="sheetClose" aria-label="إغلاق">×</button>
        <h3 id="tfSheetTitle">إيداع من المحفظة</h3>
        <p id="tfSheetDesc"></p>
        <div class="tf-fld"><label>المبلغ — USDT</label><div class="line"><input id="tfSheetAmt" inputmode="decimal" placeholder="0.00" dir="ltr"><span class="u">USDT</span></div></div>
        <p style="margin:0 0 11px">متاح <b id="tfSheetAvail">—</b> USDT</p>
        <button class="go" data-act="sheetGo">تأكيد التحويل</button>
      </div>
      <div class="tf-toast" id="tfToast"></div>`;
  }

  function q(sel) { return S.root ? S.root.querySelector(sel) : null; }
  let toastTimer = null;
  function toast(text, bad) {
    if (typeof window.toast === 'function') { try { window.toast(text); return; } catch (e) {} }
    const el = q('#tfToast'); if (!el) return;
    el.textContent = text; el.classList.toggle('bad', !!bad); el.classList.add('on');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('on'), 3200);
  }

  const CATS = [{ k: 'all', n: 'الكل' }, { k: 'stock', n: 'أسهم' }, { k: 'etf', n: 'صناديق ETF' }];
  function renderChips() {
    const box = q('#tfChips'); if (!box) return;
    box.innerHTML = CATS.map(c => '<button class="tf-chip' + (S.cat === c.k ? ' on' : '') + '" data-act="chip" data-cat="' + c.k + '">' + c.n + '</button>').join('');
  }
  function skeleton(n) {
    let h = '';
    for (let i = 0; i < n; i++) h += '<div class="tf-row"><span class="tf-av" style="opacity:.35"></span><div class="tf-nm"><div class="tf-sk" style="width:58px"></div><div class="tf-sk" style="width:98px;margin-top:6px"></div></div><div class="tf-px"><div class="tf-sk" style="width:52px;margin-inline-start:auto"></div></div></div>';
    return h;
  }
  function renderList() {
    const list = q('#tfList'); if (!list) return;
    if (!S.catalog.length) { list.innerHTML = skeleton(6); q('#tfCount').textContent = '…'; return; }
    const term = String(S.q || '').trim();
    const up = term.toUpperCase();
    const rows = S.catalog.filter(a => (S.cat === 'all' || a.category === S.cat) &&
      (!term || a.ticker.includes(up) || String(a.name || '').toUpperCase().includes(up) || String(a.nameAr || '').includes(term)));
    q('#tfCount').textContent = rows.length + ' أصل';
    if (!rows.length) {
      list.innerHTML = '<div class="tf-empty"><div class="big">🔍</div>لا توجد نتائج مطابقة.<br>جرّب رمزاً آخر أو غيّر التصنيف.</div>';
      return;
    }
    list.innerHTML = rows.map(a => {
      const d = S.quotes[a.ticker];
      let px = '<b style="color:#6b7684">غير متاح</b><em class="na">—</em>';
      if (d && d.price) {
        const ch = Number(d.changePct) || 0;
        px = '<b>' + fmt(d.price) + '<small>$</small></b><em class="' + (ch > 0 ? 'up' : ch < 0 ? 'dn' : 'eq') + '">' + (ch > 0 ? '+' : '') + ch.toFixed(2) + '%</em>';
      }
      return '<div class="tf-row" role="button" tabindex="0" data-act="row" data-ticker="' + esc(a.ticker) + '">' +
        '<span class="tf-av" style="background:' + (a.color || '#39424e') + '">' + esc(a.ticker.slice(0, 4)) + '</span>' +
        '<div class="tf-nm"><b>' + esc(a.ticker) + '</b><span>' + esc(a.nameAr || a.name || '') + '</span></div>' +
        '<div class="tf-px">' + px + '</div></div>';
    }).join('');
  }

  function updateHero() {
    const a = S.account;
    q('#tfCash').innerHTML = (a ? fmt(a.availableCash, 2) : '—') + ' <small>USDT</small>';
    q('#tfSub').textContent = a ? ('المحجوز في الأوامر ' + fmt(a.reservedCash, 2) + ' · قيمة الأسهم ' + (a.holdingsValue != null ? fmt(a.holdingsValue, 2) + ' $' : '—')) : 'جارٍ التحميل…';
  }
  async function loadCatalog() {
    try {
      const d = await api('/api/tradfi/catalog');
      S.catalog = Array.isArray(d.assets) ? d.assets : [];
      renderList();
      if (!S.catalog.length) {
        const n = q('#tfNote'); if (n) { n.classList.add('warn'); n.querySelector('div').textContent = 'لا تتوفر رموز أسهم في منطقتك حالياً. تُعرض الأسعار فقط عند توفر السوق.'; }
        return;
      }
      pollQuotes();
    } catch (e) { renderList(); }
  }
  let polling = false;
  async function pollQuotes() {
    if (!S.catalog.length || polling) return;
    polling = true;
    try {
      const all = S.catalog.map(a => a.ticker);
      const chunks = [];
      for (let i = 0; i < all.length; i += 30) chunks.push(all.slice(i, i + 30));
      const res = await Promise.all(chunks.map(c => api('/api/tradfi/quotes?tickers=' + encodeURIComponent(c.join(','))).catch(() => null)));
      for (const d of res) for (const x of (d && d.quotes) || []) S.quotes[x.ticker] = x;
      if (!S.asset) renderList(); else paintQuote();
    } catch (e) { } finally { polling = false; }
  }
  async function loadAccount() {
    try {
      S.account = await api('/api/tradfi/account');
      updateHero();
      if (S.asset) { renderOrders(); renderHistory(); renderTradePane(); }
    } catch (e) { if (e.code !== 'unauthorized') toast(msg(e), true); }
  }

  /* ================= detail ================= */
  const IVS = [['5m', '5د'], ['15m', '15د'], ['1h', '1س'], ['4h', '4س'], ['1d', 'يوم']];
  function open(ticker) {
    const a = S.catalog.find(x => x.ticker === String(ticker).toUpperCase());
    if (!S.mounted) return;
    if (!a) { toast('هذا الأصل غير متاح في منطقتك.', true); return; }
    S.asset = a; S.offset = 0; S.candles = []; S.hasMore = true; S.pane = 'trade';
    S.root.classList.add('is-detail');
    q('#tfTicker').textContent = a.ticker;
    q('#tfName').textContent = (a.nameAr || a.name || '') + ' · ' + (a.currency === 'bStock' ? 'سهم رمزي bStock' : 'سهم');
    renderIvs(); renderSeg(); paintQuote(); renderTradePane();
    q('#tfPaneOrders').hidden = true; q('#tfPaneHistory').hidden = true; q('#tfPaneTrade').hidden = false;
    S.root.scrollIntoView({ block: 'start', behavior: 'smooth' });
    requestAnimationFrame(() => { sizeCanvas(); loadCandles(true); });
    loadAccount();
    clearInterval(S.detailTimer);
    S.detailTimer = setInterval(() => { if (!document.hidden && S.asset) refreshQuoteOne(); }, 5000);
  }
  function back() {
    S.asset = null; clearInterval(S.detailTimer); S.detailTimer = null;
    S.root.classList.remove('is-detail');
    renderList(); pollQuotes();
  }
  function renderIvs() {
    q('#tfIvs').innerHTML = IVS.map(([k, n]) => '<button class="tf-iv' + (S.interval === k ? ' on' : '') + '" data-act="iv" data-iv="' + k + '">' + n + '</button>').join('');
  }
  function renderSeg() {
    const n = S.account ? (S.account.orders || []).length : 0;
    q('#tfSeg').innerHTML =
      '<button data-act="pane" data-pane="trade"' + (S.pane === 'trade' ? ' class="on"' : '') + '>تنفيذ</button>' +
      '<button data-act="pane" data-pane="orders"' + (S.pane === 'orders' ? ' class="on"' : '') + '>الأوامر <em>' + (n ? '(' + n + ')' : '') + '</em></button>' +
      '<button data-act="pane" data-pane="history"' + (S.pane === 'history' ? ' class="on"' : '') + '>السجل</button>';
  }
  function paintQuote() {
    const a = S.asset; if (!a) return;
    const d = S.quotes[a.ticker];
    if (d && d.price) {
      q('#tfPrice').textContent = fmt(d.price) + ' $';
      const ch = Number(d.changePct) || 0, e = q('#tfChange');
      e.textContent = (ch > 0 ? '+' : '') + ch.toFixed(2) + '%';
      e.style.color = ch > 0 ? 'var(--tf-green)' : ch < 0 ? 'var(--tf-red)' : 'var(--tf-mut)';
      e.style.background = ch > 0 ? 'rgba(14,203,129,.12)' : ch < 0 ? 'rgba(246,70,93,.12)' : 'rgba(138,148,163,.1)';
      q('#tfHigh').textContent = fmt(d.high); q('#tfLow').textContent = fmt(d.low); q('#tfVol').textContent = compact(d.quoteVolume) + ' $';
      q('#tfEstNote').textContent = '';
    } else {
      q('#tfPrice').textContent = 'غير متاح'; q('#tfChange').textContent = '—';
      q('#tfChange').style.cssText = 'background:rgba(138,148,163,.1);color:var(--tf-mut)';
      q('#tfHigh').textContent = '—'; q('#tfLow').textContent = '—'; q('#tfVol').textContent = '—';
      q('#tfEstNote').textContent = 'السعر غير متاح';
    }
    renderTradePane();
  }
  async function refreshQuoteOne() {
    if (!S.asset) return;
    try {
      const d = await api('/api/tradfi/quotes?tickers=' + S.asset.ticker);
      for (const x of d.quotes || []) S.quotes[x.ticker] = x;
      paintQuote();
    } catch (e) { }
  }

  /* ================= candles + chart ================= */
  async function loadCandles(reset) {
    if (!S.asset || S.loading) return;
    S.loading = true; const my = ++S.loadToken;
    q('#tfChartLoad').classList.toggle('on', !reset);
    try {
      const end = reset ? '' : '&endTime=' + (S.candles[0] ? S.candles[0].time : '');
      const d = await api('/api/tradfi/candles?asset=' + S.asset.ticker + '&interval=' + S.interval + '&limit=500' + end);
      if (my !== S.loadToken) return;
      const fresh = Array.isArray(d.candles) ? d.candles : [];
      if (reset) { S.candles = fresh; S.offset = 0; }
      else {
        const first = S.candles[0] && S.candles[0].time;
        const older = fresh.filter(c => !first || c.time < first);
        S.candles = older.concat(S.candles);
        S.offset += older.length;
        if (!older.length) S.hasMore = false;
      }
      S.hasMore = !!d.hasMore && S.candles.length < 4500;
      if (!S.hasMore) q('#tfHint').textContent = 'بداية التاريخ المتاح · 500 شمعة لكل صفحة';
      draw();
    } catch (e) {
      if (my === S.loadToken) toast(e.code === 'asset_unavailable' ? 'هذا الرمز غير متاح في منطقتك.' : 'تعذّر تحميل الشموع.', true);
      S.hasMore = false;
    } finally { S.loading = false; q('#tfChartLoad').classList.remove('on'); }
  }
  let cv = null, cx = null, drag = null, hover = null, raf = 0;
  function sizeCanvas() {
    cv = q('#tfChart'); if (!cv) return;
    cx = cv.getContext('2d');
    const r = cv.getBoundingClientRect(); if (!r.width) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    cv.width = Math.round(r.width * dpr); cv.height = Math.round(r.height * dpr);
    cx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  function visible() {
    const n = S.candles.length; if (!n) return null;
    S.offset = Math.min(Math.max(0, S.offset), Math.max(0, n - S.bars));
    const end = n - S.offset, start = Math.max(0, end - S.bars);
    return { list: S.candles.slice(start, end) };
  }
  function draw() {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      if (!cv || !cx) return;
      const W = cv.clientWidth, H = cv.clientHeight; if (!W) return;
      cx.clearRect(0, 0, W, H);
      const v = visible();
      const padR = 52, padT = 9, padB = 16, volH = 34, gap = 5;
      const plotW = W - padR - 6, priceH = H - padT - padB - volH - gap;
      if (!v || !v.list.length) {
        cx.fillStyle = '#5c6675'; cx.font = '11px Tahoma'; cx.textAlign = 'center';
        cx.fillText(S.loading ? 'جارٍ تحميل الشموع…' : 'لا توجد بيانات شموع', W / 2, H / 2); return;
      }
      let hi = -Infinity, lo = Infinity, vmax = 0;
      for (const c of v.list) { hi = Math.max(hi, c.high); lo = Math.min(lo, c.low); vmax = Math.max(vmax, c.volume || 0); }
      const pad = (hi - lo) * 0.08 || Math.abs(hi) * 0.01 || 1; hi += pad; lo -= pad; vmax = vmax || 1;
      const y = p => padT + (hi - p) / (hi - lo) * priceH;
      const lastClose = v.list[v.list.length - 1].close;
      cx.strokeStyle = '#161d26'; cx.lineWidth = 1; cx.font = '9px Tahoma';
      for (let i = 0; i <= 4; i++) {
        const p = lo + (hi - lo) * i / 4, yy = Math.round(y(p)) + .5;
        cx.beginPath(); cx.moveTo(0, yy); cx.lineTo(plotW, yy); cx.stroke();
        if (Math.abs(yy - y(lastClose)) > 9) { cx.fillStyle = '#5c6675'; cx.textAlign = 'right'; cx.fillText(fmt(p), W - 3, yy + 3); }
      }
      const cw = plotW / v.list.length, bw = Math.max(1, Math.min(13, cw * 0.62));
      v.list.forEach((c, i) => {
        const x = i * cw + cw / 2, bull = c.close >= c.open;
        const col = bull ? '#0ecb81' : '#f6465d';
        cx.strokeStyle = col; cx.fillStyle = col; cx.lineWidth = 1;
        cx.beginPath(); cx.moveTo(Math.round(x) + .5, y(c.high)); cx.lineTo(Math.round(x) + .5, y(c.low)); cx.stroke();
        const y1 = y(Math.max(c.open, c.close)), y2 = y(Math.min(c.open, c.close));
        cx.fillRect(x - bw / 2, y1, bw, Math.max(1, y2 - y1));
        const vh = Math.max(1, (c.volume || 0) / vmax * volH);
        cx.globalAlpha = .32; cx.fillRect(x - bw / 2, H - padB - vh, bw, vh); cx.globalAlpha = 1;
      });
      const last = v.list[v.list.length - 1], ly = y(last.close);
      cx.strokeStyle = 'rgba(240,185,11,.45)'; cx.setLineDash([4, 4]);
      cx.beginPath(); cx.moveTo(0, ly); cx.lineTo(plotW, ly); cx.stroke(); cx.setLineDash([]);
      cx.fillStyle = '#f0b90b'; cx.fillRect(W - padR + 2, ly - 7.5, padR - 6, 15);
      cx.fillStyle = '#05070a'; cx.textAlign = 'center'; cx.font = 'bold 9px Tahoma';
      cx.fillText(fmt(last.close), W - padR / 2 - 2, ly + 3.2);
      cx.fillStyle = '#5c6675'; cx.font = '9px Tahoma';
      const marks = [0, Math.floor(v.list.length / 3), Math.floor(2 * v.list.length / 3), v.list.length - 1];
      const two = n => String(n).padStart(2, '0');
      marks.forEach(i => {
        const c = v.list[i]; if (!c) return;
        const t = new Date(c.time);
        const lbl = two(t.getMonth() + 1) + '/' + two(t.getDate()) + ' ' + two(t.getHours()) + ':' + two(t.getMinutes());
        cx.textAlign = i === 0 ? 'left' : i === v.list.length - 1 ? 'right' : 'center';
        cx.fillText(lbl, Math.max(2, Math.min(plotW - 2, i * cw + cw / 2)), H - 4);
      });
      if (hover && hover.i >= 0 && v.list[hover.i]) {
        const x = hover.i * cw + cw / 2;
        cx.strokeStyle = 'rgba(238,242,246,.3)'; cx.setLineDash([3, 3]);
        cx.beginPath(); cx.moveTo(x, 0); cx.lineTo(x, H - padB); cx.stroke(); cx.setLineDash([]);
      }
    });
  }
  function idxAt(clientX) {
    const v = visible(); if (!v) return -1;
    const cw = (cv.clientWidth - 58) / v.list.length;
    return Math.max(0, Math.min(v.list.length - 1, Math.floor(clientX / cw)));
  }
  function wireChart() {
    if (!cv) return;
    cv.addEventListener('pointerdown', e => { if (!S.candles.length) return; cv.setPointerCapture(e.pointerId); drag = { x: e.clientX, start: S.offset }; });
    cv.addEventListener('pointermove', e => {
      const v = visible(); if (!v) return;
      if (drag) {
        const cw = Math.max(1, (cv.clientWidth - 58) / v.list.length);
        S.offset = Math.round(drag.start + (e.clientX - drag.x) / cw);
        draw();
        if (S.candles.length - S.offset - S.bars < 40 && S.hasMore && !S.loading) loadCandles(false);
      }
      const i = idxAt(e.clientX), c = v.list[i]; if (!c) return;
      hover = { i };
      const tip = q('#tfTip');
      tip.textContent = timeHm(c.time) + '  O ' + fmt(c.open) + '  H ' + fmt(c.high) + '  L ' + fmt(c.low) + '  C ' + fmt(c.close);
      tip.classList.add('on'); draw();
    });
    const stop = () => { drag = null; };
    cv.addEventListener('pointerup', stop); cv.addEventListener('pointercancel', stop);
    cv.addEventListener('pointerleave', () => { hover = null; q('#tfTip').classList.remove('on'); stop(); draw(); });
    cv.addEventListener('wheel', e => { e.preventDefault(); S.bars = Math.max(25, Math.min(200, Math.round(S.bars * (e.deltaY > 0 ? 1.15 : 0.87)))); draw(); }, { passive: false });
  }
  const timeHm = t => { const d = new Date(t), two = n => String(n).padStart(2, '0'); return two(d.getMonth() + 1) + '/' + two(d.getDate()) + ' ' + two(d.getHours()) + ':' + two(d.getMinutes()); };

  /* ================= trade ================= */
  function renderTradePane() {
    const a = S.asset; if (!a) return;
    const sell = S.side === 'sell';
    const sb = q('#tfPaneTrade');
    sb.querySelectorAll('[data-act="side"]').forEach(b => b.classList.toggle('on', b.dataset.side === S.side));
    sb.querySelectorAll('[data-act="type"]').forEach(b => b.classList.toggle('on', b.dataset.type === S.type));
    q('#tfAmtLabel').textContent = sell ? 'الكمية بالأسهم' : 'المبلغ بالدولار';
    q('#tfAmtUnit').textContent = sell ? a.ticker : 'USDT';
    q('#tfAmount').placeholder = sell ? '0.00000000' : '0.00';
    q('#tfLimitWrap').style.display = S.type === 'limit' ? '' : 'none';
    const go = q('#tfGo');
    go.className = 'tf-go ' + (sell ? 'sell' : 'buy');
    go.textContent = (sell ? 'بيع ' : 'شراء ') + a.ticker + (S.type === 'limit' ? ' · أمر محدّد' : ' · سوق');
    const h = S.account ? (S.account.holdings || []).find(x => x.ticker === a.ticker) : null;
    const avail = S.account ? (sell ? Number(h && h.qty || 0) : Number(S.account.availableCash || 0)) : 0;
    q('#tfAvail').textContent = sell ? qtyFmt(avail) + ' ' + a.ticker : fmt(avail, 2) + ' USDT';
    q('#tfPcts').innerHTML = [25, 50, 75, 100].map(p => '<button data-act="pct" data-p="' + p + '">' + p + '%</button>').join('');
    estimate();
  }
  function estimate() {
    const a = S.asset; if (!a) return;
    const d = S.quotes[a.ticker], price = d && d.price ? Number(d.price) : 0;
    const raw = parseFloat(String(q('#tfAmount').value || '').replace(/,/g, ''));
    const fee = 0.001;
    let out = '0.00';
    if (price && Number.isFinite(raw) && raw > 0) {
      if (S.side === 'buy') { out = qtyFmt((raw * (1 - fee)) / price) + ' ' + a.ticker; q('#tfFee').textContent = fmt(raw * fee, 2); }
      else { const g = raw * price, f = g * fee; out = fmt(g - f, 2) + ' USDT'; q('#tfFee').textContent = fmt(f, 2); }
    } else q('#tfFee').textContent = '0.00';
    q('#tfEst').textContent = out;
    const limitOk = S.type !== 'limit' || (Number.isFinite(parseFloat(q('#tfLimit').value)) && parseFloat(q('#tfLimit').value) > 0);
    q('#tfGo').disabled = !(price && Number.isFinite(raw) && raw > 0 && limitOk && !S.busy);
  }
  async function submit() {
    if (S.busy || !S.asset || !S.account) return;
    S.busy = true; const go = q('#tfGo'), txt = go.textContent; go.disabled = true; go.textContent = 'جارٍ الإرسال…';
    try {
      const body = { action: 'order', key: uuid(), revision: S.account.revision, sym: S.asset.ticker, side: S.side, type: S.type };
      if (S.side === 'buy') body.amount = Number(q('#tfAmount').value).toFixed(8); else body.qty = Number(q('#tfAmount').value).toFixed(8);
      if (S.type === 'limit') body.limit = Number(q('#tfLimit').value).toFixed(8);
      const d = await api('/api/tradfi/operation', body);
      S.account = d; updateHero(); renderSeg(); renderOrders(); renderHistory(); renderTradePane();
      q('#tfAmount').value = '';
      toast(d.replayed ? 'الطلب مسجّل مسبقاً — الحالة محدّثة.' : (S.type === 'market' ? 'تم تنفيذ الطلب.' : 'تم تسجيل الأمر المحدّد.'));
    } catch (e) {
      toast(msg(e), true);
      if (e.code === 'state_conflict' || e.uncertain) loadAccount();
    } finally { S.busy = false; go.textContent = txt; renderTradePane(); }
  }

  /* ================= orders ================= */
  function renderOrders() {
    const box = q('#tfPaneOrders'); if (!box) return;
    const a = S.account;
    if (!a) { box.innerHTML = '<div class="tf-empty">جارٍ تحميل الحساب…</div>'; return; }
    const orders = a.orders || [];
    let html = '<div class="tf-sec"><b>أوامر مفتوحة</b><span>' + (orders.length ? orders.length + ' أمر' : 'لا شيء') + '</span></div>';
    if (!orders.length) {
      html += '<div class="tf-empty" style="padding:22px 12px;border:1px dashed var(--tf-line);border-radius:12px">لا توجد أوامر مفتوحة.<br><span style="font-size:10.5px">الأوامر المحدّدة تُنفَّذ تلقائياً عند وصول السعر.</span></div>';
    } else {
      html += orders.map(o => {
        const sell = o.side === 'sell';
        const qd = S.quotes[o.sym];
        const mkt = qd && qd.price ? Number(qd.price) : null;
        const lim = Number(o.limit) || 0;
        const dist = mkt ? Math.abs(lim - mkt) / mkt : null;
        const near = dist == null ? 0 : Math.max(0, Math.min(100, Math.round((1 - Math.min(dist, 0.1) / 0.1) * 100)));
        const qty = sell ? Number(o.qty) : (mkt ? (Number(o.amount) * (1 - 0.001)) / Math.max(lim, 0.00000001) : null);
        return '<div class="tf-ord">' +
          '<div class="r1"><span class="tf-tag ' + (sell ? 'sell' : 'buy') + '">' + (sell ? 'بيع' : 'شراء') + '</span>' +
          '<span class="sym">' + esc(o.sym) + '</span><span class="tf-tag ' + (o.type === 'limit' ? 'limit' : 'market') + '">' + (o.type === 'limit' ? 'محدّد' : 'سوق') + '</span>' +
          '<button class="cancel" data-act="cancel" data-id="' + esc(o.id) + '">إلغاء</button></div>' +
          '<div class="grid">' +
          '<div><small>الكمية المتوقعة</small><b>' + (qty ? qtyFmt(qty) : '—') + '</b></div>' +
          '<div><small>سعر الأمر</small><b>' + fmt(lim) + '$</b></div>' +
          '<div><small>المحجوز</small><b>' + (sell ? qtyFmt(o.qty) + ' سهم' : fmt(o.amount, 2) + ' USDT') + '</b></div>' +
          '</div>' +
          '<div class="near"><span>' + (mkt ? 'السوق ' + fmt(mkt) + '$ · يبعد ' + (dist * 100).toFixed(2) + '%' : 'السعر غير متاح') + '</span><i><b style="width:' + near + '%"></b></i></div>' +
          '</div>';
      }).join('');
    }
    const holds = a.holdings || [];
    html += '<div class="tf-sec" style="margin-top:12px"><b>مراكزك</b><span>' + (holds.length ? holds.length + ' سهم' : '—') + '</span></div>';
    if (!holds.length) html += '<div class="tf-empty" style="padding:18px 12px">لا تملك أسهمًا بعد.</div>';
    else html += '<div class="tf-pos">' + holds.map(h => '<div class="card">' +
      '<div class="top"><b>' + esc(h.ticker) + '</b>' + (h.price ? '<span class="tf-tag market">' + fmt(h.price) + '$</span>' : '') + '</div>' +
      '<div class="q">' + qtyFmt(h.qty) + '</div>' +
      '<div class="v">' + (h.value != null ? fmt(h.value, 2) + ' $' : 'القيمة غير متاحة') + '</div>' +
      '<button data-act="sellAsset" data-ticker="' + esc(h.ticker) + '">بيع</button></div>').join('') + '</div>';
    box.innerHTML = html;
  }
  async function cancelOrder(id) {
    if (!S.account) return;
    try {
      const d = await api('/api/tradfi/operation', { action: 'cancel', id, key: uuid(), revision: S.account.revision });
      S.account = d; updateHero(); renderSeg(); renderOrders(); renderHistory(); renderTradePane(); toast('أُلغي الأمر.');
    } catch (e) { toast(msg(e), true); if (e.code === 'state_conflict') loadAccount(); }
  }

  /* ================= history timeline ================= */
  const EV = {
    buy: { t: 'شراء', cls: 'buy', icon: ICON.up },
    sell: { t: 'بيع', cls: 'sell', icon: ICON.down },
    transfer_in: { t: 'إيداع من المحفظة', cls: 'transfer', icon: ICON.swap },
    transfer_out: { t: 'سحب إلى المحفظة', cls: 'transfer', icon: ICON.swap },
    cancel: { t: 'إلغاء أمر', cls: 'cancel', icon: ICON.x }
  };
  const FILTERS = [{ k: 'all', n: 'الكل' }, { k: 'buy', n: 'شراء' }, { k: 'sell', n: 'بيع' }, { k: 'transfer', n: 'تحويلات' }];
  function dayLabel(ts) {
    const d = new Date(ts), now = new Date();
    const same = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
    const y = new Date(now.getTime() - 864e5);
    const hm = d.toLocaleTimeString('ar', { hour: '2-digit', minute: '2-digit' });
    if (same(d, now)) return 'اليوم · ' + hm;
    if (same(d, y)) return 'أمس · ' + hm;
    return d.toLocaleDateString('ar', { day: 'numeric', month: 'long' }) + ' · ' + hm;
  }
  function dayKey(ts) { const d = new Date(ts); return d.getFullYear() + '-' + d.getMonth() + '-' + d.getDate(); }
  function renderHistory() {
    const box = q('#tfPaneHistory'); if (!box) return;
    const a = S.account;
    if (!a) { box.innerHTML = '<div class="tf-empty">جارٍ تحميل السجل…</div>'; return; }
    const all = (a.history || []).slice().sort((x, y) => (y.at || 0) - (x.at || 0));
    const rows = all.filter(h => S.histFilter === 'all' ? true : S.histFilter === 'transfer' ? String(h.type).startsWith('transfer') : h.type === S.histFilter);
    let bought = 0, sold = 0, fees = 0;
    for (const h of all) {
      if (h.type === 'buy') bought += Number(h.total) || 0;
      if (h.type === 'sell') sold += Number(h.total) || 0;
      fees += Number(h.fee) || 0;
    }
    let html = '<div class="tf-stats3">' +
      '<div><small>إجمالي الشراء</small><b>' + fmt(bought, 2) + '</b></div>' +
      '<div><small>إجمالي البيع</small><b>' + fmt(sold, 2) + '</b></div>' +
      '<div><small>الرسوم</small><b>' + fmt(fees, 2) + '</b></div></div>';
    html += '<div class="tf-filters">' + FILTERS.map(f => '<button class="' + (S.histFilter === f.k ? 'on' : '') + '" data-act="filter" data-f="' + f.k + '">' + f.n + '</button>').join('') + '</div>';
    if (!rows.length) {
      html += '<div class="tf-empty"><div class="big">🧾</div>لا توجد عمليات في هذا التصنيف.</div>';
      box.innerHTML = html; return;
    }
    html += '<div class="tf-tl">';
    let lastDay = '';
    for (const h of rows) {
      const meta = EV[h.type] || { t: h.type, cls: 'cancel', icon: ICON.x };
      const k = dayKey(h.at || Date.now());
      if (k !== lastDay) { lastDay = k; html += '<div class="tf-day"><span>' + dayLabel(h.at || Date.now()).split(' · ')[0] + '</span></div>'; }
      const buy = h.type === 'buy', sell = h.type === 'sell';
      const amount = Number(h.total) || 0;
      let amtHtml = '';
      if (buy) amtHtml = '<span class="amt neg" dir="ltr">-' + fmt(amount, 2) + ' USDT</span>';
      else if (sell) amtHtml = '<span class="amt pos" dir="ltr">+' + fmt(amount, 2) + ' USDT</span>';
      else if (h.type === 'transfer_in') amtHtml = '<span class="amt pos" dir="ltr">+' + fmt(h.amount, 2) + ' USDT</span>';
      else if (h.type === 'transfer_out') amtHtml = '<span class="amt neg" dir="ltr">-' + fmt(h.amount, 2) + ' USDT</span>';
      const chips = [];
      if (h.qty) chips.push('<i>' + qtyFmt(h.qty) + ' سهم</i>');
      if (h.price) chips.push('<i>@ ' + fmt(h.price) + ' $</i>');
      if (h.fee) chips.push('<i>رسوم ' + fmt(h.fee, 2) + '</i>');
      html += '<div class="tf-ev ' + meta.cls + '"><span class="dot">' + meta.icon + '</span><div class="card">' +
        '<div class="l1"><b>' + meta.t + (h.sym ? ' ' + esc(h.sym) : '') + '</b>' + amtHtml + '</div>' +
        (chips.length ? '<div class="l2">' + chips.join('') + '</div>' : '') +
        '<div class="l3"><span>' + dayLabel(h.at || Date.now()) + '</span><span class="st">' + (buy || sell ? 'منفّذ' : h.type === 'cancel' ? 'ملغى' : 'مكتمل') + '</span></div>' +
        '</div></div>';
    }
    html += '</div>';
    box.innerHTML = html;
  }

  /* ================= transfer sheet ================= */
  function openSheet(dir) {
    S.sheetDir = dir;
    q('#tfSheetTitle').textContent = dir === 'to_tradfi' ? 'إيداع من المحفظة إلى التداول' : 'سحب من التداول إلى المحفظة';
    q('#tfSheetDesc').textContent = dir === 'to_tradfi' ? 'يُحوَّل من رصيد USDT في محفظتك إلى رصيد التداول — داخلي فوري بلا رسوم.' : 'يُحوَّل من رصيد التداول إلى رصيد USDT في محفظتك — داخلي فوري بلا رسوم.';
    q('#tfSheetAvail').textContent = fmt(dir === 'to_tradfi' ? (S.account ? S.account.spot : 0) : (S.account ? S.account.availableCash : 0), 2);
    q('#tfSheetAmt').value = '';
    q('#tfMask').classList.add('on'); q('#tfSheet').classList.add('on');
    setTimeout(() => q('#tfSheetAmt').focus(), 150);
  }
  function closeSheet() { q('#tfMask').classList.remove('on'); q('#tfSheet').classList.remove('on'); }
  async function doTransfer() {
    if (!S.account) return;
    const v = Number(q('#tfSheetAmt').value);
    if (!Number.isFinite(v) || v <= 0) return toast('أدخل مبلغاً صحيحاً.', true);
    const b = q('#tfSheet .go'); b.disabled = true; const t = b.textContent; b.textContent = 'جارٍ التحويل…';
    try {
      const d = await api('/api/tradfi/operation', { action: 'transfer', direction: S.sheetDir, amount: v.toFixed(8), key: uuid(), revision: S.account.revision });
      S.account = d; updateHero(); renderSeg(); renderTradePane(); renderHistory(); closeSheet(); toast('تم التحويل.');
    } catch (e) { toast(msg(e), true); if (e.code === 'state_conflict') loadAccount(); }
    finally { b.disabled = false; b.textContent = t; }
  }

  /* ================= events ================= */
  function onClick(e) {
    const n = e.target.closest('[data-act]'); if (!n || !S.root.contains(n)) return;
    const act = n.dataset.act;
    if (act === 'chip') { S.cat = n.dataset.cat; renderChips(); renderList(); }
    else if (act === 'row') { open(n.dataset.ticker); }
    else if (act === 'back') { back(); }
    else if (act === 'iv') { if (S.interval === n.dataset.iv) return; S.interval = n.dataset.iv; S.offset = 0; S.candles = []; S.hasMore = true; renderIvs(); loadCandles(true); }
    else if (act === 'pane') {
      S.pane = n.dataset.pane; renderSeg();
      q('#tfPaneTrade').hidden = S.pane !== 'trade';
      q('#tfPaneOrders').hidden = S.pane !== 'orders';
      q('#tfPaneHistory').hidden = S.pane !== 'history';
      if (S.pane === 'orders') { renderOrders(); loadAccount(); }
      if (S.pane === 'history') { renderHistory(); loadAccount(); }
    }
    else if (act === 'side') { S.side = n.dataset.side; q('#tfAmount').value = ''; renderTradePane(); }
    else if (act === 'type') {
      S.type = n.dataset.type;
      if (S.type === 'limit') { const d = S.quotes[S.asset.ticker]; if (d && d.price) q('#tfLimit').value = fmt(d.price); }
      renderTradePane();
    }
    else if (act === 'pct') {
      const p = Number(n.dataset.p), sell = S.side === 'sell';
      const h = S.account && (S.account.holdings || []).find(x => x.ticker === S.asset.ticker);
      const avail = S.account ? (sell ? Number(h && h.qty || 0) : Number(S.account.availableCash || 0)) : 0;
      q('#tfAmount').value = sell ? (avail * p / 100).toFixed(8) : (avail * p / 100).toFixed(2);
      estimate();
    }
    else if (act === 'submit') { submit(); }
    else if (act === 'cancel') { cancelOrder(n.dataset.id); }
    else if (act === 'filter') { S.histFilter = n.dataset.f; renderHistory(); }
    else if (act === 'sellAsset') { const t = n.dataset.ticker; open(t); S.side = 'sell'; renderTradePane(); }
    else if (act === 'transfer') { openSheet(n.dataset.dir); }
    else if (act === 'sheetClose') { closeSheet(); }
    else if (act === 'sheetGo') { doTransfer(); }
    else if (act === 'refresh') {
      loadAccount(); pollQuotes();
      if (S.asset) { refreshQuoteOne(); loadCandles(true); }
      toast('تم التحديث.');
    }
  }
  function onInput(e) {
    if (e.target.id === 'tfAmount' || e.target.id === 'tfLimit') estimate();
  }

  /* ================= mount / unmount ================= */
  function mount(container) {
    if (!container) return;
    if (S.mounted && S.root && S.root.parentElement === container) {
      const v = document.getElementById('q');
      const term = v ? v.value.trim() : '';
      if (term !== S.q) { S.q = term; if (!S.asset) renderList(); }
      return;
    }
    if (S.mounted) unmount();
    container.innerHTML = '<div class="tf" id="tfRoot">' + shell() + '</div>';
    S.root = container.querySelector('#tfRoot');
    S.mounted = true;
    S.q = (document.getElementById('q') || {}).value ? document.getElementById('q').value.trim() : '';
    S.root.addEventListener('click', onClick);
    S.root.addEventListener('input', onInput);
    S.root.addEventListener('keydown', e => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const row = e.target.closest('[data-act="row"]');
      if (row) { e.preventDefault(); row.click(); }
    });
    renderChips(); renderList();
    const qEl = document.getElementById('q');
    if (qEl) { S.prevPlaceholder = qEl.placeholder; qEl.placeholder = 'ابحث عن سهم أو شركة…'; }
    drawerShell();
    loadCatalog();
    loadAccount();
    clearInterval(S.quoteTimer);
    S.quoteTimer = setInterval(() => { if (!document.hidden && !S.asset) pollQuotes(); }, 12000);
  }
  function drawerShell() {
    cv = q('#tfChart');
    if (cv) { sizeCanvas(); wireChart(); }
  }
  function unmount() {
    if (!S.mounted) return;
    clearInterval(S.quoteTimer); clearInterval(S.detailTimer);
    S.quoteTimer = null; S.detailTimer = null;
    if (S.root) {
      S.root.removeEventListener('click', onClick);
      S.root.removeEventListener('input', onInput);
      S.root.remove();
    }
    const qEl = document.getElementById('q');
    if (qEl && S.prevPlaceholder) qEl.placeholder = S.prevPlaceholder;
    S.root = null; S.mounted = false; S.asset = null; S.candles = []; cv = null; cx = null;
  }

  window.ApexTradFi = {
    mount, unmount, open,
    isMounted: () => S.mounted,
    isDetail: () => !!S.asset,
    state: S,
  };
})();
