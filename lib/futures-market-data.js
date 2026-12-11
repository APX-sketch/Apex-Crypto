// Shared server-side market transport. Spot fallback is DISPLAY ONLY.
import {createHistoryLoader} from '../market-history.js';
export function createFuturesMarketData(proxy){
 const cache=new Map(),flight=new Map(),blocked=new Map();
 const history=createHistoryLoader(proxy,{maxBars:5000,ttlMs:600000});
 const origins=['https://fapi.binance.com','https://fapi1.binance.com','https://fapi2.binance.com'];
 async function fetchMarket(path,params={}){
  if(!['/fapi/v1/exchangeInfo','/fapi/v1/premiumIndex','/fapi/v1/ticker/24hr','/fapi/v1/depth','/fapi/v1/klines'].includes(path))throw Error('bad_market_path');
  const qs=new URLSearchParams(params);qs.sort();const key=path+'?'+qs;
  const ttl=path.includes('exchangeInfo')?600000:path.includes('premiumIndex')?750:path.includes('klines')?(Number(params.limit)<=2?1500:60000):5000;
  const hit=cache.get(key);if(hit&&Date.now()-hit.at<ttl)return hit.data;
  if(flight.has(key))return flight.get(key);
  // History/depth failures must never trip the live mark-price circuit.
  if(Date.now()<(blocked.get(path)||0)||flight.size>=32)throw Error('futures_market_unavailable');
  const job=(async()=>{
   const deadline=Date.now()+6500;
   for(const origin of origins){
    const remain=deadline-Date.now();if(remain<250)break;
    const ctrl=new AbortController(),timer=setTimeout(()=>ctrl.abort(),Math.min(2100,remain));
    try{
     const r=await fetch(origin+path+'?'+qs,{signal:ctrl.signal,redirect:'error',headers:{Accept:'application/json'}});
     if(!r.ok){
      // Respect access restrictions and provider rate limits; never proxy around them.
      if([403,418,429,451].includes(r.status)){blocked.set(path,Date.now()+Math.min(300000,Math.max(3000,Number(r.headers.get('retry-after')||0)*1000)));throw Object.assign(Error('futures_market_unavailable'),{terminal:true});}
      if(r.status>=400&&r.status<500)throw Object.assign(Error('futures_market_unavailable'),{terminal:true});
      throw Error('futures_market_unavailable');
     }
     const data=await r.json();if(data&&Number(data.code)<0)throw Object.assign(Error('futures_market_unavailable'),{terminal:true});
     if(path.includes('premiumIndex')){const t=Number(data.time);if(!Number.isFinite(t)||Date.now()-t>5000||t>Date.now()+1000||!Number.isFinite(Number(data.markPrice))||Number(data.markPrice)<=0)throw Error('stale_futures_mark');}
     if(cache.size>=512)cache.delete(cache.keys().next().value);cache.set(key,{at:Date.now(),data});return data;
    }catch(e){if(e.terminal)throw e;}
    finally{clearTimeout(timer);}
   }
   blocked.set(path,Date.now()+1500);throw Error('futures_market_unavailable');
  })().finally(()=>flight.delete(key));flight.set(key,job);return job;
 }
 const scale=(v,m)=>{const n=Number(v)/m;if(!Number.isFinite(n)||n<=0)throw Error('bad_price');return n.toFixed(12);};
 async function display(type,symbol,interval,limit,contract,quote,referenceMarket){
  try{
   if(referenceMarket==='platform'&&symbol!=='APXUSDT'&&type==='depth'){const d=await proxy.get('/api/v3/depth',{symbol,limit:20},10000);return {...d,marketSource:'platform_reference'};}
   if(referenceMarket==='platform'&&symbol!=='APXUSDT'&&type==='klines'){return {rows:limit>1000?await history(symbol,interval,limit):await proxy.get('/api/v3/klines',{symbol,interval,limit},2000),source:'platform_reference'};}
   const tq=type==='ticker'?await quote(symbol):null;
   if(tq?.source==='platform_reference'){
    const d=tq.ticker||{};
    return {...d,symbol,lastPrice:tq.price,markPrice:tq.price,markTime:tq.at,marketSource:'platform_reference',executionPriceAvailable:true};
   }
   const c=tq?{exchangeSymbol:tq.exchangeSymbol||symbol,unitMultiplier:tq.unitMultiplier||1}:await contract(symbol),real=c.exchangeSymbol,m=c.unitMultiplier;
   if(type==='ticker'){const q=tq;let d;try{d=await fetchMarket('/fapi/v1/ticker/24hr',{symbol:real});}catch(_){return {symbol,lastPrice:q.price,markPrice:q.price,markTime:q.at,marketSource:'binance_usdm',executionPriceAvailable:true,priceChangePercent:null};}
    const out={...d,symbol,exchangeSymbol:real,unitMultiplier:m,markPrice:q.price,markTime:q.at,marketSource:'binance_usdm',executionPriceAvailable:true};
    for(const k of ['lastPrice','highPrice','lowPrice','openPrice','priceChange','weightedAvgPrice'])if(d[k]!=null)out[k]=(Number(d[k])/m).toFixed(12);out.volume=String(Number(d.volume)*m);return out;
   }
   if(type==='depth'){const d=await fetchMarket('/fapi/v1/depth',{symbol:real,limit:20});return {...d,bids:(d.bids||[]).map(([p,q])=>[scale(p,m),String(Number(q)*m)]),asks:(d.asks||[]).map(([p,q])=>[scale(p,m),String(Number(q)*m)]),marketSource:'binance_usdm'};}
   if(type==='klines'){const result=new Map();let end;
    for(let i=0;i<5&&result.size<limit;i++){const params={symbol:real,interval,limit:Math.min(1500,limit-result.size)};if(end!=null)params.endTime=end;
     const rows=await fetchMarket('/fapi/v1/klines',params);if(!Array.isArray(rows))throw Error('invalid_history');if(!rows.length)break;
     for(const r of rows){if(!Array.isArray(r)||r.length<6)throw Error('invalid_history');const row=[...r];for(const n of [1,2,3,4])row[n]=scale(row[n],m);row[5]=String(Number(row[5])*m);result.set(Number(row[0]),row);}
     const oldest=Math.min(...rows.map(r=>Number(r[0])));if(end!=null&&oldest>=end)break;end=oldest-1;if(rows.length<params.limit)break;
    }return {rows:[...result.values()].sort((a,b)=>Number(a[0])-Number(b[0])).slice(-limit),source:'binance_usdm'};
   }
  }catch(e){
   // Use the very same spot proxy/cache as the trading page, never for settlement.
   if(type==='ticker'){const d=await proxy.get('/api/v3/ticker/24hr',{symbol},10000);return {...d,symbol,markPrice:null,marketSource:'spot_display_fallback',executionPriceAvailable:false};}
   if(type==='depth'){const d=await proxy.get('/api/v3/depth',{symbol,limit:20},10000);return {...d,marketSource:'spot_display_fallback'};}
   if(type==='klines'){return {rows:limit>1000?await history(symbol,interval,limit):await proxy.get('/api/v3/klines',{symbol,interval,limit},limit<=2?1500:60000),source:'spot_display_fallback'};}
   throw e;
  }
  throw Error('bad_type');
 }
 return {fetchMarket,display};
}
