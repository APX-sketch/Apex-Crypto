import express from 'express';import rateLimit from 'express-rate-limit';
import {createFuturesMarketData} from './futures-market-data.js';
import {FuturesService} from './futures-service.js';
export function installFutures({app,pool,authenticate,store,initialBalances,spotAvailable,onCache,onInvalidate,onSnapshotPersisted,readOnly=false,apx,marketProxy,waitLegacy,platformQuote,referenceMarket='binance'}){
 if(!['platform','binance'].includes(referenceMarket))throw Error('invalid_futures_reference_market');
 const market=createFuturesMarketData(marketProxy);
 const quotes=new Map(),flights=new Map(),marketFlights=new Map();let catalog=null,catalogAt=0,catalogFlight=null;
 async function contracts(){if(catalog&&Date.now()-catalogAt<600000)return catalog;if(catalogFlight)return catalogFlight;catalogFlight=(async()=>{const data=await fetchMarket('/fapi/v1/exchangeInfo',{});const active=(data.symbols||[]).filter(x=>x.status==='TRADING'&&x.contractType==='PERPETUAL'&&x.quoteAsset==='USDT');catalog=new Map();for(const x of active)catalog.set(x.symbol,{...x,exchangeSymbol:x.symbol,unitMultiplier:1});for(const x of active){const m=/^(1000|10000|100000|1000000)([A-Z][A-Z0-9]*)USDT$/.exec(x.symbol);if(m){const alias=m[2]+'USDT';if(!catalog.has(alias))catalog.set(alias,{...x,symbol:alias,baseAsset:m[2],exchangeSymbol:x.symbol,unitMultiplier:Number(m[1])});}}catalogAt=Date.now();return catalog;})().finally(()=>catalogFlight=null);return catalogFlight;}
 async function contract(sym){const c=(await contracts()).get(sym);if(!c)throw Error('unsupported_symbol');return c;}
 const scaled=(v,m)=>{const n=Number(v)/m;if(!Number.isFinite(n)||n<=0)throw Error('bad_price');return n.toFixed(8);};
 const fetchMarket=market.fetchMarket;
 async function quote(sym,reference){const platform=reference==='platform_reference'||(!reference&&referenceMarket==='platform');const cacheKey=(platform?'platform':'binance')+'|'+sym;const cached=quotes.get(cacheKey);if(cached&&Date.now()-cached.at<750)return cached;if(flights.has(cacheKey))return flights.get(cacheKey);const work=(async()=>{
  let q;if(sym==='APXUSDT'){
   const price=Number(apx.config().price);if(!Number.isFinite(price)||price<=0)throw Error('market_unavailable');q={price:price.toFixed(8),at:Date.now(),source:'apx_internal_mark'};
  }else if(platform){if(!platformQuote)throw Error('platform_quote_not_configured');try{q=await platformQuote(sym);}catch(e){if(e.message==='unsupported_symbol')throw e;throw Error('market_unavailable');}const price=Number(q?.price),at=Number(q?.at);if(!(price>0)||!Number.isFinite(price)||!Number.isFinite(at)||Date.now()-at>5000||at>Date.now()+1000)throw Error('market_unavailable');q={...q,price:price.toFixed(8),at,source:'platform_reference',exchangeSymbol:sym,unitMultiplier:1};
  }else{
   let c=catalog?.get(sym),d;
   if(!c){try{d=await fetchMarket('/fapi/v1/premiumIndex',{symbol:sym});if(d.symbol!==sym)throw Error('bad_symbol');c={exchangeSymbol:sym,unitMultiplier:1};}catch(_){d=null;c=await contract(sym);}}
   if(!d)d=await fetchMarket('/fapi/v1/premiumIndex',{symbol:c.exchangeSymbol});
   if(d.symbol!==c.exchangeSymbol)throw Error('bad_symbol');
   const price=scaled(d.markPrice,c.unitMultiplier);if(!/^[0-9]+(\.[0-9]+)?$/.test(price)||Number(price)<=0||!d.time||Date.now()-Number(d.time)>5000||Number(d.time)>Date.now()+1000)throw Error('market_unavailable');q={price,at:Number(d.time),source:'binance_usdm_mark',exchangeSymbol:c.exchangeSymbol,unitMultiplier:c.unitMultiplier};
  }
  quotes.set(cacheKey,q);if(quotes.size>200)quotes.delete(quotes.keys().next().value);return q;
 })().finally(()=>flights.delete(cacheKey));flights.set(cacheKey,work);return work;}
 const service=new FuturesService({pool,quote,store,initialBalances,spotAvailable,onCache,onInvalidate,onSnapshotPersisted,waitLegacy,readOnly});let readyError=null;const ready=service.init().catch(e=>{readyError=e;service.failed=true;service.locked=true;console.error('[futures-init]',e.message);});
 const router=express.Router();router.use(authenticate);router.use(async(req,res,next)=>{res.setHeader('Cache-Control','no-store');await ready;if(readyError||service.failed)return res.status(503).json({ok:false,error:'futures_storage_unavailable'});if(req.user.frozen)return res.status(403).json({ok:false,error:'account_frozen'});next();});
 const limiter=rateLimit({windowMs:60000,max:30,standardHeaders:true,legacyHeaders:false,message:{ok:false,error:'too_many_operations'}});
 router.get('/state',async(req,res)=>{try{res.json(await service.state(req.user.id));}catch(e){res.status(503).json({ok:false,error:'futures_state_unavailable'});}});
 router.get('/request/:key',async(req,res)=>{try{res.json(await service.requestStatus(req.user.id,String(req.params.key)));}catch(e){res.status(e.message==='idempotency_key_required'?400:503).json({ok:false,error:e.message==='idempotency_key_required'?e.message:'futures_storage_unavailable'});}});
 router.get('/history',async(req,res)=>{try{const x={limit:req.query.limit===undefined?50:Number(req.query.limit)};if(req.query.beforeAt!==undefined||req.query.beforeId!==undefined){x.beforeAt=Number(req.query.beforeAt);x.beforeId=req.query.beforeId;}res.json(await service.eventsPage(req.user.id,x));}catch(e){res.status(e.message==='bad_history_cursor'?400:503).json({ok:false,error:e.message==='bad_history_cursor'?e.message:'futures_storage_unavailable'});}});
 router.post('/operation',limiter,async(req,res)=>{try{const b=req.body||{};if(req.headers.origin&&req.headers.origin!==req.protocol+'://'+req.get('host'))return res.status(403).json({ok:false,error:'cross_origin_operation',outcome:'rejected'});if(b.action==='transfer'&&req.user.status!=='approved')return res.status(403).json({ok:false,error:'account_not_approved'});res.json(await service.operation(req.user.id,b));}catch(e){const known=new Set(['invalid_number','bad_request','unexpected_field','idempotency_key_required','idempotency_conflict','state_conflict','bad_action','unsupported_symbol','position_not_found','position_already_settled','bad_amount','bad_direction','insufficient_balance','bad_order','position_limit','size_too_small','bad_margin','bad_limit','order_not_found','bad_close_fraction','bad_leverage','unsafe_leverage','bad_take_profit','bad_stop_loss','market_unavailable','spot_reserved']);const code=known.has(e.message)?e.message:(e.message==='futures_market_unavailable'?'market_unavailable':'futures_storage_unavailable');console.warn('[futures-operation-rejected]',String(req.user.id),String(req.body?.key||''),String(req.body?.action||''),code,e.message);res.status(code==='market_unavailable'||code==='futures_storage_unavailable'?503:409).json({ok:false,error:code,outcome:e.outcome|| (code==='futures_storage_unavailable'?'unknown':'rejected')});}});
 app.use('/api/futures-v2',router);
 app.get('/api/futures-market/:type',async(req,res)=>{
  const type=req.params.type,symbol=String(req.query.symbol||'').toUpperCase();
  if(!['ticker','depth','klines'].includes(type))return res.status(404).json({error:'bad_type'});
  if(!/^[A-Z0-9]{2,16}USDT$/.test(symbol))return res.status(400).json({error:'bad_symbol'});
  const interval=String(req.query.interval||'15m'),limit=Math.min(500,Math.max(2,Math.floor(Number(req.query.limit)||500)));
  if(type==='klines'&&!['1m','5m','15m','1h','4h','1d'].includes(interval))return res.status(400).json({error:'bad_interval'});
  try{const d=await market.display(type,symbol,interval,limit,contract,quote,referenceMarket);
   const source=type==='klines'?d.source:d.marketSource;res.setHeader('X-Market-Source',source);res.setHeader('Cache-Control','private, max-age=2');
   return res.json(type==='klines'?d.rows:d);
  }catch(e){console.warn('[futures-market]',type,symbol,e.message);return res.status(503).json({error:'market_data_unavailable'});}
 });
 app.get('/api/futures-symbols',async(req,res)=>{
  if(referenceMarket==='platform'){try{const d=await marketProxy.get('/api/v3/exchangeInfo',{},3600000);return res.json({symbols:(d.symbols||[]).filter(s=>s.quoteAsset==='USDT'&&s.status==='TRADING'),marketSource:'platform_reference'});}catch(_){return res.status(503).json({error:'market_data_unavailable'});}}
  try{const map=await contracts();return res.json({symbols:[...map.values()],marketSource:'binance_usdm'});}
  catch(e){try{const d=await marketProxy.get('/api/v3/exchangeInfo',{},3600000);res.setHeader('Cache-Control','private, max-age=60');return res.json({symbols:(d.symbols||[]).filter(s=>s.quoteAsset==='USDT'&&s.status==='TRADING'),marketSource:'spot_display_fallback'});}
   catch(_){return res.status(503).json({error:'market_data_unavailable'});}}
 });

 // Price monitoring stays responsive; SQL is needed only for an actual settlement.
 const tickMs=Math.max(500,Math.min(5000,Number(process.env.FUTURES_MONITOR_MS)||1000));
 const reconcileMs=Math.max(30000,Number(process.env.FUTURES_RECONCILE_MS)||60000);
 const timer=setInterval(async()=>{if(readyError||!service.hasActive())return;try{await ready;await service.tick();}catch(e){console.warn('[futures-worker]',e.message);}},tickMs);timer.unref();
 const reconciliation=setInterval(()=>{if(!readyError)ready.then(()=>service.reconcile()).catch(e=>console.warn('[futures-reconcile]',e.message));},reconcileMs);reconciliation.unref();
 service.ready=ready;service.stop=()=>{clearInterval(timer);clearInterval(reconciliation);};return service;
}
