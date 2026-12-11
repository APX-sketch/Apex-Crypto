// lib/apxStore.js
// مخزن مركزي لعملة المنصّة APX (ESM).
// يحفظ إعدادات العملة + تاريخ السعر + إشعارات أوامر الشراء الكبيرة
// في ملف JSON مشترك (data/apex-apx.json)، فيضبطه الأدمن مرة واحدة
// ويظهر لكل المستخدمين على كل الأجهزة.

import { readFileSync, existsSync, mkdirSync, openSync, writeFileSync, fsyncSync, closeSync, renameSync, unlinkSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
const validNumber = v => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= Number.MAX_SAFE_INTEGER;
const boundedLimit = (v, fallback, cap) => Number.isFinite(Number(v)) && Number(v) > 0 ? Math.min(Math.floor(Number(v)), cap) || 1 : fallback;
const accountKey = v => { const k = String(v || '').trim().toLowerCase(); if (!k || k.length > 160 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(k)) throw new Error('bad_email'); return k; };

const DEF = { price: 1.00, chg: 0, vol: 1850000, supply: 100000000, enabled: true };

export class ApxStore {
  constructor(file, { bigOrder = 5000, btcKlines = null } = {}) {
    this.file = file;
    if (!validNumber(bigOrder) || bigOrder <= 0) throw new Error('bad_big_order');
    this.bigOrder = bigOrder;
    this._btcKlines = (typeof btcKlines === 'function') ? btcKlines : null;
    this.data = this._load();
    this._committed = null;
    this.data.config = { ...DEF, ...(this.data.config || {}) };
    this.data.history = Array.isArray(this.data.history) ? this.data.history : [];
    this.data.notifications = Array.isArray(this.data.notifications) ? this.data.notifications : [];
    const holds = this.data.holdings || {};
    if (Array.isArray(holds) || typeof holds !== 'object') throw new Error('invalid_apx_holdings');
    this.data.holdings = Object.assign(Object.create(null), holds);
    for (const [k, q] of Object.entries(holds)) { accountKey(k); if (!validNumber(q) || q < 0) throw new Error('invalid_apx_holdings'); }
    for (const k of ['price', 'chg', 'vol', 'supply']) if (!validNumber(this.data.config[k])) throw new Error('invalid_apx_config');
    if (this.data.config.price <= 0 || this.data.config.vol < 0 || this.data.config.supply < 0 || typeof this.data.config.enabled !== 'boolean') throw new Error('invalid_apx_config');
    this.data.orders = Array.isArray(this.data.orders) ? this.data.orders : [];
    // ---- المحرّك المركزي: سلسلة شموع + هدف سعر + مرجع تغيّر (محفوظة لكل الحسابات) ----
    this.IVSEC = { '1m':60,'3m':180,'5m':300,'15m':900,'30m':1800,'1h':3600,'2h':7200,'4h':14400,'6h':21600,'8h':28800,'12h':43200,'1d':86400 };
    this.CAP = 2000;
    this.data.candles = (this.data.candles && typeof this.data.candles === 'object') ? this.data.candles : {};
    this.data.candlesBtc = (this.data.candlesBtc && typeof this.data.candlesBtc === 'object') ? this.data.candlesBtc : {};
    if (this.data.target == null) this.data.target = this.data.config.price;
    for (const k of ['target', 'ref24', 'anchorPrice', 'anchorBtc']) if (this.data[k] != null && (!validNumber(this.data[k]) || this.data[k] <= 0)) throw new Error('invalid_apx_anchor');
    if (this.data.ref24 == null) {
      const r = this.data.config.price / (1 + (this.data.config.chg || 0) / 100);
      this.data.ref24 = (r > 0) ? r : this.data.config.price;
    }
    this._osc = 0; this._lastSave = 0;
    // مرساة التتبّع التراكمي مع BTC: سعر APX والـBTC وقت ضبط الأدمن للسعر
    this._lastBtc = (this.data.anchorBtc > 0) ? this.data.anchorBtc : null;
    if (this.data.anchorPrice == null || !(this.data.anchorPrice > 0)) {
      this.data.anchorPrice = (this.data.target != null) ? this.data.target : this.data.config.price;
    }
    if (this.data.anchorBtc != null && !(this.data.anchorBtc > 0)) this.data.anchorBtc = null;
    // بذرة تاريخ 48س حتى يظهر الرسم من أول مرة
    if (!this.data.history.length) {
      const now = Date.now(); const p = this.data.config.price;
      for (let i = 95; i >= 0; i--) this.data.history.push({ t: now - i * 1800000, price: p });
    }
    this._save();
    // لقطة دورية كل 5 دقائق حتى يبقى الخط حيّاً
    const t = setInterval(() => { try { this.pushHistory(this.data.config.price, true); this._save(); } catch (_) { console.error('[APX] periodic persistence failed'); } }, 300000);
    if (t.unref) t.unref();
  }

  _load() {
    if (!existsSync(this.file)) return {};
    const data = JSON.parse(readFileSync(this.file, 'utf8'));
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('invalid_apx_store');
    return data; // Corruption must never silently reset existing balances.
  }
  _save() {
    let fd; const temp = this.file + '.' + randomUUID() + '.tmp';
    try {
      const serialized = JSON.stringify(this.data);
      mkdirSync(dirname(this.file), { recursive: true });
      fd = openSync(temp, 'wx', 0o600);
      writeFileSync(fd, serialized); fsyncSync(fd); closeSync(fd); fd = undefined;
      renameSync(temp, this.file);
      this._committed = serialized;
    } catch (e) {
      if (fd !== undefined) { try { closeSync(fd); } catch (_) {} }
      try { unlinkSync(temp); } catch (_) {}
      if (this._committed) {
        this.data = JSON.parse(this._committed);
        this.data.holdings = Object.assign(Object.create(null), this.data.holdings);
      }
      throw new Error('apx_storage_unavailable');
    }
  }
  config() { return { ...this.data.config, asOf:Number(this.data.marketAt||0), marketDataMode:'btc-linked-platform-pricing', historicalBootstrap:'synthetic-or-btc-scaled', executionRoute:'/api/orders/market', settlement:'server-wallet-transaction', pricingAlgorithm:'BTC-relative-exponential-follow-v2', beta:1, simulatedDepth:true }; }
  history(limit = 500) { return this.data.history.slice(-boundedLimit(limit, 500, 5000)).map(r => ({ ...r })); }

  // ---- شموع مركزية: تُخزّن وتتطور على السيرفر فيراها كل المستخدمين نفسها ----
  // الشكل التاريخي مأخوذ من شموع BTC الحقيقية (مُقاسة على سعر APX) فيطلع الرسم مثل شارت BTC تماماً
  _seedSeries(interval) {
    const sec = this.IVSEC[interval] || 900;
    const price = this.data.config.price;
    const ref = (this.data.ref24 > 0) ? this.data.ref24 : price;
    // محاولة البذر من شكل شموع BTC الحقيقية (نفس التناسق مع المدة الزمنية)
    const btc = this._btcKlines ? this._btcKlines(interval) : null;
    if (Array.isArray(btc) && btc.length) {
      const n = btc.length;
      const lastClose = parseFloat(btc[n - 1][4]) || 1;
      const ratio = price / lastClose;
      const bars = [];
      for (let i = 0; i < n; i++) {
        const b = btc[i];
        const o = parseFloat(b[1]) * ratio, hi = parseFloat(b[2]) * ratio, lo = parseFloat(b[3]) * ratio, cl = parseFloat(b[4]) * ratio;
        const vol = (this.data.config.vol / n) * (0.6 + Math.random() * 0.9);
        bars.push([b[0], +o.toFixed(6), +hi.toFixed(6), +lo.toFixed(6), +cl.toFixed(6), +vol.toFixed(2), b[6], +(vol * cl).toFixed(2)]);
      }
      return bars;
    }
    // بديل تركيبي إذا لم تتوفر شموع BTC بعد
    const now = Math.floor(Date.now() / 1000);
    const start = now - (now % sec) - (this.CAP - 1) * sec;
    const amp = price * 0.004;
    const bars = []; let prev = ref;
    for (let i = 0; i < this.CAP; i++) {
      const ot = start + i * sec;
      const frac = i / (this.CAP - 1);
      const mid = ref + (price - ref) * frac + Math.sin(i / 6) * amp * 0.6;
      let cl = mid + (Math.random() - 0.5) * amp * 1.4;
      if (i === this.CAP - 1) cl = price;
      const o = prev;
      const hi = Math.max(o, cl) + Math.random() * amp;
      let lo = Math.min(o, cl) - Math.random() * amp; if (!(lo > 0)) lo = Math.min(o, cl) * 0.999;
      const vol = (this.data.config.vol / this.CAP) * (0.5 + Math.random() * 1.2);
      bars.push([ot * 1000, +o.toFixed(6), +hi.toFixed(6), +lo.toFixed(6), +cl.toFixed(6), +vol.toFixed(2), ot * 1000 + sec * 1000 - 1, +(vol * mid).toFixed(2)]);
      prev = cl;
    }
    return bars;
  }

  // تقديم شموع فاصل زمني واحد: فتح شموع جديدة عند مرور الوقت + تحديث الشمعة الجارية بالسعر الحيّ
  _rollInterval(interval) {
    const sec = this.IVSEC[interval] || 900;
    const bars = this.data.candles[interval];
    if (!Array.isArray(bars) || !bars.length) return;
    const p = this.data.config.price;
    const now = Math.floor(Date.now() / 1000);
    const bucket = now - (now % sec);
    let lastT = Math.floor(bars[bars.length - 1][0] / 1000);
    const vcell = this.data.config.vol / this.CAP;
    if (!Number.isFinite(lastT)) throw new Error('invalid_apx_candles');
    if (lastT < bucket - this.CAP * sec) lastT = bucket - this.CAP * sec;
    while (lastT < bucket) {
      const prevClose = bars[bars.length - 1][4]; lastT += sec;
      bars.push([lastT * 1000, +prevClose.toFixed(6), +prevClose.toFixed(6), +prevClose.toFixed(6), +prevClose.toFixed(6), +vcell.toFixed(2), lastT * 1000 + sec * 1000 - 1, +(vcell * prevClose).toFixed(2)]);
      if (bars.length > this.CAP) bars.shift();
    }
    const cur = bars[bars.length - 1];
    cur[4] = +p.toFixed(6);
    if (p > cur[2]) cur[2] = +p.toFixed(6);
    if (p < cur[3]) cur[3] = +p.toFixed(6);
    if (!(cur[3] > 0)) cur[3] = +(Math.min(cur[1], p) * 0.999).toFixed(6);
  }

  // شموع APX = شموع BTC الحقيقية مقاسة على مستوى سعر APX الحالي → نفس شكل
  // وتذبذب BTC تماماً، وتتحرّك معه لحظياً؛ وعند رفع الأدمن للسعر يرتفع المستوى
  // تدريجياً (لأن cur.price ينتقل تدريجياً) ثم يكمل على حركة BTC.
  _btcScaled(interval) {
    const btc = this._btcKlines ? this._btcKlines(interval) : null;
    if (!Array.isArray(btc) || !btc.length) return null;
    const n = btc.length;
    const lastClose = parseFloat(btc[n - 1][4]) || 1;
    if (!(lastClose > 0)) return null;
    const price = this.data.config.price;
    const ratio = price / lastClose;
    const vcell = (this.data.config.vol || 0) / n;
    const bars = [];
    for (let i = 0; i < n; i++) {
      const b = btc[i];
      let o = parseFloat(b[1]) * ratio, hi = parseFloat(b[2]) * ratio,
          lo = parseFloat(b[3]) * ratio, cl = parseFloat(b[4]) * ratio;
      // آخر شمعة تُغلق على سعر APX الحيّ بالضبط (تطابق الرقم المعروض)
      if (i === n - 1) { cl = price; if (price > hi) hi = price; if (price < lo) lo = price; }
      const vol = vcell * (0.6 + ((i * 2654435761) % 1000) / 1000 * 0.9);
      bars.push([b[0], +o.toFixed(6), +hi.toFixed(6), +lo.toFixed(6), +cl.toFixed(6), +vol.toFixed(2), b[6], +(vol * cl).toFixed(2)]);
    }
    return bars;
  }

  klines(interval, limit = 300) {
    if (!Object.hasOwn(this.IVSEC, interval)) interval = '15m';
    this.data.candlesBtc = this.data.candlesBtc || {};
    // شموع ثابتة محفوظة (سلوك حقيقي مثل باقي العملات):
    // نبذر التاريخ مرة واحدة بشكل BTC، ثم تتجمّد كل شمعة مغلقة وتُحفظ،
    // وتتحرّك فقط الشمعة الجارية بالسعر الحيّ — فلا يرقص التاريخ،
    // ولما يرجع المستخدم يشوف فعلاً وين وصل السعر وكم ارتفع.
    if (!Array.isArray(this.data.candles[interval]) || !this.data.candles[interval].length) {
      this.data.candles[interval] = this._seedSeries(interval);
      this.data.candlesBtc[interval] = true;
      this._save();
    }
    this._rollInterval(interval);
    const now = Date.now();
    if ((now - (this._lastSave || 0)) >= 2000) { this._lastSave = now; this._save(); }
    return this.data.candles[interval].slice(-boundedLimit(limit, 300, this.CAP)).map((b) => b.slice());
  }

  // خطوة زمنية واحدة (يناديها السيرفر كل ~ثانية): السعر ينتقل تدريجياً نحو الهدف + تذبذب طبيعي
  tick(arg) {
    const c = this.data.config;
    // يقبل إمّا {price: btcNow} (سعر BTC اللحظي) أو رقم (خطوة قديمة)
    let btcNow = null, step = 0;
    if (arg && typeof arg === 'object') { btcNow = Number(arg.price); }
    else { return this.config(); }
    if(!validNumber(btcNow)||btcNow<=0)return this.config();
    // تهيئة المرساة إن لزم
    if (this.data.anchorPrice == null || !(this.data.anchorPrice > 0)) {
      this.data.anchorPrice = (this.data.target != null) ? this.data.target : c.price;
    }
    if (validNumber(btcNow) && btcNow > 0) {
      if (this.data.anchorBtc == null || !(this.data.anchorBtc > 0)) this.data.anchorBtc = btcNow;
      this._lastBtc = btcNow;
      // الهدف يتبع BTC تراكمياً من نقطة المرساة → حركة مستمرة بلا توقف
      const tnew = this.data.anchorPrice * (btcNow / this.data.anchorBtc);
      if (validNumber(tnew) && tnew > 0) this.data.target = tnew;
    }
    const tgt = (this.data.target != null && this.data.target > 0) ? this.data.target : c.price;
    // APX target = anchorAPX * (BTC / anchorBTC), beta=1.
    // Time-based smoothing avoids abrupt administrative jumps without creating random prices.
    const nowTick=Date.now(),elapsed=Math.min(3,Math.max(0.05,(nowTick-Number(this.data.marketAt||nowTick-1000))/1000));
    const gain=1-Math.exp(-elapsed/0.8);
    let p = c.price + (tgt - c.price) * gain;
    // BTC-linked reference movement only; no fabricated intratick noise.
    if (!validNumber(p) || p < 0.000001) p = c.price;
    c.price = +p.toFixed(6);this.data.marketAt=Date.now();
    const ref = (this.data.ref24 > 0) ? this.data.ref24 : c.price;
    c.chg = (ref > 0) ? +((c.price / ref - 1) * 100).toFixed(2) : c.chg;
    for (const iv in this.data.candles) this._rollInterval(iv);
    this.pushHistory(c.price, false);
    const now = Date.now();
    if ((now - (this._lastSave || 0)) >= 3000) { this._lastSave = now; this._save(); }
    return this.config();
  }

  pushHistory(price, force) {
    const now = Date.now();
    const last = this.data.history[this.data.history.length - 1];
    const p = Number(price);
    if (!validNumber(p) || p <= 0) throw new Error('bad_price');
    if (!force && last && (now - last.t) < 30000) { return; }
    this.data.history.push({ t: now, price: +p.toFixed(6) });
    if (this.data.history.length > 5000) this.data.history = this.data.history.slice(-5000);
  }

  update(patch = {}) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('bad_patch');
    for (const k of ['price', 'chg', 'vol', 'supply']) if (patch[k] != null && !validNumber(patch[k])) throw new Error('bad_' + k);
    if (patch.price != null && patch.price < 0.000001) throw new Error('bad_price');
    if (patch.chg != null && patch.chg <= -100) throw new Error('bad_chg');
    if (patch.vol != null && patch.vol < 0 || patch.supply != null && patch.supply < 0) throw new Error('bad_config');
    if (patch.enabled != null && typeof patch.enabled !== 'boolean') throw new Error('bad_enabled');
    const c = this.data.config;
    if (patch.vol != null && Number(patch.vol) >= 0) c.vol = Number(patch.vol);
    if (patch.supply != null && Number(patch.supply) >= 0) c.supply = Number(patch.supply);
    if (patch.enabled != null) c.enabled = !!patch.enabled;
    // سعر الأدمن: لا نقفز دفعة واحدة — نضبط الهدف والمرساة وينتقل السعر تدريجياً ثم يتبع BTC من المرساة الجديدة
    if (patch.price != null && Number(patch.price) > 0) {
      this.data.target = Number(patch.price);
      this.data.anchorPrice = Number(patch.price);
      this.data.anchorBtc = (this._lastBtc > 0) ? this._lastBtc : this.data.anchorBtc;
    }
    // إذا حدّد الأدمن نسبة التغيّر يدوياً → اضبط مرجع الافتتاح ليطابقها
    if (patch.chg != null && isFinite(Number(patch.chg))) {
      const base = (this.data.target != null) ? this.data.target : c.price;
      const r = base / (1 + Number(patch.chg) / 100);
      if (r > 0) this.data.ref24 = r;
    }
    this._save();
    return this.config();
  }

  // Disabled: a client request must never mint an APX balance without server settlement.
  trade() { return { ok: false, error: 'server_settlement_required' }; }

  // ---- أرصدة APX لكل مستخدم (مركزية → تظهر بلوحة الأدمن) ----
  getHold(email) { const e = accountKey(email); return Number(this.data.holdings[e] || 0); }
  addHold(email, dq) {
    const e = accountKey(email);
    if (!validNumber(dq)) throw new Error('bad_qty');
    return this.setHold(e, this.getHold(e) + dq);
  }
  setHold(email, qty) {
    const e = accountKey(email);
    if (!validNumber(qty) || qty < 0) throw new Error('bad_qty');
    this.data.holdings[e] = +qty.toFixed(8); this._save(); return this.data.holdings[e];
  }
  holdingsList() {
    const price = this.data.config.price;
    const out = [];
    for (const e in this.data.holdings) {
      const q = +(this.data.holdings[e] || 0);
      if (q > 0) out.push({ email: e, qty: +q.toFixed(8), usdt: +(q * price).toFixed(2) });
    }
    out.sort((a, b) => b.usdt - a.usdt);
    return { price: +price.toFixed(6), items: out };
  }

  // ---- سجل العمليات (Order History) لكل مستخدم ----
  addOrder({ email, side, qty, price, value } = {}) {
    accountKey(email);
    if (!['buy', 'sell'].includes(side) || ![qty, price, value].every(validNumber) || qty <= 0 || price <= 0 || value <= 0) throw new Error('bad_order');
    const o = {
      id: randomUUID(),
      t: Date.now(), email: accountKey(email),
      side: side === 'sell' ? 'sell' : 'buy',
      qty: +(Number(qty) || 0), price: +(Number(price) || 0), value: +(Number(value) || 0),
    };
    this.data.orders.unshift(o);
    if (this.data.orders.length > 5000) this.data.orders = this.data.orders.slice(0, 5000);
    this._save();
    return o;
  }
  orders({ email, limit = 100 } = {}) {
    const e = String(email || '').toLowerCase();
    let list = this.data.orders;
    if (e) list = list.filter((o) => o.email === e);
    return list.slice(0, boundedLimit(limit, 100, 500)).map(o => ({ ...o }));
  }

  notify() { return { ok: false, error: 'server_settlement_required' }; }

  notifications({ unreadOnly = false } = {}) {
    let list = this.data.notifications;
    const unread = list.filter((n) => !n.read).length;
    if (unreadOnly) list = list.filter((n) => !n.read);
    return { items: list.slice(0, 200).map(n => ({ ...n })), unread };
  }

  markRead(ids) {
    if (ids != null && (!Array.isArray(ids) || ids.length > 500 || ids.some(id => typeof id !== 'string'))) throw new Error('bad_notification_ids');
    this.data.notifications.forEach((n) => { if (!ids || ids.indexOf(n.id) >= 0) n.read = true; });
    this._save();
    return { ok: true };
  }
}
