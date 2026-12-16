(function () {
  'use strict';
  const $ = s => document.querySelector(s);
  const TOKEN = (() => {
    try { const s = JSON.parse(localStorage.getItem('skygo_session') || 'null'); return (s && s.token) || localStorage.getItem('apex_token') || ''; }
    catch (e) { return localStorage.getItem('apex_token') || ''; }
  })();
  if (!TOKEN) { location.replace('login.html?next=tradfi.html'); return; }

  const ERR = {
    unauthorized: 'انتهت الجلسة. سجّل الدخول مجدداً.', session_revoked: 'انتهت الجلسة. سجّل الدخول مجدداً.',
    insufficient_cash: 'رصيد التداول غير كافٍ. حوّل من محفظتك أولاً.', insufficient_units: 'لا تملك كمية كافية من هذا السهم.',
    size_too_small: 'أصغر حجم للطلب 1 USDT.', bad_amount: 'أدخل مبلغاً صحيحاً.', bad_qty: 'أدخل كمية صحيحة.',
    bad_limit: 'أدخل سعراً صحيحاً للطلب المحدّد.', state_conflict: 'تغيّر حسابك. حدّث الصفحة وأعد المحاولة.',
    idempotency_conflict: 'أُرسل هذا الطلب سابقاً بقيمة مختلفة. أعد المحاولة.', market_unavailable: 'تعذّر الحصول على سعر السوق الآن. أعد المحاولة بعد قليل.',
    order_not_found: 'الطلب غير موجود أو نُفّذ بالفعل.', spot_reserved: 'الرصيد المتاح في المحفظة غير كافٍ.',
    too_many_operations: 'محاولات كثيرة. انتظر دقيقة ثم أعد المحاولة.', account_not_found: 'تعذّر العثور على حساب المحفظة.'
  };
  const msg = e => (e && (ERR[e.code] || ERR[e.error] || ERR[e.message])) || 'تعذّر إتمام العملية. تحقق من الاتصال وحاول مجدداً.';

  async function api(path, body) {
    const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), 20000);
    try {
      const r = await fetch(path, {
        method: body ? 'POST' : 'GET', cache: 'no-store', signal: ctl.signal,
        headers: Object.assign({ Accept: 'application/json', Authorization: 'Bearer ' + TOKEN }, body ? { 'Content-Type': 'application/json' } : {}),
        body: body ? JSON.stringify(body) : undefined,
      });
      let d = null; try { d = await r.json(); } catch (_) { throw Object.assign(Error('uncertain'), { uncertain: true }); }
      if (r.status === 401) { location.replace('login.html?next=tradfi.html'); throw Object.assign(Error('unauthorized'), { code: 'unauthorized' }); }
      if (!r.ok || d.ok !== true) throw Object.assign(Error(d.error || 'error'), { code: d.error, uncertain: r.status >= 500 });
      return d;
    } catch (e) {
      if (e.name === 'AbortError' || e instanceof TypeError) e.uncertain = true;
      throw e;
    } finally { clearTimeout(timer); }
  }
  const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : 'k-' + Date.now() + '-' + Math.random().toString(36).slice(2, 12));

  const S = { catalog: [], quotes: {}, cat: 'all', q: '', asset: null, interval: '1h', candles: [], offset: 0, bars: 90, hasMore: true, loading: false, account: null, side: 'buy', type: 'market', pane: 'trade', busy: false, detailOpen: false, timer: null, loadToken: 0 };

  const priceDec = v => { const n = Math.abs(Number(v) || 0); return n >= 1 ? 2 : n >= 0.01 ? 4 : 6; };
  const fmt = (v, d) => {
    const n = Number(v); if (!Number.isFinite(n)) return '—';
    const dd = d === undefined ? priceDec(n) : d;
    return n.toLocaleString('en-US', { minimumFractionDigits: dd, maximumFractionDigits: dd });
  };
  const compact = v => {
    const n = Number(v); if (!Number.isFinite(n) || n <= 0) return '—';
    if (n >= 1e9) return (n / 1e9).toFixed(2) + 'B';
    if (n >= 1e6) return (n / 1e6).toFixed(2) + 'M';
    if (n >= 1e3) return (n / 1e3).toFixed(1) + 'K';
    return n.toFixed(2);
  };
  const ltr = v => '<span dir="ltr" style="display:inline-block">' + v + '</span>';
  const timeLabel = t => new Date(t).toLocaleString('ar', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  let toastTimer = null;
  function toast(text, bad) {
    const el = $('#toast'); el.textContent = text;
    el.style.borderColor = bad ? 'rgba(246,70,93,.5)' : 'rgba(14,203,129,.45)';
    el.classList.add('on'); clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('on'), 3200);
  }

  /* ================= catalog & list ================= */
  const CATS = [{ k: 'all', n: 'الكل' }, { k: 'stock', n: 'أسهم' }, { k: 'etf', n: 'صناديق ETF' }, { k: 'index', n: 'مؤشرات' }];
  function renderChips() {
    $('#chips').replaceChildren(...CATS.map(c => {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'chip' + (S.cat === c.k ? ' on' : ''); b.textContent = c.n;
      b.onclick = () => { S.cat = c.k; renderChips(); renderList(); };
      return b;
    }));
  }
  function skeletons(n) {
    const wrap = document.createDocumentFragment();
    for (let i = 0; i < n; i++) {
      const row = document.createElement('div'); row.className = 'row';
      const m = document.createElement('div'); m.className = 'mono'; m.style.opacity = '.4';
      const mid = document.createElement('div'); mid.className = 'nm'; const a = document.createElement('div'); a.className = 'sk'; a.style.width = '60px'; const b = document.createElement('div'); b.className = 'sk'; b.style.width = '100px'; b.style.marginTop = '6px'; mid.append(a, b);
      const p = document.createElement('div'); p.className = 'px'; const c = document.createElement('div'); c.className = 'sk'; c.style.width = '54px'; c.style.marginLeft = 'auto'; p.append(c);
      row.append(m, mid, p); wrap.append(row);
    }
    return wrap;
  }
  function renderList() {
    const list = $('#assetList');
    if (!S.catalog.length) { list.replaceChildren(skeletons(6)); return; }
    const q = S.q.trim().toUpperCase();
    const rows = S.catalog.filter(a => (S.cat === 'all' || a.category === S.cat) && (!q || a.ticker.includes(q) || String(a.name || '').toUpperCase().includes(q) || String(a.nameAr || '').includes(S.q.trim())));
    $('#countLbl').textContent = rows.length + ' أصل';
    if (!rows.length) {
      const d = document.createElement('div'); d.className = 'empty';
      d.innerHTML = '<div class="big">🔍</div>لا توجد نتائج مطابقة.<br>جرّب رمزاً آخر أو غيّر التصنيف.';
      list.replaceChildren(d); return;
    }
    const frag = document.createDocumentFragment();
    for (const a of rows) {
      const qd = S.quotes[a.ticker];
      const row = document.createElement('div'); row.className = 'row'; row.tabIndex = 0; row.setAttribute('role', 'button');
      const mono = document.createElement('div'); mono.className = 'mono'; mono.textContent = a.ticker.slice(0, 4); mono.style.background = a.color || '#2a2f38';
      const nm = document.createElement('div'); nm.className = 'nm';
      const b = document.createElement('b'); b.textContent = a.ticker; const sp = document.createElement('span'); sp.textContent = a.nameAr || a.name || '';
      nm.append(b, sp);
      const px = document.createElement('div'); px.className = 'px';
      const pb = document.createElement('b'); pb.dir = 'ltr'; const ch = document.createElement('span'); ch.dir = 'ltr';
      if (qd && qd.price) { pb.textContent = fmt(qd.price) + ' $'; const c = Number(qd.changePct) || 0; ch.className = c > 0 ? 'up' : c < 0 ? 'dn' : 'eq'; ch.textContent = (c > 0 ? '+' : '') + c.toFixed(2) + '%'; }
      else { pb.textContent = 'غير متاح'; pb.style.color = '#5f6772'; ch.className = 'eq'; ch.textContent = '—'; }
      px.append(pb, ch);
      row.append(mono, nm, px);
      const open = () => openDetail(a);
      row.onclick = open; row.onkeydown = ev => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); open(); } };
      frag.append(row);
    }
    list.replaceChildren(frag);
  }
  async function loadCatalog() {
    try {
      const d = await api('/api/tradfi/catalog');
      S.catalog = Array.isArray(d.assets) ? d.assets : [];
      $('#countLbl').textContent = S.catalog.length ? S.catalog.length + ' أصل' : '—';
      renderList();
      if (!S.catalog.length) {
        const n = $('#regionNote'); n.textContent = 'لا تتوفر رموز أسهم في منطقتك حالياً على Binance. تُعرض الأسعار فقط عند توفر السوق.'; n.style.display = '';
      }
      if (S.catalog.length) pollQuotes();
    } catch (e) { renderList(); toast('تعذّر تحميل قائمة الأصول.', true); }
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
      for (const d of res) for (const q of (d && d.quotes) || []) S.quotes[q.ticker] = q;
      renderList();
    } catch (e) { /* silent */ } finally { polling = false; }
  }

  /* ================= account ================= */
  function renderAccount() {
    const a = S.account;
    $('#cashAmt').innerHTML = (a ? fmt(a.availableCash, 2) : '—') + ' <small>USDT</small>';
    $('#balState').textContent = a ? '· محفوظ على الخادم' : '·';
  }
  async function loadAccount() {
    try { S.account = await api('/api/tradfi/account'); renderAccount(); renderOrders(); renderHistory(); }
    catch (e) { toast(msg(e), true); }
  }
  function holdingsValue() {
    if (!S.account) return null;
    let v = 0, ok = true;
    for (const h of S.account.holdings || []) { const p = S.quotes[h.ticker]?.price ?? h.price; if (!p) { ok = false; continue; } v += Number(h.qty) * Number(p); }
    return ok ? v : null;
  }

  /* ================= detail ================= */
  function openDetail(asset) {
    S.asset = asset; S.detailOpen = true; S.offset = 0; S.candles = []; S.hasMore = true;
    $('#detail').classList.add('on'); $('#detail').setAttribute('aria-hidden', 'false');
    $('#dBody').scrollTop = 0;
    $('#dTicker').textContent = asset.ticker;
    $('#dName').textContent = (asset.nameAr || asset.name || '') + ' · ' + (asset.currency || 'USD');
    renderQuotesDetail();
    renderIntervals();
    renderTradePane();
    setPane('trade');
    requestAnimationFrame(() => { sizeCanvas(); loadCandles({ reset: true }); });
    loadAccount();
    clearInterval(S.timer);
    S.timer = setInterval(() => { if (!document.hidden && S.detailOpen) { detailQuote(); } }, 4000);
  }
  function closeDetail() {
    S.detailOpen = false; S.asset = null; clearInterval(S.timer); S.timer = null;
    $('#detail').classList.remove('on'); $('#detail').setAttribute('aria-hidden', 'true'); pollQuotes();
    history.replaceState(null, '', 'tradfi.html');
  }
  async function detailQuote() {
    if (!S.asset) return;
    try { const d = await api('/api/tradfi/quotes?tickers=' + S.asset.ticker); for (const q of d.quotes || []) S.quotes[q.ticker] = q; renderQuotesDetail(); }
    catch (e) { }
  }
  function renderQuotesDetail() {
    const a = S.asset; if (!a) return;
    const q = S.quotes[a.ticker];
    if (q && q.price) {
      $('#dPrice').textContent = fmt(q.price) + ' $';
      const c = Number(q.changePct) || 0; const el = $('#dChange');
      el.className = c > 0 ? 'up' : c < 0 ? 'dn' : 'eq';
      el.style.color = c > 0 ? '#0ecb81' : c < 0 ? '#f6465d' : '#848e9c';
      el.style.background = c > 0 ? 'rgba(14,203,129,.12)' : c < 0 ? 'rgba(246,70,93,.12)' : 'rgba(132,142,156,.12)';
      el.textContent = (c > 0 ? '+' : '') + c.toFixed(2) + '%';
      $('#dHigh').textContent = fmt(q.high); $('#dLow').textContent = fmt(q.low); $('#dVol').textContent = compact(q.quoteVolume) + ' $';
    } else {
      $('#dPrice').textContent = 'غير متاح'; $('#dChange').textContent = '—'; $('#dHigh').textContent = '—'; $('#dLow').textContent = '—'; $('#dVol').textContent = '—';
    }
    renderTradePane();
  }
  const INTERVALS = [['5m', '5د'], ['15m', '15د'], ['1h', '1س'], ['4h', '4س'], ['1d', 'يوم']];
  function renderIntervals() {
    $('#ivs').replaceChildren(...INTERVALS.map(([k, n]) => {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'iv' + (S.interval === k ? ' on' : ''); b.textContent = n;
      b.onclick = () => { if (S.interval === k) return; S.interval = k; S.offset = 0; S.candles = []; S.hasMore = true; renderIntervals(); loadCandles({ reset: true }); };
      return b;
    }));
  }

  /* ================= candles ================= */
  async function loadCandles({ reset }) {
    if (!S.asset || S.loading) return;
    S.loading = true; const my = ++S.loadToken;
    if (reset) { $('#chartLoad').classList.remove('on'); drawChart(); }
    else $('#chartLoad').classList.add('on');
    try {
      const end = reset ? '' : '&endTime=' + (S.candles[0] ? S.candles[0].time : '');
      const d = await api('/api/tradfi/candles?asset=' + S.asset.ticker + '&interval=' + S.interval + '&limit=500' + end);
      if (my !== S.loadToken) return;
      const fresh = Array.isArray(d.candles) ? d.candles : [];
      if (reset) { S.candles = fresh; S.offset = 0; }
      else {
        const first = S.candles[0]?.time;
        const older = fresh.filter(c => !first || c.time < first);
        S.candles = older.concat(S.candles);
        S.offset += older.length; // keep the viewport anchored while older bars are prepended
        if (!older.length) S.hasMore = false;
      }
      S.hasMore = !!d.hasMore && S.candles.length < 4500;
      if (!reset && !S.hasMore) $('#chartHint').textContent = 'وصلت إلى بداية تاريخ الشموع المتاحة · 500 شمعة لكل صفحة';
      drawChart();
    } catch (e) {
      if (my === S.loadToken) toast(e.code === 'asset_unavailable' ? 'هذا الرمز غير متاح في منطقتك.' : 'تعذّر تحميل الشموع.', true);
      S.hasMore = false;
    } finally { S.loading = false; $('#chartLoad').classList.remove('on'); }
  }

  /* ================= chart ================= */
  const cv = $('#chart'), ctx = cv.getContext('2d');
  let drag = null, hover = null, raf = 0;
  function sizeCanvas() {
    const r = cv.getBoundingClientRect(); if (!r.width) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    cv.width = Math.round(r.width * dpr); cv.height = Math.round(r.height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  function visible() {
    const n = S.candles.length; if (!n) return null;
    const maxOffset = Math.max(0, n - S.bars);
    S.offset = Math.min(Math.max(0, S.offset), maxOffset);
    const end = n - S.offset, start = Math.max(0, end - S.bars);
    return { start, end, list: S.candles.slice(start, end) };
  }
  function drawChart() {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      const W = cv.clientWidth, H = cv.clientHeight; if (!W) return;
      ctx.clearRect(0, 0, W, H);
      const v = visible();
      const padR = 56, padT = 10, padB = 18, volH = 40, gap = 6;
      const plotW = W - padR - 6, priceH = H - padT - padB - volH - gap;
      if (!v || !v.list.length) {
        ctx.fillStyle = '#5f6772'; ctx.font = '12px Tahoma'; ctx.textAlign = 'center';
        ctx.fillText(S.loading ? 'جارٍ تحميل الشموع…' : 'لا توجد بيانات شموع لهذا الرمز', W / 2, H / 2);
        return;
      }
      let hi = -Infinity, lo = Infinity, vmax = 0;
      for (const c of v.list) { hi = Math.max(hi, c.high); lo = Math.min(lo, c.low); vmax = Math.max(vmax, c.volume || 0); }
      const padP = (hi - lo) * 0.08 || hi * 0.01 || 1; hi += padP; lo -= padP; vmax = vmax || 1;
      const y = p => padT + (hi - p) / (hi - lo) * priceH;
      ctx.strokeStyle = '#161d26'; ctx.lineWidth = 1; ctx.font = '9.5px Tahoma'; ctx.textAlign = 'right';
      for (let i = 0; i <= 4; i++) {
        const p = lo + (hi - lo) * i / 4, yy = Math.round(y(p)) + .5;
        ctx.beginPath(); ctx.moveTo(0, yy); ctx.lineTo(plotW, yy); ctx.stroke();
        ctx.fillStyle = '#5f6772'; ctx.fillText(fmt(p), W - 4, yy + 3);
      }
      const cw = plotW / v.list.length, bw = Math.max(1, Math.min(14, cw * 0.62));
      const up = '#0ecb81', dn = '#f6465d';
      v.list.forEach((c, i) => {
        const x = i * cw + cw / 2, bull = c.close >= c.open;
        ctx.strokeStyle = bull ? up : dn; ctx.fillStyle = bull ? up : dn; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(Math.round(x) + .5, y(c.high)); ctx.lineTo(Math.round(x) + .5, y(c.low)); ctx.stroke();
        const y1 = y(Math.max(c.open, c.close)), y2 = y(Math.min(c.open, c.close));
        ctx.fillRect(x - bw / 2, y1, bw, Math.max(1, y2 - y1));
        const vh = Math.max(1, (c.volume || 0) / vmax * volH);
        ctx.globalAlpha = .35; ctx.fillRect(x - bw / 2, H - padB - vh, bw, vh); ctx.globalAlpha = 1;
      });
      // last price line
      const last = v.list[v.list.length - 1]; const ly = y(last.close);
      ctx.strokeStyle = 'rgba(240,185,11,.5)'; ctx.setLineDash([4, 4]); ctx.beginPath(); ctx.moveTo(0, ly); ctx.lineTo(plotW, ly); ctx.stroke(); ctx.setLineDash([]);
      ctx.fillStyle = '#f0b90b'; ctx.fillRect(W - padR + 2, ly - 8, padR - 6, 16);
      ctx.fillStyle = '#05070a'; ctx.textAlign = 'center'; ctx.font = 'bold 9.5px Tahoma'; ctx.fillText(fmt(last.close), W - padR / 2 - 2, ly + 3.5);
      // time labels
      ctx.fillStyle = '#5f6772'; ctx.font = '9px Tahoma';
      const marks = [0, Math.floor(v.list.length / 3), Math.floor(2 * v.list.length / 3), v.list.length - 1];
      for (const i of marks) {
        if (!v.list[i]) continue;
        const t = new Date(v.list[i].time);
        const two = n => String(n).padStart(2, '0');
        const lbl = two(t.getMonth() + 1) + '/' + two(t.getDate()) + ' ' + two(t.getHours()) + ':' + two(t.getMinutes());
        ctx.textAlign = i === 0 ? 'left' : i === v.list.length - 1 ? 'right' : 'center';
        ctx.fillText(lbl, Math.max(2, Math.min(plotW - 2, i * cw + cw / 2)), H - 5);
      }
      // crosshair
      if (hover && hover.i >= 0 && v.list[hover.i]) {
        const c = v.list[hover.i], x = hover.i * cw + cw / 2;
        ctx.strokeStyle = 'rgba(234,236,239,.35)'; ctx.setLineDash([3, 3]);
        ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H - padB); ctx.stroke();
        if (hover.y > 0 && hover.y < priceH + padT) { ctx.beginPath(); ctx.moveTo(0, hover.y); ctx.lineTo(plotW, hover.y); ctx.stroke(); }
        ctx.setLineDash([]);
      }
    });
  }
  function idxAt(clientX) {
    const v = visible(); if (!v) return -1;
    const W = cv.clientWidth, plotW = W - 56 - 6, cw = plotW / v.list.length;
    const i = Math.floor(clientX / cw); return Math.max(0, Math.min(v.list.length - 1, i));
  }
  cv.addEventListener('pointerdown', e => { if (!S.candles.length) return; cv.setPointerCapture(e.pointerId); drag = { x: e.clientX, startOffset: S.offset, moved: 0 }; });
  cv.addEventListener('pointermove', e => {
    const v = visible(); if (!v) return;
    if (drag) {
      const dx = e.clientX - drag.x; drag.moved = Math.max(drag.moved, Math.abs(dx));
      const plotW = cv.clientWidth - 62, cw = Math.max(1, plotW / v.list.length);
      S.offset = Math.round(drag.startOffset + dx / cw);
      drawChart();
      const start = S.candles.length - S.offset - S.bars;
      if (start < 40 && S.hasMore && !S.loading) loadCandles({ reset: false });
    }
    const i = idxAt(e.clientX); const c = v.list[i]; if (!c) return;
    hover = { i, y: e.clientY - cv.getBoundingClientRect().top };
    const tip = $('#ctip');
    tip.textContent = timeLabel(c.time) + ' · O ' + fmt(c.open) + ' H ' + fmt(c.high) + ' L ' + fmt(c.low) + ' C ' + fmt(c.close);
    tip.classList.add('on'); drawChart();
  });
  const endDrag = () => { drag = null; };
  cv.addEventListener('pointerup', endDrag); cv.addEventListener('pointercancel', endDrag); cv.addEventListener('pointerleave', () => { hover = null; $('#ctip').classList.remove('on'); endDrag(); drawChart(); });
  cv.addEventListener('wheel', e => {
    e.preventDefault();
    const dir = e.deltaY > 0 ? 1.15 : 0.87;
    S.bars = Math.max(25, Math.min(220, Math.round(S.bars * dir)));
    drawChart();
  }, { passive: false });
  window.addEventListener('resize', () => { sizeCanvas(); drawChart(); });

  /* ================= trade pane ================= */
  function setPane(p) {
    S.pane = p;
    document.querySelectorAll('.tab').forEach(t => t.classList.toggle('on', t.dataset.pane === p));
    $('#paneTrade').style.display = p === 'trade' ? '' : 'none';
    $('#paneOrders').style.display = p === 'orders' ? '' : 'none';
    $('#paneHistory').style.display = p === 'history' ? '' : 'none';
    if (p === 'orders') { renderOrders(); loadAccount(); }
    if (p === 'history') renderHistory();
  }
  function renderTradePane() {
    const a = S.asset; if (!a) return;
    const sell = S.side === 'sell';
    $('#sideBuy').classList.toggle('on', !sell); $('#sideSell').classList.toggle('on', sell);
    $('#typeMarket').classList.toggle('on', S.type === 'market'); $('#typeLimit').classList.toggle('on', S.type === 'limit');
    $('#lblAmount').textContent = sell ? 'الكمية — ' + a.ticker : 'المبلغ — USDT';
    $('#unitAmount').textContent = sell ? a.ticker : 'USDT';
    $('#inputAmount').placeholder = sell ? '0.00000000' : '0.00';
    $('#fldLimit').style.display = S.type === 'limit' ? '' : 'none';
    $('#submitBtn').className = 'submit ' + (sell ? 'sell' : 'buy');
    $('#submitBtn').textContent = (sell ? 'بيع ' : 'شراء ') + a.ticker + (S.type === 'limit' ? ' · أمر محدّد' : ' · سوق');
    const avail = S.account ? (sell ? Number(S.account.holdings.find(h => h.ticker === a.ticker)?.qty || 0) : Number(S.account.availableCash || 0)) : 0;
    $('#estAvail').textContent = (sell ? fmt(avail, 8) + ' ' + a.ticker : fmt(avail, 2) + ' USDT');
    $('#pcts').replaceChildren(...[25, 50, 75, 100].map(p => {
      const b = document.createElement('button'); b.type = 'button'; b.textContent = p + '%';
      b.onclick = () => {
        const val = sell ? (avail * p / 100) : (avail * p / 100);
        $('#inputAmount').value = sell ? val.toFixed(8) : val.toFixed(2);
        estimate();
      };
      return b;
    }));
    estimate();
  }
  function estimate() {
    const a = S.asset; if (!a) return;
    const q = S.quotes[a.ticker]; const price = q && q.price ? Number(q.price) : 0;
    const raw = parseFloat(String($('#inputAmount').value || '').replace(/,/g, ''));
    const fee = 0.001;
    let out = '0.00', note = '';
    if (!price) note = 'السعر غير متاح';
    else if (Number.isFinite(raw) && raw > 0) {
      if (S.side === 'buy') {
        const qty = (raw * (1 - fee)) / price;
        out = fmt(qty, 8) + ' ' + a.ticker;
        $('#estFee').textContent = fmt(raw * fee, 2) + ' USDT';
      } else {
        const gross = raw * price, f = gross * fee;
        out = fmt(gross - f, 2) + ' USDT';
        $('#estFee').textContent = fmt(f, 2) + ' USDT';
      }
    } else { $('#estFee').textContent = '0.00 USDT'; }
    $('#estTotal').textContent = out; $('#estNote').textContent = note;
    const limitOk = S.type !== 'limit' || (Number.isFinite(parseFloat($('#inputLimit').value)) && parseFloat($('#inputLimit').value) > 0);
    const ok = !!price && Number.isFinite(raw) && raw > 0 && limitOk && !S.busy;
    $('#submitBtn').disabled = !ok;
  }
  $('#inputAmount').addEventListener('input', estimate);
  $('#inputLimit').addEventListener('input', estimate);
  $('#sideBuy').onclick = () => { S.side = 'buy'; $('#inputAmount').value = ''; renderTradePane(); };
  $('#sideSell').onclick = () => { S.side = 'sell'; $('#inputAmount').value = ''; renderTradePane(); };
  $('#typeMarket').onclick = () => { S.type = 'market'; renderTradePane(); };
  $('#typeLimit').onclick = () => { S.type = 'limit'; const q = S.quotes[S.asset?.ticker]; if (q?.price) $('#inputLimit').value = fmt(q.price); renderTradePane(); };

  async function submitOrder() {
    if (S.busy || !S.asset || !S.account) return;
    S.busy = true; $('#submitBtn').disabled = true; const old = $('#submitBtn').textContent; $('#submitBtn').textContent = 'جارٍ الإرسال…';
    try {
      const body = { action: 'order', key: uuid(), revision: S.account.revision, sym: S.asset.ticker, side: S.side, type: S.type };
      if (S.side === 'buy') body.amount = Number($('#inputAmount').value).toFixed(8);
      else body.qty = Number($('#inputAmount').value).toFixed(8);
      if (S.type === 'limit') body.limit = Number($('#inputLimit').value).toFixed(8);
      const d = await api('/api/tradfi/operation', body);
      S.account = d; renderAccount(); renderOrders(); renderHistory(); renderTradePane();
      $('#inputAmount').value = '';
      toast(d.replayed ? 'الطلب مسجّل مسبقاً — الحالة محدّثة.' : (S.type === 'market' ? 'تم تنفيذ الطلب بنجاح.' : 'تم تسجيل الأمر المحدّد.'));
    } catch (e) {
      toast(msg(e), true);
      if (e.code === 'state_conflict' || e.uncertain) loadAccount();
    } finally { S.busy = false; $('#submitBtn').textContent = old; renderTradePane(); }
  }
  $('#submitBtn').onclick = () => submitOrder();
  document.querySelectorAll('.tab').forEach(t => t.onclick = () => setPane(t.dataset.pane));

  function renderOrders() {
    const a = S.account; const box = $('#ordersBox'); const pos = $('#posBox');
    if (!a) { box.replaceChildren(); pos.replaceChildren(); return; }
    const orders = a.orders || [];
    $('#ordCount').textContent = (a.orders || []).length ? '(' + a.orders.length + ')' : '';
    const frag = document.createDocumentFragment();
    if (!orders.length) {
      const p = document.createElement('div'); p.className = 'empty'; p.style.padding = '22px 10px'; p.innerHTML = 'لا توجد أوامر مفتوحة.<br><span style="font-size:11px">الأوامر المحدّدة تُنفَّذ تلقائياً عند وصول السعر.</span>'; frag.append(p);
    }
    for (const o of orders) {
      const d = document.createElement('div'); d.className = 'ord';
      const s = document.createElement('span'); s.className = 's ' + o.side; s.textContent = o.side === 'buy' ? 'شراء' : 'بيع';
      const i = document.createElement('div'); i.className = 'i';
      i.innerHTML = '<b>' + o.sym + '</b> · ' + (o.side === 'buy' ? ltr(fmt(o.amount, 2) + ' USDT') : ltr(fmt(o.qty, 8)) + ' سهم') + '<br>سعر ' + ltr(fmt(o.limit) + ' $');
      const b = document.createElement('button'); b.type = 'button'; b.textContent = 'إلغاء';
      b.onclick = () => cancelOrder(o.id);
      d.append(s, i, b); frag.append(d);
    }
    box.replaceChildren(frag);
    // position summary
    const h = (a.holdings || []).find(x => !S.asset || x.ticker === S.asset.ticker);
    const title = document.createElement('div'); title.className = 'h';
    title.innerHTML = '<span>مركزك' + (S.asset ? ' في ' + S.asset.ticker : '') + '</span><span>القيمة السوقية</span>';
    const row = document.createElement('div'); row.className = 'b';
    row.innerHTML = '<b>' + (h ? fmt(h.qty, 8) + ' ' + h.ticker : '—') + '</b><b>' + (h && h.value != null ? fmt(h.value, 2) + ' $' : '—') + '</b>';
    pos.replaceChildren(title, row);
  }
  async function cancelOrder(id) {
    if (!S.account) return;
    try {
      const d = await api('/api/tradfi/operation', { action: 'cancel', id, key: uuid(), revision: S.account.revision });
      S.account = d; renderAccount(); renderOrders(); renderHistory(); toast('أُلغي الأمر.');
    } catch (e) { toast(msg(e), true); if (e.code === 'state_conflict') loadAccount(); }
  }
  function renderHistory() {
    const box = $('#histBox'); const a = S.account; if (!a) return;
    const list = (a.history || []).slice(0, 40);
    const frag = document.createDocumentFragment();
    if (!list.length) {
      const p = document.createElement('div'); p.className = 'empty'; p.style.padding = '26px 10px'; p.innerHTML = 'لا توجد عمليات بعد.<br><span style="font-size:11px">ستظهر هنا عمليات الشراء والبيع والتحويلات.</span>'; frag.append(p);
    }
    const names = { buy: 'شراء', sell: 'بيع', transfer_in: 'إيداع من المحفظة', transfer_out: 'سحب إلى المحفظة', cancel: 'إلغاء أمر' };
    const colors = { buy: '#0ecb81', sell: '#f6465d', transfer_in: '#f0b90b', transfer_out: '#848e9c', cancel: '#848e9c' };
    for (const h of list) {
      const d = document.createElement('div'); d.className = 'ord';
      const s = document.createElement('span'); s.className = 's'; s.style.color = colors[h.type] || '#eaecef'; s.style.background = 'rgba(255,255,255,.05)'; s.textContent = names[h.type] || h.type;
      const i = document.createElement('div'); i.className = 'i';
      const parts = [];
      if (h.sym) parts.push('<b>' + h.sym + '</b>');
      if (h.qty) parts.push(ltr(fmt(h.qty, 8)) + ' سهم');
      if (h.price) parts.push('@ ' + ltr(fmt(h.price) + ' $'));
      if (h.amount) parts.push(ltr(fmt(h.amount, 2)) + ' USDT');
      i.innerHTML = parts.join(' · ') + '<br>' + timeLabel(h.at);
      d.append(s, i); frag.append(d);
    }
    const sum = document.createElement('div'); sum.className = 'hold';
    sum.innerHTML = '<div class="h"><span>رصيد التداول</span><span>قيمة الأسهم</span></div><div class="b"><b>' + fmt(a.cash, 2) + ' USDT</b><b>' + (a.holdingsValue != null ? fmt(a.holdingsValue, 2) + ' $' : '—') + '</b></div>';
    box.replaceChildren(...[sum, ...frag.childNodes]);
  }

  /* ================= transfer sheet ================= */
  let sheetDir = 'to_tradfi';
  function openSheet(dir) {
    sheetDir = dir;
    $('#sheetTitle').textContent = dir === 'to_tradfi' ? 'إيداع من المحفظة إلى التداول' : 'سحب من التداول إلى المحفظة';
    $('#sheetDesc').textContent = dir === 'to_tradfi' ? 'يُحوَّل من رصيد USDT في محفظتك إلى رصيد التداول. التحويل داخلي فوري وبلا رسوم.' : 'يُحوَّل من رصيد التداول إلى رصيد USDT في محفظتك. التحويل داخلي فوري وبلا رسوم.';
    $('#sheetAvail').textContent = dir === 'to_tradfi' ? fmt(S.account ? S.account.spot : 0, 2) : fmt(S.account ? S.account.availableCash : 0, 2);
    $('#sheetAmount').value = '';
    $('#mask').classList.add('on'); $('#sheet').classList.add('on');
    setTimeout(() => $('#sheetAmount').focus(), 160);
  }
  const closeSheet = () => { $('#mask').classList.remove('on'); $('#sheet').classList.remove('on'); };
  $('#transferBtn').onclick = () => openSheet('to_tradfi');
  $('#depBtn').onclick = () => openSheet('to_tradfi');
  $('#wdBtn').onclick = () => openSheet('to_spot');
  $('#sheetClose').onclick = closeSheet; $('#mask').onclick = closeSheet;
  $('#sheetGo').onclick = async () => {
    if (!S.account) return;
    const v = Number($('#sheetAmount').value);
    if (!Number.isFinite(v) || v <= 0) return toast('أدخل مبلغاً صحيحاً.', true);
    const btn = $('#sheetGo'); btn.disabled = true; btn.textContent = 'جارٍ التحويل…';
    try {
      const d = await api('/api/tradfi/operation', { action: 'transfer', direction: sheetDir, amount: v.toFixed(8), key: uuid(), revision: S.account.revision });
      S.account = d; renderAccount(); renderTradePane(); renderHistory(); closeSheet(); toast('تم التحويل بنجاح.');
    } catch (e) { toast(msg(e), true); if (e.code === 'state_conflict') loadAccount(); }
    finally { btn.disabled = false; btn.textContent = 'تأكيد التحويل'; }
  };

  /* ================= wiring ================= */
  $('#backBtn').onclick = () => { if (S.detailOpen) closeDetail(); else history.length > 1 ? history.back() : location.assign('markets.html'); };
  $('#dBack').onclick = closeDetail;
  $('#refreshBtn').onclick = () => { pollQuotes(); if (S.detailOpen) { detailQuote(); loadCandles({ reset: true }); } loadAccount(); toast('تم التحديث.'); };
  $('#searchInput').addEventListener('input', e => { S.q = e.target.value; renderList(); });
  $('#dStar').onclick = () => toast('أُضيف إلى المفضلة (محلياً).');
  document.addEventListener('keydown', e => { if (e.key === 'Escape') { if ($('#sheet').classList.contains('on')) closeSheet(); else if (S.detailOpen) closeDetail(); } });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { pollQuotes(); if (S.detailOpen) detailQuote(); } });
  setInterval(() => { if (!document.hidden && !S.detailOpen) pollQuotes(); }, 12000);

  renderChips(); renderList(); loadCatalog(); loadAccount();
})();
