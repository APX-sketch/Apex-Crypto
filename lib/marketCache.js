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
    this.fullMs = Math.max(60000, Number(fullMs) || 10 * 60 * 1000);
    this.hotCount = Math.max(20, Math.min(1000, Number(hotCount) || 150));
    this.watchMs = Math.max(2000, Number(watchMs) || 6000);
    this.watchLimit = Math.max(1, Math.min(300, Number(watchLimit) || 80));

    this.map = new Map();   // symbol -> { s, c, P, q, h, l }
    this.hot = [];          // أعلى hotPool زوجاً نشاطاً (لتغيّر 24 ساعة)
    this.hotPool = 600;
    this.fixedN = 75;       // أول 75 زوجاً دائماً ضمن الشريحة الساخنة
    this._cur = 0;
    this._watchCur = 0;

    this.demand = new Map(); // symbol -> آخر وقت طُلب فيه من متصفح
    this.updatedAt = 0;

    this._t1 = null; this._t2 = null; this._t3 = null;
    this._fullBusy = false;
    this._watchBusy = false;
    this._hotBusy = false;
  }

  start() {
    if (this._t1 || this._t2 || this._t3) return;
    this.refreshFull().catch((e) => console.warn('[marketCache]', e.message));
    this._t2 = setInterval(
      () => this.refreshFull().catch((e) => console.warn('[marketCache]', e.message)),
      this.fullMs,
    );
    this._t1 = setInterval(() => this.refreshHot().catch(() => {}), this.hotMs);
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
  async refreshHot() {
    if (this._hotBusy || !this.map.size) return;
    this._hotBusy = true;
    try {
      const fixed = this.hot.slice(0, Math.min(this.fixedN, this.hotCount));
      const rest = this.hot.slice(this.fixedN);
      const need = Math.max(0, this.hotCount - fixed.length);
      const syms = fixed.slice();
      if (rest.length && need > 0) {
        for (let i = 0; i < need; i++) syms.push(rest[(this._cur + i) % rest.length]);
        this._cur = (this._cur + need) % rest.length;
      }
      if (!syms.length) return;
      const arr = await binanceFetch('/api/v3/ticker/24hr', qsSymbols(syms));
      if (!Array.isArray(arr) || !arr.length) return;
      for (const t of arr) {
        if (t && /^[A-Z0-9]{5,20}$/.test(t.symbol || '') && Number.isFinite(Number(t.lastPrice)) && Number(t.lastPrice) > 0) this.map.set(t.symbol, slim(t));
      }
      this.updatedAt = Date.now();
    } finally {
      this._hotBusy = false;
    }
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
      for (const [k, v] of this.demand) if (now - v > 180000) this.demand.delete(k);
    }
  }

  demandActive() {
    const now = Date.now();
    for (const [k, v] of this.demand) if (now - v > 180000) this.demand.delete(k);
    return this.demand.size;
  }

  async refreshWatch() {
    if (this._watchBusy) return;
    if (!this.demandActive()) return;            // ما في حد فاتح صفحة → صفر طلبات
    this._watchBusy = true;
    try {
      const active = [...this.demand.keys()];
      const count = Math.min(this.watchLimit, active.length);
      const syms = Array.from({length: count}, (_, i) => active[(this._watchCur + i) % active.length]);
      this._watchCur = (this._watchCur + count) % active.length;
      if (!syms.length) return;
      const arr = await binanceFetch('/api/v3/ticker/price', qsSymbols(syms));
      if (!Array.isArray(arr)) return;
      for (const t of arr) {
        const e = this.map.get(t && t.symbol);
        if (e && Number.isFinite(Number(t.price)) && Number(t.price) > 0) e.c = t.price;
      }
    } finally {
      this._watchBusy = false;
    }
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
