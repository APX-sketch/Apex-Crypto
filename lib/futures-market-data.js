// Public USD-M perpetual market data for the platform.
//
// Binance blocks many cloud IPs on fapi.binance.com (HTTP 451/403). The old
// transport had ONE host and a GLOBAL circuit breaker, so a single 451 also
// killed mark price -> every trade was rejected and the UI fell back to spot.
// Here each venue and host cools down independently, and real perpetual marks
// are read from Bybit / OKX when Binance is blocked.
// A spot price is NEVER used as an execution mark; if no perpetual venue is
// reachable the ticker explicitly says execution is unavailable.
const BINANCE_HOSTS=['https://fapi.binance.com','https://fapi1.binance.com','https://fapi2.binance.com','https://fapi3.binance.com','https://fapi4.binance.com'];
const PATHS=new Set(['/fapi/v1/exchangeInfo','/fapi/v1/premiumIndex','/fapi/v1/ticker/24hr','/fapi/v1/depth','/fapi/v1/klines']);
const INTERVALS=new Set(['1m','5m','15m','1h','4h','1d']);
const BYBIT_IV={'1m':'1','5m':'5','15m':'15','1h':'60','4h':'240','1d':'D'};
const OKX_IV={'1m':'1m','5m':'5m','15m':'15m','1h':'1H','4h':'4H','1d':'1D'};
const okxInst=s=>{const m=/^([A-Z0-9]{2,12})USDT$/.exec(s);return m?m[1]+'-USDT-SWAP':null;};

async function json(url,timeoutMs=1800){const c=new AbortController(),timer=setTimeout(()=>c.abort(),timeoutMs);try{const r=await fetch(url,{signal:c.signal,redirect:'error',headers:{Accept:'application/json','User-Agent':'apex-futures-market/1.0'}});if(!r.ok){const e=Error('market_http_'+r.status);e.status=r.status;throw e;}const d=await r.json();if(d&&((d.retCode!==undefined&&Number(d.retCode)!==0)||(d.code!==undefined&&String(d.code)!=='0')))throw Error('market_error');return d;}finally{clearTimeout(timer);}}
function validTime(value){const t=Number(value);if(!Number.isSafeInteger(t)||Date.now()-t>4000||t>Date.now()+1000)throw Error('stale_market');return t;}
const pos=v=>{const n=Number(v);if(v===null||v===''||!Number.isFinite(n)||n<=0)throw Error('bad_price');return n;};
function cleanBars(raw,limit,endTime){if(!Array.isArray(raw)||raw.length>limit)throw Error('invalid_history');const map=new Map();for(const r of raw){if(!Array.isArray(r)||r.length<6)throw Error('invalid_history');const a=r.slice(0,6).map(Number);const[t,o,h,l,c,v]=a;if(r.slice(0,6).some(x=>x===null||x==='')||!a.every(Number.isFinite)||!Number.isSafeInteger(t)||t<=0||t>Date.now()+60000||(endTime!==undefined&&t>endTime)||Math.min(o,h,l,c)<=0||v<0||h<Math.max(o,c,l)||l>Math.min(o,c,h))throw Error('invalid_history');map.set(t,a);}return [...map.values()].sort((a,b)=>a[0]-b[0]);}


