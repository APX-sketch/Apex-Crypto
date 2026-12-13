// priceCache.js
// Polls Binance public market-data endpoints on the SERVER side and keeps an
// in-memory cache. Clients read from THIS cache (our server), never directly
// from Binance — so all end-user traffic hits us, not Binance. This is the
// standard way to avoid rate-limit bans: one request every REFRESH_MS from us,
// instead of thousands of requests from every user.

import { EventEmitter } from 'node:events';
import { binanceFetch } from './binanceHosts.js';

export class PriceCache extends EventEmitter {
  constructor({ symbols, refreshMs, alertThreshold, alertSymbols, fetchData }) {
    super();
    this.symbols = symbols;
    this.fetchData = typeof fetchData === "function" ? fetchData : null;
    this._stats = { refreshes:0, upstreamRequests:0, errors:0 };
    this.refreshMs = refreshMs;
    this.alertThreshold = alertThreshold;
    this.alertSymbols = new Set(alertSymbols);
    this.cache = new Map();      // symbol -> { symbol, price, changePct24h, high, low, volume, updatedAt }
    this.alerts = [];            // recent alerts (max 100)
    this._lastAlerted = new Map();
    this._timer = null;
    this._busy = false;
  }

  start() {
    if (this._timer) return;
    this.refresh().catch(() => {});
    this._timer = setInterval(() => this.refresh().catch(() => {}), this.refreshMs);
    // Do not keep the event loop alive solely for the timer.
    if (this._timer.unref) this._timer.unref();
  }

  stop() {
    if (this._timer) clearInterval(this._timer);
    this._timer = null;
  }

  async refresh(options) {
    if (this._busy) return;
    this._busy = true;
    try {
    // Binance accepts a JSON array of symbols via the `symbols` query param.
    const symbolsParam = encodeURIComponent(JSON.stringify(this.symbols));

    let data;
    try {
      // data-api.binance.vision first (cloud-IP safe), then api hosts fallback.
      this._stats.refreshes++;
      if(this.fetchData) data = await this.fetchData(this.symbols, options);
      else { this._stats.upstreamRequests++; data = await binanceFetch('/api/v3/ticker/24hr', 'symbols=' + symbolsParam); }
    } catch (e) {
      this._stats.errors++;
      if (this.listenerCount('error') > 0) this.emit('error', e);
      return;
    }
    const list = Array.isArray(data) ? data : [data];
    const now = Date.now();

    for (const t of list) {
      if (!t || !this.symbols.includes(t.symbol) || !Number.isFinite(Number(t.lastPrice)) || Number(t.lastPrice) <= 0) continue;
      const entry = {
        symbol: t.symbol,
        price: Number(t.lastPrice),
        changePct24h: Number(t.priceChangePercent),
        high: Number(t.highPrice),
        low: Number(t.lowPrice),
        volume: Number(t.volume),
        updatedAt: Number(t.updatedAt) > 0 ? Number(t.updatedAt) : (this.fetchData ? 0 : now),
      };
      this.cache.set(t.symbol, entry);
      this._maybeAlert(entry);
    }
    this.emit('update', this.getAll());
    } finally { this._busy = false; }
  }

  _maybeAlert(entry) {
    if (!this.alertSymbols.has(entry.symbol)) return;
    if (Math.abs(entry.changePct24h) < this.alertThreshold) return;

    // Avoid spamming: only re-alert if the rounded percent changed.
    const key = `${entry.symbol}:${Math.round(entry.changePct24h)}`;
    if (this._lastAlerted.get(entry.symbol) === key) return;
    this._lastAlerted.set(entry.symbol, key);

    const alert = {
      symbol: entry.symbol,
      changePct24h: entry.changePct24h,
      price: entry.price,
      direction: entry.changePct24h >= 0 ? 'up' : 'down',
      threshold: this.alertThreshold,
      at: entry.updatedAt,
    };
    this.alerts.unshift(alert);
    if (this.alerts.length > 100) this.alerts.pop();
    this.emit('alert', alert);
  }

  stats() { return {...this._stats,cachedSymbols:this.cache.size,sharedFeed:!!this.fetchData,refreshMs:this.refreshMs}; }

  get(symbol) {
    return this.cache.get(symbol) || null;
  }

  getAll() {
    return Array.from(this.cache.values());
  }

  getAlerts() {
    return this.alerts;
  }
}
