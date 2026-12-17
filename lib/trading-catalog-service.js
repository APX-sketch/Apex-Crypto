import {readFile,writeFile,mkdir,rename,stat} from 'node:fs/promises';
import {dirname,join} from 'node:path';
const clean=s=>String(s||'').toUpperCase().replace(/[^A-Z0-9]/g,'').slice(0,24);
export function normalizeAssets(input){const used=new Set(),out=[];for(const x of (Array.isArray(input)?input:[]).slice().sort((a,b)=>(a.rank||99999)-(b.rank||99999))){const base=String(x.symbol||'').toUpperCase();const q=x.quotes?.USD;if(!/^[A-Z0-9]{1,20}$/.test(base)||!q||!Number.isFinite(q.price)||q.price<=0||used.has(base)||!/^[-a-z0-9]{2,100}$/.test(x.id||''))continue;used.add(base);out.push({id:x.id,baseAsset:base,name:String(x.name||base).slice(0,90),rank:Number(x.rank)||99999,symbol:base+'USDT',quoteAsset:'USDT',lastPrice:q.price,priceChangePercent:Number(q.percent_change_24h)||0,quoteVolume:Number(q.volume_24h)||0,updatedAt:x.last_updated||null,source:'coinpaprika_usd_reference',tradable:false,reference:true,logoUrl:'https://static.coinpaprika.com/coin/'+x.id+'/logo.png'});}return out;}
export function installTradingCatalog({app,proxy,seedPath,cacheDir,logoSeed={},marketCache}){
let assets=[],loaded=false,loadFlight=null,refreshAt=0,refreshFlight=null,exchange=[],exchangeAt=0,exchangeFlight=null,exchangeReady=null;const pending=new Map(),failed=new Map();let active=0;const wait=[];
// Exchange metadata is ~4 MB. Keep a disk snapshot so a Render restart/deploy
// does not have to re-download it on the first visitor request.
const exchangePath=join(dirname(seedPath),'trading-catalog-exchange.json');
async function slot(fn){if(active>=4)await new Promise(r=>wait.push(r));active++;try{return await fn();}finally{active--;wait.shift()?.();}}
async function load(){if(loaded)return;if(loadFlight)return loadFlight;loadFlight=(async()=>{try{const data=JSON.parse(await readFile(seedPath,'utf8'));assets=Array.isArray(data.assets)?data.assets:normalizeAssets(data);}catch(e){console.warn('[market-catalog] seed unavailable:',e.message);}loaded=true;})().finally(()=>loadFlight=null);return loadFlight;}
async function loadExchange(){try{const j=JSON.parse(await readFile(exchangePath,'utf8'));const at=Number(j.at||0);if(Array.isArray(j.symbols)&&j.symbols.length&&Date.now()-at<172800000){exchange=j.symbols;exchangeAt=at;console.log('[market-catalog] exchange snapshot restored:',j.symbols.length);}}catch(e){if(e.code!=='ENOENT')console.warn('[market-catalog] exchange snapshot ignored:',e.message);}}
function ensureExchange(){if(!exchangeReady)exchangeReady=loadExchange();return exchangeReady;}
async function saveExchange(){try{await mkdir(dirname(exchangePath),{recursive:true});const tmp=exchangePath+'.tmp';await writeFile(tmp,JSON.stringify({at:exchangeAt,symbols:exchange}));await rename(tmp,exchangePath);}catch(e){console.warn('[market-catalog] exchange snapshot not saved:',e.message);}}
async function refresh(){if(refreshFlight||Date.now()-refreshAt<21600000)return refreshFlight;refreshAt=Date.now();refreshFlight=(async()=>{const r=await fetch('https://api.coinpaprika.com/v1/tickers',{signal:AbortSignal.timeout(15000),redirect:'error'});if(!r.ok)throw Error('provider_'+r.status);const next=normalizeAssets(await r.json());if(next.length<1201)throw Error('incomplete_catalog');assets=next;await mkdir(dirname(seedPath),{recursive:true});const tmp=seedPath+'.tmp';await writeFile(tmp,JSON.stringify({provider:'coinpaprika',fetchedAt:new Date().toISOString(),assets}));await rename(tmp,seedPath);})().catch(e=>console.warn('[market-catalog] keeping last good snapshot:',e.message)).finally(()=>refreshFlight=null);return refreshFlight;}
// Exchange metadata is slow-moving. Live prices come from the same shared
// MarketCache used by /api/markets, never a second full ticker stream.
async function quotes(){
 await ensureExchange();
 if(Date.now()-exchangeAt<21600000&&exchange.length){
  // Symbol list may come from disk; prices must still be in the shared cache.
  if(!marketCache)throw Error('shared_market_cache_required');
  if(!marketCache.updatedAt)await marketCache.ensureReady();
  return exchange;
 }
 if(exchangeFlight)return exchangeFlight;
 exchangeFlight=(async()=>{
  if(!marketCache)throw Error('shared_market_cache_required');
  let info;
  try{info=await proxy.get('/api/v3/exchangeInfo',{},21600000,{timeoutMs:20000});}
  catch(first){console.warn('[market-catalog] exchangeInfo failed, retrying once:',first.message);info=await proxy.get('/api/v3/exchangeInfo',{},0,{timeoutMs:20000});}
  // Prices still come from the shared cache; no second ticker stream here.
  await marketCache.ensureReady();
  const built=(info.symbols||[]).filter(s=>s.status==='TRADING'&&s.isSpotTradingAllowed!==false).map(s=>{
   const t=marketCache.get(s.symbol);if(!t)return null;
   const tick=String((s.filters||[]).find(f=>f.filterType==='PRICE_FILTER')?.tickSize||'');
   const decimals=tick.includes('.')?tick.replace(/0+$/,'').split('.')[1]?.length||0:2;
   return {symbol:s.symbol,baseAsset:s.baseAsset,quoteAsset:s.quoteAsset,tradable:true,reference:false,source:'exchange_spot',pricePrecision:Math.min(12,decimals)};
  }).filter(Boolean);
  if(!built.length)throw Error('exchange_symbols_not_cached');
  exchange=built;exchangeAt=Date.now();saveExchange();
  console.log('[market-catalog] exchange metadata ready:',built.length,'symbols');
  return exchange;
 })().catch(e=>{console.warn('[market-catalog] exchange metadata failed:',e.message);
  // A restored symbol list without cached prices would render blank rows.
  if(exchange.length&&marketCache?.map?.size)return exchange;
  throw e;
 }).finally(()=>exchangeFlight=null);
 return exchangeFlight;
}
async function list(query={}){
 await load();refresh();
 const live=await quotes();
 if(!live.length)throw Error('exchange_market_unavailable');
 const assetMap=new Map(assets.map(x=>[x.baseAsset,x]));
 const requested=String(query.symbols||'').toUpperCase().split(',').filter(Boolean).slice(0,300),q=String(query.q||'').toUpperCase().trim().slice(0,80),quote=String(query.quote||'').toUpperCase();
 if(requested.length&&query.snapshot!=='1')await marketCache.refreshSymbols(requested);
 const rows=live.filter(x=>/^[A-Z0-9]{4,20}$/.test(x.symbol)&&/^[A-Z0-9]{2,12}$/.test(x.baseAsset)&&/^[A-Z0-9]{2,12}$/.test(x.quoteAsset)).map(x=>{const meta=assetMap.get(x.baseAsset);const t=marketCache.get(x.symbol)||{};return {...x,lastPrice:t.c,priceChangePercent:t.P,quoteVolume:t.q,updatedAt:marketCache.freshAt.get(x.symbol)||0,name:meta?.name||x.baseAsset,popularityRank:Number(meta?.rank)||999999,logoUrl:meta?.logoUrl,reference:false,tradable:true};}).filter(x=>(!requested.length||requested.includes(x.symbol))&&(!quote||quote==='ALL'||x.quoteAsset===quote)&&(!q||(x.symbol+' '+x.baseAsset+'/'+x.quoteAsset+' '+x.name).toUpperCase().includes(q.replace(/\s/g,''))));
 // No prices in the shared cache means the catalog is not actually serviceable.
 if(!rows.some(x=>Number(x.lastPrice)>0))throw Error('market_prices_unavailable');
 return rows;
}
function pick(x){return {symbol:x.symbol,baseAsset:x.baseAsset,quoteAsset:x.quoteAsset,name:x.name,popularityRank:x.popularityRank,pricePrecision:x.pricePrecision,tradable:x.tradable,reference:x.reference,lastPrice:x.lastPrice,priceChangePercent:x.priceChangePercent,quoteVolume:x.quoteVolume,updatedAt:x.updatedAt};}
async function marketsHandler(req,res,forceCompact){
 try{const rows=await list(req.query);res.setHeader('Cache-Control','public, max-age=300');res.setHeader('X-Catalog-Assets',String(rows.length));res.json(forceCompact||req.query.compact==='1'?rows.map(pick):rows);}
 catch(e){
  // Never swallow the reason: it is the only way to tell a blocked host from a
  // cold-start timeout in Render logs. Error bodies are never cacheable.
  console.error('[market-catalog] catalog unavailable:',e&&e.message||e,'| cache:',marketCache?.stats?JSON.stringify(marketCache.stats()):'none');
  res.setHeader('Cache-Control','no-store');
  res.status(503).json({error:'catalog_unavailable',reason:String(e&&e.message||e).slice(0,60)});
 }
}
app.get('/api/catalog/markets',(req,res)=>marketsHandler(req,res,false));
// Old markets.html builds called the path form; keep it working.
app.get('/api/catalog/markets/compact',(req,res)=>marketsHandler(req,res,true));
app.get('/api/trading/catalog',async(req,res)=>{try{const rows=await list({...req.query,favorites:1});res.json({ok:true,symbols:rows.filter(x=>x.tradable),assets:rows,source:'exchange_spot_pairs'});}catch(e){console.error('[market-catalog] trading catalog unavailable:',e.message);res.setHeader('Cache-Control','no-store');res.status(503).json({error:'catalog_unavailable'});}});
async function logo(base){await load();const file=join(cacheDir,base+'.img');try{if((await stat(file)).mtimeMs>Date.now()-30*86400000)return await readFile(file);}catch(_){}if(failed.has(base)&&failed.get(base)>Date.now())return null;if(pending.has(base))return pending.get(base);const work=slot(async()=>{const asset=assets.find(x=>x.baseAsset===base),urls=[logoSeed[base],asset?.logoUrl].filter(Boolean);for(const source of urls){try{const u=new URL(source);if(u.protocol!=='https:'||!['static.coinpaprika.com','bin.bnbstatic.com'].includes(u.hostname))continue;const r=await fetch(u,{signal:AbortSignal.timeout(6000),redirect:'error'});if(!r.ok)continue;const type=r.headers.get('content-type')||'';if(!/image\/(png|jpeg|webp)/i.test(type)||Number(r.headers.get('content-length'))>350000)continue;const reader=r.body.getReader(),parts=[];let size=0;while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>350000){await reader.cancel();throw Error('logo_too_large');}parts.push(Buffer.from(value));}const data=Buffer.concat(parts);if(!mime(data))continue;await mkdir(cacheDir,{recursive:true});const tmp=file+'.tmp';await writeFile(tmp,data);await rename(tmp,file);failed.delete(base);return data;}catch(_){} }failed.set(base,Date.now()+(urls.length?300000:21600000));if(failed.size>5000)failed.delete(failed.keys().next().value);return null;}).finally(()=>pending.delete(base));pending.set(base,work);return work;}
function mime(b){if(b.length>8&&b.subarray(0,8).toString('hex')==='89504e470d0a1a0a')return 'image/png';if(b[0]===255&&b[1]===216)return 'image/jpeg';if(b.toString('ascii',0,4)==='RIFF'&&b.toString('ascii',8,12)==='WEBP')return 'image/webp';return '';}
app.get(['/api/coin-logo/:base','/api/coin-logo/:base.png'],async(req,res)=>{const raw=String(req.params.base||'').replace(/\.png$/i,''),base=clean(raw);if(base!==raw.toUpperCase()||!base)return res.status(400).end();try{const data=await logo(base);if(!data){res.setHeader('Cache-Control','public, max-age=300');return res.status(404).end();}res.setHeader('Cache-Control','public, max-age=604800, stale-while-revalidate=2592000');res.type(mime(data)||'application/octet-stream').send(data);}catch(_){res.status(503).end();}});
return {list,refresh,logo};
}
