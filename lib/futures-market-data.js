// Shared server-side market transport. Spot fallback is DISPLAY ONLY.
import {createHistoryLoader} from '../market-history.js';
export function createFuturesMarketData(proxy){
 const cache=new Map(),flight=new Map();let blockedUntil=0;
 const history=createHistoryLoader(proxy,{maxBars:5000,ttlMs:600000});
 async function fetchMarket(path,params={}){
  if(!['/fapi/v1/exchangeInfo','/fapi/v1/premiumIndex','/fapi/v1/ticker/24hr','/fapi/v1/depth','/fapi/v1/klines'].includes(path))throw Error('bad_market_path');
  const qs=new URLSearchParams(params);qs.sort();const key=path+'?'+qs;
  const ttl=path.includes('exchangeInfo')?600000:path.includes('premiumIndex')?1000:path.includes('klines')?(Number(params.limit)<=2?1500:60000):5000;
  const hit=cache.get(key);if(hit&&Date.now()-hit.at<ttl)return hit.data;
  if(flight.has(key))return flight.get(key);
  if(Date.now()<blockedUntil||flight.size>=16)throw Error('futures_market_unavailable');
  const job=(async()=>{const ctrl=new AbortController(),timer=setTimeout(()=>ctrl.abort(),7000);
   try{const r=await fetch('https://fapi.binance.com'+path+'?'+qs,{signal:ctrl.signal,redirect:'error',headers:{Accept:'application/json'}});
    if(!r.ok){if([403,418,429,451].includes(r.status))blockedUntil=Date.now()+Math.min(300000,Math.max(30000,Number(r.headers.get('retry-after')||0)*1000));throw Error('futures_market_unavailable');}
    const data=await r.json();if(data&&Number(data.code)<0)throw Error('futures_market_unavailable');
    if(cache.size>=512)cache.delete(cache.keys().next().value);cache.set(key,{at:Date.now(),data});return data;
   }catch(e){blockedUntil=Math.max(blockedUntil,Date.now()+10000);throw Error('futures_market_unavailable');}
   finally{clearTimeout(timer);}
  })().finally(()=>flight.delete(key));flight.set(key,job);return job;
 }
 const scale=(v,m)=>{const n=Number(v)/m;if(!Number.isFinite(n)||n<=0)throw Error('bad_price');return n.toFixed(12);};
 async function display(type,symbol,interval,limit,contract,quote){
  try{
   const c=await contract(symbol),real=c.exchangeSymbol,m=c.unitMultiplier;
   if(type==='ticker'){const [d,q]=await Promise.all([fetchMarket('/fapi/v1/ticker/24hr',{symbol:real}),quote(symbol)]);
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
