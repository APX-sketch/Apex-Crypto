/* ============================================================
   Traditional markets (Binance bStocks): catalog, quotes and candles.

   Consumption model — everything is cached and shared between users:
   · Catalog: ONE 680KB request every 12h, persisted to disk across restarts.
   · Quotes : ONE request per 50 visible symbols per 12s (coalesced).
   · Candles: only for the symbol a user actually opens, 500 bars per call,
              older pages are fetched on demand with endTime.
   No background polling, no per-user upstream traffic, no writes.
   ============================================================ */
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';

const BAPI = 'https://www.binance.com/bapi/asset/v2/public/asset-service/product/get-products';
const DATA_HOSTS = ['https://data-api.binance.vision', 'https://api.binance.com'];
const INTERVALS = new Set(['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '8h', '12h', '1d', '3d', '1w']);
const MAX_BARS = 500;            // hard cap per request (client pages backwards)
const MAX_SYMBOLS = 50;          // hard cap per quote request
const MARKET = { US: 'us', HK: 'hk' };

function withTimeout(ms) {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), ms);
  return { signal: c.signal, done: () => clearTimeout(t) };
}

async function fetchJson(fetchImpl, url, timeoutMs = 12000) {
  const guard = withTimeout(timeoutMs);
  try {
    const res = await fetchImpl(url, {
      signal: guard.signal,
      headers: { accept: 'application/json', 'user-agent': 'ApexMarket/1.0' },
    });
    if (!res.ok) throw new Error('upstream_' + res.status);
    return await res.json();
  } finally { guard.done(); }
}

async function fetchData(fetchImpl, pathQuery) {
  let lastError;
  for (const host of DATA_HOSTS) {
    try { return await fetchJson(fetchImpl, host + pathQuery); }
    catch (e) { lastError = e; }
  }
  throw lastError || new Error('upstream_unavailable');
}

/* ---------- catalog ---------- */
function classify(item) {
  const raw = String(item.b || '');
  const name = String(item.an || '');
  const hk = /-\s*HK\s*(\d{1,5})/i.exec(name);
  const code = raw.replace(/B$/, '') || raw;
  if (!/^[A-Z0-9.]{1,12}$/.test(code)) return null;
  return {
    symbol: String(item.s || ''),
    code,
    name: name.replace(/\s*\(bStocks\)\s*/i, '').trim() || code,
    market: hk ? MARKET.HK : MARKET.US,
    hkCode: hk ? hk[1].padStart(5, '0') : '',
    volume: Number(item.qv) || 0,
  };
}

/* ---------- ترتيب "الأشهر أولاً" ---------- */
/* قائمة مرتّبة يدوياً لأشهر الأسهم (الشركات الكبرى ثم الأقل شهرة)، وما بعدها
   يُرتّب بحسب حجم التداول. لإضافة رمز أو تغيير مكانه: حرّكه بهذه القائمة فقط. */
const FAME_US = [
  'NVDA', 'MSFT', 'AAPL', 'AMZN', 'GOOGL', 'META', 'AVGO', 'TSLA',
  'JPM', 'V', 'MA', 'ORCL', 'NFLX', 'AMD', 'COST', 'WMT',
  'PG', 'JNJ', 'HD', 'KO', 'PEP', 'ABBV', 'BAC', 'CRM',
  'DIS', 'CSCO', 'ADBE', 'INTC', 'QCOM', 'TXN', 'MU', 'PLTR',
  'UBER', 'ABNB', 'SHOP', 'COIN', 'MSTR', 'HOOD', 'SOFI', 'RIVN',
  'LCID', 'NIO', 'BABA', 'PFE', 'MRK', 'XOM', 'CVX', 'BA',
  'GE', 'F', 'GM', 'T', 'VZ', 'WFC', 'GS', 'MS',
  'C', 'AXP', 'SBUX', 'MCD', 'NKE', 'PYPL', 'SNOW', 'ARM',
  'SMCI', 'IONQ', 'RKLB', 'SPY', 'QQQ', 'SOXL', 'SNDK', 'SOXS',
];
const FAME_HK = ['0700', '9988', '3690', '1810', '0005', '1299', '0939', '2318',
  '9618', '9888', '1024', '1211', '0388', '0941', '2015', '9866'];

