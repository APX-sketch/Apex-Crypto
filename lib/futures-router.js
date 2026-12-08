import express from 'express';import rateLimit from 'express-rate-limit';
import {createFuturesMarketData} from './futures-market-data.js';
import {FuturesService} from './futures-service.js';
export function installFutures({app,pool,authenticate,store,initialBalances,spotAvailable,onCache,onInvalidate,readOnly=false,apx,marketProxy}){
 const market=createFuturesMarketData(marketProxy);
 const quotes=new Map(),flights=new Map(),marketFlights=new Map();let catalog=null,catalogAt=0,catalogFlight=null;
 async function contracts(){if(catalog&&Date.now()-catalogAt<600000)return catalog;if(catalogFlight)return catalogFlight;catalogFlight=(async()=>{const data=await fetchMarket('/fapi/v1/exchangeInfo',{});const active=(data.symbols||[]).filter(x=>x.status==='TRADING'&&x.contractType==='PERPETUAL'&&x.quoteAsset==='USDT');catalog=new Map();for(const x of active)catalog.set(x.symbol,{...x,exchangeSymbol:x.symbol,unitMultiplier:1,marketSource:data.marketSource||'binance_usdm'});for(const x of active){const m=/^(1000|10000|100000|1000000)([A-Z][A-Z0-9]*)USDT$/.exec(x.symbol);if(m){const alias=m[2]+'USDT';if(!catalog.has(alias))catalog.set(alias,{...x,symbol:alias,baseAsset:m[2],exchangeSymbol:x.symbol,unitMultiplier:Number(m[1]),marketSource:data.marketSource||'binance_usdm'});}}catalogAt=Date.now();return catalog;})().finally(()=>catalogFlight=null);return catalogFlight;}
 async function contract(sym,requiredSource){
  if(!requiredSource){const c=(await contracts()).get(sym);if(!c)throw Error('unsupported_symbol');return c;}
  const data=await market.fetchMarket('/fapi/v1/exchangeInfo',{source:requiredSource});
  const active=(data.symbols||[]).filter(x=>x.status==='TRADING'&&x.contractType==='PERPETUAL'&&x.quoteAsset==='USDT');
  const direct=active.find(x=>x.symbol===sym);if(direct)return {...direct,exchangeSymbol:direct.symbol,unitMultiplier:1,marketSource:requiredSource};
  for(const x of active){const m=/^(1000|10000|100000|1000000)([A-Z][A-Z0-9]*)USDT$/.exec(x.symbol);if(m&&m[2]+'USDT'===sym)return {...x,symbol:sym,exchangeSymbol:x.symbol,unitMultiplier:Number(m[1]),marketSource:requiredSource};}
  throw Error('unsupported_symbol');
 }
 const scaled=(v,m)=>{const n=Number(v)/m;if(!Number.isFinite(n)||n<=0)throw Error('bad_price');return n.toFixed(8);};
 const fetchMarket=market.fetchMarket;
 async function quote(sym,requiredSource){const quoteKey=sym+':'+(requiredSource||'auto');const cached=quotes.get(quoteKey);if(cached&&Date.now()-cached.at<1500)return cached;if(flights.has(quoteKey))return flights.get(quoteKey);const work=(async()=>{
  let q;if(sym==='APXUSDT'){
   const price=Number(apx.config().price);if(!Number.isFinite(price)||price<=0)throw Error('market_unavailable');q={price:price.toFixed(8),at:Date.now(),source:'apx_internal_mark'};
  }else{
   const c=await contract(sym,requiredSource);const source=requiredSource||c.marketSource||'binance_usdm';const d=await fetchMarket('/fapi/v1/premiumIndex',{symbol:c.exchangeSymbol,source});const price=scaled(d.markPrice,c.unitMultiplier);if(!/^[0-9]+(\.[0-9]+)?$/.test(price)||Number(price)<=0||!d.time||Date.now()-Number(d.time)>7000)throw Error('market_unavailable');q={price,at:Number(d.time),source:d.marketSource||source};
  }
  quotes.set(quoteKey,q);if(quotes.size>200)quotes.delete(quotes.keys().next().value);return q;
 })().finally(()=>flights.delete(quoteKey));flights.set(quoteKey,work);return work;}
 const service=new FuturesService({pool,quote,store,initialBalances,spotAvailable,onCache,onInvalidate,readOnly});let readyError=null;const ready=service.init().catch(e=>{readyError=e;service.failed=true;service.locked=true;console.error('[futures-init]',e.message);});
 const router=express.Router();router.use(authenticate);router.use(async(req,res,next)=>{res.setHeader('Cache-Control','no-store');await ready;if(readyError||service.failed)return res.status(503).json({ok:false,error:'futures_storage_unavailable'});if(req.user.frozen)return res.status(403).json({ok:false,error:'account_frozen'});next();});
 const limiter=rateLimit({windowMs:60000,max:30,standardHeaders:true,legacyHeaders:false,message:{ok:false,error:'too_many_operations'}});
 router.get('/state',async(req,res)=>{try{res.json(await service.state(req.user.id));}catch(e){res.status(503).json({ok:false,error:'futures_state_unavailable'});}});
 router.post('/operation',limiter,async(req,res)=>{try{const b=req.body||{};if(b.action==='transfer'&&req.user.status!=='approved')return res.status(403).json({ok:false,error:'account_not_approved'});res.json(await service.operation(req.user.id,b));}catch(e){const known=new Set(['invalid_number','bad_request','idempotency_key_required','idempotency_conflict','state_conflict','bad_action','unsupported_symbol','position_not_found','position_already_settled','bad_amount','bad_direction','insufficient_balance','bad_order','position_limit','size_too_small','bad_margin','bad_limit','order_not_found','bad_close_fraction','bad_leverage','unsafe_leverage','bad_take_profit','bad_stop_loss','market_unavailable','spot_reserved']);const code=known.has(e.message)?e.message:(e.message==='futures_market_unavailable'?'market_unavailable':'futures_storage_unavailable');res.status(code==='market_unavailable'||code==='futures_storage_unavailable'?503:409).json({ok:false,error:code});}});
 app.use('/api/futures-v2',router);
 app.get('/api/futures-market/health',async(req,res)=>{try{const venues=await market.probe();const reachable=Object.entries(venues).filter(([,v])=>v.ok).map(([k])=>k);return res.json({ok:reachable.length>0,tradable:reachable.length>0,reachable,venues,checkedAt:Date.now(),note:'public read-only diagnostics'});}catch(e){return res.status(500).json({ok:false,error:'probe_failed'});}});
 app.get('/api/futures-market/:type',async(req,res)=>{
  const type=req.params.type,symbol=String(req.query.symbol||'').toUpperCase();
  if(!['ticker','depth','klines'].includes(type))return res.status(404).json({error:'bad_type'});
  if(!/^[A-Z0-9]{2,16}USDT$/.test(symbol))return res.status(400).json({error:'bad_symbol'});
  const interval=String(req.query.interval||'15m'),limit=Math.min(20000,Math.max(1,Math.floor(Number(req.query.limit)||1000)));
  if(type==='klines'&&!['1m','5m','15m','1h','4h','1d'].includes(interval))return res.status(400).json({error:'bad_interval'});
  const endTime=req.query.endTime==null?undefined:Number(req.query.endTime);if(endTime!==undefined&&(!Number.isSafeInteger(endTime)||endTime<0))return res.status(400).json({error:'bad_end_time'});
  try{const d=await market.display(type,symbol,interval,limit,contract,quote,endTime);
   const source=type==='klines'?d.source:d.marketSource;res.setHeader('X-Market-Source',source);res.setHeader('Cache-Control','private, max-age=2');
   return res.json(type==='klines'?d.rows:d);
  }catch(e){console.warn('[futures-market]',type,symbol,e.message);return res.status(503).json({error:'market_data_unavailable'});}
 });
 app.get('/api/futures-chart/history',async(req,res)=>{
  const symbol=String(req.query.symbol||'').toUpperCase(),interval=String(req.query.interval||'15m'),limit=Number(req.query.limit||1000),endTime=req.query.endTime==null?undefined:Number(req.query.endTime);
  const source=String(req.query.source||'auto');
  if(!/^[A-Z0-9]{2,16}USDT$/.test(symbol)||!['1m','5m','15m','1h','4h','1d'].includes(interval)||!Number.isInteger(limit)||limit<1||limit>1000||(endTime!==undefined&&(!Number.isSafeInteger(endTime)||endTime<0))||!['auto','binance_usdm','bybit','okx'].includes(source))return res.status(400).json({ok:false,error:'bad_chart_request'});
  try{const pinned=async s=>{const c=await contract(s);if(source!=='auto'&&source!==c.marketSource)throw Error('chart_source_changed');return c;};const d=await market.display('klines',symbol,interval,limit,pinned,quote,endTime);res.setHeader('Cache-Control',endTime===undefined?'no-store':'private, max-age=60');return res.json({ok:true,source:d.source,symbol,interval,bars:d.rows});}
  catch(e){return res.status(503).json({ok:false,error:'futures_market_unavailable'});}
 });
 app.get('/api/futures-symbols',async(req,res)=>{
  try{const map=await contracts();return res.json({symbols:[...map.values()],marketSource:'binance_usdm'});}
  catch(e){try{const d=await marketProxy.get('/api/v3/exchangeInfo',{},3600000);res.setHeader('Cache-Control','private, max-age=60');return res.json({symbols:(d.symbols||[]).filter(s=>s.quoteAsset==='USDT'&&s.status==='TRADING'),marketSource:'spot_display_fallback'});}
   catch(_){return res.status(503).json({error:'market_data_unavailable'});}}
 });

 let working=false;const timer=setInterval(async()=>{if(working||readyError)return;working=true;try{await ready;await service.tick();}catch(e){console.warn('[futures-worker]',e.message);}finally{working=false;}},3000);timer.unref();service.ready=ready;service.stop=()=>clearInterval(timer);return service;
}
