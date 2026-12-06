import express from 'express';import rateLimit from 'express-rate-limit';
import {FuturesService} from './futures-service.js';
export function installFutures({app,pool,authenticate,store,initialBalances,spotAvailable,onCache,onInvalidate,readOnly=false,apx}){
 const quotes=new Map(),flights=new Map(),marketFlights=new Map();let catalog=null,catalogAt=0,catalogFlight=null;
 async function contracts(){if(catalog&&Date.now()-catalogAt<600000)return catalog;if(catalogFlight)return catalogFlight;catalogFlight=(async()=>{const data=await fetchMarket('/fapi/v1/exchangeInfo',{});const active=(data.symbols||[]).filter(x=>x.status==='TRADING'&&x.contractType==='PERPETUAL'&&x.quoteAsset==='USDT');catalog=new Map();for(const x of active)catalog.set(x.symbol,{...x,exchangeSymbol:x.symbol,unitMultiplier:1});for(const x of active){const m=/^(1000|10000|100000|1000000)([A-Z][A-Z0-9]*)USDT$/.exec(x.symbol);if(m){const alias=m[2]+'USDT';if(!catalog.has(alias))catalog.set(alias,{...x,symbol:alias,baseAsset:m[2],exchangeSymbol:x.symbol,unitMultiplier:Number(m[1])});}}catalogAt=Date.now();return catalog;})().finally(()=>catalogFlight=null);return catalogFlight;}
 async function contract(sym){const c=(await contracts()).get(sym);if(!c)throw Error('unsupported_symbol');return c;}
 const scaled=(v,m)=>{const n=Number(v)/m;if(!Number.isFinite(n)||n<=0)throw Error('bad_price');return n.toFixed(8);};
 async function fetchMarket(path,params){const qs=new URLSearchParams(params).toString(),key=path+'?'+qs;if(marketFlights.has(key))return marketFlights.get(key);const job=(async()=>{const controller=new AbortController(),t=setTimeout(()=>controller.abort(),7000);try{const r=await fetch('https://fapi.binance.com'+path+'?'+qs,{signal:controller.signal,headers:{Accept:'application/json'}});if(!r.ok)throw Error('futures_market_unavailable');return await r.json();}finally{clearTimeout(t);}})().finally(()=>marketFlights.delete(key));marketFlights.set(key,job);return job;}
 async function quote(sym){const cached=quotes.get(sym);if(cached&&Date.now()-cached.at<1500)return cached;if(flights.has(sym))return flights.get(sym);const work=(async()=>{
  let q;if(sym==='APXUSDT'){
   const price=Number(apx.config().price);if(!Number.isFinite(price)||price<=0)throw Error('market_unavailable');q={price:price.toFixed(8),at:Date.now(),source:'apx_internal_mark'};
  }else{
   const c=await contract(sym);const d=await fetchMarket('/fapi/v1/premiumIndex',{symbol:c.exchangeSymbol});const price=scaled(d.markPrice,c.unitMultiplier);if(!/^[0-9]+(\.[0-9]+)?$/.test(price)||Number(price)<=0||!d.time||Date.now()-Number(d.time)>7000)throw Error('market_unavailable');q={price,at:Number(d.time),source:'binance_usdm_mark'};
  }
  quotes.set(sym,q);if(quotes.size>200)quotes.delete(quotes.keys().next().value);return q;
 })().finally(()=>flights.delete(sym));flights.set(sym,work);return work;}
 const service=new FuturesService({pool,quote,store,initialBalances,spotAvailable,onCache,onInvalidate,readOnly});let readyError=null;const ready=service.init().catch(e=>{readyError=e;service.failed=true;service.locked=true;console.error('[futures-init]',e.message);});
 const router=express.Router();router.use(authenticate);router.use(async(req,res,next)=>{res.setHeader('Cache-Control','no-store');await ready;if(readyError||service.failed)return res.status(503).json({ok:false,error:'futures_storage_unavailable'});if(req.user.frozen)return res.status(403).json({ok:false,error:'account_frozen'});next();});
 const limiter=rateLimit({windowMs:60000,max:30,standardHeaders:true,legacyHeaders:false,message:{ok:false,error:'too_many_operations'}});
 router.get('/state',async(req,res)=>{try{res.json(await service.state(req.user.id));}catch(e){res.status(503).json({ok:false,error:'futures_state_unavailable'});}});
 router.post('/operation',limiter,async(req,res)=>{try{const b=req.body||{};if(b.action==='transfer'&&req.user.status!=='approved')return res.status(403).json({ok:false,error:'account_not_approved'});res.json(await service.operation(req.user.id,b));}catch(e){const known=new Set(['invalid_number','bad_request','idempotency_key_required','idempotency_conflict','state_conflict','bad_action','unsupported_symbol','position_not_found','position_already_settled','bad_amount','bad_direction','insufficient_balance','bad_order','position_limit','size_too_small','bad_margin','bad_limit','order_not_found','bad_close_fraction','bad_leverage','unsafe_leverage','bad_take_profit','bad_stop_loss','market_unavailable','spot_reserved']);const code=known.has(e.message)?e.message:'futures_storage_unavailable';res.status(code==='market_unavailable'||code==='futures_storage_unavailable'?503:409).json({ok:false,error:code});}});
 app.use('/api/futures-v2',router);
 app.get('/api/futures-market/:type',async(req,res)=>{res.setHeader('Cache-Control','no-store');const symbol=String(req.query.symbol||'').toUpperCase();if(!/^[A-Z0-9]{2,16}USDT$/.test(symbol))return res.status(400).json({error:'bad_symbol'});try{
  const c=await contract(symbol),real=c.exchangeSymbol,m=c.unitMultiplier,type=req.params.type;
  if(type==='ticker'){
   const [d,mark]=await Promise.all([fetchMarket('/fapi/v1/ticker/24hr',{symbol:real}),quote(symbol)]);
   const ticker={...d,symbol,exchangeSymbol:real,unitMultiplier:m,markPrice:mark.price,markTime:mark.at};
   for(const k of ['lastPrice','highPrice','lowPrice','openPrice','priceChange','weightedAvgPrice'])if(d[k]!==undefined)ticker[k]=(Number(d[k])/m).toFixed(8);
   ticker.volume=String(Number(d.volume)*m);return res.json(ticker);
  }
  if(type==='klines'){const interval=String(req.query.interval||'15m');if(!['1m','5m','15m','1h','4h','1d'].includes(interval))return res.status(400).json({error:'bad_interval'});
   const raw=await fetchMarket('/fapi/v1/klines',{symbol:real,interval,limit:Math.min(1500,Math.max(2,Number(req.query.limit)||300))});return res.json(raw.map(r=>{const row=[...r];for(const i of [1,2,3,4])row[i]=scaled(row[i],m);row[5]=String(Number(row[5])*m);return row;}));
  }
  if(type==='depth'){const d=await fetchMarket('/fapi/v1/depth',{symbol:real,limit:20});for(const key of ['asks','bids'])d[key]=(d[key]||[]).map(([p,q])=>[scaled(p,m),String(Number(q)*m)]);return res.json(d);}
  return res.status(404).json({error:'bad_type'});
 }catch(_){res.status(503).json({error:'futures_market_unavailable'});}});
 app.get('/api/futures-symbols',async(req,res)=>{try{const map=await contracts();res.json({symbols:[...map.values()].map(s=>({symbol:s.symbol,baseAsset:s.baseAsset,quoteAsset:s.quoteAsset,status:s.status,pricePrecision:s.pricePrecision,quantityPrecision:s.quantityPrecision,exchangeSymbol:s.exchangeSymbol,unitMultiplier:s.unitMultiplier}))});}catch(_){res.status(503).json({error:'futures_market_unavailable'});}});

 let working=false;const timer=setInterval(async()=>{if(working||readyError)return;working=true;try{await ready;await service.tick();}catch(e){console.warn('[futures-worker]',e.message);}finally{working=false;}},3000);timer.unref();service.ready=ready;service.stop=()=>clearInterval(timer);return service;
}
