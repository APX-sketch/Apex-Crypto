// lib/tradfi-logo.js
// ---------------------------------------------------------------------------
// شعارات الأصول المولّدة داخل السيرفر (SVG) — تُخدم من /api/tradfi/logo/:ticker.
//
// لماذا توليد محلّي بدل روابط خارجية؟
//   • لا صور مكسورة إن حجب المستخدم/السيرفر الشبكة الخارجية أو تغيّر مزوّد الشعارات.
//   • لا طلبات طرف ثالث من متصفح المستخدم (خصوصية + سرعة + بلا تحذيرات CSP).
//   • نفس شكل الشعار في الشارت والقائمة ومراكز المحفظة وصفحة wallet.
//
// الشكل: مربّع بحواف دائرية بلون العلامة + علامة مبسّطة (رمز/حروف أولى).
// العلامات الرسمية (مايكروسوفت/أبل/أمازون/تسلا/إنفيديا/ميتا) مرسومة كمسارات
// متجهية مبسّطة؛ بقية الأصول تُعرض بحروفها أو رمزها (Au / Ag / € / £ …).
// ---------------------------------------------------------------------------

import { assetOf } from './tradfi-market.js';

const FONT = "'Segoe UI',Tahoma,Arial,Helvetica,sans-serif";

function text(str, size, color, dy) {
  return '<text x="32" y="' + (dy || 42) + '" text-anchor="middle" font-family="' + FONT + '" font-size="' + size + '" font-weight="700" fill="' + color + '" letter-spacing="-.5">' + str + '</text>';
}

