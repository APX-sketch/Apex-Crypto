// lib/tradfi-market.js
// ---------------------------------------------------------------------------
// محرّك أسعار مرجعي للتمويل التقليدي (أسهم / مؤشرات / سلع / عملات).
//
// الفكرة: السيرفر وحده هو مصدر الحقيقة للسعر — لا يُولَّد أي سعر في المتصفح.
// السلسلة دالِّية (deterministic) في الزمن: price(symbol, t) تعطي نفس الناتج
// على كل عملية / لكل مستخدم / بعد كل إعادة تشغيل. هكذا:
//   - كل المستخدمين يرون نفس الشمعة ونفس السعر (لا تعارض بين الجلسات).
//   - الشموع متّصلة تماماً بلا فجوات ولا قفزات عند التمرير أو تغيير الفاصل
//     (لأن كل فاصل يُشتق من نفس منحنى السعر، والشمعة تُغلق على حدود الزمن).
//   - التمرير للخلف (endTime) يعيد نفس الشموع القديمة حرفياً.
//
// الحركة: ضجيج قيمي كسري (fractal value-noise) بستّ طبقات + ميل بطيء، أي
// منحنى يشبه حركة السوق: اتجاهات قصيرة + تذبذب + انزلاق عشوائي بلا انحراف
// تراكمي (mean-reverting) فلا يذهب السعر إلى الصفر أو إلى ما لا نهاية.
//
// استبدال المصدر بسعر حقيقي (عند ربط وسيط أسهم): عدّل priceAt() فقط — بقية
// الملف (الشموع، الفواصل، الاقتباسات) ستعمل كما هي.
// ---------------------------------------------------------------------------

const MINUTE = 60e3;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const INTERVALS = {
  '1m': MINUTE,
  '5m': 5 * MINUTE,
  '15m': 15 * MINUTE,
  '30m': 30 * MINUTE,
  '1h': HOUR,
  '4h': 4 * HOUR,
  '1d': DAY,
};

