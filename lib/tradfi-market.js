// TradFi market data: shared Binance cache only. No per-user upstream calls.
const INTERVALS = new Set(['15m', '1h', '4h', '1d']);
const ASSETS = [
  ['AAPL', 'Apple Inc.', 'أبل', 'stock', '#8e8e93'],
  ['MSFT', 'Microsoft Corp.', 'مايكروسوفت', 'stock', '#2f80ed'],
  ['NVDA', 'NVIDIA Corp.', 'إنفيديا', 'stock', '#76b900'],
  ['TSLA', 'Tesla Inc.', 'تسلا', 'stock', '#e82127'],
  ['AMZN', 'Amazon.com', 'أمازون', 'stock', '#ff9900'],
  ['GOOGL', 'Alphabet Inc.', 'ألفابت', 'stock', '#4285f4'],
  ['META', 'Meta Platforms', 'ميتا', 'stock', '#0866ff'],
  ['NFLX', 'Netflix Inc.', 'نتفليكس', 'stock', '#e50914'],
  ['AMD', 'Advanced Micro Devices', 'AMD', 'stock', '#ed1c24'],
  ['INTC', 'Intel Corp.', 'إنتل', 'stock', '#0071c5'],
  ['COIN', 'Coinbase Global', 'كوينبيز', 'stock', '#0052ff'],
  ['MSTR', 'MicroStrategy', 'مايكروستراتيجي', 'stock', '#f7931a'],
  ['PLTR', 'Palantir Technologies', 'بالانتير', 'stock', '#101113'],
  ['BABA', 'Alibaba Group', 'علي بابا', 'stock', '#ff6a00'],
  ['JPM', 'JPMorgan Chase', 'جي بي مورغان', 'stock', '#1a3e6f'],
  ['V', 'Visa Inc.', 'فيزا', 'stock', '#1a1f71'],
  ['DIS', 'Walt Disney', 'ديزني', 'stock', '#113ccf'],
  ['UBER', 'Uber Technologies', 'أوبر', 'stock', '#000000'],
  ['SPY', 'SPDR S&P 500 ETF', 'صندوق S&P 500', 'etf', '#2e7d32'],
  ['QQQ', 'Invesco QQQ Trust', 'صندوق ناسداك', 'etf', '#6a1b9a'],
  ['IWM', 'iShares Russell 2000', 'صندوق راسل', 'etf', '#455a64'],
];
const cleanSymbol = v => (/^[A-Z0-9]{4,20}$/.test(String(v || '')) ? String(v) : '');
const num = v => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

