/* ============================================================
   Apex — صفحة التمويل التقليدي (أسهم أمريكية + هونغ كونغ)
   · قائمة مُصفّحة ٥٠ صفاً، والأسعار تُطلب للأسماء الظاهرة فقط.
   · الشموع تُجلب عند فتح الرمز: ٥٠٠ شمعة، ثم ٥٠٠ أقدم عند السحب لليسار.
   · المؤشرات والشارات تُحسب في المتصفح من الشموع المحمّلة (صفر طلبات).
   · لا يوجد صندوق محفظة هنا: الأرصدة في صفحة المحفظة.
   ============================================================ */
(function () {
  'use strict';

  var PAGE = 50, BAR_LIMIT = 500, MAX_BARS = 6000, REFRESH_MS = 12000;
  var TOKEN_KEYS = ['apex_token', 'token', 'auth_token', 'apex_user_token'];

  var state = {
    market: 'us', query: '', offset: 0, total: 0, items: [], counts: { all: 0, us: 0, hk: 0 },
    quotes: {}, loadingList: false, done: false, error: null,
    symbol: null, code: '', name: '', interval: '1h', bars: [], more: true, loadingBars: false,
    ind: { ma: true, boll: false, vol: true, rsi: false },
    view: { start: 0, end: 0 }, hover: null, dragging: null, ts: 0,
  };

  var $ = function (id) { return document.getElementById(id); };
  var rowsEl, listStateEl, tableWrapEl, sentinelEl, countsEl, liveEl, detailEl;
  var canvas, ctx, chartBox, chartLoading, chartHint, badgesEl, statsEl;
  var listObserver = null, quoteTimer = null, visible = new Set();
  var deepLink = (function () {
    try { return String(new URLSearchParams(location.search).get('symbol') || '').toUpperCase(); } catch (e) { return ''; }
  })();

  /* ---------------- helpers ---------------- */
  function token() {
    if (window.STOCKS_TOKEN) return window.STOCKS_TOKEN;
    for (var i = 0; i < TOKEN_KEYS.length; i++) {
      try { var v = localStorage.getItem(TOKEN_KEYS[i]); if (v) return v; } catch (e) { }
    }
    return '';
  }

  function request(path) {
    var t = token();
    return fetch(path, {
      headers: t ? { Authorization: 'Bearer ' + t, Accept: 'application/json' } : { Accept: 'application/json' },
      cache: 'no-store',
    }).then(function (res) {
      if (res.status === 401) { location.href = 'login.html?next=' + encodeURIComponent('stocks.html'); throw new Error('unauthorized'); }
      return res.json().catch(function () { return {}; }).then(function (body) {
        if (!res.ok || body.ok === false) throw new Error(body.error || ('http_' + res.status));
        return body;
      });
    });
  }

  function fmtPrice(v) {
    var n = Number(v);
    if (!isFinite(n)) return '—';
    var d = n >= 1000 ? 2 : n >= 1 ? 3 : 5;
    return n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  }
  function fmtPct(v) {
    var n = Number(v);
    if (!isFinite(n)) return '—';
    return (n > 0 ? '+' : '') + n.toFixed(2) + '%';
  }
  function fmtCompact(v) {
    var n = Number(v) || 0;
    if (n >= 1e9) return (n / 1e9).toFixed(2) + 'B';
    if (n >= 1e6) return (n / 1e6).toFixed(2) + 'M';
    if (n >= 1e3) return (n / 1e3).toFixed(1) + 'K';
    return n.toFixed(0);
  }
  function dir(v) { return v > 0 ? 'up' : v < 0 ? 'down' : 'flat'; }
  function setLive(stateName, text) {
    liveEl.dataset.state = stateName;
    liveEl.querySelector('span').textContent = text;
  }

  /* ---------------- list ---------------- */
  function resetList() {
    state.offset = 0; state.items = []; state.done = false; state.error = null; state.quotes = {};
    rowsEl.textContent = '';
    listStateEl.hidden = true;
  }

  function skeleton() {
    var frag = document.createDocumentFragment();
    for (var i = 0; i < 8; i++) {
      var tr = document.createElement('tr');
      for (var c = 0; c < 6; c++) {
        var td = document.createElement('td');
        if (c > 0) td.className = 'hide-sm';
        var s = document.createElement('span');
        s.style.cssText = 'display:inline-block;height:10px;width:' + (60 + Math.random() * 40) + '%;border-radius:4px;background:#1b2431';
        td.appendChild(s); tr.appendChild(td);
      }
      frag.appendChild(tr);
    }
    rowsEl.appendChild(frag);
  }

  function renderRow(item) {
    var tr = document.createElement('tr');
    tr.dataset.symbol = item.symbol;
    tr.tabIndex = 0;
    tr.setAttribute('role', 'button');
    tr.setAttribute('aria-label', item.code + ' — ' + item.name);

    var tdSym = document.createElement('td');
    var box = document.createElement('div');
    box.className = 'sym-cell';
    var code = document.createElement('b'); code.textContent = item.code;
    var name = document.createElement('small'); name.textContent = item.name + (item.hkCode ? ' · HK ' + item.hkCode : '');
    box.append(code, name); tdSym.appendChild(box);

    var tdPrice = document.createElement('td'); tdPrice.className = 'num'; tdPrice.dataset.cell = 'price'; tdPrice.textContent = '—';
    var tdChg = document.createElement('td'); tdChg.className = 'num'; tdChg.dataset.cell = 'change';
    var tdHigh = document.createElement('td'); tdHigh.className = 'num hide-sm'; tdHigh.dataset.cell = 'high'; tdHigh.textContent = '—';
    var tdLow = document.createElement('td'); tdLow.className = 'num hide-sm'; tdLow.dataset.cell = 'low'; tdLow.textContent = '—';
    var tdVol = document.createElement('td'); tdVol.className = 'num hide-sm'; tdVol.dataset.cell = 'volume'; tdVol.textContent = '—';

    tr.append(tdSym, tdPrice, tdChg, tdHigh, tdLow, tdVol);
    tr.addEventListener('click', function () { openSymbol(item); });
    tr.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openSymbol(item); } });
    return tr;
  }

  function paintQuotes(symbols) {
    symbols.forEach(function (symbol) {
      var q = state.quotes[symbol];
      if (!q) return;
      var tr = rowsEl.querySelector('tr[data-symbol="' + symbol + '"]');
      if (!tr) return;
      var cls = dir(q.changePct);
      tr.querySelector('[data-cell="price"]').textContent = fmtPrice(q.price);
      var chg = tr.querySelector('[data-cell="change"]');
      chg.textContent = fmtPct(q.changePct);
      chg.className = 'num ' + cls;
      tr.querySelector('[data-cell="high"]').textContent = fmtPrice(q.high);
      tr.querySelector('[data-cell="low"]').textContent = fmtPrice(q.low);
      tr.querySelector('[data-cell="volume"]').textContent = fmtCompact(q.quoteVolume);
      if (state.symbol === symbol) paintDetailHeader(q);
    });
  }

  function loadPage(reset) {
    if (state.loadingList) return;
    if (reset) resetList();
    if (state.done) return;
    state.loadingList = true;
    setLive('live', 'جارٍ التحديث');
    if (!state.items.length) skeleton();

    var qs = '?market=' + encodeURIComponent(state.market) + '&offset=' + state.offset + '&limit=' + PAGE +
      (state.query ? '&q=' + encodeURIComponent(state.query) : '');

    request('/api/stocks/catalog' + qs).then(function (body) {
      rowsEl.querySelectorAll('tr').forEach(function (tr) { if (!tr.dataset.symbol) tr.remove(); });
      state.total = body.total; state.counts = body.counts || state.counts; state.ts = body.asOf || Date.now();
      var frag = document.createDocumentFragment();
      (body.items || []).forEach(function (item) { state.items.push(item); frag.appendChild(renderRow(item)); });
      rowsEl.appendChild(frag);
      state.offset = state.items.length;
      state.done = !body.items || body.items.length < PAGE;
      var all = state.counts.all || 0, us = state.counts.us || 0, hk = state.counts.hk || 0;
      var narrow = window.matchMedia('(max-width:430px)').matches;
      countsEl.textContent = (state.query ? state.total + ' نتيجة من ' + all : all + ' سهماً') +
        (narrow ? '' : ' · أمريكي ' + us + ' · هونغ كونغ ' + hk);
      countsEl.title = all + ' سهماً · أمريكي ' + us + ' · هونغ كونغ ' + hk;
      listStateEl.hidden = !state.done || !state.total;
      if (!state.total) { listStateEl.hidden = false; listStateEl.textContent = 'لا توجد أسهم مطابقة للبحث.'; }
      else if (state.done) { listStateEl.hidden = false; listStateEl.textContent = 'عرضت كل الأسهم المتاحة (' + state.items.length + ').'; }
      setLive('live', 'مباشر');
      observeRows();
      var symbols = (body.items || []).map(function (i) { return i.symbol; });
      if (symbols.length) fetchQuotes(symbols);
      if (deepLink) openFromLink(body.items || []);
    }).catch(function (e) {
      state.error = e.message;
      setLive('error', 'تعذّر التحديث');
      listStateEl.hidden = false;
      listStateEl.textContent = 'تعذّر تحميل قائمة الأسهم. تحقّق من الاتصال وحاول مجدداً.';
      var retry = document.createElement('button');
      retry.type = 'button'; retry.textContent = 'إعادة المحاولة';
      retry.addEventListener('click', function () { loadPage(false); });
      listStateEl.appendChild(document.createElement('br'));
      listStateEl.appendChild(retry);
    }).finally(function () { state.loadingList = false; });
  }

  // رابطان من صفحة المحفظة: stocks.html?symbol=NVDA يفتح الرمز مباشرة.
  function openFromLink(rows) {
    var want = deepLink;
    deepLink = '';
    var hit = rows.filter(function (x) { return x.code === want || x.symbol === want; })[0];
    if (hit) { openSymbol(hit); return; }
    request('/api/stocks/catalog?market=all&q=' + encodeURIComponent(want)).then(function (body) {
      if (body.items && body.items[0]) openSymbol(body.items[0]);
    }).catch(function () { });
  }

  function fetchQuotes(symbols) {
    if (!symbols.length) return Promise.resolve();
    var chunk = symbols.slice(0, PAGE);
    return request('/api/stocks/quotes?symbols=' + encodeURIComponent(chunk.join(',')))
      .then(function (body) {
        Object.keys(body.quotes || {}).forEach(function (k) { state.quotes[k] = body.quotes[k]; });
        paintQuotes(chunk);
      }).catch(function () { setLive('stale', 'أسعار متأخرة'); });
  }

  function observeRows() {
    if (!('IntersectionObserver' in window)) { visible = new Set(state.items.map(function (i) { return i.symbol; })); return; }
    listObserver = listObserver || new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        var symbol = entry.target.dataset.symbol;
        if (entry.isIntersecting) visible.add(symbol); else visible.delete(symbol);
      });
    }, { root: tableWrapEl, rootMargin: '120px' });
    rowsEl.querySelectorAll('tr[data-symbol]').forEach(function (tr) {
      if (!tr.dataset.observed) { tr.dataset.observed = '1'; listObserver.observe(tr); }
    });
  }

  /* ---------------- detail ---------------- */
  function closeDetail() {
    detailEl.hidden = true;
    state.symbol = null;
    detailEl.parentElement.classList.remove('detail-open');
    detailEl.style.transform = '';
    rowsEl.querySelectorAll('tr.on').forEach(function (tr) { tr.classList.remove('on'); });
  }

  function openSymbol(item) {
    state.symbol = item.symbol; state.code = item.code; state.name = item.name;
    detailEl.hidden = false;
    detailEl.parentElement.classList.add('detail-open');
    if (!(history.state && history.state.stocksDetail)) history.pushState({ stocksDetail: item.symbol }, '');
    $('dCode').textContent = item.code;
    $('dName').textContent = item.name + (item.hkCode ? ' · HK ' + item.hkCode : '');
    $('dPrice').textContent = '—'; $('dChange').textContent = ''; badgesEl.textContent = ''; statsEl.textContent = '';
    rowsEl.querySelectorAll('tr.on').forEach(function (tr) { tr.classList.remove('on'); });
    var active = rowsEl.querySelector('tr[data-symbol="' + item.symbol + '"]');
    if (active) active.classList.add('on');
    if (window.matchMedia('(max-width:1179px)').matches) detailEl.scrollIntoView({ behavior: 'smooth', block: 'end' });
    loadBars(null);
    fetchQuotes([item.symbol]);
  }

  function paintDetailHeader(q) {
    if (!q) return;
    $('dPrice').textContent = fmtPrice(q.price);
    var el = $('dChange');
    el.textContent = fmtPct(q.changePct);
    el.className = dir(q.changePct);
  }

  function loadBars(before) {
    if (state.loadingBars || !state.symbol) return;
    if (before == null && !state.more) return;
    state.loadingBars = true;
    chartLoading.hidden = false;
    var url = '/api/stocks/klines?symbol=' + encodeURIComponent(state.symbol) + '&interval=' + state.interval + '&limit=' + BAR_LIMIT +
      (before != null ? '&endTime=' + before : '');
    request(url).then(function (body) {
      var bars = body.bars || [];
      state.more = !!body.more && bars.length >= BAR_LIMIT;
      if (before == null) {
        state.bars = bars;
        state.view.start = Math.max(0, bars.length - 120);
        state.view.end = bars.length;
      } else if (bars.length) {
        var oldest = state.bars.length ? state.bars[0][0] : Infinity;
        var fresh = bars.filter(function (b) { return b[0] < oldest; });
        state.bars = fresh.concat(state.bars);
        if (state.bars.length > MAX_BARS) state.bars = state.bars.slice(state.bars.length - MAX_BARS);
        state.view.start += fresh.length;
        state.view.end += fresh.length;
      }
      chartHint.textContent = state.more ? 'اسحب يميناً لتحميل 500 شمعة أقدم' : 'وصلت إلى بداية السجل المتاح';
      computeIndicators();
      draw();
      computeBadges();
      computeStats();
    }).catch(function () {
      chartHint.textContent = 'تعذّر تحميل الشموع — أعد المحاولة';
    }).finally(function () { state.loadingBars = false; chartLoading.hidden = true; });
  }

  /* ---------------- indicators ---------------- */
  function sma(values, period) {
    var out = new Array(values.length).fill(null), sum = 0;
    for (var i = 0; i < values.length; i++) {
      sum += values[i];
      if (i >= period) sum -= values[i - period];
      if (i >= period - 1) out[i] = sum / period;
    }
    return out;
  }
  function ema(values, period) {
    var out = new Array(values.length).fill(null), k = 2 / (period + 1), prev = null;
    for (var i = 0; i < values.length; i++) {
      if (i < period - 1) continue;
      prev = prev == null ? values.slice(0, period).reduce(function (a, b) { return a + b; }, 0) / period : values[i] * k + prev * (1 - k);
      out[i] = prev;
    }
    return out;
  }
  function rsi(values, period) {
    var out = new Array(values.length).fill(null), gain = 0, loss = 0;
    for (var i = 1; i < values.length; i++) {
      var diff = values[i] - values[i - 1];
      var up = Math.max(diff, 0), down = Math.max(-diff, 0);
      if (i <= period) { gain += up; loss += down; if (i === period) { gain /= period; loss /= period; out[i] = 100 - 100 / (1 + (loss === 0 ? 100 : gain / loss)); } continue; }
      gain = (gain * (period - 1) + up) / period;
      loss = (loss * (period - 1) + down) / period;
      out[i] = 100 - 100 / (1 + (loss === 0 ? 100 : gain / loss));
    }
    return out;
  }

  var series = {};
  function computeIndicators() {
    var closes = state.bars.map(function (b) { return b[4]; });
    series.ma7 = sma(closes, 7);
    series.ma25 = sma(closes, 25);
    series.ma99 = sma(closes, 99);
    series.ema20 = ema(closes, 20);
    series.rsi = rsi(closes, 14);
    var mid = series.ma25, sd = new Array(closes.length).fill(null);
    for (var i = 24; i < closes.length; i++) {
      var sum = 0;
      for (var j = i - 24; j <= i; j++) { var d = closes[j] - mid[i]; sum += d * d; }
      sd[i] = Math.sqrt(sum / 25);
    }
    series.boll = { mid: mid, up: mid.map(function (m, i) { return m == null ? null : m + 2 * sd[i]; }), low: mid.map(function (m, i) { return m == null ? null : m - 2 * sd[i]; }) };
  }

  /* ---------------- chart ---------------- */
  function sizeCanvas() {
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    var rect = canvas.getBoundingClientRect();
    canvas.width = Math.max(1, Math.round(rect.width * dpr));
    canvas.height = Math.max(1, Math.round(rect.height * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { w: rect.width, h: rect.height };
  }

  function draw() {
    if (!ctx) return;
    var size = sizeCanvas(), w = size.w, h = size.h;
    ctx.clearRect(0, 0, w, h);
    ctx.direction = 'ltr';
    var bars = state.bars;
    if (!bars.length) { return; }

    var padL = 8, padR = 62, padT = 10, padB = state.ind.rsi ? 116 : 74;
    var rsiH = state.ind.rsi ? 54 : 0;
    var volH = state.ind.vol ? 42 : 0;
    var plotW = Math.max(20, w - padL - padR);
    var priceH = h - padT - padB - rsiH - volH;

    var start = Math.max(0, Math.min(state.view.start, Math.max(0, bars.length - 10)));
    var end = Math.max(start + 5, Math.min(state.view.end, bars.length));
    var count = end - start;
    var cw = plotW / count;
    var bodyW = Math.max(1, Math.min(14, cw * 0.66));

    var max = -Infinity, min = Infinity;
    for (var i = start; i < end; i++) { if (bars[i][2] > max) max = bars[i][2]; if (bars[i][3] < min) min = bars[i][3]; }
    if (state.ind.boll) for (var k = start; k < end; k++) {
      var up = series.boll.up[k], lo = series.boll.low[k];
      if (up != null) max = Math.max(max, up); if (lo != null) min = Math.min(min, lo);
    }
    if (!isFinite(max) || !isFinite(min) || max === min) { max = (max || 1) * 1.01; min = (min || 1) * 0.99; }
    var pad = (max - min) * 0.08; max += pad; min -= pad;
    var y = function (v) { return padT + (max - v) / (max - min) * priceH; };
    var x = function (idx) { return padL + (idx - start + 0.5) * cw; };

    // grid + price axis
    ctx.font = '10px Segoe UI, Tahoma, sans-serif';
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    for (var g = 0; g <= 4; g++) {
      var price = min + (max - min) * g / 4, gy = y(price);
      ctx.strokeStyle = 'rgba(34,44,56,.55)'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(padL, gy + .5); ctx.lineTo(w - padR, gy + .5); ctx.stroke();
      ctx.fillStyle = '#6f7c8c'; ctx.fillText(fmtPrice(price), w - padR + 6, gy);
    }

    // candles
    for (var c = start; c < end; c++) {
      var bar = bars[c], up = bar[4] >= bar[1], color = up ? '#0ecb81' : '#f6465d';
      var cx = x(c);
      ctx.strokeStyle = color; ctx.fillStyle = color; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(cx, y(bar[2])); ctx.lineTo(cx, y(bar[3])); ctx.stroke();
      var top = y(Math.max(bar[1], bar[4])), bottom = y(Math.min(bar[1], bar[4]));
      var bh = Math.max(1, bottom - top);
      if (bodyW <= 1.4) { ctx.fillRect(cx - .5, top, 1, bh); }
      else ctx.fillRect(cx - bodyW / 2, top, bodyW, bh);
    }

    function line(values, color, width) {
      ctx.strokeStyle = color; ctx.lineWidth = width || 1.2; ctx.beginPath();
      var started = false;
      for (var i = start; i < end; i++) {
        var v = values[i];
        if (v == null) { started = false; continue; }
        var px = x(i), py = y(v);
        if (!started) { ctx.moveTo(px, py); started = true; } else ctx.lineTo(px, py);
      }
      ctx.stroke();
    }
    if (state.ind.ma) {
      line(series.ma7, '#f0b429'); line(series.ma25, '#4b8bf4'); line(series.ma99, '#a78bfa');
    }
    if (state.ind.boll) {
      line(series.boll.up, 'rgba(75,139,244,.7)'); line(series.boll.mid, 'rgba(160,170,185,.6)'); line(series.boll.low, 'rgba(75,139,244,.7)');
    }

    // volume
    if (state.ind.vol) {
      var volTop = padT + priceH + 10;
      var maxVol = 0;
      for (var vv = start; vv < end; vv++) maxVol = Math.max(maxVol, bars[vv][5]);
      maxVol = maxVol || 1;
      for (var v2 = start; v2 < end; v2++) {
        var b2 = bars[v2], hgt = (b2[5] / maxVol) * volH;
        ctx.fillStyle = b2[4] >= b2[1] ? 'rgba(14,203,129,.45)' : 'rgba(246,70,93,.45)';
        var bx = x(v2);
        ctx.fillRect(bx - Math.max(1, bodyW) / 2, volTop + volH - hgt, Math.max(1, bodyW), hgt);
      }
      ctx.fillStyle = '#6f7c8c'; ctx.textAlign = 'left'; ctx.fillText('VOL', padL + 2, volTop - 2);
    }

    // rsi
    if (state.ind.rsi) {
      var rsiTop = padT + priceH + (state.ind.vol ? volH + 16 : 8);
      var rh = rsiH - 8;
      ctx.strokeStyle = 'rgba(34,44,56,.8)'; ctx.beginPath();
      [30, 50, 70].forEach(function (lvl) {
        var ly = rsiTop + rh - (lvl / 100) * rh;
        ctx.moveTo(padL, ly); ctx.lineTo(w - padR, ly);
      }); ctx.stroke();
      ctx.strokeStyle = '#f0b429'; ctx.lineWidth = 1.2; ctx.beginPath();
      var begun = false;
      for (var r = start; r < end; r++) {
        var rv = series.rsi[r]; if (rv == null) { begun = false; continue; }
        var rx = x(r), ry = rsiTop + rh - (rv / 100) * rh;
        if (!begun) { ctx.moveTo(rx, ry); begun = true; } else ctx.lineTo(rx, ry);
      }
      ctx.stroke();
      ctx.fillStyle = '#6f7c8c'; ctx.textAlign = 'left'; ctx.fillText('RSI 14', padL + 2, rsiTop + 8);
    }

    // last price line
    var last = bars[bars.length - 1][4];
    if (last >= min && last <= max) {
      ctx.strokeStyle = 'rgba(240,180,41,.5)'; ctx.setLineDash([4, 4]);
      ctx.beginPath(); ctx.moveTo(padL, y(last)); ctx.lineTo(w - padR, y(last)); ctx.stroke(); ctx.setLineDash([]);
    }

    // crosshair
    if (state.hover != null && state.hover >= start && state.hover < end) {
      var hx = x(state.hover);
      ctx.strokeStyle = 'rgba(200,211,224,.35)'; ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(hx, padT); ctx.lineTo(hx, h - 6); ctx.stroke(); ctx.setLineDash([]);
    }
  }

  /* ---------------- badges / stats ---------------- */
  function computeBadges() {
    var bars = state.bars; badgesEl.textContent = '';
    if (!bars.length) return;
    var last = bars[bars.length - 1], idx = bars.length - 1;
    var list = [];
    var rv = series.rsi[idx];
    if (rv != null) {
      if (rv >= 70) list.push(['تشبع شرائي · RSI ' + rv.toFixed(0), 'bear']);
      else if (rv <= 30) list.push(['تشبع بيعي · RSI ' + rv.toFixed(0), 'bull']);
    }
    var m99 = series.ma99[idx], m25 = series.ma25[idx];
    if (m99 != null) list.push([last[4] > m99 ? 'فوق متوسط 99' : 'تحت متوسط 99', last[4] > m99 ? 'bull' : 'bear']);
    if (m25 != null && m99 != null) list.push([m25 > m99 ? 'تقاطع صاعد' : 'تقاطع هابط', m25 > m99 ? 'bull' : 'bear']);
    var vols = bars.slice(-21, -1).map(function (b) { return b[5]; });
    if (vols.length) {
      var avg = vols.reduce(function (a, b) { return a + b; }, 0) / vols.length;
      if (avg > 0 && last[5] > avg * 1.6) list.push(['حجم مرتفع ×' + (last[5] / avg).toFixed(1), 'neutral']);
    }
    if (state.quotes[state.symbol]) {
      var q = state.quotes[state.symbol];
      if (q.high && last[4] >= q.high * 0.999) list.push(['عند أعلى 24س', 'bull']);
      else if (q.low && last[4] <= q.low * 1.001) list.push(['عند أدنى 24س', 'bear']);
    }
    list.slice(0, 5).forEach(function (pair) {
      var s = document.createElement('span');
      s.className = 'badge ' + pair[1];
      s.textContent = pair[0];
      badgesEl.appendChild(s);
    });
  }

  function computeStats() {
    var bars = state.bars; statsEl.textContent = '';
    if (!bars.length) return;
    var last = bars[bars.length - 1];
    var rows = [
      ['افتتاح', fmtPrice(last[1])], ['أعلى', fmtPrice(last[2])], ['أدنى', fmtPrice(last[3])], ['إغلاق', fmtPrice(last[4])],
      ['حجم', fmtCompact(last[5])], ['شموع محمّلة', String(bars.length)],
    ];
    rows.forEach(function (pair) {
      var div = document.createElement('div');
      var dt = document.createElement('dt'); dt.textContent = pair[0];
      var dd = document.createElement('dd'); dd.textContent = pair[1];
      div.append(dt, dd); statsEl.appendChild(div);
    });
  }

  /* ---------------- interaction ---------------- */
  function barIndexAt(clientX) {
    var rect = canvas.getBoundingClientRect();
    var padL = 8, padR = 62;
    var plotW = Math.max(20, rect.width - padL - padR);
    var count = Math.max(1, state.view.end - state.view.start);
    var cw = plotW / count;
    var idx = Math.round((clientX - rect.left - padL) / cw - 0.5) + state.view.start;
    return Math.max(0, Math.min(state.bars.length - 1, idx));
  }

  function bindChart() {
    canvas.addEventListener('mousemove', function (e) {
      state.hover = barIndexAt(e.clientX);
      if (state.dragging) {
        var delta = Math.round((state.dragging.x - e.clientX) / Math.max(1, state.dragging.cw));
        var span = state.dragging.end - state.dragging.start;
        var start = Math.max(0, Math.min(state.bars.length - span, state.dragging.start + delta));
        state.view.start = start; state.view.end = start + span;
        if (start <= 3 && state.more) loadBars(state.bars[0][0] - 1);
      }
      draw();
    });
    canvas.addEventListener('mousedown', function (e) {
      var count = Math.max(1, state.view.end - state.view.start);
      state.dragging = { x: e.clientX, start: state.view.start, end: state.view.end, cw: Math.max(1, (canvas.getBoundingClientRect().width - 70) / count) };
      canvas.style.cursor = 'grabbing';
    });
    window.addEventListener('mouseup', function () { state.dragging = null; canvas.style.cursor = 'crosshair'; });
    canvas.addEventListener('mouseleave', function () { state.hover = null; draw(); });
    canvas.addEventListener('wheel', function (e) {
      e.preventDefault();
      var count = state.view.end - state.view.start;
      var next = Math.max(30, Math.min(state.bars.length, Math.round(count * (e.deltaY > 0 ? 1.15 : 0.87))));
      var center = barIndexAt(e.clientX);
      var ratio = (center - state.view.start) / Math.max(1, count);
      var start = Math.max(0, Math.min(state.bars.length - next, Math.round(center - next * ratio)));
      state.view.start = start; state.view.end = start + next;
      if (start <= 3 && state.more) loadBars(state.bars[0][0] - 1);
      draw();
    }, { passive: false });
    canvas.addEventListener('touchstart', function (e) {
      if (e.touches.length !== 1) return;
      var t = e.touches[0];
      state.dragging = { x: t.clientX, start: state.view.start, end: state.view.end, cw: Math.max(1, (canvas.getBoundingClientRect().width - 70) / Math.max(1, state.view.end - state.view.start)) };
    }, { passive: true });
    canvas.addEventListener('touchmove', function (e) {
      if (!state.dragging || e.touches.length !== 1) return;
      var t = e.touches[0];
      var delta = Math.round((state.dragging.x - t.clientX) / state.dragging.cw);
      var span = state.dragging.end - state.dragging.start;
      var start = Math.max(0, Math.min(state.bars.length - span, state.dragging.start + delta));
      state.view.start = start; state.view.end = start + span;
      if (start <= 3 && state.more) loadBars(state.bars[0][0] - 1);
      draw();
      e.preventDefault();
    }, { passive: false });
    canvas.addEventListener('touchend', function () { state.dragging = null; });
    window.addEventListener('resize', function () { if (!detailEl.hidden) draw(); });
    window.addEventListener('orientationchange', function () { setTimeout(function () { if (!detailEl.hidden) draw(); }, 180); });
    if ('ResizeObserver' in window) {
      new ResizeObserver(function () {
        if (detailEl.hidden) return;
        var r = chartBox.getBoundingClientRect();
        if (r.width > 20 && r.height > 40) draw();
      }).observe(chartBox);
    }
  }

  /* ---------------- wiring ---------------- */
  function bind() {
    document.querySelectorAll('.tab[data-market]').forEach(function (tab) {
      tab.addEventListener('click', function () {
        document.querySelectorAll('.tab[data-market]').forEach(function (t) { t.classList.toggle('on', t === tab); t.setAttribute('aria-selected', t === tab ? 'true' : 'false'); });
        state.market = tab.dataset.market;
        resetList(); loadPage(false);
      });
    });

    var searchTimer = null;
    $('q').addEventListener('input', function (e) {
      clearTimeout(searchTimer);
      var value = e.target.value.trim();
      searchTimer = setTimeout(function () { state.query = value; resetList(); loadPage(false); }, 260);
    });

    $('refresh').addEventListener('click', function () {
      state.quotes = {};
      var symbols = Array.from(visible);
      if (symbols.length) fetchQuotes(symbols);
      if (state.symbol) fetchQuotes([state.symbol]);
    });

    $('dClose').addEventListener('click', function () {
      closeDetail();
      if (history.state && history.state.stocksDetail) history.back();
    });

    // زر الرجوع بالجوال يقفل الشارت بدل ما يطلع من الصفحة.
    window.addEventListener('popstate', function () {
      if (!detailEl.hidden) closeDetail();
    });

    // سحب لوحة الشارت للأسفل يقفلها (إحساس تطبيق أصلي).
    var grab = $('sheetGrab'), grabY = null;
    grab.addEventListener('touchstart', function (e) {
      if (e.touches.length !== 1) return;
      grabY = e.touches[0].clientY;
      detailEl.style.transition = 'none';
    }, { passive: true });
    grab.addEventListener('touchmove', function (e) {
      if (grabY == null || e.touches.length !== 1) return;
      var dy = Math.max(0, e.touches[0].clientY - grabY);
      detailEl.style.transform = 'translateY(' + Math.min(dy, 160) + 'px)';
    }, { passive: true });
    grab.addEventListener('touchend', function (e) {
      var dy = grabY == null ? 0 : (e.changedTouches[0].clientY - grabY);
      grabY = null;
      detailEl.style.transition = '';
      detailEl.style.transform = '';
      if (dy > 70) { closeDetail(); if (history.state && history.state.stocksDetail) history.back(); }
    }, { passive: true });

    $('intervals').addEventListener('click', function (e) {
      var btn = e.target.closest('button[data-i]'); if (!btn) return;
      $('intervals').querySelectorAll('button').forEach(function (b) { b.classList.toggle('on', b === btn); });
      state.interval = btn.dataset.i;
      state.bars = []; state.more = true; state.view = { start: 0, end: 0 };
      loadBars(null);
    });

    $('indicators').addEventListener('click', function (e) {
      var btn = e.target.closest('button[data-ind]'); if (!btn) return;
      var key = btn.dataset.ind;
      state.ind[key] = !state.ind[key];
      btn.classList.toggle('on', state.ind[key]);
      draw();
      computeStats();
    });

    if ('IntersectionObserver' in window) {
      var sentinelObserver = new IntersectionObserver(function (entries) {
        if (entries.some(function (e) { return e.isIntersecting; }) && !state.done && !state.loadingList) loadPage(false);
      }, { root: tableWrapEl, rootMargin: '200px' });
      sentinelObserver.observe(sentinelEl);
    }

    document.addEventListener('visibilitychange', function () {
      if (document.hidden) { clearInterval(quoteTimer); quoteTimer = null; }
      else if (!quoteTimer) startQuoteTimer();
    });
  }

  function startQuoteTimer() {
    clearInterval(quoteTimer);
    quoteTimer = setInterval(function () {
      if (document.hidden) return;
      var symbols = Array.from(visible);
      if (state.symbol) symbols.push(state.symbol);
      if (symbols.length) fetchQuotes(Array.from(new Set(symbols)).slice(0, PAGE));
    }, REFRESH_MS);
  }

  function boot() {
    rowsEl = $('rows'); listStateEl = $('listState'); tableWrapEl = $('tableWrap');
    sentinelEl = $('sentinel'); countsEl = $('counts'); liveEl = $('live'); detailEl = $('detail');
    canvas = $('chart'); ctx = canvas.getContext('2d'); chartBox = $('chartBox');
    chartLoading = $('chartLoading'); chartHint = $('chartHint'); badgesEl = $('badges'); statsEl = $('stats');
    canvas.style.cursor = 'crosshair';
    bind(); bindChart();
    loadPage(false);
    startQuoteTimer();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();

  window.STOCKS_PAGE = { state: state, refresh: function () { return fetchQuotes(Array.from(visible)); }, open: openSymbol };
})();
