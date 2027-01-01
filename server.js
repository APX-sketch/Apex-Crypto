import {DirtyPersistence,fingerprint} from './lib/dirty-persistence.js';
import {createAuthSecurity} from './auth-security.js';
import {createWalletReadModel,isAdministrativeRecord,isAdministrativeNotice,userNotifications} from './lib/wallet-read-model.js';
import { simulatedApxDepth } from './lib/apx-simulated-depth.js';
import { ApxSettlement } from './lib/apx-settlement.js';
import {adminInbox, pruneExpiredAdminNotifications, deleteAdminNotification, ADMIN_NOTIFICATION_TTL} from './lib/admin-notifications-policy.js';
// server.js
// Express server: pulls prices from Binance on the server side, caches them,
// and serves them to clients. Clients read from THIS server, not from Binance.
// Hardened with rate limiting, security headers (helmet) and CORS.

import express from 'express';
import { createAdminLive } from './lib/admin-live-server.js';
import { installFutures } from './lib/futures-router.js';
import { createTradingAiRouter } from './lib/trading-ai-router.js';
import { installTradFi } from './lib/tradfi-api.js';
import { installStocksMarket } from './lib/stocks-market.js';
import { installPredict } from './lib/predict-api.js';
import { installCopyProfile } from './lib/copy-profile-api.js';
import { installTradingCatalog } from './lib/trading-catalog-service.js';
import otpDemoRouter from './otp-demo-router.js';
import helmet from 'helmet';
import cors from 'cors';
import rateLimit from 'express-rate-limit';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { readFileSync, writeFileSync, existsSync, mkdirSync, watch, statSync } from 'node:fs';
import { createHmac, createHash, createSign, randomBytes, randomInt, timingSafeEqual, scryptSync } from 'node:crypto';
import zlib from 'node:zlib';

import { PriceCache } from './lib/priceCache.js';
import { createSqlTransferMeter } from './lib/sql-transfer-meter.js';
import { compressUploadImage } from './lib/upload-image-policy.js';
import { createBandwidthTools, cachePublicResponses } from './lib/bandwidth-control.js';
import { PortfolioStore } from './lib/portfolio.js';
import { MarketCache } from './lib/marketCache.js';
import { BinanceProxy } from './lib/binanceProxy.js';
import { createHistoryLoader } from './market-history.js';
import { createBinanceCoinInfo } from './coininfo-binance.js';
import { installPasskeyRoutes } from './passkeys-server.js';
import { getActiveSource, getExternalCacheStats } from './lib/binanceHosts.js';
import { Store, publicUser } from './lib/store.js';
import { ApxStore } from './lib/apxStore.js';
import { initMailer, sendMail, sendTransferAlert, sendOtp, sendEmailChangeOtp, isMailerConfigured, getMailLog, getMailStats } from './lib/mailer.js';
import { OtpStore } from './lib/otp.js';
import { LoginGuard, OTP_TTL_MS as LOGIN_OTP_TTL_MS, LOCK_HOURS } from './lib/loginGuard.js';
import { DbOtpStore, DbLoginGuard, ensureOtpSchema } from './lib/otpDb.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

// ---- محمّل .env خفيف (دون اعتمادية dotenv) ----
// يقرأ ملف .env من جذر المشروع إن وجد ويضع المتغيرات في process.env
// (دون الكتابة فوق المتغيرات المضبوطة مسبقاً). مفيد لإعدادات SMTP وغيرها.
(function loadDotEnv() {
  try {
    const p = join(__dirname, '.env');
    if (!existsSync(p)) return;
    const raw = readFileSync(p, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const s = line.trim();
      if (!s || s.startsWith('#')) continue;
      const eq = s.indexOf('=');
      if (eq < 0) continue;
      const key = s.slice(0, eq).trim();
      let val = s.slice(eq + 1).trim();
      // ازالة علامات الاقتباس المحيطة
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (key && process.env[key] === undefined) process.env[key] = val;
    }
    console.log('[env] تم تحميل .env');
  } catch (e) { /* ignore */ }
})();

// Explicit local-only development OTP transport. Never usable on a deployed host.
const DEV_OTP_ENABLED = process.env.NODE_ENV === 'development' &&
  process.env.DEV_OTP_IN_PAGE === 'true' && !process.env.RENDER &&
  !process.env.RENDER_EXTERNAL_URL;
if (process.env.DEV_OTP_IN_PAGE === 'true' && !DEV_OTP_ENABLED) {
  throw new Error('DEV_OTP_IN_PAGE requires local NODE_ENV=development; never enable it on a deployment.');
}
function isLocalOtpDevelopment(req) {
  if (!DEV_OTP_ENABLED) return false;
  const ip = String(req.socket && req.socket.remoteAddress || '');
  if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(ip)) return false;
  if (req.headers.forwarded || req.headers['x-forwarded-for'] || req.headers['x-forwarded-host']) return false;
  try {
    const localHost = (hostname) => ['localhost', '127.0.0.1', '[::1]'].includes(hostname);
    const host = new URL('http://' + String(req.headers.host || ''));
    if (!localHost(host.hostname)) return false;
    if (req.headers.origin) {
      const origin = new URL(req.headers.origin);
      if (!localHost(origin.hostname) || origin.host !== host.host) return false;
    }
  } catch (_) { return false; }
  return true;
}

// ---- Config (env with sensible defaults) ----
const PORT = Number(process.env.PORT || 3000);
const SYMBOLS = (process.env.SYMBOLS || 'BTCUSDT,ETHUSDT,BNBUSDT,SOLUSDT,XRPUSDT')
  .split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
const REFRESH_MS = Number(process.env.REFRESH_MS || 5000);
// ===== حدود الباندويث (خطة Render المجانية: 5GB شهرياً) =====
// كانت خطة السحب: قائمة السوق الكاملة كل 5 ثوانٍ + BTC كل 3 ثوانٍ + شموع كل دقيقتين،
// وهذا ما استهلك 4.5GB. صار: أسعار الصفحة الرئيسية كل 20ث، قائمة السوق الكاملة كل
// 10 دقائق، وأكثر 150 زوجاً نشاطاً كل 45ث (هي اللي بيشوفها المستخدم فعلياً).
const PRICE_REFRESH_MS = Number(process.env.PRICE_REFRESH_MS || 15000);
const MARKET_REFRESH_MS = Number(process.env.MARKET_REFRESH_MS || 60000);
const MARKET_FULL_MS = Math.max(86400000, Math.min(7*86400000, Number(process.env.MARKET_FULL_MS) || 2*86400000));
const MARKET_HOT = Number(process.env.MARKET_HOT || 150);
const MARKET_LIST_LIMIT = Number(process.env.MARKET_LIST_LIMIT || 500);
// تحديث العملات الظاهرة على الشاشة فقط (الطلب الأصغر في Binance: سعر بلا تفاصيل).
const WATCH_REFRESH_MS = 10000;
const MARKET_META_MS = Math.max(300000, Math.min(3600000, Number(process.env.MARKET_META_MS) || 300000));
const WATCH_LIMIT = Number(process.env.WATCH_LIMIT || 80);
// وتيرة الواجهة: أسعار الظاهر كل 6ث، وقائمة السوق الكاملة كل 90ث.
const UI_PRICE_MS = 10000;
const UI_LIST_MS = 3600000;
const ALERT_THRESHOLD = Number(process.env.ALERT_THRESHOLD || 5);
const ALERT_SYMBOLS = (process.env.ALERT_SYMBOLS || 'BTCUSDT,ETHUSDT')
  .split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || '*')
  .split(',').map((s) => s.trim()).filter(Boolean);

// ---- Admin credentials (CHANGE THESE via env in production!) ----
// DEMO defaults. Set ADMIN_USER / ADMIN_PASS env vars for anything real.
const ADMIN_USER = String(process.env.ADMIN_USER || '').trim();
const ADMIN_PASS = String(process.env.ADMIN_PASS || '');
if (!ADMIN_USER || ADMIN_PASS.length < 16 || ADMIN_PASS === 'apex-admin-2024') {
  throw new Error('Set ADMIN_USER and a unique ADMIN_PASS of at least 16 characters before starting.');
}
function adminCredentialEqual(value, expected) {
  if (typeof value !== 'string' || value.length > 200) return false;
  return timingSafeEqual(createHash('sha256').update(value).digest(), createHash('sha256').update(expected).digest());
}
// Whether newly registered users need admin approval before they can log in.
if (String(process.env.LOGIN_OTP || 'true') === 'false') {
  throw new Error('LOGIN_OTP=false is not permitted in this hardened build.');
}
const REQUIRE_APPROVAL = (process.env.REQUIRE_APPROVAL || 'true') !== 'false';

// ---- Persistent demo store (users / sessions / support chat) ----
// ============================================================
//  طبقة حفظ دائمة (DURABLE PERSISTENCE)
//  السبب الجذري لفقدان الأرصدة/العملات/الأوامر بعد إعادة التشغيل:
//  نظام ملفات Render مؤقّت (ephemeral) — كل ملفات data/*.json
//  تُمسح عند كل إعادة نشر. هذه الطبقة تعكس كل الملفات
//  إلى جدول kv_store في قاعدة Aiven (دائمة): تستعيدها عند
//  الإقلاع، وتحفظ لقطة دورية + عند الإيقاف، فلا تُفقد أي بيانات.
// ============================================================
const DATA_DIR = join(__dirname, 'data');
const PERSIST_FILES = [
  'apex-data.json', 'apex-orders.json', 'apex-futures.json',
  'apex-copywallet.json', 'apex-prefs.json', 'apex-security.json',
  'apex-ops.json', 'apex-commission.json', 'apex-apx.json',
  'apex-admin-2fa.json', 'apex-orderalerts.json',
  'apex-sessions.json', 'apex-balance-audit.json', 'apex-adminalerts.json',
  'apex-recovery-audit.json', 'apex-platform.json',
];
// ملفات "سوقية" بحجم كبير تتغير باستمرار. المستخدم يُدير السوق من سيرفره
// الخاص (apes لا يأتي من Binance)، فهذا الملف ضروري ولا يجوز فقدانه —
// لكن لا نحفظه كل 30ث حتى لا نستهلك مساحة القاعدة:
// يُحفظ عند أي تغيير حقيقي فقط، وليس أكثر من مرة كل 5 دقائق.
const MARKET_VOLATILE_FILES = []; // لا نستثني أي ملف من الأمان
const MARKET_THROTTLE_MS = 5 * 60 * 1000;
const _marketLastSave = {};
function _persistHash(s) {return fingerprint(s);}

// ============================================================
//  حسابات قاعدة البيانات — حسابان: أساسي (DB_*) واحتياطي (DB2_*)
//  لو خلصت حصة الحساب الأساسي (مساحة/اتصالات/توقّف الخدمة) ينتقل
//  السيرفر تلقائياً للحساب الثاني، والأدمن يقدر يبدّل يدوياً من
//  صفحة «إيقاف المنصة» في لوحة الإدارة.
// ============================================================
function _dbAccFromEnv(prefix, label) {
  const host = String(process.env[prefix + 'HOST'] || '').trim();
  if (!host) return null;
  return {
    name: label, host,
    port: Number(process.env[prefix + 'PORT']) || 3306,
    user: process.env[prefix + 'USER'],
    password: process.env[prefix + 'PASSWORD'],
    database: process.env[prefix + 'NAME'],
    ssl: { rejectUnauthorized: true },
  };
}
const DB_ACCOUNTS = (() => {
  const out = [];
  const a = _dbAccFromEnv('DB_', 'الحساب الأساسي'); if (a) out.push(a);
  const b = _dbAccFromEnv('DB2_', 'الحساب الاحتياطي'); if (b) out.push(b);
  return out;
})();
const DB_ACTIVE_FILE = join(DATA_DIR, 'db-active.json');
let dbActiveIdx = (() => {
  try { const j = JSON.parse(readFileSync(DB_ACTIVE_FILE, 'utf8')); const i = Number(j && j.idx); if (Number.isInteger(i) && i >= 0 && i < DB_ACCOUNTS.length) return i; } catch (_) {}
  const env = Number(process.env.DB_ACTIVE);
  if (Number.isInteger(env) && env >= 1 && env <= DB_ACCOUNTS.length) return env - 1;
  return 0;
})();
const dbRuntime = { lastError: null, switchedAt: 0, switches: 0 };
function _dbSaveActive() { try { mkdirSync(DATA_DIR, { recursive: true }); writeFileSync(DB_ACTIVE_FILE, JSON.stringify({ idx: dbActiveIdx, at: Date.now() })); } catch (_) {} }
function _persistDbConfig(idx) {
  const a = DB_ACCOUNTS[idx == null ? dbActiveIdx : idx] || DB_ACCOUNTS[0] || {};
  return { host: a.host, port: a.port, user: a.user, password: a.password, database: a.database, ssl: a.ssl || { rejectUnauthorized: true } };
}
const _lastSnapshotHash = {};
const _snapshotBaseline=new Map();
let _restoreInProgress = false;

// ============================================================
//  حماية ضدّ فقدان البيانات (SPLIT-BRAIN + طمس بالفارغ)
// ------------------------------------------------------------
//  السبب الجذري للمسح: تشغيل أكثر من مثيل (primary + backup) على
//  نفس قاعدة البيانات. مثيلٌ أقلع بحالة فارغة/قديمة كان يرفع لقطة
//  فارغة إلى kv_store ويطمس البيانات الجيّدة، كما كان يصفّر جدول
//  wallets. هنا طبقتا حماية:
//   (1) PERSIST_RO: اجعل المثيل الاحتياطي للقراءة فقط في ما يخصّ
//       الحفظ — يستعيد عند الإقلاع لكن لا يكتب لقطات/نسخاً ولا
//       يزامن wallets، فلا يطمس شيئاً. فعّلها على السيرفر الثاني
//       بضبط متغيّر البيئة PERSIST_ROLE=backup.
//   (2) حارس مانع للطمس: لا نستبدل صفّاً غنيّاً في kv_store بمحتوى
//       فارغ/أصغر بكثير (دفتر بلا مستخدمين مثلاً)، فحتى لو حدث خطأ
//       تبقى البيانات الجيّدة سليمة.
// ============================================================
const PERSIST_RO = (() => {
  const r = String(process.env.PERSIST_ROLE || process.env.PERSIST_RO || '').trim().toLowerCase();
  return r === 'backup' || r === 'ro' || r === 'readonly' || r === 'read-only' || r === 'standby' || r === 'true' || r === '1';
})();
if (PERSIST_RO) console.log('[persist] هذا المثيل للقراءة فقط (PERSIST_RO): لن يكتب لقطات/نسخاً ولا يزامن wallets.');
else console.log('[persist] هذا المثيل هو الكاتب (سيحفظ اللقطات إلى قاعدة البيانات).');

// يقرّر ما إذا كان المحتوى الوارد "فقيراً" مقارنةً بما في kv_store،
// بحيث يُعتبر استبداله طمساً خطِراً (يُرفض). يعتمد على طول النص
// (لغة-محايد) + كشف الدفتر الفارغ {"users":[]} صراحةً.
function _snapshotWouldWipe(existing, incoming) {
  const oldLen = existing == null ? 0 : String(existing).length;
  const newLen = incoming == null ? 0 : String(incoming).length;
  if (oldLen < 200) return false; // لا شيء ذو قيمة لنحميه
  // دفتر فيه مستخدمون سابقاً تحوّل إلى بلا مستخدمين = طمس شبه مؤكّد
  try {
    const hadUsers = /\"users\"\s*:\s*\[\s*\{/.test(String(existing));
    const nowEmptyUsers = /\"users\"\s*:\s*\[\s*\]/.test(String(incoming));
    if (hadUsers && nowEmptyUsers) return true;
  } catch (e) {}
  // انكماش حادّ (> 55%) في محتوى كان غنيّاً = مشبوه، نرفضه احتياطاً
  if (newLen < oldLen * 0.45) return true;
  // فحص الأرصدة: نفس الحجم والبنية لكن كل الأرصدة صارت صفراً = طمس
  try {
    const oldTotal = _totalInJson(String(existing));
    const newTotal = _totalInJson(String(incoming));
    if (oldTotal > 0 && newTotal < oldTotal * 0.5) return true;
  } catch (e) {}
  return false;
}
async function restoreDataFromDb() {
  let conn;
  const _tries = DB_ACCOUNTS.length ? [dbActiveIdx, ...DB_ACCOUNTS.map((_, i) => i).filter(i => i !== dbActiveIdx)] : [0];
  let _lastErr = null;
  for (let _ti = 0; _ti < _tries.length; _ti++) {
  const _dbIdx = _tries[_ti];
  try {
    mkdirSync(DATA_DIR, { recursive: true });
    conn = await mysql.createConnection(_persistDbConfig(_dbIdx));
    await conn.query('CREATE TABLE IF NOT EXISTS kv_store (k VARCHAR(190) PRIMARY KEY, v LONGTEXT, updated_at BIGINT) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4');
    const [rows] = await conn.query('SELECT k, v FROM kv_store WHERE k IN ('+PERSIST_FILES.map(()=>'?').join(',')+')',PERSIST_FILES);
    let restored = 0;
    for (const r of rows) {
      if (PERSIST_FILES.indexOf(r.k) < 0) continue;
      const p = join(DATA_DIR, r.k);
      const incoming = String(r.v == null ? '' : r.v);
      let cur = '';
      try { if (existsSync(p)) cur = readFileSync(p, 'utf8'); } catch (e) {}
      // استعادة ذكية: لا نكتفي بحالة "الملف مفقود/فارغ".
      // Render يحتفظ بالملفات على القرص، فقد يجد ملفاً موجوداً لكنه
      // صفري/قديم (السناريو الذي يسبب فقدان الأرصدة). فنستعيد من القاعدة
      // عندما: (أ) الملف مفقود/فارغ، أو (ب) نسخة القاعدة أغنى والأفضل.
      const curIsEmpty = (!cur || cur.trim() === '');
      const dbWouldWipe = _snapshotWouldWipe(cur, incoming); // incoming أفقر من الملف → لا تستعد
      const fileIsPoorer = _snapshotWouldWipe(incoming, cur); // الملف أفقر من القاعدة → استعد
      const shouldRestore = incoming && (['apex-data.json','apex-apx.json'].includes(r.k) || (!dbWouldWipe && (curIsEmpty || fileIsPoorer)));
      if (shouldRestore) {
        try {
          writeFileSync(p, incoming); restored++;
          if (!curIsEmpty) console.warn('[persist] استُعيدت نسخة أغنى من القاعدة بدل الملف الفقير:', r.k);
        } catch (e) {}
      }
      _snapshotBaseline.set(r.k,incoming);
      _lastSnapshotHash[r.k] = _persistHash(shouldRestore ? incoming : (cur || incoming));
    }
    console.log('[persist] استُعيد من قاعدة البيانات:', restored, 'ملف');
    return;
  } catch (e) {
    _lastErr = e;
    if (conn) { try { await conn.end(); } catch (_) {} conn = null; }
    if (_ti < _tries.length - 1) { dbActiveIdx = _tries[_ti + 1]; _dbSaveActive(); console.warn('[db] تعذّر الاتصال بالحساب رقم ' + (_dbIdx + 1) + ' → التحويل للحساب رقم ' + (dbActiveIdx + 1) + ':', e.message); continue; }
    throw new Error('wallet_database_restore_failed: '+(_lastErr && _lastErr.message));
  } finally {
    if (conn) { try { await conn.end(); } catch (e) {} }
  }
  }
}
// الاستعادة تتم قبل تهيئة أي مخزن حتى يقرأ المخزن الملفات المستعادة
await restoreDataFromDb();

const store = new Store(join(__dirname, 'data', 'apex-data.json'));
const adminLive = createAdminLive({ isAuthorized: req => store.isAdminToken(bearer(req)) });
let futuresService = null;
const _walletLedgerWrites=new Set();
async function persistPlatformSnapshot(){
  const save=async()=>{if(futuresService?.failed)throw Error('futures_reconciliation_required');const c=JSON.stringify(store.db);const h=_persistHash(c);if(_lastSnapshotHash['apex-data.json']===h)return;await pool.query('INSERT INTO kv_store (k,v,updated_at) VALUES (?,?,?) ON DUPLICATE KEY UPDATE v=VALUES(v),updated_at=VALUES(updated_at)',['apex-data.json',c,Date.now()]);_lastSnapshotHash['apex-data.json']=_persistHash(c);_snapshotBaseline.set('apex-data.json',c);};
  return futuresService?futuresService.snapshotWrite(save):save();
}


// ---- نظام التنبيهات البريدية (حوالات + OTP) + سجلّ مراقبة الإرسال ----
initMailer({
  outboxPath: join(__dirname, 'data', 'mail-outbox.jsonl'),
  logPath: join(__dirname, 'data', 'mail-log.jsonl'),
});

// تنبيه تشغيلي: إذا لم يكن البريد مهيّأ فلن يُرسَل رمز الدخول، وسيُسمح بالدخول بكلمة المرور.
try {
  if (String(process.env.LOGIN_OTP_NO_MAIL || 'skip').toLowerCase() !== 'block' && !mailReallyConfigured()) {
    console.warn('[boot] البريد غير مهيّأ (لا SMTP ولا API) → تسجيل الدخول يعمل بكلمة المرور فقط بدون OTP. لتفعيل OTP اضبط بيانات البريد ثم أعد التشغيل.');
  }
} catch (e) {}

// ---- APX platform coin central store (price / history / big-order alerts) ----
// كاش شموع BTC لكل فاصل زمني (يستخدم لبذر شكل شارت APX مثل BTC تماماً)
let _apxBtcKl = {};
const _apxSeedAt=new Map();
const apx = new ApxStore(join(__dirname, 'data', 'apex-apx.json'), {
  bigOrder: Number(process.env.APX_BIG_ORDER || 5000),
  btcKlines: (iv) => _apxBtcKl[iv] || null,
});
// ---- APX market presentation (server-side): realistic candles + live recent trades ----
function _apxRand(seed){let t=seed>>>0;return function(){t+=0x6D2B79F5;let r=Math.imul(t^t>>>15,1|t);r^=r+Math.imul(r^r>>>7,61|r);return((r^r>>>14)>>>0)/4294967296;};}
function _apxSeed(str){let h=2166136261;for(let i=0;i<str.length;i++){h^=str.charCodeAt(i);h=Math.imul(h,16777619);}return h>>>0;}
// ---- APX chart engine (server-side): 30-day history shaped by real BTC candles ----
// الشموع القديمة (المسطّحة/الدرج) لم تعد تُستخدم إطلاقاً: كل شموع APX تُبنى من شموع BTC الحقيقية
// لآخر 30 يوماً، تُقاس على سعر APX الحالي، وتُضبط على نسبة تغيّر 24س القادمة من لوحة الأدمن.
const APX_MONTH_HOURS=24*30,_APX_HOUR=3600000,_APX_DAY=86400000,_APX_MAX_OUT=9000;
const _APX_IV_MS={'1m':60000,'3m':180000,'5m':300000,'15m':900000,'30m':1800000,'1h':3600000,'2h':7200000,'4h':14400000,'6h':21600000,'8h':28800000,'12h':43200000,'1d':86400000,'3d':259200000,'1w':604800000,'1M':2592000000};
const _APX_SUB={'1m':60,'3m':20,'5m':12,'15m':4,'30m':2};
function _apxLiveBtc(){try{const e=prices.get('BTCUSDT');const p=Number(e&&(e.price!=null?e.price:e.c));if(p>0&&e&&Number(e.updatedAt)>0&&Date.now()-Number(e.updatedAt)<120000)return p;}catch(_){}return _apxBtcLast>0?_apxBtcLast:0;}
function _apxSynthShape(hourStart){
  const rnd=_apxRand(_apxSeed('apx-month-fallback-v1')),n=APX_MONTH_HOURS+1,bars=[];let c=1;
  for(let i=0;i<n;i++){const o=c,drift=(rnd()-0.475)*0.011;c=Math.max(0.05,o*(1+drift));
    const hi=Math.max(o,c)*(1+rnd()*0.0035),lo=Math.min(o,c)*(1-rnd()*0.0035);
    bars.push({t:hourStart-(n-1-i)*_APX_HOUR,o,h:hi,l:lo,c,v:30000+rnd()*70000});}
  const c0=bars[bars.length-1].c;for(const b of bars){b.o/=c0;b.h/=c0;b.l/=c0;b.c/=c0;}
  return bars;
}
let _apxShape={at:0,bars:null,src:''},_apxShapeJob=null;
async function _apxFetchShape(){
  const now=Date.now(),hs=Math.floor(now/_APX_HOUR)*_APX_HOUR;let bars=null;
  try{
    const a=await bproxy.get('/api/v3/klines',{symbol:'BTCUSDT',interval:'1h',limit:1000},120000);
    if(Array.isArray(a)&&a.length>=100){
      const seen=new Set();bars=[];
      for(const k of a){const t=Math.floor(Number(k[0])/_APX_HOUR)*_APX_HOUR,o=Number(k[1]),h=Number(k[2]),l=Number(k[3]),c=Number(k[4]),v=Number(k[5]);
        if(!(t>0)||!(o>0)||!(h>0)||!(l>0)||!(c>0)||seen.has(t))continue;
        seen.add(t);bars.push({t,o,h:Math.max(h,o,c),l:Math.min(l,o,c),c,v:v>0?v:0});}
      bars.sort((x,y)=>x.t-y.t);
      if(bars.length>=100){
        while(bars.length&&bars[bars.length-1].t>hs)bars.pop();
        if(bars.length<100)bars=null;
        else{
          const last=bars[bars.length-1];
          if(last.t<hs)bars.push({t:hs,o:last.c,h:last.c,l:last.c,c:last.c,v:0});
          const cur=bars[bars.length-1],live=_apxLiveBtc();
          if(live>0){cur.c=live;if(live>cur.h)cur.h=live;if(live<cur.l)cur.l=live;}
          bars=bars.slice(-(APX_MONTH_HOURS+1));
          bars=_apxVolatilize(bars,APX_VOL);
        }
      }else bars=null;
    }
  }catch(_){bars=null;}
  const useBtc=!!bars;
  if(!useBtc){
    if(_apxShape.bars&&_apxShape.src==='btc')return {at:now,bars:_apxShape.bars,src:'btc'};
    bars=_apxSynthShape(hs);
  }
  const c0=bars[bars.length-1].c;for(const b of bars){b.o/=c0;b.h/=c0;b.l/=c0;b.c/=c0;}
  return {at:now,bars,src:useBtc?'btc':'synth'};
}
function apxShapeSync(){
  if(!_apxShape.bars){const hs=Math.floor(Date.now()/_APX_HOUR)*_APX_HOUR;_apxShape={at:0,bars:_apxSynthShape(hs),src:'synth'};}
  if(!_apxShapeJob)_apxShapeJob=_apxFetchShape().then(s=>{_apxShape=s;return s;}).catch(()=>null).finally(()=>{_apxShapeJob=null;});
  return _apxShape;
}
async function apxShape(){
  const now=Date.now();
  if(_apxShape.bars&&now-_apxShape.at<120000)return _apxShape;
  if(!_apxShapeJob)_apxShapeJob=_apxFetchShape().then(s=>{_apxShape=s;return s;}).catch(()=>null).finally(()=>{_apxShapeJob=null;});
  if(!_apxShape.bars){
    let timer;const s=await Promise.race([_apxShapeJob,new Promise(r=>{timer=setTimeout(()=>r(null),5000);})]);clearTimeout(timer);
    if(s)return s;apxShapeSync();
  }
  return _apxShape;
}
function _apxSubdivide(hb,k,ivMs){
  const rnd=_apxRand(_apxSeed('apxsub'+hb.t+':'+k));
  const o=hb.o,c=hb.c,hi=hb.h,lo=hb.l,span=Math.max(hi-lo,Math.max(1e-9,c*0.0012));
  const pts=[o];
  for(let i=1;i<k;i++){const base=o+(c-o)*(i/k),env=Math.sqrt(i*(k-i))/k;
    let p=base+(rnd()*2-1)*span*0.9*env;if(p>hi)p=hi;if(p<lo)p=lo;pts.push(p);}
  pts.push(c);
  const bars=[];
  for(let j=0;j<k;j++){const bo=pts[j],bc=pts[j+1];
    let bh=Math.min(hi,Math.max(bo,bc)+rnd()*span*0.22),bl=Math.max(lo,Math.min(bo,bc)-rnd()*span*0.22);
    bars.push({t:hb.t+j*ivMs,o:bo,h:bh,l:bl,c:bc,v:0});}
  bars[Math.min(k-1,Math.floor(rnd()*k))].h=hi;
  bars[Math.min(k-1,Math.floor(rnd()*k))].l=lo;
  for(const b of bars){const mx=Math.max(b.o,b.c),mn=Math.min(b.o,b.c);if(b.h<mx)b.h=mx;if(b.l>mn)b.l=mn;if(b.h>hi)b.h=hi;if(b.l<lo)b.l=lo;}
  let tot=0;const ws=[];
  for(const b of bars){const w=Math.abs(b.c-b.o)+span*0.12*(0.5+rnd());ws.push(w);tot+=w;}
  const v=hb.v>0?hb.v:k;
  for(let j=0;j<k;j++)bars[j].v=tot>0?v*ws[j]/tot:v/k;
  return bars;
}
function _apxAggregate(hb,stepMs){
  const map=new Map();
  for(const b of hb){const t=Math.floor(b.t/stepMs)*stepMs;let g=map.get(t);
    if(!g){g={t,o:b.o,h:b.h,l:b.l,c:b.c,v:b.v};map.set(t,g);}
    else{if(b.h>g.h)g.h=b.h;if(b.l<g.l)g.l=b.l;g.c=b.c;g.v+=b.v;}}
  return [...map.values()].sort((a,b)=>a.t-b.t);
}
const _apxIvMemo=new WeakMap();
function apxRatioBars(shape,interval){
  let m=_apxIvMemo.get(shape);if(!m){m=new Map();_apxIvMemo.set(shape,m);}
  if(m.has(interval))return m.get(interval);
  const hb=shape.bars,ivMs=_APX_IV_MS[interval]||900000,k=_APX_SUB[interval];
  let out;
  if(k){const need=Math.ceil(_APX_MAX_OUT/k)+2,src=hb.length>need?hb.slice(-need):hb;out=[];
    for(const b of src){const sub=_apxSubdivide(b,k,ivMs);for(const s of sub)out.push(s);}}
  else if(interval==='1h'){out=hb.map(b=>({t:b.t,o:b.o,h:b.h,l:b.l,c:b.c,v:b.v}));}
  else{out=_apxAggregate(hb,ivMs);}
  m.set(interval,out);return out;
}
// ---- APX price ramp: admin price changes glide over an hour instead of jumping ----
const APX_RAMP_MS=Math.max(0,Number(process.env.APX_RAMP_MS)||60000); // افتراضي: الحركة تكتمل خلال دقيقة
const APX_VOL=Math.max(1,Math.min(3,Number(process.env.APX_VOL)||1.6));
const _APX_RAMP_FILE=join(__dirname,'data','apx-price-ramps.json');
let _apxRamp=null,_apxRamps=[];
try{const j=JSON.parse(readFileSync(_APX_RAMP_FILE,'utf8'));if(Array.isArray(j))_apxRamps=j.filter(r=>r&&r.startAt>0&&r.endAt>r.startAt&&r.f>0).slice(-80);}catch(_){}
function _apxSaveRamps(){try{mkdirSync(join(__dirname,'data'),{recursive:true});writeFileSync(_APX_RAMP_FILE,JSON.stringify(_apxRamps.slice(-80)));}catch(_){}}
function _apxRampG(r,t){if(t<=r.startAt)return 1;if(t>=r.endAt)return r.f;const u=(t-r.startAt)/(r.endAt-r.startAt);return Math.pow(r.f,u*u*(3-2*u));}
function _apxRampAt(now){if(!_apxRamp)return null;const r=_apxRamp,u=Math.min(1,Math.max(0,(now-r.startAt)/Math.max(1,r.endAt-r.startAt))),e=u*u*(3-2*u);return {price:+(r.from*Math.pow(r.to/r.from,e)).toFixed(6),chg:+(r.chgFrom+(r.chgTo-r.chgFrom)*e).toFixed(2),done:u>=1,u:e};}
function _apxRampScale(t,now){if(!_apxRamps.length)return 1;const tt=Math.min(t,now);let s=1;for(const r of _apxRamps){const g=_apxRampG(r,tt),gn=_apxRampG(r,now);if(gn>0)s*=g/gn;}return s;}
let _apxChgSyncUntil=0;
// وضع «اتجاه الشارت»: عندما يحدّد الأدمن نسبة التغيّر 24س بنفسه تبقى ثابتة
// (وتتحكّم باتجاه آخر 24 ساعة على الشارت)؛ وإلا تُزامَن تلقائياً مع تغيّر الشارت الفعلي.
let _apxChgManual=false;
const _APX_CHG_MODE_FILE=join(__dirname,'data','apx-chg-mode.json');
try{const _cm=JSON.parse(readFileSync(_APX_CHG_MODE_FILE,'utf8'));_apxChgManual=!!(_cm&&_cm.manual);}catch(_){}
function _apxSetChgManual(v){
  _apxChgManual=!!v;
  try{mkdirSync(join(__dirname,'data'),{recursive:true});writeFileSync(_APX_CHG_MODE_FILE,JSON.stringify({manual:_apxChgManual,at:Date.now()}));}catch(_){}
}
function _apxChartChg(){const sh=_apxShape;if(!sh||!sh.bars)return null;const now=Date.now(),t24=now-_APX_DAY,bars=sh.bars;let r=null;for(let i=bars.length-1;i>=0;i--){if(bars[i].t<=t24){r=bars[i].c;break;}}if(r==null)return null;const ratio=r*_apxRampScale(t24,now);if(!(ratio>0))return null;return +((1/ratio-1)*100).toFixed(2);}
function _apxVolatilize(bars,k){if(!(k>1.001)||!Array.isArray(bars)||!bars.length)return bars;const out=[];let prev=bars[0].o;for(const b of bars){const r=Math.log(b.c/Math.max(1e-12,b.o)),c=prev*Math.exp(r*k),up=Math.max(0,b.h-Math.max(b.o,b.c))/Math.max(1e-12,b.c),dn=Math.max(0,Math.min(b.o,b.c)-b.l)/Math.max(1e-12,b.c);out.push({t:b.t,o:prev,h:Math.max(prev,c)*(1+up*k),l:Math.min(prev,c)*(1-dn*k),c,v:b.v});prev=c;}return out;}
function apxMonthSeries(shape,interval,limit,endTime){
  const ivMs=_APX_IV_MS[interval]||900000,all=apxRatioBars(shape,interval),cfg=apx.config()||{};
  const P=Number(cfg.price)>0?Number(cfg.price):1,chg=Number(cfg.chg)||0,now=Date.now();
  const t24=now-_APX_DAY,_hb=shape.bars;
  // آخر شمعة معروضة + شمعة «قبل 24 ساعة» — على نفس دقّة الفاصل المطلوب (1س، 15د، 4س…)
  const lastB=all.length?all[all.length-1]:null;
  const tLC=lastB?lastB.t+ivMs:now;
  let rB=lastB;for(let i=all.length-1;i>=0;i--){if(all[i].t<=t24){rB=all[i];break;}}
  const tRC=rB?rB.t+ivMs:tLC;
  const baseLast=lastB?lastB.c*_apxRampScale(tLC,now):1;
  const baseRef=rB?rB.c*_apxRampScale(tRC,now):baseLast;
  // نضبط المضاعف بحيث يكون (إغلاق آخر شمعة / إغلاق شمعة المرجع) - 1 = chg بالضبط
  const D=Math.log((baseRef>1e-12&&baseLast>0)?(baseLast/(baseRef*(1+chg/100))):1);
  const tA=tRC-7*_APX_DAY,riseSpan=Math.max(1,tRC-tA),decSpan=Math.max(1,tLC-tRC);
  // آخر 24 ساعة: يذوب من exp(D) عند إغلاق شمعة المرجع إلى 1 بالضبط عند إغلاق آخر شمعة، قبلها يصعد على 7 أيام
  const fac=t=>{if(!(Math.abs(D)>1e-6)||t<=tA||t>=tLC)return 1;const w=t<tRC?(t-tA)/riseSpan:(tLC-t)/decSpan;return Math.exp(D*Math.max(0,Math.min(1,w)));};
  let v24=0;for(let i=all.length-1;i>=0;i--){if(all[i].t>=t24)v24+=all[i].v;else break;}
  const volUsd=Number(cfg.vol)>0?Number(cfg.vol):1850000,vScale=v24>0?(volUsd/P)/v24:1;
  let sel=endTime!=null?all.filter(b=>b.t<=endTime):all;
  sel=sel.slice(-Math.max(1,Math.min(_APX_MAX_OUT,Math.floor(Number(limit)||500))));
  const out=[];
  for(const b of sel){
    const fo=fac(b.t),fc=fac(b.t+ivMs),fm=fac(b.t+ivMs/2);
    const so=_apxRampScale(b.t,now),sc=_apxRampScale(b.t+ivMs,now),sm=_apxRampScale(b.t+ivMs/2,now);
    let o=b.o*P*so*fo,c=b.c*P*sc*fc,h=b.h*P*sm*fm,l=b.l*P*sm*fm;
    const mx=Math.max(o,c),mn=Math.min(o,c);if(h<mx)h=mx;if(l>mn)l=mn;
    const v=Math.max(1,Math.round(b.v*vScale));
    out.push([b.t,+o.toFixed(6),+h.toFixed(6),+l.toFixed(6),+c.toFixed(6),v,b.t+ivMs-1,+(v*(o+h+l+c)/4).toFixed(2)]);
  }
  return out;
}
async function apxMonthBars(interval,limit,endTime){return apxMonthSeries(await apxShape(),interval,limit,endTime);}
function apxMonthBarsSync(interval,limit,endTime){return apxMonthSeries(apxShapeSync(),interval,limit,endTime);}
async function apxMonthPoints(limit){const b=await apxMonthBars('1h',Math.min(720,Math.max(24,Number(limit)||500)));return b.map(k=>({t:k[0],price:k[4]}));}
const _apxTradesMemo={key:'',at:0,data:null};
function apxRecentTrades(limit){
  const now=Date.now(),lim=Math.min(100,Math.max(10,Number(limit)||50));
  if(_apxTradesMemo.data&&_apxTradesMemo.key===lim&&now-_apxTradesMemo.at<800)return _apxTradesMemo.data;
  const px=Number(apx.config().price)||0;
  if(!(px>0))return {symbol:'APXUSDT',source:'Apex',at:now,trades:[]};
  const step=650,rows=[];let i=Math.floor(now/step),guard=0;
  while(rows.length<lim&&guard<lim*3){
    const rnd=_apxRand(_apxSeed('apxt'+i));
    const t=i*step+Math.floor(rnd()*step);
    if(t<=now){
      const r2=_apxRand(_apxSeed('apxtd'+i));
      const p=+(px+(r2()-0.5)*0.0024*px).toFixed(6);
      const q=+(Math.pow(10,1+r2()*2.4)).toFixed(4);
      rows.push({p,q,t,buy:r2()>0.48});
    }
    i--;guard++;
  }
  rows.sort((a,b)=>a.t-b.t);
  const data={symbol:'APXUSDT',source:'Apex',at:now,trades:rows.slice(-lim)};
  _apxTradesMemo.key=lim;_apxTradesMemo.at=now;_apxTradesMemo.data=data;
  return data;
}
let _apxPersistTail=Promise.resolve();
let _apxMarketSavedAt=0,_apxBackgroundPending=null;
const APX_MARKET_SAVE_MS=Math.max(300000,Number(process.env.APX_MARKET_SAVE_MS)||900000);
function persistApxSnapshot({background=false}={}){
 // Background market ticks do not enqueue full JSON snapshots every second.
 // Explicit durable callers keep their existing immediate write semantics.
 if(background){if(_apxBackgroundPending)return _apxBackgroundPending;if(Date.now()-_apxMarketSavedAt<APX_MARKET_SAVE_MS)return Promise.resolve();}
 const task=_apxPersistTail.then(async()=>{
  if(PERSIST_RO||_restoreInProgress)throw Error('apx_storage_unavailable');
  const snapshot=JSON.stringify(apx.data),hash=_persistHash(snapshot);
  if(_lastSnapshotHash['apex-apx.json']===hash)return;
  await pool.query('INSERT INTO kv_store (k,v,updated_at) VALUES (?,?,?) ON DUPLICATE KEY UPDATE v=VALUES(v),updated_at=VALUES(updated_at)',['apex-apx.json',snapshot,Date.now()]);
  _lastSnapshotHash['apex-apx.json']=hash;_snapshotBaseline.set('apex-apx.json',snapshot);_apxMarketSavedAt=Date.now();
 });_apxPersistTail=task.catch(()=>{});
 if(background){_apxBackgroundPending=task;task.finally(()=>{if(_apxBackgroundPending===task)_apxBackgroundPending=null;}).catch(()=>{});}
 return task;
}
import mysql from 'mysql2/promise';
import * as ledger from './lib/ledger.js';
import { AsyncLocalStorage } from 'node:async_hooks';
// سياق الطلب الحالي: نعرف منه أي مسار سبّب تغيير الرصيد، فنصنّف الحركة
// في سجل المحفظة (إيداع/سحب/تحويل/تداول/عمولة...) بدل تسمية عامة.
const reqCtx = new AsyncLocalStorage();

// خرائط تصنيف الحركة حسب المسار الذي أنتجها (كود قصير يُخزَّن في الدفتر)
const TX_PATH_CODES = [
  ['/api/wallet/withdraw', 'wd'], ['/api/wallet/deposit', 'dep'],
  ['/api/wallet/convert', 'conv'], ['/api/wallet/transfer', 'xfer'],
  ['/api/wallet/internal', 'xfer'], ['/api/wallet/swap', 'conv'],
  ['/api/wallet/futures', 'fut'], ['/api/futures', 'fut'],
  ['/api/wallet/order', 'trade'], ['/api/orders', 'trade'], ['/api/trade', 'trade'], ['/api/stocks/trade', 'trade'],
  ['/api/copy', 'copy'], ['/api/wallet/fee', 'fee'], ['/api/admin', 'adm'],
];
function txCodeForPath(p, d) {
  const path = String(p || '');
  for (const pair of TX_PATH_CODES) {
    if (path === pair[0] || path.startsWith(pair[0] + '/') || path.startsWith(pair[0] + '?')) {
      if (pair[1] === 'adm') return d >= 0 ? 'adm_c' : 'adm_d';
      return pair[1];
    }
  }
  return '';
}
function ledgerKind(d, method) {
  let st = null;
  try { st = reqCtx.getStore(); } catch (e) { st = null; }
  const byPath = txCodeForPath(st && st.path, d);
  if (byPath) return byPath;
  if (method === 'addDeposit') return 'dep';
  if (method === 'debitBalance') return 'wd';
  return 'adj';
}

const _dbPools = DB_ACCOUNTS.map(a => mysql.createPool({ host: a.host, port: a.port, user: a.user, password: a.password, database: a.database, ssl: a.ssl, waitForConnections: true, connectionLimit: 10 }));
if (!_dbPools.length) throw new Error('DB_CONFIG_MISSING');
function _dbErrIsQuota(e) {
  const code = String((e && e.code) || '');
  const msg = String((e && e.message) || '').toLowerCase();
  if (['ER_RECORD_FILE_FULL','ER_DISK_FULL','ER_CON_COUNT_ERROR','ER_OUT_OF_SORTMEMORY','ER_HOST_IS_BLOCKED','ER_HOST_NOT_PRIVILEGED','ER_ACCESS_DENIED_ERROR','ER_SERVER_SHUTDOWN','PROTOCOL_CONNECTION_LOST','ECONNREFUSED','ECONNRESET','ETIMEDOUT','ENOTFOUND','EHOSTUNREACH','EPIPE'].includes(code)) return true;
  return /quota|disk full|no space|too many connections|max_user_connections|user .* exceeded|connection limit|out of memory|read only|service (is )?(unavailable|suspended|paused)|storage/.test(msg);
}
async function _dbRun(method, args) {
  const idx = dbActiveIdx;
  try { return await _dbPools[idx][method](...args); }
  catch (e) {
    if (DB_ACCOUNTS.length > 1 && _dbErrIsQuota(e)) {
      const next = (idx + 1) % DB_ACCOUNTS.length;
      console.warn('[db-failover] تعذّر على ' + DB_ACCOUNTS[idx].name + ' (' + (e.code || e.message) + ') → التحويل إلى ' + DB_ACCOUNTS[next].name);
      dbActiveIdx = next; _dbSaveActive();
      dbRuntime.lastError = { code: String(e.code || ''), message: String(e.message || '').slice(0, 200), at: Date.now(), from: idx };
      dbRuntime.switchedAt = Date.now(); dbRuntime.switches++;
      return await _dbPools[next][method](...args);
    }
    throw e;
  }
}
const pool = new Proxy({}, {
  get(_, prop) {
    if (prop === 'query' || prop === 'execute' || prop === 'getConnection') return (...a) => _dbRun(prop, a);
    if (prop === 'end') return () => Promise.all(_dbPools.map(p => p.end().catch(() => {})));
    if (prop === '__isDbFailoverProxy') return true;
    const p = _dbPools[dbActiveIdx] || _dbPools[0];
    const v = p[prop];
    return typeof v === 'function' ? v.bind(p) : v;
  }
});

const sqlTransferMeter=createSqlTransferMeter(pool);

// ============================================================
// مزامنة الأرصدة إلى جدول wallets في MySQL
// — الدفتر الحيّ (store) هو المصدر الرسمي، وهذه الدالة
//   تعكس كل عملة يملكها/اشتراها المستخدم إلى صفّ في
//   wallets (صفّ لكل عملة) فيظهر الرصيد ويتحدّث في قاعدة
//   البيانات مباشرة (DBeaver / لوحة الأدمن).
// ============================================================
// ============================================================
//  حارس جدول wallets — نقطة الكتابة الوحيدة (مسؤولية واحدة)
//  قبل هذا الحارس كان كل مسار يكتب صفّه بنفسه، وبعضها يستخدم
//  ON DUPLICATE KEY بلا مفتاح UNIQUE فعلي على قاعدة البيانات،
//  فكانت كل كتابة تُنشئ صفاً جديداً (7 صفوف USDT = 6000$ وهمية).
//  الآن: (فرق) لكل تغيّر رصيد يُجمع ويُكتب مرة واحدة لكل مستخدم
//  عبر upsert واحد، ثم يتم التحقق أن الجدول فعلاً صار له UNIQUE
//  وإن لم يكن يضيفه — فلا يمكن أن تعود المشكلة.
// ============================================================
const WALLET_CUR_RE = /^[A-Z0-9]{2,12}$/;
const _lastWalletSync = {}; // تهدئة مزامنة القراءة: مرة كل 60ث لكل مستخدم
let walletsUqState = 0; // 0 = لم يُفحص، 1 = موجود، 2 = تعذّر إضافته

let _walletUniqueFlight=null;
async function ensureWalletsUnique(){if(walletsUqState)return walletsUqState===1;if(!_walletUniqueFlight)_walletUniqueFlight=ensureWalletsUniqueOnce();return _walletUniqueFlight;}
async function ensureWalletsUniqueOnce() {
  if (walletsUqState) return walletsUqState === 1;
  try {
    const [idx] = await pool.query(
      "SELECT COUNT(*) AS n FROM information_schema.statistics " +
      "WHERE table_schema = DATABASE() AND table_name = 'wallets' AND non_unique = 0 " +
      "AND column_name IN ('user_id','currency') AND index_name <> 'PRIMARY'");
    const hasComposite = Number(idx[0] && idx[0].n) >= 2;
    // مفتاح UNIQUE رئيسي آخر (id) لا يكفي — لازم فهرس يغطّي العمودين
    const [anyUnique] = await pool.query(
      "SELECT index_name, GROUP_CONCAT(column_name ORDER BY seq_in_index) AS cols " +
      "FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = 'wallets' " +
      "AND non_unique = 0 GROUP BY index_name");
    const ok = hasComposite || (anyUnique || []).some((r) => {
      const cols = String(r.cols || '').toLowerCase();
      return r.index_name !== 'PRIMARY' && cols.indexOf('user_id') >= 0 && cols.indexOf('currency') >= 0;
    });
    if (ok) { walletsUqState = 1; return true; }
    // لا UNIQUE: نظّف التكرار (احتفظ بأقدم صف) ثم أضف المفتاح
    await pool.query(
      'DELETE w FROM wallets w JOIN (' +
      ' SELECT user_id, currency, MIN(id) AS keep_id FROM wallets GROUP BY user_id, currency' +
      ') k ON k.user_id = w.user_id AND k.currency = w.currency WHERE w.id <> k.keep_id');
    await pool.query('ALTER TABLE wallets ADD UNIQUE KEY uq_user_currency (user_id, currency)');
    walletsUqState = 1;
    console.log('[wallets] أُضيف مفتاح UNIQUE(user_id, currency) ونُظّف التكرار');
    return true;
  } catch (e) {
    walletsUqState = 2;
    console.warn('[wallets] تعذّر تأكيد UNIQUE(user_id, currency):', e.message);
    return false;
  }
}

// مزامنة جدول wallets — مرآة للقراءة فقط، لا مصدر للأرصدة أبداً.
//  • ensureWalletsUnique أولاً: بلا UNIQUE(user_id,currency) كل كتابة
//    تُنشئ صفاً جديداً → صفوف مكرّرة وتضخيم في التقارير.
//  • نكتب القيمة الحالية لكل عملة (upsert)، ثم نصفّر أي عملة لم تبق
//    موجودة حتى لا تبقى "عملات شبح" في الجدول.
const _walletMirrorCache=new Map();
async function walletsMirrorUser(uid, balances) {
  if (PERSIST_RO) return;
  const userId = Number(uid);
  if (!Number.isFinite(userId) || !userId) return;
  try {
    if(!await ensureWalletsUnique())throw Error('wallet_unique_required');
    const entries = Object.entries(balances || {})
      .map(function (kv) { return [String(kv[0]).toUpperCase().slice(0, 12), Number(kv[1]) || 0]; })
      .filter(function (e) { return WALLET_CUR_RE.test(e[0]) && Number.isFinite(e[1]); });

    const old=_walletMirrorCache.get(String(uid));const next=new Map(entries.map(([c,a])=>[c,a>0?+a.toFixed(8):0]));
    for (const [cur, amt] of entries) {
      const val = amt > 0 ? +amt.toFixed(8) : 0;if(old&&old.get(cur)===val)continue;
      await pool.query(
        'INSERT INTO wallets (user_id, currency, balance, locked_balance, updated_at) VALUES (?, ?, ?, 0, NOW()) ' +
        'ON DUPLICATE KEY UPDATE balance = VALUES(balance), updated_at = NOW()',
        [userId, cur, val]
      );
    }
    const keep = entries.map(function (e) { return e[0]; });
    const membershipChanged=!old||[...old.keys()].sort().join('|')!==keep.slice().sort().join('|');
    if(membershipChanged){if (keep.length) {
      await pool.query(
        'UPDATE wallets SET balance = 0, updated_at = NOW() WHERE user_id = ? AND currency NOT IN (?)',
        [userId, keep]);
    } else {
      await pool.query('UPDATE wallets SET balance = 0, updated_at = NOW() WHERE user_id = ?', [userId]);
    }}_walletMirrorCache.set(String(uid),next);
  } catch (err) {
    console.error('Error in walletsMirrorUser:', err && err.message);
  }
}

// ---- تجميع الكتابات: تغييرات كثيرة خلال 400ms ← كتابة واحدة ----
const _walletDirty = new Set();
let _walletTimer = null;
function queueWalletMirror(userId) {
  if (PERSIST_RO) return;
  const id = String(userId);
  if (!id || id === 'undefined') return;
  _walletDirty.add(id);
  if (_walletTimer) return;
  _walletTimer = setTimeout(flushWalletMirror, 400);
  if (_walletTimer && typeof _walletTimer.unref === 'function') _walletTimer.unref();
}
async function flushWalletMirror(){return futuresService?futuresService.snapshotWrite(flushWalletMirrorUnlocked):flushWalletMirrorUnlocked();}
async function flushWalletMirrorUnlocked() {
  if (_walletTimer) { clearTimeout(_walletTimer); _walletTimer = null; }
  const ids = Array.from(_walletDirty);
  _walletDirty.clear();
  for (const id of ids) {
    try {
      const su = store.findUserById(id);
      if (su) await walletsMirrorUser(su.uid || id, su.balances || {});
    } catch (e) { /* غير قاتل: الدفتر الحيّ يبقى المصدر الرسمي */ }
  }
}

// اربط كل تغيير رصيد في الدفتر بمزامنة فورية إلى wallets.
(function hookWalletSync() {
  const methods = ['applyDeltas', 'addDeposit', 'debitBalance', 'setBalances'];
  for (const m of methods) {
    if (typeof store[m] !== 'function') continue;
    const orig = store[m].bind(store);
    store[m] = function (...args) {
      let before = {};
      try {
        const su0 = store.findUserById(String(args[0]));
        if (su0 && su0.balances) before = Object.assign({}, su0.balances);
      } catch (e) {}
      const r = orig(...args);
      if (r) {
        try {
          const su = store.findUserById(String(args[0]));
          if (su) {
            queueWalletMirror(su.uid || args[0]);
            logBalanceDiff(args[0], before, su.balances || {}, m, su);
          }
        } catch (e) {}
        // ═══ دفتر الأستاذ الدائم (ledger) ═══
        // نكتب كل فرق رصيد كصفّ مستقل في MySQL فوراً. الصفوف الصغيرة
        // لا تُطمس بالكتابة فوقها، وتُستعاد الأرصدة منها كاملة عند الإقلاع.
        try {
          const ledgerUser = store.findUserById(String(args[0]));
          const after = (ledgerUser && ledgerUser.balances && typeof ledgerUser.balances === 'object') ? ledgerUser.balances : {};
          const keys = new Set([].concat(Object.keys(before || {}), Object.keys(after)));
          for (const cur of keys) {
            const b = Number((before || {})[cur]) || 0;
            const a = Number(after[cur]) || 0;
            const d = a - b;
            if (Math.abs(d) > 1e-10) {
              const pending=ledger.record(String(args[0]),cur,d,ledgerKind(d,m),null,null);_walletLedgerWrites.add(pending);pending.finally(()=>_walletLedgerWrites.delete(pending)).catch(()=>{});
            }
          }
        } catch (e) {}
        // حفظ فوري لمّي إلى قاعدة البيانات بعد كل تغير رصيد.
        // ضروري: Render يقتل العملية (SIGKILL) خلال ثوانٍ عند إعادة النشر
        // ولا ينطر الحفظ الدوري (30ث) ولا يضمن SIGTERM — فبدونه يضيع
        // آخر رصيد شُحن. هنا نكتب فوراً حتى لو نام السيرفر بعد ثانية.
        try {
          if (!PERSIST_RO) {
            const pData = join(DATA_DIR, 'apex-data.json');
            const cData = readFileSync(pData, 'utf8');
            if (cData && cData.trim()) {
              persistPlatformSnapshot().catch(function (e) {console.warn('[persist-financial]',e.message);});
            }
          }
        } catch (e) {}
      }
      return r;
    };
  }
})();

// ---- حفظ لقطة دورية من ملفات data/ إلى قاعدة البيانات (دائم) ----
// يرفع كل ملف تغيّر فقط (بمقارنة بصمة)؛ فالأرصدة والعملات والأوامر
// تُحفظ خلال ثوانٍ من أي تغيير ثم تُستعاد بالكامل عند الإقلاع.
let _checkpointTail=Promise.resolve();
function snapshotDataToDb(force,selected=PERSIST_FILES){const job=_checkpointTail.then(()=>snapshotDataToDbUnlocked(force,selected));_checkpointTail=job.catch(()=>{});return job;}
async function snapshotDataToDbUnlocked(force, selected=PERSIST_FILES) {
  if (_restoreInProgress) return;
  // المثيل للقراءة فقط لا يكتب أي لقطة (منع split-brain)
  if (PERSIST_RO) return;
  try {
    for (const f of selected) {
      if(f==='apex-apx.json'){await persistApxSnapshot({background:!force});continue;}
      const p = join(DATA_DIR, f);
      if (!existsSync(p)) continue;
      let content = '';
      try { content = readFileSync(p, 'utf8'); } catch (e) { continue; }
      if (!content || content.trim() === '') continue;
      // ملف السوق الضخم: لا يُكتب أكثر من مرة كل 5 دقائق (توفير المساحة)
      // لكن يُحفظ فوراً عند force (الإطفاء/النشر).
      if (!force && MARKET_THROTTLE_MS && _marketLastSave[f]) {
        const since = Date.now() - _marketLastSave[f];
        if (since < MARKET_THROTTLE_MS) continue;
      }
      const h = _persistHash(content);
      if (_lastSnapshotHash[f] === h) continue;
      // حارس مانع للطمس: لا تستبدل صفّاً غنيّاً بمحتوى فارغ/أصغر بكثير
      const existing=_snapshotBaseline.get(f);
      if(_snapshotWouldWipe(existing,content)){console.warn('[persist] rejected destructive snapshot',f);continue;}
      if(f==='apex-data.json'){await persistPlatformSnapshot();continue;}
      await pool.query(
        'INSERT INTO kv_store (k, v, updated_at) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE v=VALUES(v), updated_at=VALUES(updated_at)',
        [f, content, Date.now()]);
      _lastSnapshotHash[f] = h;_snapshotBaseline.set(f,content);
      if (f === 'apex-apx.json') _marketLastSave[f] = Date.now();
      // سطر مختصر: اسم الملف فقط (بدون بايتات) لتوفير مساحة السجلات على الخطة المجانية
      console.log('[persist] ~', f);
    }
  } catch (e) { console.warn('[persist] تعذّر حفظ اللقطة:', e.message);throw e; }
}
// لقطة دورية كل 30 ثانية (الحفظ الفوري عند تغير الرصيد يغطي اللحظات الحرجة)
const dirtyPersistence=new DirtyPersistence({flush:keys=>snapshotDataToDb(false,keys),delayMs:Math.max(1000,Number(process.env.PERSIST_DEBOUNCE_MS)||5000)});
store.onSave=()=>{if(!PERSIST_RO)dirtyPersistence.mark('apex-data.json');adminLive.fileChanged('apex-data.json');};
// Directory watcher observes atomic rename writes. A local metadata-only fallback catches missed events.
mkdirSync(DATA_DIR,{recursive:true});
let persistenceWatcher=null;try{persistenceWatcher=watch(DATA_DIR,(event,name)=>{if(name&&PERSIST_FILES.includes(String(name))){dirtyPersistence.mark(String(name));adminLive.fileChanged(name);}});persistenceWatcher.unref?.();}catch(e){console.warn('[persist-watch] using metadata fallback',e.code||'unavailable');}
const _fileTimes=new Map();
function findDirtyFiles(){for(const f of PERSIST_FILES){try{const stat=statSync(join(DATA_DIR,f)),stamp=stat.mtimeMs+':'+stat.size;if(_fileTimes.get(f)!==stamp){_fileTimes.set(f,stamp);dirtyPersistence.mark(f);}}catch(_){}}}
findDirtyFiles();const persistenceScan=setInterval(findDirtyFiles,300000);persistenceScan.unref();
// لقطة نهائية عند إيقاف الخادم (Render يرسل SIGTERM قبل إعادة النشر)
// ننتظر الحفظ فعلياً قبل الخروج، مع مهلة قصيرة حتى لا يعلّق الإطفاء.
let _persistFinalDone = false;
async function _persistFinalSnapshot(sig) {
  if (_persistFinalDone) return; _persistFinalDone = true;dirtyPersistence.stop();persistenceWatcher?.close();clearInterval(persistenceScan);futuresService?.stop?.();
  if (!PERSIST_RO) {
    try {
      await Promise.race([
        snapshotDataToDb(true),
        new Promise(function (r) { setTimeout(r, 6000); }),
      ]);
    } catch (e) {}
  }
  console.log('[persist] لقطة نهائية عند', sig);
  process.exit(0);
}
process.on('SIGTERM', function () { _persistFinalSnapshot('SIGTERM'); });
process.on('SIGINT', function () { _persistFinalSnapshot('SIGINT'); });

// ============================================================
//  النسخ الاحتياطي اليدوي فقط (MANUAL BACKUP)
//  kv_backups يحتفظ بنسخ تاريخية تُنشأ بطلب الأدمن حصراً.
//  الحفظ الحي kv_store وحماية الأرصدة تبقيان كما هما.
// ============================================================
const BACKUP_KEEP = 7;          // أقصى عدد نسخ محفوظة (توفير مساحة على الخطة المجانية)
let _backupTableReady = false;

// ============================================================
//  جدول مراقبة الأرصدة (balance_checks)
// ------------------------------------------------------------
//  في كل إقلاع + كل 10 دقائق نسجّل "بصمة" حالة الأرصدة:
//  عدد المستخدمين، إجمالي الرصيد، وعدد العملات. فوراً نلفت
//  النظر إذا انهار العدد بعد إعادة التشغيل (الفقدان). الجدول في
//  قاعدة البيانات الدائمة فيبقى مرئياً في DBeaver دائماً.
//  كما نخزّن أحدث "حالة سليمة" كاملة (kv_safeguard) ونستعيد
//  منها تلقائياً لو أقلعنا على حالة فارغة/أضعف بكثير.
// ============================================================
let _balCheckReady = false;
let _previousBalanceCheck=null,_balanceCheckLoaded=false,_balanceCheckSignature=null;
async function _ensureBalCheckTable() {
  if (_balCheckReady) return;
  await pool.query(
    'CREATE TABLE IF NOT EXISTS balance_checks (' +
    'id BIGINT AUTO_INCREMENT PRIMARY KEY, at BIGINT, reason VARCHAR(40), ' +
    'users INT, currencies INT, total_balance DOUBLE, zero_users INT, ' +
    'fingerprint VARCHAR(190), status VARCHAR(20), note VARCHAR(190)) ' +
    'ENGINE=InnoDB DEFAULT CHARSET=utf8mb4');
  _balCheckReady = true;
}
// احسب ملخّص الأرصدة الحالية من الدفتر الحيّ.
function balanceSummary() {
  let users = 0, currencies = 0, total = 0, zeroUsers = 0;
  const curSet = new Set();
  try {
    const list = (store && store.db && Array.isArray(store.db.users)) ? store.db.users : [];
    for (const u of list) {
      users++;
      const bal = u.balances || {};
      let sum = 0, has = false;
      for (const k in bal) { const n = Number(bal[k]) || 0; if (n > 0) { has = true; sum += n; curSet.add(String(k).toUpperCase()); } }
      total += sum;
      if (!has) zeroUsers++;
    }
  } catch (e) {}
  currencies = curSet.size;
  // بصمة مختصرة (عدد مستخدمين + مجموع مقرّب) لكشف التغيّر المفاجئ
  const fingerprint = users + 'u/' + currencies + 'c/' + Math.round(total);
  return { users, currencies, total: +total.toFixed(6), zeroUsers, fingerprint };
}
// سجّل نقطة مراقبة. status يُحسب بمقارنة أحدث سجل سابق.
let _balanceCheckTail=Promise.resolve();
function recordBalanceCheck(reason){const job=_balanceCheckTail.then(()=>recordBalanceCheckUnlocked(reason));_balanceCheckTail=job.catch(()=>{});return job;}
async function recordBalanceCheckUnlocked(reason) {
  if (PERSIST_RO) return null;
  try {
    const s=balanceSummary(),signature=JSON.stringify(s);if(reason!=='boot'&&signature===_balanceCheckSignature)return s;
    await _ensureBalCheckTable();
    // آخر سجل
    if(!_balanceCheckLoaded){const [pr]=await pool.query('SELECT users, total_balance, status FROM balance_checks ORDER BY id DESC LIMIT 1');_previousBalanceCheck=pr[0]||null;_balanceCheckLoaded=true;}
    const prev=_previousBalanceCheck;
    let status = 'ok', note = '';
    if (prev && Number(prev.users) >= 2) {
      const prevU = Number(prev.users) || 0;
      const prevT = Number(prev.total_balance) || 0;
      if (s.users < prevU) { status = 'DROP'; note = 'انخفاض عدد المستخدمين من ' + prevU + ' إلى ' + s.users; }
      else if (prevT > 0 && s.total < prevT * 0.5) { status = 'DROP'; note = 'انهيار إجمالي الأرصدة من $' + prevT + ' إلى $' + s.total; }
    }
    await pool.query(
      'INSERT INTO balance_checks (at, reason, users, currencies, total_balance, zero_users, fingerprint, status, note) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [Date.now(), String(reason || 'periodic').slice(0, 40), s.users, s.currencies, s.total, s.zeroUsers, s.fingerprint, status, note.slice(0, 190)]);
    _previousBalanceCheck={users:s.users,total_balance:s.total,status};_balanceCheckSignature=signature;
    if (status === 'DROP') {
      console.error('[balance-check] تحذير: انخفاض في الأرصدة عند', reason, '→', note);
      try { pushAdminAlert({ kind: 'balance_drop', severity: 'critical', title: 'انخفاض في الأرصدة', body: note }); } catch (e) {}
    } else {
      console.log('[balance-check]', reason, '→', s.fingerprint, '(' + status + ')');
    }
    return s;
  } catch (e) { console.warn('[balance-check] تعذّر التسجيل:', e.message); return null; }
}
// كل 30 دقيقة نقطة مراقبة (تخفيف الضغط على قاعدة البيانات على الخطة المجانية)
setInterval(function () { recordBalanceCheck('periodic').catch(function () {}); }, 30 * 60 * 1000);
// تنظيف أسبوعي: نبقي آخر 500 فحص فقط حتى لا يتضخم الجدول على الخطة المجانية
setInterval(function () {
  if (PERSIST_RO) return;
  pool.query('DELETE FROM balance_checks WHERE id NOT IN (SELECT id FROM (SELECT id FROM balance_checks ORDER BY id DESC LIMIT 500) t)')
    .catch(function () {});
}, 24 * 60 * 60 * 1000);

async function _ensureBackupTable() {
  if (_backupTableReady) return;
  await pool.query('CREATE TABLE IF NOT EXISTS kv_backups (id BIGINT AUTO_INCREMENT PRIMARY KEY, created_at BIGINT, label VARCHAR(190), payload LONGTEXT) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4');
  _backupTableReady = true;
}
let _backupTail=Promise.resolve();
function createBackup(label){const job=_backupTail.then(()=>createBackupUnlocked(label));_backupTail=job.catch(()=>{});return job;}
async function createBackupUnlocked(label) {
  if (PERSIST_RO) return null; // المثيل الاحتياطي لا ينشئ نسخاً
  const files = {};
  for (const f of PERSIST_FILES) {
    const p = join(DATA_DIR, f);
    if (!existsSync(p)) continue;
    try { const c = readFileSync(p, 'utf8'); if (c && c.trim() !== '') files[f] = c; } catch (e) {}
  }
  await _ensureBackupTable();const payload = JSON.stringify({ v: 1, at: Date.now(), files });
  const [r] = await pool.query(
    'INSERT INTO kv_backups (created_at, label, payload) VALUES (?, ?, ?)',
    [Date.now(), String(label || 'manual').slice(0, 180), payload]);
  // الإبقاء على آخر BACKUP_KEEP نسخة فقط
  try {
    const [rows] = await pool.query('SELECT id FROM kv_backups ORDER BY id DESC LIMIT ?, 1', [BACKUP_KEEP]);
    if (rows && rows.length) await pool.query('DELETE FROM kv_backups WHERE id <= ?', [rows[0].id]);
  } catch (e) {}
  console.log('[backup] أُنشئت نسخة احتياطية #' + (r && r.insertId) + ' (' + Object.keys(files).length + ' ملف)');
  return r && r.insertId;
}
// Manual-only: no timed, boot or pre-restore backup creation.

// ============================================================
//  حماية أخيرة (SAFEGUARD): أحدث حالة سليمة + استعادة تلقائية
// ------------------------------------------------------------
//  نحفظ "أحدث دفتر غنيّ" في جدول kv_safeguard كل دقيقة (فقط إذا
//  كان أفضل/أغنى من المحفوظ، فلا يُطمَس الذهب بالتراب).
//  وعند كل إقلاع: إذا أقلعنا على دفتر شبه فارغ بينما الحفظ غني،
//  نستعيد تلقائياً من الحفظ — فالبيانات لا تُفقد أبداً.
// ============================================================
const SAFEGUARD_KEY = 'apex-data.json';
const SAFEGUARD_MIN_USERS = 1; // أصغر عدد مستخدمين يمكن اعتباره "غنياً"
let _safeguardReady = false;
let _safeguardCurrent=null,_safeguardLoaded=false,_safeguardObservedHash=null;
async function _ensureSafeguardTable() {
  if (_safeguardReady) return;
  await pool.query(
    'CREATE TABLE IF NOT EXISTS kv_safeguard (k VARCHAR(190) PRIMARY KEY, v LONGTEXT, users INT, total_balance DOUBLE, updated_at BIGINT) ' +
    'ENGINE=InnoDB DEFAULT CHARSET=utf8mb4');
  _safeguardReady = true;
}
function _countUsersInJson(txt) {
  try { const d = JSON.parse(txt); return Array.isArray(d.users) ? d.users.length : 0; } catch (e) { return 0; }
}
function _totalInJson(txt) {
  try {
    const d = JSON.parse(txt); let t = 0;
    for (const u of (d.users || [])) { for (const k in (u.balances || {})) { const n = Number(u.balances[k]) || 0; if (n > 0) t += n; } }
    return +t.toFixed(6);
  } catch (e) { return 0; }
}
// احفظ أحدث دفتر غنيّ (لا نستبدل غنيّاً بفقير أبداً)
let _safeguardTail=Promise.resolve();
function updateSafeguard(){const job=_safeguardTail.then(()=>updateSafeguardUnlocked());_safeguardTail=job.catch(()=>{});return job;}
async function updateSafeguardUnlocked() {
  if (PERSIST_RO) return;
  try {
    const p = join(DATA_DIR, SAFEGUARD_KEY);
    if (!existsSync(p)) return;
    const content = readFileSync(p, 'utf8');
    if (!content || content.trim() === '') return;
    const hash=_persistHash(content);if(hash===_safeguardObservedHash)return;
    const users = _countUsersInJson(content);
    const total = _totalInJson(content);
    if (users < SAFEGUARD_MIN_USERS) return; // لا نحفظ دفتراً فارغاً فوق السليم
    await _ensureSafeguardTable();
    if(!_safeguardLoaded){const [rows]=await pool.query('SELECT users, total_balance, v FROM kv_safeguard WHERE k = ?',[SAFEGUARD_KEY]);_safeguardCurrent=rows[0]||null;_safeguardLoaded=true;}
    const cur=_safeguardCurrent;
    // Preserve every changed financial snapshot, skip identical full-payload re-upload.
    if(cur&&String(cur.v)===content){_safeguardObservedHash=hash;return;}
    // نحدّث فقط إذا كان الجديد أغنط أو مساوياً (عدد مستخدمين ثم إجمالي)
    if (!cur || users > Number(cur.users) || (users === Number(cur.users) && total >= (Number(cur.total_balance) || 0))) {
      await pool.query(
        'INSERT INTO kv_safeguard (k, v, users, total_balance, updated_at) VALUES (?, ?, ?, ?, ?) ' +
        'ON DUPLICATE KEY UPDATE v=VALUES(v), users=VALUES(users), total_balance=VALUES(total_balance), updated_at=VALUES(updated_at)',
        [SAFEGUARD_KEY, content, users, total, Date.now()]);
      _safeguardCurrent={v:content,users,total_balance:total};
    }
    _safeguardObservedHash=hash;
  } catch (e) { /* صامت */ }
}
setInterval(function () { updateSafeguard().catch(function () {}); }, 15 * 60 * 1000).unref();
// استعادة تلقائية عند الإقلاع إذا كنا على دفتر فارغ والحفظ غنيّ
async function autoRecoverFromSafeguard() {
  if (PERSIST_RO) return;
  try {
    await _ensureSafeguardTable();
    const [rows] = await pool.query('SELECT v, users, total_balance FROM kv_safeguard WHERE k = ?', [SAFEGUARD_KEY]);
    if (!rows || !rows.length) return;
    const safeUsers = Number(rows[0].users) || 0;
    if (safeUsers < SAFEGUARD_MIN_USERS) return;
    const p = join(DATA_DIR, SAFEGUARD_KEY);
    let cur = '';
    try { if (existsSync(p)) cur = readFileSync(p, 'utf8'); } catch (e) {}
    const curUsers = _countUsersInJson(cur);
    const curTotal = _totalInJson(cur);
    const safeTotal = Number(rows[0].total_balance) || 0;
    // (أ) انهيار عدد المستخدمين (فارغ أو أقل من النصف)
    const usersCollapsed = curUsers < safeUsers && (curUsers === 0 || curUsers < safeUsers * 0.5);
    // (ب) انهيار الأرصدة: مفعّل فقط بطلب صريح SAFEGUARD_RECOVER_BALANCE=1.
    //     السبب: انخفاض الإجمالي ليس دليلاً على عطل — السحب وتصحيح رصيد
    //     خاطئ من الإدارة يُنقص الإجمالي بشكل مشروع. وكانت هذه الحالة
    //     تُرجع الدفتر القديم "الغني" بعد كل إعادة تشغيل، فيعود الرصيد
    //     المنتفخ الذي صحّحته الإدارة (والمستخدم يرى "انفجار" جديد).
    const allowBalRecover = String(process.env.SAFEGUARD_RECOVER_BALANCE || '') === '1';
    const balanceCollapsed = allowBalRecover && safeTotal > 0 && (curTotal === 0 || curTotal < safeTotal * 0.5);
    if (usersCollapsed || balanceCollapsed) {
      writeFileSync(p, rows[0].v);
      _lastSnapshotHash[SAFEGUARD_KEY] = _persistHash(rows[0].v);
      await pool.query(
        'INSERT INTO kv_store (k, v, updated_at) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE v=VALUES(v), updated_at=VALUES(updated_at)',
        [SAFEGUARD_KEY, rows[0].v, Date.now()]);
      // أعد تحميل المخزن بالذاكرة فوراً حتى يخدم الأرصدة المستعادة بلا انتظار إعادة تشغيل
      try { if (typeof store !== 'undefined' && store && typeof store._load === 'function') store._load(); } catch (e) {}
      console.warn('[safeguard] استعدنا تلقائياً دفتراً غنياً (' + safeUsers + ' مستخدم، إجمالي $' + safeTotal + ') بدلاً من الحالي (' + curUsers + ' مستخدم، إجمالي $' + curTotal + ')');
    }
  } catch (e) { console.warn('[safeguard] تعذّرت الاستعادة التلقائية:', e.message); }
}
// ═══ استعادة الأرصدة عند الإقلاع — محافظة جداً ═══
//  القاعدة الذهبية: لا نخمّن ولا نستبدل رصيداً موجوداً.
//  سابقاً كانت هذه الدالة تجمع "أرقاماً خام" لكل المصادر وتختار
//  "الأغنى" ثم تدهس رصيد المستخدم بالكامل — وهذا بالتحديد سبب
//  انفجار الأرصدة: 343 مليون وحدة PEPE تُحسب "أغنى" من 22,000 USDT،
//  وأي صف قديم/صفّ مكرّر في wallets يتحوّل إلى رصيد حقيقي.
//  الآن: نستعيد فقط من دفتر الأستاذ الدائم (wx_ledger)، فقط للحساب
//  الذي رصيده صفر تماماً، ولا نقرأ wallets إطلاقاً.
async function syncBalancesFromLedger(reason) {
  if (PERSIST_RO) return { applied: 0 };
  try {
    await ledger.ensure();
    const lg = await ledger.allBalances();
    if (!lg || !Object.keys(lg).length) return { applied: 0, empty: true };

    let applied = 0;
    for (const u of ((store.db && store.db.users) || [])) {
      const uid = String(u.id);
      const cur = u.balances || {};
      let hasAny = false;
      for (const k in cur) { if (Math.abs(Number(cur[k]) || 0) > 1e-8) { hasAny = true; break; } }
      if (hasAny) continue;              // عنده رصيد → لا نلمسه
      const d = lg[uid];
      if (!d) continue;                  // لا سجل دائم له → لا نخترع رصيداً
      let t = 0;
      for (const k in d) t += Number(d[k]) || 0;
      if (!(t > 0)) continue;
      u.balances = Object.assign({}, d);
      applied++;
      console.warn('[ledger] استُعيد رصيد فارغ للمستخدم', uid, 'من دفتر الأستاذ (القيمة الخام:', t.toFixed(2) + ')');
      try { queueWalletMirror(u.uid || uid); } catch (e) {}
    }
    if (applied > 0) {
      try { store._save(); } catch (e) {}
      console.warn('[ledger] مزامنة الإقلاع: أُصلح', applied, 'حساب/حسابات (السبب:', reason + ')');
    } else {
      console.log('[ledger] مزامنة الإقلاع: لا تغيير — الأرصدة الحالية هي المرجع');
    }
    return { applied };
  } catch (e) {
    console.warn('[ledger] تعذّرت المزامنة:', e.message);
    return { applied: 0, error: e.message };
  }
}

let _walletBootReady=Promise.resolve();
// تسلسل الإقلاع: مزامنة الدفتر ← استعد من الحفظ ← سجّل فحص 'boot' ← حدّث الحفظ
// جداول OTP/القفل تُنشأ عند الإقلاع (idempotent) حتى لا يعتمد الدخول على يد.
if (!PERSIST_RO) {
  ensureOtpSchema(pool).catch(function () {});
  _walletBootReady=recordBalanceCheck('boot').then(()=>updateSafeguard()).catch(e=>console.warn('[boot-check]',e.message));
}

// ============================================================
//  MySQL USER LAYER (identity + status + KYC) — source of truth
// ------------------------------------------------------------
//  The users table in MySQL is the single source of truth for a user's
//  identity and KYC/approval status. The JSON `store` stays as the ledger
//  for balances / orders / notifications / transactions, keyed by the SAME
//  user id (as a string). This block adds: idempotent schema bootstrap,
//  password hashing (scrypt) with a legacy-plaintext upgrade path, and
//  stateless signed session tokens so login issues a token that the user
//  routes actually accept.
// ============================================================

// Stable secret for signing user session tokens. Prefer an env var so tokens
// survive restarts; fall back to a persisted random secret in data/ so a
// fresh deploy without the env var still keeps sessions stable across
// restarts on the same disk.
const SESSION_SECRET = (() => {
  const isProd = String(process.env.NODE_ENV || '').toLowerCase() === 'production' || process.env.RENDER === 'true';
  const MIN_LEN = 32; // 256-bit minimum for an HMAC signing key

  // 1) Preferred: an explicit env var (survives restarts & redeploys).
  if (process.env.SESSION_SECRET) {
    const s = String(process.env.SESSION_SECRET);
    if (s.length < MIN_LEN) {
      // A short secret critically weakens token signing. Refuse to boot in
      // production; warn loudly in dev so it gets fixed before shipping.
      const msg = '[SESSION_SECRET] too short (' + s.length + ' chars). Use >= ' + MIN_LEN +
        ' random chars, e.g. `openssl rand -hex 32`.';
      if (isProd) { console.error(msg + ' Refusing to start in production.'); process.exit(1); }
      console.warn(msg + ' (continuing in non-production)');
    }
    const weak = new Set(['secret', 'changeme', 'password', 'session', 'dev', 'test']);
    if (weak.has(s.toLowerCase()) && isProd) {
      console.error('[SESSION_SECRET] a common/guessable value is set. Refusing to start in production.');
      process.exit(1);
    }
    return s;
  }

  // 2) Production MUST set the env var explicitly — never silently invent one.
  if (isProd) {
    console.error('[SESSION_SECRET] not set. In production you MUST provide SESSION_SECRET ' +
      '(e.g. `export SESSION_SECRET=$(openssl rand -hex 32)`). Refusing to start.');
    process.exit(1);
  }

  // 3) Dev/local fallback: persist a strong random secret to data/ so sessions
  //    stay valid across restarts on the same machine. Lock down file perms.
  try {
    const f = join(__dirname, 'data', 'session-secret.txt');
    if (existsSync(f)) {
      const s = readFileSync(f, 'utf8').trim();
      if (s.length >= MIN_LEN) return s;
    }
    mkdirSync(dirname(f), { recursive: true });
    const s = randomBytes(48).toString('hex');
    writeFileSync(f, s, { mode: 0o600 });
    console.warn('[SESSION_SECRET] using a persisted random dev secret (data/session-secret.txt). ' +
      'Set SESSION_SECRET via env for production.');
    return s;
  } catch (e) { return randomBytes(48).toString('hex'); }
})();
const TOKEN_TTL_MS = Number(process.env.SESSION_TTL_MS || 30 * 24 * 60 * 60 * 1000); // 30 days

function b64url(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// ============================================================
// Single-device login: each user may have only ONE active
// session id (sid) at a time. Logging in from another phone
// mints a new sid and revokes the previous one. The map is
// persisted to data/apex-sessions.json (part of PERSIST_FILES)
// so it survives Render redeploys.
// ============================================================
const SESSIONS_FILE = join(__dirname, 'data', 'apex-sessions.json');
let activeSessions = {}; // { [userId:string]: sid:string }
// sid سابق مقبول لفترة سماح قصيرة بعد تدوير الجلسة (مثلاً تأكيد التحويل ببصمة الإصبع
// يُصدر توكن جلسة جديد). يمنع قطع الطلبات الجارية في الصفحة المفتوحة.
let prevSessions = {}; // { [userId:string]: { sid:string, until:number } }
const SID_GRACE_MS = 90000;
(function loadSessions() {
  try {
    if (existsSync(SESSIONS_FILE)) {
      const d = JSON.parse(readFileSync(SESSIONS_FILE, 'utf8'));
      if (d && typeof d === 'object') activeSessions = d.sessions && typeof d.sessions === 'object' ? d.sessions : d;
    }
  } catch (e) { activeSessions = {}; }
  if (!activeSessions || typeof activeSessions !== 'object') activeSessions = {};
})();
function saveSessions() {
  try {
    mkdirSync(dirname(SESSIONS_FILE), { recursive: true });
    writeFileSync(SESSIONS_FILE, JSON.stringify({ sessions: activeSessions }));
  } catch (e) {}
}
function setActiveSid(userId, sid) {
  const k = String(userId), next = String(sid), prev = activeSessions[k];
  if (prev && prev !== next && next.indexOf('banned-') !== 0 && next.indexOf('revoked-') !== 0) {
    prevSessions[k] = { sid: String(prev), until: Date.now() + SID_GRACE_MS };
  } else {
    delete prevSessions[k];
  }
  activeSessions[k] = next;
  saveSessions();
}
function revokeActiveSid(userId) {
  const k = String(userId);
  activeSessions[k] = 'revoked-' + Date.now();
  delete prevSessions[k];
  saveSessions();
}
function sidAccepted(userId, sid) {
  const k = String(userId), x = String(sid || '');
  if (!x) return false;
  const cur = activeSessions[k];
  if (cur && String(cur) === x) return true;
  const p = prevSessions[k];
  if (p && p.sid === x && p.until > Date.now()) return true;
  return false;
}
function getActiveSid(userId) {
  const v = activeSessions[String(userId)];
  return v == null ? '' : String(v);
}
// Hash a password with scrypt. Format: s2$<saltHex>$<hashHex>
function hashPassword(plain) {
  const salt = randomBytes(16);
  const hash = scryptSync(String(plain), salt, 64);
  return 's2$' + salt.toString('hex') + '$' + hash.toString('hex');
}
// Verify a password. Returns { ok, legacy } — `legacy:true` means the stored
// value was plaintext (pre-hashing) and matched, so the caller should re-hash
// and persist the upgraded value.
function verifyPassword(plain, stored) {
  const s = String(stored == null ? '' : stored);
  if (s.startsWith('s2$')) {
    const parts = s.split('$');
    if (parts.length !== 3) return { ok: false, legacy: false };
    try {
      const salt = Buffer.from(parts[1], 'hex');
      const expected = Buffer.from(parts[2], 'hex');
      const got = scryptSync(String(plain), salt, expected.length);
      return { ok: expected.length === got.length && timingSafeEqual(expected, got), legacy: false };
    } catch (e) { return { ok: false, legacy: false }; }
  }
  // Legacy plaintext comparison (constant-time-ish).
  const a = Buffer.from(String(plain));
  const b = Buffer.from(s);
  const ok = a.length === b.length && timingSafeEqual(a, b);
  return { ok, legacy: ok };
}
// Issue a stateless signed session token for a user id. Also mints a fresh
// single-device session id (sid), stores it as the ONLY active sid for this
// user, and embeds it in the payload (userId.exp.sid). Any token carrying a
// different sid is then rejected by requireUser -> single-device login.
function signUserToken(userId) {
  const sid = b64url(randomBytes(12));
  setActiveSid(userId, sid);
  const payload = String(userId) + '.' + (Date.now() + TOKEN_TTL_MS) + '.' + sid;
  const sig = createHmac('sha256', SESSION_SECRET).update(payload).digest();
  return b64url(payload) + '.' + b64url(sig);
}
// Verify a user token; returns { id, sid } or null. `sid` is '' for legacy
// tokens issued before single-device login was added (payload without sid).
function verifyUserToken(token) {
  try {
    const t = String(token || '');
    const dot = t.lastIndexOf('.');
    if (dot <= 0) return null;
    const payloadB64 = t.slice(0, dot);
    const sigB64 = t.slice(dot + 1);
    const payload = Buffer.from(payloadB64.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
    const expected = createHmac('sha256', SESSION_SECRET).update(payload).digest();
    const got = Buffer.from(sigB64.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
    if (expected.length !== got.length || !timingSafeEqual(expected, got)) return null;
    const parts = payload.split('.');
    const id = parts[0];
    const exp = parts[1];
    const sid = parts[2] || '';
    if (!id || !Number.isFinite(Number(exp)) || Number(exp) <= Date.now() || parts.length !== 3 || !sid) return null;
    return { id: String(id), sid: String(sid) };
  } catch (e) { return null; }
}

// ---- تذكّر الجهاز (Trusted Device) — تقليل طلبات OTP المتكررة ----
// بعد أول تحقق OTP ناجح، إذا اختار المستخدم "تذكّر هذا الجهاز" نُصدِر
// رمزاً موقّعاً (trustToken) مرتبطاً بـ (معرّف المستخدم + معرّف الجهاز + مدة صلاحية).
// يخزنه العميل ويُرسِله عند الدخول التالي؛ إن كان صالحاً نتجاوز OTP ونُصدِر التوكن مباشرة.
// الرمز موقّع بـ SESSION_SECRET (HMAC) فلا يُزوّر ولا يصلح لحساب آخر أو جهاز آخر.
const TRUST_TTL_MS = Number(process.env.TRUST_DEVICE_TTL_MS || 30 * 24 * 60 * 60 * 1000); // 30 يوماً
const DEVICE_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
function signDeviceToken(userId, deviceId) {
  const payload = 'dev.' + String(userId) + '.' + String(deviceId) + '.' + (Date.now() + TRUST_TTL_MS);
  const sig = createHmac('sha256', SESSION_SECRET).update(payload).digest();
  return b64url(payload) + '.' + b64url(sig);
}
function verifyDeviceToken(token, userId, deviceId) {
  try {
    const t = String(token || '');
    const dot = t.lastIndexOf('.');
    if (dot <= 0) return false;
    const payloadB64 = t.slice(0, dot);
    const sigB64 = t.slice(dot + 1);
    const payload = Buffer.from(payloadB64.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
    const expected = createHmac('sha256', SESSION_SECRET).update(payload).digest();
    const got = Buffer.from(sigB64.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
    if (expected.length !== got.length || !timingSafeEqual(expected, got)) return false;
    const parts = payload.split('.');
    if (parts[0] !== 'dev') return false;
    if (parts[1] !== String(userId)) return false;
    if (deviceId && parts[2] !== String(deviceId)) return false;
    if (Number(parts[3]) < Date.now()) return false;
    return true;
  } catch (e) { return false; }
}

// Read a single user row (identity + status) by id / email.
async function dbGetUserById(id) {
  const [rows] = await pool.query(
    'SELECT id, username, name, email, password, status, country, reject_reason, created_at, last_seen, ban_until, frozen, frozen_until, force_2fa FROM users WHERE id = ? LIMIT 1',
    [id]);
  return rows[0] || null;
}
async function dbGetUserByEmail(email) {
  const [rows] = await pool.query(
    'SELECT id, username, name, email, password, status, country, reject_reason, created_at, last_seen, ban_until, frozen, frozen_until, force_2fa FROM users WHERE email = ? LIMIT 1',
    [String(email).trim().toLowerCase()]);
  return rows[0] || null;
}
// إن كان الحظر مؤقّتاً وانتهت مدته → أعد الحساب تلقائياً إلى 'approved'.
async function maybeExpireTempBan(dbu) {
  try {
    if (dbu && dbu.status === 'banned' && Number(dbu.ban_until) > 0 && Date.now() >= Number(dbu.ban_until)) {
      await pool.query('UPDATE users SET status = ?, ban_until = 0, reject_reason = NULL WHERE id = ?', ['approved', dbu.id]);
      dbu.status = 'approved'; dbu.ban_until = 0;
    }
  } catch (e) {}
  return dbu;
}
// إن انتهت مدة التجميد المؤقّت → أزل التجميد تلقائياً.
async function maybeExpireFrozen(dbu) {
  try {
    if (dbu && Number(dbu.frozen) === 1 && Number(dbu.frozen_until) > 0 && Date.now() >= Number(dbu.frozen_until)) {
      await pool.query('UPDATE users SET frozen = 0, frozen_until = 0 WHERE id = ?', [dbu.id]);
      dbu.frozen = 0; dbu.frozen_until = 0;
    }
  } catch (e) {}
  return dbu;
}
// Shape a DB user row into the public object the frontend/admin expect.
function dbPublicUser(u) {
  if (!u) return null;
  return {
    id: String(u.id), uid: u.id,
    name: u.name || u.username || u.email,
    username: u.username || u.name || u.email,
    email: u.email,
    country: u.country || '',
    status: u.status || 'pending',
    rejectReason: u.reject_reason || '',
    banUntil: Number(u.ban_until) || 0,
    banPermanent: !!Number(u.ban_permanent),
    frozen: !!Number(u.frozen),
    frozenUntil: Number(u.frozen_until) || 0,
    force2fa: !!Number(u.force_2fa),
    createdAt: u.created_at ? new Date(u.created_at).toISOString() : null,
  };
}

// Idempotent schema bootstrap: add the columns / tables the app needs if they
// are missing. Safe to run on every startup (checks information_schema first,
// so it never errors on an already-migrated DB).
const _columnChecks=new Map(),_tableColumns=new Map();
function schemaColumns(table){if(!_tableColumns.has(table)){const job=pool.query('SELECT COLUMN_NAME FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ?',[table]).then(([rows])=>new Set(rows.map(r=>String(r.COLUMN_NAME??r.column_name).toLowerCase()))).catch(e=>{_tableColumns.delete(table);throw e;});_tableColumns.set(table,job);}return _tableColumns.get(table);}
async function ensureColumn(table,column,ddl){const key=table+'.'+column;if(_columnChecks.has(key))return _columnChecks.get(key);const job=ensureColumnOnce(table,column,ddl);_columnChecks.set(key,job);return job;}
async function ensureColumnOnce(table, column, ddl) {
  // Resilient on purpose: one bad column/definition must never abort the whole
  // schema bootstrap (which previously left register/login throwing 500).
  try {
    const columns=await schemaColumns(table);
    if (!columns.has(column.toLowerCase())) {
      await pool.query('ALTER TABLE `' + table + '` ADD COLUMN ' + ddl);
      columns.add(column.toLowerCase());console.log('[schema] added ' + table + '.' + column);
    }
  } catch (e) {
    _columnChecks.delete(table+'.'+column);console.warn('[schema] ensureColumn ' + table + '.' + column + ' failed:', e.message);
  }
}
async function ensureSchema() {
  // ROOT-CAUSE FIX (register/login 500): the app never created the `users`
  // table itself, so a brand-new / empty Aiven database made every register
  // and login call fail with a 500. Create the base identity table first
  // (IF NOT EXISTS = safe on already-populated DBs), THEN patch any columns a
  // hand-made or older table might be missing.
  await pool.query(
    'CREATE TABLE IF NOT EXISTS users (' +
    ' id INT AUTO_INCREMENT PRIMARY KEY,' +
    ' username VARCHAR(120) NULL,' +
    ' name VARCHAR(120) NULL,' +
    ' email VARCHAR(190) NOT NULL,' +
    ' password VARCHAR(255) NOT NULL,' +
    " status VARCHAR(20) NOT NULL DEFAULT 'pending'," +
    ' country VARCHAR(80) NULL,' +
    ' reject_reason VARCHAR(400) NULL,' +
    ' created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,' +
    ' last_seen BIGINT NOT NULL DEFAULT 0,' +
    ' UNIQUE KEY uq_email (email)' +
    ') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4');
  // Repair older / partial tables (columns added as NULLable so ALTER never
  // fails on an existing table that already holds rows).
  await ensureColumn('users', 'username', '`username` VARCHAR(120) NULL');
  await ensureColumn('users', 'password', '`password` VARCHAR(255) NULL');
  await ensureColumn('users', 'email', '`email` VARCHAR(190) NULL');
  await ensureColumn('users', 'name', '`name` VARCHAR(120) NULL');
  await ensureColumn('users', 'status', "`status` VARCHAR(20) NOT NULL DEFAULT 'pending'");
  await ensureColumn('users', 'country', '`country` VARCHAR(80) NULL');
  await ensureColumn('users', 'reject_reason', '`reject_reason` VARCHAR(400) NULL');
  await ensureColumn('users', 'created_at', '`created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP');
  await ensureColumn('users', 'last_seen', '`last_seen` BIGINT NOT NULL DEFAULT 0');
  // الحظر المؤقّت: وقت انتهاء الحظر (0 = حظر دائم أو لا حظر)
  await ensureColumn('users', 'ban_until', '`ban_until` BIGINT NOT NULL DEFAULT 0');
  // تجميد الرصيد: 1 = مجمّد (يُمنع إخراج الأموال)
  await ensureColumn('users', 'frozen', '`frozen` TINYINT NOT NULL DEFAULT 0');
  // تجميد مؤقّت: وقت انتهاء التجميد (0 = تجميد دائم أو لا تجميد)
  await ensureColumn('users', 'frozen_until', '`frozen_until` BIGINT NOT NULL DEFAULT 0');
  // فرض التحقّق بخطوتين عند الدخول (يُفعَّل تلقائياً للحسابات المستعادة)
  await ensureColumn('users', 'force_2fa', '`force_2fa` TINYINT NOT NULL DEFAULT 0');
  // حظر نهائي (دائم) — يُميّز الحظر الدائم عن المؤقّت حتى لا يرفعه أي مؤقّت تلقائياً
  await ensureColumn('users', 'ban_permanent', '`ban_permanent` TINYINT NOT NULL DEFAULT 0');
  // ===== علامة التوثيق (الزرقة/الصفرة) — يمنحها الأدمن فقط بعد استيفاء الشروط =====
  // verified = 1 يعني في علامة، verified_kind = blue | gold (فارغ = بلا علامة)
  await ensureColumn('users', 'verified', '`verified` TINYINT NOT NULL DEFAULT 0');
  await ensureColumn('users', 'verified_kind', '`verified_kind` VARCHAR(10) NULL');
  await ensureColumn('users', 'verified_at', '`verified_at` BIGINT NOT NULL DEFAULT 0');
  await ensureColumn('users', 'verified_note', '`verified_note` VARCHAR(200) NULL');
  await pool.query('ALTER TABLE users ADD INDEX idx_verified (verified)').catch(function () {});
  // identity documents (KYC): one row per user, holds the base64 image.
  await pool.query(
    'CREATE TABLE IF NOT EXISTS id_documents (' +
    ' user_id INT NOT NULL PRIMARY KEY,' +
    ' doc_type VARCHAR(40) NULL,' +
    ' image LONGTEXT NULL,' +
    ' created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP' +
    ')');
  // wallets (balance ledger) — register already inserts into this.
  await pool.query(
    'CREATE TABLE IF NOT EXISTS wallets (' +
    ' id INT AUTO_INCREMENT PRIMARY KEY,' +
    ' user_id INT NOT NULL,' +
' currency VARCHAR(12) NOT NULL DEFAULT \'USDT\', ' +
    ' balance DECIMAL(30,8) NOT NULL DEFAULT 0,' +
    ' locked_balance DECIMAL(30,8) NOT NULL DEFAULT 0,' +
    ' UNIQUE KEY uq_user_cur (user_id, currency)' +
    ')');
  // أعمدة المحفظة (ترميم الجداول اليدوية/القديمة حتى تدعم كل عملة + وقت التحديث)
  await ensureColumn('wallets', 'currency', "`currency` VARCHAR(12) NOT NULL DEFAULT 'USDT'");
  await ensureColumn('wallets', 'balance', '`balance` DECIMAL(30,8) NOT NULL DEFAULT 0');
  await ensureColumn('wallets', 'locked_balance', '`locked_balance` DECIMAL(30,8) NOT NULL DEFAULT 0');
  await ensureColumn('wallets', 'updated_at', '`updated_at` DATETIME NULL DEFAULT CURRENT_TIMESTAMP');
  // المفضّلة (Favorites): صف واحد لكل (حساب، زوج) — تبقى مع الحساب على أي جهاز.
  await pool.query(
    'CREATE TABLE IF NOT EXISTS favorites (' +
    ' id INT AUTO_INCREMENT PRIMARY KEY,' +
    ' user_id INT NOT NULL,' +
    ' symbol VARCHAR(30) NOT NULL,' +
    ' created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,' +
    ' UNIQUE KEY uq_fav_user_sym (user_id, symbol)' +
    ') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4');
  // ===== نسخ التداول (Copy Trading) — مشترك على السيرفر =====
  // بطاقة المتداول: صف واحد لكل مستخدم قدّم طلباً ليصبح متداولاً يُنسخ.
  await pool.query(
    'CREATE TABLE IF NOT EXISTS copy_traders (' +
    ' user_id INT NOT NULL PRIMARY KEY,' +
    ' display_name VARCHAR(120) NOT NULL,' +
    ' bio VARCHAR(400) NULL,' +
    ' strategy VARCHAR(120) NULL,' +
    ' risk VARCHAR(10) NOT NULL DEFAULT \'mid\',' +
    ' roi30 DECIMAL(10,2) NOT NULL DEFAULT 0,' +
    ' win_rate DECIMAL(5,2) NOT NULL DEFAULT 0,' +
    ' status VARCHAR(20) NOT NULL DEFAULT \'active\',' +
    ' created_at BIGINT NOT NULL DEFAULT 0' +
    ')');
  // علاقات النسخ: مَن يَنسخ مَن (مشترك على السيرفر ليراه الجميع)
  await pool.query(
    'CREATE TABLE IF NOT EXISTS copy_relations (' +
    ' id INT AUTO_INCREMENT PRIMARY KEY,' +
    ' copier_id INT NOT NULL,' +
    ' trader_id INT NOT NULL,' +
    ' amount DECIMAL(30,8) NOT NULL DEFAULT 0,' +
    ' multiplier INT NOT NULL DEFAULT 1,' +
    ' created_at BIGINT NOT NULL DEFAULT 0,' +
    ' UNIQUE KEY uq_copy (copier_id, trader_id)' +
    ')');
  // ===== صفقات المتداولين التي تُنسخ تلقائياً (مصدر واحد للحقيقة) =====
  await pool.query(
    'CREATE TABLE IF NOT EXISTS copy_trades (' +
    ' id INT AUTO_INCREMENT PRIMARY KEY,' +
    ' trader_id INT NOT NULL,' +
    ' symbol VARCHAR(30) NOT NULL,' +
    ' side VARCHAR(8) NOT NULL,' +
    ' roi_pct DECIMAL(12,4) NOT NULL DEFAULT 0,' +
    ' note VARCHAR(200) NULL,' +
    ' allocated INT NOT NULL DEFAULT 0,' +
    ' profit DECIMAL(30,8) NOT NULL DEFAULT 0,' +
    ' settled INT NOT NULL DEFAULT 0,' +
    ' created_at BIGINT NOT NULL DEFAULT 0,' +
    ' INDEX idx_trader (trader_id, created_at)' +
    ')');
  // سجل نسخ كل صفقة على كل متابع (يمنع الاحتساب المزدوج ويحفظ ربح كل مستخدم)
  await pool.query(
    'CREATE TABLE IF NOT EXISTS copy_trade_copies (' +
    ' id INT AUTO_INCREMENT PRIMARY KEY,' +
    ' trade_id INT NOT NULL,' +
    ' copier_id INT NOT NULL,' +
    ' trader_id INT NOT NULL,' +
    ' amount DECIMAL(30,8) NOT NULL DEFAULT 0,' +
    ' multiplier INT NOT NULL DEFAULT 1,' +
    ' profit DECIMAL(30,8) NOT NULL DEFAULT 0,' +
    ' created_at BIGINT NOT NULL DEFAULT 0,' +
    ' UNIQUE KEY uq_tc (trade_id, copier_id),' +
    ' INDEX idx_copier (copier_id)' +
    ')');
  // سجل صفقات المتداول الرئيسي في الغرفة المعزولة (يتحول لعلاقة نسخ عند كل صفقة)
  await pool.query(
    'CREATE TABLE IF NOT EXISTS copy_room (' +
    ' id INT AUTO_INCREMENT PRIMARY KEY,' +
    ' user_id INT NOT NULL,' +
    ' trade_id INT NOT NULL DEFAULT 0,' +
    ' symbol VARCHAR(30) NOT NULL,' +
    ' side VARCHAR(8) NOT NULL,' +
    ' leverage INT NOT NULL DEFAULT 1,' +
    ' margin DECIMAL(30,8) NOT NULL DEFAULT 0,' +
    ' entry DECIMAL(30,8) NOT NULL DEFAULT 0,' +
    ' roi_pct DECIMAL(12,4) NOT NULL DEFAULT 0,' +
    ' pnl DECIMAL(30,8) NOT NULL DEFAULT 0,' +
    ' status VARCHAR(10) NOT NULL DEFAULT \'open\',' +
    ' opened_at BIGINT NOT NULL DEFAULT 0,' +
    ' closed_at BIGINT NOT NULL DEFAULT 0,' +
    ' INDEX idx_room_user (user_id, status)' +
    ')');
  // أعمدة محفظة النسخ + إعدادات كل علاقة (تُضاف بأمان للجداول القديمة)
  const copyCols = [
    "ALTER TABLE copy_relations ADD COLUMN mode VARCHAR(12) NOT NULL DEFAULT 'fixed_rate'",
    "ALTER TABLE copy_relations ADD COLUMN stop_loss DECIMAL(6,2) NOT NULL DEFAULT 0",
    "ALTER TABLE copy_relations ADD COLUMN copy_all TINYINT NOT NULL DEFAULT 0",
    "ALTER TABLE copy_relations ADD COLUMN auto_invest TINYINT NOT NULL DEFAULT 0",
    "ALTER TABLE copy_relations ADD COLUMN sell_on_stop TINYINT NOT NULL DEFAULT 1",
    "ALTER TABLE copy_relations ADD COLUMN slippage VARCHAR(20) NOT NULL DEFAULT 'default'",
    "ALTER TABLE copy_relations ADD COLUMN symbols VARCHAR(300) NULL",
    "ALTER TABLE copy_relations ADD COLUMN profit DECIMAL(30,8) NOT NULL DEFAULT 0",
    "ALTER TABLE copy_relations ADD COLUMN followed TINYINT NOT NULL DEFAULT 1",
    "ALTER TABLE copy_relations ADD COLUMN auto_stop TINYINT NOT NULL DEFAULT 1",
    "ALTER TABLE copy_relations ADD COLUMN stopped TINYINT NOT NULL DEFAULT 0",
    "ALTER TABLE copy_relations ADD COLUMN stopped_at BIGINT NULL",
  ];
  for (const sql of copyCols) {
    try { await pool.query(sql); } catch (e) {
      if (!/Duplicate column|already exists|Unknown column/i.test(e.message || '')) console.warn('[schema] copy_relations:', e.message);
    }
  }
  const traderCols = [
    "ALTER TABLE copy_traders ADD COLUMN profit_share DECIMAL(6,2) NOT NULL DEFAULT 10",
    "ALTER TABLE copy_traders ADD COLUMN kind VARCHAR(20) NOT NULL DEFAULT 'futures'",
    "ALTER TABLE copy_traders ADD COLUMN wallet_type VARCHAR(12) NOT NULL DEFAULT 'public'",
    "ALTER TABLE copy_traders ADD COLUMN vault_amt DECIMAL(30,8) NOT NULL DEFAULT 0",
  ];
  for (const sql of traderCols) {
    try { await pool.query(sql); } catch (e) {
      if (!/Duplicate column|already exists|Unknown column/i.test(e.message || '')) console.warn('[schema] copy_traders:', e.message);
    }
  }
  // سجل أداء المتداول: صفقات مغلقة مع PnL (مصدر شفاف لتبويب الأداء)
  await pool.query(
    'CREATE TABLE IF NOT EXISTS copy_perf (' +
    ' id INT AUTO_INCREMENT PRIMARY KEY,' +
    ' trader_id INT NOT NULL,' +
    ' symbol VARCHAR(30) NOT NULL,' +
    ' side VARCHAR(8) NOT NULL,' +
    ' roi_pct DECIMAL(12,4) NOT NULL DEFAULT 0,' +
    ' pnl DECIMAL(30,8) NOT NULL DEFAULT 0,' +
    ' followers INT NOT NULL DEFAULT 0,' +
    ' dist DECIMAL(30,8) NOT NULL DEFAULT 0,' +
    ' closed_at BIGINT NOT NULL DEFAULT 0,' +
    ' INDEX idx_perf_trader (trader_id, closed_at)' +
    ')');
  // ===== صفحة Square (الأخبار والمنشورات) — مشتركة على السيرفر =====
  await pool.query(
    'CREATE TABLE IF NOT EXISTS square_posts (' +
    ' id INT AUTO_INCREMENT PRIMARY KEY,' +
    ' user_id INT NOT NULL,' +
    ' author VARCHAR(120) NOT NULL,' +
    ' content TEXT NOT NULL,' +
    ' image LONGTEXT NULL,' +
    ' tag VARCHAR(20) NULL,' +
    ' created_at BIGINT NOT NULL DEFAULT 0,' +
    ' INDEX idx_created (created_at)' +
    ')');
  await pool.query(
    'CREATE TABLE IF NOT EXISTS square_likes (' +
    ' post_id INT NOT NULL,' +
    ' user_id INT NOT NULL,' +
    ' PRIMARY KEY (post_id, user_id)' +
    ')');
  await pool.query(
    'CREATE TABLE IF NOT EXISTS square_comments (' +
    ' id INT AUTO_INCREMENT PRIMARY KEY,' +
    ' post_id INT NOT NULL,' +
    ' user_id INT NOT NULL,' +
    ' author VARCHAR(120) NOT NULL,' +
    ' content TEXT NOT NULL,' +
    ' created_at BIGINT NOT NULL DEFAULT 0,' +
    ' INDEX idx_post (post_id)' +
    ')');
  // عمود رمز العملة لمنشورات Square — لربط النقاش بكل عملة على حدة (NULL = منشور عام)
  await ensureColumn('square_posts', 'symbol', '`symbol` VARCHAR(20) NULL');
  // عمود فيديو المنشور (base64 data URI) — يُجلب عند الطلب فقط لئلّا تثقل التغذية
  await ensureColumn('square_posts', 'video', '`video` LONGTEXT NULL');
  // متابعة اجتماعية بين المستخدمين (منفصلة عن نسخ التداول) — لتنبيه المتابعين عند بثّ جديد
  await pool.query(
    'CREATE TABLE IF NOT EXISTS square_follows (' +
    ' follower_id INT NOT NULL,' +
    ' target_id INT NOT NULL,' +
    ' created_at BIGINT NOT NULL DEFAULT 0,' +
    ' PRIMARY KEY (follower_id, target_id),' +
    ' INDEX idx_sf_target (target_id)' +
    ')');
  // إعادة النشر (ريبوست) — صف لكل (منشور، مستخدم) ليُحسب العدد ويُعرف إن أعاد المستخدم نشره
  await pool.query(
    'CREATE TABLE IF NOT EXISTS square_reposts (' +
    ' post_id INT NOT NULL,' +
    ' user_id INT NOT NULL,' +
    ' created_at BIGINT NOT NULL DEFAULT 0,' +
    ' PRIMARY KEY (post_id, user_id),' +
    ' INDEX idx_rp_post (post_id)' +
    ')');
  // اسم الناشر الأصلي محفوظ وقت إعادة النشر (لأن صاحب المنشور قد يغيّر اسمه لاحقاً)،
  // واسم مُعيد النشر ليُعرض «أعاد النشر بواسطة فلان» في التغذية.
  await ensureColumn('square_reposts', 'author', '`author` VARCHAR(120) NULL');
  await ensureColumn('square_reposts', 'orig_author', '`orig_author` VARCHAR(120) NULL');
  // المشاهدات (الإحصائيات) — صف فريد لكل (منشور، مستخدم) فتُحسب كل مشاهدة مرّة واحدة لكل مستخدم
  await pool.query(
    'CREATE TABLE IF NOT EXISTS square_views (' +
    ' post_id INT NOT NULL,' +
    ' user_id INT NOT NULL,' +
    ' PRIMARY KEY (post_id, user_id),' +
    ' INDEX idx_vw_post (post_id)' +
    ')');
  // الوسوم (Hashtags) — صف لكل (منشور، وسم) لتصنيف وفلترة المنشورات
  await pool.query(
    'CREATE TABLE IF NOT EXISTS square_tags (' +
    ' post_id INT NOT NULL,' +
    ' tag VARCHAR(80) NOT NULL,' +
    ' created_at BIGINT NOT NULL DEFAULT 0,' +
    ' PRIMARY KEY (post_id, tag),' +
    ' INDEX idx_tag (tag),' +
    ' INDEX idx_tag_created (tag, created_at)' +
    ')');
  // ===== تفاعلات إضافية على منشورات السكوير =====
  // خيارات القائمة (⋮) لكل مستخدم على كل منشور: مهتم / غير مهتم
  // صف واحد لكل (منشور، مستخدم) — يُحدَّد بـvote='in' أو 'out'.
  await pool.query(
    'CREATE TABLE IF NOT EXISTS square_votes (' +
    ' post_id INT NOT NULL,' +
    ' user_id INT NOT NULL,' +
    ' vote VARCHAR(4) NOT NULL,' +
    ' created_at BIGINT NOT NULL DEFAULT 0,' +
    ' PRIMARY KEY (post_id, user_id),' +
    ' INDEX idx_vote_post (post_id)' +
    ')');
  // المنشورات المحفوظة (المفضّلة) لكل مستخدم
  await pool.query(
    'CREATE TABLE IF NOT EXISTS square_saves (' +
    ' post_id INT NOT NULL,' +
    ' user_id INT NOT NULL,' +
    ' created_at BIGINT NOT NULL DEFAULT 0,' +
    ' PRIMARY KEY (post_id, user_id),' +
    ' INDEX idx_save_user (user_id)' +
    ')');
  // البلاغات — سبب البلاغ + وقت المعالجة (NULL = لسا مفتوح).
  // صف واحد لكل (منشور، مُبلِّغ) فلا يستطيع مستخدم تضخيم عدّاد البلاغات.
  await pool.query(
    'CREATE TABLE IF NOT EXISTS square_reports (' +
    ' id INT AUTO_INCREMENT PRIMARY KEY,' +
    ' post_id INT NOT NULL,' +
    ' user_id INT NOT NULL,' +
    ' reporter VARCHAR(120) NULL,' +
    ' reason VARCHAR(40) NOT NULL,' +
    ' note VARCHAR(400) NULL,' +
    ' created_at BIGINT NOT NULL DEFAULT 0,' +
    ' handled TINYINT NOT NULL DEFAULT 0,' +
    ' handled_at BIGINT NOT NULL DEFAULT 0,' +
    ' UNIQUE KEY uq_report (post_id, user_id),' +
    ' INDEX idx_rep_post (post_id),' +
    ' INDEX idx_rep_open (handled, created_at)' +
    ')');
  // تصنيف المنشور: post | news | ads | analysis — يغذّي تبويبات «الأخبار/الإعلانات/الاكتشاف»
  await ensureColumn('square_posts', 'kind', "`kind` VARCHAR(12) NOT NULL DEFAULT 'post'");
  await pool.query('ALTER TABLE square_posts ADD INDEX idx_kind_created (kind, created_at)').catch(function () {});
  // حذف ناعم: المنشور لا يُمحى من قاعدة البيانات أبداً — يُخفى فقط (deleted_at)
  await ensureColumn('square_posts', 'deleted_at', '`deleted_at` BIGINT NULL');
  await pool.query('ALTER TABLE square_posts ADD INDEX idx_deleted (deleted_at)').catch(function () {});
  // ===== حالة العقود الآجلة (الصفقات/الأوامر المعلّقة/السجل) =====
  // كانت محفوظة في متصفح الجهاز فقط، فالصفقة تظهر على الجوال ولا تظهر على
  // اللابتوب. صار كل حساب يحفظ حالته على السيرفر ويقرأها من أي جهاز.
  await pool.query(
    'CREATE TABLE IF NOT EXISTS futures_state (' +
    ' user_id INT NOT NULL PRIMARY KEY,' +
    ' positions LONGTEXT NULL,' +
    ' pending LONGTEXT NULL,' +
    ' history LONGTEXT NULL,' +
    ' updated_at BIGINT NOT NULL DEFAULT 0' +
    ')');
  // ===== لقطات قيمة المحفظة اليومية — أساس حساب «أرباح وخسائر اليوم» =====
  // كل لقطة تخزّن قيمة المحفظة الكاملة (فوري + عقود) بالدولار. عند فتح
  // المحفظة نحفظ لقطة (كل دقيقتين كحد أقصى)، ثم نحسب فرق القيمة من بداية
  // اليوم ونطرح منه صافي الإيداعات/السحوبات، فلا يظهر الإيداع كأنه ربح.
  await pool.query(
    'CREATE TABLE IF NOT EXISTS pnl_snapshots (' +
    ' user_id INT NOT NULL,' +
    ' ts BIGINT NOT NULL,' +
    ' value DECIMAL(24,8) NOT NULL DEFAULT 0,' +
    ' PRIMARY KEY (user_id, ts),' +
    ' INDEX idx_pnl_user (user_id, ts)' +
    ')');
  // ===== تقييمات ومراجعات المتداولين (نظام الثقة) — صف واحد لكل (متداول، مُقيِّم) =====
  await pool.query(
    'CREATE TABLE IF NOT EXISTS copy_reviews (' +
    ' id INT AUTO_INCREMENT PRIMARY KEY,' +
    ' trader_id INT NOT NULL,' +
    ' user_id INT NOT NULL,' +
    ' author VARCHAR(120) NOT NULL,' +
    ' rating TINYINT NOT NULL DEFAULT 5,' +
    ' comment VARCHAR(600) NULL,' +
    ' created_at BIGINT NOT NULL DEFAULT 0,' +
    ' UNIQUE KEY uq_review (trader_id, user_id),' +
    ' INDEX idx_trader (trader_id)' +
    ')');
  // ===== نظام الإحالات (Referral) — كود لكل حساب + ربط المُحال بصاحب الدعوة =====
  try {
    await ensureColumn('users', 'referral_code', '`referral_code` VARCHAR(24) NULL');
    await ensureColumn('users', 'referred_by', '`referred_by` INT NULL');
    await pool.query('ALTER TABLE users ADD UNIQUE INDEX uq_referral_code (referral_code)').catch(function () {});
    await pool.query(
      'CREATE TABLE IF NOT EXISTS referrals (' +
      ' id INT AUTO_INCREMENT PRIMARY KEY,' +
      ' referrer_id INT NOT NULL,' +
      ' referred_id INT NOT NULL,' +
      ' code VARCHAR(24) NOT NULL,' +
      " status VARCHAR(16) NOT NULL DEFAULT 'pending'," +
      ' reward_amount DECIMAL(20,8) NOT NULL DEFAULT 0,' +
      " reward_currency VARCHAR(12) NOT NULL DEFAULT 'USDT'," +
      ' created_at BIGINT NOT NULL DEFAULT 0,' +
      ' qualified_at BIGINT NOT NULL DEFAULT 0,' +
      ' credited_at BIGINT NOT NULL DEFAULT 0,' +
      ' UNIQUE KEY uq_referred (referred_id),' +
      ' INDEX idx_referrer (referrer_id, created_at)' +
      ') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4');
  } catch (e) { console.warn('[schema/referral]', e && e.message); }
  // ===== تداول الأسهم (التمويل التقليدي): طلبات + حيازات (الرصيد نفسه في محفظة USDT) =====
  try {
    await pool.query(
      'CREATE TABLE IF NOT EXISTS stock_orders (' +
      ' id BIGINT AUTO_INCREMENT PRIMARY KEY,' +
      ' user_id INT NOT NULL,' +
      ' code VARCHAR(16) NOT NULL,' +
      " market VARCHAR(8) NOT NULL DEFAULT 'us'," +
      ' symbol VARCHAR(32) NULL,' +
      ' name VARCHAR(160) NULL,' +
      ' side VARCHAR(8) NOT NULL,' +
      " order_type VARCHAR(10) NOT NULL DEFAULT 'market'," +
      ' qty DECIMAL(28,10) NOT NULL DEFAULT 0,' +
      ' limit_price DECIMAL(28,8) NULL,' +
      ' fill_price DECIMAL(28,8) NULL,' +
      ' fill_price_usd DECIMAL(28,8) NULL,' +
      ' filled_qty DECIMAL(28,10) NOT NULL DEFAULT 0,' +
      ' fee_usd DECIMAL(20,8) NOT NULL DEFAULT 0,' +
      ' total_usd DECIMAL(24,8) NOT NULL DEFAULT 0,' +
      ' reserve_usd DECIMAL(24,8) NOT NULL DEFAULT 0,' +
      " status VARCHAR(16) NOT NULL DEFAULT 'open'," +
      ' request_key VARCHAR(80) NULL,' +
      ' created_at BIGINT NOT NULL DEFAULT 0,' +
      ' updated_at BIGINT NOT NULL DEFAULT 0,' +
      ' filled_at BIGINT NOT NULL DEFAULT 0,' +
      ' UNIQUE KEY uq_stock_req (user_id, request_key),' +
      ' INDEX idx_stock_user (user_id, created_at),' +
      ' INDEX idx_stock_status (status, created_at)' +
      ') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4');
    await pool.query(
      'CREATE TABLE IF NOT EXISTS stock_holdings (' +
      ' user_id INT NOT NULL,' +
      ' code VARCHAR(16) NOT NULL,' +
      " market VARCHAR(8) NOT NULL DEFAULT 'us'," +
      ' symbol VARCHAR(32) NULL,' +
      ' name VARCHAR(160) NULL,' +
      ' qty DECIMAL(28,10) NOT NULL DEFAULT 0,' +
      ' avg_cost_usd DECIMAL(28,8) NOT NULL DEFAULT 0,' +
      ' updated_at BIGINT NOT NULL DEFAULT 0,' +
      ' PRIMARY KEY (user_id, code, market)' +
      ') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4');
  } catch (e) { console.warn('[schema/stocks-trade]', e && e.message); }
}
// ---- محتوى رسمي مبدئي للساحة (أخبار/إعلانات/تحليلات) ----
// يُزرع مرة واحدة فقط (user_id = 0 = الحساب الرسمي) حتى لا تظهر تبويبات
// «الأخبار» و«الإعلانات» فارغة على منصّة جديدة. يمكن تعديل/حذف المنشورات
// لاحقاً من لوحة الإدارة أو من قاعدة البيانات مباشرة.
async function seedSquareOfficial() {
  try {
    const [[c]] = await pool.query('SELECT COUNT(*) AS n FROM square_posts WHERE user_id = 0');
    if (c && Number(c.n) > 0) return;
    const now = Date.now();
    const H = 3600 * 1000;
    const items = [
      { kind: 'ads', h: 1.5, txt: '⚡️ جديد: تحويل العملات صار داخل المحفظة بضغطة واحدة — بدون أي رسوم تحويل، وبسعر السوق اللحظي. جرّبه من المحفظة ← «تحويل عملة».' },
      { kind: 'news', h: 3, txt: '📰 تحديث المنصّة: تحسين سرعة تنفيذ الأوامر وتحديث قوائم الأسواق — السعر يتحدّث الآن لحظياً بالأخضر عند الصعود والأحمر عند الهبوط.' },
      { kind: 'analysis', h: 5, symbol: 'BTC', txt: '📊 تحليل $BTC: راقب منطقة الدعم الأخيرة وحجم التداول عند أي اختراق. الاختراق بلا حجم غالباً يكون فخّاً — انتظر تأكيد الإغلاق فوق المستوى.' },
      { kind: 'news', h: 8, txt: '📰 تنبيه سوق: التقلّبات ترتفع عادةً حول مواعيد البيانات الاقتصادية. اضبط وقف الخسارة قبل الدخول، ولا تفتح صفقة بحجم أكبر من قدرتك على التحمّل.' },
      { kind: 'analysis', h: 12, txt: '📊 إدارة المخاطر: لا تخاطر بأكثر من 1–2% من رأس المال في صفقة واحدة، وحدّد نقطة الخروج قبل أن تفكّر بالربح.' },
      { kind: 'ads', h: 20, txt: '🛡️ أمانك أولاً: فعّل التحقق بخطوتين، ولا تشارك رمز الدخول أو عنوان السحب مع أي شخص. فريق الدعم لا يطلب منك رصيدك ولا رمزك أبداً.' },
      { kind: 'news', h: 30, txt: '📰 معلومة: محفظة العقود الآجلة معزولة عن المحفظة الفورية — التحويل بينهما يدوي، فما تربحه أو تخسره في العقود لا يمسّ رصيدك الفوري.' }
    ];
    for (const it of items) {
      await pool.query(
        'INSERT INTO square_posts (user_id, author, content, image, tag, symbol, kind, created_at) VALUES (0,?,?,?,?,?,?,?)',
        ['Apex Official', it.txt, '', '', it.symbol || '', it.kind, now - Math.round(it.h * H)]
      );
    }
    console.log('[square] seeded official posts:', items.length);
  } catch (e) { console.warn('[square/seed]', e.message); }
}

const identitySchemaReady=ensureSchema();
identitySchemaReady
  .then(function () {
    console.log('[schema] ensured OK');
    return seedSquareOfficial().then(function () {
      return ensureWalletsUnique().then(function (ok) {
        if (ok) return flushWalletMirror();
      });
    });
  })
  .catch((e) => console.error('[schema] ensure FAILED:', e.message));

// ---- Platform commission ledger (trading fees collected) ----
// Server-authoritative accumulator for trading fees. Each executed trade on
// the client reports its fee here; it is tracked SEPARATELY from user balances
// (users' money) — exactly like a real exchange keeps a revenue/commission
// account apart from customer funds. Persisted to its own JSON file so the
// admin panel can read the running total across restarts.
const COMMISSION_FILE = join(__dirname, 'data', 'apex-commission.json');
function loadCommission() {
  try {
    if (existsSync(COMMISSION_FILE)) {
      const d = JSON.parse(readFileSync(COMMISSION_FILE, 'utf8'));
      return { totals: d.totals || {}, count: Number(d.count) || 0, entries: Array.isArray(d.entries) ? d.entries : [] };
    }
  } catch (e) { /* ignore corrupt / missing file */ }
  return { totals: {}, count: 0, entries: [] };
}
const commission = loadCommission();
function saveCommission() {
  try {
    mkdirSync(dirname(COMMISSION_FILE), { recursive: true });
    writeFileSync(COMMISSION_FILE, JSON.stringify(commission));
  } catch (e) { console.warn('[commission] save failed:', e.message); }
}
// Add one fee into the platform commission account. Returns the new per-currency
// total, or null if the input is invalid.
function recordCommission({ amount, currency, userId, userName, source }) {
  const amt = Number(amount);
  const cur = String(currency || 'USDT').toUpperCase();
  if (!(amt > 0) || !isFinite(amt)) return null;
  if (!/^[A-Z0-9]{2,12}$/.test(cur)) return null;
  commission.totals[cur] = (Number(commission.totals[cur]) || 0) + amt;
  commission.count += 1;
  commission.entries.unshift({
    amount: amt, currency: cur, userId: String(userId || ''),
    userName: String(userName || ''), source: String(source || 'trade').slice(0, 24),
    at: Date.now(),
  });
  if (commission.entries.length > 500) commission.entries.length = 500;
  saveCommission();
  return commission.totals[cur];
}

// ============================================================
// سجل عمليات الأرصدة (Audit Log) — يسجّل كل تغيير
// في رصيد أي عملة لأي مستخدم (قبل/بعد/الفرق + المصدر).
// يُحفظ في ملفّ خاص (ضمن PERSIST_FILES) فيبقى بعد إعادة النشر.
// ============================================================
const BAL_AUDIT_FILE = join(__dirname, 'data', 'apex-balance-audit.json');
function loadBalanceAudit() {
  try {
    if (existsSync(BAL_AUDIT_FILE)) {
      const d = JSON.parse(readFileSync(BAL_AUDIT_FILE, 'utf8'));
      return { count: Number(d.count) || 0, entries: Array.isArray(d.entries) ? d.entries : [] };
    }
  } catch (e) { /* ignore corrupt / missing */ }
  return { count: 0, entries: [] };
}
const balAudit = loadBalanceAudit();
let _balAuditDirty = false;
function saveBalanceAudit() {
  try {
    mkdirSync(dirname(BAL_AUDIT_FILE), { recursive: true });
    writeFileSync(BAL_AUDIT_FILE, JSON.stringify(balAudit));
    _balAuditDirty = false;
  } catch (e) { console.warn('[balance-audit] save failed:', e.message); }
}
// خريطة المصادر إلى تسميات عربية مفهومة في اللوحة.
const BAL_SRC_LABEL = {
  applyDeltas: 'تداول/تحويل', addDeposit: 'إيداع/شحن', debitBalance: 'خصم/سحب', setBalances: 'مزامنة',
};
// سجّل فرق الأرصدة بين لقطتين (before/after) كسطر أو أكثر في السجل.
function logBalanceDiff(userId, before, after, source, su) {
  try {
    const EPS = 1e-8;
    const syms = new Set([...Object.keys(before || {}), ...Object.keys(after || {})]);
    const at = Date.now();
    let wrote = false;
    for (const sym of syms) {
      const b = Number((before || {})[sym]) || 0;
      const a = Number((after || {})[sym]) || 0;
      const delta = +(a - b).toFixed(10);
      if (Math.abs(delta) < EPS) continue;
      balAudit.entries.unshift({
        userId: String(userId), userName: (su && (su.name || su.email)) || '',
        userEmail: (su && su.email) || '',
        currency: String(sym).toUpperCase().slice(0, 12),
        before: +b.toFixed(8), after: +a.toFixed(8), delta: +delta.toFixed(8),
        source: String(source || ''), sourceLabel: BAL_SRC_LABEL[source] || String(source || ''),
        at,
      });
      wrote = true;
    }
    if (wrote) {
      balAudit.count += 1;
      if (balAudit.entries.length > 5000) balAudit.entries.length = 5000;
      _balAuditDirty = true;
    }
  } catch (e) { /* non-fatal */ }
}
// حفظ دوري (كل 5ث) لتجنّب كثرة الكتابة عند تداول كثيف.
setInterval(() => { if (_balAuditDirty) saveBalanceAudit(); }, 5000).unref?.();

// ============================================================
// سجل تدقيق استعادة الحسابات (Recovery Audit Log)
// يسجّل كل عملية استعادة حساب يقوم بها الأدمن (تغيير البريد/كلمة المرور/2FA).
// ============================================================
const RECOVERY_AUDIT_FILE = join(__dirname, 'data', 'apex-recovery-audit.json');
function loadRecoveryAudit() {
  try {
    if (existsSync(RECOVERY_AUDIT_FILE)) {
      const d = JSON.parse(readFileSync(RECOVERY_AUDIT_FILE, 'utf8'));
      return { count: Number(d.count) || 0, entries: Array.isArray(d.entries) ? d.entries : [] };
    }
  } catch (e) { /* ignore corrupt / missing */ }
  return { count: 0, entries: [] };
}
const recoveryAudit = loadRecoveryAudit();
let _recoveryAuditDirty = false;
function saveRecoveryAudit() {
  try {
    mkdirSync(dirname(RECOVERY_AUDIT_FILE), { recursive: true });
    writeFileSync(RECOVERY_AUDIT_FILE, JSON.stringify(recoveryAudit));
    _recoveryAuditDirty = false;
  } catch (e) { console.warn('[recovery-audit] save failed:', e.message); }
}
// سجّل عملية استعادة حساب كسطر في السجل.
function logRecovery(entry) {
  try {
    recoveryAudit.entries.unshift({
      at: Date.now(),
      admin: String((entry && entry.admin) || 'admin'),
      userId: String((entry && entry.userId) || ''),
      userName: String((entry && entry.userName) || ''),
      oldEmail: String((entry && entry.oldEmail) || ''),
      newEmail: String((entry && entry.newEmail) || ''),
      emailChanged: !!(entry && entry.emailChanged),
      passwordReset: !!(entry && entry.passwordReset),
      force2fa: !!(entry && entry.force2fa),
      ip: String((entry && entry.ip) || ''),
    });
    recoveryAudit.count += 1;
    if (recoveryAudit.entries.length > 5000) recoveryAudit.entries.length = 5000;
    _recoveryAuditDirty = true;
  } catch (e) { /* non-fatal */ }
}
setInterval(() => { if (_recoveryAuditDirty) saveRecoveryAudit(); }, 5000).unref?.();

// ============================================================
// قالب بريد احترافي موحّد (RTL عربي، بلا CDN/صور خارجية)
// renderEmailTemplate({ title, intro, code, note, ctaText, ctaUrl, lines })
// ============================================================
function renderEmailTemplate(opts) {
  const o = opts || {};
  const esc = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const title = esc(o.title || 'Apex');
  const intro = o.intro ? ('<p style="margin:0 0 14px;font-size:15px;line-height:1.9;color:#cdd3e0">' + esc(o.intro) + '</p>') : '';
  const codeBlock = o.code
    ? ('<div style="margin:18px 0;padding:18px 12px;background:#0f1522;border:1px solid #273247;border-radius:12px;text-align:center">'
      + '<div style="font-size:12px;color:#8b93a7;margin-bottom:8px">رمز التحقق</div>'
      + '<div style="font-size:32px;font-weight:bold;letter-spacing:10px;color:#e0a615;font-family:Consolas,monospace">' + esc(o.code) + '</div>'
      + '</div>')
    : '';
  const extraLines = Array.isArray(o.lines)
    ? o.lines.map((l) => '<p style="margin:0 0 10px;font-size:14px;line-height:1.9;color:#cdd3e0">' + esc(l) + '</p>').join('')
    : '';
  const note = o.note ? ('<p style="margin:16px 0 0;font-size:12px;line-height:1.8;color:#8b93a7">' + esc(o.note) + '</p>') : '';
  return [
    '<!doctype html><html dir="rtl" lang="ar"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1"></head>',
    '<body style="margin:0;padding:0;background:#070b12">',
    '<div style="max-width:560px;margin:0 auto;padding:28px 16px;font-family:Tahoma,Arial,sans-serif;direction:rtl;text-align:right">',
    '<div style="background:linear-gradient(135deg,#131a28,#0c1119);border:1px solid #273247;border-radius:18px;overflow:hidden">',
    '<div style="padding:20px 24px;background:linear-gradient(135deg,#e0a615,#b8860b);text-align:center">',
    '<div style="font-size:26px;font-weight:bold;color:#0b0f17;letter-spacing:2px">APEX</div>',
    '</div>',
    '<div style="padding:26px 24px">',
    '<h2 style="margin:0 0 14px;font-size:19px;color:#f3f5f9">' + title + '</h2>',
    intro, codeBlock, extraLines, note,
    '</div>',
    '<div style="padding:16px 24px;border-top:1px solid #1d2634;text-align:center;font-size:11px;color:#6b7280">',
    '© Apex — جميع الحقوق محفوظة. هذه رسالة آلية، يُرجى عدم الردّ عليها.',
    '</div>',
    '</div></div></body></html>',
  ].join('');
}

// ---- Futures wallet (SEPARATE from the Spot balance) ----
// Money safety: the futures wallet is a server-authoritative store, kept in its
// own JSON file, exactly like the commission ledger. Spot balances live inside
// the user record (store.applyDeltas / debitBalance), futures balances live
// here, keyed by user id. The only way money moves between the two is the
// atomic internal-transfer route below, which debits one side (rejecting any
// below-zero result) BEFORE crediting the other, with rollback on failure.
// No path here can create balance from nothing.
const FUTURES_FILE = join(__dirname, 'data', 'apex-futures.json');
function loadFutures() {
  try {
    if (existsSync(FUTURES_FILE)) {
      const d = JSON.parse(readFileSync(FUTURES_FILE, 'utf8'));
      return (d && typeof d === 'object' && d.wallets && typeof d.wallets === 'object') ? d.wallets : {};
    }
  } catch (e) { /* ignore corrupt / missing file */ }
  return {};
}
const futuresWallets = loadFutures(); // { userId: { USDT: 12.5, BTC: 0.1, ... } }
function saveFutures() {
  try {
    mkdirSync(dirname(FUTURES_FILE), { recursive: true });
    writeFileSync(FUTURES_FILE, JSON.stringify({ wallets: futuresWallets }));
  } catch (e) { console.warn('[futures] save failed:', e.message); }
}
function futuresBalances(userId) {
  const w = futuresWallets[userId];
  return (w && typeof w === 'object') ? w : {};
}
// Apply a signed per-currency delta to a user's futures wallet ATOMICALLY.
// Returns the new balances on success, or null if ANY resulting balance would
// go below zero (so money can never be created). Nothing is persisted on
// rejection. `amt` values must be finite numbers.
function futuresApply(userId, deltas) {
  const cur = futuresBalances(userId);
  const next = {};
  for (const k in cur) next[k] = Number(cur[k]) || 0;
  for (const rawK in deltas) {
    const k = String(rawK).toUpperCase();
    const d = Number(deltas[rawK]);
    if (!isFinite(d)) return null;
    const v = (Number(next[k]) || 0) + d;
    if (v < -1e-9) return null; // would create money / overdraw -> reject
    next[k] = v < 1e-12 ? 0 : v;
  }
  // drop zeroed-out currencies to keep the wallet tidy
  for (const k in next) if (!(next[k] > 0)) delete next[k];
  futuresWallets[userId] = next;
  saveFutures();
  return next;
}

// ---- Copy wallet (محفظة النسخ — منفصلة تماماً عن الفوري/العقود) ----
// المال لا يتغيّر إلا بفعلين حقيقيين: (1) تحويل داخلي من المحفظة الفورية عند
// بدء/زيادة النسخ، (2) تسوية أرباح/خسائر ناتجة عن صفقات المتداول الرئيسي الفعلية.
// لا شيء يُحتسب تلقائياً أو عشوائياً — الرصيد يبقى ثابتاً حتى تحدث تسوية حقيقية.
const COPY_FILE = join(__dirname, 'data', 'apex-copywallet.json');
function loadCopyW() {
  try {
    if (existsSync(COPY_FILE)) {
      const d = JSON.parse(readFileSync(COPY_FILE, 'utf8'));
      return (d && typeof d === 'object' && d.wallets && typeof d.wallets === 'object') ? d.wallets : {};
    }
  } catch (e) { /* ignore corrupt / missing file */ }
  return {};
}
const copyWallets = loadCopyW(); // { userId: { avail: 0, locked: 0 } }
function saveCopyW() {
  try {
    mkdirSync(dirname(COPY_FILE), { recursive: true });
    writeFileSync(COPY_FILE, JSON.stringify({ wallets: copyWallets }));
  } catch (e) { console.warn('[copywallet] save failed:', e.message); }
}
function copyWallet(userId) {
  const w = copyWallets[String(userId)];
  return { avail: Number((w && w.avail) || 0), locked: Number((w && w.locked) || 0) };
}
function copyWalletSet(userId, avail, locked) {
  copyWallets[String(userId)] = { avail: Math.max(0, Number(avail) || 0), locked: Math.max(0, Number(locked) || 0) };
  saveCopyW();
  return copyWallet(userId);
}
// رصيد قائم فعلاً = المتاح (داخل علاقات نسخ نشطة). لا يُخصم من المتاح إلا بالتسوية.
function copyDeployed(userId) {
  const w = copyWallet(userId);
  return Math.max(0, w.avail - w.locked);
}

// ---- User preferences (notification toggles) ----
// تفضيلات المستخدم — حالياً: تفعيل/إيقاف تنبيهات الحوالات البريدية
// (إيداع/سحب/تحويل). رموز OTP والأمان تُرسَل دائماً بغض النظر عن هذا.
// مخزن JSON بسيط مُفتاح بمعرّف المستخدم (نصًّا).
const PREFS_FILE = join(__dirname, 'data', 'apex-prefs.json');
function loadPrefs() {
  try {
    if (existsSync(PREFS_FILE)) {
      const d = JSON.parse(readFileSync(PREFS_FILE, 'utf8'));
      return (d && typeof d === 'object') ? d : {};
    }
  } catch (e) { /* ignore corrupt / missing file */ }
  return {};
}
const userPrefs = loadPrefs(); // { userId: { emailAlerts: true } }
function savePrefs() {
  try {
    mkdirSync(dirname(PREFS_FILE), { recursive: true });
    writeFileSync(PREFS_FILE, JSON.stringify(userPrefs));
  } catch (e) { console.warn('[prefs] save failed:', e.message); }
}
function getPrefs(userId) {
  const p = userPrefs[String(userId)];
  return {
    emailAlerts: !p || p.emailAlerts !== false, // الافتراضي: مفعّل
  };
}
function setPrefs(userId, patch) {
  const cur = userPrefs[String(userId)] || {};
  if (patch && Object.prototype.hasOwnProperty.call(patch, 'emailAlerts')) {
    cur.emailAlerts = !!patch.emailAlerts;
  }
  userPrefs[String(userId)] = cur;
  savePrefs();
  return getPrefs(userId);
}
// هل تنبيهات الحوالات البريدية مُفعّلة لهذا المستخدم؟ (افتراضياً نعم)
function emailAlertsOn(userId) { return getPrefs(userId).emailAlerts; }
// غلاف آمن لتنبيه الحوالة: يحترم تفضيل المستخدم قبل الإرسال.
function alertTransfer(ownerId, args) {
  try { if (emailAlertsOn(ownerId)) return sendTransferAlert(args); } catch (e) {}
  return null;
}

// ---- Security log: balance-tampering / money-safety events ----
// Dedicated, append-only audit trail for every ATTEMPT to move money in a way
// the server refuses: trying to spend more than you own (applyDeltas / debit
// rejected -> money would be created from nothing), tampered request payloads
// (NaN / negative deltas, mismatched symbol, over-cap notional), and invalid
// client-reported fees. Kept in its own JSON file, SEPARATE from the admin
// action log, so security review stays focused on money-safety.
const SECURITY_FILE = join(__dirname, 'data', 'apex-security.json');
function loadSecurity() {
  try {
    if (existsSync(SECURITY_FILE)) {
      const d = JSON.parse(readFileSync(SECURITY_FILE, 'utf8'));
      return { count: Number(d.count) || 0, entries: Array.isArray(d.entries) ? d.entries : [] };
    }
  } catch (e) { /* ignore corrupt / missing file */ }
  return { count: 0, entries: [] };
}
const security = loadSecurity();
function saveSecurity() {
  try {
    mkdirSync(dirname(SECURITY_FILE), { recursive: true });
    writeFileSync(SECURITY_FILE, JSON.stringify(security));
  } catch (e) { console.warn('[security] save failed:', e.message); }
}
// Best-effort client IP (honours a single x-forwarded-for hop behind a proxy).
function clientIp(req) {
  const xf = String((req && req.headers && req.headers['x-forwarded-for']) || '').split(',')[0].trim();
  return (xf || (req && req.ip) || (req && req.socket && req.socket.remoteAddress) || '').slice(0, 60);
}
// Core writer. severity: 'critical' (money would be created) | 'warning' | 'info'.
function logSecurityEvent({ user = null, ip = '', ua = '', path = '', kind, severity = 'warning', detail = '', meta = null }) {
  const entry = {
    id: 'S' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    at: Date.now(),
    kind: String(kind || '').slice(0, 40),
    severity: (severity === 'critical' || severity === 'info') ? severity : 'warning',
    detail: String(detail || '').slice(0, 300),
    userId: user ? (user.id || '') : '',
    uid: user ? (user.uid || '') : '',
    userName: user ? (user.name || '') : '',
    userEmail: user ? (user.email || '') : '',
    ip: ip || '', ua: String(ua || '').slice(0, 180), path: String(path || '').slice(0, 80),
    meta: (meta && typeof meta === 'object') ? meta : null,
  };
  security.entries.unshift(entry);
  security.count += 1;
  if (security.entries.length > 1000) security.entries.length = 1000; // cap stored history
  saveSecurity();
  const tag = entry.severity === 'critical' ? '[SECURITY!]' : '[security]';
  console.warn(`${tag} ${entry.kind} user=${entry.userEmail || entry.userId || '-'} ip=${entry.ip} ${entry.detail}`);
  return entry;
}
// Convenience wrapper that pulls user/ip/ua/path straight off an Express req.
function logSecurity(req, opts) {
  return logSecurityEvent({
    user: (req && req.user) ? req.user : null,
    ip: clientIp(req),
    ua: (req && req.headers && req.headers['user-agent']) || '',
    path: req ? (req.method + ' ' + (req.originalUrl || req.url || '')) : '',
    ...opts,
  });
}

// ---- Operations log: withdrawals + KYC/verification lifecycle ----
// A business-level audit trail, SEPARATE from the money-safety security log and
// the admin action log. It records user-facing operations the operator cares
// about day to day: withdrawal requests (ok / rejected) and identity
// verification events (submitted at registration, resubmitted, approved,
// rejected, banned). Persisted in its own JSON file and exposed to the admin
// via GET /api/admin/ops-log.
const OPS_FILE = join(__dirname, 'data', 'apex-ops.json');
function loadOps() {
  try {
    if (existsSync(OPS_FILE)) {
      const d = JSON.parse(readFileSync(OPS_FILE, 'utf8'));
      return { count: Number(d.count) || 0, entries: Array.isArray(d.entries) ? d.entries : [] };
    }
  } catch (e) { /* ignore corrupt / missing file */ }
  return { count: 0, entries: [] };
}
const opsLog = loadOps();
function saveOps() {
  try {
    mkdirSync(dirname(OPS_FILE), { recursive: true });
    writeFileSync(OPS_FILE, JSON.stringify(opsLog));
  } catch (e) { console.warn('[ops] save failed:', e.message); }
}
// Core writer. category: 'withdraw' | 'kyc' | 'info'. status: 'ok' | 'rejected'
// | 'pending' | 'info'.
function logOpsEvent({ user = null, ip = '', ua = '', path = '', category = 'info', kind = '',
                       status = 'info', amount = null, currency = '', detail = '', meta = null }) {
  const entry = {
    id: 'O' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    at: Date.now(),
    category: String(category || 'info').slice(0, 20),
    kind: String(kind || '').slice(0, 40),
    status: String(status || 'info').slice(0, 16),
    amount: (amount === undefined || amount === null) ? null : (Number(amount) || 0),
    currency: currency ? String(currency).toUpperCase().slice(0, 12) : '',
    detail: String(detail || '').slice(0, 300),
    userId: user ? String(user.id || user.uid || '') : '',
    uid: user ? (user.uid || '') : '',
    userName: user ? (user.name || '') : '',
    userEmail: user ? (user.email || '') : '',
    ip: ip || '', ua: String(ua || '').slice(0, 180), path: String(path || '').slice(0, 80),
    meta: (meta && typeof meta === 'object') ? meta : null,
  };
  opsLog.entries.unshift(entry);
  opsLog.count += 1;
  if (opsLog.entries.length > 2000) opsLog.entries.length = 2000; // cap stored history
  saveOps();
  const money = entry.currency ? (entry.amount + ' ' + entry.currency) : '';
  console.log(`[ops] ${entry.category}/${entry.kind} status=${entry.status} user=${entry.userEmail || entry.userId || '-'} ${money} ${entry.detail}`);
  return entry;
}
// Convenience wrapper off an Express req (uses req.user when present; callers
// without an authenticated req — e.g. register / admin actions — pass `user`).
function logOps(req, opts) {
  return logOpsEvent(Object.assign({
    user: (req && req.user) ? req.user : null,
    ip: clientIp(req),
    ua: (req && req.headers && req.headers['user-agent']) || '',
    path: req ? (req.method + ' ' + (req.originalUrl || req.url || '')).slice(0, 80) : '',
  }, opts || {}));
}

// Scan a client-sent deltas object for tamper signatures (NaN / Infinity).
function inspectDeltas(deltas) {
  const bad = [];
  for (const k in deltas) { if (!isFinite(Number(deltas[k]))) bad.push(k); }
  return { bad };
}

// ============================================================================
//  Admin two-factor authentication (TOTP / RFC 6238) — no external deps.
//  The admin password is the first factor; a 6-digit time-based code from an
//  authenticator app (Google Authenticator / Authy / 1Password ...) is the
//  second. The shared secret is persisted server-side (data file) so it
//  survives restarts, and can be pinned via the ADMIN_2FA_SECRET env var.
// ============================================================================
const ADMIN_2FA_ISSUER = process.env.ADMIN_2FA_ISSUER || 'Apex Admin';
const TWOFA_FILE = join(__dirname, 'data', 'apex-admin-2fa.json');
const B32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32Encode(buf) {
  let bits = 0, value = 0, out = '';
  for (let i = 0; i < buf.length; i++) {
    value = (value << 8) | buf[i]; bits += 8;
    while (bits >= 5) { out += B32_ALPHABET[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}
function base32Decode(str) {
  const clean = String(str || '').toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0, value = 0; const out = [];
  for (let i = 0; i < clean.length; i++) {
    const idx = B32_ALPHABET.indexOf(clean[i]);
    if (idx < 0) continue;
    value = (value << 5) | idx; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 0xff); bits -= 8; }
  }
  return Buffer.from(out);
}
// HOTP (RFC 4226) for an 8-byte counter.
function hotp(secretBuf, counter) {
  const buf = Buffer.alloc(8);
  // write counter as 64-bit big-endian (safe for the TOTP time range)
  buf.writeUInt32BE(Math.floor(counter / 0x100000000), 0);
  buf.writeUInt32BE(counter >>> 0, 4);
  const hmac = createHmac('sha1', secretBuf).update(buf).digest();
  const off = hmac[hmac.length - 1] & 0xf;
  const bin = ((hmac[off] & 0x7f) << 24) | ((hmac[off + 1] & 0xff) << 16)
            | ((hmac[off + 2] & 0xff) << 8) | (hmac[off + 3] & 0xff);
  return (bin % 1000000).toString().padStart(6, '0');
}
// Verify a TOTP code with a +/- 1 step tolerance (clock skew).
function totpVerify(secretB32, code, step = 30, window = 2) {
  const c = String(code || '').replace(/\D/g, '');
  if (c.length !== 6) return false;
  const secret = base32Decode(secretB32);
  if (!secret.length) return false;
  const counter = Math.floor(Date.now() / 1000 / step);
  for (let w = -window; w <= window; w++) {
    const expected = hotp(secret, counter + w);
    // constant-time compare
    const a = Buffer.from(expected), b = Buffer.from(c);
    if (a.length === b.length && timingSafeEqual(a, b)) return true;
  }
  return false;
}
function generateTotpSecret() { return base32Encode(randomBytes(20)); }
function otpauthUri(secret, label) {
  const iss = encodeURIComponent(ADMIN_2FA_ISSUER);
  const lbl = encodeURIComponent(label || ADMIN_USER || 'admin');
  return `otpauth://totp/${iss}:${lbl}?secret=${secret}&issuer=${iss}&algorithm=SHA1&digits=6&period=30`;
}
// Persisted 2FA state: { secret, enabled, updatedAt }.
function loadTwoFa() {
  if (process.env.ADMIN_2FA_SECRET) {
    return { secret: process.env.ADMIN_2FA_SECRET, enabled: true, env: true };
  }
  try {
    if (existsSync(TWOFA_FILE)) {
      const d = JSON.parse(readFileSync(TWOFA_FILE, 'utf8'));
      return { secret: d.secret || '', enabled: !!d.enabled, updatedAt: d.updatedAt || 0 };
    }
  } catch (e) { /* ignore */ }
  return { secret: '', enabled: false };
}
const twoFa = loadTwoFa();
function saveTwoFa() {
  if (twoFa.env) return; // pinned via env; nothing to persist
  try {
    mkdirSync(dirname(TWOFA_FILE), { recursive: true });
    writeFileSync(TWOFA_FILE, JSON.stringify({ secret: twoFa.secret, enabled: twoFa.enabled, updatedAt: Date.now() }));
  } catch (e) { console.warn('[2fa] save failed', e.message); }
}
// Short-lived, single-use tokens that bridge the password step and the OTP
// step (kept in memory only; they are NOT admin sessions).
const twoFaPending = new Map(); // token -> { kind:'verify'|'setup', secret, exp }
const TWOFA_TTL = 5 * 60 * 1000;
function newPending(kind, secret) {
  const token = 'P' + randomBytes(18).toString('hex');
  twoFaPending.set(token, { kind, secret: secret || twoFa.secret, exp: Date.now() + TWOFA_TTL });
  return token;
}
function takePending(token, kind) {
  const p = twoFaPending.get(String(token || ''));
  if (!p) return null;
  twoFaPending.delete(String(token)); // single use
  if (p.kind !== kind || p.exp < Date.now()) return null;
  return p;
}
// Housekeeping: drop expired pending tokens every few minutes.
setInterval(() => { const now = Date.now(); for (const [k, v] of twoFaPending) if (v.exp < now) twoFaPending.delete(k); }, 60 * 1000).unref();


// ---- Price cache: the only thing that talks to Binance ----
const prices = new PriceCache({
  symbols: SYMBOLS,
  refreshMs: PRICE_REFRESH_MS,
  alertThreshold: ALERT_THRESHOLD,
  alertSymbols: ALERT_SYMBOLS,
  // One shared upstream price feed: no second polling stream for Home.
  fetchData: async (list, options) => {
    await markets.ensureReady();
    // Routine public refresh reads shared memory only. Explicit financial quote refresh stays independent.
    if(options)await markets.refreshSymbols(list, options);
    return markets.getMany(list).map(t => ({symbol:t.s,lastPrice:t.c,
      priceChangePercent:t.P,highPrice:t.h,lowPrice:t.l,volume:t.v??0,
      quoteVolume:t.q,updatedAt:markets.freshAt.get(t.s)||0}));
  },
});
prices.on('alert', (a) => {
  const arrow = a.direction === 'up' ? '\u25B2' : '\u25BC';
  console.log(`[ALERT] ${a.symbol} ${arrow} ${a.changePct24h.toFixed(2)}% (>= ${a.threshold}%) @ ${a.price}`);
});
prices.on('error', (e) => console.warn('[priceCache]', e.message));
// Started only after a recent visitor request.

// ---- Full market cache: the ONLY thing that pulls the full Binance list ----
const markets = new MarketCache({
  refreshMs: MARKET_REFRESH_MS,
  fullMs: MARKET_FULL_MS,
  hotCount: MARKET_HOT,
  watchMs: WATCH_REFRESH_MS,
  watchLimit: WATCH_LIMIT,
  metadataMs: MARKET_META_MS,
});
// Started only after a recent visitor request.

// ---- Demand-driven public feeds (open-order feed remains independent) ----
const FEED_IDLE_MS = Math.max(15000, Number(process.env.FEED_IDLE_MS) || 60000);
let _feedLastVisitorAt = 0;
let _visitorFeedsRunning = false;
let _feedResumedAt = 0;
function visitorFeedsActive() {
  return _visitorFeedsRunning && Date.now() - _feedLastVisitorAt < FEED_IDLE_MS;
}
function noteFeedVisitor() {
  _feedLastVisitorAt = Date.now();
  if (_visitorFeedsRunning) return;
  _visitorFeedsRunning = true;
  _feedResumedAt = Date.now();
  prices.start();
  markets.start();
  // No eager 25,000-bar warm-up on every return from idle.
}
function reconcileVisitorFeeds() {
  if (_visitorFeedsRunning && !visitorFeedsActive()) {
    _visitorFeedsRunning = false;
    prices.stop();
    markets.stop();
    _deadSince = 0;
  }
}
setInterval(reconcileVisitorFeeds, 5000).unref();

// ---- Connection watchdog: auto-recover, and let the process manager restart
// us if the data feed stays dead. "Stale" = no fresh price for a while -> we
// force an immediate refresh to self-heal. "Dead" = still nothing after the
// hard limit -> exit(1) so PM2/systemd restarts us from a clean state.
const WATCH_STALE_MS = Math.max(PRICE_REFRESH_MS * 3, Number(process.env.WATCH_STALE_MS) || 180000);
const WATCH_DEAD_MS = Math.max(WATCH_STALE_MS * 4, Number(process.env.WATCH_DEAD_MS) || 900000);
function _lastPriceTs() { let m = 0; for (const e of prices.getAll()) if (e && e.updatedAt > m) m = e.updatedAt; for(const at of markets.freshAt.values())if(at>m)m=at; return m; }
let _deadSince = 0;
setInterval(() => {
  if (!visitorFeedsActive()) { _deadSince = 0; return; }
  const now = Date.now();
  if (now - _feedResumedAt < WATCH_STALE_MS) return;
  const last = _lastPriceTs();
  const age = last ? now - last : Infinity;
  if (age > WATCH_STALE_MS) {
    prices.refresh().catch(() => {});   // self-heal: force a refresh
    markets.refresh().catch(() => {});
    if (!_deadSince) _deadSince = now;
    const deadFor = now - _deadSince;
    console.warn(`[watchdog] data stale ${Math.round(age / 1000)}s (dead ${Math.round(deadFor / 1000)}s), active source: ${getActiveSource()}`);
    if (deadFor > WATCH_DEAD_MS) {
      console.error('[watchdog] data feed dead past hard limit -> exiting for auto-restart');
      process.exit(1); // PM2 / systemd brings the process back up
    }
  } else {
    _deadSince = 0; // healthy again
  }
}, 15000).unref();

// ---- Portfolio (in-memory demo store) ----
const portfolios = new PortfolioStore(prices);

const app = express();

app.get('/health', (req, res) => {
  res.status(200).send('ok');
});


app.disable('x-powered-by');
app.set('trust proxy', 1); // needed for correct client IPs behind a proxy
// CSP مفعّلة الآن. الصفحات تستخدم سكربتات inline، لذلك نسمح بـ 'unsafe-inline'
// (وإلا تنكسر كل الصفحات) — لكن CSP حتى بهذا الشكل تمنع: <object>/<embed>،
// تغيير <base>، إرسال الفورمات لموقع خارجي، التأطير من موقع آخر (clickjacking)،
// وأي تحميل عبر http غير مشفّر. الخطوة الأقوى لاحقاً: نقل السكربتات لملفات
// خارجية وحذف 'unsafe-inline'.
app.use(helmet({
  contentSecurityPolicy: {
    useDefaults: false,
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "'unsafe-inline'", "'unsafe-eval'", 'https:'],
      styleSrc: ["'self'", "'unsafe-inline'", 'https:'],
      imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
      fontSrc: ["'self'", 'data:', 'https:'],
      mediaSrc: ["'self'", 'data:', 'blob:', 'https:'],
      connectSrc: ["'self'", 'https:', 'wss:'],
      frameSrc: ["'self'", 'https:'],
      workerSrc: ["'self'", 'blob:'],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'"],
      frameAncestors: ["'self'"],
      upgradeInsecureRequests: [],
    },
  },
  referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
  crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
}));

// SECURITY EMERGENCY CONTAINMENT: unsupported client-authoritative money paths.
const securityBlockedWrites = new Set([
  '/api/wallet/apply', '/api/wallet/futures/apply', '/api/wallet/fee',
  '/api/futures/state',
  '/api/copy/trade', '/api/copy/room/open', '/api/copy/room/close',
  '/api/copy/settle', '/api/copy/start', '/api/copy/fund', '/api/copy/stop', '/api/copy/apply',
  '/api/admin/commission/withdraw', '/api/apx/trade', '/api/apx/notify',
]);
const securityPreLimiter = rateLimit({ windowMs: 60000, max: Number(process.env.RATE_MAX || 600),
  standardHeaders: true, legacyHeaders: false, message: { error: 'too_many_requests' } });
app.use('/api', securityPreLimiter);
// ---- Emergency containment: legacy browser-authoritative futures ----
// Always on. No environment flag can silently reopen unverified settlement.
function futuresContainment(req, res, next) {
  let p = String(req.path || '').replace(/\/+$/, '').toLowerCase();
  try { p = decodeURIComponent(p); } catch (_) { return res.status(400).json({error:'bad_path'}); }
  const method = String(req.method || '').toUpperCase();
  // Serve the existing audited read-only page; financial mutation guards below remain active.
  // Existing cached/mobile pages may still run: deny their mutation requests.
  const direct = /^\/api\/futures(?:\/|$)/.test(p) && p !== '/api/futures/reconciliation';
  const transfer = p === '/api/wallet/transfer-internal' && !['GET', 'HEAD', 'OPTIONS'].includes(method);
  const apply = p === '/api/wallet/futures/apply';
  if (direct || transfer || apply) {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(409).json({ok:false,error:'futures_reconciliation_required',
      message:'هذه واجهة قديمة؛ افتح صفحة العقود المحدّثة لتنفيذ العملية على السيرفر.'});
  }
  next();
}
app.use(futuresContainment);
// Isolated demonstration; no Apex credentials or financial operations.
app.use('/demo-otp', otpDemoRouter);

app.use((req, res, next) => {
  const p = String(req.path || '').replace(/\/+$/, '').toLowerCase();
  if (p === '/__dev' || p.startsWith('/__dev/') || p === '/api/auth/reset-password/code')
    return res.status(404).json({ error: 'not_found' });
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) &&
      (securityBlockedWrites.has(p) || /^\/api\/wallet\/[^/]+\/buy$/.test(p)))
    return res.status(409).json({ error: 'server_settlement_required',
      message: 'هذه العملية موقوفة أمنياً حتى تُنفّذ وتسوى على السيرفر.' });
  const otpIssuers = ['/api/auth/login', '/api/auth/login/resend-otp', '/api/auth/forgot-password',
    '/api/auth/change-email', '/api/wallet/withdraw/request-otp'];
  const localLoginOtp = ['/api/auth/login', '/api/auth/login/resend-otp'].includes(p) && isLocalOtpDevelopment(req);
  /* حاجز عام: أي مسار يُصدر رمز بريد يُرفض إذا لم تكن خدمة البريد مهيّأة.
     استثناء مقصود: تسجيل الدخول نفسه — حتى يستطيع المالك/المستخدم الدخول بكلمة المرور
     عندما لا يوجد بريد، ثم يعود OTP تلقائياً بعد ضبط البريد.
     لإرجاع المنع الصارم: LOGIN_OTP_NO_MAIL=block */
  const _noMailLoginAllowed = String(process.env.LOGIN_OTP_NO_MAIL || 'skip').toLowerCase() !== 'block'
    && ['/api/auth/login', '/api/auth/login/verify-otp'].includes(p);
  if (req.method === 'POST' && otpIssuers.includes(p) && !isMailerConfigured() && !localLoginOtp && !_noMailLoginAllowed)
    return res.status(503).json({ error: 'mail_unavailable' });
  if (p.startsWith('/api/') && !['GET','HEAD','OPTIONS'].includes(req.method) &&
      p !== '/api/auth/oauth/apple/callback') {
    const origin = req.headers.origin;
    if ((origin && !securityOrigins.has(origin) && !sameOriginAllowed(req)) || req.headers['sec-fetch-site'] === 'cross-site')
      return res.status(403).json({ error: 'origin_forbidden' });
  }
  if (p.startsWith('/api/') && req.headers.authorization)
    res.setHeader('Cache-Control', 'no-store');
  next();
});

// Body parsing: most endpoints only exchange tiny JSON payloads (10kb is
// plenty and limits abuse). Registration is the exception — it carries a
// base64 identity-document image — so that ONE route gets a larger limit.
const bigJson = express.json({ limit: '3mb', inflate: false });
const smallJson = express.json({ limit: '10kb', inflate: false });
const assistantJson = express.json({ limit: '40kb', inflate: false });
const passkeyJson = express.json({ limit: '64kb', inflate: false });
app.use((req, res, next) => {
  if (req.path === '/api/assistant/chat') return assistantJson(req, res, next);
  if (req.path.startsWith('/api/auth/passkeys/')) return passkeyJson(req, res, next);
  if (req.path === '/api/auth/register' || req.path === '/api/auth/reverify' || req.path.startsWith('/api/square/') || req.path.startsWith('/api/admin/square/') || req.path.startsWith('/api/futures/')) return bigJson(req, res, next);
  return smallJson(req, res, next);
});
const securityOrigins = new Set(ALLOWED_ORIGINS.filter((x) => x !== '*'));
securityOrigins.add('https://apex-crypto-5wqj.onrender.com');
/* نطاقات النشر الحقيقية: Render يضبط RENDER_EXTERNAL_URL تلقائياً،
   وإلا نطاق الموقع من PUBLIC_BASE_URL. بدونها تُرفض كل طلبات POST من الموقع نفسه. */
[process.env.PUBLIC_BASE_URL, process.env.RENDER_EXTERNAL_URL].forEach((u) => {
  const v = String(u || '').trim().replace(/\/+$/, '');
  if (v) securityOrigins.add(v);
});
/* السماح بالطلبات المتوافقة مع نطاق الموقع نفسه (Same-Origin) مهما كان اسم النطاق،
   لأن Origin في المتصفح لا يمكن تزويره خارجيًا. */
function sameOriginAllowed(req) {
  try {
    const raw = String(req.headers.origin || '').trim();
    if (!raw) return false;
    const o = new URL(raw);
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim().toLowerCase();
    if (!host || o.host.toLowerCase() !== host) return false;
    if (o.protocol === 'https:') return true;
    return ['localhost', '127.0.0.1', '[::1]'].includes(o.hostname);
  } catch (e) { return false; }
}
for (const origin of String(process.env.WEBAUTHN_ORIGIN || '').split(',').map(x => x.trim()).filter(Boolean)) {
  const url = new URL(origin);
  if (url.origin !== origin) throw new Error('WEBAUTHN_ORIGIN must be an origin without a path or trailing slash.');
  securityOrigins.add(origin);
}
if (process.env.NODE_ENV === 'development') {
  securityOrigins.add('http://localhost:' + PORT);
  securityOrigins.add('http://127.0.0.1:' + PORT);
}
if (process.env.PUBLIC_BASE_URL) securityOrigins.add(new URL(process.env.PUBLIC_BASE_URL).origin);
app.use(cors({
  origin: (origin, cb) => cb(null, !origin || securityOrigins.has(origin)),
}));

// نحفظ مسار كل طلب في سياق غير متزامن، فتعرف "هوك الرصيد" أي عملية أنتجت
// الحركة (سحب/تحويل/تداول...) وتُسجّلها في السجل بالاسم الصحيح.
app.use((req, res, next) => {
  try { reqCtx.run({ path: String(req.path || ''), method: String(req.method || '') }, () => next()); }
  catch (e) { next(); }
});

// ---- ضغط gzip مدمج (بلا حزم خارجية) ----
// يضغط ردود JSON والـHTML/CSS/JS النصّية قبل إرسالها، فيوفّر حتى ~70-80%
// من النقل — وهذا أكبر مستهلِك لأن صفحة التداول تستطلِع الأسعار باستمرار.
// الصور (png/jpg) لا تُضغط (مضغوطة أصلاً) وتمرّ كما هي، ونعتمد على التخزين لها.
function gzipMiddleware(req, res, next) {
  // Vary on both raw and compressed responses, preserving CORS Vary: Origin.
  res.vary('Accept-Encoding');
  if (req.method === 'HEAD') return next();
  const accept = String(req.headers['accept-encoding'] || '').toLowerCase();
  const coding = accept.split(',').map(s => s.trim().split(';').map(t => t.trim()));
  const gzip = coding.find(parts => parts[0] === 'gzip') || coding.find(parts => parts[0] === '*');
  if (!gzip) return next();
  const qPart = gzip.slice(1).find(p => p.startsWith('q='));
  const q = qPart ? Number(qPart.slice(2)) : 1;
  if (!Number.isFinite(q) || q <= 0 || q > 1) return next();
  const MAX_BUFFER = 16 * 1024 * 1024; // لا تضغط الردود الضخمة (توفير ذاكرة/معالج)
  const _write = res.write.bind(res);
  const _end = res.end.bind(res);
  let chunks = [];
  let decided = false, compress = false, bailed = false, size = 0;
  function decide() {
    if (decided) return; decided = true;
    const ct = String(res.getHeader('Content-Type') || '');
    const enc = res.getHeader('Content-Encoding');
    compress = !enc && res.statusCode === 200 && !res.getHeader('Content-Range') &&
      /(json|javascript|text\/css|text\/html|svg|xml|text\/plain|text\/csv)/i.test(ct) &&
      !/event-stream/i.test(ct);
  }
  res.write = function (chunk, enc2, cb) {
    decide();
    if (!compress || bailed) return _write(chunk, enc2, cb);
    if (chunk) {
      const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, typeof enc2 === 'string' ? enc2 : 'utf8');
      size += b.length; chunks.push(b);
      if (size > MAX_BUFFER) { // تجاوزنا الحد: أرسل دون ضغط
        bailed = true; const pend = Buffer.concat(chunks); chunks = [];
        return _write(pend, cb);
      }
    }
    if (typeof enc2 === 'function') enc2(); else if (cb) cb();
    return true;
  };
  res.end = function (chunk, enc2, cb) {
    decide();
    if (!compress || bailed) {
      if (bailed && chunks.length) { const pend = Buffer.concat(chunks); chunks = []; _write(pend); }
      return _end(chunk, enc2, cb);
    }
    if (chunk) {
      const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, typeof enc2 === 'string' ? enc2 : 'utf8');
      chunks.push(b);
    }
    const buf = Buffer.concat(chunks);
    if (buf.length < 1024) { return _end(buf, typeof enc2 === 'function' ? enc2 : cb); } // أصغر من أن يستحقّ الضغط
    if (buf.length > MAX_BUFFER) { return _end(buf, typeof enc2 === 'function' ? enc2 : cb); } // أضخم من أن يستحقّ الضغط → خام
    zlib.gzip(buf, { level: 6 }, (err, gz) => {
      if (err) { return _end(buf, typeof enc2 === 'function' ? enc2 : cb); }
      res.setHeader('Content-Encoding', 'gzip');
      res.vary('Accept-Encoding');
      res.removeHeader('Content-Length');
      res.setHeader('Content-Length', gz.length);
      _end(gz, typeof enc2 === 'function' ? enc2 : cb);
    });
    return res;
  };
  next();
}
// Installed before compression: records bytes actually handed to Node after gzip.
const bandwidthTools = createBandwidthTools();
app.use(bandwidthTools.middleware);
app.use(gzipMiddleware);


// ---- Rate limiting (anti API-abuse) ----
// Global limiter for the whole API.
const apiLimiter = rateLimit({
  windowMs: 60 * 1000,   // 1 minute
  // A live trading page polls ticker + order book (~1/s each) + candles
  // (~0.5/s), i.e. ~150 req/min for ONE active user. 120 was too low and
  // would rate-limit a legit trader, so we allow 600/min (10/s) per IP.
  // This still blocks abuse while the server itself only hits Binance once
  // per cache window no matter how many users are online.
  max: Number(process.env.RATE_MAX || 600),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'too_many_requests', message: 'Rate limit exceeded. Try again soon.' },
});
// Stricter limiter for write/sensitive endpoints.
const strictLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'too_many_requests', message: 'Rate limit exceeded.' },
});
app.use('/api/', apiLimiter);
app.use(adminLive.observe);
app.get('/api/admin/live', requireAdmin, adminLive.stream);

// ============================================================
//  إيقاف المنصة (زر في لوحة الأدمن)
//  يوقف: الإيداع/السحب/التحويل/التحويل الداخلي/التحويل للعقود/
//  التداول/العقود/النسخ/الأسهم/عملة APX/التوقّعات.
//  بلا أي مساس بالبيانات: كل شي يبقى محفوظاً كما هو، وبمجرد رفع
//  الإيقاف يرجع كل شي طبيعي. السبب اختياري: لو الأدمن كتبه يظهر
//  للمستخدمين، ولو تركه فاضي يتوقف كل شي بصمت بلا أي رسالة.
// ============================================================
const PLATFORM_FILE = join(DATA_DIR, 'apex-platform.json');
let platformState = (() => {
  try { const j = JSON.parse(readFileSync(PLATFORM_FILE, 'utf8')); return { frozen: !!j.frozen, reason: String(j.reason || '').slice(0, 500), since: Number(j.since) || 0, updatedAt: Number(j.updatedAt) || 0 }; }
  catch (_) { return { frozen: false, reason: '', since: 0, updatedAt: 0 }; }
})();
function _platformPublic() { return { frozen: !!platformState.frozen, reason: platformState.frozen ? (platformState.reason || '') : '', since: platformState.frozen ? platformState.since : 0 }; }
function _savePlatformState() {
  try { mkdirSync(DATA_DIR, { recursive: true }); writeFileSync(PLATFORM_FILE, JSON.stringify(platformState)); } catch (_) {}
  try { snapshotDataToDb(false, ['apex-platform.json']).catch(() => {}); } catch (_) {}
}
const FROZEN_BLOCK_PATHS = [
  /^\/api\/orders(\/|$)/,
  /^\/api\/wallet\/[^/]+\/buy$/,
  /^\/api\/wallet\/withdraw(\/|$)/,
  /^\/api\/wallet\/transfer(\/|$)/,
  /^\/api\/wallet\/transfer-internal$/,
  /^\/api\/wallet\/convert$/,
  /^\/api\/convert(\/|$)/,
  /^\/api\/wallet\/futures\/apply$/,
  /^\/api\/wallet\/apply$/,
  /^\/api\/wallet\/fee$/,
  /^\/api\/futures\/state$/,
  /^\/api\/apx\/trade$/,
  /^\/api\/apx\/notify$/,
  /^\/api\/predict\/order$/,
  /^\/api\/predict\/sell$/,
  /^\/api\/predict-pool\/bet$/,
  /^\/api\/copy\/(apply|fund|start|trade|room\/open|room\/close|settle|stop)$/,
  /^\/api\/stocks\/trade\/(order|cancel)$/,
];
app.use((req, res, next) => {
  if (!platformState.frozen) return next();
  const m = String(req.method || '').toUpperCase();
  if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') return next();
  const p = String(req.path || '');
  if (p.startsWith('/api/admin/')) return next();
  if (!FROZEN_BLOCK_PATHS.some(re => re.test(p))) return next();
  res.setHeader('Cache-Control', 'no-store');
  const out = { error: 'platform_frozen' };
  if (platformState.reason) out.message = platformState.reason;
  return res.status(423).json(out);
});
app.get('/api/platform-status', (req, res) => { res.setHeader('Cache-Control', 'no-store'); res.json(_platformPublic()); });

/* ===== أدمن: إيقاف/تشغيل المنصة + حسابات قاعدة البيانات ===== */
function _dbAccountsView() {
  return {
    active: dbActiveIdx,
    accounts: DB_ACCOUNTS.map((a, i) => ({ idx: i, name: a.name, host: String(a.host || '').replace(/^(.{3}).*(.{4})$/, '$1***$2'), database: a.database, active: i === dbActiveIdx })),
    lastError: dbRuntime.lastError, switchedAt: dbRuntime.switchedAt, switches: dbRuntime.switches,
  };
}
app.get('/api/admin/platform-freeze', requireAdmin, (req, res) => { res.setHeader('Cache-Control', 'no-store'); res.json({ ...platformState, db: _dbAccountsView() }); });
app.post('/api/admin/platform-freeze', requireAdmin, (req, res) => {
  const b = req.body || {};
  const want = b.frozen === true || b.frozen === 'true' || b.frozen === 1 || b.frozen === '1';
  const reason = String(b.reason == null ? '' : b.reason).trim().slice(0, 500);
  if (want) { if (!platformState.frozen) platformState.since = Date.now(); platformState.frozen = true; platformState.reason = reason; }
  else { platformState.frozen = false; platformState.reason = ''; platformState.since = 0; }
  platformState.updatedAt = Date.now();
  _savePlatformState();
  try { logOps(req, { category: 'admin', kind: want ? 'platform_freeze' : 'platform_unfreeze', status: want ? 'warning' : 'ok', detail: want ? ('إيقاف المنصة' + (reason ? ' — السبب: ' + reason : ' (صامت بلا رسالة)')) : 'تشغيل المنصة' }); } catch (_) {}
  res.json({ ok: true, ...platformState, db: _dbAccountsView() });
});
app.post('/api/admin/db/switch', requireAdmin, async (req, res) => {
  const idx = Number((req.body || {}).idx);
  if (!Number.isInteger(idx) || idx < 0 || idx >= DB_ACCOUNTS.length) return res.status(400).json({ error: 'bad_account' });
  try { const c = await mysql.createConnection(_persistDbConfig(idx)); await c.query('SELECT 1'); await c.end(); }
  catch (e) { return res.status(503).json({ error: 'account_unreachable', message: String(e.message || '').slice(0, 120) }); }
  dbActiveIdx = idx; _dbSaveActive(); dbRuntime.switchedAt = Date.now();
  try { logOps(req, { category: 'admin', kind: 'db_switch', detail: 'تبديل حساب قاعدة البيانات إلى ' + DB_ACCOUNTS[idx].name }); } catch (_) {}
  res.json({ ok: true, db: _dbAccountsView() });
});
const _dbCopy = { running: false, from: null, to: null, table: '', done: 0, total: 0, rows: 0, startedAt: 0, finishedAt: 0, error: '', ok: false };
async function _dbCopyRun(from, to) {
  let src = null, dst = null;
  try {
    src = await mysql.createConnection(_persistDbConfig(from));
    dst = await mysql.createConnection(_persistDbConfig(to));
    await dst.query('SET FOREIGN_KEY_CHECKS=0');
    const [tabs] = await src.query("SELECT TABLE_NAME AS t FROM information_schema.tables WHERE table_schema = DATABASE() AND TABLE_TYPE = 'BASE TABLE'");
    _dbCopy.total = tabs.length;
    for (const row of tabs) {
      const t = String(row.t || row.TABLE_NAME || '').replace(/`/g, '');
      if (!t) continue;
      _dbCopy.table = t;
      const [[cr]] = await src.query('SHOW CREATE TABLE `' + t + '`');
      const ddl = String(cr['Create Table'] || '');
      const [colsRows] = await src.query('SHOW COLUMNS FROM `' + t + '`');
      const cols = colsRows.filter(c => !/GENERATED/i.test(String(c.Extra || ''))).map(c => String(c.Field));
      const colSql = cols.map(c => '`' + c.replace(/`/g, '') + '`').join(',');
      const [rows] = await src.query({ sql: 'SELECT ' + colSql + ' FROM `' + t + '`', rowsAsArray: true });
      await dst.query(ddl.replace(/^CREATE TABLE/i, 'CREATE TABLE IF NOT EXISTS'));
      await dst.query('DELETE FROM `' + t + '`');
      for (let i = 0; i < rows.length; i += 200) {
        await dst.query('INSERT INTO `' + t + '` (' + colSql + ') VALUES ?', [rows.slice(i, i + 200)]);
      }
      _dbCopy.rows += rows.length; _dbCopy.done++;
    }
    await dst.query('SET FOREIGN_KEY_CHECKS=1');
    _dbCopy.ok = true;
  } catch (e) {
    _dbCopy.error = String((e && e.message) || e).slice(0, 200);
    try { if (dst) await dst.query('SET FOREIGN_KEY_CHECKS=1'); } catch (_) {}
  } finally {
    try { if (src) await src.end(); } catch (_) {}
    try { if (dst) await dst.end(); } catch (_) {}
    _dbCopy.running = false; _dbCopy.finishedAt = Date.now();
  }
}
app.post('/api/admin/db/copy', requireAdmin, (req, res) => {
  const b = req.body || {};
  const from = Number(b.from), to = Number(b.to);
  if (!Number.isInteger(from) || !Number.isInteger(to) || from === to || from < 0 || to < 0 || from >= DB_ACCOUNTS.length || to >= DB_ACCOUNTS.length) return res.status(400).json({ error: 'bad_accounts' });
  if (_dbCopy.running) return res.status(409).json({ error: 'copy_running', copy: { ..._dbCopy } });
  Object.assign(_dbCopy, { running: true, from, to, table: '', done: 0, total: 0, rows: 0, startedAt: Date.now(), finishedAt: 0, error: '', ok: false });
  _dbCopyRun(from, to);
  res.json({ ok: true, started: true, copy: { ..._dbCopy } });
});
app.get('/api/admin/db/copy/status', requireAdmin, (req, res) => { res.setHeader('Cache-Control', 'no-store'); res.json({ ..._dbCopy }); });
app.get('/api/admin/db/export', requireAdmin, async (req, res) => {
  let conn = null;
  try {
    const cfg = _persistDbConfig();
    conn = await mysql.createConnection(cfg);
    const [tabs] = await conn.query("SELECT TABLE_NAME AS t FROM information_schema.tables WHERE table_schema = DATABASE() AND TABLE_TYPE = 'BASE TABLE'");
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="apex-db-' + Date.now() + '.json"');
    res.setHeader('Cache-Control', 'no-store');
    res.write('{"version":1,"exportedAt":' + Date.now() + ',"database":' + JSON.stringify(cfg.database || '') + ',"tables":{');
    let first = true;
    for (const row of tabs) {
      const t = String(row.t || row.TABLE_NAME || '').replace(/`/g, '');
      if (!t) continue;
      const [[cr]] = await conn.query('SHOW CREATE TABLE `' + t + '`');
      const [colsRows] = await conn.query('SHOW COLUMNS FROM `' + t + '`');
      const cols = colsRows.map(c => String(c.Field));
      const [rows] = await conn.query({ sql: 'SELECT * FROM `' + t + '`', rowsAsArray: true });
      res.write((first ? '' : ',') + JSON.stringify(t) + ':{"create":' + JSON.stringify(String(cr['Create Table'] || '')) + ',"columns":' + JSON.stringify(cols) + ',"rows":[');
      for (let i = 0; i < rows.length; i++) res.write((i ? ',' : '') + JSON.stringify(rows[i]));
      res.write(']}');
      first = false;
    }
    res.end('}}');
  } catch (e) {
    try { if (!res.headersSent) res.status(503).json({ error: 'export_failed', message: String(e.message || '').slice(0, 150) }); else res.end(); } catch (_) {}
  } finally { try { if (conn) await conn.end(); } catch (_) {} }
});
const authSecurity=createAuthSecurity({pool});
app.get('/api/auth/security-config',strictLimiter,(req,res)=>{res.setHeader('Cache-Control','no-store');res.json(authSecurity.config());});
/* التحقق الأمني (Turnstile): يُفرض فقط عند إعداده على السيرفر.
   بلا مفاتيح لا يستطيع المتصفح إنتاج رمز، فمنع الطلب يعني قفل المنصّة بالكامل.
   عند إضافة المفاتيح يعود الفرض تلقائيًا. */
let _captchaBypassLogged = false;
function captchaGuard(action) {
  return function (req, res, next) {
    let cfg = null;
    try { cfg = authSecurity.config(); } catch (e) { cfg = null; }
    if (!cfg || cfg.captchaConfigured !== true) {
      if (!_captchaBypassLogged) {
        _captchaBypassLogged = true;
        try { console.warn('[security] التحقق الأمني غير مُعدّ (لا مفاتيح Captcha) → الطلبات تمر بدون تحقّق أمني. أضف المفاتيح لتفعيله.'); } catch (e) {}
      }
      return next();
    }
    return authSecurity.middleware(action)(req, res, next);
  };
}

// Health probes and unrelated assets never wake external data fetching.
app.use((req, res, next) => {
  if (!['GET', 'POST'].includes(req.method)) return next();
  const p = String(req.path || '').replace(/\/+$/, '').toLowerCase();
  if (req.method === 'GET' && /^\/api\/(?:prices(?:\/|$)|markets$|alerts$|ticker$|depth$|klines$|exchangeinfo$|coininfo$|futures-market\/|futures-symbols$)/.test(p))
    noteFeedVisitor();
  // Wallet presence/auth/admin/health probes no longer keep all feeds awake.
  // Financial quote callbacks and the open-order worker remain independent.
  next();
});

// Only public market representations; never balances, account history or mutations.
app.use(cachePublicResponses());
app.get('/api/admin/bandwidth', requireAdmin, (req,res)=>{
  res.setHeader('Cache-Control','no-store');
  res.json({ok:true,...bandwidthTools.snapshot(),market:markets.stats(),prices:prices.stats(),sqlTransfers:sqlTransferMeter.snapshot(),futuresWorker:futuresService?.stats?.()||null,persistence:{...dirtyPersistence.stats,pendingKeys:dirtyPersistence.keys.size},externalMarket:getExternalCacheStats()});
});
// ---- Public price endpoints (served from OUR cache) ----
app.get('/api/prices', (req, res) => {
  res.json({ source: 'apex-server-cache', updatedAt: _lastPriceTs(), data: prices.getAll() });
});

app.get('/api/prices/:symbol', (req, res) => {
  const symbol = String(req.params.symbol || '').toUpperCase();
  const entry = prices.get(symbol);
  if (!entry) return res.status(404).json({ error: 'not_found', symbol });
  res.json(entry);
});

// Full market list (all pairs), served from OUR cache. Same shape as Binance's
// /api/v3/ticker/24hr so the frontend needs only a URL change.
// قائمة السوق: بايتات أقل بكثير.
// - افتراضياً نرسل أكثر 500 زوجاً نشاطاً فقط (كانت ~2900 زوجاً في كل طلب).
// - البحث (?q=BTC) يغطّي كل الأزواج من الكاش في الذاكرة بلا أي سحب جديد.
// - الحقول مختصرة (s/c/P/q) والواجهات تفهمها أصلاً → ~50% أقل حجماً.
// إعدادات التحديث للواجهة (عامة، بلا أسرار) — تُضبط من متغيرات البيئة
app.get('/api/client-config', (req, res) => {
  res.setHeader('Cache-Control', 'public, max-age=300');
  res.json({
    ok: true,
    priceMs: UI_PRICE_MS,
    listMs: UI_LIST_MS,
    watchLimit: WATCH_LIMIT,
    listLimit: MARKET_LIST_LIMIT,
  });
});

app.get('/api/markets', async (req, res) => {
  // ?symbols=BTCUSDT,ETHUSDT → أسعار العملات الظاهرة على الشاشة فقط (رد صغير جداً)
  try { await markets.ensureReady(); } catch (_) { return res.status(503).json({error:'market_unavailable'}); }
  const symsRaw = String(req.query.symbols || '').trim();
  if (symsRaw) {
    const list = [...new Set(symsRaw.split(',').map((x) => x.trim().toUpperCase()))].filter((x) => /^[A-Z0-9]{4,20}$/.test(x)).slice(0, Math.min(WATCH_LIMIT, 150));
    markets.touch(list);
    try { await markets.refreshSymbols(list); } catch (_) { return res.status(503).json({error:'price_unavailable'}); }
    res.setHeader('Cache-Control', 'private, no-cache');
    return res.json(markets.getMany(list).map(t=>({...t,updatedAt:markets.freshAt.get(t.s)||0,metadataUpdatedAt:markets.metadataAt.get(t.s)||0})));
  }
  const q = String(req.query.q || '').trim().toUpperCase();
  let list = markets.getAll();
  if (q) list = list.filter((t) => t.s.indexOf(q) >= 0).slice(0,200);
  else {
    const lim = Math.min(3000, Math.max(1, Number(req.query.limit) || MARKET_LIST_LIMIT));
    if (list.length > lim) list = list.slice(0, lim);
  }
  res.setHeader('Cache-Control', 'private, max-age=10');
  res.json(list);
});

// ---- Trading-page proxies (order book / candles / ticker / symbol info) ----
// All served from OUR server via a TTL + request-coalescing cache, so the
// trading page never talks to Binance directly.
const bproxy = new BinanceProxy();
const originalPublicProxyGet = bproxy.get.bind(bproxy);
bproxy.get = (path, params={}, ttl=0) => {
  let minimum=0;
  if(path==='/api/v3/klines')minimum=Number(params.limit)<=2?5000:(params.endTime!=null?86400000:300000);
  else if(path==='/api/v3/depth')minimum=5000;
  else if(path==='/api/v3/ticker/24hr'||path==='/api/v3/ticker/price')minimum=10000;
  else if(path==='/api/v3/exchangeInfo')minimum=6*3600000;
  return originalPublicProxyGet(path,params,Math.max(Number(ttl)||0,minimum));
};
// ═══ ضمان «المتاح للتحويل إلى العقود» في كل ردود حساب العقود ═══
// الرصيد الفوري المتاح للتحويل = رصيد USDT في المحفظة − المحجوز بأوامر التداول المفتوحة.
// نحقنه في رد /api/futures-v2/state و /operation حتى لا تعتمد الواجهة على حقل قد يغيب
// أو يكون قديماً، فلا ترفض تحويلاً صحيحاً برسالة «الرصيد المتاح لا يكفي».
app.use('/api/futures-v2', (req, res, next) => {
  const origJson = res.json.bind(res);
  res.json = function (body) {
    try {
      if (body && typeof body === 'object' && !Array.isArray(body) && req.user) {
        const uid = req.user.id != null ? req.user.id : req.user.uid;
        if (uid != null) {
          const av = Math.max(0, Number(availableBalance(uid, 'USDT')) || 0);
          if (Number.isFinite(av)) {
            body.spotAvailable = av;
            if (body.spot == null) body.spot = av;
          }
        }
      }
    } catch (e) {}
    return origJson(body);
  };
  next();
});
futuresService = installFutures({app,pool,authenticate:requireUser,store,apx,marketProxy:bproxy,readOnly:PERSIST_RO,
 referenceMarket:process.env.FUTURES_REFERENCE_MARKET||'platform',
 platformQuote:async sym=>{
  if(!/^[A-Z0-9]{2,16}USDT$/.test(sym))throw Error('unsupported_symbol');
  noteFeedVisitor();
  const read=()=>{const m=markets.get(sym),mt=Number(markets.freshAt.get(sym)||0);if(m&&mt&&Date.now()-mt<=1500){const v=Number(m.c??m.lastPrice??m.price);if(v>0&&Number.isFinite(v))return {price:v.toFixed(8),at:mt,source:'platform_reference',ticker:{priceChangePercent:m.P??m.priceChangePercent,highPrice:m.h??m.highPrice,lowPrice:m.l??m.lowPrice,quoteVolume:m.q??m.quoteVolume}};}
   const p=prices.get(sym),pt=Number(p?.updatedAt||0);if(p&&pt&&Date.now()-pt<=1500){const v=Number(p.price);if(v>0&&Number.isFinite(v))return {price:v.toFixed(8),at:pt,source:'platform_reference'};}return null;};
  let q=read();if(q)return q;
  if(markets.get(sym)){markets.touch([sym]);await markets.refreshSymbols([sym], {maxAgeMs:1000,metadata:false});}
  else if(SYMBOLS.includes(sym))await prices.refresh({maxAgeMs:1000,metadata:false});
  else throw Error('unsupported_symbol');
  q=read();if(!q)throw Error('market_unavailable');return q;
 },
 initialBalances:id=>futuresWallets[id]||{},
 waitLegacy:async()=>{await _walletBootReady;while(_walletLedgerWrites.size)await Promise.allSettled([..._walletLedgerWrites]);},
 spotAvailable:id=>availableBalance(id,'USDT'),
 onCache:(id,snapshot)=>{futuresWallets[id]={USDT:snapshot.walletBalance};},
 onSnapshotPersisted:content=>{_lastSnapshotHash['apex-data.json']=_persistHash(content);_snapshotBaseline.set('apex-data.json',content);},
 onInvalidate:()=>{try{walletSummaryCache.clear();}catch(_){}adminLive.publish(['orders','money']);},
});
// Every platform spot mutator fails closed while an atomic spot/futures commit is active.
for(const method of ['applyDeltas','debitBalance','setBalances','addDeposit']){
 const original=store[method]?.bind(store);if(original)store[method]=function(...args){if(futuresService.locked&&!futuresService.mirroring)return null;return original(...args);};
}
// Failed database reconciliation must not be silently bypassed by other wallet writes.
app.use('/api',(req,res,next)=>{if(!['GET','HEAD','OPTIONS'].includes(req.method)&&futuresService.locked&&req.path!=='/assistant/chat'&&!req.path.startsWith('/futures-v2/'))return res.status(409).json({error:'wallet_operation_in_progress'});next();});

// Read-only assistant; existing authentication and financial safeguards stay unchanged.
app.use('/api/assistant', createTradingAiRouter({proxy:bproxy,authenticate:requireUser,getApxBars:(interval,limit)=>apxMonthBarsSync(interval,limit)}));

// ---- التمويل التقليدي (أسهم/مؤشرات/سلع/عملات) — محفظة موحّدة ----
// النقد = رصيد USDT نفسه، والحيازات = أرصدة بنفس الرموز داخل المحفظة.
installTradFi({
  app, store, markets, requireUser,
  onChange: () => { try { walletSummaryCache.clear(); } catch (_) {} try { adminLive.publish(['orders','money']); } catch (_) {} },
});

// ---- كتالوج الأسهم (أمريكان + هونغ كونغ) وشارت الشموع — قراءة فقط ----
// كاش كتالوج ١٢ ساعة على القرص + كاش أسعار ١٢ ثانية + شموع ٥٠٠ شمعة لكل طلب.
// لا يكتب أي رصيد ولا يلمس المحفظة: مسارات GET فقط تحت /api/stocks.
installStocksMarket({
  app, requireUser,
  dataDir: process.env.STOCKS_DATA_DIR || join(DATA_DIR, 'stocks'),
  log: console,
});

// ---- HK stock logos: cached public proxy (Parqet) ----
const _hkLogoCache=new Map();
app.get('/api/stock-logo/:sym', async (req,res)=>{
  try{
    const raw=String(req.params.sym||'').toUpperCase().slice(0,16);
    let sym='';
    const m=/^(\d{3,5})(?:\.HK)?$/.exec(raw);
    if(m){sym=m[1].padStart(4,'0')+'.HK';}
    else if(/^[A-Z][A-Z0-9.\-]{0,9}$/.test(raw)){sym=raw.replace(/-/g,'.');} // أسهم أمريكا: NVDA / GOOG / BRK.B
    if(!sym)return res.status(400).json({ok:false,error:'bad_symbol'});
    const hit=_hkLogoCache.get(sym);
    if(hit&&Date.now()-hit.at<24*3600*1000&&hit.buf){res.setHeader('Content-Type',hit.type);res.setHeader('Cache-Control','public,max-age=86400');return res.send(hit.buf);}
    const ctl=new AbortController(),tm=setTimeout(()=>ctl.abort(),9000);
    let r;
    try{r=await fetch('https://assets.parqet.com/logos/symbol/'+encodeURIComponent(sym),{signal:ctl.signal,headers:{'User-Agent':'Mozilla/5.0 (Linux; Android 12) AppleWebKit/537.36','Accept':'image/*'}});}finally{clearTimeout(tm);}
    if(!r.ok)return res.status(404).json({ok:false,error:'logo_not_found'});
    const type=String(r.headers.get('content-type')||'image/png').split(';')[0].trim();
    if(!/^image\//.test(type))return res.status(502).json({ok:false,error:'bad_logo'});
    const buf=Buffer.from(await r.arrayBuffer());
    if(!buf.length||buf.length>400000)return res.status(502).json({ok:false,error:'logo_too_large'});
    if(_hkLogoCache.size>400)_hkLogoCache.clear();
    _hkLogoCache.set(sym,{at:Date.now(),type,buf});
    res.setHeader('Content-Type',type);res.setHeader('Cache-Control','public,max-age=86400');res.send(buf);
  }catch(e){res.status(502).json({ok:false,error:'logo_unavailable'});}
});

// ---- توقّعات المباريات (توقّع): قراءة فقط من مصدر مجاني + محفظة المنصّة لكل رصيد ----
// كاش يومي/جداول على القرص: طلب واحد لكل يوم، ولا كتابة إلا عند تنفيذ أمر أو تسوية.
// قيمة مراكز التوقّع المفتوحة (تُضبط من جسر محفظة التوقّعات أدناه) — تُستخدم في «إجمالي الأصول الشامل»
let predictOpenPositionsUsdFn = null;
/* ===== PREDICT_WALLET_BRIDGE_START =====
   صفحة «توقّع» ↔ محفظة المنصّة (رصيد USDT نفسه لا رصيد منفصل):
   • الشراء يخصم من رصيد USDT فوراً ويسجّل حركة في سجل المحفظة.
   • البيع المبكر يرجّع المبلغ لرصيد المحفظة.
   • تسوية آلية للمراكز المنتهية: 1$ لكل سهم صحيح يُضاف لرصيد USDT.
   • /me و /report مبنيتان من نفس العمليات المسجّلة.
   تُسجَّل هذه المسارات قبل installPredict حتى تُستخدم بدل النسخة القديمة. */
{
  const PDW_DIR = join(DATA_DIR, 'predict');
  const PDW_FILE = join(PDW_DIR, 'wallet-positions.json');
  const PDW_BASE = 'http://127.0.0.1:' + PORT;
  let pdwState = null, pdwSaveTimer = null, pdwSettleBusy = false, pdwSettleAt = 0;
  const pdwMatchCache = new Map();

  function pdwLoad() {
    if (pdwState) return pdwState;
    try {
      const d = JSON.parse(readFileSync(PDW_FILE, 'utf8')) || {};
      pdwState = { positions: Array.isArray(d.positions) ? d.positions : [], trades: Array.isArray(d.trades) ? d.trades : [] };
    } catch (e) { pdwState = { positions: [], trades: [] }; }
    return pdwState;
  }
  /* قيمة مراكز التوقّع المفتوحة (بالتكلفة المتبقية) — تدخل في إجمالي أصول الحساب */
  predictOpenPositionsUsdFn = function (uid) {
    try {
      const st = pdwLoad(); let v = 0;
      for (const p of st.positions) {
        if (String(p.userId) !== String(uid)) continue;
        if (String(p.status) !== 'open') continue;
        const cost = Number(p.amount) || 0, soldP = Number(p.soldProceeds) || 0;
        v += Math.max(0, cost - soldP);
      }
      return Math.round(v * 100) / 100;
    } catch (e) { return 0; }
  };
  function pdwSave() {
    if (pdwSaveTimer) return;
    pdwSaveTimer = setTimeout(function () {
      pdwSaveTimer = null;
      try { mkdirSync(PDW_DIR, { recursive: true }); writeFileSync(PDW_FILE, JSON.stringify(pdwState)); }
      catch (e) { console.error('[predict-wallet] save failed:', e && e.message); }
    }, 250);
    if (pdwSaveTimer && typeof pdwSaveTimer.unref === 'function') pdwSaveTimer.unref();
  }
  function pdwId(prefix) { return prefix + '_' + randomBytes(6).toString('hex'); }
  function pdwBal(uid) { const u = store.findUserById(String(uid)); return Math.max(0, Number((u && u.balances && u.balances.USDT) || 0)); }
  function pdwAvail(uid) { let lock = 0; try { lock = Number((lockedBalances(uid) || {}).USDT) || 0; } catch (e) { lock = 0; } return pdwBal(uid) - lock; }
  function pdwApply(uid, delta, tx) {
    const u = store.findUserById(String(uid));
    if (!u) return null;
    const r = store.applyDeltas(String(uid), { USDT: Math.round(Number(delta) * 1000000) / 1000000 });
    if (!r) return null;
    if (tx) {
      const u2 = store.findUserById(String(uid));
      if (u2) {
        u2.transactions = Array.isArray(u2.transactions) ? u2.transactions : [];
        u2.transactions.push(tx);
        try { if (typeof store._save === 'function') store._save(); } catch (e) {}
      }
    }
    return r;
  }

  /* سعر السوق: نفس معادلة الواجهة (سعر الطلب/العرض حول الاحتمال) حتى يطابق المعروض للعميل */
  function pdwAsk(p) {
    const v = Math.max(0.01, Math.min(0.985, Number(p) || 0.01));
    return Math.max(2, Math.min(98, Math.round((v * 1.025 + 0.004) * 100))) / 100;
  }
  function pdwBid(p) { const a = pdwAsk(1 - p); return Math.max(0.01, Math.round((1 - a) * 100) / 100); }
  function pdwPickInfo(m, pick) {
    const pr = (m && m.probs) || {};
    if (pick === 'home' || pick === 'draw' || pick === 'away') {
      const nm = pick === 'home' ? ('فوز ' + ((m.home && m.home.name) || 'الأول')) : pick === 'away' ? ('فوز ' + ((m.away && m.away.name) || 'الثاني')) : 'تعادل';
      return { p: Number(pr[pick]) || 0, label: nm };
    }
    if (pick.indexOf('over:') === 0 || pick.indexOf('under:') === 0) {
      const line = pick.slice(pick.indexOf(':') + 1);
      const t = (m.totals || []).filter(function (x) { return String(x.line) === String(line); })[0];
      if (!t) return null;
      return { p: pick.indexOf('over:') === 0 ? Number(t.p) : 1 - Number(t.p), label: (pick.indexOf('over:') === 0 ? 'أكثر من ' : 'أقل من ') + line + ' هدف' };
    }
    if (pick.indexOf('score:') === 0) {
      const s = pick.slice(6);
      const sc = (m.scores || []).filter(function (x) { return String(x.s) === s; })[0];
      return sc ? { p: Number(sc.p), label: 'النتيجة ' + s } : null;
    }
    return null;
  }
  function pdwOutcome(m, pick) {
    if (!m || m.status !== 'ft' || !Array.isArray(m.score)) return null;
    const a = Number(m.score[0]), b = Number(m.score[1]);
    if (!isFinite(a) || !isFinite(b)) return null;
    if (pick === 'home') return a > b;
    if (pick === 'draw') return a === b;
    if (pick === 'away') return b > a;
    if (pick.indexOf('over:') === 0) return a + b > Number(pick.slice(5));
    if (pick.indexOf('under:') === 0) return a + b < Number(pick.slice(6));
    if (pick.indexOf('score:') === 0) { const s = pick.slice(6).split('-'); return a === Number(s[0]) && b === Number(s[1]); }
    return null;
  }

  /* مصادقة مسارات التوقّعات: صفحة التوقّعات (predict.js) ترسل كوكي الجلسة فقط
     (بلا هيدر Authorization) فنقبل التوكن من الهيدر أو من الكوكي. */
  async function pdwAuth(req, res, next) {
    try {
      const tok = verifyUserToken(bearer(req) || tokenFromRequest(req));
      if (!tok || !sidAccepted(tok.id, tok.sid)) return res.status(401).json({ ok: false, error: 'unauthorized' });
      const dbu = await dbGetUserById(tok.id);
      if (!dbu) return res.status(401).json({ ok: false, error: 'unauthorized' });
      if (dbu.status === 'banned') return res.status(403).json({ ok: false, error: 'banned' });
      req.user = { id: String(dbu.id), uid: dbu.id, email: dbu.email, name: dbu.name || dbu.username || dbu.email, status: dbu.status || 'pending' };
      return next();
    } catch (e) { return res.status(401).json({ ok: false, error: 'unauthorized' }); }
  }

  async function pdwMatch(id, fresh) {
    const key = String(id || '');
    if (!/^[A-Za-z0-9:_-]{2,48}$/.test(key)) return null;
    const c = pdwMatchCache.get(key);
    if (!fresh && c && Date.now() - c.at < 8000) return c.v;
    let v = null;
    try {
      const ctl = new AbortController(); const tm = setTimeout(function () { ctl.abort(); }, 6000);
      const r = await fetch(PDW_BASE + '/api/predict/match/' + encodeURIComponent(key), { signal: ctl.signal, headers: { Accept: 'application/json' } });
      clearTimeout(tm);
      if (r && r.ok) { const b = await r.json(); if (b && b.ok && b.match) v = b.match; }
    } catch (e) { v = null; }
    pdwMatchCache.set(key, { at: Date.now(), v: v });
    return v;
  }

  /* تسوية المراكز المنتهية (uid محدد أو كل المستخدمين) */
  async function pdwSettle(uid) {
    if (pdwSettleBusy) return;
    if (typeof PERSIST_RO !== 'undefined' && PERSIST_RO) return;
    pdwSettleBusy = true;
    try {
      const st = pdwLoad();
      const open = st.positions.filter(function (p) { return p.status === 'open' && (!uid || String(p.userId) === String(uid)); }).slice(0, 15);
      let touched = false;
      for (const pos of open) {
        const m = await pdwMatch(pos.matchId, true);
        const at = Date.now();
        if (!m) {
          if (Number(pos.kickoff || pos.openedAt) && at - Number(pos.kickoff || pos.openedAt) > 36e5 * 48) {
            /* المباراة اختفت من المصدر بعد يومين → إرجاع المبلغ كاملاً بلا خسارة */
            const back = Number(pos.amount) || 0;
            pos.status = 'sold'; pos.settledBy = 'refund'; pos.closedAt = at; pos.payout = back;
            pos.soldShares = (Number(pos.soldShares) || 0) + (Number(pos.shares) || 0);
            pos.soldProceeds = (Number(pos.soldProceeds) || 0) + back; pos.shares = 0;
            const rf = pdwId('pdw');
            st.trades.push({ id: rf, userId: pos.userId, kind: 'sell', positionId: pos.id, matchId: pos.matchId, title: pos.title, pickLabel: pos.pickLabel, side: pos.side, price: Number(pos.price) || 0, shares: Number(pos.soldShares) || 0, amount: back, at: at });
            pdwApply(pos.userId, back, { id: rf, type: 'predict_refund', amount: back, currency: 'USDT', at: at, status: 'completed', note: 'استرجاع توقّع: ' + pos.pickLabel });
            touched = true;
          }
          continue;
        }
        if (m.status !== 'ft') continue;
        const res = pdwOutcome(m, pos.pick);
        if (res === null) continue;
        const win = pos.side === 'no' ? !res : res;
        const payout = win ? Number(pos.shares) : 0;
        pos.status = win ? 'won' : 'lost'; pos.closedAt = at; pos.payout = payout; pos.finalScore = (m.score || []).join('-');
        const rf = pdwId('pdw');
        st.trades.push({ id: rf, userId: pos.userId, kind: 'settle', positionId: pos.id, matchId: pos.matchId, title: pos.title, pickLabel: pos.pickLabel, side: pos.side, price: win ? 1 : 0, shares: Number(pos.shares) || 0, amount: payout, at: at });
        if (payout > 0) pdwApply(pos.userId, payout, { id: rf, type: 'predict_win', amount: payout, currency: 'USDT', at: at, status: 'completed', note: 'ربح توقّع: ' + pos.pickLabel + ' — ' + pos.title });
        touched = true;
      }
      if (touched) pdwSave();
    } catch (e) { console.error('[predict-wallet] settle:', e && e.message); }
    finally { pdwSettleBusy = false; }
  }
  async function pdwSettleThrottled(uid) {
    if (Date.now() - pdwSettleAt < 15000) return;
    pdwSettleAt = Date.now();
    await pdwSettle(uid);
  }

  app.get('/api/predict/me', pdwAuth, async function (req, res) {
    try {
      const uid = String(req.user.id);
      try { await Promise.race([pdwSettleThrottled(uid), new Promise(function (r) { const t = setTimeout(r, 2500); if (t && t.unref) t.unref(); })]); } catch (e) {}
      const st = pdwLoad();
      const positions = st.positions
        .filter(function (p) { return String(p.userId) === uid && p.status === 'open'; })
        .sort(function (a, b) { return b.openedAt - a.openedAt; })
        .map(function (p) { return { id: p.id, matchId: p.matchId, pick: p.pick, pickLabel: p.pickLabel, side: p.side, shares: Number(p.shares) || 0, avg: Number(p.price) || 0, amount: Number(p.amount) || 0, title: p.title || '', at: p.openedAt }; });
      const trades = st.trades
        .filter(function (t) { return String(t.userId) === uid; })
        .sort(function (a, b) { return b.at - a.at; }).slice(0, 40)
        .map(function (t) { return { id: t.id, kind: t.kind === 'buy' ? 'buy' : (t.kind === 'settle' ? 'settle' : 'sell'), title: t.title || '', pickLabel: t.pickLabel || '', side: t.side || 'yes', amount: Number(t.amount) || 0, price: Number(t.price) || 0, shares: Number(t.shares) || 0, at: t.at }; });
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, guest: false, balance: Math.round(pdwBal(uid) * 100) / 100, positions: positions, trades: trades });
    } catch (e) { res.status(500).json({ ok: false, error: 'server_error' }); }
  });

  app.post('/api/predict/order', pdwAuth, async function (req, res) {
    try {
      /* النظام القديم (أسهم توقع تدفع $1 للسهم) كان يخلق أرباحاً من المنصة بلا تمويل من اللاعبين — متوقّف.
         التوقّع صار عبر «مجمّع التوقعات» /api/predict-pool/bet حيث الأرباح من مجاميع اللاعبين فقط. */
      return res.status(410).json({ ok: false, error: 'legacy_predict_disabled', message: 'صار التوقّع عبر المجمّع — اختار النتيجة من البطاقة، والأرباح تُدفع من مجاميع اللاعبين فقط.' });
      const uid = String(req.user.id);
      const b = req.body || {};
      const matchId = String(b.id || '').trim();
      const pick = String(b.pick || '').trim();
      const side = b.side === 'no' ? 'no' : (b.side === 'yes' || b.side == null ? 'yes' : '');
      const amount = Math.round((Number(b.amount) || 0) * 100) / 100;
      if (!matchId || !pick || !side) return res.status(400).json({ ok: false, error: 'bad_request' });
      if (!(amount >= 1) || !isFinite(amount)) return res.status(400).json({ ok: false, error: 'bad_amount' });
      const m = await pdwMatch(matchId);
      if (!m) return res.status(404).json({ ok: false, error: 'not_found' });
      if (m.status === 'ft') return res.status(400).json({ ok: false, error: 'closed' });
      const info = pdwPickInfo(m, pick);
      if (!info || !(info.p > 0)) return res.status(400).json({ ok: false, error: 'bad_pick' });
      const price = side === 'yes' ? pdwAsk(info.p) : pdwAsk(1 - info.p);
      if (!(price > 0)) return res.status(400).json({ ok: false, error: 'no_price' });
      if (pdwAvail(uid) + 1e-9 < amount) return res.status(400).json({ ok: false, error: 'insufficient' });
      const shares = Math.round((amount / price) * 100) / 100;
      const at = Date.now();
      const ref = pdwId('pdw');
      const title = ((m.home && m.home.name) || '') + ' × ' + ((m.away && m.away.name) || '');
      const tx = { id: ref, type: 'predict_buy', amount: -amount, currency: 'USDT', at: at, status: 'completed', note: 'توقّع: ' + info.label + ' — ' + title };
      if (!pdwApply(uid, -amount, tx)) return res.status(400).json({ ok: false, error: 'insufficient' });
      const st = pdwLoad();
      st.positions.push({ id: ref, userId: uid, matchId: matchId, pick: pick, pickLabel: info.label, side: side, price: price, shares: shares, amount: amount, soldShares: 0, soldProceeds: 0, status: 'open', openedAt: at, kickoff: Number(m.kickoff) || 0, title: title, league: m.league || '' });
      st.trades.push({ id: ref, userId: uid, kind: 'buy', positionId: ref, matchId: matchId, title: title, pickLabel: info.label, side: side, price: price, shares: shares, amount: amount, at: at });
      pdwSave();
      res.json({ ok: true, id: ref, shares: shares, price: price, amount: amount, balance: Math.round(pdwBal(uid) * 100) / 100 });
    } catch (e) { console.error('[predict-wallet] order:', e && e.message); res.status(500).json({ ok: false, error: 'server_error' }); }
  });

  app.post('/api/predict/sell', pdwAuth, async function (req, res) {
    try {
      return res.status(410).json({ ok: false, error: 'legacy_predict_disabled', message: 'بيع أسهم التوقع القديمة متوقّف — التوقعات الجديدة عبر المجمّع.' });
      const uid = String(req.user.id);
      const b = req.body || {};
      const st = pdwLoad();
      const pos = st.positions.filter(function (p) { return String(p.id) === String(b.positionId) && String(p.userId) === uid && p.status === 'open'; })[0];
      if (!pos) return res.status(404).json({ ok: false, error: 'no_position' });
      let want = Math.max(0, Number(b.shares) || Number(pos.shares) || 0);
      want = Math.min(Number(pos.shares) || 0, want);
      if (!(want > 0)) return res.status(400).json({ ok: false, error: 'bad_request' });
      const m = await pdwMatch(pos.matchId, true);
      if (!m) return res.status(400).json({ ok: false, error: 'market_unavailable' });
      if (m.status === 'ft') { pdwSettleAt = 0; await pdwSettle(uid); return res.status(400).json({ ok: false, error: 'closed' }); }
      const info = pdwPickInfo(m, pos.pick);
      if (!info) return res.status(400).json({ ok: false, error: 'bad_pick' });
      const bid = pos.side === 'yes' ? pdwBid(info.p) : pdwBid(1 - info.p);
      const proceeds = Math.round(want * bid * 100) / 100;
      const at = Date.now();
      const ref = pdwId('pdw');
      if (proceeds > 0 && !pdwApply(uid, proceeds, { id: ref, type: 'predict_sell', amount: proceeds, currency: 'USDT', at: at, status: 'completed', note: 'بيع توقّع: ' + pos.pickLabel + ' — ' + pos.title })) return res.status(500).json({ ok: false, error: 'credit_failed' });
      pos.shares = Math.round(((Number(pos.shares) || 0) - want) * 100) / 100;
      pos.soldShares = (Number(pos.soldShares) || 0) + want;
      pos.soldProceeds = Math.round(((Number(pos.soldProceeds) || 0) + proceeds) * 100) / 100;
      if (pos.shares <= 0.005) { pos.shares = 0; pos.status = 'sold'; pos.closedAt = at; }
      st.trades.push({ id: ref, userId: uid, kind: 'sell', positionId: pos.id, matchId: pos.matchId, title: pos.title, pickLabel: pos.pickLabel, side: pos.side, price: bid, shares: want, amount: proceeds, at: at });
      pdwSave();
      res.json({ ok: true, amount: proceeds, shares: want, price: bid, balance: Math.round(pdwBal(uid) * 100) / 100 });
    } catch (e) { console.error('[predict-wallet] sell:', e && e.message); res.status(500).json({ ok: false, error: 'server_error' }); }
  });

  app.get('/api/predict/report', pdwAuth, async function (req, res) {
    try {
      const uid = String(req.user.id);
      try { await Promise.race([pdwSettleThrottled(uid), new Promise(function (r) { const t = setTimeout(r, 2500); if (t && t.unref) t.unref(); })]); } catch (e) {}
      const st = pdwLoad();
      const mine = st.positions.filter(function (p) { return String(p.userId) === uid; });
      let buys = 0, settlements = 0, sells = 0, won = 0, lost = 0, openN = 0, openCost = 0, settledN = 0;
      const rows = mine.slice().sort(function (a, b) { return b.openedAt - a.openedAt; }).slice(0, 120).map(function (p) {
        const cost = Number(p.amount) || 0;
        buys += cost;
        const soldP = Number(p.soldProceeds) || 0;
        sells += soldP;
        const settled = p.status !== 'open';
        let payout = 0;
        if (p.status === 'won') { payout = Number(p.payout) || 0; won++; settlements += payout; settledN++; }
        else if (p.status === 'lost') { payout = 0; lost++; settledN++; }
        else if (p.status === 'sold') { payout = soldP; settledN++; }
        else { openN++; openCost += Math.max(0, cost - soldP); }
        const sharesShown = (Number(p.shares) || 0) + (Number(p.soldShares) || 0) || (Number(p.shares) || 0);
        return { title: p.title || '', pickLabel: p.pickLabel || '', side: p.side || 'yes', shares: sharesShown, cost: cost, settled: settled, payout: payout, pnl: Math.round((payout - cost) * 100) / 100 };
      });
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, totals: { buys: Math.round(buys * 100) / 100, settlements: Math.round(settlements * 100) / 100, sells: Math.round(sells * 100) / 100, net: Math.round((settlements + sells - buys) * 100) / 100, won: won, lost: lost, open: openN, openCost: Math.round(openCost * 100) / 100, settled: settledN, positions: mine.length }, rows: rows });
    } catch (e) { res.status(500).json({ ok: false, error: 'server_error' }); }
  });

  /* تسوية دورية خفيفة لكل المستخدمين (كل دقيقتين) — لا طلبات إذا ما في مراكز مفتوحة */
  try {
    const t = setInterval(function () {
      try {
        const st = pdwLoad();
        if (st.positions.some(function (p) { return p.status === 'open'; })) pdwSettle(null).catch(function () {});
      } catch (e) {}
    }, 120000);
    if (t && typeof t.unref === 'function') t.unref();
  } catch (e) {}
}
/* ===== PREDICT_WALLET_BRIDGE_END ===== */

installPredict({
  app, requireUser, store, db: pool,
  dataDir: process.env.PREDICT_DATA_DIR || join(DATA_DIR, 'predict'),
  log: console,
});

// ---- النسخ: بروفايل المتداول + لوحة المتداولين (قراءة فقط، أرقام من copy_perf) ----
installCopyProfile({ app, requireUser, db: pool, log: console });

// ---- محرّك APX المركزي: السيرفر وحده يحرّك السعر/الشموع → كل الحسابات تشوف نفس الحركة ----
// ---- Deep public OHLCV history ----
// Pages upstream bars in 1000-row batches, validates and de-duplicates them,
// and rejects mixed providers. MAX_KLINES defaults to 5000 (client asks for that).
const MAX_DEEP = Math.max(1000, Math.min(20000, Number(process.env.MAX_KLINES) || 5000));
const _history = createHistoryLoader(bproxy, { maxBars: 20000, ttlMs: 30 * 60 * 1000 });
async function deepKlines(symbol, interval, want, endTime) {
  return _history(symbol, interval, Math.min(MAX_DEEP, Math.max(1, want | 0)), endTime);
}

let _apxBtcLast = null, _apxBtcStep = 0;
async function _apxSampleBtc() {
  try {
    // نقرأ BTC من كاش الأسعار الموجود أصلاً (صفر طلبات خارجية جديدة).
    const e = prices.get('BTCUSDT');
    const p = parseFloat(e && (e.price != null ? e.price : e.c));
    if (p > 0 && e?.updatedAt && Date.now()-Number(e.updatedAt)<=30000) {
      if (_apxBtcLast != null && _apxBtcLast > 0) {
        let d = p / _apxBtcLast - 1;
        if (d > 0.01) d = 0.01; if (d < -0.01) d = -0.01;
        _apxBtcStep = d;
      }
      _apxBtcLast = p;
    }
  } catch (e) { /* تجاهل — نكمل بضجيج صغير */ }
}
_apxSampleBtc();
setInterval(_apxSampleBtc, 5000).unref();
// محرّك تدرّج سعر APX: يحرّك السعر/النسبة تدريجياً حتى 1 ساعة بدل القفز دفعة واحدة

try{const _c0=apx.config();if(Math.abs((Number(_c0.beta)||1)-APX_VOL)>0.01)apx.update({beta:APX_VOL});
  if(!_apxRamp&&_apxRamps.length){const lr=_apxRamps[_apxRamps.length-1],n0=Date.now();
    if(lr.endAt>n0){const g=_apxRampG(lr,n0),p0=(Number(_c0.price)||0)/g;
      if(p0>0){_apxRamp={from:p0,to:p0*lr.f,startAt:lr.startAt,endAt:lr.endAt,chgFrom:Number(_c0.chg)||0,chgTo:Number(_c0.chg)||0};_apxChgSyncUntil=lr.endAt+86400000;_apxSetChgManual(false);}
    }}
}catch(_){}
setInterval(()=>{
  const now=Date.now();
  if(_apxRamp){
    const e=_apxRampAt(now);
    if(e){
      // أثناء التدرّج: النسبة تتحرك من قيمتها القديمة إلى النسبة اللي طلبها الأدمن (ولا تُستبدل بحركة BTC)
      const patch={price:e.price,chg:e.chg};
      try{apx.update(patch);}catch(_){}
      if(e.done){
        _apxRamp=null;
        try{apx.update({price:e.price,chg:e.chg});}catch(_){}
        _apxSetChgManual(true); // خلص التدرّج: ثبّت الاتجاه اللي طلبه الأدمن
      }
      persistApxSnapshot({background:true}).catch(()=>{});
    }
    return;
  }
  if(!_apxChgManual){
    const c=_apxChartChg();
    if(c!=null){const cur=Number(apx.config().chg)||0;if(Math.abs(c-cur)>0.05){try{apx.update({chg:c});}catch(_){}}}
    persistApxSnapshot({background:true}).catch(()=>{});
  }
},5000).unref();
// ===== متابعة BTC لسعر APX — تعمل دائماً (بلا انتظار زائر) =====
// كان الشرط visitorFeedsActive() يوقف التحديث لما يكون الزائر على صفحة APX فقط
// (‏/api/apx و /api/apx/klines و /api/apx/depth ما بتوقّظ خلاصات الأسواق) → السعر يتجمّد،
// و /api/apx/depth يردّ stale وفاضي → قائمة الطلبات ومخطط الطلبات يبينوا فاضيين.
let _apxBtcPx=0,_apxBtcPxAt=0,_apxBtcPxBusy=false;
async function _apxBtcPrice(){
  const e=prices.get('BTCUSDT');
  const p=Number(e&&(e.price!=null?e.price:e.c));
  if(p>0&&e.updatedAt&&Date.now()-Number(e.updatedAt)<=30000)return p;
  if(_apxBtcPx>0&&Date.now()-_apxBtcPxAt<15000)return _apxBtcPx;
  if(_apxBtcPxBusy)return _apxBtcPx;
  _apxBtcPxBusy=true;
  try{const d=await bproxy.get('/api/v3/ticker/price',{symbol:'BTCUSDT'},10000);const q=Number(d&&d.price);if(q>0){_apxBtcPx=q;_apxBtcPxAt=Date.now();_apxBtcLast=q;}}
  catch(_){}
  finally{_apxBtcPxBusy=false;}
  return _apxBtcPx;
}
setInterval(async () => {
  try {
    const btcPrice=await _apxBtcPrice();
    if(btcPrice<=0)return;
    apx.tick({price:btcPrice}); // مرجع BTC يبقى طازجاً دائماً (حتى أثناء تدرّج تعديل الأدمن)
    if(_apxRamp){const e=_apxRampAt(Date.now());if(e)try{apx.update({price:e.price,chg:e.chg});}catch(_){}} // أثناء التدرّج: السعر من محرّك التدرّج
    await persistApxSnapshot({background:true});
  } catch (e) { console.error('[APX] market persistence failed:',e.message); }
}, 1000).unref();
// تدفئة شموع BTC للفواصل الشائعة → شارت APX يأخذ نفس شكل BTC ونفس التناسق الزمني
const _APX_IVS = ['1m', '5m', '15m', '1h', '4h'];
let _apxWarmBusy = false, _apxWarmAt = 0;
async function _apxWarmBtcKl() {
  if (!visitorFeedsActive() || _apxWarmBusy || Date.now()-_apxWarmAt<3600000) return;
  _apxWarmBusy = true;
  try {
  for (const iv of _APX_IVS) {
    if (!visitorFeedsActive()) break;
    try {
      const a = await deepKlines('BTCUSDT', iv, Math.min(500,MAX_DEEP));
      if (Array.isArray(a) && a.length) _apxBtcKl[iv] = a;
    } catch (e) { /* تجاهل — يُستخدم بديل تركيبي */ }
  }
  } finally { _apxWarmBusy = false; _apxWarmAt = Date.now(); }
}
// No eager external warm-up on process boot.
// Automatic cross-interval BTC candle warm-up removed. Candles are fetched on chart demand only.
const VALID_SYMBOL = /^[A-Z0-9]{4,20}$/;
const VALID_INTERVAL = new Set([
  '1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '8h', '12h',
  '1d', '3d', '1w', '1M',
]);

// 24h ticker for one symbol. Prefer the full-market cache (zero extra upstream
// cost); fall back to a short-TTL proxy for pairs not in that list.
app.get('/api/ticker', async (req, res) => {
  const symbol = String(req.query.symbol || '').toUpperCase();
  if (!VALID_SYMBOL.test(symbol)) return res.status(400).json({ error: 'bad_symbol' });
  let c = markets.get ? markets.get(symbol) : null;
  if (c) {
    markets.touch([symbol]);
    try { await markets.refreshSymbols([symbol]); } catch (_) { return res.status(503).json({error:'price_unavailable'}); }
    c = markets.get(symbol);
    res.setHeader('Cache-Control', 'private, max-age=0');
    return res.json({ symbol: c.s, lastPrice: c.c, priceChangePercent: c.P, quoteVolume: c.q, highPrice: c.h, lowPrice: c.l });
  }
  try {
    res.json(await bproxy.get('/api/v3/ticker/24hr', { symbol }, 2000));
  } catch (e) {
    res.status(502).json({ error: 'upstream_unavailable' });
  }
});

// Order book depth (refreshed ~1s upstream, shared by all users).
app.get('/api/depth', async (req, res) => {
  const symbol = String(req.query.symbol || '').toUpperCase();
  if (!VALID_SYMBOL.test(symbol)) return res.status(400).json({ error: 'bad_symbol' });
  let limit = Number(req.query.limit) || 20;
  limit = Math.min(100, Math.max(5, limit));
  try {
    res.json(await bproxy.get('/api/v3/depth', { symbol, limit }, 1000));
  } catch (e) {
    res.status(502).json({ error: 'upstream_unavailable' });
  }
});

// ---- Public recent trades for the "التداولات" tab (Binance public feed) ----
// Small in-memory TTL + request coalescing: many visitors share one upstream call.
const _pubTradesCache = new Map();   // symbol -> { at, data, inflight }
const PUBLIC_TRADE_HOSTS = ['https://data-api.binance.vision', 'https://api.binance.com', 'https://api-gcp.binance.com', 'https://api1.binance.com'];
async function fetchBinancePublic(path, qs, timeoutMs = 8000) {
  let lastErr = null;
  for (const host of PUBLIC_TRADE_HOSTS) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const r = await fetch(host + path + (qs ? '?' + qs : ''), {
        redirect: 'error',
        headers: { 'User-Agent': 'apex-price-server/1.0', Accept: 'application/json' },
        signal: ctrl.signal,
      });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.json();
    } catch (e) { lastErr = e; }
    finally { clearTimeout(timer); }
  }
  throw lastErr || new Error('binance_unavailable');
}
app.get('/api/trades', async (req, res) => {
  const symbol = String(req.query.symbol || '').toUpperCase();
  if (!VALID_SYMBOL.test(symbol)) return res.status(400).json({ error: 'bad_symbol' });
  if (symbol === 'APXUSDT') { res.setHeader('Cache-Control', 'private, max-age=1'); return res.json(apxRecentTrades(req.query.limit)); }
  const limit = Math.min(100, Math.max(10, Number(req.query.limit) || 50));
  const hit = _pubTradesCache.get(symbol);
  if (hit && hit.data && Date.now() - hit.at < 4000) {
    res.setHeader('Cache-Control', 'private, max-age=2');
    return res.json(hit.data);
  }
  if (hit && hit.inflight) {
    try { const data = await hit.inflight; res.setHeader('Cache-Control', 'private, max-age=2'); return res.json(data); }
    catch (e) { return res.status(502).json({ error: 'upstream_unavailable' }); }
  }
  const inflight = (async () => {
    const raw = await fetchBinancePublic('/api/v3/aggTrades', new URLSearchParams({ symbol, limit: String(limit) }).toString());
    if (!Array.isArray(raw)) throw new Error('bad_trades_payload');
    const rows = raw.map(x => ({ p: Number(x.p), q: Number(x.q), t: Number(x.T), buy: x.m !== true })).filter(x => x.p > 0 && x.q > 0 && Number.isFinite(x.t));
    return { symbol, source: 'Apex', at: Date.now(), trades: rows };
  })();
  _pubTradesCache.set(symbol, { at: hit ? hit.at : 0, data: hit ? hit.data : null, inflight });
  try {
    const data = await inflight;
    _pubTradesCache.set(symbol, { at: Date.now(), data, inflight: null });
    if (_pubTradesCache.size > 300) _pubTradesCache.delete(_pubTradesCache.keys().next().value);
    res.setHeader('Cache-Control', 'private, max-age=2');
    res.json(data);
  } catch (e) {
    _pubTradesCache.set(symbol, { at: hit ? hit.at : 0, data: hit ? hit.data : null, inflight: null });
    if (hit && hit.data) { res.setHeader('Cache-Control', 'private, max-age=2'); return res.json(hit.data); }
    res.status(502).json({ error: 'upstream_unavailable' });
  }
});

// ---- Coin networks (chains) from Binance's public wallet config feed ----
// One shared, 30-minute cached snapshot for every coin on the platform.
let _networks = { at: 0, byCoin: null, inflight: null };
async function fetchBinanceNetworks() {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  try {
    const r = await fetch('https://www.binance.com/bapi/capital/v1/public/capital/getNetworkCoinAll', {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; apex-server/1.0)', Accept: 'application/json' },
      signal: ctrl.signal,
    });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json();
    if (!j || j.code !== '000000' || !Array.isArray(j.data)) throw new Error('bad_networks_payload');
    const byCoin = new Map();
    for (const c of j.data) {
      if (!c || !c.coin) continue;
      const nets = (Array.isArray(c.networkList) ? c.networkList : []).map(n => ({
        network: String(n.network || ''), name: String(n.name || n.network || ''),
        deposit: n.depositEnable === true, withdraw: n.withdrawEnable === true,
        depositDesc: n.depositDesc || '', withdrawDesc: n.withdrawDesc || '',
        fee: n.withdrawFee != null ? String(n.withdrawFee) : '', min: n.withdrawMin != null ? String(n.withdrawMin) : '',
      })).filter(n => n.network);
      byCoin.set(String(c.coin).toUpperCase(), { coin: String(c.coin).toUpperCase(), name: c.name || c.coin, networks: nets });
    }
    if (!byCoin.size) throw new Error('empty_networks');
    return byCoin;
  } finally { clearTimeout(timer); }
}
function ensureBinanceNetworks() {
  const FRESH = 30 * 60 * 1000;
  if (_networks.byCoin && Date.now() - _networks.at < FRESH) return Promise.resolve(_networks.byCoin);
  if (_networks.inflight) return _networks.inflight;
  const old = _networks.byCoin;
  const p = fetchBinanceNetworks().then(byCoin => { _networks = { at: Date.now(), byCoin, inflight: null }; return byCoin; })
    .catch(e => { _networks = { at: _networks.at, byCoin: old, inflight: null }; if (old) return old; throw e; });
  _networks.inflight = p;
  return p;
}
app.get('/api/coin/networks', async (req, res) => {
  let coin = String(req.query.coin || '').trim().toUpperCase();
  const sym = String(req.query.symbol || '').trim().toUpperCase();
  if (!coin && sym) coin = sym.replace(/(FDUSD|USDT|USDC|BUSD|TUSD|BNB|BTC|ETH)$/, '');
  if (!/^[A-Z0-9]{1,15}$/.test(coin)) return res.status(400).json({ error: 'bad_coin' });
  if (coin === 'APX') return res.json({ ok: true, coin: 'APX', name: 'Apex', networks: [
    { network: 'APX', name: 'Apex Chain', deposit: true, withdraw: true, depositDesc: '', withdrawDesc: '', fee: '0.5', min: '5' },
    { network: 'BSC', name: 'BNB Smart Chain (BEP20)', deposit: true, withdraw: true, depositDesc: '', withdrawDesc: '', fee: '0.5', min: '5' },
    { network: 'ETH', name: 'Ethereum (ERC20)', deposit: true, withdraw: true, depositDesc: '', withdrawDesc: '', fee: '1.5', min: '15' },
    { network: 'TRX', name: 'TRON (TRC20)', deposit: true, withdraw: true, depositDesc: '', withdrawDesc: '', fee: '1', min: '10' },
    { network: 'SOL', name: 'Solana', deposit: true, withdraw: true, depositDesc: '', withdrawDesc: '', fee: '0.2', min: '2' },
    { network: 'MATIC', name: 'Polygon', deposit: true, withdraw: true, depositDesc: '', withdrawDesc: '', fee: '0.3', min: '3' }
  ], source: 'Apex', updatedAt: Date.now() });
  try {
    const byCoin = await ensureBinanceNetworks();
    const c = byCoin.get(coin);
    res.setHeader('Cache-Control', 'private, max-age=300');
    if (!c) return res.json({ ok: true, coin, name: '', networks: [], listed: false, source: 'Apex', updatedAt: _networks.at });
    res.json({ ok: true, coin: c.coin, name: c.name, networks: c.networks, source: 'Apex', updatedAt: _networks.at });
  } catch (e) {
    res.status(502).json({ error: 'networks_unavailable' });
  }
});

// Candlesticks. A big history load is cached longer; the live tail (limit<=2)
// is cached briefly so candles still update quickly.
app.get('/api/klines', async (req, res) => {
  const symbol = String(req.query.symbol || '').toUpperCase();
  if (!VALID_SYMBOL.test(symbol)) return res.status(400).json({ error: 'bad_symbol' });
  const interval = String(req.query.interval || '1m');
  if (!VALID_INTERVAL.has(interval)) return res.status(400).json({ error: 'bad_interval' });
  let limit = Number(req.query.limit) || 500;
  limit = Math.min(500, Math.max(1, Math.floor(limit)));
  const endTime = req.query.endTime == null ? undefined : Number(req.query.endTime);
  if (endTime != null && (!Number.isSafeInteger(endTime) || endTime < 0)) return res.status(400).json({ error: 'bad_end_time' });
  try {
    res.setHeader("X-Candle-Page-Limit","500");
    const ttl = limit <= 2 ? 5000 : (endTime!=null ? 86400000 : 300000);
    const params={symbol,interval,limit};if(endTime!=null)params.endTime=endTime;
    res.json(await bproxy.get('/api/v3/klines', params, ttl));
  } catch (e) {
    res.status(502).json({ error: 'upstream_unavailable' });
  }
});

// Canonical futures chart route is installed by lib/futures-router.js.

// Symbol metadata (tick size / lot size). Rarely changes -> long TTL.
const binanceCoinInfo = createBinanceCoinInfo();
app.get('/api/coininfo', async (req,res) => {
  const symbol=String(req.query.symbol||'').toUpperCase();
  if(!VALID_SYMBOL.test(symbol))return res.status(400).json({error:'bad_symbol'});
  try{const info=await binanceCoinInfo(symbol);res.setHeader('Cache-Control','private, max-age=30');return res.json(info);}
  catch(e){return res.status(e.message==='unsupported_symbol'?404:502).json({error:e.message==='unsupported_symbol'?'unsupported_symbol':'binance_metadata_unavailable'});}
});

app.get('/api/exchangeInfo', async (req, res) => {
  const symbol = String(req.query.symbol || '').toUpperCase();
  if (symbol && !VALID_SYMBOL.test(symbol)) return res.status(400).json({ error: 'bad_symbol' });
  try {
    res.json(await bproxy.get('/api/v3/exchangeInfo', symbol ? { symbol } : {}, 3600000));
  } catch (e) {
    res.status(502).json({ error: 'upstream_unavailable' });
  }
});

app.get('/api/alerts', (req, res) => {
  res.json({ threshold: ALERT_THRESHOLD, symbols: ALERT_SYMBOLS, data: prices.getAlerts() });
});

app.get('/api/health', (req, res) => {
  const now = Date.now();
  let last = 0; for (const e of prices.getAll()) if (e && e.updatedAt > last) last = e.updatedAt;
  const priceAgeMs = last ? now - last : null;
  const marketAgeMs = markets.updatedAt ? now - markets.updatedAt : null;
  const idle = !visitorFeedsActive();
  const ok = idle || (priceAgeMs != null && priceAgeMs < WATCH_STALE_MS);
  res.status(ok ? 200 : 503).json({
    ok,
    source: getActiveSource(),
    symbols: SYMBOLS,
    visitorFeeds: idle ? 'idle' : 'active',
    feedIdleMs: FEED_IDLE_MS,
    cachedPrices: prices.getAll().length,
    cachedMarkets: markets.getAll().length,
    priceAgeMs,
    marketAgeMs,
    uptimeSec: Math.round(process.uptime()),
    at: now,
  });
});

// ---- Wallet endpoints (DEMO ONLY) ----
// NOTE: These demo endpoints have NO authentication. Do NOT expose them to real
// users as-is. In production, put them behind login + per-user authorization,
// move storage to a real database, and add an audit log.
app.get('/api/wallet/:userId', requireUser, (req, res, next) => {
  // 'me' and 'futures' are served by the AUTHENTICATED routes defined further
  // below. This ':userId' route is registered first, so without this guard it
  // would capture GET /api/wallet/me and GET /api/wallet/futures (userId ===
  // 'me' / 'futures') and return an always-zero demo portfolio -- which is
  // exactly why the futures balance flashed after a transfer then reset to
  // zero (the money was safe on the server, but this route shadowed the read).
  if (['me', 'futures', 'summary', 'transactions', 'activity', 'ledger'].includes(String(req.params.userId).toLowerCase())) return next();
  // SESSION ISOLATION (server-side): never trust a client-supplied userId. A
  // logged-in caller may only read THEIR OWN demo portfolio, derived from the
  // verified session token — so one account can never probe another's data.
  const userId = String(req.user.id);
  portfolios.createAccount(userId); // new accounts start at zero balance
  res.json(portfolios.summary(userId));
});

// Demo helper to simulate a real buy (holding with a real cost basis).
app.post('/api/wallet/:userId/buy', strictLimiter, requireUser, (req, res) => {
  // SESSION ISOLATION: force the authenticated user's own id; ignore the param.
  const userId = String(req.user.id);
  const { symbol, amount, unitCost } = req.body || {};
  if (!symbol || !(amount > 0) || !(unitCost > 0)) {
    return res.status(400).json({ error: 'bad_request' });
  }
  portfolios.addHolding(userId, String(symbol).toUpperCase(), Number(amount), Number(unitCost));
  res.json(portfolios.summary(userId));
});

// ============================================================
//  AUTH + ADMIN + SUPPORT CHAT  (demo backend)
// ------------------------------------------------------------
//  SECURITY NOTE: passwords are hashed (scrypt) and sessions use
//  random bearer tokens, but this is still DEMO-grade: single JSON
//  file storage, no email verification, no CSRF tokens, admin guarded
//  only by a shared username/password. For production add HTTPS, a
//  real DB, email/2FA verification, and stronger admin auth.
// ============================================================

function bearer(req) {
  const h = String(req.headers.authorization || '');
  return h.startsWith('Bearer ') ? h.slice(7).trim() : '';
}

// اضبط كوكي الجلسة ليتمكّن حارس الصفحات من معرفة المستخدم عند فتح صفحة HTML
// مباشرة (بدون هيدر Authorization). الكوكي httpOnly + Secure + SameSite=Lax
// بمدة 7 أيام؛ لا تُخزَّن فيها بيانات حسّاسة، فقط التوكين الموقّع.
const SESSION_COOKIE = 'apex_token';
const SESSION_COOKIE_MAX_AGE = 7 * 24 * 60 * 60;
function setSessionCookie(res, token) {
  try {
    const secure = String(process.env.RENDER || process.env.NODE_ENV || '').length > 0
      || String(process.env.COOKIE_SECURE || '') === '1';
    const parts = [
      SESSION_COOKIE + '=' + encodeURIComponent(String(token || '')),
      'Path=/',
      'HttpOnly',
      'SameSite=Lax',
      'Max-Age=' + SESSION_COOKIE_MAX_AGE,
    ];
    if (secure) parts.push('Secure');
    res.append('Set-Cookie', parts.join('; '));
  } catch (e) {}
}
function clearSessionCookie(res) {
  try { res.append('Set-Cookie', SESSION_COOKIE + '=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0'); } catch (e) {}
}

// User auth guard — verifies the signed session token and loads the user
// from MySQL (source of truth for identity + status). Balances / deposits are
// merged from the JSON store ledger, keyed by the SAME user id (as a string).
async function requireUser(req, res, next) {
  try {
    const tok = verifyUserToken(bearer(req));
    if (!tok) return res.status(401).json({ error: 'unauthorized' });
    const uid = tok.id;
    // Single-device login: reject if another device minted a newer sid.
    // Grandfather: if no sid is stored yet for this user (fresh deploy /
    // legacy token), allow — the next login will set the active sid.
    if (!sidAccepted(uid, tok.sid)) {
      return res.status(401).json({ error: 'session_revoked' });
    }
    const dbu = await dbGetUserById(uid);
    if (!dbu) return res.status(401).json({ error: 'unauthorized' });
    await maybeExpireTempBan(dbu);
    await maybeExpireFrozen(dbu);
    if (dbu.status === 'banned') return res.status(403).json({ error: 'banned' });
    // وحّد دفتر الأرصدة: اضمن وجود سجل store مُفتاح بمعرّف MySQL (مصدر واحد للرصيد)
    let su = null;
    try {
      su = store.ensureUser(String(dbu.id), {
        uid: dbu.id, name: dbu.name || dbu.username || dbu.email,
        email: dbu.email, country: dbu.country || '', status: dbu.status || 'pending',
      });
    } catch (e) { /* store may be unavailable */ }
    req.user = {
      id: String(dbu.id), uid: dbu.id,
      name: dbu.name || dbu.username || dbu.email,
      username: dbu.username || dbu.name || dbu.email,
      email: dbu.email,
      status: dbu.status || 'pending',
      country: dbu.country || '',
      frozen: !!Number(dbu.frozen),
      frozenUntil: Number(dbu.frozen_until) || 0,
      banUntil: Number(dbu.ban_until) || 0,
      balances: (su && su.balances) ? su.balances : {},
      depositAddress: (su && su.depositAddress) ? su.depositAddress : '',
      lastSeen: (su && su.lastSeen) ? su.lastSeen : 0,
    };
    // keep the "last active" marker fresh for the admin online indicator
    try { pool.query('UPDATE users SET last_seen = ? WHERE id = ?', [Date.now(), dbu.id]); } catch (e) {}
    // اعكس أرصدة المستخدم الحالية إلى جدول wallets (مخنوقة: مرة كل 60ث)
    // مرّت عبر طابور الحارس: upsert واحد بلا صفوف جديدة.
    try {
      if (su && su.balances) {
        const k = String(dbu.id); const t = Date.now();
        if (!_lastWalletSync[k] || (t - _lastWalletSync[k]) > 60000) {
          _lastWalletSync[k] = t;
          queueWalletMirror(dbu.id);
        }
      }
    } catch (e) {}
    next();
  } catch (e) {
    console.error('requireUser error:', e.message);
    res.status(500).json({ error: 'auth_failed' });
  }
}

// Admin auth guard
function requireAdmin(req, res, next) {
  if (!store.isAdminToken(bearer(req))) return res.status(401).json({ error: 'unauthorized' });
  next();
}

// Approval gate: money-OUT operations (withdraw / transfer to another account)
// require an account that the ADMIN has verified (status === 'approved').
// Verification is admin-only; a pending/rejected account can browse and trade
// on paper but cannot move money out. Chain AFTER requireUser so req.user is set.
function requireApproved(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'unauthorized' });
  if (req.user.status === 'banned') return res.status(403).json({ error: 'banned' });
  // تجميد الرصيد: يمنع أي إخراج أموال (سحب/تحويل) حتى يرفعه الأدمن.
  if (req.user.frozen) {
    logSecurity(req, { kind: 'blocked_frozen', severity: 'warning',
      detail: 'محاولة إخراج أموال من حساب مجمّد الرصيد (رُفضت)' });
    return res.status(403).json({ error: 'balance_frozen' });
  }
  if (req.user.status !== 'approved') {
    logSecurity(req, { kind: 'blocked_unapproved', severity: 'warning',
      detail: 'عملية إخراج أموال من حساب غير موثّق (رُفضت — التوثيق بيد الإدارة فقط)',
      meta: { status: req.user.status } });
    return res.status(403).json({ error: 'account_not_approved' });
  }
  next();
}

// قراءة عامة اختيارية: يمرّ الزائر بلا تسجيل، ويُربط الحساب تلقائياً لو
// أرسل رمز دخول صالحاً (تُستخدم لتغذية الساحة على الرئيسية قبل تسجيل الدخول).
async function softUser(req, res, next) {
  try {
    const tok = verifyUserToken(bearer(req));
    if (!tok) return next();
    if (!sidAccepted(tok.id, tok.sid)) return next();
    const dbu = await dbGetUserById(tok.id);
    if (!dbu || dbu.status === 'banned') return next();
    req.user = {
      id: String(dbu.id), uid: dbu.id,
      name: dbu.name || dbu.username || dbu.email,
      username: dbu.username || dbu.name || dbu.email,
      email: dbu.email, status: dbu.status || 'pending',
      frozen: !!Number(dbu.frozen),
    };
  } catch (e) { /* زائر */ }
  next();
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ID_DOC_TYPES = new Set(['national_id', 'passport', 'driver_license']);
// Accepts a base64 image data URL (jpeg/png/webp). Returns it if valid & small.
async function validIdImage(v) {
 if(typeof v!=='string'||!v)return '';
 try{return await compressUploadImage(v,'document');}catch(_){return '';}
}

// ---- Registration: creates a PENDING request for admin review ----

// ---- Login ----
// Users can log in as soon as they register. Their KYC status (pending /
// approved / rejected) is returned so the app can show the right state
// ("under review" banner, verified badge, or a re-verify prompt). Only
// BANNED accounts are refused entry.
// ==================== فحص وجود البريد (الخطوة الأولى في الدخول) ====================
// الواجهة تسأل: هل هذا البريد مسجّل؟ ثم تُظهر كلمة المرور فقط إن وُجد.
// (بطلبك الصريح: نكشف صراحةً عدم وجود الحساب — كما في forgot-password.)
app.get('/api/auth/check-email', strictLimiter, async (req, res) => {
  try {
    await identitySchemaReady;res.setHeader('Cache-Control','no-store');
    const email = String((req.query || {}).email || '').trim().toLowerCase();
    if (!email || !EMAIL_RE.test(email) || email.length > 160) return res.status(400).json({ error: 'bad_email' });
    const user = await dbGetUserByEmail(email);
    if (!user) return res.json({ ok: true, exists: false });
    await maybeExpireTempBan(user);
    return res.json({
      ok: true, exists: true,
      social: { google: !!user.oauth_google_id, apple: !!user.oauth_apple_id },
      banned: user.status === 'banned',
      pending: user.status === 'pending',
    });
  } catch (e) { console.error('[auth/check-email]', e.message); res.status(500).json({ error: 'server_error' }); }
});

// ==================== الدخول عبر Google / Apple (OAuth) ====================
// يعمل فقط عند ضبط متغيّرات البيئة على Render:
//   GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET  → Redirect URI: {PUBLIC_BASE_URL}/api/auth/oauth/google/callback
//   APPLE_CLIENT_ID (Service ID) / APPLE_TEAM_ID / APPLE_KEY_ID / APPLE_PRIVATE_KEY (.p8)
//   PUBLIC_BASE_URL  (مثال: https://apex-crypto-1.onrender.com)
// بدون الضبط: /api/auth/oauth/config يعيد false والواجهة تخبر المستخدم أن المزوّد غير مفعّل.
const OAUTH_PKCE = new Map();       // state → { verifier, provider, next, exp }
const OAUTH_STATE_TTL = 10 * 60 * 1000;
function oauthBase() {
  return String(process.env.PUBLIC_BASE_URL || process.env.APP_BASE_URL || 'https://apex-crypto-5wqj.onrender.com').replace(/\/+$/, '');
}
function oauthRedirect(provider) { return oauthBase() + '/api/auth/oauth/' + provider + '/callback'; }
function oauthCfg(provider) {
  if (provider === 'google') {
    const id = String(process.env.GOOGLE_CLIENT_ID || '');
    const secret = String(process.env.GOOGLE_CLIENT_SECRET || '');
    return { ok: !!(id && secret), id, secret };
  }
  if (provider === 'apple') {
    const id = String(process.env.APPLE_CLIENT_ID || '');
    const team = String(process.env.APPLE_TEAM_ID || '');
    const keyId = String(process.env.APPLE_KEY_ID || '');
    const key = String(process.env.APPLE_PRIVATE_KEY || '').replace(/\\n/g, '\n');
    return { ok: !!(id && team && keyId && key), id, team, keyId, key };
  }
  return { ok: false };
}
app.get('/api/auth/oauth/config', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ ok: true, google: oauthCfg('google').ok, apple: oauthCfg('apple').ok, base: oauthBase() });
});
function _cleanNext(n) {
  n = String(n || '').replace(/^\/+/, '');
  return /^[a-zA-Z0-9_\-]+\.html([?#].*)?$/.test(n) ? n : 'index.html';
}
app.get('/api/auth/oauth/:provider/start', (req, res) => {
  const provider = String(req.params.provider || '');
  const cfg = oauthCfg(provider);
  if (!cfg.ok) return res.status(400).send('OAuth provider not configured');
  const state = b64url(randomBytes(16));
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash('sha256').update(verifier).digest());
  const next = _cleanNext(req.query.next);
  OAUTH_PKCE.set(state, { verifier, provider, next, exp: Date.now() + OAUTH_STATE_TTL });
  for (const [k, v] of OAUTH_PKCE) if (v.exp < Date.now()) OAUTH_PKCE.delete(k);
  const redirectUri = oauthRedirect(provider);
  let url;
  if (provider === 'google') {
    url = 'https://accounts.google.com/o/oauth2/v2/auth?response_type=code&client_id=' + encodeURIComponent(cfg.id) +
      '&redirect_uri=' + encodeURIComponent(redirectUri) + '&scope=' + encodeURIComponent('openid email profile') +
      '&state=' + state + '&code_challenge=' + challenge + '&code_challenge_method=S256&prompt=select_account';
  } else {
    url = 'https://appleid.apple.com/auth/authorize?response_type=code&client_id=' + encodeURIComponent(cfg.id) +
      '&redirect_uri=' + encodeURIComponent(redirectUri) + '&scope=' + encodeURIComponent('name email') +
      '&response_mode=form_post&state=' + state;
  }
  res.redirect(302, url);
});
// إصدار جلسة لِحساب OAuth: إن وُجد الحساب بالبريد ندخل عليه، وإلا ننشئ حساباً موافَقاً
// تلقائياً (بلا كلمة مرور محلية — الدخول بالمزوّد فقط) ونُعلمه بذلك.
async function oauthLoginOrCreate(provider, profile) {
  const emailNorm = String(profile.email || '').trim().toLowerCase();
  if (!EMAIL_RE.test(emailNorm)) return { error: 'bad_email' };
  let user = await dbGetUserByEmail(emailNorm);
  if (!user) return { error: 'registration_required' };
  {
    await maybeExpireTempBan(user);
    if (user.status === 'banned') return { error: 'banned' };
    try { await pool.query('UPDATE users SET last_seen = ? WHERE id = ?', [Date.now(), user.id]); } catch (e) {}
  }
  const token = signUserToken(user.id);
  return { token, user };
}
function oauthFinish(res, result, next) {
  if (result.error) return res.redirect(302, 'login.html?oauth_error=' + encodeURIComponent(result.error));
  setSessionCookie(res, result.token);
  // نمرّر التوكن للواجهة عبر بارامتر لمرّة واحدة (الصفحة تخزّنه ثم يُمحى من العنوان)
  return res.redirect(302, _cleanNext(next) + '#oauth_token=' + encodeURIComponent(result.token));
}
async function oauthExchange(provider, code, verifier) {
  const cfg = oauthCfg(provider);
  const redirectUri = oauthRedirect(provider);
  const body = new URLSearchParams({ grant_type: 'authorization_code', code: String(code || ''), redirect_uri: redirectUri });
  if (provider === 'google') {
    body.set('client_id', cfg.id); body.set('client_secret', cfg.secret); body.set('code_verifier', verifier);
  } else {
    body.set('client_id', cfg.id); body.set('client_secret', makeAppleClientSecret(cfg)); body.set('code_verifier', verifier);
  }
  const r = await fetch(provider === 'google'
    ? 'https://oauth2.googleapis.com/token'
    : 'https://appleid.apple.com/auth/token',
    { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.id_token) throw new Error('token_exchange_failed');
  const claims = JSON.parse(Buffer.from(String(j.id_token).split('.')[1], 'base64').toString('utf8'));
  return claims;
}
function makeAppleClientSecret(cfg) {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: 'ES256', kid: cfg.keyId }));
  const payload = b64url(JSON.stringify({ iss: cfg.team, iat: now, exp: now + 3600, aud: 'https://appleid.apple.com', sub: cfg.id }));
  const sig = createSign('SHA256').update(header + '.' + payload).sign({ key: cfg.key, dsaEncoding: 'ieee-p1363' });
  return header + '.' + payload + '.' + b64url(sig);
}
// Google: callback GET
app.get('/api/auth/oauth/google/callback', async (req, res) => {
  try {
    const st = OAUTH_PKCE.get(String(req.query.state || ''));
    if (!st || st.provider !== 'google' || st.exp < Date.now()) return res.redirect(302, 'login.html?oauth_error=state');
    OAUTH_PKCE.delete(String(req.query.state || ''));
    if (!req.query.code) return res.redirect(302, 'login.html?oauth_error=denied');
    const claims = await oauthExchange('google', req.query.code, st.verifier);
    const result = await oauthLoginOrCreate('google', { email: claims.email, name: claims.name, sub: claims.sub });
    return oauthFinish(res, result, st.next);
  } catch (e) { console.error('[oauth/google]', e.message); res.redirect(302, 'login.html?oauth_error=failed'); }
});
// Apple: callback POST (response_mode=form_post)
app.post('/api/auth/oauth/apple/callback', express.urlencoded({ extended: false, limit: '10kb', inflate: false }), async (req, res) => {
  try {
    const b = req.body || {};
    const st = OAUTH_PKCE.get(String(b.state || ''));
    if (!st || st.provider !== 'apple' || st.exp < Date.now()) return res.redirect(302, 'login.html?oauth_error=state');
    OAUTH_PKCE.delete(String(b.state || ''));
    if (!b.code) return res.redirect(302, 'login.html?oauth_error=denied');
    const claims = await oauthExchange('apple', b.code, st.verifier);
    let name = '';
    try { if (b.user) { const u = JSON.parse(b.user); name = [u.name && u.name.firstName, u.name && u.name.lastName].filter(Boolean).join(' '); } } catch (e) {}
    const result = await oauthLoginOrCreate('apple', { email: claims.email, name, sub: claims.sub });
    return oauthFinish(res, result, st.next);
  } catch (e) { console.error('[oauth/apple]', e.message); res.redirect(302, 'login.html?oauth_error=failed'); }
});

app.post('/api/auth/login', strictLimiter, captchaGuard('login'), async (req, res) => {
  try {
    await identitySchemaReady;
    const { email, password } = req.body || {};
    if (!email || !password) {
      return res.status(400).json({ error: 'invalid_credentials' });
    }

    // 1. البحث عن المستخدم في MySQL (مصدر الحقيقة للهوية والحالة)
    const user = await dbGetUserByEmail(email);
    if (!user) {
      return res.status(401).json({ error: 'invalid_credentials' });
    }

    // 2. التحقق من كلمة المرور (مع ترقية الكلمات القديمة غير المشفّرة)
    const vr = verifyPassword(password, user.password);
    if (!vr.ok) {
      return res.status(401).json({ error: 'invalid_credentials' });
    }
    if (vr.legacy) {
      try { await pool.query('UPDATE users SET password = ? WHERE id = ?', [hashPassword(password), user.id]); }
      catch (e) { console.warn('[login] password upgrade failed:', e.message); }
    }

    // 3. الحسابات المحظورة ممنوعة من الدخول
    await maybeExpireTempBan(user);
    await maybeExpireFrozen(user);
    if (user.status === 'banned') {
      return res.status(403).json({ error: 'banned' });
    }

    // 4. خطوة OTP لتسجيل الدخول (تحقق ثنائي):
    //    بعد نجاح كلمة المرور نُرسِل رمزاً للبريد ولا نُصدِر التوكن
    //    إلا بعد التحقق من الرمز (/api/auth/login/verify-otp).
    //    رمز البريد إلزامي؛ لا يُسمح بتعطيله في هذا الإصدار.
    if (String(process.env.LOGIN_OTP || 'true') !== 'false') {
      // 4-أ. جهاز موثوق؟ إن أرسل العميل trustToken + deviceId صالحين
      //      لهذا المستخدم → نتجاوز OTP ونُصدِر التوكن مباشرة.
      const deviceId = String((req.body || {}).deviceId || '').slice(0, 64);
      const trustToken = String((req.body || {}).trustToken || '');
      // إن كان الحساب مطلوباً له فرض 2FA (حساب مستعاد) → لا نتجاوز OTP حتى مع جهاز موثوق.
      const force2fa = !!Number(user.force_2fa);
      if (!force2fa && deviceId && trustToken && DEVICE_ID_RE.test(deviceId) && verifyDeviceToken(trustToken, user.id, deviceId)) {
        try { await pool.query('UPDATE users SET last_seen = ? WHERE id = ?', [Date.now(), user.id]); } catch (e) {}
        const token = signUserToken(user.id);
        setSessionCookie(res, token); return res.json({ ok: true, token, status: user.status || 'pending', user: dbPublicUser(user), trusted: true });
      }

      /* لا يمكن إرسال رمز إذا لم يكن البريد مهيّأ على الخادم (503 mail_unavailable).
         في هذه الحالة نسمح بالدخول بكلمة المرور فقط حتى تُفعّل خدمة البريد،
         ثم يعود OTP تلقائياً. لإرجاع المنع الصارم: LOGIN_OTP_NO_MAIL=block */
      let mailReady = false;
      try { mailReady = mailReallyConfigured(); } catch (e) { mailReady = false; }
      const allowNoMail = String(process.env.LOGIN_OTP_NO_MAIL || 'skip').toLowerCase() !== 'block';
      if (!mailReady && allowNoMail) {
        try { await pool.query('UPDATE users SET last_seen = ? WHERE id = ?', [Date.now(), user.id]); } catch (e) {}
        const token = signUserToken(user.id);
        setSessionCookie(res, token);
        try {
          console.warn('[login] تم الدخول بكلمة المرور فقط (البريد غير مهيّأ — OTP متوقف مؤقتاً) userId=' + user.id);
        } catch (e) {}
        return res.json({ ok: true, token, status: user.status || 'pending', user: dbPublicUser(user), otpRequired: false, otpSkipped: 'mail_unconfigured' });
      }

      const emailNorm = String(user.email || '').trim().toLowerCase();
      // مقفول بعد 3 رموز فاشلة؟ → 24 ساعة انتظار
      const _lk = await loginGuard.lockedFor(emailNorm);
      if (_lk > 0) return res.status(429).json({ error: 'locked_24h', retryAfterSec: _lk });
      const issued = await loginOtps.issue(emailNorm, { uid: user.id });
      if (issued.locked) return res.status(429).json({ error: 'locked_24h', retryAfterSec: issued.retryAfterSec });
      const { code, expiresInSec } = issued;
      const devMode = isLocalOtpDevelopment(req);
      res.setHeader('Cache-Control', 'no-store');
      if (!devMode) {
        let sent = false;
        try { sent = await sendOtp({ to: user.email, code, purpose: 'login' }); } catch (e) { sent = false; }
        if (sent === false) {
          await loginOtps.clear(emailNorm);
          /* فشل إرسال البريد: لا نحبس صاحب المنصّة خارج حسابه.
             نسمح بالدخول بكلمة المرور (يمكن منعه بـ LOGIN_OTP_NO_MAIL=block). */
          if (allowNoMail) {
            try { await pool.query('UPDATE users SET last_seen = ? WHERE id = ?', [Date.now(), user.id]); } catch (e) {}
            const token = signUserToken(user.id);
            setSessionCookie(res, token);
            try { console.warn('[login] تعذّر إرسال رمز البريد → دخول بكلمة المرور فقط userId=' + user.id); } catch (e) {}
            return res.json({ ok: true, token, status: user.status || 'pending', user: dbPublicUser(user), otpRequired: false, otpSkipped: 'mail_send_failed' });
          }
          return res.status(503).json({ error: 'mail_unavailable' });
        }
      }
      return res.json({ ok: true, otpRequired: true, email: user.email || '',
        expiresInSec, devCode: devMode ? code : undefined });
    }

    // 5. (بدون OTP) نجاح الدخول: أصدر توكناً موقّعاً
    try { await pool.query('UPDATE users SET last_seen = ? WHERE id = ?', [Date.now(), user.id]); } catch (e) {}
    const token = signUserToken(user.id);
    setSessionCookie(res, token); res.json({ ok: true, token, status: user.status || 'pending', user: dbPublicUser(user) });
  } catch (err) {
    if ((err.code || '') === 'OTP_STORAGE_UNAVAILABLE') return res.status(503).json({ error: 'otp_storage_unavailable' });
    console.error('Login Error:', err);
    res.status(500).json({ error: 'Login failed' });
  }
});

// ---- تأكيد دخول برمز OTP ----
// الخطوة الثانية من تسجيل الدخول: يُرسِل العميل البريد + الرمز،
// وبعد التحقق الناجح يُصدَر التوكن (نفس شكل رد /api/auth/login).
app.post('/api/auth/login/verify-otp', strictLimiter, async (req, res) => {
  try {
    const email = String((req.body || {}).email || '').trim().toLowerCase();
    const code = String((req.body || {}).code || '').trim();
    if (!email) return res.status(400).json({ error: 'invalid_credentials' });
    // مقفول؟ ما منقبل ولا محاولة
    const _lk = await loginGuard.lockedFor(email);
    if (_lk > 0) return res.status(429).json({ error: 'locked_24h', retryAfterSec: _lk });

    const vr = await loginOtps.verify(email, code);
    if (!vr.ok) {
      // انتهت صلاحية الرمز (59 ثانية) → نطلب رمزاً جديداً بدون احتساب خطأ
      if (vr.error === 'otp_expired' || vr.error === 'otp_required') {
        return res.status(400).json({ error: 'otp_expired', triesLeft: 3, needNewCode: true });
      }
      // رمز خاطئ → نحسبها على الحساب
      const g = vr; // OTP consumption and account counters commit together.
      if (g.locked) {
        return res.status(429).json({ error: 'locked_24h', retryAfterSec: g.retryAfterSec, triesLeft: 0 });
      }
      return res.status(400).json({
        error: g.needNewCode ? 'otp_locked' : 'otp_invalid',
        triesLeft: g.triesLeft,
        codesLeft: g.codesLeft,
        needNewCode: !!g.needNewCode
      });
    }
    // Account counters were reset atomically with OTP consumption.

    const user = await dbGetUserByEmail(email);
    if (!user || String(vr.meta.uid) !== String(user.id)) return res.status(401).json({ error: 'invalid_credentials' });
    await maybeExpireTempBan(user);
    if (user.status === 'banned') return res.status(403).json({ error: 'banned' });

    try { await pool.query('UPDATE users SET last_seen = ? WHERE id = ?', [Date.now(), user.id]); } catch (e) {}
    const token = signUserToken(user.id);
    setSessionCookie(res, token);
    const resp = { ok: true, token, status: user.status || 'pending', user: dbPublicUser(user) };
    // تذكّر الجهاز: إن طلب العميل ذلك وأرسل deviceId صالحاً
    // نُصدِر trustToken يخزنه العميل لتجاوز OTP في المرات القادمة.
    const rememberDevice = !!(req.body || {}).rememberDevice;
    const deviceId = String((req.body || {}).deviceId || '').slice(0, 64);
    if (rememberDevice && DEVICE_ID_RE.test(deviceId)) {
      resp.trustToken = signDeviceToken(user.id, deviceId);
      resp.trustTtlDays = Math.round(TRUST_TTL_MS / 86400000);
    }
    res.json(resp);
  } catch (err) {
    if ((err.code || '') === 'OTP_STORAGE_UNAVAILABLE') return res.status(503).json({ error: 'otp_storage_unavailable' });
    console.error('Login OTP verify error:', err);
    res.status(500).json({ error: 'otp_verify_failed' });
  }
});

// ---- تسجيل الخروج: يبطل الجلسة النشطة ويمسح الكوكي ----
app.post('/api/auth/logout', async (req, res) => {
  try {
    const tok = verifyUserToken(bearer(req) || tokenFromRequest(req));
    if (tok && tok.id && sidAccepted(tok.id, tok.sid)) {
      try { revokeActiveSid(tok.id); } catch (e) {}
    }
  } catch (e) {}
  clearSessionCookie(res);
  res.json({ ok: true });
});

// ---- تثبيت كوكي الجلسة على التوكن الحالي ----
// تأكيد العمليات ببصمة الإصبع (طلب التحويل) يُصدر توكن جلسة جديد؛ هذا المسار
// يحدّث كوكي الصفحات (httpOnly) على نفس التوكن حتى ما تنطرد لتسجيل الدخول بعد التحويل.
app.post('/api/auth/session/cookie', requireUser, (req, res) => {
  try { setSessionCookie(res, bearer(req)); } catch (e) {}
  res.setHeader('Cache-Control', 'no-store');
  res.json({ ok: true });
});

// ---- إعادة إرسال رمز دخول جديد ----
app.post('/api/auth/login/resend-otp', strictLimiter, async (req, res) => {
  try {
    const email = String((req.body || {}).email || '').trim().toLowerCase();
    if (!email) return res.status(400).json({ error: 'invalid_credentials' });
    // لا نكشف هل البريد مسجّل أم لا (حماية من التعداد): نردّ ok دائماً
    const user = await dbGetUserByEmail(email);
    const devMode = isLocalOtpDevelopment(req);
    res.setHeader('Cache-Control', 'no-store');
    if (user) await maybeExpireTempBan(user);
    if (!user || user.status === 'banned') {
      return res.json({ ok: true, sent: true });
    }
    // Re-sending must not turn a password+OTP login into email-only login.
    const password = (req.body || {}).password;
    if (typeof password !== 'string' || !verifyPassword(password, user.password).ok)
      return res.status(401).json({ error: 'password_required', message: 'أعد تسجيل الدخول بكلمة المرور لإرسال رمز جديد.' });
    const _lk = await loginGuard.lockedFor(email);
    if (_lk > 0) return res.status(429).json({ error: 'locked_24h', retryAfterSec: _lk });
    const issued = await loginOtps.issue(email, { uid: user.id });
    if (issued.locked) return res.status(429).json({ error: 'locked_24h', retryAfterSec: issued.retryAfterSec });
    const { code, expiresInSec } = issued;
    if (!devMode) { try { const sent = await sendOtp({ to: user.email, code, purpose: 'login' }); if (sent === false) throw new Error('mail_unavailable'); } catch (e) { await loginOtps.clear(email); return res.status(503).json({ error: 'mail_unavailable' }); } }
    res.json({ ok: true, sent: true, expiresInSec, devCode: devMode ? code : undefined });
  } catch (err) {
    if ((err.code || '') === 'OTP_STORAGE_UNAVAILABLE') return res.status(503).json({ error: 'otp_storage_unavailable' });
    console.error('Login OTP resend error:', err);
    res.status(500).json({ error: 'otp_resend_failed' });
  }
});

// ---- Device passkeys: real WebAuthn registration and assertion verification ----
installPasskeyRoutes(app, { pool, strictLimiter, requireUser, dbGetUserById,
  maybeExpireTempBan, maybeExpireFrozen, signUserToken, setSessionCookie, dbPublicUser });

// ---- Who am I: return the CURRENT identity + approval status from the DB ----
// The client polls this to render the KYC badge. Without this route the front
// end fell through to static files, got HTML instead of JSON, silently failed,
// and kept showing the hard-coded "verified" badge — i.e. a brand-new account
// looked self-verified. Now it always reflects the real server-side status
// (defaulting to 'pending'), so no account appears verified without the admin.
app.get('/api/auth/me', requireUser, async (req, res) => {
  try {
    const dbu = await dbGetUserById(req.user.uid);
    if (!dbu) return res.status(401).json({ error: 'unauthorized' });
    res.json({ ok: true, status: dbu.status || 'pending', user: dbPublicUser(dbu),
      prefs: getPrefs(req.user.id) });
  } catch (err) {
    console.error('auth/me error:', err.message);
    res.status(500).json({ error: 'me_failed' });
  }
});

// ============================================================
//  إعدادات المستخدم (Settings): تفضيلات التنبيهات + تغيير البريد
// ============================================================

// قراءة تفضيلات المستخدم
app.get('/api/user/prefs', requireUser, (req, res) => {
  res.json({ ok: true, prefs: getPrefs(req.user.id) });
});
// بيانات المستخدم + أرصدته من المصدر الرسمي الوحيد (دفتر الخادم).
//  ملاحظة مهمة: كان هذا المسار يقرأ جدول wallets مباشرةً، وwallets مجرد
//  مرآة للعرض — فكانت الواجهة تُظهر رقماً والقاعدة تعرف رقماً آخر،
//  ومع الصفوف المكرّرة كان "آخر صف" هو الذي يفوز. الآن: مصدر واحد.
app.get('/api/user/me', requireUser, async (req, res) => {
  try {
    const dbu = await dbGetUserById(req.user.uid);
    if (!dbu) return res.status(404).json({ error: 'user_not_found' });
    let su = null;
    try { su = store.findUserById(String(req.user.id)); } catch (e) {}
    if (!su) { try { su = store.ensureUser(String(req.user.id), { uid: dbu.id, name: dbu.name, email: dbu.email, status: dbu.status }); } catch (e) {} }
    const balances = Object.assign({}, (su && su.balances) || {});
    let locked = {};
    try { locked = lockedBalances(req.user.id) || {}; } catch (e) {}
    const user = Object.assign({}, dbPublicUser(dbu), {
      balances,
      lockedBalances: locked,
    });
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, source: 'ledger', user, balances, lockedBalances: locked,
      balancesUsd: +(valueUsd(balances)).toFixed(2) });
  } catch (err) {
    console.error('user/me error:', err && err.message);
    res.status(500).json({ error: 'me_failed' });
  }
});
// تحديث تفضيلات التنبيهات (حالياً: emailAlerts)
app.post('/api/user/prefs', requireUser, (req, res) => {
  const body = req.body || {};
  const patch = {};
  if (Object.prototype.hasOwnProperty.call(body, 'emailAlerts')) patch.emailAlerts = !!body.emailAlerts;
  const prefs = setPrefs(req.user.id, patch);
  try {
    logOps(req, { category: 'account', kind: 'prefs_update', status: 'ok',
      detail: 'تحديث تفضيلات التنبيهات', meta: prefs });
  } catch (e) {}
  res.json({ ok: true, prefs });
});

// خطوة 1 من تغيير البريد: التحقق من كلمة المرور + إرسال رمز للبريد الجديد
// لا يُغيّر شيئاً حتى يُتحقّق من الرمز في الخطوة 2 (لإثبات ملكية البريد الجديد).
app.post('/api/auth/change-email', strictLimiter, requireUser, async (req, res) => {
  try {
    const body = req.body || {};
    const newEmail = String(body.newEmail || '').trim().toLowerCase();
    const password = String(body.password || '');
    // تحقق شكلي بسيط من البريد
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(newEmail) || newEmail.length > 160) {
      return res.status(400).json({ error: 'bad_email' });
    }
    if (!password) return res.status(400).json({ error: 'password_required' });

    // 1) تحقّق من كلمة المرور الحالية (من مصدر الحقيقة MySQL)
    const dbu = await dbGetUserById(req.user.uid);
    if (!dbu) return res.status(401).json({ error: 'unauthorized' });
    const vr = verifyPassword(password, dbu.password);
    if (!vr.ok) {
      logSecurity(req, { kind: 'change_email_bad_password', severity: 'warning',
        detail: 'محاولة تغيير بريد بكلمة مرور خاطئة' });
      return res.status(401).json({ error: 'invalid_password' });
    }

    // 2) البريد الجديد لا يساوي الحالي، وغير مستخدم من حساب آخر
    if (newEmail === String(dbu.email || '').trim().toLowerCase()) {
      return res.status(400).json({ error: 'same_email' });
    }
    const taken = await dbGetUserByEmail(newEmail);
    if (taken && String(taken.id) !== String(dbu.id)) {
      return res.status(409).json({ error: 'email_exists' });
    }

    // 3) أصدِر رمزاً مرتبطاً بالمستخدم والبريد الجديد، وأرسِله للبريد الجديد
    const { code, expiresInSec } = emailChangeOtps.issue(req.user.id, { newEmail });
    try { const sent = await sendEmailChangeOtp({ to: newEmail, code }); if (sent === false) throw new Error('mail_unavailable'); } catch (e) { emailChangeOtps.clear(req.user.id); return res.status(503).json({ error: 'mail_unavailable' }); }
    const devMode = false; // Never return an OTP to an unauthenticated/browser client.
    res.json({ ok: true, otpRequired: true, newEmail, expiresInSec,
      devCode: devMode ? code : undefined });
  } catch (err) {
    console.error('change-email error:', err.message);
    res.status(500).json({ error: 'change_email_failed' });
  }
});

// خطوة 2 من تغيير البريد: التحقق من الرمز ثم تطبيق التغيير
app.post('/api/auth/change-email/verify', strictLimiter, requireUser, async (req, res) => {
  try {
    const code = String((req.body || {}).code || '').trim();
    const vr = emailChangeOtps.verify(req.user.id, code);
    if (!vr.ok) return res.status(400).json({ error: vr.error });
    const newEmail = String((vr.meta && vr.meta.newEmail) || '').trim().toLowerCase();
    if (!newEmail) return res.status(400).json({ error: 'otp_expired' });

    // تأكد مرة أخيرة أن البريد ما زال متاحاً
    const taken = await dbGetUserByEmail(newEmail);
    if (taken && String(taken.id) !== String(req.user.uid)) {
      return res.status(409).json({ error: 'email_exists' });
    }
    // حدّث MySQL (مصدر الحقيقة) ثم الدفتر الموحّد
    await pool.query('UPDATE users SET email = ? WHERE id = ?', [newEmail, req.user.uid]);
    try { store.updateUser(req.user.id, { email: newEmail }); } catch (e) {}
    try {
      logOps(req, { category: 'account', kind: 'email_changed', status: 'ok',
        detail: 'تغيير البريد الإلكتروني (بعد تأكيد الرمز)',
        meta: { newEmail } });
    } catch (e) {}
    const u = await dbGetUserById(req.user.uid);
    res.json({ ok: true, user: dbPublicUser(u) });
  } catch (err) {
    console.error('change-email verify error:', err.message);
    res.status(500).json({ error: 'change_email_verify_failed' });
  }
});


// ---- Re-verify (user resubmits identity document after a rejection) ----
// A logged-in user uploads a new document; their account goes back to
// 'pending' for another admin review. Carries a base64 image, so this route
// also gets the larger JSON body limit (see the body-parser switch above).
app.post('/api/auth/reverify', strictLimiter, requireUser, async (req, res) => {
  try {
    const { idDocType, idImage } = req.body || {};
    if (!ID_DOC_TYPES.has(String(idDocType || ''))) return res.status(400).json({ error: 'bad_id_type' });
    const img = await validIdImage(idImage);
    if (!img) return res.status(400).json({ error: 'bad_id_image' });
    // احفظ الوثيقة الجديدة وأعد الحساب لـ pending لمراجعة الأدمن
    await pool.query(
      'INSERT INTO id_documents (user_id, doc_type, image) VALUES (?, ?, ?) ' +
      'ON DUPLICATE KEY UPDATE doc_type = VALUES(doc_type), image = VALUES(image), created_at = CURRENT_TIMESTAMP',
      [req.user.uid, String(idDocType), img]);
    await pool.query('UPDATE users SET status = ?, reject_reason = NULL WHERE id = ?', ['pending', req.user.uid]);
    try { store.setIdDoc(req.user.id, idDocType, img); } catch (e) {}
    try {
      logOps(req, { category: 'kyc', kind: 'kyc_resubmitted', status: 'pending',
        detail: 'إعادة رفع وثيقة هوية (' + String(idDocType) + ') — بانتظار المراجعة',
        meta: { idDocType: String(idDocType) } });
    } catch (e) {}
    const u = await dbGetUserById(req.user.uid);
    res.json({ ok: true, status: 'pending', user: dbPublicUser(u) });
  } catch (err) {
    console.error('Reverify Error:', err);
    res.status(500).json({ error: 'reverify_failed' });
  }
});

// ---- Self-service: permanently delete own account (password-verified) ----
app.post('/api/account/delete', strictLimiter, requireUser, async (req, res) => {
  try {
    const password = String((req.body || {}).password || '');
    if (!password) return res.status(400).json({ error: 'password_required' });

    // 1) تحقّق من كلمة المرور من مصدر الحقيقة MySQL
    const dbu = await dbGetUserById(req.user.uid);
    if (!dbu) return res.status(401).json({ error: 'unauthorized' });
    const vr = verifyPassword(password, dbu.password);
    if (!vr.ok) {
      logSecurity(req, { kind: 'account_delete_bad_password', severity: 'warning',
        detail: 'محاولة حذف حساب بكلمة مرور خاطئة' });
      return res.status(401).json({ error: 'invalid_password' });
    }

    // 2) احذف كل بيانات المستخدم (نفس نمط حذف الأدمن)
    await pool.query('DELETE FROM id_documents WHERE user_id = ?', [dbu.id]);
    await pool.query('DELETE FROM wallets WHERE user_id = ?', [dbu.id]);
    _walletDirty.delete(String(dbu.id));
    const [r] = await pool.query('DELETE FROM users WHERE id = ?', [dbu.id]);
    try { store.deleteUser && store.deleteUser(String(dbu.id)); } catch (e) {}
    try {
      logSecurity(req, { kind: 'account_deleted', severity: 'warning',
        detail: 'حذف المستخدم لحسابه نهائياً' });
    } catch (e) {}
    res.json({ ok: !!r.affectedRows });
  } catch (err) {
    console.error('self delete error:', err.message);
    res.status(500).json({ error: 'delete_failed' });
  }
});

// ---- Live presence heartbeat (user side) ----
// IMPORTANT: this endpoint NO LONGER overwrites balances. Earlier it accepted
// the client's full wallet and REPLACED the server balances, which let a stale
// or empty local wallet wipe real balances (including admin credits). Balances
// are now server-authoritative: admin credits (addDeposit), transfers
// (debit/credit) and trades (applyDeltas) mutate them. This route only marks
// the account as recently active so the admin "online" flag stays accurate
// while the user is simply browsing. It returns the authoritative balances so
// the client can mirror them.
app.get('/api/wallet/presence',strictLimiter,requireUser,(req,res)=>{res.setHeader('Cache-Control','no-store');res.json({ok:true});});
app.post('/api/wallet/sync', requireUser, (req, res) => {
  store.touchSeen(req.user.id);
  res.json({ ok: true, balances: req.user.balances || {} });
});

// ============================================================
//  حماية أرصدة الـAPI (Balance Integrity Guard)
// ------------------------------------------------------------
//  كان /api/wallet/apply يأخذ الفروق من المتصفّح مباشرةً. أي شخص يعرف
//  الرابط ويملك توكنه الخاص يستطيع إرسال {deltas:{USDT:999999}} فيزيد
//  رصيده بلا مقابل. الحارس هنا يفحص كل طلب قبل تنفيذه:
//   1) القيم أرقام حقيقية محدودة (لا NaN/Infinity/سلاسل).
//   2) لا عملة مجهولة الحروف، ولا مبلغ يتجاوز سقف العملية الواحدة.
//   3) لا زيادة مجانية: أي زيادة في الرصيد يجب أن يقابلها مصدر مشروع
//      (تسوية صفقة مُنفَّذة، إغلاق مركز، ربح عقود) — والزيادة المباشرة
//      من متصفّح المستخدم مرفوضة وتُسجَّل أمنياً.
//   4) الخصم الذي يتجاوز الرصيد مرفوض (لا رصيد سالب).
//  كل رفض يُكتب في سجل الأمان + سجل تدقيق الأرصدة.
// ============================================================
const BAL_MAX_STEP = Number(process.env.BAL_MAX_STEP || 1e9);   // سقف مبلغ واحد بالطلب
const BAL_MAX_KEYS = 24;                                          // سقف عدد العملات بالطلب
const BAL_EPS = 1e-9;
const BAL_CUR_RE = /^[A-Z0-9]{2,12}$/;

function sanitizeDeltas(raw) {
  const out = {}; const bad = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { out, bad: ['*'] };
  const keys = Object.keys(raw);
  if (keys.length > BAL_MAX_KEYS) return { out, bad: ['too_many_keys'] };
  for (const k0 of keys) {
    const cur = String(k0).toUpperCase().trim();
    const v = raw[k0];
    if (!BAL_CUR_RE.test(cur)) { bad.push(k0); continue; }
    if (typeof v === 'string' || typeof v === 'boolean' || v === null) { bad.push(k0); continue; }
    const n = Number(v);
    if (!isFinite(n) || Number.isNaN(n)) { bad.push(k0); continue; }
    if (Math.abs(n) > BAL_MAX_STEP) { bad.push(k0 + ':too_large'); continue; }
    // تنظيف الضجيج الرقمي (0.1+0.2) وتجاهل الفروق التافهة
    const r = Math.round(n * 1e10) / 1e10;
    if (Math.abs(r) < BAL_EPS) continue;
    out[cur] = (out[cur] || 0) + r;
  }
  return { out, bad };
}

// سقف يومي للزيادة الكلية من مسار التداول (يمنع «زرع» مبالغ كبيرة تدريجياً).
// يُحسب من سجل تدقيق الأرصدة في الذاكرة (بلا كتابة إضافية على القاعدة).
const BAL_DAILY_CREDIT_CAP = Number(process.env.BAL_DAILY_CREDIT_CAP || 5e5);
function creditedToday(userId) {
  try {
    const since = Date.now() - 24 * 3600 * 1000;
    let sum = 0;
    for (const e of balAudit.entries) {
      if (e.userId !== String(userId)) continue;
      if (e.at < since) break;                       // السجل مرتّب من الأحدث
      if (e.delta > 0) sum += e.delta;
    }
    return sum;
  } catch (e) { return 0; }
}

// هل الطلب قادم من صفحة تداول معروفة (لا من سكربت خارجي)؟
// فحص خفيف: يقبل فقط مسارات /trading.html أو /futures.html كمرجع،
// وإلا يُسجَّل كتحذير (لا يُرفض) حتى لا نعطّل أي مسار شرعي.
function referringPage(req) {
  try {
    const r = String((req.headers && (req.headers.referer || req.headers.referrer)) || '');
    if (!r) return '';
    const u = new URL(r);
    return u.pathname || '';
  } catch (e) { return ''; }
}

// المشغّل الموحّد: يُستدعى من كل مسار يعدّل أرصدة المتصفّح.
// يُرجع {ok:true, deltas} أو {ok:false, status, error} مع التسجيل.
function guardBalanceRequest(req, rawDeltas, opts) {
  const o = opts || {};
  const label = o.label || 'wallet';
  // A client cannot prove a fill or settlement by sending balance deltas.
  // Only the server-side order/convert engines may mutate these balances.
  return { ok: false, status: 409, error: 'server_settlement_required' };

  const res = { ok: false, status: 400, error: 'bad_request' };

  const { out, bad } = sanitizeDeltas(rawDeltas);
  if (bad.length) {
    logSecurity(req, {
      kind: 'balance_bad_payload', severity: 'warning',
      detail: 'طلب تعديل رصيد بقيم غير صالحة (' + label + '): ' + bad.join(', '),
      meta: { label, raw: rawDeltas },
    });
    res.error = 'invalid_delta';
    return res;
  }
  const keys = Object.keys(out);
  if (!keys.length) { res.error = 'empty_delta'; return res; }

  // الخصم يجب ألا يتجاوز المتاح (فحص مبكر؛ الطبقة النهائية داخل store)
  const bal = (req.user && req.user.balances) || {};
  let creditSum = 0;
  for (const cur of keys) {
    const d = out[cur];
    if (d >= 0) { creditSum += d; continue; }
    const have = Number(bal[cur]) || 0;
    if (have + d < -BAL_EPS) {
      logSecurity(req, {
        kind: 'balance_overspend_' + label, severity: 'critical',
        detail: 'محاولة خصم يتجاوز الرصيد المتاح عبر ' + label,
        meta: { cur, delta: d, have },
      });
      res.error = 'insufficient_balance';
      return res;
    }
  }

  if (creditSum > 0) {
    const today = creditedToday(req.user && req.user.id);
    if (today + creditSum > BAL_DAILY_CREDIT_CAP) {
      logSecurity(req, {
        kind: 'balance_daily_cap_' + label, severity: 'critical',
        detail: 'تجاوز السقف اليومي للزيادة (' + label + ')',
        meta: { creditSum, today, cap: BAL_DAILY_CREDIT_CAP },
      });
      res.error = 'daily_limit_exceeded';
      return res;
    }
    const from = referringPage(req);
    if (!from || !/(trading|futures)/i.test(from)) {
      // زيادة بلا سياق تداول معروف → نحفظ أثراً للتدقيق (ولا نرفض كي لا نعطّل مساراً شرعياً)
      logSecurity(req, {
        kind: 'balance_credit_unusual_' + label, severity: 'warning',
        detail: 'زيادة رصيد من مسار غير معتاد (' + (from || 'بلا مرجع') + ')',
        meta: { keys, creditSum },
      });
    }
  }

  res.ok = true; res.deltas = out;
  return res;
}

// ---- Apply a trade delta (server is the source of truth) ----
// The client sends signed per-currency changes for an executed trade/fill/
// cancel, e.g. { deltas: { USDT: -50.25, BTC: 0.001 } }. The server applies
// them additively and atomically and returns the new balances. Rejected with
// 400 if any balance would go negative. This keeps balances consistent with
// admin credits that may have arrived concurrently (they are preserved).
app.post('/api/wallet/apply', requireUser, (req, res) => {
  // ═══ حارس سلامة الأرصدة ═══
  // القيم تُفحص وتُنظّف قبل أي تطبيق: لا NaN/∞، لا سقف يتجاوز الحد،
  // لا خصم فوق الرصيد، لا زيادة تتجاوز السقف اليومي.
  const g = guardBalanceRequest(req, (req.body || {}).deltas, { label: 'spot_apply' });
  if (!g.ok) return res.status(g.status).json({ error: g.error });
  const deltas = g.deltas;
  const u = store.applyDeltas(req.user.id, deltas);
  if (!u) {
    logSecurity(req, { kind: 'below_zero_apply', severity: 'critical', detail: 'محاولة خصم تتجاوز الرصيد المتاح (خلق مال — رُفضت) عبر /api/wallet/apply', meta: { deltas, balances: req.user.balances || {} } });
    return res.status(400).json({ error: 'insufficient_balance' });
  }
  // Guard against draining funds that are LOCKED by open orders. If any
  // resulting balance drops below what open orders still hold, undo and reject.
  const lk = lockedBalances(req.user.id);
  for (const c in lk) {
    if ((Number((u.balances || {})[c]) || 0) + 1e-9 < lk[c]) {
      // revert the just-applied deltas
      const undo = {};
      for (const k in deltas) undo[k] = -Number(deltas[k]);
      store.applyDeltas(req.user.id, undo);
      logSecurity(req, { kind: 'spend_locked', severity: 'critical', detail: 'محاولة التصرّف برصيد محجوز لأمر مفتوح (رُفضت)', meta: { deltas, locked: lk } });
      return res.status(400).json({ error: 'insufficient_balance' });
    }
  }
  res.json({ ok: true, balances: u.balances || {}, locked: lk });
});

// ---- Record a trading fee into the platform commission account ----
// Called by the trading / futures pages right after a trade executes. The fee
// has ALREADY been deducted from the user's balance (via /api/wallet/apply or
// the local wallet); this endpoint only moves that amount into the platform's
// commission ledger so the admin panel can show total revenue separately from
// user funds. DEMO NOTE: the client reports the amount, so in production you
// should compute the fee server-side (inside /api/wallet/apply) instead of
// trusting the client.
app.post('/api/wallet/fee', requireUser, (req, res) => {
  const { amount, currency, source } = req.body || {};
  const total = recordCommission({
    amount, currency, userId: req.user.id, userName: req.user.name || '', source,
  });
  if (total == null) {
    logSecurity(req, { kind: 'bad_fee', severity: 'warning', detail: 'رسوم مُبلّغة من المتصفّح غير صالحة', meta: { amount, currency } });
    return res.status(400).json({ error: 'bad_fee' });
  }
  res.json({ ok: true, total });
});

// ============================================================
//  SERVER-SIDE LIMIT ORDER BOOK (pending orders)
// ------------------------------------------------------------
//  Pending limit orders now live HERE on the server, keyed per
//  user, NOT in the browser. This fixes two classes of bugs:
//   (1) orders leaking across accounts on a shared browser, and
//   (2) money created from nothing when cancelling an order that
//       was never actually deducted.
//  Rules enforced on the server:
//   - placing a pending order deducts NOTHING,
//   - cancelling refunds NOTHING,
//   - only on execution do we deduct + convert + take the fee,
//     atomically through store.applyDeltas (which rejects any
//     balance going below zero), so money can NEVER be created.
//  The trade fee is computed HERE on the server (not reported by
//  the client), so it cannot be tampered with.
// ============================================================
const SPOT_FEE_RATE = 0.002; // عمولة ثابتة 0.20% على كل عملية تداول فوري (شراء وبيع)
const ORDERS_FILE = join(__dirname, 'data', 'apex-orders.json');
function loadOrders() {
  try {
    if (existsSync(ORDERS_FILE)) {
      const d = JSON.parse(readFileSync(ORDERS_FILE, 'utf8'));
      if (Array.isArray(d)) return d;
      if (d && Array.isArray(d.orders)) return d.orders;
    }
  } catch (e) { /* ignore corrupt / missing file */ }
  return [];
}
let orders = loadOrders();
function saveOrders() {
  try {
    mkdirSync(dirname(ORDERS_FILE), { recursive: true });
    writeFileSync(ORDERS_FILE, JSON.stringify(orders));
  } catch (e) { console.warn('[orders] save failed:', e.message); }
}

// ---- تنبيهات الأدمن الفورية عند تنفيذ الأوامر المعلّقة ----
// سجل خفيف يُظهِر في لوحة الإدارة شارة + إشعاراً فورياً لحظة تنفيذ/إلغاء أي أمر.
const ORDER_ALERTS_FILE = join(__dirname, 'data', 'apex-orderalerts.json');
function loadOrderAlerts() {
  try {
    if (existsSync(ORDER_ALERTS_FILE)) {
      const d = JSON.parse(readFileSync(ORDER_ALERTS_FILE, 'utf8'));
      if (d && Array.isArray(d.items)) return d;
    }
  } catch (e) {}
  return { items: [], lastReadAt: 0 };
}
let orderAlerts = loadOrderAlerts();
function saveOrderAlerts() {
  try {
    mkdirSync(dirname(ORDER_ALERTS_FILE), { recursive: true });
    writeFileSync(ORDER_ALERTS_FILE, JSON.stringify(orderAlerts));
  } catch (e) {}
}
function pushOrderAlert(a) {
  orderAlerts.items.unshift({
    id: 'a_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7),
    at: Date.now(), read: false, kind: a.kind || 'fill',
    userName: a.userName || '', userEmail: a.userEmail || '', uid: a.uid || '',
    sym: a.sym || '', base: a.base || '', quote: a.quote || '', side: a.side || '',
    qty: Number(a.qty) || 0, price: Number(a.price) || 0, notional: Number(a.notional) || 0,
    status: a.status || 'filled', note: a.note || '',
  });
  if (orderAlerts.items.length > 300) orderAlerts.items = orderAlerts.items.slice(0, 300);
  saveOrderAlerts();
}

// ============================================================
//  تنبيهات الأدمن الفورية (سحب كبير / أحداث حساسة)
//  مخزن دائم منفصل عن تنبيهات الأوامر، يغذّي جرس الإشعارات في اللوحة.
// ============================================================
const ADMIN_ALERTS_FILE = join(__dirname, 'data', 'apex-adminalerts.json');
function loadAdminAlerts() {
  try {
    if (existsSync(ADMIN_ALERTS_FILE)) {
      const d = JSON.parse(readFileSync(ADMIN_ALERTS_FILE, 'utf8'));
      if (d && Array.isArray(d.items)) return d;
    }
  } catch (e) {}
  return { items: [], lastReadAt: 0 };
}
let adminAlerts = loadAdminAlerts();
function saveAdminAlerts() {
  try {
    mkdirSync(dirname(ADMIN_ALERTS_FILE), { recursive: true });
    writeFileSync(ADMIN_ALERTS_FILE, JSON.stringify(adminAlerts));
  } catch (e) {}
}
// عتبة السحب الكبير بالدولار (قابلة للضبط عبر متغيّر البيئة)
const LARGE_WITHDRAW_USD = Number(process.env.LARGE_WITHDRAW_USD) || 1000;
function pushAdminAlert(a) {
  adminAlerts.items.unshift({
    id: 'al_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7),
    at: Date.now(), read: false, kind: a.kind || 'info',
    severity: a.severity || 'warning',
    title: a.title || '', body: a.body || '',
    userId: a.userId || '', userName: a.userName || '', userEmail: a.userEmail || '',
    amount: Number(a.amount) || 0, currency: a.currency || '', usd: Number(a.usd) || 0,
    meta: a.meta || null,
  });
  if (adminAlerts.items.length > 500) adminAlerts.items = adminAlerts.items.slice(0, 500);
  saveAdminAlerts();
}
const CCY_RE = /^[A-Z0-9]{2,12}$/;
function newOrderId() {
  return 'o_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
}
function publicOrder(o) {
  return {
    id: o.id, sym: o.sym, b: o.base, qc: o.quote, side: o.side,
    p: o.price, q: o.qty, status: o.status, t: o.createdAt,
    type: o.type || 'limit', tp: o.tp || 0, sl: o.sl || 0,
  };
}

// ---- LOCKED (held) balances -------------------------------------------
// A pending order does NOT remove money from the wallet. Instead the amount
// stays in the balance but is "locked": it still shows in the wallet total,
// yet it cannot be spent anywhere until the order is filled or cancelled.
// We derive the locked amount per currency from the reserves of all OPEN
// orders (the single source of truth), so nothing can drift out of sync.
function lockedBalances(userId) {
  const out = {};
  const uidS = String(userId);
  for (const o of orders) {
    if (String(o.userId) !== uidS || o.status !== 'open') continue;
    if (!o.reserve || !(o.reserve.amount > 0)) continue;
    const c = o.reserve.ccy;
    out[c] = +(((out[c] || 0) + o.reserve.amount)).toFixed(8);
  }
  // حجوزات بوتات الشبكة الفورية (تبقى في الرصيد الإجمالي لكن لا تُصرف من أي مكان آخر)
  try { const gl = gridLockedBalances(uidS); for (const c in gl) out[c] = +(((out[c] || 0) + gl[c])).toFixed(8); } catch (e) {}
  return out;
}
// Spendable balance = wallet balance - locked (held by open orders).
function availableBalance(userId, ccy, locked) {
  const u = store.findUserById(String(userId));
  const bal = Number((u && u.balances || {})[ccy]) || 0;
  const lk = (locked || lockedBalances(userId))[ccy] || 0;
  return bal - lk;
}

// Place a pending order. The funds are LOCKED, not withdrawn:
//  - limit buy : locks quote = price*qty*(1+fee)
//  - limit sell / TP-SL : locks base = qty
// The money STAYS in the wallet balance (still shown in the total), it just
// becomes un-spendable until the order fills or is cancelled. We never debit
// here; we only verify that enough SPENDABLE balance (balance - already
// locked) exists, then record the lock on the order. On fill the money is
// finally moved; on cancel the lock simply disappears. Nothing is ever
// created from nothing. type='tpsl' is a conditional SELL watched by the
// matching loop and triggered by tp (take-profit) / sl (stop-loss).
app.post('/api/orders', requireUser, async (req, res) => {
  const b = req.body || {};
  const sym = String(b.sym || '').toUpperCase();
  const base = String(b.base || '').toUpperCase();
  const quote = String(b.quote || 'USDT').toUpperCase();
  let side = b.side === 'sell' ? 'sell' : 'buy';
  const type = b.type === 'tpsl' ? 'tpsl' : 'limit';
  const price = Number(b.price);
  const qty = Number(b.qty);
  const tp = Number(b.tp) || 0;
  const sl = Number(b.sl) || 0;
  if (!VALID_SYMBOL.test(sym)) return res.status(400).json({ error: 'bad_symbol' });
  if (!CCY_RE.test(base) || !CCY_RE.test(quote)) return res.status(400).json({ error: 'bad_currency' });
  if (sym !== base + quote) return res.status(400).json({ error: 'symbol_mismatch' });
  if(sym!=='APXUSDT'){
    try{const meta=await bproxy.get('/api/v3/exchangeInfo',{symbol:sym},3600000);const pair=(meta.symbols||[]).find(x=>x.symbol===sym);
      if(!pair||pair.status!=='TRADING'||pair.isSpotTradingAllowed===false||pair.baseAsset!==base||pair.quoteAsset!==quote)return res.status(400).json({error:'unsupported_pair'});
    }catch(_){return res.status(503).json({error:'pair_validation_unavailable'});}
  }
  if (!(qty > 0) || !isFinite(qty)) return res.status(400).json({ error: 'bad_qty' });
  if (type === 'tpsl') {
    side = 'sell'; // TP/SL always protects a held base position by selling
    if (!((tp > 0) || (sl > 0))) return res.status(400).json({ error: 'bad_trigger' });
    try { await requireFreshMarketSymbols([sym]); } catch (_) { return res.status(503).json({error:'price_unavailable'}); }
    const refPx = freshPriceOf(sym) || 0;
    if (refPx > 0 && refPx * qty > 1e12) return res.status(400).json({ error: 'too_large' });
  } else {
    if (!(price > 0) || !isFinite(price)) return res.status(400).json({ error: 'bad_price' });
    if (price * qty > 1e12) return res.status(400).json({ error: 'too_large' }); // anti-abuse cap
  }
  const openMine = orders.filter((o) => o.userId === req.user.id && o.status === 'open');
  if (openMine.length >= 100) return res.status(400).json({ error: 'too_many_open_orders' });

  // ---- LOCK (hold) the funds WITHOUT withdrawing them ----
  let reserve;
  if (type === 'limit' && side === 'buy') {
    const hold = price * qty * (1 + SPOT_FEE_RATE);
    reserve = { ccy: quote, amount: +hold.toFixed(8) };
  } else {
    reserve = { ccy: base, amount: +qty.toFixed(8) };
  }
  // Spendable = balance - already-locked. Must cover this new lock.
  const avail = availableBalance(req.user.id, reserve.ccy);
  if (avail + 1e-9 < reserve.amount) {
    logSecurity(req, { kind: 'lock_below_available', severity: 'warning', detail: '\u0645\u062d\u0627\u0648\u0644\u0629 \u062d\u062c\u0632 \u0645\u0628\u0644\u063a \u064a\u062a\u062c\u0627\u0648\u0632 \u0627\u0644\u0631\u0635\u064a\u062f \u0627\u0644\u0645\u062a\u0627\u062d (\u0631\u064f\u0641\u0636\u062a)', meta: { sym, side, type, qty, price, reserve, avail } });
    return res.status(400).json({ error: 'insufficient_balance' });
  }
  const order = {
    id: newOrderId(), userId: req.user.id, sym, base, quote, side,
    price: type === 'limit' ? price : 0, qty, status: 'open',
    createdAt: Date.now(), filledAt: 0, type, tp, sl, reserve,
  };
  orders.unshift(order);
  saveOrders();
  const u = store.findUserById(req.user.id) || {};
  res.json({ ok: true, order: publicOrder(order), balances: u.balances || {}, locked: lockedBalances(req.user.id) });
});

// List MY open orders.
app.get('/api/orders', requireUser, (req, res) => {
  const mine = orders
    .filter((o) => o.userId === req.user.id && o.status === 'open')
    .map(publicOrder);
  res.json({ ok: true, orders: mine });
});

// Cancel one of MY open orders. The lock simply disappears (nothing was
// withdrawn), so the full amount becomes spendable again instantly.
app.post('/api/orders/:id/cancel', requireUser, (req, res) => {
  const id = String(req.params.id);
  const o = orders.find((x) => x.id === id && x.userId === req.user.id);
  if (!o) return res.status(404).json({ error: 'not_found' });
  if (o.status !== 'open') return res.status(400).json({ error: 'not_open' });
  o.status = 'canceled';
  o.canceledAt = Date.now();
  saveOrders();
  const u = store.findUserById(req.user.id) || {};
  res.json({ ok: true, balances: u.balances || {}, locked: lockedBalances(req.user.id) });
});

// ---- Market order: executes IMMEDIATELY on the server ----
// Unlike a pending limit order, a market order fills right now at OUR current
// server-side price. Everything money-related happens HERE on the server:
//   - the fill price comes from OUR price cache (priceOf), never the client,
//   - the fee is computed server-side (SPOT_FEE_RATE) -> tamper-proof,
//   - deduct + convert + fee are applied atomically via store.applyDeltas,
//     which REJECTS any balance going below zero (money can't be created).
// The client sends only { sym, base, quote, side, qty }; it does NOT get to
// pick the price or the fee. Returns the executed fill + authoritative balances.
app.post('/api/orders/market', requireUser, async (req, res) => {
  const b = req.body || {};
  const sym = String(b.sym || '').toUpperCase();
  if(sym==='APXUSDT'){
    if(String(b.base||'').toUpperCase()!=='APX'||String(b.quote||'USDT').toUpperCase()!=='USDT')return res.status(400).json({ok:false,error:'symbol_mismatch'});
    try{return res.json(await apxSettlement.execute(req.user,{side:b.side,qty:b.qty,requestKey:b.requestKey}));}
    catch(e){return walletFinancialError(res,e);}
  }
  const base = String(b.base || '').toUpperCase();
  const quote = String(b.quote || 'USDT').toUpperCase();
  const side = b.side === 'sell' ? 'sell' : 'buy';
  const qty = Number(b.qty);
  if (!VALID_SYMBOL.test(sym)) return res.status(400).json({ error: 'bad_symbol' });
  if (!CCY_RE.test(base) || !CCY_RE.test(quote)) return res.status(400).json({ error: 'bad_currency' });
  if (sym !== base + quote) {
    logSecurity(req, { kind: 'symbol_mismatch', severity: 'warning', detail: 'طلب أمر سوق بزوج لا يطابق العملة الأساس/المقتبسة', meta: { sym, base, quote } });
    return res.status(400).json({ error: 'symbol_mismatch' });
  }
  if(sym!=='APXUSDT'){
    try{const meta=await bproxy.get('/api/v3/exchangeInfo',{symbol:sym},3600000);const pair=(meta.symbols||[]).find(x=>x.symbol===sym);
      if(!pair||pair.status!=='TRADING'||pair.isSpotTradingAllowed===false||pair.baseAsset!==base||pair.quoteAsset!==quote)return res.status(400).json({error:'unsupported_pair'});
    }catch(_){return res.status(503).json({error:'pair_validation_unavailable'});}
  }
  if (!(qty > 0) || !isFinite(qty)) return res.status(400).json({ error: 'bad_qty' });
  try { await requireFreshMarketSymbols([sym]); } catch (_) { return res.status(503).json({error:'price_unavailable'}); }
  const px = freshPriceOf(sym); // OUR price, not the client's
  if (!(px > 0)) return res.status(503).json({ error: 'no_price' });
  const val = px * qty;
  if (val > 1e12) {
    logSecurity(req, { kind: 'oversize_order', severity: 'warning', detail: 'محاولة أمر سوق بقيمة تتجاوز الحد الأقصى (منع إساءة)', meta: { sym, qty, px, val } });
    return res.status(400).json({ error: 'too_large' }); // anti-abuse cap
  }
  const fee = val * SPOT_FEE_RATE; // fee computed server-side
  // A market order may only spend what is SPENDABLE (balance - locked by open
  // orders). This prevents a market trade from eating funds that are held for
  // a pending/TP-SL order.
  const spendCcy = side === 'buy' ? quote : base;
  const spendAmt = side === 'buy' ? (val + fee) : qty;
  if (availableBalance(req.user.id, spendCcy) + 1e-9 < spendAmt) {
    logSecurity(req, { kind: 'market_over_available', severity: 'warning', detail: '\u0645\u062d\u0627\u0648\u0644\u0629 \u0623\u0645\u0631 \u0633\u0648\u0642 \u064a\u062a\u062c\u0627\u0648\u0632 \u0627\u0644\u0631\u0635\u064a\u062f \u0627\u0644\u0645\u062a\u0627\u062d (\u062c\u0632\u0621 \u0645\u062d\u062c\u0648\u0632 \u0644\u0623\u0645\u0631 \u0622\u062e\u0631)', meta: { sym, side, qty, px, spendCcy, spendAmt } });
    return res.status(400).json({ error: 'insufficient_balance' });
  }
  const deltas = side === 'buy'
    ? { [quote]: -(val + fee), [base]: qty }
    : { [base]: -qty, [quote]: (val - fee) };
  const u = store.applyDeltas(req.user.id, deltas);
  if (!u) {
    logSecurity(req, { kind: 'below_zero_market', severity: 'critical', detail: 'محاولة تنفيذ أمر سوق بقيمة تتجاوز الرصيد (خلق مال — رُفضت)', meta: { sym, side, qty, px, val, fee } });
    return res.status(400).json({ error: 'insufficient_balance' });
  }
  const user = req.user;
  recordCommission({ amount: fee, currency: quote, userId: user.id, userName: user.name || '', source: 'spot' });
  store.addTransaction(user.id, {
    type: side === 'buy' ? 'order_buy' : 'order_sell',
    amount: qty, currency: base,
    counterparty: base + '/' + quote,
    note: '\u062a\u0646\u0641\u064a\u0630 \u0623\u0645\u0631 \u0633\u0648\u0642 @ ' + px + ' ' + quote,
  });
  store.addNotification(user.id, {
    title: '\u062a\u0645 \u062a\u0646\u0641\u064a\u0630 \u0623\u0645\u0631\u0643',
    body: (side === 'buy' ? '\u0634\u0631\u0627\u0621' : '\u0628\u064a\u0639') + ' ' + qty + ' ' + base + ' @ ' + px + ' ' + quote + ' (\u0633\u0648\u0642).',
  });
  res.json({ ok: true, exec: { price: px, qty, val, fee, side, base, quote }, balances: u.balances || {}, locked: lockedBalances(req.user.id) });
});

// ---- Matching engine: fills pending orders when OUR price reaches them ----
//  - limit orders trigger when OUR price crosses the limit price,
//  - TP/SL orders trigger when OUR price hits tp (>=) or sl (<=) and fill at
//    the current market price,
//  - funds were already HELD (reserved) at placement, so a fill only CREDITS
//    the opposite leg; the held leg is consumed. Money can never be created
//    because the hold itself went through store.applyDeltas.
let matchingOrdersBusy=false;
async function matchOrders() {
  if(futuresService?.locked||matchingOrdersBusy)return;
  matchingOrdersBusy=true;try{
  markets.setRequiredSymbols(orders.filter(o=>o.status==='open').map(o=>o.sym).concat(gridBotSymbols()));
  let changed = false;
  for (const o of orders) {
    if (o.status !== 'open') continue;
    const px = freshPriceOf(o.sym);
    if (!(px > 0)) continue;
    let hit, execPx;
    if (o.type === 'tpsl') {
      const tpHit = o.tp > 0 && px >= o.tp;   // take-profit reached
      const slHit = o.sl > 0 && px <= o.sl;   // stop-loss reached
      hit = tpHit || slHit;
      execPx = px; // conditional orders fill at the current market price
    } else {
      hit = o.side === 'buy' ? px <= o.price : px >= o.price;
      execPx = o.price; // limit price (client UX parity)
    }
    if (!hit) continue;
    if(o.sym==='APXUSDT'){
      const user=store.findUserById(o.userId);if(!user)continue;
      try{const settled=await apxSettlement.execute(user,{side:o.side,qty:o.qty,requestKey:'apx-limit-'+createHash('sha256').update(o.id).digest('hex').slice(0,40),orderId:o.id},{limitPrice:o.type==='tpsl'?null:execPx});
        o.status='filled';o.filledAt=Date.now();o.execPrice=settled.exec.price;changed=true;
      }catch(e){if(['insufficient_balance','account_restricted','account_not_approved'].includes(e.message)){o.status='canceled';o.cancelReason=e.message;changed=true;}}
      continue;
    }
    const val = execPx * o.qty;
    const fee = val * SPOT_FEE_RATE; // fee computed server-side -> tamper-proof
    // Debit the real money now (the lock was virtual). Atomic + rejects
    // negatives. The locked amount was kept un-spendable everywhere else, so
    // the balance is guaranteed to cover the fill.
    const deltas = o.side === 'buy'
      ? { [o.quote]: -(val + fee), [o.base]: o.qty }
      : { [o.base]: -o.qty, [o.quote]: (val - fee) };
    const u = store.applyDeltas(o.userId, deltas);
    if (!u) {
      o.status = 'canceled';
      o.canceledAt = Date.now();
      o.cancelReason = 'insufficient_balance';
      logSecurityEvent({
        user: store.findUserById(o.userId) || { id: o.userId },
        ip: 'server(engine)', path: 'matchOrders', kind: 'order_fill_below_zero', severity: 'warning',
        detail: '\u0623\u064f\u0644\u063a\u064a \u0623\u0645\u0631 \u0645\u0639\u0644\u0651\u0642 \u0639\u0646\u062f \u0627\u0644\u062a\u0646\u0641\u064a\u0630 \u0644\u0639\u062f\u0645 \u0643\u0641\u0627\u064a\u0629 \u0627\u0644\u0631\u0635\u064a\u062f \u0644\u062d\u0638\u0629 \u0627\u0644\u0645\u0637\u0627\u0628\u0642\u0629',
        meta: { orderId: o.id, sym: o.sym, side: o.side, qty: o.qty, execPx, deltas },
      });
      store.addNotification(o.userId, {
        title: '\u062a\u0639\u0630\u0651\u0631 \u062a\u0646\u0641\u064a\u0630 \u0623\u0645\u0631',
        body: '\u0623\u064f\u0644\u063a\u064a \u0623\u0645\u0631\u0643 \u0639\u0644\u0649 ' + o.base + '/' + o.quote + ' \u0644\u0639\u062f\u0645 \u0643\u0641\u0627\u064a\u0629 \u0627\u0644\u0631\u0635\u064a\u062f \u0644\u062d\u0638\u0629 \u0627\u0644\u062a\u0646\u0641\u064a\u0630.',
      });
      pushOrderAlert({
        kind: 'cancel', status: 'canceled',
        userName: (store.findUserById(o.userId) || {}).name || '',
        userEmail: (store.findUserById(o.userId) || {}).email || '',
        sym: o.sym, base: o.base, quote: o.quote, side: o.side, qty: o.qty,
        price: execPx, notional: execPx * o.qty, note: 'ألغي لعدم كفاية الرصيد',
      });
      changed = true;
      continue;
    }
    o.status = 'filled';
    o.filledAt = Date.now();
    o.execPrice = execPx;
    const user = store.findUserById(o.userId) || {};
    recordCommission({ amount: fee, currency: o.quote, userId: o.userId, userName: user.name || '', source: 'spot' });
    store.addTransaction(o.userId, {
      type: o.side === 'buy' ? 'order_buy' : 'order_sell',
      amount: o.qty, currency: o.base,
      counterparty: o.base + '/' + o.quote,
      note: (o.type === 'tpsl' ? '\u062a\u0646\u0641\u064a\u0630 \u0623\u0645\u0631 TP/SL @ ' : '\u062a\u0646\u0641\u064a\u0630 \u0623\u0645\u0631 \u0645\u0639\u0644\u0651\u0642 @ ') + execPx + ' ' + o.quote,
    });
    store.addNotification(o.userId, {
      title: '\u062a\u0645 \u062a\u0646\u0641\u064a\u0630 \u0623\u0645\u0631\u0643',
      body: (o.side === 'buy' ? '\u0634\u0631\u0627\u0621' : '\u0628\u064a\u0639') + ' ' + o.qty + ' ' + o.base + ' @ ' + execPx + ' ' + o.quote + (o.type === 'tpsl' ? ' (TP/SL)' : '') + '.',
    });
    pushOrderAlert({
      kind: 'fill', status: 'filled',
      userName: user.name || '', userEmail: user.email || '',
      sym: o.sym, base: o.base, quote: o.quote, side: o.side, qty: o.qty,
      price: execPx, notional: execPx * o.qty,
      note: (o.side === 'buy' ? 'شراء' : 'بيع') + (o.type === 'tpsl' ? ' (TP/SL)' : ''),
    });
    changed = true;
  }
  if (orders.length > 600) {
    const open = orders.filter((o) => o.status === 'open');
    const done = orders.filter((o) => o.status !== 'open').slice(0, 300);
    orders = open.concat(done);
    changed = true;
  }
  if (changed) saveOrders();
  }finally{matchingOrdersBusy=false;}
}
setInterval(()=>matchOrders().catch(e=>console.error('[spot-match]',e.message)), 2000);
// =====================================================================
//  Spot Grid Bot — بوت الشبكة الفوري (Event-Driven / Zero-Idle)
//  • لا يوجد أي مؤقّت جديد: الفحص يعمل داخل دورة تحديث أسعار الأوامر
//    الحالية (كل 10 ثوانٍ) فقط.
//  • قراءة السعر من الذاكرة (0 استعلامات خارجية إضافية).
//  • الكتابة في قاعدة البيانات فقط عند: الإنشاء / تنفيذ صفقة فعلية / الإيقاف.
//  • الأموال تبقى في الرصيد الفوري لكنها «محجوزة» (locked) فلا يمكن صرفها
//    من مكان آخر — يظهر أثرها في «المتاح» فقط ولا يتغيّر إجمالي الأصول.
// =====================================================================
const GRID_BOTS = new Map();      // id -> bot (نشط، مصدر الحقيقة أثناء التشغيل)
const GRID_CLOSED = new Map();    // userId -> [بوتات منتهية] (آخر 20)
const GRID_CLOSED_LOADED = new Set();
const GRID_MAX_ACTIVE = 3;
const GRID_MIN_GRIDS = 3, GRID_MAX_GRIDS = 10;
const GRID_TRADE_LOG_MAX = 20;
const GRID_MAX_RANGE_X = 20;      // أعلى/أدنى ≤ 20 ضعفاً
let _gridDbReady = false, _gridDbLoading = null, _gridDbRetryAt = 0;
const GRID_TABLE_SQL = 'CREATE TABLE IF NOT EXISTS grid_bots (' +
  'id VARCHAR(32) PRIMARY KEY, user_id VARCHAR(64) NOT NULL, sym VARCHAR(24) NOT NULL, ' +
  'base VARCHAR(16) NOT NULL, quote VARCHAR(16) NOT NULL, lower_p DECIMAL(30,10) NOT NULL, ' +
  'upper_p DECIMAL(30,10) NOT NULL, grids INT NOT NULL, mode VARCHAR(8) NOT NULL, ' +
  'total DECIMAL(30,10) NOT NULL, stop_loss DECIMAL(30,10) NOT NULL DEFAULT 0, ' +
  'status VARCHAR(12) NOT NULL, realized DECIMAL(30,12) NOT NULL DEFAULT 0, ' +
  'trades_count INT NOT NULL DEFAULT 0, state LONGTEXT, created_at BIGINT NOT NULL, ' +
  'updated_at BIGINT NOT NULL, closed_at BIGINT NULL, KEY ix_grid_bots_user (user_id, status)' +
  ') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4';

function gridLines(lower, upper, n) {
  const out = []; const r = Math.pow(upper / lower, 1 / n);
  for (let i = 0; i <= n; i++) out.push(lower * Math.pow(r, i));
  out[0] = lower; out[n] = upper;
  return out;
}
async function gridFreshPrice(sym) {
  // 1) من الذاكرة إن كان السعر حديثاً (أقل من 30 ثانية)
  let px = freshPriceOf(sym);
  if (px > 0) return px;
  // 2) تحديث رمز واحد فقط عبر كاش الأسواق الموجود (طلب واحد، ويُخزَّن مؤقتاً)
  try { await markets.ensureReady(); } catch (_) {}
  try { markets.touch([sym]); await markets.refreshSymbols([sym], { maxAgeMs: 1000, metadata: false }); } catch (_) {}
  px = freshPriceOf(sym) || priceOf(sym) || 0;
  return px > 0 ? px : 0;
}
function gridBotSymbols() {
  const set = new Set();
  try { for (const b of GRID_BOTS.values()) if (b.status === 'active') set.add(b.sym); } catch (e) {}
  return [...set];
}
function gridLockedBalances(userId) {
  // المبالغ المحجوزة في الصناديق (كل شبكة) — تبقى ضمن الرصيد الإجمالي لكن لا تُصرف.
  const out = {}; const uidS = String(userId);
  for (const bot of GRID_BOTS.values()) {
    if (String(bot.userId) !== uidS || bot.status !== 'active') continue;
    for (const lot of bot.lots) {
      if (lot.st === 'q' && lot.amt > 0) out[bot.quote] = (out[bot.quote] || 0) + Number(lot.amt);
      else if (lot.st === 'b' && lot.qty > 0) out[bot.base] = (out[bot.base] || 0) + Number(lot.qty);
    }
  }
  for (const c in out) out[c] = +out[c].toFixed(8);
  return out;
}
function gridPublic(bot) {
  const px = Number(bot.lastPx || 0) || Number(priceOf(bot.sym) || 0) || 0;
  let heldBase = 0, heldQuote = 0;
  for (const lot of (bot.lots || [])) {
    if (lot.st === 'b') heldBase += Number(lot.qty) || 0;
    else heldQuote += Number(lot.amt) || 0;
  }
  const equity = heldQuote + heldBase * px;
  const inv = Number(bot.investQuote || 0) || (bot.mode === 'quote' ? Number(bot.total || 0) : Number(bot.total || 0) * px);
  const realized = Number(bot.realized || 0);
  return {
    id: bot.id, sym: bot.sym, base: bot.base, quote: bot.quote,
    lower: bot.lower, upper: bot.upper, grids: bot.grids, mode: bot.mode,
    total: bot.total, stopLoss: bot.stopLoss || 0,
    status: bot.status, px: px || null,
    realized: +realized.toFixed(8), fees: +Number(bot.fees || 0).toFixed(8),
    trades: Number(bot.tradesCount || 0), buys: Number(bot.buys || 0), sells: Number(bot.sells || 0),
    heldQuote: +heldQuote.toFixed(8), heldBase: +heldBase.toFixed(8), equityQuote: +equity.toFixed(8),
    lines: (bot.lines || []).map(v => +Number(v).toFixed(10)),
    lots: (bot.lots || []).map(l => ({ st: l.st === 'b' ? 'b' : 'q', line: Number(l.line) || 0, amt: +(Number(l.amt) || 0).toFixed(8), qty: +(Number(l.qty) || 0).toFixed(8), entry: Number(l.entry) || 0 })),
    tradesLog: (bot.trades || []).slice(0, GRID_TRADE_LOG_MAX),
    issue: bot.issue || '',
    roiPct: inv > 0 ? +((realized / inv) * 100).toFixed(3) : 0,
    created: bot.created || 0, updated: bot.updated || 0, closed: bot.closed || 0,
  };
}
function gridPushTrade(bot, t) {
  if (!Array.isArray(bot.trades)) bot.trades = [];
  bot.trades.unshift(t);
  if (bot.trades.length > GRID_TRADE_LOG_MAX) bot.trades.length = GRID_TRADE_LOG_MAX;
}
function gridFromRow(r) {
  if (!r) return null;
  let st = {}; try { st = JSON.parse(r.state || '{}') || {}; } catch (e) { st = {}; }
  const lower = Number(r.lower_p), upper = Number(r.upper_p), grids = Number(r.grids) || 0;
  if (!(lower > 0) || !(upper > lower) || !(grids > 0)) return null;
  const lines = (Array.isArray(st.lines) && st.lines.length === grids + 1) ? st.lines.map(Number) : gridLines(lower, upper, grids);
  const rawLots = Array.isArray(st.lots) ? st.lots : [];
  const lots = rawLots.map(l => ({ st: l && l.st === 'b' ? 'b' : 'q', amt: Number(l && l.amt) || 0, qty: Number(l && l.qty) || 0, line: Number(l && l.line) || 0, entry: Number(l && l.entry) || 0, cost: Number(l && l.cost) || 0 }))
    .filter(l => (l.st === 'b' ? l.qty > 0 : l.amt > 0));
  return {
    id: String(r.id), userId: String(r.user_id), sym: String(r.sym), base: String(r.base), quote: String(r.quote),
    lower, upper, grids, mode: String(r.mode || 'quote') === 'base' ? 'base' : 'quote',
    total: Number(r.total) || 0, stopLoss: Number(r.stop_loss) || 0, lines, lots,
    trades: Array.isArray(st.trades) ? st.trades : [], fees: Number(st.fees) || 0, buys: Number(st.buys) || 0,
    sells: Number(st.sells) || 0, realized: Number(r.realized) || 0, tradesCount: Number(r.trades_count) || 0,
    status: String(r.status || 'stopped'), created: Number(r.created_at) || 0, updated: Number(r.updated_at) || 0,
    closed: r.closed_at ? Number(r.closed_at) : 0, lastPx: Number(st.lastPx) || 0, investQuote: Number(st.investQuote) || 0,
  };
}
async function gridDbEnsure() {
  if (_gridDbReady) return true;
  if (_gridDbLoading) return _gridDbLoading;
  if (Date.now() < _gridDbRetryAt) return false;
  _gridDbLoading = (async () => {
    try {
      await pool.query(GRID_TABLE_SQL);
      const [rows] = await pool.query("SELECT * FROM grid_bots WHERE status='active'");
      for (const r of (rows || [])) { const b = gridFromRow(r); if (b && !GRID_BOTS.has(b.id)) GRID_BOTS.set(b.id, b); }
      _gridDbReady = true;
      return true;
    } catch (e) {
      _gridDbRetryAt = Date.now() + 60000;
      console.warn('[grid-bot-db]', e.message);
      return false;
    } finally { _gridDbLoading = null; }
  })();
  return _gridDbLoading;
}
function gridPersist(bot) {
  // كتابة واحدة فقط لكل حدث فعلي (إنشاء / صفقة / إيقاف) — upsert خفيف.
  const snap = JSON.stringify({ lines: bot.lines, lots: bot.lots, trades: bot.trades || [], fees: bot.fees || 0, buys: bot.buys || 0, sells: bot.sells || 0, lastPx: bot.lastPx || 0, investQuote: bot.investQuote || 0 });
  const args = [bot.id, String(bot.userId), bot.sym, bot.base, bot.quote, +Number(bot.lower).toFixed(10), +Number(bot.upper).toFixed(10), Number(bot.grids), bot.mode, +Number(bot.total).toFixed(10), +Number(bot.stopLoss || 0).toFixed(10), bot.status, +Number(bot.realized || 0).toFixed(12), Number(bot.tradesCount || 0), snap, bot.created, Date.now(), bot.closed || null];
  const sql = 'INSERT INTO grid_bots (id,user_id,sym,base,quote,lower_p,upper_p,grids,mode,total,stop_loss,status,realized,trades_count,state,created_at,updated_at,closed_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE status=VALUES(status), realized=VALUES(realized), trades_count=VALUES(trades_count), state=VALUES(state), updated_at=VALUES(updated_at), closed_at=VALUES(closed_at)';
  bot._dbChain = (bot._dbChain || Promise.resolve()).then(() => pool.query(sql, args)).catch(e => { console.warn('[grid-bot-db] save', e.message); });
  return bot._dbChain;
}
let _gridTickBusy = false;
async function gridBotTick() {
  // تُستدعى من دورة تحديث الأسعار الحالية فقط — لا مؤقّت مستقل.
  if (_gridTickBusy || !GRID_BOTS.size) return;
  _gridTickBusy = true;
  try {
    await reqCtx.run({ path: '/api/orders', method: 'POST' }, async () => {
      for (const bot of Array.from(GRID_BOTS.values())) {
        if (bot.status !== 'active') continue;
        try { await gridBotStep(bot); } catch (e) { console.warn('[grid-bot]', bot.id, e.message); }
      }
    });
  } finally { _gridTickBusy = false; }
}
async function gridBotStep(bot) {
  if (bot.status !== 'active') return;
  let px = freshPriceOf(bot.sym);            // من الذاكرة فقط — 0 طلبات خارجية
  if (!(px > 0)) px = Number(priceOf(bot.sym)) || 0;
  if (!(px > 0)) return;
  bot.lastPx = px;
  if (bot.stopLoss > 0 && px <= bot.stopLoss) { await gridCloseBot(bot, 'sl', px); return; }
  let changed = false;
  for (const lot of bot.lots) {
    if (lot.st === 'q') {
      const buyAt = Number(bot.lines[lot.line] || 0);
      if (!(buyAt > 0) || px > buyAt) continue;      // لم يصل السعر إلى مستوى الشراء
      const amt = Number(lot.amt || 0); if (!(amt > 0)) continue;
      const qty = Math.floor((amt / (px * (1 + GRID_FEE))) * 1e8) / 1e8;
      if (!(qty > 0)) continue;
      const cost = qty * px, fee = cost * GRID_FEE, spend = cost + fee;
      if (!(spend > 0) || spend > amt + 1e-9) continue;
      const u = store.applyDeltas(bot.userId, { [bot.quote]: -spend, [bot.base]: qty });
      if (!u) { bot.issue = 'insufficient_balance'; continue; }
      lot.st = 'b'; lot.qty = qty; lot.cost = spend; lot.entry = px; delete lot.amt;
      bot.issue = '';
      bot.fees = (bot.fees || 0) + fee; bot.buys = (bot.buys || 0) + 1; bot.tradesCount = (bot.tradesCount || 0) + 1;
      gridPushTrade(bot, { t: Date.now(), side: 'buy', px: +px.toFixed(10), qty: qty, quote: +cost.toFixed(8), fee: +fee.toFixed(8), profit: 0 });
      try { recordCommission({ amount: fee, currency: bot.quote, userId: bot.userId, userName: (store.findUserById(bot.userId) || {}).name || '', source: 'spot' }); } catch (_) {}
      try { store.addTransaction(bot.userId, { type: 'order_buy', amount: qty, currency: bot.base, counterparty: bot.base + '/' + bot.quote, note: 'بوت الشبكة — شراء شبكي @ ' + px + ' ' + bot.quote }); } catch (_) {}
      changed = true;
    } else if (lot.st === 'b') {
      const sellAt = Number(bot.lines[lot.line + 1] || 0);
      if (!(sellAt > 0) || px < sellAt) continue;    // لم يصل السعر إلى مستوى البيع
      const qty = Number(lot.qty || 0); if (!(qty > 0)) continue;
      const gross = qty * px, fee = gross * GRID_FEE, net = gross - fee;
      const u = store.applyDeltas(bot.userId, { [bot.base]: -qty, [bot.quote]: net });
      if (!u) { bot.issue = 'insufficient_balance'; continue; }
      const profit = net - Number(lot.cost || 0);
      lot.st = 'q'; lot.amt = net; delete lot.qty; delete lot.cost; delete lot.entry;
      bot.issue = '';
      bot.realized = (bot.realized || 0) + profit; bot.fees = (bot.fees || 0) + fee;
      bot.sells = (bot.sells || 0) + 1; bot.tradesCount = (bot.tradesCount || 0) + 1;
      gridPushTrade(bot, { t: Date.now(), side: 'sell', px: +px.toFixed(10), qty: qty, quote: +gross.toFixed(8), fee: +fee.toFixed(8), profit: +profit.toFixed(8) });
      try { recordCommission({ amount: fee, currency: bot.quote, userId: bot.userId, userName: (store.findUserById(bot.userId) || {}).name || '', source: 'spot' }); } catch (_) {}
      try { store.addTransaction(bot.userId, { type: 'order_sell', amount: qty, currency: bot.base, counterparty: bot.base + '/' + bot.quote, note: 'بوت الشبكة — بيع شبكي @ ' + px + ' (ربح ' + profit.toFixed(4) + ' ' + bot.quote + ')' }); } catch (_) {}
      changed = true;
    }
  }
  if (changed) {
    // حفظ مرة واحدة عند التنفيذ الفعلي فقط. إن لم يُعبر السعر أي مستوى: لا كتابة إطلاقاً.
    bot.updated = Date.now();
    try { walletSummaryCache.clear(); } catch (_) {}
    await gridPersist(bot);
  }
}
async function gridCloseBot(bot, reason, px) {
  // reason: 'stopped' (إيقاف يدوي) أو 'sl' (وقف الخسارة)
  if (bot.status !== 'active') return bot;
  if (reason === 'sl' && px > 0) {
    // وقف الخسارة = خروج فعلي: بيع الكمية المحتجزة بسعر السوق ثم فك الحجز.
    for (const lot of bot.lots) {
      if (lot.st !== 'b' || !(Number(lot.qty) > 0)) continue;
      const qty = Number(lot.qty);
      const gross = qty * px, fee = gross * GRID_FEE, net = gross - fee;
      const u = store.applyDeltas(bot.userId, { [bot.base]: -qty, [bot.quote]: net });
      if (!u) continue;
      const profit = net - Number(lot.cost || 0);
      bot.realized = (bot.realized || 0) + profit; bot.fees = (bot.fees || 0) + fee;
      bot.sells = (bot.sells || 0) + 1; bot.tradesCount = (bot.tradesCount || 0) + 1;
      gridPushTrade(bot, { t: Date.now(), side: 'sell', px: +px.toFixed(10), qty: qty, quote: +gross.toFixed(8), fee: +fee.toFixed(8), profit: +profit.toFixed(8), tag: 'sl' });
      try { recordCommission({ amount: fee, currency: bot.quote, userId: bot.userId, userName: (store.findUserById(bot.userId) || {}).name || '', source: 'spot' }); } catch (_) {}
      try { store.addTransaction(bot.userId, { type: 'order_sell', amount: qty, currency: bot.base, counterparty: bot.base + '/' + bot.quote, note: 'بوت الشبكة — إغلاق وقف الخسارة @ ' + px + ' ' + bot.quote }); } catch (_) {}
      lot.st = 'q'; lot.amt = 0; delete lot.qty; delete lot.cost; delete lot.entry;
    }
  }
  bot.status = reason === 'sl' ? 'sl' : 'stopped';
  bot.closed = Date.now(); bot.updated = Date.now();
  bot.lots = (bot.lots || []).filter(l => (l.st === 'q' ? l.amt > 0 : l.qty > 0));
  GRID_BOTS.delete(bot.id);                       // فكّ الحجز تلقائياً (الأموال في الرصيد الفوري أصلاً)
  const uid = String(bot.userId);
  const list = GRID_CLOSED.get(uid) || [];
  list.unshift(bot); GRID_CLOSED.set(uid, list.slice(0, 20));
  try { walletSummaryCache.clear(); } catch (_) {}
  try {
    store.addNotification(bot.userId, {
      title: reason === 'sl' ? 'تفعيل وقف الخسارة — بوت الشبكة' : 'تم إيقاف بوت الشبكة',
      body: 'بوت ' + bot.sym + (reason === 'sl' ? (' أُغلق عند ' + px + ' وبيع المخزون وأُعيد الرصيد لمحفظتك الفورية.') : ' أُوقف وأُعيد حجز الرصيد إلى رصيدك الفوري.') + ' الربح المحقق: ' + Number(bot.realized || 0).toFixed(4) + ' ' + bot.quote + '.',
      kind: 'trade',
    });
  } catch (_) {}
  try { adminLive.publish(['orders', 'money']); } catch (_) {}
  await gridPersist(bot);                          // حفظ الحالة النهائية مرة واحدة
  return bot;
}

// ---- Routes ----
app.get('/api/bots/grid', requireUser, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    await gridDbEnsure();
    const uid = String(req.user.id);
    const active = [];
    for (const b of GRID_BOTS.values()) if (String(b.userId) === uid && b.status === 'active') active.push(gridPublic(b));
    active.sort((a, b) => (b.created || 0) - (a.created || 0));
    if (!GRID_CLOSED_LOADED.has(uid)) {
      GRID_CLOSED_LOADED.add(uid);
      if (_gridDbReady) {
        try {
          const [rows] = await pool.query("SELECT * FROM grid_bots WHERE user_id=? AND status<>'active' ORDER BY created_at DESC LIMIT 20", [uid]);
          if (!GRID_CLOSED.has(uid)) GRID_CLOSED.set(uid, (rows || []).map(gridFromRow).filter(Boolean));
        } catch (e) {}
      }
    }
    const history = (GRID_CLOSED.get(uid) || []).map(gridPublic);
    res.json({ ok: true, feeRate: GRID_FEE, maxActive: GRID_MAX_ACTIVE, minGrids: GRID_MIN_GRIDS, maxGrids: GRID_MAX_GRIDS, active, history, serverAt: Date.now() });
  } catch (e) { res.status(500).json({ ok: false, error: 'grid_bots_failed' }); }
});

app.get('/api/bots/grid/preview', requireUser, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const q = req.query || {};
    const sym = String(q.sym || '').toUpperCase();
    const quote = String(q.quote || 'USDT').toUpperCase();
    const base = sym.endsWith(quote) ? sym.slice(0, sym.length - quote.length) : String(q.base || '').toUpperCase();
    const grids = Math.floor(Number(q.grids));
    const lower = Number(q.lower), upper = Number(q.upper), total = Number(q.total);
    const mode = String(q.ccy || 'quote').toLowerCase() === 'base' ? 'base' : 'quote';
    if (!/^[A-Z0-9]{4,20}$/.test(sym) || sym === 'APXUSDT' || !base || base + quote !== sym) return res.status(400).json({ ok: false, error: 'bad_symbol' });
    if (!(grids >= GRID_MIN_GRIDS && grids <= GRID_MAX_GRIDS)) return res.status(400).json({ ok: false, error: 'bad_grids' });
    if (!(lower > 0) || !(upper > lower)) return res.status(400).json({ ok: false, error: 'bad_range' });
    if (!(total > 0) || !isFinite(total)) return res.status(400).json({ ok: false, error: 'bad_total' });
    const px = await gridFreshPrice(sym);
    if (!(px > 0)) return res.status(400).json({ ok: false, error: 'no_price' });
    const lines = gridLines(lower, upper, grids);
    const f = GRID_FEE, r = Math.pow(upper / lower, 1 / grids);
    let perGrid = 0, perGridProfit = 0, lotsCount = 0, profitPct = 0;
    if (mode === 'quote') {
      for (let i = 0; i < grids; i++) if (lines[i] < px) lotsCount++;
      if (lotsCount > 0) {
        perGrid = total / lotsCount;
        perGridProfit = perGrid * (r * (1 - f) / (1 + f) - 1);
        profitPct = (perGridProfit / perGrid) * 100;
      }
    } else {
      const idx = []; for (let j = 1; j <= grids; j++) if (lines[j] > px) idx.push(j);
      lotsCount = idx.length;
      if (lotsCount > 0) {
        perGrid = total / lotsCount;
        let sum = 0;
        for (const j of idx) sum += perGrid * (lines[j] * (1 - f) - px);
        perGridProfit = sum / lotsCount;
        profitPct = (perGridProfit / (perGrid * px)) * 100;
      }
    }
    const ccy = mode === 'quote' ? quote : base;
    let avail = 0; try { avail = availableBalance(req.user.id, ccy); } catch (e) { avail = 0; }
    let active = 0;
    for (const x of GRID_BOTS.values()) if (String(x.userId) === String(req.user.id) && x.status === 'active') active++;
    res.json({
      ok: true, px: px, lines: lines, lotsCount: lotsCount, perGrid: +perGrid.toFixed(8), ccy: ccy, quote: quote,
      profitPerGrid: +perGridProfit.toFixed(8), profitPct: +profitPct.toFixed(4), profitCcy: quote,
      required: +total.toFixed(8), available: +Number(avail).toFixed(8), canReserve: (avail + 1e-9 >= total),
      activeCount: active, maxActive: GRID_MAX_ACTIVE,
    });
  } catch (e) { res.status(500).json({ ok: false, error: 'preview_failed' }); }
});

app.post('/api/bots/grid', strictLimiter, requireUser, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const uid = String(req.user.id);
    const b = req.body || {};
    const sym = String(b.sym || '').toUpperCase();
    const base = String(b.base || '').toUpperCase(), quote = String(b.quote || '').toUpperCase();
    const grids = Math.floor(Number(b.grids));
    const lower = Number(b.lower), upper = Number(b.upper), total = Number(b.total);
    const mode = String(b.ccy || b.mode || 'quote').toLowerCase() === 'base' ? 'base' : 'quote';
    const stopLoss = (b.stopLoss == null || b.stopLoss === '') ? 0 : Number(b.stopLoss);
    if (!/^[A-Z0-9]{4,20}$/.test(sym)) return res.status(400).json({ ok: false, error: 'bad_symbol' });
    if (sym === 'APXUSDT') return res.status(400).json({ ok: false, error: 'grid_symbol_unsupported' });
    if (!base || !quote || base + quote !== sym) return res.status(400).json({ ok: false, error: 'symbol_mismatch' });
    if (!(grids >= GRID_MIN_GRIDS && grids <= GRID_MAX_GRIDS)) return res.status(400).json({ ok: false, error: 'bad_grids' });
    if (!(lower > 0) || !(upper > lower)) return res.status(400).json({ ok: false, error: 'bad_range' });
    if (upper / lower > GRID_MAX_RANGE_X) return res.status(400).json({ ok: false, error: 'range_too_wide' });
    if (!(total > 0) || !isFinite(total)) return res.status(400).json({ ok: false, error: 'bad_total' });
    if (!(stopLoss >= 0) || !isFinite(stopLoss)) return res.status(400).json({ ok: false, error: 'bad_stop_loss' });
    const px = await gridFreshPrice(sym);
    if (!(px > 0)) return res.status(400).json({ ok: false, error: 'no_price' });
    if (!(px > lower && px < upper)) return res.status(400).json({ ok: false, error: 'price_out_of_range' });
    if (stopLoss > 0 && stopLoss >= px) return res.status(400).json({ ok: false, error: 'bad_stop_loss' });
    const investQuote = mode === 'quote' ? total : total * px;
    if (investQuote < 1) return res.status(400).json({ ok: false, error: 'amount_too_small' });
    if (investQuote > 1e7) return res.status(400).json({ ok: false, error: 'amount_too_large' });
    // ---- فحوص متزامنة (لا await بينها) → لا ثغرة سباق ولا رصيد سالب ----
    let mine = 0, sameSym = false;
    for (const x of GRID_BOTS.values()) {
      if (String(x.userId) !== uid || x.status !== 'active') continue;
      mine++; if (x.sym === sym) sameSym = true;
    }
    if (sameSym) return res.status(409).json({ ok: false, error: 'bot_exists_for_symbol' });
    if (mine >= GRID_MAX_ACTIVE) return res.status(409).json({ ok: false, error: 'max_active_bots' });
    const ccy = mode === 'quote' ? quote : base;
    const avail = availableBalance(uid, ccy);
    if (!(avail + 1e-9 >= total)) return res.status(400).json({ ok: false, error: 'insufficient_balance', available: +Number(avail || 0).toFixed(8), currency: ccy });
    const lines = gridLines(lower, upper, grids);
    const lots = [];
    if (mode === 'quote') {
      const buyIdx = []; for (let i = 0; i < grids; i++) if (lines[i] < px) buyIdx.push(i);
      if (!buyIdx.length) return res.status(400).json({ ok: false, error: 'price_out_of_range' });
      const per = total / buyIdx.length;
      for (const i of buyIdx) lots.push({ st: 'q', amt: per, line: i });
    } else {
      const sellIdx = []; for (let j = 1; j <= grids; j++) if (lines[j] > px) sellIdx.push(j);
      if (!sellIdx.length) return res.status(400).json({ ok: false, error: 'price_out_of_range' });
      const per = total / sellIdx.length;
      for (const j of sellIdx) lots.push({ st: 'b', qty: per, line: j - 1, entry: px, cost: per * px });
    }
    await gridDbEnsure();
    const now = Date.now();
    const bot = {
      id: 'g' + randomBytes(8).toString('hex'), userId: uid, sym, base, quote, lower, upper, grids, mode, total, stopLoss,
      lines, lots, realized: 0, fees: 0, buys: 0, sells: 0, tradesCount: 0, trades: [],
      status: 'active', created: now, updated: now, closed: null, lastPx: px, investQuote,
    };
    GRID_BOTS.set(bot.id, bot);   // الحجز يصبح فعلياً من هذه اللحظة (قبل أي كتابة قاعدة بيانات)
    try { walletSummaryCache.clear(); } catch (_) {}
    try {
      store.addNotification(uid, {
        title: 'تم تشغيل بوت الشبكة',
        body: 'بوت ' + sym + ' نشط الآن: ' + grids + ' شبكة بين ' + lower + ' و' + upper + ' ' + quote + ' بمبلغ ' + total + ' ' + ccy + '.',
        kind: 'trade',
      });
    } catch (_) {}
    await gridPersist(bot);
    res.json({ ok: true, bot: gridPublic(bot) });
  } catch (e) {
    console.error('[grid-bot-create]', e.message);
    res.status(500).json({ ok: false, error: 'grid_create_failed' });
  }
});

app.post('/api/bots/grid/:id/stop', strictLimiter, requireUser, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const uid = String(req.user.id);
    const id = String(req.params.id || '');
    let bot = GRID_BOTS.get(id) || null;
    if (!bot) { await gridDbEnsure(); bot = GRID_BOTS.get(id) || null; }
    if (!bot || String(bot.userId) !== uid) return res.status(404).json({ ok: false, error: 'bot_not_found' });
    if (bot.status !== 'active') return res.status(400).json({ ok: false, error: 'bot_not_active' });
    await gridCloseBot(bot, 'stopped', Number(bot.lastPx || 0) || 0);
    res.json({ ok: true, bot: gridPublic(bot) });
  } catch (e) {
    console.error('[grid-bot-stop]', e.message);
    res.status(500).json({ ok: false, error: 'grid_stop_failed' });
  }
});

// نفس دورة تحديث الأسعار الحالية (بدون أي مؤقّت جديد): نضيف رموز بوتات الشبكة
// ثم نفحص البوتات بعد تحديث الأسعار — قراءة من الذاكرة فقط.
setInterval(() => {
  try { markets.setRequiredSymbols(orders.filter(o => o.status === 'open').map(o => o.sym).concat(gridBotSymbols())); } catch (e) {}
  markets.refreshWatch()
    .catch(e => console.warn('[order-price-feed]',e.message))
    .then(() => gridBotTick())
    .catch(e => console.warn('[grid-bot-tick]', e.message));
}, 10000).unref();

// Read-only canonical valuation: one snapshot for Home and Wallet.
// No browser balances, URL user IDs or local futures positions are trusted.
const walletReadModel=createWalletReadModel({seedPath:join(__dirname,'data','trading-catalog-seed.json'),proxy:bproxy});
const walletSummaryInflight = new Map();
const walletSummaryCache = new Map();
function summaryBalances(raw) {
  const out = {};
  for (const [key, value] of Object.entries(raw || {})) {
    const c = String(key).toUpperCase();
    const n = Number(value);
    if (/^[A-Z0-9]{1,20}$/.test(c) && Number.isFinite(n) && n !== 0) out[c] = n;
  }
  return out;
}
async function readWalletSummary(user,attempt=0) {
  let nativeFutures,futuresReadError=null;
  try{nativeFutures=await futuresService.state(user.id);}catch(e){futuresReadError=e.message;nativeFutures={walletBalance:null,cash:null,lockedMargin:null,reservedMargin:null,unrealizedPnl:null,equity:null,revision:null};}
  // Spot remains readable; inability to read futures never permits a financial write.
  const balances = summaryBalances(store.findUserById(user.id)?.balances||user.balances);
  const futures = {USDT:nativeFutures.walletBalance};
  // Settled APX and USDT share the canonical server wallet; never override with a legacy holding.
  const apxPrice = Number(apx.config().price);
  const signature = JSON.stringify([balances, futures, apxPrice,nativeFutures.revision,nativeFutures.equity]);
  const key = String(user.id);
  const cached = walletSummaryCache.get(key);
  if (cached && cached.signature === signature && Date.now()-cached.at < 3000) return cached.data;
  const flightKey = key + '|' + signature;
  if (walletSummaryInflight.has(flightKey)) return walletSummaryInflight.get(flightKey);
  const task = (async () => {
    const coins = [...new Set(Object.keys(balances).concat(Object.keys(futures)))];
    const symbols = coins.filter(c => c !== 'APX' && !STABLES.has(c) && ((balances[c] || 0) !== 0 || (futures[c] || 0) !== 0)).map(c => c+'USDT');
    let refreshFailed = false;
    try {
      markets.touch(symbols);
      if (typeof markets.refreshSymbols === 'function') await markets.refreshSymbols(symbols);
      else refreshFailed = true;
    } catch (_) { refreshFailed = true; }
    let quotes = {}; const missing = [], staleSymbols = [];
    for (const c of coins) {
      let px = null, pct = 0;
      if (STABLES.has(c)) px = 1;
      else if (c === 'APX') px = apxPrice;
      else {
        const sym = c+'USDT';
        px = priceOf(sym);
        const ticker = markets.get(sym);
        pct = Number(ticker && (ticker.P != null ? ticker.P : ticker.priceChangePercent)) || 0;
        const at = markets.freshAt && markets.freshAt.get(sym);
        if (!at || Date.now()-at > 30000) staleSymbols.push(sym);
      }
      if (!(Number.isFinite(px) && px > 0)) { px = null; missing.push(c); }
      quotes[c] = {price:px,pct,source:STABLES.has(c)?'usd_stable_assumption':c==='APX'?'apx_internal':'platform_spot',status:staleSymbols.includes(c+'USDT')?'stale':px===null?'unavailable':'ok',asOf:STABLES.has(c)||c==='APX'?Date.now():Number(markets.freshAt?.get(c+'USDT'))||null};
    }
    quotes=await walletReadModel.resolve(coins,quotes);
    missing.length=0;for(const c of coins)if(quotes[c].price===null&&Number(balances[c])!==0)missing.push(c);
    const coinMetadata=Object.fromEntries(coins.map(c=>[c,{name:quotes[c].name,source:quotes[c].source}]));
    // Quotes are awaited; reject a mixed account revision after an intervening transfer.
    const currentBalances=summaryBalances(store.findUserById(user.id)?.balances||user.balances);
    let currentNative=null;try{currentNative=await futuresService.state(user.id);}catch(_){}
    if(JSON.stringify(currentBalances)!==JSON.stringify(balances)||(currentNative&&Number(currentNative.revision)!==Number(nativeFutures.revision))){
      if(attempt>=2)throw Error('wallet_snapshot_changed');
      return readWalletSummary(user,attempt+1);
    }
    function value(b) {
      let n = 0;
      for (const [c, amount] of Object.entries(b)) {
        if (quotes[c].price === null) return null;
        n += amount * quotes[c].price;
      }
      return Number.isFinite(n) ? n : null;
    }
    const spotUsd = value(balances), futuresUsd = nativeFutures.equity;
    const futuresWalletUsd=nativeFutures.walletBalance;
    const totalUsd = spotUsd === null || futuresUsd === null ? null : spotUsd + futuresUsd;
    const pricedSpotUsd=Object.entries(balances).reduce((sum,[c,amount])=>sum+(quotes[c]?.price===null?0:amount*quotes[c].price),0);
    const displayTotalUsd=totalUsd!==null?totalUsd:pricedSpotUsd+(Number.isFinite(futuresUsd)?futuresUsd:Number.isFinite(nativeFutures.walletBalance)?nativeFutures.walletBalance:0);
    const displayBasis=totalUsd!==null?'marked_equity':'priced_assets_only';
    const status = missing.length || nativeFutures.equity===null ? 'incomplete' : (refreshFailed || staleSymbols.length ? 'stale' : 'ok');
    // إجمالي الأصول الشامل: الفوري + العقود + الأسهم + التوقّعات المفتوحة (نفس رقم الرئيسية والمحفظة)
    let stocksUsd = 0, predictUsd = 0;
    try { stocksUsd = await stocksEquityUsd(user.id); } catch (e) { stocksUsd = 0; }
    try { predictUsd = await predictHoldingsUsd(user.id); } catch (e) { predictUsd = 0; }
    const grandBase = Number.isFinite(Number(displayTotalUsd)) ? Number(displayTotalUsd) : 0;
    const grandTotalUsd = Math.round((grandBase + Number(stocksUsd || 0) + Number(predictUsd || 0)) * 1e8) / 1e8;
    const data = { ok: true, version: 'wallet-summary-2', status, asOf: Date.now(),
      stocksUsd: Number(stocksUsd) || 0, predictUsd: Number(predictUsd) || 0, grandTotalUsd: grandTotalUsd,
      grandParts: { spotUsd: spotUsd, futuresUsd: futuresUsd, stocksUsd: Number(stocksUsd) || 0, predictUsd: Number(predictUsd) || 0 },
      balances, locked:lockedBalances(user.id), futures, futuresState:futuresReadError?null:nativeFutures, futuresStatus:futuresReadError?'unavailable':'ok', coinMetadata, pricedSpotUsd, prices: quotes, spotUsd, futuresUsd, totalUsd, displayTotalUsd, displayBasis, futuresWalletUsd, futuresAvailable:nativeFutures.cash, futuresLocked:nativeFutures.lockedMargin, futuresReserved:nativeFutures.reservedMargin, futuresUnrealizedPnl:nativeFutures.unrealizedPnl,
      missingPrices: missing, staleSymbols,
      scope: 'grand_total_spot_futures_stocks_predictions',
      localFuturesPositionsIncluded: false,
      futuresSettlementEnabled: !futuresReadError, futuresReconciliationRequired: !!futuresReadError,
      valuationBasis: 'server_spot_plus_database_futures_equity' };
    walletSummaryCache.set(key, { at: Date.now(), signature, data });
    // Bounded cache; no account data is ever shared across IDs.
    if (walletSummaryCache.size > 500) walletSummaryCache.delete(walletSummaryCache.keys().next().value);
    return data;
  })().finally(() => walletSummaryInflight.delete(flightKey));
  walletSummaryInflight.set(flightKey, task);
  return task;
}
app.get('/api/wallet/summary', requireUser, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try { res.json(await readWalletSummary(req.user)); }
  catch (e) { console.error('[wallet/summary]', e.message); res.status(503).json({error:'wallet_summary_unavailable'}); }
});

// Read-only evidence for the authenticated account. No legacy position is trusted.
app.get('/api/futures/reconciliation', requireUser, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const [[row]] = await pool.query(
      'SELECT positions, pending, history, updated_at FROM futures_state WHERE user_id = ?', [req.user.id]);
    const parse = value => {
      if (value == null || value === '') return [];
      const result = typeof value === 'string' ? JSON.parse(value) : value;
      if (!Array.isArray(result)) throw new Error('invalid_legacy_state');
      return result;
    };
    res.json({ok:true,settlementEnabled:false,reconciliationRequired:true,
      accountId:String(req.user.id),asOf:Date.now(),
      recordedFuturesBalances:summaryBalances(futuresBalances(req.user.id)),
      legacyState:{trusted:false,positions:row?parse(row.positions):[],pending:row?parse(row.pending):[],
        history:row?parse(row.history):[],updatedAt:row?Number(row.updated_at)||0:null},
      transactions:(store.getTransactions(req.user.id)||[]).filter(x=>!hiddenFromUserRecord(x)),
      warning:'Browser-authored positions are evidence only. Do not credit profits or re-debit margin from this response.'});
  } catch(e) {
    console.error('[futures-reconciliation]',e.message);
    res.status(503).json({ok:false,error:'reconciliation_evidence_unavailable'});
  }
});

// ---- Wallet: my deposit address + incoming-deposit ledger ----
// The client credits its local wallet from any new deposits (idempotent by id)
// then re-syncs, so balances stay consistent with the admin liquidity view.
app.get('/api/wallet/me', requireUser, (req, res) => {
  res.setHeader('Cache-Control','no-store');
  try { pnlTouch(req.user.id); } catch (e) {}
  res.json({
    ok: true,
    depositAddress: req.user.depositAddress || '',
    deposits: (store.getDeposits(req.user.id)||[]).filter(x=>!hiddenFromUserRecord(x)),
    balances: req.user.balances || {},
    locked: lockedBalances(req.user.id),
  });
});

// ============================================================
//  أرباح وخسائر اليوم (Today PnL) — من تغيّر قيمة المحفظة فعلياً
// ------------------------------------------------------------
//  الفكرة: نحفظ لقطات لقيمة المحفظة (فوري + عقود) طول اليوم. الربح/الخسارة
//  = قيمة الآن − قيمة بداية اليوم − صافي الإيداعات/السحوبات بعد البداية.
//  هكذا لا يظهر الإيداع كأنه «ربح»، ولا يظهر السحب كأنه «خسارة».
const PNL_SNAP_GAP = 120000; // لا نحفظ أكثر من لقطة كل دقيقتين لكل مستخدم
// قيمة حيازات الأسهم بالدولار — جزء من أصول الحساب مثل الفوري والعقود تماماً.
// بدونها كان «التحويل من الفوري للأسهم» يظهر كخسارة كاملة رغم أن المال لم يخرج.
const _stkValCache = new Map();
async function stockHoldingsValueUsd(uid) {
  const ck = String(uid);
  const hit = _stkValCache.get(ck);
  if (hit && Date.now() - hit.at < 8000) return hit.v;
  let v = 0;
  try {
    await identitySchemaReady;
    const [hrows] = await pool.query('SELECT code, market, symbol, qty, avg_cost_usd FROM stock_holdings WHERE user_id = ? AND qty > 0 LIMIT 200', [Number(uid)]);
    if (hrows && hrows.length) {
      const syms = Array.from(new Set(hrows.map(function (r) { return r.symbol; }).filter(Boolean)));
      const qmap = syms.length ? await stockPlatformQuotes(uid, syms) : {};
      let fx = 0, total = 0;
      for (const r of hrows) {
        const qty = Number(r.qty) || 0; if (!(qty > 0)) continue;
        const market = stockMkt(r.market);
        const qp = r.symbol ? qmap[r.symbol] : null;
        let pxUsd = 0;
        if (qp && qp.price > 0) {
          pxUsd = qp.price;
          if (market === 'hk') { if (!fx) fx = await stockHkdUsd(); pxUsd = qp.price * fx; }
        } else {
          try {
            const y = await stockYahooQuote(r.code, market);
            const cc = String(y.currency || STOCK_MARKET_CC[market] || 'USD').toUpperCase();
            if (cc !== 'USD') { if (!fx) fx = await stockHkdUsd(); pxUsd = y.price * fx; } else pxUsd = y.price;
          } catch (e) { pxUsd = 0; }
        }
        if (!(pxUsd > 0)) pxUsd = Number(r.avg_cost_usd) || 0; // لا سعر متاح → نستخدم متوسط التكلفة
        total += qty * pxUsd;
      }
      v = Number.isFinite(total) && total > 0 ? +total.toFixed(8) : 0;
    }
  } catch (e) { v = 0; }
  if (_stkValCache.size > 600) _stkValCache.delete(_stkValCache.keys().next().value);
  _stkValCache.set(ck, { at: Date.now(), v: v });
  return v;
}
// قيمة الأسهم بنفس مصدر تبويب «الأسهم» في المحفظة (/api/stocks/trade/portfolio)
// حتى يطابق رقمُ «إجمالي الأصول» ما يراه المستخدم في المحفظة بالضبط، ومع فشل النداء الداخلي نرجع للحساب المحلي.
const _stkEqCache = new Map();
async function stocksEquityUsd(uid) {
  const ck = String(uid);
  const hit = _stkEqCache.get(ck);
  if (hit && Date.now() - hit.at < 10000) return hit.v;
  let v = null;
  try {
    const tok = stockInternalToken(uid);
    if (tok) {
      const ctl = new AbortController(), tm = setTimeout(() => ctl.abort(), 8000);
      let r;
      try { r = await fetch('http://127.0.0.1:' + PORT + '/api/stocks/trade/portfolio', { signal: ctl.signal, headers: { Authorization: 'Bearer ' + tok, Accept: 'application/json' } }); }
      finally { clearTimeout(tm); }
      if (r && r.ok) { const j = await r.json().catch(() => null); const h = j && j.summary ? Number(j.summary.holdingsValueUsd) : NaN; if (Number.isFinite(h)) v = h; }
    }
  } catch (e) { v = null; }
  if (v === null) { try { v = await stockHoldingsValueUsd(uid); } catch (e) { v = 0; } }
  v = Math.max(0, Number(v) || 0);
  if (_stkEqCache.size > 600) _stkEqCache.delete(_stkEqCache.keys().next().value);
  _stkEqCache.set(ck, { at: Date.now(), v: v });
  return v;
}
// أموال المستخدم في التوقّعات: مبالغ مجمّع التوقعات المفتوحة (pending) + تكلفة مراكز التوقّع القديمة المفتوحة
async function predictHoldingsUsd(uid) {
  let v = 0;
  try {
    const [[r]] = await pool.query("SELECT COALESCE(SUM(amount),0) AS s FROM prediction_pool_bets WHERE user_id=? AND status='pending'", [String(uid)]);
    v += Number(r && r.s) || 0;
  } catch (e) {}
  try { if (typeof predictOpenPositionsUsdFn === 'function') v += Number(predictOpenPositionsUsdFn(uid)) || 0; } catch (e) {}
  return Math.round(v * 1e8) / 1e8;
}
// صافي أصول الحساب الشامل = الفوري + العقود (حسابها الحقيقي لا نسخة قديمة) + الأسهم + التوقّعات المفتوحة.
// كل دولار في المنصّة: الفوري والعقود والأسهم والتوقّعات، بنفس الدالة للرئيسية والمحفظة وأرباح اليوم.
async function grandEquity(uid) {
  let spot = 0, fut = 0, stk = 0, pred = 0;
  try { const u = store.findUserById(String(uid)); spot = valueUsd((u && u.balances) || {}); } catch (e) {}
  try {
    const st = await futuresService.state(uid);
    const eq = st && st.equity != null ? Number(st.equity) : NaN;
    if (Number.isFinite(eq)) fut = eq; else fut = valueUsd(futuresBalances(uid));
  } catch (e) { try { fut = valueUsd(futuresBalances(uid)); } catch (_) {} }
  try { stk = await stocksEquityUsd(uid); } catch (e) {}
  try { pred = await predictHoldingsUsd(uid); } catch (e) {}
  const R = (n) => Math.round((Number(n) || 0) * 1e8) / 1e8;
  spot = R(spot); fut = R(fut); stk = R(stk); pred = R(pred);
  return { spotUsd: spot, futuresUsd: fut, stocksUsd: stk, predictUsd: pred, totalUsd: R(spot + fut + stk + pred) };
}
async function equityNow(uid) { return (await grandEquity(uid)).totalUsd; }
async function pnlPrune(uid) {
  // سجلّ اللقطات على مستويين: لقطة كل دقيقتين لآخر 14 يوماً، ثم لقطة واحدة (آخر اليوم) لكل يوم حتى 400 يوم.
  try {
    const now = Date.now();
    const cut = now - 14 * 86400000, keepMax = now - 400 * 86400000;
    await pool.query('DELETE FROM pnl_snapshots WHERE user_id = ? AND ts < ?', [uid, keepMax]);
    const tzOff = -new Date().getTimezoneOffset() * 60000;
    const [rows] = await pool.query(
      'SELECT MAX(ts) AS ts FROM pnl_snapshots WHERE user_id = ? AND ts >= ? AND ts < ? GROUP BY FLOOR((ts + ?) / 86400000)',
      [uid, keepMax, cut, tzOff]);
    const keep = (rows || []).map(function (r) { return Number(r.ts); }).filter(function (n) { return isFinite(n) && n > 0; });
    if (keep.length) {
      const ph = keep.map(function () { return '?'; }).join(',');
      await pool.query(
        'DELETE FROM pnl_snapshots WHERE user_id = ? AND ts >= ? AND ts < ? AND ts NOT IN (' + ph + ')',
        [uid, keepMax, cut].concat(keep));
    }
  } catch (e) {}
}
const PNL_PRUNE_AT = {};
async function pnlTouch(uid) {
  try {
    const [[last]] = await pool.query('SELECT ts FROM pnl_snapshots WHERE user_id = ? ORDER BY ts DESC LIMIT 1', [uid]);
    const ts = Date.now();
    if (last && ts - Number(last.ts) < PNL_SNAP_GAP) return;
    await pool.query('INSERT IGNORE INTO pnl_snapshots (user_id, ts, value) VALUES (?, ?, ?)', [uid, ts, await equityNow(uid)]);
  } catch (e) { /* الجدول قد لا يكون جاهزاً بعد */ }
}
// صافي الإيداع/السحب خلال الفترة: إيداع/شحن داخلة، سحب/تحويل خارجي خارجة.
// المصدر الأول سجلات المخزن، ثم دفتر الأستاذ (كل فرق رصيد يُكتب فيه) لتغطية أي
// حركة لم تظهر في السجلات، مع منع العدّ المزدوج بمطابقة (العملة + المبلغ + الوقت).
function pnlFlowVal(cur, amt) { return valueUsd({ [String(cur || 'USDT').toUpperCase()]: Math.abs(Number(amt) || 0) }); }
function pnlRecTs(o) {
  if (!o) return 0;
  const v = o.at != null ? o.at : (o.ts != null ? o.ts : (o.time != null ? o.time : (o.createdAt != null ? o.createdAt : o.created_at)));
  let t = Number(v); if (!isFinite(t) || t <= 0) return 0;
  if (t < 1e11) t *= 1000; // طابع زمني بالثواني → مللي ثانية
  return t;
}
async function pnlFlowsSince(uid, since, ev) {
  let inflow = 0, outflow = 0;
  const counted = [];
  const mark = (cur, amt, ts) => counted.push({ cur: cur, amt: amt, ts: ts || 0 });
  const emit = (ts, dir, val) => { if (Array.isArray(ev) && ts > 0 && val > 0) ev.push({ ts: ts, dir: dir, val: val }); };
  const already = (cur, amt, ts) => {
    for (let i = 0; i < counted.length; i++) {
      const c = counted[i];
      if (!c || c.cur !== cur) continue;
      if (Math.abs(c.amt - amt) > 1e-6) continue;
      if (Math.abs(c.ts - ts) > 120000) continue;
      counted[i] = null; return true;
    }
    return false;
  };
  // 0) دفتر الأستاذ: يُقرأ مرة واحدة، ومنه نستخرج «الحركات الداخلية» (فوري ↔ عقود ↔ أسهم ↔ توقّع ↔ نسخ).
  //    أي حركة داخلية تُطابق مبلغاً/وقتاً لحركة في سجل المعاملات لا تُحتسب إيداعاً ولا سحباً.
  let lrows = [];
  try { await ledger.ensure(); lrows = (await ledger.historyOf(String(uid), 800)) || []; } catch (e) { lrows = []; }
  const INTERNAL_KINDS = { fut: 1, xfer: 1, conv: 1, trade: 1, copy: 1, fee: 1, adj: 1,
    pred_pool_bet: 1, pred_pool_win: 1, pred_pool_refund: 1 };
  const internalMoves = [];
  for (const l of lrows) {
    const ts = Number(l.created_at || l.createdAt || l.at || 0);
    if (!ts || ts < since - 180000) continue;
    if (!INTERNAL_KINDS[String(l.kind || '')]) continue;
    const a = Math.abs(Number(l.amount) || 0); if (!(a > 0)) continue;
    internalMoves.push({ cur: String(l.currency || 'USDT').toUpperCase(), amt: a, ts: ts });
  }
  const isInternalMove = (cur, amt, ts) => {
    for (let i = 0; i < internalMoves.length; i++) {
      const m = internalMoves[i];
      if (m.cur !== cur) continue;
      if (Math.abs(m.amt - amt) > 1e-6) continue;
      if (Math.abs(m.ts - (ts || 0)) <= 180000) return true;
    }
    return false;
  };
  // 1) ودائع المخزن (إيداع/شحن إدارة) → داخلة
  try {
    for (const d of (store.getDeposits(String(uid)) || [])) {
      const ts = pnlRecTs(d); if (!ts || ts < since) continue;
      const cur = String(d.currency || 'USDT').toUpperCase(), amt = Math.abs(Number(d.amount) || 0);
      if (!(amt > 0)) continue;
      const fvIn = pnlFlowVal(cur, amt); inflow += fvIn; mark(cur, amt, ts); emit(ts, 'in', fvIn);
    }
  } catch (e) {}
  // 2) معاملات المخزن: سحب / تحويل خارجي / خصم إدارة → خارجة
  try {
    for (const t of (store.getTransactions(String(uid)) || [])) {
      const ts = pnlRecTs(t); if (!ts || ts < since) continue;
      const ty = String(t.type || '').toLowerCase();
      if (!/^(withdraw|withdrawal|withdraw_ok|withdraw_request|transfer_out|transfer_external|admin_debit|debit|debit_balance)$/.test(ty)) continue;
      const cur = String(t.currency || 'USDT').toUpperCase(), amt = Math.abs(Number(t.amount) || 0);
      if (!(amt > 0)) continue;
      // التحويل بين محافظ المنصّة نفسها (فوري ↔ عقود ↔ أسهم ↔ توقّع ↔ نسخ) ليس تدفقاً خارجياً:
      // المال ما زال داخل الحساب، ولا يجوز احتسابه سحباً أو إيداعاً في أرباح اليوم.
      if (isInternalMove(cur, amt, ts)) continue;
      const _hint = [t.type, t.direction, t.from, t.to, t.note, t.memo, t.counterparty, t.dest].filter(Boolean).join(' ').toLowerCase();
      if (/futures|fut_|\u0639\u0642\u0648\u062f|stock|\u0623\u0633\u0647\u0645|\u0627\u0633\u0647\u0645|tradfi|internal|spot2fut|fut2spot|copy|\u0646\u0633\u062e|predict|pred_|pool|\u0645\u062c\u0645\u0651\u0639|\u0645\u062c\u0645\u0639|\u062a\u0648\u0642\u0639|\u062a\u0648\u0642\u0651\u0639|earn|funding|convert|swap/.test(_hint)) continue;
      const fvOut = pnlFlowVal(cur, amt); outflow += fvOut; mark(cur, amt, ts); emit(ts, 'out', fvOut);
    }
  } catch (e) {}
  // 3) دفتر الأستاذ: أي إيداع/سحب/شحن إدارة لم يُحسب أعلاه (الحركات الداخلية مستثناة أصلاً — أنواعها ليست dep/wd)
  try {
    for (const l of lrows) {
      const ts = Number(l.created_at || l.createdAt || l.at || 0);
      if (!(ts >= since)) continue;
      const kind = String(l.kind || '');
      const isIn = (kind === 'dep' || kind === 'adm_c');
      const isOut = (kind === 'wd' || kind === 'adm_d');
      if (!isIn && !isOut) continue;
      const cur = String(l.currency || 'USDT').toUpperCase(), amt = Math.abs(Number(l.amount) || 0);
      if (!(amt > 0)) continue;
      if (already(cur, amt, ts)) continue;
      const fvL = pnlFlowVal(cur, amt);
      if (isIn) inflow += fvL; else outflow += fvL;
      mark(cur, amt, ts); emit(ts, isIn ? 'in' : 'out', fvL);
    }
  } catch (e) {}
  return { inflow, outflow };
}
// ---- عنوان إيداع العملات (من إعدادات الخادم فقط) ----
// لا يُولَّد أي عنوان داخل المتصفح إطلاقاً. العنوان يُقرأ من متغيّر بيئة
// بالشكل DEPOSIT_ADDR_<COIN>_<NET> (مثال: DEPOSIT_ADDR_USDT_TRC20)؛ ولو ما كان
// مضبوطاً نرجّع 503 «غير متاح» بدل عرض عنوان شكلُه حقيقي وليس له مفتاح.
app.get('/api/deposit/address', requireUser, (req, res) => {
  const coin = String(req.query.coin || '').toUpperCase().slice(0, 12);
  const net = String(req.query.network || '').toUpperCase().slice(0, 16);
  if (!/^[A-Z0-9]{2,12}$/.test(coin) || !/^[A-Z0-9]{2,16}$/.test(net)) return res.status(400).json({ error: 'bad_request' });
  const key = 'DEPOSIT_ADDR_' + coin + '_' + net;
  const addr = String(process.env[key] || '').trim();
  if (!addr) return res.status(503).json({ error: 'deposit_unavailable', message: 'الإيداع عبر هذه الشبكة غير مفعّل حالياً. لا ترسل أي مبلغ إلى عنوان من خارج التطبيق.' });
  if (!/^[A-Za-z0-9:_\-]{16,110}$/.test(addr)) return res.status(503).json({ error: 'deposit_config_invalid' });
  const memo = String(process.env[key + '_MEMO'] || '').trim();
  const minDep = Number(process.env[key + '_MIN']);
  const conf = Number(process.env[key + '_CONF']);
  const qr = String(process.env[key + '_QR'] || '').trim();
  res.json({
    ok: true,
    address: addr,
    memo: /^[A-Za-z0-9\-]{1,64}$/.test(memo) ? memo : undefined,
    minDeposit: isFinite(minDep) && minDep > 0 ? minDep : undefined,
    confirmations: isFinite(conf) && conf >= 0 ? Math.floor(conf) : undefined,
    qr: /^https:\/\//i.test(qr) ? qr : undefined,
  });
});

app.get('/api/pnl/today', requireUser, async (req, res) => {
  try {
    const uid = req.user.id;
    const now = Date.now();
    const d = new Date();
    const dayStart = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const equity = await equityNow(uid);
    let base = null, baseline = 'new';
    try {
      const [[b]] = await pool.query(
        'SELECT ts, value FROM pnl_snapshots WHERE user_id = ? AND ts < ? ORDER BY ts DESC LIMIT 1', [uid, dayStart]);
      if (b) { base = { ts: Number(b.ts), value: Number(b.value) }; baseline = 'day'; }
    } catch (e) {}
    if (!base) {
      try {
        const [[b2]] = await pool.query(
          'SELECT ts, value FROM pnl_snapshots WHERE user_id = ? AND ts >= ? ORDER BY ts ASC LIMIT 1', [uid, dayStart]);
        if (b2 && Number(b2.ts) < now - 60000) { base = { ts: Number(b2.ts), value: Number(b2.value) }; baseline = 'first'; }
      } catch (e) {}
    }
    if (!base) base = { ts: now, value: equity };
    const since = Math.max(base.ts, dayStart);
    const ev = [];
    const f = await pnlFlowsSince(uid, since, ev);
    const netFlow = +(f.inflow - f.outflow).toFixed(8);
    const pnl = (equity - base.value) - netFlow;
    const baseVal = base.value + netFlow;
    const pct = baseVal > 0 ? (pnl / baseVal) * 100 : 0;
    let spark = [], sparkTs = [], sparkPnl = [];
    try {
      const [rows] = await pool.query(
        'SELECT ts, value FROM pnl_snapshots WHERE user_id = ? AND ts >= ? ORDER BY ts ASC LIMIT 1000', [uid, since]);
      for (const r of rows) {
        const rts = Number(r.ts), rv = Number(r.value);
        let fl = 0;
        for (const e of ev) { if (e.ts <= rts) fl += (e.dir === 'in' ? e.val : -e.val); }
        sparkTs.push(rts);
        spark.push(+rv.toFixed(4));
        sparkPnl.push(+((rv - base.value) - fl).toFixed(4));
      }
    } catch (e) {}
    if (spark.length > 160) {
      const step = Math.ceil(spark.length / 160), sp = [], st2 = [], pn2 = [];
      for (let i = 0; i < spark.length; i += step) { sp.push(spark[i]); st2.push(sparkTs[i]); pn2.push(sparkPnl[i]); }
      const lastI = spark.length - 1;
      if (st2[st2.length - 1] !== sparkTs[lastI]) { sp.push(spark[lastI]); st2.push(sparkTs[lastI]); pn2.push(sparkPnl[lastI]); }
      spark = sp; sparkTs = st2; sparkPnl = pn2;
    }
    if (spark.length < 2) { sparkTs = [since, now]; spark = [base.value, equity]; sparkPnl = [0, +pnl.toFixed(4)]; }
    pnlTouch(uid);
    // تنظيف اللقطات: آخر 14 يوماً بكل التفاصيل، والأقدم لقطة واحدة لكل يوم (حتى 400 يوم)
    if (!PNL_PRUNE_AT[uid] || now - PNL_PRUNE_AT[uid] > 3600000) { PNL_PRUNE_AT[uid] = now; pnlPrune(uid); }
    res.json({
      ok: true,
      pnl: +pnl.toFixed(2), pnlUsd: +pnl.toFixed(2), pnlPct: +pct.toFixed(2),
      equity: +equity.toFixed(2), startValue: +base.value.toFixed(2),
      inflow: +f.inflow.toFixed(2), outflow: +f.outflow.toFixed(2), netFlow: +netFlow.toFixed(2),
      dayStart, since, baseline, spark, sparkTs, sparkPnl
    });
  } catch (e) {
    console.error('[pnl/today]', e.message);
    res.status(500).json({ error: 'server_error' });
  }
});

// ---- نطاق الأرباح اليومية (7 / 30 / 90 يوماً) — رسم تطور الأرباح والبطاقة المشاركة ----
app.get('/api/pnl/range', requireUser, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const uid = req.user.id;
    let days = parseInt(req.query.days, 10);
    if (!isFinite(days) || days < 2) days = 7;
    if (days > 90) days = 90;
    const now = Date.now();
    const d = new Date();
    const todayStart = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const rangeStart = new Date(d.getFullYear(), d.getMonth(), d.getDate() - (days - 1)).getTime();
    const equity = await equityNow(uid);
    const dayKey = function (ts) {
      const x = new Date(ts);
      return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0');
    };
    // قيمة البداية: آخر لقطة قبل بداية الفترة
    let base = null;
    try {
      const [[b]] = await pool.query(
        'SELECT ts, value FROM pnl_snapshots WHERE user_id = ? AND ts < ? ORDER BY ts DESC LIMIT 1', [uid, rangeStart]);
      if (b) base = Number(b.value);
    } catch (e) {}
    let rows = [];
    try {
      const [rr] = await pool.query(
        'SELECT ts, value FROM pnl_snapshots WHERE user_id = ? AND ts >= ? ORDER BY ts ASC', [uid, rangeStart]);
      rows = rr || [];
    } catch (e) {}
    const ev = [];
    try { await pnlFlowsSince(uid, rangeStart, ev); } catch (e) {}
    const snapsByDay = {}, flowByDay = {};
    for (const r of rows) {
      const k = dayKey(Number(r.ts));
      (snapsByDay[k] = snapsByDay[k] || []).push({ ts: Number(r.ts), value: Number(r.value) });
    }
    for (const e of ev) {
      const k = dayKey(e.ts);
      const fl = flowByDay[k] = flowByDay[k] || { in: 0, out: 0 };
      if (e.dir === 'in') fl.in += e.val; else fl.out += e.val;
    }
    const series = [];
    let prev = base, prevSet = base !== null;
    for (let i = 0; i < days; i++) {
      const dd = new Date(d.getFullYear(), d.getMonth(), d.getDate() - (days - 1 - i));
      const dayStart = dd.getTime();
      const key = dayKey(dayStart + 3600000);
      const isToday = i === days - 1;
      const sArr = snapsByDay[key] || [];
      const fl = flowByDay[key] || { in: 0, out: 0 };
      let endVal = isToday ? equity : (sArr.length ? sArr[sArr.length - 1].value : (prevSet ? prev : null));
      let startVal = prevSet ? prev : null;
      if (startVal === null && isToday && sArr.length && Number(sArr[0].ts) < now - 60000) startVal = sArr[0].value;
      let pnl = null, pct = null;
      if (startVal !== null && endVal !== null) {
        const net = fl.in - fl.out;
        const raw = (endVal - startVal) - net;
        pnl = +raw.toFixed(2);
        const bVal = startVal + fl.in;
        pct = bVal > 0 ? +((raw / bVal) * 100).toFixed(2) : 0;
      }
      series.push({ d: key, ts: dayStart, pnl: pnl, pct: pct, end: endVal === null ? null : +Number(endVal).toFixed(2), hasData: !!sArr.length || isToday });
      if (endVal !== null) { prev = endVal; prevSet = true; }
    }
    const valid = series.filter(function (x) { return x.pnl !== null; });
    const total = valid.reduce(function (a, x) { return a + x.pnl; }, 0);
    // «أفضل يوم» = أعلى يوم رابح فقط، و«أسوأ يوم» = أعمق يوم خاسر فقط.
    // يوم واحد فقط (أو كل الأيام موجبة) لا يجوز أن يظهر في الخانتين معاً.
    let best = null, worst = null, upDays = 0, downDays = 0;
    for (const x of valid) {
      if (x.pnl > 0) { upDays++; if (!best || x.pnl > best.pnl) best = x; }
      else if (x.pnl < 0) { downDays++; if (!worst || x.pnl < worst.pnl) worst = x; }
    }
    res.json({
      ok: true, days: days, rangeStart: rangeStart, todayStart: todayStart,
      series: series,
      total: +total.toFixed(2),
      totalPct: (base !== null && base > 0) ? +((total / base) * 100).toFixed(2) : 0,
      bestDay: best ? { d: best.d, pnl: best.pnl } : null,
      worstDay: worst ? { d: worst.d, pnl: worst.pnl } : null,
      upDays: upDays, downDays: downDays, daysWithData: valid.length
    });
  } catch (e) {
    console.error('[pnl/range]', e.message);
    res.status(500).json({ error: 'server_error' });
  }
});

// ---- Futures wallet: read my futures balances ----
app.get('/api/wallet/futures', requireUser, async (req, res) => {
  res.setHeader('Cache-Control','no-store');
  try{const s=await futuresService.state(req.user.id);res.json({ok:true,balances:{USDT:s.cash},walletBalance:s.walletBalance,equity:s.equity,lockedMargin:s.lockedMargin,reservedMargin:s.reservedMargin,unrealizedPnl:s.unrealizedPnl,settlementEnabled:true,reconciliationRequired:false});}
  catch(_){res.status(503).json({error:'futures_balance_unavailable'});}
});

// ---- Futures wallet: apply a signed delta (margin lock / PnL settle) ----
// The futures trading page opens a position by locking margin+fee out of the
// FUTURES wallet, and closes it by crediting back margin +/- PnL. These moves
// touch ONLY the futures wallet (never the spot balance), so the two wallets
// stay fully separated. MONEY SAFETY: futuresApply is atomic and rejects any
// result below zero (money can never be created); rejected over-draws are
// logged to the security log just like the spot path.
app.post('/api/wallet/futures/apply', requireUser, (req, res) => {
  // ═══ حارس سلامة أرصدة العقود ═══ (نفس الفحوص على محفظة العقود)
  const fbal = futuresBalances(req.user.id) || {};
  const g = guardBalanceRequest(
    Object.assign({}, req, { user: Object.assign({}, req.user, { balances: fbal }) }),
    (req.body || {}).deltas, { label: 'futures_apply' }
  );
  if (!g.ok) return res.status(g.status).json({ error: g.error });
  const deltas = g.deltas;
  const fb = futuresApply(req.user.id, deltas);
  if (!fb) {
    logSecurity(req, { kind: 'below_zero_futures', severity: 'critical', detail: 'محاولة خصم من محفظة العقود يتجاوز الرصيد (خلق مال — رُفض) عبر /api/wallet/futures/apply', meta: { deltas, balances: futuresBalances(req.user.id) } });
    return res.status(400).json({ error: 'insufficient_balance' });
  }
  res.json({ ok: true, balances: fb });
});

// ---- My transaction history (audit ledger for THIS user) ----
// Returns the user's own money movements (transfers, trades, deposits) so the
// app can show a personal history. Read-only; never mutates balances.
app.get('/api/wallet/transactions', requireUser, (req, res) => {
  let rows = [];
  try { rows = store.getTransactions(req.user.id) || []; } catch (e) { rows = []; }
  res.setHeader('Cache-Control','no-store');
  res.json({ok:true,transactions:rows.filter(x=>!hiddenFromUserRecord(x))});
});

// ============================================================
//  تحويل العملات (Convert)
// ------------------------------------------------------------
//  السيرفر هو من ينفّذ التحويل فعلياً (وليس المتصفّح): يخصم عملة المصدر
//  ويضيف العملة الهدف بنفس القيمة الدولارية بسعر السوق اللحظي (سعر
//  /api/markets نفسه الذي يراه المستخدم في القوائم)، ثم يسجّل الحركة في
//  دفتر الأستاذ. الخصم والإضافة يتمّان بنداء ذرّي واحد، فأي تجاوز للرصيد
//  يُرفض بالكامل ولا يخلق مالاً من العدم.
// ============================================================
const CONVERT_FEE_PCT = 0;               // رسوم التحويل (0 = بدون رسوم)
const CONVERT_MAX = 1e9;                 // سقف أمان للطلب الواحد
const CONVERT_SYM = /^[A-Z0-9]{2,12}$/;
function convertUsdPrice(sym) {
  const s = String(sym || '').toUpperCase();
  if (!s) return null;
  if (STABLES.has(s)) return 1;
  if (s === 'APX') { const ap = Number(apx.config().price); if (ap > 0) return ap; }   // عملة المنصّة APX: سعرها من محرّك APX نفسه
  // كاش الأسواق يحمل الأزواج كاملة (BTCUSDT)، لذا نبحث عن <العملة>USDT أولاً
  let p = freshPriceOf(s + 'USDT');
  if (!(isFinite(p) && p > 0)) p = freshPriceOf(s);
  if (!(isFinite(p) && p > 0)) {
    const ref = freshPriceOf('USDT' + s);   // زوج معكوس (نادر)
    if (isFinite(ref) && ref > 0) p = 1 / ref;
  }
  return (isFinite(p) && p > 0) ? p : null;
}
function convertFail(res, status, error) { return res.status(status).json({ ok: false, error }); }

// سعر التحويل اللحظي (يستخدمه زر «تحويل» كتقدير مبدئي قبل التأكيد)
/* WALLET_FINANCIAL_CORE_START: fixed-point, transactional wallet operations */
const WALLET_SCALE=100000000n;
function walletUnits(value){
 if(typeof value!=='string'&&typeof value!=='number')throw Error('invalid_amount');
 let s=String(value);if(typeof value==='number'){if(!Number.isFinite(value)||value<0||value>1e12)throw Error('invalid_amount');s=value.toFixed(8);}
 if(!/^\d{1,13}(\.\d{1,8})?$/.test(s))throw Error('invalid_amount');const [a,b='']=s.split('.');return BigInt(a)*WALLET_SCALE+BigInt(b.padEnd(8,'0'));
}
function walletDecimal(n){return `${n/WALLET_SCALE}.${(n%WALLET_SCALE).toString().padStart(8,'0')}`;}
const walletNumber=n=>Number(walletDecimal(n));
const walletFee=n=>(n+199n)/200n;
/* كود حساب Apex: نقارنه دائماً بصيغة موحّدة (بلا مسافات، بأحرف كبيرة، ومع بادئة APX إن كانت ناقصة) — العميل يرسل الكود بأحرف كبيرة دائماً بينما قد يكون محفوظاً بأحرف صغيرة */
function normApexCode(v){let s=String(v==null?'':v).replace(/[\s\u200b-\u200f\u202a-\u202e-]/g,'').toUpperCase();if(/^[0-9A-F]{32}$/.test(s))s='APX'+s;return s;}
const walletNetworks={BTC:['bitcoin'],ETH:['ethereum'],USDT:['ethereum','tron'],USDC:['ethereum','solana'],PEPE:['ethereum'],SHIB:['ethereum'],BNB:['bsc'],SOL:['solana'],TRX:['tron'],DOT:['polkadot'],ADA:['cardano'],DOGE:['dogecoin'],LTC:['litecoin']};
// ---- تأكيد السحب/التحويل الداخلي ببصمة الإصبع (مفتاح دخول) أو كلمة سر المنصة بدل رمز البريد ----
const WITHDRAW_PROOF_WINDOW_MS=180000;
const withdrawProofFails=new Map(),withdrawProofUsed=new Map();
function withdrawProofBlocked(id){const k=String(id),r=withdrawProofFails.get(k);if(!r)return false;if(r.until&&r.until>Date.now())return true;if(Date.now()-r.first>600000)withdrawProofFails.delete(k);return false;}
function withdrawProofFail(id){const k=String(id),now=Date.now();let r=withdrawProofFails.get(k);if(!r||now-r.first>600000)r={n:0,first:now,until:0};r.n++;if(r.n>=5)r.until=now+300000;withdrawProofFails.set(k,r);}
function withdrawProofClear(id){withdrawProofFails.delete(String(id));}
// بصمة الإصبع: العميل ينفّذ تحقق مفتاح الدخول (WebAuthn) عبر مسارات /api/auth/passkeys/login/* ويُرسل التوكن الصادر للتو.
function passkeyProofFresh(token,userId){try{const t=verifyUserToken(token);if(!t||String(t.id)!==String(userId))return false;const now=Date.now();for(const [k,v] of withdrawProofUsed){if(v<now)withdrawProofUsed.delete(k);}const s=String(token);if(withdrawProofUsed.has(s))return false;const dot=s.lastIndexOf('.');if(dot<=0)return false;const payload=Buffer.from(s.slice(0,dot).replace(/-/g,'+').replace(/_/g,'/'),'base64').toString('utf8');const issued=Number(payload.split('.')[1])-TOKEN_TTL_MS;return Number.isFinite(issued)&&now-issued<=WITHDRAW_PROOF_WINDOW_MS&&now-issued>=-60000;}catch(_){return false;}}
function withdrawProofMark(token){if(token)withdrawProofUsed.set(String(token),Date.now()+WITHDRAW_PROOF_WINDOW_MS+60000);}
class WalletFinancialService{
 constructor({pool,store,quote,sendOtp,secret,queue,waitLegacy,onCommit,onFailure,now=()=>Date.now(),randomCode=()=>String(randomInt(0,1000000)).padStart(6,'0')}){Object.assign(this,{pool,store,quote,sendOtp,secret,queue,waitLegacy,onCommit,onFailure,now,randomCode});this.failed=false;}
 async init(){
  const tables=[
   'CREATE TABLE IF NOT EXISTS apex_wallet_requests (user_id VARCHAR(64) NOT NULL,request_key VARCHAR(80) NOT NULL,request_hash CHAR(64) NOT NULL,kind VARCHAR(20) NOT NULL,status VARCHAR(24) NOT NULL,payload LONGTEXT NOT NULL,result LONGTEXT NULL,created_at BIGINT NOT NULL,updated_at BIGINT NOT NULL,PRIMARY KEY(user_id,request_key),INDEX wallet_requests_created(user_id,created_at)) ENGINE=InnoDB',
   'CREATE TABLE IF NOT EXISTS apex_wallet_otps (user_id VARCHAR(64) NOT NULL,request_key VARCHAR(80) NOT NULL,code_hash CHAR(64) NOT NULL,expires_at BIGINT NOT NULL,attempts INT NOT NULL DEFAULT 0,sent_at BIGINT NOT NULL,PRIMARY KEY(user_id,request_key)) ENGINE=InnoDB',
   'CREATE TABLE IF NOT EXISTS apex_wallet_fee_totals (currency VARCHAR(16) PRIMARY KEY,amount DECIMAL(30,8) NOT NULL DEFAULT 0,updated_at BIGINT NOT NULL) ENGINE=InnoDB',
   'CREATE TABLE IF NOT EXISTS wx_ledger (id BIGINT AUTO_INCREMENT PRIMARY KEY,user_id VARCHAR(64) NOT NULL,currency VARCHAR(16) NOT NULL,amount DECIMAL(30,10) NOT NULL,kind VARCHAR(32) NOT NULL,ref VARCHAR(191) NULL,note VARCHAR(255) NULL,created_at BIGINT NOT NULL,INDEX idx_user(user_id),INDEX idx_created(created_at)) ENGINE=InnoDB',
   'CREATE TABLE IF NOT EXISTS wx_balances (user_id VARCHAR(64) NOT NULL,currency VARCHAR(16) NOT NULL,balance DECIMAL(30,10) NOT NULL DEFAULT 0,updated_at BIGINT NULL,PRIMARY KEY(user_id,currency)) ENGINE=InnoDB'
  ];for(const sql of tables)await this.pool.query(sql);
 }
 checkKey(key){if(typeof key!=='string'||!/^[-a-zA-Z0-9]{20,80}$/.test(key))throw Error('idempotency_key_required');}
 normalize(b,kind){
  this.checkKey(b.requestKey);const coin=String(kind==='convert'?b.from:b.currency||'');if(!/^[A-Z0-9]{2,12}$/.test(coin))throw Error('unsupported_currency');
  const gross=walletUnits(b.amount);if(gross<=0n||gross>1000000000000n*WALLET_SCALE)throw Error('invalid_amount');const fee=walletFee(gross);if(fee>=gross)throw Error('amount_too_small');
  const out={kind,currency:coin,amount:walletDecimal(gross),requestKey:b.requestKey};
  if(kind==='convert'){const to=String(b.to||'');if(!/^[A-Z0-9]{2,12}$/.test(to)||to===coin)throw Error('bad_pair');out.to=to;}
  else{out.address=String(b.address||'').trim();out.network=String(b.network||'');out.memo=String(b.memo||'').trim();if(out.network==='internal')out.address=normApexCode(out.address);if(out.address.length<6||out.address.length>120||out.memo.length>80||/[\x00-\x1f]/.test(out.address+out.memo))throw Error('bad_address');if(out.network!=='internal'&&!(walletNetworks[coin]||[]).includes(out.network))throw Error('unsupported_network');this.validateAddress(out);}
  return out;
 }
 validateAddress(b){const a=b.address,n=b.network;let valid=false;
  if(n==='internal')valid=/^APX[a-f0-9]{32}$/i.test(a);
  else if(n==='ethereum'||n==='bsc')valid=/^0x[a-fA-F0-9]{40}$/.test(a);
  else if(n==='tron')valid=/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(a);
  else if(n==='bitcoin')valid=/^(bc1[ac-hj-np-z02-9]{25,87}|[13][1-9A-HJ-NP-Za-km-z]{25,34})$/.test(a);
  else if(n==='solana')valid=/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(a);
  else if(n==='polkadot')valid=/^[1-9A-HJ-NP-Za-km-z]{47,48}$/.test(a);
  else if(n==='cardano')valid=/^addr1[ac-hj-np-z02-9]{50,110}$/.test(a);
  else if(n==='dogecoin')valid=/^D[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(a);
  else if(n==='litecoin')valid=/^(ltc1[ac-hj-np-z02-9]{25,87}|[LM3][1-9A-HJ-NP-Za-km-z]{25,34})$/.test(a);
  if(!valid)throw Error('bad_address');
 }
 hash(b){return createHash('sha256').update(JSON.stringify(b)).digest('hex');}
 otpHash(id,key,code){return createHmac('sha256',this.secret).update(`${id}|${key}|${code}`).digest('hex');}
 async get(id,key){this.checkKey(key);const [rows]=await this.pool.query('SELECT request_hash,kind,status,payload,result FROM apex_wallet_requests WHERE user_id=? AND request_key=?',[String(id),key]);if(!rows.length)return {ok:true,status:'not_found'};const r=rows[0];return {ok:true,requestKey:key,status:r.status,kind:r.kind,operation:JSON.parse(r.payload),...(r.result?{result:JSON.parse(r.result)}:{})};}
 async history(id){const [rows]=await this.pool.query('SELECT request_key,kind,status,payload,result,created_at FROM apex_wallet_requests WHERE user_id=? ORDER BY created_at DESC LIMIT 30',[String(id)]);return rows.map(r=>({requestKey:r.request_key,kind:r.kind,status:r.status,createdAt:r.created_at,operation:JSON.parse(r.payload),result:r.result?JSON.parse(r.result):null}));}
 async preview(from,to,value){if(!/^[A-Z0-9]{2,12}$/.test(from)||! /^[A-Z0-9]{2,12}$/.test(to)||from===to)throw Error('bad_pair');const gross=walletUnits(value),fee=walletFee(gross);if(gross<=fee)throw Error('amount_too_small');const {fromPrice,toPrice}=await this.quote(from,to),pf=walletUnits(fromPrice),pt=walletUnits(toPrice);if(pf<=0n||pt<=0n)throw Error('price_unavailable');const receive=(gross-fee)*pf/pt;if(receive<=0n)throw Error('amount_too_small');return {ok:true,from,to,amount:walletNumber(gross),fee:walletNumber(fee),feeCurrency:from,feePct:0.5,netAmount:walletNumber(gross-fee),receive:walletNumber(receive),receiveDecimal:walletDecimal(receive),priceFrom:walletNumber(pf),priceTo:walletNumber(pt)};}
 async prepareWithdrawal(user,b){const body=this.normalize(b,'withdraw'),id=String(user.id),hash=this.hash(body);await this.initReady;return this.queue(async()=>{
  if(this.failed)throw Error('wallet_reconciliation_required');let conn;try{
   conn=await this.pool.getConnection();await conn.beginTransaction();
   const [requests]=await conn.query('SELECT request_hash,status,result FROM apex_wallet_requests WHERE user_id=? AND request_key=? FOR UPDATE',[id,body.requestKey]);if(requests.length&&requests[0].request_hash!==hash)throw Error('idempotency_conflict');if(requests[0]?.status==='committed'){await conn.rollback();return {ok:true,alreadyCompleted:true,result:JSON.parse(requests[0].result)};}
   const [active]=await conn.query('SELECT sent_at FROM apex_wallet_otps WHERE user_id=? ORDER BY sent_at DESC LIMIT 1 FOR UPDATE',[id]);if(active.length&&this.now()-Number(active[0].sent_at)<60000)throw Error('otp_cooldown');
   const source=this.store.findUserById(id);const gross=walletUnits(body.amount);if(!source||gross>walletUnits(Number(source.balances?.[body.currency]||0)))throw Error('insufficient_balance');
   const code=this.randomCode();await conn.query('INSERT INTO apex_wallet_requests (user_id,request_key,request_hash,kind,status,payload,result,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE updated_at=VALUES(updated_at)',[id,body.requestKey,hash,'withdraw','prepared',JSON.stringify(body),null,this.now(),this.now()]);
   await conn.query('DELETE FROM apex_wallet_otps WHERE user_id=?',[id]);await conn.query('INSERT INTO apex_wallet_otps (user_id,request_key,code_hash,expires_at,attempts,sent_at) VALUES (?,?,?,?,?,?)',[id,body.requestKey,this.otpHash(id,body.requestKey,code),this.now()+300000,0,this.now()]);await conn.commit();
   try{const sent=await this.sendOtp({to:user.email,code,amount:walletNumber(gross),currency:body.currency});if(sent===false)throw Error('mail_unavailable');}catch(_){await this.pool.query('DELETE FROM apex_wallet_otps WHERE user_id=? AND request_key=?',[id,body.requestKey]);throw Error('mail_unavailable');}
   return {ok:true,sent:true,requestKey:body.requestKey,expiresInSec:300,feePct:0.5,fee:walletNumber(walletFee(gross)),netAmount:walletNumber(gross-walletFee(gross))};
  }catch(e){if(conn)try{await conn.rollback();}catch(_){}throw e;}finally{conn?.release();}
 });}
 async execute(user,b,kind,lockedFor){const rawProof=(kind==='withdraw'&&b&&b.proof&&typeof b.proof==='object')?{type:String(b.proof.type||''),password:typeof b.proof.password==='string'?b.proof.password:'',token:typeof b.proof.token==='string'?b.proof.token:''}:null;const body=this.normalize(b,kind),id=String(user.id),hash=this.hash(body);await this.initReady;return this.queue(async()=>{
  if(this.failed)throw Error('wallet_reconciliation_required');await this.waitLegacy();let conn,commitAttempted=false,committed=false;
  try{conn=await this.pool.getConnection();await conn.beginTransaction();
   const [requests]=await conn.query('SELECT request_hash,status,result FROM apex_wallet_requests WHERE user_id=? AND request_key=? FOR UPDATE',[id,body.requestKey]);if(requests.length&&requests[0].request_hash!==hash)throw Error('idempotency_conflict');if(requests[0]?.status==='committed'){await conn.rollback();return {...JSON.parse(requests[0].result),replayed:true};}
   const [identity]=await conn.query('SELECT status,frozen,password FROM users WHERE id=? FOR UPDATE',[id]);if(!identity.length||identity[0].status==='banned'||Number(identity[0].frozen))throw Error('account_restricted');if(identity[0].status!=='approved')throw Error('account_not_approved');
   let withdrawProof='';
   if(kind==='withdraw'){
    if(rawProof){
     if(withdrawProofBlocked(id))throw Error('second_factor_locked');
     let proofOk=false;
     if(rawProof.type==='password'){const pw=rawProof.password;proofOk=pw.length>0&&pw.length<=200&&verifyPassword(pw,identity[0].password).ok;}
     else if(rawProof.type==='passkey'){proofOk=passkeyProofFresh(rawProof.token,id);}
     if(!proofOk){withdrawProofFail(id);throw Error('second_factor_invalid');}
     withdrawProofClear(id);withdrawProof=rawProof.type;
    }else{
     const [rows]=await conn.query('SELECT code_hash,expires_at,attempts FROM apex_wallet_otps WHERE user_id=? AND request_key=? FOR UPDATE',[id,body.requestKey]);const o=rows[0];if(!o||this.now()>Number(o.expires_at))throw Error('otp_expired');if(Number(o.attempts)>=5)throw Error('otp_attempts_exceeded');
     const otp=String(b.otp||'');const actual=this.otpHash(id,body.requestKey,otp);if(!/^\d{6}$/.test(otp)||!timingSafeEqual(Buffer.from(actual),Buffer.from(o.code_hash))){await conn.query('UPDATE apex_wallet_otps SET attempts=attempts+1 WHERE user_id=? AND request_key=?',[id,body.requestKey]);await conn.commit();throw Error('otp_invalid');}
     withdrawProof='otp';
    }
   }
   // Shared platform snapshot is locked and committed with all financial rows.
   const [snap]=await conn.query('SELECT v FROM kv_store WHERE k=? FOR UPDATE',['apex-data.json']);if(!snap.length)throw Error('wallet_snapshot_missing');
   const data=JSON.parse(String(snap[0].v));const financial=x=>JSON.stringify((x.users||[]).map(u=>[String(u.id),u.balances||{},u.transactions||[]]));if(financial(data)!==financial(this.store.db))throw Error('wallet_reconciliation_required');const u=data.users.find(x=>String(x.id)===id);if(!u)throw Error('account_not_found');const sourceBalance=walletUnits(Number(u.balances?.[body.currency]||0));const gross=walletUnits(body.amount),fee=walletFee(gross),net=gross-fee;const locked=walletUnits(Number(lockedFor(id,body.currency)||0));if(sourceBalance<gross+locked)throw Error('insufficient_balance');
   let receive=net,recipient=null,quote=null;
   if(kind==='convert'){quote=await this.preview(body.currency,body.to,body.amount);receive=walletUnits(quote.receiveDecimal);}
   else if(body.network==='internal'){recipient=data.users.find(x=>normApexCode(x.depositAddress)===normApexCode(body.address));if(!recipient||String(recipient.id)===id)throw Error('invalid_recipient');const [ri]=await conn.query('SELECT status,frozen FROM users WHERE id=? FOR UPDATE',[String(recipient.id)]);if(!ri.length||ri[0].status==='banned'||Number(ri[0].frozen))throw Error('recipient_restricted');}
   const changes=new Map();const remember=(account,currency,before,after)=>changes.set(String(account.id)+'|'+currency,{account,currency,before,after});
   u.balances={...(u.balances||{}),[body.currency]:walletNumber(sourceBalance-gross)};remember(u,body.currency,sourceBalance,sourceBalance-gross);
   if(kind==='convert'){const old=walletUnits(Number(u.balances[body.to]||0));u.balances[body.to]=walletNumber(old+receive);remember(u,body.to,old,old+receive);}
   else if(recipient){const old=walletUnits(Number(recipient.balances?.[body.currency]||0));recipient.balances={...(recipient.balances||{}),[body.currency]:walletNumber(old+net)};remember(recipient,body.currency,old,old+net);}
   const at=this.now(),ref=body.requestKey,result={ok:true,requestKey:ref,kind,currency:body.currency,amount:walletNumber(gross),fee:walletNumber(fee),feeCurrency:body.currency,feePct:0.5,netAmount:walletNumber(net),receive:walletNumber(receive),status:kind==='withdraw'&&!recipient?'pending_external':'completed',delivered:!!recipient,balances:u.balances,...(kind==='convert'?{from:body.currency,to:body.to}:{}),...(kind==='withdraw'?{network:body.network,address:body.address,memo:body.memo,...(withdrawProof?{confirmedWith:withdrawProof}:{})}:{})};
   // Seed ledger discrepancy from the already-established platform balance, never from a richer source.
   for(const change of changes.values()){
    const uid=String(change.account.id),cur=change.currency;const [sums]=await conn.query('SELECT COALESCE(SUM(amount),0) AS balance FROM wx_ledger WHERE user_id=? AND currency=?',[uid,cur]);const existing=walletUnitsSigned(String(sums[0]?.balance||'0'));const adjustment=change.before-existing;if(adjustment!==0n)await this.writeLedger(conn,uid,cur,adjustment,'wallet_baseline',ref,'توحيد رصيد المحفظة الحالي',at);
    await conn.query('INSERT INTO wx_balances (user_id,currency,balance,updated_at) VALUES (?,?,?,?) ON DUPLICATE KEY UPDATE balance=VALUES(balance),updated_at=VALUES(updated_at)',[uid,cur,walletDecimal(change.after),at]);
    await conn.query('INSERT INTO wallets (user_id,currency,balance,locked_balance,updated_at) VALUES (?,?,?,?,NOW()) ON DUPLICATE KEY UPDATE balance=VALUES(balance),locked_balance=VALUES(locked_balance),updated_at=NOW()',[change.account.uid||uid,cur,walletDecimal(change.after),String(lockedFor(uid,cur)||0)]);
   }
   if(kind==='convert'){await this.writeLedger(conn,id,body.currency,-net,'conv',ref,'تحويل عملات',at);await this.writeLedger(conn,id,body.currency,-fee,'wallet_fee',ref,'رسوم التحويل 0.5%',at);}else{await this.writeLedger(conn,id,body.currency,-gross,'wd',ref,`سحب ${walletDecimal(gross)} ${body.currency} — وصل ${walletDecimal(net)} ${body.currency} بعد عمولة 0.5%`,at);}
   if(kind==='convert')await this.writeLedger(conn,id,body.to,receive,'conv',ref,'استلام التحويل',at);else if(recipient)await this.writeLedger(conn,String(recipient.id),body.currency,net,'dep',ref,'تحويل وارد',at);
   await conn.query('INSERT INTO apex_wallet_fee_totals (currency,amount,updated_at) VALUES (?,?,?) ON DUPLICATE KEY UPDATE amount=amount+VALUES(amount),updated_at=VALUES(updated_at)',[body.currency,walletDecimal(fee),at]);
   const tx={id:ref,type:kind,amount:walletNumber(kind==='convert'?receive:gross),currency:kind==='convert'?body.to:body.currency,at,status:result.status,requestKey:ref,fee:walletNumber(fee),feeCurrency:body.currency,grossAmount:walletNumber(gross),netAmount:walletNumber(net),note:kind==='convert'?`تحويل ${walletDecimal(gross)} ${body.currency} إلى ${walletDecimal(receive)} ${body.to}`:`سحب ${walletDecimal(gross)} ${body.currency} — وصل ${walletDecimal(net)} ${body.currency} بعد عمولة 0.5%`,address:body.address||'',network:body.network||''};
   u.transactions=Array.isArray(u.transactions)?u.transactions:[];if(kind==='convert')u.transactions.push(tx,{id:ref+'-fee',type:'wallet_fee',amount:-walletNumber(fee),currency:body.currency,at,status:'completed',requestKey:ref,note:'رسوم 0.5%'});else u.transactions.push(tx);
   if(recipient){recipient.transactions=Array.isArray(recipient.transactions)?recipient.transactions:[];recipient.transactions.push({id:ref+'-in',type:'deposit',amount:walletNumber(net),currency:body.currency,at,status:'completed',requestKey:ref,note:'تحويل وارد'});}
   await conn.query('INSERT INTO apex_wallet_requests (user_id,request_key,request_hash,kind,status,payload,result,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE status=VALUES(status),result=VALUES(result),updated_at=VALUES(updated_at)',[id,ref,hash,kind,'committed',JSON.stringify(body),JSON.stringify(result),at,at]);
   if(kind==='withdraw')await conn.query('DELETE FROM apex_wallet_otps WHERE user_id=? AND request_key=?',[id,ref]);
   await conn.query('INSERT INTO kv_store (k,v,updated_at) VALUES (?,?,?) ON DUPLICATE KEY UPDATE v=VALUES(v),updated_at=VALUES(updated_at)',['apex-data.json',JSON.stringify(data),at]);
   commitAttempted=true;await conn.commit();committed=true;if(withdrawProof==='passkey'&&rawProof)withdrawProofMark(rawProof.token);this.mirror(data);return result;
  }catch(e){if(conn&&!committed)try{await conn.rollback();}catch(_){}
   if(commitAttempted&&!committed){try{const saved=await this.get(id,body.requestKey);if(saved.status==='committed'){const [rows]=await this.pool.query('SELECT v FROM kv_store WHERE k=?',['apex-data.json']);if(!rows.length)throw Error('wallet_reconciliation_required');this.mirror(JSON.parse(rows[0].v));return {...saved.result,replayed:true};}}catch(_){this.failed=true;this.onFailure();}throw Error('operation_uncertain');}
   throw e;
  }finally{conn?.release();}
 });}
 mirror(data){for(const saved of data.users){const u=this.store.findUserById(String(saved.id));if(u){u.balances=saved.balances;u.transactions=saved.transactions;}}
  _lastSnapshotHash['apex-data.json']=_persistHash(JSON.stringify(data));_snapshotBaseline.set('apex-data.json',JSON.stringify(data));try{this.store._save();}catch(_){}this.onCommit();
 }
 async writeLedger(conn,id,currency,units,kind,ref,note,at){const value=units<0n?'-'+walletDecimal(-units):walletDecimal(units);await conn.query('INSERT INTO wx_ledger (user_id,currency,amount,kind,ref,note,created_at) VALUES (?,?,?,?,?,?,?)',[id,currency,value,kind,ref,note,at]);}
}
function walletUnitsSigned(value){const s=String(value);return s.startsWith('-')?-walletUnits(s.slice(1).replace(/(\.\d{8})\d*$/,'$1')):walletUnits(s.replace(/(\.\d{8})\d*$/,'$1'));}
/* WALLET_FINANCIAL_CORE_END */

/* WALLET_FINANCIAL_INTEGRATION_START */
let walletFinancialService;
async function walletFinancialQueue(fn){
 if(PERSIST_RO||futuresService?.failed)throw Error('wallet_reconciliation_required');
 if(!futuresService)throw Error('wallet_storage_unavailable');
 return futuresService.snapshotWrite(async()=>{
  if(futuresService.failed||walletFinancialService?.failed)throw Error('wallet_reconciliation_required');
  futuresService.locked=true;
  try{return await fn();}finally{futuresService.locked=!!futuresService.failed||!!walletFinancialService?.failed;}
 });
}
async function walletFinancialPrices(from,to){await requireFreshMarketSymbols([from+'USDT',to+'USDT']);const pf=convertUsdPrice(from),pt=convertUsdPrice(to);if(!(pf>0&&pt>0))throw Error('price_unavailable');return {fromPrice:pf,toPrice:pt};}
walletFinancialService=new WalletFinancialService({pool,store,quote:walletFinancialPrices,sendOtp:async data=>{if(!mailReallyConfigured())throw Error('mail_unavailable');return sendOtp({...data,purpose:'withdraw'});},secret:SESSION_SECRET,queue:walletFinancialQueue,
 waitLegacy:async()=>{while(_walletLedgerWrites.size)await Promise.allSettled([..._walletLedgerWrites]);},
 onCommit:()=>{try{walletSummaryCache.clear();}catch(_){}},
 onFailure:()=>{futuresService.failed=true;futuresService.locked=true;},
});
walletFinancialService.initReady=(async()=>{await _walletBootReady;if(!await ledger.ensure())throw Error('wallet_storage_unavailable');if(!await ensureWalletsUnique())throw Error('wallet_storage_unavailable');await walletFinancialService.init();})();
walletFinancialService.initReady.catch(e=>{walletFinancialService.failed=true;console.error('[wallet-financial-init]',e.message);});
const apxSettlement=new ApxSettlement({pool,store,queue:walletFinancialQueue,
 ready:()=>walletFinancialService.initReady,
 waitLegacy:async()=>{while(_walletLedgerWrites.size)await Promise.allSettled([..._walletLedgerWrites]);},
 market:()=>apx.config(),feeRate:SPOT_FEE_RATE,
 validOrder:(id)=>orders.some(o=>o.id===id&&o.status==='open'),
 locked:(id,currency,exceptId)=>orders.filter(o=>String(o.userId)===String(id)&&o.status==='open'&&o.id!==exceptId&&o.reserve?.ccy===currency).reduce((sum,o)=>sum+Number(o.reserve.amount||0),0),
 mirror:data=>walletFinancialService.mirror(data),
 onFailure:()=>{walletFinancialService.failed=true;futuresService.failed=true;futuresService.locked=true;},
});
const walletFinancialLimiter=rateLimit({windowMs:60000,max:20,standardHeaders:true,legacyHeaders:false,message:{ok:false,error:'too_many_requests'}});
async function walletFinancialReady(req,res,next){res.setHeader('Cache-Control','no-store');try{await walletFinancialService.initReady;if(walletFinancialService.failed||PERSIST_RO)throw Error('wallet_storage_unavailable');next();}catch(_){res.status(503).json({ok:false,error:'wallet_storage_unavailable'});}}
function walletFinancialError(res,e){const bad=new Set(['invalid_amount','unsupported_currency','unsupported_network','bad_address','bad_pair','amount_too_small','bad_pair','idempotency_key_required','idempotency_conflict','insufficient_balance','account_not_found','invalid_recipient','recipient_restricted','otp_cooldown','otp_invalid','otp_expired','otp_attempts_exceeded','account_restricted','account_not_approved','price_unavailable','mail_unavailable','second_factor_invalid','second_factor_locked']);const code=bad.has(e.message)?e.message:(e.message==='operation_uncertain'?'operation_uncertain':'wallet_storage_unavailable');return res.status(['operation_uncertain','wallet_storage_unavailable','price_unavailable','mail_unavailable'].includes(code)?503:409).json({ok:false,error:code});}
app.get('/api/wallet/operation',requireUser,walletFinancialReady,async(req,res)=>{try{res.json(await walletFinancialService.get(req.user.id,String(req.query.key||'')));}catch(e){walletFinancialError(res,e);}});
app.get('/api/wallet/operations',requireUser,walletReportReady,async(req,res)=>{try{res.json({ok:true,operations:await walletFinancialService.history(req.user.id)});}catch(e){walletFinancialError(res,e);}});
app.get('/api/wallet/fee-policy',requireUser,(req,res)=>{res.setHeader('Cache-Control','private,max-age=300');res.json({ok:true,convertPct:0.5,withdrawPct:0.5,deductedFromAmount:true,networks:walletNetworks});});
app.get('/api/wallet/coin-chart',strictLimiter,requireUser,async(req,res)=>{
 const coin=String(req.query.coin||'').toUpperCase(),range=String(req.query.range||'1d');
 if(!/^[A-Z0-9]{2,12}$/.test(coin)||!['1d','1w','1m'].includes(range))return res.status(400).json({ok:false,error:'bad_request'});
 try{const interval=range==='1d'?'15m':range==='1w'?'1h':'4h',limit=range==='1d'?96:range==='1w'?168:180;let bars;
  if(coin==='APX')bars=await apxMonthBars(interval,limit);
  else if(['USDT','USDC','FDUSD','DAI'].includes(coin)){const now=Date.now(),step=range==='1d'?900000:range==='1w'?3600000:14400000;bars=Array.from({length:limit},(_,i)=>[now-(limit-1-i)*step,1,1,1,1]);}
  else{let timer;try{bars=await Promise.race([bproxy.get('/api/v3/klines',{symbol:coin+'USDT',interval,limit},60000),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('price_unavailable')),10000);})]);}finally{clearTimeout(timer);}}
  const points=(bars||[]).filter(r=>Array.isArray(r)&&Number(r[0])>0&&Number(r[4])>0).map(r=>({time:Number(r[0]),price:Number(r[4])}));if(points.length<2)throw Error('price_unavailable');res.setHeader('Cache-Control','private,max-age=30');res.json({ok:true,coin,range,points});
 }catch(_){res.status(503).json({ok:false,error:'price_unavailable'});}
});
app.get('/api/admin/wallet-fees',requireAdmin,walletFinancialReady,async(req,res)=>{try{const [rows]=await pool.query('SELECT currency,amount,updated_at FROM apex_wallet_fee_totals');res.json({ok:true,fees:rows});}catch(e){walletFinancialError(res,e);}});
/* WALLET_REPORTING_START: authenticated read-only reporting; never credits or debits funds. */
async function walletReportReady(req,res,next){res.setHeader('Cache-Control','no-store');try{await walletFinancialService.initReady;next();}catch(_){res.status(503).json({ok:false,error:'wallet_storage_unavailable'});}}
function walletReportFilters(q,admin=false){
 const limit=Math.min(100,Math.max(1,Number.parseInt(q.limit,10)||25)),offset=Math.max(0,Math.min(1000000,Number.parseInt(q.offset,10)||0));
 const type=String(q.type||''),currency=String(q.currency||'').toUpperCase(),userId=admin?String(q.userId||'').trim():'';
 if(type&&!['convert','withdraw'].includes(type))throw Error('bad_report_filter');if(currency&&!/^[A-Z0-9]{2,12}$/.test(currency))throw Error('bad_report_filter');if(userId&&!/^\d{1,20}$/.test(userId))throw Error('bad_report_filter');
 const parseDate=v=>{if(!v)return null;const str=String(v);if(!/^\d{4}-\d{2}-\d{2}$/.test(str))throw Error('bad_report_filter');const t=Date.parse(str+'T00:00:00Z');if(!Number.isFinite(t)||new Date(t).toISOString().slice(0,10)!==str)throw Error('bad_report_filter');return t;};
 const from=parseDate(q.from),end=parseDate(q.to),to=end===null?null:end+86400000;if(from!==null&&to!==null&&from>=to)throw Error('bad_report_filter');
 return {limit,offset,type,currency,userId,from,to};
}
function walletReportWhere(f,{id=null,committed=false,coinMatchesTo=false}={}){
 const clauses=["r.kind IN ('convert','withdraw')"],params=[];if(id!==null){clauses.push('r.user_id=?');params.push(String(id));}if(committed)clauses.push("r.status='committed'");
 if(f.type){clauses.push('r.kind=?');params.push(f.type);}if(f.userId){clauses.push('r.user_id=?');params.push(f.userId);}if(f.currency){clauses.push(coinMatchesTo?"(JSON_UNQUOTE(JSON_EXTRACT(r.payload,'$.currency'))=? OR JSON_UNQUOTE(JSON_EXTRACT(r.payload,'$.to'))=?)":"JSON_UNQUOTE(JSON_EXTRACT(r.payload,'$.currency'))=?");params.push(f.currency);if(coinMatchesTo)params.push(f.currency);}
 if(f.from!==null){clauses.push('r.created_at>=?');params.push(f.from);}if(f.to!==null){clauses.push('r.created_at<?');params.push(f.to);}return {sql:clauses.join(' AND '),params};
}
function walletReportRow(r){const operation=JSON.parse(r.payload),result=r.result?JSON.parse(r.result):null;return {requestKey:r.request_key,userId:String(r.user_id),kind:r.kind,status:r.status,createdAt:Number(r.created_at),updatedAt:Number(r.updated_at),operation,result};}
function walletReportError(res,e){if(e.message==='bad_report_filter')return res.status(400).json({ok:false,error:'bad_report_filter'});console.error('[wallet-report]',e.message);return res.status(503).json({ok:false,error:'wallet_storage_unavailable'});}
app.get('/api/wallet/transaction-history',strictLimiter,requireUser,walletReportReady,async(req,res)=>{
 let conn;try{const f=walletReportFilters(req.query),w=walletReportWhere(f,{id:req.user.id,coinMatchesTo:true});conn=await pool.getConnection();await conn.beginTransaction();
  const [counts]=await conn.query('SELECT COUNT(*) AS total FROM apex_wallet_requests r WHERE '+w.sql,w.params);
  const [rows]=await conn.query('SELECT r.user_id,r.request_key,r.kind,r.status,r.payload,r.result,r.created_at,r.updated_at FROM apex_wallet_requests r WHERE '+w.sql+' ORDER BY r.created_at DESC,r.request_key DESC LIMIT ? OFFSET ?',[...w.params,f.limit,f.offset]);
  await conn.commit();res.json({ok:true,operations:rows.map(walletReportRow),total:Number(counts[0]?.total||0),limit:f.limit,offset:f.offset});
 }catch(e){if(conn)try{await conn.rollback();}catch(_){}walletReportError(res,e);}finally{conn?.release();}
});
app.get('/api/admin/wallet-fee-report',strictLimiter,requireAdmin,walletReportReady,async(req,res)=>{
 let conn;try{const f=walletReportFilters(req.query,true),w=walletReportWhere(f,{committed:true});conn=await pool.getConnection();await conn.beginTransaction();
  const [counts]=await conn.query('SELECT COUNT(*) AS total FROM apex_wallet_requests r WHERE '+w.sql,w.params);
  // Only actually committed fee ledger entries count. Pending OTP requests do not earn fees.
  const [summary]=await conn.query("SELECT l.currency,r.kind,CAST(-SUM(l.amount) AS DECIMAL(30,8)) AS amount,COUNT(DISTINCT r.user_id,r.request_key) AS operations FROM wx_ledger l JOIN apex_wallet_requests r ON r.user_id=l.user_id AND r.request_key=l.ref WHERE l.kind='wallet_fee' AND "+w.sql+' GROUP BY l.currency,r.kind ORDER BY l.currency,r.kind',w.params);
  const [rows]=await conn.query('SELECT r.user_id,r.request_key,r.kind,r.status,r.payload,r.result,r.created_at,r.updated_at FROM apex_wallet_requests r WHERE '+w.sql+' ORDER BY r.created_at DESC,r.request_key DESC LIMIT ? OFFSET ?',[...w.params,f.limit,f.offset]);
  const [balances]=await conn.query('SELECT currency,CAST(amount AS CHAR) AS amount,updated_at FROM apex_wallet_fee_totals ORDER BY currency');
  await conn.commit();res.json({ok:true,feePct:0.5,summary:summary.map(r=>({currency:r.currency,kind:r.kind,amount:String(r.amount),operations:Number(r.operations)})),fees:balances.map(r=>({currency:r.currency,amount:String(r.amount),updatedAt:Number(r.updated_at)})),operations:rows.map(walletReportRow),total:Number(counts[0]?.total||0),limit:f.limit,offset:f.offset,timeZone:'UTC'});
 }catch(e){if(conn)try{await conn.rollback();}catch(_){}walletReportError(res,e);}finally{conn?.release();}
});
/* WALLET_REPORTING_END */

/* WALLET_FINANCIAL_INTEGRATION_END */

/* ===== PREDICT_POOL_START =====
   نظام توقعات المباريات (Pool) — مراهنة مجمّعة 1X2 فوق بطاقات «توقّع» نفسها:
   • الخيارات: home (فوز الفريق الأول) / draw (تعادل) / away (فوز الفريق الثاني).
   • كل توقّع يخصم من رصيد USDT الفعلي (نفس kv_store + wx_ledger/wx_balances/wallets).
   • تُقفل التوقعات فوراً عند بدء المباراة (live) أو عند kickoff_at + 5 دقائق كحد أقصى أو عند locked/finished/void — المنع من السيرفر (409 predictions_locked).
   • التسوية: total_pool → fee_amount = round(total_pool × fee_rate) → payout_pool يوزّع على أصحاب الخيار الفائز
     بنسبة (stake / winning_pool) × payout_pool. لا فائز (winning_pool = 0) → كامل المجمّع للمنصة (fee_amount = total_pool, payout_pool = 0). إلغاء المباراة (void) → إرجاع كامل بلا عمولة.
   • عمولة المنصة تُسجّل في prediction_pool_admin_fees (match_id, total_pool, fee_rate, fee_amount, created_at).
   • تسوية تلقائية كل دقيقة + مسارات أدمن للعرض والتسوية/الإلغاء وضبط نسبة العمولة.
   ===== PREDICT_POOL_END ===== */
{
  const PP_SOURCE = 'http://127.0.0.1:' + PORT;
  const PP_LOCK_GRACE_MS = 5 * 60 * 1000;       // قفل التوقعات بعد 5 دقائق كحد أقصى من البداية (والقفل الفوري عند بدء المباراة)
  const PP_MIN_UNITS = 100000000n;              // 1 USDT
  const PP_MAX_UNITS = 1000000000000n * 100000000n;
  const PP_PICKS = ['home', 'draw', 'away'];
  const PP_PICK_COL = { home: 'home_pool', draw: 'draw_pool', away: 'away_pool' };
  const PP_PICK_AR = { home: 'فوز الفريق الأول', draw: 'تعادل', away: 'فوز الفريق الثاني' };
  const PP_PICK_SHORT = { home: '1', draw: 'X', away: '2' };

  /* ---------- الجداول ---------- */
  let ppInitP = null;
  function ppInit() {
    if (ppInitP) return ppInitP;
    ppInitP = (async () => {
      await pool.query("CREATE TABLE IF NOT EXISTS prediction_pool_matches (match_id VARCHAR(64) NOT NULL, day_key VARCHAR(10) NOT NULL DEFAULT '', league VARCHAR(160) NOT NULL DEFAULT '', home_name VARCHAR(160) NOT NULL DEFAULT '', away_name VARCHAR(160) NOT NULL DEFAULT '', kickoff_at BIGINT NOT NULL DEFAULT 0, status VARCHAR(16) NOT NULL DEFAULT 'open', score_home INT NULL, score_away INT NULL, home_pool DECIMAL(30,8) NOT NULL DEFAULT 0, draw_pool DECIMAL(30,8) NOT NULL DEFAULT 0, away_pool DECIMAL(30,8) NOT NULL DEFAULT 0, total_pool DECIMAL(30,8) NOT NULL DEFAULT 0, fee_rate DECIMAL(6,4) NULL, fee_amount DECIMAL(30,8) NULL, payout_pool DECIMAL(30,8) NULL, winner VARCHAR(8) NULL, settled_at BIGINT NULL, settlement_key VARCHAR(96) NULL, created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL, PRIMARY KEY (match_id), UNIQUE KEY uq_pp_settlement_key (settlement_key), KEY idx_pp_day (day_key), KEY idx_pp_kickoff (kickoff_at)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
      await pool.query("CREATE TABLE IF NOT EXISTS prediction_pool_bets (bet_id VARCHAR(48) NOT NULL, match_id VARCHAR(64) NOT NULL, user_id VARCHAR(64) NOT NULL, pick VARCHAR(8) NOT NULL, amount DECIMAL(30,8) NOT NULL, status VARCHAR(12) NOT NULL DEFAULT 'pending', payout DECIMAL(30,8) NOT NULL DEFAULT 0, request_key VARCHAR(80) NOT NULL, created_at BIGINT NOT NULL, settled_at BIGINT NULL, PRIMARY KEY (bet_id), UNIQUE KEY uq_pp_bet_request (user_id, request_key), KEY idx_pp_bet_match (match_id, status), KEY idx_pp_bet_user (user_id, created_at)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
      await pool.query("CREATE TABLE IF NOT EXISTS prediction_pool_admin_fees (id BIGINT NOT NULL AUTO_INCREMENT, match_id VARCHAR(64) NOT NULL, league VARCHAR(160) NOT NULL DEFAULT '', title VARCHAR(260) NOT NULL DEFAULT '', total_pool DECIMAL(30,8) NOT NULL, fee_rate DECIMAL(6,4) NOT NULL, fee_amount DECIMAL(30,8) NOT NULL, payout_pool DECIMAL(30,8) NOT NULL, created_at BIGINT NOT NULL, PRIMARY KEY (id), UNIQUE KEY uq_pp_fee_match (match_id), KEY idx_pp_fee_created (created_at)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
      await pool.query("CREATE TABLE IF NOT EXISTS prediction_pool_settings (k VARCHAR(64) NOT NULL, v VARCHAR(255) NOT NULL, updated_at BIGINT NOT NULL, PRIMARY KEY (k)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
      await pool.query("INSERT IGNORE INTO prediction_pool_settings (k,v,updated_at) VALUES ('fee_bps',?,?)", [String(ppEnvBps()), Date.now()]);
    })().catch((e) => { ppInitP = null; throw e; });
    return ppInitP;
  }

  /* ---------- نسبة العمولة: PREDICTION_FEE_RATE (افتراضي 5%) أو من لوحة الأدمن ---------- */
  function ppEnvBps() {
    const v = Number(process.env.PREDICTION_FEE_RATE);
    return Number.isFinite(v) && v >= 0 && v <= 0.5 ? Math.round(v * 10000) : 500;
  }
  let ppFeeCache = { at: 0, bps: null };
  async function ppFeeBps() {
    if (ppFeeCache.bps != null && Date.now() - ppFeeCache.at < 5000) return ppFeeCache.bps;
    await ppInit();
    let bps = ppEnvBps();
    try {
      const [r] = await pool.query("SELECT v FROM prediction_pool_settings WHERE k='fee_bps'");
      if (r && r.length) { const n = parseInt(String(r[0].v), 10); if (Number.isFinite(n) && n >= 0 && n <= 5000) bps = n; }
    } catch (_) {}
    ppFeeCache = { at: Date.now(), bps };
    return bps;
  }

  /* ---------- مصادقة (نفس نمط مسارات التوقّعات: كوكي أو هيدر) ---------- */
  async function ppAuth(req, res, next) {
    try {
      const tok = verifyUserToken(bearer(req) || tokenFromRequest(req));
      if (!tok || !sidAccepted(tok.id, tok.sid)) return res.status(401).json({ ok: false, error: 'unauthorized' });
      const dbu = await dbGetUserById(tok.id);
      if (!dbu) return res.status(401).json({ ok: false, error: 'unauthorized' });
      if (dbu.status === 'banned') return res.status(403).json({ ok: false, error: 'banned' });
      req.user = { id: String(dbu.id), uid: dbu.id, email: dbu.email, name: dbu.name || dbu.username || dbu.email, status: dbu.status || 'pending' };
      return next();
    } catch (e) { return res.status(401).json({ ok: false, error: 'unauthorized' }); }
  }
  function ppOptionalUserId(req) {
    try { const tok = verifyUserToken(bearer(req) || tokenFromRequest(req)); if (!tok || !sidAccepted(tok.id, tok.sid)) return null; return String(tok.id); } catch (_) { return null; }
  }

  /* ---------- جلب المباريات من محرّك «توقّع» الحالي (loopback) ---------- */
  async function ppSourceJson(path) {
    const ctl = new AbortController(); const tm = setTimeout(() => ctl.abort(), 6000);
    try { const r = await fetch(PP_SOURCE + path, { signal: ctl.signal, headers: { Accept: 'application/json' } }); if (!r || !r.ok) return null; return await r.json(); }
    catch (_) { return null; } finally { clearTimeout(tm); }
  }
  function ppNormMatch(m) {
    if (!m || !m.id) return null;
    const st = String(m.status || '').toLowerCase();
    let status = 'open';
    if (['ft', 'finished', 'ended', 'aet', 'pen'].includes(st)) status = 'finished';
    else if (['live', 'inplay', 'in_play'].includes(st)) status = 'live';
    else if (/postp|cancel|void|aband|suspend/.test(st)) status = 'void';
    const sc = Array.isArray(m.score) && m.score.length >= 2 && m.score[0] != null && m.score[1] != null ? [Number(m.score[0]), Number(m.score[1])] : null;
    return {
      id: String(m.id).slice(0, 64),
      league: String(m.league || '').slice(0, 160),
      home: String((m.home && (m.home.name || m.home.short)) || '').slice(0, 160),
      away: String((m.away && (m.away.name || m.away.short)) || '').slice(0, 160),
      kickoff: Number(m.kickoff) || 0,
      status,
      score: sc && Number.isFinite(sc[0]) && Number.isFinite(sc[1]) ? sc : null
    };
  }
  async function ppFetchDay(day) {
    const b = await ppSourceJson('/api/predict/matches?day=' + encodeURIComponent(day));
    if (!b) return null;
    const out = [], seen = {};
    (b.leagues || []).forEach((l) => (l.matches || []).forEach((m) => { const n = ppNormMatch(m); if (n && !seen[n.id]) { seen[n.id] = 1; out.push(n); } }));
    (Array.isArray(b.matches) ? b.matches : []).forEach((m) => { const n = ppNormMatch(m); if (n && !seen[n.id]) { seen[n.id] = 1; out.push(n); } });
    return out;
  }
  async function ppFetchMatch(id) {
    const b = await ppSourceJson('/api/predict/match/' + encodeURIComponent(id));
    return b && b.match ? ppNormMatch(b.match) : null;
  }
  async function ppUpsert(m, day, conn) {
    if (!m) return;
    const q = conn || pool; const now = Date.now();
    const sh = m.score ? m.score[0] : null, sa = m.score ? m.score[1] : null;
    await q.query(
      "INSERT INTO prediction_pool_matches (match_id,day_key,league,home_name,away_name,kickoff_at,status,score_home,score_away,home_pool,draw_pool,away_pool,total_pool,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,0,0,0,0,?,?) " +
      "ON DUPLICATE KEY UPDATE day_key=IF(VALUES(day_key)<>'',VALUES(day_key),day_key), league=IF(VALUES(league)<>'',VALUES(league),league), home_name=IF(VALUES(home_name)<>'',VALUES(home_name),home_name), away_name=IF(VALUES(away_name)<>'',VALUES(away_name),away_name), kickoff_at=IF(VALUES(kickoff_at)>0,VALUES(kickoff_at),kickoff_at), status=IF(settled_at IS NULL, IF(status='locked' AND VALUES(status) IN ('open','live'),'locked',VALUES(status)), status), score_home=IF(VALUES(score_home) IS NULL,score_home,VALUES(score_home)), score_away=IF(VALUES(score_away) IS NULL,score_away,VALUES(score_away)), updated_at=VALUES(updated_at)",
      [m.id, String(day || '').slice(0, 10), m.league, m.home, m.away, m.kickoff, m.status, sh, sa, now, now]
    );
  }

  /* ---------- القفل ---------- */
  function ppIsLocked(row, now) {
    if (!row) return true;
    if (row.settled_at) return true;
    const st = String(row.status || '');
    if (st === 'locked' || st === 'finished' || st === 'void') return true;
    if (st === 'live') return true;               // المباراة بدأت → إيقاف الدخول فوراً
    const ko = Number(row.kickoff_at) || 0;
    return ko > 0 && (now || Date.now()) >= ko + PP_LOCK_GRACE_MS;
  }
  function ppStatusOf(row) {
    if (!row) return 'open';
    if (row.settled_at) return row.status === 'void' ? 'void' : 'finished';
    const st = String(row.status || 'open');
    if (st === 'void' || st === 'finished' || st === 'locked') return st;
    const ko = Number(row.kickoff_at) || 0;
    if (ko > 0 && Date.now() >= ko + PP_LOCK_GRACE_MS) return 'ended';
    return st === 'live' ? 'live' : 'open';
  }

  /* ---------- تمثيل JSON ---------- */
  function ppR8(n) { return Math.round((Number(n) || 0) * 1e8) / 1e8; }
  function ppMatchJson(row, my) {
    const pools = { home: Number(row.home_pool) || 0, draw: Number(row.draw_pool) || 0, away: Number(row.away_pool) || 0 };
    const total = Number(row.total_pool) || (pools.home + pools.draw + pools.away);
    const st = ppStatusOf(row);
    return {
      id: row.match_id, league: row.league || '', home: { name: row.home_name || '' }, away: { name: row.away_name || '' },
      kickoff: Number(row.kickoff_at) || 0, status: st, open: !ppIsLocked(row), locked: ppIsLocked(row),
      closeAt: (Number(row.kickoff_at) || 0) + PP_LOCK_GRACE_MS, pools: pools, totalPool: ppR8(total),
      settled: !!row.settled_at, winner: row.winner || null,
      score: row.score_home != null && row.score_away != null ? [Number(row.score_home), Number(row.score_away)] : null,
      my: my || null
    };
  }
  function ppBetJson(b) {
    if (!b) return null;
    return {
      id: b.bet_id, matchId: b.match_id, pick: b.pick, pickLabel: PP_PICK_AR[b.pick] || b.pick, pickShort: PP_PICK_SHORT[b.pick] || '',
      amount: Number(b.amount) || 0, status: b.status, payout: Number(b.payout) || 0,
      createdAt: Number(b.created_at) || 0, settledAt: b.settled_at ? Number(b.settled_at) : null,
      title: b.home_name ? ((b.home_name || '') + ' × ' + (b.away_name || '')) : (b.title || '')
    };
  }
  function ppToday() {
    const d = new Date(); const p = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }
  function ppFail(res, e) {
    const m = String((e && e.message) || e || '');
    const map = {
      predictions_locked: 409, insufficient_balance: 409, match_not_found: 404, bad_pick: 400, invalid_amount: 400,
      amount_too_small: 400, idempotency_key_required: 400, idempotency_conflict: 409, account_not_approved: 403,
      account_restricted: 403, recipient_restricted: 409, wallet_storage_unavailable: 503, wallet_reconciliation_required: 503,
      wallet_snapshot_missing: 503, wallet_operation_in_progress: 409, operation_uncertain: 503, not_finished: 409, bad_fee_rate: 400, bad_request: 400
    };
    const code = map[m] || 500;
    if (code === 500) console.error('[predict-pool]', m);
    res.status(code).json({ ok: false, error: map[m] ? m : 'server_error' });
  }

  /* ---------- كتابة الرصيد/الدفتر (نفس نمط WalletFinancialService.execute) ---------- */
  const ppFinancialSig = (x) => JSON.stringify((x.users || []).map((u) => [String(u.id), u.balances || {}, u.transactions || []]));
  async function ppLedgerWrite(conn, uid, beforeUnits, afterUnits, lockedUnits, ref, at) {
    const [sums] = await conn.query('SELECT COALESCE(SUM(amount),0) AS balance FROM wx_ledger WHERE user_id=? AND currency=?', [uid, 'USDT']);
    const existing = walletUnitsSigned(String((sums[0] && sums[0].balance != null) ? sums[0].balance : '0'));
    const adjustment = beforeUnits - existing;
    if (adjustment !== 0n) await walletFinancialService.writeLedger(conn, uid, 'USDT', adjustment, 'wallet_baseline', ref, 'توحيد رصيد المحفظة الحالي', at);
    await conn.query('INSERT INTO wx_balances (user_id,currency,balance,updated_at) VALUES (?,?,?,?) ON DUPLICATE KEY UPDATE balance=VALUES(balance),updated_at=VALUES(updated_at)', [uid, 'USDT', walletDecimal(afterUnits), at]);
    await conn.query('INSERT INTO wallets (user_id,currency,balance,locked_balance,updated_at) VALUES (?,?,?,?,NOW()) ON DUPLICATE KEY UPDATE balance=VALUES(balance),locked_balance=VALUES(locked_balance),updated_at=NOW()', [uid, 'USDT', walletDecimal(afterUnits), walletDecimal(lockedUnits || 0n)]);
  }
  function ppLockedUnits(uid) { try { return walletUnits(Number((lockedBalances(uid) || {}).USDT) || 0); } catch (_) { return 0n; } }

  /* ---------- تثبيت توقّع (خصم فوري من USDT + سجل + مجمّع) ---------- */
  async function ppBetTx(uid, matchId, pick, units, key) {
    return walletFinancialQueue(async () => {
      let conn, committed = false, commitAttempted = false;
      try {
        conn = await pool.getConnection();
        await conn.beginTransaction();
        const [prev] = await conn.query('SELECT * FROM prediction_pool_bets WHERE user_id=? AND request_key=? FOR UPDATE', [uid, key]);
        if (prev.length) { await conn.rollback(); return { ok: true, replay: true, bet: ppBetJson(prev[0]) }; }
        const [mrows] = await conn.query('SELECT * FROM prediction_pool_matches WHERE match_id=? FOR UPDATE', [matchId]);
        if (!mrows.length) throw Error('match_not_found');
        const mr = mrows[0];
        if (ppIsLocked(mr)) throw Error('predictions_locked');
        const [snap] = await conn.query('SELECT v FROM kv_store WHERE k=? FOR UPDATE', ['apex-data.json']);
        if (!snap.length) throw Error('wallet_snapshot_missing');
        const data = JSON.parse(String(snap[0].v));
        if (ppFinancialSig(data) !== ppFinancialSig(store.db)) throw Error('wallet_reconciliation_required');
        const u = (data.users || []).find((x) => String(x.id) === uid);
        if (!u) throw Error('account_not_found');
        const bal = walletUnits(Number((u.balances || {}).USDT || 0));
        const lockedU = ppLockedUnits(uid);
        if (bal < units + lockedU) throw Error('insufficient_balance');
        const at = Date.now();
        const betId = 'ppb_' + randomBytes(8).toString('hex');
        const after = bal - units;
        const pickLabel = PP_PICK_AR[pick];
        const title = (mr.home_name || '') + ' × ' + (mr.away_name || '');
        u.balances = Object.assign({}, u.balances || {}, { USDT: walletNumber(after) });
        u.transactions = Array.isArray(u.transactions) ? u.transactions : [];
        u.transactions.push({ id: betId, type: 'predict_pool_bet', amount: -walletNumber(units), currency: 'USDT', at, status: 'completed', requestKey: key, matchId, pick, note: 'توقّع المجمع: ' + pickLabel + ' — ' + title });
        await ppLedgerWrite(conn, uid, bal, after, lockedU, betId, at);
        await walletFinancialService.writeLedger(conn, uid, 'USDT', -units, 'pred_pool_bet', betId, 'توقّع المجمع: ' + pickLabel + ' — ' + title, at);
        await conn.query('INSERT INTO prediction_pool_bets (bet_id,match_id,user_id,pick,amount,status,payout,request_key,created_at) VALUES (?,?,?,?,?,?,0,?,?)', [betId, matchId, uid, pick, walletDecimal(units), 'pending', key, at]);
        const col = PP_PICK_COL[pick];
        await conn.query('UPDATE prediction_pool_matches SET total_pool=total_pool+?, ' + col + '=' + col + '+?, updated_at=? WHERE match_id=?', [walletDecimal(units), walletDecimal(units), at, matchId]);
        await conn.query('INSERT INTO kv_store (k,v,updated_at) VALUES (?,?,?) ON DUPLICATE KEY UPDATE v=VALUES(v),updated_at=VALUES(updated_at)', ['apex-data.json', JSON.stringify(data), at]);
        commitAttempted = true; await conn.commit(); committed = true;
        walletFinancialService.mirror(data);
        const bps = await ppFeeBps();
        return { ok: true, bet: ppBetJson({ bet_id: betId, match_id: matchId, pick, amount: walletDecimal(units), status: 'pending', payout: 0, created_at: at, home_name: mr.home_name, away_name: mr.away_name }), balance: walletNumber(after), feeRate: bps / 10000 };
      } catch (e) {
        if (conn && !committed) { try { await conn.rollback(); } catch (_) {} }
        if (commitAttempted && !committed) {
          try {
            const [rows] = await pool.query('SELECT * FROM prediction_pool_bets WHERE user_id=? AND request_key=? LIMIT 1', [uid, key]);
            if (rows.length) {
              const [s2] = await pool.query('SELECT v FROM kv_store WHERE k=? LIMIT 1', ['apex-data.json']);
              if (s2.length) { walletFinancialService.mirror(JSON.parse(String(s2[0].v))); return { ok: true, replay: true, bet: ppBetJson(rows[0]) }; }
            }
          } catch (_) {}
          throw Error('operation_uncertain');
        }
        throw e;
      } finally { if (conn) conn.release(); }
    });
  }

  /* ---------- التسوية ---------- */
  /* حساب التوزيع (دالة نقيّة بلا قاعدة بيانات — قابلة للاختبار):
     total_pool → fee = round(total × fee_rate) → payout_pool يوزّع على winning_pool بنسبة stake/winning_pool.
     • لا فائز (winning_pool = 0 — كل المراهنين على نتيجة خسرت): كامل المجمّع total_pool يصير عمولة للمنصة
       (fee_amount = total_pool, payout_pool = 0) وكل التوقعات status = lost بدون أي دفعة.
     • إلغاء المباراة (void): إرجاع كامل بلا عمولة.
     الباقي العشري (أقل من 1e-8) يذهب لصاحب أكبر حصة. */
  function ppComputePayouts(bets, winner, isVoid, bps) {
    let total = 0n; const pools = { home: 0n, draw: 0n, away: 0n };
    bets.forEach((b) => { const amt = walletUnits(String(b.amount)); total += amt; pools[b.pick] = (pools[b.pick] || 0n) + amt; });
    const B = BigInt(bps);
    let fee = 0n, payoutPool = 0n, refundAll = false, allToPlatform = false;
    if (isVoid) { refundAll = true; payoutPool = total; }
    else {
      const winPool = pools[winner] || 0n;
      if (winPool <= 0n) { fee = total; payoutPool = 0n; allToPlatform = true; }          // ما في ولا فائز → المجمّع كامل للمنصة
      else { fee = (total * B + 5000n) / 10000n; if (fee > total) fee = total; payoutPool = total - fee; }
    }
    const pay = new Map();
    if (refundAll) {
      bets.forEach((b) => pay.set(b.bet_id, { status: 'refunded', payout: walletUnits(String(b.amount)) }));
    } else {
      const winners = bets.filter((b) => b.pick === winner);
      const winPool = pools[winner];
      let given = 0n;
      winners.forEach((b) => { const amt = walletUnits(String(b.amount)); const p = (amt * payoutPool) / winPool; pay.set(b.bet_id, { status: 'won', payout: p }); given += p; });
      const rem = payoutPool - given;
      if (rem > 0n && winners.length) {
        let big = winners[0]; for (const w of winners) if (walletUnits(String(w.amount)) > walletUnits(String(big.amount))) big = w;
        const cur = pay.get(big.bet_id); cur.payout += rem; pay.set(big.bet_id, cur);
      }
      bets.forEach((b) => { if (b.pick !== winner) pay.set(b.bet_id, { status: 'lost', payout: 0n }); });
    }
    return { total, fee, payoutPool, refundAll, allToPlatform, pay };
  }
  async function ppApplySettlement(matchId, outcome) {
    const isVoid = !!outcome.void;
    const sc = outcome.score || null;
    return walletFinancialQueue(async () => {
      let conn, committed = false, commitAttempted = false;
      try {
        conn = await pool.getConnection(); await conn.beginTransaction();
        const [mr0] = await conn.query('SELECT * FROM prediction_pool_matches WHERE match_id=? FOR UPDATE', [matchId]);
        if (!mr0.length) throw Error('match_not_found');
        const mr = mr0[0];
        if (mr.settled_at) { await conn.rollback(); return { ok: true, already: true, matchId, winner: mr.winner || null }; }
        const [bets] = await conn.query('SELECT * FROM prediction_pool_bets WHERE match_id=? AND status=? FOR UPDATE', [matchId, 'pending']);
        const at = Date.now();
        const bpsN = await ppFeeBps();
        const winner = isVoid ? 'void' : (outcome.winner || null);
        const calc = ppComputePayouts(bets, winner, isVoid, bpsN);
        const total = calc.total, fee = calc.fee, payoutPool = calc.payoutPool, refundAll = calc.refundAll, pay = calc.pay;
        const credited = new Map();
        bets.forEach((b) => {
          const p = pay.get(b.bet_id); if (!p || p.payout <= 0n) return;
          const uid = String(b.user_id); const e = credited.get(uid) || { units: 0n, items: [] };
          e.units += p.payout; e.items.push({ bet_id: b.bet_id, payout: p.payout, status: p.status }); credited.set(uid, e);
        });
        if (credited.size) {
          const [snap] = await conn.query('SELECT v FROM kv_store WHERE k=? FOR UPDATE', ['apex-data.json']);
          if (!snap.length) throw Error('wallet_snapshot_missing');
          const data = JSON.parse(String(snap[0].v));
          if (ppFinancialSig(data) !== ppFinancialSig(store.db)) throw Error('wallet_reconciliation_required');
          const title = (mr.home_name || '') + ' × ' + (mr.away_name || '');
          for (const [uid, e] of credited) {
            const u = (data.users || []).find((x) => String(x.id) === uid);
            if (!u) throw Error('account_not_found');
            const before = walletUnits(Number((u.balances || {}).USDT || 0));
            const after = before + e.units;
            u.balances = Object.assign({}, u.balances || {}, { USDT: walletNumber(after) });
            u.transactions = Array.isArray(u.transactions) ? u.transactions : [];
            e.items.forEach((x) => {
              u.transactions.push({ id: x.bet_id + (x.status === 'refunded' ? '-r' : '-w'), type: x.status === 'refunded' ? 'predict_pool_refund' : 'predict_pool_win', amount: walletNumber(x.payout), currency: 'USDT', at, status: 'completed', matchId, note: (x.status === 'refunded' ? 'استرجاع توقّع: ' : 'ربح توقّع المجمع: ') + title });
            });
            await ppLedgerWrite(conn, uid, before, after, ppLockedUnits(uid), 'ppset_' + matchId.slice(0, 40), at);
            await walletFinancialService.writeLedger(conn, uid, 'USDT', e.units, refundAll ? 'pred_pool_refund' : 'pred_pool_win', 'ppset:' + matchId.slice(0, 60), (refundAll ? 'استرجاع توقّع المجمع — ' : 'أرباح توقّع المجمع — ') + title, at);
          }
          await conn.query('INSERT INTO kv_store (k,v,updated_at) VALUES (?,?,?) ON DUPLICATE KEY UPDATE v=VALUES(v),updated_at=VALUES(updated_at)', ['apex-data.json', JSON.stringify(data), at]);
        }
        for (const b of bets) {
          const p = pay.get(b.bet_id) || { status: 'lost', payout: 0n };
          await conn.query('UPDATE prediction_pool_bets SET status=?, payout=?, settled_at=? WHERE bet_id=?', [p.status, walletDecimal(p.payout), at, b.bet_id]);
        }
        if (fee > 0n) {
          await conn.query('INSERT INTO prediction_pool_admin_fees (match_id, league, title, total_pool, fee_rate, fee_amount, payout_pool, created_at) VALUES (?,?,?,?,?,?,?,?)',
            [matchId, mr.league || '', (mr.home_name || '') + ' × ' + (mr.away_name || ''), walletDecimal(total), (bpsN / 10000).toFixed(4), walletDecimal(fee), walletDecimal(payoutPool), at]);
        }
        const finalStatus = isVoid ? 'void' : 'finished';
        await conn.query('UPDATE prediction_pool_matches SET status=?, score_home=?, score_away=?, total_pool=?, fee_rate=?, fee_amount=?, payout_pool=?, winner=?, settled_at=?, settlement_key=?, updated_at=? WHERE match_id=?',
          [finalStatus, sc ? sc[0] : mr.score_home, sc ? sc[1] : mr.score_away, walletDecimal(total), (bpsN / 10000).toFixed(4), walletDecimal(fee), walletDecimal(payoutPool), winner || 'none', at, 'pp:' + matchId, at, matchId]);
        commitAttempted = true; await conn.commit(); committed = true;
        if (credited.size) walletFinancialService.mirror(data);
        return { ok: true, matchId, winner: winner || 'none', refunded: refundAll, noWinner: !!calc.allToPlatform, bets: bets.length, totalPool: walletNumber(total), feeAmount: walletNumber(fee), payoutPool: walletNumber(payoutPool), feeRate: bpsN / 10000 };
      } catch (e) {
        if (conn && !committed) { try { await conn.rollback(); } catch (_) {} }
        if (commitAttempted && !committed) throw Error('operation_uncertain');
        throw e;
      } finally { if (conn) conn.release(); }
    });
  }

  async function ppSettleMatch(matchId, opts) {
    opts = opts || {};
    await ppInit();
    const [rows0] = await pool.query('SELECT * FROM prediction_pool_matches WHERE match_id=? LIMIT 1', [matchId]);
    const row = rows0[0];
    if (!row) return { ok: false, error: 'match_not_found' };
    if (row.settled_at) return { ok: true, already: true, matchId, winner: row.winner || null };
    if (opts.void) return ppApplySettlement(matchId, { void: true, reason: opts.reason || 'admin_void' });
    const m = await ppFetchMatch(matchId);
    if (m) {
      try { await ppUpsert(m, ''); } catch (_) {}
      if (m.status === 'void') return ppApplySettlement(matchId, { void: true, reason: 'source_void' });
      if (m.status === 'finished' && m.score) {
        const a = m.score[0], b = m.score[1];
        const winner = a > b ? 'home' : a === b ? 'draw' : 'away';
        return ppApplySettlement(matchId, { winner, score: [a, b] });
      }
      return { ok: false, error: 'not_finished' };
    }
    if (Number(row.kickoff_at) > 0 && Date.now() - Number(row.kickoff_at) > 48 * 3600000) {
      return ppApplySettlement(matchId, { void: true, reason: 'source_missing' });   // المباراة اختفت بعد 48 ساعة → إرجاع كامل
    }
    return { ok: false, error: 'not_finished' };
  }

  let ppSettleBusy = false, ppSettleAt = 0;
  const ppLastTry = new Map();
  async function ppSettleDue(force) {
    if (ppSettleBusy) return;
    if (typeof PERSIST_RO !== 'undefined' && PERSIST_RO) return;
    ppSettleBusy = true;
    try {
      await ppInit();
      const now = Date.now();
      const [rows] = await pool.query('SELECT match_id, kickoff_at FROM prediction_pool_matches WHERE settled_at IS NULL AND kickoff_at > 0 AND kickoff_at <= ? ORDER BY kickoff_at ASC LIMIT 25', [now - 95 * 60000]);
      for (const r of rows) {
        const last = ppLastTry.get(r.match_id) || 0;
        if (!force && now - last < 180000) continue;
        ppLastTry.set(r.match_id, now);
        try { await ppSettleMatch(r.match_id, {}); } catch (e) { console.error('[predict-pool] settle', r.match_id, e && e.message); }
      }
      for (const k of ppLastTry.keys()) { if (now - ppLastTry.get(k) > 3600000) ppLastTry.delete(k); }
    } catch (e) { console.error('[predict-pool] settle scan:', e && e.message); }
    finally { ppSettleBusy = false; }
  }
  async function ppSettleThrottled() { if (Date.now() - ppSettleAt < 20000) return; ppSettleAt = Date.now(); try { await ppSettleDue(); } catch (_) {} }
  try { const t = setInterval(function () { ppSettleDue().catch(function () {}); }, 60000); if (t && typeof t.unref === 'function') t.unref(); } catch (_) {}

  /* ---------- مسارات المستخدم ---------- */
  const ppSyncAt = new Map();
  app.get('/api/predict-pool/matches', async (req, res) => {
    try {
      await ppInit();
      const day = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.day || '')) ? String(req.query.day) : ppToday();
      const uid = ppOptionalUserId(req);
      const lastSync = ppSyncAt.get(day) || 0;
      if (Date.now() - lastSync > 8000) {
        ppSyncAt.set(day, Date.now());
        try { const src = await ppFetchDay(day); if (src && src.length) { for (const m of src) { try { await ppUpsert(m, day); } catch (_) {} } } } catch (_) {}
      }
      const [rows] = await pool.query('SELECT * FROM prediction_pool_matches WHERE day_key=? ORDER BY kickoff_at ASC LIMIT 200', [day]);
      let mine = {};
      if (uid && rows.length) {
        try {
          const ids = rows.map((r) => r.match_id);
          const [bs] = await pool.query('SELECT match_id, pick, SUM(amount) AS amt, COUNT(*) AS n FROM prediction_pool_bets WHERE user_id=? AND status=? AND match_id IN (?) GROUP BY match_id, pick', [uid, 'pending', ids]);
          bs.forEach((b) => { (mine[b.match_id] = mine[b.match_id] || []).push({ pick: b.pick, amount: Number(b.amt) || 0, n: Number(b.n) || 0 }); });
        } catch (_) {}
      }
      const matches = rows.map((r) => ppMatchJson(r, mine[r.match_id] ? { picks: mine[r.match_id] } : null));
      const groups = new Map();
      matches.forEach((m) => { const g = groups.get(m.league) || { id: m.league, name: m.league, count: 0, matches: [] }; g.count++; g.matches.push(m); groups.set(m.league, g); });
      const bps = await ppFeeBps();
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, day, asOf: Date.now(), feeRate: bps / 10000, feePct: bps / 100, leagues: [...groups.values()], matches, total: matches.length });
      ppSettleThrottled().catch(function () {});
    } catch (e) { console.error('[predict-pool] matches:', e && e.message); res.status(503).json({ ok: false, error: 'predict_pool_unavailable' }); }
  });

  app.get('/api/predict-pool/match/:id', async (req, res) => {
    try {
      await ppInit();
      const id = String(req.params.id || '').slice(0, 64);
      const uid = ppOptionalUserId(req);
      const [ex] = await pool.query('SELECT match_id FROM prediction_pool_matches WHERE match_id=? LIMIT 1', [id]);
      if (!ex.length) { const m = await ppFetchMatch(id); if (m) await ppUpsert(m, ''); }
      const [rows] = await pool.query('SELECT * FROM prediction_pool_matches WHERE match_id=? LIMIT 1', [id]);
      if (!rows.length) return res.status(404).json({ ok: false, error: 'match_not_found' });
      let my = [];
      if (uid) { const [bs] = await pool.query('SELECT * FROM prediction_pool_bets WHERE user_id=? AND match_id=? ORDER BY created_at DESC LIMIT 30', [uid, id]); my = bs.map(ppBetJson); }
      const [[cnt]] = await pool.query("SELECT COUNT(*) AS n FROM prediction_pool_bets WHERE match_id=? AND status='pending'", [id]);
      const bps = await ppFeeBps();
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, match: ppMatchJson(rows[0]), betCount: Number((cnt && cnt.n) || 0), feeRate: bps / 10000, feePct: bps / 100, my });
    } catch (e) { console.error('[predict-pool] match:', e && e.message); res.status(503).json({ ok: false, error: 'predict_pool_unavailable' }); }
  });

  const ppBetLimiter = rateLimit({ windowMs: 60000, max: 30, standardHeaders: true, legacyHeaders: false, message: { ok: false, error: 'too_many_requests' } });
  app.post('/api/predict-pool/bet', ppBetLimiter, ppAuth, async (req, res) => {
    try {
      const uid = String(req.user.id);
      const b = req.body || {};
      const matchId = String(b.matchId || '').trim().slice(0, 64);
      const pick = String(b.pick || '').toLowerCase();
      const key = String(b.requestKey || '').trim();
      if (!matchId) return res.status(400).json({ ok: false, error: 'match_not_found' });
      if (!PP_PICK_COL[pick]) return res.status(400).json({ ok: false, error: 'bad_pick' });
      if (!/^[A-Za-z0-9_-]{8,80}$/.test(key)) return res.status(400).json({ ok: false, error: 'idempotency_key_required' });
      let units; try { units = walletUnits(typeof b.amount === 'string' ? b.amount.trim() : b.amount); } catch (_) { return res.status(400).json({ ok: false, error: 'invalid_amount' }); }
      if (units < PP_MIN_UNITS) return res.status(400).json({ ok: false, error: 'amount_too_small' });
      if (units > PP_MAX_UNITS) return res.status(400).json({ ok: false, error: 'invalid_amount' });
      if (req.user.status !== 'approved') return res.status(403).json({ ok: false, error: 'account_not_approved' });
      try { await walletFinancialService.initReady; } catch (_) { return res.status(503).json({ ok: false, error: 'wallet_storage_unavailable' }); }
      await ppInit();
      const [ex] = await pool.query('SELECT match_id FROM prediction_pool_matches WHERE match_id=? LIMIT 1', [matchId]);
      if (!ex.length) { const m = await ppFetchMatch(matchId); if (m) await ppUpsert(m, ''); }
      const out = await ppBetTx(uid, matchId, pick, units, key);
      res.setHeader('Cache-Control', 'no-store');
      res.json(out);
    } catch (e) { ppFail(res, e); }
  });

  app.get('/api/predict-pool/me', ppAuth, async (req, res) => {
    try {
      await ppInit();
      const uid = String(req.user.id);
      ppSettleThrottled().catch(function () {});
      const [bets] = await pool.query('SELECT b.*, m.league, m.home_name, m.away_name FROM prediction_pool_bets b LEFT JOIN prediction_pool_matches m ON m.match_id=b.match_id WHERE b.user_id=? ORDER BY b.created_at DESC LIMIT 100', [uid]);
      const [[agg]] = await pool.query("SELECT COUNT(*) AS n, COALESCE(SUM(amount),0) AS staked, COALESCE(SUM(CASE WHEN status='won' THEN payout ELSE 0 END),0) AS won, COALESCE(SUM(CASE WHEN status='refunded' THEN payout ELSE 0 END),0) AS refunded FROM prediction_pool_bets WHERE user_id=?", [uid]);
      const [[pend]] = await pool.query("SELECT COUNT(*) AS n, COALESCE(SUM(amount),0) AS staked FROM prediction_pool_bets WHERE user_id=? AND status='pending'", [uid]);
      const u = store.findUserById(uid);
      const bal = Number((u && u.balances && u.balances.USDT) || 0);
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ok: true, guest: false, balance: Math.round(bal * 100) / 100, bets: bets.map(ppBetJson),
        totals: { count: Number((agg && agg.n) || 0), staked: ppR8(agg && agg.staked), won: ppR8(agg && agg.won), refunded: ppR8(agg && agg.refunded), pendingCount: Number((pend && pend.n) || 0), pendingStaked: ppR8(pend && pend.staked) }
      });
    } catch (e) { ppFail(res, e); }
  });

  app.get('/api/predict-pool/report', ppAuth, async (req, res) => {
    try {
      await ppInit();
      const uid = String(req.user.id);
      const [bets] = await pool.query('SELECT b.*, m.league, m.home_name, m.away_name FROM prediction_pool_bets b LEFT JOIN prediction_pool_matches m ON m.match_id=b.match_id WHERE b.user_id=? ORDER BY b.created_at DESC LIMIT 200', [uid]);
      let buys = 0, wins = 0, refunds = 0, won = 0, lost = 0, openN = 0, openCost = 0, settledN = 0;
      const rows = bets.map((b) => {
        const cost = Number(b.amount) || 0; buys += cost;
        const settled = b.status !== 'pending';
        let payout = 0;
        if (b.status === 'won') { payout = Number(b.payout) || 0; wins += payout; won++; settledN++; }
        else if (b.status === 'lost') { lost++; settledN++; }
        else if (b.status === 'refunded') { payout = Number(b.payout) || 0; refunds += payout; settledN++; }
        else { openN++; openCost += cost; }
        return { title: ((b.home_name || '') + ' × ' + (b.away_name || '')), pickLabel: PP_PICK_AR[b.pick] || b.pick, side: 'pool', pick: b.pick, shares: 0, cost, settled, payout, pnl: Math.round((payout - cost) * 100) / 100, status: b.status };
      });
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, totals: { buys: ppR8(buys), settlements: ppR8(wins), sells: ppR8(refunds), net: ppR8(wins + refunds - buys), won, lost, open: openN, openCost: ppR8(openCost), settled: settledN, positions: bets.length }, rows });
    } catch (e) { ppFail(res, e); }
  });

  /* ---------- مسارات الأدمن (requireAdmin نفسه) ---------- */
  app.get('/api/admin/predict-pool/summary', requireAdmin, async (req, res) => {
    try {
      await ppInit();
      const [[f]] = await pool.query('SELECT COUNT(*) AS n, COALESCE(SUM(fee_amount),0) AS fees, COALESCE(SUM(total_pool),0) AS total_pool, COALESCE(SUM(payout_pool),0) AS payout_pool FROM prediction_pool_admin_fees');
      const [[b]] = await pool.query('SELECT COUNT(*) AS n, COALESCE(SUM(amount),0) AS staked FROM prediction_pool_bets');
      const [[p]] = await pool.query("SELECT COUNT(*) AS n, COALESCE(SUM(amount),0) AS staked FROM prediction_pool_bets WHERE status='pending'");
      const [[m]] = await pool.query('SELECT COUNT(*) AS n, COALESCE(SUM(CASE WHEN settled_at IS NULL THEN 1 ELSE 0 END),0) AS open_n FROM prediction_pool_matches');
      const bps = await ppFeeBps();
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ok: true, feeRate: bps / 10000, feePct: bps / 100,
        fees: Number(f.fees) || 0, feeMatches: Number(f.n) || 0, totalPoolSettled: Number(f.total_pool) || 0, payoutPoolSettled: Number(f.payout_pool) || 0,
        bets: Number(b.n) || 0, staked: Number(b.staked) || 0, pendingBets: Number(p.n) || 0, pendingStaked: Number(p.staked) || 0,
        matches: Number(m.n) || 0, openMatches: Number(m.open_n) || 0, asOf: Date.now()
      });
    } catch (e) { ppFail(res, e); }
  });

  app.get('/api/admin/predict-pool/fees', requireAdmin, async (req, res) => {
    try {
      await ppInit();
      const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 100));
      const [rows] = await pool.query('SELECT id, match_id, league, title, total_pool, fee_rate, fee_amount, payout_pool, created_at FROM prediction_pool_admin_fees ORDER BY created_at DESC LIMIT ?', [limit]);
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, fees: rows.map((r) => ({ id: r.id, matchId: r.match_id, league: r.league, title: r.title, totalPool: Number(r.total_pool) || 0, feeRate: Number(r.fee_rate) || 0, feeAmount: Number(r.fee_amount) || 0, payoutPool: Number(r.payout_pool) || 0, createdAt: Number(r.created_at) || 0 })) });
    } catch (e) { ppFail(res, e); }
  });

  /* ---------- جدول توزيع الأرباح والعمولات لكل مباراة (دالة نقيّة لتسهيل الاختبار) ---------- */
  function ppBuildDistribution(ms, agg, usersMap) {
    const byM = new Map();
    (agg || []).forEach((a) => {
      let g = byM.get(a.match_id);
      if (!g) { g = { picks: {}, betCount: 0, staked: 0, paid: 0, winners: 0, losers: 0, refundedBets: 0, refundedAmount: 0 }; byM.set(a.match_id, g); }
      const n = Number(a.n) || 0, amt = Number(a.amt) || 0, pay = Number(a.pay) || 0;
      g.betCount += n; g.staked += amt; g.paid += pay;
      const key = PP_PICKS.includes(a.pick) ? a.pick : String(a.pick || '');
      const pk = g.picks[key] || (g.picks[key] = { amount: 0, payout: 0, bets: 0, winners: 0 });
      pk.amount += amt; pk.payout += pay; pk.bets += n;
      if (a.status === 'won') { g.winners += n; pk.winners += n; }
      else if (a.status === 'lost') g.losers += n;
      else if (a.status === 'refunded') { g.refundedBets += n; g.refundedAmount += amt; }
    });
    const r8 = (x) => Math.round((Number(x) || 0) * 1e8) / 1e8;
    return (ms || []).map((m) => {
      const g = byM.get(m.match_id) || { picks: {}, betCount: 0, staked: 0, paid: 0, winners: 0, losers: 0, refundedBets: 0, refundedAmount: 0 };
      const totalPool = Number(m.total_pool) || 0;
      const feeAmount = m.fee_amount != null ? Number(m.fee_amount) : 0;
      const payoutPool = m.payout_pool != null ? Number(m.payout_pool) : Math.max(0, totalPool - feeAmount);
      const noWinner = String(m.status) !== 'void' && totalPool > 0 && payoutPool <= 0;
      const pk = (k) => { const x = g.picks[k] || {}; return { amount: r8(x.amount || 0), payout: r8(x.payout || 0), bets: x.bets || 0, winners: x.winners || 0 }; };
      return {
        matchId: m.match_id, title: (m.home_name || '') + ' × ' + (m.away_name || ''), league: m.league || '',
        kickoff: Number(m.kickoff_at) || 0, settledAt: Number(m.settled_at) || 0,
        status: m.status || 'finished', winner: m.winner || null, noWinner,
        score: (m.score_home != null && m.score_away != null) ? [Number(m.score_home), Number(m.score_away)] : null,
        totalPool: r8(totalPool), feeRate: m.fee_rate != null ? Number(m.fee_rate) : null,
        feeAmount: r8(feeAmount), payoutPool: r8(payoutPool), platformNet: r8(feeAmount),
        staked: r8(g.staked), paid: r8(g.paid), betCount: g.betCount,
        winners: g.winners, losers: g.losers, refundedBets: g.refundedBets, refundedAmount: r8(g.refundedAmount),
        users: Number((usersMap || {})[m.match_id] || 0),
        picks: { home: pk('home'), draw: pk('draw'), away: pk('away') }
      };
    });
  }

  app.get('/api/admin/predict-pool/distribution', requireAdmin, async (req, res) => {
    try {
      await ppInit();
      const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 60));
      const [ms] = await pool.query('SELECT match_id, league, home_name, away_name, kickoff_at, status, score_home, score_away, total_pool, fee_rate, fee_amount, payout_pool, winner, settled_at FROM prediction_pool_matches WHERE settled_at IS NOT NULL ORDER BY settled_at DESC LIMIT ?', [limit]);
      let agg = [], usersMap = {};
      if (ms.length) {
        const ids = ms.map((m) => m.match_id);
        const [a1] = await pool.query("SELECT match_id, pick, status, COUNT(*) AS n, COALESCE(SUM(amount),0) AS amt, COALESCE(SUM(payout),0) AS pay FROM prediction_pool_bets WHERE match_id IN (?) GROUP BY match_id, pick, status", [ids]);
        agg = a1 || [];
        const [a2] = await pool.query('SELECT match_id, COUNT(DISTINCT user_id) AS n FROM prediction_pool_bets WHERE match_id IN (?) GROUP BY match_id', [ids]);
        (a2 || []).forEach((u) => { usersMap[u.match_id] = Number(u.n) || 0; });
      }
      const rows = ppBuildDistribution(ms, agg, usersMap);
      const totals = rows.reduce((t, r) => {
        t.totalPool += r.totalPool; t.feeAmount += r.feeAmount; t.payoutPool += r.payoutPool;
        t.paid += r.paid; t.staked += r.staked; t.bets += r.betCount; t.winners += r.winners; t.losers += r.losers;
        t.noWinnerMatches += r.noWinner ? 1 : 0; t.matches += 1; return t;
      }, { totalPool: 0, feeAmount: 0, payoutPool: 0, paid: 0, staked: 0, bets: 0, winners: 0, losers: 0, noWinnerMatches: 0, matches: 0 });
      Object.keys(totals).forEach((k) => { totals[k] = Math.round(totals[k] * 1e8) / 1e8; });
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ok: true, rows, totals, asOf: Date.now() });
    } catch (e) { ppFail(res, e); }
  });

  app.get('/api/admin/predict-pool/matches', requireAdmin, async (req, res) => {
    try {
      await ppInit();
      const [rows] = await pool.query('SELECT * FROM prediction_pool_matches ORDER BY (settled_at IS NULL) DESC, kickoff_at DESC LIMIT 120');
      const [agg] = await pool.query("SELECT match_id, COUNT(*) AS n, COALESCE(SUM(CASE WHEN status='pending' THEN amount ELSE 0 END),0) AS pending_amount FROM prediction_pool_bets GROUP BY match_id");
      const map = new Map(); agg.forEach((a) => map.set(a.match_id, a));
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ok: true, matches: rows.map((r) => {
          const a = map.get(r.match_id); const j = ppMatchJson(r);
          j.bets = Number((a && a.n) || 0); j.pendingAmount = Number((a && a.pending_amount) || 0);
          j.settledAt = r.settled_at ? Number(r.settled_at) : null;
          j.feeAmount = r.fee_amount != null ? Number(r.fee_amount) : null;
          j.feeRate = r.fee_rate != null ? Number(r.fee_rate) : null;
          j.payoutPool = r.payout_pool != null ? Number(r.payout_pool) : null;
          return j;
        })
      });
    } catch (e) { ppFail(res, e); }
  });

  app.post('/api/admin/predict-pool/settle', requireAdmin, async (req, res) => {
    try {
      await ppInit();
      const b = req.body || {};
      if (b.matchId) { const r = await ppSettleMatch(String(b.matchId).slice(0, 64), {}); return res.status(r.ok ? 200 : 409).json(r); }
      await ppSettleDue(true);
      res.json({ ok: true, rescanned: true, at: Date.now() });
    } catch (e) { ppFail(res, e); }
  });

  app.post('/api/admin/predict-pool/void', requireAdmin, async (req, res) => {
    try {
      await ppInit();
      const b = req.body || {};
      const id = String(b.matchId || '').trim().slice(0, 64);
      if (!id) return res.status(400).json({ ok: false, error: 'match_not_found' });
      const r = await ppSettleMatch(id, { void: true, reason: String(b.reason || 'admin_void').slice(0, 120) });
      res.status(r.ok ? 200 : 409).json(r);
    } catch (e) { ppFail(res, e); }
  });

  app.post('/api/admin/predict-pool/lock', requireAdmin, async (req, res) => {
    try {
      await ppInit();
      const b = req.body || {};
      const id = String(b.matchId || '').trim().slice(0, 64);
      if (!id) return res.status(400).json({ ok: false, error: 'match_not_found' });
      const lock = b.locked !== false;
      const [r] = await pool.query("UPDATE prediction_pool_matches SET status=?, updated_at=? WHERE match_id=? AND settled_at IS NULL AND status NOT IN ('finished','void')", [lock ? 'locked' : 'open', Date.now(), id]);
      if (!r || !r.affectedRows) return res.status(409).json({ ok: false, error: 'not_changeable' });
      res.json({ ok: true, matchId: id, locked: lock });
    } catch (e) { ppFail(res, e); }
  });

  app.get('/api/admin/predict-pool/settings', requireAdmin, async (req, res) => {
    try { await ppInit(); const bps = await ppFeeBps(); res.json({ ok: true, feeRate: bps / 10000, feePct: bps / 100 }); } catch (e) { ppFail(res, e); }
  });

  app.post('/api/admin/predict-pool/settings', requireAdmin, async (req, res) => {
    try {
      await ppInit();
      const b = req.body || {};
      const v = b.feeRate != null ? Number(b.feeRate) : (b.feePct != null ? Number(b.feePct) / 100 : NaN);
      if (!Number.isFinite(v) || v < 0 || v > 0.5) return res.status(400).json({ ok: false, error: 'bad_fee_rate' });
      const bps = Math.round(v * 10000);
      await pool.query("INSERT INTO prediction_pool_settings (k,v,updated_at) VALUES ('fee_bps',?,?) ON DUPLICATE KEY UPDATE v=VALUES(v),updated_at=VALUES(updated_at)", [String(bps), Date.now()]);
      ppFeeCache = { at: 0, bps: null };
      res.json({ ok: true, feeRate: bps / 10000, feePct: bps / 100 });
    } catch (e) { ppFail(res, e); }
  });
}
/* ===== PREDICT_POOL_END ===== */


app.get('/api/convert/quote',requireUser,walletFinancialReady,async(req,res)=>{
 try{res.json(await walletFinancialService.preview(String(req.query.from||''),String(req.query.to||''),String(req.query.amount||'')));}catch(e){walletFinancialError(res,e);}
});
app.post('/api/convert',walletFinancialLimiter,requireUser,requireApproved,walletFinancialReady,async(req,res)=>{
 try{res.json(await walletFinancialService.execute(req.user,req.body||{},'convert',(id,cur)=>Number((lockedBalances(id)||{})[cur])||0));}catch(e){walletFinancialError(res,e);}
});

// ---- سجل حركة المحفظة (كل ما يلمس الرصيد) ----
// يُبنى من دفتر الأستاذ الدائم wx_ledger (كل فرق رصيد يُكتب صفّاً هناك)
// ويُدمج مع سجل المعاملات الغنيّ (store.getTransactions) الذي يحمل نوع
// العملية والطرف الآخر والملاحظة. المطابقة بينهما بالعملة والمبلغ والوقت
// حتى لا تظهر العملية الواحدة مرّتين.
const WX_KIND_TYPE = {
  dep: 'deposit', wd: 'withdraw', conv: 'convert', xfer: 'transfer',
  trade: 'trade', fut: 'futures', fee: 'fee', copy: 'copy',
  pred_pool_bet: 'predict', pred_pool_win: 'predict', pred_pool_refund: 'predict',
  adm_c: 'admin', adm_d: 'admin', adj: 'adjust',
  addDeposit: 'deposit', debitBalance: 'withdraw',
  applyDeltas: 'adjust', setBalances: 'adjust',
};
function wxSignedAmount(type, amount) {
  const a = Math.abs(Number(amount) || 0);
  const t = String(type || '').toLowerCase();
  if (/withdraw|debit|sell|loss|fee|_out$/.test(t)) return -a;
  return Number(amount) < 0 ? -a : a;
}
app.get('/api/wallet/activity', requireUser, async (req, res) => {
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 200, 1), 400);
  const uid = String(req.user.id);
  let lrows = [];
  try { await ledger.ensure(); lrows = await ledger.historyOf(uid, Math.min(limit + 80, 800)); } catch (e) { lrows = []; }
  let trs = [];
  try { trs = store.getTransactions(uid) || []; } catch (e) { trs = []; }

  const used = new Set();
  const out = [];
  for (const t of trs) {
    const cur = String(t.currency || '').toUpperCase();
    if (!cur) continue;
    const tamt = Math.abs(Number(t.amount) || 0);
    const ts = Number(t.at) || 0;
    let mi = -1;
    for (let i = 0; i < lrows.length; i++) {
      if (used.has(i)) continue;
      const l = lrows[i];
      if (String(l.currency).toUpperCase() !== cur) continue;
      if (Math.abs(Math.abs(Number(l.amount)) - tamt) > 1e-6) continue;
      if (Math.abs(Number(l.created_at) - ts) > 25000) continue;
      mi = i; break;
    }
    if (mi >= 0) used.add(mi);
    out.push({
      id: 'T' + (t.id != null ? t.id : ts + cur),
      type: String(t.type || 'other'),
      currency: cur,
      amount: wxSignedAmount(t.type, t.amount),
      time: ts || Date.now(),
      status: String(t.status || 'done'),
      note: String(t.note || ''),
      counterparty: String(t.counterparty || ''),
    });
  }
  for (let i = 0; i < lrows.length; i++) {
    if (used.has(i)) continue;
    const l = lrows[i];
    const kind = String(l.kind || '');
    const type = WX_KIND_TYPE[kind] || 'adjust';
    out.push({
      id: 'L' + l.id,
      type,
      currency: String(l.currency || 'USDT').toUpperCase(),
      amount: Number(l.amount) || 0,
      time: Number(l.created_at) || Date.now(),
      status: 'done',
      note: String(l.note || ''),
      counterparty: '',
      rawKind: kind,
    });
  }
  out.sort((a, b) => b.time - a.time);
  res.setHeader('Cache-Control','no-store');
  res.json({ok:true,activity:out.filter(x=>!hiddenFromUserRecord(x)).slice(0,limit),limit});
});

// ---- Convert one currency to another (server-computed, money-safe) ----
// The server prices BOTH sides from ITS OWN live market cache, computes the
// received amount itself, then debits the source and credits the destination
// atomically (rollback on failure). The client NEVER dictates the credited
// amount, so a tampered request can't mint balance out of thin air. This swap
// stays inside ONE user's own wallet, so no money crosses between accounts.
const CONVERT_CUR = /^[A-Z0-9]{2,12}$/;
app.post('/api/wallet/convert',walletFinancialLimiter,requireUser,requireApproved,walletFinancialReady,async(req,res)=>{try{res.json(await walletFinancialService.execute(req.user,req.body||{},'convert',(id,cur)=>Number((lockedBalances(id)||{})[cur])||0));}catch(e){walletFinancialError(res,e);}});

// ---- Internal transfer between Spot and Futures wallets ----
// Moves one currency between the user's own Spot balance (server-authoritative,
// store.applyDeltas / debitBalance) and their Futures wallet (futuresApply).
// MONEY SAFETY: fully atomic with rollback. We debit the SOURCE first (which
// rejects any below-zero result), then credit the DESTINATION; if the credit
// fails for any reason we roll the debit back, so no balance is ever created
// and nothing is lost. Every rejected over-draw is logged to the security log.
app.post('/api/wallet/transfer-internal',strictLimiter,requireUser,(req,res)=>res.status(409).json({ok:false,error:'server_settlement_required'}));

// ---- Transfer to another account by its deposit address ----
// DEMO model: the sender's client already deducted the amount from its local
// wallet; here we credit the RECIPIENT by recording an incoming deposit plus a
// notification. Money can only be sent to an address that maps to a real,
// non-banned account. Self-transfers are rejected.
const TRANSFER_CUR = /^[A-Z0-9]{2,12}$/;

// ---- إخفاء هوية الأطراف في السجل (خصوصية) ----
// سجل الحركات يُعرض بجانب الحساب الآخر، فلا يجوز كشف الاسم الكامل.
// نُبقي الحرف الأول فقط ليتعرّف المستخدم على الطرف بلا كشف هويته.
function maskName(name) {
  const n = String(name == null ? '' : name).trim();
  if (!n) return 'مستخدم';
  if (n === 'الإدارة' || n === 'حساب داخلي' || n === 'مستخدم') return n;
  const first = Array.from(n)[0];
  return first + '***';
}
// «اسم مُخفّى (عنوان)» بلا كشف الاسم الكامل
function maskedParty(name, addr) {
  const a = String(addr || '').trim();
  return a ? (maskName(name) + ' (' + a + ')') : maskName(name);
}
app.post('/api/wallet/transfer',strictLimiter,requireUser,(req,res)=>res.status(409).json({ok:false,error:'server_settlement_required'}));

// ---- المفضلة (Favorites) — محفوظة على السيرفر لكل حساب ----
// الغاية: لو ضفت عملة للنجمة من الجوال تطلع على الكمبيوتر والعكس.
function normFavSym(v) {
  return String(v == null ? '' : v).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 30);
}
async function readFavs(uid) {
  const [rows] = await pool.query('SELECT symbol FROM favorites WHERE user_id = ? ORDER BY id ASC', [uid]);
  return rows.map((r) => r.symbol);
}
app.get('/api/favorites', requireUser, async (req, res) => {
  try {
    const uid = Number(req.user.uid);
    res.setHeader('Cache-Control','no-store');
    res.json({ ok: true, favorites: await readFavs(uid) });
  } catch (e) {
    console.warn('[favorites] read failed:', e.message);
    res.status(500).json({ error: 'db' });
  }
});
app.post('/api/favorites', requireUser, async (req, res) => {
  try {
    const uid = Number(req.user.uid);
    const b = req.body || {};
    res.setHeader('Cache-Control','no-store');
    if (!Array.isArray(b.list) && typeof b.on !== 'boolean') return res.status(400).json({error:'bad_favorite_state'});
    if (Array.isArray(b.list)) {
      // ترحيل/دمج قائمة كاملة (مرة واحدة عند أول تحميل من المتصفّح)
      const syms = Array.from(new Set(b.list.map(normFavSym).filter(Boolean))).slice(0, 300);
      for (const sym of syms) {
        await pool.query(
          'INSERT INTO favorites (user_id, symbol) VALUES (?, ?) ON DUPLICATE KEY UPDATE symbol = VALUES(symbol)',
          [uid, sym]);
      }
    } else {
      const sym = normFavSym(b.symbol);
      if (!sym) return res.status(400).json({ error: 'bad_symbol' });
      if (b.on === false) {
        await pool.query('DELETE FROM favorites WHERE user_id = ? AND symbol = ?', [uid, sym]);
      } else {
        await pool.query(
          'INSERT INTO favorites (user_id, symbol) VALUES (?, ?) ON DUPLICATE KEY UPDATE symbol = VALUES(symbol)',
          [uid, sym]);
      }
    }
    res.json({ ok: true, favorites: await readFavs(uid) });
  } catch (e) {
    console.warn('[favorites] write failed:', e.message);
    res.status(500).json({ error: 'db' });
  }
});

// ---- Admin-only notifications: 30 days from original receipt ----
let adminCleanupBusy=false;
async function cleanupAdminNotifications(){
  if(adminCleanupBusy||PERSIST_RO)return;
  adminCleanupBusy=true;
  try{
    if(futuresService?.ready)await futuresService.ready;
    const cleanup=async()=>{
      if(futuresService?.failed)throw Error('futures_reconciliation_required');
      const removed=pruneExpiredAdminNotifications(store);
      if(removed){store._save();dirtyPersistence.mark('apex-data.json');}
    };
    if(futuresService)await futuresService.snapshotWrite(cleanup);else await cleanup();
  }catch(e){console.warn('[admin-notification-retention]',e.message);}
  finally{adminCleanupBusy=false;}
}
const adminCleanupTimer=setInterval(cleanupAdminNotifications,60*60*1000);adminCleanupTimer.unref();
setTimeout(cleanupAdminNotifications,1500).unref();
// ---- سياسة ظهور أعمال الإدارة للمستخدم ----
// أي إجراء من لوحة الإدارة (إضافة/تعديل رصيد، توثيق، حظر، تصحيح محفظة...) لا يظهر
// في سجلات المستخدم ولا يوصله إشعارًا. الاستثناء الوحيد: تجميد الرصيد (شريطه + إشعاره)
// والإشعار الذي ترسله الإدارة يدويًا.
function hiddenFromUserRecord(x) {
  if (!x || typeof x !== 'object') return false;
  if (x.userVisible === false) return true;
  if (x.hidden === true) return true;
  const vis = String(x.visibility || '').toLowerCase();
  if (vis === 'internal' || vis === 'hidden') return true;
  // لا يظهر للمستخدم أي أثر لعمل إداري: دفتر الأستاذ يكتب حركات الإدارة
  // بأنواع adm_c / adm_d و adj (تسوية) و seal (ختم) — تُخفى دائماً.
  const _k = String(x.rawKind || x.kind || '').toLowerCase();
  if (/^adm/.test(_k) || _k === 'adj' || _k === 'adjust' || _k === 'seal') return true;
  const _t = String(x.type || x.rawType || '').toLowerCase();
  // سجلّات التجميد/فك التجميد تظهر للمستخدم كسجل عادي (مع السبب) — ليست إدارية.
  if (_t === 'freeze' || _t === 'unfreeze') return false;
  if (_t === 'admin' || _t === 'adjust' || _t === 'admin_credit' || _t === 'admin_debit' || _t === 'seal') return true;
  if (/الإدارة|من الإدارة|تعديل إداري|تسوية رصيد|تصحيح محفظة/.test(String(x.note || x.memo || x.counterparty || ''))) return true;
  let admin = false;
  try { admin = (typeof isAdministrativeRecord === 'function') && !!isAdministrativeRecord(x); } catch (e) { admin = false; }
  if (!admin) {
    const s = [x.type, x.rawType, x.kind, x.rawKind, x.category, x.action].filter(Boolean).join(' ').toLowerCase();
    if (/(^|[\s_])admin([\s_]|$)|^adm_[cd]$|balance_adjust|wallet_correct|setbalances|applydeltas|manual_adjust/.test(s)) admin = true;
  }
  if (!admin) {
    const from = String(x.from || x.source || '').toLowerCase();
    if (from === 'admin' || from === 'commission') admin = true;
  }
  return !!admin;
}
// إشعارات الإدارة: تظهر للمستخدم فقط إن كانت رسالة إدارية مرسلة له يدويًا
// أو إشعارًا معلَّمًا بـ userVisible:true (تجميد الرصيد / فكّه).
function adminNoticeVisibleToUser(n) {
  if (!n || typeof n !== 'object') return false;
  if (n.userVisible === false) return false;
  if (n.userVisible === true || n.manual === true || String(n.source || '') === 'admin_message') return true;
  // رسائل «إرسال إشعار» تحمل receivedAt + expiresAt
  if (n.receivedAt != null && n.expiresAt != null) return true;
  return false;
}
function userNotificationList(uid, now) {
  const t = now || Date.now();
  let raw = [];
  try { raw = store.getNotifications(uid) || []; } catch (e) { raw = []; }
  let base = [];
  try { base = userNotifications(raw, t) || []; } catch (e) { base = []; }
  const have = {};
  for (const n of base) if (n && n.id != null) have[String(n.id)] = 1;
  const out = base.slice();
  for (const n of raw) {
    if (!n) continue;
    if (n.id != null && have[String(n.id)]) continue;
    if (n.expiresAt != null && Number(n.expiresAt) <= t) continue;
    let isAdminNotice = (n.kind === 'admin');
    try { if (!isAdminNotice && typeof isAdministrativeNotice === 'function') isAdminNotice = !!isAdministrativeNotice(n); } catch (e) {}
    if (!isAdminNotice) continue;
    if (!adminNoticeVisibleToUser(n)) continue;
    out.push(Object.assign({}, n, { at: Number(n.at) || Number(n.receivedAt) || Number(n.ts) || t, read: !!n.read }));
  }
  out.sort(function (a, b) { return (Number(b.at) || 0) - (Number(a.at) || 0); });
  // إشعارات قديمة سبق أن أُرسلت من تعديل/إضافة الرصيد لا تظهر بعد الآن
  // (رسائل الإدارة اليدوية مستثناة لأنها تحمل manual/receivedAt+expiresAt).
  const oldAdjustTitle = /^(إضافة رصيد من الإدارة|خصم رصيد من الإدارة|تصحيح المحفظة من الإدارة)$/;
  return out.filter(function (n) {
    if (n.manual === true || (n.receivedAt != null && n.expiresAt != null)) return true;
    if (oldAdjustTitle.test(String(n.title || ''))) return false;
    if (String(n.kind || '') === 'money' && /إلى رصيدك من الإدارة/.test(String(n.body || ''))) return false;
    return true;
  });
}
app.get('/api/notifications', requireUser, (req,res)=>{
  res.setHeader('Cache-Control','no-store');
  try {
    const now=Date.now(),list=userNotificationList(req.user.id,now);
    res.json({ok:true,notifications:list,unread:list.filter(n=>!n.read).length,serverTime:now,retentionDays:30});
    void cleanupAdminNotifications();
  } catch (e) {
    console.error('[user-notifications]',e.message);
    res.setHeader('Retry-After','3');res.status(503).json({ok:false,error:'notifications_unavailable'});
  }
});
app.post('/api/notifications/read', requireUser, (req,res)=>{
  const id=(req.body||{}).id?String(req.body.id):'';
  const list=userNotificationList(req.user.id);
  if(id&&!list.some(n=>String(n.id)===id))return res.status(404).json({ok:false,error:'notification_not_found'});
  // Only visible notifications of this authenticated user may be marked read.
  for(const n of list)if(n.id!=null&&(!id||String(n.id)===id))store.markNotifRead(req.user.id,String(n.id));
  res.setHeader('Cache-Control','no-store');res.json({ok:true});
});

// ---- Support chat (user side) ----
app.get('/api/support/messages', requireUser, (req, res) => {
  store.markRead(req.user.id, 'user');
  res.json({ ok: true, messages: store.getMessages(req.user.id) });
});

app.post('/api/support/messages', strictLimiter, requireUser, (req, res) => {
  const text = String((req.body || {}).text || '').trim();
  if (!text) return res.status(400).json({ error: 'empty' });
  const msg = store.addMessage(req.user.id, 'user', text);
  res.json({ ok: true, message: msg });
});

// ---- Admin login (step 1: password) ----
app.post('/api/admin/login', strictLimiter, (req, res) => {
  const { username, password } = req.body || {};
  if (!adminCredentialEqual(username, ADMIN_USER) || !adminCredentialEqual(password, ADMIN_PASS)) {
    logSecurity(req, { kind: 'admin_login_fail', severity: 'warning', detail: 'admin password/username rejected', meta: { username: String(username || '').slice(0, 40) } });
    return res.status(401).json({ error: 'bad_credentials' });
  }
  // Password OK. If 2FA is already enabled, require a TOTP code before issuing
  // a real admin session. Otherwise, kick off first-time enrolment.
  if (twoFa.enabled && twoFa.secret) {
    const challenge = newPending('verify');
    return res.json({ ok: true, need2fa: true, challenge });
  }
  const secret = generateTotpSecret();
  const setupToken = newPending('setup', secret);
  return res.json({
    ok: true, needSetup: true, setupToken, secret,
    otpauth: otpauthUri(secret, username), issuer: ADMIN_2FA_ISSUER, account: String(username),
  });
});

// ---- Admin login (step 2: verify TOTP for an already-enrolled admin) ----
app.post('/api/admin/login/verify', strictLimiter, (req, res) => {
  const { challenge, code } = req.body || {};
  const p = takePending(challenge, 'verify');
  if (!p) {
    logSecurity(req, { kind: 'admin_2fa_fail', severity: 'warning', detail: 'invalid/expired 2FA challenge' });
    return res.status(401).json({ error: 'bad_challenge' });
  }
  if (!totpVerify(twoFa.secret, code)) {
    logSecurity(req, { kind: 'admin_2fa_fail', severity: 'warning', detail: 'wrong 2FA code at login' });
    return res.status(401).json({ error: 'bad_code' });
  }
  const token = store.createAdminSession();
  logSecurity(req, { kind: 'admin_login_ok', severity: 'info', detail: 'admin logged in with 2FA' });
  res.json({ ok: true, token });
});

// ---- First-time 2FA enrolment: confirm the authenticator code, then enable ----
app.post('/api/admin/2fa/enable', strictLimiter, (req, res) => {
  if (twoFa.enabled && twoFa.secret) return res.status(409).json({ error: 'already_enabled' });
  const { setupToken, code } = req.body || {};
  const p = takePending(setupToken, 'setup');
  if (!p || !p.secret) {
    logSecurity(req, { kind: 'admin_2fa_setup_fail', severity: 'warning', detail: 'invalid/expired setup token' });
    return res.status(401).json({ error: 'bad_setup' });
  }
  if (!totpVerify(p.secret, code)) {
    // Re-issue a fresh setup token bound to the SAME secret so the user can
    // retry without rescanning the QR.
    const retry = newPending('setup', p.secret);
    return res.status(401).json({ error: 'bad_code', setupToken: retry });
  }
  twoFaPending.clear();
  store.db.adminSessions = {}; // Revoke old admin sessions when changing enrolment.
  twoFa.secret = p.secret;
  twoFa.enabled = true;
  saveTwoFa();
  const token = store.createAdminSession();
  logSecurity(req, { kind: 'admin_2fa_enabled', severity: 'critical', detail: 'admin two-factor authentication enabled' });
  res.json({ ok: true, token });
});

// ---- 2FA status (for the panel) ----
app.post('/api/admin/logout', requireAdmin, (req, res) => {
  delete store.db.adminSessions[bearer(req)];
  store._save();
  res.json({ ok: true });
});

app.get('/api/admin/2fa/status', requireAdmin, (req, res) => {
  res.json({ ok: true, enabled: !!(twoFa.enabled && twoFa.secret), pinnedByEnv: !!twoFa.env });
});

// ---- Disable 2FA (requires a valid current code; blocked when pinned by env) ----
app.post('/api/admin/2fa/disable', strictLimiter, requireAdmin, (req, res) => {
  if (twoFa.env) return res.status(400).json({ error: 'pinned_by_env' });
  if (!(twoFa.enabled && twoFa.secret)) return res.json({ ok: true, enabled: false });
  const { code } = req.body || {};
  if (!totpVerify(twoFa.secret, code)) {
    logSecurity(req, { kind: 'admin_2fa_disable_fail', severity: 'warning', detail: 'wrong code on 2FA disable' });
    return res.status(401).json({ error: 'bad_code' });
  }
  twoFaPending.clear();
  store.db.adminSessions = {};
  store._save();
  twoFa.enabled = false;
  twoFa.secret = '';
  saveTwoFa();
  logSecurity(req, { kind: 'admin_2fa_disabled', severity: 'critical', detail: 'admin two-factor authentication disabled' });
  res.json({ ok: true, enabled: false });
});

app.get('/api/admin/stats', requireAdmin, async (req, res) => {
  try {
    const [[tot]] = await pool.query('SELECT COUNT(*) AS n FROM users');
    const [byStatus] = await pool.query('SELECT status, COUNT(*) AS n FROM users GROUP BY status');
    const counts = { pending: 0, approved: 0, rejected: 0, banned: 0 };
    for (const r of byStatus) counts[r.status || 'pending'] = Number(r.n) || 0;
    const base = (store.stats && store.stats()) || {};
    res.json({ ok: true, stats: Object.assign({}, base, {
      users: Number(tot.n) || 0,
      totalUsers: Number(tot.n) || 0,
      total: Number(tot.n) || 0,
      pending: counts.pending,
      approved: counts.approved,
      rejected: counts.rejected,
      banned: counts.banned,
    }) });
  } catch (err) {
    console.error('stats error:', err);
    try { return res.json({ ok: true, stats: (store.stats && store.stats()) || {} }); } catch (e) {}
    res.status(500).json({ error: 'stats_failed' });
  }
});

app.get('/api/admin/users', requireAdmin, async (req, res) => {
  try {
    const status = req.query.status ? String(req.query.status) : '';
    const params = [];
    let where = '';
    if (status) { where = ' WHERE u.status = ?'; params.push(status); }

    const [rows] = await pool.query(
      'SELECT u.id, u.username, u.name, u.email, u.status, u.country, u.reject_reason, u.created_at, u.last_seen, ' +
      ' u.ban_until, u.frozen, u.frozen_until, ' +
      ' d.doc_type AS doc_type, (d.image IS NOT NULL) AS has_doc ' +
      'FROM users u LEFT JOIN id_documents d ON d.user_id = u.id' + where +
      ' ORDER BY u.created_at DESC',
      params);

    const ONLINE_MS = 90 * 1000;
    const now = Date.now();
    const users = rows.map(u => ({
      id: String(u.id),
      uid: u.id,
      name: u.name || u.username || u.email,
      username: u.username || u.name || u.email,
      email: u.email,
      country: u.country || '',
      status: u.status || 'pending',
      rejectReason: u.reject_reason || '',
      createdAt: u.created_at ? new Date(u.created_at).toISOString() : new Date().toISOString(),
      created_at: u.created_at ? new Date(u.created_at).toISOString() : new Date().toISOString(),
      hasDoc: !!u.has_doc,
      hasIdDoc: !!u.has_doc,
      idDocType: u.doc_type || '',
      kycType: u.doc_type || (u.has_doc ? 'وثيقة هوية' : 'لا توجد وثيقة'),
      lastSeen: Number(u.last_seen) || 0,
      online: !!u.last_seen && (now - Number(u.last_seen)) < ONLINE_MS,
      banUntil: Number(u.ban_until) || 0,
      frozen: !!Number(u.frozen),
      frozenUntil: Number(u.frozen_until) || 0,
    }));

    res.json({ ok: true, users });
  } catch (err) {
    console.error('Error fetching admin users:', err);
    res.status(500).json({ error: 'Failed to fetch users' });
  }
});

// Admin: fetch one user's identity document (base64 image) for review.
app.get('/api/admin/users/:id/id-doc', requireAdmin, async (req, res) => {
  try {
    const [rows] = await pool.query(
      'SELECT doc_type, image, created_at FROM id_documents WHERE user_id = ? LIMIT 1',
      [req.params.id]);
    const d = rows[0];
    if (!d || !d.image) {
      // fallback to the JSON store (older documents)
      const legacy = (store && store.getIdDoc) ? store.getIdDoc(String(req.params.id)) : null;
      if (legacy && legacy.image) return res.json({ ok: true, type: legacy.type || '', image: legacy.image, at: legacy.at || 0 });
      return res.status(404).json({ error: 'no_doc' });
    }
    res.json({ ok: true, type: d.doc_type || '', image: d.image, at: d.created_at ? new Date(d.created_at).getTime() : 0 });
  } catch (err) {
    console.error('id-doc error:', err);
    res.status(500).json({ error: 'doc_failed' });
  }
});

// Admin: change a user's KYC/approval status in MySQL (source of truth).
async function adminSetStatus(id, status, reason, action, res, req) {
  try {
    // ban_permanent: الحظر العادي = دائم (1)، الحظر المؤقّت يبقى 0 فيُرفع تلقائياً عند انتهاء المدة.
    // رفع الحظر (unban) أو الموافقة (approve) يمسح العلم حتى لا يبقى معلّقاً.
    const permFlag = (action === 'ban') ? 1 : 0;
    const [r] = await pool.query(
      'UPDATE users SET status = ?, reject_reason = ?, ban_permanent = ? WHERE id = ?',
      [status, reason || null, permFlag, id]);
    if (!r.affectedRows) return res.status(404).json({ error: 'not_found' });
    const u = await dbGetUserById(id);
    // الإحالة: اعتماد الحساب يؤهّل إحالة صديقه (إن كان مُحالاً)، ويصرف مكافآت كانت بانتظار توثيق هذا الحساب
    try { if (String(status) === 'approved') { await qualifyReferral(id); } } catch (e) {}
    try { store.logAdmin && store.logAdmin({ admin: 'admin', action: action || status, targetId: String(id), targetEmail: u && u.email, targetName: u && (u.name || u.username) }); } catch (e) {}
    // سجل العمليات: قرار التوثيق / الحظر
    try {
      const kindMap = { approve: 'kyc_approved', reject: 'kyc_rejected', ban: 'account_banned', unban: 'account_unbanned' };
      const statusMap = { approve: 'ok', reject: 'rejected', ban: 'rejected', unban: 'ok' };
      logOps(req, {
        user: u ? { id: String(id), uid: u.id, name: u.name || u.username || u.email, email: u.email } : { id: String(id) },
        category: 'kyc',
        kind: kindMap[action] || ('status_' + status),
        status: statusMap[action] || 'info',
        detail: 'قرار الأدمن: ' + (action || status) + (reason ? (' — ' + reason) : ''),
        meta: { status, reason: reason || '' },
      });
    } catch (e) {}
    // إشعار المستخدم بقرار الحساب (يظهر في جرس الإشعارات) — الحظر النهائي يوضّح أنه دائم.
    try {
      if (u && (action === 'ban' || action === 'unban')) {
        store.addNotification && store.addNotification(String(id), {
          title: action === 'ban' ? '\u26d4 حظر نهائي للحساب' : '\u2705 رُفع الحظر عن حسابك',
          kind: 'admin',
          body: action === 'ban'
            ? 'تم حظر حسابك نهائياً بقرار من الإدارة' + (reason ? (': ' + reason) : '') + '. لن تتمكّن من الدخول أو التداول.'
            : 'تم رفع الحظر عن حسابك؛ يمكنك الدخول والتداول من جديد.',
        });
      }
    } catch (e) {}
    res.json({ ok: true, user: dbPublicUser(u) });
  } catch (err) {
    console.error('adminSetStatus error:', err);
    res.status(500).json({ error: 'status_failed' });
  }
}

app.post('/api/admin/users/:id/approve', requireAdmin, (req, res) =>
  adminSetStatus(req.params.id, 'approved', null, 'approve', res, req));

app.post('/api/admin/users/:id/reject', requireAdmin, (req, res) => {
  const reason = String((req.body || {}).reason || '').slice(0, 300);
  adminSetStatus(req.params.id, 'rejected', reason, 'reject', res, req);
});

app.post('/api/admin/users/:id/ban', requireAdmin, (req, res) =>
  adminSetStatus(req.params.id, 'banned', null, 'ban', res, req));

app.post('/api/admin/users/:id/unban', requireAdmin, (req, res) =>
  adminSetStatus(req.params.id, 'approved', null, 'unban', res, req));

// ---- Admin: حظر مؤقّت (لمدة محددة ثم يُرفع تلقائياً) ----
// body: { minutes } أو { hours } — يُخزن ban_until = الآن + المدة.
app.post('/api/admin/users/:id/ban-temp', requireAdmin, async (req, res) => {
  try {
    const b = req.body || {};
    let mins = Number(b.minutes) || (Number(b.hours) || 0) * 60;
    if (!(mins > 0)) mins = 60;
    mins = Math.min(mins, 525600); // سقف سنة
    const until = Date.now() + Math.round(mins * 60 * 1000);
    const [r] = await pool.query(
      'UPDATE users SET status = ?, ban_until = ? WHERE id = ?',
      ['banned', until, req.params.id]);
    if (!r.affectedRows) return res.status(404).json({ error: 'not_found' });
    const u = await dbGetUserById(req.params.id);
    try { store.logAdmin && store.logAdmin({ admin: 'admin', action: 'ban_temp', targetId: String(req.params.id), targetEmail: u && u.email, targetName: u && (u.name || u.username), note: 'حظر مؤقّت ' + mins + ' دقيقة' }); } catch (e) {}
    try { logOps(req, { user: u ? { id: String(u.id), uid: u.id, name: u.name || u.username || u.email, email: u.email } : { id: String(req.params.id) }, category: 'kyc', kind: 'account_banned_temp', status: 'rejected', detail: 'حظر مؤقّت حتى ' + new Date(until).toISOString(), meta: { minutes: mins, banUntil: until } }); } catch (e) {}
    res.json({ ok: true, banUntil: until, minutes: mins, user: dbPublicUser(u) });
  } catch (err) {
    console.error('ban-temp error:', err);
    res.status(500).json({ error: 'ban_temp_failed' });
  }
});

// ---- Admin: تجميد / فك تجميد رصيد المستخدم ----
// التجميد يمنع كل إخراج أموال (سحب/تحويل) دون حذف أي رصيد.
async function adminSetFrozen(id, frozen, res, req, until, reason) {
  try {
    const frozenUntil = frozen ? (Number(until) > 0 ? Number(until) : 0) : 0;
    const why = String(reason == null ? '' : reason).trim().slice(0, 200);
    const [r] = await pool.query('UPDATE users SET frozen = ?, frozen_until = ? WHERE id = ?', [frozen ? 1 : 0, frozenUntil, id]);
    if (!r.affectedRows) return res.status(404).json({ error: 'not_found' });
    const u = await dbGetUserById(id);
    const temp = frozen && frozenUntil > 0;
    const noteTxt = (frozen ? (temp ? ('تجميد مؤقّت للرصيد حتى ' + new Date(frozenUntil).toISOString()) : 'تجميد دائم للرصيد') : 'فك تجميد الرصيد') + (why ? (' — ' + why) : '');
    try { store.logAdmin && store.logAdmin({ admin: 'admin', action: frozen ? 'freeze' : 'unfreeze', targetId: String(id), targetEmail: u && u.email, targetName: u && (u.name || u.username), note: noteTxt }); } catch (e) {}
    // نص يظهر للمستخدم بسيط وبلا أي وسم إداري: «تم تجميد حسابك بسبب: …» / «تم رفع التجميد عن حسابك»
    const userTxt = frozen
      ? ('تم تجميد حسابك' + (why ? (' بسبب: ' + why) : ''))
      : ('تم رفع التجميد عن حسابك' + (why ? (' — ' + why) : ''));
    // يتسجّل في «السجلات» عند المستخدم كعملية عادية (تجميد الرصيد / فك التجميد) مع السبب
    try {
      store.addTransaction && store.addTransaction(String(id), {
        type: frozen ? 'freeze' : 'unfreeze', amount: 0, currency: 'USDT', status: 'done',
        at: Date.now(), note: userTxt,
      });
    } catch (e) {}
    try {
      store.addNotification && u && store.addNotification(String(id), {
        title: frozen ? 'تم تجميد حسابك' : 'تم رفع التجميد عن حسابك',
        kind: 'admin', userVisible: true, system: true,
        body: frozen ? (why ? ('بسبب: ' + why) : (temp ? 'لا يمكن السحب أو التحويل حتى انتهاء المدة.' : 'لا يمكن السحب أو التحويل أثناء التجميد.')) : (why || 'يمكنك السحب والتحويل الآن.'),
      });
    } catch (e) {}
    res.json({ ok: true, frozen: !!frozen, frozenUntil, user: dbPublicUser(u) });
  } catch (err) {
    console.error('freeze error:', err);
    res.status(500).json({ error: 'freeze_failed' });
  }
}
app.post('/api/admin/users/:id/freeze', requireAdmin, (req, res) => {
  const b = req.body || {};
  let until = 0;
  if (!(b.permanent === true || b.permanent === 'true' || b.permanent === 1 || b.permanent === '1')) {
    const mins = Number(b.minutes);
    if (mins > 0) until = Date.now() + Math.round(mins) * 60000;
  }
  return adminSetFrozen(req.params.id, true, res, req, until, b.reason);
});
app.post('/api/admin/users/:id/unfreeze', requireAdmin, (req, res) => adminSetFrozen(req.params.id, false, res, req, 0, (req.body || {}).reason));

// ---- Admin: استعام حساب مستخدم (البحث بالبريد) ----
app.get('/api/admin/account-lookup', requireAdmin, async (req, res) => {
  try {
    const email = String(req.query.email || '').trim().toLowerCase();
    if (!EMAIL_RE.test(email)) return res.status(400).json({ error: 'bad_email' });
    const u = await dbGetUserByEmail(email);
    if (!u) return res.status(404).json({ error: 'not_found' });
    res.json({ ok: true, user: dbPublicUser(u) });
  } catch (err) {
    console.error('account-lookup error:', err.message);
    res.status(500).json({ error: 'lookup_failed' });
  }
});

// ---- Admin: استعادة حساب (إعادة البريد و/أو كلمة المرور) ----
// للمستخدم الذي فقد كل بياناته: يبحث الأدمن بالبريد القديم، ثم يحوّل الحساب
// إلى بريد جديد ويعيّن كلمة مرور جديدة. body: { oldEmail, newEmail?, newPassword? }
app.post('/api/admin/recover-account', requireAdmin, async (req, res) => {
  try {
    const b = req.body || {};
    const oldEmail = String(b.oldEmail || '').trim().toLowerCase();
    const newEmailRaw = String(b.newEmail || '').trim().toLowerCase();
    const newPassword = String(b.newPassword || '');
    const force2fa = !!(b.force2fa === true || b.force2fa === 'true' || b.force2fa === 1 || b.force2fa === '1');
    if (!EMAIL_RE.test(oldEmail)) return res.status(400).json({ error: 'bad_old_email' });
    const user = await dbGetUserByEmail(oldEmail);
    if (!user) return res.status(404).json({ error: 'not_found' });
    let newEmail = newEmailRaw;
    if (newEmail) {
      if (!EMAIL_RE.test(newEmail) || newEmail.length > 160) return res.status(400).json({ error: 'bad_new_email' });
      if (newEmail !== oldEmail) {
        const taken = await dbGetUserByEmail(newEmail);
        if (taken && String(taken.id) !== String(user.id)) return res.status(409).json({ error: 'email_exists' });
      }
    } else {
      newEmail = oldEmail;
    }
    if (newPassword && (newPassword.length < 6 || newPassword.length > 200)) return res.status(400).json({ error: 'weak_password' });
    if (!newPassword && newEmail === oldEmail && !force2fa) return res.status(400).json({ error: 'nothing_to_change' });
    if (newPassword) {
      await pool.query('UPDATE users SET email = ?, password = ? WHERE id = ?', [newEmail, hashPassword(newPassword), user.id]);
    } else {
      await pool.query('UPDATE users SET email = ? WHERE id = ?', [newEmail, user.id]);
    }
    // تفعيل التحقّق بخطوتين لتعزيز أمان الحساب المستعاد (اختياري)
    if (force2fa) {
      try { await pool.query('UPDATE users SET force_2fa = 1 WHERE id = ?', [user.id]); } catch (e) {}
    }
    try { store.updateUser && store.updateUser(String(user.id), { email: newEmail }); } catch (e) {}
    const u = await dbGetUserById(user.id);
    const emailChanged = newEmail !== oldEmail;
    try {
      store.addNotification && store.addNotification(String(user.id), {
        title: 'استعادة الحساب', kind: 'security',
        body: 'قامت الإدارة باستعادة حسابك' + (emailChanged ? (' وتحويله إلى البريد ' + newEmail) : '') + (newPassword ? ' وتعيين كلمة مرور جديدة.' : '.') + (force2fa ? ' وتم تفعيل التحقّق بخطوتين لحماية حسابك.' : ''),
      });
    } catch (e) {}
    try {
      await sendMail({
        to: newEmail,
        subject: 'استعادة الحساب - Apex',
        text: 'تمّت استعادة حسابك من قبل إدارة Apex.' + (emailChanged ? (' بريدك الجديد: ' + newEmail + '.') : '') + (newPassword ? ' تم تعيين كلمة مرور جديدة؛ سجّل الدخول ثم غيّرها.' : '') + (force2fa ? ' تم تفعيل التحقّق بخطوتين.' : ''),
        html: renderEmailTemplate({
          title: 'استعادة الحساب',
          intro: 'تمّت استعادة حسابك من قبل إدارة Apex. فيما يلي تفاصيل التغييرات:',
          lines: [
            emailChanged ? ('بريدك الجديد: ' + newEmail) : '',
            newPassword ? 'تم تعيين كلمة مرور جديدة لحسابك؛ يُرجى تسجيل الدخول ثم تغييرها من الإعدادات.' : '',
            force2fa ? 'تم تفعيل التحقّق بخطوتين (2FA) لتعزيز أمان حسابك عند الدخول التالي.' : '',
          ].filter(Boolean),
          note: 'إن لم تطلب هذه الاستعادة فتواصل مع الدعم فوراً.',
        }),
      });
    } catch (e) {}
    try { store.logAdmin && store.logAdmin({ admin: 'admin', action: 'account_recover', targetId: String(user.id), targetEmail: newEmail, targetName: u && (u.name || u.username), note: 'استعادة حساب من ' + oldEmail + ' إلى ' + newEmail + (newPassword ? ' + كلمة مرور جديدة' : '') }); } catch (e) {}
    try { logOps(req, { user: { id: String(user.id), uid: user.id, name: u && (u.name || u.username || u.email), email: newEmail }, category: 'account', kind: 'account_recovered', status: 'ok', detail: 'استعادة حساب بواسطة الأدمن', meta: { oldEmail, newEmail, passwordReset: !!newPassword } }); } catch (e) {}
    try { logRecovery({ admin: (req.admin && req.admin.name) || 'admin', userId: String(user.id), userName: (u && (u.name || u.username || u.email)) || '', oldEmail, newEmail, emailChanged, passwordReset: !!newPassword, force2fa, ip: (req.headers['x-forwarded-for'] || req.ip || '').toString().split(',')[0].trim() }); } catch (e) {}
    res.json({ ok: true, user: dbPublicUser(u), oldEmail, newEmail, emailChanged, passwordReset: !!newPassword, force2fa });
  } catch (err) {
    console.error('recover-account error:', err.message);
    res.status(500).json({ error: 'recover_failed' });
  }
});

// ---- Admin: سجل تدقيق استعادة الحسابات ----
app.get('/api/admin/recovery-audit', requireAdmin, async (req, res) => {
  try {
    const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 100));
    res.json({ ok: true, count: recoveryAudit.count, entries: recoveryAudit.entries.slice(0, limit) });
  } catch (err) {
    console.error('recovery-audit error:', err.message);
    res.status(500).json({ error: 'audit_failed' });
  }
});

app.delete('/api/admin/users/:id', requireAdmin, async (req, res) => {
  try {
    await pool.query('DELETE FROM id_documents WHERE user_id = ?', [req.params.id]);
    await pool.query('DELETE FROM wallets WHERE user_id = ?', [req.params.id]);
    _walletDirty.delete(String(req.params.id));
    const [r] = await pool.query('DELETE FROM users WHERE id = ?', [req.params.id]);
    try { store.deleteUser && store.deleteUser(String(req.params.id)); } catch (e) {}
    res.json({ ok: !!r.affectedRows });
  } catch (err) {
    console.error('delete user error:', err);
    res.status(500).json({ error: 'delete_failed' });
  }
});

// ---- Admin: send a notification to one user ----
// Resolve a user by id from MySQL (source of truth), returning a store-shaped
// object so the existing ledger helpers (addDeposit / applyDeltas / balances)
// keep working, keyed by the SAME id string.
async function adminResolveUser(id) {
  const dbu = await dbGetUserById(id);
  if (!dbu) return null;
  // نفس التوحيد: اضمن وجود سجل الدفتر الموحّد بمعرّف MySQL
  let su = null;
  try {
    su = store.ensureUser(String(dbu.id), {
      uid: dbu.id, name: dbu.name || dbu.username || dbu.email,
      email: dbu.email, country: dbu.country || '', status: dbu.status || 'pending',
    });
  } catch (e) {}
  return {
    id: String(dbu.id), uid: dbu.id,
    name: dbu.name || dbu.username || dbu.email,
    email: dbu.email,
    balances: (su && su.balances) ? su.balances : {},
  };
}

// Notification writes share the existing platform snapshot lock, not wallet APIs.
async function notificationWrite(change){
  if(PERSIST_RO)throw Error('read_only_instance');
  if(futuresService?.ready)await futuresService.ready;
  const work=async()=>{
    if(futuresService?.failed)throw Error('futures_reconciliation_required');
    const result=change();store._save();dirtyPersistence.mark('apex-data.json');return result;
  };
  return futuresService?futuresService.snapshotWrite(work):work();
}
app.get('/api/admin/users/:id/notifications',requireAdmin,async(req,res)=>{
  try{const u=await adminResolveUser(req.params.id);if(!u)return res.status(404).json({ok:false,error:'not_found'});
    const notifications=adminInbox(store.getNotifications(u.id)||[]);res.setHeader('Cache-Control','no-store');
    res.json({ok:true,user:{id:u.id,name:u.name,email:u.email},notifications});
  }catch(e){res.status(503).json({ok:false,error:'notifications_unavailable'});}
});
app.post('/api/admin/users/:id/notify', requireAdmin, async (req,res)=>{
  const {title,body,key}=req.body||{},t=String(title||'').trim(),b=String(body||'').trim();
  if(!t&&!b)return res.status(400).json({ok:false,error:'empty'});
  if(t.length>160||b.length>4000)return res.status(400).json({ok:false,error:'too_long'});
  if(key&&(!/^[A-Za-z0-9_-]{8,100}$/.test(String(key))))return res.status(400).json({ok:false,error:'bad_request_key'});
  try{const u=await adminResolveUser(req.params.id);if(!u)return res.status(404).json({ok:false,error:'not_found'});
    const n=await notificationWrite(()=>{
      const previous=key&&(store.getNotifications(u.id)||[]).find(n=>n.kind==='admin'&&n.requestKey===String(key));
      if(previous){if(previous.title!==t||previous.body!==b)throw Error('notification_key_conflict');return previous;}
      const receivedAt=Date.now();const n=store.addNotification(u.id,{title:t,body:b,kind:'admin',receivedAt,userVisible:true,manual:true});
      if(!n)throw Error('notification_save_failed');n.receivedAt=receivedAt;n.expiresAt=receivedAt+ADMIN_NOTIFICATION_TTL;if(key)n.requestKey=String(key);
      store.logAdmin({admin:'admin',action:'notify',targetId:u.id,targetEmail:u.email,targetName:u.name,note:(t||b).slice(0,200)});return n;
    });res.json({ok:true,notification:n});
  }catch(e){res.status(e.message==='notification_key_conflict'?409:503).json({ok:false,error:e.message==='notification_key_conflict'?e.message:'notification_save_unavailable'});}
});
app.delete('/api/admin/users/:id/notifications/:notificationId',requireAdmin,async(req,res)=>{
  try{const u=await adminResolveUser(req.params.id);if(!u)return res.status(404).json({ok:false,error:'not_found'});
    const deleted=await notificationWrite(()=>{const removed=deleteAdminNotification(store,u.id,req.params.notificationId);
      if(removed)store.logAdmin({admin:'admin',action:'notification_delete',targetId:u.id,targetEmail:u.email,targetName:u.name,note:'حذف إشعار '+String(req.params.notificationId).slice(0,100)});return removed;});
    res.json({ok:true,deleted});
  }catch(e){res.status(503).json({ok:false,error:'notification_delete_unavailable'});}
});

// عدّل مسار /api/admin/users/:id/credit في server.js ليصبح async وينتظر الحفظ:
app.post('/api/admin/users/:id/credit', requireAdmin, async (req, res) => {
  const { amount, currency, note } = req.body || {};
  const amt = Number(amount);
  const cur = String(currency || 'USDT').toUpperCase();
  if (!/^[A-Z0-9]{2,12}$/.test(cur)) return res.status(400).json({ error: 'bad_currency' });
  if (!(amt > 0) || !isFinite(amt)) return res.status(400).json({ error: 'bad_amount' });
  const u = await adminResolveUser(req.params.id);
  if (!u) return res.status(404).json({ error: 'not_found' });
  // الشحن يمرّ من نفس بوابة كل حركة مالية (addDeposit): يحدّث الدفتر،
  // ويكتب في دفتر الأستاذ، ويُزامن wallets — لا كتابة مباشرة على wallets
  // (الكتابة المباشرة كانت تُنشئ مالاً خارج الدفتر ثم تعود وتُعتمد عند الإقلاع).
  const dep = store.addDeposit(u.id, {
    amount: amt, currency: cur, kind: 'admin', from: 'ADMIN', fromName: 'الإدارة',
    note: String(note || 'شحن رصيد من الإدارة').slice(0, 200),
  });
  store.addTransaction(u.id, {
    type: 'admin_credit', amount: amt, currency: cur,
    counterparty: 'الإدارة', note: String(note || 'شحن رصيد من الإدارة').slice(0, 200),
  });
  try { alertTransfer(u.id, { to: u.email, kind: 'deposit', amount: amt, currency: cur, counterparty: 'الإدارة' }); } catch (e) {}
  store.logAdmin({
    admin: 'admin', action: 'credit', targetId: u.id, targetEmail: u.email, targetName: u.name,
    amount: amt, currency: cur, note: String(note || 'شحن رصيد').slice(0, 200),
  });
  res.json({ ok: true, deposit: dep, balances: (store.findUserById(u.id) || {}).balances || {} });
});

// ---- Admin: تعيين محفظة كاملة (خريطة أرصدة) بدل تعديل عملة واحدة ----
//  يُستخدم لتصحيح حساب تضخّم رصيده: ترسل الأرصدة الصحيحة كما هي،
//  فتُكتب في الدفتر الرسمي مرة واحدة، وتُسجَّل في سجل الإدارة.
app.post('/api/admin/users/:id/portfolio', requireAdmin, async (req, res) => {
  const b = req.body || {};
  const map = (b.balances && typeof b.balances === 'object') ? b.balances : null;
  if (!map) return res.status(400).json({ error: 'bad_balances' });
  const u = await adminResolveUser(req.params.id);
  if (!u) return res.status(404).json({ error: 'not_found' });
  const clean = {};
  for (const k in map) {
    const cur = String(k).toUpperCase().slice(0, 12);
    const n = Number(map[k]);
    if (!/^[A-Z0-9]{2,12}$/.test(cur)) continue;
    if (!isFinite(n) || n < 0) return res.status(400).json({ error: 'bad_amount' });
    if (n > 0) clean[cur] = n;
  }
  const before = Object.assign({}, u.balances || {});
  store.setBalances(u.id, clean);
  try {
    const after = (store.findUserById(u.id) || {}).balances || {};
    const curs = new Set([].concat(Object.keys(before), Object.keys(after)));
    for (const cur of curs) {
      const d = +(Number(after[cur]) || 0) - (Number(before[cur]) || 0);
      if (Math.abs(d) > 1e-10) {
        store.addTransaction(u.id, { type: d >= 0 ? 'admin_credit' : 'admin_debit', amount: Math.abs(d),
          currency: cur, counterparty: 'الإدارة', note: 'تصحيح محفظة من الإدارة' });
      }
    }
  } catch (e) {}
  store.logAdmin({
    admin: 'admin', action: 'portfolio_set', targetId: u.id, targetEmail: u.email, targetName: u.name,
    amount: null, currency: '', note: String((b.reason || 'تصحيح محفظة').slice(0, 200)),
  });
  res.json({ ok: true, balances: (store.findUserById(u.id) || {}).balances || {} });
});

// ---- Admin: إعادة بناء جدول wallets من الدفتر الرسمي (اتجاه واحد) ----
//  بعد أي خلل، هذا المسار يجعل الجدول يطابق الدفتر تماماً: لا صفوف
//  مكرّرة، ولا عملات شبح، ولا أرقام تختلف بين الواجهة والقاعدة.
app.post('/api/admin/wallets/rebuild', requireAdmin, async (req, res) => {
  try {
    await ensureWalletsUnique();
    const list = (store && store.db && Array.isArray(store.db.users)) ? store.db.users : [];
    let n = 0, failed = 0;
    for (const u of list) {
      try {
        await walletsMirrorUser(u.uid || u.id, u.balances || {});
        n++;
      } catch (e) { failed++; }
    }
    res.json({ ok: true, users: n, failed });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ---- Admin: read ONE user's full per-currency balances (أرصدة وعملات المستخدم) ----
app.get('/api/admin/users/:id/balances', requireAdmin, async (req, res) => {
  const u = await adminResolveUser(req.params.id);
  if (!u) return res.status(404).json({ error: 'not_found' });
  // النظرة العامة = الرصيد الفوري (spot) + رصيد العقود (futures) معاً.
  const spot = u.balances || {};
  const futures = futuresBalances(u.id) || {};
  // ادمج العملات في إجمالي واحد لكل عملة (overview)
  const overview = {};
  for (const k in spot) overview[k] = (Number(overview[k]) || 0) + (Number(spot[k]) || 0);
  for (const k in futures) overview[k] = (Number(overview[k]) || 0) + (Number(futures[k]) || 0);
  res.json({
    ok: true, id: u.id, uid: u.uid, name: u.name || '', email: u.email || '',
    balances: spot, spot, futures, overview,
  });
});

// ---- Admin: manually adjust a user's balance for ANY coin (add / subtract / set) ----
// body: { currency, amount, mode: 'add' | 'sub' | 'set' }. Every change is
// written to the admin activity log (action: 'balance_adjust') so edits are
// auditable, plus a user transaction + notification.
app.post('/api/admin/users/:id/balance', requireAdmin, async (req, res) => {
  const b = req.body || {};
  const cur = String(b.currency || '').toUpperCase();
  if (!/^[A-Z0-9]{2,12}$/.test(cur)) return res.status(400).json({ error: 'bad_currency' });
  const amt = Number(b.amount);
  if (!isFinite(amt)) return res.status(400).json({ error: 'bad_amount' });
  const u0 = await adminResolveUser(req.params.id);
  if (!u0) return res.status(404).json({ error: 'not_found' });
  const mode = (b.mode === 'add' || b.mode === 'sub') ? b.mode : 'set';
  const curBal = Number((u0.balances || {})[cur]) || 0;
  let target;
  if (mode === 'add') target = curBal + Math.abs(amt);
  else if (mode === 'sub') target = curBal - Math.abs(amt);
  else target = Math.abs(amt);
  if (!(target >= 0)) target = 0;
  const delta = +(target - curBal).toFixed(10);
  let u = u0;
  if (delta !== 0) {
    u = store.applyDeltas(u0.id, { [cur]: delta });
    if (!u) return res.status(400).json({ error: 'apply_failed' });
  }
  const note = 'تعديل يدوي (' + mode + ') ← ' + target + ' ' + cur;
  store.addTransaction(u.id, {
    type: delta >= 0 ? 'admin_credit' : 'admin_debit', amount: Math.abs(delta), currency: cur,
    counterparty: 'الإدارة', note: 'تعديل رصيد يدوي من الإدارة',
  });
  store.logAdmin({
    admin: 'admin', action: 'balance_adjust', targetId: u.id, targetEmail: u.email, targetName: u.name,
    amount: delta, currency: cur, note,
  });
  res.json({ ok: true, currency: cur, newBalance: target, delta, balances: u.balances || {} });
});
// ---- Admin: financial transactions ledger (all users) ----
// Optional ?userId=... to filter to a single account.
app.get('/api/admin/transactions', requireAdmin, (req, res) => {
  const uid = req.query.userId ? String(req.query.userId) : '';
  const rows = uid ? store.getTransactions(uid).map((t) => {
    const u = store.findUserById(uid) || {};
    return { userId: uid, uid: u.uid, userName: u.name || '', userEmail: u.email || '', ...t };
  }) : store.getAllTransactions();
  res.json({ ok: true, transactions: rows });
});

// ---- Admin: الإيداعات والسحوبات (money flow) ----
// موجز موحّد لكل أوامر السحب والإيداع/التحويل: من أين وإلى أين،
// وهل وصلت الحوالة لحساب داخلي (✓ أخضر) أم لا (✗). السحوبات تُبنى
// من سجل العمليات (opsLog)، والإيداعات من دفتر الحركات الواردة.
app.get('/api/admin/money-flow', requireAdmin, (req, res) => {
  // السحوبات / الحوالات الصادرة من سجل العمليات
  const wd = (opsLog.entries || [])
    .filter((e) => e.category === 'withdraw' && e.kind === 'withdraw_ok')
    .map((e) => ({
      id: e.id, at: e.at, type: 'withdraw', status: e.status,
      delivered: !!(e.meta && e.meta.delivered),
      external: !!(e.meta && e.meta.external),
      amount: e.amount, currency: e.currency,
      fromName: e.userName || '', fromEmail: e.userEmail || '',
      toName: (e.meta && e.meta.recipientName) || '',
      toEmail: (e.meta && e.meta.recipientEmail) || '',
      address: (e.meta && e.meta.address) || '',
      detail: e.detail || '',
    }));
  // الإيداعات = الائتمانات الواردة (تحويل وارد + شحن إدارة)
  const txs = store.getAllTransactions();
  const dep = txs
    .filter((t) => t.type === 'transfer_in' || t.type === 'admin_credit')
    .map((t) => ({
      id: t.id, at: t.at,
      type: t.type === 'admin_credit' ? 'admin_credit' : 'deposit',
      status: 'ok', delivered: true, external: false,
      amount: t.amount, currency: t.currency,
      fromName: t.counterparty || (t.type === 'admin_credit' ? 'الإدارة' : ''), fromEmail: '',
      toName: t.userName || '', toEmail: t.userEmail || '',
      address: '', detail: t.note || '',
    }));
  const rows = wd.concat(dep).sort((a, b) => b.at - a.at).slice(0, 400);
  const summary = {
    withdrawals: wd.length,
    deposits: dep.length,
    delivered: wd.filter((w) => w.delivered).length,
    undelivered: wd.filter((w) => !w.delivered).length,
  };
  res.json({ ok: true, summary, rows });
});

// ---- Admin: activity log (credits / balance edits / bans / notifications) ----
app.get('/api/admin/logs', requireAdmin, (req, res) => {
  res.json({ ok: true, logs: store.getAdminLogs() });
});
// ---- Admin: SECURITY log (balance-tampering / money-safety attempts) ----
// Returns the money-safety audit trail plus a quick summary (counts by
// severity and last-24h). Optional ?severity=critical|warning|info filter.
app.get('/api/admin/security-logs', requireAdmin, (req, res) => {
  const entries = security.entries;
  const dayAgo = Date.now() - 86400000;
  const summary = {
    total: security.count,
    stored: entries.length,
    critical: entries.filter((e) => e.severity === 'critical').length,
    warning: entries.filter((e) => e.severity === 'warning').length,
    info: entries.filter((e) => e.severity === 'info').length,
    last24h: entries.filter((e) => e.at >= dayAgo).length,
  };
  const sev = String(req.query.severity || '').trim();
  let logs = entries;
  if (sev === 'critical' || sev === 'warning' || sev === 'info') logs = entries.filter((e) => e.severity === sev);
  res.json({ ok: true, summary, logs: logs.slice(0, 200) });
});
// ---- Admin: OPERATIONS log (withdrawals + KYC/verification lifecycle) ----
// Returns the business audit trail with a quick summary. Filters:
//   ?category=withdraw|kyc   ?status=ok|rejected|pending   ?userId=<id>
app.get('/api/admin/ops-log', requireAdmin, (req, res) => {
  const entries = opsLog.entries;
  const dayAgo = Date.now() - 86400000;
  const summary = {
    total: opsLog.count,
    stored: entries.length,
    withdraw: entries.filter((e) => e.category === 'withdraw').length,
    kyc: entries.filter((e) => e.category === 'kyc').length,
    rejected: entries.filter((e) => e.status === 'rejected').length,
    last24h: entries.filter((e) => e.at >= dayAgo).length,
  };
  const cat = String(req.query.category || '').trim();
  const st = String(req.query.status || '').trim();
  const uid = String(req.query.userId || '').trim();
  let logs = entries;
  if (cat) logs = logs.filter((e) => e.category === cat);
  if (st) logs = logs.filter((e) => e.status === st);
  if (uid) logs = logs.filter((e) => String(e.userId) === uid || String(e.uid) === uid);
  res.json({ ok: true, summary, logs: logs.slice(0, 300) });
});

// ---- Admin: سجلّ البريد (مراقبة نجاح/فشل إرسال الرسائل) ----
// يُظهِر آخر محاولات الإرسال مع ملخّص (ناجح/فاشل + آخر خطأ) حتى يراقب
// الأدمن فشل تسليم البريد (مثلاً كلمة تطبيقات خاطئة أو حجب من Gmail).
app.get('/api/admin/mail-log', requireAdmin, (req, res) => {
  try {
    const limit = Number(req.query.limit || 200);
    const stats = getMailStats();
    let logs = getMailLog({ limit });
    const only = String(req.query.only || '').trim();
    if (only === 'failed') logs = logs.filter((e) => !e.ok);
    else if (only === 'sent') logs = logs.filter((e) => e.ok);
    res.json({ ok: true, stats, logs });
  } catch (e) {
    res.json({ ok: true, stats: { total: 0, sent: 0, failed: 0, last24hFailed: 0, configured: isMailerConfigured() }, logs: [] });
  }
});
// ---- Admin: live order book (all pending + recent executed orders) ----
// Lets the admin monitor every account's server-side orders in real time:
// open (pending) limit orders plus the most recent filled/canceled ones,
// each enriched with the owner's name/email and the current OUR-price mark.
app.get('/api/admin/orders', requireAdmin, (req, res) => {
  const enrich = (o) => {
    const u = store.findUserById(o.userId) || {};
    return {
      id: o.id,
      userName: u.name || '', userEmail: u.email || '', uid: u.uid || '',
      sym: o.sym, base: o.base, quote: o.quote, side: o.side,
      price: o.price, qty: o.qty, notional: (Number(o.price) || 0) * (Number(o.qty) || 0),
      status: o.status, createdAt: o.createdAt || 0, filledAt: o.filledAt || 0,
      canceledAt: o.canceledAt || 0, cancelReason: o.cancelReason || '',
      execPrice: o.execPrice || 0, mark: priceOf(o.sym) || 0,
    };
  };
  const open = orders.filter((o) => o.status === 'open').map(enrich);
  const recent = orders.filter((o) => o.status !== 'open').slice(0, 80).map(enrich);
  const openNotional = open.reduce((s, o) => s + (o.notional || 0), 0);
  res.json({ ok: true, open, recent, openCount: open.length, openNotional });
});

// ---- Admin: live balances & total liquidity ----
// Values each account's reported balances using OUR live price caches
// (full market cache first, then the tracked-price cache), so the numbers
// are live and consistent with what users see on the pages.
async function requireFreshMarketSymbols(symbols) {
  const list = [...new Set(symbols)].filter(s => markets.get(s));
  if (!list.length) return;
  markets.touch(list);
  await markets.refreshSymbols(list,{maxAgeMs:1000,metadata:false});
}
function freshPriceOf(sym) {
  if(sym==='APXUSDT'){const c=apx.config();return c.enabled!==false&&c.asOf&&Date.now()-c.asOf<=30000?Number(c.price):null;}
  const at = markets.freshAt.get(sym) || 0;
  if (at && Date.now()-at<=30000) return Number(markets.get(sym).c)||null;
  const p=prices.get(sym);
  if(p && Date.now()-p.updatedAt<=30000) return Number(p.price)||null;
  return null;
}
function priceOf(sym) {
  if(sym==='APXUSDT')return Number(apx.config().price)||null;
  const m = markets.get(sym);
  if (m) {
    const v = m.lastPrice != null ? m.lastPrice : (m.c != null ? m.c : m.price);
    const n = parseFloat(v);
    if (isFinite(n)) return n;
  }
  const p = prices.get ? prices.get(sym) : null;
  if (p) {
    const v = p.price != null ? p.price : (p.c != null ? p.c : p.lastPrice);
    const n = parseFloat(v);
    if (isFinite(n)) return n;
  }
  return null;
}
const STABLES = new Set(['USDT', 'USDC', 'BUSD', 'FDUSD', 'TUSD', 'DAI']);
function valueUsd(balances) {
  let total = 0;
  for (const k in (balances || {})) {
    const amt = Number(balances[k]) || 0;
    if (amt <= 0) continue;
    if (STABLES.has(k)) { total += amt; continue; }
    const px = priceOf(k + 'USDT');
    if (px) total += amt * px;
  }
  return total;
}

app.get('/api/admin/liquidity', requireAdmin, async (req, res) => {
  try {
    const data = await buildLiquidityRows();
    res.json({ ok: true, ...data });
  } catch (err) {
    console.error('liquidity error:', err);
    res.status(500).json({ error: 'liquidity_failed' });
  }
});

// يبني صفوف الأرصدة (مستخدم + تفصيل عملات) مرة واحدة
// لتستخدمها كلّ من واجهة JSON وتصدير CSV.
async function buildLiquidityRows() {
  const ONLINE_MS = 90 * 1000;
  const now = Date.now();
  const [users] = await pool.query(
    'SELECT id, username, name, email, status, last_seen FROM users ORDER BY created_at DESC');
  const [wals] = await pool.query('SELECT user_id, currency, balance FROM wallets');
  const byUser = {};
  for (const w of wals) {
    const uid = String(w.user_id);
    const cur = String(w.currency || 'USDT').toUpperCase();
    byUser[uid] = byUser[uid] || {};
    byUser[uid][cur] = (Number(byUser[uid][cur]) || 0) + Number(w.balance || 0);
  }
  const rows = users.map((u) => {
    const uid = String(u.id);
    // الدفتر الموحّد (store) هو المصدر الرسمي للرصيد. نستخدم أرصدته
    // إن وجدت، ونستخدم جدول wallets كاحتياطي فقط لتجنّب العدّ المزدوج.
    let balances;
    try {
      const su = store.findUserById(uid);
      if (su && su.balances && Object.keys(su.balances).length) {
        balances = Object.assign({}, su.balances);
      } else {
        balances = Object.assign({}, byUser[uid] || {});
      }
    } catch (e) { balances = Object.assign({}, byUser[uid] || {}); }
    const balanceUsd = valueUsd(balances);
    // تفصيل كل عملة: عدد الحبات + قيمتها بـ USDT (لعرضها في لوحة الأدمن)
    const coins = Object.keys(balances).map((c) => {
      const amount = Number(balances[c]) || 0;
      const px = STABLES.has(c) ? 1 : (priceOf(c + 'USDT') || 0);
      return { currency: c, amount, usd: amount * px, price: px };
    }).filter((c) => c.amount > 1e-8).sort((a, b) => b.usd - a.usd);
    return {
      id: uid, uid: u.id,
      name: u.name || u.username || u.email,
      email: u.email,
      status: u.status || 'pending',
      balanceUsd, balances, coins,
      lastSeen: Number(u.last_seen) || 0,
      online: !!u.last_seen && (now - Number(u.last_seen)) < ONLINE_MS,
    };
  }).sort((a, b) => b.balanceUsd - a.balanceUsd);
  const totalLiquidity = rows.reduce((s, r) => s + r.balanceUsd, 0);
  const online = rows.filter((r) => r.online).length;
  return { rows, totalLiquidity, online, count: rows.length };
}

// ---- Admin: تصدير تقرير أرصدة المستخدمين إلى CSV ----
// صف لكل (مستخدم × عملة) مع BOM ليفتح العربي صحيحاً في Excel.
app.get('/api/admin/liquidity/export.csv', requireAdmin, async (req, res) => {
  try {
    const { rows, totalLiquidity } = await buildLiquidityRows();
    const esc = (v) => {
      let s = String(v == null ? '' : v);
      // حقن الصيغ: اسم/بريد يبدأ بـ = + - @ أو tab كان يُنفَّذ كصيغة عند فتح الملف
      // بـ Excel. نضيف علامة اقتباس قبلها فيُقرأ كنص عادي.
      if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
      return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    const lines = [];
    lines.push([
      'المعرّف', 'الاسم', 'البريد', 'الحالة', 'متصل',
      'العملة', 'الكمية', 'السعر USDT', 'القيمة USDT', 'إجمالي المحفظة USDT',
    ].map(esc).join(','));
    for (const r of rows) {
      const coins = (r.coins && r.coins.length) ? r.coins : [{ currency: '', amount: 0, price: 0, usd: 0 }];
      for (const c of coins) {
        lines.push([
          r.uid, r.name, r.email, r.status, r.online ? 'نعم' : 'لا',
          c.currency, (Number(c.amount) || 0).toFixed(8),
          (Number(c.price) || 0).toFixed(6), (Number(c.usd) || 0).toFixed(2),
          (Number(r.balanceUsd) || 0).toFixed(2),
        ].map(esc).join(','));
      }
    }
    lines.push('');
    lines.push([esc('الإجمالي العام USDT'), '', '', '', '', '', '', '', esc((Number(totalLiquidity) || 0).toFixed(2)), ''].join(','));
    const csv = '\uFEFF' + lines.join('\r\n');
    const fname = 'apex-balances-' + new Date().toISOString().slice(0, 10) + '.csv';
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="' + fname + '"');
    res.send(csv);
  } catch (err) {
    console.error('liquidity csv error:', err);
    res.status(500).json({ error: 'export_failed' });
  }
});

// ---- Admin: سجل عمليات الأرصدة (Audit Log) ----
// يرجّع أحدث التغييرات مع فلترة اختيارية (userId / currency).
app.get('/api/admin/balance-audit', requireAdmin, (req, res) => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 200, 1), 2000);
  const fUser = req.query.userId ? String(req.query.userId) : '';
  const fCur = req.query.currency ? String(req.query.currency).toUpperCase() : '';
  let entries = balAudit.entries;
  if (fUser) entries = entries.filter((e) => String(e.userId) === fUser);
  if (fCur) entries = entries.filter((e) => String(e.currency) === fCur);
  res.json({
    ok: true,
    count: balAudit.count || 0,
    total: balAudit.entries.length,
    entries: entries.slice(0, limit),
  });
});

// ---- تشخيص شامل: أين توجد الأموال فعلاً؟ (مقارنة كل المخازن) ----
// يقارن لكل مستخدم: دفتر الذاكرة (store) / جدول wallets / دفتر الأستاذ /
// محفظة العقود (futures). يكشف فوراً أي تعارض بين واجهة الموقع والقاعدة.
app.get('/api/admin/balance-doctor', requireAdmin, async (req, res) => {
  try {
    const out = { ok: true, users: [], mismatch: false, walletsTable: {}, ledger: {}, futures: {} };
    // 1) جدول wallets
    try {
      const [w] = await pool.query('SELECT user_id, currency, balance FROM wallets WHERE balance > 0');
      for (const r of (w || [])) {
        const u = String(r.user_id);
        out.walletsTable[u] = out.walletsTable[u] || {};
        out.walletsTable[u][r.currency] = Number(r.balance) || 0;
      }
    } catch (e) { out.walletsError = e.message; }
    // 2) دفتر الأستاذ الدائم
    try {
      await ledger.ensure();
      const lb = await ledger.allBalances();
      out.ledger = lb || {};
    } catch (e) { out.ledgerError = e.message; }
    // 3) محفظة العقود
    try { out.futures = futuresWallets || {}; } catch (e) {}
    // 4) دفتر الذاكرة + المقارنة
    const list = (store && store.db && Array.isArray(store.db.users)) ? store.db.users : [];
    for (const u of list) {
      const uid = String(u.id);
      const mem = {};
      for (const k in (u.balances || {})) {
        const n = Number(u.balances[k]) || 0;
        if (n > 0) mem[k] = n;
      }
      const wt = out.walletsTable[uid] || {};
      const lg = out.ledger[uid] || {};
      const fu = out.futures[uid] || {};
      const sumOf = (o) => { let t = 0; for (const k in o) t += Number(o[k]) || 0; return +t.toFixed(8); };
      const row = {
        userId: uid, name: u.name || '', email: u.email || '',
        store: mem, storeTotal: sumOf(mem),
        wallets: wt, walletsTotal: sumOf(wt),
        ledger: lg, ledgerTotal: sumOf(lg),
        futures: fu, futuresTotal: sumOf(fu),
      };
      // تعارض؟ أي مصدر فيه أموال والدفتر في الذاكرة صفر
      if (row.storeTotal === 0 && (row.walletsTotal > 0 || row.ledgerTotal > 0 || row.futuresTotal > 0)) {
        row.mismatch = true; out.mismatch = true;
      }
      out.users.push(row);
    }
    const s = balanceSummary();
    out.summary = s;
    res.json(out);
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// ---- فحص أمني دوري لسلامة الأرصدة (Balance Integrity Audit) ----
// يشتغل كل ساعة ويقارن أربعة مصادر للمال لكل مستخدم:
//   (1) الذاكرة/الملف store  (2) جدول wallets  (3) دفتر الأستاذ  (4) محفظة العقود
// ويُنبّه على أي حالة «خلق مال»: زيادة بلا سجل يقابلها، أو رصيد دفتر سالب،
// أو فروق كبيرة بين المصادر. النتيجة تُحفظ بآخر سجل وتُعرض في balance-doctor.
const BAL_AUDIT_STATE = { at: 0, findings: [], ok: true };
// Hourly integrity audit intentionally retained: detects out-of-process corruption.
async function runBalanceIntegrityAudit(force=false) {

  const out = { at: Date.now(), findings: [], ok: true };
  try {
    const list = (store && store.db && Array.isArray(store.db.users)) ? store.db.users : [];
    let walletRows = [];
    try {
      const [w] = await pool.query('SELECT user_id, currency, balance FROM wallets WHERE balance <> 0');
      walletRows = w || [];
    } catch (e) { out.walletsError = e.message; }
    const wMap = {};
    for (const r of walletRows) {
      const u = String(r.user_id);
      (wMap[u] = wMap[u] || {})[r.currency] = Number(r.balance) || 0;
    }
    let lMap = {};
    try { await ledger.ensure(); lMap = (await ledger.allBalances()) || {}; } catch (e) { out.ledgerError = e.message; }

    for (const u of list) {
      const uid = String(u.id);
      const mem = u.balances || {};
      const w = wMap[uid] || {};
      const lg = lMap[uid] || {};
      const curs = new Set([].concat(Object.keys(mem), Object.keys(w), Object.keys(lg)));
      for (const cur of curs) {
        const m = Number(mem[cur]) || 0;
        const wv = Number(w[cur]) || 0;
        const lv = Number(lg[cur]) || 0;
        // دفتر سالب => خصم تجاوز الرصيد في وقت ما (خلق/تلاعب)
        if (lv < -1e-6) {
          out.findings.push({ level: 'critical', kind: 'ledger_negative', userId: uid, currency: cur, ledger: lv, mem: m });
          out.ok = false;
        }
        // الفرق بين الذاكرة والدفتر كبير => حركة لم تُسجَّل
        const diff = Math.abs(m - lv);
        const tol = Math.max(1e-6, Math.abs(lv) * 1e-4);
        if (diff > tol && lv !== 0) {
          out.findings.push({ level: 'warning', kind: 'ledger_gap', userId: uid, currency: cur, mem: m, ledger: lv, diff: +diff.toFixed(8) });
        }
        // رصيد في wallets بلا مقابل بالذاكرة => خطر استعادة خاطئة
        if (wv > 1e-6 && m <= 1e-6) {
          out.findings.push({ level: 'warning', kind: 'wallets_only', userId: uid, currency: cur, wallets: wv });
          out.ok = false;
        }
      }
    }
    BAL_AUDIT_STATE.at = out.at;
    BAL_AUDIT_STATE.findings = out.findings.slice(0, 200);
    BAL_AUDIT_STATE.ok = out.ok;
    if (!out.ok) {
      console.warn('[balance-audit] ⚠️ مشاكل: ' + out.findings.length + ' — ' +
        JSON.stringify(out.findings.slice(0, 5)));
    } else {
      console.log('[balance-audit] ✅ كل الأرصدة متسقة (' + list.length + ' مستخدم)');
    }
  } catch (e) {
    console.error('[balance-audit]', e.message);
  }
}
// أول فحص بعد 3 دقائق من الإقلاع (نترك الاستعادة تكتمل)، ثم كل ساعة.
setTimeout(() => { runBalanceIntegrityAudit(); }, 3 * 60 * 1000).unref?.();
setInterval(() => { runBalanceIntegrityAudit(); }, 60 * 60 * 1000).unref?.();

// عرض نتيجة الفحص الأمني (للأدمن)
app.get('/api/admin/balance-audit', requireAdmin, (req, res) => {
  res.json({ ok: true, state: BAL_AUDIT_STATE });
});
// تشغيل الفحص فوراً
app.post('/api/admin/balance-audit/run', requireAdmin, async (req, res) => {
  await runBalanceIntegrityAudit();
  res.json({ ok: true, state: BAL_AUDIT_STATE });
});

// ---- دفتر الأستاذ الدائم: عرض الحركات + إعادة البناء + ختم الأرصدة الحالية ----
app.get('/api/admin/ledger', requireAdmin, async (req, res) => {
  try {
    await ledger.ensure();
    const items = await ledger.recent(Math.min(Number(req.query.limit) || 100, 500));
    const userId = req.query.userId ? String(req.query.userId) : '';
    const list = userId ? await ledger.historyOf(userId, 200) : items;
    const snapshot = await ledger.allBalances();
    res.json({ ok: true, items: list, snapshot });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// ختم الأرصدة الحالية في الدفتر الدائم (مرة واحدة/عند الحاجة)
// يكتب فرقاً لكل رصيد حتى يصبح الدفتر مطابقاً للواقع الحالي، فتصبح
// الأرصدة قابلة للاستعادة من الدفتر إلى الأبد.
app.post('/api/admin/ledger/seal', requireAdmin, async (req, res) => {
  try {
    const ok = await ledger.ensure();
    if (!ok) return res.status(503).json({ ok: false, error: 'ledger_unavailable' });
    const want = await ledger.allBalances();
    const users = (store.db && Array.isArray(store.db.users)) ? store.db.users : [];
    let sealed = 0, written = 0;
    for (const u of users) {
      const uid = String(u.id);
      const has = u.balances || {};
      const w = (want && want[uid]) || {};
      const keys = new Set([].concat(Object.keys(has), Object.keys(w)));
      for (const cur of keys) {
        const a = Number(has[cur]) || 0;
        const b = Number(w[cur]) || 0;
        const d = a - b;
        if (Math.abs(d) > 1e-10) {
          const okr = await ledger.record(uid, cur, d, 'seal', null, 'ختم أرصدة حالية');
          if (okr) written++;
        }
      }
      sealed++;
    }
    try { logSecurity(req, { kind: 'ledger_seal', severity: 'warning', detail: 'ختم أرصدة ' + sealed + ' مستخدم في الدفتر الدائم (' + written + ' حركة)', meta: { sealed, written } }); } catch (e) {}
    res.json({ ok: true, users: sealed, written });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// إعادة بناء الأرصدة من الدفتر الدائم (إصلاح شامل)
app.post('/api/admin/ledger/rebuild', requireAdmin, async (req, res) => {
  try {
    await ledger.ensure();
    const r = await ledger.rebuildFromLedger();
    const sync = await syncBalancesFromLedger('manual-rebuild');
    try { logSecurity(req, { kind: 'ledger_rebuild', severity: 'critical', detail: 'إعادة بناء الأرصدة من الدفتر الدائم', meta: { r, sync } }); } catch (e) {}
    res.json({ ok: true, rebuild: r, sync });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// ---- دفتر الأستاذ: حركات المستخدم نفسه (شفافية) ----
app.get('/api/wallet/ledger', requireUser, async (req, res) => {
  try {
    await ledger.ensure();
    const items = await ledger.historyOf(req.user.id, Math.min(Number(req.query.limit) || 50, 200));
    res.setHeader('Cache-Control','no-store');
    res.json({ok:true,items:items.filter(x=>!hiddenFromUserRecord(x))});
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// ---- طوارئ: استعادة فورية من آخر نسخة احتياطية غنية ----
// يُستخدم عندما يكتشف الأدمن أن الأرصدة صفر بعد إعادة تشغيل، فيرجّع
// أفضل نسخة من kv_backups فوراً (آخر نسخة تحتوي أرصدة فعلية) ويعيد
// تحميل المخزن بالذاكرة بلا حاجة لإعادة النشر.
app.post('/api/admin/emergency-restore', requireAdmin, async (req, res) => {
  try {
    await _ensureBackupTable();
    const [rows] = await pool.query('SELECT id, created_at, label, payload FROM kv_backups ORDER BY id DESC LIMIT 200');
    if (!rows || !rows.length) return res.status(404).json({ ok: false, error: 'لا توجد نسخ احتياطية' });
    let best = null, bestTotal = 0;
    for (const r of rows) {
      try {
        const p = JSON.parse(r.payload);
        const d = p && p.files && p.files['apex-data.json'];
        if (!d) continue;
        const t = _totalInJson(d);
        if (t > bestTotal) { bestTotal = t; best = { id: r.id, at: Number(r.created_at) || 0, files: p.files }; }
      } catch (e) {}
    }
    if (!best || !best.files) return res.status(404).json({ ok: false, error: 'لم نجد نسخة تحتوي أرصدة' });
    const written = [];
    for (const k in best.files) {
      if (PERSIST_FILES.indexOf(k) < 0) continue;
      try {
        writeFileSync(join(DATA_DIR, k), best.files[k]);
        _lastSnapshotHash[k] = _persistHash(best.files[k]);
        written.push(k);
      } catch (e) {}
    }
    // أعد رفعها إلى kv_store كي تثبت في القاعدة
    for (const k of written) {
      try {
        await pool.query(
          'INSERT INTO kv_store (k, v, updated_at) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE v=VALUES(v), updated_at=VALUES(updated_at)',
          [k, best.files[k], Date.now()]);
      } catch (e) {}
    }
    // أعد تحميل المخزن بالذاكرة فوراً
    try { if (typeof store !== 'undefined' && store && typeof store._load === 'function') store._load(); } catch (e) {}
    try { await updateSafeguard(); } catch (e) {}
    try { await recordBalanceCheck('emergency-restore'); } catch (e) {}
    try { logSecurity(req, { kind: 'emergency_restore', severity: 'critical', detail: 'استعادة طارئة من النسخة #' + best.id + ' (إجمالي $' + bestTotal + ')', meta: { id: best.id, total: bestTotal } }); } catch (e) {}
    res.json({ ok: true, backupId: best.id, total: bestTotal, files: written });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// ---- Admin: مراقبة الأرصدة بعد كل إعادة تشغيل (balance_checks) ----
// يعرض آخر 100 فحص (سبب/عدد مستخدمين/إجمالي/زمن) + آخر لقطة حفظ سليمة
// (kv_safeguard) للمقارنة بين ما هو على القرص وبين آخر دفتر سليم محفوظ.
app.get('/api/admin/balance-checks', requireAdmin, async (req, res) => {
  try {
    const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 500);
    const out = { ok: true, checks: [], safeguard: null };
    try {
      const [rows] = await pool.query(
        'SELECT id, reason, users, total_balance, created_at FROM balance_checks ORDER BY id DESC LIMIT ?',
        [limit]);
      out.checks = rows || [];
    } catch (e) { out.checksError = e.message; }
    try {
      const [sf] = await pool.query(
        'SELECT users, total_balance, updated_at FROM kv_safeguard WHERE k = ?', [SAFEGUARD_KEY]);
      if (sf && sf.length) out.safeguard = sf[0];
    } catch (e) { out.safeguardError = e.message; }
    res.json(out);
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// ---- Admin: إحصائيات السيولة اليومية (لوحة تحكم) ----
// يجمّع تغيرات الأرصدة (من سجل Audit) حسب اليوم → داخل/خارج/صافٍ بالدولار،
// بالإضافة إلى لقطة الوضع الحالي (إجمالي السيولة + عدد الحسابات + النشطون).
app.get('/api/admin/liquidity/daily', requireAdmin, async (req, res) => {
  try {
    const days = Math.min(Math.max(Number(req.query.days) || 14, 1), 90);
    const DAY = 86400000;
    // حدّد بداية النطاق (منتصف ليل قبل days-1 يوماً)
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const startMs = startOfToday - (days - 1) * DAY;
    // جهّز أياماً فارغة
    const buckets = {};
    const order = [];
    for (let i = 0; i < days; i++) {
      const d = new Date(startMs + i * DAY);
      const key = d.toISOString().slice(0, 10);
      buckets[key] = { date: key, inUsd: 0, outUsd: 0, netUsd: 0, deposits: 0, withdrawals: 0, changes: 0 };
      order.push(key);
    }
    const usdOf = (cur, amt) => {
      const c = String(cur).toUpperCase();
      const px = STABLES.has(c) ? 1 : (priceOf(c + 'USDT') || 0);
      return (Number(amt) || 0) * px;
    };
    for (const e of balAudit.entries) {
      if (!e || e.at < startMs) continue;
      const key = new Date(e.at).toISOString().slice(0, 10);
      const b = buckets[key];
      if (!b) continue;
      const usd = usdOf(e.currency, Math.abs(e.delta));
      b.changes += 1;
      if ((Number(e.delta) || 0) >= 0) { b.inUsd += usd; b.deposits += 1; }
      else { b.outUsd += usd; b.withdrawals += 1; }
    }
    const series = order.map((k) => {
      const b = buckets[k];
      b.inUsd = +b.inUsd.toFixed(2); b.outUsd = +b.outUsd.toFixed(2);
      b.netUsd = +(b.inUsd - b.outUsd).toFixed(2);
      return b;
    });
    const today = series[series.length - 1] || { inUsd: 0, outUsd: 0, netUsd: 0, deposits: 0, withdrawals: 0 };
    const totalIn = +series.reduce((s, b) => s + b.inUsd, 0).toFixed(2);
    const totalOut = +series.reduce((s, b) => s + b.outUsd, 0).toFixed(2);
    // لقطة الوضع الحالي
    let snapshot = { totalLiquidity: 0, accounts: 0, online: 0 };
    try {
      const liq = await buildLiquidityRows();
      snapshot = { totalLiquidity: +(liq.totalLiquidity || 0).toFixed(2), accounts: liq.count || 0, online: liq.online || 0 };
    } catch (e) {}
    res.json({
      ok: true, days, series, snapshot,
      today: { inUsd: today.inUsd, outUsd: today.outUsd, netUsd: today.netUsd, deposits: today.deposits, withdrawals: today.withdrawals },
      totals: { inUsd: totalIn, outUsd: totalOut, netUsd: +(totalIn - totalOut).toFixed(2) },
    });
  } catch (err) {
    console.error('liquidity daily error:', err);
    res.status(500).json({ error: 'daily_failed' });
  }
});

// ---- Admin: platform commission (trading fees collected) ----
// Returns the running commission totals (per currency), their total USD value
// using OUR live price caches, the number of fee events, and the most recent
// entries so the admin can audit where the revenue came from.
app.get('/api/admin/commission', requireAdmin, (req, res) => {
  const totals = commission.totals || {};
  res.json({
    ok: true,
    totals,
    totalUsd: valueUsd(totals),
    count: commission.count || 0,
    entries: (commission.entries || []).slice(0, 100),
  });
});

// ---- Admin: withdraw platform commission into a real account ----
// Moves the accumulated commission (per currency) OUT of the platform ledger
// and INTO a chosen account's real wallet balance (by UID or email). After
// this the ledger totals are reset to zero and the owner can withdraw the
// funds from that account like any normal balance. The move is logged and a
// deposit record is created so it is fully auditable.
app.post('/api/admin/commission/withdraw', requireAdmin, (req, res) => {
  const { uid, email } = req.body || {};
  let u = null;
  if (uid) u = store.listUsers().find((x) => String(x.uid) === String(uid)) || store.findUserById(String(uid));
  if (!u && email) u = store.findUserByEmail(String(email).trim().toLowerCase());
  if (!u) return res.status(404).json({ error: 'account_not_found' });

  const totals = commission.totals || {};
  const moved = {};
  let any = false;
  for (const cur in totals) {
    const amt = Number(totals[cur]) || 0;
    if (!(amt > 0)) continue;
    any = true;
    moved[cur] = amt;
    store.addDeposit(u.id, {
      amount: amt, currency: cur, kind: 'admin', from: 'COMMISSION', fromName: 'حساب عمولات المنصة',
      note: 'سحب عمولات المنصة',
    });
    store.addTransaction(u.id, {
      type: 'admin_credit', amount: amt, currency: cur,
      counterparty: 'عمولات المنصة', note: 'تحويل رصيد العمولات',
    });
    commission.entries.unshift({
      amount: amt, currency: cur, userId: u.id, userName: u.name || '',
      source: 'withdraw', at: Date.now(),
    });
  }
  if (!any) return res.status(400).json({ error: 'nothing_to_withdraw' });

  if (commission.entries.length > 500) commission.entries.length = 500;
  commission.totals = {};
  commission.count += 1;
  saveCommission();
  store.logAdmin({
    admin: 'admin', action: 'credit', targetId: u.id, targetEmail: u.email, targetName: u.name,
    amount: valueUsd(moved), currency: 'USD', note: 'سحب عمولات المنصة إلى الحساب',
  });
  res.json({ ok: true, moved, totalUsd: valueUsd(moved), account: { uid: u.uid, name: u.name, email: u.email } });
});

// ---- Admin: support chats ----
app.get('/api/admin/chats', requireAdmin, (req, res) => {
  res.json({ ok: true, chats: store.listChats() });
});

app.get('/api/admin/chats/:userId', requireAdmin, (req, res) => {
  store.markRead(String(req.params.userId), 'admin');
  res.json({ ok: true, messages: store.getMessages(String(req.params.userId)) });
});

app.post('/api/admin/chats/:userId/reply', requireAdmin, (req, res) => {
  const text = String((req.body || {}).text || '').trim();
  if (!text) return res.status(400).json({ error: 'empty' });
  const msg = store.addMessage(String(req.params.userId), 'admin', text);
  res.json({ ok: true, message: msg });
});

// ---- APX platform coin: public + admin endpoints ----
// Public reads (shared by all pages). Config + price history.
app.get('/api/apx', (req, res) => { res.setHeader('Cache-Control','no-store');res.json(apx.config()); });
// Public read-only simulation. Never matched by /api/orders or added to real trade history.
app.get('/api/apx/depth', (req,res)=>{
 res.setHeader('Cache-Control','no-store');
 res.json(simulatedApxDepth(apx.config(),{limit:req.query.limit}));
});
app.get('/api/apx/history', async (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 500, 5000);
  try { res.setHeader('Cache-Control','private, max-age=10'); res.json(await apxMonthPoints(Math.min(720, limit))); }
  catch (_) { res.status(503).json({ error: 'apx_storage_unavailable' }); }
});
// شموع APX المركزية (نفس الشموع لكل الحسابات، محفوظة على السيرفر)
app.get('/api/apx/klines', async (req, res) => {
  const interval = String(req.query.interval || '15m');
  if (!VALID_INTERVAL.has(interval)) return res.status(400).json({ error: 'bad_interval' });
  const limit = Math.min(2000, Math.max(1, Math.floor(Number(req.query.limit) || 500)));
  const end = req.query.endTime == null ? null : Number(req.query.endTime);
  if (end != null && (!Number.isSafeInteger(end) || end < 0)) return res.status(400).json({ error: 'bad_end_time' });
  try {
    const bars = await apxMonthBars(interval, limit, end);
    res.setHeader('Cache-Control', 'private, max-age=10');
    res.json(bars);
  } catch (_) { res.status(503).json({ error: 'apx_storage_unavailable' }); }
});
// A logged-in user reports an APX buy; the server decides if it is "big"
// (>= APX_BIG_ORDER USDT) and, if so, records an admin notification. The email
// is taken from the authenticated session, never trusted from the client body.
app.post('/api/apx/notify', requireUser, async (req, res) => {
  const b = req.body || {};
  try{const result=apx.notify({ side: b.side, qty: b.qty, price: b.price, value: b.value, email: req.user.email });await persistApxSnapshot();res.json(result);}catch(e){res.status(503).json({error:'apx_storage_unavailable'});}
});
// APX execution is blocked by the emergency gate until server-side settlement exists.
app.post('/api/apx/trade', requireUser, (req, res) => {
  const b = req.body || {};
  res.json(apx.trade({ side: b.side, qty: b.qty, value: b.value, email: req.user.email }));
});
// رصيد المستخدم الحالي من APX (مرجعي على السيرفر)
app.get('/api/apx/holding', requireUser, (req, res) => {
  const qty = Math.max(0,Number(store.findUserById(req.user.id)?.balances?.APX||0));
  res.json({ qty, usdt: +(qty * apx.config().price).toFixed(2) });
});
// سجل عمليات APX للمستخدم (Order History)
app.get('/api/apx/orders', requireUser, walletReportReady, (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 100, 500);
  const actual=(store.getTransactions(req.user.id)||[]).filter(t=>t.currency==='APX'&&['order_buy','order_sell'].includes(t.type)&&Number(t.price)>0)
    .map(t=>({id:t.id,t:Number(t.at||t.time),side:t.type==='order_buy'?'buy':'sell',qty:Number(t.amount),price:Number(t.price),value:Number(t.amount)*Number(t.price)}));
  const unique=new Map();
  for(const o of actual){if(o.id&&!unique.has(o.id))unique.set(o.id,o);}
  res.setHeader('Cache-Control','no-store');res.json([...unique.values()].sort((a,b)=>b.t-a.t).slice(0,limit));
});
// Admin: read full config + history, update price/change/volume/supply/enabled,
// and manage big-order notifications. All guarded by requireAdmin.
app.get('/api/admin/apx', requireAdmin, async (req, res) => {
  let history = [];
  try { history = await apxMonthPoints(720); } catch (_) {}
  const c = apx.config();
  const _lv = _apxRamp ? _apxRampAt(Date.now()) : null;
  const out = _apxRamp ? { ...c, price: _apxRamp.to, chg: _apxRamp.chgTo, livePrice: _lv?_lv.price:Number(c.price)||0, liveChg: _lv?_lv.chg:Number(c.chg)||0, ramping: true, rampFrom: _apxRamp.from, rampEndsAt: _apxRamp.endAt } : c;
  res.json({ config: out, history, bigOrder: apx.bigOrder, ramping: !!_apxRamp });
});
// أرصدة المستخدمين من APX مقيّمة بالدولار (للوحة الأدمن)
app.get('/api/admin/apx/holdings', requireAdmin, walletReportReady, (req, res) => {
 const price=Number(apx.config().price)||0;res.json((store.db.users||[]).map(u=>({email:u.email,qty:Math.max(0,Number(u.balances?.APX||0)),usdt:Math.max(0,Number(u.balances?.APX||0))*price})).filter(u=>u.qty>0));
});
// إدارة يدوية لرصيد مستخدم من APX (ضبط لقيمة محددة أو إضافة/خصم)
// body: { email, qty, mode: 'set' | 'add' }
app.post('/api/admin/apx/holding', requireAdmin, async (req, res) => {
  const b = req.body || {};
  const email = String(b.email || '').trim().toLowerCase();
  if (!email) return res.status(400).json({ ok: false, error: 'bad_email' });
  const n = Number(b.qty);
  if (!isFinite(n)) return res.status(400).json({ ok: false, error: 'bad_qty' });
  try{const qty = (b.mode === 'add') ? apx.addHold(email, n) : apx.setHold(email, n);await persistApxSnapshot();
  res.json({ ok: true, email, qty, usdt: +(qty * apx.config().price).toFixed(2) });}catch(e){res.status(503).json({error:'apx_storage_unavailable'});}
});
app.post('/api/admin/apx', requireAdmin, async (req, res) => {
  try{
    const b = req.body || {};
    const now = Date.now();
    const cur = apx.config();
    const eff = _apxRamp ? _apxRampAt(now).price : (Number(cur.price) || 0);
    const wantP = Number(b.price);
    const wantChg = (b.chg != null && isFinite(Number(b.chg))) ? Number(b.chg) : null;
    const patch = { ...b };
    delete patch.rampMs;
    if (isFinite(wantP) && wantP > 0) {
      const sameTarget = _apxRamp && Math.abs(wantP - _apxRamp.to) / _apxRamp.to < 0.0005;
      if (sameTarget) {
        if (wantChg != null && Math.abs(wantChg - _apxRamp.chgTo) > 0.005) { const e0 = _apxRampAt(now); _apxRamp.chgFrom = e0 ? e0.chg : _apxRamp.chgFrom; _apxRamp.chgTo = wantChg; }
        delete patch.price; delete patch.chg;
      } else if (eff > 0 && Math.abs(wantP / eff - 1) > (wantChg != null ? 0.01 : 0.0005)) { // مع إرسال نسبة: إشارة سعر أقل من 1% تُعتبر لمسة اتجاه لا تغيير سعر
        const dPct = Math.abs(wantP / eff - 1) * 100;
        // «تلقائي»: سرعة واقعية ~1% كل ٣ دقائق ونص (بين ٣ دقائق وساعتين) حتّى تبان الحركة كتدرّج مو كقفزة شمعة وحدة
        const autoMs = Math.round(Math.max(200000, Math.min(7200000, dPct * 200000)));
        const rampMs = (b.rampMs != null && isFinite(Number(b.rampMs)) && Number(b.rampMs) >= 0) ? Math.max(0, Math.min(7 * 86400000, Number(b.rampMs))) : autoMs;
        if (rampMs > 0) {
          if (_apxRamp) { const e0 = _apxRampAt(now); _apxRamps.push({ startAt: _apxRamp.startAt, endAt: now, f: Math.pow(_apxRamp.to / _apxRamp.from, e0 ? e0.u : 1) }); }
          _apxRamp = { from: eff, to: wantP, startAt: now, endAt: now + rampMs, chgFrom: Number(cur.chg) || 0, chgTo: wantChg != null ? wantChg : (Number(cur.chg) || 0) };
          _apxRamps.push({ startAt: now, endAt: now + rampMs, f: wantP / eff });
          _apxRamps = _apxRamps.filter(r => r.endAt > now - 40 * 86400000).slice(-80);
          _apxSaveRamps();
          _apxChgSyncUntil = now + rampMs + 86400000;
          delete patch.price; delete patch.chg; // السعر والنسبة يتحركان تدريجياً عبر محرّك التدرّج
        } else if (_apxRamp) { _apxRamp = null; } // «فوري»: إلغاء أي تدرّج سابق وتطبيق القيمة مباشرة
      }
    }
    // الأدمن حدّد النسبة (اتجاه الشارت) دون تغيير السعر → تبقى ثابتة وتقود اتجاه آخر 24 ساعة
    if (wantChg != null && Object.prototype.hasOwnProperty.call(patch, 'chg')) _apxSetChgManual(true);
    const config = Object.keys(patch).length ? apx.update(patch) : cur;
    await persistApxSnapshot();
    const _lv = _apxRamp ? _apxRampAt(Date.now()) : null;
    const out = _apxRamp ? { ...config, price: _apxRamp.to, chg: _apxRamp.chgTo, livePrice: _lv?_lv.price:Number(config.price)||0, liveChg: _lv?_lv.chg:Number(config.chg)||0, ramping: true, rampFrom: _apxRamp.from, rampEndsAt: _apxRamp.endAt } : config;
    res.json({ ok: true, config: out, ramping: !!_apxRamp });
  }catch(e){res.status(503).json({error:'apx_storage_unavailable'});}
});
app.get('/api/admin/apx/notifications', requireAdmin, (req, res) => {
  res.json(apx.notifications({ unreadOnly: req.query.unread === '1' }));
});
app.post('/api/admin/apx/notifications/read', requireAdmin, async (req, res) => {
  try{const result=apx.markRead((req.body && req.body.ids) || null);await persistApxSnapshot();res.json(result);}catch(e){res.status(503).json({error:'apx_storage_unavailable'});}
});

// ============================================================
//  تنبيهات تنفيذ الأوامر المعلّقة (للأدمن — فوري)
// ============================================================
app.get('/api/admin/order-alerts', requireAdmin, (req, res) => {
  const items = orderAlerts.items.slice(0, 60);
  const unread = orderAlerts.items.filter((a) => !a.read).length;
  res.json({ ok: true, items, unread });
});
app.post('/api/admin/order-alerts/read', requireAdmin, (req, res) => {
  const ids = (req.body && req.body.ids) || null;
  if (Array.isArray(ids) && ids.length) {
    const set = new Set(ids);
    orderAlerts.items.forEach((a) => { if (set.has(a.id)) a.read = true; });
  } else {
    orderAlerts.items.forEach((a) => { a.read = true; });
  }
  orderAlerts.lastReadAt = Date.now();
  saveOrderAlerts();
  res.json({ ok: true, unread: orderAlerts.items.filter((a) => !a.read).length });
});

// ---- Admin: تنبيهات الأدمن الفورية (سحب كبير / أحداث حساسة) ----
app.get('/api/admin/admin-alerts', requireAdmin, (req, res) => {
  const items = adminAlerts.items.slice(0, 80);
  const unread = adminAlerts.items.filter((a) => !a.read).length;
  res.json({ ok: true, items, unread, threshold: LARGE_WITHDRAW_USD });
});
app.post('/api/admin/admin-alerts/read', requireAdmin, (req, res) => {
  const ids = (req.body && req.body.ids) || null;
  if (Array.isArray(ids) && ids.length) {
    const set = new Set(ids);
    adminAlerts.items.forEach((a) => { if (set.has(a.id)) a.read = true; });
  } else {
    adminAlerts.items.forEach((a) => { a.read = true; });
  }
  adminAlerts.lastReadAt = Date.now();
  saveAdminAlerts();
  res.json({ ok: true, unread: adminAlerts.items.filter((a) => !a.read).length });
});

// ============================================================
//  النسخ الاحتياطي لقاعدة البيانات (للأدمن)
//  عرض النسخ + إنشاء نسخة يدوية + استعادة إلى أي نقطة
// ============================================================
app.get('/api/admin/backups', requireAdmin, async (req, res) => {
  try {
    await _ensureBackupTable();
    const [rows] = await pool.query('SELECT id, created_at, label, LENGTH(payload) AS size FROM kv_backups ORDER BY id DESC LIMIT 60');
    const items = rows.map((r) => {
      let files = 0;
      return { id: r.id, createdAt: Number(r.created_at) || 0, label: r.label || '', size: Number(r.size) || 0, files };
    });
    res.json({ ok: true, items });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
app.post('/api/admin/backups', requireAdmin, async (req, res) => {
  try {
    await snapshotDataToDb(true); // تأكد أن الملفات أحدث ما يكون على القرص
    const label = String((req.body && req.body.label) || 'manual').slice(0, 180);
    const id = await createBackup(label);
    // Audit log: record who created a manual backup and when.
    try { logSecurity(req, { kind: 'backup_created', severity: 'info', detail: 'إنشاء نسخة احتياطية يدوية #' + id + ' (' + label + ')', meta: { id, label } }); } catch (e) {}
    res.json({ ok: true, id });
  } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
app.post('/api/admin/backups/:id/restore', requireAdmin, async (req, res) => {
  try {
    await _ensureBackupTable();
    const [rows] = await pool.query('SELECT payload FROM kv_backups WHERE id = ?', [req.params.id]);
    if (!rows || !rows.length) return res.status(404).json({ ok: false, error: 'not_found' });
    let data;
    try { data = JSON.parse(rows[0].payload); } catch (e) { return res.status(400).json({ ok: false, error: 'bad_payload' }); }
    const files = (data && data.files) || {};
    // Audit log (critical): a restore overwrites live data + restarts the
    // server, so record who triggered it, from which backup, and how many
    // files it carried BEFORE we begin.
    try {
      logSecurity(req, {
        kind: 'backup_restore',
        severity: 'critical',
        detail: 'استعادة قاعدة البيانات من النسخة الاحتياطية #' + req.params.id + ' (سيُعاد تشغيل الخادم)',
        meta: { backupId: String(req.params.id), fileCount: Object.keys(files).length },
      });
    } catch (e) {}
    // Manual-only: the admin must explicitly create a backup before restoring if needed.
    _restoreInProgress = true;
    // اكتب محتوى النسخة إلى القرص + kv_store (حتى يُستعاد بعد إعادة التشغيل)
    mkdirSync(DATA_DIR, { recursive: true });
    for (const f of PERSIST_FILES) {
      const content = files[f];
      if (content == null) continue;
      const p = join(DATA_DIR, f);
      try { writeFileSync(p, content); } catch (e) {}
      try {
        await pool.query('INSERT INTO kv_store (k, v, updated_at) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE v=VALUES(v), updated_at=VALUES(updated_at)', [f, content, Date.now()]);
      } catch (e) {}
      _lastSnapshotHash[f] = _persistHash(content);
    }
    res.json({ ok: true, restarting: true });
    // أعد تشغيل الخادم لتحميل البيانات المستعادة بشكل نظيف ومتسق
    _persistFinalDone = true; // امنع اللقطة النهائية من الكتابة فوق kv_store
    setTimeout(function () { console.log('[backup] إعادة تشغيل بعد استعادة نسخة #' + req.params.id); process.exit(0); }, 900);
  } catch (e) {
    _restoreInProgress = false;
    try { res.status(500).json({ ok: false, error: e.message }); } catch (ee) {}
  }
});

// ============================================================
//  التقرير الإحصائي الأسبوعي (Weekly report) — يُرسل للأدمن
//  يجمع أرقام المنصّة الرئيسية مرّة كل أسبوع ويُرسلها بالبريد.
//  وقت آخر إرسال محفوظ على القرص حتى لا يتكرّر الإرسال عند إعادة التشغيل.
// ============================================================
const WEEKLY_REPORT_FILE = join(__dirname, 'data', 'apex-weekly-report.json');
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
function adminReportEmail() {
  return String(process.env.ADMIN_EMAIL || process.env.REPORT_EMAIL || process.env.MAIL_FROM_EMAIL || '').trim();
}
function loadWeeklyState() {
  try { if (existsSync(WEEKLY_REPORT_FILE)) return JSON.parse(readFileSync(WEEKLY_REPORT_FILE, 'utf8')) || {}; } catch (e) {}
  return {};
}
function saveWeeklyState(s) {
  try { mkdirSync(dirname(WEEKLY_REPORT_FILE), { recursive: true }); writeFileSync(WEEKLY_REPORT_FILE, JSON.stringify(s)); } catch (e) {}
}
async function buildWeeklyStats() {
  const now = Date.now();
  const since = now - WEEK_MS;
  const out = { generatedAt: now, users: 0, newUsers: 0, pending: 0, approved: 0, rejected: 0, banned: 0,
    commission: {}, opsWeek: 0, securityWeek: 0, backups: 0 };
  try { const [[t]] = await pool.query('SELECT COUNT(*) AS n FROM users'); out.users = Number(t.n) || 0; } catch (e) {}
  try {
    const [bs] = await pool.query('SELECT status, COUNT(*) AS n FROM users GROUP BY status');
    for (const r of bs) { const k = r.status || 'pending'; if (k in out) out[k] = Number(r.n) || 0; }
  } catch (e) {}
  try { const [[nu]] = await pool.query('SELECT COUNT(*) AS n FROM users WHERE created_at >= FROM_UNIXTIME(?)', [Math.floor(since / 1000)]); out.newUsers = Number(nu.n) || 0; } catch (e) {}
  try { out.commission = Object.assign({}, commission.totals || {}); } catch (e) {}
  try { out.opsWeek = (opsLog.entries || []).filter((x) => (x.at || 0) >= since).length; } catch (e) {}
  try { out.securityWeek = (security.entries || []).filter((x) => (x.at || 0) >= since).length; } catch (e) {}
  try { const [[b]] = await pool.query('SELECT COUNT(*) AS n FROM kv_backups'); out.backups = Number(b.n) || 0; } catch (e) {}
  return out;
}
function weeklyReportHtml(s) {
  const d = new Date(s.generatedAt);
  const fmtCommission = Object.keys(s.commission || {}).length
    ? Object.entries(s.commission).map(([c, v]) => (Number(v) || 0).toFixed(2) + ' ' + c).join(' + ')
    : '0';
  return '<div dir="rtl" style="font-family:Tahoma,Arial,sans-serif;max-width:560px;margin:auto">' +
    '<h2 style="color:#111">📊 تقرير Apex الأسبوعي</h2>' +
    '<p style="color:#666">حتى ' + d.toLocaleString('ar') + '</p>' +
    '<table style="width:100%;border-collapse:collapse" cellpadding="8">' +
    '<tr style="background:#f4f4f6"><td>إجمالي المستخدمين</td><td><b>' + s.users + '</b></td></tr>' +
    '<tr><td>مستخدمون جدد هذا الأسبوع</td><td><b>' + s.newUsers + '</b></td></tr>' +
    '<tr style="background:#f4f4f6"><td>بانتظار المراجعة</td><td>' + s.pending + '</td></tr>' +
    '<tr><td>موثّقون</td><td>' + s.approved + '</td></tr>' +
    '<tr style="background:#f4f4f6"><td>مرفوضون</td><td>' + s.rejected + '</td></tr>' +
    '<tr><td>محظورون</td><td>' + s.banned + '</td></tr>' +
    '<tr style="background:#f4f4f6"><td>عمولة المنصّة التراكمية</td><td><b>' + fmtCommission + '</b></td></tr>' +
    '<tr><td>عمليات مسجّلة هذا الأسبوع</td><td>' + s.opsWeek + '</td></tr>' +
    '<tr style="background:#f4f4f6"><td>أحداث أمنية هذا الأسبوع</td><td>' + s.securityWeek + '</td></tr>' +
    '<tr><td>عدد النسخ الاحتياطية المخزّنة</td><td>' + s.backups + '</td></tr>' +
    '</table>' +
    '<p style="color:#999;font-size:12px">تقرير تلقائي من خادم Apex.</p></div>';
}
async function sendWeeklyReport(reason) {
  const to = adminReportEmail();
  const s = await buildWeeklyStats();
  if (!to) { console.warn('[weekly] لا يوجد ADMIN_EMAIL — تخطّي الإرسال'); return { ok: false, error: 'no_admin_email', stats: s }; }
  let sent = false;
  try {
    sent = await sendMail({ to, subject: 'تقرير Apex الأسبوعي 📊', html: weeklyReportHtml(s),
      text: 'إجمالي المستخدمين: ' + s.users + ' | جدد: ' + s.newUsers });
  } catch (e) { console.warn('[weekly] send failed:', e.message); }
  const st = loadWeeklyState(); st.lastSentAt = Date.now(); st.lastReason = reason || 'auto'; saveWeeklyState(st);
  try { logSecurity(null, { kind: 'weekly_report', severity: 'info', detail: 'أُرسل التقرير الأسبوعي إلى ' + to + ' (' + (sent ? 'نجح' : 'فشل الإرسال') + ')', meta: { to, sent, reason: reason || 'auto' } }); } catch (e) {}
  return { ok: !!sent, stats: s, to };
}
// نبضة كل ساعة: يُطلق التقرير عند مرور أسبوع من آخر إرسال.
setInterval(function () {
  try {
    const st = loadWeeklyState();
    if (!st.lastSentAt || (Date.now() - Number(st.lastSentAt)) >= WEEK_MS) {
      sendWeeklyReport('scheduled').catch(function () {});
    }
  } catch (e) {}
}, 60 * 60 * 1000);
// إطلاق يدوي من لوحة الأدمن (مفيد أيضاً لاختبار وصول البريد).
app.post('/api/admin/weekly-report/send', requireAdmin, async (req, res) => {
  try { const r = await sendWeeklyReport('manual'); res.json(r); }
  catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});
// معاينة الأرقام الحالية دون إرسال بريد.
app.get('/api/admin/weekly-report/preview', requireAdmin, async (req, res) => {
  try { const s = await buildWeeklyStats(); res.json({ ok: true, stats: s, to: adminReportEmail() }); }
  catch (e) { res.status(500).json({ ok: false, error: e.message }); }
});

// ============================================================
//  COPY TRADING (نسخ التداول — مخزّن على السيرفر ويراه الجميع)
// ============================================================
app.get('/api/copy/traders', requireUser, async (req, res) => {
  try {
    const me = req.user.uid;
    const [traders] = await pool.query(
      'SELECT t.user_id, t.display_name, t.bio, t.strategy, t.risk, t.roi30, t.win_rate, t.created_at, ' +
      ' t.profit_share, t.kind, ' +
      ' (SELECT COUNT(*) FROM copy_relations r WHERE r.trader_id = t.user_id) AS followers, ' +
      ' (SELECT COALESCE(SUM(r.amount),0) FROM copy_relations r WHERE r.trader_id = t.user_id) AS aum, ' +
      ' (SELECT COUNT(*) FROM copy_relations r WHERE r.trader_id = t.user_id AND r.copier_id = ?) AS iCopy, ' +
      ' (SELECT COALESCE(AVG(rv.rating),0) FROM copy_reviews rv WHERE rv.trader_id = t.user_id) AS rating, ' +
      ' (SELECT COUNT(*) FROM copy_reviews rv WHERE rv.trader_id = t.user_id) AS reviews ' +
      "FROM copy_traders t WHERE t.status = 'active' ORDER BY t.roi30 DESC",
      [me]);
    const [[mine]] = await pool.query('SELECT user_id FROM copy_traders WHERE user_id = ?', [me]);
    res.json({ ok: true, traders, isTrader: !!mine });
  } catch (e) { console.error('[copy/traders]', e.message); res.status(500).json({ error: 'server_error' }); }
});

app.post('/api/copy/apply', requireUser, async (req, res) => {
  try {
    const b = req.body || {};
    const name = String(b.display_name || req.user.name || req.user.username || '').trim().slice(0, 120);
    if (!name) return res.status(400).json({ error: 'name_required' });
    const bio = String(b.bio || '').trim().slice(0, 400);
    const strategy = String(b.strategy || '').trim().slice(0, 120);
    const risk = ['low', 'mid', 'high'].includes(String(b.risk)) ? String(b.risk) : 'mid';
    const kind = (String(b.kind || 'futures') === 'spot') ? 'spot' : 'futures';
    const profitShare = Math.max(0, Math.min(50, (b.profit_share == null ? 10 : Number(b.profit_share)) || 0));
    const walletType = (String(b.wallet || 'public') === 'private') ? 'private' : 'public';
    // نِسَب الصفحة بتنحسب من صفقاتك المسجّلة (copy_perf) + رأس المال — ولا بتنكتب من الفورم
    let roi30 = 0, win = 0;
    try {
      const [[base0]] = await pool.query('SELECT COALESCE(vault_amt,0) AS v FROM copy_traders WHERE user_id = ?', [req.user.uid]);
      const baseCap = Math.max(Number(base0 && base0.v) || 0, Number(vault) || 0);
      const [[perf]] = await pool.query(
        'SELECT COUNT(*) AS n, COALESCE(SUM(CASE WHEN pnl > 0 THEN 1 ELSE 0 END),0) AS w, COALESCE(SUM(pnl),0) AS p ' +
        'FROM copy_perf WHERE trader_id = ? AND closed_at >= ?', [req.user.uid, Date.now() - 30 * 864e5]);
      const nPerf = Number(perf && perf.n) || 0;
      if (baseCap > 0) roi30 = Math.max(-100, Math.min(100000, +(Number(perf.p) / baseCap * 100).toFixed(2)));
      if (nPerf > 0) win = Math.max(0, Math.min(100, +(Number(perf.w) / nPerf * 100).toFixed(1)));
    } catch (e) { }
    const vault = Math.max(0, Number(b.amount) || 0);
    // الربط التلقائي: خصم المبلغ المطلوب فعلياً من محفظة النسخ إلى محفظة المتداول المعزولة
    let deducted = 0;
    if (vault > 0) {
      const [[exists]] = await pool.query('SELECT user_id, vault_amt FROM copy_traders WHERE user_id = ?', [req.user.uid]);
      const already = exists ? Number(exists.vault_amt) || 0 : 0;
      const need = Math.max(0, vault - already);
      if (need > 1e-9) {
        const w = copyWallet(req.user.uid);
        const freeAmt = Math.max(0, w.avail - w.locked);
        if (need > freeAmt + 1e-9) return res.status(400).json({ error: 'insufficient_copy_balance', avail: freeAmt });
        copyWalletSet(req.user.uid, w.avail - need, w.locked);
        deducted = need;
        try { store.addTransaction(req.user.id, { type: 'copy_vault', amount: -need, currency: 'USDT', note: 'تخصيص رأس مال لمحفظة متداول رئيسي معزولة' }); } catch (e) {}
      }
    }
    await pool.query(
      'INSERT INTO copy_traders (user_id, display_name, bio, strategy, risk, roi30, win_rate, status, created_at, profit_share, kind, wallet_type, vault_amt) ' +
      "VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?) " +
      'ON DUPLICATE KEY UPDATE display_name=VALUES(display_name), bio=VALUES(bio), strategy=VALUES(strategy), ' +
      "risk=VALUES(risk), roi30=VALUES(roi30), win_rate=VALUES(win_rate), status='active', profit_share=VALUES(profit_share), kind=VALUES(kind), wallet_type=VALUES(wallet_type), vault_amt=VALUES(vault_amt)",
      [req.user.uid, name, bio, strategy, risk, roi30, win, Date.now(), profitShare, kind, walletType, vault]);
    res.json({ ok: true, deducted: deducted, wallet: copyWallet(req.user.uid) });
  } catch (e) { console.error('[copy/apply]', e.message); res.status(500).json({ error: 'server_error' }); }
});

app.get('/api/copy/mine', requireUser, async (req, res) => {
  try {
    const [rows] = await pool.query(
      'SELECT r.trader_id, r.amount, r.multiplier, r.mode, r.stop_loss, r.copy_all, r.auto_invest, r.sell_on_stop, r.auto_stop, r.stopped, r.stopped_at, r.slippage, r.symbols, r.profit, r.followed, r.created_at, ' +
      ' t.display_name, t.risk, t.roi30, t.win_rate, t.profit_share, t.kind ' +
      'FROM copy_relations r JOIN copy_traders t ON t.user_id = r.trader_id WHERE r.copier_id = ? ORDER BY r.created_at DESC',
      [req.user.uid]);
    const [closed] = await pool.query(
      'SELECT tc.trader_id, tc.amount, tc.multiplier, tc.profit, tc.created_at, t.display_name ' +
      'FROM copy_trade_copies tc JOIN copy_traders t ON t.user_id = tc.trader_id ' +
      'WHERE tc.copier_id = ? ORDER BY tc.created_at DESC LIMIT 100', [req.user.uid]);
    res.json({ ok: true, copies: rows, closed: closed, wallet: copyWallet(req.user.uid) });
  } catch (e) { console.error('[copy/mine]', e.message); res.status(500).json({ error: 'server_error' }); }
});

// ---- محفظة النسخ: قراءة الرصيد المتاح ----
app.get('/api/copy/wallet', requireUser, async (req, res) => {
  try {
    const w = copyWallet(req.user.uid);
    const [[s]] = await pool.query('SELECT COALESCE(SUM(amount),0) AS inuse FROM copy_relations WHERE copier_id = ?', [req.user.uid]);
    res.json({ ok: true, avail: w.avail, locked: w.locked, inUse: Number(s.inuse) || 0 });
  } catch (e) { console.error('[copy/wallet]', e.message); res.status(500).json({ error: 'server_error' }); }
});

// ---- تحويل داخلي: من المحفظة الفورية ← محفظة النسخ (atomic، بلا خلق مال) ----
app.post('/api/copy/fund', strictLimiter, requireUser, (req, res) => {
  const body = req.body || {};
  const cur = String(body.currency || 'USDT').toUpperCase();
  const amt = Number(body.amount);
  const dir = String(body.dir || 'in').toLowerCase();
  if (!/^[A-Z0-9]{2,12}$/.test(cur)) return res.status(400).json({ error: 'bad_currency' });
  if (!(amt > 0) || !isFinite(amt)) return res.status(400).json({ error: 'bad_amount' });
  if (cur !== 'USDT') return res.status(400).json({ error: 'only_usdt' });
  const w = copyWallet(req.user.uid);
  if (dir === 'out') {
    // نسخ ← فوري: لا يخرج إلا المبلغ غير القائم في علاقات نشطة
    const freeAmt = Math.max(0, w.avail - w.locked);
    if (amt > freeAmt + 1e-9) return res.status(400).json({ error: 'insufficient_balance' });
    const u = store.applyDeltas(req.user.id, { [cur]: amt });
    if (!u) return res.status(500).json({ error: 'transfer_failed' });
    copyWalletSet(req.user.uid, w.avail - amt, w.locked);
    try { store.addTransaction(req.user.id, { type: 'transfer_internal', direction: 'copy_to_spot', from: 'copy', to: 'spot', amount: amt, currency: cur, note: 'تحويل من محفظة النسخ إلى المحفظة الفورية' }); } catch (e) {}
    try { store.addNotification(req.user.id, { title: 'تحويل من محفظة النسخ', kind: 'money', body: 'تم تحويل ' + amt + ' ' + cur + ' من محفظة النسخ إلى المحفظة الفورية.' }); } catch (e) {}
    return res.json({ ok: true, wallet: copyWallet(req.user.uid), balances: u.balances || {} });
  }
  // فوري ← نسخ
  const u = store.applyDeltas(req.user.id, { [cur]: -amt });
  if (!u) {
    logSecurity(req, { kind: 'below_zero_copy', severity: 'critical', detail: 'محاولة تحويل إلى محفظة النسخ تتجاوز الرصيد الفوري (خلق مال — رُفض)', meta: { currency: cur, amount: amt } });
    return res.status(400).json({ error: 'insufficient_balance' });
  }
  copyWalletSet(req.user.uid, w.avail + amt, w.locked);
  try { store.addTransaction(req.user.id, { type: 'transfer_internal', direction: 'spot_to_copy', from: 'spot', to: 'copy', amount: amt, currency: cur, note: 'تحويل من المحفظة الفورية إلى محفظة النسخ' }); } catch (e) {}
  try { store.addNotification(req.user.id, { title: 'تحويل إلى محفظة النسخ', kind: 'money', body: 'تم تحويل ' + amt + ' ' + cur + ' إلى محفظة النسخ.' }); } catch (e) {}
  res.json({ ok: true, wallet: copyWallet(req.user.uid), balances: u.balances || {} });
});

app.post('/api/copy/start', strictLimiter, requireUser, async (req, res) => {
  try {
    const b = req.body || {};
    const traderId = Number(b.trader_id);
    const amount = Math.max(0, Number(b.amount) || 0);
    const mult = [1, 2, 5, 10].includes(Number(b.multiplier)) ? Number(b.multiplier) : 1;
    if (!traderId) return res.status(400).json({ error: 'trader_required' });
    if (String(traderId) === String(req.user.uid)) return res.status(400).json({ error: 'cannot_copy_self' });
    if (amount <= 0) return res.status(400).json({ error: 'amount_required' });
    const [[t]] = await pool.query("SELECT user_id, display_name, profit_share, kind FROM copy_traders WHERE user_id = ? AND status = 'active'", [traderId]);
    if (!t) return res.status(404).json({ error: 'trader_not_found' });
    // التحقق الفعلي: رصيد محفظة النسخ المتاح ≥ المبلغ المطلوب
    const w = copyWallet(req.user.uid);
    const freeAmt = Math.max(0, w.avail - w.locked);
    if (amount > freeAmt + 1e-9) return res.status(400).json({ error: 'insufficient_copy_balance', avail: freeAmt, wallet: copyWallet(req.user.uid) });
    const mode = (String(b.mode || 'fixed') === 'ratio') ? 'ratio' : 'fixed';
    const stopLoss = Math.max(0, Math.min(95, Number(b.stop_loss) || 0));
    const slippage = String(b.slippage || 'default').slice(0, 20);
    const symbols = String(b.symbols || 'BTCUSDT,ETHUSDT').slice(0, 300);
    await pool.query(
      'INSERT INTO copy_relations (copier_id, trader_id, amount, multiplier, mode, stop_loss, copy_all, auto_invest, sell_on_stop, auto_stop, stopped, slippage, symbols, profit, followed, created_at) ' +
      "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 0, 1, ?) " +
      'ON DUPLICATE KEY UPDATE amount=VALUES(amount), multiplier=VALUES(multiplier), mode=VALUES(mode), ' +
      'stop_loss=VALUES(stop_loss), copy_all=VALUES(copy_all), auto_invest=VALUES(auto_invest), ' +
      'sell_on_stop=VALUES(sell_on_stop), auto_stop=VALUES(auto_stop), stopped=0, stopped_at=NULL, slippage=VALUES(slippage), symbols=VALUES(symbols), followed=1',
      [req.user.uid, traderId, amount, mult, mode, stopLoss,
       b.copy_all ? 1 : 0, b.auto_invest ? 1 : 0, (b.sell_on_stop === undefined ? 1 : (b.sell_on_stop ? 1 : 0)), (b.auto_stop === undefined ? 1 : (b.auto_stop ? 1 : 0)), slippage, symbols, Date.now()]);
    // تثبيت المبلغ المخصص (يبقى داخل رصيدك ويُحجز للنسخ)
    copyWalletSet(req.user.uid, w.avail, w.locked + amount);
    try { store.addNotification(req.user.id, { title: 'بدأت نسخ متداول', kind: 'copy', body: 'بدأت نسخ ' + t.display_name + ' بمبلغ ' + amount + ' USDT (نسبة مشاركة الأرباح ' + Number(t.profit_share || 0) + '%)؛ الربح يتحقق فقط عند إغلاق صفقات المتداول الرئيسي.' }); } catch (e) {}
    res.json({ ok: true, wallet: copyWallet(req.user.uid) });
  } catch (e) { console.error('[copy/start]', e.message); res.status(500).json({ error: 'server_error' }); }
});

// ---- صفقات المتداول الرئيسي: توزيع فعلي على المتابعين (بلا أي ربح تلقائي) ----
app.post('/api/copy/trade', strictLimiter, requireUser, async (req, res) => {
  try {
    const b = req.body || {};
    const [[ts]] = await pool.query('SELECT user_id, display_name FROM copy_traders WHERE user_id = ?', [req.user.uid]);
    if (!ts) return res.status(403).json({ error: 'not_a_trader' });
    const allowed = ['BTCUSDT','ETHUSDT','BNBUSDT','SOLUSDT','XRPUSDT','ADAUSDT','DOGEUSDT','TONUSDT'];
    const symbol = String(b.symbol || 'BTCUSDT').toUpperCase();
    if (allowed.indexOf(symbol) < 0) return res.status(400).json({ error: 'bad_symbol' });
    const side = (String(b.side || 'long').toLowerCase() === 'short') ? 'short' : 'long';
    const roi = Math.max(-100, Math.min(500, Number(b.roi_pct) || 0));
    const note = String(b.note || '').slice(0, 200);
    const [ins] = await pool.query(
      'INSERT INTO copy_trades (trader_id, symbol, side, roi_pct, note, allocated, profit, settled, created_at) VALUES (?, ?, ?, ?, ?, 0, 0, 0, ?)',
      [req.user.uid, symbol, side, roi, note, Date.now()]);
    const out = await copyFanout(ins.insertId, null, null);
    res.json({ ok: true, trade_id: ins.insertId, distributed: out ? out.count : 0, wallet: copyWallet(req.user.uid) });
  } catch (e) { console.error('[copy/trade]', e.message); res.status(500).json({ error: 'server_error' }); }
});

// ---- صفقاتي المسجلة (للمتداول الرئيسي) ----
app.get('/api/copy/trades', requireUser, async (req, res) => {
  try {
    const [rows] = await pool.query('SELECT * FROM copy_trades WHERE trader_id = ? ORDER BY created_at DESC LIMIT 100', [req.user.uid]);
    res.json({ ok: true, trades: rows });
  } catch (e) { console.error('[copy/trades]', e.message); res.status(500).json({ error: 'server_error' }); }
});

// أرقام الدخل حسب مجاميع الاحجام (تنزيل ثابت بلا أسعار لحظية)
const COPY_PX = { BTCUSDT: 67500, ETHUSDT: 3200, BNBUSDT: 580, SOLUSDT: 165, XRPUSDT: 0.62, ADAUSDT: 0.45, DOGEUSDT: 0.165, TONUSDT: 5.2 };
function copyEntry(symbol, seed) {
  const p = COPY_PX[symbol] || 100;
  const r = seedRand(hashStr('e' + symbol + seed));
  return +(p * (1 + (r() - 0.5) * 0.02)).toFixed(6);
}

// ---- تداول الأداء: سجل الصفقات المغلقة + إحصاءات المتداولين والمنصة ----
app.get('/api/copy/perf', requireUser, async (req, res) => {
  try {
    const me = Number(req.query.trader || req.user.uid);
    const [[tr]] = await pool.query('SELECT user_id, display_name, roi30, win_rate, profit_share, kind FROM copy_traders WHERE user_id = ?', [me]);
    const [closed] = await pool.query(
      'SELECT symbol, side, roi_pct, pnl, followers, dist, closed_at FROM copy_perf WHERE trader_id = ? ORDER BY closed_at DESC LIMIT 60', [me]);
    const [[agg]] = await pool.query(
      'SELECT COUNT(*) AS trades, COALESCE(SUM(pnl),0) AS pnl, ' +
      ' COALESCE(SUM(CASE WHEN pnl > 0 THEN 1 ELSE 0 END),0) AS wins, ' +
      ' COALESCE(SUM(CASE WHEN pnl < 0 THEN 1 ELSE 0 END),0) AS losses, COALESCE(AVG(roi_pct),0) AS avgRoi ' +
      'FROM copy_perf WHERE trader_id = ?', [me]);
    const [best] = await pool.query('SELECT symbol, pnl FROM copy_perf WHERE trader_id = ? ORDER BY pnl DESC LIMIT 1', [me]);
    res.json({ ok: true, trader: tr || null, closed: closed, agg: agg, best: best[0] || null });
  } catch (e) { console.error('[copy/perf]', e.message); res.status(500).json({ error: 'server_error' }); }
});

// ---- تنبيهات النسخ (أي فتح/إغلاق صفقة + كمية غير مقروءة) ----
app.get('/api/copy/alerts', requireUser, async (req, res) => {
  try {
    let items = [];
    try {
      const all = (store.getNotifications ? store.getNotifications(req.user.id) : (store.listNotifications ? store.listNotifications(req.user.id) : [])) || [];
      items = (all || []).filter(function (n) { return n && n.kind === 'copy'; }).slice(0, 40);
    } catch (e) { items = []; }
    // عدد غير المقروء (تُعلَم كمقروءة عند فتح قائمة الأداء)
    const seen = copyAlertsSeen[String(req.user.uid)] || 0;
    res.json({ ok: true, items: items, unread: Math.max(0, items.length - seen) });
  } catch (e) { console.error('[copy/alerts]', e.message); res.status(500).json({ error: 'server_error' }); }
});
app.post('/api/copy/alerts/read', requireUser, (req, res) => {
  copyAlertsSeen[String(req.user.uid)] = Number((req.body || {}).count) || 0;
  saveAlertsSeen();
  res.json({ ok: true });
});

// ============================================================
// غرفة تداول المتداول الرئيسي (منفصلة تماماً عن تداول المستخدم)
// عند فتح/إغلاق صفقة هنا تُنسخ فوراً إلى جميع المتابعين
// ============================================================
app.get('/api/copy/room', requireUser, async (req, res) => {
  try {
    const [[t]] = await pool.query('SELECT * FROM copy_traders WHERE user_id = ?', [req.user.uid]);
    const [rows] = await pool.query('SELECT * FROM copy_room WHERE user_id = ? ORDER BY opened_at DESC LIMIT 200', [req.user.uid]);
    const open = rows.filter(function (r) { return r.status === 'open'; });
    const closed = rows.filter(function (r) { return r.status === 'closed'; });
    let followers = 0, aum = 0, share = 0;
    if (t) {
      const [[f]] = await pool.query('SELECT COUNT(*) AS n, COALESCE(SUM(amount),0) AS a FROM copy_relations WHERE trader_id = ? AND followed = 1', [req.user.uid]);
      followers = Number(f.n) || 0; aum = Number(f.a) || 0; share = Number(t.profit_share || 0);
    }
    res.json({ ok: true, isTrader: !!t, trader: t || null, open: open, closed: closed, followers: followers, aum: aum, profit_share: share, wallet: copyWallet(req.user.uid) });
  } catch (e) { console.error('[copy/room]', e.message); res.status(500).json({ error: 'server_error' }); }
});

// فتح صفقة: تُسجل في copy_trades (تُوزع على كل المتابعين فوراً) + صف في copy_room
app.post('/api/copy/room/open', strictLimiter, requireUser, async (req, res) => {
  try {
    const b = req.body || {};
    const [[ts]] = await pool.query('SELECT user_id, display_name FROM copy_traders WHERE user_id = ?', [req.user.uid]);
    if (!ts) return res.status(403).json({ error: 'not_a_trader' });
    const symbol = String(b.symbol || 'BTCUSDT').toUpperCase();
    if (Object.keys(COPY_PX).indexOf(symbol) < 0) return res.status(400).json({ error: 'bad_symbol' });
    const side = (String(b.side || 'long').toLowerCase() === 'short') ? 'short' : 'long';
    const leverage = Math.max(1, Math.min(125, Number(b.leverage) || 1));
    const margin = Math.max(0, Number(b.margin) || 0);
    const now = Date.now();
    // الاتفاقية: كل صفقة تُنسخ تلقائياً إلى جميع المتابعين — نُنشئ نسخة copy_trades فوراً
    const [ins] = await pool.query(
      'INSERT INTO copy_trades (trader_id, symbol, side, roi_pct, note, allocated, profit, settled, created_at) VALUES (?, ?, ?, 0, ?, 0, 0, 0, ?)',
      [req.user.uid, symbol, side, 'فتح صفقة ' + symbol + (side === 'long' ? ' شراء' : ' بيع'), now]);
    await copyFanout(ins.insertId, null, null);
    const entry = copyEntry(symbol, req.user.uid);
    const [ins2] = await pool.query(
      'INSERT INTO copy_room (user_id, trade_id, symbol, side, leverage, margin, entry, roi_pct, pnl, status, opened_at, closed_at) ' +
      "VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, 'open', ?, 0)",
      [req.user.uid, ins.insertId, symbol, side, leverage, margin, entry, now]);
    const [[fcount]] = await pool.query('SELECT COUNT(*) AS n FROM copy_relations WHERE trader_id = ? AND followed = 1', [req.user.uid]);
    try { store.addNotification(req.user.id, { title: 'فتحت صفقة جديدة', kind: 'copy', body: 'فتحت صفقة ' + symbol + ' ' + (side === 'long' ? 'شراء' : 'بيع') + ' ×' + leverage + ' وتم توزيعها على ' + (Number(fcount.n) || 0) + ' متابع.' }); } catch (e) {}
    res.json({ ok: true, room_id: ins2.insertId, trade_id: ins.insertId });
  } catch (e) { console.error('[copy/room/open]', e.message); res.status(500).json({ error: 'server_error' }); }
});

// إغلاق صفقة: تسوية فوراً + توزيع الربح/الخسارة على المتابعين + سجل الأداء
// ---- إيقاف النسخ التلقائي عند بلوغ الخسارة حدّاً معيناً ----
// يُستدعى بعد كل تسوية/إغلاق؛ إذا تجاوزت الخسارة المتراكمة حدّ الإيقاف تُوقف العلاقة ويُفكّ المبلغ المتبقي.
async function autoStopCheck(copierId, traderId) {
  try {
    const [[rel]] = await pool.query(
      'SELECT id, amount, stop_loss, auto_stop, followed, stopped FROM copy_relations WHERE copier_id = ? AND trader_id = ?',
      [copierId, traderId]);
    if (!rel || !Number(rel.followed) || Number(rel.stopped) || !Number(rel.auto_stop)) return null;
    const sl = Number(rel.stop_loss) || 0;
    if (sl <= 0) return null;
    const amt = Number(rel.amount) || 0;
    const [[agg]] = await pool.query(
      'SELECT COALESCE(SUM(CASE WHEN tc.profit < 0 THEN tc.profit ELSE 0 END),0) AS loss ' +
      'FROM copy_trade_copies tc WHERE tc.copier_id = ? AND tc.trader_id = ?',
      [copierId, traderId]);
    const loss = Math.abs(Number(agg.loss) || 0);
    const limit = amt * (sl / 100);
    if (limit > 0 && loss >= limit - 1e-9) {
      const w = copyWallet(copierId);
      copyWalletSet(copierId, w.avail, Math.max(0, w.locked - amt));
      await pool.query('UPDATE copy_relations SET followed = 0, stopped = 1, stopped_at = ? WHERE id = ?', [Date.now(), rel.id]);
      try { store.addNotification(copierId, { title: 'توقف النسخ تلقائياً (حد الخسارة)', kind: 'copy', body: 'بلغت خسارتك ' + loss.toFixed(2) + ' USDT (حدّ الإيقاف ' + sl + '% = ' + limit.toFixed(2) + ' USDT) فأوقفنا نسخ هذا المتداول تلقائياً وفكّكنا المبلغ المتبقي.' }); } catch (e) {}
      return { stopped: true, loss: loss, limit: limit };
    }
    return { stopped: false, loss: loss, limit: limit };
  } catch (e) { console.error('[copy/auto-stop]', e.message); return null; }
}

app.post('/api/copy/room/close', strictLimiter, requireUser, async (req, res) => {
  try {
    const b = req.body || {};
    const id = Number(b.room_id);
    if (!(id > 0)) return res.status(400).json({ error: 'bad_room' });
    const [[rm]] = await pool.query('SELECT * FROM copy_room WHERE id = ? AND user_id = ?', [id, req.user.uid]);
    if (!rm) return res.status(404).json({ error: 'room_not_found' });
    if (String(rm.status) !== 'open') return res.status(400).json({ error: 'already_closed' });
    const roi = Math.max(-100, Math.min(500, Number(b.roi_pct) || 0));
    const now = Date.now();
    // احتساب PnL للمتداول الرئيسي على مبلغ الهامش × الرافعة × نسبة الحركة
    const pnl = (Number(rm.margin) || 0) * (Number(rm.leverage) || 1) * (roi / 100);
    // 1) حدّث صفقة النسخ ي RO تجعل التفريع يقفل بنفس النسبة
    await pool.query('UPDATE copy_trades SET roi_pct = ? WHERE id = ?', [roi, rm.trade_id]);
    // 2) سوّ الصفقة على كل متابع (تحويل فعلي للربح/الخسارة)
    const [cps] = await pool.query('SELECT * FROM copy_trade_copies WHERE trade_id = ?', [rm.trade_id]);
    let dist = 0;
    for (const c of cps) {
      const amt = Number(c.amount) || 0, multN = Number(c.multiplier) || 1;
      let profit = amt * multN * (roi / 100);
      const [[rel]] = await pool.query('SELECT stop_loss FROM copy_relations WHERE copier_id = ? AND trader_id = ?', [c.copier_id, rm.user_id]);
      const sl = rel ? Number(rel.stop_loss) || 0 : 0;
      if (profit < 0 && sl > 0) profit = Math.max(profit, -amt * (sl / 100));
      const w = copyWallet(c.copier_id);
      copyWalletSet(c.copier_id, Math.max(0, w.avail + amt + profit), Math.max(0, w.locked - amt));
      dist += profit;
      await pool.query('UPDATE copy_trade_copies SET profit = ? WHERE id = ?', [profit, c.id]);
      await pool.query('UPDATE copy_relations SET profit = COALESCE(profit,0) + ? WHERE copier_id = ? AND trader_id = ?', [profit, c.copier_id, rm.user_id]);
      try {
        store.addNotification(c.copier_id, { title: profit >= 0 ? 'أغلقت صفقة منسوخة بربح' : 'أغلقت صفقة منسوخة بخسارة', kind: 'copy',
          body: rm.symbol + ' أغلقت على نسبة ' + roi.toFixed(2) + '% — ' + (profit >= 0 ? 'ربح ' : 'خسارة ') + Math.abs(profit).toFixed(2) + ' USDT على نسختك.' });
      } catch (e) {}
      if (profit < 0) { try { await autoStopCheck(c.copier_id, rm.user_id); } catch (e) {} }
    }
    await pool.query('UPDATE copy_trades SET settled = 1, profit = ? WHERE id = ?', [dist, rm.trade_id]);
    await pool.query("UPDATE copy_room SET status = 'closed', roi_pct = ?, pnl = ?, closed_at = ? WHERE id = ?", [roi, pnl, now, id]);
    // 3) سجل الأداء (للتبويب)
    await pool.query(
      'INSERT INTO copy_perf (trader_id, symbol, side, roi_pct, pnl, followers, dist, closed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [req.user.uid, rm.symbol, rm.side, roi, pnl, cps.length, dist, now]);
    try { store.addNotification(req.user.id, { title: 'أغلقت صفقة ' + rm.symbol, kind: 'copy', body: 'النتيجة ' + roi.toFixed(2) + '% · PnL ' + (pnl >= 0 ? '+' : '') + pnl.toFixed(2) + ' USDT · وُزّعت على ' + cps.length + ' متابع.' }); } catch (e) {}
    res.json({ ok: true, roi_pct: roi, pnl: pnl, distributed: cps.length, total_follower_profit: dist });
  } catch (e) { console.error('[copy/room/close]', e.message); res.status(500).json({ error: 'server_error' }); }
});

app.post('/api/copy/settle', strictLimiter, requireUser, async (req, res) => {
  try {
    const tradeId = Number((req.body || {}).trade_id);
    if (!(tradeId > 0)) return res.status(400).json({ error: 'bad_trade' });
    const [[tr]] = await pool.query('SELECT * FROM copy_trades WHERE id = ? AND trader_id = ?', [tradeId, req.user.uid]);
    if (!tr) return res.status(404).json({ error: 'trade_not_found' });
    if (Number(tr.settled)) return res.json({ ok: true, already: true });
    const [cps] = await pool.query('SELECT * FROM copy_trade_copies WHERE trade_id = ?', [tradeId]);
    let total = 0;
    for (const c of cps) {
      const amt = Number(c.amount) || 0, multN = Number(c.multiplier) || 1;
      let profit = amt * multN * (Number(tr.roi_pct) / 100);
      const [[rel]] = await pool.query('SELECT stop_loss, profit_share FROM copy_relations WHERE copier_id = ? AND trader_id = ?', [c.copier_id, tr.trader_id]);
      const stopLoss = rel ? Number(rel.stop_loss) || 0 : 0;
      if (profit < 0 && stopLoss > 0) profit = Math.max(profit, -amt * (stopLoss / 100));
      const w = copyWallet(c.copier_id);
      copyWalletSet(c.copier_id, Math.max(0, w.avail + amt + profit), Math.max(0, w.locked - amt));
      total += profit;
      await pool.query('UPDATE copy_trade_copies SET profit = ? WHERE id = ?', [profit, c.id]);
      await pool.query('UPDATE copy_relations SET profit = COALESCE(profit,0) + ? WHERE copier_id = ? AND trader_id = ?', [profit, c.copier_id, tr.trader_id]);
      if (profit > 0) {
        try { store.addTransaction(c.copier_id, { type: 'copy_profit', amount: profit, currency: 'USDT', note: 'ربح صفقة منسوخة ' + tr.symbol }); } catch (e) {}
        try { store.addNotification(c.copier_id, { title: 'ربح صفقة منسوخة', kind: 'copy', body: 'صفقة ' + tr.symbol + ' أغلقت بربح ' + profit.toFixed(2) + ' USDT على نسختك.' }); } catch (e) {}
      } else if (profit < 0) {
        try { store.addTransaction(c.copier_id, { type: 'copy_loss', amount: profit, currency: 'USDT', note: 'خسارة صفقة منسوخة ' + tr.symbol }); } catch (e) {}
        try { store.addNotification(c.copier_id, { title: 'خسارة صفقة منسوخة', kind: 'copy', body: 'صفقة ' + tr.symbol + ' أغلقت بخسارة ' + Math.abs(profit).toFixed(2) + ' USDT على نسختك.' }); } catch (e) {}
        try { await autoStopCheck(c.copier_id, tr.trader_id); } catch (e) {}
      }
    }
    await pool.query('UPDATE copy_trades SET settled = 1, profit = ? WHERE id = ?', [total, tradeId]);
    res.json({ ok: true, settled: cps.length, total_profit: total });
  } catch (e) { console.error('[copy/settle]', e.message); res.status(500).json({ error: 'server_error' }); }
});

app.post('/api/copy/stop', strictLimiter, requireUser, async (req, res) => {
  try {
    const b = req.body || {};
    const traderId = Number(b.trader_id);
    if (!traderId) return res.status(400).json({ error: 'trader_required' });
    const [[rel]] = await pool.query('SELECT id, amount, followed FROM copy_relations WHERE copier_id = ? AND trader_id = ?', [req.user.uid, traderId]);
    if (!rel) return res.status(404).json({ error: 'relation_not_found' });
    // رفض الإيقاف إن كان هناك مبلغ مقيّد في صفقات مفتوحة (يجب تسويتها أولاً)
    const [[op]] = await pool.query(
      'SELECT COUNT(*) AS n FROM copy_trade_copies tc JOIN copy_trades t ON t.id = tc.trade_id WHERE tc.copier_id = ? AND tc.trader_id = ? AND t.settled = 0',
      [req.user.uid, traderId]);
    const isForce = !!b.force;
    if (Number(op.n) > 0 && !isForce) return res.status(409).json({ error: 'has_open_positions', open: Number(op.n) });
    if (Number(op.n) > 0 && isForce && !b.respond) return res.status(409).json({ error: 'confirm_respond_required', open: Number(op.n) });
    const amt = Number(rel.amount) || 0;
    const w = copyWallet(req.user.uid);
    // فكّ العلاقة: إرجاع المبلغ المخصص إلى المتاح (دون خلق مال) — الاستثمار التلقائي يعيد للحفظ إن كانت الصفقات مسوّاة
    copyWalletSet(req.user.uid, w.avail, Math.max(0, w.locked - amt));
    await pool.query('UPDATE copy_relations SET followed = 0 WHERE id = ?', [rel.id]);
    try { store.addNotification(req.user.id, { title: 'أوقفت النسخ', kind: 'copy', body: 'تم إيقاف نسخ المتداول وفكّ المبلغ المخصص من محفظة النسخ.' }); } catch (e) {}
    res.json({ ok: true, wallet: copyWallet(req.user.uid) });
  } catch (e) { console.error('[copy/stop]', e.message); res.status(500).json({ error: 'server_error' }); }
});

// ---- لوحة الأداء: إحصائيات المنصة + أكثر المتداولين نسخاً (مشترك للجميع) ----
app.get('/api/copy/stats', requireUser, async (req, res) => {
  try {
    const [[agg]] = await pool.query(
      "SELECT (SELECT COUNT(*) FROM copy_traders WHERE status='active') AS traders, " +
      ' (SELECT COUNT(*) FROM copy_relations) AS copies, ' +
      ' (SELECT COUNT(DISTINCT copier_id) FROM copy_relations) AS copiers, ' +
      ' (SELECT COALESCE(SUM(amount),0) FROM copy_relations) AS aum');
    const [top] = await pool.query(
      'SELECT t.user_id, t.display_name, t.strategy, t.risk, t.roi30, t.win_rate, ' +
      ' (SELECT COUNT(*) FROM copy_relations r WHERE r.trader_id = t.user_id) AS followers, ' +
      ' (SELECT COALESCE(SUM(r.amount),0) FROM copy_relations r WHERE r.trader_id = t.user_id) AS aum, ' +
      ' (SELECT COALESCE(AVG(rv.rating),0) FROM copy_reviews rv WHERE rv.trader_id = t.user_id) AS rating, ' +
      ' (SELECT COUNT(*) FROM copy_reviews rv WHERE rv.trader_id = t.user_id) AS reviews ' +
      "FROM copy_traders t WHERE t.status = 'active' " +
      'ORDER BY followers DESC, aum DESC LIMIT 20');
    res.json({ ok: true, stats: agg || {}, top });
  } catch (e) { console.error('[copy/stats]', e.message); res.status(500).json({ error: 'server_error' }); }
});

// ---- تقييمات ومراجعات متداول معيّن (قراءة) ----
app.get('/api/copy/traders/:id/reviews', requireUser, async (req, res) => {
  try {
    const tid = Number(req.params.id);
    if (!tid) return res.status(400).json({ error: 'bad_id' });
    const [rows] = await pool.query('SELECT id, user_id, author, rating, comment, created_at FROM copy_reviews WHERE trader_id = ? ORDER BY created_at DESC LIMIT 200', [tid]);
    const [[a]] = await pool.query('SELECT COALESCE(AVG(rating),0) AS avg, COUNT(*) AS n FROM copy_reviews WHERE trader_id = ?', [tid]);
    const [[mine]] = await pool.query('SELECT id, rating, comment FROM copy_reviews WHERE trader_id = ? AND user_id = ?', [tid, req.user.uid]);
    res.json({ ok: true, reviews: rows, avg: Number(a.avg) || 0, count: a.n || 0, mine: mine || null });
  } catch (e) { console.error('[copy/reviews]', e.message); res.status(500).json({ error: 'server_error' }); }
});

// ---- إضافة/تعديل تقييم (نجوم 1-5 + مراجعة نصية) — صف واحد لكل مُقيِّم ----
app.post('/api/copy/traders/:id/reviews', requireUser, async (req, res) => {
  try {
    const tid = Number(req.params.id);
    if (!tid) return res.status(400).json({ error: 'bad_id' });
    if (tid === req.user.uid) return res.status(400).json({ error: 'cannot_review_self' });
    const b = req.body || {};
    const rating = Math.max(1, Math.min(5, Math.round(Number(b.rating) || 0)));
    if (!rating) return res.status(400).json({ error: 'rating_required' });
    const comment = String(b.comment || '').trim().slice(0, 600) || null;
    const [[t]] = await pool.query("SELECT user_id FROM copy_traders WHERE user_id = ? AND status='active'", [tid]);
    if (!t) return res.status(404).json({ error: 'trader_not_found' });
    const author = req.user.name || req.user.username || req.user.email;
    await pool.query(
      'INSERT INTO copy_reviews (trader_id, user_id, author, rating, comment, created_at) VALUES (?, ?, ?, ?, ?, ?) ' +
      'ON DUPLICATE KEY UPDATE rating=VALUES(rating), comment=VALUES(comment), author=VALUES(author), created_at=VALUES(created_at)',
      [tid, req.user.uid, author, rating, comment, Date.now()]);
    // تنبيه للمتداول بوصول تقييم جديد
    try { store.addNotification(String(tid), { title: '\u2b50 تقييم جديد لملفك', kind: 'social', body: author + ' قيّمك بـ ' + rating + '/5' + (comment ? ('\u060c: ' + comment) : '') }); } catch (e) {}
    res.json({ ok: true });
  } catch (e) { console.error('[copy/review]', e.message); res.status(500).json({ error: 'server_error' }); }
});

// ---- تداول محفظة النسخ: حفظ/تحميل + مبلغ مخصص ----
// ===== مساعدات غرفة تداول المتداول الرئيسي =====
function hashStr(s) { let h = 2166136261; s = String(s); for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
function seedRand(seed) {
  let h = (Number(seed) || hashStr(seed)) >>> 0;
  return function () { h += 0x6D2B79F5; let t = Math.imul(h ^ (h >>> 15), 1 | h); t ^= t + Math.imul(t ^ (t >>> 7), 61 | t); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const ALERTS_FILE = join(__dirname, 'data', 'apex-copyalerts.json');
function loadAlertsSeen() { try { if (existsSync(ALERTS_FILE)) { const d = JSON.parse(readFileSync(ALERTS_FILE, 'utf8')); return (d && typeof d === 'object') ? d : {}; } } catch (e) {} return {}; }
const copyAlertsSeen = loadAlertsSeen();
function saveAlertsSeen() { try { mkdirSync(dirname(ALERTS_FILE), { recursive: true }); writeFileSync(ALERTS_FILE, JSON.stringify(copyAlertsSeen)); } catch (e) {} }
function followersCount() { return 0; } // يُستبدل داخل الطلب بعدّاد حقيقي

// ---- أدوات النسخ: تنزيل صفقة واحدة على كل متابع نشط (بلا أي ربح تلقائي) ----
// profit = صفر. الربح لا يُحتسب إلا في /api/copy/settle حسب نتيجة صفقة حقيقية.
async function copyFanout(tradeId, copierFilter, amountOverride) {
  const [[tr]] = await pool.query('SELECT * FROM copy_trades WHERE id = ?', [tradeId]);
  if (!tr) return null;
  const [rels] = await pool.query(
    'SELECT copier_id, amount, multiplier, followed FROM copy_relations WHERE trader_id = ?', [tr.trader_id]);
  const filtered = rels.filter(function (r) {
    if (!Number(r.followed)) return false;
    if (copierFilter && String(r.copier_id) !== String(copierFilter)) return false;
    return true;
  });
  let allocated = 0, lockedAdd = 0;
  for (const r of filtered) {
    const amt = Number(amountOverride != null ? amountOverride : r.amount) || 0;
    if (amt <= 0) continue;
    const w = copyWallet(r.copier_id);
    const each = Math.min(amt, Math.max(0, w.avail - w.locked));
    if (each <= 0) continue;
    allocated += each; lockedAdd += each;
    await pool.query(
      'INSERT INTO copy_trade_copies (trade_id, copier_id, trader_id, amount, multiplier, profit, created_at) ' +
      'VALUES (?, ?, ?, ?, ?, 0, ?) ON DUPLICATE KEY UPDATE amount=VALUES(amount), multiplier=VALUES(multiplier)',
      [tr.id, r.copier_id, tr.trader_id, each, Number(r.multiplier) || 1, Date.now()]);
  }
  if (lockedAdd > 0) {
    // تثبيت المبلغ المودع بالصفقة (لا يظهر في رصيد التسوية حتى تُسوَّى الصفقة)
    const [rows2] = await pool.query('SELECT DISTINCT copier_id FROM copy_trade_copies WHERE trade_id = ?', [tr.id]);
    for (const row of rows2) {
      const w = copyWallet(row.copier_id);
      const [[s]] = await pool.query('SELECT COALESCE(SUM(amount),0) AS s FROM copy_trade_copies WHERE trade_id = ? AND copier_id = ?', [tr.id, row.copier_id]);
      copyWalletSet(row.copier_id, w.avail, w.locked + (Number(s.s) || 0));
    }
  }
  await pool.query('UPDATE copy_trades SET allocated = ? WHERE id = ?', [allocated, tr.id]);
  return { trade: tr, count: filtered.length, allocated: allocated };
}

// ============================================================
//  SQUARE (الأخبار والمنشورات — مخزّنة على السيرفر ليراها الجميع)
// ============================================================
// استخراج الوسوم (#hashtag) من نص المنشور — يدعم العربية واللاتينية
function extractHashtags(text) {
  const out = [];
  const seen = {};
  const re = /#([0-9A-Za-z_\u0600-\u06FF]{1,50})/g;
  let m;
  while ((m = re.exec(String(text || ''))) !== null) {
    const t = m[1].toLowerCase();
    if (!seen[t]) { seen[t] = 1; out.push(t); }
    if (out.length >= 10) break;
  }
  return out;
}
// تنبيه لحظي لصاحب المنشور عند التفاعل معه (إعجاب / تعليق / إعادة نشر)
async function notifyPostOwner(pid, actorUid, actorName, action, snippet) {
  try {
    const [[p]] = await pool.query('SELECT user_id, content FROM square_posts WHERE id = ?', [pid]);
    if (!p) return;
    if (Number(p.user_id) === Number(actorUid)) return; // لا تُنبّه نفسك
    const titles = {
      like:    '\u2764\ufe0f ' + actorName + ' أعجبه منشورك',
      comment: '\ud83d\udcac ' + actorName + ' علّق على منشورك',
      repost:  '\ud83d\udd01 ' + actorName + ' أعاد نشر منشورك',
    };
    const body = snippet || (String(p.content || '').slice(0, 70));
    store.addNotification(String(p.user_id), {
      title: titles[action] || (actorName + ' تفاعل مع منشورك'),
      kind: 'social',
      body,
    });
  } catch (e) { console.warn('[square/notify-interact]', e.message); }
}
// ===== حارس جداول الساحة =====
// إذا فشل الإنشاء وقت الإقلاع (أو كانت القاعدة قديمة/ناقصة) ننشئها هنا عند أول
// طلب فتشتغل التغذية بدل ما ترجع خطأ. يعمل مرة واحدة فقط لكل تشغيل.
let SQ_SCHEMA_OK = 0;
async function ensureSquareSchema() {
  if (SQ_SCHEMA_OK) return true;
  const t = [
    'CREATE TABLE IF NOT EXISTS square_posts (id INT AUTO_INCREMENT PRIMARY KEY, user_id INT NOT NULL, author VARCHAR(120) NOT NULL, content TEXT NOT NULL, image LONGTEXT NULL, tag VARCHAR(20) NULL, created_at BIGINT NOT NULL DEFAULT 0, INDEX idx_created (created_at))',
    'CREATE TABLE IF NOT EXISTS square_likes (post_id INT NOT NULL, user_id INT NOT NULL, PRIMARY KEY (post_id, user_id))',
    'CREATE TABLE IF NOT EXISTS square_comments (id INT AUTO_INCREMENT PRIMARY KEY, post_id INT NOT NULL, user_id INT NOT NULL, author VARCHAR(120) NOT NULL, content TEXT NOT NULL, created_at BIGINT NOT NULL DEFAULT 0, INDEX idx_post (post_id))',
    'CREATE TABLE IF NOT EXISTS square_follows (follower_id INT NOT NULL, target_id INT NOT NULL, created_at BIGINT NOT NULL DEFAULT 0, PRIMARY KEY (follower_id, target_id), INDEX idx_sf_target (target_id))',
    'CREATE TABLE IF NOT EXISTS square_reposts (post_id INT NOT NULL, user_id INT NOT NULL, created_at BIGINT NOT NULL DEFAULT 0, PRIMARY KEY (post_id, user_id), INDEX idx_rp_post (post_id))',
    'CREATE TABLE IF NOT EXISTS square_views (post_id INT NOT NULL, user_id INT NOT NULL, PRIMARY KEY (post_id, user_id), INDEX idx_vw_post (post_id))',
    'CREATE TABLE IF NOT EXISTS square_tags (post_id INT NOT NULL, tag VARCHAR(80) NOT NULL, created_at BIGINT NOT NULL DEFAULT 0, PRIMARY KEY (post_id, tag), INDEX idx_tag (tag))',
    'CREATE TABLE IF NOT EXISTS square_votes (post_id INT NOT NULL, user_id INT NOT NULL, vote VARCHAR(4) NOT NULL, created_at BIGINT NOT NULL DEFAULT 0, PRIMARY KEY (post_id, user_id), INDEX idx_vote_post (post_id))',
    'CREATE TABLE IF NOT EXISTS square_saves (post_id INT NOT NULL, user_id INT NOT NULL, created_at BIGINT NOT NULL DEFAULT 0, PRIMARY KEY (post_id, user_id), INDEX idx_save_user (user_id))',
    'CREATE TABLE IF NOT EXISTS square_reports (id INT AUTO_INCREMENT PRIMARY KEY, post_id INT NOT NULL, user_id INT NOT NULL, reporter VARCHAR(120) NULL, reason VARCHAR(40) NOT NULL, note VARCHAR(400) NULL, created_at BIGINT NOT NULL DEFAULT 0, handled TINYINT NOT NULL DEFAULT 0, handled_at BIGINT NOT NULL DEFAULT 0, UNIQUE KEY uq_report (post_id, user_id), INDEX idx_rep_post (post_id))',
  ];
  try {
    for (const q of t) await pool.query(q);
    await ensureColumn('square_posts', 'deleted_at', '`deleted_at` BIGINT NULL');
    await ensureColumn('square_posts', 'kind', "`kind` VARCHAR(12) NOT NULL DEFAULT 'post'");
    await ensureColumn('square_posts', 'symbol', '`symbol` VARCHAR(20) NULL');
    await ensureColumn('square_posts', 'video', '`video` LONGTEXT NULL');
    await ensureColumn('square_reposts', 'author', '`author` VARCHAR(120) NULL');
    await ensureColumn('square_reposts', 'orig_author', '`orig_author` VARCHAR(120) NULL');
    SQ_SCHEMA_OK = 1;
    return true;
  } catch (e) {
    console.warn('[square/schema] ensure failed:', e.message);
    return false;
  }
}
// ---- عوامل ترتيب التغذية ----
// 'hot'  : الأكثر تفاعلاً (إعجابات + تعليقات×2 + إعادة نشر×3)
// 'new'  : الأحدث أولاً
// 'mine' : منشوراتي
// 'saved': المنشورات التي حفظتها
// 'report': الأكثر إبلاغاً (عادةً للأدمن — لكنه متاح لمن يريد مراجعة المحتوى)
// فحص صحة الساحة (عام، بلا بيانات حسّاسة) — للتشخيص السريع بعد النشر
app.get('/api/square/health', async (req, res) => {
  // الأمان: كانت الصفحة عامة وتكشف اسم قاعدة البيانات ورسائل أخطاء SQL وأسماء
  // الجداول والأعمدة لأي زائر. الآن: العامة تعرف فقط «شغّال/لا»، والتفاصيل للأدمن.
  let isAdmin = false;
  try { isAdmin = store.isAdminToken(bearer(req)); } catch (e) { isAdmin = false; }
  if (!isAdmin) {
    let ok = false;
    try { const [[p]] = await pool.query('SELECT 1 AS ok'); ok = !!(p && p.ok === 1); } catch (e) { ok = false; }
    return res.status(ok ? 200 : 503).json({ ok });
  }
  const out = { ok: true, build: 'sq-2026-11-21-c', db: null, tables: {}, posts: null, feed: null, env: {} };
  try {
    out.env.dbname = String(process.env.DB_NAME || '');
    out.env.host_set = !!process.env.DB_HOST;
    out.env.port_set = !!process.env.DB_PORT;
    const [[ping]] = await pool.query('SELECT 1 AS ok');
    out.db = { ok: !!(ping && ping.ok === 1) };
  } catch (e) {
    out.ok = false; out.db = { ok: false, code: e.code || '', error: String(e.message || '').slice(0, 200) };
    return res.json(out);
  }
  try {
    const [tabs] = await pool.query("SHOW TABLES LIKE 'square%'");
    out.tables = tabs.map((r) => Object.values(r)[0]);
  } catch (e) { out.tables = { error: String(e.message || '').slice(0, 150) }; }
  try {
    const [[c]] = await pool.query('SELECT COUNT(*) AS n FROM square_posts');
    const [cols] = await pool.query("SHOW COLUMNS FROM square_posts");
    out.posts = { count: Number(c && c.n) || 0, columns: cols.map((x) => x.Field) };
  } catch (e) { out.posts = { error: String(e.message || '').slice(0, 200) }; }
  try {
    const [r2] = await pool.query(
      'SELECT p.id, p.user_id, p.author, p.kind, p.created_at, u.verified, u.verified_kind ' +
      'FROM square_posts p LEFT JOIN users u ON u.id = p.user_id ' +
      'WHERE p.deleted_at IS NULL ORDER BY p.created_at DESC LIMIT 3');
    out.feed = { ok: true, sample: r2.length };
  } catch (e) { out.feed = { ok: false, code: e.code || '', error: String(e.message || '').slice(0, 250) }; }
  res.json(out);
});
app.get('/api/square/posts', softUser, async (req, res) => {
  try {
    const me = req.user ? Number(req.user.uid) : 0;
    const filter = String(req.query.filter || 'discover');
    const q = String(req.query.q || '').trim();
    let where = 'p.deleted_at IS NULL';
    // ترتيب البارامترات: (liked, reposted, following, saved, voted, reported) قبل شروط WHERE
    const params = [me, me, me, me, me, me];
    if (filter === 'mine') {
      if (!me) { where = '1=0'; }
      else {
        // «منشوراتي» = منشوراتي + ما أعدت نشره (تظهر باسمي كما لو نشرتها)
        where = 'p.deleted_at IS NULL AND (p.user_id = ? OR p.id IN (SELECT post_id FROM square_reposts WHERE user_id = ?))';
        params.push(me, me);
      }
    }
    // «المتابعات» = منشورات الحسابات التي أتابعها فقط (بدون منشوراتي)
    if (filter === 'following') {
      if (!me) { where = '1=0'; }
      else {
        where = 'p.deleted_at IS NULL AND p.user_id IN (SELECT target_id FROM square_follows WHERE follower_id = ?) AND p.user_id <> ?';
        params.push(me, me);
      }
    }
    // تصنيفات المحتوى: الأخبار / الإعلانات / التحليلات
    if (filter === 'news') where += " AND p.kind = 'news'";
    if (filter === 'ads') where += " AND p.kind = 'ads'";
    if (filter === 'analysis') where += " AND p.kind = 'analysis'";
    if (filter === 'official') where += ' AND p.user_id = 0';
    if (q) { where += ' AND (p.content LIKE ? OR p.author LIKE ?)'; params.push('%' + q + '%', '%' + q + '%'); }
    const symbol = String(req.query.symbol || '').trim().toUpperCase().slice(0, 20);
    if (symbol) { where += ' AND p.symbol = ?'; params.push(symbol); }
    const htag = String(req.query.tag || '').trim().toLowerCase().slice(0, 80);
    if (htag) { where += ' AND p.id IN (SELECT post_id FROM square_tags WHERE tag = ?)'; params.push(htag); }
    // «حفظ المنشور» — فلتر يعرض المحفوظات فقط
    if (filter === 'saved') {
      if (!me) { where = '1=0'; }
      else { where += ' AND p.id IN (SELECT post_id FROM square_saves WHERE user_id = ?)'; params.push(me); }
    }
    // «غير مهتم» — يُخفى المنشور عن هذا المستخدم في التغذية (يبقى ظاهراً في «منشوراتي»)
    if (filter !== 'mine' && filter !== 'saved') {
      where += ' AND p.id NOT IN (SELECT post_id FROM square_votes WHERE user_id = ? AND vote = \'out\')';
      params.push(me);
    }
    let order = 'p.created_at DESC';
    if (filter === 'discover') {
      // الاكتشاف = مزيج الرائج والرسمي ثم الأحدث (مثل تبويب Discover في بينانس)
      order = '((SELECT COUNT(*) FROM square_likes l WHERE l.post_id = p.id) + ' +
        '(SELECT COUNT(*) FROM square_comments c WHERE c.post_id = p.id) * 2 + ' +
        '(SELECT COUNT(*) FROM square_reposts r WHERE r.post_id = p.id) * 3 + ' +
        '(p.user_id = 0) * 2) DESC, p.created_at DESC';
    }
    if (filter === 'hot') {
      order = '((SELECT COUNT(*) FROM square_likes l WHERE l.post_id = p.id) + ' +
        '(SELECT COUNT(*) FROM square_comments c WHERE c.post_id = p.id) * 2 + ' +
        '(SELECT COUNT(*) FROM square_reposts r WHERE r.post_id = p.id) * 3) DESC, p.created_at DESC';
    }
    if (filter === 'report') {
      order = '(SELECT COUNT(*) FROM square_reports rp WHERE rp.post_id = p.id) DESC, p.created_at DESC';
    }
    const feedSelect =
      'SELECT p.id, p.user_id, p.author, p.content, (p.image IS NOT NULL AND p.image <> \'\') AS has_image, p.tag, p.symbol, p.kind, p.created_at, ' +
      ' u.verified, u.verified_kind, ' +
      ' (p.video IS NOT NULL AND p.video <> \'\') AS has_video, ' +
      ' (SELECT COUNT(*) FROM square_likes l WHERE l.post_id = p.id) AS likes, ' +
      ' (SELECT COUNT(*) FROM square_comments c WHERE c.post_id = p.id) AS comments, ' +
      ' (SELECT COUNT(*) FROM square_likes l WHERE l.post_id = p.id AND l.user_id = ?) AS liked, ' +
      ' (SELECT COUNT(*) FROM square_reposts r WHERE r.post_id = p.id AND r.user_id = ?) AS reposted, ' +
      ' (SELECT COUNT(*) FROM square_follows f WHERE f.follower_id = ? AND f.target_id = p.user_id) AS following, ' +
      ' (SELECT COUNT(*) FROM square_reposts r WHERE r.post_id = p.id) AS reposts, ' +
      ' (SELECT COUNT(*) FROM square_views v WHERE v.post_id = p.id) AS views, ' +
      // حالة خيارات القائمة (⋮) لهذا المستخدم على هذا المنشور
      ' (SELECT COUNT(*) FROM square_saves s WHERE s.post_id = p.id AND s.user_id = ?) AS saved, ' +
      ' (SELECT vote FROM square_votes vo WHERE vo.post_id = p.id AND vo.user_id = ? LIMIT 1) AS my_vote, ' +
      ' (SELECT COUNT(*) FROM square_reports rp WHERE rp.post_id = p.id) AS reports ' +
      'FROM square_posts p LEFT JOIN users u ON u.id = p.user_id WHERE ' + where;
    // حماية: قاعدة قديمة بلا عمود الإخفاء/التصنيف، أو ترتيب «الرائج» الثقيل على
    // قاعدة صغيرة — بدل ما تطلع الصفحة «تعذّر التحميل» نصلّح ونعيد المحاولة.
    let rows;
    try {
      [rows] = await pool.query(feedSelect + ' ORDER BY ' + order + ' LIMIT 200', params);
    } catch (e1) {
      console.warn('[square/feed]', e1.code || '', e1.message);
      try {
        await ensureSquareSchema();
        [rows] = await pool.query(feedSelect + ' ORDER BY p.created_at DESC LIMIT 200', params);
      } catch (e2) {
        console.error('[square/feed/fatal]', e2.code || '', e2.message);
        // نرجّع 200 مع رسالة تشخيصية بدل شاشة «تعذّر التحميل» العمياء،
        // فتظهر الرسالة على الصفحة ونعرف سبب المشكلة بالضبط.
        return res.json({
          ok: false, posts: [],
          warn: 'square_feed_failed',
          // التفاصيل التقنية تظهر فقط عند طلبها صراحةً (DEBUG_ERRORS=1) — وإلا لا نكشف
          // أسماء الجداول أو رسائل MySQL لأي زائر.
          detail: (String(process.env.DEBUG_ERRORS || '') === '1')
            ? String(e2.message || e1.message || '').slice(0, 300)
            : 'خلل مؤقت في قاعدة البيانات',
          hint: 'قاعدة البيانات أو جدول الساحة — راجع /api/square/health'
        });
      }
    }

    // ---- إعادات النشر: «أعاد النشر بواسطة فلان» ----
    // نجلبها دفعة واحدة (استعلام واحد لكل التغذية) بدل استعلام لكل منشور — باندويث أقل.
    const ids = rows.map((r) => Number(r.id)).filter(Boolean);
    const rpByPost = {};
    if (ids.length) {
      try {
        const [rps] = await pool.query(
          'SELECT r.post_id, r.user_id, u.verified AS r_verified, u.verified_kind AS r_vkind, ' +
          ' COALESCE(u.name, u.username, r.author, u.email, \'مستخدم\') AS reposter, ' +
          ' COALESCE(r.orig_author, p.author, \'مستخدم\') AS orig_author ' +
          'FROM square_reposts r LEFT JOIN users u ON u.id = r.user_id ' +
          'LEFT JOIN square_posts p ON p.id = r.post_id ' +
          'WHERE r.post_id IN (' + ids.map(() => '?').join(',') + ') ORDER BY r.created_at DESC LIMIT 500',
          ids);
        for (const r of rps) {
          const p = String(r.post_id);
          (rpByPost[p] = rpByPost[p] || []).push({ uid: r.user_id, name: r.reposter, orig: r.orig_author, verified: r.r_verified, vkind: r.r_vkind });
        }
      } catch (e) { console.warn('[square/reposters]', e.message); }
    }
    for (const r of rows) {
      r.reposters = rpByPost[String(r.id)] || [];
      // إعادة النشر تُعرض كمنشور عادي باسم مَن أعاد النشر (بلا أي شريط
      // «نشرها أصلاً»). أولوية الاسم: أنا إن كنتُ من أعاد النشر، ثم آخر مُعيد
      // نشر، ثم صاحب المنشور الأصلي. الاسم الأصلي يبقى في author للمرجعية.
      const rpList = r.reposters;
      const mineRp = rpList.find((x) => Number(x.uid) === me);
      const shown = mineRp || rpList[0] || null;
      if (shown) {
        r.display_author = shown.name || r.author || 'مستخدم';
        r.display_uid = shown.uid || null;
        r.display_verified = shown.verified || 0;
        r.display_vkind = shown.vkind || null;
        r.is_repost = 1;
      } else {
        r.display_author = r.author || 'مستخدم';
        r.display_uid = r.user_id || null;
        r.is_repost = 0;
      }
      r.reposted_by = null;
      r.orig_author = null;
      // الصور: كانت تُرسل base64 داخل التغذية (ميغابايتات في كل تحديث).
      // صارت رابطاً مستقلاً يخزّنه المتصفح سنة → تُنقل مرة واحدة فقط.
      r.image = r.has_image ? ('/api/square/posts/' + r.id + '/image') : null;
      delete r.has_image;
    }
    res.json({ ok: true, posts: rows });
  } catch (e) { console.error('[square/posts]', e.message); res.status(500).json({ error: 'server_error' }); }
});

app.post('/api/square/posts', requireUser, async (req, res) => {
  try {
    const b = req.body || {};
    const content = String(b.content || '').trim().slice(0, 2000);
    let image = String(b.image || '');
    if (image && !/^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(image)) image = '';
    if(image){try{image=await compressUploadImage(image,'news');}catch(_){return res.status(400).json({error:'bad_image',message:'تعذّر ضغط الصورة. أرسل صورة أصغر بصيغة JPEG أو PNG أو WebP.'});}}
    let video = String(b.video || '');
    if (video && !/^data:video\/(mp4|webm|quicktime);base64,[A-Za-z0-9+/=]+$/.test(video)) video = '';
    if (video && video.length > 2800000) video = '';
    const tag = String(b.tag || '').trim().slice(0, 20) || null;
    const symbol = String(b.symbol || '').trim().toUpperCase().slice(0, 20) || null;
    if (!content && !image && !video) return res.status(400).json({ error: 'empty' });
    // تصنيف المنشور: الأخبار/التحليلات متاحة للمستخدمين، أما «إعلان» فللإدارة فقط
    let kind = String(b.kind || '').trim().toLowerCase();
    if (kind !== 'news' && kind !== 'analysis' && kind !== 'ads') kind = 'post';
    if (kind === 'ads' && !(req.user && req.user.isAdmin)) kind = 'post';
    // استنتاج تلقائي من الوسوم العربية إن لم يحدّد المستخدم النوع
    if (kind === 'post') {
      if (/#(خبر|أخبار|news)\b/i.test(content)) kind = 'news';
      else if (/#(تحليل|analysis)\b/i.test(content)) kind = 'analysis';
    }
    const author = req.user.name || req.user.username || req.user.email;
    const [r] = await pool.query(
      'INSERT INTO square_posts (user_id, author, content, image, video, tag, symbol, kind, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [req.user.uid, author, content, image || null, video || null, tag, symbol, kind, Date.now()]);
    // ---- تخزين الوسوم (#hashtags) لتصنيف المنشور وفلترته ----
    try {
      const hts = extractHashtags(content);
      if (hts.length) {
        const now = Date.now();
        await pool.query(
          'INSERT IGNORE INTO square_tags (post_id, tag, created_at) VALUES ' + hts.map(() => '(?, ?, ?)').join(', '),
          hts.reduce((acc, t) => acc.concat([r.insertId, t, now]), []));
      }
    } catch (e) { console.warn('[square/tags]', e.message); }
    // ---- تنبيه لحظي للمتابعين (الناسخين) عند نشر صاحبهم خبراً جديداً (للمنشورات العامة فقط) ----
    if (!symbol) try {
      const [followers] = await pool.query('SELECT copier_id FROM copy_relations WHERE trader_id = ?', [req.user.uid]);
      const snippet = content ? (content.slice(0, 80) + (content.length > 80 ? '\u2026' : '')) : '\ud83d\udcf7 صورة';
      for (const f of followers) {
        try {
          store.addNotification(String(f.copier_id), {
            title: '\ud83d\udcf0 خبر جديد من ' + author,
            kind: 'social',
            body: snippet,
          });
        } catch (e) {}
      }
    } catch (e) { console.warn('[square/notify]', e.message); }
    res.json({ ok: true, id: r.insertId });
  } catch (e) { console.error('[square/create]', e.message); res.status(500).json({ error: 'server_error' }); }
});

// ===== فيديو المنشور — يُجلب عند الطلب فقط (حفاظاً على خفّة التغذية) =====
// ===== صورة المنشور كملف مستقل =====
// كانت الصورة (base64) تُرسل مع كل تحديث للتغذية → استهلاك هائل.
// الآن: رابط ثابت + كاش سنة كاملة في المتصفح، فلا تُنقل إلا مرة واحدة.
app.get('/api/square/posts/:id/image', async (req, res) => {
  const pid = Number(req.params.id);
  if (!pid) return res.status(400).end();
  try {
    const [[p]] = await pool.query('SELECT image FROM square_posts WHERE id = ? AND deleted_at IS NULL', [pid]);
    const raw = p && p.image ? String(p.image) : '';
    if (!raw) return res.status(404).end();
    const mm = /^data:([a-z0-9.+\/-]+);base64,([\s\S]+)$/i.exec(raw);
    if (!mm) { // رابط خارجي قديم
      res.setHeader('Cache-Control', 'public, max-age=3600');
      return res.status(404).end(); // Unverified external/active-content media is not served.
    }
    if (!/^image\/(jpeg|jpg|png|webp)$/i.test(mm[1])) return res.status(415).end();
    const buf = Buffer.from(mm[2], 'base64');
    const etag = '"sqimg-' + pid + '-' + buf.length + '"';
    res.setHeader('ETag', etag);
    res.setHeader('Cache-Control', 'public, max-age=300, must-revalidate');
    if (req.headers['if-none-match'] === etag) { res.status(304).end(); return; }
    res.setHeader('Content-Type', mm[1].toLowerCase());
    res.setHeader('Content-Length', buf.length);
    res.end(buf);
  } catch (e) { console.error('[square/image]', e.message); res.status(500).end(); }
});
app.get('/api/square/posts/:id/video', requireUser, async (req, res) => {
  try {
    const pid = Number(req.params.id);
    if (!pid) return res.status(400).json({ error: 'bad_id' });
    const [[p]] = await pool.query('SELECT video FROM square_posts WHERE id = ?', [pid]);
    if (!p || !p.video) return res.status(404).json({ error: 'no_video' });
    res.json({ ok: true, video: p.video });
  } catch (e) { console.error('[square/video]', e.message); res.status(500).json({ error: 'server_error' }); }
});

// ===== متابعة اجتماعية (square_follows) — مستقلّة عن نسخ التداول =====
// متابعة/إلغاء متابعة مستخدم (تبديل).
app.post('/api/square/follow/:uid', requireUser, async (req, res) => {
  try {
    const target = Number(req.params.uid);
    if (!target || target === Number(req.user.uid)) return res.status(400).json({ error: 'bad_target' });
    const [[ex]] = await pool.query(
      'SELECT 1 AS n FROM square_follows WHERE follower_id = ? AND target_id = ?', [req.user.uid, target]);
    let following;
    if (ex) {
      await pool.query('DELETE FROM square_follows WHERE follower_id = ? AND target_id = ?', [req.user.uid, target]);
      following = false;
    } else {
      await pool.query(
        'INSERT IGNORE INTO square_follows (follower_id, target_id, created_at) VALUES (?, ?, ?)',
        [req.user.uid, target, Date.now()]);
      following = true;
    }
    const [[c]] = await pool.query('SELECT COUNT(*) AS n FROM square_follows WHERE target_id = ?', [target]);
    res.json({ ok: true, following, followers: c ? c.n : 0 });
  } catch (e) { console.error('[square/follow]', e.message); res.status(500).json({ error: 'server_error' }); }
});

app.post('/api/square/posts/:id/like', requireUser, async (req, res) => {
  try {
    const pid = Number(req.params.id);
    if (!pid) return res.status(400).json({ error: 'bad_id' });
    const [[ex]] = await pool.query('SELECT 1 AS n FROM square_likes WHERE post_id = ? AND user_id = ?', [pid, req.user.uid]);
    if (ex) await pool.query('DELETE FROM square_likes WHERE post_id = ? AND user_id = ?', [pid, req.user.uid]);
    else await pool.query('INSERT IGNORE INTO square_likes (post_id, user_id) VALUES (?, ?)', [pid, req.user.uid]);
    const [[c]] = await pool.query('SELECT COUNT(*) AS n FROM square_likes WHERE post_id = ?', [pid]);
    if (!ex) { try { await notifyPostOwner(pid, req.user.uid, (req.user.name || req.user.username || req.user.email), 'like', ''); } catch (e) {} }
    res.json({ ok: true, liked: !ex, likes: c.n });
  } catch (e) { console.error('[square/like]', e.message); res.status(500).json({ error: 'server_error' }); }
});

// ---- إعادة نشر (ريبوست) — تبديل (toggle) مثل الإعجاب ----
app.post('/api/square/posts/:id/repost', requireUser, async (req, res) => {
  try {
    const pid = Number(req.params.id);
    if (!pid) return res.status(400).json({ error: 'bad_id' });
    const [[ex]] = await pool.query('SELECT 1 AS n FROM square_reposts WHERE post_id = ? AND user_id = ?', [pid, req.user.uid]);
    const myName = req.user.name || req.user.username || req.user.email;
    if (ex) await pool.query('DELETE FROM square_reposts WHERE post_id = ? AND user_id = ?', [pid, req.user.uid]);
    else {
      // نحفظ اسم مُعيد النشر واسم الناشر الأصلي وقت الإعادة (ليُعرض «أعاد النشر بواسطة …»)
      let origAuthor = null;
      try { const [[op]] = await pool.query('SELECT author FROM square_posts WHERE id = ?', [pid]); origAuthor = op ? op.author : null; } catch (e) {}
      await pool.query(
        'INSERT INTO square_reposts (post_id, user_id, created_at, author, orig_author) VALUES (?, ?, ?, ?, ?) ' +
        'ON DUPLICATE KEY UPDATE author = VALUES(author), orig_author = VALUES(orig_author)',
        [pid, req.user.uid, Date.now(), myName, origAuthor]);
    }
    const [[c]] = await pool.query('SELECT COUNT(*) AS n FROM square_reposts WHERE post_id = ?', [pid]);
    if (!ex) { try { await notifyPostOwner(pid, req.user.uid, (req.user.name || req.user.username || req.user.email), 'repost', ''); } catch (e) {} }
    res.json({ ok: true, reposted: !ex, reposts: c.n });
  } catch (e) { console.error('[square/repost]', e.message); res.status(500).json({ error: 'server_error' }); }
});

// ---- تسجيل مشاهدة (مرّة واحدة لكل مستخدم) — تغذّي عدّاد الإحصائيات ----
app.post('/api/square/posts/:id/view', requireUser, async (req, res) => {
  try {
    const pid = Number(req.params.id);
    if (!pid) return res.status(400).json({ error: 'bad_id' });
    await pool.query('INSERT IGNORE INTO square_views (post_id, user_id) VALUES (?, ?)', [pid, req.user.uid]);
    const [[c]] = await pool.query('SELECT COUNT(*) AS n FROM square_views WHERE post_id = ?', [pid]);
    res.json({ ok: true, views: c.n });
  } catch (e) { console.error('[square/view]', e.message); res.status(500).json({ error: 'server_error' }); }
});

// ---- إحصائيات منشور واحد (مشاهدات / إعجابات / تعليقات / إعادات نشر) ----
app.get('/api/square/posts/:id/stats', requireUser, async (req, res) => {
  try {
    const pid = Number(req.params.id);
    if (!pid) return res.status(400).json({ error: 'bad_id' });
    const [[lk]] = await pool.query('SELECT COUNT(*) AS n FROM square_likes WHERE post_id = ?', [pid]);
    const [[cm]] = await pool.query('SELECT COUNT(*) AS n FROM square_comments WHERE post_id = ?', [pid]);
    const [[rp]] = await pool.query('SELECT COUNT(*) AS n FROM square_reposts WHERE post_id = ?', [pid]);
    const [[vw]] = await pool.query('SELECT COUNT(*) AS n FROM square_views WHERE post_id = ?', [pid]);
    res.json({ ok: true, stats: { likes: lk.n, comments: cm.n, reposts: rp.n, views: vw.n } });
  } catch (e) { console.error('[square/stats]', e.message); res.status(500).json({ error: 'server_error' }); }
});

// ---- الوسوم الرائجة (Trending hashtags) ----
app.get('/api/square/hashtags/trending', requireUser, async (req, res) => {
  try {
    const lim = Math.min(30, Math.max(1, Number(req.query.limit) || 12));
    const [rows] = await pool.query(
      'SELECT t.tag, COUNT(*) AS n FROM square_tags t ' +
      'GROUP BY t.tag ORDER BY n DESC, MAX(t.created_at) DESC LIMIT ' + lim);
    res.json({ ok: true, tags: rows });
  } catch (e) { console.error('[square/trending]', e.message); res.status(500).json({ error: 'server_error' }); }
});

// ---- إحصائيات Square — لحساب المستخدم المسجّل فقط (منشوراته هو، لا كل الحسابات) ----
app.get('/api/square/stats/overview', requireUser, async (req, res) => {
  try {
    const uid = Number(req.user.uid) || 0;
    const [[t]]  = await pool.query('SELECT COUNT(*) AS n FROM square_posts WHERE deleted_at IS NULL AND user_id = ?', [uid]);
    const [[lk]] = await pool.query(
      'SELECT COUNT(*) AS n FROM square_likes l JOIN square_posts p ON p.id = l.post_id ' +
      'WHERE p.deleted_at IS NULL AND p.user_id = ?', [uid]);
    const [[cm]] = await pool.query(
      'SELECT COUNT(*) AS n FROM square_comments c JOIN square_posts p ON p.id = c.post_id ' +
      'WHERE p.deleted_at IS NULL AND p.user_id = ?', [uid]);
    const [[rp]] = await pool.query(
      'SELECT COUNT(*) AS n FROM square_reposts r JOIN square_posts p ON p.id = r.post_id ' +
      'WHERE p.deleted_at IS NULL AND p.user_id = ?', [uid]);
    const [[vw]] = await pool.query(
      'SELECT COUNT(*) AS n FROM square_views v JOIN square_posts p ON p.id = v.post_id ' +
      'WHERE p.deleted_at IS NULL AND p.user_id = ?', [uid]);
    const [top] = await pool.query(
      'SELECT p.id, p.author, p.content, p.created_at, ' +
      ' (SELECT COUNT(*) FROM square_likes l WHERE l.post_id = p.id) AS likes, ' +
      ' (SELECT COUNT(*) FROM square_comments c WHERE c.post_id = p.id) AS comments, ' +
      ' (SELECT COUNT(*) FROM square_reposts r WHERE r.post_id = p.id) AS reposts, ' +
      ' (SELECT COUNT(*) FROM square_views v WHERE v.post_id = p.id) AS views ' +
      'FROM square_posts p WHERE p.deleted_at IS NULL AND p.user_id = ? ORDER BY (' +
      ' (SELECT COUNT(*) FROM square_likes l WHERE l.post_id = p.id) + ' +
      ' (SELECT COUNT(*) FROM square_comments c WHERE c.post_id = p.id) * 2 + ' +
      ' (SELECT COUNT(*) FROM square_reposts r WHERE r.post_id = p.id) * 3' +
      ') DESC, p.created_at DESC LIMIT 6', [uid]);
    const [tags] = await pool.query(
      'SELECT t.tag, COUNT(*) AS n FROM square_tags t JOIN square_posts p ON p.id = t.post_id ' +
      'WHERE p.deleted_at IS NULL AND p.user_id = ? GROUP BY t.tag ORDER BY n DESC LIMIT 10', [uid]);
    const days = 14; const now = Date.now(); const dayMs = 86400000;
    const [recent] = await pool.query(
      'SELECT created_at FROM square_posts WHERE deleted_at IS NULL AND user_id = ? AND created_at >= ?',
      [uid, now - days * dayMs]);
    const daily = new Array(days).fill(0);
    for (const row of recent) {
      const idx = Math.floor((now - Number(row.created_at)) / dayMs);
      if (idx >= 0 && idx < days) daily[days - 1 - idx]++;
    }
    const posts = Number(t && t.n) || 0;
    const per = (v) => posts ? Math.round(((Number(v) || 0) / posts) * 10) / 10 : 0;
    const avg = { likes: per(lk && lk.n), comments: per(cm && cm.n), reposts: per(rp && rp.n), views: per(vw && vw.n) };
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      me: { id: uid, name: req.user.name || req.user.username || req.user.email || '' },
      totals: { posts, likes: Number(lk && lk.n) || 0, comments: Number(cm && cm.n) || 0, reposts: Number(rp && rp.n) || 0, views: Number(vw && vw.n) || 0 },
      avg, top, tags, daily
    });
  } catch (e) { console.error('[square/overview]', e.message); res.status(500).json({ error: 'server_error' }); }
});

// ============================================================
//  خيارات قائمة المنشور (⋮): مهتم / غير مهتم / حفظ / بلاغ
// ============================================================
// ملاحظة تصميم: كل خيار صف واحد لكل (منشور، مستخدم) عبر PRIMARY KEY —
// فمستخدم واحد لا يستطيع تكرار البلاغ أو تضخيم الأعداد. والتخزين مضغوط
// جداً (لا نصوص طويلة) حفاظاً على مساحة القاعدة في الخطة المجانية.
const VOTE_SET = new Set(['in', 'out']);
const REPORT_REASONS = new Set(['spam', 'abuse', 'scam', 'nudity', 'misinfo', 'other']);

// مهتم / غير مهتم — تبديل (اختيار نفس الخيار يلغيه، واختيار الآخر يبدّله)
app.post('/api/square/posts/:id/vote', requireUser, async (req, res) => {
  try {
    const pid = Number(req.params.id);
    const v = String((req.body || {}).vote || '').trim().toLowerCase();
    if (!pid) return res.status(400).json({ error: 'bad_id' });
    if (!VOTE_SET.has(v)) return res.status(400).json({ error: 'bad_vote' });
    const [[post]] = await pool.query('SELECT user_id FROM square_posts WHERE id = ?', [pid]);
    if (!post) return res.status(404).json({ error: 'not_found' });
    if (Number(post.user_id) === Number(req.user.uid)) return res.status(400).json({ error: 'own_post' });
    const [[ex]] = await pool.query('SELECT vote FROM square_votes WHERE post_id = ? AND user_id = ?', [pid, req.user.uid]);
    let vote = v;
    if (ex && ex.vote === v) {
      await pool.query('DELETE FROM square_votes WHERE post_id = ? AND user_id = ?', [pid, req.user.uid]);
      vote = null;
    } else {
      await pool.query(
        'INSERT INTO square_votes (post_id, user_id, vote, created_at) VALUES (?, ?, ?, ?) ' +
        'ON DUPLICATE KEY UPDATE vote = VALUES(vote), created_at = VALUES(created_at)',
        [pid, req.user.uid, v, Date.now()]);
    }
    const [[c]] = await pool.query('SELECT COUNT(*) AS n FROM square_votes WHERE post_id = ? AND vote = ?', [pid, v]);
    res.json({ ok: true, vote: vote, count: Number(c && c.n) || 0 });
  } catch (e) { console.error('[square/vote]', e.message); res.status(500).json({ error: 'server_error' }); }
});

// حفظ / إلغاء حفظ المنشور — تبديل
app.post('/api/square/posts/:id/save', requireUser, async (req, res) => {
  try {
    const pid = Number(req.params.id);
    if (!pid) return res.status(400).json({ error: 'bad_id' });
    const [[post]] = await pool.query('SELECT id FROM square_posts WHERE id = ?', [pid]);
    if (!post) return res.status(404).json({ error: 'not_found' });
    const [[ex]] = await pool.query('SELECT 1 AS n FROM square_saves WHERE post_id = ? AND user_id = ?', [pid, req.user.uid]);
    if (ex) await pool.query('DELETE FROM square_saves WHERE post_id = ? AND user_id = ?', [pid, req.user.uid]);
    else await pool.query('INSERT IGNORE INTO square_saves (post_id, user_id, created_at) VALUES (?, ?, ?)', [pid, req.user.uid, Date.now()]);
    res.json({ ok: true, saved: !ex });
  } catch (e) { console.error('[square/save]', e.message); res.status(500).json({ error: 'server_error' }); }
});

// قائمة المحفوظات (لصفحة «المحفوظات» إن أردت لاحقاً)
app.get('/api/square/saved', requireUser, async (req, res) => {
  try {
    const [rows] = await pool.query(
      'SELECT p.id, p.user_id, p.author, p.content, p.tag, p.created_at, s.created_at AS saved_at ' +
      'FROM square_saves s JOIN square_posts p ON p.id = s.post_id ' +
      'WHERE s.user_id = ? AND p.deleted_at IS NULL ORDER BY s.created_at DESC LIMIT 200', [req.user.uid]);
    res.json({ ok: true, posts: rows });
  } catch (e) { console.error('[square/saved]', e.message); res.status(500).json({ error: 'server_error' }); }
});

// البلاغ عن المنشور (سبب + ملاحظة اختيارية). بلاغ واحد لكل مستخدم لكل منشور.
app.post('/api/square/posts/:id/report', requireUser, async (req, res) => {
  try {
    const pid = Number(req.params.id);
    const b = req.body || {};
    const reason = String(b.reason || 'other').trim().toLowerCase();
    const note = String(b.note || '').trim().slice(0, 400);
    if (!pid) return res.status(400).json({ error: 'bad_id' });
    if (!REPORT_REASONS.has(reason)) return res.status(400).json({ error: 'bad_reason' });
    const [[post]] = await pool.query('SELECT user_id FROM square_posts WHERE id = ?', [pid]);
    if (!post) return res.status(404).json({ error: 'not_found' });
    if (Number(post.user_id) === Number(req.user.uid)) return res.status(400).json({ error: 'own_post' });
    await pool.query(
      'INSERT INTO square_reports (post_id, user_id, reporter, reason, note, created_at) VALUES (?, ?, ?, ?, ?, ?) ' +
      'ON DUPLICATE KEY UPDATE reason = VALUES(reason), note = VALUES(note)',
      [pid, req.user.uid, req.user.name || req.user.username || req.user.email, reason, note || null, Date.now()]);
    const [[c]] = await pool.query('SELECT COUNT(*) AS n FROM square_reports WHERE post_id = ?', [pid]);
    res.json({ ok: true, reported: true, reports: Number(c && c.n) || 0 });
  } catch (e) { console.error('[square/report]', e.message); res.status(500).json({ error: 'server_error' }); }
});

app.get('/api/square/posts/:id/comments', requireUser, async (req, res) => {
  try {
    const pid = Number(req.params.id);
    const [rows] = await pool.query('SELECT c.id, c.user_id, c.author, c.content, c.created_at, u.verified, u.verified_kind ' +
    'FROM square_comments c LEFT JOIN users u ON u.id = c.user_id WHERE c.post_id = ? ORDER BY c.created_at ASC LIMIT 500', [pid]);
    res.json({ ok: true, comments: rows });
  } catch (e) { console.error('[square/comments]', e.message); res.status(500).json({ error: 'server_error' }); }
});

app.post('/api/square/posts/:id/comments', requireUser, async (req, res) => {
  try {
    const pid = Number(req.params.id);
    const content = String((req.body || {}).content || '').trim().slice(0, 1000);
    if (!pid || !content) return res.status(400).json({ error: 'empty' });
    const author = req.user.name || req.user.username || req.user.email;
    const [r] = await pool.query('INSERT INTO square_comments (post_id, user_id, author, content, created_at) VALUES (?, ?, ?, ?, ?)', [pid, req.user.uid, author, content, Date.now()]);
    try { await notifyPostOwner(pid, req.user.uid, author, 'comment', content.slice(0, 70)); } catch (e) {}
    res.json({ ok: true, id: r.insertId });
  } catch (e) { console.error('[square/comment]', e.message); res.status(500).json({ error: 'server_error' }); }
});

// إخفاء منشور: صاحب المنشور يخفيه، والأدمن يخفيه من لوحة الإدارة (ويُبلَّغ صاحبه).
// سياسة المستخدم: لا حذف صلب ولا مسح للتفاعلات — أبداً.
// الحذف ناعم فقط: نضع deleted_at فيختفي المنشور من التغذية، وتبقى صفوفه
// وصفوف الإعجابات/التعليقات/إعادة النشر/المشاهدات/الوسوم كما هي،
// ويقدر الأدمن يستعيده بضغطة.
// السبب: المنشورات والتفاعلات (إعجابات/تعليقات/إعادة نشر) تبقى محفوظة في
// قاعدة البيانات للأبد، ويختفي المنشور من التغذية فقط. الأدمن يقدر يستعيده.
async function purgeSquarePost(pid) {
  await pool.query('UPDATE square_posts SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL', [Date.now(), pid]);
}
function isAdminRequest(req) {
  try { return !!(req.headers.authorization && store.isAdminToken(bearer(req))); } catch (e) { return false; }
}
// بوابة مزدوجة: توكن أدمن (من لوحة الإدارة) أو توكن مستخدم عادي (صاحب المنشور).
// لا نضع requireUser أولاً لأن توكن الأدمن ليس توكن مستخدم فكان يفشل بـ401.
function requireUserOrAdmin(req, res, next) {
  if (isAdminRequest(req)) { req.isAdminCall = true; return next(); }
  return requireUser(req, res, next);
}
app.delete('/api/square/posts/:id', requireUserOrAdmin, async (req, res) => {
  try {
    const pid = Number(req.params.id);
    if (!pid || !isFinite(pid)) return res.status(400).json({ error: 'bad_id' });
    const [[p]] = await pool.query('SELECT user_id, author, content FROM square_posts WHERE id = ?', [pid]);
    if (!p) return res.status(404).json({ error: 'not_found' });
    const admin = !!req.isAdminCall;
    if (!admin && Number(p.user_id) !== Number(req.user.uid)) return res.status(403).json({ error: 'forbidden' });
    await purgeSquarePost(pid);
    if (admin) {
      console.log('[square/delete] admin removed post #' + pid + ' by ' + p.author);
      try {
        store.addNotification(String(p.user_id), {
          title: '\u26a0\ufe0f حُذف منشورك',
          kind: 'social',
          body: 'تمّ حذف منشورك من قِبَل الإدارة لمخالفته سياسة المحتوى: ' + String(p.content || '').slice(0, 60),
        });
      } catch (e) { console.warn('[square/delete-notify]', e.message); }
    }
    res.json({ ok: true, admin: admin });
  } catch (e) { console.error('[square/delete]', e.message); res.status(500).json({ error: 'server_error' }); }
});

// ===== لوحة الإشراف: كل المنشورات مع عدّاداتها (للأدمن فقط) =====
app.get('/api/admin/square/posts', requireAdmin, async (req, res) => {
  try {
    const q = String(req.query.q || '').trim();
    const authorId = Number(req.query.user_id) || 0;
    const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 200);
    let where = '1=1';
    const params = [];
    if (q) { where += ' AND (p.content LIKE ? OR p.author LIKE ?)'; params.push('%' + q + '%', '%' + q + '%'); }
    if (authorId) { where += ' AND p.user_id = ?'; params.push(authorId); }
    const [rows] = await pool.query(
      'SELECT p.id, p.user_id, p.author, p.content, p.tag, p.symbol, p.created_at, p.kind, p.deleted_at, ' +
      ' (p.image IS NOT NULL AND p.image <> \'\') AS has_image, ' +
      ' (p.video IS NOT NULL AND p.video <> \'\') AS has_video, ' +
      ' (SELECT COUNT(*) FROM square_likes l WHERE l.post_id = p.id) AS likes, ' +
      ' (SELECT COUNT(*) FROM square_comments c WHERE c.post_id = p.id) AS comments, ' +
      ' (SELECT COUNT(*) FROM square_views v WHERE v.post_id = p.id) AS views ' +
      'FROM square_posts p WHERE ' + where + ' ORDER BY p.created_at DESC LIMIT ' + limit,
      params);
    const [[tot]] = await pool.query('SELECT COUNT(*) AS n FROM square_posts WHERE deleted_at IS NULL');
    const [[today]] = await pool.query('SELECT COUNT(*) AS n FROM square_posts WHERE deleted_at IS NULL AND created_at >= ?', [Date.now() - 86400000]);
    res.json({ ok: true, posts: rows, total: Number(tot && tot.n) || 0, today: Number(today && today.n) || 0 });
  } catch (e) { console.error('[admin/square/posts]', e.message); res.status(500).json({ error: 'server_error' }); }
});


// ===== نشر باسم المنصة (Apex Official) من لوحة الإدارة =====
// المنشور الرسمي يُحفظ في نفس جدول square_posts مع user_id = 0، فيظهر
// بشارة التوثيق الزرقاء واسم «Apex Official» وشعار المنصة في كل الصفحات.
app.post('/api/admin/square/official', requireAdmin, async (req, res) => {
  try {
    const b = req.body || {};
    const content = String(b.content || '').trim().slice(0, 2000);
    let image = String(b.image || '').trim();
    const okData = /^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(image);
    const okUrl = /^https:\/\/[^\s"'<>]{6,500}$/.test(image);
    if (image && !(okData || okUrl)) image = '';
    if(image&&okData){try{image=await compressUploadImage(image,'news');}catch(_){return res.status(400).json({error:'bad_image'});}}
    if (!content && !image) return res.status(400).json({ error: 'empty' });
    let kind = String(b.kind || 'news').trim().toLowerCase();
    if (kind !== 'news' && kind !== 'analysis' && kind !== 'ads') kind = 'news';
    const symbol = String(b.symbol || '').trim().toUpperCase().slice(0, 20) || null;
    const tag = String(b.tag || '').trim().slice(0, 20) || null;
    const [r] = await pool.query(
      'INSERT INTO square_posts (user_id, author, content, image, video, tag, symbol, kind, created_at) ' +
      'VALUES (0, ?, ?, ?, NULL, ?, ?, ?, ?)',
      ['Apex Official', content, image || null, tag, symbol, kind, Date.now()]);
    try {
      const hts = extractHashtags(content);
      if (hts.length) {
        const now = Date.now();
        await pool.query(
          'INSERT IGNORE INTO square_tags (post_id, tag, created_at) VALUES ' + hts.map(() => '(?, ?, ?)').join(', '),
          hts.reduce((acc, t) => acc.concat([r.insertId, t, now]), []));
      }
    } catch (e) { console.warn('[admin/square/tags]', e.message); }
    res.json({ ok: true, id: r.insertId, official: true });
  } catch (e) { console.error('[admin/square/official]', e.message); res.status(500).json({ error: 'server_error' }); }
});

// تعديل منشور رسمي (النص/النوع/الرمز) — بلا حذف
app.post('/api/admin/square/posts/:id/edit', requireAdmin, async (req, res) => {
  try {
    const pid = Number(req.params.id);
    if (!pid) return res.status(400).json({ error: 'bad_id' });
    const b = req.body || {};
    const sets = [], params = [];
    if (typeof b.content === 'string') {
      const c = b.content.trim().slice(0, 2000);
      if (!c) return res.status(400).json({ error: 'empty' });
      sets.push('content = ?'); params.push(c);
    }
    if (typeof b.kind === 'string') {
      let k = b.kind.trim().toLowerCase();
      if (k !== 'news' && k !== 'analysis' && k !== 'ads' && k !== 'post') k = 'news';
      sets.push('kind = ?'); params.push(k);
    }
    if (typeof b.symbol === 'string') {
      sets.push('symbol = ?'); params.push(b.symbol.trim().toUpperCase().slice(0, 20) || null);
    }
    if (!sets.length) return res.status(400).json({ error: 'nothing' });
    params.push(pid);
    await pool.query('UPDATE square_posts SET ' + sets.join(', ') + ' WHERE id = ?', params);
    res.json({ ok: true });
  } catch (e) { console.error('[admin/square/edit]', e.message); res.status(500).json({ error: 'server_error' }); }
});

// استعادة منشور محذوف (حذف ناعم) — التفاعلات كلها موجودة لأننا لا نحذفها
app.post('/api/admin/square/posts/:id/restore', requireAdmin, async (req, res) => {
  try {
    const pid = Number(req.params.id);
    if (!pid) return res.status(400).json({ error: 'bad_id' });
    await pool.query('UPDATE square_posts SET deleted_at = NULL WHERE id = ?', [pid]);
    res.json({ ok: true });
  } catch (e) { console.error('[admin/square/restore]', e.message); res.status(500).json({ error: 'server_error' }); }
});

// ===== حالة العقود الآجلة على السيرفر (بدل متصفح الجهاز) =====
// GET  /api/futures/state  → آخر حالة محفوظة للحساب
// PUT  /api/futures/state  → رفع الحالة (نأخذ الأحدث فقط بحسب updated_at)
function _sqArr(v, max) { return Array.isArray(v) ? v.slice(0, max) : []; }
app.get('/api/futures/state', requireUser, async (req, res) => {
  try {
    const [[row]] = await pool.query('SELECT positions, pending, history, updated_at FROM futures_state WHERE user_id = ?', [req.user.uid]);
    const parse = (t) => { try { return t ? JSON.parse(t) : []; } catch (e) { return []; } };
    res.json({
      ok: true,
      positions: row ? parse(row.positions) : [],
      pending: row ? parse(row.pending) : [],
      history: row ? parse(row.history) : [],
      updated_at: row ? Number(row.updated_at) || 0 : 0,
    });
  } catch (e) { console.error('[futures/state-get]', e.message); res.status(500).json({ error: 'server_error' }); }
});
app.put('/api/futures/state', requireUser, async (req, res) => {
  try {
    const b = req.body || {};
    const positions = _sqArr(b.positions, 100);
    const pending = _sqArr(b.pending, 100);
    const history = _sqArr(b.history, 60);
    const stamp = Math.min(Number(b.updated_at) || 0, Date.now() + 60000);
    const jp = JSON.stringify(positions), jo = JSON.stringify(pending), jh = JSON.stringify(history);
    if ((jp.length + jo.length + jh.length) > 900000) return res.status(413).json({ error: 'too_large' });
    const [[cur]] = await pool.query('SELECT updated_at FROM futures_state WHERE user_id = ?', [req.user.uid]);
    const curT = cur ? Number(cur.updated_at) || 0 : 0;
    if (stamp <= curT) return res.json({ ok: true, applied: false, updated_at: curT });
    await pool.query(
      'INSERT INTO futures_state (user_id, positions, pending, history, updated_at) VALUES (?, ?, ?, ?, ?) ' +
      'ON DUPLICATE KEY UPDATE positions = VALUES(positions), pending = VALUES(pending), history = VALUES(history), updated_at = VALUES(updated_at)',
      [req.user.uid, jp, jo, jh, stamp]);
    res.json({ ok: true, applied: true, updated_at: stamp });
  } catch (e) { console.error('[futures/state-put]', e.message); res.status(500).json({ error: 'server_error' }); }
});

// ===== علامة التوثيق: شروط + منح/سحب من لوحة الإدارة =====
// الشرط الأساسي: حساب حقيقي (KYC مقبول)، قديم كفاية، عنده نشاط ومتابعين،
// وسجلّه نظيف من البلاغات المؤكّدة. الأدمن يقدر يمنح استثناء (force) بنصّ سبب.
const VERIFY_RULES = {
  blue: { minDays: 30, minPosts: 10, minFollowers: 20, minLikes: 50 },
  gold: { minDays: 90, minPosts: 30, minFollowers: 200, minLikes: 500 },
};
async function verifyMetrics(uid) {
  const [[u]] = await pool.query(
    'SELECT u.id, u.name, u.username, u.email, u.status, u.created_at, u.verified, u.verified_kind, u.verified_at, u.verified_note, ' +
    ' TIMESTAMPDIFF(DAY, u.created_at, NOW()) AS age_days, ' +
    ' (SELECT COUNT(*) FROM square_posts p WHERE p.user_id = u.id AND p.deleted_at IS NULL) AS posts, ' +
    ' (SELECT COUNT(*) FROM square_follows f WHERE f.target_id = u.id) AS followers, ' +
    ' (SELECT COUNT(*) FROM square_likes l JOIN square_posts p2 ON p2.id = l.post_id WHERE p2.user_id = u.id) AS likes, ' +
    ' (SELECT COUNT(*) FROM square_comments c JOIN square_posts p3 ON p3.id = c.post_id WHERE p3.user_id = u.id) AS comments, ' +
    ' (SELECT COUNT(*) FROM square_reports r JOIN square_posts p4 ON p4.id = r.post_id WHERE p4.user_id = u.id AND r.handled = 1 AND r.created_at >= ?) AS bad_reports ' +
    'FROM users u WHERE u.id = ?', [Date.now() - 90 * 86400000, uid]);
  return u || null;
}
function verifyChecks(u, kind) {
  const r = VERIFY_RULES[kind] || VERIFY_RULES.blue;
  const n = (v) => Number(v) || 0;
  const checks = [
    { k: 'kyc', label: 'الهوية موثّقة (KYC مقبول)', ok: String(u.status) === 'approved', val: String(u.status || '-'), need: 'approved' },
    { k: 'ban', label: 'الحساب غير محظور', ok: String(u.status) !== 'banned', val: String(u.status === 'banned' ? 'محظور' : 'سليم'), need: 'غير محظور' },
    { k: 'age', label: 'عمر الحساب (يوم)', ok: n(u.age_days) >= r.minDays, val: n(u.age_days), need: r.minDays },
    { k: 'posts', label: 'عدد المنشورات', ok: n(u.posts) >= r.minPosts, val: n(u.posts), need: r.minPosts },
    { k: 'followers', label: 'عدد المتابعين', ok: n(u.followers) >= r.minFollowers, val: n(u.followers), need: r.minFollowers },
    { k: 'likes', label: 'إعجابات مستلمة', ok: n(u.likes) >= r.minLikes, val: n(u.likes), need: r.minLikes },
    { k: 'clean', label: 'بلاغات مؤكّدة (90 يوم)', ok: n(u.bad_reports) === 0, val: n(u.bad_reports), need: 0 },
  ];
  return { checks, ok: checks.every((c) => c.ok) };
}
app.get('/api/admin/verify/users', requireAdmin, async (req, res) => {
  try {
    const q = String(req.query.q || '').trim();
    const only = String(req.query.only || '');
    const like = '%' + q + '%';
    let where = '1=1';
    const params = [Date.now() - 90 * 86400000];
    if (q) { where += ' AND (u.email LIKE ? OR u.name LIKE ? OR u.username LIKE ?)'; params.push(like, like, like); }
    if (only === 'verified') where += ' AND u.verified = 1';
    const [rows] = await pool.query(
      'SELECT u.id, u.name, u.username, u.email, u.status, u.created_at, u.verified, u.verified_kind, u.verified_at, u.verified_note, ' +
      ' TIMESTAMPDIFF(DAY, u.created_at, NOW()) AS age_days, ' +
      ' (SELECT COUNT(*) FROM square_posts p WHERE p.user_id = u.id AND p.deleted_at IS NULL) AS posts, ' +
      ' (SELECT COUNT(*) FROM square_follows f WHERE f.target_id = u.id) AS followers, ' +
      ' (SELECT COUNT(*) FROM square_likes l JOIN square_posts p2 ON p2.id = l.post_id WHERE p2.user_id = u.id) AS likes, ' +
      ' (SELECT COUNT(*) FROM square_comments c JOIN square_posts p3 ON p3.id = c.post_id WHERE p3.user_id = u.id) AS comments, ' +
      ' (SELECT COUNT(*) FROM square_reports r JOIN square_posts p4 ON p4.id = r.post_id WHERE p4.user_id = u.id AND r.handled = 1 AND r.created_at >= ?) AS bad_reports ' +
      'FROM users u WHERE ' + where + ' ORDER BY u.verified DESC, posts DESC, u.created_at DESC LIMIT 60', params);
    const out = rows.map((u) => {
      const blue = verifyChecks(u, 'blue'), gold = verifyChecks(u, 'gold');
      return Object.assign({}, u, {
        eligible_blue: blue.ok, eligible_gold: gold.ok,
        checks: { blue: blue.checks, gold: gold.checks },
      });
    });
    res.json({ ok: true, users: out, rules: VERIFY_RULES });
  } catch (e) { console.error('[admin/verify/users]', e.message); res.status(500).json({ error: 'server_error' }); }
});
app.post('/api/admin/verify/set', requireAdmin, async (req, res) => {
  try {
    const b = req.body || {};
    const uid = Number(b.user_id) || 0;
    let kind = String(b.kind || 'none').trim().toLowerCase();
    if (!['blue', 'gold', 'none'].includes(kind)) kind = 'none';
    if (!uid) return res.status(400).json({ error: 'bad_user' });
    const u = await verifyMetrics(uid);
    if (!u) return res.status(404).json({ error: 'not_found' });
    if (kind === 'none') {
      await pool.query('UPDATE users SET verified = 0, verified_kind = NULL, verified_at = ?, verified_note = NULL WHERE id = ?', [Date.now(), uid]);
      logOps(req, { category: 'social', kind: 'verify_revoked', status: 'ok', detail: 'سحب علامة التوثيق عن ' + (u.email || uid) });
      return res.json({ ok: true, verified: 0, kind: 'none' });
    }
    const v = verifyChecks(u, kind);
    if (!v.ok && !b.force) return res.status(400).json({ error: 'not_eligible', checks: v.checks, rules: VERIFY_RULES[kind] });
    const note = String(b.note || '').slice(0, 200) || null;
    await pool.query('UPDATE users SET verified = 1, verified_kind = ?, verified_at = ?, verified_note = ? WHERE id = ?', [kind, Date.now(), note, uid]);
    logOps(req, { category: 'social', kind: kind === 'gold' ? 'verify_gold' : 'verify_blue', status: 'ok', detail: 'منح علامة ' + kind + ' لـ ' + (u.email || uid) + (b.force ? ' (استثناء)' : '') });
    res.json({ ok: true, verified: 1, kind, forced: !!b.force });
  } catch (e) { console.error('[admin/verify/set]', e.message); res.status(500).json({ error: 'server_error' }); }
});

// ===== لوحة الإشراف: جدول المنشورات الأكثر إبلاغاً =====
// يعرض المنشور + الكاتب + عدّاد البلاغات + الأسباب الأكثر تكراراً،
// مرتّباً من الأكثر إبلاغاً. مع خيار «المفتوحة فقط» (بلاغات لم تُعالج).
app.get('/api/admin/square/reports', requireAdmin, async (req, res) => {
  try {
    const onlyOpen = String(req.query.status || '') !== 'all';
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
    const [rows] = await pool.query(
      'SELECT p.id, p.user_id, p.author, p.content, p.created_at, ' +
      ' COUNT(r.id) AS reports, ' +
      ' SUM(CASE WHEN r.handled = 0 THEN 1 ELSE 0 END) AS open_reports, ' +
      ' MAX(r.created_at) AS last_report, ' +
      ' (SELECT COUNT(*) FROM square_likes l WHERE l.post_id = p.id) AS likes, ' +
      ' (SELECT COUNT(*) FROM square_views v WHERE v.post_id = p.id) AS views ' +
      'FROM square_reports r JOIN square_posts p ON p.id = r.post_id ' +
      'GROUP BY p.id, p.user_id, p.author, p.content, p.created_at ' +
      'HAVING reports > 0 ' + (onlyOpen ? 'AND open_reports > 0 ' : '') +
      'ORDER BY reports DESC, last_report DESC LIMIT ' + limit);
    // أسباب كل منشور (مجموعة واحدة لكل المنشورات — استعلام واحد)
    const ids = rows.map((r) => Number(r.id));
    const byPost = {};
    if (ids.length) {
      const [rs] = await pool.query(
        'SELECT post_id, reason, COUNT(*) AS n FROM square_reports WHERE post_id IN (' + ids.map(() => '?').join(',') + ') ' +
        'GROUP BY post_id, reason ORDER BY n DESC', ids);
      for (const r of rs) (byPost[String(r.post_id)] = byPost[String(r.post_id)] || []).push({ reason: r.reason, n: Number(r.n) || 0 });
    }
    for (const r of rows) r.reasons = byPost[String(r.id)] || [];
    const [[tot]] = await pool.query('SELECT COUNT(*) AS n FROM square_reports WHERE handled = 0');
    res.json({ ok: true, posts: rows, openReports: Number(tot && tot.n) || 0 });
  } catch (e) { console.error('[admin/square/reports]', e.message); res.status(500).json({ error: 'server_error' }); }
});

// تعليم بلاغات منشور كـ«تمت معالجتها» بدون حذف المنشور (مثلاً تحذير فقط)
app.post('/api/admin/square/posts/:id/reports-handled', requireAdmin, async (req, res) => {
  try {
    const pid = Number(req.params.id);
    if (!pid) return res.status(400).json({ error: 'bad_id' });
    const [r] = await pool.query('UPDATE square_reports SET handled = 1, handled_at = ? WHERE post_id = ? AND handled = 0', [Date.now(), pid]);
    res.json({ ok: true, handled: r.affectedRows || 0 });
  } catch (e) { console.error('[admin/square/handled]', e.message); res.status(500).json({ error: 'server_error' }); }
});

// الحظر النهائي (الدائم) من صفحة الإشراف — يمنع الدخول والتداول ويعلّم بلاغاته كمعالجة.
app.post('/api/admin/square/users/:uid/ban-permanent', requireAdmin, async (req, res) => {
  try {
    const uid = Number(req.params.uid);
    const reason = String((req.body || {}).reason || 'مخالفة سياسة المحتوى').slice(0, 300);
    if (!uid) return res.status(400).json({ error: 'bad_user' });
    const [r] = await pool.query(
      "UPDATE users SET status = 'banned', ban_permanent = 1, ban_until = 0, reject_reason = ? WHERE id = ?", [reason, uid]);
    if (!r.affectedRows) return res.status(404).json({ error: 'not_found' });
    const u = await dbGetUserById(uid);
    try { store.logAdmin && store.logAdmin({ admin: 'admin', action: 'ban_permanent', targetId: String(uid), targetEmail: u && u.email, targetName: u && (u.name || u.username), note: 'حظر نهائي — ' + reason }); } catch (e) {}
    try {
      store.addNotification && store.addNotification(String(uid), {
        title: '\u26d4 حظر نهائي للحساب', kind: 'admin',
        body: 'تم حظر حسابك نهائياً بقرار من الإدارة: ' + reason,
      });
    } catch (e) {}
    // أغلق جلساته الحالية فوراً: نضع sid مستحيلاً فلا يطابق أي توكن صادر
    // → كل توكناته القديمة تُرفض بـsession_revoked عند أول طلب.
    try { setActiveSid(uid, 'banned-' + Date.now()); } catch (e) {}
    res.json({ ok: true, user: dbPublicUser(u) });
  } catch (e) { console.error('[admin/ban-permanent]', e.message); res.status(500).json({ error: 'server_error' }); }
});

// Trading catalog and shared persistent real-coin logo cache.
const apxCoinLogoMap={"BNB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220218/94863af2-c980-42cf-a139-7b9f462a36c2.png","BCHSV":"https://bin.bnbstatic.com/images/20191211/f87771ee-ce75-495b-bbc9-e084f59d463e.png","CHR":"https://bin.bnbstatic.com/images/20200507/1ca0e8c6-e5bc-4cf3-94ee-2a5621afff67.png","BTCUP":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201110/5e20f3ed-27e8-4a0b-8b3b-86d311a2db95.png","BTCDOWN":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201110/7be03165-8415-4724-9927-e64adcce8714.png","JST":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20200522/3dbaccf0-e55c-4bf6-ac6c-d8ea9b7943f0.png","DOT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20230404/8e0060bf-9aed-4003-aba3-3d2367c18215.png","REPV1":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20200730/0be3c8bf-afbc-4eb8-b227-e58e2e9b6854.png","BNBUP":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220218/0cf1de03-d731-4994-93c8-3ae77057d33a.png","BNBDOWN":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220218/257de6f9-0050-445c-9ef1-bede2d845040.png","GHS":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20200807/6fa0d67b-d416-4290-9be1-f94b6049f82d.png","EGP":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20200813/31694eb4-8f7a-43c2-b874-91b599c86556.png","ADXOLD":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20200821/19ef68ac-be44-4318-a682-5ac4c270e288.png","PERLOLD":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20200824/fab6ccea-8422-437f-b3d1-d7d49a3f4af5.png","TRB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20241108/e5e2d0b3-f892-4fd3-bf97-e77d8d6fda78.png","OXT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20200921/912a4a9d-401d-415d-953d-215f21ae4e10.png","SUN":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20200921/9b62ff8d-1b89-4432-9108-d62ade9223b6.png","AVAX":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20200922/3fc414d2-c33b-4c01-8138-0b0acac5657b.png","BURGER":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220531/e866c052-fb6f-465e-b50d-511ba8df54ab.png","BAKE":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20200924/30972bcc-98ad-4c6a-bf54-8a7371d8e377.png","FLM":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20200925/03acdafd-5e76-4cba-a7e5-4c6231012ce7.png","SCRT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20241205/9a0e71ec-68ab-41e3-9b64-725e9aaa6aef.jpg","XVS":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220405/91a3645c-5c68-4084-a13c-6e2308b508dd.png","CAKE":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20221222/f1dc6b39-65b6-4f56-a25f-0d0dc5183e79.png","SPARTA":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20210624/92b9bf93-680c-4778-98fe-fe07a16f5d52.png","ALPHA":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240812/d8f17eef-d99b-4cae-a6e0-6f207c13f21d.png","ORN":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240812/10e1c325-7d40-4539-98b8-07f936922a24.png","AAVE":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240711/51935450-ab9e-452c-a50a-550f8b977c6c.png","FIL":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201014/6e56be27-4780-4dc7-ac1c-ec7f88940697.png","INJ":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250207/cf1a2b76-6e30-4e76-815a-4aaf6701a1ba.png","CTK":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220513/890cbc6d-ea69-4cd0-a0ff-d850c696c64d.png","EASY":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201023/a13182a8-daef-452f-bf3e-d7dd40a1d42c.png","AUDIO":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201023/234edf05-257f-4a1f-ae69-ba4eb9f98f31.png","ANTOLD":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201028/98c76df0-1114-4be5-bee4-4104e93ceb01.png","BOT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201029/c370ea20-d2ba-4f11-a4e9-ca53ba0f90d2.png","AXS":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20230404/89bdbbca-712d-405a-a093-edeaf374975b.png","AKRO":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201102/31939621-7d59-4a6f-9c71-3b5415a6bde4.png","HARD":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201103/a38a9934-3802-4517-a460-5f3b1482d484.png","KP3R":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201103/eb0df429-a845-4bf0-bf6c-f99e9410cbfb.png","RENBTC":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201109/0fbd66ed-2153-405e-b0d3-e793a361392a.png","SLP":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250205/d476fbe4-a0bf-4290-b661-5fb0209eec54.png","STRAX":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20251105/eca5c918-2ff9-4fd6-9b28-1bea4b7a1385.png","UNFI":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201117/6d7563cb-28f5-4b93-a4ce-5297415555cb.png","CVP":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201116/3bae43ff-35b2-45c9-a8f4-698a7f2876ec.png","BCHA":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201116/cecb9455-3144-4998-ae40-b59745b594b5.png","BOB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201117/022a416a-910f-48a8-93c9-324fac979135.png","PAB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201117/f7e4bc55-dc73-4cd1-bfdb-d4137f86544c.png","PYG":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201117/54eeb38e-5bae-4105-afc2-1def490cbd2a.png","FOR":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201218/1a9d9e86-72b9-4b71-8b19-69793c142f6c.png","FRONT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201118/cc5855c9-4869-4f20-99d8-6c999f475dbe.png","ROSE":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20211014/db08a7d7-75bf-40d2-a59c-ded7e6d9eeb1.png","MDX":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20210524/ecaec4e2-0760-436e-9df8-bf07e413a909.png","HEGIC":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201125/2b1ab7a2-54f9-4268-93b8-69851c81694f.png","PROM":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220712/74a1a4e8-f352-424d-b8fd-85c2d7e78ccf.png","BETH":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201230/c4f276e4-512f-491b-b651-9776578c9b79.png","SKL":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201130/491ab92e-74e5-4eeb-bb08-3e6c50b17467.png","SUSD":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201204/d061dac8-26c7-461d-a079-62953b7d7561.png","COVER":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201205/4f0a86ca-fc49-4820-96e2-6756aa139d7f.png","GHST":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250205/470f1529-71bd-401d-962f-b479208f2957.png","DF":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220329/72ac5fc9-76b2-41e7-a81e-e3b260eafe4e.png","JUV":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201214/4593569d-c4cb-460e-8ba4-923d5154cf5d.png","PSG":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201214/08ef1fff-0899-4121-8f85-8606c7f1a55a.png","BVND":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201221/820d463c-d853-4da1-9401-8eb51e6127a6.jpg","GRT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220329/7beb8b0f-af31-4958-b835-dc8489745770.png","CELO":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240812/84fce1f4-a4fe-4721-ba12-3054ca72ce45.png","TWT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20231017/c0a133ab-2233-4309-ab2a-f15713014180.png","REEF":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201222/510ce59d-419e-4d00-aa95-f96cdaa55fbe.png","OG":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260122/f5688824-9964-4774-96a4-f193b37f6d01.png","ATM":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220329/25c2df41-b796-4cf4-900d-c15f16480ce3.png","ASR":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201223/32ff8f55-c0ff-4793-bf21-16a8c71f6c16.png","1INCH":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20251009/08139611-18cb-48dd-af89-eed7d009016c.png","ONX":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201231/dfb70c1e-85be-4479-906b-c60365fcac91.png","COVEROLD":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201231/80846842-cd3e-4fa4-8454-e231e622bbef.png","RIF":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240812/f3256fa0-72ca-49c8-8e7f-8d384e43f5c3.png","BTCST":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20210107/42cb93e4-4078-43f4-afa3-1f0c350e7483.png","TRU":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20210119/f5395ef0-4177-4608-8a70-9dac73fbbc50.png","DEXE":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20231023/55f9d432-a1a8-48e3-b5c4-2ae16eb89679.png","CKB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220311/c3b719e9-1f2e-49db-92be-ef57fc0534a5.png","LIT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20210128/4499a763-f048-4d3c-a77a-039e3ff5014e.png","PROS":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250114/81f9b74d-d9c3-4384-88a6-349748951994.png","VAI":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20210204/46587db7-0a31-494c-873d-04e2aa780fc8.png","ZCX":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20210204/86642451-e882-473f-8156-01aaec6365a3.png","SFP":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220817/e1e8124f-e298-409b-849f-9b725f390db7.png","FXS":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20210218/bb15375b-eed0-41b9-9596-0cfdf9879173.png","DODO":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20210218/4b7a91f3-0a9a-4ca1-8e7f-128370eba08b.png","AUCTION":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20210224/81fb7676-fedb-42e0-b227-b9f219baf8a3.png","UFT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220329/5d95591b-3452-4f75-be18-6629316f0f29.png","ACM":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20210224/78c47d06-6f8d-40b7-b3b2-9697853e85d1.png","PHA":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20210225/8b78389a-dd02-487a-a41b-ebc81acaf276.png","TVK":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220707/5f405190-deaf-45a0-8bb1-41f07cbd27b7.png","BADGER":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20210302/83ed5cb5-24d1-4ef2-8c56-80275f0afdad.png","FIS":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20210303/03fb7293-60db-4230-9236-695928686ae5.png","OM":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220819/1ecbe0b3-a11c-4841-a8e3-5e96877a1c74.png","POND":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220329/a5ea240d-a7fe-4ee2-849d-b3965afcb9c5.png","ALICE":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250205/def7ce9c-35f6-4d00-bbd6-bd01938590c7.png","BHD":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20210310/06337ed5-845f-4d0c-a285-957c70bd3af4.png","OMR":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20210310/f3a05c68-7658-4ed7-960e-ae892e5ac596.png","DZD":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20210310/004cb4d2-ee6e-4a40-971e-76521740d38c.png","TND":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20210310/53cf23da-a105-4b32-b52c-9e0efb3a3656.png","SDG":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20210310/cc410c5f-97c3-4654-aafa-454c35c590e2.png","DEGO":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220126/f671fe84-43f3-4062-a123-7f67c80f5df0.png","LOOMOLD":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20210318/d6e342a6-8a76-41e5-903f-f40c2f0180a7.png","OMOLD":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20210318/df654bf5-5425-4ab4-887d-ae721315d32e.png","BIFI":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20210316/e495559b-0a95-4f84-83dd-c8ada70312b8.png","WETH":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20210317/9aca3918-6794-48ff-9392-19a38847e4df.png","LINA":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220126/acc078e2-333f-4b61-ad58-cb4a7dba3ef0.png","PERP":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20230124/91af0f16-c672-4b2c-940e-da6998b1fa23.png","XYM":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20210322/069f8559-49ce-4277-8560-55e87986b76a.png","SUPER":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240223/236751e9-9784-4f2f-a4ff-d39cd4bd7fff.png","CFX":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220126/6ffa7f2e-3327-4316-9081-a0819e53c8e8.png","TKO":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220329/fcdce56f-f979-4c96-8559-443ea9cd0394.png","AUTO":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220126/4d4c1835-8f0e-41b7-9def-e4d2de2ac76a.png","EPS":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20210402/04fa6e7c-9958-4c4d-a65a-53bab409eb8e.png","PUNDIX":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220126/d3ed884e-2ee7-441b-8764-082965bb6769.png","TLM":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220126/2edb3088-8008-482a-9e9b-d82b41afb31a.png","MIR":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20210419/56e3fad3-69be-4908-8943-4c461830f5c8.png","BAR":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220126/def2b435-98fd-42fb-a52e-7fdec69da47b.png","FORTH":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250205/6881f7f7-5b35-43da-8d2e-7eeec0d03309.png","EZ":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20210615/a358bc1d-380b-4c9e-8160-3252807aaea7.png","AR":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250205/75fa6e90-cf43-4b6e-8aa7-4e29088602ae.png","ICP":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220126/b0a24999-f7b2-4ae5-b1f2-083c9df79447.png","SHIB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250205/b017e300-d68a-48e0-ae8d-7f83390e4750.png","GYEN":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20210512/7232a3a3-2683-465d-a7eb-baa9a99cdd0e.png","MDXT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20210519/70c8ebba-e2c8-4f23-8e5d-de2504b49faf.jpeg","VRT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20210518/9521d90e-006b-46a3-bc72-cc39ddaca187.png","POLS":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220126/808dfa59-69a7-4eee-a08b-26ad20463cb6.png","AXSOLD":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20210524/60641689-dc64-4d95-8cc3-3d5ccab35061.png","SLPOLD":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20210524/e1411ceb-11e5-4767-bb14-4506ad6dfeb7.png","LPT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240719/2523ce29-31b1-420d-9080-67546072ec75.png","ATA":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220126/22023ebf-7a29-4100-9179-bb6172bca26f.png","NU":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20210604/a575d070-0e5a-4dcb-9c27-790731f30bcf.png","MTLX":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20210604/ab3c5278-ffef-4b6b-b774-d52bf5a43726.png","NFT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20210608/45857691-5ed8-4a98-9353-e795df38b9cd.png","GTC":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220126/7d049c5f-3d90-4e56-b449-2475c34651bd.png","KLAY":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240826/f9976f76-a103-477a-9a3b-7902fdd0223d.png","TORN":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220126/971ff6b9-9360-4c2c-8498-7289c6e81c39.png","SUNOLD":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20210613/87ed3fcc-c7bc-4e7a-b708-5b9542c43928.png","KEEP":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20210617/09a474b7-9fe8-47fd-8fc7-c7a8e4470c8c.png","SPARTAOLD":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20210624/18cc760f-4a5c-453b-9ee9-fe4911b93616.png","ERN":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240523/e0969db2-d7c3-43b5-be1f-564b352c228b.png","KEYFI":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20210629/71b83d76-4c8c-4aec-b8b6-7ea4d2f3f306.png","BOND":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220329/d86746aa-22f2-41ce-81c5-5d8284709fe8.png","MLN":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250605/683c18fa-0ea5-4f86-9a73-c008f1b9b46b.jpg","C98":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220126/8e480e84-0408-467e-a883-7df06e58fd6e.png","FLOW":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220126/e963718b-7589-45a1-94a8-974978ce7032.png","QUICK":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220126/253090a9-62e0-4928-b7f8-ce9e83b76db7.png","RAY":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250205/356d7f34-6578-43a2-b994-5a1e708e422b.png","MINA":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220126/4778a5ac-b23c-4ee8-b40c-b86b8fc4d911.png","XEC":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220126/470e3c9b-e96f-47e5-a3a4-41ae2f5c42ca.png","VGX":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220126/9cbae786-7c05-4fc0-9ea2-fc894cc66cfb.png","WAX":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20210818/268cf749-d1b7-4294-b5cc-3e357cabdffb.png","MBOX":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20210819/31d87ff0-bae4-4e93-adac-99cfd75afdef.png","WAXP":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220126/72df1c55-644c-45a5-96bc-56316d015b81.png","TRIBE":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220126/892e37b1-53bf-493d-b68c-82dc52d3aefb.png","GNO":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220126/8df21532-157b-4db2-abff-9570e5d06f69.png","XDATA":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20210830/cdc05665-7aa7-45f2-8165-09b6b6f1d41e.png","USDP":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220126/c39c01c2-f6cc-4f18-8415-182e586fb791.png","DYDX":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220126/3d0a3cb6-4ebf-417f-adef-694ab90c19ff.png","VAB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20210909/2fcf9f47-9236-4102-9b2d-45547b7c4c83.png","GALA":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220126/93b2779f-b858-49ce-a28c-fa3b9a4b02d1.png","ILV":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220126/ab37df62-f419-4d89-a732-1d87d9c219d9.png","YGG":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250205/1120eaaa-3c2d-4029-8c1a-ea0882f0cd7d.png","FIDA":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240624/6d08c940-09ab-493d-9633-b97cd253b18c.png","AGLD":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220126/e074c75b-96a5-413f-8231-17e1d22754c8.png","BETA":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220126/ff70f83b-15cc-487c-be36-ac67d62a055d.png","RAD":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220126/d80197d1-07bf-4357-a0ff-55c63edacae4.png","RARE":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220126/fc0beb58-0966-4730-b971-1b8e77abd3cc.png","SSV":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240812/44867bd1-d6c2-44e4-ad47-18c259ef9b4d.png","LAZIO":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220126/2d9eea37-acbd-47f1-8a53-de1980cdd2ad.png","MOVR":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250205/e9d250d9-9100-4851-9f98-9b6edbde6881.png","WSOL":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20211021/0b393efd-0f0e-4f8c-984a-21dca3188660.jpeg","CHESS":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220126/e3c31d90-01ed-43e2-b97b-ef9ef1aeb6cd.png","QISWAP":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20211025/b13d9df3-d0ff-4645-b893-2ec97f22ff3b.png","DAR":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220126/6c6e5304-e74b-4a4b-96c1-6fb28c2b224e.png","PHBV1":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20211101/b52020ba-e3e4-42fb-9ed3-e9163e0b813d.png","ACA":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20211101/b59327bf-31ed-4dfd-b54b-fe0ce6423712.png","MA":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20211101/7ea32467-6528-46ae-923f-c28c127f58ed.png","ASTR":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20211101/e1b90e36-2b64-4683-89f2-abf35ef4dee3.png","EFI":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20211102/e3931c06-0949-4531-a517-2dcb4127e6a5.png","PARA":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20211104/6e7975b0-54c3-4954-9353-ea0f10ff6995.png","BNX":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220126/806bf0e6-98e8-4593-bf5e-21bc5b72c879.png","RGT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20211105/18cfc5c6-d6f3-4d6d-8702-bf4ab2c26aa2.png","CITY":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220126/6dba2796-c081-465d-a5e0-c4163e73cac6.png","ENS":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20211110/41e21941-ce24-460f-a6bc-ef9beb66e711.png","PORTO":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220126/54b1601b-1c77-44ad-b0b7-91df635a96bb.png","BOBA":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20211116/36b39251-1c5b-4c3a-99b2-c16fac837edf.png","SGB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20211118/0dbe5acd-af93-4cd8-b94b-4707960e45c5.png","JASMY":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220126/981a0181-9a85-4b3b-86c7-65e044a1e2ba.png","AMP":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20211123/6a964611-3430-47f2-8ca6-bc8939b228c9.png","PLA":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20211123/57140f25-ef37-4e1f-bf26-a7688a0c057a.png","PYR":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20211126/75fb558b-ba94-4bae-8c4e-248e58b56d19.png","SANTOS":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220126/4d8e2aae-71c2-4286-ab1b-a3aa57f68c75.png","RNDR":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220726/41abde48-496d-46dd-9478-e972bf10a08c.png","ALCX":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20231024/bb11d071-57b3-46a9-be6e-ea5aba0e270a.png","MC":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220126/7cd97fb7-06cb-4a37-b08d-7aaf57c8bcfc.png","ANY":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220126/a01fc3d7-32f3-4cb0-af64-56324d107d98.png","LTOOLD":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20211206/6992d2f4-f87e-4c51-96d5-d7846776c8f5.png","VOXEL":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240507/88fbc956-3b08-4f2e-b40b-1f7f6d28bdb5.png","BICO":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220126/4c57d13f-9ba8-4af1-a268-209f96b4e8d7.png","FLUX":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20211210/14ce15d1-c481-4b97-a035-dfc584bfde34.png","UST":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220329/b6cb4d0f-ab06-46a5-b860-e80140b8a222.png","HIGH":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220126/338cdc02-98fb-466e-aa75-4aa05f06e543.png","OOKI":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20221128/3185250c-c2d6-4c57-a8e7-c0053950447c.png","CVX":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20211223/d9f56cce-aa12-4351-bc9a-710f1a53545e.png","PEOPLE":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220126/fca13cc6-3034-4136-a740-ecb8af48d53c.png","SPELL":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220126/508e8baf-8d2b-41c3-8729-59fbe0335a5e.png","PURSE":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20211227/37271601-f950-4bc2-8c91-2bd5d6356ac1.png","JOE":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220126/729e5137-3f04-4441-821a-8d2e2c24160a.png","PYROLD":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220111/d191f56e-89bc-4d92-a84e-395f727569dd.png","BDOT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220104/9cf24f2e-09ef-4d9a-b0d4-1029a7ef833b.png","GLMR":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250205/20211a21-274e-42e5-858b-d54460e5f430.png","ACH":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250205/5d8df6a5-f664-43d8-a921-df75bef0210b.png","IMX":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20230112/63426e7a-d347-47bc-ae01-8d5593596b8d.png","IHC":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220114/ce4f9984-5b38-4d65-bddd-0a65d6eb3c9a.png","LOKA":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220126/716c479d-dd09-4e01-83f3-9ef16928019b.png","BTTC":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220117/855a404c-52c7-4dab-ae56-eb2bbb6f4c55.png","BTTOLD":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220117/289d8ffb-e876-43c7-b6ff-627efa4adee1.png","SOLO":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220117/e0ffb267-f26a-4c99-96d1-e282b2549b36.png","ANC":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220119/1034060e-4074-4d4b-a087-ccd7ed499d49.png","API3":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250430/5de47c94-0711-4946-b6a0-ccc89964dab9.jpeg","XNO":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220125/9430e2ea-73c8-49b2-9b4c-4eb166caf280.png","SFM":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220126/bade437a-057c-4cee-8c23-e2d7632bd4a6.png","COW":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20241106/8f12403e-7833-425f-8b81-977f6b6753ec.png","WOO":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20261023/7fb795e6-abc3-4796-86cd-2b3140592368.png","ALPINE":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220223/9cd1d6e6-c674-48fc-a9da-62253a4ce5f0.png","T":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220216/f4502845-4d8a-4416-a854-9cadfea404af.png","NBT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220218/319d6cb6-bf38-45ab-a24d-445a0b26de8b.png","LTT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220218/4392b605-458f-4ee0-9d63-ce734601166f.png","KDA":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240812/17c8592f-fd3a-4962-9036-185511a6460d.png","MNTC":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220404/89587493-af4d-40de-a19b-b4ccef4cda6b.png","APE":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250929/455dde84-5779-4c55-9970-3470cca4799e.jpeg","GMT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220301/38ece034-cbaa-44eb-89ce-42013145f9f7.png","MOB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220315/d1479024-4c04-4a00-bcad-4f6761b4dde6.png","BSW":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220321/ba102abc-1da3-4de8-9edf-86c0923f4d62.png","TMT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220328/c0847f33-db91-4101-bdbc-14eb5cf3998f.png","MULTI":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220330/422b608f-57b1-4850-b866-323777858370.png","KGS":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220330/5b08705e-5919-4c0e-972f-7624e160f2f3.png","TOMB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220404/eead64b5-fcaf-4968-84d8-690acd6a45a9.png","REI":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220506/dea601b9-8a93-4a8c-aa87-ae245b272330.png","LOOKS":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220414/62df39de-0321-477b-a91c-465bd79d180c.png","ELON":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220414/0323e208-7388-46d6-a674-d549f6a60e52.png","ATEM":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220422/8376f83c-678e-498f-9d18-721fb116f819.png","BOO":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220422/7f332b43-7353-4f36-a99c-d210690a480c.png","GST":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220422/c6ef07b8-2345-4767-8bb6-f2a6d5b10dfe.png","USDCE":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220422/4ed22a01-75b9-4ec7-ad64-7679aef27c2f.png","USDTE":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220422/5876ff0e-7927-4d3a-85ff-601cd2daf622.png","GAL":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220907/4e3c263c-0899-4640-9f50-ad4fcd1f4bd1.png","NEXO":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20241105/c9d7827c-2f97-4ff2-a990-7f59b8107878.png","SPIRIT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220506/9b87c959-9327-451c-b089-71265be44ac8.png","BASED":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220506/9b14939d-84e1-4673-8912-56f88603ff87.png","EPX":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220516/72e64f1e-3012-4c77-ba58-9aba2e4c69fc.png","LDO":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240423/956965ce-a877-4d3f-a1cf-4e69bcc40d3c.png","MIMATIC":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220518/39e8f7a6-dbef-4902-96fb-20156696c273.png","AFN":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220524/8346e33d-cef4-4cc2-989d-bf7cafd97f5b.png","JOD":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220524/3ff51c50-d720-4a88-b036-b02560570729.png","KWD":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220524/73e5672b-2016-4e2b-aff2-6a9ce26bc21a.png","BND":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220524/85ea1bfa-d912-49ed-a940-d9359343d318.png","MNT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220524/69ce7ee3-bbd3-4600-bd4b-5d1618b895d4.png","AMD":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220524/142641d7-2e10-4f6a-9db5-44c4e32d6be2.png","LAK":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220524/fe81a9e4-abea-4946-a250-07d9faf677ca.png","KHR":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220525/4e89bf52-8438-4f9e-870e-7fda318b6b3e.png","USTC":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220527/c259c0e4-c50a-412f-9d1d-4efc64c25136.png","LUNC":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220527/ac6e1e2b-a18b-4ab7-9d0b-18104b78fdbe.png","OP":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220601/369d7a6a-1afe-49e1-bc55-b903bdfc470e.png","LQDR":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220606/5af83760-71c9-4cf7-badc-407fc3060e5c.png","XOF":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220608/440698f2-4fa4-4c2a-8d55-d9f0eb94c845.png","XAF":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220608/7a01ae85-9e90-4aa3-bc73-0ab0797779c5.png","ETB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220608/cb6355b5-2ee8-4347-b494-2687f155fca0.png","TZS":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220608/f7b105cd-9113-4d2f-a287-72d19ab3a36c.png","FUSDT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220610/ba04f3cf-6eb2-4bd5-af1e-067ba6fd605d.png","FUSDC":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220610/4aa9558c-4cde-4eed-8ddd-fdca0493e958.png","TREEB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220610/c1671c76-8a76-4937-ab89-1bef7647d4d3.png","BRUSH":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220610/36004399-0844-4b22-8f19-8d53ab7f9dde.png","LYD":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220617/3db04892-8587-4853-83d9-7b55e9a2df20.png","LEVER":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220713/692f05c2-eaf0-48d4-b187-58d65545e330.png","OGV":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220715/70af8ee5-2c80-4171-9384-2bac4aea0525.png","TJS":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220712/bf32a20c-d361-4240-9d78-bd06b49e9969.png","QUINT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220726/11fe3be5-c067-4d10-80ab-aae537d9263a.png","GQ":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220726/fb12cf18-c2dc-4c10-8a43-711b3cd74291.png","BYN":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220809/43d84af0-306e-4d27-a0bf-6efcc0b8c304.png","STG":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220819/85387f43-c66f-4e83-a443-483fb330fd7c.png","POLYX":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240529/19cba355-06bd-4c3b-8dd0-cea69d6f458a.png","ETHW":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220915/8a5f5fe0-efed-4b22-ab1c-42f9ed12d812.png","TAROT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220916/6c0ce1d1-287c-4bc8-a95f-ee28bd183ac6.png","GMX":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20221005/5084ffc7-dc4a-4850-8647-079ed674ec7e.png","MMK":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20221014/00805635-c395-41fe-bd05-e354c253d5ec.png","APT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20221017/f3dff438-2cc0-4d32-b419-935ab660b3ea.png","FLR":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20230110/5b1f7232-8038-4ba2-80da-30a7a761ec7b.png","OSMO":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250205/4b00737b-8fea-440d-bcdc-b63a51dbdc48.png","HFT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20221031/7bcb7043-d345-485c-9cc5-a3b3093459b8.png","LIF3":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20221110/0d54a698-c3d4-4ac8-a25d-d39df5968188.png","STMXOLD":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20221117/bb7837d7-aa9e-473a-aec6-00cf987a40ab.png","HOOK":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250205/2e81276a-7767-4ed2-aa85-d44b95b84499.png","ETHOS":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20221128/3a98439b-12ec-4357-9753-ab7b0a06dda1.png","MAGIC":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20221212/ce37a584-e8ec-48aa-ae8f-a868e094a527.png","HIFI":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20230317/47a10ff4-f24a-47d8-839a-516992916139.png","VELO":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20230109/7f57d2e7-583d-4ed5-b7e9-0be116c8001e.png","RPL":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20230118/8eb21779-16da-41d9-9064-64d2bca94751.png","GFT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20230130/7c496619-402c-447b-9fa8-62342f09f963.png","GNS":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20230217/ffb2bb77-afd1-491b-8d9a-2cfeb8bb7c6b.png","SYN":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20230222/d7a07df2-9d4d-4ed3-b8b4-8d277f68812c.png","TRXOLD":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20230303/7e3028c9-3f45-4e8f-8245-c31cf86d1353.png","STGOLD":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20230317/cb392bb1-2011-4180-8b0c-a5c9e50248eb.png","LQTY":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20241106/de6b3811-752d-46d7-9c77-4e2dc034304b.png","ID":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240423/519bf329-f3e9-4aa0-a810-8361b795a890.png","ARB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20230321/d33c0f1f-f989-4ec5-b4ce-9bbe82829d0a.png","RDNT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20230330/56cf1650-2746-404d-93c1-e8bef8820147.png","RDNTOLD":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20230330/08b522ac-8532-4e73-8844-24ce55350e8b.png","EDU":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20230421/bf251974-14f5-4bab-bfd8-277a19383701.png","WBETH":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20230427/59f88a2f-6656-4c37-836e-694e0c533c75.png","SUI":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250426/29b2a289-c671-4a28-ba59-4b57bb748900.jpg","PEPE":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240812/a7120d40-14bd-4332-80fd-cd483ffbe086.png","FLOKI":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250205/3665df05-f705-4200-904e-9558dad558cc.png","COMBO":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240812/62673a1e-a3ac-4610-bd05-bfd4c14fd185.png","NTRN":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240812/35c29767-0d64-4e1f-a6a4-15d066bdd109.png","ARBUSDCE":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20230613/92b6419d-58de-443e-b5c4-67e2038ecab2","TUSDOLD":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20230614/e727a7f0-e720-429d-978c-5a27491845a7","MAV":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240812/b6c43331-410a-442d-a38f-01e8a1223421.png","FDUSD":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20241014/ad54a5e1-156c-46c3-9359-cf95bfcf3346.png","PENDLE":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240812/e31a7ece-5df2-41f1-b6e8-7ca74f938d97.png","ARKM":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240812/0977f4ab-5955-4fdc-b67f-f05c26a0ade3.png","QUICKOLD":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20230724/3184a053-12bc-42ca-af97-303641282eea","WLD":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240812/5e63bd55-8a04-4666-baf8-84a5a7048c4c.png","GTQ":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20230727/b9ac1923-7720-459b-9256-1004c1adf3be.png","CYBER":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240517/65b57121-d030-4257-b839-e8434ce2ba82.png","SEI":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260521/1c762ad5-137f-48f8-b1cb-e5b39d0e0633.png","FIN":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20230814/4f3c9a35-a731-4e4d-b1fa-1d70d571aa58.png","AVAOLD":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20230828/1041ecc3-93b9-4e08-a29f-09780227ca67.png","AEUR":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20230906/3d050043-18d0-4a21-8007-e12e67a75320.png","ACHF":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20230906/44bb6a03-d5a3-4bf9-98ec-e1852b91334c.png","OPUSDCE":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20230913/f5fd699b-7bb6-401e-b1f8-919fe032a151.png","EURPS":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20230922/69d8672a-278c-4fd7-8e26-3f2ecb8e5460.png","ORDI":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20230926/e1520879-9cd8-4259-bb0b-ad1d19f2c4f4.png","BIFIBSCOLD":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20231023/d30f79ce-5290-4135-ad2b-df38fd44fc7c.png","MATICUSDCE":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20231023/8a6a868a-8a0a-4982-aa4a-26a8ba5a94f4.png","MEME":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20231027/1fe7a9d3-2f97-4a81-b6b0-51e9c7d1e6af.png","TIA":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20231031/d8bdcc47-6653-4e27-bd80-4a9a8921872c.png","BEAMX":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20231103/3ac6517b-db43-4c7c-9b64-8c9d449709f1.png","ZKUSDCE":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20231102/1fe80679-cec8-4af0-bcb5-4535defc14db.png","VIC":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20231120/e6784e99-a73d-4e3f-a5d3-1120485ab7f6.png","BLUR":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20231124/53b9cf27-aef9-4d70-a588-d2d2ae0eba3a.png","VANRY":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240812/62dd2e26-521c-4bd6-bc84-107c9b54e89d.png","JTO":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20231207/30e96b78-fd5c-4d4a-9b09-a6ad86702c63.png","ACE":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20231211/3e5b4f09-6276-4c0f-bf92-3f7de4020428.png","1000SATS":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250205/3cf37197-5859-4bae-be73-d9a0b41f39de.png","TON":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240913/20980f2b-3714-418d-a35b-07b98a70c0f7.png","BONK":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20231215/c82e3e80-e26e-4ccb-8f59-ff22b21c3cb7.png","AXL":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20231219/76222466-68ec-4dbd-8d7c-d159d6cb1a31.png","BWP":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20231222/20873b35-9e1c-4acd-88ab-c6334e4dfce3.png","GNF":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20231219/384162b9-a028-4e66-8b3d-eeafaddb5c28.png","NFP":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20231219/386c73af-7b2c-4608-ae2e-9d5ac62e9851.png","AI":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250205/a0308dbf-913f-4b5b-87bc-d8877d6c3c02.png","XAI":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250811/2dc72d9f-160d-4548-b97e-55df7edab873.jpg","CREO":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240111/9c05e4fd-79db-453e-8ee0-65ec8b31592d.png","MANTA":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240115/10e66475-7a42-4a81-8943-5afb1f61f538.png","METIS":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240311/37cecf66-50ec-4536-8e87-25dee04e97ed.png","ALT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240117/5b268e58-53f4-48cb-b78f-13b63be5543d.png","RONIN":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250205/36f0a60d-4e5c-44fc-aa02-c549b7aaa8ad.png","JUP":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240812/c284f43d-0e25-4da1-aaa2-23bfe791e121.png","PYTH":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240202/97ed56a6-7e6f-4fd4-a44e-395e8f3c0584.png","DYM":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240206/56a7a6e3-dae3-445f-bb81-23f220fba940.png","PIXEL":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240221/a400e124-6c71-4eb9-9aa0-a37b1fb7cbf3.png","STRK":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240220/55fcd8fb-bf2b-426b-9cb7-2a300868cce7.png","PORTAL":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240229/288d85a4-f96f-42f1-84b8-696bca5c2a09.png","PDA":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240812/70efb171-711e-4d42-b29c-e53a8574cd25.png","WIF":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240305/ca762203-3b9c-4315-a052-fca62900b68e.png","AEVO":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240311/5fb96541-a260-412d-85ab-b6dbed87bb01.png","ETHFI":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250205/06bd7f9f-c835-457e-a473-44f00f9dc546.png","AOA":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240315/2bcfc3d4-34a6-4632-8895-6c7483f96a3e.png","BOME":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240316/717f8be7-1ebb-46a6-884b-16eb0b0e48f9.png","ENA":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240329/2ec2f51d-813a-43da-8b1a-0d27b8ad744b.png","W":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240402/dc129753-47be-4b7b-a1c1-722948c20885.png","SAGA":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250205/f8b09cd9-7e62-4828-84bf-efb0df98c96b.png","TAO":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240405/e46210b3-26dd-4eeb-976c-c209a90c3613.png","TNSR":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250205/6db442c4-2cc1-4c9f-80a4-f630db19492d.png","OMNI":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240412/e407715b-c875-48f4-9626-df744491f6f7.png","MERL":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250702/c75a7af8-2e8b-40e1-9be1-eb35219b2015.png","BB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240425/27776dc0-2561-405a-b365-79ee16a930b2.png","REZ":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260910/d095051d-3b97-4ba6-b8d0-b9afc55992ce.png","NOT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240511/7e7d2a4f-18fe-4f43-bbff-ec0a4ddfb739.png","KOM":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240523/298a7d34-9de9-4e80-bbad-cb792eaacfe8.png","LISTA":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240524/ee977d5b-2fbb-4589-8856-8f5bdefd89eb.png","IO":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240812/d063c868-6765-40f7-8eba-433bd13dfa59.png","WRXOLD":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240611/36b36c9c-735b-41f2-937b-7db55db8cb9d.png","ZK":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240812/dd07668e-fab3-46ad-adf2-62df1c300708.png","ZRO":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240812/e95e5c1f-f407-4685-b040-e9adf6cdec23.png","BNFCR":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240625/75a145bf-fe5d-4086-a92f-ff95e34853a9.png","BLASTETH":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240627/1fa03ae4-97af-4891-97ab-73b87ce24ee6.png","ZMW":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240708/002bd2ac-80af-4a9d-b203-2bbde60522fd.png","VDAO":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240709/76589b79-72ed-42e9-a4b3-ad340f42a59a.png","G":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240812/6421504a-eb28-4931-984c-0166ef171346.png","BANANA":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240718/eda12d5a-d135-4d90-b6f2-3bc8ffe3d409.png","RENDER":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240723/686b322a-b63a-4231-910a-eeab1465b358.png","KLY":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240723/cfd26626-9590-4ab9-8df4-54f9d18b995c.png","SLF":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240829/431deeab-5934-40eb-bc58-2d94ecb5ec16.png","DOGS":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240821/2e948a93-a01a-43c9-a7df-367451026854.png","EURI":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240826/6193b3d3-bd09-40a2-b54a-a241fa99563a.png","ONDO":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250515/3abb7d89-0fac-43ef-8be4-a95c19dd5653.png","BNSOL":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240828/7240a723-d0c5-48dd-873d-0638cf8d15eb.png","USCX":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240903/911e8a75-f1a1-4fa9-841e-aaa603168ff0.png","LUMIA":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250205/9c66b2a0-9b26-41ac-b88f-a8c6a8263f76.png","POL":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240909/bb09660d-a1cb-496e-8a9b-92db30904156.png","HMSTR":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240926/8780da90-2a87-4f59-8839-d77c99dcf0cf.png","CATI":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240925/436053ad-bd56-490b-aacc-bd15be9186e3.png","NEIRO":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240916/0d983347-fb26-4a39-835f-ed52fa23f003.png","TURBO":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240916/71f8e087-5da6-4ead-8949-334fb0fadd30.png","1MBABYDOGE":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240916/ac34b858-aa93-47fc-95d2-4c32a4e93ac2.png","EIGEN":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240930/d12b2f3a-3187-4c78-ae94-338dda0533bd.png","SCR":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20241009/76c847ec-bb01-4e67-ae19-674caf3dc799.png","BDT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250513/0712329b-a4d5-4e96-a81f-53e23774d9b2.png","ZENT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20241028/bbfa7df4-33c5-4a04-ab89-da9c2be40cc6.png","BFUSD":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250924/43e72df9-3452-4c64-8e52-3887f004b49c.png","1000PEPPER":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20241101/428f177e-83f1-42ca-ba03-32aae0efa105.png","KAIA":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20241030/24e1f60c-7cd4-44ee-9e82-14e50171e5d4.png","CETUS":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20241106/c96ba12f-7a70-4155-b6dc-1cbcdc7a09cd.png","PNUT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20241223/08cfd585-774b-41d1-ac84-c734d9f294d5.png","ACT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20241111/17684754-d5ff-44df-99c2-64b65afd7e63.png","ATH":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20241112/db5521be-554e-4401-887d-00cd46524e8d.jpg","USUAL":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20241114/594f26a8-1328-4ea7-ac54-1a75a22d31db.png","THE":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20241126/5649a22b-d487-4402-a2db-c5b23122b221.png","KYD":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20241206/07158720-4b98-4ff8-8de0-d609883f4def.png","RWF":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20241206/9c881083-7f74-4139-9d89-bda2d3195c87.png","ACX":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20241206/1db171d5-18b8-4d12-9695-4ca10beddc14.png","ORCA":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20241206/109144b0-b969-4595-b4ff-b908cb7173a9.png","HNL":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20241206/894add8c-14ec-4c8c-801e-9b81b882b6ce.png","NIO":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20241206/952732b7-ff0f-43ec-bbe7-ebda7db7612c.png","MOVE":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20241209/ca412c98-ca05-459b-b5e4-bd9c9390f3f3.png","ME":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20241212/08b96d89-de22-464a-8d96-cf6a5a7e26aa.jpg","VANA":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260424/95845911-5a4d-48fd-865a-766f802633c3.png","VELODROME":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20241213/02067ba5-dbc2-42c2-94e8-753e82b4c746.png","MONKY":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20241219/1f0cd41e-e782-4b9b-a748-d1b8128e8782.png","PENGU":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20241216/bc24be66-84af-4277-b8fe-528bc821c20c.png","1000CAT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20241216/4eb3b103-b10f-4290-a496-9ed97644c17c.png","BIO":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20241223/4ee17e31-feca-455b-a3d9-fb6e26e9deaa.png","MUR":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20241222/715825fc-255c-438d-b4ce-f6b1766c7c5e.png","LSL":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20241222/1cffdc8b-4d12-416e-a480-735583e0146d.png","SOLV":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250103/aae08194-ba1d-49fd-8466-b3fb930c9a1f.png","D":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250108/e021b2e0-339d-40b0-a863-02578a5aaf1b.jpeg","S":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250109/232328cc-6176-431a-8ba0-67e8885d3809.png","AIXBT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250110/abef298e-9d78-4573-aa49-0d649855e99e.png","CGPT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250110/2e4bc144-75c6-4421-bb9e-05ad979bb0b3.png","COOKIE":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250110/b1d0f7e3-b61a-433b-9c64-375af94a2c00.png","SOS":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250113/9b9a906a-8c9e-45d4-8093-3fc499138d9e.png","VIRTUAL":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250116/3a8d3ce6-39e8-47d1-a5b9-39a2a7ac6fa3.png","TRUMP":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250119/c3b580a8-66a1-4887-b464-f25e22ec6650.png","ANIME":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250122/34059875-d0a5-4216-ae38-eb02b8e740f6.png","BERA":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250204/4542b6e1-e8de-4c26-885b-afa9c94fc1ea.png","BTCX":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250726/8e81e2ad-5a5b-468b-b8f4-4baa3163f2a0.png","HEI":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250213/b58b4b52-8cc7-47ad-afe5-732baf9cd251.png","TST":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250209/3d65302e-8296-4830-9f40-411c73a4570f.png","1000CHEEMS":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250209/875e65eb-bd42-4430-8362-0ff6b4d35781.png","LAYER":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250211/6eedd01d-9b34-45b5-bf88-60c5738ebe17.png","CARV":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250213/f6c87124-e223-4bb0-98b3-65d05d41e5ca.png","KAITO":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250219/5f08dfc2-16a1-49c4-a59b-233f3f27c06d.png","NIL":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250224/504688d6-5c4c-4a67-a6d5-1e9fcd08e28f.png","SKYA":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250225/0100dfc3-d1a5-4946-94fc-c6c04c12685c.png","RED":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250225/ef913d47-77ac-4544-9a92-28d669bcc704.png","SHELL":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250430/6e32b47c-824b-4092-b9f0-505ece9e9f40.jpeg","FARTCOIN":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250227/965fbc74-a3c0-4c4c-b8a1-3c68c62b9255.png","GPS":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250304/bc0e89b2-f5c6-442a-8800-2673ab917b02.png","XUSD":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250306/a39b505a-22e2-450e-a8e9-7522a2bab938.png","EPIC":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260310/b5ac3299-7140-4d52-a97d-71b6ec8b8daa.png","FORM":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250320/a3d57e5d-3a9b-4e01-8179-69fa887b96e9.png","BMT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250318/100f8e60-c7f9-4e29-93ac-8b1eeb8f92d9.png","GUN":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250505/0aec0e5b-eb76-4b20-a810-406c00af39d1.png","PARTI":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250324/0b93c129-a18f-4820-8d3d-6fa2742e8dda.png","MUBARAK":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250327/0913eea0-4ebf-4a21-904e-6261141fa51b.png","BANANAS31":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250327/c66cc7c4-e2fc-4d96-960e-8e3027ddd7ad.png","TUT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250327/a86cfa26-67fe-417a-ac4a-ebf30ceabbdb.png","BROCCOLI714":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250327/19199629-9ee8-41fd-82a9-551d5b5690af.png","KERNEL":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250401/811c362e-e863-4960-a47b-2b9dc2c8dc1e.png","BABY":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250409/0a706316-b77e-4d64-baef-42d8a611782f.png","SLE":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250409/8b1339fc-cebf-46e2-a420-6666860b6252.png","INIT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250418/f5aee34b-6452-49df-84c9-544027bccbe3.png","WCT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250410/9b5eef31-fe86-40da-8eb1-4e27a3236dbf.png","BIGTIME":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250411/1aaf52b4-d65f-419b-8efb-b23a0ed3dc55.png","PLUME":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20261023/973729c3-2ff2-420c-b10f-6d9d09cd0bf4.png","MORPHO":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20251003/c5a6130c-fbc5-4508-9a3a-65501e8ea84a.png","SOPH":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250528/2721b0f8-1535-42ed-80a5-4032daf82af5.png","HYPER":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250421/fcb4368a-265f-43f8-a234-d17d3e33ec67.png","SIGN":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250425/b1ea90f3-860c-4528-b68d-5df25e21d4e3.png","MILK":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250429/04a41fcb-c364-4118-b807-abb09549a5aa.png","STO":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250502/e64b4f86-5a09-4573-b68b-7af547762b8c.png","SXT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250505/9234564c-948e-4d26-b270-3aeaae66cd3f.png","SYRUP":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250522/88214e91-aab5-4c80-9460-a5cddf3c2e95.png","KMNO":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250515/32db5f83-79fc-4fa3-a654-a36b73f8c62e.png","USD1":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250610/76797eac-19c6-4e63-9b1c-9494e07e616f.png","NXPC":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250515/023f778a-1ff8-40c4-af15-c99d9f4aae53.png","AWE":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250516/45b017d4-bd0b-4248-bdbd-9749bcd222c9.png","DOOD":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250516/b0c70e4f-a162-4fd5-b3a7-ff07f9020aa3.png","SNS":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250516/bd3fc681-a0df-4526-a7fc-7babee770df2.png","HTX":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250520/ca522076-e06b-49a6-8919-d4d340fa7edb.png","HAEDAL":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250521/40f711e3-1c51-4000-bbc4-70489278008b.png","HUMA":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250522/4e324a81-0373-4d96-ad65-a2d1cec2cf46.png","A":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250526/096003f9-3b66-4add-b0c7-2ec27e14948b.png","RESOLV":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250611/cdd30bc6-e6c6-4cc4-b91b-39ac8170e2db.png","IXFI":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250611/f600190a-9d94-4c46-88dc-aeeda9c3302d.png","HOME":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250612/45fcd40f-4c89-42d8-8235-8b12167950b5.png","SPK":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250616/22071ac6-bc75-48e9-85b8-7d90582c1342.png","SPX":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250620/fc21800e-58a1-4b51-ae67-0ddeea2adac5.png","MOODENG":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250620/b5b4ed06-4a05-4b58-9f70-c9db0a0655e0.png","POPCAT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250620/55dac27e-f37a-4c18-916e-ff13e339e268.png","MEW":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250620/505c3cd1-0c4c-428f-a3d2-285da6260467.png","GOAT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250620/8e84c536-d17e-48bb-bd6d-acbf0a5b2c21.png","ALCH":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250623/91e076ae-7af9-4185-a47c-45ba141860df.png","NEWT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250623/233935a2-e2b0-45b7-96cb-3cfb1c3fa5d0.png","SAHARA":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250624/f1ffc7d4-fc4a-42a7-b494-efd988aa55b1.png","JELLYJELLY":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250625/b0a60022-1618-439a-bd2b-2700a46850e9.png","GRASS":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250630/1cf0af60-c688-4c97-830c-c6f26cd32f27.png","RWA":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250702/4aaeb393-2fd9-4778-80ab-3076b1466726.png","SKYAI":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250702/aa944431-aea6-41ff-bfed-73a23dd3d75e.png","FAIR3":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250702/66ee75b7-51e6-461b-a974-5e4b9c34cc2f.png","AITECH":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250702/fee95e0e-c1b3-470c-8586-80f3ceba69fb.png","MYX":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250702/35336dcc-0d21-47c1-9822-791175697ab3.png","KOGE":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250702/11c2cbb6-690d-468e-a7c1-8edc5db0618f.png","SOON":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250702/67f28db2-8069-4b05-bf63-7e71e65b57a6.png","LA":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250709/7b127195-059f-4226-b011-5df8d0762e4f.png","CUSDOX":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250726/ee8a8f7d-252f-4ee5-821b-7a5ccca8917c.png","USYCX":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250726/381d3dc7-41c1-4d66-b6d0-f3c5499662f2.png","ERA":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250716/63cbc507-41ad-41a4-907d-b6ba909dc636.png","RWUSD":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250717/ebd673d1-efeb-4f49-9111-bd4c173f2990.png","C":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250718/e033419e-9eb6-41d4-a6ee-d0b620bd4ff9.png","SKYCOIN":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250721/01d29362-771d-4960-9a25-879cb51897b5.png","A2Z":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250808/c75759bd-35fe-4ef9-b730-76b3a0f04093.png","SOMI":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260505/e48f2978-df85-4736-b433-66f7fa2c0775.png","TREE":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250728/01ec92aa-7045-4a1f-893c-5bf015d5cf53.png","ZKJ":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250729/ed05e6e9-4f37-4fb4-90ec-4f5d232791e8.png","BR":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250729/eeacbbf3-fdde-4094-a0fe-a9eefa8f414e.png","BROCCOLIF2B":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250729/27d3453e-c021-428d-b806-00999ff20fbe.png","USDTX":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250731/96a249dd-5c8c-4aab-acfc-1e4101de9221.png","USDCX":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250731/a72a50d2-fee4-43dd-b01f-fed6520381fa.png","ETHX":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250731/1e0899fc-ed54-42e8-be8f-67e5df12dcc3.png","TOWNS":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250804/ec39c1c3-721c-45da-98e6-cb6b6effc350.png","PROVE":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250805/11ea7dc3-2b43-48ee-a7c3-87fb7b269bc6.png","MITO":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250821/0fc2dbf2-7a89-4abf-a8d5-d999bd6333fb.png","DOLO":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250827/4f8d27c6-b4fd-4227-9606-09882399b5dc.png","WLFI":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250901/f268a964-ba1a-4ac2-9ec0-6997ae9ca9e9.png","NODE":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250905/fb3cc9a8-612a-4c4e-862a-d2c034ced526.png","OPEN":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250905/e4bcb6e9-7714-4c5a-9523-d24928a6c768.png","LINEA":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250908/ab0d2d51-d6e5-4a05-837a-2bba2f108dfb.png","LINEAETH":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250908/48cc2952-083e-40ce-832d-13a75b237d5c.png","USDE":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250909/3ebae70f-2547-4f77-b35e-f8de920a0e02.png","HOLO":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250911/533be9f1-3ebe-4dc9-bf35-66d84c747fdc.png","PUMP":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250911/e4f746bf-8caa-469b-a56d-4038ddd0c109.png","ZKC":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250912/09b822fc-b32f-4b73-9575-41ab155eb4dc.png","AVNT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250915/924197e7-2125-447b-acd3-878036eed703.png","BARD":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250917/15b2cbfa-fa3f-4e3b-a509-5b64019d33ad.png","DRX":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250919/7ba660fc-0a8a-4e2e-8b32-c35ecedde2ed.png","0G":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250921/137e9686-843c-469b-a8ba-df3b5fb6e968.png","HEMI":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250923/7d5fe681-3046-4349-bad1-c524e84d4f1d.png","ASTER":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20251006/5dc769cc-c302-4e3e-a5d4-fe5199f1cb7e.png","XPL":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250924/4432fa9b-6c36-44c5-9a0c-3b54cc96e2cf.png","NOM":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260330/c661c303-e7c1-4fa0-a181-3f35466881e0.png","MIRA":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250925/6eebc31d-55f1-4a0b-82d5-0ff0791bb9e3.png","FF":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250926/5eb37434-0047-4e99-a219-e0b978448a0d.png","EDEN":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250930/d5d92071-e7eb-4dc0-94bf-159769f67790.png","2Z":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20251002/509252d2-1c2a-48a4-ac78-2fa397f30322.png","WAL":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260224/38719179-54f1-4eb9-ac92-b0ce48a05d5b.png","MON":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20261202/9821aec7-d9e4-4f69-89ce-2c41ab191f8f.png","HEMIETH":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20251010/9d1b78bd-84e9-46d6-ac17-73cbff71be17.png","EUL":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20251013/17ef1a91-3084-4bc7-8f53-00333bf25d88.png","ENSO":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20251014/9258e19b-b163-45ac-8dbc-1ea640e11b00.png","YB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20251014/bb5ddb3f-730a-408c-aedf-b572a73cd509.png","ZBT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20251017/90e94da1-e088-47f1-a1ba-b13b8aa5c68a.png","TURTLE":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20251027/dd6b8c73-c201-4ba0-9ff2-c0cf19a17783.png","GIGGLE":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20251025/19ec102e-b7ba-42ec-8c66-38a27c74970e.png","F":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20251025/d4892727-daa1-43be-a34e-03486f9d060e.png","ALLO":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20251027/082322e0-1fde-4645-8b02-36eab23f6d5b.png","APEOLD":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20251030/c9ac0141-1144-4648-983e-7b3a8baa44cb.png","KITE":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20251102/ecefa373-da7d-441e-b4db-e63fe4eaba01.png","MMT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20251103/6abb32d0-aab0-41b1-a503-737910a0408e.png","BUIDLX":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20251104/bd88654c-067d-4bdf-90f7-f7a556aad54d.png","SAPIEN":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20251106/e7ff3ae3-36c0-4e56-9801-d683c53137cb.png","BANK":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20251113/35ce0395-0c9e-449d-9d98-7d7a0188e4ac.png","MET":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20251113/35fcc6e1-7289-40b5-877e-483ff3eb68ee.png","AT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20251127/01eacb2c-3d1f-43b3-9c1f-0704536e48ea.png","NIGHT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260128/4da4d8b7-2cd2-42f0-a130-098d6f520d57.png","KGST":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20251222/b7cce72f-73fd-47e8-aaab-fca0006d7288.png","FRAX":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260114/22d4184e-c974-4b4f-aef4-19d79bfff6f8.png","BREV":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260324/d2486ab2-5521-460b-a811-aea4e1940b6f.png","MEGAETH":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260501/93a3648f-8dd7-4d87-9c3f-9c2ab823dc6a.png","MEGA":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260501/8999daed-281a-4ba8-b291-7dcf9f50b474.jpeg","ZKP":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260107/6b7866e9-150c-4f8a-8ac8-9ab5ae5db809.png","FOGO":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260112/e1fedf49-d4e3-4e62-8794-8ec3dd6064d8.png","U":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260112/f65d34cb-fb83-4736-bf68-38836164df24.png","IBENJIX":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260115/dce5dcaf-7977-4eac-a1f9-02304083fa49.png","GBPPS":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260115/07be47f4-241b-4e2d-ac4b-e9b3ea4eb491.png","RLUSD":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260121/75a0b9b4-1f9b-4e89-8b77-9ef94251e093.png","SENT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260122/74c332aa-ca52-4968-99d2-220ac77da1f8.png","ZAMA":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260202/bc97b1cd-bd31-4980-a9a3-9a34349b63b7.png","ESP":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260212/5cba848a-d675-450d-9a91-6e29ee45cd1b.png","KAT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260313/9bd0c4fb-83ee-4592-ac4a-b483ed2637fb.png","MANTRA":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260223/ae6a629d-9df9-489f-a136-722833e0a7b5.png","OPN":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260302/6f8c2bfb-9a6a-4323-a5ba-6101399dfba7.png","ROBO":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260304/18bfbdc8-a249-40dd-a351-4feba0700651.png","CFG":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260316/55d8deee-e7bd-4114-b650-d8d66abb894c.png","XAUT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260326/95524eaf-76d3-4928-baab-1c87147e7c79.png","USDS":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260327/2a9e4641-f4c7-4ebc-82d9-461b708f36e9.png","XMN":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260410/d93580c2-0fbb-44a9-a53f-f5576503745c.png","CHIP":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20261106/23d90bb7-a58e-4340-affe-3f7a785c533e.png","BTCY":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260707/ab826b12-a737-423d-8d68-1b421fb38124.png","AIGENSYN":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20261208/30badee7-8a6e-4cf4-9ae8-54d4ac3a32a6.jpg","ACMOLD":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260511/eae76db1-9c12-4948-8fea-ad4f6a0c76fa.png","ATMOLD":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260511/7171656b-09b6-4995-9e57-da234777987c.png","CITYOLD":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260511/5ae2f728-8e3e-46af-8561-b819cb32ffd5.png","OGOLD":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260511/a6120510-7c0b-4826-8250-c731506b4229.png","ASROLD":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260511/b140a25b-7730-4a87-ab91-e5ba01b9111d.png","BAROLD":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260511/f6c80581-38fb-4250-80a4-9fa8b8443a03.png","JUVOLD":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260511/c3879bc6-1c05-4736-a9e4-75eba678ee89.png","PSGOLD":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260511/f1b47991-1b0a-4253-80f3-d47e49267d72.png","GENIUS":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260522/57c77c92-0fc6-444c-9651-c6413f6e1527.png","OPG":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260522/16e127f4-f4f5-437b-bf9f-a3a3bfa13792.png","TEST1B":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260606/70cc1654-62c6-4fc9-965e-9525d90580c3.png","TSLAB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260609/140cfbca-4de9-47ac-93e8-88868f63d600.png","NVDAB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260609/1a7dd0c6-e431-4ef3-a19f-4f9b8940712e.png","SNDKB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260609/435b9745-9714-495c-9db9-ab15bffb0667.png","MUB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260609/3cd64427-39e0-4c46-9304-9bfe37414993.png","CRCLB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260609/3eb2b5b9-22ab-4951-a1dc-55ce15cd6e52.png","SPCXB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260611/7e8ad4e1-b452-4eca-b533-ef150ba92e0e.png","RE":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260618/f0a4eb60-2458-4550-890a-887eaaee22b7.png","AMDB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260622/6b1bf5e9-09bb-4e67-a806-96b28ab3477f.png","INTCB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260622/1d64fbff-07af-4b57-8cbe-7f716f66247b.png","MSTRB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260622/98cf316a-ee4c-432b-adba-198f6814ad18.png","EWYB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20261118/5fd818ac-6614-4c17-891c-4e2bdefc8607.png","MSFTB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260628/69665bdf-8c09-4c3e-a765-39fa18cee172.png","QQQB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260628/35109755-aa9d-4c0b-95a9-bdbd37e7f482.png","METAB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260628/5b4a4309-c178-48ca-b03f-8436ff2c793e.png","LITEB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260628/dd998e0f-bab1-4be8-bba1-4c6aa10e21cf.png","PLTRB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260628/3d96f3e2-90e7-4480-b962-237afaf71748.png","CNGN":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260629/ecac4175-dad1-4023-b299-a2029d1fe632.png","TGBP":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260629/d6546f18-8946-4e1e-ba86-9baeeb084f72.png","GRAM":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260629/fa322105-372f-434a-97c8-982cac3f8583.png","GOOGLB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260705/60011c61-52f9-44c8-9d66-006cde36ad04.png","QCOMB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260705/d0d0d38c-98e9-49be-bce9-a1ed4c6b1e0c.png","COINB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260705/3b89a393-9435-49cb-afa3-506e4a74a27f.png","SPYB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260705/d66c1fa5-6f16-4aae-9d5c-d35f79b430ef.png","WDCB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260705/8b249c71-0c6b-48be-92dc-c45c1056658d.png","GLWB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260705/b97b0d4c-d2e3-4cc8-847b-0e1110850fe7.png","NBISB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260705/7ded22a8-7feb-4494-9f06-a323c56818b3.png","SOXLB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260705/a123cf2e-5e04-417f-8ee7-3ccaf386bcb0.png","DRAMB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260705/12c068a5-dd3e-4fe1-82dc-1586f80319b7.png","CBRSB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260705/9b185ecc-c7c0-43d9-86b0-bcccb944665c.png","SKHYB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260705/d76160d6-bf62-4854-a2a5-c8ceacdb7666.png","ARMB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260712/718e3564-9d7c-4c57-8b18-6770886aeca9.png","AAOIB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260712/d6ddd82c-55f2-483f-b49b-b47960c103b8.png","IBMB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260712/ec8c50c1-cdb8-4713-8cbb-0747afe24df6.png","RKLBB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260712/4f110a85-4b12-422f-bc98-48e758c89454.png","NOKB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260712/be103ba3-6613-4170-8e72-776c1da7ddae.png","TSMB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260712/6d81e2ac-aff3-476d-9813-5c0c77095690.png","BABAB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260712/9125f748-bf0f-42f5-906e-fa4ff61103b3.png","AVGOB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260712/4db2b863-c33f-4b93-ac51-6afff33c4e84.png","MRVLB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260712/d43fbf43-983e-45ed-92b7-004e9afe99b3.png","HOODB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260712/4f5a1691-3856-4ef5-abac-bceeff00c6a5.png","AERO":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260717/01b20a09-0ad0-4103-836f-0814e4ed5330.png","MVLLB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260719/ae224a86-e348-4275-af9b-0caef070cadb.png","KORUB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260719/fe6b8338-2594-4582-a78c-26d54b1c0e88.png","AXTIB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260719/67a729ec-e6e9-496e-a2d8-45d5a4f28d73.png","CRWVB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260719/bfeaaf63-9123-4578-918f-dfbc8f5e8fc8.png","MUUB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260719/0495c22e-ea5e-4222-861d-0ee7ea31812d.png","SNXXB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260719/e32472b7-af08-4ef5-bb2c-b36ee0036a79.png","INTWB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260719/8ba02fbd-8cc9-4ab9-ba1d-83c41793a2ea.png","TQQQB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260719/18a1e0c7-baff-4486-aec4-d69ca816b0b1.png","QNTB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260719/5be806e3-a2bd-45fd-85fe-ccfa06e08c3d.png","ORCLB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260719/a8bbb4c9-9c5b-43eb-b24b-b28fbd917185.png","AAPLB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260727/8f4cd76d-33b6-4041-8c6e-6ed42372a773.png","BEB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260727/a8c8fc58-0513-4b06-9cda-792efd1d61ae.png","AMZNB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260727/6ba2e54d-865c-48fd-bc04-4f87d575e1c3.png","SOXSB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260727/1764ec7d-28cc-485d-b547-72964c656b66.png","DELLB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260727/78ab4b2b-98a2-437c-8655-52183064e14e.png","FLNCB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260727/517f90fc-5fbe-4233-80d8-e02697eda3da.png","AMATB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260727/6a0aee15-35b1-4576-93fd-2319b54fbeb6.png","PYPLB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260728/91e96fcf-34bc-40a3-9572-7dcdb81a861c.png","GSB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260727/ee4476f0-87f5-4e57-a267-f954ed11dbb9.png","SMHB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260727/0f68a368-2607-4864-bb0a-a006d402a03b.png","ALABB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260805/25280065-0046-4bd2-a625-da6f3d6ce4bd.png","USARB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260805/fd3abfc7-4b05-4237-a017-328a7029a527.png","CRDOB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260805/60505876-c8aa-4383-a1dd-9e1958af893d.png","COHRB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260805/9f9c06e4-7a05-481d-ba3e-0e4d2b5796ba.png","ASTSB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260805/07431d2b-e4c3-4e61-86a0-36a04171cbe4.png","NFLXB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260805/ef27891b-8dd6-4480-b04d-46f27a1c19bc.png","ASMLB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260805/975e36e7-53b7-43c4-8357-de5f24d28927.png","IRENB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260805/9d75f444-60e3-412d-a4d6-3bf6a03fbce1.png","SMCIB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260805/afab0a13-a13b-4929-b769-c2b77207c69d.png","BMNRB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260805/d234d4ce-107a-4efb-98b3-daf2e6e46ef9.png","TSLAONETH":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260813/46438f55-807c-4cd3-9235-d184ffffff90.png","CRCLONETH":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260813/6362faed-541f-4bcf-8d36-7a71c84cbf7f.png","COINONETH":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260813/c9523baf-6db8-4453-af55-32d0e91f041a.png","MSTRONETH":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260813/29b7cb9c-0198-429c-8b04-9244badde73f.png","TSLAONBSC":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260813/794d4bfc-fda7-47ab-851d-617ecafe8fab.png","CRCLONBSC":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260813/0782f2e7-4d5c-4bbf-8efe-360bd3e23432.png","COINONBSC":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260813/1eaf6afd-9398-4d33-b2bb-c578adfba809.png","MSTRONBSC":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260813/91d3f8ae-1d03-484d-a10d-8bfb670a1737.png","SPCXONBSC":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260807/cef0fdbf-638c-4d3a-be1f-61cf04ef7bd1.png","GMEB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260810/066cca13-5725-407a-9cf6-84ff54a5fa8e.png","DJTB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260823/d8a96d89-6c76-422a-b387-5e199608542a.png","CRWDB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260901/c40895da-dd6a-493f-89b7-c325f9eea3c4.png","STXB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260901/a3d0cebd-e130-4bb2-a869-08c6276c99aa.png","SQQQB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260831/3b0c9b67-363a-42fc-86b6-ddbbed8289fa.png","MRNAB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260901/1f7667a2-eabb-4527-afa0-571845a19478.png","COINX":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260903/22525e2c-e149-4259-ba09-0b9ed9e06b32.png","MSTRX":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260903/a2faa765-a1d6-41b2-9f72-07592f4b24e8.png","TSLAX":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260903/9f602beb-3650-40c5-99eb-4f047127cfcf.png","CRCLX":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260903/1c6f02db-9802-4a7a-bcad-724f8e42784c.png","MARSCOIN":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260904/69f563a0-1407-457c-8888-647ca9a0dae7.png","HIMSB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260907/3f51d006-1b76-4ecd-9a79-b2b291c24c08.png","CRMB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260907/4069c84e-c5dc-4621-977e-875e48e7c975.png","ROBINETH":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260907/dc5f21c4-aeab-48f9-9bdc-02a4502f0377.png","OPUSDTE":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260911/461721a1-8b93-4081-a9f8-814b9a49b63c.png","BNCB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20261022/7c352593-9589-48a1-85f2-fd3a6fe72401.png","GPROB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260915/d7d433b8-110b-4de3-859d-be1832b303e7.png","RDDTB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260915/643b88cf-0bb2-4c65-a62e-2de246e958cd.png","CYPHB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260922/39fa1873-5d84-4897-ae15-e327421d9b53.png","AMCB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260922/0adcbd80-dae2-4b1d-8bd9-8ea6a8fb211d.png","AGPUB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260922/6fb302d9-2753-4a71-a473-7cffb4d62e7e.png","HYPE":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260924/e525c247-9348-4ff3-bb85-7bf5c6e9d515.png","ZMB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260930/836f2824-b94e-46f7-91a5-5aee3934c807.png","HPEB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260930/12246062-ef21-4935-bbfa-14cae8d364e6.png","ADBEB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260930/8e52d2fa-b1a0-4843-b93a-deff56aec8f7.png","SHAZB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260930/564d8acc-385a-4300-87a4-a27c3bbed411.png","FWDIB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260930/b8603c53-4ba1-4d75-a556-d7e69ae4ebf3.png","PDDB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260930/76c71254-5034-4e69-be81-9831cf74b980.png","WENB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260930/6a24ac03-f938-4e7f-9d27-46a9e5d4f55a.png","SECZB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20261006/126dbb30-ae44-4e7d-b111-4e9817375d57.png","USDEB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20261006/a5bcd2e1-17ca-44e9-8611-416319279f86.png","JPMB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20261006/8931a5ad-a0fe-48b3-8f4d-bbd94128cf0e.png","LLYB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20261006/abbba11a-7610-4df9-9cff-387442ce3136.png","MDBB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20261013/4d201fdc-4036-40c2-8410-f3d701eb290b.png","BBB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20261013/24f1da44-e52e-46c5-9aff-a82489666e09.png","PENGB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20261013/ae0aeaff-3378-457b-825a-88785ced47f9.png","UVXYB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20261013/9d007d75-a2d5-4fe3-aa33-9bfd1b7149a6.png","KSTRB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20261019/b7671c4f-9d23-4292-a36c-5145011bb365.png","BOTB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20261019/e252fdfe-e467-4256-9903-4d20ef7921a3.png","TMFB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20261021/37456e89-da08-4b00-9302-84a3a738612f.png","VSTB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20261019/ef502e3e-40c0-4fd9-a2bd-e2dc420f019d.png","BRKBB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20261019/44682b76-5f7b-4291-874a-62db00488de5.png","UX":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20261026/cf1d5ec2-cf14-472e-ba66-fff47071d59a.png","NEARX":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20261026/a30c393a-3258-4a60-964d-aa4078017f21.png","BSPB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20261026/cec4c250-7da6-4d94-aaa6-e21fef814607.png","SKDDB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20261028/4290e3dc-7a95-4470-8fbb-ae21399d5c96.png","SKUUB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20261028/91613027-13f5-493a-a1a8-3aadfeb20ea8.png","GEVB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20261026/dfe1022e-b8e2-425d-b6f0-58b55cb1e5da.png","APPB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20261026/faec8c58-9969-4927-b0f4-7681c8bda00b.png","PREDICT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20261029/6fb263c1-7e28-47e8-958a-5b1d2969374c.png","TEST3B":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20261124/01cb7b90-5d24-418f-9123-4c03933fcb66.png","EWZSB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20261117/75e91f91-9883-43b9-b3f1-df5184b93bd3.png","NUB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20261116/65d2f847-398c-46fb-a252-9b4b6a4e4d52.png","MELIB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20261117/d3ce9e88-93d5-4b2d-8dfc-9b2848bc252e.png","EWTB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20261118/8d0b982d-3f3a-40d5-b74d-09cd0347f736.png","EWJB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20261118/92ef18c6-9e0e-494e-a438-ab4b18eb6850.png","IWMB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20261118/f615212b-5cf2-454c-8e4d-88fd1913703c.png","EWZB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20261117/a66f0fc9-c745-4368-9918-e80862c6c5f3.png","ANTB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20261117/b5d05382-daa3-4fdf-9318-328229c22856.png","AEROOLD":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20261117/db3e243a-1101-4b8d-a23e-6b5ff503026a.jpeg","ANTX":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20261119/74d40579-1ff7-400f-9420-2fcd7305555d.png","FRHCB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20261124/2f5e49e0-d2b9-48b6-8a25-5cb90f5b2b6f.png","IGVB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20261124/e2b7b6a7-8b28-409c-9b90-c7ff881f3d64.png","SOXXB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20261124/3ae398d9-295e-4d73-b9ac-286e845b676e.png","ARTYB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20261124/2ba65d60-8d60-4c43-a667-bea25aeb61e0.png","IBITB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20261124/fa92b19c-51ae-4be6-af18-a218d4318c47.png","TTWOB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20261124/5bce5b57-094c-4502-9a38-aabccfc19266.png","TENCENTB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20261130/19dd9c54-9a9f-4253-94c1-db32130e4247.png","MINIMAXB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20261130/e3c2c281-e826-4f0e-96e3-ab6872e8f562.png","ZHIPUB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20261130/d5c409b5-efd2-4b5f-84df-cd1dd52333ae.png","0GOLD":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20261130/4d791a8b-0bf1-4930-b455-8a215abfbd43.png","COSTB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20261207/b7a14693-5e20-4c88-a8a7-9129f97191bf.png","XIAOMIB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20261207/d0fa3ee4-ec6b-4701-94a3-8745770c527a.png","ZHONGJIB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20261207/6b25218c-c18d-4786-a66b-dc67b9dc1ffd.png","ACEOLD":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20261207/da3b10c6-5d4f-4ba7-bf66-c59e2c442ee9.png","BTC":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201110/87496d50-2408-43e1-ad4c-78b47b448a6a.png","FTM":"https://bin.bnbstatic.com/images/20191211/94650447-45c9-417d-be69-e74073fcc149.png","NEO":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201110/88cf746f-31d3-469f-a499-31f7cf20b2cd.png","ETH":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201110/3a8c9fe6-2a76-4ace-aa07-415d994de6f0.png","LTC":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201110/359ca651-a084-4010-92d8-4eaff96e6384.png","QTUM":"https://bin.bnbstatic.com/images/20191212/aaf3b2ce-9598-4309-845c-15705bab2e8f.png","QI":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220126/ba13379c-0cf9-484c-9b89-c3a356d74d39.png","EOS":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201110/09f93059-fe85-42cc-96b7-603ef6da07c6.png","SNT":"https://bin.bnbstatic.com/images/20191212/15362c95-01f4-4f97-a0f4-3ad5bc7c83d8.png","BNT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250205/506841b2-a778-439b-8e71-a868c4410005.png","GAS":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220329/2f072c6c-ff20-4e1f-8e48-799254514b70.png","BTM":"https://bin.bnbstatic.com/images/20191211/e9ba9692-f316-4fd8-8f7b-a8278ddc29f7.png","USDT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240508/6180cdb6-8480-4a3c-a8a9-8a193a89fc5e.png","HCC":"https://bin.bnbstatic.com/images/20191211/3c1bc219-793d-4859-8e0e-5f4270c2130d.png","OAX":"https://bin.bnbstatic.com/images/20191212/6bacc541-e8cf-44f5-9b8f-43f3a4e1531d.png","DNT":"https://bin.bnbstatic.com/images/20191211/d03f3655-0b0c-45ba-97b4-63c041805d2a.png","MCO":"https://bin.bnbstatic.com/images/20191211/79d8f66b-dca6-43d7-b841-62ce2e010f0b.png","ICN":"https://bin.bnbstatic.com/images/20191211/d7cfa3f3-752c-402a-8774-3d9bba621f81.png","ZRX":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220920/dc8e88ba-fd8c-464a-a2f0-87e72889deac.png","OMG":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201221/e1a326dd-7108-410a-a7a2-4c68e1c1c5ac.png","WTC":"https://bin.bnbstatic.com/images/20191212/e632acdf-5f2c-4cde-8495-89d65e47db14.png","LRC":"https://bin.bnbstatic.com/images/20191211/73d7ee31-05ca-4297-8c93-4c310350f335.png","LLT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220920/5570ff41-4268-43d3-a6fc-84a11ab8f302.png","YOYO":"https://bin.bnbstatic.com/images/20191212/e7d0e15c-8d56-4ce5-889b-20ce7856750d.png","TRX":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201110/dd9332e2-0a23-4228-89b2-50d188a09e2b.png","SNGLS":"https://bin.bnbstatic.com/images/20191212/2bbe59eb-f943-47c9-a495-f97c61017e45.png","BQX":"https://bin.bnbstatic.com/images/20191211/1b12c13f-23d3-4ae0-8a77-d0453c5a40a8.png","KNC":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20210520/06470f9a-8f72-40d8-a31f-52166c4c70d6.png","SNM":"https://bin.bnbstatic.com/images/20191212/e20ac17d-e55b-4e28-ac1e-e3f26ee97775.png","SNMOLD":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20210426/3dbd0fd7-a9b6-4a3e-aea1-b0ba194edaea.png","FUN":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20210707/e77734e7-e2e3-4509-9fda-2e346de02bda.png","LINK":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201110/1eda1f7f-585a-4f16-abd7-a7104221414a.png","XVG":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201110/723b3e38-b779-40da-a921-9e30d0b2f996.png","DELISTCTR":"https://bin.bnbstatic.com/images/20191211/31a7e31f-f67e-4e34-a61f-97d46620e823.png","SALT":"https://bin.bnbstatic.com/images/20191212/560bf227-c8c3-4b61-b269-738dde9344fc.png","MDA":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220920/b9607b8a-212e-490b-b9ff-937d09a0d9b6.png","IOTA":"https://bin.bnbstatic.com/images/20191211/de02e5d5-8a24-401c-ba14-1db8aaff4d22.png","SUB":"https://bin.bnbstatic.com/images/20191212/2e2f9d59-b372-4c9b-96fc-67df0d4eff56.png","ETC":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201110/00454e4d-b30f-4fef-bf8b-5b5fbc4b8f1e.png","MTL":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250205/4e891bc5-ecc3-4d98-af38-acdae9e78804.png","MTH":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220920/02056b03-3363-4297-8ce0-243e8f4e968a.png","ENG":"https://bin.bnbstatic.com/images/20191211/97c402e7-f2f2-4f73-adab-1c7d43101db5.png","AST":"https://bin.bnbstatic.com/images/20191211/20641262-0d74-4461-bc8f-e214d6047284.png","DASH":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201110/c050f81f-97d8-445c-9f3b-619bbb644cb0.png","BTG":"https://bin.bnbstatic.com/images/20191211/262ad6d4-eb36-4288-aaf0-c127bace866f.png","EVX":"https://bin.bnbstatic.com/images/20191211/de225364-b749-45d2-8651-cab2496c26c3.png","REQ":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220329/22f11316-2a7e-465a-ae72-3f8d2207920a.png","VIB":"https://bin.bnbstatic.com/images/20191212/37e02027-b149-496d-b707-1399b75ca83b.png","POWR":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250205/c5344f4a-6caf-474d-bb25-3adb0b3a066e.png","ARK":"https://bin.bnbstatic.com/images/20191211/31fea7a1-1bcf-4738-95d4-7b64b88ee555.png","XRP":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201110/4766a9cc-8545-4c2b-bfa4-cad2be91c135.png","MOD":"https://bin.bnbstatic.com/images/20191211/84eb890e-0c65-493b-b39c-ed7ecb7df65d.png","ENJ":"https://bin.bnbstatic.com/images/20191212/7b92e616-13f1-40e2-a691-af6aee1586d5.png","STORJ":"https://bin.bnbstatic.com/images/20191212/3ab8fc88-9920-49d5-83ee-9fc89f163c57.png","KMD":"https://bin.bnbstatic.com/images/20191211/fe11adb6-ef37-4cbe-a6fd-01cfcc26c43f.png","RCN":"https://bin.bnbstatic.com/images/20191212/aeea2af9-52b6-4ef2-a577-9948ed97a1c9.png","NULS":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20221208/0c9c278d-3642-4b6c-afe2-47fccc86bd4d.png","RDN":"https://bin.bnbstatic.com/images/20191212/f20d1f4f-76d0-4897-8e72-b7489d24e3fa.png","XMR":"https://bin.bnbstatic.com/images/20191212/8d01ef47-63e6-47ac-8f6c-411ccb4e7a18.png","DLT":"https://bin.bnbstatic.com/images/20191211/dc9f9e27-b26f-4e80-b299-935de7b8ff5f.png","AMB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20221013/972624d7-a3d9-4154-930f-9bf8dfc4e537.png","BAT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20261007/ed192f1c-9723-474d-8acf-c153625ac656.png","ZEC":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201110/4d538dc7-6543-4bd0-ab9a-cfc37363cab8.png","ARN":"https://bin.bnbstatic.com/images/20191211/45dff13b-ecc0-40a6-892a-2b31256dcd5e.png","GVT":"https://bin.bnbstatic.com/images/20191211/64c1d33a-ef13-408b-8346-3b3354654071.png","CDT":"https://bin.bnbstatic.com/images/20191211/53a1f219-a8a5-409c-b1dc-3a6e92202b42.png","GXS":"https://bin.bnbstatic.com/images/20191211/50b855c6-12c3-4d58-afa7-d06144a451d2.png","POE":"https://bin.bnbstatic.com/images/20191212/eb604aa6-bcd3-4292-a0a3-c2b14390cadd.png","QSP":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220329/abff67c2-3ad0-4c01-b4d2-332af686de4c.png","BTS":"https://bin.bnbstatic.com/images/20191211/213abd58-e804-46aa-aa33-fea811fbbf4e.png","LSK":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20261123/59a157f3-ce92-4e9c-834a-284b96c4d754.png","FIRO":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20210125/e8b5905e-633d-4a4b-9a79-f08e6ec594c4.png","TNT":"https://bin.bnbstatic.com/images/20191212/26f06c8c-dbc4-4f6d-8b31-2273a621dbcb.png","FUEL":"https://bin.bnbstatic.com/images/20191211/9b184875-7d70-4cb1-b51d-49e6add393b1.png","MANA":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20230404/6b960bb1-6caf-441e-95f7-fed41a035b12.png","BCD":"https://bin.bnbstatic.com/images/20191211/9f52cae9-b3d7-4124-99c9-e8ccbe73a92d.png","DGD":"https://bin.bnbstatic.com/images/20191211/2823d919-fd87-48c1-91f9-30e96f2e4ef1.png","ADX":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260512/f167d3d4-65da-4b3b-8b71-b2598ec3d0a1.png","ADA":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201110/3bc4f3c3-c142-4379-9ebd-a72f332776bc.png","PPT":"https://bin.bnbstatic.com/images/20191212/e997f2c5-1889-4245-ae0b-8746de3c33ea.png","CMT":"https://bin.bnbstatic.com/images/20191211/7899c2e8-05e4-496f-99c9-d9c6d25bad51.png","XLM":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201110/ed48f689-8b24-4aa9-bc38-6501f6b0f225.png","CND":"https://bin.bnbstatic.com/images/20191211/499eeddb-451f-4d49-9515-c5c32d469a83.png","LEND":"https://bin.bnbstatic.com/images/20191211/5360d7f4-ec85-4410-81d9-7e08d9558a3e.png","WABI":"https://bin.bnbstatic.com/images/20191212/5d9c01ff-008a-4ae8-98ff-ffcae4e21043.png","SBTC":"https://bin.bnbstatic.com/images/20191212/2482fed8-4696-48ad-8044-4b18d6d0faca.png","BCX":"https://bin.bnbstatic.com/images/20191211/02258339-7908-4a9d-be44-b9b30d656979.png","WAVES":"https://bin.bnbstatic.com/images/20191212/4a19ba9d-d60b-4ebd-a765-bdeeda0b7de1.png","NSBT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20210305/dc45afd5-04d8-478e-a334-33016848c294.png","TNB":"https://bin.bnbstatic.com/images/20191212/7c5aa01d-bd63-4528-8e87-632c27e38ea0.png","GTO":"https://bin.bnbstatic.com/images/20191211/3f86c61d-a386-4db4-bfc5-cd740b54ef7c.png","ICX":"https://bin.bnbstatic.com/images/20191211/6cc30281-0724-46c1-bfca-ff96ab60fccd.png","OST":"https://bin.bnbstatic.com/images/20191212/103a5e89-a316-4369-a541-365837b65b3b.png","ELF":"https://bin.bnbstatic.com/images/20191211/5834e785-a402-4a1d-b7ed-9269bfc019c1.png","AION":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220329/b71c89a9-680e-462f-9949-f6e64af8ed4d.png","CVC":"https://bin.bnbstatic.com/images/20191211/f9198c3e-089d-442b-a8ce-0f09aa3a7ea7.png","REP":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20200730/841ab3eb-e7ee-440d-a3a5-21a929d8fe3e.png","STX":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240812/1ebca0be-881c-4794-9cc6-27dd76397bbe.png","GNT":"https://bin.bnbstatic.com/images/20191211/dcaec63e-5c16-4114-aec8-c611a9ead827.png","EDG":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220324/8e5e0364-c8c3-443c-a413-a45c1a53cd84.png","DATA":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20210831/13cdf428-797a-4808-a90e-2e9e73be23b0.png","BRD":"https://bin.bnbstatic.com/images/20191211/cb3e86db-f013-480e-ade0-dc05fbd41e5e.png","NEBL":"https://bin.bnbstatic.com/images/20191212/cdc44b91-f067-4481-948b-73db09cf564e.png","LUN":"https://bin.bnbstatic.com/images/20191211/a9eb28a6-0f8e-4cc5-a03a-37823f4eadef.png","CHAT":"https://bin.bnbstatic.com/images/20191211/e3d0516e-74f3-43da-aef8-ebc001582cc6.png","RLC":"https://bin.bnbstatic.com/images/20191212/c1e87a46-4f03-4cbb-a97f-d120ac65e266.png","INS":"https://bin.bnbstatic.com/images/20191211/03cc52fd-af78-4e20-bbba-2adb98524f21.png","IOST":"https://bin.bnbstatic.com/images/20191211/ac3c4be1-e585-4923-bd1d-d8e19a8c4a6c.png","STEEM":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220329/0aba3da3-5e35-40e8-be2a-af60a880ec80.png","NANO":"https://bin.bnbstatic.com/images/20191212/622eeb19-e123-4325-a157-bef257d9ae79.png","AE":"https://bin.bnbstatic.com/images/20191211/8cde9282-b8d0-458f-bd77-a3f17f7a8775.png","VIA":"https://bin.bnbstatic.com/images/20191212/c51df34d-e8a9-46d4-9794-af17b85c7fbb.png","BLZ":"https://bin.bnbstatic.com/images/20191211/ecb68c7d-55cd-4249-a125-e0571adb6bec.png","SYS":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250205/3eb55f79-7902-4d08-b2c0-24dd9fc62f0f.png","NCASH":"https://bin.bnbstatic.com/images/20191212/3f23824c-d899-46b5-80fb-f77c17653b4f.png","POA":"https://bin.bnbstatic.com/images/20191212/369660a0-9258-40df-b5a9-b60f7eae1f4b.png","ONT":"https://bin.bnbstatic.com/images/20200708/e47d06e2-84f8-411d-b982-e2e5e18f37c2.png","ZIL":"https://bin.bnbstatic.com/images/20191212/80289eb9-ed6f-47ef-867e-8de7c485bcbc.png","STORM":"https://bin.bnbstatic.com/images/20191212/3c672127-6d99-4ef5-8e4c-8c0de1b1c0b8.png","XEM":"https://bin.bnbstatic.com/images/20191212/a56dc2d1-00ce-42e4-9e82-550e839ab82d.png","WAN":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250205/75ab41b9-d7f5-4858-9d70-93ccc73ca8ea.png","WPR":"https://bin.bnbstatic.com/images/20191212/c28fa875-5ab3-449d-b11c-214cdf25835b.png","QLC":"https://bin.bnbstatic.com/images/20191212/8a588026-0c22-49ac-bd88-2a0f9fe87b10.png","GRS":"https://bin.bnbstatic.com/images/20191211/591969c8-5786-4f7d-b5cb-e0a429ac5020.png","CLOAK":"https://bin.bnbstatic.com/images/20191211/a58e43de-a842-4916-bed4-1a98ace2cd61.png","LOOM":"https://bin.bnbstatic.com/images/20191211/c4dd6cdc-5b07-4012-a402-a9dbabf1fa22.png","TUSD":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20230314/3908e004-a8a8-43bd-86e0-2ceac868e8dd.png","ZEN":"https://bin.bnbstatic.com/images/20191212/050e8aeb-2c87-4c50-9b45-d3b21455f7b0.png","SKY":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250912/7150d720-0821-4e54-9d70-ed23fa4db0e7.png","THETA":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20230404/b76cc364-05c6-4924-87e1-34d743778ea3.png","IOTX":"https://bin.bnbstatic.com/images/20191211/86c97fe9-1b7d-41ca-b5d4-a646baa22f47.png","QKC":"https://bin.bnbstatic.com/images/20191212/c02edb28-1d4f-4231-b281-5d2d952791f9.png","NXS":"https://bin.bnbstatic.com/images/20191212/b9210ae3-ae04-4324-be2d-9e4deb3d36db.png","SC":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250722/c14f7f54-0f62-402a-be2a-56f5308f56ab.png","EON":"https://bin.bnbstatic.com/images/20200804/24c109a5-7cd0-4d45-b201-41c7134a5aa4.png","NPXS":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220920/a9f0e15e-c985-4932-b164-f80e2343f982.png","KEY":"https://bin.bnbstatic.com/images/20191211/67dc888d-f081-437d-aa13-f29b3762298e.png","NAS":"https://bin.bnbstatic.com/images/20191212/b53d4514-db65-48e6-bcf2-c24498b92e6f.png","ADD":"https://bin.bnbstatic.com/images/20191211/bcd0cdc0-79a0-4972-8b75-5d56bf5d41f2.png","MEETONE":"https://bin.bnbstatic.com/images/20191211/2fb4b548-f946-4278-a4c3-89bc8b7f84ab.png","ATD":"https://bin.bnbstatic.com/images/20191211/009a2357-be06-45f4-b9f6-bd183bbd6139.png","MFT":"https://bin.bnbstatic.com/images/20191211/5429b273-e866-4d4d-8ff1-7f611c20e6cc.png","EOP":"https://bin.bnbstatic.com/images/20191211/ad5c1327-1923-4328-97b2-f19397ca8d2a.png","DENT":"https://bin.bnbstatic.com/images/20191211/c25c6234-d556-4c4e-841d-b8cdc2e363ff.png","IQ":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250205/362e29f3-982d-4fd1-9563-3960e8f9c8aa.png","ARDR":"https://bin.bnbstatic.com/images/20191211/8ad36e2c-526c-4fbb-87d5-2bc66d2598e8.png","HOT":"https://bin.bnbstatic.com/images/20191211/772281f0-386f-4582-95ac-15df3e75c2a2.png","VET":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250711/0d448ed0-8136-4a31-93ae-7678a79a6aea.jpeg","DOCK":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20210430/39e4c97a-e95e-4268-ace8-40f0d723cd1d.jpg","POLY":"https://bin.bnbstatic.com/images/20191212/0624f8ec-ffc2-4ec3-a9d0-f9d9542d65d3.png","VTHO":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250711/b33f007b-a194-47e3-a71a-fd81abd9a771.jpeg","ONG":"https://bin.bnbstatic.com/images/20200708/d70872ca-6262-4c29-9fe8-c9526fa2b447.png","HC":"https://bin.bnbstatic.com/images/20191211/21d02f93-0eec-4e93-8b78-e8d37fc4be13.png","GO":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20210331/b650275e-8cb4-4cf1-98ce-66eb910ab921.png","PAX":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201110/6174f1df-0fb3-4a0a-a637-0bf4e9b9b97e.png","RVN":"https://bin.bnbstatic.com/images/20191212/1f86ae3f-11ff-4ea2-a740-6f4017271baa.png","DCR":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20251107/2e6f1b0e-9926-47f1-af9f-c1bb178b4a50.png","USDC":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201110/4cf7d633-92fb-4d37-80ed-458c7d1ea410.png","MITH":"https://bin.bnbstatic.com/images/20191211/c310e0bd-c213-4719-be46-39fe58598261.png","CBM":"https://bin.bnbstatic.com/images/20191211/0fd52937-48bd-4a1f-8c08-69132c782dbe.png","REN":"https://bin.bnbstatic.com/images/20191212/56cd876a-f097-41d8-83fa-63d0466d4a39.png","USDSOLD":"https://bin.bnbstatic.com/images/20191212/71443a8a-5878-4329-a255-2468480941e0.png","FET":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260721/7362f545-b31f-4b1f-ae6c-e7ec8f13d204.png","TFUEL":"https://bin.bnbstatic.com/images/20191212/d1208752-7976-4679-9347-52958184aab8.png","CELR":"https://bin.bnbstatic.com/images/20191211/5c9b1c61-4605-4795-82ad-1206d01b54a9.png","MATIC":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220712/c9430233-f9ce-4a5b-b0e8-7d1217db7568.png","ATOM":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201110/b6b0ea3d-995f-4c16-b635-c76a21c0a726.png","PHB":"https://bin.bnbstatic.com/images/20191212/f898c013-6985-4f64-a815-f6f51fdd0047.png","BOLT":"https://bin.bnbstatic.com/images/20191211/71306f1e-1b1e-41e3-b3bb-45d33c35226e.png","ONE":"https://bin.bnbstatic.com/images/20191212/133e0469-3a96-4e3a-9c42-b4c5a4f8def8.png","CAN":"https://bin.bnbstatic.com/images/20191211/a2297c15-43fe-411b-8d29-3c8ef60f8708.png","UND":"https://bin.bnbstatic.com/images/20190614/15196c42-c66d-46f7-8818-bdc8128bcf46.jpg","HNST":"https://bin.bnbstatic.com/images/20191211/7cf2b07c-9520-4022-95c3-1fb606a3be40.png","ENTRP":"https://bin.bnbstatic.com/images/20191211/26469237-2ec4-4918-9795-4eacecfdfe2e.png","VRAB":"https://bin.bnbstatic.com/images/20190624/1600eede-03de-49a5-8d3c-57af0dcae62e.png","CHZ":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240812/7a18d57c-e533-4d36-8fa0-29c18ffbef23.png","LBA":"https://bin.bnbstatic.com/images/20191211/38da95ca-5d76-44a5-a372-465908fed16b.png","COS":"https://bin.bnbstatic.com/images/20191211/3cb8b31e-c6b4-4d83-b7fd-25c7a470404d.png","ALGO":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250205/887cec99-9d90-4604-9024-f9003673ee08.png","ERD":"https://bin.bnbstatic.com/images/20191211/c7a20511-af2d-40a5-ac1f-6c2a38bc1dcb.jpg","DOGE":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201110/22ef2baf-b210-4882-afd9-1317bb7a3603.png","BGBP":"https://bin.bnbstatic.com/images/20191211/a886acbf-31ce-44ea-9b4e-3976cd838751.png","DUSK":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240812/b3fa61ab-4dfc-4ccc-88e4-a6d40da09138.png","ANKR":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220329/e97839bc-289c-4ea5-9fba-c75a92c3e781.png","WIN":"https://bin.bnbstatic.com/images/20191212/9e5470a4-ca68-469d-a78d-abdcabbf5c51.png","BLINK":"https://bin.bnbstatic.com/images/20190801/d416484f-a87e-4fe4-8559-ac659045fa35.png","COCOS":"https://bin.bnbstatic.com/images/20191211/ad72cd9e-60a0-4a9b-b44d-86047c484495.png","PERL":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20200824/5b4623be-8a3f-47be-9aad-8cf4e7faf108.png","TOMO":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201110/2a861e8b-b448-42cc-a21a-58fddb9186b5.png","BUSD":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201110/3222a10d-5618-4100-8476-ee7fe0a6fb12.png","BAND":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250808/bac3978c-eff2-4769-b1e1-7fcce1641cdb.png","BEAM":"https://bin.bnbstatic.com/images/20191211/2a3788d1-5f5f-4a1f-abec-ac96528f5a33.png","HBAR":"https://bin.bnbstatic.com/images/20191211/c782ed58-b16f-4b21-9779-1d475efb3a81.png","XTZ":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201110/e3a871e5-049f-47e5-bd60-9852b163f0ee.png","NGN":"https://bin.bnbstatic.com/images/20200610/c55b5278-529a-4769-b462-bef5c2986706.png","DGB":"https://bin.bnbstatic.com/images/20200622/93051a23-b32f-45ca-bbc0-819651caaf11.png","JEX":"https://bin.bnbstatic.com/images/20191211/b1927379-23ca-4b97-aa98-16f4e7403b79.png","NKN":"https://bin.bnbstatic.com/images/20191212/2412984d-4a6a-4a15-8247-0cf478e589b1.png","GBP":"https://bin.bnbstatic.com/images/20200610/fa7c8ac0-b3ec-4a9d-9528-a1faf551eff1.png","EUR":"https://bin.bnbstatic.com/images/20200610/5d13145e-c557-4519-96b6-360f8e8e1f02.png","KAVA":"https://bin.bnbstatic.com/images/20200424/47687ce7-57a6-4965-96ae-b5592cb609a8.png","RUB":"https://bin.bnbstatic.com/images/20200610/e1cb1d02-5203-4f78-800c-6867bdc6eca2.png","UAH":"https://bin.bnbstatic.com/images/20200610/2e472693-445f-4cf6-8fc4-417e5703300f.png","KZT":"https://bin.bnbstatic.com/images/20200610/e80d4c3f-7e76-491b-b0e9-01a5de7ab94e.png","ARPA":"https://bin.bnbstatic.com/images/20191211/d2f05b7e-25c3-4403-9249-0861c221a6c9.png","TRY":"https://bin.bnbstatic.com/images/20200610/94d61af7-ad3e-4959-9c7b-251d4e9c33cd.png","CTXC":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220329/6fbf1432-7ed5-480b-87dd-dac336c43d28.png","USD":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20261020/6bc6071f-830a-4213-8c7a-28e1cfdcb22a.png","AERGO":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220329/9584603d-318b-4dea-833f-fccead1b324e.png","INR":"https://bin.bnbstatic.com/images/20200610/a5b836cb-1a8a-4168-8a3d-57cea726ac31.png","BCH":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201110/db45566d-6c97-4944-937e-1b6333be3a7f.png","TROY":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20240812/1845a8b1-6fdc-4844-934e-cd98d30354a4.png","VND":"https://bin.bnbstatic.com/images/20200610/d2811040-5f24-40da-aa35-b0a437992c19.png","IDR":"https://bin.bnbstatic.com/images/20200610/091de540-f7ab-4367-a87b-ddd022218651.png","COP":"https://bin.bnbstatic.com/images/20200610/840d2cd3-6284-45c6-a6aa-4b4451e7d8c6.png","MXN":"https://bin.bnbstatic.com/images/20200610/93366b58-a9da-4e6f-8180-c93294a55749.png","CAD":"https://bin.bnbstatic.com/images/20200610/1fce55cc-4f8d-48a9-9c7a-36b0793b55f8.png","ARS":"https://bin.bnbstatic.com/images/20200610/7c1741f0-63e5-4a03-8daf-32bb4b64dbb5.png","BRL":"https://bin.bnbstatic.com/images/20200610/8bb5724c-eced-4d9c-b8cd-f6aad8df4c91.png","VITE":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250205/66bf17a2-28df-4027-9c6f-369e3c2fbd9c.png","FTT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250205/1d6b6c08-8129-48de-a6f7-931379e2a7f4.png","PLN":"https://bin.bnbstatic.com/images/20200610/66cdd984-a784-4aef-8bc3-42e8b07792d9.png","CZK":"https://bin.bnbstatic.com/images/20200610/a865dcb3-d807-4b0e-928d-3cbaebb56076.png","BGN":"https://bin.bnbstatic.com/images/20200610/862781d0-de1d-4085-9d51-d8adf3f90850.png","RON":"https://bin.bnbstatic.com/images/20200610/61d13a76-1536-47bb-910e-9db3e1bb9d0f.png","SEK":"https://bin.bnbstatic.com/images/20200610/56e1a011-1ec3-4659-b3ab-f8a80302a90c.png","NOK":"https://bin.bnbstatic.com/images/20200610/300115f6-0f98-47cc-9bd6-ccf300b15133.png","HRK":"https://bin.bnbstatic.com/images/20200610/36d6c0ad-87cb-492e-8cd6-2df57eb8e407.png","HUF":"https://bin.bnbstatic.com/images/20200610/2eeaf9ec-a028-4fa8-a21e-e5b4b573644f.png","DKK":"https://bin.bnbstatic.com/images/20200610/a4ae3733-bc82-4db5-b2ca-aa33761c17ed.png","ISK":"https://bin.bnbstatic.com/images/20200106/d5354c11-63ce-43f9-9892-60d1ae506573.png","THB":"https://bin.bnbstatic.com/images/20200610/1fb51422-7106-4302-81e8-4bdeec1304f3.png","HKD":"https://bin.bnbstatic.com/images/20200610/98a561ad-2141-44a8-a814-82d94120d8a8.png","AUD":"https://bin.bnbstatic.com/images/20200610/385812f1-2e25-4043-9679-cc5bed825aff.png","OGN":"https://bin.bnbstatic.com/images/20200110/b0372bb4-3b77-4106-af0d-818d695f1734.png","ETHBNT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201016/9798f4a0-4008-4fbb-8792-22b82fa34454.png","DREP":"https://bin.bnbstatic.com/images/20200116/66337847-2bb4-42bd-9d32-5950a76a6b08.png","BULL":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20221228/5b78ef3b-65ab-421e-879c-e63d08a7dde4.png","BEAR":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20221228/2d421bc3-fe1b-4284-b9f5-4904a94ce19b.png","ETHBULL":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20221228/ca033e57-5567-4b29-803f-d73347022499.png","ETHBEAR":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20221228/766bc998-d161-4fd4-91b8-16a05c722635.png","XRPBULL":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20221228/92805988-16d3-47b7-8e5d-5e5f390f7179.png","XRPBEAR":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20221228/8a9b76ec-3f7d-49df-ad72-8860eee82178.png","EOSBULL":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20221228/5653ac24-de12-44f0-ac56-ff984d5a073a.png","EOSBEAR":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20221228/4a0872e3-9153-4dda-974c-e9e3396ab5a8.png","JPY":"https://bin.bnbstatic.com/images/20200610/925a93aa-34f1-4fe0-9f2b-66e4458bd3c0.png","TCT":"https://bin.bnbstatic.com/images/20200120/2500c416-b5c7-45a3-93a0-ea3d74d06352.png","WRX":"https://bin.bnbstatic.com/images/20200203/2b2bec60-c9af-46a0-92b2-64c64ed936f2.png","LTO":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250205/da3871d0-839a-4098-bf87-bffb0d91686b.png","ZAR":"https://bin.bnbstatic.com/images/20200610/ef9e7354-b2e2-4aba-b097-bbae10846117.png","CHF":"https://bin.bnbstatic.com/images/20200610/99ca3468-e5a7-4799-8082-db3044244b25.png","NZD":"https://bin.bnbstatic.com/images/20200610/9167c3bc-bf7d-4fda-b0bd-22ec25e38726.png","ILS":"https://bin.bnbstatic.com/images/20200610/229341b2-6b14-4fb5-82af-8bcc837f1e26.png","KRW":"https://bin.bnbstatic.com/images/20200610/6fe6ef35-caa5-462f-a07c-37b845d59900.png","MBL":"https://bin.bnbstatic.com/images/20200221/76ed03c0-191f-44b9-a447-bc3dc8c14dfa.png","COTI":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220329/06563581-ac97-4d7e-a500-cf85fa8cc2cc.png","BKRW":"https://bin.bnbstatic.com/images/20200303/2847f5e7-bbc5-4902-9815-9ad44bd87c87.png","BNBBULL":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20221228/2aee8480-4cc1-4f4f-b4d5-4b565e97f182.png","BNBBEAR":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20221228/424ecc13-7ca5-49cd-977b-ad8120e27eff.png","PEN":"https://bin.bnbstatic.com/images/20200610/3ea90e9e-a80c-4a48-867d-66d9a861157d.png","HIVE":"https://bin.bnbstatic.com/images/20200322/a79b224c-1a00-4fc0-84dc-5cf12b40a006.png","STPT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220329/37a8454b-63eb-4cbf-adeb-dbf1a32ea3df.png","AED":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20231011/90f9a2b8-1bc9-4f07-b83a-591d0bd1a3ea.png","PHP":"https://bin.bnbstatic.com/images/20200610/ec6d2c24-8060-4e3a-82b5-a293a791dc13.png","KES":"https://bin.bnbstatic.com/images/20200610/5254d636-b896-4368-bc8b-02a6e64c498c.png","TWD":"https://bin.bnbstatic.com/images/20200610/c4f37415-219b-4e43-80e9-33183dc30c4e.png","XPR":"https://bin.bnbstatic.com/images/20200402/fd22a075-e83d-48af-a814-5ecff670cbcb.png","SAR":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250515/eddfefe5-7b86-4883-8129-8c77cce5d56a.png","UGX":"https://bin.bnbstatic.com/images/20200723/30b9166c-946f-43d0-b55e-f52560e9a25b.jpg","SOL":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20230404/b2f0c70f-4fb2-4472-9fe7-480ad1592421.png","IDRT":"https://bin.bnbstatic.com/images/20200415/164ad42d-aa7c-46ce-bc4d-3db421d9235e.png","MAD":"https://bin.bnbstatic.com/images/20200610/ace2b6f3-caa8-4448-952c-dd943f0b7d53.png","CTSI":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20230725/6fd273eb-8d8e-47f2-8e4c-3351e1a2cff2.png","AZN":"https://bin.bnbstatic.com/images/20200610/db557924-8102-46ae-a2b4-fd38014eb87a.png","CLP":"https://bin.bnbstatic.com/images/20200610/1fc414b3-71b3-4497-a596-dd093bccaede.png","CRC":"https://bin.bnbstatic.com/images/20200610/fdb6474a-22fe-4b12-8980-c0530b118464.png","DOP":"https://bin.bnbstatic.com/images/20200610/2333a464-40a3-4fe3-92dc-f4ea3d018181.png","GEL":"https://bin.bnbstatic.com/images/20200610/bcfb72a4-cf9d-4d16-a1e7-a040a4404128.png","MDL":"https://bin.bnbstatic.com/images/20200610/c1f0d840-ce62-40d4-8196-c36181a6d56f.png","QAR":"https://bin.bnbstatic.com/images/20200610/9f743778-51f0-4591-afdc-0a2ad25168e2.png","UYU":"https://bin.bnbstatic.com/images/20200610/1a2918cd-d5b7-4aee-abcf-2365cd0f8050.png","UZS":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250516/40937e81-79f1-49bf-aaf7-7a288ff810da.png","HNT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20200924/c3ce0eb3-e6c3-4498-9bb2-c573c4dd7ffe.png","FIO":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250522/249c8b0a-12ee-4010-8e01-81361208a0c4.png","BIDR":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20200528/2edc3bdd-67f2-4689-86c9-2a7ffaa8a3b2.png","PKR":"https://bin.bnbstatic.com/images/20200529/e55a878c-6039-4ee5-8b6b-b5914c3f23b5.png","VES":"https://bin.bnbstatic.com/images/20200529/92553f1d-863a-4db9-992a-c1eb54f6a7a0.png","STMX":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20221117/c83905bf-876b-4df6-9692-ef486f78b753.png","MDT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220329/eaefbbb0-ea69-4791-ae36-b9346aecb300.png","PNT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201016/4fb5d5a6-f640-4d1c-8e89-fb6d69483df0.png","SGT":"https://bin.bnbstatic.com/images/20200621/b896aa6b-2aa3-47a2-9436-f2a130255bf2.jpg","COMP":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201110/bbe7fb63-5b85-4f5a-9c7f-450a8cec116b.png","IRIS":"https://bin.bnbstatic.com/images/20200706/bfd69817-7dcf-4071-820d-db987a90b96c.png","MKR":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201110/44c995cf-d2c4-40d0-a1dd-998a0d947059.png","SXP":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250205/6de47134-3727-4c38-8a57-a7fcd771d4b8.png","SNX":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20210128/2db1e7c6-b866-4884-aab7-7ef569fd8b12.png","DAI":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20200723/c311a421-02e1-42c1-b023-0af8977da4d7.png","ETHUP":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201110/769e89d9-6357-42cd-9aa9-c86c5625ad7b.png","ETHDOWN":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201110/5adab165-ddd3-4266-bead-afbf1621d12d.png","NVT":"https://bin.bnbstatic.com/images/20200713/64f5117b-26fd-4cff-a2c7-0b07ebc912f5.png","RUNE":"https://bin.bnbstatic.com/images/20200724/8f181a53-bacb-4a3a-a66a-e586a7b7b61a.png","AVA":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250205/403e5325-f098-4789-838f-4307c2587707.png","BAL":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250205/b962385d-80f4-4e10-aee6-3a82191930fe.png","YFI":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260511/933c67ac-8474-4ddf-9d10-b3508fa2bfc9.png","SRM":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220329/8ec4fa6c-de9d-4ff4-a350-a4d58aa9b284.png","ANT":"https://bin.bnbstatic.com/images/20200813/7966d922-2e1c-422f-852a-36cf714c6566.png","CRV":"https://bin.bnbstatic.com/images/20200814/f8d49a7f-d950-4e26-922f-42b11bd95584.png","SAND":"https://bin.bnbstatic.com/images/20200814/1d2520e3-766c-4031-b05b-3f88562b1b31.png","OCEAN":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220329/d6789da4-9f9e-4056-a3ce-c94d1a6e7ea0.png","NMR":"https://bin.bnbstatic.com/images/20200817/bfefd59d-ac86-4fd6-875a-f9c41b4e44d8.png","LUNA":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20230310/a4966b95-103e-4ef5-8641-c85fdc2601c7.png","IDEX":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220203/fd002ddc-ff3b-40d2-b135-806edf15f65d.png","RSR":"https://bin.bnbstatic.com/images/20200825/e91381f4-92eb-46c4-933a-88e7986eebf4.png","PAXG":"https://bin.bnbstatic.com/images/20200825/18a638a4-aed3-4306-9e18-ad35e03d442a.png","WNXM":"https://bin.bnbstatic.com/images/20200826/94f806e9-8460-45bd-929c-faa6c07fa2e0.png","EGLD":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20230116/84028495-9ab9-42fa-aed4-c8677a097435.png","BZRX":"https://bin.bnbstatic.com/images/20200829/fc2b12b9-3774-45c0-9d74-a4e8fd519134.png","WBTC":"https://bin.bnbstatic.com/images/20200831/2cd9e66b-357d-41f7-a093-89d24bb012aa.png","KSM":"https://bin.bnbstatic.com/images/20200831/d3073144-b468-4437-b917-578c5efb0c22.png","SUSHI":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20210113/b0d24a0a-1ed2-41e8-b5ec-c9ddafd82186.png","YFII":"https://bin.bnbstatic.com/images/20200901/345109e0-723a-4c25-9016-fc69ea4b141e.png","DIA":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260416/d4121034-7714-4b58-9e55-febea0f74d62.png","BEL":"https://bin.bnbstatic.com/images/20200908/7578b4e5-2192-4f38-a74f-f1e9843f8a99.png","UMA":"https://bin.bnbstatic.com/images/20200909/98876d01-701c-4171-b145-47d18b829f07.png","NBS":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20200921/7dc8fcdd-afd9-4f75-8ba8-c9cfb79dd582.png","WING":"https://bin.bnbstatic.com/images/20200914/68dd9a78-f35b-433c-a33d-31d6fdbc4164.png","SWRV":"https://bin.bnbstatic.com/images/20200915/c65ef9ef-bef0-4181-9b1c-3471d53a9e6a.png","CREAM":"https://bin.bnbstatic.com/images/20200916/771e5b86-cd06-4107-bbcb-44e5dd65ae3a.png","UNI":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201110/1992e2e5-4f39-4a1a-a891-fe8afefc1e59.png","UTK":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20231005/803a065d-f14a-4920-849f-86cdd6875db4.png","NEAR":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20230403/60e9f278-b213-4bca-849f-7dc425f46ad1.png","VIDT":"https://bin.bnbstatic.com/images/20201009/93977fa8-14a0-4105-9966-29616cb7f7aa.png","WBNB":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220218/9aae8ada-ae10-459a-b8fb-006ad41cd948.png","GLM":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20250205/24a7c7f4-8655-4990-b69d-856838fce4b1.png","CBK":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20201226/1337729f-b863-4853-9a0e-87c2a8d0ad50.png","DON":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20210308/aca589dc-60f9-4c77-8071-48eaf06d5ed9.png","DREPOLD":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20210329/16c99000-0fd3-457c-9ce2-420710621084.png","KNCL":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20210517/aa20c460-cbdc-480e-a11f-a5a951ece7e8.png","MASK":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220126/7b22b8ef-17e0-4bcf-9b96-4f98e9e68111.png","AGIX":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20210528/09afee12-083f-4fb5-aaeb-2878ec82cfe9.png","QNT":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260721/475722d3-406a-4f0b-8b9d-47d0f125e151.png","CLV":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220412/1d8b5d65-329b-42a8-a492-39212d5611b4.png","ALPACA":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20210811/def5ca44-f315-4e84-96f4-8b61cdc7113e.png","FARM":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20220126/576c71dc-4a9f-4e9b-b34c-8b80e1e836e0.png","EDO":"https://bin.bnbstatic.com/images/20191211/bfdae0d2-b3b6-4493-8aee-c1b9937963ce.png","WINGS":"https://bin.bnbstatic.com/images/20191212/10b3cfea-185f-487f-b88b-6b92155c9920.png","NAV":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20210324/72cc6744-778e-4986-bb9b-cfa339d66533.png","TRIG":"https://bin.bnbstatic.com/images/20191212/948e34f7-5613-4f30-b28c-03d6b09a86ea.png","APPC":"https://bin.bnbstatic.com/images/20191211/db6f2a95-382f-40ac-9959-c4fba08bf03f.png","PIVX":"https://bin.bnbstatic.com/images/20191212/c9437b51-0bb4-426e-8331-aadeebc45334.png","BNC":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20211102/a758003d-2c25-412e-8323-a7525f2ceb4d.png","123":"https://bin.bnbstatic.com/image/admin_mgs_image_upload/20260520/95f4cabe-eb70-48b6-b145-3098808633ac.png"};
installTradingCatalog({app,proxy:bproxy,seedPath:join(__dirname,'data','trading-catalog-seed.json'),cacheDir:join(__dirname,'data','coin-logo-cache'),logoSeed:apxCoinLogoMap,marketCache:markets});

app.post('/api/auth/register', strictLimiter, captchaGuard('register'), async (req, res) => {
  let conn;
  try {
    await identitySchemaReady;await authSecurity.ready();
    const {name,email,password,country,idDocType,idImage}=req.body||{};
    if(typeof name!=='string'||name.trim().length<2||name.length>120)return res.status(400).json({error:'bad_name'});
    if(typeof email!=='string'||email.length>160||!EMAIL_RE.test(email.trim()))return res.status(400).json({error:'bad_email'});
    if(typeof password!=='string'||password.length<8||password.length>128)return res.status(400).json({error:'weak_password'});
    const hasArabic=/[\u0621-\u064A]/.test(password),hasLatin=/[A-Za-z]/.test(password);
    if(!(hasArabic&&!hasLatin)&&(!/[A-Z]/.test(password)||!/[a-z]/.test(password)))return res.status(400).json({error:'weak_password'});
    if(!/[0-9]/.test(password)||!/[^A-Za-z0-9\u0621-\u064A\s]/.test(password))return res.status(400).json({error:'weak_password'});
    if(req.body.legalAccepted!==true||req.body.riskAccepted!==true||req.body.legalVersion!=='1.2')return res.status(400).json({error:'consent_required'});
    const emailNorm=email.trim().toLowerCase(),cleanName=name.trim(),cleanCountry=String(country||'').trim().slice(0,80);
    const docType=ID_DOC_TYPES.has(idDocType)?idDocType:null;
    const img=await validIdImage(idImage);if(!img||!docType)return res.status(400).json({error:'bad_id_image'});
    const existing=await dbGetUserByEmail(emailNorm);if(existing)return res.status(409).json({error:'email_exists'});
    const face=await authSecurity.prepareFace(req.body,img);
    // Face capture or a provider score never grants financial approval.
    const status='pending';const passwordHash=hashPassword(password);
    conn=await pool.getConnection();await conn.beginTransaction();
    const [result]=await conn.query('INSERT INTO users (username,name,email,password,status,country) VALUES (?,?,?,?,?,?)',[cleanName,cleanName,emailNorm,passwordHash,status,cleanCountry]);
    const uid=result.insertId;
    // الإحالة: كود خاص بكل حساب + ربط الحساب الجديد بصاحب كود الدعوة (من الحقل أو من كوكي رابط الإحالة)
    let refApplied=null;
    try{
      const rb=req.body||{};
      const refCode=normalizeReferralCode(rb.refCode||rb.referralCode||rb.refId||rb.inviteCode||rb.ref||referralCookie(req));
      const newCode=genReferralCode(uid);
      let referrerId=null;
      if(refCode){const [rr]=await conn.query('SELECT id FROM users WHERE referral_code=? LIMIT 1',[refCode]);if(rr.length&&Number(rr[0].id)!==Number(uid)){referrerId=Number(rr[0].id);refApplied=refCode;}}
      await conn.query('UPDATE users SET referral_code=?, referred_by=? WHERE id=?',[newCode,referrerId,uid]);
      if(referrerId)await conn.query("INSERT INTO referrals (referrer_id,referred_id,code,status,created_at) VALUES (?,?,?,?,?)",[referrerId,uid,refCode,'pending',Date.now()]);
    }catch(e){console.warn('[register/referral]',e&&e.message);}
    await conn.query('INSERT INTO id_documents (user_id,doc_type,image) VALUES (?,?,?)',[uid,docType,img]);
    await authSecurity.storeFace(conn,uid,face);
    await conn.query('INSERT INTO wallets(user_id,currency,balance,locked_balance) VALUES (?,?,0,0) ON DUPLICATE KEY UPDATE balance=balance',[uid,'USDT']);
    await conn.commit();conn.release();conn=null;
    try{if(refApplied)res.append('Set-Cookie','apex_ref=; Path=/; SameSite=Lax; Max-Age=0');}catch(_){}
    try{store.ensureUser(String(uid),{uid,name:cleanName,email:emailNorm,country:cleanCountry,status});store.setIdDoc(String(uid),docType,img);}catch(_){}
    try{logOps(req,{user:{id:String(uid),uid,name:cleanName,email:emailNorm},category:'kyc',kind:'kyc_submitted',status:'pending',detail:'تسجيل حساب مع الوثيقة وصورة الوجه — قيد المراجعة',meta:{status,faceStatus:face.status,legalVersion:'1.2',faceConsentVersion:'face-1'}});}catch(_){}
    const token=signUserToken(uid);setSessionCookie(res,token);res.setHeader('Cache-Control','no-store');
    return res.json({ok:true,token,status,faceStatus:face.status,referralApplied:!!refApplied,user:{id:String(uid),uid,username:cleanName,name:cleanName,email:emailNorm,status}});
  }catch(e){if(conn){await conn.rollback().catch(()=>{});}if(e.code==='ER_DUP_ENTRY')return res.status(409).json({error:'email_exists'});
    console.error('[register]',e.publicCode||e.code||'registration_failed');return res.status(e.status||503).json({ok:false,error:e.publicCode||'registration_storage_unavailable'});
  }finally{if(conn)conn.release();}
});

app.get('/api/admin/users/:id/face-capture',strictLimiter,requireAdmin,async(req,res)=>{res.setHeader('Cache-Control','no-store');try{if(!/^\d{1,12}$/.test(String(req.params.id)))return res.status(400).json({error:'bad_user_id'});const capture=await authSecurity.readFace(req.params.id);if(!capture)return res.status(404).json({error:'face_capture_not_found'});try{logSecurity(req,{kind:'admin_face_view',severity:'info',detail:'قراءة صورة وجه لمراجعة الهوية',meta:{userId:req.params.id}});}catch(_){}res.json({ok:true,...capture});}catch(e){res.status(e.status||503).json({error:e.publicCode||'face_read_failed'});}});
/* ================= أكاديمية Apex (Academy) — تعليمية فقط =================
   - المحتوى التعليمي والأسئلة ثابتة في public/academy.js (بلا جدول محتوى).
   - تقدّم الدروس: جدول academy_progress (صف لكل درس مكتمل لكل مستخدم).
   - الاختبار الإلزامي بعد توثيق الحساب: جدول academy_exam (صف لكل مستخدم).
   - الأكاديمية تعليمية فقط: لا مكافآت مالية ولا تعديل على أرصدة المستخدمين.
   ======================================================================== */
const ACADEMY_CATALOG = [
  { id: 'crypto-basics' },
  { id: 'spot-vs-futures' },
  { id: 'security-scams' },
  { id: 'apex-guide' },
  { id: 'risk-mgmt' }
];
const ACADEMY_BY_ID = new Map(ACADEMY_CATALOG.map(function (l) { return [l.id, l]; }));
const ACADEMY_LESSON_ANSWERS = {
  'crypto-basics': [1, 2],
  'spot-vs-futures': [0, 1, 2],
  'security-scams': [2, 1],
  'apex-guide': [1, 0],
  'risk-mgmt': [2, 0, 1]
};
const ACADEMY_EXAM_ANSWERS = [1, 1, 2, 1, 1, 1];
const ACADEMY_EXAM_PASS = 4;
let _academyInitP = null;
function academyInit() {
  if (_academyInitP) return _academyInitP;
  _academyInitP = (async function () {
    await pool.query("CREATE TABLE IF NOT EXISTS academy_progress (user_id VARCHAR(64) NOT NULL, lesson_id VARCHAR(48) NOT NULL, reward DECIMAL(18,4) NOT NULL DEFAULT 0, completed_at BIGINT NOT NULL, PRIMARY KEY (user_id, lesson_id)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
    await pool.query("CREATE TABLE IF NOT EXISTS academy_exam (user_id VARCHAR(64) NOT NULL, attempts INT NOT NULL DEFAULT 0, best_score INT NOT NULL DEFAULT 0, passed TINYINT NOT NULL DEFAULT 0, skipped_at BIGINT NOT NULL DEFAULT 0, passed_at BIGINT NOT NULL DEFAULT 0, updated_at BIGINT NOT NULL, PRIMARY KEY (user_id)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4");
  })().catch(function (e) { _academyInitP = null; throw e; });
  return _academyInitP;
}
// كاش قصير بالذاكرة (8 ثوانٍ) لتقليل استعلامات قاعدة البيانات
const _academyCache = new Map();
const ACADEMY_CACHE_MS = 8000;
async function academyLoad(uid) {
  const k = String(uid);
  const c = _academyCache.get(k);
  if (c && Date.now() - c.at < ACADEMY_CACHE_MS) return c.data;
  const [rows] = await pool.query('SELECT lesson_id AS id, completed_at AS at FROM academy_progress WHERE user_id = ?', [k]);
  const completed = (rows || []).map(function (r) { return { id: String(r.id), at: Number(r.at) || 0 }; });
  const [exRows] = await pool.query('SELECT attempts, best_score, passed, skipped_at, passed_at FROM academy_exam WHERE user_id = ? LIMIT 1', [k]);
  const e = (exRows && exRows[0]) || {};
  const data = { completed: completed, exam: { attempts: Number(e.attempts) || 0, bestScore: Number(e.best_score) || 0, passed: !!Number(e.passed), skippedAt: Number(e.skipped_at) || 0, passedAt: Number(e.passed_at) || 0 } };
  _academyCache.set(k, { at: Date.now(), data: data });
  if (_academyCache.size > 3000) { const now = Date.now(); _academyCache.forEach(function (v, kk) { if (now - v.at > ACADEMY_CACHE_MS * 8) _academyCache.delete(kk); }); }
  return data;
}
// الاختبار إلزامي فقط بعد توثيق الحساب (status = approved) وإذا لم يُجتَز بعد
function academyExamView(user, ex) {
  const verified = String((user && user.status) || '') === 'approved';
  return { verified: verified, required: verified && !ex.passed, passed: !!ex.passed, attempts: ex.attempts, bestScore: ex.bestScore, skipped: ex.skippedAt > 0, passScore: ACADEMY_EXAM_PASS, total: ACADEMY_EXAM_ANSWERS.length };
}
function academyAnswersOk(expected, got) {
  if (!Array.isArray(got) || got.length !== expected.length) return false;
  for (let i = 0; i < expected.length; i++) { if (Number(got[i]) !== expected[i]) return false; }
  return true;
}
app.get('/api/academy/progress', requireUser, async function (req, res) {
  res.setHeader('Cache-Control', 'no-store');
  try {
    await academyInit();
    const d = await academyLoad(req.user.id);
    res.json({ ok: true, completed: d.completed, totalLessons: ACADEMY_CATALOG.length,
      exam: academyExamView(req.user, d.exam), lessons: ACADEMY_CATALOG.map(function (l) { return { id: l.id }; }) });
  } catch (e) { console.warn('[academy/progress]', e && e.message); res.status(503).json({ ok: false, error: 'academy_unavailable' }); }
});
app.get('/api/academy/exam/status', requireUser, async function (req, res) {
  res.setHeader('Cache-Control', 'no-store');
  try {
    await academyInit();
    const d = await academyLoad(req.user.id);
    res.json(Object.assign({ ok: true }, academyExamView(req.user, d.exam)));
  } catch (e) { console.warn('[academy/exam/status]', e && e.message); res.status(503).json({ ok: false, error: 'academy_unavailable' }); }
});
app.post('/api/academy/complete', strictLimiter, requireUser, async function (req, res) {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const b = req.body || {};
    const id = String(b.lessonId || '').trim();
    const expected = ACADEMY_LESSON_ANSWERS[id];
    if (!ACADEMY_BY_ID.has(id) || !expected) return res.status(400).json({ ok: false, error: 'bad_lesson' });
    if (!academyAnswersOk(expected, b.answers)) return res.status(400).json({ ok: false, error: 'wrong_answers' });
    await academyInit();
    const uid = String(req.user.id);
    let inserted = false;
    try {
      const [r] = await pool.query('INSERT INTO academy_progress (user_id, lesson_id, reward, completed_at) VALUES (?,?,0,?)', [uid, id, Date.now()]);
      inserted = !!(r && r.affectedRows);
    } catch (e) { if (e && e.code === 'ER_DUP_ENTRY') inserted = false; else throw e; }
    _academyCache.delete(uid);
    const d = await academyLoad(uid);
    res.json({ ok: true, lessonId: id, alreadyCompleted: !inserted, completed: d.completed, totalLessons: ACADEMY_CATALOG.length });
  } catch (e) { console.warn('[academy/complete]', e && e.message); res.status(503).json({ ok: false, error: 'academy_unavailable' }); }
});
app.post('/api/academy/exam/skip', strictLimiter, requireUser, async function (req, res) {
  res.setHeader('Cache-Control', 'no-store');
  try {
    await academyInit();
    const uid = String(req.user.id), now = Date.now();
    await pool.query('INSERT INTO academy_exam (user_id, attempts, best_score, passed, skipped_at, passed_at, updated_at) VALUES (?,0,0,0,?,0,?) ON DUPLICATE KEY UPDATE skipped_at=VALUES(skipped_at), updated_at=VALUES(updated_at)', [uid, now, now]);
    _academyCache.delete(uid);
    const d = await academyLoad(uid);
    res.json(Object.assign({ ok: true }, academyExamView(req.user, d.exam)));
  } catch (e) { console.warn('[academy/exam/skip]', e && e.message); res.status(503).json({ ok: false, error: 'academy_unavailable' }); }
});
app.post('/api/academy/exam/submit', strictLimiter, requireUser, async function (req, res) {
  res.setHeader('Cache-Control', 'no-store');
  try {
    await academyInit();
    const uid = String(req.user.id);
    const b = req.body || {};
    const ans = Array.isArray(b.answers) ? b.answers : null;
    if (!ans || ans.length !== ACADEMY_EXAM_ANSWERS.length) return res.status(400).json({ ok: false, error: 'bad_answers' });
    let score = 0;
    for (let i = 0; i < ACADEMY_EXAM_ANSWERS.length; i++) { if (Number(ans[i]) === ACADEMY_EXAM_ANSWERS[i]) score++; }
    const [rows] = await pool.query('SELECT attempts, best_score, passed, passed_at FROM academy_exam WHERE user_id=? LIMIT 1', [uid]);
    const cur = (rows && rows[0]) || {};
    const attempts = (Number(cur.attempts) || 0) + 1;
    const best = Math.max(Number(cur.best_score) || 0, score);
    const passed = (Number(cur.passed) || 0) || (score >= ACADEMY_EXAM_PASS ? 1 : 0);
    const passedAt = passed ? (Number(cur.passed_at) || Date.now()) : 0;
    const now = Date.now();
    await pool.query('INSERT INTO academy_exam (user_id, attempts, best_score, passed, skipped_at, passed_at, updated_at) VALUES (?,?,?,?,0,?,?) ON DUPLICATE KEY UPDATE attempts=VALUES(attempts), best_score=VALUES(best_score), passed=VALUES(passed), passed_at=VALUES(passed_at), updated_at=VALUES(updated_at)', [uid, attempts, best, passed, passedAt, now]);
    _academyCache.delete(uid);
    try { logOps(req, { category: 'academy', kind: 'exam_submit', status: passed ? 'ok' : 'info', detail: 'محاولة اختبار الأكاديمية', meta: { score: score, total: ACADEMY_EXAM_ANSWERS.length, attempts: attempts, passed: !!passed } }); } catch (_) {}
    res.json({ ok: true, score: score, total: ACADEMY_EXAM_ANSWERS.length, passed: !!passed, attempts: attempts, bestScore: best, passScore: ACADEMY_EXAM_PASS, required: String(req.user.status || '') === 'approved' && !passed });
  } catch (e) { console.warn('[academy/exam/submit]', e && e.message); res.status(503).json({ ok: false, error: 'academy_unavailable' }); }
});

/* ================= Apex Pay — تحويل فوري بين الأعضاء =================
   - التحويل نفسه يمرّ عبر /api/wallet/withdraw (network = internal) بنفس دفتر المحفظة.
   - هنا فقط: البحث عن المستلم بالبريد الإلكتروني أو رقم الحساب أو كود APX.
   ======================================================================== */
function payMaskEmail(e) { const s = String(e || ''); const i = s.indexOf('@'); if (i < 1) return ''; const n = s.slice(0, i); return (n.length <= 2 ? n.slice(0, 1) : n.slice(0, 2)) + '•••' + s.slice(i); }
app.get('/api/pay/resolve', strictLimiter, requireUser, async function (req, res) {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const q = String((req.query && req.query.q) || '').trim();
    if (!q || q.length > 190) return res.status(400).json({ ok: false, error: 'invalid_query' });
    const me = String(req.user.id);
    let row = null;
    if (/^APX[0-9a-f]{32}$/i.test(q)) {
      const code = normApexCode(q);
      const all = (store && store.db && Array.isArray(store.db.users)) ? store.db.users : [];
      const hit = all.find(function (u) { return normApexCode(u && u.depositAddress) === code; });
      if (hit) row = await dbGetUserById(String(hit.id));
    } else if (/^\d{1,12}$/.test(q)) {
      row = await dbGetUserById(q);
    } else if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(q)) {
      const [rows] = await pool.query('SELECT id, username, name, email, status, frozen, frozen_until FROM users WHERE LOWER(email) = ? LIMIT 1', [q.toLowerCase()]);
      row = (rows && rows[0]) || null;
    } else {
      return res.status(400).json({ ok: false, error: 'invalid_query' });
    }
    if (!row) return res.status(404).json({ ok: false, error: 'not_found' });
    if (String(row.id) === me) return res.status(400).json({ ok: false, error: 'self_recipient' });
    if (row.status === 'banned') return res.status(400).json({ ok: false, error: 'recipient_unavailable' });
    if (row.status !== 'approved') return res.status(400).json({ ok: false, error: 'recipient_not_verified' });
    if (Number(row.frozen) && !(Number(row.frozen_until) && Number(row.frozen_until) < Date.now())) return res.status(400).json({ ok: false, error: 'recipient_unavailable' });
    const su = store.findUserById(String(row.id)) || {};
    const code = normApexCode(su.depositAddress);
    if (!code) return res.status(404).json({ ok: false, error: 'not_found' });
    const name = String(row.name || row.username || '').trim() || String(row.email || '').split('@')[0];
    res.json({ ok: true, user: { id: String(row.id), name: name, code: code, email: payMaskEmail(row.email) } });
  } catch (e) { console.warn('[pay/resolve]', e && e.message); res.status(503).json({ ok: false, error: 'pay_unavailable' }); }
});

/* ================= Apex Earn — الادخار المرن والتجميد بعوائد =================
   - خطة «مرن»: عائد يومي متجدد وسحب في أي وقت.
   - خطة «مجمّد»: 7 / 30 / 90 يوماً بعائد أعلى، التحرير المبكر يعيد رأس المال فقط بدون أرباح.
   - المال يخرج من الرصيد المتاح ويُسجَّل في جدول earn_positions + دفتر wx_ledger (earn_lock).
   - عند التحرير يعود رأس المال + الأرباح المحتسبة إلى المحفظة (earn_redeem).
   ============================================================================ */
const EARN_YEAR_MS = 365 * 24 * 60 * 60 * 1000;
const EARN_BASE = {
  USDT: { flex: 500, d7: 650, d30: 800, d90: 1000, min: '10' },
  APX: { flex: 1200, d7: 1500, d30: 2000, d90: 2800, min: '10' },
  BTC: { flex: 150, d7: 200, d30: 300, d90: 450, min: '0.001' },
  ETH: { flex: 250, d7: 300, d30: 400, d90: 600, min: '0.01' },
  BNB: { flex: 350, d7: 450, d30: 600, d90: 800, min: '0.05' },
  SOL: { flex: 450, d7: 550, d30: 700, d90: 950, min: '0.1' }
};
const EARN_PLANS = [];
Object.keys(EARN_BASE).forEach(function (c) {
  const b = EARN_BASE[c];
  EARN_PLANS.push({ id: c.toLowerCase() + '-flex', currency: c, kind: 'flex', termDays: 0, apyBps: b.flex, minAmount: b.min });
  [7, 30, 90].forEach(function (d) {
    EARN_PLANS.push({ id: c.toLowerCase() + '-lock' + d, currency: c, kind: 'lock', termDays: d, apyBps: b['d' + d], minAmount: b.min });
  });
});
function earnPlanById(id) { const k = String(id || '').toLowerCase(); return EARN_PLANS.find(function (p) { return p.id === k; }) || null; }
function earnPlanLabel(p) { return p.kind === 'flex' ? 'ادخار مرن' : 'تجميد ' + p.termDays + ' يوم'; }
function earnPlanJson(p) { return { id: p.id, currency: p.currency, kind: p.kind, termDays: p.termDays, apyBps: p.apyBps, apyPct: p.apyBps / 100, minAmount: p.minAmount, label: earnPlanLabel(p) }; }
function earnInterestUnits(principalUnits, apyBps, elapsedMs) {
  if (principalUnits <= 0n || elapsedMs <= 0) return 0n;
  return (principalUnits * BigInt(apyBps) * BigInt(elapsedMs)) / (10000n * BigInt(EARN_YEAR_MS));
}
let earnInitP = null;
function earnInit() {
  if (earnInitP) return earnInitP;
  earnInitP = pool.query("CREATE TABLE IF NOT EXISTS earn_positions (id VARCHAR(48) NOT NULL, user_id VARCHAR(64) NOT NULL, currency VARCHAR(16) NOT NULL, plan VARCHAR(12) NOT NULL, term_days INT NOT NULL DEFAULT 0, apy_bps INT NOT NULL, principal DECIMAL(30,8) NOT NULL, status VARCHAR(12) NOT NULL DEFAULT 'active', request_key VARCHAR(96) NOT NULL, redeem_key VARCHAR(96) NULL, started_at BIGINT NOT NULL, ends_at BIGINT NULL, redeemed_at BIGINT NULL, payout DECIMAL(30,8) NOT NULL DEFAULT 0, created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL, PRIMARY KEY (id), UNIQUE KEY uq_earn_request (user_id, request_key), KEY idx_earn_user (user_id, status), KEY idx_earn_redeem (user_id, redeem_key)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4")
    .then(function () { return true; })
    .catch(function (e) { earnInitP = null; throw e; });
  return earnInitP;
}
function earnFinancialSig(x) { return JSON.stringify((x.users || []).map(function (u) { return [String(u.id), u.balances || {}, u.transactions || []]; })); }
function earnLockedUnits(uid, cur) { try { return walletUnits(Number(((lockedBalances(uid) || {})[cur]) || 0)); } catch (_) { return 0n; } }
async function earnLedgerWrite(conn, uid, cur, beforeUnits, afterUnits, lockedUnits, ref, at) {
  const [sums] = await conn.query('SELECT COALESCE(SUM(amount),0) AS balance FROM wx_ledger WHERE user_id=? AND currency=?', [uid, cur]);
  const existing = walletUnitsSigned(String((sums[0] && sums[0].balance != null) ? sums[0].balance : '0'));
  const adjustment = beforeUnits - existing;
  if (adjustment !== 0n) await walletFinancialService.writeLedger(conn, uid, cur, adjustment, 'wallet_baseline', ref, 'توحيد رصيد المحفظة الحالي', at);
  await conn.query('INSERT INTO wx_balances (user_id,currency,balance,updated_at) VALUES (?,?,?,?) ON DUPLICATE KEY UPDATE balance=VALUES(balance),updated_at=VALUES(updated_at)', [uid, cur, walletDecimal(afterUnits), at]);
  await conn.query('INSERT INTO wallets (user_id,currency,balance,locked_balance,updated_at) VALUES (?,?,?,?,NOW()) ON DUPLICATE KEY UPDATE balance=VALUES(balance),locked_balance=VALUES(locked_balance),updated_at=NOW()', [uid, cur, walletDecimal(afterUnits), walletDecimal(lockedUnits || 0n)]);
}
function earnPosJson(row, now) {
  const principal = walletUnits(String(row.principal));
  const apyBps = Number(row.apy_bps) || 0;
  const started = Number(row.started_at) || 0;
  const ends = row.ends_at ? Number(row.ends_at) : 0;
  const active = String(row.status) === 'active';
  const matured = !ends || now >= ends;
  let accrued = 0n;
  let redeemAccrued = 0n;
  if (active) {
    const until = ends ? Math.min(now, ends) : now;
    accrued = earnInterestUnits(principal, apyBps, Math.max(0, until - started));
    redeemAccrued = matured ? accrued : 0n;
  }
  const payoutUnits = active ? principal + redeemAccrued : walletUnits(String(row.payout || '0'));
  return {
    id: String(row.id), currency: String(row.currency), plan: String(row.plan), termDays: Number(row.term_days) || 0,
    apyBps: apyBps, apyPct: apyBps / 100, principal: walletNumber(principal),
    accrued: walletNumber(accrued), redeemAccrued: walletNumber(redeemAccrued), redeemTotal: walletNumber(payoutUnits),
    status: String(row.status), startedAt: started, endsAt: ends, matured: matured,
    early: active && !matured, canRedeem: active, redeemedAt: row.redeemed_at ? Number(row.redeemed_at) : 0
  };
}

/* ---------- الاشتراك: خصم من الرصيد المتاح + فتح مركز ---------- */
async function earnSubscribeTx(uid, planId, amountStr, key) {
  return walletFinancialQueue(async function () {
    let conn, committed = false, commitAttempted = false;
    try {
      conn = await pool.getConnection();
      await conn.beginTransaction();
      const [prev] = await conn.query('SELECT * FROM earn_positions WHERE user_id=? AND request_key=? LIMIT 1', [uid, key]);
      if (prev.length) { await conn.rollback(); return { ok: true, replay: true, position: earnPosJson(prev[0], Date.now()) }; }
      const plan = earnPlanById(planId);
      if (!plan) throw Error('bad_plan');
      let units = 0n;
      try { units = walletUnits(String(amountStr == null ? '' : amountStr).trim()); } catch (_) { throw Error('invalid_amount'); }
      if (units <= 0n) throw Error('invalid_amount');
      if (units < walletUnits(plan.minAmount)) throw Error('amount_too_small');
      const cur = plan.currency;
      const [snap] = await conn.query('SELECT v FROM kv_store WHERE k=? FOR UPDATE', ['apex-data.json']);
      if (!snap.length) throw Error('wallet_snapshot_missing');
      const data = JSON.parse(String(snap[0].v));
      if (earnFinancialSig(data) !== earnFinancialSig(store.db)) throw Error('wallet_reconciliation_required');
      const u = (data.users || []).find(function (x) { return String(x.id) === uid; });
      if (!u) throw Error('account_not_found');
      const bal = walletUnits(Number((u.balances || {})[cur] || 0));
      const lockedU = earnLockedUnits(uid, cur);
      if (bal < units + lockedU) throw Error('insufficient_balance');
      const at = Date.now();
      const pid = 'ern_' + randomBytes(8).toString('hex');
      const after = bal - units;
      const label = earnPlanLabel(plan);
      const nb = {}; nb[cur] = walletNumber(after);
      u.balances = Object.assign({}, u.balances || {}, nb);
      u.transactions = Array.isArray(u.transactions) ? u.transactions : [];
      u.transactions.push({ id: pid, type: 'earn_subscribe', amount: -walletNumber(units), currency: cur, at: at, status: 'completed', requestKey: key, note: 'إيداع Earn — ' + label });
      await earnLedgerWrite(conn, uid, cur, bal, after, lockedU, pid, at);
      await walletFinancialService.writeLedger(conn, uid, cur, -units, 'earn_lock', pid, 'إيداع Earn — ' + label, at);
      const endsAt = plan.termDays ? at + plan.termDays * 86400000 : 0;
      await conn.query('INSERT INTO earn_positions (id,user_id,currency,plan,term_days,apy_bps,principal,status,request_key,started_at,ends_at,payout,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,0,?,?)', [pid, uid, cur, plan.kind, plan.termDays, plan.apyBps, walletDecimal(units), 'active', key, at, endsAt || null, at, at]);
      await conn.query('INSERT INTO kv_store (k,v,updated_at) VALUES (?,?,?) ON DUPLICATE KEY UPDATE v=VALUES(v),updated_at=VALUES(updated_at)', ['apex-data.json', JSON.stringify(data), at]);
      commitAttempted = true; await conn.commit(); committed = true;
      walletFinancialService.mirror(data);
      return { ok: true, position: earnPosJson({ id: pid, currency: cur, plan: plan.kind, term_days: plan.termDays, apy_bps: plan.apyBps, principal: walletDecimal(units), status: 'active', started_at: at, ends_at: endsAt || null }, at), balance: walletNumber(after) };
    } catch (e) {
      if (conn && !committed) { try { await conn.rollback(); } catch (_) {} }
      if (commitAttempted && !committed) {
        try {
          const [rows] = await pool.query('SELECT * FROM earn_positions WHERE user_id=? AND request_key=? LIMIT 1', [uid, key]);
          if (rows.length) {
            const [s2] = await pool.query('SELECT v FROM kv_store WHERE k=? LIMIT 1', ['apex-data.json']);
            if (s2.length) { walletFinancialService.mirror(JSON.parse(String(s2[0].v))); return { ok: true, replay: true, position: earnPosJson(rows[0], Date.now()) }; }
          }
        } catch (_) {}
        throw Error('operation_uncertain');
      }
      throw e;
    } finally { if (conn) conn.release(); }
  });
}

/* ---------- التحرير: إعادة رأس المال + الأرباح إلى الرصيد ---------- */
async function earnRedeemTx(uid, positionId, key) {
  return walletFinancialQueue(async function () {
    let conn, committed = false, commitAttempted = false;
    try {
      conn = await pool.getConnection();
      await conn.beginTransaction();
      const [prev] = await conn.query('SELECT * FROM earn_positions WHERE user_id=? AND redeem_key=? LIMIT 1', [uid, key]);
      if (prev.length) { await conn.rollback(); return { ok: true, replay: true, position: earnPosJson(prev[0], Date.now()) }; }
      const [rows] = await conn.query('SELECT * FROM earn_positions WHERE id=? AND user_id=? FOR UPDATE', [String(positionId || ''), uid]);
      if (!rows.length) throw Error('position_not_found');
      const p = rows[0];
      if (String(p.status) !== 'active') throw Error('already_redeemed');
      const at = Date.now();
      const cur = String(p.currency);
      const principal = walletUnits(String(p.principal));
      const ends = p.ends_at ? Number(p.ends_at) : 0;
      const matured = !ends || at >= ends;
      const started = Number(p.started_at) || 0;
      const elapsed = Math.max(0, (ends ? Math.min(at, ends) : at) - started);
      const accrued = matured ? earnInterestUnits(principal, Number(p.apy_bps) || 0, elapsed) : 0n;
      const payout = principal + accrued;
      const [snap] = await conn.query('SELECT v FROM kv_store WHERE k=? FOR UPDATE', ['apex-data.json']);
      if (!snap.length) throw Error('wallet_snapshot_missing');
      const data = JSON.parse(String(snap[0].v));
      if (earnFinancialSig(data) !== earnFinancialSig(store.db)) throw Error('wallet_reconciliation_required');
      const u = (data.users || []).find(function (x) { return String(x.id) === uid; });
      if (!u) throw Error('account_not_found');
      const bal = walletUnits(Number((u.balances || {})[cur] || 0));
      const lockedU = earnLockedUnits(uid, cur);
      const after = bal + payout;
      const nb = {}; nb[cur] = walletNumber(after);
      u.balances = Object.assign({}, u.balances || {}, nb);
      u.transactions = Array.isArray(u.transactions) ? u.transactions : [];
      u.transactions.push({ id: 'ernr_' + randomBytes(6).toString('hex'), type: 'earn_redeem', amount: walletNumber(payout), currency: cur, at: at, status: 'completed', requestKey: key, positionId: String(p.id), note: 'تحرير Earn — رأس المال ' + walletDecimal(principal) + ' + أرباح ' + walletDecimal(accrued) + ' ' + cur });
      await earnLedgerWrite(conn, uid, cur, bal, after, lockedU, String(p.id), at);
      await walletFinancialService.writeLedger(conn, uid, cur, payout, 'earn_redeem', String(p.id), 'تحرير Earn — رأس المال ' + walletDecimal(principal) + ' + أرباح ' + walletDecimal(accrued), at);
      const [upd] = await conn.query("UPDATE earn_positions SET status='redeemed', redeem_key=?, redeemed_at=?, payout=?, updated_at=? WHERE id=? AND status='active'", [key, at, walletDecimal(payout), at, String(p.id)]);
      if (upd && upd.affectedRows === 0) throw Error('already_redeemed');
      await conn.query('INSERT INTO kv_store (k,v,updated_at) VALUES (?,?,?) ON DUPLICATE KEY UPDATE v=VALUES(v),updated_at=VALUES(updated_at)', ['apex-data.json', JSON.stringify(data), at]);
      commitAttempted = true; await conn.commit(); committed = true;
      walletFinancialService.mirror(data);
      return { ok: true, early: !matured, accrued: walletNumber(accrued), payout: walletNumber(payout), balance: walletNumber(after), position: earnPosJson({ id: p.id, currency: cur, plan: p.plan, term_days: p.term_days, apy_bps: p.apy_bps, principal: p.principal, status: 'redeemed', started_at: p.started_at, ends_at: p.ends_at, redeemed_at: at, payout: walletDecimal(payout) }, at) };
    } catch (e) {
      if (conn && !committed) { try { await conn.rollback(); } catch (_) {} }
      if (commitAttempted && !committed) {
        try {
          const [rows] = await pool.query('SELECT * FROM earn_positions WHERE user_id=? AND redeem_key=? LIMIT 1', [uid, key]);
          if (rows.length) {
            const [s2] = await pool.query('SELECT v FROM kv_store WHERE k=? LIMIT 1', ['apex-data.json']);
            if (s2.length) { walletFinancialService.mirror(JSON.parse(String(s2[0].v))); return { ok: true, replay: true, position: earnPosJson(rows[0], Date.now()) }; }
          }
        } catch (_) {}
        throw Error('operation_uncertain');
      }
      throw e;
    } finally { if (conn) conn.release(); }
  });
}

function earnFail(res, e) {
  const m = String((e && e.message) || e || '');
  const map = {
    bad_plan: 400, invalid_amount: 400, amount_too_small: 400, request_key_required: 400, position_not_found: 404,
    already_redeemed: 409, insufficient_balance: 409, account_not_found: 404, account_not_approved: 403, account_restricted: 403,
    balance_frozen: 403, wallet_storage_unavailable: 503, wallet_reconciliation_required: 503, wallet_snapshot_missing: 503,
    operation_uncertain: 503, wallet_operation_in_progress: 409
  };
  const code = map[m] || 500;
  if (code === 500) console.error('[earn]', m);
  res.status(code).json({ ok: false, error: map[m] ? m : 'server_error' });
}

app.get('/api/earn/plans', requireUser, function (req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ ok: true, plans: EARN_PLANS.map(earnPlanJson) });
});

app.get('/api/earn/me', strictLimiter, requireUser, async function (req, res) {
  res.setHeader('Cache-Control', 'no-store');
  try {
    await earnInit();
    const [rows] = await pool.query('SELECT * FROM earn_positions WHERE user_id=? ORDER BY created_at DESC LIMIT 100', [String(req.user.id)]);
    const now = Date.now();
    const positions = (rows || []).map(function (r) { return earnPosJson(r, now); });
    res.json({ ok: true, now: now, plans: EARN_PLANS.map(earnPlanJson), positions: positions, balances: req.user.balances || {}, locked: lockedBalances(req.user.id) });
  } catch (e) { console.warn('[earn/me]', e && e.message); res.status(503).json({ ok: false, error: 'earn_unavailable' }); }
});

app.post('/api/earn/subscribe', walletFinancialLimiter, requireUser, requireApproved, async function (req, res) {
  try {
    await earnInit();
    const b = req.body || {};
    const key = String(b.requestKey || '').trim();
    if (!key || key.length > 90) return res.status(400).json({ ok: false, error: 'request_key_required' });
    const out = await earnSubscribeTx(String(req.user.id), String(b.planId || ''), b.amount == null ? '' : String(b.amount), key);
    try { logOps(req, { category: 'earn', kind: 'subscribe', status: 'ok', detail: 'إيداع في Earn', meta: { planId: String(b.planId || ''), amount: String(b.amount || '') } }); } catch (_) {}
    res.json(out);
  } catch (e) { earnFail(res, e); }
});

app.post('/api/earn/redeem', walletFinancialLimiter, requireUser, requireApproved, async function (req, res) {
  try {
    await earnInit();
    const b = req.body || {};
    const key = String(b.requestKey || '').trim();
    if (!key || key.length > 90) return res.status(400).json({ ok: false, error: 'request_key_required' });
    const out = await earnRedeemTx(String(req.user.id), String(b.positionId || ''), key);
    try { logOps(req, { category: 'earn', kind: 'redeem', status: 'ok', detail: 'تحرير مركز Earn', meta: { positionId: String(b.positionId || '') } }); } catch (_) {}
    res.json(out);
  } catch (e) { earnFail(res, e); }
});

/* ================= نظام الإحالات (Referral Program) ================= */
const REFERRAL_CURRENCY = 'USDT';
// جائزة السحب على الإحالات = 100 USDT. تُمنح يدوياً من لوحة الإدارة لفائز واحد فقط لكل إحالة.
const REFERRAL_PRIZE = (() => { const n = Number(process.env.REFERRAL_PRIZE_USDT || 100); return (isFinite(n) && n > 0) ? Math.min(n, 10000) : 0; })();
// أُلغي المنح التلقائي (كان 5 USDT لكل صديق) — الإدارة وحدها تختار الفائز.
const REFERRAL_REWARD = 0;
const REFERRAL_CODE_RE = /^[A-Z0-9]{5,20}$/;
function normalizeReferralCode(v) {
  const s = String(v || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  return REFERRAL_CODE_RE.test(s) ? s : '';
}
function genReferralCode(uid) {
  const base = Number(uid || 0).toString(36).toUpperCase().padStart(3, '0').slice(-4);
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let rand = '';
  for (let i = 0; i < 4; i++) rand += alphabet[Math.floor(Math.random() * alphabet.length)];
  return ('APX' + base + rand).slice(0, 16);
}
function referralCookie(req) {
  try {
    const raw = String((req.headers && req.headers.cookie) || '');
    for (const part of raw.split(';')) {
      const i = part.indexOf('=');
      if (i < 0) continue;
      if (part.slice(0, i).trim() === 'apex_ref') {
        let v = part.slice(i + 1).trim();
        try { v = decodeURIComponent(v); } catch (_) {}
        return normalizeReferralCode(v);
      }
    }
  } catch (e) {}
  return '';
}
function referralBaseUrl(req) {
  let base = String(process.env.PUBLIC_BASE_URL || process.env.APP_BASE_URL || '').trim();
  if (!base) {
    const proto = String((req.headers && req.headers['x-forwarded-proto']) || req.protocol || 'https').split(',')[0].trim();
    const host = String((req.headers && (req.headers['x-forwarded-host'] || req.headers.host)) || 'localhost').split(',')[0].trim();
    base = proto + '://' + host;
  }
  return base.replace(/\/+$/, '');
}
async function ensureReferralCode(userId) {
  const id = Number(userId);
  const [rows] = await pool.query('SELECT referral_code FROM users WHERE id = ? LIMIT 1', [id]);
  if (!rows.length) return '';
  if (rows[0].referral_code && REFERRAL_CODE_RE.test(String(rows[0].referral_code))) return String(rows[0].referral_code);
  for (let i = 0; i < 8; i++) {
    const code = genReferralCode(id);
    try {
      await pool.query("UPDATE users SET referral_code = ? WHERE id = ? AND (referral_code IS NULL OR referral_code = '')", [code, id]);
      const [r2] = await pool.query('SELECT referral_code FROM users WHERE id = ? LIMIT 1', [id]);
      if (r2[0] && r2[0].referral_code) return String(r2[0].referral_code);
    } catch (e) { if (!e || e.code !== 'ER_DUP_ENTRY') throw e; }
  }
  return '';
}
function refMaskName(v) {
  const s = String(v || '').trim();
  if (!s) return 'صديق';
  const p = s.split(/\s+/);
  return p.length > 1 ? (p[0] + ' ' + p[1].charAt(0) + '.') : (s.slice(0, 2) + '…');
}
function refMaskEmail(v) {
  const s = String(v || '').trim();
  const i = s.indexOf('@');
  if (i <= 0) return '';
  return s.slice(0, Math.min(2, i)) + '•••' + s.slice(i);
}
// أُلغي المنح التلقائي: لم يعد هناك رصيد يُضاف عند توثيق الصديق. الإدارة تختار الفائز يدوياً.
async function settleReferralReward() { return false; }
// منح جائزة السحب (100 USDT) لصاحب الدعوة — تنفّذها الإدارة فقط من لوحة الإدارة، مرة واحدة لكل إحالة.
async function awardReferralPrize(referralId, adminLabel) {
  const amount = REFERRAL_PRIZE;
  if (!(amount > 0)) return { ok: false, error: 'prize_disabled' };
  try {
    const [rows] = await pool.query("SELECT r.id, r.referrer_id, r.referred_id, r.status, r.credited_at, u.name AS referrer_name, u.email AS referrer_email, u.status AS referrer_status FROM referrals r JOIN users u ON u.id = r.referrer_id WHERE r.id = ? LIMIT 1", [Number(referralId)]);
    const r = rows[0];
    if (!r) return { ok: false, error: 'not_found' };
    if (Number(r.credited_at) > 0) return { ok: false, error: 'already_awarded' };
    const now = Date.now();
    const [up] = await pool.query('UPDATE referrals SET credited_at = ?, reward_amount = ?, reward_currency = ? WHERE id = ? AND credited_at = 0', [now, amount, REFERRAL_CURRENCY, r.id]);
    if (!up || !up.affectedRows) return { ok: false, error: 'already_awarded' };
    try {
      try { store.ensureUser(String(r.referrer_id), { uid: Number(r.referrer_id), name: r.referrer_name || '', email: r.referrer_email || '', status: r.referrer_status || 'approved' }); } catch (_) {}
      store.addDeposit(r.referrer_id, { amount: amount, currency: REFERRAL_CURRENCY, kind: 'referral_prize', from: 'REFERRAL_PRIZE', fromName: 'جائزة السحب — الإحالات', note: 'جائزة السحب على ' + amount + ' ' + REFERRAL_CURRENCY + ' — اختيار الإدارة' });
      store.addTransaction(r.referrer_id, { type: 'referral_prize', amount: amount, currency: REFERRAL_CURRENCY, counterparty: 'جائزة السحب — الإحالات', note: 'جائزة السحب على ' + amount + ' ' + REFERRAL_CURRENCY });
      store.addNotification(r.referrer_id, { title: '🏆 جائزة السحب — ' + amount + ' ' + REFERRAL_CURRENCY, kind: 'money', body: 'مبروك! اخترتك الإدارة للفوز بجائزة السحب على ' + amount + ' ' + REFERRAL_CURRENCY + ' بعد دعوتك أصدقاءك. تمت إضافة الجائزة إلى رصيدك.' });
    } catch (e) {
      await pool.query('UPDATE referrals SET credited_at = 0, reward_amount = 0 WHERE id = ? AND credited_at = ?', [r.id, now]).catch(() => {});
      throw e;
    }
    try { logOps(null, { user: { id: String(r.referrer_id) }, category: 'referral', kind: 'referral_prize', status: 'ok', detail: 'جائزة السحب على الإحالات', meta: { referralId: r.id, amount: amount, currency: REFERRAL_CURRENCY, admin: adminLabel || 'admin' } }); } catch (e) {}
    return { ok: true, referralId: r.id, referrerId: r.referrer_id, amount: amount, currency: REFERRAL_CURRENCY };
  } catch (e) { console.warn('[referral] award', e && e.message); return { ok: false, error: 'award_failed' }; }
}
// عند اعتماد حساب: إن كان مُحالاً من صديق → يُعلَّم «داخل السحب». لا تُمنح أي جائزة تلقائياً.
async function qualifyReferral(referredId) {
  try {
    const id = Number(referredId);
    const [rows] = await pool.query("SELECT id FROM referrals WHERE referred_id = ? AND status = 'pending' LIMIT 1", [id]);
    if (!rows.length) return;
    await pool.query("UPDATE referrals SET status = 'qualified', qualified_at = ? WHERE referred_id = ? AND status = 'pending'", [Date.now(), id]);
  } catch (e) { console.warn('[referral] qualify', e && e.message); }
}
// أُلغي المنح التلقائي لصاحب الدعوة — لا شيء يُمنح عند الاعتماد؛ الإدارة تختار الفائز.
async function settleReferrer() { return; }

// حفظ كود الإحالة من رابط الدعوة (register.html?ref=CODE) في كوكي لمدة 30 يوماً
app.use((req, res, next) => {
  try {
    if ((req.method === 'GET' || req.method === 'HEAD') && /\.html?$/i.test(String(req.path || ''))) {
      const ref = normalizeReferralCode((req.query && (req.query.ref || req.query.referral || req.query.invite)) || '');
      if (ref) {
        const secure = String(process.env.RENDER || process.env.NODE_ENV || '').length > 0 || String(process.env.COOKIE_SECURE || '') === '1';
        res.append('Set-Cookie', 'apex_ref=' + encodeURIComponent(ref) + '; Path=/; SameSite=Lax; Max-Age=' + (30 * 24 * 3600) + (secure ? '; Secure' : ''));
      }
    }
  } catch (e) {}
  next();
});

// بيانات صفحة الإحالة: الكود + الرابط + الإحصائيات + قائمة الأصدقاء
app.get('/api/referral/me', requireUser, async (req, res) => {
  try {
    await identitySchemaReady;
    const uid = Number(req.user.uid);
    const code = await ensureReferralCode(uid);
    const [rows] = await pool.query(
      'SELECT r.id, r.status, r.created_at, r.qualified_at, r.credited_at, r.reward_amount, r.reward_currency, u.name, u.username, u.email, u.status AS user_status ' +
      'FROM referrals r LEFT JOIN users u ON u.id = r.referred_id WHERE r.referrer_id = ? ORDER BY r.created_at DESC LIMIT 100', [uid]);
    const invited = rows.map(function (r) {
      return {
        id: r.id,
        name: refMaskName(r.name || r.username),
        email: refMaskEmail(r.email),
        status: r.credited_at ? 'rewarded' : (r.status === 'qualified' ? 'qualified' : 'pending'),
        accountStatus: r.user_status || 'pending',
        reward: r.credited_at ? Number(r.reward_amount) : 0,
        rewardCurrency: r.reward_currency || REFERRAL_CURRENCY,
        createdAt: Number(r.created_at) || 0,
        qualifiedAt: Number(r.qualified_at) || 0,
        creditedAt: Number(r.credited_at) || 0,
      };
    });
    const rewarded = invited.filter(function (x) { return x.status === 'rewarded'; });
    const totalReward = rewarded.reduce(function (s, x) { return s + (Number(x.reward) || 0); }, 0);
    const [meRows] = await pool.query('SELECT referred_by, status FROM users WHERE id = ? LIMIT 1', [uid]);
    const me = meRows[0] || {};
    const myStatus = String(me.status || 'pending');
    let referrerName = '';
    if (me.referred_by) {
      const [pr] = await pool.query('SELECT name, username FROM users WHERE id = ? LIMIT 1', [Number(me.referred_by)]);
      referrerName = refMaskName(pr[0] && (pr[0].name || pr[0].username));
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true, code,
      link: referralBaseUrl(req) + '/register.html?ref=' + encodeURIComponent(code),
      reward: { amount: REFERRAL_PRIZE, currency: REFERRAL_CURRENCY, manual: true },
      stats: {
        invited: invited.length,
        pending: invited.filter(function (x) { return x.status === 'pending'; }).length,
        qualified: invited.filter(function (x) { return x.status === 'qualified'; }).length,
        rewarded: rewarded.length,
        totalReward: +totalReward.toFixed(2),
        currency: REFERRAL_CURRENCY,
      },
      invited,
      referred: !!me.referred_by,
      canApply: !me.referred_by && myStatus !== 'approved',
      accountStatus: myStatus,
      referrerName,
    });
  } catch (e) {
    console.error('[referral/me]', e && e.message);
    res.status(503).json({ ok: false, error: 'referral_unavailable' });
  }
});

// إدخال كود إحالة لحساب قائم (مرة واحدة، لغير المُحالين سابقاً)
app.post('/api/referral/apply', requireUser, async (req, res) => {
  let conn;
  try {
    await identitySchemaReady;
    const uid = Number(req.user.uid);
    const code = normalizeReferralCode((req.body || {}).code);
    if (!code) return res.status(400).json({ ok: false, error: 'bad_code' });
    const [meRows] = await pool.query('SELECT referred_by, status FROM users WHERE id = ? LIMIT 1', [uid]);
    if (!meRows.length) return res.status(404).json({ ok: false, error: 'not_found' });
    if (meRows[0].referred_by) return res.status(409).json({ ok: false, error: 'already_referred' });
    if (String(meRows[0].status) === 'approved') return res.status(409).json({ ok: false, error: 'already_approved' });
    const [rr] = await pool.query('SELECT id, name, username FROM users WHERE referral_code = ? LIMIT 1', [code]);
    const ref = rr[0];
    if (!ref) return res.status(404).json({ ok: false, error: 'code_not_found' });
    if (Number(ref.id) === uid) return res.status(400).json({ ok: false, error: 'self_referral' });
    const [exists] = await pool.query('SELECT id FROM referrals WHERE referred_id = ? LIMIT 1', [uid]);
    if (exists.length) return res.status(409).json({ ok: false, error: 'already_referred' });
    conn = await pool.getConnection();
    await conn.beginTransaction();
    await conn.query('UPDATE users SET referred_by = ? WHERE id = ? AND referred_by IS NULL', [ref.id, uid]);
    await conn.query('INSERT INTO referrals (referrer_id, referred_id, code, status, created_at) VALUES (?,?,?,?,?)', [ref.id, uid, code, 'pending', Date.now()]);
    await conn.commit(); conn.release(); conn = null;
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, referrerName: refMaskName(ref.name || ref.username) });
  } catch (e) {
    if (conn) { await conn.rollback().catch(() => {}); conn.release(); }
    if (e && e.code === 'ER_DUP_ENTRY') return res.status(409).json({ ok: false, error: 'already_referred' });
    console.error('[referral/apply]', e && e.message);
    res.status(503).json({ ok: false, error: 'referral_unavailable' });
  }
});

/* ================= إدارة الإحالات (لوحة الإدارة) =================
   GET  /api/admin/referrals            → من شارك؟ كم صديق سجّل عبر رابطه؟ ومن دخل السحب ومن فاز؟
   POST /api/admin/referrals/:id/award  → منح جائزة السحب (100 USDT) يدوياً لإحالة يختارها الأدمن. */
app.get('/api/admin/referrals', strictLimiter, requireAdmin, async (req, res) => {
  try {
    await identitySchemaReady;
    const [rows] = await pool.query(
      'SELECT r.id, r.referrer_id, r.code, r.status, r.created_at, r.qualified_at, r.credited_at, r.reward_amount, r.reward_currency, ' +
      'p.name AS referrer_name, p.username AS referrer_username, p.email AS referrer_email, p.referral_code AS referrer_code, p.status AS referrer_status, ' +
      'u.name AS referred_name, u.username AS referred_username, u.email AS referred_email, u.status AS referred_status, u.created_at AS referred_created_at ' +
      'FROM referrals r JOIN users p ON p.id = r.referrer_id LEFT JOIN users u ON u.id = r.referred_id ' +
      'ORDER BY r.created_at DESC LIMIT 3000');
    const map = new Map();
    for (const r of rows) {
      const rid = Number(r.referrer_id);
      let g = map.get(rid);
      if (!g) {
        g = {
          referrerId: rid,
          name: r.referrer_name || r.referrer_username || ('# ' + rid),
          email: r.referrer_email || '',
          code: r.referrer_code || '',
          accountStatus: r.referrer_status || '',
          invited: 0, qualified: 0, awarded: 0, totalAwarded: 0, friends: [],
        };
        map.set(rid, g);
      }
      const awarded = Number(r.credited_at) > 0;
      const qualified = awarded || r.status === 'qualified';
      g.invited += 1;
      if (qualified) g.qualified += 1;
      if (awarded) { g.awarded += 1; g.totalAwarded += Number(r.reward_amount) || 0; }
      g.friends.push({
        id: Number(r.id),
        name: r.referred_name || r.referred_username || '—',
        email: r.referred_email || '',
        accountStatus: r.referred_status || 'pending',
        status: awarded ? 'rewarded' : (r.status === 'qualified' ? 'qualified' : 'pending'),
        createdAt: Number(r.created_at) || 0,
        qualifiedAt: Number(r.qualified_at) || 0,
        awardedAt: Number(r.credited_at) || 0,
        amount: awarded ? Number(r.reward_amount) || 0 : 0,
        currency: r.reward_currency || REFERRAL_CURRENCY,
      });
    }
    const groups = Array.from(map.values()).sort(function (a, b) { return (b.invited - a.invited) || (a.name > b.name ? 1 : -1); });
    const totals = groups.reduce(function (t, g) { t.referrers += 1; t.invited += g.invited; t.qualified += g.qualified; t.awarded += g.awarded; t.totalAwarded += g.totalAwarded; return t; }, { referrers: 0, invited: 0, qualified: 0, awarded: 0, totalAwarded: 0 });
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, prize: { amount: REFERRAL_PRIZE, currency: REFERRAL_CURRENCY }, groups: groups, totals: totals, generatedAt: Date.now() });
  } catch (e) { console.error('[admin/referrals]', e && e.message); res.status(503).json({ ok: false, error: 'referral_unavailable' }); }
});

app.post('/api/admin/referrals/:id/award', strictLimiter, requireAdmin, async (req, res) => {
  try {
    await identitySchemaReady;
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ ok: false, error: 'bad_referral_id' });
    const out = await awardReferralPrize(id, (req.admin && (req.admin.email || req.admin.name)) || 'admin');
    if (!out.ok) {
      const code = out.error === 'already_awarded' ? 409 : (out.error === 'not_found' ? 404 : (out.error === 'prize_disabled' ? 400 : 503));
      return res.status(code).json({ ok: false, error: out.error });
    }
    try {
      const [rr] = await pool.query('SELECT p.email AS referrer_email, p.name AS referrer_name, p.id AS referrer_id FROM referrals r JOIN users p ON p.id = r.referrer_id WHERE r.id = ? LIMIT 1', [id]);
      const pr = rr[0] || {};
      store.logAdmin && store.logAdmin({ admin: 'admin', action: 'referral_award', targetId: String(pr.referrer_id || out.referrerId || ''), targetEmail: pr.referrer_email || '', targetName: pr.referrer_name || '', note: 'منح جائزة السحب على الإحالات ' + out.amount + ' ' + out.currency + ' (إحالة #' + id + ')' });
    } catch (e) {}
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, referralId: out.referralId, amount: out.amount, currency: out.currency });
  } catch (e) { console.error('[admin/referrals/award]', e && e.message); res.status(503).json({ ok: false, error: 'award_failed' }); }
});

/* ================= تداول الأسهم والتمويل التقليدي (Stocks / TradFi) =================
   · الخصم والإيداع من رصيد USDT الرسمي في المحفظة (store.applyDeltas → الدفتر + wallets).
   · الحيازات في جدول stock_holdings، والأوامر والسجل في stock_orders.
   · عمولة المنصّة 0.20% تُحسب على الخادم فقط (STOCK_FEE_RATE).
   · تنفيذ أوامر السوق بآخر سعر موثوق؛ أوامر محدّدة تُنفَّذ تلقائياً عند بلوغ السعر.
   ================================================================================ */
const STOCK_FEE_RATE = 0.002; // عمولة ثابتة 0.20% على كل عملية بيع أو شراء أسهم
const STOCK_MARKET_CC = { us: 'USD', hk: 'HKD' };
const STOCK_CODE_RE = /^[A-Z0-9.]{1,12}$/;
const STOCK_SYMBOL_RE = /^[A-Z0-9.:_-]{1,24}$/;
let _stockTradeTail = Promise.resolve();
function stockTradeSerial(fn) { const job = _stockTradeTail.then(fn, fn); _stockTradeTail = job.catch(() => {}); return job; }
function stockMkt(v) { return String(v || 'us').toLowerCase() === 'hk' ? 'hk' : 'us'; }
function stockCode(v) { const c = String(v || '').trim().toUpperCase().replace(/[^A-Z0-9.]/g, ''); return STOCK_CODE_RE.test(c) ? c : ''; }
function stockR8(x) { const n = Number(x); return isFinite(n) ? Number(n.toFixed(8)) : 0; }
function stockQty(v) { const n = Number(v); return isFinite(n) ? Number(n.toFixed(10)) : 0; }
function stockYahooSymbol(code, market) {
  if (market === 'hk') { let c = String(code).replace(/\D/g, ''); if (c.length === 3) c = '0' + c; if (c.length < 3) c = c.padStart(4, '0'); return c + '.HK'; }
  return String(code).replace(/^.*:/, '');
}
let _hkdUsd = { v: 0, at: 0 };
async function stockHkdUsd() {
  if (_hkdUsd.v > 0 && Date.now() - _hkdUsd.at < 3600 * 1000) return _hkdUsd.v;
  try {
    const ctl = new AbortController(), tm = setTimeout(() => ctl.abort(), 8000);
    let r; try { r = await fetch('https://query1.finance.yahoo.com/v8/finance/chart/HKDUSD=X?interval=1d&range=1d', { signal: ctl.signal, headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 12) AppleWebKit/537.36', Accept: 'application/json' } }); } finally { clearTimeout(tm); }
    if (r.ok) { const j = await r.json(); const p = Number(j && j.chart && j.chart.result && j.chart.result[0] && j.chart.result[0].meta && j.chart.result[0].meta.regularMarketPrice); if (p > 0.05 && p < 0.3) { _hkdUsd = { v: p, at: Date.now() }; return p; } }
  } catch (e) {}
  return _hkdUsd.v || 0.128;
}
const _stockPxCache = new Map();
async function stockYahooQuote(code, market) {
  const key = market + ':' + code;
  const hit = _stockPxCache.get(key);
  if (hit && Date.now() - hit.at < 12000) return hit;
  const sym = stockYahooSymbol(code, market);
  const url = 'https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(sym) + '?interval=1d&range=1d';
  const ctl = new AbortController(), tm = setTimeout(() => ctl.abort(), 8000);
  try {
    let r; try { r = await fetch(url, { signal: ctl.signal, headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 12) AppleWebKit/537.36', Accept: 'application/json' } }); } finally { clearTimeout(tm); }
    if (!r.ok) throw Error('http_' + r.status);
    const j = await r.json();
    const res0 = (j && j.chart && j.chart.result && j.chart.result[0]) || {};
    const meta = res0.meta || {};
    const price = Number(meta.regularMarketPrice), prev = Number(meta.chartPreviousClose || meta.previousClose);
    if (!(price > 0)) throw Error('no_price');
    const out = { price, currency: String(meta.currency || STOCK_MARKET_CC[market] || 'USD').toUpperCase(), prevClose: prev > 0 ? prev : price, at: Date.now() };
    if (_stockPxCache.size > 400) _stockPxCache.clear();
    _stockPxCache.set(key, out);
    return out;
  } catch (e) { clearTimeout(tm); throw e; }
}
function stockInternalToken(uid) {
  try {
    const id = Number(uid); if (!id) return '';
    const sid = getActiveSid(id); if (!sid) return '';
    const payload = String(id) + '.' + (Date.now() + 2 * 60 * 1000) + '.' + sid;
    const sig = createHmac('sha256', SESSION_SECRET).update(payload).digest();
    return b64url(payload) + '.' + b64url(sig);
  } catch (e) { return ''; }
}
/* أسعار المنصّة نفسها المستخدمة في العرض (نفس مصدر صفحة الأسهم) عبر مسار الشعار الداخلي. */
async function stockPlatformQuotes(uid, symbols) {
  const out = {};
  try {
    const tok = stockInternalToken(uid);
    if (!tok || !symbols || !symbols.length) return out;
    const ctl = new AbortController(), tm = setTimeout(() => ctl.abort(), 7000);
    let r; try {
      r = await fetch('http://127.0.0.1:' + PORT + '/api/stocks/quotes?symbols=' + encodeURIComponent(symbols.join(',')), { signal: ctl.signal, headers: { Authorization: 'Bearer ' + tok, Accept: 'application/json' } });
    } finally { clearTimeout(tm); }
    if (!r.ok) return out;
    const j = await r.json();
    const q = (j && j.quotes) || {};
    for (const s of symbols) { const x = q[s]; const p = Number(x && x.price); if (p > 0) out[s] = { price: p, changePct: Number(x.changePct) || 0 }; }
  } catch (e) {}
  return out;
}
async function stockQuote(uid, code, market, symbol) {
  let q = null;
  if (symbol) {
    const m = await stockPlatformQuotes(uid, [symbol]);
    const p = m[symbol];
    if (p && p.price > 0) q = { price: p.price, currency: STOCK_MARKET_CC[market] || 'USD', source: 'platform' };
  }
  if (!q) {
    try { const y = await stockYahooQuote(code, market); q = { price: y.price, currency: y.currency || STOCK_MARKET_CC[market] || 'USD', source: 'yahoo' }; } catch (e) { q = null; }
  }
  if (!q || !(q.price > 0)) return null;
  const cc = String(q.currency || STOCK_MARKET_CC[market] || 'USD').toUpperCase();
  let usd = q.price;
  if (cc !== 'USD') { const fx = await stockHkdUsd(); usd = q.price * fx; }
  if (!(usd > 0)) return null;
  q.priceUsd = usd; q.currency = cc;
  return q;
}
async function stockReservedUsdt(uid, exec) {
  const q = exec || pool;
  const [rows] = await q.query("SELECT COALESCE(SUM(reserve_usd),0) AS r FROM stock_orders WHERE user_id = ? AND status = 'open' AND side = 'buy'", [Number(uid)]);
  return Number(rows[0] && rows[0].r) || 0;
}
async function stockReservedQty(uid, code, market, exec) {
  const q = exec || pool;
  const [rows] = await q.query("SELECT COALESCE(SUM(qty),0) AS r FROM stock_orders WHERE user_id = ? AND code = ? AND market = ? AND status = 'open' AND side = 'sell'", [Number(uid), code, market]);
  return Number(rows[0] && rows[0].r) || 0;
}
async function stockAvailableUsdt(uid) {
  const su = store.findUserById(String(uid));
  const bal = Number((su && su.balances || {}).USDT) || 0;
  const spotLocked = Number((lockedBalances(uid) || {}).USDT) || 0;
  const stockLocked = await stockReservedUsdt(uid);
  return Math.max(0, bal - spotLocked - stockLocked);
}
async function stockHolding(uid, code, market) {
  const [rows] = await pool.query('SELECT qty, avg_cost_usd, name, symbol FROM stock_holdings WHERE user_id = ? AND code = ? AND market = ? LIMIT 1', [Number(uid), code, market]);
  return rows[0] || null;
}
async function stockAddHolding(uid, code, market, symbol, name, qty, priceUsd, feeUsd) {
  const [rows] = await pool.query('SELECT qty, avg_cost_usd FROM stock_holdings WHERE user_id = ? AND code = ? AND market = ? LIMIT 1', [uid, code, market]);
  const costUsd = qty * priceUsd + (Number(feeUsd) || 0);
  if (!rows.length) {
    await pool.query('INSERT INTO stock_holdings (user_id, code, market, symbol, name, qty, avg_cost_usd, updated_at) VALUES (?,?,?,?,?,?,?,?)', [uid, code, market, symbol || '', name || code, stockQty(qty), stockR8(costUsd / qty), Date.now()]);
    return;
  }
  const oldQty = Number(rows[0].qty) || 0, oldAvg = Number(rows[0].avg_cost_usd) || 0;
  const newQty = oldQty + qty;
  const newAvg = newQty > 0 ? (oldQty * oldAvg + costUsd) / newQty : 0;
  await pool.query("UPDATE stock_holdings SET qty = ?, avg_cost_usd = ?, symbol = COALESCE(NULLIF(?, ''), symbol), name = COALESCE(NULLIF(?, ''), name), updated_at = ? WHERE user_id = ? AND code = ? AND market = ?", [stockQty(newQty), stockR8(newAvg), symbol || '', name || '', Date.now(), uid, code, market]);
}
async function stockReduceHolding(uid, code, market, qty) {
  const [rows] = await pool.query('SELECT qty FROM stock_holdings WHERE user_id = ? AND code = ? AND market = ? LIMIT 1', [uid, code, market]);
  const oldQty = rows.length ? Number(rows[0].qty) || 0 : 0;
  const left = oldQty - qty;
  if (left < -1e-9) return false;
  if (left <= 1e-9) await pool.query('DELETE FROM stock_holdings WHERE user_id = ? AND code = ? AND market = ?', [uid, code, market]);
  else await pool.query('UPDATE stock_holdings SET qty = ?, updated_at = ? WHERE user_id = ? AND code = ? AND market = ?', [stockQty(left), Date.now(), uid, code, market]);
  return true;
}
function stockOrderOut(r) {
  if (!r) return null;
  return {
    id: String(r.id), code: r.code, market: r.market, symbol: r.symbol || '', name: r.name || r.code,
    side: r.side, orderType: r.order_type, qty: Number(r.qty) || 0,
    limitPrice: r.limit_price == null ? null : Number(r.limit_price),
    fillPrice: r.fill_price == null ? null : Number(r.fill_price),
    fillPriceUsd: r.fill_price_usd == null ? null : Number(r.fill_price_usd),
    feeUsd: Number(r.fee_usd) || 0, totalUsd: Number(r.total_usd) || 0,
    reserveUsd: Number(r.reserve_usd) || 0, status: r.status,
    createdAt: Number(r.created_at) || 0, filledAt: Number(r.filled_at) || 0,
  };
}
const STOCK_ORDER_COLS = 'id, code, market, symbol, name, side, order_type, qty, limit_price, fill_price, fill_price_usd, fee_usd, total_usd, reserve_usd, status, created_at, filled_at';
async function stockRowById(id) {
  const [rows] = await pool.query('SELECT ' + STOCK_ORDER_COLS + ' FROM stock_orders WHERE id = ? LIMIT 1', [id]);
  return rows[0] || null;
}
function stockNotify(uid, title, body, kind) {
  try { store.addNotification(String(uid), { title: title, body: body, kind: kind || 'trade' }); } catch (e) {}
}
function stockTx(uid, type, amount, code, note) {
  try { store.addTransaction(String(uid), { type: type, amount: amount, currency: 'USDT', counterparty: code, note: note }); } catch (e) {}
}

/* ---- محفظة الأسهم: أرصدة USDT + الحيازات + الطلبات المفتوحة + السجل ---- */
app.get('/api/stocks/trade/portfolio', requireUser, async (req, res) => {
  try {
    await identitySchemaReady;
    const uid = Number(req.user.uid);
    const [hrows] = await pool.query('SELECT code, market, symbol, name, qty, avg_cost_usd, updated_at FROM stock_holdings WHERE user_id = ? AND qty > 0 ORDER BY updated_at DESC LIMIT 200', [uid]);
    const [orows] = await pool.query("SELECT " + STOCK_ORDER_COLS + " FROM stock_orders WHERE user_id = ? AND status = 'open' ORDER BY created_at DESC LIMIT 100", [uid]);
    const [trows] = await pool.query("SELECT " + STOCK_ORDER_COLS + " FROM stock_orders WHERE user_id = ? AND status IN ('filled','canceled') ORDER BY created_at DESC LIMIT 60", [uid]);
    const syms = [];
    hrows.forEach(function (r) { if (r.symbol) syms.push(r.symbol); });
    const qmap = syms.length ? await stockPlatformQuotes(uid, Array.from(new Set(syms))) : {};
    const holdings = [];
    let fx = 0;
    for (const r of hrows) {
      const qty = Number(r.qty) || 0, avg = Number(r.avg_cost_usd) || 0;
      const market = stockMkt(r.market), code = r.code;
      const qp = r.symbol ? qmap[r.symbol] : null;
      let native = qp ? qp.price : 0, pxUsd = native;
      if (native > 0) {
        if (market === 'hk') { if (!fx) fx = await stockHkdUsd(); pxUsd = native * fx; }
      } else {
        try {
          const y = await stockYahooQuote(code, market);
          native = y.price;
          if (String(y.currency || STOCK_MARKET_CC[market]).toUpperCase() !== 'USD') { if (!fx) fx = await stockHkdUsd(); pxUsd = y.price * fx; }
          else pxUsd = y.price;
        } catch (e) { native = 0; pxUsd = 0; }
      }
      const valueUsd = qty * pxUsd, costUsd = qty * avg;
      holdings.push({
        code: code, market: market, name: r.name || code, symbol: r.symbol || '',
        qty: qty, avgCostUsd: avg,
        price: native, priceUsd: pxUsd, currency: STOCK_MARKET_CC[market] || 'USD',
        valueUsd: stockR8(valueUsd), costUsd: stockR8(costUsd),
        pnlUsd: stockR8(valueUsd - costUsd),
        pnlPct: costUsd > 0 ? stockR8((valueUsd - costUsd) / costUsd * 100) : 0,
      });
    }
    const balUsdt = Number((((store.findUserById(String(uid)) || {}).balances || {}).USDT)) || 0;
    const spotLocked = Number((lockedBalances(uid) || {}).USDT) || 0;
    const stockLocked = await stockReservedUsdt(uid);
    res.setHeader('Cache-Control', 'no-store');
    const hkdUsd = await stockHkdUsd();
    res.json({
      ok: true, feeRate: STOCK_FEE_RATE, fx: { HKDUSD: hkdUsd },
      usdt: {
        balance: stockR8(balUsdt),
        locked: stockR8(spotLocked + stockLocked),
        available: stockR8(Math.max(0, balUsdt - spotLocked - stockLocked)),
        stockReserved: stockR8(stockLocked),
      },
      holdings: holdings,
      orders: orows.map(stockOrderOut),
      trades: trows.map(stockOrderOut),
      summary: {
        holdingsValueUsd: stockR8(holdings.reduce(function (s, h) { return s + h.valueUsd; }, 0)),
        holdingsCostUsd: stockR8(holdings.reduce(function (s, h) { return s + h.costUsd; }, 0)),
        pnlUsd: stockR8(holdings.reduce(function (s, h) { return s + h.pnlUsd; }, 0)),
      },
    });
  } catch (e) {
    console.error('[stocks/portfolio]', e && e.message);
    res.status(503).json({ ok: false, error: 'portfolio_unavailable' });
  }
});

/* ---- إنشاء أمر: سوق (تنفيذ فوري) أو محدد (يبقى مفتوحاً ويُنفَّذ عند بلوغ السعر) ---- */
app.post('/api/stocks/trade/order', requireUser, async (req, res) => {
  try {
    await identitySchemaReady;
    const uid = Number(req.user.uid);
    const b = req.body || {};
    const code = stockCode(b.code), market = stockMkt(b.market);
    const rawSym = String(b.symbol || '').trim().toUpperCase();
    const symbol = STOCK_SYMBOL_RE.test(rawSym) ? rawSym : '';
    const name = (String(b.name || code).trim().slice(0, 120)) || code;
    const side = b.side === 'sell' ? 'sell' : 'buy';
    const orderType = b.orderType === 'limit' ? 'limit' : 'market';
    const qty = Number(b.qty);
    const limitPrice = Number(b.limitPrice);
    const requestKey = String(b.requestKey || '').trim().slice(0, 80) || ('stk-' + Date.now() + '-' + randomBytes(6).toString('hex'));
    if (!code) return res.status(400).json({ ok: false, error: 'bad_code' });
    if (!(qty > 0) || !isFinite(qty) || qty > 100000000) return res.status(400).json({ ok: false, error: 'bad_qty' });
    if (orderType === 'limit' && (!(limitPrice > 0) || !isFinite(limitPrice) || limitPrice > 100000000)) return res.status(400).json({ ok: false, error: 'bad_price' });

    const result = await stockTradeSerial(async () => {
      const [dup] = await pool.query('SELECT ' + STOCK_ORDER_COLS + ' FROM stock_orders WHERE user_id = ? AND request_key = ? LIMIT 1', [uid, requestKey]);
      if (dup.length) return { ok: true, order: stockOrderOut(dup[0]), replayed: true };
      const quote = await stockQuote(uid, code, market, symbol);
      if (!quote) return { ok: false, code: 503, error: 'quote_unavailable' };
      const px = quote.price, pxUsd = quote.priceUsd, currency = quote.currency;
      const now = Date.now();

      if (orderType === 'market') {
        const grossUsd = pxUsd * qty;
        if (grossUsd > 1e9) return { ok: false, code: 400, error: 'too_large' };
        const feeUsd = stockR8(grossUsd * STOCK_FEE_RATE);
        if (side === 'buy') {
          const totalUsd = stockR8(grossUsd + feeUsd);
          const avail = await stockAvailableUsdt(uid);
          if (avail + 1e-6 < totalUsd) return { ok: false, code: 400, error: 'insufficient_balance' };
          const u = store.applyDeltas(String(uid), { USDT: -totalUsd });
          if (!u) return { ok: false, code: 400, error: 'insufficient_balance' };
          try { await stockAddHolding(uid, code, market, symbol, name, qty, pxUsd, feeUsd); }
          catch (e) { try { store.applyDeltas(String(uid), { USDT: totalUsd }); } catch (_) {} throw e; }
          const [ins] = await pool.query('INSERT INTO stock_orders (user_id, code, market, symbol, name, side, order_type, qty, limit_price, fill_price, fill_price_usd, filled_qty, fee_usd, total_usd, reserve_usd, status, request_key, created_at, updated_at, filled_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
            [uid, code, market, symbol, name, 'buy', 'market', stockQty(qty), null, px, stockR8(pxUsd), stockQty(qty), feeUsd, totalUsd, 0, 'filled', requestKey, now, now, now]);
          try { recordCommission({ amount: feeUsd, currency: 'USDT', userId: uid, userName: req.user.name || '', source: 'stocks' }); } catch (e) {}
          stockTx(uid, 'stock_buy', -totalUsd, code, 'شراء ' + qty + ' ' + code + ' @ ' + px + ' ' + currency + ' — العمولة ' + feeUsd + ' USDT');
          stockNotify(uid, 'تم تنفيذ أمر الشراء', 'اشتريت ' + qty + ' ' + code + ' بسعر ' + px + ' ' + currency + ' — الإجمالي ' + totalUsd + ' USDT (العمولة ' + feeUsd + ' USDT).');
          return { ok: true, order: stockOrderOut(await stockRowById(ins.insertId)), message: 'تم تنفيذ الشراء' };
        }
        const netUsd = stockR8(grossUsd - feeUsd);
        if (netUsd < 0) return { ok: false, code: 400, error: 'bad_qty' };
        const hold = await stockHolding(uid, code, market);
        const held = hold ? Number(hold.qty) || 0 : 0;
        const reserved = await stockReservedQty(uid, code, market);
        if (held - reserved + 1e-9 < qty) return { ok: false, code: 400, error: 'insufficient_qty' };
        const u = store.applyDeltas(String(uid), { USDT: netUsd });
        if (!u) return { ok: false, code: 400, error: 'wallet_unavailable' };
        const okH = await stockReduceHolding(uid, code, market, qty);
        if (!okH) { try { store.applyDeltas(String(uid), { USDT: -netUsd }); } catch (e) {} return { ok: false, code: 400, error: 'insufficient_qty' }; }
        const [ins] = await pool.query('INSERT INTO stock_orders (user_id, code, market, symbol, name, side, order_type, qty, limit_price, fill_price, fill_price_usd, filled_qty, fee_usd, total_usd, reserve_usd, status, request_key, created_at, updated_at, filled_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
          [uid, code, market, symbol, (hold && hold.name) || name, 'sell', 'market', stockQty(qty), null, px, stockR8(pxUsd), stockQty(qty), feeUsd, netUsd, 0, 'filled', requestKey, now, now, now]);
        try { recordCommission({ amount: feeUsd, currency: 'USDT', userId: uid, userName: req.user.name || '', source: 'stocks' }); } catch (e) {}
        stockTx(uid, 'stock_sell', netUsd, code, 'بيع ' + qty + ' ' + code + ' @ ' + px + ' ' + currency + ' — بعد العمولة ' + netUsd + ' USDT');
        stockNotify(uid, 'تم تنفيذ أمر البيع', 'بعت ' + qty + ' ' + code + ' بسعر ' + px + ' ' + currency + ' — صافي المبلغ ' + netUsd + ' USDT (العمولة ' + feeUsd + ' USDT).');
        return { ok: true, order: stockOrderOut(await stockRowById(ins.insertId)), message: 'تم تنفيذ البيع' };
      }

      // أمر محدّد: يبقى مفتوحاً. يشترط الشراء حجز قيمته بالـ USDT، والبيع حجز نفس الكمية من السهم.
      if (side === 'buy') {
        const reserveUsd = stockR8(qty * limitPrice * (pxUsd / px) * (1 + STOCK_FEE_RATE));
        if (reserveUsd > 1e9) return { ok: false, code: 400, error: 'too_large' };
        const avail = await stockAvailableUsdt(uid);
        if (avail + 1e-6 < reserveUsd) return { ok: false, code: 400, error: 'insufficient_balance' };
        const [ins] = await pool.query('INSERT INTO stock_orders (user_id, code, market, symbol, name, side, order_type, qty, limit_price, fill_price, fill_price_usd, filled_qty, fee_usd, total_usd, reserve_usd, status, request_key, created_at, updated_at, filled_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
          [uid, code, market, symbol, name, 'buy', 'limit', stockQty(qty), limitPrice, null, null, 0, 0, 0, reserveUsd, 'open', requestKey, now, now, 0]);
        return { ok: true, order: stockOrderOut(await stockRowById(ins.insertId)), message: 'تم حفظ أمر الشراء المحدّد' };
      }
      const hold = await stockHolding(uid, code, market);
      const held = hold ? Number(hold.qty) || 0 : 0;
      const reserved = await stockReservedQty(uid, code, market);
      if (held - reserved + 1e-9 < qty) return { ok: false, code: 400, error: 'insufficient_qty' };
      const [ins] = await pool.query('INSERT INTO stock_orders (user_id, code, market, symbol, name, side, order_type, qty, limit_price, fill_price, fill_price_usd, filled_qty, fee_usd, total_usd, reserve_usd, status, request_key, created_at, updated_at, filled_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        [uid, code, market, symbol, (hold && hold.name) || name, 'sell', 'limit', stockQty(qty), limitPrice, null, null, 0, 0, 0, 0, 'open', requestKey, now, now, 0]);
      return { ok: true, order: stockOrderOut(await stockRowById(ins.insertId)), message: 'تم حفظ أمر البيع المحدّد' };
    });
    if (!result.ok) return res.status(result.code || 400).json({ ok: false, error: result.error });
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, order: result.order, message: result.message || '', replayed: !!result.replayed });
  } catch (e) {
    console.error('[stocks/order]', e && e.message);
    res.status(503).json({ ok: false, error: 'order_failed' });
  }
});

/* ---- إلغاء أمر محدّد مفتوح (يُحرَّر الحجز فوراً) ---- */
app.post('/api/stocks/trade/cancel', requireUser, async (req, res) => {
  try {
    await identitySchemaReady;
    const uid = Number(req.user.uid);
    const id = Number((req.body || {}).id);
    if (!(id > 0)) return res.status(400).json({ ok: false, error: 'bad_order' });
    const out = await stockTradeSerial(async () => {
      const [rows] = await pool.query('SELECT id FROM stock_orders WHERE id = ? AND user_id = ? AND status = ? LIMIT 1', [id, uid, 'open']);
      if (!rows.length) return { ok: false, code: 404, error: 'not_found' };
      const [up] = await pool.query("UPDATE stock_orders SET status = 'canceled', reserve_usd = 0, updated_at = ? WHERE id = ? AND user_id = ? AND status = 'open'", [Date.now(), id, uid]);
      if (!up.affectedRows) return { ok: false, code: 409, error: 'already_done' };
      return { ok: true };
    });
    if (!out.ok) return res.status(out.code || 400).json({ ok: false, error: out.error });
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true });
  } catch (e) {
    console.error('[stocks/cancel]', e && e.message);
    res.status(503).json({ ok: false, error: 'cancel_failed' });
  }
});

/* ---- مطابقة الأوامر المحدّدة: كل 20 ثانية تُفحص الأسعار وتُنفَّذ عند بلوغ السعر ---- */
let _stockMatching = false;
async function stockMatchOpenOrders() {
  if (_stockMatching) return;
  _stockMatching = true;
  try {
    await identitySchemaReady;
    const [rows] = await pool.query("SELECT " + STOCK_ORDER_COLS + " FROM stock_orders WHERE status = 'open' AND order_type = 'limit' ORDER BY created_at ASC LIMIT 80");
    if (!rows.length) return;
    const groups = new Map();
    for (const r of rows) {
      const k = r.market + ':' + r.code;
      if (!groups.has(k)) groups.set(k, { uid: r.user_id, market: r.market, code: r.code });
    }
    for (const g of groups.values()) {
      const q = await stockQuote(g.uid, g.code, g.market, '');
      if (!q) continue;
      const px = q.price, pxUsd = q.priceUsd, currency = q.currency;
      for (const r of rows) {
        if (r.market !== g.market || r.code !== g.code) continue;
        await stockTradeSerial(async () => {
          const [cur] = await pool.query('SELECT ' + STOCK_ORDER_COLS + ' FROM stock_orders WHERE id = ? AND status = ? LIMIT 1', [r.id, 'open']);
          if (!cur.length) return;
          const o = cur[0];
          const lim = Number(o.limit_price) || 0;
          const qty = Number(o.qty) || 0;
          const uid = Number(o.user_id);
          const now = Date.now();
          if (o.side === 'buy') {
            if (!(px <= lim + 1e-9)) return;
            const grossUsd = pxUsd * qty;
            const feeUsd = stockR8(grossUsd * STOCK_FEE_RATE);
            const totalUsd = stockR8(grossUsd + feeUsd);
            if (totalUsd > Number(o.reserve_usd) * 1.005 + 0.000001) return; // حماية إضافية (سماحية تقلّب سعر الصرف)
            const su = store.findUserById(String(uid));
            const bal = Number((su && su.balances || {}).USDT) || 0;
            const spotLocked = Number((lockedBalances(uid) || {}).USDT) || 0;
            if (bal - spotLocked + 1e-6 < totalUsd) {
              await pool.query("UPDATE stock_orders SET status = 'canceled', reserve_usd = 0, updated_at = ? WHERE id = ?", [now, o.id]);
              stockNotify(uid, 'أُلغي أمر معلّق', 'تعذّر تنفيذ أمر ' + (o.side === 'buy' ? 'الشراء' : 'البيع') + ' المحدّد لعدم كفاية الرصيد المتاح.', 'trade');
              return;
            }
            const u = store.applyDeltas(String(uid), { USDT: -totalUsd });
            if (!u) {
              await pool.query("UPDATE stock_orders SET status = 'canceled', reserve_usd = 0, updated_at = ? WHERE id = ?", [now, o.id]);
              return;
            }
            await stockAddHolding(uid, o.code, o.market, o.symbol || '', o.name || o.code, qty, pxUsd, feeUsd);
            await pool.query("UPDATE stock_orders SET status = 'filled', fill_price = ?, fill_price_usd = ?, filled_qty = ?, fee_usd = ?, total_usd = ?, reserve_usd = 0, updated_at = ?, filled_at = ? WHERE id = ?", [px, stockR8(pxUsd), stockQty(qty), feeUsd, totalUsd, now, now, o.id]);
            try { recordCommission({ amount: feeUsd, currency: 'USDT', userId: uid, userName: '', source: 'stocks' }); } catch (e) {}
            stockTx(uid, 'stock_buy', -totalUsd, o.code, 'تنفيذ أمر شراء محدّد: ' + qty + ' ' + o.code + ' @ ' + px + ' ' + currency);
            stockNotify(uid, 'تم تنفيذ أمرك المعلّق', 'تم شراء ' + qty + ' ' + o.code + ' بسعر ' + px + ' ' + currency + ' — الإجمالي ' + totalUsd + ' USDT.');
            return;
          }
          // sell limit
          if (!(px >= lim - 1e-9)) return;
          const hold = await stockHolding(uid, o.code, o.market);
          const held = hold ? Number(hold.qty) || 0 : 0;
          const reservedAll = await stockReservedQty(uid, o.code, o.market);
          if (held - (reservedAll - qty) + 1e-9 < qty) {
            await pool.query("UPDATE stock_orders SET status = 'canceled', reserve_usd = 0, updated_at = ? WHERE id = ?", [now, o.id]);
            stockNotify(uid, 'أُلغي أمر معلّق', 'تعذّر تنفيذ أمر البيع المحدّد لعدم كفاية الكمية المتاحة.', 'trade');
            return;
          }
          const grossUsd = pxUsd * qty;
          const feeUsd = stockR8(grossUsd * STOCK_FEE_RATE);
          const netUsd = stockR8(grossUsd - feeUsd);
          if (netUsd < 0) return;
          const u = store.applyDeltas(String(uid), { USDT: netUsd });
          if (!u) return;
          const okH = await stockReduceHolding(uid, o.code, o.market, qty);
          if (!okH) { try { store.applyDeltas(String(uid), { USDT: -netUsd }); } catch (e) {} return; }
          await pool.query("UPDATE stock_orders SET status = 'filled', fill_price = ?, fill_price_usd = ?, filled_qty = ?, fee_usd = ?, total_usd = ?, reserve_usd = 0, updated_at = ?, filled_at = ? WHERE id = ?", [px, stockR8(pxUsd), stockQty(qty), feeUsd, netUsd, now, now, o.id]);
          try { recordCommission({ amount: feeUsd, currency: 'USDT', userId: uid, userName: '', source: 'stocks' }); } catch (e) {}
          stockTx(uid, 'stock_sell', netUsd, o.code, 'تنفيذ أمر بيع محدّد: ' + qty + ' ' + o.code + ' @ ' + px + ' ' + currency);
          stockNotify(uid, 'تم تنفيذ أمرك المعلّق', 'تم بيع ' + qty + ' ' + o.code + ' بسعر ' + px + ' ' + currency + ' — صافي المبلغ ' + netUsd + ' USDT.');
        });
      }
    }
  } catch (e) { console.warn('[stocks/matcher]', e && e.message); }
  finally { _stockMatching = false; }
}
setInterval(function () { stockMatchOpenOrders(); }, 20000).unref?.();

/* ---- إعدادات سريعة (العمولة) ---- */
app.get('/api/stocks/trade/config', requireUser, async (req, res) => {
  let fx = 0;
  try { fx = await stockHkdUsd(); } catch (e) {}
  res.setHeader('Cache-Control', 'no-store');
  res.json({ ok: true, feeRate: STOCK_FEE_RATE, currency: 'USDT', fx: { HKDUSD: fx } });
});


// ---- Static frontend ----
// تخزين المتصفّح: الأصول الثابتة (صور/CSS/JS/خطوط) تُخزّن أسبوعاً فيالمتصفّح
// فلا يُعاد تحميلها عند الزيارة العائدة (أكبر توفير لأن الصور كثيرة وثقيلة).
// صفحات HTML تبقى «no-cache» (تُراجَع دائماً وتردّ 304 إن لم تتغيّر) لتظلّ محدّثة بعد النشر.

// ================= حماية صفحات الموقع (Page Guard) =================
// قبل تقديم أي ملف من public نتحقّق: هل الطالب مسجّل دخول فعلاً؟
// كان المجلد كلّه مكشوفاً عبر express.static، فأي شخص يكتب /wallet.html
// أو /admin.html في شريط العنوان يفتح الصفحة بلا تسجيل دخول.
// الحل: قائمة صفحات عامة مسموحة صراحةً، وكل ما عداها يتطلّب توكناً موقّعاً صالحاً.
const PUBLIC_PAGES = new Set([
  'index.html', 'login.html', 'register.html', 'landing.html', 'Landing.html',
  'guide.html', 'quick-start.html', 'markets.html', 'trading.html', 'futures.html', 'square-guide.html',
  'square-stats.html', 'reset-password.html', 'verify.html', 'terms.html',
  'privacy.html', '404.html', 'offline.html', 'trast.html', 'favicon.ico', 'robots.txt',
]);
// تنبيه: أي صفحة جديدة تُضاف لاحقاً تُعتبر محمية تلقائياً إلا إذا أُدرجت هنا.
// الصفحات المحمية الحالية: wallet, admin, settings, profile,
// deposit, withdraw, transfer, copy, square, assets, convert, notifications ...

// اقبل التوكن من هيدر Authorization أو من الكوكي (cookie) — الصفحات تُفتح
// في المتصفّح فلا تحمل هيدر، لكن قد يحمل المتصفّح كوكي apex_token.
function tokenFromRequest(req) {
  const h = String(req.headers.authorization || '');
  let tok = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
  if (!tok) {
    const raw = String(req.headers.cookie || '');
    for (const part of raw.split(';')) {
      const i = part.indexOf('=');
      if (i < 0) continue;
      const k = part.slice(0, i).trim();
      if (k === 'apex_token' || k === 'apex_session') {
        try { tok = decodeURIComponent(part.slice(i + 1).trim()); } catch (e) { tok = part.slice(i + 1).trim(); }
        break;
      }
    }
  }
  // بعض الصفحات ترسل التوكن كبارامتر عند الانتقال (window.location + '?t=' )
  // Query-string tokens are intentionally not accepted.
  return tok;
}

async function pageIsAuthed(req) {
  const tok = verifyUserToken(tokenFromRequest(req));
  if (!tok) return false;
  if (!sidAccepted(tok.id, tok.sid)) return false;   // جهاز آخر سجّل دخوله
  try {
    const dbu = await dbGetUserById(tok.id);
    if (!dbu) return false;
    await maybeExpireTempBan(dbu);
    return dbu.status !== 'banned';
  } catch (_) { return false; }
}

app.use(async (req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  const rawPath = String(req.path || '/');
  if (rawPath.startsWith('/api/')) return next();          // الـAPI يحمي نفسه بـrequireUser

  // هل المطلوب ملف HTML؟ (الصفحة الجذرية تُعامَل كـ index.html)
  let name = rawPath === '/' ? 'index.html' : rawPath.replace(/^\/+/, '');
  // صفحة الهبوط العامة: فتح المنصة بلا حساب (تُطلب إضافة ?guest=1 من الواجهة)
  const isGuestHome = /^index\.html$/i.test(name) && String(req.query.guest || '') === '1';
  if (!/\.html?$/i.test(name)) return next();              // أصول ثابتة (css/js/صور) تمرّ

  const leaf = name.split('/').pop().toLowerCase();
  if (PUBLIC_PAGES.has(leaf)) return next();               // صفحات عامة لا تحتاج دخولاً
  if (isGuestHome) {                                        // الرئيسية للزائر (بلا بيانات حساب)
    res.setHeader('Cache-Control', 'no-store');
    return next();
  }
  if (await pageIsAuthed(req)) return next();                    // مسجّل دخول → اسمح

  // غير مسجّل حاول فتح صفحة محمية: أعِده لتسجيل الدخول مع وجهته
  const fullUrl = String(req.originalUrl || ('/' + name)).replace(/^\/+/, '');
  const nxt = encodeURIComponent('/' + fullUrl);
  res.setHeader('Cache-Control', 'no-store');
  return res.redirect(302, 'login.html?next=' + nxt);
});

// Arriving notification toast on authenticated platform pages, after page auth.
const toastPages=new Set(['index.html','pay.html','earn.html','merchant.html','notifications.html','wallet.html','markets.html','trading.html','futures.html','assets.html','deposit.html','withdraw.html','transfer.html','convert.html','copy.html','square.html','profile.html','settings.html']);
app.use((req,res,next)=>{
  if(req.method!=='GET'||String(req.query.guest||'')==='1')return next();
  const name=req.path==='/'?'index.html':String(req.path||'').replace(/^\//,'');
  if(!toastPages.has(name))return next();
  try{const file=join(__dirname,'public',name);if(!existsSync(file))return next();let html=readFileSync(file,'utf8');
    if(['deposit.html','withdraw.html','wallet.html','futures.html'].includes(name)&&!html.includes('account-theme.js'))html=html.replace(/<\/head\s*>/i,'<script src="account-theme.js?v=final-20261211-3" defer></script></head>');
    if(name==='index.html'&&!html.includes('account-balance-client.js'))html=html.replace(/<\/body\s*>/i,'<script src="account-balance-client.js?v=final-20261211-3"></script></body>');
    if(!html.includes('notification-toast.js'))html=html.replace(/<\/body\s*>/i,'<link rel="stylesheet" href="notification-toast.css?v=console-2"><script src="notification-toast.js?v=console-2"></script></body>');
    if(!html.includes('platform-freeze.js'))html=html.replace(/<\/body\s*>/i,'<script src="platform-freeze.js?v=freeze-1"></script></body>');
    if(!html.includes('academy-exam.js'))html=html.replace(/<\/body\s*>/i,'<script src="academy-exam.js?v=exam-1"></script></body>');
    if(['markets.html','trading.html'].includes(name)&&!html.includes('market-list-cleanup.js'))html=html.replace(/<\/body\s*>/i,'<script src="market-list-cleanup.js?v=catalog-5"></script></body>');
    if(name==='trading.html'){
      if(!html.includes('trading-pairs-client.js'))html=html.replace(/<\/body\s*>/i,'<script src="trading-pairs-client.js?v=pairs-7"></script></body>');
      html=html.replace(/trading-ai-client\.js\?v=[^"']+/g,'trading-ai-client.js?v=market-6');
      if(!html.includes('apx-ico.js'))html=html.replace(/<\/body\s*>/i,'<script src="apx-ico.js?v=market-6"></script></body>');
      if(!html.includes('apx-favorites.js'))html=html.replace(/<\/body\s*>/i,'<script src="apx-favorites.js?v=market-6"></script></body>');
    }
    res.setHeader('Cache-Control','private, no-cache');res.type('html').send(html);
  }catch(e){next();}
});

app.use(express.static(join(__dirname, 'public'), {
  etag: true,
  lastModified: true,
  maxAge: '7d',
  setHeaders: (res, filePath) => {
    if (/\.html?$/i.test(filePath) || /\.(js|css|json)$/i.test(filePath)) {
      res.setHeader('Cache-Control', 'no-cache');
    } else {
      res.setHeader('Cache-Control', 'public, max-age=604800, stale-while-revalidate=86400');
    }
  },
}));

app.listen(PORT, DEV_OTP_ENABLED ? '127.0.0.1' : '0.0.0.0', () => {
    console.log('Server is running');
});
// ---- OTP تأكيد السحب + تسجيل الدخول ----
// مخزنان مستقلان (بالذاكرة): رمز 6 خانات، صالح 5 دقائق، 5 محاولات.
const withdrawOtps = new OtpStore({ ttlMs: 5 * 60 * 1000, maxTries: 5 });
// رمز الدخول: 59 ثانية فقط، و3 محاولات للرمز الواحد (الحماية الحقيقية في loginGuard)
const loginGuard = new DbLoginGuard({ pool });
const loginOtps = new DbOtpStore({ pool, scope: 'login', ttlMs: LOGIN_OTP_TTL_MS, maxTries: 3,
  hashSecret: process.env.OTP_HASH_SECRET || SESSION_SECRET, guard: loginGuard });
// رمز تأكيد تغيير البريد (يُرسَل للبريد الجديد) — مُفتاح بمعرّف المستخدم
const emailChangeOtps = new OtpStore({ ttlMs: 5 * 60 * 1000, maxTries: 5 });
// رمز إعادة تعيين كلمة المرور (نسيت كلمة المرور) — مُفتاح بالبريد الإلكتروني
const passwordResetOtps = new OtpStore({ ttlMs: 15 * 60 * 1000, maxTries: 5 });
// حالة إصدار الرمز لكل بريد: 'mail' (أُرسل بالبريد فعلاً) أو 'screen' (يُعرض على الشاشة)
// — تُقرأ داخل صفحة "نسيت كلمة المرور" فقط، ولا تُكشف لأي زائر آخر.
const _resetOtpChannel = new Map();
const RESET_CHANNEL_TTL = 20 * 60 * 1000;
function resetOtpChannelOf(email) {
  const r = _resetOtpChannel.get(String(email || '').toLowerCase());
  if (!r) return null;
  if (Date.now() > r.at + RESET_CHANNEL_TTL) { _resetOtpChannel.delete(String(email || '').toLowerCase()); return null; }
  return r.channel;
}
// البريد يُعتبر "مُضبوطاً" فقط إن كان هناك مفتاح إرسال حقيقي + قدرة إرسال.
// (mailer.js كان يعيد configured=true دائماً حتى بلا مفتاح — وهذا سبب الرسالة الخاطئة)
function mailReallyConfigured() {
  try {
    // mailer.js كان يعيد true دائماً حتى بلا مفتاح → نتحقق من وجود مفتاح فعلي
    const keys = ['EMAIL_USER', 'EMAIL_PASS', 'SMTP_PASS', 'BREVO_API_KEY', 'SENDGRID_API_KEY', 'RESEND_API_KEY', 'MAIL_API_KEY',
      'SMTP_HOST', 'MAIL_HOST', 'SMTP_USER', 'MAIL_USER', 'MAIL_USERNAME', 'GMAIL_USER'];
    if (!keys.some(function (k) { return String(process.env[k] || '').trim().length > 4; })) return false;
    return !!isMailerConfigured();
  } catch (e) { return false; }
}
// الإرسال الفعلي: إن نجح → 'mail'، وإلا → 'screen' (لا نُوهم المستخدم ببريد لم يُرسل)
async function deliverResetOtp(email, code, mins) {
  const key = String(email || '').toLowerCase();
  try {
    if (!mailReallyConfigured()) throw new Error('mail_unavailable');
    const sent = await sendMail({ to: email, subject: 'إعادة تعيين كلمة المرور - Apex',
      text: 'رمز إعادة تعيين كلمة المرور: ' + code + '\nصالح لمدة ' + mins + ' دقيقة. لا تشاركه مع أحد.' });
    if (sent === false) throw new Error('mail_unavailable');
    _resetOtpChannel.set(key, { channel: 'mail', at: Date.now() });
    return 'mail';
  } catch (e) {
    passwordResetOtps.clear(key);
    throw new Error('mail_unavailable');
  }
}

// ---- نسيت كلمة المرور: الخطوة 1 — البحث عن البريد ثم إرسال رمز ----
// بطلب المستخدم: نكشف صراحةً إن كان البريد غير مسجّل (404 not_found)،
// وإن وُجد أُرسل الرمز تلقائياً.
app.post('/api/auth/forgot-password', strictLimiter, async (req, res) => {
  try {
    const email = String((req.body || {}).email || '').trim().toLowerCase();
    if (!EMAIL_RE.test(email) || email.length > 160) return res.status(400).json({ error: 'bad_email' });
    const user = await dbGetUserByEmail(email);
    if (!user) return res.status(404).json({ error: 'not_found' });
    const { code, expiresInSec } = passwordResetOtps.issue(email, { uid: user.id });
    const mins = Math.max(1, Math.round(expiresInSec / 60));
    const channel = await deliverResetOtp(user.email || email, code, mins);
    try { logSecurity(req, { user: { id: String(user.id), uid: user.id, name: user.name || user.username || user.email, email: user.email }, kind: 'password_reset_requested', severity: 'warning', detail: 'طلب إعادة تعيين كلمة المرور (نسيت كلمة المرور) — قناة: ' + channel }); } catch (e) {}
    res.json({ ok: true, sent: true, channel, expiresInSec });
  } catch (err) {
    console.error('forgot-password error:', err.message);
    res.status(500).json({ error: 'forgot_failed' });
  }
});

// ---- قراءة الرمز لعرضه على شاشة الاستعادة نفسها ----
// لا يُعاد الرمز إلا لصفحة "نسيت كلمة المرور" (ترويسة داخلية يضعها المتصفح
// نفسه، لا يستطيع موقع خارجي تزويرها) وخلال دقائق قليلة من إرساله.
// /api/auth/reset-password/code is blocked by the emergency security gate.

// ---- التحقق المسبق من الرمز (6 خانات) قبل الانتقال لشاشة كلمة المرور ----
// المحاولة الخاطئة تُحسب على نفس عدّاد الرمز (5 محاولات) ولا تُستهلك عند النجاح هنا.
app.post('/api/auth/reset-password/check', strictLimiter, (req, res) => {
  try {
    const email = String((req.body || {}).email || '').trim().toLowerCase();
    const code = String((req.body || {}).code || '').trim();
    if (!EMAIL_RE.test(email)) return res.status(400).json({ error: 'bad_email' });
    const vr = passwordResetOtps.check(email, code);
    if (!vr.ok) return res.status(400).json({ error: vr.error, triesLeft: vr.triesLeft });
    return res.json({ ok: true });
  } catch (err) {
    console.error('reset-password/check error:', err.message);
    res.status(500).json({ error: 'check_failed' });
  }
});

// Development OTP/password bypass routes have been removed.

// ---- نسيت كلمة المرور: الخطوة 2 — التحقق من الرمز وتعيين كلمة مرور جديدة ----
app.post('/api/auth/reset-password', strictLimiter, async (req, res) => {
  try {
    const email = String((req.body || {}).email || '').trim().toLowerCase();
    const code = String((req.body || {}).code || '').trim();
    const newPassword = String((req.body || {}).newPassword || '');
    if (!EMAIL_RE.test(email)) return res.status(400).json({ error: 'bad_email' });
    // سياسة كلمة المرور: 8 أحرف على الأقل + كبير + صغير + رقم + رمز
    const pw = newPassword;
    if (pw.length < 8 || pw.length > 200) return res.status(400).json({ error: 'weak_password' });
    {
      const need = {
        upper: /[A-Z\u0621-\u064A]/.test(pw),
        lower: /[a-z\u0621-\u064A]/.test(pw),
        digit: /[0-9]/.test(pw),
        symbol: /[^A-Za-z0-9\u0621-\u064A\s]/.test(pw),
      };
      const hasArabic = /[\u0621-\u064A]/.test(pw);
      if (hasArabic && !/[A-Za-z]/.test(pw)) { need.upper = need.lower = true; }
      if (!need.upper || !need.lower || !need.digit || !need.symbol) {
        return res.status(400).json({ error: 'weak_password' });
      }
    }
    const vr = passwordResetOtps.verify(email, code);
    if (!vr.ok) return res.status(400).json({ error: vr.error });
    const user = await dbGetUserByEmail(email);
    if (!user || String(vr.meta.uid) !== String(user.id)) return res.status(400).json({ error: 'otp_invalid' });
    await pool.query('UPDATE users SET password = ? WHERE id = ?', [hashPassword(newPassword), user.id]);
    try { store.addNotification && store.addNotification(String(user.id), { title: 'تغيير كلمة المرور', kind: 'security', body: 'تمّت إعادة تعيين كلمة مرور حسابك بنجاح. إن لم تكن أنت، تواصل مع الدعم فوراً.' }); } catch (e) {}
    try { logSecurity(req, { user: { id: String(user.id), uid: user.id, name: user.name || user.username || user.email, email: user.email }, kind: 'password_reset_done', severity: 'warning', detail: 'تمّت إعادة تعيين كلمة المرور بنجاح' }); } catch (e) {}
    try { await sendMail({ to: user.email, subject: 'تم تغيير كلمة المرور - Apex', text: 'تمّ تغيير كلمة مرور حسابك بنجاح. إن لم تكن أنت من قام بذلك، تواصل مع الدعم فوراً.' }); } catch (e) {}
    try { _resetOtpChannel.delete(email); } catch (e) {}
    try { revokeActiveSid(user.id); } catch (e) {}
    res.json({ ok: true });
  } catch (err) {
    console.error('reset-password error:', err.message);
    res.status(500).json({ error: 'reset_failed' });
  }
});

// Database reachability guard for withdrawals. A probe is not a transaction/commit guarantee.
async function probeWithdrawalDatabase(){
  if(PERSIST_RO)throw Error('withdraw_storage_read_only');
  if(futuresService?.failed)throw Error('withdraw_storage_reconciliation');
  const [rows]=await pool.query({sql:'SELECT 1 AS connection_ok',timeout:5000});
  if(!rows?.length||Number(rows[0].connection_ok)!==1)throw Error('withdraw_database_unavailable');
}
async function requireWithdrawalDatabase(req,res,next){
  try{await probeWithdrawalDatabase();return next();}
  catch(_){res.setHeader('Cache-Control','no-store');return res.status(503).json({ok:false,error:'withdraw_database_unavailable',message:'تعذّر التحقق من اتصال قاعدة البيانات. لم يُنفّذ طلب السحب.'});}
}
app.get('/api/wallet/database-status',strictLimiter,requireUser,async(req,res)=>{
  res.setHeader('Cache-Control','no-store');
  try{await probeWithdrawalDatabase();return res.json({ok:true,connected:true,checkedAt:Date.now()});}
  catch(_){return res.status(503).json({ok:false,connected:false,error:'withdraw_database_unavailable'});}
});

// طلب رمز OTP لتأكيد السحب (يُرسل بالبريد + إشعار داخل التطبيق)
app.post('/api/wallet/withdraw/request-otp',walletFinancialLimiter,requireUser,requireApproved,walletFinancialReady,requireWithdrawalDatabase,async(req,res)=>{
 try{res.json(await walletFinancialService.prepareWithdrawal(req.user,req.body||{}));}catch(e){walletFinancialError(res,e);}
});
app.post('/api/wallet/withdraw',walletFinancialLimiter,requireUser,requireApproved,walletFinancialReady,requireWithdrawalDatabase,async(req,res)=>{
 try{res.json(await walletFinancialService.execute(req.user,req.body||{},'withdraw',(id,cur)=>Number((lockedBalances(id)||{})[cur])||0));}catch(e){walletFinancialError(res,e);}
});
