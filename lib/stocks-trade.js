/* ============================================================================
   Apex — تداول الأسهم (التمويل التقليدي) داخل محفظة المنصة نفسها
   ----------------------------------------------------------------------------
   · لا محفظة منفصلة ولا رصيد تداول معزول: كل شيء يُنفَّذ على نفس أرصدة المستخدم
     عبر store.applyDeltas (الرصيد USDT هو النقد، ورمز السهم مثل AAPL هو الحيازة).
   · لا يُخصم أي مبلغ عند تعليق أمر: يُحجز (locked) ويُشتق من الأوامر المفتوحة.
   · أمر السوق يُنفَّذ على سعر السيرفر (Binance data-api) بعمولة ثابتة، والسعر
     لا يأتي من المتصفح أبداً.
   · الأوامر المحدّدة تُنفَّذ تلقائياً عندما يلامس السعر شرطها (حلقة كل 8 ثوانٍ).
   · أسعار الأسهم تُحقن في ذاكرة أسعار المنصة (markets.map) كي تُقيَّم الحيازات
     داخل إجمالي المحفظة في باقي الصفحات (valueUsd).
   ============================================================================ */
'use strict';

const QUOTE_HOSTS = ['https://data-api.binance.vision', 'https://api.binance.com'];
const SYMBOL_RE = /^[A-Z0-9]{3,20}$/;
const CCY_RE = /^[A-Z0-9]{1,12}$/;
const MAX_OPEN_PER_USER = 100;
const MAX_NOTIONAL = 5e7;
const MIN_NOTIONAL = 1;
const FILL_TICK_MS = 8000;
const VALUATION_TICK_MS = 20000;