function fameRank(item) {
  const list = item.market === MARKET.HK ? FAME_HK : FAME_US;
  const i = list.indexOf(item.code);
  return i < 0 ? list.length : i;
}

function parseCatalog(payload) {
  const rows = Array.isArray(payload) ? payload : (payload && Array.isArray(payload.data) ? payload.data : null);
  if (!rows) throw new Error('invalid_catalog');
  const seen = new Set();
  const items = [];
  for (const row of rows) {
    if (!Array.isArray(row.tags) || !row.tags.includes('bStocks')) continue;
    if (String(row.st || 'TRADING') !== 'TRADING') continue;
    const entry = classify(row);
    if (!entry || !/^[A-Z0-9]{3,20}USDT$/.test(entry.symbol) || seen.has(entry.symbol)) continue;
    seen.add(entry.symbol);
    items.push(entry);
  }
  if (!items.length) throw new Error('empty_catalog');
  items.sort((a, b) => fameRank(a) - fameRank(b) || b.volume - a.volume || a.code.localeCompare(b.code));
  return items.map((item, index) => ({ ...item, rank: index + 1, volume: undefined }));
}

const CATALOG_ORDER = 2;   // ارجع لهذا السطر لو غيّرت ترتيب FAME_US/FAME_HK

function writeJsonAtomic(file, value) {
  try {
    mkdirSync(dirname(file), { recursive: true });
  } catch (e) { /* directory already exists */ }
  const tmp = file + '.tmp-' + process.pid;
  writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
  try { renameSync(tmp, file); } catch (e) { writeFileSync(file, JSON.stringify(value), { mode: 0o600 }); }
}