export function createFuturesMarketData(proxy){
 const cache=new Map(),flight=new Map(),origins=new WeakMap();let probeAt=0,probeResult=null,probeFlight=null;
 const blocked=new Map();
 let preferredHost=0;
 const usable=key=>!((blocked.get(key)||0)>Date.now());
 const cool=(key,ms)=>blocked.set(key,Date.now()+ms);
 const failMs=e=>[418,429].includes(e.status)?300000:[403,451].includes(e.status)?120000:15000;
 function put(key,data,ttl){if(cache.size>=512)cache.delete(cache.keys().next().value);cache.set(key,{data,until:Date.now()+ttl});}

 async function binance(path,params){
  const qs=new URLSearchParams(params);qs.sort();
  // Concurrent bounded probes keep cold startup below the browser timeout.
  const hosts=BINANCE_HOSTS.map((host,i)=>({host,i})).filter(({host})=>usable(host));
  if(hosts.length){
   try{return await Promise.any(hosts.map(async({host,i})=>{try{const data=await json(host+path+'?'+qs,2200);if(data&&Number(data.code)<0)throw Error('market_error');preferredHost=i;return data;}catch(e){cool(host,failMs(e));throw e;}}));}catch(_){}
  }
  throw Error('futures_market_unavailable');
 }

 // ---- Bybit linear perpetuals (same symbols as Binance, including 1000X) ----
 const bybit={
  async raw(symbol){const key='bybit:ticker:'+symbol,hit=cache.get(key);if(hit&&hit.until>Date.now())return hit.data;
  
   const d=await json('https://api.bybit.com/v5/market/tickers?category=linear&symbol='+encodeURIComponent(symbol),2200);
   const row=d&&d.result&&d.result.list&&d.result.list[0];if(!row)throw Error('venue_unavailable');
   pos(row.markPrice);row.quoteAt=validTime(d.time);put(key,row,700);return row;},
  async mark(s){const r=await bybit.raw(s);return {price:pos(r.markPrice),at:validTime(r.quoteAt),source:'bybit'};},
  async ticker(s){const r=await bybit.raw(s);return {lastPrice:r.lastPrice,highPrice:r.highPrice24h,lowPrice:r.lowPrice24h,openPrice:r.prevPrice24h,priceChange:String(Number(r.lastPrice)-Number(r.prevPrice24h)),priceChangePercent:String(Number(r.price24hPcnt)*100),volume:r.volume24h,quoteVolume:r.turnover24h,weightedAvgPrice:r.lastPrice};},
  async depth(s){const d=await json('https://api.bybit.com/v5/market/orderbook?category=linear&symbol='+encodeURIComponent(s)+'&limit=20',2200);const r=d.result||{};if(!Array.isArray(r.b)||!Array.isArray(r.a))throw Error('venue_unavailable');return {bids:r.b,asks:r.a};},
  async klines(s,interval,limit,endTime){const q=new URLSearchParams({category:'linear',symbol:s,interval:BYBIT_IV[interval]||'15',limit:String(Math.min(1000,limit))});if(endTime!=null)q.set('end',String(endTime));const d=await json('https://api.bybit.com/v5/market/kline?'+q,3200);const list=d&&d.result&&d.result.list;if(!Array.isArray(list)||!list.length)throw Error('venue_unavailable');return list.map(r=>[Number(r[0]),r[1],r[2],r[3],r[4],r[5]]).sort((a,b)=>a[0]-b[0]);},
  async exchangeInfo(){const d=await json('https://api.bybit.com/v5/market/instruments-info?category=linear&limit=1000',4200);const list=d&&d.result&&d.result.list;if(!Array.isArray(list)||!list.length)throw Error('venue_unavailable');return {symbols:list.filter(x=>x.quoteCoin==='USDT'&&x.settleCoin==='USDT'&&x.status==='Trading'&&x.contractType==='LinearPerpetual').map(x=>({symbol:x.symbol,baseAsset:x.baseCoin,quoteAsset:x.quoteCoin,status:'TRADING',contractType:'PERPETUAL'}))};}
 };

 // ---- OKX USDT swaps (single-unit symbols only) ----
 const okx={
  inst(s){const m=/^([A-Z0-9]{2,12})USDT$/.exec(s);return m?m[1]+'-USDT-SWAP':null;},
  async mark(s){const inst=okx.inst(s);if(!inst)throw Error('venue_symbol_unsupported');const key='okx:mark:'+inst,hit=cache.get(key);if(hit&&hit.until>Date.now())return hit.data;
   const d=await json('https://www.okx.com/api/v5/public/mark-price?instType=SWAP&instId='+inst,2200);const row=d&&d.data&&d.data[0];if(!row)throw Error('venue_unavailable');const out={price:pos(row.markPx),at:validTime(row.ts),source:'okx'};put(key,out,800);return out;},
  async ticker(s){const inst=okx.inst(s);if(!inst)throw Error('venue_symbol_unsupported');const d=await json('https://www.okx.com/api/v5/market/ticker?instId='+inst,2200);const r=d&&d.data&&d.data[0];if(!r)throw Error('venue_unavailable');return {lastPrice:r.last,highPrice:r.high24h,lowPrice:r.low24h,openPrice:r.open24h,priceChange:String(Number(r.last)-Number(r.open24h)),priceChangePercent:String((Number(r.last)/Number(r.open24h)-1)*100),volume:r.vol24h,quoteVolume:r.volCcy24h,weightedAvgPrice:r.last};},
  async depth(s){const inst=okx.inst(s);if(!inst)throw Error('venue_symbol_unsupported');const d=await json('https://www.okx.com/api/v5/market/books?instId='+inst+'&sz=20',2200);const r=d&&d.data&&d.data[0];if(!r)throw Error('venue_unavailable');return {bids:(r.bids||[]).map(x=>[x[0],x[1]]),asks:(r.asks||[]).map(x=>[x[0],x[1]])};},
  async klines(s,interval,limit,endTime){const inst=okx.inst(s);if(!inst)throw Error('venue_symbol_unsupported');const q=new URLSearchParams({instId:inst,bar:OKX_IV[interval]||'15m',limit:String(Math.min(300,limit))});if(endTime!=null)q.set('after',String(endTime));const d=await json('https://www.okx.com/api/v5/market/'+(endTime!=null?'history-candles':'candles')+'?'+q,3200);const list=d&&d.data;if(!Array.isArray(list)||!list.length)throw Error('venue_unavailable');return list.map(r=>[Number(r[0]),r[1],r[2],r[3],r[4],r[5]]).sort((a,b)=>a[0]-b[0]);},
  async exchangeInfo(){const d=await json('https://www.okx.com/api/v5/public/instruments?instType=SWAP',4200);const list=(d&&d.data||[]).filter(x=>/-USDT-SWAP$/.test(x.instId)&&x.state==='live'&&x.settleCcy==='USDT');if(!list.length)throw Error('venue_unavailable');return {symbols:list.map(x=>({symbol:x.instId.replace('-USDT-SWAP','')+'USDT',baseAsset:x.instId.replace('-USDT-SWAP',''),quoteAsset:'USDT',status:'TRADING',contractType:'PERPETUAL'}))};}
 };

 async function fetchMarket(path,params={}){
  if(!PATHS.has(path))throw Error('bad_market_path');
  const args={...params};const pinned=args.source;delete args.source;
  if(pinned&&!['binance_usdm','bybit','okx'].includes(pinned))throw Error('bad_source');
  const qs=new URLSearchParams(args);qs.sort();const key=(pinned||'auto')+':'+path+'?'+qs;
  const ttl=path.includes('exchangeInfo')?600000:path.includes('premiumIndex')?700:path.includes('klines')?(Number(params.limit)<=2?1000:600000):2000;
  const hit=cache.get(key);if(hit&&hit.until>Date.now())return hit.data;
  if(flight.has(key))return flight.get(key);if(flight.size>=24)throw Error('market_busy');
  const job=(async()=>{
   let data,source;
   try{if(pinned&&pinned!=='binance_usdm')throw Error('pinned_venue');data=await binance(path,args);source='binance_usdm';}
   catch(e){
    if(pinned==='binance_usdm')throw e;
    if(path==='/fapi/v1/premiumIndex'){
     for(const [name,venue] of [['bybit',bybit],['okx',okx]]){if(pinned&&pinned!==name)continue;try{const q=await venue.mark(args.symbol);data={markPrice:q.price,time:q.at};source=name;break;}catch(_){} }
     if(!data)throw Error('futures_market_unavailable');
    }
    else if(path==='/fapi/v1/ticker/24hr'){
     const names=['bybit','okx'];
     for(const name of names){if(pinned&&pinned!==name)continue;try{data=await (name==='bybit'?bybit:okx).ticker(args.symbol);source=name;break;}catch(_){} }
     if(!data)throw Error('futures_market_unavailable');
    }else if(path==='/fapi/v1/depth'){
     for(const [name,fn] of [['bybit',s=>bybit.depth(s)],['okx',s=>okx.depth(s)]]){if(pinned&&pinned!==name)continue;try{data=await fn(args.symbol);source=name;break;}catch(_){} }
     if(!data)throw Error('futures_market_unavailable');
    }else if(path==='/fapi/v1/klines'){
     const end=args.endTime!=null?Number(args.endTime):undefined;
     for(const [name,fn] of [['bybit',(...a)=>bybit.klines(...a)],['okx',(...a)=>okx.klines(...a)]]){if(pinned&&pinned!==name)continue;try{data=await fn(args.symbol,args.interval,Number(args.limit)||1000,end);source=name;break;}catch(_){} }
     if(!data)throw Error('futures_market_unavailable');
    }else if(path==='/fapi/v1/exchangeInfo'){
     for(const [name,fn] of [['bybit',()=>bybit.exchangeInfo()],['okx',()=>okx.exchangeInfo()]]){if(pinned&&pinned!==name)continue;try{data=await fn();source=name;break;}catch(_){} }
     if(!data)throw Error('futures_market_unavailable');
    }else throw e;
   }
   if(path.includes('premiumIndex')){pos(data.markPrice);validTime(data.time);}
   if(path.includes('klines'))data=cleanBars(data,Number(args.limit)||1000,args.endTime);
   if(path.includes('exchangeInfo')&&(!Array.isArray(data.symbols)||!data.symbols.length))throw Error('bad_catalog');
   try{if(data&&typeof data==='object')origins.set(data,source);}catch(_){}
   try{data.marketSource=source;}catch(_){}
   put(key,data,ttl);return data;
  })().finally(()=>flight.delete(key));flight.set(key,job);return job;
 }

 const scale=(v,m)=>(pos(v)/m).toFixed(8);
 async function display(type,symbol,interval,limit,contract,quote,endTime){
  const c=await contract(symbol),real=c.exchangeSymbol,m=c.unitMultiplier,venue=c.marketSource||'binance_usdm';
  if(type==='ticker'){
   const q=await quote(symbol);let t=null;try{t=await fetchMarket('/fapi/v1/ticker/24hr',{symbol:real,source:venue});}catch(_){}
   const out={...(t||{}),symbol,exchangeSymbol:real,unitMultiplier:m,markPrice:q.price,markTime:q.at,marketSource:q.source||'binance_usdm',executionPriceAvailable:true,statisticsAvailable:!!t};
   out.lastPrice=t&&t.lastPrice!=null?scale(t.lastPrice,m):q.price;
   for(const k of ['highPrice','lowPrice','openPrice','weightedAvgPrice'])out[k]=t&&t[k]!=null?scale(t[k],m):null;
   out.priceChange=t&&t.priceChange!=null?String(Number(t.priceChange)/m):null;
   out.priceChangePercent=t&&t.priceChangePercent!=null?t.priceChangePercent:null;
   out.volume=t&&t.volume!=null?String(Number(t.volume)*m):null;out.quoteVolume=t&&t.quoteVolume!=null?t.quoteVolume:null;
   return out;
  }
  if(type==='depth'){const d=await fetchMarket('/fapi/v1/depth',{symbol:real,limit:20,source:venue});return {...d,bids:(d.bids||[]).map(([p,q])=>[scale(p,m),String(Number(q)*m)]),asks:(d.asks||[]).map(([p,q])=>[scale(p,m),String(Number(q)*m)]),marketSource:origins.get(d)||(venue==='auto'?'binance_usdm':venue)};}
  if(type==='klines'){
   if(!INTERVALS.has(interval))throw Error('bad_interval');
   const want=Math.min(20000,Math.max(1,Number(limit)||1000));let end=endTime;const result=new Map();
   for(let i=0;i<20&&result.size<want;i++){
    const params={symbol:real,interval,limit:Math.min(1000,want-result.size),source:venue};if(end!==undefined)params.endTime=end;
    const rows=cleanBars(await fetchMarket('/fapi/v1/klines',params),params.limit,end);if(!rows.length)break;
    for(const r of rows){const row=[...r];for(const k of [1,2,3,4])row[k]=Number(scale(row[k],m));row[5]*=m;result.set(row[0],row);}
    const oldest=rows[0][0];if(end!==undefined&&oldest>=end)break;end=oldest-1;if(rows.length<params.limit)break;
   }
   return {rows:[...result.values()].sort((a,b)=>a[0]-b[0]).slice(-want),source:origins.get(result)||(venue==='auto'?'binance_usdm':venue)};
  }
  throw Error('bad_type');
 }
 async function probe(){if(probeResult&&Date.now()-probeAt<30000)return probeResult;if(probeFlight)return probeFlight;probeFlight=runProbe().then(result=>{probeAt=Date.now();probeResult=result;return result;}).finally(()=>probeFlight=null);return probeFlight;}
 async function runProbe(){
  const probes=[['binance','https://fapi.binance.com/fapi/v1/premiumIndex?symbol=BTCUSDT'],['bybit','https://api.bybit.com/v5/market/tickers?category=linear&symbol=BTCUSDT'],['okx','https://www.okx.com/api/v5/public/mark-price?instType=SWAP&instId=BTC-USDT-SWAP']];
  const out={};
  await Promise.all(probes.map(async([name,url])=>{const t=Date.now();try{await json(url,2500);out[name]={ok:true,ms:Date.now()-t};}catch(e){out[name]={ok:false,error:e.message||String(e)};}}));
  return out;
 }
 return {fetchMarket,display,probe};
}
