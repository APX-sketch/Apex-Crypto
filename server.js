import {adminInbox, pruneExpiredAdminNotifications, deleteAdminNotification, ADMIN_NOTIFICATION_TTL} from './lib/admin-notifications-policy.js';
// server.js
// Express server: pulls prices from Binance on the server side, caches them,
// and serves them to clients. Clients read from THIS server, not from Binance.
// Hardened with rate limiting, security headers (helmet) and CORS.

import express from 'express';
import { installFutures } from './lib/futures-router.js';
import { createTradingAiRouter } from './lib/trading-ai-router.js';
import otpDemoRouter from './otp-demo-router.js';
import helmet from 'helmet';
import cors from 'cors';
import rateLimit from 'express-rate-limit';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { createHmac, createHash, createSign, randomBytes, randomInt, timingSafeEqual, scryptSync } from 'node:crypto';
import zlib from 'node:zlib';

import { PriceCache } from './lib/priceCache.js';
import { PortfolioStore } from './lib/portfolio.js';
import { MarketCache } from './lib/marketCache.js';
import { BinanceProxy } from './lib/binanceProxy.js';
import { createHistoryLoader } from './market-history.js';
import { createBinanceCoinInfo } from './coininfo-binance.js';
import { installPasskeyRoutes } from './passkeys-server.js';
import { getActiveSource } from './lib/binanceHosts.js';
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
const PRICE_REFRESH_MS = Number(process.env.PRICE_REFRESH_MS || 20000);
const MARKET_REFRESH_MS = Number(process.env.MARKET_REFRESH_MS || 45000);
const MARKET_FULL_MS = Math.max(3600000, Number(process.env.MARKET_FULL_MS) || 86400000);
const MARKET_HOT = Number(process.env.MARKET_HOT || 150);
const MARKET_LIST_LIMIT = Number(process.env.MARKET_LIST_LIMIT || 500);
// تحديث العملات الظاهرة على الشاشة فقط (الطلب الأصغر في Binance: سعر بلا تفاصيل).
const WATCH_REFRESH_MS = 10000;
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
  'apex-recovery-audit.json',
];
// ملفات "سوقية" بحجم كبير تتغير باستمرار. المستخدم يُدير السوق من سيرفره
// الخاص (apes لا يأتي من Binance)، فهذا الملف ضروري ولا يجوز فقدانه —
// لكن لا نحفظه كل 30ث حتى لا نستهلك مساحة القاعدة:
// يُحفظ عند أي تغيير حقيقي فقط، وليس أكثر من مرة كل 5 دقائق.
const MARKET_VOLATILE_FILES = []; // لا نستثني أي ملف من الأمان
const MARKET_THROTTLE_MS = 5 * 60 * 1000;
const _marketLastSave = {};
function _persistHash(s) {
  let h = 2166136261 >>> 0; s = String(s);
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(16) + ':' + s.length;
}
function _persistDbConfig() {
  return {
    host: process.env.DB_HOST, port: process.env.DB_PORT,
    user: process.env.DB_USER, password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME, ssl: { rejectUnauthorized: true },
  };
}
const _lastSnapshotHash = {};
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
  try {
    mkdirSync(DATA_DIR, { recursive: true });
    conn = await mysql.createConnection(_persistDbConfig());
    await conn.query('CREATE TABLE IF NOT EXISTS kv_store (k VARCHAR(190) PRIMARY KEY, v LONGTEXT, updated_at BIGINT) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4');
    const [rows] = await conn.query('SELECT k, v FROM kv_store');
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
      const shouldRestore = incoming && (r.k==='apex-data.json' || (!dbWouldWipe && (curIsEmpty || fileIsPoorer)));
      if (shouldRestore) {
        try {
          writeFileSync(p, incoming); restored++;
          if (!curIsEmpty) console.warn('[persist] استُعيدت نسخة أغنى من القاعدة بدل الملف الفقير:', r.k);
        } catch (e) {}
      }
      _lastSnapshotHash[r.k] = _persistHash(shouldRestore ? incoming : (cur || incoming));
    }
    console.log('[persist] استُعيد من قاعدة البيانات:', restored, 'ملف');
  } catch (e) {
    throw new Error('wallet_database_restore_failed: '+e.message);
  } finally {
    if (conn) { try { await conn.end(); } catch (e) {} }
  }
}
// الاستعادة تتم قبل تهيئة أي مخزن حتى يقرأ المخزن الملفات المستعادة
await restoreDataFromDb();

const store = new Store(join(__dirname, 'data', 'apex-data.json'));
let futuresService = null;
const _walletLedgerWrites=new Set();
async function persistPlatformSnapshot(){
  const save=async()=>{if(futuresService?.failed)throw Error('futures_reconciliation_required');const c=JSON.stringify(store.db);await pool.query('INSERT INTO kv_store (k,v,updated_at) VALUES (?,?,?) ON DUPLICATE KEY UPDATE v=VALUES(v),updated_at=VALUES(updated_at)',['apex-data.json',c,Date.now()]);_lastSnapshotHash['apex-data.json']=_persistHash(c);};
  return futuresService?futuresService.snapshotWrite(save):save();
}


// ---- نظام التنبيهات البريدية (حوالات + OTP) + سجلّ مراقبة الإرسال ----
initMailer({
  outboxPath: join(__dirname, 'data', 'mail-outbox.jsonl'),
  logPath: join(__dirname, 'data', 'mail-log.jsonl'),
});

// ---- APX platform coin central store (price / history / big-order alerts) ----
// كاش شموع BTC لكل فاصل زمني (يستخدم لبذر شكل شارت APX مثل BTC تماماً)
let _apxBtcKl = {};
const apx = new ApxStore(join(__dirname, 'data', 'apex-apx.json'), {
  bigOrder: Number(process.env.APX_BIG_ORDER || 5000),
  btcKlines: (iv) => _apxBtcKl[iv] || null,
});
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
  ['/api/wallet/order', 'trade'], ['/api/orders', 'trade'], ['/api/trade', 'trade'],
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

const pool = mysql.createPool({
  host: process.env.DB_HOST,
  port: process.env.DB_PORT,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  ssl: { rejectUnauthorized: true }
  
});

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