// الأصول: base = سعر مرجعي، vol = معامل تقلّب، precision = خانات العرض.
export const ASSETS = [
  // ---- أسهم أمريكية ----
  { ticker: 'AAPL',  name: 'Apple Inc.',        nameAr: 'أبل',            category: 'stock',     base: 231.45, vol: 1.00, precision: 2, color: '#8e9aae', icon: '🍎' },
  { ticker: 'MSFT',  name: 'Microsoft Corp.',   nameAr: 'مايكروسوفت',     category: 'stock',     base: 438.70, vol: 0.85, precision: 2, color: '#4f8ef7', icon: '🪟' },
  { ticker: 'NVDA',  name: 'NVIDIA Corp.',      nameAr: 'إنفيديا',        category: 'stock',     base: 138.20, vol: 1.45, precision: 2, color: '#76b900', icon: '🎮' },
  { ticker: 'TSLA',  name: 'Tesla Inc.',        nameAr: 'تسلا',           category: 'stock',     base: 421.06, vol: 1.60, precision: 2, color: '#e82127', icon: '🚗' },
  { ticker: 'AMZN',  name: 'Amazon.com Inc.',   nameAr: 'أمازون',         category: 'stock',     base: 186.40, vol: 0.95, precision: 2, color: '#ff9900', icon: '📦' },
  { ticker: 'GOOGL', name: 'Alphabet Inc.',     nameAr: 'ألفابت',         category: 'stock',     base: 168.15, vol: 0.90, precision: 2, color: '#4285f4', icon: '🔍' },
  { ticker: 'META',  name: 'Meta Platforms',    nameAr: 'ميتا',           category: 'stock',     base: 585.20, vol: 1.15, precision: 2, color: '#0866ff', icon: 'Ⓜ️' },
  // ---- صناديق مؤشرات ----
  { ticker: 'SPY',   name: 'SPDR S&P 500 ETF',  nameAr: 'صندوق S&P 500',  category: 'etf',       base: 601.11, vol: 0.45, precision: 2, color: '#5b8def', icon: '📊' },
  { ticker: 'QQQ',   name: 'Invesco QQQ Trust', nameAr: 'صندوق ناسداك 100', category: 'etf',     base: 512.40, vol: 0.55, precision: 2, color: '#7b61ff', icon: '💻' },
  // ---- مؤشرات ----
  { ticker: 'US500', name: 'S&P 500 Index',     nameAr: 'ستاندرد آند بورز', category: 'index',   base: 5800.0, vol: 0.35, precision: 2, color: '#0ecb81', icon: '📈' },
  { ticker: 'US100', name: 'Nasdaq 100 Index',  nameAr: 'ناسداك 100',     category: 'index',     base: 20500.0, vol: 0.45, precision: 2, color: '#12b886', icon: '📉' },
  { ticker: 'US30',  name: 'Dow Jones 30',      nameAr: 'داو جونز',       category: 'index',     base: 43000.0, vol: 0.30, precision: 2, color: '#20c997', icon: '🏭' },
  { ticker: 'DE40',  name: 'DAX 40',            nameAr: 'داكس الألماني',  category: 'index',     base: 19200.0, vol: 0.35, precision: 2, color: '#f59f00', icon: '🇩🇪' },
  // ---- سلع ----
  { ticker: 'XAUUSD', name: 'Gold Spot',        nameAr: 'الذهب',          category: 'commodity', base: 2650.0, vol: 0.50, precision: 2, color: '#f0b90b', icon: '🥇' },
  { ticker: 'XAGUSD', name: 'Silver Spot',      nameAr: 'الفضة',          category: 'commodity', base: 31.20,  vol: 0.85, precision: 3, color: '#b9c3cf', icon: '🥈' },
  { ticker: 'WTIUSD', name: 'Crude Oil WTI',    nameAr: 'النفط الخام',    category: 'commodity', base: 71.50,  vol: 1.05, precision: 2, color: '#8d6e63', icon: '🛢️' },
  { ticker: 'NGUSD',  name: 'Natural Gas',      nameAr: 'الغاز الطبيعي',  category: 'commodity', base: 2.85,   vol: 1.30, precision: 3, color: '#4dd0e1', icon: '🔥' },
  // ---- عملات ----
  { ticker: 'EURUSD', name: 'Euro / US Dollar', nameAr: 'يورو / دولار',   category: 'forex',     base: 1.0850, vol: 0.22, precision: 5, color: '#3b82f6', icon: '€' },
  { ticker: 'GBPUSD', name: 'British Pound / US Dollar', nameAr: 'جنيه / دولار', category: 'forex', base: 1.2720, vol: 0.25, precision: 5, color: '#8b5cf6', icon: '£' },
  { ticker: 'USDJPY', name: 'US Dollar / Japanese Yen',  nameAr: 'دولار / ين',  category: 'forex', base: 151.30, vol: 0.25, precision: 3, color: '#ef4444', icon: '¥' },
  { ticker: 'USDCHF', name: 'US Dollar / Swiss Franc',   nameAr: 'دولار / فرنك', category: 'forex', base: 0.8820, vol: 0.20, precision: 5, color: '#f97316', icon: '₣' },
  { ticker: 'AUDUSD', name: 'Australian Dollar / US Dollar', nameAr: 'أسترالي / دولار', category: 'forex', base: 0.6580, vol: 0.28, precision: 5, color: '#06b6d4', icon: '🇦🇺' },
];

const BY_TICKER = new Map(ASSETS.map((a) => [a.ticker, a]));

/** مسار شعار الأصل (SVG مولَّد داخل السيرفر — بلا شبكة ولا صور مكسورة). */
export function logoPath(ticker) { return '/api/tradfi/logo/' + encodeURIComponent(String(ticker || '').toUpperCase()); }

// ---- ضجيج قيمي حتمي (deterministic value noise) ----
function fnv(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return h >>> 0;
}
function rand01(seed, n) {
  let x = (seed ^ Math.imul(n | 0, 0x9e3779b1)) >>> 0;
  x ^= x << 13; x >>>= 0;
  x ^= x >>> 17;
  x ^= x << 5;  x >>>= 0;
  return x / 4294967296;
}
function noise(seed, x) {
  const i = Math.floor(x);
  const f = x - i;
  const a = rand01(seed, i) * 2 - 1;
  const b = rand01(seed, i + 1) * 2 - 1;
  const t = f * f * (3 - 2 * f); // smoothstep → مشتقة متصلة
  return a + (b - a) * t;
}

