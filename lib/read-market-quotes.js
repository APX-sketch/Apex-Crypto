// Display-only quotes. Never used to authorize settlements or alter financial prices.
export function createReadMarketQuotes({markets,proxy,now=()=>Date.now()}) {
 const cache=new Map(),flights=new Map();
 function fetchedAt(d,params){const qs=new URLSearchParams(params);qs.sort();return Number(d.closeTime)||Number(proxy.cache?.get('/api/v3/ticker/24hr?'+qs.toString())?.at)||now();}
 async function one(symbol){
  const c=cache.get(symbol);if(c&&now()-c.at<15000)return c.row;
  const ticker=markets.get(symbol),fresh=Number(markets.freshAt?.get(symbol));
  if(ticker&&Number(ticker.c??ticker.lastPrice)>0&&fresh&&now()-fresh<15000)return {s:symbol,c:String(ticker.c??ticker.lastPrice),P:String(ticker.P??ticker.priceChangePercent??0),quoteTime:fresh,quoteSource:'market_cache'};
  if(flights.has(symbol))return flights.get(symbol);
  const job=(async()=>{let timer;
   try {const d=await Promise.race([proxy.get('/api/v3/ticker/24hr',{symbol},15000),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('quote_timeout')),6000);})]);
    if(d.symbol!==symbol||!Number.isFinite(Number(d.lastPrice))||Number(d.lastPrice)<=0)throw Error('quote_invalid');
    const row={s:symbol,c:String(d.lastPrice),P:String(d.priceChangePercent||0),h:String(d.highPrice||''),l:String(d.lowPrice||''),q:String(d.quoteVolume||''),quoteTime:fetchedAt(d,{symbol}),quoteSource:'binance_spot'};
    cache.set(symbol,{at:now(),row});if(cache.size>1000)cache.delete(cache.keys().next().value);return row;
   }catch(e){const t=markets.get(symbol),at=Number(markets.freshAt?.get(symbol));
    if(t&&Number(t.c??t.lastPrice)>0&&at&&now()-at<30000)return {s:symbol,c:String(t.c??t.lastPrice),P:String(t.P??t.priceChangePercent??0),quoteTime:at,quoteSource:'market_cache'};
    return null;
   }finally{clearTimeout(timer);}
  })().finally(()=>flights.delete(symbol));flights.set(symbol,job);return job;
 }
 return async function read(symbols){const list=[...new Set(symbols)].filter(s=>/^[A-Z0-9]{2,16}USDT$/.test(s)).slice(0,150),result=[];
  // Binance's batched ticker handles all valid symbols in one request. Invalid
  // or delisted pairs fall back individually so one cannot block held SHIB.
  const missing=list.filter(s=>(!cache.has(s)||now()-cache.get(s).at>=15000)&&!(markets.get(s)&&Number(markets.freshAt?.get(s))&&now()-Number(markets.freshAt.get(s))<15000));
  if(missing.length>1){let timer;try{const rows=await Promise.race([proxy.get('/api/v3/ticker/24hr',{symbols:JSON.stringify(missing)},15000),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('quote_timeout')),3500);})]);
   if(Array.isArray(rows))for(const d of rows){if(!missing.includes(d.symbol)||!(Number(d.lastPrice)>0)||!Number.isFinite(Number(d.lastPrice)))continue;const row={s:d.symbol,c:String(d.lastPrice),P:String(d.priceChangePercent||0),h:String(d.highPrice||''),l:String(d.lowPrice||''),q:String(d.quoteVolume||''),quoteTime:fetchedAt(d,{symbols:JSON.stringify(missing)}),quoteSource:'binance_spot'};cache.set(d.symbol,{at:now(),row});}
  }catch(_){}finally{clearTimeout(timer);}}
  const deadline=now()+6500;let cursor=0;const workers=Array.from({length:Math.min(6,list.length)},async()=>{while(cursor<list.length&&now()<deadline){const sym=list[cursor++],row=await one(sym);if(row)result.push(row);}});let budget;try{await Promise.race([Promise.all(workers),new Promise(resolve=>{budget=setTimeout(resolve,6500);})]);}finally{clearTimeout(budget);}
  if(list.length&&!result.length)throw Error('price_unavailable');return result;
 };
}
