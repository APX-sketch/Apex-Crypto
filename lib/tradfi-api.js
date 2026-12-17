// lib/tradfi-api.js
// ---------------------------------------------------------------------------
// واجهة برمجة «التمويل التقليدي» — تعمل داخل المنصّة ومحفظتها نفسها.
//
// المبدأ: لا توجد محفظة ثانية ولا رصيد منفصل.
//   • النقد = رصيد USDT في محفظة المنصّة (نفس الرقم في صفحة المحفظة).
//   • الأسهم = أرصدة بنفس رموزها داخل balances (AAPL / NVDA / XAUUSD …)
//     فتظهر تلقائياً في المحفظة وتُحتسب في إجمالي قيمة الحساب.
//   • كل حركة تُنفَّذ عبر store.applyDeltas (ذرّية، ترفض الرصيد السالب) ثم
//     تُحفظ في kv_store — لا مصادر أرصدة متوازية ولا تعارض.
//   • الأوامر المحدّدة تحجز المبلغ (locked) ولا تخصمه حتى التنفيذ.
//
// التركيب في server.js (سطران فقط):
//   import { installTradFi } from './lib/tradfi-api.js';
//   installTradFi({ app, store, markets, requireUser, onChange: () => {
//     try { walletSummaryCache.clear(); } catch (_) {} } });
// ---------------------------------------------------------------------------

import { ASSETS, INTERVALS, assetOf, candles as marketCandles, quote as marketQuote, logoPath } from './tradfi-market.js';
import { logoSvg, logoContentType } from './tradfi-logo.js';

const FEE = 0.001;                 // 0.10% عمولة تنفيذ
const MIN_NOTIONAL = 1;            // أصغر قيمة أمر
const MAX_OPEN_ORDERS = 100;      // سقف الأوامر المفتوحة لكل حساب
const MAX_EVENTS = 400;            // سقف سجل الأحداث في الذاكرة
const MAX_ALERTS = 30;             // سقف التنبيهات السعرية لكل حساب
const REQUEST_TTL = 24 * 3600e3;   // صلاحية مفاتيح التكرار
const CASH = 'USDT';

const TICKERS = new Set(ASSETS.map((a) => a.ticker));
const round = (v, p) => { const k = 10 ** p; return Math.round(Number(v) * k) / k; };
const code = (res, status, error, extra) => res.status(status).json(Object.assign({ ok: false, error }, extra || {}));

function num(v) {
  const n = Number(String(v == null ? '' : v).replace(/,/g, ''));
  return Number.isFinite(n) ? n : NaN;
}
function hashOf(obj) {
  return JSON.stringify(obj, Object.keys(obj).sort());
}

/**
 * يركّب المسارات ويعيد كائن التحكم (للاستخدام في الاختبارات أو لوحة الإدارة).
 */
// ---- جسر مع نموذج قراءة المحفظة ----
// يُستدعى مرة واحدة في server.js بعد إنشاء walletReadModel (قبل أي طلب).
// نلفّ resolve() دون لمس ملفات المحفظة: أي رصيد لسهم/مؤشّر/سلعة يحصل على
// name عربي وlogo، فتعرضه صفحة wallet كبقية الأصول بلا استثناءات.
export function bridgeWalletModel(walletReadModel) {
  if (!walletReadModel || typeof walletReadModel.resolve !== 'function' || walletReadModel.__tradfiBridge) return walletReadModel;
  const meta = new Map(ASSETS.map((a) => [a.ticker, { name: a.nameAr || a.name, latin: a.name, logo: logoPath(a.ticker), category: a.category }]));
  const original = walletReadModel.resolve.bind(walletReadModel);
  walletReadModel.resolve = async function resolveWithTradFi(coins, canonical) {
    const out = await original(coins, canonical);
    for (const c of coins) {
      const m = meta.get(String(c || '').toUpperCase());
      if (!m || !out[c]) continue;
      if (!out[c].name) out[c].name = m.name;
      out[c].logo = m.logo;
      out[c].category = m.category;
    }
    return out;
  };
  walletReadModel.__tradfiBridge = true;
  return walletReadModel;
}