function r8(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return 0;
  return Math.round(v * 1e8) / 1e8;
}
function uidOf(req) {
  return String((req && req.user && req.user.id) || '');
}
function oid() {
  return 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

function publicOrder(o) {
  return {
    id: o.id, symbol: o.symbol, code: o.code, market: o.market || 'us',
    side: o.side, type: o.type, price: o.price, qty: o.qty,
    notional: o.notional || 0, fee: o.fee || 0,
    status: o.status, createdAt: o.createdAt, filledAt: o.filledAt || 0,
    avgPrice: o.avgPrice || 0, reserve: o.reserve || null,
  };
}

function publicTrade(t) {
  return {
    id: t.id, orderId: t.orderId || '', symbol: t.symbol, code: t.code, market: t.market || 'us',
    side: t.side, price: t.price, qty: t.qty, fee: t.fee, value: t.value, at: t.at,
  };
}

export function installStocksTrade({
  app,
  requireUser,
  store,
  markets = null,
  fetchImpl = globalThis.fetch,
  feeRate = 0.001,
  priceTtlMs = 6000,
  onChange = null,
  log = console,
} = {}) {
  if (!app || typeof app.get !== 'function' || typeof app.post !== 'function') throw new Error('app_required');
  if (typeof requireUser !== 'function') throw new Error('requireUser_required');
  if (!store || typeof store.applyDeltas !== 'function' || typeof store.findUserById !== 'function') throw new Error('store_required');
  if (typeof fetchImpl !== 'function') throw new Error('fetch_required');

  const priceCache = new Map();   // symbol -> { at, row }
  const inflight = new Map();
  const chains = new Map();       // userId -> promise (serialises writes)

  function notify() { try { if (typeof onChange === 'function') onChange(); } catch (e) {} }

  /* ---------------- storage ---------------- */
  function state() {
    const db = store.db || (store.db = {});
    if (!db.stocksTrade || typeof db.stocksTrade !== 'object') {
      db.stocksTrade = { orders: [], trades: [], keys: {}, codes: {}, meta: {}, rev: 1 };
    }
    const s = db.stocksTrade;
    s.orders ||= [];
    s.trades ||= [];
    s.keys ||= {};
    s.codes ||= {};
    s.meta ||= {};
    if (!s.rev) s.rev = 1;
    return s;
  }
  function save() {
    try { if (typeof store._save === 'function') store._save(); } catch (e) { /* disk issues must not break a fill */ }
  }
  function metaFor(uid) {
    const s = state();
    if (!s.meta[uid] || typeof s.meta[uid] !== 'object') s.meta[uid] = {};
    return s.meta[uid];
  }
  function registerCode(code, market, name) {
    const s = state();
    const key = code;
    s.codes[key] = { code, market: market || (s.codes[key] && s.codes[key].market) || 'us', name: name || (s.codes[key] && s.codes[key].name) || '' };
    return s.codes[key];
  }

  /* ---------------- serialise writes per user ---------------- */
  function withUser(uid, fn) {
    const prev = chains.get(uid) || Promise.resolve();
    const next = prev.then(fn, fn);
    chains.set(uid, next.catch(() => {}));
    return next;
  }

  /* ---------------- prices ---------------- */
  async function fetchQuote(symbol) {
    const hit = priceCache.get(symbol);
    if (hit && Date.now() - hit.at < priceTtlMs) return hit.row;
    if (inflight.has(symbol)) return inflight.get(symbol);
    const work = (async () => {
      let lastError = null;
      for (const host of QUOTE_HOSTS) {
        const guard = new AbortController();
        const timer = setTimeout(() => guard.abort(), 7000);
        try {
          const res = await fetchImpl(host + '/api/v3/ticker/24hr?symbol=' + encodeURIComponent(symbol), {
            signal: guard.signal,
            headers: { accept: 'application/json', 'user-agent': 'ApexStocks/1.0' },
          });
          if (!res.ok) throw new Error('upstream_' + res.status);
          const j = await res.json();
          const px = Number(j && j.lastPrice);
          if (!(px > 0)) throw new Error('no_price');
          const row = {
            symbol,
            price: px,
            changePct: Number(j.priceChangePercent) || 0,
            high: Number(j.highPrice) || px,
            low: Number(j.lowPrice) || px,
            volume: Number(j.volume) || 0,
            quoteVolume: Number(j.quoteVolume) || 0,
            at: Date.now(),
          };
          priceCache.set(symbol, { at: Date.now(), row });
          return row;
        } catch (e) {
          lastError = e;
        } finally {
          clearTimeout(timer);
        }
      }
      throw lastError || new Error('price_unavailable');
    })().finally(() => inflight.delete(symbol));
    inflight.set(symbol, work);
    return work;
  }
  async function priceFor(symbol) {
    try { return await fetchQuote(symbol); } catch (e) { return null; }
  }

  /* نشر السعر في ذاكرة أسعار المنصة حتى تُقيَّم الحيازات في إجمالي المحفظة */
  function publish(symbol, px, changePct) {
    if (!(px > 0)) return;
    const now = Date.now();
    try {
      if (markets && markets.map && typeof markets.map.set === 'function') {
        const prev = markets.map.get(symbol) || {};
        const chg = Number.isFinite(Number(changePct)) ? String(Number(changePct)) : (prev.P != null ? String(prev.P) : '0');
        markets.map.set(symbol, { ...prev, s: symbol, c: String(px), lastPrice: String(px), price: String(px), P: chg, priceChangePercent: chg });
        if (markets.freshAt && typeof markets.freshAt.set === 'function') markets.freshAt.set(symbol, now);
        if (markets.metadataAt && typeof markets.metadataAt.set === 'function') markets.metadataAt.set(symbol, now);
      }
    } catch (e) { /* valuation best-effort */ }
  }

  /* ---------------- balances & locks ---------------- */
  function userBalances(uid) {
    const u = store.findUserById(uid);
    return (u && u.balances) || {};
  }
  function balanceOf(uid, ccy) {
    return Number(userBalances(uid)[ccy]) || 0;
  }
  function lockedOf(uid) {
    const out = {};
    for (const o of state().orders) {
      if (o.status !== 'open' || o.userId !== uid) continue;
      const c = o.reserve && o.reserve.ccy;
      if (!c) continue;
      out[c] = r8((out[c] || 0) + (Number(o.reserve.amount) || 0));
    }
    return out;
  }
  function availableOf(uid, ccy) {
    const lk = lockedOf(uid);
    return r8(balanceOf(uid, ccy) - (lk[ccy] || 0));
  }

  /* ---------------- fills ---------------- */
  function recordFill(uid, { code, market, symbol, side, qty, px, orderId }) {
    const gross = r8(px * qty);
    const fee = r8(gross * feeRate);
    const before = balanceOf(uid, code);
    const deltas = side === 'buy'
      ? { USDT: -r8(gross + fee), [code]: qty }
      : { [code]: -qty, USDT: r8(gross - fee) };
    const after = store.applyDeltas(uid, deltas);
    if (!after) return null;                       // رفض الخصم: رصيد غير كافٍ
    const meta = metaFor(uid);
    const cur = meta[code] || { avg: 0, realized: 0 };
    if (side === 'buy') {
      const nq = before + qty;
      meta[code] = { avg: nq > 0 ? r8((Number(cur.avg || 0) * before + gross) / nq) : 0, realized: r8(cur.realized || 0) };
    } else {
      meta[code] = { avg: r8(cur.avg || 0), realized: r8((cur.realized || 0) + (gross - fee - (Number(cur.avg || 0) * qty))) };
    }
    const trade = { id: oid(), orderId: orderId || '', userId: uid, symbol, code, market, side, qty: r8(qty), price: r8(px), fee, value: gross, at: Date.now() };
    const s = state();
    s.trades.unshift(trade);
    if (s.trades.length > 4000) s.trades.length = 4000;
    s.rev++;
    save();
    notify();
    return trade;
  }

  /* ---------------- account snapshot ---------------- */
  async function accountSnapshot(uid) {
    const s = state();
    const meta = s.meta[uid] || {};
    const balances = userBalances(uid);
    const locked = lockedOf(uid);
    const codes = Object.keys(s.codes).filter((c) => (Number(balances[c]) || 0) > 0 || (locked[c] || 0) > 0);
    const rows = await Promise.all(codes.map(async (c) => {
      const symbol = c + 'USDT';
      const q = await priceFor(symbol);
      return { c, symbol, q };
    }));
    const holdings = [];
    let positionsValue = 0, positionsCost = 0;
    for (const r of rows) {
      const qty = Number(balances[r.c]) || 0;
      const lk = locked[r.c] || 0;
      if (qty <= 0 && lk <= 0) continue;
      const px = r.q ? r.q.price : null;
      if (r.q) publish(r.symbol, r.q.price, r.q.changePct);
      const avg = Number((meta[r.c] || {}).avg) || 0;
      const value = px == null ? null : r8(qty * px);
      const cost = r8(qty * avg);
      positionsCost += cost;
      if (value != null) positionsValue += value;
      holdings.push({
        code: r.c, symbol: r.symbol, market: (s.codes[r.c] || {}).market || 'us',
        name: (s.codes[r.c] || {}).name || '',
        qty: r8(qty), locked: r8(lk), available: r8(qty - lk), avg: r8(avg),
        price: px, value,
        pnl: value == null ? null : r8(value - cost),
        pnlPct: value == null || !cost ? null : r8(((value - cost) / cost) * 100),
        changePct: r.q ? r.q.changePct : null,
      });
    }
    holdings.sort((a, b) => (b.value || 0) - (a.value || 0));
    const cash = r8(balanceOf(uid, 'USDT'));
    const cashLocked = r8(locked.USDT || 0);
    return {
      ok: true,
      rev: s.rev,
      asOf: Date.now(),
      cash: { currency: 'USDT', balance: cash, locked: cashLocked, available: r8(cash - cashLocked) },
      holdings,
      totals: {
        cash, positions: r8(positionsValue), equity: r8(cash + positionsValue),
        cost: r8(positionsCost), pnl: r8(positionsValue - positionsCost),
        pnlPct: positionsCost ? r8(((positionsValue - positionsCost) / positionsCost) * 100) : 0,
      },
      feeRate,
    };
  }

  /* ---------------- routes ---------------- */
  app.get('/api/stocks/account', requireUser, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      res.json(await accountSnapshot(uidOf(req)));
    } catch (e) {
      log.warn?.('[stocks-trade] account failed:', e.message);
      res.status(503).json({ ok: false, error: 'account_unavailable' });
    }
  });

  app.get('/api/stocks/depth', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const symbol = String(req.query.symbol || '').toUpperCase();
    if (!SYMBOL_RE.test(symbol)) return res.status(400).json({ ok: false, error: 'bad_symbol' });
    const s = state();
    const bids = new Map(), asks = new Map();
    for (const o of s.orders) {
      if (o.status !== 'open' || o.symbol !== symbol) continue;
      const book = o.side === 'buy' ? bids : asks;
      const price = r8(o.price);
      const cell = book.get(price) || { price, qty: 0, orders: 0 };
      cell.qty = r8(cell.qty + (Number(o.qty) || 0));
      cell.orders += 1;
      book.set(price, cell);
    }
    const sortBids = Array.from(bids.values()).sort((a, b) => b.price - a.price).slice(0, 10);
    const sortAsks = Array.from(asks.values()).sort((a, b) => a.price - b.price).slice(0, 10);
    const row = await priceFor(symbol);
    if (row) publish(symbol, row.price, row.changePct);
    const last = row ? row.price : null;
    const bestBid = sortBids.length ? sortBids[0].price : null;
    const bestAsk = sortAsks.length ? sortAsks[0].price : null;
    res.json({
      ok: true, symbol, last, changePct: row ? row.changePct : null,
      high: row ? row.high : null, low: row ? row.low : null,
      volume: row ? row.volume : null, quoteVolume: row ? row.quoteVolume : null,
      bids: sortBids, asks: sortAsks,
      bestBid, bestAsk,
      spread: bestBid != null && bestAsk != null ? r8(bestAsk - bestBid) : null,
      spreadPct: bestBid != null && bestAsk != null && bestBid > 0 ? r8(((bestAsk - bestBid) / bestBid) * 100) : null,
      empty: !sortBids.length && !sortAsks.length,
      at: Date.now(),
    });
  });

  app.get('/api/stocks/orders', requireUser, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const uid = uidOf(req);
    const status = String(req.query.status || 'open');
    const symbol = String(req.query.symbol || '').toUpperCase();
    let list = state().orders.filter((o) => o.userId === uid);
    if (status === 'open') list = list.filter((o) => o.status === 'open');
    else if (status === 'history') list = list.filter((o) => o.status !== 'open').slice(0, 80);
    if (symbol) list = list.filter((o) => o.symbol === symbol);
    res.json({ ok: true, orders: list.slice(0, 100).map(publicOrder), rev: state().rev });
  });

  app.get('/api/stocks/trades', requireUser, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const uid = uidOf(req);
    const symbol = String(req.query.symbol || '').toUpperCase();
    let list = state().trades.filter((t) => t.userId === uid);
    if (symbol) list = list.filter((t) => t.symbol === symbol);
    res.json({ ok: true, trades: list.slice(0, 80).map(publicTrade) });
  });

  app.post('/api/stocks/orders', requireUser, async (req, res) => {
    const uid = uidOf(req);
    const b = req.body || {};
    const symbol = String(b.symbol || '').toUpperCase();
    const code = String(b.code || '').toUpperCase();
    const market = String(b.market || 'us').toLowerCase() === 'hk' ? 'hk' : 'us';
    const side = b.side === 'sell' ? 'sell' : 'buy';
    const type = b.type === 'limit' ? 'limit' : 'market';
    const qty = Number(b.qty);
    const price = Number(b.price);
    const requestKey = String(b.requestKey || '').slice(0, 64);

    if (!SYMBOL_RE.test(symbol) || !CCY_RE.test(code) || symbol !== code + 'USDT') {
      return res.status(400).json({ ok: false, error: 'bad_symbol' });
    }
    if (!(qty > 0) || !Number.isFinite(qty)) return res.status(400).json({ ok: false, error: 'bad_qty' });
    if (type === 'limit' && (!(price > 0) || !Number.isFinite(price))) return res.status(400).json({ ok: false, error: 'bad_price' });

    try {
      const result = await withUser(uid, async () => {
        const s = state();
        if (requestKey) {
          const hit = s.keys[uid + ':' + requestKey];
          if (hit) return { replay: true, body: hit };
        }
        const openMine = s.orders.filter((o) => o.userId === uid && o.status === 'open');
        if (openMine.length >= MAX_OPEN_PER_USER) return { error: 'too_many_open_orders', status: 400 };

        const row = await priceFor(symbol);
        if (!row) return { error: 'price_unavailable', status: 503 };
        publish(symbol, row.price);
        registerCode(code, market, String(b.name || '').slice(0, 60));

        const ref = type === 'limit' ? price : row.price;
        const notional = r8(ref * qty);
        if (notional < MIN_NOTIONAL) return { error: 'min_notional', status: 400 };
        if (notional > MAX_NOTIONAL) return { error: 'too_large', status: 400 };

        if (type === 'market') {
          const fee = r8(notional * feeRate);
          const need = side === 'buy' ? r8(notional + fee) : qty;
          const ccy = side === 'buy' ? 'USDT' : code;
          if (availableOf(uid, ccy) + 1e-9 < need) {
            return { error: side === 'buy' ? 'insufficient_balance' : 'insufficient_position', status: 400 };
          }
          const order = {
            id: oid(), userId: uid, symbol, code, market, side, type,
            price: r8(row.price), qty: r8(qty), notional,
            status: 'open', createdAt: Date.now(), requestKey,
          };
          const trade = recordFill(uid, { code, market, symbol, side, qty, px: row.price, orderId: order.id });
          if (!trade) return { error: side === 'buy' ? 'insufficient_balance' : 'insufficient_position', status: 400 };
          order.status = 'filled';
          order.filledAt = trade.at;
          order.avgPrice = trade.price;
          order.fee = trade.fee;
          s.orders.unshift(order);
          if (s.orders.length > 4000) s.orders.length = 4000;
          const body = { ok: true, order: publicOrder(order), trade: publicTrade(trade), revision: s.rev };
          if (requestKey) s.keys[uid + ':' + requestKey] = body;
          save();
          return body;
        }

        /* limit: يحجز فقط، ولا يخصم شيئاً */
        const reserve = side === 'buy'
          ? { ccy: 'USDT', amount: r8(notional * (1 + feeRate)) }
          : { ccy: code, amount: r8(qty) };
        if (availableOf(uid, reserve.ccy) + 1e-9 < reserve.amount) {
          return { error: side === 'buy' ? 'insufficient_balance' : 'insufficient_position', status: 400 };
        }
        const order = {
          id: oid(), userId: uid, symbol, code, market, side, type: 'limit',
          price: r8(price), qty: r8(qty), notional, status: 'open',
          createdAt: Date.now(), reserve, requestKey,
        };
        s.orders.unshift(order);
        if (s.orders.length > 4000) s.orders.length = 4000;
        s.rev++;
        const body = { ok: true, order: publicOrder(order), revision: s.rev };
        if (requestKey) s.keys[uid + ':' + requestKey] = body;
        save();
        return body;
      });

      if (result && result.error) return res.status(result.status || 400).json({ ok: false, error: result.error });
      if (result && result.replay) return res.json(result.body);
      return res.json(result);
    } catch (e) {
      log.warn?.('[stocks-trade] order failed:', e.message);
      return res.status(500).json({ ok: false, error: 'order_failed' });
    }
  });

  app.post('/api/stocks/orders/:id/cancel', requireUser, async (req, res) => {
    const uid = uidOf(req);
    const id = String(req.params.id || '');
    try {
      const body = await withUser(uid, async () => {
        const s = state();
        const o = s.orders.find((x) => x.id === id && x.userId === uid);
        if (!o) return { status: 404, body: { ok: false, error: 'not_found' } };
        if (o.status !== 'open') return { status: 400, body: { ok: false, error: 'not_open' } };
        o.status = 'canceled';
        o.canceledAt = Date.now();
        s.rev++;
        save();
        notify();
        return { body: { ok: true, order: publicOrder(o), revision: s.rev } };
      });
      return res.status(body.status || 200).json(body.body);
    } catch (e) {
      return res.status(500).json({ ok: false, error: 'cancel_failed' });
    }
  });

  app.post('/api/stocks/orders/cancel-all', requireUser, async (req, res) => {
    const uid = uidOf(req);
    const symbol = String((req.body && req.body.symbol) || '').toUpperCase();
    try {
      const out = await withUser(uid, async () => {
        const s = state();
        let n = 0;
        for (const o of s.orders) {
          if (o.userId !== uid || o.status !== 'open') continue;
          if (symbol && o.symbol !== symbol) continue;
          o.status = 'canceled';
          o.canceledAt = Date.now();
          n++;
        }
        if (n) { s.rev++; save(); notify(); }
        return { ok: true, canceled: n, revision: s.rev };
      });
      res.json(out);
    } catch (e) {
      res.status(500).json({ ok: false, error: 'cancel_failed' });
    }
  });

  /* ---------------- تنفيذ الأوامر المحدّدة ---------------- */
  async function settleOpenOrders() {
    const s = state();
    const open = s.orders.filter((o) => o.status === 'open' && o.type === 'limit');
    if (!open.length) return;
    const symbols = Array.from(new Set(open.map((o) => o.symbol)));
    for (const symbol of symbols) {
      const row = await priceFor(symbol);
      if (!row) continue;
      publish(symbol, row.price, row.changePct);
      const eligible = open.filter((o) => o.symbol === symbol &&
        (o.side === 'buy' ? row.price <= o.price : row.price >= o.price));
      for (const target of eligible) {
        await withUser(target.userId, async () => {
          const cur = state().orders.find((x) => x.id === target.id);
          if (!cur || cur.status !== 'open') return;
          const trade = recordFill(cur.userId, {
            code: cur.code, market: cur.market, symbol: cur.symbol, side: cur.side,
            qty: cur.qty, px: row.price, orderId: cur.id,
          });
          if (!trade) return;
          cur.status = 'filled';
          cur.filledAt = trade.at;
          cur.avgPrice = trade.price;
          cur.fee = trade.fee;
          state().rev++;
          save();
        });
      }
    }
  }

  /* ---------------- تقييم الحيازات في المحفظة ---------------- */
  async function refreshValuations() {
    let users = [];
    try { users = typeof store.listUsers === 'function' ? store.listUsers() : []; } catch (e) { users = []; }
    const s = state();
    const symbols = new Set();
    for (const u of users || []) {
      const bal = (u && u.balances) || {};
      for (const c of Object.keys(s.codes)) {
        if ((Number(bal[c]) || 0) > 0) symbols.add(c + 'USDT');
      }
    }
    for (const symbol of Array.from(symbols).slice(0, 24)) {
      const row = await priceFor(symbol);
      if (row) publish(symbol, row.price, row.changePct);
    }
  }

  const fillTimer = setInterval(() => { settleOpenOrders().catch(() => {}); }, FILL_TICK_MS);
  const valueTimer = setInterval(() => { refreshValuations().catch(() => {}); }, VALUATION_TICK_MS);
  if (fillTimer.unref) fillTimer.unref();
  if (valueTimer.unref) valueTimer.unref();

  return {
    account: (uid) => accountSnapshot(uid),
    settle: () => settleOpenOrders(),
    stop() {
      clearInterval(fillTimer);
      clearInterval(valueTimer);
      priceCache.clear();
    },
  };
}