export class TradFiMarket {
  constructor({ exists, quote, quoteMany, klines, logger = console, quoteTtlMs = 5000, candleTtlMs = 60000, maxCandleCache = 120 }) {
    this.exists = exists; this.quote = quote; this.quoteMany = quoteMany; this.klines = klines;
    this.log = logger; this.quoteTtlMs = quoteTtlMs; this.candleTtlMs = candleTtlMs; this.maxCandleCache = maxCandleCache;
    this.assets = ASSETS.map(([ticker, name, nameAr, category, color]) => ({ ticker, name, nameAr, category, color, symbols: [ticker + 'BUSDT', ticker + 'USDT'] }));
    this.resolved = null; this.resolvedAt = 0; this.quotes = new Map(); this.candles = new Map();
    this.stats = { quoteRequests: 0, quoteUpstream: 0, candleRequests: 0, candleUpstream: 0, candleCacheHits: 0, resolvedAssets: 0, lastResolveAt: 0 };
  }
  // Catalog resolution uses the already-loaded exchange map; no extra REST call.
  async resolve(force = false) {
    if (!force && this.resolved && Date.now() - this.resolvedAt < 600000) return this.resolved;
    const out = [];
    for (const a of this.assets) {
      let symbol = '';
      for (const s of a.symbols) { try { if (await this.exists(s)) { symbol = s; break; } } catch (_) {} }
      if (symbol) out.push({ ...a, symbol, currency: symbol.endsWith('BUSDT') ? 'bStock' : 'stock' });
    }
    this.resolved = out; this.resolvedAt = Date.now(); this.stats.resolvedAssets = out.length; this.stats.lastResolveAt = this.resolvedAt;
    return out;
  }
  async asset(ticker) {
    const t = String(ticker || '').toUpperCase();
    if (!/^[A-Z.]{1,10}$/.test(t)) throw Error('bad_asset');
    const found = (await this.resolve()).find(a => a.ticker === t);
    if (!found) throw Error('asset_unavailable');
    return found;
  }
  async quotesFor(tickers) {
    const list = await this.resolve();
    const wanted = tickers && tickers.length ? list.filter(a => tickers.includes(a.ticker)) : list;
    if (!wanted.length) return [];
    const now = Date.now();
    const fresh = wanted.every(a => this.quotes.has(a.ticker) && now - this.quotes.get(a.ticker).at < this.quoteTtlMs);
    if (!fresh) {
      this.stats.quoteRequests++;
      const symbols = wanted.map(a => a.symbol);
      try {
        let rows;
        if (typeof this.quoteMany === 'function') rows = await this.quoteMany(symbols);
        else rows = await Promise.all(symbols.map(s => this.quote(s)));
        this.stats.quoteUpstream++;
        const bySymbol = new Map((Array.isArray(rows) ? rows : []).filter(Boolean).map(r => [String(r.symbol || r.s), r]));
        for (const a of wanted) {
          const r = bySymbol.get(a.symbol);
          if (!r) { this.quotes.set(a.ticker, { ticker: a.ticker, price: null, changePct: null, at: now, status: 'unavailable' }); continue; }
          const price = num(r.price ?? r.lastPrice ?? r.c);
          const changePct = Number(r.changePct ?? r.priceChangePercent ?? r.P);
          this.quotes.set(a.ticker, { ticker: a.ticker, symbol: a.symbol, price: price > 0 ? price : null, changePct: Number.isFinite(changePct) ? changePct : null, high: num(r.high ?? r.highPrice ?? r.h), low: num(r.low ?? r.lowPrice ?? r.l), quoteVolume: num(r.quoteVolume ?? r.q), at: now, status: price > 0 ? 'ok' : 'unavailable' });
        }
      } catch (e) {
        this.log.warn?.('[tradfi-quotes]', e.message);
        for (const a of wanted) if (!this.quotes.has(a.ticker)) this.quotes.set(a.ticker, { ticker: a.ticker, price: null, changePct: null, at: now, status: 'unavailable' });
      }
    }
    return wanted.map(a => ({ ...a, ...this.quotes.get(a.ticker) }));
  }
  async candlesFor(ticker, interval, { endTime, limit = 500 } = {}) {
    if (!INTERVALS.has(interval)) throw Error('bad_interval');
    const lim = Math.min(500, Math.max(50, Math.floor(Number(limit) || 500)));
    const a = await this.asset(ticker);
    const end = Number.isFinite(Number(endTime)) && Number(endTime) > 0 ? Math.floor(Number(endTime)) : 0;
    // Bucket cache key by minute so repeated pans do not refetch the same page.
    const key = a.symbol + '|' + interval + '|' + (end ? Math.floor(end / 60000) : 'head') + '|' + lim;
    const hit = this.candles.get(key);
    if (hit && Date.now() - hit.at < this.candleTtlMs) { this.stats.candleCacheHits++; return { ...hit.data, cached: true }; }
    this.stats.candleRequests++;
    const rows = await this.klines(a.symbol, interval, lim, end || undefined);
    this.stats.candleUpstream++;
    if (!Array.isArray(rows) || !rows.length) {
      if (end) return { asset: a.ticker, interval, limit: lim, rows: [], hasMore: false, nextEndTime: null, cached: false };
      throw Error('candles_unavailable');
    }
    const out = [];
    let prev = 0;
    for (const r of rows) {
      if (!Array.isArray(r) || r.length < 6) continue;
      const t = Number(r[0]), o = num(r[1]), h = num(r[2]), l = num(r[3]), c = num(r[4]), v = num(r[5]);
      if (!(t > 0) || !(o > 0) || !(h > 0) || !(l > 0) || !(c > 0)) continue;
      if (prev && t <= prev) continue;
      prev = t; out.push({ t, o, h, l, c, v });
    }
    out.sort((x, y) => x.t - y.t);
    const hasMore = out.length >= lim;
    const data = { asset: a.ticker, symbol: a.symbol, interval, limit: lim, rows: out, hasMore, nextEndTime: hasMore && out.length ? out[0].t - 1 : null, cached: false };
    this.candles.set(key, { at: Date.now(), data });
    if (this.candles.size > this.maxCandleCache) this.candles.delete(this.candles.keys().next().value);
    return data;
  }
}