export function installTradFi({ app, store, markets, requireUser, onChange, logger } = {}) {
  if (!app || !store) throw new Error('installTradFi: app and store are required');
  const log = logger || console;
  const auth = typeof requireUser === 'function' ? requireUser : (req, res, next) => next();

  // ---- الحالة الدائمة (داخل ملف المتجر نفسه → تُحفظ في kv_store) ----
  function state() {
    const db = store.db || (store.db = {});
    const s = db.tradfi || (db.tradfi = {});
    if (!Array.isArray(s.orders)) s.orders = [];
    if (!s.events || typeof s.events !== 'object') s.events = {};
    if (!s.requests || typeof s.requests !== 'object') s.requests = {};
    if (!s.rev || typeof s.rev !== 'object') s.rev = {};
    if (!s.avg || typeof s.avg !== 'object') s.avg = {};
    if (!Array.isArray(s.alerts)) s.alerts = [];
    if (!Number.isFinite(s.seq)) s.seq = 1;
    return s;
  }
  function persist() {
    try { store._save(); } catch (e) { log.warn && log.warn('[tradfi] persist', e.message); }
    if (typeof onChange === 'function') { try { onChange(); } catch (e) {} }
  }
  function userOf(id) { try { return store.findUserById(String(id)); } catch (e) { return null; } }
  function balOf(id, ccy) { const u = userOf(id); return Number((u && u.balances || {})[ccy]) || 0; }

  // ---- الحجز من الأوامر المفتوحة (مصدر واحد للحقيقة) ----
  function lockedOf(id) {
    const out = Object.create(null);
    for (const o of state().orders) {
      if (String(o.userId) !== String(id) || o.status !== 'open') continue;
      const ccy = o.side === 'buy' ? CASH : o.ticker;
      const amt = o.side === 'buy' ? Number(o.amount) - Number(o.done || 0) * Number(o.limit) : Number(o.qty) - Number(o.done || 0);
      if (amt > 0) out[ccy] = round((out[ccy] || 0) + amt, 8);
    }
    return out;
  }
  function available(id, ccy) { return round(balOf(id, ccy) - (lockedOf(id)[ccy] || 0), 8); }

  function avgOf(id, ticker) { const m = state().avg[String(id)] || {}; return Number(m[ticker]) || 0; }
  function setAvg(id, ticker, qty, price, prevQtyIn) {
    const s = state();
    const key = String(id);
    s.avg[key] = s.avg[key] || {};
    const prevQty = prevQtyIn == null ? Math.max(0, balOf(id, ticker) - qty) : Number(prevQtyIn) || 0;
    const prevAvg = avgOf(id, ticker);
    if (qty > 0) {
      const total = prevQty + qty;
      s.avg[key][ticker] = total > 0 ? round(((prevAvg * prevQty) + price * qty) / total, 8) : price;
    }
  }

  function pushEvent(id, ev) {
    const s = state();
    const key = String(id);
    s.events[key] = s.events[key] || [];
    s.events[key].unshift(Object.assign({ id: 'e' + (s.seq++) + '_' + Math.random().toString(36).slice(2, 7), at: Date.now() }, ev));
    if (s.events[key].length > MAX_EVENTS) s.events[key].length = MAX_EVENTS;
  }

  function holdingsOf(id) {
    const u = userOf(id);
    const bal = (u && u.balances) || {};
    const out = [];
    for (const a of ASSETS) {
      const qty = Number(bal[a.ticker]) || 0;
      if (qty <= 0) continue;
      const q = marketQuote(a.ticker);
      const price = q ? q.price : null;
      const avg = avgOf(id, a.ticker) || price || 0;
      const value = price ? qty * price : null;
      const pl = price ? (price - avg) * qty : null;
      out.push({
        ticker: a.ticker, name: a.name, nameAr: a.nameAr, category: a.category, precision: a.precision, icon: a.icon, color: a.color, logo: logoPath(a.ticker),
        qty: round(qty, 8), avgCost: round(avg, 6), price, value: value == null ? null : round(value, 2),
        pl: pl == null ? null : round(pl, 2), plPct: pl != null && avg ? round((pl / (avg * qty)) * 100, 2) : null,
      });
    }
    return out.sort((a, b) => (b.value || 0) - (a.value || 0));
  }

  function snapshot(id) {
    const s = state();
    const u = userOf(id);
    if (!u) return null;
    const locked = lockedOf(id);
    const cashBalance = round(balOf(id, CASH), 8);
    const holdings = holdingsOf(id);
    const holdingsValue = round(holdings.reduce((sum, h) => sum + (h.value || 0), 0), 2);
    const orders = s.orders
      .filter((o) => String(o.userId) === String(id) && o.status === 'open')
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((o) => ({
        id: o.id, ticker: o.ticker, side: o.side, type: o.type, qty: round(o.qty, 8), limit: o.limit == null ? null : round(o.limit, 6),
        amount: round(o.amount, 8), done: round(o.done || 0, 8), status: o.status, createdAt: o.createdAt,
        reserved: o.side === 'buy' ? round(o.amount - (o.done || 0) * o.limit, 8) : round(o.qty - (o.done || 0), 8),
        distancePct: o.limit ? round(((marketQuote(o.ticker).price - o.limit) / o.limit) * 100, 3) : null,
      }));
    const events = (s.events[String(id)] || []).slice(0, 200);
    const equity = round(cashBalance + holdingsValue, 2);
    return {
      ok: true, revision: Number(s.rev[String(id)]) || 0, asOf: Date.now(),
      cash: { currency: CASH, balance: cashBalance, locked: round(locked[CASH] || 0, 8), available: round(cashBalance - (locked[CASH] || 0), 8) },
      holdings, holdingsValue, equity,
      invested: round(holdings.reduce((sum, h) => sum + (h.avgCost || 0) * (h.qty || 0), 0), 2),
      unrealized: round(holdings.reduce((sum, h) => sum + (h.pl || 0), 0), 2),
      orders, events, alerts: alertsOf(id), feePct: FEE * 100, scope: 'platform_wallet_unified',
    };
  }

  // ======================= التنبيهات السعرية =======================
  // التنبيه يُخزَّن مع حساب المستخدم (نفس المتجر) ويُفحص على السيرفر كل 1.2 ثانية،
  // فلا يعتمد على بقاء الصفحة مفتوحة: عند الوصول يُسجَّل في السجل ويُرسل إشعار
  // داخل المنصّة (notifications) ثم يعرضه التبويب فور فتحه/عودته.
  function alertsOf(id) {
    const s = state();
    return s.alerts
      .filter((a) => String(a.userId) === String(id))
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, MAX_ALERTS)
      .map((a) => {
        const q = marketQuote(a.ticker);
        const px = q && q.price ? q.price : null;
        return {
          id: a.id, ticker: a.ticker, dir: a.dir, price: round(a.price, 6), createdAt: a.createdAt,
          status: a.status, triggeredAt: a.triggeredAt || null,
          triggerPrice: a.triggerPrice == null ? null : round(a.triggerPrice, 6),
          current: px, distancePct: px && a.status === 'active' ? round(((a.price - px) / px) * 100, 3) : null,
        };
      });
  }
  function fireAlert(a, price) {
    a.status = 'triggered'; a.triggeredAt = Date.now(); a.triggerPrice = price;
    const asset = assetOf(a.ticker);
    pushEvent(a.userId, {
      type: 'alert', ticker: a.ticker, qty: 0, price: round(a.price, 6), total: 0, fee: 0,
      note: a.dir === 'above' ? 'تنبيه ارتفاع' : 'تنبيه هبوط', alertId: a.id, triggerPrice: round(price, 6),
    });
    try {
      if (typeof store.addNotification === 'function') {
        store.addNotification(a.userId, {
          title: 'تنبيه سعر — ' + a.ticker,
          body: (asset ? asset.nameAr : a.ticker) + ' وصل إلى ' + round(price, 4) + ' USD (حدّك ' + round(a.price, 4) + ' USD).',
          kind: 'tradfi',
        });
      }
    } catch (e) { /* الإشعار ميزة إضافية؛ التنبيه محفوظ في السجل على أي حال */ }
  }
  function checkAlerts() {
    const s = state();
    let changed = false;
    for (const a of s.alerts) {
      if (a.status !== 'active') continue;
      const q = marketQuote(a.ticker);
      if (!q || !q.price) continue;
      const hit = a.dir === 'above' ? q.price >= a.price : q.price <= a.price;
      if (!hit) continue;
      fireAlert(a, q.price); changed = true;
    }
    if (changed) persist();
  }
  const alertTimer = setInterval(() => { try { checkAlerts(); } catch (e) { log.warn && log.warn('[tradfi] alert', e.message); } }, 1200);
  if (alertTimer.unref) alertTimer.unref();

  // ---- إدخال أسعار المنصّة في كاش السوق حتى تُقيَّم الحيازات في المحفظة ----
  function publishPrices() {
    try {
      const map = markets && markets.map;
      if (!map || typeof map.set !== 'function') return;
      const now = Date.now();
      for (const a of ASSETS) {
        const q = marketQuote(a.ticker);
        if (!q) continue;
        const sym = a.ticker + 'USDT';
        map.set(sym, { s: sym, c: String(q.price), P: String(q.changePct), q: String(q.quoteVolume), h: String(q.high), l: String(q.low), v: String(Math.round(q.quoteVolume / (q.price || 1))) });
        if (markets.freshAt && markets.freshAt.set) markets.freshAt.set(sym, now);
        if (markets.metadataAt && markets.metadataAt.set) markets.metadataAt.set(sym, now);
      }
    } catch (e) { /* الكاش اختياري */ }
  }
  publishPrices();
  const priceTimer = setInterval(publishPrices, 2000);
  if (priceTimer.unref) priceTimer.unref();

  // ---- محرّك تنفيذ الأوامر المحدّدة ----
  function fill(o, price) {
    const s = state();
    const uid = o.userId;
    const qty = round(o.qty - (o.done || 0), 8);
    if (qty <= 0) { o.status = 'filled'; return true; }
    if (o.side === 'buy') {
      const cost = round(qty * price, 8);
      const before = balOf(uid, o.ticker);
      const u = store.applyDeltas(uid, { [CASH]: -cost, [o.ticker]: qty });
      if (!u) return false;
      setAvg(uid, o.ticker, qty, price, before);
      o.done = o.qty; o.status = 'filled'; o.filledAt = Date.now(); o.fillPrice = price;
      pushEvent(uid, { type: 'buy', ticker: o.ticker, qty, price: round(price, 6), total: round(cost, 2), fee: round(cost * FEE / (1 + FEE), 2), orderId: o.id, note: 'أمر محدّد' });
    } else {
      const gross = round(qty * price, 8);
      const net = round(gross * (1 - FEE), 8);
      const u = store.applyDeltas(uid, { [o.ticker]: -qty, [CASH]: net });
      if (!u) return false;
      o.done = o.qty; o.status = 'filled'; o.filledAt = Date.now(); o.fillPrice = price;
      pushEvent(uid, { type: 'sell', ticker: o.ticker, qty, price: round(price, 6), total: round(net, 2), fee: round(gross - net, 2), orderId: o.id, note: 'أمر محدّد' });
    }
    s.rev[String(uid)] = (Number(s.rev[String(uid)]) || 0) + 1;
    return true;
  }
  function matchOrders() {
    const s = state();
    let changed = false;
    for (const o of s.orders) {
      if (o.status !== 'open') continue;
      const q = marketQuote(o.ticker);
      if (!q || !q.price) continue;
      const hit = o.side === 'buy' ? q.price <= o.limit : q.price >= o.limit;
      if (!hit) continue;
      if (fill(o, o.limit)) changed = true;
    }
    if (changed) persist();
  }
  const matchTimer = setInterval(() => { try { matchOrders(); } catch (e) { log.warn && log.warn('[tradfi] match', e.message); } }, 1500);
  if (matchTimer.unref) matchTimer.unref();

  // ---- تكرار الطلبات (idempotency) ----
  function replay(uid, key, payload) {
    const s = state();
    const now = Date.now();
    // تنظيف دوري خفيف
    if (Math.random() < 0.02) {
      for (const k of Object.keys(s.requests)) if (now - (s.requests[k].at || 0) > REQUEST_TTL) delete s.requests[k];
    }
    if (!key) return null;
    const hit = s.requests[String(uid) + ':' + key];
    if (!hit) return null;
    if (hit.hash !== payload) return { conflict: true };
    return { result: hit.result, replayed: true };
  }
  function remember(uid, key, payload, result) {
    if (!key) return;
    const s = state();
    s.requests[String(uid) + ':' + key] = { hash: payload, result, at: Date.now() };
  }

  // ======================= المسارات =======================
  const noStore = (res) => res.setHeader('Cache-Control', 'no-store');

  // شعار الأصل (SVG محلي: بلا شبكة، بلا صور مكسورة، ويُخزَّن في المتصفح شهراً)
  app.get('/api/tradfi/logo/:ticker', (req, res) => {
    const svg = logoSvg(req.params.ticker);
    if (!svg) return code(res, 404, 'asset_unavailable');
    res.setHeader('Content-Type', logoContentType());
    res.setHeader('Cache-Control', 'public, max-age=2592000, immutable');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(svg);
  });

  // كتالوج الأصول + الاقتباسات (عام: يظهر التبويب للزائر بلا أخطاء)
  app.get('/api/tradfi/catalog', (req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=5');
    res.json({
      ok: true, assets: ASSETS.map((a) => {
        const q = marketQuote(a.ticker);
        return {
          ticker: a.ticker, name: a.name, nameAr: a.nameAr, category: a.category, icon: a.icon, color: a.color,
          logo: logoPath(a.ticker),
          precision: a.precision, price: q.price, changePct: q.changePct, high: q.high, low: q.low, quoteVolume: q.quoteVolume,
        };
      }),
    });
  });

  app.get('/api/tradfi/quotes', (req, res) => {
    const raw = String(req.query.tickers || req.query.symbols || '').toUpperCase();
    const list = (raw ? raw.split(',') : ASSETS.map((a) => a.ticker)).map((s) => s.trim()).filter((s) => TICKERS.has(s)).slice(0, 60);
    res.setHeader('Cache-Control', 'public, max-age=1');
    res.json({ ok: true, quotes: list.map((t) => marketQuote(t)).filter(Boolean) });
  });

  app.get('/api/tradfi/candles', (req, res) => {
    const asset = String(req.query.asset || req.query.ticker || req.query.symbol || '').toUpperCase();
    const interval = String(req.query.interval || '1h');
    if (!TICKERS.has(asset)) return code(res, 404, 'asset_unavailable');
    if (!INTERVALS[interval]) return code(res, 400, 'bad_interval');
    const limit = Math.max(1, Math.min(1000, Number(req.query.limit) || 500));
    const out = marketCandles(asset, interval, limit, req.query.endTime);
    if (out.error) return code(res, 400, out.error);
    res.setHeader('Cache-Control', 'public, max-age=1');
    res.json({ ok: true, asset, interval, candles: out.candles, hasMore: out.hasMore });
  });

  app.get('/api/tradfi/account', auth, (req, res) => {
    noStore(res);
    const snap = snapshot(req.user.id);
    if (!snap) return code(res, 404, 'account_not_found');
    res.json(snap);
  });

  app.get('/api/tradfi/history', auth, (req, res) => {
    noStore(res);
    const s = state();
    const limit = Math.max(1, Math.min(300, Number(req.query.limit) || 100));
    const type = String(req.query.type || 'all');
    let rows = (s.events[String(req.user.id)] || []).slice();
    if (type !== 'all') rows = rows.filter((e) => e.type === type);
    res.json({ ok: true, events: rows.slice(0, limit) });
  });

  function executeOrder(uid, b) {
    const s = state();
    const ticker = String(b.ticker || b.symbol || '').toUpperCase();
    const asset = assetOf(ticker);
    if (!asset) return { error: 'unknown_asset', status: 400 };
    const side = b.side === 'sell' ? 'sell' : 'buy';
    const type = b.type === 'limit' ? 'limit' : 'market';
    const q = marketQuote(ticker);
    if (!q || !q.price) return { error: 'market_unavailable', status: 503 };

    if (type === 'market') {
      if (side === 'buy') {
        const amount = round(num(b.amount), 8);
        if (!Number.isFinite(amount) || amount <= 0) return { error: 'bad_amount', status: 400 };
        if (amount < MIN_NOTIONAL) return { error: 'size_too_small', status: 400 };
        if (available(uid, CASH) + 1e-9 < amount) return { error: 'insufficient_cash', status: 400, need: round(amount - available(uid, CASH), 2) };
        const qty = round((amount * (1 - FEE)) / q.price, 8);
        if (qty <= 0) return { error: 'size_too_small', status: 400 };
        const before = balOf(uid, ticker);
        const u = store.applyDeltas(uid, { [CASH]: -amount, [ticker]: qty });
        if (!u) return { error: 'insufficient_cash', status: 400 };
        setAvg(uid, ticker, qty, q.price, before);
        const order = { id: 'tf' + (s.seq++) + Math.random().toString(36).slice(2, 7), userId: String(uid), ticker, side, type, qty, limit: null, amount, done: qty, status: 'filled', createdAt: Date.now(), filledAt: Date.now(), fillPrice: q.price };
        s.orders.unshift(order);
        pushEvent(uid, { type: 'buy', ticker, qty, price: round(q.price, 6), total: round(amount, 2), fee: round(amount - qty * q.price, 2), orderId: order.id, note: 'أمر سوق' });
        return { order };
      }
      const qty = round(num(b.qty), 8);
      if (!Number.isFinite(qty) || qty <= 0) return { error: 'bad_qty', status: 400 };
      if (qty * q.price < MIN_NOTIONAL) return { error: 'size_too_small', status: 400 };
      if (available(uid, ticker) + 1e-9 < qty) return { error: 'insufficient_units', status: 400 };
      const gross = round(qty * q.price, 8);
      const net = round(gross * (1 - FEE), 8);
      const u = store.applyDeltas(uid, { [ticker]: -qty, [CASH]: net });
      if (!u) return { error: 'insufficient_units', status: 400 };
      const order = { id: 'tf' + (s.seq++) + Math.random().toString(36).slice(2, 7), userId: String(uid), ticker, side, type, qty, limit: null, amount: gross, done: qty, status: 'filled', createdAt: Date.now(), filledAt: Date.now(), fillPrice: q.price };
      s.orders.unshift(order);
      pushEvent(uid, { type: 'sell', ticker, qty, price: round(q.price, 6), total: round(net, 2), fee: round(gross - net, 2), orderId: order.id, note: 'أمر سوق' });
      return { order };
    }

    // ---- أمر محدّد ----
    const limit = round(num(b.limit != null ? b.limit : b.price), 6);
    if (!Number.isFinite(limit) || limit <= 0) return { error: 'bad_limit', status: 400 };
    if (s.orders.filter((o) => String(o.userId) === String(uid) && o.status === 'open').length >= MAX_OPEN_ORDERS)
      return { error: 'too_many_orders', status: 429 };

    if (side === 'buy') {
      const amount = round(num(b.amount), 8);
      if (!Number.isFinite(amount) || amount <= 0) return { error: 'bad_amount', status: 400 };
      if (amount < MIN_NOTIONAL) return { error: 'size_too_small', status: 400 };
      if (available(uid, CASH) + 1e-9 < amount) return { error: 'insufficient_cash', status: 400 };
      const qty = round(amount / limit, 8);
      const order = { id: 'tf' + (s.seq++) + Math.random().toString(36).slice(2, 7), userId: String(uid), ticker, side, type, qty, limit, amount, done: 0, status: 'open', createdAt: Date.now() };
      s.orders.unshift(order);
      pushEvent(uid, { type: 'order', ticker, qty, price: limit, total: amount, fee: 0, orderId: order.id, note: 'حجز أمر شراء محدّد' });
      return { order };
    }
    const qty = round(num(b.qty), 8);
    if (!Number.isFinite(qty) || qty <= 0) return { error: 'bad_qty', status: 400 };
    if (qty * limit < MIN_NOTIONAL) return { error: 'size_too_small', status: 400 };
    if (available(uid, ticker) + 1e-9 < qty) return { error: 'insufficient_units', status: 400 };
    const order = { id: 'tf' + (s.seq++) + Math.random().toString(36).slice(2, 7), userId: String(uid), ticker, side, type, qty, limit, amount: round(qty * limit, 8), done: 0, status: 'open', createdAt: Date.now() };
    s.orders.unshift(order);
    pushEvent(uid, { type: 'order', ticker, qty, price: limit, total: round(qty * limit, 2), fee: 0, orderId: order.id, note: 'حجز أمر بيع محدّد' });
    return { order };
  }

  // ---- التنبيهات السعرية ----
  app.get('/api/tradfi/alerts', auth, (req, res) => {
    noStore(res);
    res.json({ ok: true, asOf: Date.now(), alerts: alertsOf(req.user.id) });
  });

  app.post('/api/tradfi/alerts', auth, (req, res) => {
    noStore(res);
    const uid = req.user.id;
    const b = req.body || {};
    const ticker = String(b.ticker || b.symbol || '').toUpperCase();
    const asset = assetOf(ticker);
    if (!asset) return code(res, 400, 'unknown_asset');
    const dir = b.dir === 'below' || b.dir === 'down' ? 'below' : 'above';
    const price = round(num(b.price), 6);
    if (!Number.isFinite(price) || price <= 0) return code(res, 400, 'bad_price');
    const q = marketQuote(ticker);
    if (!q || !q.price) return code(res, 503, 'market_unavailable');
    const s = state();
    const mine = s.alerts.filter((a) => String(a.userId) === String(uid));
    if (mine.filter((a) => a.status === 'active').length >= MAX_ALERTS) return code(res, 429, 'too_many_alerts');
    // السعر الحالي يتجاوز الحدّ أصلاً → تنبيه لن يفيد؛ نرفضه بوضوح بدل إطلاقه فوراً.
    if (dir === 'above' ? q.price >= price : q.price <= price) return code(res, 409, 'price_already_reached', { current: round(q.price, 6) });
    const dup = mine.find((a) => a.status === 'active' && a.ticker === ticker && a.dir === dir && Math.abs(a.price - price) < 1e-9);
    if (dup) return code(res, 409, 'alert_exists');
    const alert = { id: 'al' + (s.seq++) + Math.random().toString(36).slice(2, 7), userId: String(uid), ticker, dir, price, status: 'active', createdAt: Date.now() };
    s.alerts.unshift(alert);
    if (s.alerts.length > 2000) s.alerts.length = 2000;
    pushEvent(uid, { type: 'alert_add', ticker, qty: 0, price, total: 0, fee: 0, note: dir === 'above' ? 'تنبيه فوق السعر' : 'تنبيه تحت السعر', alertId: alert.id });
    persist();
    res.json({ ok: true, alerts: alertsOf(uid) });
  });

  app.post('/api/tradfi/alerts/:id/cancel', auth, (req, res) => {
    noStore(res);
    const uid = req.user.id;
    const s = state();
    const alert = s.alerts.find((a) => a.id === String(req.params.id) && String(a.userId) === String(uid));
    if (!alert) return code(res, 404, 'alert_not_found');
    s.alerts = s.alerts.filter((a) => a !== alert);
    persist();
    res.json({ ok: true, alerts: alertsOf(uid) });
  });

  app.post('/api/tradfi/order', auth, (req, res) => {
    noStore(res);
    const uid = req.user.id;
    const b = req.body || {};
    const s = state();
    const key = String(b.key || '').slice(0, 80);
    const payload = hashOf({ t: b.ticker || b.symbol || '', side: b.side || '', type: b.type || '', amount: b.amount == null ? '' : String(b.amount), qty: b.qty == null ? '' : String(b.qty), limit: b.limit == null ? (b.price == null ? '' : String(b.price)) : String(b.limit) });
    if (key) {
      const r = replay(uid, key, payload);
      if (r && r.conflict) return code(res, 409, 'idempotency_conflict');
      if (r && r.result) return res.json(Object.assign({}, r.result, { replayed: true }));
    }
    const rev = Number(s.rev[String(uid)]) || 0;
    if (b.revision != null && Number(b.revision) !== rev) return code(res, 409, 'state_conflict', { revision: rev });

    const out = executeOrder(uid, b);
    if (out.error) return code(res, out.status || 400, out.error, out.need != null ? { need: out.need } : undefined);

    s.rev[String(uid)] = rev + 1;
    persist();
    const snap = snapshot(uid);
    remember(uid, key, payload, snap);
    res.json(snap);
  });

  app.post('/api/tradfi/order/:id/cancel', auth, (req, res) => {
    noStore(res);
    const uid = req.user.id;
    const s = state();
    const order = s.orders.find((o) => o.id === String(req.params.id) && String(o.userId) === String(uid));
    if (!order) return code(res, 404, 'order_not_found');
    if (order.status !== 'open') return code(res, 409, 'order_not_open');
    order.status = 'cancelled';
    order.cancelledAt = Date.now();
    s.rev[String(uid)] = (Number(s.rev[String(uid)]) || 0) + 1;
    pushEvent(uid, { type: 'cancel', ticker: order.ticker, qty: round(order.qty - (order.done || 0), 8), price: order.limit, total: 0, fee: 0, orderId: order.id, note: 'إلغاء أمر' });
    persist();
    res.json(snapshot(uid));
  });

  // إلغاء كل الأوامر المفتوحة (اختياري — زر «إلغاء الكل»)
  app.post('/api/tradfi/orders/cancel-all', auth, (req, res) => {
    noStore(res);
    const uid = req.user.id;
    const s = state();
    let n = 0;
    for (const o of s.orders) {
      if (String(o.userId) !== String(uid) || o.status !== 'open') continue;
      o.status = 'cancelled'; o.cancelledAt = Date.now(); n++;
      pushEvent(uid, { type: 'cancel', ticker: o.ticker, qty: round(o.qty - (o.done || 0), 8), price: o.limit, total: 0, fee: 0, orderId: o.id, note: 'إلغاء أمر' });
    }
    if (n) { s.rev[String(uid)] = (Number(s.rev[String(uid)]) || 0) + 1; persist(); }
    res.json(snapshot(uid));
  });

  return {
    snapshot,
    stop() { clearInterval(priceTimer); clearInterval(matchTimer); clearInterval(alertTimer); },
    checkAlerts, alertsOf,
    matchOrders,
    publishPrices,
  };
}
