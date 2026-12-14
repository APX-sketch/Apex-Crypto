// binanceHosts.js
// ---------------------------------------------------------------------------
// Resilient Binance host failover.
//
// WHY: Binance blocks a lot of cloud / datacenter IP ranges and some regions
// with HTTP 451 ("Unavailable For Legal Reasons") or 403. That is exactly what
// happens the moment you move the server from a laptop to a cloud host.
//
// FIX: `data-api.binance.vision` is Binance's PUBLIC market-data domain. It
// serves the very same `/api/v3/*` endpoints (ticker / klines / depth /
// exchangeInfo), needs NO API key, and is NOT geo/datacenter blocked. So we try
// it FIRST, then fall back to the normal API hosts if needed.
//
// Override anytime with env:  BINANCE_HOSTS="https://h1,https://h2"
//                      (or)   BINANCE_HOST="https://single-host"
// ---------------------------------------------------------------------------

import { altFetch, getLastAltSource } from './altDataSources.js';
import { PublicDataCache } from './public-data-cache.js';
const publicCache=new PublicDataCache();
const outboundStats={hostAttempts:0,hostErrors:0,alternativeAttempts:0,estimatedRequestUrlBytes:0};
const hostRetryAt=new Map();
export function getExternalCacheStats(){return {cache:publicCache.stats(),...outboundStats,measurement:'Binance transport only; request URL size excludes headers/TLS. Alternative source internal calls, futures direct fetches, SQL, mail and other services are not counted.'};}

const DEFAULT_HOSTS = [
  'https://data-api.binance.vision', // public market data — works on cloud IPs
  'https://api.binance.com',
  'https://api-gcp.binance.com',
  'https://api1.binance.com',
  'https://api2.binance.com',
  'https://api3.binance.com',
];

const ENV_HOSTS = (process.env.BINANCE_HOSTS || process.env.BINANCE_HOST || '')
  .split(',')
  .map((s) => s.trim().replace(/\/+$/, ''))
  .filter(Boolean);

const APPROVED_HOSTS = new Set([...DEFAULT_HOSTS, 'https://api4.binance.com']);
const selectedHosts = ENV_HOSTS.length ? ENV_HOSTS : DEFAULT_HOSTS;
if (selectedHosts.some((host) => !APPROVED_HOSTS.has(host)))
  throw new Error('BINANCE_HOSTS must contain approved Binance HTTPS origins only.');
export const BINANCE_HOSTS = [...new Set(selectedHosts)];
const PUBLIC_PATHS = new Set(['/api/v3/ticker/24hr', '/api/v3/ticker/price',
  '/api/v3/depth', '/api/v3/klines', '/api/v3/exchangeInfo']);

// Index of the last host that worked, so we try it first next time instead of
// re-walking blocked hosts on every single request.
let _preferred = 0;
// Human-readable name of the source currently serving data (for /api/health).
let _activeSource = '';
export function getActiveSource() { return _activeSource || currentBinanceHost(); }

async function fetchOne(host, path, qs, timeoutMs) {
  const url = host + path + (qs ? '?' + qs : '');
  outboundStats.hostAttempts++;outboundStats.estimatedRequestUrlBytes+=Buffer.byteLength(url);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      redirect: 'error',
      headers: { 'User-Agent': 'apex-price-server/1.0', Accept: 'application/json' },
      signal: ctrl.signal,
    });
    if (!response.ok){if([403,418,429,451,503].includes(response.status)){const retry=Number(response.headers?.get('retry-after'));hostRetryAt.set(host,Date.now()+Math.min(300000,Math.max(30000,Number.isFinite(retry)?retry*1000:30000)));}throw new Error('market HTTP '+response.status);}
    // Keep the abort timer alive until the response body is consumed.
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

// Fetch a Binance public endpoint, walking the host list (preferred first)
// until one answers OK. `qs` is a query string WITHOUT the leading '?'.
// Returns parsed JSON, or throws if every host failed.
async function fetchExternal(path, qs = '', { timeoutMs = 8000, allowAlt = true } = {}) {
  if (!PUBLIC_PATHS.has(path) || typeof qs !== 'string' || qs.length > 16000) throw new Error('invalid_market_request');
  timeoutMs = Math.min(15000, Math.max(1000, Number(timeoutMs) || 8000));
  const n = BINANCE_HOSTS.length;
  let lastErr = null;
  for (let i = 0; i < n; i++) {
    const idx = (_preferred + i) % n;
    const host = BINANCE_HOSTS[idx];
    if(Date.now()<(hostRetryAt.get(host)||0))continue;
    try {
      const data = await fetchOne(host, path, qs, timeoutMs);
      _preferred = idx; // remember the winner for next time
      _activeSource = 'Binance (' + host.replace(/^https?:\/\//, '') + ')';
      return data;
    } catch (e) {
      outboundStats.hostErrors++;lastErr = e; // network error / timeout / abort -> try next host
    }
  }
  if (!allowAlt) throw lastErr || new Error('Binance historical data unavailable');
  // Every Binance host is blocked/unreachable -> try OKX, then Bybit. They
  // return Binance-shaped data so nothing downstream needs to change.
  try {
    outboundStats.alternativeAttempts++;const alt = await altFetch(path, qs);
    if (alt != null) { _activeSource = getLastAltSource(); return alt; }
  } catch (e) { lastErr = e; }
  throw lastErr || new Error('all data sources failed');
}

// Which host is currently preferred (handy for /health or logging).
export function currentBinanceHost() {
  return BINANCE_HOSTS[_preferred] || BINANCE_HOSTS[0];
}

// TTL is opt-in. Financial refresh callers retain zero-TTL freshness by default.
export async function binanceFetch(path, qs='', options={}){
 if(!PUBLIC_PATHS.has(path)||typeof qs!=='string'||qs.length>16000)throw Error('invalid_market_request');
 const normalized=new URLSearchParams(qs);normalized.sort();
 for(const name of ['symbols']){if(normalized.has(name)){try{const list=JSON.parse(normalized.get(name));if(Array.isArray(list)&&list.every(x=>typeof x==='string'))normalized.set(name,JSON.stringify([...new Set(list)].sort()));}catch{}}}
 const canonical=normalized.toString(),key=path+'?'+canonical+'|alt:'+(options.allowAlt!==false);
 return publicCache.get(key,()=>fetchExternal(path,canonical,options),{ttlMs:options.cacheMs??0});
}