/* ---------- module ---------- */
export function installStocksMarket({
  app,
  requireUser,
  dataDir,
  fetchImpl = globalThis.fetch,
  catalogTtlMs = 12 * 3600 * 1000,
  quoteTtlMs = 12000,
  klineTtlMs = 60000,
  log = console,
} = {}) {
  if (typeof app?.get !== 'function') throw new Error('app_required');
  if (typeof requireUser !== 'function') throw new Error('requireUser_required');
  if (typeof fetchImpl !== 'function') throw new Error('fetch_required');

  const baseDir = dataDir || join(process.cwd(), 'data');
  const catalogFile = join(baseDir, 'stocks-catalog.json');
  const logoDir = join(baseDir, 'stock-logos');
  let catalog = { at: 0, items: [] };
  let catalogFlight = null;

  const quotes = new Map();          // symbol -> {price, changePct, high, low, volume, quoteVolume, at}
  const quoteFlights = new Map();    // chunkKey -> promise
  const candles = new Map();         // key -> {at, bars}
  const logos = new Map();           // code -> {at, buf, type}
  const logoFlights = new Map();     // code -> promise
  const candleFlights = new Map();
  const stats = { catalogFetches: 0, quoteRequests: 0, candleRequests: 0, errors: 0, bytes: 0 };

  function readDisk() {
    try {
      if (!existsSync(catalogFile)) return null;
      const parsed = JSON.parse(readFileSync(catalogFile, 'utf8'));
      if (parsed && parsed.order !== CATALOG_ORDER) return null;   // ترتيب قديم: أعِد البناء
      if (parsed && Array.isArray(parsed.items) && parsed.items.length) return parsed;
    } catch (e) { /* corrupt cache is ignored */ }
    return null;
  }

  async function refreshCatalog() {
    if (catalogFlight) return catalogFlight;
    catalogFlight = (async () => {
      stats.catalogFetches++;
      const payload = await fetchJson(fetchImpl, BAPI, 20000);
      const items = parseCatalog(payload);
      catalog = { at: Date.now(), order: CATALOG_ORDER, items };
      writeJsonAtomic(catalogFile, catalog);
      return catalog;
    })().catch((error) => {
      stats.errors++;
      log.warn?.('[stocks] catalog refresh failed:', error.message);
      if (catalog.items.length) return catalog;
      throw error;
    }).finally(() => { catalogFlight = null; });
    return catalogFlight;
  }

  async function getCatalog() {
    if (catalog.items.length && Date.now() - catalog.at < catalogTtlMs) return catalog;
    if (!catalog.items.length) {
      const disk = readDisk();
      if (disk) catalog = disk;
    }
    if (catalog.items.length && Date.now() - catalog.at < catalogTtlMs) return catalog;
    try { return await refreshCatalog(); }
    catch (e) {
      if (catalog.items.length) return catalog;   // serve stale rather than fail
      throw e;
    }
  }

  /* ---------- quotes ---------- */
  function fresh(symbol) {
    const row = quotes.get(symbol);
    return row && Date.now() - row.at < quoteTtlMs ? row : null;
  }

  async function loadQuoteChunk(chunk) {
    const key = chunk.join(',');
    if (quoteFlights.has(key)) return quoteFlights.get(key);
    const work = (async () => {
      stats.quoteRequests++;
      const query = '/api/v3/ticker/24hr?symbols=' + encodeURIComponent(JSON.stringify(chunk));
      const data = await fetchData(fetchImpl, query);
      const list = Array.isArray(data) ? data : [data];
      const at = Date.now();
      for (const row of list) {
        const symbol = String(row?.symbol || '');
        const price = Number(row?.lastPrice);
        if (!chunk.includes(symbol) || !Number.isFinite(price) || price <= 0) continue;
        quotes.set(symbol, {
          price,
          changePct: Number(row.priceChangePercent) || 0,
          high: Number(row.highPrice) || price,
          low: Number(row.lowPrice) || price,
          volume: Number(row.volume) || 0,
          quoteVolume: Number(row.quoteVolume) || 0,
          at,
        });
      }
      return true;
    })().catch((error) => { stats.errors++; throw error; }).finally(() => quoteFlights.delete(key));
    quoteFlights.set(key, work);
    return work;
  }

  async function getQuotes(symbols) {
    const need = [];
    for (const symbol of symbols) {
      if (fresh(symbol)) continue;
      need.push(symbol);
    }
    // Group by pending chunk so concurrent page views share one upstream call.
    const chunks = [];
    for (let i = 0; i < need.length; i += MAX_SYMBOLS) chunks.push(need.slice(i, i + MAX_SYMBOLS));
    await Promise.allSettled(chunks.map(loadQuoteChunk));
    const out = {};
    const now = Date.now();
    for (const symbol of symbols) {
      const row = quotes.get(symbol);
      // `stale` lets the page dim a price it could not revalidate instead of hiding it.
      if (row) out[symbol] = { ...row, stale: now - row.at > quoteTtlMs };
    }
    return { rows: out, covered: Object.keys(out).length, requested: symbols.length };
  }

  /* ---------- candles ---------- */
  async function getCandles(symbol, interval, limit, endTime) {
    const key = [symbol, interval, limit, endTime ?? 'latest'].join('|');
    const hit = candles.get(key);
    if (hit && Date.now() - hit.at < klineTtlMs) return hit.bars;
    if (candleFlights.has(key)) return candleFlights.get(key);
    const work = (async () => {
      stats.candleRequests++;
      const query = '/api/v3/klines?symbol=' + encodeURIComponent(symbol) + '&interval=' + encodeURIComponent(interval) +
        '&limit=' + limit + (endTime != null ? '&endTime=' + encodeURIComponent(endTime) : '');
      const raw = await fetchData(fetchImpl, query);
      if (!Array.isArray(raw)) throw new Error('invalid_candles');
      const bars = [];
      for (const bar of raw) {
        if (!Array.isArray(bar) || bar.length < 6) continue;
        const [t, o, h, l, c, v] = bar.map(Number);
        if (![t, o, h, l, c].every(Number.isFinite) || h < Math.max(o, c) || l > Math.min(o, c)) continue;
        bars.push([t, o, h, l, c, Number.isFinite(v) ? v : 0]);
      }
      bars.sort((a, b) => a[0] - b[0]);
      if (candles.size > 96) candles.delete(candles.keys().next().value);
      candles.set(key, { at: Date.now(), bars });
      return bars;
    })().catch((error) => { stats.errors++; throw error; }).finally(() => candleFlights.delete(key));
    candleFlights.set(key, work);
    return work;
  }

  /* ---------- شعارات الشركات ---------- */
  /* تُجلب مرة واحدة للرمز وتُخزَّن على القرص؛ بعدها تُخدَم من الذاكرة/القرص
     بلا أي طلب خارجي. الرمز غير المتوفر يبقى 404 (الواجهة تعرض الحرف الأول). */
  /* مصدران للشعار: الأول يغطي الأسهم وETF وهونغ كونغ، والثاني احتياطي مجاني.
     أول صورة صالحة تُخزَّن على القرص، فبعدها صفر طلبات خارجية. */
  const LOGO_UPSTREAMS = [
    (code) => 'https://financialmodelingprep.com/image-stock/' + encodeURIComponent(code) + '.png',
    (code) => 'https://cdn.jsdelivr.net/gh/nvstly/icons@main/ticker_icons/' + encodeURIComponent(code.replace(/\.HK$/, '')) + '.png',
  ];
  const logoFile = (code) => join(logoDir, code.replace(/[^A-Z0-9.\-]/g, '') + '.png');

  async function fetchLogo(code) {
    for (const build of LOGO_UPSTREAMS) {
      const guard = withTimeout(8000);
      try {
        const res = await fetchImpl(build(code), {
          signal: guard.signal,
          headers: { accept: 'image/png,image/*;q=0.8', 'user-agent': 'ApexMarket/1.0' },
        });
        if (!res.ok) throw new Error('logo_' + res.status);
        const type = String(res.headers.get('content-type') || 'image/png').split(';')[0];
        if (!type.startsWith('image/')) throw new Error('logo_not_image');
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length < 200 || buf.length > 400000) throw new Error('logo_bad_size');
        try { mkdirSync(logoDir, { recursive: true }); writeFileSync(logoFile(code), buf); } catch (_) { }
        const row = { at: Date.now(), buf, type };
        logos.set(code, row);
        return row;
      } catch (_) { /* نجرّب المصدر التالي */ }
      finally { guard.done(); }
    }
    return null;
  }

  async function getLogo(candidates) {
    for (const code of candidates) {
      const hit = logos.get(code);
      if (hit && Date.now() - hit.at < 30 * 24 * 3600 * 1000) return hit;
      try {
        if (existsSync(logoFile(code))) {
          const buf = readFileSync(logoFile(code));
          if (buf.length > 200) {
            const row = { at: Date.now(), buf, type: 'image/png' };
            logos.set(code, row);
            return row;
          }
        }
      } catch (_) { }
      if (logoFlights.has(code)) {
        const shared = await logoFlights.get(code).catch(() => null);
        if (shared) return shared;
        continue;
      }
      const work = fetchLogo(code).finally(() => logoFlights.delete(code));
      logoFlights.set(code, work);
      try { return await work; } catch (_) { }
    }
    return null;
  }

  /* ---------- routes ---------- */
  /* قراءة سوق عامة فقط: الكتالوج والأسعار والشموع لا تحتوي أي بيانات حساب،
     لذلك تُعرض للزائر مثل بقية صفحة الأسواق (مواقع الأسهم العامة).
     مسار /status التشخيصي يبقى خلف تسجيل الدخول. */
  const noStore = (res, seconds = 0) => res.setHeader('Cache-Control', seconds ? 'private, max-age=' + seconds : 'no-store');

  app.get('/api/stocks/catalog', async (req, res) => {
    try {
      const market = String(req.query.market || 'all').toLowerCase();
      if (!['all', MARKET.US, MARKET.HK].includes(market)) return res.status(400).json({ ok: false, error: 'bad_market' });
      const query = String(req.query.q || '').trim().toLowerCase().slice(0, 40);
      const offset = Math.max(0, Math.min(100000, parseInt(req.query.offset, 10) || 0));
      const limit = Math.max(1, Math.min(100, parseInt(req.query.limit, 10) || 50));
      const data = await getCatalog();
      const us = data.items.filter((x) => x.market === MARKET.US).length;
      const hk = data.items.length - us;
      let rows = data.items;
      if (market !== 'all') rows = rows.filter((x) => x.market === market);
      if (query) rows = rows.filter((x) => x.code.toLowerCase().includes(query) || x.name.toLowerCase().includes(query) || x.symbol.toLowerCase().includes(query));
      noStore(res, 60);
      res.json({
        ok: true, total: rows.length, offset, limit, counts: { all: data.items.length, us, hk },
        asOf: data.at, items: rows.slice(offset, offset + limit).map(({ symbol, code, name, market: m, hkCode, rank }) => ({ symbol, code, name, market: m, hkCode, rank })),
      });
    } catch (e) {
      log.warn?.('[stocks] catalog route:', e.message);
      res.status(503).json({ ok: false, error: 'market_unavailable' });
    }
  });

  app.get('/api/stocks/quotes', async (req, res) => {
    const raw = String(req.query.symbols || '').split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
    if (!raw.length || raw.length > MAX_SYMBOLS) return res.status(400).json({ ok: false, error: 'bad_symbols' });
    try {
      const data = await getCatalog();
      const allowed = new Set(data.items.map((x) => x.symbol));
      const symbols = raw.filter((s) => allowed.has(s));
      if (!symbols.length) return res.status(400).json({ ok: false, error: 'unknown_symbol' });
      const { rows, covered } = await getQuotes(symbols);
      if (!covered) return res.status(503).json({ ok: false, error: 'quotes_unavailable' });
      noStore(res, 5);
      res.json({ ok: true, asOf: Date.now(), partial: covered < symbols.length, quotes: rows });
    } catch (e) {
      res.status(503).json({ ok: false, error: 'quotes_unavailable' });
    }
  });

  app.get('/api/stocks/klines', async (req, res) => {
    const symbol = String(req.query.symbol || '').toUpperCase();
    const interval = String(req.query.interval || '1h');
    const limit = Math.max(1, Math.min(MAX_BARS, parseInt(req.query.limit, 10) || MAX_BARS));
    const endTime = req.query.endTime != null && req.query.endTime !== '' ? Number(req.query.endTime) : null;
    if (!/^[A-Z0-9]{3,20}$/.test(symbol)) return res.status(400).json({ ok: false, error: 'bad_symbol' });
    if (!INTERVALS.has(interval)) return res.status(400).json({ ok: false, error: 'bad_interval' });
    if (endTime != null && (!Number.isFinite(endTime) || endTime <= 0)) return res.status(400).json({ ok: false, error: 'bad_end_time' });
    try {
      const data = await getCatalog();
      if (!data.items.some((x) => x.symbol === symbol)) return res.status(404).json({ ok: false, error: 'unknown_symbol' });
      const bars = await getCandles(symbol, interval, limit, endTime);
      res.setHeader('Cache-Control', 'private, max-age=15');
      res.json({ ok: true, symbol, interval, bars, more: bars.length >= limit });
    } catch (e) {
      res.status(503).json({ ok: false, error: 'candles_unavailable' });
    }
  });

  app.get('/api/stocks/logo', async (req, res) => {
    const raw = String(req.query.code || '').toUpperCase().replace(/[^A-Z0-9.]/g, '').slice(0, 12);
    if (!raw) return res.status(400).json({ ok: false, error: 'bad_code' });
    const hk = String(req.query.market || '').toLowerCase() === 'hk';
    const candidates = hk
      ? [raw + '.HK', raw.replace(/^0+/, '') + '.HK'].filter((v, i, a) => a.indexOf(v) === i)
      : [raw];
    try {
      const hit = await getLogo(candidates);
      if (!hit) return res.status(404).json({ ok: false, error: 'no_logo' });
      res.setHeader('Content-Type', hit.type);
      res.setHeader('Cache-Control', 'public, max-age=604800, immutable');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.end(hit.buf);
    } catch (e) {
      res.status(404).json({ ok: false, error: 'no_logo' });
    }
  });

  app.get('/api/stocks/status', requireUser, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, catalogAgeMs: catalog.at ? Date.now() - catalog.at : null, symbols: catalog.items.length, quoteCache: quotes.size, candleCache: candles.size, stats: { ...stats } });
  });

  return {
    get stats() { return { ...stats, symbols: catalog.items.length, quoteCache: quotes.size, candleCache: candles.size }; },
    stop() { quotes.clear(); candles.clear(); logoFlights.clear(); quoteFlights.clear(); candleFlights.clear(); },
  };
}