// طبقات التردد: (دورة بالثواني، سعة نسبية)
const OCTAVES = [
  [9 * 86400, 0.0520],
  [4 * 86400, 0.0300],
  [1.6 * 86400, 0.0180],
  [14 * 3600, 0.0100],
  [5.5 * 3600, 0.0055],
  [2.1 * 3600, 0.0032],
  [47 * 60, 0.0018],
  [16 * 60, 0.0010],
  [4.3 * 60, 0.00055],
  [70, 0.00028],
  [23, 0.00012],
];

const SEEDS = new Map();
function seedOf(ticker) {
  let s = SEEDS.get(ticker);
  if (s == null) { s = fnv('apex-tradfi:' + ticker); SEEDS.set(ticker, s); }
  return s;
}

function factorAt(asset, tMs) {
  const t = tMs / 1000;
  const seed = seedOf(asset.ticker);
  let r = 0;
  for (let i = 0; i < OCTAVES.length; i++) {
    r += noise((seed ^ Math.imul(i + 1, 0x27d4eb2d)) >>> 0, t / OCTAVES[i][0]) * OCTAVES[i][1];
  }
  return r * asset.vol;
}

/** سعر الأصل عند لحظة زمنية (ms). متصل وحتمي. */
export function priceAt(ticker, tMs) {
  const a = BY_TICKER.get(String(ticker || '').toUpperCase());
  if (!a) return null;
  return a.base * Math.exp(factorAt(a, Number(tMs) || Date.now()));
}

function round(v, p) { const k = 10 ** p; return Math.round(v * k) / k; }

/** شمعة واحدة مغلقة/جارية على حدود الفاصل. */
// دقّة بناء الشمعة: عيّنة كل 5 دقائق كحدّ أقصى، و48 عيّنة كحدّ أدنى.
// الشمعة اليومية تغطّي 24 ساعة، فبلا عيّنات كافية يظهر أعلى/أدنى الشمعة أقصر من
// الحركة الحقيقية داخل اليوم (ذيل مبتور). هنا تُقاس القمم والقيعان على طول المسار.
const MAX_SAMPLES = 288;                       // 24 ساعة ÷ 5 دقائق
function samplesFor(step) {
  return Math.max(48, Math.min(MAX_SAMPLES, Math.ceil(step / (5 * MINUTE))));
}
// ذاكرة للشموع المغلقة فقط: الشمعة المغلقة لا تتغيّر أبداً (الدالة حتمية).
const closedExtrema = new Map();
const CLOSED_CACHE_MAX = 80000;

function refine(asset, minT, maxT, centre, width, best, wantMax) {
  let bestT = Math.min(maxT, Math.max(minT, centre));
  let lo = Math.max(minT, centre - width), hi = Math.min(maxT, centre + width);
  for (let round = 0; round < 2 && hi > lo; round++) {
    const stepR = (hi - lo) / 32;
    for (let i = 0; i <= 32; i++) {
      const t = lo + stepR * i;
      const p = priceAt(asset.ticker, t);
      if (wantMax ? p > best : p < best) { best = p; bestT = t; }
    }
    lo = Math.max(minT, bestT - stepR);
    hi = Math.min(maxT, bestT + stepR);
  }
  return best;
}