async function ensureWalletsUnique() {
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
async function walletsMirrorUser(uid, balances) {
  if (PERSIST_RO) return;
  const userId = Number(uid);
  if (!Number.isFinite(userId) || !userId) return;
  try {
    await ensureWalletsUnique();
    const entries = Object.entries(balances || {})
      .map(function (kv) { return [String(kv[0]).toUpperCase().slice(0, 12), Number(kv[1]) || 0]; })
      .filter(function (e) { return WALLET_CUR_RE.test(e[0]) && Number.isFinite(e[1]); });

    for (const [cur, amt] of entries) {
      const val = amt > 0 ? +amt.toFixed(8) : 0;
      await pool.query(
        'INSERT INTO wallets (user_id, currency, balance, locked_balance, updated_at) VALUES (?, ?, ?, 0, NOW()) ' +
        'ON DUPLICATE KEY UPDATE balance = VALUES(balance), updated_at = NOW()',
        [userId, cur, val]
      );
    }
    const keep = entries.map(function (e) { return e[0]; });
    if (keep.length) {
      await pool.query(
        'UPDATE wallets SET balance = 0, updated_at = NOW() WHERE user_id = ? AND currency NOT IN (?)',
        [userId, keep]);
    } else {
      await pool.query('UPDATE wallets SET balance = 0, updated_at = NOW() WHERE user_id = ?', [userId]);
    }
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
              persistPlatformSnapshot().then(function () {
                _lastSnapshotHash['apex-data.json'] = _persistHash(cData);
              }).catch(function () {});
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
async function snapshotDataToDb(force) {
  if (_restoreInProgress) return;
  // المثيل للقراءة فقط لا يكتب أي لقطة (منع split-brain)
  if (PERSIST_RO) return;
  try {
    for (const f of PERSIST_FILES) {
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
      if (!force && _lastSnapshotHash[f] === h) continue;
      // حارس مانع للطمس: لا تستبدل صفّاً غنيّاً بمحتوى فارغ/أصغر بكثير
      try {
        const [er] = await pool.query('SELECT v FROM kv_store WHERE k = ?', [f]);
        const existing = er && er.length ? er[0].v : null;
        if (_snapshotWouldWipe(existing, content)) {
          console.warn('[persist] رُفضت لقطة قد تطمس بيانات غنيّة:', f,
            '(DB=' + (existing == null ? 0 : String(existing).length) + ' → جديد=' + content.length + ')');
          continue;
        }
      } catch (e) { /* إن فشلت القراءة نتابع بحذر */ }
      if(f==='apex-data.json'){await persistPlatformSnapshot();continue;}
      await pool.query(
        'INSERT INTO kv_store (k, v, updated_at) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE v=VALUES(v), updated_at=VALUES(updated_at)',
        [f, content, Date.now()]);
      _lastSnapshotHash[f] = h;
      if (f === 'apex-apx.json') _marketLastSave[f] = Date.now();
      // سطر مختصر: اسم الملف فقط (بدون بايتات) لتوفير مساحة السجلات على الخطة المجانية
      console.log('[persist] ~', f);
    }
  } catch (e) { console.warn('[persist] تعذّر حفظ اللقطة:', e.message); }
}
// لقطة دورية كل 30 ثانية (الحفظ الفوري عند تغير الرصيد يغطي اللحظات الحرجة)
setInterval(function () { snapshotDataToDb(false); }, 30000);
// لقطة نهائية عند إيقاف الخادم (Render يرسل SIGTERM قبل إعادة النشر)
// ننتظر الحفظ فعلياً قبل الخروج، مع مهلة قصيرة حتى لا يعلّق الإطفاء.
let _persistFinalDone = false;
async function _persistFinalSnapshot(sig) {
  if (_persistFinalDone) return; _persistFinalDone = true;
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
//  النسخ الاحتياطي التلقائي (AUTO-BACKUP)
//  غير اللقطة الحيّة (kv_store): هذا يحفظ نسخاً تاريخية مُؤرّخة
//  كاملة لكل البيانات في جدول kv_backups، تلقائياً كل 6 ساعات
//  + نسخة يدوية من لوحة الإدارة، مع إمكانية الاستعادة إلى أي نقطة.
// ============================================================
const BACKUP_KEEP = 7;          // أقصى عدد نسخ محفوظة (توفير مساحة على الخطة المجانية)
const BACKUP_EVERY_MS = 12 * 60 * 60 * 1000; // كل 12 ساعة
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
async function recordBalanceCheck(reason) {
  if (PERSIST_RO) return null;
  try {
    await _ensureBalCheckTable();
    const s = balanceSummary();
    // آخر سجل
    let prev = null;
    try {
      const [pr] = await pool.query('SELECT users, total_balance, status FROM balance_checks ORDER BY id DESC LIMIT 1');
      prev = pr && pr.length ? pr[0] : null;
    } catch (e) {}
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
async function createBackup(label) {
  if (PERSIST_RO) return null; // المثيل الاحتياطي لا ينشئ نسخاً
  await _ensureBackupTable();
  const files = {};
  for (const f of PERSIST_FILES) {
    const p = join(DATA_DIR, f);
    if (!existsSync(p)) continue;
    try { const c = readFileSync(p, 'utf8'); if (c && c.trim() !== '') files[f] = c; } catch (e) {}
  }
  const payload = JSON.stringify({ v: 1, at: Date.now(), files });
  const [r] = await pool.query(
    'INSERT INTO kv_backups (created_at, label, payload) VALUES (?, ?, ?)',
    [Date.now(), String(label || 'auto').slice(0, 180), payload]);
  // الإبقاء على آخر BACKUP_KEEP نسخة فقط
  try {
    const [rows] = await pool.query('SELECT id FROM kv_backups ORDER BY id DESC LIMIT ?, 1', [BACKUP_KEEP]);
    if (rows && rows.length) await pool.query('DELETE FROM kv_backups WHERE id <= ?', [rows[0].id]);
  } catch (e) {}
  console.log('[backup] أُنشئت نسخة احتياطية #' + (r && r.insertId) + ' (' + Object.keys(files).length + ' ملف)');
  return r && r.insertId;
}
// نسخة تلقائية دورية + واحدة بعد الإقلاع بدقيقة
setTimeout(function () { createBackup('auto-boot').catch(function () {}); }, 60000);
setInterval(function () { createBackup('auto').catch(function () {}); }, BACKUP_EVERY_MS);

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
async function updateSafeguard() {
  if (PERSIST_RO) return;
  try {
    const p = join(DATA_DIR, SAFEGUARD_KEY);
    if (!existsSync(p)) return;
    const content = readFileSync(p, 'utf8');
    if (!content || content.trim() === '') return;
    const users = _countUsersInJson(content);
    const total = _totalInJson(content);
    if (users < SAFEGUARD_MIN_USERS) return; // لا نحفظ دفتراً فارغاً فوق السليم
    await _ensureSafeguardTable();
    const [rows] = await pool.query('SELECT users, total_balance, v FROM kv_safeguard WHERE k = ?', [SAFEGUARD_KEY]);
    const cur = rows && rows.length ? rows[0] : null;
    // نحدّث فقط إذا كان الجديد أغنط أو مساوياً (عدد مستخدمين ثم إجمالي)
    if (!cur || users > Number(cur.users) || (users === Number(cur.users) && total >= (Number(cur.total_balance) || 0))) {
      await pool.query(
        'INSERT INTO kv_safeguard (k, v, users, total_balance, updated_at) VALUES (?, ?, ?, ?, ?) ' +
        'ON DUPLICATE KEY UPDATE v=VALUES(v), users=VALUES(users), total_balance=VALUES(total_balance), updated_at=VALUES(updated_at)',
        [SAFEGUARD_KEY, content, users, total, Date.now()]);
    }
  } catch (e) { /* صامت */ }
}
setInterval(function () { updateSafeguard().catch(function () {}); }, 60 * 1000);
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
  activeSessions[String(userId)] = String(sid);
  saveSessions();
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
async function ensureColumn(table, column, ddl) {
  // Resilient on purpose: one bad column/definition must never abort the whole
  // schema bootstrap (which previously left register/login throwing 500).
  try {
    const [rows] = await pool.query(
      'SELECT COUNT(*) AS n FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ? AND column_name = ?',
      [table, column]);
    if (rows[0] && Number(rows[0].n) === 0) {
      await pool.query('ALTER TABLE `' + table + '` ADD COLUMN ' + ddl);
      console.log('[schema] added ' + table + '.' + column);
    }
  } catch (e) {
    console.warn('[schema] ensureColumn ' + table + '.' + column + ' failed:', e.message);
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

ensureSchema()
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
  _apxWarmBtcKl().catch(() => {});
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
const WATCH_STALE_MS = Number(process.env.WATCH_STALE_MS || 45000);
const WATCH_DEAD_MS = Number(process.env.WATCH_DEAD_MS || 180000);
function _lastPriceTs() { let m = 0; for (const e of prices.getAll()) if (e && e.updatedAt > m) m = e.updatedAt; return m; }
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
app.get('/health', (req, res) => {
  res.status(200).send('OK');
});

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
  if (req.method === 'POST' && otpIssuers.includes(p) && !isMailerConfigured() && !localLoginOtp)
    return res.status(503).json({ error: 'mail_unavailable' });
  if (p.startsWith('/api/') && !['GET','HEAD','OPTIONS'].includes(req.method) &&
      p !== '/api/auth/oauth/apple/callback') {
    const origin = req.headers.origin;
    if ((origin && !securityOrigins.has(origin)) || req.headers['sec-fetch-site'] === 'cross-site')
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
securityOrigins.add('https://apex-crypto-1.onrender.com');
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
  const MAX_BUFFER = 2 * 1024 * 1024; // لا تضغط الردود الضخمة (توفير ذاكرة/معالج)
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
    if (buf.length < 1024) { return _end(buf); } // أصغر من أن يستحقّ الضغط
    if (buf.length > MAX_BUFFER) { return _end(buf); } // أضخم من أن يستحقّ الضغط → خام
    zlib.gzip(buf, { level: 6 }, (err, gz) => {
      if (err) { return _end(buf); }
      res.setHeader('Content-Encoding', 'gzip');
      res.vary('Accept-Encoding');
      res.removeHeader('Content-Length');
      res.setHeader('Content-Length', gz.length);
      _end(gz);
    });
    return res;
  };
  next();
}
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

// Health probes and unrelated assets never wake external data fetching.
app.use((req, res, next) => {
  if (!['GET', 'POST'].includes(req.method)) return next();
  const p = String(req.path || '').replace(/\/+$/, '').toLowerCase();
  if (/^\/api\/(?:prices|markets|alerts|ticker|depth|klines|exchangeinfo|binance|orders|wallet|admin|portfolio|apx)(?:\/|$)/.test(p))
    noteFeedVisitor();
  next();
});

// ---- Public price endpoints (served from OUR cache) ----
app.get('/api/prices', (req, res) => {
  res.json({ source: 'apex-server-cache', updatedAt: Date.now(), data: prices.getAll() });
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
  const symsRaw = String(req.query.symbols || '').trim();
  if (symsRaw) {
    const list = [...new Set(symsRaw.split(',').map((x) => x.trim().toUpperCase()))].filter((x) => /^[A-Z0-9]{5,20}$/.test(x) && markets.get(x)).slice(0, Math.min(WATCH_LIMIT, 150));
    markets.touch(list);
    try { await markets.refreshSymbols(list); } catch (_) { return res.status(503).json({error:'price_unavailable'}); }
    res.setHeader('Cache-Control', 'private, max-age=0');
    return res.json(markets.getMany(list));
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
futuresService = installFutures({app,pool,authenticate:requireUser,store,apx,marketProxy:bproxy,readOnly:PERSIST_RO,
 initialBalances:id=>futuresWallets[id]||{},
 spotAvailable:id=>availableBalance(id,'USDT'),
 onCache:(id,snapshot)=>{futuresWallets[id]={USDT:snapshot.walletBalance};},
 onInvalidate:()=>{try{walletSummaryCache.clear();}catch(_){}},
});
// Every platform spot mutator fails closed while an atomic spot/futures commit is active.
for(const method of ['applyDeltas','debitBalance','setBalances','addDeposit']){
 const original=store[method]?.bind(store);if(original)store[method]=function(...args){if(futuresService.locked&&!futuresService.mirroring)return null;return original(...args);};
}
// Failed database reconciliation must not be silently bypassed by other wallet writes.
app.use('/api',(req,res,next)=>{if(!['GET','HEAD','OPTIONS'].includes(req.method)&&futuresService.locked&&!req.path.startsWith('/futures-v2/'))return res.status(409).json({error:'wallet_operation_in_progress'});next();});

// Read-only assistant; existing authentication and financial safeguards stay unchanged.
app.use('/api/assistant', createTradingAiRouter({proxy:bproxy,authenticate:requireUser}));

// ---- محرّك APX المركزي: السيرفر وحده يحرّك السعر/الشموع → كل الحسابات تشوف نفس الحركة ----
// ---- Deep public OHLCV history ----
// Pages upstream bars in 1000-row batches, validates and de-duplicates them,
// and rejects mixed providers. MAX_KLINES defaults to 5000 (client asks for that).
const MAX_DEEP = Math.max(1000, Math.min(20000, Number(process.env.MAX_KLINES) || 5000));
const _history = createHistoryLoader(bproxy, { maxBars: 20000, ttlMs: 10 * 60 * 1000 });
async function deepKlines(symbol, interval, want, endTime) {
  return _history(symbol, interval, Math.min(MAX_DEEP, Math.max(1, want | 0)), endTime);
}

let _apxBtcLast = null, _apxBtcStep = 0;
async function _apxSampleBtc() {
  try {
    // نقرأ BTC من كاش الأسعار الموجود أصلاً (صفر طلبات خارجية جديدة).
    const e = prices.get('BTCUSDT');
    const p = parseFloat(e && (e.price != null ? e.price : e.c));
    if (p > 0) {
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
// خطوة كل 3 ثوانٍ: نمرّر سعر BTC اللحظي → APX يتبع BTC تراكمياً بلا توقف (حركة هادئة مثل BTC)
setInterval(() => {
  try {
    if (_apxBtcLast != null && _apxBtcLast > 0) apx.tick({ price: _apxBtcLast });
    else apx.tick((Math.random() - 0.5) * 0.0006);
  } catch (e) { /* ignore */ }
}, 3000).unref();
// تدفئة شموع BTC للفواصل الشائعة → شارت APX يأخذ نفس شكل BTC ونفس التناسق الزمني
const _APX_IVS = ['1m', '5m', '15m', '1h', '4h'];
let _apxWarmBusy = false;
async function _apxWarmBtcKl() {
  if (!visitorFeedsActive() || _apxWarmBusy) return;
  _apxWarmBusy = true;
  try {
  for (const iv of _APX_IVS) {
    if (!visitorFeedsActive()) break;
    try {
      const a = await deepKlines('BTCUSDT', iv, MAX_DEEP);
      if (Array.isArray(a) && a.length) _apxBtcKl[iv] = a;
    } catch (e) { /* تجاهل — يُستخدم بديل تركيبي */ }
  }
  } finally { _apxWarmBusy = false; }
}
// No eager external warm-up on process boot.
setInterval(_apxWarmBtcKl, 20 * 60 * 1000).unref();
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

// Candlesticks. A big history load is cached longer; the live tail (limit<=2)
// is cached briefly so candles still update quickly.
app.get('/api/klines', async (req, res) => {
  const symbol = String(req.query.symbol || '').toUpperCase();
  if (!VALID_SYMBOL.test(symbol)) return res.status(400).json({ error: 'bad_symbol' });
  const interval = String(req.query.interval || '1m');
  if (!VALID_INTERVAL.has(interval)) return res.status(400).json({ error: 'bad_interval' });
  let limit = Number(req.query.limit) || 1000;
  limit = Math.min(MAX_DEEP, Math.max(1, Math.floor(limit)));
  const endTime = req.query.endTime == null ? undefined : Number(req.query.endTime);
  if (endTime != null && (!Number.isSafeInteger(endTime) || endTime < 0)) return res.status(400).json({ error: 'bad_end_time' });
  try {
    if (limit > 1000) { return res.json(await deepKlines(symbol, interval, limit, endTime)); }
    const ttl = limit <= 2 ? 1500 : 4000;
    const params={symbol,interval,limit};if(endTime!=null)params.endTime=endTime;
    res.json(await bproxy.get('/api/v3/klines', params, ttl));
  } catch (e) {
    res.status(502).json({ error: 'upstream_unavailable' });
  }
});

// Read-only chart pages. Never touches wallets, positions, execution prices or OTP.
// Upstream strategy: USD-M futures first, then the platform's proven spot proxy.
// The deployed host blocks some Binance endpoints, so a failure must degrade
// to real market candles instead of returning an empty chart.
const futuresChartCache=new Map(),futuresChartInFlight=new Map();
const FUTURES_CHART_CACHE_MAX=128,FUTURES_CHART_PARALLEL_MAX=4;
const FUTURES_CHART_IVS=new Set(['1m','3m','5m','15m','30m','1h','2h','4h','6h','8h','12h','1d','3d','1w','1M']);
function futuresChartClean(raw,limit,endTime){
 if(!Array.isArray(raw)||raw.length>limit)throw Error('bad_history');
 const map=new Map(),ceiling=Math.min(Date.now()+60000,endTime===undefined?Infinity:endTime);
 for(const row of raw){
  if(!Array.isArray(row)||row.length<6)throw Error('bad_history');
  const values=row.slice(0,6).map(Number);const [time,open,high,low,close,volume]=values;
  if(row.slice(0,6).some(v=>v===null||v==='')||!values.every(Number.isFinite))throw Error('bad_history');
  if(!Number.isSafeInteger(time)||time<=0||time>ceiling)throw Error('bad_history');
  if(Math.min(open,high,low,close)<=0||volume<0||high<Math.max(open,close,low)||low>Math.min(open,close,high))throw Error('bad_history');
  map.set(time,values);
 }
 return [...map.values()].sort((a,b)=>a[0]-b[0]);
}
let futuresChartFuturesRetryAt=0;
async function futuresChartPage(symbol,interval,limit,endTime,requestedSource){
 const params={symbol,interval,limit};if(endTime!==undefined)params.endTime=endTime;
 const ttl=endTime===undefined?2000:600000;let lastError;
 if(requestedSource==='binance_usdm'||(requestedSource==='auto'&&Date.now()>=futuresChartFuturesRetryAt)){
  const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),4000);
  try{
   const response=await fetch('https://fapi.binance.com/fapi/v1/klines?'+new URLSearchParams(params),{headers:{Accept:'application/json'},signal:controller.signal});
   if(!response.ok)throw Error('futures_upstream_unavailable');
   const bars=futuresChartClean(await response.json(),limit,endTime);
   if(bars.length||endTime!==undefined)return {bars,source:'binance_usdm'};
   throw Error('empty_history');
  }catch(e){lastError=e;futuresChartFuturesRetryAt=Date.now()+60000;}
  finally{clearTimeout(timeout);}
 }
 // A page request pinned to futures must never silently change its market source.
 if(requestedSource==='binance_usdm')throw lastError||Error('futures_upstream_unavailable');
 try{const raw=await bproxy.get('/api/v3/klines',params,ttl);const bars=futuresChartClean(raw,limit,endTime);if(bars.length||endTime!==undefined)return {bars,source:'binance_spot'};}catch(e){lastError=e;}
 throw lastError||Error('history_unavailable');
}
app.get('/api/futures-chart/history',async(req,res)=>{
 const symbol=String(req.query.symbol||'').toUpperCase(),interval=String(req.query.interval||'15m');
 if(!/^[A-Z0-9]{2,16}USDT$/.test(symbol)||symbol==='APXUSDT')return res.status(400).json({ok:false,error:'bad_symbol'});
 if(!FUTURES_CHART_IVS.has(interval))return res.status(400).json({ok:false,error:'bad_interval'});
 const limit=req.query.limit===undefined?1000:Number(req.query.limit);
 const endTime=req.query.endTime===undefined?undefined:Number(req.query.endTime);
 if(!Number.isSafeInteger(limit)||limit<1||limit>1000)return res.status(400).json({ok:false,error:'bad_limit'});
 if(endTime!==undefined&&(!Number.isSafeInteger(endTime)||endTime<0||endTime>Date.now()+60000))return res.status(400).json({ok:false,error:'bad_end_time'});
 const requestedSource=String(req.query.source||'auto');
 if(!['auto','binance_usdm','binance_spot'].includes(requestedSource))return res.status(400).json({ok:false,error:'bad_source'});
 const key=[symbol,interval,limit,endTime??'latest',requestedSource].join(':'),now=Date.now();
 let cached=futuresChartCache.get(key);
 if(cached&&cached.until>now){futuresChartCache.delete(key);futuresChartCache.set(key,cached);res.setHeader('Cache-Control',endTime===undefined?'no-store':'public, max-age=60');res.setHeader('X-Chart-Source',cached.data.source);return res.json(cached.data);}
 futuresChartCache.delete(key);
 let task=futuresChartInFlight.get(key);
 if(!task){
  if(futuresChartInFlight.size>=FUTURES_CHART_PARALLEL_MAX)return res.status(503).json({ok:false,error:'history_busy'});
  task=(async()=>{
   const page=await futuresChartPage(symbol,interval,limit,endTime,requestedSource);
   const bars=futuresChartClean(page.bars,limit,endTime);
   if(!bars.length&&endTime===undefined)throw Error('empty_history');
   const data={ok:true,source:page.source,symbol,interval,bars};
   for(const [k,v] of futuresChartCache)if(v.until<=Date.now())futuresChartCache.delete(k);
   while(futuresChartCache.size>=FUTURES_CHART_CACHE_MAX)futuresChartCache.delete(futuresChartCache.keys().next().value);
   futuresChartCache.set(key,{until:Date.now()+(endTime===undefined?2000:600000),data});
   return data;
  })();
  futuresChartInFlight.set(key,task);
 }
 try{const data=await task;res.setHeader('Cache-Control',endTime===undefined?'no-store':'public, max-age=60');res.setHeader('X-Chart-Source',data.source);return res.json(data);}
 catch(e){return res.status(502).json({ok:false,error:'futures_history_unavailable'});}
 finally{if(futuresChartInFlight.get(key)===task)futuresChartInFlight.delete(key);}
});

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
  const ok = idle || (priceAgeMs != null && priceAgeMs < 60000);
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
    const activeSid = getActiveSid(uid);
    if (!activeSid || !tok.sid || tok.sid !== activeSid) {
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
    if (!tok.sid || !getActiveSid(tok.id) || tok.sid !== getActiveSid(tok.id)) return next();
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
function validIdImage(v) {
  if (typeof v !== 'string') return '';
  if (!/^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(v)) return '';
  if (v.length > 2800000) return ''; // ~2MB after base64 overhead
  return v;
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
  return String(process.env.PUBLIC_BASE_URL || process.env.APP_BASE_URL || 'https://apex-crypto-1.onrender.com').replace(/\/+$/, '');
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
  if (!user) {
    const name = String(profile.name || emailNorm.split('@')[0]).trim().slice(0, 120) || 'مستخدم';
    const status = 'approved';
    const [r] = await pool.query(
      'INSERT INTO users (name, username, email, password, status, country) VALUES (?, ?, ?, ?, ?, ?)',
      [name, name, emailNorm, hashPassword(b64url(randomBytes(24))), status, '']);
    const uid = r.insertId;
    await ensureColumn('users', 'oauth_google_id', '`oauth_google_id` VARCHAR(64) NULL');
    await ensureColumn('users', 'oauth_apple_id', '`oauth_apple_id` VARCHAR(64) NULL');
    try {
      await pool.query('UPDATE users SET ' + (provider === 'google' ? 'oauth_google_id' : 'oauth_apple_id') + ' = ? WHERE id = ?', [String(profile.sub || '').slice(0, 64), uid]);
    } catch (e) { console.warn('[oauth] provider id save failed', e.message); }
    try {
      await pool.query('INSERT INTO wallets (user_id, currency, balance, locked_balance) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE balance = balance', [uid, 'USDT', 0, 0]);
    } catch (e) {}
    try { store.ensureUser(String(uid), { uid, name, email: emailNorm, country: '', status }); } catch (e) {}
    try { logOps(null, { user: { id: String(uid), uid, name, email: emailNorm }, category: 'kyc', kind: 'account_created', status: 'ok', detail: 'تسجيل حساب جديد عبر ' + provider, meta: { provider } }); } catch (e) {}
    user = await dbGetUserByEmail(emailNorm);
    if (!user) return { error: 'create_failed' };
  } else {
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

app.post('/api/auth/login', strictLimiter, async (req, res) => {
  try {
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

      const emailNorm = String(user.email || '').trim().toLowerCase();
      // مقفول بعد 3 رموز فاشلة؟ → 24 ساعة انتظار
      const _lk = await loginGuard.lockedFor(emailNorm);
      if (_lk > 0) return res.status(429).json({ error: 'locked_24h', retryAfterSec: _lk });
      const issued = await loginOtps.issue(emailNorm, { uid: user.id });
      if (issued.locked) return res.status(429).json({ error: 'locked_24h', retryAfterSec: issued.retryAfterSec });
      const { code, expiresInSec } = issued;
      const devMode = isLocalOtpDevelopment(req);
      res.setHeader('Cache-Control', 'no-store');
      if (!devMode) { try { const sent = await sendOtp({ to: user.email, code, purpose: 'login' }); if (sent === false) throw new Error('mail_unavailable'); } catch (e) { await loginOtps.clear(emailNorm); return res.status(503).json({ error: 'mail_unavailable' }); } }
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
    if (tok && tok.id && tok.sid && tok.sid === getActiveSid(tok.id)) {
      try { setActiveSid(tok.id, b64url(randomBytes(24))); } catch (e) {}
    }
  } catch (e) {}
  clearSessionCookie(res);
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
    const img = validIdImage(idImage);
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
const SPOT_FEE_RATE = Number(process.env.SPOT_FEE_RATE || 0.001); // 0.10% like Binance spot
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
  for (const o of orders) {
    if (o.userId !== userId || o.status !== 'open') continue;
    if (!o.reserve || !(o.reserve.amount > 0)) continue;
    const c = o.reserve.ccy;
    out[c] = +(((out[c] || 0) + o.reserve.amount)).toFixed(8);
  }
  return out;
}
// Spendable balance = wallet balance - locked (held by open orders).
function availableBalance(userId, ccy, locked) {
  const u = store.findUserById(userId);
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
function matchOrders() {
  if(futuresService?.locked)return;
  markets.setRequiredSymbols(orders.filter(o=>o.status==='open').map(o=>o.sym));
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
}
setInterval(matchOrders, 2000);
setInterval(() => {
  markets.setRequiredSymbols(orders.filter(o => o.status === 'open').map(o => o.sym));
  markets.refreshWatch().catch(e => console.warn('[order-price-feed]',e.message));
}, 10000).unref();

// Read-only canonical valuation: one snapshot for Home and Wallet.
// No browser balances, URL user IDs or local futures positions are trusted.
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
async function readWalletSummary(user) {
  const nativeFutures=await futuresService.state(user.id);
  const balances = summaryBalances(store.findUserById(user.id)?.balances||user.balances);
  const futures = summaryBalances(futuresBalances(user.id));
  const apxQty = Math.max(0, Number(apx.getHold(user.email)) || 0);
  // APX has its own central holdings store. Override, never count twice.
  if (apxQty) balances.APX = apxQty; else delete balances.APX;
  const apxPrice = Number(apx.config().price);
  const signature = JSON.stringify([balances, futures, apxPrice,nativeFutures.revision,nativeFutures.equity]);
  const key = String(user.id);
  const cached = walletSummaryCache.get(key);
  if (cached && cached.signature === signature && Date.now()-cached.at < 10000) return cached.data;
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
    const quotes = {}, missing = [], staleSymbols = [];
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
      quotes[c] = { price: px, pct };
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
    const status = missing.length || nativeFutures.equity===null ? 'incomplete' : (refreshFailed || staleSymbols.length ? 'stale' : 'ok');
    const data = { ok: true, version: 'wallet-summary-1', status, asOf: Date.now(),
      balances, futures, prices: quotes, spotUsd, futuresUsd, totalUsd, futuresWalletUsd, futuresAvailable:nativeFutures.cash, futuresLocked:nativeFutures.lockedMargin, futuresReserved:nativeFutures.reservedMargin, futuresUnrealizedPnl:nativeFutures.unrealizedPnl,
      missingPrices: missing, staleSymbols,
      scope: 'server_spot_plus_futures_balances_plus_apx',
      localFuturesPositionsIncluded: false,
      futuresSettlementEnabled: true, futuresReconciliationRequired: false,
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
      transactions:store.getTransactions(req.user.id)||[],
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
  try { pnlTouch(req.user.id); } catch (e) {}
  res.json({
    ok: true,
    depositAddress: req.user.depositAddress || '',
    deposits: store.getDeposits(req.user.id),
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
function equityNow(uid) {
  let spot = 0, fut = 0;
  try { const u = store.findUserById(String(uid)); spot = valueUsd((u && u.balances) || {}); } catch (e) {}
  try { fut = valueUsd(futuresBalances(uid)); } catch (e) {}
  const t = spot + fut;
  return isFinite(t) ? +t.toFixed(8) : 0;
}
async function pnlTouch(uid) {
  try {
    const [[last]] = await pool.query('SELECT ts FROM pnl_snapshots WHERE user_id = ? ORDER BY ts DESC LIMIT 1', [uid]);
    const ts = Date.now();
    if (last && ts - Number(last.ts) < PNL_SNAP_GAP) return;
    await pool.query('INSERT IGNORE INTO pnl_snapshots (user_id, ts, value) VALUES (?, ?, ?)', [uid, ts, equityNow(uid)]);
  } catch (e) { /* الجدول قد لا يكون جاهزاً بعد */ }
}
function pnlFlowsSince(uid, since) {
  let inflow = 0, outflow = 0;
  try {
    for (const d of (store.getDeposits(String(uid)) || [])) {
      if (Number(d.at) < since) continue;
      inflow += valueUsd({ [String(d.currency || 'USDT').toUpperCase()]: Number(d.amount) || 0 });
    }
  } catch (e) {}
  try {
    for (const t of (store.getTransactions(String(uid)) || [])) {
      if (Number(t.at) < since) continue;
      const ty = String(t.type || '').toLowerCase();
      if (ty !== 'transfer_out' && ty !== 'withdraw') continue;
      outflow += valueUsd({ [String(t.currency || 'USDT').toUpperCase()]: Math.abs(Number(t.amount) || 0) });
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
    const equity = equityNow(uid);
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
    const f = pnlFlowsSince(uid, since);
    const netFlow = +(f.inflow - f.outflow).toFixed(8);
    const pnl = (equity - base.value) - netFlow;
    const baseVal = base.value + netFlow;
    const pct = baseVal > 0 ? (pnl / baseVal) * 100 : 0;
    let spark = [];
    try {
      const [rows] = await pool.query(
        'SELECT value FROM pnl_snapshots WHERE user_id = ? AND ts >= ? ORDER BY ts ASC LIMIT 160', [uid, dayStart]);
      spark = rows.map(function (r) { return +Number(r.value).toFixed(4); });
    } catch (e) {}
    if (spark.length < 2) spark = [base.value, equity];
    pnlTouch(uid);
    // تنظيف اللقطات الأقدم من 14 يوماً (مرة كل فتح تقريباً — استعلام رخيص)
    pool.query('DELETE FROM pnl_snapshots WHERE user_id = ? AND ts < ?', [uid, now - 14 * 86400000]).catch(function () {});
    res.json({
      ok: true,
      pnl: +pnl.toFixed(2), pnlUsd: +pnl.toFixed(2), pnlPct: +pct.toFixed(2),
      equity: +equity.toFixed(2), startValue: +base.value.toFixed(2),
      inflow: +f.inflow.toFixed(2), outflow: +f.outflow.toFixed(2), netFlow: +netFlow.toFixed(2),
      dayStart, since, baseline, spark
    });
  } catch (e) {
    console.error('[pnl/today]', e.message);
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
  res.json({ ok: true, transactions: rows });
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
const walletNetworks={BTC:['bitcoin'],ETH:['ethereum'],USDT:['ethereum','tron'],USDC:['ethereum','solana'],PEPE:['ethereum'],SHIB:['ethereum'],BNB:['bsc'],SOL:['solana'],TRX:['tron'],DOT:['polkadot'],ADA:['cardano'],DOGE:['dogecoin'],LTC:['litecoin']};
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
  this.checkKey(b.requestKey);const coin=String(kind==='convert'?b.from:b.currency||'');if(!/^[A-Z0-9]{2,12}$/.test(coin)||['APX','__proto__'].includes(coin))throw Error('unsupported_currency');
  const gross=walletUnits(b.amount);if(gross<=0n||gross>1000000000000n*WALLET_SCALE)throw Error('invalid_amount');const fee=walletFee(gross);if(fee>=gross)throw Error('amount_too_small');
  const out={kind,currency:coin,amount:walletDecimal(gross),requestKey:b.requestKey};
  if(kind==='convert'){const to=String(b.to||'');if(!/^[A-Z0-9]{2,12}$/.test(to)||to===coin||to==='APX')throw Error('bad_pair');out.to=to;}
  else{out.address=String(b.address||'').trim();out.network=String(b.network||'');out.memo=String(b.memo||'').trim();if(out.address.length<6||out.address.length>120||out.memo.length>80||/[\x00-\x1f]/.test(out.address+out.memo))throw Error('bad_address');if(out.network!=='internal'&&!(walletNetworks[coin]||[]).includes(out.network))throw Error('unsupported_network');this.validateAddress(out);}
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
 async preview(from,to,value){if(!/^[A-Z0-9]{2,12}$/.test(from)||! /^[A-Z0-9]{2,12}$/.test(to)||from===to||from==='APX'||to==='APX')throw Error('bad_pair');const gross=walletUnits(value),fee=walletFee(gross);if(gross<=fee)throw Error('amount_too_small');const {fromPrice,toPrice}=await this.quote(from,to),pf=walletUnits(fromPrice),pt=walletUnits(toPrice);if(pf<=0n||pt<=0n)throw Error('price_unavailable');const receive=(gross-fee)*pf/pt;if(receive<=0n)throw Error('amount_too_small');return {ok:true,from,to,amount:walletNumber(gross),fee:walletNumber(fee),feeCurrency:from,feePct:0.5,netAmount:walletNumber(gross-fee),receive:walletNumber(receive),receiveDecimal:walletDecimal(receive),priceFrom:walletNumber(pf),priceTo:walletNumber(pt)};}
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
 async execute(user,b,kind,lockedFor){const body=this.normalize(b,kind),id=String(user.id),hash=this.hash(body);await this.initReady;return this.queue(async()=>{
  if(this.failed)throw Error('wallet_reconciliation_required');await this.waitLegacy();let conn,commitAttempted=false,committed=false;
  try{conn=await this.pool.getConnection();await conn.beginTransaction();
   const [requests]=await conn.query('SELECT request_hash,status,result FROM apex_wallet_requests WHERE user_id=? AND request_key=? FOR UPDATE',[id,body.requestKey]);if(requests.length&&requests[0].request_hash!==hash)throw Error('idempotency_conflict');if(requests[0]?.status==='committed'){await conn.rollback();return {...JSON.parse(requests[0].result),replayed:true};}
   const [identity]=await conn.query('SELECT status,frozen FROM users WHERE id=? FOR UPDATE',[id]);if(!identity.length||identity[0].status==='banned'||Number(identity[0].frozen))throw Error('account_restricted');if(identity[0].status!=='approved')throw Error('account_not_approved');
   if(kind==='withdraw'){
    const [rows]=await conn.query('SELECT code_hash,expires_at,attempts FROM apex_wallet_otps WHERE user_id=? AND request_key=? FOR UPDATE',[id,body.requestKey]);const o=rows[0];if(!o||this.now()>Number(o.expires_at))throw Error('otp_expired');if(Number(o.attempts)>=5)throw Error('otp_attempts_exceeded');
    const otp=String(b.otp||'');const actual=this.otpHash(id,body.requestKey,otp);if(!/^\d{6}$/.test(otp)||!timingSafeEqual(Buffer.from(actual),Buffer.from(o.code_hash))){await conn.query('UPDATE apex_wallet_otps SET attempts=attempts+1 WHERE user_id=? AND request_key=?',[id,body.requestKey]);await conn.commit();throw Error('otp_invalid');}
   }
   // Shared platform snapshot is locked and committed with all financial rows.
   const [snap]=await conn.query('SELECT v FROM kv_store WHERE k=? FOR UPDATE',['apex-data.json']);if(!snap.length)throw Error('wallet_snapshot_missing');
   const data=JSON.parse(String(snap[0].v));const financial=x=>JSON.stringify((x.users||[]).map(u=>[String(u.id),u.balances||{},u.transactions||[]]));if(financial(data)!==financial(this.store.db))throw Error('wallet_reconciliation_required');const u=data.users.find(x=>String(x.id)===id);if(!u)throw Error('account_not_found');const sourceBalance=walletUnits(Number(u.balances?.[body.currency]||0));const gross=walletUnits(body.amount),fee=walletFee(gross),net=gross-fee;const locked=walletUnits(Number(lockedFor(id,body.currency)||0));if(sourceBalance<gross+locked)throw Error('insufficient_balance');
   let receive=net,recipient=null,quote=null;
   if(kind==='convert'){quote=await this.preview(body.currency,body.to,body.amount);receive=walletUnits(quote.receiveDecimal);}
   else if(body.network==='internal'){recipient=data.users.find(x=>x.depositAddress===body.address);if(!recipient||String(recipient.id)===id)throw Error('invalid_recipient');const [ri]=await conn.query('SELECT status,frozen FROM users WHERE id=? FOR UPDATE',[String(recipient.id)]);if(!ri.length||ri[0].status==='banned'||Number(ri[0].frozen))throw Error('recipient_restricted');}
   const changes=new Map();const remember=(account,currency,before,after)=>changes.set(String(account.id)+'|'+currency,{account,currency,before,after});
   u.balances={...(u.balances||{}),[body.currency]:walletNumber(sourceBalance-gross)};remember(u,body.currency,sourceBalance,sourceBalance-gross);
   if(kind==='convert'){const old=walletUnits(Number(u.balances[body.to]||0));u.balances[body.to]=walletNumber(old+receive);remember(u,body.to,old,old+receive);}
   else if(recipient){const old=walletUnits(Number(recipient.balances?.[body.currency]||0));recipient.balances={...(recipient.balances||{}),[body.currency]:walletNumber(old+net)};remember(recipient,body.currency,old,old+net);}
   const at=this.now(),ref=body.requestKey,result={ok:true,requestKey:ref,kind,currency:body.currency,amount:walletNumber(gross),fee:walletNumber(fee),feeCurrency:body.currency,feePct:0.5,netAmount:walletNumber(net),receive:walletNumber(receive),status:kind==='withdraw'&&!recipient?'pending_external':'completed',delivered:!!recipient,balances:u.balances,...(kind==='convert'?{from:body.currency,to:body.to}:{}),...(kind==='withdraw'?{network:body.network,address:body.address,memo:body.memo}:{})};
   // Seed ledger discrepancy from the already-established platform balance, never from a richer source.
   for(const change of changes.values()){
    const uid=String(change.account.id),cur=change.currency;const [sums]=await conn.query('SELECT COALESCE(SUM(amount),0) AS balance FROM wx_ledger WHERE user_id=? AND currency=?',[uid,cur]);const existing=walletUnitsSigned(String(sums[0]?.balance||'0'));const adjustment=change.before-existing;if(adjustment!==0n)await this.writeLedger(conn,uid,cur,adjustment,'wallet_baseline',ref,'توحيد رصيد المحفظة الحالي',at);
    await conn.query('INSERT INTO wx_balances (user_id,currency,balance,updated_at) VALUES (?,?,?,?) ON DUPLICATE KEY UPDATE balance=VALUES(balance),updated_at=VALUES(updated_at)',[uid,cur,walletDecimal(change.after),at]);
    await conn.query('INSERT INTO wallets (user_id,currency,balance,locked_balance,updated_at) VALUES (?,?,?,?,NOW()) ON DUPLICATE KEY UPDATE balance=VALUES(balance),locked_balance=VALUES(locked_balance),updated_at=NOW()',[change.account.uid||uid,cur,walletDecimal(change.after),String(lockedFor(uid,cur)||0)]);
   }
   await this.writeLedger(conn,id,body.currency,-net,kind==='convert'?'conv':'wd',ref,kind==='convert'?'تحويل عملات':'طلب سحب',at);await this.writeLedger(conn,id,body.currency,-fee,'wallet_fee',ref,'رسوم '+(kind==='convert'?'التحويل':'السحب')+' 0.5%',at);
   if(kind==='convert')await this.writeLedger(conn,id,body.to,receive,'conv',ref,'استلام التحويل',at);else if(recipient)await this.writeLedger(conn,String(recipient.id),body.currency,net,'dep',ref,'تحويل وارد',at);
   await conn.query('INSERT INTO apex_wallet_fee_totals (currency,amount,updated_at) VALUES (?,?,?) ON DUPLICATE KEY UPDATE amount=amount+VALUES(amount),updated_at=VALUES(updated_at)',[body.currency,walletDecimal(fee),at]);
   const tx={id:ref,type:kind,amount:walletNumber(kind==='convert'?receive:net),currency:kind==='convert'?body.to:body.currency,at,status:result.status,requestKey:ref,fee:walletNumber(fee),feeCurrency:body.currency,grossAmount:walletNumber(gross),netAmount:walletNumber(net),note:kind==='convert'?`تحويل ${walletDecimal(gross)} ${body.currency} إلى ${walletDecimal(receive)} ${body.to}`:`سحب ${walletDecimal(net)} ${body.currency}`,address:body.address||'',network:body.network||''};
   u.transactions=Array.isArray(u.transactions)?u.transactions:[];u.transactions.push(tx,{id:ref+'-fee',type:'wallet_fee',amount:-walletNumber(fee),currency:body.currency,at,status:'completed',requestKey:ref,note:'رسوم 0.5%'});
   if(recipient){recipient.transactions=Array.isArray(recipient.transactions)?recipient.transactions:[];recipient.transactions.push({id:ref+'-in',type:'deposit',amount:walletNumber(net),currency:body.currency,at,status:'completed',requestKey:ref,note:'تحويل وارد'});}
   await conn.query('INSERT INTO apex_wallet_requests (user_id,request_key,request_hash,kind,status,payload,result,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE status=VALUES(status),result=VALUES(result),updated_at=VALUES(updated_at)',[id,ref,hash,kind,'committed',JSON.stringify(body),JSON.stringify(result),at,at]);
   if(kind==='withdraw')await conn.query('DELETE FROM apex_wallet_otps WHERE user_id=? AND request_key=?',[id,ref]);
   await conn.query('INSERT INTO kv_store (k,v,updated_at) VALUES (?,?,?) ON DUPLICATE KEY UPDATE v=VALUES(v),updated_at=VALUES(updated_at)',['apex-data.json',JSON.stringify(data),at]);
   commitAttempted=true;await conn.commit();committed=true;this.mirror(data);return result;
  }catch(e){if(conn&&!committed)try{await conn.rollback();}catch(_){}
   if(commitAttempted&&!committed){try{const saved=await this.get(id,body.requestKey);if(saved.status==='committed'){const [rows]=await this.pool.query('SELECT v FROM kv_store WHERE k=?',['apex-data.json']);if(!rows.length)throw Error('wallet_reconciliation_required');this.mirror(JSON.parse(rows[0].v));return {...saved.result,replayed:true};}}catch(_){this.failed=true;this.onFailure();}throw Error('operation_uncertain');}
   throw e;
  }finally{conn?.release();}
 });}
 mirror(data){for(const saved of data.users){const u=this.store.findUserById(String(saved.id));if(u){u.balances=saved.balances;u.transactions=saved.transactions;}}
  _lastSnapshotHash['apex-data.json']=_persistHash(JSON.stringify(data));try{this.store._save();}catch(_){}this.onCommit();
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
const walletFinancialLimiter=rateLimit({windowMs:60000,max:20,standardHeaders:true,legacyHeaders:false,message:{ok:false,error:'too_many_requests'}});
async function walletFinancialReady(req,res,next){res.setHeader('Cache-Control','no-store');try{await walletFinancialService.initReady;if(walletFinancialService.failed||PERSIST_RO)throw Error('wallet_storage_unavailable');next();}catch(_){res.status(503).json({ok:false,error:'wallet_storage_unavailable'});}}
function walletFinancialError(res,e){const bad=new Set(['invalid_amount','unsupported_currency','unsupported_network','bad_address','bad_pair','amount_too_small','bad_pair','idempotency_key_required','idempotency_conflict','insufficient_balance','account_not_found','invalid_recipient','recipient_restricted','otp_cooldown','otp_invalid','otp_expired','otp_attempts_exceeded','account_restricted','account_not_approved','price_unavailable','mail_unavailable']);const code=bad.has(e.message)?e.message:(e.message==='operation_uncertain'?'operation_uncertain':'wallet_storage_unavailable');return res.status(['operation_uncertain','wallet_storage_unavailable','price_unavailable','mail_unavailable'].includes(code)?503:409).json({ok:false,error:code});}
app.get('/api/wallet/operation',requireUser,walletFinancialReady,async(req,res)=>{try{res.json(await walletFinancialService.get(req.user.id,String(req.query.key||'')));}catch(e){walletFinancialError(res,e);}});
app.get('/api/wallet/operations',requireUser,walletReportReady,async(req,res)=>{try{res.json({ok:true,operations:await walletFinancialService.history(req.user.id)});}catch(e){walletFinancialError(res,e);}});
app.get('/api/wallet/fee-policy',requireUser,(req,res)=>{res.setHeader('Cache-Control','private,max-age=300');res.json({ok:true,convertPct:0.5,withdrawPct:0.5,deductedFromAmount:true,networks:walletNetworks});});
app.get('/api/wallet/coin-chart',strictLimiter,requireUser,async(req,res)=>{
 const coin=String(req.query.coin||'').toUpperCase(),range=String(req.query.range||'1d');
 if(!/^[A-Z0-9]{2,12}$/.test(coin)||!['1d','1w','1m'].includes(range))return res.status(400).json({ok:false,error:'bad_request'});
 try{const interval=range==='1d'?'15m':range==='1w'?'1h':'4h',limit=range==='1d'?96:range==='1w'?168:180;let bars;
  if(coin==='APX')bars=apx.klines(interval,limit);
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
  for (const t of trs.slice(0, limit)) {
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
  res.json({ ok: true, activity: out.slice(0, limit), limit });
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
      if(removed){store._save();const snapshot=JSON.stringify(store.db);
        await pool.query('INSERT INTO kv_store (k,v,updated_at) VALUES (?,?,?) ON DUPLICATE KEY UPDATE v=VALUES(v),updated_at=VALUES(updated_at)',['apex-data.json',snapshot,Date.now()]);
        _lastSnapshotHash['apex-data.json']=_persistHash(snapshot);
      }
    };
    if(futuresService)await futuresService.snapshotWrite(cleanup);else await cleanup();
  }catch(e){console.warn('[admin-notification-retention]',e.message);}
  finally{adminCleanupBusy=false;}
}
const adminCleanupTimer=setInterval(cleanupAdminNotifications,60*60*1000);adminCleanupTimer.unref();
setTimeout(cleanupAdminNotifications,1500).unref();
app.get('/api/notifications', requireUser, (req,res)=>{
  res.setHeader('Cache-Control','no-store');
  const now=Date.now(),list=adminInbox(store.getNotifications(req.user.id)||[],now);
  res.json({ok:true,notifications:list,unread:list.filter(n=>!n.read).length,serverTime:now,retentionDays:30});
  void cleanupAdminNotifications();
});
app.post('/api/notifications/read', requireUser, (req,res)=>{
  const id=(req.body||{}).id?String(req.body.id):'';
  const list=adminInbox(store.getNotifications(req.user.id)||[]);
  if(id&&!list.some(n=>String(n.id)===id))return res.status(404).json({ok:false,error:'notification_not_found'});
  // Never mark financial/social/copy notifications read as a side effect.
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
async function adminSetFrozen(id, frozen, res, req, until) {
  try {
    const frozenUntil = frozen ? (Number(until) > 0 ? Number(until) : 0) : 0;
    const [r] = await pool.query('UPDATE users SET frozen = ?, frozen_until = ? WHERE id = ?', [frozen ? 1 : 0, frozenUntil, id]);
    if (!r.affectedRows) return res.status(404).json({ error: 'not_found' });
    const u = await dbGetUserById(id);
    const temp = frozen && frozenUntil > 0;
    const noteTxt = frozen ? (temp ? ('تجميد مؤقّت للرصيد حتى ' + new Date(frozenUntil).toISOString()) : 'تجميد دائم للرصيد') : 'فك تجميد الرصيد';
    try { store.logAdmin && store.logAdmin({ admin: 'admin', action: frozen ? 'freeze' : 'unfreeze', targetId: String(id), targetEmail: u && u.email, targetName: u && (u.name || u.username), note: noteTxt }); } catch (e) {}
    try {
      store.addNotification && u && store.addNotification(String(id), {
        title: frozen ? 'تجميد الرصيد' : 'رفع تجميد الرصيد', kind: 'admin',
        body: frozen ? (temp ? 'تم تجميد رصيدك مؤقتاً؛ لا يمكن السحب أو التحويل حتى انتهاء المدة.' : 'تم تجميد رصيدك؛ لا يمكن السحب أو التحويل .') : 'تم رفع التجميد عن رصيدك؛ يمكنك السحب والتحويل الآن.',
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
  return adminSetFrozen(req.params.id, true, res, req, until);
});
app.post('/api/admin/users/:id/unfreeze', requireAdmin, (req, res) => adminSetFrozen(req.params.id, false, res, req, 0));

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
    const result=change();store._save();const snapshot=JSON.stringify(store.db);
    await pool.query('INSERT INTO kv_store (k,v,updated_at) VALUES (?,?,?) ON DUPLICATE KEY UPDATE v=VALUES(v),updated_at=VALUES(updated_at)',['apex-data.json',snapshot,Date.now()]);
    _lastSnapshotHash['apex-data.json']=_persistHash(snapshot);return result;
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
      const receivedAt=Date.now();const n=store.addNotification(u.id,{title:t,body:b,kind:'admin',receivedAt});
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
  store.addNotification(u.id, {
    title: 'شحن رصيد',
    kind: 'money',
    body: 'تمت إضافة ' + amt + ' ' + cur + ' إلى رصيدك من الإدارة.',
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
  await markets.refreshSymbols(list);
}
function freshPriceOf(sym) {
  const at = markets.freshAt.get(sym) || 0;
  if (at && Date.now()-at<=30000) return Number(markets.get(sym).c)||null;
  const p=prices.get(sym);
  if(p && Date.now()-p.updatedAt<=30000) return Number(p.price)||null;
  return null;
}
function priceOf(sym) {
  const list = markets.getAll() || [];
  const m = list.find((t) => (t.symbol || t.s) === sym);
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
async function runBalanceIntegrityAudit() {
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
    res.json({ ok: true, items });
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
app.get('/api/apx', (req, res) => { res.json(apx.config()); });
app.get('/api/apx/history', (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 500, 5000);
  res.json(apx.history(limit));
});
// شموع APX المركزية (نفس الشموع لكل الحسابات، محفوظة على السيرفر)
app.get('/api/apx/klines', (req, res) => {
  const interval = String(req.query.interval || '15m');
  if (!VALID_INTERVAL.has(interval)) return res.status(400).json({ error: 'bad_interval' });
  const limit = Math.min(MAX_DEEP, Math.max(1, Math.floor(Number(req.query.limit) || 5000)));
  res.json(apx.klines(interval, limit));
});
// A logged-in user reports an APX buy; the server decides if it is "big"
// (>= APX_BIG_ORDER USDT) and, if so, records an admin notification. The email
// is taken from the authenticated session, never trusted from the client body.
app.post('/api/apx/notify', requireUser, (req, res) => {
  const b = req.body || {};
  res.json(apx.notify({ side: b.side, qty: b.qty, price: b.price, value: b.value, email: req.user.email }));
});
// APX execution is blocked by the emergency gate until server-side settlement exists.
app.post('/api/apx/trade', requireUser, (req, res) => {
  const b = req.body || {};
  res.json(apx.trade({ side: b.side, qty: b.qty, value: b.value, email: req.user.email }));
});
// رصيد المستخدم الحالي من APX (مرجعي على السيرفر)
app.get('/api/apx/holding', requireUser, (req, res) => {
  const qty = apx.getHold(req.user.email);
  res.json({ qty, usdt: +(qty * apx.config().price).toFixed(2) });
});
// سجل عمليات APX للمستخدم (Order History)
app.get('/api/apx/orders', requireUser, (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 100, 500);
  res.json(apx.orders({ email: req.user.email, limit }));
});
// Admin: read full config + history, update price/change/volume/supply/enabled,
// and manage big-order notifications. All guarded by requireAdmin.
app.get('/api/admin/apx', requireAdmin, (req, res) => {
  res.json({ config: apx.config(), history: apx.history(500), bigOrder: apx.bigOrder });
});
// أرصدة المستخدمين من APX مقيّمة بالدولار (للوحة الأدمن)
app.get('/api/admin/apx/holdings', requireAdmin, (req, res) => {
  res.json(apx.holdingsList());
});
// إدارة يدوية لرصيد مستخدم من APX (ضبط لقيمة محددة أو إضافة/خصم)
// body: { email, qty, mode: 'set' | 'add' }
app.post('/api/admin/apx/holding', requireAdmin, (req, res) => {
  const b = req.body || {};
  const email = String(b.email || '').trim().toLowerCase();
  if (!email) return res.status(400).json({ ok: false, error: 'bad_email' });
  const n = Number(b.qty);
  if (!isFinite(n)) return res.status(400).json({ ok: false, error: 'bad_qty' });
  const qty = (b.mode === 'add') ? apx.addHold(email, n) : apx.setHold(email, n);
  res.json({ ok: true, email, qty, usdt: +(qty * apx.config().price).toFixed(2) });
});
app.post('/api/admin/apx', requireAdmin, (req, res) => {
  res.json({ ok: true, config: apx.update(req.body || {}) });
});
app.get('/api/admin/apx/notifications', requireAdmin, (req, res) => {
  res.json(apx.notifications({ unreadOnly: req.query.unread === '1' }));
});
app.post('/api/admin/apx/notifications/read', requireAdmin, (req, res) => {
  res.json(apx.markRead((req.body && req.body.ids) || null));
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
    // خذ نسخة أمان من الحالة الراهنة قبل الاستعادة (حتى يمكن التراجع)
    try {
      const preId = await createBackup('pre-restore');
      try { logSecurity(req, { kind: 'backup_created', severity: 'info', detail: 'نسخة أمان تلقائية قبل الاستعادة #' + preId, meta: { id: preId, label: 'pre-restore', beforeRestoreOf: String(req.params.id) } }); } catch (e) {}
    } catch (e) {}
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
    const roi30 = Math.max(-100, Math.min(100000, Number(b.roi30) || 0));
    const win = Math.max(0, Math.min(100, Number(b.win_rate) || 0));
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
    if (image && image.length > 2800000) image = '';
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

// ---- لوحة إحصائيات المنشورات العامة (نظرة شاملة) ----
app.get('/api/square/stats/overview', requireUser, async (req, res) => {
  try {
    const [[t]]  = await pool.query('SELECT COUNT(*) AS n FROM square_posts WHERE deleted_at IS NULL');
    const [[lk]] = await pool.query('SELECT COUNT(*) AS n FROM square_likes');
    const [[cm]] = await pool.query('SELECT COUNT(*) AS n FROM square_comments');
    const [[rp]] = await pool.query('SELECT COUNT(*) AS n FROM square_reposts');
    const [[vw]] = await pool.query('SELECT COUNT(*) AS n FROM square_views');
    const [top] = await pool.query(
      'SELECT p.id, p.author, p.content, p.created_at, ' +
      ' (SELECT COUNT(*) FROM square_likes l WHERE l.post_id = p.id) AS likes, ' +
      ' (SELECT COUNT(*) FROM square_comments c WHERE c.post_id = p.id) AS comments, ' +
      ' (SELECT COUNT(*) FROM square_reposts r WHERE r.post_id = p.id) AS reposts, ' +
      ' (SELECT COUNT(*) FROM square_views v WHERE v.post_id = p.id) AS views ' +
      'FROM square_posts p WHERE p.deleted_at IS NULL ORDER BY (' +
      ' (SELECT COUNT(*) FROM square_likes l WHERE l.post_id = p.id) + ' +
      ' (SELECT COUNT(*) FROM square_comments c WHERE c.post_id = p.id) * 2 + ' +
      ' (SELECT COUNT(*) FROM square_reposts r WHERE r.post_id = p.id) * 3' +
      ') DESC, p.created_at DESC LIMIT 6');
    const [authors] = await pool.query('SELECT author, COUNT(*) AS posts FROM square_posts WHERE deleted_at IS NULL GROUP BY author ORDER BY posts DESC LIMIT 6');
    const [tags] = await pool.query('SELECT tag, COUNT(*) AS n FROM square_tags GROUP BY tag ORDER BY n DESC LIMIT 10');
    const days = 14; const now = Date.now(); const dayMs = 86400000;
    const [recent] = await pool.query('SELECT created_at FROM square_posts WHERE created_at >= ?', [now - days * dayMs]);
    const daily = new Array(days).fill(0);
    for (const row of recent) {
      const idx = Math.floor((now - Number(row.created_at)) / dayMs);
      if (idx >= 0 && idx < days) daily[days - 1 - idx]++;
    }
    res.json({ ok: true, totals: { posts: t.n, likes: lk.n, comments: cm.n, reposts: rp.n, views: vw.n }, top, authors, tags, daily });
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
    if (image.length > 2800000) image = '';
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
  const activeSid = getActiveSid(tok.id);
  if (!activeSid || !tok.sid || tok.sid !== activeSid) return false;   // جهاز آخر سجّل دخوله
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
  const nxt = encodeURIComponent('/' + name);
  res.setHeader('Cache-Control', 'no-store');
  return res.redirect(302, 'login.html?next=' + nxt);
});

// Arriving notification toast on authenticated platform pages, after page auth.
const toastPages=new Set(['index.html','notifications.html','wallet.html','markets.html','trading.html','futures.html','assets.html','deposit.html','withdraw.html','transfer.html','convert.html','copy.html','square.html','profile.html','settings.html']);
app.use((req,res,next)=>{
  if(req.method!=='GET'||String(req.query.guest||'')==='1')return next();
  const name=req.path==='/'?'index.html':String(req.path||'').replace(/^\//,'');
  if(!toastPages.has(name))return next();
  try{const file=join(__dirname,'public',name);if(!existsSync(file))return next();let html=readFileSync(file,'utf8');
    if(!html.includes('notification-toast.js'))html=html.replace(/<\/body\s*>/i,'<link rel="stylesheet" href="notification-toast.css?v=console-2"><script src="notification-toast.js?v=console-2"></script></body>');
    res.setHeader('Cache-Control','no-store');res.type('html').send(html);
  }catch(e){next();}
});

app.use(express.static(join(__dirname, 'public'), {
  etag: true,
  lastModified: true,
  maxAge: '7d',
  setHeaders: (res, filePath) => {
    if (/\.html?$/i.test(filePath)) {
      res.setHeader('Cache-Control', 'no-cache');
    } else {
      res.setHeader('Cache-Control', 'public, max-age=604800, stale-while-revalidate=86400');
    }
  },
}));

app.listen(PORT, DEV_OTP_ENABLED ? '127.0.0.1' : '0.0.0.0', () => {
    console.log('Server is running');
});
app.post('/api/auth/register', strictLimiter, async (req, res) => {
  try {
    const { name, email, password, country, idDocType, idImage } = req.body || {};

    if (!name || String(name).trim().length < 2) return res.status(400).json({ error: 'bad_name' });
    if (!EMAIL_RE.test(String(email || ''))) return res.status(400).json({ error: 'bad_email' });
    // سياسة كلمة المرور: 8 أحرف على الأقل + حرف كبير + حرف صغير + رقم + رمز
    if (!password || String(password).length < 8) return res.status(400).json({ error: 'weak_password' });
    {
      const pw = String(password);
      const need = {
        len: pw.length >= 8,
        upper: /[A-Z\u0621-\u064A]/.test(pw),
        lower: /[a-z\u0621-\u064A]/.test(pw),
        digit: /[0-9]/.test(pw),
        symbol: /[^A-Za-z0-9\u0621-\u064A\s]/.test(pw),
      };
      // الحروف العربية ما إلها حالة (كبير/صغير) — نعتبرها حالة واحدة ونطلب
      // اللاتينية للحالتين فقط إذا كانت كلمة المرور لاتينية بالكامل.
      const hasArabic = /[\u0621-\u064A]/.test(pw);
      const hasLatin = /[A-Za-z]/.test(pw);
      if (hasArabic && !hasLatin) { need.upper = need.lower = true; }
      if (!need.len || !need.upper || !need.lower || !need.digit || !need.symbol) {
        return res.status(400).json({ error: 'weak_password' });
      }
    }

    const emailNorm = String(email).trim().toLowerCase();
    const cleanName = String(name).trim().slice(0, 120);
    const cleanCountry = String(country || '').trim().slice(0, 80);
    const img = validIdImage(idImage);
    const docType = ID_DOC_TYPES.has(String(idDocType || '')) ? String(idDocType) : null;

    // التحقق من وجود الإيميل مسبقاً
    const [existingUsers] = await pool.query('SELECT id FROM users WHERE email = ?', [emailNorm]);
    if (existingUsers.length > 0) {
      return res.status(409).json({ error: 'email_exists' });
    }

    // حالة الحساب: pending إذا كان التوثيق يتطلّب موافقة الأدمن (الافتراضي)
    const status = REQUIRE_APPROVAL ? 'pending' : 'approved';

    // إدخال المستخدم مع كلمة مرور مشفّرة والحالة
    const [result] = await pool.query(
      'INSERT INTO users (username, name, email, password, status, country) VALUES (?, ?, ?, ?, ?, ?)',
      [cleanName, cleanName, emailNorm, hashPassword(password), status, cleanCountry]
    );
    const userId = result.insertId;

    // حفظ وثيقة الهوية (KYC) إن وجدت
    if (img && docType) {
      try {
        await pool.query(
          'INSERT INTO id_documents (user_id, doc_type, image) VALUES (?, ?, ?) ' +
          'ON DUPLICATE KEY UPDATE doc_type = VALUES(doc_type), image = VALUES(image)',
          [userId, docType, img]);
        try { store.setIdDoc(String(userId), docType, img); } catch (e) {}
      } catch (e) { console.warn('[register] id-doc save failed:', e.message); }
    }

    // إنشاء محفظة افتراضية برصيد 0 (best-effort: الرصيد الفعلي يعيش في الدفتر
    // الموحّد داخل store، وجدول wallets هنا لعرض السيولة في لوحة الأدمن فقط —
    // فلا يجوز أن يُفشِل خللٌ فيه عملية التسجيل كلها).
    try {
      await pool.query(
        'INSERT INTO wallets (user_id, currency, balance, locked_balance) VALUES (?, ?, ?, ?) ' +
        'ON DUPLICATE KEY UPDATE balance = balance',
        [userId, 'USDT', 0.00000000, 0.00000000]
      );
    } catch (e) { console.warn('[register] wallet seed failed:', e.message); }

    // أنشئ سجل الدفتر الموحّد (store) بنفس معرّف MySQL لتوحيد الأرصدة
    try { store.ensureUser(String(userId), { uid: userId, name: cleanName, email: emailNorm, country: cleanCountry, status }); } catch (e) {}

    // سجل العمليات: إنشاء حساب + حالة التوثيق
    try {
      logOps(req, {
        user: { id: String(userId), uid: userId, name: cleanName, email: emailNorm },
        category: 'kyc',
        kind: (img && docType) ? 'kyc_submitted' : 'account_created',
        status: (status === 'approved') ? 'ok' : 'pending',
        detail: (img && docType)
          ? ('تسجيل حساب مع رفع وثيقة (' + docType + ') — بانتظار المراجعة')
          : 'تسجيل حساب جديد',
        meta: { status, hasDoc: !!(img && docType) },
      });
    } catch (e) {}

    // أصدر توكناً حتى يستطيع المستخدم دخول واجهة الانتظار (تحت المراجعة)
    const token = signUserToken(userId);
    res.json({
      ok: true,
      token,
      status,
      user: { id: String(userId), uid: userId, username: cleanName, name: cleanName, email: emailNorm, status }
    });
  } catch (err) {
    console.error('MySQL Register Error:', err);
    res.status(500).json({ error: 'Database insertion failed' });
  }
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
    try { setActiveSid(user.id, b64url(randomBytes(24))); } catch (e) {}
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
