// marketCache.js
// كاش بيانات السوق على السيرفر — مصمّم لتقليل الباندويث مع بقاء الأسعار حيّة.
//
// ثلاث طبقات:
//   1) لقطة كاملة لكل الأزواج  — كل fullMs (افتراضي 10 دقائق) → تغطّي البحث.
//   2) شريحة «ساخنة» دوّارة     — كل hotMs (افتراضي 45 ثانية) → تغيّر 24 ساعة.
//   3) أسعار العملات المطلوبة فعلياً من المتصفحات (demand) — كل watchMs
//      (افتراضي 6 ثوانٍ) عبر /api/v3/ticker/price وهو أصغر رد في Binance
//      (سعر فقط، بلا تفاصيل) → الحركة الحيّة لما يشاهده المستخدم فقط.
//
// الحقول مختصرة: s=الرمز، c=السعر، P=تغيّر24س، q=حجم التداول، h=أعلى، l=أدنى.

import { binanceFetch } from './binanceHosts.js';

function slim(t) {
  return {
    s: t.symbol,
    c: t.lastPrice,
    P: t.priceChangePercent,
    q: t.quoteVolume,
    h: t.highPrice,
    l: t.lowPrice,
  };
}

function volumeOf(o) {
  const v = parseFloat(o.q);
  return isFinite(v) ? v : 0;
}

function qsSymbols(list) {
  return 'symbols=' + encodeURIComponent(JSON.stringify(list));
}

export class MarketCache {
  constructor({ refreshMs, fullMs, hotCount, watchMs, watchLimit } = {}) {
    this.hotMs = Math.max(5000, Number(refreshMs) || 45000);
    this.fullMs = Math.max(3600000, Number(fullMs) || 24 * 60 * 60 * 1000);
    this.hotCount = Math.max(20, Math.min(1000, Number(hotCount) || 150));
    this.watchMs = 10000;
    this.watchLimit = Math.max(1, Math.min(300, Number(watchLimit) || 80));

    this.map = new Map();   // symbol -> { s, c, P, q, h, l }
    this.hot = [];          // أعلى hotPool زوجاً نشاطاً (لتغيّر 24 ساعة)
    this.hotPool = 600;
    this.fixedN = 75;       // أول 75 زوجاً دائماً ضمن الشريحة الساخنة
    this._cur = 0;
    this._watchCur = 0;

    this.freshAt = new Map();
    this.pending = new Map();
    this.required = new Set();
    this.demand = new Map(); // symbol -> آخر وقت طُلب فيه من متصفح
    this.updatedAt = 0;

    this._t1 = null; this._t2 = null; this._t3 = null;
    this._fullBusy = false;
    this._watchBusy = false;
    this._hotBusy = false;
  }

  start() {
    if (this._t1 || this._t2 || this._t3) return;
    if (!this.updatedAt || Date.now() - this.updatedAt >= this.fullMs)
      this.refreshFull().catch((e) => console.warn('[marketCache]', e.message));
    this._t2 = setInterval(
      () => this.refreshFull().catch((e) => console.warn('[marketCache]', e.message)),
      this.fullMs,
    );
    // No rotating hot pool: invisible symbols are not periodically refreshed.
    this._t1 = null;
    this._t3 = setInterval(() => this.refreshWatch().catch(() => {}), this.watchMs);
    for (const t of [this._t1, this._t2, this._t3]) if (t && t.unref) t.unref();
  }

  stop() {
    for (const k of ['_t1', '_t2', '_t3']) {
      if (this[k]) clearInterval(this[k]);
      this[k] = null;
    }
  }