// art: محتوى SVG داخل مربّع 64×64. bg: لون الخلفية. fg: لون العلامة الافتراضي.
const TILES = {
  // ---------- أسهم ----------
  AAPL: {
    bg: '#1b2027', fg: '#ffffff',
    art: '<path fill="#fff" d="M40.9 19.6c1.3-1.7 2.2-4 1.9-6.3-1.9.1-4.2 1.3-5.6 3-1.2 1.4-2.3 3.7-2 5.9 2.1.2 4.3-1 5.7-2.6Z"/>' +
      '<path fill="#fff" d="M42.9 23.1c-3.2-.2-5.9 1.8-7.5 1.8-1.6 0-3.9-1.7-6.5-1.7-3.4 0-6.5 2-8.3 5-3.5 6-1 15 2.5 19.9 1.7 2.4 3.7 5.1 6.3 5 2.5-.1 3.5-1.6 6.5-1.6s3.9 1.6 6.5 1.5c2.7 0 4.4-2.4 6.1-4.8 1.9-2.8 2.7-5.5 2.7-5.6-.1 0-5.3-2-5.3-8 0-5 4.1-7.4 4.3-7.5-2.4-3.4-6-3.7-7.3-3.6Z"/>',
  },
  MSFT: {
    bg: '#101720', fg: '#fff',
    art: '<rect x="13" y="13" width="17" height="17" fill="#f25022"/>' +
      '<rect x="34" y="13" width="17" height="17" fill="#7fba00"/>' +
      '<rect x="13" y="34" width="17" height="17" fill="#00a4ef"/>' +
      '<rect x="34" y="34" width="17" height="17" fill="#ffb900"/>',
  },
  NVDA: {
    bg: '#76b900', fg: '#0b1206',
    art: '<path d="M9.5 32c7.2-10.4 17.4-15.5 26.4-15.5S50.4 21.6 55 32c-4.6 10.4-10.1 15.5-19.1 15.5S16.7 42.4 9.5 32Z" fill="none" stroke="#0b1206" stroke-width="4.4"/>' +
      '<circle cx="34" cy="32" r="7" fill="#0b1206"/>',
  },
  TSLA: {
    bg: '#cc0000', fg: '#fff',
    art: '<path fill="#fff" d="M13.5 20.4c9.3-3.8 27.7-3.8 37 0l-2.7 4.8c-8.3-2.9-23.3-2.9-31.6 0L13.5 20.4Z"/>' +
      '<path fill="#fff" d="M28.7 24.2h6.6v25.4h-6.6z"/>',
  },
  AMZN: {
    bg: '#182430', fg: '#fff',
    art: '<text x="32" y="37" text-anchor="middle" font-family="' + FONT + '" font-size="27" font-weight="700" fill="#fff">a</text>' +
      '<path d="M17.5 40.5c9.8 5.4 19.2 5.4 28.5 0" stroke="#ff9900" stroke-width="3.8" fill="none" stroke-linecap="round"/>' +
      '<path d="M43.4 39.1l3.9 3.1-4.6 1.7z" fill="#ff9900"/>',
  },
  GOOGL: {
    bg: '#ffffff', fg: '#4285f4',
    art: '<text x="32" y="45" text-anchor="middle" font-family="' + FONT + '" font-size="36" font-weight="700" fill="#4285f4">G</text>' +
      '<path d="M42 31.5h-11" stroke="#4285f4" stroke-width="3.6" fill="none"/>' +
      '<path d="M13 26.5a19 19 0 0 1 6-8.4" stroke="#ea4335" stroke-width="3.2" fill="none" stroke-linecap="round"/>' +
      '<path d="M14 38a19 19 0 0 1-1-6.5" stroke="#fbbc05" stroke-width="3.2" fill="none" stroke-linecap="round"/>' +
      '<path d="M19.5 48.5a19 19 0 0 1-4.6-5.8" stroke="#34a853" stroke-width="3.2" fill="none" stroke-linecap="round"/>',
  },
  META: {
    bg: '#0866ff', fg: '#fff',
    art: '<circle cx="23.5" cy="32" r="9.4" fill="none" stroke="#fff" stroke-width="4.6"/>' +
      '<circle cx="40.5" cy="32" r="9.4" fill="none" stroke="#fff" stroke-width="4.6"/>',
  },
  // ---------- صناديق ----------
  SPY: { bg: '#12395f', fg: '#fff', art: text('SPY', 17, '#fff', 39) },
  QQQ: { bg: '#482f86', fg: '#fff', art: text('QQQ', 17, '#fff', 39) },
  // ---------- مؤشرات ----------
  US500: { bg: '#0a6b47', fg: '#fff', art: text('S&amp;P', 16, '#fff', 39) },
  US100: { bg: '#0d5578', fg: '#fff', art: text('NDX', 17, '#fff', 39) },
  US30: { bg: '#155e50', fg: '#fff', art: text('DJI', 18, '#fff', 39) },
  DE40: { bg: '#8a5a00', fg: '#fff', art: text('DAX', 17, '#fff', 39) },
  // ---------- سلع ----------
  XAUUSD: { bg: '#8a6a00', fg: '#ffe9a3', art: text('Au', 22, '#ffe9a3', 40) },
  XAGUSD: { bg: '#5b6672', fg: '#fff', art: text('Ag', 22, '#fff', 40) },
  WTIUSD: {
    bg: '#4e342e', fg: '#fff',
    art: '<path d="M32 13c8.4 11.6 14.4 17.6 14.4 24.6a14.4 14.4 0 0 1-28.8 0C17.6 30.6 23.6 24.6 32 13Z" fill="#ffcc80"/>' +
      '',
  },
  NGUSD: {
    bg: '#0a5c66', fg: '#fff',
    art: '<path d="M33 11c2.4 8.6-6.4 11.8-6.4 19.4 0 3.4 2.2 5.6 5.6 5.6 1.2-5.4 5.6-6.6 5.6-12 4.4 4.4 6.6 8.6 6.6 13a10.4 10.4 0 0 1-20.8 0c0-9.6 6.6-14 9.4-26Z" fill="#b2ebf2"/>',
  },
  // ---------- عملات ----------
  EURUSD: { bg: '#1c5bb8', fg: '#fff', art: text('€', 30, '#fff', 44) },
  GBPUSD: { bg: '#5b3fa8', fg: '#fff', art: text('£', 30, '#fff', 44) },
  USDJPY: { bg: '#a72b2b', fg: '#fff', art: text('¥', 30, '#fff', 44) },
  USDCHF: { bg: '#a8511a', fg: '#fff', art: text('Fr', 21, '#fff', 40) },
  AUDUSD: { bg: '#0f6f7d', fg: '#fff', art: text('A$', 22, '#fff', 41) },
};

const FALLBACK = { bg: '#1b2230', fg: '#cfd6e0' };

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** شعار SVG كامل لأصل معروف، أو null إن كان الرمز غير مدرج. */
export function logoSvg(ticker) {
  const t = String(ticker || '').toUpperCase();
  const asset = assetOf(t);
  if (!asset) return null;
  const tile = TILES[t] || FALLBACK;
  const initials = t.replace(/[^A-Z0-9]/g, '').slice(0, t.length > 6 ? 3 : 2) || t.slice(0, 2);
  const art = TILES[t] ? tile.art : text(esc(initials), initials.length > 2 ? 18 : 21, '#cfd6e0', 40);
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64" role="img" aria-label="' + esc(asset.name) + '">' +
    '<rect width="64" height="64" rx="15" fill="' + tile.bg + '"/>' +
    art +
    '<rect x="0.6" y="0.6" width="62.8" height="62.8" rx="14.6" fill="none" stroke="rgba(255,255,255,.14)" stroke-width="1.2"/>' +
    '</svg>';
}

export function logoContentType() { return 'image/svg+xml; charset=utf-8'; }