function candleOf(asset, step, bucketStart, now) {
  const end = Math.min(bucketStart + step, now);
  const open = priceAt(asset.ticker, bucketStart);
  const close = priceAt(asset.ticker, Math.max(bucketStart, end));
  const closed = end >= bucketStart + step;
  const cacheKey = asset.ticker + '|' + step + '|' + bucketStart;
  let ext = closed ? closedExtrema.get(cacheKey) : null;
  if (!ext) {
    const span = Math.max(0, end - bucketStart);
    const N = samplesFor(step);
    const gap = span / N;
    let hi = Math.max(open, close), hiAt = close > open ? end : bucketStart;
    let lo = Math.min(open, close), loAt = close < open ? end : bucketStart;
    for (let i = 1; i < N; i++) {
      const t = bucketStart + gap * i;
      const p = priceAt(asset.ticker, t);
      if (p > hi) { hi = p; hiAt = t; }
      if (p < lo) { lo = p; loAt = t; }
    }
    // تنقيح القمة والقاع بين العيّنات (المنحنى ناعم): نضيّق النافذة مرّتين
    // فيقترب أعلى/أدنى الشمعة من القيمة الحقيقية بدل تقدير تقريبي.
    if (span > 2 * gap) {
      hi = refine(asset, bucketStart, end, hiAt, gap, hi, true);
      lo = refine(asset, bucketStart, end, loAt, gap, lo, false);
    }
    ext = { hi, lo };
    if (closed) {
      if (closedExtrema.size > CLOSED_CACHE_MAX) closedExtrema.clear();
      closedExtrema.set(cacheKey, ext);
    }
  }
  const hi = ext.hi, lo = ext.lo;
  const range = (hi - lo) / (open || 1);
  const baseVol = 900 + rand01(seedOf(asset.ticker) ^ 0x5bf03635, Math.floor(bucketStart / 1000)) * 2600;
  const volume = baseVol * (1 + range * 55) * (step / (15 * MINUTE));
  return {
    time: bucketStart,
    open: round(open, asset.precision + 2),
    high: round(hi, asset.precision + 2),
    low: round(lo, asset.precision + 2),
    close: round(close, asset.precision + 2),
    volume: Math.round(volume * 100) / 100,
  };
}

/**
 * شموع منظّمة تصاعدياً بالزمن.
 * endTime: زمن إغلاق آخر شمعة (ms) — عبره يتم تحميل أقدم الشموع (paging).
 * أقصى عدد شموع لكل طلب 1000 (نفس نمط Binance).
 */
export function candles(ticker, interval, limit, endTime) {
  const asset = BY_TICKER.get(String(ticker || '').toUpperCase());
  const step = INTERVALS[String(interval || '1h')];
  if (!asset) return { error: 'asset_unavailable' };
  if (!step) return { error: 'bad_interval' };
  const now = Date.now();
  const n = Math.max(1, Math.min(1000, Number(limit) || 500));
  const cur = Math.floor(now / step) * step;
  let last = cur;
  if (endTime) {
    const e = Number(endTime);
    if (Number.isFinite(e) && e > 0) last = Math.min(cur, Math.floor(e / step) * step);
  }
  const out = [];
  for (let i = n - 1; i >= 0; i--) {
    const b = last - i * step;
    out.push(candleOf(asset, step, b, now));
  }
  const oldest = out.length ? out[0].time : 0;
  return { candles: out, hasMore: oldest > now - 20000 * step, interval: String(interval) };
}

const quoteCache = new Map(); // ticker -> { at, data }

/** اقتباس لحظي (سعر، تغيّر 24 ساعة، أعلى/أدنى، حجم). */
export function quote(ticker) {
  const asset = BY_TICKER.get(String(ticker || '').toUpperCase());
  if (!asset) return null;
  const now = Date.now();
  const hit = quoteCache.get(asset.ticker);
  if (hit && now - hit.at < 1000) return hit.data;
  const price = priceAt(asset.ticker, now);
  const ref = priceAt(asset.ticker, now - DAY);
  let hi = price, lo = price, vol = 0;
  for (let i = 0; i < 96; i++) {
    const t = now - i * 15 * MINUTE;
    const p = priceAt(asset.ticker, t);
    if (p > hi) hi = p;
    if (p < lo) lo = p;
    vol += rand01(seedOf(asset.ticker) ^ 0x1b873593, Math.floor(t / (15 * MINUTE))) * 120000;
  }
  const data = {
    ticker: asset.ticker,
    name: asset.name,
    nameAr: asset.nameAr,
    logo: logoPath(asset.ticker),
    price: round(price, asset.precision + 2),
    changePct: ref ? round(((price - ref) / ref) * 100, 4) : 0,
    high: round(hi, asset.precision + 2),
    low: round(lo, asset.precision + 2),
    quoteVolume: Math.round(vol),
    precision: asset.precision,
    ts: now,
  };
  quoteCache.set(asset.ticker, { at: now, data });
  if (quoteCache.size > 200) quoteCache.clear();
  return data;
}

export function assetOf(ticker) { return BY_TICKER.get(String(ticker || '').toUpperCase()) || null; }
export function allAssets() { return ASSETS.slice(); }