  // ---- 1) اللقطة الكاملة -------------------------------------------------
  async refreshFull() {
    if (this._fullBusy) return;
    this._fullBusy = true;
    try {
      const arr = await binanceFetch('/api/v3/ticker/24hr');
      if (!Array.isArray(arr) || !arr.length) return;
      const next = new Map();
      for (const t of arr) {
        if (!t || !/^[A-Z0-9]{5,20}$/.test(t.symbol || '') || !Number.isFinite(Number(t.lastPrice)) || Number(t.lastPrice) <= 0) continue;
        next.set(t.symbol, slim(t));
      }
      for (const [symbol, at] of this.freshAt) {
        if (Date.now() - at <= 30000 && this.map.has(symbol) && next.has(symbol))
          next.set(symbol, this.map.get(symbol));
      }
      this.map = next;
      this.hot = [...next.values()]
        .filter((o) => volumeOf(o) > 0)
        .sort((a, b) => volumeOf(b) - volumeOf(a))
        .slice(0, Math.max(this.hotPool, this.hotCount))
        .map((o) => o.s);
      this.updatedAt = Date.now();
    } finally {
      this._fullBusy = false;
    }
  }

  // ---- 2) الشريحة الساخنة (تغيّر 24 ساعة والحجم) -------------------------
  async refreshHot() { return this.refreshWatch(); }

  setRequiredSymbols(list) {
    this.required = new Set((list || []).filter(s => this.map.has(s)));
  }

  async refreshSymbols(list) {
    const syms = [...new Set(list || [])].filter(s => this.map.has(s));
    const joins = [];
    const due = [];
    for (const s of syms) {
      if (this.pending.has(s)) joins.push(this.pending.get(s));
      else if (!this.freshAt.has(s) || Date.now() - this.freshAt.get(s) >= 10000) due.push(s);
    }
    for (let i=0; i<due.length; i+=100) {
      const batch = due.slice(i,i+100);
      const p = (async () => {
        const arr = await binanceFetch('/api/v3/ticker/24hr', qsSymbols(batch));
        if (!Array.isArray(arr)) throw new Error('invalid_market_response');
        for (const t of arr) {
          if (batch.includes(t.symbol) && Number(t.lastPrice)>0) {
            this.map.set(t.symbol, slim(t)); this.freshAt.set(t.symbol, Date.now());
          }
        }
      })().finally(() => { for(const s of batch) this.pending.delete(s); });
      for (const s of batch) this.pending.set(s,p);
      joins.push(p);
    }
    await Promise.all(joins);
  }

  // ---- 3) العملات المطلوبة فعلياً (أصغر رد ممكن) -------------------------
  // المتصفح يخبرنا أي عملات ظاهرة على الشاشة، ونسحب لها السعر فقط.
  touch(list) {
    const now = Date.now();
    for (const raw of (Array.isArray(list) ? list.slice(0, 300) : [])) {
      const s = String(raw || '').trim().toUpperCase();
      if (/^[A-Z0-9]{5,20}$/.test(s) && this.map.has(s)) this.demand.set(s, now);
    }
    // تنظيف الطلبات القديمة (ما في متصفح يطلبها من 3 دقائق)
    if (this.demand.size > 400) {
      for (const [k, v] of this.demand) if (now - v > 15000) this.demand.delete(k);
    }
  }

  demandActive() {
    const now = Date.now();
    for (const [k, v] of this.demand) if (now - v > 15000) this.demand.delete(k);
    return this.demand.size;
  }

  async refreshWatch() {
    if (this._watchBusy) return;
    this.demandActive();
    const active = [...new Set([...this.demand.keys(), ...this.required])];
    if (!active.length) return;
    this._watchBusy = true;
    try { await this.refreshSymbols(active); }
    finally { this._watchBusy = false; }
  }

  // ---- قراءة -------------------------------------------------------------
  getAll() {
    return [...this.map.values()].sort((a, b) => volumeOf(b) - volumeOf(a));
  }

  get(symbol) {
    return this.map.get(String(symbol || '').toUpperCase()) || null;
  }

  getMany(list) {
    const out = [];
    for (const raw of list || []) {
      const e = this.get(raw);
      if (e) out.push(e);
    }
    return out;
  }

  // توافق مع الكود القديم
  async refresh() {
    if (!this.map.size) return this.refreshFull();
    return this.refreshHot();
  }
}
