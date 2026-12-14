// Binance public website metadata. Not a documented Spot API contract.
import { binanceFetch } from './lib/binanceHosts.js';
const URL_INFO='https://www.binance.com/bapi/composite/v1/public/marketing/symbol/list';
const num=v=>v!==null&&v!==undefined&&v!==''&&Number.isFinite(Number(v))?Number(v):null;
const text=v=>typeof v==='string'?v.slice(0,600):'';
function safeUrl(v){try{const u=new URL(v);return u.protocol==='https:'&&!u.username&&!u.password?u.href:null;}catch(_){return null;}}
export function normalizeBinanceCoin(row,ticker,symbol,at,stale=false){
  const links={};const site=safeUrl(row.website);if(site)links.homepage=site;
  const explorers=Array.isArray(row.explorerUrls)?row.explorerUrls:[];
  const explorer=explorers.map(safeUrl).find(Boolean);if(explorer)links.explorer=explorer;
  const circulate=num(row.circulatingSupply),max=num(row.maxSupply);
  return {symbol:text(row.baseAsset||row.name),pair:symbol,name:text(row.fullName||row.name),
    rank:num(row.rank),marketCap:num(row.marketCap),fdv:num(row.fullyDilutedMarketCap),
    volume24h:num(row.volumeGlobal??row.volume),volumeScope:'global_metadata',
    pairVolume24h:num(ticker?.quoteVolume),pairQuote:text(row.quoteAsset),
    circulating:circulate,totalSupply:num(row.totalSupply),maxSupply:max,
    infiniteSupply:row.infiniteSupply===true,genesisDate:row.issueDate||null,
    ath:num(row.allTimeHighPrice),athDate:row.allTimeHighDate||null,
    atl:num(row.allTimeLowPrice),atlDate:row.allTimeLowDate||null,
    tags:Array.isArray(row.tagInfos)?row.tagInfos.map(x=>text(x.display||x.tag)).filter(Boolean).slice(0,20):[],
    supplyRatio:circulate!=null&&max>0?circulate/max*100:null,
    change24h:num(ticker?.priceChangePercent??row.dayChange),price:num(ticker?.lastPrice),
    links,source:'Binance',metadataEndpoint:URL_INFO,updatedAt:at,stale,
    note:'بيانات Binance العامة؛ الحقول غير المتاحة لا يتم تقديرها.'};
}
export function createBinanceCoinInfo({fetchImpl=fetch,tickerFetch=binanceFetch,ttlMs=3600000}={}){
  let snapshot=null,pending=null,retryAt=0;const tickers=new Map(),inflight=new Map();
  async function metadata(){
    if(snapshot&&Date.now()-snapshot.at<ttlMs)return {...snapshot,stale:false};
    if(pending)return pending;
    if(Date.now()<retryAt){if(snapshot&&Date.now()-snapshot.at<Math.max(ttlMs,3600000))return {...snapshot,stale:true};throw Error('metadata_retry_later');}
    pending=(async()=>{
      const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),12000);
      try{
        const r=await fetchImpl(URL_INFO,{redirect:'error',signal:controller.signal,headers:{Accept:'application/json'}});
        if(!r.ok)throw new Error('metadata HTTP '+r.status);
        if(Number(r.headers.get('content-length'))>4000000)throw new Error('metadata too large');
        const reader=r.body.getReader();let size=0;const chunks=[];
        while(true){const {value,done}=await reader.read();if(done)break;size+=value.length;if(size>4000000){await reader.cancel();throw new Error('metadata too large');}chunks.push(Buffer.from(value));}
        const payload=JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if(payload.code!=='000000'||!Array.isArray(payload.data)||!payload.data.length)throw new Error('invalid metadata');
        retryAt=0;snapshot={rows:payload.data,at:Date.now()};return {...snapshot,stale:false};
      }catch(e){retryAt=Date.now()+60000;if(snapshot&&Date.now()-snapshot.at<Math.max(ttlMs,3600000))return {...snapshot,stale:true};throw e;}
      finally{clearTimeout(timer);}
    })().finally(()=>pending=null);return pending;
  }
  async function ticker(symbol){
    const hit=tickers.get(symbol);if(hit&&Date.now()-hit.at<30000)return hit.data;
    if(inflight.has(symbol))return inflight.get(symbol);
    if(inflight.size>=16)return null;
    const work=(async()=>{try{const data=await tickerFetch('/api/v3/ticker/24hr','symbol='+encodeURIComponent(symbol),{allowAlt:false,cacheMs:30000});
      if(tickers.size>=256)tickers.delete(tickers.keys().next().value);tickers.set(symbol,{at:Date.now(),data});return data;
    }catch(_){return null;}})().finally(()=>inflight.delete(symbol));inflight.set(symbol,work);return work;
  }
  return async function coinInfo(symbol){
    const info=await metadata();const exact=info.rows.find(x=>x.symbol===symbol);
    // Only match an exact base/quote pair; no symbol-name guesses or wrapped-token substitutions.
    let row=exact;
    if(!row){
      const exchange=await tickerFetch('/api/v3/exchangeInfo','symbol='+encodeURIComponent(symbol),{allowAlt:false,cacheMs:21600000});
      const pair=exchange?.symbols?.find(x=>x.symbol===symbol);
      if(pair){const source=info.rows.find(x=>x.baseAsset===pair.baseAsset&&x.quoteAsset==='USDT')||info.rows.find(x=>x.baseAsset===pair.baseAsset);
        if(source)row={...source,symbol,baseAsset:pair.baseAsset,quoteAsset:pair.quoteAsset};}
    }
    if(!row)throw new Error('unsupported_symbol');
    const tick=await ticker(symbol);return normalizeBinanceCoin(row,tick,symbol,info.at,info.stale);
  };
}
